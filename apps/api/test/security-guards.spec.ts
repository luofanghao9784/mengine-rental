import { createHmac } from 'node:crypto';
import { Controller, Module, Post, Req, UseFilters } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import Fastify from 'fastify';
import type { FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { getJwtSecret } from '../src/common/auth.guards';
import { DomainHttpException, GlobalHttpExceptionFilter } from '../src/common/http-envelope';
import { applyHttpSecurity } from '../src/common/http-security';
import { assertIotWebhookRequest, signIotWebhook, verifyIotWebhookSignature } from '../src/common/iot-webhook-signature';
import { LoginThrottle, accountLockoutMs, assessLoginCredentials, evaluateAccountLock } from '../src/common/login-throttle';
import {
  DEV_JWT_SECRET,
  assertProcessSecurity,
  collectDevSecretWarnings,
  collectProductionSecretProblems,
  resolveCorsAllowlist,
  resolveIotWebhookSecret,
  resolveJwtSecret,
  resolveTrustProxy,
} from '../src/common/security-env';

const PROD_KEY_A = 'ab'.repeat(32);
const PROD_KEY_B = 'cd'.repeat(32);
const PROD_JWT = 'production-jwt-secret-value-not-the-dev-default';
const PROD_IOT = 'production-iot-webhook-hmac-secret-value';
const PROD_DB_PASSWORD = 'production-app-db-password';

function productionEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    JWT_SECRET: PROD_JWT,
    PII_ENCRYPTION_KEY: PROD_KEY_A,
    PII_BLIND_INDEX_KEY: PROD_KEY_B,
    CORS_ORIGINS: 'https://rent.example.com',
    IOT_WEBHOOK_HMAC_SECRET: PROD_IOT,
    APP_DB_PASSWORD: PROD_DB_PASSWORD,
    DATABASE_URL: `postgresql://mengine_app:${PROD_DB_PASSWORD}@127.0.0.1:5432/mengine_rental`,
    ...overrides,
  };
}

describe('startup secrets', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousJwt = process.env.JWT_SECRET;

  afterEach(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwt;
  });

  it('keeps the development JWT secret outside production', () => {
    expect(resolveJwtSecret({ NODE_ENV: 'test' })).toBe(DEV_JWT_SECRET);
    process.env.NODE_ENV = 'test';
    delete process.env.JWT_SECRET;
    expect(getJwtSecret()).toBe(DEV_JWT_SECRET);
  });

  it('refuses a missing, short, or development JWT secret in production', () => {
    expect(() => resolveJwtSecret({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: DEV_JWT_SECRET })).toThrow(/JWT_SECRET/);
    expect(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'short-secret' })).toThrow(/32/);
    expect(resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: PROD_JWT })).toBe(PROD_JWT);
  });

  it('requires an explicit CORS allowlist in production and rejects wildcards', () => {
    expect(() => resolveCorsAllowlist({ NODE_ENV: 'production' })).toThrow(/CORS_ORIGINS/);
    expect(() => resolveCorsAllowlist({ NODE_ENV: 'production', CORS_ORIGINS: '*' })).toThrow(/\*/);
    expect(() => resolveCorsAllowlist({ NODE_ENV: 'test', CORS_ORIGINS: 'http://localhost:3000,*' })).toThrow(/\*/);
    expect(resolveCorsAllowlist({ NODE_ENV: 'test', CORS_ORIGINS: ' http://localhost:3000, https://rent.example.com ' })).toEqual([
      'http://localhost:3000',
      'https://rent.example.com',
    ]);
    expect(resolveCorsAllowlist({ NODE_ENV: 'test' })).toEqual(['http://localhost:3000', 'http://127.0.0.1:3000']);
  });

  it('refuses the development IoT webhook secret in production', () => {
    expect(() => resolveIotWebhookSecret({ NODE_ENV: 'production' })).toThrow(/IOT_WEBHOOK_HMAC_SECRET/);
    expect(() =>
      resolveIotWebhookSecret({
        NODE_ENV: 'production',
        IOT_WEBHOOK_HMAC_SECRET: 'dev-iot-webhook-hmac-change-in-production',
      }),
    ).toThrow(/IOT_WEBHOOK_HMAC_SECRET/);
    expect(resolveIotWebhookSecret({ NODE_ENV: 'production', IOT_WEBHOOK_HMAC_SECRET: PROD_IOT })).toBe(PROD_IOT);
  });

  it('lists every missing production secret in one startup error', () => {
    const problems = collectProductionSecretProblems({ NODE_ENV: 'production' });
    expect(problems.join('\n')).toMatch(/JWT_SECRET/);
    expect(problems.join('\n')).toMatch(/PII_ENCRYPTION_KEY/);
    expect(problems.join('\n')).toMatch(/PII_BLIND_INDEX_KEY/);
    expect(problems.join('\n')).toMatch(/CORS_ORIGINS/);
    expect(problems.join('\n')).toMatch(/IOT_WEBHOOK_HMAC_SECRET/);
    expect(problems.join('\n')).toMatch(/mengine_app_dev/);
    expect(() => assertProcessSecurity({ NODE_ENV: 'production' })).toThrow(/Refusing to start/);
    expect(collectProductionSecretProblems(productionEnv())).toEqual([]);
    expect(() => assertProcessSecurity(productionEnv())).not.toThrow();
  });

  it('warns about development defaults without refusing to run', () => {
    const warnings = collectDevSecretWarnings({ NODE_ENV: 'development' });
    expect(warnings.join('\n')).toMatch(/JWT_SECRET/);
    expect(warnings.join('\n')).toMatch(/PII_ENCRYPTION_KEY/);
    expect(warnings.join('\n')).toMatch(/PII_BLIND_INDEX_KEY/);
    expect(warnings.join('\n')).toMatch(/CORS_ORIGINS/);
    expect(warnings.join('\n')).toMatch(/IOT_WEBHOOK_HMAC_SECRET/);
    expect(warnings.join('\n')).toMatch(/mengine_app_dev/);
    expect(collectDevSecretWarnings({ NODE_ENV: 'test' })).toEqual([]);
    expect(() => assertProcessSecurity({ NODE_ENV: 'development' })).not.toThrow();
  });
});

describe('trust proxy hops', () => {
  it('trusts only the adjacent hop when TRUST_PROXY is enabled', () => {
    for (const raw of ['true', '1', ' TRUE ']) {
      const trust = resolveTrustProxy({ TRUST_PROXY: raw });
      expect(typeof trust).toBe('function');
      if (typeof trust !== 'function') continue;
      expect(trust('10.0.0.8', 0)).toBe(true);
      expect(trust('203.0.113.5', 1)).toBe(false);
      expect(trust('9.9.9.9', 2)).toBe(false);
    }
  });

  it('does not trust X-Forwarded-For unless TRUST_PROXY is enabled', () => {
    expect(resolveTrustProxy({})).toBe(false);
    expect(resolveTrustProxy({ TRUST_PROXY: 'false' })).toBe(false);
    expect(resolveTrustProxy({ TRUST_PROXY: '0' })).toBe(false);
    expect(resolveTrustProxy({ TRUST_PROXY: 'yes' })).toBe(false);
  });

  it('uses the address added by the adjacent proxy and ignores earlier hops', async () => {
    const app = Fastify({ trustProxy: resolveTrustProxy({ TRUST_PROXY: 'true' }) });
    app.get('/whoami', async (request) => ({ ip: request.ip }));
    await app.ready();
    const proxied = await app.inject({
      method: 'GET',
      url: '/whoami',
      remoteAddress: '10.0.0.8',
      headers: { 'x-forwarded-for': '9.9.9.9, 203.0.113.5' },
    });
    expect(proxied.json()).toEqual({ ip: '203.0.113.5' });

    const direct = Fastify({ trustProxy: resolveTrustProxy({}) });
    direct.get('/whoami', async (request) => ({ ip: request.ip }));
    await direct.ready();
    const untrusted = await direct.inject({
      method: 'GET',
      url: '/whoami',
      remoteAddress: '198.51.100.4',
      headers: { 'x-forwarded-for': '9.9.9.9' },
    });
    expect(untrusted.json()).toEqual({ ip: '198.51.100.4' });
    await app.close();
    await direct.close();
  });
});

describe('login credential responses', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');
  const lockedUntil = new Date('2026-01-01T00:02:00.000Z');

  it('rejects a missing account and a locked account the same way', () => {
    const missing = assessLoginCredentials({
      userFound: false,
      passwordOk: false,
      lockedUntil: null,
      failedLoginAttempts: 0,
      now,
    });
    const lockedWrongPassword = assessLoginCredentials({
      userFound: true,
      passwordOk: false,
      lockedUntil,
      failedLoginAttempts: 5,
      now,
    });
    const lockedRightPassword = assessLoginCredentials({
      userFound: true,
      passwordOk: true,
      lockedUntil,
      failedLoginAttempts: 5,
      now,
    });
    expect(missing).toEqual({ action: 'reject', persistFailure: false, lockMs: null });
    expect(lockedWrongPassword).toEqual(missing);
    expect(lockedRightPassword).toEqual(missing);
  });

  it('keeps counting failures and arms the lock without changing the rejection', () => {
    expect(
      assessLoginCredentials({
        userFound: true,
        passwordOk: false,
        lockedUntil: null,
        failedLoginAttempts: 3,
        now,
      }),
    ).toEqual({ action: 'reject', persistFailure: true, lockMs: null });
    expect(
      assessLoginCredentials({
        userFound: true,
        passwordOk: false,
        lockedUntil: null,
        failedLoginAttempts: 4,
        now,
      }),
    ).toEqual({ action: 'reject', persistFailure: true, lockMs: 60_000 });
  });

  it('accepts a correct password only when the account is not locked', () => {
    expect(
      assessLoginCredentials({
        userFound: true,
        passwordOk: true,
        lockedUntil: null,
        failedLoginAttempts: 2,
        now,
      }),
    ).toEqual({ action: 'accept' });
    expect(
      assessLoginCredentials({
        userFound: true,
        passwordOk: true,
        lockedUntil: new Date('2025-12-31T23:00:00.000Z'),
        failedLoginAttempts: 5,
        now,
      }),
    ).toEqual({ action: 'accept' });
  });
});

describe('login throttle and account lockout', () => {
  it('does not lock an account before the fifth consecutive failure', () => {
    expect(accountLockoutMs(1)).toBeNull();
    expect(accountLockoutMs(4)).toBeNull();
  });

  it('backs off exponentially and caps the account lock', () => {
    expect(accountLockoutMs(5)).toBe(60_000);
    expect(accountLockoutMs(6)).toBe(120_000);
    expect(accountLockoutMs(7)).toBe(240_000);
    expect(accountLockoutMs(10)).toBe(15 * 60_000);
    expect(accountLockoutMs(40)).toBe(15 * 60_000);
  });

  it('reports the remaining account lock and ignores an expired lock', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    expect(evaluateAccountLock(null, now)).toEqual({ locked: false });
    expect(evaluateAccountLock(new Date('2025-12-31T23:59:00.000Z'), now)).toEqual({ locked: false });
    expect(evaluateAccountLock(new Date('2026-01-01T00:01:30.000Z'), now)).toEqual({
      locked: true,
      retryAfterSeconds: 90,
    });
  });

  it('rate-limits an IP after repeated failures and increases the backoff', () => {
    let now = 1_000_000;
    const throttle = new LoginThrottle(() => now);
    for (let attempt = 0; attempt < 9; attempt += 1) {
      expect(throttle.check('203.0.113.9').allowed).toBe(true);
      expect(throttle.recordFailure('203.0.113.9')).toBeNull();
    }
    expect(throttle.recordFailure('203.0.113.9')?.retryAfterSeconds).toBe(60);
    expect(throttle.check('203.0.113.9')).toEqual({ allowed: false, retryAfterSeconds: 60 });
    expect(throttle.check('203.0.113.10').allowed).toBe(true);

    now += 60_000;
    expect(throttle.check('203.0.113.9').allowed).toBe(true);
    expect(throttle.recordFailure('203.0.113.9')?.retryAfterSeconds).toBe(120);
  });

  it('forgets IP failures after the window once the block has expired', () => {
    let now = 5_000;
    const throttle = new LoginThrottle(() => now);
    for (let attempt = 0; attempt < 10; attempt += 1) throttle.recordFailure('198.51.100.4');
    now += 15 * 60_000;
    expect(throttle.check('198.51.100.4').allowed).toBe(true);
    expect(throttle.recordFailure('198.51.100.4')).toBeNull();
  });
});

describe('IoT webhook HMAC', () => {
  const secret = 'test-webhook-secret-should-be-long';
  const rawBody = Buffer.from('{"event":"ping","n":1}');
  const timestamp = '1700000000';
  const nowMs = 1_700_000_000_000;

  it('accepts a hex signature of timestamp and raw body, including a sha256 prefix', () => {
    const signature = signIotWebhook(secret, timestamp, rawBody);
    expect(createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex')).toBe(signature);
    expect(verifyIotWebhookSignature({ secret, timestamp, signature, rawBody, nowMs }).ok).toBe(true);
    expect(verifyIotWebhookSignature({ secret, timestamp, signature: `sha256=${signature}`, rawBody, nowMs }).ok).toBe(true);
  });

  it('rejects a missing, stale, or mismatched signature without accepting a re-serialized body', () => {
    const signature = signIotWebhook(secret, timestamp, rawBody);
    expect(verifyIotWebhookSignature({ secret, timestamp: undefined, signature, rawBody, nowMs }).ok).toBe(false);
    expect(verifyIotWebhookSignature({ secret, timestamp, signature: undefined, rawBody, nowMs }).ok).toBe(false);
    expect(verifyIotWebhookSignature({ secret, timestamp, signature, rawBody, nowMs: nowMs + 301_000 }).ok).toBe(false);
    expect(
      verifyIotWebhookSignature({
        secret,
        timestamp,
        signature,
        rawBody: Buffer.from('{"event":"ping","n":2}'),
        nowMs,
      }).ok,
    ).toBe(false);
    const tampered = `${signature.slice(0, -1)}${signature.endsWith('a') ? 'b' : 'a'}`;
    expect(verifyIotWebhookSignature({ secret, timestamp, signature: tampered, rawBody, nowMs }).ok).toBe(false);
  });

  it('throws 401 from the request guard when the signature is wrong', () => {
    const env = { NODE_ENV: 'test', IOT_WEBHOOK_HMAC_SECRET: secret };
    const signature = signIotWebhook(secret, timestamp, rawBody);
    expect(() =>
      assertIotWebhookRequest(
        { headers: { 'x-iot-timestamp': timestamp, 'x-iot-signature': signature }, rawBody },
        env,
        nowMs,
      ),
    ).not.toThrow();

    expect(() =>
      assertIotWebhookRequest(
        { headers: { 'x-iot-timestamp': timestamp, 'x-iot-signature': signature }, rawBody: Buffer.from('{}') },
        env,
        nowMs,
      ),
    ).toThrow(DomainHttpException);

    try {
      assertIotWebhookRequest({ headers: {}, rawBody }, env, nowMs);
      throw new Error('expected the guard to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainHttpException);
      expect((error as DomainHttpException).getStatus()).toBe(401);
    }
  });
});

describe('HTTP security plugins', () => {
  it('sends security headers, allows only the configured origin, and captures webhook raw bytes', async () => {
    const secret = 'plugin-webhook-secret-should-be-long';
    const env = {
      NODE_ENV: 'test',
      CORS_ORIGINS: 'http://localhost:3000',
      IOT_WEBHOOK_HMAC_SECRET: secret,
    };
    const app = Fastify();
    await applyHttpSecurity(app, env);
    app.get('/health', async () => ({ ok: true }));
    app.post('/api/v1/iot/webhooks/:brandNo', async (request, reply) => {
      try {
        assertIotWebhookRequest(request, env, 1_700_000_000_000);
      } catch (error) {
        if (error instanceof DomainHttpException) {
          return reply.code(error.getStatus()).send({ ok: false });
        }
        throw error;
      }
      return { ok: true, bytes: request.rawBody?.toString('utf8') };
    });
    await app.ready();

    const allowed = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'http://localhost:3000' },
    });
    expect(allowed.headers['x-content-type-options']).toBe('nosniff');
    expect(allowed.headers['x-frame-options']).toBe('DENY');
    expect(String(allowed.headers['content-security-policy'] || allowed.headers['content-security-policy'.toLowerCase()])).toMatch(/default-src/);
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(allowed.headers['access-control-allow-credentials']).toBe('true');

    const denied = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://evil.example' },
    });
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();

    const raw = '{"event":"ping"}';
    const timestamp = '1700000000';
    const signature = signIotWebhook(secret, timestamp, Buffer.from(raw));
    const signed = await app.inject({
      method: 'POST',
      url: '/api/v1/iot/webhooks/10004',
      headers: {
        'content-type': 'application/json',
        'x-iot-timestamp': timestamp,
        'x-iot-signature': signature,
      },
      payload: raw,
    });
    expect(signed.statusCode).toBe(200);
    expect(signed.json()).toEqual({ ok: true, bytes: raw });

    const unsigned = await app.inject({
      method: 'POST',
      url: '/api/v1/iot/webhooks/10004',
      headers: { 'content-type': 'application/json' },
      payload: raw,
    });
    expect(unsigned.statusCode).toBe(401);

    await app.close();
  });

  it('keeps JSON bodies and webhook signatures working when Nest registers routes after security plugins', async () => {
    const secret = 'nest-webhook-secret-should-be-long';
    const env = {
      NODE_ENV: 'test',
      CORS_ORIGINS: 'http://localhost:3000',
      IOT_WEBHOOK_HMAC_SECRET: secret,
    };
    const nowMs = 1_700_000_000_000;

    @UseFilters(GlobalHttpExceptionFilter)
    @Controller('api/v1')
    class ProbeController {
      @Post('iot/webhooks/:brandNo')
      webhook(@Req() req: FastifyRequest) {
        assertIotWebhookRequest(req, env, nowMs);
        return { ok: true, bytes: req.rawBody?.toString('utf8') };
      }

      @Post('echo')
      echo(@Req() req: FastifyRequest) {
        return req.body;
      }
    }

    @Module({ controllers: [ProbeController] })
    class ProbeModule {}

    const app = await NestFactory.create<NestFastifyApplication>(
      ProbeModule,
      new FastifyAdapter({ logger: false }),
      { logger: false, rawBody: true },
    );
    await applyHttpSecurity(app.getHttpAdapter().getInstance(), env);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const raw = '{"event":"ping","n":1}';
    const signature = signIotWebhook(secret, '1700000000', Buffer.from(raw));
    const signed = await app.inject({
      method: 'POST',
      url: '/api/v1/iot/webhooks/10004',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        'x-iot-timestamp': '1700000000',
        'x-iot-signature': signature,
      },
      payload: raw,
    });
    expect(signed.statusCode).toBe(201);
    expect(signed.json()).toEqual({ ok: true, bytes: raw });
    expect(signed.headers['x-content-type-options']).toBe('nosniff');
    expect(signed.headers['access-control-allow-origin']).toBe('http://localhost:3000');

    const unsigned = await app.inject({
      method: 'POST',
      url: '/api/v1/iot/webhooks/10004',
      headers: { 'content-type': 'application/json' },
      payload: raw,
    });
    expect(unsigned.statusCode).toBe(401);

    const echoed = await app.inject({
      method: 'POST',
      url: '/api/v1/echo',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      payload: raw,
    });
    expect(echoed.statusCode).toBe(201);
    expect(echoed.json()).toEqual({ event: 'ping', n: 1 });
    expect(echoed.headers['access-control-allow-origin']).toBeUndefined();

    await app.close();
  });
});

describe('rate-limit response', () => {
  it('sets Retry-After and the RATE_LIMITED code', () => {
    const headers: Record<string, string> = {};
    let sent: unknown;
    const reply = {
      header(name: string, value: string) {
        headers[name.toLowerCase()] = value;
        return this;
      },
      status(code: number) {
        headers.status = String(code);
        return this;
      },
      send(body: unknown) {
        sent = body;
      },
    };
    const filter = new GlobalHttpExceptionFilter();
    filter.catch(
      new DomainHttpException(429, 'RATE_LIMITED', 'Too many login attempts. Try again later.', undefined, {
        retryAfterSeconds: 90,
      }),
      {
        switchToHttp: () => ({
          getResponse: () => reply,
          getRequest: () => ({ id: 'req-test', headers: {} }),
        }),
      } as never,
    );
    expect(headers['retry-after']).toBe('90');
    expect(headers.status).toBe('429');
    expect(sent).toMatchObject({
      success: false,
      error: { code: 'RATE_LIMITED', message: 'Too many login attempts. Try again later.' },
    });
  });
});

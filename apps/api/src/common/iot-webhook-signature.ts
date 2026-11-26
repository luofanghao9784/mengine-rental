import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import type { FastifyRequest } from 'fastify';
import { DomainHttpException } from './http-envelope';
import { resolveIotWebhookSecret } from './security-env';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

const MAX_SKEW_MS = 300_000;

export type WebhookSignatureResult = { ok: true } | { ok: false; reason: string };

export function signIotWebhook(secret: string, timestamp: string, rawBody: Buffer | string): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value.length === 1 ? value[0] : undefined;
  return value;
}

function signaturesMatch(expectedHex: string, provided: string): boolean {
  const normalized = provided.trim().toLowerCase();
  const expected = Buffer.from(expectedHex, 'hex');
  const candidate =
    /^[0-9a-f]+$/.test(normalized) && normalized.length % 2 === 0 ? Buffer.from(normalized, 'hex') : null;
  if (!candidate || candidate.length !== expected.length) {
    timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(expected, candidate);
}

export function verifyIotWebhookSignature(input: {
  secret: string;
  timestamp: string | undefined;
  signature: string | undefined;
  rawBody: Buffer | string | undefined;
  nowMs?: number;
}): WebhookSignatureResult {
  if (!input.secret) return { ok: false, reason: 'missing secret' };
  if (input.rawBody === undefined) return { ok: false, reason: 'raw body unavailable' };
  if (!input.timestamp || !/^\d{1,12}$/.test(input.timestamp)) return { ok: false, reason: 'missing timestamp' };
  if (!input.signature) return { ok: false, reason: 'missing signature' };
  const nowMs = input.nowMs ?? Date.now();
  const skewMs = Math.abs(nowMs - Number(input.timestamp) * 1000);
  if (skewMs > MAX_SKEW_MS) return { ok: false, reason: 'timestamp outside tolerance' };
  const provided = input.signature.startsWith('sha256=') ? input.signature.slice('sha256='.length) : input.signature;
  const expected = signIotWebhook(input.secret, input.timestamp, input.rawBody);
  if (!signaturesMatch(expected, provided)) return { ok: false, reason: 'signature mismatch' };
  return { ok: true };
}

export function assertIotWebhookRequest(
  req: Pick<FastifyRequest, 'headers' | 'rawBody'>,
  env: NodeJS.ProcessEnv = process.env,
  nowMs = Date.now(),
): void {
  const verdict = verifyIotWebhookSignature({
    secret: resolveIotWebhookSecret(env),
    timestamp: singleHeader(req.headers['x-iot-timestamp']),
    signature: singleHeader(req.headers['x-iot-signature']),
    rawBody: req.rawBody,
    nowMs,
  });
  if (!verdict.ok) {
    throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid IoT webhook signature');
  }
}

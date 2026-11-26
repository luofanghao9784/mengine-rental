import { resolveAppDbPassword } from '@mengine/database';
import {
  DEV_PII_BLIND_INDEX_KEY_HEX,
  DEV_PII_ENCRYPTION_KEY_HEX,
  piiKeyMaterialProblem,
} from '@mengine/domain-rules';

export const DEV_JWT_SECRET = 'dev-clean-room-jwt-secret-change-in-production-32bytes';
export const DEV_IOT_WEBHOOK_HMAC_SECRET = 'dev-iot-webhook-hmac-change-in-production';
export const DEV_CORS_ORIGINS = ['http://localhost:3000', 'http://127.0.0.1:3000'] as const;

/**
 * Trust only the socket peer (hop 0). Further `X-Forwarded-For` entries are ignored,
 * so a client cannot rotate the left side of that header to dodge the login IP limiter.
 * Fastify 5 treats a numeric `trustProxy` as trust-nobody, so a hop callback is used
 * instead of `trustProxy: 1`.
 */
export function resolveTrustProxy(
  env: NodeJS.ProcessEnv = process.env,
): false | ((address: string, hop: number) => boolean) {
  const raw = env.TRUST_PROXY?.trim().toLowerCase() ?? '';
  if (raw === 'true' || raw === '1') {
    return (_address, hop) => hop === 0;
  }
  return false;
}

const warned = new Set<string>();

function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[mengine-security] WARNING: ${message}`);
}

export function resolveJwtSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.JWT_SECRET?.trim() ?? '';
  if (env.NODE_ENV === 'production') {
    if (!configured) {
      throw new Error('JWT_SECRET must be set when NODE_ENV=production');
    }
    if (configured === DEV_JWT_SECRET) {
      throw new Error('JWT_SECRET is still the development default and cannot be used when NODE_ENV=production');
    }
    if (configured.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 characters when NODE_ENV=production');
    }
    return configured;
  }
  return configured || DEV_JWT_SECRET;
}

export function resolveCorsAllowlist(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.CORS_ORIGINS?.trim() ?? '';
  if (!raw) {
    if (env.NODE_ENV === 'production') {
      throw new Error('CORS_ORIGINS must be set to a comma-separated allowlist when NODE_ENV=production');
    }
    return [...DEV_CORS_ORIGINS];
  }
  const origins = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  if (origins.length === 0 || origins.some((origin) => origin === '*' || origin.toLowerCase() === 'null')) {
    throw new Error('CORS_ORIGINS must be an explicit allowlist and cannot contain * when credentials are enabled');
  }
  return origins;
}

export function buildCorsOriginDelegate(allowlist: readonly string[]) {
  return (origin: string | undefined, callback: (err: Error | null, allow: boolean) => void) => {
    if (!origin) {
      callback(null, true);
      return;
    }
    callback(null, allowlist.includes(origin));
  };
}

export function buildCorsOptions(env: NodeJS.ProcessEnv = process.env) {
  return {
    credentials: true as const,
    origin: buildCorsOriginDelegate(resolveCorsAllowlist(env)),
  };
}

export function resolveIotWebhookSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.IOT_WEBHOOK_HMAC_SECRET?.trim() ?? '';
  if (env.NODE_ENV === 'production') {
    if (!configured || configured === DEV_IOT_WEBHOOK_HMAC_SECRET || configured.length < 32) {
      throw new Error(
        'IOT_WEBHOOK_HMAC_SECRET must be set to a non-default secret of at least 32 characters when NODE_ENV=production',
      );
    }
    return configured;
  }
  return configured || DEV_IOT_WEBHOOK_HMAC_SECRET;
}

function pushProblem(problems: string[], message: string | null | undefined): void {
  if (message) problems.push(message);
}

export function collectProductionSecretProblems(env: NodeJS.ProcessEnv): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const problems: string[] = [];
  try {
    resolveJwtSecret(env);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  pushProblem(problems, piiKeyMaterialProblem('PII_ENCRYPTION_KEY', DEV_PII_ENCRYPTION_KEY_HEX, env));
  pushProblem(problems, piiKeyMaterialProblem('PII_BLIND_INDEX_KEY', DEV_PII_BLIND_INDEX_KEY_HEX, env));
  try {
    resolveCorsAllowlist(env);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  try {
    resolveIotWebhookSecret(env);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  try {
    resolveAppDbPassword(env, () => {});
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  return problems;
}

export function collectDevSecretWarnings(env: NodeJS.ProcessEnv): string[] {
  if (env.NODE_ENV === 'production' || env.NODE_ENV === 'test') return [];
  const warnings: string[] = [];
  const jwt = env.JWT_SECRET?.trim() ?? '';
  if (!jwt || jwt === DEV_JWT_SECRET) {
    warnings.push('JWT_SECRET is unset or still the development default. NODE_ENV=production will refuse to start.');
  }
  const encryptionKey = env.PII_ENCRYPTION_KEY?.trim().toLowerCase() ?? '';
  if (!encryptionKey || encryptionKey === DEV_PII_ENCRYPTION_KEY_HEX) {
    warnings.push(
      'PII_ENCRYPTION_KEY is unset or still the development default. NODE_ENV=production will refuse to start.',
    );
  }
  const blindIndexKey = env.PII_BLIND_INDEX_KEY?.trim().toLowerCase() ?? '';
  if (!blindIndexKey || blindIndexKey === DEV_PII_BLIND_INDEX_KEY_HEX) {
    warnings.push(
      'PII_BLIND_INDEX_KEY is unset or still the development default. NODE_ENV=production will refuse to start.',
    );
  }
  if (!env.CORS_ORIGINS?.trim()) {
    warnings.push(
      'CORS_ORIGINS is unset; reflecting only the local development origins. NODE_ENV=production requires an explicit allowlist and will refuse to start.',
    );
  }
  const webhookSecret = env.IOT_WEBHOOK_HMAC_SECRET?.trim() ?? '';
  if (!webhookSecret || webhookSecret === DEV_IOT_WEBHOOK_HMAC_SECRET) {
    warnings.push(
      'IOT_WEBHOOK_HMAC_SECRET is unset or still the development default. NODE_ENV=production will refuse to start.',
    );
  }
  resolveAppDbPassword(env, (message) => warnings.push(message));
  return warnings;
}

/** Refuse production boot on missing or known-default secrets. Development only warns. */
export function assertProcessSecurity(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV === 'production') {
    const problems = collectProductionSecretProblems(env);
    if (problems.length > 0) {
      throw new Error(`Refusing to start with NODE_ENV=production:\n- ${problems.join('\n- ')}`);
    }
    return;
  }
  for (const warning of collectDevSecretWarnings(env)) {
    warnOnce(warning);
  }
}

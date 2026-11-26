const ACCOUNT_LOCKOUT_THRESHOLD = 5;
const ACCOUNT_LOCKOUT_BASE_MS = 60_000;
const ACCOUNT_LOCKOUT_MAX_MS = 15 * 60_000;

const IP_FAILURE_LIMIT = 10;
const IP_FAILURE_WINDOW_MS = 10 * 60_000;
const IP_BLOCK_BASE_MS = 60_000;
const IP_BLOCK_MAX_MS = 15 * 60_000;

export function accountLockoutMs(failedAttemptsAfterThisFailure: number): number | null {
  if (failedAttemptsAfterThisFailure < ACCOUNT_LOCKOUT_THRESHOLD) return null;
  const steps = Math.min(failedAttemptsAfterThisFailure - ACCOUNT_LOCKOUT_THRESHOLD, 16);
  return Math.min(ACCOUNT_LOCKOUT_BASE_MS * 2 ** steps, ACCOUNT_LOCKOUT_MAX_MS);
}

export type LoginCredentialAssessment =
  | { action: 'reject'; persistFailure: false; lockMs: null }
  | { action: 'reject'; persistFailure: true; lockMs: number | null }
  | { action: 'accept' };

/**
 * Missing accounts, wrong passwords, and locked accounts all reject.
 * Callers must map every rejection to the same status and message.
 * A correct password during a lock still rejects and does not clear the lock.
 * Failures are persisted only for a real account that is not already locked.
 */
export function assessLoginCredentials(input: {
  userFound: boolean;
  passwordOk: boolean;
  lockedUntil: Date | null;
  failedLoginAttempts: number;
  now: Date;
}): LoginCredentialAssessment {
  const lock = evaluateAccountLock(input.lockedUntil, input.now);
  if (!input.userFound || !input.passwordOk || lock.locked) {
    if (input.userFound && !input.passwordOk && !lock.locked) {
      const nextAttempts = input.failedLoginAttempts + 1;
      return { action: 'reject', persistFailure: true, lockMs: accountLockoutMs(nextAttempts) };
    }
    return { action: 'reject', persistFailure: false, lockMs: null };
  }
  return { action: 'accept' };
}

export function evaluateAccountLock(
  lockedUntil: Date | null,
  now: Date,
): { locked: false } | { locked: true; retryAfterSeconds: number } {
  if (!lockedUntil) return { locked: false };
  const remainingMs = lockedUntil.getTime() - now.getTime();
  if (remainingMs <= 0) return { locked: false };
  return { locked: true, retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)) };
}

type FailureBucket = {
  count: number;
  windowStartedAt: number;
  blockedUntil: number;
};

function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  return trimmed.length > 0 ? trimmed : 'unknown';
}

function secondsUntil(untilMs: number, nowMs: number): number {
  return Math.max(1, Math.ceil((untilMs - nowMs) / 1000));
}

/**
 * In-memory failed-login limiter. One bucket per process; successful logins do not clear it.
 * Account lockout is persisted separately on user_accounts.locked_until.
 */
export class LoginThrottle {
  private readonly buckets = new Map<string, FailureBucket>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly limits = {
      maxFailures: IP_FAILURE_LIMIT,
      windowMs: IP_FAILURE_WINDOW_MS,
      baseBlockMs: IP_BLOCK_BASE_MS,
      maxBlockMs: IP_BLOCK_MAX_MS,
    },
  ) {}

  check(ip: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const now = this.now();
    const key = normalizeIp(ip);
    const bucket = this.buckets.get(key);
    if (!bucket) return { allowed: true };
    if (bucket.blockedUntil > now) {
      return { allowed: false, retryAfterSeconds: secondsUntil(bucket.blockedUntil, now) };
    }
    if (now - bucket.windowStartedAt >= this.limits.windowMs) {
      this.buckets.delete(key);
    }
    return { allowed: true };
  }

  recordFailure(ip: string): { retryAfterSeconds: number } | null {
    const now = this.now();
    const key = normalizeIp(ip);
    let bucket = this.buckets.get(key);
    if (!bucket || (bucket.blockedUntil <= now && now - bucket.windowStartedAt >= this.limits.windowMs)) {
      bucket = { count: 0, windowStartedAt: now, blockedUntil: 0 };
    }
    if (bucket.blockedUntil > now) {
      return { retryAfterSeconds: secondsUntil(bucket.blockedUntil, now) };
    }
    bucket.count += 1;
    if (bucket.count >= this.limits.maxFailures) {
      const steps = Math.min(bucket.count - this.limits.maxFailures, 16);
      const delay = Math.min(this.limits.baseBlockMs * 2 ** steps, this.limits.maxBlockMs);
      bucket.blockedUntil = now + delay;
    }
    this.buckets.set(key, bucket);
    if (bucket.blockedUntil > now) {
      return { retryAfterSeconds: secondsUntil(bucket.blockedUntil, now) };
    }
    return null;
  }
}

export const loginIpThrottle = new LoginThrottle();

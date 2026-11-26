import { afterEach, describe, expect, it } from 'vitest';
import { decryptPii, encryptPii, hmacBlindIndex } from '../src/crypto';

const DEV_ENC = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const DEV_HMAC = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
/** Ciphertext of "13800001234" under the dev key, fixed IV, AES-256-GCM, v1 layout. */
const FIXED_DEV_CIPHERTEXT =
  'v1:00112233445566778899aabb:0ce064aac28284bde2c0860b9718e531:8c7514a138d18f7ea9c094';

const originalEnv = {
  NODE_ENV: process.env.NODE_ENV,
  PII_ENCRYPTION_KEY: process.env.PII_ENCRYPTION_KEY,
  PII_BLIND_INDEX_KEY: process.env.PII_BLIND_INDEX_KEY,
};

afterEach(() => {
  restore('NODE_ENV', originalEnv.NODE_ENV);
  restore('PII_ENCRYPTION_KEY', originalEnv.PII_ENCRYPTION_KEY);
  restore('PII_BLIND_INDEX_KEY', originalEnv.PII_BLIND_INDEX_KEY);
});

function restore(name: 'NODE_ENV' | 'PII_ENCRYPTION_KEY' | 'PII_BLIND_INDEX_KEY', value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe('PII key guard', () => {
  it('decrypts a fixture encrypted with the raw 32-byte development key', () => {
    process.env.NODE_ENV = 'test';
    process.env.PII_ENCRYPTION_KEY = DEV_ENC;
    expect(decryptPii(FIXED_DEV_CIPHERTEXT)).toBe('13800001234');
  });

  it('keeps that fixture decryptable when the key env var is unset outside production', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.PII_ENCRYPTION_KEY;
    expect(decryptPii(FIXED_DEV_CIPHERTEXT)).toBe('13800001234');
  });

  it('refuses a missing or default encryption key in production', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.PII_ENCRYPTION_KEY;
    expect(() => encryptPii('13800001234')).toThrow(/PII_ENCRYPTION_KEY/);

    process.env.PII_ENCRYPTION_KEY = DEV_ENC.toUpperCase();
    expect(() => encryptPii('13800001234')).toThrow(/PII_ENCRYPTION_KEY/);
  });

  it('refuses a missing or default blind-index key in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.PII_ENCRYPTION_KEY = 'ab'.repeat(32);
    delete process.env.PII_BLIND_INDEX_KEY;
    expect(() => hmacBlindIndex('13800001234')).toThrow(/PII_BLIND_INDEX_KEY/);

    process.env.PII_BLIND_INDEX_KEY = DEV_HMAC;
    expect(() => hmacBlindIndex('13800001234')).toThrow(/PII_BLIND_INDEX_KEY/);
  });

  it('round-trips with a non-default production key and still uses the v1 layout', () => {
    process.env.NODE_ENV = 'production';
    process.env.PII_ENCRYPTION_KEY = 'cd'.repeat(32);
    process.env.PII_BLIND_INDEX_KEY = 'ef'.repeat(32);
    const enc = encryptPii('13800001234');
    expect(enc.startsWith('v1:')).toBe(true);
    expect(decryptPii(enc)).toBe('13800001234');
    expect(hmacBlindIndex(' 13800001234 ')).toBe(hmacBlindIndex('13800001234'));

    process.env.PII_ENCRYPTION_KEY = DEV_ENC;
    process.env.NODE_ENV = 'test';
    expect(() => decryptPii(enc)).toThrow();
  });
});

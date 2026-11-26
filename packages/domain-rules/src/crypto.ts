import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * Development key material. AES-256-GCM and HMAC use these 32 bytes directly
 * (no KDF). Existing ciphertext stays decryptable when the same hex key is configured.
 */
export const DEV_PII_ENCRYPTION_KEY_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
export const DEV_PII_BLIND_INDEX_KEY_HEX = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

const warnedDevKeys = new Set<string>();

export function piiKeyMaterialProblem(
  envVarName: string,
  devDefaultHex: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const configured = env[envVarName]?.trim() ?? '';
  const material = (configured || devDefaultHex).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(material)) {
    return `${envVarName} must be 64 hex characters (32 bytes)`;
  }
  if (env.NODE_ENV !== 'production') return null;
  if (!configured) {
    return `${envVarName} must be set when NODE_ENV=production`;
  }
  if (material === devDefaultHex.toLowerCase()) {
    return `${envVarName} is still the development default and cannot be used when NODE_ENV=production`;
  }
  return null;
}

function getKeyBuffer(envVarName: string, fallbackHex: string): Buffer {
  const problem = piiKeyMaterialProblem(envVarName, fallbackHex);
  if (problem) {
    throw new Error(problem);
  }
  const configured = process.env[envVarName]?.trim() ?? '';
  const material = (configured || fallbackHex).toLowerCase();
  if (
    material === fallbackHex.toLowerCase() &&
    process.env.NODE_ENV !== 'production' &&
    process.env.NODE_ENV !== 'test'
  ) {
    if (!warnedDevKeys.has(envVarName)) {
      warnedDevKeys.add(envVarName);
      console.warn(
        `[mengine-security] WARNING: ${envVarName} is unset or still the development default. NODE_ENV=production will refuse to start.`,
      );
    }
  }
  return Buffer.from(material, 'hex');
}

export function hashPassword(plain: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(plain: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  const derived = scryptSync(plain, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(derived, expected);
}

export function encryptPii(plaintext: string): string {
  const key = getKeyBuffer('PII_ENCRYPTION_KEY', DEV_PII_ENCRYPTION_KEY_HEX);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptPii(ciphertext: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted PII payload format');
  }
  const [, ivHex, tagHex, dataHex] = parts;
  const key = getKeyBuffer('PII_ENCRYPTION_KEY', DEV_PII_ENCRYPTION_KEY_HEX);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return decrypted.toString('utf8');
}

export function hmacBlindIndex(value: string): string {
  const key = getKeyBuffer('PII_BLIND_INDEX_KEY', DEV_PII_BLIND_INDEX_KEY_HEX);
  return createHmac('sha256', key).update(value.trim().toLowerCase()).digest('hex');
}

export function sha256Hex(value: string): string {
  return createHmac('sha256', Buffer.from('token-hash-salt', 'utf8')).update(value).digest('hex');
}

export function maskPhone(phone: string): string {
  const clean = phone.trim();
  if (clean.length >= 11) {
    return `${clean.slice(0, 3)}****${clean.slice(-4)}`;
  }
  if (clean.length >= 4) {
    return `${clean.slice(0, 2)}****${clean.slice(-2)}`;
  }
  return '****';
}

export function maskBankAccount(accountNo: string): string {
  const clean = accountNo.replace(/\s+/g, '');
  if (clean.length <= 4) return '****';
  return `**** **** **** ${clean.slice(-4)}`;
}

export function maskPersonName(name: string): string {
  const clean = name.trim();
  if (clean.length <= 1) return '*';
  return `${clean[0]}${'*'.repeat(clean.length - 1)}`;
}

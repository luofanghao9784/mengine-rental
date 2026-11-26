export const DEV_APP_DB_PASSWORD = 'mengine_app_dev';
const PASSWORD_QUOTE = '$mengine_pw$';

export function databasePassword(databaseUrl: string | undefined): string | null {
  if (!databaseUrl?.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return null;
  }
  if (!parsed.password) return null;
  try {
    return decodeURIComponent(parsed.password);
  } catch {
    return parsed.password;
  }
}

/**
 * Password for the NOBYPASSRLS role `mengine_app`.
 * Prefers APP_DB_PASSWORD, otherwise the password embedded in DATABASE_URL.
 * Outside production, a missing value stays the development password and warns.
 */
export function resolveAppDbPassword(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (message) => {
    console.warn(`[mengine-security] WARNING: ${message}`);
  },
): string {
  const explicit = env.APP_DB_PASSWORD?.trim() ?? '';
  const fromUrl = databasePassword(env.DATABASE_URL);
  if (explicit && fromUrl && explicit !== fromUrl) {
    throw new Error('APP_DB_PASSWORD does not match the password embedded in DATABASE_URL');
  }
  const password = explicit || fromUrl || '';
  const insecure = password.length === 0 || password === DEV_APP_DB_PASSWORD;
  if (env.NODE_ENV === 'production' && insecure) {
    throw new Error(
      'APP_DB_PASSWORD (or the password in DATABASE_URL) must be set to a value other than the development default mengine_app_dev when NODE_ENV=production',
    );
  }
  if (insecure && env.NODE_ENV !== 'production' && env.NODE_ENV !== 'test') {
    warn(
      'runtime role mengine_app is using the development password mengine_app_dev. NODE_ENV=production will refuse to start.',
    );
  }
  return password || DEV_APP_DB_PASSWORD;
}

/**
 * Password `ensureAppRoleLogin` writes onto role `mengine_app`.
 * `APP_DB_PASSWORD` wins; if `DATABASE_URL` also has a password they must match.
 * `DATABASE_URL`, when set, must be the `mengine_app` user so another role's
 * password is not copied onto the runtime role.
 */
export function resolveAppRoleLoginPassword(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (message) => {
    console.warn(`[mengine-security] WARNING: ${message}`);
  },
): string {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (databaseUrl) {
    let parsed: URL;
    try {
      parsed = new URL(databaseUrl);
    } catch {
      throw new Error('DATABASE_URL is not a valid URL');
    }
    const username = decodeURIComponent(parsed.username);
    if (username !== 'mengine_app') {
      throw new Error(
        `DATABASE_URL must connect as mengine_app (found ${username || 'no username'}). Refusing to copy another role's password onto mengine_app.`,
      );
    }
  }
  return resolveAppDbPassword(env, warn);
}

/** Dollar-quoted so a password cannot escape the ALTER ROLE statement. */
export function alterMengineAppPasswordStatement(password: string): string {
  if (password.length === 0) {
    throw new Error('APP_DB_PASSWORD is empty');
  }
  if (password.includes('\0')) {
    throw new Error('APP_DB_PASSWORD contains a NUL byte');
  }
  if (password.includes(PASSWORD_QUOTE)) {
    throw new Error('APP_DB_PASSWORD contains the reserved delimiter $mengine_pw$');
  }
  return `ALTER ROLE mengine_app WITH LOGIN PASSWORD ${PASSWORD_QUOTE}${password}${PASSWORD_QUOTE}`;
}

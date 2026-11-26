import { describe, expect, it } from 'vitest';
import {
  alterMengineAppPasswordStatement,
  resolveAppDbPassword,
  resolveAppRoleLoginPassword,
} from '../src/app-db-password';

const silent = () => {};

describe('mengine_app password', () => {
  it('uses the development password outside production when none is configured', () => {
    expect(resolveAppDbPassword({ NODE_ENV: 'test' }, silent)).toBe('mengine_app_dev');
  });

  it('reads the password from DATABASE_URL and percent-decodes it', () => {
    expect(
      resolveAppDbPassword(
        {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://mengine_app:p%40ss%3Aword@127.0.0.1:5432/mengine_rental',
        },
        silent,
      ),
    ).toBe('p@ss:word');
  });

  it('requires APP_DB_PASSWORD to match DATABASE_URL', () => {
    expect(() =>
      resolveAppDbPassword(
        {
          NODE_ENV: 'development',
          APP_DB_PASSWORD: 'one-password',
          DATABASE_URL: 'postgresql://mengine_app:other-password@127.0.0.1:5432/mengine_rental',
        },
        silent,
      ),
    ).toThrow(/does not match/);
  });

  it('refuses a missing or development password in production', () => {
    expect(() => resolveAppDbPassword({ NODE_ENV: 'production' }, silent)).toThrow(/mengine_app_dev/);
    expect(() =>
      resolveAppDbPassword(
        {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://mengine_app:mengine_app_dev@127.0.0.1:5432/mengine_rental',
        },
        silent,
      ),
    ).toThrow(/mengine_app_dev/);
    expect(() =>
      resolveAppDbPassword(
        {
          NODE_ENV: 'production',
          APP_DB_PASSWORD: 'mengine_app_dev',
          DATABASE_URL: 'postgresql://mengine_app:mengine_app_dev@127.0.0.1:5432/mengine_rental',
        },
        silent,
      ),
    ).toThrow(/mengine_app_dev/);
  });

  it('dollar-quotes the role password so it cannot break out of the statement', () => {
    const sql = alterMengineAppPasswordStatement("p'w; DROP ROLE mengine_app; --");
    expect(sql).toBe(
      "ALTER ROLE mengine_app WITH LOGIN PASSWORD $mengine_pw$p'w; DROP ROLE mengine_app; --$mengine_pw$",
    );
  });

  it('rejects a password that contains the dollar-quote tag', () => {
    expect(() => alterMengineAppPasswordStatement('bad$mengine_pw$tag')).toThrow(/delimiter/);
  });

  it('prefers APP_DB_PASSWORD when it matches DATABASE_URL for the app role', () => {
    expect(
      resolveAppRoleLoginPassword(
        {
          NODE_ENV: 'production',
          APP_DB_PASSWORD: 'rotated-app-secret',
          DATABASE_URL: 'postgresql://mengine_app:rotated-app-secret@127.0.0.1:5432/mengine_rental',
        },
        silent,
      ),
    ).toBe('rotated-app-secret');
  });

  it('refuses to copy a non-app role password onto mengine_app', () => {
    expect(() =>
      resolveAppRoleLoginPassword(
        {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://mengine_migrator:migrator-secret@127.0.0.1:5432/mengine_rental',
        },
        silent,
      ),
    ).toThrow(/mengine_app/);
  });

  it('rejects an APP_DB_PASSWORD that disagrees with DATABASE_URL', () => {
    expect(() =>
      resolveAppRoleLoginPassword(
        {
          NODE_ENV: 'test',
          APP_DB_PASSWORD: 'from-env',
          DATABASE_URL: 'postgresql://mengine_app:from-url@127.0.0.1:5432/mengine_rental',
        },
        silent,
      ),
    ).toThrow(/does not match/);
  });
});

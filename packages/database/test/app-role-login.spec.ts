import { afterEach, describe, expect, it } from 'vitest';
import { ensureAppRoleLogin, syncPasswordRequested } from '../scripts/migrate';

const originalAppPassword = process.env.APP_DB_PASSWORD;
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalNodeEnv = process.env.NODE_ENV;

afterEach(() => {
  if (originalAppPassword === undefined) delete process.env.APP_DB_PASSWORD;
  else process.env.APP_DB_PASSWORD = originalAppPassword;
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
});

describe('sync-password flag', () => {
  it('is recognized by bootstrap-style and migrate-style argument lists', () => {
    expect(syncPasswordRequested(['--reset', '--sync-password'])).toBe(true);
    expect(syncPasswordRequested(['baseline', '--sync-password'])).toBe(true);
    expect(syncPasswordRequested(['deploy'])).toBe(false);
    expect(syncPasswordRequested(['dev', '--name', 'add_column'])).toBe(false);
  });
});

describe('ensureAppRoleLogin', () => {
  function clientRecording(calls: Array<{ sql: string; params?: unknown[] }>) {
    return {
      async query(sql: string, params?: unknown[]) {
        calls.push({ sql, params });
        if (sql.includes('FROM pg_roles')) {
          return {
            rows: [
              {
                rolcanlogin: true,
                rolsuper: false,
                rolbypassrls: false,
                rolcreatedb: false,
                rolcreaterole: false,
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
  }

  it('leaves an existing LOGIN password unchanged unless --sync-password is set', async () => {
    process.env.NODE_ENV = 'test';
    process.env.APP_DB_PASSWORD = 'rotated-app-secret';
    process.env.DATABASE_URL = 'postgresql://mengine_app:rotated-app-secret@127.0.0.1:5432/mengine_rental';
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    await ensureAppRoleLogin(clientRecording(calls) as never, { appRoleLogin: true }, false);
    expect(calls.some((call) => call.sql.includes('mengine.app_role_password'))).toBe(false);
  });

  it('syncs the resolved password even when the role can already log in', async () => {
    process.env.NODE_ENV = 'test';
    process.env.APP_DB_PASSWORD = 'rotated-app-secret';
    process.env.DATABASE_URL = 'postgresql://mengine_app:rotated-app-secret@127.0.0.1:5432/mengine_rental';
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    await ensureAppRoleLogin(clientRecording(calls) as never, { appRoleLogin: true }, true);
    const setPassword = calls.find((call) => call.sql.includes('mengine.app_role_password') && call.params);
    expect(setPassword?.params).toEqual(['rotated-app-secret']);
  });

  it('sets a password when the role cannot log in yet', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.APP_DB_PASSWORD;
    process.env.DATABASE_URL = 'postgresql://mengine_app:first-login-secret@127.0.0.1:5432/mengine_rental';
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    await ensureAppRoleLogin(clientRecording(calls) as never, { appRoleLogin: false }, false);
    const setPassword = calls.find((call) => call.sql.includes('mengine.app_role_password') && call.params);
    expect(setPassword?.params).toEqual(['first-login-secret']);
  });
});

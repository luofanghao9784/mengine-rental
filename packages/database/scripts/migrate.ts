import path from 'node:path';
import { spawnSync } from 'node:child_process';
import dotenv from 'dotenv';
import { Client } from 'pg';

const PACKAGE_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(PACKAGE_DIR, '../..');
const SCHEMA_PATH = path.join(PACKAGE_DIR, 'prisma/schema.prisma');
const PRISMA_BIN = path.join(PACKAGE_DIR, 'node_modules/.bin/prisma');

export const BASELINE_MIGRATION = '20251126000000_baseline';

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

interface SchemaState {
  hasCompanies: boolean;
  hasM1: boolean;
  hasRlsFunction: boolean;
  hasSeedFunction: boolean;
  companiesRlsForced: boolean;
  hasAppRole: boolean;
  appRoleSuper: boolean;
  appRoleBypass: boolean;
  appRoleLogin: boolean;
  migrationTableExists: boolean;
  baselineApplied: boolean;
}

function migratorUrl(): string {
  const url = process.env.MIGRATOR_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) {
    throw new Error('MIGRATOR_DATABASE_URL is required');
  }
  return url;
}

function appPasswordFromEnv(): string | null {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) return null;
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
  if (!parsed.password) return null;
  return decodeURIComponent(parsed.password);
}

async function withMigrator<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: migratorUrl() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function readSchemaState(client: Client): Promise<SchemaState> {
  const probe = await client.query<{
    has_companies: boolean;
    has_m1: boolean;
    has_rls_function: boolean;
    has_seed_function: boolean;
    companies_rls_forced: boolean;
    has_app_role: boolean;
    app_role_super: boolean;
    app_role_bypass: boolean;
    app_role_login: boolean;
  }>(`
    SELECT
      to_regclass('public.companies') IS NOT NULL AS has_companies,
      (
        to_regclass('public.butler_assignment_records') IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'housings'
            AND column_name = 'trust_type'
        )
      ) AS has_m1,
      to_regprocedure('public.app_current_company_id()') IS NOT NULL AS has_rls_function,
      to_regprocedure('public.seed_company_defaults(uuid)') IS NOT NULL AS has_seed_function,
      COALESCE((
        SELECT c.relrowsecurity AND c.relforcerowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'companies'
      ), false) AS companies_rls_forced,
      EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mengine_app') AS has_app_role,
      COALESCE((SELECT rolsuper FROM pg_roles WHERE rolname = 'mengine_app'), false) AS app_role_super,
      COALESCE((SELECT rolbypassrls FROM pg_roles WHERE rolname = 'mengine_app'), false) AS app_role_bypass,
      COALESCE((SELECT rolcanlogin FROM pg_roles WHERE rolname = 'mengine_app'), false) AS app_role_login
  `);
  const row = probe.rows[0];
  if (!row) {
    throw new Error('Failed to read database schema state');
  }

  const table = await client.query<{ exists: boolean }>(`
    SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS exists
  `);
  const migrationTableExists = Boolean(table.rows[0]?.exists);
  let baselineApplied = false;
  if (migrationTableExists) {
    const applied = await client.query<{ applied: boolean }>(
      `
        SELECT EXISTS (
          SELECT 1
          FROM "_prisma_migrations"
          WHERE migration_name = $1
            AND finished_at IS NOT NULL
            AND rolled_back_at IS NULL
        ) AS applied
      `,
      [BASELINE_MIGRATION],
    );
    baselineApplied = Boolean(applied.rows[0]?.applied);
  }

  return {
    hasCompanies: row.has_companies,
    hasM1: row.has_m1,
    hasRlsFunction: row.has_rls_function,
    hasSeedFunction: row.has_seed_function,
    companiesRlsForced: row.companies_rls_forced,
    hasAppRole: row.has_app_role,
    appRoleSuper: row.app_role_super,
    appRoleBypass: row.app_role_bypass,
    appRoleLogin: row.app_role_login,
    migrationTableExists,
    baselineApplied,
  };
}

function runPrisma(args: string[]): number {
  const result = spawnSync(PRISMA_BIN, [...args, '--schema', SCHEMA_PATH], {
    cwd: PACKAGE_DIR,
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

function refuseUnbaselinedExisting(state: SchemaState): void {
  if (!state.hasCompanies || state.baselineApplied) return;
  throw new Error(
    [
      'This database already has application tables but no applied baseline migration.',
      'Replaying 20251126000000_baseline would fail on existing objects and is not a data-preserving upgrade.',
      'Run `pnpm db:migrate:baseline` to mark the baseline applied without executing it, then deploy only later migrations.',
      'An empty database should use `pnpm db:migrate` instead.',
    ].join('\n'),
  );
}

function assertBaselineMatchesBootstrappedSchema(state: SchemaState): void {
  const problems: string[] = [];
  if (!state.hasCompanies) {
    problems.push('public.companies is missing. This database is empty; run `pnpm db:migrate` (do not baseline).');
  }
  if (state.hasCompanies && !state.hasM1) {
    problems.push(
      'M1 leasing objects are missing (public.butler_assignment_records or housings.trust_type). This is older than the ba1b885 schema. Apply docs/architecture/database/04-m1-leasing-parity.sql once with mengine_migrator, then rerun baseline. There is no package script for that historical file.',
    );
  }
  if (state.hasCompanies && !state.hasRlsFunction) {
    problems.push('app_current_company_id() is missing. RLS setup from 02-rls-and-constraints.sql was not applied.');
  }
  if (state.hasCompanies && !state.companiesRlsForced) {
    problems.push('public.companies does not have ENABLE + FORCE ROW LEVEL SECURITY.');
  }
  if (state.hasCompanies && !state.hasSeedFunction) {
    problems.push(
      'seed_company_defaults(uuid) is missing. A ba1b885 bootstrap created that function. Copy only the function statement from packages/database/prisma/migrations/20251126000000_baseline/migration.sql, apply it with mengine_migrator, then rerun baseline. Do not execute the rest of that file.',
    );
  }
  if (!state.hasAppRole) {
    problems.push('Role mengine_app does not exist.');
  } else if (state.appRoleSuper || state.appRoleBypass) {
    problems.push('Role mengine_app is SUPERUSER or BYPASSRLS. Refusing to baseline a database whose runtime role bypasses FORCE RLS.');
  }
  if (problems.length > 0) {
    throw new Error(['Refusing to baseline this database:', ...problems.map((p) => `- ${p}`)].join('\n'));
  }
}

async function ensureAppRoleLogin(client: Client, state: SchemaState, syncPassword: boolean): Promise<void> {
  const password = appPasswordFromEnv();
  const mustSetPassword = !state.appRoleLogin || syncPassword;
  if (!mustSetPassword) {
    console.log('[db:migrate] mengine_app can already log in; leaving its password unchanged.');
  } else {
    if (!password) {
      throw new Error(
        'mengine_app cannot log in yet (or --sync-password was set) and DATABASE_URL has no password for mengine_app.',
      );
    }
    await client.query('BEGIN');
    try {
      await client.query(`SELECT set_config('mengine.app_role_password', $1, true)`, [password]);
      await client.query(`
        DO $do$
        BEGIN
          EXECUTE format(
            'ALTER ROLE mengine_app WITH LOGIN PASSWORD %L',
            current_setting('mengine.app_role_password')
          );
        END
        $do$;
      `);
      await client.query(`SELECT set_config('mengine.app_role_password', '', true)`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    console.log('[db:migrate] Set mengine_app LOGIN password from DATABASE_URL.');
  }

  const role = await client.query<{
    rolcanlogin: boolean;
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcreatedb: boolean;
    rolcreaterole: boolean;
  }>(`
    SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
    FROM pg_roles
    WHERE rolname = 'mengine_app'
  `);
  const row = role.rows[0];
  if (!row?.rolcanlogin || row.rolsuper || row.rolbypassrls || row.rolcreatedb || row.rolcreaterole) {
    throw new Error(
      'mengine_app must be LOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE after migrate. Refusing to leave a runtime role that bypasses RLS.',
    );
  }
}

async function printMigrationHistory(client: Client): Promise<void> {
  const rows = await client.query<{ migration_name: string; finished: boolean }>(`
    SELECT migration_name, (finished_at IS NOT NULL AND rolled_back_at IS NULL) AS finished
    FROM "_prisma_migrations"
    ORDER BY migration_name
  `);
  for (const row of rows.rows) {
    console.log(`[db:migrate] ${row.finished ? 'applied' : 'NOT finished'}: ${row.migration_name}`);
  }
}

export async function deployMigrations(options?: { syncPassword?: boolean }): Promise<void> {
  await withMigrator(async (client) => {
    const state = await readSchemaState(client);
    refuseUnbaselinedExisting(state);
  });
  const status = runPrisma(['migrate', 'deploy']);
  if (status !== 0) {
    process.exit(status);
  }
  await withMigrator(async (client) => {
    const state = await readSchemaState(client);
    await ensureAppRoleLogin(client, state, Boolean(options?.syncPassword));
    await printMigrationHistory(client);
  });
}

export async function baselineExistingDatabase(options?: { syncPassword?: boolean }): Promise<void> {
  await withMigrator(async (client) => {
    const state = await readSchemaState(client);
    assertBaselineMatchesBootstrappedSchema(state);
    if (state.baselineApplied) {
      console.log(`[db:migrate] ${BASELINE_MIGRATION} is already recorded. Deploying any later migrations only.`);
      return;
    }
    console.log(
      `[db:migrate] Marking ${BASELINE_MIGRATION} applied without executing SQL. Existing rows are not modified.`,
    );
  });

  await withMigrator(async (client) => {
    const state = await readSchemaState(client);
    if (state.baselineApplied) return;
    const status = runPrisma(['migrate', 'resolve', '--applied', BASELINE_MIGRATION]);
    if (status !== 0) {
      process.exit(status);
    }
  });

  const deployStatus = runPrisma(['migrate', 'deploy']);
  if (deployStatus !== 0) {
    process.exit(deployStatus);
  }

  await withMigrator(async (client) => {
    const state = await readSchemaState(client);
    if (!state.baselineApplied) {
      throw new Error(`${BASELINE_MIGRATION} was not recorded as applied.`);
    }
    await ensureAppRoleLogin(client, state, Boolean(options?.syncPassword));
    await printMigrationHistory(client);
    console.log('[db:migrate] Baseline complete. Schema history is versioned. No seed data was written or deleted.');
  });
}

export async function devMigrations(extraArgs: string[], options?: { syncPassword?: boolean }): Promise<void> {
  await withMigrator(async (client) => {
    const state = await readSchemaState(client);
    refuseUnbaselinedExisting(state);
  });
  const status = runPrisma(['migrate', 'dev', ...extraArgs]);
  if (status !== 0) {
    process.exit(status);
  }
  await withMigrator(async (client) => {
    const state = await readSchemaState(client);
    if (!state.hasAppRole) return;
    await ensureAppRoleLogin(client, state, Boolean(options?.syncPassword));
  });
}

function flagValue(argv: string[], flag: string): boolean {
  return argv.includes(flag);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const [command, ...rest] = argv;
  const syncPassword = flagValue(argv, '--sync-password');
  const extra = rest.filter((arg) => arg !== '--sync-password');

  if (command === 'deploy') {
    await deployMigrations({ syncPassword });
    return;
  }
  if (command === 'baseline') {
    await baselineExistingDatabase({ syncPassword });
    return;
  }
  if (command === 'dev') {
    // `pnpm db:migrate:dev -- --name foo` forwards the `--` separator as an argument.
    const devArgs = extra[0] === '--' ? extra.slice(1) : extra;
    await devMigrations(devArgs, { syncPassword });
    return;
  }
  throw new Error('Usage: tsx scripts/migrate.ts <deploy|dev|baseline> [--sync-password] [prisma migrate dev args...]');
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('[db:migrate] Failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

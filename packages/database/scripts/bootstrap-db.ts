import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { deployMigrations } from './migrate';
import { seedAll } from './seed';

const ROOT_DIR = path.resolve(__dirname, '../../..');
dotenv.config({ path: path.join(ROOT_DIR, '.env') });

/**
 * Local convenience for an empty database: apply versioned migrations, then seed.
 * Existing unbaselined databases are refused by deployMigrations. Use
 * `pnpm db:migrate:baseline` for those. `--reset` drops the public schema first.
 */
async function resetPublicSchema(): Promise<void> {
  const migratorUrl = process.env.MIGRATOR_DATABASE_URL || process.env.DATABASE_URL;
  if (!migratorUrl) {
    throw new Error('MIGRATOR_DATABASE_URL is required');
  }
  console.log('[bootstrap-db] --reset: dropping schema public (all data in this database). Roles are kept.');
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await client.query(`
      DROP SCHEMA IF EXISTS public CASCADE;
      CREATE SCHEMA public;
      GRANT ALL ON SCHEMA public TO CURRENT_USER;
      GRANT USAGE ON SCHEMA public TO PUBLIC;
    `);
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  if (args.has('--reset')) {
    await resetPublicSchema();
  }
  await deployMigrations({ syncPassword: args.has('--sync-password') });
  await seedAll();
  console.log('[bootstrap-db] Migrations applied and seed completed.');
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('[bootstrap-db] Failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

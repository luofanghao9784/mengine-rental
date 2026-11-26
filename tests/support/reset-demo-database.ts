import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { createMigratorPrismaClient } from '../../packages/database/src/client';
import { seedCleanRoomDemo } from '../../packages/database/scripts/seed-demo';

const ROOT_DIR = path.resolve(__dirname, '../..');

/**
 * Return the shared demo database to the bootstrap seed.
 * Truncates every public table, then replays `seedCleanRoomDemo` (which also
 * loads the QFT extension seed). Schema DDL is left in place so this stays
 * independent of migration rewrites.
 */
export async function resetDemoDatabase(): Promise<void> {
  dotenv.config({ path: path.join(ROOT_DIR, '.env') });
  const url = process.env.MIGRATOR_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) {
    throw new Error('MIGRATOR_DATABASE_URL is required to reset the demo database');
  }

  const pg = new Client({ connectionString: url });
  await pg.connect();
  try {
    const exists = await pg.query<{ tbl: string | null }>(`SELECT to_regclass('public.companies')::text AS tbl`);
    if (!exists.rows[0]?.tbl) {
      throw new Error('public.companies is missing. Run `pnpm db:bootstrap` before the test suite.');
    }
    await pg.query(`SET lock_timeout = '15s'`);
    const listed = await pg.query<{ sql: string | null }>(`
      SELECT 'TRUNCATE TABLE ' || string_agg(format('%I.%I', schemaname, tablename), ', ')
        || ' RESTART IDENTITY CASCADE' AS sql
      FROM pg_tables
      WHERE schemaname = 'public'
    `);
    const sql = listed.rows[0]?.sql;
    if (!sql) {
      throw new Error('No public tables to reset. Run `pnpm db:bootstrap` before the test suite.');
    }
    await pg.query(sql);
    // Replay platform catalogs (permission tree, IoT brands) and seed_company_defaults().
    const seedRefSql = fs.readFileSync(
      path.join(ROOT_DIR, 'docs/architecture/database/03-seed-reference.sql'),
      'utf8',
    );
    await pg.query(seedRefSql);
  } finally {
    await pg.end();
  }

  const prisma = createMigratorPrismaClient(url);
  try {
    await seedCleanRoomDemo(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

if (typeof require !== 'undefined' && require.main === module) {
  resetDemoDatabase()
    .then(() => {
      console.log('[reset-demo-database] Demo database restored to the bootstrap seed.');
    })
    .catch((err) => {
      console.error('[reset-demo-database] Failed:', err);
      process.exit(1);
    });
}

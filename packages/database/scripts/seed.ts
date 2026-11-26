import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { createMigratorPrismaClient } from '../src/client';
import { DEMO_IDS, seedCleanRoomDemo } from './seed-demo';
import { seedQftExtendedDemo } from './seed-qft-extensions';

const ROOT_DIR = path.resolve(__dirname, '../../..');
const REFERENCE_SEED_SQL = path.join(ROOT_DIR, 'docs/architecture/database/03-seed-reference.sql');

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

/**
 * Reference catalog + demo tenants. Idempotent.
 * Schema migrations do not call this. Do not run it against a production
 * database that should not receive the clean-room demo companies.
 */
export async function seedAll(): Promise<void> {
  const migratorUrl = process.env.MIGRATOR_DATABASE_URL || process.env.DATABASE_URL;
  if (!migratorUrl) {
    throw new Error('MIGRATOR_DATABASE_URL is required');
  }

  const referenceSql = fs.readFileSync(REFERENCE_SEED_SQL, 'utf8');
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    console.log('[db:seed] Applying reference catalog (03-seed-reference.sql)...');
    await client.query(referenceSql);
  } finally {
    await client.end();
  }

  const prisma = createMigratorPrismaClient(migratorUrl);
  try {
    const demoAlreadyPresent = await prisma.company.findUnique({
      where: { id: DEMO_IDS.companyAlpha },
      select: { id: true },
    });
    console.log('[db:seed] Seeding clean-room demo companies (skips when Demo Alpha already exists)...');
    await seedCleanRoomDemo(prisma);
    if (demoAlreadyPresent) {
      console.log('[db:seed] Seeding QFT extension rows (skipDuplicates)...');
      await seedQftExtendedDemo(prisma);
    }
  } finally {
    await prisma.$disconnect();
  }
  console.log('[db:seed] Completed.');
}

if (require.main === module) {
  seedAll().catch((error: unknown) => {
    console.error('[db:seed] Failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

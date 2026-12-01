import { Prisma, PrismaClient } from '@prisma/client';

export { Prisma, PrismaClient };
export type * from '@prisma/client';

export type TenantTxClient = Prisma.TransactionClient;

export function createRuntimePrismaClient(databaseUrl = process.env.DATABASE_URL): PrismaClient {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required for runtime Prisma client');
  }
  return new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });
}

export function createMigratorPrismaClient(
  migratorUrl = process.env.MIGRATOR_DATABASE_URL || process.env.DATABASE_URL,
): PrismaClient {
  if (!migratorUrl) {
    throw new Error('MIGRATOR_DATABASE_URL is required for migrator Prisma client');
  }
  return new PrismaClient({
    datasources: { db: { url: migratorUrl } },
  });
}

/**
 * Executes a callback inside a transaction-local PostgreSQL RLS context.
 * Uses set_config(..., true) so `app.current_company_id` automatically clears
 * upon COMMIT or ROLLBACK, making it 100% safe under PgBouncer transaction pooling.
 */
export async function runInTenantTx<T>(
  prisma: PrismaClient,
  companyId: string,
  fn: (tx: TenantTxClient) => Promise<T>,
  options?: { isolationLevel: Prisma.TransactionIsolationLevel },
): Promise<T> {
  if (!companyId) {
    throw new Error('companyId is required for RLS tenant transaction');
  }
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_company_id', ${companyId}, true)`;
    return fn(tx);
  }, options);
}

export interface AuthCompanyChoice {
  company_id: string;
  company_code: string;
  company_name: string;
  member_id: string;
  employment_status: string;
}

/**
 * Invokes SECURITY DEFINER PostgreSQL lookup function during authentication
 * before app.current_company_id is bound.
 */
export async function listUserCompaniesViaRlsHelper(
  prisma: PrismaClient,
  userId: string,
): Promise<AuthCompanyChoice[]> {
  return prisma.$queryRaw<AuthCompanyChoice[]>`
    SELECT company_id, company_code, company_name, member_id, employment_status::text
    FROM auth_list_user_companies(${userId}::uuid)
  `;
}

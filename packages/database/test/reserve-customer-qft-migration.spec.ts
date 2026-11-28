import path from 'node:path';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRuntimePrismaClient, runInTenantTx } from '../src/client';
import { DEMO_IDS } from '../scripts/seed-demo';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * 储备客源补列迁移：demand_kind 默认 RENT，其余新列可空、无默认值。
 * 迁移目录 `20261129040000_reserve_customer_qft_fields`。
 */
describe('储备客源补列迁移（第3批 PR17）', () => {
  const runtimePrisma = createRuntimePrismaClient(process.env.DATABASE_URL);

  beforeAll(async () => {
    await runtimePrisma.$connect();
  });

  afterAll(async () => {
    await runtimePrisma.$disconnect();
  });

  it('demand_kind 非空默认 RENT，其余三列可空且无默认值', async () => {
    const columns = await runtimePrisma.$queryRaw<
      Array<{ column_name: string; is_nullable: string; column_default: string | null; data_type: string }>
    >`
      SELECT column_name, is_nullable, column_default, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'reserve_customers'
        AND column_name IN ('demand_kind', 'contact_type', 'data_source', 'created_by_member_id')
      ORDER BY column_name;
    `;
    expect(columns).toHaveLength(4);
    const byName = new Map(columns.map((c) => [c.column_name, c]));

    const demandKind = byName.get('demand_kind')!;
    expect(demandKind.is_nullable).toBe('NO');
    expect(demandKind.column_default).toContain('RENT');

    for (const name of ['contact_type', 'data_source', 'created_by_member_id']) {
      const column = byName.get(name)!;
      expect(column.is_nullable, `${name} 必须可空`).toBe('YES');
      expect(column.column_default, `${name} 不应带默认值`).toBeNull();
    }
    expect(byName.get('created_by_member_id')!.data_type).toBe('uuid');
  });

  it('旧行（只写必填列）读出 demandKind=RENT，其余新列为 null', async () => {
    const inserted = await runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
      const store = await tx.storeFront.findFirstOrThrow({ where: { companyId: DEMO_IDS.companyAlpha } });
      return tx.reserveCustomer.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          storeId: store.id,
          clientSurname: `测试-勿用 迁移旧行 ${Date.now()}`,
        },
      });
    });

    try {
      expect(inserted.demandKind).toBe('RENT');
      expect(inserted.contactType).toBeNull();
      expect(inserted.dataSource).toBeNull();
      expect(inserted.createdByMemberId).toBeNull();
      expect(inserted.clientState).toBe('FOLLOWING');
      expect(inserted.publicOrPrivate).toBe(1);
    } finally {
      await runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        await tx.reserveCustomer.deleteMany({ where: { id: inserted.id } });
      });
    }
  });

  it('补列迁移不改 RLS：reserve_customers 仍为 ENABLE + FORCE 且带 company_id 策略', async () => {
    const rows = await runtimePrisma.$queryRaw<
      Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policy_count: number; policy_qual: string | null }>
    >`
      SELECT c.relrowsecurity, c.relforcerowsecurity,
             COUNT(p.policyname)::int AS policy_count,
             MAX(p.qual) AS policy_qual
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = 'reserve_customers'
      GROUP BY c.relrowsecurity, c.relforcerowsecurity;
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0].relrowsecurity).toBe(true);
    expect(rows[0].relforcerowsecurity).toBe(true);
    expect(rows[0].policy_count).toBe(1);
    expect(rows[0].policy_qual).toContain('company_id');
  });
});

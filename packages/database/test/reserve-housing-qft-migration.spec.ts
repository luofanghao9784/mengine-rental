import path from 'node:path';
import dotenv from 'dotenv';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRuntimePrismaClient, runInTenantTx } from '../src/client';
import { DEMO_IDS } from '../scripts/seed-demo';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * 储备房源补列迁移：新列全部可空、旧行读出不变。
 * 迁移目录 `20261129030000_reserve_housing_qft_fields`（下半截补列见
 * `20261130090000_reserve_housing_detail_trusteeship_fields`）。
 */
describe('储备房源补列迁移（第3批 PR16 / 第9批 9.1）', () => {
  const runtimePrisma = createRuntimePrismaClient(process.env.DATABASE_URL);

  beforeAll(async () => {
    await runtimePrisma.$connect();
  });

  afterAll(async () => {
    await runtimePrisma.$disconnect();
  });

  it('新列全部可空，且没有默认值约束', async () => {
    const columns = await runtimePrisma.$queryRaw<
      Array<{ column_name: string; is_nullable: string; column_default: string | null; data_type: string }>
    >`
      SELECT column_name, is_nullable, column_default, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'reserve_housings'
        AND column_name IN (
          'area_name','business_area_name','door_number',
          'layout_rooms','layout_halls','layout_baths','layout_kitchens',
          'building_area','inner_area','building_no','floor_no','unit_no',
          'suitable_types','expected_payment','entrust_type','key_note',
          'detail_info','creator_member_id',
          'owner_salutation','trusteeship_info','remark','housing_status'
        )
      ORDER BY column_name;
    `;

    expect(columns).toHaveLength(22);
    for (const column of columns) {
      expect(column.is_nullable, `${column.column_name} 必须可空`).toBe('YES');
      expect(column.column_default, `${column.column_name} 不应带默认值`).toBeNull();
    }

    const types = new Map(columns.map((c) => [c.column_name, c.data_type]));
    expect(types.get('layout_rooms')).toBe('integer');
    expect(types.get('building_area')).toBe('numeric');
    expect(types.get('suitable_types')).toBe('jsonb');
    expect(types.get('detail_info')).toBe('jsonb');
    expect(types.get('trusteeship_info')).toBe('jsonb');
    expect(types.get('owner_salutation')).toBe('character varying');
    expect(types.get('remark')).toBe('character varying');
    expect(types.get('housing_status')).toBe('character varying');
    expect(types.get('creator_member_id')).toBe('uuid');
  });

  it('旧行（只写必填列）读出时新列全是 null，已有列不受影响', async () => {
    const inserted = await runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
      const store = await tx.storeFront.findFirstOrThrow({ where: { companyId: DEMO_IDS.companyAlpha } });
      return tx.reserveHousing.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          storeId: store.id,
          businessType: 'WHOLE',
          propertyAddress: `测试-勿用 迁移旧行 ${Date.now()}`,
          expectedPrice: '1800.00',
        },
      });
    });

    try {
      expect(inserted.areaName).toBeNull();
      expect(inserted.businessAreaName).toBeNull();
      expect(inserted.doorNumber).toBeNull();
      expect(inserted.layoutRooms).toBeNull();
      expect(inserted.layoutHalls).toBeNull();
      expect(inserted.layoutBaths).toBeNull();
      expect(inserted.layoutKitchens).toBeNull();
      expect(inserted.buildingArea).toBeNull();
      expect(inserted.innerArea).toBeNull();
      expect(inserted.buildingNo).toBeNull();
      expect(inserted.floorNo).toBeNull();
      expect(inserted.unitNo).toBeNull();
      expect(inserted.suitableTypes).toBeNull();
      expect(inserted.expectedPayment).toBeNull();
      expect(inserted.entrustType).toBeNull();
      expect(inserted.keyNote).toBeNull();
      expect(inserted.detailInfo).toBeNull();
      expect(inserted.ownerSalutation).toBeNull();
      expect(inserted.trusteeshipInfo).toBeNull();
      expect(inserted.remark).toBeNull();
      expect(inserted.housingStatus).toBeNull();
      expect(inserted.creatorMemberId).toBeNull();
      expect(inserted.expectedPrice?.toString()).toBe('1800');
      expect(inserted.auditStatus).toBe('PENDING');
    } finally {
      await runInTenantTx(runtimePrisma, DEMO_IDS.companyAlpha, async (tx) => {
        await tx.reserveHousing.deleteMany({ where: { id: inserted.id } });
      });
    }
  });

  it('补列迁移不改 RLS：reserve_housings 仍为 ENABLE + FORCE 且带 company_id 策略', async () => {
    const rows = await runtimePrisma.$queryRaw<
      Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean; policy_count: number; policy_qual: string | null }>
    >`
      SELECT c.relrowsecurity, c.relforcerowsecurity,
             COUNT(p.policyname)::int AS policy_count,
             MAX(p.qual) AS policy_qual
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = 'reserve_housings'
      GROUP BY c.relrowsecurity, c.relforcerowsecurity;
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0].relrowsecurity).toBe(true);
    expect(rows[0].relforcerowsecurity).toBe(true);
    expect(rows[0].policy_count).toBe(1);
    expect(rows[0].policy_qual).toContain('company_id');
  });
});

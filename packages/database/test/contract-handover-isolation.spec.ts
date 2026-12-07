import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import { createRuntimePrismaClient, Prisma, runInTenantTx, type TenantTxClient } from '../src/client';
import { DEMO_IDS } from '../scripts/seed-demo';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const alpha = DEMO_IDS.companyAlpha;
const beta = DEMO_IDS.companyBeta;

async function getRows(tx: TenantTxClient, handoverId: string) {
  const [handovers, items, readings, damages] = await Promise.all([
    tx.$queryRaw`SELECT id, version, status FROM contract_handovers WHERE id = ${handoverId}::uuid`,
    tx.$queryRaw`SELECT source_key, item_code, unit_value::text FROM contract_handover_items WHERE handover_id = ${handoverId}::uuid ORDER BY sort_order`,
    tx.$queryRaw`SELECT reading::text FROM contract_handover_meter_readings WHERE handover_id = ${handoverId}::uuid`,
    tx.$queryRaw`SELECT amount::text, status FROM contract_checkout_damage_items WHERE handover_id = ${handoverId}::uuid`,
  ]);
  return { handovers, items, readings, damages };
}

describe('入住交接四表的 PostgreSQL 租户隔离', () => {
  const prisma = createRuntimePrismaClient();
  const handoverId = randomUUID();
  const itemA = randomUUID();
  const itemB = randomUUID();
  let seeded = false;

  afterAll(async () => {
    try {
      if (seeded) {
        await runInTenantTx(prisma, alpha, async (tx) => {
          await tx.$executeRaw`DELETE FROM contract_checkout_damage_items WHERE handover_id = ${handoverId}::uuid`;
          await tx.$executeRaw`DELETE FROM contract_handovers WHERE id = ${handoverId}::uuid`;
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('本企业读到真实数据，其他企业与无租户读不到，跨企业写拒绝且原值不变', async () => {
    const fixture = await runInTenantTx(prisma, alpha, async (tx) => {
      const contract = await tx.contractTreaty.findUniqueOrThrow({ where: { id: DEMO_IDS.contractAlphaTenant1 } });
      const device = await tx.smartDevice.findFirstOrThrow({ where: { companyId: alpha, deviceType: 'ELECTRICITY_METER' } });
      const fee = await tx.feeSubject.findFirstOrThrow({ where: { companyId: alpha, groupCode: '121', subjectCode: 'repair_charge' } });
      await tx.$executeRaw`INSERT INTO contract_handovers (id, company_id, contract_id, room_id, store_id, status, template_code)
        VALUES (${handoverId}::uuid, ${alpha}::uuid, ${contract.id}::uuid, ${contract.roomId}::uuid, ${contract.storeId}::uuid, 'DRAFT', 'ROOM_ASSETS_V1')`;
      await tx.$executeRaw`INSERT INTO contract_handover_items (id, company_id, handover_id, source_kind, source_key, item_code, item_name, sort_order, expected_quantity, unit_value)
        VALUES (${itemA}::uuid, ${alpha}::uuid, ${handoverId}::uuid, 'ROOM_ASSET', ${`asset:${itemA}`}, 'chair', '测试-勿用椅一', 0, 1, 30.00),
               (${itemB}::uuid, ${alpha}::uuid, ${handoverId}::uuid, 'ROOM_ASSET', ${`asset:${itemB}`}, 'chair', '测试-勿用椅二', 1, 1, 45.00)`;
      await tx.$executeRaw`INSERT INTO contract_handover_meter_readings (company_id, handover_id, device_id, reading, source, read_at)
        VALUES (${alpha}::uuid, ${handoverId}::uuid, ${device.id}::uuid, 13.1234, 'MANUAL', now())`;
      await tx.$executeRaw`INSERT INTO contract_checkout_damage_items (company_id, contract_id, handover_id, handover_item_id, handover_version, quantity, amount, unit_value_snapshot, fee_subject_id, level1_code, level2_code, status)
        VALUES (${alpha}::uuid, ${contract.id}::uuid, ${handoverId}::uuid, ${itemA}::uuid, 1, 1, 9.50, 30.00, ${fee.id}::uuid, '121', 'repair_charge', 'PENDING')`;
      return { contract, device, fee };
    });
    seeded = true;

    const visible = {
      handovers: [{ id: handoverId, version: 1, status: 'DRAFT' }],
      items: [
        { source_key: `asset:${itemA}`, item_code: 'chair', unit_value: '30.00' },
        { source_key: `asset:${itemB}`, item_code: 'chair', unit_value: '45.00' },
      ],
      readings: [{ reading: '13.1234' }],
      damages: [{ amount: '9.50', status: 'PENDING' }],
    };
    const hidden = { handovers: [], items: [], readings: [], damages: [] };
    expect(await runInTenantTx(prisma, alpha, (tx) => getRows(tx, handoverId))).toEqual(visible);
    expect(await runInTenantTx(prisma, beta, (tx) => getRows(tx, handoverId))).toEqual(hidden);
    expect(await prisma.$transaction((tx) => getRows(tx, handoverId))).toEqual(hidden);

    const { contract, device, fee } = fixture;
    const writes = [
      Prisma.sql`INSERT INTO contract_handovers (company_id, contract_id, room_id, store_id, status, template_code)
        VALUES (${beta}::uuid, ${contract.id}::uuid, ${contract.roomId}::uuid, ${contract.storeId}::uuid, 'DRAFT', 'ROOM_ASSETS_V1')`,
      Prisma.sql`INSERT INTO contract_handover_items (company_id, handover_id, source_kind, source_key, item_code, item_name, sort_order, expected_quantity)
        VALUES (${beta}::uuid, ${handoverId}::uuid, 'SAMPLE', 'sample:SAMPLE_G024_V1:bed', 'bed', '测试-勿用床', 2, 1)`,
      Prisma.sql`INSERT INTO contract_handover_meter_readings (company_id, handover_id, device_id, reading, source, read_at)
        VALUES (${beta}::uuid, ${handoverId}::uuid, ${device.id}::uuid, 19.0001, 'MANUAL', now())`,
      Prisma.sql`INSERT INTO contract_checkout_damage_items (company_id, contract_id, handover_id, handover_item_id, handover_version, quantity, amount, unit_value_snapshot, fee_subject_id, level1_code, level2_code, status)
        VALUES (${beta}::uuid, ${contract.id}::uuid, ${handoverId}::uuid, ${itemA}::uuid, 1, 1, 9.50, 30.00, ${fee.id}::uuid, '121', 'repair_charge', 'PENDING')`,
    ];
    for (const statement of writes) {
      await expect(runInTenantTx(prisma, alpha, (tx) => tx.$executeRaw(statement)))
        .rejects.toMatchObject({ code: 'P2010', meta: { code: '42501' } });
    }
    expect(await runInTenantTx(prisma, alpha, (tx) => getRows(tx, handoverId))).toEqual(visible);
  });
});

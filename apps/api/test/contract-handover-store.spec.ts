import { createRuntimePrismaClient, runInTenantTx, type TenantTxClient } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ensureHandoverDraftInTx,
  findHandoverOwnerInTx,
} from '../src/modules/contract-handover/handover-store';

const companyId = DEMO_IDS.companyAlpha;
const rootId = DEMO_IDS.contractAlphaTenant1;
const childId = DEMO_IDS.contractAlphaPendingBefore;

function loadContract(tx: TenantTxClient, id: string) {
  return tx.contractTreaty.findUniqueOrThrow({ where: { id } });
}

describe('交接单事务内建单（真实 PostgreSQL）', () => {
  const prisma = createRuntimePrismaClient();
  afterAll(() => prisma.$disconnect());

  async function withFixture(run: (tx: TenantTxClient) => Promise<void>) {
    const done = new Error('测试夹具事务结束');
    await expect(runInTenantTx(prisma, companyId, async (tx) => {
      await run(tx);
      throw done;
    })).rejects.toBe(done);
  }

  it('同码源行分别入库，重试不覆盖快照，不改原资产', () => withFixture(async (tx) => {
    const contract = await loadContract(tx, rootId);
    if (!contract.roomId) throw new Error('测试合同缺少房间');
    const data = { companyId, roomId: contract.roomId, itemCode: 'test-chair', itemName: '测试-勿用验证椅子' };
    const first = await tx.roomDeliveryAsset.create({ data: { ...data, quantity: 2, unitValue: '30.00', isVerified: false } });
    const second = await tx.roomDeliveryAsset.create({ data: { ...data, quantity: 1, unitValue: '45.00' } });
    const created = await ensureHandoverDraftInTx(tx, companyId, contract);
    if (!created) throw new Error('未创建交接草稿');
    expect(created).toMatchObject({ contractId: rootId, status: 'DRAFT', templateCode: 'ROOM_ASSETS_V1', version: 1 });
    const snapshots = await tx.contractHandoverItem.findMany({ where: { handoverId: created.id, itemCode: data.itemCode }, orderBy: { sortOrder: 'asc' } });
    const byId = new Map(snapshots.map((row) => [row.sourceKey, { quantity: row.expectedQuantity, value: row.unitValue?.toFixed(2) }]));
    expect(byId).toEqual(new Map([
      [`asset:${first.id}`, { quantity: 2, value: '30.00' }], [`asset:${second.id}`, { quantity: 1, value: '45.00' }],
    ]));
    const countBefore = await tx.contractHandoverItem.count({ where: { handoverId: created.id } });
    await tx.roomDeliveryAsset.update({ where: { id: first.id }, data: { quantity: 9 } });
    expect((await ensureHandoverDraftInTx(tx, companyId, contract))?.id).toBe(created.id);
    expect(await tx.contractHandoverItem.count({ where: { handoverId: created.id } })).toBe(countBefore);
    expect(await tx.contractHandoverItem.findMany({ where: { handoverId: created.id, itemCode: data.itemCode }, orderBy: { sortOrder: 'asc' } })).toEqual(snapshots);
    expect((await tx.roomDeliveryAsset.findUniqueOrThrow({ where: { id: first.id } })).quantity).toBe(9);
  }));

  it('无资产的待签子约不建单，新入住真签时才用样稿', () => withFixture(async (tx) => {
    const pending = await loadContract(tx, childId);
    expect(await ensureHandoverDraftInTx(tx, companyId, pending)).toBeNull();
    const signed = await tx.contractTreaty.update({ where: { id: pending.id }, data: { signStatus: 'SIGNED', contractStatus: 'ACTIVE' } });
    const created = await ensureHandoverDraftInTx(tx, companyId, signed);
    if (!created) throw new Error('未创建交接草稿');
    expect(created).toMatchObject({ contractId: childId, templateCode: 'SAMPLE_G024_V1' });
    expect(await tx.contractHandoverItem.count({ where: { handoverId: created.id } })).toBe(22);
    expect(await tx.contractHandoverItem.count({ where: { handoverId: created.id, unitValue: null } })).toBe(22);
    expect(await tx.contractCheckoutDamageItem.count({ where: { handoverId: created.id } })).toBe(0);
  }));

  it('续租解析到原约，无原单不自动补建，已有时只返回原 ID', () => withFixture(async (tx) => {
    const root = await loadContract(tx, rootId);
    const child = await tx.contractTreaty.update({ where: { id: childId }, data: {
      contractNature: 'RENEWAL', renewedFromContractId: root.id, roomId: root.roomId, storeId: root.storeId,
      signStatus: 'PENDING_SIGN', contractStatus: 'PENDING_BEFORE_AUDIT',
    } });
    expect((await findHandoverOwnerInTx(tx, companyId, child))?.id).toBe(rootId);
    expect(await ensureHandoverDraftInTx(tx, companyId, child)).toBeNull();
    expect(await tx.contractHandover.count({ where: { contractId: { in: [rootId, childId] } } })).toBe(0);
    const original = await ensureHandoverDraftInTx(tx, companyId, root);
    if (!original) throw new Error('未创建原约交接草稿');
    expect((await ensureHandoverDraftInTx(tx, companyId, child))?.id).toBe(original.id);
    await tx.contractTreaty.update({ where: { id: rootId }, data: { contractStatus: 'SETTLED_CLOSED', isRenewed: true } });
    const signed = await tx.contractTreaty.update({ where: { id: childId }, data: { signStatus: 'SIGNED', contractStatus: 'ACTIVE' } });
    expect((await ensureHandoverDraftInTx(tx, companyId, signed))?.id).toBe(original.id);
    expect(await tx.contractHandover.count({ where: { contractId: childId } })).toBe(0);
    const broken = await tx.contractTreaty.update({ where: { id: rootId }, data: {
      contractNature: 'RENEWAL', renewedFromContractId: childId,
    } });
    expect(await findHandoverOwnerInTx(tx, companyId, broken)).toBeNull();
    expect(await ensureHandoverDraftInTx(tx, companyId, broken)).toBeNull();
  }));
});

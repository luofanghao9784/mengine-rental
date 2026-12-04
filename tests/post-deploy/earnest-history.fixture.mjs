import { readFile, readlink } from 'node:fs/promises';

const companyId = '11111111-1111-4111-8111-111111111111';
const storeId = '11111111-0002-4000-8000-000000000001';

// 与 API 集成用例共用。只在已登记的本轮房间补一张历史定金和一条明细，不更新现有数据。
export async function createHistoryBill(tx, { prefix, housingIds, housingId, roomId, bId, contractId }) {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (![housingId, roomId, bId, contractId].every(id => typeof id === 'string' && uuid.test(id)) ||
      !/^测试-勿用-[0-9a-f]{16}-$/.test(prefix) || !Array.isArray(housingIds) || !housingIds.includes(housingId)) {
    throw new Error('本轮夹具 ID 或前缀不符');
  }
  const scope = { companyId, storeId, housingId, roomId, deletedAt: null };
  await tx.housing.findFirstOrThrow({ where: {
    companyId, storeId, id: housingId, deletedAt: null, doorNumber: { startsWith: prefix }, houseCode: { startsWith: prefix },
  } });
  await tx.room.findFirstOrThrow({ where: { companyId, storeId, id: roomId, housingId, deletedAt: null } });
  const b = await tx.financeBill.findFirstOrThrow({
    where: { ...scope, id: bId, sourceType: 'DEPOSIT_EARNEST', tradeDirection: 'RECEIVABLE',
      billStatus: 'PENDING', counterpartyName: { startsWith: prefix }, receivableAmount: '1000', realAmount: '0', debtAmount: '1000' },
    include: { items: true },
  });
  const [item] = b.items;
  if (b.items.length !== 1 || item.level2Code !== 'earnest' || !item.amount.eq(1000) || !item.realAmount.isZero()) {
    throw new Error('乙单定金行不符');
  }
  const contract = await tx.contractTreaty.findFirstOrThrow({
    where: { ...scope, id: contractId, rentType: 'TENANT_RECEIVABLE', counterpartyNameSnapshot: { startsWith: prefix } },
    select: { createdAt: true, contractExtrasJson: true },
  });
  if (contract.contractExtrasJson?.earnestDeductionBillId !== bId || contract.createdAt < b.createdAt) {
    throw new Error('乙合同标记或建账顺序不符');
  }
  const rents = await tx.financeBill.findMany({
    where: { ...scope, contractId, sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE', billStatus: { not: 'CANCELLED' } },
    select: { id: true, billTerm: true, items: { select: { id: true, level2Code: true, earnestMoney: true } } },
  });
  const [rent] = rents;
  if (rents.length !== 1 || rent.billTerm !== '1/1期' || rent.items.length !== 1 ||
      rent.items[0].level2Code !== 'rent' || !rent.items[0].earnestMoney.eq(300)) throw new Error('乙首期抵扣行不符');

  const a = await tx.financeBill.create({ data: {
    companyId, storeId, housingId, roomId, billCode: `${prefix}347-甲单`, sourceType: 'DEPOSIT_EARNEST',
    tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT', counterpartyName: `${prefix}347-甲`,
    houseCodeSnapshot: b.houseCodeSnapshot, propertyAddressSnapshot: b.propertyAddressSnapshot,
    billTerm: `${prefix}甲`, tradeDate: b.tradeDate, createdAt: new Date(contract.createdAt.getTime() - 1),
    receivableAmount: '1000.00', realAmount: '0.00', debtAmount: '1000.00', billStatus: 'PENDING',
    items: { create: { companyId, billItemCode: `${prefix}347-甲行`, feeSubjectId: item.feeSubjectId,
      level1Code: item.level1Code, level2Code: item.level2Code, tradeDirection: 'RECEIVABLE',
      itemTradeDate: b.tradeDate, amount: '1000.00', realAmount: '0.00', remark: `${prefix}历史定金` } },
  }, select: { id: true } });
  return { aId: a.id, rentId: rent.id, rentItemId: rent.items[0].id };
}

async function main() {
  const state = JSON.parse(Buffer.from(process.env.CHECK_STATE, 'base64').toString('utf8'));
  const revision = (await readFile('/opt/mengine-rental/current/REVISION', 'utf8')).trim();
  const owner = await readlink(`/opt/mengine-rental/shared/.ui-check-${companyId}.lock`);
  if (!/^[0-9a-f]{40}$/.test(state.sha) || state.sha !== revision || owner !== state.prefix ||
      !Number.isSafeInteger(state.until) || Date.now() >= state.until) throw new Error('独占窗口无效');
  const { createRuntimePrismaClient, runInTenantTx } = await import('@mengine/database');
  const db = createRuntimePrismaClient();
  try {
    const result = await runInTenantTx(db, companyId, tx => createHistoryBill(tx, state));
    process.stdout.write(JSON.stringify(result));
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] === '-') main().catch(() => {
  console.error('测试机历史定金夹具未通过校验或创建失败');
  process.exitCode = 1;
});

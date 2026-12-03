import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanup } from '../../scripts/post-deploy/cleanup-fixtures.mjs';

const companyId = '11111111-1111-4111-8111-111111111111';
const storeId = '11111111-0002-4000-8000-000000000001';
const prefix = '测试-勿用-0123456789abcdef-';
const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const labels = { [a]: `${prefix}266-A`, [b]: `${prefix}266-B`, [other]: '测试-勿用-其他批次' };
const ledger = {
  id: '测试-勿用-房间台账', companyId, quotaType: 'ROOM_COUNT', usedAmount: 76,
  totalPurchased: 500, reservedAmount: 7, expiresAt: '2027-01-01', version: 10,
};

function entry(bizRefId, delta, overrides = {}) {
  return { companyId, ledgerId: ledger.id, quotaType: 'ROOM_COUNT', bizRefType: 'Housing', bizRefId, delta, ...overrides };
}

function fixture(ids, transactions, usedAmount = ledger.usedAmount) {
  const houses = ids.map((id) => ({ id, storeId, doorNumber: labels[id], houseCode: labels[id] }));
  let snapshot = { ...ledger, usedAmount };
  const empty = { findMany: () => [], count: () => 0, deleteMany: () => ({ count: 0 }) };
  const tx = Object.fromEntries([
    'room', 'contractTreaty', 'financeBill', 'financeFlowRecord', 'checkoutSubleaseRequest',
    'approvalInstance', 'financialAuditLog', 'domainOutboxEvent', 'financeFlowAllocation',
    'contractRentStage', 'financeBillItem',
  ].map((name) => [name, empty]));
  tx.housing = {
    findMany: ({ where }) => houses.filter((house) => where.OR.some((filter) =>
      filter.id?.in.includes(house.id) || (filter.doorNumber && house.doorNumber.startsWith(filter.doorNumber.startsWith)) ||
      (filter.houseCode && house.houseCode.startsWith(filter.houseCode.startsWith)))),
    deleteMany: ({ where }) => {
      for (const id of where.id.in) {
        const index = houses.findIndex((house) => house.id === id);
        if (index !== -1) houses.splice(index, 1);
      }
    },
    count: ({ where }) => houses.filter((house) => where.id.in.includes(house.id)).length,
  };
  tx.tenantQuotaLedger = {
    findUnique: ({ where }) => {
      assert.deepEqual(where.companyId_quotaType, { companyId, quotaType: 'ROOM_COUNT' });
      return { ...snapshot };
    },
    update: ({ where, data }) => {
      assert.equal(where.id, ledger.id);
      assert.equal(where.version, snapshot.version);
      snapshot = { ...snapshot, ...data, version: snapshot.version + data.version.increment };
      return { ...snapshot };
    },
  };
  tx.tenantQuotaTransaction = {
    groupBy: ({ by, where, _sum }) => {
      assert.deepEqual(by, ['bizRefId']);
      assert.deepEqual(_sum, { delta: true });
      const sums = new Map();
      for (const row of transactions) {
        if (row.companyId === where.companyId && row.quotaType === where.quotaType &&
          row.bizRefType === where.bizRefType && where.bizRefId.in.includes(row.bizRefId)) {
          sums.set(row.bizRefId, (sums.get(row.bizRefId) ?? 0) + row.delta);
        }
      }
      return Array.from(sums, ([bizRefId, delta]) => ({ bizRefId, _sum: { delta } }));
    },
    create: ({ data }) => transactions.push({ ...data }),
  };
  function net(id) {
    return transactions.filter((row) => row.bizRefId === id && row.companyId === companyId &&
      row.bizRefType === 'Housing' && row.quotaType === 'ROOM_COUNT').reduce((sum, row) => sum + row.delta, 0);
  }
  return { tx, houses, transactions, net, snapshot: () => snapshot };
}

test('成功清理：只释放本轮房源的未还部分，保留其他占用和台账字段', async () => {
  const existing = [
    entry(a, -3), entry(a, 1), entry(b, -1), entry(b, 1), entry(other, -8),
    entry(a, -5, { quotaType: 'SMS_COUNT' }), entry(a, -6, { bizRefType: 'Room' }),
    entry(a, -7, { companyId: '测试-勿用-另一企业' }),
  ];
  const db = fixture([a, b, other], [...existing]);
  const result = await cleanup(db.tx, { prefix, housingIds: [a, b] });
  assert.deepEqual([db.net(a), db.net(b), db.net(other)], [0, 0, -8]);
  assert.deepEqual(db.houses.map(({ id }) => id), [other]);
  assert.deepEqual(db.snapshot(), { ...ledger, usedAmount: 74, version: 11 });
  assert.deepEqual(db.transactions.slice(0, existing.length), existing);
  assert.equal(db.transactions.length, existing.length + 1);
  const release = db.transactions.at(-1);
  assert.equal(release.bizRefId, a);
  assert.equal(release.ledgerId, ledger.id);
  assert.equal(release.delta, 2);
  assert.equal(release.balanceAfter, 419);
  assert.match(release.remark, /释放 2 间配额/);
  assert.equal(result.released, 2);
});

test('中途失败：登记后未写入口 ID，仍按本轮前缀找回并归还已登记的一间', async () => {
  const db = fixture([a, other], [entry(a, -1), entry(other, -8)]);
  const result = await cleanup(db.tx, { prefix, housingIds: [] });
  assert.equal(db.net(a), 0);
  assert.equal(db.net(other), -8);
  assert.deepEqual(db.houses.map(({ id }) => id), [other]);
  assert.deepEqual(db.snapshot(), { ...ledger, usedAmount: 75, version: 11 });
  assert.equal(result.released, 1);
});

test('清理后逐房复核：流水未归零必须拒绝通过并报出房源 ID', async () => {
  const db = fixture([a], [entry(a, -1)]);
  db.tx.tenantQuotaTransaction.create = () => {}; // 模拟释放流水未入账
  await assert.rejects(cleanup(db.tx, { prefix, housingIds: [a] }), new RegExp(a));
});

test('按产品释放口径：台账 usedAmount 最低为零，正向流水仍按房源净占用记账', async () => {
  const db = fixture([a], [entry(a, -2)], 1);
  await cleanup(db.tx, { prefix, housingIds: [a] });
  assert.equal(db.net(a), 0);
  assert.equal(db.snapshot().usedAmount, 0);
  assert.equal(db.transactions.at(-1).delta, 2);
  assert.equal(db.transactions.at(-1).balanceAfter, 493);
});

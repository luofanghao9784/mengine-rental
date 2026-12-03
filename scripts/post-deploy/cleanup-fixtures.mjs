// 由 run-ui-check.sh 在测试机应用目录内通过 stdin 执行。
import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';

const companyId = '11111111-1111-4111-8111-111111111111';
const storeId = '11111111-0002-4000-8000-000000000001';
const idOnly = { id: true };
let cleanupTargets;

async function cleanup(tx, { prefix, housingIds }) {
  const housings = await tx.housing.findMany({
    where: { companyId, OR: [{ id: { in: housingIds } }, { doorNumber: { startsWith: prefix } }, { houseCode: { startsWith: prefix } }] },
    select: { id: true, storeId: true, doorNumber: true, houseCode: true },
  });
  for (const house of housings) {
    if (house.storeId !== storeId || ![house.doorNumber, house.houseCode].some((value) => value.startsWith(prefix))) {
      console.error(`清理护栏拒绝房源 ${house.id}：门店或本轮前缀不符`);
      return false;
    }
  }
  const houses = housings.map(({ id }) => id);
  if (housingIds.some((id) => !houses.includes(id))) {
    console.error('清理库找不到入口记录的全部房源 ID；请确认 HTTP 与 SSH 指向同一测试环境。');
    return false;
  }
  const rooms = (await tx.room.findMany({
    where: { companyId, housingId: { in: houses } }, select: idOnly,
  })).map(({ id }) => id);
  const contracts = await tx.contractTreaty.findMany({
    where: { companyId, housingId: { in: houses } },
    select: { id: true, counterpartyNameSnapshot: true },
  });
  for (const contract of contracts) {
    if (!contract.counterpartyNameSnapshot.startsWith(prefix)) {
      console.error(`清理护栏拒绝合同 ${contract.id}：对方名称没有本轮前缀`);
      return false;
    }
  }
  const contractIds = contracts.map(({ id }) => id);
  const bills = (await tx.financeBill.findMany({
    where: {
      companyId,
      OR: [{ housingId: { in: houses } }, { roomId: { in: rooms } }, { contractId: { in: contractIds } }],
    },
    select: idOnly,
  })).map(({ id }) => id);
  const relatedFlows = await tx.financeFlowRecord.findMany({
    where: { companyId, allocations: { some: { billId: { in: bills } } } },
    select: { id: true, allocations: { select: { billId: true } } },
  });
  const flows = relatedFlows.map(({ id }) => id);
  const requests = (await tx.checkoutSubleaseRequest.findMany({
    where: { companyId, contractId: { in: contractIds } }, select: idOnly,
  })).map(({ id }) => id);
  const entities = [...houses, ...rooms, ...contractIds, ...bills, ...flows, ...requests];
  const approvals = (await tx.approvalInstance.findMany({
    where: { companyId, bizEntityId: { in: entities } }, select: idOnly,
  })).map(({ id }) => id);
  cleanupTargets = { houses, rooms, contractIds, bills, flows, requests, approvals };
  const shared = relatedFlows.filter(({ allocations }) => allocations.some(({ billId }) => !bills.includes(billId)));
  if (shared.length) {
    console.error('清理护栏拒绝共享流水：', shared.map(({ id }) => id).join(', '));
    return false;
  }
  const audits = await tx.financialAuditLog.count({ where: { companyId, entityId: { in: [...entities, ...approvals] } } });

  await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateId: { in: [...entities, ...approvals] } } });
  await tx.approvalInstance.deleteMany({ where: { companyId, id: { in: approvals } } });
  await tx.checkoutSubleaseRequest.deleteMany({ where: { companyId, id: { in: requests } } });
  await tx.financeFlowAllocation.deleteMany({ where: { companyId, billId: { in: bills } } });
  await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: flows } } });
  await tx.contractRentStage.deleteMany({ where: { companyId, contractId: { in: contractIds } } });
  await tx.financeBillItem.deleteMany({ where: { companyId, billId: { in: bills } } });
  await tx.financeBill.deleteMany({ where: { companyId, id: { in: bills } } });
  await tx.contractTreaty.deleteMany({ where: { companyId, id: { in: contractIds } } });
  await tx.room.deleteMany({ where: { companyId, id: { in: rooms } } });
  await tx.housing.deleteMany({ where: { companyId, id: { in: houses } } });

  const remaining = await Promise.all([
    tx.housing.count({ where: { id: { in: houses } } }),
    tx.room.count({ where: { id: { in: rooms } } }),
    tx.contractTreaty.count({ where: { id: { in: contractIds } } }),
    tx.financeBill.count({ where: { id: { in: bills } } }),
    tx.financeFlowRecord.count({ where: { id: { in: flows } } }),
    tx.checkoutSubleaseRequest.count({ where: { id: { in: requests } } }),
    tx.approvalInstance.count({ where: { id: { in: approvals } } }),
  ]);
  if (remaining.some(Boolean)) throw new Error('FixtureResidue');
  return { audits };
}

async function main() {
  const state = JSON.parse(Buffer.from(process.env.CHECK_STATE ?? '', 'base64').toString('utf8'));
  if (!/^测试-勿用-[a-f0-9]{16}-$/.test(state.prefix) || !Array.isArray(state.housingIds) ||
    !state.housingIds.every((id) => /^[a-f0-9-]{36}$/.test(id))) {
    throw new Error('InvalidFixtureState');
  }
  const db = createRuntimePrismaClient();
  try {
    if (process.env.CHECK_MODE === 'preflight') {
      const store = await runInTenantTx(db, companyId, (tx) => tx.storeFront.findFirst({ where: { id: storeId, companyId } }));
      if (!store) throw new Error('MissingFixtureStore');
      console.log('测试机清理预检 PASS');
    } else if (process.env.CHECK_MODE === 'clean') {
      const result = await runInTenantTx(db, companyId, (tx) => cleanup(tx, state));
      if (!result) throw new Error('FixtureGuardRejected');
      console.log(`点检清理 PASS：房源 ${cleanupTargets.houses.length}、房间 ${cleanupTargets.rooms.length}、合同 ${cleanupTargets.contractIds.length}、账单 ${cleanupTargets.bills.length}、流水 ${cleanupTargets.flows.length}、申请 ${cleanupTargets.requests.length}、审批 ${cleanupTargets.approvals.length}；残留 0；保留追加式财务审计 ${result.audits} 条。`);
    } else {
      throw new Error('InvalidCleanupMode');
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  // 不把 Prisma 的连接串、查询参数或原始异常带回执行机。
  console.error('远端清理失败：', [error.name, error.code].filter(Boolean).join(' '));
  if (cleanupTargets) console.error('可能残留的夹具 ID：', JSON.stringify(cleanupTargets));
  process.exitCode = 1;
});

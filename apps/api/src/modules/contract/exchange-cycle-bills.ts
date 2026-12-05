import { HttpStatus } from '@nestjs/common';
import { AUTH_CODES, ERROR_CODES } from '@mengine/contracts';
import type { ContractRentStage, ContractTreaty, Prisma } from '@mengine/database';
import { toDecimal, toMoneyStr, type RentStagePreview } from '@mengine/domain-rules';
import { buildFinanceBillScopeWhere } from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import type { TenantContext } from '../../common/tenant.context';
import { lastCarriedBillReceipt, updateBillBalance } from '../finance/bill-balance';
import { billItemAmountsAlreadyNet, billItemSettlementAmount } from '../finance/bill-item-balance';
import { loadFinanceRedactionActor, resolveFinanceBillAmountVisible } from '../finance/finance-bill-redaction';
import { assertContractAllowsFinance, getFinancePolicyInTx } from '../finance/finance.service';

const billInclude = {
  housing: { select: { businessType: true } },
  items: { include: { feeSubject: { select: { groupCode: true, subjectCode: true, subjectName: true } } }, orderBy: { id: 'asc' } },
  flowAllocations: { where: lastCarriedBillReceipt.where, select: { id: true }, take: 1 },
  invoiceRecords: { where: { invoiceStatus: { in: ['APPLIED', 'ISSUING', 'ISSUED'] } }, select: { id: true }, take: 1 },
} satisfies Prisma.FinanceBillInclude;
type CycleBill = Prisma.FinanceBillGetPayload<{ include: typeof billInclude }>;
type BillStage = Pick<ContractRentStage, 'companyId' | 'startDate' | 'endDate' | 'stageAmount' | 'freeRentDays'>;
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

function inspectBill(bill: CycleBill, stages: BillStage[]) {
  const rent = bill.items.filter((i) => (i.level1Code === '121' && i.level2Code === 'rent') ||
    (i.feeSubject.groupCode === '121' && i.feeSubject.subjectCode === 'rent'));
  const total = bill.items.reduce((sum, i) => sum.plus(i.amount), toDecimal(0));
  const complete = bill.items.length > 0 && total.eq(bill.receivableAmount) && bill.items.every((i) =>
    i.tradeDirection === 'RECEIVABLE' && i.feeSubject.groupCode === i.level1Code && i.feeSubject.subjectCode === i.level2Code);
  const nonRent = complete && !rent.length && !stages.length;
  const dates = new Set(stages.map(s => utcDay(s.startDate)));
  if (bill.billPeriodStart) dates.add(utcDay(bill.billPeriodStart));
  const periodItems = nonRent ? bill.items : rent;
  for (const i of periodItems) if (i.periodStart) dates.add(utcDay(i.periodStart));
  // 应收日只用于已证实的独立非房租单，绝不用来推断旧租账期。
  if (nonRent && !dates.size) dates.add(utcDay(bill.tradeDate));
  return { bill, rent, stages, dates: [...dates].sort(), nonRent, complete: complete && (nonRent || rent.length > 0) };
}

function unadjustedReceivable(bill: CycleBill) {
  return !bill.isInvalid && !bill.isBadDebt && !bill.isOverdue && bill.overdueDays === 0 &&
    bill.lateFeeAmount.isZero() && !bill.invoiceRecords.length &&
    bill.items.every((i) => [i.couponMoney, i.earnestMoney, i.arrearsCarryMoney, i.discountMoney,
      i.rentFreeMoney, i.unfinanceMoney, i.lateMoney, i.reductionLateMoney].every((n) => n.isZero()));
}

function untouchedReceivable(bill: CycleBill) {
  return bill.billStatus === 'PENDING' && bill.realAmount.isZero() && bill.debtAmount.eq(bill.receivableAmount) &&
    !bill.isFrozen && unadjustedReceivable(bill) && bill.serviceFeeAmount.isZero() && !bill.flowAllocations.length &&
    bill.items.every(i => i.realAmount.isZero());
}

async function canRetainZeroRentBill(tx: Prisma.TransactionClient, inspected: ReturnType<typeof inspectBill>, exchangeDay: string) {
  const { bill, rent, dates, stages, complete } = inspected;
  if (!complete || !rent.length || rent.length === bill.items.length || dates.length !== 1 || dates[0] !== exchangeDay ||
      stages.length !== 1 || !stages[0].stageAmount.isZero() || stages[0].freeRentDays !== 0 ||
      rent.some(i => !i.amount.isZero() || !i.realAmount.isZero()) ||
      bill.isFrozen || !unadjustedReceivable(bill)) return false;

  const net = billItemAmountsAlreadyNet(bill);
  const nonRentIds = new Set<string>();
  let received = toDecimal(0);
  let nonRentDebt = toDecimal(0);
  for (const item of bill.items) {
    const amount = billItemSettlementAmount(item, net);
    if (item.billId !== bill.id || item.companyId !== bill.companyId || item.realAmount.lt(0) || amount.lt(item.realAmount)) return false;
    received = received.plus(item.realAmount);
    if (item.level2Code !== 'rent' || item.level1Code !== '121') {
      nonRentIds.add(item.id);
      nonRentDebt = nonRentDebt.plus(amount.minus(item.realAmount));
    }
  }
  if (!received.eq(bill.realAmount) || !nonRentDebt.eq(bill.debtAmount) || !received.plus(nonRentDebt).eq(bill.receivableAmount)) return false;
  if (bill.billStatus === 'SETTLED' && (!received.gt(0) || !nonRentDebt.isZero())) return false;

  return receiptsMatchItems(tx, bill, nonRentIds);
}

async function receiptsMatchItems(tx: Prisma.TransactionClient, bill: CycleBill, allowedItemIds: ReadonlySet<string>) {
  // 改回原价也不是未动账，不能只看当前余额。
  const otherChange = await tx.financialAuditLog.findFirst({
    where: { companyId: bill.companyId, entityType: 'FinanceBill', entityId: bill.id,
      actionCode: { in: ['BILL_AMOUNT_MODIFIED', 'BILL_RECEIVED_WITHOUT_FLOW', 'BILL_DEBT_MERGED_INTO_CHECKOUT'] } },
    select: { id: true },
  });
  if (otherChange) return false;
  // 两个外键分别指向单头和明细；任一侧关联本单的分摊都要核实，包括已冲原流。
  const allocations = await tx.financeFlowAllocation.findMany({
    where: { OR: [{ billId: bill.id }, { billItemId: { in: bill.items.map(i => i.id) } }] },
    select: { companyId: true, billId: true, billItemId: true, flowId: true, allocatedAmount: true, flow: {
      select: { companyId: true, natureCode: true, isReversed: true, tradeDirection: true, tradeAmount: true,
        companyServiceFee: true, reversedFromFlowId: true, couponApplied: true, earnestApplied: true,
        _count: { select: { allocations: true } } },
    } },
  });
  const byItem = new Map<string, Prisma.Decimal>();
  const byFlow = new Map<string, { flow: typeof allocations[number]['flow']; count: number; amount: Prisma.Decimal }>();
  for (const { companyId, billId, billItemId, flowId, allocatedAmount, flow } of allocations) {
    if (companyId !== bill.companyId || billId !== bill.id || !allowedItemIds.has(billItemId) || !allocatedAmount.gt(0) ||
        flow.companyId !== companyId || flow.tradeDirection !== 'RECEIVABLE' || flow.natureCode !== 'NORMAL' || flow.isReversed ||
        flow.reversedFromFlowId !== null || !flow.couponApplied.isZero() || !flow.earnestApplied.isZero()) return false;
    byItem.set(billItemId, (byItem.get(billItemId) ?? toDecimal(0)).plus(allocatedAmount));
    const total = byFlow.get(flowId) ?? { flow, count: 0, amount: toDecimal(0) };
    total.count++;
    total.amount = total.amount.plus(allocatedAmount);
    byFlow.set(flowId, total);
  }
  let fees = toDecimal(0);
  for (const { flow, count, amount } of byFlow.values()) {
    if (count !== flow._count.allocations || flow.tradeAmount.lt(0) || flow.companyServiceFee.lt(0) ||
        !amount.eq(flow.tradeAmount.plus(flow.companyServiceFee))) return false;
    fees = fees.plus(flow.companyServiceFee);
  }
  return fees.eq(bill.serviceFeeAmount) && bill.items.every(i => i.realAmount.eq(byItem.get(i.id) ?? 0));
}

function overlapsNewRent(start: string, end: string, stages: RentStagePreview[]) {
  return stages.some((s) => s.endDate >= start && s.startDate <= end && toDecimal(s.stageAmount).gt(0));
}

async function canRetainFutureNonRentDebt(
  tx: Prisma.TransactionClient, contract: ContractTreaty, inspected: ReturnType<typeof inspectBill>,
  exchangeDay: string, newStages: RentStagePreview[],
) {
  const { bill, rent, stages, complete } = inspected;
  const [stage] = stages;
  if (!complete || stages.length !== 1 || stage.companyId !== contract.companyId ||
      bill.companyId !== contract.companyId || bill.contractId !== contract.id ||
      !bill.billPeriodStart || !bill.billPeriodEnd || !unadjustedReceivable(bill)) return false;

  const start = utcDay(stage.startDate);
  const end = utcDay(stage.endDate);
  if (start <= exchangeDay || start > end || utcDay(bill.billPeriodStart) !== start || utcDay(bill.billPeriodEnd) !== end ||
      rent.some(i => !i.periodStart || !i.periodEnd || utcDay(i.periodStart) !== start || utcDay(i.periodEnd) !== end)) return false;

  const rentIds = new Set(rent.map(i => i.id));
  const net = billItemAmountsAlreadyNet(bill);
  let received = toDecimal(0);
  let remaining = toDecimal(0);
  let rentAmount = toDecimal(0);
  for (const item of bill.items) {
    const amount = billItemSettlementAmount(item, net);
    const debt = amount.minus(item.realAmount);
    if (item.billId !== bill.id || item.companyId !== bill.companyId || item.realAmount.lt(0) || debt.lt(0)) return false;
    if (rentIds.has(item.id)) {
      if (!debt.isZero()) return false;
      rentAmount = rentAmount.plus(amount);
    }
    remaining = remaining.plus(debt);
    received = received.plus(item.realAmount);
  }
  if (!rentAmount.eq(stage.stageAmount) || !remaining.gt(0) || !remaining.eq(bill.debtAmount) ||
      !received.eq(bill.realAmount) || !received.plus(remaining).eq(bill.receivableAmount) ||
      bill.billStatus !== (received.isZero() ? 'PENDING' : 'PARTIAL')) return false;

  const zeroRent = stage.stageAmount.isZero() && stage.freeRentDays === 0 && rent.every(i => i.amount.isZero() && i.realAmount.isZero());
  if (!zeroRent && overlapsNewRent(start, end, newStages)) return false;
  return receiptsMatchItems(tx, bill, new Set(bill.items.map(i => i.id)));
}

async function assertBillInScope(tx: Prisma.TransactionClient, tenant: TenantContext, id: string) {
  const found = await tx.financeBill.findFirst({
    where: { AND: [buildFinanceBillScopeWhere(tenant), { id }] }, select: { id: true },
  });
  if (!found) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance bill not found');
}

async function assertCanRemoveRent(tx: Prisma.TransactionClient, tenant: TenantContext, contract: ContractTreaty, bill: CycleBill) {
  if (!tenant.isSuperManager && !tenant.authCodes.includes(AUTH_CODES.FINANCE_BILL_CREATE)) {
    throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '混合账单去除房租需要财务改价权');
  }
  await assertBillInScope(tx, tenant, bill.id);
  assertContractAllowsFinance(contract, bill.items.map((i) => i.feeSubject.subjectCode));
  if (!resolveFinanceBillAmountVisible(await loadFinanceRedactionActor(tx, tenant), tenant, bill)) {
    throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '无权修改该账单金额');
  }
  if ((await getFinancePolicyInTx(tx, tenant.companyId)).noUpdateMoney) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, `企业禁止修改应收金额，请财务复核账单 ${bill.billCode}`);
  }
}

type Change = { bill: CycleBill; removeRent: string[]; receivable: string; debt: string };

async function applyChange(tx: Prisma.TransactionClient, { bill, removeRent, receivable, debt }: Change) {
  const before = {
    id: bill.id, billStatus: bill.billStatus, version: bill.version, receivableAmount: toMoneyStr(bill.receivableAmount),
    debtAmount: toMoneyStr(bill.debtAmount), realAmount: toMoneyStr(bill.realAmount),
    items: bill.items.map((i) => ({ id: i.id, amount: toMoneyStr(i.amount), realAmount: toMoneyStr(i.realAmount) })),
  };
  const after = {
    ...before, billStatus: removeRent.length ? 'PENDING' as const : 'CANCELLED' as const, version: bill.version + 1,
    receivableAmount: receivable, debtAmount: debt,
    items: before.items.map((i) => removeRent.includes(i.id) ? { ...i, amount: '0.00' } : i),
  };
  await updateBillBalance(tx, bill, {
    billStatus: after.billStatus, debtAmount: debt, ...(removeRent.length ? { receivableAmount: receivable } : {}),
  });
  if (removeRent.length) {
    const result = await tx.financeBillItem.updateMany({ where: { billId: bill.id, id: { in: removeRent } }, data: { amount: '0.00' } });
    if (result.count !== removeRent.length) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, '账单明细已变化，请刷新');
    }
  }
  return { before, after };
}

export async function reconcileExchangeCycleBills(
  tx: Prisma.TransactionClient, tenant: TenantContext, contract: ContractTreaty, exchangeDay: string, newStages: RentStagePreview[], ordinary: boolean,
) {
  // 实际行锁也能与新票据插入的外键锁互斥（仅查账单 version 看不到开票）。
  // 先锁单头，再读关联数据；包括已收单，否则无法识别后期预收冲突。
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM finance_bills
     WHERE contract_id = ${contract.id}::uuid AND deleted_at IS NULL AND bill_status <> 'CANCELLED'
       AND source_type = 'CONTRACT_CYCLE' AND trade_direction = 'RECEIVABLE' AND counterparty_type = 'TENANT'
     ORDER BY id FOR UPDATE`;
  const changedBills: Awaited<ReturnType<typeof applyChange>>[] = [];
  const retainedMixedBillIds = new Set<string>();
  const verifiedFutureNonRentDebtBillIds = new Set<string>();
  if (!locked.length) return { changedBills, retainedMixedBillIds, verifiedFutureNonRentDebtBillIds };
  const bills = await tx.financeBill.findMany({
    where: { id: { in: locked.map((b) => b.id) } }, include: billInclude, orderBy: { id: 'asc' },
  });
  const stages = await tx.contractRentStage.findMany({
    where: { contractId: contract.id }, select: { generatedBillId: true, companyId: true, startDate: true, endDate: true, stageAmount: true, freeRentDays: true },
  });
  const stagesByBill = new Map<string, BillStage[]>();
  for (const s of stages) {
    if (s.generatedBillId) {
      const linked = stagesByBill.get(s.generatedBillId) ?? [];
      linked.push(s);
      stagesByBill.set(s.generatedBillId, linked);
    }
  }
  const inspected = bills.map((bill) => inspectBill(bill, stagesByBill.get(bill.id) ?? []));
  const atPeriodStart = utcDay(contract.contractStart) === exchangeDay || stages.some((s) => utcDay(s.startDate) === exchangeDay) ||
    inspected.some((b) => b.rent.length && b.dates.includes(exchangeDay));

  const changes: Change[] = [];
  for (const candidate of inspected) {
    const { bill, rent, dates, nonRent, complete } = candidate;
    const start = dates.at(0);
    const lastStart = dates.at(-1);
    if (ordinary && lastStart && lastStart > exchangeDay && rent.length > 0 && rent.length < bill.items.length &&
        (!bill.debtAmount.isZero() || bill.items.some(i => i.amount.gt(i.realAmount)))) {
      await assertBillInScope(tx, tenant, bill.id);
      if (await canRetainFutureNonRentDebt(tx, contract, candidate, exchangeDay, newStages)) {
        verifiedFutureNonRentDebtBillIds.add(bill.id);
        continue;
      }
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, `换房涉及原账，请财务复核账单 ${bill.billCode}`);
    }
    if (lastStart && lastStart < exchangeDay) continue;
    if (!start && bill.billPeriodEnd && utcDay(bill.billPeriodEnd) < exchangeDay &&
        bill.items.every((i) => !i.periodEnd || utcDay(i.periodEnd) < exchangeDay)) continue;
    if (nonRent && dates.length === 1 && start === exchangeDay) continue;
    const future = start !== undefined && start > exchangeDay;
    const safe = dates.length === 1 && complete && untouchedReceivable(bill);
    if (!safe) {
      if (future) {
        if (nonRent) continue;
        const end = bill.billPeriodEnd ? utcDay(bill.billPeriodEnd) : lastStart ?? start;
        // 旧租仍有待收就要复核；无待收的后期预收仅在期首与新租重叠时拦截。
        const stillCollectible = bill.billStatus !== 'SETTLED' && bill.debtAmount.gt(0);
        if (!stillCollectible && !(atPeriodStart && overlapsNewRent(start, end, newStages))) continue;
      }
      // 没有可核对的账期，或者单据已经动过：绝不猜起日、代冲红或丢弃票据。
      await assertBillInScope(tx, tenant, bill.id);
      if (ordinary && bill.billStatus === 'SETTLED' && await canRetainZeroRentBill(tx, candidate, exchangeDay)) {
        retainedMixedBillIds.add(bill.id);
        continue;
      }
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, `换房涉及原账，请财务复核账单 ${bill.billCode}`);
    }

    const mixed = !future && rent.length < bill.items.length;
    if (mixed) {
      if (rent.every((i) => i.amount.isZero())) {
        if (ordinary) {
          await assertBillInScope(tx, tenant, bill.id);
          if (await canRetainZeroRentBill(tx, candidate, exchangeDay)) retainedMixedBillIds.add(bill.id);
        }
        continue;
      }
      await assertCanRemoveRent(tx, tenant, contract, bill);
      const remaining = rent.reduce((sum, i) => sum.minus(i.amount), bill.receivableAmount);
      changes.push({ bill, removeRent: rent.map((i) => i.id), receivable: toMoneyStr(remaining), debt: toMoneyStr(remaining) });
    } else {
      await assertBillInScope(tx, tenant, bill.id);
      changes.push({ bill, removeRent: [], receivable: toMoneyStr(bill.receivableAmount),
        debt: future ? toMoneyStr(bill.debtAmount) : '0.00' });
    }
  }
  for (const change of changes) {
    changedBills.push(await applyChange(tx, change));
    if (change.removeRent.length) retainedMixedBillIds.add(change.bill.id);
  }
  return { changedBills, retainedMixedBillIds, verifiedFutureNonRentDebtBillIds };
}

import { HttpStatus } from '@nestjs/common';
import { AUTH_CODES, ERROR_CODES } from '@mengine/contracts';
import type { ContractTreaty, Prisma } from '@mengine/database';
import { toDecimal, toMoneyStr, type RentStagePreview } from '@mengine/domain-rules';
import { buildFinanceBillScopeWhere } from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import type { TenantContext } from '../../common/tenant.context';
import { lastCarriedBillReceipt, updateBillBalance } from '../finance/bill-balance';
import { loadFinanceRedactionActor, resolveFinanceBillAmountVisible } from '../finance/finance-bill-redaction';
import { assertContractAllowsFinance, getFinancePolicyInTx } from '../finance/finance.service';

const billInclude = {
  housing: { select: { businessType: true } },
  items: { include: { feeSubject: { select: { groupCode: true, subjectCode: true, subjectName: true } } }, orderBy: { id: 'asc' } },
  flowAllocations: { where: lastCarriedBillReceipt.where, select: { id: true }, take: 1 },
  invoiceRecords: { where: { invoiceStatus: { in: ['APPLIED', 'ISSUING', 'ISSUED'] } }, select: { id: true }, take: 1 },
} satisfies Prisma.FinanceBillInclude;
type CycleBill = Prisma.FinanceBillGetPayload<{ include: typeof billInclude }>;
const utcDay = (date: Date) => date.toISOString().slice(0, 10);

function inspectBill(bill: CycleBill, stageStarts: string[]) {
  const rent = bill.items.filter((i) => (i.level1Code === '121' && i.level2Code === 'rent') ||
    (i.feeSubject.groupCode === '121' && i.feeSubject.subjectCode === 'rent'));
  const total = bill.items.reduce((sum, i) => sum.plus(i.amount), toDecimal(0));
  const complete = bill.items.length > 0 && total.eq(bill.receivableAmount) && bill.items.every((i) =>
    i.tradeDirection === 'RECEIVABLE' && i.feeSubject.groupCode === i.level1Code && i.feeSubject.subjectCode === i.level2Code);
  const nonRent = complete && !rent.length && !stageStarts.length;
  const dates = new Set(stageStarts);
  if (bill.billPeriodStart) dates.add(utcDay(bill.billPeriodStart));
  const periodItems = nonRent ? bill.items : rent;
  for (const i of periodItems) if (i.periodStart) dates.add(utcDay(i.periodStart));
  // 应收日只用于已证实的独立非房租单，绝不用来推断旧租账期。
  if (nonRent && !dates.size) dates.add(utcDay(bill.tradeDate));
  return { bill, rent, dates: [...dates].sort(), nonRent, complete: complete && (nonRent || rent.length > 0) };
}

function untouchedReceivable(bill: CycleBill) {
  return bill.billStatus === 'PENDING' && bill.realAmount.isZero() && bill.debtAmount.eq(bill.receivableAmount) &&
    !bill.isFrozen && !bill.isInvalid && !bill.isBadDebt && !bill.isOverdue && bill.overdueDays === 0 &&
    bill.lateFeeAmount.isZero() && bill.serviceFeeAmount.isZero() &&
    !bill.flowAllocations.length && !bill.invoiceRecords.length &&
    bill.items.every((i) => [i.realAmount, i.couponMoney, i.earnestMoney, i.arrearsCarryMoney, i.discountMoney,
      i.rentFreeMoney, i.unfinanceMoney, i.lateMoney, i.reductionLateMoney].every((n) => n.isZero()));
}

function overlapsNewRent(start: string, end: string, stages: RentStagePreview[]) {
  return stages.some((s) => s.endDate >= start && s.startDate <= end && toDecimal(s.stageAmount).gt(0));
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
  tx: Prisma.TransactionClient, tenant: TenantContext, contract: ContractTreaty, exchangeDay: string, newStages: RentStagePreview[],
) {
  // 实际行锁也能与新票据插入的外键锁互斥（仅查账单 version 看不到开票）。
  // 先锁单头，再读关联数据；包括已收单，否则无法识别后期预收冲突。
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM finance_bills
     WHERE contract_id = ${contract.id}::uuid AND deleted_at IS NULL AND bill_status <> 'CANCELLED'
       AND source_type = 'CONTRACT_CYCLE' AND trade_direction = 'RECEIVABLE' AND counterparty_type = 'TENANT'
     ORDER BY id FOR UPDATE`;
  if (!locked.length) return [];
  const bills = await tx.financeBill.findMany({
    where: { id: { in: locked.map((b) => b.id) } }, include: billInclude, orderBy: { id: 'asc' },
  });
  const stages = await tx.contractRentStage.findMany({
    where: { contractId: contract.id }, select: { generatedBillId: true, startDate: true },
  });
  const startsByBill = new Map<string, string[]>();
  for (const s of stages) {
    if (s.generatedBillId) {
      const starts = startsByBill.get(s.generatedBillId) ?? [];
      starts.push(utcDay(s.startDate));
      startsByBill.set(s.generatedBillId, starts);
    }
  }
  const inspected = bills.map((bill) => inspectBill(bill, startsByBill.get(bill.id) ?? []));
  const atPeriodStart = utcDay(contract.contractStart) === exchangeDay || stages.some((s) => utcDay(s.startDate) === exchangeDay) ||
    inspected.some((b) => b.rent.length && b.dates.includes(exchangeDay));

  const changes: Change[] = [];
  for (const { bill, rent, dates, nonRent, complete } of inspected) {
    const start = dates.at(0);
    const lastStart = dates.at(-1);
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
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, `换房涉及原账，请财务复核账单 ${bill.billCode}`);
    }

    const mixed = !future && rent.length < bill.items.length;
    if (mixed) {
      if (rent.every((i) => i.amount.isZero())) continue;
      await assertCanRemoveRent(tx, tenant, contract, bill);
      const remaining = rent.reduce((sum, i) => sum.minus(i.amount), bill.receivableAmount);
      changes.push({ bill, removeRent: rent.map((i) => i.id), receivable: toMoneyStr(remaining), debt: toMoneyStr(remaining) });
    } else {
      await assertBillInScope(tx, tenant, bill.id);
      changes.push({ bill, removeRent: [], receivable: toMoneyStr(bill.receivableAmount),
        debt: future ? toMoneyStr(bill.debtAmount) : '0.00' });
    }
  }
  const audited = [];
  for (const change of changes) audited.push(await applyChange(tx, change));
  return audited;
}

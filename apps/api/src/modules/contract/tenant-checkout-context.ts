import { createHash } from 'node:crypto';
import type { Prisma } from '@mengine/database';
import {
  toDecimal,
  toMoneyStr,
  type DecimalInput,
  type ProratedFeeInput,
  type TenantCheckoutSettlementResult,
} from '@mengine/domain-rules';

type CycleBill = {
  id: string;
  billPeriodStart: Date | null;
  billPeriodEnd: Date | null;
  tradeDate: Date;
  items: Array<{
    level1Code: string | null;
    level2Code: string | null;
    realAmount: Prisma.Decimal;
    amount: Prisma.Decimal;
  }>;
};

function billPeriodBounds(bill: CycleBill): { start: string; end: string } | null {
  const start = bill.billPeriodStart?.toISOString().slice(0, 10);
  const end = bill.billPeriodEnd?.toISOString().slice(0, 10);
  if (start && end) return { start, end };
  const trade = bill.tradeDate.toISOString().slice(0, 10);
  return { start: trade, end: trade };
}

function sumItemReal(bill: CycleBill, level2Code: string): string {
  let sum = toDecimal(0);
  for (const item of bill.items) {
    if (item.level2Code === level2Code) sum = sum.plus(toDecimal(item.realAmount));
  }
  return toMoneyStr(sum);
}

function findContainingCycleBill(bills: CycleBill[], checkoutDate: string): CycleBill | null {
  for (const bill of bills) {
    // 独立押金单的账期覆盖整份合同，不能抢在当期房租账单前面；只认带租金/物管费分项的账单。
    if (!bill.items.some((item) => item.level2Code === 'rent' || item.level2Code === 'tenant_mgmt')) continue;
    const bounds = billPeriodBounds(bill);
    if (!bounds) continue;
    if (checkoutDate >= bounds.start && checkoutDate <= bounds.end) return bill;
  }
  return null;
}

export interface TenantCheckoutBillContext {
  proratedRent: ProratedFeeInput | null;
  propertyMgmt: ProratedFeeInput | null;
  futureCollectedRefundTotal: string;
}

type TenantCheckoutDebtBill = { tradeDirection: string; debtAmount: DecimalInput };

export function tenantCheckoutDebtLineTotal(settlement: Pick<TenantCheckoutSettlementResult, 'deductLines'>) {
  return settlement.deductLines.reduce(
    (total, line) => line.key === 'unpaid_debt' && toDecimal(line.amount).gt(0) ? total.plus(line.amount) : total,
    toDecimal(0),
  );
}

/** 人工调低欠款行时，按原账单应收日从早到晚结转；超出原欠款的金额不冲减其他账单。 */
export function planTenantCheckoutDebtTransfers<T extends TenantCheckoutDebtBill>(
  unpaidBillsInTradeDateOrder: readonly T[],
  debtToTransfer: DecimalInput,
) {
  let remaining = toDecimal(debtToTransfer);
  const transfers: Array<{ bill: T; amount: string }> = [];
  for (const bill of unpaidBillsInTradeDateOrder) {
    if (remaining.lte(0)) break;
    const debt = toDecimal(bill.debtAmount);
    if (bill.tradeDirection !== 'RECEIVABLE' || debt.lte(0)) continue;
    const amount = remaining.lt(debt) ? remaining : debt;
    transfers.push({ bill, amount: toMoneyStr(amount) });
    remaining = remaining.minus(amount);
  }
  return transfers;
}

export function hashCheckoutDebtTransfers(
  transfers: ReadonlyArray<{ bill: { id: string; debtAmount: DecimalInput }; amount: string }>,
) {
  const values = transfers.map(({ bill, amount }) => [bill.id, toMoneyStr(bill.debtAmount), amount]);
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

export async function loadTenantV2CheckoutContext(
  tx: Prisma.TransactionClient,
  contractId: string,
  checkoutDate: string,
): Promise<TenantCheckoutBillContext> {
  const cycleBills = await tx.financeBill.findMany({
    where: {
      contractId,
      deletedAt: null,
      sourceType: 'CONTRACT_CYCLE',
      billStatus: { notIn: ['CANCELLED'] },
    },
    select: {
      id: true,
      billPeriodStart: true,
      billPeriodEnd: true,
      tradeDate: true,
      items: { select: { level1Code: true, level2Code: true, realAmount: true, amount: true } },
    },
    orderBy: { billPeriodStart: 'asc' },
  });

  const current = findContainingCycleBill(cycleBills, checkoutDate);
  let proratedRent: ProratedFeeInput | null = null;
  let propertyMgmt: ProratedFeeInput | null = null;

  if (current) {
    const bounds = billPeriodBounds(current)!;
    const rentCollected = sumItemReal(current, 'rent');
    if (toDecimal(rentCollected).gt(0)) {
      proratedRent = {
        collectedAmount: rentCollected,
        periodStart: bounds.start,
        periodEnd: bounds.end,
        checkoutDate,
      };
    }
    const mgmtCollected = sumItemReal(current, 'tenant_mgmt');
    if (toDecimal(mgmtCollected).gt(0)) {
      propertyMgmt = {
        collectedAmount: mgmtCollected,
        periodStart: bounds.start,
        periodEnd: bounds.end,
        checkoutDate,
      };
    }
  }

  let futureCollectedRefundTotal = toDecimal(0);
  for (const bill of cycleBills) {
    const bounds = billPeriodBounds(bill);
    if (!bounds || bounds.start <= checkoutDate) continue;
    for (const item of bill.items) {
      if (item.level2Code === 'rent' || item.level2Code === 'tenant_mgmt') {
        futureCollectedRefundTotal = futureCollectedRefundTotal.plus(toDecimal(item.realAmount));
      }
    }
  }

  return {
    proratedRent,
    propertyMgmt,
    futureCollectedRefundTotal: toMoneyStr(futureCollectedRefundTotal),
  };
}

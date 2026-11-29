import { Prisma } from '@mengine/database';
import { toMoneyStr } from '@mengine/domain-rules';
import type { ProratedFeeInput } from '@mengine/domain-rules';
import { computeAccruedUnpaidBills, computeCheckoutDebtSum } from './checkout-finalizer';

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
  let sum = new Prisma.Decimal(0);
  for (const item of bill.items) {
    if (item.level2Code === level2Code) sum = sum.plus(item.realAmount);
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
  unpaidDebt: string;
  depositHeld: string;
  proratedRent: ProratedFeeInput | null;
  propertyMgmt: ProratedFeeInput | null;
  futureCollectedRefundTotal: string;
}

export async function loadTenantV2CheckoutContext(
  tx: Prisma.TransactionClient,
  contract: { id: string; rentType: string },
  checkoutDate: string,
  depositHeld: string,
): Promise<TenantCheckoutBillContext> {
  const unpaidBills = await computeAccruedUnpaidBills(tx, contract.id, checkoutDate);
  const unpaidDebt = computeCheckoutDebtSum(unpaidBills, contract.rentType as 'TENANT_RECEIVABLE');

  const cycleBills = await tx.financeBill.findMany({
    where: {
      contractId: contract.id,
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
    if (new Prisma.Decimal(rentCollected).gt(0)) {
      proratedRent = {
        collectedAmount: rentCollected,
        periodStart: bounds.start,
        periodEnd: bounds.end,
        checkoutDate,
      };
    }
    const mgmtCollected = sumItemReal(current, 'tenant_mgmt');
    if (new Prisma.Decimal(mgmtCollected).gt(0)) {
      propertyMgmt = {
        collectedAmount: mgmtCollected,
        periodStart: bounds.start,
        periodEnd: bounds.end,
        checkoutDate,
      };
    }
  }

  let futureCollectedRefundTotal = new Prisma.Decimal(0);
  for (const bill of cycleBills) {
    const bounds = billPeriodBounds(bill);
    if (!bounds || bounds.start <= checkoutDate) continue;
    for (const item of bill.items) {
      if (item.level2Code === 'rent' || item.level2Code === 'tenant_mgmt') {
        futureCollectedRefundTotal = futureCollectedRefundTotal.plus(item.realAmount);
      }
    }
  }

  return {
    unpaidDebt,
    depositHeld,
    proratedRent,
    propertyMgmt,
    futureCollectedRefundTotal: toMoneyStr(futureCollectedRefundTotal),
  };
}
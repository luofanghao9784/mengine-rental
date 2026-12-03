import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import type { FinanceBill, Prisma, TenantTxClient } from '@mengine/database';
import { shanghaiContractToday, toDecimal, type DecimalInput } from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';

export const carriedBillItemWhere = { arrearsCarryMoney: { gt: 0 } } satisfies Prisma.FinanceBillItemWhereInput;

// 红冲保留原分摊；只有仍有效的流水可以作为结转原单的末笔收款。
export const lastCarriedBillReceipt = {
  where: { flow: { isReversed: false, natureCode: { not: 'REVERSAL' } } },
  orderBy: { flow: { transactionAt: 'desc' } },
  select: { flow: { select: { transactionAt: true } } },
} satisfies Prisma.FinanceFlowAllocationFindFirstArgs;

export const overdueBillWhere = {
  billStatus: { not: 'CANCELLED' },
  OR: [{ billStatus: 'OVERDUE' }, { isOverdue: true }],
  // 红冲重开后再次结清的原单可以保留历史逾期信息，但已无逾期待收。
  NOT: { debtAmount: { lte: 0 }, items: { some: carriedBillItemWhere } },
} satisfies Prisma.FinanceBillWhereInput;

export function resolveRoomArrearsDates<Item extends { itemTradeDate?: string }>(
  input: { tradeDate?: string; items: Item[] },
  now: Date,
) {
  const tradeDate = input.tradeDate ?? shanghaiContractToday(now).toISOString().slice(0, 10);
  return {
    tradeDate,
    items: input.items.map((item) => ({ ...item, itemTradeDate: item.itemTradeDate ?? tradeDate })),
  };
}

export function carriedBillOverdueFields(
  tradeDate: Date, debtAmount: DecimalInput, asOf: Date, lastReceiptAt: Date | null = null,
) {
  const reference = toDecimal(debtAmount).gt(0) ? asOf : lastReceiptAt;
  if (!reference) return { isOverdue: false, overdueDays: 0 };
  const day = shanghaiContractToday(reference);
  const overdueDays = Math.max(0, (day.getTime() - tradeDate.getTime()) / 86_400_000);
  return { isOverdue: overdueDays > 0, overdueDays };
}

export async function lockBillBalance(tx: TenantTxClient, billId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('bill-coupon:' || ${billId}::uuid::text, 0))`;
}

export async function updateBillBalance(
  tx: TenantTxClient, bill: Pick<FinanceBill, 'id' | 'version'>, data: Prisma.FinanceBillUpdateManyMutationInput,
) {
  const updated = await tx.financeBill.updateMany({
    where: { id: bill.id, version: bill.version, deletedAt: null },
    data: { ...data, version: { increment: 1 } },
  });
  if (updated.count !== 1) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Bill version mismatch');
  }
}

import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import type { FinanceBill, Prisma, TenantTxClient } from '@mengine/database';
import { shanghaiContractToday, toDecimal, type DecimalInput } from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';

export const carriedBillItemWhere = { arrearsCarryMoney: { gt: 0 } } satisfies Prisma.FinanceBillItemWhereInput;

export const overdueBillWhere = {
  billStatus: { not: 'CANCELLED' },
  OR: [{ billStatus: 'OVERDUE' }, { isOverdue: true }],
  // 红冲重开后再次结清的原单可以保留历史逾期信息，但已无逾期待收。
  NOT: { debtAmount: { lte: 0 }, items: { some: carriedBillItemWhere } },
} satisfies Prisma.FinanceBillWhereInput;

export function carriedBillOverdueFields(tradeDate: Date, debtAmount: DecimalInput, asOf: Date) {
  // 与核销结清一致：没有剩余欠款时不写逾期字段，保留已发生的逾期历史。
  if (toDecimal(debtAmount).lte(0)) return null;
  const today = shanghaiContractToday(asOf);
  const overdueDays = Math.max(0, (today.getTime() - tradeDate.getTime()) / 86_400_000);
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

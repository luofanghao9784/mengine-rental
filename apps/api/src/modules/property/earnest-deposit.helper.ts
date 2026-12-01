import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DomainHttpException } from '../../common/http-envelope';

/**
 * 定金应收（DEPOSIT_EARNEST + RECEIVABLE）的归属必须以账单身份为准。
 *
 * 同房多笔有效定金时不能按 createdAt 猜「当前定金」：时间只代表建账顺序，
 * 不代表哪一笔仍在本次预订名下。调用方要么拿到唯一一笔，要么明确拒绝并要求人工核对。
 */
export async function findActiveEarnestReceivableBillsInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
): Promise<Array<{ id: string; receivableAmount: Prisma.Decimal; billStatus: string }>> {
  return tx.financeBill.findMany({
    where: {
      roomId,
      deletedAt: null,
      sourceType: 'DEPOSIT_EARNEST',
      tradeDirection: 'RECEIVABLE',
      billStatus: { not: 'CANCELLED' },
    },
    select: { id: true, receivableAmount: true, billStatus: true },
    orderBy: { id: 'asc' },
  });
}

export async function resolveCurrentEarnestReceivableInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
): Promise<{ id: string; receivableAmount: Prisma.Decimal; billStatus: string } | null> {
  const bills = await findActiveEarnestReceivableBillsInTx(tx, roomId);
  if (bills.length === 0) return null;
  if (bills.length > 1) {
    throw new DomainHttpException(
      HttpStatus.CONFLICT,
      ERROR_CODES.CONFLICT,
      '房间存在多笔有效定金应收，无法确定当前定金；请人工核对应收归属后再处理',
    );
  }
  return bills[0];
}

export async function assertNoActiveEarnestReceivableInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
): Promise<void> {
  const bills = await findActiveEarnestReceivableBillsInTx(tx, roomId);
  if (bills.length > 0) {
    throw new DomainHttpException(
      HttpStatus.CONFLICT,
      ERROR_CODES.CONFLICT,
      '房间已有有效定金应收，同一预订只允许一笔定金；请先在原定金上处理后再登记',
    );
  }
}
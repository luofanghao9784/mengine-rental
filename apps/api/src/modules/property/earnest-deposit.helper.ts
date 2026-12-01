import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import { toDecimal, toMoneyStr } from '@mengine/domain-rules';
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

/**
 * 签约抵扣会在合同里记下被抵扣的定金应收身份，并从首期租金账单的 earnestMoney 得出实际已用额。
 * 退款、登记驳回都只认这一份关联，不再按金额或创建时间猜是哪一笔定金。
 */
export async function getEarnestUsedAmountInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
  earnestBillId: string,
): Promise<Prisma.Decimal> {
  const [earnestBill, contracts] = await Promise.all([
    tx.financeBill.findFirst({
      where: { id: earnestBillId, roomId, deletedAt: null },
      select: { createdAt: true },
    }),
    tx.contractTreaty.findMany({
      where: { roomId, deletedAt: null },
      select: { id: true, contractExtrasJson: true, createdAt: true },
    }),
  ]);
  const contractIds = contracts
    .filter((contract) => {
      const extras = contract.contractExtrasJson;
      const marked =
        extras !== null &&
        typeof extras === 'object' &&
        !Array.isArray(extras) &&
        (extras as Record<string, unknown>).earnestDeductionBillId === earnestBillId;
      // 兼容本次改动前已经抵扣、合同里没有新标记的数据：当前定金之后创建的合同
      // 只可能属于本次预订，仍按账单既有的 earnestMoney 计入已用额。
      return marked || (Boolean(earnestBill) && contract.createdAt >= earnestBill!.createdAt);
    })
    .map((contract) => contract.id);
  if (contractIds.length === 0) return toDecimal(0);

  const bills = await tx.financeBill.findMany({
    where: {
      roomId,
      contractId: { in: contractIds },
      sourceType: 'CONTRACT_CYCLE',
      deletedAt: null,
      billStatus: { not: 'CANCELLED' },
    },
    select: { items: { select: { earnestMoney: true } } },
  });

  let usedAmount = toDecimal(0);
  for (const bill of bills) {
    for (const item of bill.items) {
      usedAmount = usedAmount.plus(item.earnestMoney);
    }
  }
  return usedAmount;
}

export interface EarnestRefundableAmount {
  receivableAmount: Prisma.Decimal;
  usedAmount: Prisma.Decimal;
  refundableAmount: Prisma.Decimal;
}

export async function resolveEarnestRefundableInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
  earnestBill: { id: string; receivableAmount: Prisma.Decimal },
): Promise<EarnestRefundableAmount> {
  const usedAmount = await getEarnestUsedAmountInTx(tx, roomId, earnestBill.id);
  const remaining = earnestBill.receivableAmount.minus(usedAmount);
  return {
    receivableAmount: earnestBill.receivableAmount,
    usedAmount,
    refundableAmount: remaining.isNegative() ? toDecimal(0) : remaining,
  };
}

export async function assertEarnestRefundWithinRefundableInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
  earnestBill: { id: string; receivableAmount: Prisma.Decimal },
  refundAmount: Prisma.Decimal | string,
): Promise<EarnestRefundableAmount> {
  const refundable = await resolveEarnestRefundableInTx(tx, roomId, earnestBill);
  if (toDecimal(refundAmount).greaterThan(refundable.refundableAmount)) {
    // 错误文案对所有调用者统一不含精确可退额，避免无金额查看权限的审批人从 409 读出真实余额。
    throw new DomainHttpException(
      HttpStatus.CONFLICT,
      ERROR_CODES.CONFLICT,
      '退款金额不能超过该笔定金当前可退额；已抵扣部分不可再退，请按剩余可退额重新提交或核对合同',
    );
  }
  return refundable;
}

/**
 * 退款成功后的定金应收处理：
 * - 仍有已用额：保留这笔应收，只把金额收敛为已用部分并记作已核销，避免整单作废后失去抵扣依据，
 *   也避免原 1000 应收继续存在而被再次按 700 退款；
 * - 已用额为 0：沿用原行为整单作废，并仅在房间仍为 RESERVED 时释放为空房。
 */
export async function applyEarnestRefundAccountingInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
  earnestBill: { id: string; receivableAmount: Prisma.Decimal },
  refundable: EarnestRefundableAmount,
): Promise<'RETAINED' | 'CANCELLED'> {
  const retainedAmount = refundable.usedAmount.greaterThan(refundable.receivableAmount)
    ? refundable.receivableAmount
    : refundable.usedAmount;

  if (retainedAmount.greaterThan(0)) {
    const retained = toMoneyStr(retainedAmount);
    const firstItem = await tx.financeBillItem.findFirst({
      where: { billId: earnestBill.id },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    if (firstItem) {
      await tx.financeBillItem.update({
        where: { id: firstItem.id },
        data: { amount: retained, realAmount: retained },
      });
    }
    await tx.financeBill.update({
      where: { id: earnestBill.id },
      data: {
        receivableAmount: retained,
        realAmount: retained,
        debtAmount: '0.00',
        billStatus: 'SETTLED',
        isInvalid: false,
        version: { increment: 1 },
      },
    });
    return 'RETAINED';
  }

  await tx.financeBill.update({
    where: { id: earnestBill.id },
    data: { billStatus: 'CANCELLED', isInvalid: true, version: { increment: 1 } },
  });
  await tx.room.updateMany({
    where: { id: roomId, leaseState: 'RESERVED' },
    data: { leaseState: 'VACANT', version: { increment: 1 } },
  });
  return 'CANCELLED';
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
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import { toDecimal, toMoneyStr } from '@mengine/domain-rules';
import type { FinanceBill, Prisma } from '@mengine/database';
import { DomainHttpException } from '../../common/http-envelope';
import { UUID_REGEX } from '../../common/zod-validation.pipe';
import { updateBillBalance } from '../finance/bill-balance';

const DEDUCTIBLE_EARNEST_BILL_STATUSES = new Set(['PENDING', 'PARTIAL', 'SETTLED']);

type EarnestReceivable = Pick<
  FinanceBill,
  'id' | 'receivableAmount' | 'realAmount' | 'billStatus' | 'isBadDebt' | 'version'
>;

/**
 * 定金应收（DEPOSIT_EARNEST + RECEIVABLE）的归属必须以账单身份为准。
 *
 * 同房多笔有效定金时不能按 createdAt 猜「当前定金」：时间只代表建账顺序，
 * 不代表哪一笔仍在本次预订名下。调用方要么拿到唯一一笔，要么明确拒绝并要求人工核对。
 */
export async function findActiveEarnestReceivableBillsInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
): Promise<EarnestReceivable[]> {
  return tx.financeBill.findMany({
    where: {
      roomId,
      deletedAt: null,
      sourceType: 'DEPOSIT_EARNEST',
      tradeDirection: 'RECEIVABLE',
      billStatus: { not: 'CANCELLED' },
    },
    select: { id: true, receivableAmount: true, realAmount: true, billStatus: true, isBadDebt: true, version: true },
    orderBy: { id: 'asc' },
  });
}

export async function resolveCurrentEarnestReceivableInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
  { rejectAmbiguous = true }: { rejectAmbiguous?: boolean } = {},
): Promise<EarnestReceivable | null> {
  const bills = await findActiveEarnestReceivableBillsInTx(tx, roomId);
  if (bills.length === 0) return null;
  if (bills.length > 1) {
    if (!rejectAmbiguous) return null;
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
 * 明确标记优先；只有缺少有效账单 ID 的历史合同才按原单建账时间回退。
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
      if (extras !== null && typeof extras === 'object' && !Array.isArray(extras)) {
        const id = extras.earnestDeductionBillId;
        if (typeof id === 'string' && UUID_REGEX.test(id.trim())) {
          return id.trim().toLowerCase() === earnestBillId.toLowerCase();
        }
      }
      return earnestBill !== null && contract.createdAt >= earnestBill.createdAt;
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

export async function getRoomEarnestDeductionBasisInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
  options?: { rejectAmbiguous?: boolean },
): Promise<{ amount: string; earnestBillId: string } | null> {
  const room = await tx.room.findFirst({ where: { id: roomId, deletedAt: null }, select: { leaseState: true } });
  if (room?.leaseState !== 'RESERVED') return null;

  const currentEarnest = await resolveCurrentEarnestReceivableInTx(tx, roomId, options);
  if (!currentEarnest || !DEDUCTIBLE_EARNEST_BILL_STATUSES.has(currentEarnest.billStatus)) return null;

  const { refundableAmount } = await resolveEarnestRefundableInTx(tx, roomId, currentEarnest);
  if (!refundableAmount.greaterThan(0)) return null;
  return { amount: toMoneyStr(refundableAmount), earnestBillId: currentEarnest.id };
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
 * - 已用额 > 0：只按本次实际退款额扣减原应收和明细应收，保留尚未抵扣/尚未退还的余额，
 *   已用部分继续留在原应收上，欠款按退款后应收减去原单实收计算。
 *   房间仍有在途抵扣合同时不释放。
 * - 已用额 = 0：沿用原行为整单作废，并仅在房间仍为 RESERVED 时释放为空房。
 */
export async function applyEarnestRefundAccountingInTx(
  tx: Prisma.TransactionClient,
  roomId: string,
  earnestBill: EarnestReceivable,
  refundable: EarnestRefundableAmount,
  refundAmount: Prisma.Decimal | string,
): Promise<'RETAINED' | 'CANCELLED'> {
  if (refundable.usedAmount.greaterThan(0)) {
    const requested = toDecimal(refundAmount);
    if (!requested.greaterThan(0)) return 'RETAINED';

    const nextReceivable = refundable.receivableAmount.minus(requested);
    const safeReceivable = nextReceivable.isNegative() ? toDecimal(0) : nextReceivable;
    const nextDebt = safeReceivable.minus(earnestBill.realAmount);
    const safeDebt = nextDebt.isNegative() ? toDecimal(0) : nextDebt;
    let billStatus = earnestBill.billStatus;
    if (earnestBill.isBadDebt) {
      billStatus = 'BAD_DEBT';
    } else if (DEDUCTIBLE_EARNEST_BILL_STATUSES.has(billStatus)) {
      billStatus = safeDebt.isZero() ? 'SETTLED' : earnestBill.realAmount.gt(0) ? 'PARTIAL' : 'PENDING';
    }
    const firstItem = await tx.financeBillItem.findFirst({
      where: { billId: earnestBill.id },
      orderBy: { id: 'asc' },
      select: { id: true, amount: true },
    });
    if (firstItem) {
      const nextItemAmount = toDecimal(firstItem.amount).minus(requested);
      await tx.financeBillItem.update({
        where: { id: firstItem.id },
        data: { amount: toMoneyStr(nextItemAmount.isNegative() ? toDecimal(0) : nextItemAmount) },
      });
    }
    // 只减本次退款额；原单实收保持原收款流水口径，不退足剩余额时未退余额仍可继续退。
    await updateBillBalance(tx, earnestBill, {
      receivableAmount: toMoneyStr(safeReceivable),
      debtAmount: toMoneyStr(safeDebt),
      billStatus,
      isInvalid: false,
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

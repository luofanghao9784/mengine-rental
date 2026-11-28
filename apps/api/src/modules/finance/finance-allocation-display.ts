import type { TradeDirection } from '@mengine/database';
import { toDecimal, toMoneyStr } from '@mengine/domain-rules';

/** 分摊库内为正数；展示/导出按明细方向相对单据方向带符号（正向+、抵扣−）。 */
export function signedAllocationForBillItem(
  billTradeDirection: TradeDirection,
  itemTradeDirection: TradeDirection,
  allocatedAmount: { toString(): string },
): string {
  const amt = toDecimal(allocatedAmount);
  if (itemTradeDirection === billTradeDirection) {
    return toMoneyStr(amt);
  }
  return toMoneyStr(amt.negated());
}

export function sumSignedAllocations(
  billTradeDirection: TradeDirection,
  rows: Array<{ billTradeDirection?: TradeDirection; itemTradeDirection: TradeDirection; allocatedAmount: { toString(): string } }>,
): string {
  let sum = toDecimal(0);
  for (const row of rows) {
    const billDir = row.billTradeDirection ?? billTradeDirection;
    sum = sum.plus(
      toDecimal(signedAllocationForBillItem(billDir, row.itemTradeDirection, row.allocatedAmount)),
    );
  }
  return toMoneyStr(sum);
}
import { toDecimal } from '@mengine/domain-rules';

/**
 * 7.4：账单可被人工/扣除置为已收，但没有任何收款流水。
 * 列表「实收付金额」按流水口径展示 0；详情仍显示账单已收金额。
 */
export function isReceivedWithoutFlow(realAmount: string, hasActiveFlow: boolean): boolean {
  if (!/^\d+(?:\.\d+)?$/.test(realAmount)) return false;
  return toDecimal(realAmount).gt(0) && !hasActiveFlow;
}

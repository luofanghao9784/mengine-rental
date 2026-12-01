import { isMoneyRedacted } from '@/lib/format';

/**
 * 退定金表单的初始金额只能来自服务端返回的真实定金金额。
 * 金额被遮罩（`***`）或没有当前定金时，留空让经办人填写，不用固定 1000 或 0 顶替。
 * 可退额由服务端按真实数据核对，前端不接收也不推算剩余可退额。
 */
export function resolveInitialRefundDepositAmount(earnestAmount: string | null | undefined): string {
  if (!earnestAmount || isMoneyRedacted(earnestAmount)) return '';
  return earnestAmount;
}
import { toDecimal, toMoneyStr, type DecimalInput } from './money';

/**
 * 金额不可见时的唯一占位。接口返回这个字符串，不返回 null，也不返回 0。
 * 浏览器组件只能引用本文件：包入口会带上 node:crypto，Next 客户端打不进包。
 */
export const REDACTED_MONEY = '***';

/**
 * 汇总的唯一入口。只要有一项不是明确可见，整笔返回 REDACTED_MONEY，不能先把可见行加出来。
 * 全部可见时用 decimal.js 求和，再按 money.ts 的 toMoneyStr 保留两位。
 */
export function redactAggregate(items: ReadonlyArray<{ amount: DecimalInput; visible: boolean }>): string {
  for (const item of items) {
    if (item.visible !== true) return REDACTED_MONEY;
  }
  let sum = toDecimal(0);
  for (const item of items) {
    sum = sum.plus(toDecimal(item.amount));
  }
  return toMoneyStr(sum);
}

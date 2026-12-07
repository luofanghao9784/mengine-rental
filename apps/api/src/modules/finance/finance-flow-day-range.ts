import { shanghaiDayStartUtc, shanghaiNextDayStartUtc } from '@mengine/domain-rules';

const DAY_MS = 86_400_000;

export type FinanceFlowDayRange = { gte?: Date; lt?: Date };

/** `YYYY-MM-DD` → UTC 日序号（与 #476 报表同口径）。 */
function dayIndex(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00.000Z`) / DAY_MS);
}

/**
 * 流水账按 `transactionAt` 的上海业务日归日：起日 00:00:00+08:00 含，止日次日 00:00:00+08:00 不含。
 * 入参是已通过 `parseFinanceDateParam` 校验的真实 `YYYY-MM-DD`；无起止返回 null，调用方不加日期谓词。
 * 列表、底栏、两种流水 XLSX 与受限候选 SQL 必须共用本函数，不得各自截 UTC。
 */
export function financeFlowDayRange(filters: { startDate?: string; endDate?: string }): FinanceFlowDayRange | null {
  const start = filters.startDate ? dayIndex(filters.startDate) : null;
  const end = filters.endDate ? dayIndex(filters.endDate) : null;
  if (start === null && end === null) return null;
  return {
    ...(start !== null ? { gte: shanghaiDayStartUtc(start) } : {}),
    ...(end !== null ? { lt: shanghaiNextDayStartUtc(end) } : {}),
  };
}
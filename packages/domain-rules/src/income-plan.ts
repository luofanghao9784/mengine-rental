import Decimal from 'decimal.js';
import { addMoney, assertNonNegativeMoney, compareMoney, subMoney, toDecimal, toMoneyStr } from './money';
import { isPriceProtectedPlanKind } from './income-plan-kinds';

export interface SplitPlanPeriodInput {
  totalAmount: string;
  periodCount: number;
  intervalMonths: number;
  firstDueDate: string;
}

export interface PlanPeriodSplit {
  seq: number;
  dueDate: string;
  amount: string;
}

const ALLOWED_INTERVAL_MONTHS = new Set([1, 2, 3, 4, 6, 12, 24]);

export function assertValidPlanSplitInput(input: SplitPlanPeriodInput): void {
  if (!Number.isInteger(input.periodCount) || input.periodCount < 1) {
    throw new Error('收款/付款期数必须为正整数');
  }
  if (!ALLOWED_INTERVAL_MONTHS.has(input.intervalMonths)) {
    throw new Error('缴费间隔不合法');
  }
  assertNonNegativeMoney(input.totalAmount, '计划总金额');
  if (compareMoney(input.totalAmount, '0.00') <= 0) {
    throw new Error('计划总金额必须大于 0');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.firstDueDate)) {
    throw new Error('首次收付款日格式必须为 YYYY-MM-DD');
  }
  const parsed = new Date(`${input.firstDueDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== input.firstDueDate) {
    throw new Error('首次收付款日不是有效日期');
  }
}

/**
 * 全房通尾差规则待采集。mengine 内部约定：前 n−1 期四舍五入到分，末期补差。
 */
export function splitEvenPlanAmounts(totalAmount: string, periodCount: number): string[] {
  assertNonNegativeMoney(totalAmount, '计划总金额');
  if (periodCount < 1) throw new Error('期数必须为正整数');
  const total = toDecimal(totalAmount);
  const base = total.dividedBy(periodCount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const amounts: string[] = [];
  let allocated = toDecimal(0);
  for (let i = 0; i < periodCount - 1; i++) {
    const slice = toMoneyStr(base);
    amounts.push(slice);
    allocated = allocated.plus(toDecimal(slice));
  }
  amounts.push(toMoneyStr(total.minus(allocated)));
  return amounts;
}

/** 全房通月末顺延规则待采集。内部约定：加月后取目标月最后一天若日溢出。 */
export function addPlanIntervalMonths(isoDate: string, intervalMonths: number): string {
  const [y, m, d] = isoDate.split('-').map((v) => Number(v));
  let targetMonth = m - 1 + intervalMonths;
  const targetYear = y + Math.floor(targetMonth / 12);
  targetMonth = ((targetMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  const mm = String(targetMonth + 1).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

export function splitEvenPlanPeriods(input: SplitPlanPeriodInput): PlanPeriodSplit[] {
  assertValidPlanSplitInput(input);
  const amounts = splitEvenPlanAmounts(input.totalAmount, input.periodCount);
  const periods: PlanPeriodSplit[] = [];
  for (let i = 0; i < input.periodCount; i++) {
    periods.push({
      seq: i + 1,
      dueDate: addPlanIntervalMonths(input.firstDueDate, i * input.intervalMonths),
      amount: amounts[i],
    });
  }
  return periods;
}

export function assertPeriodsSumEqualsTotal(periods: ReadonlyArray<{ amount: string }>, totalAmount: string): void {
  let sum = toDecimal(0);
  for (const p of periods) {
    sum = sum.plus(toDecimal(p.amount));
  }
  if (compareMoney(toMoneyStr(sum), totalAmount) !== 0) {
    throw new Error(`期次金额合计 ${toMoneyStr(sum)} 与计划总金额 ${totalAmount} 不一致`);
  }
}

export function evenPerPeriodAmountPreview(totalAmount: string, periodCount: number): string {
  if (periodCount < 1) return '0.00';
  return toMoneyStr(
    toDecimal(totalAmount).dividedBy(periodCount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
  );
}

export function formatIntervalMonthsLabel(months: number): string {
  if (months === 12) return '1年';
  if (months === 24) return '2年';
  return `${months}个月`;
}

/** 收支计划行金额是否对当前角色可见（汇总走 redactAggregate）。 */
export function incomePlanAmountVisible(
  isSuperManager: boolean,
  fieldFlags: Readonly<Record<string, boolean>>,
  kindCode: string,
): boolean {
  if (isSuperManager) return true;
  const moneyFlags = [
    'viewLeasePrice',
    'viewTenantsDepositMoney',
    'viewHouseJoePrice',
    'viewHouseDepositMoney',
    'viewPayInfo',
  ] as const;
  const anyView = moneyFlags.some((f) => fieldFlags[f] === true);
  if (!anyView) return false;
  if (isPriceProtectedPlanKind(kindCode)) {
    return fieldFlags.viewLeasePrice === true || fieldFlags.viewHouseJoePrice === true;
  }
  return true;
}

export const INCOME_PLAN_AUDIT_LABEL: Record<string, string> = {
  PENDING: '未审核',
  APPROVED: '已审核',
  REJECTED: '驳回',
};

export const INCOME_PLAN_DIRECTION_LABEL: Record<string, string> = {
  RECEIVABLE: '应收',
  PAYABLE: '应支',
};

export { addMoney, subMoney };
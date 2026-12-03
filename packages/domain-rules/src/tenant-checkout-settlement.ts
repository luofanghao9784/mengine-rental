import { REDACTED_MONEY } from './redacted-money';
import { addMoney, subMoney, toDecimal, toMoneyStr } from './money';

/**
 * 退房日是否计入已住天数。内部约定，待与全房通核对。
 */
export const TENANT_CHECKOUT_CHECKOUT_DAY_COUNTS_AS_OCCUPIED = true;

export type TenantCheckoutNature = 'NORMAL' | 'BREACH' | 'NO_DEAL';

export type TenantCheckoutLineSide = 'REFUND' | 'DEDUCT';

export interface TenantCheckoutSettlementLine {
  key: string;
  feeName: string;
  side: TenantCheckoutLineSide;
  amount: string;
  periodLabel: string | null;
  comment: string;
  manuallyEdited: boolean;
  level1Code: string | null;
  level2Code: string | null;
}

type CheckoutLineIdentity = Pick<TenantCheckoutSettlementLine, 'feeName'> &
  Partial<Pick<TenantCheckoutSettlementLine, 'key' | 'comment' | 'manuallyEdited'>>;

export const TENANT_CHECKOUT_FUTURE_REFUND = {
  feeName: '未住账期已收',
  comment: '退房日后未开始账期已收部分整期退还（内部约定，待与全房通核对）',
} as const;

export function isTenantCheckoutFutureBillRefund(line: CheckoutLineIdentity): boolean {
  // extra-refund-0 也可能是经办人的调整行；只有系统生成的未来账期退款使用这段注释。
  const { feeName, comment } = TENANT_CHECKOUT_FUTURE_REFUND;
  return line.key === 'extra-refund-0' && line.feeName === feeName &&
    (line.comment === comment || (line.manuallyEdited === true && line.comment === `${comment}（手改）`));
}

export function hasStaleTenantCheckoutLineKeys(
  submitted: readonly CheckoutLineIdentity[] | undefined,
  current: readonly TenantCheckoutSettlementLine[],
): boolean {
  return submitted?.some((line) => {
    // 无 key 的旧式追加行和弹窗的 custom- 新增行独立于试算。
    if (!line.key || line.key.startsWith('custom-')) return false;
    const isFutureRefund = isTenantCheckoutFutureBillRefund(line);
    // 房源页的调整项由经办人添加；退款侧唯一复用此格式的系统行是未来账期退款。
    if (!isFutureRefund && /^extra-(refund|deduct)-\d+$/.test(line.key)) return false;
    return !current.some((row) => row.key === line.key && isTenantCheckoutFutureBillRefund(row) === isFutureRefund);
  }) ?? false;
}

export interface ProratedFeeInput {
  collectedAmount: string;
  periodStart: string;
  periodEnd: string;
  checkoutDate: string;
}

export interface TenantCheckoutSettlementInput {
  depositHeld: string;
  proratedRent?: ProratedFeeInput | null;
  propertyMgmt?: ProratedFeeInput | null;
  prepaidElectricity?: { quantity: string; unitPrice: string; checkoutDate: string } | null;
  unpaidDebt: string;
  penaltyAmount?: string;
  energyDeductTotal?: string;
  extraRefundLines?: Array<Pick<TenantCheckoutSettlementLine, 'feeName' | 'amount' | 'comment' | 'periodLabel'>>;
  extraDeductLines?: Array<Pick<TenantCheckoutSettlementLine, 'feeName' | 'amount' | 'comment' | 'periodLabel'>>;
  /** 前端提交的最终行；未传或传空数组时使用该侧默认行。 */
  refundLinesOverride?: Array<{
    key?: string;
    feeName: string;
    amount: string;
    periodLabel?: string | null;
    comment?: string;
    manuallyEdited?: boolean;
    level1Code?: string | null;
    level2Code?: string | null;
  }>;
  deductLinesOverride?: Array<{
    key?: string;
    feeName: string;
    amount: string;
    periodLabel?: string | null;
    comment?: string;
    manuallyEdited?: boolean;
    level1Code?: string | null;
    level2Code?: string | null;
  }>;
}

export interface TenantCheckoutSettlementResult {
  refundLines: TenantCheckoutSettlementLine[];
  deductLines: TenantCheckoutSettlementLine[];
  refundTotal: string;
  deductTotal: string;
  /** 正数 = 公司应向租客退；负数 = 租客应向公司补交 */
  netRefundOrCollect: string;
  /** 全房通展示口径：负数表示应退给租客 */
  settlementDisplayTotal: string;
  /** 已住折算租金（非剩余），供旧字段 proratedRentAmount 映射 */
  occupiedRentAmount: string;
}

export function daysInclusiveUtc(start: string, end: string): number {
  const s = new Date(`${start}T00:00:00Z`);
  const e = new Date(`${end}T00:00:00Z`);
  if (e < s) throw new Error('periodEnd 不能早于 periodStart');
  return Math.round((e.getTime() - s.getTime()) / 86_400_000) + 1;
}

export function computeOccupiedDays(periodStart: string, checkoutDate: string): number {
  if (checkoutDate < periodStart) throw new Error('退房日不能早于账期开始');
  return daysInclusiveUtc(periodStart, checkoutDate);
}

/**
 * 剩余 = 实收 × (D − d) ÷ D，一次乘除四舍五入到分。内部约定，待与全房通核对。
 */
export function computeRemainingFromCollected(collectedAmount: string, periodDays: number, occupiedDays: number): string {
  if (periodDays <= 0) throw new Error('账期天数 D 必须大于 0');
  if (occupiedDays > periodDays) throw new Error('已住天数不能大于账期天数');
  if (occupiedDays < 0) throw new Error('已住天数不能为负');
  const a = toDecimal(collectedAmount);
  const remaining = a.mul(periodDays - occupiedDays).div(periodDays);
  return toMoneyStr(remaining);
}

export function formatRemainingRentComment(
  remaining: string,
  collected: string,
  periodDays: number,
  occupiedDays: number,
): string {
  return `租金剩余${remaining}元=实收${collected}元-已住(${collected}/${periodDays}*${occupiedDays})`;
}

export function formatPropertyMgmtComment(
  remaining: string,
  collected: string,
  periodDays: number,
  occupiedDays: number,
): string {
  return `物管费剩余${remaining}元=实收${collected}元-已住(${collected}/${periodDays}*${occupiedDays})`;
}

export function formatPrepaidElectricityComment(total: string, quantity: string, unitPrice: string): string {
  return `预存电费，共${total}元=电量剩余${quantity}度*${unitPrice}元/度`;
}

function defaultPeriodLabelAfterCheckout(checkoutDate: string, periodEnd: string): string {
  const next = new Date(`${checkoutDate}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const from = next.toISOString().slice(0, 10);
  return `${from} 至 ${periodEnd}`;
}

function sumLineAmounts(lines: ReadonlyArray<{ amount: string }>): string {
  return lines.reduce((acc, line) => addMoney(acc, line.amount), '0.00');
}

function mapOverrideLines(
  side: TenantCheckoutLineSide,
  lines: TenantCheckoutSettlementInput['refundLinesOverride'],
  defaults: TenantCheckoutSettlementLine[],
): TenantCheckoutSettlementLine[] {
  if (!lines?.length) return defaults;
  return lines.map((line, index) => ({
    key: line.key ?? `${side}-${index}`,
    feeName: line.feeName,
    side,
    amount: toMoneyStr(line.amount),
    periodLabel: line.periodLabel ?? null,
    comment: line.comment ?? '',
    manuallyEdited: Boolean(line.manuallyEdited),
    level1Code: line.level1Code ?? null,
    level2Code: line.level2Code ?? null,
  }));
}

export function calculateTenantCheckoutSettlement(input: TenantCheckoutSettlementInput): TenantCheckoutSettlementResult {
  const defaultRefund: TenantCheckoutSettlementLine[] = [];

  if (toDecimal(input.depositHeld).gt(0)) {
    defaultRefund.push({
      key: 'deposit',
      feeName: '押金',
      side: 'REFUND',
      amount: toMoneyStr(input.depositHeld),
      periodLabel: null,
      comment: '押金',
      manuallyEdited: false,
      level1Code: '121',
      level2Code: 'deposit',
    });
  }

  let occupiedRentAmount = '0.00';

  if (input.proratedRent) {
    const { collectedAmount, periodStart, periodEnd, checkoutDate } = input.proratedRent;
    const d = computeOccupiedDays(periodStart, checkoutDate);
    const D = daysInclusiveUtc(periodStart, periodEnd);
    const remaining = computeRemainingFromCollected(collectedAmount, D, d);
    occupiedRentAmount = subMoney(collectedAmount, remaining);
    if (toDecimal(remaining).gt(0)) {
      defaultRefund.push({
        key: 'remaining_rent',
        feeName: '剩余房租',
        side: 'REFUND',
        amount: remaining,
        periodLabel: defaultPeriodLabelAfterCheckout(checkoutDate, periodEnd),
        comment: formatRemainingRentComment(remaining, toMoneyStr(collectedAmount), D, d),
        manuallyEdited: false,
        level1Code: '121',
        level2Code: 'rent',
      });
    }
  }

  if (input.propertyMgmt) {
    const { collectedAmount, periodStart, periodEnd, checkoutDate } = input.propertyMgmt;
    const d = computeOccupiedDays(periodStart, checkoutDate);
    const D = daysInclusiveUtc(periodStart, periodEnd);
    const remaining = computeRemainingFromCollected(collectedAmount, D, d);
    if (toDecimal(remaining).gt(0)) {
      defaultRefund.push({
        key: 'remaining_property_mgmt',
        feeName: '物管费',
        side: 'REFUND',
        amount: remaining,
        periodLabel: defaultPeriodLabelAfterCheckout(checkoutDate, periodEnd),
        comment: formatPropertyMgmtComment(remaining, toMoneyStr(collectedAmount), D, d),
        manuallyEdited: false,
        level1Code: '57',
        level2Code: 'tenant_mgmt',
      });
    }
  }

  if (input.prepaidElectricity) {
    const { quantity, unitPrice, checkoutDate } = input.prepaidElectricity;
    const total = toMoneyStr(toDecimal(quantity).mul(unitPrice));
    if (toDecimal(total).gt(0)) {
      defaultRefund.push({
        key: 'prepaid_electricity',
        feeName: '预存电费',
        side: 'REFUND',
        amount: total,
        periodLabel: checkoutDate,
        comment: formatPrepaidElectricityComment(total, quantity, unitPrice),
        manuallyEdited: false,
        level1Code: '104',
        level2Code: 'electricity_fee',
      });
    }
  }

  for (const [idx, extra] of (input.extraRefundLines ?? []).entries()) {
    defaultRefund.push({
      key: `extra-refund-${idx}`,
      feeName: extra.feeName,
      side: 'REFUND',
      amount: toMoneyStr(extra.amount),
      periodLabel: extra.periodLabel ?? null,
      comment: extra.comment ?? '',
      manuallyEdited: false,
      level1Code: null,
      level2Code: null,
    });
  }

  const defaultDeduct: TenantCheckoutSettlementLine[] = [];

  const penalty = input.penaltyAmount ?? '0.00';
  if (toDecimal(penalty).gt(0)) {
    defaultDeduct.push({
      key: 'penalty',
      feeName: '违约金',
      side: 'DEDUCT',
      amount: toMoneyStr(penalty),
      periodLabel: null,
      comment: '违约金',
      manuallyEdited: false,
      level1Code: '121',
      level2Code: 'late_fee',
    });
  }

  if (toDecimal(input.unpaidDebt).gt(0)) {
    defaultDeduct.push({
      key: 'unpaid_debt',
      feeName: '欠款',
      side: 'DEDUCT',
      amount: toMoneyStr(input.unpaidDebt),
      periodLabel: null,
      comment: '退房前未结清账单',
      manuallyEdited: false,
      level1Code: null,
      level2Code: null,
    });
  }

  const energy = input.energyDeductTotal ?? '0.00';
  if (toDecimal(energy).gt(0)) {
    defaultDeduct.push({
      key: 'energy',
      feeName: '能源费',
      side: 'DEDUCT',
      amount: toMoneyStr(energy),
      periodLabel: null,
      comment: '应扣能源费合计',
      manuallyEdited: false,
      level1Code: null,
      level2Code: null,
    });
  }

  for (const [idx, extra] of (input.extraDeductLines ?? []).entries()) {
    defaultDeduct.push({
      key: `extra-deduct-${idx}`,
      feeName: extra.feeName,
      side: 'DEDUCT',
      amount: toMoneyStr(extra.amount),
      periodLabel: extra.periodLabel ?? null,
      comment: extra.comment ?? '',
      manuallyEdited: false,
      level1Code: null,
      level2Code: null,
    });
  }

  const refundLines = mapOverrideLines('REFUND', input.refundLinesOverride, defaultRefund);
  const deductLines = mapOverrideLines('DEDUCT', input.deductLinesOverride, defaultDeduct);

  const refundTotal = sumLineAmounts(refundLines);
  const deductTotal = sumLineAmounts(deductLines);
  const netRefundOrCollect = subMoney(refundTotal, deductTotal);
  const settlementDisplayTotal = toMoneyStr(toDecimal(netRefundOrCollect).negated());

  return {
    refundLines,
    deductLines,
    refundTotal,
    deductTotal,
    netRefundOrCollect,
    settlementDisplayTotal,
    occupiedRentAmount,
  };
}

/**
 * 租客退房结算流水备注。
 *
 * 7.3 已采：按系统给定行顺序逐条编号，不按金额正负重排；
 * 退还类（预存/押金等）记为负数，收费类记为正数。
 */
export function formatTenantCheckoutSettlementRemark(
  lines: ReadonlyArray<Pick<TenantCheckoutSettlementLine, 'feeName' | 'amount' | 'side'>>,
): string {
  return lines
    .filter((line) => toDecimal(line.amount).gt(0))
    .map((line, index) => {
      const signed = line.side === 'REFUND' ? `-${toMoneyStr(line.amount)}` : toMoneyStr(line.amount);
      return `${index + 1}.【${line.feeName}】${signed}`;
    })
    .join(';');
}

/** 注释中的金额数字替换为 REDACTED_MONEY，避免无金额权限者从注释反推 */
export function redactSettlementCommentNumbers(comment: string): string {
  return comment.replace(/[0-9０-９]+(?:[.．][0-9０-９]+)?/g, REDACTED_MONEY);
}

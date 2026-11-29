import Decimal from 'decimal.js';
import { toMoneyStr } from './money';

export interface RentStagePreview {
  payCount: number;
  startDate: string;
  endDate: string;
  dueDate: string;
  freeRentDays: number;
  stageAmount: string;
}

function formatIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addMonthsClampedUtc(date: Date, months: number): Date {
  const targetYear = date.getUTCFullYear();
  const targetMonthIndex = date.getUTCMonth() + months;
  const desiredDay = date.getUTCDate();
  const firstOfMonth = new Date(Date.UTC(targetYear, targetMonthIndex, 1));
  const lastDayOfMonth = new Date(
    Date.UTC(firstOfMonth.getUTCFullYear(), firstOfMonth.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(
      firstOfMonth.getUTCFullYear(),
      firstOfMonth.getUTCMonth(),
      Math.min(desiredDay, lastDayOfMonth),
    ),
  );
}

function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

/**
 * 旧英文缴费方式码 → 月数（monthly=1、quarterly=3、half_yearly/semi_annual=6、yearly/annual=12，其余默认 1）。
 * 单一口径：旧 bill 引擎与 app 侧全房通账期换算都复用这里，避免各自手写映射。
 */
export function paymentMethodCodeToMonths(code: string): number {
  if (code === 'quarterly') return 3;
  if (code === 'half_yearly' || code === 'semi_annual') return 6;
  if (code === 'yearly' || code === 'annual') return 12;
  return 1;
}

/**
 * Generates installment payment stages for contracts when custom rentStages are not provided.
 */
export function generateContractRentStages(input: {
  contractStart: string;
  contractEnd: string;
  rentPrice: string;
  paymentMethodCode: string;
  freeRentDays?: number;
  annualEscalationPct?: number;
}): RentStagePreview[] {
  const start = new Date(`${input.contractStart}T00:00:00Z`);
  const end = new Date(`${input.contractEnd}T00:00:00Z`);
  if (end < start) {
    throw new Error('contractEnd must be >= contractStart');
  }

  const periodMonths = paymentMethodCodeToMonths(input.paymentMethodCode);

  const monthlyRent = new Decimal(input.rentPrice);
  const annualRate = input.annualEscalationPct ? new Decimal(input.annualEscalationPct).div(100) : new Decimal(0);
  const stages: RentStagePreview[] = [];
  let cursor = start;
  let periodIndex = 0;
  let payCount = 1;
  let elapsedMonths = 0;
  let remainingFreeDays = input.freeRentDays ?? 0;

  while (cursor <= end && payCount <= 120) {
    const nextCursor = addMonthsClampedUtc(start, (periodIndex + 1) * periodMonths);
    const stageEnd = addDaysUtc(nextCursor, -1);
    const actualEnd = stageEnd > end ? end : stageEnd;

    const totalStageDays = Math.max(1, Math.round((actualEnd.getTime() - cursor.getTime()) / 86_400_000) + 1);
    const stageFree = Math.min(remainingFreeDays, totalStageDays);
    remainingFreeDays -= stageFree;

    const yearIndex = Math.floor(elapsedMonths / 12);
    const escalationFactor = annualRate.gt(0) && yearIndex > 0 ? new Decimal(1).plus(annualRate).pow(yearIndex) : new Decimal(1);
    const monthsEquivalent =
      actualEnd.getTime() === stageEnd.getTime()
        ? new Decimal(periodMonths)
        : new Decimal(totalStageDays).div(30);
    const grossAmount = new Decimal(
      monthlyRent.mul(escalationFactor).mul(monthsEquivalent).toFixed(2, Decimal.ROUND_HALF_UP),
    );
    const discountRatio = stageFree > 0 ? new Decimal(totalStageDays - stageFree).div(totalStageDays) : new Decimal(1);
    const stageAmount = toMoneyStr(grossAmount.mul(discountRatio));

    stages.push({
      payCount,
      startDate: formatIsoDate(cursor),
      endDate: formatIsoDate(actualEnd),
      dueDate: formatIsoDate(cursor),
      freeRentDays: stageFree,
      stageAmount,
    });

    cursor = nextCursor;
    periodIndex += 1;
    elapsedMonths += periodMonths;
    payCount += 1;
  }

  return stages;
}

export interface CheckoutAdjustmentItem {
  label: string;
  direction: 'DEDUCT' | 'REFUND';
  amount: string;
}

export interface CheckoutPreviewResult {
  depositHeld: string;
  proratedRentAmount: string;
  unpaidBillsTotal: string;
  extraDeductTotal: string;
  extraRefundTotal: string;
  /** Positive means refund to tenant/payee; negative means tenant still owes company */
  netRefundOrCollect: string;
}

export function calculateCheckoutPreview(input: {
  depositMoney: string;
  monthlyRent: string;
  contractStart: string;
  actualCheckoutDate: string;
  unpaidBillDebtSum: string;
  extraAdjustments?: CheckoutAdjustmentItem[];
}): CheckoutPreviewResult {
  const start = new Date(`${input.contractStart}T00:00:00Z`);
  const checkout = new Date(`${input.actualCheckoutDate}T00:00:00Z`);
  if (checkout < start) {
    throw new Error('actualCheckoutDate cannot precede contractStart');
  }

  // Monthly billing cycle day-fraction since start of current 30-day cycle
  const elapsedDays = Math.max(0, Math.round((checkout.getTime() - start.getTime()) / 86_400_000) % 30);
  const proratedRent = new Decimal(input.monthlyRent).mul(elapsedDays).div(30);
  const depositHeld = new Decimal(input.depositMoney);
  const unpaid = new Decimal(input.unpaidBillDebtSum);

  let extraDeduct = new Decimal(0);
  let extraRefund = new Decimal(0);
  for (const adj of input.extraAdjustments || []) {
    const val = new Decimal(adj.amount);
    if (adj.direction === 'DEDUCT') extraDeduct = extraDeduct.plus(val);
    else extraRefund = extraRefund.plus(val);
  }

  const netRefundOrCollect = depositHeld.minus(unpaid).minus(proratedRent).minus(extraDeduct).plus(extraRefund);

  return {
    depositHeld: toMoneyStr(depositHeld),
    proratedRentAmount: toMoneyStr(proratedRent),
    unpaidBillsTotal: toMoneyStr(unpaid),
    extraDeductTotal: toMoneyStr(extraDeduct),
    extraRefundTotal: toMoneyStr(extraRefund),
    netRefundOrCollect: toMoneyStr(netRefundOrCollect),
  };
}

/**
 * Checks if a local clock hour (0..23) falls inside a utility power-off protection window
 * (handles both daytime windows e.g. 9..17 and overnight windows e.g. 18..9).
 */
export function isInPowerProtectionWindow(hour: number, startHour: number, endHour: number): boolean {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (startHour === endHour) return false;
  if (startHour < endHour) return h >= startHour && h < endHour;
  return h >= startHour || h < endHour;
}

export type FlowAuditStageName = 'AUDIT' | 'REVIEW' | 'CASHIER' | 'FINAL_AUDIT';
export type FlowStageStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SKIPPED';

export interface FlowAuditSnapshot {
  auditStatus: FlowStageStatus;
  reviewStatus: FlowStageStatus;
  cashierStatus: FlowStageStatus;
  finalAuditStatus: FlowStageStatus;
}

/** After QFT-visible 出纳通过，隐藏终审并标记为 SKIPPED，保持三级审批链的产品表面。 */
export function applyQftCashierAutoFinalSkip(state: FlowAuditSnapshot): FlowAuditSnapshot {
  if (state.cashierStatus === 'APPROVED' && state.finalAuditStatus === 'PENDING') {
    return { ...state, finalAuditStatus: 'SKIPPED' };
  }
  return state;
}

export interface QftBillBalanceRow {
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  receivableAmount: string;
  realAmount: string;
  debtAmount: string;
  serviceFeeAmount?: string;
  offsetAmount?: string;
  couponMoney?: string;
  earnestMoney?: string;
  companyOwed?: string;
  thirdPartyOwed?: string;
}

export interface QftFinanceBalanceSummary {
  income: {
    pendingRecv: string;
    receivable: string;
    offset: string;
    serviceFee: string;
    received: string;
    /** 代金券（符号待核：采集期真实数据为 0）。 */
    coupon: string;
    /** 定金抵扣（符号待核：采集期真实数据为 0）。 */
    earnest: string;
    /** 公司欠他人（往来项）。 */
    companyOwed: string;
    /** 汇总实收 = 实收 - 技术服务费结算 + 公司欠他人。 */
    summaryReceived: string;
  };
  expense: {
    pendingPay: string;
    payable: string;
    offset: string;
    serviceFee: string;
    paid: string;
    /** 他人欠公司（往来项）。 */
    companyOwed: string;
    /** 汇总实付 = 实付 + 技术服务费结算 + 他人欠公司。 */
    summaryPaid: string;
  };
}

export function computeQftFinanceBalanceSummary(rows: QftBillBalanceRow[]): QftFinanceBalanceSummary {
  const zero = new Decimal(0);
  const income = { pending: zero, recv: zero, offset: zero, fee: zero, real: zero, coupon: zero, earnest: zero, companyOwed: zero };
  const expense = { pending: zero, recv: zero, offset: zero, fee: zero, real: zero, thirdPartyOwed: zero };

  for (const row of rows) {
    if (row.tradeDirection === 'RECEIVABLE') {
      income.recv = income.recv.plus(row.receivableAmount || 0);
      income.real = income.real.plus(row.realAmount || 0);
      income.pending = income.pending.plus(row.debtAmount || 0);
      income.fee = income.fee.plus(row.serviceFeeAmount || 0);
      income.offset = income.offset.plus(row.offsetAmount || 0);
      income.coupon = income.coupon.plus(row.couponMoney || 0);
      income.earnest = income.earnest.plus(row.earnestMoney || 0);
      income.companyOwed = income.companyOwed.plus(row.companyOwed || 0);
    } else {
      expense.recv = expense.recv.plus(row.receivableAmount || 0);
      expense.real = expense.real.plus(row.realAmount || 0);
      expense.pending = expense.pending.plus(row.debtAmount || 0);
      expense.fee = expense.fee.plus(row.serviceFeeAmount || 0);
      expense.offset = expense.offset.plus(row.offsetAmount || 0);
      expense.thirdPartyOwed = expense.thirdPartyOwed.plus(row.thirdPartyOwed || 0);
    }
  }

  return {
    income: {
      pendingRecv: toMoneyStr(income.pending),
      receivable: toMoneyStr(income.recv),
      offset: toMoneyStr(income.offset),
      serviceFee: toMoneyStr(income.fee),
      received: toMoneyStr(income.real),
      coupon: toMoneyStr(income.coupon),
      earnest: toMoneyStr(income.earnest),
      companyOwed: toMoneyStr(income.companyOwed),
      summaryReceived: toMoneyStr(
        income.recv
          .minus(income.coupon)
          .minus(income.earnest)
          .minus(income.fee)
          .plus(income.companyOwed),
      ),
    },
    expense: {
      pendingPay: toMoneyStr(expense.pending),
      payable: toMoneyStr(expense.recv),
      offset: toMoneyStr(expense.offset),
      serviceFee: toMoneyStr(expense.fee),
      paid: toMoneyStr(expense.real),
      companyOwed: toMoneyStr(expense.thirdPartyOwed),
      summaryPaid: toMoneyStr(expense.recv.plus(expense.fee).plus(expense.thirdPartyOwed)),
    },
  };
}

export function evaluateFlowAuditTransition(
  current: FlowAuditSnapshot,
  stage: FlowAuditStageName,
  decision: 'APPROVED' | 'REJECTED',
): FlowAuditSnapshot {
  const next = { ...current };
  const isOk = (s: FlowStageStatus) => s === 'APPROVED' || s === 'SKIPPED';

  if (stage === 'AUDIT') {
    if (current.auditStatus !== 'PENDING') throw new Error('AUDIT stage is already finalized');
    next.auditStatus = decision;
  } else if (stage === 'REVIEW') {
    if (!isOk(current.auditStatus)) throw new Error('AUDIT must pass before REVIEW');
    if (current.reviewStatus !== 'PENDING') throw new Error('REVIEW stage is already finalized');
    next.reviewStatus = decision;
  } else if (stage === 'CASHIER') {
    if (!isOk(current.reviewStatus)) throw new Error('REVIEW must pass before CASHIER');
    if (current.cashierStatus !== 'PENDING') throw new Error('CASHIER stage is already finalized');
    next.cashierStatus = decision;
  } else if (stage === 'FINAL_AUDIT') {
    if (!isOk(current.cashierStatus)) throw new Error('CASHIER must pass before FINAL_AUDIT');
    if (current.finalAuditStatus !== 'PENDING') throw new Error('FINAL_AUDIT stage is already finalized');
    next.finalAuditStatus = decision;
  }

  return next;
}

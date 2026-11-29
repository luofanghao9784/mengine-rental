/** 全房通房间侧「添加」类表单共用的选项、日期快捷与金额计算。 */

export type DepositPaymentMode = 'ONLINE' | 'OFFLINE';
export type DepositLeaseTermCode = 'ONE_YEAR' | 'HALF_YEAR' | 'THREE_MONTHS' | 'ONE_MONTH';
export type DepositPaymentMethodCode = 'quarterly' | 'monthly' | 'semiannual' | 'annual';

export const FOLLOW_MATTER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'LANDLORD_RENEW', label: '房东续租' },
  { value: 'TENANT_RENEW', label: '租客续租' },
  { value: 'LANDLORD_CHECKOUT', label: '房东退房' },
  { value: 'TENANT_CHECKOUT', label: '租客退房' },
  { value: 'REPAIR_NEGOTIATION', label: '维修协商' },
  { value: 'BUTLER_PATROL', label: '管家巡房' },
];

export const DEPOSIT_PAYMENT_MODE_OPTIONS: Array<{ value: DepositPaymentMode; label: string }> = [
  { value: 'ONLINE', label: '线上收款' },
  { value: 'OFFLINE', label: '线下收款' },
];

export const DEPOSIT_LEASE_TERM_OPTIONS: Array<{ value: DepositLeaseTermCode; label: string; months: number }> = [
  { value: 'ONE_YEAR', label: '一年', months: 12 },
  { value: 'HALF_YEAR', label: '半年', months: 6 },
  { value: 'THREE_MONTHS', label: '三个月', months: 3 },
  { value: 'ONE_MONTH', label: '一月', months: 1 },
];

export const DEPOSIT_PAYMENT_METHOD_OPTIONS: Array<{ value: DepositPaymentMethodCode; label: string }> = [
  { value: 'quarterly', label: '季付' },
  { value: 'monthly', label: '月付' },
  { value: 'semiannual', label: '半年付' },
  { value: 'annual', label: '年付' },
];

export type DepositDateQuickKey = 'TOMORROW' | 'DAY_AFTER' | 'THREE_DAYS' | 'NEXT_MONDAY';

export const DEPOSIT_DATE_QUICK_OPTIONS: Array<{ key: DepositDateQuickKey; label: string }> = [
  { key: 'TOMORROW', label: '明天' },
  { key: 'DAY_AFTER', label: '后天' },
  { key: 'THREE_DAYS', label: '大后天' },
  { key: 'NEXT_MONDAY', label: '下周一' },
];

export const QUICK_ACCOUNTING_TRADE_METHOD_OPTIONS = [
  { value: 'bank_transfer', label: '银行渠道收付' },
  { value: 'cash', label: '现金' },
  { value: 'wechat_pay', label: '微信' },
  { value: 'alipay', label: '支付宝' },
  { value: 'online_payment', label: '线上付款' },
  { value: 'other', label: '其他' },
  { value: 'qr_code', label: '二维码' },
  { value: 'file_payout', label: '文件代付' },
];

export const QUICK_ACCOUNTING_BUSINESS_TYPE_OPTIONS = [
  { value: 'WHOLE', label: '整租' },
  { value: 'JOINT', label: '合租' },
  { value: 'CENTRALIZED', label: '集中' },
  { value: 'OTHER', label: '其他' },
];

export const QUICK_ACCOUNTING_COUNTERPARTY_TYPE_OPTIONS = [
  { value: 'TENANT', label: '租客' },
  { value: 'LANDLORD', label: '房东' },
  { value: 'STAFF', label: '员工' },
  { value: 'STORE', label: '店面' },
  { value: 'OTHER', label: '其他' },
];

export function toDateInput(value: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

export function formatDateTimeText(value: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

export function addDays(value: Date, days: number): Date {
  const next = new Date(value);
  next.setDate(next.getDate() + days);
  return next;
}

/** 下周一：今天就是周一时取 7 天后，避免快捷项落到今天。 */
export function nextMonday(value: Date): Date {
  const day = value.getDay();
  const diff = day === 1 ? 7 : (8 - day) % 7 || 7;
  return addDays(value, diff);
}

export function addMonths(value: Date, months: number): Date {
  const next = new Date(value);
  const day = next.getDate();
  next.setDate(1);
  next.setMonth(next.getMonth() + months);
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  next.setDate(Math.min(day, lastDay));
  return next;
}

export function resolveDepositDateQuick(key: DepositDateQuickKey, base = new Date()): Date {
  switch (key) {
    case 'TOMORROW':
      return addDays(base, 1);
    case 'DAY_AFTER':
      return addDays(base, 2);
    case 'THREE_DAYS':
      return addDays(base, 3);
    case 'NEXT_MONDAY':
      return nextMonday(base);
    default:
      return base;
  }
}

export function resolveContractEnd(startDate: string, term: DepositLeaseTermCode): string {
  const months = DEPOSIT_LEASE_TERM_OPTIONS.find((option) => option.value === term)?.months ?? 12;
  const start = new Date(`${startDate}T00:00:00`);
  if (Number.isNaN(start.getTime())) return '';
  return toDateInput(addDays(addMonths(start, months), -1));
}

/** 押一 / 押二 = 约定房租 × 1 / 2，保留两位小数。 */
export function resolveAgreedDeposit(rent: string, months: 1 | 2): string {
  const value = Number(rent);
  if (!Number.isFinite(value) || value <= 0) return '';
  return (value * months).toFixed(2);
}

export interface QuickAccountingRowDraft {
  key: string;
  direction: 'RECEIVABLE' | 'PAYABLE';
  feeSubjectId: string;
  reason: string;
  receivableAmount: string;
  realAmount: string;
}

function moneyNumber(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function quickAccountingTotals(rows: QuickAccountingRowDraft[], settled: boolean) {
  let totalReceivable = 0;
  let totalReal = 0;
  for (const row of rows) {
    const receivable = moneyNumber(row.receivableAmount);
    const real = Math.min(moneyNumber(row.realAmount), receivable);
    totalReceivable += receivable;
    if (settled) totalReal += real;
  }
  const remaining = settled ? Math.max(totalReceivable - totalReal, 0) : totalReceivable;
  return {
    totalReceivable: totalReceivable.toFixed(2),
    totalReal: totalReal.toFixed(2),
    remaining: remaining.toFixed(2),
  };
}

export function normalizeQuickAccountingMoney(value: string): string {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return '0.00';
  return parsed.toFixed(2);
}
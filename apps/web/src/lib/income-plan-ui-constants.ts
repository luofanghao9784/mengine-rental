/** 与 domain-rules income-plan-kinds 对齐；前端不引用 @mengine/domain-rules 入口，避免 node:crypto 打进客户端包。 */

export const RECEIVABLE_PLAN_KIND_CODES = [
  '房租或押金类收入',
  '欠款类收入',
  '能源费用类收入',
  '装修类退款收入',
  '股东类收入',
  '维修收费类收入',
  '公司卖日常用品给客户',
  '未知收入',
  '其他类收入',
  '分公司款项来往',
  '房东退房类收入',
  '普租收入',
] as const;

export const PAYABLE_PLAN_KIND_CODES = [
  '房租或押金类支出',
  '欠款类支出',
  '能源费用类支出',
  '装修类支出',
  '维修类支出',
  '薪酬奖金类支出',
  '物品增配',
  '采购类支出',
  '其他类支出',
  '分公司款项往来',
  '股东类支出',
  '房东退房类支出',
  '代付支出服务费',
  '普租支出',
] as const;

export const PLAN_RELATED_PARTY_TYPES = ['股东', '供应商', '装修公司', '物业', '其他'] as const;

export const PLAN_INTERVAL_MONTH_OPTIONS = [
  { label: '1个月', months: 1 },
  { label: '2个月', months: 2 },
  { label: '3个月', months: 3 },
  { label: '4个月', months: 4 },
  { label: '6个月', months: 6 },
  { label: '1年', months: 12 },
  { label: '2年', months: 24 },
] as const;

export const PLAN_RECEIVABLE_REMARK_MAX = 500;
export const PLAN_PAYABLE_REMARK_MAX = 200;

/** 弹窗只读预览；服务端仍以 API / domain-rules 为准。 */
export function evenPerPeriodAmountPreview(totalAmount: string, periodCount: number): string {
  const trimmed = totalAmount.trim();
  if (!trimmed || periodCount < 1) return '0.00';
  const t = Number(trimmed);
  if (!Number.isFinite(t)) return '0.00';
  return (Math.round((t / periodCount) * 100) / 100).toFixed(2);
}
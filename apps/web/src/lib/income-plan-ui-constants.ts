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

/** 款项原因随种类整体替换；其他类支出无子项，采集原文即为空。 */
export const RECEIVABLE_PLAN_REASON_LINKS: Readonly<Record<string, readonly string[]>> = {
  房租或押金类收入: [
    '房租费（中途房租费）',
    '租客交房租',
    '首次签约房租',
    '租客交欠款',
    '租客交押金',
    '租客交定金',
    '金融机构支付的房租',
    '换房服务费',
    '转租服务费',
    '续签合同首次交房租',
    '房东交欠款',
    '日租房租金',
    '在线收入服务费',
    '逾期费',
    '免租金',
    '分期到款',
    '租客违约盈利',
    '企业租赁收入',
    '拆分服务费',
  ],
  欠款类收入: ['租客交欠款', '房东交欠款'],
  能源费用类收入: [
    '能源预存费',
    '收视费',
    '智能电表充值',
    '水电气费',
    '智能水表充值',
    '宽带费',
    '物管费',
    '水费',
    '电费',
    '气费',
    '服务费',
    '热水费',
  ],
  装修类退款收入: ['退还装修保证金'],
  股东类收入: ['股东入账', '股东归还借款'],
  维修收费类收入: ['换锁芯', '收房东维修费', '收租客维修费'],
  公司卖日常用品给客户: ['处理旧家具电器'],
  未知收入: ['账上多无名账款'],
  其他类收入: ['向分公司借款', '分公司还款', '中介费', '员工还款'],
  分公司款项来往: ['分公司还款', '向分公司借款'],
  房东退房类收入: ['房东正常退房退押金及房租', '房东非正常退房退押金及房租'],
  普租收入: ['普租租客佣金', '普租业主佣金', '普租定金'],
};

export const PAYABLE_PLAN_REASON_LINKS: Readonly<Record<string, readonly string[]>> = {
  房租或押金类支出: [
    '托管定金',
    '交给房东租金',
    '退租客押金或房租',
    '交给房东押金',
    '房租费（中途房东收款）',
    '续约房屋租金',
    '首次签约交房租',
    '还房东欠款',
    '退租客定金',
    '分期金融机构扣利息',
    '退款给金融机构',
    '抵扣定金',
    '抵扣代金券',
    '在线支付服务费',
    '还租客欠款',
    '退租客房租',
    '退租客押金',
  ],
  欠款类支出: ['还房东欠款', '还租客欠款'],
  能源费用类支出: [
    '托管房间的水费',
    '托管房间的气费',
    '托管房间的电费',
    '宽带费',
    '托管房间的物管费',
    '收视费',
    '热水费',
  ],
  装修类支出: [
    '装修保证金',
    '各种材料费',
    '出渣费',
    '人工工资',
    '其他杂费',
    '搬运费',
    '还款给供应商',
    '装修款',
    '隔墙费',
    '刷墙费',
    '窗帘费',
  ],
  维修类支出: [
    '应租客承担的维修费',
    '应业主承担的维修费',
    '公司和房东共同承担的维修费',
    '公司和租客共同承担的维修费',
    '保洁费',
    '应该公司承担的维修费',
  ],
  薪酬奖金类支出: ['员工借支', '各种奖金', '各种提成', '本公司员工工资', '支付给中介或物管中介费'],
  物品增配: ['公司承担配置费用', '业主承担配置费用'],
  采购类支出: ['办公用品采购', '维修用品采购', '家具电器采购'],
  其他类支出: [],
  分公司款项往来: ['还款给分公司', '借款给分公司'],
  股东类支出: ['股东分红', '股东借款'],
  房东退房类支出: ['房东正常退房补给房东房租', '房东非正常退房补给房东房租'],
  代付支出服务费: ['代付支出服务费'],
  普租支出: ['普租抵扣定金'],
};

export function planReasonOptions(
  direction: 'RECEIVABLE' | 'PAYABLE',
  kindCode: string,
): readonly string[] {
  const links = direction === 'RECEIVABLE' ? RECEIVABLE_PLAN_REASON_LINKS : PAYABLE_PLAN_REASON_LINKS;
  return links[kindCode] ?? [];
}

export const PLAN_RELATED_PARTY_TYPES = ['股东', '供应商', '装修公司', '物业', '其他'] as const;

export const PLAN_INTERVAL_MONTH_OPTIONS = [
  { label: '请选择', months: 0 },
  { label: '1个月', months: 1 },
  { label: '2个月', months: 2 },
  { label: '3个月', months: 3 },
  { label: '4个月', months: 4 },
  { label: '6个月', months: 6 },
  { label: '1年', months: 12 },
  { label: '2年', months: 24 },
] as const;

export const PLAN_RECEIVABLE_REMARK_MAX = 200;
export const PLAN_PAYABLE_REMARK_MAX = 200;
export const PLAN_REMARK_PLACEHOLDER = '限制200字以内';

/**
 * 弹窗只读预览。用 BigInt 按「分」做十进制除法并四舍五入，
 * 不经过 Number 浮点，避免 0.1 + 0.2 一类误差。
 */
export function evenPerPeriodAmountPreview(totalAmount: string, periodCount: number): string {
  const trimmed = totalAmount.trim().replace(/,/g, '');
  if (!trimmed || !Number.isInteger(periodCount) || periodCount < 1) return '0.00';
  const matched = /^(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!matched) return '0.00';
  const fraction = matched[2] ?? '';
  const numerator = BigInt(matched[1] + fraction) * 100n;
  const denominator = BigInt(periodCount) * 10n ** BigInt(fraction.length);
  let cents = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n >= denominator) cents += 1n;
  const integerPart = cents / 100n;
  const centPart = (cents % 100n).toString().padStart(2, '0');
  return `${integerPart}.${centPart}`;
}

/** 报表底栏金额展示：0.00 → 0，100.50 → 100.50，100.00 → 100；掩码原样保留。 */
export function formatPlanReportAmount(amount: string | null | undefined): string {
  if (amount === null || amount === undefined) return '0';
  const trimmed = amount.trim();
  if (trimmed === '' || trimmed === '***') return trimmed === '' ? '0' : trimmed;
  const matched = /^(-?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!matched) return trimmed;
  const fraction = (matched[3] ?? '').replace(/0+$/, '');
  return fraction === '' ? `${matched[1]}${matched[2]}` : `${matched[1]}${matched[2]}.${fraction}`;
}

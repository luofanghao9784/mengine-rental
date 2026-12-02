import {
  RESERVE_CUSTOMER_BUY_DEMAND_LAYOUT_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_PRICE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS,
  RESERVE_CUSTOMER_BUY_STATE_OPTIONS,
  RESERVE_CUSTOMER_DECORATION_DEMAND_OPTIONS,
  RESERVE_CUSTOMER_FOLLOW_UP_DAYS,
  RESERVE_CUSTOMER_RENT_DECORATION_DEMAND_OPTIONS,
  RESERVE_CUSTOMER_RENT_PRICE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_RENT_STATE_OPTIONS,
} from '@mengine/contracts';

/** 储备客源列表列（batch-E 9.2 求租 tab，顺序即原文列序）。 */
export interface ReserveCustomerColumnDef {
  key: string;
  label: string;
}

export const RESERVE_CUSTOMER_RENT_COLUMNS: ReserveCustomerColumnDef[] = [
  { key: 'storeName', label: '店面' },
  { key: 'clientSurname', label: '客户姓氏' },
  { key: 'seekRentAddress', label: '求租位置' },
  { key: 'rentScope', label: '求租类型' },
  { key: 'layoutRooms', label: '需求户型' },
  { key: 'areaRange', label: '面积区间（㎡）' },
  { key: 'moneyRange', label: '价格区间（元）' },
  { key: 'sourceChannelCode', label: '客户来源' },
  { key: 'purposeCode', label: '用途' },
  { key: 'salesman', label: '业务员' },
  { key: 'urgencyLevel', label: '着急程度' },
  { key: 'followUp', label: '跟进' },
  { key: 'clientState', label: '客户状态' },
  { key: 'dataSource', label: '数据来源' },
  { key: 'createdBy', label: '录入人员' },
  { key: 'createdAt', label: '登记时间' },
  { key: 'actions', label: '其他操作' },
];

/** batch-E 9.2 求购 tab 列名：无「求租类型」与「数据来源」，增加「求购房型」「付款方式」。 */
export const RESERVE_CUSTOMER_BUY_COLUMNS: ReserveCustomerColumnDef[] = [
  { key: 'storeName', label: '店面' },
  { key: 'clientSurname', label: '客户姓氏' },
  { key: 'seekRentAddress', label: '求购位置' },
  { key: 'layoutRooms', label: '需求户型' },
  { key: 'buyHouseType', label: '求购房型' },
  { key: 'areaRange', label: '面积区间（㎡）' },
  { key: 'moneyRange', label: '价格区间（万元）' },
  { key: 'sourceChannelCode', label: '客户来源' },
  { key: 'purposeCode', label: '用途' },
  { key: 'salesman', label: '业务员' },
  { key: 'urgencyLevel', label: '着急程度' },
  { key: 'paymentMethod', label: '付款方式' },
  { key: 'followUp', label: '跟进' },
  { key: 'clientState', label: '客户状态' },
  { key: 'createdBy', label: '录入人员' },
  { key: 'createdAt', label: '登记时间' },
  { key: 'actions', label: '其他操作' },
];

/** 兼容旧引用：默认求租列。 */
export const RESERVE_CUSTOMER_COLUMNS = RESERVE_CUSTOMER_RENT_COLUMNS;
export const RESERVE_CUSTOMER_MINE_COLUMNS: ReserveCustomerColumnDef[] = RESERVE_CUSTOMER_RENT_COLUMNS.map((c) =>
  c.key === 'moneyRange' ? { ...c, label: '价格区间' } : c,
);
export const RESERVE_CUSTOMER_COLUMN_LABELS = RESERVE_CUSTOMER_RENT_COLUMNS.map((c) => c.label);
export const RESERVE_CUSTOMER_MINE_COLUMN_LABELS = RESERVE_CUSTOMER_MINE_COLUMNS.map((c) => c.label);
export const RESERVE_CUSTOMER_BUY_COLUMN_LABELS = RESERVE_CUSTOMER_BUY_COLUMNS.map((c) => c.label);

export function reserveCustomerColumnsFor(scopeTab: ReserveCustomerScopeTab): ReserveCustomerColumnDef[] {
  if (scopeTab === 'BUY') return RESERVE_CUSTOMER_BUY_COLUMNS;
  if (scopeTab === 'MINE') return RESERVE_CUSTOMER_MINE_COLUMNS;
  return RESERVE_CUSTOMER_RENT_COLUMNS;
}

export const RESERVE_CUSTOMER_EMPTY_TEXT = '列表中无数据存在！';

export const RESERVE_CUSTOMER_SCOPE_TABS = [
  { key: 'RENT', label: '求租' },
  { key: 'BUY', label: '求购' },
  { key: 'MINE', label: '我的客源' },
] as const;

export type ReserveCustomerScopeTab = (typeof RESERVE_CUSTOMER_SCOPE_TABS)[number]['key'];

export const RESERVE_CUSTOMER_PREF_PENDING = '储备客源偏好设置内容待采集';
export const RESERVE_CUSTOMER_LIST_CUSTOMIZE_PENDING = '列表自定义内容待采集';
export const RESERVE_CUSTOMER_USER_GUIDE_PENDING = '使用说明内容待采集';
export const RESERVE_CUSTOMER_RENT_LAYOUT_FILTER_PENDING = '求租需求户型筛选项待采集';
export const RESERVE_CUSTOMER_FOLLOW_STYLE_PENDING = '跟进列样式待采集，先显示次数与最近跟进时间';
export const RESERVE_CUSTOMER_DATA_SOURCE_PENDING =
  '数据来源仅列表列名，筛选与录入表单均无该下拉，取值待采集';

export const RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS = [
  { value: 'WHOLE', label: '整租' },
  { value: 'JOINT', label: '合租' },
  { value: 'ANY', label: '不限' },
] as const;

export type ReserveCustomerRentScopeOptionValue =
  (typeof RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS)[number]['value'] | 'CENTRALIZED';

export const RESERVE_CUSTOMER_LEGACY_CENTRALIZED_RENT_SCOPE_OPTION = {
  value: 'CENTRALIZED' as const,
  label: '集中（旧口径）',
};

/**
 * 求租类型选项（纯函数，B9/N15/N20）。
 * 集中（旧口径）仅当编辑且打开弹窗时 baseline 为 CENTRALIZED 时出现，与当前表单值无关。
 */
export function buildReserveCustomerRentScopeOptions(
  mode: 'create' | 'edit',
  editBaselineRentScope?: ReserveCustomerRentScopeOptionValue,
): Array<{ value: ReserveCustomerRentScopeOptionValue; label: string }> {
  if (mode === 'create') {
    return [...RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS];
  }
  return [
    ...RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS,
    ...(editBaselineRentScope === 'CENTRALIZED' ? [RESERVE_CUSTOMER_LEGACY_CENTRALIZED_RENT_SCOPE_OPTION] : []),
  ];
}

/** 称谓展示文案（batch-E 9.2）：存储值仍用「先生」等原文，不带括号说明。 */
export const RESERVE_CUSTOMER_SALUTATION_LABELS: Record<string, string> = {
  先生: '先生【年轻男性】',
  小姐: '小姐【年轻女性】',
  大哥: '大哥【30-50岁】',
  女士: '女士【30-50岁】',
  叔叔: '叔叔【50-70岁】',
  阿姨: '阿姨【50-70岁】',
  爷爷: '爷爷【70岁以上】',
  奶奶: '奶奶【70岁以上】',
};

export const RESERVE_CUSTOMER_CONTACT_TYPE_OPTIONS = [
  { value: 'PHONE', label: '电话号码' },
  { value: 'WECHAT', label: '微信号' },
  { value: 'QQ', label: 'QQ号' },
] as const;

/** 更多筛选里的联系方式类型（原文：联系方式、电话号码、微信号、QQ号）。 */
export const RESERVE_CUSTOMER_CONTACT_FILTER_OPTIONS = [
  { value: '', label: '联系方式' },
  { value: 'PHONE', label: '电话号码' },
  { value: 'WECHAT', label: '微信号' },
  { value: 'QQ', label: 'QQ号' },
] as const;

/** 着急程度以「着急 / 一般 / 不着急」为准（spec 里的「急色」系 OCR 误差）。 */
export const RESERVE_CUSTOMER_URGENCY_OPTIONS = [
  { value: 'HIGH', label: '着急' },
  { value: 'MEDIUM', label: '一般' },
  { value: 'LOW', label: '不着急' },
] as const;

/** 求租客户状态（batch-E 9.2 原文），全部由 tab 单独补。 */
export { RESERVE_CUSTOMER_RENT_STATE_OPTIONS };
export const RESERVE_CUSTOMER_STATE_OPTIONS = RESERVE_CUSTOMER_RENT_STATE_OPTIONS;
export const RESERVE_CUSTOMER_BUY_STATE_FILTER_OPTIONS = RESERVE_CUSTOMER_BUY_STATE_OPTIONS;

export function reserveCustomerStateOptionsFor(
  scopeTab: ReserveCustomerScopeTab,
): ReadonlyArray<{ value: string; label: string }> {
  if (scopeTab === 'BUY') return RESERVE_CUSTOMER_BUY_STATE_OPTIONS;
  if (scopeTab === 'MINE') return RESERVE_CUSTOMER_MINE_STATE_OPTIONS;
  return RESERVE_CUSTOMER_RENT_STATE_OPTIONS;
}

/** 「我的客源」混合页：求租 / 求购状态合并去重，保证「已购」等求购状态可选。 */
export const RESERVE_CUSTOMER_MINE_STATE_OPTIONS = [
  ...RESERVE_CUSTOMER_RENT_STATE_OPTIONS,
  ...RESERVE_CUSTOMER_BUY_STATE_OPTIONS.filter(
    (buy) => !RESERVE_CUSTOMER_RENT_STATE_OPTIONS.some((rent) => rent.value === buy.value),
  ),
] as const;

/** 求租更多筛选：装修需求（请选择、精装、简装、毛坯）。 */
export const RESERVE_CUSTOMER_RENT_DECORATION_FILTER_OPTIONS = RESERVE_CUSTOMER_RENT_DECORATION_DEMAND_OPTIONS;

/** 求购更多筛选：装修需求（请选择、毛坯房、简装房、改装房、精装房）。 */
export const RESERVE_CUSTOMER_BUY_DECORATION_FILTER_OPTIONS = RESERVE_CUSTOMER_DECORATION_DEMAND_OPTIONS;

/** 求租更多筛选：需求面积（不限、50以下、50-100、100-120、120-200、200-300、300以上）。 */
export const RESERVE_CUSTOMER_RENT_AREA_FILTER_OPTIONS = [
  '不限',
  '50以下',
  '50-100',
  '100-120',
  '120-200',
  '200-300',
  '300以上',
] as const;

/** 求购更多筛选：需求面积（全部、50以下、50-100、100-120、120-200、200-300、300以上）。 */
export const RESERVE_CUSTOMER_BUY_AREA_FILTER_OPTIONS = [
  '全部',
  '50以下',
  '50-100',
  '100-120',
  '120-200',
  '200-300',
  '300以上',
] as const;

export { RESERVE_CUSTOMER_BUY_PRICE_FILTER_OPTIONS, RESERVE_CUSTOMER_RENT_PRICE_FILTER_OPTIONS };

/** 「我的客源」混合页价格档位：求租用元档、求购用万元档，按行只匹配对应单位。 */
export const RESERVE_CUSTOMER_MINE_PRICE_FILTER_OPTIONS = [
  ...RESERVE_CUSTOMER_RENT_PRICE_FILTER_OPTIONS,
  ...RESERVE_CUSTOMER_BUY_PRICE_FILTER_OPTIONS,
] as const;

/** 求购更多筛选：需求户型，原文「1室1厅」重复出现，按采集保留。 */
export const RESERVE_CUSTOMER_BUY_LAYOUT_FILTER_OPTIONS = RESERVE_CUSTOMER_BUY_DEMAND_LAYOUT_FILTER_OPTIONS;

/** 跟进周期（求租 / 求购相同）。 */
export const RESERVE_CUSTOMER_FOLLOW_UP_CYCLE_OPTIONS = [
  '未跟进',
  ...RESERVE_CUSTOMER_FOLLOW_UP_DAYS.keys(),
] as const;

/** 求购购买用途筛选（请选择、自住、投资）。 */
export const RESERVE_CUSTOMER_BUY_PURPOSE_FILTER_OPTIONS = RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS;

export function reserveCustomerRentScopeLabel(scope: string | null | undefined): string {
  return RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS.find((o) => o.value === scope)?.label ?? '不限';
}

/** 价格 / 面积区间：与导出口径一致，两端 2 位小数，用「-」连接；两端都空时返回 null。 */
export function formatReserveCustomerRange(min: string | null | undefined, max: string | null | undefined): string | null {
  if (!min && !max) return null;
  return `${min ?? ''}-${max ?? ''}`;
}

/** 求购预算以万元、求租预算以元展示；列表、详情、混合导出共用，不做单位换算。 */
export function formatReserveCustomerMoneyRange(
  min: string | null | undefined,
  max: string | null | undefined,
  demandKind: string | null | undefined,
): string | null {
  const range = formatReserveCustomerRange(min, max);
  if (!range) return null;
  return `${range} ${demandKind === 'BUY' ? '万元' : '元'}`;
}

/** 「x 到 y 条记录」：空列表为 0 到 0。 */
export function formatReserveCustomerRecordRange(page: number, pageSize: number, total: number): string {
  if (total <= 0) return '显示 0 到 0 条记录';
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);
  return `显示 ${start} 到 ${end} 条记录`;
}

/** 储备客源列表列（验收表第 5 行，截图 + raw2:39）。顺序即全房通截图列序；不含「客户类型」「看房程度」。 */
export interface ReserveCustomerColumnDef {
  key: string;
  label: string;
}

export const RESERVE_CUSTOMER_COLUMNS: ReserveCustomerColumnDef[] = [
  { key: 'storeName', label: '店面' },
  { key: 'clientSurname', label: '客户姓氏' },
  { key: 'seekRentAddress', label: '求租位置' },
  { key: 'rentScope', label: '求租类型' },
  { key: 'layoutRooms', label: '需求户型' },
  { key: 'areaRange', label: '面积区间（m²）' },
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

export const RESERVE_CUSTOMER_COLUMN_LABELS = RESERVE_CUSTOMER_COLUMNS.map((c) => c.label);

export const RESERVE_CUSTOMER_EMPTY_TEXT = '列表中无数据存在！';

export const RESERVE_CUSTOMER_SCOPE_TABS = [
  { key: 'RENT', label: '求租' },
  { key: 'BUY', label: '求购' },
  { key: 'MINE', label: '我的客源' },
] as const;

export type ReserveCustomerScopeTab = (typeof RESERVE_CUSTOMER_SCOPE_TABS)[number]['key'];

export const RESERVE_CUSTOMER_BUY_CREATE_PENDING = '求购录入表单待采集';
export const RESERVE_CUSTOMER_PREF_PENDING = '偏好设置沿用保护规则表单，其余内容待采集';
export const RESERVE_CUSTOMER_LIST_CUSTOMIZE_PENDING = '列表自定义内容待采集';
export const RESERVE_CUSTOMER_USER_GUIDE_PENDING = '使用说明内容待采集';
export const RESERVE_CUSTOMER_MORE_FILTERS_PENDING = '更多筛选条件待采集';
export const RESERVE_CUSTOMER_FORM_LOWER_PENDING = '录入弹窗下半截待采集';
export const RESERVE_CUSTOMER_STATE_PENDING = '客户状态选项待采集，先沿用现有状态枚举';
export const RESERVE_CUSTOMER_FOLLOW_STYLE_PENDING = '跟进列样式待采集，先显示次数与最近跟进时间';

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
 * 求租类型下拉选项（纯函数，B9/N15/N20）。
 * 集中（旧口径）仅当编辑且打开弹窗时 baseline 为 CENTRALIZED 时出现，与当前表单值无关。
 */
export function buildReserveCustomerRentScopeOptions(
  mode: 'create' | 'edit',
  editBaselineRentScope?: ReserveCustomerRentScopeOptionValue,
  /** 当前表单求租类型；选项是否含「集中（旧口径）」只看 baseline，不看此值（N15）。 */
  _formRentScope?: ReserveCustomerRentScopeOptionValue,
): Array<{ value: ReserveCustomerRentScopeOptionValue; label: string }> {
  void _formRentScope;
  if (mode === 'create') {
    return [...RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS];
  }
  return [
    ...RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS,
    ...(editBaselineRentScope === 'CENTRALIZED' ? [RESERVE_CUSTOMER_LEGACY_CENTRALIZED_RENT_SCOPE_OPTION] : []),
  ];
}

export const RESERVE_CUSTOMER_CONTACT_TYPE_OPTIONS = [
  { value: 'PHONE', label: '电话' },
  { value: 'WECHAT', label: '微信' },
  { value: 'QQ', label: 'QQ' },
] as const;

/** 着急程度以「着急 / 一般 / 不着急」为准（spec 里的「急色」系 OCR 误差）。 */
export const RESERVE_CUSTOMER_URGENCY_OPTIONS = [
  { value: 'HIGH', label: '着急' },
  { value: 'MEDIUM', label: '一般' },
  { value: 'LOW', label: '不着急' },
] as const;

/** 客户状态筛选沿用现有 clientState 枚举，文案取自现有标签，待与全房通核对。 */
export const RESERVE_CUSTOMER_STATE_OPTIONS = [
  { value: 'FOLLOWING', label: '有效' },
  { value: 'BOOKED', label: '已定' },
  { value: 'SIGNED', label: '我租' },
  { value: 'LOST', label: '无效' },
] as const;

export function reserveCustomerRentScopeLabel(scope: string | null | undefined): string {
  return RESERVE_CUSTOMER_RENT_SCOPE_OPTIONS.find((o) => o.value === scope)?.label ?? '不限';
}

/** 价格 / 面积区间：与导出口径一致，两端 2 位小数，用「-」连接；两端都空时返回 null。 */
export function formatReserveCustomerRange(min: string | null | undefined, max: string | null | undefined): string | null {
  if (!min && !max) return null;
  return `${min ?? ''}-${max ?? ''}`;
}

/** 「x 到 y 条记录」：空列表为 0 到 0。 */
export function formatReserveCustomerRecordRange(page: number, pageSize: number, total: number): string {
  if (total <= 0) return '显示 0 到 0 条记录';
  const start = (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);
  return `显示 ${start} 到 ${end} 条记录`;
}

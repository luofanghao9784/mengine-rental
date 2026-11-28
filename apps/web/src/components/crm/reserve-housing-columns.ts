/** 储备房源列表列（规格 §4，spec:240）。顺序即全房通截图里的列序，不要重排。 */
export interface ReserveHousingColumnDef {
  key: string;
  label: string;
}

export const RESERVE_HOUSING_COLUMNS: ReserveHousingColumnDef[] = [
  { key: 'storeName', label: '店面' },
  { key: 'areaName', label: '区域' },
  { key: 'propertyAddress', label: '物业地址' },
  { key: 'businessAreaName', label: '商圈' },
  { key: 'doorNumber', label: '门牌号' },
  { key: 'layout', label: '户型' },
  { key: 'buildingArea', label: '建筑面积' },
  { key: 'renovationState', label: '装饰情况' },
  { key: 'ownerSurname', label: '业主姓氏' },
  { key: 'expectedPrice', label: '业主底价' },
  { key: 'sourceChannelCode', label: '来源渠道' },
  { key: 'salesmanMemberId', label: '业务员' },
  { key: 'createdAt', label: '录入日期' },
  { key: 'creatorMemberId', label: '录入人员' },
  { key: 'keyNote', label: '钥匙' },
  { key: 'followerMemberId', label: '跟进人' },
  { key: 'auditStatus', label: '房源状态' },
  { key: 'actions', label: '其他操作' },
];

export const RESERVE_HOUSING_COLUMN_LABELS = RESERVE_HOUSING_COLUMNS.map((c) => c.label);

/** 房源状态筛选：选项清单待与全房通核对，先沿用现有 auditStatus 文案。 */
export const RESERVE_HOUSING_STATUS_OPTIONS_PENDING = [
  { value: 'PENDING', label: '待审' },
  { value: 'APPROVED', label: '通过' },
  { value: 'REJECTED', label: '驳回' },
  { value: 'NOT_REQUIRED', label: '免审' },
] as const;

/**
 * 全房通「适合业态」原文是整租 / 合租 / 普租，与库里的 BusinessType 三值不同，
 * 因此这一列按原文作为文本值存，转换只在展示层做。
 */
export const RESERVE_HOUSING_SUITABLE_TYPES = [
  { value: 'WHOLE', label: '整租' },
  { value: 'JOINT', label: '合租' },
  { value: 'GENERAL', label: '普租' },
] as const;

export type ReserveHousingSuitableType = (typeof RESERVE_HOUSING_SUITABLE_TYPES)[number]['value'];

/** 内部约定：装修类型下拉沿用 renovationState 现有取值，完整选项待与全房通核对。 */
export const RESERVE_HOUSING_RENOVATION_OPTIONS_PENDING = [
  { value: '毛坯', label: '毛坯' },
  { value: '简装', label: '简装' },
  { value: '精装', label: '精装' },
] as const;

export const RESERVE_HOUSING_ENTRUST_TYPE_OPTIONS = [
  { value: 'EXCLUSIVE', label: '独家' },
  { value: 'NON_EXCLUSIVE', label: '非独家' },
] as const;

/** 期望付款下拉选项待与全房通核对，先按自由文本录入。 */
export const RESERVE_HOUSING_EXPECTED_PAYMENT_OPTIONS_PENDING = [] as const;

/** 详细信息（户型评价 / 方正 / 采光 / 通风 / 噪音 / 小区配套 / 公交 / 地铁）的选项待与全房通核对。 */
export const RESERVE_HOUSING_DETAIL_OPTIONS_PENDING = [] as const;

/** 委托信息下半截字段在采集里被裁切，全部待采集，不要编造。 */
export const RESERVE_HOUSING_ENTRUST_PENDING = '其余委托信息待采集';

/** 「保存并下一步」的下一步是什么待采集；内部约定为保存后清空表单继续录入下一套。 */
export const RESERVE_HOUSING_SAVE_AND_NEXT_PENDING = '保存后清空表单，继续录入下一套';

export const RESERVE_HOUSING_CHART_FORM_PENDING = '图表形态待采集，当前用表格 + 数字';

/** 「钥匙」列的含义与取值待采集；当前显示 key_note 原文。 */
export const RESERVE_HOUSING_KEY_MEANING_PENDING = '钥匙含义与取值待采集，当前显示备注原文';

export const RESERVE_HOUSING_LIST_CUSTOMIZE_PENDING = '列表自定义内容待采集';
export const RESERVE_HOUSING_USER_GUIDE_PENDING = '使用说明内容待采集';
export const RESERVE_HOUSING_MORE_FILTERS_PENDING = '更多筛选条件待采集';

/** 业主底价表头在截图里被截断，这里写「业主底价」，待复核。 */
export const RESERVE_HOUSING_PRICE_COLUMN_LABEL_PENDING = '业主底价';

export const RESERVE_HOUSING_EMPTY_TEXT = '暂无数据';

export interface ReserveHousingLayoutInput {
  layoutRooms?: number | null;
  layoutHalls?: number | null;
  layoutBaths?: number | null;
  layoutKitchens?: number | null;
}

/** 户型列：N室N厅N卫N厨；四项全空时返回 null，列表显示「—」。 */
export function formatReserveHousingLayout(input: ReserveHousingLayoutInput): string | null {
  const parts: string[] = [];
  if (input.layoutRooms != null) parts.push(`${input.layoutRooms}室`);
  if (input.layoutHalls != null) parts.push(`${input.layoutHalls}厅`);
  if (input.layoutBaths != null) parts.push(`${input.layoutBaths}卫`);
  if (input.layoutKitchens != null) parts.push(`${input.layoutKitchens}厨`);
  return parts.length > 0 ? parts.join('') : null;
}

/** 适合业态列的展示文案：库里存原文值，遇到未知值原样显示。 */
export function formatReserveHousingSuitableTypes(types: readonly string[] | null | undefined): string[] {
  if (!types || types.length === 0) return [];
  return types.map((t) => RESERVE_HOUSING_SUITABLE_TYPES.find((o) => o.value === t)?.label ?? t);
}

export function reserveHousingSuitableTypeForBusinessType(businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT'): string {
  return businessType === 'WHOLE' ? '整租' : businessType === 'JOINT' ? '合租' : '集中';
}

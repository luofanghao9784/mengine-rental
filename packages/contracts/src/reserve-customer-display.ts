import { RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS, RESERVE_CUSTOMER_PURPOSE_OPTIONS, RESERVE_CUSTOMER_SOURCE_OPTIONS } from './schemas-reserve-customer';

/** 无法与全房通中文对齐的码统一标记，列表与导出共用。 */
export const RESERVE_CUSTOMER_PENDING_COLLECT_LABEL = '待采集';

export const RESERVE_CUSTOMER_SOURCE_ALL_LABEL = '全部';

/** 旧系统英文客户来源码 → 中文（与 labels.ts 对齐并补种子常用码）。 */
export const RESERVE_CUSTOMER_LEGACY_SOURCE_LABELS: Record<string, string> = {
  mini_program: '微信小程序',
  miniapp: '微信小程序',
  walk_in: '上门咨询',
  official_account: '公众号',
  '58': '58同城',
  intermediary: '中介合作',
  friend_referral: '老客转介绍',
  online: '线上联系',
  other: '其他渠道',
};

/** 旧系统租赁用途码 → 中文；新表单直接存中文。 */
export const RESERVE_CUSTOMER_LEGACY_PURPOSE_LABELS: Record<string, string> = {
  lease_self_occupation: '自住',
  lease_work: '办公',
  lease_dormitory: '宿舍',
  lease_warehouse: '库房',
};

export const RESERVE_CUSTOMER_LEGACY_DEMAND_TYPE_LABELS: Record<string, string> = {
  join_demand: '合租求租（旧口径）',
  whole_demand: '整租求租（旧口径）',
  buy_demand: '买房求购（旧口径）',
};

const LEGACY_DEMAND_TYPE_LABELS = RESERVE_CUSTOMER_LEGACY_DEMAND_TYPE_LABELS;

export function isLegacyDemandTypeCode(value: string | null | undefined): boolean {
  return value === 'join_demand' || value === 'whole_demand' || value === 'buy_demand';
}

export function formatReserveCustomerSourceLabel(code: string | null | undefined): string {
  if (!code) return RESERVE_CUSTOMER_SOURCE_ALL_LABEL;
  if ((RESERVE_CUSTOMER_SOURCE_OPTIONS as readonly string[]).includes(code)) return code;
  const mapped = RESERVE_CUSTOMER_LEGACY_SOURCE_LABELS[code];
  return mapped ?? RESERVE_CUSTOMER_PENDING_COLLECT_LABEL;
}

export function formatReserveCustomerPurposeLabel(code: string | null | undefined): string {
  if (!code) return '';
  if ((RESERVE_CUSTOMER_PURPOSE_OPTIONS as readonly string[]).includes(code)) return code;
  const mapped = RESERVE_CUSTOMER_LEGACY_PURPOSE_LABELS[code];
  return mapped ?? RESERVE_CUSTOMER_PENDING_COLLECT_LABEL;
}

export function formatReserveCustomerRentTypeLabel(businessType: string | null | undefined): string {
  if (businessType === 'WHOLE') return '整租';
  if (businessType === 'JOINT') return '合租';
  if (businessType === 'CENTRALIZED') return '集中（旧口径）';
  return '不限';
}

const RESERVE_CUSTOMER_ZERO_WIDTH_CHARS = /[\u200B-\u200D\uFEFF]/g;

/** 占位校验前先 trim 并去掉零宽字符（N22）。 */
export function normalizeReserveCustomerStorageCompareValue(value: string): string {
  return value.replace(RESERVE_CUSTOMER_ZERO_WIDTH_CHARS, '').trim();
}

/** 展示层占位文案不得写入数据库。 */
export function isReserveCustomerForbiddenStorageValue(value: string | null | undefined): boolean {
  if (value == null || value === '') return false;
  const normalized = normalizeReserveCustomerStorageCompareValue(value);
  if (!normalized) return false;
  if (normalized === RESERVE_CUSTOMER_PENDING_COLLECT_LABEL) return true;
  if (normalized === RESERVE_CUSTOMER_SOURCE_ALL_LABEL) return true;
  if (normalized.includes('（旧口径）')) return true;
  if (Object.values(RESERVE_CUSTOMER_LEGACY_DEMAND_TYPE_LABELS).includes(normalized)) return true;
  return false;
}

export interface ReserveCustomerStorageFieldRef {
  path: string;
  value: string | null | undefined;
}

/** 筛出不得入库的占位/展示文案字段（create/update 共用）。 */
export function findForbiddenReserveCustomerStorageFields(
  fields: readonly ReserveCustomerStorageFieldRef[],
): ReserveCustomerStorageFieldRef[] {
  return fields.filter(
    (f) => f.value != null && f.value !== '' && isReserveCustomerForbiddenStorageValue(f.value),
  );
}

export function formatReserveCustomerLayoutLabel(
  demandTypeCode: string | null | undefined,
  layoutRoomsFromQft: string | null | undefined,
): string {
  if (layoutRoomsFromQft) return layoutRoomsFromQft;
  if (!demandTypeCode) return '';
  if (isLegacyDemandTypeCode(demandTypeCode)) {
    return LEGACY_DEMAND_TYPE_LABELS[demandTypeCode] ?? RESERVE_CUSTOMER_PENDING_COLLECT_LABEL;
  }
  if ((RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS as readonly string[]).includes(demandTypeCode)) return demandTypeCode;
  return RESERVE_CUSTOMER_PENDING_COLLECT_LABEL;
}
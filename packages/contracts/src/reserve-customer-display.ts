import { normalizeContactStorageValue } from './masked-placeholder';
import {
  RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS,
  RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS,
  RESERVE_CUSTOMER_PURPOSE_OPTIONS,
  RESERVE_CUSTOMER_SOURCE_OPTIONS,
} from './schemas-reserve-customer';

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
  if (
    (RESERVE_CUSTOMER_PURPOSE_OPTIONS as readonly string[]).includes(code) ||
    (RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS as readonly string[]).includes(code)
  ) {
    return code;
  }
  const mapped = RESERVE_CUSTOMER_LEGACY_PURPOSE_LABELS[code];
  return mapped ?? RESERVE_CUSTOMER_PENDING_COLLECT_LABEL;
}

export function formatReserveCustomerRentTypeLabel(businessType: string | null | undefined): string {
  if (businessType === 'WHOLE') return '整租';
  if (businessType === 'JOINT') return '合租';
  if (businessType === 'CENTRALIZED') return '集中（旧口径）';
  return '不限';
}

const RESERVE_CUSTOMER_SHANGHAI_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function reserveCustomerDateParts(value: string | Date | null | undefined): Record<string, string> | null {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = RESERVE_CUSTOMER_SHANGHAI_DATE_TIME_FORMATTER.formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

/**
 * 登记时间 / 导出日期统一按北京时间（Asia/Shanghai）取自然日。
 * 不得直接对 UTC ISO 字符串截取前十位，否则凌晨登记会写成前一天。
 */
export function formatReserveCustomerShanghaiDate(value: string | Date | null | undefined): string {
  const parts = reserveCustomerDateParts(value);
  if (!parts) return '';
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** 列表「登记时间」按北京时间显示到分钟（YYYY-MM-DD HH:mm）。 */
export function formatReserveCustomerShanghaiDateTime(value: string | Date | null | undefined): string {
  const parts = reserveCustomerDateParts(value);
  if (!parts) return '';
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/**
 * 客源落库和查询规则：去掉 Unicode White_Space、Format 与默认可忽略码点，再 trim 首尾空格（N22 / #116）。
 * 电话写回的空白、掩码识别由 phoneWriteError 负责，二者共用 normalizeContactStorageValue。
 */
export function normalizeReserveCustomerStorageCompareValue(value: string): string {
  return normalizeContactStorageValue(value);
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

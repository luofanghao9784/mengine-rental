import {
  buildReserveCustomerEditPatch,
  isContactDisplayPlaceholder,
  normalizeReserveCustomerStorageCompareValue,
  reserveCustomerRowToEditFormSnapshot,
  RESERVE_CUSTOMER_SOURCE_ALL_LABEL,
  type ReserveCustomerQftFormSnapshot,
} from '@mengine/contracts';
import { normalizeMoneyInput } from '@/lib/format';
import { buildBatchSalesmanBody } from './reserve-housing-requests';
import type { ReserveCustomerScopeTab } from './reserve-customer-columns';
import type { ReserveCustomerRow } from './crm-types';
import type { ReserveCustomerMoreFilters } from './reserve-customer-more-filters';

export { buildBatchSalesmanBody };

/** 录入弹窗「客户来源」默认「全部」，落库为空。 */
export const RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT = RESERVE_CUSTOMER_SOURCE_ALL_LABEL;

export const RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT = '/api/v1/crm/reserve-customers/batch-salesman';

export type ReserveCustomerQftFormValues = ReserveCustomerQftFormSnapshot;

export interface ReserveCustomerQftListQueryInput {
  scopeTab: ReserveCustomerScopeTab;
  storeId: string;
  groupId: string;
  purposeCode: string;
  clientState: string;
  clientSurname: string;
  /** 更多筛选「联系方式」里的号码；接口仅对超管按完整号码精确命中。 */
  phone?: string;
  moreFilters?: ReserveCustomerMoreFilters;
  page?: number;
  pageSize?: number;
}

/**
 * 全房通储备客源列表 / 导出的查询串。「求租 | 求购」按 demandKind 过滤；
 * 「我的客源」= 业务员或跟进人是当前用户（onlyMine），不限求租 / 求购。
 */
export function buildReserveCustomerQftListQuery(input: ReserveCustomerQftListQueryInput): string {
  const p = new URLSearchParams({ pageSize: String(input.pageSize ?? 100) });
  if (input.scopeTab === 'MINE') p.set('onlyMine', 'true');
  else p.set('demandKind', input.scopeTab);
  if (input.storeId) p.set('storeId', input.storeId);
  if (input.groupId) p.set('groupId', input.groupId);
  if (input.purposeCode) p.set('purposeCode', input.purposeCode);
  if (input.clientState) p.set('clientState', input.clientState);
  if (input.clientSurname.trim()) p.set('clientSurname', input.clientSurname.trim());
  if (input.phone) p.set('phone', input.phone);
  for (const [key, value] of Object.entries(input.moreFilters ?? {})) {
    if (value) p.set(key, value);
  }
  if (input.page !== undefined) {
    p.set('page', String(input.page));
    p.set('withSummary', 'true');
  }
  return p.toString();
}

/** 复用全部列表筛选；导出不带分页、列表小计或行 ID。 */
export function buildReserveCustomerExportQuery(listQuery: string): string {
  const p = new URLSearchParams(listQuery);
  p.delete('page');
  p.delete('pageSize');
  p.delete('withSummary');
  p.delete('ids');
  return p.toString();
}

export const RESERVE_CUSTOMER_EXPORT_ENDPOINT = '/api/v1/crm/reserve-customers/export';

export function createEmptyReserveCustomerQftForm(
  defaults: { storeId?: string; salesmanMemberId?: string; createdByName?: string } = {},
): ReserveCustomerQftFormValues {
  return {
    demandKind: 'RENT',
    createdByName: defaults.createdByName ?? '',
    storeId: defaults.storeId ?? '',
    groupId: '',
    salesmanMemberId: defaults.salesmanMemberId ?? '',
    sourceChannelCode: RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT,
    clientSurname: '',
    salutation: '先生',
    contactType: 'PHONE',
    phone: '',
    minArea: '',
    maxArea: '',
    rentScope: 'WHOLE',
    layoutRooms: '',
    buyHouseType: '',
    purposeCode: '自住',
    paymentMethod: '',
    decorationDemand: '',
    remark: '',
    minMoney: '',
    maxMoney: '',
    seekRentAddress: '',
    urgencyLevel: 'MEDIUM',
  };
}

/** 录入求购：购买用途与装修需求均非必填，默认留空。 */
export function createEmptyReserveCustomerBuyQftForm(
  defaults: { storeId?: string; salesmanMemberId?: string; createdByName?: string } = {},
): ReserveCustomerQftFormValues {
  return {
    ...createEmptyReserveCustomerQftForm(defaults),
    demandKind: 'BUY',
    rentScope: 'ANY',
    sourceChannelCode: '',
    purposeCode: '',
    buyHouseType: '',
    paymentMethod: '',
  };
}

export function rowToEditFormInput(row: ReserveCustomerRow) {
  return {
    demandKind: row.demandKind,
    createdByName: row.createdByName,
    storeId: row.storeId,
    groupId: row.groupId,
    salesmanMemberId: row.salesmanMemberId,
    sourceChannelCode: row.sourceChannelCode,
    clientSurname: row.clientSurname,
    salutation: row.salutation,
    contactType: row.contactType,
    businessType: row.businessType,
    rentScope: row.rentScope,
    demandTypeCode: row.demandTypeCode,
    layoutRooms: row.layoutRooms,
    buyHouseType: row.buyHouseType,
    purposeCode: row.purposeCode,
    paymentMethod: row.paymentMethod,
    decorationDemand: row.decorationDemand,
    remark: row.remark,
    minArea: row.minArea,
    maxArea: row.maxArea,
    minMoney: row.minMoney,
    maxMoney: row.maxMoney,
    seekRentAddress: row.seekRentAddress,
    urgencyLevel: row.urgencyLevel,
  };
}

/** 编辑弹窗回显 baseline（与打开时表单一致）。 */
export function captureReserveCustomerEditBaseline(row: ReserveCustomerRow): ReserveCustomerQftFormValues {
  return reserveCustomerRowToEditFormSnapshot(rowToEditFormInput(row));
}

/** @deprecated 使用 captureReserveCustomerEditBaseline；与 reserveCustomerRowToQftEditForm 相同 */
export function reserveCustomerRowToQftEditForm(row: ReserveCustomerRow): ReserveCustomerQftFormValues {
  return captureReserveCustomerEditBaseline(row);
}

/** 与服务端 schema 同一口径：去零宽字符并 trim 后仍有实际内容才算已填。 */
function hasReserveCustomerText(value: string | null | undefined): boolean {
  return typeof value === 'string' && normalizeReserveCustomerStorageCompareValue(value) !== '';
}

/** 录入弹窗的星号字段（验收表第 7 行）。 */
export const RESERVE_CUSTOMER_REQUIRED_FIELDS: Array<{
  label: string;
  isFilled: (form: ReserveCustomerQftFormValues) => boolean;
}> = [
  { label: '店面', isFilled: (f) => Boolean(f.storeId) },
  { label: '业务员', isFilled: (f) => Boolean(f.salesmanMemberId) },
  { label: '客户姓氏', isFilled: (f) => hasReserveCustomerText(f.clientSurname) && !isContactDisplayPlaceholder(f.clientSurname) },
  { label: '电话号码', isFilled: (f) => Boolean(f.phone) && !isContactDisplayPlaceholder(f.phone) },
  { label: '求租类型', isFilled: (f) => Boolean(f.rentScope) },
  { label: '需求户型', isFilled: (f) => Boolean(f.layoutRooms) },
  { label: '价格', isFilled: (f) => Boolean(f.minMoney.trim() && f.maxMoney.trim()) },
  { label: '求租位置', isFilled: (f) => hasReserveCustomerText(f.seekRentAddress) },
];

export function validateReserveCustomerQftCreateForm(form: ReserveCustomerQftFormValues): string | null {
  const missing = RESERVE_CUSTOMER_REQUIRED_FIELDS.find((f) => !f.isFilled(form));
  return missing ? `请填写${missing.label}` : null;
}

/** 录入求购星号字段（batch-E 9.2 原文）。 */
export const RESERVE_CUSTOMER_BUY_REQUIRED_FIELDS: Array<{
  label: string;
  isFilled: (form: ReserveCustomerQftFormValues) => boolean;
}> = [
  { label: '店面', isFilled: (f) => Boolean(f.storeId) },
  { label: '业务员', isFilled: (f) => Boolean(f.salesmanMemberId) },
  { label: '客户姓氏', isFilled: (f) => hasReserveCustomerText(f.clientSurname) && !isContactDisplayPlaceholder(f.clientSurname) },
  { label: '联系电话', isFilled: (f) => Boolean(f.phone) && !isContactDisplayPlaceholder(f.phone) },
  { label: '客户来源', isFilled: (f) => Boolean(f.sourceChannelCode && f.sourceChannelCode !== RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT && hasReserveCustomerText(f.sourceChannelCode)) },
  { label: '求购房型', isFilled: (f) => hasReserveCustomerText(f.buyHouseType) },
  { label: '需求户型', isFilled: (f) => Boolean(f.layoutRooms) },
  { label: '求购位置', isFilled: (f) => hasReserveCustomerText(f.seekRentAddress) },
  { label: '价格', isFilled: (f) => Boolean(f.minMoney.trim() && f.maxMoney.trim()) },
];

export function validateReserveCustomerBuyCreateForm(form: ReserveCustomerQftFormValues): string | null {
  const missing = RESERVE_CUSTOMER_BUY_REQUIRED_FIELDS.find((f) => !f.isFilled(form));
  return missing ? `请填写${missing.label}` : null;
}

function areaOrNull(value: string): string | null {
  const v = value.trim();
  return v ? v : null;
}

function sourceForSubmit(form: ReserveCustomerQftFormValues): string | null {
  if (!form.sourceChannelCode || form.sourceChannelCode === RESERVE_CUSTOMER_SOURCE_FORM_DEFAULT) return null;
  return form.sourceChannelCode;
}

export function buildReserveCustomerQftCreateBody(form: ReserveCustomerQftFormValues): Record<string, unknown> {
  return {
    demandKind: 'RENT',
    storeId: form.storeId || undefined,
    groupId: form.groupId || null,
    salesmanMemberId: form.salesmanMemberId || undefined,
    sourceChannelCode: sourceForSubmit(form),
    clientSurname: form.clientSurname.trim(),
    salutation: form.salutation.trim() || null,
    contactType: form.contactType,
    phone: form.phone.trim(),
    minArea: areaOrNull(form.minArea),
    maxArea: areaOrNull(form.maxArea),
    rentScope: form.rentScope === 'CENTRALIZED' ? 'ANY' : form.rentScope,
    layoutRooms: form.layoutRooms,
    purposeCode: form.purposeCode || '自住',
    minMoney: normalizeMoneyInput(form.minMoney),
    maxMoney: normalizeMoneyInput(form.maxMoney),
    seekRentAddress: form.seekRentAddress.trim(),
    urgencyLevel: form.urgencyLevel,
    decorationDemand: areaOrNull(form.decorationDemand),
    remark: areaOrNull(form.remark),
    publicOrPrivate: 1,
  };
}

/** 录入求购请求体：价格区间按「万元」原样存储，不做单位换算。 */
export function buildReserveCustomerBuyCreateBody(form: ReserveCustomerQftFormValues): Record<string, unknown> {
  return {
    demandKind: 'BUY',
    storeId: form.storeId || undefined,
    groupId: form.groupId || null,
    salesmanMemberId: form.salesmanMemberId || undefined,
    sourceChannelCode: sourceForSubmit(form),
    clientSurname: form.clientSurname.trim(),
    salutation: form.salutation.trim() || null,
    contactType: form.contactType,
    phone: form.phone.trim(),
    minArea: areaOrNull(form.minArea),
    maxArea: areaOrNull(form.maxArea),
    layoutRooms: form.layoutRooms,
    buyHouseType: form.buyHouseType,
    purposeCode: form.purposeCode || null,
    paymentMethod: areaOrNull(form.paymentMethod),
    decorationDemand: areaOrNull(form.decorationDemand),
    remark: areaOrNull(form.remark),
    minMoney: normalizeMoneyInput(form.minMoney),
    maxMoney: normalizeMoneyInput(form.maxMoney),
    seekRentAddress: form.seekRentAddress.trim(),
    urgencyLevel: form.urgencyLevel,
    publicOrPrivate: 1,
  };
}

/** 编辑：仅提交相对 baseline 有变化的字段。 */
export function buildReserveCustomerQftEditBody(
  form: ReserveCustomerQftFormValues,
  baseline: ReserveCustomerQftFormValues,
): Record<string, unknown> {
  return buildReserveCustomerEditPatch(form, baseline);
}

/**
 * 跟进弹窗：只有用户实际改变状态时才提交 clientState；
 * 仅记录跟进时省略该键，由服务端保留原状态，避免旧快照把并发修改改回去。
 */
export function buildReserveCustomerFollowUpBody(
  followNextState: string | null | undefined,
  followNote: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    followUpNow: true,
    followUpNote: followNote.trim(),
  };
  if (followNextState) body.clientState = followNextState;
  return body;
}

/** 详情页「跟进记录」只追加跟进，不得提交打开详情时的 clientState。 */
export function buildReserveCustomerInlineFollowUpBody(followUpNote: string): Record<string, unknown> {
  return {
    followUpNow: true,
    followUpNote: followUpNote.trim(),
  };
}

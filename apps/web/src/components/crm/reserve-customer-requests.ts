import {
  buildReserveCustomerEditPatch,
  reserveCustomerRowToEditFormSnapshot,
  RESERVE_CUSTOMER_SOURCE_ALL_LABEL,
  type ReserveCustomerQftFormSnapshot,
} from '@mengine/contracts';
import { normalizeMoneyInput } from '@/lib/format';
import { buildBatchSalesmanBody } from './reserve-housing-requests';
import type { ReserveCustomerScopeTab } from './reserve-customer-columns';
import type { ReserveCustomerRow } from './crm-types';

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
}

/**
 * 全房通储备客源列表 / 导出的查询串。「求租 | 求购」按 demandKind 过滤；
 * 「我的客源」= 业务员或跟进人是当前用户（onlyMine），不限求租 / 求购。
 */
export function buildReserveCustomerQftListQuery(input: ReserveCustomerQftListQueryInput): string {
  const p = new URLSearchParams({ pageSize: '100' });
  if (input.scopeTab === 'MINE') p.set('onlyMine', 'true');
  else p.set('demandKind', input.scopeTab);
  if (input.storeId) p.set('storeId', input.storeId);
  if (input.groupId) p.set('groupId', input.groupId);
  if (input.purposeCode) p.set('purposeCode', input.purposeCode);
  if (input.clientState) p.set('clientState', input.clientState);
  if (input.clientSurname.trim()) p.set('clientSurname', input.clientSurname.trim());
  return p.toString();
}

export const RESERVE_CUSTOMER_EXPORT_ENDPOINT = '/api/v1/crm/reserve-customers/export';

export function createEmptyReserveCustomerQftForm(
  defaults: { storeId?: string; salesmanMemberId?: string } = {},
): ReserveCustomerQftFormValues {
  return {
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
    purposeCode: '自住',
    minMoney: '',
    maxMoney: '',
    seekRentAddress: '',
    urgencyLevel: 'MEDIUM',
  };
}

export function rowToEditFormInput(row: ReserveCustomerRow) {
  return {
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
    purposeCode: row.purposeCode,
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

/** 录入弹窗的星号字段（验收表第 7 行）。 */
export const RESERVE_CUSTOMER_REQUIRED_FIELDS: Array<{
  label: string;
  isFilled: (form: ReserveCustomerQftFormValues) => boolean;
}> = [
  { label: '店面', isFilled: (f) => Boolean(f.storeId) },
  { label: '业务员', isFilled: (f) => Boolean(f.salesmanMemberId) },
  { label: '客户姓氏', isFilled: (f) => Boolean(f.clientSurname.trim()) },
  { label: '电话号码', isFilled: (f) => Boolean(f.phone.trim()) },
  { label: '求租类型', isFilled: (f) => Boolean(f.rentScope) },
  { label: '需求户型', isFilled: (f) => Boolean(f.layoutRooms) },
  { label: '价格', isFilled: (f) => Boolean(f.minMoney.trim() && f.maxMoney.trim()) },
  { label: '求租位置', isFilled: (f) => Boolean(f.seekRentAddress.trim()) },
];

export function validateReserveCustomerQftCreateForm(form: ReserveCustomerQftFormValues): string | null {
  const missing = RESERVE_CUSTOMER_REQUIRED_FIELDS.find((f) => !f.isFilled(form));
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

export function buildReserveCustomerFollowUpBody(
  followNextState: string,
  followNote: string,
): Record<string, unknown> {
  return {
    clientState: followNextState,
    followUpNow: true,
    followUpNote: followNote.trim(),
  };
}

export function buildReserveCustomerInlineFollowUpBody(
  clientState: string,
  followUpNote: string,
): Record<string, unknown> {
  return {
    clientState,
    followUpNow: true,
    followUpNote: followUpNote.trim(),
  };
}
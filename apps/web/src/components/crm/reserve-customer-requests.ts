import { normalizeMoneyInput } from '@/lib/format';
import { buildBatchSalesmanBody } from './reserve-housing-requests';
import type { ReserveCustomerScopeTab } from './reserve-customer-columns';
import type { ReserveCustomerRow } from './crm-types';

export { buildBatchSalesmanBody };

export interface ReserveCustomerListQueryInput {
  poolFilter: string;
  storeFilter: string;
  clientStateFilter: string;
  demandTypeFilter: string;
  onlyMineFilter: boolean;
}

/**
 * 储备客源列表请求的查询串。搬家前后必须逐字相同，
 * `reserve-customer-move.equivalence.test.tsx` 用固定字面量锁住这里。
 */
export function buildReserveCustomerListQuery(input: ReserveCustomerListQueryInput): string {
  const p = new URLSearchParams({ pageSize: '100' });
  if (input.poolFilter) p.set('publicOrPrivate', input.poolFilter);
  if (input.clientStateFilter) p.set('clientState', input.clientStateFilter);
  if (input.demandTypeFilter) p.set('demandTypeCode', input.demandTypeFilter);
  if (input.onlyMineFilter) p.set('onlyMine', 'true');
  if (input.storeFilter) p.set('storeId', input.storeFilter);
  return p.toString();
}

export interface ReserveCustomerCreateFormValues {
  storeId: string;
  clientSurname: string;
  salutation: string;
  phone: string;
  seekRentAddress: string;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  demandTypeCode: string;
  sourceChannelCode: string;
  minMoney: string;
  maxMoney: string;
  urgencyLevel: string;
  publicOrPrivate: 1 | 2;
}

export interface ReserveCustomerEditFormValues {
  clientSurname: string;
  salutation: string;
  phone: string;
  seekRentAddress: string;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  demandTypeCode: string;
  sourceChannelCode: string;
  minMoney: string;
  maxMoney: string;
  urgencyLevel: string;
  publicOrPrivate: 1 | 2;
}

export function buildReserveCustomerCreateBody(form: ReserveCustomerCreateFormValues): Record<string, unknown> {
  return {
    ...form,
    storeId: form.storeId || undefined,
    clientSurname: form.clientSurname.trim(),
    phone: form.phone.trim(),
    seekRentAddress: form.seekRentAddress.trim() || null,
    sourceChannelCode: form.sourceChannelCode || null,
    minMoney: form.minMoney.trim() ? normalizeMoneyInput(form.minMoney) : null,
    maxMoney: form.maxMoney.trim() ? normalizeMoneyInput(form.maxMoney) : null,
  };
}

export function buildReserveCustomerEditBody(form: ReserveCustomerEditFormValues): Record<string, unknown> {
  return {
    clientSurname: form.clientSurname.trim(),
    salutation: form.salutation.trim() || null,
    ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
    seekRentAddress: form.seekRentAddress.trim() || null,
    businessType: form.businessType,
    minMoney: form.minMoney.trim() ? normalizeMoneyInput(form.minMoney) : null,
    maxMoney: form.maxMoney.trim() ? normalizeMoneyInput(form.maxMoney) : null,
    urgencyLevel: form.urgencyLevel,
    publicOrPrivate: form.publicOrPrivate,
  };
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

export const RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT = '/api/v1/crm/reserve-customers/batch-salesman';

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

export interface ReserveCustomerQftFormValues {
  storeId: string;
  groupId: string;
  salesmanMemberId: string;
  sourceChannelCode: string;
  clientSurname: string;
  salutation: string;
  contactType: 'PHONE' | 'WECHAT' | 'QQ';
  phone: string;
  minArea: string;
  maxArea: string;
  rentScope: 'WHOLE' | 'JOINT' | 'ANY';
  layoutRooms: string;
  purposeCode: string;
  minMoney: string;
  maxMoney: string;
  seekRentAddress: string;
  urgencyLevel: 'HIGH' | 'MEDIUM' | 'LOW';
}

export function createEmptyReserveCustomerQftForm(
  defaults: { storeId?: string; salesmanMemberId?: string } = {},
): ReserveCustomerQftFormValues {
  return {
    storeId: defaults.storeId ?? '',
    groupId: '',
    salesmanMemberId: defaults.salesmanMemberId ?? '',
    sourceChannelCode: '',
    clientSurname: '',
    salutation: '先生',
    contactType: 'PHONE',
    phone: '',
    minArea: '',
    maxArea: '',
    rentScope: 'WHOLE',
    layoutRooms: '',
    purposeCode: '',
    minMoney: '',
    maxMoney: '',
    seekRentAddress: '',
    urgencyLevel: 'MEDIUM',
  };
}

/** 编辑弹窗回显：电话只有掩码，回显为空，留空表示不改。 */
export function reserveCustomerRowToQftEditForm(row: ReserveCustomerRow): ReserveCustomerQftFormValues {
  return {
    storeId: row.storeId,
    groupId: row.groupId ?? '',
    salesmanMemberId: row.salesmanMemberId ?? '',
    sourceChannelCode: row.sourceChannelCode ?? '',
    clientSurname: row.clientSurname,
    salutation: row.salutation ?? '',
    contactType: (row.contactType as ReserveCustomerQftFormValues['contactType']) || 'PHONE',
    phone: '',
    minArea: row.minArea ?? '',
    maxArea: row.maxArea ?? '',
    rentScope: (row.rentScope as ReserveCustomerQftFormValues['rentScope']) || 'ANY',
    layoutRooms: row.layoutRooms ?? '',
    purposeCode: row.purposeCode ?? '',
    minMoney: row.minMoney ?? '',
    maxMoney: row.maxMoney ?? '',
    seekRentAddress: row.seekRentAddress ?? '',
    urgencyLevel: (row.urgencyLevel as ReserveCustomerQftFormValues['urgencyLevel']) || 'MEDIUM',
  };
}

/** 录入弹窗的星号字段（验收表第 7 行）：店面、业务员、客户姓氏、电话号码、求租类型、需求户型、价格、求租位置。 */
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

export function buildReserveCustomerQftCreateBody(form: ReserveCustomerQftFormValues): Record<string, unknown> {
  return {
    demandKind: 'RENT',
    storeId: form.storeId || undefined,
    groupId: form.groupId || null,
    salesmanMemberId: form.salesmanMemberId || undefined,
    sourceChannelCode: form.sourceChannelCode || null,
    clientSurname: form.clientSurname.trim(),
    salutation: form.salutation.trim() || null,
    contactType: form.contactType,
    phone: form.phone.trim(),
    minArea: areaOrNull(form.minArea),
    maxArea: areaOrNull(form.maxArea),
    rentScope: form.rentScope,
    layoutRooms: form.layoutRooms,
    purposeCode: form.purposeCode,
    minMoney: normalizeMoneyInput(form.minMoney),
    maxMoney: normalizeMoneyInput(form.maxMoney),
    seekRentAddress: form.seekRentAddress.trim(),
    urgencyLevel: form.urgencyLevel,
    publicOrPrivate: 1,
  };
}

/** 编辑请求体：电话留空不带 phone 键，避免把空值或掩码写回。 */
export function buildReserveCustomerQftEditBody(form: ReserveCustomerQftFormValues): Record<string, unknown> {
  return {
    clientSurname: form.clientSurname.trim(),
    salutation: form.salutation.trim() || null,
    ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
    contactType: form.contactType,
    seekRentAddress: form.seekRentAddress.trim() || null,
    rentScope: form.rentScope,
    layoutRooms: form.layoutRooms || null,
    purposeCode: form.purposeCode || null,
    minArea: areaOrNull(form.minArea),
    maxArea: areaOrNull(form.maxArea),
    minMoney: form.minMoney.trim() ? normalizeMoneyInput(form.minMoney) : null,
    maxMoney: form.maxMoney.trim() ? normalizeMoneyInput(form.maxMoney) : null,
    urgencyLevel: form.urgencyLevel,
  };
}

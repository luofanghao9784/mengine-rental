import { normalizeMoneyInput } from '@/lib/format';
import { buildBatchSalesmanBody } from './reserve-housing-requests';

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
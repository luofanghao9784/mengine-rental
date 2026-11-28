import { normalizeMoneyInput } from '@/lib/format';

export interface ReserveHousingListQueryInput {
  plateType: string;
  storeId: string;
  businessType: string;
  auditStatus: string;
  groupId?: string;
  doorNumber?: string;
  onlyMine?: boolean;
}

/**
 * 储备房源列表请求的查询串。搬家前后必须逐字相同，
 * `reserve-housing-move.equivalence.test.tsx` 用固定字面量锁住这里。
 */
export function buildReserveHousingListQuery(input: ReserveHousingListQueryInput): string {
  const p = new URLSearchParams({ pageSize: '100' });
  if (input.plateType) p.set('plateType', input.plateType);
  if (input.storeId) p.set('storeId', input.storeId);
  if (input.businessType) p.set('businessType', input.businessType);
  if (input.auditStatus) p.set('auditStatus', input.auditStatus);
  if (input.groupId) p.set('groupId', input.groupId);
  if (input.doorNumber) p.set('doorNumber', input.doorNumber);
  if (input.onlyMine) p.set('onlyMine', 'true');
  return p.toString();
}

export interface ReserveHousingFormValues {
  storeId?: string;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  plateType: 'PRIVATE' | 'PUBLIC';
  propertyAddress: string;
  ownerSurname: string;
  ownerPhone: string;
  sourceChannelCode: string;
  renovationState: string;
  expectedPrice: string;
}

/** 录入储备房源的请求体。空值统一折成 null，金额先归一成两位小数。 */
export function buildReserveHousingCreateBody(form: ReserveHousingFormValues): Record<string, unknown> {
  return {
    storeId: form.storeId || undefined,
    businessType: form.businessType,
    plateType: form.plateType,
    propertyAddress: form.propertyAddress.trim(),
    ownerSurname: form.ownerSurname.trim() || null,
    ownerPhone: form.ownerPhone.trim() || null,
    sourceChannelCode: form.sourceChannelCode || null,
    renovationState: form.renovationState.trim() || null,
    expectedPrice: form.expectedPrice.trim() ? normalizeMoneyInput(form.expectedPrice) : null,
  };
}

/** 编辑储备房源的请求体：电话留空表示不改，不传 ownerPhone。 */
export function buildReserveHousingUpdateBody(
  form: Omit<ReserveHousingFormValues, 'storeId'>,
): Record<string, unknown> {
  return {
    businessType: form.businessType,
    plateType: form.plateType,
    propertyAddress: form.propertyAddress.trim(),
    ownerSurname: form.ownerSurname.trim() || null,
    ...(form.ownerPhone.trim() ? { ownerPhone: form.ownerPhone.trim() } : {}),
    sourceChannelCode: form.sourceChannelCode || null,
    renovationState: form.renovationState.trim() || null,
    expectedPrice: form.expectedPrice.trim() ? normalizeMoneyInput(form.expectedPrice) : null,
  };
}

export interface ReserveHousingConvertFormValues {
  communityId: string;
  doorNumber: string;
  roomNumber: string;
  pricingAmount: string;
  ownerFloorPrice: string;
}

/** 转正式房源的请求体。 */
export function buildReserveHousingConvertBody(
  form: ReserveHousingConvertFormValues,
  fallbackCommunityId: string | undefined,
): Record<string, unknown> {
  return {
    ...form,
    communityId: form.communityId || fallbackCommunityId,
    pricingAmount: normalizeMoneyInput(form.pricingAmount),
    ownerFloorPrice: form.ownerFloorPrice.trim() ? normalizeMoneyInput(form.ownerFloorPrice) : null,
  };
}

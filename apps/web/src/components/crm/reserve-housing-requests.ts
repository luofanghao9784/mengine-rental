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

/**
 * 批量修改业务员的请求体。房源页签与客源页签各自调用，targetType 只由调用方决定，
 * 不看当前页签，避免搬错对象。
 */
export function buildBatchSalesmanBody(input: {
  targetType: 'RESERVE_HOUSING' | 'RESERVE_CUSTOMER';
  ids: string[];
  newSalesmanMemberId: string;
  newFollowerMemberId?: string;
  oldSalesmanMemberId?: string;
}): Record<string, unknown> {
  return {
    targetType: input.targetType,
    ids: input.ids,
    ...(input.oldSalesmanMemberId ? { oldSalesmanMemberId: input.oldSalesmanMemberId } : {}),
    newSalesmanMemberId: input.newSalesmanMemberId,
    ...(input.newFollowerMemberId ? { newFollowerMemberId: input.newFollowerMemberId } : {}),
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

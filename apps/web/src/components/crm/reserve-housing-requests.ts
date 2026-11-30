import { normalizeMoneyInput } from '@/lib/format';

export interface ReserveHousingListQueryInput {
  plateType: string;
  storeId: string;
  businessType: string;
  auditStatus: string;
  groupId?: string;
  doorNumber?: string;
  onlyMine?: boolean;
  renovationState?: string;
  sourceChannelCode?: string;
  ownerPhone?: string;
  areaName?: string;
  propertyCommunityId?: string;
  propertyAddress?: string;
  salesmanMemberId?: string;
  layout?: string;
  createdFrom?: string;
  createdTo?: string;
  priceMin?: string;
  priceMax?: string;
  housingStatus?: string;
  page?: number;
  pageSize?: number;
}

/**
 * 报价筛选只把已经构成金额的输入写进请求串。逐字输入过程中的 `.`、`12.`、
 * `1..2` 等中间态先不提交，避免服务端报 400；服务端仍会独立校验。
 */
export function validReserveHousingPrice(raw: string): boolean {
  return !raw.trim() || /^\d+(\.\d{1,2})?$/.test(raw.trim());
}

function setReserveHousingPriceQuery(p: URLSearchParams, key: 'priceMin' | 'priceMax', raw?: string): void {
  const value = raw?.trim();
  if (!value || !validReserveHousingPrice(value)) return;
  p.set(key, value);
}

/**
 * 储备房源列表 / 导出请求的查询串。所有筛选都在服务端生效，列表再叠加分页。
 * `reserve-housing-move.equivalence.test.tsx` 用固定字面量锁住空筛选时的旧串。
 */
export function buildReserveHousingListQuery(input: ReserveHousingListQueryInput): string {
  const p = new URLSearchParams({ pageSize: String(input.pageSize ?? 100) });
  if (input.page !== undefined) p.set('page', String(input.page));
  if (input.plateType) p.set('plateType', input.plateType);
  if (input.storeId) p.set('storeId', input.storeId);
  if (input.businessType) p.set('businessType', input.businessType);
  if (input.auditStatus) p.set('auditStatus', input.auditStatus);
  if (input.groupId) p.set('groupId', input.groupId);
  if (input.doorNumber) p.set('doorNumber', input.doorNumber);
  if (input.onlyMine) p.set('onlyMine', 'true');
  if (input.renovationState) p.set('renovationState', input.renovationState);
  if (input.sourceChannelCode) p.set('sourceChannelCode', input.sourceChannelCode);
  if (input.ownerPhone) p.set('ownerPhone', input.ownerPhone);
  if (input.areaName) p.set('areaName', input.areaName);
  if (input.propertyCommunityId) p.set('propertyCommunityId', input.propertyCommunityId);
  if (input.propertyAddress) p.set('propertyAddress', input.propertyAddress);
  if (input.salesmanMemberId) p.set('salesmanMemberId', input.salesmanMemberId);
  if (input.layout) p.set('layout', input.layout);
  if (input.createdFrom) p.set('createdFrom', input.createdFrom);
  if (input.createdTo) p.set('createdTo', input.createdTo);
  if (input.priceMin !== undefined) setReserveHousingPriceQuery(p, 'priceMin', input.priceMin);
  if (input.priceMax !== undefined) setReserveHousingPriceQuery(p, 'priceMax', input.priceMax);
  if (input.housingStatus) p.set('housingStatus', input.housingStatus);
  return p.toString();
}

/**
 * 未勾选房源、按当前筛选移交时，把当前生效条件冻结并透传给批量移交接口，
 * 以便服务端在行锁写入当下重新核对价格区间、物业地址等条件是否仍满足。
 */
export function buildActiveReserveHousingTransferFilters(
  input: ReserveHousingListQueryInput,
): Record<string, string | boolean> | undefined {
  const result: Record<string, string | boolean> = {};
  const stringKeys = [
    'plateType',
    'storeId',
    'businessType',
    'auditStatus',
    'groupId',
    'doorNumber',
    'renovationState',
    'sourceChannelCode',
    'ownerPhone',
    'areaName',
    'propertyCommunityId',
    'propertyAddress',
    'salesmanMemberId',
    'layout',
    'createdFrom',
    'createdTo',
    'housingStatus',
  ] as const;
  for (const key of stringKeys) {
    const value = input[key]?.trim();
    if (value) result[key] = value;
  }
  if (input.onlyMine) result.onlyMine = true;
  const priceMin = input.priceMin?.trim();
  if (priceMin && validReserveHousingPrice(priceMin)) result.priceMin = priceMin;
  const priceMax = input.priceMax?.trim();
  if (priceMax && validReserveHousingPrice(priceMax)) result.priceMax = priceMax;
  return Object.keys(result).length > 0 ? result : undefined;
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
  operationId?: string;
  filters?: Record<string, string | boolean>;
}): Record<string, unknown> {
  return {
    ...(input.operationId ? { operationId: input.operationId } : {}),
    targetType: input.targetType,
    ids: input.ids,
    ...(input.oldSalesmanMemberId ? { oldSalesmanMemberId: input.oldSalesmanMemberId } : {}),
    newSalesmanMemberId: input.newSalesmanMemberId,
    ...(input.newFollowerMemberId ? { newFollowerMemberId: input.newFollowerMemberId } : {}),
    ...(input.filters && Object.keys(input.filters).length > 0 ? { filters: input.filters } : {}),
  };
}

/** 契约 `BatchTransferCrmSalesmanSchema.ids` 最多 200；超过时必须拆成多个请求，不能整批被拒。 */
export const BATCH_SALESMAN_MAX_IDS = 200;

export function chunkBatchSalesmanIds(ids: string[], size = BATCH_SALESMAN_MAX_IDS): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size));
  }
  return chunks;
}

export type VerifyBatchTransferResponseResult =
  | { ok: true; updatedIds: string[]; skippedIds: string[] }
  | { ok: false; error: string };

/**
 * 必须以服务端返回的可核实 `updatedIds` 区分成功与确认跳过；
 * 缺少 `updatedIds`、存在批外/重复 ID 或与 `updatedCount` 不一致时，绝不按请求顺序猜测。
 */
export function verifyBatchTransferResponse(
  batchIds: string[],
  data: { updatedCount?: unknown; updatedIds?: unknown } | undefined,
): VerifyBatchTransferResponseResult {
  if (!data || typeof data.updatedCount !== 'number' || !Number.isInteger(data.updatedCount)) {
    return { ok: false, error: '批量修改业务员返回结果缺少有效更新数量，已保留待确认状态，请重试确认' };
  }
  if (data.updatedCount < 0 || data.updatedCount > batchIds.length) {
    return { ok: false, error: '批量修改业务员返回更新数量超出当前批次范围，已保留待确认状态，请重试确认' };
  }
  if (!Array.isArray(data.updatedIds)) {
    return { ok: false, error: '批量修改业务员返回结果缺少可核实的 updatedIds，已保留待确认状态，请重试确认' };
  }
  const batchIdSet = new Set(batchIds);
  const seen = new Set<string>();
  const updatedIds: string[] = [];
  for (const id of data.updatedIds) {
    if (typeof id !== 'string' || !batchIdSet.has(id) || seen.has(id)) {
      return { ok: false, error: '批量修改业务员返回结果包含非法或重复的房源 ID，已保留待确认状态，请重试确认' };
    }
    seen.add(id);
    updatedIds.push(id);
  }
  if (updatedIds.length !== data.updatedCount) {
    return { ok: false, error: '批量修改业务员返回 updatedIds 与 updatedCount 不一致，已保留待确认状态，请重试确认' };
  }
  const skippedIds = batchIds.filter((id) => !seen.has(id));
  return { ok: true, updatedIds, skippedIds };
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

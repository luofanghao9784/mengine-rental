import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  AUTH_CODES,
  ERROR_CODES,
  RESERVE_CUSTOMER_BUY_EXPORT_HEADERS,
  RESERVE_CUSTOMER_BUY_HOUSE_TYPE_OPTIONS,
  RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS,
  RESERVE_CUSTOMER_DEFAULT_DATA_SOURCE,
  RESERVE_CUSTOMER_EXPORT_HEADERS,
  RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS,
  RESERVE_CUSTOMER_MIXED_EXPORT_HEADERS,
  RESERVE_CUSTOMER_PAYMENT_METHOD_OPTIONS,
  RESERVE_CUSTOMER_STATE_LABELS,
  asReserveCustomerBuyLayoutRooms,
  RESERVE_HOUSING_LAYOUT_FILTER_PATTERN,
  asReserveCustomerLayoutRooms,
  formatReserveCustomerLayoutLabel,
  formatReserveCustomerPurposeLabel,
  formatReserveCustomerRentTypeLabel,
  formatReserveCustomerShanghaiDate,
  formatReserveCustomerSourceLabel,
  isContactDisplayPlaceholder,
  isReserveCustomerStateAllowedForDemandKind,
  normalizeReserveCustomerStorageCompareValue,
  reserveCustomerCreateHasForbiddenStorage,
  reserveCustomerPhoneUpdateError,
  reserveCustomerSurnameCreateError,
  reserveCustomerSurnameUpdateError,
  reserveCustomerUpdateForbidsCentralizedTransition,
  reserveCustomerUpdateHasForbiddenStorage,
  UNSUPPORTED_PHONE_UPDATE_MESSAGE,
  type CreateReserveCustomerRequest,
  type ReserveCustomerListSummary,
  type ReserveHousingBatchTransferFilters,
  type ReserveHousingQftFields,
  type UpdateReserveCustomerRequest,
} from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import {
  decryptPii,
  encryptPii,
  evaluateFieldPermissions,
  hmacBlindIndex,
  isMaskedPlaceholder,
  maskPhone,
  REDACTED_MONEY,
  redactMoney,
  toMoneyStr,
} from '@mengine/domain-rules';
import { loadActiveTenantSession, loadTenantContext } from '../../common/auth.guards';
import { DomainHttpException } from '../../common/http-envelope';
import { assertNoContactDisplayPlaceholder, assertWritableContactName, assertWritablePhone } from '../../common/zod-validation.pipe';
import {
  isUnrestrictedScope,
  resolveAllowedGroupIds,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { buildReserveCustomerScopeWhere } from '../../common/reserve-customer-scope';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import {
  lockReserveProtectPolicyExclusive,
  lockReserveProtectPolicyShared,
} from '../../common/reserve-protect-lock';
import type { TenantContext } from '../../common/tenant.context';
import {
  assertWorkStoreWritable,
  defaultWorkStoreId,
  workStoreWhere,
  workStoresInContext,
} from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { buildQftExcelBuffer } from '../../common/excel.util';
import {
  assertFocusAddHousingPermission,
  canAccessCoreField,
  loadCoreFieldAccessContext,
} from '../property/property-registration.service';
import {
  eligibleReserveCustomerAssignee,
  lockReserveCustomerAssignees,
  lockReserveCustomerTransfer,
  reserveCustomerTransferOptions,
} from './reserve-customer-transfer';
import {
  reserveCustomerMoreFilterConditions,
  reserveCustomerNotFollowedCondition,
  type ReserveCustomerMoreFilterQuery,
} from './reserve-customer-filters';

function reserveCustomerPhone(raw: string, value = normalizeReserveCustomerStorageCompareValue(raw)) {
  const hash = hmacBlindIndex(value);
  // 旧版只 trim：保留原输入的哈希仅供查询，锁和写入始终使用规范化哈希。
  const legacyValue = raw.trim();
  const lookupHashes = value ? [hash] : [];
  if (!value || value !== legacyValue) lookupHashes.push(hmacBlindIndex(legacyValue));
  return { value, hash, lookupHashes, legacyValue };
}

/** 近 N 个月（含本月）的 YYYY-MM 键，按时间升序。 */
function recentMonthKeys(count: number, now = new Date()): string[] {
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

function toMonthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** 户型列：N室N厅N卫N厨；四项全空时返回空串，导出里显示为空单元格。 */
function formatLayout(row: {
  layoutRooms: number | null;
  layoutHalls: number | null;
  layoutBaths: number | null;
  layoutKitchens: number | null;
}): string {
  const parts: string[] = [];
  if (row.layoutRooms != null) parts.push(`${row.layoutRooms}室`);
  if (row.layoutHalls != null) parts.push(`${row.layoutHalls}厅`);
  if (row.layoutBaths != null) parts.push(`${row.layoutBaths}卫`);
  if (row.layoutKitchens != null) parts.push(`${row.layoutKitchens}厨`);
  return parts.join('');
}

/** 储备房源业主底价属于房东侧价格，复用「房东租金」开关与核心字段 purchasePrice。 */
const RESERVE_HOUSING_PRICE_FLAG = 'viewHouseJoePrice';
const RESERVE_HOUSING_PRICE_CORE_KEY = 'purchasePrice';

/** 托管信息里的押金属于房东押金，复用房源登记的「房东押金」开关与核心字段 houseDeposit。 */
const RESERVE_HOUSING_DEPOSIT_FLAG = 'viewHouseDepositMoney';
const RESERVE_HOUSING_DEPOSIT_CORE_KEY = 'houseDeposit';

const HOUSING_BATCH_ACTION = 'CRM_RESERVE_HOUSING_BATCH_SALESMAN';
const RESERVE_HOUSING_CONVERTED_EVENT = 'reserve_housing.converted';

const RESERVE_HOUSING_DETAIL_KEYS = [
  'layoutComment',
  'lighting',
  'noise',
  'communityFacilities',
  'busStation',
  'subwayStation',
] as const;

const RESERVE_HOUSING_TRUSTEESHIP_KEYS = [
  'renovationCost',
  'furnitureCost',
  'marketSituation',
  'tenantGroup',
  'estimatedProfit',
  'trusteeshipYears',
  'totalRentFreeDays',
  'deposit',
  'evaluationPrice',
] as const;

/** 旧系统装修值 → batch-E 展示原文；筛选值与旧值、展示值双向兼容。 */
const RESERVE_HOUSING_RENOVATION_VARIANTS: Record<string, string[]> = {
  毛坯房: ['毛坯'],
  简装房: ['简装'],
  改装房: ['改装'],
  精装房: ['精装'],
};
const RESERVE_HOUSING_RENOVATION_DISPLAY_BY_LEGACY = Object.fromEntries(
  Object.entries(RESERVE_HOUSING_RENOVATION_VARIANTS).flatMap(([display, legacies]) =>
    legacies.map((legacy) => [legacy, display]),
  ),
) as Record<string, string>;

function formalHousingDecoration(renovationState: string | null) {
  const housingType = RESERVE_HOUSING_RENOVATION_DISPLAY_BY_LEGACY[renovationState ?? ''] ?? renovationState;
  switch (housingType) {
    case '精装房': return { housingType, decorationStateCode: 'FINE' };
    case '简装房': return { housingType, decorationStateCode: 'SIMPLE' };
    case '毛坯房': return { housingType, decorationStateCode: 'ROUGH' };
    // 正式侧只有「改装房」房屋类型，装修状态 NEW 表示「新装待配置」。
    case '改装房': return { housingType, decorationStateCode: null };
    default: return { housingType: null, decorationStateCode: null };
  }
}

function parseReserveHousingFloor(floorNo: string | null): number | null {
  const value = floorNo?.trim();
  if (!value) return null;
  const match = /^(-?\d+)[层楼]?$/.exec(value);
  const floorNumber = match ? Number(match[1]) : NaN;
  // Housing 和 Room 的楼层列都是 PostgreSQL integer。
  if (!Number.isInteger(floorNumber) || floorNumber < -2_147_483_648 || floorNumber > 2_147_483_647) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '储备楼层无法转为有效整数，请修改楼层后再转正');
  }
  return floorNumber;
}

/** 旧系统来源码 → batch-E 展示原文；同一展示值可能对应多个旧码（小程序）。 */
const RESERVE_HOUSING_SOURCE_VARIANTS: Record<string, string[]> = {
  '58同城': ['58'],
  小程序: ['mini_program', 'miniapp'],
  公众号: ['official_account'],
  中介介绍: ['intermediary'],
  朋友或熟人介绍: ['friend_referral'],
  网上联系: ['online'],
  自己主动上门: ['walk_in'],
  // 旧系统遗留的来源码 `other` 在列表里显示为「其他渠道」；按展示值筛选也要命中旧行。
  其他渠道: ['other'],
};
const RESERVE_HOUSING_SOURCE_DISPLAY_BY_LEGACY = Object.fromEntries(
  Object.entries(RESERVE_HOUSING_SOURCE_VARIANTS).flatMap(([display, legacies]) =>
    legacies.map((legacy) => [legacy, display]),
  ),
) as Record<string, string>;

/** 报价筛选只接受真正的金额；`.`、`1..2`、字母等输入在列表 / 导出共用入口直接 400。 */
const RESERVE_HOUSING_PRICE_INPUT_PATTERN = /^\d+(\.\d{1,2})?$/;

function parseReserveHousingPriceBound(value: string | undefined, label: string): Prisma.Decimal | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (!RESERVE_HOUSING_PRICE_INPUT_PATTERN.test(trimmed)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${label}格式不正确，请输入数字金额（最多两位小数）`,
    );
  }
  return new Prisma.Decimal(trimmed);
}

/** 录入 / 操作日期只接受真正的日历日；`2026-02-30`、字母等直接 400，不能构造成 Invalid Date。 */
const RESERVE_HOUSING_DATE_INPUT_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseReserveHousingDateBound(value: string | undefined, label: string): Date | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const date = RESERVE_HOUSING_DATE_INPUT_PATTERN.test(trimmed)
    ? new Date(`${trimmed}T00:00:00.000Z`)
    : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== trimmed) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${label}格式不正确，请使用 YYYY-MM-DD 的合法日期`,
    );
  }
  return date;
}

/** 在任何查询之前校验日期，避免非法字符串拖到 Prisma 才变成 Invalid Date / 500。 */
function assertReserveHousingDateFilters(filters: {
  createdFrom?: string;
  createdTo?: string;
  operatedFrom?: string;
  operatedTo?: string;
}): void {
  parseReserveHousingDateBound(filters.createdFrom, '录入开始日期');
  parseReserveHousingDateBound(filters.createdTo, '录入结束日期');
  parseReserveHousingDateBound(filters.operatedFrom, '操作开始日期');
  parseReserveHousingDateBound(filters.operatedTo, '操作结束日期');
}

/** 筛选入参可能是展示原文，也可能是旧码；两种写法都要命中同一组库值。 */
function reserveHousingFilterVariants(
  value: string,
  displayByLegacy: Record<string, string>,
  variantsByDisplay: Record<string, string[]>,
): string[] {
  const display = displayByLegacy[value] ?? value;
  return Array.from(new Set([value, display, ...(variantsByDisplay[display] ?? [])]));
}

export interface ReserveHousingListFilters {
  plateType?: string;
  auditStatus?: string;
  businessType?: string;
  storeId?: string;
  groupId?: string;
  doorNumber?: string;
  onlyMine?: boolean;
  /** 「我的房源」= 业务员或跟进人是当前用户；单独传入以保持列表 / 导出共用条件。 */
  onlyMineMemberId?: string;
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
}

export interface ReserveHousingOperationLogFilters {
  storeId?: string;
  propertyAddress?: string;
  doorNumber?: string;
  operatedFrom?: string;
  operatedTo?: string;
  action?: string;
}

/** 储备房源 Excel 导出的列头，与列表列序一致（spec:240）。 */
export const RESERVE_HOUSING_EXPORT_HEADERS = [
  '店面',
  '区域',
  '物业地址',
  '商圈',
  '门牌号',
  '户型',
  '建筑面积',
  '装修情况',
  '业主姓氏',
  '业主报价（元）',
  '来源渠道',
  '业务员',
  '录入日期',
  '录入人员',
  '钥匙',
  '跟进人',
  '房源状态',
] as const;

export interface ReserveCustomerListFilters extends ReserveCustomerMoreFilterQuery {
  demandKind?: string;
  purposeCode?: string;
  groupId?: string;
  clientSurname?: string;
  phone?: string;
  onlyMine?: boolean;
  publicOrPrivate?: number;
  clientState?: string;
  urgencyLevel?: string;
  demandTypeCode?: string;
  salesmanMemberId?: string;
  storeId?: string;
}

const RESERVE_CUSTOMER_ORDER = [
  { createdAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.ReserveCustomerOrderByWithRelationInput[];
const RESERVE_CUSTOMER_EXPORT_LIMIT = 5000;

interface BatchTransferWorkScopeSnapshot {
  mode: string;
  cityId: string | null;
  storeId: string | null;
  dataRange: string;
  groupId: string | null;
  isSuperManager: boolean;
  allowedStoreIds: string[] | null;
  // 11391e6 只保存了以上字段。
  primaryScopeMode?: 'ALL' | 'SELF_RELATED';
  primaryVisibleStoreIds?: string[] | null;
  canSeeStoreGroupIds?: string[];
  allowedGroupIds?: string[];
  workStoreIds?: string[] | null;
}

interface BatchTransferScopeRecord {
  storeId: string;
  groupId: string | null;
  plateType?: string;
  publicOrPrivate?: number;
  salesmanMemberId: string | null;
  followerMemberId: string | null;
  businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  creatorMemberId?: string | null;
}

type ReserveHousingFilterField = 'purchasePrice' | 'landlordPhone';
type ReserveHousingFieldContext = { enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> };
type ReserveHousingFilterScopes = Partial<Record<ReserveHousingFilterField, BatchTransferScopeRecord[]>>;
const RESERVE_HOUSING_BUSINESS_TYPES = ['CENTRALIZED', 'WHOLE', 'JOINT'] as const;

interface BatchTransferReceipt {
  requestHash: string;
  ids: string[];
  updatedCount: number;
  oldSalesmanMemberId?: string | null;
  newSalesmanMemberId?: string;
  newFollowerMemberId?: string | null;
  workScope?: BatchTransferWorkScopeSnapshot;
  scopeRecords?: BatchTransferScopeRecord[];
  filterScopeRecords?: ReserveHousingFilterScopes;
  /**
   * 首次提交时实际使用的字段规则指纹（公司核心字段 + 职位核心权限 + 报价/电话开关）。
   * 职位编辑或批量授权会刷新 positionRole.updatedAt，但可见范围变化不应丢掉字段规则未变的证据；
   * 反过来，权限事务先开始、时间戳早于回执时，也不能用当前规则解释历史命中。
   */
  fieldPolicyHash?: string;
}

function parseReserveHousingLayoutFilter(
  layout: string | undefined,
  strict: boolean,
): { layoutRooms: number; layoutHalls: number } | null {
  const trimmed = layout?.trim();
  if (!trimmed) return null;
  const match = RESERVE_HOUSING_LAYOUT_FILTER_PATTERN.exec(trimmed);
  if (match) {
    const layoutRooms = Number(match[1]);
    const layoutHalls = Number(match[2]);
    if ([layoutRooms, layoutHalls].every((count) => Number.isInteger(count) && count >= 0 && count <= 20)) {
      return { layoutRooms, layoutHalls };
    }
  }
  if (strict) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '户型筛选请使用“N室N厅”（例如 2室1厅），室数和厅数须在 0–20 之间',
    );
  }
  return null;
}

function buildBatchWorkScope(tenant: TenantContext): BatchTransferWorkScopeSnapshot {
  const ctx = tenant.workContextOptions?.context;
  const allowed = resolveAllowedStoreIds(tenant);
  const unrestricted = isUnrestrictedScope(tenant);
  const primaryVisible = unrestricted
    ? null
    : Array.from(new Set(tenant.primaryVisibleStoreIds ?? allowed ?? [])).sort();
  const canSeeGroups = Array.isArray(tenant.visibleRangePolicy?.canSeeStoreGroupIds)
    ? Array.from(new Set(tenant.visibleRangePolicy.canSeeStoreGroupIds)).sort()
    : [];
  const allowedGroups = resolveAllowedGroupIds(tenant).sort();
  const workStoreIds = tenant.workContextOptions
    ? Array.from(new Set(workStoresInContext(tenant.workContextOptions).map((store) => store.id))).sort()
    : null;
  return {
    mode: ctx ? ctx.workScopeMode : 'DEFAULT',
    cityId: ctx ? ctx.currentWorkCityId : null,
    storeId: ctx ? ctx.currentWorkStoreId : tenant.storeId,
    dataRange: tenant.dataRange,
    groupId: tenant.groupId ?? null,
    isSuperManager: tenant.isSuperManager,
    primaryScopeMode: tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED' ? 'SELF_RELATED' : 'ALL',
    allowedStoreIds: allowed === null ? null : [...allowed].sort(),
    primaryVisibleStoreIds: primaryVisible,
    canSeeStoreGroupIds: canSeeGroups,
    allowedGroupIds: allowedGroups,
    workStoreIds,
  };
}

function isSameReceiptWorkScope(tenant: TenantContext, previous: BatchTransferWorkScopeSnapshot | undefined): boolean {
  if (!previous?.dataRange) return false;
  const current = buildBatchWorkScope(tenant);
  return (Object.keys(previous) as Array<keyof BatchTransferWorkScopeSnapshot>).every(
    (key) => JSON.stringify(previous[key]) === JSON.stringify(current[key]),
  );
}

function isBatchTargetAuthorizedByTenant(
  tenant: TenantContext,
  target: 'HOUSING' | 'CUSTOMER',
  record: BatchTransferScopeRecord,
): boolean {
  if (tenant.workContextOptions && tenant.workContextOptions.context.workScopeMode !== 'COMPANY') {
    const contextStores = workStoresInContext(tenant.workContextOptions);
    if (!contextStores.some((store) => store.id === record.storeId)) {
      return false;
    }
  }
  if (isUnrestrictedScope(tenant)) return true;

  const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant) ?? [];
  const visibleGroups = tenant.primaryVisibleStoreIds
    ? (tenant.visibleRangePolicy?.canSeeStoreGroupIds ?? [])
    : [];
  const inStoreScope =
    allowedStores.includes(record.storeId) ||
    (record.groupId !== null && visibleGroups.includes(record.groupId));
  if (!inStoreScope) return false;

  const isSelfRelated =
    target === 'HOUSING'
      ? record.plateType === 'PUBLIC' ||
        record.salesmanMemberId === tenant.memberId ||
        record.followerMemberId === tenant.memberId
      : record.publicOrPrivate === 2 ||
        record.salesmanMemberId === tenant.memberId ||
        record.followerMemberId === tenant.memberId;

  if (tenant.dataRange === 'SELF') return isSelfRelated;
  if (tenant.dataRange === 'GROUP') {
    const allowedGroups = resolveAllowedGroupIds(tenant);
    return (record.groupId !== null && allowedGroups.includes(record.groupId)) || isSelfRelated;
  }
  if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
    return isSelfRelated;
  }
  return true;
}

function collapseBatchTransferScopeRecords(
  target: 'HOUSING' | 'CUSTOMER',
  rows: Array<BatchTransferScopeRecord>,
): BatchTransferScopeRecord[] {
  const seen = new Set<string>();
  const records: BatchTransferScopeRecord[] = [];
  for (const row of rows) {
    const record: BatchTransferScopeRecord = {
      storeId: row.storeId,
      groupId: row.groupId ?? null,
      ...(target === 'HOUSING'
        ? { plateType: row.plateType }
        : { publicOrPrivate: row.publicOrPrivate }),
      salesmanMemberId: row.salesmanMemberId ?? null,
      followerMemberId: row.followerMemberId ?? null,
      ...(row.businessType ? { businessType: row.businessType, creatorMemberId: row.creatorMemberId } : {}),
    };
    const signature = [
      record.storeId,
      record.groupId ?? '',
      record.plateType ?? '',
      record.publicOrPrivate ?? '',
      record.salesmanMemberId ?? '',
      record.followerMemberId ?? '',
      record.businessType ?? '',
      record.creatorMemberId ?? '',
    ].join('|');
    if (seen.has(signature)) continue;
    seen.add(signature);
    records.push(record);
  }
  return records;
}

function normalizeReserveHousingTransferFilters(
  filters: ReserveHousingBatchTransferFilters | undefined,
): Record<string, string | boolean> | undefined {
  if (!filters) return undefined;
  const entries = Object.entries(filters)
    .filter(([, value]) => {
      if (value === undefined) return false;
      if (typeof value === 'boolean') return value === true;
      return value.trim() !== '';
    })
    .map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries);
}

function matchesHousingReceiptFilters(
  record: BatchTransferScopeRecord,
  memberId: string,
  filters: ReserveHousingBatchTransferFilters,
): boolean {
  return (!filters.salesmanMemberId || record.salesmanMemberId === filters.salesmanMemberId.toLowerCase()) &&
    (!filters.onlyMine || record.salesmanMemberId === memberId || record.followerMemberId === memberId) &&
    (!filters.storeId || record.storeId === filters.storeId.toLowerCase()) &&
    (!filters.groupId || record.groupId === filters.groupId.toLowerCase()) &&
    (!filters.plateType || record.plateType === filters.plateType) &&
    (!filters.businessType || !record.businessType || record.businessType === filters.businessType);
}

// 未指定原业务员时，null 代表所有非本人的取值。归属权限只区分是否为本人。
function possibleHousingAssignments(original: BatchTransferScopeRecord, memberId: string): BatchTransferScopeRecord[] {
  const possibilities = [original, { ...original, followerMemberId: memberId }];
  if (!original.salesmanMemberId) {
    possibilities.push(
      { ...original, salesmanMemberId: memberId },
      { ...original, salesmanMemberId: memberId, followerMemberId: memberId },
    );
  }
  return possibilities;
}

@Injectable()
export class CrmService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private buildReserveHousingScopeWhere(
    tenant: TenantContext,
    mode: 'READ' | 'WRITE' = 'READ',
  ): Prisma.ReserveHousingWhereInput {
    return { AND: [workStoreWhere(tenant), this.buildReserveHousingScopeConditions(tenant, mode)] };
  }

  private buildReserveHousingScopeConditions(
    tenant: TenantContext,
    mode: 'READ' | 'WRITE' = 'READ',
  ): Prisma.ReserveHousingWhereInput {
    if (isUnrestrictedScope(tenant)) return { deletedAt: null };
    const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant)!;
    const storeFilter: Prisma.StringFilter<'ReserveHousing'> =
      allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };
    const visibleGroups = tenant.primaryVisibleStoreIds ? tenant.visibleRangePolicy.canSeeStoreGroupIds : [];
    const storeScope = visibleGroups.length > 0
      ? { OR: [{ storeId: storeFilter }, { groupId: { in: visibleGroups } }] }
      : { storeId: storeFilter };
    const selfOr: Prisma.ReserveHousingWhereInput[] = [
      { plateType: 'PUBLIC' },
      { salesmanMemberId: tenant.memberId },
      { followerMemberId: tenant.memberId },
    ];
    // 需求第 7 项补的是原录入人对已移交本店私盘的读取可见性；编辑、批量改派、删除和取消审批必须单独受写范围约束。
    const readOr = mode === 'READ' ? [...selfOr, { creatorMemberId: tenant.memberId }] : selfOr;
    if (tenant.dataRange === 'SELF') {
      return { deletedAt: null, AND: [storeScope, { OR: readOr }] };
    }
    if (tenant.dataRange === 'GROUP') {
      const allowedGroups = resolveAllowedGroupIds(tenant);
      return {
        deletedAt: null,
        AND: [storeScope, { OR: [...(allowedGroups.length > 0 ? [{ groupId: { in: allowedGroups } }] : []), ...selfOr] }],
      };
    }
    if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return { deletedAt: null, AND: [storeScope, { OR: readOr }] };
    }
    return { deletedAt: null, ...storeScope };
  }

  private async assertReserveHousingInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = this.buildReserveHousingScopeWhere(tenant, 'READ');
    const found = await tx.reserveHousing.findFirst({
      where: { AND: [scopeWhere, { id }] },
      select: { id: true },
    });
    if (!found) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
    }
  }

  private async assertReserveHousingWritable(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
    forbiddenMessage = '仅原录入人无权修改或删除已移交的私盘',
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const writeScope = this.buildReserveHousingScopeWhere(tenant, 'WRITE');
    const writable = await tx.reserveHousing.findFirst({
      where: { AND: [writeScope, { id }] },
      select: { id: true },
    });
    if (writable) return;
    const readScope = this.buildReserveHousingScopeWhere(tenant, 'READ');
    const readable = await tx.reserveHousing.findFirst({
      where: { AND: [readScope, { id }] },
      select: { id: true },
    });
    if (readable) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, forbiddenMessage);
    }
    throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
  }

  private async assertReserveCustomerInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = buildReserveCustomerScopeWhere(tenant);
    const found = await tx.reserveCustomer.findFirst({
      where: { AND: [scopeWhere, { id }] },
      select: { id: true },
    });
    if (!found) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
    }
  }

  private prependFollowUpLog(
    existingLogs: unknown,
    note: string | undefined,
    actorName: string,
  ): Record<string, unknown>[] | undefined {
    const trimmed = note?.trim();
    if (!trimmed) return undefined;
    const prev = Array.isArray(existingLogs) ? (existingLogs as Record<string, unknown>[]) : [];
    return [
      {
        id: randomUUID(),
        content: trimmed,
        actorName: actorName || '系统用户',
        createdAt: new Date().toISOString(),
      },
      ...prev,
    ];
  }

  /**
   * 业主底价可见性里与行无关的那部分：字段开关 + 公司 / 职位核心字段配置。
   * 列表与导出会一次查询处理多行，所以先取一次，行级只比较业务员 / 跟进人。
   *
   * `isCreator` 固定为 false：创建人绕过对本字段是否生效需要老板确认口径，
   * 在确认之前不放开，避免和现有「房东价格」判断不一致。
   */
  private async loadReserveHousingPriceContext(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
  ): Promise<{ enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> }> {
    const perms = evaluateFieldPermissions(tenant);
    if (perms[RESERVE_HOUSING_PRICE_FLAG] !== true) {
      return { enabled: false, coreCtx: { companyCoreConfig: {} as never, positionCorePerms: {} as never } };
    }
    const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
    return { enabled: true, coreCtx };
  }

  /** 行级判定：用已加载的上下文，只比较业务员 / 跟进人，不再查库。 */
  private isReserveHousingPriceVisibleForRow(
    tenant: TenantContext,
    ctx: { enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> },
    row: { businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT'; salesmanMemberId: string | null; followerMemberId: string | null },
  ): boolean {
    if (tenant.isSuperManager) return true;
    if (!ctx.enabled) return false;
    return canAccessCoreField(tenant, ctx.coreCtx, row.businessType, 'LANDLORD', RESERVE_HOUSING_PRICE_CORE_KEY, {
      isCreator: false,
      isSalesman: row.salesmanMemberId === tenant.memberId,
      isButler: row.followerMemberId === tenant.memberId,
    });
  }

  /**
   * 将房东字段权限转成可参与筛选的行范围。null 表示没有任何行授予该字段权限。
   */
  private buildReserveHousingFieldVisibilityWhere(
    tenant: TenantContext,
    ctx: { enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> },
    field: 'purchasePrice' | 'landlordPhone',
  ): Prisma.ReserveHousingWhereInput | null {
    if (tenant.isSuperManager) return {};
    if (!ctx.enabled) return null;
    const visibleClauses: Prisma.ReserveHousingWhereInput[] = [];
    for (const businessType of RESERVE_HOUSING_BUSINESS_TYPES) {
      const companySlice = ctx.coreCtx.companyCoreConfig[businessType];
      const posSlice = ctx.coreCtx.positionCorePerms[businessType];
      // 公司未把该字段标为受保护，或职位明确授予：该业务类型所有行都可见。
      if (!companySlice.landlordFields[field]) {
        visibleClauses.push({ businessType });
        continue;
      }
      if (posSlice.landlordFields[field] === true) {
        visibleClauses.push({ businessType });
        continue;
      }
      if (field === 'landlordPhone' && companySlice.creatorSelfBypass && posSlice.creatorSelfBypass) {
        visibleClauses.push({ businessType, creatorMemberId: tenant.memberId });
      }
      if (companySlice.salesmanSelfBypass && posSlice.salesmanSelfBypass) {
        // 显式要求非空：`NOT (… AND salesman_member_id = ?)` 在业务员为空时是 UNKNOWN，
        // 会把未分配房源从列表 / 总数 / 导出一起漏掉。加上 IS NOT NULL 后，空归属只会
        // 落入「不可见报价」分支，仍按其它筛选项保留并显示 ***。
        visibleClauses.push({
          businessType,
          salesmanMemberId: { equals: tenant.memberId, not: null },
        });
      }
      if (companySlice.butlerSelfBypass && posSlice.butlerSelfBypass) {
        visibleClauses.push({
          businessType,
          followerMemberId: { equals: tenant.memberId, not: null },
        });
      }
    }
    return visibleClauses.length > 0 ? { OR: visibleClauses } : null;
  }

  /**
   * 报价区间条件：只对调用者有权看价的行生效；看不到报价的行不参与区间判断，
   * 仍按其它筛选条件出现在列表 / 总数 / 导出里。这样无权者无法借区间命中与否探测隐藏金额。
   */
  private buildReserveHousingPriceFilterCondition(
    tenant: TenantContext,
    ctx: { enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> },
    filters: ReserveHousingListFilters,
  ): Prisma.ReserveHousingWhereInput | null {
    const priceMin = parseReserveHousingPriceBound(filters.priceMin, '报价下限');
    const priceMax = parseReserveHousingPriceBound(filters.priceMax, '报价上限');
    if (!priceMin && !priceMax) return null;
    const priceConditions: Prisma.ReserveHousingWhereInput[] = [];
    if (priceMin) priceConditions.push({ expectedPrice: { gte: priceMin } });
    if (priceMax) priceConditions.push({ expectedPrice: { lte: priceMax } });

    const visibleWhere = this.buildReserveHousingFieldVisibilityWhere(tenant, ctx, RESERVE_HOUSING_PRICE_CORE_KEY);
    if (visibleWhere === null) return null;
    if (tenant.isSuperManager) return { AND: priceConditions };
    return {
      OR: [
        { AND: [visibleWhere, ...priceConditions] },
        { NOT: visibleWhere },
      ],
    };
  }

  /**
   * 批量移交首次写入时使用的严格报价条件：只有调用者有权看价且最新报价仍满足区间的行才允许命中。
   * 绝不使用 `NOT visibleWhere` 放行不可见报价的房源。
   */
  private buildReserveHousingStrictPriceFilterCondition(
    tenant: TenantContext,
    ctx: { enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> },
    filters: ReserveHousingListFilters,
  ): Prisma.ReserveHousingWhereInput | null {
    const priceMin = parseReserveHousingPriceBound(filters.priceMin, '报价下限');
    const priceMax = parseReserveHousingPriceBound(filters.priceMax, '报价上限');
    if (priceMin && priceMax && priceMin.gt(priceMax)) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '报价下限不能高于上限');
    }
    if (!priceMin && !priceMax) return null;
    const priceConditions: Prisma.ReserveHousingWhereInput[] = [];
    if (priceMin) priceConditions.push({ expectedPrice: { gte: priceMin } });
    if (priceMax) priceConditions.push({ expectedPrice: { lte: priceMax } });

    const visibleWhere = this.buildReserveHousingFieldVisibilityWhere(tenant, ctx, RESERVE_HOUSING_PRICE_CORE_KEY);
    if (visibleWhere === null) return { id: { in: [] } };
    if (tenant.isSuperManager) return { AND: priceConditions };
    return { AND: [visibleWhere, ...priceConditions] };
  }

  /** 业主底价可见性：房东价格开关 + 核心字段 purchasePrice，超管直接可见。 */
  private async resolveReserveHousingPriceVisible(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    row: { businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT'; salesmanMemberId: string | null; followerMemberId: string | null },
  ): Promise<boolean> {
    const ctx = await this.loadReserveHousingPriceContext(tx, tenant);
    return this.isReserveHousingPriceVisibleForRow(tenant, ctx, row);
  }

  /** 托管押金可见性里与行无关的那部分：开关为真时才需要核心字段配置。 */
  private async loadReserveHousingDepositContext(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
  ): Promise<{ enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> }> {
    const perms = evaluateFieldPermissions(tenant);
    if (perms[RESERVE_HOUSING_DEPOSIT_FLAG] !== true) {
      return { enabled: false, coreCtx: { companyCoreConfig: {} as never, positionCorePerms: {} as never } };
    }
    const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
    return { enabled: true, coreCtx };
  }

  private isReserveHousingDepositVisibleForRow(
    tenant: TenantContext,
    ctx: { enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> },
    row: { businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT'; salesmanMemberId: string | null; followerMemberId: string | null },
  ): boolean {
    if (tenant.isSuperManager) return true;
    if (!ctx.enabled) return false;
    return canAccessCoreField(tenant, ctx.coreCtx, row.businessType, 'LANDLORD', RESERVE_HOUSING_DEPOSIT_CORE_KEY, {
      isCreator: false,
      isSalesman: row.salesmanMemberId === tenant.memberId,
      isButler: row.followerMemberId === tenant.memberId,
    });
  }

  private async resolveReserveHousingDepositVisible(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    row: { businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT'; salesmanMemberId: string | null; followerMemberId: string | null },
  ): Promise<boolean> {
    const ctx = await this.loadReserveHousingDepositContext(tx, tenant);
    return this.isReserveHousingDepositVisibleForRow(tenant, ctx, row);
  }

  /**
   * B1 兜底：看不到业主底价的人不能改这个字段（带 null 也算改）。
   * 前端在占位回显时已经不传该键；这里再拦一次，防止直接调接口把真值清掉或改掉。
   */
  private assertCanWriteReserveHousingPrice(
    tenant: TenantContext,
    priceVisible: boolean,
    input: { expectedPrice?: string | null },
  ): void {
    if (tenant.isSuperManager) return;
    if (input.expectedPrice === undefined) return;
    if (priceVisible) return;
    throw new DomainHttpException(
      HttpStatus.FORBIDDEN,
      ERROR_CODES.FORBIDDEN,
      '无权修改业主底价：当前角色看不到该字段，请留空以沿用原值',
    );
  }

  /** 行级脱敏后的业主底价。不可见时返回 '***'，可见且为空时返回 null。 */
  private redactReserveHousingPrice(price: Prisma.Decimal | null, visible: boolean): string | null {
    return redactMoney(price, visible);
  }

  /**
   * 托管押金也必须走字段级读写保护：看不到 `viewHouseDepositMoney` / 核心字段
   * `houseDeposit` 时，既不能读到真值，也不能通过整块 JSON PATCH 改掉或清空。
   * 只保护押金这一个键，装修改造、预估利润、评估价不因本次修复扩大权限范围。
   */
  private assertCanWriteReserveHousingDeposit(
    tenant: TenantContext,
    depositVisible: boolean,
    input: { trusteeshipInfo?: Record<string, unknown> | null },
  ): void {
    if (tenant.isSuperManager) return;
    const info = input.trusteeshipInfo;
    if (info == null || typeof info !== 'object') return;
    if (!Object.prototype.hasOwnProperty.call(info, 'deposit')) return;
    if (depositVisible) return;
    throw new DomainHttpException(
      HttpStatus.FORBIDDEN,
      ERROR_CODES.FORBIDDEN,
      '无权修改托管押金：当前角色看不到该字段，请保留原值',
    );
  }

  /**
   * 托管信息里只遮蔽押金，其余键保持原样。
   * 无权者即使旧行根本没有 deposit 键，也必须回显 `***`：前端据此锁定输入框，
   * 不能因为没有该键就误判为「可以填写」。
   */
  private serializeTrusteeshipInfo(
    value: Prisma.JsonValue | null,
    depositVisible: boolean,
  ): Record<string, unknown> | null {
    const info =
      value && typeof value === 'object' && !Array.isArray(value)
        ? { ...(value as Record<string, unknown>) }
        : {};
    if (!depositVisible) {
      info.deposit = REDACTED_MONEY;
      return info;
    }
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private serializeReserveHousingRow(
    r: Prisma.ReserveHousingGetPayload<{ include: { store: { select: { storeName: true } } } }>,
    priceVisible: boolean,
    depositVisible: boolean,
  ) {
    return {
      id: r.id,
      storeId: r.storeId,
      storeName: r.store.storeName,
      businessType: r.businessType,
      plateType: r.plateType,
      auditStatus: r.auditStatus,
      groupId: r.groupId ?? null,
      propertyAddress: r.propertyAddress,
      propertyCommunityId: r.propertyCommunityId,
      areaName: r.areaName ?? null,
      businessAreaName: r.businessAreaName ?? null,
      doorNumber: r.doorNumber ?? null,
      layoutRooms: r.layoutRooms ?? null,
      layoutHalls: r.layoutHalls ?? null,
      layoutBaths: r.layoutBaths ?? null,
      layoutKitchens: r.layoutKitchens ?? null,
      buildingArea: r.buildingArea ? toMoneyStr(r.buildingArea) : null,
      innerArea: r.innerArea ? toMoneyStr(r.innerArea) : null,
      buildingNo: r.buildingNo ?? null,
      floorNo: r.floorNo ?? null,
      unitNo: r.unitNo ?? null,
      suitableTypes: Array.isArray(r.suitableTypes) ? (r.suitableTypes as string[]) : null,
      expectedPayment: r.expectedPayment ?? null,
      entrustType: r.entrustType ?? null,
      keyNote: r.keyNote ?? null,
      ownerSalutation: r.ownerSalutation ?? null,
      detailInfo: r.detailInfo && typeof r.detailInfo === 'object' ? r.detailInfo : null,
      trusteeshipInfo: this.serializeTrusteeshipInfo(r.trusteeshipInfo, depositVisible),
      remark: r.remark ?? null,
      housingStatus: r.housingStatus ?? null,
      ownerSurname: r.ownerSurname,
      // 只出掩码，响应里永远不出现 ownerPhoneEncrypted。
      ownerPhoneMasked: r.ownerPhoneMasked,
      sourceChannelCode: r.sourceChannelCode,
      renovationState: r.renovationState,
      expectedPrice: this.redactReserveHousingPrice(r.expectedPrice, priceVisible),
      salesmanMemberId: r.salesmanMemberId ?? null,
      followerMemberId: r.followerMemberId ?? null,
      creatorMemberId: r.creatorMemberId ?? null,
      followUpAt: r.followUpAt?.toISOString() ?? null,
      followUpLogs: Array.isArray(r.followUpLogs) ? r.followUpLogs : [],
      createdAt: r.createdAt.toISOString(),
    };
  }

  /** 把入参里的新列折成 Prisma 写入片段；未传的键完全不出现在结果里，避免把旧值写成 null。 */
  private buildReserveHousingQftData(
    input: ReserveHousingQftFields,
    existing?: { detailInfo: Prisma.JsonValue | null; trusteeshipInfo: Prisma.JsonValue | null },
  ): Prisma.ReserveHousingUncheckedUpdateInput {
    const data: Prisma.ReserveHousingUncheckedUpdateInput = {};
    if (input.areaName !== undefined) data.areaName = input.areaName;
    if (input.businessAreaName !== undefined) data.businessAreaName = input.businessAreaName;
    if (input.doorNumber !== undefined) data.doorNumber = input.doorNumber;
    if (input.layoutRooms !== undefined) data.layoutRooms = input.layoutRooms;
    if (input.layoutHalls !== undefined) data.layoutHalls = input.layoutHalls;
    if (input.layoutBaths !== undefined) data.layoutBaths = input.layoutBaths;
    if (input.layoutKitchens !== undefined) data.layoutKitchens = input.layoutKitchens;
    if (input.buildingArea !== undefined) data.buildingArea = input.buildingArea;
    if (input.innerArea !== undefined) data.innerArea = input.innerArea;
    if (input.buildingNo !== undefined) data.buildingNo = input.buildingNo;
    if (input.floorNo !== undefined) data.floorNo = input.floorNo;
    if (input.unitNo !== undefined) data.unitNo = input.unitNo;
    if (input.suitableTypes !== undefined) {
      data.suitableTypes = input.suitableTypes === null ? Prisma.DbNull : (input.suitableTypes as Prisma.InputJsonValue);
    }
    if (input.expectedPayment !== undefined) data.expectedPayment = input.expectedPayment;
    if (input.entrustType !== undefined) data.entrustType = input.entrustType;
    if (input.keyNote !== undefined) data.keyNote = input.keyNote;
    if (input.ownerSalutation !== undefined) data.ownerSalutation = input.ownerSalutation;
    if (input.detailInfo !== undefined) {
      data.detailInfo = this.mergeReserveHousingDetailInfo(existing?.detailInfo ?? null, input.detailInfo);
    }
    if (input.trusteeshipInfo !== undefined) {
      data.trusteeshipInfo = this.mergeReserveHousingTrusteeshipInfo(
        existing?.trusteeshipInfo ?? null,
        input.trusteeshipInfo,
      );
    }
    if (input.remark !== undefined) data.remark = input.remark;
    if (input.housingStatus !== undefined) data.housingStatus = input.housingStatus;
    return data;
  }

  /**
   * 详细信息按键合并，不整包覆盖。未展示的历史键（如 ventilation / squareness）
   * 必须原样保留；旧客户端提交的历史键也照原样落回。
   */
  private mergeReserveHousingDetailInfo(
    existingValue: Prisma.JsonValue | null,
    incoming: Record<string, unknown> | null,
  ): Prisma.InputJsonValue | typeof Prisma.DbNull {
    const existing =
      existingValue && typeof existingValue === 'object' && !Array.isArray(existingValue)
        ? { ...(existingValue as Record<string, unknown>) }
        : {};
    if (incoming === null) {
      // 清空表单里展示的六个键及回显来源 squareness；其他无关历史键（如 ventilation）保留。
      for (const key of RESERVE_HOUSING_DETAIL_KEYS) delete existing[key];
      delete existing.squareness;
    } else {
      for (const [key, value] of Object.entries(incoming)) {
        if (value === undefined) continue;
        if (value === null) {
          delete existing[key];
          if (key === 'layoutComment' && incoming.squareness === undefined) delete existing.squareness;
        } else {
          existing[key] = value;
        }
      }
    }
    return Object.keys(existing).length > 0 ? (existing as Prisma.InputJsonValue) : Prisma.DbNull;
  }

  /**
   * 托管信息按键合并，避免一位管理员保存时用整包 JSON 回滚另一位刚改的托管信息。
   * `deposit` 的写权限已在上层单独鉴权；这里只负责保留未提交的键。
   */
  private mergeReserveHousingTrusteeshipInfo(
    existingValue: Prisma.JsonValue | null,
    incoming: Record<string, unknown> | null,
  ): Prisma.InputJsonValue | typeof Prisma.DbNull {
    const existing =
      existingValue && typeof existingValue === 'object' && !Array.isArray(existingValue)
        ? { ...(existingValue as Record<string, unknown>) }
        : {};
    if (incoming === null) {
      for (const key of RESERVE_HOUSING_TRUSTEESHIP_KEYS) {
        if (key === 'deposit') continue;
        delete existing[key];
      }
    } else {
      for (const [key, value] of Object.entries(incoming)) {
        if (value === undefined) continue;
        if (value === null) delete existing[key];
        else existing[key] = value;
      }
    }
    return Object.keys(existing).length > 0 ? (existing as Prisma.InputJsonValue) : Prisma.DbNull;
  }

  /**
   * 拒绝把掩码写回真值字段：底价 '***'、电话掩码（如 138****0000）都返回 400。
   * 房源电话显式传空串或 null 表示清空，省略则保留原号。
   */
  private assertNoMaskedWriteBack(
    input: {
      expectedPrice?: string | null;
      ownerPhone?: string | null;
      trusteeshipInfo?: Record<string, unknown> | null;
    },
    ownerPhoneStorageValue?: string,
  ): void {
    if (
      input.expectedPrice != null &&
      (isMaskedPlaceholder(input.expectedPrice) || isContactDisplayPlaceholder(input.expectedPrice))
    ) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '业主底价为脱敏占位，不能写回；如需修改请联系有权限的人员',
      );
    }
    if (input.ownerPhone) assertWritablePhone(input.ownerPhone, ownerPhoneStorageValue);
    const deposit = input.trusteeshipInfo?.deposit;
    if (typeof deposit === 'string' && (isMaskedPlaceholder(deposit) || isContactDisplayPlaceholder(deposit))) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '托管押金为脱敏占位，不能写回；如需修改请联系有权限的人员',
      );
    }
  }

  /** 列表与导出共用的筛选条件；分页前在服务端生效，并叠加当前用户的数据范围。 */
  private buildReserveHousingFilterConditions(
    filters: ReserveHousingListFilters,
    priceWhere: Prisma.ReserveHousingWhereInput | null = null,
    strictLayout = false,
  ): Prisma.ReserveHousingWhereInput[] {
    const conditions: Prisma.ReserveHousingWhereInput[] = [];
    if (filters.plateType) conditions.push({ plateType: filters.plateType });
    if (filters.auditStatus) conditions.push({ auditStatus: filters.auditStatus as Prisma.EnumAuditGateStatusFilter });
    if (filters.businessType) conditions.push({ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter });
    if (filters.groupId) conditions.push({ groupId: filters.groupId });
    if (filters.doorNumber) {
      conditions.push({ doorNumber: { contains: filters.doorNumber, mode: Prisma.QueryMode.insensitive } });
    }
    if (filters.renovationState) {
      const variants = reserveHousingFilterVariants(
        filters.renovationState,
        RESERVE_HOUSING_RENOVATION_DISPLAY_BY_LEGACY,
        RESERVE_HOUSING_RENOVATION_VARIANTS,
      );
      conditions.push({
        renovationState: variants.length === 1 ? variants[0] : { in: variants },
      });
    }
    if (filters.sourceChannelCode) {
      const variants = reserveHousingFilterVariants(
        filters.sourceChannelCode,
        RESERVE_HOUSING_SOURCE_DISPLAY_BY_LEGACY,
        RESERVE_HOUSING_SOURCE_VARIANTS,
      );
      conditions.push({
        sourceChannelCode: variants.length === 1 ? variants[0] : { in: variants },
      });
    }
    if (filters.areaName) conditions.push({ areaName: filters.areaName });
    if (filters.salesmanMemberId) conditions.push({ salesmanMemberId: filters.salesmanMemberId });
    const parsedLayout = parseReserveHousingLayoutFilter(filters.layout, strictLayout);
    if (parsedLayout) {
      // 「1室1厅」只比较室与厅，不能用拼出来的 1室1厅0卫0厨 和选项全等。
      conditions.push(parsedLayout);
    }
    if (filters.createdFrom) {
      const from = parseReserveHousingDateBound(filters.createdFrom, '录入开始日期');
      conditions.push({ createdAt: { gte: from! } });
    }
    if (filters.createdTo) {
      const to = parseReserveHousingDateBound(filters.createdTo, '录入结束日期');
      const endOfDay = new Date(to!.getTime() + 24 * 60 * 60 * 1000 - 1);
      conditions.push({ createdAt: { lte: endOfDay } });
    }
    if (priceWhere) conditions.push(priceWhere);
    if (filters.housingStatus) conditions.push({ housingStatus: filters.housingStatus });
    if (filters.onlyMine) {
      conditions.push({ OR: [{ salesmanMemberId: filters.onlyMineMemberId ?? null }, { followerMemberId: filters.onlyMineMemberId ?? null }] });
    }
    return conditions;
  }

  private async lockTransferProperty(
    tx: Prisma.TransactionClient,
    companyId: string,
    filters?: Pick<ReserveHousingListFilters, 'propertyCommunityId' | 'propertyAddress'>,
  ) {
    let id = filters?.propertyCommunityId?.trim();
    const propertyAddress = filters?.propertyAddress?.trim();
    if (!id && propertyAddress) {
      const matches = await tx.propertyCommunity.findMany({
        where: { companyId, communityName: propertyAddress }, select: { id: true }, take: 2,
      });
      if (matches.length > 1) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR,
          '存在多个同名物业，请指定物业或勾选具体房源后再批量移交');
      }
      id = matches[0]?.id;
    }
    if (!id) return null;
    const community = await this.lockActivePropertyCommunity(tx, companyId, id);
    if (propertyAddress && propertyAddress !== community.communityName) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '物业选项与物业名称不一致');
    }
    return { id, name: community.communityName };
  }

  private async resolveReserveHousingPropertyFilter(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    filters: Pick<ReserveHousingListFilters, 'propertyCommunityId' | 'propertyAddress'>,
  ): Promise<Prisma.ReserveHousingWhereInput[]> {
    const propertyCommunityId = filters.propertyCommunityId?.trim();
    const propertyAddress = filters.propertyAddress?.trim();
    if (!propertyCommunityId) return propertyAddress ? [{ propertyAddress }] : [];
    const selected = await tx.propertyCommunity.findFirst({
      where: { id: propertyCommunityId, companyId: tenant.companyId, deletedAt: null },
      select: { cityId: true, communityName: true },
    });
    if (!selected) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选物业不存在');
    }
    if (propertyAddress && propertyAddress !== selected.communityName) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '物业选项与物业名称不一致');
    }
    return [{ OR: [
      { propertyCommunityId },
      { propertyCommunityId: null, propertyAddress: selected.communityName, store: { cityId: selected.cityId } },
    ] }];
  }

  private async reserveHousingQuery(
    tx: Prisma.TransactionClient, tenant: TenantContext, filters: ReserveHousingListFilters,
  ) {
    const priceCtx = await this.loadReserveHousingPriceContext(tx, tenant);
    const priceWhere = this.buildReserveHousingPriceFilterCondition(tenant, priceCtx, filters);
    const propertyConditions = await this.resolveReserveHousingPropertyFilter(tx, tenant, filters);
    const conditions = [
      this.buildReserveHousingScopeWhere(tenant),
      workStoreWhere(tenant, filters.storeId),
      ...propertyConditions,
      ...this.buildReserveHousingFilterConditions(filters, priceWhere, false),
    ];
    const phone = filters.ownerPhone?.replace(/\s+/g, '');
    if (phone) {
      const masked = phone.includes('*');
      conditions.push({ ownerPhoneMasked: masked ? phone : maskPhone(phone) });
      if (!masked) {
        const canSearch = tenant.isSuperManager || evaluateFieldPermissions(tenant).viewHousePhone;
        const phoneCtx = canSearch && !tenant.isSuperManager
          ? await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId) : null;
        const visibility = this.buildReserveHousingFieldVisibilityWhere(tenant, {
          enabled: Boolean(canSearch), coreCtx: phoneCtx ?? priceCtx.coreCtx,
        }, 'landlordPhone');
        conditions.push(visibility ?? { id: { in: [] } });
        // 存量房源只有随机加密的电话。先按可见范围与掩码缩小候选，再核对密文中的完整号码。
        const candidates = await tx.reserveHousing.findMany({
          where: { AND: conditions }, select: { ownerPhoneEncrypted: true },
        });
        const matches: string[] = [];
        for (const { ownerPhoneEncrypted } of candidates) {
          if (ownerPhoneEncrypted && decryptPii(ownerPhoneEncrypted).replace(/\s+/g, '') === phone) {
            matches.push(ownerPhoneEncrypted);
          }
        }
        conditions.push({ ownerPhoneEncrypted: { in: matches } });
      }
    }
    return { where: { AND: conditions }, priceCtx };
  }

  private async buildReserveHousingTransferFilterWhere(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    filters: ReserveHousingBatchTransferFilters,
    writeScope: Prisma.ReserveHousingWhereInput,
    fieldContexts: Partial<Record<ReserveHousingFilterField, ReserveHousingFieldContext>>,
    property: { id: string; name: string } | null,
  ): Promise<Prisma.ReserveHousingWhereInput> {
    assertReserveHousingDateFilters(filters);
    const priceCtx = fieldContexts.purchasePrice;
    const strictPriceWhere = priceCtx ? this.buildReserveHousingStrictPriceFilterCondition(tenant, priceCtx, filters) : null;
    const conditions: Prisma.ReserveHousingWhereInput[] = [
      writeScope,
      workStoreWhere(tenant, filters.storeId),
      ...this.buildReserveHousingFilterConditions(
        { ...filters, onlyMineMemberId: tenant.memberId },
        strictPriceWhere,
        true,
      ),
    ];
    const propertyAddress = property?.name ?? filters.propertyAddress?.trim();
    if (property || propertyAddress) {
      const unlinked = await tx.reserveHousing.findFirst({
        where: { AND: [...conditions, { propertyCommunityId: null, propertyAddress }] }, select: { id: true },
      });
      if (unlinked) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR,
          '存在同名地址未绑定物业，请勾选具体房源后再批量移交');
      }
      conditions.push(property ? { propertyCommunityId: property.id } : { id: { in: [] } });
    }
    const phone = filters.ownerPhone?.replace(/\s+/g, '');
    if (phone) {
      const masked = phone.includes('*');
      conditions.push({ ownerPhoneMasked: masked ? phone : maskPhone(phone) });
      if (!masked) {
        const phoneCtx = fieldContexts.landlordPhone;
        const visibility = phoneCtx && this.buildReserveHousingFieldVisibilityWhere(tenant, phoneCtx, 'landlordPhone');
        conditions.push(visibility ?? { id: { in: [] } });
        const candidates = await tx.reserveHousing.findMany({
          where: { AND: conditions }, select: { ownerPhoneEncrypted: true },
        });
        const matches: string[] = [];
        for (const { ownerPhoneEncrypted } of candidates) {
          if (ownerPhoneEncrypted && decryptPii(ownerPhoneEncrypted).replace(/\s+/g, '') === phone) {
            matches.push(ownerPhoneEncrypted);
          }
        }
        conditions.push({ ownerPhoneEncrypted: { in: matches } });
      }
    }
    return { AND: conditions };
  }

  private async loadBatchFilterFieldContexts(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    filters: ReserveHousingBatchTransferFilters | undefined,
  ): Promise<Partial<Record<ReserveHousingFilterField, ReserveHousingFieldContext>>> {
    const contexts: Partial<Record<ReserveHousingFilterField, ReserveHousingFieldContext>> = {};
    if (filters?.priceMin || filters?.priceMax) {
      contexts.purchasePrice = await this.loadReserveHousingPriceContext(tx, tenant);
    }
    const phone = filters?.ownerPhone?.replace(/\s+/g, '');
    if (phone && !phone.includes('*')) {
      const enabled = tenant.isSuperManager || evaluateFieldPermissions(tenant).viewHousePhone === true;
      contexts.landlordPhone = {
        enabled,
        coreCtx: enabled
          ? await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId)
          : { companyCoreConfig: {} as never, positionCorePerms: {} as never },
      };
    }
    return contexts;
  }

  private canUseBatchFilterField(
    tenant: TenantContext,
    ctx: ReserveHousingFieldContext,
    field: ReserveHousingFilterField,
    row: Pick<BatchTransferScopeRecord, 'businessType' | 'creatorMemberId' | 'salesmanMemberId' | 'followerMemberId'>,
  ): boolean {
    if (tenant.isSuperManager) return true;
    if (!ctx.enabled) return false;
    const relation = {
      isCreator: field === 'landlordPhone' && row.creatorMemberId === tenant.memberId,
      isSalesman: row.salesmanMemberId === tenant.memberId,
      isButler: row.followerMemberId === tenant.memberId,
    };
    // 旧行快照没有业态时，用它保留的归属逐个核对所有可能业态。
    const businessTypes = row.businessType ? [row.businessType] : RESERVE_HOUSING_BUSINESS_TYPES;
    return businessTypes.every((type) => canAccessCoreField(tenant, ctx.coreCtx, type, 'LANDLORD', field, relation));
  }

  async listReserveHousings(
    tenant: TenantContext,
    filters: ReserveHousingListFilters & { onlyMineMemberId?: string },
    page = 1,
    pageSize = 20,
  ) {
    assertReserveHousingDateFilters(filters);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const { where, priceCtx } = await this.reserveHousingQuery(tx, tenant, filters);

      const [items, total] = await Promise.all([
        tx.reserveHousing.findMany({
          where,
          include: { store: { select: { storeName: true } } },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.reserveHousing.count({ where }),
      ]);

      // 行级只比较业务员 / 跟进人。
      const depositCtx = await this.loadReserveHousingDepositContext(tx, tenant);
      const rows = items.map((r) =>
        this.serializeReserveHousingRow(
          r,
          this.isReserveHousingPriceVisibleForRow(tenant, priceCtx, r),
          this.isReserveHousingDepositVisibleForRow(tenant, depositCtx, r),
        ),
      );

      return { items: rows, total };
    });
  }

  /**
   * 批量改派候选与页脚分项统计：与列表使用同一套作用域 / 筛选 / 报价可见口径，
   * 但不受分页限制。前端不能再用当前页 `items` 代替全量匹配结果。
   */
  async summarizeReserveHousings(
    tenant: TenantContext,
    filters: ReserveHousingListFilters & { onlyMineMemberId?: string },
  ) {
    assertReserveHousingDateFilters(filters);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const { where, priceCtx } = await this.reserveHousingQuery(tx, tenant, filters);
      const rows = await tx.reserveHousing.findMany({
        where,
        select: { id: true, salesmanMemberId: true, followerMemberId: true, businessType: true, plateType: true, auditStatus: true, propertyCommunityId: true },
        orderBy: { createdAt: 'desc' },
      });
      const plateTypeCounts = { PRIVATE: 0, PUBLIC: 0 };
      const auditStatusCounts = { PENDING: 0, APPROVED: 0 };
      for (const row of rows) {
        if (row.plateType === 'PRIVATE' || row.plateType === 'PUBLIC') plateTypeCounts[row.plateType] += 1;
        if (row.auditStatus === 'PENDING' || row.auditStatus === 'APPROVED') auditStatusCounts[row.auditStatus] += 1;
      }
      // 原业务员候选不能只看在职名单：历史归属人可能已离职或停用，仍要能显示姓名并选中。
      const salesmanIds = Array.from(
        new Set(rows.map((row) => row.salesmanMemberId).filter((id): id is string => Boolean(id))),
      );
      const salesmen = salesmanIds.length
        ? await tx.companyMember.findMany({
            where: { companyId: tenant.companyId, id: { in: salesmanIds } },
            select: { id: true, displayName: true },
          })
        : [];
      const salesmanName = new Map(salesmen.map((member) => [member.id, member.displayName]));
      return {
        items: rows.map((row) => ({
          id: row.id,
          salesmanMemberId: row.salesmanMemberId ?? null,
          salesmanName: row.salesmanMemberId ? salesmanName.get(row.salesmanMemberId) ?? null : null,
          plateType: row.plateType,
          propertyCommunityId: row.propertyCommunityId,
          ...(filters.priceMin || filters.priceMax ? {
            matchesVisiblePrice: this.isReserveHousingPriceVisibleForRow(tenant, priceCtx, row),
          } : {}),
        })),
        total: rows.length,
        plateTypeCounts,
        auditStatusCounts,
      };
    });
  }

  async verifyReserveHousingTransferCandidates(
    requestTenant: TenantContext,
    { ids, filters, oldSalesmanMemberId }: {
      ids: string[];
      filters?: ReserveHousingBatchTransferFilters;
      oldSalesmanMemberId?: string;
    },
  ) {
    return this.prisma.withTenant(requestTenant.companyId, async (tx) => {
      const property = await this.lockTransferProperty(tx, requestTenant.companyId, filters);
      const { tenant, fieldContexts } = await this.loadHousingBatchPermissions(requestTenant, filters);
      const writeScope = this.buildReserveHousingScopeWhere(tenant, 'WRITE');
      const where = filters
        ? await this.buildReserveHousingTransferFilterWhere(tx, tenant, filters, writeScope, fieldContexts, property)
        : writeScope;
      const items = await tx.reserveHousing.findMany({
        where: { AND: [where, { id: { in: ids }, salesmanMemberId: oldSalesmanMemberId }] },
        select: { id: true },
      });
      return { items };
    });
  }

  async getReserveHousingDetail(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const row = await tx.reserveHousing.findFirst({
        where: { id, deletedAt: null },
        include: { store: { select: { storeName: true } } },
      });
      if (!row) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, row.id);
      return this.serializeReserveHousingRow(
        row,
        await this.resolveReserveHousingPriceVisible(tx, tenant, row),
        await this.resolveReserveHousingDepositVisible(tx, tenant, row),
      );
    });
  }

  /** 导出与列表同口径、同遮蔽：行集与列表用同一套作用域和筛选，金额走同一个脱敏判定。 */
  async exportReserveHousingsXlsx(
    tenant: TenantContext,
    filters: ReserveHousingListFilters & { onlyMineMemberId?: string },
  ): Promise<Buffer> {
    assertReserveHousingDateFilters(filters);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const { where, priceCtx } = await this.reserveHousingQuery(tx, tenant, filters);

      const rows = await tx.reserveHousing.findMany({
        where,
        include: { store: { select: { storeName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 5000,
      });

      const memberIds = Array.from(
        new Set(
          rows
            .flatMap((r) => [r.creatorMemberId, r.salesmanMemberId, r.followerMemberId])
            .filter((v): v is string => Boolean(v)),
        ),
      );
      const members = memberIds.length
        ? await tx.companyMember.findMany({ where: { id: { in: memberIds } }, select: { id: true, displayName: true } })
        : [];
      const memberName = new Map(members.map((m) => [m.id, m.displayName]));

      // 同列表：整份导出的权限上下文只查一次（已在上方加载）。
      const matrix: Array<Array<string | number>> = [];
      for (const r of rows) {
        const priceVisible = this.isReserveHousingPriceVisibleForRow(tenant, priceCtx, r);
        matrix.push([
          r.store.storeName,
          r.areaName ?? '',
          r.propertyAddress,
          r.businessAreaName ?? '',
          r.doorNumber ?? '',
          formatLayout(r),
          r.buildingArea ? toMoneyStr(r.buildingArea) : '',
          r.renovationState ?? '',
          r.ownerSurname ?? '',
          this.redactReserveHousingPrice(r.expectedPrice, priceVisible) ?? '',
          r.sourceChannelCode ?? '',
          r.salesmanMemberId ? memberName.get(r.salesmanMemberId) ?? '' : '',
          r.createdAt.toISOString().slice(0, 10),
          r.creatorMemberId ? memberName.get(r.creatorMemberId) ?? '' : '',
          r.keyNote ?? '',
          r.followerMemberId ? memberName.get(r.followerMemberId) ?? '' : '',
          r.housingStatus ?? '',
        ]);
      }

      return buildQftExcelBuffer([...RESERVE_HOUSING_EXPORT_HEADERS], matrix);
    });
  }

  /**
   * 生产写入形态的批量改派日志：`entityId` 是目标员工，房源 ID 在 `afterState.ids`。
   * 可见范围与地址 / 门牌筛选必须按这个形态匹配，不能只看 entityId。
   */
  private async findReserveHousingBatchLogIds(
    tx: Prisma.TransactionClient,
    housingIds: string[],
  ): Promise<string[]> {
    if (housingIds.length === 0) return [];
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT l."id"::text AS "id"
      FROM "financial_audit_logs" AS l
      WHERE l."entity_type" = 'ReserveHousing'
        AND l."action_code" = ${HOUSING_BATCH_ACTION}
        AND jsonb_typeof(l."after_state"->'ids') = 'array'
        -- 只有 updatedCount 与 ids 长度完全一致时，才能证明 ids 就是实际更新成功的集合；
        -- 历史日志的 ids 可能是提交的全部 ID，含未命中的他店 ID，不能按交集放行。
        AND l."after_state"->'updatedCount' = to_jsonb(
          CASE WHEN jsonb_typeof(l."after_state"->'ids') = 'array'
            THEN jsonb_array_length(l."after_state"->'ids')
          END
        )
        AND EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(l."after_state"->'ids') = 'array'
              THEN l."after_state"->'ids'
              ELSE '[]'::jsonb
            END
          ) AS housing_id
          WHERE housing_id = ANY(${housingIds}::text[])
        )
    `);
    return rows.map((r) => r.id);
  }

  /**
   * 储备房源操作日志：只读本模块实体的审计流水，并收口到当前用户的数据范围。
   * 单店用户不应看到其他店的「操作人 / 动作 / 时间」；批量改派日志必须按
   * `afterState.ids` 里的房源是否在本店范围内判断，不能因为目标员工在本店就放行。
   */
  async listReserveHousingOperationLogs(
    tenant: TenantContext,
    filters: ReserveHousingOperationLogFilters = {},
    page = 1,
    pageSize = 20,
  ) {
    assertReserveHousingDateFilters(filters);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const and: Prisma.FinancialAuditLogWhereInput[] = [
        { entityType: { in: ['ReserveHousing', 'Housing'] } },
        { actionCode: { startsWith: 'CRM_RESERVE_HOUSING' } },
      ];

      let targetHousingIds: string[] | null = null;
      // 公司级角色切到单店 / 同城后，工作范围仍会收窄；不能只看角色身份就跳过房源范围条件。
      if (!isUnrestrictedScope(tenant) || workStoreWhere(tenant).storeId !== undefined) {
        targetHousingIds = (
          await tx.reserveHousing.findMany({
            where: this.buildReserveHousingScopeWhere(tenant),
            select: { id: true },
          })
        ).map((r) => r.id);
      }

      if (filters.action) and.push({ actionCode: filters.action });
      if (filters.operatedFrom) {
        and.push({ createdAt: { gte: parseReserveHousingDateBound(filters.operatedFrom, '操作开始日期')! } });
      }
      if (filters.operatedTo) {
        const to = parseReserveHousingDateBound(filters.operatedTo, '操作结束日期')!;
        and.push({ createdAt: { lte: new Date(to.getTime() + 24 * 60 * 60 * 1000 - 1) } });
      }
      if (filters.storeId || filters.propertyAddress || filters.doorNumber) {
        const matchingRows = await tx.reserveHousing.findMany({
          where: {
            AND: [
              this.buildReserveHousingScopeWhere(tenant),
              ...(filters.storeId ? [{ storeId: filters.storeId }] : []),
              ...(filters.propertyAddress
                ? [{ propertyAddress: filters.propertyAddress }]
                : []),
              ...(filters.doorNumber
                ? [{ doorNumber: { contains: filters.doorNumber, mode: Prisma.QueryMode.insensitive } }]
                : []),
            ],
          },
          select: { id: true },
        });
        targetHousingIds = matchingRows.map((r) => r.id);
      }

      if (targetHousingIds !== null) {
        if (targetHousingIds.length === 0) {
          and.push({ id: { in: [] } });
        } else {
          const batchLogIds = await this.findReserveHousingBatchLogIds(tx, targetHousingIds);
          and.push({
            OR: [
              {
                entityType: 'ReserveHousing',
                NOT: { actionCode: { startsWith: 'CRM_RESERVE_HOUSING_BATCH_' } },
                entityId: { in: targetHousingIds },
              },
              { id: { in: batchLogIds } },
            ],
          });
        }
      }

      const where: Prisma.FinancialAuditLogWhereInput = { AND: and };
      const [rows, total] = await Promise.all([
        tx.financialAuditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.financialAuditLog.count({ where }),
      ]);
      const memberIds = Array.from(new Set(rows.map((r) => r.actorMemberId).filter((v): v is string => Boolean(v))));
      const members = memberIds.length
        ? await tx.companyMember.findMany({ where: { id: { in: memberIds } }, select: { id: true, displayName: true } })
        : [];
      const nameMap = new Map(members.map((m) => [m.id, m.displayName]));
      return {
        items: rows.map((r) => ({
          id: r.id,
          actionCode: r.actionCode,
          entityType: r.entityType,
          entityId: r.entityId,
          operatorName: r.actorMemberId ? nameMap.get(r.actorMemberId) ?? '系统' : '系统',
          operatedAt: r.createdAt.toISOString(),
          summary: (r.afterState as { summary?: string } | null)?.summary ?? null,
        })),
        total,
      };
    });
  }

  /** 只锁定工作范围内的员工。共享锁与人事调店、停用的 UPDATE 互斥，直到改派提交。 */
  private async lockAssignableMembers(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    memberIds: string[],
  ) {
    const ids = [...new Set(memberIds)];
    const allowedStores = resolveAllowedStoreIds(tenant);
    const storeScope = allowedStores === null ? Prisma.empty : Prisma.sql`
      AND ("store_id" = ANY(${allowedStores}::uuid[]) OR "id" = ${tenant.memberId}::uuid)`;
    const members = await tx.$queryRaw<Array<{ id: string; storeId: string; assignable: boolean }>>`
      SELECT "id", "store_id" AS "storeId", ("employment_status" IN ('ACTIVE', 'PROBATION') AND NOT "is_disabled") AS assignable
      FROM "company_members"
      WHERE "company_id" = ${tenant.companyId}::uuid AND "id" = ANY(${ids}::uuid[]) ${storeScope}
      ORDER BY "id" FOR SHARE
    `;
    if (members.length !== ids.length) {
      const companyCount = allowedStores === null ? members.length : await tx.companyMember.count({
        where: { companyId: tenant.companyId, id: { in: ids } },
      });
      if (companyCount !== ids.length) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选业务员或跟进人不存在');
      }
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '所选业务员或跟进人超出当前数据权限范围');
    }
    if (members.some((member) => !member.assignable)) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '所选业务员或跟进人不可用');
    }
    return members;
  }

  private assertAssignableMemberScope(tenant: TenantContext, members: { id: string; storeId: string }[]) {
    const stores = resolveAllowedStoreIds(tenant);
    if (stores && members.some((member) => member.id !== tenant.memberId && !stores.includes(member.storeId))) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '所选业务员或跟进人超出当前数据权限范围');
    }
  }

  /** 区域筛选候选：来自当前权限范围内的全部房源，独立于列表分页，不能只从当前页提取。 */
  async listReserveHousingAreaOptions(tenant: TenantContext): Promise<string[]> {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rows = await tx.reserveHousing.findMany({
        where: this.buildReserveHousingScopeWhere(tenant),
        select: { areaName: true },
        distinct: ['areaName'],
        orderBy: { areaName: 'asc' },
      });
      return rows
        .map((row) => row.areaName)
        .filter((name): name is string => Boolean(name && name.trim()));
    });
  }

  /** 业务员下拉：只要员工可见范围内、可读房源的人就能取，不再依赖需 system:org:manage 的员工管理接口。 */
  async listReserveHousingSalesmen(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 与当前工作范围相交的门店集合；公司角色切到单店后同样只能列出本店员工。
      // 仅有分组权限时集合可能为空，此时仍要保留当前登录人（第 142 条：本人始终可选）。
      const allowedStores = resolveAllowedStoreIds(tenant);
      const members = await tx.companyMember.findMany({
        where: {
          companyId: tenant.companyId,
          employmentStatus: { in: ['ACTIVE', 'PROBATION'] },
          isDisabled: false,
          // 自己始终可选：跨店工作时默认业务员仍是登录人，不能因此变成「无业务员可选」。
          ...(allowedStores
            ? { OR: [{ storeId: { in: allowedStores } }, { id: tenant.memberId }] }
            : {}),
        },
        select: { id: true, displayName: true, store: { select: { storeName: true } } },
        orderBy: [{ displayName: 'asc' }],
      });
      return members.map((m) => ({ id: m.id, displayName: m.displayName, storeName: m.store.storeName }));
    });
  }

  private async lockActivePropertyCommunity(
    tx: Prisma.TransactionClient,
    companyId: string,
    communityId: string,
    storeId?: string,
  ) {
    const [community] = await tx.$queryRaw<Array<{ cityId: string; communityName: string }>>`
      SELECT "city_id" AS "cityId", "community_name" AS "communityName"
      FROM "property_communities"
      WHERE "id" = ${communityId}::uuid AND "company_id" = ${companyId}::uuid AND "deleted_at" IS NULL
      FOR SHARE
    `;
    if (!community) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选物业不存在');
    }
    if (storeId) {
      const [store] = await tx.$queryRaw<Array<{ cityId: string }>>`
        SELECT "city_id" AS "cityId"
        FROM "store_fronts"
        WHERE "id" = ${storeId}::uuid AND "company_id" = ${companyId}::uuid AND "deleted_at" IS NULL
        FOR SHARE
      `;
      if (store?.cityId !== community.cityId) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '所选物业与所属门店的城市不一致');
      }
    }
    return community;
  }

  async createReserveHousing(
    tenant: TenantContext,
    input: {
      storeId?: string;
      groupId?: string | null;
      businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      plateType: 'PRIVATE' | 'PUBLIC';
      propertyAddress: string;
      propertyCommunityId?: string;
      ownerSurname?: string | null;
      ownerPhone?: string | null;
      sourceChannelCode?: string | null;
      renovationState?: string | null;
      expectedPrice?: string | null;
      salesmanMemberId?: string | null;
    } & ReserveHousingQftFields,
  ) {
    this.assertNoMaskedWriteBack(input);
    assertNoContactDisplayPlaceholder(input.ownerSurname, '业主姓氏');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const storeId = input.storeId ?? defaultWorkStoreId(tenant);
      assertWorkStoreWritable(tenant, storeId, '所属门店不存在或超出数据权限范围');
      const store = await tx.storeFront.findFirst({ where: { id: storeId, deletedAt: null }, select: { id: true } });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标门店不存在');
      }
      if (input.groupId && !(await tx.storeGroup.findFirst({
        where: { id: input.groupId, storeId, deletedAt: null }, select: { id: true },
      }))) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选门店下的关联分组不存在');
      }
      const salesmanMemberId = input.salesmanMemberId ?? tenant.memberId;
      await this.lockAssignableMembers(tx, tenant, [salesmanMemberId]);
      const community = input.propertyCommunityId
        ? await this.lockActivePropertyCommunity(tx, tenant.companyId, input.propertyCommunityId, storeId)
        : null;
      const qftData = this.buildReserveHousingQftData(input);
      const created = await tx.reserveHousing.create({
        data: {
          companyId: tenant.companyId,
          storeId,
          groupId: input.groupId ?? (storeId === tenant.storeId ? tenant.groupId : null),
          businessType: input.businessType,
          plateType: input.plateType,
          auditStatus: 'PENDING',
          propertyAddress: community?.communityName ?? input.propertyAddress,
          propertyCommunityId: input.propertyCommunityId,
          ownerSurname: input.ownerSurname ?? null,
          ownerPhoneEncrypted: input.ownerPhone ? encryptPii(input.ownerPhone) : null,
          ownerPhoneMasked: input.ownerPhone ? maskPhone(input.ownerPhone) : null,
          sourceChannelCode: input.sourceChannelCode ?? null,
          renovationState: input.renovationState ?? null,
          expectedPrice: input.expectedPrice ?? null,
          salesmanMemberId,
          followerMemberId: tenant.memberId,
          creatorMemberId: tenant.memberId,
          followUpAt: new Date(),
          ...qftData,
        } as Prisma.ReserveHousingUncheckedCreateInput,
        include: { store: { select: { storeName: true } } },
      });

      const createdRow = {
        id: created.id,
        storeId: created.storeId,
        storeName: created.store.storeName,
        businessType: created.businessType,
        plateType: created.plateType,
        auditStatus: created.auditStatus,
        propertyAddress: created.propertyAddress,
        propertyCommunityId: created.propertyCommunityId,
        ownerSurname: created.ownerSurname,
        ownerPhoneMasked: created.ownerPhoneMasked,
        expectedPrice: this.redactReserveHousingPrice(
          created.expectedPrice,
          await this.resolveReserveHousingPriceVisible(tx, tenant, created),
        ),
      };
      return createdRow;
    });
  }

  /**
   * 编辑前先锁行再读，押金 / 详细信息等 JSON 键必须基于「写入当下」的库值按键合并。
   * 先查快照再整列更新会在并发时把另一位管理员刚写入的押金或详情键回滚成旧值。
   */
  private async lockReserveHousingRowForUpdate(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
    options: {
      salesmanMemberId?: string | null;
      forbiddenMessage?: string;
      conflictMessage?: string;
    } = {},
  ) {
    const forbiddenMessage = options.forbiddenMessage ?? '仅原录入人无权修改已移交的私盘';
    const conflictMessage = options.conflictMessage ?? '房源归属已变更，请刷新后再编辑';
    const where = { AND: [this.buildReserveHousingScopeWhere(tenant, 'WRITE'), { id }] };
    // 用同一套写范围权限挑出可写行，再把这一授权所依赖的字段绑定到锁语句；仅可读的录入人直接 403，范围外直接 404（不占他店锁）。
    const visible = await tx.reserveHousing.findFirst({
      where,
      select: { storeId: true, groupId: true, plateType: true, salesmanMemberId: true, followerMemberId: true, creatorMemberId: true },
    });
    if (!visible) {
      await this.assertReserveHousingWritable(tx, tenant, id, forbiddenMessage);
      return null;
    }
    const recipients = options.salesmanMemberId ? await this.lockAssignableMembers(tx, tenant, [options.salesmanMemberId]) : [];
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "reserve_housings"
      WHERE "id" = ${id}::uuid AND "company_id" = ${tenant.companyId}::uuid AND "deleted_at" IS NULL
        AND "store_id" = ${visible.storeId}::uuid
        AND "group_id" IS NOT DISTINCT FROM ${visible.groupId}::uuid
        AND "plate_type" = ${visible.plateType}
        AND "salesman_member_id" IS NOT DISTINCT FROM ${visible.salesmanMemberId}::uuid
        AND "follower_member_id" IS NOT DISTINCT FROM ${visible.followerMemberId}::uuid
        AND "creator_member_id" IS NOT DISTINCT FROM ${visible.creatorMemberId}::uuid
      FOR UPDATE
    `;
    if (!locked.length) {
      if (!(await tx.reserveHousing.findFirst({ where, select: { id: true } }))) {
        await this.assertReserveHousingWritable(tx, tenant, id, forbiddenMessage);
        return null;
      }
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, conflictMessage);
    }
    const row = await tx.reserveHousing.findFirst({
      where,
      include: { store: { select: { storeName: true } } },
    });
    return row && { ...row, recipients };
  }

  async updateReserveHousing(
    requestTenant: TenantContext,
    id: string,
    input: {
      businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      propertyAddress?: string;
      propertyCommunityId?: string | null;
      ownerSurname?: string | null;
      ownerPhone?: string | null;
      sourceChannelCode?: string | null;
      renovationState?: string | null;
      expectedPrice?: string | null;
      plateType?: 'PRIVATE' | 'PUBLIC';
      followUpNow?: boolean;
      followUpNote?: string;
      salesmanMemberId?: string | null;
    } & ReserveHousingQftFields,
  ) {
    this.assertNoMaskedWriteBack(input, input.ownerPhone ?? undefined);
    assertWritableContactName(input.ownerSurname, '业主姓氏');
    return this.prisma.withTenant(requestTenant.companyId, async (tx) => {
      const existing = await this.lockReserveHousingRowForUpdate(tx, requestTenant, id, {
        salesmanMemberId: input.salesmanMemberId,
      });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      const community = input.propertyCommunityId
        ? await this.lockActivePropertyCommunity(tx, requestTenant.companyId, input.propertyCommunityId, existing.storeId)
        : null;
      const { tenant, priceCtx } = await this.readHousingPermissions(requestTenant, [AUTH_CODES.LEASE_HOUSING_WRITE],
        async (snapshot, tenant) => {
          this.assertAssignableMemberScope(tenant, existing.recipients);
          if (!isBatchTargetAuthorizedByTenant(tenant, 'HOUSING', existing)) {
            throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '当前无权编辑该房源');
          }
          const priceCtx = await this.loadReserveHousingPriceContext(snapshot, tenant);
          this.assertCanWriteReserveHousingPrice(tenant, this.isReserveHousingPriceVisibleForRow(tenant, priceCtx, existing), input);
          this.assertCanWriteReserveHousingDeposit(tenant, await this.resolveReserveHousingDepositVisible(snapshot, tenant, existing), input);
          return { tenant, priceCtx };
        });
      const nextLogs = this.prependFollowUpLog(existing.followUpLogs, input.followUpNote, tenant.displayName);
      const qftData = this.buildReserveHousingQftData(input, existing);
      const propertyAddress = community?.communityName ?? input.propertyAddress;
      const propertyCommunityId = input.propertyCommunityId !== undefined
        ? input.propertyCommunityId
        : propertyAddress !== undefined && propertyAddress !== existing.propertyAddress ? null : undefined;

      const updated = await tx.reserveHousing.update({
        where: { id },
        data: {
          ...(input.businessType !== undefined ? { businessType: input.businessType } : {}),
          ...(propertyAddress !== undefined ? { propertyAddress } : {}),
          ...(propertyCommunityId !== undefined ? { propertyCommunityId } : {}),
          ...(input.plateType !== undefined ? { plateType: input.plateType } : {}),
          ...(input.ownerSurname !== undefined ? { ownerSurname: input.ownerSurname } : {}),
          ...(input.salesmanMemberId !== undefined ? { salesmanMemberId: input.salesmanMemberId } : {}),
          ...(input.ownerPhone !== undefined
            ? input.ownerPhone
              ? { ownerPhoneEncrypted: encryptPii(input.ownerPhone), ownerPhoneMasked: maskPhone(input.ownerPhone) }
              : { ownerPhoneEncrypted: null, ownerPhoneMasked: null }
            : {}),
          ...(input.sourceChannelCode !== undefined ? { sourceChannelCode: input.sourceChannelCode } : {}),
          ...(input.renovationState !== undefined ? { renovationState: input.renovationState } : {}),
          ...(input.expectedPrice !== undefined ? { expectedPrice: input.expectedPrice } : {}),
          ...qftData,
          ...(nextLogs ? { followUpLogs: nextLogs as Prisma.InputJsonValue, followUpAt: new Date() } : {}),
          ...(!nextLogs && input.followUpNow ? { followUpAt: new Date() } : {}),
        },
      });
      // 写后按最新归属重新核对写范围：SELF 用户若在同一次编辑中把房源交给别人，
      // 更新后的行已经不在自己写范围内，不能再借更新响应带回报价等业务数据。
      await this.assertReserveHousingWritable(tx, tenant, updated.id, '无权把房源交给超出可写范围的归属后继续返回数据');
      return {
        id: updated.id,
        businessType: updated.businessType,
        propertyAddress: updated.propertyAddress,
        plateType: updated.plateType,
        auditStatus: updated.auditStatus,
        renovationState: updated.renovationState,
        expectedPrice: this.redactReserveHousingPrice(
          updated.expectedPrice,
          this.isReserveHousingPriceVisibleForRow(tenant, priceCtx, updated),
        ),
        followUpAt: updated.followUpAt?.toISOString() ?? null,
        followUpLogs: Array.isArray(updated.followUpLogs) ? updated.followUpLogs : [],
      };
    });
  }


  async deleteReserveHousing(tenant: TenantContext, id: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const writeScope = this.buildReserveHousingScopeWhere(tenant, 'WRITE');
      const deleted = await tx.reserveHousing.updateMany({
        where: { AND: [writeScope, { id }] },
        data: { deletedAt: new Date() },
      });
      if (deleted.count === 0) {
        await this.assertReserveHousingWritable(tx, tenant, id, '仅原录入人无权删除已移交的私盘');
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await tx.approvalInstance.updateMany({
        where: {
          companyId: tenant.companyId,
          bizEntityType: 'ReserveHousing',
          bizEntityId: id,
          auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
        },
        data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
      });
    });
  }

  async submitReserveHousingApproval(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 在同一事务内锁定并复核储备行写范围，避免删除撤回待审单后又并发插入孤儿待审单。
      const reserve = await this.lockReserveHousingRowForUpdate(tx, tenant, id, {
        forbiddenMessage: '仅原录入人无权对已移交的私盘发起审批',
        conflictMessage: '房源归属已变更，请刷新后再发起审批',
      });
      if (!reserve) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      const approvalNo = `SP-CB-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const approval = await tx.approvalInstance.create({
        data: {
          companyId: tenant.companyId,
          approvalNo,
          bizScene: 'RESERVE_HOUSING',
          bizEntityType: 'ReserveHousing',
          bizEntityId: reserve.id,
          requiredAuthCode: 'approval:business:decide',
          storeId: reserve.storeId,
          applicantMemberId: tenant.memberId,
          auditStatus: 'PENDING',
          payloadSnapshot: {
            address: reserve.propertyAddress,
            counterpartyName: reserve.ownerSurname ?? '业主线索',
            rentPrice: reserve.expectedPrice ? toMoneyStr(reserve.expectedPrice) : '0.00',
            businessType: reserve.businessType,
          },
        },
      });
      return { approvalId: approval.id, approvalNo: approval.approvalNo, bizScene: approval.bizScene };
    });
  }

  async convertReserveHousing(
    requestTenant: TenantContext,
    id: string,
    input: {
      communityId: string;
      doorNumber: string;
      building?: string | null;
      unitName?: string | null;
      roomNumber: string;
      pricingAmount: string;
      ownerFloorPrice?: string | null;
    },
  ) {
    return this.prisma.withTenant(requestTenant.companyId, async (tx) => {
      // 转房前在同一事务内锁定并复核写范围，与并发移交 / 删除 / 并发转正互斥。
      const reserve = await this.lockReserveHousingRowForUpdate(tx, requestTenant, id, {
        forbiddenMessage: '仅原录入人无权把已移交的私盘转为正式房源',
        conflictMessage: '房源归属或状态已变更，请刷新后再转正',
      });
      if (!reserve) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      if (reserve.auditStatus !== 'APPROVED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '储备房源需先经过储备审批通过后方可转为正式房源',
        );
      }

      const communityId = input.communityId.toLowerCase();
      await this.lockActivePropertyCommunity(tx, requestTenant.companyId, communityId, reserve.storeId);
      if (reserve.propertyCommunityId && reserve.propertyCommunityId.toLowerCase() !== communityId) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.VERSION_CONFLICT,
          '所选物业与储备房源已关联的物业不一致，请刷新后再转正',
        );
      }
      const ledgers = await tx.$queryRaw<
        Array<{ id: string; totalPurchased: number; usedAmount: number; reservedAmount: number }>
      >`
        SELECT "id", "total_purchased" AS "totalPurchased", "used_amount" AS "usedAmount", "reserved_amount" AS "reservedAmount"
        FROM "tenant_quota_ledgers"
        WHERE "company_id" = ${requestTenant.companyId}::uuid AND "quota_type"::text = 'ROOM_COUNT'
        FOR UPDATE
      `;
      const tenant = await this.readHousingPermissions(requestTenant, [AUTH_CODES.LEASE_HOUSING_WRITE],
        async (snapshot, tenant) => {
          if (!isBatchTargetAuthorizedByTenant(tenant, 'HOUSING', reserve)) {
            throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '当前无权转正该房源');
          }
          this.assertCanWriteReserveHousingPrice(tenant, await this.resolveReserveHousingPriceVisible(snapshot, tenant, reserve),
            { expectedPrice: input.ownerFloorPrice ?? undefined });
          if (reserve.businessType === 'CENTRALIZED') assertFocusAddHousingPermission(tenant);
          return tenant;
        });
      const ledger = ledgers[0] ?? null;
      if (ledger && ledger.usedAmount + ledger.reservedAmount + 1 > ledger.totalPurchased) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.QUOTA_EXCEEDED, 'ROOM_COUNT quota exceeded');
      }

      const candidateGroupId = reserve.groupId ?? tenant.groupId;
      const group = candidateGroupId ? await tx.storeGroup.findFirst({
        where: { id: candidateGroupId, companyId: tenant.companyId, storeId: reserve.storeId, deletedAt: null },
        select: { id: true },
      }) : null;
      const groupId = group?.id ?? null;

      const building = input.building === undefined ? reserve.buildingNo : input.building;
      const unitName = input.unitName === undefined ? reserve.unitNo : input.unitName;
      // 储备房源允许 64 字符，正式房源的座幢和单元各最多 40 字符。
      if (Array.from(building ?? '').length > 40 || Array.from(unitName ?? '').length > 40) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '转正的座幢和单元各不能超过 40 个字符');
      }
      const layoutParts = [
        { count: reserve.layoutRooms, label: '室' },
        { count: reserve.layoutHalls, label: '厅' },
        { count: reserve.layoutKitchens, label: '厨' },
        { count: reserve.layoutBaths, label: '卫' },
      ];
      const huxing = layoutParts.filter(({ count }) => count !== null).map(({ count, label }) => `${count}${label}`).join('');
      const floorNumber = parseReserveHousingFloor(reserve.floorNo);
      const houseCode = `FY-CB-${Date.now().toString().slice(-5)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const housing = await tx.housing.create({
        data: {
          companyId: tenant.companyId,
          storeId: reserve.storeId,
          groupId,
          communityId,
          businessType: reserve.businessType,
          houseCode,
          building,
          unitName,
          doorNumber: input.doorNumber,
          floorNumber,
          huxing: huxing || null,
          bedroomCount: reserve.layoutRooms ?? undefined,
          livingRoomCount: reserve.layoutHalls ?? undefined,
          kitchenCount: reserve.layoutKitchens ?? undefined,
          bathroomCount: reserve.layoutBaths ?? undefined,
          ...formalHousingDecoration(reserve.renovationState),
          ...(reserve.ownerPhoneEncrypted ? {
            landlordPhoneEncrypted: reserve.ownerPhoneEncrypted,
            landlordPhoneMasked: reserve.ownerPhoneMasked,
            landlordPhoneHash: hmacBlindIndex(decryptPii(reserve.ownerPhoneEncrypted)),
          } : {}),
          ownerFloorPrice: input.ownerFloorPrice ?? reserve.expectedPrice ?? null,
          salesmanMemberId: reserve.salesmanMemberId ?? tenant.memberId,
          butlerMemberId: reserve.followerMemberId ?? null,
          takeoverAuditStatus: 'APPROVED',
        },
      });

      const room = await tx.room.create({
        data: {
          companyId: tenant.companyId,
          housingId: housing.id,
          storeId: reserve.storeId,
          groupId,
          businessType: reserve.businessType,
          houseCode,
          roomNumber: input.roomNumber,
          floorNumber,
          insideAreaSqm: reserve.innerArea,
          pricingAmount: input.pricingAmount,
          ownerFloorPrice: input.ownerFloorPrice ?? reserve.expectedPrice ?? null,
          salesmanMemberId: reserve.salesmanMemberId ?? tenant.memberId,
          butlerMemberId: reserve.followerMemberId ?? null,
        },
      });

      if (ledger) {
        const updatedLedger = await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: { increment: 1 }, version: { increment: 1 } },
        });
        await tx.tenantQuotaTransaction.create({
          data: {
            companyId: tenant.companyId,
            ledgerId: ledger.id,
            quotaType: 'ROOM_COUNT',
            delta: -1,
            balanceAfter: updatedLedger.totalPurchased - updatedLedger.usedAmount - updatedLedger.reservedAmount,
            bizRefType: 'Housing',
            bizRefId: housing.id,
            operatorMemberId: tenant.memberId,
            remark: `储备房源转正式房源 ${houseCode}`,
          },
        });
      }

      const softDeleted = await tx.reserveHousing.updateMany({
        where: {
          AND: [
            this.buildReserveHousingScopeWhere(tenant, 'WRITE'),
            { id: reserve.id, deletedAt: null },
          ],
        },
        data: { deletedAt: new Date() },
      });
      if (softDeleted.count !== 1) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.VERSION_CONFLICT,
          '储备房源状态已变更，请刷新后再转正',
        );
      }

      await appendOutboxEvent(tx, tenant.companyId, 'ReserveHousing', reserve.id, RESERVE_HOUSING_CONVERTED_EVENT, {
        housingId: housing.id,
        roomId: room.id,
      });

      return { housingId: housing.id, roomId: room.id, houseCode };
    });
  }

  private static readonly RESERVE_CUSTOMER_URGENCY_LABEL: Record<string, string> = {
    HIGH: '着急',
    MEDIUM: '一般',
    LOW: '不着急',
  };

  private static readonly RESERVE_CUSTOMER_STATE_LABEL: Record<string, string> = {
    FOLLOWING: '跟进中',
    BOOKED: '已预约',
    SIGNED: '已签约',
    LOST: '已流失',
    NOT_RENTED: RESERVE_CUSTOMER_STATE_LABELS.NOT_RENTED,
    RENTED: RESERVE_CUSTOMER_STATE_LABELS.RENTED,
    NOT_RENTING: RESERVE_CUSTOMER_STATE_LABELS.NOT_RENTING,
    CALL_UNANSWERED: RESERVE_CUSTOMER_STATE_LABELS.CALL_UNANSWERED,
    MOVED_JOINT: RESERVE_CUSTOMER_STATE_LABELS.MOVED_JOINT,
    MOVED_WHOLE: RESERVE_CUSTOMER_STATE_LABELS.MOVED_WHOLE,
    MOVED_CENTRALIZED: RESERVE_CUSTOMER_STATE_LABELS.MOVED_CENTRALIZED,
    NOT_BOUGHT: RESERVE_CUSTOMER_STATE_LABELS.NOT_BOUGHT,
    BOUGHT: RESERVE_CUSTOMER_STATE_LABELS.BOUGHT,
    NOT_BUYING: RESERVE_CUSTOMER_STATE_LABELS.NOT_BUYING,
  };

  private static rentScopeOf(businessType: string | null): 'WHOLE' | 'JOINT' | 'ANY' | 'CENTRALIZED' {
    if (businessType === 'WHOLE') return 'WHOLE';
    if (businessType === 'JOINT') return 'JOINT';
    if (businessType === 'CENTRALIZED') return 'CENTRALIZED';
    return 'ANY';
  }

  private static formatRange(min: Prisma.Decimal | null, max: Prisma.Decimal | null): string {
    if (!min && !max) return '';
    return `${min ? toMoneyStr(min) : ''}-${max ? toMoneyStr(max) : ''}`;
  }

  /** 电话搜索只对能看到完整电话的角色开放；其余角色一律不命中，避免按电话探测库里有没有这个客户。 */
  private buildReserveCustomerFilterConditions(
    tenant: TenantContext,
    filters: ReserveCustomerListFilters,
  ): Prisma.ReserveCustomerWhereInput[] {
    const phone = filters.phone !== undefined ? reserveCustomerPhone(filters.phone) : undefined;
    return [
      workStoreWhere(tenant, filters.storeId),
      ...(filters.demandKind ? [{ demandKind: filters.demandKind }] : []),
      ...(filters.purposeCode ? [{ purposeCode: filters.purposeCode }] : []),
      ...(filters.groupId ? [{ groupId: filters.groupId }] : []),
      ...(phone
        ? [tenant.isSuperManager ? { phoneHash: { in: phone.lookupHashes } } : { id: { in: [] as string[] } }]
        : []),
      ...(filters.publicOrPrivate ? [{ publicOrPrivate: filters.publicOrPrivate }] : []),
      ...(filters.clientState ? [{ clientState: filters.clientState }] : []),
      ...(filters.urgencyLevel ? [{ urgencyLevel: filters.urgencyLevel }] : []),
      ...(filters.demandTypeCode ? [{ demandTypeCode: filters.demandTypeCode }] : []),
      ...(filters.salesmanMemberId ? [{ salesmanMemberId: filters.salesmanMemberId }] : []),
      ...(filters.onlyMine
        ? [{ OR: [{ salesmanMemberId: tenant.memberId }, { followerMemberId: tenant.memberId }] }]
        : []),
      ...reserveCustomerMoreFilterConditions(filters),
    ];
  }

  private async loadMemberNames(tx: Prisma.TransactionClient, ids: Array<string | null | undefined>) {
    const unique = Array.from(new Set(ids.filter((v): v is string => Boolean(v))));
    const members = unique.length
      ? await tx.companyMember.findMany({ where: { id: { in: unique } }, select: { id: true, displayName: true } })
      : [];
    return new Map(members.map((m) => [m.id, m.displayName]));
  }

  private serializeReserveCustomerRow(
    c: Prisma.ReserveCustomerGetPayload<{ include: { store: { select: { storeName: true } } } }>,
    memberName: Map<string, string>,
  ) {
    const logs = Array.isArray(c.followUpLogs) ? c.followUpLogs : [];
    const layoutRooms =
      c.demandKind === 'BUY'
        ? asReserveCustomerBuyLayoutRooms(c.demandTypeCode)
        : asReserveCustomerLayoutRooms(c.demandTypeCode);
    return {
      id: c.id,
      storeId: c.storeId,
      storeName: c.store.storeName,
      groupId: c.groupId ?? null,
      demandKind: c.demandKind,
      contactType: c.contactType ?? null,
      dataSource: c.dataSource ?? RESERVE_CUSTOMER_DEFAULT_DATA_SOURCE,
      createdByMemberId: c.createdByMemberId ?? null,
      createdByName: c.createdByMemberId ? memberName.get(c.createdByMemberId) ?? null : null,
      clientSurname: c.clientSurname,
      salutation: c.salutation,
      phoneMasked: c.phoneMasked,
      seekRentAddress: c.seekRentAddress,
      businessType: c.businessType,
      rentScope: CrmService.rentScopeOf(c.businessType),
      rentTypeLabel: formatReserveCustomerRentTypeLabel(c.businessType),
      demandTypeCode: c.demandTypeCode,
      layoutRooms,
      layoutLabel:
        c.demandKind === 'BUY'
          ? layoutRooms ?? ''
          : formatReserveCustomerLayoutLabel(c.demandTypeCode, layoutRooms),
      buyHouseType: c.buyHouseType ?? null,
      buyHouseTypeLabel: c.buyHouseType ?? null,
      paymentMethod: c.paymentMethod ?? null,
      decorationDemand: c.decorationDemand ?? null,
      remark: c.remark ?? null,
      purposeCode: c.purposeCode,
      purposeLabel: formatReserveCustomerPurposeLabel(c.purposeCode),
      sourceChannelCode: c.sourceChannelCode,
      sourceChannelLabel: formatReserveCustomerSourceLabel(c.sourceChannelCode),
      minArea: c.minArea ? toMoneyStr(c.minArea) : null,
      maxArea: c.maxArea ? toMoneyStr(c.maxArea) : null,
      minMoney: c.minMoney ? toMoneyStr(c.minMoney) : null,
      maxMoney: c.maxMoney ? toMoneyStr(c.maxMoney) : null,
      urgencyLevel: c.urgencyLevel,
      clientState: c.clientState,
      publicOrPrivate: c.publicOrPrivate,
      salesmanMemberId: c.salesmanMemberId ?? null,
      salesmanName: c.salesmanMemberId ? memberName.get(c.salesmanMemberId) ?? null : null,
      followerMemberId: c.followerMemberId ?? null,
      followUpAt: c.followUpAt?.toISOString() ?? null,
      followUpCount: logs.length,
      followUpLogs: logs,
      createdAt: c.createdAt.toISOString(),
    };
  }

  private async buildReserveCustomerWhere(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    filters: ReserveCustomerListFilters,
    listIds?: string[],
  ) {
    const conditions = [buildReserveCustomerScopeWhere(tenant), ...this.buildReserveCustomerFilterConditions(tenant, filters)];
    if (listIds !== undefined) conditions.push({ id: { in: listIds } });
    if (filters.followUpCycle === '未跟进') {
      conditions.push(await reserveCustomerNotFollowedCondition(tx, tenant.companyId));
    }
    const surname = normalizeReserveCustomerStorageCompareValue(filters.clientSurname ?? '');
    if (surname) {
      // contains 使用 SQL LIKE。先按有序字面字符缩小范围，再用与写入相同的规范化精确核对旧姓氏。
      const letters = Array.from(surname, (letter) => letter.replace(/[\\%_]/g, '\\$&'));
      const direct = { contains: letters.join(''), mode: Prisma.QueryMode.insensitive };
      const matches: Prisma.ReserveCustomerWhereInput[] = [{ clientSurname: direct }];
      if (letters.length > 1) {
        const candidates = await tx.reserveCustomer.groupBy({
          by: ['clientSurname'],
          where: {
            AND: [
              ...conditions,
              { NOT: { clientSurname: direct } },
              { clientSurname: { contains: letters.join('%'), mode: Prisma.QueryMode.insensitive } },
            ],
          },
        });
        const needle = surname.toLowerCase();
        const historical = candidates.map((row) => row.clientSurname).filter((raw) =>
          normalizeReserveCustomerStorageCompareValue(raw).toLowerCase().includes(needle));
        if (historical.length) matches.push({ clientSurname: { in: historical } });
      }
      conditions.push({ OR: matches });
    }
    return { AND: conditions };
  }

  async getReserveCustomer(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const customer = await tx.reserveCustomer.findFirst({
        where: {
          AND: [
            buildReserveCustomerScopeWhere(tenant),
            { id, companyId: tenant.companyId, deletedAt: null },
          ],
        },
        include: { store: { select: { storeName: true } } },
      });
      if (!customer) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
      const memberName = await this.loadMemberNames(tx, [
        customer.createdByMemberId,
        customer.salesmanMemberId,
      ]);
      return this.serializeReserveCustomerRow(customer, memberName);
    });
  }

  async listReserveCustomers(
    tenant: TenantContext,
    filters: ReserveCustomerListFilters,
    page = 1,
    pageSize = 20,
    options?: { ids?: string[]; withSummary?: boolean },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where = await this.buildReserveCustomerWhere(tx, tenant, filters, options?.ids);

      const [items, counts] = await Promise.all([
        tx.reserveCustomer.findMany({
          where,
          include: { store: { select: { storeName: true } } },
          orderBy: RESERVE_CUSTOMER_ORDER,
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        options?.withSummary
          ? tx.reserveCustomer.groupBy({
            by: ['publicOrPrivate', 'urgencyLevel', 'clientState'],
            where,
            _count: { _all: true },
          })
          : tx.reserveCustomer.count({ where }),
      ]);

      const memberName = await this.loadMemberNames(
        tx,
        items.flatMap((c) => [c.createdByMemberId, c.salesmanMemberId]),
      );
      const rows = items.map((c) => this.serializeReserveCustomerRow(c, memberName));
      if (typeof counts === 'number') return { items: rows, total: counts };

      const summary: ReserveCustomerListSummary = { privateCount: 0, publicCount: 0, urgentCount: 0, bookedCount: 0 };
      for (const group of counts) {
        const count = group._count._all;
        if (group.publicOrPrivate === 1) summary.privateCount += count;
        else summary.publicCount += count;
        if (group.urgencyLevel === 'HIGH') summary.urgentCount += count;
        if (group.clientState === 'BOOKED') summary.bookedCount += count;
      }
      return { items: rows, total: summary.privateCount + summary.publicCount, summary };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  /** 导出与列表同口径：同一套作用域、同一套筛选、不含电话（含掩码）。 */
  async exportReserveCustomersXlsx(tenant: TenantContext, filters: ReserveCustomerListFilters) {
    const { rows, memberName, truncated } = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const matches = await tx.reserveCustomer.findMany({
        where: await this.buildReserveCustomerWhere(tx, tenant, filters),
        include: { store: { select: { storeName: true } } },
        orderBy: RESERVE_CUSTOMER_ORDER,
        take: RESERVE_CUSTOMER_EXPORT_LIMIT + 1,
      });
      const rows = matches.slice(0, RESERVE_CUSTOMER_EXPORT_LIMIT);
      const memberName = await this.loadMemberNames(
        tx,
        rows.flatMap((c) => [c.createdByMemberId, c.salesmanMemberId]),
      );
      return { rows, memberName, truncated: matches.length > RESERVE_CUSTOMER_EXPORT_LIMIT };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

    const buyExport = filters.demandKind === 'BUY';
    /** 凡未指定 demandKind，结果集可能含求购行：列头不带单位，单元格按行标注元 / 万元。 */
    const mixedExport = !filters.demandKind;
    const matrix: Array<Array<string | number>> = rows.map((c) => {
      const row = this.serializeReserveCustomerRow(c, memberName);
      const urgencyLabel = row.urgencyLevel
        ? CrmService.RESERVE_CUSTOMER_URGENCY_LABEL[row.urgencyLevel] ?? row.urgencyLevel
        : '';
      const stateLabel = CrmService.RESERVE_CUSTOMER_STATE_LABEL[row.clientState] ?? row.clientState;
      const moneyRange = CrmService.formatRange(c.minMoney, c.maxMoney);
      const moneyCell = mixedExport && moneyRange
        ? `${moneyRange} ${c.demandKind === 'BUY' ? '万元' : '元'}`
        : moneyRange;
      if (buyExport) {
        return [
          row.storeName,
          row.clientSurname,
          row.seekRentAddress ?? '',
          row.layoutLabel,
          row.buyHouseTypeLabel ?? '',
          CrmService.formatRange(c.minArea, c.maxArea),
          moneyRange,
          row.sourceChannelLabel,
          row.purposeLabel,
          row.salesmanName ?? '',
          urgencyLabel,
          row.paymentMethod ?? '',
          row.followUpCount,
          stateLabel,
          row.createdByName ?? '',
          formatReserveCustomerShanghaiDate(row.createdAt),
        ];
      }
      return [
        row.storeName,
        row.clientSurname,
        row.seekRentAddress ?? '',
        row.rentTypeLabel,
        row.layoutLabel,
        CrmService.formatRange(c.minArea, c.maxArea),
        moneyCell,
        row.sourceChannelLabel,
        row.purposeLabel,
        row.salesmanName ?? '',
        urgencyLabel,
        row.followUpCount,
        stateLabel,
        row.dataSource,
        row.createdByName ?? '',
        formatReserveCustomerShanghaiDate(row.createdAt),
      ];
    });
    const buffer = buildQftExcelBuffer(
      [
        ...(buyExport
          ? RESERVE_CUSTOMER_BUY_EXPORT_HEADERS
          : mixedExport
            ? RESERVE_CUSTOMER_MIXED_EXPORT_HEADERS
            : RESERVE_CUSTOMER_EXPORT_HEADERS),
      ],
      matrix,
    );
    return { buffer, exportedCount: matrix.length, truncated };
  }

  /**
   * 防撞单规则的读写顺序：创建 / 改号先取共享锁再读规则；管理员修改规则先取排他锁再写配置。
   * 这样同一号码的写入与开关切换不会交错：读旧配置的写入一定在开关提交前完成，
   * 开关提交后的写入才会读到新配置，避免关闭期间的空去重键与开启后的去重键同时落库。
   * 锁函数放在 common，CRM 专用入口与通用 rules 入口共用同一把键。
   */
  private async loadProtectPolicyInTx(tx: Prisma.TransactionClient, companyId: string) {
    const cfg = await tx.businessRuleConfig.findUnique({
      where: {
        companyId_scopeType_scopeId_ruleDomain_ruleKey: {
          companyId,
          scopeType: 'COMPANY',
          scopeId: companyId,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'reserve_protect_policy',
        },
      },
    });
    const payload = (cfg?.rulePayload || {}) as Partial<{
      privateProtectDays: number;
      autoReleasePublicDays: number;
      maxPrivateCustomersPerStaff: number;
      reserveHousingRequireAudit: boolean;
      preventDuplicatePhone: boolean;
    }>;
    return {
      privateProtectDays: payload.privateProtectDays ?? 15,
      autoReleasePublicDays: payload.autoReleasePublicDays ?? 30,
      maxPrivateCustomersPerStaff: payload.maxPrivateCustomersPerStaff ?? 50,
      reserveHousingRequireAudit: payload.reserveHousingRequireAudit ?? true,
      preventDuplicatePhone: payload.preventDuplicatePhone ?? true,
    };
  }

  /** 本次提交的预算不允许为负数；历史行未提交的负值不在这里回扫。 */
  private assertReserveCustomerMoneyNonNegative(input: {
    minMoney?: string | null;
    maxMoney?: string | null;
  }): void {
    for (const [label, value] of [
      ['价格下限', input.minMoney],
      ['价格上限', input.maxMoney],
    ] as const) {
      if (value != null && Number(value) < 0) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `${label}不能为负数`,
        );
      }
    }
  }

  /** 本次提交的预算两侧都有值时比较上下限；历史行未提交的倒置区间不回扫。 */
  private assertReserveCustomerMoneyRange(input: {
    minMoney?: string | null;
    maxMoney?: string | null;
  }): void {
    if (
      input.minMoney != null &&
      input.maxMoney != null &&
      Number(input.minMoney) > Number(input.maxMoney)
    ) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '价格下限不能大于上限',
      );
    }
  }

  /** 新式求租创建的户型必须是已采七个档位；旧格式创建继续走兼容分支。 */
  private assertReserveCustomerRentLayoutRooms(layoutRooms: string): void {
    if ((RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS as readonly string[]).includes(layoutRooms) === false) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '求租需求户型不在已采档位内',
      );
    }
  }

  /** 求购专用选项只校验本次提交的值；null 表示清空。 */
  private assertReserveCustomerBuyFieldEnums(input: {
    purposeCode?: string | null;
    buyHouseType?: string | null;
    paymentMethod?: string | null;
  }): void {
    const checks = [
      ['购买用途', input.purposeCode, RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS],
      ['求购房型', input.buyHouseType, RESERVE_CUSTOMER_BUY_HOUSE_TYPE_OPTIONS],
      ['付款方式', input.paymentMethod, RESERVE_CUSTOMER_PAYMENT_METHOD_OPTIONS],
    ] as const;
    for (const [label, value, allowed] of checks) {
      if (value != null && !(allowed as readonly string[]).includes(value)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `${label}不在已采选项内`,
        );
      }
    }
  }

  private reserveCustomerDuplicateWhere(companyId: string, lookupHashes: string[], excludeId?: string) {
    return {
      companyId,
      deletedAt: null,
      phoneHash: { in: lookupHashes },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    } satisfies Prisma.ReserveCustomerWhereInput;
  }

  private async lockReserveCustomerPhone(
    tx: Prisma.TransactionClient,
    companyId: string,
    phoneHash: string,
  ): Promise<void> {
    // 事务级咨询锁：同公司同号码的“查重 + 插入 / 改号”串行化，
    // 提交或回滚后自动释放，不占用连接级锁。
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`${companyId}:${phoneHash}`}, 0))
    `;
  }

  /**
   * 公司级查重仍然生效；命中当前员工不可见的私客时只返回通用冲突提示，
   * 不把对方姓氏拼进 409 响应。必须在 lockReserveCustomerPhone 之后调用。
   */
  private async assertReserveCustomerPhoneNotDuplicated(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    lookupHashes: string[],
    excludeId?: string,
  ): Promise<void> {
    const baseWhere = this.reserveCustomerDuplicateWhere(tenant.companyId, lookupHashes, excludeId);
    const visible = await tx.reserveCustomer.findFirst({
      where: { AND: [baseWhere, buildReserveCustomerScopeWhere(tenant)] },
      select: { clientSurname: true },
    });
    if (visible) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `客户手机号已存在（防撞单保护已开启）：${visible.clientSurname}`,
      );
    }
    const hidden = await tx.reserveCustomer.findFirst({
      where: baseWhere,
      select: { id: true },
    });
    if (hidden) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        '客户手机号已存在（防撞单保护已开启）',
      );
    }
  }

  private isReserveCustomerUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
  }

  private assertReserveCustomerCreateStorage(input: CreateReserveCustomerRequest): void {
    if (reserveCustomerCreateHasForbiddenStorage(input)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '不得写入展示占位文案',
      );
    }
  }

  private assertReserveCustomerUpdateStorage(
    input: UpdateReserveCustomerRequest,
    existingBusinessType: string | null,
  ): void {
    if (reserveCustomerUpdateHasForbiddenStorage(input)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '不得写入展示占位文案',
      );
    }
    if (reserveCustomerUpdateForbidsCentralizedTransition(input, existingBusinessType)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '新编辑不得将求租类型设为集中（旧口径）',
      );
    }
  }

  async createReserveCustomer(tenant: TenantContext, input: CreateReserveCustomerRequest) {
    const surnameError = reserveCustomerSurnameCreateError(input.clientSurname);
    if (surnameError) throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, surnameError);
    const clientSurname = normalizeReserveCustomerStorageCompareValue(input.clientSurname);
    assertWritablePhone(input.phone);
    const phone = reserveCustomerPhone(input.phone);
    const qftRent = 'rentScope' in input ? input : null;
    const qftBuy = 'demandKind' in input && input.demandKind === 'BUY' ? input : null;
    // 求租与求购共用创建入口，只收紧 BUY：录入求购须同时具备写权限和可写门店。
    if (qftBuy && !tenant.isSuperManager && !tenant.authCodes.includes(AUTH_CODES.LEASE_HOUSING_WRITE)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '缺少录入求购客源的写权限');
    }
    const legacy = qftRent || qftBuy ? null : input;
    const qft = qftRent ?? qftBuy;
    const businessType = qftRent
      ? qftRent.rentScope === 'ANY'
        ? null
        : qftRent.rentScope
      : legacy && 'businessType' in legacy
        ? legacy.businessType ?? null
        : null;
    const demandTypeCode = qftRent
      ? qftRent.layoutRooms
      : qftBuy
        ? qftBuy.layoutRooms
        : legacy && 'demandTypeCode' in legacy
          ? legacy.demandTypeCode ?? null
          : null;
    this.assertReserveCustomerCreateStorage(input);
    this.assertReserveCustomerMoneyNonNegative(input);
    this.assertReserveCustomerMoneyRange(input);
    if (qftBuy) this.assertReserveCustomerBuyFieldEnums(qftBuy);
    if (qftRent) this.assertReserveCustomerRentLayoutRooms(qftRent.layoutRooms);

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const storeId = input.storeId ?? defaultWorkStoreId(tenant);
      assertWorkStoreWritable(tenant, storeId, '所属门店不存在或超出数据权限范围');
      const store = await tx.storeFront.findFirst({ where: { id: storeId, deletedAt: null }, select: { id: true } });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标门店不存在');
      }
      if (input.groupId && !(await tx.storeGroup.findFirst({
        where: { id: input.groupId, storeId, deletedAt: null }, select: { id: true },
      }))) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选门店下的关联分组不存在');
      }

      let salesmanMemberId = tenant.memberId;
      if (qft?.salesmanMemberId && qft.salesmanMemberId !== tenant.memberId) {
        if (tenant.dataRange === 'SELF') {
          throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '无权指定其他业务员');
        }
        await lockReserveCustomerAssignees(tx, tenant.companyId, [qft.salesmanMemberId]);
        const salesman = await tx.companyMember.findFirst({
          where: {
            id: qft.salesmanMemberId,
            companyId: tenant.companyId,
            storeId,
            ...eligibleReserveCustomerAssignee,
          },
          select: { id: true },
        });
        if (!salesman) {
          throw new DomainHttpException(
            HttpStatus.NOT_FOUND,
            ERROR_CODES.NOT_FOUND,
            '所选业务员不存在、不可用或无权查看该门店客源',
          );
        }
        salesmanMemberId = salesman.id;
      }

      await lockReserveProtectPolicyShared(tx, tenant.companyId);
      const policy = await this.loadProtectPolicyInTx(tx, tenant.companyId);

      if (policy.preventDuplicatePhone) {
        await this.lockReserveCustomerPhone(tx, tenant.companyId, phone.hash);
        await this.assertReserveCustomerPhoneNotDuplicated(tx, tenant, phone.lookupHashes);
      }

      if (policy.maxPrivateCustomersPerStaff > 0) {
        const currentCount = await tx.reserveCustomer.count({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            salesmanMemberId,
            publicOrPrivate: input.publicOrPrivate,
          },
        });
        if (currentCount >= policy.maxPrivateCustomersPerStaff) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            `已达到单人客户保护上限 (${policy.maxPrivateCustomersPerStaff})`,
          );
        }
      }

      const created = await tx.reserveCustomer.create({
        data: {
          companyId: tenant.companyId,
          storeId,
          groupId: input.groupId ?? (storeId === tenant.storeId ? tenant.groupId : null),
          demandKind: qftBuy ? 'BUY' : 'RENT',
          contactType: qft?.contactType ?? null,
          dataSource:
            (qftRent && 'dataSource' in qftRent ? qftRent.dataSource ?? '' : '').trim() ||
            RESERVE_CUSTOMER_DEFAULT_DATA_SOURCE,
          buyHouseType: qftBuy?.buyHouseType ?? null,
          paymentMethod: qftBuy?.paymentMethod ?? null,
          decorationDemand: qft?.decorationDemand ?? null,
          remark: qft?.remark ?? null,
          createdByMemberId: tenant.memberId,
          clientSurname,
          salutation: input.salutation ?? null,
          phoneEncrypted: encryptPii(phone.value),
          phoneHash: phone.hash,
          phoneDedupeKey: policy.preventDuplicatePhone ? phone.hash : null,
          phoneMasked: maskPhone(phone.value),
          seekRentAddress: input.seekRentAddress ?? null,
          businessType,
          demandTypeCode,
          purposeCode: input.purposeCode?.trim() || null,
          sourceChannelCode: input.sourceChannelCode ?? null,
          minArea: qft?.minArea ?? null,
          maxArea: qft?.maxArea ?? null,
          minMoney: input.minMoney ?? null,
          maxMoney: input.maxMoney ?? null,
          urgencyLevel: input.urgencyLevel ?? 'MEDIUM',
          clientState: 'FOLLOWING',
          publicOrPrivate: input.publicOrPrivate,
          salesmanMemberId,
          followerMemberId: salesmanMemberId,
          followUpAt: new Date(),
        },
        include: { store: { select: { storeName: true } } },
      }).catch((err: unknown) => {
        // 唯一索引兜底：并发在咨询锁之外到达时也只返回通用冲突，不泄露对方姓氏。
        if (this.isReserveCustomerUniqueViolation(err)) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '客户手机号已存在（防撞单保护已开启）',
          );
        }
        throw err;
      });

      return {
        id: created.id,
        demandKind: created.demandKind,
        clientSurname: created.clientSurname,
        salutation: created.salutation,
        phoneMasked: created.phoneMasked,
        clientState: created.clientState,
        publicOrPrivate: created.publicOrPrivate,
        salesmanMemberId: created.salesmanMemberId,
        followerMemberId: created.followerMemberId,
        createdByMemberId: created.createdByMemberId,
        dataSource: created.dataSource,
        storeName: created.store.storeName,
      };
    });
  }

  async updateReserveCustomer(tenant: TenantContext, id: string, input: UpdateReserveCustomerRequest) {
    // 只规范化本次实际提交的字段；省略字段继续保留旧值。
    const clientSurname = input.clientSurname;
    if (clientSurname !== undefined) {
      const message = reserveCustomerSurnameUpdateError(clientSurname);
      if (message) throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, message);
    }
    let submittedPhone: (ReturnType<typeof reserveCustomerPhone> & { requiresLegacyMatch: boolean }) | undefined;
    if (input.phone !== undefined) {
      const phoneStorageValue = normalizeReserveCustomerStorageCompareValue(input.phone);
      const message = reserveCustomerPhoneUpdateError(input.phone, phoneStorageValue);
      if (message) throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, message);
      const requiresLegacyMatch = input.phone !== phoneStorageValue;
      // 历史原号比对和精确查号使用同一超管权限，普通员工在查询前统一拒绝。
      if (requiresLegacyMatch && !tenant.isSuperManager) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, UNSUPPORTED_PHONE_UPDATE_MESSAGE);
      }
      submittedPhone = {
        ...reserveCustomerPhone(input.phone, phoneStorageValue),
        requiresLegacyMatch,
      };
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 同一行串行化：并发 PATCH 若分别只改下限/上限，后到的事务必须先看到前一笔提交后的区间再做校验，
      // 否则两边都基于旧区间通过校验，最终写出下限大于上限。只改备注不触发区间校验，但仍复用同一把行锁。
      await tx.$executeRaw`
        SELECT id FROM "reserve_customers"
        WHERE id = ${id}::uuid
          AND company_id = ${tenant.companyId}::uuid
          AND deleted_at IS NULL
        FOR UPDATE
      `;
      const existing = await tx.reserveCustomer.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
      await this.assertReserveCustomerInScope(tx, tenant, existing.id);
      if (existing.demandKind === 'BUY') {
        this.assertReserveCustomerBuyFieldEnums(input);
        if (input.rentScope !== undefined || input.businessType !== undefined) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '求购客源不得写入求租专用字段（rentScope / businessType）',
          );
        }
      } else if (input.buyHouseType !== undefined || input.paymentMethod !== undefined) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '求租客源不得写入求购专用字段（buyHouseType / paymentMethod）',
        );
      }
      if (
        input.clientState !== undefined &&
        !isReserveCustomerStateAllowedForDemandKind(input.clientState, existing.demandKind)
      ) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '客户状态与客源类型不符，不得写入求租 / 求购另一侧的状态',
        );
      }
      if (input.layoutRooms !== undefined && input.layoutRooms !== null && input.layoutRooms !== '') {
        const layoutMatchesDemandKind =
          existing.demandKind === 'BUY'
            ? asReserveCustomerBuyLayoutRooms(input.layoutRooms) != null
            : asReserveCustomerLayoutRooms(input.layoutRooms) != null;
        if (!layoutMatchesDemandKind) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '需求户型与客源类型不符，不得写入另一侧档位',
          );
        }
      }
      this.assertReserveCustomerUpdateStorage(input, existing.businessType);
      this.assertReserveCustomerMoneyNonNegative(input);

      // 只校验本次实际提交的区间字段；旧行只改备注时不因历史倒置区间被误伤。
      if (input.minArea !== undefined || input.maxArea !== undefined) {
        const nextMinArea = input.minArea !== undefined ? input.minArea : existing.minArea?.toString() ?? null;
        const nextMaxArea = input.maxArea !== undefined ? input.maxArea : existing.maxArea?.toString() ?? null;
        if (nextMinArea && nextMaxArea && Number(nextMinArea) > Number(nextMaxArea)) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '面积下限不能大于上限');
        }
      }
      if (input.minMoney !== undefined || input.maxMoney !== undefined) {
        const nextMinMoney = input.minMoney !== undefined ? input.minMoney : existing.minMoney?.toString() ?? null;
        const nextMaxMoney = input.maxMoney !== undefined ? input.maxMoney : existing.maxMoney?.toString() ?? null;
        if (nextMinMoney && nextMaxMoney && Number(nextMinMoney) > Number(nextMaxMoney)) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '价格下限不能大于上限');
        }
      }

      await lockReserveProtectPolicyShared(tx, tenant.companyId);
      const policy = await this.loadProtectPolicyInTx(tx, tenant.companyId);
      let phone = submittedPhone;
      let canNormalizeLegacyPhone = false;
      // 查询哈希仅用于定位可能的原号。按旧录入规则核对明文，原样重提时保留整组旧字段。
      if (phone && existing.phoneDedupeKey === null && existing.phoneEncrypted != null &&
          existing.phoneHash != null && phone.lookupHashes.includes(existing.phoneHash)) {
        const stored = decryptPii(existing.phoneEncrypted);
        if (stored === input.phone || stored === phone.legacyValue) phone = undefined;
        else if (phone.legacyValue !== phone.value) {
          // 保留已有格式字符的旧号改大小写时的规范化与撞单行为。
          canNormalizeLegacyPhone = stored.toLowerCase() === phone.legacyValue.toLowerCase();
        }
      }
      // 只有实际写入的哈希仍是旧哈希，才可在显式编辑（如仅改大小写）时沿用历史空键。
      const keepHistoricalKeyEmpty = existing.phoneDedupeKey === null && phone?.hash === existing.phoneHash;
      const protectNewNumber = policy.preventDuplicatePhone && !keepHistoricalKeyEmpty;
      if (phone && protectNewNumber) {
        await this.lockReserveCustomerPhone(tx, tenant.companyId, phone.hash);
        await this.assertReserveCustomerPhoneNotDuplicated(tx, tenant, phone.lookupHashes, id);
      }
      if (phone?.requiresLegacyMatch && !canNormalizeLegacyPhone) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, UNSUPPORTED_PHONE_UPDATE_MESSAGE);
      }

      if (
        input.publicOrPrivate !== undefined &&
        input.publicOrPrivate !== existing.publicOrPrivate &&
        policy.maxPrivateCustomersPerStaff > 0
      ) {
        const ownerId = existing.salesmanMemberId ?? tenant.memberId;
        const currentCount = await tx.reserveCustomer.count({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            salesmanMemberId: ownerId,
            publicOrPrivate: input.publicOrPrivate,
            id: { not: id },
          },
        });
        if (currentCount >= policy.maxPrivateCustomersPerStaff) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            `已达到单人客户保护上限 (${policy.maxPrivateCustomersPerStaff})`,
          );
        }
      }

      const nextLogs = this.prependFollowUpLog(existing.followUpLogs, input.followUpNote, tenant.displayName);

      let businessTypePatch: 'WHOLE' | 'JOINT' | 'CENTRALIZED' | null | undefined;
      if (input.rentScope !== undefined) {
        if (input.rentScope === 'ANY') businessTypePatch = null;
        else businessTypePatch = input.rentScope;
      } else if (input.businessType !== undefined) {
        businessTypePatch = input.businessType;
      }

      let demandTypeCodePatch: string | null | undefined;
      if (input.layoutRooms !== undefined) {
        demandTypeCodePatch =
          input.layoutRooms === null || input.layoutRooms === '' ? null : input.layoutRooms;
      }

      const updated = await tx.reserveCustomer.update({
        where: { id },
        data: {
          ...(clientSurname !== undefined ? { clientSurname } : {}),
          ...(input.salutation !== undefined ? { salutation: input.salutation } : {}),
          ...(phone !== undefined
            ? {
                phoneEncrypted: encryptPii(phone.value),
                phoneHash: phone.hash,
                phoneDedupeKey: protectNewNumber ? phone.hash : null,
                phoneMasked: maskPhone(phone.value),
              }
            : {}),
          ...(input.seekRentAddress !== undefined ? { seekRentAddress: input.seekRentAddress } : {}),
          ...(businessTypePatch !== undefined ? { businessType: businessTypePatch } : {}),
          ...(input.contactType !== undefined ? { contactType: input.contactType } : {}),
          ...(input.dataSource !== undefined ? { dataSource: input.dataSource } : {}),
          ...(demandTypeCodePatch !== undefined ? { demandTypeCode: demandTypeCodePatch } : {}),
          ...(input.purposeCode !== undefined ? { purposeCode: input.purposeCode } : {}),
          ...(input.buyHouseType !== undefined ? { buyHouseType: input.buyHouseType } : {}),
          ...(input.paymentMethod !== undefined ? { paymentMethod: input.paymentMethod } : {}),
          ...(input.decorationDemand !== undefined ? { decorationDemand: input.decorationDemand } : {}),
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
          ...(input.sourceChannelCode !== undefined ? { sourceChannelCode: input.sourceChannelCode } : {}),
          ...(input.minArea !== undefined ? { minArea: input.minArea } : {}),
          ...(input.maxArea !== undefined ? { maxArea: input.maxArea } : {}),
          ...(input.minMoney !== undefined ? { minMoney: input.minMoney } : {}),
          ...(input.maxMoney !== undefined ? { maxMoney: input.maxMoney } : {}),
          ...(input.clientState !== undefined ? { clientState: input.clientState } : {}),
          ...(input.publicOrPrivate !== undefined ? { publicOrPrivate: input.publicOrPrivate } : {}),
          ...(input.urgencyLevel !== undefined ? { urgencyLevel: input.urgencyLevel } : {}),
          ...(nextLogs ? { followUpLogs: nextLogs as Prisma.InputJsonValue, followUpAt: new Date() } : {}),
          ...(!nextLogs && input.followUpNow ? { followUpAt: new Date() } : {}),
        },
      }).catch((err: unknown) => {
        if (this.isReserveCustomerUniqueViolation(err)) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '客户手机号已存在（防撞单保护已开启）',
          );
        }
        throw err;
      });
      return {
        id: updated.id,
        clientSurname: updated.clientSurname,
        salutation: updated.salutation,
        phoneMasked: updated.phoneMasked,
        clientState: updated.clientState,
        publicOrPrivate: updated.publicOrPrivate,
        salesmanMemberId: updated.salesmanMemberId,
        followerMemberId: updated.followerMemberId,
        urgencyLevel: updated.urgencyLevel,
        followUpAt: updated.followUpAt?.toISOString() ?? null,
        followUpLogs: Array.isArray(updated.followUpLogs) ? updated.followUpLogs : [],
      };
    });
  }

  async deleteReserveCustomer(tenant: TenantContext, id: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 先锁行再原子校验可见范围，避免改派事务持锁期间按旧归属通过检查后误删已转走的私客。
      await tx.$executeRaw`
        SELECT id FROM "reserve_customers"
        WHERE id = ${id}::uuid
          AND company_id = ${tenant.companyId}::uuid
          AND deleted_at IS NULL
        FOR UPDATE
      `;
      const res = await tx.reserveCustomer.updateMany({
        where: {
          AND: [
            buildReserveCustomerScopeWhere(tenant),
            { id, companyId: tenant.companyId, deletedAt: null },
          ],
        },
        data: { deletedAt: new Date() },
      });
      if (res.count === 0) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
    });
  }

  async getCrmRankings(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const allowedStores = resolveAllowedStoreIds(tenant);
      const storeWhere = allowedStores
        ? allowedStores.length === 1
          ? { storeId: allowedStores[0] }
          : { storeId: { in: allowedStores } }
        : {};
      const contextWhere = workStoreWhere(tenant);
      const [members, reserveHousings, reserveCustomers, housings, rooms] = await Promise.all([
        tx.companyMember.findMany({
          where: { AND: [contextWhere, storeWhere], employmentStatus: { in: ['ACTIVE', 'PROBATION'] }, isDisabled: false },
          include: { store: { select: { storeName: true } } },
          orderBy: [{ createdAt: 'asc' }],
        }),
        tx.reserveHousing.findMany({
          where: { AND: [contextWhere, storeWhere] },
          select: { id: true, salesmanMemberId: true, deletedAt: true, createdAt: true },
        }),
        tx.reserveCustomer.findMany({
          where: { deletedAt: null, AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true, clientState: true, publicOrPrivate: true },
        }),
        tx.housing.findMany({
          where: { deletedAt: null, AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true },
        }),
        tx.room.findMany({
          where: { deletedAt: null, AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true, leaseState: true },
        }),
      ]);

      // 转正与软删在同一事务写出事件。先读取软删行，再按事件区分转正和普通删除。
      const deletedIds = reserveHousings.filter((r) => r.deletedAt !== null).map((r) => r.id);
      const conversions = deletedIds.length === 0 ? [] : await tx.$queryRaw<Array<{ id: string }>>`
        SELECT DISTINCT "aggregate_id" AS "id"
        FROM "domain_outbox_events"
        WHERE "company_id" = ${tenant.companyId}::uuid AND "aggregate_type" = 'ReserveHousing'
          AND "event_type" = ${RESERVE_HOUSING_CONVERTED_EVENT} AND "aggregate_id" = ANY(${deletedIds}::uuid[])
      `;
      const convertedIds = new Set(conversions.map((event) => event.id));
      const liveHousings = reserveHousings.filter((r) => r.deletedAt === null);
      const monthKeys = recentMonthKeys(6);
      const currentMonth = monthKeys[monthKeys.length - 1];

      const rankings = members.map((m) => {
        const rhList = liveHousings.filter((r) => r.salesmanMemberId === m.id);
        const convertedList = reserveHousings.filter(
          (r) => r.salesmanMemberId === m.id && convertedIds.has(r.id),
        );
        const rcList = reserveCustomers.filter((c) => c.salesmanMemberId === m.id);
        const hCount = housings.filter((h) => h.salesmanMemberId === m.id).length;
        const leasedRoomCount = rooms.filter((r) => r.salesmanMemberId === m.id && r.leaseState === 'LEASED').length;
        const convertedCount = convertedList.length;
        const signedCustomerCount = rcList.filter((c) => c.clientState === 'SIGNED').length;
        const score = rhList.length * 10 + convertedCount * 20 + rcList.length * 5 + signedCustomerCount * 25 + hCount * 15;
        return {
          memberId: m.id,
          displayName: m.displayName,
          storeName: m.store.storeName,
          reserveHousingCount: rhList.length,
          reserveHousingThisMonthCount: rhList.filter((r) => toMonthKey(r.createdAt) === currentMonth).length,
          convertedHousingCount: convertedCount,
          reserveCustomerCount: rcList.length,
          privateCustomerCount: rcList.filter((c) => c.publicOrPrivate === 1).length,
          signedCustomerCount,
          formalHousingCount: hCount,
          leasedRoomCount,
          score,
        };
      });

      rankings.sort((a, b) => b.score - a.score);
      const liveMonthly = monthKeys.map((month) => ({
        month,
        count: liveHousings.filter((r) => toMonthKey(r.createdAt) === month).length,
      }));
      return {
        summary: {
          totalReserveHousings: liveHousings.length,
          totalReserveCustomers: reserveCustomers.length,
          privateCustomers: reserveCustomers.filter((c) => c.publicOrPrivate === 1).length,
          publicCustomers: reserveCustomers.filter((c) => c.publicOrPrivate === 2).length,
          signedCustomers: reserveCustomers.filter((c) => c.clientState === 'SIGNED').length,
        },
        /** 右侧栏「房源增量分析」用：近 6 个月（含本月）录入套数。 */
        reserveHousingMonthly: liveMonthly,
        /** 右侧栏「当前员工录入分析」用：当前用户在本工作范围、本月与累计录入套数。 */
        reserveHousingForCurrentMember: {
          memberId: tenant.memberId,
          thisMonthCount: liveHousings.filter(
            (r) => r.salesmanMemberId === tenant.memberId && toMonthKey(r.createdAt) === currentMonth,
          ).length,
          totalCount: liveHousings.filter((r) => r.salesmanMemberId === tenant.memberId).length,
        },
        rankings,
      };
    });
  }

  async getProtectRuleConfig(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const cfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId,
            scopeType: 'COMPANY',
            scopeId: companyId,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'reserve_protect_policy',
          },
        },
      });
      const payload = (cfg?.rulePayload || {}) as Partial<{
        privateProtectDays: number;
        autoReleasePublicDays: number;
        maxPrivateCustomersPerStaff: number;
        reserveHousingRequireAudit: boolean;
        preventDuplicatePhone: boolean;
      }>;
      return {
        privateProtectDays: payload.privateProtectDays ?? 15,
        autoReleasePublicDays: payload.autoReleasePublicDays ?? 30,
        maxPrivateCustomersPerStaff: payload.maxPrivateCustomersPerStaff ?? 50,
        reserveHousingRequireAudit: payload.reserveHousingRequireAudit ?? true,
        preventDuplicatePhone: payload.preventDuplicatePhone ?? true,
      };
    });
  }

  async upsertProtectRuleConfig(
    tenant: TenantContext,
    input: {
      privateProtectDays?: number;
      autoReleasePublicDays?: number;
      maxPrivateCustomersPerStaff?: number;
      reserveHousingRequireAudit?: boolean;
      preventDuplicatePhone?: boolean;
    },
  ) {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可修改全公司 CRM 防撞单与私客保护规则',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 与创建 / 改号共用同一把规则锁，保证开关切换与同号写入有确定的先后顺序。
      await lockReserveProtectPolicyExclusive(tx, tenant.companyId);
      // 只把本次提交的键拼成 patch，在数据库端与当前行 `||` 合并。
      // 先读整包再 upsert 会在并发时用过期快照把另一位管理员刚改的键覆盖回去；
      // 省略 reserveHousingRequireAudit 时也绝不能补默认值或覆盖原值。
      const rows = await tx.$queryRaw<Array<{ rulePayload: Prisma.JsonValue }>>`
        INSERT INTO "business_rule_configs"
          ("id", "company_id", "scope_type", "scope_id", "rule_domain", "rule_key", "rule_payload", "updated_by_id", "updated_at")
        VALUES (
          gen_random_uuid(),
          ${tenant.companyId}::uuid,
          'COMPANY'::"ConfigScopeType",
          ${tenant.companyId}::uuid,
          'CRM_PROTECT'::"RuleDomain",
          'reserve_protect_policy',
          ${JSON.stringify(input)}::jsonb,
          ${tenant.memberId}::uuid,
          now()
        )
        ON CONFLICT ("company_id", "scope_type", "scope_id", "rule_domain", "rule_key")
        DO UPDATE SET
          "rule_payload" = "business_rule_configs"."rule_payload" || EXCLUDED."rule_payload",
          "updated_by_id" = ${tenant.memberId}::uuid,
          "updated_at" = now()
        RETURNING "rule_payload" AS "rulePayload"
      `;
      return rows[0]?.rulePayload as typeof input;
    });
  }

  /**
   * 储备房源偏好设置只原子更新 `reserveHousingRequireAudit` 一个键。
   */
  async updateReserveHousingAuditRule(
    tenant: TenantContext,
    input: { reserveHousingRequireAudit: boolean },
  ) {
    return this.upsertProtectRuleConfig(tenant, input);
  }

  async listReserveCustomerTransferCandidates(tenant: TenantContext, ids: string[], oldSalesmanMemberId?: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const { eligibleIds } = await reserveCustomerTransferOptions(tx, tenant, ids, oldSalesmanMemberId);
      return eligibleIds;
    });
  }

  private async isCustomerBatchReceiptAuthorized(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    uniqueIds: string[],
    previous: BatchTransferReceipt,
  ): Promise<boolean> {
    if (previous.scopeRecords?.length) {
      return previous.scopeRecords.every((record) => isBatchTargetAuthorizedByTenant(tenant, 'CUSTOMER', record));
    }
    const updatedIds = new Set(previous.ids);
    const checkIds = [...new Set([...uniqueIds, ...updatedIds])];
    const rows = await tx.reserveCustomer.findMany({
      where: { companyId: tenant.companyId, id: { in: checkIds } },
      select: {
        id: true, storeId: true, groupId: true, publicOrPrivate: true, salesmanMemberId: true, followerMemberId: true,
      },
    });
    return rows.length === checkIds.length && rows.every((row) => isBatchTargetAuthorizedByTenant(tenant, 'CUSTOMER', {
      ...row,
      salesmanMemberId: updatedIds.has(row.id) ? previous.oldSalesmanMemberId ?? row.salesmanMemberId : row.salesmanMemberId,
    }));
  }

  /**
   * 新回执可直接核验锁内保存的原归属。旧候选在锁前读取且没有行 ID，
   * 即使同店组、同盘型或整批命中，也不能把候选的业务员、跟进人当成命中行的原归属。
   * 每个实际命中先采用原请求已限定的属性。同事务行可补足移交未改的列，归属两列仅能核对承接人。
   * 仅用原请求和已保存的原写范围排除不可能命中的归属。
   * 字段规则指纹相同才可用当时的报价 / 完整电话筛选进一步排除归属；不能靠时间戳反推历史规则。
   * 剩下的每种可能都须通过当前行权限和字段权限。后续编辑本身不证明移交时的盘型或业态。
   */
  private async loadHousingReceiptScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    previous: BatchTransferReceipt,
    receiptId: string,
    originalFilters: ReserveHousingBatchTransferFilters,
    fieldContexts: Partial<Record<ReserveHousingFilterField, ReserveHousingFieldContext>>,
    fieldRulesProven: boolean,
  ): Promise<{ rowsAuthorized: boolean; fieldRecords: BatchTransferScopeRecord[] }> {
    const saved = previous.scopeRecords;
    const authorized = (record: BatchTransferScopeRecord) => isBatchTargetAuthorizedByTenant(tenant, 'HOUSING', record);
    // 有字段快照的版本保存的是实际命中行的原归属。快照缺失或失权时直接拒绝。
    if (previous.filterScopeRecords) {
      return { rowsAuthorized: Boolean(saved?.length && saved.every(authorized)), fieldRecords: saved ?? [] };
    }

    const oldSalesman = originalFilters.salesmanMemberId?.toLowerCase() ?? null;
    const rows = await tx.$queryRaw<Array<BatchTransferScopeRecord & { writtenWithReceipt: boolean }>>`
      SELECT h."store_id" AS "storeId", h."group_id" AS "groupId", h."plate_type" AS "plateType",
        h."salesman_member_id" AS "salesmanMemberId", h."follower_member_id" AS "followerMemberId",
        h."business_type" AS "businessType", h."creator_member_id" AS "creatorMemberId",
        (h.xmin = a.xmin AND h.xmin::text::bigint > 2) AS "writtenWithReceipt"
      FROM "reserve_housings" h
      JOIN "financial_audit_logs" a ON a."id" = ${receiptId}::uuid AND a."company_id" = h."company_id"
      WHERE h."company_id" = ${tenant.companyId}::uuid AND h."id" = ANY(${previous.ids}::uuid[])
    `;
    if (rows.length !== previous.ids.length) return { rowsAuthorized: false, fieldRecords: [] };

    const workScope = previous.workScope;
    // updatedAt 可能记录权限变更事务的开始时间。当前行权限和报价规则不能据此解释历史命中。
    const canProveOriginalScope = isSameReceiptWorkScope(tenant, workScope) && workScope?.isSuperManager === false &&
      (tenant.visibleRangePolicy?.primaryScopeMode !== 'SELF_RELATED' || workScope.primaryScopeMode === 'SELF_RELATED');

    const originalGroups = workScope?.allowedGroupIds;
    const missingOriginalGroups = workScope?.dataRange === 'GROUP' && !Array.isArray(originalGroups);
    // 房源版本已经变更时，按原工作范围核验所有可能的门店。空串表示门店未知。
    const workStoreIds = workScope?.mode === 'STORE' || workScope?.mode === 'CITY' ? workScope.workStoreIds : null;
    const possibleStoreIds = workStoreIds ??
      (workScope?.canSeeStoreGroupIds?.length === 0 ? workScope.primaryVisibleStoreIds : null) ?? [''];
    const provenFields = fieldRulesProven ? Object.keys(fieldContexts) as ReserveHousingFilterField[] : [];
    // 48dc8d6 起的写入范围已把「仅录入人」排除在 SELF 私盘改派之外。该格式保存了工作范围、
    // 锁前候选和实际更新 ID；SELF 范围不变且单条实际命中时，写入本身即可证明本人是原业务员或跟进人。
    const selfWriteProvesOwner = Boolean(
      workScope?.dataRange === 'SELF' &&
      canProveOriginalScope &&
      saved?.length &&
      previous.ids.length === 1 &&
      previous.updatedCount === 1 &&
      originalFilters.plateType === 'PRIVATE',
    );
    const fieldRecords: BatchTransferScopeRecord[] = [];
    const rowsAuthorized = rows.every(({ writtenWithReceipt, ...row }) => {
      if (writtenWithReceipt && (row.salesmanMemberId !== previous.newSalesmanMemberId ||
        row.followerMemberId !== previous.newFollowerMemberId)) return false;
      const knownStoreId = originalFilters.storeId?.toLowerCase() ?? (writtenWithReceipt ? row.storeId : undefined);
      const storeIds = knownStoreId ? [knownStoreId] : possibleStoreIds;
      const knownGroupId = originalFilters.groupId?.toLowerCase() ?? (writtenWithReceipt ? row.groupId : undefined);
      const businessType = originalFilters.businessType ?? (writtenWithReceipt ? row.businessType : undefined);
      const knownPlate = originalFilters.plateType ?? (writtenWithReceipt ? row.plateType : undefined);
      const plateTypes = knownPlate ? [knownPlate] : ['PUBLIC', 'PRIVATE'];
      // 当时可能仅凭分组授权改派私盘。只有已匹配的原请求能独立证明本人归属。
      if (missingOriginalGroups && plateTypes.includes('PRIVATE') && !originalFilters.onlyMine && oldSalesman !== tenant.memberId) {
        return false;
      }
      // 只有移交时保存的授权才能约束当时的归属。
      const needsSelfRelation = workScope?.dataRange === 'SELF' || (workScope?.dataRange === 'GROUP'
        ? Array.isArray(originalGroups) && (originalGroups.length === 0 ||
          (knownGroupId !== undefined && (knownGroupId === null || !originalGroups.includes(knownGroupId))))
        : workScope?.dataRange !== 'COMPANY' && workScope?.primaryScopeMode === 'SELF_RELATED');
      // 录入人字段在创建后保持不变。旧写范围允许录入人改派时，按可能仅有录入关系处理；
      // 48dc8d6 起的 SELF 私盘写入已排除仅录入人，上面的单条写入证据不再停用这项证明。
      const creatorCouldTransfer = workScope?.dataRange !== 'GROUP' && row.creatorMemberId === tenant.memberId &&
        !selfWriteProvesOwner;
      let owners = storeIds.flatMap((storeId) => plateTypes.flatMap((plateType) => {
        const scopeRequiresOwner = canProveOriginalScope && needsSelfRelation && !creatorCouldTransfer && plateType === 'PRIVATE';
        const original = {
          storeId, groupId: knownGroupId ?? null, plateType, businessType, salesmanMemberId: oldSalesman, followerMemberId: null,
          creatorMemberId: writtenWithReceipt ? row.creatorMemberId : undefined,
        };
        return possibleHousingAssignments(original, tenant.memberId).filter((candidate) => {
          const selfRelated = candidate.salesmanMemberId === tenant.memberId || candidate.followerMemberId === tenant.memberId;
          return selfRelated || (!originalFilters.onlyMine && !scopeRequiresOwner);
        });
      }));
      // 字段规则与首次提交完全一致时，原请求的报价 / 完整电话筛选同样能排除不可能命中的归属。
      // 未限定业态时保留「任一业态可能命中」：只要存在一种业态让该归属看到字段即可，
      // 不再丢掉业态条件后要求它在所有业态都能看价。
      if (provenFields.length > 0) {
        const possibleTypes = businessType ? [businessType] : [...RESERVE_HOUSING_BUSINESS_TYPES];
        owners = owners.flatMap((candidate) => {
          for (const type of possibleTypes) {
            const canSeeAll = provenFields.every((field) => {
              const ctx = fieldContexts[field]!;
              return this.canUseBatchFilterField(tenant, ctx, field, { ...candidate, businessType: type });
            });
            if (canSeeAll) return [{ ...candidate, businessType: candidate.businessType ?? type }];
          }
          return [];
        });
      }
      fieldRecords.push(...owners);
      return owners.length > 0 && owners.every(authorized);
    });
    return { rowsAuthorized, fieldRecords };
  }

  /**
   * 字段规则指纹只覆盖回执会用到的开关与核心字段配置，不包含可见范围 / 数据层级。
   * 这样正式职位编辑或批量授权只收窄可见范围时，首次提交的报价 / 电话证据仍然成立；
   * 而权限事务即使更早开始、时间戳早于回执，只要真正改了字段规则，指纹就会不同并失败关闭。
   */
  private async housingFieldPolicyHash(tx: Prisma.TransactionClient, tenant: TenantContext): Promise<string> {
    const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
    const flags = evaluateFieldPermissions(tenant);
    return createHash('sha256').update(JSON.stringify({
      companyCoreConfig: coreCtx.companyCoreConfig,
      positionCorePerms: coreCtx.positionCorePerms,
      viewHouseJoePrice: flags.viewHouseJoePrice === true,
      viewHousePhone: flags.viewHousePhone === true,
    })).digest('hex');
  }

  private async batchFieldVersion(tx: Prisma.TransactionClient, tenant: TenantContext): Promise<string> {
    const [row] = await tx.$queryRaw<Array<{ version: string }>>`
      SELECT jsonb_build_array(p.id, p.xmin::text, (
        SELECT jsonb_agg(jsonb_build_array(c.id, c.xmin::text) ORDER BY c.id)
        FROM business_rule_configs c WHERE c.company_id = m.company_id
          AND c.rule_domain = 'CRM_PROTECT' AND c.rule_key = 'RBAC_CORE_FIELDS_CONFIG'
      ))::text AS version
      FROM company_members m JOIN position_roles p ON p.id = m.position_id
      WHERE m.company_id = ${tenant.companyId}::uuid AND m.id = ${tenant.memberId}::uuid
    `;
    return row?.version ?? '';
  }

  private async readHousingPermissions<T>(
    requestTenant: TenantContext,
    requiredCodes: string[],
    read: (tx: Prisma.TransactionClient, tenant: TenantContext) => Promise<T>,
  ) {
    const identity = {
      cid: requestTenant.companyId, mid: requestTenant.memberId, sub: requestTenant.userId, sid: requestTenant.sessionId,
    };
    // 外层 READ COMMITTED 事务持有业务锁。此时才建立快照，使行范围和字段授权都能看到等锁期间的提交。
    return this.prisma.withTenantSnapshot(identity.cid, async (tx) => {
      const session = await loadActiveTenantSession(tx, identity);
      const tenant = session && await loadTenantContext(tx, identity, session, requestTenant.requestId);
      if (!tenant || (!tenant.isSuperManager && requiredCodes.some((code) => !tenant.authCodes.includes(code)))) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '当前无权执行该房源操作');
      }
      return read(tx, tenant);
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Prisma.PrismaClientInitializationError ||
          error instanceof Prisma.PrismaClientUnknownRequestError) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '无法核实当前权限，请重试');
      }
      throw error;
    });
  }

  private loadHousingBatchPermissions(
    requestTenant: TenantContext,
    filters: ReserveHousingBatchTransferFilters | undefined,
    entryFieldVersion?: string,
  ) {
    return this.readHousingPermissions(requestTenant,
      [AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.RESERVE_HOUSING_BATCH_SALEMAN], async (tx, tenant) => {
        const fieldContexts = await this.loadBatchFilterFieldContexts(tx, tenant, filters);
        const fieldVersionChanged = entryFieldVersion !== undefined && entryFieldVersion !== await this.batchFieldVersion(tx, tenant);
        const fieldPolicyHash = await this.housingFieldPolicyHash(tx, tenant);
        return { tenant, fieldContexts, fieldVersionChanged, fieldPolicyHash };
      });
  }

  async batchTransferReserveSalesman(
    requestTenant: TenantContext,
    target: 'HOUSING' | 'CUSTOMER',
    input: {
      operationId?: string;
      targetType?: 'RESERVE_CUSTOMER' | 'RESERVE_HOUSING';
      ids: string[];
      newSalesmanMemberId: string;
      newFollowerMemberId?: string | null;
      oldSalesmanMemberId?: string;
      filters?: ReserveHousingBatchTransferFilters;
    },
    receiptOnly = false,
  ) {
    const isSameSalesman = target === 'CUSTOMER'
      ? input.oldSalesmanMemberId?.toLowerCase() === input.newSalesmanMemberId.toLowerCase()
      : input.oldSalesmanMemberId === input.newSalesmanMemberId;
    if (isSameSalesman) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '原业务员与新业务员不能为同一人',
      );
    }

    const uniqueIds = Array.from(new Set(input.ids));
    if (uniqueIds.length === 0) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'ids 不能为空',
      );
    }
    const rawOperationId = input.operationId;
    const trimmedOperationId = rawOperationId?.trim() || undefined;
    if (target === 'HOUSING' && !trimmedOperationId) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '储备房源批量修改业务员必须提供 operationId',
      );
    }
    const normalizedFilters = target === 'HOUSING' ? normalizeReserveHousingTransferFilters(input.filters) : undefined;
    const transferFilters = target === 'HOUSING' && normalizedFilters ? input.filters : undefined;
    if (transferFilters) {
      assertReserveHousingDateFilters(transferFilters);
      if (transferFilters.layout) {
        parseReserveHousingLayoutFilter(transferFilters.layout, true);
      }
    }

    return this.prisma.withTenant(requestTenant.companyId, async (tx) => {
      const { companyId, memberId } = requestTenant;
      const targetType = input.targetType ?? (target === 'HOUSING' ? 'RESERVE_HOUSING' : 'RESERVE_CUSTOMER');
      const entityType = target === 'HOUSING' ? 'ReserveHousing' : 'ReserveCustomer';
      const actionCode = target === 'HOUSING' ? HOUSING_BATCH_ACTION : 'CRM_RESERVE_CUSTOMER_BATCH_SALESMAN';
      const resolvedFollowerId = input.newFollowerMemberId === undefined ? input.newSalesmanMemberId : input.newFollowerMemberId;
      const assignment = {
        target, targetType,
        oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
        newSalesmanMemberId: input.newSalesmanMemberId,
        newFollowerMemberId: resolvedFollowerId,
      };
      // 只记录字段配置的行版本，以区分原本不可见的筛选项与等待期间失效的授权。
      const usesProtectedFilter = transferFilters?.priceMin || transferFilters?.priceMax ||
        (transferFilters?.ownerPhone?.trim() && !transferFilters.ownerPhone.includes('*'));
      const entryFieldVersion = usesProtectedFilter && !receiptOnly
        ? await this.batchFieldVersion(tx, requestTenant) : undefined;
      let requestHash: string | undefined;
      if (trimmedOperationId) {
        const sortedIds = [...uniqueIds].sort();
        // 无筛选延续 7518189 的 [assignment, ids] 哈希，并同时兼容 11391e6 的 [assignment, ids, null]。
        requestHash = createHash('sha256')
          .update(
            JSON.stringify(
              normalizedFilters ? [assignment, sortedIds, normalizedFilters] : [assignment, sortedIds],
            ),
          )
          .digest('hex');
        const compatibleHashes = new Set<string>([requestHash]);
        if (!normalizedFilters) {
          compatibleHashes.add(
            createHash('sha256')
              .update(JSON.stringify([assignment, sortedIds, null]))
              .digest('hex'),
          );
        }
        const key = [companyId, memberId, actionCode, trimmedOperationId].join('/');
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
        // ECMAScript trim() 的空白和换行集合，包括全角空格与 BOM。
        const whitespaceChars = ' \t\r\n\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
        const receipts = await tx.$queryRaw<Array<{ id: string; afterState: Prisma.JsonValue | null }>>`
          SELECT "id", "after_state" AS "afterState"
          FROM "financial_audit_logs"
          WHERE "company_id" = ${companyId}::uuid
            AND "actor_member_id" = ${memberId}::uuid
            AND "entity_type" = ${entityType}
            AND "action_code" = ${actionCode}
            AND "after_state" ? 'operationId'
            AND (
              "after_state"->>'operationId' = ${rawOperationId}
              OR btrim("after_state"->>'operationId', ${whitespaceChars}) = ${trimmedOperationId}
            )
          ORDER BY ("after_state"->>'operationId' = ${rawOperationId}) DESC, "created_at" ASC
          LIMIT 1
        `;
        const receipt = receipts[0];
        if (receipt?.afterState) {
          const previous = receipt.afterState as unknown as BatchTransferReceipt;
          if (target === 'HOUSING') {
            // 先拒绝缺失实际命中的回执，候选和当前房源行都不能为它补证。
            if (!Array.isArray(previous.ids) || !previous.ids.length || previous.updatedCount !== previous.ids.length) {
              throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '缺少首次提交的实际命中记录');
            }
            const hits = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT "id" FROM "reserve_housings" WHERE "company_id" = ${companyId}::uuid
                AND "id" = ANY(${previous.ids}::uuid[]) ORDER BY "id" FOR SHARE
            `;
            if (!previous.filterScopeRecords && hits.length !== previous.ids.length) {
              throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '缺少首次提交的命中行证据');
            }
          }
          const { tenant, fieldContexts, fieldPolicyHash } = target === 'HOUSING'
            ? await this.loadHousingBatchPermissions(requestTenant, transferFilters)
            : { tenant: requestTenant, fieldContexts: {}, fieldPolicyHash: undefined };
          const matchesRequest = compatibleHashes.has(previous.requestHash);
          const matchedFilters = matchesRequest ? transferFilters : undefined;
          const originalFilters = {
            ...matchedFilters,
            salesmanMemberId: previous.oldSalesmanMemberId ?? (matchesRequest ? input.oldSalesmanMemberId : undefined) ??
              matchedFilters?.salesmanMemberId,
          };
          // 只有首次提交时记录、且当前仍完全相同的字段规则才能解释历史命中。
          const fieldRulesProven = Boolean(previous.fieldPolicyHash && fieldPolicyHash &&
            previous.fieldPolicyHash === fieldPolicyHash);
          const housingScope = target === 'HOUSING'
            ? await this.loadHousingReceiptScope(tx, tenant, previous, receipt.id, originalFilters, fieldContexts, fieldRulesProven)
            : undefined;
          const authorized = housingScope?.rowsAuthorized ?? await this.isCustomerBatchReceiptAuthorized(tx, tenant, uniqueIds, previous);
          if (!authorized) {
            throw new DomainHttpException(
              HttpStatus.FORBIDDEN,
              ERROR_CODES.FORBIDDEN,
              '当前工作范围或数据权限与首次提交不一致，无权查看或回放该批次结果',
            );
          }
          if (!matchesRequest) {
            throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.IDEMPOTENCY_CONFLICT, '同一操作标识不能用于不同批次');
          }
          const fields = Object.keys(fieldContexts) as ReserveHousingFilterField[];
          for (const field of fields) {
            const ctx = fieldContexts[field]!;
            const possibleHits = previous.filterScopeRecords?.[field]
              ?.filter((record) => matchesHousingReceiptFilters(record, tenant.memberId, originalFilters));
            const canUseFieldForRecords = (records: BatchTransferScopeRecord[] | undefined) => Boolean(records?.length &&
              records.every((record) => isBatchTargetAuthorizedByTenant(tenant, 'HOUSING', record) &&
                this.canUseBatchFilterField(tenant, ctx, field, record)));
            const canReplay = tenant.isSuperManager || (canUseFieldForRecords(housingScope?.fieldRecords) &&
              (!previous.filterScopeRecords || canUseFieldForRecords(possibleHits)));
            if (!canReplay) {
              throw new DomainHttpException(
                HttpStatus.FORBIDDEN,
                ERROR_CODES.FORBIDDEN,
                '当前无权核验该批次使用的房源筛选条件',
              );
            }
          }
          return { ...assignment, updatedCount: previous.updatedCount, updatedIds: previous.ids };
        }
        if (receiptOnly) {
          if (target === 'HOUSING') await this.loadHousingBatchPermissions(requestTenant, undefined);
          return null;
        }
        if (trimmedOperationId.length < 16) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            'operationId 有效长度不能少于 16 位',
          );
        }
      }

      // 客源改派先锁目标行与接手资格；原业务员即使已停用也允许转出。
      let targetIds = uniqueIds;
      if (target === 'CUSTOMER') {
        const recipientIds = new Set([input.newSalesmanMemberId]);
        if (input.newFollowerMemberId) recipientIds.add(input.newFollowerMemberId);
        await lockReserveCustomerTransfer(tx, requestTenant.companyId, uniqueIds, [...recipientIds]);
        const options = await reserveCustomerTransferOptions(
          tx, requestTenant, uniqueIds, input.oldSalesmanMemberId, [...recipientIds],
        );
        if (options.eligibleIds.length !== recipientIds.size) {
          throw new DomainHttpException(
            HttpStatus.NOT_FOUND,
            ERROR_CODES.NOT_FOUND,
            '所选接手人不可用或无权查看目标客源',
          );
        }
        targetIds = options.targetIds;
        if (input.oldSalesmanMemberId && await tx.companyMember.count({
          where: { companyId: requestTenant.companyId, id: input.oldSalesmanMemberId },
        }) !== 1) {
          throw new DomainHttpException(
            HttpStatus.NOT_FOUND,
            ERROR_CODES.NOT_FOUND,
            '指定业务员或跟进人不存在或不属于当前企业',
          );
        }
      }

      const initialHousingScope = this.buildReserveHousingScopeWhere(requestTenant, 'WRITE');
      const housingReadScope = this.buildReserveHousingScopeWhere(requestTenant, 'READ');
      const customerScope = buildReserveCustomerScopeWhere(requestTenant);
      const requested = { companyId, id: { in: uniqueIds } };
      const customerRows = target === 'CUSTOMER'
        ? await tx.reserveCustomer.findMany({
            where: { AND: [customerScope, requested] },
            select: { storeId: true, groupId: true, publicOrPrivate: true, salesmanMemberId: true, followerMemberId: true },
          })
        : [];
      // 锁前计数只用于拒绝范围外的请求。写入和回执均只使用后来实际锁到的行。
      const candidateCount = target === 'HOUSING'
        ? await tx.reserveHousing.count({ where: { AND: [initialHousingScope, requested] } })
        : customerRows.length;
      if (candidateCount !== uniqueIds.length) {
        if (target === 'HOUSING') {
          const readableCount = await tx.reserveHousing.count({
            where: {
              AND: [housingReadScope, requested],
            },
          });
          if (readableCount === uniqueIds.length) {
            throw new DomainHttpException(
              HttpStatus.FORBIDDEN,
              ERROR_CODES.FORBIDDEN,
              '仅原录入人无权批量改派已移交的私盘',
            );
          }
        }
        throw new DomainHttpException(
          HttpStatus.NOT_FOUND,
          ERROR_CODES.NOT_FOUND,
          '部分或全部目标线索不存在或超出数据权限范围',
        );
      }
      const recipientIds = [input.newSalesmanMemberId, ...(resolvedFollowerId ? [resolvedFollowerId] : [])];
      const recipients = target === 'HOUSING' ? await this.lockAssignableMembers(tx, requestTenant, recipientIds) : [];

      const lockedHousing = target === 'HOUSING'
        ? await tx.$queryRaw<Array<{ id: string } & BatchTransferScopeRecord>>`
            SELECT id, store_id AS "storeId", group_id AS "groupId", plate_type AS "plateType",
              salesman_member_id AS "salesmanMemberId", follower_member_id AS "followerMemberId",
              business_type AS "businessType", creator_member_id AS "creatorMemberId"
            FROM "reserve_housings"
            WHERE company_id = ${companyId}::uuid AND id = ANY(${uniqueIds}::uuid[]) AND deleted_at IS NULL
            ORDER BY id FOR UPDATE OF "reserve_housings"
          `
        : [];
      const property = await this.lockTransferProperty(tx, companyId, transferFilters);
      const { tenant, fieldContexts, fieldVersionChanged, fieldPolicyHash } = target === 'HOUSING'
        ? await this.loadHousingBatchPermissions(requestTenant, transferFilters, entryFieldVersion)
        : { tenant: requestTenant, fieldContexts: {}, fieldVersionChanged: false, fieldPolicyHash: undefined };
      if (target === 'HOUSING') {
        this.assertAssignableMemberScope(tenant, recipients);
        if (lockedHousing.some((row) => isBatchTargetAuthorizedByTenant(requestTenant, 'HOUSING', row) &&
          !isBatchTargetAuthorizedByTenant(tenant, 'HOUSING', row))) {
          throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '当前无权改派该批房源');
        }
      }
      const housingWriteScope = this.buildReserveHousingScopeWhere(tenant, 'WRITE');
      if (input.oldSalesmanMemberId) {
        const historicalOwner = { salesmanMemberId: input.oldSalesmanMemberId };
        const visibleAssignment = target === 'HOUSING'
          ? await tx.reserveHousing.findFirst({ where: { AND: [housingWriteScope, historicalOwner] }, select: { id: true } })
          : await tx.reserveCustomer.findFirst({ where: { AND: [customerScope, historicalOwner] }, select: { id: true } });
        if (!visibleAssignment) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '可见线索中没有该原业务员');
        }
      }

      let updatedCount = 0;
      let updatedIds: string[] = [];
      let scopeRows: BatchTransferScopeRecord[] = customerRows;
      const filterScopeRecords: ReserveHousingFilterScopes = {};
      if (target === 'HOUSING') {
        const lockedRows = lockedHousing.filter((row) => isBatchTargetAuthorizedByTenant(tenant, 'HOUSING', row));
        const fields = Object.keys(fieldContexts) as ReserveHousingFilterField[];
        const guardFlags = evaluateFieldPermissions(requestTenant);
        const lostFieldAccess = fields.some((field) => {
          const ctx = fieldContexts[field]!;
          // 守卫只用于辨认已撤销的开关；所有放行判断使用锁后快照。
          if (!ctx.enabled) {
            const flag = field === 'purchasePrice' ? 'viewHouseJoePrice' : 'viewHousePhone';
            return fieldVersionChanged || guardFlags[flag];
          }
          return fieldVersionChanged && (!lockedRows.length ||
            lockedRows.some((row) => !this.canUseBatchFilterField(tenant, ctx, field, row)));
        });
        if (lostFieldAccess) {
          throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '筛选字段权限已变更，请刷新后重试');
        }
        const transferFilterWhere = transferFilters
          ? await this.buildReserveHousingTransferFilterWhere(tx, tenant, transferFilters, housingWriteScope, fieldContexts, property)
          : null;
        const rows = await tx.reserveHousing.updateManyAndReturn({
          where: {
            AND: [
              housingWriteScope,
              ...(transferFilterWhere ? [transferFilterWhere] : []),
              {
                companyId: tenant.companyId,
                deletedAt: null,
                id: { in: lockedRows.map((row) => row.id) },
                ...(input.oldSalesmanMemberId ? { salesmanMemberId: input.oldSalesmanMemberId } : {}),
              },
            ],
          },
          data: {
            salesmanMemberId: input.newSalesmanMemberId,
            followerMemberId: resolvedFollowerId,
          },
          select: { id: true },
        });
        updatedCount = rows.length;
        updatedIds = rows.map((row) => row.id);
        const updatedIdSet = new Set(updatedIds);
        scopeRows = lockedRows.filter((row) => updatedIdSet.has(row.id));
        for (const field of fields) {
          filterScopeRecords[field] = collapseBatchTransferScopeRecords(target, lockedRows.filter((row) =>
            this.canUseBatchFilterField(tenant, fieldContexts[field]!, field, row),
          ));
        }
      } else {
        const rows = await tx.reserveCustomer.updateManyAndReturn({
          where: {
            AND: [
              customerScope,
              {
                companyId: tenant.companyId,
                deletedAt: null,
                id: { in: targetIds },
                ...(input.oldSalesmanMemberId ? { salesmanMemberId: input.oldSalesmanMemberId } : {}),
              },
            ],
          },
          data: {
            salesmanMemberId: input.newSalesmanMemberId,
            followerMemberId: resolvedFollowerId,
          },
          select: { id: true },
        });
        updatedCount = rows.length;
        updatedIds = rows.map((row) => row.id);
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType,
        entityId: input.newSalesmanMemberId,
        actionCode,
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          ...assignment,
          ...(trimmedOperationId
            ? {
                operationId: trimmedOperationId,
                requestHash,
                workScope: buildBatchWorkScope(tenant),
                storeIds: Array.from(new Set(scopeRows.map((row) => row.storeId))).sort(),
                scopeRecords: collapseBatchTransferScopeRecords(target, scopeRows),
                ...(target === 'HOUSING' ? { filterScopeRecords, fieldPolicyHash } : {}),
              }
            : {}),
          // 只记录真正命中原业务员并更新成功的房源；未命中的提交 ID 不得进入日志范围。
          ids: updatedIds,
          updatedCount,
        },
      });

      await appendOutboxEvent(
        tx,
        tenant.companyId,
        target === 'HOUSING' ? 'ReserveHousing' : 'ReserveCustomer',
        input.newSalesmanMemberId,
        'crm.batch_salesman_transferred',
        {
          target,
          oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
          newSalesmanMemberId: input.newSalesmanMemberId,
          newFollowerMemberId: resolvedFollowerId ?? null,
          updatedCount,
        },
      );

      return { ...assignment, updatedCount, updatedIds };
    });
  }
}

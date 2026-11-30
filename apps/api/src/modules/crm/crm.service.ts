import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ERROR_CODES,
  RESERVE_CUSTOMER_DEFAULT_DATA_SOURCE,
  RESERVE_CUSTOMER_EXPORT_HEADERS,
  asReserveCustomerLayoutRooms,
  formatReserveCustomerLayoutLabel,
  formatReserveCustomerPurposeLabel,
  formatReserveCustomerRentTypeLabel,
  formatReserveCustomerSourceLabel,
  reserveCustomerCreateHasForbiddenStorage,
  reserveCustomerUpdateForbidsCentralizedTransition,
  reserveCustomerUpdateHasForbiddenStorage,
  type CreateReserveCustomerRequest,
  type ReserveHousingQftFields,
  type UpdateReserveCustomerRequest,
} from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import {
  encryptPii,
  evaluateFieldPermissions,
  hmacBlindIndex,
  isMaskedPlaceholder,
  maskPhone,
  REDACTED_MONEY,
  redactMoney,
  toMoneyStr,
} from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import {
  isUnrestrictedScope,
  resolveAllowedGroupIds,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { assertWorkStoreWritable, defaultWorkStoreId, workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { buildQftExcelBuffer } from '../../common/excel.util';
import {
  assertFocusAddHousingPermission,
  canAccessCoreField,
  loadCoreFieldAccessContext,
} from '../property/property-registration.service';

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

export interface ReserveCustomerListFilters {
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

@Injectable()
export class CrmService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private buildReserveHousingScopeWhere(tenant: TenantContext): Prisma.ReserveHousingWhereInput {
    return { AND: [workStoreWhere(tenant), this.buildReserveHousingScopeConditions(tenant)] };
  }

  private buildReserveHousingScopeConditions(tenant: TenantContext): Prisma.ReserveHousingWhereInput {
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
    if (tenant.dataRange === 'SELF') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    if (tenant.dataRange === 'GROUP') {
      const allowedGroups = resolveAllowedGroupIds(tenant);
      return {
        deletedAt: null,
        AND: [storeScope, { OR: [...(allowedGroups.length > 0 ? [{ groupId: { in: allowedGroups } }] : []), ...selfOr] }],
      };
    }
    if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    return { deletedAt: null, ...storeScope };
  }

  private buildReserveCustomerScopeWhere(tenant: TenantContext): Prisma.ReserveCustomerWhereInput {
    return { AND: [workStoreWhere(tenant), this.buildReserveCustomerScopeConditions(tenant)] };
  }

  private buildReserveCustomerScopeConditions(tenant: TenantContext): Prisma.ReserveCustomerWhereInput {
    if (isUnrestrictedScope(tenant)) return { deletedAt: null };
    const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant)!;
    const storeFilter: Prisma.StringFilter<'ReserveCustomer'> =
      allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };
    const visibleGroups = tenant.primaryVisibleStoreIds ? tenant.visibleRangePolicy.canSeeStoreGroupIds : [];
    const storeScope = visibleGroups.length > 0
      ? { OR: [{ storeId: storeFilter }, { groupId: { in: visibleGroups } }] }
      : { storeId: storeFilter };
    const selfOr: Prisma.ReserveCustomerWhereInput[] = [
      { publicOrPrivate: 2 },
      { salesmanMemberId: tenant.memberId },
      { followerMemberId: tenant.memberId },
    ];
    if (tenant.dataRange === 'SELF') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    if (tenant.dataRange === 'GROUP') {
      const allowedGroups = resolveAllowedGroupIds(tenant);
      return {
        deletedAt: null,
        AND: [storeScope, { OR: [...(allowedGroups.length > 0 ? [{ groupId: { in: allowedGroups } }] : []), ...selfOr] }],
      };
    }
    if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    return { deletedAt: null, ...storeScope };
  }

  private async assertReserveHousingInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = this.buildReserveHousingScopeWhere(tenant);
    const found = await tx.reserveHousing.findFirst({
      where: { AND: [scopeWhere, { id }] },
      select: { id: true },
    });
    if (!found) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
    }
  }

  private async assertReserveCustomerInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = this.buildReserveCustomerScopeWhere(tenant);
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
   * 把「哪些行可以看到业主底价」折成 Prisma 条件，供报价区间筛选使用。
   * 绝不把行级权限放进筛选后脱敏：否则无权者能靠「命中 / 不命中区间」反推出隐藏报价。
   * 返回 null 表示当前角色没有任何一行可见报价，价格条件应整体忽略。
   */
  private buildReserveHousingPriceVisibilityWhere(
    tenant: TenantContext,
    ctx: { enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> },
  ): Prisma.ReserveHousingWhereInput | null {
    if (tenant.isSuperManager) return {};
    if (!ctx.enabled) return null;
    const businessTypes = ['CENTRALIZED', 'WHOLE', 'JOINT'] as const;
    const visibleClauses: Prisma.ReserveHousingWhereInput[] = [];
    for (const businessType of businessTypes) {
      const companySlice = ctx.coreCtx.companyCoreConfig[businessType];
      const posSlice = ctx.coreCtx.positionCorePerms[businessType];
      // 公司未把该字段标为受保护，或职位明确授予：该业务类型所有行都可见。
      if (!companySlice.landlordFields[RESERVE_HOUSING_PRICE_CORE_KEY]) {
        visibleClauses.push({ businessType });
        continue;
      }
      if (posSlice.landlordFields[RESERVE_HOUSING_PRICE_CORE_KEY] === true) {
        visibleClauses.push({ businessType });
        continue;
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

    const visibleWhere = this.buildReserveHousingPriceVisibilityWhere(tenant, ctx);
    if (visibleWhere === null) return null;
    if (tenant.isSuperManager) return { AND: priceConditions };
    return {
      OR: [
        { AND: [visibleWhere, ...priceConditions] },
        { NOT: visibleWhere },
      ],
    };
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
  ): Prisma.ReserveHousingUpdateInput {
    const data: Prisma.ReserveHousingUpdateInput = {};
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
      // 清空表单里展示的六个键，但历史未展示键保留。
      for (const key of RESERVE_HOUSING_DETAIL_KEYS) delete existing[key];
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
   * 空串是「没填」，不是掩码，交给后续校验。
   */
  private assertNoMaskedWriteBack(input: {
    expectedPrice?: string | null;
    ownerPhone?: string | null;
    trusteeshipInfo?: Record<string, unknown> | null;
  }): void {
    if (input.expectedPrice != null && isMaskedPlaceholder(input.expectedPrice)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '业主底价为脱敏占位，不能写回；如需修改请联系有权限的人员',
      );
    }
    if (input.ownerPhone != null && isMaskedPlaceholder(input.ownerPhone)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '联系电话为脱敏占位，不能写回；请填写完整号码',
      );
    }
    const deposit = input.trusteeshipInfo?.deposit;
    if (typeof deposit === 'string' && isMaskedPlaceholder(deposit)) {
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
    if (filters.ownerPhone) {
      // 不再拿完整号码去对掩码做子串匹配：先用同一套 maskPhone 折成掩码，再等值比较。
      const normalized = filters.ownerPhone.replace(/\s+/g, '');
      const masked = normalized.includes('*') ? normalized : maskPhone(normalized);
      conditions.push({ ownerPhoneMasked: { equals: masked, mode: Prisma.QueryMode.insensitive } });
    }
    if (filters.areaName) conditions.push({ areaName: filters.areaName });
    if (filters.propertyAddress) {
      conditions.push({
        propertyAddress: { contains: filters.propertyAddress, mode: Prisma.QueryMode.insensitive },
      });
    }
    if (filters.salesmanMemberId) conditions.push({ salesmanMemberId: filters.salesmanMemberId });
    if (filters.layout) {
      // 「1室1厅」只比较室与厅，不能用拼出来的 1室1厅0卫0厨 和选项全等。
      const match = /^(\d+)室(\d+)厅$/.exec(filters.layout.trim());
      if (match) {
        conditions.push({ layoutRooms: Number(match[1]), layoutHalls: Number(match[2]) });
      }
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

  async listReserveHousings(
    tenant: TenantContext,
    filters: ReserveHousingListFilters & { onlyMineMemberId?: string },
    page = 1,
    pageSize = 20,
  ) {
    assertReserveHousingDateFilters(filters);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildReserveHousingScopeWhere(tenant);
      // 权限上下文与行无关，整页只查一次；报价区间筛选也必须先按同一上下文算可见行。
      const priceCtx = await this.loadReserveHousingPriceContext(tx, tenant);
      const priceWhere = this.buildReserveHousingPriceFilterCondition(tenant, priceCtx, filters);
      const where: Prisma.ReserveHousingWhereInput = {
        AND: [
          scopeWhere,
          ...this.buildReserveHousingFilterConditions(filters, priceWhere),
          workStoreWhere(tenant, filters.storeId),
        ],
      };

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
      const scopeWhere = this.buildReserveHousingScopeWhere(tenant);
      const priceCtx = await this.loadReserveHousingPriceContext(tx, tenant);
      const priceWhere = this.buildReserveHousingPriceFilterCondition(tenant, priceCtx, filters);
      const where: Prisma.ReserveHousingWhereInput = {
        AND: [
          scopeWhere,
          ...this.buildReserveHousingFilterConditions(filters, priceWhere),
          workStoreWhere(tenant, filters.storeId),
        ],
      };
      const rows = await tx.reserveHousing.findMany({
        where,
        select: { id: true, salesmanMemberId: true, plateType: true, auditStatus: true },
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
        })),
        total: rows.length,
        plateTypeCounts,
        auditStatusCounts,
      };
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
      const scopeWhere = this.buildReserveHousingScopeWhere(tenant);
      // 与列表同一口径：先算报价可见行，再拼区间条件；同一 where 也决定导出范围。
      const priceCtx = await this.loadReserveHousingPriceContext(tx, tenant);
      const priceWhere = this.buildReserveHousingPriceFilterCondition(tenant, priceCtx, filters);
      const where: Prisma.ReserveHousingWhereInput = {
        AND: [
          scopeWhere,
          ...this.buildReserveHousingFilterConditions(filters, priceWhere),
          workStoreWhere(tenant, filters.storeId),
        ],
      };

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
    const idList = Prisma.join(housingIds.map((id) => Prisma.sql`${id}::uuid`));
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT l."id"::text AS "id"
      FROM "financial_audit_logs" AS l
      WHERE l."entity_type" = 'ReserveHousing'
        AND l."action_code" LIKE 'CRM_RESERVE_HOUSING%'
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
          WHERE housing_id::uuid IN (${idList})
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
                ? [{ propertyAddress: { contains: filters.propertyAddress, mode: Prisma.QueryMode.insensitive } }]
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
              { entityType: 'ReserveHousing', entityId: { in: targetHousingIds } },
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

  /** 业务员必须属于本公司且在当前数据范围内，避免把房源指派给范围外员工。 */
  private async assertReserveHousingSalesmanAssignable(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    memberId: string,
  ): Promise<void> {
    // 先按公司取出员工（含停用 / 离职），先判断工作门店范围，再判断是否在职。
    // 这样他店人员的在职 / 停用状态不会通过 403 与 400 的差异暴露出来。
    const member = await tx.companyMember.findFirst({
      where: {
        id: memberId,
        companyId: tenant.companyId,
      },
      select: { id: true, storeId: true, employmentStatus: true, isDisabled: true },
    });
    if (!member) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '所选业务员不存在或已停用');
    }
    // 当前登录人自己不受工作门店限制：默认业务员可能就是主店员工，允许继续登记到当前工作店。
    if (memberId !== tenant.memberId) {
      // 公司角色切到单店后也必须与当前工作范围相交，不能因角色身份直接放行他店员工。
      const allowedStores = resolveAllowedStoreIds(tenant);
      if (allowedStores !== null && !allowedStores.includes(member.storeId)) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '所选业务员超出当前数据权限范围');
      }
    }
    if (!['ACTIVE', 'PROBATION'].includes(member.employmentStatus) || member.isDisabled) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '所选业务员不存在或已停用');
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

  async createReserveHousing(
    tenant: TenantContext,
    input: {
      storeId?: string;
      groupId?: string | null;
      businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      plateType: 'PRIVATE' | 'PUBLIC';
      propertyAddress: string;
      ownerSurname?: string | null;
      ownerPhone?: string | null;
      sourceChannelCode?: string | null;
      renovationState?: string | null;
      expectedPrice?: string | null;
      salesmanMemberId?: string | null;
    } & ReserveHousingQftFields,
  ) {
    this.assertNoMaskedWriteBack(input);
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
      await this.assertReserveHousingSalesmanAssignable(tx, tenant, salesmanMemberId);
      const qftData = this.buildReserveHousingQftData(input);
      const created = await tx.reserveHousing.create({
        data: {
          companyId: tenant.companyId,
          storeId,
          groupId: input.groupId ?? (storeId === tenant.storeId ? tenant.groupId : null),
          businessType: input.businessType,
          plateType: input.plateType,
          auditStatus: 'PENDING',
          propertyAddress: input.propertyAddress,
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
    id: string,
  ): Promise<Prisma.ReserveHousingGetPayload<{ include: { store: { select: { storeName: true } } } }> | null> {
    await tx.$queryRaw`
      SELECT "id" FROM "reserve_housings"
      WHERE "id" = ${id}::uuid AND "deleted_at" IS NULL
      FOR UPDATE
    `;
    return tx.reserveHousing.findFirst({
      where: { id, deletedAt: null },
      include: { store: { select: { storeName: true } } },
    });
  }

  async updateReserveHousing(
    tenant: TenantContext,
    id: string,
    input: {
      businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      propertyAddress?: string;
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
    this.assertNoMaskedWriteBack(input);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await this.lockReserveHousingRowForUpdate(tx, id);
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, existing.id);
      this.assertCanWriteReserveHousingPrice(
        tenant,
        await this.resolveReserveHousingPriceVisible(tx, tenant, existing),
        input,
      );
      this.assertCanWriteReserveHousingDeposit(
        tenant,
        await this.resolveReserveHousingDepositVisible(tx, tenant, existing),
        input,
      );
      if (input.salesmanMemberId !== undefined && input.salesmanMemberId !== null) {
        await this.assertReserveHousingSalesmanAssignable(tx, tenant, input.salesmanMemberId);
      }
      const nextLogs = this.prependFollowUpLog(existing.followUpLogs, input.followUpNote, tenant.displayName);
      const qftData = this.buildReserveHousingQftData(input, existing);

      const updated = await tx.reserveHousing.update({
        where: { id },
        data: {
          ...(input.businessType !== undefined ? { businessType: input.businessType } : {}),
          ...(input.propertyAddress !== undefined ? { propertyAddress: input.propertyAddress } : {}),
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
      // 写后按最新归属重新核对行级范围：SELF 用户若在同一次编辑中把房源交给别人，
      // 更新后的行已经不在自己范围内，不能再借更新响应带回报价等业务数据。
      await this.assertReserveHousingInScope(tx, tenant, updated.id);
      return {
        id: updated.id,
        businessType: updated.businessType,
        propertyAddress: updated.propertyAddress,
        plateType: updated.plateType,
        auditStatus: updated.auditStatus,
        renovationState: updated.renovationState,
        expectedPrice: this.redactReserveHousingPrice(
          updated.expectedPrice,
          await this.resolveReserveHousingPriceVisible(tx, tenant, updated),
        ),
        followUpAt: updated.followUpAt?.toISOString() ?? null,
        followUpLogs: Array.isArray(updated.followUpLogs) ? updated.followUpLogs : [],
      };
    });
  }


  async deleteReserveHousing(tenant: TenantContext, id: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, existing.id);
      await tx.reserveHousing.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      await tx.approvalInstance.updateMany({
        where: { bizEntityType: 'ReserveHousing', bizEntityId: id, auditStatus: { in: ['PENDING', 'IN_REVIEW'] } },
        data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
      });
    });
  }

  async submitReserveHousingApproval(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const reserve = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!reserve) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, reserve.id);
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
    tenant: TenantContext,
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
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const reserve = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!reserve) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, reserve.id);
      // 转房会写正式房源的房东底价：看不到底价的人不能自带一个值覆盖真值。
      // 转房的 null 表示「沿用储备房源原值」，不是写空，所以只有非空自带值才拦。
      this.assertCanWriteReserveHousingPrice(
        tenant,
        await this.resolveReserveHousingPriceVisible(tx, tenant, reserve),
        { expectedPrice: input.ownerFloorPrice ?? undefined },
      );
      if (reserve.auditStatus !== 'APPROVED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '储备房源需先经过储备审批通过后方可转为正式房源',
        );
      }

      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
      });
      if (ledger && ledger.usedAmount + ledger.reservedAmount + 1 > ledger.totalPurchased) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.QUOTA_EXCEEDED, 'ROOM_COUNT quota exceeded');
      }

      if (reserve.businessType === 'CENTRALIZED') {
        assertFocusAddHousingPermission(tenant);
      }

      const houseCode = `FY-CB-${Date.now().toString().slice(-5)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const housing = await tx.housing.create({
        data: {
          companyId: tenant.companyId,
          storeId: reserve.storeId,
          groupId: reserve.groupId ?? tenant.groupId,
          communityId: input.communityId,
          businessType: reserve.businessType,
          houseCode,
          building: input.building ?? null,
          unitName: input.unitName ?? null,
          doorNumber: input.doorNumber,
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
          groupId: reserve.groupId ?? tenant.groupId,
          businessType: reserve.businessType,
          houseCode,
          roomNumber: input.roomNumber,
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

      await tx.reserveHousing.update({
        where: { id: reserve.id },
        data: { deletedAt: new Date(), renovationState: '已转正式房源' },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'ReserveHousing', reserve.id, 'reserve_housing.converted', {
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
    const phone = filters.phone?.trim();
    return [
      workStoreWhere(tenant, filters.storeId),
      ...(filters.demandKind ? [{ demandKind: filters.demandKind }] : []),
      ...(filters.purposeCode ? [{ purposeCode: filters.purposeCode }] : []),
      ...(filters.groupId ? [{ groupId: filters.groupId }] : []),
      ...(filters.clientSurname?.trim()
        ? [{ clientSurname: { contains: filters.clientSurname.trim(), mode: Prisma.QueryMode.insensitive } }]
        : []),
      ...(phone
        ? [tenant.isSuperManager ? { phoneHash: hmacBlindIndex(phone) } : { id: { in: [] as string[] } }]
        : []),
      ...(filters.publicOrPrivate ? [{ publicOrPrivate: filters.publicOrPrivate }] : []),
      ...(filters.clientState ? [{ clientState: filters.clientState }] : []),
      ...(filters.urgencyLevel ? [{ urgencyLevel: filters.urgencyLevel }] : []),
      ...(filters.demandTypeCode ? [{ demandTypeCode: filters.demandTypeCode }] : []),
      ...(filters.salesmanMemberId ? [{ salesmanMemberId: filters.salesmanMemberId }] : []),
      ...(filters.onlyMine
        ? [{ OR: [{ salesmanMemberId: tenant.memberId }, { followerMemberId: tenant.memberId }] }]
        : []),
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
    const layoutRooms = asReserveCustomerLayoutRooms(c.demandTypeCode);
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
      layoutLabel: formatReserveCustomerLayoutLabel(c.demandTypeCode, layoutRooms),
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

  private buildReserveCustomerWhere(tenant: TenantContext, filters: ReserveCustomerListFilters) {
    return {
      AND: [this.buildReserveCustomerScopeWhere(tenant), ...this.buildReserveCustomerFilterConditions(tenant, filters)],
    } satisfies Prisma.ReserveCustomerWhereInput;
  }

  async listReserveCustomers(tenant: TenantContext, filters: ReserveCustomerListFilters, page = 1, pageSize = 20) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where = this.buildReserveCustomerWhere(tenant, filters);

      const [items, total] = await Promise.all([
        tx.reserveCustomer.findMany({
          where,
          include: { store: { select: { storeName: true } } },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.reserveCustomer.count({ where }),
      ]);

      const memberName = await this.loadMemberNames(
        tx,
        items.flatMap((c) => [c.createdByMemberId, c.salesmanMemberId]),
      );
      return { items: items.map((c) => this.serializeReserveCustomerRow(c, memberName)), total };
    });
  }

  /** 导出与列表同口径：同一套作用域、同一套筛选、不含电话（含掩码）。 */
  async exportReserveCustomersXlsx(tenant: TenantContext, filters: ReserveCustomerListFilters): Promise<Buffer> {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rows = await tx.reserveCustomer.findMany({
        where: this.buildReserveCustomerWhere(tenant, filters),
        include: { store: { select: { storeName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 5000,
      });
      const memberName = await this.loadMemberNames(
        tx,
        rows.flatMap((c) => [c.createdByMemberId, c.salesmanMemberId]),
      );

      const matrix: Array<Array<string | number>> = rows.map((c) => {
        const row = this.serializeReserveCustomerRow(c, memberName);
        return [
          row.storeName,
          row.clientSurname,
          row.seekRentAddress ?? '',
          row.rentTypeLabel,
          row.layoutLabel,
          CrmService.formatRange(c.minArea, c.maxArea),
          CrmService.formatRange(c.minMoney, c.maxMoney),
          row.sourceChannelLabel,
          row.purposeLabel,
          row.salesmanName ?? '',
          row.urgencyLevel ? CrmService.RESERVE_CUSTOMER_URGENCY_LABEL[row.urgencyLevel] ?? row.urgencyLevel : '',
          row.followUpCount,
          CrmService.RESERVE_CUSTOMER_STATE_LABEL[row.clientState] ?? row.clientState,
          row.dataSource,
          row.createdByName ?? '',
          row.createdAt.slice(0, 10),
        ];
      });
      return buildQftExcelBuffer([...RESERVE_CUSTOMER_EXPORT_HEADERS], matrix);
    });
  }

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

  /** 电话掩码（138****0000）不能当真值写回，创建与编辑都拒绝。 */
  private assertNoReserveCustomerMaskedWriteBack(input: { phone?: string | null }): void {
    if (input.phone != null && isMaskedPlaceholder(input.phone)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '联系电话为脱敏占位，不能写回；请填写完整号码',
      );
    }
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
    this.assertNoReserveCustomerMaskedWriteBack(input);
    const qft = 'rentScope' in input ? input : null;
    const legacy = 'rentScope' in input ? null : input;
    if (qft && qft.demandKind !== 'RENT') {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '求购录入表单待采集，暂不接受求购',
      );
    }
    const businessType = qft ? (qft.rentScope === 'ANY' ? null : qft.rentScope) : legacy?.businessType ?? null;
    const demandTypeCode = qft ? qft.layoutRooms : legacy?.demandTypeCode ?? null;
    this.assertReserveCustomerCreateStorage(input);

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
        const salesman = await tx.companyMember.findFirst({
          where: {
            id: qft.salesmanMemberId,
            companyId: tenant.companyId,
            storeId,
            employmentStatus: { in: ['ACTIVE', 'PROBATION'] },
            isDisabled: false,
          },
          select: { id: true },
        });
        if (!salesman) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选业务员不存在或不在该门店');
        }
        salesmanMemberId = salesman.id;
      }

      const policy = await this.loadProtectPolicyInTx(tx, tenant.companyId);
      const pHash = hmacBlindIndex(input.phone);

      if (policy.preventDuplicatePhone) {
        const dup = await tx.reserveCustomer.findFirst({
          where: { companyId: tenant.companyId, deletedAt: null, phoneHash: pHash },
          select: { id: true, clientSurname: true },
        });
        if (dup) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            `客户手机号已存在（防撞单保护已开启）：${dup.clientSurname}`,
          );
        }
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
          demandKind: 'RENT',
          contactType: qft?.contactType ?? null,
          dataSource: (qft?.dataSource ?? '').trim() || RESERVE_CUSTOMER_DEFAULT_DATA_SOURCE,
          createdByMemberId: tenant.memberId,
          clientSurname: input.clientSurname,
          salutation: input.salutation ?? null,
          phoneEncrypted: encryptPii(input.phone),
          phoneHash: pHash,
          phoneMasked: maskPhone(input.phone),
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
    this.assertNoReserveCustomerMaskedWriteBack(input);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.reserveCustomer.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
      await this.assertReserveCustomerInScope(tx, tenant, existing.id);
      this.assertReserveCustomerUpdateStorage(input, existing.businessType);

      const nextMinArea = input.minArea !== undefined ? input.minArea : existing.minArea?.toString() ?? null;
      const nextMaxArea = input.maxArea !== undefined ? input.maxArea : existing.maxArea?.toString() ?? null;
      if (nextMinArea && nextMaxArea && Number(nextMinArea) > Number(nextMaxArea)) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '面积下限不能大于上限');
      }

      const policy = await this.loadProtectPolicyInTx(tx, tenant.companyId);
      if (input.phone !== undefined && policy.preventDuplicatePhone) {
        const pHash = hmacBlindIndex(input.phone);
        const dup = await tx.reserveCustomer.findFirst({
          where: { companyId: tenant.companyId, deletedAt: null, phoneHash: pHash, id: { not: id } },
          select: { id: true },
        });
        if (dup) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '客户手机号已存在（防撞单保护已开启）',
          );
        }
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
          ...(input.clientSurname !== undefined ? { clientSurname: input.clientSurname } : {}),
          ...(input.salutation !== undefined ? { salutation: input.salutation } : {}),
          ...(input.phone !== undefined
            ? {
                phoneEncrypted: encryptPii(input.phone),
                phoneHash: hmacBlindIndex(input.phone),
                phoneMasked: maskPhone(input.phone),
              }
            : {}),
          ...(input.seekRentAddress !== undefined ? { seekRentAddress: input.seekRentAddress } : {}),
          ...(businessTypePatch !== undefined ? { businessType: businessTypePatch } : {}),
          ...(input.contactType !== undefined ? { contactType: input.contactType } : {}),
          ...(input.dataSource !== undefined ? { dataSource: input.dataSource } : {}),
          ...(demandTypeCodePatch !== undefined ? { demandTypeCode: demandTypeCodePatch } : {}),
          ...(input.purposeCode !== undefined ? { purposeCode: input.purposeCode } : {}),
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
      const existing = await tx.reserveCustomer.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
      await this.assertReserveCustomerInScope(tx, tenant, existing.id);
      await tx.reserveCustomer.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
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
          select: { salesmanMemberId: true, deletedAt: true, renovationState: true, createdAt: true },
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

      // 软删的储备房源不进排行（验收清单第 12 条）。转正式房源的转化数单独统计。
      const liveHousings = reserveHousings.filter((r) => r.deletedAt === null);
      const monthKeys = recentMonthKeys(6);
      const currentMonth = monthKeys[monthKeys.length - 1];

      const rankings = members.map((m) => {
        const rhList = liveHousings.filter((r) => r.salesmanMemberId === m.id);
        const convertedList = reserveHousings.filter(
          (r) => r.salesmanMemberId === m.id && r.deletedAt !== null && r.renovationState === '已转正式房源',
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
      privateProtectDays: number;
      autoReleasePublicDays: number;
      maxPrivateCustomersPerStaff: number;
      /** 省略时保留库里原值：客源入口保存其余四项不得回滚拿房审核。 */
      reserveHousingRequireAudit?: boolean;
      preventDuplicatePhone: boolean;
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
      // 只把本次提交的键拼成 patch，在数据库端与当前行 `||` 合并。
      // 先读整包再 upsert 会在并发时用过期快照把另一位管理员刚改的键覆盖回去；
      // 省略 reserveHousingRequireAudit 时也绝不能补默认值或覆盖原值。
      const auditFragment =
        input.reserveHousingRequireAudit !== undefined
          ? Prisma.sql`, 'reserveHousingRequireAudit', ${input.reserveHousingRequireAudit}::boolean`
          : Prisma.empty;
      const patch = Prisma.sql`jsonb_build_object(
        'privateProtectDays', ${input.privateProtectDays}::int,
        'autoReleasePublicDays', ${input.autoReleasePublicDays}::int,
        'maxPrivateCustomersPerStaff', ${input.maxPrivateCustomersPerStaff}::int,
        'preventDuplicatePhone', ${input.preventDuplicatePhone}::boolean
        ${auditFragment}
      )`;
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
          ${patch},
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
   * 用 jsonb_set 在数据库端合并，避免前端过期快照把另一位管理员刚改的
   * 防撞单开关、私客上限、保护天数整包回滚。
   */
  async updateReserveHousingAuditRule(
    tenant: TenantContext,
    input: { reserveHousingRequireAudit: boolean },
  ) {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可修改全公司 CRM 防撞单与私客保护规则',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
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
          jsonb_build_object('reserveHousingRequireAudit', ${input.reserveHousingRequireAudit}::boolean),
          ${tenant.memberId}::uuid,
          now()
        )
        ON CONFLICT ("company_id", "scope_type", "scope_id", "rule_domain", "rule_key")
        DO UPDATE SET
          "rule_payload" = jsonb_set(
            "business_rule_configs"."rule_payload",
            '{reserveHousingRequireAudit}',
            to_jsonb(${input.reserveHousingRequireAudit}::boolean),
            true
          ),
          "updated_by_id" = ${tenant.memberId}::uuid,
          "updated_at" = now()
        RETURNING "rule_payload" AS "rulePayload"
      `;
      return rows[0]?.rulePayload ?? null;
    });
  }

  async batchTransferReserveSalesman(
    tenant: TenantContext,
    target: 'HOUSING' | 'CUSTOMER',
    input: {
      targetType?: 'RESERVE_CUSTOMER' | 'RESERVE_HOUSING';
      ids: string[];
      newSalesmanMemberId: string;
      newFollowerMemberId?: string | null;
      oldSalesmanMemberId?: string;
    },
  ) {
    if (input.oldSalesmanMemberId && input.oldSalesmanMemberId === input.newSalesmanMemberId) {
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

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const writeMemberIds = Array.from(
        new Set(
          [input.newSalesmanMemberId, ...(input.newFollowerMemberId ? [input.newFollowerMemberId] : [])]
            .filter((v): v is string => Boolean(v)),
        ),
      );
      const memberIdsToCheck = Array.from(
        new Set([...writeMemberIds, ...(input.oldSalesmanMemberId ? [input.oldSalesmanMemberId] : [])]),
      );
      const members = await tx.companyMember.findMany({
        where: {
          companyId: tenant.companyId,
          id: { in: memberIdsToCheck },
        },
        select: { id: true, storeId: true, employmentStatus: true, isDisabled: true },
      });
      const memberById = new Map(members.map((member) => [member.id, member]));
      // 原业务员只用于按历史归属筛选 / 移交，允许其已离职或停用，但仍须属于当前企业。
      if (input.oldSalesmanMemberId && !memberById.has(input.oldSalesmanMemberId)) {
        throw new DomainHttpException(
          HttpStatus.NOT_FOUND,
          ERROR_CODES.NOT_FOUND,
          '指定业务员或跟进人不存在或不属于当前企业',
        );
      }

      const housingScope = this.buildReserveHousingScopeWhere(tenant);
      const customerScope = this.buildReserveCustomerScopeWhere(tenant);
      const foundCount =
        target === 'HOUSING'
          ? await tx.reserveHousing.count({
              where: {
                AND: [housingScope, { companyId: tenant.companyId, id: { in: uniqueIds } }],
              },
            })
          : await tx.reserveCustomer.count({
              where: {
                AND: [customerScope, { companyId: tenant.companyId, id: { in: uniqueIds } }],
              },
            });
      if (foundCount !== uniqueIds.length) {
        throw new DomainHttpException(
          HttpStatus.NOT_FOUND,
          ERROR_CODES.NOT_FOUND,
          '部分或全部目标线索不存在或超出数据权限范围',
        );
      }

      // 目标线索先按范围判 404，再做写入员工的跨店校验；避免他店线索被他店员工探测。
      // 新业务员与跟进人是本次写入值，必须落在当前工作范围相交的门店集合内（自己除外）。
      // 门店范围先于在职状态判断：他店员工无论在职、停用还是离职，都统一返回 403，
      // 不能通过 403 / 400 的差异暴露候选名单之外的人员资格。
      const allowedStores = resolveAllowedStoreIds(tenant);
      if (allowedStores !== null) {
        const storeCheckedIds = new Set(writeMemberIds.filter((id) => id !== tenant.memberId));
        const outOfScope = members.some(
          (member) => storeCheckedIds.has(member.id) && !allowedStores.includes(member.storeId),
        );
        if (outOfScope) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            '所选业务员或跟进人超出当前数据权限范围',
          );
        }
      }

      // 新业务员 / 新跟进人必须与单条改派、候选使用同一份资格：在职或试用、未停用。
      const unqualifiedWriteTarget = writeMemberIds.some((id) => {
        const member = memberById.get(id);
        return !member || !['ACTIVE', 'PROBATION'].includes(member.employmentStatus) || member.isDisabled;
      });
      if (unqualifiedWriteTarget) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '所选业务员或跟进人不存在或已停用',
        );
      }

      const resolvedFollowerId =
        input.newFollowerMemberId !== undefined ? input.newFollowerMemberId : input.newSalesmanMemberId;

      let updatedCount = 0;
      let updatedIds: string[] = [];
      if (target === 'HOUSING') {
        const rows = await tx.reserveHousing.updateManyAndReturn({
          where: {
            AND: [
              housingScope,
              {
                companyId: tenant.companyId,
                deletedAt: null,
                id: { in: uniqueIds },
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
      } else {
        const rows = await tx.reserveCustomer.updateManyAndReturn({
          where: {
            AND: [
              customerScope,
              {
                companyId: tenant.companyId,
                deletedAt: null,
                id: { in: uniqueIds },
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
        entityType: target === 'HOUSING' ? 'ReserveHousing' : 'ReserveCustomer',
        entityId: input.newSalesmanMemberId,
        actionCode: target === 'HOUSING' ? 'CRM_RESERVE_HOUSING_BATCH_SALESMAN' : 'CRM_RESERVE_CUSTOMER_BATCH_SALESMAN',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          target,
          targetType: input.targetType ?? (target === 'HOUSING' ? 'RESERVE_HOUSING' : 'RESERVE_CUSTOMER'),
          oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
          newSalesmanMemberId: input.newSalesmanMemberId,
          newFollowerMemberId: resolvedFollowerId ?? null,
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

      return {
        target,
        targetType: input.targetType ?? (target === 'HOUSING' ? 'RESERVE_HOUSING' : 'RESERVE_CUSTOMER'),
        updatedCount,
        // 返回实际更新成功的 ID，前端部分批次失败时据此只重试剩余项，避免重复写入。
        updatedIds,
        oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
        newSalesmanMemberId: input.newSalesmanMemberId,
        newFollowerMemberId: resolvedFollowerId ?? null,
      };
    });
  }
}

import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES, type DeliveryAssetsSnapshot, type UpsertDeliveryAssetsRequest } from '@mengine/contracts';
import { Prisma, type TenantTxClient } from '@mengine/database';
import {
  addMoney,
  buildRoomDataScopeWhere,
  encryptPii,
  evaluateFieldPermissions,
  hmacBlindIndex,
  maskBankAccount,
  maskPersonName,
  maskPhone,
  projectRoomWithFieldMasking,
  REDACTED_MONEY,
  redactAggregate,
  redactMoney,
  resolveEffectiveRules,
  resolveFieldVisible,
  sha256Hex,
  subMoney,
  toDecimal,
  toMoneyStr,
  toRateStr,
  type ScopeTier,
  normalizeOverdueFeeConfig,
  validateOverdueFeeConfig,
} from '@mengine/domain-rules';
import {
  assertHousingOperationalInScope,
  assertRoomOperationalInScope,
  assertStoreIdInTenantScope,
  buildContractOperationalScopeWhere,
  buildFinanceBillScopeWhere,
  buildFinanceFlowScopeWhere,
  buildPrimaryRoomOperationalScopeWhere,
  isStoreIdInTenantScope,
  isUnrestrictedScope,
  lockRoomForUpdate,
} from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import { buildQftExcelBuffer, parseUploadedExcelRows } from '../../common/excel.util';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import { lockReserveProtectPolicyExclusive } from '../../common/reserve-protect-lock';
import type { TenantContext } from '../../common/tenant.context';
import { defaultWorkStoreId, workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { workOrderMoneyVisible } from '../operations/operations.service';
import {
  assertMembersInCompany,
  PropertyStaffService,
  type BizType,
} from './property-staff.service';
import {
  assertFocusAddHousingPermission,
  assertHousingInScope,
  canAccessCoreField,
  loadCoreFieldAccessContext,
  PropertyRegistrationService,
  stripUntrustedRegistrationBodyFlags,
} from './property-registration.service';
import { lockRoomDeliveryAssets } from './room-delivery-assets';
import {
  applyEarnestRefundAccountingInTx,
  assertEarnestRefundWithinRefundableInTx,
  assertNoActiveEarnestReceivableInTx,
  resolveCurrentEarnestReceivableInTx,
} from './earnest-deposit.helper';
import { RoomMediaService } from './room-media.service';
import { FinanceService } from '../finance/finance.service';
import { getCouponRentBalance } from '../finance/bill-item-balance';
import {
  financeBillNameRelations,
  financeBillNameSelect,
  isFinanceBillNameVisible,
  type FinanceBillNameShape,
} from '../finance/finance-bill-redaction';
import {
  collectionStatusLabel,
  formatBillValidityPeriod,
  isBillExcludedFromSummary,
  payableCollectionStatusLabel,
  splitReceivableBillAmounts,
} from './qft-room-detail.helpers';
import { isFirstHostingPayableCycleBill } from './hosting-bill-term';
import {
  QFT_ROOM_LIST_DEFAULT_PAGE_SIZE,
  QFT_ROOM_STATS_FOLLOW_FILTERS,
  roomPillStatsFilters,
  roomStatsScopeOnlyFilters,
} from './room-list-pagination';
import {
  buildVacantDaysPrismaWhere,
  countVacancyBucketsInSql,
  deriveRoomVacantDays,
  loadRoomVacantSinceMap,
} from './vacant-days.helper';

/**
 * 整租 / 合租 / 集中列表与底栏聚合共用的筛选入参。
 *
 * 列表（`listRooms`）与统计（`getRoomStatistics`）都必须只通过
 * `buildRoomQueryWhere` 生成 where，禁止在两处各写一份筛选条件：
 * 任一处漏掉一个筛选项，底栏「合计 N 间」就会和列表条数对不上，
 * 而这两个数在同一个底栏里并排显示，用户一眼能看出来。
 */
export interface RoomListFilters {
  businessType?: string;
  leaseState?: string;
  subState?: string;
  storeId?: string;
  keyword?: string;
  minPrice?: string;
  maxPrice?: string;
  minVacantDays?: string;
  maxVacantDays?: string;
  vacantDaysRange?: string;
  onlyDirty?: string;
  onlyFrozen?: string;
  onlyWegArrears?: string;
  orientation?: string;
  minFloor?: string;
  maxFloor?: string;
  minArea?: string;
  maxArea?: string;
  minFloorPrice?: string;
  maxFloorPrice?: string;
  hasPrivateBath?: string;
  hasBalcony?: string;
  hasAirConditioner?: string;
  hasSmartLock?: string;
  hasSmartMeter?: string;
  salesmanMemberId?: string;
  butlerMemberId?: string;
  houseTag?: string;
  burnHouseOnly?: string;
  onlyConfiguring?: string;
  onlyExpired?: string;
  searchField?: string;
  searchValue?: string;
  staffRole?: string;
  staffMemberId?: string;
  decorationState?: string;
  roomTypeName?: string;
  /** 区域（小区 `area_name`，G-CE06 / CE-34）。 */
  areaName?: string;
  /**
   * 租价（在租租客合同的月租 `rent_price`，G-CE06 / CE-41）。
   * 与「定价区间」`minPrice` / `maxPrice`（`room.pricing_amount`）是两个字段。
   */
  minRentPrice?: string;
  maxRentPrice?: string;
  /** 核验状态（`property_verify_records.verify_status`，G-CE06 / CE-58）。 */
  verifyStatus?: string;
}

/**
 * 「更多筛选 · 核验状态」的四个选项（G-CE06 实测）。
 * 只接受后端真实存在的核验状态枚举；Housing.filingStatusCode 的旧数字码只用于
 * 与列表展示口径对齐，不新增枚举。
 */
const ROOM_VERIFY_STATUS_FILTER_VALUES = new Set(['UNVERIFIED', 'VERIFYING', 'VERIFIED', 'FAILED']);

function maskIdNumberText(value: string): string {
  const compact = value.trim();
  if (compact.length <= 4) return '****';
  const head = compact.slice(0, Math.min(6, compact.length - 4));
  const tail = compact.slice(-4);
  return `${head}${'*'.repeat(Math.max(4, compact.length - head.length - 4))}${tail}`;
}

/** 旧备案状态码折算成核验状态枚举（仅用于筛选口径，不写回数据库）。 */
function normalizeFilingStatusCodeForFilter(code: string | null | undefined): string {
  switch (code) {
    case '0':
      return 'UNVERIFIED';
    case '1':
      return 'VERIFYING';
    case '2':
      return 'VERIFIED';
    case '3':
      return 'FAILED';
    default:
      return code?.trim() || 'UNVERIFIED';
  }
}

/** 底栏聚合只依赖工作范围 + 业态 + 店面时的筛选（`QFT_ROOM_STATS_FOLLOW_FILTERS=false` 时使用）。 */

/**
 * 底栏计数的累加器。`groupBy` 返回的每一行只带「业态 + 房态 + 各布尔标记」，
 * 这里把它们折成接口对外的一组数字，避免在服务层重复写 7 个 count 查询。
 */
function newRoomStatsTally() {
  const byBusinessType: Record<
    'JOINT' | 'WHOLE' | 'CENTRALIZED',
    { total: number; leased: number; vacant: number; reserved: number; expired: number; frozen: number; configuring: number }
  > = {
    JOINT: { total: 0, leased: 0, vacant: 0, reserved: 0, expired: 0, frozen: 0, configuring: 0 },
    WHOLE: { total: 0, leased: 0, vacant: 0, reserved: 0, expired: 0, frozen: 0, configuring: 0 },
    CENTRALIZED: { total: 0, leased: 0, vacant: 0, reserved: 0, expired: 0, frozen: 0, configuring: 0 },
  };
  const tally = {
    totalRooms: 0,
    vacantRooms: 0,
    reservedRooms: 0,
    leasedRooms: 0,
    expiredRooms: 0,
    frozenRooms: 0,
    dirtyRooms: 0,
    configuringRooms: 0,
    treatCheckoutRooms: 0,
    treatBarterRooms: 0,
    treatSubleaseRooms: 0,
    byBusinessType,
    vacancyBuckets: { d0_7: 0, d8_15: 0, d16_30: 0, d30plus: 0 },
    add(
      row: {
        businessType: 'JOINT' | 'WHOLE' | 'CENTRALIZED';
        leaseState: string;
        isFrozen: boolean;
        isDirty?: boolean | null;
        isConfiguring?: boolean | null;
        treatCheckOut?: boolean | null;
        treatBarter?: boolean | null;
        treatSublease?: boolean | null;
      },
      count: number,
    ) {
      tally.totalRooms += count;
      if (row.leaseState === 'VACANT') tally.vacantRooms += count;
      if (row.leaseState === 'RESERVED') tally.reservedRooms += count;
      if (row.leaseState === 'LEASED') tally.leasedRooms += count;
      if (row.leaseState === 'EXPIRED') tally.expiredRooms += count;
      if (row.isFrozen) tally.frozenRooms += count;
      if (row.isDirty) tally.dirtyRooms += count;
      if (row.isConfiguring) tally.configuringRooms += count;
      if (row.treatCheckOut) tally.treatCheckoutRooms += count;
      if (row.treatBarter) tally.treatBarterRooms += count;
      if (row.treatSublease) tally.treatSubleaseRooms += count;
      const b = byBusinessType[row.businessType];
      if (b) {
        b.total += count;
        if (row.leaseState === 'LEASED') b.leased += count;
        if (row.leaseState === 'VACANT') b.vacant += count;
        if (row.leaseState === 'RESERVED') b.reserved += count;
        if (row.leaseState === 'EXPIRED') b.expired += count;
        if (row.isFrozen) b.frozen += count;
        if (row.isConfiguring) b.configuring += count;
      }
    },
  };
  return tally;
}

@Injectable()
export class PropertyService {
  private readonly staffHelper: PropertyStaffService;
  private readonly regHelper: PropertyRegistrationService;

  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly roomMediaService: RoomMediaService,
    private readonly financeService: FinanceService,
  ) {
    this.staffHelper = new PropertyStaffService(this.prisma);
    this.regHelper = new PropertyRegistrationService(this.prisma);
  }

  private async assertRoomInScope(tx: TenantTxClient, tenant: TenantContext, roomId: string): Promise<void> {
    if ((tenant.isSuperManager || tenant.dataRange === 'COMPANY') && !tenant.workContextOptions) return;
    const scopeWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
    const ok = await tx.room.findFirst({
      where: { AND: [workStoreWhere(tenant), scopeWhere, { id: roomId }] },
      select: { id: true },
    });
    if (!ok) {
      throw new DomainHttpException(
        HttpStatus.NOT_FOUND,
        ERROR_CODES.NOT_FOUND,
        'Room not found or outside data scope',
      );
    }
  }

  private async assertRoomWriteInScope(tx: TenantTxClient, tenant: TenantContext, roomId: string): Promise<void> {
    await assertRoomOperationalInScope(
      tx as unknown as Prisma.TransactionClient,
      tenant,
      roomId,
      'Room not found or outside operational scope',
    );
  }

  private buildRecycleBinHousingWhere(tenant: TenantContext): Prisma.HousingWhereInput {
    const base: Prisma.HousingWhereInput = { deletedAt: { not: null } };
    if (tenant.isSuperManager || tenant.dataRange === 'COMPANY') {
      return base;
    }

    const p = tenant.visibleRangePolicy;
    const allowedStoreIds = Array.isArray(p.canSeeStoreIds) ? p.canSeeStoreIds : [];
    const primaryStoreIds =
      tenant.dataRange === 'CITY'
        ? Array.from(new Set([tenant.storeId, ...(tenant.cityStoreIds || []), ...allowedStoreIds]))
        : tenant.dataRange === 'STORE'
          ? Array.from(new Set([tenant.storeId, ...allowedStoreIds]))
          : [tenant.storeId];
    const primaryStoreFilter: Prisma.HousingWhereInput =
      primaryStoreIds.length === 1 ? { storeId: primaryStoreIds[0] } : { storeId: { in: primaryStoreIds } };

    const selfHousingBranch: Prisma.HousingWhereInput =
      p.viewRefineDataMode === 3
        ? { OR: [{ salesmanMemberId: tenant.memberId }, { helperMemberId: tenant.memberId }] }
        : p.viewRefineDataMode === 2
          ? { butlerMemberId: tenant.memberId }
          : {
              OR: [
                { creatorMemberId: tenant.memberId },
                { salesmanMemberId: tenant.memberId },
                { helperMemberId: tenant.memberId },
                { butlerMemberId: tenant.memberId },
              ],
            };
    const selfRoomMemberOr: Prisma.RoomWhereInput[] = [
      { salesmanMemberId: tenant.memberId },
      { helperMemberId: tenant.memberId },
      { butlerMemberId: tenant.memberId },
      ...(tenant.dataRange === 'SELF' ? [] : [{ roomButlerMemberId: tenant.memberId }]),
    ];
    const selfRoomBranch: Prisma.HousingWhereInput = {
      rooms: {
        some: {
          OR: selfRoomMemberOr,
        },
      },
    };

    if (tenant.dataRange === 'SELF') {
      return {
        AND: [base, { storeId: tenant.storeId }, { OR: [selfHousingBranch, selfRoomBranch] }],
      };
    }

    if (tenant.dataRange === 'GROUP') {
      const allowedGroups = Array.from(
        new Set([...(tenant.groupId ? [tenant.groupId] : []), ...(p.canSeeStoreGroupIds || [])]),
      );
      if (p.primaryScopeMode !== 'SELF_RELATED' && allowedGroups.length > 0) {
        return {
          AND: [base, { storeId: tenant.storeId }, { OR: [{ groupId: { in: allowedGroups } }, selfHousingBranch, selfRoomBranch] }],
        };
      }
      return {
        AND: [base, { storeId: tenant.storeId }, { OR: [selfHousingBranch, selfRoomBranch] }],
      };
    }

    if (p.primaryScopeMode === 'SELF_RELATED') {
      return {
        AND: [base, primaryStoreFilter, { OR: [selfHousingBranch, selfRoomBranch] }],
      };
    }

    return {
      AND: [base, primaryStoreFilter],
    };
  }

  private buildRecycleBinRoomWhere(tenant: TenantContext): Prisma.RoomWhereInput {
    const base: Prisma.RoomWhereInput = { deletedAt: { not: null } };
    if (tenant.isSuperManager || tenant.dataRange === 'COMPANY') {
      return base;
    }

    const p = tenant.visibleRangePolicy;
    const allowedStoreIds = Array.isArray(p.canSeeStoreIds) ? p.canSeeStoreIds : [];
    const primaryStoreIds =
      tenant.dataRange === 'CITY'
        ? Array.from(new Set([tenant.storeId, ...(tenant.cityStoreIds || []), ...allowedStoreIds]))
        : tenant.dataRange === 'STORE'
          ? Array.from(new Set([tenant.storeId, ...allowedStoreIds]))
          : [tenant.storeId];
    const primaryStoreFilter: Prisma.RoomWhereInput =
      primaryStoreIds.length === 1 ? { storeId: primaryStoreIds[0] } : { storeId: { in: primaryStoreIds } };

    const directRoomSelf: Prisma.RoomWhereInput = {
      OR: [
        { creatorMemberId: tenant.memberId },
        { salesmanMemberId: tenant.memberId },
        { helperMemberId: tenant.memberId },
        { butlerMemberId: tenant.memberId },
        ...(tenant.dataRange === 'SELF' ? [] : [{ roomButlerMemberId: tenant.memberId }]),
      ],
    };
    const housingSelf: Prisma.RoomWhereInput =
      p.viewRefineDataMode === 3
        ? { OR: [{ housing: { salesmanMemberId: tenant.memberId } }, { housing: { helperMemberId: tenant.memberId } }] }
        : p.viewRefineDataMode === 2
          ? { housing: { butlerMemberId: tenant.memberId } }
          : {
              OR: [
                { housing: { creatorMemberId: tenant.memberId } },
                { housing: { salesmanMemberId: tenant.memberId } },
                { housing: { helperMemberId: tenant.memberId } },
                { housing: { butlerMemberId: tenant.memberId } },
              ],
            };

    if (tenant.dataRange === 'SELF') {
      return {
        AND: [base, { storeId: tenant.storeId }, { OR: [directRoomSelf, housingSelf] }],
      };
    }

    if (tenant.dataRange === 'GROUP') {
      const allowedGroups = Array.from(
        new Set([...(tenant.groupId ? [tenant.groupId] : []), ...(p.canSeeStoreGroupIds || [])]),
      );
      if (p.primaryScopeMode !== 'SELF_RELATED' && allowedGroups.length > 0) {
        return {
          AND: [base, { storeId: tenant.storeId }, { OR: [{ groupId: { in: allowedGroups } }, directRoomSelf, housingSelf] }],
        };
      }
      return {
        AND: [base, { storeId: tenant.storeId }, { OR: [directRoomSelf, housingSelf] }],
      };
    }

    if (p.primaryScopeMode === 'SELF_RELATED') {
      return {
        AND: [base, primaryStoreFilter, { OR: [directRoomSelf, housingSelf] }],
      };
    }

    return {
      AND: [base, primaryStoreFilter],
    };
  }

  // ---- F3/F4/F5/F6/F7-precheck/F8 delegations ----
  getDefaultLeaseSettings(tenant: TenantContext, businessType: BizType) {
    return this.regHelper.getDefaultLeaseSettings(tenant, businessType);
  }
  getNextHouseCode(tenant: TenantContext, storeId?: string, businessType?: BizType) {
    return this.regHelper.getNextHouseCode(tenant, storeId, businessType);
  }
  checkLandlordOverlap(tenant: TenantContext, query: Parameters<PropertyRegistrationService['checkLandlordOverlap']>[1]) {
    return this.regHelper.checkLandlordOverlap(tenant, query);
  }
  registerLandlordCheck(tenant: TenantContext, input: Record<string, unknown>) {
    return this.regHelper.registerLandlordCheck(tenant, input);
  }
  previewLandlordExpendBills(tenant: TenantContext, input: Record<string, unknown>) {
    return this.regHelper.previewLandlordExpendBills(tenant, input, false);
  }
  getLandlordDetail(tenant: TenantContext, housingId: string) {
    return this.regHelper.getLandlordDetail(tenant, housingId);
  }
  getRoomSignPrecheck(tenant: TenantContext, roomId: string) {
    return this.regHelper.getRoomSignPrecheck(tenant, roomId);
  }
  listHousingButlers(tenant: TenantContext, query: Parameters<PropertyStaffService['getHousingButler']>[1]) {
    return this.staffHelper.getHousingButler(tenant, query);
  }
  listRoomButlers(tenant: TenantContext, query: Parameters<PropertyStaffService['getRoomButler']>[1]) {
    return this.staffHelper.getRoomButler(tenant, query);
  }
  listButlerRecords(
    tenant: TenantContext,
    targetScope: 'HOUSING' | 'ROOM',
    query: Parameters<PropertyStaffService['listButlerRecords']>[2],
  ) {
    return this.staffHelper.listButlerRecords(tenant, targetScope, query);
  }
  assignButler(tenant: TenantContext, input: Parameters<PropertyStaffService['assignButler']>[1]) {
    return this.staffHelper.assignButler(tenant, input);
  }
  clearButler(tenant: TenantContext, targetScope: 'HOUSING' | 'ROOM', id: string) {
    return this.staffHelper.clearButler(tenant, targetScope, id);
  }
  assignHousingStaff(tenant: TenantContext, housingId: string, input: Parameters<PropertyStaffService['updateHousingStaff']>[2]) {
    return this.staffHelper.updateHousingStaff(tenant, housingId, input);
  }
  assignRoomStaff(tenant: TenantContext, roomId: string, input: Parameters<PropertyStaffService['updateRoomStaff']>[2]) {
    return this.staffHelper.updateRoomStaff(tenant, roomId, input);
  }
  previewSalesmanBatch(tenant: TenantContext, query: Parameters<PropertyStaffService['getSalesmanPreview']>[1]) {
    return this.staffHelper.getSalesmanPreview(tenant, query);
  }
  batchTransferSalesman(tenant: TenantContext, input: Parameters<PropertyStaffService['batchTransferSalesman']>[1]) {
    return this.staffHelper.batchTransferSalesman(tenant, input);
  }
  previewTransferStore(tenant: TenantContext, input: Parameters<PropertyStaffService['previewStoreTransfer']>[1]) {
    return this.staffHelper.previewStoreTransfer(tenant, input);
  }
  transferStore(tenant: TenantContext, input: Parameters<PropertyStaffService['executeStoreTransfer']>[1]) {
    return this.staffHelper.executeStoreTransfer(tenant, input);
  }

  async listCommunities(companyId: string, filters: { cityId?: string; keyword?: string }) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const rows = await tx.propertyCommunity.findMany({
        where: {
          deletedAt: null,
          ...(filters.cityId ? { cityId: filters.cityId } : {}),
          ...(filters.keyword
            ? {
                OR: [
                  { communityName: { contains: filters.keyword, mode: 'insensitive' } },
                  { address: { contains: filters.keyword, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        include: { city: { select: { cityName: true } } },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((c) => ({
        id: c.id,
        cityId: c.cityId,
        cityName: c.city.cityName,
        areaName: c.areaName,
        communityName: c.communityName,
        address: c.address,
      }));
    });
  }

  async createCommunity(
    companyId: string,
    input: { cityId: string; areaName?: string | null; communityName: string; address: string },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const created = await tx.propertyCommunity.create({
        data: {
          companyId,
          cityId: input.cityId,
          areaName: input.areaName ?? null,
          communityName: input.communityName,
          address: input.address,
        },
      });
      return {
        id: created.id,
        cityId: created.cityId,
        areaName: created.areaName,
        communityName: created.communityName,
        address: created.address,
      };
    });
  }

  async listHousings(
    tenant: TenantContext,
    filters: { businessType?: string; storeId?: string },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeRoomWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
      const storeWhere = workStoreWhere(tenant, filters.storeId);
      const useVisibleRange = !tenant.isSuperManager && tenant.dataRange !== 'COMPANY';
      const visibleRoomScope: Prisma.RoomWhereInput = useVisibleRange
        ? scopeRoomWhere
        : { deletedAt: null };
      const where: Prisma.HousingWhereInput =
        filters.businessType === 'CENTRALIZED'
          ? {
              deletedAt: null,
              businessType: 'CENTRALIZED',
              ...storeWhere,
              OR: [
                { rooms: { some: visibleRoomScope } },
                {
                  projectRegistrationDraft: {
                    path: ['incompleteProject'],
                    equals: true,
                  },
                },
              ],
            }
          : {
              deletedAt: null,
              ...(filters.businessType ? { businessType: filters.businessType as Prisma.EnumBusinessTypeFilter } : {}),
              ...storeWhere,
              ...(useVisibleRange ? { rooms: { some: scopeRoomWhere } } : {}),
            };
      const [items, total, coreCtx] = await Promise.all([
        tx.housing.findMany({
          where,
          include: {
            community: { select: { communityName: true, address: true } },
            store: { select: { storeName: true } },
            salesman: { select: { displayName: true } },
            helper: { select: { displayName: true } },
            butler: { select: { displayName: true } },
            _count: { select: { rooms: { where: { AND: [storeWhere, scopeRoomWhere] } } } },
          },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.housing.count({ where }),
        loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId),
      ]);

      const perms = evaluateFieldPermissions(tenant);
      return {
        items: items.map((h) => {
          const selfMatch = {
            isCreator: h.creatorMemberId === tenant.memberId,
            isSalesman: h.salesmanMemberId === tenant.memberId,
            isButler: h.butlerMemberId === tenant.memberId,
          };
          const canSeeFloor =
            perms.viewHouseJoePrice &&
            canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'purchasePrice', selfMatch);
          const canSeeHelperName =
            perms.viewTenantsHelperName &&
            canAccessCoreField(tenant, coreCtx, h.businessType, 'TENANT', 'assistantName', selfMatch);
          const canSeeSalesmanName =
            perms.viewTenantsSalesmanName &&
            canAccessCoreField(tenant, coreCtx, h.businessType, 'TENANT', 'salesmanName', selfMatch);
          return {
            id: h.id,
            storeId: h.storeId,
            storeName: h.store.storeName,
            groupId: h.groupId,
            communityId: h.communityId,
            communityName: h.community.communityName,
            businessType: h.businessType,
            trustType: h.trustType,
            houseCode: h.houseCode,
            doorNumber: h.doorNumber,
            huxing: h.huxing,
            roomCount: h._count.rooms,
            salesmanMemberId: h.salesmanMemberId,
            salesmanName: h.salesman?.displayName
              ? canSeeSalesmanName
                ? h.salesman.displayName
                : maskPersonName(h.salesman.displayName)
              : null,
            helperMemberId: h.helperMemberId,
            helperName: h.helper?.displayName
              ? canSeeHelperName
                ? h.helper.displayName
                : maskPersonName(h.helper.displayName)
              : null,
            butlerMemberId: h.butlerMemberId,
            butlerName: h.butler?.displayName ?? null,
            ownerFloorPrice: canSeeFloor && h.ownerFloorPrice ? toMoneyStr(h.ownerFloorPrice) : null,
            version: h.version,
            incompleteCentralizedProject:
              h._count.rooms === 0 &&
              h.businessType === 'CENTRALIZED' &&
              typeof h.projectRegistrationDraft === 'object' &&
              h.projectRegistrationDraft !== null &&
              !Array.isArray(h.projectRegistrationDraft) &&
              (h.projectRegistrationDraft as Record<string, unknown>).incompleteProject === true,
          };
        }),
        total,
      };
    });
  }

  async createHousingWithRooms(tenant: TenantContext, input: Record<string, unknown>) {
    return this.regHelper.registerOrCreateHousing(tenant, stripUntrustedRegistrationBodyFlags(input));
  }

  registerCentralizedProjectOnly(tenant: TenantContext, input: Record<string, unknown>) {
    return this.regHelper.registerCentralizedProjectOnly(tenant, input);
  }

  completeCentralizedProjectRegistration(
    tenant: TenantContext,
    housingId: string,
    input: Record<string, unknown>,
  ) {
    return this.regHelper.completeCentralizedProjectRegistration(
      tenant,
      housingId,
      stripUntrustedRegistrationBodyFlags(input),
    );
  }

  previewCompleteCentralizedRegistration(
    tenant: TenantContext,
    housingId: string,
    input: Record<string, unknown>,
  ) {
    return this.regHelper.previewCompleteCentralizedRegistration(tenant, housingId, input);
  }

  async getHousingDetail(tenant: TenantContext, housingId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const h = await tx.housing.findFirst({
        where: { id: housingId, deletedAt: null },
        include: {
          rooms: {
            where: { deletedAt: null },
            include: {
              salesman: { select: { displayName: true } },
              helper: { select: { displayName: true } },
              butler: { select: { displayName: true } },
              roomButler: { select: { displayName: true } },
            },
          },
          contractTreaties: {
            where: { deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          community: true,
          salesman: { select: { displayName: true } },
          helper: { select: { displayName: true } },
          butler: { select: { displayName: true } },
        },
      });
      if (!h) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Housing not found');
      }
      await assertHousingInScope(tx, tenant, h);
      const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
      const perms = evaluateFieldPermissions(tenant);
      const selfMatch = {
        isCreator: h.creatorMemberId === tenant.memberId,
        isSalesman: h.salesmanMemberId === tenant.memberId,
        isButler: h.butlerMemberId === tenant.memberId,
      };
      const canSeeFloor =
        perms.viewHouseJoePrice &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'purchasePrice', selfMatch);
      const canSeeLandlordName =
        perms.viewHouseName &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'landlordName', selfMatch);
      const canSeeLandlordPhone =
        perms.viewHousePhone &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'landlordPhone', selfMatch);
      const canSeeHousingHelperName =
        perms.viewTenantsHelperName &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'TENANT', 'assistantName', selfMatch);
      const canSeeHousingSalesmanName =
        perms.viewTenantsSalesmanName &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'TENANT', 'salesmanName', selfMatch);
      const lc = h.contractTreaties[0] ?? null;
      const now = new Date();
      const vacantSinceMap = await loadRoomVacantSinceMap(tx, h.rooms);

      return {
        id: h.id,
        storeId: h.storeId,
        groupId: h.groupId,
        communityId: h.communityId,
        communityName: h.community.communityName,
        address: h.community.address,
        businessType: h.businessType,
        trustType: h.trustType,
        houseCode: h.houseCode,
        doorNumber: h.doorNumber,
        huxing: h.huxing,
        extendType: lc?.repairPlanType ?? null,
        extendLeaseDay: lc?.repairPlanDays ?? 0,
        extendRepairAmount: lc?.repairPlanAmount ? toMoneyStr(lc.repairPlanAmount) : '0.00',
        salesmanMemberId: h.salesmanMemberId,
        salesmanName: h.salesman?.displayName
          ? canSeeHousingSalesmanName
            ? h.salesman.displayName
            : maskPersonName(h.salesman.displayName)
          : null,
        helperMemberId: h.helperMemberId,
        helperName: h.helper?.displayName
          ? canSeeHousingHelperName
            ? h.helper.displayName
            : maskPersonName(h.helper.displayName)
          : null,
        butlerMemberId: h.butlerMemberId,
        butlerName: h.butler?.displayName ?? null,
        landlordName: canSeeLandlordName
          ? h.landlordName
          : h.landlordName
            ? maskPersonName(h.landlordName)
            : null,
        landlordPhoneMasked: canSeeLandlordPhone ? h.landlordPhoneMasked : null,
        ownerFloorPrice: canSeeFloor && h.ownerFloorPrice ? toMoneyStr(h.ownerFloorPrice) : null,
        rooms: h.rooms.map((r) => {
          const roomProj = projectRoomWithFieldMasking(
            { ...r, vacantDays: deriveRoomVacantDays(r, vacantSinceMap, now) },
            tenant,
          );
          const roomSelf = {
            isCreator: r.creatorMemberId === tenant.memberId,
            isSalesman: r.salesmanMemberId === tenant.memberId,
            isButler: r.butlerMemberId === tenant.memberId,
          };
          const canSeeHelper =
            perms.viewTenantsHelperName &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'assistantName', roomSelf);
          const canSeeRoomSalesman =
            perms.viewTenantsSalesmanName &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'salesmanName', roomSelf);
          const canSeeRoomFloor =
            perms.viewHouseJoePrice &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'LANDLORD', 'purchasePrice', roomSelf);
          return {
            ...roomProj,
            ownerFloorPrice: canSeeRoomFloor ? roomProj.ownerFloorPrice : null,
            salesmanName: r.salesman?.displayName
              ? canSeeRoomSalesman
                ? r.salesman.displayName
                : maskPersonName(r.salesman.displayName)
              : null,
            helperName: r.helper?.displayName
              ? canSeeHelper
                ? r.helper.displayName
                : maskPersonName(r.helper.displayName)
              : null,
            butlerName: r.butler?.displayName ?? null,
            roomButlerMemberId: r.roomButlerMemberId,
            roomButlerName: r.roomButler?.displayName ?? null,
          };
        }),
        version: h.version,
        _fieldPermissions: perms,
        fieldMasking: perms,
      };
    });
  }

  async updateHousing(tenant: TenantContext, housingId: string, input: Record<string, unknown>) {
    return this.regHelper.updateHousingLandlord(tenant, housingId, input);
  }

  private async buildRoomQueryWhere(
    tenant: TenantContext,
    filters: RoomListFilters,
    tx?: TenantTxClient,
  ): Promise<Prisma.RoomWhereInput> {
    const scopeWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
    const andFilters: Prisma.RoomWhereInput[] = [workStoreWhere(tenant, filters.storeId), scopeWhere];
    if (filters.businessType) {
      andFilters.push({ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter });
    }
    if (filters.leaseState === 'UNLEASED') {
      // 「未租」药丸是 VACANT + RESERVED 的合并口径（全房通「未租含已定」），
      // 必须下推到 SQL，否则总数与聚合只覆盖当前页。
      andFilters.push({ leaseState: { in: ['VACANT', 'RESERVED'] } });
    } else if (filters.leaseState) {
      andFilters.push({ leaseState: filters.leaseState as Prisma.EnumRoomLeaseStateFilter });
    }
    if (filters.subState === 'TREAT_CHECKOUT' || filters.subState === 'CHECK_OUT') {
      andFilters.push({ treatCheckOut: true });
    } else if (filters.subState === 'TREAT_BARTER' || filters.subState === 'BARTER') {
      andFilters.push({ treatBarter: true });
    } else if (filters.subState === 'TREAT_SUBLEASE' || filters.subState === 'SUBLEASE') {
      andFilters.push({ treatSublease: true });
    } else if (filters.subState === 'DIRTY') {
      andFilters.push({ isDirty: true });
    } else if (filters.subState === 'CONFIGURING') {
      andFilters.push({ isConfiguring: true });
    } else if (filters.subState === 'FROZEN') {
      andFilters.push({ isFrozen: true });
    }

    const minPriceNum = filters.minPrice?.trim() ? Number(filters.minPrice.trim()) : NaN;
    const maxPriceNum = filters.maxPrice?.trim() ? Number(filters.maxPrice.trim()) : NaN;
    if (Number.isFinite(minPriceNum) || Number.isFinite(maxPriceNum)) {
      andFilters.push({
        pricingAmount: {
          ...(Number.isFinite(minPriceNum) ? { gte: String(minPriceNum) } : {}),
          ...(Number.isFinite(maxPriceNum) ? { lte: String(maxPriceNum) } : {}),
        },
      });
    }
    const minFloorPriceNum = filters.minFloorPrice?.trim() ? Number(filters.minFloorPrice.trim()) : NaN;
    const maxFloorPriceNum = filters.maxFloorPrice?.trim() ? Number(filters.maxFloorPrice.trim()) : NaN;
    if (Number.isFinite(minFloorPriceNum) || Number.isFinite(maxFloorPriceNum)) {
      andFilters.push({
        ownerFloorPrice: {
          ...(Number.isFinite(minFloorPriceNum) ? { gte: String(minFloorPriceNum) } : {}),
          ...(Number.isFinite(maxFloorPriceNum) ? { lte: String(maxFloorPriceNum) } : {}),
        },
      });
    }
    const minFloorNum = filters.minFloor?.trim() ? Number(filters.minFloor.trim()) : NaN;
    const maxFloorNum = filters.maxFloor?.trim() ? Number(filters.maxFloor.trim()) : NaN;
    if (Number.isFinite(minFloorNum) || Number.isFinite(maxFloorNum)) {
      andFilters.push({
        floorNumber: {
          ...(Number.isFinite(minFloorNum) ? { gte: Math.floor(minFloorNum) } : {}),
          ...(Number.isFinite(maxFloorNum) ? { lte: Math.floor(maxFloorNum) } : {}),
        },
      });
    }
    const minAreaNum = filters.minArea?.trim() ? Number(filters.minArea.trim()) : NaN;
    const maxAreaNum = filters.maxArea?.trim() ? Number(filters.maxArea.trim()) : NaN;
    if (Number.isFinite(minAreaNum) || Number.isFinite(maxAreaNum)) {
      andFilters.push({
        insideAreaSqm: {
          ...(Number.isFinite(minAreaNum) ? { gte: String(minAreaNum) } : {}),
          ...(Number.isFinite(maxAreaNum) ? { lte: String(maxAreaNum) } : {}),
        },
      });
    }
    const vacantWhere = buildVacantDaysPrismaWhere({
      vacantDaysRange: filters.vacantDaysRange,
      minVacantDays: filters.minVacantDays,
      maxVacantDays: filters.maxVacantDays,
    });
    if (vacantWhere) {
      andFilters.push(vacantWhere);
    }
    if (filters.orientation?.trim()) andFilters.push({ orientation: filters.orientation.trim() });
    if (filters.hasPrivateBath === 'true') andFilters.push({ hasPrivateBath: true });
    if (filters.hasBalcony === 'true') andFilters.push({ hasBalcony: true });
    if (filters.hasAirConditioner === 'true') andFilters.push({ hasAirConditioner: true });
    if (filters.hasSmartLock === 'true') {
      andFilters.push({ smartDevices: { some: { deviceType: 'SMART_LOCK' } } });
    }
    if (filters.hasSmartMeter === 'true') {
      andFilters.push({
        smartDevices: { some: { deviceType: { in: ['ELECTRICITY_METER', 'COLD_WATER_METER', 'HOT_WATER_METER'] } } },
      });
    }
    if (filters.salesmanMemberId) andFilters.push({ salesmanMemberId: filters.salesmanMemberId });
    if (filters.butlerMemberId) andFilters.push({ butlerMemberId: filters.butlerMemberId });
    if (filters.staffMemberId?.trim()) {
      const staffId = filters.staffMemberId.trim();
      switch (filters.staffRole) {
        case 'takeoverSalesman':
          andFilters.push({ housing: { salesmanMemberId: staffId } });
          break;
        case 'butler':
          andFilters.push({ housing: { butlerMemberId: staffId } });
          break;
        case 'roomButler':
          andFilters.push({ roomButlerMemberId: staffId });
          break;
        case 'helper':
          andFilters.push({ helperMemberId: staffId });
          break;
        case 'salesman':
        default:
          andFilters.push({ salesmanMemberId: staffId });
          break;
      }
    }
    if (filters.decorationState?.trim()) {
      andFilters.push({ housing: { decorationStateCode: filters.decorationState.trim() } });
    }
    if (filters.searchValue?.trim()) {
      const sv = filters.searchValue.trim();
      switch (filters.searchField) {
        case 'roomNumber':
          andFilters.push({ roomNumber: { contains: sv, mode: 'insensitive' } });
          break;
        case 'houseCode':
          andFilters.push({ houseCode: { contains: sv, mode: 'insensitive' } });
          break;
        case 'propertyAddress':
          andFilters.push({ housing: { community: { communityName: { contains: sv, mode: 'insensitive' } } } });
          break;
        // 租客姓名 / 电话不走「门牌号那组 OR」，只走下面的合同快照条件。
        // 这两个字段若落进 default 分支，会被 OR 接住再和合同条件 AND，
        // 结果只有租客姓名恰好也出现在门牌号里才能命中（等于永远搜不到）。
        case 'tenantName':
        case 'tenantPhone':
          break;
        case 'doorNumber':
        default:
          andFilters.push({
            OR: [
              { housing: { doorNumber: { contains: sv, mode: 'insensitive' } } },
              { housing: { community: { communityName: { contains: sv, mode: 'insensitive' } } } },
              { roomNumber: { contains: sv, mode: 'insensitive' } },
              { houseCode: { contains: sv, mode: 'insensitive' } },
            ],
          });
          break;
      }
    }
    if (filters.houseTag?.trim()) {
      // 房源特色标签：JSON 数组包含。前端「更多筛选」一直在传这个参数，
      // 恢复它是回归修复——缺了它列表和统计都会静默忽略标签筛选。
      andFilters.push({ houseTags: { array_contains: [filters.houseTag.trim()] } });
    }
    if (filters.roomTypeName?.trim()) {
      andFilters.push({ roomTypeName: { contains: filters.roomTypeName.trim(), mode: 'insensitive' } });
    }
    if (filters.areaName?.trim()) {
      // 区域来自小区 `property_communities.area_name`（CE-34），精确匹配。
      andFilters.push({
        housing: { community: { areaName: { equals: filters.areaName.trim(), mode: 'insensitive' } } },
      });
    }

    const minRentPriceNum = filters.minRentPrice?.trim() ? Number(filters.minRentPrice.trim()) : NaN;
    const maxRentPriceNum = filters.maxRentPrice?.trim() ? Number(filters.maxRentPrice.trim()) : NaN;
    if (Number.isFinite(minRentPriceNum) || Number.isFinite(maxRentPriceNum)) {
      // 租价 = 在租租客合同的月租（`contract_treaties.rent_price`），不是「定价」
      // （`room.pricing_amount`）。两者在 G-CE06 里是两个独立筛选项。
      //
      // 金额权限：无 `viewLeasePrice` 的角色不能按租价筛选。若只忽略条件，用户仍能
      // 通过「筛选命中 / 不命中」反推房间价格；所以这里直接 403，和列表金额遮蔽同口径。
      if (!evaluateFieldPermissions(tenant).viewLeasePrice) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          '无租金查看权限，不能按租价筛选',
        );
      }
      const rentContractQuery = (client: TenantTxClient) =>
        client.contractTreaty.findMany({
          where: {
            companyId: tenant.companyId,
            rentType: 'TENANT_RECEIVABLE',
            deletedAt: null,
            rentPrice: {
              ...(Number.isFinite(minRentPriceNum) ? { gte: String(minRentPriceNum) } : {}),
              ...(Number.isFinite(maxRentPriceNum) ? { lte: String(maxRentPriceNum) } : {}),
            },
          },
          select: { id: true },
        });
      const rentContracts = tx
        ? await rentContractQuery(tx)
        : await this.prisma.withTenant(tenant.companyId, rentContractQuery);
      andFilters.push({ activeContractId: { in: rentContracts.map((c) => c.id) } });
    }

    const verifyStatus = filters.verifyStatus?.trim();
    if (verifyStatus && ROOM_VERIFY_STATUS_FILTER_VALUES.has(verifyStatus)) {
      andFilters.push(
        await this.buildVerifyStatusRoomWhere(tenant, verifyStatus, { AND: andFilters }, tx),
      );
    }

    const tenantSearchWhere = await this.buildTenantSnapshotSearchWhere(tenant, filters, tx);
    if (tenantSearchWhere) andFilters.push(tenantSearchWhere);
    if (filters.onlyDirty === 'true') andFilters.push({ isDirty: true });
    if (filters.onlyFrozen === 'true') andFilters.push({ isFrozen: true });
    if (filters.onlyConfiguring === 'true') andFilters.push({ isConfiguring: true });
    if (filters.onlyExpired === 'true') andFilters.push({ leaseState: 'EXPIRED' });
    if (filters.burnHouseOnly === 'true') andFilters.push({ burnHouseFlag: true });
    if (filters.onlyWegArrears === 'true') andFilters.push({ wegArrearsDays: { gt: 0 } });
    if (filters.keyword) {
      andFilters.push({
        OR: [
          { houseCode: { contains: filters.keyword, mode: 'insensitive' } },
          { roomNumber: { contains: filters.keyword, mode: 'insensitive' } },
          { housing: { doorNumber: { contains: filters.keyword, mode: 'insensitive' } } },
          { housing: { community: { communityName: { contains: filters.keyword, mode: 'insensitive' } } } },
        ],
      });
    }
    return { AND: andFilters };
  }

  /**
   * 核验状态筛选（CE-58）。
   *
   * 列表展示的核验状态 = 该房间最新一条 `property_verify_records.verify_status`，
   * 没有记录时回退到 `housings.filing_status_code`，再没有就是 UNVERIFIED。
   * 数据库里没有 room 级冗余列，也没有 Room→PropertyVerifyRecord 关系，所以先按
   * 其它条件取出候选房间，再取每条房间的最新核验记录折算后回填 `id in (...)`。
   * 这样列表与底栏聚合（共用同一个 where）看到的是同一批房间。
   */
  private async buildVerifyStatusRoomWhere(
    tenant: TenantContext,
    verifyStatus: string,
    baseWhere: Prisma.RoomWhereInput,
    tx?: TenantTxClient,
  ): Promise<Prisma.RoomWhereInput> {
    const query = async (client: TenantTxClient) => {
      const candidates = await client.room.findMany({
        where: baseWhere,
        select: { id: true, housing: { select: { filingStatusCode: true } } },
      });
      if (candidates.length === 0) return [];
      const latestByRoom = new Map<string, string>();
      const records = await client.propertyVerifyRecord.findMany({
        where: { roomId: { in: candidates.map((r) => r.id) } },
        select: { roomId: true, verifyStatus: true },
        orderBy: { createdAt: 'desc' },
      });
      for (const record of records) {
        if (record.roomId && !latestByRoom.has(record.roomId)) {
          latestByRoom.set(record.roomId, record.verifyStatus);
        }
      }
      return candidates
        .filter((room) => {
          const derived =
            latestByRoom.get(room.id) ?? normalizeFilingStatusCodeForFilter(room.housing.filingStatusCode);
          return derived === verifyStatus;
        })
        .map((room) => room.id);
    };
    const roomIds = tx ? await query(tx) : await this.prisma.withTenant(tenant.companyId, query);
    return { id: { in: roomIds } };
  }

  /**
   * 租客姓名 / 电话搜索的合同快照条件。
   *
   * 两条硬约束：
   * 1. **电话只走盲索引精确匹配**。`counterparty_phone_encrypted` 是 AES-256-GCM 密文、
   *    `counterparty_phone_masked` 是掩码；对两者做 LIKE 既查不到明文，也等于在掩码上
   *    做模糊匹配。所以只接受「规范化后就是完整号码」的查询，用
   *    `counterpartyPhoneHash = hmacBlindIndex(号码)` 命中
   *    `@@index([companyId, counterpartyPhoneHash])`。不是完整号码一律不命中，
   *    **不做尾号 / 片段匹配**（见验收文档「待采集」`待采集-R27-电话片段搜索`）。
   * 2. **字段不可见时搜索不生效**。列表对看不到租客姓名 / 电话的角色只显示掩码或 null，
   *    如果搜索仍按明文命中，就把搜索变成了「猜全名 / 猜号码」的探测器。因此按行级判断
   *    可见性（`view*` 开关 + 公司 / 职位核心字段 + 本人豁免，与列表脱敏同源）：只有该
   *    角色对本房间能看见这个字段时，这个房间才可能命中。一行都不命中时就是 0 条，
   *    不返回 403——搜索框不该因为权限直接报错。
   */
  private async buildTenantSnapshotSearchWhere(
    tenant: TenantContext,
    filters: RoomListFilters,
    tx?: TenantTxClient,
  ): Promise<Prisma.RoomWhereInput | null> {
    const field = filters.searchField;
    if (field !== 'tenantName' && field !== 'tenantPhone') return null;
    const sv = filters.searchValue?.trim();
    if (!sv) return null;

    const contractWhere: Prisma.ContractTreatyWhereInput = {
      rentType: 'TENANT_RECEIVABLE',
      deletedAt: null,
      contractStatus: { in: ['TO_BE_SIGNED', 'PENDING_AFTER_AUDIT', 'RECTIFYING', 'ACTIVE', 'CHECKING_OUT'] },
      ...(field === 'tenantName'
        ? { counterpartyNameSnapshot: { contains: sv, mode: 'insensitive' } }
        : { counterpartyPhoneHash: hmacBlindIndex(sv) }),
    };
    if (tenant.isSuperManager) return { contractTreaties: { some: contractWhere } };

    // 非超管：先按搜索条件 + 数据范围找出候选房间，再逐行判断字段可见性。
    // 只取 id / 三列本人归属，不用把整行读出来。
    const scopeWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
    const candidateQuery = async (client: TenantTxClient) =>
      client.room.findMany({
        where: { AND: [workStoreWhere(tenant, filters.storeId), scopeWhere, { contractTreaties: { some: contractWhere } }] },
        select: {
          id: true,
          businessType: true,
          creatorMemberId: true,
          salesmanMemberId: true,
          butlerMemberId: true,
        },
      });
    const candidates = tx ? await candidateQuery(tx) : await this.prisma.withTenant(tenant.companyId, candidateQuery);
    if (candidates.length === 0) return { id: { in: [] } };

    const coreCtx = tx
      ? await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId)
      : await this.prisma.withTenant(tenant.companyId, (inner) =>
          loadCoreFieldAccessContext(inner, tenant.companyId, tenant.positionId),
        );
    const actor = {
      isSuperManager: false,
      fieldFlags: evaluateFieldPermissions(tenant),
      companyCoreConfig: coreCtx.companyCoreConfig,
      positionCorePerms: coreCtx.positionCorePerms,
    };
    const redactionField = field === 'tenantName' ? 'name' : 'phone';
    const visibleRoomIds = candidates
      .filter((r) =>
        resolveFieldVisible(actor, {
          party: 'TENANT',
          businessType: r.businessType,
          field: redactionField,
          selfMatch: {
            isCreator: r.creatorMemberId === tenant.memberId,
            isSalesman: r.salesmanMemberId === tenant.memberId,
            isButler: r.butlerMemberId === tenant.memberId,
          },
        }),
      )
      .map((r) => r.id);
    return { id: { in: visibleRoomIds } };
  }

  async listRooms(
    tenant: TenantContext,
    filters: RoomListFilters,
    page = 1,
    pageSize = QFT_ROOM_LIST_DEFAULT_PAGE_SIZE,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where = await this.buildRoomQueryWhere(tenant, filters, tx);
      /**
       * 集中列表默认排序（G-R12）：店面 → 物业地址 → 门牌号。
       * 只在 `businessType=CENTRALIZED` 且请求未指定排序时生效（当前列表没有
       * 服务端排序参数，表头排序仍是当前页前端排序，因此这里就是默认排序）。
       * 整租 / 合租默认排序「待采集」，保持原来的 houseCode → roomNumber。
       * 末尾补 houseCode / roomNumber / id 保证同值时分页稳定、不漏不重。
       */
      const orderBy: Prisma.RoomOrderByWithRelationInput[] =
        filters.businessType === 'CENTRALIZED'
          ? [
              { store: { storeName: 'asc' } },
              { housing: { community: { communityName: 'asc' } } },
              { housing: { doorNumber: 'asc' } },
              { houseCode: 'asc' },
              { roomNumber: 'asc' },
              { id: 'asc' },
            ]
          : [{ houseCode: 'asc' }, { roomNumber: 'asc' }, { id: 'asc' }];
      const [rooms, total, coreCtx] = await Promise.all([
        tx.room.findMany({
          where,
          include: {
            housing: {
              select: {
                doorNumber: true,
                building: true,
                huxing: true,
                totalAreaSqm: true,
                decorationStateCode: true,
                takeoverAuditStatus: true,
                filingStatusCode: true,
                salesmanMemberId: true,
                helperMemberId: true,
                butlerMemberId: true,
                creatorMemberId: true,
                salesman: { select: { displayName: true } },
                helper: { select: { displayName: true } },
                butler: { select: { displayName: true } },
                community: { select: { communityName: true, address: true, areaName: true } },
              },
            },
            store: { select: { storeName: true } },
            salesman: { select: { displayName: true } },
            helper: { select: { displayName: true } },
            butler: { select: { displayName: true } },
            roomButler: { select: { displayName: true } },
            smartDevices: { select: { deviceType: true } },
          },
          orderBy,
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.room.count({ where }),
        loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId),
      ]);

      const activeContractIds = rooms.map((r) => r.activeContractId).filter((id): id is string => Boolean(id));
      const housingIds = Array.from(new Set(rooms.map((r) => r.housingId)));
      const roomIds = rooms.map((r) => r.id);

      const [contracts, landlordContracts, depositBills, verifyRecords, vacantSinceMap] = await Promise.all([
        activeContractIds.length > 0
          ? tx.contractTreaty.findMany({
              where: { id: { in: activeContractIds } },
              select: {
                id: true,
                businessType: true,
                creatorMemberId: true,
                housekeeperMemberId: true,
                counterpartyNameSnapshot: true,
                counterpartyPhoneMasked: true,
                contractStart: true,
                contractEnd: true,
                rentPrice: true,
                depositMoney: true,
                paymentMethodCode: true,
                freeRentDays: true,
                contractNature: true,
                afterAuditStatus: true,
                salesmanMemberId: true,
                helperMemberId: true,
                salesman: { select: { displayName: true } },
                helper: { select: { displayName: true } },
              },
            })
          : Promise.resolve([]),
        housingIds.length > 0
          ? tx.contractTreaty.findMany({
              where: { housingId: { in: housingIds }, rentType: 'LANDLORD_PAYABLE', deletedAt: null },
              select: {
                housingId: true,
                contractType: true,
                counterpartyNameSnapshot: true,
                contractStart: true,
                contractEnd: true,
              },
              orderBy: [{ createdAt: 'desc' }],
            })
          : Promise.resolve([]),
        roomIds.length > 0
          ? tx.financeBill.findMany({
              where: {
                roomId: { in: roomIds },
                sourceType: 'DEPOSIT_EARNEST',
                tradeDirection: 'RECEIVABLE',
                billStatus: { not: 'CANCELLED' },
                deletedAt: null,
              },
              select: { id: true, roomId: true, receivableAmount: true },
              orderBy: [{ id: 'asc' }],
            })
          : Promise.resolve([]),
        roomIds.length > 0
          ? tx.propertyVerifyRecord.findMany({
              where: { roomId: { in: roomIds } },
              select: { roomId: true, verifyStatus: true },
              orderBy: [{ createdAt: 'desc' }],
            })
          : Promise.resolve([]),
        loadRoomVacantSinceMap(tx, rooms),
      ]);
      const vacantNow = new Date();

      const contractMap = new Map(contracts.map((c) => [c.id, c]));
      const landlordMap = new Map<string, (typeof landlordContracts)[number]>();
      for (const lc of landlordContracts) {
        if (lc.housingId && !landlordMap.has(lc.housingId)) landlordMap.set(lc.housingId, lc);
      }
      // 同房存在多笔有效定金时归属不明，不按创建时间挑「最后一笔」；该房当前定金留空。
      const depositBillsByRoom = new Map<
        string,
        Array<{ id: string; roomId: string | null; receivableAmount: Prisma.Decimal }>
      >();
      for (const db of depositBills) {
        if (!db.roomId) continue;
        const rows = depositBillsByRoom.get(db.roomId);
        if (rows) rows.push(db);
        else depositBillsByRoom.set(db.roomId, [db]);
      }
      const depositMap = new Map<string, { id: string; amount: string }>();
      for (const [roomId, rows] of depositBillsByRoom) {
        if (rows.length === 1) {
          depositMap.set(roomId, { id: rows[0].id, amount: toMoneyStr(rows[0].receivableAmount) });
        }
      }
      const verifyMap = new Map<string, string>();
      for (const vr of verifyRecords) {
        if (vr.roomId && !verifyMap.has(vr.roomId)) verifyMap.set(vr.roomId, vr.verifyStatus);
      }

      return {
        items: rooms.map((r) => {
          const ac = r.activeContractId ? contractMap.get(r.activeContractId) : undefined;
          const lc = landlordMap.get(r.housingId);
          const proj = projectRoomWithFieldMasking(
            {
              ...r,
              vacantDays: deriveRoomVacantDays(r, vacantSinceMap, vacantNow),
              activeTenantName: ac?.counterpartyNameSnapshot ?? null,
              activeTenantPhoneMasked: ac?.counterpartyPhoneMasked ?? null,
              activeSalesmanName: ac?.salesman?.displayName ?? r.salesman?.displayName ?? null,
              activeHelperName: ac?.helper?.displayName ?? r.helper?.displayName ?? null,
            },
            tenant,
          );
          const selfMatch = {
            isCreator: r.creatorMemberId === tenant.memberId,
            isSalesman: r.salesmanMemberId === tenant.memberId,
            isButler: r.butlerMemberId === tenant.memberId,
          };
          const canCoreFloor = canAccessCoreField(tenant, coreCtx, r.businessType, 'LANDLORD', 'purchasePrice', selfMatch);
          const canCoreLandlordName = canAccessCoreField(tenant, coreCtx, r.businessType, 'LANDLORD', 'landlordName', selfMatch);
          const canCoreTenantName = canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'tenantName', selfMatch);
          const canCoreTenantPhone = canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'tenantPhone', selfMatch);
          const canCoreLeasePrice = canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'leasePrice', selfMatch);
          const canCoreDeposit = canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'tenantDeposit', selfMatch);
          const canCoreHelperName = canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'assistantName', selfMatch);
          const canSeeHelperName = proj._fieldPermissions.viewTenantsHelperName && canCoreHelperName;
          const canSeeSalesmanName =
            proj._fieldPermissions.viewTenantsSalesmanName &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'salesmanName', selfMatch);
          const canSeeContractNature = proj._fieldPermissions.viewTenantsContractNature;
          const canSeeLeaseStart =
            proj._fieldPermissions.viewLeaseStarttime &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'startDate', selfMatch);
          const canSeeLeaseEnd =
            proj._fieldPermissions.viewLeaseEndtime &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'endDate', selfMatch);
          // 缴费方式和赠送天数属于租客合同，本人豁免只认这份合同的归属。
          const contractSelfMatch = {
            isCreator: ac?.creatorMemberId === tenant.memberId,
            isSalesman: ac?.salesmanMemberId === tenant.memberId,
            isButler: ac?.housekeeperMemberId === tenant.memberId,
          };
          const canSeePaymentMethod = ac &&
            canAccessCoreField(tenant, coreCtx, ac.businessType, 'TENANT', 'paymentMethod', contractSelfMatch);
          const canSeeGiveDays = ac && proj._fieldPermissions.viewGiveDays &&
            canAccessCoreField(tenant, coreCtx, ac.businessType, 'TENANT', 'bonusDays', contractSelfMatch);
          const canSeeEarnest = proj._fieldPermissions.viewTenantsDepositMoney && canCoreDeposit;

          const effectiveFloorPrice = canCoreFloor ? proj.ownerFloorPrice : null;
          const effectiveTenantName = canCoreTenantName
            ? proj.activeTenantNameMasked
            : proj.activeTenantNameMasked
              ? maskPersonName(proj.activeTenantNameMasked)
              : null;
          const effectiveTenantPhone = canCoreTenantPhone ? proj.activeTenantPhoneMasked : null;
          const rawActiveHelperName = ac?.helper?.displayName ?? r.helper?.displayName ?? null;
          const effectiveActiveHelperName = rawActiveHelperName
            ? canSeeHelperName
              ? rawActiveHelperName
              : maskPersonName(rawActiveHelperName)
            : null;
          const effectiveRoomHelperName = r.helper?.displayName
            ? canSeeHelperName
              ? r.helper.displayName
              : maskPersonName(r.helper.displayName)
            : null;
          const housingSelfMatch = {
            isCreator: r.housing.creatorMemberId === tenant.memberId,
            isSalesman: r.housing.salesmanMemberId === tenant.memberId,
            isButler: r.housing.butlerMemberId === tenant.memberId,
          };
          const canSeeHousingHelperName =
            proj._fieldPermissions.viewTenantsHelperName &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'assistantName', housingSelfMatch);
          const canSeeHousingSalesmanName =
            proj._fieldPermissions.viewTenantsSalesmanName &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'salesmanName', housingSelfMatch);
          const effectiveHousingHelperName = r.housing.helper?.displayName
            ? canSeeHousingHelperName
              ? r.housing.helper.displayName
              : maskPersonName(r.housing.helper.displayName)
            : null;

          return {
            ...proj,
            ownerFloorPrice: effectiveFloorPrice,
            activeTenantNameMasked: effectiveTenantName,
            activeTenantPhoneMasked: effectiveTenantPhone,
            storeName: r.store.storeName,
            areaName: r.housing.community.areaName ?? null,
            communityName: r.housing.community.communityName,
            propertyAddress: r.housing.community.communityName,
            doorNumber: r.housing.doorNumber,
            huxing: r.housing.huxing ?? null,
            totalAreaSqm: r.housing.totalAreaSqm ? toMoneyStr(r.housing.totalAreaSqm) : null,
            decorationStateCode: r.housing.decorationStateCode ?? null,
            entrustMode: lc?.contractType === 'ENTRUST_MANAGED' ? '轻托管' : '包租',
            landlordName:
              proj._fieldPermissions.viewHouseName && canCoreLandlordName
                ? (lc?.counterpartyNameSnapshot ?? null)
                : lc?.counterpartyNameSnapshot
                  ? maskPersonName(lc.counterpartyNameSnapshot)
                  : null,
            landlordContractStart: lc ? lc.contractStart.toISOString().slice(0, 10) : null,
            landlordContractEnd: lc ? lc.contractEnd.toISOString().slice(0, 10) : null,
            insideAreaSqm: r.insideAreaSqm ? toMoneyStr(r.insideAreaSqm) : null,
            orientation: r.orientation,
            floorNumber: r.floorNumber,
            roomTypeName: r.roomTypeName,
            hasPrivateBath: r.hasPrivateBath,
            hasBalcony: r.hasBalcony,
            hasAirConditioner: r.hasAirConditioner,
            houseTags: Array.isArray(r.houseTags) ? r.houseTags : [],
            burnHouseFlag: r.burnHouseFlag,
            wegArrearsDays: r.wegArrearsDays,
            salesmanName: r.salesman?.displayName
              ? canSeeSalesmanName
                ? r.salesman.displayName
                : maskPersonName(r.salesman.displayName)
              : null,
            helperMemberId: r.helperMemberId ?? null,
            helperName: effectiveRoomHelperName,
            butlerMemberId: r.housing.butlerMemberId ?? r.butlerMemberId ?? null,
            butlerName: r.housing.butler?.displayName ?? r.butler?.displayName ?? null,
            roomButlerMemberId: r.roomButlerMemberId ?? null,
            roomButlerName: r.roomButler?.displayName ?? null,
            housingSalesmanMemberId: r.housing.salesmanMemberId ?? null,
            housingSalesmanName: r.housing.salesman?.displayName
              ? canSeeHousingSalesmanName
                ? r.housing.salesman.displayName
                : maskPersonName(r.housing.salesman.displayName)
              : null,
            housingHelperMemberId: r.housing.helperMemberId ?? null,
            housingHelperName: effectiveHousingHelperName,
            housingButlerMemberId: r.housing.butlerMemberId ?? null,
            housingButlerName: r.housing.butler?.displayName ?? null,
            activeHelperMemberId: ac?.helperMemberId ?? null,
            activeHelperName: effectiveActiveHelperName,
            hasSmartLock: r.smartDevices.some((d) => d.deviceType === 'SMART_LOCK'),
            hasSmartElec: r.smartDevices.some((d) => d.deviceType === 'ELECTRICITY_METER'),
            hasSmartWater: r.smartDevices.some((d) => d.deviceType === 'COLD_WATER_METER' || d.deviceType === 'HOT_WATER_METER'),
            activeContractStart: ac?.contractStart
              ? canSeeLeaseStart
                ? ac.contractStart.toISOString().slice(0, 10)
                : '***'
              : null,
            activeContractEnd: ac?.contractEnd
              ? canSeeLeaseEnd
                ? ac.contractEnd.toISOString().slice(0, 10)
                : '***'
              : null,
            activeLeasePrice:
              proj._fieldPermissions.viewLeasePrice && canCoreLeasePrice && ac?.rentPrice
                ? toMoneyStr(ac.rentPrice)
                : null,
            activeContractDeposit:
              proj._fieldPermissions.viewTenantsDepositMoney && canCoreDeposit && ac?.depositMoney
                ? toMoneyStr(ac.depositMoney)
                : null,
            activePaymentMethod: canSeePaymentMethod ? ac.paymentMethodCode : null,
            activeContractNature: ac
              ? canSeeContractNature
                ? ac.contractNature === 'RENEWAL'
                  ? '续签'
                  : '新签'
                : '***'
              : null,
            activeGiveDays: ac ? (canSeeGiveDays ? (ac.freeRentDays ?? 0) : '***') : 0,
            totalRentDays:
              ac?.contractStart && ac?.contractEnd
                ? canSeeLeaseStart && canSeeLeaseEnd
                  ? Math.max(0, Math.round((ac.contractEnd.getTime() - ac.contractStart.getTime()) / 86_400_000))
                  : '***'
                : 0,
            earnestBillId: depositMap.get(r.id)?.id ?? null,
            earnestAmount: depositMap.has(r.id) ? (canSeeEarnest ? depositMap.get(r.id)!.amount : '***') : null,
            auditStatus: ac?.afterAuditStatus ?? r.housing.takeoverAuditStatus,
            verifyStatus: verifyMap.get(r.id) ?? r.housing.filingStatusCode ?? 'UNVERIFIED',
            activeContractId: r.activeContractId ?? null,
          };
        }),
        total,
      };
    });
  }

  /**
   * 底栏聚合：合计间数、未租 / 已租数、总租客租金、总租客押金。
   *
   * 与 `listRooms` 共用 `buildRoomQueryWhere`，因此同一组筛选下
   * 「合计 N 间」与列表的 `meta.pagination.total` 必然相等，
   * 底栏两处数字不会互相打架。
   *
   * 金额只累加「在租租客合同」的月租与押金，不再用空置房的
   * 定价（`pricingAmount`）顶替 —— 全房通「总租客租金」是在租
   * 合同月租合计（验收表 R-40）。
   *
   * 两套计数：
   * - `totalRooms` / `vacantRooms` / … / `totalTenantRent` 等底栏数字，按全部筛选（W-R11）。
   * - `pillCounts` 是药丸专用，固定去掉 `leaseState` / `subState`，否则点「可租」之后
   *   「全部」会变成可租数、「已定」「已租」会变成 0（药丸被自己的筛选压扁）。
   *
   * 计数走数据库 `groupBy`，不把范围内全部房间读进内存；金额需要逐行判可见性，
   * 所以仍是取列后求和（上限受数据范围约束）。
   */
  async getRoomStatistics(tenant: TenantContext, filters: RoomListFilters) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const statsFilters = QFT_ROOM_STATS_FOLLOW_FILTERS ? filters : roomStatsScopeOnlyFilters(filters);
      const where = await this.buildRoomQueryWhere(tenant, statsFilters, tx);
      const pillWhere = await this.buildRoomQueryWhere(tenant, roomPillStatsFilters(filters), tx);

      // 底栏与药丸都按同一组维度分组：业态 + 房态 + 冻结/脏房/配置/待退待转待租。
      // 一次 groupBy 拿到全部计数，避免 7 个 count 查询。
      const grouped = await tx.room.groupBy({
        by: ['businessType', 'leaseState', 'isFrozen', 'isDirty', 'isConfiguring', 'treatCheckOut', 'treatBarter', 'treatSublease'],
        where,
        _count: { _all: true },
      });
      const pillGrouped = await tx.room.groupBy({
        by: ['businessType', 'leaseState', 'isFrozen'],
        where: pillWhere,
        _count: { _all: true },
      });
      /**
       * 合租底栏「共 N 套」：按与底栏计数完全相同的 where，对 housingId 去重。
       * 不能由前端对当前页 rows 去重——分页后每页只含一部分套，数字会随页码变化。
       */
      const suiteGroups = await tx.room.groupBy({
        by: ['housingId'],
        where,
      });
      const totalSuites = suiteGroups.length;

      const tally = newRoomStatsTally();
      for (const row of grouped) tally.add(row, row._count._all);
      const pillTally = newRoomStatsTally();
      for (const row of pillGrouped) pillTally.add(row, row._count._all);

      // 空置天数分桶改为数据库层按实时推导口径统计，不拉全部房间进内存。
      tally.vacancyBuckets = await countVacancyBucketsInSql(tx, where);

      // 挂牌定价合计（旧字段，保留给其它调用方，底栏不再使用）。
      const pricingSum = await tx.room.aggregate({ where, _sum: { pricingAmount: true } });

      /**
       * 金额：与 `totalRooms` 共用同一个 `where`（工作门店 + 数据范围 + 筛选），
       * 只对落在范围内的在租行逐行判字段可见性后交给 `redactAggregate`。
       * 范围内任一行金额不可见 → 整笔遮蔽；范围外的行不进 where，合计与「查不到」同为 `0.00`，
       * 不能用 `'***'` 与 `0.00` 的差别探测范围外是否存在在租房（B6）。
       */
      const amountRows = await tx.room.findMany({
        where: { AND: [where, { activeContractId: { not: null } }] },
        select: {
          id: true,
          businessType: true,
          activeContractId: true,
          creatorMemberId: true,
          salesmanMemberId: true,
          butlerMemberId: true,
        },
      });
      const tenantRentTotals = await this.sumInLeaseTenantRentAndDeposit(tx, tenant, amountRows);

      return {
        totalRooms: tally.totalRooms,
        vacantRooms: tally.vacantRooms,
        reservedRooms: tally.reservedRooms,
        leasedRooms: tally.leasedRooms,
        expiredRooms: tally.expiredRooms,
        frozenRooms: tally.frozenRooms,
        dirtyRooms: tally.dirtyRooms,
        configuringRooms: tally.configuringRooms,
        treatCheckoutRooms: tally.treatCheckoutRooms,
        treatBarterRooms: tally.treatBarterRooms,
        treatSubleaseRooms: tally.treatSubleaseRooms,
        /** 底栏「未租」= 未租 + 已定（全房通房态图分组「未租含已定、含冻结」）。 */
        unleasedRooms: tally.vacantRooms + tally.reservedRooms,
        /** 合租底栏「共 N 套」：完整筛选结果中 housingId 的去重数。 */
        totalSuites,
        /** 底栏「总租客租金」：在租租客合同月租合计；任一行对本角色不可见时为 `'***'`。 */
        totalTenantRent: tenantRentTotals.rent,
        /** 底栏「总租客押金」：在租租客合同押金合计；任一行对本角色不可见时为 `'***'`。 */
        totalTenantDeposit: tenantRentTotals.deposit,
        expectedMonthlyRentTotal: toMoneyStr(pricingSum._sum.pricingAmount ?? 0),
        /**
         * 药丸计数：固定不含 `leaseState` / `subState`，其余筛选（关键词、更多筛选、
         * 店面、业态）照常生效。前端药丸只读这一块。
         */
        pillCounts: {
          totalRooms: pillTally.totalRooms,
          vacantRooms: pillTally.vacantRooms,
          reservedRooms: pillTally.reservedRooms,
          leasedRooms: pillTally.leasedRooms,
          expiredRooms: pillTally.expiredRooms,
          frozenRooms: pillTally.frozenRooms,
          unleasedRooms: pillTally.vacantRooms + pillTally.reservedRooms,
        },
        byBusinessType: tally.byBusinessType,
        vacancyBuckets: tally.vacancyBuckets,
      };
    });
  }

  /**
   * 在租租客合同的月租与押金合计。
   *
   * 口径：房间的 `activeContractId` 指向一张 `TENANT_RECEIVABLE` 且仍处于
   * `ACTIVE` / `CHECKING_OUT` 的合同。已到期但未退房的合同仍在租，计入；
   * 空置、已定房间的定价不计入。
   *
   * 脱敏：逐行判断可见性（与列表里「出房价格 / 押金」两列的判定同源，
   * 都用职位 `view*` 开关 + 公司 / 职位核心字段 + 本人绕过），
   * 再交给 `redactAggregate` 求和——只要有一行不可见就整笔 `'***'`，
   * 不能返回部分和，否则可以用合计反推出被遮蔽的那一行。
   */
  private async sumInLeaseTenantRentAndDeposit(
    tx: TenantTxClient,
    tenant: TenantContext,
    rooms: ReadonlyArray<{
      id: string;
      businessType: 'JOINT' | 'WHOLE' | 'CENTRALIZED';
      activeContractId: string | null;
      creatorMemberId: string | null;
      salesmanMemberId: string | null;
      butlerMemberId: string | null;
    }>,
  ): Promise<{ rent: string; deposit: string }> {
    const contractIds = rooms
      .map((r) => r.activeContractId)
      .filter((id): id is string => Boolean(id));
    const contracts =
      contractIds.length > 0
        ? await tx.contractTreaty.findMany({
            where: {
              id: { in: contractIds },
              rentType: 'TENANT_RECEIVABLE',
              contractStatus: { in: ['ACTIVE', 'CHECKING_OUT'] },
              deletedAt: null,
            },
            select: { id: true, rentPrice: true, depositMoney: true },
          })
        : [];
    const contractMap = new Map(contracts.map((c) => [c.id, c]));

    const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
    const actor = {
      isSuperManager: tenant.isSuperManager,
      fieldFlags: evaluateFieldPermissions(tenant),
      companyCoreConfig: coreCtx.companyCoreConfig,
      positionCorePerms: coreCtx.positionCorePerms,
    };

    const rentItems: Array<{ amount: string; visible: boolean }> = [];
    const depositItems: Array<{ amount: string; visible: boolean }> = [];
    for (const r of rooms) {
      const contract = r.activeContractId ? contractMap.get(r.activeContractId) : undefined;
      if (!contract) continue;
      const selfMatch = {
        isCreator: r.creatorMemberId === tenant.memberId,
        isSalesman: r.salesmanMemberId === tenant.memberId,
        isButler: r.butlerMemberId === tenant.memberId,
      };
      rentItems.push({
        amount: toMoneyStr(contract.rentPrice),
        visible:
          resolveFieldVisible(actor, {
            party: 'TENANT',
            businessType: r.businessType,
            field: 'rent',
            selfMatch,
          }),
      });
      depositItems.push({
        amount: toMoneyStr(contract.depositMoney),
        visible:
          resolveFieldVisible(actor, {
            party: 'TENANT',
            businessType: r.businessType,
            field: 'deposit',
            selfMatch,
          }),
      });
    }

    return { rent: redactAggregate(rentItems), deposit: redactAggregate(depositItems) };
  }

  async createRoom(
    tenant: TenantContext,
    input: {
      housingId: string;
      roomNumber: string;
      pricingAmount: string;
      floorNumber?: number | null;
      lowPriceAmount?: string | null;
      insideAreaSqm?: string | null;
      orientation?: string | null;
      roomTypeName?: string | null;
      salesmanMemberId?: string | null;
      helperMemberId?: string | null;
      butlerMemberId?: string | null;
      roomButlerMemberId?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const housing = await tx.housing.findFirst({ where: { id: input.housingId, deletedAt: null } });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Parent housing not found');
      }
      await assertHousingOperationalInScope(tx as unknown as Prisma.TransactionClient, tenant, housing.id);

      await assertMembersInCompany(tx, tenant.companyId, [
        input.salesmanMemberId,
        input.helperMemberId,
        input.butlerMemberId,
        input.roomButlerMemberId,
      ]);

      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
      });
      if (ledger && ledger.usedAmount + ledger.reservedAmount + 1 > ledger.totalPurchased) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.QUOTA_EXCEEDED, 'ROOM_COUNT quota exceeded');
      }

      const room = await tx.room.create({
        data: {
          companyId: tenant.companyId,
          housingId: housing.id,
          storeId: housing.storeId,
          groupId: housing.groupId,
          businessType: housing.businessType,
          houseCode: housing.houseCode,
          roomNumber: input.roomNumber,
          roomTypeName: input.roomTypeName ?? null,
          floorNumber: input.floorNumber ?? null,
          insideAreaSqm: input.insideAreaSqm ?? null,
          orientation: input.orientation ?? null,
          pricingAmount: input.pricingAmount,
          lowPriceAmount: input.lowPriceAmount ?? null,
          ownerFloorPrice: housing.ownerFloorPrice,
          salesmanMemberId:
            input.salesmanMemberId !== undefined
              ? input.salesmanMemberId
              : (housing.salesmanMemberId ?? tenant.memberId),
          helperMemberId:
            input.helperMemberId !== undefined ? input.helperMemberId : housing.helperMemberId,
          butlerMemberId:
            input.butlerMemberId !== undefined
              ? input.butlerMemberId
              : (housing.butlerMemberId ?? null),
          roomButlerMemberId: input.roomButlerMemberId ?? null,
          creatorMemberId: tenant.memberId,
        },
      });

      if (ledger) {
        await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: { increment: 1 }, version: { increment: 1 } },
        });
      }

      const vacantSinceMap = await loadRoomVacantSinceMap(tx, [room]);
      return projectRoomWithFieldMasking(
        { ...room, vacantDays: deriveRoomVacantDays(room, vacantSinceMap) },
        tenant,
      );
    });
  }

  async getRoomDetail(tenant: TenantContext, roomId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
      const room = await tx.room.findFirst({
        where: { AND: [workStoreWhere(tenant), scopeWhere, { id: roomId }] },
        include: {
          housing: {
            include: {
              community: true,
              salesman: { select: { displayName: true } },
              helper: { select: { displayName: true } },
              butler: { select: { displayName: true } },
            },
          },
          store: { select: { storeName: true } },
          salesman: { select: { displayName: true } },
          helper: { select: { displayName: true } },
          butler: { select: { displayName: true } },
          roomButler: { select: { displayName: true } },
        },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found or outside data scope');
      }

      const [devices, earnestBills, meterRecords, auditLogs, activeContract, coreCtx, vacantSinceMap] = await Promise.all([
        tx.smartDevice.findMany({
          where: { roomId: room.id },
          include: { brand: { select: { brandName: true } } },
          orderBy: { deviceType: 'asc' },
        }),
        tx.financeBill.findMany({
          where: {
            AND: [
              buildFinanceBillScopeWhere(tenant),
              {
                roomId: room.id,
                deletedAt: null,
                sourceType: 'DEPOSIT_EARNEST',
                tradeDirection: 'RECEIVABLE',
                billStatus: { in: ['PENDING', 'PARTIAL', 'SETTLED'] },
              },
            ],
          },
          select: { id: true, billCode: true, receivableAmount: true, realAmount: true, counterpartyName: true },
        }),
        tx.iotMeterRecord.findMany({
          where: { roomId: room.id },
          include: { device: { select: { deviceSerialNo: true, deviceName: true, deviceType: true } } },
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
        tx.financialAuditLog.findMany({
          where: { entityType: 'Room', entityId: room.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
        room.activeContractId
          ? tx.contractTreaty.findFirst({
              where: { id: room.activeContractId, deletedAt: null },
              include: {
                salesman: { select: { displayName: true } },
                helper: { select: { displayName: true } },
              },
            })
          : Promise.resolve(null),
        loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId),
        loadRoomVacantSinceMap(tx, [room]),
      ]);

      let earnestTotal = '0.00';
      let earnestSettled = '0.00';
      for (const b of earnestBills) {
        earnestTotal = addMoney(earnestTotal, b.receivableAmount);
        earnestSettled = addMoney(earnestSettled, b.realAmount);
      }

      const rawActiveHelperName = activeContract?.helper?.displayName ?? room.helper?.displayName ?? null;
      const proj = projectRoomWithFieldMasking(
        {
          ...room,
          vacantDays: deriveRoomVacantDays(room, vacantSinceMap),
          activeTenantName: activeContract?.counterpartyNameSnapshot ?? null,
          activeTenantPhoneMasked: activeContract?.counterpartyPhoneMasked ?? null,
          activeSalesmanName: activeContract?.salesman?.displayName ?? room.salesman?.displayName ?? null,
          activeHelperName: rawActiveHelperName,
        },
        tenant,
      );
      const selfMatch = {
        isCreator: room.creatorMemberId === tenant.memberId,
        isSalesman: room.salesmanMemberId === tenant.memberId,
        isButler: room.butlerMemberId === tenant.memberId,
      };
      const canCoreFloor = canAccessCoreField(tenant, coreCtx, room.businessType, 'LANDLORD', 'purchasePrice', selfMatch);
      const canCoreTenantName = canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantName', selfMatch);
      const canCoreTenantPhone = canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantPhone', selfMatch);
      const canCoreHelperName = canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'assistantName', selfMatch);
      const canSeeHelperName = proj._fieldPermissions.viewTenantsHelperName && canCoreHelperName;
      const housingSelfMatch = {
        isCreator: room.housing.creatorMemberId === tenant.memberId,
        isSalesman: room.housing.salesmanMemberId === tenant.memberId,
        isButler: room.housing.butlerMemberId === tenant.memberId,
      };
      const canSeeHousingHelperName =
        proj._fieldPermissions.viewTenantsHelperName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'assistantName', housingSelfMatch);
      const maskedActiveHelperName = rawActiveHelperName
        ? canSeeHelperName
          ? rawActiveHelperName
          : maskPersonName(rawActiveHelperName)
        : null;

      const activeSelfMatch = activeContract
        ? {
            isCreator: room.creatorMemberId === tenant.memberId || activeContract.creatorMemberId === tenant.memberId,
            isSalesman: room.salesmanMemberId === tenant.memberId || activeContract.salesmanMemberId === tenant.memberId,
            isButler:
              room.butlerMemberId === tenant.memberId ||
              activeContract.housekeeperMemberId === tenant.memberId,
          }
        : selfMatch;
      const canSeeActiveTenantName =
        proj._fieldPermissions.viewTenantsName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantName', activeSelfMatch);
      const canSeeActiveTenantPhone =
        proj._fieldPermissions.viewTenantsPhone &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantPhone', activeSelfMatch);
      const canSeeActiveOtherPhone =
        proj._fieldPermissions.viewTenantsOtherPhone &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'otherPhone', activeSelfMatch);
      const canSeeActiveIdAddress =
        proj._fieldPermissions.viewIdAddress &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantAddress', activeSelfMatch);
      const canSeeActiveHelperName =
        proj._fieldPermissions.viewTenantsHelperName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'assistantName', activeSelfMatch);
      const canSeeSalesmanName =
        proj._fieldPermissions.viewTenantsSalesmanName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'salesmanName', selfMatch);
      const canSeeHousingSalesmanName =
        proj._fieldPermissions.viewTenantsSalesmanName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'salesmanName', housingSelfMatch);
      const canSeeActiveSalesmanName =
        proj._fieldPermissions.viewTenantsSalesmanName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'salesmanName', activeSelfMatch);
      const canSeeEarnest =
        proj._fieldPermissions.viewTenantsDepositMoney &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantDeposit', selfMatch);

      const rawActiveSalesmanName = activeContract?.salesman?.displayName ?? room.salesman?.displayName ?? null;
      return {
        ...proj,
        ownerFloorPrice: canCoreFloor ? proj.ownerFloorPrice : null,
        activeSalesmanName: rawActiveSalesmanName
          ? canSeeActiveSalesmanName
            ? rawActiveSalesmanName
            : maskPersonName(rawActiveSalesmanName)
          : null,
        activeHelperName: maskedActiveHelperName,
        activeTenantNameMasked: canCoreTenantName
          ? proj.activeTenantNameMasked
          : proj.activeTenantNameMasked
            ? maskPersonName(proj.activeTenantNameMasked)
            : null,
        activeTenantPhoneMasked:
          proj._fieldPermissions.viewTenantsPhone && canCoreTenantPhone ? proj.activeTenantPhoneMasked : null,
        storeName: room.store.storeName,
        communityId: room.housing.communityId,
        communityName: room.housing.community.communityName,
        address: room.housing.community.address,
        salesmanMemberId: room.salesmanMemberId,
        salesmanName: room.salesman?.displayName
          ? canSeeSalesmanName
            ? room.salesman.displayName
            : maskPersonName(room.salesman.displayName)
          : null,
        helperMemberId: room.helperMemberId,
        helperName: room.helper?.displayName
          ? canSeeHelperName
            ? room.helper.displayName
            : maskPersonName(room.helper.displayName)
          : null,
        butlerMemberId: room.housing.butlerMemberId ?? room.butlerMemberId,
        butlerName: room.housing.butler?.displayName ?? room.butler?.displayName ?? null,
        roomButlerMemberId: room.roomButlerMemberId,
        roomButlerName: room.roomButler?.displayName ?? null,
        housingSalesmanMemberId: room.housing.salesmanMemberId,
        housingSalesmanName: room.housing.salesman?.displayName
          ? canSeeHousingSalesmanName
            ? room.housing.salesman.displayName
            : maskPersonName(room.housing.salesman.displayName)
          : null,
        housingHelperMemberId: room.housing.helperMemberId,
        housingHelperName: room.housing.helper?.displayName
          ? canSeeHousingHelperName
            ? room.housing.helper.displayName
            : maskPersonName(room.housing.helper.displayName)
          : null,
        activeContract: activeContract
          ? {
              id: activeContract.id,
              contractNo: activeContract.contractNo,
              counterpartyName: canSeeActiveTenantName
                ? activeContract.counterpartyNameSnapshot
                : maskPersonName(activeContract.counterpartyNameSnapshot),
              counterpartyPhoneMasked: canSeeActiveTenantPhone ? activeContract.counterpartyPhoneMasked : null,
              otherPhoneMasked: canSeeActiveOtherPhone ? activeContract.otherPhoneMasked : null,
              idAddress: canSeeActiveIdAddress ? activeContract.idAddress : null,
              salesmanMemberId: activeContract.salesmanMemberId,
              salesmanName: activeContract.salesman?.displayName
                ? canSeeActiveSalesmanName
                  ? activeContract.salesman.displayName
                  : maskPersonName(activeContract.salesman.displayName)
                : null,
              helperMemberId: activeContract.helperMemberId,
              helperName: activeContract.helper?.displayName
                ? canSeeActiveHelperName
                  ? activeContract.helper.displayName
                  : maskPersonName(activeContract.helper.displayName)
                : null,
            }
          : null,
        smartDevices: devices.map((d) => ({
          id: d.id,
          deviceType: d.deviceType,
          deviceSerialNo: d.deviceSerialNo,
          brandName: d.brand.brandName,
          onlineState: d.onlineState,
          relayState: d.relayState,
          batteryPct: d.batteryPct,
          surplusQuantity: d.surplusQuantity ? toRateStr(d.surplusQuantity) : null,
          abnormalCode: d.abnormalCode,
        })),
        earnestSummary: {
          billCount: earnestBills.length,
          totalAmount: canSeeEarnest ? earnestTotal : '***',
          settledAmount: canSeeEarnest ? earnestSettled : '***',
          latestCounterpartyName: earnestBills[0]?.counterpartyName
            ? proj._fieldPermissions.viewTenantsName && canCoreTenantName
              ? earnestBills[0].counterpartyName
              : maskPersonName(earnestBills[0].counterpartyName)
            : null,
        },
        recentMeterRecords: meterRecords.map((m) => ({
          id: m.id,
          deviceId: m.deviceId,
          deviceSerialNo: m.device.deviceSerialNo,
          deviceName: m.device.deviceName,
          deviceType: m.device.deviceType,
          eventType: m.eventType,
          quantityDelta: m.quantityDelta ? toRateStr(m.quantityDelta) : null,
          readingAfter: m.readingAfter ? toRateStr(m.readingAfter) : null,
          amountYuan: m.amountYuan ? toMoneyStr(m.amountYuan) : null,
          operatorName: m.operatorName,
          remark: m.remark,
          createdAt: m.createdAt.toISOString(),
        })),
        recentAuditLogs: auditLogs.map((a) => ({
          id: a.id,
          actionCode: a.actionCode,
          beforeState: a.beforeState,
          afterState: a.afterState,
          deltaAmount: a.deltaAmount ? toMoneyStr(a.deltaAmount) : null,
          createdAt: a.createdAt.toISOString(),
        })),
      };
    });
  }

  async batchUpdateRoomPricing(
    tenant: TenantContext,
    input: { roomIds: string[]; mode: 'FIXED' | 'DELTA_AMOUNT' | 'DELTA_PCT'; value: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
      const rooms = await tx.room.findMany({
        where: { AND: [scopeWhere, { id: { in: input.roomIds }, deletedAt: null }] },
        select: { id: true, houseCode: true, roomNumber: true, pricingAmount: true, version: true },
      });
      if (rooms.length === 0) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到可调价的房源记录');
      }

      const results: Array<{
        roomId: string;
        houseCode: string;
        roomNumber: string;
        beforePrice: string;
        afterPrice: string;
      }> = [];

      for (const room of rooms) {
        const beforePrice = toMoneyStr(room.pricingAmount);
        let nextPrice: string;
        if (input.mode === 'FIXED') {
          nextPrice = toMoneyStr(input.value);
        } else if (input.mode === 'DELTA_AMOUNT') {
          nextPrice = addMoney(beforePrice, input.value);
        } else {
          const factor = toDecimal(1).plus(toDecimal(input.value).div(100));
          nextPrice = toMoneyStr(toDecimal(beforePrice).mul(factor));
        }
        if (toDecimal(nextPrice).lte(0)) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            `房间 ${room.houseCode}-${room.roomNumber} 调价后租金必须大于 0`,
          );
        }
        await tx.room.update({
          where: { id: room.id },
          data: { pricingAmount: nextPrice, version: { increment: 1 } },
        });
        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'Room',
          entityId: room.id,
          actionCode: 'ROOM_BATCH_PRICING',
          actorMemberId: tenant.memberId,
          beforeState: { pricingAmount: beforePrice, mode: input.mode, value: input.value },
          afterState: { pricingAmount: nextPrice },
          deltaAmount: subMoney(nextPrice, beforePrice),
        });
        results.push({
          roomId: room.id,
          houseCode: room.houseCode,
          roomNumber: room.roomNumber,
          beforePrice,
          afterPrice: nextPrice,
        });
      }

      return { updatedCount: results.length, items: results };
    });
  }

  async updateRoom(
    tenant: TenantContext,
    roomId: string,
    input: {
      pricingAmount?: string;
      lowPriceAmount?: string | null;
      insideAreaSqm?: string | null;
      orientation?: string | null;
      floorNumber?: number | null;
      roomTypeName?: string | null;
      hasPrivateBath?: boolean;
      hasBalcony?: boolean;
      hasAirConditioner?: boolean;
      houseTags?: string[];
      version: number;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const prev = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        select: {
          pricingAmount: true,
          lowPriceAmount: true,
          insideAreaSqm: true,
          orientation: true,
          floorNumber: true,
          roomTypeName: true,
          hasPrivateBath: true,
          hasBalcony: true,
          hasAirConditioner: true,
        },
      });
      if (!prev) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      const res = await tx.room.updateMany({
        where: { id: roomId, deletedAt: null, version: input.version },
        data: {
          ...(input.pricingAmount !== undefined ? { pricingAmount: input.pricingAmount } : {}),
          ...(input.lowPriceAmount !== undefined ? { lowPriceAmount: input.lowPriceAmount } : {}),
          ...(input.insideAreaSqm !== undefined ? { insideAreaSqm: input.insideAreaSqm } : {}),
          ...(input.orientation !== undefined ? { orientation: input.orientation } : {}),
          ...(input.floorNumber !== undefined ? { floorNumber: input.floorNumber } : {}),
          ...(input.roomTypeName !== undefined ? { roomTypeName: input.roomTypeName } : {}),
          ...(input.hasPrivateBath !== undefined ? { hasPrivateBath: input.hasPrivateBath } : {}),
          ...(input.hasBalcony !== undefined ? { hasBalcony: input.hasBalcony } : {}),
          ...(input.hasAirConditioner !== undefined ? { hasAirConditioner: input.hasAirConditioner } : {}),
          ...(input.houseTags !== undefined ? { houseTags: input.houseTags as Prisma.InputJsonValue } : {}),
          version: { increment: 1 },
        },
      });
      if (res.count === 0) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Room version mismatch or missing');
      }
      const updated = await tx.room.findUniqueOrThrow({ where: { id: roomId } });
      const priceChanged =
        input.pricingAmount !== undefined || input.lowPriceAmount !== undefined;
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Room',
        entityId: roomId,
        actionCode: priceChanged ? 'ROOM_PRICE_UPDATED' : 'ROOM_INFO_UPDATED',
        actorMemberId: tenant.memberId,
        beforeState: prev
          ? {
              pricingAmount: toMoneyStr(prev.pricingAmount),
              lowPriceAmount: prev.lowPriceAmount ? toMoneyStr(prev.lowPriceAmount) : null,
              orientation: prev.orientation,
              floorNumber: prev.floorNumber,
              roomTypeName: prev.roomTypeName,
              insideAreaSqm: prev.insideAreaSqm ? toMoneyStr(prev.insideAreaSqm) : null,
            }
          : undefined,
        afterState: {
          pricingAmount: toMoneyStr(updated.pricingAmount),
          lowPriceAmount: updated.lowPriceAmount ? toMoneyStr(updated.lowPriceAmount) : null,
          orientation: updated.orientation,
          floorNumber: updated.floorNumber,
          roomTypeName: updated.roomTypeName,
          insideAreaSqm: updated.insideAreaSqm ? toMoneyStr(updated.insideAreaSqm) : null,
        },
        deltaAmount: prev && input.pricingAmount !== undefined ? subMoney(updated.pricingAmount, prev.pricingAmount) : undefined,
      });
      const vacantSinceMap = await loadRoomVacantSinceMap(tx, [updated]);
      return projectRoomWithFieldMasking(
        { ...updated, vacantDays: deriveRoomVacantDays(updated, vacantSinceMap) },
        tenant,
      );
    });
  }

  async updateOperationalFlags(
    tenant: TenantContext,
    roomId: string,
    input: { isDirty?: boolean; isConfiguring?: boolean; isFrozen?: boolean; version: number },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const prev = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        select: { isDirty: true, isConfiguring: true, isFrozen: true },
      });
      if (!prev) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      const res = await tx.room.updateMany({
        where: { id: roomId, deletedAt: null, version: input.version },
        data: {
          ...(input.isDirty !== undefined ? { isDirty: input.isDirty } : {}),
          ...(input.isConfiguring !== undefined ? { isConfiguring: input.isConfiguring } : {}),
          ...(input.isFrozen !== undefined ? { isFrozen: input.isFrozen } : {}),
          version: { increment: 1 },
        },
      });
      if (res.count === 0) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Room version mismatch or missing');
      }
      const updated = await tx.room.findUniqueOrThrow({ where: { id: roomId } });
      await appendOutboxEvent(tx, tenant.companyId, 'Room', roomId, 'room.flags_changed', {
        isDirty: updated.isDirty,
        isConfiguring: updated.isConfiguring,
        isFrozen: updated.isFrozen,
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Room',
        entityId: roomId,
        actionCode: 'ROOM_FLAGS_UPDATED',
        actorMemberId: tenant.memberId,
        beforeState: prev ?? undefined,
        afterState: {
          isDirty: updated.isDirty,
          isConfiguring: updated.isConfiguring,
          isFrozen: updated.isFrozen,
        },
      });
      const vacantSinceMap = await loadRoomVacantSinceMap(tx, [updated]);
      return projectRoomWithFieldMasking(
        { ...updated, vacantDays: deriveRoomVacantDays(updated, vacantSinceMap) },
        tenant,
      );
    });
  }

  async resolveEffectiveRulesForScope(
    tenant: TenantContext,
    query: { ruleDomain: string; businessType?: string; storeId?: string; communityId?: string; roomId?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const unrestricted = isUnrestrictedScope(tenant);
      if (!unrestricted) {
        if (query.storeId) {
          assertStoreIdInTenantScope(tenant, query.storeId, '门店不存在或超出数据权限范围');
        }
        if (query.roomId) {
          await assertRoomOperationalInScope(
            tx as unknown as Prisma.TransactionClient,
            tenant,
            query.roomId,
            '房间不存在或超出数据权限范围',
          );
        }
      }

      // 查询具体房间的审核门时，继承范围与执行端一样来自该房间。
      const gateRoom = query.ruleDomain === 'AUDIT_GATE' && query.roomId
        ? await tx.room.findFirst({
            where: { id: query.roomId, AND: [buildPrimaryRoomOperationalScopeWhere(tenant)] },
            select: { storeId: true, businessType: true, housing: { select: { communityId: true } } },
          })
        : null;
      if (query.ruleDomain === 'AUDIT_GATE' && query.roomId && !gateRoom) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在或超出数据权限范围');
      }

      const entries = await tx.businessRuleConfig.findMany({
        where: { ruleDomain: query.ruleDomain as Prisma.EnumRuleDomainFilter },
      });

      const scopedEntries = unrestricted
        ? entries
        : entries.filter((e) => {
            if (e.scopeType === 'COMPANY') return e.scopeId === tenant.companyId;
            if (e.scopeType === 'STORE') return isStoreIdInTenantScope(tenant, e.scopeId);
            if (e.scopeType === 'ROOM') return Boolean(query.roomId && e.scopeId === query.roomId);
            return true;
          });

      return resolveEffectiveRules(
        scopedEntries.map((e) => ({
          scopeType: e.scopeType as ScopeTier,
          scopeId: e.scopeId,
          ruleKey: e.ruleKey,
          businessType: e.businessType,
          rulePayload: (e.rulePayload || {}) as Record<string, unknown>,
        })),
        {
          companyId: tenant.companyId,
          ruleDomain: query.ruleDomain,
          storeId: gateRoom?.storeId ?? query.storeId ?? null,
          communityId: gateRoom?.housing.communityId ?? query.communityId ?? null,
          roomId: query.roomId ?? null,
          businessType: gateRoom?.businessType ?? query.businessType ?? null,
        },
      );
    });
  }

  async upsertScopedRule(
    tenant: TenantContext,
    scopeType: 'COMPANY' | 'STORE' | 'COMMUNITY' | 'ROOM',
    scopeId: string,
    input: {
      ruleDomain: 'RENTAL_DEFAULT' | 'REALNAME_VERIFY' | 'CRM_PROTECT' | 'FINANCE_POLICY' | 'AUDIT_GATE' | 'APPROVAL_WORKFLOW' | 'LIST_VIEW' | 'WECHAT_CONFIG' | 'HR_ATTENDANCE';
      businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT' | null;
      ruleKey: string;
      rulePayload: Record<string, unknown>;
      /** 为 true 时把提交的键合并到现有 payload，而不是整份替换。 */
      mergeRulePayload?: boolean;
    },
  ) {
    if (scopeType === 'COMPANY') {
      if (!isUnrestrictedScope(tenant) || scopeId !== tenant.companyId) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          '仅企业级管理员可修改全公司业务规则',
        );
      }
    }
    if (scopeType === 'COMMUNITY' && !isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可修改小区级业务规则',
      );
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 通用 rules 入口也能写防撞单规则，必须与 CRM 专用入口 / 创建改号共用同一把排他锁。
      // 只按规则身份（CRM_PROTECT / reserve_protect_policy）加锁，其他规则的写入不受影响。
      if (input.ruleDomain === 'CRM_PROTECT' && input.ruleKey === 'reserve_protect_policy') {
        await lockReserveProtectPolicyExclusive(tx, tenant.companyId);
      }
      if (scopeType === 'STORE') {
        if ((tenant.dataRange === 'SELF' || tenant.dataRange === 'GROUP') && !tenant.isSuperManager) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            '仅门店及以上管理员可修改门店级业务规则',
          );
        }
        const store = await tx.storeFront.findFirst({
          where: { id: scopeId, deletedAt: null },
          select: { id: true },
        });
        if (!store) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '门店不存在');
        }
        assertStoreIdInTenantScope(tenant, scopeId, '门店不存在或超出数据权限范围');
      } else if (scopeType === 'COMMUNITY') {
        const community = await tx.propertyCommunity.findFirst({
          where: { id: scopeId, deletedAt: null },
          select: { id: true },
        });
        if (!community) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '小区不存在');
        }
      } else if (scopeType === 'ROOM') {
        const room = await tx.room.findFirst({
          where: { id: scopeId, deletedAt: null },
          select: { id: true },
        });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在');
        }
        await assertRoomOperationalInScope(
          tx as unknown as Prisma.TransactionClient,
          tenant,
          scopeId,
          '房间不存在或超出数据权限范围',
        );
      }

      // 权限与范围检查全部通过后才做逾期费校验/规范化，避免非法 payload 抢先返回 400。
      const submittedPayload: Record<string, unknown> = { ...input.rulePayload };
      if (input.ruleKey === 'qft_lease_preferences' && submittedPayload.overdueFee !== undefined) {
        const overdueFeeMessage = validateOverdueFeeConfig(submittedPayload.overdueFee);
        if (overdueFeeMessage) {
          // 校验在写入之前完成，失败时不会把「启用应收账单逾期费」落库为开启。
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, overdueFeeMessage);
        }
        submittedPayload.overdueFee = normalizeOverdueFeeConfig(
          submittedPayload.overdueFee,
        ) as unknown as Prisma.InputJsonValue;
      }

      if (input.mergeRulePayload) {
        // 按键合并必须在数据库内原子完成：不先读旧快照再整包写回，避免覆盖并发保存的其它键。
        // 未提交 businessType 时保留库里原值，避免把限定整租等类型的规则扩大适用范围。
        const mergedBusinessType =
          input.businessType === undefined
            ? Prisma.sql`"business_rule_configs"."business_type"`
            : Prisma.sql`EXCLUDED."business_type"`;
        const mergedRows = await tx.$queryRaw<
          Array<{
            id: string;
            scope_type: string;
            scope_id: string;
            rule_domain: string;
            rule_key: string;
            rule_payload: Record<string, unknown>;
          }>
        >(Prisma.sql`
          INSERT INTO "business_rule_configs"
            ("company_id", "scope_type", "scope_id", "rule_domain", "business_type", "rule_key", "rule_payload", "updated_by_id", "updated_at")
          VALUES
            (${tenant.companyId}::uuid, ${scopeType}::"ConfigScopeType", ${scopeId}::uuid, ${input.ruleDomain}::"RuleDomain",
             ${input.businessType ?? null}::"BusinessType", ${input.ruleKey}, ${JSON.stringify(submittedPayload)}::jsonb,
             ${tenant.memberId}::uuid, now())
          ON CONFLICT ("company_id", "scope_type", "scope_id", "rule_domain", "rule_key")
          DO UPDATE SET
            "business_type" = ${mergedBusinessType},
            "rule_payload" = "business_rule_configs"."rule_payload" || EXCLUDED."rule_payload",
            "updated_by_id" = EXCLUDED."updated_by_id",
            "updated_at" = now()
          RETURNING "id", "scope_type", "scope_id", "rule_domain", "rule_key", "rule_payload"
        `);
        const saved = mergedRows[0];
        return {
          id: saved.id,
          scopeType: saved.scope_type,
          scopeId: saved.scope_id,
          ruleDomain: saved.rule_domain,
          ruleKey: saved.rule_key,
          rulePayload: saved.rule_payload,
        };
      }

      const saved = await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType,
            scopeId,
            ruleDomain: input.ruleDomain,
            ruleKey: input.ruleKey,
          },
        },
        create: {
          companyId: tenant.companyId,
          scopeType,
          scopeId,
          ruleDomain: input.ruleDomain,
          businessType: input.businessType ?? null,
          ruleKey: input.ruleKey,
          rulePayload: submittedPayload as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
        update: {
          businessType: input.businessType ?? null,
          rulePayload: submittedPayload as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
      });
      return {
        id: saved.id,
        scopeType: saved.scopeType,
        scopeId: saved.scopeId,
        ruleDomain: saved.ruleDomain,
        ruleKey: saved.ruleKey,
        rulePayload: saved.rulePayload,
      };
    });
  }

  async listViews(tenant: TenantContext, viewCode: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      return tx.userViewPreference.findMany({
        where: {
          viewCode,
          OR: [{ scope: 'COMPANY' }, { scope: 'PERSONAL', memberId: tenant.memberId }],
        },
        orderBy: [{ isDefault: 'desc' }, { sortOrder: 'asc' }],
      });
    });
  }

  async createView(
    tenant: TenantContext,
    viewCode: string,
    input: {
      scope: 'PERSONAL' | 'COMPANY';
      viewName: string;
      isDefault: boolean;
      rowHeight: string;
      filterConfig?: Record<string, unknown>;
      columnConfig: Record<string, unknown>[];
    },
  ) {
    if (input.scope === 'COMPANY' && !isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可创建全公司共享视图',
      );
    }
    const targetMemberId = input.scope === 'PERSONAL' ? tenant.memberId : null;
    const create = () =>
      this.prisma.withTenant(tenant.companyId, async (tx) => {
        // 首次创建已落库但响应丢失时，重试必须返回同一条个人视图，
        // 不能取消第一条的默认标记后再插入第二条（PENDING 195）。
        if (input.scope === 'PERSONAL') {
          const existing = await tx.userViewPreference.findFirst({
            where: {
              viewCode,
              scope: 'PERSONAL',
              memberId: targetMemberId,
            },
          });
          if (existing) return { ...existing, createdNow: false };
        }
        if (input.isDefault) {
          await tx.userViewPreference.updateMany({
            where: { viewCode, scope: input.scope, memberId: targetMemberId, isDefault: true },
            data: { isDefault: false },
          });
        }
        const view = await tx.userViewPreference.create({
          data: {
            companyId: tenant.companyId,
            viewCode,
            scope: input.scope,
            memberId: targetMemberId,
            viewName: input.viewName,
            isDefault: input.isDefault,
            rowHeight: input.rowHeight,
            filterConfig: (input.filterConfig ?? {}) as Prisma.InputJsonValue,
            columnConfig: input.columnConfig as Prisma.InputJsonValue,
          },
        });
        return { ...view, createdNow: true };
      });
    try {
      return await create();
    } catch (error) {
      // 两个并发创建同时查不到记录时，唯一约束只允许一个成功；
      // 后到的创建返回已经落库的那条，仍然只有一条个人视图。
      if (
        input.scope === 'PERSONAL' &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return this.prisma.withTenant(tenant.companyId, async (tx) => {
          const existing = await tx.userViewPreference.findFirstOrThrow({
            where: {
              viewCode,
              scope: 'PERSONAL',
              memberId: targetMemberId,
            },
          });
          return { ...existing, createdNow: false };
        });
      }
      throw error;
    }
  }

  async updateView(
    tenant: TenantContext,
    viewCode: string,
    viewId: string,
    input: {
      scope: 'PERSONAL' | 'COMPANY';
      viewName: string;
      isDefault: boolean;
      rowHeight: string;
      filterConfig?: Record<string, unknown>;
      columnConfig: Record<string, unknown>[];
      expectedVersion?: number;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.userViewPreference.findFirst({ where: { id: viewId } });
      if (!existing || existing.viewCode !== viewCode) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '视图配置不存在');
      }
      if ((existing.scope === 'COMPANY' || input.scope === 'COMPANY') && !isUnrestrictedScope(tenant)) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          '仅企业级管理员可修改全公司共享视图',
        );
      }
      if (existing.scope === 'PERSONAL' && existing.memberId !== tenant.memberId) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '视图配置不存在');
      }
      if ((existing.scope === 'PERSONAL' || input.scope === 'PERSONAL') && !Number.isInteger(input.expectedVersion)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '修改个人视图必须提供整数 expectedVersion',
        );
      }
      const targetMemberId = input.scope === 'PERSONAL' ? existing.memberId ?? tenant.memberId : null;
      if (input.isDefault) {
        await tx.userViewPreference.updateMany({
          where: { viewCode, scope: input.scope, memberId: targetMemberId, isDefault: true, id: { not: viewId } },
          data: { isDefault: false },
        });
      }
      /**
       * filterConfig 合并只用于个人视图：只改列 / 行高时保留原有筛选键。
       * 显式提交 `{}` 视为清空；公司视图仍按提交对象整份替换，保持既有更新语义。
       */
      const filterConfig =
        existing.scope === 'PERSONAL' &&
        input.scope === 'PERSONAL' &&
        input.filterConfig && Object.keys(input.filterConfig).length > 0
          ? {
              ...((existing.filterConfig ?? {}) as Record<string, unknown>),
              ...input.filterConfig,
            }
          : input.filterConfig;
      const data = {
        scope: input.scope,
        memberId: targetMemberId,
        viewName: input.viewName,
        isDefault: input.isDefault,
        rowHeight: input.rowHeight,
        ...(filterConfig !== undefined ? { filterConfig: filterConfig as Prisma.InputJsonValue } : {}),
        columnConfig: input.columnConfig as Prisma.InputJsonValue,
        // 整数版本号每次写入递增；不再依赖 TIMESTAMPTZ(6) 的微秒精度。
        version: { increment: 1 },
      };
      /**
       * 带版本的条件更新：读取后若已有更新落库（例如同一视图的另一次保存），
       * 本次过期载荷返回 409，不得用旧配置整份覆盖最新配置。
       */
      const applied = await tx.userViewPreference.updateMany({
        where: {
          id: viewId,
          scope: existing.scope,
          memberId: existing.memberId,
          version: input.expectedVersion ?? existing.version,
        },
        data,
      });
      if (applied.count !== 1) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '视图配置已被更新，请刷新后重试',
        );
      }
      return tx.userViewPreference.findUniqueOrThrow({ where: { id: viewId } });
    });
  }

  async deleteView(tenant: TenantContext, viewId: string, viewCode?: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.userViewPreference.findFirst({ where: { id: viewId } });
      if (!existing || (viewCode && existing.viewCode !== viewCode)) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '视图配置不存在');
      }
      if (existing.scope === 'COMPANY' && !isUnrestrictedScope(tenant)) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          '仅企业级管理员可删除全公司共享视图',
        );
      }
      if (existing.scope === 'PERSONAL' && existing.memberId !== tenant.memberId) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '视图配置不存在');
      }
      await tx.userViewPreference.delete({ where: { id: viewId } });
    });
  }

  async registerDeposit(
    tenant: TenantContext,
    roomId: string,
    input: {
      counterpartyName: string;
      counterpartyPhone: string;
      depositAmount: string;
      expectedMoveInDate: string;
      helperMemberId?: string | null;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertMembersInCompany(tx, tenant.companyId, [input.helperMemberId]);

      const pHash = hmacBlindIndex(input.counterpartyPhone);
      const blacklisted = await tx.tenantBlacklist.findFirst({
        where: { isActive: true, phoneHash: pHash },
      });
      if (blacklisted) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `人员已被列入企业黑名单 (${blacklisted.personName})：${blacklisted.reason}`,
        );
      }

      await lockRoomForUpdate(tx, roomId);
      const room = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        include: { housing: { include: { community: true } } },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, room.id);
      if (room.leaseState !== 'VACANT' || room.isFrozen) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          'Only non-frozen VACANT room can register earnest deposit',
        );
      }
      await assertNoActiveEarnestReceivableInTx(tx, room.id);

      const updatedRoom = await tx.room.update({
        where: { id: room.id },
        data: { leaseState: 'RESERVED', version: { increment: 1 } },
      });

      const subj =
        (await tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'earnest' } })) ??
        (await tx.feeSubject.findFirst({ where: { groupCode: '121' } }));

      const addressSnapshot = `${room.housing.community.communityName} ${room.housing.doorNumber} ${room.roomNumber}`;
      const billCode = `ZD-DJ-${Date.now().toString().slice(-7)}-${randomUUID().slice(0, 3).toUpperCase()}`;

      let createdBillId: string | null = null;
      if (subj) {
        const bill = await tx.financeBill.create({
          data: {
            companyId: tenant.companyId,
            billCode,
            storeId: room.storeId,
            housingId: room.housingId,
            roomId: room.id,
            sourceType: 'DEPOSIT_EARNEST',
            tradeDirection: 'RECEIVABLE',
            counterpartyType: 'TENANT',
            counterpartyName: input.counterpartyName,
            propertyAddressSnapshot: addressSnapshot,
            houseCodeSnapshot: room.houseCode,
            billTerm: `定金锁定 (${maskPhone(input.counterpartyPhone)})`,
            tradeDate: new Date(`${input.expectedMoveInDate}T00:00:00Z`),
            receivableAmount: input.depositAmount,
            realAmount: '0.00',
            debtAmount: input.depositAmount,
            billStatus: 'PENDING',
            salesmanMemberId: tenant.memberId,
            helperMemberId: input.helperMemberId ?? null,
          },
        });
        createdBillId = bill.id;
        await tx.financeBillItem.create({
          data: {
            companyId: tenant.companyId,
            billId: bill.id,
            billItemCode: `ZDMX-DJ-${randomUUID().slice(0, 6).toUpperCase()}`,
            feeSubjectId: subj.id,
            level1Code: subj.groupCode,
            level2Code: subj.subjectCode,
            tradeDirection: 'RECEIVABLE',
            itemTradeDate: new Date(`${input.expectedMoveInDate}T00:00:00Z`),
            amount: input.depositAmount,
            costBearingParty: 'TENANT',
            remark: input.remark ?? `房间定金登记（预计入住 ${input.expectedMoveInDate}）`,
          },
        });
      }

      const gateConfig = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
        },
      });
      const gatePayload = (gateConfig?.rulePayload || {}) as { earnestRegister?: boolean };
      let approvalId: string | null = null;
      if (gatePayload.earnestRegister !== false) {
        const approvalNo = `SP-DJ-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
        const approval = await tx.approvalInstance.create({
          data: {
            companyId: tenant.companyId,
            approvalNo,
            bizScene: 'EARNEST_REGISTER',
            bizEntityType: 'Room',
            bizEntityId: room.id,
            requiredAuthCode: 'lease:room:register_deposit',
            storeId: room.storeId,
            applicantMemberId: tenant.memberId,
            auditStatus: 'PENDING',
            payloadSnapshot: {
              address: addressSnapshot,
              counterpartyName: input.counterpartyName,
              phoneEncryptedPreview: encryptPii(input.counterpartyPhone) ? maskPhone(input.counterpartyPhone) : undefined,
              phoneHash: pHash,
              earnestBillId: createdBillId,
              depositMoney: input.depositAmount,
              expectedMoveIn: input.expectedMoveInDate,
            },
          },
        });
        approvalId = approval.id;
      }

      await appendOutboxEvent(tx, tenant.companyId, 'Room', room.id, 'room.deposit_registered', {
        billId: createdBillId,
        approvalId,
        depositAmount: input.depositAmount,
        helperMemberId: input.helperMemberId ?? null,
      });

      const vacantSinceMap = await loadRoomVacantSinceMap(tx, [updatedRoom]);
      return {
        room: projectRoomWithFieldMasking(
          { ...updatedRoom, vacantDays: deriveRoomVacantDays(updatedRoom, vacantSinceMap) },
          tenant,
        ),
        billId: createdBillId,
        billCode,
        approvalId,
        helperMemberId: input.helperMemberId ?? null,
      };
    });
  }

  async createRoomDepositRecord(
    tenant: TenantContext,
    roomId: string,
    input: {
      depositAmount: string;
      depositAt: string;
      validUntil: string;
      paymentMode: 'ONLINE' | 'OFFLINE';
      customerName: string;
      idType: string;
      idNumber: string;
      contractStart: string;
      customerPhone: string;
      leaseTermCode: 'ONE_YEAR' | 'HALF_YEAR' | 'THREE_MONTHS' | 'ONE_MONTH';
      agreedRent: string;
      paymentMethodCode: 'quarterly' | 'monthly' | 'semiannual' | 'annual';
      agreedDeposit: string;
      salesmanMemberId: string;
      giftDays: number;
      helperMemberId?: string | null;
      contractEnd: string;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertMembersInCompany(tx, tenant.companyId, [input.salesmanMemberId, input.helperMemberId ?? null]);

      await lockRoomForUpdate(tx, roomId);
      const room = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        include: { housing: { include: { community: true } } },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, room.id);
      // 同一预订只承接一笔定金应收；已定/已有有效定金的房间必须在建账前拒绝第二笔。
      if (room.leaseState !== 'VACANT') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '房间已定或已租，同一预订只允许一笔定金；不能在建账时再补记第二笔定金',
        );
      }
      await assertNoActiveEarnestReceivableInTx(tx, room.id);

      const subj =
        (await tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'earnest' } })) ??
        (await tx.feeSubject.findFirst({ where: { groupCode: '121' } }));
      if (!subj) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '定金费用科目未配置，无法保存定金账单',
        );
      }

      const addressSnapshot = `${room.housing.community.communityName} ${room.housing.doorNumber} ${room.roomNumber}`;
      const billCode = `ZD-DJ-${Date.now().toString().slice(-7)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const depositAt = new Date(input.depositAt);
      const bill = await tx.financeBill.create({
        data: {
          companyId: tenant.companyId,
          billCode,
          storeId: room.storeId,
          housingId: room.housingId,
          roomId: room.id,
          sourceType: 'DEPOSIT_EARNEST',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: input.customerName.trim(),
          propertyAddressSnapshot: addressSnapshot,
          houseCodeSnapshot: room.houseCode,
          billTerm: `定金 ${input.leaseTermCode}`,
          billPeriodStart: new Date(`${input.contractStart}T00:00:00Z`),
          billPeriodEnd: new Date(`${input.contractEnd}T00:00:00Z`),
          tradeDate: depositAt,
          receivableAmount: input.depositAmount,
          realAmount: '0.00',
          debtAmount: input.depositAmount,
          billStatus: 'PENDING',
          salesmanMemberId: input.salesmanMemberId,
          helperMemberId: input.helperMemberId ?? null,
        },
      });

      await tx.financeBillItem.create({
        data: {
          companyId: tenant.companyId,
          billId: bill.id,
          billItemCode: `ZDMX-DJ-${randomUUID().slice(0, 6).toUpperCase()}`,
          feeSubjectId: subj.id,
          level1Code: subj.groupCode,
          level2Code: subj.subjectCode,
          tradeDirection: 'RECEIVABLE',
          itemTradeDate: depositAt,
          periodStart: new Date(`${input.contractStart}T00:00:00Z`),
          periodEnd: new Date(`${input.contractEnd}T00:00:00Z`),
          amount: input.depositAmount,
          costBearingParty: 'TENANT',
          remark: `定金有效期至 ${input.validUntil}；收款模式 ${input.paymentMode === 'ONLINE' ? '线上收款' : '线下收款'}`,
        },
      });

      const record = await tx.roomDepositRecord.create({
        data: {
          companyId: tenant.companyId,
          roomId: room.id,
          billId: bill.id,
          depositAmount: input.depositAmount,
          depositAt,
          validUntil: new Date(`${input.validUntil}T00:00:00Z`),
          paymentMode: input.paymentMode,
          customerName: input.customerName.trim(),
          idType: input.idType.trim(),
          idNumberEncrypted: encryptPii(input.idNumber.trim()) ?? null,
          idNumberHash: hmacBlindIndex(input.idNumber.trim()),
          idNumberMasked: maskIdNumberText(input.idNumber),
          customerPhoneHash: hmacBlindIndex(input.customerPhone.trim()),
          customerPhoneMasked: maskPhone(input.customerPhone.trim()),
          contractStart: new Date(`${input.contractStart}T00:00:00Z`),
          contractEnd: new Date(`${input.contractEnd}T00:00:00Z`),
          leaseTermCode: input.leaseTermCode,
          agreedRent: input.agreedRent,
          paymentMethodCode: input.paymentMethodCode,
          agreedDeposit: input.agreedDeposit,
          giftDays: input.giftDays,
          salesmanMemberId: input.salesmanMemberId,
          helperMemberId: input.helperMemberId ?? null,
          remark: input.remark?.trim() || null,
          createdByMemberId: tenant.memberId,
        },
      });

      if (room.leaseState === 'VACANT' && !room.isFrozen) {
        await tx.room.update({
          where: { id: room.id },
          data: { leaseState: 'RESERVED', version: { increment: 1 } },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'RoomDepositRecord',
        entityId: record.id,
        actionCode: 'ROOM_DEPOSIT_RECORDED',
        actorMemberId: tenant.memberId,
        deltaAmount: input.depositAmount,
        afterState: { billId: bill.id, paymentMode: input.paymentMode },
      });
      await appendOutboxEvent(tx, tenant.companyId, 'RoomDepositRecord', record.id, 'room.deposit_recorded', {
        billId: bill.id,
        billCode,
        depositAmount: input.depositAmount,
        paymentMode: input.paymentMode,
        onlinePaymentIntegrated: false,
      });

      return {
        id: record.id,
        billId: bill.id,
        billCode,
        depositAmount: input.depositAmount,
        depositAt: depositAt.toISOString(),
        validUntil: input.validUntil,
        paymentMode: input.paymentMode,
        onlinePaymentIntegrated: false,
      };
    });
  }

  async createRoomQuickAccounting(
    tenant: TenantContext,
    roomId: string,
    input: {
      businessType: 'WHOLE' | 'JOINT' | 'CENTRALIZED' | 'OTHER';
      counterpartyType: 'TENANT' | 'LANDLORD' | 'STAFF' | 'STORE' | 'OTHER';
      propertyAddress?: string;
      counterpartyName: string;
      storeId: string;
      phone?: string;
      billPeriod?: string;
      settled: boolean;
      tradeDate: string;
      entryDate?: string;
      paymentMethodCode?: string;
      imageUrls?: string[];
      remark?: string | null;
      rows: Array<{
        direction: 'RECEIVABLE' | 'PAYABLE';
        feeSubjectId: string;
        reason?: string;
        receivableAmount: string;
        realAmount: string;
      }>;
      generateFlow: boolean;
    },
  ) {
    // 建账单、结算 / 标记实收、发件箱事件放在同一个事务里：
    // 任一环节失败都整体回滚，不会留下未结算账单或半套流水。
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const room = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        select: {
          id: true,
          housingId: true,
          storeId: true,
          houseCode: true,
          roomNumber: true,
          housing: { select: { doorNumber: true, community: { select: { communityName: true } } } },
        },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, room.id);

      if (input.settled && input.generateFlow && !input.paymentMethodCode) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '保存（生成流水）必须选择交易方式',
        );
      }

      const address =
        input.propertyAddress?.trim() ||
        `${room.housing.community.communityName} ${room.housing.doorNumber} ${room.roomNumber}`;
      const directions = (['RECEIVABLE', 'PAYABLE'] as const).filter((direction) =>
        input.rows.some((row) => row.direction === direction),
      );

      let totalReceivable = toDecimal(0);
      let totalReal = toDecimal(0);
      const billIds: string[] = [];
      const billCodes: string[] = [];
      const flowIds: string[] = [];

      for (const direction of directions) {
        const rows = input.rows.filter((row) => row.direction === direction);
        let groupReceivable = toDecimal(0);
        let groupReal = toDecimal(0);
        for (const row of rows) {
          const receivable = toDecimal(row.receivableAmount);
          const real = toDecimal(row.realAmount);
          if (receivable.lte(0)) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '明细应收付金额必须大于 0',
            );
          }
          if (real.isNegative() || real.gt(receivable)) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '明细实收付金额不能为负且不能大于应收付金额',
            );
          }
          groupReceivable = groupReceivable.plus(receivable);
          groupReal = groupReal.plus(real);
        }
        totalReceivable = totalReceivable.plus(groupReceivable);
        const settledReal = input.settled ? groupReal : toDecimal(0);
        totalReal = totalReal.plus(settledReal);

        const bill = await this.financeService.createBillInTx(tx, tenant, {
          storeId: input.storeId || room.storeId,
          housingId: room.housingId,
          roomId: room.id,
          tradeDirection: direction,
          sourceType: 'MANUAL_ENTRY',
          counterpartyType: input.counterpartyType,
          counterpartyName: input.counterpartyName.trim(),
          propertyAddressSnapshot: address,
          billPeriodStart: null,
          billPeriodEnd: null,
          billTerm: input.billPeriod?.slice(0, 32) || input.remark?.slice(0, 32) || null,
          tradeDate: input.tradeDate,
          items: rows.map((row) => ({
            feeSubjectId: row.feeSubjectId,
            itemTradeDate: input.tradeDate,
            amount: row.receivableAmount,
            couponMoney: '0.00',
            earnestMoney: '0.00',
            discountMoney: '0.00',
            rentFreeMoney: '0.00',
            lateMoney: '0.00',
            costBearingParty: 'TENANT',
            remark: row.reason?.slice(0, 255) || input.remark?.slice(0, 255) || undefined,
          })),
        });

        billIds.push(bill.id);
        billCodes.push(bill.billCode);

        const settleAmount = settledReal.gt(toDecimal(bill.debtAmount))
          ? toDecimal(bill.debtAmount)
          : settledReal;
        if (settleAmount.gt(0)) {
          if (input.generateFlow) {
            const flow = await this.financeService.settleBillInTx(
              tx,
              tenant,
              bill.id,
              `quick-accounting-${bill.id}-${randomUUID()}`,
              {
                paymentMethodCode: input.paymentMethodCode || 'cash',
                tradeAmount: toMoneyStr(settleAmount),
                transactionAt: new Date(`${input.entryDate || input.tradeDate}T00:00:00.000Z`).toISOString(),
                evidencePictureUrls: input.imageUrls ?? [],
                version: bill.version,
              },
            );
            flowIds.push(flow.id);
          } else {
            await this.financeService.markBillReceivedWithoutFlowInTx(
              tx,
              tenant,
              bill.id,
              toMoneyStr(settleAmount),
            );
          }
        }
      }

      const remaining = input.settled ? totalReceivable.minus(totalReal) : totalReceivable;
      await appendOutboxEvent(tx, tenant.companyId, 'Room', room.id, 'room.quick_accounting_created', {
        billIds,
        flowIds,
        totalReceivable: toMoneyStr(totalReceivable),
        totalReal: toMoneyStr(totalReal),
      });

      return {
        billIds,
        billCodes,
        flowIds,
        totalReceivable: toMoneyStr(totalReceivable),
        totalReal: toMoneyStr(totalReal),
        remaining: toMoneyStr(remaining.isNegative() ? 0 : remaining),
        generatedFlow: input.settled && input.generateFlow && flowIds.length > 0,
      };
    });
  }

  async refundDeposit(
    tenant: TenantContext,
    roomId: string,
    input: {
      earnestBillId: string;
      refundAmount: string;
      reason: string;
      refundAccountName?: string | null;
      refundBankName?: string | null;
      refundAccountNo?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await lockRoomForUpdate(tx, roomId);
      const room = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        include: { housing: { include: { community: true } } },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, room.id);
      if (room.leaseState !== 'RESERVED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅已定状态 (RESERVED) 的房间支持发起退定金',
        );
      }
      // 表单打开时的定金身份必须仍是事务内读到的当前定金应收；否则说明房间已重新预订，拒绝改绑。
      const currentEarnest = await resolveCurrentEarnestReceivableInTx(tx, room.id);
      if (!currentEarnest) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '当前房间没有可退的有效定金应收，无法发起退定金',
        );
      }
      if (currentEarnest.id !== input.earnestBillId) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '退款申请绑定的定金已不是房间当前定金（房间可能已重新预订），请重新打开退款表单',
        );
      }
      // 退款金额必须与这笔定金的真实可退额核对：已抵扣给首期租金的部分不可再退，
      // 不能只信提交金额；校验失败时不得写应付或作废原定金应收。
      const refundable = await assertEarnestRefundWithinRefundableInTx(
        tx,
        room.id,
        currentEarnest,
        input.refundAmount,
      );

      const addressSnapshot = `${room.housing.community.communityName} ${room.housing.doorNumber} ${room.roomNumber}`;
      const gateConfig = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
        },
      });
      const gatePayload = (gateConfig?.rulePayload || {}) as { earnestRefund?: boolean };

      if (gatePayload.earnestRefund === false) {
        const subj =
          (await tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'earnest' } })) ??
          (await tx.feeSubject.findFirst({ where: { groupCode: '121' } }));
        let refundBillId: string | null = null;
        if (subj) {
          const bill = await tx.financeBill.create({
            data: {
              companyId: tenant.companyId,
              billCode: `ZD-TD-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`,
              storeId: room.storeId,
              housingId: room.housingId,
              roomId: room.id,
              sourceType: 'DEPOSIT_EARNEST',
              tradeDirection: 'PAYABLE',
              counterpartyType: 'TENANT',
              counterpartyName: input.refundAccountName || '定金退还租客',
              propertyAddressSnapshot: addressSnapshot,
              houseCodeSnapshot: room.houseCode,
              billTerm: '退还定金结算单',
              tradeDate: new Date(),
              receivableAmount: input.refundAmount,
              realAmount: '0.00',
              debtAmount: input.refundAmount,
              billStatus: 'PENDING',
              salesmanMemberId: tenant.memberId,
            },
          });
          refundBillId = bill.id;
          await tx.financeBillItem.create({
            data: {
              companyId: tenant.companyId,
              billId: bill.id,
              billItemCode: `ZDMX-TD-${randomUUID().slice(0, 6).toUpperCase()}`,
              feeSubjectId: subj.id,
              level1Code: subj.groupCode,
              level2Code: subj.subjectCode,
              tradeDirection: 'PAYABLE',
              itemTradeDate: new Date(),
              amount: input.refundAmount,
              costBearingParty: 'COMPANY',
              remark: `定金退还：${input.reason}`,
            },
          });
        }
        // 已用额为 0 才整单作废并放房；仍有已抵扣部分时只扣本次退款额，保留未退余额和房间占用。
        await applyEarnestRefundAccountingInTx(tx, room.id, currentEarnest, refundable, input.refundAmount);
        await appendOutboxEvent(tx, tenant.companyId, 'Room', room.id, 'room.deposit_refunded', {
          refundBillId,
          refundAmount: input.refundAmount,
          earnestBillId: currentEarnest.id,
        });
        return {
          mode: 'DIRECT_REFUNDED' as const,
          refundBillId,
          approvalId: null,
          earnestBillId: currentEarnest.id,
        };
      }

      const approvalNo = `SP-TD-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const approval = await tx.approvalInstance.create({
        data: {
          companyId: tenant.companyId,
          approvalNo,
          bizScene: 'EARNEST_REFUND',
          bizEntityType: 'Room',
          bizEntityId: room.id,
          requiredAuthCode: 'approval:business:decide',
          storeId: room.storeId,
          applicantMemberId: tenant.memberId,
          auditStatus: 'PENDING',
          payloadSnapshot: {
            roomId: room.id,
            earnestBillId: currentEarnest.id,
            address: addressSnapshot,
            refundAmount: input.refundAmount,
            reason: input.reason,
            refundAccountName: input.refundAccountName ?? null,
            refundBankName: input.refundBankName ?? null,
            refundAccountMasked: input.refundAccountNo ? maskBankAccount(input.refundAccountNo) : null,
          },
        },
      });
      return {
        mode: 'PENDING_APPROVAL' as const,
        approvalId: approval.id,
        approvalNo: approval.approvalNo,
        earnestBillId: currentEarnest.id,
      };
    });
  }

  private async readRoomDeliveryAssets(tx: TenantTxClient, roomId: string): Promise<DeliveryAssetsSnapshot> {
    const rows = await tx.roomDeliveryAsset.findMany({
      where: { roomId },
      orderBy: [{ itemCode: 'asc' }, { id: 'asc' }],
    });
    const items = rows.map((asset) => ({
      id: asset.id,
      roomId: asset.roomId,
      itemCode: asset.itemCode,
      itemName: asset.itemName,
      quantity: asset.quantity,
      unitValue: asset.unitValue === null ? null : toMoneyStr(asset.unitValue),
      condition: asset.condition,
      isVerified: asset.isVerified,
      remark: asset.remark,
    }));
    // 行 ID 识别整单替换，内容和更新时间也能识别原行上的核验变化。
    const version = sha256Hex(JSON.stringify([roomId, items, rows.map((asset) => asset.updatedAt)]));
    return { version, items };
  }

  private async replaceRoomDeliveryAssetsInTx(
    tx: TenantTxClient,
    companyId: string,
    roomId: string,
    { expectedVersion, items }: UpsertDeliveryAssetsRequest,
    forceVerified?: boolean,
  ): Promise<void> {
    const current = await this.readRoomDeliveryAssets(tx, roomId);
    if (current.version !== expectedVersion) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.VERSION_CONFLICT,
        '交割清单已更新，请重新打开并核对后再保存',
      );
    }
    await tx.roomDeliveryAsset.deleteMany({ where: { roomId } });
    if (items.length > 0) {
      await tx.roomDeliveryAsset.createMany({
        data: items.map((it) => ({
          companyId,
          roomId,
          itemCode: it.itemCode,
          itemName: it.itemName,
          quantity: it.quantity,
          unitValue: it.unitValue ?? null,
          condition: it.condition,
          isVerified: forceVerified !== undefined ? forceVerified : it.isVerified,
          remark: it.remark ?? null,
        })),
      });
    }
  }

  async submitDeliveryApproval(
    tenant: TenantContext,
    roomId: string,
    draft?: UpsertDeliveryAssetsRequest,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await lockRoomDeliveryAssets(tx, tenant.companyId, roomId);
      const room = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        include: { housing: { include: { community: true } } },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      if (draft) {
        if (draft.items.length === 0) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '请先录入至少一条房间交割清单物品再提交审批',
          );
        }
        await this.replaceRoomDeliveryAssetsInTx(tx, tenant.companyId, roomId, draft, false);
      }
      const [snapshot] = await tx.$queryRaw<Array<{ assetIds: string[]; totalValue: string }>>`
        SELECT COALESCE(array_agg(id), '{}'::uuid[]) AS "assetIds",
               COALESCE(SUM(unit_value * quantity), 0)::text AS "totalValue"
        FROM room_delivery_assets
        WHERE room_id = ${roomId}::uuid AND company_id = ${tenant.companyId}::uuid
      `;
      if (!snapshot || snapshot.assetIds.length === 0) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '请先录入至少一条房间交割清单物品再提交审批',
        );
      }

      if (!draft) {
        await tx.roomDeliveryAsset.updateMany({ where: { roomId }, data: { isVerified: false } });
      }
      const { assetIds } = snapshot;
      const totalVal = toMoneyStr(snapshot.totalValue);

      const addressSnapshot = `${room.housing.community.communityName} ${room.housing.doorNumber} ${room.roomNumber}`;
      const approvalNo = `SP-JG-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const approval = await tx.approvalInstance.create({
        data: {
          companyId: tenant.companyId,
          approvalNo,
          bizScene: 'DELIVERY_ORDER',
          bizEntityType: 'Room',
          bizEntityId: roomId,
          requiredAuthCode: 'approval:business:decide',
          storeId: room.storeId,
          applicantMemberId: tenant.memberId,
          auditStatus: 'PENDING',
          payloadSnapshot: {
            address: addressSnapshot,
            assetCount: `${assetIds.length} 项物品（估值 ¥${totalVal}）`,
            assetIds,
            totalValue: totalVal,
          },
        },
      });

      return { approvalId: approval.id, approvalNo: approval.approvalNo, assetCount: assetIds.length };
    });
  }

  async grantCoupon(
    tenant: TenantContext,
    roomId: string,
    input: {
      contractId?: string | null;
      billId?: string | null;
      couponName: string;
      couponType: 'FIRST_MONTH' | 'CASH';
      amount: string;
      reason?: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const room = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        include: { housing: { include: { community: true } } },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, room.id);

      if (input.billId) {
        const bill = await tx.financeBill.findFirst({ where: { id: input.billId, deletedAt: null } });
        if (!bill) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target bill not found');
        }
        if (bill.roomId !== roomId) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '目标账单不属于当前房间',
          );
        }
        if (bill.billStatus === 'SETTLED' || bill.billStatus === 'CANCELLED') {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, 'Target bill is unavailable for coupon');
        }
      }

      const addressSnapshot = `${room.housing.community.communityName} ${room.housing.doorNumber} ${room.roomNumber}`;
      const approvalNo = `SP-Q-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const approval = await tx.approvalInstance.create({
        data: {
          companyId: tenant.companyId,
          approvalNo,
          bizScene: 'COUPON_GRANT',
          bizEntityType: input.billId ? 'FinanceBill' : 'Room',
          bizEntityId: input.billId ?? roomId,
          requiredAuthCode: 'approval:business:decide',
          storeId: room.storeId,
          applicantMemberId: tenant.memberId,
          auditStatus: 'PENDING',
          payloadSnapshot: {
            address: addressSnapshot,
            couponName: input.couponName,
            couponType: input.couponType,
            amount: input.amount,
            reason: input.reason ?? '门店营销代金券抵扣',
            roomId,
            contractId: input.contractId ?? room.activeContractId,
            billId: input.billId ?? null,
          },
        },
      });

      return { approvalId: approval.id, approvalNo: approval.approvalNo, bizScene: 'COUPON_GRANT' };
    });
  }

  async getDeliveryAssets(tenant: TenantContext, roomId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await this.assertRoomInScope(tx, tenant, roomId);
      return this.readRoomDeliveryAssets(tx, roomId);
    });
  }

  async upsertDeliveryAssets(
    tenant: TenantContext,
    roomId: string,
    draft: UpsertDeliveryAssetsRequest,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await lockRoomDeliveryAssets(tx, tenant.companyId, roomId);
      const room = await tx.room.findFirst({ where: { id: roomId, deletedAt: null } });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      await this.replaceRoomDeliveryAssetsInTx(tx, tenant.companyId, roomId, draft);
      return this.readRoomDeliveryAssets(tx, roomId);
    });
  }

  async softDeleteHousing(tenant: TenantContext, housingId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const housing = await tx.housing.findFirst({
        where: { id: housingId, deletedAt: null },
        include: { rooms: { where: { deletedAt: null } } },
      });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Housing not found');
      }
      await assertHousingOperationalInScope(tx as unknown as Prisma.TransactionClient, tenant, housing.id);
      const busyRoom = housing.rooms.find((r) => r.leaseState === 'LEASED' || r.leaseState === 'RESERVED');
      if (busyRoom) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `房间 ${busyRoom.roomNumber} 仍处于在租或已定状态，无法移入回收站`,
        );
      }

      const now = new Date();
      await tx.room.updateMany({ where: { housingId, deletedAt: null }, data: { deletedAt: now, version: { increment: 1 } } });
      await tx.housing.update({ where: { id: housingId }, data: { deletedAt: now, version: { increment: 1 } } });

      const roomCnt = housing.rooms.length;
      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
      });
      if (ledger && roomCnt > 0) {
        const nextUsed = Math.max(0, ledger.usedAmount - roomCnt);
        const updatedLedger = await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: nextUsed, version: { increment: 1 } },
        });
        await tx.tenantQuotaTransaction.create({
          data: {
            companyId: tenant.companyId,
            ledgerId: ledger.id,
            quotaType: 'ROOM_COUNT',
            delta: roomCnt,
            balanceAfter: updatedLedger.totalPurchased - updatedLedger.usedAmount - updatedLedger.reservedAmount,
            bizRefType: 'Housing',
            bizRefId: housingId,
            operatorMemberId: tenant.memberId,
            remark: `房源移入回收站释放 ${roomCnt} 间配额`,
          },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Housing',
        entityId: housingId,
        actionCode: 'HOUSING_SOFT_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
      });

      return { id: housingId, deletedRoomCount: roomCnt, deletedAt: now.toISOString() };
    });
  }

  async listRecycleBinHousings(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where = { AND: [workStoreWhere(tenant), this.buildRecycleBinHousingWhere(tenant)] };
      const [deleted, coreCtx] = await Promise.all([
        tx.housing.findMany({
          where,
          include: {
            community: { select: { communityName: true, areaName: true } },
            store: { select: { storeName: true } },
            rooms: { select: { id: true, roomNumber: true, pricingAmount: true } },
          },
          orderBy: { deletedAt: 'desc' },
        }),
        loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId),
      ]);
      const perms = evaluateFieldPermissions(tenant);
      return deleted.map((h) => {
        const selfMatch = {
          isCreator: h.creatorMemberId === tenant.memberId,
          isSalesman: h.salesmanMemberId === tenant.memberId,
          isButler: h.butlerMemberId === tenant.memberId,
        };
        const canSeeFloor =
          perms.viewHouseJoePrice &&
          canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'purchasePrice', selfMatch);
        return {
          id: h.id,
          houseCode: h.houseCode,
          businessType: h.businessType,
          storeName: h.store.storeName,
          areaName: h.community.areaName,
          communityName: h.community.communityName,
          doorNumber: h.doorNumber,
          roomCount: h.rooms.length,
          ownerFloorPrice: canSeeFloor && h.ownerFloorPrice ? toMoneyStr(h.ownerFloorPrice) : null,
          deletedAt: h.deletedAt?.toISOString() ?? null,
        };
      });
    });
  }

  async restoreHousingFromRecycleBin(tenant: TenantContext, housingId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildRecycleBinHousingWhere(tenant);
      const housing = await tx.housing.findFirst({
        where: { AND: [scopeWhere, { id: housingId }] },
        include: { rooms: true },
      });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Deleted housing not found');
      }

      const roomCnt = housing.rooms.length;
      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
      });
      if (ledger && ledger.usedAmount + ledger.reservedAmount + roomCnt > ledger.totalPurchased) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.QUOTA_EXCEEDED, 'ROOM_COUNT quota exceeded on restore');
      }

      await tx.housing.update({ where: { id: housingId }, data: { deletedAt: null, version: { increment: 1 } } });
      await tx.room.updateMany({ where: { housingId }, data: { deletedAt: null, version: { increment: 1 } } });

      if (ledger && roomCnt > 0) {
        const updatedLedger = await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: { increment: roomCnt }, version: { increment: 1 } },
        });
        await tx.tenantQuotaTransaction.create({
          data: {
            companyId: tenant.companyId,
            ledgerId: ledger.id,
            quotaType: 'ROOM_COUNT',
            delta: -roomCnt,
            balanceAfter: updatedLedger.totalPurchased - updatedLedger.usedAmount - updatedLedger.reservedAmount,
            bizRefType: 'Housing',
            bizRefId: housingId,
            operatorMemberId: tenant.memberId,
            remark: `回收站恢复房源占用 ${roomCnt} 间配额`,
          },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Housing',
        entityId: housingId,
        actionCode: 'HOUSING_RESTORED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
      });

      return { id: housingId, restoredRoomCount: roomCnt };
    });
  }

  async softDeleteRoom(tenant: TenantContext, roomId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const room = await tx.room.findFirst({ where: { id: roomId, deletedAt: null } });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      if (room.leaseState === 'LEASED' || room.leaseState === 'RESERVED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `房间 ${room.roomNumber} 仍处于在租或已定状态，无法删除`,
        );
      }
      const activeContractCount = await tx.contractTreaty.count({
        where: { roomId, deletedAt: null, contractStatus: { in: ['ACTIVE', 'CHECKING_OUT'] } },
      });
      if (activeContractCount > 0) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `房间 ${room.roomNumber} 仍存在关联履约中合同，无法删除`,
        );
      }

      const now = new Date();
      await tx.room.update({
        where: { id: roomId },
        data: { deletedAt: now, version: { increment: 1 } },
      });

      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
      });
      if (ledger) {
        const nextUsed = Math.max(0, ledger.usedAmount - 1);
        const updatedLedger = await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: nextUsed, version: { increment: 1 } },
        });
        await tx.tenantQuotaTransaction.create({
          data: {
            companyId: tenant.companyId,
            ledgerId: ledger.id,
            quotaType: 'ROOM_COUNT',
            delta: 1,
            balanceAfter: updatedLedger.totalPurchased - updatedLedger.usedAmount - updatedLedger.reservedAmount,
            bizRefType: 'Room',
            bizRefId: roomId,
            operatorMemberId: tenant.memberId,
            remark: `房间 ${room.roomNumber} 移入回收站释放 1 间配额`,
          },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Room',
        entityId: roomId,
        actionCode: 'ROOM_SOFT_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
      });

      return { id: roomId, roomNumber: room.roomNumber, deletedAt: now.toISOString() };
    });
  }

  async listRecycleBinRooms(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where = { AND: [workStoreWhere(tenant), this.buildRecycleBinRoomWhere(tenant)] };
      const deleted = await tx.room.findMany({
        where,
        include: {
          store: { select: { storeName: true } },
          housing: {
            select: {
              doorNumber: true,
              deletedAt: true,
              community: { select: { communityName: true } },
            },
          },
        },
        orderBy: { deletedAt: 'desc' },
      });
      return deleted.map((r) => ({
        id: r.id,
        housingId: r.housingId,
        houseCode: r.houseCode,
        roomNumber: r.roomNumber,
        businessType: r.businessType,
        storeName: r.store.storeName,
        communityName: r.housing.community.communityName,
        doorNumber: r.housing.doorNumber,
        pricingAmount: toMoneyStr(r.pricingAmount),
        housingDeleted: Boolean(r.housing.deletedAt),
        deletedAt: r.deletedAt?.toISOString() ?? null,
      }));
    });
  }

  async restoreRoomFromRecycleBin(tenant: TenantContext, roomId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildRecycleBinRoomWhere(tenant);
      const room = await tx.room.findFirst({
        where: { AND: [scopeWhere, { id: roomId }] },
        include: { housing: { select: { deletedAt: true } } },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Deleted room not found');
      }
      if (room.housing.deletedAt) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '所属整套房源也在回收站中，请先恢复整套房源',
        );
      }

      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
      });
      if (ledger && ledger.usedAmount + ledger.reservedAmount + 1 > ledger.totalPurchased) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.QUOTA_EXCEEDED, 'ROOM_COUNT quota exceeded on restore');
      }

      await tx.room.update({ where: { id: roomId }, data: { deletedAt: null, version: { increment: 1 } } });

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
            bizRefType: 'Room',
            bizRefId: roomId,
            operatorMemberId: tenant.memberId,
            remark: `回收站恢复房间 ${room.roomNumber} 占用 1 间配额`,
          },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Room',
        entityId: roomId,
        actionCode: 'ROOM_RESTORED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
      });

      return { id: roomId, roomNumber: room.roomNumber };
    });
  }

  private async ensureNoLinkedRecordsInTx(
    tx: Prisma.TransactionClient,
    params: { housingId?: string; roomIds: string[]; label: string },
  ): Promise<void> {
    const roomFilter = params.roomIds.length > 0 ? { roomId: { in: params.roomIds } } : null;
    const housingOrRoomWhere = (housingId?: string) =>
      housingId
        ? { OR: [{ housingId }, ...(roomFilter ? [roomFilter] : [])] }
        : roomFilter ?? { roomId: '__none__' };

    const [contracts, bills, workOrders, devices, viewings, complains, checkoutReqs] = await Promise.all([
      tx.contractTreaty.count({ where: housingOrRoomWhere(params.housingId) }),
      tx.financeBill.count({ where: housingOrRoomWhere(params.housingId) }),
      roomFilter ? tx.repairWorkOrder.count({ where: roomFilter }) : Promise.resolve(0),
      tx.smartDevice.count({ where: housingOrRoomWhere(params.housingId) }),
      roomFilter ? tx.viewingAppointment.count({ where: roomFilter }) : Promise.resolve(0),
      roomFilter ? tx.weChatComplain.count({ where: roomFilter }) : Promise.resolve(0),
      roomFilter ? tx.checkoutSubleaseRequest.count({ where: roomFilter }) : Promise.resolve(0),
    ]);

    if (contracts + bills + workOrders + devices + viewings + complains + checkoutReqs > 0) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `${params.label}存在历史合同、账单、工单、智能设备或服务关联记录，为保障账务审计完整性不允许彻底删除`,
      );
    }
  }

  async purgeRoomFromRecycleBin(tenant: TenantContext, roomId: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildRecycleBinRoomWhere(tenant);
      const room = await tx.room.findFirst({ where: { AND: [scopeWhere, { id: roomId }] } });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Deleted room not found');
      }
      await this.ensureNoLinkedRecordsInTx(tx, { roomIds: [roomId], label: '该房间' });

      await tx.butlerAssignmentRecord.deleteMany({ where: { roomId } });
      await tx.roomDeliveryAsset.deleteMany({ where: { roomId } });
      await tx.roomMediaAsset.deleteMany({ where: { roomId } });
      await tx.roomFollowUpRecord.deleteMany({ where: { roomId } });
      await tx.roomMemoReminder.deleteMany({ where: { roomId } });
      await tx.room.delete({ where: { id: roomId } });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Room',
        entityId: roomId,
        actionCode: 'ROOM_PURGED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
      });
    });
  }

  async purgeHousingFromRecycleBin(tenant: TenantContext, housingId: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildRecycleBinHousingWhere(tenant);
      const housing = await tx.housing.findFirst({
        where: { AND: [scopeWhere, { id: housingId }] },
        include: { rooms: { select: { id: true } } },
      });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Deleted housing not found');
      }
      const roomIds = housing.rooms.map((r) => r.id);
      await this.ensureNoLinkedRecordsInTx(tx, { housingId, roomIds, label: '该房源及其下属房间' });

      await tx.butlerAssignmentRecord.deleteMany({
        where: {
          OR: [{ housingId }, ...(roomIds.length > 0 ? [{ roomId: { in: roomIds } }] : [])],
        },
      });
      await tx.roomMediaAsset.deleteMany({ where: { housingId } });
      if (roomIds.length > 0) {
        await tx.roomDeliveryAsset.deleteMany({ where: { roomId: { in: roomIds } } });
        await tx.roomFollowUpRecord.deleteMany({ where: { roomId: { in: roomIds } } });
        await tx.roomMemoReminder.deleteMany({ where: { roomId: { in: roomIds } } });
        await tx.room.deleteMany({ where: { housingId } });
      }
      await tx.housing.delete({ where: { id: housingId } });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Housing',
        entityId: housingId,
        actionCode: 'HOUSING_PURGED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
      });
    });
  }

  // ============================================================================
  // Room 360 Panoramic Detail Profile, Follow-Ups & Memo Reminders
  // ============================================================================

  async getRoomProfile(tenant: TenantContext, roomId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
      const room = await tx.room.findFirst({
        where: { AND: [workStoreWhere(tenant), scopeWhere, { id: roomId }] },
        include: {
          housing: {
            include: {
              community: true,
              salesman: { select: { id: true, displayName: true } },
              helper: { select: { id: true, displayName: true } },
              butler: { select: { id: true, displayName: true } },
            },
          },
          store: { select: { id: true, storeName: true } },
          salesman: { select: { id: true, displayName: true } },
          helper: { select: { id: true, displayName: true } },
          butler: { select: { id: true, displayName: true } },
          roomButler: { select: { id: true, displayName: true } },
        },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found or outside data scope');
      }

      const scopedRoomWhere: Prisma.RoomWhereInput = {
        AND: [workStoreWhere(tenant), scopeWhere, { id: room.id }],
      };
      const isCentralized = room.businessType === 'CENTRALIZED';
      const [
        mediaRows,
        devices,
        bills,
        flows,
        contracts,
        checkoutReqs,
        followUps,
        memos,
        workOrders,
        couponApprovals,
        auditLogs,
        viewings,
        meterRecords,
        deliveryAssets,
        patrolTasks,
        goodsWorkOrders,
        decorateReports,
        propertyAssets,
        coreCtx,
      ] = await Promise.all([
        tx.roomMediaAsset.findMany({
          where: { room: scopedRoomWhere },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        }),
        tx.smartDevice.findMany({
          where: { room: scopedRoomWhere },
          include: { brand: { select: { brandName: true } } },
          orderBy: { deviceType: 'asc' },
        }),
        tx.financeBill.findMany({
          where: {
            AND: [buildFinanceBillScopeWhere(tenant), { roomId: room.id, deletedAt: null }],
          },
          include: {
            items: {
              select: {
                id: true,
                billItemCode: true,
                level2Code: true,
                tradeDirection: true,
                amount: true,
                realAmount: true,
                couponMoney: true,
                earnestMoney: true,
                discountMoney: true,
                rentFreeMoney: true,
                arrearsCarryMoney: true,
                remark: true,
                feeSubject: { select: { subjectName: true } },
              },
            },
          },
          orderBy: [{ tradeDate: 'desc' }, { createdAt: 'desc' }],
          take: 100,
        }),
        tx.financeFlowRecord.findMany({
          where: {
            AND: [
              buildFinanceFlowScopeWhere(tenant),
              { allocations: { some: { bill: { roomId: room.id, deletedAt: null } } } },
            ],
          },
          include: {
            allocations: {
              include: {
                bill: {
                  select: {
                    billCode: true,
                    ...financeBillNameSelect,
                    sourceType: true,
                    billTerm: true,
                    tradeDirection: true,
                    salesmanMemberId: true,
                    butlerMemberId: true,
                    items: {
                      select: {
                        level2Code: true,
                        remark: true,
                        feeSubject: { select: { subjectName: true } },
                      },
                    },
                  },
                },
              },
            },
          },
          orderBy: { transactionAt: 'desc' },
          take: 80,
        }),
        tx.contractTreaty.findMany({
          where: {
            AND: [
              buildContractOperationalScopeWhere(tenant),
              {
                deletedAt: null,
                OR: [{ roomId: room.id }, { housingId: room.housingId, rentType: 'LANDLORD_PAYABLE' }],
              },
            ],
          },
          include: {
            salesman: { select: { displayName: true } },
            helper: { select: { displayName: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 80,
        }),
        tx.checkoutSubleaseRequest.findMany({
          where: { room: scopedRoomWhere },
          include: {
            contract: {
              select: {
                contractNo: true,
                counterpartyNameSnapshot: true,
                rentType: true,
                businessType: true,
                creatorMemberId: true,
                salesmanMemberId: true,
                housekeeperMemberId: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        tx.roomFollowUpRecord.findMany({
          where: { room: scopedRoomWhere },
          orderBy: { createdAt: 'desc' },
          take: 80,
        }),
        tx.roomMemoReminder.findMany({
          where: { room: scopedRoomWhere },
          orderBy: [{ isCompleted: 'asc' }, { remindAt: 'asc' }],
          take: 80,
        }),
        tx.repairWorkOrder.findMany({
          where: { room: scopedRoomWhere, deletedAt: null },
          include: { assignee: { select: { displayName: true } } },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        tx.approvalInstance.findMany({
          where: {
            bizScene: 'COUPON_GRANT',
            storeId: room.storeId,
            OR: [
              { bizEntityType: 'Room', bizEntityId: room.id },
              { payloadSnapshot: { path: ['roomId'], equals: room.id } },
            ],
          },
          orderBy: { updatedAt: 'desc' },
          take: 50,
        }),
        tx.financialAuditLog.findMany({
          where: { entityType: 'Room', entityId: room.id },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        tx.viewingAppointment.findMany({
          where: { room: scopedRoomWhere },
          orderBy: { lookingTime: 'desc' },
          take: 50,
        }),
        tx.iotMeterRecord.findMany({
          where: { room: scopedRoomWhere },
          include: { device: { select: { deviceSerialNo: true, deviceName: true, deviceType: true } } },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        tx.roomDeliveryAsset.findMany({
          where: { room: scopedRoomWhere },
          orderBy: { itemCode: 'asc' },
        }),
        tx.patrolTask.findMany({
          where: {
            OR: [{ roomId: room.id, storeId: room.storeId }, { housingId: room.housingId, storeId: room.storeId }],
          },
          orderBy: { scheduledDate: 'desc' },
          take: 50,
        }),
        isCentralized
          ? tx.goodsWorkOrder.findMany({
              where: {
                OR: [{ room: scopedRoomWhere }, { targetRoom: scopedRoomWhere }],
                storeId: room.storeId,
                deletedAt: null,
              },
              orderBy: { createdAt: 'desc' },
              take: 50,
            })
          : Promise.resolve([]),
        isCentralized
          ? tx.decorateReport.findMany({
              where: {
                OR: [{ room: scopedRoomWhere }, { housingId: room.housingId, storeId: room.storeId }],
                deletedAt: null,
              },
              orderBy: { createdAt: 'desc' },
              take: 50,
            })
          : Promise.resolve([]),
        isCentralized
          ? tx.propertyAsset.findMany({
              where: { room: scopedRoomWhere, deletedAt: null },
              orderBy: { createdAt: 'desc' },
              take: 50,
            })
          : Promise.resolve([]),
        loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId),
      ]);

      const tenantContractsAll = contracts.filter((c) => c.roomId === room.id || c.rentType === 'TENANT_RECEIVABLE');
      const landlordContracts = contracts.filter((c) => c.rentType === 'LANDLORD_PAYABLE');
      const activeOrLatestLandlord =
        landlordContracts.find((c) => c.contractStatus === 'ACTIVE') ?? landlordContracts[0] ?? null;
      const activeTenantContract = tenantContractsAll.find((c) => c.contractStatus === 'ACTIVE') ?? tenantContractsAll[0] ?? null;
      const rawActiveHelperName = activeTenantContract?.helper?.displayName ?? room.helper?.displayName ?? null;

      const vacantSinceMap = await loadRoomVacantSinceMap(tx, [room]);
      const projectedRoom = projectRoomWithFieldMasking(
        {
          ...room,
          vacantDays: deriveRoomVacantDays(room, vacantSinceMap),
          activeTenantName: activeTenantContract?.counterpartyNameSnapshot ?? null,
          activeTenantPhoneMasked: activeTenantContract?.counterpartyPhoneMasked ?? null,
          activeSalesmanName: activeTenantContract?.salesman?.displayName ?? room.salesman?.displayName ?? null,
          activeHelperName: rawActiveHelperName,
        },
        tenant,
      );
      const fp = projectedRoom._fieldPermissions;
      const billNameActor = { isSuperManager: tenant.isSuperManager, fieldFlags: fp, ...coreCtx };
      const selfMatch = {
        isCreator: room.creatorMemberId === tenant.memberId,
        isSalesman: room.salesmanMemberId === tenant.memberId,
        isButler: room.butlerMemberId === tenant.memberId,
      };
      const billSelfButlerMatch = (b: {
        tradeDirection: string;
        sourceType?: string;
        salesmanMemberId?: string | null;
        butlerMemberId?: string | null;
      }) => {
        const isPayable = b.tradeDirection === 'PAYABLE' && b.sourceType !== 'DEPOSIT_EARNEST';
        return isPayable
          ? {
              isCreator: room.housing.creatorMemberId === tenant.memberId,
              isSalesman: b.salesmanMemberId === tenant.memberId || room.housing.salesmanMemberId === tenant.memberId,
              isButler: b.butlerMemberId === tenant.memberId || room.housing.butlerMemberId === tenant.memberId,
            }
          : {
              isCreator: room.creatorMemberId === tenant.memberId,
              isSalesman: b.salesmanMemberId === tenant.memberId || room.salesmanMemberId === tenant.memberId,
              isButler: b.butlerMemberId === tenant.memberId || room.butlerMemberId === tenant.memberId,
            };
      };
      const canSeeDepositEarnestBillAmount = (b: {
        tradeDirection: string;
        sourceType?: string;
        salesmanMemberId?: string | null;
        butlerMemberId?: string | null;
      }) =>
        fp.viewTenantsDepositMoney &&
        canAccessCoreField(
          tenant,
          coreCtx,
          room.businessType,
          'TENANT',
          'tenantDeposit',
          billSelfButlerMatch(b),
        );
      const canCoreFloor = canAccessCoreField(tenant, coreCtx, room.businessType, 'LANDLORD', 'purchasePrice', selfMatch);
      const canCoreTenantName = canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantName', selfMatch);
      const canCoreTenantPhone = canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantPhone', selfMatch);
      const canCoreHelperName = canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'assistantName', selfMatch);
      const canSeeHelperName = fp.viewTenantsHelperName && canCoreHelperName;
      const maskedActiveHelperName = rawActiveHelperName
        ? canSeeHelperName
          ? rawActiveHelperName
          : maskPersonName(rawActiveHelperName)
        : null;
      const maskedRoomHelperName = room.helper?.displayName
        ? canSeeHelperName
          ? room.helper.displayName
          : maskPersonName(room.helper.displayName)
        : null;
      const housingSelfMatch = {
        isCreator: room.housing.creatorMemberId === tenant.memberId,
        isSalesman: room.housing.salesmanMemberId === tenant.memberId,
        isButler: room.housing.butlerMemberId === tenant.memberId,
      };
      const canSeeHousingHelperName =
        fp.viewTenantsHelperName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'assistantName', housingSelfMatch);
      const maskedHousingHelperName = room.housing.helper?.displayName
        ? canSeeHousingHelperName
          ? room.housing.helper.displayName
          : maskPersonName(room.housing.helper.displayName)
        : null;
      const formattedMedia = mediaRows.map((m) =>
        this.roomMediaService.formatMediaRow(m, { signAccess: true, memberId: tenant.memberId }),
      );

      type ContractAuthShape = {
        rentType: string;
        businessType: BizType;
        creatorMemberId: string | null;
        salesmanMemberId: string | null;
        housekeeperMemberId: string | null;
      };
      const contractSelfMatch = (c: ContractAuthShape) =>
        c.rentType === 'LANDLORD_PAYABLE'
          ? {
              isCreator: c.creatorMemberId === tenant.memberId || room.housing.creatorMemberId === tenant.memberId,
              isSalesman: c.salesmanMemberId === tenant.memberId || room.housing.salesmanMemberId === tenant.memberId,
              isButler: c.housekeeperMemberId === tenant.memberId || room.housing.butlerMemberId === tenant.memberId,
            }
          : {
              isCreator: c.creatorMemberId === tenant.memberId || room.creatorMemberId === tenant.memberId,
              isSalesman: c.salesmanMemberId === tenant.memberId || room.salesmanMemberId === tenant.memberId,
              isButler:
                c.housekeeperMemberId === tenant.memberId || room.butlerMemberId === tenant.memberId,
            };
      const canSeeContractPartyName = (c: ContractAuthShape) => {
        const isLandlord = c.rentType === 'LANDLORD_PAYABLE';
        return (
          (isLandlord ? fp.viewHouseName : fp.viewTenantsName) &&
          canAccessCoreField(
            tenant,
            coreCtx,
            c.businessType,
            isLandlord ? 'LANDLORD' : 'TENANT',
            isLandlord ? 'landlordName' : 'tenantName',
            contractSelfMatch(c),
          )
        );
      };
      const canSeeContractPartyPhone = (c: ContractAuthShape) => {
        const isLandlord = c.rentType === 'LANDLORD_PAYABLE';
        return (
          (isLandlord ? fp.viewHousePhone : fp.viewTenantsPhone) &&
          canAccessCoreField(
            tenant,
            coreCtx,
            c.businessType,
            isLandlord ? 'LANDLORD' : 'TENANT',
            isLandlord ? 'landlordPhone' : 'tenantPhone',
            contractSelfMatch(c),
          )
        );
      };
      const canSeeContractPartyPrice = (c: ContractAuthShape) => {
        const isLandlord = c.rentType === 'LANDLORD_PAYABLE';
        return (
          (isLandlord ? fp.viewHouseJoePrice : fp.viewLeasePrice) &&
          canAccessCoreField(
            tenant,
            coreCtx,
            c.businessType,
            isLandlord ? 'LANDLORD' : 'TENANT',
            isLandlord ? 'purchasePrice' : 'leasePrice',
            contractSelfMatch(c),
          )
        );
      };
      const canSeeContractPartyDeposit = (c: ContractAuthShape) => {
        const isLandlord = c.rentType === 'LANDLORD_PAYABLE';
        return (
          (isLandlord ? fp.viewHouseDepositMoney : fp.viewTenantsDepositMoney) &&
          canAccessCoreField(
            tenant,
            coreCtx,
            c.businessType,
            isLandlord ? 'LANDLORD' : 'TENANT',
            isLandlord ? 'houseDeposit' : 'tenantDeposit',
            contractSelfMatch(c),
          )
        );
      };
      const canSeeContractNature = (c: ContractAuthShape) => {
        if (c.rentType === 'LANDLORD_PAYABLE') return true;
        return (
          fp.viewTenantsContractNature &&
          canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'contractNature', contractSelfMatch(c))
        );
      };
      const canSeeContractLeaseStart = (c: ContractAuthShape) => {
        if (c.rentType === 'LANDLORD_PAYABLE') return true;
        return (
          fp.viewLeaseStarttime &&
          canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'startDate', contractSelfMatch(c))
        );
      };
      const canSeeContractLeaseEnd = (c: ContractAuthShape) => {
        if (c.rentType === 'LANDLORD_PAYABLE') return true;
        return (
          fp.viewLeaseEndtime &&
          canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'endDate', contractSelfMatch(c))
        );
      };
      const canSeeContractGiveDays = (c: ContractAuthShape) => {
        if (c.rentType === 'LANDLORD_PAYABLE') return true;
        return (
          fp.viewGiveDays &&
          canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'bonusDays', contractSelfMatch(c))
        );
      };

      const canSeeBillCounterpartyName = (b: FinanceBillNameShape & {
        tradeDirection: string;
        sourceType?: string;
        salesmanMemberId: string | null;
        butlerMemberId: string | null;
      }) => {
        if (b.counterpartyType === 'TENANT') return isFinanceBillNameVisible(billNameActor, tenant, b);
        if (b.sourceType === 'DEPOSIT_EARNEST') {
          const bSelf = billSelfButlerMatch(b);
          return (
            fp.viewTenantsName &&
            canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantName', bSelf)
          );
        }
        const isPayable = b.tradeDirection === 'PAYABLE';
        const bSelf = billSelfButlerMatch(b);
        return (
          (isPayable ? fp.viewHouseName : fp.viewTenantsName) &&
          canAccessCoreField(
            tenant,
            coreCtx,
            room.businessType,
            isPayable ? 'LANDLORD' : 'TENANT',
            isPayable ? 'landlordName' : 'tenantName',
            bSelf,
          )
        );
      };

      const canSeeBillPayableAmount = (b: {
        tradeDirection: string;
        sourceType?: string;
        billTerm?: string | null;
        salesmanMemberId?: string | null;
        butlerMemberId?: string | null;
      }) => {
        if (b.tradeDirection !== 'PAYABLE') return true;
        if (b.sourceType === 'DEPOSIT_EARNEST') {
          return canSeeDepositEarnestBillAmount(b);
        }
        const bSelf = billSelfButlerMatch(b);
        const canSeePrice =
          fp.viewHouseJoePrice &&
          canAccessCoreField(tenant, coreCtx, room.businessType, 'LANDLORD', 'purchasePrice', bSelf);
        if (isFirstHostingPayableCycleBill(b)) {
          const canSeeDeposit =
            fp.viewHouseDepositMoney &&
            canAccessCoreField(tenant, coreCtx, room.businessType, 'LANDLORD', 'houseDeposit', bSelf);
          return canSeePrice && canSeeDeposit;
        }
        return canSeePrice;
      };

      const canSeeBillReceivableAmount = (b: {
        tradeDirection: string;
        sourceType?: string;
        billTerm?: string | null;
        salesmanMemberId?: string | null;
        butlerMemberId?: string | null;
        items?: Array<{
          level2Code?: string | null;
          remark?: string | null;
          feeSubject?: { subjectName?: string | null } | null;
        }>;
      }) => {
        if (b.tradeDirection !== 'RECEIVABLE') return true;
        const bSelf = billSelfButlerMatch(b);
        if (b.sourceType === 'DEPOSIT_EARNEST') {
          return canSeeDepositEarnestBillAmount(b);
        }
        const canSeeLease =
          fp.viewLeasePrice &&
          canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'leasePrice', bSelf);
        if (!canSeeLease) return false;
        const hasDepositSignal =
          b.sourceType === 'DEPOSIT_EARNEST' ||
          isFirstHostingPayableCycleBill(b) ||
          (typeof b.billTerm === 'string' && b.billTerm.startsWith('1/')) ||
          (Array.isArray(b.items) &&
            b.items.some(
              (it) =>
                it.level2Code === 'deposit' ||
                Boolean(it.level2Code && it.level2Code.toLowerCase().includes('deposit')) ||
                Boolean(it.feeSubject?.subjectName && it.feeSubject.subjectName.includes('押')) ||
                Boolean(it.remark && it.remark.includes('押')),
            ));
        if (hasDepositSignal) {
          const canSeeDeposit =
            fp.viewTenantsDepositMoney &&
            canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'tenantDeposit', bSelf);
          if (!canSeeDeposit) return false;
        }
        return true;
      };

      const formatBillRow = (b: (typeof bills)[number]) => {
        const rentBalance = getCouponRentBalance(b);
        const maskBillAmount =
          b.sourceType === 'DEPOSIT_EARNEST'
            ? !canSeeDepositEarnestBillAmount(b)
            : !(b.tradeDirection === 'PAYABLE'
                ? canSeeBillPayableAmount(b)
                : b.tradeDirection === 'RECEIVABLE'
                  ? canSeeBillReceivableAmount(b)
                  : true);
        return {
          id: b.id,
          billCode: b.billCode,
          contractId: b.contractId,
          sourceType: b.sourceType,
          tradeDirection: b.tradeDirection,
          counterpartyType: b.counterpartyType,
          counterpartyName: b.counterpartyName
            ? canSeeBillCounterpartyName({ ...b, room, housing: room.housing })
              ? b.counterpartyName
              : maskPersonName(b.counterpartyName)
            : b.counterpartyName,
          billTerm: b.billTerm,
          tradeDate: b.tradeDate.toISOString().slice(0, 10),
          receivableAmount: maskBillAmount ? '***' : toMoneyStr(b.receivableAmount),
          realAmount: maskBillAmount ? '***' : toMoneyStr(b.realAmount),
          debtAmount: maskBillAmount ? '***' : toMoneyStr(b.debtAmount),
          billStatus: b.billStatus,
          isOverdue: b.isOverdue,
          overdueDays: b.overdueDays,
          helperMemberId: b.helperMemberId ?? null,
          hasRentItem: rentBalance.hasRentItem,
          rentDebtAmount: maskBillAmount ? '***' : toMoneyStr(rentBalance.debt),
          itemSummary: b.items.map((i) => i.remark || i.feeSubject?.subjectName || i.level2Code).join(' / '),
        };
      };

      const formattedBills = bills.map(formatBillRow);
      const tenantBills = formattedBills.filter(
        (b) =>
          (b.tradeDirection === 'RECEIVABLE' && b.sourceType !== 'OTHER_INCOME_EXPEND') ||
          (b.sourceType === 'DEPOSIT_EARNEST' && b.tradeDirection === 'PAYABLE'),
      );
      const otherPlans = formattedBills.filter(
        (b) => b.sourceType === 'OTHER_INCOME_EXPEND' || b.sourceType === 'MANUAL_ENTRY',
      );
      const arrearsBillIds = new Set(
        bills.filter((b) => b.billStatus !== 'CANCELLED' && toDecimal(b.debtAmount).gt(0)).map((b) => b.id),
      );
      const arrearsBills = formattedBills.filter((b) => arrearsBillIds.has(b.id));
      const depositBills = formattedBills.filter((b) => b.sourceType === 'DEPOSIT_EARNEST');

      const formatContractRow = (c: (typeof contracts)[number]) => ({
        id: c.id,
        contractNo: c.contractNo,
        rentType: c.rentType,
        contractType: c.contractType,
        contractNature: canSeeContractNature(c) ? c.contractNature : '***',
        tenantNature: c.counterpartyNature ?? 'PERSONAL',
        signStatus: c.signStatus,
        contractStatus: c.contractStatus,
        counterpartyName: canSeeContractPartyName(c)
          ? c.counterpartyNameSnapshot
          : maskPersonName(c.counterpartyNameSnapshot),
        counterpartyPhoneMasked: canSeeContractPartyPhone(c) ? c.counterpartyPhoneMasked : null,
        contractStart: canSeeContractLeaseStart(c) ? c.contractStart.toISOString().slice(0, 10) : '***',
        contractEnd: canSeeContractLeaseEnd(c) ? c.contractEnd.toISOString().slice(0, 10) : '***',
        rentPrice: canSeeContractPartyPrice(c) ? toMoneyStr(c.rentPrice) : '***',
        depositMoney: canSeeContractPartyDeposit(c) ? toMoneyStr(c.depositMoney) : '***',
        giveDays: canSeeContractGiveDays(c) ? c.giveDays : '***',
        freeRentDays: canSeeContractGiveDays(c) ? c.freeRentDays : '***',
        checkoutAt: c.checkoutAt ? c.checkoutAt.toISOString().slice(0, 10) : null,
        checkoutTypeCode: c.checkoutTypeCode,
        isRenewed: c.isRenewed,
      });

      const checkoutExchangeRecords = [
        ...tenantContractsAll
          .filter(
            (c) =>
              c.checkoutAt !== null ||
              c.contractNature === 'ROOM_EXCHANGE' ||
              c.contractStatus === 'CHECKING_OUT' ||
              c.contractStatus === 'SETTLED_CLOSED',
          )
          .map((c) => ({
            id: c.id,
            kind: c.contractNature === 'ROOM_EXCHANGE' ? '换房合同' : '退房结算',
            contractNo: c.contractNo,
            tenantName: canSeeContractPartyName(c)
              ? c.counterpartyNameSnapshot
              : maskPersonName(c.counterpartyNameSnapshot),
            eventDate:
              c.checkoutAt?.toISOString().slice(0, 10) ??
              (canSeeContractLeaseEnd(c) ? c.contractEnd.toISOString().slice(0, 10) : '***'),
            status: c.contractStatus,
            remark: c.checkoutTypeCode || '合同办结/换房',
          })),
        ...checkoutReqs
          .filter((r) => r.requestType === 'CHECKOUT')
          .map((r) => ({
            id: r.id,
            kind: '微信自助退房申请',
            contractNo: r.contract.contractNo,
            tenantName: canSeeContractPartyName(r.contract)
              ? r.contract.counterpartyNameSnapshot
              : maskPersonName(r.contract.counterpartyNameSnapshot),
            eventDate: r.expectedDate.toISOString().slice(0, 10),
            status: r.status,
            remark: r.reason || '租客提交自助退房',
          })),
      ];

      const subleaseRecords = [
        ...tenantContractsAll
          .filter((c) => c.contractNature === 'SUBLEASE')
          .map((c) => ({
            id: c.id,
            kind: '转租新签合同',
            contractNo: c.contractNo,
            tenantName: canSeeContractPartyName(c)
              ? c.counterpartyNameSnapshot
              : maskPersonName(c.counterpartyNameSnapshot),
            eventDate: canSeeContractLeaseStart(c) ? c.contractStart.toISOString().slice(0, 10) : '***',
            status: c.contractStatus,
            remark: `月租 ¥${canSeeContractPartyPrice(c) ? toMoneyStr(c.rentPrice) : '***'}`,
          })),
        ...checkoutReqs
          .filter((r) => r.requestType === 'SUBLEASE')
          .map((r) => ({
            id: r.id,
            kind: '微信转租申请',
            contractNo: r.contract.contractNo,
            tenantName: canSeeContractPartyName(r.contract)
              ? r.contract.counterpartyNameSnapshot
              : maskPersonName(r.contract.counterpartyNameSnapshot),
            eventDate: r.expectedDate.toISOString().slice(0, 10),
            status: r.status,
            remark: r.reason || '租客发起转租换签',
          })),
      ];

      const renewalRecords = tenantContractsAll
        .filter((c) => c.contractNature === 'RENEWAL' || c.isRenewed || c.renewedFromContractId !== null)
        .map(formatContractRow);

      const roomCoupons = couponApprovals
        .filter((a) => {
          const snap = (a.payloadSnapshot ?? {}) as Record<string, unknown>;
          return a.bizEntityId === room.id || snap.roomId === room.id;
        })
        .map((a) => {
          const snap = (a.payloadSnapshot ?? {}) as Record<string, unknown>;
          return {
            id: a.id,
            approvalNo: a.approvalNo,
            auditStatus: a.auditStatus,
            couponName: String(snap.couponName || '代金券'),
            couponType: String(snap.couponType || 'CASH'),
            amount: String(snap.amount || '0.00'),
            reason: String(snap.reason || ''),
            createdAt: a.updatedAt.toISOString().slice(0, 10),
          };
        });

      const activeEarnest = depositBills.filter((b) => b.billStatus !== 'CANCELLED');
      const workOrderAmountVisible = workOrderMoneyVisible(tenant);
      const availableTabs = [
        'BASIC',
        'LANDLORD',
        'TENANT_BILL',
        'FLOW',
        'CONTRACT',
        'CHECKOUT',
        'SUBLEASE',
        'RENEWAL',
        'FOLLOW_UP',
        'MEMO',
        'REPAIR',
        'PATROL',
        'EARNEST',
        'COUPON',
        'AUDIT_LOG',
        'VIEWING',
        'METER',
        'DELIVERY',
        ...(isCentralized ? ['ITEM_CHANGES', 'DECORATION_RECORD', 'ASSETS'] : []),
      ];

      const canSeeRoomSalesmanName =
        fp.viewTenantsSalesmanName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'salesmanName', selfMatch);
      const canSeeHousingSalesmanName =
        fp.viewTenantsSalesmanName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'salesmanName', housingSelfMatch);
      const activeContractSelfMatch = activeTenantContract
        ? contractSelfMatch(activeTenantContract)
        : selfMatch;
      const canSeeActiveSalesmanName =
        fp.viewTenantsSalesmanName &&
        canAccessCoreField(tenant, coreCtx, room.businessType, 'TENANT', 'salesmanName', activeContractSelfMatch);
      const rawActiveSalesmanName = activeTenantContract?.salesman?.displayName ?? room.salesman?.displayName ?? null;

      return {
        availableTabs,
        room: {
          ...projectedRoom,
          ownerFloorPrice: canCoreFloor ? projectedRoom.ownerFloorPrice : null,
          activeTenantNameMasked: canCoreTenantName
            ? projectedRoom.activeTenantNameMasked
            : projectedRoom.activeTenantNameMasked
              ? maskPersonName(projectedRoom.activeTenantNameMasked)
              : null,
          activeTenantPhoneMasked:
            fp.viewTenantsPhone && canCoreTenantPhone ? projectedRoom.activeTenantPhoneMasked : null,
          activeSalesmanName: rawActiveSalesmanName
            ? canSeeActiveSalesmanName
              ? rawActiveSalesmanName
              : maskPersonName(rawActiveSalesmanName)
            : null,
          storeName: room.store.storeName,
          communityId: room.housing.communityId,
          communityName: room.housing.community.communityName,
          address: room.housing.community.address,
          doorNumber: room.housing.doorNumber,
          building: room.housing.building,
          unitName: room.housing.unitName,
          huxing: room.housing.huxing,
          insideAreaSqm: room.insideAreaSqm ? toMoneyStr(room.insideAreaSqm) : null,
          orientation: room.orientation,
          floorNumber: room.floorNumber,
          roomTypeName: room.roomTypeName,
          hasPrivateBath: room.hasPrivateBath,
          hasBalcony: room.hasBalcony,
          hasAirConditioner: room.hasAirConditioner,
          houseTags: Array.isArray(room.houseTags) ? (room.houseTags as string[]) : [],
          salesmanMemberId: room.salesmanMemberId ?? null,
          salesmanName: room.salesman?.displayName
            ? canSeeRoomSalesmanName
              ? room.salesman.displayName
              : maskPersonName(room.salesman.displayName)
            : null,
          helperMemberId: room.helperMemberId ?? null,
          helperName: maskedRoomHelperName,
          butlerMemberId: room.housing.butlerMemberId ?? room.butlerMemberId ?? null,
          butlerName: room.housing.butler?.displayName ?? room.butler?.displayName ?? null,
          roomButlerMemberId: room.roomButlerMemberId ?? null,
          roomButlerName: room.roomButler?.displayName ?? null,
          housingSalesmanMemberId: room.housing.salesmanMemberId ?? null,
          housingSalesmanName: room.housing.salesman?.displayName
            ? canSeeHousingSalesmanName
              ? room.housing.salesman.displayName
              : maskPersonName(room.housing.salesman.displayName)
            : null,
          housingHelperMemberId: room.housing.helperMemberId ?? null,
          housingHelperName: maskedHousingHelperName,
          activeHelperMemberId: activeTenantContract?.helperMemberId ?? null,
          activeHelperName: maskedActiveHelperName,
        },
        landlordInfo: {
          housingId: room.housing.id,
          houseCode: room.housing.houseCode,
          communityName: room.housing.community.communityName,
          doorNumber: room.housing.doorNumber,
          huxing: room.housing.huxing,
          totalAreaSqm: room.housing.totalAreaSqm ? toMoneyStr(room.housing.totalAreaSqm) : null,
          ownerFloorPrice: canCoreFloor ? projectedRoom.ownerFloorPrice : null,
          landlordContract: activeOrLatestLandlord
            ? {
                id: activeOrLatestLandlord.id,
                contractNo: activeOrLatestLandlord.contractNo,
                counterpartyName: canSeeContractPartyName(activeOrLatestLandlord)
                  ? activeOrLatestLandlord.counterpartyNameSnapshot
                  : maskPersonName(activeOrLatestLandlord.counterpartyNameSnapshot),
                counterpartyPhoneMasked: canSeeContractPartyPhone(activeOrLatestLandlord)
                  ? activeOrLatestLandlord.counterpartyPhoneMasked
                  : null,
                contractStart: activeOrLatestLandlord.contractStart.toISOString().slice(0, 10),
                contractEnd: activeOrLatestLandlord.contractEnd.toISOString().slice(0, 10),
                rentPrice: canSeeContractPartyPrice(activeOrLatestLandlord)
                  ? toMoneyStr(activeOrLatestLandlord.rentPrice)
                  : '***',
                depositMoney: canSeeContractPartyDeposit(activeOrLatestLandlord)
                  ? toMoneyStr(activeOrLatestLandlord.depositMoney)
                  : '***',
                contractStatus: activeOrLatestLandlord.contractStatus,
              }
            : null,
        },
        media: {
          photos: formattedMedia.filter((m) => m.mediaCategory === 'PHOTO'),
          videos: formattedMedia.filter((m) => m.mediaCategory === 'VIDEO'),
          docs: formattedMedia.filter((m) => m.mediaCategory === 'DOC'),
        },
        smartDevices: devices.map((d) => ({
          id: d.id,
          deviceType: d.deviceType,
          deviceSerialNo: d.deviceSerialNo,
          deviceName: d.deviceName,
          brandName: d.brand.brandName,
          onlineState: d.onlineState,
          relayState: d.relayState,
          batteryPct: d.batteryPct,
          payModel: d.payModel,
          unitPrice: d.unitPrice ? toRateStr(d.unitPrice) : null,
          surplusQuantity: d.surplusQuantity ? toRateStr(d.surplusQuantity) : null,
          abnormalCode: d.abnormalCode,
        })),
        hardwareFlags: {
          hasLock: devices.some((d) => d.deviceType === 'SMART_LOCK'),
          hasElectricity: devices.some((d) => d.deviceType === 'ELECTRICITY_METER'),
          hasColdWater: devices.some((d) => d.deviceType === 'COLD_WATER_METER'),
          hasHotWater: devices.some((d) => d.deviceType === 'HOT_WATER_METER'),
          hasActiveDeposit: activeEarnest.length > 0,
        },
        tenantBills,
        otherPlans,
        financeFlows: flows.map((f) => {
          const firstBill = f.allocations[0]?.bill;
          const rawName = firstBill?.counterpartyName;
          const payableAllocs = f.allocations.filter((a) => a.bill.tradeDirection === 'PAYABLE');
          const receivableAllocs = f.allocations.filter((a) => a.bill.tradeDirection === 'RECEIVABLE');
          const isPayableFlow = f.tradeDirection === 'PAYABLE' || payableAllocs.length > 0;
          const isReceivableFlow = f.tradeDirection === 'RECEIVABLE' || receivableAllocs.length > 0;
          const canSeePayableFlow =
            !isPayableFlow ||
            (payableAllocs.length > 0
              ? payableAllocs.every((a) =>
                  canSeeBillPayableAmount({
                    tradeDirection: 'PAYABLE',
                    sourceType: a.bill.sourceType,
                    billTerm: a.bill.billTerm ?? null,
                    salesmanMemberId: a.bill.salesmanMemberId ?? null,
                    butlerMemberId: a.bill.butlerMemberId ?? null,
                  }),
                )
              : canSeeBillPayableAmount({
                  tradeDirection: 'PAYABLE',
                  sourceType: 'CONTRACT_CYCLE',
                  billTerm: null,
                  salesmanMemberId: null,
                  butlerMemberId: null,
                }));
          const canSeeReceivableFlow =
            !isReceivableFlow ||
            (receivableAllocs.length > 0
              ? receivableAllocs.every((a) =>
                  canSeeBillReceivableAmount({
                    tradeDirection: 'RECEIVABLE',
                    sourceType: a.bill.sourceType,
                    billTerm: a.bill.billTerm ?? null,
                    salesmanMemberId: a.bill.salesmanMemberId ?? null,
                    butlerMemberId: a.bill.butlerMemberId ?? null,
                    items: a.bill.items ?? [],
                  }),
                )
              : canSeeBillReceivableAmount({
                  tradeDirection: 'RECEIVABLE',
                  sourceType: 'CONTRACT_CYCLE',
                  billTerm: null,
                  salesmanMemberId: null,
                  butlerMemberId: null,
                  items: [],
                }));
          const canSeeFlowAmount = canSeePayableFlow && canSeeReceivableFlow;
          return {
            id: f.id,
            serialNumber: f.serialNumber,
            tradeDirection: f.tradeDirection,
            paymentMethodCode: f.paymentMethodCode,
            natureCode: f.natureCode,
            tradeAmount: canSeeFlowAmount ? toMoneyStr(f.tradeAmount) : '***',
            auditStatus: f.auditStatus,
            finalAuditStatus: f.finalAuditStatus,
            isReversed: f.isReversed,
            transactionAt: f.transactionAt.toISOString(),
            billCodes: Array.from(new Set(f.allocations.map((a) => a.bill.billCode))),
            counterpartyName:
              firstBill && rawName
                ? canSeeBillCounterpartyName(firstBill)
                  ? rawName
                  : maskPersonName(rawName)
                : '-',
          };
        }),
        arrearsBills,
        depositBills,
        contracts: tenantContractsAll.map(formatContractRow),
        checkoutExchangeRecords,
        subleaseRecords,
        renewalRecords,
        followUps: followUps.map((f) => ({
          id: f.id,
          followType: f.followType,
          content: f.content,
          audioUrl: f.audioUrl,
          imageUrls: Array.isArray(f.imageUrls) ? f.imageUrls : [],
          authorName: f.authorName,
          createdAt: f.createdAt.toISOString(),
        })),
        memos: memos.map((m) => ({
          id: m.id,
          title: m.title,
          content: m.content,
          remindAt: m.remindAt.toISOString(),
          priority: m.priority,
          isCompleted: m.isCompleted,
          completedAt: m.completedAt ? m.completedAt.toISOString() : null,
          creatorName: m.creatorName,
          createdAt: m.createdAt.toISOString(),
        })),
        repairOrders: workOrders
          .filter((w) => w.kind === 'REPAIR')
          .map((w) => ({
            id: w.id,
            orderNo: w.orderNo,
            source: w.source,
            description: w.description,
            orderStatus: w.orderStatus,
            collectCost: redactMoney(w.collectCost, workOrderAmountVisible),
            partsCost: redactMoney(w.partsCost, workOrderAmountVisible),
            assigneeName: w.assignee?.displayName ?? null,
            createdAt: w.createdAt.toISOString().slice(0, 10),
          })),
        cleaningOrders: workOrders
          .filter((w) => w.kind === 'CLEANING' || w.kind === 'PATROL')
          .map((w) => ({
            id: w.id,
            orderNo: w.orderNo,
            kind: w.kind,
            source: w.source,
            description: w.description,
            orderStatus: w.orderStatus,
            collectCost: redactMoney(w.collectCost, workOrderAmountVisible),
            assigneeName: w.assignee?.displayName ?? null,
            createdAt: w.createdAt.toISOString().slice(0, 10),
          })),
        coupons: roomCoupons,
        auditLogs: auditLogs.map((a) => ({
          id: a.id,
          actionCode: a.actionCode,
          beforeState: a.beforeState,
          afterState: a.afterState,
          deltaAmount: a.deltaAmount ? toMoneyStr(a.deltaAmount) : null,
          createdAt: a.createdAt.toISOString(),
        })),
        viewings: viewings.map((v) => ({
          id: v.id,
          visitorName: v.visitorName,
          visitorPhoneMasked: v.visitorPhoneMasked,
          lookingTime: v.lookingTime.toISOString(),
          timeSlot: v.timeSlot,
          allowDirectEnter: v.allowDirectEnter,
          channelSource: v.channelSource,
          resultCode: v.resultCode,
          resultRemark: v.resultRemark,
        })),
        meterRecords: meterRecords.map((m) => ({
          id: m.id,
          deviceId: m.deviceId,
          deviceSerialNo: m.device.deviceSerialNo,
          deviceName: m.device.deviceName,
          deviceType: m.device.deviceType,
          eventType: m.eventType,
          quantityDelta: m.quantityDelta ? toRateStr(m.quantityDelta) : null,
          readingAfter: m.readingAfter ? toRateStr(m.readingAfter) : null,
          amountYuan: m.amountYuan ? toMoneyStr(m.amountYuan) : null,
          operatorName: m.operatorName,
          remark: m.remark,
          createdAt: m.createdAt.toISOString(),
        })),
        deliveryAssets: deliveryAssets.map((a) => ({
          id: a.id,
          itemCode: a.itemCode,
          itemName: a.itemName,
          quantity: a.quantity,
          unitValue: a.unitValue ? toMoneyStr(a.unitValue) : null,
          condition: a.condition,
          isVerified: a.isVerified,
          remark: a.remark,
        })),
        patrols: patrolTasks.map((p) => ({
          id: p.id,
          taskNo: p.taskNo,
          roomAddress: p.roomAddress,
          inspectorName: p.inspectorName,
          scheduledDate: p.scheduledDate.toISOString().slice(0, 10),
          status: p.status,
          resultStatus: p.resultStatus,
          score: p.score,
          issueSummary: p.issueSummary,
        })),
        ...(isCentralized
          ? {
              goodsWorkOrders: goodsWorkOrders.map((g) => ({
                id: g.id,
                orderNo: g.orderNo,
                operationType: g.operationType,
                itemName: g.itemName,
                quantity: g.quantity,
                totalAmount: toMoneyStr(g.totalAmount),
                orderStatus: g.orderStatus,
                handlerName: g.handlerName,
                executedAt: g.executedAt?.toISOString() ?? null,
              })),
              decorateReports: decorateReports.map((d) => ({
                id: d.id,
                reportNo: d.reportNo,
                decorateStatus: d.decorateStatus,
                auditStatus: d.auditStatus,
                foremanName: d.foremanName,
                decorateTotalAmount: toMoneyStr(d.decorateTotalAmount),
                startDate: d.startDate ? d.startDate.toISOString().slice(0, 10) : null,
                endDate: d.endDate ? d.endDate.toISOString().slice(0, 10) : null,
              })),
              assets: propertyAssets.map((pa) => ({
                id: pa.id,
                assetCode: pa.assetCode,
                assetName: pa.assetName,
                categoryCode: pa.categoryCode,
                quantity: pa.quantity,
                totalValue: toMoneyStr(pa.totalValue),
                assetStatus: pa.assetStatus,
              })),
            }
          : {}),
      };
    });
  }

  async createRoomFollowUp(
    tenant: TenantContext,
    roomId: string,
    input: { followType: string; content: string; audioUrl?: string | null; imageUrls?: string[] },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const room = await tx.room.findFirst({ where: { id: roomId, deletedAt: null }, select: { id: true } });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      const created = await tx.roomFollowUpRecord.create({
        data: {
          companyId: tenant.companyId,
          roomId,
          followType: input.followType,
          content: input.content.trim(),
          audioUrl: input.audioUrl?.trim() || null,
          imageUrls: input.imageUrls && input.imageUrls.length > 0 ? input.imageUrls : undefined,
          authorMemberId: tenant.memberId,
          authorName: tenant.displayName,
        },
      });
      return {
        id: created.id,
        followType: created.followType,
        content: created.content,
        audioUrl: created.audioUrl,
        imageUrls: Array.isArray(created.imageUrls) ? created.imageUrls : [],
        authorName: created.authorName,
        createdAt: created.createdAt.toISOString(),
      };
    });
  }

  async deleteRoomFollowUp(tenant: TenantContext, roomId: string, followUpId: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      const existing = await tx.roomFollowUpRecord.findFirst({ where: { id: followUpId, roomId } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '跟进记录不存在');
      }
      await tx.roomFollowUpRecord.delete({ where: { id: existing.id } });
    });
  }

  async createRoomMemo(
    tenant: TenantContext,
    roomId: string,
    input: { title: string; content?: string | null; remindAt: string; priority: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const room = await tx.room.findFirst({ where: { id: roomId, deletedAt: null }, select: { id: true } });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      const created = await tx.roomMemoReminder.create({
        data: {
          companyId: tenant.companyId,
          roomId,
          title: input.title.trim(),
          content: input.content?.trim() || null,
          remindAt: new Date(input.remindAt),
          priority: input.priority,
          creatorMemberId: tenant.memberId,
          creatorName: tenant.displayName,
        },
      });
      return {
        id: created.id,
        title: created.title,
        content: created.content,
        remindAt: created.remindAt.toISOString(),
        priority: created.priority,
        isCompleted: created.isCompleted,
        completedAt: null,
        creatorName: created.creatorName,
        createdAt: created.createdAt.toISOString(),
      };
    });
  }

  async updateRoomMemo(
    tenant: TenantContext,
    roomId: string,
    memoId: string,
    input: { title?: string; content?: string | null; remindAt?: string; priority?: string; isCompleted?: boolean },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      const existing = await tx.roomMemoReminder.findFirst({ where: { id: memoId, roomId } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '备忘提醒不存在');
      }
      const updated = await tx.roomMemoReminder.update({
        where: { id: existing.id },
        data: {
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.content !== undefined ? { content: input.content } : {}),
          ...(input.remindAt !== undefined ? { remindAt: new Date(input.remindAt) } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.isCompleted !== undefined
            ? {
                isCompleted: input.isCompleted,
                completedAt: input.isCompleted ? new Date() : null,
              }
            : {}),
        },
      });
      return {
        id: updated.id,
        title: updated.title,
        content: updated.content,
        remindAt: updated.remindAt.toISOString(),
        priority: updated.priority,
        isCompleted: updated.isCompleted,
        completedAt: updated.completedAt ? updated.completedAt.toISOString() : null,
        creatorName: updated.creatorName,
        createdAt: updated.createdAt.toISOString(),
      };
    });
  }

  async deleteRoomMemo(tenant: TenantContext, roomId: string, memoId: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      await this.assertRoomWriteInScope(tx, tenant, roomId);
      const existing = await tx.roomMemoReminder.findFirst({ where: { id: memoId, roomId } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '备忘提醒不存在');
      }
      await tx.roomMemoReminder.delete({ where: { id: existing.id } });
    });
  }

  /**
   * QFT Classic Split Mode 14-tab aggregated bundle for a selected Housing.
   */
  async getHousingClassicBundle(tenant: TenantContext, housingId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const housing = await tx.housing.findFirst({
        where: { id: housingId, deletedAt: null },
        include: {
          community: true,
          store: { select: { storeName: true } },
          salesman: { select: { displayName: true } },
          helper: { select: { displayName: true } },
          butler: { select: { displayName: true } },
          rooms: {
            where: { deletedAt: null },
            include: {
              salesman: { select: { displayName: true } },
              helper: { select: { displayName: true } },
              butler: { select: { displayName: true } },
              roomButler: { select: { displayName: true } },
            },
            orderBy: [{ roomNumber: 'asc' }],
          },
        },
      });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源套房不存在');
      }
      await assertHousingInScope(tx, tenant, housing);

      const roomIds = housing.rooms.map((r) => r.id);
      const [
        contracts,
        bills,
        deliveryAssets,
        workOrders,
        patrolTasks,
        followUps,
        memos,
        auditLogs,
        coreCtx,
      ] = await Promise.all([
        tx.contractTreaty.findMany({
          where: { housingId, deletedAt: null },
          include: {
            salesman: { select: { displayName: true } },
            helper: { select: { displayName: true } },
          },
          orderBy: [{ createdAt: 'desc' }],
          take: 50,
        }),
        tx.financeBill.findMany({
          where: { OR: [{ housingId }, { roomId: { in: roomIds } }], deletedAt: null },
          include: {
            ...financeBillNameRelations,
            items: {
              select: {
                level2Code: true,
                remark: true,
                amount: true,
                feeSubject: { select: { subjectName: true } },
              },
            },
          },
          orderBy: [{ tradeDate: 'desc' }],
          take: 80,
        }),
        roomIds.length > 0
          ? tx.roomDeliveryAsset.findMany({ where: { roomId: { in: roomIds } } })
          : Promise.resolve([]),
        roomIds.length > 0
          ? tx.repairWorkOrder.findMany({
              where: { roomId: { in: roomIds }, deletedAt: null },
              orderBy: [{ createdAt: 'desc' }],
              take: 50,
            })
          : Promise.resolve([]),
        roomIds.length > 0
          ? tx.patrolTask.findMany({
              where: { roomId: { in: roomIds } },
              orderBy: [{ scheduledDate: 'desc' }],
              take: 30,
            })
          : Promise.resolve([]),
        roomIds.length > 0
          ? tx.roomFollowUpRecord.findMany({
              where: { roomId: { in: roomIds } },
              orderBy: [{ createdAt: 'desc' }],
              take: 50,
            })
          : Promise.resolve([]),
        roomIds.length > 0
          ? tx.roomMemoReminder.findMany({
              where: { roomId: { in: roomIds } },
              orderBy: [{ remindAt: 'desc' }],
              take: 50,
            })
          : Promise.resolve([]),
        tx.financialAuditLog.findMany({
          where: {
            OR: [
              { entityId: housingId },
              ...(roomIds.length > 0 ? [{ entityId: { in: roomIds } }] : []),
            ],
          },
          orderBy: [{ createdAt: 'desc' }],
          take: 50,
        }),
        loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId),
      ]);

      const billIds = bills.map((b) => b.id);
      const flows =
        billIds.length > 0
          ? await tx.financeFlowRecord.findMany({
              where: { allocations: { some: { billId: { in: billIds } } } },
              include: {
                allocations: {
                  include: {
                    bill: {
                      select: {
                        tradeDirection: true,
                        sourceType: true,
                        billTerm: true,
                        roomId: true,
                        salesmanMemberId: true,
                        butlerMemberId: true,
                        items: {
                          select: {
                            level2Code: true,
                            remark: true,
                            feeSubject: { select: { subjectName: true } },
                          },
                        },
                      },
                    },
                  },
                },
              },
              orderBy: [{ transactionAt: 'desc' }],
              take: 50,
            })
          : [];

      const perms = evaluateFieldPermissions(tenant);
      const billNameActor = { isSuperManager: tenant.isSuperManager, fieldFlags: perms, ...coreCtx };
      const workOrderAmountVisible = workOrderMoneyVisible(tenant);
      const selfMatch = {
        isCreator: housing.creatorMemberId === tenant.memberId,
        isSalesman: housing.salesmanMemberId === tenant.memberId,
        isButler: housing.butlerMemberId === tenant.memberId,
      };
      const canSeeFloor =
        perms.viewHouseJoePrice &&
        canAccessCoreField(tenant, coreCtx, housing.businessType, 'LANDLORD', 'purchasePrice', selfMatch);
      const roomById = new Map(housing.rooms.map((r) => [r.id, r]));
      const billSelfButlerMatchBundle = (b: {
        tradeDirection: string;
        sourceType?: string;
        roomId?: string | null;
        salesmanMemberId?: string | null;
        butlerMemberId?: string | null;
      }) => {
        const targetRoom = b.roomId ? roomById.get(b.roomId) : undefined;
        const isPayable = b.tradeDirection === 'PAYABLE' && b.sourceType !== 'DEPOSIT_EARNEST';
        if (isPayable) {
          return {
            isCreator: housing.creatorMemberId === tenant.memberId,
            isSalesman: b.salesmanMemberId === tenant.memberId || housing.salesmanMemberId === tenant.memberId,
            isButler: b.butlerMemberId === tenant.memberId || housing.butlerMemberId === tenant.memberId,
          };
        }
        return {
          isCreator: (targetRoom?.creatorMemberId ?? housing.creatorMemberId) === tenant.memberId,
          isSalesman:
            b.salesmanMemberId === tenant.memberId ||
            (targetRoom?.salesmanMemberId ?? housing.salesmanMemberId) === tenant.memberId,
          isButler:
            b.butlerMemberId === tenant.memberId ||
            (targetRoom?.butlerMemberId ?? housing.butlerMemberId) === tenant.memberId,
        };
      };
      const canSeeDepositEarnestBillAmountBundle = (b: {
        tradeDirection: string;
        sourceType?: string;
        roomId?: string | null;
        salesmanMemberId?: string | null;
        butlerMemberId?: string | null;
      }) => {
        const targetRoom = b.roomId ? roomById.get(b.roomId) : undefined;
        const bizType = targetRoom?.businessType ?? housing.businessType;
        return (
          perms.viewTenantsDepositMoney &&
          canAccessCoreField(
            tenant,
            coreCtx,
            bizType,
            'TENANT',
            'tenantDeposit',
            billSelfButlerMatchBundle(b),
          )
        );
      };
      const canSeeBillPayableAmount = (b: {
        tradeDirection: string;
        sourceType?: string;
        billTerm?: string | null;
        roomId?: string | null;
        salesmanMemberId?: string | null;
        butlerMemberId?: string | null;
      }) => {
        if (b.tradeDirection !== 'PAYABLE') return true;
        if (b.sourceType === 'DEPOSIT_EARNEST') {
          return canSeeDepositEarnestBillAmountBundle(b);
        }
        const bSelf = billSelfButlerMatchBundle(b);
        const canSeePrice =
          perms.viewHouseJoePrice &&
          canAccessCoreField(tenant, coreCtx, housing.businessType, 'LANDLORD', 'purchasePrice', bSelf);
        if (isFirstHostingPayableCycleBill(b)) {
          const canSeeDeposit =
            perms.viewHouseDepositMoney &&
            canAccessCoreField(tenant, coreCtx, housing.businessType, 'LANDLORD', 'houseDeposit', bSelf);
          return canSeePrice && canSeeDeposit;
        }
        return canSeePrice;
      };
      const canSeeBillReceivableAmount = (b: {
        tradeDirection: string;
        sourceType?: string;
        billTerm?: string | null;
        roomId?: string | null;
        salesmanMemberId?: string | null;
        butlerMemberId?: string | null;
        items?: Array<{
          level2Code?: string | null;
          remark?: string | null;
          feeSubject?: { subjectName?: string | null } | null;
        }>;
      }) => {
        if (b.tradeDirection !== 'RECEIVABLE') return true;
        const targetRoom = b.roomId ? roomById.get(b.roomId) : undefined;
        const bizType = targetRoom?.businessType ?? housing.businessType;
        const bSelf = billSelfButlerMatchBundle(b);
        if (b.sourceType === 'DEPOSIT_EARNEST') {
          return canSeeDepositEarnestBillAmountBundle(b);
        }
        const canSeeLease =
          perms.viewLeasePrice &&
          canAccessCoreField(tenant, coreCtx, bizType, 'TENANT', 'leasePrice', bSelf);
        if (!canSeeLease) return false;
        const hasDepositSignal =
          (typeof b.billTerm === 'string' && b.billTerm.startsWith('1/')) ||
          (Array.isArray(b.items) &&
            b.items.some(
              (it) =>
                it.level2Code === 'deposit' ||
                Boolean(it.level2Code && it.level2Code.toLowerCase().includes('deposit')) ||
                Boolean(it.feeSubject?.subjectName && it.feeSubject.subjectName.includes('押')) ||
                Boolean(it.remark && it.remark.includes('押')),
            ));
        if (hasDepositSignal) {
          const canSeeDeposit =
            perms.viewTenantsDepositMoney &&
            canAccessCoreField(tenant, coreCtx, bizType, 'TENANT', 'tenantDeposit', bSelf);
          if (!canSeeDeposit) return false;
        }
        return true;
      };
      const canSeeLandlordName =
        perms.viewHouseName &&
        canAccessCoreField(tenant, coreCtx, housing.businessType, 'LANDLORD', 'landlordName', selfMatch);
      const canSeeHousingHelperName =
        perms.viewTenantsHelperName &&
        canAccessCoreField(tenant, coreCtx, housing.businessType, 'TENANT', 'assistantName', selfMatch);
      const canSeeHousingSalesmanName =
        perms.viewTenantsSalesmanName &&
        canAccessCoreField(tenant, coreCtx, housing.businessType, 'TENANT', 'salesmanName', selfMatch);
      const canSeeTenantName =
        perms.viewTenantsName &&
        canAccessCoreField(tenant, coreCtx, housing.businessType, 'TENANT', 'tenantName', selfMatch);
      const canSeeBillCounterpartyNameBundle = (b: (typeof bills)[number]) => {
        if (b.sourceType === 'DEPOSIT_EARNEST') {
          const bSelf = billSelfButlerMatchBundle(b);
          return (
            perms.viewTenantsName &&
            canAccessCoreField(
              tenant,
              coreCtx,
              (b.roomId ? roomById.get(b.roomId)?.businessType : null) ?? housing.businessType,
              'TENANT',
              'tenantName',
              bSelf,
            )
          );
        }
        const isPayable = b.tradeDirection === 'PAYABLE';
        const bSelf = billSelfButlerMatchBundle(b);
        return (
          (isPayable ? perms.viewHouseName : perms.viewTenantsName) &&
          canAccessCoreField(
            tenant,
            coreCtx,
            housing.businessType,
            isPayable ? 'LANDLORD' : 'TENANT',
            isPayable ? 'landlordName' : 'tenantName',
            bSelf,
          )
        );
      };
      const formatBillName = (b: (typeof bills)[number], canSeeOtherPartyName: () => boolean) => {
        const visible = b.counterpartyType === 'TENANT'
          ? isFinanceBillNameVisible(billNameActor, tenant, b)
          : canSeeOtherPartyName();
        return b.counterpartyName && !visible ? maskPersonName(b.counterpartyName) : b.counterpartyName;
      };

      const roomLabelMap = new Map(housing.rooms.map((r) => [r.id, r.roomNumber]));
      const landlordContractsAll = contracts.filter((c) => c.rentType === 'LANDLORD_PAYABLE');
      const tenantContractsAll = contracts.filter((c) => c.rentType === 'TENANT_RECEIVABLE');
      const landlordMain = landlordContractsAll[0] ?? null;

      let takeoverAmountDec = toDecimal(0);
      for (const lc of landlordContractsAll) {
        takeoverAmountDec = takeoverAmountDec.plus(toDecimal(lc.rentPrice));
      }
      let leaseOutAmountDec = toDecimal(0);
      for (const tc of tenantContractsAll) {
        leaseOutAmountDec = leaseOutAmountDec.plus(toDecimal(tc.rentPrice));
      }

      const canSeeContractLandlordName = (c: (typeof contracts)[number]) =>
        perms.viewHouseName &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'LANDLORD', 'landlordName', {
          isCreator: c.creatorMemberId === tenant.memberId || housing.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId || housing.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId || housing.butlerMemberId === tenant.memberId,
        });
      const canSeeContractLandlordPrice = (c: (typeof contracts)[number]) =>
        perms.viewHouseJoePrice &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'LANDLORD', 'purchasePrice', {
          isCreator: c.creatorMemberId === tenant.memberId || housing.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId || housing.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId || housing.butlerMemberId === tenant.memberId,
        });
      const canSeeContractTenantName = (c: (typeof contracts)[number]) =>
        perms.viewTenantsName &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'tenantName', {
          isCreator: c.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId,
        });
      const canSeeContractTenantPrice = (c: (typeof contracts)[number]) =>
        perms.viewLeasePrice &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'leasePrice', {
          isCreator: c.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId,
        });
      const canSeeContractTenantHelper = (c: (typeof contracts)[number]) =>
        perms.viewTenantsHelperName &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'assistantName', {
          isCreator: c.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId,
        });
      const canSeeContractTenantSalesman = (c: (typeof contracts)[number]) =>
        perms.viewTenantsSalesmanName &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'salesmanName', {
          isCreator: c.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId,
        });
      const canSeeContractTenantNature = (c: (typeof contracts)[number]) =>
        perms.viewTenantsContractNature &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'contractNature', {
          isCreator: c.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId,
        });
      const canSeeContractTenantStart = (c: (typeof contracts)[number]) =>
        perms.viewLeaseStarttime &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'startDate', {
          isCreator: c.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId,
        });
      const canSeeContractTenantEnd = (c: (typeof contracts)[number]) =>
        perms.viewLeaseEndtime &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'endDate', {
          isCreator: c.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId,
        });
      const canSeeContractTenantGiveDays = (c: (typeof contracts)[number]) =>
        perms.viewGiveDays &&
        canAccessCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'bonusDays', {
          isCreator: c.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId,
        });

      const canSeeTakeoverSummary =
        landlordContractsAll.length === 0 ? canSeeFloor : landlordContractsAll.every((lc) => canSeeContractLandlordPrice(lc));
      const canSeeLeaseOutSummary =
        tenantContractsAll.length === 0 || tenantContractsAll.every((tc) => canSeeContractTenantPrice(tc));

      const rawLandlordName = landlordMain?.counterpartyNameSnapshot ?? housing.landlordName ?? '房东产权方';
      const maskedHousingSalesmanName = housing.salesman?.displayName
        ? canSeeHousingSalesmanName
          ? housing.salesman.displayName
          : maskPersonName(housing.salesman.displayName)
        : null;
      const maskedHousingHelperName = housing.helper?.displayName
        ? canSeeHousingHelperName
          ? housing.helper.displayName
          : maskPersonName(housing.helper.displayName)
        : null;

      const bundleVacantNow = new Date();
      const bundleVacantSinceMap = await loadRoomVacantSinceMap(tx, housing.rooms);

      return {
        housing: {
          id: housing.id,
          houseCode: housing.houseCode,
          doorNumber: housing.doorNumber,
          communityName: housing.community.communityName,
          address: housing.community.address,
          storeName: housing.store.storeName,
          businessType: housing.businessType,
          trustType: housing.trustType,
          huxing: housing.huxing,
          totalAreaSqm: housing.totalAreaSqm ? toMoneyStr(housing.totalAreaSqm) : null,
          entrustMode: landlordMain?.contractType === 'ENTRUST_MANAGED' ? '轻托管' : '包租',
          landlordName: canSeeLandlordName ? rawLandlordName : maskPersonName(rawLandlordName),
          landlordContractStart: landlordMain ? landlordMain.contractStart.toISOString().slice(0, 10) : null,
          landlordContractEnd: landlordMain ? landlordMain.contractEnd.toISOString().slice(0, 10) : null,
          salesmanMemberId: housing.salesmanMemberId ?? null,
          salesmanName: maskedHousingSalesmanName,
          helperMemberId: housing.helperMemberId ?? null,
          helperName: maskedHousingHelperName,
          butlerMemberId: housing.butlerMemberId ?? null,
          butlerName: housing.butler?.displayName ?? null,
          ownerFloorPrice: canSeeFloor && housing.ownerFloorPrice ? toMoneyStr(housing.ownerFloorPrice) : null,
        },
        performanceSummary: {
          takeoverCount: landlordContractsAll.length,
          takeoverAmount: canSeeTakeoverSummary ? toMoneyStr(takeoverAmountDec) : '***',
          leaseOutCount: tenantContractsAll.length,
          leaseOutAmount: canSeeLeaseOutSummary ? toMoneyStr(leaseOutAmountDec) : '***',
          takeover: {
            count: landlordContractsAll.length,
            totalRent: canSeeTakeoverSummary ? toMoneyStr(takeoverAmountDec) : '***',
            salesmanMemberId: housing.salesmanMemberId ?? null,
            salesmanName: maskedHousingSalesmanName,
            helperMemberId: housing.helperMemberId ?? null,
            helperName: maskedHousingHelperName,
          },
          leaseOut: {
            count: tenantContractsAll.length,
            totalRent: canSeeLeaseOutSummary ? toMoneyStr(leaseOutAmountDec) : '***',
            contracts: tenantContractsAll.map((tc) => ({
              contractId: tc.id,
              contractNo: tc.contractNo,
              salesmanMemberId: tc.salesmanMemberId,
              salesmanName: tc.salesman?.displayName
                ? canSeeContractTenantSalesman(tc)
                  ? tc.salesman.displayName
                  : maskPersonName(tc.salesman.displayName)
                : null,
              helperMemberId: tc.helperMemberId,
              helperName: tc.helper?.displayName
                ? canSeeContractTenantHelper(tc)
                  ? tc.helper.displayName
                  : maskPersonName(tc.helper.displayName)
                : null,
              rentPrice: canSeeContractTenantPrice(tc) ? toMoneyStr(tc.rentPrice) : '***',
            })),
          },
        },
        rooms: housing.rooms.map((r) => {
          const proj = projectRoomWithFieldMasking(
            { ...r, vacantDays: deriveRoomVacantDays(r, bundleVacantSinceMap, bundleVacantNow) },
            tenant,
          );
          const roomSelf = {
            isCreator: r.creatorMemberId === tenant.memberId,
            isSalesman: r.salesmanMemberId === tenant.memberId,
            isButler: r.butlerMemberId === tenant.memberId,
          };
          const canSeeRoomFloor =
            perms.viewHouseJoePrice &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'LANDLORD', 'purchasePrice', roomSelf);
          const canSeeRoomHelper =
            perms.viewTenantsHelperName &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'assistantName', roomSelf);
          const canSeeRoomSalesman =
            perms.viewTenantsSalesmanName &&
            canAccessCoreField(tenant, coreCtx, r.businessType, 'TENANT', 'salesmanName', roomSelf);
          return {
            ...proj,
            ownerFloorPrice: canSeeRoomFloor ? proj.ownerFloorPrice : null,
            salesmanName: r.salesman?.displayName
              ? canSeeRoomSalesman
                ? r.salesman.displayName
                : maskPersonName(r.salesman.displayName)
              : null,
            helperMemberId: r.helperMemberId ?? null,
            helperName: r.helper?.displayName
              ? canSeeRoomHelper
                ? r.helper.displayName
                : maskPersonName(r.helper.displayName)
              : null,
            butlerMemberId: housing.butlerMemberId ?? r.butlerMemberId ?? null,
            butlerName: housing.butler?.displayName ?? r.butler?.displayName ?? null,
            roomButlerMemberId: r.roomButlerMemberId ?? null,
            roomButlerName: r.roomButler?.displayName ?? null,
          };
        }),
        landlordContracts: contracts
          .filter((c) => c.rentType === 'LANDLORD_PAYABLE')
          .map((c) => ({
            id: c.id,
            contractNo: c.contractNo,
            counterpartyName: canSeeContractLandlordName(c)
              ? c.counterpartyNameSnapshot
              : maskPersonName(c.counterpartyNameSnapshot),
            contractStart: c.contractStart.toISOString().slice(0, 10),
            contractEnd: c.contractEnd.toISOString().slice(0, 10),
            rentPrice: canSeeContractLandlordPrice(c) ? toMoneyStr(c.rentPrice) : '***',
            contractStatus: c.contractStatus,
          })),
        otherPlans: bills
          .filter((b) => b.sourceType !== 'CONTRACT_CYCLE')
          .map((b) => {
            const maskBillAmount = !(b.tradeDirection === 'PAYABLE'
              ? canSeeBillPayableAmount(b)
              : b.tradeDirection === 'RECEIVABLE'
                ? canSeeBillReceivableAmount(b)
                : true);
            return {
              id: b.id,
              billCode: b.billCode,
              counterpartyName: formatBillName(b, () => canSeeBillCounterpartyNameBundle(b)),
              tradeDate: b.tradeDate.toISOString().slice(0, 10),
              receivableAmount: maskBillAmount ? '***' : toMoneyStr(b.receivableAmount),
              debtAmount: maskBillAmount ? '***' : toMoneyStr(b.debtAmount),
              billStatus: b.billStatus,
              summary: b.items[0]?.remark || b.billTerm || b.sourceType,
            };
          }),
        renewalRecords: contracts
          .filter((c) => c.contractNature === 'RENEWAL')
          .map((c) => {
            const isLandlord = c.rentType === 'LANDLORD_PAYABLE';
            const canSeeName = isLandlord ? canSeeContractLandlordName(c) : canSeeContractTenantName(c);
            const canSeePrice = isLandlord ? canSeeContractLandlordPrice(c) : canSeeContractTenantPrice(c);
            const canSeeNature = isLandlord ? true : canSeeContractTenantNature(c);
            const canSeeStart = isLandlord ? true : canSeeContractTenantStart(c);
            const canSeeEnd = isLandlord ? true : canSeeContractTenantEnd(c);
            return {
              id: c.id,
              roomNumber: c.roomId ? roomLabelMap.get(c.roomId) || '-' : '整套',
              contractNo: c.contractNo,
              contractNature: canSeeNature ? c.contractNature : '***',
              counterpartyName: canSeeName
                ? c.counterpartyNameSnapshot
                : maskPersonName(c.counterpartyNameSnapshot),
              contractStart: canSeeStart ? c.contractStart.toISOString().slice(0, 10) : '***',
              contractEnd: canSeeEnd ? c.contractEnd.toISOString().slice(0, 10) : '***',
              rentPrice: canSeePrice ? toMoneyStr(c.rentPrice) : '***',
              contractStatus: c.contractStatus,
            };
          }),
        renovationRecords: workOrders
          .filter((w) => w.kind === 'PATROL' || w.categoryCode === 'DECORATION')
          .map((w) => ({
            id: w.id,
            orderNo: w.orderNo,
            roomNumber: roomLabelMap.get(w.roomId) || '-',
            description: w.description,
            orderStatus: w.orderStatus,
            collectCost: redactMoney(w.collectCost, workOrderAmountVisible),
          })),
        tenantContracts: contracts
          .filter((c) => c.rentType === 'TENANT_RECEIVABLE')
          .map((c) => ({
            id: c.id,
            roomNumber: c.roomId ? roomLabelMap.get(c.roomId) || '-' : '整套',
            contractNo: c.contractNo,
            contractNature: canSeeContractTenantNature(c) ? c.contractNature : '***',
            counterpartyName: canSeeContractTenantName(c)
              ? c.counterpartyNameSnapshot
              : maskPersonName(c.counterpartyNameSnapshot),
            contractStart: canSeeContractTenantStart(c) ? c.contractStart.toISOString().slice(0, 10) : '***',
            contractEnd: canSeeContractTenantEnd(c) ? c.contractEnd.toISOString().slice(0, 10) : '***',
            giveDays: canSeeContractTenantGiveDays(c) ? c.giveDays : '***',
            freeRentDays: canSeeContractTenantGiveDays(c) ? c.freeRentDays : '***',
            rentPrice: canSeeContractTenantPrice(c) ? toMoneyStr(c.rentPrice) : '***',
            contractStatus: c.contractStatus,
          })),
        tenantBills: bills
          .filter(
            (b) =>
              b.tradeDirection === 'RECEIVABLE' ||
              (b.sourceType === 'DEPOSIT_EARNEST' && b.tradeDirection === 'PAYABLE'),
          )
          .map((b) => {
            const maskReceivableAmount =
              b.sourceType === 'DEPOSIT_EARNEST'
                ? !canSeeDepositEarnestBillAmountBundle(b)
                : !canSeeBillReceivableAmount(b);
            return {
              id: b.id,
              billCode: b.billCode,
              counterpartyName: formatBillName(b, () => canSeeTenantName),
              tradeDate: b.tradeDate.toISOString().slice(0, 10),
              receivableAmount: maskReceivableAmount ? '***' : toMoneyStr(b.receivableAmount),
              debtAmount: maskReceivableAmount ? '***' : toMoneyStr(b.debtAmount),
              billStatus: b.billStatus,
              summary: b.items[0]?.remark || b.billTerm || b.sourceType,
            };
          }),
        landlordBills: bills
          .filter((b) => b.tradeDirection === 'PAYABLE' && b.sourceType !== 'DEPOSIT_EARNEST')
          .map((b) => {
            const maskPayableAmount =
              b.sourceType === 'DEPOSIT_EARNEST'
                ? !canSeeDepositEarnestBillAmountBundle(b)
                : !canSeeBillPayableAmount(b);
            return {
              id: b.id,
              billCode: b.billCode,
              billTerm: b.billTerm,
              counterpartyName: formatBillName(b, () => canSeeLandlordName),
              tradeDate: b.tradeDate.toISOString().slice(0, 10),
              receivableAmount: maskPayableAmount ? '***' : toMoneyStr(b.receivableAmount),
              debtAmount: maskPayableAmount ? '***' : toMoneyStr(b.debtAmount),
              billStatus: b.billStatus,
              summary: b.items[0]?.remark || b.billTerm || b.sourceType,
            };
          }),
        arrearsBills: bills
          .filter((b) => toDecimal(b.debtAmount).gt(0) && ['PENDING', 'PARTIAL', 'OVERDUE'].includes(b.billStatus))
          .map((b) => {
            const maskBillAmount = !(b.tradeDirection === 'PAYABLE'
              ? canSeeBillPayableAmount(b)
              : b.tradeDirection === 'RECEIVABLE'
                ? canSeeBillReceivableAmount(b)
                : true);
            return {
              id: b.id,
              billCode: b.billCode,
              counterpartyName: formatBillName(b, () => canSeeBillCounterpartyNameBundle(b)),
              tradeDate: b.tradeDate.toISOString().slice(0, 10),
              debtAmount: maskBillAmount ? '***' : toMoneyStr(b.debtAmount),
              overdueDays: b.overdueDays,
              billStatus: b.billStatus,
            };
          }),
        flows: flows.map((f) => {
          const payableAllocs = f.allocations.filter((a) => a.bill.tradeDirection === 'PAYABLE');
          const receivableAllocs = f.allocations.filter((a) => a.bill.tradeDirection === 'RECEIVABLE');
          const isPayableFlow = f.tradeDirection === 'PAYABLE' || payableAllocs.length > 0;
          const isReceivableFlow = f.tradeDirection === 'RECEIVABLE' || receivableAllocs.length > 0;
          const canSeePayableFlow =
            !isPayableFlow ||
            (payableAllocs.length > 0
              ? payableAllocs.every((a) =>
                  canSeeBillPayableAmount({
                    tradeDirection: 'PAYABLE',
                    sourceType: a.bill.sourceType,
                    billTerm: a.bill.billTerm ?? null,
                    roomId: a.bill.roomId ?? null,
                    salesmanMemberId: a.bill.salesmanMemberId ?? null,
                    butlerMemberId: a.bill.butlerMemberId ?? null,
                  }),
                )
              : canSeeBillPayableAmount({
                  tradeDirection: 'PAYABLE',
                  sourceType: 'CONTRACT_CYCLE',
                  billTerm: null,
                  roomId: null,
                  salesmanMemberId: null,
                  butlerMemberId: null,
                }));
          const canSeeReceivableFlow =
            !isReceivableFlow ||
            (receivableAllocs.length > 0
              ? receivableAllocs.every((a) =>
                  canSeeBillReceivableAmount({
                    tradeDirection: 'RECEIVABLE',
                    sourceType: a.bill.sourceType,
                    billTerm: a.bill.billTerm ?? null,
                    roomId: a.bill.roomId ?? null,
                    salesmanMemberId: a.bill.salesmanMemberId ?? null,
                    butlerMemberId: a.bill.butlerMemberId ?? null,
                    items: a.bill.items ?? [],
                  }),
                )
              : canSeeBillReceivableAmount({
                  tradeDirection: 'RECEIVABLE',
                  sourceType: 'CONTRACT_CYCLE',
                  billTerm: null,
                  roomId: null,
                  salesmanMemberId: null,
                  butlerMemberId: null,
                  items: [],
                }));
          const canSeeFlowAmount = canSeePayableFlow && canSeeReceivableFlow;
          return {
            id: f.id,
            serialNumber: f.serialNumber,
            paymentMethodCode: f.paymentMethodCode,
            tradeAmount: canSeeFlowAmount ? toMoneyStr(f.tradeAmount) : '***',
            finalAuditStatus: f.finalAuditStatus,
            transactionAt: f.transactionAt.toISOString().slice(0, 16).replace('T', ' '),
          };
        }),
        deliveryAssets: deliveryAssets.map((d) => ({
          id: d.id,
          roomNumber: roomLabelMap.get(d.roomId) || '-',
          itemName: d.itemName,
          quantity: d.quantity,
          unitValue: d.unitValue ? toMoneyStr(d.unitValue) : '-',
          condition: d.condition,
          isVerified: d.isVerified,
        })),
        repairs: workOrders
          .filter((w) => w.kind === 'REPAIR')
          .map((w) => ({
            id: w.id,
            orderNo: w.orderNo,
            roomNumber: roomLabelMap.get(w.roomId) || '-',
            description: w.description,
            orderStatus: w.orderStatus,
            collectCost: redactMoney(w.collectCost, workOrderAmountVisible),
          })),
        cleanings: workOrders
          .filter((w) => w.kind === 'CLEANING')
          .map((w) => ({
            id: w.id,
            orderNo: w.orderNo,
            roomNumber: roomLabelMap.get(w.roomId) || '-',
            description: w.description,
            orderStatus: w.orderStatus,
            collectCost: redactMoney(w.collectCost, workOrderAmountVisible),
          })),
        patrols: patrolTasks.map((p) => ({
          id: p.id,
          taskNo: p.taskNo,
          roomAddress: p.roomAddress,
          inspectorName: p.inspectorName,
          scheduledDate: p.scheduledDate.toISOString().slice(0, 10),
          status: p.status,
          score: p.score,
          issueSummary: p.issueSummary,
        })),
        followUps: followUps.map((f) => ({
          id: f.id,
          roomNumber: roomLabelMap.get(f.roomId) || '-',
          followType: f.followType,
          content: f.content,
          authorName: f.authorName,
          createdAt: f.createdAt.toISOString().slice(0, 16).replace('T', ' '),
        })),
        memos: memos.map((m) => ({
          id: m.id,
          roomNumber: roomLabelMap.get(m.roomId) || '-',
          title: m.title,
          remindAt: m.remindAt.toISOString().slice(0, 16).replace('T', ' '),
          priority: m.priority,
          isCompleted: m.isCompleted,
        })),
        auditLogs: auditLogs.map((l) => ({
          id: l.id,
          actionCode: l.actionCode,
          deltaAmount: l.deltaAmount ? toMoneyStr(l.deltaAmount) : null,
          createdAt: l.createdAt.toISOString().slice(0, 16).replace('T', ' '),
        })),
      };
    });
  }

  /**
   * QFT 18-column Room Export (.xlsx)
   */
  async exportRoomsXlsx(tenant: TenantContext, filters: Parameters<PropertyService['listRooms']>[1]) {
    const { items } = await this.listRooms(tenant, filters, 1, 500);
    const bizMap: Record<string, string> = { JOINT: '合租', WHOLE: '整租', CENTRALIZED: '集中式' };
    const stateMap: Record<string, string> = { VACANT: '未租/空置', RESERVED: '已下定', LEASED: '已出租', EXPIRED: '已到期' };
    const headers = [
      '房源编号',
      '门店',
      '小区项目',
      '门牌号',
      '房间号',
      '业态',
      '主出租态',
      '定价(元)',
      '底价(元)',
      '收房底价(元)',
      '套内面积(㎡)',
      '朝向',
      '楼层',
      '房型',
      '租客姓名',
      '租客电话',
      // 在租合同月租 / 押金。这两列与底栏「总租客租金 / 总租客押金」同源，
      // 未授权时由 `listRooms` 的脱敏投影给出 `'***'`（`activeLeasePrice` / 合同押金为 null），
      // 导出不会绕过字段权限。
      '出房价格(元)',
      '押金(元)',
      '空置天数',
      '水电欠费天数',
    ];
    const rows = items.map((r) => [
      r.houseCode,
      r.storeName ?? '',
      r.communityName ?? '',
      r.doorNumber ?? '',
      r.roomNumber,
      bizMap[r.businessType] ?? r.businessType,
      stateMap[r.leaseState] ?? r.leaseState,
      r.pricingAmount,
      r.lowPriceAmount ?? '',
      r.ownerFloorPrice ?? REDACTED_MONEY,
      r.insideAreaSqm ?? '',
      r.orientation ?? '',
      r.floorNumber ?? '',
      r.roomTypeName ?? '',
      r.activeTenantNameMasked ?? '',
      r.activeTenantPhoneMasked ?? '',
      // 与列表单元格同一个判定：无 `viewLeasePrice` / 核心字段时投影已是 null。
      r.activeLeasePrice ?? (r.activeContractId ? REDACTED_MONEY : ''),
      r.activeContractDeposit ?? (r.activeContractId ? REDACTED_MONEY : ''),
      r.vacantDays ?? '-',
      r.wegArrearsDays ?? 0,
    ]);
    return buildQftExcelBuffer(headers, rows, '房源房间明细表');
  }

  /**
   * QFT Room Batch Import from Excel/CSV (.xlsx/.csv)
   */
  async importRoomsFromExcel(tenant: TenantContext, dataBase64: string) {
    const parsed = parseUploadedExcelRows(dataBase64, 500);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const [stores, communities, ledger] = await Promise.all([
        tx.storeFront.findMany({ orderBy: { createdAt: 'asc' } }),
        tx.propertyCommunity.findMany({ where: { deletedAt: null }, orderBy: { createdAt: 'asc' } }),
        tx.tenantQuotaLedger.findUnique({
          where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
        }),
      ]);

      const defaultStore = stores.find((s) => s.id === defaultWorkStoreId(tenant)) ?? stores[0];
      const defaultCommunity = communities[0];
      if (!defaultStore || !defaultCommunity) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '企业缺少可用门店或小区字典，请先完成基础档案配置',
        );
      }

      const bizRevMap: Record<string, 'JOINT' | 'WHOLE' | 'CENTRALIZED'> = {
        合租: 'JOINT',
        JOINT: 'JOINT',
        整租: 'WHOLE',
        WHOLE: 'WHOLE',
        集中: 'CENTRALIZED',
        集中式: 'CENTRALIZED',
        CENTRALIZED: 'CENTRALIZED',
      };

      const existingCount = parsed.rows.length;
      if (ledger && ledger.usedAmount + ledger.reservedAmount + existingCount > ledger.totalPurchased) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.QUOTA_EXCEEDED,
          `导入 ${existingCount} 间房源将超出企业 ROOM_COUNT 剩余配额`,
        );
      }

      let importedCount = 0;
      const skippedRows: Array<{ rowNo: number; reason: string }> = [];

      for (const row of parsed.rows) {
        const v = row.values;
        const doorNumber = (v['门牌号'] || v['门牌'] || '').trim();
        const priceRaw = (v['定价(元)'] || v['定价'] || v['挂牌月租'] || '').trim();
        if (!doorNumber || !priceRaw || Number.isNaN(Number(priceRaw))) {
          skippedRows.push({ rowNo: row.rowNo, reason: '缺少门牌号或有效定价' });
          continue;
        }
        const storeName = (v['门店'] || '').trim();
        const commName = (v['小区项目'] || v['小区'] || '').trim();
        const matchedStore = stores.find((s) => s.storeName === storeName) ?? defaultStore;
        assertStoreIdInTenantScope(tenant, matchedStore.id, '无权向目标门店导入房源');
        const matchedComm = communities.find((c) => c.communityName === commName) ?? defaultCommunity;
        const bizRaw = (v['业态'] || '整租').trim();
        const businessType = bizRevMap[bizRaw] ?? 'WHOLE';
        const houseCode = (v['房源编号'] || '').trim() || `IMP-${Date.now().toString().slice(-6)}-${row.rowNo}`;
        const roomNumber = (v['房间号'] || '').trim() || (businessType === 'WHOLE' ? '整套' : 'A卧');
        const pricingAmount = toMoneyStr(priceRaw);
        const ownerFloorRaw = (v['收房底价(元)'] || v['收房底价'] || '').trim();
        const ownerFloorPrice = ownerFloorRaw && !Number.isNaN(Number(ownerFloorRaw)) && !ownerFloorRaw.includes('*')
          ? toMoneyStr(ownerFloorRaw)
          : null;

        let housing = await tx.housing.findFirst({ where: { houseCode, deletedAt: null } });
        if (housing) {
          await assertHousingOperationalInScope(tx as unknown as Prisma.TransactionClient, tenant, housing.id);
        } else {
          if (businessType === 'CENTRALIZED') {
            assertFocusAddHousingPermission(tenant);
          }
          housing = await tx.housing.create({
            data: {
              companyId: tenant.companyId,
              storeId: matchedStore.id,
              groupId: tenant.groupId,
              communityId: matchedComm.id,
              businessType,
              houseCode,
              doorNumber,
              ownerFloorPrice,
              salesmanMemberId: tenant.memberId,
              butlerMemberId: null,
              takeoverAuditStatus: 'APPROVED',
            },
          });
        }

        const dupRoom = await tx.room.findFirst({ where: { housingId: housing.id, roomNumber, deletedAt: null } });
        if (dupRoom) {
          skippedRows.push({ rowNo: row.rowNo, reason: `房号 ${houseCode} ${roomNumber} 已存在` });
          continue;
        }

        await tx.room.create({
          data: {
            companyId: tenant.companyId,
            housingId: housing.id,
            storeId: matchedStore.id,
            groupId: tenant.groupId,
            businessType,
            houseCode,
            roomNumber,
            orientation: (v['朝向'] || '').trim() || null,
            floorNumber: v['楼层'] && Number.isFinite(Number(v['楼层'])) ? Math.floor(Number(v['楼层'])) : null,
            insideAreaSqm: v['套内面积(㎡)'] && Number.isFinite(Number(v['套内面积(㎡)'])) ? toMoneyStr(v['套内面积(㎡)']) : null,
            roomTypeName: (v['房型'] || '').trim() || null,
            pricingAmount,
            ownerFloorPrice,
            salesmanMemberId: tenant.memberId,
            butlerMemberId: null,
          },
        });
        importedCount += 1;
      }

      if (ledger && importedCount > 0) {
        const updatedLedger = await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: { increment: importedCount }, version: { increment: 1 } },
        });
        await tx.tenantQuotaTransaction.create({
          data: {
            companyId: tenant.companyId,
            ledgerId: ledger.id,
            quotaType: 'ROOM_COUNT',
            delta: -importedCount,
            balanceAfter: Math.max(0, updatedLedger.totalPurchased - updatedLedger.usedAmount - updatedLedger.reservedAmount),
            bizRefType: 'RoomExcelImport',
            operatorMemberId: tenant.memberId,
            remark: `Excel 批量导入新增 ${importedCount} 间房源`,
          },
        });
      }

      if (importedCount > 0) {
        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'Room',
          entityId: tenant.companyId,
          actionCode: 'ROOMS_EXCEL_IMPORT',
          actorMemberId: tenant.memberId,
          requestId: tenant.requestId,
          afterState: { importedCount, skippedCount: skippedRows.length },
        });
      }

      return { importedCount, skippedCount: skippedRows.length, skippedRows };
    });
  }

  /** 全房通复刻 PR5：房间详情弹窗只读聚合（基于 profile，不改库） */
  async getQftRoomDetailModal(tenant: TenantContext, roomId: string) {
    const profile = await this.getRoomProfile(tenant, roomId);
    const roomLeaseFlags = await this.prisma.withTenant(tenant.companyId, async (tx) =>
      tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        select: { activeContractId: true, treatRenewal: true },
      }),
    );
    const activeContractId = roomLeaseFlags?.activeContractId ?? null;
    type BillMeta = {
      billPeriodStart: Date | null;
      billPeriodEnd: Date | null;
      lateFeeAmount: unknown;
      sourceType: string;
      items: Array<{
        level2Code: string | null;
        remark: string | null;
        amount: Prisma.Decimal;
        arrearsCarryMoney: Prisma.Decimal;
        feeSubject: { subjectName: string | null } | null;
      }>;
    };
    const billMetaMap = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const ids = profile.tenantBills.map((b) => b.id);
      if (ids.length === 0) return new Map<string, BillMeta>();
      const rows = await tx.financeBill.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          billPeriodStart: true,
          billPeriodEnd: true,
          lateFeeAmount: true,
          sourceType: true,
          items: {
            select: {
              level2Code: true,
              remark: true,
              amount: true,
              arrearsCarryMoney: true,
              feeSubject: { select: { subjectName: true } },
            },
          },
        },
      });
      return new Map(rows.map((row) => [row.id, row]));
    });

    const r = profile.room;
    const buildingRaw = (r.building ?? '').trim();
    const buildingLabel = buildingRaw ? (buildingRaw.endsWith('栋') ? buildingRaw : `${buildingRaw}栋`) : '';
    const doorPart = r.doorNumber || r.houseCode;
    const roomPart = r.roomNumber && r.businessType !== 'WHOLE' ? r.roomNumber.replace(/^[-\s]+/, '') : '';
    const modalTitle = `${r.communityName || ''}${buildingLabel}${doorPart}${roomPart}`;

    const activeTenant = activeContractId
      ? profile.contracts.find((c) => c.id === activeContractId) ?? null
      : null;
    const tenantContract =
      activeTenant?.rentType === 'TENANT_RECEIVABLE' &&
      activeTenant.contractStatus !== 'SETTLED_CLOSED' &&
      activeTenant.contractStatus !== 'TERMINATED'
        ? { id: activeTenant.id, contractStatus: activeTenant.contractStatus }
        : null;

    const tenantBills = profile.tenantBills.map((b) => {
      const meta = billMetaMap.get(b.id);
      const maskAmounts = b.receivableAmount === '***';
      const isPayable = b.tradeDirection === 'PAYABLE';
      const itemSlices =
        meta?.items.map((it) => ({
          level2Code: it.level2Code,
          remark: it.remark,
          subjectName: it.feeSubject?.subjectName ?? null,
          amount: subMoney(it.amount, it.arrearsCarryMoney),
        })) ?? [];
      const split = isPayable
        ? { rent: '0.00', deposit: '0.00', other: '0.00' }
        : splitReceivableBillAmounts(
            { sourceType: meta?.sourceType ?? b.sourceType, items: itemSlices },
            maskAmounts,
          );
      const overdueFee = maskAmounts
        ? '***'
        : meta?.lateFeeAmount
          ? toMoneyStr(meta.lateFeeAmount)
          : '0.00';
      const payableAmount = isPayable ? b.receivableAmount : '0.00';
      return {
        id: b.id,
        tradeDirection: b.tradeDirection,
        paymentIndex: b.billTerm || '—',
        receivableDate: b.tradeDate,
        validityPeriod: meta
          ? formatBillValidityPeriod(meta.billPeriodStart, meta.billPeriodEnd)
          : '—',
        rentReceivable: split.rent,
        depositReceivable: split.deposit,
        otherReceivable: split.other,
        overdueFee: isPayable ? '0.00' : overdueFee,
        receivableAmount: isPayable ? '0.00' : b.receivableAmount,
        payableAmount,
        collectionStatus: isPayable
          ? payableCollectionStatusLabel(b.billStatus, b.debtAmount)
          : collectionStatusLabel(b.billStatus, b.debtAmount),
        receivedAmount: isPayable ? '0.00' : b.realAmount,
        paidAmount: isPayable ? b.realAmount : '0.00',
        collectionTrail: '—',
        billStatus: b.billStatus,
        isOverdue: b.isOverdue,
      };
    });

    const billSummary = tenantBills.reduce(
      (acc, row) => {
        if (isBillExcludedFromSummary(row.billStatus)) return acc;
        if (row.tradeDirection === 'PAYABLE') return acc;
        if (row.receivableAmount === '***') {
          acc.masked = true;
          return acc;
        }
        acc.totalReceivable = addMoney(acc.totalReceivable, row.receivableAmount);
        acc.totalReceived = addMoney(acc.totalReceived, row.receivedAmount);
        acc.totalUnreceived = addMoney(
          acc.totalUnreceived,
          toMoneyStr(Math.max(Number(row.receivableAmount) - Number(row.receivedAmount), 0)),
        );
        acc.rent = addMoney(acc.rent, row.rentReceivable);
        acc.deposit = addMoney(acc.deposit, row.depositReceivable);
        acc.other = addMoney(acc.other, row.otherReceivable);
        return acc;
      },
      {
        totalReceivable: '0.00',
        totalReceived: '0.00',
        totalUnreceived: '0.00',
        rent: '0.00',
        deposit: '0.00',
        other: '0.00',
        masked: false,
      },
    );

    const followUps = profile.followUps.map((f) => ({
      id: f.id,
      followedAt: f.createdAt,
      followerName: f.authorName,
      followTarget: '房间',
      followMatter: f.followType,
      remark: f.content,
      followResult: '—',
      audio: f.audioUrl ? '已上传' : '—',
      image: Array.isArray(f.imageUrls) && f.imageUrls.length > 0 ? `已上传 ${f.imageUrls.length} 张` : '—',
    }));

    const memos = profile.memos.map((m) => ({
      id: m.id,
      registeredAt: m.createdAt,
      memoTarget: m.title,
      memoContent: m.content || m.title,
      registrarName: m.creatorName,
      status: m.isCompleted ? '已完成' : '待处理',
      isCompleted: m.isCompleted,
    }));

    const butlerName = r.roomButlerName || r.butlerName || '—';
    const nextRentDate =
      [...tenantBills]
        .filter(
          (b) =>
            !isBillExcludedFromSummary(b.billStatus) &&
            b.rentReceivable !== '0.00' &&
            b.collectionStatus === '未收',
        )
        .sort((a, b) => a.receivableDate.localeCompare(b.receivableDate))[0]?.receivableDate ?? '—';

    return {
      modalTitle,
      roomId: r.id,
      storeId: r.storeId,
      businessType: r.businessType,
      leaseState: r.leaseState,
      tenantIntent: {
        treatCheckOut: Boolean(r.treatCheckOut),
        treatSublease: Boolean(r.treatSublease),
        treatBarter: Boolean(r.treatBarter),
        treatRenew: Boolean(roomLeaseFlags?.treatRenewal),
      },
      roomInfo: {
        tenantContract,
        basic: {
          propertyAddress: r.address || r.communityName || '—',
          doorNumber: r.doorNumber || r.houseCode,
          huxing: r.huxing || profile.landlordInfo.huxing || '—',
          buildingArea: profile.landlordInfo.totalAreaSqm ? `${profile.landlordInfo.totalAreaSqm} m²` : '—',
          roomType: r.roomTypeName || '—',
          storeName: r.storeName || '—',
          contractEnd: activeTenant?.contractEnd || '—',
          butlerName,
        },
        tenant: {
          tenantNature: activeTenant?.tenantNature ?? '-',
          tenantName: activeTenant
            ? activeTenant.counterpartyName || r.activeTenantNameMasked || '—'
            : '—',
          idCard: '—',
          phone: activeTenant
            ? r.activeTenantPhoneMasked || activeTenant.counterpartyPhoneMasked || '—'
            : '—',
          otherPhone: '—',
          channelSource: '—',
          salesmanName: r.activeSalesmanName || r.salesmanName || '—',
          helperName: r.activeHelperName || r.helperName || '—',
          tenantAddress: '—',
          creatorName: '—',
          createdAt: activeTenant?.contractStart || '—',
          payeeName: '—',
          bankAccount: '—',
          bankName: '—',
        },
        billReminder: {
          nextRentCollectionDate: nextRentDate,
        },
        lease: activeTenant
          ? {
              startDate: activeTenant.contractStart,
              leaseTerm: '—',
              paymentMethod: '—',
              endDate: activeTenant.contractEnd,
              rentPrice: activeTenant.rentPrice,
              depositMoney: activeTenant.depositMoney,
              prepayDays: '—',
              contractNature: activeTenant.contractNature,
              postponeDays: activeTenant.giveDays ?? '—',
              incrementTerms: '—',
            }
          : null,
        remark: '—',
        internalRemark: '—',
      },
      tenantBills,
      billToolbarSummary: billSummary.masked
        ? null
        : {
            totalReceivable: billSummary.totalReceivable,
            deposit: billSummary.deposit,
            rent: billSummary.rent,
            other: billSummary.other,
            unreceived: billSummary.totalUnreceived,
            received: billSummary.totalReceived,
          },
      followUps,
      memos,
      depositBills: profile.depositBills,
      contracts: profile.contracts.filter((c) => c.contractType !== 'PAPER_ARCHIVE'),
      rightRail: {
        photoCount: profile.media.photos.length,
        videoCount: profile.media.videos.length,
        docCount: profile.media.docs.length,
        earnestLabel: profile.hardwareFlags.hasActiveDeposit ? '有定金' : '未设置',
        pricingAmount: r.pricingAmount,
        checkoutLabel: r.treatCheckOut ? '待退' : '—',
        lockLabel: profile.hardwareFlags.hasLock ? '已安装' : '未安装',
        coldWaterLabel: profile.hardwareFlags.hasColdWater ? '已安装' : '未安装',
        hotWaterLabel: profile.hardwareFlags.hasHotWater ? '已安装' : '未安装',
        landlordLabel: profile.landlordInfo.landlordContract ? '已设置' : '未设置',
        media: profile.media,
        landlordInfo: profile.landlordInfo,
        smartDevices: profile.smartDevices,
      },
      tabCounts: {
        tenant_bills: profile.tenantBills.length,
        other_plans: profile.otherPlans.length,
        finance_flows: profile.financeFlows.length,
        arrears: profile.arrearsBills.length,
        checkout_exchange: profile.checkoutExchangeRecords.length,
        sublease: profile.subleaseRecords.length,
        renewal: profile.renewalRecords.length,
        follow_ups: profile.followUps.length,
        item_changes: profile.goodsWorkOrders?.length ?? 0,
        decoration_record: profile.decorateReports?.length ?? 0,
        deposits: profile.depositBills.length,
        memos: profile.memos.length,
        repairs: profile.repairOrders.length,
        cleanings: profile.cleaningOrders.length,
        coupons: profile.coupons.length,
        audit_logs: profile.auditLogs.length,
        contracts: profile.contracts.filter((c) => c.contractType !== 'PAPER_ARCHIVE').length,
        viewings: profile.viewings.length,
        meters: profile.meterRecords.length,
      },
      placeholderTabs: [
        'other_plans',
        'finance_flows',
        'arrears',
        'checkout_exchange',
        'sublease',
        'renewal',
        'item_changes',
        'decoration_record',
        'repairs',
        'cleanings',
        'coupons',
        'audit_logs',
        'viewings',
        'meters',
        'settings',
      ],
    };
  }
}

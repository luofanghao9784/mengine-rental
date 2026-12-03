import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AUTH_CODES, ERROR_CODES } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { encryptPii, isInPowerProtectionWindow, toDecimal, toMoneyStr, toRateStr } from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import {
  assertHousingOperationalInScope,
  assertRoomOperationalInScope,
  assertStoreIdInTenantScope,
  buildPrimaryHousingOperationalScopeWhere,
  buildPrimaryRoomOperationalScopeWhere,
  isUnrestrictedScope,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { defaultWorkStoreId, workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { carriedBillItemWhere } from '../finance/bill-balance';
import { IotGatewayRegistry } from './iot-gateway.adapter';

type NotifyRole = 'BUTLER' | 'IN_SALESMAN' | 'OUT_SALESMAN';
type CanonicalIotType =
  | 'SMART_LOCK'
  | 'ELECTRICITY_METER'
  | 'COLD_WATER_METER'
  | 'HOT_WATER_METER'
  | 'GATEWAY_COLLECTOR'
  | 'GAS_METER';

const VALID_NOTIFY_ROLES = new Set<NotifyRole>(['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN']);

const UNIFIED_DEVICE_TYPE_MAP: Record<string, CanonicalIotType> = {
  LOCK: 'SMART_LOCK',
  SMART_LOCK: 'SMART_LOCK',
  ELECTRIC_METER: 'ELECTRICITY_METER',
  ELECTRICITY_METER: 'ELECTRICITY_METER',
  COLD_WATER_METER: 'COLD_WATER_METER',
  HOT_WATER_METER: 'HOT_WATER_METER',
  GATEWAY_COLLECTOR: 'GATEWAY_COLLECTOR',
  GAS_METER: 'GAS_METER',
};

/**
 * 电表低电量 / 水表低水量沿用改前汇总：预付费且剩余量不超过 20。
 * 全房通阈值待与全房通核对，不要在这里另猜一个数。
 */
export const LOW_SURPLUS_QUANTITY_MAX_PENDING_REVIEW = 20;

/**
 * 门锁电量预警百分比。待与全房通核对。
 * 列表筛选沿用设备上的 lowBatteryFlag，本常量保持空，不猜百分比。
 */
export const LOCK_LOW_BATTERY_THRESHOLD_PENDING: null = null;

/** 房态图和工作台只把这个枚举当门锁。采集器 GATEWAY_COLLECTOR 不是门锁。 */
export const ROOM_MAP_LOCK_DEVICE_TYPE = 'SMART_LOCK' as const;

export function countsAsRoomMapLock(deviceType: string): boolean {
  return deviceType === ROOM_MAP_LOCK_DEVICE_TYPE;
}

const QFT_BUSINESS_TYPES = new Set(['WHOLE', 'JOINT', 'CENTRALIZED']);

export interface QftDeviceListFilters {
  deviceType?: string;
  abnormalOnly?: boolean;
  brandNo?: string;
  storeId?: string;
  keyword?: string;
  relayState?: number;
  onlineState?: number;
  butlerMemberId?: string;
  butlerKeyword?: string;
  businessType?: string;
  building?: string;
  unitName?: string;
  propertyKeyword?: string;
  roomId?: string;
  lowBattery?: boolean;
  lowSurplus?: boolean;
  linkState?: 'LINKED' | 'UNLINKED';
  sort?: 'battery';
  sortOrder?: 'asc' | 'desc';
  /**
   * 只由统一列表传入。缺省时数据范围与改前 listDevices 相同。
   * SELF 业务员在统一列表里只看自己担任管家的设备。
   */
  restrictSelfToDeviceButler?: boolean;
}

/** 改前统一列表已有的筛选。新增参数缺省时，条件必须与这里一致。 */
export function legacyDeviceListClauses(filters: {
  deviceType?: string;
  abnormalOnly?: boolean;
  brandNo?: string;
  relayState?: number;
  keyword?: string;
}, showHousing = true): Prisma.SmartDeviceWhereInput[] {
  const clauses: Prisma.SmartDeviceWhereInput[] = [];
  if (filters.deviceType) clauses.push({ deviceType: filters.deviceType as Prisma.EnumIotDeviceTypeFilter });
  if (filters.brandNo) clauses.push({ brandNo: filters.brandNo });
  if (filters.relayState === 0 || filters.relayState === 1) clauses.push({ relayState: filters.relayState });
  if (filters.abnormalOnly) {
    clauses.push({ OR: [{ abnormalCode: { not: null } }, { onlineState: 0 }, { lowBatteryFlag: true }] });
  }
  const trimmedKw = filters.keyword?.trim();
  if (trimmedKw) {
    clauses.push({
      OR: [
        { deviceSerialNo: { contains: trimmedKw, mode: 'insensitive' } },
        { deviceName: { contains: trimmedKw, mode: 'insensitive' } },
        ...(showHousing ? [
          { room: { houseCode: { contains: trimmedKw, mode: 'insensitive' as const } } },
          { room: { roomNumber: { contains: trimmedKw, mode: 'insensitive' as const } } },
          { housing: { doorNumber: { contains: trimmedKw, mode: 'insensitive' as const } } },
          { housing: { community: { communityName: { contains: trimmedKw, mode: 'insensitive' as const } } } },
        ] : []),
      ],
    });
  }
  return clauses;
}

/** 在改前条件之后追加全房通筛选。新参数为空时不增加任何条件。关联状态不在这里，避免误伤门锁查询。 */
export function qftDeviceListClauses(filters: QftDeviceListFilters, showHousing = true): Prisma.SmartDeviceWhereInput[] {
  const clauses = legacyDeviceListClauses(filters, showHousing);
  if (filters.onlineState === 0 || filters.onlineState === 1) clauses.push({ onlineState: filters.onlineState });
  if (filters.butlerMemberId) clauses.push({ butlerMemberId: filters.butlerMemberId });
  const butlerKeyword = filters.butlerKeyword?.trim();
  if (butlerKeyword) {
    clauses.push({ butler: { displayName: { contains: butlerKeyword, mode: 'insensitive' } } });
  }
  if (filters.businessType && QFT_BUSINESS_TYPES.has(filters.businessType)) {
    const businessType = filters.businessType as Prisma.EnumBusinessTypeFilter;
    clauses.push({ OR: [{ room: { businessType } }, { housing: { businessType } }] });
  }
  if (showHousing) {
    const building = filters.building?.trim();
    if (building) clauses.push({ housing: { building } });
    const unitName = filters.unitName?.trim();
    if (unitName) clauses.push({ housing: { unitName } });
    const propertyKeyword = filters.propertyKeyword?.trim();
    if (propertyKeyword) {
      clauses.push({
        housing: { community: { communityName: { contains: propertyKeyword, mode: 'insensitive' } } },
      });
    }
    if (filters.roomId) clauses.push({ roomId: filters.roomId });
  }
  if (filters.lowBattery === true) clauses.push({ lowBatteryFlag: true });
  if (filters.lowSurplus === true) {
    clauses.push({
      payModel: 'PREPAID',
      surplusQuantity: { lte: LOW_SURPLUS_QUANTITY_MAX_PENDING_REVIEW },
    });
  }
  return clauses;
}

/** 药丸计数要保留各状态的人数，所以汇总去掉状态药丸本身，其它筛选仍生效。 */
export function stripStatusPillFilters(filters: QftDeviceListFilters): QftDeviceListFilters {
  return {
    ...filters,
    onlineState: undefined,
    relayState: undefined,
    lowBattery: undefined,
    lowSurplus: undefined,
    linkState: undefined,
  };
}

function canSeeBoundHousing(tenant: TenantContext): boolean {
  return tenant.isSuperManager || tenant.authCodes.includes(AUTH_CODES.LEASE_HOUSING_VIEW);
}

function normalizeNotifyRoles(raw: unknown): NotifyRole[] {
  if (!Array.isArray(raw)) return ['BUTLER'];
  const dedup = Array.from(new Set(raw.filter((r): r is NotifyRole => typeof r === 'string' && VALID_NOTIFY_ROLES.has(r as NotifyRole))));
  return dedup.length > 0 ? dedup : ['BUTLER'];
}

@Injectable()
export class IotService {
  private readonly gatewayRegistry = new IotGatewayRegistry();

  constructor(private readonly prisma: TenantPrismaService) {}

  private buildSmartDeviceScopeWhere(tenant: TenantContext): Prisma.SmartDeviceWhereInput {
    return { AND: [workStoreWhere(tenant), this.buildSmartDeviceScopeConditions(tenant)] };
  }

  private buildSmartDeviceScopeConditions(tenant: TenantContext): Prisma.SmartDeviceWhereInput {
    if (isUnrestrictedScope(tenant)) return {};
    if (tenant.dataRange === 'SELF' || tenant.dataRange === 'GROUP' || tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return {
        OR: [
          { room: buildPrimaryRoomOperationalScopeWhere(tenant) },
          { housing: buildPrimaryHousingOperationalScopeWhere(tenant) },
          { butlerMemberId: tenant.memberId },
        ],
      };
    }
    const allowedStores = resolveAllowedStoreIds(tenant)!;
    const storeFilter: Prisma.StringNullableFilter<'SmartDevice'> =
      allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };
    return {
      OR: [
        { storeId: storeFilter },
        { room: { storeId: allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores }, deletedAt: null } },
        { housing: { storeId: allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores }, deletedAt: null } },
      ],
    };
  }

  private async assertDeviceInScope(tx: Prisma.TransactionClient, tenant: TenantContext, deviceId: string): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = this.buildSmartDeviceScopeWhere(tenant);
    const found = await tx.smartDevice.findFirst({
      where: { AND: [scopeWhere, { id: deviceId }] },
      select: { id: true },
    });
    if (!found) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Smart device not found');
    }
  }

  private async insertMeterRecordInTx(
    tx: Prisma.TransactionClient,
    params: {
      companyId: string;
      deviceId: string;
      roomId?: string | null;
      eventType: string;
      quantityDelta?: string | null;
      readingAfter?: string | null;
      amountYuan?: string | null;
      operatorMemberId?: string | null;
      operatorName?: string | null;
      remark?: string | null;
    },
  ) {
    return tx.iotMeterRecord.create({
      data: {
        companyId: params.companyId,
        deviceId: params.deviceId,
        roomId: params.roomId ?? null,
        eventType: params.eventType,
        quantityDelta: params.quantityDelta ?? null,
        readingAfter: params.readingAfter ?? null,
        amountYuan: params.amountYuan ?? null,
        operatorMemberId: params.operatorMemberId ?? null,
        operatorName: params.operatorName ?? null,
        remark: params.remark ?? null,
      },
    });
  }

  async listBrands() {
    return this.prisma.runtime.platformIotBrand.findMany({
      where: { isActive: true },
      orderBy: { brandNo: 'asc' },
    });
  }

  async listVendorAccounts(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const rows = await tx.iotVendorAccount.findMany({
        include: { brand: { select: { brandName: true, adapterKey: true, supportedDeviceTypes: true } } },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((a) => ({
        id: a.id,
        brandId: a.brandId,
        brandNo: a.brandNo,
        brandName: a.brand.brandName,
        adapterKey: a.brand.adapterKey,
        supportedDeviceTypes: a.brand.supportedDeviceTypes,
        accountAlias: a.accountAlias,
        applicableStoreIds: a.applicableStoreIds,
        authStatus: a.authStatus,
        gatewayMode: this.gatewayRegistry.resolveAdapter(a.brand.adapterKey).resolveMode(),
        createdAt: a.createdAt.toISOString(),
      }));
    });
  }

  async createVendorAccount(
    companyId: string,
    input: {
      brandNo: string;
      accountAlias: string;
      credentialPlaceholder: string;
      applicableStoreIds: string[];
    },
  ) {
    const brand = await this.prisma.runtime.platformIotBrand.findUnique({ where: { brandNo: input.brandNo } });
    if (!brand) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `Unknown IoT brandNo ${input.brandNo}`);
    }

    return this.prisma.withTenant(companyId, async (tx) => {
      const created = await tx.iotVendorAccount.create({
        data: {
          companyId,
          brandId: brand.id,
          brandNo: brand.brandNo,
          accountAlias: input.accountAlias,
          encryptedCredentials: encryptPii(input.credentialPlaceholder),
          applicableStoreIds: input.applicableStoreIds,
          authStatus: 'ACTIVE',
        },
        include: { brand: { select: { brandName: true } } },
      });
      return {
        id: created.id,
        brandNo: created.brandNo,
        brandName: created.brand.brandName,
        accountAlias: created.accountAlias,
        authStatus: created.authStatus,
      };
    });
  }

  async getDeviceSummary(tenant: TenantContext, deviceType?: string, storeId?: string, listFilters?: QftDeviceListFilters) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildSmartDeviceScopeWhere(tenant);
      const andFilters: Prisma.SmartDeviceWhereInput[] = [
        workStoreWhere(tenant, storeId),
        scopeWhere,
        ...(deviceType ? [{ deviceType: deviceType as Prisma.EnumIotDeviceTypeFilter }] : []),
      ];
      if (listFilters) {
        andFilters.push(...qftDeviceListClauses(stripStatusPillFilters(listFilters), canSeeBoundHousing(tenant)));
        if (listFilters.restrictSelfToDeviceButler && tenant.dataRange === 'SELF') {
          andFilters.push({ butlerMemberId: tenant.memberId });
        }
      }
      const devices = await tx.smartDevice.findMany({
        where: { AND: andFilters },
        select: {
          deviceType: true,
          roomId: true,
          onlineState: true,
          relayState: true,
          lowBatteryFlag: true,
          abnormalCode: true,
          payModel: true,
          surplusQuantity: true,
        },
      });
      const allDevices = deviceType
        ? await tx.smartDevice.findMany({
            where: scopeWhere,
            select: { deviceType: true, abnormalCode: true, lowBatteryFlag: true },
          })
        : devices;

      const abnormalByType = { lock: 0, electricity: 0, water: 0 };
      for (const d of allDevices) {
        if (!d.abnormalCode && !d.lowBatteryFlag) continue;
        if (countsAsRoomMapLock(d.deviceType)) abnormalByType.lock += 1;
        else if (d.deviceType === 'ELECTRICITY_METER') abnormalByType.electricity += 1;
        else if (d.deviceType === 'COLD_WATER_METER' || d.deviceType === 'HOT_WATER_METER') abnormalByType.water += 1;
      }

      const collectors = devices.filter((d) => d.deviceType === 'GATEWAY_COLLECTOR');
      let linkedTotal = 0;
      let unlinkedTotal = 0;
      if (collectors.length > 0) {
        const visibilityWhere = this.deviceVisibilityWhere(scopeWhere, tenant, listFilters?.restrictSelfToDeviceButler);
        const counts = await this.siblingCountsByRoom(
          tx,
          visibilityWhere,
          collectors.flatMap((d) => (d.roomId ? [d.roomId] : [])),
        );
        for (const collector of collectors) {
          const linked = collector.roomId ? (counts.get(collector.roomId) ?? 0) > 0 : false;
          if (linked) linkedTotal += 1;
          else unlinkedTotal += 1;
        }
      }

      return {
        total: devices.length,
        onlineTotal: devices.filter((d) => d.onlineState === 1).length,
        offlineTotal: devices.filter((d) => d.onlineState === 0).length,
        onTotal: devices.filter((d) => d.relayState === 1).length,
        offTotal: devices.filter((d) => d.relayState === 0).length,
        lowBatteryTotal: devices.filter((d) => d.lowBatteryFlag).length,
        prepaidTotal: devices.filter((d) => d.payModel === 'PREPAID').length,
        lowSurplusTotal: devices.filter(
          (d) =>
            d.payModel === 'PREPAID' &&
            d.surplusQuantity !== null &&
            Number(d.surplusQuantity.toString()) <= LOW_SURPLUS_QUANTITY_MAX_PENDING_REVIEW,
        ).length,
        linkedTotal,
        unlinkedTotal,
        abnormalByType,
      };
    });
  }

  /** SELF 统一列表再收紧到设备管家本人。缺省时不加这层，和改前范围一致。 */
  private deviceVisibilityWhere(
    scopeWhere: Prisma.SmartDeviceWhereInput,
    tenant: TenantContext,
    restrictSelfToDeviceButler?: boolean,
  ): Prisma.SmartDeviceWhereInput {
    if (restrictSelfToDeviceButler && tenant.dataRange === 'SELF') {
      return { AND: [scopeWhere, { butlerMemberId: tenant.memberId }] };
    }
    return scopeWhere;
  }

  /** 同一房间里、当前范围内的非采集器设备台数。采集器自己不算。 */
  private async siblingCountsByRoom(
    tx: Prisma.TransactionClient,
    scopeWhere: Prisma.SmartDeviceWhereInput,
    roomIds: string[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (roomIds.length === 0) return counts;
    const rows = await tx.smartDevice.findMany({
      where: {
        AND: [scopeWhere, { deviceType: { not: 'GATEWAY_COLLECTOR' } }, { roomId: { in: roomIds } }],
      },
      select: { roomId: true },
    });
    for (const row of rows) {
      if (!row.roomId) continue;
      counts.set(row.roomId, (counts.get(row.roomId) ?? 0) + 1);
    }
    return counts;
  }

  async listDevices(tenant: TenantContext, filters: QftDeviceListFilters, page = 1, pageSize = 30) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildSmartDeviceScopeWhere(tenant);
      const visibilityWhere = this.deviceVisibilityWhere(scopeWhere, tenant, filters.restrictSelfToDeviceButler);
      const showHousing = canSeeBoundHousing(tenant);
      const andFilters: Prisma.SmartDeviceWhereInput[] = [
        workStoreWhere(tenant, filters.storeId),
        scopeWhere,
        ...qftDeviceListClauses(filters, showHousing),
      ];
      if (filters.restrictSelfToDeviceButler && tenant.dataRange === 'SELF') {
        andFilters.push({ butlerMemberId: tenant.memberId });
      }
      if (filters.linkState && filters.deviceType === 'GATEWAY_COLLECTOR') {
        const linkedRoomIds = await this.linkedCollectorRoomIds(tx, visibilityWhere);
        if (filters.linkState === 'LINKED') {
          andFilters.push(linkedRoomIds.length > 0 ? { roomId: { in: linkedRoomIds } } : { id: { in: [] as string[] } });
        } else if (linkedRoomIds.length > 0) {
          andFilters.push({ OR: [{ roomId: null }, { roomId: { notIn: linkedRoomIds } }] });
        }
      }
      const where: Prisma.SmartDeviceWhereInput = { AND: andFilters };
      const orderBy: Prisma.SmartDeviceOrderByWithRelationInput[] =
        filters.sort === 'battery'
          ? [{ batteryPct: { sort: filters.sortOrder === 'asc' ? 'asc' : 'desc', nulls: 'last' } }, { createdAt: 'desc' }]
          : [{ createdAt: 'desc' }];

      const [items, total] = await Promise.all([
        tx.smartDevice.findMany({
          where,
          include: {
            brand: { select: { brandName: true, adapterKey: true } },
            store: { select: { storeName: true } },
            housing: {
              select: {
                doorNumber: true,
                businessType: true,
                building: true,
                unitName: true,
                community: { select: { communityName: true } },
              },
            },
            room: { select: { roomNumber: true, houseCode: true, businessType: true } },
            butler: { select: { displayName: true } },
          },
          orderBy,
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.smartDevice.count({ where }),
      ]);

      const collectorRoomIds = items.flatMap((d) =>
        d.deviceType === 'GATEWAY_COLLECTOR' && d.roomId ? [d.roomId] : [],
      );
      const siblingCounts = await this.siblingCountsByRoom(tx, visibilityWhere, collectorRoomIds);

      return {
        items: items.map((d) => {
          const businessType = d.room?.businessType ?? d.housing?.businessType ?? null;
          const linkedDeviceCount =
            d.deviceType === 'GATEWAY_COLLECTOR' ? (d.roomId ? siblingCounts.get(d.roomId) ?? 0 : 0) : null;
          const address = showHousing
            ? {
                roomLabel: d.housing
                  ? `${d.housing.community.communityName} ${d.housing.doorNumber}${d.room ? ` · ${d.room.roomNumber}` : ''}`
                  : d.publicAreaCode || '未绑定房间',
                communityName: d.housing?.community.communityName ?? null,
                building: d.housing?.building ?? null,
                unitName: d.housing?.unitName ?? null,
                doorNumber: d.housing?.doorNumber ?? null,
                roomNumber: d.room?.roomNumber ?? null,
              }
            : {
                roomLabel: '',
                communityName: null,
                building: null,
                unitName: null,
                doorNumber: null,
                roomNumber: null,
              };
          return {
            id: d.id,
            deviceType: d.deviceType,
            brandNo: d.brandNo,
            brandName: d.brand.brandName,
            gatewayMode: this.gatewayRegistry.resolveAdapter(d.brand.adapterKey).resolveMode(),
            deviceSerialNo: d.deviceSerialNo,
            deviceName: d.deviceName,
            storeName: d.store?.storeName ?? null,
            businessType,
            ...address,
            housingId: d.housingId,
            roomId: d.roomId,
            onlineState: d.onlineState,
            relayState: d.relayState,
            batteryPct: d.batteryPct,
            lowBatteryFlag: d.lowBatteryFlag,
            payModel: d.payModel,
            unitPrice: d.unitPrice ? toRateStr(d.unitPrice) : null,
            surplusQuantity: d.surplusQuantity ? toRateStr(d.surplusQuantity) : null,
            unpaidQuantity: d.unpaidQuantity ? toRateStr(d.unpaidQuantity) : null,
            linkedDeviceCount,
            autoAuthorizeFlag: d.autoAuthorizeFlag,
            abnormalCode: d.abnormalCode,
            abnormalMessage: d.abnormalMessage,
            abnormalNotifyRoles: normalizeNotifyRoles(d.abnormalNotifyRoles),
            butlerMemberId: d.butlerMemberId,
            butlerName: d.butler?.displayName ?? null,
            lastSyncedAt: d.lastSyncedAt?.toISOString() ?? null,
          };
        }),
        total,
      };
    });
  }

  private async linkedCollectorRoomIds(tx: Prisma.TransactionClient, scopeWhere: Prisma.SmartDeviceWhereInput): Promise<string[]> {
    const collectors = await tx.smartDevice.findMany({
      where: { AND: [scopeWhere, { deviceType: 'GATEWAY_COLLECTOR' }, { roomId: { not: null } }] },
      select: { roomId: true },
    });
    const roomIds = Array.from(new Set(collectors.flatMap((row) => (row.roomId ? [row.roomId] : []))));
    const counts = await this.siblingCountsByRoom(tx, scopeWhere, roomIds);
    return roomIds.filter((roomId) => (counts.get(roomId) ?? 0) > 0);
  }

  async getAbnormalStats(tenant: TenantContext, deviceType?: CanonicalIotType, storeId?: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildSmartDeviceScopeWhere(tenant);
      const devices = await tx.smartDevice.findMany({
        where: { AND: [workStoreWhere(tenant, storeId), scopeWhere, ...(deviceType ? [{ deviceType }] : [])] },
        select: {
          deviceType: true,
          onlineState: true,
          lowBatteryFlag: true,
          abnormalCode: true,
          payModel: true,
          surplusQuantity: true,
          abnormalNotifyRoles: true,
        },
      });

      const byDeviceType = {
        SMART_LOCK: 0,
        ELECTRICITY_METER: 0,
        COLD_WATER_METER: 0,
        HOT_WATER_METER: 0,
        OTHER: 0,
      };
      const notifyRoleBreakdown = {
        BUTLER: 0,
        IN_SALESMAN: 0,
        OUT_SALESMAN: 0,
      };

      let totalAbnormal = 0;
      let offlineCount = 0;
      let lowBatteryCount = 0;
      let lowSurplusCount = 0;
      let abnormalCodeCount = 0;

      for (const d of devices) {
        const isOffline = d.onlineState === 0;
        const isLowBattery = Boolean(d.lowBatteryFlag);
        const isLowSurplus = d.payModel === 'PREPAID' && d.surplusQuantity !== null && Number(d.surplusQuantity.toString()) <= 20;
        const hasCode = Boolean(d.abnormalCode);
        if (isOffline) offlineCount += 1;
        if (isLowBattery) lowBatteryCount += 1;
        if (isLowSurplus) lowSurplusCount += 1;
        if (hasCode) abnormalCodeCount += 1;

        for (const role of normalizeNotifyRoles(d.abnormalNotifyRoles)) {
          notifyRoleBreakdown[role] += 1;
        }

        if (isOffline || isLowBattery || isLowSurplus || hasCode) {
          totalAbnormal += 1;
          if (d.deviceType in byDeviceType) {
            byDeviceType[d.deviceType as keyof typeof byDeviceType] += 1;
          } else {
            byDeviceType.OTHER += 1;
          }
        }
      }

      return {
        totalDevices: devices.length,
        totalAbnormal,
        offlineCount,
        lowBatteryCount,
        lowSurplusCount,
        abnormalCodeCount,
        byDeviceType,
        notifyRoleBreakdown,
      };
    });
  }

  async listUnifiedDevices(
    tenant: TenantContext,
    rawDeviceType: string,
    filters: QftDeviceListFilters,
    page = 1,
    pageSize = 30,
  ) {
    const normalizedKey = rawDeviceType.trim().toUpperCase();
    const canonicalDeviceType = UNIFIED_DEVICE_TYPE_MAP[normalizedKey];
    if (!canonicalDeviceType) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `不支持的智能硬件类型 ${rawDeviceType}，可选：LOCK / ELECTRIC_METER / COLD_WATER_METER / HOT_WATER_METER`,
      );
    }

    if (filters.linkState && canonicalDeviceType !== 'GATEWAY_COLLECTOR') {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '关联状态仅支持采集器',
      );
    }

    const unifiedFilters: QftDeviceListFilters = {
      ...filters,
      deviceType: canonicalDeviceType,
      restrictSelfToDeviceButler: true,
    };
    const [summary, abnormalStats, list] = await Promise.all([
      this.getDeviceSummary(tenant, canonicalDeviceType, filters.storeId, unifiedFilters),
      this.getAbnormalStats(tenant, canonicalDeviceType, filters.storeId),
      this.listDevices(tenant, unifiedFilters, page, pageSize),
    ]);

    return {
      deviceType: normalizedKey,
      canonicalDeviceType,
      summary,
      abnormalStats,
      items: list.items,
      pagination: { page, pageSize, total: list.total },
    };
  }

  async createDevice(
    tenant: TenantContext,
    input: {
      vendorAccountId: string;
      storeId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      publicAreaCode?: string | null;
      deviceType: CanonicalIotType;
      deviceSerialNo: string;
      deviceName?: string | null;
      payModel?: 'PREPAID' | 'POSTPAID' | null;
      unitPrice?: string | null;
      autoAuthorizeFlag: boolean;
      abnormalNotifyRoles?: NotifyRole[];
      butlerMemberId?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const account = await tx.iotVendorAccount.findUnique({ where: { id: input.vendorAccountId } });
      if (!account) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Vendor account not found');
      }

      const serialNo = input.deviceSerialNo.trim();
      const dup = await tx.smartDevice.findFirst({
        where: { brandNo: account.brandNo, deviceSerialNo: serialNo },
        select: { id: true },
      });
      if (dup) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `设备序列号 ${serialNo} 已在当前品牌下绑定`,
        );
      }

      const room = input.roomId
        ? await tx.room.findFirst({
            where: { id: input.roomId, deletedAt: null },
            include: { housing: { select: { id: true, butlerMemberId: true } } },
          })
        : null;
      if (input.roomId && !room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target room not found');
      }
      if (input.roomId) {
        await assertRoomOperationalInScope(tx, tenant, input.roomId, 'Target room not found');
      }

      if (input.housingId) {
        const housing = await tx.housing.findFirst({ where: { id: input.housingId, deletedAt: null }, select: { id: true } });
        if (!housing) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target housing not found');
        }
        await assertHousingOperationalInScope(tx, tenant, input.housingId, 'Target housing not found');
      }

      if (input.storeId) {
        const store = await tx.storeFront.findFirst({ where: { id: input.storeId, deletedAt: null }, select: { id: true } });
        if (!store) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target store not found');
        }
        assertStoreIdInTenantScope(tenant, input.storeId, 'Target store not found');
      }

      if (input.butlerMemberId) {
        const butler = await tx.companyMember.findFirst({ where: { id: input.butlerMemberId }, select: { id: true } });
        if (!butler) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target butler member not found');
        }
      }

      const resolvedButlerId =
        input.butlerMemberId ??
        room?.roomButlerMemberId ??
        room?.butlerMemberId ??
        room?.housing?.butlerMemberId ??
        tenant.memberId;

      let initialNotifyRolesInput: unknown = input.abnormalNotifyRoles;
      if (initialNotifyRolesInput === undefined && room?.id) {
        const roomRule = await tx.utilityRuleConfig.findUnique({
          where: {
            companyId_scopeType_scopeId_utilityType: {
              companyId: tenant.companyId,
              scopeType: 'ROOM',
              scopeId: room.id,
              utilityType: input.deviceType,
            },
          },
          select: { publicShareConfig: true },
        });
        const cfgRoles = (roomRule?.publicShareConfig as { abnormalNotifyRoles?: unknown } | null)?.abnormalNotifyRoles;
        if (Array.isArray(cfgRoles) && cfgRoles.length > 0) {
          initialNotifyRolesInput = cfgRoles;
        }
      }
      const notifyRoles = normalizeNotifyRoles(initialNotifyRolesInput);

      const created = await tx.smartDevice.create({
        data: {
          companyId: tenant.companyId,
          vendorAccountId: account.id,
          brandId: account.brandId,
          brandNo: account.brandNo,
          storeId: room?.storeId ?? input.storeId ?? defaultWorkStoreId(tenant),
          housingId: room?.housingId ?? input.housingId ?? null,
          roomId: room?.id ?? input.roomId ?? null,
          publicAreaCode: input.publicAreaCode ?? null,
          deviceType: input.deviceType,
          deviceSerialNo: serialNo,
          deviceName: input.deviceName ?? serialNo,
          onlineState: 1,
          relayState: input.deviceType === 'SMART_LOCK' || input.deviceType === 'GATEWAY_COLLECTOR' ? null : 1,
          batteryPct: input.deviceType === 'SMART_LOCK' ? 100 : null,
          payModel: input.payModel ?? null,
          unitPrice: input.unitPrice ?? null,
          surplusQuantity: input.payModel === 'PREPAID' ? '0.0000' : null,
          autoAuthorizeFlag: input.autoAuthorizeFlag,
          abnormalNotifyRoles: notifyRoles as Prisma.InputJsonValue,
          butlerMemberId: resolvedButlerId,
          lastSyncedAt: new Date(),
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'SmartDevice',
        entityId: created.id,
        actionCode: 'IOT_DEVICE_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          deviceSerialNo: created.deviceSerialNo,
          deviceType: created.deviceType,
          roomId: created.roomId,
          abnormalNotifyRoles: notifyRoles,
        },
      });

      return {
        id: created.id,
        deviceSerialNo: created.deviceSerialNo,
        deviceType: created.deviceType,
        abnormalNotifyRoles: notifyRoles,
      };
    });
  }

  async batchBindDevices(
    tenant: TenantContext,
    input: {
      vendorAccountId: string;
      deviceType: 'SMART_LOCK' | 'ELECTRICITY_METER' | 'COLD_WATER_METER' | 'HOT_WATER_METER' | 'GATEWAY_COLLECTOR' | 'GAS_METER';
      payModel?: 'PREPAID' | 'POSTPAID' | null;
      unitPrice?: string | null;
      items: Array<{ roomId?: string | null; deviceSerialNo: string; deviceName?: string }>;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const account = await tx.iotVendorAccount.findUnique({ where: { id: input.vendorAccountId } });
      if (!account) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Vendor account not found');
      }

      const roomIds = input.items.map((it) => it.roomId).filter((id): id is string => Boolean(id));
      const rooms =
        roomIds.length > 0
          ? await tx.room.findMany({
              where: { id: { in: roomIds }, deletedAt: null },
              select: {
                id: true,
                storeId: true,
                housingId: true,
                butlerMemberId: true,
                roomButlerMemberId: true,
                housing: { select: { butlerMemberId: true } },
              },
            })
          : [];
      const roomMap = new Map(rooms.map((r) => [r.id, r]));
      for (const item of input.items) {
        if (item.roomId && !roomMap.has(item.roomId)) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target room not found');
        }
        if (item.roomId) {
          await assertRoomOperationalInScope(tx, tenant, item.roomId, 'Target room not found');
        }
      }

      const existingDevices = await tx.smartDevice.findMany({
        where: { brandNo: account.brandNo, deviceSerialNo: { in: input.items.map((i) => i.deviceSerialNo.trim()) } },
        select: { deviceSerialNo: true },
      });
      const existingSerials = new Set(existingDevices.map((e) => e.deviceSerialNo));

      const created: Array<{ id: string; deviceSerialNo: string }> = [];
      const skippedSerials: string[] = [];

      for (const item of input.items) {
        const serial = item.deviceSerialNo.trim();
        if (existingSerials.has(serial)) {
          skippedSerials.push(serial);
          continue;
        }
        existingSerials.add(serial);
        const room = item.roomId ? roomMap.get(item.roomId) : undefined;
        const dev = await tx.smartDevice.create({
          data: {
            companyId: tenant.companyId,
            vendorAccountId: account.id,
            brandId: account.brandId,
            brandNo: account.brandNo,
            storeId: room?.storeId ?? defaultWorkStoreId(tenant),
            housingId: room?.housingId ?? null,
            roomId: room?.id ?? null,
            deviceType: input.deviceType,
            deviceSerialNo: serial,
            deviceName: item.deviceName?.trim() || serial,
            onlineState: 1,
            relayState: input.deviceType === 'SMART_LOCK' || input.deviceType === 'GATEWAY_COLLECTOR' ? null : 1,
            batteryPct: input.deviceType === 'SMART_LOCK' ? 100 : null,
            payModel: input.payModel ?? null,
            unitPrice: input.unitPrice ?? null,
            surplusQuantity: input.payModel === 'PREPAID' ? '0.0000' : null,
            autoAuthorizeFlag: true,
            butlerMemberId: room?.roomButlerMemberId ?? room?.butlerMemberId ?? room?.housing?.butlerMemberId ?? tenant.memberId,
            lastSyncedAt: new Date(),
          },
        });
        created.push({ id: dev.id, deviceSerialNo: dev.deviceSerialNo });
      }

      return { createdCount: created.length, skippedSerials, items: created };
    });
  }

  async updateDevice(
    tenant: TenantContext,
    deviceId: string,
    input: {
      storeId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      butlerMemberId?: string | null;
      deviceName?: string;
      payModel?: 'PREPAID' | 'POSTPAID' | null;
      unitPrice?: string | null;
      unpaidQuantity?: string | null;
      autoAuthorizeFlag?: boolean;
      abnormalNotifyRoles?: NotifyRole[];
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.smartDevice.findUnique({ where: { id: deviceId } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Smart device not found');
      }
      await this.assertDeviceInScope(tx, tenant, deviceId);

      if (input.storeId) {
        const store = await tx.storeFront.findFirst({ where: { id: input.storeId, deletedAt: null }, select: { id: true } });
        if (!store) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target store not found');
        assertStoreIdInTenantScope(tenant, input.storeId, 'Target store not found');
      }
      if (input.housingId) {
        const housing = await tx.housing.findFirst({ where: { id: input.housingId, deletedAt: null }, select: { id: true } });
        if (!housing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target housing not found');
        await assertHousingOperationalInScope(tx, tenant, input.housingId, 'Target housing not found');
      }
      if (input.butlerMemberId) {
        const butler = await tx.companyMember.findFirst({ where: { id: input.butlerMemberId }, select: { id: true } });
        if (!butler) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target butler member not found');
      }

      let roomPatch: { roomId?: string | null; housingId?: string | null; storeId?: string | null } = {};
      if (input.roomId !== undefined) {
        if (input.roomId === null) {
          roomPatch = { roomId: null, housingId: null, storeId: null };
        } else {
          const room = await tx.room.findFirst({ where: { id: input.roomId, deletedAt: null } });
          if (!room) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target room not found');
          await assertRoomOperationalInScope(tx, tenant, room.id, 'Target room not found');
          roomPatch = { roomId: room.id, housingId: room.housingId, storeId: room.storeId };
        }
      }

      const nextNotifyRoles =
        input.abnormalNotifyRoles !== undefined ? normalizeNotifyRoles(input.abnormalNotifyRoles) : undefined;

      const updated = await tx.smartDevice.update({
        where: { id: deviceId },
        data: {
          ...roomPatch,
          ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
          ...(input.housingId !== undefined ? { housingId: input.housingId } : {}),
          ...(input.butlerMemberId !== undefined ? { butlerMemberId: input.butlerMemberId } : {}),
          ...(input.deviceName !== undefined ? { deviceName: input.deviceName } : {}),
          ...(input.payModel !== undefined ? { payModel: input.payModel } : {}),
          ...(input.unitPrice !== undefined ? { unitPrice: input.unitPrice } : {}),
          ...(input.unpaidQuantity !== undefined ? { unpaidQuantity: input.unpaidQuantity } : {}),
          ...(input.autoAuthorizeFlag !== undefined ? { autoAuthorizeFlag: input.autoAuthorizeFlag } : {}),
          ...(nextNotifyRoles !== undefined ? { abnormalNotifyRoles: nextNotifyRoles as Prisma.InputJsonValue } : {}),
          lastSyncedAt: new Date(),
        },
      });

      if (input.unitPrice !== undefined && input.unitPrice !== (existing.unitPrice ? toRateStr(existing.unitPrice) : null)) {
        await this.insertMeterRecordInTx(tx, {
          companyId: tenant.companyId,
          deviceId: existing.id,
          roomId: updated.roomId,
          eventType: 'PRICE_CHANGE',
          amountYuan: input.unitPrice ? toMoneyStr(toDecimal(input.unitPrice)) : null,
          operatorMemberId: tenant.memberId,
          operatorName: tenant.displayName,
          remark: `单表价格调整为 ${input.unitPrice ?? '默认'} 元`,
        });
      }

      const finalNotifyRoles = normalizeNotifyRoles(updated.abnormalNotifyRoles);
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'SmartDevice',
        entityId: updated.id,
        actionCode: 'IOT_DEVICE_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          deviceName: updated.deviceName,
          payModel: updated.payModel,
          abnormalNotifyRoles: finalNotifyRoles,
        },
      });

      return {
        id: updated.id,
        deviceSerialNo: updated.deviceSerialNo,
        payModel: updated.payModel,
        unitPrice: updated.unitPrice ? toRateStr(updated.unitPrice) : null,
        unpaidQuantity: updated.unpaidQuantity ? toRateStr(updated.unpaidQuantity) : null,
        abnormalNotifyRoles: finalNotifyRoles,
      };
    });
  }

  async getDeviceNotifyTargets(tenant: TenantContext, deviceId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const dev = await tx.smartDevice.findUnique({
        where: { id: deviceId },
        include: {
          housing: { select: { id: true, butlerMemberId: true, salesmanMemberId: true } },
          room: {
            select: {
              id: true,
              butlerMemberId: true,
              roomButlerMemberId: true,
              salesmanMemberId: true,
              activeContractId: true,
              housing: { select: { id: true, butlerMemberId: true, salesmanMemberId: true } },
            },
          },
        },
      });
      if (!dev) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Smart device not found');
      }
      await this.assertDeviceInScope(tx, tenant, dev.id);

      let tenantContract: { salesmanMemberId: string | null } | null = null;
      if (dev.room?.activeContractId) {
        tenantContract = await tx.contractTreaty.findFirst({
          where: { id: dev.room.activeContractId, deletedAt: null },
          select: { salesmanMemberId: true },
        });
      }
      if (!tenantContract && dev.room?.id) {
        tenantContract = await tx.contractTreaty.findFirst({
          where: {
            roomId: dev.room.id,
            rentType: 'TENANT_RECEIVABLE',
            deletedAt: null,
            contractStatus: { in: ['ACTIVE', 'TO_BE_SIGNED', 'PENDING_AFTER_AUDIT', 'PENDING_BEFORE_AUDIT'] },
          },
          orderBy: [{ createdAt: 'desc' }],
          select: { salesmanMemberId: true },
        });
      }

      const butlerMemberId =
        dev.room?.roomButlerMemberId ??
        dev.room?.butlerMemberId ??
        dev.room?.housing?.butlerMemberId ??
        dev.housing?.butlerMemberId ??
        dev.butlerMemberId ??
        null;
      const inSalesmanMemberId = dev.room?.housing?.salesmanMemberId ?? dev.housing?.salesmanMemberId ?? null;
      const outSalesmanMemberId =
        dev.room?.salesmanMemberId && dev.room.salesmanMemberId !== inSalesmanMemberId
          ? dev.room.salesmanMemberId
          : (tenantContract?.salesmanMemberId ?? dev.room?.salesmanMemberId ?? null);

      const memberIds = Array.from(
        new Set([butlerMemberId, inSalesmanMemberId, outSalesmanMemberId].filter((x): x is string => Boolean(x))),
      );
      const members =
        memberIds.length > 0
          ? await tx.companyMember.findMany({
              where: { id: { in: memberIds } },
              select: { id: true, displayName: true, user: { select: { phoneMasked: true } } },
            })
          : [];
      const memberMap = new Map(members.map((m) => [m.id, m]));

      const abnormalNotifyRoles = normalizeNotifyRoles(dev.abnormalNotifyRoles);

      const roleToMember: Record<NotifyRole, string | null> = {
        BUTLER: butlerMemberId,
        IN_SALESMAN: inSalesmanMemberId,
        OUT_SALESMAN: outSalesmanMemberId,
      };

      const recipients = abnormalNotifyRoles.map((role) => {
        const mId = roleToMember[role];
        const m = mId ? memberMap.get(mId) : undefined;
        return {
          role,
          memberId: mId,
          displayName: m?.displayName ?? null,
          phoneMasked: m?.user?.phoneMasked ?? null,
        };
      });

      return {
        deviceId: dev.id,
        deviceType: dev.deviceType,
        abnormalNotifyRoles,
        butlerMemberId,
        butlerName: butlerMemberId ? (memberMap.get(butlerMemberId)?.displayName ?? null) : null,
        inSalesmanMemberId,
        inSalesmanName: inSalesmanMemberId ? (memberMap.get(inSalesmanMemberId)?.displayName ?? null) : null,
        outSalesmanMemberId,
        outSalesmanName: outSalesmanMemberId ? (memberMap.get(outSalesmanMemberId)?.displayName ?? null) : null,
        recipients,
      };
    });
  }

  async listMeterRecords(tenant: TenantContext, deviceId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.smartDevice.findUnique({ where: { id: deviceId }, select: { id: true } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Smart device not found');
      }
      await this.assertDeviceInScope(tx, tenant, deviceId);
      const rows = await tx.iotMeterRecord.findMany({
        where: { deviceId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      return rows.map((r) => ({
        id: r.id,
        deviceId: r.deviceId,
        roomId: r.roomId,
        eventType: r.eventType,
        quantityDelta: r.quantityDelta ? toRateStr(r.quantityDelta) : null,
        readingAfter: r.readingAfter ? toRateStr(r.readingAfter) : null,
        amountYuan: r.amountYuan ? toMoneyStr(r.amountYuan) : null,
        operatorName: r.operatorName,
        remark: r.remark,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  async createMeterRecord(
    tenant: TenantContext,
    deviceId: string,
    input: {
      eventType:
        | 'READING_SYNC'
        | 'RECHARGE'
        | 'POWER_OFF'
        | 'POWER_ON'
        | 'PRICE_CHANGE'
        | 'ABNORMAL_DETECTED'
        | 'ABNORMAL_RESOLVED'
        | 'MANUAL_SETTLE';
      quantityDelta?: string;
      readingAfter?: string;
      amountYuan?: string;
      generateBill?: boolean;
      remark?: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const dev = await tx.smartDevice.findUnique({
        where: { id: deviceId },
        include: {
          room: { include: { housing: { include: { community: true } } } },
        },
      });
      if (!dev) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Smart device not found');
      }
      await this.assertDeviceInScope(tx, tenant, dev.id);

      const patch: Prisma.SmartDeviceUpdateInput = { lastSyncedAt: new Date() };
      let deltaStr = input.quantityDelta;
      let nextSurplusStr = dev.surplusQuantity ? toRateStr(dev.surplusQuantity) : null;
      let billYuan = input.amountYuan;

      if (input.eventType === 'RECHARGE') {
        if (input.quantityDelta !== undefined && !toDecimal(input.quantityDelta).greaterThan(0)) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '充值电量/水量必须大于 0');
        }
        if (input.amountYuan !== undefined && !toDecimal(input.amountYuan).greaterThan(0)) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '充值金额必须大于 0');
        }
        const unitPrice = dev.unitPrice ? toDecimal(dev.unitPrice) : toDecimal('0.8000');
        let kwh = deltaStr ? toDecimal(deltaStr) : toDecimal(0);
        if (!deltaStr && billYuan && unitPrice.greaterThan(0)) {
          kwh = toDecimal(billYuan).div(unitPrice);
          deltaStr = toRateStr(kwh);
        }
        if (!kwh.greaterThan(0)) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '充值电量/水量必须大于 0');
        }
        if (!billYuan && deltaStr) {
          billYuan = toMoneyStr(kwh.mul(unitPrice));
        }
        const updatedSurplus = toDecimal(dev.surplusQuantity ?? 0).plus(kwh);
        nextSurplusStr = toRateStr(updatedSurplus);
        patch.surplusQuantity = nextSurplusStr;
        if (updatedSurplus.greaterThan(0) && dev.relayState === 0) {
          patch.relayState = 1;
          patch.abnormalCode = null;
          patch.abnormalMessage = null;
        }
      } else if (input.eventType === 'POWER_ON') {
        patch.relayState = 1;
        patch.abnormalCode = null;
        patch.abnormalMessage = null;
      } else if (input.eventType === 'POWER_OFF') {
        patch.relayState = 0;
      } else if (input.eventType === 'ABNORMAL_RESOLVED') {
        patch.onlineState = 1;
        patch.lowBatteryFlag = false;
        patch.abnormalCode = null;
        patch.abnormalMessage = null;
      } else if (input.eventType === 'READING_SYNC' && input.readingAfter) {
        nextSurplusStr = input.readingAfter;
        patch.surplusQuantity = input.readingAfter;
      }

      const updatedDev = await tx.smartDevice.update({ where: { id: dev.id }, data: patch });
      const rec = await this.insertMeterRecordInTx(tx, {
        companyId: tenant.companyId,
        deviceId: dev.id,
        roomId: dev.roomId,
        eventType: input.eventType,
        quantityDelta: deltaStr ?? null,
        readingAfter: input.readingAfter ?? nextSurplusStr ?? null,
        amountYuan: billYuan ?? null,
        operatorMemberId: tenant.memberId,
        operatorName: tenant.displayName,
        remark: input.remark ?? null,
      });

      let generatedBill: { id: string; billCode: string } | null = null;
      if (input.generateBill && dev.room && billYuan && toDecimal(billYuan).greaterThan(0)) {
        const subj =
          (await tx.feeSubject.findFirst({ where: { groupCode: '104' } })) ??
          (await tx.feeSubject.findFirst({ where: { tradeDirection: 'RECEIVABLE' } }));
        if (subj) {
          const activeContract = dev.room.activeContractId
            ? await tx.contractTreaty.findUnique({
                where: { id: dev.room.activeContractId },
                select: { counterpartyNameSnapshot: true },
              })
            : null;
          const todayStr = new Date().toISOString().slice(0, 10);
          const today = new Date(`${todayStr}T00:00:00Z`);
          const billCode = `ZD-SD-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
          const bill = await tx.financeBill.create({
            data: {
              companyId: tenant.companyId,
              billCode,
              storeId: dev.room.storeId,
              housingId: dev.room.housingId,
              roomId: dev.room.id,
              contractId: dev.room.activeContractId ?? null,
              sourceType: 'UTILITY_METER',
              tradeDirection: 'RECEIVABLE',
              counterpartyType: 'TENANT',
              counterpartyName: activeContract?.counterpartyNameSnapshot || '在租房间水电充值户',
              propertyAddressSnapshot: `${dev.room.housing.community.communityName} ${dev.room.housing.doorNumber} ${dev.room.roomNumber}`,
              houseCodeSnapshot: dev.room.houseCode,
              billTerm: `智能表充值 ${dev.deviceSerialNo}`,
              tradeDate: today,
              receivableAmount: billYuan,
              realAmount: '0.00',
              debtAmount: billYuan,
              billStatus: 'PENDING',
              salesmanMemberId: tenant.memberId,
            },
          });
          await tx.financeBillItem.create({
            data: {
              companyId: tenant.companyId,
              billId: bill.id,
              billItemCode: `ZDMX-SD-${randomUUID().slice(0, 6).toUpperCase()}`,
              feeSubjectId: subj.id,
              level1Code: subj.groupCode,
              level2Code: subj.subjectCode,
              tradeDirection: 'RECEIVABLE',
              itemTradeDate: today,
              amount: billYuan,
              costBearingParty: 'TENANT',
              remark: input.remark || `设备 ${dev.deviceSerialNo} 充值购电 ${deltaStr ?? ''} 度`,
            },
          });
          generatedBill = { id: bill.id, billCode: bill.billCode };
        }
      }

      return {
        record: {
          id: rec.id,
          eventType: rec.eventType,
          quantityDelta: rec.quantityDelta ? toRateStr(rec.quantityDelta) : null,
          readingAfter: rec.readingAfter ? toRateStr(rec.readingAfter) : null,
          amountYuan: rec.amountYuan ? toMoneyStr(rec.amountYuan) : null,
          createdAt: rec.createdAt.toISOString(),
        },
        device: {
          id: updatedDev.id,
          relayState: updatedDev.relayState,
          surplusQuantity: updatedDev.surplusQuantity ? toRateStr(updatedDev.surplusQuantity) : null,
        },
        generatedBill,
      };
    });
  }

  async dispatchCommand(
    tenant: TenantContext,
    deviceId: string,
    input: { commandType: 'UNLOCK' | 'POWER_ON' | 'POWER_OFF' | 'RECHARGE' | 'CLEAR_ABNORMAL'; amount?: string; remark?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const dev = await tx.smartDevice.findUnique({
        where: { id: deviceId },
        include: { brand: { select: { adapterKey: true } } },
      });
      if (!dev) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Smart device not found');
      }
      await this.assertDeviceInScope(tx, tenant, dev.id);
      if (input.commandType !== 'CLEAR_ABNORMAL' && (dev.onlineState === 0 || !dev.roomId)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '设备离线或未绑定房间，无法下发控制指令',
        );
      }

      const gatewayRes = this.gatewayRegistry.resolveAdapter(dev.brand.adapterKey).dispatchCommand({
        brandNo: dev.brandNo,
        adapterKey: dev.brand.adapterKey,
        deviceSerialNo: dev.deviceSerialNo,
        commandType: input.commandType,
        amount: input.amount,
      });

      const data: Prisma.SmartDeviceUpdateInput = { lastSyncedAt: new Date() };
      let qtyDelta: string | null = null;
      if (input.commandType === 'POWER_ON') {
        data.relayState = 1;
        data.abnormalCode = null;
        data.abnormalMessage = null;
      } else if (input.commandType === 'POWER_OFF') {
        data.relayState = 0;
      } else if (input.commandType === 'RECHARGE') {
        if (input.amount === undefined || !toDecimal(input.amount).greaterThan(0)) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '充值金额/电量必须大于 0');
        }
        const amt = toDecimal(input.amount);
        qtyDelta = toRateStr(amt);
        const nextSurplus = toDecimal(dev.surplusQuantity ?? 0).plus(amt);
        data.surplusQuantity = toRateStr(nextSurplus);
        if (nextSurplus.greaterThan(0) && dev.relayState === 0) {
          data.relayState = 1;
          data.abnormalCode = null;
          data.abnormalMessage = null;
        }
      } else if (input.commandType === 'CLEAR_ABNORMAL') {
        data.onlineState = 1;
        data.lowBatteryFlag = false;
        data.abnormalCode = null;
        data.abnormalMessage = null;
      }

      const updated = await tx.smartDevice.update({ where: { id: deviceId }, data });
      const meterEventType =
        input.commandType === 'RECHARGE'
          ? 'RECHARGE'
          : input.commandType === 'POWER_ON'
            ? 'POWER_ON'
            : input.commandType === 'POWER_OFF'
              ? 'POWER_OFF'
              : input.commandType === 'CLEAR_ABNORMAL'
                ? 'ABNORMAL_RESOLVED'
                : 'READING_SYNC';

      if (input.commandType !== 'UNLOCK') {
        await this.insertMeterRecordInTx(tx, {
          companyId: tenant.companyId,
          deviceId: dev.id,
          roomId: dev.roomId,
          eventType: meterEventType,
          quantityDelta: qtyDelta,
          readingAfter: updated.surplusQuantity ? toRateStr(updated.surplusQuantity) : null,
          operatorMemberId: tenant.memberId,
          operatorName: tenant.displayName,
          remark: input.remark || gatewayRes.message,
        });
      }

      await appendOutboxEvent(tx, tenant.companyId, 'SmartDevice', deviceId, 'iot.command_dispatched', {
        commandType: input.commandType,
        gatewayMode: gatewayRes.gatewayMode,
        externalTxId: gatewayRes.externalTxId,
        amount: input.amount ?? null,
        remark: input.remark ?? null,
        actorMemberId: tenant.memberId,
      });

      return {
        id: updated.id,
        deviceSerialNo: updated.deviceSerialNo,
        onlineState: updated.onlineState,
        relayState: updated.relayState,
        surplusQuantity: updated.surplusQuantity ? toRateStr(updated.surplusQuantity) : null,
        abnormalCode: updated.abnormalCode,
        commandExecuted: input.commandType,
        gatewayMode: gatewayRes.gatewayMode,
      };
    });
  }

  async listLockPasswords(tenant: TenantContext, deviceId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await this.assertDeviceInScope(tx, tenant, deviceId);
      const list = await tx.lockPasswordAuth.findMany({
        where: { deviceId },
        orderBy: { createdAt: 'desc' },
      });
      return list.map((p) => ({
        id: p.id,
        outPasswordId: p.outPasswordId,
        holderName: p.holderName,
        authMode: p.authMode,
        passwordType: p.passwordType,
        status: p.status,
        autoFrozen: p.autoFrozen,
        validStartAt: p.validStartAt.toISOString(),
        validEndAt: p.validEndAt.toISOString(),
      }));
    });
  }

  async issueLockPassword(
    tenant: TenantContext,
    deviceId: string,
    input: {
      holderName: string;
      authMode: number;
      passwordType: number;
      passcodePlain?: string;
      contractId?: string | null;
      validStartAt: string;
      validEndAt: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const dev = await tx.smartDevice.findUnique({ where: { id: deviceId } });
      if (!dev) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Smart device not found');
      }
      await this.assertDeviceInScope(tx, tenant, dev.id);
      if (dev.deviceType !== 'SMART_LOCK') {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Target device must be a SMART_LOCK');
      }
      const code = input.passcodePlain || String(Math.floor(100000 + Math.random() * 899999));
      const created = await tx.lockPasswordAuth.create({
        data: {
          companyId: tenant.companyId,
          deviceId,
          outPasswordId: `EXT-PWD-${randomUUID().slice(0, 6).toUpperCase()}`,
          holderName: input.holderName,
          authMode: input.authMode,
          passwordType: input.passwordType,
          credentialEncrypted: encryptPii(code),
          status: 'ACTIVE',
          autoFrozen: false,
          contractId: input.contractId ?? null,
          validStartAt: new Date(input.validStartAt),
          validEndAt: new Date(input.validEndAt),
        },
      });
      return {
        id: created.id,
        outPasswordId: created.outPasswordId,
        holderName: created.holderName,
        status: created.status,
        validStartAt: created.validStartAt.toISOString(),
        validEndAt: created.validEndAt.toISOString(),
      };
    });
  }

  async toggleLockPasswordFreeze(tenant: TenantContext, passwordId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.lockPasswordAuth.findUnique({ where: { id: passwordId } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Lock password not found');
      }
      await this.assertDeviceInScope(tx, tenant, existing.deviceId);
      const nextStatus = existing.status === 'FROZEN' ? 'ACTIVE' : 'FROZEN';
      const updated = await tx.lockPasswordAuth.update({
        where: { id: passwordId },
        data: { status: nextStatus, autoFrozen: nextStatus === 'FROZEN' },
      });
      return { id: updated.id, status: updated.status, autoFrozen: updated.autoFrozen };
    });
  }

  async listUtilityRules(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rows = await tx.utilityRuleConfig.findMany({ orderBy: { utilityType: 'asc' } });
      let visibleRows = rows;
      if (!isUnrestrictedScope(tenant)) {
        const allowedStores = new Set(resolveAllowedStoreIds(tenant) ?? []);
        const allowedRooms = await tx.room.findMany({
          where: buildPrimaryRoomOperationalScopeWhere(tenant),
          select: { id: true, housing: { select: { communityId: true } } },
        });
        const allowedRoomIds = new Set(allowedRooms.map((r) => r.id));
        const allowedCommunityIds = new Set(allowedRooms.map((r) => r.housing.communityId));
        visibleRows = rows.filter((r) => {
          if (r.scopeType === 'COMPANY') return true;
          if (r.scopeType === 'STORE') return allowedStores.has(r.scopeId);
          if (r.scopeType === 'ROOM') return allowedRoomIds.has(r.scopeId);
          if (r.scopeType === 'COMMUNITY') return allowedCommunityIds.has(r.scopeId);
          return false;
        });
      }
      return visibleRows.map((r) => ({
        id: r.id,
        scopeType: r.scopeType,
        scopeId: r.scopeId,
        utilityType: r.utilityType,
        payModel: r.payModel,
        accountMode: r.accountMode,
        basePrice: toRateStr(r.basePrice),
        surchargePrice: toRateStr(r.surchargePrice),
        hotWaterPrice: r.hotWaterPrice ? toRateStr(r.hotWaterPrice) : null,
        leaseStartClear: r.leaseStartClear,
        leaseEndClear: r.leaseEndClear,
        contractExpirePowerOff: r.contractExpirePowerOff,
        billOverduePowerOff: r.billOverduePowerOff,
        billOverdueDays: r.billOverdueDays,
        controlElectricOnWaterDebt: r.controlElectricOnWaterDebt,
        lowPowerProtectionEnabled: r.lowPowerProtectionEnabled,
        protectionStartHour: r.protectionStartHour,
        protectionEndHour: r.protectionEndHour,
        maxPowerWatts: r.maxPowerWatts,
        cutThreshold: toRateStr(r.cutThreshold),
        lowAlertThreshold: toRateStr(r.lowAlertThreshold),
        abnormalNotifyRoles: normalizeNotifyRoles(
          (r.publicShareConfig as { abnormalNotifyRoles?: unknown } | null)?.abnormalNotifyRoles,
        ),
      }));
    });
  }

  async upsertUtilityRule(
    tenant: TenantContext,
    input: {
      scopeType: 'COMPANY' | 'STORE' | 'COMMUNITY' | 'ROOM';
      scopeId?: string;
      utilityType: CanonicalIotType;
      payModel: 'PREPAID' | 'POSTPAID';
      accountMode: 'DEVICE' | 'ROOM';
      basePrice: string;
      surchargePrice: string;
      hotWaterPrice?: string | null;
      leaseStartClear: boolean;
      leaseEndClear: boolean;
      contractExpirePowerOff: boolean;
      billOverduePowerOff: boolean;
      billOverdueDays: number;
      controlElectricOnWaterDebt: boolean;
      lowPowerProtectionEnabled: boolean;
      protectionStartHour: number;
      protectionEndHour: number;
      maxPowerWatts?: number | null;
      cutThreshold: string;
      lowAlertThreshold: string;
      abnormalNotifyRoles?: NotifyRole[];
    },
  ) {
    const companyId = tenant.companyId;
    if (input.scopeType === 'COMPANY') {
      if (!isUnrestrictedScope(tenant)) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          '仅公司全局管理员可配置公司级水电计费规则',
        );
      }
    } else {
      if (!input.scopeId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.scopeId)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '非公司级计费规则必须提供有效的 scopeId',
        );
      }
    }
    const scopeId = input.scopeType === 'COMPANY' ? companyId : input.scopeId!;
    return this.prisma.withTenant(companyId, async (tx) => {
      if (input.scopeType === 'STORE') {
        assertStoreIdInTenantScope(tenant, scopeId, '关联门店不存在或超出数据权限范围');
        const store = await tx.storeFront.findFirst({ where: { id: scopeId, deletedAt: null }, select: { id: true } });
        if (!store) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
      } else if (input.scopeType === 'COMMUNITY') {
        const community = await tx.propertyCommunity.findFirst({ where: { id: scopeId, deletedAt: null }, select: { id: true } });
        if (!community) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联小区不存在');
        if (!isUnrestrictedScope(tenant)) {
          const allowedStores = resolveAllowedStoreIds(tenant) ?? [];
          const [hasInScope, hasOutOfScope] = await Promise.all([
            tx.housing.findFirst({
              where: { AND: [buildPrimaryHousingOperationalScopeWhere(tenant), { communityId: scopeId }] },
              select: { id: true },
            }),
            tx.housing.findFirst({
              where: { communityId: scopeId, deletedAt: null, storeId: { notIn: allowedStores } },
              select: { id: true },
            }),
          ]);
          if (!hasInScope || hasOutOfScope) {
            throw new DomainHttpException(
              HttpStatus.FORBIDDEN,
              ERROR_CODES.FORBIDDEN,
              '当前权限仅允许配置本门店/授权范围内专属小区的计费规则',
            );
          }
        }
      } else if (input.scopeType === 'ROOM') {
        const room = await tx.room.findFirst({ where: { id: scopeId, deletedAt: null }, select: { id: true } });
        if (!room) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
        await assertRoomOperationalInScope(tx, tenant, scopeId, '关联房间不存在或超出数据权限范围');
      }
      const existing = await tx.utilityRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_utilityType: {
            companyId,
            scopeType: input.scopeType,
            scopeId,
            utilityType: input.utilityType,
          },
        },
        select: { publicShareConfig: true },
      });
      const existingShare =
        existing?.publicShareConfig && typeof existing.publicShareConfig === 'object' && !Array.isArray(existing.publicShareConfig)
          ? (existing.publicShareConfig as Record<string, unknown>)
          : {};
      const nextNotifyRoles = normalizeNotifyRoles(
        input.abnormalNotifyRoles !== undefined ? input.abnormalNotifyRoles : existingShare.abnormalNotifyRoles,
      );
      const nextPublicShareConfig = {
        ...existingShare,
        abnormalNotifyRoles: nextNotifyRoles,
      } as Prisma.InputJsonValue;

      const saved = await tx.utilityRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_utilityType: {
            companyId,
            scopeType: input.scopeType,
            scopeId,
            utilityType: input.utilityType,
          },
        },
        create: {
          companyId,
          scopeType: input.scopeType,
          scopeId,
          utilityType: input.utilityType,
          payModel: input.payModel,
          accountMode: input.accountMode,
          basePrice: input.basePrice,
          surchargePrice: input.surchargePrice,
          hotWaterPrice: input.hotWaterPrice ?? null,
          publicShareConfig: nextPublicShareConfig,
          leaseStartClear: input.leaseStartClear,
          leaseEndClear: input.leaseEndClear,
          contractExpirePowerOff: input.contractExpirePowerOff,
          billOverduePowerOff: input.billOverduePowerOff,
          billOverdueDays: input.billOverdueDays,
          controlElectricOnWaterDebt: input.controlElectricOnWaterDebt,
          lowPowerProtectionEnabled: input.lowPowerProtectionEnabled,
          protectionStartHour: input.protectionStartHour,
          protectionEndHour: input.protectionEndHour,
          maxPowerWatts: input.maxPowerWatts ?? null,
          cutThreshold: input.cutThreshold,
          lowAlertThreshold: input.lowAlertThreshold,
        },
        update: {
          payModel: input.payModel,
          accountMode: input.accountMode,
          basePrice: input.basePrice,
          surchargePrice: input.surchargePrice,
          hotWaterPrice: input.hotWaterPrice ?? null,
          publicShareConfig: nextPublicShareConfig,
          leaseStartClear: input.leaseStartClear,
          leaseEndClear: input.leaseEndClear,
          contractExpirePowerOff: input.contractExpirePowerOff,
          billOverduePowerOff: input.billOverduePowerOff,
          billOverdueDays: input.billOverdueDays,
          controlElectricOnWaterDebt: input.controlElectricOnWaterDebt,
          lowPowerProtectionEnabled: input.lowPowerProtectionEnabled,
          protectionStartHour: input.protectionStartHour,
          protectionEndHour: input.protectionEndHour,
          maxPowerWatts: input.maxPowerWatts ?? null,
          cutThreshold: input.cutThreshold,
          lowAlertThreshold: input.lowAlertThreshold,
        },
      });

      if (input.scopeType === 'ROOM' && input.scopeId && input.abnormalNotifyRoles) {
        await tx.smartDevice.updateMany({
          where: { roomId: input.scopeId, deviceType: input.utilityType },
          data: { abnormalNotifyRoles: nextNotifyRoles as Prisma.InputJsonValue },
        });
      }

      await appendAuditLog(tx, {
        companyId,
        entityType: 'UtilityRuleConfig',
        entityId: saved.id,
        actionCode: 'IOT_UTILITY_RULE_UPSERTED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          scopeType: saved.scopeType,
          scopeId: saved.scopeId,
          utilityType: saved.utilityType,
          abnormalNotifyRoles: nextNotifyRoles,
        },
      });

      return {
        id: saved.id,
        scopeType: saved.scopeType,
        scopeId: saved.scopeId,
        utilityType: saved.utilityType,
        basePrice: toRateStr(saved.basePrice),
        controlElectricOnWaterDebt: saved.controlElectricOnWaterDebt,
        billOverduePowerOff: saved.billOverduePowerOff,
        abnormalNotifyRoles: nextNotifyRoles,
        notifyTargets: nextNotifyRoles,
      };
    });
  }

  async receiveWebhook(brandNo: string) {
    const brand = await this.prisma.runtime.platformIotBrand.findUnique({ where: { brandNo } });
    if (!brand) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, `Unknown brandNo ${brandNo}`);
    }
    return { accepted: true, brandNo: brand.brandNo, adapterKey: brand.adapterKey, receivedAt: new Date().toISOString() };
  }

  async enforceUtilityRules(
    tenant: TenantContext,
    input: { simulatedHour?: number; dryRun?: boolean },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rules = await tx.utilityRuleConfig.findMany();
      const companyElec = rules.find((r) => r.utilityType === 'ELECTRICITY_METER' && r.scopeType === 'COMPANY');
      const companyWater = rules.find((r) => r.utilityType === 'COLD_WATER_METER' && r.scopeType === 'COMPANY');

      const currentHour = input.simulatedHour ?? new Date().getHours();
      const startHour = companyElec?.protectionStartHour ?? 18;
      const endHour = companyElec?.protectionEndHour ?? 9;
      const inProtectionWindow = Boolean(
        companyElec?.lowPowerProtectionEnabled && isInPowerProtectionWindow(currentHour, startHour, endHour),
      );

      const scopeWhere = this.buildSmartDeviceScopeWhere(tenant);
      const devices = await tx.smartDevice.findMany({
        where: scopeWhere,
        include: {
          room: {
            select: {
              id: true,
              roomNumber: true,
              leaseState: true,
              housing: { select: { doorNumber: true, community: { select: { communityName: true } } } },
            },
          },
        },
      });
      const elecMeters = devices.filter((d) => d.deviceType === 'ELECTRICITY_METER' && d.relayState === 1 && d.roomId);

      const overdueBills = await tx.financeBill.findMany({
        where: {
          deletedAt: null,
          roomId: { not: null },
          billStatus: { in: ['PENDING', 'OVERDUE', 'PARTIAL'] },
          isOverdue: true,
          // 已退租客的结转原单可能因红冲恢复逾期，不能据此给该房间拉闸。
          NOT: { contract: { contractStatus: 'SETTLED_CLOSED' }, items: { some: carriedBillItemWhere } },
        },
        select: { roomId: true, overdueDays: true, billCode: true },
      });

      const actions: Array<{
        deviceId: string;
        deviceSerialNo: string;
        roomLabel: string;
        trigger: string;
        outcome: 'POWERED_OFF' | 'WOULD_POWER_OFF' | 'SKIPPED_NIGHT_PROTECTION';
        reason: string;
      }> = [];

      for (const meter of elecMeters) {
        const roomElecRule =
          rules.find((r) => r.utilityType === 'ELECTRICITY_METER' && r.scopeType === 'ROOM' && r.scopeId === meter.roomId) ??
          companyElec;
        const roomWaterRule =
          rules.find((r) => r.utilityType === 'COLD_WATER_METER' && r.scopeType === 'ROOM' && r.scopeId === meter.roomId) ??
          companyWater;

        const roomLabel = meter.room
          ? `${meter.room.housing.community.communityName} ${meter.room.housing.doorNumber} · ${meter.room.roomNumber}`
          : meter.deviceSerialNo;

        let matchedTrigger: { code: string; msg: string } | null = null;

        // 1. Cross-device Water-Debt -> Power-Off (以电控水)
        if (roomWaterRule?.controlElectricOnWaterDebt && meter.roomId) {
          const cutThresh = Number(roomWaterRule.cutThreshold.toString());
          const debtWater = devices.find(
            (w) =>
              w.roomId === meter.roomId &&
              (w.deviceType === 'COLD_WATER_METER' || w.deviceType === 'HOT_WATER_METER') &&
              ((w.surplusQuantity !== null && Number(w.surplusQuantity.toString()) <= cutThresh) ||
                (w.unpaidQuantity !== null && Number(w.unpaidQuantity.toString()) > 0)),
          );
          if (debtWater) {
            matchedTrigger = {
              code: 'WATER_DEBT_LINKED_POWER_OFF',
              msg: `水表 ${debtWater.deviceSerialNo} 欠费/低于阈值(${cutThresh})，触发以电控水联动拉闸`,
            };
          }
        }

        // 2. Overdue Bill -> Auto Power-Off
        if (!matchedTrigger && roomElecRule?.billOverduePowerOff && meter.roomId) {
          const minDays = roomElecRule.billOverdueDays ?? 3;
          const overdue = overdueBills.find((b) => b.roomId === meter.roomId && b.overdueDays >= minDays);
          if (overdue) {
            matchedTrigger = {
              code: 'BILL_OVERDUE_POWER_OFF',
              msg: `账单 ${overdue.billCode} 逾期 ${overdue.overdueDays} 天（>=${minDays}天），触发自动拉闸断电`,
            };
          }
        }

        // 3. Contract Expired -> Auto Power-Off
        if (!matchedTrigger && roomElecRule?.contractExpirePowerOff && meter.room?.leaseState === 'EXPIRED') {
          matchedTrigger = {
            code: 'CONTRACT_EXPIRED_POWER_OFF',
            msg: '房间合同已到期未续未退，触发自动断电保护',
          };
        }

        if (!matchedTrigger) continue;

        if (inProtectionWindow) {
          actions.push({
            deviceId: meter.id,
            deviceSerialNo: meter.deviceSerialNo,
            roomLabel,
            trigger: matchedTrigger.code,
            outcome: 'SKIPPED_NIGHT_PROTECTION',
            reason: `当前 ${currentHour}:00 处于保电时段 (${startHour}:00–${endHour}:00)，暂缓拉闸：${matchedTrigger.msg}`,
          });
          continue;
        }

        if (!input.dryRun) {
          await tx.smartDevice.update({
            where: { id: meter.id },
            data: {
              relayState: 0,
              abnormalCode: matchedTrigger.code,
              abnormalMessage: matchedTrigger.msg,
              lastSyncedAt: new Date(),
            },
          });
          await appendOutboxEvent(tx, tenant.companyId, 'SmartDevice', meter.id, 'iot.auto_power_off', {
            trigger: matchedTrigger.code,
            deviceSerialNo: meter.deviceSerialNo,
            roomId: meter.roomId,
            actorMemberId: tenant.memberId,
          });
        }

        actions.push({
          deviceId: meter.id,
          deviceSerialNo: meter.deviceSerialNo,
          roomLabel,
          trigger: matchedTrigger.code,
          outcome: input.dryRun ? 'WOULD_POWER_OFF' : 'POWERED_OFF',
          reason: matchedTrigger.msg,
        });
      }

      return {
        evaluatedAt: new Date().toISOString(),
        currentHour,
        inProtectionWindow,
        protectionWindowLabel: `${startHour}:00–${endHour}:00`,
        triggeredCount: actions.length,
        executedCount: actions.filter((a) => a.outcome === 'POWERED_OFF').length,
        skippedCount: actions.filter((a) => a.outcome === 'SKIPPED_NIGHT_PROTECTION').length,
        actions,
      };
    });
  }

  async unbindDevice(tenant: TenantContext, deviceId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.smartDevice.findUnique({ where: { id: deviceId } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Smart device not found');
      }
      await this.assertDeviceInScope(tx, tenant, existing.id);
      await tx.smartDevice.delete({ where: { id: deviceId } });
      return { id: deviceId, deviceSerialNo: existing.deviceSerialNo, unbound: true };
    });
  }
}

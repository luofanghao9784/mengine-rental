import { HttpStatus, Injectable } from '@nestjs/common';
import {
  AUTH_CODES,
  CreateSystemAnnouncementSchema,
  ERROR_CODES,
  SaveHomepageSettingsSchema,
  SaveWorkbenchViewSchema,
} from '@mengine/contracts';
import { Prisma, type TenantTxClient } from '@mengine/database';
import { addMoney, buildRoomDataScopeWhere, REDACTED_MONEY, redactAggregate, redactMoney, redactText, subMoney, toDecimal, toMoneyStr } from '@mengine/domain-rules';
import {
  buildContractOperationalScopeWhere,
  buildFinanceBillScopeWhere,
  buildFinanceFlowScopeWhere,
  buildPrimaryHousingOperationalScopeWhere,
  buildPrimaryRoomOperationalScopeWhere,
  isUnrestrictedScope,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import {
  financeBillNameRelations,
  flowRemarkBillSelect,
  loadFinanceRedactionActor,
  redactBillAmount,
  redactFinanceBillName,
  resolveFinanceBillAmountVisible,
  resolveTenantNameVisible,
  roomTenantNameSelect,
} from '../finance/finance-bill-redaction';
import { projectFinanceAuditAlerts } from '../finance/finance-flow-alert-projection';
import { FinanceService } from '../finance/finance.service';
import { stageCandidateWindows, stageFlowBatchSize, stageReceiptsByFlow, visibleWorkbenchStageFlowIds } from '../finance/landlord-stage-receipt';
import { deriveRoomVacantDays, loadRoomVacantSinceMap, loadVacancyLossVisibility } from '../property/vacant-days.helper';

const SHANGHAI_OFFSET_MS = 8 * 3600_000;
const WORKBENCH_VIEW_CODE = 'WORKBENCH_VIEW';
const WORKBENCH_HOME_SETTINGS_VIEW_CODE = 'WORKBENCH_HOME_SETTINGS';

export type HomepageSettingsPayload = ReturnType<typeof SaveHomepageSettingsSchema.parse>;

const DEFAULT_HOME_SETTINGS: HomepageSettingsPayload = SaveHomepageSettingsSchema.parse({});

function canViewRoomMemos(tenant: TenantContext): boolean {
  return tenant.isSuperManager || tenant.authCodes.includes(AUTH_CODES.LEASE_HOUSING_VIEW);
}

function toShanghaiDateStr(d: Date): string {
  return new Date(d.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

function addDaysDateStr(baseStr: string, days: number): string {
  const dt = new Date(`${baseStr}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function diffDaysStr(aStr: string, bStr: string): number {
  const a = new Date(`${aStr}T00:00:00.000Z`).getTime();
  const b = new Date(`${bStr}T00:00:00.000Z`).getTime();
  return Math.round((a - b) / 86400_000);
}

function getMondayDateStr(todayStr: string): string {
  const dt = new Date(`${todayStr}T00:00:00.000Z`);
  const day = dt.getUTCDay();
  const offset = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + offset);
  return dt.toISOString().slice(0, 10);
}

function getLastNMonths(todayStr: string, n: number): Array<{ key: string; label: string }> {
  const [y0, m0] = todayStr.split('-').map(Number);
  const res: Array<{ key: string; label: string }> = [];
  for (let i = 0; i < n; i += 1) {
    const dt = new Date(Date.UTC(y0, m0 - 1 - i, 1));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    res.push({
      key: `${y}-${String(m).padStart(2, '0')}`,
      label: `${m}月`,
    });
  }
  return res;
}

function getNextNMonths(todayStr: string, n: number): Array<{ key: string; label: string }> {
  const [y0, m0] = todayStr.split('-').map(Number);
  const res: Array<{ key: string; label: string }> = [];
  for (let i = 1; i <= n; i += 1) {
    const dt = new Date(Date.UTC(y0, m0 - 1 + i, 1));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    res.push({
      key: `${y}-${String(m).padStart(2, '0')}`,
      label: `${m}月`,
    });
  }
  return res;
}

export interface AgingBucketAccumulator {
  totalAmount: string;
  todayAmount: string;
  d1_3Amount: string;
  d4_10Amount: string;
  d10plusAmount: string;
}

type Contribution = { amount: string; visible: boolean };
type AmountBuckets<K extends string> = Record<K, Contribution[]>;

function sumBuckets<K extends string>(buckets: AmountBuckets<K>): Record<K, string> {
  const totals = {} as Record<K, string>;
  for (const key in buckets) totals[key] = redactAggregate(buckets[key]);
  return totals;
}

function createAgingAccumulator(): AmountBuckets<keyof AgingBucketAccumulator> {
  return { totalAmount: [], todayAmount: [], d1_3Amount: [], d4_10Amount: [], d10plusAmount: [] };
}

function pushToAging(acc: ReturnType<typeof createAgingAccumulator>, debt: Contribution, overdueDays: number) {
  acc.totalAmount.push(debt);
  if (overdueDays <= 0) acc.todayAmount.push(debt);
  else if (overdueDays <= 3) acc.d1_3Amount.push(debt);
  else if (overdueDays <= 10) acc.d4_10Amount.push(debt);
  else acc.d10plusAmount.push(debt);
}

function createMonthAccumulator(): AmountBuckets<'total' | 'settled' | 'unsettled' | 'badDebt'> {
  return { total: [], settled: [], unsettled: [], badDebt: [] };
}

function forecastAmount(items: Contribution[]): number | typeof REDACTED_MONEY {
  const total = redactAggregate(items);
  return total === REDACTED_MONEY ? REDACTED_MONEY : Number(total);
}

type BizKey = 'WHOLE' | 'JOINT' | 'CENTRALIZED';

const WORK_ORDER_STATUS_LABELS: Record<string, string> = {
  SUBMITTED: '待派单',
  DISPATCHED: '已派单',
  PROCESSING: '处理中',
  PENDING_ACCEPTANCE: '待验收',
  CLOSED_ARCHIVED: '已完成',
  CANCELLED: '已取消',
};

const SOURCE_CHANNEL_LABELS: Record<string, string> = {
  mini_program: '微信小程序',
  '58': '58同城',
  intermediary: '中介合作',
  friend_referral: '老客转介绍',
  online: '线上推广',
  walk_in: '上门咨询',
  other: '其他渠道',
};

@Injectable()
export class WorkbenchService {
  constructor(private readonly prisma: TenantPrismaService, private readonly finance: FinanceService) {}

  private async readFlowTotals(tx: TenantTxClient, tenant: TenantContext) {
    const { companyId } = tenant;
    const scope = buildFinanceFlowScopeWhere(tenant);
    const effective = { companyId, isReversed: false, natureCode: { not: 'REVERSAL' }, reversedFromFlowId: null };
    const ordinary = await tx.financeFlowRecord.groupBy({
      by: ['tradeDirection'], _sum: { tradeAmount: true }, _count: { _all: true },
      where: { AND: [scope, effective, { OR: [
        { tradeDirection: { not: 'PAYABLE' } }, { natureCode: { not: 'NORMAL' } }, { allocations: { some: {} } },
      ] }] },
    });
    const totals = {
      RECEIVABLE: { amount: '0.00', count: 0 },
      PAYABLE: { amount: '0.00', count: 0 },
    };
    for (const side of ordinary) {
      totals[side.tradeDirection] = { amount: toMoneyStr(side._sum.tradeAmount ?? 0), count: side._count._all };
    }
    const addPayments = (flows: { tradeAmount: Prisma.Decimal }[]) => {
      for (const flow of flows) totals.PAYABLE.amount = addMoney(totals.PAYABLE.amount, flow.tradeAmount);
      totals.PAYABLE.count += flows.length;
    };
    const select = { id: true, tradeAmount: true };
    const candidates = { ...effective, tradeDirection: 'PAYABLE', natureCode: 'NORMAL', allocations: { none: {} } } as const;
    let cursor: string | undefined;
    for (;;) {
      const batch = await tx.financeFlowRecord.findMany({
        where: { AND: [scope, candidates] }, select, orderBy: { id: 'asc' }, take: stageFlowBatchSize,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
      });
      const receipts = await stageReceiptsByFlow(tx, companyId, batch.map(f => f.id));
      const verified = await visibleWorkbenchStageFlowIds(tx, tenant, receipts);
      // 无证旧流保留原范围；有证（含坏证）不能靠审级命中绕过原单查权。
      addPayments(batch.filter(f => !receipts.has(f.id) || verified.has(f.id)));
      if (batch.length < stageFlowBatchSize) break;
      cursor = batch[batch.length - 1].id;
    }
    if (!isUnrestrictedScope(tenant) && (tenant.dataRange === 'SELF' || tenant.dataRange === 'GROUP' ||
        tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED')) {
      for await (const { candidateFlowIds } of stageCandidateWindows(tx, tenant, {})) {
        if (!candidateFlowIds.length) continue;
        const previous = await tx.financeFlowRecord.findMany({
          where: { AND: [scope, { companyId, id: { in: candidateFlowIds } }] }, select: { id: true },
        });
        const inOldScope = new Set(previous.map(f => f.id));
        const receipts = await stageReceiptsByFlow(tx, companyId, candidateFlowIds.filter(id => !inOldScope.has(id)));
        const verified = await visibleWorkbenchStageFlowIds(tx, tenant, receipts);
        if (verified.size) addPayments(await tx.financeFlowRecord.findMany({
          where: { companyId, id: { in: [...verified] } }, select,
        }));
      }
    }
    return totals;
  }

  async getOverview(
    tenant: TenantContext,
    opts?: { role?: string; futureRecvDays?: number; futurePayDays?: number },
  ) {
    const role = opts?.role === 'finance' || opts?.role === 'sales' ? opts.role : 'boss';
    const futureRecvDays = [4, 7, 15, 30].includes(Number(opts?.futureRecvDays)) ? Number(opts?.futureRecvDays) : 4;
    const futurePayDays = [4, 7, 15, 30].includes(Number(opts?.futurePayDays)) ? Number(opts?.futurePayDays) : 4;

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const now = new Date();
      const todayStr = toShanghaiDateStr(now);
      const weekStartStr = getMondayDateStr(todayStr);
      const monthStartStr = `${todayStr.slice(0, 7)}-01`;
      const monthKey = todayStr.slice(0, 7);
      const futureRecvLimitStr = addDaysDateStr(todayStr, futureRecvDays);
      const futurePayLimitStr = addDaysDateStr(todayStr, futurePayDays);
      const future30LimitStr = addDaysDateStr(todayStr, 30);

      const savedSettingsPref = await tx.userViewPreference.findFirst({
        where: { viewCode: WORKBENCH_HOME_SETTINGS_VIEW_CODE, isDefault: true },
      });
      const homeSettings: HomepageSettingsPayload = savedSettingsPref?.filterConfig
        ? SaveHomepageSettingsSchema.parse(savedSettingsPref.filterConfig)
        : DEFAULT_HOME_SETTINGS;

      const unrestricted = isUnrestrictedScope(tenant);
      const allowedStores = resolveAllowedStoreIds(tenant);
      const storeFilter = allowedStores
        ? allowedStores.length === 1
          ? allowedStores[0]
          : { in: allowedStores }
        : undefined;
      const primaryRoomScope = buildPrimaryRoomOperationalScopeWhere(tenant);
      const primaryHousingScope = buildPrimaryHousingOperationalScopeWhere(tenant);

      const dataScope = role === 'boss' ? homeSettings.bossDataScope : role === 'finance' ? homeSettings.financeDataScope : 'ALL';
      const baseRoomScopeWhere: Prisma.RoomWhereInput =
        dataScope === 'VISIBLE_ROOMS'
          ? (buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput)
          : dataScope === 'SELF_ONLY'
            ? {
                deletedAt: null,
                OR: [{ salesmanMemberId: tenant.memberId }, { butlerMemberId: tenant.memberId }],
              }
            : { deletedAt: null };
      const roomScopeWhere: Prisma.RoomWhereInput = unrestricted
        ? baseRoomScopeWhere
        : { AND: [primaryRoomScope, baseRoomScopeWhere] };

      const [
        rooms,
        housings,
        allContracts,
        allBills,
        flowTotals,
        devices,
        workOrders,
        approvals,
        alerts,
        memos,
        reserveHousings,
        reserveCustomers,
        complains,
        listings,
        announcements,
        members,
        deliveries,
        financeActor,
      ] = await Promise.all([
        tx.room.findMany({
          where: roomScopeWhere,
          include: {
            housing: { include: { community: { select: { communityName: true } } } },
            butler: { select: { displayName: true } },
          },
        }),
        tx.housing.findMany({
          where: primaryHousingScope,
          select: { id: true, businessType: true, huxing: true, ownerFloorPrice: true, salesmanMemberId: true, butlerMemberId: true },
        }),
        tx.contractTreaty.findMany({
          where: buildContractOperationalScopeWhere(tenant),
          include: {
            salesman: { select: { id: true, displayName: true } },
            room: { select: { ...roomTenantNameSelect, ownerFloorPrice: true, pricingAmount: true } },
          },
          orderBy: { createdAt: 'desc' },
        }),
        tx.financeBill.findMany({
          where: { AND: [buildFinanceBillScopeWhere(tenant), { billStatus: { not: 'CANCELLED' } }] },
          include: { ...financeBillNameRelations, items: flowRemarkBillSelect.items },
          orderBy: [{ tradeDate: 'asc' }, { createdAt: 'desc' }],
        }),
        this.readFlowTotals(tx, tenant),
        tx.smartDevice.findMany({
          where: unrestricted
            ? {}
            : {
                OR: [
                  ...(storeFilter ? [{ storeId: storeFilter }] : []),
                  { room: primaryRoomScope },
                  { housing: primaryHousingScope },
                ],
              },
          select: {
            id: true,
            deviceType: true,
            onlineState: true,
            relayState: true,
            lowBatteryFlag: true,
            surplusQuantity: true,
          },
        }),
        tx.repairWorkOrder.findMany({
          where: unrestricted
            ? { deletedAt: null }
            : tenant.dataRange === 'SELF' || tenant.dataRange === 'GROUP' || tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED'
              ? {
                  deletedAt: null,
                  ...(storeFilter ? { storeId: storeFilter } : {}),
                  OR: [
                    { butlerMemberId: tenant.memberId },
                    { assigneeMemberId: tenant.memberId },
                    { dispatcherMemberId: tenant.memberId },
                    { room: primaryRoomScope },
                  ],
                }
              : { deletedAt: null, ...(storeFilter ? { storeId: storeFilter } : {}) },
          select: { kind: true, orderStatus: true, categoryCode: true, createdAt: true },
        }),
        tx.approvalInstance.findMany({
          where: unrestricted
            ? {}
            : {
                OR: [...(storeFilter ? [{ storeId: storeFilter }] : []), { applicantMemberId: tenant.memberId }],
              },
          select: { bizScene: true, auditStatus: true, submittedAt: true },
        }),
        tx.auditTodoAlert.findMany({
          where: unrestricted ? {} : { targetMemberId: tenant.memberId },
          orderBy: { createdAt: 'desc' },
          take: 60,
        }),
        canViewRoomMemos(tenant)
          ? tx.roomMemoReminder.findMany({
              where: {
                room: { AND: [primaryRoomScope, buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput] },
              },
              orderBy: [{ isCompleted: 'asc' }, { remindAt: 'asc' }],
              take: 60,
            })
          : [],
        tx.reserveHousing.findMany({
          where: {
            deletedAt: null,
            ...(!unrestricted && storeFilter ? { storeId: storeFilter } : {}),
          },
          select: { plateType: true, auditStatus: true, businessType: true, sourceChannelCode: true, createdAt: true, salesmanMemberId: true },
        }),
        tx.reserveCustomer.findMany({
          where: {
            deletedAt: null,
            ...(!unrestricted && storeFilter ? { storeId: storeFilter } : {}),
          },
          select: { demandKind: true, clientState: true, sourceChannelCode: true, createdAt: true },
        }),
        tx.weChatComplain.findMany({
          where: unrestricted ? {} : { OR: [{ roomId: null }, { room: primaryRoomScope }] },
          select: { isHandled: true, isClosed: true },
        }),
        tx.wechatHouseListing.findMany({
          where: unrestricted ? {} : { room: primaryRoomScope },
          select: { publishStatus: true },
        }),
        tx.systemAnnouncement.findMany({
          where: { deletedAt: null },
          orderBy: [{ isPinned: 'desc' }, { publishedAt: 'desc' }],
          take: 30,
        }),
        tx.companyMember.findMany({
          where: {
            employmentStatus: { in: ['PROBATION', 'ACTIVE'] },
            ...(!unrestricted && storeFilter ? { storeId: storeFilter } : {}),
          },
          select: { id: true, displayName: true },
        }),
        tx.roomDeliveryAsset.findMany({
          where: unrestricted ? {} : { room: primaryRoomScope },
          select: { roomId: true },
        }),
        loadFinanceRedactionActor(tx, tenant),
      ]);

      const scopedRoomIds = new Set(rooms.map((r) => r.id));
      const memberNameMap = new Map(members.map((m) => [m.id, m.displayName]));
      const deliveryRoomSet = new Set(deliveries.map((d) => d.roomId));
      /** 求购客源不进入「租客意向」「租客来源」；储备客源总数仍按原口径（含求购）。 */
      const rentReserveCustomers = reserveCustomers.filter((c) => c.demandKind === 'RENT');

      // Apply role/homeSettings scoping to contracts & bills when narrowed
      const matchesScopeContract = (c: (typeof allContracts)[number]) => {
        if (dataScope === 'SELF_ONLY') {
          return c.salesmanMemberId === tenant.memberId || c.housekeeperMemberId === tenant.memberId;
        }
        if (dataScope === 'VISIBLE_ROOMS' && c.roomId) {
          return scopedRoomIds.has(c.roomId);
        }
        return true;
      };
      const contracts = allContracts.filter(matchesScopeContract);

      const salesNoneMode = role === 'sales' && homeSettings.salesStatsModes.includes('NONE');
      const matchesBillScope = (b: (typeof allBills)[number]) => {
        if (salesNoneMode) return false;
        if (role === 'sales') {
          const modes = homeSettings.salesStatsModes;
          const byButler = modes.includes('BY_BUTLER') && b.butlerMemberId === tenant.memberId;
          const selfOut = modes.includes('SELF_OUT') && b.salesmanMemberId === tenant.memberId && b.tradeDirection === 'RECEIVABLE';
          const selfIn = modes.includes('SELF_IN') && b.salesmanMemberId === tenant.memberId && b.tradeDirection === 'PAYABLE';
          return byButler || selfOut || selfIn;
        }
        if (dataScope === 'SELF_ONLY') {
          return b.salesmanMemberId === tenant.memberId || b.butlerMemberId === tenant.memberId;
        }
        if (dataScope === 'VISIBLE_ROOMS' && b.roomId) {
          return scopedRoomIds.has(b.roomId);
        }
        return true;
      };
      const bills = allBills.filter(matchesBillScope);

      // ----------------------------------------------------------------------
      // 1. Housing Overview, Occupancy, Vacancy & Residual Value
      // ----------------------------------------------------------------------
      const vacantSinceMap = await loadRoomVacantSinceMap(tx, rooms);
      const lossVisible = await loadVacancyLossVisibility(tx, tenant);
      let allLossesVisible = true;
      let allDurationsKnown = true;
      const roomVacantDaysMap = new Map<string, number | null>();
      for (const r of rooms) {
        roomVacantDaysMap.set(r.id, deriveRoomVacantDays(r, vacantSinceMap, now));
      }

      const validRooms = rooms.filter((r) => !r.isFrozen);
      const frozenRooms = rooms.filter((r) => r.isFrozen);

      const housingBizCounts: Record<BizKey, { valid: number; total: number; leased: number; vacant: number; reserved: number; expired: number }> = {
        WHOLE: { valid: 0, total: 0, leased: 0, vacant: 0, reserved: 0, expired: 0 },
        JOINT: { valid: 0, total: 0, leased: 0, vacant: 0, reserved: 0, expired: 0 },
        CENTRALIZED: { valid: 0, total: 0, leased: 0, vacant: 0, reserved: 0, expired: 0 },
      };

      const vacancyBuckets = { d0_7: 0, d8_15: 0, d16_30: 0, d30plus: 0 };
      const tagMap = new Map<string, number>();
      let missingPriceCount = 0;
      let missingLowPriceCount = 0;
      let missingDeliveryCount = 0;
      let dirtyCount = 0;
      let configuringCount = 0;

      const vacantRoomsList: Array<{
        roomId: string;
        address: string;
        businessType: string;
        pricingAmount: string;
        vacantDays: number | null;
        butlerName: string;
        leaseState: string;
      }> = [];

      for (const r of rooms) {
        const derivedVacantDays = roomVacantDaysMap.get(r.id) ?? null;
        const b = housingBizCounts[r.businessType];
        if (b) b.total += 1;
        if (r.isDirty) dirtyCount += 1;
        if (r.isConfiguring) configuringCount += 1;
        if (Number(r.pricingAmount) <= 0) missingPriceCount += 1;
        if (!r.lowPriceAmount) missingLowPriceCount += 1;
        if (!deliveryRoomSet.has(r.id)) missingDeliveryCount += 1;

        if (Array.isArray(r.houseTags)) {
          for (const t of r.houseTags) {
            const label = String(t).trim();
            if (label) tagMap.set(label, (tagMap.get(label) || 0) + 1);
          }
        }

        if (r.isFrozen) continue;
        if (b) {
          b.valid += 1;
          if (r.leaseState === 'LEASED') b.leased += 1;
          else if (r.leaseState === 'VACANT') b.vacant += 1;
          else if (r.leaseState === 'RESERVED') b.reserved += 1;
          else if (r.leaseState === 'EXPIRED') b.expired += 1;
        }

        if (r.leaseState === 'VACANT') {
          const visible = lossVisible(r);
          if (!visible) allLossesVisible = false;
          if (derivedVacantDays === null) allDurationsKnown = false;
          else if (derivedVacantDays <= 7) vacancyBuckets.d0_7 += 1;
          else if (derivedVacantDays <= 15) vacancyBuckets.d8_15 += 1;
          else if (derivedVacantDays <= 30) vacancyBuckets.d16_30 += 1;
          else vacancyBuckets.d30plus += 1;

          const commName = r.housing?.community?.communityName || '';
          const door = r.housing?.doorNumber || '';
          const rm = r.roomNumber ? ` · ${r.roomNumber}` : '';
          vacantRoomsList.push({
            roomId: r.id,
            address: `${commName} ${door}${rm}`.trim(),
            businessType: r.businessType,
            pricingAmount: redactMoney(r.pricingAmount, visible)!,
            vacantDays: derivedVacantDays,
            butlerName: r.butler?.displayName || '未分配',
            leaseState: r.leaseState,
          });
        }
      }
      vacantRoomsList.sort((a, b) => (b.vacantDays ?? -1) - (a.vacantDays ?? -1));

      const validTotal = validRooms.length;
      const validLeased = validRooms.filter((r) => r.leaseState === 'LEASED').length;
      const validVacant = validRooms.filter((r) => r.leaseState === 'VACANT').length;
      const validReserved = validRooms.filter((r) => r.leaseState === 'RESERVED').length;
      const validExpired = validRooms.filter((r) => r.leaseState === 'EXPIRED').length;
      const totalVacantDaysThisPeriod = validRooms.reduce(
        (acc, r) => acc + (r.leaseState === 'VACANT' ? Math.min(30, roomVacantDaysMap.get(r.id) ?? 0) : 0),
        0,
      );
      const monthlyVacancyRate = !allDurationsKnown ? null :
        validTotal > 0 ? Number(((totalVacantDaysThisPeriod / (validTotal * 30)) * 100).toFixed(2)) : 0;

      // Empty room monthly loss estimate across last 6 months (uses daily rent * monthly vacant days for current month, 0 otherwise if no vacant rooms)
      const currentMonthLoss = validRooms
        .filter((r) => r.leaseState === 'VACANT' && (roomVacantDaysMap.get(r.id) ?? 0) > 0)
        .reduce((sum, r) => {
          const daysInMonth = Math.min(30, roomVacantDaysMap.get(r.id) ?? 0);
          return addMoney(sum, toMoneyStr(toDecimal(r.pricingAmount).div(30).mul(daysInMonth)));
        }, '0.00');
      const last6Months = getLastNMonths(todayStr, 6);
      const last6MonthsLossSeries = !allLossesVisible || !allDurationsKnown ? [] : last6Months.map((m, idx) => ({
        month: m.key,
        label: m.label,
        amount: idx === 0 ? Number(currentMonthLoss) : 0,
      }));

      // Layout (huxing) distribution
      const layoutMap = new Map<string, number>();
      for (const h of housings) {
        const key = h.huxing || '标准户型';
        layoutMap.set(key, (layoutMap.get(key) || 0) + 1);
      }

      // ----------------------------------------------------------------------
      // 2. Finance KPIs, Aging, Future Cashflow & 8-Tab Reminder Details
      // ----------------------------------------------------------------------
      const futureReceivable: Contribution[] = [];
      const futurePayable: Contribution[] = [];
      // 现有“租客欠款”KPI 统计全部逾期应收，而租客账龄仅统计非房东的应收。
      const overdueReceivable: Contribution[] = [];
      const monthReceivable = createMonthAccumulator();
      const monthPayable = createMonthAccumulator();
      const dueReceivableAging = createAgingAccumulator();
      const duePayableAging = createAgingAccumulator();
      const overdueTenantAging = createAgingAccumulator();
      const overdueLandlordAging = createAgingAccumulator();

      const future4DaysArr = [1, 2, 3, 4].map((offset) => ({
        dayLabel: `第${offset}天`,
        date: addDaysDateStr(todayStr, offset),
        recv: [] as Contribution[],
        pay: [] as Contribution[],
      }));
      const next4Months = getNextNMonths(todayStr, 4);
      const monthForecast = () => new Map<string, AmountBuckets<'trade' | 'valid'>>(
        next4Months.map(m => [m.key, { trade: [], valid: [] }]),
      );
      const future4MonthsRecvMap = monthForecast();
      const future4MonthsPayMap = monthForecast();

      const reminderLists: {
        dueRecv: Array<Record<string, unknown>>;
        duePay: Array<Record<string, unknown>>;
        futureRecv: Array<Record<string, unknown>>;
        futurePay: Array<Record<string, unknown>>;
        overdueTenant: Array<Record<string, unknown>>;
        expiredTenant: Array<Record<string, unknown>>;
        todayExpireTenant: Array<Record<string, unknown>>;
        future30dTenant: Array<Record<string, unknown>>;
      } = {
        dueRecv: [],
        duePay: [],
        futureRecv: [],
        futurePay: [],
        overdueTenant: [],
        expiredTenant: [],
        todayExpireTenant: [],
        future30dTenant: [],
      };

      let tenantDepositHeld = '0.00';
      let landlordDepositPaid = '0.00';
      const earnest: Contribution[] = [];
      const canViewBills = tenant.isSuperManager || tenant.authCodes.includes(AUTH_CODES.FINANCE_BILL_VIEW);

      for (const b of bills) {
        const tradeStr = toShanghaiDateStr(b.tradeDate);
        const visible = canViewBills && resolveFinanceBillAmountVisible(financeActor, tenant, b);
        const debt = { amount: toMoneyStr(b.debtAmount), visible };
        const face = { amount: toMoneyStr(b.receivableAmount), visible };
        const isOpen = Number(b.debtAmount) > 0 && b.billStatus !== 'SETTLED';
        const isRecv = b.tradeDirection === 'RECEIVABLE';
        const daysPastDue = Math.max(0, diffDaysStr(todayStr, tradeStr));

        if (b.sourceType === 'DEPOSIT_EARNEST') {
          earnest.push(face);
        }

        if (tradeStr.slice(0, 7) === monthKey) {
          const target = isRecv ? monthReceivable : monthPayable;
          target.total.push(face);
          target.settled.push({ amount: toMoneyStr(b.realAmount), visible });
          target.unsettled.push(debt);
          if (b.isBadDebt) target.badDebt.push(debt);
        }

        const billRowSummary = {
          id: b.id,
          billCode: b.billCode,
          counterpartyName: redactFinanceBillName(financeActor, tenant, b),
          counterpartyType: b.counterpartyType,
          propertyAddress: b.propertyAddressSnapshot || '手工记账',
          tradeDate: tradeStr,
          amount: redactBillAmount(debt.amount, visible),
          overdueDays: b.overdueDays > 0 ? b.overdueDays : daysPastDue,
        };

        if (isOpen && tradeStr <= todayStr) {
          if (isRecv) {
            pushToAging(dueReceivableAging, debt, daysPastDue);
            reminderLists.dueRecv.push(billRowSummary);
            if (daysPastDue > 0 || b.isOverdue) {
              overdueReceivable.push(debt);
              if (b.counterpartyType === 'LANDLORD') {
                pushToAging(overdueLandlordAging, debt, daysPastDue);
              } else {
                pushToAging(overdueTenantAging, debt, daysPastDue);
                reminderLists.overdueTenant.push(billRowSummary);
              }
            }
          } else {
            pushToAging(duePayableAging, debt, daysPastDue);
            reminderLists.duePay.push(billRowSummary);
            if ((daysPastDue > 0 || b.isOverdue) && b.counterpartyType === 'LANDLORD') {
              pushToAging(overdueLandlordAging, debt, daysPastDue);
            }
          }
        }

        if (isOpen && tradeStr > todayStr) {
          if (isRecv && tradeStr <= futureRecvLimitStr) {
            futureReceivable.push(debt);
            reminderLists.futureRecv.push(billRowSummary);
          }
          if (!isRecv && tradeStr <= futurePayLimitStr) {
            futurePayable.push(debt);
            reminderLists.futurePay.push(billRowSummary);
          }
          const daySlot = future4DaysArr.find((d) => d.date === tradeStr);
          if (daySlot) {
            (isRecv ? daySlot.recv : daySlot.pay).push(debt);
          }
          const months = isRecv ? future4MonthsRecvMap : future4MonthsPayMap;
          const tradeMonth = months.get(tradeStr.slice(0, 7));
          if (tradeMonth) {
            tradeMonth.trade.push(debt);
            const validKey = b.billPeriodStart ? toShanghaiDateStr(b.billPeriodStart).slice(0, 7) : tradeStr.slice(0, 7);
            months.get(validKey)?.valid.push(debt);
          }
        }
      }

      // ----------------------------------------------------------------------
      // 3. Contracts, Expiry, Renewal Rate, Rent Spread, Residual Value & Perf
      // ----------------------------------------------------------------------
      const tenantContracts = contracts.filter((c) => c.rentType === 'TENANT_RECEIVABLE');
      const landlordContracts = contracts.filter((c) => c.rentType === 'LANDLORD_PAYABLE');

      const summarizeContracts = (list: typeof contracts) => {
        let toBeSigned = 0;
        let active = 0;
        let willExpire = 0;
        let expired = 0;
        for (const c of list) {
          const endStr = toShanghaiDateStr(c.contractEnd);
          if (c.contractStatus === 'TO_BE_SIGNED' || c.signStatus === 'PENDING_SIGN') {
            toBeSigned += 1;
          } else if (c.contractStatus === 'ACTIVE' || c.contractStatus === 'PENDING_AFTER_AUDIT') {
            if (endStr < todayStr) {
              expired += 1;
            } else {
              active += 1;
              if (endStr <= future30LimitStr) willExpire += 1;
            }
          } else if (c.contractStatus === 'CHECKING_OUT') {
            expired += 1;
          }
        }
        return { toBeSigned, active, willExpire, expired, total: list.length };
      };

      const tenantSummary = summarizeContracts(tenantContracts);
      const landlordSummary = summarizeContracts(landlordContracts);

      const expiredScopeContracts = role === 'sales' && homeSettings.salesSeeAllExpiring ? allContracts : contracts;
      const expiredTenantList = expiredScopeContracts.filter(
        (c) =>
          c.rentType === 'TENANT_RECEIVABLE' &&
          (c.contractStatus === 'ACTIVE' || c.contractStatus === 'CHECKING_OUT') &&
          toShanghaiDateStr(c.contractEnd) < todayStr,
      );
      const todayExpireTenantList = expiredScopeContracts.filter(
        (c) =>
          c.rentType === 'TENANT_RECEIVABLE' &&
          c.contractStatus === 'ACTIVE' &&
          toShanghaiDateStr(c.contractEnd) === todayStr,
      );
      const todayExpireLandlordList = expiredScopeContracts.filter(
        (c) =>
          c.rentType === 'LANDLORD_PAYABLE' &&
          c.contractStatus === 'ACTIVE' &&
          toShanghaiDateStr(c.contractEnd) === todayStr,
      );
      const future30dTenantList = expiredScopeContracts.filter((c) => {
        const endStr = toShanghaiDateStr(c.contractEnd);
        return (
          c.rentType === 'TENANT_RECEIVABLE' &&
          c.contractStatus === 'ACTIVE' &&
          endStr >= todayStr &&
          endStr <= future30LimitStr
        );
      });
      const future30dLandlordList = expiredScopeContracts.filter((c) => {
        const endStr = toShanghaiDateStr(c.contractEnd);
        return (
          c.rentType === 'LANDLORD_PAYABLE' &&
          c.contractStatus === 'ACTIVE' &&
          endStr >= todayStr &&
          endStr <= future30LimitStr
        );
      });

      const mapContractReminder = (c: (typeof contracts)[number]) => ({
        id: c.id,
        contractNo: c.contractNo,
        counterpartyName: redactText(
          c.counterpartyNameSnapshot,
          resolveTenantNameVisible(financeActor, tenant, c.room, c.businessType),
          'name',
        ) ?? c.counterpartyNameSnapshot,
        propertyAddress: c.propertyAddressSnapshot,
        contractEnd: toShanghaiDateStr(c.contractEnd),
        rentPrice: toMoneyStr(c.rentPrice),
      });
      reminderLists.expiredTenant = expiredTenantList.slice(0, 50).map(mapContractReminder);
      reminderLists.todayExpireTenant = todayExpireTenantList.slice(0, 50).map(mapContractReminder);
      reminderLists.future30dTenant = future30dTenantList.slice(0, 50).map(mapContractReminder);

      // Deposit totals & Rent spread & Residual value & Free rent days
      const spreadAcc: Record<BizKey, { sum: string; count: number }> = {
        WHOLE: { sum: '0.00', count: 0 },
        JOINT: { sum: '0.00', count: 0 },
        CENTRALIZED: { sum: '0.00', count: 0 },
      };
      const renewalAcc: Record<BizKey, { shouldCheckout: number; renewed: number }> = {
        WHOLE: { shouldCheckout: 0, renewed: 0 },
        JOINT: { shouldCheckout: 0, renewed: 0 },
        CENTRALIZED: { shouldCheckout: 0, renewed: 0 },
      };
      const residualByBiz: Record<BizKey, string> = { WHOLE: '0.00', JOINT: '0.00', CENTRALIZED: '0.00' };
      const liabilityByBiz: Record<BizKey, string> = { WHOLE: '0.00', JOINT: '0.00', CENTRALIZED: '0.00' };
      let freeRentSum = 0;
      let freeRentCount = 0;

      for (const c of tenantContracts) {
        if (c.contractStatus === 'ACTIVE') {
          tenantDepositHeld = addMoney(tenantDepositHeld, toMoneyStr(c.depositMoney));
          const biz = c.businessType as BizKey;
          const liab = liabilityByBiz[biz];
          if (liab !== undefined) {
            liabilityByBiz[biz] = addMoney(liabilityByBiz[biz], toMoneyStr(c.depositMoney));
          }
          const floor = c.room?.ownerFloorPrice;
          if (floor !== null && floor !== undefined) {
            const diff = toDecimal(c.rentPrice).sub(floor);
            if (spreadAcc[biz]) {
              spreadAcc[biz].sum = addMoney(spreadAcc[biz].sum, toMoneyStr(diff));
              spreadAcc[biz].count += 1;
            }
          }
          const monthsLeft = Math.max(0, Math.ceil(diffDaysStr(toShanghaiDateStr(c.contractEnd), todayStr) / 30));
          const monthlyMargin = floor !== null && floor !== undefined ? toDecimal(c.rentPrice).sub(floor) : toDecimal(0);
          if (monthlyMargin.gt(0) && residualByBiz[biz] !== undefined) {
            residualByBiz[biz] = addMoney(residualByBiz[biz], toMoneyStr(monthlyMargin.mul(monthsLeft)));
          }
        }
        const biz = c.businessType as BizKey;
        const endStr = toShanghaiDateStr(c.contractEnd);
        if (renewalAcc[biz]) {
          if (c.isRenewed || c.contractNature === 'RENEWAL') renewalAcc[biz].renewed += 1;
          if (endStr <= todayStr || c.isRenewed) renewalAcc[biz].shouldCheckout += 1;
        }
        if (c.freeRentDays > 0) {
          freeRentSum += c.freeRentDays;
          freeRentCount += 1;
        }
      }
      for (const c of landlordContracts) {
        if (c.contractStatus === 'ACTIVE') {
          landlordDepositPaid = addMoney(landlordDepositPaid, toMoneyStr(c.depositMoney));
          if (c.freeRentDays > 0) {
            freeRentSum += c.freeRentDays;
            freeRentCount += 1;
          }
        }
      }

      const calcBizAvgSpread = (biz: BizKey) =>
        spreadAcc[biz].count > 0 ? toMoneyStr(toDecimal(spreadAcc[biz].sum).div(spreadAcc[biz].count)) : '0.00';
      const totalSpreadCount = spreadAcc.WHOLE.count + spreadAcc.JOINT.count + spreadAcc.CENTRALIZED.count;
      const totalSpreadSum = addMoney(addMoney(spreadAcc.WHOLE.sum, spreadAcc.JOINT.sum), spreadAcc.CENTRALIZED.sum);
      const overallAvgSpread = totalSpreadCount > 0 ? toMoneyStr(toDecimal(totalSpreadSum).div(totalSpreadCount)) : '0.00';

      const totalShouldCheckout =
        renewalAcc.WHOLE.shouldCheckout + renewalAcc.JOINT.shouldCheckout + renewalAcc.CENTRALIZED.shouldCheckout;
      const totalRenewed = renewalAcc.WHOLE.renewed + renewalAcc.JOINT.renewed + renewalAcc.CENTRALIZED.renewed;
      const overallRenewalRate = totalShouldCheckout > 0 ? Math.round((totalRenewed / totalShouldCheckout) * 100) : 0;

      // Performance series helper (6m & 12m, company & personal & salesman ranking)
      const buildMonthlyPerf = (
        monthsList: Array<{ key: string; label: string }>,
        list: typeof contracts,
        dateMode: 'contractStart' | 'createdAt',
      ) =>
        monthsList.map((m) => {
          let newCount = 0;
          let renewCount = 0;
          for (const c of list) {
            const dStr = toShanghaiDateStr(dateMode === 'contractStart' ? c.contractStart : c.createdAt);
            if (dStr.slice(0, 7) !== m.key) continue;
            if (c.contractNature === 'RENEWAL') renewCount += 1;
            else newCount += 1;
          }
          return { month: m.key, label: m.label, newCount, renewCount };
        });

      const last12Months = getLastNMonths(todayStr, 12);
      const personalTenant = tenantContracts.filter((c) => c.salesmanMemberId === tenant.memberId);
      const personalLandlord = landlordContracts.filter((c) => c.salesmanMemberId === tenant.memberId);
      const storeTenant = tenantContracts.filter((c) => !tenant.storeId || c.storeId === tenant.storeId);
      const storeLandlord = landlordContracts.filter((c) => !tenant.storeId || c.storeId === tenant.storeId);

      const countPeriods = (list: typeof contracts, filterFn?: (c: (typeof contracts)[number]) => boolean) => {
        let today = 0;
        let week = 0;
        let month = 0;
        for (const c of list) {
          if (filterFn && !filterFn(c)) continue;
          const dStr = toShanghaiDateStr(c.createdAt);
          if (dStr === todayStr) today += 1;
          if (dStr >= weekStartStr && dStr <= todayStr) week += 1;
          if (dStr >= monthStartStr && dStr <= todayStr) month += 1;
        }
        return { today, week, month };
      };

      const salesmanRankingMap = new Map<
        string,
        { memberId: string; displayName: string; tenantDeals: number; landlordDeals: number; renewDeals: number; totalRent: string }
      >();
      for (const c of contracts) {
        const sid = c.salesmanMemberId || 'unassigned';
        const sname = c.salesman?.displayName || (sid !== 'unassigned' ? memberNameMap.get(sid) || '业务员' : '系统/未指定');
        const entry = salesmanRankingMap.get(sid) || {
          memberId: sid,
          displayName: sname,
          tenantDeals: 0,
          landlordDeals: 0,
          renewDeals: 0,
          totalRent: '0.00',
        };
        if (c.rentType === 'TENANT_RECEIVABLE') {
          if (c.contractNature === 'RENEWAL') entry.renewDeals += 1;
          else entry.tenantDeals += 1;
        } else {
          entry.landlordDeals += 1;
        }
        entry.totalRent = addMoney(entry.totalRent, toMoneyStr(c.rentPrice));
        salesmanRankingMap.set(sid, entry);
      }

      // Future 4 months expiry
      const future4MonthsTenantExpiry = next4Months.map((m) => ({
        month: m.key,
        label: m.label,
        count: tenantContracts.filter(
          (c) => c.contractStatus === 'ACTIVE' && toShanghaiDateStr(c.contractEnd).slice(0, 7) === m.key,
        ).length,
      }));
      const future4MonthsLandlordExpiry = next4Months.map((m) => ({
        month: m.key,
        label: m.label,
        count: landlordContracts.filter(
          (c) => c.contractStatus === 'ACTIVE' && toShanghaiDateStr(c.contractEnd).slice(0, 7) === m.key,
        ).length,
      }));

      // Landlord remaining contract term
      const landlordRemainingTerm = { lt3m: 0, m3_6: 0, m6_12: 0, gt12m: 0 };
      for (const c of landlordContracts.filter((x) => x.contractStatus === 'ACTIVE')) {
        const remDays = Math.max(0, diffDaysStr(toShanghaiDateStr(c.contractEnd), todayStr));
        if (remDays <= 90) landlordRemainingTerm.lt3m += 1;
        else if (remDays <= 180) landlordRemainingTerm.m3_6 += 1;
        else if (remDays <= 365) landlordRemainingTerm.m6_12 += 1;
        else landlordRemainingTerm.gt12m += 1;
      }

      // Contract term distributions
      const termBuckets = (list: typeof contracts) => {
        const acc = { within6m: 0, months6_12: 0, over12m: 0 };
        for (const c of list) {
          const days = Math.max(0, diffDaysStr(toShanghaiDateStr(c.contractEnd), toShanghaiDateStr(c.contractStart)));
          if (days <= 185) acc.within6m += 1;
          else if (days <= 370) acc.months6_12 += 1;
          else acc.over12m += 1;
        }
        return acc;
      };

      // ----------------------------------------------------------------------
      // 4. Smart Devices (4 exact QFT tabs)
      // ----------------------------------------------------------------------
      const lockDevices = devices.filter((d) => d.deviceType === 'SMART_LOCK');
      const elecDevices = devices.filter((d) => d.deviceType === 'ELECTRICITY_METER');
      const coldWaterDevices = devices.filter((d) => d.deviceType === 'COLD_WATER_METER');
      const hotWaterDevices = devices.filter((d) => d.deviceType === 'HOT_WATER_METER');

      const smartDevices = {
        SMART_LOCK: {
          total: lockDevices.length,
          online: lockDevices.filter((d) => d.onlineState === 1).length,
          offline: lockDevices.filter((d) => d.onlineState === 0).length,
          lowBattery: lockDevices.filter((d) => d.lowBatteryFlag).length,
        },
        ELECTRICITY_METER: {
          total: elecDevices.length,
          poweredOn: elecDevices.filter((d) => d.onlineState === 1 && d.relayState !== 0).length,
          poweredOff: elecDevices.filter((d) => d.relayState === 0).length,
          offline: elecDevices.filter((d) => d.onlineState === 0).length,
          lowBattery: elecDevices.filter((d) => d.lowBatteryFlag).length,
        },
        COLD_WATER_METER: {
          total: coldWaterDevices.length,
          online: coldWaterDevices.filter((d) => d.onlineState === 1).length,
          offline: coldWaterDevices.filter((d) => d.onlineState === 0).length,
          lowWater: coldWaterDevices.filter((d) => d.surplusQuantity !== null && Number(d.surplusQuantity) < 5).length,
        },
        HOT_WATER_METER: {
          total: hotWaterDevices.length,
          online: hotWaterDevices.filter((d) => d.onlineState === 1).length,
          offline: hotWaterDevices.filter((d) => d.onlineState === 0).length,
          lowWater: hotWaterDevices.filter((d) => d.surplusQuantity !== null && Number(d.surplusQuantity) < 5).length,
        },
      };

      // ----------------------------------------------------------------------
      // 5. Flows & Profit & WorkOrders & Approvals & Todos & Announcements
      // ----------------------------------------------------------------------
      const canViewFlows = tenant.isSuperManager || tenant.authCodes.includes(AUTH_CODES.FINANCE_FLOW_VIEW);
      const visibleSide = (tradeDirection: keyof typeof flowTotals) => {
        const { amount, count } = flowTotals[tradeDirection];
        const visible = canViewFlows && this.finance.resolveFinanceFlowAmountVisible(financeActor, { tradeDirection });
        return redactAggregate(count ? [{ amount, visible }] : []);
      };
      const flowIncomeAmount = visibleSide('RECEIVABLE');
      const flowPayoutAmount = visibleSide('PAYABLE');
      const netFlowAmount = flowIncomeAmount === REDACTED_MONEY || flowPayoutAmount === REDACTED_MONEY
        ? REDACTED_MONEY : subMoney(flowIncomeAmount, flowPayoutAmount);

      const repairOrders = workOrders.filter((w) => w.kind === 'REPAIR');
      const cleanOrders = workOrders.filter((w) => w.kind === 'CLEANING');
      const patrolOrders = workOrders.filter((w) => w.kind === 'PATROL');

      const groupByKey = (arr: Array<string | null | undefined>, fallbackLabel: string) => {
        const m = new Map<string, number>();
        for (const item of arr) {
          const k = item || fallbackLabel;
          m.set(k, (m.get(k) || 0) + 1);
        }
        return Array.from(m.entries()).map(([label, count]) => ({ label, count }));
      };

      const projectedAlerts = await projectFinanceAuditAlerts(tx, tenant, alerts, this.finance, financeActor);
      const todoItems = [
        ...projectedAlerts.map((a) => ({
          id: a.id,
          source: 'ALERT' as const,
          typeLabel: a.alertType,
          title: a.summaryText,
          amount: a.amountInvolved,
          createdAt: a.createdAt,
          isRead: a.isAcknowledged,
          roomId: null as string | null,
        })),
        ...memos.map((m) => ({
          id: m.id,
          source: 'MEMO' as const,
          typeLabel: m.priority === 'HIGH' ? '高优备忘' : '房间备忘',
          title: m.title,
          amount: null as string | null,
          createdAt: m.remindAt.toISOString(),
          isRead: m.isCompleted,
          roomId: m.roomId,
        })),
      ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      const unreadTodos = todoItems.filter((t) => !t.isRead);
      const readTodos = todoItems.filter((t) => t.isRead);

      const tenantRenewalRateByBiz = {
        WHOLE: {
          shouldCheckout: renewalAcc.WHOLE.shouldCheckout,
          renewed: renewalAcc.WHOLE.renewed,
          rate:
            renewalAcc.WHOLE.shouldCheckout > 0
              ? Math.round((renewalAcc.WHOLE.renewed / renewalAcc.WHOLE.shouldCheckout) * 100)
              : 0,
        },
        JOINT: {
          shouldCheckout: renewalAcc.JOINT.shouldCheckout,
          renewed: renewalAcc.JOINT.renewed,
          rate:
            renewalAcc.JOINT.shouldCheckout > 0
              ? Math.round((renewalAcc.JOINT.renewed / renewalAcc.JOINT.shouldCheckout) * 100)
              : 0,
        },
        CENTRALIZED: {
          shouldCheckout: renewalAcc.CENTRALIZED.shouldCheckout,
          renewed: renewalAcc.CENTRALIZED.renewed,
          rate:
            renewalAcc.CENTRALIZED.shouldCheckout > 0
              ? Math.round((renewalAcc.CENTRALIZED.renewed / renewalAcc.CENTRALIZED.shouldCheckout) * 100)
              : 0,
        },
      };

      const dueRecvTotals = sumBuckets(dueReceivableAging);
      const duePayTotals = sumBuckets(duePayableAging);
      const overdueLandlordTotals = sumBuckets(overdueLandlordAging);
      const fourDays = (side: 'recv' | 'pay') => ({
        total: redactAggregate(future4DaysArr.flatMap(d => d[side])),
        days: future4DaysArr.map(d => ({ label: d.dayLabel, date: d.date, amount: redactAggregate(d[side]) })),
      });
      const fourMonths = (months: ReturnType<typeof monthForecast>) => next4Months.map(m => {
        const bucket = months.get(m.key)!;
        return { month: m.key, label: m.label, byTradeDate: forecastAmount(bucket.trade), byValidDate: forecastAmount(bucket.valid) };
      });

      return {
        meta: { role, todayStr, futureRecvDays, futurePayDays },
        kpis: {
          dueReceivableAmount: dueRecvTotals.totalAmount,
          duePayableAmount: duePayTotals.totalAmount,
          futureReceivableAmount: redactAggregate(futureReceivable),
          futurePayableAmount: redactAggregate(futurePayable),
          overdueTenantDebtAmount: redactAggregate(overdueReceivable),
          overdueLandlordDebtAmount: overdueLandlordTotals.totalAmount,
          expiredTenantCount: expiredTenantList.length,
          expiredLandlordCount: landlordSummary.expired,
          todayExpireTenantCount: todayExpireTenantList.length,
          todayExpireLandlordCount: todayExpireLandlordList.length,
          future30dExpireTenantCount: future30dTenantList.length,
          future30dExpireLandlordCount: future30dLandlordList.length,
        },
        housingOverview: {
          validCount: validTotal,
          frozenCount: frozenRooms.length,
          wholeCount: housingBizCounts.WHOLE.valid,
          jointCount: housingBizCounts.JOINT.valid,
          centralizedCount: housingBizCounts.CENTRALIZED.valid,
          roomStateCounts: {
            VACANT: validVacant,
            RESERVED: validReserved,
            LEASED: validLeased,
            EXPIRED: validExpired,
            FROZEN: frozenRooms.length,
            DIRTY: dirtyCount,
            CONFIGURING: configuringCount,
          },
          landlordStateCounts: {
            active: landlordSummary.active,
            willExpire: landlordSummary.willExpire,
            expired: landlordSummary.expired,
            toBeSigned: landlordSummary.toBeSigned,
          },
          layoutDistribution: Array.from(layoutMap.entries()).map(([label, count]) => ({ label, count })),
          tagDistribution: Array.from(tagMap.entries()).map(([label, count]) => ({ label, count })),
          missingStats: {
            missingPriceCount,
            missingLowPriceCount,
            missingDeliveryCount,
            missingLandlordContractCount: Math.max(0, housings.length - landlordContracts.length),
          },
          reserveStats: {
            housingsTotal: reserveHousings.length,
            housingsPending: reserveHousings.filter((r) => r.auditStatus === 'PENDING').length,
            housingsApproved: reserveHousings.filter((r) => r.auditStatus === 'APPROVED').length,
            housingsPrivate: reserveHousings.filter((r) => r.plateType === 'PRIVATE').length,
            housingsPublic: reserveHousings.filter((r) => r.plateType === 'PUBLIC').length,
            todayAdded: reserveHousings.filter((r) => toShanghaiDateStr(r.createdAt) === todayStr).length,
            monthAdded: reserveHousings.filter((r) => toShanghaiDateStr(r.createdAt) >= monthStartStr).length,
            customersTotal: reserveCustomers.length,
            customersFollowing: reserveCustomers.filter((c) => c.clientState === 'FOLLOWING').length,
          },
        },
        occupancy: {
          occupancyRate: validTotal > 0 ? Number(((validLeased / validTotal) * 100).toFixed(2)) : 0,
          monthlyVacancyRate,
          byBiz: {
            WHOLE: {
              total: housingBizCounts.WHOLE.valid,
              leased: housingBizCounts.WHOLE.leased,
              rate:
                housingBizCounts.WHOLE.valid > 0
                  ? Number(((housingBizCounts.WHOLE.leased / housingBizCounts.WHOLE.valid) * 100).toFixed(2))
                  : 0,
            },
            JOINT: {
              total: housingBizCounts.JOINT.valid,
              leased: housingBizCounts.JOINT.leased,
              rate:
                housingBizCounts.JOINT.valid > 0
                  ? Number(((housingBizCounts.JOINT.leased / housingBizCounts.JOINT.valid) * 100).toFixed(2))
                  : 0,
            },
            CENTRALIZED: {
              total: housingBizCounts.CENTRALIZED.valid,
              leased: housingBizCounts.CENTRALIZED.leased,
              rate:
                housingBizCounts.CENTRALIZED.valid > 0
                  ? Number(((housingBizCounts.CENTRALIZED.leased / housingBizCounts.CENTRALIZED.valid) * 100).toFixed(2))
                  : 0,
            },
          },
        },
        rentSpreadAndRenewal: {
          avgRentSpread: overallAvgSpread,
          byBizSpread: {
            WHOLE: calcBizAvgSpread('WHOLE'),
            JOINT: calcBizAvgSpread('JOINT'),
            CENTRALIZED: calcBizAvgSpread('CENTRALIZED'),
          },
          renewalRate: overallRenewalRate,
          byBizRenewal: tenantRenewalRateByBiz,
        },
        contracts: {
          tenant: tenantSummary,
          landlord: landlordSummary,
          future4MonthsTenantExpiry,
          future4MonthsLandlordExpiry,
          tenantRenewalPeriods: countPeriods(tenantContracts, (c) => c.contractNature === 'RENEWAL'),
          landlordRemainingTerm,
          tenantIntention: {
            following: rentReserveCustomers.filter((c) => c.clientState === 'FOLLOWING').length,
            booked: rentReserveCustomers.filter((c) => c.clientState === 'BOOKED').length,
            converted: rentReserveCustomers.filter((c) => c.clientState === 'SIGNED').length,
            lost: rentReserveCustomers.filter((c) => c.clientState === 'LOST').length,
          },
        },
        residualValueAndDebt: {
          residualValue: addMoney(addMoney(residualByBiz.WHOLE, residualByBiz.JOINT), residualByBiz.CENTRALIZED),
          byBizResidual: residualByBiz,
          liability: addMoney(addMoney(liabilityByBiz.WHOLE, liabilityByBiz.JOINT), liabilityByBiz.CENTRALIZED),
          byBizLiability: liabilityByBiz,
        },
        performance: {
          last6MonthsOut: {
            byContractStart: buildMonthlyPerf(last6Months, tenantContracts, 'contractStart'),
            byCreatedAt: buildMonthlyPerf(last6Months, tenantContracts, 'createdAt'),
          },
          last6MonthsIn: {
            byContractStart: buildMonthlyPerf(last6Months, landlordContracts, 'contractStart'),
            byCreatedAt: buildMonthlyPerf(last6Months, landlordContracts, 'createdAt'),
          },
          last12MonthsOut: {
            byContractStart: buildMonthlyPerf(last12Months, tenantContracts, 'contractStart'),
            byCreatedAt: buildMonthlyPerf(last12Months, tenantContracts, 'createdAt'),
          },
          last12MonthsIn: {
            byContractStart: buildMonthlyPerf(last12Months, landlordContracts, 'contractStart'),
            byCreatedAt: buildMonthlyPerf(last12Months, landlordContracts, 'createdAt'),
          },
          personalLast6MonthsOut: {
            byContractStart: buildMonthlyPerf(last6Months, personalTenant, 'contractStart'),
            byCreatedAt: buildMonthlyPerf(last6Months, personalTenant, 'createdAt'),
          },
          personalLast6MonthsIn: {
            byContractStart: buildMonthlyPerf(last6Months, personalLandlord, 'contractStart'),
            byCreatedAt: buildMonthlyPerf(last6Months, personalLandlord, 'createdAt'),
          },
          storeLast6MonthsOut: {
            byContractStart: buildMonthlyPerf(last6Months, storeTenant, 'contractStart'),
            byCreatedAt: buildMonthlyPerf(last6Months, storeTenant, 'createdAt'),
          },
          storeLast6MonthsIn: {
            byContractStart: buildMonthlyPerf(last6Months, storeLandlord, 'contractStart'),
            byCreatedAt: buildMonthlyPerf(last6Months, storeLandlord, 'createdAt'),
          },
          currentCompany: {
            newOut: countPeriods(tenantContracts, (c) => c.contractNature !== 'RENEWAL'),
            newIn: countPeriods(landlordContracts, (c) => c.contractNature !== 'RENEWAL'),
            newDeposit: {
              today: bills.filter(
                (b) => b.sourceType === 'DEPOSIT_EARNEST' && toShanghaiDateStr(b.createdAt) === todayStr,
              ).length,
              current: validReserved,
            },
            tenantRenew: countPeriods(tenantContracts, (c) => c.contractNature === 'RENEWAL'),
          },
          personal: {
            newOut: countPeriods(personalTenant, (c) => c.contractNature !== 'RENEWAL'),
            newIn: countPeriods(personalLandlord, (c) => c.contractNature !== 'RENEWAL'),
            newDeposit: {
              today: bills.filter(
                (b) =>
                  b.sourceType === 'DEPOSIT_EARNEST' &&
                  b.salesmanMemberId === tenant.memberId &&
                  toShanghaiDateStr(b.createdAt) === todayStr,
              ).length,
              week: bills.filter(
                (b) =>
                  b.sourceType === 'DEPOSIT_EARNEST' &&
                  b.salesmanMemberId === tenant.memberId &&
                  toShanghaiDateStr(b.createdAt) >= weekStartStr,
              ).length,
              month: bills.filter(
                (b) =>
                  b.sourceType === 'DEPOSIT_EARNEST' &&
                  b.salesmanMemberId === tenant.memberId &&
                  toShanghaiDateStr(b.createdAt) >= monthStartStr,
              ).length,
            },
          },
          salesmanRanking: Array.from(salesmanRankingMap.values()).sort(
            (a, b) => b.tenantDeals + b.landlordDeals - (a.tenantDeals + a.landlordDeals),
          ),
        },
        smartDevices,
        vacancy: {
          totalVacant: validVacant,
          byBiz: {
            WHOLE: housingBizCounts.WHOLE.vacant,
            JOINT: housingBizCounts.JOINT.vacant,
            CENTRALIZED: housingBizCounts.CENTRALIZED.vacant,
          },
          buckets: vacancyBuckets,
          last6MonthsLoss: last6MonthsLossSeries,
          totalLossAmount: redactMoney(allDurationsKnown ? currentMonthLoss : null, allLossesVisible) ?? '-',
          vacantRoomsList: vacantRoomsList.slice(0, 60),
        },
        financeAnalytics: {
          monthReceivable: sumBuckets(monthReceivable),
          monthPayable: sumBuckets(monthPayable),
          dueReceivableAging: dueRecvTotals,
          duePayableAging: duePayTotals,
          overdueTenantAging: sumBuckets(overdueTenantAging),
          overdueLandlordAging: overdueLandlordTotals,
          future4DaysRecv: fourDays('recv'),
          future4DaysPay: fourDays('pay'),
          future4MonthsRecv: fourMonths(future4MonthsRecvMap),
          future4MonthsPay: fourMonths(future4MonthsPayMap),
          depositStats: {
            tenantDepositHeld,
            landlordDepositPaid,
            earnestTotal: redactAggregate(earnest),
            earnestBillCount: earnest.length,
          },
          flowStats: {
            totalCount: flowTotals.RECEIVABLE.count + flowTotals.PAYABLE.count,
            incomeAmount: flowIncomeAmount,
            payoutAmount: flowPayoutAmount,
            netFlowAmount,
          },
          profitStats: {
            totalIncome: flowIncomeAmount,
            totalExpense: flowPayoutAmount,
            netProfit: netFlowAmount,
          },
          avgFreeRentDays: freeRentCount > 0 ? Number((freeRentSum / freeRentCount).toFixed(1)) : 0,
          reminderLists,
        },
        customerAndAfterSales: {
          tenantTerms: termBuckets(tenantContracts),
          landlordTerms: termBuckets(landlordContracts),
          tenantSources: groupByKey(
            rentReserveCustomers.map((c) => SOURCE_CHANNEL_LABELS[c.sourceChannelCode || ''] || c.sourceChannelCode || '直接签约'),
            '直接签约',
          ),
          landlordSources: groupByKey(
            reserveHousings.map((h) => SOURCE_CHANNEL_LABELS[h.sourceChannelCode || ''] || h.sourceChannelCode || '自主拓展'),
            '自主拓展',
          ),
          repairStatus: groupByKey(
            repairOrders.map((w) => WORK_ORDER_STATUS_LABELS[w.orderStatus] || w.orderStatus),
            '待派单',
          ),
          cleaningStatus: groupByKey(
            cleanOrders.map((w) => WORK_ORDER_STATUS_LABELS[w.orderStatus] || w.orderStatus),
            '待派单',
          ),
          repairTypes: groupByKey(
            repairOrders.map((w) => w.categoryCode || '常规维修'),
            '常规维修',
          ),
          cleaningTypes: groupByKey(
            cleanOrders.map((w) => w.categoryCode || '退房保洁'),
            '退房保洁',
          ),
          wechatStats: {
            complainsTotal: complains.length,
            complainsOpen: complains.filter((c) => !c.isClosed).length,
            listingsOnline: listings.filter((l) => l.publishStatus === 'PUBLISHED').length,
            listingsTotal: listings.length,
          },
          patrolTasks: {
            total: patrolOrders.length,
            pending: patrolOrders.filter((p) => p.orderStatus !== 'CLOSED_ARCHIVED' && p.orderStatus !== 'CANCELLED').length,
          },
          businessApprovals: {
            total: approvals.length,
            pending: approvals.filter((a) => a.auditStatus === 'PENDING' || a.auditStatus === 'IN_REVIEW').length,
            approved: approvals.filter((a) => a.auditStatus === 'APPROVED').length,
          },
        },
        todos: {
          unreadCount: unreadTodos.length,
          unread: unreadTodos,
          read: readTodos,
        },
        announcements: announcements.map((a) => ({
          id: a.id,
          title: a.title,
          content: a.content,
          isPinned: a.isPinned,
          publisherName: a.publisherName,
          publishedAt: a.publishedAt.toISOString(),
        })),
        homeSettings,
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async listViews(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rows = await tx.userViewPreference.findMany({
        where: {
          viewCode: WORKBENCH_VIEW_CODE,
          OR: [{ scope: 'COMPANY' }, { scope: 'PERSONAL', memberId: tenant.memberId }],
        },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });

      return rows.map((r) => {
        const fc = (r.filterConfig as Record<string, unknown>) || {};
        return {
          id: r.id,
          viewKey: String(fc.viewKey || r.id),
          viewName: r.viewName,
          scope: r.scope,
          roleType: (fc.roleType as 'boss' | 'finance' | 'sales') || 'boss',
          selectedCardIds: Array.isArray(r.columnConfig) ? (r.columnConfig as string[]) : [],
          cardOrder: Array.isArray(fc.cardOrder) ? (fc.cardOrder as string[]) : [],
          futureRecvDays: Number(fc.futureRecvDays || 4),
          futurePayDays: Number(fc.futurePayDays || 4),
          isDefault: r.isDefault,
        };
      });
    });
  }

  async createCustomView(tenant: TenantContext, body: ReturnType<typeof SaveWorkbenchViewSchema.parse>) {
    if (body.scope === 'COMPANY' && !isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可创建全公司工作台视图',
      );
    }
    const viewName = (body.viewName || '').trim() || '自定义工作台视图';
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const created = await tx.userViewPreference.create({
        data: {
          companyId: tenant.companyId,
          viewCode: WORKBENCH_VIEW_CODE,
          scope: body.scope,
          memberId: body.scope === 'PERSONAL' ? tenant.memberId : null,
          viewName,
          isDefault: false,
          filterConfig: {
            roleType: body.roleType,
            cardOrder: body.cardOrder || body.selectedCardIds,
            futureRecvDays: body.futureRecvDays || 4,
            futurePayDays: body.futurePayDays || 4,
          },
          columnConfig: body.selectedCardIds,
        },
      });
      return {
        id: created.id,
        viewKey: created.id,
        viewName: created.viewName,
        scope: created.scope,
        roleType: body.roleType,
        selectedCardIds: body.selectedCardIds,
        cardOrder: body.cardOrder || body.selectedCardIds,
        futureRecvDays: body.futureRecvDays || 4,
        futurePayDays: body.futurePayDays || 4,
        isDefault: false,
      };
    });
  }

  async saveView(tenant: TenantContext, viewKey: string, body: ReturnType<typeof SaveWorkbenchViewSchema.parse>) {
    if (body.scope === 'COMPANY' && !isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可创建或修改全公司工作台视图',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const isUuidKey = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(viewKey);
      let matched: Awaited<ReturnType<typeof tx.userViewPreference.findFirst>> = null;
      if (isUuidKey) {
        const target = await tx.userViewPreference.findFirst({
          where: { id: viewKey, viewCode: WORKBENCH_VIEW_CODE },
        });
        if (!target) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到工作台视图');
        }
        if ((target.scope === 'COMPANY' || body.scope === 'COMPANY') && !isUnrestrictedScope(tenant)) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            '仅企业级管理员可修改全公司工作台视图',
          );
        }
        if (target.scope === 'PERSONAL' && target.memberId !== tenant.memberId) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到工作台视图');
        }
        matched = target;
      } else {
        const existing = await tx.userViewPreference.findMany({
          where: {
            viewCode: WORKBENCH_VIEW_CODE,
            OR: [{ scope: 'COMPANY' }, { scope: 'PERSONAL', memberId: tenant.memberId }],
          },
        });
        matched =
          existing.find((r) => {
            const fc = (r.filterConfig as Record<string, unknown>) || {};
            if (fc.viewKey !== viewKey) return false;
            if (body.scope === 'COMPANY') return r.scope === 'COMPANY';
            return r.scope === 'PERSONAL' && r.memberId === tenant.memberId;
          }) ?? null;
        if (!matched) {
          const companyMatch = existing.find((r) => {
            const fc = (r.filterConfig as Record<string, unknown>) || {};
            return r.scope === 'COMPANY' && fc.viewKey === viewKey;
          });
          if (companyMatch && !isUnrestrictedScope(tenant) && body.scope === 'COMPANY') {
            throw new DomainHttpException(
              HttpStatus.FORBIDDEN,
              ERROR_CODES.FORBIDDEN,
              '仅企业级管理员可修改全公司工作台视图',
            );
          }
        }
      }

      const filterConfig = {
        viewKey,
        roleType: body.roleType,
        cardOrder: body.cardOrder || body.selectedCardIds,
        futureRecvDays: body.futureRecvDays || 4,
        futurePayDays: body.futurePayDays || 4,
      };

      if (matched) {
        if ((matched.scope === 'COMPANY' || body.scope === 'COMPANY') && !isUnrestrictedScope(tenant)) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            '仅企业级管理员可修改全公司工作台视图',
          );
        }
        if (matched.scope === 'PERSONAL' && matched.memberId !== tenant.memberId) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到工作台视图');
        }
        const updated = await tx.userViewPreference.update({
          where: { id: matched.id },
          data: {
            ...(body.viewName ? { viewName: body.viewName.trim() } : {}),
            filterConfig,
            columnConfig: body.selectedCardIds,
          },
        });
        return {
          id: updated.id,
          viewName: updated.viewName,
          scope: updated.scope,
          ...filterConfig,
          selectedCardIds: body.selectedCardIds,
        };
      }

      const defaultTitleMap: Record<string, string> = {
        default_boss: '默认视图',
        default_finance: '默认视图',
        default_sales: '默认视图',
      };
      const created = await tx.userViewPreference.create({
        data: {
          companyId: tenant.companyId,
          viewCode: WORKBENCH_VIEW_CODE,
          scope: body.scope,
          memberId: body.scope === 'PERSONAL' ? tenant.memberId : null,
          viewName: body.viewName?.trim() || defaultTitleMap[viewKey] || '自定义视图',
          isDefault: viewKey.startsWith('default_'),
          filterConfig,
          columnConfig: body.selectedCardIds,
        },
      });
      return {
        id: created.id,
        viewName: created.viewName,
        scope: created.scope,
        ...filterConfig,
        selectedCardIds: body.selectedCardIds,
      };
    });
  }

  async deleteCustomView(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const target = await tx.userViewPreference.findFirst({
        where: { id, viewCode: WORKBENCH_VIEW_CODE },
      });
      if (!target) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到工作台视图');
      }
      if (target.scope === 'COMPANY' && !isUnrestrictedScope(tenant)) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          '仅企业级管理员可删除全公司工作台视图',
        );
      }
      if (target.scope === 'PERSONAL' && target.memberId !== tenant.memberId) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到工作台视图');
      }
      await tx.userViewPreference.delete({ where: { id: target.id } });
      return { deleted: true };
    });
  }

  async getHomeSettings(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const [pref, positions] = await Promise.all([
        tx.userViewPreference.findFirst({
          where: { viewCode: WORKBENCH_HOME_SETTINGS_VIEW_CODE, isDefault: true },
        }),
        tx.positionRole.findMany({
          where: { deletedAt: null },
          select: { id: true, roleName: true, roleCode: true },
          orderBy: { roleName: 'asc' },
        }),
      ]);

      const settings = pref?.filterConfig
        ? SaveHomepageSettingsSchema.parse(pref.filterConfig)
        : DEFAULT_HOME_SETTINGS;
      return { settings, positions };
    });
  }

  async saveHomeSettings(tenant: TenantContext, body: HomepageSettingsPayload) {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可修改工作台全局设置',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.userViewPreference.findFirst({
        where: { viewCode: WORKBENCH_HOME_SETTINGS_VIEW_CODE, isDefault: true },
      });
      if (existing) {
        await tx.userViewPreference.update({
          where: { id: existing.id },
          data: { filterConfig: body },
        });
      } else {
        await tx.userViewPreference.create({
          data: {
            companyId: tenant.companyId,
            viewCode: WORKBENCH_HOME_SETTINGS_VIEW_CODE,
            scope: 'COMPANY',
            memberId: null,
            viewName: '首页全局设置',
            isDefault: true,
            filterConfig: body,
            columnConfig: [],
          },
        });
      }
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'WorkbenchHomeSettings',
        entityId: tenant.companyId,
        actionCode: 'WORKBENCH_HOME_SETTINGS_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: body as Record<string, unknown>,
      });
      return { settings: body };
    });
  }

  async createAnnouncement(tenant: TenantContext, body: ReturnType<typeof CreateSystemAnnouncementSchema.parse>) {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可发布全公司系统公告',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const row = await tx.systemAnnouncement.create({
        data: {
          companyId: tenant.companyId,
          title: body.title.trim(),
          content: body.content.trim(),
          isPinned: body.isPinned,
          publisherMemberId: tenant.memberId,
          publisherName: tenant.displayName,
          publishedAt: new Date(),
        },
      });
      return {
        id: row.id,
        title: row.title,
        content: row.content,
        isPinned: row.isPinned,
        publisherName: row.publisherName,
        publishedAt: row.publishedAt.toISOString(),
      };
    });
  }

  async deleteAnnouncement(tenant: TenantContext, id: string) {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可删除全公司系统公告',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.systemAnnouncement.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到公告');
      }
      await tx.systemAnnouncement.update({
        where: { id: existing.id },
        data: { deletedAt: new Date() },
      });
      return { deleted: true };
    });
  }

  private async assertRoomMemoWriteInScope(tx: TenantTxClient, tenant: TenantContext, id: string) {
    const where: Prisma.RoomMemoReminderWhereInput = {
      id,
      room: {
        AND: [buildPrimaryRoomOperationalScopeWhere(tenant), buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput],
      },
    };
    const memo = await tx.roomMemoReminder.findFirst({ where, select: { id: true } });
    if (!memo) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到待办提醒');
    }
    if (!tenant.isSuperManager && !tenant.authCodes.includes(AUTH_CODES.LEASE_HOUSING_WRITE)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '缺少房源写权限');
    }
    if (!canViewRoomMemos(tenant)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '缺少房源查看权限');
    }
    return where;
  }

  async markTodoRead(tenant: TenantContext, id: string, source?: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (source !== 'MEMO') {
        const alert = await tx.auditTodoAlert.findFirst({ where: { id } });
        if (alert) {
          if (alert.targetMemberId !== tenant.memberId && !isUnrestrictedScope(tenant)) {
            throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到待办提醒');
          }
          await tx.auditTodoAlert.update({
            where: { id: alert.id },
            data: { isAcknowledged: true, acknowledgedById: tenant.memberId, acknowledgedAt: new Date() },
          });
          return { updated: true, source: 'ALERT' };
        }
      }
      if (source !== 'ALERT') {
        const where = await this.assertRoomMemoWriteInScope(tx, tenant, id);
        const { count } = await tx.roomMemoReminder.updateMany({
          where,
          data: { isCompleted: true, completedAt: new Date() },
        });
        if (count) {
          return { updated: true, source: 'MEMO' };
        }
      }
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到待办提醒');
    });
  }

  async deleteTodo(tenant: TenantContext, id: string, source?: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (source !== 'MEMO') {
        const alert = await tx.auditTodoAlert.findFirst({ where: { id } });
        if (alert) {
          if (alert.targetMemberId !== tenant.memberId && !isUnrestrictedScope(tenant)) {
            throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到待办提醒');
          }
          await tx.auditTodoAlert.delete({ where: { id: alert.id } });
          return { deleted: true, source: 'ALERT' };
        }
      }
      if (source !== 'ALERT') {
        const where = await this.assertRoomMemoWriteInScope(tx, tenant, id);
        const { count } = await tx.roomMemoReminder.deleteMany({ where });
        if (count) {
          return { deleted: true, source: 'MEMO' };
        }
      }
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到待办提醒');
    });
  }
}

import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES, PATROL_HOLIDAY_FILTER_MODE, PATROL_UNSET_BUTLER_INSPECTOR } from '@mengine/contracts';
import type { CreatePatrolPlanInput } from '@mengine/contracts';
import { encryptPii, maskPhone, toDecimal, toMoneyStr } from '@mengine/domain-rules';
import { Prisma } from '@prisma/client';
import {
  assertHousingOperationalInScope,
  assertRoomOperationalInScope,
  assertStoreIdInTenantScope,
  assertWorkOrderDispatcherEligible,
  assertWorkOrderMemberEligible,
  buildPrimaryRoomOperationalScopeWhere,
  isUnrestrictedScope,
  lockCompanyMembersForUpdate,
  lockRoomForUpdate,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { buildQftExcelBuffer } from '../../common/excel.util';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { defaultWorkStoreId, workStoresInContext, workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';

const SHANGHAI_OFFSET_MS = 8 * 3600_000;

function toShanghaiDateStr(d: Date): string {
  return new Date(d.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

const HOUSING_VIEW_PERMISSION = 'lease:housing:view';
/** 创建计划弹窗一次最多下发的候选房源数。超过时返回 planRoomsTruncated，界面提示缩小范围，不静默截断。 */
export const PATROL_PLAN_ROOM_LIMIT = 500;
const NO_LINKED_WORK_ORDER = '-';

/** 候选房源超过上限时截断并给出标记，调用方据此在界面提示，不静默丢数据。 */
export function splitPatrolPlanRooms<T>(rooms: T[]): { rooms: T[]; truncated: boolean } {
  if (rooms.length <= PATROL_PLAN_ROOM_LIMIT) return { rooms, truncated: false };
  return { rooms: rooms.slice(0, PATROL_PLAN_ROOM_LIMIT), truncated: true };
}
const LINKED_WORK_ORDER_STATUS_LABELS: Record<string, string> = {
  PRE_AUDIT_PENDING: '待客服审核',
  SUBMITTED: '待派单',
  DISPATCHED: '已派工待接单',
  IN_PROGRESS: '上门维修中',
  COMPLETED_WAIT_CONFIRM: '待交差验收',
  POSTED_TO_FINANCE: '已财务入账',
  CLOSED_ARCHIVED: '已回访归档',
  CANCELLED: '已取消',
};

type PatrolTx = Parameters<Parameters<TenantPrismaService['withTenant']>[1]>[0];

/** 待与全房通核对：周末按 UTC 日历判断，避免把日期字符串再转成本地时区。 */
export function isPatrolPlanWeekend(isoDate: string): boolean {
  const day = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

/** 展开计划日期。skipHolidays 为真时只丢掉周末，法定节假日保留。 */
export function expandPatrolPlanDates(start: string, end: string, skipHolidays: boolean): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cursor.getTime() <= last.getTime()) {
    const iso = cursor.toISOString().slice(0, 10);
    const dropWeekend = skipHolidays && PATROL_HOLIDAY_FILTER_MODE === 'WEEKEND_ONLY' && isPatrolPlanWeekend(iso);
    if (!dropWeekend) dates.push(iso);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function canViewPatrolHousing(tenant: TenantContext): boolean {
  return tenant.isSuperManager || tenant.authCodes.includes(HOUSING_VIEW_PERMISSION);
}

function isPatrolPersonScope(tenant: TenantContext): boolean {
  return tenant.dataRange === 'SELF' || tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED';
}

function linkedWorkOrderLabel(status: string): string {
  return LINKED_WORK_ORDER_STATUS_LABELS[status] ?? status;
}

function countRoomsByBusiness(rooms: Array<{ businessType: string }>) {
  const counts = { CENTRALIZED: 0, JOINT: 0, WHOLE: 0, total: 0 };
  for (const room of rooms) {
    if (room.businessType === 'CENTRALIZED' || room.businessType === 'JOINT' || room.businessType === 'WHOLE') {
      counts[room.businessType] += 1;
    }
    counts.total += 1;
  }
  return counts;
}

const VERIFY_STATUS_CODE_MAP: Record<string, number> = {
  UNVERIFIED: 0,
  VERIFYING: 1,
  VERIFIED: 2,
  FAILED: 3,
  FILED: 2,
};

@Injectable()
export class QftLeaseExtensionsService {
  constructor(private readonly prisma: TenantPrismaService) {}

  // ============================================================================
  // 1. 巡房管理 (规则计划 + 巡检任务 + 换人/取消 + 隐患一键转报修工单 + Excel 导出)
  // ============================================================================

  private async assertPatrolTaskInScope(
    tx: Parameters<Parameters<TenantPrismaService['withTenant']>[1]>[0],
    tenant: TenantContext,
    task: { roomId: string | null; storeId: string | null; butlerMemberId: string | null },
  ) {
    if (tenant.workContextOptions) assertStoreIdInTenantScope(tenant, task.storeId, '巡房任务不存在');
    if (isUnrestrictedScope(tenant)) return;
    if (task.roomId) {
      await assertRoomOperationalInScope(tx, tenant, task.roomId, '巡房任务不存在');
      return;
    }
    if (tenant.dataRange === 'SELF') {
      if (task.butlerMemberId !== tenant.memberId) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房任务不存在');
      }
      return;
    }
    assertStoreIdInTenantScope(tenant, task.storeId, '巡房任务不存在');
  }

  async listPatrolOverview(
    tenant: TenantContext,
    query: {
      status?: string;
      keyword?: string;
      ruleMode?: string;
      butlerMemberId?: string;
      storeId?: string;
      triggerMode?: string;
      resultStatus?: string;
      startDate?: string;
      endDate?: string;
      statusGroup?: string;
      butlerCountId?: string;
      countIncludeFrozen?: boolean;
      countStoreId?: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const allowedStoreIds = resolveAllowedStoreIds(tenant);
      const storeWhere = workStoreWhere(tenant, query.storeId);
      const scopedRoomWhere: Prisma.RoomWhereInput = {
        AND: [storeWhere, buildPrimaryRoomOperationalScopeWhere(tenant), { deletedAt: null }],
      };
      const personScope = !isUnrestrictedScope(tenant) && isPatrolPersonScope(tenant);
      const managedRoomIds = personScope
        ? (
            await tx.room.findMany({
              where: {
                AND: [
                  storeWhere,
                  { deletedAt: null },
                  {
                    OR: [
                      { butlerMemberId: tenant.memberId },
                      { roomButlerMemberId: tenant.memberId },
                      { housing: { butlerMemberId: tenant.memberId } },
                    ],
                  },
                ],
              },
              select: { id: true },
            })
          ).map((r) => r.id)
        : null;

      const ruleScopeWhere: Prisma.PatrolRuleWhereInput = isUnrestrictedScope(tenant)
        ? {}
        : {
            OR: [
              { storeId: { in: allowedStoreIds ?? [] } },
              ...(tenant.dataRange === 'SELF' ? [{ butlerMemberId: tenant.memberId }] : []),
            ],
          };

      const taskScopeWhere: Prisma.PatrolTaskWhereInput = isUnrestrictedScope(tenant)
        ? {}
        : personScope
          ? {
              OR: [
                { butlerMemberId: tenant.memberId },
                ...(managedRoomIds && managedRoomIds.length > 0 ? [{ roomId: { in: managedRoomIds } }] : []),
              ],
            }
          : { storeId: { in: allowedStoreIds ?? [] } };

      const [rules, tasks, rooms, stores, candidateButlers] = await Promise.all([
        tx.patrolRule.findMany({
          where: { AND: [storeWhere, ruleScopeWhere] },
          include: { butler: { select: { displayName: true } } },
          orderBy: [{ createdAt: 'desc' }],
        }),
        tx.patrolTask.findMany({
          where: { AND: [storeWhere, taskScopeWhere] },
          include: { butler: { select: { displayName: true } } },
          orderBy: [{ scheduledDate: 'desc' }, { createdAt: 'desc' }],
        }),
        tx.room.findMany({
          where: scopedRoomWhere,
          include: {
            store: { select: { storeName: true } },
            housing: {
              select: {
                doorNumber: true,
                houseCode: true,
                butlerMemberId: true,
                community: { select: { communityName: true } },
              },
            },
          },
          orderBy: [{ houseCode: 'asc' }, { roomNumber: 'asc' }],
          take: PATROL_PLAN_ROOM_LIMIT + 1,
        }),
        tx.storeFront.findMany({
          where: {
            deletedAt: null,
            ...(tenant.workContextOptions
              ? { id: { in: workStoresInContext(tenant.workContextOptions).map((store) => store.id) } }
              : allowedStoreIds ? { id: { in: allowedStoreIds } } : {}),
          },
          orderBy: [{ createdAt: 'asc' }],
        }),
        tx.companyMember.findMany({
          where: {
            employmentStatus: 'ACTIVE',
            ...(storeWhere.storeId
              ? { storeId: storeWhere.storeId }
              : !isUnrestrictedScope(tenant)
                ? { storeId: { in: allowedStoreIds ?? [] } }
                : {}),
          },
          select: { id: true, displayName: true, storeId: true, store: { select: { storeName: true } } },
          orderBy: [{ displayName: 'asc' }],
          take: 200,
        }),
      ]);

      const ruleMap = new Map(rules.map((r) => [r.id, r]));
      const missingRuleIds = [
        ...new Set(tasks.flatMap((task) => (task.ruleId && !ruleMap.has(task.ruleId) ? [task.ruleId] : []))),
      ];
      if (missingRuleIds.length > 0) {
        const extraRules = await tx.patrolRule.findMany({
          where: { id: { in: missingRuleIds } },
          include: { butler: { select: { displayName: true } } },
        });
        for (const rule of extraRules) ruleMap.set(rule.id, rule);
      }
      const todayStr = toShanghaiDateStr(new Date());

      let waitForTotal = 0;
      let waitForOverTimeTotal = 0;
      let waitForNormalTotal = 0;
      let doneTotal = 0;
      let doneOverTimeTotal = 0;
      let doneNormalTotal = 0;
      let cancelTotal = 0;
      let cancelManualTotal = 0;
      let cancelAutomaticTotal = 0;

      for (const t of tasks) {
        const scheduledStr = t.scheduledDate.toISOString().slice(0, 10);
        if (t.status === 'PENDING') {
          waitForTotal += 1;
          if (scheduledStr < todayStr) {
            waitForOverTimeTotal += 1;
          } else {
            waitForNormalTotal += 1;
          }
        } else if (t.status === 'COMPLETED' || t.status === 'ISSUE_FOUND') {
          doneTotal += 1;
          const completedStr = t.completedAt ? toShanghaiDateStr(t.completedAt) : todayStr;
          if (completedStr > scheduledStr) {
            doneOverTimeTotal += 1;
          } else {
            doneNormalTotal += 1;
          }
        } else if (t.status === 'CANCELLED') {
          cancelTotal += 1;
          if (t.resultStatus === 'CANCELLED_AUTO') {
            cancelAutomaticTotal += 1;
          } else {
            cancelManualTotal += 1;
          }
        }
      }

      const kw = query.keyword?.trim().toLowerCase() ?? '';
      const filteredTasks = tasks.filter((t) => {
        if (query.statusGroup === 'PENDING' && t.status !== 'PENDING') return false;
        if (query.statusGroup === 'DONE' && t.status !== 'COMPLETED' && t.status !== 'ISSUE_FOUND') return false;
        if (query.statusGroup === 'CANCELLED' && t.status !== 'CANCELLED') return false;
        if (query.status && t.status !== query.status) return false;
        if (query.butlerMemberId && t.butlerMemberId !== query.butlerMemberId) return false;
        if (query.storeId && t.storeId !== query.storeId) return false;
        if (query.triggerMode && t.triggerMode !== query.triggerMode) return false;
        if (query.resultStatus && t.resultStatus !== query.resultStatus) return false;
        if (query.ruleMode) {
          const rule = t.ruleId ? ruleMap.get(t.ruleId) : undefined;
          if (!rule || rule.ruleMode !== query.ruleMode) return false;
        }
        const schedStr = t.scheduledDate.toISOString().slice(0, 10);
        if (query.startDate && schedStr < query.startDate) return false;
        if (query.endDate && schedStr > query.endDate) return false;
        if (
          kw &&
          !`${t.taskNo} ${t.roomAddress} ${t.inspectorName} ${t.butler?.displayName ?? ''} ${t.issueSummary ?? ''}`
            .toLowerCase()
            .includes(kw)
        ) {
          return false;
        }
        return true;
      });

      const housingVisible = canViewPatrolHousing(tenant);
      const detailRoomIds = housingVisible
        ? [...new Set(filteredTasks.flatMap((t) => (t.roomId ? [t.roomId] : [])))]
        : [];
      const [detailRooms, linkedOrders] = housingVisible
        ? await Promise.all([
            detailRoomIds.length === 0
              ? Promise.resolve([])
              : tx.room.findMany({
                  where: { id: { in: detailRoomIds } },
                  include: {
                    housing: {
                      select: {
                        doorNumber: true,
                        houseCode: true,
                        community: { select: { communityName: true } },
                      },
                    },
                  },
                }),
            detailRoomIds.length === 0
              ? Promise.resolve([])
              : tx.repairWorkOrder.findMany({
                  where: { roomId: { in: detailRoomIds }, deletedAt: null, kind: { in: ['REPAIR', 'CLEANING'] } },
                  orderBy: [{ createdAt: 'desc' }],
                  select: { id: true, roomId: true, kind: true, orderStatus: true },
                }),
          ])
        : [[], []];
      const detailByRoom = new Map(detailRooms.map((room) => [room.id, room]));
      const latestRepair = new Map<string, (typeof linkedOrders)[number]>();
      const latestCleaning = new Map<string, (typeof linkedOrders)[number]>();
      for (const order of linkedOrders) {
        if (order.kind === 'REPAIR' && !latestRepair.has(order.roomId)) latestRepair.set(order.roomId, order);
        if (order.kind === 'CLEANING' && !latestCleaning.has(order.roomId)) latestCleaning.set(order.roomId, order);
      }

      let butlerRoomCounts: ReturnType<typeof countRoomsByBusiness> | null = null;
      if (housingVisible && query.butlerCountId) {
        const counted = await this.selectPatrolPlanRooms(tx, tenant, {
          planMode: 'BY_BUTLER',
          patrolType: 'ALL',
          includeFrozen: query.countIncludeFrozen === true,
          storeId: query.countStoreId ?? null,
          butlerMemberId: query.butlerCountId,
        });
        butlerRoomCounts = countRoomsByBusiness(counted);
      }

      const summary = housingVisible
        ? {
            activeRulesCount: rules.filter((r) => r.isActive).length,
            totalTasks: tasks.length,
            pendingCount: waitForTotal,
            issueFoundCount: tasks.filter((t) => t.status === 'ISSUE_FOUND').length,
            completedCount: tasks.filter((t) => t.status === 'COMPLETED').length,
            convertedRepairCount: tasks.filter((t) => Boolean(t.convertedWorkOrderId)).length,
            waitForTotal,
            waitForOverTimeTotal,
            waitForNormalTotal,
            doneTotal,
            doneOverTimeTotal,
            doneNormalTotal,
            cancelTotal,
            cancelManualTotal,
            cancelAutomaticTotal,
          }
        : {
            activeRulesCount: rules.filter((r) => r.isActive).length,
            totalTasks: 0,
            pendingCount: 0,
            issueFoundCount: 0,
            completedCount: 0,
            convertedRepairCount: 0,
            waitForTotal: 0,
            waitForOverTimeTotal: 0,
            waitForNormalTotal: 0,
            doneTotal: 0,
            doneOverTimeTotal: 0,
            doneNormalTotal: 0,
            cancelTotal: 0,
            cancelManualTotal: 0,
            cancelAutomaticTotal: 0,
          };

      const roomPage = splitPatrolPlanRooms(rooms);
      const planRoomsTruncated = housingVisible && roomPage.truncated;
      const planRooms = housingVisible
        ? roomPage.rooms.map((r) => ({
            id: r.id,
            housingId: r.housingId,
            storeId: r.storeId,
            storeName: r.store.storeName,
            businessType: r.businessType,
            houseCode: r.houseCode,
            doorNumber: r.housing.doorNumber,
            floorNumber: r.floorNumber,
            roomNumber: r.roomNumber,
            isFrozen: r.isFrozen,
            communityName: r.housing.community.communityName,
            butlerMemberId: r.butlerMemberId,
            roomButlerMemberId: r.roomButlerMemberId,
            housingButlerMemberId: r.housing.butlerMemberId,
            label: `${r.housing.community.communityName} ${r.housing.doorNumber} · ${r.roomNumber}`,
          }))
        : [];

      return {
        summary,
        rules: rules.map((r) => ({
          id: r.id,
          ruleName: r.ruleName,
          businessType: r.businessType,
          storeId: r.storeId,
          storeName: r.storeName,
          cycleType: r.cycleType,
          ruleMode: r.ruleMode,
          butlerMemberId: r.butlerMemberId,
          butlerName: r.butler?.displayName ?? null,
          checklistItems: Array.isArray(r.checklistItems) ? r.checklistItems : [],
          assigneeName: r.assigneeName,
          isActive: r.isActive,
          planMode: r.planMode,
          includeFrozen: r.includeFrozen,
          skipHolidays: r.skipHolidays,
          planStartDate: r.planStartDate ? r.planStartDate.toISOString().slice(0, 10) : null,
          planEndDate: r.planEndDate ? r.planEndDate.toISOString().slice(0, 10) : null,
          planTimeStart: r.planTimeStart,
          planTimeEnd: r.planTimeEnd,
          overdueRemind: r.overdueRemind,
          abnormalRemind: r.abnormalRemind,
          itemConfig: r.itemConfig,
          createdAt: r.createdAt.toISOString(),
        })),
        tasks: housingVisible
          ? filteredTasks.map((t) => {
              const schedStr = t.scheduledDate.toISOString().slice(0, 10);
              const isOvertime =
                t.status === 'PENDING'
                  ? schedStr < todayStr
                  : t.status === 'COMPLETED' || t.status === 'ISSUE_FOUND'
                    ? (t.completedAt ? toShanghaiDateStr(t.completedAt) : todayStr) > schedStr
                    : false;
              const detail = t.roomId ? detailByRoom.get(t.roomId) : undefined;
              const converted = t.convertedWorkOrderId
                ? linkedOrders.find((order) => order.id === t.convertedWorkOrderId)
                : undefined;
              const repairOrder =
                converted?.kind === 'REPAIR' ? converted : t.roomId ? latestRepair.get(t.roomId) : undefined;
              const cleaningOrder = t.roomId ? latestCleaning.get(t.roomId) : undefined;
              return {
                id: t.id,
                taskNo: t.taskNo,
                ruleId: t.ruleId,
                housingId: t.housingId,
                roomId: t.roomId,
                roomAddress: t.roomAddress,
                houseCode: detail?.houseCode ?? detail?.housing.houseCode ?? null,
                propertyAddress: detail?.housing.community.communityName ?? null,
                doorNumber: detail?.housing.doorNumber ?? null,
                planName: t.ruleId ? (ruleMap.get(t.ruleId)?.ruleName ?? null) : null,
                storeId: t.storeId,
                storeName: t.storeName,
                inspectorName: t.inspectorName,
                butlerMemberId: t.butlerMemberId,
                butlerName: t.butler?.displayName ?? null,
                triggerMode: t.triggerMode,
                resultStatus: t.resultStatus,
                isOvertime,
                scheduledDate: schedStr,
                completedAt: t.completedAt ? t.completedAt.toISOString() : null,
                status: t.status,
                score: t.score,
                checkResults: Array.isArray(t.checkResults) ? t.checkResults : [],
                issueSummary: t.issueSummary,
                convertedWorkOrderId: t.convertedWorkOrderId,
                repairStatus: repairOrder ? linkedWorkOrderLabel(repairOrder.orderStatus) : NO_LINKED_WORK_ORDER,
                cleaningStatus: cleaningOrder ? linkedWorkOrderLabel(cleaningOrder.orderStatus) : NO_LINKED_WORK_ORDER,
                remark: t.remark,
              };
            })
          : [],
        candidateRooms: planRooms.map((r) => ({
          id: r.id,
          housingId: r.housingId,
          storeId: r.storeId,
          label: r.label,
          businessType: r.businessType,
        })),
        planRooms,
        planRoomsTruncated,
        candidateButlers: housingVisible
          ? candidateButlers.map((m) => ({
              id: m.id,
              displayName: m.displayName,
              storeId: m.storeId,
              storeName: m.store.storeName,
            }))
          : [],
        butlerRoomCounts,
        stores: stores.map((s) => ({ id: s.id, storeName: s.storeName })),
      };
    });
  }

  async upsertPatrolRule(
    tenant: TenantContext,
    id: string | null,
    input: {
      ruleName: string;
      businessType: 'ALL' | 'JOINT' | 'WHOLE' | 'CENTRALIZED';
      storeId?: string | null;
      cycleType: 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY' | 'QUARTERLY';
      ruleMode?: string;
      butlerMemberId?: string | null;
      checklistItems: Array<{ itemName: string; required: boolean }>;
      assigneeName: string;
      isActive: boolean;
      planMode?: string | null;
      includeFrozen?: boolean;
      skipHolidays?: boolean;
      planTimeStart?: string | null;
      planTimeEnd?: string | null;
      overdueRemind?: string | null;
      abnormalRemind?: string | null;
      itemConfig?: Prisma.InputJsonValue | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (!input.ruleName.trim() || !input.assigneeName.trim()) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '规则名称与巡房人不能为空或纯空格');
      }
      const effectiveStoreId = input.storeId !== undefined ? input.storeId : defaultWorkStoreId(tenant);
      if (effectiveStoreId) {
        assertStoreIdInTenantScope(tenant, effectiveStoreId, '关联门店不存在');
      } else if (!isUnrestrictedScope(tenant)) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '当前数据权限不允许创建全公司通用巡房规则');
      }
      const store = effectiveStoreId ? await tx.storeFront.findFirst({ where: { id: effectiveStoreId, deletedAt: null } }) : null;
      if (effectiveStoreId && !store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
      }
      if (input.butlerMemberId) {
        const butler = await tx.companyMember.findFirst({
          where: { id: input.butlerMemberId },
          select: { id: true },
        });
        if (!butler) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '指定的管家成员不存在');
        }
      }

      if (id) {
        const existing = await tx.patrolRule.findFirst({ where: { id } });
        if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房规则不存在');
        if (!isUnrestrictedScope(tenant) || workStoreWhere(tenant).storeId) {
          assertStoreIdInTenantScope(tenant, existing.storeId, '巡房规则不存在');
        }
        const updated = await tx.patrolRule.update({
          where: { id },
          data: {
            ruleName: input.ruleName.trim(),
            businessType: input.businessType,
            storeId: store?.id ?? null,
            storeName: store?.storeName ?? '全部门店',
            cycleType: input.cycleType,
            ruleMode: input.ruleMode ?? existing.ruleMode,
            butlerMemberId: input.butlerMemberId !== undefined ? input.butlerMemberId : existing.butlerMemberId,
            checklistItems: input.checklistItems as Prisma.InputJsonValue,
            assigneeName: input.assigneeName.trim(),
            isActive: input.isActive,
            ...(input.planMode !== undefined ? { planMode: input.planMode } : {}),
            ...(input.includeFrozen !== undefined ? { includeFrozen: input.includeFrozen } : {}),
            ...(input.skipHolidays !== undefined ? { skipHolidays: input.skipHolidays } : {}),
            ...(input.planTimeStart !== undefined ? { planTimeStart: input.planTimeStart } : {}),
            ...(input.planTimeEnd !== undefined ? { planTimeEnd: input.planTimeEnd } : {}),
            ...(input.overdueRemind !== undefined ? { overdueRemind: input.overdueRemind } : {}),
            ...(input.abnormalRemind !== undefined ? { abnormalRemind: input.abnormalRemind } : {}),
            ...(input.itemConfig !== undefined ? { itemConfig: input.itemConfig ?? Prisma.JsonNull } : {}),
          },
        });
        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'PatrolRule',
          entityId: updated.id,
          actionCode: 'PATROL_RULE_UPDATED',
          actorMemberId: tenant.memberId,
          requestId: tenant.requestId,
          afterState: { ruleName: updated.ruleName, ruleMode: updated.ruleMode, butlerMemberId: updated.butlerMemberId },
        });
        return {
          id: updated.id,
          ruleName: updated.ruleName,
          ruleMode: updated.ruleMode,
          butlerMemberId: updated.butlerMemberId,
        };
      }

      const created = await tx.patrolRule.create({
        data: {
          companyId: tenant.companyId,
          ruleName: input.ruleName.trim(),
          businessType: input.businessType,
          storeId: store?.id ?? null,
          storeName: store?.storeName ?? '全部门店',
          cycleType: input.cycleType,
          ruleMode: input.ruleMode ?? 'CUSTOM',
          butlerMemberId: input.butlerMemberId ?? null,
          checklistItems: input.checklistItems as Prisma.InputJsonValue,
          assigneeName: input.assigneeName.trim(),
          isActive: input.isActive,
          ...(input.planMode !== undefined ? { planMode: input.planMode } : {}),
          ...(input.includeFrozen !== undefined ? { includeFrozen: input.includeFrozen } : {}),
          ...(input.skipHolidays !== undefined ? { skipHolidays: input.skipHolidays } : {}),
          ...(input.planTimeStart !== undefined ? { planTimeStart: input.planTimeStart } : {}),
          ...(input.planTimeEnd !== undefined ? { planTimeEnd: input.planTimeEnd } : {}),
          ...(input.overdueRemind !== undefined ? { overdueRemind: input.overdueRemind } : {}),
          ...(input.abnormalRemind !== undefined ? { abnormalRemind: input.abnormalRemind } : {}),
          ...(input.itemConfig !== undefined ? { itemConfig: input.itemConfig ?? Prisma.JsonNull } : {}),
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PatrolRule',
        entityId: created.id,
        actionCode: 'PATROL_RULE_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { ruleName: created.ruleName, ruleMode: created.ruleMode, butlerMemberId: created.butlerMemberId },
      });
      return {
        id: created.id,
        ruleName: created.ruleName,
        ruleMode: created.ruleMode,
        butlerMemberId: created.butlerMemberId,
      };
    });
  }

  async deletePatrolRule(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.patrolRule.findFirst({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房规则不存在');
      if (!isUnrestrictedScope(tenant) || workStoreWhere(tenant).storeId) {
        assertStoreIdInTenantScope(tenant, existing.storeId, '巡房规则不存在');
      }
      await tx.patrolRule.delete({ where: { id } });
      return { deleted: true, id };
    });
  }

  async generatePatrolTasksFromRule(
    tenant: TenantContext,
    ruleId: string,
    input: { scheduledDate: string; limit: number },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rule = await tx.patrolRule.findFirst({ where: { id: ruleId } });
      if (!rule) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房规则不存在');
      if (rule.storeId && (!isUnrestrictedScope(tenant) || workStoreWhere(tenant).storeId)) {
        assertStoreIdInTenantScope(tenant, rule.storeId, '巡房规则不存在');
      }

      // planMode 为空是旧规则：不看 includeFrozen / skipHolidays，生成结果与加列前一致。
      const legacyPlan = rule.planMode == null;
      if (
        !legacyPlan &&
        rule.skipHolidays &&
        PATROL_HOLIDAY_FILTER_MODE === 'WEEKEND_ONLY' &&
        isPatrolPlanWeekend(input.scheduledDate)
      ) {
        return { createdCount: 0, taskIds: [] as string[] };
      }

      const modeFilter: Prisma.RoomWhereInput = {};
      if (rule.ruleMode === 'VACANT') {
        modeFilter.leaseState = 'VACANT';
      } else if (rule.ruleMode === 'LEASED') {
        modeFilter.leaseState = 'LEASED';
      } else if (rule.ruleMode === 'DECORATING') {
        modeFilter.isConfiguring = true;
      } else if (rule.ruleMode === 'BUTLER_ALL' && rule.butlerMemberId) {
        modeFilter.OR = [
          { butlerMemberId: rule.butlerMemberId },
          { roomButlerMemberId: rule.butlerMemberId },
          { housing: { butlerMemberId: rule.butlerMemberId } },
        ];
      }

      const rooms = await tx.room.findMany({
        where: {
          AND: [
            buildPrimaryRoomOperationalScopeWhere(tenant),
            {
              deletedAt: null,
              ...(rule.businessType !== 'ALL' ? { businessType: rule.businessType as Prisma.EnumBusinessTypeFilter } : {}),
              ...(rule.storeId ? { storeId: rule.storeId } : {}),
              ...(!legacyPlan && !rule.includeFrozen ? { isFrozen: false } : {}),
            },
            modeFilter,
          ],
        },
        include: {
          store: { select: { storeName: true } },
          housing: { select: { id: true, butlerMemberId: true, doorNumber: true, community: { select: { communityName: true } } } },
        },
        take: input.limit,
      });

      const createdIds: string[] = [];
      for (const r of rooms) {
        const taskNo = `XF-${new Date().toISOString().slice(2, 7).replace('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
        const resolvedButlerId = rule.butlerMemberId ?? r.roomButlerMemberId ?? r.butlerMemberId ?? r.housing.butlerMemberId ?? null;
        const t = await tx.patrolTask.create({
          data: {
            companyId: tenant.companyId,
            taskNo,
            ruleId: rule.id,
            housingId: r.housingId,
            roomId: r.id,
            roomAddress: `${r.housing.community.communityName} ${r.housing.doorNumber} · ${r.roomNumber}`,
            storeId: r.storeId,
            storeName: r.store.storeName,
            inspectorName: rule.assigneeName,
            butlerMemberId: resolvedButlerId,
            triggerMode: 'RULE',
            resultStatus: 'NOT_STARTED',
            scheduledDate: new Date(input.scheduledDate),
            status: 'PENDING',
            score: 100,
            remark: `由巡房计划【${rule.ruleName}】自动派发`,
          },
        });
        createdIds.push(t.id);
      }

      if (createdIds.length > 0) {
        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'PatrolRule',
          entityId: rule.id,
          actionCode: 'PATROL_TASKS_GENERATED',
          actorMemberId: tenant.memberId,
          requestId: tenant.requestId,
          afterState: { createdCount: createdIds.length, ruleMode: rule.ruleMode },
        });
      }

      return { createdCount: createdIds.length, taskIds: createdIds };
    });
  }

  private async selectPatrolPlanRooms(
    tx: PatrolTx,
    tenant: TenantContext,
    input: {
      planMode: 'BY_HOUSING' | 'BY_BUTLER';
      businessType?: 'JOINT' | 'WHOLE' | 'CENTRALIZED';
      patrolType: 'CUSTOM' | 'ALL';
      roomIds?: string[];
      housingId?: string | null;
      floorNumber?: number | null;
      doorNumber?: string | null;
      includeFrozen: boolean;
      storeId?: string | null;
      butlerMemberId?: string;
    },
  ) {
    if (input.planMode === 'BY_BUTLER') {
      if (!input.butlerMemberId) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '按管家创建必须选择巡房管家');
      }
      const butler = await tx.companyMember.findFirst({
        where: { id: input.butlerMemberId },
        select: { id: true, storeId: true, displayName: true },
      });
      if (!butler) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房管家不存在');
      }
      assertStoreIdInTenantScope(tenant, butler.storeId, '巡房管家不存在');
    }

    if (input.storeId) {
      assertStoreIdInTenantScope(tenant, input.storeId, '关联门店不存在');
      const store = await tx.storeFront.findFirst({
        where: { id: input.storeId, deletedAt: null },
        select: { id: true },
      });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
      }
    }

    if (input.planMode === 'BY_HOUSING' && input.patrolType === 'CUSTOM') {
      for (const roomId of input.roomIds ?? []) {
        await assertRoomOperationalInScope(tx, tenant, roomId, '房源不存在');
        const room = await tx.room.findFirst({
          where: { id: roomId, deletedAt: null },
          select: { id: true, businessType: true, storeId: true },
        });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
        }
        if (input.businessType && room.businessType !== input.businessType) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '所选房源的业务类型与计划不一致');
        }
        if (input.storeId && room.storeId !== input.storeId) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
        }
      }
    }

    const storeWhere = workStoreWhere(tenant, input.storeId ?? undefined);
    return tx.room.findMany({
      where: {
        AND: [
          buildPrimaryRoomOperationalScopeWhere(tenant),
          storeWhere,
          { deletedAt: null },
          ...(input.businessType ? [{ businessType: input.businessType }] : []),
          ...(!input.includeFrozen ? [{ isFrozen: false }] : []),
          ...(input.housingId ? [{ housingId: input.housingId }] : []),
          ...(input.floorNumber != null ? [{ floorNumber: input.floorNumber }] : []),
          ...(input.doorNumber ? [{ housing: { doorNumber: input.doorNumber } }] : []),
          ...(input.planMode === 'BY_HOUSING' && input.patrolType === 'CUSTOM' ? [{ id: { in: input.roomIds ?? [] } }] : []),
          ...(input.planMode === 'BY_BUTLER'
            ? [
                {
                  OR: [
                    { butlerMemberId: input.butlerMemberId },
                    { roomButlerMemberId: input.butlerMemberId },
                    { housing: { butlerMemberId: input.butlerMemberId } },
                  ],
                },
              ]
            : []),
        ],
      },
      include: {
        store: { select: { storeName: true } },
        housing: {
          select: {
            id: true,
            doorNumber: true,
            houseCode: true,
            butlerMemberId: true,
            community: { select: { communityName: true } },
          },
        },
      },
      orderBy: [{ houseCode: 'asc' }, { roomNumber: 'asc' }],
    });
  }

  async createPatrolPlan(tenant: TenantContext, input: CreatePatrolPlanInput) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const dates = expandPatrolPlanDates(input.dateStart, input.dateEnd, input.skipHolidays);
      const rooms = await this.selectPatrolPlanRooms(tx, tenant, {
        planMode: input.planMode,
        businessType: input.planMode === 'BY_HOUSING' ? input.businessType : undefined,
        patrolType: input.patrolType,
        roomIds: input.roomIds,
        housingId: input.housingId,
        floorNumber: input.floorNumber,
        doorNumber: input.doorNumber,
        includeFrozen: input.includeFrozen,
        storeId: input.storeId,
        butlerMemberId: input.butlerMemberId,
      });
      const roomCounts = countRoomsByBusiness(rooms);
      if (dates.length === 0) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '勾选「过滤节假日」后，所选日期区间没有可巡房的工作日，请调整计划巡房日期',
        );
      }
      if (roomCounts.total === 0) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '所选范围内没有可巡房的房源，请调整房源范围或改为包含冻结房源',
        );
      }
      if (roomCounts.total * dates.length > 2000) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '一次生成的巡房任务过多');
      }

      let inspectorMember: { id: string; displayName: string; storeId: string } | null = null;
      if (input.planMode === 'BY_HOUSING' && input.inspectorSource === 'CUSTOM' && input.inspectorMemberId) {
        inspectorMember = await tx.companyMember.findFirst({
          where: { id: input.inspectorMemberId },
          select: { id: true, displayName: true, storeId: true },
        });
        if (!inspectorMember) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房人不存在');
        }
        assertStoreIdInTenantScope(tenant, inspectorMember.storeId, '巡房人不存在');
      }

      let planButler: { id: string; displayName: string } | null = null;
      if (input.planMode === 'BY_BUTLER' && input.butlerMemberId) {
        planButler = await tx.companyMember.findFirst({
          where: { id: input.butlerMemberId },
          select: { id: true, displayName: true },
        });
      }

      const butlerIds = [
        ...new Set(
          rooms.flatMap((room) =>
            [room.roomButlerMemberId, room.butlerMemberId, room.housing.butlerMemberId].filter(
              (id): id is string => Boolean(id),
            ),
          ),
        ),
      ];
      const butlerNames = new Map(
        (
          butlerIds.length === 0
            ? []
            : await tx.companyMember.findMany({
                where: { id: { in: butlerIds } },
                select: { id: true, displayName: true },
              })
        ).map((member) => [member.id, member.displayName]),
      );

      // 未点选店面时：工作范围只有一个门店就记在该店，否则记为全部门店。
      const workStoreFilter = workStoreWhere(tenant);
      const singleWorkStoreId = typeof workStoreFilter.storeId === 'string' ? workStoreFilter.storeId : null;
      const effectiveStoreId = input.storeId ?? singleWorkStoreId;
      if (effectiveStoreId) {
        assertStoreIdInTenantScope(tenant, effectiveStoreId, '关联门店不存在');
      } else if (!isUnrestrictedScope(tenant)) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '当前数据权限不允许创建全公司通用巡房计划');
      }
      const store = effectiveStoreId
        ? await tx.storeFront.findFirst({
            where: { id: effectiveStoreId, deletedAt: null },
            select: { id: true, storeName: true },
          })
        : null;
      if (effectiveStoreId && !store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
      }
      const ruleName =
        input.ruleName?.trim() ||
        (input.planMode === 'BY_BUTLER'
          ? `按管家巡房 ${input.dateStart}至${input.dateEnd}`
          : `按房源巡房 ${input.dateStart}至${input.dateEnd}`);
      const assigneeName =
        input.planMode === 'BY_BUTLER'
          ? (planButler?.displayName ?? PATROL_UNSET_BUTLER_INSPECTOR)
          : input.inspectorSource === 'HOUSING_BUTLER'
            ? '房源管家'
            : (inspectorMember?.displayName ?? PATROL_UNSET_BUTLER_INSPECTOR);

      const rule = await tx.patrolRule.create({
        data: {
          companyId: tenant.companyId,
          ruleName,
          businessType: input.planMode === 'BY_HOUSING' ? (input.businessType ?? 'CENTRALIZED') : 'ALL',
          storeId: store?.id ?? null,
          storeName: store?.storeName ?? '全部门店',
          cycleType: 'MONTHLY',
          ruleMode: 'CUSTOM',
          planMode: input.planMode,
          includeFrozen: input.includeFrozen,
          skipHolidays: input.skipHolidays,
          planStartDate: new Date(`${input.dateStart}T00:00:00Z`),
          planEndDate: new Date(`${input.dateEnd}T00:00:00Z`),
          planTimeStart: input.planTimeStart,
          planTimeEnd: input.planTimeEnd,
          overdueRemind: input.overdueRemind,
          abnormalRemind: input.abnormalRemind,
          itemConfig: input.itemConfig as Prisma.InputJsonValue,
          checklistItems: input.itemConfig.checklistItems as Prisma.InputJsonValue,
          assigneeName,
          butlerMemberId:
            input.planMode === 'BY_BUTLER' ? (input.butlerMemberId ?? null) : (inspectorMember?.id ?? null),
          isActive: true,
        },
      });

      const taskIds: string[] = [];
      for (const date of dates) {
        for (const room of rooms) {
          const housingButlerId = room.roomButlerMemberId ?? room.butlerMemberId ?? room.housing.butlerMemberId ?? null;
          const taskButlerId =
            input.planMode === 'BY_BUTLER'
              ? (input.butlerMemberId ?? null)
              : input.inspectorSource === 'HOUSING_BUTLER'
                ? housingButlerId
                : (inspectorMember?.id ?? null);
          const inspectorName =
            input.planMode === 'BY_BUTLER'
              ? (planButler?.displayName ?? PATROL_UNSET_BUTLER_INSPECTOR)
              : input.inspectorSource === 'HOUSING_BUTLER'
                ? (housingButlerId ? butlerNames.get(housingButlerId) : undefined) ?? PATROL_UNSET_BUTLER_INSPECTOR
                : (inspectorMember?.displayName ?? PATROL_UNSET_BUTLER_INSPECTOR);
          const taskNo = `XF-${new Date().toISOString().slice(2, 7).replace('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
          const created = await tx.patrolTask.create({
            data: {
              companyId: tenant.companyId,
              taskNo,
              ruleId: rule.id,
              housingId: room.housingId,
              roomId: room.id,
              roomAddress: `${room.housing.community.communityName} ${room.housing.doorNumber} · ${room.roomNumber}`,
              storeId: room.storeId,
              storeName: room.store.storeName,
              inspectorName,
              butlerMemberId: taskButlerId,
              triggerMode: 'RULE',
              resultStatus: 'NOT_STARTED',
              scheduledDate: new Date(date),
              status: 'PENDING',
              score: 100,
              remark: `由巡房计划【${rule.ruleName}】自动派发`,
            },
          });
          taskIds.push(created.id);
        }
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PatrolRule',
        entityId: rule.id,
        actionCode: 'PATROL_PLAN_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          ruleName: rule.ruleName,
          planMode: rule.planMode,
          createdCount: taskIds.length,
          overdueRemind: rule.overdueRemind,
          abnormalRemind: rule.abnormalRemind,
          remindersNotDispatched: true,
        },
      });

      return {
        id: rule.id,
        ruleName: rule.ruleName,
        planMode: rule.planMode,
        createdCount: taskIds.length,
        taskIds,
        roomCounts,
        dates,
        remindersDisconnected: true,
      };
    });
  }

  async createPatrolTask(
    tenant: TenantContext,
    input: {
      ruleId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      roomAddress: string;
      storeId?: string | null;
      butlerMemberId?: string | null;
      triggerMode?: 'MANUAL' | 'RULE';
      inspectorName: string;
      scheduledDate: string;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (!input.roomAddress.trim() || !input.inspectorName.trim()) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '房间地址与巡房人不能为空或纯空格');
      }
      if (input.ruleId) {
        const rule = await tx.patrolRule.findFirst({ where: { id: input.ruleId }, select: { id: true } });
        if (!rule) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联巡房规则不存在');
        }
      }
      if (input.storeId) {
        assertStoreIdInTenantScope(tenant, input.storeId, '关联门店不存在');
      }
      const store = input.storeId ? await tx.storeFront.findFirst({ where: { id: input.storeId, deletedAt: null } }) : null;
      if (input.storeId && !store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
      }
      if (input.roomId) {
        await lockRoomForUpdate(tx, input.roomId);
        await assertRoomOperationalInScope(tx, tenant, input.roomId, '关联房间不存在');
      }
      if (input.housingId) {
        await assertHousingOperationalInScope(tx, tenant, input.housingId, '关联房源不存在');
      }
      const room = input.roomId
        ? await tx.room.findFirst({
            where: { id: input.roomId, deletedAt: null },
            include: {
              store: { select: { storeName: true } },
              housing: { select: { id: true, storeId: true, butlerMemberId: true } },
            },
          })
        : null;
      if (input.roomId && !room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
      }

      const explicitHousing = input.housingId
        ? await tx.housing.findFirst({
            where: { id: input.housingId, deletedAt: null },
            select: { id: true, storeId: true, butlerMemberId: true },
          })
        : null;
      if (input.housingId && !explicitHousing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房源不存在');
      }
      if (room && explicitHousing && room.housingId !== explicitHousing.id) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '巡房房间不属于指定房源');
      }
      if (store && (room || explicitHousing) && store.id !== (room?.storeId ?? explicitHousing?.storeId)) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '巡房房源不属于指定门店');
      }
      const resolvedHousingId = input.housingId ?? room?.housingId ?? null;
      const housing = explicitHousing;

      const resolvedButlerId =
        input.butlerMemberId ??
        room?.roomButlerMemberId ??
        room?.butlerMemberId ??
        room?.housing?.butlerMemberId ??
        housing?.butlerMemberId ??
        null;

      if (resolvedButlerId) {
        const butler = await tx.companyMember.findFirst({ where: { id: resolvedButlerId }, select: { id: true } });
        if (!butler) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '指定的管家成员不存在');
        }
      }

      const resolvedStoreId = store?.id ?? room?.storeId ?? housing?.storeId ?? defaultWorkStoreId(tenant);
      if (!isUnrestrictedScope(tenant)) {
        assertStoreIdInTenantScope(tenant, resolvedStoreId, '关联门店不存在');
      }
      const resolvedStoreName =
        store?.storeName ??
        room?.store?.storeName ??
        (resolvedStoreId ? (await tx.storeFront.findFirst({ where: { id: resolvedStoreId }, select: { storeName: true } }))?.storeName : null) ??
        null;

      const taskNo = `XF-${new Date().toISOString().slice(2, 7).replace('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
      const created = await tx.patrolTask.create({
        data: {
          companyId: tenant.companyId,
          taskNo,
          ruleId: input.ruleId ?? null,
          housingId: resolvedHousingId,
          roomId: room?.id ?? null,
          roomAddress: input.roomAddress.trim(),
          storeId: resolvedStoreId,
          storeName: resolvedStoreName,
          inspectorName: input.inspectorName.trim(),
          butlerMemberId: resolvedButlerId,
          triggerMode: input.triggerMode ?? 'MANUAL',
          resultStatus: 'NOT_STARTED',
          scheduledDate: new Date(input.scheduledDate),
          status: 'PENDING',
          score: 100,
          remark: input.remark ?? null,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PatrolTask',
        entityId: created.id,
        actionCode: 'PATROL_TASK_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          taskNo: created.taskNo,
          housingId: created.housingId,
          roomId: created.roomId,
          butlerMemberId: created.butlerMemberId,
        },
      });

      return {
        id: created.id,
        taskNo: created.taskNo,
        status: created.status,
        housingId: created.housingId,
        butlerMemberId: created.butlerMemberId,
        triggerMode: created.triggerMode,
        resultStatus: created.resultStatus,
      };
    });
  }

  async completePatrolTask(
    tenant: TenantContext,
    id: string,
    input: {
      status: 'COMPLETED' | 'ISSUE_FOUND';
      score: number;
      checkResults: Array<{ itemName: string; passed: boolean; note?: string }>;
      issueSummary?: string | null;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM patrol_tasks WHERE id = ${id}::uuid FOR UPDATE`;
      const existing = await tx.patrolTask.findFirst({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房任务不存在');
      await this.assertPatrolTaskInScope(tx, tenant, existing);
      if (existing.status !== 'PENDING') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅待巡房任务支持提交巡房结果',
        );
      }
      const nextResultStatus = input.status === 'ISSUE_FOUND' ? 'ABNORMAL' : 'NORMAL';
      const updated = await tx.patrolTask.update({
        where: { id },
        data: {
          status: input.status,
          resultStatus: nextResultStatus,
          score: input.score,
          completedAt: new Date(),
          checkResults: input.checkResults as Prisma.InputJsonValue,
          issueSummary: input.issueSummary ?? null,
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PatrolTask',
        entityId: updated.id,
        actionCode: 'PATROL_TASK_COMPLETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { status: existing.status, resultStatus: existing.resultStatus },
        afterState: { status: updated.status, resultStatus: updated.resultStatus, score: updated.score },
      });
      return { id: updated.id, status: updated.status, resultStatus: updated.resultStatus, score: updated.score };
    });
  }

  async changePatrolTaskUser(
    tenant: TenantContext,
    id: string,
    input: { butlerMemberId: string; inspectorName?: string; remark?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.patrolTask.findFirst({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房任务不存在');
      await this.assertPatrolTaskInScope(tx, tenant, existing);
      if (existing.status !== 'PENDING') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅待巡房任务支持改派巡房人',
        );
      }

      const member = await tx.companyMember.findFirst({
        where: { id: input.butlerMemberId },
        select: { id: true, displayName: true },
      });
      if (!member) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标巡房人不存在');
      }

      const updated = await tx.patrolTask.update({
        where: { id },
        data: {
          butlerMemberId: member.id,
          inspectorName: input.inspectorName?.trim() || member.displayName,
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PatrolTask',
        entityId: updated.id,
        actionCode: 'PATROL_CHANGE_USER',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { butlerMemberId: existing.butlerMemberId, inspectorName: existing.inspectorName },
        afterState: { butlerMemberId: updated.butlerMemberId, inspectorName: updated.inspectorName },
      });

      return {
        id: updated.id,
        taskNo: updated.taskNo,
        butlerMemberId: updated.butlerMemberId,
        inspectorName: updated.inspectorName,
      };
    });
  }

  async cancelPatrolTask(
    tenant: TenantContext,
    id: string,
    input: { cancelType?: 'MANUAL' | 'AUTO'; remark?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM patrol_tasks WHERE id = ${id}::uuid FOR UPDATE`;
      const existing = await tx.patrolTask.findFirst({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房任务不存在');
      await this.assertPatrolTaskInScope(tx, tenant, existing);
      if (existing.status !== 'PENDING') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅待巡房任务支持取消',
        );
      }
      const nextResultStatus = input.cancelType === 'AUTO' ? 'CANCELLED_AUTO' : 'CANCELLED_MANUAL';
      const updated = await tx.patrolTask.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          resultStatus: nextResultStatus,
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PatrolTask',
        entityId: updated.id,
        actionCode: 'PATROL_TASK_CANCELLED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { status: existing.status },
        afterState: { status: updated.status, resultStatus: updated.resultStatus },
      });

      return { id: updated.id, status: updated.status, resultStatus: updated.resultStatus };
    });
  }

  async convertPatrolTaskToRepair(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const task = await tx.patrolTask.findFirst({ where: { id } });
      if (!task) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房任务不存在');
      if (task.storeId) assertStoreIdInTenantScope(tenant, task.storeId, '巡房任务不存在');
      if (!task.roomId) await this.assertPatrolTaskInScope(tx, tenant, task);

      // 先锁原房间再判断它是否存活。原房间存在但不属于任务房源时拒绝，
      // 只有原房间缺失或已软删时才允许从同房源选择其它可见房间。
      const roomScope: Prisma.RoomWhereInput = {
        AND: [buildPrimaryRoomOperationalScopeWhere(tenant)],
        deletedAt: null,
        ...(task.housingId ? { housingId: task.housingId } : {}),
        ...(task.storeId ? { storeId: task.storeId } : {}),
      };
      let roomId = task.roomId;
      if (roomId) {
        await lockRoomForUpdate(tx, roomId);
        const original = await tx.room.findFirst({ where: { id: roomId, deletedAt: null }, select: { housingId: true } });
        if (original && task.housingId && original.housingId !== task.housingId) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '巡房房间不属于任务房源');
        }
        if (!original) roomId = null;
      }
      if (!roomId && task.housingId) {
        const fallback = await tx.room.findFirst({
          where: roomScope, orderBy: [{ roomNumber: 'asc' }, { id: 'asc' }], select: { id: true },
        });
        roomId = fallback?.id ?? null;
        if (roomId) await lockRoomForUpdate(tx, roomId);
      }
      if (!roomId) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '巡房任务未关联有效房源房间，无法转为维修工单');
      }
      const targetRoom = await tx.room.findFirst({ where: { ...roomScope, id: roomId } });
      if (!targetRoom) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房任务关联房间超出数据权限范围');
      }
      const workOrderId = randomUUID();
      const claimed = await tx.patrolTask.updateMany({
        where: {
          id: task.id, status: 'ISSUE_FOUND', convertedWorkOrderId: null,
          storeId: task.storeId, housingId: task.housingId, roomId: task.roomId, butlerMemberId: task.butlerMemberId,
        },
        data: { convertedWorkOrderId: workOrderId },
      });
      if (!claimed.count) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '仅当前发现隐患且尚未转单的巡房任务可转报修');
      }

      const orderNo = `GD-XF-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const resolvedButlerId =
        task.butlerMemberId ?? targetRoom.roomButlerMemberId ?? targetRoom.butlerMemberId ?? null;
      await lockCompanyMembersForUpdate(tx, tenant.companyId, [resolvedButlerId, tenant.memberId]);
      // 巡房转维修也必须复用创建时的最终人员校验：本店、在职/试用、未停用。
      await assertWorkOrderMemberEligible(
        tx,
        tenant.companyId,
        targetRoom.storeId,
        resolvedButlerId,
        '工单管家',
      );
      await assertWorkOrderDispatcherEligible(tx, tenant, targetRoom.storeId, '派单人');
      const workOrder = await tx.repairWorkOrder.create({
        data: {
          id: workOrderId,
          companyId: tenant.companyId,
          orderNo,
          storeId: targetRoom.storeId,
          roomId: targetRoom.id,
          kind: 'REPAIR',
          source: 'SYSTEM_AUTO',
          categoryCode: 'PATROL_ISSUE',
          description: `[巡房转报修 ${task.taskNo}] ${task.issueSummary || task.remark || task.roomAddress}`,
          orderStatus: 'SUBMITTED',
          preAuditStatus: 'APPROVED',
          responsibility: 'COMPANY',
          collectCost: '0.00',
          partsCost: '0.00',
          dispatcherMemberId: tenant.memberId,
          butlerMemberId: resolvedButlerId,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PatrolTask',
        entityId: task.id,
        actionCode: 'PATROL_CONVERTED_REPAIR',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { taskNo: task.taskNo, workOrderId: workOrder.id, orderNo: workOrder.orderNo },
      });

      return { taskId: task.id, workOrderId: workOrder.id, orderNo: workOrder.orderNo };
    });
  }

  async deletePatrolTask(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.patrolTask.findFirst({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '巡房任务不存在');
      await this.assertPatrolTaskInScope(tx, tenant, existing);
      await tx.patrolTask.delete({ where: { id } });
      return { deleted: true, id };
    });
  }

  async exportPatrolTasksXlsx(tenant: TenantContext, query: Parameters<QftLeaseExtensionsService['listPatrolOverview']>[1]) {
    const data = await this.listPatrolOverview(tenant, query);
    const statusMap: Record<string, string> = {
      PENDING: '待巡检',
      ISSUE_FOUND: '发现隐患',
      COMPLETED: '巡检合格',
      CANCELLED: '已取消',
    };
    const headers = ['任务单号', '房源地址', '门店', '巡房人', '关联管家', '计划日期', '评分', '状态', '隐患汇总', '已转维修单号'];
    const rows = data.tasks.map((t) => [
      t.taskNo,
      t.roomAddress,
      t.storeName ?? '',
      t.inspectorName,
      t.butlerName ?? '',
      t.scheduledDate,
      t.score,
      statusMap[t.status] ?? t.status,
      t.issueSummary ?? '',
      t.convertedWorkOrderId ?? '',
    ]);
    return buildQftExcelBuffer(headers, rows, '巡房任务台账');
  }

  // ============================================================================
  // 2. 批量核验 & 网签备案 (Clean-Room Gov Platform Adapter)
  // ============================================================================

  async listPropertyVerifyOverview(tenant: TenantContext, query: { verifyStatus?: string; keyword?: string }) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopedRoomWhere: Prisma.RoomWhereInput = {
        AND: [buildPrimaryRoomOperationalScopeWhere(tenant), { deletedAt: null }],
      };
      const scopedRoomIds = (!isUnrestrictedScope(tenant) || workStoreWhere(tenant).storeId)
        ? (await tx.room.findMany({ where: scopedRoomWhere, select: { id: true } })).map((r) => r.id)
        : null;
      const [records, rooms] = await Promise.all([
        tx.propertyVerifyRecord.findMany({
          where: scopedRoomIds ? { roomId: { in: scopedRoomIds } } : undefined,
          orderBy: [{ createdAt: 'desc' }],
        }),
        tx.room.findMany({
          where: scopedRoomWhere,
          include: {
            housing: {
              select: {
                doorNumber: true,
                community: { select: { communityName: true, city: { select: { cityName: true } } } },
              },
            },
          },
          orderBy: [{ houseCode: 'asc' }, { roomNumber: 'asc' }],
          take: 100,
        }),
      ]);

      const latestByRoomId = new Map<string, (typeof records)[number]>();
      for (const r of records) {
        if (r.roomId && !latestByRoomId.has(r.roomId)) {
          latestByRoomId.set(r.roomId, r);
        }
      }

      const statusCounts = {
        '0': records.filter((r) => r.verifyStatus === 'UNVERIFIED').length,
        '1': records.filter((r) => r.verifyStatus === 'VERIFYING').length,
        '2': records.filter((r) => r.verifyStatus === 'VERIFIED').length,
        '3': records.filter((r) => r.verifyStatus === 'FAILED').length,
        filed: records.filter((r) => r.verifyStatus === 'FILED').length,
      };

      const kw = query.keyword?.trim().toLowerCase() ?? '';
      const filtered = records.filter((r) => {
        if (query.verifyStatus && r.verifyStatus !== query.verifyStatus) return false;
        if (kw && !`${r.verifyNo} ${r.houseCode} ${r.roomAddress} ${r.verifyCode ?? ''} ${r.filingNo ?? ''}`.toLowerCase().includes(kw)) {
          return false;
        }
        return true;
      });

      return {
        summary: {
          total: records.length,
          unverifiedCount: statusCounts['0'],
          verifyingCount: statusCounts['1'],
          verifiedCount: statusCounts['2'],
          failedCount: statusCounts['3'],
          filedCount: statusCounts.filed,
          statusCounts,
        },
        items: filtered.map((r) => ({
          id: r.id,
          verifyNo: r.verifyNo,
          roomId: r.roomId,
          houseCode: r.houseCode,
          roomAddress: r.roomAddress,
          cityName: r.cityName,
          verifyChannel: r.verifyChannel,
          certNo: r.certNo,
          verifyStatus: r.verifyStatus,
          verifyStatusCode: VERIFY_STATUS_CODE_MAP[r.verifyStatus] ?? 0,
          houseDeclareReadyForRegister: r.verifyStatus === 'VERIFIED' || r.verifyStatus === 'FILED',
          verifyCode: r.verifyCode,
          filingNo: r.filingNo,
          verifiedAt: r.verifiedAt ? r.verifiedAt.toISOString() : null,
          expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
          operatorName: r.operatorName,
        })),
        candidateRooms: rooms.map((r) => {
          const latest = latestByRoomId.get(r.id);
          const vStatus = latest?.verifyStatus ?? 'UNVERIFIED';
          return {
            id: r.id,
            houseCode: r.houseCode,
            cityName: r.housing.community.city.cityName,
            label: `${r.housing.community.communityName} ${r.housing.doorNumber} · ${r.roomNumber}`,
            verifyStatus: vStatus,
            verifyStatusCode: VERIFY_STATUS_CODE_MAP[vStatus] ?? 0,
            houseDeclareReadyForRegister: vStatus === 'VERIFIED' || vStatus === 'FILED',
          };
        }),
      };
    });
  }

  async getRoomVerifyReadiness(tenant: TenantContext, roomId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertRoomOperationalInScope(tx, tenant, roomId, '房间不存在');

      const [latestRecord, gateConfig] = await Promise.all([
        tx.propertyVerifyRecord.findFirst({
          where: { roomId },
          orderBy: [{ createdAt: 'desc' }],
        }),
        tx.businessRuleConfig.findUnique({
          where: {
            companyId_scopeType_scopeId_ruleDomain_ruleKey: {
              companyId: tenant.companyId,
              scopeType: 'COMPANY',
              scopeId: tenant.companyId,
              ruleDomain: 'AUDIT_GATE',
              ruleKey: 'contract_gates',
            },
          },
        }),
      ]);

      const gatePayload = (gateConfig?.rulePayload || {}) as { requirePropertyVerifyBeforeSign?: boolean };
      const verifyStatus = latestRecord?.verifyStatus ?? 'UNVERIFIED';
      const verifyStatusCode = VERIFY_STATUS_CODE_MAP[verifyStatus] ?? 0;
      const houseDeclareReadyForRegister = verifyStatus === 'VERIFIED' || verifyStatus === 'FILED';

      return {
        roomId,
        verifyStatus,
        verifyStatusCode,
        houseDeclareReadyForRegister,
        requirePropertyVerifyBeforeSign: Boolean(gatePayload.requirePropertyVerifyBeforeSign),
        latestRecord: latestRecord
          ? {
              id: latestRecord.id,
              verifyNo: latestRecord.verifyNo,
              verifyStatus: latestRecord.verifyStatus,
              verifyCode: latestRecord.verifyCode,
              filingNo: latestRecord.filingNo,
              verifiedAt: latestRecord.verifiedAt ? latestRecord.verifiedAt.toISOString() : null,
              expiresAt: latestRecord.expiresAt ? latestRecord.expiresAt.toISOString() : null,
            }
          : null,
      };
    });
  }

  async batchVerifyProperties(
    tenant: TenantContext,
    input: { roomIds: string[]; cityName: string; verifyChannel: string; certNoPrefix?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rooms = await tx.room.findMany({
        where: {
          AND: [buildPrimaryRoomOperationalScopeWhere(tenant), { id: { in: input.roomIds }, deletedAt: null }],
        },
        include: { housing: { select: { doorNumber: true, community: { select: { communityName: true } } } } },
      });
      if (rooms.length === 0) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '未找到有效的待核验房间');
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + 180 * 86400_000);
      const createdList: string[] = [];
      for (const r of rooms) {
        const ts = randomUUID().slice(0, 6).toUpperCase();
        const rec = await tx.propertyVerifyRecord.create({
          data: {
            companyId: tenant.companyId,
            verifyNo: `HY-${now.toISOString().slice(2, 7).replace('-', '')}-${ts}`,
            roomId: r.id,
            houseCode: r.houseCode,
            roomAddress: `${r.housing.community.communityName} ${r.housing.doorNumber} · ${r.roomNumber}`,
            cityName: input.cityName.trim(),
            verifyChannel: input.verifyChannel.trim(),
            certNo: input.certNoPrefix ? `${input.certNoPrefix}-${ts}` : `产权核验号-${ts}`,
            verifyStatus: 'VERIFIED',
            verifyCode: `HY-CODE-${ts}`,
            verifiedAt: now,
            expiresAt,
            operatorName: tenant.displayName,
          },
        });
        createdList.push(rec.id);
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PropertyVerifyRecord',
        entityId: createdList[0],
        actionCode: 'PROPERTY_BATCH_VERIFY',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { verifiedCount: createdList.length, cityName: input.cityName },
      });

      return { verifiedCount: createdList.length, ids: createdList };
    });
  }

  async filePropertyVerify(tenant: TenantContext, id: string, input: { filingNo?: string }) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.propertyVerifyRecord.findFirst({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '核验记录不存在');
      if (existing.roomId) {
        await assertRoomOperationalInScope(tx, tenant, existing.roomId, '核验记录不存在');
      } else if (!isUnrestrictedScope(tenant) || workStoreWhere(tenant).storeId) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '核验记录不存在');
      }
      const now = new Date();
      const verifyCode = existing.verifyCode || `HY-CODE-${randomUUID().slice(0, 6).toUpperCase()}`;
      const filingNo = input.filingNo?.trim() || `WQ-${now.toISOString().slice(2, 7).replace('-', '')}-${randomUUID().slice(0, 5).toUpperCase()}`;
      const updated = await tx.propertyVerifyRecord.update({
        where: { id },
        data: {
          verifyStatus: 'FILED',
          verifyCode,
          filingNo,
          verifiedAt: existing.verifiedAt ?? now,
          expiresAt: existing.expiresAt ?? new Date(now.getTime() + 180 * 86400_000),
          operatorName: tenant.displayName,
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PropertyVerifyRecord',
        entityId: updated.id,
        actionCode: 'PROPERTY_VERIFY_FILED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { verifyStatus: updated.verifyStatus, filingNo: updated.filingNo, verifyCode: updated.verifyCode },
      });
      return {
        id: updated.id,
        verifyStatus: updated.verifyStatus,
        verifyStatusCode: 2,
        houseDeclareReadyForRegister: true,
        filingNo: updated.filingNo,
        verifyCode: updated.verifyCode,
      };
    });
  }

  async deletePropertyVerify(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.propertyVerifyRecord.findFirst({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '核验记录不存在');
      if (existing.roomId) {
        await assertRoomOperationalInScope(tx, tenant, existing.roomId, '核验记录不存在');
      } else if (!isUnrestrictedScope(tenant) || workStoreWhere(tenant).storeId) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '核验记录不存在');
      }
      await tx.propertyVerifyRecord.delete({ where: { id } });
      return { deleted: true, id };
    });
  }

  async exportPropertyVerifyXlsx(tenant: TenantContext, query: { verifyStatus?: string; keyword?: string }) {
    const data = await this.listPropertyVerifyOverview(tenant, query);
    const statusMap: Record<string, string> = {
      UNVERIFIED: '待核验',
      VERIFYING: '核验中',
      VERIFIED: '核验通过',
      FAILED: '核验失败',
      FILED: '已网签备案',
    };
    const headers = ['核验流水号', '房源编号', '房间地址', '城市', '核验监管平台', '产权证号', '核验状态', '官方核验码', '网签备案号', '操作人'];
    const rows = data.items.map((r) => [
      r.verifyNo,
      r.houseCode,
      r.roomAddress,
      r.cityName,
      r.verifyChannel,
      r.certNo ?? '',
      statusMap[r.verifyStatus] ?? r.verifyStatus,
      r.verifyCode ?? '',
      r.filingNo ?? '',
      r.operatorName,
    ]);
    return buildQftExcelBuffer(headers, rows, '房源批量核验与备案');
  }

  // ============================================================================
  // 3. 酒店订单 / 日租短租 (预订 -> 入住发密码 -> 退房自动生成财务账单 + 价格试算)
  // ============================================================================

  async listHotelOrders(tenant: TenantContext, query: { orderStatus?: string; channelSource?: string; keyword?: string }) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const allowedStoreIds = resolveAllowedStoreIds(tenant);
      const scopedRoomWhere: Prisma.RoomWhereInput = {
        AND: [buildPrimaryRoomOperationalScopeWhere(tenant), { deletedAt: null }],
      };
      const scopedRoomIds =
        !isUnrestrictedScope(tenant) && tenant.dataRange === 'SELF'
          ? (await tx.room.findMany({ where: scopedRoomWhere, select: { id: true } })).map((r) => r.id)
          : null;
      const orderScopeWhere: Prisma.HotelShortOrderWhereInput = isUnrestrictedScope(tenant)
        ? {}
        : tenant.dataRange === 'SELF'
          ? { roomId: { in: scopedRoomIds ?? [] } }
          : { storeId: { in: allowedStoreIds ?? [] } };

      const [all, rooms] = await Promise.all([
        tx.hotelShortOrder.findMany({
          where: { AND: [workStoreWhere(tenant), orderScopeWhere] },
          orderBy: [{ checkInDate: 'desc' }, { createdAt: 'desc' }],
        }),
        tx.room.findMany({
          where: scopedRoomWhere,
          include: { housing: { select: { doorNumber: true, community: { select: { communityName: true } } } } },
          orderBy: [{ houseCode: 'asc' }, { roomNumber: 'asc' }],
          take: 100,
        }),
      ]);

      const kw = query.keyword?.trim().toLowerCase() ?? '';
      const filtered = all.filter((o) => {
        if (query.orderStatus && o.orderStatus !== query.orderStatus) return false;
        if (query.channelSource && o.channelSource !== query.channelSource) return false;
        if (
          kw &&
          !`${o.orderNo} ${o.guestName} ${o.roomAddress} ${o.roomTypeName ?? ''} ${o.doorPasswordCode ?? ''}`
            .toLowerCase()
            .includes(kw)
        ) {
          return false;
        }
        return true;
      });

      const revenueTotal = all
        .filter((o) => o.orderStatus !== 'CANCELLED')
        .reduce((acc, o) => acc.plus(toDecimal(o.paidAmount)), toDecimal('0'))
        .toDecimalPlaces(2)
        .toFixed(2);

      const roomTypes = Array.from(
        new Set(
          rooms
            .filter((r) => r.businessType === 'CENTRALIZED' && r.roomTypeName)
            .map((r) => r.roomTypeName as string),
        ),
      );

      return {
        summary: {
          total: all.length,
          reservedCount: all.filter((o) => o.orderStatus === 'RESERVED').length,
          checkedInCount: all.filter((o) => o.orderStatus === 'CHECKED_IN').length,
          checkedOutCount: all.filter((o) => o.orderStatus === 'CHECKED_OUT').length,
          revenueTotal,
        },
        roomTypes,
        items: filtered.map((o) => ({
          id: o.id,
          orderNo: o.orderNo,
          roomId: o.roomId,
          roomTypeName: o.roomTypeName,
          roomAddress: o.roomAddress,
          storeId: o.storeId,
          storeName: o.storeName,
          channelSource: o.channelSource,
          guestName: o.guestName,
          guestPhoneMasked: o.guestPhoneMasked,
          guestIdCardMasked: o.guestIdCardMasked,
          checkInDate: o.checkInDate.toISOString().slice(0, 10),
          checkOutDate: o.checkOutDate.toISOString().slice(0, 10),
          nights: o.nights,
          nightlyRate: toMoneyStr(o.nightlyRate),
          totalAmount: toMoneyStr(o.totalAmount),
          depositAmount: toMoneyStr(o.depositAmount),
          paidAmount: toMoneyStr(o.paidAmount),
          orderStatus: o.orderStatus,
          doorPasswordCode: o.doorPasswordCode,
          financeBillId: o.financeBillId,
          remark: o.remark,
        })),
        candidateRooms: rooms.map((r) => ({
          id: r.id,
          storeId: r.storeId,
          businessType: r.businessType,
          roomTypeName: r.roomTypeName,
          label: `${r.housing.community.communityName} ${r.housing.doorNumber} · ${r.roomNumber}`,
        })),
      };
    });
  }

  async calculateHotelOrderPrice(
    tenant: TenantContext,
    input: {
      checkInDate: string;
      checkOutDate: string;
      nightlyRate?: string;
      roomId?: string | null;
      depositAmount?: string;
      discountAmount?: string;
    },
  ) {
    const start = new Date(`${input.checkInDate}T00:00:00Z`);
    const end = new Date(`${input.checkOutDate}T00:00:00Z`);
    if (end <= start) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '离店日期必须晚于入住日期（至少 1 晚）');
    }
    const nights = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400_000));

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      let resolvedRate = input.nightlyRate;
      if (!resolvedRate && input.roomId) {
        await assertRoomOperationalInScope(tx, tenant, input.roomId, '关联房间不存在');
        const room = await tx.room.findFirst({
          where: { id: input.roomId, deletedAt: null },
          select: { id: true, pricingAmount: true },
        });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
        }
        resolvedRate = toMoneyStr(toDecimal(room.pricingAmount).div(30));
      }

      const rateStr = toMoneyStr(resolvedRate || '0.00');
      const roomFeeDec = toDecimal(rateStr).mul(nights);
      const depositStr = toMoneyStr(input.depositAmount || '0.00');
      const discountStr = toMoneyStr(input.discountAmount || '0.00');
      const afterDiscount = roomFeeDec.minus(toDecimal(discountStr));
      const totalDec = afterDiscount.greaterThan(0) ? afterDiscount : toDecimal('0');
      const payableDec = totalDec.plus(toDecimal(depositStr));

      return {
        nights,
        nightlyRate: rateStr,
        roomFeeTotal: toMoneyStr(roomFeeDec),
        depositAmount: depositStr,
        discountAmount: discountStr,
        totalAmount: toMoneyStr(totalDec),
        payableAmount: toMoneyStr(payableDec),
      };
    });
  }

  async createHotelOrder(
    tenant: TenantContext,
    input: {
      roomId?: string | null;
      roomTypeName?: string | null;
      roomAddress: string;
      storeId?: string | null;
      channelSource: string;
      guestName: string;
      guestPhone: string;
      guestIdCardMasked?: string | null;
      checkInDate: string;
      checkOutDate: string;
      nightlyRate: string;
      depositAmount: string;
      paidAmount: string;
      remark?: string | null;
    },
  ) {
    const start = new Date(`${input.checkInDate}T00:00:00Z`);
    const end = new Date(`${input.checkOutDate}T00:00:00Z`);
    if (end <= start) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '离店日期必须晚于入住日期（至少 1 晚）');
    }
    const nights = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400_000));
    const totalAmount = toMoneyStr(toDecimal(input.nightlyRate).mul(nights));

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (!input.roomAddress.trim() || !input.guestName.trim() || !input.guestPhone.trim()) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '房间地址、住客姓名与联系电话不能为空或纯空格');
      }
      if (input.roomId) {
        await assertRoomOperationalInScope(tx, tenant, input.roomId, '关联房间不存在');
      }
      const room = input.roomId
        ? await tx.room.findFirst({
            where: { id: input.roomId, deletedAt: null },
            include: { store: { select: { storeName: true } } },
          })
        : null;
      if (input.roomId && !room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
      }

      let store = null as { id: string; storeName: string } | null;
      if (input.storeId) {
        assertStoreIdInTenantScope(tenant, input.storeId, '关联门店不存在');
        store = await tx.storeFront.findFirst({
          where: { id: input.storeId, deletedAt: null },
          select: { id: true, storeName: true },
        });
        if (!store) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
        }
      } else {
        const fallbackCandidateId = room?.storeId ?? defaultWorkStoreId(tenant);
        if (fallbackCandidateId) {
          assertStoreIdInTenantScope(tenant, fallbackCandidateId, '关联门店不存在');
          store = await tx.storeFront.findFirst({
            where: { id: fallbackCandidateId, deletedAt: null },
            select: { id: true, storeName: true },
          });
        }
        if (!store && isUnrestrictedScope(tenant)) {
          store = await tx.storeFront.findFirst({
            where: { deletedAt: null },
            orderBy: { createdAt: 'asc' },
            select: { id: true, storeName: true },
          });
        }
      }
      if (!store) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '未找到可用门店，请先配置门店');
      }
      const resolvedRoomTypeName = input.roomTypeName?.trim() || room?.roomTypeName || null;

      const orderNo = `RZ-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomUUID().slice(0, 5).toUpperCase()}`;
      const created = await tx.hotelShortOrder.create({
        data: {
          companyId: tenant.companyId,
          orderNo,
          roomId: room?.id ?? null,
          roomTypeName: resolvedRoomTypeName,
          roomAddress: input.roomAddress.trim(),
          storeId: store.id,
          storeName: store.storeName,
          channelSource: input.channelSource,
          guestName: input.guestName.trim(),
          guestPhoneEncrypted: encryptPii(input.guestPhone.trim()),
          guestPhoneMasked: maskPhone(input.guestPhone.trim()),
          guestIdCardMasked: input.guestIdCardMasked ?? null,
          checkInDate: start,
          checkOutDate: end,
          nights,
          nightlyRate: toMoneyStr(input.nightlyRate),
          totalAmount,
          depositAmount: toMoneyStr(input.depositAmount),
          paidAmount: toMoneyStr(input.paidAmount),
          orderStatus: 'RESERVED',
          remark: input.remark ?? null,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'HotelShortOrder',
        entityId: created.id,
        actionCode: 'HOTEL_ORDER_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          orderNo: created.orderNo,
          roomId: created.roomId,
          roomTypeName: created.roomTypeName,
          nights,
          totalAmount,
        },
      });

      return {
        id: created.id,
        orderNo: created.orderNo,
        roomTypeName: created.roomTypeName,
        nights,
        totalAmount,
        orderStatus: created.orderStatus,
      };
    });
  }

  async transitionHotelOrder(
    tenant: TenantContext,
    id: string,
    input: {
      action: 'CHECK_IN' | 'CHECK_OUT' | 'CANCEL';
      doorPasswordCode?: string;
      postToFinance: boolean;
      checkoutType?: 'EXPIRED_CHECKOUT' | 'EARLY_CHECKOUT' | 'ORDER_CANCEL' | '到期退房' | '提前退房' | '订单取消';
      actualCheckOutDate?: string;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.hotelShortOrder.findFirst({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '酒店日租订单不存在');
      if (tenant.workContextOptions) assertStoreIdInTenantScope(tenant, existing.storeId, '酒店日租订单不存在');
      if (existing.roomId) {
        await assertRoomOperationalInScope(tx, tenant, existing.roomId, '酒店日租订单不存在');
      } else {
        assertStoreIdInTenantScope(tenant, existing.storeId, '酒店日租订单不存在');
      }

      if (input.action === 'CHECK_IN') {
        if (existing.orderStatus !== 'RESERVED') {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '仅已预订订单允许办理入住');
        }
        const pwd = input.doorPasswordCode?.trim() || `${Math.floor(100000 + Math.random() * 899999)}#`;
        const updated = await tx.hotelShortOrder.update({
          where: { id },
          data: {
            orderStatus: 'CHECKED_IN',
            doorPasswordCode: pwd,
            ...(input.remark ? { remark: input.remark } : {}),
          },
        });
        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'HotelShortOrder',
          entityId: updated.id,
          actionCode: 'HOTEL_ORDER_CHECK_IN',
          actorMemberId: tenant.memberId,
          requestId: tenant.requestId,
          beforeState: { orderStatus: existing.orderStatus },
          afterState: { orderStatus: updated.orderStatus },
        });
        return { id: updated.id, orderStatus: updated.orderStatus, doorPasswordCode: updated.doorPasswordCode };
      }

      if (input.action === 'CANCEL' || input.checkoutType === 'ORDER_CANCEL' || input.checkoutType === '订单取消') {
        if (existing.orderStatus !== 'RESERVED') {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '仅待入住订单支持取消');
        }
        const updated = await tx.hotelShortOrder.update({
          where: { id },
          data: { orderStatus: 'CANCELLED', ...(input.remark ? { remark: input.remark } : {}) },
        });
        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'HotelShortOrder',
          entityId: updated.id,
          actionCode: 'HOTEL_ORDER_CANCELLED',
          actorMemberId: tenant.memberId,
          requestId: tenant.requestId,
          beforeState: { orderStatus: existing.orderStatus },
          afterState: { orderStatus: updated.orderStatus },
        });
        return { id: updated.id, orderStatus: updated.orderStatus };
      }

      // CHECK_OUT strictly requires CHECKED_IN
      if (existing.orderStatus !== 'CHECKED_IN') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅在住中订单支持办理退房',
        );
      }

      let effectiveNights = existing.nights;
      let effectiveTotalAmount = toMoneyStr(existing.totalAmount);
      let effectiveCheckOutDate = existing.checkOutDate;

      if ((input.checkoutType === 'EARLY_CHECKOUT' || input.checkoutType === '提前退房') && input.actualCheckOutDate) {
        const actualEnd = new Date(`${input.actualCheckOutDate}T00:00:00Z`);
        if (actualEnd < existing.checkInDate) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '实际离店日期不能早于入住日期',
          );
        }
        if (actualEnd > existing.checkOutDate) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '提前退房的实际离店日期不能晚于原计划离店日期',
          );
        }
        effectiveNights = Math.max(1, Math.round((actualEnd.getTime() - existing.checkInDate.getTime()) / 86400_000));
        effectiveTotalAmount = toMoneyStr(toDecimal(existing.nightlyRate).mul(effectiveNights));
        effectiveCheckOutDate = actualEnd;
      }

      let financeBillId = existing.financeBillId;
      if (input.postToFinance && !financeBillId && toDecimal(effectiveTotalAmount).gt(0)) {
        const subj = await tx.feeSubject.findFirst({ where: { groupCode: '121' } });
        if (subj) {
          const room = existing.roomId
            ? await tx.room.findFirst({ where: { id: existing.roomId }, select: { housingId: true, houseCode: true, storeId: true } })
            : null;
          const fallbackStoreId =
            existing.storeId ||
            room?.storeId ||
            tenant.storeId ||
            (await tx.storeFront.findFirst({ where: { deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true } }))?.id;
          if (!fallbackStoreId) {
            throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '缺少有效门店，无法生成日租财务账单');
          }
          const billCode = `ZD-RZ-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
          const bill = await tx.financeBill.create({
            data: {
              companyId: tenant.companyId,
              billCode,
              storeId: fallbackStoreId,
              housingId: room?.housingId ?? null,
              roomId: existing.roomId,
              houseCodeSnapshot: room?.houseCode ?? null,
              sourceType: 'MANUAL_ENTRY',
              tradeDirection: 'RECEIVABLE',
              counterpartyType: 'TENANT',
              counterpartyName: existing.guestName,
              propertyAddressSnapshot: existing.roomAddress,
              billTerm: `日租订单 ${existing.orderNo} (${effectiveNights}晚)`,
              tradeDate: new Date(),
              receivableAmount: effectiveTotalAmount,
              realAmount: effectiveTotalAmount,
              debtAmount: '0.00',
              billStatus: 'SETTLED',
              salesmanMemberId: tenant.memberId,
            },
          });
          await tx.financeBillItem.create({
            data: {
              companyId: tenant.companyId,
              billId: bill.id,
              billItemCode: `ZDMX-RZ-${randomUUID().slice(0, 6).toUpperCase()}`,
              feeSubjectId: subj.id,
              level1Code: subj.groupCode,
              level2Code: subj.subjectCode,
              tradeDirection: 'RECEIVABLE',
              itemTradeDate: new Date(),
              amount: effectiveTotalAmount,
              realAmount: effectiveTotalAmount,
              costBearingParty: 'TENANT',
              remark: `酒店日租退房结算：${existing.orderNo}`,
            },
          });
          financeBillId = bill.id;
        }
      }

      const updated = await tx.hotelShortOrder.update({
        where: { id },
        data: {
          orderStatus: 'CHECKED_OUT',
          checkOutDate: effectiveCheckOutDate,
          nights: effectiveNights,
          totalAmount: effectiveTotalAmount,
          paidAmount: effectiveTotalAmount,
          financeBillId,
          ...(input.remark ? { remark: input.remark } : {}),
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'HotelShortOrder',
        entityId: updated.id,
        actionCode: 'HOTEL_ORDER_CHECK_OUT',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { orderStatus: existing.orderStatus, nights: existing.nights },
        afterState: {
          orderStatus: updated.orderStatus,
          nights: updated.nights,
          totalAmount: effectiveTotalAmount,
          checkoutType: input.checkoutType ?? 'EXPIRED_CHECKOUT',
          financeBillId: updated.financeBillId,
        },
        ...(financeBillId ? { deltaAmount: effectiveTotalAmount } : {}),
      });

      return {
        id: updated.id,
        orderStatus: updated.orderStatus,
        nights: updated.nights,
        totalAmount: toMoneyStr(updated.totalAmount),
        financeBillId: updated.financeBillId,
      };
    });
  }

  async deleteHotelOrder(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.hotelShortOrder.findFirst({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '酒店日租订单不存在');
      if (tenant.workContextOptions) assertStoreIdInTenantScope(tenant, existing.storeId, '酒店日租订单不存在');
      if (existing.roomId) {
        await assertRoomOperationalInScope(tx, tenant, existing.roomId, '酒店日租订单不存在');
      } else {
        assertStoreIdInTenantScope(tenant, existing.storeId, '酒店日租订单不存在');
      }
      await tx.hotelShortOrder.delete({ where: { id } });
      return { deleted: true, id };
    });
  }

  async exportHotelOrdersXlsx(tenant: TenantContext, query: { orderStatus?: string; channelSource?: string; keyword?: string }) {
    const data = await this.listHotelOrders(tenant, query);
    const statusMap: Record<string, string> = {
      RESERVED: '待入住',
      CHECKED_IN: '在住中',
      CHECKED_OUT: '已退房',
      CANCELLED: '已取消',
    };
    const headers = ['订单编号', '渠道', '房型', '房间地址', '住客姓名', '联系电话', '入住日期', '离店日期', '晚数', '房费总额(元)', '状态', '门锁临时密码'];
    const rows = data.items.map((o) => [
      o.orderNo,
      o.channelSource,
      o.roomTypeName ?? '',
      o.roomAddress,
      o.guestName,
      o.guestPhoneMasked,
      o.checkInDate,
      o.checkOutDate,
      o.nights,
      o.totalAmount,
      statusMap[o.orderStatus] ?? o.orderStatus,
      o.doorPasswordCode ?? '',
    ]);
    return buildQftExcelBuffer(headers, rows, '日租酒店订单');
  }
}

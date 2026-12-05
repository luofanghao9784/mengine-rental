import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import commonCaseFolding from '@unicode/unicode-17.0.0/Case_Folding/C/symbols';
import fullCaseFolding from '@unicode/unicode-17.0.0/Case_Folding/F/symbols';
import { AUTH_CODES, ERROR_CODES, normalizeCoreField3BizMatrix, workOrderTradeDateSchema, type CoreBizType } from '@mengine/contracts';
import { Prisma, type RepairWorkOrder } from '@mengine/database';
import {
  addMoney,
  buildRoomDataScopeWhere,
  decryptPii,
  encryptPii,
  evaluateFieldPermissions,
  isMaskedPlaceholder,
  maskBankAccount,
  maskPersonName,
  maskPhone,
  REDACTED_MONEY,
  redactAggregate,
  redactMoney,
  redactText,
  resolveFieldVisible,
  resolveEffectiveRules,
  shanghaiDayStartUtc,
  shanghaiNextDayStartUtc,
  subMoney,
  toDecimal,
  toMoneyStr,
  type FieldRedactionActor,
} from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import {
  assertHousingOperationalInScope,
  assertRoomOperationalInScope,
  assertStoreIdInTenantScope,
  assertWorkOrderDispatcherEligible,
  assertWorkOrderMemberEligible,
  buildContractOperationalScopeWhere,
  buildEntrustPayoutScopeWhere,
  buildFinanceBillScopeWhere,
  buildFinanceFlowScopeWhere,
  buildPrimaryHousingOperationalScopeWhere,
  buildPrimaryRoomOperationalScopeWhere,
  isStoreIdInTenantScope,
  isUnrestrictedScope,
  lockCompanyMembersForUpdate,
  lockRoomForUpdate,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import {
  lockHousingsForShare,
  lockRoomsForUpdate,
  lockWorkOrderForFinance,
  lockWorkOrdersForUpdate,
  workOrderBillAmount,
  workOrderBillDirection,
  writeWorkOrderBill,
} from '../../common/work-order-finance.helper';
import { preAuditMatchesOrder } from '../../common/work-order-pre-audit';
import type { TenantContext } from '../../common/tenant.context';
import { workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import {
  financeBillNameSelect,
  isFinanceBillNameVisible,
  loadFinanceRedactionActor,
  redactFinanceBillName,
  resolveFinanceBillAmountVisible,
  resolveTenantNameVisible,
  roomTenantNameSelect,
} from '../finance/finance-bill-redaction';
import { deriveRoomVacantDays, loadRoomVacantSinceMap, loadVacancyLossVisibility } from '../property/vacant-days.helper';
import { resolvePayoutAmountVisible } from '../finance/finance.service';

const SHANGHAI_OFFSET_MS = 8 * 3600_000;

function toShanghaiDateStr(d: Date): string {
  return new Date(d.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

function parseShanghaiBoundary(dateStr: string, hhmm: string): Date {
  return new Date(`${dateStr}T${hhmm}:00+08:00`);
}

function foldCheckoutName(name: string): string {
  // Unicode 默认完整折叠使用 C 和 F 映射；没有映射的码点保持原样。
  return Array.from(name.trim(), (char) => fullCaseFolding.get(char) ?? commonCaseFolding.get(char) ?? char).join('');
}

export interface AttendanceRulePolicy {
  workStartTime: string;
  workEndTime: string;
  graceMinutes: number;
  allowAppGps: boolean;
  allowQrScan: boolean;
  allowFieldCheckin: boolean;
}

const DEFAULT_ATTENDANCE_POLICY: AttendanceRulePolicy = {
  workStartTime: '09:00',
  workEndTime: '18:00',
  graceMinutes: 10,
  allowAppGps: true,
  allowQrScan: true,
  allowFieldCheckin: true,
};

/**
 * 待与全房通核对：收租客费、配件费谁可见。
 * 内部约定是超管，或持有财务账单查看权限。待老板确认前不要改成别的字段开关。
 */
export function workOrderMoneyVisible(tenant: { isSuperManager: boolean; authCodes: readonly string[] }): boolean {
  return tenant.isSuperManager || tenant.authCodes.includes(AUTH_CODES.FINANCE_BILL_VIEW);
}

/** 待与全房通核对：已采到的进展示例句，不能当成状态枚举映射。 */
export const WORK_ORDER_PROGRESS_EXAMPLES_PENDING_QFT = ['完成维修/任务', '维修任务已结束', '入户没有电源'] as const;

/** 没有对应列时列表与导出统一用这个占位，不编造业务值。 */
export const WORK_ORDER_FIELD_PENDING = '待接入';

/**
 * 待与全房通核对：底栏「员工报修」是否包含系统自动生成。
 * 当前只计 PC 与 APP，系统自动单仍进入金额汇总，但不计进这一条数。
 */
const WORK_ORDER_STAFF_REPORT_SOURCES = ['PC', 'APP'] as const;

export function workOrderPostingAmount(order: Pick<RepairWorkOrder, 'responsibility' | 'collectCost' | 'partsCost'>) {
  const [preferred, fallback] = order.responsibility === 'TENANT'
    ? [order.collectCost, order.partsCost]
    : [order.partsCost, order.collectCost];
  return toMoneyStr(preferred.gt(0) ? preferred : fallback);
}

const WORK_ORDER_STATUS_TEXT: Record<string, string> = {
  PRE_AUDIT_PENDING: '待客服审核',
  SUBMITTED: '待派单',
  DISPATCHED: '已派工待接单',
  IN_PROGRESS: '上门维修中',
  COMPLETED_WAIT_CONFIRM: '待交差验收',
  POSTED_TO_FINANCE: '已财务入账',
  CLOSED_ARCHIVED: '已回访归档',
  CANCELLED: '已取消',
};

const WORK_ORDER_RESPONSIBILITY_TEXT: Record<string, string> = {
  COMPANY: '公司承担',
  TENANT: '租客承担(转应收)',
  LANDLORD: '房东承担(扣款)',
  THIRD_PARTY: '第三方质保/物业',
};

const WORK_ORDER_CREDIT_TEXT: Record<string, string> = {
  UNPOSTED: '未入账',
  PENDING_POST: '待财务入账',
  POSTED: '已生成账单',
  WAIVED: '免记账',
};

const WORK_ORDER_BUSINESS_TEXT: Record<string, string> = {
  WHOLE: '整租',
  JOINT: '合租',
  CENTRALIZED: '集中',
};

const MAINLAND_MOBILE = /(?<!\d)(1\d{10})(?!\d)/g;

export interface WorkOrderListFilters {
  source?: string;
  kind?: string;
  orderStatus?: string;
  creditPostStatus?: string;
  storeId?: string;
  butlerMemberId?: string;
  keyword?: string;
  categoryCode?: string;
  doorNumber?: string;
  statMonth?: string;
}

function rejectMaskedWriteback(value: string | null | undefined, label: string): void {
  if (value == null || value === '') return;
  const phoneMasks = value.match(/\d{3}\*{4}\d{4}/g) ?? [];
  const phoneMaskHit = phoneMasks.some((piece) => isMaskedPlaceholder(piece));
  if (value.includes(REDACTED_MONEY) || isMaskedPlaceholder(value) || phoneMaskHit) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${label}不能写回掩码`);
  }
}

function normalizeWorkOrderMoney(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  rejectMaskedWriteback(value, label);
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${label}金额格式不正确`);
  }
  return toMoneyStr(trimmed);
}

/**
 * 待入账审批期间财务口径锁定：PATCH 编辑与完工流转必须共用同一套判断，
 * 否则可以从完工表单改费用，却仍绑定旧申请快照，导致批准/驳回全部回滚。
 *
 * 无金额查看权的角色不得用「提交值与真实费用是否相同」的冲突差异确认被遮蔽金额；
 * 只要待批请求携带金额字段，一律返回同一个冲突，结果与真实金额无关。
 */
function assertPendingFinanceFieldsUnchanged(
  existing: { creditPostStatus: string },
  pendingCreditPostApprovals: number,
  moneyVisible: boolean,
  moneyFieldsSubmitted: boolean,
  changed: boolean,
): void {
  const hasPendingCreditPost =
    existing.creditPostStatus === 'PENDING_POST' || pendingCreditPostApprovals > 0;
  if (!hasPendingCreditPost) return;
  if (!moneyVisible && moneyFieldsSubmitted) throwPendingFinanceLocked();
  if (changed) throwPendingFinanceLocked();
}

function throwPendingFinanceLocked(): never {
  throw new DomainHttpException(
    HttpStatus.CONFLICT,
    ERROR_CODES.STATE_TRANSITION_INVALID,
    '待入账审批期间不可修改责任方、费用或房间，请先完成或撤回申请',
  );
}

/**
 * 入账锁定必须同时认入账标志和关联账单，不能只看业务状态；
 * 兼容历史上已生成账单但业务状态尚未推进到 POSTED_TO_FINANCE 的工单。
 */
function workOrderFinanceLocked(order: {
  creditPostStatus: string;
  financeBillId: string | null;
  orderStatus: string;
}): boolean {
  return (
    order.creditPostStatus === 'POSTED' ||
    Boolean(order.financeBillId) ||
    order.orderStatus === 'POSTED_TO_FINANCE'
  );
}

const unpostedWorkOrderWhere: Prisma.RepairWorkOrderWhereInput = {
  orderStatus: { not: 'POSTED_TO_FINANCE' },
  creditPostStatus: { not: 'POSTED' },
  financeBillId: null,
};

function statMonthRange(statMonth: string): { gte: Date; lt: Date } {
  if (!/^\d{4}-\d{2}$/.test(statMonth)) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '统计月份格式必须为 YYYY-MM');
  }
  const year = Number(statMonth.slice(0, 4));
  const monthIndex = Number(statMonth.slice(5, 7));
  if (monthIndex < 1 || monthIndex > 12) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '统计月份格式必须为 YYYY-MM');
  }
  const start = new Date(`${statMonth}-01T00:00:00+08:00`);
  const nextMonth = monthIndex === 12 ? `${year + 1}-01` : `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
  return { gte: start, lt: new Date(`${nextMonth}-01T00:00:00+08:00`) };
}

function coreBizType(value: string): CoreBizType | null {
  if (value === 'WHOLE' || value === 'JOINT' || value === 'CENTRALIZED') return value;
  return null;
}

function redactPhonesInFreeText(text: string | null, phoneVisible: boolean): string | null {
  if (text == null) return null;
  if (phoneVisible) return text;
  return text.replace(MAINLAND_MOBILE, (phone) => maskPhone(phone));
}

function layoutTextOf(housing: {
  huxing: string | null;
  bedroomCount: number;
  livingRoomCount: number;
  kitchenCount: number;
  bathroomCount: number;
}): string {
  if (housing.huxing && housing.huxing.trim()) return housing.huxing.trim();
  return `${housing.bedroomCount}室${housing.livingRoomCount}厅${housing.kitchenCount}厨${housing.bathroomCount}卫`;
}

@Injectable()
export class OperationsService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private buildWorkOrderScopeWhere(tenant: TenantContext): Prisma.RepairWorkOrderWhereInput {
    return { AND: [workStoreWhere(tenant), this.buildWorkOrderScopeConditions(tenant)] };
  }

  private buildWorkOrderScopeConditions(tenant: TenantContext): Prisma.RepairWorkOrderWhereInput {
    if (isUnrestrictedScope(tenant)) return { deletedAt: null };
    const allowedStores = resolveAllowedStoreIds(tenant)!;
    const storeFilter: Prisma.StringFilter<'RepairWorkOrder'> =
      allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };
    if (tenant.dataRange === 'SELF' || tenant.dataRange === 'GROUP' || tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return {
        deletedAt: null,
        storeId: storeFilter,
        OR: [
          { butlerMemberId: tenant.memberId },
          { assigneeMemberId: tenant.memberId },
          { dispatcherMemberId: tenant.memberId },
          { room: buildPrimaryRoomOperationalScopeWhere(tenant) },
        ],
      };
    }
    return { deletedAt: null, storeId: storeFilter };
  }

  private async assertWorkOrderInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    orderId: string,
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = this.buildWorkOrderScopeWhere(tenant);
    const found = await tx.repairWorkOrder.findFirst({
      where: { AND: [scopeWhere, { id: orderId }] },
      select: { id: true },
    });
    if (!found) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Work order not found');
    }
  }

  // ============================================================================
  // Work Orders (Omni-channel Repair / Cleaning / Patrol)
  // ============================================================================
  private async buildWorkOrderListWhere(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    filters: WorkOrderListFilters,
  ): Promise<Prisma.RepairWorkOrderWhereInput> {
    const kw = filters.keyword?.trim();
    const door = filters.doorNumber?.trim();
    const category = filters.categoryCode?.trim();
    const month = filters.statMonth?.trim();
    // 地址筛选也必须将房间与工单配对到同一门店，否则搜索结果会透露转店后的地址。
    const searchStores = door || kw
      ? (resolveAllowedStoreIds(tenant) ?? tenant.workContextOptions?.stores.map((store) => store.id)
        ?? (await tx.storeFront.findMany({ select: { id: true } })).map((store) => store.id))
      : [];
    const roomMatches = (value: string, includeCode: boolean) => {
      const contains = { contains: value, mode: 'insensitive' as const };
      const addressFields: Prisma.RoomWhereInput[] = [
        { roomNumber: contains },
        { housing: { doorNumber: contains } },
      ];
      if (includeCode) addressFields.push({ houseCode: contains });
      return searchStores.map((storeId) => ({
        storeId,
        room: { storeId, deletedAt: null, housing: { storeId }, OR: addressFields },
      }));
    };
    return {
      AND: [
        this.buildWorkOrderScopeWhere(tenant),
        workStoreWhere(tenant, filters.storeId),
        ...(filters.source ? [{ source: filters.source as Prisma.EnumWorkOrderSourceFilter }] : []),
        ...(filters.kind ? [{ kind: filters.kind as Prisma.EnumWorkOrderKindFilter }] : []),
        ...(filters.orderStatus ? [{ orderStatus: filters.orderStatus as Prisma.EnumWorkOrderStatusFilter }] : []),
        ...(filters.creditPostStatus
          ? [{ creditPostStatus: filters.creditPostStatus as Prisma.EnumCreditPostStatusFilter }]
          : []),
        ...(filters.butlerMemberId ? [{ butlerMemberId: filters.butlerMemberId }] : []),
        ...(category ? [{ categoryCode: category }] : []),
        ...(month ? [{ createdAt: statMonthRange(month) }] : []),
        ...(door ? [{ OR: roomMatches(door, false) }] : []),
        ...(kw
          ? [
              {
                OR: [
                  { orderNo: { contains: kw, mode: 'insensitive' as const } },
                  { description: { contains: kw, mode: 'insensitive' as const } },
                  ...roomMatches(kw, true),
                ],
              },
            ]
          : []),
      ],
    };
  }

  private async loadWorkOrderRedactionActor(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
  ): Promise<FieldRedactionActor> {
    const [companyRule, position] = await Promise.all([
      tx.businessRuleConfig.findFirst({
        where: { companyId: tenant.companyId, ruleDomain: 'CRM_PROTECT', ruleKey: 'RBAC_CORE_FIELDS_CONFIG' },
        select: { rulePayload: true },
      }),
      tenant.positionId
        ? tx.positionRole.findFirst({
            where: { id: tenant.positionId, deletedAt: null },
            select: { corePermissions: true },
          })
        : Promise.resolve(null),
    ]);
    return {
      isSuperManager: tenant.isSuperManager,
      fieldFlags: evaluateFieldPermissions(tenant),
      companyCoreConfig: normalizeCoreField3BizMatrix(companyRule?.rulePayload, 'ALL_TRUE'),
      positionCorePerms: normalizeCoreField3BizMatrix(position?.corePermissions, 'COMPANY_DEFAULT'),
    };
  }

  /**
   * 审核门规则按工单房间生效：先取企业、小区、门店、房间四级配置，
   * 再按房间业务类型过滤，最后从宽到窄合并。保存时写入的 businessType
   * 必须在这里真正参与过滤，否则限定整租的规则会误用到合租/集中房源。
   */
  private async resolveAuditGatePayload(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    room: { id: string; storeId: string; businessType: string; communityId: string },
  ): Promise<Record<string, unknown>> {
    const rows = await tx.businessRuleConfig.findMany({
      where: {
        companyId: tenant.companyId,
        ruleDomain: 'AUDIT_GATE',
        ruleKey: 'contract_gates',
        OR: [
          { scopeType: 'COMPANY', scopeId: tenant.companyId },
          { scopeType: 'COMMUNITY', scopeId: room.communityId },
          { scopeType: 'STORE', scopeId: room.storeId },
          { scopeType: 'ROOM', scopeId: room.id },
        ],
      },
      select: { scopeType: true, scopeId: true, ruleKey: true, businessType: true, rulePayload: true },
    });
    const rules = resolveEffectiveRules(
      rows.map((row) => ({
        ...row,
        rulePayload: row.rulePayload && typeof row.rulePayload === 'object' && !Array.isArray(row.rulePayload)
          ? row.rulePayload : {},
      })),
      { ...room, companyId: tenant.companyId, roomId: room.id, ruleDomain: 'AUDIT_GATE' },
    );
    return rules[0]?.effectiveValue ?? {};
  }

  /**
   * 兜底收结因房源资料变化而永远无法回写的待批入账实例。
   * 正常门牌号修改会在房源更新事务里收结；这里覆盖其它改地址路径或旧数据，
   * 让员工可以按当前资料重新申请，而不是被旧实例永久卡住。
   */
  private async cancelStaleCreditPostApprovals(
    tx: Prisma.TransactionClient,
    order: Awaited<ReturnType<typeof lockWorkOrderForFinance>>,
  ): Promise<boolean> {
    const pending = await tx.approvalInstance.findMany({
      where: {
        bizScene: 'REPAIR_CREDIT_POST',
        bizEntityType: 'RepairWorkOrder',
        bizEntityId: order.id,
        auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
      },
      select: { id: true, storeId: true, payloadSnapshot: true },
    });
    if (pending.length === 0) {
      if (order.creditPostStatus !== 'PENDING_POST') return false;
      // 若工单仍标记为 PENDING_POST，但已无待批实例且绑定实例缺失或已取消/驳回，
      // 说明此前状态遗留不一致；在锁内清回 WAIVED 并保留原版本，避免重提永久被 409 卡死。
      if (order.creditPostApprovalId) {
        const bound = await tx.approvalInstance.findUnique({
          where: { id: order.creditPostApprovalId },
          select: { auditStatus: true },
        });
        if (bound && !['CANCELLED', 'REJECTED'].includes(bound.auditStatus)) {
          return false;
        }
      }
      const cleared = await tx.repairWorkOrder.updateMany({
        where: { id: order.id, creditPostStatus: 'PENDING_POST' },
        data: { creditPostStatus: 'WAIVED', creditPostApprovalId: null },
      });
      return cleared.count === 1;
    }
    const currentAddress = `${order.room.housing.community.communityName} ${order.room.housing.doorNumber} ${order.room.roomNumber}`;
    const currentBillAmount = workOrderBillAmount(order);
    const currentDirection = workOrderBillDirection(order.responsibility);
    const staleIds = pending
      .filter((approval) => {
        // 当前绑定存在时，历史实例即使快照一致也无法回写，不能拦截重新申请。
        if (order.creditPostApprovalId !== null && order.creditPostApprovalId !== approval.id) {
          return true;
        }
        const snap =
          approval.payloadSnapshot && typeof approval.payloadSnapshot === 'object' && !Array.isArray(approval.payloadSnapshot)
            ? (approval.payloadSnapshot as Record<string, unknown>)
            : {};
        return (
          approval.storeId !== order.storeId ||
          (snap.address !== undefined && String(snap.address) !== currentAddress) ||
          (snap.storeId !== undefined && String(snap.storeId) !== order.storeId) ||
          (snap.roomId !== undefined && String(snap.roomId) !== order.roomId) ||
          (snap.direction !== undefined && String(snap.direction) !== currentDirection) ||
          (snap.responsibility !== undefined && String(snap.responsibility) !== order.responsibility) ||
          (snap.billAmount !== undefined && toMoneyStr(String(snap.billAmount)) !== currentBillAmount) ||
          (snap.collectCost !== undefined && toMoneyStr(String(snap.collectCost)) !== toMoneyStr(order.collectCost)) ||
          (snap.partsCost !== undefined && toMoneyStr(String(snap.partsCost)) !== toMoneyStr(order.partsCost))
        );
      })
      .map((approval) => approval.id);
    if (staleIds.length === 0) return false;
    await tx.approvalInstance.updateMany({
      where: { id: { in: staleIds }, auditStatus: { in: ['PENDING', 'IN_REVIEW'] } },
      data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
    });
    if (staleIds.length < pending.length) {
      return false;
    }
    let canClearBound =
      order.creditPostApprovalId === null || staleIds.includes(order.creditPostApprovalId);
    if (!canClearBound && order.creditPostApprovalId) {
      const bound = await tx.approvalInstance.findUnique({
        where: { id: order.creditPostApprovalId },
        select: { auditStatus: true },
      });
      canClearBound = !bound || ['CANCELLED', 'REJECTED'].includes(bound.auditStatus);
    }
    if (!canClearBound) {
      return false;
    }
    // 同一事务内收结当前待批记录，不推进版本，保证调用方可以用申请时拿到的版本重新申请。
    const cleared = await tx.repairWorkOrder.updateMany({
      where: {
        id: order.id,
        creditPostStatus: 'PENDING_POST',
      },
      data: { creditPostStatus: 'WAIVED', creditPostApprovalId: null },
    });
    return cleared.count === 1;
  }

  async getWorkOrderSummary(tenant: TenantContext, filters: WorkOrderListFilters = {}) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const orders = await tx.repairWorkOrder.findMany({
        where: await this.buildWorkOrderListWhere(tx, tenant, filters),
        select: {
          id: true,
          description: true,
          source: true,
          kind: true,
          orderStatus: true,
          storeId: true,
          preAuditStatus: true,
          creditPostStatus: true,
          collectCost: true,
          partsCost: true,
        },
      });
      // 待批统计只认实际还能被决定、且决定能回写工单的实例；取消/归档后残留的
      // PENDING_POST 或前审 PENDING 不再计入，避免底栏数量与待办队列不一致。
      const pendingApprovals = orders.length
        ? await tx.approvalInstance.findMany({
            where: {
              bizEntityType: 'RepairWorkOrder',
              bizEntityId: { in: orders.map((order) => order.id) },
              bizScene: { in: ['REPAIR_CREDIT_POST', 'REPAIR_PRE_AUDIT'] },
              auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
            },
            select: { bizEntityId: true, bizScene: true, storeId: true, payloadSnapshot: true },
          })
        : [];
      const ordersById = new Map(orders.map((order) => [order.id, order]));
      // 房源转店后旧店审批实例仍在原店，不能计入新店待批，也不能被新店列表当作可决定实例。
      const actionablePendingApprovals = pendingApprovals.filter((approval) => {
        const order = ordersById.get(approval.bizEntityId);
        return order && order.storeId === approval.storeId &&
          (approval.bizScene !== 'REPAIR_PRE_AUDIT' || preAuditMatchesOrder(approval.payloadSnapshot, order));
      });
      const pendingCreditOrderIds = new Set(
        actionablePendingApprovals.filter((approval) => approval.bizScene === 'REPAIR_CREDIT_POST').map((approval) => approval.bizEntityId),
      );
      const pendingPreAuditOrderIds = new Set(
        actionablePendingApprovals.filter((approval) => approval.bizScene === 'REPAIR_PRE_AUDIT').map((approval) => approval.bizEntityId),
      );
      const moneyVisible = workOrderMoneyVisible(tenant);
      const collectTotal = redactAggregate(orders.map((o) => ({ amount: o.collectCost, visible: moneyVisible })));
      const partsTotal = redactAggregate(orders.map((o) => ({ amount: o.partsCost, visible: moneyVisible })));
      const bySource = { PC: 0, APP: 0, WECHAT_TENANT: 0, SYSTEM_AUTO: 0 };
      const byKind = { REPAIR: 0, CLEANING: 0, PATROL: 0 };
      const byStatus: Record<string, number> = {};

      for (const o of orders) {
        bySource[o.source] = (bySource[o.source] ?? 0) + 1;
        byKind[o.kind] = (byKind[o.kind] ?? 0) + 1;
        byStatus[o.orderStatus] = (byStatus[o.orderStatus] ?? 0) + 1;
      }

      const unpostedCount = orders.filter((o) => o.creditPostStatus === 'UNPOSTED').length;
      const pendingPostCount = orders.filter(
        (o) => o.creditPostStatus === 'PENDING_POST' && pendingCreditOrderIds.has(o.id),
      ).length;
      const postedCount = orders.filter((o) => o.creditPostStatus === 'POSTED').length;
      const staffReportCount = WORK_ORDER_STAFF_REPORT_SOURCES.reduce((sum, source) => sum + bySource[source], 0);

      return {
        total: orders.length,
        bySource,
        byKind,
        byStatus,
        collectTotal,
        partsTotal,
        collectCost: collectTotal,
        partsCost: partsTotal,
        wechatCount: bySource.WECHAT_TENANT,
        staffReportCount,
        pccount: bySource.PC,
        appcount: bySource.APP,
        systemAutoCount: bySource.SYSTEM_AUTO,
        unpostedCount,
        auditStats: {
          preAuditPending: orders.filter(
            (o) => o.preAuditStatus === 'PENDING' && pendingPreAuditOrderIds.has(o.id),
          ).length,
          preAuditApproved: orders.filter((o) => o.preAuditStatus === 'APPROVED').length,
          unposted: unpostedCount,
          pendingPost: pendingPostCount,
          posted: postedCount,
        },
      };
    });
  }

  /**
   * 工单表单人员选项：权限跟工单管理走，不复用要求 system:org:manage 的 /org/members。
   * 必须同时受租户与门店/数据范围约束；只返回在职与试用人员。
   */
  async listWorkOrderFormMembers(tenant: TenantContext, storeId?: string) {
    if (storeId) {
      assertStoreIdInTenantScope(tenant, storeId, '门店不存在或超出数据权限范围');
    }
    const allowedStores = storeId ? [storeId] : resolveAllowedStoreIds(tenant);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const members = await tx.companyMember.findMany({
        where: {
          companyId: tenant.companyId,
          employmentStatus: { in: ['ACTIVE', 'PROBATION'] },
          isDisabled: false,
          ...(allowedStores === null ? {} : { storeId: { in: allowedStores } }),
        },
        select: {
          id: true,
          displayName: true,
          storeId: true,
          store: { select: { storeName: true } },
        },
        orderBy: [{ storeId: 'asc' }, { displayName: 'asc' }],
      });
      return members.map((member) => ({
        id: member.id,
        displayName: member.displayName,
        storeId: member.storeId,
        storeName: member.store.storeName,
      }));
    });
  }

  async listWorkOrders(
    tenant: TenantContext,
    filters: WorkOrderListFilters,
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where = await this.buildWorkOrderListWhere(tx, tenant, filters);
      const [items, total, actor] = await Promise.all([
        tx.repairWorkOrder.findMany({
          where,
          include: {
            store: { select: { storeName: true } },
            room: {
              select: {
                storeId: true,
                deletedAt: true,
                roomNumber: true,
                houseCode: true,
                businessType: true,
                activeContractId: true,
                butlerMemberId: true,
                roomButlerMemberId: true,
                salesmanMemberId: true,
                creatorMemberId: true,
                housing: {
                  select: {
                    storeId: true,
                    doorNumber: true,
                    huxing: true,
                    bedroomCount: true,
                    livingRoomCount: true,
                    kitchenCount: true,
                    bathroomCount: true,
                    butlerMemberId: true,
                    salesmanMemberId: true,
                    community: { select: { communityName: true } },
                  },
                },
              },
            },
            dispatcher: { select: { displayName: true } },
            assignee: { select: { displayName: true } },
            confirmer: { select: { displayName: true } },
            butler: { select: { displayName: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.repairWorkOrder.count({ where }),
        this.loadWorkOrderRedactionActor(tx, tenant),
      ]);

      const sameStoreRoom = (order: (typeof items)[number]) =>
        !order.room.deletedAt && order.room.storeId === order.storeId && order.room.housing.storeId === order.storeId;
      const current = items.filter(sameStoreRoom);
      const roomIds = current.map((o) => o.roomId);
      const pendingPreAuditApprovals =
        items.length === 0
          ? []
          : await tx.approvalInstance.findMany({
              where: {
                companyId: tenant.companyId,
                bizEntityType: 'RepairWorkOrder',
                bizScene: 'REPAIR_PRE_AUDIT',
                bizEntityId: { in: items.map((o) => o.id) },
                auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
              },
              orderBy: { submittedAt: 'desc' },
              select: { id: true, bizEntityId: true, version: true, storeId: true, payloadSnapshot: true },
            });
      const ordersById = new Map(items.map((order) => [order.id, order]));
      const pendingApprovalByOrder = new Map<string, { id: string; version: number }>();
      for (const approval of pendingPreAuditApprovals) {
        // 转店后旧店实例仍挂在原店；新店列表不能返回旧实例 ID/版本，否则会引导审批人回滚。
        const order = ordersById.get(approval.bizEntityId);
        if (!order || approval.storeId !== order.storeId || !preAuditMatchesOrder(approval.payloadSnapshot, order)) continue;
        if (!pendingApprovalByOrder.has(approval.bizEntityId)) {
          pendingApprovalByOrder.set(approval.bizEntityId, {
            id: approval.id,
            version: approval.version,
          });
        }
      }
      const activeIds = current
        .map((o) => o.room.activeContractId)
        .filter((id): id is string => Boolean(id));
      const contracts =
        roomIds.length === 0
          ? []
          : await tx.contractTreaty.findMany({
              where: {
                deletedAt: null,
                rentType: 'TENANT_RECEIVABLE',
                storeId: { in: current.map((o) => o.storeId) },
                OR: [
                  { roomId: { in: roomIds } },
                  ...(activeIds.length > 0 ? [{ id: { in: activeIds } }] : []),
                ],
              },
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                roomId: true,
                storeId: true,
                counterpartyNameSnapshot: true,
                counterpartyPhoneEncrypted: true,
              },
            });
      const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
      const latestContractByRoom = new Map<string, (typeof contracts)[number]>();
      for (const contract of contracts) {
        if (contract.roomId && !latestContractByRoom.has(`${contract.storeId}/${contract.roomId}`)) {
          latestContractByRoom.set(`${contract.storeId}/${contract.roomId}`, contract);
        }
      }

      const moneyVisible = workOrderMoneyVisible(tenant);
      return {
        items: items.map((o) => {
          const room = sameStoreRoom(o) ? o.room : null;
          const biz = room && coreBizType(room.businessType);
          const selfMatch = {
            isButler:
              o.butlerMemberId === tenant.memberId ||
              o.room.butlerMemberId === tenant.memberId ||
              o.room.roomButlerMemberId === tenant.memberId ||
              o.room.housing.butlerMemberId === tenant.memberId,
            isSalesman:
              o.room.salesmanMemberId === tenant.memberId || o.room.housing.salesmanMemberId === tenant.memberId,
            isCreator: o.room.creatorMemberId === tenant.memberId,
          };
          const activeContract = room?.activeContractId ? contractById.get(room.activeContractId) : null;
          const contact = room && (activeContract?.storeId === o.storeId
            ? activeContract : latestContractByRoom.get(`${o.storeId}/${o.roomId}`));
          const phoneVisible =
            biz != null &&
            resolveFieldVisible(actor, { party: 'TENANT', businessType: biz, field: 'phone', selfMatch });
          const nameVisible =
            biz != null &&
            resolveFieldVisible(actor, { party: 'TENANT', businessType: biz, field: 'name', selfMatch });
          const phonePlain = contact?.counterpartyPhoneEncrypted
            ? decryptPii(contact.counterpartyPhoneEncrypted)
            : null;
          const customerFeedback = redactPhonesInFreeText(o.tenantCommentText, phoneVisible);
          const visitResultLabel =
            customerFeedback && customerFeedback.trim()
              ? customerFeedback
              : o.tenantCommentRating == null && o.visitRatingAt == null
                ? '未回访'
                : WORK_ORDER_FIELD_PENDING;
          return {
            id: o.id,
            orderNo: o.orderNo,
            storeId: o.storeId,
            storeName: o.store.storeName,
            roomId: o.roomId,
            houseCode: room?.houseCode ?? null,
            doorNumber: room?.housing.doorNumber ?? null,
            roomLabel: room ? `${room.housing.community.communityName} ${room.housing.doorNumber} · ${room.roomNumber}` : null,
            layoutText: room ? layoutTextOf(room.housing) : null,
            kind: o.kind,
            source: o.source,
            categoryCode: o.categoryCode,
            description: o.description,
            businessType: room?.businessType ?? null,
            businessTypeLabel: room ? WORK_ORDER_BUSINESS_TEXT[room.businessType] ?? room.businessType : null,
            repairItemLabel: o.repairItemLabel ?? WORK_ORDER_FIELD_PENDING,
            registrarLabel: WORK_ORDER_FIELD_PENDING,
            completedAtLabel: WORK_ORDER_FIELD_PENDING,
            expectedVisitAt: o.expectedVisitAt?.toISOString() ?? null,
            timeSlot: o.timeSlot ?? null,
            directEnterRepair: o.directEnterRepair,
            allowDirectEnterLabel: o.directEnterRepair ? '是' : '否',
            preAuditStatus: o.preAuditStatus,
            preAuditApprovalId: pendingApprovalByOrder.get(o.id)?.id ?? null,
            preAuditApprovalVersion: pendingApprovalByOrder.get(o.id)?.version ?? null,
            preAuditReissueRequired:
              o.orderStatus === 'PRE_AUDIT_PENDING' &&
              o.preAuditStatus === 'PENDING' &&
              !pendingApprovalByOrder.has(o.id),
            orderStatus: o.orderStatus,
            progressLabel: WORK_ORDER_STATUS_TEXT[o.orderStatus] ?? o.orderStatus,
            dispatcherName: o.dispatcher?.displayName ?? null,
            dispatchedAt: o.dispatchedAt?.toISOString() ?? null,
            assigneeName: o.assignee?.displayName ?? null,
            assigneeMemberId: o.assigneeMemberId,
            // 巡房转维修会先写入 dispatcherMemberId 表示转单人，但工单仍是 SUBMITTED。
            // 只有真正发生派单/领取流转或写入派单时间，才显示已领取。
            taskClaimLabel:
              o.dispatchedAt ||
              !['PRE_AUDIT_PENDING', 'SUBMITTED', 'CANCELLED'].includes(o.orderStatus)
                ? '已领取'
                : '未领取',
            confirmerName: o.confirmer?.displayName ?? null,
            butlerMemberId: o.butlerMemberId,
            butlerName: o.butler?.displayName ?? null,
            responsibility: o.responsibility,
            responsibilityLabel: WORK_ORDER_RESPONSIBILITY_TEXT[o.responsibility] ?? o.responsibility,
            collectCost: redactMoney(o.collectCost, moneyVisible),
            partsCost: redactMoney(o.partsCost, moneyVisible),
            intersectionDone: o.intersectionDone,
            handbackLabel: o.intersectionDone ? '已交差' : '未交差',
            creditPostStatus: o.creditPostStatus,
            creditPostLabel: WORK_ORDER_CREDIT_TEXT[o.creditPostStatus] ?? o.creditPostStatus,
            financeBillId: o.financeBillId,
            aiReturnVisitFlag: o.aiReturnVisitFlag,
            tenantCommentRating: o.tenantCommentRating,
            tenantCommentText: customerFeedback,
            customerFeedback,
            customerName: redactText(contact?.counterpartyNameSnapshot ?? null, nameVisible, 'name'),
            customerPhone: redactText(phonePlain, phoneVisible, 'phone'),
            visitResultLabel,
            visitRatingAt: o.visitRatingAt?.toISOString() ?? null,
            version: o.version,
            createdAt: o.createdAt.toISOString(),
          };
        }),
        total,
      };
    });
  }

  async createWorkOrder(
    tenant: TenantContext,
    input: {
      storeId: string;
      roomId: string;
      kind: 'REPAIR' | 'CLEANING' | 'PATROL';
      source: 'PC' | 'APP' | 'WECHAT_TENANT' | 'SYSTEM_AUTO';
      categoryCode?: string | null;
      repairItemLabel?: string | null;
      timeSlot?: string | null;
      description: string;
      expectedVisitAt?: string | null;
      directEnterRepair: boolean;
      responsibility: 'COMPANY' | 'TENANT' | 'LANDLORD' | 'THIRD_PARTY';
      collectCost: string;
      partsCost: string;
      assigneeMemberId?: string | null;
      butlerMemberId?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 先锁房间行：房源转店会更新同一行；锁后再读门店并写入工单，
      // 保证最终落库门店与写入当时的房间门店一致，不会把新店房间挂到旧店。
      await lockRoomForUpdate(tx, input.roomId);
      const room = await tx.room.findFirst({
        where: { id: input.roomId, deletedAt: null },
        include: { housing: { select: { butlerMemberId: true, communityId: true } } },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
      }
      await assertRoomOperationalInScope(tx, tenant, room.id, 'Room not found');

      // 门店以房间为准：请求 storeId 只用于一致性校验，不能借它把工单挂到别的门店。
      const resolvedStoreId = room.storeId;
      if (input.storeId && input.storeId !== resolvedStoreId) {
        throw new DomainHttpException(
          HttpStatus.NOT_FOUND,
          ERROR_CODES.NOT_FOUND,
          '工单门店与房间所属门店不一致',
        );
      }
      const store = await tx.storeFront.findFirst({
        where: { id: resolvedStoreId, deletedAt: null },
        select: { id: true },
      });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Store not found');
      }
      assertStoreIdInTenantScope(tenant, store.id, 'Store not found');

      // 最终写入的管家可能来自请求，也可能从房间/房源继承；必须对最终值执行同一组校验。
      const resolvedButlerId =
        input.butlerMemberId ?? room.roomButlerMemberId ?? room.butlerMemberId ?? room.housing.butlerMemberId ?? null;

      for (const member of [
        { id: resolvedButlerId, label: '工单管家' },
        { id: input.assigneeMemberId, label: '维修/保洁人员' },
      ]) {
        // 与工单表单人员名单使用同一组条件：本门店、在职/试用、未停用。
        await assertWorkOrderMemberEligible(tx, tenant.companyId, store.id, member.id, member.label);
      }

      const gatePayload = await this.resolveAuditGatePayload(tx, tenant, {
        id: room.id,
        storeId: store.id,
        businessType: room.businessType,
        communityId: room.housing.communityId,
      });
      const prefix = input.kind === 'CLEANING' ? 'GD-BJ' : input.kind === 'PATROL' ? 'GD-XF' : 'GD-WX';
      const orderNo = `${prefix}-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      // 通用创建入口只代表员工登记：来源由服务端按入口决定，不能由客户端声明 SYSTEM_AUTO
      // 等免审来源来绕过前审。系统自动单、巡房转单由服务端可信路径直接写库，不经过本入口。
      const submittedSource = input.source === 'SYSTEM_AUTO' ? 'PC' : input.source;
      const staffRepairOrCleaning = input.kind === 'REPAIR' || input.kind === 'CLEANING';
      // 微信报修继续强制前审；开启「维修、保洁登记后需审核」后，员工登记不分来源都要前审。
      const needPreAudit =
        submittedSource === 'WECHAT_TENANT' || (staffRepairOrCleaning && Boolean(gatePayload.repairPreAudit));

      const created = await tx.repairWorkOrder.create({
        data: {
          companyId: tenant.companyId,
          orderNo,
          storeId: store.id,
          roomId: room.id,
          kind: input.kind,
          source: submittedSource,
          categoryCode: input.categoryCode ?? null,
          repairItemLabel: input.repairItemLabel ?? null,
          timeSlot: input.timeSlot ?? null,
          description: input.description,
          expectedVisitAt: input.expectedVisitAt ? new Date(input.expectedVisitAt) : null,
          directEnterRepair: input.directEnterRepair,
          assigneeMemberId: input.assigneeMemberId ?? null,
          preAuditStatus: needPreAudit ? 'PENDING' : 'NOT_REQUIRED',
          orderStatus: needPreAudit ? 'PRE_AUDIT_PENDING' : 'SUBMITTED',
          responsibility: input.responsibility,
          collectCost: input.collectCost,
          partsCost: input.partsCost,
          butlerMemberId: resolvedButlerId,
        },
      });

      if (needPreAudit) {
        await tx.approvalInstance.create({
          data: {
            companyId: tenant.companyId,
            approvalNo: `SP-WXQ-${Date.now().toString().slice(-5)}-${randomUUID().slice(0, 3).toUpperCase()}`,
            bizScene: 'REPAIR_PRE_AUDIT',
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: created.id,
            requiredAuthCode: 'approval:business:decide',
            storeId: created.storeId,
            applicantMemberId: tenant.memberId,
            auditStatus: 'PENDING',
            payloadSnapshot: {
              orderNo: created.orderNo,
              kind: created.kind,
              description: created.description,
            },
          },
        });
      }

      await appendOutboxEvent(tx, tenant.companyId, 'RepairWorkOrder', created.id, 'workorder.created', {
        orderNo: created.orderNo,
        source: created.source,
        butlerMemberId: created.butlerMemberId,
      });

      return {
        id: created.id,
        orderNo: created.orderNo,
        orderStatus: created.orderStatus,
        butlerMemberId: created.butlerMemberId,
        version: created.version,
      };
    });
  }

  async updateWorkOrder(
    tenant: TenantContext,
    orderId: string,
    input: {
      roomId?: string;
      kind?: 'REPAIR' | 'CLEANING' | 'PATROL';
      categoryCode?: string | null;
      description?: string;
      expectedVisitAt?: string | null;
      directEnterRepair?: boolean;
      responsibility?: 'COMPANY' | 'TENANT' | 'LANDLORD' | 'THIRD_PARTY';
      collectCost?: string;
      partsCost?: string;
      butlerMemberId?: string | null;
      visitRatingAt?: string | null;
      dispatchedAt?: string | null;
      tenantCommentText?: string | null;
      tenantCommentRating?: number | null;
      version: number;
    },
  ) {
    const nextCollectCost = normalizeWorkOrderMoney(input.collectCost, '收租客费');
    const nextPartsCost = normalizeWorkOrderMoney(input.partsCost, '配件费');
    rejectMaskedWriteback(input.tenantCommentText, '客户反馈');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.repairWorkOrder.findFirst({ where: { id: orderId, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Work order not found');
      }
      await this.assertWorkOrderInScope(tx, tenant, existing.id);
      if (existing.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Work order version mismatch');
      }
      if (workOrderFinanceLocked(existing)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '已入账或已生成关联账单的工单不可修改内容与费用',
        );
      }
      if (existing.orderStatus === 'CLOSED_ARCHIVED' || existing.orderStatus === 'CANCELLED') {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '已归档或已取消工单不可修改');
      }

      // 巡房工单在员工登记入口是免前审的 PATROL；允许编辑类型会绕过前审，
      // 把 SUBMITTED / NOT_REQUIRED 变成可直接派单、可入账的维修或保洁单。
      if (input.kind !== undefined && input.kind !== existing.kind) {
        if (existing.kind === 'PATROL' && input.kind !== 'PATROL') {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '巡房工单不能直接改为维修或保洁工单，请取消后重新登记',
          );
        }
      }

      const pendingCreditPostApprovals = await tx.approvalInstance.count({
        where: {
          bizScene: 'REPAIR_CREDIT_POST',
          bizEntityType: 'RepairWorkOrder',
          bizEntityId: existing.id,
          auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
        },
      });
      // 待入账审批期间锁定财务口径和房间：批准时会按申请快照出账，
      // 若此刻改责任方、费用或房间，账单会混用两套口径，必须重新申请。
      const financeFieldsChanged =
        (input.responsibility !== undefined && input.responsibility !== existing.responsibility) ||
        (nextCollectCost !== undefined && nextCollectCost !== toMoneyStr(existing.collectCost)) ||
        (nextPartsCost !== undefined && nextPartsCost !== toMoneyStr(existing.partsCost)) ||
        (input.roomId !== undefined && input.roomId !== existing.roomId);
      const moneyFieldsSubmitted = input.collectCost !== undefined || input.partsCost !== undefined;
      assertPendingFinanceFieldsUnchanged(
        existing,
        pendingCreditPostApprovals,
        workOrderMoneyVisible(tenant),
        moneyFieldsSubmitted,
        financeFieldsChanged,
      );

      let nextStoreId: string | undefined;
      if (input.roomId && input.roomId !== existing.roomId) {
        // 换房按「房源 -> 房间 -> 工单」全局锁层次加锁，与改门牌、转店和入账串行，
        // 避免房源 A 改门牌读取候选工单与换房/房源 B 申请入账产生交叉锁或误取消。
        const roomMeta = await tx.room.findMany({
          where: { id: { in: [existing.roomId, input.roomId] } },
          select: { id: true, housingId: true, deletedAt: true },
        });
        const sourceMeta = roomMeta.find((item) => item.id === existing.roomId);
        const targetMeta = roomMeta.find((item) => item.id === input.roomId && item.deletedAt === null);
        if (!targetMeta) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target room not found');
        }
        await lockHousingsForShare(tx, [sourceMeta?.housingId, targetMeta.housingId]);
        await lockRoomsForUpdate(tx, [existing.roomId, input.roomId]);
        await lockWorkOrdersForUpdate(tx, [existing.id]);

        const locked = await tx.repairWorkOrder.findFirst({
          where: { id: orderId, deletedAt: null },
        });
        if (!locked) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Work order not found');
        }
        if (
          locked.version !== existing.version ||
          locked.roomId !== existing.roomId ||
          locked.storeId !== existing.storeId ||
          locked.orderStatus !== existing.orderStatus ||
          locked.creditPostStatus !== existing.creditPostStatus
        ) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.VERSION_CONFLICT,
            '工单状态已变化，修改未保存',
          );
        }

        const room = await tx.room.findFirst({ where: { id: input.roomId, deletedAt: null } });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target room not found');
        }
        await assertRoomOperationalInScope(tx, tenant, room.id, 'Target room not found');
        nextStoreId = room.storeId;
      }

      // 审批按实例门店授权、按工单 ID 回写；待审期间换店会让旧店审批人决定新店工单。
      const pendingApprovalCount = await tx.approvalInstance.count({
        where: {
          bizEntityType: 'RepairWorkOrder',
          bizEntityId: existing.id,
          auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
        },
      });
      const storeChanged = nextStoreId !== undefined && nextStoreId !== existing.storeId;
      const hasPendingCreditPost =
        existing.creditPostStatus === 'PENDING_POST' || pendingCreditPostApprovals > 0;
      if (storeChanged) {
        if (
          pendingApprovalCount > 0 ||
          existing.orderStatus === 'PRE_AUDIT_PENDING' ||
          existing.preAuditStatus === 'PENDING' ||
          hasPendingCreditPost
        ) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '待审批工单不能更换门店，请先完成或撤回审批',
          );
        }
      }

      // 人员校验必须在解析出最终人员之后、按最终门店执行，覆盖继承的管家/执行人。
      const finalStoreId = nextStoreId ?? existing.storeId;
      const finalButlerMemberId =
        input.butlerMemberId !== undefined ? input.butlerMemberId : existing.butlerMemberId;
      if (storeChanged) {
        await assertWorkOrderMemberEligible(
          tx,
          tenant.companyId,
          finalStoreId,
          finalButlerMemberId,
          '工单管家',
        );
        await assertWorkOrderMemberEligible(
          tx,
          tenant.companyId,
          finalStoreId,
          existing.assigneeMemberId,
          '指派维修人员',
        );
      } else if (input.butlerMemberId !== undefined) {
        await assertWorkOrderMemberEligible(
          tx,
          tenant.companyId,
          finalStoreId,
          input.butlerMemberId,
          '工单管家',
        );
      }

      // 版本、门店、入账状态和原状态一并进入条件写入；若入账申请在检查与写入之间提交，
      // 这里的 version 条件未命中，整笔编辑回滚，不会把待批工单换店。
      const writeData: Prisma.RepairWorkOrderUncheckedUpdateManyInput = {
        ...(input.roomId !== undefined ? { roomId: input.roomId, storeId: nextStoreId } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.categoryCode !== undefined ? { categoryCode: input.categoryCode } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.expectedVisitAt !== undefined
          ? { expectedVisitAt: input.expectedVisitAt ? new Date(input.expectedVisitAt) : null }
          : {}),
        ...(input.directEnterRepair !== undefined ? { directEnterRepair: input.directEnterRepair } : {}),
        ...(input.responsibility !== undefined ? { responsibility: input.responsibility } : {}),
        ...(nextCollectCost !== undefined ? { collectCost: nextCollectCost } : {}),
        ...(nextPartsCost !== undefined ? { partsCost: nextPartsCost } : {}),
        ...(input.butlerMemberId !== undefined ? { butlerMemberId: input.butlerMemberId } : {}),
        ...(input.visitRatingAt !== undefined
          ? { visitRatingAt: input.visitRatingAt ? new Date(input.visitRatingAt) : null }
          : {}),
        ...(input.dispatchedAt !== undefined
          ? { dispatchedAt: input.dispatchedAt ? new Date(input.dispatchedAt) : null }
          : {}),
        ...(input.tenantCommentText !== undefined ? { tenantCommentText: input.tenantCommentText } : {}),
        ...(input.tenantCommentRating !== undefined ? { tenantCommentRating: input.tenantCommentRating } : {}),
        version: { increment: 1 },
      };
      const updatedCount = await tx.repairWorkOrder.updateMany({
        where: {
          id: orderId,
          version: existing.version,
          storeId: existing.storeId,
          orderStatus: existing.orderStatus,
          creditPostStatus: existing.creditPostStatus,
        },
        data: writeData,
      });
      if (updatedCount.count === 0) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.VERSION_CONFLICT,
          '工单状态已变化，修改未保存',
        );
      }
      const updated = await tx.repairWorkOrder.findUniqueOrThrow({ where: { id: orderId } });

      // 前审快照保存的是登记时的类型与描述；编辑改变这两项后，旧审批决定不再代表当前内容。
      // 收结旧待批实例，工单仍留在待前审，由本店重新发起前审。
      const preAuditContentChanged =
        (input.kind !== undefined && input.kind !== existing.kind) ||
        (input.description !== undefined && input.description !== existing.description);
      if (preAuditContentChanged) {
        await tx.approvalInstance.updateMany({
          where: {
            bizScene: 'REPAIR_PRE_AUDIT',
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: orderId,
            auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
          },
          data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
        });
      }

      if (!updated) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Work order version mismatch');
      }

      const moneyVisible = workOrderMoneyVisible(tenant);
      return {
        id: updated.id,
        orderNo: updated.orderNo,
        kind: updated.kind,
        responsibility: updated.responsibility,
        collectCost: redactMoney(updated.collectCost, moneyVisible),
        partsCost: redactMoney(updated.partsCost, moneyVisible),
        butlerMemberId: updated.butlerMemberId,
        visitRatingAt: updated.visitRatingAt?.toISOString() ?? null,
        dispatchedAt: updated.dispatchedAt?.toISOString() ?? null,
        version: updated.version,
      };
    });
  }

  async deleteWorkOrder(tenant: TenantContext, orderId: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.repairWorkOrder.findFirst({ where: { id: orderId, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Work order not found');
      }
      await this.assertWorkOrderInScope(tx, tenant, existing.id);
      if (workOrderFinanceLocked(existing)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '已财务入账的工单不可删除，请先在财务端红冲或核销对应账单',
        );
      }

      // 门店范围必须进入最终删除条件：预检与实际写入之间工单可能随房源迁店，
      // 只在预读时校验会让原门店继续删掉已迁走的工单。
      const scopeWhere = this.buildWorkOrderScopeWhere(tenant);
      // 入账状态、账单与版本都进入最终删除条件：若申请入账在读取与写入之间提交，
      // 这里不会命中，整笔删除回滚，避免留下有效账单和已软删的 CANCELLED 工单。
      const removed = await tx.repairWorkOrder.updateMany({
        where: {
          AND: [
            scopeWhere,
            {
              id: orderId,
              version: existing.version,
              deletedAt: null,
              ...unpostedWorkOrderWhere,
            },
          ],
        },
        data: {
          deletedAt: new Date(),
          orderStatus: 'CANCELLED',
          creditPostApprovalId: null,
          version: { increment: 1 },
        },
      });
      if (removed.count === 0) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '工单状态或入账状态已变化，删除未执行',
        );
      }

      // 不按删除前的旧值判断是否收结：并发申请可能已把 UNPOSTED 改成 PENDING_POST，
      // 这里按实际命中后的当前值统一清为 WAIVED，并收结残留实例。
      await tx.repairWorkOrder.updateMany({
        where: { id: orderId, creditPostStatus: 'PENDING_POST' },
        data: { creditPostStatus: 'WAIVED', creditPostApprovalId: null },
      });
      await tx.repairWorkOrder.updateMany({
        where: { id: orderId, preAuditStatus: 'PENDING' },
        data: { preAuditStatus: 'REJECTED' },
      });

      await tx.approvalInstance.updateMany({
        where: { bizEntityType: 'RepairWorkOrder', bizEntityId: orderId, auditStatus: { in: ['PENDING', 'IN_REVIEW'] } },
        data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'RepairWorkOrder',
        entityId: orderId,
        actionCode: 'WORK_ORDER_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
      });
    });
  }

  async batchDeleteWorkOrders(tenant: TenantContext, orderIds: string[]) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildWorkOrderScopeWhere(tenant);
      const orders = await tx.repairWorkOrder.findMany({
        where: { AND: [scopeWhere, { id: { in: orderIds } }] },
        select: { id: true, version: true },
      });
      if (!isUnrestrictedScope(tenant)) {
        const rawCount = await tx.repairWorkOrder.count({
          where: { id: { in: orderIds }, deletedAt: null },
        });
        if (orders.length < rawCount) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '部分或全部工单不存在或超出数据权限范围');
        }
      }
      // 逐行带版本、入账状态和账单条件写入：读取后若入账申请抢先提交，
      // 只有实际命中的行才删除并收结实例，未命中的行不计入删除。
      const deletedIds: string[] = [];
      let skippedPostedCount = 0;
      for (const order of orders) {
        const removed = await tx.repairWorkOrder.updateMany({
          where: {
            AND: [
              // 与单删一致：实际写入时重新带上门店/数据范围，查找后迁店的工单不会被旧店删掉。
              scopeWhere,
              {
                id: order.id,
                version: order.version,
                deletedAt: null,
                ...unpostedWorkOrderWhere,
              },
            ],
          },
          data: {
            deletedAt: new Date(),
            orderStatus: 'CANCELLED',
            creditPostApprovalId: null,
            version: { increment: 1 },
          },
        });
        if (removed.count === 1) {
          deletedIds.push(order.id);
        } else {
          skippedPostedCount += 1;
        }
      }

      if (deletedIds.length > 0) {
        // 批量终结同样按实际命中行清掉 PENDING_POST / 前审 PENDING，让汇总只计可处理实例。
        await tx.repairWorkOrder.updateMany({
          where: { id: { in: deletedIds }, creditPostStatus: 'PENDING_POST' },
          data: { creditPostStatus: 'WAIVED', creditPostApprovalId: null },
        });
        await tx.repairWorkOrder.updateMany({
          where: { id: { in: deletedIds }, preAuditStatus: 'PENDING' },
          data: { preAuditStatus: 'REJECTED' },
        });
        await tx.approvalInstance.updateMany({
          where: {
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: { in: deletedIds },
            auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
          },
          data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
        });
        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'RepairWorkOrder',
          entityId: deletedIds[0],
          actionCode: 'WORK_ORDER_BATCH_DELETED',
          actorMemberId: tenant.memberId,
          requestId: tenant.requestId,
          afterState: { deletedCount: deletedIds.length, skippedPostedCount },
        });
      }

      return { deletedCount: deletedIds.length, skippedPostedCount };
    });
  }

  async transitionWorkOrder(
    tenant: TenantContext,
    orderId: string,
    input: {
      nextStatus:
        | 'SUBMITTED'
        | 'PRE_AUDIT_PENDING'
        | 'DISPATCHED'
        | 'IN_PROGRESS'
        | 'COMPLETED_WAIT_CONFIRM'
        | 'POSTED_TO_FINANCE'
        | 'CLOSED_ARCHIVED'
        | 'CANCELLED';
      assigneeMemberId?: string | null;
      responsibility?: 'COMPANY' | 'TENANT' | 'LANDLORD' | 'THIRD_PARTY';
      collectCost?: string;
      partsCost?: string;
      intersectionDone?: boolean;
      aiReturnVisitFlag?: boolean;
      tenantCommentRating?: number | null;
      tenantCommentText?: string | null;
      version: number;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.repairWorkOrder.findFirst({ where: { id: orderId, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Work order not found');
      }
      await this.assertWorkOrderInScope(tx, tenant, existing.id);
      if (existing.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Work order version mismatch');
      }

      const allowedNext: Record<string, string[]> = {
        PRE_AUDIT_PENDING: ['CANCELLED'],
        SUBMITTED: ['DISPATCHED', 'IN_PROGRESS', 'COMPLETED_WAIT_CONFIRM', 'CANCELLED'],
        DISPATCHED: ['IN_PROGRESS', 'COMPLETED_WAIT_CONFIRM', 'CANCELLED'],
        IN_PROGRESS: ['COMPLETED_WAIT_CONFIRM', 'CANCELLED'],
        COMPLETED_WAIT_CONFIRM: ['CLOSED_ARCHIVED', 'CANCELLED'],
        POSTED_TO_FINANCE: ['CLOSED_ARCHIVED'],
        CLOSED_ARCHIVED: [],
        CANCELLED: [],
      };
      // 财务终态只能由实际出账事务写入，普通流转不能只改状态而不建账单、不同步 creditPostStatus。
      if (input.nextStatus === 'POSTED_TO_FINANCE') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '已财务入账状态只能通过实际出账写入，请使用财务入账接口',
        );
      }
      if (existing.orderStatus === 'PRE_AUDIT_PENDING' && input.nextStatus === 'SUBMITTED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '前置审核工单请通过统一审批决定审核通过，不能直接流转',
        );
      }
      const allowedTargets = allowedNext[existing.orderStatus] ?? [];
      if (!allowedTargets.includes(input.nextStatus)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          `工单当前状态 ${existing.orderStatus} 不允许流转至 ${input.nextStatus}`,
        );
      }

      if (input.nextStatus === 'CLOSED_ARCHIVED') {
        const pendingCreditPostApprovals = await tx.approvalInstance.count({
          where: {
            bizScene: 'REPAIR_CREDIT_POST',
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: existing.id,
            auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
          },
        });
        // 无论原状态是待确认还是已入账，只要仍挂待批实例就不允许归档；
        // 否则实例会留在队列里，此后批准/驳回都只能回滚。
        if (existing.creditPostStatus === 'PENDING_POST' || pendingCreditPostApprovals > 0) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '待入账审批期间不能归档，请先完成或撤回入账申请',
          );
        }
        // 已入账工单归档只改状态，禁止借归档改写账单金额或承担方。
        // 是否已入账不能只看业务状态：已有账单或 creditPostStatus=POSTED 的历史行同样锁定。
        if (
          workOrderFinanceLocked(existing) &&
          (input.responsibility !== undefined || input.collectCost !== undefined || input.partsCost !== undefined)
        ) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '已入账工单归档不可修改责任方、收租客费或配件花费',
          );
        }
      }

      const financeLocked = workOrderFinanceLocked(existing);
      if (input.nextStatus === 'CANCELLED' && financeLocked) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '已入账工单不可取消');
      }
      // 非归档流转也不得改写已出账费用或承担方，避免账单与工单口径分离。
      if (
        input.nextStatus !== 'CLOSED_ARCHIVED' &&
        financeLocked &&
        (input.responsibility !== undefined || input.collectCost !== undefined || input.partsCost !== undefined)
      ) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '已入账或已生成关联账单的工单不可修改责任方、收租客费或配件花费',
        );
      }

      // 与 PATCH 共用同一套待批财务字段校验；完工交差不能借流转改写申请快照。
      const pendingCreditPostApprovals = await tx.approvalInstance.count({
        where: {
          bizScene: 'REPAIR_CREDIT_POST',
          bizEntityType: 'RepairWorkOrder',
          bizEntityId: existing.id,
          auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
        },
      });
      const nextCollectCost = normalizeWorkOrderMoney(input.collectCost, '收租客费');
      const nextPartsCost = normalizeWorkOrderMoney(input.partsCost, '配件费');
      const financeFieldsChanged =
        (input.responsibility !== undefined && input.responsibility !== existing.responsibility) ||
        (nextCollectCost !== undefined && nextCollectCost !== toMoneyStr(existing.collectCost)) ||
        (nextPartsCost !== undefined && nextPartsCost !== toMoneyStr(existing.partsCost));
      const moneyFieldsSubmitted = input.collectCost !== undefined || input.partsCost !== undefined;
      assertPendingFinanceFieldsUnchanged(
        existing,
        pendingCreditPostApprovals,
        workOrderMoneyVisible(tenant),
        moneyFieldsSubmitted,
        financeFieldsChanged,
      );

      // 派单 / 指派时先解析最终执行人，再按工单门店统一校验：
      // 无原执行人且未指定新人时默认当前操作者，同样不得跨店。
      // 显式 null 表示解除指派，校验与写入都使用同一个 null，不能回退成原执行人。
      const explicitAssigneeClear = input.assigneeMemberId === null;
      const finalAssigneeMemberId = explicitAssigneeClear
        ? null
        : input.assigneeMemberId ??
          (input.nextStatus === 'DISPATCHED'
            ? existing.assigneeMemberId ?? tenant.memberId
            : existing.assigneeMemberId);
      const checkAssignee =
        !explicitAssigneeClear &&
        (input.assigneeMemberId !== undefined || input.nextStatus === 'DISPATCHED');
      if (checkAssignee || input.nextStatus === 'DISPATCHED') {
        await lockCompanyMembersForUpdate(tx, tenant.companyId, [
          checkAssignee ? finalAssigneeMemberId : null,
          input.nextStatus === 'DISPATCHED' ? tenant.memberId : null,
        ]);
      }
      if (checkAssignee) {
        await assertWorkOrderMemberEligible(
          tx,
          tenant.companyId,
          existing.storeId,
          finalAssigneeMemberId,
          '指派维修人员',
        );
      }

      const data: Prisma.RepairWorkOrderUncheckedUpdateManyInput = {
        orderStatus: input.nextStatus,
        version: { increment: 1 },
        ...(input.assigneeMemberId !== undefined ? { assigneeMemberId: input.assigneeMemberId } : {}),
        ...(input.responsibility !== undefined ? { responsibility: input.responsibility } : {}),
        ...(nextCollectCost !== undefined ? { collectCost: nextCollectCost } : {}),
        ...(nextPartsCost !== undefined ? { partsCost: nextPartsCost } : {}),
        ...(input.intersectionDone !== undefined ? { intersectionDone: input.intersectionDone } : {}),
        ...(input.aiReturnVisitFlag !== undefined ? { aiReturnVisitFlag: input.aiReturnVisitFlag } : {}),
        ...(input.tenantCommentRating !== undefined ? { tenantCommentRating: input.tenantCommentRating } : {}),
        ...(input.tenantCommentText !== undefined ? { tenantCommentText: input.tenantCommentText } : {}),
        ...(input.nextStatus === 'CANCELLED'
          ? {
              ...(existing.creditPostStatus === 'PENDING_POST' ? { creditPostStatus: 'WAIVED' } : {}),
              ...(existing.preAuditStatus === 'PENDING' ? { preAuditStatus: 'REJECTED' } : {}),
              creditPostApprovalId: null,
            }
          : {}),
      };

      if (input.nextStatus === 'DISPATCHED') {
        await assertWorkOrderDispatcherEligible(tx, tenant, existing.storeId, '派单人');
        data.dispatcherMemberId = tenant.memberId;
        data.assigneeMemberId = finalAssigneeMemberId;
      }
      if (input.nextStatus === 'COMPLETED_WAIT_CONFIRM') {
        data.intersectionDone = input.intersectionDone ?? true;
      }
      if (input.nextStatus === 'CLOSED_ARCHIVED') {
        data.confirmMemberId = tenant.memberId;
      }

      // 写回条件必须同时复核版本、原状态、门店和入账状态，不能只依赖预读。
      // 除「只改状态的归档」外，工单一旦在预读后入账或挂上账单，旧流转不得再命中；
      // 归档若携带费用或承担方，同样要求仍未入账，避免借归档改写已入账金额。
      const requiresUnpostedWrite =
        input.nextStatus !== 'CLOSED_ARCHIVED' ||
        input.responsibility !== undefined ||
        input.collectCost !== undefined ||
        input.partsCost !== undefined;
      const transitioned = await tx.repairWorkOrder.updateMany({
        where: {
          id: orderId,
          version: input.version,
          orderStatus: existing.orderStatus,
          storeId: existing.storeId,
          ...(requiresUnpostedWrite ? { AND: [unpostedWorkOrderWhere] } : {}),
        },
        data,
      });
      if (transitioned.count === 0) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Work order version mismatch');
      }
      const updated = await tx.repairWorkOrder.findUniqueOrThrow({ where: { id: orderId } });

      if (input.nextStatus === 'CANCELLED') {
        await tx.approvalInstance.updateMany({
          where: { bizEntityType: 'RepairWorkOrder', bizEntityId: orderId, auditStatus: { in: ['PENDING', 'IN_REVIEW'] } },
          data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'RepairWorkOrder',
        entityId: updated.id,
        actionCode: `WORK_ORDER_TRANSITION_${input.nextStatus}`,
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { orderStatus: existing.orderStatus },
        afterState: { orderStatus: updated.orderStatus },
      });

      if (
        existing.kind === 'CLEANING' &&
        (input.nextStatus === 'COMPLETED_WAIT_CONFIRM' || input.nextStatus === 'CLOSED_ARCHIVED')
      ) {
        const cleaned = await tx.room.updateMany({
          where: { id: existing.roomId, isDirty: true },
          data: { isDirty: false, version: { increment: 1 } },
        });
        if (cleaned.count > 0) {
          await appendOutboxEvent(tx, tenant.companyId, 'Room', existing.roomId, 'room.cleaned_by_workorder', {
            orderNo: updated.orderNo,
            roomId: existing.roomId,
          });
        }
      }

      return {
        id: updated.id,
        orderNo: updated.orderNo,
        orderStatus: updated.orderStatus,
        intersectionDone: updated.intersectionDone,
        creditPostStatus: updated.creditPostStatus,
        version: updated.version,
      };
    });
  }

  /**
   * 房源转店后旧店前审实例在新店不可决定；新店需在原工单上重新发起前审。
   * 占用当前版本、收结失效实例及创建新前审在同一事务提交。
   */
  async reissuePreAudit(tenant: TenantContext, orderId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const order = await tx.repairWorkOrder.findFirst({ where: { id: orderId, deletedAt: null } });
      if (!order) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Work order not found');
      }
      await this.assertWorkOrderInScope(tx, tenant, order.id);
      if (order.orderStatus !== 'PRE_AUDIT_PENDING' || order.preAuditStatus !== 'PENDING') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅待前审工单可以重新发起前审',
        );
      }
      // 带版本占用工单，与内容编辑、转店和审批回写串行；失败时事务一并回滚。
      const reserved = await tx.repairWorkOrder.updateMany({
        where: { id: order.id, version: order.version, storeId: order.storeId, AND: [this.buildWorkOrderScopeWhere(tenant)] },
        data: { version: { increment: 1 } },
      });
      if (!reserved.count) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, '工单已变化，请刷新后重新发起前审');
      }
      const pendingWhere: Prisma.ApprovalInstanceWhereInput = {
        bizScene: 'REPAIR_PRE_AUDIT', bizEntityType: 'RepairWorkOrder', bizEntityId: order.id,
        auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
      };
      const pending = await tx.approvalInstance.findMany({
        where: pendingWhere, select: { storeId: true, payloadSnapshot: true },
      });
      if (pending.some((instance) => instance.storeId === order.storeId && preAuditMatchesOrder(instance.payloadSnapshot, order))) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '本店已有待前审实例，请刷新后处理',
        );
      }
      // 同店但已失效的旧快照也在重发事务内收结。
      await tx.approvalInstance.updateMany({
        where: pendingWhere,
        data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
      });
      const approval = await tx.approvalInstance.create({
        data: {
          companyId: tenant.companyId,
          approvalNo: `SP-WXQ-${Date.now().toString().slice(-5)}-${randomUUID().slice(0, 3).toUpperCase()}`,
          bizScene: 'REPAIR_PRE_AUDIT',
          bizEntityType: 'RepairWorkOrder',
          bizEntityId: order.id,
          requiredAuthCode: 'approval:business:decide',
          storeId: order.storeId,
          applicantMemberId: tenant.memberId,
          auditStatus: 'PENDING',
          payloadSnapshot: {
            orderNo: order.orderNo,
            kind: order.kind,
            description: order.description,
          },
        },
      });
      return { approvalId: approval.id, approvalNo: approval.approvalNo, version: approval.version };
    });
  }

  async postWorkOrderToFinance(
    tenant: TenantContext,
    orderId: string,
    input: { feeSubjectId?: string; tradeDate?: string; version: number },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scope = this.buildWorkOrderScopeWhere(tenant);
      const order = await lockWorkOrderForFinance(tx, orderId, scope);
      const pendingCleared = await this.cancelStaleCreditPostApprovals(tx, order);
      if (order.orderStatus === 'CANCELLED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '已取消的工单不可挂账入账',
        );
      }
      // 前审未完成的工单不得入账，否则后续审批回写会与已生成账单状态打架。
      if (order.orderStatus === 'PRE_AUDIT_PENDING' || order.preAuditStatus === 'PENDING') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '待客服审核的工单不可入账，请先完成统一前审',
        );
      }
      if (order.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Work order version mismatch');
      }
      if (order.creditPostStatus === 'POSTED' || order.financeBillId) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '工单费用已完成入账，禁止重复入账');
      }
      if (order.financeBillId) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '工单已存在关联账单，禁止重复入账');
      }
      if (order.creditPostStatus === 'PENDING_POST' && !pendingCleared) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '工单已有待审批的入账申请，请先处理');
      }
      // 兼容旧数据：状态可能已被回退，但仍有可被决定的待批实例，同样禁止再申请。
      const pendingCreditPostApprovals = await tx.approvalInstance.count({
        where: {
          bizScene: 'REPAIR_CREDIT_POST',
          bizEntityType: 'RepairWorkOrder',
          bizEntityId: order.id,
          auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
        },
      });
      if (pendingCreditPostApprovals > 0) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '工单已有待审批的入账申请，请先处理');
      }
      if (order.orderStatus === 'POSTED_TO_FINANCE' || order.orderStatus === 'CLOSED_ARCHIVED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '工单已进入财务终态或已归档，不可重复入账',
        );
      }

      const isTenantCharge = order.responsibility === 'TENANT';
      const direction = workOrderBillDirection(order.responsibility);
      const billAmount = workOrderBillAmount(order);

      if (!toDecimal(billAmount).greaterThan(0)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '入账金额必须大于 0（请填写向租客收取费用或配件成本金额）',
        );
      }

      const subjects = await tx.feeSubject.findMany({
        where: input.feeSubjectId !== undefined
          ? { id: input.feeSubjectId, isActive: true }
          : {
              groupCode: isTenantCharge ? '121' : '102',
              subjectCode: isTenantCharge ? 'repair_charge' : { contains: 'repair' },
              isActive: true,
            },
        take: 2,
      });
      if (subjects.length !== 1) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '无法确定费用科目，请指定有效的科目');
      }
      const [subj] = subjects;

      const addrSnapshot = `${order.room.housing.community.communityName} ${order.room.housing.doorNumber} ${order.room.roomNumber}`;
      // 入账审核门按工单房间的业务类型与门店解析，不能只读公司布尔值。
      const gatePayload = await this.resolveAuditGatePayload(tx, tenant, {
        id: order.room.id,
        storeId: order.room.storeId,
        businessType: order.room.businessType,
        communityId: order.room.housing.communityId,
      });
      const tDateStr = input.tradeDate ?? new Date().toISOString().slice(0, 10);
      if (!workOrderTradeDateSchema.safeParse(tDateStr).success) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '入账日期无效');
      }
      if (gatePayload.repairCreditPost) {
        const approvalId = randomUUID();
        const appliedPending = await tx.repairWorkOrder.updateMany({
          where: {
            AND: [scope],
            id: order.id,
            storeId: order.storeId,
            roomId: order.roomId,
            version: input.version,
            creditPostStatus: { in: ['UNPOSTED', 'WAIVED'] },
            financeBillId: null,
            orderStatus: { notIn: ['CANCELLED', 'PRE_AUDIT_PENDING', 'POSTED_TO_FINANCE', 'CLOSED_ARCHIVED'] },
            preAuditStatus: { not: 'PENDING' },
          },
          data: { creditPostStatus: 'PENDING_POST', creditPostApprovalId: approvalId, version: { increment: 1 } },
        });
        if (appliedPending.count === 0) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.VERSION_CONFLICT,
            '工单状态已变化，入账申请未提交',
          );
        }
        const approvalNo = `SP-GDZ-${Date.now().toString().slice(-5)}-${randomUUID().slice(0, 3).toUpperCase()}`;
        const approval = await tx.approvalInstance.create({
          data: {
            id: approvalId,
            companyId: tenant.companyId,
            approvalNo,
            bizScene: 'REPAIR_CREDIT_POST',
            bizEntityType: 'RepairWorkOrder',
            bizEntityId: order.id,
            requiredAuthCode: 'approval:business:decide',
            storeId: order.storeId,
            applicantMemberId: tenant.memberId,
            auditStatus: 'PENDING',
            payloadSnapshot: {
              orderNo: order.orderNo,
              address: addrSnapshot,
              billAmount,
              direction,
              responsibility: order.responsibility,
              roomId: order.roomId,
              storeId: order.storeId,
              collectCost: toMoneyStr(order.collectCost),
              partsCost: toMoneyStr(order.partsCost),
              // 申请人指定的交易日期与费用科目随快照保存，批准时按申请口径出账，
              // 不能用批准当天重新选默认科目，否则跨月批准会落错账期。
              tradeDate: tDateStr,
              feeSubjectId: subj.id,
              // 只有本次待批实例可以回写工单；旧实例/残留实例审批时会被拒绝并整体回滚。
              creditPostApprovalId: approvalId,
            },
          },
        });
        return {
          pendingApproval: true,
          approvalId: approval.id,
          approvalNo: approval.approvalNo,
          billAmount: redactMoney(billAmount, workOrderMoneyVisible(tenant)),
        };
      }

      const bill = await writeWorkOrderBill(tx, order, subj, tDateStr, `工单入账 ${order.orderNo}`, tenant.memberId);

      const posted = await tx.repairWorkOrder.updateMany({
        where: {
          AND: [scope],
          id: order.id,
          storeId: order.storeId,
          roomId: order.roomId,
          version: input.version,
          creditPostStatus: { in: ['UNPOSTED', 'WAIVED'] },
          financeBillId: null,
          orderStatus: { notIn: ['CANCELLED', 'PRE_AUDIT_PENDING', 'POSTED_TO_FINANCE', 'CLOSED_ARCHIVED'] },
          preAuditStatus: { not: 'PENDING' },
        },
        data: {
          creditPostStatus: 'POSTED',
          creditPostApprovalId: null,
          orderStatus: 'POSTED_TO_FINANCE',
          financeBillId: bill.id,
          confirmMemberId: tenant.memberId,
          version: { increment: 1 },
        },
      });
      if (posted.count === 0) {
        // 未命中时整体回滚，连同上面刚建的账单一起撤销，避免并发双账单。
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.VERSION_CONFLICT,
          '工单状态已变化，入账失败',
        );
      }
      const updatedOrder = await tx.repairWorkOrder.findUniqueOrThrow({ where: { id: order.id } });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'RepairWorkOrder',
        entityId: order.id,
        actionCode: 'WORKORDER_POSTED_TO_FINANCE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        deltaAmount: billAmount,
        afterState: { billId: bill.id, billCode: bill.billCode, direction },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'RepairWorkOrder', order.id, 'workorder.posted_to_finance', {
        billId: bill.id,
        billCode: bill.billCode,
        amount: billAmount,
      });

      return {
        orderId: updatedOrder.id,
        orderNo: updatedOrder.orderNo,
        orderStatus: updatedOrder.orderStatus,
        creditPostStatus: updatedOrder.creditPostStatus,
        financeBillId: bill.id,
        billCode: bill.billCode,
        billAmount: redactMoney(billAmount, workOrderMoneyVisible(tenant)),
        version: updatedOrder.version,
      };
    });
  }

  // ============================================================================
  // Work Order Shift Plans (排班管理，存储在 BusinessRuleConfig HR_ATTENDANCE / work_order_shift_plans)
  // ============================================================================

  private assertCanMaintainShiftPlans(tenant: TenantContext): void {
    if (!isUnrestrictedScope(tenant) && (tenant.dataRange === 'SELF' || tenant.dataRange === 'GROUP')) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅门店及以上管理员可维护工单排班计划',
      );
    }
  }

  async listWorkOrderShiftPlans(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const config = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'HR_ATTENDANCE',
            ruleKey: 'work_order_shift_plans',
          },
        },
      });
      const payload = (config?.rulePayload || {}) as {
        items?: Array<{
          id: string;
          memberId?: string | null;
          staffName: string;
          storeId?: string | null;
          shiftDate?: string | null;
          shiftType: string;
          startTime: string;
          endTime: string;
          maxOrders: number;
          workOrderKinds: string[];
          isActive: boolean;
          remark?: string | null;
          createdAt?: string;
        }>;
      };
      const allItems = Array.isArray(payload.items) ? payload.items : [];
      const items = isUnrestrictedScope(tenant)
        ? allItems
        : allItems.filter((p) => !p.storeId || isStoreIdInTenantScope(tenant, p.storeId));
      return {
        summary: {
          total: items.length,
          activeCount: items.filter((p) => p.isActive).length,
          totalCapacity: items.filter((p) => p.isActive).reduce((acc, p) => acc + (Number(p.maxOrders) || 0), 0),
        },
        items,
      };
    });
  }

  async createWorkOrderShiftPlan(
    tenant: TenantContext,
    input: {
      memberId?: string | null;
      staffName: string;
      storeId?: string | null;
      shiftDate?: string;
      shiftType: 'MORNING' | 'AFTERNOON' | 'NIGHT' | 'FULL_DAY';
      startTime: string;
      endTime: string;
      maxOrders: number;
      workOrderKinds: Array<'REPAIR' | 'CLEANING' | 'PATROL'>;
      isActive: boolean;
      remark?: string | null;
    },
  ) {
    this.assertCanMaintainShiftPlans(tenant);
    const effectiveStoreId =
      input.storeId !== undefined
        ? input.storeId
        : isUnrestrictedScope(tenant)
          ? null
          : (tenant.storeId ?? resolveAllowedStoreIds(tenant)?.[0] ?? null);
    if (!isUnrestrictedScope(tenant) && !effectiveStoreId) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可创建全公司通用排班计划',
      );
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (effectiveStoreId) {
        const store = await tx.storeFront.findFirst({ where: { id: effectiveStoreId, deletedAt: null }, select: { id: true } });
        if (!store) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
        assertStoreIdInTenantScope(tenant, effectiveStoreId, '关联门店不存在');
      }
      if (input.memberId) {
        const member = await tx.companyMember.findFirst({ where: { id: input.memberId }, select: { id: true } });
        if (!member) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '排班成员不存在');
      }
      const existingCfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'HR_ATTENDANCE',
            ruleKey: 'work_order_shift_plans',
          },
        },
      });
      const prevItems = Array.isArray((existingCfg?.rulePayload as { items?: unknown[] } | null)?.items)
        ? ([...(existingCfg?.rulePayload as { items: Array<Record<string, unknown>> }).items])
        : [];

      const plan = {
        id: randomUUID(),
        memberId: input.memberId ?? null,
        staffName: input.staffName.trim(),
        storeId: effectiveStoreId ?? null,
        shiftDate: input.shiftDate ?? toShanghaiDateStr(new Date()),
        shiftType: input.shiftType,
        startTime: input.startTime,
        endTime: input.endTime,
        maxOrders: input.maxOrders,
        workOrderKinds: input.workOrderKinds,
        isActive: input.isActive,
        remark: input.remark ?? null,
        createdAt: new Date().toISOString(),
      };
      const nextItems = [plan, ...prevItems];

      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'HR_ATTENDANCE',
            ruleKey: 'work_order_shift_plans',
          },
        },
        create: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'HR_ATTENDANCE',
          ruleKey: 'work_order_shift_plans',
          rulePayload: { items: nextItems } as Prisma.InputJsonValue,
        },
        update: {
          rulePayload: { items: nextItems } as Prisma.InputJsonValue,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'BusinessRuleConfig',
        entityId: plan.id,
        actionCode: 'WORKORDER_SHIFT_PLAN_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: plan,
      });

      return plan;
    });
  }

  async updateWorkOrderShiftPlan(
    tenant: TenantContext,
    planId: string,
    input: {
      memberId?: string | null;
      staffName?: string;
      storeId?: string | null;
      shiftDate?: string;
      shiftType?: 'MORNING' | 'AFTERNOON' | 'NIGHT' | 'FULL_DAY';
      startTime?: string;
      endTime?: string;
      maxOrders?: number;
      workOrderKinds?: Array<'REPAIR' | 'CLEANING' | 'PATROL'>;
      isActive?: boolean;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existingCfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'HR_ATTENDANCE',
            ruleKey: 'work_order_shift_plans',
          },
        },
      });
      const items = Array.isArray((existingCfg?.rulePayload as { items?: unknown[] } | null)?.items)
        ? [...(existingCfg?.rulePayload as { items: Array<Record<string, unknown>> }).items]
        : [];
      const idx = items.findIndex((p) => p.id === planId);
      if (idx === -1) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '工单排班计划不存在');
      }

      const prev = items[idx] as { id: string; storeId?: string | null; [key: string]: unknown };
      if (!isUnrestrictedScope(tenant)) {
        this.assertCanMaintainShiftPlans(tenant);
        if (!prev.storeId) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            '仅企业级管理员可修改全公司通用排班计划',
          );
        }
        assertStoreIdInTenantScope(tenant, prev.storeId, '工单排班计划不存在');
      }

      if (input.storeId !== undefined) {
        if (input.storeId === null) {
          if (!isUnrestrictedScope(tenant)) {
            throw new DomainHttpException(
              HttpStatus.FORBIDDEN,
              ERROR_CODES.FORBIDDEN,
              '仅企业级管理员可将排班调整为全公司通用',
            );
          }
        } else {
          const store = await tx.storeFront.findFirst({ where: { id: input.storeId, deletedAt: null }, select: { id: true } });
          if (!store) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
          assertStoreIdInTenantScope(tenant, input.storeId, '关联门店不存在');
        }
      }
      if (input.memberId) {
        const member = await tx.companyMember.findFirst({ where: { id: input.memberId }, select: { id: true } });
        if (!member) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '排班成员不存在');
      }

      const updated = {
        ...prev,
        ...(input.memberId !== undefined ? { memberId: input.memberId } : {}),
        ...(input.staffName !== undefined ? { staffName: input.staffName.trim() } : {}),
        ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
        ...(input.shiftDate !== undefined ? { shiftDate: input.shiftDate } : {}),
        ...(input.shiftType !== undefined ? { shiftType: input.shiftType } : {}),
        ...(input.startTime !== undefined ? { startTime: input.startTime } : {}),
        ...(input.endTime !== undefined ? { endTime: input.endTime } : {}),
        ...(input.maxOrders !== undefined ? { maxOrders: input.maxOrders } : {}),
        ...(input.workOrderKinds !== undefined ? { workOrderKinds: input.workOrderKinds } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.remark !== undefined ? { remark: input.remark } : {}),
      };
      items[idx] = updated;

      await tx.businessRuleConfig.update({
        where: { id: existingCfg!.id },
        data: { rulePayload: { items } as Prisma.InputJsonValue },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'BusinessRuleConfig',
        entityId: planId,
        actionCode: 'WORKORDER_SHIFT_PLAN_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: prev,
        afterState: updated,
      });

      return updated;
    });
  }

  async deleteWorkOrderShiftPlan(tenant: TenantContext, planId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existingCfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'HR_ATTENDANCE',
            ruleKey: 'work_order_shift_plans',
          },
        },
      });
      const items = Array.isArray((existingCfg?.rulePayload as { items?: unknown[] } | null)?.items)
        ? [...(existingCfg?.rulePayload as { items: Array<Record<string, unknown>> }).items]
        : [];
      const idx = items.findIndex((p) => p.id === planId);
      if (idx === -1) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '工单排班计划不存在');
      }
      const prev = items[idx] as { id: string; storeId?: string | null; [key: string]: unknown };
      if (!isUnrestrictedScope(tenant)) {
        this.assertCanMaintainShiftPlans(tenant);
        if (!prev.storeId) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            '仅企业级管理员可删除全公司通用排班计划',
          );
        }
        assertStoreIdInTenantScope(tenant, prev.storeId, '工单排班计划不存在');
      }
      const [removed] = items.splice(idx, 1);

      await tx.businessRuleConfig.update({
        where: { id: existingCfg!.id },
        data: { rulePayload: { items } as Prisma.InputJsonValue },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'BusinessRuleConfig',
        entityId: planId,
        actionCode: 'WORKORDER_SHIFT_PLAN_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: removed,
      });

      return { deleted: true, id: planId };
    });
  }

  // ============================================================================
  // WeChat Service Matrix (Complains / Viewings / Checkout & Sublease Requests)
  // ============================================================================
  async listComplains(tenant: TenantContext, complainKind?: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const roomScope = buildPrimaryRoomOperationalScopeWhere(tenant);
      const scopeFilter: Prisma.WeChatComplainWhereInput = isUnrestrictedScope(tenant)
        ? {}
        : { OR: [{ roomId: null }, { room: roomScope }] };
      const rows = await tx.weChatComplain.findMany({
        where: {
          ...scopeFilter,
          ...(complainKind ? { complainKind } : {}),
        },
        include: {
          room: {
            select: {
              roomNumber: true,
              housing: { select: { doorNumber: true, community: { select: { communityName: true } } } },
            },
          },
        },
        orderBy: [{ isClosed: 'asc' }, { createdAt: 'desc' }],
      });
      return rows.map((c) => ({
        id: c.id,
        complainKind: c.complainKind,
        submitterName: c.submitterName,
        content: c.content,
        roomLabel: c.room
          ? `${c.room.housing.community.communityName} ${c.room.housing.doorNumber} · ${c.room.roomNumber}`
          : '企业服务反馈',
        isHandled: c.isHandled,
        handledAt: c.handledAt?.toISOString() ?? null,
        isClosed: c.isClosed,
        visitResultText: c.visitResultText,
        closedAt: c.closedAt?.toISOString() ?? null,
        createdAt: c.createdAt.toISOString(),
      }));
    });
  }

  async createComplain(
    tenant: TenantContext,
    input: { roomId?: string | null; complainKind: 'COMPLAIN' | 'SUGGESTION'; submitterName: string; content: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (input.roomId) {
        await assertRoomOperationalInScope(tx, tenant, input.roomId, '关联房间不存在');
      }
      return tx.weChatComplain.create({
        data: {
          companyId: tenant.companyId,
          roomId: input.roomId ?? null,
          complainKind: input.complainKind,
          submitterName: input.submitterName,
          content: input.content,
        },
      });
    });
  }

  async handleComplain(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.weChatComplain.findUnique({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Complain not found');
      if (existing.roomId) await assertRoomOperationalInScope(tx, tenant, existing.roomId, 'Complain not found');
      return tx.weChatComplain.update({
        where: { id },
        data: { isHandled: true, handlerMemberId: tenant.memberId, handledAt: new Date() },
      });
    });
  }

  async closeComplain(tenant: TenantContext, id: string, visitResultText: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.weChatComplain.findUnique({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Complain not found');
      if (existing.roomId) await assertRoomOperationalInScope(tx, tenant, existing.roomId, 'Complain not found');
      return tx.weChatComplain.update({
        where: { id },
        data: {
          isHandled: true,
          isClosed: true,
          visitResultText,
          resultVerifierId: tenant.memberId,
          closedAt: new Date(),
        },
      });
    });
  }

  async listViewings(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rows = await tx.viewingAppointment.findMany({
        where: isUnrestrictedScope(tenant) ? {} : { room: buildPrimaryRoomOperationalScopeWhere(tenant) },
        include: {
          room: {
            select: {
              roomNumber: true,
              houseCode: true,
              housing: { select: { doorNumber: true, community: { select: { communityName: true } } } },
            },
          },
        },
        orderBy: { lookingTime: 'desc' },
      });
      return rows.map((v) => ({
        id: v.id,
        roomId: v.roomId,
        roomLabel: `${v.room.housing.community.communityName} ${v.room.housing.doorNumber} · ${v.room.roomNumber}`,
        visitorName: v.visitorName,
        visitorPhoneMasked: v.visitorPhoneMasked,
        lookingTime: v.lookingTime.toISOString(),
        timeSlot: v.timeSlot,
        allowDirectEnter: v.allowDirectEnter,
        channelSource: v.channelSource,
        resultCode: v.resultCode,
        resultRemark: v.resultRemark,
      }));
    });
  }

  async createViewing(
    tenant: TenantContext,
    input: {
      roomId: string;
      agentMemberId?: string | null;
      visitorName: string;
      visitorPhone: string;
      lookingTime: string;
      timeSlot?: string | null;
      allowDirectEnter: boolean;
      channelSource?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const room = await tx.room.findFirst({ where: { id: input.roomId, deletedAt: null }, select: { id: true } });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
      }
      await assertRoomOperationalInScope(tx, tenant, room.id, '关联房间不存在');
      return tx.viewingAppointment.create({
        data: {
          companyId: tenant.companyId,
          roomId: input.roomId,
          agentMemberId: input.agentMemberId ?? null,
          visitorName: input.visitorName,
          visitorPhoneMasked: maskPhone(input.visitorPhone),
          lookingTime: new Date(input.lookingTime),
          timeSlot: input.timeSlot ?? null,
          allowDirectEnter: input.allowDirectEnter,
          channelSource: input.channelSource ?? '小程序预约',
        },
      });
    });
  }

  async updateViewingResult(tenant: TenantContext, id: string, resultCode: string, resultRemark?: string | null) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.viewingAppointment.findUnique({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Viewing not found');
      await assertRoomOperationalInScope(tx, tenant, existing.roomId, 'Viewing not found');
      return tx.viewingAppointment.update({
        where: { id },
        data: { resultCode, resultRemark: resultRemark ?? null },
      });
    });
  }

  async issueViewingTempPassword(tenant: TenantContext, viewingId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const viewing = await tx.viewingAppointment.findUnique({ where: { id: viewingId } });
      if (!viewing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Viewing not found');
      }
      await assertRoomOperationalInScope(tx, tenant, viewing.roomId, 'Viewing not found');
      if (!viewing.allowDirectEnter) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '当前约看单未勾选「允许直接进门看房」，严禁下发无人值守临时密码',
        );
      }
      const lock = await tx.smartDevice.findFirst({ where: { roomId: viewing.roomId, deviceType: 'SMART_LOCK' } });
      if (!lock) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '该房间暂未绑定智能门锁设备');
      }
      const now = new Date();
      const validEnd = new Date(now.getTime() + 2 * 3600_000);
      const passcodePlain = String(Math.floor(100000 + Math.random() * 899999));
      const pwd = await tx.lockPasswordAuth.create({
        data: {
          companyId: tenant.companyId,
          deviceId: lock.id,
          outPasswordId: `SEE-${randomUUID().slice(0, 6).toUpperCase()}`,
          holderName: `预约看房-${viewing.visitorName}`,
          authMode: 1,
          passwordType: 3,
          credentialEncrypted: encryptPii(passcodePlain),
          status: 'ACTIVE',
          autoFrozen: false,
          validStartAt: now,
          validEndAt: validEnd,
        },
      });
      await appendOutboxEvent(tx, tenant.companyId, 'LockPasswordAuth', pwd.id, 'iot.viewing_temp_password_issued', {
        viewingId: viewing.id,
        roomId: viewing.roomId,
        deviceId: lock.id,
      });
      return {
        passwordId: pwd.id,
        outPasswordId: pwd.outPasswordId,
        passcodePlain,
        deviceSerialNo: lock.deviceSerialNo,
        validEndAt: validEnd.toISOString(),
      };
    });
  }

  async listCheckoutSubleaseRequests(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const rows = await tx.checkoutSubleaseRequest.findMany({
        where: isUnrestrictedScope(tenant) ? {} : { room: buildPrimaryRoomOperationalScopeWhere(tenant) },
        include: {
          contract: { select: { contractNo: true, counterpartyNameSnapshot: true } },
          room: {
            select: {
              ...roomTenantNameSelect,
              roomNumber: true,
              housing: { select: { doorNumber: true, community: { select: { communityName: true } } } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((r) => {
        const name = r.contract.counterpartyNameSnapshot;
        const hideName = name.trim() !== '' && !resolveTenantNameVisible(actor, tenant, r.room);
        const tenantName = hideName ? maskPersonName(name) : name;
        const hideRefundName = hideName && r.refundAccountName != null
          && foldCheckoutName(r.refundAccountName) === foldCheckoutName(name);
        return {
          id: r.id,
          contractId: r.contractId,
          contractNo: r.contract.contractNo,
          tenantName,
          roomId: r.roomId,
          roomLabel: `${r.room.housing.community.communityName} ${r.room.housing.doorNumber} · ${r.room.roomNumber}`,
          requestType: r.requestType,
          expectedDate: r.expectedDate.toISOString().slice(0, 10),
          reason: r.reason,
          refundAccountName: hideRefundName ? tenantName : r.refundAccountName,
          refundBankName: r.refundBankName,
          refundAccountMasked: r.refundAccountMasked,
          status: r.status,
          createdAt: r.createdAt.toISOString(),
        };
      });
    });
  }

  async createCheckoutSubleaseRequest(
    tenant: TenantContext,
    input: {
      contractId: string;
      requestType: 'CHECKOUT' | 'SUBLEASE';
      expectedDate: string;
      reason?: string | null;
      refundAccountName?: string | null;
      refundBankName?: string | null;
      refundBranchName?: string | null;
      refundAccountNo?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const contract = await tx.contractTreaty.findFirst({ where: { id: input.contractId, deletedAt: null } });
      if (!contract || !contract.roomId) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Linked contract/room not found');
      }
      await assertRoomOperationalInScope(tx, tenant, contract.roomId, 'Linked contract/room not found');
      return tx.checkoutSubleaseRequest.create({
        data: {
          companyId: tenant.companyId,
          contractId: contract.id,
          roomId: contract.roomId,
          requestType: input.requestType,
          expectedDate: new Date(`${input.expectedDate}T00:00:00Z`),
          reason: input.reason ?? null,
          refundAccountName: input.refundAccountName ?? contract.counterpartyNameSnapshot,
          refundBankName: input.refundBankName ?? null,
          refundBranchName: input.refundBranchName ?? null,
          refundAccountEncrypted: input.refundAccountNo ? encryptPii(input.refundAccountNo) : null,
          refundAccountMasked: input.refundAccountNo ? maskBankAccount(input.refundAccountNo) : null,
          butlerMemberId: tenant.memberId,
          status: 'PENDING',
        },
      });
    });
  }

  async processCheckoutSubleaseRequest(
    tenant: TenantContext,
    id: string,
    input: { status: 'IN_PROGRESS' | 'APPROVED' | 'REJECTED'; butlerMemberId?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.checkoutSubleaseRequest.findUnique({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Request not found');
      await assertRoomOperationalInScope(tx, tenant, existing.roomId, 'Request not found');
      const updated = await tx.checkoutSubleaseRequest.update({
        where: { id },
        data: {
          status: input.status,
          ...(input.butlerMemberId ? { butlerMemberId: input.butlerMemberId } : {}),
        },
      });
      if (input.status === 'APPROVED') {
        await tx.room.update({
          where: { id: existing.roomId },
          data:
            existing.requestType === 'CHECKOUT'
              ? { treatCheckOut: true, version: { increment: 1 } }
              : { treatSublease: true, version: { increment: 1 } },
        });
      }
      return updated;
    });
  }

  async listWechatPayments(
    tenant: TenantContext,
    filters: { channel?: string; auditStatus?: string; keyword?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const flows = await tx.financeFlowRecord.findMany({
        where: {
          AND: [buildFinanceFlowScopeWhere(tenant), { isReversed: false, tradeDirection: 'RECEIVABLE' }],
        },
        include: {
          store: { select: { storeName: true } },
          allocations: {
            include: {
              bill: {
                select: {
                  billCode: true,
                  ...financeBillNameSelect,
                  propertyAddressSnapshot: true,
                  sourceType: true,
                },
              },
            },
          },
        },
        orderBy: { transactionAt: 'desc' },
        take: 200,
      });

      const isWechat = (code: string) => code.toLowerCase().includes('wechat');
      const wechatRows = flows.filter((f) => isWechat(f.paymentMethodCode));

      let wechatTotalAmount = '0.00';
      let pendingAuditCount = 0;
      let pendingAuditAmount = '0.00';
      let allChannelAmount = '0.00';

      for (const f of flows) {
        allChannelAmount = addMoney(allChannelAmount, f.tradeAmount);
        if (isWechat(f.paymentMethodCode)) {
          wechatTotalAmount = addMoney(wechatTotalAmount, f.tradeAmount);
          if (f.finalAuditStatus === 'PENDING') {
            pendingAuditCount += 1;
            pendingAuditAmount = addMoney(pendingAuditAmount, f.tradeAmount);
          }
        }
      }

      const kw = filters.keyword?.trim().toLowerCase();
      const filtered = flows.filter((f) => {
        if (filters.channel !== 'ALL' && !isWechat(f.paymentMethodCode)) return false;
        if (filters.auditStatus && f.auditStatus !== filters.auditStatus && f.finalAuditStatus !== filters.auditStatus) {
          return false;
        }
        if (kw) {
          const hay = [
            f.serialNumber,
            f.outTradeNo ?? '',
            f.store.storeName,
            ...f.allocations.map(({ bill }) => {
              const searchableName = isFinanceBillNameVisible(actor, tenant, bill) ? bill.counterpartyName : '';
              return `${bill.billCode} ${searchableName} ${bill.propertyAddressSnapshot ?? ''}`;
            }),
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });

      return {
        summary: {
          wechatCount: wechatRows.length,
          wechatTotalAmount,
          pendingAuditCount,
          pendingAuditAmount,
          allChannelCount: flows.length,
          allChannelAmount,
        },
        items: filtered.map((f) => ({
          id: f.id,
          serialNumber: f.serialNumber,
          outTradeNo: f.outTradeNo,
          storeId: f.storeId,
          storeName: f.store.storeName,
          paymentMethodCode: f.paymentMethodCode,
          tradeAmount: toMoneyStr(f.tradeAmount),
          lateAmount: toMoneyStr(f.lateAmount),
          auditStatus: f.auditStatus,
          finalAuditStatus: f.finalAuditStatus,
          ledgerStatus: f.ledgerStatus,
          transactionAt: f.transactionAt.toISOString(),
          billCodes: Array.from(new Set(f.allocations.map((a) => a.bill.billCode))),
          counterpartyName: f.allocations[0]
            ? redactFinanceBillName(actor, tenant, f.allocations[0].bill)
            : '在线散客交款',
          propertyAddress: f.allocations[0]?.bill.propertyAddressSnapshot ?? f.store.storeName,
          sourceType: f.allocations[0]?.bill.sourceType ?? null,
        })),
      };
    });
  }

  async listLandlordFeedbacks(
    tenant: TenantContext,
    filters: { status?: string; category?: string; keyword?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const allowedStores = resolveAllowedStoreIds(tenant);
      const scopeFilter: Prisma.WechatLandlordFeedbackWhereInput = allowedStores
        ? {
            OR: [
              { storeId: allowedStores.length === 1 ? allowedStores[0] : { in: allowedStores } },
              { housing: buildPrimaryHousingOperationalScopeWhere(tenant) },
            ],
          }
        : {};
      const rows = await tx.wechatLandlordFeedback.findMany({
        where: {
          deletedAt: null,
          ...scopeFilter,
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.category ? { category: filters.category } : {}),
        },
        include: {
          housing: {
            select: {
              houseCode: true,
              doorNumber: true,
              community: { select: { communityName: true } },
            },
          },
          store: { select: { storeName: true } },
          handler: { select: { displayName: true } },
        },
        orderBy: { createdAt: 'desc' },
      });

      const kw = filters.keyword?.trim().toLowerCase();
      const filtered = kw
        ? rows.filter((r) =>
            [
              r.landlordName,
              r.landlordPhoneMasked,
              r.content,
              r.replyText ?? '',
              r.housing?.houseCode ?? '',
              r.housing?.doorNumber ?? '',
              r.housing?.community.communityName ?? '',
            ]
              .join(' ')
              .toLowerCase()
              .includes(kw),
          )
        : rows;

      return filtered.map((r) => ({
        id: r.id,
        housingId: r.housingId,
        houseCode: r.housing?.houseCode ?? null,
        housingAddress: r.housing ? `${r.housing.community.communityName} ${r.housing.doorNumber}` : null,
        storeId: r.storeId,
        storeName: r.store?.storeName ?? null,
        landlordName: r.landlordName,
        landlordPhoneMasked: r.landlordPhoneMasked,
        category: r.category,
        content: r.content,
        status: r.status,
        replyText: r.replyText,
        handlerName: r.handler?.displayName ?? null,
        handledAt: r.handledAt ? r.handledAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  async createLandlordFeedback(
    tenant: TenantContext,
    input: {
      housingId?: string | null;
      storeId?: string | null;
      landlordName: string;
      landlordPhone: string;
      category: string;
      content: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      let resolvedStoreId = input.storeId ?? null;
      if (input.housingId) {
        const housing = await tx.housing.findFirst({ where: { id: input.housingId, deletedAt: null }, select: { storeId: true } });
        if (!housing) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联整套房源不存在');
        }
        await assertHousingOperationalInScope(tx, tenant, input.housingId, '关联整套房源不存在');
        resolvedStoreId = resolvedStoreId ?? housing.storeId;
      }
      if (resolvedStoreId) {
        assertStoreIdInTenantScope(tenant, resolvedStoreId, '关联门店不存在');
      } else if (!isUnrestrictedScope(tenant)) {
        resolvedStoreId = tenant.storeId;
      }
      return tx.wechatLandlordFeedback.create({
        data: {
          companyId: tenant.companyId,
          housingId: input.housingId ?? null,
          storeId: resolvedStoreId,
          landlordName: input.landlordName,
          landlordPhoneMasked: maskPhone(input.landlordPhone),
          category: input.category,
          content: input.content,
          status: 'PENDING',
        },
      });
    });
  }

  async replyLandlordFeedback(
    tenant: TenantContext,
    id: string,
    input: { replyText: string; status: 'REPLIED' | 'CLOSED' },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.wechatLandlordFeedback.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房东反馈记录不存在');
      }
      if (existing.housingId) {
        await assertHousingOperationalInScope(tx, tenant, existing.housingId, '房东反馈记录不存在');
      } else if (existing.storeId) {
        assertStoreIdInTenantScope(tenant, existing.storeId, '房东反馈记录不存在');
      }
      return tx.wechatLandlordFeedback.update({
        where: { id },
        data: {
          replyText: input.replyText,
          status: input.status,
          handlerMemberId: tenant.memberId,
          handledAt: new Date(),
        },
      });
    });
  }

  async deleteLandlordFeedback(tenant: TenantContext, id: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.wechatLandlordFeedback.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房东反馈记录不存在');
      }
      if (existing.housingId) {
        await assertHousingOperationalInScope(tx, tenant, existing.housingId, '房东反馈记录不存在');
      } else if (existing.storeId) {
        assertStoreIdInTenantScope(tenant, existing.storeId, '房东反馈记录不存在');
      }
      await tx.wechatLandlordFeedback.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
    });
  }

  private formatListingRow(l: {
    id: string;
    roomId: string;
    storeId: string;
    title: string;
    listedPrice: Prisma.Decimal;
    publishStatus: string;
    channels: Prisma.JsonValue;
    highlights: string | null;
    viewCount: number;
    inquiryCount: number;
    promoLogs: Prisma.JsonValue;
    publishedAt: Date | null;
    unlistedAt: Date | null;
    updatedAt: Date;
    store: { storeName: string };
    room: {
      houseCode: string;
      roomNumber: string;
      businessType: string;
      leaseState: string;
      pricingAmount: Prisma.Decimal;
      insideAreaSqm: Prisma.Decimal | null;
      orientation: string | null;
      housing: { doorNumber: string; community: { communityName: string; address: string } };
    };
  }) {
    return {
      id: l.id,
      roomId: l.roomId,
      storeId: l.storeId,
      storeName: l.store.storeName,
      houseCode: l.room.houseCode,
      roomNumber: l.room.roomNumber,
      doorNumber: l.room.housing.doorNumber,
      communityName: l.room.housing.community.communityName,
      address: l.room.housing.community.address,
      businessType: l.room.businessType,
      leaseState: l.room.leaseState,
      roomPricingAmount: toMoneyStr(l.room.pricingAmount),
      insideAreaSqm: l.room.insideAreaSqm ? toMoneyStr(l.room.insideAreaSqm) : null,
      orientation: l.room.orientation,
      title: l.title,
      listedPrice: toMoneyStr(l.listedPrice),
      publishStatus: l.publishStatus,
      channels: Array.isArray(l.channels) ? (l.channels as string[]) : ['WECHAT'],
      highlights: l.highlights,
      viewCount: l.viewCount,
      inquiryCount: l.inquiryCount,
      promoLogs: Array.isArray(l.promoLogs) ? l.promoLogs : [],
      publishedAt: l.publishedAt ? l.publishedAt.toISOString() : null,
      unlistedAt: l.unlistedAt ? l.unlistedAt.toISOString() : null,
      updatedAt: l.updatedAt.toISOString(),
    };
  }

  async listWechatListings(
    tenant: TenantContext,
    filters: { publishStatus?: string; channel?: string; keyword?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rows = await tx.wechatHouseListing.findMany({
        where: {
          ...(isUnrestrictedScope(tenant) ? {} : { room: buildPrimaryRoomOperationalScopeWhere(tenant) }),
          ...(filters.publishStatus ? { publishStatus: filters.publishStatus } : {}),
        },
        include: {
          store: { select: { storeName: true } },
          room: {
            select: {
              houseCode: true,
              roomNumber: true,
              businessType: true,
              leaseState: true,
              pricingAmount: true,
              insideAreaSqm: true,
              orientation: true,
              housing: {
                select: {
                  doorNumber: true,
                  community: { select: { communityName: true, address: true } },
                },
              },
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
      });

      const kw = filters.keyword?.trim().toLowerCase();
      const filtered = rows.filter((r) => {
        const ch = Array.isArray(r.channels) ? (r.channels as string[]) : [];
        if (filters.channel && !ch.includes(filters.channel)) return false;
        if (kw) {
          const hay = [
            r.title,
            r.highlights ?? '',
            r.room.houseCode,
            r.room.roomNumber,
            r.room.housing.doorNumber,
            r.room.housing.community.communityName,
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });

      return {
        summary: {
          total: rows.length,
          publishedCount: rows.filter((r) => r.publishStatus === 'PUBLISHED').length,
          unlistedCount: rows.filter((r) => r.publishStatus !== 'PUBLISHED').length,
          totalViews: rows.reduce((acc, r) => acc + r.viewCount, 0),
          totalInquiries: rows.reduce((acc, r) => acc + r.inquiryCount, 0),
        },
        items: filtered.map((r) => this.formatListingRow(r)),
      };
    });
  }

  async createWechatListing(
    tenant: TenantContext,
    input: {
      roomId: string;
      title: string;
      listedPrice: string;
      channels: string[];
      highlights?: string | null;
      publishStatus: 'PUBLISHED' | 'UNLISTED';
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const room = await tx.room.findFirst({ where: { id: input.roomId, deletedAt: null }, select: { id: true, storeId: true } });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标房间不存在');
      }
      await assertRoomOperationalInScope(tx, tenant, room.id, '目标房间不存在');
      const existing = await tx.wechatHouseListing.findUnique({
        where: { companyId_roomId: { companyId: tenant.companyId, roomId: room.id } },
        select: { promoLogs: true },
      });
      const prevLogs = Array.isArray(existing?.promoLogs) ? (existing.promoLogs as Array<Record<string, unknown>>) : [];
      const nextLog = {
        id: `log-${randomUUID().slice(0, 8)}`,
        action: input.publishStatus === 'PUBLISHED' ? 'PUBLISH' : 'SAVE_UNLISTED',
        channels: input.channels,
        price: input.listedPrice,
        actorName: tenant.displayName,
        createdAt: new Date().toISOString(),
      };
      const now = new Date();
      const saved = await tx.wechatHouseListing.upsert({
        where: { companyId_roomId: { companyId: tenant.companyId, roomId: room.id } },
        create: {
          companyId: tenant.companyId,
          roomId: room.id,
          storeId: room.storeId,
          title: input.title,
          listedPrice: input.listedPrice,
          publishStatus: input.publishStatus,
          channels: input.channels as Prisma.InputJsonValue,
          highlights: input.highlights ?? null,
          promoLogs: [nextLog] as Prisma.InputJsonValue,
          publishedAt: input.publishStatus === 'PUBLISHED' ? now : null,
          unlistedAt: input.publishStatus === 'UNLISTED' ? now : null,
        },
        update: {
          title: input.title,
          listedPrice: input.listedPrice,
          publishStatus: input.publishStatus,
          channels: input.channels as Prisma.InputJsonValue,
          highlights: input.highlights ?? null,
          promoLogs: [nextLog, ...prevLogs].slice(0, 30) as Prisma.InputJsonValue,
          publishedAt: input.publishStatus === 'PUBLISHED' ? now : undefined,
          unlistedAt: input.publishStatus === 'UNLISTED' ? now : null,
        },
        include: {
          store: { select: { storeName: true } },
          room: {
            select: {
              houseCode: true,
              roomNumber: true,
              businessType: true,
              leaseState: true,
              pricingAmount: true,
              insideAreaSqm: true,
              orientation: true,
              housing: { select: { doorNumber: true, community: { select: { communityName: true, address: true } } } },
            },
          },
        },
      });
      return this.formatListingRow(saved);
    });
  }

  async updateWechatListing(
    tenant: TenantContext,
    id: string,
    input: {
      title?: string;
      listedPrice?: string;
      channels?: string[];
      highlights?: string | null;
      publishStatus?: 'PUBLISHED' | 'UNLISTED';
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.wechatHouseListing.findUnique({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源发房记录不存在');
      }
      await assertRoomOperationalInScope(tx, tenant, existing.roomId, '房源发房记录不存在');
      const prevLogs = Array.isArray(existing.promoLogs) ? (existing.promoLogs as Array<Record<string, unknown>>) : [];
      const nextLog = {
        id: `log-${randomUUID().slice(0, 8)}`,
        action: input.publishStatus ?? 'UPDATE',
        channels: input.channels ?? existing.channels,
        price: input.listedPrice ?? toMoneyStr(existing.listedPrice),
        actorName: tenant.displayName,
        createdAt: new Date().toISOString(),
      };
      const now = new Date();
      const updated = await tx.wechatHouseListing.update({
        where: { id },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.listedPrice !== undefined ? { listedPrice: input.listedPrice } : {}),
          ...(input.channels !== undefined ? { channels: input.channels as Prisma.InputJsonValue } : {}),
          ...(input.highlights !== undefined ? { highlights: input.highlights } : {}),
          ...(input.publishStatus !== undefined
            ? {
                publishStatus: input.publishStatus,
                publishedAt: input.publishStatus === 'PUBLISHED' ? now : existing.publishedAt,
                unlistedAt: input.publishStatus === 'UNLISTED' ? now : null,
              }
            : {}),
          promoLogs: [nextLog, ...prevLogs].slice(0, 30) as Prisma.InputJsonValue,
        },
        include: {
          store: { select: { storeName: true } },
          room: {
            select: {
              houseCode: true,
              roomNumber: true,
              businessType: true,
              leaseState: true,
              pricingAmount: true,
              insideAreaSqm: true,
              orientation: true,
              housing: { select: { doorNumber: true, community: { select: { communityName: true, address: true } } } },
            },
          },
        },
      });
      return this.formatListingRow(updated);
    });
  }

  async deleteWechatListing(tenant: TenantContext, id: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.wechatHouseListing.findUnique({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源发房记录不存在');
      }
      await assertRoomOperationalInScope(tx, tenant, existing.roomId, '房源发房记录不存在');
      await tx.wechatHouseListing.delete({ where: { id } });
    });
  }

  // ============================================================================
  // HR Overview & 3-Split Payroll Engine
  // ============================================================================
  async getHrOverview(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const members = await tx.companyMember.findMany({
        include: {
          store: { select: { storeName: true } },
          position: { select: { roleName: true, dataRange: true } },
        },
        orderBy: [{ employmentStatus: 'asc' }, { createdAt: 'asc' }],
      });

      const statusCounts = { ACTIVE: 0, PROBATION: 0, RESIGNED: 0, TRANSFERRED: 0 };
      const byStore = new Map<string, number>();
      for (const m of members) {
        statusCounts[m.employmentStatus] = (statusCounts[m.employmentStatus] ?? 0) + 1;
        if (m.employmentStatus === 'ACTIVE' || m.employmentStatus === 'PROBATION') {
          byStore.set(m.store.storeName, (byStore.get(m.store.storeName) ?? 0) + 1);
        }
      }

      return {
        totalMembers: members.length,
        statusCounts,
        byStore: Array.from(byStore.entries()).map(([storeName, activeCount]) => ({ storeName, activeCount })),
        members: members.map((m) => ({
          id: m.id,
          userNumber: m.userNumber,
          displayName: m.displayName,
          storeId: m.storeId,
          storeName: m.store.storeName,
          positionName: m.position.roleName,
          dataRange: m.position.dataRange,
          employmentStatus: m.employmentStatus,
          joinedAt: (m.hireDate ?? m.createdAt).toISOString().slice(0, 10),
        })),
      };
    });
  }

  async listPayrolls(companyId: string, salaryMonth?: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const rows = await tx.hrPayrollBatch.findMany({
        where: salaryMonth ? { salaryMonth } : {},
        include: {
          member: {
            select: {
              displayName: true,
              userNumber: true,
              store: { select: { storeName: true } },
              position: { select: { roleName: true } },
            },
          },
        },
        orderBy: [{ salaryMonth: 'desc' }, { createdAt: 'desc' }],
      });

      return rows.map((p) => ({
        id: p.id,
        memberId: p.memberId,
        displayName: p.member.displayName,
        userNumber: p.member.userNumber,
        storeName: p.member.store.storeName,
        positionName: p.member.position.roleName,
        salaryMonth: p.salaryMonth,
        baseSalary: toMoneyStr(p.baseSalary),
        commissionPay: toMoneyStr(p.commissionPay),
        deductAmount: toMoneyStr(p.deductAmount),
        insuranceAmount: toMoneyStr(p.insuranceAmount),
        taxAmount: toMoneyStr(p.taxAmount),
        netPayAmount: toMoneyStr(p.netPayAmount),
        payoutSplits: p.payoutSplits,
        auditStatus: p.auditStatus,
        reviewStatus: p.reviewStatus,
      }));
    });
  }

  async createPayrollBatch(
    companyId: string,
    input: {
      memberId: string;
      salaryMonth: string;
      baseSalary: string;
      commissionPay: string;
      deductAmount: string;
      insuranceAmount: string;
      taxAmount: string;
      payoutSplits: Array<{ batchNo: number; ratioPct: number; amount: string; debtDeduct: string; payDate: string }>;
    },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const gross = addMoney(input.baseSalary, input.commissionPay);
      const deductions = addMoney(addMoney(input.deductAmount, input.insuranceAmount), input.taxAmount);
      const netPayAmount = subMoney(gross, deductions);

      const splits =
        input.payoutSplits.length > 0
          ? input.payoutSplits
          : [{ batchNo: 1, ratioPct: 100, amount: netPayAmount, debtDeduct: '0.00', payDate: `${input.salaryMonth}-15` }];

      const saved = await tx.hrPayrollBatch.upsert({
        where: { companyId_memberId_salaryMonth: { companyId, memberId: input.memberId, salaryMonth: input.salaryMonth } },
        create: {
          companyId,
          memberId: input.memberId,
          salaryMonth: input.salaryMonth,
          baseSalary: input.baseSalary,
          commissionPay: input.commissionPay,
          deductAmount: input.deductAmount,
          insuranceAmount: input.insuranceAmount,
          taxAmount: input.taxAmount,
          netPayAmount,
          payoutSplits: splits as Prisma.InputJsonValue,
        },
        update: {
          baseSalary: input.baseSalary,
          commissionPay: input.commissionPay,
          deductAmount: input.deductAmount,
          insuranceAmount: input.insuranceAmount,
          taxAmount: input.taxAmount,
          netPayAmount,
          payoutSplits: splits as Prisma.InputJsonValue,
        },
      });
      return { id: saved.id, salaryMonth: saved.salaryMonth, netPayAmount: toMoneyStr(saved.netPayAmount) };
    });
  }

  async auditPayrollBatch(companyId: string, id: string, stage: 'AUDIT' | 'REVIEW', decision: 'APPROVED' | 'REJECTED') {
    return this.prisma.withTenant(companyId, async (tx) => {
      const existing = await tx.hrPayrollBatch.findUnique({ where: { id } });
      if (!existing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Payroll batch not found');
      if (stage === 'REVIEW' && existing.auditStatus !== 'APPROVED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '薪资批次需先完成初审 (AUDIT) 后方可进入复核 (REVIEW)',
        );
      }
      return tx.hrPayrollBatch.update({
        where: { id },
        data: stage === 'AUDIT' ? { auditStatus: decision } : { reviewStatus: decision },
      });
    });
  }

  private async loadAttendancePolicy(tx: Prisma.TransactionClient, companyId: string): Promise<AttendanceRulePolicy> {
    const row = await tx.businessRuleConfig.findUnique({
      where: {
        companyId_scopeType_scopeId_ruleDomain_ruleKey: {
          companyId,
          scopeType: 'COMPANY',
          scopeId: companyId,
          ruleDomain: 'HR_ATTENDANCE',
          ruleKey: 'attendance_policy',
        },
      },
    });
    const raw = (row?.rulePayload as Partial<AttendanceRulePolicy> | null) ?? null;
    return {
      workStartTime: raw?.workStartTime || DEFAULT_ATTENDANCE_POLICY.workStartTime,
      workEndTime: raw?.workEndTime || DEFAULT_ATTENDANCE_POLICY.workEndTime,
      graceMinutes: typeof raw?.graceMinutes === 'number' ? raw.graceMinutes : DEFAULT_ATTENDANCE_POLICY.graceMinutes,
      allowAppGps: raw?.allowAppGps ?? DEFAULT_ATTENDANCE_POLICY.allowAppGps,
      allowQrScan: raw?.allowQrScan ?? DEFAULT_ATTENDANCE_POLICY.allowQrScan,
      allowFieldCheckin: raw?.allowFieldCheckin ?? DEFAULT_ATTENDANCE_POLICY.allowFieldCheckin,
    };
  }

  private formatAttendanceRow(r: {
    id: string;
    memberId: string;
    storeId: string;
    workDate: Date;
    clockInAt: Date | null;
    clockOutAt: Date | null;
    clockInMode: string;
    clockInLocation: string | null;
    clockOutLocation: string | null;
    status: string;
    lateMinutes: number;
    workHours: Prisma.Decimal;
    remark: string | null;
    member: { displayName: string; userNumber: string; position: { roleName: string } };
    store: { storeName: string };
  }) {
    return {
      id: r.id,
      memberId: r.memberId,
      displayName: r.member.displayName,
      userNumber: r.member.userNumber,
      positionName: r.member.position.roleName,
      storeId: r.storeId,
      storeName: r.store.storeName,
      workDate: r.workDate.toISOString().slice(0, 10),
      clockInAt: r.clockInAt ? r.clockInAt.toISOString() : null,
      clockOutAt: r.clockOutAt ? r.clockOutAt.toISOString() : null,
      clockInMode: r.clockInMode,
      clockInLocation: r.clockInLocation,
      clockOutLocation: r.clockOutLocation,
      status: r.status,
      lateMinutes: r.lateMinutes,
      workHours: toMoneyStr(r.workHours),
      remark: r.remark,
    };
  }

  async getAttendanceRules(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => this.loadAttendancePolicy(tx, companyId));
  }

  async upsertAttendanceRules(tenant: TenantContext, input: AttendanceRulePolicy) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const saved = await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'HR_ATTENDANCE',
            ruleKey: 'attendance_policy',
          },
        },
        create: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'HR_ATTENDANCE',
          ruleKey: 'attendance_policy',
          rulePayload: input as unknown as Prisma.InputJsonValue,
        },
        update: {
          rulePayload: input as unknown as Prisma.InputJsonValue,
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'BusinessRuleConfig',
        entityId: saved.id,
        actionCode: 'HR_ATTENDANCE_POLICY_UPDATED',
        actorMemberId: tenant.memberId,
        afterState: input,
      });
      return saved.rulePayload as unknown as AttendanceRulePolicy;
    });
  }

  async getAttendanceDashboard(
    companyId: string,
    filters: { month?: string; storeId?: string; memberId?: string; status?: string },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const now = new Date();
      const todayStr = toShanghaiDateStr(now);
      const month = filters.month && /^\d{4}-\d{2}$/.test(filters.month) ? filters.month : todayStr.slice(0, 7);
      const [yr, mo] = month.split('-').map(Number);
      const monthStart = new Date(Date.UTC(yr, mo - 1, 1));
      const nextMonthStart = new Date(Date.UTC(yr, mo, 1));

      const [rules, members, rows] = await Promise.all([
        this.loadAttendancePolicy(tx, companyId),
        tx.companyMember.findMany({
          where: {
            employmentStatus: { in: ['ACTIVE', 'PROBATION'] },
            ...(filters.storeId ? { storeId: filters.storeId } : {}),
            ...(filters.memberId ? { id: filters.memberId } : {}),
          },
          include: {
            store: { select: { storeName: true } },
            position: { select: { roleName: true } },
          },
          orderBy: { createdAt: 'asc' },
        }),
        tx.hrAttendanceRecord.findMany({
          where: {
            workDate: { gte: monthStart, lt: nextMonthStart },
            ...(filters.storeId ? { storeId: filters.storeId } : {}),
            ...(filters.memberId ? { memberId: filters.memberId } : {}),
            ...(filters.status ? { status: filters.status } : {}),
          },
          include: {
            member: { select: { displayName: true, userNumber: true, position: { select: { roleName: true } } } },
            store: { select: { storeName: true } },
          },
          orderBy: [{ workDate: 'desc' }, { createdAt: 'desc' }],
        }),
      ]);

      const todayRecords = await tx.hrAttendanceRecord.findMany({
        where: {
          workDate: new Date(`${todayStr}T00:00:00.000Z`),
          ...(filters.storeId ? { storeId: filters.storeId } : {}),
        },
        select: { memberId: true, clockInAt: true, status: true },
      });

      const clockedSet = new Set(todayRecords.filter((r) => r.clockInAt !== null).map((r) => r.memberId));
      const summaryMap = new Map<
        string,
        {
          memberId: string;
          displayName: string;
          userNumber: string;
          storeName: string;
          positionName: string;
          attendanceDays: number;
          normalDays: number;
          lateDays: number;
          earlyLeaveDays: number;
          fieldWorkDays: number;
          totalWorkHours: number;
        }
      >();

      for (const m of members) {
        summaryMap.set(m.id, {
          memberId: m.id,
          displayName: m.displayName,
          userNumber: m.userNumber,
          storeName: m.store.storeName,
          positionName: m.position.roleName,
          attendanceDays: 0,
          normalDays: 0,
          lateDays: 0,
          earlyLeaveDays: 0,
          fieldWorkDays: 0,
          totalWorkHours: 0,
        });
      }

      for (const r of rows) {
        const s = summaryMap.get(r.memberId);
        if (!s) continue;
        s.attendanceDays += 1;
        if (r.status === 'NORMAL') s.normalDays += 1;
        else if (r.status === 'LATE') s.lateDays += 1;
        else if (r.status === 'EARLY_LEAVE') s.earlyLeaveDays += 1;
        else if (r.status === 'FIELD_WORK') s.fieldWorkDays += 1;
        s.totalWorkHours = Number((s.totalWorkHours + Number(r.workHours)).toFixed(2));
      }

      return {
        month,
        rules,
        todayOverview: {
          totalStaff: members.length,
          clockedInToday: clockedSet.size,
          lateToday: todayRecords.filter((r) => r.status === 'LATE').length,
          fieldWorkToday: todayRecords.filter((r) => r.status === 'FIELD_WORK').length,
          absentToday: Math.max(0, members.length - clockedSet.size),
        },
        monthlySummary: Array.from(summaryMap.values()),
        records: rows.map((r) => this.formatAttendanceRow(r)),
      };
    });
  }

  async clockAttendance(
    tenant: TenantContext,
    input: {
      action: 'CLOCK_IN' | 'CLOCK_OUT';
      memberId?: string;
      workDate?: string;
      clockInMode: string;
      location?: string;
      remark?: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const targetMemberId = input.memberId ?? tenant.memberId;
      const member = await tx.companyMember.findFirst({
        where: { id: targetMemberId },
        select: { id: true, storeId: true },
      });
      if (!member) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标员工不存在');
      }

      const now = new Date();
      const workDateStr = input.workDate ?? toShanghaiDateStr(now);
      const workDate = new Date(`${workDateStr}T00:00:00.000Z`);
      const policy = await this.loadAttendancePolicy(tx, tenant.companyId);

      const existing = await tx.hrAttendanceRecord.findUnique({
        where: {
          companyId_memberId_workDate: {
            companyId: tenant.companyId,
            memberId: member.id,
            workDate,
          },
        },
      });

      const isField = Boolean(input.location?.includes('外勤'));
      let status = existing?.status ?? 'NORMAL';
      let lateMinutes = existing?.lateMinutes ?? 0;
      let workHours = existing ? toMoneyStr(existing.workHours) : '0.00';

      if (input.action === 'CLOCK_IN') {
        const startAt = parseShanghaiBoundary(workDateStr, policy.workStartTime);
        const graceDeadline = new Date(startAt.getTime() + policy.graceMinutes * 60_000);
        if (isField) {
          status = 'FIELD_WORK';
          lateMinutes = 0;
        } else if (now.getTime() > graceDeadline.getTime()) {
          lateMinutes = Math.max(1, Math.round((now.getTime() - startAt.getTime()) / 60_000));
          status = 'LATE';
        } else {
          lateMinutes = 0;
          status = 'NORMAL';
        }
      } else {
        const endAt = parseShanghaiBoundary(workDateStr, policy.workEndTime);
        if (existing?.clockInAt) {
          const hrs = Math.max(0, (now.getTime() - existing.clockInAt.getTime()) / 3600_000);
          workHours = hrs.toFixed(2);
        }
        if (status !== 'FIELD_WORK' && now.getTime() < endAt.getTime() && status === 'NORMAL') {
          status = 'EARLY_LEAVE';
        }
      }

      const saved = await tx.hrAttendanceRecord.upsert({
        where: {
          companyId_memberId_workDate: {
            companyId: tenant.companyId,
            memberId: member.id,
            workDate,
          },
        },
        create: {
          companyId: tenant.companyId,
          memberId: member.id,
          storeId: member.storeId,
          workDate,
          clockInAt: input.action === 'CLOCK_IN' ? now : null,
          clockOutAt: input.action === 'CLOCK_OUT' ? now : null,
          clockInMode: input.clockInMode,
          clockInLocation: input.action === 'CLOCK_IN' ? input.location ?? '门店考勤打卡' : null,
          clockOutLocation: input.action === 'CLOCK_OUT' ? input.location ?? '门店考勤打卡' : null,
          status,
          lateMinutes,
          workHours,
          remark: input.remark ?? null,
        },
        update: {
          ...(input.action === 'CLOCK_IN'
            ? {
                clockInAt: existing?.clockInAt ?? now,
                clockInMode: input.clockInMode,
                clockInLocation: input.location ?? existing?.clockInLocation ?? '门店考勤打卡',
              }
            : {
                clockOutAt: now,
                clockOutLocation: input.location ?? '门店考勤打卡',
              }),
          status,
          lateMinutes,
          workHours,
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
        include: {
          member: { select: { displayName: true, userNumber: true, position: { select: { roleName: true } } } },
          store: { select: { storeName: true } },
        },
      });

      return this.formatAttendanceRow(saved);
    });
  }

  async updateAttendanceRecord(
    companyId: string,
    id: string,
    input: {
      status?: string;
      lateMinutes?: number;
      workHours?: string;
      clockInAt?: string | null;
      clockOutAt?: string | null;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const existing = await tx.hrAttendanceRecord.findUnique({ where: { id } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '考勤记录不存在');
      }
      const nextClockIn = input.clockInAt === undefined ? existing.clockInAt : input.clockInAt ? new Date(input.clockInAt) : null;
      const nextClockOut = input.clockOutAt === undefined ? existing.clockOutAt : input.clockOutAt ? new Date(input.clockOutAt) : null;
      let computedWorkHours = input.workHours;
      if (computedWorkHours === undefined && nextClockIn && nextClockOut) {
        computedWorkHours = Math.max(0, (nextClockOut.getTime() - nextClockIn.getTime()) / 3600_000).toFixed(2);
      }

      const updated = await tx.hrAttendanceRecord.update({
        where: { id },
        data: {
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.lateMinutes !== undefined ? { lateMinutes: input.lateMinutes } : {}),
          ...(computedWorkHours !== undefined ? { workHours: computedWorkHours } : {}),
          ...(input.clockInAt !== undefined ? { clockInAt: nextClockIn } : {}),
          ...(input.clockOutAt !== undefined ? { clockOutAt: nextClockOut } : {}),
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
        include: {
          member: { select: { displayName: true, userNumber: true, position: { select: { roleName: true } } } },
          store: { select: { storeName: true } },
        },
      });
      return this.formatAttendanceRow(updated);
    });
  }

  // ============================================================================
  // QFT Boss Dashboard & 4 Analytics Reports
  // ============================================================================
  async getDashboardData(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const roomWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
      const rooms = await tx.room.findMany({
        where: roomWhere,
        select: { id: true, businessType: true, leaseState: true, isFrozen: true, isDirty: true, isConfiguring: true, createdAt: true, pricingAmount: true },
      });
      const vacNow = new Date();
      const vacantSinceMap = await loadRoomVacantSinceMap(tx, rooms);

      const byBusinessType = {
        JOINT: { total: 0, leased: 0, vacant: 0, reserved: 0 },
        WHOLE: { total: 0, leased: 0, vacant: 0, reserved: 0 },
        CENTRALIZED: { total: 0, leased: 0, vacant: 0, reserved: 0 },
      };
      const vacancyBuckets = { d0_7: 0, d8_15: 0, d16_30: 0, d30plus: 0 };
      let leasedRooms = 0;
      let vacantRooms = 0;
      let reservedRooms = 0;
      let expiredRooms = 0;
      let expectedMonthlyRentTotal = '0.00';

      for (const r of rooms) {
        expectedMonthlyRentTotal = addMoney(expectedMonthlyRentTotal, r.pricingAmount);
        if (r.leaseState === 'LEASED') leasedRooms += 1;
        if (r.leaseState === 'RESERVED') reservedRooms += 1;
        if (r.leaseState === 'EXPIRED') expiredRooms += 1;
        if (r.leaseState === 'VACANT') {
          vacantRooms += 1;
          const derivedVacantDays = deriveRoomVacantDays(r, vacantSinceMap, vacNow);
          if (derivedVacantDays !== null) {
            if (derivedVacantDays <= 7) vacancyBuckets.d0_7 += 1;
            else if (derivedVacantDays <= 15) vacancyBuckets.d8_15 += 1;
            else if (derivedVacantDays <= 30) vacancyBuckets.d16_30 += 1;
            else vacancyBuckets.d30plus += 1;
          }
        }
        const b = byBusinessType[r.businessType];
        if (b) {
          b.total += 1;
          if (r.leaseState === 'LEASED') b.leased += 1;
          if (r.leaseState === 'VACANT') b.vacant += 1;
          if (r.leaseState === 'RESERVED') b.reserved += 1;
        }
      }

      const unrestricted = isUnrestrictedScope(tenant);
      const allowedStores = resolveAllowedStoreIds(tenant);
      const storeFilter = allowedStores
        ? allowedStores.length === 1
          ? allowedStores[0]
          : { in: allowedStores }
        : undefined;

      const [contracts, bills, devices, workOrders, approvals, alerts, reserveHousings, reserveCustomers] = await Promise.all([
        tx.contractTreaty.findMany({
          where: {
            deletedAt: null,
            rentType: 'TENANT_RECEIVABLE',
            ...(!unrestricted ? { room: roomWhere } : {}),
          },
          select: { contractStatus: true, contractEnd: true },
        }),
        tx.financeBill.findMany({
          where: { AND: [buildFinanceBillScopeWhere(tenant), { billStatus: { not: 'CANCELLED' } }] },
          select: { tradeDirection: true, billStatus: true, debtAmount: true, realAmount: true, isOverdue: true, overdueDays: true },
        }),
        tx.smartDevice.findMany({
          where: unrestricted
            ? {}
            : {
                OR: [
                  ...(storeFilter ? [{ storeId: storeFilter }] : []),
                  { room: buildPrimaryRoomOperationalScopeWhere(tenant) },
                  { housing: buildPrimaryHousingOperationalScopeWhere(tenant) },
                ],
              },
          select: { onlineState: true, relayState: true, lowBatteryFlag: true, abnormalCode: true },
        }),
        tx.repairWorkOrder.findMany({
          where: this.buildWorkOrderScopeWhere(tenant),
          select: { orderStatus: true, creditPostStatus: true },
        }),
        tx.approvalInstance.count({
          where: unrestricted
            ? { auditStatus: { in: ['PENDING', 'IN_REVIEW'] } }
            : {
                auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
                OR: [...(storeFilter ? [{ storeId: storeFilter }] : []), { applicantMemberId: tenant.memberId }],
              },
        }),
        tx.auditTodoAlert.count({
          where: unrestricted ? { isAcknowledged: false } : { isAcknowledged: false, targetMemberId: tenant.memberId },
        }),
        tx.reserveHousing.count({
          where: {
            deletedAt: null,
            auditStatus: 'PENDING',
            ...(!unrestricted && storeFilter ? { storeId: storeFilter } : {}),
          },
        }),
        tx.reserveCustomer.count({
          where: {
            deletedAt: null,
            clientState: 'FOLLOWING',
            ...(!unrestricted && storeFilter ? { storeId: storeFilter } : {}),
          },
        }),
      ]);

      const now = Date.now();
      const in30Days = now + 30 * 86400000;
      const contractSummary = {
        total: contracts.length,
        active: contracts.filter((c) => c.contractStatus === 'ACTIVE').length,
        toBeSigned: contracts.filter((c) => c.contractStatus === 'TO_BE_SIGNED').length,
        willExpireIn30Days: contracts.filter((c) => c.contractStatus === 'ACTIVE' && c.contractEnd.getTime() <= in30Days && c.contractEnd.getTime() >= now).length,
      };

      let openReceivableDebt = '0.00';
      let openPayableDebt = '0.00';
      let settledReceivable = '0.00';
      const overdueBuckets = { d1_3: 0, d4_7: 0, d8_15: 0, d15plus: 0, totalOverdue: 0 };

      for (const b of bills) {
        if (b.tradeDirection === 'RECEIVABLE') {
          openReceivableDebt = addMoney(openReceivableDebt, b.debtAmount);
          settledReceivable = addMoney(settledReceivable, b.realAmount);
          if ((b.isOverdue || b.overdueDays > 0) && b.billStatus !== 'SETTLED') {
            overdueBuckets.totalOverdue += 1;
            if (b.overdueDays <= 3) overdueBuckets.d1_3 += 1;
            else if (b.overdueDays <= 7) overdueBuckets.d4_7 += 1;
            else if (b.overdueDays <= 15) overdueBuckets.d8_15 += 1;
            else overdueBuckets.d15plus += 1;
          }
        } else {
          openPayableDebt = addMoney(openPayableDebt, b.debtAmount);
        }
      }

      return {
        roomOverview: {
          totalRooms: rooms.length,
          leasedRooms,
          vacantRooms,
          reservedRooms,
          expiredRooms,
          occupancyRate: rooms.length > 0 ? Number(((leasedRooms / rooms.length) * 100).toFixed(1)) : 0,
          expectedMonthlyRentTotal,
          byBusinessType,
          vacancyBuckets,
        },
        contractSummary,
        financeSummary: { openReceivableDebt, openPayableDebt, settledReceivable, overdueBuckets },
        iotSummary: {
          total: devices.length,
          onlineTotal: devices.filter((d) => d.onlineState === 1).length,
          offlineTotal: devices.filter((d) => d.onlineState === 0).length,
          offTotal: devices.filter((d) => d.relayState === 0).length,
          lowBatteryTotal: devices.filter((d) => d.lowBatteryFlag).length,
        },
        operationsSummary: {
          openWorkOrders: workOrders.filter((w) => w.orderStatus !== 'CLOSED_ARCHIVED' && w.orderStatus !== 'CANCELLED').length,
          unpostedWorkOrders: workOrders.filter((w) => w.creditPostStatus === 'UNPOSTED').length,
          pendingApprovals: approvals,
          unackedAlerts: alerts,
          reserveHousingsPending: reserveHousings,
          reserveCustomersFollowing: reserveCustomers,
        },
      };
    });
  }

  async getReportsSummary(
    tenant: TenantContext,
    filters?: {
      startDate?: string;
      endDate?: string;
      storeId?: string;
      businessType?: string;
      salesmanMemberId?: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const startDt = filters?.startDate ? new Date(`${filters.startDate}T00:00:00.000Z`) : null;
      const endDt = filters?.endDate ? new Date(`${filters.endDate}T23:59:59.999Z`) : null;
      // 账单、合同仍用原日历日；流水与代付用同一日序号换算上海零点，次日零点不含。
      const timestampRange = startDt || endDt ? {
        ...(startDt && { gte: shanghaiDayStartUtc(Math.floor(startDt.getTime() / 86_400_000)) }),
        ...(endDt && { lt: shanghaiNextDayStartUtc(Math.floor(endDt.getTime() / 86_400_000)) }),
      } : null;
      const unrestricted = isUnrestrictedScope(tenant);
      const allowedStores = resolveAllowedStoreIds(tenant);
      const storeFilter = allowedStores
        ? allowedStores.length === 1
          ? allowedStores[0]
          : { in: allowedStores }
        : undefined;

      const [stores, rooms, contracts, members, billsRaw, flows, payouts] = await Promise.all([
        tx.storeFront.findMany({
          where: { deletedAt: null, ...(!unrestricted && storeFilter ? { id: storeFilter } : {}) },
          select: { id: true, storeName: true },
          orderBy: { storeName: 'asc' },
        }),
        tx.room.findMany({
          where: {
            AND: [
              buildPrimaryRoomOperationalScopeWhere(tenant),
              ...(filters?.storeId ? [{ storeId: filters.storeId }] : []),
              ...(filters?.businessType ? [{ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter }] : []),
              ...(filters?.salesmanMemberId ? [{ salesmanMemberId: filters.salesmanMemberId }] : []),
            ],
          },
          select: { storeId: true, businessType: true, leaseState: true, pricingAmount: true },
        }),
        tx.contractTreaty.findMany({
          where: {
            AND: [
              buildContractOperationalScopeWhere(tenant),
              ...(filters?.storeId ? [{ storeId: filters.storeId }] : []),
              ...(filters?.businessType ? [{ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter }] : []),
              ...(filters?.salesmanMemberId ? [{ salesmanMemberId: filters.salesmanMemberId }] : []),
              ...(startDt ? [{ contractEnd: { gte: startDt } }] : []),
              ...(endDt ? [{ contractStart: { lte: endDt } }] : []),
            ],
          },
          select: {
            id: true,
            contractNo: true,
            rentType: true,
            businessType: true,
            contractStatus: true,
            counterpartyNameSnapshot: true,
            propertyAddressSnapshot: true,
            salesmanMemberId: true,
            rentPrice: true,
            checkoutAt: true,
            checkoutTypeCode: true,
          },
        }),
        tx.companyMember.findMany({
          where: {
            employmentStatus: { in: ['ACTIVE', 'PROBATION'] },
            ...(!unrestricted && storeFilter ? { storeId: storeFilter } : {}),
          },
          select: { id: true, displayName: true, store: { select: { storeName: true } } },
          orderBy: { createdAt: 'asc' },
        }),
        tx.financeBill.findMany({
          where: {
            AND: [
              buildFinanceBillScopeWhere(tenant),
              { billStatus: { not: 'CANCELLED' } },
              ...(filters?.storeId ? [{ storeId: filters.storeId }] : []),
              ...(filters?.salesmanMemberId ? [{ salesmanMemberId: filters.salesmanMemberId }] : []),
              ...(startDt || endDt
                ? [
                    {
                      tradeDate: {
                        ...(startDt ? { gte: startDt } : {}),
                        ...(endDt ? { lte: endDt } : {}),
                      },
                    },
                  ]
                : []),
            ],
          },
          select: {
            id: true,
            tradeDirection: true,
            sourceType: true,
            billTerm: true,
            salesmanMemberId: true,
            butlerMemberId: true,
            housing: { select: { businessType: true } },
            items: { select: { level2Code: true, remark: true, feeSubject: { select: { subjectName: true } } } },
            receivableAmount: true,
            realAmount: true,
            debtAmount: true,
            room: { select: { businessType: true } },
            contract: { select: { businessType: true } },
          },
        }),
        tx.financeFlowRecord.count({
          where: {
            AND: [
              buildFinanceFlowScopeWhere(tenant),
              { isReversed: false },
              ...(filters?.storeId ? [{ storeId: filters.storeId }] : []),
              ...(timestampRange ? [{ transactionAt: timestampRange }] : []),
            ],
          },
        }),
        tx.entrustPayoutOrder.findMany({
          where: {
            AND: [
              buildEntrustPayoutScopeWhere(tenant),
              { orderStatus: 'SUCCESS' },
              ...(filters?.storeId ? [{ storeId: filters.storeId }] : []),
              ...(timestampRange ? [{ createdAt: timestampRange }] : []),
            ],
          },
          select: { finalNetAmount: true, platformFee: true, channelFee: true },
        }),
      ]);

      const bills = filters?.businessType
        ? billsRaw.filter((b) => {
            const bt = b.contract?.businessType ?? b.room?.businessType;
            return !bt || bt === filters.businessType;
          })
        : billsRaw;

      const storeMap = new Map(stores.map((s) => [s.id, s.storeName]));
      const opGroup = new Map<string, { storeName: string; businessType: string; totalRooms: number; leasedRooms: number; vacantRooms: number; monthlyRentTotal: string }>();

      for (const r of rooms) {
        const sName = storeMap.get(r.storeId) ?? '未知门店';
        const key = `${r.storeId}:${r.businessType}`;
        const cur = opGroup.get(key) ?? { storeName: sName, businessType: r.businessType, totalRooms: 0, leasedRooms: 0, vacantRooms: 0, monthlyRentTotal: '0.00' };
        cur.totalRooms += 1;
        if (r.leaseState === 'LEASED') cur.leasedRooms += 1;
        if (r.leaseState === 'VACANT') cur.vacantRooms += 1;
        cur.monthlyRentTotal = addMoney(cur.monthlyRentTotal, r.pricingAmount);
        opGroup.set(key, cur);
      }

      const memberMap = new Map(members.map((m) => [m.id, { displayName: m.displayName, storeName: m.store.storeName }]));
      const perfMap = new Map<string, { salesmanName: string; storeName: string; tenantDeals: number; landlordDeals: number; activeMonthlyVolume: string }>();

      for (const c of contracts) {
        if (!c.salesmanMemberId) continue;
        const mInfo = memberMap.get(c.salesmanMemberId);
        const cur = perfMap.get(c.salesmanMemberId) ?? {
          salesmanName: mInfo?.displayName ?? '未分配',
          storeName: mInfo?.storeName ?? '未知门店',
          tenantDeals: 0,
          landlordDeals: 0,
          activeMonthlyVolume: '0.00',
        };
        if (c.rentType === 'TENANT_RECEIVABLE') cur.tenantDeals += 1;
        else cur.landlordDeals += 1;
        if (c.contractStatus === 'ACTIVE') cur.activeMonthlyVolume = addMoney(cur.activeMonthlyVolume, c.rentPrice);
        perfMap.set(c.salesmanMemberId, cur);
      }

      const actor = await loadFinanceRedactionActor(tx, tenant);
      type BillAmounts = Pick<(typeof bills)[number], 'receivableAmount' | 'realAmount' | 'debtAmount'>;
      type BillContribution = { bill: BillAmounts; visible: boolean };
      const receivable: BillContribution[] = [];
      const payable: BillContribution[] = [];
      for (const bill of bills) {
        const side = bill.tradeDirection === 'RECEIVABLE' ? receivable : payable;
        side.push({ bill, visible: resolveFinanceBillAmountVisible(actor, tenant, bill) });
      }
      const sum = (side: BillContribution[], field: keyof BillAmounts) =>
        redactAggregate(side.map(({ bill, visible }) => ({ amount: bill[field], visible })));

      const visible = resolvePayoutAmountVisible(actor, tenant);
      const payoutNetTotal = redactAggregate(payouts.map(p => ({ amount: p.finalNetAmount, visible })));
      const payoutFeeTotal = redactAggregate(payouts.map(p => ({ amount: addMoney(p.platformFee, p.channelFee), visible })));

      const checkouts = contracts
        .filter((c) => c.contractStatus === 'SETTLED_CLOSED' || c.checkoutAt !== null)
        .filter((c) => {
          if (!c.checkoutAt) return true;
          if (startDt && c.checkoutAt < startDt) return false;
          if (endDt && c.checkoutAt > endDt) return false;
          return true;
        })
        .map((c) => ({
          id: c.id,
          contractNo: c.contractNo,
          rentType: c.rentType,
          counterpartyName: c.counterpartyNameSnapshot,
          propertyAddress: c.propertyAddressSnapshot,
          rentPrice: toMoneyStr(c.rentPrice),
          checkoutAt: c.checkoutAt?.toISOString().slice(0, 10) ?? null,
          checkoutTypeCode: c.checkoutTypeCode,
        }));

      return {
        filters: {
          startDate: filters?.startDate ?? null,
          endDate: filters?.endDate ?? null,
          storeId: filters?.storeId ?? null,
          businessType: filters?.businessType ?? null,
          salesmanMemberId: filters?.salesmanMemberId ?? null,
        },
        filterOptions: {
          stores,
          salesmen: members.map((m) => ({ id: m.id, displayName: m.displayName, storeName: m.store.storeName })),
        },
        operationByStore: Array.from(opGroup.values()).map((o) => ({
          ...o,
          occupancyRate: o.totalRooms > 0 ? Number(((o.leasedRooms / o.totalRooms) * 100).toFixed(1)) : 0,
        })),
        performanceBySalesman: Array.from(perfMap.values()),
        financeSummary: {
          receivableTotal: sum(receivable, 'receivableAmount'),
          receivableSettled: sum(receivable, 'realAmount'),
          receivableDebt: sum(receivable, 'debtAmount'),
          payableTotal: sum(payable, 'receivableAmount'),
          payableSettled: sum(payable, 'realAmount'),
          payableDebt: sum(payable, 'debtAmount'),
          validFlowCount: flows,
          payoutSuccessNetTotal: payoutNetTotal,
          payoutFeeTotal,
        },
        checkoutStats: {
          totalCheckouts: checkouts.length,
          recentCheckouts: checkouts,
        },
      };
    });
  }

  async getOperationAnalytics(
    tenant: TenantContext,
    filters: { storeId?: string; businessType?: string; keyword?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const unrestricted = isUnrestrictedScope(tenant);
      const allowedStores = resolveAllowedStoreIds(tenant);
      const storeFilter = allowedStores
        ? allowedStores.length === 1
          ? allowedStores[0]
          : { in: allowedStores }
        : undefined;

      const roomAnd: Prisma.RoomWhereInput[] = [buildPrimaryRoomOperationalScopeWhere(tenant)];
      if (filters.storeId) roomAnd.push({ storeId: filters.storeId });
      if (filters.businessType) roomAnd.push({ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter });

      const [stores, housings, rooms, contracts, bills] = await Promise.all([
        tx.storeFront.findMany({
          where: {
            deletedAt: null,
            ...(!unrestricted && storeFilter ? { id: storeFilter } : {}),
          },
          select: { id: true, storeName: true },
          orderBy: { storeName: 'asc' },
        }),
        tx.housing.findMany({
          where: {
            AND: [
              buildPrimaryHousingOperationalScopeWhere(tenant),
              ...(filters.storeId ? [{ storeId: filters.storeId }] : []),
              ...(filters.businessType ? [{ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter }] : []),
            ],
          },
          include: {
            store: { select: { storeName: true } },
            community: { select: { communityName: true } },
          },
        }),
        tx.room.findMany({
          where: { AND: roomAnd },
          include: {
            store: { select: { storeName: true } },
            housing: { select: { doorNumber: true, community: { select: { communityName: true } } } },
          },
        }),
        tx.contractTreaty.findMany({
          where: {
            AND: [
              buildContractOperationalScopeWhere(tenant),
              ...(filters.storeId ? [{ storeId: filters.storeId }] : []),
              ...(filters.businessType ? [{ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter }] : []),
            ],
          },
          select: {
            id: true,
            contractNo: true,
            rentType: true,
            businessType: true,
            contractStatus: true,
            storeId: true,
            housingId: true,
            roomId: true,
            counterpartyNameSnapshot: true,
            propertyAddressSnapshot: true,
            contractStart: true,
            contractEnd: true,
            rentPrice: true,
            depositMoney: true,
          },
        }),
        tx.financeBill.findMany({
          where: {
            AND: [
              buildFinanceBillScopeWhere(tenant),
              { billStatus: { not: 'CANCELLED' } },
              ...(filters.storeId ? [{ storeId: filters.storeId }] : []),
            ],
          },
          select: {
            id: true,
            storeId: true,
            contractId: true,
            roomId: true,
            sourceType: true,
            tradeDirection: true,
            billStatus: true,
            receivableAmount: true,
            realAmount: true,
            debtAmount: true,
          },
        }),
      ]);

      const kw = filters.keyword?.trim().toLowerCase();
      const filteredHousings = kw
        ? housings.filter((h) => `${h.houseCode} ${h.doorNumber} ${h.community.communityName} ${h.store.storeName}`.toLowerCase().includes(kw))
        : housings;
      const filteredRooms = kw
        ? rooms.filter((r) => `${r.houseCode} ${r.roomNumber} ${r.housing.doorNumber} ${r.housing.community.communityName} ${r.store.storeName}`.toLowerCase().includes(kw))
        : rooms;
      const filteredContracts = kw
        ? contracts.filter((c) => `${c.contractNo} ${c.counterpartyNameSnapshot} ${c.propertyAddressSnapshot}`.toLowerCase().includes(kw))
        : contracts;

      // 1. 负债统计 (Liability Statistics)
      const liabilityStoreMap = new Map<
        string,
        {
          storeId: string;
          storeName: string;
          activeTenantContracts: number;
          tenantDepositHeld: string;
          earnestHeld: string;
          payableDebt: string;
          landlordDepositPaid: string;
          netLiability: string;
        }
      >();
      const storeNameMap = new Map(stores.map((s) => [s.id, s.storeName]));
      const ensureLiabStore = (storeId: string) => {
        let row = liabilityStoreMap.get(storeId);
        if (!row) {
          row = {
            storeId,
            storeName: storeNameMap.get(storeId) ?? '未知门店',
            activeTenantContracts: 0,
            tenantDepositHeld: '0.00',
            earnestHeld: '0.00',
            payableDebt: '0.00',
            landlordDepositPaid: '0.00',
            netLiability: '0.00',
          };
          liabilityStoreMap.set(storeId, row);
        }
        return row;
      };

      for (const c of filteredContracts) {
        if (c.contractStatus !== 'ACTIVE') continue;
        const s = ensureLiabStore(c.storeId);
        if (c.rentType === 'TENANT_RECEIVABLE') {
          s.activeTenantContracts += 1;
          s.tenantDepositHeld = addMoney(s.tenantDepositHeld, c.depositMoney);
        } else {
          s.landlordDepositPaid = addMoney(s.landlordDepositPaid, c.depositMoney);
        }
      }
      for (const b of bills) {
        const s = ensureLiabStore(b.storeId);
        if (b.sourceType === 'DEPOSIT_EARNEST' && b.tradeDirection === 'RECEIVABLE') {
          s.earnestHeld = addMoney(s.earnestHeld, b.realAmount);
        }
        if (b.tradeDirection === 'PAYABLE') {
          s.payableDebt = addMoney(s.payableDebt, b.debtAmount);
        }
      }

      let tenantDepositHeldTotal = '0.00';
      let earnestHeldTotal = '0.00';
      let payableDebtTotal = '0.00';
      let landlordDepositPaidTotal = '0.00';
      for (const s of liabilityStoreMap.values()) {
        s.netLiability = subMoney(addMoney(addMoney(s.tenantDepositHeld, s.earnestHeld), s.payableDebt), s.landlordDepositPaid);
        tenantDepositHeldTotal = addMoney(tenantDepositHeldTotal, s.tenantDepositHeld);
        earnestHeldTotal = addMoney(earnestHeldTotal, s.earnestHeld);
        payableDebtTotal = addMoney(payableDebtTotal, s.payableDebt);
        landlordDepositPaidTotal = addMoney(landlordDepositPaidTotal, s.landlordDepositPaid);
      }

      // 2. 租差统计 (Rent Spread Analytics by Housing)
      const roomsByHousing = new Map<string, typeof rooms>();
      for (const r of rooms) {
        const list = roomsByHousing.get(r.housingId) ?? [];
        list.push(r);
        roomsByHousing.set(r.housingId, list);
      }
      const activeContractsByHousing = new Map<string, typeof contracts>();
      for (const c of contracts) {
        if (c.contractStatus !== 'ACTIVE') continue;
        const list = activeContractsByHousing.get(c.housingId) ?? [];
        list.push(c);
        activeContractsByHousing.set(c.housingId, list);
      }

      let totalLandlordCost = '0.00';
      let totalTenantRevenue = '0.00';
      let totalPotentialRevenue = '0.00';
      const rentSpreadItems = filteredHousings.map((h) => {
        const hRooms = roomsByHousing.get(h.id) ?? [];
        const hContracts = activeContractsByHousing.get(h.id) ?? [];
        let landlordCost = '0.00';
        let tenantRevenue = '0.00';
        let hasLandlordContract = false;
        for (const c of hContracts) {
          if (c.rentType === 'LANDLORD_PAYABLE') {
            hasLandlordContract = true;
            landlordCost = addMoney(landlordCost, c.rentPrice);
          } else {
            tenantRevenue = addMoney(tenantRevenue, c.rentPrice);
          }
        }
        if (!hasLandlordContract && h.ownerFloorPrice) {
          landlordCost = toMoneyStr(h.ownerFloorPrice);
        }
        let potentialRevenue = '0.00';
        let leasedCount = 0;
        for (const r of hRooms) {
          potentialRevenue = addMoney(potentialRevenue, r.pricingAmount);
          if (r.leaseState === 'LEASED') leasedCount += 1;
        }
        const monthlySpread = subMoney(tenantRevenue, landlordCost);
        const potentialSpread = subMoney(potentialRevenue, landlordCost);
        const revNum = Number(tenantRevenue);
        const grossMarginPct = revNum > 0 ? Number(((Number(monthlySpread) / revNum) * 100).toFixed(1)) : 0;

        totalLandlordCost = addMoney(totalLandlordCost, landlordCost);
        totalTenantRevenue = addMoney(totalTenantRevenue, tenantRevenue);
        totalPotentialRevenue = addMoney(totalPotentialRevenue, potentialRevenue);

        return {
          housingId: h.id,
          houseCode: h.houseCode,
          communityName: h.community.communityName,
          doorNumber: h.doorNumber,
          storeName: h.store.storeName,
          businessType: h.businessType,
          roomCount: hRooms.length,
          leasedCount,
          hasLandlordContract,
          landlordCost,
          tenantRevenue,
          potentialRevenue,
          monthlySpread,
          potentialSpread,
          grossMarginPct,
        };
      });

      const totalMonthlySpread = subMoney(totalTenantRevenue, totalLandlordCost);
      const totalRevNum = Number(totalTenantRevenue);

      // 3. 空置率统计 (Vacancy Analytics)
      const vacNow = new Date();
      const vacSinceMap = await loadRoomVacantSinceMap(tx, filteredRooms);
      const lossVisible = await loadVacancyLossVisibility(tx, tenant);
      const maskedStores = new Set<string>();
      const maskedBuckets = new Set<number>();
      const unknownStores = new Set<string>();
      const vacBucketList = [
        { key: 'd0_7', label: '0 - 7 天（新空置）', count: 0, monthlyRentLoss: '0.00' },
        { key: 'd8_15', label: '8 - 15 天（关注）', count: 0, monthlyRentLoss: '0.00' },
        { key: 'd16_30', label: '16 - 30 天（重点）', count: 0, monthlyRentLoss: '0.00' },
        { key: 'd30plus', label: '30 天以上（滞销）', count: 0, monthlyRentLoss: '0.00' },
      ];
      const vacStoreMap = new Map<
        string,
        {
          storeId: string;
          storeName: string;
          totalRooms: number;
          vacantRooms: number;
          vacantDaysSum: number;
          monthlyRentLoss: string;
        }
      >();
      let vacantCount = 0;
      let leasedCountAll = 0;
      let reservedCountAll = 0;
      let totalVacantDays = 0;
      let totalVacantMonthlyLoss = '0.00';
      let totalVacantEstimatedLoss = '0.00';
      const vacantRoomRows: Array<{
        roomId: string;
        houseCode: string;
        roomNumber: string;
        communityName: string;
        storeName: string;
        businessType: string;
        vacantDays: number | null;
        cumulativeVacantDays: number;
        pricingAmount: string;
        estimatedLoss: string;
      }> = [];

      for (const r of filteredRooms) {
        const vs = vacStoreMap.get(r.storeId) ?? {
          storeId: r.storeId,
          storeName: r.store.storeName,
          totalRooms: 0,
          vacantRooms: 0,
          vacantDaysSum: 0,
          monthlyRentLoss: '0.00',
        };
        vs.totalRooms += 1;
        if (r.leaseState === 'LEASED') leasedCountAll += 1;
        if (r.leaseState === 'RESERVED') reservedCountAll += 1;
        if (r.leaseState === 'VACANT') {
          const derivedVacantDays = deriveRoomVacantDays(r, vacSinceMap, vacNow);
          const visible = lossVisible(r);
          if (!visible) maskedStores.add(r.storeId);
          vacantCount += 1;
          vs.vacantRooms += 1;
          totalVacantMonthlyLoss = addMoney(totalVacantMonthlyLoss, r.pricingAmount);
          vs.monthlyRentLoss = addMoney(vs.monthlyRentLoss, r.pricingAmount);
          let estLoss: string | null = null;
          if (derivedVacantDays === null) {
            unknownStores.add(r.storeId);
          } else {
            totalVacantDays += derivedVacantDays;
            vs.vacantDaysSum += derivedVacantDays;
            estLoss = toMoneyStr(toDecimal(r.pricingAmount).div(30).mul(derivedVacantDays));
            totalVacantEstimatedLoss = addMoney(totalVacantEstimatedLoss, estLoss);
            const bIdx = derivedVacantDays <= 7 ? 0 : derivedVacantDays <= 15 ? 1 : derivedVacantDays <= 30 ? 2 : 3;
            if (!visible) maskedBuckets.add(bIdx);
            vacBucketList[bIdx].count += 1;
            vacBucketList[bIdx].monthlyRentLoss = addMoney(vacBucketList[bIdx].monthlyRentLoss, r.pricingAmount);
          }

          vacantRoomRows.push({
            roomId: r.id,
            houseCode: r.houseCode,
            roomNumber: r.roomNumber,
            communityName: r.housing.community.communityName,
            storeName: r.store.storeName,
            businessType: r.businessType,
            vacantDays: derivedVacantDays,
            cumulativeVacantDays: r.cumulativeVacantDays,
            pricingAmount: redactMoney(r.pricingAmount, visible)!,
            estimatedLoss: redactMoney(estLoss, visible) ?? '-',
          });
        }
        vacStoreMap.set(r.storeId, vs);
      }

      vacantRoomRows.sort((a, b) => (b.vacantDays ?? -1) - (a.vacantDays ?? -1) || Number(b.pricingAmount) - Number(a.pricingAmount));

      // 4. 剩余价值统计 (Contract Residual Value Analytics)
      const billDebtByContract = new Map<string, string>();
      for (const b of bills) {
        if (!b.contractId) continue;
        billDebtByContract.set(b.contractId, addMoney(billDebtByContract.get(b.contractId) ?? '0.00', b.debtAmount));
      }

      const todayStart = new Date(`${toShanghaiDateStr(new Date())}T00:00:00.000Z`);
      let tenantResidualTotal = '0.00';
      let landlordResidualCostTotal = '0.00';
      let tenantContractCount = 0;
      let landlordContractCount = 0;

      const residualContracts = filteredContracts
        .filter((c) => c.contractStatus === 'ACTIVE')
        .map((c) => {
          const remainingDays = Math.max(0, Math.ceil((c.contractEnd.getTime() - todayStart.getTime()) / 86400_000));
          const remainingValue = toMoneyStr(toDecimal(c.rentPrice).mul(remainingDays).div(30));
          if (c.rentType === 'TENANT_RECEIVABLE') {
            tenantContractCount += 1;
            tenantResidualTotal = addMoney(tenantResidualTotal, remainingValue);
          } else {
            landlordContractCount += 1;
            landlordResidualCostTotal = addMoney(landlordResidualCostTotal, remainingValue);
          }
          return {
            contractId: c.id,
            contractNo: c.contractNo,
            rentType: c.rentType,
            businessType: c.businessType,
            counterpartyName: c.counterpartyNameSnapshot,
            propertyAddress: c.propertyAddressSnapshot,
            rentPrice: toMoneyStr(c.rentPrice),
            contractStart: c.contractStart.toISOString().slice(0, 10),
            contractEnd: c.contractEnd.toISOString().slice(0, 10),
            remainingDays,
            remainingValue,
            unpaidBillDebt: billDebtByContract.get(c.id) ?? '0.00',
          };
        })
        .sort((a, b) => b.remainingDays - a.remainingDays);

      return {
        liability: {
          summary: {
            tenantDepositHeld: tenantDepositHeldTotal,
            earnestHeld: earnestHeldTotal,
            payableDebt: payableDebtTotal,
            landlordDepositPaid: landlordDepositPaidTotal,
            netLiability: subMoney(addMoney(addMoney(tenantDepositHeldTotal, earnestHeldTotal), payableDebtTotal), landlordDepositPaidTotal),
          },
          byStore: Array.from(liabilityStoreMap.values()),
        },
        rentSpread: {
          summary: {
            housingCount: rentSpreadItems.length,
            totalLandlordCost,
            totalTenantRevenue,
            totalPotentialRevenue,
            totalMonthlySpread,
            avgGrossMarginPct: totalRevNum > 0 ? Number(((Number(totalMonthlySpread) / totalRevNum) * 100).toFixed(1)) : 0,
          },
          items: rentSpreadItems,
        },
        vacancy: {
          summary: {
            totalRooms: filteredRooms.length,
            leasedRooms: leasedCountAll,
            vacantRooms: vacantCount,
            reservedRooms: reservedCountAll,
            vacancyRate: filteredRooms.length > 0 ? Number(((vacantCount / filteredRooms.length) * 100).toFixed(1)) : 0,
            avgVacantDays: unknownStores.size ? null : vacantCount > 0 ? Number((totalVacantDays / vacantCount).toFixed(1)) : 0,
            totalVacantMonthlyLoss: redactMoney(totalVacantMonthlyLoss, maskedStores.size === 0),
            totalVacantEstimatedLoss: redactMoney(unknownStores.size ? null : totalVacantEstimatedLoss, maskedStores.size === 0) ?? '-',
          },
          buckets: vacBucketList.map((b, i) => ({ ...b, monthlyRentLoss: redactMoney(b.monthlyRentLoss, !maskedBuckets.has(i)) })),
          byStore: Array.from(vacStoreMap.values()).map((s) => ({
            storeId: s.storeId,
            storeName: s.storeName,
            totalRooms: s.totalRooms,
            vacantRooms: s.vacantRooms,
            vacancyRate: s.totalRooms > 0 ? Number(((s.vacantRooms / s.totalRooms) * 100).toFixed(1)) : 0,
            avgVacantDays: unknownStores.has(s.storeId) ? null : s.vacantRooms > 0 ? Number((s.vacantDaysSum / s.vacantRooms).toFixed(1)) : 0,
            monthlyRentLoss: redactMoney(s.monthlyRentLoss, !maskedStores.has(s.storeId)),
          })),
          topVacantRooms: vacantRoomRows,
        },
        residualValue: {
          summary: {
            activeContractCount: residualContracts.length,
            tenantContractCount,
            landlordContractCount,
            tenantResidualTotal,
            landlordResidualCostTotal,
            netResidualValue: subMoney(tenantResidualTotal, landlordResidualCostTotal),
          },
          contracts: residualContracts,
        },
      };
    });
  }
}

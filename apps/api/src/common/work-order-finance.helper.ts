import { randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES, workOrderTradeDateSchema } from '@mengine/contracts';
import { Prisma, type FeeSubject } from '@mengine/database';
import { DomainHttpException } from './http-envelope';
import { lockRoomForUpdate } from './data-scope.helper';
import { toDecimal, toMoneyStr, type DecimalInput } from '@mengine/domain-rules';

export type WorkOrderBillResponsibility = 'COMPANY' | 'TENANT' | 'LANDLORD' | 'THIRD_PARTY';

/**
 * 工单入账金额与方向必须由同一份责任方 / 费用计算，申请与审批共用，
 * 避免审批时用申请快照金额、却按当前责任方生成相反方向的账单。
 */
export function workOrderBillDirection(
  responsibility: WorkOrderBillResponsibility,
): 'RECEIVABLE' | 'PAYABLE' {
  return responsibility === 'TENANT' ? 'RECEIVABLE' : 'PAYABLE';
}

export function workOrderBillAmount(order: {
  responsibility: WorkOrderBillResponsibility;
  collectCost: DecimalInput;
  partsCost: DecimalInput;
}): string {
  if (workOrderBillDirection(order.responsibility) === 'RECEIVABLE') {
    return toDecimal(order.collectCost).greaterThan(0)
      ? toMoneyStr(order.collectCost)
      : toMoneyStr(order.partsCost);
  }
  return toDecimal(order.partsCost).greaterThan(0)
    ? toMoneyStr(order.partsCost)
    : toMoneyStr(order.collectCost);
}

/** 门牌变更、转店和入账依次锁房源、房间、工单。换房后必须重新提交。 */
export async function lockWorkOrderForFinance(
  tx: Prisma.TransactionClient,
  orderId: string,
  scope: Prisma.RepairWorkOrderWhereInput,
) {
  const order = await tx.repairWorkOrder.findFirst({
    where: { AND: [scope, { id: orderId, deletedAt: null }] },
    select: { roomId: true, room: { select: { housingId: true } } },
  });
  if (!order) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Work order not found');
  await tx.$queryRaw`SELECT id FROM housings WHERE id = ${order.room.housingId}::uuid FOR SHARE`;
  await lockRoomForUpdate(tx, order.roomId);
  await tx.$queryRaw`SELECT id FROM repair_work_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
  const locked = await tx.repairWorkOrder.findFirst({
    where: {
      AND: [scope],
      id: orderId,
      deletedAt: null,
      roomId: order.roomId,
      room: { deletedAt: null, housingId: order.room.housingId },
    },
    include: { room: { include: { housing: { include: { community: true } } } } },
  });
  if (!locked || locked.storeId !== locked.room.storeId) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '工单门店或房间已变化，请刷新后重新操作');
  }
  return locked;
}

export async function writeWorkOrderBill(
  tx: Prisma.TransactionClient,
  order: Awaited<ReturnType<typeof lockWorkOrderForFinance>>,
  subject: FeeSubject,
  date: string,
  billTerm: string,
  memberId: string,
) {
  if (!workOrderTradeDateSchema.safeParse(date).success) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '入账日期无效，请重新申请');
  }
  const tradeDate = new Date(`${date}T00:00:00Z`);
  const direction = workOrderBillDirection(order.responsibility);
  const amount = workOrderBillAmount(order);
  const counterpartyNames = {
    TENANT: '租客维修承担方',
    LANDLORD: '业主维修承担方',
    COMPANY: '维修配件商',
    THIRD_PARTY: '维修配件商',
  };
  const bill = await tx.financeBill.create({
    data: {
      companyId: order.companyId,
      billCode: `ZD-GD-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`,
      storeId: order.storeId,
      housingId: order.room.housingId,
      roomId: order.roomId,
      sourceType: 'WORK_ORDER',
      tradeDirection: direction,
      counterpartyType: order.responsibility,
      counterpartyName: counterpartyNames[order.responsibility],
      propertyAddressSnapshot: `${order.room.housing.community.communityName} ${order.room.housing.doorNumber} ${order.room.roomNumber}`,
      houseCodeSnapshot: order.room.houseCode,
      billTerm,
      tradeDate,
      receivableAmount: amount,
      realAmount: '0.00',
      debtAmount: amount,
      billStatus: 'PENDING',
      salesmanMemberId: memberId,
    },
  });
  await tx.financeBillItem.create({
    data: {
      companyId: order.companyId,
      billId: bill.id,
      billItemCode: `ZDMX-GD-${randomUUID().slice(0, 6).toUpperCase()}`,
      feeSubjectId: subject.id,
      level1Code: subject.groupCode,
      level2Code: subject.subjectCode,
      tradeDirection: direction,
      itemTradeDate: tradeDate,
      amount,
      costBearingParty: order.responsibility === 'THIRD_PARTY' ? 'SHARED' : order.responsibility,
      remark: `${order.orderNo}：${order.description.slice(0, 120)}`,
    },
  });
  return bill;
}

function dedupeNonEmptyIds(ids: Array<string | null | undefined>): string[] {
  return Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
}

/** 按 ID 升序共享锁定房源，作为「房源 -> 房间 -> 工单」全局锁层次的第一层。 */
export async function lockHousingsForShare(
  tx: Prisma.TransactionClient,
  housingIds: Array<string | null | undefined>,
): Promise<void> {
  const uniqueIds = dedupeNonEmptyIds(housingIds);
  if (uniqueIds.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "housings"
    WHERE "id" IN (${Prisma.join(uniqueIds.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY "id"
    FOR SHARE
  `;
}

/** 按 ID 升序排他锁定房间，作为「房源 -> 房间 -> 工单」全局锁层次的第二层。 */
export async function lockRoomsForUpdate(
  tx: Prisma.TransactionClient,
  roomIds: Array<string | null | undefined>,
): Promise<void> {
  const uniqueIds = dedupeNonEmptyIds(roomIds);
  if (uniqueIds.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "rooms"
    WHERE "id" IN (${Prisma.join(uniqueIds.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY "id"
    FOR UPDATE
  `;
}

/** 按 ID 升序排他锁定工单，作为「房源 -> 房间 -> 工单」全局锁层次的第三层。 */
export async function lockWorkOrdersForUpdate(
  tx: Prisma.TransactionClient,
  orderIds: Array<string | null | undefined>,
): Promise<void> {
  const uniqueIds = dedupeNonEmptyIds(orderIds);
  if (uniqueIds.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "repair_work_orders"
    WHERE "id" IN (${Prisma.join(uniqueIds.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY "id"
    FOR UPDATE
  `;
}

/**
 * 调用方在同一事务内须先持有房源锁与房间锁；本函数再按 ID 升序锁住候选工单，
 * 持锁后复核当前房源/门店条件与待批实例归属，只取消实际已失效的那次申请。
 */
export async function cancelRoomCreditPostApprovals(tx: Prisma.TransactionClient, orders: Prisma.RepairWorkOrderWhereInput) {
  const candidates = await tx.repairWorkOrder.findMany({
    where: orders,
    orderBy: { id: 'asc' },
    select: { id: true },
  });
  const candidateIds = candidates.map((order) => order.id);
  if (candidateIds.length === 0) return;

  await lockWorkOrdersForUpdate(tx, candidateIds);

  // 持锁后再次按调用方条件复核：若候选工单已换房至其他房源，此处会被排除，
  // 不会误取消其在目标房源上的新入账审批实例。
  const verifiedOrders = await tx.repairWorkOrder.findMany({
    where: { AND: [orders, { id: { in: candidateIds } }] },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      storeId: true,
      roomId: true,
      creditPostStatus: true,
      creditPostApprovalId: true,
      room: {
        select: {
          id: true,
          housingId: true,
          storeId: true,
          roomNumber: true,
          housing: {
            select: {
              doorNumber: true,
              community: { select: { communityName: true } },
            },
          },
        },
      },
    },
  });
  if (verifiedOrders.length === 0) return;

  const verifiedIds = verifiedOrders.map((order) => order.id);
  const verifiedById = new Map(verifiedOrders.map((order) => [order.id, order]));

  const pendingApprovals = await tx.approvalInstance.findMany({
    where: {
      bizEntityId: { in: verifiedIds },
      bizEntityType: 'RepairWorkOrder',
      bizScene: 'REPAIR_CREDIT_POST',
      auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
    },
    orderBy: { id: 'asc' },
    select: { id: true, bizEntityId: true, storeId: true, payloadSnapshot: true },
  });

  const invalidatedApprovalIds: string[] = [];
  for (const approval of pendingApprovals) {
    const order = verifiedById.get(approval.bizEntityId);
    if (!order) continue;
    const snap =
      approval.payloadSnapshot && typeof approval.payloadSnapshot === 'object' && !Array.isArray(approval.payloadSnapshot)
        ? (approval.payloadSnapshot as Record<string, unknown>)
        : {};
    const currentAddress = `${order.room.housing.community.communityName} ${order.room.housing.doorNumber} ${order.room.roomNumber}`;
    const targetStoreId = order.room.storeId;
    const snapshotMismatch =
      approval.storeId !== targetStoreId ||
      (snap.storeId !== undefined && String(snap.storeId) !== targetStoreId) ||
      (snap.roomId !== undefined && String(snap.roomId) !== order.roomId) ||
      (snap.address !== undefined && String(snap.address) !== currentAddress);
    const isBoundPending =
      order.creditPostStatus === 'PENDING_POST' &&
      (order.creditPostApprovalId === null || order.creditPostApprovalId === approval.id);
    if (snapshotMismatch || isBoundPending) {
      invalidatedApprovalIds.push(approval.id);
    }
  }

  const invalidatedSet = new Set(invalidatedApprovalIds);
  const remainingPendingByOrder = new Map<string, number>();
  for (const approval of pendingApprovals) {
    if (invalidatedSet.has(approval.id)) continue;
    remainingPendingByOrder.set(
      approval.bizEntityId,
      (remainingPendingByOrder.get(approval.bizEntityId) ?? 0) + 1,
    );
  }

  const orderIdsToWaive = verifiedOrders
    .filter(
      (order) =>
        order.creditPostStatus === 'PENDING_POST' &&
        (remainingPendingByOrder.get(order.id) ?? 0) === 0,
    )
    .map((order) => order.id);

  if (orderIdsToWaive.length > 0) {
    await tx.repairWorkOrder.updateMany({
      where: { id: { in: orderIdsToWaive }, creditPostStatus: 'PENDING_POST' },
      data: { creditPostStatus: 'WAIVED', creditPostApprovalId: null, version: { increment: 1 } },
    });
  }
  if (invalidatedApprovalIds.length > 0) {
    await tx.approvalInstance.updateMany({
      where: {
        id: { in: invalidatedApprovalIds },
        bizEntityType: 'RepairWorkOrder',
        bizScene: 'REPAIR_CREDIT_POST',
        auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
      },
      data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
    });
  }
}

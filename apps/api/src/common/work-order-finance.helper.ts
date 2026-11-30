import { randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES, workOrderTradeDateSchema } from '@mengine/contracts';
import type { FeeSubject, Prisma } from '@mengine/database';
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

/** 调用方在同一事务内持有房源锁或房间锁，直至已失效的申请全部解除绑定。 */
export async function cancelRoomCreditPostApprovals(tx: Prisma.TransactionClient, orders: Prisma.RepairWorkOrderWhereInput) {
  const affected = await tx.repairWorkOrder.findMany({ where: orders, select: { id: true } });
  const ids = affected.map((order) => order.id);
  if (!ids.length) return;
  await tx.repairWorkOrder.updateMany({
    where: { id: { in: ids }, creditPostStatus: 'PENDING_POST' },
    data: { creditPostStatus: 'WAIVED', creditPostApprovalId: null, version: { increment: 1 } },
  });
  await tx.approvalInstance.updateMany({
    where: {
      bizEntityId: { in: ids },
      bizEntityType: 'RepairWorkOrder',
      bizScene: 'REPAIR_CREDIT_POST',
      auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
    },
    data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
  });
}

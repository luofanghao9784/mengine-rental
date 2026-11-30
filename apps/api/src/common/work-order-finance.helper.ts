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
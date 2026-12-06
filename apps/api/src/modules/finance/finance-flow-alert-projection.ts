import { AUTH_CODES } from '@mengine/contracts';
import type { AuditTodoAlert, Prisma } from '@mengine/database';
import { redactMoney, type FieldRedactionActor } from '@mengine/domain-rules';
import { buildFinanceBillScopeWhere, buildFinanceFlowScopeWhere } from '../../common/data-scope.helper';
import type { TenantContext } from '../../common/tenant.context';
import { flowRemarkBillSelect, loadFinanceBillAlertProjections, loadFinanceRedactionActor, resolveFinanceBillAmountVisible } from './finance-bill-redaction';
import type { FinanceService } from './finance.service';
import { stageReceiptsByFlow } from './landlord-stage-receipt';

const hiddenReversal = { summaryText: '资金流水已红冲', amountInvolved: redactMoney(null, false) };
const originalFlowSelect = {
  id: true, storeId: true, natureCode: true, tradeDirection: true, tradeAmount: true, companyServiceFee: true,
  allocations: { select: { billId: true, billItem: { select: { billId: true } } } },
} satisfies Prisma.FinanceFlowRecordSelect;
type OriginalFlow = Prisma.FinanceFlowRecordGetPayload<{ select: typeof originalFlowSelect }>;

/** 原因是自由文本。只有能核实原流的全部关联原单时，才沿用历史标题。 */
async function flowsWithVisibleBills(tx: Prisma.TransactionClient, tenant: TenantContext, actor: FieldRedactionActor, flows: OriginalFlow[]) {
  const verified = new Set<string>();
  if (!flows.length || !(tenant.isSuperManager || tenant.authCodes.includes(AUTH_CODES.FINANCE_BILL_VIEW))) return verified;

  const { companyId } = tenant;
  const receipts = await stageReceiptsByFlow(tx, companyId, flows.map(f => f.id));
  const billIds = new Set(flows.flatMap(f => f.allocations.map(a => a.billId)));
  for (const receipt of receipts.values()) if (receipt) billIds.add(receipt.billId);
  if (!billIds.size) return verified;
  const bills = await tx.financeBill.findMany({
    where: { AND: [buildFinanceBillScopeWhere(tenant), { companyId, id: { in: [...billIds] } }] },
    select: { ...flowRemarkBillSelect, storeId: true },
  });
  const visible = new Map(bills.filter(b => resolveFinanceBillAmountVisible(actor, tenant, b)).map(b => [b.id, b]));
  for (const flow of flows) {
    if (flow.allocations.length) {
      if (!receipts.has(flow.id) && flow.allocations.every(a => a.billItem.billId === a.billId && visible.has(a.billId))) {
        verified.add(flow.id);
      }
      continue;
    }
    // 零分摊的历史付款按唯一核销凭据验毛额和原店；冲回后账头已付可以为零。
    const receipt = receipts.get(flow.id);
    if (!receipt || flow.tradeDirection !== 'PAYABLE' || flow.natureCode !== 'NORMAL') continue;
    const bill = visible.get(receipt.billId);
    if (bill && bill.storeId === flow.storeId && bill.counterpartyType === 'LANDLORD' &&
        bill.sourceType === 'CONTRACT_CYCLE' && bill.tradeDirection === 'PAYABLE' && !bill.items.length &&
        receipt.gross.eq(flow.tradeAmount.plus(flow.companyServiceFee))) {
      verified.add(flow.id);
    }
  }
  return verified;
}

/** 工作台、高敏列表和确认回包都在本次读取人的事务内投影，不改写告警快照。 */
export async function projectFinanceAuditAlerts(
  tx: Prisma.TransactionClient, tenant: TenantContext, alerts: AuditTodoAlert[], finance: FinanceService, actor?: FieldRedactionActor,
) {
  const ids = alerts.filter(a => a.alertType === 'FLOW_REVERSED' && a.entityType === 'FinanceFlowRecord').map(a => a.entityId);
  const canViewFlows = tenant.isSuperManager || tenant.authCodes.includes(AUTH_CODES.FINANCE_FLOW_VIEW);
  const flows = ids.length && canViewFlows ? await tx.financeFlowRecord.findMany({
    where: { AND: [buildFinanceFlowScopeWhere(tenant), { companyId: tenant.companyId, id: { in: [...new Set(ids)] },
      isReversed: true, natureCode: { not: 'REVERSAL' }, reversedFromFlowId: null }] },
    select: originalFlowSelect,
  }) : [];
  if (flows.length) actor ??= await loadFinanceRedactionActor(tx, tenant);
  const visibleFlows = actor ? flows.filter(f => finance.resolveFinanceFlowAmountVisible(actor, f)) : [];
  const byId = new Map(visibleFlows.map(f => [f.id, f]));
  const [verified, billProjections] = await Promise.all([
    actor && flowsWithVisibleBills(tx, tenant, actor, visibleFlows),
    loadFinanceBillAlertProjections(tx, tenant, alerts, actor),
  ]);
  return alerts.map(alert => {
    const base = {
      id: alert.id, alertType: alert.alertType, severity: alert.severity, entityType: alert.entityType, entityId: alert.entityId,
      isAcknowledged: alert.isAcknowledged, createdAt: alert.createdAt.toISOString(),
    };
    if (alert.alertType !== 'FLOW_REVERSED') {
      const bill = billProjections.get(alert.id);
      return {
        ...base,
        summaryText: bill?.summaryText ?? alert.summaryText,
        amountInvolved: redactMoney(alert.amountInvolved, bill?.amountVisible ?? true),
      };
    }
    const flow = alert.entityType === 'FinanceFlowRecord' && byId.get(alert.entityId);
    if (!flow || !alert.amountInvolved?.eq(flow.tradeAmount)) return { ...base, ...hiddenReversal };
    const amountInvolved = redactMoney(flow.tradeAmount, true)!;
    const direction = flow.tradeDirection === 'PAYABLE' ? '实付' : '实收';
    const summaryText = verified?.has(flow.id) ? alert.summaryText : `资金流水已红冲（${direction} ${amountInvolved} 元）`;
    return { ...base, summaryText, amountInvolved };
  });
}

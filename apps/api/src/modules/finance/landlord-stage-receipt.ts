import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES, uuidSchema } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { buildFinanceBillScopeWhere, resolveAllowedStoreIds } from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import type { TenantContext } from '../../common/tenant.context';
import { flowRemarkBillSelect, type FinanceBillRedactionShape } from './finance-bill-redaction';
import type { FinanceFlowListFilters } from './finance.service';

type Tx = Prisma.TransactionClient;
export const stageFlowBatchSize = 200;
export const stageSettlementAudit = { entityType: 'FinanceFlowRecord', actionCode: 'LANDLORD_STAGE_SETTLED' };
const billDetailFlowSelect = {
  id: true, serialNumber: true, transactionAt: true, paymentMethodCode: true, tradeDirection: true,
  isReversed: true, finalAuditStatus: true, remark: true, remarkTenantName: true, remarkTemplate: true,
} satisfies Prisma.FinanceFlowRecordSelect;
export type BillDetailFlow = Prisma.FinanceFlowRecordGetPayload<{ select: typeof billDetailFlowSelect }>;
const paymentSelect = {
  ...billDetailFlowSelect, version: true, storeId: true, tradeAmount: true, companyServiceFee: true,
  reversedFromFlowId: true, natureCode: true, _count: { select: { allocations: true } },
} satisfies Prisma.FinanceFlowRecordSelect;
type Payment = Prisma.FinanceFlowRecordGetPayload<{ select: typeof paymentSelect }>;
type StageReceipt = { billId: string; gross: Prisma.Decimal };
type PaymentAmounts = Pick<Payment, 'tradeDirection' | 'natureCode' | 'reversedFromFlowId' | 'tradeAmount' | 'companyServiceFee'>;
const remarkBillSelect = {
  id: true, storeId: true, sourceType: true, tradeDirection: true, billTerm: true, salesmanMemberId: true,
  butlerMemberId: true, housing: flowRemarkBillSelect.housing, items: flowRemarkBillSelect.items,
} satisfies Prisma.FinanceBillSelect;
export const stageBillWhere = {
  sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD',
  deletedAt: null, isInvalid: false, billStatus: { not: 'CANCELLED' }, items: { none: {} },
} satisfies Prisma.FinanceBillWhereInput;

export function invalidStageSettlement(): never {
  throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '分期账单与核销凭据不一致，无法入账');
}

// 凭据按原流唯一。保留 null 以区分「该流有坏凭据」与「该流只有费用行分摊」。
export async function stageReceiptsByFlow(tx: Tx, companyId: string, ids: string[]) {
  const receipts = new Map<string, StageReceipt | null>();
  if (!ids.length) return receipts;
  const logs = await tx.financialAuditLog.findMany({
    where: { companyId, ...stageSettlementAudit, entityId: { in: ids } },
    select: { entityId: true, afterState: true, deltaAmount: true },
  });
  for (const { entityId, afterState, deltaAmount } of logs) {
    const state = afterState && typeof afterState === 'object' && !Array.isArray(afterState) ? afterState : {};
    const billId = uuidSchema.safeParse(state.billId);
    if (receipts.has(entityId) || !billId.success || state.tradeDirection !== 'PAYABLE' || !deltaAmount?.gt(0)) {
      receipts.set(entityId, null);
    } else {
      receipts.set(entityId, { billId: billId.data, gross: deltaAmount });
    }
  }
  return receipts;
}

function matchesStagePayment(flow: PaymentAmounts, receipt: StageReceipt) {
  return flow.tradeDirection === 'PAYABLE' && flow.natureCode === 'NORMAL' && !flow.reversedFromFlowId &&
    receipt.gross.eq(flow.tradeAmount.plus(flow.companyServiceFee));
}

function receiptBillIds(receipts: Map<string, StageReceipt | null>) {
  return [...new Set(Array.from(receipts.values()).flatMap(r => r ? [r.billId] : []))];
}

// 红冲、结清或作废后，已核验的同店原单仍决定备注权限；这里不授权展示原单号。
export async function stageRemarkBillsByFlow(
  tx: Tx, companyId: string, flows: (PaymentAmounts & { id: string; storeId: string; allocations: unknown[] })[],
) {
  const remarkBills = new Map<string, FinanceBillRedactionShape>();
  const candidates = flows.filter(f => !f.allocations.length && f.tradeDirection === 'PAYABLE' && f.natureCode === 'NORMAL');
  const receipts = await stageReceiptsByFlow(tx, companyId, candidates.map(f => f.id));
  const billIds = receiptBillIds(receipts);
  if (!billIds.length) return remarkBills;
  const bills = await tx.financeBill.findMany({ where: { companyId, id: { in: billIds } }, select: remarkBillSelect });
  const billById = new Map(bills.map(bill => [bill.id, bill]));
  for (const flow of candidates) {
    const receipt = receipts.get(flow.id);
    if (!receipt || !matchesStagePayment(flow, receipt)) continue;
    const bill = billById.get(receipt.billId);
    if (bill && bill.storeId === flow.storeId) remarkBills.set(flow.id, bill);
  }
  return remarkBills;
}

function verifiedPayments<B extends { id: string; storeId: string }>(
  flows: Payment[], receipts: Map<string, StageReceipt | null>, bills: B[], strict: boolean,
) {
  const valid = new Map<string, StageReceipt & Payment & { bill: B }>();
  const byId = new Map(bills.map(b => [b.id, b]));
  for (const flow of flows) {
    if (flow.isReversed || flow.natureCode === 'REVERSAL') continue;
    const receipt = receipts.get(flow.id);
    const bill = receipt && byId.get(receipt.billId);
    if (receipt && bill && bill.storeId === flow.storeId && !flow._count.allocations && matchesStagePayment(flow, receipt)) {
      valid.set(flow.id, { ...flow, ...receipt, bill });
    } else if (strict) invalidStageSettlement();
  }
  return valid;
}

function readPayments(tx: Tx, companyId: string, ids: string[]) {
  return tx.financeFlowRecord.findMany({ where: { companyId, id: { in: ids } }, select: paymentSelect });
}

export async function activeStagePayments(tx: Tx, companyId: string, bills: { id: string; storeId: string }[], strict: boolean) {
  const candidates = bills.length ? await tx.financialAuditLog.findMany({
    where: { companyId, ...stageSettlementAudit, OR: bills.map(b => ({ afterState: { path: ['billId'], equals: b.id } })) },
    select: { entityId: true }, distinct: ['entityId'],
  }) : [];
  // 详情和严格核账均按整单反查，再按原流复核所有凭据，包括另指范围外单的重证。
  const ids = candidates.map(l => l.entityId);
  const [receipts, flows] = await Promise.all([stageReceiptsByFlow(tx, companyId, ids), ids.length ? readPayments(tx, companyId, ids) : []]);
  if (strict && flows.length !== ids.length) invalidStageSettlement();
  return verifiedPayments(flows, receipts, bills, strict);
}

// 列表和单笔查权只读本批候选凭据。单号仅是查找线索，须按当前原单范围重新取单。
export async function visibleStageFlowIds(
  tx: Tx, tenant: TenantContext, candidateFlowIds: string[],
  matchesFilter?: (flow: Payment, bill: FinanceBillRedactionShape) => boolean,
): Promise<Set<string>> {
  const { companyId } = tenant;
  const receipts = await stageReceiptsByFlow(tx, companyId, candidateFlowIds);
  const billIds = receiptBillIds(receipts);
  const bills = billIds.length ? await tx.financeBill.findMany({
    where: { AND: [buildFinanceBillScopeWhere(tenant), { ...stageBillWhere, companyId, id: { in: billIds }, realAmount: { gt: 0 } }] },
    select: remarkBillSelect,
  }) : [];
  const flows = bills.length ? await readPayments(tx, companyId, candidateFlowIds) : [];
  const ids = new Set<string>();
  for (const flow of verifiedPayments(flows, receipts, bills, false).values()) {
    if (!matchesFilter || matchesFilter(flow, flow.bill)) ids.add(flow.id);
  }
  return ids;
}

type Boundary = { id: string; at: string };
function after({ at, id }: Boundary): Prisma.FinanceFlowRecordWhereInput {
  return { OR: [{ transactionAt: { lt: at } }, { transactionAt: at, id: { gt: id } }] };
}

// 审计实体是多态引用，没有 Prisma 反向关系。EXISTS 只缩小候选，不授予行权限。
// 区间 (上一批末尾, 本批末尾] 同时用于旧查询，最后一个区间一直覆盖到最老流水。
export async function* stageCandidateWindows(tx: Tx, tenant: TenantContext, filters: FinanceFlowListFilters) {
  const stores = resolveAllowedStoreIds(tenant) ?? [];
  const ids = filters.storeId ? stores.filter(id => id === filters.storeId) : stores;
  if (!ids.length || filters.natureCode === 'REVERSAL' || (filters.tradeDirection && filters.tradeDirection !== 'PAYABLE')) {
    yield { range: {}, candidateFlowIds: [] };
    return;
  }
  const conditions = [
    Prisma.sql`f.company_id = ${tenant.companyId}::uuid`,
    Prisma.sql`f.store_id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})`,
    ...(filters.startDate ? [Prisma.sql`f.transaction_at >= ${filters.startDate + 'T00:00:00Z'}::timestamptz`] : []),
    ...(filters.endDate ? [Prisma.sql`f.transaction_at <= ${filters.endDate + 'T23:59:59Z'}::timestamptz`] : []),
    ...(filters.cashierStatus ? [Prisma.sql`f.cashier_status = ${filters.cashierStatus}::"FlowAuditStageStatus"`] : []),
    ...(filters.finalAuditStatus ? [Prisma.sql`f.final_audit_status = ${filters.finalAuditStatus}::"FlowAuditStageStatus"`] : []),
    ...(filters.ledgerStatus ? [Prisma.sql`f.ledger_status = ${filters.ledgerStatus}::"LedgerStatus"`] : []),
    ...(filters.paymentMethodCode ? [Prisma.sql`f.payment_method_code = ${filters.paymentMethodCode}`] : []),
  ];
  let previous: Boundary | undefined;
  for (;;) {
    // 保留数据库微秒精度，不能以 JS Date 截到毫秒后切分两个相邻区间。
    const batch: Boundary[] = await tx.$queryRaw(Prisma.sql`
      SELECT f.id, to_char(f.transaction_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
      FROM finance_flow_records f
      WHERE ${Prisma.join(conditions, ' AND ')} AND f.trade_direction = 'PAYABLE' AND f.nature_code = 'NORMAL'
        AND NOT f.is_reversed AND f.reversed_from_flow_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM finance_flow_allocations a WHERE a.company_id = f.company_id AND a.flow_id = f.id)
        AND EXISTS (SELECT 1 FROM financial_audit_logs l WHERE l.company_id = f.company_id AND l.entity_id = f.id
          AND l.entity_type = ${stageSettlementAudit.entityType} AND l.action_code = ${stageSettlementAudit.actionCode})
        ${previous ? Prisma.sql`AND (f.transaction_at < ${previous.at}::timestamptz OR
          (f.transaction_at = ${previous.at}::timestamptz AND f.id > ${previous.id}::uuid))` : Prisma.empty}
      ORDER BY f.transaction_at DESC, f.id ASC LIMIT ${stageFlowBatchSize}`);
    const end = batch.length === stageFlowBatchSize ? batch[batch.length - 1] : undefined;
    const range = { AND: [...(previous ? [after(previous)] : []), ...(end ? [{ NOT: after(end) }] : [])] };
    yield { range, candidateFlowIds: batch.map(f => f.id) };
    if (!end) return;
    previous = end;
  }
}

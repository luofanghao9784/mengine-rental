import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES, uuidSchema } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { buildFinanceBillScopeWhere, resolveAllowedStoreIds } from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import type { TenantContext } from '../../common/tenant.context';
import { flowRemarkBillSelect, type FinanceBillRedactionShape } from './finance-bill-redaction';
import { financeFlowDayRange } from './finance-flow-day-range';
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

type StageReversalReplayEvidence = { kind: 'allocated' } | { kind: 'stage'; billId: string } | { kind: 'unproven' };

export function stageReversalReplayEvidence(
  flow: PaymentAmounts, allocations: number, receipt: StageReceipt | null | undefined,
): StageReversalReplayEvidence {
  if (allocations) return receipt === undefined ? { kind: 'allocated' } : { kind: 'unproven' };
  if (receipt && matchesStagePayment(flow, receipt)) return { kind: 'stage', billId: receipt.billId };
  return { kind: 'unproven' };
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
  provenMovedPayments?: ReadonlySet<string>,
) {
  const valid = new Map<string, StageReceipt & Payment & { bill: B }>();
  const byId = new Map(bills.map(b => [b.id, b]));
  for (const flow of flows) {
    if (flow.isReversed || flow.natureCode === 'REVERSAL') continue;
    const receipt = receipts.get(flow.id);
    const bill = receipt && byId.get(receipt.billId);
    if (receipt && bill && (bill.storeId === flow.storeId || provenMovedPayments?.has(flow.id)) && !flow._count.allocations && matchesStagePayment(flow, receipt)) {
      valid.set(flow.id, { ...flow, ...receipt, bill });
    } else if (strict) invalidStageSettlement();
  }
  return valid;
}

function readPayments(tx: Tx, companyId: string, ids: string[]) {
  return tx.financeFlowRecord.findMany({ where: { companyId, id: { in: ids } }, select: paymentSelect });
}

async function stagePaymentCandidates(tx: Tx, companyId: string, bills: { id: string }[]) {
  const candidates = bills.length ? await tx.financialAuditLog.findMany({
    where: { companyId, ...stageSettlementAudit, OR: bills.map(b => ({ afterState: { path: ['billId'], equals: b.id } })) },
    select: { entityId: true }, distinct: ['entityId'],
  }) : [];
  // 详情和严格核账均按整单反查，再按原流复核所有凭据，包括另指范围外单的重证。
  const ids = candidates.map(l => l.entityId);
  const [receipts, flows] = await Promise.all([stageReceiptsByFlow(tx, companyId, ids), ids.length ? readPayments(tx, companyId, ids) : []]);
  return { ids, receipts, flows };
}

export async function activeStagePayments(tx: Tx, companyId: string, bills: { id: string; storeId: string }[], strict: boolean) {
  const { ids, receipts, flows } = await stagePaymentCandidates(tx, companyId, bills);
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

type StageTransferStep = { fromStore: string | null; toStore: string; at: Date };

export function stageReversalTransferProvesCurrentStore(
  fromStore: string, paidAt: Date, currentStore: string, steps: readonly StageTransferStep[],
) {
  let store = fromStore;
  let since = paidAt;
  for (const step of steps) {
    if (step.at < paidAt) continue;
    if (step.at <= since || step.fromStore !== store || step.toStore === store) return false;
    store = step.toStore;
    since = step.at;
  }
  return since > paidAt && store === currentStore;
}

// 红冲要求同事务唯一配对。两条记录分别写入，时间用于排序，不用于证明同事务。
async function stageReversalTransferSteps(tx: Tx, companyId: string, key: 'housingIds' | 'roomIds', assetId: string, since: Date) {
  const events = await tx.$queryRaw<StageTransferStep[]>(Prisma.sql`
    SELECT e.aggregate_id AS "toStore", e.created_at AS at, audit."fromStore"
    FROM domain_outbox_events e
    LEFT JOIN LATERAL (
      SELECT CASE WHEN count(*) = 1 THEN min(CASE
        WHEN a.after_state->'transferType' = '1'::jsonb AND a.after_state->>'afterStoreId' = e.aggregate_id::text
          AND a.after_state->'afterGroupId' = e.payload->'newGroupId'
          AND a.after_state->'transferredHousingCount' = CASE WHEN jsonb_typeof(e.payload->'housingIds') = 'array'
            THEN to_jsonb(jsonb_array_length(e.payload->'housingIds')) END
          AND a.after_state->'transferredRoomCount' = CASE WHEN jsonb_typeof(e.payload->'roomIds') = 'array'
            THEN to_jsonb(jsonb_array_length(e.payload->'roomIds')) END
        THEN a.after_state->>'beforeStoreId' END) END AS "fromStore"
      FROM financial_audit_logs a
      WHERE a.company_id = e.company_id AND a.entity_id = e.aggregate_id
        AND a.entity_type = 'StoreFront' AND a.action_code = 'HOUSING_TRANSFER_STORE'
        AND a.xmin = e.xmin AND e.xmin::text::bigint > 2
    ) audit ON e.payload->>'newStoreId' = e.aggregate_id::text AND NOT EXISTS (
      SELECT 1 FROM domain_outbox_events sibling
      WHERE sibling.company_id = e.company_id AND sibling.aggregate_type = e.aggregate_type
        AND sibling.aggregate_id = e.aggregate_id AND sibling.event_type = e.event_type
        AND sibling.xmin = e.xmin AND sibling.id <> e.id
    )
    WHERE e.company_id = ${companyId}::uuid AND e.aggregate_type = 'StoreFront' AND e.event_type = 'housing.store_transferred'
      AND (e.payload -> ${key}::text) @> jsonb_build_array(${assetId}::text) AND e.created_at >= ${since}
    ORDER BY e.created_at ASC`);
  return events;
}

export async function activeStageReversalPayments(
  tx: Tx, tenant: TenantContext, bill: { id: string; storeId: string }, originalInScope: boolean,
) {
  const { companyId } = tenant;
  const { ids, receipts, flows } = await stagePaymentCandidates(tx, companyId, [bill]);
  if (flows.length !== ids.length) invalidStageSettlement();
  const moved = flows.filter(flow => !flow.isReversed && flow.natureCode !== 'REVERSAL' && flow.storeId !== bill.storeId);
  if (!moved.length) return verifiedPayments(flows, receipts, [bill], true);

  const assetSelect = { id: true, companyId: true, storeId: true } as const;
  const scopedBill = originalInScope && await tx.financeBill.findFirst({
    where: { AND: [buildFinanceBillScopeWhere(tenant), stageBillWhere, { companyId, id: bill.id }] },
    select: { housingId: true, housing: { select: assetSelect }, room: { select: assetSelect } },
  });
  if (!scopedBill) {
    throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
  }
  const asset = scopedBill.housingId ? scopedBill.housing : scopedBill.room;
  if (!asset || asset.companyId !== companyId || asset.storeId !== bill.storeId) invalidStageSettlement();

  const settlements = await tx.financialAuditLog.findMany({
    where: { companyId, entityType: 'FinanceBill', entityId: bill.id, actionCode: 'BILL_SETTLED',
      OR: moved.map(flow => ({ afterState: { path: ['flowId'], equals: flow.id } })) },
    select: { afterState: true, deltaAmount: true, createdAt: true },
  });
  const payments = moved.map(flow => {
    const receipt = receipts.get(flow.id);
    const matching = settlements.filter(log => log.afterState && typeof log.afterState === 'object' &&
      !Array.isArray(log.afterState) && log.afterState.flowId === flow.id);
    if (!receipt || receipt.billId !== bill.id || matching.length !== 1 || !matching[0].deltaAmount?.eq(receipt.gross)) {
      invalidStageSettlement();
    }
    return { id: flow.id, storeId: flow.storeId, paidAt: matching[0].createdAt };
  });
  const since = new Date(Math.min(...payments.map(p => +p.paidAt)));
  const steps = await stageReversalTransferSteps(tx, companyId, scopedBill.housingId ? 'housingIds' : 'roomIds', asset.id, since);
  const proven = new Set(payments.filter(p => stageReversalTransferProvesCurrentStore(p.storeId, p.paidAt, bill.storeId, steps)).map(p => p.id));
  return verifiedPayments(flows, receipts, [bill], true, proven);
}

type AssetPayment = { flowId: string; fromStore: string; bill: { id: string; storeId: string };
  paidAt: Date; assetId: string; key: string };

// 审计记转出店，出箱记资产 ID。只有同批次可能对应的审计对转出店没有分歧，才能用来证明这一跳。
async function transferredWorkbenchPayments(tx: Tx, companyId: string, payments: AssetPayment[]) {
  const events = await tx.domainOutboxEvent.findMany({
    where: { companyId, aggregateType: 'StoreFront', eventType: 'housing.store_transferred',
      OR: payments.map(p => ({ createdAt: { gte: p.paidAt }, payload: { path: [p.key], array_contains: [p.assetId] } })) },
    select: { id: true, aggregateId: true, createdAt: true, payload: true }, orderBy: { createdAt: 'asc' },
  });
  if (!events.length) return [];
  const logs = await tx.financialAuditLog.findMany({
    where: { companyId, entityType: 'StoreFront', entityId: { in: [...new Set(events.map(e => e.aggregateId))] },
      actionCode: 'HOUSING_TRANSFER_STORE', createdAt: { gte: new Date(Math.min(...payments.map(p => +p.paidAt))) } },
    select: { id: true, entityId: true, afterState: true, createdAt: true },
  });

  const steps = events.flatMap(event => {
    const data = event.payload;
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.newStoreId !== event.aggregateId ||
        !Array.isArray(data.housingIds) || !Array.isArray(data.roomIds)) return [];
    const housingCount = data.housingIds.length, roomCount = data.roomIds.length;
    const audits = logs.flatMap(log => {
      const state = log.afterState;
      if (log.entityId !== event.aggregateId || log.createdAt > event.createdAt || !state || typeof state !== 'object' ||
          Array.isArray(state) || state.afterStoreId !== data.newStoreId || state.afterGroupId !== data.newGroupId ||
          state.transferredHousingCount !== housingCount || state.transferredRoomCount !== roomCount) return [];
      return [{ id: log.id, at: log.createdAt, from: state.transferType === 1 ? state.beforeStoreId : null }];
    });
    return [{ event, data, audits }];
  });
  // 多个来源都符合时，只接受仍可由 PostgreSQL 证明同事务写入的一对，不能按最接近的时间猜配。
  const ambiguous = steps.filter(step => new Set(step.audits.map(a => a.from)).size > 1);
  const pairs = ambiguous.length ? await tx.$queryRaw<{ eventId: string; auditId: string }[]>(Prisma.sql`
    SELECT e.id AS "eventId", min(a.id::text) AS "auditId" FROM domain_outbox_events e
    JOIN financial_audit_logs a ON a.company_id = e.company_id AND a.entity_id = e.aggregate_id AND a.xmin = e.xmin
    WHERE e.company_id = ${companyId}::uuid AND e.xmin::text::bigint > 2
      AND e.id IN (${Prisma.join(ambiguous.map(s => Prisma.sql`${s.event.id}::uuid`))})
      AND a.entity_type = 'StoreFront' AND a.action_code = 'HOUSING_TRANSFER_STORE'
    GROUP BY e.id HAVING count(*) = 1`) : [];
  const paired = new Map(pairs.map(row => [row.eventId, row.auditId]));
  return payments.filter(p => {
    let store = p.fromStore;
    let since = p.paidAt;
    for (const { event, data, audits } of steps) {
      const assets = data[p.key];
      if (event.createdAt < since || !Array.isArray(assets) || !assets.includes(p.assetId)) continue;
      if (event.aggregateId !== store) {
        const auditId = paired.get(event.id);
        const candidates = audits.filter(a => a.at >= since && (!auditId || a.id === auditId));
        if (!candidates.length || !candidates.every(a => a.from === store)) return false;
        store = event.aggregateId;
        if (store === p.bill.storeId) return true;
      }
      since = event.createdAt;
    }
    return false;
  });
}

// 只供工作台使用：候选流水已按原工作店筛过。转店不改流水，不能用迁入店重新选流水。
export async function visibleWorkbenchStageFlowIds(tx: Tx, tenant: TenantContext, receipts: Map<string, StageReceipt | null>) {
  const { companyId } = tenant;
  const billIds = receiptBillIds(receipts);
  if (!billIds.length) return new Set<string>();
  const billWhere = { ...stageBillWhere, companyId, id: { in: billIds }, realAmount: { gt: 0 } };
  const [flows, localBills] = await Promise.all([
    readPayments(tx, companyId, [...receipts.keys()]),
    tx.financeBill.findMany({ where: { AND: [buildFinanceBillScopeWhere(tenant), billWhere] }, select: { id: true, storeId: true } }),
  ]);
  const ids = new Set(verifiedPayments(flows, receipts, localBills, false).keys());
  const missing = flows.flatMap(flow => {
    const receipt = receipts.get(flow.id);
    if (ids.has(flow.id) || flow.isReversed || flow._count.allocations || !receipt || !matchesStagePayment(flow, receipt)) return [];
    return [{ flow, receipt }];
  });
  if (!missing.length) return ids;

  const assetSelect = { id: true, companyId: true, storeId: true } as const;
  const bills = await tx.financeBill.findMany({
    where: { ...billWhere, OR: missing.map(({ flow, receipt }) => ({ id: receipt.billId, storeId: { not: flow.storeId } })) },
    select: { id: true, storeId: true, billStatus: true, housing: { select: assetSelect }, room: { select: assetSelect } },
  });
  if (!bills.length) return ids;
  const byId = new Map(bills.map(b => [b.id, b]));
  const settlements = await tx.financialAuditLog.findMany({
    where: { companyId, entityType: 'FinanceBill', actionCode: 'BILL_SETTLED', entityId: { in: [...byId.keys()] },
      OR: missing.map(({ flow }) => ({ afterState: { path: ['flowId'], equals: flow.id } })) },
    select: { entityId: true, afterState: true, deltaAmount: true, createdAt: true },
  });
  // 单笔核销从原单取 storeId 创建流水，并在原单反记 flowId。双向核对，不把错指已迁原单的凭据算进来。
  const byFlow = new Map(missing.map(pair => [pair.flow.id, pair]));
  const payments = settlements.flatMap(log => {
    const state = log.afterState;
    if (!state || typeof state !== 'object' || Array.isArray(state) || typeof state.flowId !== 'string') return [];
    const pair = byFlow.get(state.flowId);
    const bill = byId.get(log.entityId);
    if (!bill || !pair || pair.receipt.billId !== bill.id || pair.flow.storeId === bill.storeId ||
        !log.deltaAmount?.eq(pair.receipt.gross)) return [];
    const asset = bill.housing ?? bill.room;
    // 结清后原单不再随房源迁移；仍须核对该资产在付款后确实到过原单所在店。
    if (!asset || asset.companyId !== companyId || (asset.storeId !== bill.storeId && bill.billStatus !== 'SETTLED')) return [];
    return [{ flowId: pair.flow.id, fromStore: pair.flow.storeId, bill, paidAt: log.createdAt,
      assetId: asset.id, key: bill.housing ? 'housingIds' : 'roomIds' }];
  });
  if (!payments.length) return ids;
  const moved = await transferredWorkbenchPayments(tx, companyId, payments);
  if (!moved.length) return ids;

  // 只对已核实迁走的单在其现店查原单关系。保留当前员工、组和 SELF_RELATED，不要求员工可切入新店。
  const billScope = buildFinanceBillScopeWhere({ ...tenant, workContextOptions: undefined,
    primaryVisibleStoreIds: [...new Set(moved.map(p => p.bill.storeId))] });
  const visibleBills = await tx.financeBill.findMany({
    where: { AND: [billScope, { companyId, id: { in: moved.map(p => p.bill.id) } }] }, select: { id: true },
  });
  const visible = new Set(visibleBills.map(b => b.id));
  for (const p of moved) if (visible.has(p.bill.id)) ids.add(p.flowId);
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
  const dayRange = financeFlowDayRange(filters);
  const conditions = [
    Prisma.sql`f.company_id = ${tenant.companyId}::uuid`,
    Prisma.sql`f.store_id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})`,
    ...(dayRange?.gte ? [Prisma.sql`f.transaction_at >= ${dayRange.gte}::timestamptz`] : []),
    ...(dayRange?.lt ? [Prisma.sql`f.transaction_at < ${dayRange.lt}::timestamptz`] : []),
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

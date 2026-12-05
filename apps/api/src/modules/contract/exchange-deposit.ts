import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import { Prisma, type ContractTreaty, type FinanceBillItem } from '@mengine/database';
import { toDecimal, toMoneyStr } from '@mengine/domain-rules';
import { z } from 'zod';
import { DomainHttpException } from '../../common/http-envelope';
import { lockBillBalance } from '../finance/bill-balance';
import { billItemAmountsAlreadyNet, billItemSettlementAmount } from '../finance/bill-item-balance';

const depositCodes = { level1Code: '121', level2Code: 'deposit' };
const receiptSchema = z.object({ id: z.string(), flowId: z.string(), amount: z.string() });
const sourceSchema = z.object({
  itemId: z.string(), billId: z.string(), contractId: z.string(), amount: z.string(),
  receipts: z.array(receiptSchema),
});
type Source = z.infer<typeof sourceSchema>;
const exchangeSchema = z.object({
  version: z.literal(1), sources: z.array(sourceSchema), openedItemId: z.string().nullable(),
  openedAmount: z.string(), contractIds: z.array(z.string()), roomIds: z.array(z.string()),
});
type Exchange = z.infer<typeof exchangeSchema> & { reSignedHere: boolean };
const confirmationSchema = z.object({
  billId: z.string().nullable(), direction: z.enum(['PAYABLE', 'RECEIVABLE', 'NONE']), amount: z.string().regex(/^\d+\.\d{2}$/),
  consumedSources: z.array(sourceSchema),
  topUps: z.array(z.object({
    itemId: z.string(), carried: z.string(), remaining: z.string(),
    cancellation: z.object({ billId: z.string(), billCode: z.string(), itemId: z.string(),
      from: z.literal('PENDING'), to: z.literal('CANCELLED'), version: z.number().int().min(2) }).nullable().optional(),
  })),
  transfers: z.array(z.object({ billId: z.string(), carry: z.string(), remaining: z.string() })),
});
type Tx = Prisma.TransactionClient;
const exchangeAction = { entityType: 'ContractTreaty', actionCode: 'CONTRACT_ROOM_EXCHANGED' };

export function exchangeReview(): never {
  throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '押金无法承接，请转财务复核');
}

function record(value: Prisma.JsonValue | null) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function isDeposit(item: Pick<FinanceBillItem, 'level1Code' | 'level2Code'>) {
  return item.level1Code === depositCodes.level1Code && item.level2Code === depositCodes.level2Code;
}

async function readExchange(tx: Tx, c: ContractTreaty): Promise<Exchange | null> {
  if (c.contractNature !== 'ROOM_EXCHANGE' || c.rentType !== 'TENANT_RECEIVABLE') return null;
  const log = await tx.financialAuditLog.findFirst({ where: { companyId: c.companyId, ...exchangeAction, entityId: c.id } });
  const after = record(log?.afterState ?? null);
  if (after.mode === 'ORIGINAL_TERMS') return null;
  const parsed = exchangeSchema.safeParse(after.exchangeDeposit);
  if (!parsed.success) exchangeReview();
  return { ...parsed.data, reSignedHere: after.mode === 'RE_SIGN' && after.newContractId === c.id };
}

export async function assertNoActiveExchange(tx: Tx, c: ContractTreaty) {
  if (c.contractNature !== 'ROOM_EXCHANGE' || c.rentType !== 'TENANT_RECEIVABLE') return;
  if (await tx.financeBillItem.findFirst({ where: { companyId: c.companyId, currentRefundContractId: c.id }, select: { id: true } })) {
    exchangeReview();
  }
}

export async function lockExchangeBills(tx: Tx, c: ContractTreaty) {
  const bills = await tx.financeBill.findMany({
    where: { companyId: c.companyId, OR: [{ contractId: c.id }, { items: { some: { currentRefundContractId: c.id } } }] },
    select: { id: true }, orderBy: { id: 'asc' },
  });
  for (const bill of bills) await lockBillBalance(tx, bill.id);
}

async function assertRefundEvidence(tx: Tx, companyId: string, chain: Pick<Exchange, 'contractIds' | 'roomIds'>,
  excludeBill?: string, excludeApproval?: string) {
  const suspect = await tx.financeBill.findFirst({
    where: { companyId, ...(excludeBill ? { id: { not: excludeBill } } : {}), OR: [
      { contractId: { in: chain.contractIds }, sourceType: 'CHECKOUT_SETTLEMENT' },
      { tradeDirection: 'PAYABLE', items: { some: depositCodes }, OR: [
        { contractId: { in: chain.contractIds } }, { contractId: null, roomId: { in: chain.roomIds } },
      ] },
    ] }, select: { id: true },
  });
  if (suspect || await tx.approvalInstance.findFirst({ where: {
    companyId, bizScene: 'TENANT_CHECKOUT', bizEntityType: 'ContractTreaty', bizEntityId: { in: chain.contractIds },
    ...(excludeApproval ? { id: { not: excludeApproval } } : {}),
    auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
  }, select: { id: true } })) exchangeReview();
}

const sourceInclude = { items: true, flowAllocations: { include: { flow: { select: {
  companyId: true, tradeDirection: true, isReversed: true, natureCode: true,
} } }, orderBy: { id: 'asc' } } } as const;
type Bill = Prisma.FinanceBillGetPayload<{ include: typeof sourceInclude }>;

function sourceReceipt(companyId: string, bill: Bill, item: FinanceBillItem, cancelledTopUpId?: string): Source {
  if (bill.companyId !== companyId || bill.deletedAt || bill.isInvalid ||
    (bill.billStatus === 'CANCELLED' && item.id !== cancelledTopUpId) || bill.sourceType !== 'CONTRACT_CYCLE' ||
    !bill.contractId || bill.counterpartyType !== 'TENANT' || bill.tradeDirection !== 'RECEIVABLE' ||
    item.companyId !== companyId || item.billId !== bill.id || item.tradeDirection !== 'RECEIVABLE' || !item.amount.gt(0)) exchangeReview();
  const net = billItemAmountsAlreadyNet(bill);
  const face = bill.items.reduce((sum, i) => sum.plus(billItemSettlementAmount(i, net)), toDecimal(0));
  const real = bill.items.reduce((sum, i) => sum.plus(i.realAmount), toDecimal(0));
  if (!face.eq(bill.receivableAmount) || !real.eq(bill.realAmount) || !face.minus(real).eq(bill.debtAmount)) exchangeReview();
  const receipts = bill.flowAllocations.filter(a => a.billItemId === item.id).map(a => {
    if (a.companyId !== companyId || a.flow.companyId !== companyId || a.billId !== bill.id ||
        a.flow.isReversed || a.flow.natureCode === 'REVERSAL' || a.flow.tradeDirection !== 'RECEIVABLE' ||
        !a.allocatedAmount.gt(0)) exchangeReview();
    return { id: a.id, flowId: a.flowId, amount: toMoneyStr(a.allocatedAmount) };
  });
  const received = receipts.reduce((sum, r) => sum.plus(r.amount), toDecimal(0));
  if (!received.eq(item.realAmount) || received.gt(item.amount)) exchangeReview();
  return { contractId: bill.contractId, billId: bill.id, itemId: item.id, amount: toMoneyStr(item.amount), receipts };
}

async function sourceBills(tx: Tx, c: ContractTreaty, prior: Exchange | null) {
  return tx.financeBill.findMany({ where: { companyId: c.companyId, OR: [
    { contractId: c.id }, { id: { in: prior?.sources.map(s => s.billId) ?? [] } },
    { items: { some: { currentRefundContractId: c.id } } },
  ] }, include: sourceInclude, orderBy: { id: 'asc' } });
}

async function verifySources(tx: Tx, c: ContractTreaty, prior: Exchange | null, bills: Bill[], requireFull: boolean,
  cancelledTopUpId?: string) {
  const sources: Source[] = [];
  for (const bill of bills) {
    if (bill.sourceType === 'CHECKOUT_SETTLEMENT') continue;
    if (!prior && bill.contractId === c.id && bill.billTerm === '押金' &&
        (bill.items.length !== 1 || !isDeposit(bill.items[0]))) exchangeReview();
    for (const item of bill.items.filter(isDeposit)) {
      const inherited = prior?.sources.find(s => s.itemId === item.id);
      if (inherited ? item.currentRefundContractId !== c.id : item.currentRefundContractId !== null) exchangeReview();
      if (!inherited) {
        if (bill.contractId !== c.id) exchangeReview();
        if (prior) {
          if (item.id !== prior.openedItemId || !item.amount.eq(prior.openedAmount) || !await tx.contractRentStage.findFirst({
            where: { companyId: c.companyId, contractId: c.id, payCount: 1, generatedBillId: bill.id }, select: { id: true },
          })) exchangeReview();
        } else if (bill.billTerm !== '押金' || bill.items.length !== 1 || sources.length) exchangeReview();
      }
      const source = sourceReceipt(c.companyId, bill, item, cancelledTopUpId);
      if ((requireFull || inherited) && !item.realAmount.eq(item.amount)) exchangeReview();
      if (inherited && (inherited.amount !== source.amount || inherited.billId !== bill.id ||
        inherited.contractId !== bill.contractId || JSON.stringify(inherited.receipts) !== JSON.stringify(source.receipts))) exchangeReview();
      sources.push(source);
    }
  }
  if (prior && sources.length !== prior.sources.length + Number(prior.openedItemId !== null)) exchangeReview();
  if (!sources.reduce((sum, s) => sum.plus(s.amount), toDecimal(0)).eq(c.depositMoney)) exchangeReview();
  if (sources.length) {
    const changes = await tx.financialAuditLog.findMany({ where: {
      companyId: c.companyId, entityType: 'FinanceBill', entityId: { in: sources.map(s => s.billId) }, actionCode: 'BILL_AMOUNT_MODIFIED',
    }, select: { entityId: true, afterState: true } });
    for (const change of changes) {
      const ids = record(change.afterState).changedItemIds;
      if (!Array.isArray(ids) || sources.some(s => s.billId === change.entityId && ids.includes(s.itemId))) exchangeReview();
    }
  }
  return sources.sort((a, b) => a.itemId.localeCompare(b.itemId));
}

export async function prepareExchange(tx: Tx, c: ContractTreaty, nextDeposit: string, targetRoomId: string,
  retainedMixedBillIds: ReadonlySet<string>, verifiedFutureNonRentDebtBillIds: ReadonlySet<string>) {
  const prior = await readExchange(tx, c);
  const bills = (await sourceBills(tx, c, prior)).filter(b => {
    const refundOrTopUp = b.items.filter(i => i.currentRefundContractId !== null || i.id === prior?.openedItemId);
    if (!verifiedFutureNonRentDebtBillIds.has(b.id)) {
      // 保留期首去租的既有处理。
      return !retainedMixedBillIds.has(b.id) || b.billTerm === '押金' || refundOrTopUp.length > 0;
    }
    const inherited = prior?.sources.filter(s => s.billId === b.id || b.items.some(i => i.id === s.itemId)) ?? [];
    if (inherited.some(s => s.billId !== b.id || !b.items.some(i => i.id === s.itemId && isDeposit(i))) ||
        refundOrTopUp.some(i => !isDeposit(i))) exchangeReview();
    // 保留周期单不等于豁免押金验源；只有确认无来源关联的本约杂费单可排除。
    return b.contractId !== c.id || b.billTerm === '押金' || refundOrTopUp.length > 0 || inherited.length > 0;
  });
  const sources = await verifySources(tx, c, prior, bills, true);
  const contractIds = [...new Set([...(prior?.contractIds ?? []), c.id])];
  const roomIds = [...new Set([...(prior?.roomIds ?? []), ...(c.roomId ? [c.roomId] : []), targetRoomId])];
  const difference = toDecimal(nextDeposit).minus(c.depositMoney);
  if (difference.lt(0) || (sources.length && bills.some(b => !b.deletedAt && b.billStatus !== 'CANCELLED' &&
    b.tradeDirection === 'RECEIVABLE' && b.contractId === c.id && b.debtAmount.gt(0)))) exchangeReview();
  if (prior?.sources.length && await tx.financeBill.findFirst({
    where: { companyId: c.companyId, contractId: { in: prior.contractIds.filter(id => id !== c.id) }, tradeDirection: 'RECEIVABLE', deletedAt: null,
      billStatus: { not: 'CANCELLED' }, debtAmount: { gt: 0 } }, select: { id: true },
  })) exchangeReview();
  await assertRefundEvidence(tx, c.companyId, { contractIds, roomIds });
  const unlinkedExpense = await tx.financeBill.findFirst({ where: {
    companyId: c.companyId, sourceType: 'MANUAL_ENTRY', tradeDirection: 'PAYABLE', contractId: null, roomId: null,
  }, select: { id: true } });
  return { version: 1 as const, sources, openedAmount: toMoneyStr(difference), contractIds, roomIds,
    hasUnlinkedExpenseForReview: Boolean(unlinkedExpense) };
}

export async function transferExchangeSources(tx: Tx, sources: Source[], c: ContractTreaty, receiver: string) {
  for (const s of sources) {
    const result = await tx.financeBillItem.updateMany({ where: {
      id: s.itemId, companyId: c.companyId, billId: s.billId, currentRefundContractId: s.contractId === c.id ? null : c.id,
    }, data: { currentRefundContractId: receiver } });
    if (result.count !== 1) exchangeReview();
  }
}

export async function checkoutExchange(tx: Tx, c: ContractTreaty, lock: boolean) {
  const prior = await readExchange(tx, c);
  if (!prior?.sources.length || c.checkoutTypeCode === 'room_exchange') return null;
  const closed = await tx.financialAuditLog.findFirst({ where: {
    companyId: c.companyId, entityType: 'ContractTreaty', entityId: c.id, actionCode: 'CONTRACT_CHECKOUT_EXECUTED',
  }, select: { afterState: true } });
  if (closed) return { consumed: true, sources: prior.sources };
  if (lock) await lockExchangeBills(tx, c);
  // 审批中心批准时当前审批已在同一事务转为 APPROVED。待审期间重看试算只排除本次送审记录。
  const ownApproval = c.contractStatus === 'CHECKING_OUT' && !lock ? await tx.approvalInstance.findFirst({
    where: { companyId: c.companyId, bizScene: 'TENANT_CHECKOUT', bizEntityType: 'ContractTreaty', bizEntityId: c.id,
      auditStatus: { in: ['PENDING', 'IN_REVIEW'] }, payloadSnapshot: { path: ['tenantV2RefundBaseline'], string_starts_with: 'ex1-' } },
    select: { id: true },
  }) : null;
  await assertRefundEvidence(tx, c.companyId, prior, undefined, ownApproval?.id);
  const sources = await verifySources(tx, c, prior, await sourceBills(tx, c, prior), false);
  return { consumed: false, sources };
}

export type CheckoutExchange = Awaited<ReturnType<typeof checkoutExchange>>;

export async function assertExchangeItemsMutable(tx: Tx, companyId: string, items: Pick<FinanceBillItem,
  'id' | 'level1Code' | 'level2Code' | 'currentRefundContractId'>[]) {
  const deposits = items.filter(isDeposit);
  if (!deposits.length) return;
  if (deposits.some(i => i.currentRefundContractId)) exchangeReview();
  const log = await tx.financialAuditLog.findFirst({ where: { companyId, ...exchangeAction,
    NOT: { afterState: { path: ['exchangeDeposit', 'sources'], equals: [] } },
    OR: deposits.map(i => ({ afterState: { path: ['exchangeDeposit', 'openedItemId'], equals: i.id } })),
  }, select: { entityId: true } });
  if (log) exchangeReview();
}

type ConfirmationBill = Pick<Bill, 'id' | 'companyId' | 'contractId' | 'sourceType' | 'tradeDirection' | 'tradeDate' | 'receivableAmount' | 'debtAmount' | 'realAmount'>;
export async function exchangeConfirmation(tx: Tx, bill: ConfirmationBill) {
  if (bill.sourceType !== 'CHECKOUT_SETTLEMENT' || !bill.contractId) return null;
  const log = await tx.financialAuditLog.findFirst({ where: {
    companyId: bill.companyId, entityType: 'ContractTreaty', entityId: bill.contractId, actionCode: 'CONTRACT_CHECKOUT_EXECUTED',
  }, select: { afterState: true } });
  const value = record(log?.afterState ?? null).exchangeConfirmation;
  if (!value) return null;
  const parsed = confirmationSchema.safeParse(value);
  if (!parsed.success || parsed.data.billId !== bill.id) exchangeReview();
  return parsed.data;
}

async function confirmedCancelledTopUp(tx: Tx, c: ContractTreaty, exchange: Exchange, settlement: ConfirmationBill,
  confirmation: z.infer<typeof confirmationSchema>, bills: Bill[]) {
  const { openedItemId } = exchange;
  if (confirmation.topUps.length !== Number(openedItemId !== null)) exchangeReview();
  if (openedItemId === null) return;
  const [topUp] = confirmation.topUps;
  const bill = bills.find(b => b.items.some(i => i.id === openedItemId));
  if (topUp.itemId !== openedItemId || !bill) exchangeReview();
  if (bill.billStatus !== 'CANCELLED') {
    if (topUp.cancellation) exchangeReview();
    return;
  }

  const item = bill.items.find(i => i.id === openedItemId)!;
  const consumed = confirmation.consumedSources.filter(s => s.itemId === item.id);
  // 账期起日和应收日都是数据库 DATE；与退房同日即已到期。首期回链与主押金原流由 verifySources 核对。
  if (!exchange.reSignedHere || !exchange.contractIds.includes(c.id) || settlement.tradeDirection !== 'PAYABLE' ||
      c.contractStatus !== 'SETTLED_CLOSED' || bill.contractId !== c.id ||
      !c.checkoutAt || c.checkoutAt.getTime() !== settlement.tradeDate.getTime() || c.checkoutAt >= c.contractStart ||
      (bill.billPeriodStart ?? bill.tradeDate) <= c.checkoutAt) exchangeReview();

  if (consumed.length !== 1 || consumed[0].receipts.length || exchange.openedAmount !== toMoneyStr(item.amount) ||
      topUp.carried !== '0.00' || !item.arrearsCarryMoney.isZero() || !item.realAmount.isZero() ||
      !bill.realAmount.isZero() || bill.flowAllocations.length || confirmation.transfers.some(t => t.billId === bill.id)) exchangeReview();
  // 分摊的单头和明细是两个外键；还须排除明细指向补差、单头却挂在别单的分摊。
  if (await tx.financeFlowAllocation.findFirst({ where: { companyId: c.companyId, billItemId: item.id },
    select: { id: true } })) exchangeReview();

  const fact = topUp.cancellation;
  if (fact !== undefined) {
    if (!fact || fact.billId !== bill.id || fact.billCode !== bill.billCode || fact.itemId !== item.id ||
        fact.version !== bill.version || topUp.remaining !== '0.00') exchangeReview();
  } else {
    // 旧单开出时是待收 v1；本次取消只能解释一次版本递增。另有账单操作、终止、再换房或转租均转复核。
    if (bill.version !== 2 || topUp.remaining !== exchange.openedAmount) exchangeReview();
    const otherAction = await tx.financialAuditLog.findFirst({ where: { companyId: c.companyId, OR: [
      { entityType: 'FinanceBill', entityId: bill.id },
      { entityType: 'ContractTreaty', entityId: c.id, actionCode: 'CONTRACT_TERMINATED' },
      { ...exchangeAction, beforeState: { path: ['oldContractId'], equals: c.id } },
    ] }, select: { id: true } });
    if (otherAction || await tx.domainOutboxEvent.findFirst({ where: {
      companyId: c.companyId, aggregateType: 'ContractTreaty', eventType: 'contract.subleased',
      payload: { path: ['oldContractId'], equals: c.id },
    }, select: { id: true } })) exchangeReview();
  }
  return item.id;
}

export async function verifyConfirmedPayment(tx: Tx, bill: ConfirmationBill) {
  const confirmation = await exchangeConfirmation(tx, bill);
  if (!confirmation) return;
  const c = await tx.contractTreaty.findUniqueOrThrow({ where: { id: bill.contractId! } });
  const exchange = await readExchange(tx, c);
  if (!exchange || c.companyId !== bill.companyId || confirmation.direction !== bill.tradeDirection ||
      !bill.receivableAmount.eq(confirmation.amount)) exchangeReview();
  await assertRefundEvidence(tx, bill.companyId, exchange, bill.id);
  const bills = await sourceBills(tx, c, exchange);
  const cancelledTopUpId = await confirmedCancelledTopUp(tx, c, exchange, bill, confirmation, bills);
  const sources = await verifySources(tx, c, exchange, bills, false, cancelledTopUpId);
  if (sources.length !== confirmation.consumedSources.length) exchangeReview();
  for (const source of sources) {
    const consumed = confirmation.consumedSources.find(s => s.itemId === source.itemId);
    if (!consumed || source.contractId !== consumed.contractId || source.amount !== consumed.amount || source.billId !== consumed.billId ||
        (source.contractId !== c.id && JSON.stringify(consumed.receipts) !== JSON.stringify(source.receipts)) ||
        consumed.receipts.some(r => !source.receipts.some(a => a.id === r.id && a.flowId === r.flowId && a.amount === r.amount))) exchangeReview();
  }
  const allocations = await tx.financeFlowAllocation.findMany({
    where: { companyId: bill.companyId, billId: bill.id },
    include: { billItem: { select: { tradeDirection: true } }, flow: true },
  });
  const payments = new Map<string, Prisma.Decimal>();
  const receiptsByItem = new Map<string, Prisma.Decimal>();
  for (const a of allocations) {
    if (a.flow.companyId !== bill.companyId || a.flow.tradeDirection !== bill.tradeDirection ||
        a.flow.isReversed || a.flow.natureCode === 'REVERSAL' || !a.allocatedAmount.gt(0)) exchangeReview();
    const amount = a.billItem.tradeDirection === bill.tradeDirection ? a.allocatedAmount : a.allocatedAmount.negated();
    payments.set(a.flowId, (payments.get(a.flowId) ?? new Prisma.Decimal(0)).plus(amount));
    receiptsByItem.set(a.billItemId, (receiptsByItem.get(a.billItemId) ?? new Prisma.Decimal(0)).plus(a.allocatedAmount));
  }
  for (const { flow } of allocations) {
    if (!payments.get(flow.id)?.eq(flow.tradeAmount.plus(flow.companyServiceFee))) exchangeReview();
  }
  const paid = [...payments.values()].reduce((sum, n) => sum.plus(n), new Prisma.Decimal(0));
  if (!paid.eq(bill.realAmount) || !bill.debtAmount.eq(toDecimal(confirmation.amount).minus(paid))) exchangeReview();
  const items = await tx.financeBillItem.findMany({ where: { companyId: bill.companyId, billId: bill.id },
    select: { id: true, tradeDirection: true, amount: true, realAmount: true } });
  const net = items.reduce((sum, item) => {
    if (!item.realAmount.eq(receiptsByItem.get(item.id) ?? 0) || item.realAmount.gt(item.amount)) exchangeReview();
    return item.tradeDirection === bill.tradeDirection ? sum.plus(item.amount) : sum.minus(item.amount);
  }, toDecimal(0));
  if (!net.eq(confirmation.amount)) exchangeReview();
}

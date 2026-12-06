import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { assertNoContactDisplayPlaceholder } from '../../common/zod-validation.pipe';
import { AUTH_CODES, ERROR_CODES, formatReserveCustomerShanghaiDateTime, type CoreBizType } from '@mengine/contracts';
import { Prisma, type EntrustPayoutOrder, type Room } from '@mengine/database';
import {
  addMoney,
  computeAndValidateFourStagePayout,
  computeNetAfterTechnologyServiceFee,
  computeTechnologyServiceFee,
  contractAuditRestriction,
  encryptPii,
  applyQftCashierAutoFinalSkip,
  evaluateFlowAuditTransition,
  TECHNOLOGY_SERVICE_FEE_NAME,
  maskBankAccount,
  NEW_CONTRACT_LIFECYCLE_VERSION,
  REDACTED_MONEY,
  redactAggregate,
  redactSettlementCommentNumbers,
  resolveFieldVisible,
  subMoney,
  toDecimal,
  toMoneyStr,
  toRateStr,
  type FieldRedactionActor,
  type FlowAuditStageName,
  type QftFinanceBalanceSummary,
} from '@mengine/domain-rules';
import {
  assertHousingOperationalInScope,
  assertRoomOperationalInScope,
  assertStoreIdInTenantScope,
  buildEntrustPayoutScopeWhere,
  buildFinanceBillScopeWhere,
  buildFinanceFlowScopeWhere,
  buildInvoiceScopeWhere,
  isUnrestrictedScope,
  lockRoomForUpdate,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { assertWorkStoreWritable, defaultWorkStoreId, workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { carriedBillItemWhere, carriedBillOverdueFields, lastCarriedBillReceipt, lockBillBalance, overdueBillWhere, resolveRoomArrearsDates, updateBillBalance } from './bill-balance';
import { billArrearsCarryAmount, billDecreaseEvidenceInTx, billItemAmountsAlreadyNet, billItemSettlementAmount, billPriceAdjustment, isTenantV2CheckoutBill } from './bill-item-balance';
import { getEarnestUsedAmountInTx } from '../property/earnest-deposit.helper';
import { assertExchangeItemsMutable, exchangeConfirmation, exchangeReview, verifyConfirmedPayment } from '../contract/exchange-deposit';
import { signedAllocationForBillItem } from './finance-allocation-display';
import { buildCheckoutSettlementFlowRemark } from './finance-checkout-remark';
import { summarizeFinanceFlows } from './finance-flow-summary';
import {
  activeStagePayments, activeStageReversalPayments, invalidStageSettlement, stageBillWhere, stageReceiptsByFlow, stageRemarkBillsByFlow,
  stageCandidateWindows, stageFlowBatchSize, stageReversalReplayEvidence, stageSettlementAudit, visibleStageFlowIds, type BillDetailFlow,
} from './landlord-stage-receipt';
export { stageRemarkBillsByFlow } from './landlord-stage-receipt';
import { isReceivedWithoutFlow } from './finance-receipt-display';
import {
  financeBillNameSearchScope,
  financeBillNameSelect,
  flowRemarkBillSelect,
  canViewFlowRemarkName,
  loadFinanceRedactionActor,
  projectFlowRemark,
  quoteFlowRemarkText,
  redactBillAmount,
  redactBillAmounts,
  redactFinanceBillName,
  resolveFinanceBillAmountVisible,
  roomTenantNameSelect,
  type FinanceBillNameShape,
  type FinanceBillRedactionShape,
  type FlowRemark,
} from './finance-bill-redaction';
import { sortBillItemsForSettlement } from './finance-settlement-order';
import { redactLegacyArrearsPayload } from './arrears.service';

export type FinanceBillListFilters = {
  tradeDirection?: string;
  billStatus?: string;
  quickFilter?: string;
  keyword?: string;
  storeId?: string;
  sourceType?: string;
  businessType?: string;
  salesmanMemberId?: string;
  startDate?: string;
  endDate?: string;
};

export type FinanceFlowListFilters = {
  finalAuditStatus?: string;
  ledgerStatus?: string;
  cashierStatus?: string;
  storeId?: string;
  tradeDirection?: string;
  paymentMethodCode?: string;
  natureCode?: string;
  keyword?: string;
  startDate?: string;
  endDate?: string;
};

const flowListMatchSelect = {
  id: true,
  transactionAt: true,
  tradeDirection: true,
  tradeAmount: true,
  natureCode: true,
} satisfies Prisma.FinanceFlowRecordSelect;

type FinanceFlowListMatch = Prisma.FinanceFlowRecordGetPayload<{ select: typeof flowListMatchSelect }>;
const flowListOrder = [{ transactionAt: 'desc' }, { id: 'asc' }] satisfies Prisma.FinanceFlowRecordOrderByWithRelationInput[];

type FlowAuditInput = { stage: FlowAuditStageName; decision: 'APPROVED' | 'REJECTED'; comment?: string | null; version: number };
const auditFlowSelect = {
  id: true, version: true, auditStatus: true, reviewStatus: true, cashierStatus: true, finalAuditStatus: true,
  isReversed: true, natureCode: true, allocations: { select: { billId: true } },
} satisfies Prisma.FinanceFlowRecordSelect;
type AuditFlow = Prisma.FinanceFlowRecordGetPayload<{ select: typeof auditFlowSelect }>;

async function scopedAuditFlows(tx: Prisma.TransactionClient, tenant: TenantContext, ids: string[], stage: FlowAuditStageName) {
  const rows = await tx.financeFlowRecord.findMany({
    where: { AND: [buildFinanceFlowScopeWhere(tenant), { companyId: tenant.companyId, id: { in: ids } }] }, select: auditFlowSelect,
  });
  const byId = new Map(rows.map(f => [f.id, f]));
  if (stage !== 'FINAL_AUDIT' && needsStageFlowScope(tenant) && byId.size < ids.length) {
    const verified = await visibleStageFlowIds(tx, tenant, ids.filter(id => !byId.has(id)));
    if (verified.size) {
      const payments = await tx.financeFlowRecord.findMany({
        where: { companyId: tenant.companyId, id: { in: [...verified] } }, select: auditFlowSelect,
      });
      for (const f of payments) byId.set(f.id, f);
    }
  }
  return byId;
}

function needsStageFlowScope(tenant: TenantContext) {
  return !isUnrestrictedScope(tenant) && (tenant.dataRange === 'SELF' || tenant.dataRange === 'GROUP' ||
    tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED');
}

const payoutOrder = [{ createdAt: 'desc' }, { id: 'asc' }] satisfies Prisma.EntrustPayoutOrderOrderByWithRelationInput[];
const payoutCandidateSelect = { id: true, storeId: true, financeFlowId: true } as const;
type PayoutCandidate = Prisma.EntrustPayoutOrderGetPayload<{ select: typeof payoutCandidateSelect }>;

function resolveFinanceFlowAmountVisible(actor: FieldRedactionActor, flow: { tradeDirection: string }): boolean {
  if (actor.isSuperManager) return true;
  const party = flow.tradeDirection === 'PAYABLE' ? 'LANDLORD' : 'TENANT';
  return resolveFieldVisible(actor, { party, businessType: 'WHOLE', field: 'rent' });
}

export function resolvePayoutAmountVisible(actor: FieldRedactionActor, tenant: TenantContext): boolean {
  return actor.isSuperManager || (Array.isArray(tenant.authCodes) && tenant.authCodes.includes(AUTH_CODES.FINANCE_PAYOUT_MANAGE) &&
    resolveFinanceFlowAmountVisible(actor, { tradeDirection: 'PAYABLE' }));
}

// 原流水手续费既影响自身列，又进入账单额；两列必须同时满足这两个来源的权限。
function payoutFlowAmountVisible(actor: FieldRedactionActor, tenant: TenantContext, payoutVisible: boolean, flow: { tradeDirection: string }) {
  return actor.isSuperManager || (payoutVisible && tenant.authCodes.includes(AUTH_CODES.FINANCE_FLOW_VIEW) &&
    resolveFinanceFlowAmountVisible(actor, flow));
}

type PayoutFourStages = Pick<EntrustPayoutOrder, 'shouldAmount' | 'platformFee' | 'channelFee' | 'finalNetAmount'>;

function projectPayoutFourStages(order: PayoutFourStages, visible: boolean) {
  return {
    shouldAmount: redactBillAmount(order.shouldAmount.toString(), visible),
    platformFee: redactBillAmount(order.platformFee.toString(), visible),
    channelFee: redactBillAmount(order.channelFee.toString(), visible),
    finalNetAmount: redactBillAmount(order.finalNetAmount.toString(), visible),
  };
}

function payoutDisplayAmounts(order: PayoutFourStages & { financeFlow: { payeeServiceFee: Prisma.Decimal } }) {
  const payableAmount = toMoneyStr(order.finalNetAmount);
  const serviceFee = addMoney(order.platformFee, order.channelFee);
  const payeeServiceFee = toMoneyStr(order.financeFlow.payeeServiceFee);
  return {
    payableAmount, serviceFee, payeeServiceFee,
    actualAmount: addMoney(payableAmount, serviceFee),
    billAmount: addMoney(payableAmount, payeeServiceFee),
  };
}

function payoutSubmissionResponse(order: EntrustPayoutOrder, visible: boolean) {
  return {
    id: order.id, orderNo: order.orderNo, batchNo: order.batchNo, financeFlowId: order.financeFlowId,
    ...projectPayoutFourStages(order, visible),
    payeeName: order.payeeName, bankAccountMasked: order.bankAccountMasked,
    orderStatus: order.orderStatus, channelRetMsg: order.channelRetMsg,
  };
}

// 顺着订单自己的流核权。旧授权命中的行不再查证，同流的不同订单仍各自核对门店。
async function visiblePayoutIds(tx: Prisma.TransactionClient, tenant: TenantContext, orders: PayoutCandidate[]) {
  const old = await tx.entrustPayoutOrder.findMany({
    where: { AND: [buildEntrustPayoutScopeWhere(tenant), { companyId: tenant.companyId, id: { in: orders.map(o => o.id) } }] },
    select: { id: true },
  });
  const visible = new Set(old.map(o => o.id));
  if (needsStageFlowScope(tenant)) {
    const missing = orders.filter(o => !visible.has(o.id));
    const verified = await visibleStageFlowIds(tx, tenant, [...new Set(missing.map(o => o.financeFlowId))]);
    if (verified.size) {
      const flows = await tx.financeFlowRecord.findMany({
        where: { companyId: tenant.companyId, id: { in: [...verified] } }, select: { id: true, storeId: true },
      });
      const stores = new Map(flows.map(f => [f.id, f.storeId]));
      for (const o of missing) if (stores.get(o.financeFlowId) === o.storeId) visible.add(o.id);
    }
  }
  return orders.filter(o => visible.has(o.id)).map(o => o.id);
}

async function* scopedPayoutBatches(tx: Prisma.TransactionClient, tenant: TenantContext, filter: Prisma.EntrustPayoutOrderWhereInput) {
  const where = { AND: [filter, { companyId: tenant.companyId, storeId: { in: resolveAllowedStoreIds(tenant)! } }] };
  let cursor: string | undefined;
  for (;;) {
    const rows: PayoutCandidate[] = await tx.entrustPayoutOrder.findMany({
      where, select: payoutCandidateSelect, orderBy: payoutOrder, take: stageFlowBatchSize,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    if (rows.length) yield await visiblePayoutIds(tx, tenant, rows);
    if (rows.length < stageFlowBatchSize) return;
    cursor = rows[rows.length - 1].id;
  }
}

async function* orderedFlowBatches(tx: Prisma.TransactionClient, where: Prisma.FinanceFlowRecordWhereInput) {
  let cursor: string | undefined;
  for (;;) {
    const rows: FinanceFlowListMatch[] = await tx.financeFlowRecord.findMany({
      where, select: flowListMatchSelect, orderBy: flowListOrder, take: stageFlowBatchSize,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    if (rows.length) yield rows;
    if (rows.length < stageFlowBatchSize) return;
    cursor = rows[rows.length - 1].id;
  }
}

export interface CreateBillInput {
  storeId?: string;
  housingId?: string | null;
  roomId?: string | null;
  contractId?: string | null;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  sourceType: 'CONTRACT_CYCLE' | 'DEPOSIT_EARNEST' | 'CHECKOUT_SETTLEMENT' | 'WORK_ORDER' | 'UTILITY_METER' | 'MANUAL_ENTRY' | 'OTHER_INCOME_EXPEND';
  counterpartyType: string;
  counterpartyName: string;
  propertyAddressSnapshot?: string | null;
  billPeriodStart?: string | null;
  billPeriodEnd?: string | null;
  billTerm?: string | null;
  tradeDate: string;
  settleImmediately?: boolean;
  paymentMethodCode?: string;
  transactionAt?: string;
  items: Array<{
    feeSubjectId: string;
    itemTradeDate: string;
    amount: string;
    couponMoney: string;
    earnestMoney: string;
    discountMoney: string;
    rentFreeMoney: string;
    lateMoney: string;
    costBearingParty: 'COMPANY' | 'TENANT' | 'LANDLORD' | 'SHARED';
    remark?: string;
  }>;
}

type CreateRoomArrearsInput = Pick<
  CreateBillInput, 'storeId' | 'housingId'
> & {
  roomId: string;
  counterpartyName?: string;
  tradeDate?: string;
  items: Array<Omit<CreateBillInput['items'][number], 'itemTradeDate'> & { itemTradeDate?: string }>;
};

export interface SettleBillInput {
  walletId?: string | null;
  paymentMethodCode: string;
  tradeAmount: string;
  outTradeNo?: string | null;
  transactionAt: string;
  evidencePictureUrls: string[];
  version: number;
}

export const contractAuditSelect = {
  lifecycleVersion: true, contractStatus: true, signStatus: true, rentType: true,
  isRenewed: true, signedAt: true, beforeAuditStatus: true, afterAuditStatus: true,
} satisfies Prisma.ContractTreatySelect;

const contractRentSubjects = ['rent', 'overdue_rent', 'landlord_rent'];

function isLandlordCycle(bill: { sourceType: string; tradeDirection: string; counterpartyType: string }) {
  return bill.sourceType === 'CONTRACT_CYCLE' && bill.tradeDirection === 'PAYABLE' && bill.counterpartyType === 'LANDLORD';
}

function isStagePaymentCandidate(bill: Parameters<typeof isLandlordCycle>[0] & { items: unknown[]; realAmount: Prisma.Decimal }) {
  return !bill.items.length && isLandlordCycle(bill) && bill.realAmount.gt(0);
}

type SettlementBill = Parameters<typeof billDecreaseEvidenceInTx>[1];

function settlementDebt(bill: SettlementBill) {
  const debt = toDecimal(bill.debtAmount);
  // 在单笔限额或批付跳过零余款之前核对账头，不能把坏账头当作正常的零待付。
  if (!bill.items.length && isLandlordCycle(bill) &&
      (bill.realAmount.lt(0) || bill.realAmount.gt(bill.receivableAmount) ||
       !bill.receivableAmount.minus(bill.realAmount).eq(debt))) invalidStageSettlement();
  return debt;
}

async function assertHeadOnlyStage(tx: Prisma.TransactionClient, bill: SettlementBill) {
  if (bill.items.length || !(await billDecreaseEvidenceInTx(tx, bill)).headOnlyStage) invalidStageSettlement();
}

export function assertContractAllowsFinance(
  contract: Prisma.ContractTreatyGetPayload<{ select: typeof contractAuditSelect }> | null,
  subjectCodes: string[],
) {
  if (!contract) return;
  const restriction = contractAuditRestriction(contract, new Date(), subjectCodes.some((code) => contractRentSubjects.includes(code)));
  if (restriction) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, restriction);
  }
}

export async function getFinancePolicyInTx(tx: Prisma.TransactionClient, companyId: string) {
  const configs = await tx.businessRuleConfig.findMany({
    where: { companyId, scopeType: 'COMPANY', scopeId: companyId, ruleDomain: 'FINANCE_POLICY' },
    orderBy: { updatedAt: 'desc' },
  });
  const merged: Record<string, unknown> = {};
  for (const c of configs.reverse()) {
    Object.assign(merged, (c.rulePayload || {}) as Record<string, unknown>);
  }
  return {
    noUpdateMoney: Boolean(merged.noUpdateMoney ?? merged.forbidModifyReceivable ?? false),
    directDeleteFinance:
      merged.directDeleteFinance !== undefined
        ? Boolean(merged.directDeleteFinance)
        : merged.forbidDirectDeleteFlow !== undefined
          ? !merged.forbidDirectDeleteFlow
          : true,
    pictureSet: Boolean(merged.pictureSet ?? false),
  };
}

@Injectable()
export class FinanceService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private serializeBill(
    b: {
      id: string;
      billCode: string;
      contractId: string | null;
      storeId?: string;
      sourceType?: string;
      tradeDirection: string;
      counterpartyName: string;
      propertyAddressSnapshot: string | null;
      houseCodeSnapshot?: string | null;
      tradeDate: Date;
      billPeriodStart?: Date | null;
      billPeriodEnd?: Date | null;
      receivableAmount: { toString(): string };
      realAmount: { toString(): string };
      debtAmount: { toString(): string };
      lateFeeAmount: { toString(): string };
      billStatus: string;
      syncStatus: string;
      version: number;
      billTerm: string | null;
      isOverdue: boolean;
      overdueDays: number;
      isBadDebt?: boolean;
      badDebtRemark?: string | null;
      isFrozen?: boolean;
      evidencePictures?: Prisma.JsonValue;
      contract?: { counterpartyPhoneMasked: string | null } | null;
      flowAllocations?: Array<{
        allocatedAmount?: { toString(): string };
        flow?: { isReversed?: boolean; transactionAt?: Date } | null;
      }>;
      store?: { storeName: string } | null;
      housing?: {
        businessType: string;
        houseCode: string;
        community?: { areaName: string | null } | null;
      } | null;
      salesman?: { displayName: string } | null;
      butler?: { displayName: string } | null;
    },
    options: { includeCounterpartyPhone?: boolean; includeReceivedWithoutFlow?: boolean; hasStagePayment?: boolean } = {},
  ) {
    const receivedWithoutFlow =
      options.includeReceivedWithoutFlow && b.flowAllocations !== undefined
        ? isReceivedWithoutFlow(
            toMoneyStr(b.realAmount),
            options.hasStagePayment || b.flowAllocations.some((a) => a.flow && !a.flow.isReversed),
          )
        : undefined;
    return {
      id: b.id,
      billCode: b.billCode,
      contractId: b.contractId,
      storeId: b.storeId ?? null,
      storeName: b.store?.storeName ?? null,
      houseCode: b.houseCodeSnapshot || b.housing?.houseCode || null,
      areaName: b.housing?.community?.areaName ?? null,
      businessType: b.housing?.businessType ?? null,
      salesmanName: b.salesman?.displayName ?? null,
      butlerName: b.butler?.displayName ?? null,
      sourceType: b.sourceType ?? 'MANUAL_ENTRY',
      tradeDirection: b.tradeDirection,
      counterpartyName: b.counterpartyName,
      ...(options.includeCounterpartyPhone
        ? { counterpartyPhone: b.contract?.counterpartyPhoneMasked ?? null }
        : {}),
      propertyAddressSnapshot: b.propertyAddressSnapshot,
      billTerm: b.billTerm,
      isOverdue: b.isOverdue,
      overdueDays: b.overdueDays,
      isBadDebt: b.isBadDebt ?? false,
      badDebtRemark: b.badDebtRemark ?? null,
      isFrozen: b.isFrozen ?? false,
      evidencePictures: Array.isArray(b.evidencePictures) ? b.evidencePictures : [],
      ...(receivedWithoutFlow === undefined ? {} : { receivedWithoutFlow }),
      billPeriodStart: b.billPeriodStart?.toISOString().slice(0, 10) ?? null,
      billPeriodEnd: b.billPeriodEnd?.toISOString().slice(0, 10) ?? null,
      tradeDate: b.tradeDate.toISOString().slice(0, 10),
      receivableAmount: toMoneyStr(b.receivableAmount),
      realAmount: toMoneyStr(b.realAmount),
      debtAmount: toMoneyStr(b.debtAmount),
      lateFeeAmount: toMoneyStr(b.lateFeeAmount),
      billStatus: b.billStatus,
      syncStatus: b.syncStatus,
      version: b.version,
    };
  }

  private serializeBillWithRedaction(
    b: Parameters<FinanceService['serializeBill']>[0] & FinanceBillRedactionShape & FinanceBillNameShape,
    actor: FieldRedactionActor,
    tenant: TenantContext,
    hasStagePayment: boolean,
  ) {
    const amountVisible = resolveFinanceBillAmountVisible(actor, tenant, b);
    const serialized = this.serializeBill(b, { includeReceivedWithoutFlow: true, hasStagePayment });
    serialized.counterpartyName = redactFinanceBillName(actor, tenant, b);
    if (!amountVisible) delete serialized.receivedWithoutFlow;
    return redactBillAmounts(serialized, amountVisible);
  }

  resolveFinanceFlowAmountVisible(
    actor: FieldRedactionActor,
    flow: { tradeDirection: string },
  ): boolean {
    return resolveFinanceFlowAmountVisible(actor, flow);
  }

  resolveFlowRemarkAmountVisible(
    actor: FieldRedactionActor,
    tenant: TenantContext,
    flow: {
      tradeDirection: string;
      allocations: { bill: FinanceBillRedactionShape }[];
    },
    stageBill: FinanceBillRedactionShape | undefined,
  ): boolean {
    // 一笔流水只有一份备注。从任一关联账单复制时，都要能安全地按流水号导回。
    return this.resolveFinanceFlowAmountVisible(actor, flow) &&
      flow.allocations.every(({ bill }) => resolveFinanceBillAmountVisible(actor, tenant, bill)) &&
      (!stageBill || resolveFinanceBillAmountVisible(actor, tenant, stageBill));
  }

  private buildFinanceBillListWhere(
    tenant: TenantContext,
    filters: FinanceBillListFilters,
    actor: FieldRedactionActor,
  ): Prisma.FinanceBillWhereInput {
    const scopeWhere = buildFinanceBillScopeWhere(tenant);
    let quickWhere: Prisma.FinanceBillWhereInput = {};
    if (filters.quickFilter === 'UNSETTLED') {
      quickWhere.billStatus = { in: ['PENDING', 'PARTIAL', 'OVERDUE'] };
    } else if (filters.quickFilter === 'PENDING_RECV') {
      quickWhere.tradeDirection = 'RECEIVABLE';
      quickWhere.billStatus = { in: ['PENDING', 'PARTIAL', 'OVERDUE'] };
    } else if (filters.quickFilter === 'PENDING_PAY') {
      quickWhere.tradeDirection = 'PAYABLE';
      quickWhere.billStatus = { in: ['PENDING', 'PARTIAL', 'OVERDUE'] };
    } else if (filters.quickFilter === 'PAID_RECV') {
      quickWhere.tradeDirection = 'RECEIVABLE';
      quickWhere.billStatus = 'SETTLED';
    } else if (filters.quickFilter === 'PAID_PAY') {
      quickWhere.tradeDirection = 'PAYABLE';
      quickWhere.billStatus = 'SETTLED';
    } else if (filters.quickFilter === 'OVERDUE') {
      quickWhere = overdueBillWhere;
    }

    const tradeDirection =
      filters.tradeDirection ||
      (filters.quickFilter === 'RECEIVABLE'
        ? 'RECEIVABLE'
        : filters.quickFilter === 'PAYABLE'
          ? 'PAYABLE'
          : undefined);
    const billStatus = filters.billStatus;

    return {
      AND: [
        scopeWhere,
        quickWhere,
        { deletedAt: null },
        ...(tradeDirection ? [{ tradeDirection: tradeDirection as Prisma.EnumTradeDirectionFilter }] : []),
        ...(billStatus ? [{ billStatus: billStatus as Prisma.EnumBillStatusFilter }] : []),
        workStoreWhere(tenant, filters.storeId),
        ...(filters.sourceType ? [{ sourceType: filters.sourceType as Prisma.EnumBillSourceTypeFilter }] : []),
        ...(filters.salesmanMemberId ? [{ salesmanMemberId: filters.salesmanMemberId }] : []),
        ...(filters.businessType ? [{ housing: { businessType: filters.businessType as Prisma.EnumBusinessTypeFilter } }] : []),
        ...(filters.keyword
          ? [
              {
                OR: [
                  { billCode: { contains: filters.keyword, mode: 'insensitive' as const } },
                  {
                    ...financeBillNameSearchScope(actor, tenant),
                    counterpartyName: { contains: filters.keyword, mode: 'insensitive' as const },
                  },
                  { propertyAddressSnapshot: { contains: filters.keyword, mode: 'insensitive' as const } },
                  { houseCodeSnapshot: { contains: filters.keyword, mode: 'insensitive' as const } },
                ],
              },
            ]
          : []),
        ...(filters.startDate || filters.endDate
          ? [
              {
                tradeDate: {
                  ...(filters.startDate ? { gte: new Date(`${filters.startDate}T00:00:00Z`) } : {}),
                  ...(filters.endDate ? { lte: new Date(`${filters.endDate}T23:59:59Z`) } : {}),
                },
              },
            ]
          : []),
      ],
    };
  }

  private summarizeBillsWithRedaction(
    bills: Array<
      FinanceBillRedactionShape & {
        receivableAmount: { toString(): string };
        realAmount: { toString(): string };
        debtAmount: { toString(): string };
        serviceFeeAmount?: { toString(): string };
        items?: Array<{
          couponMoney: { toString(): string };
          earnestMoney?: { toString(): string };
          discountMoney: { toString(): string };
          level2Code?: string | null;
          remark?: string | null;
          feeSubject?: { subjectName?: string | null } | null;
        }>;
      }
    >,
    visibility: Map<string, boolean>,
  ): QftFinanceBalanceSummary {
    const pick = (predicate: (b: (typeof bills)[number]) => boolean, amountOf: (b: (typeof bills)[number]) => string) =>
      redactAggregate(
        bills
          .filter(predicate)
          .map((b) => ({ amount: amountOf(b), visible: visibility.get(b.id) === true })),
      );

    const offsetOf = (b: (typeof bills)[number]) => {
      const offset = (b.items || []).reduce((sum, it) => {
        return sum.plus(toDecimal(it.couponMoney ?? 0)).plus(toDecimal(it.discountMoney ?? 0));
      }, toDecimal(0));
      return toMoneyStr(offset);
    };
    const couponOf = (b: (typeof bills)[number]) =>
      toMoneyStr((b.items || []).reduce((sum, it) => sum.plus(toDecimal(it.couponMoney ?? 0)), toDecimal(0)));
    const earnestOf = (b: (typeof bills)[number]) =>
      toMoneyStr((b.items || []).reduce((sum, it) => sum.plus(toDecimal(it.earnestMoney ?? 0)), toDecimal(0)));

    const isRecv = (b: (typeof bills)[number]) => b.tradeDirection === 'RECEIVABLE';
    const isPay = (b: (typeof bills)[number]) => b.tradeDirection === 'PAYABLE';

    const incomeReal = pick(isRecv, (b) => toMoneyStr(b.realAmount));
    const incomeReceivable = pick(isRecv, (b) => toMoneyStr(b.receivableAmount));
    const incomeCoupon = pick(isRecv, couponOf);
    const incomeEarnest = pick(isRecv, earnestOf);
    const incomeFee = pick(isRecv, (b) => toMoneyStr(b.serviceFeeAmount ?? 0));
    const expenseReal = pick(isPay, (b) => toMoneyStr(b.realAmount));
    const expensePayable = pick(isPay, (b) => toMoneyStr(b.receivableAmount));
    const expenseFee = pick(isPay, (b) => toMoneyStr(b.serviceFeeAmount ?? 0));
    const redacted = [incomeReceivable, incomeCoupon, incomeEarnest, incomeFee].includes(REDACTED_MONEY);
    const companyOwed = redacted ? REDACTED_MONEY : '0.00';
    const summaryReceived = redacted
      ? REDACTED_MONEY
      : toMoneyStr(
          // 账单应收在抵券写回后已经是扣券净额，不能再减一次 couponMoney。
          toDecimal(incomeReceivable)
            .minus(toDecimal(incomeEarnest))
            .minus(toDecimal(incomeFee))
            .plus(toDecimal(companyOwed)),
        );
    const expenseRedacted = [expensePayable, expenseFee].includes(REDACTED_MONEY);
    const thirdPartyOwed = expenseRedacted ? REDACTED_MONEY : '0.00';
    const summaryPaid = expenseRedacted
      ? REDACTED_MONEY
      : toMoneyStr(toDecimal(expensePayable).plus(toDecimal(expenseFee)).plus(toDecimal(thirdPartyOwed)));

    return {
      income: {
        pendingRecv: pick(isRecv, (b) => toMoneyStr(b.debtAmount)),
        receivable: incomeReceivable,
        offset: pick(isRecv, offsetOf),
        serviceFee: incomeFee,
        received: incomeReal,
        coupon: incomeCoupon,
        earnest: incomeEarnest,
        companyOwed,
        summaryReceived,
      },
      expense: {
        pendingPay: pick(isPay, (b) => toMoneyStr(b.debtAmount)),
        payable: expensePayable,
        offset: pick(isPay, offsetOf),
        serviceFee: expenseFee,
        paid: expenseReal,
        companyOwed: thirdPartyOwed,
        summaryPaid,
      },
    };
  }

  private async resolveFinanceFlowListSearch(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    filters: FinanceFlowListFilters,
    actor: FieldRedactionActor,
    range: Prisma.FinanceFlowRecordWhereInput = {},
  ) {
    const flowScopeWhere = buildFinanceFlowScopeWhere(tenant);
    const natureWhere: Prisma.FinanceFlowRecordWhereInput =
      filters.natureCode === 'REVERSAL'
        ? { OR: [{ isReversed: true }, { natureCode: 'REVERSAL' }] }
        : filters.natureCode === 'NORMAL'
          ? { isReversed: false, natureCode: 'NORMAL' }
          : {};
    const commonWhere: Prisma.FinanceFlowRecordWhereInput = {
      AND: [
        range,
        natureWhere,
        ...(filters.finalAuditStatus
          ? [{ finalAuditStatus: filters.finalAuditStatus as Prisma.EnumFlowAuditStageStatusFilter }]
          : []),
        ...(filters.ledgerStatus ? [{ ledgerStatus: filters.ledgerStatus as Prisma.EnumLedgerStatusFilter }] : []),
        ...(filters.cashierStatus
          ? [{ cashierStatus: filters.cashierStatus as Prisma.EnumFlowAuditStageStatusFilter }]
          : []),
        workStoreWhere(tenant, filters.storeId),
        ...(filters.tradeDirection ? [{ tradeDirection: filters.tradeDirection as Prisma.EnumTradeDirectionFilter }] : []),
        ...(filters.paymentMethodCode ? [{ paymentMethodCode: filters.paymentMethodCode }] : []),
        ...(filters.startDate || filters.endDate
          ? [
              {
                transactionAt: {
                  ...(filters.startDate ? { gte: new Date(`${filters.startDate}T00:00:00Z`) } : {}),
                  ...(filters.endDate ? { lte: new Date(`${filters.endDate}T23:59:59Z`) } : {}),
                },
              },
            ]
          : []),
      ],
    };
    const where = { AND: [commonWhere, flowScopeWhere] };
    const { keyword } = filters;
    if (!keyword) return { where, commonWhere, projectedMatches: [] };

    const nameSearchScope = financeBillNameSearchScope(actor, tenant);
    const hiddenBill = { bill: { isNot: nameSearchScope } };
    const textMatch = { contains: keyword, mode: 'insensitive' as const };
    // 冲正单没有复制原单备注；关联搜索只能读取当前员工数据范围内的原单。
    const reversalOf = (remarkWhere: Prisma.FinanceFlowRecordWhereInput): Prisma.FinanceFlowRecordWhereInput => ({
      natureCode: 'REVERSAL', reversedFrom: { is: { AND: [flowScopeWhere, remarkWhere] } },
    });
    const visibleRemark = {
      remark: textMatch,
      ...(actor.isSuperManager ? {} : {
        OR: [{ remarkTenantName: null }, { allocations: { some: {}, none: hiddenBill } }],
      }),
    };
    const matches: Prisma.FinanceFlowRecordWhereInput[] = [
      { serialNumber: textMatch },
      visibleRemark,
      reversalOf(visibleRemark),
      {
        allocations: {
          some: {
            bill: {
              OR: [
                { ...nameSearchScope, counterpartyName: textMatch },
                { propertyAddressSnapshot: textMatch },
                { houseCodeSnapshot: textMatch },
              ],
            },
          },
        },
      },
    ];
    const directWhere = { AND: [where, { OR: matches }] };
    if (actor.isSuperManager) return { where: directWhere, commonWhere, projectedMatches: [] };

    // 补入可见备注的命中；候选流水仍受相同的门店、状态、日期等条件限制。
    const needsProjection = {
      remarkTemplate: { not: null }, OR: [
        { allocations: { some: hiddenBill } }, { allocations: { none: {} } },
      ],
    };
    const remarkSelect = { remark: true, remarkTenantName: true, remarkTemplate: true } as const;
    const [candidates, reversals] = await Promise.all([
      tx.financeFlowRecord.findMany({
        where: { AND: [where, needsProjection] },
        select: { ...flowListMatchSelect, ...remarkSelect },
      }),
      tx.financeFlowRecord.findMany({
        where: { AND: [where, reversalOf(needsProjection)] },
        select: { ...flowListMatchSelect, reversedFrom: { select: remarkSelect } },
      }),
    ]);
    const searchText = keyword.toLowerCase();
    const matchesRemark = (flow: FlowRemark) => projectFlowRemark(flow, false)?.toLowerCase().includes(searchText);
    const projectedMatches = [
      ...candidates.filter(matchesRemark),
      ...reversals.filter(({ reversedFrom }) => reversedFrom && matchesRemark(reversedFrom)),
    ];
    return { where: directWhere, commonWhere, projectedMatches };
  }

  private async *scopedFlowQueries(
    tx: Prisma.TransactionClient, tenant: TenantContext, actor: FieldRedactionActor, filters: FinanceFlowListFilters,
  ): AsyncGenerator<Prisma.FinanceFlowRecordWhereInput> {
    const text = filters.keyword?.toLowerCase();
    for await (const { range, candidateFlowIds } of stageCandidateWindows(tx, tenant, filters)) {
      const search = await this.resolveFinanceFlowListSearch(tx, tenant, filters, actor, range);
      const ids = await visibleStageFlowIds(tx, tenant, candidateFlowIds, (flow, bill) => {
        if (!text || flow.serialNumber.toLowerCase().includes(text)) return true;
        const remark = projectFlowRemark(flow, canViewFlowRemarkName(actor, tenant, []));
        const visible = this.resolveFlowRemarkAmountVisible(actor, tenant, { tradeDirection: flow.tradeDirection, allocations: [] }, bill);
        const displayed = remark && !visible ? redactSettlementCommentNumbers(remark) : remark;
        return displayed?.toLowerCase().includes(text) ?? false;
      });
      // 每个区间的授权、筛选和去重都在 count、skip、take 之前完成。
      const direct = { OR: [search.where, { companyId: tenant.companyId, AND: [search.commonWhere], id: { in: [...ids] } }] };
      const projected = new Set(search.projectedMatches.map(f => f.id));
      if (projected.size <= stageFlowBatchSize) {
        yield projected.size ? { OR: [direct, { id: { in: [...projected] } }] } : direct;
        continue;
      }
      // 常见姓名关键词可能命中上万条旧流。仍按数据库顺序有界归并，不把整组 ID 放进 SQL。
      const candidates = { AND: [search.commonWhere, { OR: [buildFinanceFlowScopeWhere(tenant), direct] }] };
      for await (const rows of orderedFlowBatches(tx, candidates)) {
        const matches = await tx.financeFlowRecord.findMany({ where: { AND: [direct, { id: { in: rows.map(r => r.id) } }] }, select: { id: true } });
        yield { id: { in: [...matches.map(r => r.id), ...rows.filter(r => projected.has(r.id)).map(r => r.id)] } };
      }
    }
  }

  private async loadFinanceFlowListMatches(
    tx: Prisma.TransactionClient,
    where: Prisma.FinanceFlowRecordWhereInput,
    projectedMatches: FinanceFlowListMatch[],
  ): Promise<FinanceFlowListMatch[]> {
    const directMatches = await tx.financeFlowRecord.findMany({ where, select: flowListMatchSelect });
    if (projectedMatches.length === 0) return directMatches;
    // 按同一份去重结果分页、汇总；常见关键词也无需把全量命中 ID 放进 SQL。
    const byId = new Map(directMatches.map((flow) => [flow.id, flow]));
    for (const flow of projectedMatches) byId.set(flow.id, flow);
    return Array.from(byId.values());
  }

  private serializeFlow(
    f: {
      id: string;
      serialNumber: string;
      outTradeNo: string | null;
      storeId: string;
      store?: { storeName: string } | null;
      wallet?: { walletName: string; sonMerchantNo: string | null } | null;
      tradeDirection: string;
      paymentMethodCode: string;
      natureCode: string;
      tradeAmount: { toString(): string };
      companyServiceFee: { toString(): string };
      tenantServiceFee: { toString(): string };
      payeeServiceFee: { toString(): string };
      auditStatus: string;
      reviewStatus: string;
      cashierStatus: string;
      finalAuditStatus: string;
      ledgerStatus: string;
      isReversed: boolean;
      reversedFromFlowId: string | null;
      reverseReason: string | null;
      remark: string | null;
      remarkTenantName: string | null;
      remarkTemplate: string | null;
      transactionAt: Date;
      createdAt?: Date;
      version: number;
      allocations?: Array<{
        allocatedAmount?: { toString(): string };
        bill: FinanceBillNameShape & {
          id: string;
          billCode: string;
          sourceType: string;
          tradeDirection: string;
          houseCodeSnapshot?: string | null;
          propertyAddressSnapshot: string | null;
          tradeDate?: Date;
        };
        billItem?: {
          level1Code: string;
          level2Code: string;
          tradeDirection: string;
          remark: string | null;
          feeSubject?: { subjectName: string } | null;
        } | null;
      }>;
    },
    tenant: TenantContext,
    actor?: FieldRedactionActor,
  ) {
    const linkedBillMap = new Map<
      string,
      { billId: string; billCode: string; counterpartyName: string; propertyAddressSnapshot: string | null }
    >();
    const itemDetails: Array<{
      subjectName: string;
      level1Code: string;
      level2Code: string;
      itemTradeDirection: string;
      remark: string | null;
      allocatedAmount: string;
    }> = [];
    let houseCode: string | null = null;
    let sourceType: string | null = null;
    let counterpartyName: string | null = null;
    let propertyAddress: string | null = null;
    let billTradeDate: string | null = null;

    for (const a of f.allocations || []) {
      if (a.bill) {
        if (!houseCode && a.bill.houseCodeSnapshot) houseCode = a.bill.houseCodeSnapshot;
        if (!sourceType && a.bill.sourceType) sourceType = a.bill.sourceType;
        const name = actor ? redactFinanceBillName(actor, tenant, a.bill) : a.bill.counterpartyName;
        // 和原来一样，汇总姓名来自第一张姓名非空的关联账单。
        if (!counterpartyName) counterpartyName = a.bill.counterpartyName ? name : a.bill.counterpartyName;
        if (!propertyAddress && a.bill.propertyAddressSnapshot) propertyAddress = a.bill.propertyAddressSnapshot;
        if (!billTradeDate && a.bill.tradeDate) billTradeDate = a.bill.tradeDate.toISOString().slice(0, 10);
        if (!linkedBillMap.has(a.bill.id)) {
          linkedBillMap.set(a.bill.id, {
            billId: a.bill.id,
            billCode: a.bill.billCode,
            counterpartyName: name,
            propertyAddressSnapshot: a.bill.propertyAddressSnapshot,
          });
        }
      }
      if (a.billItem && a.bill) {
        const rawAlloc = a.allocatedAmount ? toMoneyStr(a.allocatedAmount) : toMoneyStr(f.tradeAmount);
        const signed = signedAllocationForBillItem(
          a.bill.tradeDirection as 'PAYABLE' | 'RECEIVABLE',
          a.billItem.tradeDirection as 'PAYABLE' | 'RECEIVABLE',
          rawAlloc,
        );
        itemDetails.push({
          subjectName: a.billItem.feeSubject?.subjectName || a.billItem.level2Code,
          level1Code: a.billItem.level1Code,
          level2Code: a.billItem.level2Code,
          itemTradeDirection: a.billItem.tradeDirection,
          remark: a.billItem.remark,
          allocatedAmount: signed,
        });
      }
    }
    return {
      id: f.id,
      serialNumber: f.serialNumber,
      outTradeNo: f.outTradeNo,
      storeId: f.storeId,
      storeName: f.store?.storeName ?? null,
      walletName: f.wallet?.walletName ?? f.wallet?.sonMerchantNo ?? null,
      houseCode,
      sourceType,
      counterpartyName,
      propertyAddress,
      billTradeDate,
      tradeDirection: f.tradeDirection,
      paymentMethodCode: f.paymentMethodCode,
      natureCode: f.natureCode,
      tradeAmount: toMoneyStr(f.tradeAmount),
      companyServiceFee: toMoneyStr(f.companyServiceFee),
      tenantServiceFee: toMoneyStr(f.tenantServiceFee),
      payeeServiceFee: toMoneyStr(f.payeeServiceFee),
      auditStatus: f.auditStatus,
      reviewStatus: f.reviewStatus,
      cashierStatus: f.cashierStatus,
      finalAuditStatus: f.finalAuditStatus,
      ledgerStatus: f.ledgerStatus,
      isReversed: f.isReversed,
      reversedFromFlowId: f.reversedFromFlowId,
      reverseReason: f.reverseReason,
      remark: actor
        ? projectFlowRemark(f, canViewFlowRemarkName(actor, tenant, f.allocations?.map(({ bill }) => bill) ?? []))
        : f.remark ?? null,
      transactionAt: f.transactionAt.toISOString(),
      createdAt: f.createdAt ? f.createdAt.toISOString().slice(0, 10) : f.transactionAt.toISOString().slice(0, 10),
      linkedBills: Array.from(linkedBillMap.values()),
      itemDetails,
      version: f.version,
    };
  }

  async listBills(tenant: TenantContext, filters: FinanceBillListFilters, page = 1, pageSize = 30) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const where = this.buildFinanceBillListWhere(tenant, filters, actor);

      const [items, total] = await Promise.all([
        tx.financeBill.findMany({
          where,
          include: {
            store: { select: { storeName: true } },
            housing: {
              select: {
                businessType: true,
                houseCode: true,
                community: { select: { areaName: true } },
              },
            },
            salesman: { select: { displayName: true } },
            butler: { select: { displayName: true } },
            room: { select: roomTenantNameSelect },
            items: {
              select: {
                level2Code: true,
                remark: true,
                feeSubject: { select: { subjectName: true } },
              },
            },
            flowAllocations: { select: { allocatedAmount: true, flow: { select: { isReversed: true } } } },
          },
          orderBy: [{ tradeDate: 'desc' }, { createdAt: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.financeBill.count({ where }),
      ]);

      const payments = await activeStagePayments(tx, tenant.companyId, items.filter(isStagePaymentCandidate), false);
      const paidIds = new Set(Array.from(payments.values(), p => p.billId));
      return {
        items: items.map((b) => this.serializeBillWithRedaction(b, actor, tenant, paidIds.has(b.id))),
        total,
      };
    });
  }

  async getBillDetail(
    tenant: TenantContext,
    billId: string,
    options: { redactAmounts?: boolean } = {},
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = buildFinanceBillScopeWhere(tenant);
      const bill = await tx.financeBill.findFirst({
        where: { AND: [scopeWhere, { id: billId }] },
        include: {
          store: { select: { storeName: true } },
          housing: {
            select: {
              houseCode: true,
              businessType: true,
              community: { select: { areaName: true } },
            },
          },
          salesman: { select: { displayName: true } },
          butler: { select: { displayName: true } },
          room: { select: roomTenantNameSelect },
          contract: { select: { counterpartyPhoneMasked: true } },
          items: { include: { feeSubject: { select: { subjectName: true } } } },
          flowAllocations: { include: {
            flow: { include: { allocations: { select: { bill: { select: flowRemarkBillSelect } } } } },
            billItem: { select: { tradeDirection: true } },
          } },
          collectionRecords: {
            orderBy: [{ registeredAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
            include: { registeredBy: { select: { displayName: true } } },
          },
        },
      });
      if (!bill) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance bill not found');
      }
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const amountVisible = options.redactAmounts === false || resolveFinanceBillAmountVisible(actor, tenant, bill);
      const stagePayments = await activeStagePayments(tx, tenant.companyId, isStagePaymentCandidate(bill) ? [bill] : [], false);
      const serializedBill = this.serializeBill(bill, {
        includeCounterpartyPhone: true,
        includeReceivedWithoutFlow: true,
        hasStagePayment: stagePayments.size > 0,
      });
      serializedBill.counterpartyName = redactFinanceBillName(actor, tenant, bill);
      if (!amountVisible) delete serializedBill.receivedWithoutFlow;
      const feeAmount = toMoneyStr(bill.serviceFeeAmount);
      // 手续费的「实收」只对应仍未红冲的线上收款流水。原收款被全额红冲后，
      // 累计收费金额仍保留在账单上（渠道是否退费待实机核对），但详情不得再把它
      // 展示成非零实收，否则会留下「实收 -0.30」的手续费尾巴。
      const reversedServiceFee = new Map<string, ReturnType<typeof toDecimal>>();
      for (const allocation of bill.flowAllocations) {
        if (allocation.flow.isReversed && !reversedServiceFee.has(allocation.flow.id)) {
          reversedServiceFee.set(allocation.flow.id, toDecimal(allocation.flow.companyServiceFee));
        }
      }
      const activeServiceFee = Array.from(reversedServiceFee.values()).reduce(
        (remaining, reversedFee) => {
          const next = remaining.minus(reversedFee);
          return next.isNegative() ? toDecimal(0) : next;
        },
        toDecimal(feeAmount),
      );
      const activeFeeRealAmount = activeServiceFee.isZero() ? '0.00' : `-${toMoneyStr(activeServiceFee)}`;
      let carriedAmount = billArrearsCarryAmount(bill.items);
      if (bill.items.length === 0 && bill.billStatus === 'SETTLED') {
        const carry = await tx.financialAuditLog.findFirst({
          where: { companyId: tenant.companyId, entityType: 'FinanceBill', entityId: bill.id, actionCode: 'BILL_DEBT_MERGED_INTO_CHECKOUT' },
          select: { deltaAmount: true },
          orderBy: { createdAt: 'desc' },
        });
        if (carry?.deltaAmount) carriedAmount = carry.deltaAmount.negated();
      }
      const hasCarriedDebt = carriedAmount.gt(0);
      const amountsAlreadyNet = hasCarriedDebt && billItemAmountsAlreadyNet(bill);
      const detailItems = bill.items.map((it) => ({
        id: it.id,
        billItemCode: it.billItemCode,
        feeSubjectId: it.feeSubjectId,
        subjectName: it.feeSubject?.subjectName ?? it.remark ?? it.level2Code,
        remark: it.remark ?? null,
        itemTradeDate: it.itemTradeDate.toISOString().slice(0, 10),
        level1Code: it.level1Code,
        level2Code: it.level2Code,
        level3Code: it.level3Code,
        amount: redactBillAmount(toMoneyStr(it.amount), amountVisible),
        ...(hasCarriedDebt ? {
          outstandingAmount: redactBillAmount(
            bill.debtAmount.isZero() ? '0.00' : toMoneyStr(
              Prisma.Decimal.max(0, billItemSettlementAmount(it, amountsAlreadyNet).minus(it.realAmount)),
            ),
            amountVisible,
          ),
        } : {}),
        realAmount: redactBillAmount(toMoneyStr(it.realAmount), amountVisible),
        couponMoney: redactBillAmount(toMoneyStr(it.couponMoney), amountVisible),
        earnestMoney: redactBillAmount(toMoneyStr(it.earnestMoney), amountVisible),
        discountMoney: redactBillAmount(toMoneyStr(it.discountMoney), amountVisible),
        rentFreeMoney: redactBillAmount(toMoneyStr(it.rentFreeMoney), amountVisible),
        lateMoney: redactBillAmount(toMoneyStr(it.lateMoney), amountVisible),
        costBearingParty: it.costBearingParty,
      }));
      if (toDecimal(feeAmount).gt(0)) {
        detailItems.push({
          id: `service-fee-${bill.id}`,
          billItemCode: '',
          feeSubjectId: '',
          subjectName: TECHNOLOGY_SERVICE_FEE_NAME,
          remark: '技术服务费比例3‰',
          itemTradeDate: bill.tradeDate.toISOString().slice(0, 10),
          level1Code: '',
          level2Code: '',
          level3Code: null,
          amount: redactBillAmount(`-${feeAmount}`, amountVisible),
          realAmount: redactBillAmount(activeFeeRealAmount, amountVisible),
          couponMoney: '0.00',
          earnestMoney: '0.00',
          discountMoney: '0.00',
          rentFreeMoney: '0.00',
          lateMoney: '0.00',
          costBearingParty: 'TENANT',
        });
      }
      const serializeDetailFlow = (
        flow: BillDetailFlow & { allocations: { bill: FinanceBillNameShape & FinanceBillRedactionShape }[] },
        billItemId: string | null, signedAmount: string, stageBill?: FinanceBillRedactionShape,
      ) => {
        const remark = projectFlowRemark(flow, canViewFlowRemarkName(actor, tenant, flow.allocations.map(({ bill }) => bill)));
        const remarkAmountVisible = this.resolveFlowRemarkAmountVisible(actor, tenant, flow, stageBill);
        return {
          id: flow.id,
          billItemId,
          serialNumber: flow.serialNumber,
          tradeDirection: flow.tradeDirection,
          paymentMethodCode: flow.paymentMethodCode,
          allocatedAmount: redactBillAmount(signedAmount, amountVisible),
          finalAuditStatus: flow.finalAuditStatus,
          isReversed: flow.isReversed,
          transactionAt: flow.transactionAt.toISOString(),
          remark: remark && !remarkAmountVisible ? redactSettlementCommentNumbers(remark) : remark || null,
        };
      };
      return {
        ...redactBillAmounts(serializedBill, amountVisible),
        ...(hasCarriedDebt ? {
          originalReceivableAmount: redactBillAmount(addMoney(bill.receivableAmount, carriedAmount), amountVisible),
        } : {}),
        items: detailItems,
        flows: [
          ...bill.flowAllocations.map(al => serializeDetailFlow(
            al.flow, al.billItemId,
            signedAllocationForBillItem(bill.tradeDirection, al.billItem.tradeDirection, al.allocatedAmount),
          )),
          // 零分摊原流没有关联姓名明细，备注数字仍须同时允许查看原单和流水金额。
          ...Array.from(stagePayments.values(), flow => serializeDetailFlow(
            { ...flow, allocations: [] }, null, toMoneyStr(flow.gross.negated()), bill,
          )),
        ],
        collectionRecords: bill.collectionRecords.map((record) => this.serializeCollectionRecord(record)),
      };
    });
  }

  private serializeCollectionRecord(record: {
    id: string;
    billId: string;
    registeredByMemberId: string;
    registeredAt: Date;
    remark: string;
    createdAt: Date;
    registeredBy?: { displayName: string } | null;
  }) {
    return {
      id: record.id,
      billId: record.billId,
      registeredByMemberId: record.registeredByMemberId,
      registeredByName: record.registeredBy?.displayName ?? '',
      registeredAt: record.registeredAt.toISOString().slice(0, 10),
      remark: record.remark,
      createdAt: record.createdAt.toISOString(),
    };
  }

  private async assertFinanceBillInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    billId: string,
  ): Promise<void> {
    const scopeWhere = buildFinanceBillScopeWhere(tenant);
    const bill = await tx.financeBill.findFirst({
      where: { AND: [scopeWhere, { id: billId }] },
      select: { id: true },
    });
    if (!bill) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance bill not found');
    }
  }

  async listCollectionRecords(
    tenant: TenantContext,
    billId: string,
    options: { all?: boolean } = {},
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await this.assertFinanceBillInScope(tx, tenant, billId);
      const where: Prisma.FinanceCollectionRecordWhereInput = {
        companyId: tenant.companyId,
        billId,
      };
      const [total, records] = await Promise.all([
        tx.financeCollectionRecord.count({ where }),
        tx.financeCollectionRecord.findMany({
          where,
          orderBy: [{ registeredAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          ...(options.all ? {} : { take: 1 }),
          include: { registeredBy: { select: { displayName: true } } },
        }),
      ]);
      return {
        items: records.map((record) => this.serializeCollectionRecord(record)),
        total,
      };
    });
  }

  async createCollectionRecord(
    tenant: TenantContext,
    billId: string,
    input: { remark: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await this.assertFinanceBillInScope(tx, tenant, billId);
      const registeredAt = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
      const record = await tx.financeCollectionRecord.create({
        data: {
          companyId: tenant.companyId,
          billId,
          registeredByMemberId: tenant.memberId,
          registeredAt,
          remark: input.remark,
        },
        include: { registeredBy: { select: { displayName: true } } },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'FinanceCollectionRecord',
        entityId: record.id,
        actionCode: 'COLLECTION_RECORD_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { billId, registeredAt: this.serializeCollectionRecord(record).registeredAt, remark: record.remark },
      });
      return this.serializeCollectionRecord(record);
    });
  }

  async deleteCollectionRecord(tenant: TenantContext, billId: string, recordId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await this.assertFinanceBillInScope(tx, tenant, billId);
      const record = await tx.financeCollectionRecord.findFirst({
        where: { id: recordId, billId, companyId: tenant.companyId },
      });
      if (!record) {
        throw new DomainHttpException(
          HttpStatus.NOT_FOUND,
          ERROR_CODES.NOT_FOUND,
          'Collection record not found',
        );
      }
      await tx.financeCollectionRecord.delete({ where: { id: record.id } });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'FinanceCollectionRecord',
        entityId: record.id,
        actionCode: 'COLLECTION_RECORD_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { billId, registeredAt: record.registeredAt.toISOString().slice(0, 10), remark: record.remark },
      });
      return { id: record.id, deleted: true };
    });
  }

  private flowSerializeInclude = {
    store: { select: { storeName: true } },
    wallet: { select: { walletName: true, sonMerchantNo: true } },
    allocations: {
      include: {
        bill: {
          select: {
            ...flowRemarkBillSelect,
            billCode: true,
            houseCodeSnapshot: true,
            contractId: true,
            roomId: true,
            propertyAddressSnapshot: true,
            tradeDate: true,
          },
        },
        billItem: {
          select: {
            level1Code: true,
            level2Code: true,
            tradeDirection: true,
            remark: true,
            feeSubject: { select: { subjectName: true } },
          },
        },
      },
    },
  } satisfies Prisma.FinanceFlowRecordInclude;

  private async getSettledFlowResponse(tx: Prisma.TransactionClient, tenant: TenantContext, flowId: string) {
    const flow = await tx.financeFlowRecord.findUniqueOrThrow({
      where: { id: flowId },
      include: this.flowSerializeInclude,
    });
    const actor = flow.remarkTenantName !== null || flow.allocations.some(({ bill }) => bill.counterpartyType === 'TENANT')
      ? await loadFinanceRedactionActor(tx, tenant)
      : undefined;
    return this.serializeFlow(flow, tenant, actor);
  }

  /** 审核、反平账的原响应没有账单分摊，但仍可能回传原流水的线上收款备注。 */
  private async redactStoredFlowRemark(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    flow: FlowRemark & { id: string },
    actor?: FieldRedactionActor,
  ) {
    if (tenant.isSuperManager || flow.remarkTenantName === null) return flow.remark;
    const allocations = await tx.financeFlowAllocation.findMany({
      where: { flowId: flow.id },
      select: { bill: { select: financeBillNameSelect } },
    });
    const nameVisible = canViewFlowRemarkName(actor ?? await loadFinanceRedactionActor(tx, tenant), tenant, allocations.map(({ bill }) => bill));
    return projectFlowRemark(flow, nameVisible);
  }

  /** 账单明细里可作为分摊基数的金额字段；amount 可能已是扣券净额，也可能仍是未扣券原额。 */
  private async applySettleAllocationsInTx(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    bill: SettlementBill,
    flowId: string,
    payAmt: ReturnType<typeof toDecimal>,
  ): Promise<void> {
    if (!bill.items.length && isLandlordCycle(bill)) {
      await assertHeadOnlyStage(tx, bill);
      if (payAmt.lte(0) || payAmt.gt(bill.debtAmount)) invalidStageSettlement();
      await appendAuditLog(tx, {
        companyId: tenant.companyId, ...stageSettlementAudit, entityId: flowId,
        actorMemberId: tenant.memberId, requestId: tenant.requestId, deltaAmount: toMoneyStr(payAmt),
        afterState: { billId: bill.id, tradeDirection: bill.tradeDirection },
      });
      return;
    }
    const orderedItems = sortBillItemsForSettlement(bill);
    const offsetDirection = bill.tradeDirection === 'PAYABLE' ? 'RECEIVABLE' : 'PAYABLE';
    const hasOffsetItems = orderedItems.some((item) => item.tradeDirection === offsetDirection);
    const currentDebt = toDecimal(bill.debtAmount);
    const isFullSettlement = payAmt.gte(currentDebt);
    const amountsAlreadyNet = billItemAmountsAlreadyNet(bill);

    if (bill.sourceType === 'CHECKOUT_SETTLEMENT' && bill.tradeDirection === 'RECEIVABLE') {
      // 旧数据可能把应收退房明细方向写反；避免对方向错误或已失衡的单据继续核销。
      const outstanding = orderedItems.reduce((net, item) => {
        const amount = billItemSettlementAmount(item, amountsAlreadyNet).minus(item.realAmount);
        return item.tradeDirection === bill.tradeDirection ? net.plus(amount) : net.minus(amount);
      }, toDecimal(0));
      if (!outstanding.eq(currentDebt)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '退房结算明细的净欠款与账单不一致，无法核销',
        );
      }
    }

    if (hasOffsetItems && isFullSettlement) {
      const primary = orderedItems.filter((item) => item.tradeDirection === bill.tradeDirection);
      const offset = orderedItems.filter((item) => item.tradeDirection === offsetDirection);
      let primaryAlloc = toDecimal(0);
      let offsetAlloc = toDecimal(0);
      for (const item of primary) {
        const outstanding = billItemSettlementAmount(item, amountsAlreadyNet).minus(item.realAmount);
        if (outstanding.lte(0)) continue;
        primaryAlloc = primaryAlloc.plus(outstanding);
        await tx.financeFlowAllocation.create({
          data: {
            companyId: tenant.companyId,
            flowId,
            billId: bill.id,
            billItemId: item.id,
            allocatedAmount: toMoneyStr(outstanding),
          },
        });
        await tx.financeBillItem.update({
          where: { id: item.id },
          data: { realAmount: toMoneyStr(billItemSettlementAmount(item, amountsAlreadyNet)) },
        });
      }
      for (const item of offset) {
        const outstanding = billItemSettlementAmount(item, amountsAlreadyNet).minus(item.realAmount);
        if (outstanding.lte(0)) continue;
        offsetAlloc = offsetAlloc.plus(outstanding);
        await tx.financeFlowAllocation.create({
          data: {
            companyId: tenant.companyId,
            flowId,
            billId: bill.id,
            billItemId: item.id,
            allocatedAmount: toMoneyStr(outstanding),
          },
        });
        await tx.financeBillItem.update({
          where: { id: item.id },
          data: { realAmount: toMoneyStr(billItemSettlementAmount(item, amountsAlreadyNet)) },
        });
      }
      const netAlloc = primaryAlloc.minus(offsetAlloc);
      if (!netAlloc.eq(payAmt)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          `Mixed bill net allocation (${toMoneyStr(netAlloc)}) must equal payment (${toMoneyStr(payAmt)})`,
        );
      }
      return;
    }

    let remaining = payAmt;
    for (const item of orderedItems) {
      if (remaining.lte(0)) break;
      if (hasOffsetItems && item.tradeDirection !== bill.tradeDirection) continue;
      const itemOutstanding = billItemSettlementAmount(item, amountsAlreadyNet).minus(item.realAmount);
      if (itemOutstanding.lte(0)) continue;
      const alloc = remaining.gt(itemOutstanding) ? itemOutstanding : remaining;
      remaining = remaining.minus(alloc);

      await tx.financeFlowAllocation.create({
        data: {
          companyId: tenant.companyId,
          flowId,
          billId: bill.id,
          billItemId: item.id,
          allocatedAmount: toMoneyStr(alloc),
        },
      });
      await tx.financeBillItem.update({
        where: { id: item.id },
        data: { realAmount: addMoney(item.realAmount, alloc) },
      });
    }
  }

  async createBill(tenant: TenantContext, input: CreateBillInput) {
    assertNoContactDisplayPlaceholder(input.counterpartyName, '收付款人');
    const bill = await this.prisma.withTenant(tenant.companyId, (tx) =>
      this.createBillInTx(tx, tenant, input),
    );

    if (input.settleImmediately) {
      const created = await this.getBillDetail(tenant, bill.id, { redactAmounts: false });
      await this.settleBill(tenant, bill.id, `auto-settle-${bill.id}`, {
        paymentMethodCode: input.paymentMethodCode || 'wechat_pay',
        tradeAmount: created.debtAmount,
        transactionAt: input.transactionAt || new Date().toISOString(),
        evidencePictureUrls: [],
        version: created.version,
      });
    }

    return this.getBillDetail(tenant, bill.id);
  }

  async createRoomArrears(tenant: TenantContext, input: CreateRoomArrearsInput) {
    assertNoContactDisplayPlaceholder(input.counterpartyName, '收付款人');
    const datedBill = resolveRoomArrearsDates(input, new Date());
    const bill = await this.prisma.withTenant(tenant.companyId, (tx) =>
      this.createBillInTx(tx, tenant, {
        ...input,
        ...datedBill,
        counterpartyName: input.counterpartyName ?? '',
        sourceType: 'MANUAL_ENTRY',
        tradeDirection: 'RECEIVABLE',
        counterpartyType: 'TENANT',
      }, { linkCurrentRoomTenant: true }),
    );
    return this.getBillDetail(tenant, bill.id);
  }

  private async resolveRoomArrearsContractInTx(
    tx: Prisma.TransactionClient,
    room: Pick<Room, 'id' | 'storeId' | 'housingId' | 'leaseState' | 'activeContractId'>,
  ) {
    const inLease = room.leaseState === 'LEASED' || room.leaseState === 'EXPIRED';
    const findCurrentContractId = async () => {
      if (!inLease) return null;
      const contracts = await tx.contractTreaty.findMany({
        where: {
          roomId: room.id,
          storeId: room.storeId,
          id: room.activeContractId ?? undefined,
          rentType: 'TENANT_RECEIVABLE',
          isRenewed: false,
          deletedAt: null,
          OR: [
            { contractStatus: { in: ['ACTIVE', 'CHECKING_OUT'] } },
            { contractStatus: { in: ['PENDING_AFTER_AUDIT', 'RECTIFYING'] }, signStatus: 'SIGNED' },
          ],
        },
        select: { id: true },
        take: 2,
      });
      if (contracts.length !== 1) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '无法确定房间当前有效租客合同，不能添加欠费');
      }
      return contracts[0].id;
    };
    const contractId = await findCurrentContractId();
    // 与退房按合同 → 房间的顺序加锁，写账前复核归属，避免并发退房或换租错挂欠费。
    if (contractId) {
      await tx.$queryRaw`SELECT id FROM contract_treaties WHERE id = ${contractId}::uuid FOR NO KEY UPDATE`;
    }
    await lockRoomForUpdate(tx, room.id);
    const sameRoom = await tx.room.findFirst({ where: { ...room, deletedAt: null }, select: { id: true } });
    if (!sameRoom || contractId !== await findCurrentContractId()) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '房间租赁状态已变化，请重新打开添加欠费');
    }
    return contractId;
  }

  /**
   * D22 财务页头「记账」弹窗：按收/支分组各生成一张账单，明细写入同一账单。
   * - 已收付 + 保存（生成流水）：按实收付金额结算，线上收款按 D20 计服务费；
   * - 已收付 + 保存（不生成流水）：只把实收付金额落到账单，不生成流水；
   * - 未收付：只建账单，实收付金额按 0。
   */
  async createLedgerEntry(
    tenant: TenantContext,
    input: {
      businessType?: CoreBizType | 'OTHER';
      counterpartyType: 'TENANT' | 'LANDLORD' | 'STAFF' | 'STORE' | 'OTHER';
      propertyAddress: string;
      counterpartyName: string;
      storeId?: string;
      phone?: string;
      billPeriodStart?: string | null;
      billPeriodEnd?: string | null;
      bankCardNo?: string | null;
      bankName?: string | null;
      settled: boolean;
      tradeDate: string;
      entryDate?: string;
      paymentMethodCode?: string;
      imageUrls: string[];
      remark?: string | null;
      rows: Array<{
        direction: 'RECEIVABLE' | 'PAYABLE';
        feeSubjectId: string;
        detailGroup?: string;
        detailItem?: string;
        reasonCategory?: string;
        reason?: string;
        receivableAmount: string;
        realAmount: string;
      }>;
      generateFlow: boolean;
    },
  ) {
    if (input.settled && input.generateFlow && !input.paymentMethodCode) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '保存（生成流水）必须选择交易方式',
      );
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const storeId = input.storeId || defaultWorkStoreId(tenant);
      const directions = (['RECEIVABLE', 'PAYABLE'] as const).filter((direction) =>
        input.rows.some((row) => row.direction === direction),
      );
      let totalReceivable = toDecimal(0);
      let totalReal = toDecimal(0);
      let totalNetReal = toDecimal(0);
      const billIds: string[] = [];
      const billCodes: string[] = [];
      const flowIds: string[] = [];

      for (const direction of directions) {
        const rows = input.rows.filter((row) => row.direction === direction);
        let groupReceivable = toDecimal(0);
        let groupReal = toDecimal(0);
        for (const row of rows) {
          const receivable = toDecimal(row.receivableAmount);
          const real = input.settled ? toDecimal(row.realAmount) : toDecimal(0);
          if (receivable.lte(0)) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '明细应收付金额必须大于 0',
            );
          }
          if (real.isNegative() || real.gt(receivable)) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '明细实收付金额不能为负且不能大于应收付金额',
            );
          }
          groupReceivable = groupReceivable.plus(receivable);
          groupReal = groupReal.plus(real);
        }

        const bill = await this.createBillInTx(tx, tenant, {
          storeId,
          tradeDirection: direction,
          sourceType: 'MANUAL_ENTRY',
          counterpartyType: input.counterpartyType,
          counterpartyName: input.counterpartyName.trim(),
          propertyAddressSnapshot: input.propertyAddress.trim(),
          billPeriodStart: input.billPeriodStart || null,
          billPeriodEnd: input.billPeriodEnd || null,
          billTerm: input.remark?.slice(0, 32) || null,
          tradeDate: input.tradeDate,
          items: rows.map((row) => ({
            feeSubjectId: row.feeSubjectId,
            itemTradeDate: input.tradeDate,
            amount: row.receivableAmount,
            couponMoney: '0.00',
            earnestMoney: '0.00',
            discountMoney: '0.00',
            rentFreeMoney: '0.00',
            lateMoney: '0.00',
            costBearingParty: input.counterpartyType === 'LANDLORD' ? 'LANDLORD' : 'TENANT',
            remark:
              [row.detailGroup, row.detailItem, row.reasonCategory, row.reason, input.remark]
                .filter(Boolean)
                .join(' / ')
                .slice(0, 255) || undefined,
          })),
        }, { ledgerBusinessType: input.businessType === 'OTHER' ? undefined : input.businessType });

        billIds.push(bill.id);
        billCodes.push(bill.billCode);
        totalReceivable = totalReceivable.plus(groupReceivable);
        totalReal = totalReal.plus(groupReal);

        const settleAmount = groupReal.gt(toDecimal(bill.debtAmount))
          ? toDecimal(bill.debtAmount)
          : groupReal;
        if (input.settled && settleAmount.gt(0)) {
          if (input.generateFlow) {
            const flow = await this.settleBillInTx(
              tx,
              tenant,
              bill.id,
              `ledger-entry-${bill.id}-${randomUUID()}`,
              {
                paymentMethodCode: input.paymentMethodCode || 'cash',
                tradeAmount: toMoneyStr(settleAmount),
                transactionAt: new Date(`${input.entryDate || input.tradeDate}T00:00:00.000Z`).toISOString(),
                evidencePictureUrls: input.imageUrls,
                version: bill.version,
              },
            );
            flowIds.push(flow.id);
            // 线上收款时流水 tradeAmount 是扣服务费后的净额，弹窗「实收付」按净额回显。
            totalNetReal = totalNetReal.plus(toDecimal(flow.tradeAmount));
          } else {
            await this.markBillReceivedWithoutFlowInTx(tx, tenant, bill.id, toMoneyStr(settleAmount));
            totalNetReal = totalNetReal.plus(settleAmount);
          }
        }
      }

      const remaining = input.settled ? totalReceivable.minus(totalReal) : totalReceivable;
      await appendOutboxEvent(tx, tenant.companyId, 'Company', tenant.companyId, 'finance.ledger_entry_created', {
        billIds,
        flowIds,
        totalReceivable: toMoneyStr(totalReceivable),
        totalReal: toMoneyStr(totalReal),
        totalNetReal: toMoneyStr(totalNetReal),
      });

      return {
        billIds,
        billCodes,
        flowIds,
        totalReceivable: toMoneyStr(totalReceivable),
        totalReal: toMoneyStr(totalNetReal),
        remaining: toMoneyStr(remaining.isNegative() ? 0 : remaining),
        generatedFlow: input.settled && input.generateFlow && flowIds.length > 0,
      };
    });
  }

  /**
   * 建账单的可复用实现：事务由调用方提供（快速记账需要与结算同事务）。
   * 公开的 createBill 仍自行开事务，其它入口提交语义不变。
   */
  async createBillInTx(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    input: CreateBillInput,
    options?: { linkCurrentRoomTenant?: boolean; ledgerBusinessType?: CoreBizType },
  ) {
    const storeId = input.storeId ?? defaultWorkStoreId(tenant);
    const linkedStore = workStoreWhere(tenant, storeId);
    assertWorkStoreWritable(tenant, storeId);

    const store = await tx.storeFront.findFirst({ where: { id: storeId, deletedAt: null }, select: { id: true } });
    if (!store) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标门店不存在');
    }
    let contractId = input.contractId ?? null;
    let counterpartyName = input.counterpartyName;
    if (input.roomId) {
      const roomWhere = { id: input.roomId, ...linkedStore, deletedAt: null };
      const room = await tx.room.findFirst({
        where: roomWhere,
        select: { id: true, storeId: true, housingId: true, leaseState: true, activeContractId: true },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选门店下的关联房间不存在');
      }
      await assertRoomOperationalInScope(tx, tenant, room.id);
      if (options?.linkCurrentRoomTenant) {
        if (input.housingId && input.housingId !== room.housingId) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '关联房源与房间不匹配');
        }
        contractId = await this.resolveRoomArrearsContractInTx(tx, room);
      }
    }
    if (input.housingId) {
      const housing = await tx.housing.findFirst({
        where: { id: input.housingId, ...linkedStore, deletedAt: null },
        select: { id: true },
      });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选门店下的关联房源不存在');
      }
      await assertHousingOperationalInScope(tx, tenant, housing.id);
    }
    if (options?.linkCurrentRoomTenant && !contractId && !counterpartyName) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '请输入收费对象姓名');
    }
    const subjectIds = Array.from(new Set(input.items.map((i) => i.feeSubjectId)));
    const subjects = await tx.feeSubject.findMany({ where: { id: { in: subjectIds } } });
    const subjMap = new Map(subjects.map((s) => [s.id, s]));
    if (contractId) {
      const contract = await tx.contractTreaty.findFirst({
        where: { id: contractId, ...linkedStore, deletedAt: null },
        select: { ...contractAuditSelect, storeId: true, roomId: true, housingId: true, counterpartyNameSnapshot: true },
      });
      if (!contract) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联合同不存在');
      }
      assertStoreIdInTenantScope(tenant, contract.storeId, '关联合同不存在或超出数据权限范围');
      if (contract.roomId) {
        await assertRoomOperationalInScope(tx, tenant, contract.roomId, '关联合同不存在或超出数据权限范围');
      } else if (contract.housingId) {
        await assertHousingOperationalInScope(tx, tenant, contract.housingId, '关联合同不存在或超出数据权限范围');
      }
      if (
        options?.linkCurrentRoomTenant &&
        contract.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION &&
        contract.contractStatus === 'CHECKING_OUT'
      ) {
        // 新版审批按已冻结金额开单；审批待审时新增欠费会漏过该次结算。
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '退房结算已冻结，请先处理退房审批再添加欠费');
      }
      assertContractAllowsFinance(contract, subjects.map((subject) => subject.subjectCode));
      if (options?.linkCurrentRoomTenant) counterpartyName = contract.counterpartyNameSnapshot;
    }

    let totalReceivable = toDecimal('0.00');
    let totalLate = toDecimal('0.00');
    for (const it of input.items) {
      const subject = subjMap.get(it.feeSubjectId);
      if (!subject) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `Unknown feeSubjectId ${it.feeSubjectId}`);
      }
      if (
        options?.linkCurrentRoomTenant &&
        (!subject.isActive || (subject.tradeDirection !== null && subject.tradeDirection !== input.tradeDirection))
      ) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '请选择有效的应收科目');
      }
      const net = toDecimal(it.amount)
        .minus(it.couponMoney)
        .minus(it.earnestMoney)
        .minus(it.discountMoney)
        .minus(it.rentFreeMoney);
      totalReceivable = totalReceivable.plus(net.isNegative() ? 0 : net);
      totalLate = totalLate.plus(it.lateMoney);
    }

    const receivableStr = toMoneyStr(totalReceivable);
    const bill = await tx.financeBill.create({
      data: {
        companyId: tenant.companyId,
        billCode: `ZD-${Date.now().toString().slice(-8)}-${randomUUID().slice(0, 4).toUpperCase()}`,
        storeId,
        housingId: input.housingId ?? null,
        roomId: input.roomId ?? null,
        contractId,
        sourceType: input.sourceType,
        ledgerBusinessType: options?.ledgerBusinessType,
        tradeDirection: input.tradeDirection,
        counterpartyType: input.counterpartyType,
        counterpartyName,
        propertyAddressSnapshot: input.propertyAddressSnapshot ?? null,
        billPeriodStart: input.billPeriodStart ? new Date(`${input.billPeriodStart}T00:00:00Z`) : null,
        billPeriodEnd: input.billPeriodEnd ? new Date(`${input.billPeriodEnd}T00:00:00Z`) : null,
        billTerm: input.billTerm ?? null,
        tradeDate: new Date(`${input.tradeDate}T00:00:00Z`),
        receivableAmount: receivableStr,
        realAmount: '0.00',
        debtAmount: receivableStr,
        lateFeeAmount: toMoneyStr(totalLate),
        billStatus: 'PENDING',
        salesmanMemberId: tenant.memberId,
      },
    });

    for (const it of input.items) {
      const s = subjMap.get(it.feeSubjectId)!;
      await tx.financeBillItem.create({
        data: {
          companyId: tenant.companyId,
          billId: bill.id,
          billItemCode: `ZDMX-${randomUUID().slice(0, 8).toUpperCase()}`,
          feeSubjectId: s.id,
          level1Code: s.groupCode,
          level2Code: s.subjectCode,
          tradeDirection: input.tradeDirection,
          itemTradeDate: new Date(`${it.itemTradeDate}T00:00:00Z`),
          periodStart: input.billPeriodStart ? new Date(`${input.billPeriodStart}T00:00:00Z`) : null,
          periodEnd: input.billPeriodEnd ? new Date(`${input.billPeriodEnd}T00:00:00Z`) : null,
          amount: it.amount,
          couponMoney: it.couponMoney,
          earnestMoney: it.earnestMoney,
          discountMoney: it.discountMoney,
          rentFreeMoney: it.rentFreeMoney,
          lateMoney: it.lateMoney,
          costBearingParty: it.costBearingParty,
          remark: it.remark ?? null,
        },
      });
    }

    await appendOutboxEvent(tx, tenant.companyId, 'FinanceBill', bill.id, 'bill.created', {
      billCode: bill.billCode,
      receivableAmount: receivableStr,
    });

    return bill;
  }

  private assertIdempotencyKey(idempotencyKey?: string): string {
    if (!idempotencyKey || idempotencyKey.trim().length < 16) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Idempotency-Key header (>= 16 chars) is required',
      );
    }
    return idempotencyKey.trim();
  }

  async settleBill(
    tenant: TenantContext,
    billId: string,
    idempotencyKeyHeader: string | undefined,
    input: SettleBillInput,
  ) {
    const idempotencyKey = this.assertIdempotencyKey(idempotencyKeyHeader);

    return this.prisma.withTenant(tenant.companyId, (tx) =>
      this.settleBillInTx(tx, tenant, billId, idempotencyKey, input),
    );
  }

  /**
   * 结算的可复用实现：事务由调用方提供，交易方式/凭证/金额/版本/状态校验保持不变。
   * 公开的 settleBill 仍自行开事务，其它入口提交语义不变。
   */
  async settleBillInTx(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    billId: string,
    idempotencyKey: string,
    input: SettleBillInput,
  ) {
    const billScopeWhere = buildFinanceBillScopeWhere(tenant);
    const flowScopeWhere = buildFinanceFlowScopeWhere(tenant);
    await lockBillBalance(tx, billId);
    const existingFlow = await tx.financeFlowRecord.findFirst({
      where: { idempotencyKey },
    });
    if (existingFlow) {
      if (tenant.workContextOptions || !isUnrestrictedScope(tenant)) {
        const inScope = await tx.financeFlowRecord.findFirst({
          where: { AND: [flowScopeWhere, { id: existingFlow.id }] },
          select: { id: true },
        });
        if (!inScope) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance bill not found');
        }
      }
      return this.getSettledFlowResponse(tx, tenant, existingFlow.id);
    }

    const bill = await tx.financeBill.findFirst({
      where: { AND: [billScopeWhere, { id: billId }] },
      include: {
        items: {
          include: { feeSubject: { select: { subjectCode: true, subjectName: true } } },
          orderBy: { createdAt: 'asc' },
        },
        contract: { select: contractAuditSelect },
      },
    });
    if (!bill) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance bill not found');
    }
    assertContractAllowsFinance(bill.contract, bill.items.map((item) => item.feeSubject.subjectCode));
    if (bill.version !== input.version) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Bill version mismatch');
    }
    if (bill.billStatus === 'SETTLED' || bill.billStatus === 'CANCELLED') {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, `Cannot settle bill in status ${bill.billStatus}`);
    }

    const policy = await getFinancePolicyInTx(tx, tenant.companyId);
    if (policy.pictureSet && input.evidencePictureUrls.length === 0) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '企业财务风控规则已开启「记账/平账必填凭证图片」，请至少提供 1 张凭证 URL',
      );
    }

    const payAmt = toDecimal(input.tradeAmount);
    const currentDebt = settlementDebt(bill);
    await verifyConfirmedPayment(tx, bill);
    if (payAmt.lte(0) || payAmt.gt(currentDebt)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `tradeAmount (${payAmt.toFixed(2)}) must be > 0 and <= debtAmount (${currentDebt.toFixed(2)})`,
      );
    }

    const checkoutRemark =
      bill.sourceType === 'CHECKOUT_SETTLEMENT'
        ? buildCheckoutSettlementFlowRemark(bill.items, isTenantV2CheckoutBill(bill) ? 'PAYABLE' : bill.tradeDirection)
        : null;
    // D20：线上收款按收款总额 × 商户钱包费率（种子 3‰）计「信息技术服务费（商户）」，
    // 四舍五入到分。账单「已收金额」记原额（payAmt），流水「实收付金额」记扣费后净额。
    const isOnlineCollection =
      bill.tradeDirection === 'RECEIVABLE' &&
      (input.paymentMethodCode === 'online_collect' ||
        (Boolean(input.walletId) && ['wechat_pay', 'alipay'].includes(input.paymentMethodCode)));
    let walletId = input.walletId ?? null;
    let channelFeeRate = '0';
    if (isOnlineCollection) {
      const wallet = walletId
        ? await tx.paymentMerchantWallet.findFirst({
            where: { id: walletId, companyId: tenant.companyId, isActive: true },
            select: { id: true, channelFeeRate: true },
          })
        : await tx.paymentMerchantWallet.findFirst({
            where: { companyId: tenant.companyId, isActive: true, channelFeeRate: { gt: 0 } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, channelFeeRate: true },
          });
      if (wallet) {
        walletId = wallet.id;
        channelFeeRate = wallet.channelFeeRate.toString();
      }
    }
    const serviceFee = computeTechnologyServiceFee(payAmt, channelFeeRate);
    const netAmount = computeNetAfterTechnologyServiceFee(payAmt, channelFeeRate);
    const hasServiceFee = toDecimal(serviceFee).gt(0);
    const onlineRemark = hasServiceFee && !checkoutRemark
      ? this.buildOnlineCollectionRemark(bill, input, netAmount, serviceFee)
      : null;
    const flow = await tx.financeFlowRecord.create({
      data: {
        companyId: tenant.companyId,
        serialNumber: `LS-${Date.now().toString().slice(-8)}-${randomUUID().slice(0, 4).toUpperCase()}`,
        outTradeNo: input.outTradeNo ?? null,
        walletId,
        storeId: bill.storeId,
        tradeDirection: bill.tradeDirection,
        paymentMethodCode: input.paymentMethodCode,
        natureCode: 'NORMAL',
        tradeAmount: netAmount,
        companyServiceFee: serviceFee,
        ...(onlineRemark ?? { remark: checkoutRemark }),
        idempotencyKey,
        transactionAt: new Date(input.transactionAt),
      },
    });

    // 分摊按账单原额，保证账单明细「实收」为未扣服务费的原额。
    await this.applySettleAllocationsInTx(tx, tenant, bill, flow.id, payAmt);

    const nextReal = toDecimal(bill.realAmount).plus(payAmt);
    const nextDebt = toDecimal(bill.receivableAmount).minus(nextReal);
    const nextStatus = nextDebt.lte(0) ? 'SETTLED' : 'PARTIAL';

    await updateBillBalance(tx, bill, {
      realAmount: toMoneyStr(nextReal),
      debtAmount: toMoneyStr(nextDebt.isNegative() ? 0 : nextDebt),
      billStatus: nextStatus,
      ...(hasServiceFee
        ? { serviceFeeAmount: addMoney(bill.serviceFeeAmount, serviceFee) }
        : {}),
      ...(input.evidencePictureUrls.length > 0 ? { evidencePictures: input.evidencePictureUrls } : {}),
    });

    await appendAuditLog(tx, {
      companyId: tenant.companyId,
      entityType: 'FinanceBill',
      entityId: bill.id,
      actionCode: 'BILL_SETTLED',
      actorMemberId: tenant.memberId,
      requestId: tenant.requestId,
      deltaAmount: toMoneyStr(payAmt),
      afterState: {
        flowId: flow.id,
        nextStatus,
        debtAmount: toMoneyStr(nextDebt),
        ...(hasServiceFee ? { serviceFeeAmount: serviceFee } : {}),
      },
    });

    await appendOutboxEvent(tx, tenant.companyId, 'FinanceFlowRecord', flow.id, 'flow.settled', {
      billId: bill.id,
      tradeAmount: netAmount,
      ...(hasServiceFee ? { serviceFeeAmount: serviceFee } : {}),
    });

    return this.getSettledFlowResponse(tx, tenant, flow.id);
  }

  /**
   * D20：线上收款流水备注。费用项按账单顺序编号，最后一项固定为负数的
   * 「信息技术服务费（商户）」，与采集样例
   * 「【应收账单】日期收取{姓名}{净额}元,1:【房租】...;N:【信息技术服务费（商户）】-x元;」一致。
   */
  private buildOnlineCollectionRemark(
    bill: Prisma.FinanceBillGetPayload<{
      include: { items: { include: { feeSubject: { select: { subjectCode: true; subjectName: true } } } } };
    }>,
    input: SettleBillInput,
    netAmount: string,
    serviceFee: string,
  ) {
    const paidAt = input.transactionAt.slice(0, 10);
    const itemLines = bill.items
      .map(
        (item, index) =>
          `${index + 1}:【${item.feeSubject?.subjectName ?? item.remark ?? '费用'}】${toMoneyStr(item.amount)}元;`,
      )
      .join('');
    const feeLine = `${bill.items.length + 1}:【${TECHNOLOGY_SERVICE_FEE_NAME}】-${serviceFee}元;`;
    const lead = `【应收账单】${paidAt}收取`;
    const prefix = lead + bill.counterpartyName;
    let suffix = `${netAmount}元,${itemLines}${feeLine}`;
    // 备注字段上限 255：优先保留首句与末尾服务费行，避免服务费被截掉。
    if (prefix.length + suffix.length > 255) {
      const keep = Math.max(0, 255 - prefix.length - feeLine.length - 1);
      suffix = `${suffix.slice(0, keep)}…${feeLine}`;
    }
    return {
      remark: prefix + suffix,
      ...(bill.counterpartyType === 'TENANT' && bill.counterpartyName && {
        remarkTenantName: bill.counterpartyName,
        remarkTemplate: `${quoteFlowRemarkText(lead)}%n${quoteFlowRemarkText(suffix)}`,
      }),
    };
  }

  async markBillReceivedWithoutFlow(tenant: TenantContext, billId: string, tradeAmount: string) {
    return this.prisma.withTenant(tenant.companyId, (tx) =>
      this.markBillReceivedWithoutFlowInTx(tx, tenant, billId, tradeAmount),
    );
  }

  /**
   * 标记实收（不生成流水）的可复用实现：事务由调用方提供。
   * 公开的 markBillReceivedWithoutFlow 仍自行开事务，其它入口提交语义不变。
   */
  async markBillReceivedWithoutFlowInTx(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    billId: string,
    tradeAmount: string,
  ) {
    await lockBillBalance(tx, billId);
    const bill = await tx.financeBill.findFirst({
      where: { AND: [buildFinanceBillScopeWhere(tenant), { id: billId }] },
      include: { items: { orderBy: { id: 'asc' } } },
    });
    if (!bill) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance bill not found');
    }
    if (bill.billStatus === 'SETTLED' || bill.billStatus === 'CANCELLED') {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.STATE_TRANSITION_INVALID,
        `Cannot settle bill in status ${bill.billStatus}`,
      );
    }
    const payAmt = toDecimal(tradeAmount);
    if (await exchangeConfirmation(tx, bill)) exchangeReview();
    const currentDebt = toDecimal(bill.debtAmount);
    if (payAmt.lte(0) || payAmt.gt(currentDebt)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `tradeAmount (${payAmt.toFixed(2)}) must be > 0 and <= debtAmount (${currentDebt.toFixed(2)})`,
      );
    }

    let remaining = payAmt;
    const amountsAlreadyNet = billItemAmountsAlreadyNet(bill);
    for (const item of bill.items) {
      if (remaining.lte(0)) break;
      const itemAmount = billItemSettlementAmount(item, amountsAlreadyNet);
      const itemDebt = itemAmount.minus(item.realAmount);
      if (itemDebt.lte(0)) continue;
      const alloc = remaining.gt(itemDebt) ? itemDebt : remaining;
      await assertExchangeItemsMutable(tx, tenant.companyId, [item]);
      await tx.financeBillItem.update({
        where: { id: item.id },
        data: { realAmount: toMoneyStr(toDecimal(item.realAmount).plus(alloc)) },
      });
      remaining = remaining.minus(alloc);
    }

    const nextReal = toDecimal(bill.realAmount).plus(payAmt);
    const nextDebt = toDecimal(bill.receivableAmount).minus(nextReal);
    const nextStatus = nextDebt.lte(0) ? 'SETTLED' : 'PARTIAL';
    await updateBillBalance(tx, bill, {
      realAmount: toMoneyStr(nextReal),
      debtAmount: toMoneyStr(nextDebt.isNegative() ? 0 : nextDebt),
      billStatus: nextStatus,
    });

    await appendAuditLog(tx, {
      companyId: tenant.companyId,
      entityType: 'FinanceBill',
      entityId: bill.id,
      actionCode: 'BILL_RECEIVED_WITHOUT_FLOW',
      actorMemberId: tenant.memberId,
      requestId: tenant.requestId,
      deltaAmount: toMoneyStr(payAmt),
      afterState: { nextStatus, debtAmount: toMoneyStr(nextDebt) },
    });
    await appendOutboxEvent(tx, tenant.companyId, 'FinanceBill', bill.id, 'bill.received_without_flow', {
      tradeAmount: toMoneyStr(payAmt),
      nextStatus,
    });

    return {
      billId: bill.id,
      realAmount: toMoneyStr(nextReal),
      debtAmount: toMoneyStr(nextDebt.isNegative() ? 0 : nextDebt),
      billStatus: nextStatus,
    };
  }

  async batchSettleBills(
    tenant: TenantContext,
    idempotencyKeyHeader: string | undefined,
    input: { billIds: string[]; paymentMethodCode: string; transactionAt: string },
  ) {
    const baseKey = this.assertIdempotencyKey(idempotencyKeyHeader);
    const generatedFlowIds: string[] = [];

    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const billScopeWhere = buildFinanceBillScopeWhere(tenant);
      for (const id of [...new Set(input.billIds.map((id) => id.toLowerCase()))].sort()) {
        await lockBillBalance(tx, id);
      }
      const bills = await tx.financeBill.findMany({
        where: { AND: [billScopeWhere, { id: { in: input.billIds } }] },
        include: { items: { include: { feeSubject: { select: { subjectCode: true } } } }, contract: { select: contractAuditSelect } },
      });
      if (bills.length === 0) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'No matching bills found to settle');
      }

      for (const bill of bills) {
        const key = `${baseKey}:${bill.id}`;
        const existing = await tx.financeFlowRecord.findFirst({ where: { idempotencyKey: key } });
        if (existing) {
          generatedFlowIds.push(existing.id);
          continue;
        }
        if (bill.billStatus === 'SETTLED' || bill.billStatus === 'CANCELLED') continue;
        const debt = settlementDebt(bill);
        await verifyConfirmedPayment(tx, bill);
        if (debt.lte(0)) continue;

        assertContractAllowsFinance(bill.contract, bill.items.map((item) => item.feeSubject.subjectCode));
        const flow = await tx.financeFlowRecord.create({
          data: {
            companyId: tenant.companyId,
            serialNumber: `LS-BAT-${randomUUID().slice(0, 8).toUpperCase()}`,
            storeId: bill.storeId,
            tradeDirection: bill.tradeDirection,
            paymentMethodCode: input.paymentMethodCode,
            tradeAmount: toMoneyStr(debt),
            idempotencyKey: key,
            transactionAt: new Date(input.transactionAt),
          },
        });

        await this.applySettleAllocationsInTx(tx, tenant, bill, flow.id, debt);

        await updateBillBalance(tx, bill, {
          realAmount: bill.receivableAmount, debtAmount: '0.00', billStatus: 'SETTLED',
        });
        generatedFlowIds.push(flow.id);
      }
    });

    return { settledCount: generatedFlowIds.length, generatedFlowIds };
  }

  private assertFlowStagePermission(tenant: TenantContext, stage: FlowAuditStageName) {
    if (tenant.isSuperManager) return;
    if (stage === 'AUDIT' || stage === 'REVIEW') {
      if (!tenant.authCodes.includes(AUTH_CODES.FINANCE_FLOW_AUDIT)) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          'Missing finance:flow:audit permission for AUDIT/REVIEW stage',
        );
      }
    }
    if (stage === 'CASHIER' || stage === 'FINAL_AUDIT') {
      if (!tenant.authCodes.includes(AUTH_CODES.FINANCE_FLOW_CASHIER_FINAL)) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          'Missing finance:flow:cashier_final permission for CASHIER/FINAL_AUDIT stage',
        );
      }
    }
  }

  async getBillsBalanceSummary(tenant: TenantContext, filters: FinanceBillListFilters) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const where: Prisma.FinanceBillWhereInput = {
        AND: [this.buildFinanceBillListWhere(tenant, filters, actor), { billStatus: { not: 'CANCELLED' } }],
      };
      const bills = await tx.financeBill.findMany({
        where,
        include: {
          housing: { select: { businessType: true } },
          items: {
            select: {
              couponMoney: true,
              earnestMoney: true,
              discountMoney: true,
              level2Code: true,
              remark: true,
              feeSubject: { select: { subjectName: true } },
            },
          },
        },
      });
      const visibility = new Map<string, boolean>();
      for (const bill of bills) {
        visibility.set(bill.id, resolveFinanceBillAmountVisible(actor, tenant, bill));
      }
      return this.summarizeBillsWithRedaction(bills, visibility);
    });
  }

  async getFlowListSummary(tenant: TenantContext, filters: FinanceFlowListFilters) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      if (needsStageFlowScope(tenant)) {
        const total = summarizeFinanceFlows([]);
        for await (const where of this.scopedFlowQueries(tx, tenant, actor, filters)) {
          for await (const batch of orderedFlowBatches(tx, where)) {
            const part = summarizeFinanceFlows(batch.map(f => ({ ...f, visible: this.resolveFinanceFlowAmountVisible(actor, f) })));
            total.totalCount += part.totalCount;
            for (const key of ['incomeTotal', 'expenseTotal', 'balance'] as const) {
              total[key] = total[key] === REDACTED_MONEY || part[key] === REDACTED_MONEY ? REDACTED_MONEY : addMoney(total[key], part[key]);
            }
          }
        }
        return total;
      }
      const { where, projectedMatches } = await this.resolveFinanceFlowListSearch(tx, tenant, filters, actor);
      const flows = await this.loadFinanceFlowListMatches(tx, where, projectedMatches);
      return summarizeFinanceFlows(flows.map((flow) => ({
        ...flow, visible: this.resolveFinanceFlowAmountVisible(actor, flow),
      })));
    }, filters.keyword || needsStageFlowScope(tenant) ? { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead } : undefined);
  }

  async batchTransitionFlowAudit(
    tenant: TenantContext,
    input: { flowIds: string[]; targetStage: 'AUDIT' | 'REVIEW' | 'CASHIER'; decision: 'APPROVED' | 'REJECTED' },
  ) {
    this.assertFlowStagePermission(tenant, input.targetStage);
    let advancedCount = 0;
    const errors: Array<{ flowId: string; message: string }> = [];

    // PostgreSQL 返回小写 UUID；用同一格式查权、去重，错误仍带回请求中的 ID。
    const requestedIds = new Map(input.flowIds.map(id => [id.toLowerCase(), id]));
    const ids = [...requestedIds.keys()];
    const statusKey = { AUDIT: 'auditStatus', REVIEW: 'reviewStatus', CASHIER: 'cashierStatus' } as const;
    // 写事务按小批核证；资格与版本来自同一快照，不把可见 ID 带入下一事务。
    const batchSize = 20;
    for (let start = 0; start < ids.length; start += batchSize) {
      const batch = ids.slice(start, start + batchSize);
      advancedCount += await this.prisma.withTenant(tenant.companyId, async tx => {
        const flows = await scopedAuditFlows(tx, tenant, batch, input.targetStage);
        let count = 0;
        for (const flowId of batch) {
          const flow = flows.get(flowId);
          if (!flow || flow.isReversed || flow.natureCode === 'REVERSAL' || flow[statusKey[input.targetStage]] !== 'PENDING') continue;
          await tx.$executeRaw`SAVEPOINT audit_item`;
          try {
            await this.advanceFlowAudit(tx, tenant, flow, { stage: input.targetStage, decision: input.decision, version: flow.version });
            count++;
          } catch (err) {
            // 审计 INSERT 也可能失败，必须先撤销本项 UPDATE 并恢复事务可用状态。
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT audit_item`;
            errors.push({ flowId: requestedIds.get(flowId)!, message: err instanceof Error ? err.message : 'Unknown error' });
          }
          await tx.$executeRaw`RELEASE SAVEPOINT audit_item`;
        }
        return count;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    }

    return { advancedCount, errors };
  }

  async resolveFinanceFlowListPage(
    tx: Prisma.TransactionClient, tenant: TenantContext, filters: FinanceFlowListFilters,
    actor: FieldRedactionActor, skip: number, take: number,
  ): Promise<{ query: Pick<Prisma.FinanceFlowRecordFindManyArgs, 'where' | 'orderBy' | 'skip' | 'take'>; total?: number }> {
    if (needsStageFlowScope(tenant)) {
      const ids: string[] = [];
      let total = 0;
      for await (const where of this.scopedFlowQueries(tx, tenant, actor, filters)) {
        const count = await tx.financeFlowRecord.count({ where });
        const offset = Math.max(0, skip - total);
        if (offset < count && ids.length < take) {
          const rows = await tx.financeFlowRecord.findMany({ where, orderBy: flowListOrder, skip: offset, take: take - ids.length, select: { id: true } });
          ids.push(...rows.map(f => f.id));
        }
        total += count;
      }
      return { query: { orderBy: flowListOrder, take, where: { companyId: tenant.companyId, id: { in: ids } } }, total };
    }
    const { where, projectedMatches } = await this.resolveFinanceFlowListSearch(tx, tenant, filters, actor);
    const query = { where, skip, take, orderBy: flowListOrder };
    if (!projectedMatches.length) return { query };

    const matches = await this.loadFinanceFlowListMatches(tx, where, projectedMatches);
    const ids = matches
      .sort((a, b) => b.transactionAt.getTime() - a.transactionAt.getTime() || a.id.localeCompare(b.id))
      .slice(skip, skip + take)
      .map(({ id }) => id);
    return { query: { ...query, where: { id: { in: ids } }, skip: 0 }, total: matches.length };
  }

  async listFlows(tenant: TenantContext, filters: FinanceFlowListFilters, page = 1, pageSize = 30) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const { query, total: matchedTotal } = await this.resolveFinanceFlowListPage(
        tx, tenant, filters, actor, (page - 1) * pageSize, pageSize,
      );
      const [items, total] = await Promise.all([
        tx.financeFlowRecord.findMany({ ...query, include: this.flowSerializeInclude }),
        matchedTotal ?? tx.financeFlowRecord.count({ where: query.where }),
      ]);
      const remarkBills = await stageRemarkBillsByFlow(tx, tenant.companyId, items);
      const billIds = Array.from(remarkBills.values(), bill => bill.id);
      const visibleBills = billIds.length ? await tx.financeBill.findMany({
        where: { AND: [buildFinanceBillScopeWhere(tenant), {
          ...stageBillWhere, companyId: tenant.companyId, id: { in: billIds },
        }] },
        select: { id: true, billCode: true, storeId: true },
      }) : [];
      const billById = new Map(visibleBills.map(b => [b.id, b]));
      return {
        items: items.map((f) => {
          const base = this.serializeFlow(f, tenant, actor);
          const remarkBill = remarkBills.get(f.id);
          const bill = remarkBill && billById.get(remarkBill.id);
          return {
            ...this.redactFlowAmounts(base, actor, tenant, f, remarkBill),
            linkedBills: bill && bill.storeId === f.storeId ? [{ billId: bill.id, billCode: bill.billCode }] : base.linkedBills,
          };
        }),
        total,
      };
    }, filters.keyword || needsStageFlowScope(tenant) ? { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead } : undefined);
  }

  private redactFlowAmounts(
    base: ReturnType<FinanceService['serializeFlow']>, actor: FieldRedactionActor, tenant: TenantContext,
    flow: { tradeDirection: string; allocations: { bill: FinanceBillRedactionShape }[] }, remarkBill?: FinanceBillRedactionShape,
  ) {
    const amountVisible = this.resolveFinanceFlowAmountVisible(actor, flow);
    const remarkVisible = this.resolveFlowRemarkAmountVisible(actor, tenant, flow, remarkBill);
    return {
      ...base,
      remark: !remarkVisible && base.remark ? redactSettlementCommentNumbers(base.remark) : base.remark,
      itemDetails: base.itemDetails.map(item => ({
        ...item, allocatedAmount: redactBillAmount(item.allocatedAmount, amountVisible),
        remark: !remarkVisible && item.remark ? redactSettlementCommentNumbers(item.remark) : item.remark,
      })),
      ...this.redactFlowAmountFields(base, amountVisible),
    };
  }

  private redactFlowAmountFields(base: ReturnType<FinanceService['serializeFlow']>, amountVisible: boolean) {
    return {
      tradeAmount: redactBillAmount(base.tradeAmount, amountVisible),
      companyServiceFee: redactBillAmount(base.companyServiceFee, amountVisible),
      tenantServiceFee: redactBillAmount(base.tenantServiceFee, amountVisible),
      payeeServiceFee: redactBillAmount(base.payeeServiceFee, amountVisible),
    };
  }

  async updateBill(
    tenant: TenantContext,
    billId: string,
    input: {
      tradeDate?: string;
      receivableAmount?: string;
      remark?: string;
      isBadDebt?: boolean;
      badDebtRemark?: string | null;
      isFrozen?: boolean;
      version: number;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = buildFinanceBillScopeWhere(tenant);
      const bill = await tx.financeBill.findFirst({
        where: { AND: [scopeWhere, { id: billId }] },
        include: {
          housing: { select: { businessType: true } },
          items: { orderBy: { createdAt: 'asc' }, include: { feeSubject: { select: { subjectCode: true, subjectName: true } } } },
          contract: { select: contractAuditSelect },
        },
      });
      if (!bill) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance bill not found');
      }
      assertContractAllowsFinance(bill.contract, bill.items.map((item) => item.feeSubject.subjectCode));
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const amountVisible = resolveFinanceBillAmountVisible(actor, tenant, bill);
      if (!amountVisible && input.receivableAmount !== undefined) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          '无权修改该账单金额',
        );
      }
      if (bill.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Bill version mismatch');
      }

      const oldRecv = toMoneyStr(bill.receivableAmount);
      if (bill.billStatus === 'CANCELLED' && input.isBadDebt === true) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '已作废账单不可标记为坏账');
      }
      const amountChanged = input.receivableAmount !== undefined && input.receivableAmount !== oldRecv;
      if (amountChanged) {
        if (await exchangeConfirmation(tx, bill)) exchangeReview();
        if (bill.billStatus === 'SETTLED' || bill.billStatus === 'CANCELLED') {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '已结清或已作废账单不可改价');
        }
        const policy = await getFinancePolicyInTx(tx, tenant.companyId);
        if (policy.noUpdateMoney) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '企业财务风控规则已开启「禁止修改应收金额 (noUpdateMoney)」',
          );
        }
      }

      const nextRecv = amountChanged ? input.receivableAmount! : oldRecv;
      const realDec = toDecimal(bill.realAmount);
      const nextRecvDec = toDecimal(nextRecv);
      const nextDebtDec = nextRecvDec.minus(realDec);
      const safeDebt = nextDebtDec.isNegative() ? toDecimal('0.00') : nextDebtDec;
      const debtAfterEdit = amountChanged ? safeDebt : bill.debtAmount;
      const tradeDate = input.tradeDate ? new Date(`${input.tradeDate}T00:00:00Z`) : undefined;
      const hasCarry = bill.items.some((item) => item.arrearsCarryMoney.gt(0));
      let overdue = null;
      if (hasCarry && (tradeDate || amountChanged) && !bill.isInvalid && bill.billStatus !== 'CANCELLED') {
        let lastReceiptAt: Date | null = null;
        if (debtAfterEdit.isZero()) {
          const last = await tx.financeFlowAllocation.findFirst({
            ...lastCarriedBillReceipt,
            where: { billId, ...lastCarriedBillReceipt.where },
          });
          lastReceiptAt = last?.flow.transactionAt ?? null;
        }
        overdue = carriedBillOverdueFields(tradeDate ?? bill.tradeDate, debtAfterEdit, new Date(), lastReceiptAt);
      }
      // 部分结转可能保留 OVERDUE 状态；改期后它与逾期标记必须同时退出逾期筛选。
      const clearsOverdueStatus = bill.billStatus === 'OVERDUE' && overdue?.isOverdue === false;
      const unpaidStatus = clearsOverdueStatus ? 'PENDING' : bill.billStatus;
      const nextStatus = debtAfterEdit.isZero() ? 'SETTLED' : realDec.greaterThan(0) ? 'PARTIAL' : unpaidStatus;

      const decrease = !hasCarry && bill.sourceType !== 'CHECKOUT_SETTLEMENT' && nextRecvDec.lt(bill.receivableAmount);
      const evidence = decrease ? await billDecreaseEvidenceInTx(tx, bill) : undefined;
      if (evidence && bill.roomId && bill.sourceType === 'DEPOSIT_EARNEST' && bill.tradeDirection === 'RECEIVABLE') {
        evidence.earnestUsed = await getEarnestUsedAmountInTx(tx, bill.roomId, bill.id);
      }
      const adjustment = amountChanged ? billPriceAdjustment(bill, nextRecvDec, input.remark, evidence) : null;
      if (adjustment && 'error' in adjustment) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, adjustment.error);
      }
      let changedItemIds: string[] = [];
      if (adjustment) {
        if (hasCarry) {
          await lockBillBalance(tx, bill.id);
        }
        const { additionalAdjustments = [], ...first } = adjustment;
        const updates = [first, ...additionalAdjustments];
        const changed = bill.items.filter(item => updates.some(u => u.id === item.id && !item.amount.eq(u.amount)));
        changedItemIds = changed.map(i => i.id);
        await assertExchangeItemsMutable(tx, tenant.companyId, changed);
        for (const { id, ...data } of [first, ...additionalAdjustments]) {
          await tx.financeBillItem.update({ where: { id }, data });
        }
      }

      // 写回条件必须复核预读时的版本，不能只按账单 ID 更新：
      // 预读后若收款等操作已推高版本，旧应收/实收快照不得覆盖新余额，命中 0 行整笔回滚。
      const written = await tx.financeBill.updateMany({
        where: { id: bill.id, version: bill.version, deletedAt: null },
        data: {
          ...(tradeDate ? { tradeDate } : {}),
          ...(amountChanged ? { receivableAmount: nextRecv, debtAmount: toMoneyStr(safeDebt) } : {}),
          ...(amountChanged || clearsOverdueStatus ? { billStatus: nextStatus } : {}),
          ...overdue,
          ...(input.isBadDebt !== undefined
            ? { isBadDebt: input.isBadDebt, ...(input.isBadDebt ? { billStatus: 'BAD_DEBT' } : {}) }
            : {}),
          ...(input.badDebtRemark !== undefined ? { badDebtRemark: input.badDebtRemark } : {}),
          ...(input.isFrozen !== undefined ? { isFrozen: input.isFrozen } : {}),
          version: { increment: 1 },
        },
      });
      if (written.count !== 1) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Bill version mismatch');
      }
      const updated = await tx.financeBill.findUniqueOrThrow({
        where: { id: bill.id },
        include: { room: { select: roomTenantNameSelect } },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'FinanceBill',
        entityId: bill.id,
        actionCode: amountChanged ? 'BILL_AMOUNT_MODIFIED' : 'BILL_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        deltaAmount: amountChanged ? toMoneyStr(nextRecvDec.minus(oldRecv)) : undefined,
        beforeState: { receivableAmount: oldRecv, billStatus: bill.billStatus },
        afterState: { receivableAmount: nextRecv, billStatus: updated.billStatus, remark: input.remark ?? null,
          ...(amountChanged && bill.items.some(i => i.level2Code === 'deposit') ? { changedItemIds } : {}) },
      });

      if (amountChanged) {
        const alertRecipient = await tx.companyMember.findFirst({
          where: { employmentStatus: 'ACTIVE', position: { isSuperManager: true } },
        });
        await tx.auditTodoAlert.create({
          data: {
            companyId: tenant.companyId,
            alertType: 'BILL_AMOUNT_MODIFIED',
            severity: 'CRITICAL',
            entityType: 'FinanceBill',
            entityId: bill.id,
            summaryText: `账单 ${bill.billCode} (${bill.counterpartyName}) 应收金额由 ¥${oldRecv} 修改为 ¥${nextRecv}${input.remark ? `，备注：${input.remark}` : ''}`,
            amountInvolved: nextRecv,
            targetMemberId: alertRecipient?.id ?? tenant.memberId,
            isAcknowledged: false,
          },
        });
      }

      const serialized = this.serializeBill(updated);
      serialized.counterpartyName = redactFinanceBillName(actor, tenant, { ...updated, housing: bill.housing });
      return redactBillAmounts(serialized, amountVisible);
    });
  }

  async deleteBill(tenant: TenantContext, billId: string, input: { reason: string; version: number }) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = buildFinanceBillScopeWhere(tenant);
      const bill = await tx.financeBill.findFirst({
        where: { AND: [scopeWhere, { id: billId }] },
        include: { items: { include: { feeSubject: { select: { subjectCode: true } } } }, contract: { select: contractAuditSelect } },
      });
      if (!bill) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance bill not found');
      }
      assertContractAllowsFinance(bill.contract, bill.items.map((item) => item.feeSubject.subjectCode));
      if (bill.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Bill version mismatch');
      }
      if (toDecimal(bill.realAmount).greaterThan(0)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '已产生实收付流水的账单须先执行流水红冲再删除',
        );
      }

      if (await exchangeConfirmation(tx, bill)) exchangeReview();
      await assertExchangeItemsMutable(tx, tenant.companyId, bill.items);
      const policy = await getFinancePolicyInTx(tx, tenant.companyId);
      if (!policy.directDeleteFinance) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '企业财务风控规则已关闭「允许直接删除账单」权限',
        );
      }

      // 实际删除同样复核预读版本，并挡住预读后新产生的实收：
      // 收款已推高版本或已写入实收时命中 0 行，整笔回滚，不得留下流水/分摊对应已软删账单。
      const deleted = await tx.financeBill.updateMany({
        where: { id: bill.id, version: bill.version, deletedAt: null, realAmount: { equals: '0.00' } },
        data: { deletedAt: new Date(), billStatus: 'CANCELLED', version: { increment: 1 } },
      });
      if (deleted.count !== 1) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Bill version mismatch');
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'FinanceBill',
        entityId: bill.id,
        actionCode: 'BILL_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        deltaAmount: `-${toMoneyStr(bill.receivableAmount)}`,
        afterState: { reason: input.reason },
      });

      const alertRecipient = await tx.companyMember.findFirst({
        where: { employmentStatus: 'ACTIVE', position: { isSuperManager: true } },
      });
      await tx.auditTodoAlert.create({
        data: {
          companyId: tenant.companyId,
          alertType: 'BILL_DELETED',
          severity: 'CRITICAL',
          entityType: 'FinanceBill',
          entityId: bill.id,
          summaryText: `高敏操作：账单 ${bill.billCode} (${bill.counterpartyName} ¥${toMoneyStr(bill.receivableAmount)}) 已被删除作废，原因：${input.reason}`,
          amountInvolved: bill.receivableAmount,
          targetMemberId: alertRecipient?.id ?? tenant.memberId,
          isAcknowledged: false,
        },
      });

      return { id: bill.id, billCode: bill.billCode, deleted: true };
    });
  }

  async transitionFlowAuditStage(
    tenant: TenantContext,
    flowId: string,
    input: FlowAuditInput,
  ) {
    this.assertFlowStagePermission(tenant, input.stage);

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const id = flowId.toLowerCase();
      const flow = (await scopedAuditFlows(tx, tenant, [id], input.stage)).get(id);
      if (!flow) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
      }
      const updated = await this.advanceFlowAudit(tx, tenant, flow, input);
      const actor = await loadFinanceRedactionActor(tx, tenant);
      if (!flow.allocations.length && updated.tradeDirection === 'PAYABLE' && updated.natureCode === 'NORMAL') {
        const payment = { ...updated, allocations: [] };
        const remarkBill = (await stageRemarkBillsByFlow(tx, tenant.companyId, [payment])).get(flow.id);
        if (remarkBill) {
          return this.redactFlowAmounts(this.serializeFlow(payment, tenant, actor), actor, tenant, payment, remarkBill);
        }
      }
      const remark = await this.redactStoredFlowRemark(tx, tenant, updated, actor);
      const base = this.serializeFlow({ ...updated, remark }, tenant);
      return { ...base, ...this.redactFlowAmountFields(base, this.resolveFinanceFlowAmountVisible(actor, updated)) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async advanceFlowAudit(tx: Prisma.TransactionClient, tenant: TenantContext, flow: AuditFlow, input: FlowAuditInput) {
    if (flow.version !== input.version) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Flow version mismatch');
    }

    const { auditStatus, reviewStatus, cashierStatus, finalAuditStatus } = flow;
    let nextState;
    try {
      nextState = evaluateFlowAuditTransition({ auditStatus, reviewStatus, cashierStatus, finalAuditStatus }, input.stage, input.decision);
    } catch (err) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, (err as Error).message);
    }
    if (input.stage === 'CASHIER' && input.decision === 'APPROVED') {
      nextState = applyQftCashierAutoFinalSkip(nextState);
    }

    const now = new Date();
    const updated = await tx.financeFlowRecord.update({
      where: { id: flow.id, version: input.version },
      data: {
        ...nextState,
        ...(input.stage === 'AUDIT' ? { auditorMemberId: tenant.memberId, auditedAt: now } : {}),
        ...(input.stage === 'REVIEW' ? { reviewerMemberId: tenant.memberId, reviewedAt: now } : {}),
        ...(input.stage === 'CASHIER' ? { cashierMemberId: tenant.memberId, cashierConfirmedAt: now } : {}),
        ...(input.stage === 'FINAL_AUDIT' ? { finalAuditorMemberId: tenant.memberId, finalAuditedAt: now } : {}),
        version: { increment: 1 },
      },
    });

    if (input.stage === 'FINAL_AUDIT' && flow.allocations.length) {
      const billIds = [...new Set(flow.allocations.map(a => a.billId))];
      await tx.financeBill.updateMany({
        where: { id: { in: billIds } },
        data: { flowAuditStatus: input.decision },
      });
    }

    await appendAuditLog(tx, {
      companyId: tenant.companyId,
      entityType: 'FinanceFlowRecord',
      entityId: flow.id,
      actionCode: `FLOW_${input.stage}_${input.decision}`,
      actorMemberId: tenant.memberId,
      requestId: tenant.requestId,
      afterState: { ...nextState, comment: input.comment },
    });
    return updated;
  }

  async reverseFlow(
    tenant: TenantContext,
    flowId: string,
    idempotencyKeyHeader: string | undefined,
    input: { reverseReason: string; version: number },
  ) {
    const idempotencyKey = this.assertIdempotencyKey(idempotencyKeyHeader);

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const flowScopeWhere = buildFinanceFlowScopeWhere(tenant);
      const { companyId } = tenant;
      const existingReversal = await tx.financeFlowRecord.findFirst({ where: { companyId, idempotencyKey } });
      if (existingReversal) {
        if (existingReversal.natureCode !== 'REVERSAL' || existingReversal.reversedFromFlowId !== flowId) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
        }
        if (tenant.workContextOptions || !isUnrestrictedScope(tenant)) {
          const inScope = await tx.financeFlowRecord.findFirst({
            where: { AND: [flowScopeWhere, { id: existingReversal.id }] },
            select: { id: true },
          });
          if (!inScope) {
            throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
          }
        }
        const original = await tx.financeFlowRecord.findFirst({
          where: { companyId, id: flowId, isReversed: true, storeId: existingReversal.storeId },
          select: { tradeDirection: true, natureCode: true, reversedFromFlowId: true, tradeAmount: true, companyServiceFee: true,
            _count: { select: { allocations: true } } },
        });
        if (!original) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
        const receipt = (await stageReceiptsByFlow(tx, companyId, [flowId])).get(flowId);
        const evidence = stageReversalReplayEvidence(original, original._count.allocations, receipt);
        if (evidence.kind === 'unproven') {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
        }
        if (evidence.kind === 'stage') {
          const bill = await tx.financeBill.findFirst({
            where: { companyId, id: evidence.billId, deletedAt: null,
              OR: [{ storeId: existingReversal.storeId }, { AND: [buildFinanceBillScopeWhere(tenant), stageBillWhere] }] },
            select: { storeId: true },
          });
          const canReplay = bill && (bill.storeId === existingReversal.storeId || await tx.financeFlowRecord.findFirst({
            where: { AND: [flowScopeWhere, { id: flowId }] }, select: { id: true },
          }));
          if (!canReplay) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
        }
        const remark = await this.redactStoredFlowRemark(tx, tenant, existingReversal);
        return this.serializeFlow({ ...existingReversal, remark }, tenant);
      }

      let flow = await tx.financeFlowRecord.findFirst({
        where: { AND: [flowScopeWhere, { id: flowId }] },
        include: { allocations: true },
      });
      const needsBillScope = !flow;
      if (needsBillScope && needsStageFlowScope(tenant)) {
        const visible = await visibleStageFlowIds(tx, tenant, [flowId]);
        if (visible.has(flowId)) {
          flow = await tx.financeFlowRecord.findFirst({ where: { companyId: tenant.companyId, id: flowId }, include: { allocations: true } });
        }
      }
      if (!flow) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
      }
      const receipts = await stageReceiptsByFlow(tx, companyId, [flow.id]);
      const receipt = receipts.get(flow.id);
      const allocationBillIds = [...new Set(flow.allocations.map((alloc) => alloc.billId))].sort();
      if (!allocationBillIds.length && !receipt && flow.natureCode === 'NORMAL' && flow.tradeDirection === 'PAYABLE' &&
          resolveAllowedStoreIds(tenant) !== null) {
        // 仅用独立账单侧证据保留可见同店原单的核账失败；不据此授权入账。
        const settlements = await tx.financialAuditLog.findMany({
          where: { companyId, entityType: 'FinanceBill', actionCode: 'BILL_SETTLED', afterState: { path: ['flowId'], equals: flow.id } },
          select: { entityId: true, deltaAmount: true }, take: 2,
        });
        const sameStoreBill = settlements.length === 1 && settlements[0].deltaAmount?.eq(flow.tradeAmount.plus(flow.companyServiceFee)) &&
          await tx.financeBill.findFirst({
            where: { AND: [buildFinanceBillScopeWhere(tenant), stageBillWhere], companyId, id: settlements[0].entityId, storeId: flow.storeId },
            select: { id: true },
          });
        if (sameStoreBill) invalidStageSettlement();
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
      }
      // 迁店可能改变账单版本与数据范围；在余额锁后先查现店范围，再返回流水冲突。
      const stageBill = !allocationBillIds.length && receipt && flow.natureCode !== 'REVERSAL'
        ? await this.lockStageReversalBill(tx, tenant, flow.storeId, receipt.billId, needsBillScope)
        : null;
      if (flow.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Flow version mismatch');
      }
      if (flow.isReversed || flow.natureCode === 'REVERSAL') {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, 'Flow is already reversed');
      }

      if (needsBillScope && (!receipt || flow.allocations.length)) invalidStageSettlement();
      if (!allocationBillIds.length && !receipt) invalidStageSettlement();
      if (allocationBillIds.length && receipts.size) invalidStageSettlement();
      const affectedBillIds = receipt ? [receipt.billId] : allocationBillIds;
      // 退房结转与红冲共用余额锁，避免按旧账单状态写回欠款。
      for (const billId of allocationBillIds) {
        await lockBillBalance(tx, billId);
      }
      if (allocationBillIds.length) {
        const items = await tx.financeBillItem.findMany({ where: {
          companyId, id: { in: flow.allocations.map(a => a.billItemId) }, level1Code: '121', level2Code: 'deposit',
        } });
        await assertExchangeItemsMutable(tx, companyId, items);
      }
      if (stageBill && receipt) {
        const bill = stageBill;
        if (bill.isInvalid || bill.billStatus === 'CANCELLED') invalidStageSettlement();
        await assertHeadOnlyStage(tx, bill);
        const debt = settlementDebt(bill);
        const payments = await activeStageReversalPayments(tx, tenant, bill, !needsBillScope);
        const current = payments.get(flow.id);
        if (!current || current.version !== flow.version || !current.gross.eq(receipt.gross)) invalidStageSettlement();
        const total = Array.from(payments.values()).reduce((sum, p) => sum.plus(p.gross), toDecimal(0));
        if (!total.eq(bill.realAmount) || current.gross.gt(bill.realAmount)) invalidStageSettlement();
        const remaining = bill.realAmount.minus(current.gross);
        await updateBillBalance(tx, bill, {
          realAmount: toMoneyStr(remaining), debtAmount: toMoneyStr(debt.plus(current.gross)),
          billStatus: remaining.isZero() ? 'PENDING' : 'PARTIAL', flowAuditStatus: 'PENDING',
        });
      }
      await tx.financeFlowRecord.update({
        where: { id: flow.id },
        data: { isReversed: true, reverseReason: input.reverseReason, version: { increment: 1 } },
      });

      const reversedAt = new Date();
      const reversalFlow = await tx.financeFlowRecord.create({
        data: {
          companyId: tenant.companyId,
          serialNumber: `${flow.serialNumber}-REV-${randomUUID().slice(0, 3).toUpperCase()}`,
          walletId: flow.walletId,
          storeId: flow.storeId,
          tradeDirection: flow.tradeDirection,
          paymentMethodCode: flow.paymentMethodCode,
          natureCode: 'REVERSAL',
          tradeAmount: flow.tradeAmount,
          reversedFromFlowId: flow.id,
          reverseReason: input.reverseReason,
          auditStatus: 'APPROVED',
          reviewStatus: 'APPROVED',
          cashierStatus: 'APPROVED',
          finalAuditStatus: 'APPROVED',
          idempotencyKey,
          transactionAt: reversedAt,
        },
      });

      // Reopen affected bills and items（保留分摊记录，汇总时排除 isReversed）
      const affectedBills = allocationBillIds.length ? await tx.financeBill.findMany({
        where: { id: { in: allocationBillIds } },
        include: { items: { where: carriedBillItemWhere, select: { id: true }, take: 1 } },
      }) : [];
      const billById = new Map(affectedBills.map((bill) => [bill.id, bill]));
      // 账单已收按原分摊（毛额）冲回，不能按线上流水扣除服务费后的净额冲回：
      // 线上收款 100.00 / 服务费 0.30 时，账单与明细记 100.00、流水记 99.70；
      // 全额红冲若把账单只减 99.70，会留下 0.30 实收尾巴。
      const reversedByBill = new Map<string, ReturnType<typeof toDecimal>>();
      for (const alloc of flow.allocations) {
        const item = await tx.financeBillItem.findUnique({ where: { id: alloc.billItemId } });
        if (item) {
          const itemNextReal = subMoney(item.realAmount, alloc.allocatedAmount);
          await tx.financeBillItem.update({
            where: { id: item.id },
            data: { realAmount: toDecimal(itemNextReal).isNegative() ? '0.00' : itemNextReal },
          });
        }
        const bill = billById.get(alloc.billId);
        const signedAmount = bill
          ? toDecimal(signedAllocationForBillItem(bill.tradeDirection, item?.tradeDirection ?? bill.tradeDirection, alloc.allocatedAmount))
          : toDecimal(alloc.allocatedAmount);
        reversedByBill.set(alloc.billId, (reversedByBill.get(alloc.billId) ?? toDecimal(0)).plus(signedAmount));
      }

      for (const billId of allocationBillIds) {
        const bill = billById.get(billId);
        if (!bill) continue;
        const reversedAmount = reversedByBill.get(billId) ?? toDecimal(0);
        const nextRealDec = toDecimal(bill.realAmount).minus(reversedAmount);
        const safeReal = nextRealDec.isNegative() ? toDecimal('0.00') : nextRealDec;
        // 已退款作废的定金应收（CANCELLED / isInvalid）是终态：只按分摊冲回已收，
        // 保留作废状态和欠款口径，不能因实收归零就重新写成 PENDING。
        if (bill.billStatus === 'CANCELLED' || bill.isInvalid) {
          await tx.financeBill.update({
            where: { id: bill.id },
            data: {
              realAmount: toMoneyStr(safeReal),
              version: { increment: 1 },
            },
          });
          continue;
        }
        // 原单应收已扣除退房结转额，红冲只恢复仍归属于原单的收款。
        const nextDebt = toDecimal(bill.receivableAmount).minus(safeReal);
        await tx.financeBill.update({
          where: { id: bill.id },
          data: {
            realAmount: toMoneyStr(safeReal),
            debtAmount: toMoneyStr(nextDebt),
            billStatus: safeReal.isZero() ? 'PENDING' : 'PARTIAL',
            ...(bill.items.length > 0 && nextDebt.gt(0) ? carriedBillOverdueFields(bill.tradeDate, nextDebt, reversedAt) : {}),
            flowAuditStatus: 'PENDING',
            version: { increment: 1 },
          },
        });
      }

      // Emit immutable audit log + mandatory AuditTodoAlert for admin/store manager
      const alertRecipient = await tx.companyMember.findFirst({
        where: { employmentStatus: 'ACTIVE', position: { isSuperManager: true } },
      });

      await tx.auditTodoAlert.create({
        data: {
          companyId: tenant.companyId,
          alertType: 'FLOW_REVERSED',
          severity: 'CRITICAL',
          entityType: 'FinanceFlowRecord',
          entityId: flow.id,
          summaryText: `资金流水 ${flow.serialNumber} 发生反平账冲正 (${toMoneyStr(flow.tradeAmount)} 元)，原因：${input.reverseReason}`,
          amountInvolved: flow.tradeAmount,
          targetMemberId: alertRecipient?.id ?? tenant.memberId,
          isAcknowledged: false,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'FinanceFlowRecord',
        entityId: flow.id,
        actionCode: 'FLOW_REVERSED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        deltaAmount: `-${toMoneyStr(flow.tradeAmount)}`,
        afterState: { reversalFlowId: reversalFlow.id, reverseReason: input.reverseReason },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'FinanceFlowRecord', flow.id, 'flow.reversed', {
        reversalFlowId: reversalFlow.id,
        affectedBillIds,
      });

      return this.serializeFlow(reversalFlow, tenant);
    });
  }

  private async lockStageReversalBill(tx: Prisma.TransactionClient, tenant: TenantContext, flowStoreId: string, billId: string, needsBillScope: boolean) {
    await lockBillBalance(tx, billId);
    const bill = await tx.financeBill.findFirst({
      where: { companyId: tenant.companyId, id: billId, deletedAt: null,
        ...(needsBillScope
          ? { storeId: flowStoreId, AND: [buildFinanceBillScopeWhere(tenant), stageBillWhere, { realAmount: { gt: 0 } }] }
          : { OR: [{ storeId: flowStoreId }, { AND: [buildFinanceBillScopeWhere(tenant), stageBillWhere] }] }) },
      include: { items: true, contract: { select: contractAuditSelect } },
    });
    if (!bill) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Finance flow not found');
    return bill;
  }

  async listPayouts(tenant: TenantContext, filters: { orderStatus?: string; batchNo?: string; storeId?: string }, page = 1, pageSize = 20) {
    const restricted = needsStageFlowScope(tenant);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const visible = resolvePayoutAmountVisible(actor, tenant);
      const filter: Prisma.EntrustPayoutOrderWhereInput = {
        AND: [
          workStoreWhere(tenant, filters.storeId),
          ...(filters.orderStatus ? [{ orderStatus: filters.orderStatus as Prisma.EnumPayoutOrderStatusFilter }] : []),
          ...(filters.batchNo ? [{ batchNo: filters.batchNo }] : []),
        ],
      };
      const offset = (page - 1) * pageSize;
      let where: Prisma.EntrustPayoutOrderWhereInput = { AND: [filter, buildEntrustPayoutScopeWhere(tenant)] };
      let matched = 0;
      if (restricted) {
        const pageIds: string[] = [];
        for await (const ids of scopedPayoutBatches(tx, tenant, filter)) {
          pageIds.push(...ids.slice(Math.max(0, offset - matched), Math.max(0, offset + pageSize - matched)));
          matched += ids.length;
        }
        where = { companyId: tenant.companyId, id: { in: pageIds } };
      }
      const [items, total] = await Promise.all([
        tx.entrustPayoutOrder.findMany({
          where,
          include: {
            store: { select: { storeName: true } },
            wallet: { select: { walletName: true, sonMerchantNo: true, motherMerchantNo: true } },
            financeFlow: {
              select: {
                serialNumber: true,
                payeeServiceFee: true,
                tradeDirection: true,
                cashier: { select: { displayName: true } },
                allocations: { select: { bill: { select: { propertyAddressSnapshot: true } } } },
              },
            },
          },
          orderBy: payoutOrder,
          skip: restricted ? 0 : offset,
          take: pageSize,
        }),
        restricted ? matched : tx.entrustPayoutOrder.count({ where }),
      ]);
      return {
        items: items.map((p) => {
          const amounts = payoutDisplayAmounts(p);
          const flowVisible = payoutFlowAmountVisible(actor, tenant, visible, p.financeFlow);
          return {
            id: p.id,
            orderNo: p.orderNo,
            batchNo: p.batchNo,
            financeFlowId: p.financeFlowId,
            storeName: p.store?.storeName ?? null,
            publicTag: p.publicTag,
            merchantNo: p.wallet?.sonMerchantNo || p.wallet?.motherMerchantNo || p.wallet?.walletName || null,
            ...projectPayoutFourStages(p, visible),
            payeeName: p.payeeName,
            bankAccountMasked: p.bankAccountMasked,
            bankName: p.bankName,
            orderStatus: p.orderStatus,
            channelRetMsg: p.channelRetMsg,
            actualPaidAt: p.actualPaidAt ? formatReserveCustomerShanghaiDateTime(p.actualPaidAt) : null,
            createdAt: formatReserveCustomerShanghaiDateTime(p.createdAt),
            propertyAddress:
              p.financeFlow.allocations.find((allocation) => allocation.bill.propertyAddressSnapshot)?.bill
                .propertyAddressSnapshot ?? null,
            operatorName: p.financeFlow.cashier?.displayName ?? null,
            flowSerialNumber: p.financeFlow.serialNumber,
            payeeServiceFee: redactBillAmount(amounts.payeeServiceFee, flowVisible),
            billAmount: redactBillAmount(amounts.billAmount, flowVisible),
            payableAmount: redactBillAmount(amounts.payableAmount, visible),
            serviceFee: redactBillAmount(amounts.serviceFee, visible),
            actualAmount: redactBillAmount(amounts.actualAmount, visible),
          };
        }),
        total,
      };
    }, restricted ? { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead } : undefined);
  }

  async submitEntrustPayout(
    tenant: TenantContext,
    idempotencyKeyHeader: string | undefined,
    input: {
      financeFlowId: string;
      walletId: string;
      storeId?: string;
      publicTag: 'PRIVATE_PERSON' | 'CORPORATE_PUBLIC';
      shouldAmount: string;
      platformFee: string;
      channelFee: string;
      payeeName: string;
      bankAccountNo: string;
      bankName: string;
    },
  ) {
    const idempotencyKey = this.assertIdempotencyKey(idempotencyKeyHeader);
    const storeId = input.storeId ?? defaultWorkStoreId(tenant);
    workStoreWhere(tenant, storeId);
    assertWorkStoreWritable(tenant, storeId);

    assertNoContactDisplayPlaceholder(input.payeeName, '收款户名');
    assertNoContactDisplayPlaceholder(input.bankName, '收款银行');
    assertNoContactDisplayPlaceholder(input.bankAccountNo, '收款账号');

    let fourStage;
    try {
      fourStage = computeAndValidateFourStagePayout(input.shouldAmount, input.platformFee, input.channelFee);
    } catch (err) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.FOUR_STAGE_MISMATCH, (err as Error).message);
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const flowScopeWhere = buildFinanceFlowScopeWhere(tenant);
      const selected = { companyId: tenant.companyId, id: input.financeFlowId.toLowerCase() };
      const select = { id: true, storeId: true, allocations: { select: { bill: { select: { storeId: true } } } } } as const;
      let flow = await tx.financeFlowRecord.findFirst({
        where: { AND: [flowScopeWhere, selected] }, select,
      });
      if (!flow && needsStageFlowScope(tenant)) {
        const verified = await visibleStageFlowIds(tx, tenant, [selected.id]);
        if (verified.has(selected.id)) flow = await tx.financeFlowRecord.findFirst({ where: selected, select });
      }
      if (!flow) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '关联流水不存在或超出当前工作范围');
      }
      if (flow.storeId !== storeId || flow.allocations.some(({ bill }) => bill.storeId !== storeId)) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '代付门店必须与关联流水及账单的门店一致');
      }

      const existing = await tx.entrustPayoutOrder.findFirst({
        where: { companyId: tenant.companyId, idempotencyKey },
      });
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const visible = resolvePayoutAmountVisible(actor, tenant);
      if (existing) {
        if (tenant.workContextOptions || !isUnrestrictedScope(tenant)) {
          const inScope = await visiblePayoutIds(tx, tenant, [existing]);
          if (!inScope.length) {
            throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '代付单超出当前工作范围');
          }
        }
        if (existing.storeId !== storeId || existing.financeFlowId !== flow.id) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '重复提交的代付门店或关联流水不一致');
        }
        return payoutSubmissionResponse(existing, visible);
      }

      const created = await tx.entrustPayoutOrder.create({
        data: {
          companyId: tenant.companyId,
          financeFlowId: flow.id,
          walletId: input.walletId,
          storeId,
          orderNo: `DF-${Date.now().toString().slice(-8)}-${randomUUID().slice(0, 4).toUpperCase()}`,
          batchNo: `BATCH-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`,
          publicTag: input.publicTag,
          shouldAmount: fourStage.shouldAmount,
          platformFee: fourStage.platformFee,
          channelFee: fourStage.channelFee,
          finalNetAmount: fourStage.finalNetAmount,
          payeeName: input.payeeName,
          bankAccountEncrypted: encryptPii(input.bankAccountNo),
          bankAccountMasked: maskBankAccount(input.bankAccountNo),
          bankName: input.bankName,
          orderStatus: 'QUEUED',
          idempotencyKey,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'EntrustPayoutOrder',
        entityId: created.id,
        actionCode: 'ENTRUST_PAYOUT_SUBMITTED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        deltaAmount: fourStage.finalNetAmount,
        afterState: fourStage,
      });

      return payoutSubmissionResponse(created, visible);
    }, needsStageFlowScope(tenant) ? { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead } : undefined);
  }

  async getPayoutSummary(tenant: TenantContext, storeId?: string, successOnly = false) {
    const restricted = needsStageFlowScope(tenant);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const visible = resolvePayoutAmountVisible(actor, tenant);
      const filter = { ...workStoreWhere(tenant, storeId), ...(successOnly && { orderStatus: 'SUCCESS' as const }) };
      const readAmounts = (where: Prisma.EntrustPayoutOrderWhereInput) => tx.entrustPayoutOrder.findMany({
        where,
        select: {
          shouldAmount: true,
          platformFee: true,
          channelFee: true,
          finalNetAmount: true,
          financeFlow: { select: { payeeServiceFee: true, tradeDirection: true } },
        },
      });
      const totals = {
        totalCount: 0,
        totalShouldAmount: '0.00', totalPlatformFee: '0.00', totalChannelFee: '0.00', totalFinalNetAmount: '0.00',
        totalBillAmount: '0.00', totalPayableAmount: '0.00', totalPayeeServiceFee: '0.00', totalServiceFee: '0.00', totalActualAmount: '0.00',
      };
      const accumulate = (orders: Awaited<ReturnType<typeof readAmounts>>) => {
        totals.totalCount += orders.length;
        const rows = orders.map(order => ({
          ...order, ...payoutDisplayAmounts(order),
          flowVisible: payoutFlowAmountVisible(actor, tenant, visible, order.financeFlow),
        }));
        type AmountKey = keyof PayoutFourStages | keyof ReturnType<typeof payoutDisplayAmounts>;
        function aggregate(previous: string, key: AmountKey) {
          // 前批有隐藏贡献时保留遮蔽，不让占位参与本批加法。
          if (previous === REDACTED_MONEY) return previous;
          const fromFlow = key === 'billAmount' || key === 'payeeServiceFee';
          return redactAggregate([
            { amount: previous, visible: true },
            ...rows.map(row => ({ amount: row[key], visible: fromFlow ? row.flowVisible : visible })),
          ]);
        }
        totals.totalShouldAmount = aggregate(totals.totalShouldAmount, 'shouldAmount');
        totals.totalPlatformFee = aggregate(totals.totalPlatformFee, 'platformFee');
        totals.totalChannelFee = aggregate(totals.totalChannelFee, 'channelFee');
        totals.totalFinalNetAmount = aggregate(totals.totalFinalNetAmount, 'finalNetAmount');
        totals.totalPayableAmount = aggregate(totals.totalPayableAmount, 'payableAmount');
        totals.totalServiceFee = aggregate(totals.totalServiceFee, 'serviceFee');
        totals.totalActualAmount = aggregate(totals.totalActualAmount, 'actualAmount');
        totals.totalPayeeServiceFee = aggregate(totals.totalPayeeServiceFee, 'payeeServiceFee');
        totals.totalBillAmount = aggregate(totals.totalBillAmount, 'billAmount');
      };
      if (restricted) {
        for await (const ids of scopedPayoutBatches(tx, tenant, filter)) {
          if (ids.length) accumulate(await readAmounts({ companyId: tenant.companyId, id: { in: ids } }));
        }
      } else {
        accumulate(await readAmounts({ AND: [filter, buildEntrustPayoutScopeWhere(tenant)] }));
      }
      return totals;
    }, restricted ? { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead } : undefined);
  }

  async listWallets(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const wallets = await tx.paymentMerchantWallet.findMany({ where: { isActive: true } });
      return wallets.map((w) => ({
        id: w.id,
        walletName: w.walletName,
        legalSubjectId: w.legalSubjectId,
        motherMerchantNo: w.motherMerchantNo,
        sonMerchantNo: w.sonMerchantNo,
        isLedgerEnabled: w.isLedgerEnabled,
        channelFeeRate: toRateStr(w.channelFeeRate),
        ableBalance: toMoneyStr(w.ableBalance),
        freezeBalance: toMoneyStr(w.freezeBalance),
        settlingAbleBalance: toMoneyStr(w.settlingAbleBalance),
        settlingFreezeBalance: toMoneyStr(w.settlingFreezeBalance),
      }));
    });
  }

  async createWallet(
    companyId: string,
    input: {
      legalSubjectId: string;
      walletName: string;
      motherMerchantNo?: string | null;
      sonMerchantNo?: string | null;
      isLedgerEnabled: boolean;
    },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const w = await tx.paymentMerchantWallet.create({
        data: {
          companyId,
          legalSubjectId: input.legalSubjectId,
          walletName: input.walletName,
          motherMerchantNo: input.motherMerchantNo ?? null,
          sonMerchantNo: input.sonMerchantNo ?? null,
          isLedgerEnabled: input.isLedgerEnabled,
        },
      });
      return {
        id: w.id,
        walletName: w.walletName,
        legalSubjectId: w.legalSubjectId,
        isLedgerEnabled: w.isLedgerEnabled,
        channelFeeRate: toRateStr(w.channelFeeRate),
        ableBalance: toMoneyStr(w.ableBalance),
        freezeBalance: toMoneyStr(w.freezeBalance),
        settlingAbleBalance: toMoneyStr(w.settlingAbleBalance),
        settlingFreezeBalance: toMoneyStr(w.settlingFreezeBalance),
      };
    });
  }

  async listInvoices(tenant: TenantContext, page = 1, pageSize = 20) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where = buildInvoiceScopeWhere(tenant);
      const [items, total] = await Promise.all([
        tx.invoiceRecord.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.invoiceRecord.count({ where }),
      ]);
      return {
        items: items.map((inv) => ({
          id: inv.id,
          invoiceNo: inv.invoiceNo,
          invoiceType: inv.invoiceType,
          businessType: inv.businessType,
          buyerTitle: inv.buyerTitle,
          buyerTaxNo: inv.buyerTaxNo,
          invoiceAmount: toMoneyStr(inv.invoiceAmount),
          invoiceStatus: inv.invoiceStatus,
          createdAt: inv.createdAt.toISOString().slice(0, 16).replace('T', ' '),
          issuedAt: inv.issuedAt ? inv.issuedAt.toISOString().slice(0, 16).replace('T', ' ') : null,
        })),
        total,
      };
    });
  }

  async createInvoice(
    tenant: TenantContext,
    input: { billId?: string | null; buyerTitle: string; buyerTaxNo: string; invoiceType: string; invoiceAmount: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (input.billId) {
        const bill = await tx.financeBill.findFirst({
          where: { AND: [buildFinanceBillScopeWhere(tenant), { id: input.billId }] },
          select: { id: true },
        });
        if (!bill) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联账单不存在或超出数据权限范围');
        }
      }
      const inv = await tx.invoiceRecord.create({
        data: {
          companyId: tenant.companyId,
          billId: input.billId ?? null,
          buyerTitle: input.buyerTitle,
          buyerTaxNo: input.buyerTaxNo,
          invoiceType: input.invoiceType,
          invoiceAmount: input.invoiceAmount,
          applicantMemberId: tenant.memberId,
          invoiceStatus: 'APPLIED',
        },
      });
      return {
        id: inv.id,
        invoiceNo: inv.invoiceNo,
        buyerTitle: inv.buyerTitle,
        buyerTaxNo: inv.buyerTaxNo,
        invoiceAmount: toMoneyStr(inv.invoiceAmount),
        invoiceStatus: inv.invoiceStatus,
      };
    });
  }

  async updateInvoiceStatus(
    tenant: TenantContext,
    invoiceId: string,
    input: { invoiceStatus: 'ISSUED' | 'RED_OFFSET' | 'CANCELLED'; invoiceNo?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.invoiceRecord.findFirst({
        where: { AND: [buildInvoiceScopeWhere(tenant), { id: invoiceId }] },
      });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Invoice not found');
      }
      const nextNo =
        input.invoiceStatus === 'ISSUED'
          ? input.invoiceNo || existing.invoiceNo || `FP-${Date.now().toString().slice(-8)}`
          : existing.invoiceNo;
      const updated = await tx.invoiceRecord.update({
        where: { id: invoiceId },
        data: {
          invoiceStatus: input.invoiceStatus,
          invoiceNo: nextNo,
          ...(input.invoiceStatus === 'ISSUED' ? { issuedAt: new Date() } : {}),
        },
      });
      return {
        id: updated.id,
        invoiceNo: updated.invoiceNo,
        invoiceStatus: updated.invoiceStatus,
      };
    });
  }

  async listFeeSubjects(companyId: string, groupCode?: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      return tx.feeSubject.findMany({
        where: { isActive: true, ...(groupCode ? { groupCode } : {}) },
        orderBy: [{ sortOrder: 'asc' }, { subjectCode: 'asc' }],
      });
    });
  }

  async listBillItems(
    tenant: TenantContext,
    filters: { tradeDirection?: string; billStatus?: string; startDate?: string; endDate?: string },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const billWhere: Prisma.FinanceBillWhereInput = {
        AND: [
          workStoreWhere(tenant),
          buildFinanceBillScopeWhere(tenant),
          ...(filters.tradeDirection ? [{ tradeDirection: filters.tradeDirection as Prisma.EnumTradeDirectionFilter }] : []),
          ...(filters.billStatus ? [{ billStatus: filters.billStatus as Prisma.EnumBillStatusFilter }] : []),
          ...(filters.startDate || filters.endDate
            ? [
                {
                  tradeDate: {
                    ...(filters.startDate ? { gte: new Date(`${filters.startDate}T00:00:00Z`) } : {}),
                    ...(filters.endDate ? { lte: new Date(`${filters.endDate}T23:59:59Z`) } : {}),
                  },
                },
              ]
            : []),
        ],
      };
      const where: Prisma.FinanceBillItemWhereInput = { bill: billWhere };
      const actor = await loadFinanceRedactionActor(tx, tenant);
      const [items, total] = await Promise.all([
        tx.financeBillItem.findMany({
          where,
          include: {
            bill: {
              include: {
                housing: { select: { businessType: true } },
                room: { select: roomTenantNameSelect },
                items: {
                  select: {
                    level2Code: true,
                    remark: true,
                    feeSubject: { select: { subjectName: true } },
                  },
                },
              },
            },
            feeSubject: { select: { subjectName: true, groupCode: true, subjectCode: true } },
          },
          orderBy: [{ itemTradeDate: 'desc' }, { createdAt: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.financeBillItem.count({ where }),
      ]);

      const visibilityByBillId = new Map<string, boolean>();
      const amountVisibleOf = (bill: (typeof items)[number]['bill']) => {
        const cached = visibilityByBillId.get(bill.id);
        if (cached !== undefined) return cached;
        const visible = resolveFinanceBillAmountVisible(actor, tenant, bill);
        visibilityByBillId.set(bill.id, visible);
        return visible;
      };

      return {
        items: items.map((it) => {
          const amountVisible = amountVisibleOf(it.bill);
          return {
            id: it.id,
            billId: it.billId,
            billCode: it.bill.billCode,
            billItemCode: it.billItemCode,
            subjectName: it.feeSubject.subjectName,
            level1Code: it.level1Code,
            level2Code: it.level2Code,
            tradeDirection: it.tradeDirection,
            counterpartyName: redactFinanceBillName(actor, tenant, it.bill),
            propertyAddressSnapshot: it.bill.propertyAddressSnapshot,
            billTerm: it.bill.billTerm,
            itemTradeDate: it.itemTradeDate.toISOString().slice(0, 10),
            amount: redactBillAmount(toMoneyStr(it.amount), amountVisible),
            realAmount: redactBillAmount(toMoneyStr(it.realAmount), amountVisible),
            billStatus: it.bill.billStatus,
            costBearingParty: it.costBearingParty,
            remark: it.remark,
          };
        }),
        total,
      };
    });
  }

  async getArrearsReport(
    tenant: TenantContext,
    filters: { counterpartyType?: string; minOverdueDays?: number },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const bills = await tx.financeBill.findMany({
        where: {
          AND: [
            workStoreWhere(tenant),
            buildFinanceBillScopeWhere(tenant),
            { billStatus: { in: ['PENDING', 'OVERDUE', 'PARTIAL'] } },
            ...(filters.counterpartyType ? [{ counterpartyType: filters.counterpartyType }] : []),
          ],
        },
        include: {
          store: { select: { storeName: true } },
          housing: {
            select: {
              businessType: true,
              houseCode: true,
              building: true,
              doorNumber: true,
              community: { select: { areaName: true } },
            },
          },
          salesman: { select: { displayName: true } },
          contract: { select: { counterpartyPhoneMasked: true } },
          room: { select: roomTenantNameSelect },
          items: { include: { feeSubject: { select: { subjectName: true } } } },
          flowAllocations: { include: { flow: { select: { transactionAt: true } } } },
        },
        orderBy: [{ overdueDays: 'desc' }, { tradeDate: 'asc' }],
      });

      const unpaid = bills.filter((b) => toDecimal(b.debtAmount).greaterThan(0));
      const filtered = filters.minOverdueDays
        ? unpaid.filter((b) => b.overdueDays >= (filters.minOverdueDays ?? 0))
        : unpaid;

      let arrearageMoney = '0.00';
      let realPayMoney = '0.00';
      let restTotalMoney = '0.00';
      const overdueBuckets = { d1_3: 0, d4_7: 0, d8_15: 0, d15plus: 0 };

      for (const b of filtered) {
        arrearageMoney = addMoney(arrearageMoney, b.receivableAmount);
        realPayMoney = addMoney(realPayMoney, b.realAmount);
        restTotalMoney = addMoney(restTotalMoney, b.debtAmount);
        if (b.isOverdue || b.overdueDays > 0) {
          if (b.overdueDays <= 3) overdueBuckets.d1_3 += 1;
          else if (b.overdueDays <= 7) overdueBuckets.d4_7 += 1;
          else if (b.overdueDays <= 15) overdueBuckets.d8_15 += 1;
          else overdueBuckets.d15plus += 1;
        }
      }

      const payload = {
        summary: {
          totalCount: filtered.length,
          arrearageMoney,
          realPayMoney,
          restTotalMoney,
          overdueBuckets,
        },
        items: filtered.map((b) => ({
          ...this.serializeBill(b),
          counterpartyType: b.counterpartyType,
        })),
      };
      return redactLegacyArrearsPayload(tx, tenant, payload, filtered);
    });
  }

  async getFinancePlan(tenant: TenantContext, hasHousing?: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where: Prisma.FinanceBillWhereInput = {
        AND: [
          workStoreWhere(tenant),
          buildFinanceBillScopeWhere(tenant),
          { billStatus: { not: 'CANCELLED' } },
          ...(hasHousing === 'true' ? [{ housingId: { not: null } }] : hasHousing === 'false' ? [{ housingId: null }] : []),
        ],
      };
      const bills = await tx.financeBill.findMany({ where, orderBy: { tradeDate: 'asc' } });

      const byMonth = new Map<
        string,
        {
          month: string;
          receivableTotal: string;
          payableTotal: string;
          settledReceivable: string;
          settledPayable: string;
          openReceivable: string;
          openPayable: string;
          billCount: number;
        }
      >();

      for (const b of bills) {
        const ym = b.tradeDate.toISOString().slice(0, 7);
        const cur = byMonth.get(ym) ?? {
          month: ym,
          receivableTotal: '0.00',
          payableTotal: '0.00',
          settledReceivable: '0.00',
          settledPayable: '0.00',
          openReceivable: '0.00',
          openPayable: '0.00',
          billCount: 0,
        };
        cur.billCount += 1;
        if (b.tradeDirection === 'RECEIVABLE') {
          cur.receivableTotal = addMoney(cur.receivableTotal, b.receivableAmount);
          cur.settledReceivable = addMoney(cur.settledReceivable, b.realAmount);
          cur.openReceivable = addMoney(cur.openReceivable, b.debtAmount);
        } else {
          cur.payableTotal = addMoney(cur.payableTotal, b.receivableAmount);
          cur.settledPayable = addMoney(cur.settledPayable, b.realAmount);
          cur.openPayable = addMoney(cur.openPayable, b.debtAmount);
        }
        byMonth.set(ym, cur);
      }

      return Array.from(byMonth.values()).map((m) => ({
        ...m,
        netPlanned: subMoney(m.receivableTotal, m.payableTotal),
      }));
    });
  }

  async batchRemindBills(
    tenant: TenantContext,
    input: { billIds: string[]; channel: 'SMS' | 'WECHAT' | 'SYSTEM'; remark?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const matched = await tx.financeBill.findMany({
        where: { AND: [buildFinanceBillScopeWhere(tenant), { id: { in: input.billIds } }] },
        select: { id: true, billCode: true, counterpartyName: true, debtAmount: true },
      });
      if (matched.length === 0) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'No matching bills found to remind');
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'FinanceBillBatch',
        entityId: matched[0].id,
        actionCode: 'FINANCE_BILL_REMIND',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          channel: input.channel,
          billCodes: matched.map((m) => m.billCode),
          remark: input.remark ?? null,
        },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'FinanceBill', matched[0].id, 'finance.bills_reminded', {
        channel: input.channel,
        billIds: matched.map((m) => m.id),
      });

      return {
        remindedCount: matched.length,
        billIds: matched.map((m) => m.id),
        channel: input.channel,
      };
    });
  }
}

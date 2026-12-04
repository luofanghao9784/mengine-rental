import { randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import { Prisma, type ContractTreaty } from '@mengine/database';
import {
  TENANT_CHECKOUT_FUTURE_REFUND,
  addMoney,
  subMoney,
  calculateTenantCheckoutSettlement,
  hasStaleTenantCheckoutLineKeys,
  hmacBlindIndex,
  isTenantCheckoutFutureBillRefund,
  redactAggregate,
  redactSettlementCommentNumbers,
  resolveFieldVisible,
  toDecimal,
  toMoneyStr,
  type CheckoutAdjustmentItem,
  type CheckoutPreviewResult,
  type FieldRedactionActor,
  type FieldRedactionSelfMatch,
  type TenantCheckoutSettlementLine,
  type TenantCheckoutSettlementResult,
} from '@mengine/domain-rules';
import { REDACTED_MONEY } from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import type { FinalizeCheckoutParams, TenantCheckoutSettlementLineInput } from './checkout-finalizer';
import { assertCheckoutApprovalBaseline, computeCheckoutDeposit } from './checkout-finalizer';
import { loadTenantV2CheckoutContext } from './tenant-checkout-context';
import type { CheckoutExchange } from './exchange-deposit';

export interface TenantCheckoutRuntimeParams extends FinalizeCheckoutParams {
  checkoutNature?: 'NORMAL' | 'BREACH' | 'NO_DEAL';
  penaltyAmount?: string;
  prepaidElectricity?: { quantity: string; unitPrice: string } | null;
  energyDeductTotal?: string;
  settlementRefundLines?: FinalizeCheckoutParams['settlementRefundLines'];
  settlementDeductLines?: FinalizeCheckoutParams['settlementDeductLines'];
  checkoutRemark?: string | null;
}

function sumAdjustments(items: CheckoutAdjustmentItem[] | undefined, direction: 'DEDUCT' | 'REFUND'): string {
  return (items ?? []).reduce(
    (acc, item) => (item.direction === direction ? addMoney(acc, item.amount) : acc),
    '0.00',
  );
}

const deductConflictMessage = '欠款已变化，请重新试算后再提交退房';
const refundConflictMessage = '应退金额已变化，请重新试算后再提交退房';

type ExchangeBaseline = {
  exchange: CheckoutExchange;
  unpaidBills: readonly { id: string; tradeDirection: string; debtAmount: Prisma.Decimal }[];
  previewOnly?: boolean;
};

function exchangeBaseline(companyId: string, contractId: string, date: string, defaults: TenantCheckoutSettlementResult,
  context: ExchangeBaseline | undefined) {
  if (!context?.exchange) return null;
  const rows = [...defaults.refundLines.filter(isBillRefund), ...defaults.deductLines.filter(l => l.key === 'unpaid_debt')]
    .map(l => `${l.key}:${l.amount}`).sort();
  const debts = context.unpaidBills.filter(b => b.tradeDirection === 'RECEIVABLE' && b.debtAmount.gt(0))
    .map(b => `${b.id}:${toMoneyStr(b.debtAmount)}`).sort();
  return 'ex1-' + hmacBlindIndex(JSON.stringify(['exchange-deposit-v1', companyId, contractId, date, context.exchange, rows, debts]));
}

function assertExchangeBaseline(submitted: string | undefined, expected: string) {
  if (submitted !== expected) throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '资金已变化，请重新试算');
}

function isBillRefund(line: TenantCheckoutSettlementLineInput) {
  return line.key === 'deposit' || line.key === 'remaining_rent' || line.key === 'remaining_property_mgmt' ||
    isTenantCheckoutFutureBillRefund(line);
}

/** 冻结实收驱动的默认应退行；经办人改过或删掉的行仍按原始试算基线核对。 */
export function tenantV2CheckoutRefundBaseline(
  contractId: string,
  checkoutDate: string,
  defaultRefundLines: readonly TenantCheckoutSettlementLine[],
): string {
  const amounts = defaultRefundLines
    .filter(isBillRefund)
    .map(({ key, amount }) => `${key}:${toMoneyStr(amount)}`)
    .sort();
  return hmacBlindIndex(JSON.stringify(['tenant-v2-checkout-refunds', contractId, checkoutDate, amounts]));
}

function assertTenantV2CheckoutLineKeysCurrent(
  params: Pick<TenantCheckoutRuntimeParams, 'settlementDeductLines' | 'settlementRefundLines'>,
  current: TenantCheckoutSettlementResult,
) {
  if (hasStaleTenantCheckoutLineKeys(params.settlementDeductLines, current.deductLines)) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, deductConflictMessage);
  }
  if (hasStaleTenantCheckoutLineKeys(params.settlementRefundLines, current.refundLines)) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, refundConflictMessage);
  }
}

function assertBillLinesCurrent(
  submitted: TenantCheckoutSettlementLineInput[] | undefined,
  current: TenantCheckoutSettlementLine[],
  isBillLine: (line: TenantCheckoutSettlementLineInput) => boolean,
  previewKeys: Set<string> | undefined,
  message: string,
) {
  if (!submitted) return;
  for (const line of submitted) {
    if (line.manuallyEdited || !isBillLine(line)) continue;
    const fresh = current.find((row) => row.key === line.key);
    if (!fresh || compareMoneyMismatch(line.amount, fresh.amount)) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, message);
    }
  }
  // 试算时就存在、提交时省略的行可能是人工删除；只拦截试算后新增的系统行。
  if (previewKeys && current.some((row) =>
    !previewKeys.has(row.key) && !submitted.some((line) => line.key === row.key && line.manuallyEdited),
  )) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, message);
  }
}

async function loadTenantV2CheckoutInput(
  tx: Prisma.TransactionClient,
  contractId: string,
  params: TenantCheckoutRuntimeParams,
  depositHeld: string,
  unpaidDebt: string,
) {
  const ctx = await loadTenantV2CheckoutContext(tx, contractId, params.actualCheckoutDate);

  const extraRefundLines: Array<{ feeName: string; amount: string; comment: string; periodLabel: null }> = [];
  if (toDecimal(ctx.futureCollectedRefundTotal).gt(0)) {
    extraRefundLines.push({
      ...TENANT_CHECKOUT_FUTURE_REFUND,
      amount: ctx.futureCollectedRefundTotal,
      periodLabel: null,
    });
  }

  const adjRefund = (params.adjustments ?? [])
    .filter((a) => a.direction === 'REFUND')
    .map((a) => ({ feeName: a.label, amount: a.amount, comment: a.label, periodLabel: null }));
  const adjDeduct = (params.adjustments ?? [])
    .filter((a) => a.direction === 'DEDUCT')
    .map((a) => ({ feeName: a.label, amount: a.amount, comment: a.label, periodLabel: null }));

  const input = {
    depositHeld,
    proratedRent: ctx.proratedRent,
    propertyMgmt: ctx.propertyMgmt,
    prepaidElectricity: params.prepaidElectricity
      ? { ...params.prepaidElectricity, checkoutDate: params.actualCheckoutDate }
      : null,
    unpaidDebt,
    penaltyAmount: params.penaltyAmount,
    energyDeductTotal: params.energyDeductTotal,
    extraRefundLines: [...extraRefundLines, ...adjRefund],
    extraDeductLines: adjDeduct,
  };
  return { ctx, input };
}

export async function assertFrozenTenantV2CheckoutCurrent(
  tx: Prisma.TransactionClient,
  contractId: string,
  params: TenantCheckoutRuntimeParams,
  depositHeld: string,
  unpaidDebt: string,
  context?: ExchangeBaseline & { companyId: string },
) {
  const { input } = await loadTenantV2CheckoutInput(tx, contractId, params, depositHeld, unpaidDebt);
  const current = calculateTenantCheckoutSettlement(input);
  const baseline = context && exchangeBaseline(context.companyId, contractId, params.actualCheckoutDate, current, context);
  if (baseline) assertExchangeBaseline(params.frozenTenantV2RefundBaseline, baseline);
  assertTenantV2CheckoutLineKeysCurrent(params, current);
  if (!baseline) assertCheckoutApprovalBaseline(
    params.frozenTenantV2RefundBaseline,
    tenantV2CheckoutRefundBaseline(contractId, params.actualCheckoutDate, current.refundLines),
  );
}

export async function resolveTenantV2CheckoutSettlement(
  tx: Prisma.TransactionClient,
  contract: Pick<ContractTreaty, 'id' | 'rentType' | 'lifecycleVersion' | 'depositMoney' | 'companyId'>,
  params: TenantCheckoutRuntimeParams,
  unpaidDebt: string,
  context?: ExchangeBaseline,
) {
  const depositHeld = await computeCheckoutDeposit(tx, contract, context?.exchange?.consumed);
  const { ctx, input } = await loadTenantV2CheckoutInput(tx, contract.id, params, depositHeld, unpaidDebt);
  const defaults = calculateTenantCheckoutSettlement(input);
  const baseline = exchangeBaseline(contract.companyId, contract.id, params.actualCheckoutDate, defaults, context);
  if (baseline && !context?.previewOnly) assertExchangeBaseline(params.previewBillLineKeys, baseline);
  const billRefunds = defaults.refundLines.filter(isBillRefund);
  const isDebt = (line: TenantCheckoutSettlementLineInput) => line.key === 'unpaid_debt';
  const billDebts = defaults.deductLines.filter(isDebt);
  const billLineKeys = [...billDebts, ...billRefunds].map((line) => line.key).join(',');
  const previewKeys = baseline || params.previewBillLineKeys === undefined ? undefined : new Set(params.previewBillLineKeys.split(','));
  let settlement = defaults;
  if (params.settlementDeductLines || params.settlementRefundLines) {
    assertBillLinesCurrent(params.settlementDeductLines, billDebts, isDebt, previewKeys, deductConflictMessage);
    assertBillLinesCurrent(params.settlementRefundLines, billRefunds, isBillRefund, previewKeys, refundConflictMessage);
    assertTenantV2CheckoutLineKeysCurrent(params, defaults);
    settlement = calculateTenantCheckoutSettlement({
      ...input,
      refundLinesOverride: params.settlementRefundLines,
      deductLinesOverride: params.settlementDeductLines,
    });
  }

  const preview: CheckoutPreviewResult = {
    depositHeld,
    proratedRentAmount: settlement.occupiedRentAmount,
    unpaidBillsTotal: unpaidDebt,
    extraDeductTotal: addMoney(
      addMoney(params.penaltyAmount ?? '0.00', params.energyDeductTotal ?? '0.00'),
      sumAdjustments(params.adjustments, 'DEDUCT'),
    ),
    extraRefundTotal: addMoney(ctx.futureCollectedRefundTotal, sumAdjustments(params.adjustments, 'REFUND')),
    netRefundOrCollect: settlement.netRefundOrCollect,
  };

  return {
    preview,
    settlement,
    billLineKeys: baseline ?? billLineKeys,
    refundBaseline: baseline ?? tenantV2CheckoutRefundBaseline(contract.id, params.actualCheckoutDate, defaults.refundLines),
  };
}

async function resolveFeeSubject(
  tx: Prisma.TransactionClient,
  line: TenantCheckoutSettlementLine,
) {
  if (line.level1Code && line.level2Code) {
    const exact = await tx.feeSubject.findFirst({
      where: { groupCode: line.level1Code, subjectCode: line.level2Code },
    });
    if (exact) return exact;
  }
  return (
    (await tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'deposit' } })) ??
    (await tx.feeSubject.findFirst({ where: { groupCode: '121' } }))
  );
}

export async function createTenantV2CheckoutSettlementBill(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    actorMemberId: string;
    contract: ContractTreaty;
    params: TenantCheckoutRuntimeParams;
    settlement: TenantCheckoutSettlementResult;
    tradeDirection: 'PAYABLE' | 'RECEIVABLE';
    absAmt: string;
  },
) {
  const { companyId, actorMemberId, contract, params, settlement, tradeDirection, absAmt } = input;
  const counterpartyType = 'TENANT';
  const bill = await tx.financeBill.create({
    data: {
      companyId,
      billCode: `ZD-TF-${Date.now().toString().slice(-7)}-${randomUUID().slice(0, 3).toUpperCase()}`,
      storeId: contract.storeId,
      housingId: contract.housingId,
      roomId: contract.roomId,
      contractId: contract.id,
      sourceType: 'CHECKOUT_SETTLEMENT',
      tradeDirection,
      counterpartyType,
      counterpartyName: contract.counterpartyNameSnapshot,
      propertyAddressSnapshot: contract.propertyAddressSnapshot,
      houseCodeSnapshot: contract.houseCodeSnapshot,
      billTerm: '退房结算单',
      tradeDate: new Date(`${params.actualCheckoutDate}T00:00:00Z`),
      receivableAmount: absAmt,
      realAmount: '0.00',
      debtAmount: absAmt,
      billStatus: 'PENDING',
      salesmanMemberId: actorMemberId,
    },
  });

  let netReceivable = '0.00';
  const itemCreates: Array<Promise<unknown>> = [];
  // 明细同一事务内 createdAt 默认相同；显式递增 1ms，保证 7.3 备注按系统行顺序稳定输出。
  const itemCreatedBase = Date.now();
  let itemOrder = 0;
  for (const line of settlement.refundLines.filter((l) => toDecimal(l.amount).gt(0))) {
    const subj = await resolveFeeSubject(tx, line);
    if (!subj) throw new Error('缺少退房结算费用科目');
    itemCreates.push(
      tx.financeBillItem.create({
        data: {
          companyId,
          billId: bill.id,
          billItemCode: `ZDMX-TF-${randomUUID().slice(0, 6).toUpperCase()}`,
          feeSubjectId: subj.id,
          level1Code: subj.groupCode,
          level2Code: subj.subjectCode,
          tradeDirection: 'PAYABLE',
          itemTradeDate: new Date(`${params.actualCheckoutDate}T00:00:00Z`),
          amount: line.amount,
          costBearingParty: 'COMPANY',
          remark: `${line.feeName}：${line.comment}`.slice(0, 255),
          createdAt: new Date(itemCreatedBase + itemOrder++),
        },
      }),
    );
    netReceivable = subMoney(netReceivable, line.amount);
  }
  for (const line of settlement.deductLines.filter((l) => toDecimal(l.amount).gt(0))) {
    const subj = await resolveFeeSubject(tx, line);
    if (!subj) throw new Error('缺少退房结算费用科目');
    itemCreates.push(
      tx.financeBillItem.create({
        data: {
          companyId,
          billId: bill.id,
          billItemCode: `ZDMX-TF-${randomUUID().slice(0, 6).toUpperCase()}`,
          feeSubjectId: subj.id,
          level1Code: subj.groupCode,
          level2Code: subj.subjectCode,
          tradeDirection: 'RECEIVABLE',
          itemTradeDate: new Date(`${params.actualCheckoutDate}T00:00:00Z`),
          amount: line.amount,
          costBearingParty: counterpartyType,
          remark: `${line.feeName}：${line.comment}`.slice(0, 255),
          createdAt: new Date(itemCreatedBase + itemOrder++),
        },
      }),
    );
    netReceivable = addMoney(netReceivable, line.amount);
  }
  await Promise.all(itemCreates);

  const expectedNetReceivable = tradeDirection === 'RECEIVABLE' ? absAmt : subMoney('0.00', absAmt);
  if (compareMoneyMismatch(netReceivable, expectedNetReceivable)) {
    throw new Error(`退房结算明细净应收 ${netReceivable} 与单据净应收 ${expectedNetReceivable} 不一致`);
  }

  return bill;
}

function compareMoneyMismatch(a: string, b: string): boolean {
  return toDecimal(a).comparedTo(toDecimal(b)) !== 0;
}

export function resolveTenantCheckoutMoneyVisible(input: {
  actor: FieldRedactionActor;
  businessType: ContractTreaty['businessType'];
  selfMatch?: FieldRedactionSelfMatch;
}): boolean {
  const depositVisible = resolveFieldVisible(input.actor, {
    party: 'TENANT',
    businessType: input.businessType,
    field: 'deposit',
    selfMatch: input.selfMatch,
  });
  const rentVisible = resolveFieldVisible(input.actor, {
    party: 'TENANT',
    businessType: input.businessType,
    field: 'rent',
    selfMatch: input.selfMatch,
  });
  return depositVisible && rentVisible;
}

export function redactTenantCheckoutSettlementForActor(input: {
  actor: FieldRedactionActor;
  businessType: ContractTreaty['businessType'];
  selfMatch?: FieldRedactionSelfMatch;
  settlement: TenantCheckoutSettlementResult;
}): TenantCheckoutSettlementResult & { moneyVisible: boolean } {
  const moneyVisible = resolveTenantCheckoutMoneyVisible({
    actor: input.actor,
    businessType: input.businessType,
    selfMatch: input.selfMatch,
  });

  const mapLine = (line: TenantCheckoutSettlementLine) => ({
    ...line,
    amount: moneyVisible ? line.amount : REDACTED_MONEY,
    comment: moneyVisible ? line.comment : redactSettlementCommentNumbers(line.comment),
  });

  const refundLines = input.settlement.refundLines.map(mapLine);
  const deductLines = input.settlement.deductLines.map(mapLine);

  const refundTotal = moneyVisible
    ? redactAggregate(refundLines.map((l) => ({ amount: l.amount, visible: l.amount !== REDACTED_MONEY })))
    : REDACTED_MONEY;
  const deductTotal = moneyVisible
    ? redactAggregate(deductLines.map((l) => ({ amount: l.amount, visible: l.amount !== REDACTED_MONEY })))
    : REDACTED_MONEY;

  const netVisible = moneyVisible;
  const netRefundOrCollect = netVisible ? input.settlement.netRefundOrCollect : REDACTED_MONEY;
  const settlementDisplayTotal = netVisible ? input.settlement.settlementDisplayTotal : REDACTED_MONEY;

  return {
    ...input.settlement,
    refundLines,
    deductLines,
    refundTotal,
    deductTotal,
    netRefundOrCollect,
    settlementDisplayTotal,
    occupiedRentAmount: netVisible ? input.settlement.occupiedRentAmount : REDACTED_MONEY,
    moneyVisible,
  };
}

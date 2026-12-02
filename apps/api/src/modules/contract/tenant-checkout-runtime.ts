import { randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import { Prisma, type ContractTreaty } from '@mengine/database';
import {
  addMoney,
  subMoney,
  calculateTenantCheckoutSettlement,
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
import { computeCheckoutDeposit } from './checkout-finalizer';
import { loadTenantV2CheckoutContext } from './tenant-checkout-context';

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

const futureRefundComment = '退房日后未开始账期已收部分整期退还（内部约定，待与全房通核对）';

function isBillRefund(line: TenantCheckoutSettlementLineInput) {
  // extra-refund-0 也可能是经办人的调整行；只有系统生成的未来账期退款使用这段注释。
  return line.key === 'deposit' || line.key === 'remaining_rent' || line.key === 'remaining_property_mgmt' ||
    (line.key === 'extra-refund-0' && line.feeName === '未住账期已收' && line.comment === futureRefundComment);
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

export async function resolveTenantV2CheckoutSettlement(
  tx: Prisma.TransactionClient,
  contract: Pick<ContractTreaty, 'id' | 'rentType' | 'lifecycleVersion' | 'depositMoney'>,
  params: TenantCheckoutRuntimeParams,
) {
  const depositHeld = await computeCheckoutDeposit(tx, contract);
  const ctx = await loadTenantV2CheckoutContext(tx, contract, params.actualCheckoutDate, depositHeld);

  const extraRefundLines: Array<{ feeName: string; amount: string; comment: string; periodLabel: null }> = [];
  if (toDecimal(ctx.futureCollectedRefundTotal).gt(0)) {
    extraRefundLines.push({
      feeName: '未住账期已收',
      amount: ctx.futureCollectedRefundTotal,
      comment: futureRefundComment,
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
    unpaidDebt: ctx.unpaidDebt,
    penaltyAmount: params.penaltyAmount,
    energyDeductTotal: params.energyDeductTotal,
    extraRefundLines: [...extraRefundLines, ...adjRefund],
    extraDeductLines: adjDeduct,
  };
  const defaults = calculateTenantCheckoutSettlement(input);
  const billRefunds = defaults.refundLines.filter(isBillRefund);
  const isDebt = (line: TenantCheckoutSettlementLineInput) => line.key === 'unpaid_debt';
  const billDebts = defaults.deductLines.filter(isDebt);
  const billLineKeys = [...billDebts, ...billRefunds].map((line) => line.key).join(',');
  const previewKeys = params.previewBillLineKeys === undefined ? undefined : new Set(params.previewBillLineKeys.split(','));
  let settlement = defaults;
  if (params.settlementDeductLines || params.settlementRefundLines) {
    assertBillLinesCurrent(params.settlementDeductLines, billDebts, isDebt, previewKeys, '欠款已变化，请重新试算后再提交退房');
    assertBillLinesCurrent(params.settlementRefundLines, billRefunds, isBillRefund, previewKeys, '应退金额已变化，请重新试算后再提交退房');
    settlement = calculateTenantCheckoutSettlement({
      ...input,
      refundLinesOverride: params.settlementRefundLines,
      deductLinesOverride: params.settlementDeductLines,
      honorEmptyOverrides: previewKeys !== undefined,
    });
  }

  const preview: CheckoutPreviewResult = {
    depositHeld,
    proratedRentAmount: settlement.occupiedRentAmount,
    unpaidBillsTotal: ctx.unpaidDebt,
    extraDeductTotal: addMoney(
      addMoney(params.penaltyAmount ?? '0.00', params.energyDeductTotal ?? '0.00'),
      sumAdjustments(params.adjustments, 'DEDUCT'),
    ),
    extraRefundTotal: addMoney(ctx.futureCollectedRefundTotal, sumAdjustments(params.adjustments, 'REFUND')),
    netRefundOrCollect: settlement.netRefundOrCollect,
  };

  return { preview, settlement, billLineKeys };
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

  let signedNet = '0.00';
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
          tradeDirection,
          itemTradeDate: new Date(`${params.actualCheckoutDate}T00:00:00Z`),
          amount: line.amount,
          costBearingParty: tradeDirection === 'PAYABLE' ? 'COMPANY' : counterpartyType,
          remark: `${line.feeName}：${line.comment}`.slice(0, 255),
          createdAt: new Date(itemCreatedBase + itemOrder++),
        },
      }),
    );
    signedNet =
      tradeDirection === 'PAYABLE'
        ? addMoney(signedNet, line.amount)
        : subMoney(signedNet, line.amount);
  }
  const deductDirection = tradeDirection === 'PAYABLE' ? 'RECEIVABLE' : 'PAYABLE';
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
          tradeDirection: deductDirection,
          itemTradeDate: new Date(`${params.actualCheckoutDate}T00:00:00Z`),
          amount: line.amount,
          costBearingParty: deductDirection === 'PAYABLE' ? 'COMPANY' : counterpartyType,
          remark: `${line.feeName}：${line.comment}`.slice(0, 255),
          createdAt: new Date(itemCreatedBase + itemOrder++),
        },
      }),
    );
    signedNet =
      tradeDirection === 'PAYABLE'
        ? subMoney(signedNet, line.amount)
        : addMoney(signedNet, line.amount);
  }
  await Promise.all(itemCreates);

  if (compareMoneyMismatch(toMoneyStr(toDecimal(signedNet).abs()), absAmt)) {
    throw new Error(`退房结算明细净值 ${signedNet} 与单据金额 ${absAmt} 不一致`);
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

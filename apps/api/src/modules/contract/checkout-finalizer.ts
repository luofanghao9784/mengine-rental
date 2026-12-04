import { randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES, type CoreBizType } from '@mengine/contracts';
import { Prisma, type ContractTreaty } from '@mengine/database';
import {
  addMoney,
  calculateCheckoutPreview,
  encryptPii,
  hmacBlindIndex,
  maskBankAccount,
  NEW_CONTRACT_LIFECYCLE_VERSION,
  redactMoney,
  resolveBillAmountVisible,
  resolveFieldVisible,
  toDecimal,
  toMoneyStr,
  type CheckoutAdjustmentItem,
  type CheckoutPreviewResult,
  type FieldRedactionActor,
  type FieldRedactionSelfMatch,
  type TenantCheckoutSettlementResult,
} from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import { lockBillBalance, updateBillBalance } from '../finance/bill-balance';
import { billItemAmountsAlreadyNet, billItemSettlementAmount } from '../finance/bill-item-balance';
import { sortBillItemsForSettlement } from '../finance/finance-settlement-order';
import { isFirstHostingPayableCycleBill } from '../property/hosting-bill-term';
import { checkoutExchange, lockExchangeBills } from './exchange-deposit';
import { hashCheckoutDebtTransfers, planTenantCheckoutDebtTransfers, tenantCheckoutDebtLineTotal } from './tenant-checkout-context';
import {
  assertFrozenTenantV2CheckoutCurrent,
  createTenantV2CheckoutSettlementBill,
  resolveTenantV2CheckoutSettlement,
  type TenantCheckoutRuntimeParams,
} from './tenant-checkout-runtime';

export interface TenantCheckoutSettlementLineInput {
  key?: string;
  feeName: string;
  amount: string;
  periodLabel?: string | null;
  comment?: string;
  manuallyEdited?: boolean;
  level1Code?: string | null;
  level2Code?: string | null;
}

export interface FinalizeCheckoutParams {
  contractId: string;
  actualCheckoutDate: string;
  checkoutTypeCode: string;
  adjustments?: Array<CheckoutAdjustmentItem & { feeSubjectId?: string }>;
  refundAccountName?: string | null;
  refundBankName?: string | null;
  refundAccountNo?: string | null;
  refundAccountEncrypted?: string | null;
  refundAccountMasked?: string | null;
  expectedVersion?: number;
  checkoutNature?: 'NORMAL' | 'BREACH' | 'NO_DEAL';
  penaltyAmount?: string;
  prepaidElectricity?: { quantity: string; unitPrice: string } | null;
  energyDeductTotal?: string;
  settlementRefundLines?: TenantCheckoutSettlementLineInput[];
  settlementDeductLines?: TenantCheckoutSettlementLineInput[];
  previewBillLineKeys?: string;
  checkoutRemark?: string | null;
  /** 审批通过时优先用提交瞬间冻结的结算结果，避免缺参重算导致金额漂移 */
  frozenTenantV2Settlement?: TenantCheckoutSettlementResult;
  frozenTenantV2RefundBaseline?: string;
  frozenDebtTransferHash?: string;
  frozenUnpaidBillsTotal?: string;
  /** undefined 为直接退房；null 为无法核对基线的历史审批。 */
  frozenLegacyTenantBillLineKeys?: string | null;
}

/**
 * Computes accrued unpaid debt up to `actualCheckoutDate` (excluding future un-due cycle bills).
 */
export async function computeAccruedUnpaidBills(
  tx: Prisma.TransactionClient,
  contractId: string,
  actualCheckoutDate: string,
  includeBadDebt = false,
) {
  const checkoutDateObj = new Date(`${actualCheckoutDate}T23:59:59Z`);
  return tx.financeBill.findMany({
    where: {
      contractId,
      deletedAt: null,
      billStatus: { in: ['PENDING', 'OVERDUE', 'PARTIAL', ...(includeBadDebt ? ['BAD_DEBT' as const] : [])] },
      OR: [
        { billPeriodStart: { lte: checkoutDateObj } },
        { AND: [{ billPeriodStart: null }, { tradeDate: { lte: checkoutDateObj } }] },
      ],
    },
    select: {
      id: true,
      billCode: true,
      billTerm: true,
      sourceType: true,
      tradeDirection: true,
      billStatus: true,
      receivableAmount: true,
      realAmount: true,
      debtAmount: true,
      version: true,
      tradeDate: true,
      items: {
        select: {
          level1Code: true,
          level2Code: true,
          amount: true,
          realAmount: true,
          remark: true,
          feeSubject: { select: { subjectName: true } },
        },
      },
    },
    orderBy: [{ tradeDate: 'asc' }, { id: 'asc' }],
  });
}

export async function computeCheckoutDeposit(
  tx: Prisma.TransactionClient,
  contract: Pick<ContractTreaty, 'id' | 'rentType' | 'lifecycleVersion' | 'depositMoney'>,
  consumed = false,
) {
  if (contract.lifecycleVersion !== NEW_CONTRACT_LIFECYCLE_VERSION) return toMoneyStr(contract.depositMoney);
  if (consumed) return '0.00';

  // 按明细分摊取实收实付金额，避免把同一张账单的租金计入押金。
  const allocations = await tx.financeFlowAllocation.findMany({
    where: {
      bill: { deletedAt: null, sourceType: { not: 'CHECKOUT_SETTLEMENT' },
        ...(contract.rentType === 'LANDLORD_PAYABLE' ? { contractId: contract.id } : {}) },
      ...(contract.rentType === 'TENANT_RECEIVABLE' ? { OR: [
        { bill: { contractId: contract.id }, billItem: { currentRefundContractId: null } },
        { billItem: { currentRefundContractId: contract.id } },
      ] } : {}),
      billItem: { level1Code: '121', level2Code: 'deposit' },
      flow: { isReversed: false, natureCode: { not: 'REVERSAL' } },
    },
    select: { allocatedAmount: true, flow: { select: { tradeDirection: true } } },
  });
  const depositDirection = contract.rentType === 'TENANT_RECEIVABLE' ? 'RECEIVABLE' : 'PAYABLE';
  const balance = allocations.reduce(
    (total, allocation) => allocation.flow.tradeDirection === depositDirection
      ? total.plus(allocation.allocatedAmount)
      : total.minus(allocation.allocatedAmount),
    toDecimal(0),
  );
  return toMoneyStr(balance.isNegative() ? 0 : balance);
}

export type CheckoutRentType = 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';

export type CheckoutSettlementDirectionName =
  | 'PAY_TO_COUNTERPARTY'
  | 'COLLECT_FROM_COUNTERPARTY'
  | 'NONE';

type MoneyLike = { toString(): string } | string | number;

interface CheckoutBillItemInput {
  level1Code?: string | null;
  level2Code?: string | null;
  amount: MoneyLike;
  realAmount: MoneyLike;
}

interface CheckoutDebtBillInput {
  tradeDirection: string;
  debtAmount: MoneyLike;
  sourceType?: string | null;
  items?: ReadonlyArray<CheckoutBillItemInput>;
}

/**
 * 房东退房时，未付押金是否计入欠款。
 * 待与全房通核对：房东退房表单没有采集（spec:562-563）。内部约定：不计入。
 * 押金本身可退，公司没有实付的部分在退房时不再补付；否则等于「先欠着押金、退房时再付，付了却不退」。
 * 只有已开始租期的未付房租等才计入应付。租客合同的未付押金是租客欠公司，仍按原口径计入。
 */
export const LANDLORD_CHECKOUT_COUNTS_UNPAID_DEPOSIT = false;

/** 账单里押金分项的未付金额。押金分项按费用科目 121 + deposit 识别，与押金实收算法一致。只在合同周期账单上生效。 */
function landlordDepositItemOutstanding(bill: CheckoutDebtBillInput): string {
  if (bill.sourceType !== 'CONTRACT_CYCLE') return '0.00';
  let sum = '0.00';
  for (const item of bill.items ?? []) {
    if (item.level1Code !== '121' || item.level2Code !== 'deposit') continue;
    const outstanding = toDecimal(item.amount.toString()).minus(item.realAmount.toString());
    if (outstanding.gt(0)) sum = addMoney(sum, outstanding);
  }
  return sum;
}

/**
 * 退房欠款只累计与合同方向一致的未结账单。
 * 待与全房通核对：房东合同的未结账单是应付（公司欠房东），租客合同的未结账单是应收。
 * 对向账单不计入，避免把不是这笔结算该扣的钱算进来。
 * 房东合同里的未付押金分项也不计入，见 LANDLORD_CHECKOUT_COUNTS_UNPAID_DEPOSIT。
 */
export function computeCheckoutDebtSum(unpaidBills: ReadonlyArray<CheckoutDebtBillInput>, rentType: CheckoutRentType): string {
  const countedDirection = rentType === 'LANDLORD_PAYABLE' ? 'PAYABLE' : 'RECEIVABLE';
  const excludeUnpaidDeposit = rentType === 'LANDLORD_PAYABLE' && !LANDLORD_CHECKOUT_COUNTS_UNPAID_DEPOSIT;
  return unpaidBills.reduce((total, bill) => {
    if (bill.tradeDirection !== countedDirection) return total;
    const debt = excludeUnpaidDeposit
      ? toDecimal(bill.debtAmount).minus(landlordDepositItemOutstanding(bill))
      : toDecimal(bill.debtAmount);
    return debt.gt(0) ? addMoney(total, debt) : total;
  }, '0.00');
}

type AccruedUnpaidBill = Awaited<ReturnType<typeof computeAccruedUnpaidBills>>[number];

async function applyTenantCheckoutDebtTransfer(
  tx: Prisma.TransactionClient,
  transfer: { bill: AccruedUnpaidBill; amount: string },
  audit: { companyId: string; actorMemberId: string; requestId?: string; contractId: string; settlementBillId: string | null },
) {
  const { bill, amount } = transfer;
  const nextDebt = bill.debtAmount.minus(amount);
  const fullyTransferred = nextDebt.isZero();
  const nextStatus = fullyTransferred ? 'SETTLED' : bill.billStatus;
  const nextReceivable = bill.receivableAmount.minus(amount);
  const arrearsCarryItems: Array<{ id: string; before: string; after: string }> = [];
  // 单头只留原单应继续核销的本金，明细单独记录结转额，保留历史应收、实收和抵扣。
  const items = await tx.financeBillItem.findMany({ where: { billId: bill.id } });
  const amountsAlreadyNet = billItemAmountsAlreadyNet({ receivableAmount: bill.receivableAmount, items });
  let remaining = toDecimal(amount);
  for (const item of sortBillItemsForSettlement({ tradeDirection: bill.tradeDirection, items })) {
    if (remaining.isZero()) break;
    if (item.tradeDirection !== bill.tradeDirection) continue;
    const outstanding = billItemSettlementAmount(item, amountsAlreadyNet).minus(item.realAmount);
    if (outstanding.lte(0)) continue;
    const reduction = remaining.lt(outstanding) ? remaining : outstanding;
    const after = addMoney(item.arrearsCarryMoney, reduction);
    await tx.financeBillItem.update({ where: { id: item.id }, data: { arrearsCarryMoney: after } });
    arrearsCarryItems.push({ id: item.id, before: toMoneyStr(item.arrearsCarryMoney), after });
    remaining = remaining.minus(reduction);
  }
  // 没有明细的历史账单仍可全额结转，由单头和审计保留变更金额。
  if (remaining.gt(0) && !(fullyTransferred && items.length === 0)) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '原账单剩余明细不足以结转欠款，请核对后重新办理退房');
  }
  await updateBillBalance(tx, bill, {
    billStatus: nextStatus,
    debtAmount: toMoneyStr(nextDebt),
    receivableAmount: toMoneyStr(nextReceivable),
    ...(fullyTransferred ? { isOverdue: false, overdueDays: 0 } : {}),
  });
  await appendAuditLog(tx, {
    companyId: audit.companyId,
    actorMemberId: audit.actorMemberId,
    requestId: audit.requestId,
    entityType: 'FinanceBill',
    entityId: bill.id,
    actionCode: 'BILL_DEBT_MERGED_INTO_CHECKOUT',
    deltaAmount: toMoneyStr(toDecimal(amount).negated()),
    beforeState: {
      billStatus: bill.billStatus,
      receivableAmount: toMoneyStr(bill.receivableAmount),
      debtAmount: toMoneyStr(bill.debtAmount),
      realAmount: toMoneyStr(bill.realAmount),
    },
    afterState: {
      contractId: audit.contractId,
      settlementBillId: audit.settlementBillId,
      billStatus: nextStatus,
      receivableAmount: toMoneyStr(nextReceivable),
      debtAmount: toMoneyStr(nextDebt),
      realAmount: toMoneyStr(bill.realAmount),
      arrearsCarryItems,
    },
  });
}

export function legacyTenantCheckoutBillLineKeys(
  contractId: string,
  actualCheckoutDate: string,
  unpaidBills: ReadonlyArray<Pick<CheckoutDebtBillInput, 'tradeDirection' | 'debtAmount'> & { id: string; version: number }>,
  preview: CheckoutPreviewResult,
): string {
  // 旧版没有可回传的系统行。在同一个查询参数里传不透明基线，避免暴露受限金额。
  const billKeys = unpaidBills
    .filter((bill) => bill.tradeDirection === 'RECEIVABLE')
    .map((bill) => `${bill.id}:${bill.version}:${toMoneyStr(bill.debtAmount)}`)
    .sort();
  return hmacBlindIndex(JSON.stringify(['legacy-tenant-checkout', contractId, actualCheckoutDate, billKeys, preview]));
}

export function assertCheckoutApprovalBaseline(submitted: string | null | undefined, current: string): void {
  if (submitted === current) return;
  throw new DomainHttpException(
    HttpStatus.CONFLICT,
    ERROR_CODES.CONFLICT,
    '退房试算基线已变化或缺失，请重新试算并提交退房（须先驳回原审批）',
  );
}

export function assertLegacyTenantCheckoutBaseline(
  submitted: string | null | undefined,
  current: string,
  action: 'submit' | 'approve' = 'submit',
): void {
  if (action === 'approve') return assertCheckoutApprovalBaseline(submitted, current);
  // 与 v2 一样兼容没有回传基线的旧 API 调用方。
  if (submitted === current || submitted === undefined) return;
  throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '结算账单已变化，请重新试算后再提交退房');
}

/**
 * 净额的正负号保持「押金 − 欠款 − 折算 ± 调整」，不因合同类型翻转。
 * 待与全房通核对：正数是押金余额。租客合同由公司退给租客，开应付；
 * 房东合同由房东退给公司，开应收。负数方向相反。零不生成结算单。
 */
export function resolveCheckoutSettlementDirection(
  netRefundOrCollect: string,
  rentType: CheckoutRentType,
): {
  settlementDirection: CheckoutSettlementDirectionName;
  tradeDirection: 'PAYABLE' | 'RECEIVABLE' | null;
} {
  const net = toDecimal(netRefundOrCollect);
  if (net.isZero()) {
    return { settlementDirection: 'NONE', tradeDirection: null };
  }
  const positivePaysCounterparty = rentType === 'TENANT_RECEIVABLE';
  const payToCounterparty = positivePaysCounterparty ? net.isPositive() : net.isNegative();
  if (payToCounterparty) {
    return { settlementDirection: 'PAY_TO_COUNTERPARTY', tradeDirection: 'PAYABLE' };
  }
  return { settlementDirection: 'COLLECT_FROM_COUNTERPARTY', tradeDirection: 'RECEIVABLE' };
}

interface CheckoutPreviewMoney {
  depositHeld: string;
  proratedRentAmount: string;
  unpaidBillsTotal: string;
  extraDeductTotal: string;
  extraRefundTotal: string;
  netRefundOrCollect: string;
}

interface CheckoutUnpaidBillInput {
  id: string;
  billCode: string;
  billTerm: string | null;
  sourceType?: string | null;
  tradeDirection: string;
  debtAmount: { toString(): string } | string | number;
  tradeDate: Date | string;
  items?: Array<{
    level2Code?: string | null;
    remark?: string | null;
    feeSubject?: { subjectName?: string | null } | null;
  }>;
}

export interface CheckoutUnpaidBillView {
  id: string;
  billCode: string;
  billTerm: string | null;
  tradeDirection: string;
  debtAmount: string;
  tradeDate: string;
}

function projectCheckoutMoney(value: string, visible: boolean): string {
  const shown = redactMoney(value, visible);
  if (shown == null) {
    throw new Error('退房预览金额在可见时不应为空');
  }
  return shown;
}

function formatCheckoutTradeDate(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value.slice(0, 10);
}

/** 与房源账单列表同一套押金信号，避免退房预览和账单列表对同一行给出不同可见性。 */
function checkoutBillHasDepositSignal(bill: CheckoutUnpaidBillInput): boolean {
  if (bill.sourceType === 'DEPOSIT_EARNEST') return true;
  if (isFirstHostingPayableCycleBill({ sourceType: bill.sourceType ?? undefined, billTerm: bill.billTerm })) return true;
  if (typeof bill.billTerm === 'string' && bill.billTerm.startsWith('1/')) return true;
  return (bill.items ?? []).some((item) => {
    const code = item.level2Code ?? '';
    const remark = item.remark ?? '';
    const subjectName = item.feeSubject?.subjectName ?? '';
    return code === 'deposit' || code.toLowerCase().includes('deposit') || subjectName.includes('押') || remark.includes('押');
  });
}

function billTradeDirection(value: string): 'RECEIVABLE' | 'PAYABLE' | null {
  if (value === 'RECEIVABLE' || value === 'PAYABLE') return value;
  return null;
}

/**
 * 退房预览的金额脱敏。合计与净额只要有一项不可见就整笔遮蔽，不把可见行加出来再返回。
 * 欠款合计在全部可见时返回公式原值，不把应收和应付重新加总。
 */
export function redactCheckoutPreviewForActor(input: {
  actor: FieldRedactionActor;
  rentType: CheckoutRentType;
  businessType: CoreBizType;
  selfMatch?: FieldRedactionSelfMatch;
  preview: CheckoutPreviewMoney;
  unpaidBills: ReadonlyArray<CheckoutUnpaidBillInput>;
}): { preview: CheckoutPreviewMoney; unpaidBills: CheckoutUnpaidBillView[] } {
  const party = input.rentType === 'LANDLORD_PAYABLE' ? 'LANDLORD' : 'TENANT';
  const targetBase = {
    party,
    businessType: input.businessType,
    selfMatch: input.selfMatch,
  } as const;
  const depositVisible = resolveFieldVisible(input.actor, { ...targetBase, field: 'deposit' });
  const rentVisible = resolveFieldVisible(input.actor, { ...targetBase, field: 'rent' });
  const countedDirection = input.rentType === 'LANDLORD_PAYABLE' ? 'PAYABLE' : 'RECEIVABLE';
  const debtGateVisible = resolveBillAmountVisible(input.actor, {
    tradeDirection: countedDirection,
    hasDepositSignal: false,
    isFirstHostingPayableCycle: false,
    businessType: input.businessType,
    selfMatch: input.selfMatch,
  });

  const unpaidBills = input.unpaidBills.map((bill) => {
    const tradeDirection = billTradeDirection(bill.tradeDirection);
    const visible =
      tradeDirection != null &&
      resolveBillAmountVisible(input.actor, {
        tradeDirection,
        hasDepositSignal: checkoutBillHasDepositSignal(bill),
        isFirstHostingPayableCycle: isFirstHostingPayableCycleBill({
          sourceType: bill.sourceType ?? undefined,
          billTerm: bill.billTerm,
        }),
        businessType: input.businessType,
        selfMatch: input.selfMatch,
      });
    return {
      visible,
      view: {
        id: bill.id,
        billCode: bill.billCode,
        billTerm: bill.billTerm,
        tradeDirection: bill.tradeDirection,
        debtAmount: projectCheckoutMoney(toMoneyStr(bill.debtAmount), visible),
        tradeDate: formatCheckoutTradeDate(bill.tradeDate),
      },
    };
  });

  const anyBillHidden = unpaidBills.some((bill) => !bill.visible);
  const componentVisible = depositVisible && rentVisible;
  const unpaidVisible = debtGateVisible && !anyBillHidden;
  const netVisible = componentVisible && unpaidVisible;

  return {
    preview: {
      depositHeld: projectCheckoutMoney(input.preview.depositHeld, depositVisible),
      proratedRentAmount: projectCheckoutMoney(input.preview.proratedRentAmount, rentVisible),
      unpaidBillsTotal: projectCheckoutMoney(input.preview.unpaidBillsTotal, unpaidVisible),
      extraDeductTotal: projectCheckoutMoney(input.preview.extraDeductTotal, componentVisible),
      extraRefundTotal: projectCheckoutMoney(input.preview.extraRefundTotal, componentVisible),
      netRefundOrCollect: projectCheckoutMoney(input.preview.netRefundOrCollect, netVisible),
    },
    unpaidBills: unpaidBills.map((bill) => bill.view),
  };
}

/**
 * Shared atomic QFT checkout finalization used by both direct checkout and TENANT_CHECKOUT/LANDLORD_CHECKOUT approval execution.
 */
export async function finalizeCheckoutInTx(
  tx: Prisma.TransactionClient,
  companyId: string,
  actorMemberId: string,
  requestId: string | undefined,
  params: FinalizeCheckoutParams,
) {
  // 房间添加欠费持有同一合同锁：先串行化，再读取欠款与核对冻结金额。
  await tx.$queryRaw`
    SELECT id FROM contract_treaties
    WHERE id = ${params.contractId}::uuid AND rent_type = 'TENANT_RECEIVABLE' AND deleted_at IS NULL
    FOR NO KEY UPDATE
  `;
  const c = await tx.contractTreaty.findFirst({ where: { id: params.contractId, deletedAt: null } });
  if (!c) {
    throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
  }
  if (c.contractStatus === 'SETTLED_CLOSED' || c.contractStatus === 'TERMINATED') {
    throw new DomainHttpException(
      HttpStatus.CONFLICT,
      ERROR_CODES.STATE_TRANSITION_INVALID,
      '已结清或已终止的合同不可重复退房结算',
    );
  }
  if (params.expectedVersion !== undefined && c.version !== params.expectedVersion) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Contract version mismatch');
  }

  const isTenantV2 = c.rentType === 'TENANT_RECEIVABLE' && c.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION;
  if (isTenantV2) {
    // 退款与结转都要在财务核销的余额锁内复核；包括尚未收款的未来账单和独立押金单。
    await lockExchangeBills(tx, c);
  }

  const checkoutDateCutoff = new Date(`${params.actualCheckoutDate}T23:59:59Z`);
  const exchange = isTenantV2 ? await checkoutExchange(tx, c, false) : null;
  const unpaidBills = await computeAccruedUnpaidBills(tx, c.id, params.actualCheckoutDate, !!exchange);
  const debtSum = computeCheckoutDebtSum(unpaidBills, c.rentType);

  const runtimeParams = params as TenantCheckoutRuntimeParams;
  let tenantV2Settlement = isTenantV2 ? params.frozenTenantV2Settlement ?? null : null;
  let preview: ReturnType<typeof calculateCheckoutPreview>;
  if (isTenantV2 && tenantV2Settlement) {
    const depositHeld = await computeCheckoutDeposit(tx, c);
    await assertFrozenTenantV2CheckoutCurrent(tx, c.id, runtimeParams, depositHeld, debtSum, { exchange, unpaidBills, companyId });
    preview = {
      depositHeld,
      proratedRentAmount: tenantV2Settlement.occupiedRentAmount,
      unpaidBillsTotal: debtSum,
      extraDeductTotal: tenantV2Settlement.deductTotal,
      extraRefundTotal: tenantV2Settlement.refundTotal,
      netRefundOrCollect: tenantV2Settlement.netRefundOrCollect,
    };
  } else if (isTenantV2) {
    const tenantV2Resolved = await resolveTenantV2CheckoutSettlement(tx, c, runtimeParams, debtSum, { exchange, unpaidBills });
    preview = tenantV2Resolved.preview;
    tenantV2Settlement = tenantV2Resolved.settlement;
  } else {
    preview = calculateCheckoutPreview({
      depositMoney: await computeCheckoutDeposit(tx, c),
      monthlyRent: toMoneyStr(c.rentPrice),
      contractStart: c.contractStart.toISOString().slice(0, 10),
      actualCheckoutDate: params.actualCheckoutDate,
      unpaidBillDebtSum: debtSum,
      extraAdjustments: params.adjustments,
    });
    if (c.rentType === 'TENANT_RECEIVABLE') {
      const approving = params.frozenLegacyTenantBillLineKeys !== undefined;
      const submitted = approving ? params.frozenLegacyTenantBillLineKeys : params.previewBillLineKeys;
      if (submitted !== undefined) {
        // 摘要也绑定试算的各项金额，一致时才可按已确认金额落账。
        const current = legacyTenantCheckoutBillLineKeys(c.id, params.actualCheckoutDate, unpaidBills, preview);
        assertLegacyTenantCheckoutBaseline(submitted, current, approving ? 'approve' : 'submit');
      }
    }
  }

  const debtToTransfer = tenantV2Settlement ? tenantCheckoutDebtLineTotal(tenantV2Settlement) : toDecimal(debtSum);
  const transfers = c.rentType === 'TENANT_RECEIVABLE' ? planTenantCheckoutDebtTransfers(unpaidBills, debtToTransfer) : [];
  if (isTenantV2 && params.frozenTenantV2Settlement) {
    // 旧待审单只有冻结的欠款总额，新单还可核对实际结转的账单与余额。
    const debtChanged = params.frozenDebtTransferHash !== undefined
      ? params.frozenDebtTransferHash !== hashCheckoutDebtTransfers(transfers)
      : debtToTransfer.gt(0) && params.frozenUnpaidBillsTotal !== debtSum;
    if (debtChanged) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '待审批期间欠款已变化，请驳回后重新试算并提交退房');
    }
  }
  // v1 仍只锁结转的账单；与批量核销采用相同的锁顺序，锁前读到的余额由写回版本复核。
  if (!isTenantV2) {
    for (const billId of transfers.map(({ bill }) => bill.id).sort()) {
      await lockBillBalance(tx, billId);
    }
  }

  // 返回本次实际取消的未来单，不能把退房前就已作废的单记作本次取消。
  const cancelledBills = await tx.financeBill.updateManyAndReturn({
    where: {
      contractId: c.id,
      deletedAt: null,
      sourceType: 'CONTRACT_CYCLE',
      billStatus: 'PENDING',
      OR: [
        { billPeriodStart: { gt: checkoutDateCutoff } },
        { AND: [{ billPeriodStart: null }, { tradeDate: { gt: checkoutDateCutoff } }] },
      ],
    },
    data: { billStatus: 'CANCELLED', version: { increment: 1 } },
    select: { id: true, billCode: true, version: true },
  });

  const netDec = toDecimal(preview.netRefundOrCollect);
  const settlement = resolveCheckoutSettlementDirection(preview.netRefundOrCollect, c.rentType);
  let settlementBillId: string | null = null;
  if (settlement.tradeDirection) {
    const direction = settlement.tradeDirection;
    const counterpartyType = c.rentType === 'TENANT_RECEIVABLE' ? 'TENANT' : 'LANDLORD';
    const absAmt = toMoneyStr(netDec.abs());
    if (isTenantV2 && tenantV2Settlement) {
      const bill = await createTenantV2CheckoutSettlementBill(tx, {
        companyId,
        actorMemberId,
        contract: c,
        params: runtimeParams,
        settlement: tenantV2Settlement,
        tradeDirection: direction,
        absAmt,
      });
      settlementBillId = bill.id;
    } else {
      const subj =
        (await tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'deposit' } })) ??
        (await tx.feeSubject.findFirst({ where: { groupCode: '121' } }));
      if (subj) {
        const adjNotes = (params.adjustments || [])
          .map((a) => `${a.label}(${a.direction === 'DEDUCT' ? '扣' : '退'}¥${a.amount})`)
          .join('、');
        const bill = await tx.financeBill.create({
          data: {
            companyId,
            billCode: `ZD-TF-${Date.now().toString().slice(-7)}-${randomUUID().slice(0, 3).toUpperCase()}`,
            storeId: c.storeId,
            housingId: c.housingId,
            roomId: c.roomId,
            contractId: c.id,
            sourceType: 'CHECKOUT_SETTLEMENT',
            tradeDirection: direction,
            counterpartyType,
            counterpartyName: c.counterpartyNameSnapshot,
            propertyAddressSnapshot: c.propertyAddressSnapshot,
            houseCodeSnapshot: c.houseCodeSnapshot,
            billTerm: '退房结算单',
            tradeDate: new Date(`${params.actualCheckoutDate}T00:00:00Z`),
            receivableAmount: absAmt,
            realAmount: '0.00',
            debtAmount: absAmt,
            billStatus: 'PENDING',
            salesmanMemberId: actorMemberId,
          },
        });
        settlementBillId = bill.id;
        await tx.financeBillItem.create({
          data: {
            companyId,
            billId: bill.id,
            billItemCode: `ZDMX-TF-${randomUUID().slice(0, 6).toUpperCase()}`,
            feeSubjectId: subj.id,
            level1Code: subj.groupCode,
            level2Code: subj.subjectCode,
            tradeDirection: direction,
            itemTradeDate: new Date(`${params.actualCheckoutDate}T00:00:00Z`),
            amount: absAmt,
            costBearingParty: direction === 'PAYABLE' ? 'COMPANY' : counterpartyType,
            remark: `退房结算(${params.checkoutTypeCode})${adjNotes ? `｜调整项: ${adjNotes}` : ''}`.slice(0, 255),
          },
        });
      }
    }
  }

  // 净额为零时仍完成抵销，沿用不生成零金额结算单的口径。
  if (settlementBillId || !settlement.tradeDirection) {
    for (const transfer of transfers) {
      await applyTenantCheckoutDebtTransfer(tx, transfer, {
        companyId, actorMemberId, requestId, contractId: c.id, settlementBillId,
      });
    }
  }

  const refundSnapshot = params.refundAccountNo
    ? {
        refundAccountName: params.refundAccountName ?? c.counterpartyNameSnapshot,
        refundBankName: params.refundBankName ?? '',
        refundAccountMasked: maskBankAccount(params.refundAccountNo),
        refundAccountEncrypted: encryptPii(params.refundAccountNo),
      }
    : params.refundAccountMasked
      ? {
          refundAccountName: params.refundAccountName ?? c.counterpartyNameSnapshot,
          refundBankName: params.refundBankName ?? '',
          refundAccountMasked: params.refundAccountMasked,
          ...(params.refundAccountEncrypted ? { refundAccountEncrypted: params.refundAccountEncrypted } : {}),
        }
      : undefined;

  await tx.contractTreaty.update({
    where: { id: c.id, version: c.version },
    data: {
      contractStatus: 'SETTLED_CLOSED',
      checkoutAt: new Date(`${params.actualCheckoutDate}T00:00:00Z`),
      checkoutTypeCode: params.checkoutTypeCode,
      ...(refundSnapshot ? { refundAccountSnapshot: refundSnapshot as Prisma.InputJsonValue } : {}),
      version: { increment: 1 },
    },
  });

  if (c.rentType === 'TENANT_RECEIVABLE' && c.roomId) {
    await tx.room.updateMany({
      where: { id: c.roomId, OR: [{ activeContractId: c.id }, { activeContractId: null }] },
      data: {
        leaseState: 'VACANT',
        activeContractId: null,
        treatCheckOut: false,
        isDirty: true,
        version: { increment: 1 },
      },
    });

    // Freeze any active lock password authorizations associated with this contract
    const frozenPwds = await tx.lockPasswordAuth.updateMany({
      where: { contractId: c.id, status: 'ACTIVE' },
      data: { status: 'FROZEN', autoFrozen: true },
    });
    if (frozenPwds.count > 0) {
      await appendOutboxEvent(tx, companyId, 'SmartDevice', c.roomId, 'iot.lock_passwords_auto_frozen', {
        contractId: c.id,
        roomId: c.roomId,
        frozenCount: frozenPwds.count,
      });
    }

    const elecRule = await tx.utilityRuleConfig.findFirst({
      where: { utilityType: 'ELECTRICITY_METER', OR: [{ scopeType: 'ROOM', scopeId: c.roomId }, { scopeType: 'COMPANY', scopeId: companyId }] },
      orderBy: { scopeType: 'desc' },
    });
    if (elecRule?.leaseEndClear) {
      await appendOutboxEvent(tx, companyId, 'Room', c.roomId, 'iot.meter_lease_end_cleared', {
        contractId: c.id,
        roomId: c.roomId,
      });
    }
  }

  const topUpIds = exchange?.sources.filter(s => s.contractId === c.id).map(s => s.itemId) ?? [];
  const topUps = topUpIds.length ? await tx.financeBillItem.findMany({ where: { companyId, id: { in: topUpIds } },
    select: { id: true, billId: true, amount: true, arrearsCarryMoney: true, realAmount: true } }) : [];
  await appendAuditLog(tx, {
    companyId,
    entityType: 'ContractTreaty',
    entityId: c.id,
    actionCode: 'CONTRACT_CHECKOUT_EXECUTED',
    actorMemberId,
    requestId,
    afterState: exchange ? {
      ...preview,
      exchangeConfirmation: { billId: settlementBillId, direction: settlement.tradeDirection ?? 'NONE',
        amount: toMoneyStr(netDec.abs()), consumedSources: exchange.sources,
        topUps: topUps.map(item => {
          const cancelled = cancelledBills.find(bill => bill.id === item.billId);
          return {
            itemId: item.id, carried: toMoneyStr(item.arrearsCarryMoney),
            remaining: cancelled ? '0.00' : toMoneyStr(item.amount.minus(item.realAmount).minus(item.arrearsCarryMoney)),
            cancellation: cancelled ? { billId: cancelled.id, billCode: cancelled.billCode, itemId: item.id,
              from: 'PENDING', to: 'CANCELLED', version: cancelled.version } : null,
          };
        }),
        transfers: transfers.map(t => ({ billId: t.bill.id, carry: t.amount, remaining: toMoneyStr(t.bill.debtAmount.minus(t.amount)) })) },
    } : preview,
  });

  await appendOutboxEvent(tx, companyId, 'ContractTreaty', c.id, 'contract.checked_out', {
    roomId: c.roomId,
    actualCheckoutDate: params.actualCheckoutDate,
    netRefundOrCollect: preview.netRefundOrCollect,
  });

  return preview;
}

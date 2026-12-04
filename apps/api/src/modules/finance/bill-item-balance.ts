import type { FinanceBill, FinanceBillItem, Prisma, TradeDirection } from '@mengine/database';
import { NEW_CONTRACT_LIFECYCLE_VERSION, toDecimal, toMoneyStr, type DecimalInput } from '@mengine/domain-rules';

type BillItemAmounts = {
  amount: DecimalInput;
  couponMoney?: DecimalInput | null;
  earnestMoney?: DecimalInput | null;
  discountMoney?: DecimalInput | null;
  rentFreeMoney?: DecimalInput | null;
  arrearsCarryMoney?: DecimalInput | null;
};

function billItemNetAmount(item: BillItemAmounts) {
  return toDecimal(item.amount)
    .minus(toDecimal(item.couponMoney ?? 0))
    .minus(toDecimal(item.earnestMoney ?? 0))
    .minus(toDecimal(item.discountMoney ?? 0))
    .minus(toDecimal(item.rentFreeMoney ?? 0));
}

export function billArrearsCarryAmount(items: BillItemAmounts[]) {
  return items.reduce((total, item) => total.plus(toDecimal(item.arrearsCarryMoney ?? 0)), toDecimal(0));
}

// 合同账单通常已在明细原额中扣除优惠，手工账单可能另行记录优惠。
// 原额合计更接近账单应收时，分摊和待收直接使用原额，避免重复扣减。
export function billItemAmountsAlreadyNet(bill: { receivableAmount: DecimalInput; items: BillItemAmounts[] }) {
  // 结转只从单头应收扣除，判断明细是否含优惠时先还原为同一口径。
  const receivable = toDecimal(bill.receivableAmount).plus(billArrearsCarryAmount(bill.items));
  const amountSum = bill.items.reduce((sum, item) => sum.plus(toDecimal(item.amount)), toDecimal(0));
  const netSum = bill.items.reduce((sum, item) => sum.plus(billItemNetAmount(item)), toDecimal(0));
  return amountSum.minus(receivable).abs().lte(netSum.minus(receivable).abs());
}

export function billItemSettlementAmount(item: BillItemAmounts, amountsAlreadyNet: boolean) {
  const net = amountsAlreadyNet ? toDecimal(item.amount) : billItemNetAmount(item);
  return net.minus(toDecimal(item.arrearsCarryMoney ?? 0));
}

type BillSource = { sourceType: string; contract: { rentType: string; lifecycleVersion: number } | null };

export function isTenantV2CheckoutBill(bill: BillSource) {
  return bill.sourceType === 'CHECKOUT_SETTLEMENT' && bill.contract?.rentType === 'TENANT_RECEIVABLE' &&
    bill.contract.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION;
}

type PriceAdjustableBill = BillSource & {
  receivableAmount: DecimalInput;
  realAmount: DecimalInput;
  debtAmount: DecimalInput;
  tradeDirection: TradeDirection;
  items: (BillItemAmounts & { id: string; realAmount: DecimalInput; tradeDirection: TradeDirection })[];
};
type DecreaseEvidence = {
  amountsAlreadyNet?: boolean;
  headOnlyStage?: boolean;
  earnestUsed?: DecimalInput;
};
type StoredBill = FinanceBill & BillSource & { items: FinanceBillItem[] };

function jsonRecord(value: Prisma.JsonValue) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function recordedMoney(value: Prisma.JsonValue | undefined) {
  return typeof value === 'string' && /^\d+(?:\.\d{1,2})?$/.test(value) ? toDecimal(value) : null;
}

// 从建账凭据重放单行租金的改价、批券；不能用当前账头选择抵扣口径。
async function manualItemBasis(tx: Prisma.TransactionClient, bill: StoredBill): Promise<boolean | undefined> {
  const { companyId, id } = bill;
  const created = await tx.domainOutboxEvent.findMany({
    where: { companyId, aggregateType: 'FinanceBill', aggregateId: id, eventType: 'bill.created' },
    select: { payload: true, createdAt: true }, take: 2,
  });
  if (created.length !== 1) return undefined;
  const payload = jsonRecord(created[0].payload);
  const initial = recordedMoney(payload.receivableAmount);
  if (!initial || payload.billCode !== bill.billCode) return undefined;
  const grants = await tx.approvalInstance.findMany({
    where: { companyId, bizEntityType: 'FinanceBill', bizEntityId: id, bizScene: 'COUPON_GRANT', auditStatus: 'APPROVED' },
    select: { payloadSnapshot: true, decidedAt: true },
  });
  if (!grants.length) return false; // 手工建账行额未扣除初始抵扣。
  const [rent] = bill.items;
  if (bill.items.length !== 1 || !['rent', 'overdue_rent'].includes(rent.level2Code) ||
      bill.tradeDirection !== 'RECEIVABLE' || !bill.roomId || !bill.contractId ||
      ![bill.realAmount, rent.realAmount, rent.earnestMoney, rent.discountMoney, rent.rentFreeMoney].every(v => v.isZero())) return undefined;
  if (await tx.financeFlowAllocation.count({ where: { companyId, billId: id } })) return undefined;

  const changes = await tx.financialAuditLog.findMany({
    where: { companyId, entityType: 'FinanceBill', entityId: id, actionCode: 'BILL_AMOUNT_MODIFIED' },
    select: { beforeState: true, afterState: true, deltaAmount: true, createdAt: true },
  });
  const events = [
    ...grants.map(grant => ({ at: grant.decidedAt?.getTime() ?? 0, grant })),
    ...changes.map(change => ({ at: change.createdAt.getTime(), change })),
  ].sort((a, b) => a.at - b.at);
  let previous = created[0].createdAt.getTime();
  let balance = initial;
  let coupons = toDecimal(0);
  for (const event of events) {
    if (event.at <= previous) return undefined; // 时间不能确立顺序，不猜。
    previous = event.at;
    if ('grant' in event) {
      const snap = jsonRecord(event.grant.payloadSnapshot);
      const face = recordedMoney(snap.amount);
      if (snap.billId !== id || snap.roomId !== bill.roomId || snap.contractId !== bill.contractId ||
          !['CASH', 'FIRST_MONTH'].includes(String(snap.couponType)) || !face?.gt(0) || !balance.gt(0)) return undefined;
      const applied = face.lt(balance) ? face : balance;
      balance = balance.minus(applied);
      coupons = coupons.plus(applied);
    } else {
      const { beforeState, afterState, deltaAmount } = event.change;
      const before = recordedMoney(jsonRecord(beforeState).receivableAmount);
      const after = recordedMoney(jsonRecord(afterState).receivableAmount);
      if (!before?.eq(balance) || !after || !deltaAmount || !after.minus(before).eq(deltaAmount)) return undefined;
      balance = after;
    }
  }
  return coupons.eq(rent.couponMoney) && balance.eq(rent.amount) ? true : undefined;
}

export async function billDecreaseEvidenceInTx(tx: Prisma.TransactionClient, bill: StoredBill): Promise<DecreaseEvidence> {
  const empty = bill.items.length === 0;
  if (!empty && !bill.items.some(item => !billItemNetAmount(item).eq(item.amount))) return {};
  if (bill.contractId && bill.sourceType === 'CONTRACT_CYCLE') {
    const headOnly = empty && bill.tradeDirection === 'PAYABLE' && bill.counterpartyType === 'LANDLORD' &&
      bill.contract?.rentType === 'LANDLORD_PAYABLE';
    const match = (headOnly ? /^第([1-9]\d*)期$/ : /^([1-9]\d*)\/[1-9]\d*期$/).exec(bill.billTerm ?? '');
    if (!match || (empty && !headOnly)) return {};
    const stage = await tx.contractRentStage.findFirst({
      where: { companyId: bill.companyId, contractId: bill.contractId, generatedBillId: bill.id },
      select: { payCount: true },
    });
    if (String(stage?.payCount) === match[1]) return { headOnlyStage: headOnly, amountsAlreadyNet: true };
  }
  if (!empty && bill.sourceType === 'MANUAL_ENTRY') return { amountsAlreadyNet: await manualItemBasis(tx, bill) };
  return {};
}
type BillItemPriceUpdate = { id: string; amount: string; remark?: string };
type BillPriceAdjustment = (BillItemPriceUpdate & { additionalAdjustments?: BillItemPriceUpdate[] }) | { error: string } | null;

function carriedBillPriceAdjustment(bill: PriceAdjustableBill, delta: ReturnType<typeof toDecimal>, remark?: string): BillPriceAdjustment {
  const amountsAlreadyNet = billItemAmountsAlreadyNet(bill);
  const balances = bill.items.map((item) => ({
    item,
    outstanding: billItemSettlementAmount(item, amountsAlreadyNet).minus(toDecimal(item.realAmount)),
  }));
  const outstanding = balances.reduce((total, row) => total.plus(row.outstanding), toDecimal(0));
  const itemReal = bill.items.reduce((total, item) => total.plus(toDecimal(item.realAmount)), toDecimal(0));
  const billReal = toDecimal(bill.realAmount);
  if (balances.some((row) => row.item.tradeDirection !== bill.tradeDirection || row.outstanding.lt(0)) ||
      !itemReal.eq(billReal) ||
      !outstanding.eq(toDecimal(bill.receivableAmount).minus(billReal))) {
    return { error: '已结转原单的明细待收与账单不一致，无法改价' };
  }
  if (outstanding.plus(delta).lt(0)) {
    return { error: '已结转原单的降价金额不能超过待收金额' };
  }

  // 按开单顺序分配降价，不动已结转额、优惠和已核销额；加价仍由首行承接。
  let remaining = delta;
  const updates: BillItemPriceUpdate[] = [];
  for (const { item, outstanding: itemOutstanding } of balances) {
    const maxReduction = itemOutstanding.negated();
    const change = remaining.lt(maxReduction) ? maxReduction : remaining;
    if (change.isZero() && remaining.lt(0)) continue;
    updates.push({ id: item.id, amount: toMoneyStr(toDecimal(item.amount).plus(change)) });
    remaining = remaining.minus(change);
    if (remaining.isZero()) break;
  }
  const [first, ...additionalAdjustments] = updates;
  return {
    ...first,
    ...(remark ? { remark } : {}),
    ...(additionalAdjustments.length > 0 ? { additionalAdjustments } : {}),
  };
}

function itemsBalance(
  bill: PriceAdjustableBill, items: PriceAdjustableBill['items'], alreadyNet: boolean, head: DecimalInput, debt: DecimalInput,
) {
  let settlement = toDecimal(0);
  let real = toDecimal(0);
  for (const item of items) {
    const amount = billItemSettlementAmount(item, alreadyNet);
    const paid = toDecimal(item.realAmount);
    if (item.tradeDirection !== bill.tradeDirection || paid.lt(0) || amount.lt(paid)) return false;
    settlement = settlement.plus(amount);
    real = real.plus(paid);
  }
  return settlement.eq(toDecimal(head)) && real.eq(toDecimal(bill.realAmount)) && settlement.minus(real).eq(toDecimal(debt));
}

function ordinaryDecrease(bill: PriceAdjustableBill, next: ReturnType<typeof toDecimal>, evidence: DecreaseEvidence, remark?: string): BillPriceAdjustment {
  const original = toDecimal(bill.receivableAmount);
  const real = toDecimal(bill.realAmount);
  const mismatch = { error: '账单明细与原账不一致，无法降价' };
  const [first, ...rest] = bill.items;
  if (!first && !evidence.headOnlyStage) return { error: '无法核实无明细分期账单，不能降价' };
  if (real.lt(0) || original.lt(real) || !original.minus(real).eq(toDecimal(bill.debtAmount))) return mismatch;
  if (evidence.amountsAlreadyNet === undefined && bill.items.some(item => !billItemNetAmount(item).eq(toDecimal(item.amount)))) {
    return { error: '无法核实明细抵扣口径，不能降价' };
  }
  const net = evidence.amountsAlreadyNet ?? true;
  if (first && !itemsBalance(bill, bill.items, net, original, bill.debtAmount)) return mismatch;
  if (next.lt(0) || next.lt(real)) return { error: '调整后金额不能为负数或低于已核销金额' };
  if (bill.sourceType === 'DEPOSIT_EARNEST' && bill.tradeDirection === 'RECEIVABLE') {
    if (evidence.earnestUsed === undefined) return { error: '无法核实定金已抵租金额，不能降价' };
    if (next.lt(toDecimal(evidence.earnestUsed))) return { error: '调整后定金不能低于已抵租金额' };
  }
  if (!first) return null;
  const reduction = original.minus(next);
  if (reduction.gt(billItemSettlementAmount(first, net).minus(toDecimal(first.realAmount)))) {
    return { error: '降幅超过首行可扣待收，请先按费用项分别核对、调整' };
  }
  const amount = toMoneyStr(toDecimal(first.amount).minus(reduction));
  if (!itemsBalance(bill, [{ ...first, amount }, ...rest], net, next, next.minus(real))) return mismatch;
  return { id: first.id, amount, ...(remark ? { remark } : {}) };
}

/** items 按开单顺序传入；退房单首行可能是反向押金，只有同向行才能承接单头差额。 */
export function billPriceAdjustment(bill: PriceAdjustableBill, nextAmount: DecimalInput, remark?: string, evidence: DecreaseEvidence = {}): BillPriceAdjustment {
  const checkout = isTenantV2CheckoutBill(bill);
  const current = toDecimal(bill.receivableAmount);
  const next = toDecimal(nextAmount);
  const delta = next.minus(current);
  if (!checkout && billArrearsCarryAmount(bill.items).gt(0)) {
    return carriedBillPriceAdjustment(bill, delta, remark);
  }
  if (bill.sourceType !== 'CHECKOUT_SETTLEMENT' && delta.lt(0)) return ordinaryDecrease(bill, next, evidence, remark);
  const target = checkout ? bill.items.find((item) => item.tradeDirection === bill.tradeDirection) : bill.items[0];
  if (!target) return checkout ? { error: '退房结算单没有同向明细，无法改价' } : null;
  const carry = toDecimal(target.arrearsCarryMoney ?? 0);
  const adjusted = toDecimal(target.amount).minus(carry).plus(delta);
  if (checkout) {
    const net = bill.items.reduce((sum, item) => {
      const amount = toDecimal(item.amount);
      return item.tradeDirection === bill.tradeDirection ? sum.plus(amount) : sum.minus(amount);
    }, toDecimal(0));
    if (!net.eq(current)) return { error: '退房结算明细净额与账单不一致，无法改价' };
    if (adjusted.lt(0)) return { error: '改价后首条同向明细金额不能为负数' };
    if (adjusted.lt(toDecimal(target.realAmount)) || next.lt(toDecimal(bill.realAmount))) {
      return { error: '改价后的账单或同向明细金额不能低于已核销金额' };
    }
  }
  return {
    id: target.id,
    amount: toMoneyStr((adjusted.lt(0) ? toDecimal(0) : adjusted).plus(carry)),
    // 新版退房明细的备注存放费用名，改价说明单独记入审计。
    ...(!checkout && remark ? { remark } : {}),
  };
}

type CouponBillItem = BillItemAmounts & { level2Code: string; tradeDirection: string; realAmount: DecimalInput };

export function getCouponRentBalance<Item extends CouponBillItem>(bill: { receivableAmount: DecimalInput; items: Item[] }) {
  const amountsAlreadyNet = billItemAmountsAlreadyNet(bill);
  const rentItems = bill.items.filter((item) => item.level2Code === 'rent' || item.level2Code === 'overdue_rent');
  const items = rentItems.filter((item) => item.tradeDirection === 'RECEIVABLE').map((item) => {
    const debt = billItemSettlementAmount(item, amountsAlreadyNet).minus(toDecimal(item.realAmount));
    return { item, debt: debt.lt(0) ? toDecimal(0) : debt };
  });
  const debt = items.reduce((sum, entry) => sum.plus(entry.debt), toDecimal(0));
  return { items, debt, amountsAlreadyNet, hasRentItem: rentItems.length > 0 };
}

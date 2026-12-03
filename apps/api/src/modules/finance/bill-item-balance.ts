import type { TradeDirection } from '@mengine/database';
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
  tradeDirection: TradeDirection;
  items: (BillItemAmounts & { id: string; realAmount: DecimalInput; tradeDirection: TradeDirection })[];
};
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

/** items 按开单顺序传入；退房单首行可能是反向押金，只有同向行才能承接单头差额。 */
export function billPriceAdjustment(bill: PriceAdjustableBill, nextAmount: DecimalInput, remark?: string): BillPriceAdjustment {
  const checkout = isTenantV2CheckoutBill(bill);
  const target = checkout ? bill.items.find((item) => item.tradeDirection === bill.tradeDirection) : bill.items[0];
  if (!target) return checkout ? { error: '退房结算单没有同向明细，无法改价' } : null;

  const current = toDecimal(bill.receivableAmount);
  const next = toDecimal(nextAmount);
  const delta = next.minus(current);
  if (!checkout && billArrearsCarryAmount(bill.items).gt(0)) {
    return carriedBillPriceAdjustment(bill, delta, remark);
  }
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

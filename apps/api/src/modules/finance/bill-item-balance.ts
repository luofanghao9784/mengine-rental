import { toDecimal, type DecimalInput } from '@mengine/domain-rules';

type BillItemAmounts = {
  amount: DecimalInput;
  couponMoney?: DecimalInput | null;
  earnestMoney?: DecimalInput | null;
  discountMoney?: DecimalInput | null;
  rentFreeMoney?: DecimalInput | null;
};

function billItemNetAmount(item: BillItemAmounts) {
  return toDecimal(item.amount)
    .minus(toDecimal(item.couponMoney ?? 0))
    .minus(toDecimal(item.earnestMoney ?? 0))
    .minus(toDecimal(item.discountMoney ?? 0))
    .minus(toDecimal(item.rentFreeMoney ?? 0));
}

// 合同账单通常已在明细原额中扣除优惠，手工账单可能另行记录优惠。
// 原额合计更接近账单应收时，分摊和待收直接使用原额，避免重复扣减。
export function billItemAmountsAlreadyNet(bill: { receivableAmount: DecimalInput; items: BillItemAmounts[] }) {
  const receivable = toDecimal(bill.receivableAmount);
  const amountSum = bill.items.reduce((sum, item) => sum.plus(toDecimal(item.amount)), toDecimal(0));
  const netSum = bill.items.reduce((sum, item) => sum.plus(billItemNetAmount(item)), toDecimal(0));
  return amountSum.minus(receivable).abs().lte(netSum.minus(receivable).abs());
}

export function billItemSettlementAmount(item: BillItemAmounts, amountsAlreadyNet: boolean) {
  return amountsAlreadyNet ? toDecimal(item.amount) : billItemNetAmount(item);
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

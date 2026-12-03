import { describe, expect, it } from 'vitest';
import {
  billArrearsCarryAmount, billItemAmountsAlreadyNet, billItemSettlementAmount, billPriceAdjustment,
} from '../src/modules/finance/bill-item-balance';

const refund = { id: 'deposit', tradeDirection: 'PAYABLE', amount: '10.00', realAmount: '0.00' } as const;
const debt = { id: 'debt', tradeDirection: 'RECEIVABLE', amount: '90.00', realAmount: '0.00' } as const;
const bill = {
  sourceType: 'CHECKOUT_SETTLEMENT',
  contract: { rentType: 'TENANT_RECEIVABLE', lifecycleVersion: 2 },
  tradeDirection: 'RECEIVABLE' as const,
  receivableAmount: '80.00',
  realAmount: '0.00',
  items: [refund, debt],
};

describe('退房单改价', () => {
  it.each([['85.00', '95.00'], ['75.00', '85.00']])('应收改为 %s，仅将欠款行改为 %s', (next, amount) => {
    expect(billPriceAdjustment(bill, next)).toEqual({ id: debt.id, amount });
  });

  it('应付单仍修改第一条同向退款行', () => {
    expect(billPriceAdjustment({
      ...bill, tradeDirection: 'PAYABLE', receivableAmount: '10.00', items: [{ ...refund, amount: '100.00' }, debt],
    }, '15.00')).toEqual({ id: refund.id, amount: '105.00' });
  });

  it('没有同向明细、首条同向明细不足或原净额失衡时拒绝改价', () => {
    expect(billPriceAdjustment({ ...bill, items: [refund] }, '85.00')).toEqual({ error: '退房结算单没有同向明细，无法改价' });
    expect(billPriceAdjustment({
      ...bill, items: [refund, { ...debt, amount: '2.00' }, { ...debt, id: 'other', amount: '88.00' }],
    }, '75.00')).toEqual({ error: '改价后首条同向明细金额不能为负数' });
    expect(billPriceAdjustment({ ...bill, receivableAmount: '81.00' }, '85.00'))
      .toEqual({ error: '退房结算明细净额与账单不一致，无法改价' });
  });

  it('部分核销后不得调低到单头或同向明细的已核销金额以下', () => {
    const partial = { ...bill, realAmount: '30.00', items: [refund, { ...debt, realAmount: '30.00' }] };
    expect(billPriceAdjustment(partial, '25.00')).toEqual({ error: '改价后的账单或同向明细金额不能低于已核销金额' });
    expect(billPriceAdjustment({
      ...partial, items: [refund, { ...debt, amount: '30.00', realAmount: '30.00' }, { ...debt, id: 'other', amount: '60.00' }],
    }, '75.00')).toEqual({ error: '改价后的账单或同向明细金额不能低于已核销金额' });
  });

  it('非退房账单及旧版合同仍按原首行改价、负数归零', () => {
    for (const other of [{ ...bill, sourceType: 'MANUAL_ENTRY' }, { ...bill, contract: { ...bill.contract, lifecycleVersion: 1 } }]) {
      expect(billPriceAdjustment(other, '85.00')).toEqual({ id: refund.id, amount: '15.00' });
      expect(billPriceAdjustment(other, '60.00')).toEqual({ id: refund.id, amount: '0.00' });
    }
  });

  it('新版租客退房的应收和应付明细改价都不写入修改备注', () => {
    const remark = '协商补差';
    expect(billPriceAdjustment(bill, '85.00', remark)).toStrictEqual({ id: debt.id, amount: '95.00' });
    expect(billPriceAdjustment({
      ...bill, tradeDirection: 'PAYABLE', receivableAmount: '10.00', items: [{ ...refund, amount: '100.00' }, debt],
    }, '15.00', remark)).toStrictEqual({ id: refund.id, amount: '105.00' });
  });

  it('非退房、旧版退房和房东退房改价仍写入非空修改备注', () => {
    const remark = '协商补差';
    for (const other of [
      { ...bill, sourceType: 'MANUAL_ENTRY' },
      { ...bill, contract: { ...bill.contract, lifecycleVersion: 1 } },
      { ...bill, contract: { ...bill.contract, rentType: 'LANDLORD_PAYABLE' } },
    ]) {
      expect(billPriceAdjustment(other, '85.00', remark)).toStrictEqual({ id: refund.id, amount: '15.00', remark });
      expect(billPriceAdjustment(other, '85.00', '')).toStrictEqual({ id: refund.id, amount: '15.00' });
    }
  });
});

describe('原租金单结转后的明细金额', () => {
  it.each([
    { amount: '90.00', alreadyNet: true },
    { amount: '100.00', alreadyNet: false },
  ])('明细原额 $amount 扣券 10 元、结转 60 元后只剩 30 元可分摊', ({ amount, alreadyNet }) => {
    const item = { amount, couponMoney: '10.00', realAmount: '30.00', arrearsCarryMoney: '60.00' };
    const items = [item, { amount: '1.25' }];
    expect(billArrearsCarryAmount(items).toFixed(2)).toBe('60.00');
    expect(billItemAmountsAlreadyNet({ receivableAmount: '31.25', items })).toBe(alreadyNet);
    const settlementAmount = billItemSettlementAmount(item, alreadyNet);
    expect(settlementAmount.minus(item.realAmount).toFixed(2)).toBe('0.00');
    expect(settlementAmount.toFixed(2)).toBe('30.00');
  });

  it('有未结转余额的原单改价时，明细原额仍保留已结转部分', () => {
    const original = {
      ...bill, sourceType: 'CONTRACT_CYCLE', receivableAmount: '25.00',
      items: [{ ...debt, amount: '100.00', arrearsCarryMoney: '75.00' }],
    };
    expect(billPriceAdjustment(original, '15.00')).toEqual({ id: debt.id, amount: '90.00' });
  });

  const carriedRent = { ...debt, id: 'rent', amount: '100.00', arrearsCarryMoney: '70.00' };
  const cardDeposit = { ...debt, id: 'card-deposit', amount: '20.00' };
  const reopenedBill = {
    ...bill, sourceType: 'CONTRACT_CYCLE', receivableAmount: '50.00', items: [carriedRent, cardDeposit],
  };

  it('测试-勿用：降价 40 元先扣完首行待收，再扣下一行，结转 70 元不动', () => {
    expect(billPriceAdjustment(reopenedBill, '10.00')).toEqual({
      id: carriedRent.id, amount: '70.00', additionalAdjustments: [{ id: cardDeposit.id, amount: '10.00' }],
    });
    expect(billPriceAdjustment({ ...reopenedBill, items: [cardDeposit, carriedRent] }, '10.00')).toEqual({
      id: cardDeposit.id, amount: '0.00', additionalAdjustments: [{ id: carriedRent.id, amount: '80.00' }],
    });
  });

  it('测试-勿用：降价越过已无余额首行，优惠、结转和已核销金额均不可扣减', () => {
    const partial = {
      ...reopenedBill, realAmount: '30.00',
      items: [{ ...carriedRent, amount: '110.00', couponMoney: '10.00', realAmount: '30.00' }, cardDeposit],
    };
    expect(billPriceAdjustment(partial, '30.00')).toEqual({ id: cardDeposit.id, amount: '0.00' });
    expect(billPriceAdjustment(partial, '29.99')).toEqual({ error: '已结转原单的降价金额不能超过待收金额' });
    expect(billPriceAdjustment({ ...partial, receivableAmount: '49.00' }, '30.00'))
      .toEqual({ error: '已结转原单的明细待收与账单不一致，无法改价' });
  });
});

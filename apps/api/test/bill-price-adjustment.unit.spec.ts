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
  debtAmount: '80.00',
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

  it('混向账单涨价仍按原首行；仅旧版退房降价保留负数归零', () => {
    for (const other of [{ ...bill, sourceType: 'MANUAL_ENTRY' }, { ...bill, contract: { ...bill.contract, lifecycleVersion: 1 } }]) {
      expect(billPriceAdjustment(other, '85.00')).toEqual({ id: refund.id, amount: '15.00' });
    }
    expect(billPriceAdjustment({ ...bill, contract: { ...bill.contract, lifecycleVersion: 1 } }, '60.00'))
      .toEqual({ id: refund.id, amount: '0.00' });
    expect(billPriceAdjustment({ ...bill, sourceType: 'MANUAL_ENTRY' }, '60.00'))
      .toEqual({ error: '账单明细与原账不一致，无法降价' });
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

describe('测试-勿用：普通账单降价', () => {
  const excess = { error: '降幅超过首行可扣待收，请先按费用项分别核对、调整' };
  const inconsistent = { error: '账单明细与原账不一致，无法降价' };
  const unknown = { error: '无法核实明细抵扣口径，不能降价' };
  const floor = { error: '调整后金额不能为负数或低于已核销金额' };
  const second = { ...debt, id: '测试-勿用-A', amount: '80.00', remark: '测试-勿用-物管费', createdAt: new Date(0) };
  const first = { ...second, id: '测试-勿用-Z', amount: '100.00' };
  const mixed = { ...bill, sourceType: 'MANUAL_ENTRY', receivableAmount: '180', debtAmount: '180', items: [first, second] };
  it('已净合同旧账 30→29：券不能再扣一次', () => {
    const old = { ...mixed, sourceType: 'CONTRACT_CYCLE', receivableAmount: '30', debtAmount: '30',
      items: [{ ...first, amount: '20', couponMoney: '10' }, { ...second, amount: '20' }] };
    expect(billPriceAdjustment(old, '29', undefined, { amountsAlreadyNet: true })).toEqual(inconsistent);
  });
  it.each([['300', '0', '0'], ['1000', '200', '300']])('定金原额 %s 实收 %s 改至 %s', (amount, realAmount, next) => {
    const deposit = { ...mixed, sourceType: 'DEPOSIT_EARNEST', receivableAmount: amount, realAmount,
      debtAmount: String(Number(amount) - Number(realAmount)), items: [{ ...first, amount, realAmount }] };
    expect(billPriceAdjustment(deposit, next, undefined, { earnestUsed: '300' })).toEqual(next === '0'
      ? { error: '调整后定金不能低于已抵租金额' } : { id: first.id, amount: '300.00' });
  });
  it.each(['RECEIVABLE', 'PAYABLE'] as const)('%s：三档降幅、涨价和尾分', (tradeDirection) => {
    const items = [3000, 80, 20].map((amount, i) => ({ ...debt, id: `测试-勿用-${i}`, amount, tradeDirection }));
    const input = { ...mixed, tradeDirection, receivableAmount: '3100', debtAmount: '3100', items };
    expect(billPriceAdjustment(input, 10)).toEqual(excess);
    for (const [next, amount] of [[100, '0.00'], [110, '10.00'], [3110, '3010.00']] as const) {
      expect(billPriceAdjustment(input, next)).toStrictEqual({ id: items[0].id, amount });
    }
    expect(billPriceAdjustment({ ...input, receivableAmount: '.33', debtAmount: '.33',
      items: items.map((item, i) => ({ ...item, amount: ['0.10', '0.20', '0.03'][i] })) }, '.21')).toEqual(excess);
  });
  it('同刻保留传入顺序；首行收满后也不能把说明写到次行', () => {
    const remark = '测试-勿用-核对';
    expect(billPriceAdjustment(mixed, 170, remark)).toStrictEqual({ id: first.id, amount: '90.00', remark });
    expect(billPriceAdjustment({ ...mixed, realAmount: '100', debtAmount: '80',
      items: [{ ...first, realAmount: '100' }, second] }, 170, remark)).toEqual(excess);
    expect(second).toMatchObject({ amount: '80.00', remark: '测试-勿用-物管费' });
  });
  it.each([true, false])('首行券后已收满，已净口径=%s', (amountsAlreadyNet) => {
    const input = { ...mixed, receivableAmount: '110', realAmount: '90', debtAmount: '20', items: [
      { ...first, amount: amountsAlreadyNet ? '90' : '100', realAmount: '90', couponMoney: '10' },
      { ...second, amount: '20' },
    ] };
    expect(billPriceAdjustment(input, 95, undefined, { amountsAlreadyNet })).toEqual(excess);
  });
  it('不按头部差距选择抵扣口径；无抵扣可直接对账', () => {
    const items = [first, second].map((item) => ({ ...item, amount: '20' }));
    for (const head of [30, 40]) {
      expect(billPriceAdjustment({ ...mixed, receivableAmount: head, debtAmount: head,
        items: [{ ...items[0], couponMoney: '10' }, items[1]] }, head - 1)).toEqual(unknown);
    }
    expect(billPriceAdjustment({ ...mixed, receivableAmount: '40', debtAmount: '40', items }, 39))
      .toStrictEqual({ id: first.id, amount: '19.00' });
  });
  it('行额、方向、已收或实存待收不一致不能改；目标不能侵占实收', () => {
    const single = { ...mixed, receivableAmount: '100', realAmount: '20', debtAmount: '80', items: [{ ...first, realAmount: '20' }] };
    for (const broken of [
      { ...single, debtAmount: '30' }, { ...single, realAmount: '10', debtAmount: '90' },
      { ...single, items: [{ ...first, tradeDirection: 'PAYABLE' as const }] },
      { ...single, realAmount: '-1', debtAmount: '101', items: [{ ...first, realAmount: '-1' }] },
    ]) expect(billPriceAdjustment(broken, 90)).toEqual(inconsistent);
    expect(billPriceAdjustment({ ...mixed, receivableAmount: '10', debtAmount: '10', items: [first] }, 9)).toEqual(inconsistent);
    for (const next of ['19.99', '-0.01']) expect(billPriceAdjustment(single, next)).toEqual(floor);
  });
  it('定金已抵租额与实收各守底线，不能相加', () => {
    const deposit = { ...mixed, sourceType: 'DEPOSIT_EARNEST', receivableAmount: '1000', debtAmount: '800',
      realAmount: '200', items: [{ ...first, amount: '1000', realAmount: '200' }] };
    expect(billPriceAdjustment(deposit, 299, undefined, { earnestUsed: '300' })).toEqual({ error: '调整后定金不能低于已抵租金额' });
    expect(billPriceAdjustment(deposit, 300, undefined, { earnestUsed: '300' })).toEqual({ id: first.id, amount: '300.00' });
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

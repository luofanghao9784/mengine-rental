import { describe, expect, it } from 'vitest';
import {
  calculateTenantCheckoutSettlement,
  computeOccupiedDays,
  computeRemainingFromCollected,
  daysInclusiveUtc,
} from '../src/tenant-checkout-settlement';

const Q3 = {
  periodStart: '2026-11-27',
  periodEnd: '2027-02-26',
  checkoutDate: '2026-11-27',
  rentCollected: '1500.00',
  mgmtCollected: '160.00',
};

describe('租客退房结算纯函数（batch3-tenant-checkout）', () => {
  it('季付账期天数为 92', () => {
    expect(daysInclusiveUtc(Q3.periodStart, Q3.periodEnd)).toBe(92);
    expect(computeOccupiedDays(Q3.periodStart, Q3.checkoutDate)).toBe(1);
  });

  it.each([
    {
      name: '1-正常退房',
      penalty: '0.00',
      debt: '0.00',
      prepaidQty: '80.00',
      prepaidPrice: '0.60',
      deposit: '600.00',
      display: '-2289.96',
      net: '2289.96',
    },
    {
      name: '2-违约金600',
      penalty: '600.00',
      debt: '0.00',
      prepaidQty: '80.00',
      prepaidPrice: '0.60',
      deposit: '600.00',
      display: '-1689.96',
      net: '1689.96',
    },
    {
      name: '3-欠款200',
      penalty: '600.00',
      debt: '200.00',
      prepaidQty: '80.00',
      prepaidPrice: '0.60',
      deposit: '600.00',
      display: '-1489.96',
      net: '1489.96',
    },
  ])('$name', ({ penalty, debt, prepaidQty, prepaidPrice, deposit, display, net }) => {
    const result = calculateTenantCheckoutSettlement({
      depositHeld: deposit,
      proratedRent: {
        collectedAmount: Q3.rentCollected,
        periodStart: Q3.periodStart,
        periodEnd: Q3.periodEnd,
        checkoutDate: Q3.checkoutDate,
      },
      propertyMgmt: {
        collectedAmount: Q3.mgmtCollected,
        periodStart: Q3.periodStart,
        periodEnd: Q3.periodEnd,
        checkoutDate: Q3.checkoutDate,
      },
      prepaidElectricity: { quantity: prepaidQty, unitPrice: prepaidPrice, checkoutDate: Q3.checkoutDate },
      unpaidDebt: debt,
      penaltyAmount: penalty,
    });

    expect(computeRemainingFromCollected(Q3.rentCollected, 92, 1)).toBe('1483.70');
    expect(computeRemainingFromCollected(Q3.mgmtCollected, 92, 1)).toBe('158.26');
    expect(result.settlementDisplayTotal).toBe(display);
    expect(result.netRefundOrCollect).toBe(net);
    expect(result.refundLines.find((l) => l.key === 'remaining_rent')?.amount).toBe('1483.70');
    expect(result.refundLines.find((l) => l.key === 'remaining_property_mgmt')?.amount).toBe('158.26');
    expect(result.refundLines.find((l) => l.key === 'prepaid_electricity')?.amount).toBe('48.00');
  });

  it('4-账期末日退房剩余租/物管为0', () => {
    const checkout = '2027-02-26';
    const result = calculateTenantCheckoutSettlement({
      depositHeld: '600.00',
      proratedRent: {
        collectedAmount: '1500.00',
        periodStart: Q3.periodStart,
        periodEnd: Q3.periodEnd,
        checkoutDate: checkout,
      },
      propertyMgmt: {
        collectedAmount: '160.00',
        periodStart: Q3.periodStart,
        periodEnd: Q3.periodEnd,
        checkoutDate: checkout,
      },
      prepaidElectricity: { quantity: '80.00', unitPrice: '0.60', checkoutDate: checkout },
      unpaidDebt: '0.00',
    });
    expect(result.settlementDisplayTotal).toBe('-648.00');
    expect(result.refundLines.find((l) => l.key === 'remaining_rent')).toBeUndefined();
    expect(result.refundLines.find((l) => l.key === 'remaining_property_mgmt')).toBeUndefined();
  });

  it('5-租客需补交生成正数展示', () => {
    const result = calculateTenantCheckoutSettlement({
      depositHeld: '600.00',
      proratedRent: {
        collectedAmount: '1500.00',
        periodStart: Q3.periodStart,
        periodEnd: Q3.periodEnd,
        checkoutDate: '2027-02-26',
      },
      unpaidDebt: '0.00',
      penaltyAmount: '1000.00',
    });
    expect(result.netRefundOrCollect).toBe('-400.00');
    expect(result.settlementDisplayTotal).toBe('400.00');
  });

  it('6-净额为0', () => {
    const result = calculateTenantCheckoutSettlement({
      depositHeld: '100.00',
      unpaidDebt: '0.00',
      penaltyAmount: '100.00',
    });
    expect(result.netRefundOrCollect).toBe('0.00');
    expect(result.settlementDisplayTotal).toBe('0.00');
  });

  it('舍入边界 0.005 进位', () => {
    expect(computeRemainingFromCollected('10.00', 3, 1)).toBe('6.67');
  });

  it('拒绝 D=0 与 d>D', () => {
    expect(() => computeRemainingFromCollected('10.00', 0, 0)).toThrow();
    expect(() => computeRemainingFromCollected('10.00', 5, 6)).toThrow();
  });

  it('RC-12a 月付提前退房', () => {
    const result = calculateTenantCheckoutSettlement({
      depositHeld: '3000.00',
      proratedRent: {
        collectedAmount: '3000.00',
        periodStart: '2026-03-01',
        periodEnd: '2026-03-31',
        checkoutDate: '2026-03-10',
      },
      unpaidDebt: '0.00',
    });
    expect(computeRemainingFromCollected('3000.00', 31, 10)).toBe('2032.26');
    expect(result.netRefundOrCollect).toBe('5032.26');
  });

  it('RC-12c 自然到期 12-31 退房', () => {
    const result = calculateTenantCheckoutSettlement({
      depositHeld: '3000.00',
      proratedRent: {
        collectedAmount: '3000.00',
        periodStart: '2026-12-01',
        periodEnd: '2026-12-31',
        checkoutDate: '2026-12-31',
      },
      unpaidDebt: '0.00',
    });
    expect(result.netRefundOrCollect).toBe('3000.00');
    expect(result.settlementDisplayTotal).toBe('-3000.00');
  });

  it('RC-12d 中途 01-16 退房', () => {
    const result = calculateTenantCheckoutSettlement({
      depositHeld: '3000.00',
      proratedRent: {
        collectedAmount: '3000.00',
        periodStart: '2026-01-01',
        periodEnd: '2026-01-31',
        checkoutDate: '2026-01-16',
      },
      unpaidDebt: '0.00',
    });
    expect(computeRemainingFromCollected('3000.00', 31, 16)).toBe('1451.61');
    expect(result.netRefundOrCollect).toBe('4451.61');
    expect(result.settlementDisplayTotal).toBe('-4451.61');
  });

  it('RC-12b 不变量：押金与欠款各一条、不重算租期扣项', () => {
    const result = calculateTenantCheckoutSettlement({
      depositHeld: '3000.00',
      unpaidDebt: '6000.00',
      penaltyAmount: '0.00',
    });
    expect(result.refundLines).toEqual([
      expect.objectContaining({ feeName: '押金', amount: '3000.00', level2Code: 'deposit' }),
    ]);
    expect(result.deductLines).toEqual([
      expect.objectContaining({
        feeName: '欠款',
        amount: '6000.00',
        comment: '退房前未结清账单',
        level2Code: null,
      }),
    ]);
    expect(result.deductLines.filter((l) => l.level2Code === 'rent')).toHaveLength(0);
    expect(result.refundLines.filter((l) => l.feeName === '押金')).toHaveLength(1);
    expect(result.deductLines.filter((l) => l.feeName === '欠款')).toHaveLength(1);
  });

  it('RC-12b2 违约金1500独立扣项', () => {
    const result = calculateTenantCheckoutSettlement({
      depositHeld: '3000.00',
      penaltyAmount: '1500.00',
      unpaidDebt: '0.00',
    });
    expect(result.deductLines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ feeName: '违约金', amount: '1500.00', level2Code: 'late_fee' }),
      ]),
    );
  });
});
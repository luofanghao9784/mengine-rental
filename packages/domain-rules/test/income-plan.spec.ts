import { describe, expect, it } from 'vitest';
import {
  addPlanIntervalMonths,
  assertPeriodsSumEqualsTotal,
  assertValidPlanSplitInput,
  evenPerPeriodAmountPreview,
  splitEvenPlanAmounts,
  splitEvenPlanPeriods,
} from '../src/income-plan';
import { isPriceProtectedPlanKind } from '../src/income-plan-kinds';

describe('收支计划期次拆分', () => {
  it('全房通核对：12000 分 12 期每月间隔', () => {
    const periods = splitEvenPlanPeriods({
      totalAmount: '12000.00',
      periodCount: 12,
      intervalMonths: 1,
      firstDueDate: '2026-01-15',
    });
    expect(periods.map((p) => p.amount)).toEqual(Array(12).fill('1000.00'));
    expect(periods.map((p) => p.dueDate)).toEqual([
      '2026-01-15',
      '2026-02-15',
      '2026-03-15',
      '2026-04-15',
      '2026-05-15',
      '2026-06-15',
      '2026-07-15',
      '2026-08-15',
      '2026-09-15',
      '2026-10-15',
      '2026-11-15',
      '2026-12-15',
    ]);
    assertPeriodsSumEqualsTotal(periods, '12000.00');
  });

  it('全房通核对：10000 分 4 期间隔 3 个月', () => {
    const periods = splitEvenPlanPeriods({
      totalAmount: '10000.00',
      periodCount: 4,
      intervalMonths: 3,
      firstDueDate: '2026-03-01',
    });
    expect(periods.map((p) => p.amount)).toEqual(['2500.00', '2500.00', '2500.00', '2500.00']);
    expect(periods.map((p) => p.dueDate)).toEqual(['2026-03-01', '2026-06-01', '2026-09-01', '2026-12-01']);
  });

  it('全房通核对：6000 分 3 期间隔 1 年', () => {
    const periods = splitEvenPlanPeriods({
      totalAmount: '6000.00',
      periodCount: 3,
      intervalMonths: 12,
      firstDueDate: '2026-05-20',
    });
    expect(periods.map((p) => p.amount)).toEqual(['2000.00', '2000.00', '2000.00']);
    expect(periods.map((p) => p.dueDate)).toEqual(['2026-05-20', '2027-05-20', '2028-05-20']);
  });

  it('内部约定：10000 分 3 期不整除尾差', () => {
    const amounts = splitEvenPlanAmounts('10000.00', 3);
    expect(amounts).toEqual(['3333.33', '3333.33', '3333.34']);
    assertPeriodsSumEqualsTotal(amounts.map((amount) => ({ amount })), '10000.00');
  });

  it('内部约定：100.00 分 6 期四舍五入到分，末期补差', () => {
    const amounts = splitEvenPlanAmounts('100.00', 6);
    expect(amounts).toEqual(['16.67', '16.67', '16.67', '16.67', '16.67', '16.65']);
    assertPeriodsSumEqualsTotal(amounts.map((amount) => ({ amount })), '100.00');
  });

  it('内部约定：0.05 分 3 期四舍五入为 0.02、0.02、0.01', () => {
    const amounts = splitEvenPlanAmounts('0.05', 3);
    expect(amounts).toEqual(['0.02', '0.02', '0.01']);
    assertPeriodsSumEqualsTotal(amounts.map((amount) => ({ amount })), '0.05');
  });

  it('内部约定：每期金额预览与四舍五入拆分一致', () => {
    expect(evenPerPeriodAmountPreview('100.00', 6)).toBe('16.67');
    expect(evenPerPeriodAmountPreview('0.05', 3)).toBe('0.02');
    expect(evenPerPeriodAmountPreview('10000.00', 3)).toBe('3333.33');
  });

  it('内部约定：月末 2026-01-31 加 1 个月', () => {
    expect(addPlanIntervalMonths('2026-01-31', 1)).toBe('2026-02-28');
  });

  it('内部约定：三次以上月末顺延按首次日期加 i×间隔，不回退日期', () => {
    const periods = splitEvenPlanPeriods({
      totalAmount: '400.00',
      periodCount: 4,
      intervalMonths: 1,
      firstDueDate: '2026-01-31',
    });
    expect(periods.map((p) => p.dueDate)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ]);
  });

  it('非法输入：首次日期不是真实日历日期', () => {
    expect(() =>
      assertValidPlanSplitInput({
        totalAmount: '100.00',
        periodCount: 3,
        intervalMonths: 1,
        firstDueDate: '2026-02-30',
      }),
    ).toThrow(/有效日期/);
  });

  it.each([
    ['房租或押金类收入', '房租或押金类'],
    ['房东退房类收入', '房东退房类'],
    ['普租收入', '普租'],
    ['普租支出', '普租应支'],
  ])('受保护种类 %s（%s）', (kindCode) => {
    expect(isPriceProtectedPlanKind(kindCode)).toBe(true);
  });

  it('非法输入：期数 0', () => {
    expect(() =>
      assertValidPlanSplitInput({
        totalAmount: '1.00',
        periodCount: 0,
        intervalMonths: 1,
        firstDueDate: '2026-01-01',
      }),
    ).toThrow(/期数/);
  });

  it('非法输入：负金额', () => {
    expect(() =>
      assertValidPlanSplitInput({
        totalAmount: '-1.00',
        periodCount: 1,
        intervalMonths: 1,
        firstDueDate: '2026-01-01',
      }),
    ).toThrow();
  });

  it('非法输入：间隔非法', () => {
    expect(() =>
      assertValidPlanSplitInput({
        totalAmount: '1.00',
        periodCount: 1,
        intervalMonths: 5,
        firstDueDate: '2026-01-01',
      }),
    ).toThrow(/间隔/);
  });
});
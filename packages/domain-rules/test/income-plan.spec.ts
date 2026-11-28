import { describe, expect, it } from 'vitest';
import {
  addPlanIntervalMonths,
  assertPeriodsSumEqualsTotal,
  assertValidPlanSplitInput,
  splitEvenPlanAmounts,
  splitEvenPlanPeriods,
} from '../src/income-plan';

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

  it('内部约定：月末 2026-01-31 加 1 个月', () => {
    expect(addPlanIntervalMonths('2026-01-31', 1)).toBe('2026-02-28');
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
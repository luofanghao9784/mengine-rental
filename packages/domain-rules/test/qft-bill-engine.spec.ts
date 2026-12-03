import { describe, expect, it } from 'vitest';
import {
  allocateFeesToStages,
  computeStageDueDateQft,
  previewTenantReceivableBillsQft,
  splitBillingPeriodsQft,
} from '../src';

function stage(overrides: {
  payCount: number;
  startDate: string;
  endDate: string;
  dueDate: string;
  grossRent: string;
  depositAmount?: string;
  earnestDeduction?: string;
  couponDeduction?: string;
  netPayableOrReceivable: string;
}) {
  return {
    payCount: overrides.payCount,
    yearIndex: 1,
    startDate: overrides.startDate,
    endDate: overrides.endDate,
    dueDate: overrides.dueDate,
    grossRent: overrides.grossRent,
    freeRentDays: 0,
    freeRentDeduction: '0.00',
    repairDeduction: '0.00',
    depositAmount: overrides.depositAmount ?? '0.00',
    otherFeeAdd: '0.00',
    otherFeeDeduct: '0.00',
    earnestDeduction: overrides.earnestDeduction ?? '0.00',
    couponDeduction: overrides.couponDeduction ?? '0.00',
    netPayableOrReceivable: overrides.netPayableOrReceivable,
  };
}

const rc01Input = {
  leaseStarttime: '2026-01-01',
  leaseEndtime: '2026-12-31',
  leasePrice: '3000.00',
  depositMoney: '3000.00',
  paymentMethod: 1,
  beforePostpone: 'ADVANCE' as const,
  advanceDay: 15,
};

describe('全房通账单引擎（第 4 批 4.2a）', () => {
  it('带费登记须拒绝被上限截短的数字月付，不能把末期止日直接拉至第 601 月', () => {
    expect(() => previewTenantReceivableBillsQft({ ...rc01Input, leaseEndtime: '2076-01-31' }, true))
      .toThrow(/2076-01-01/);
  });

  it('即使租金单完整覆盖，带费登记也不能遗漏第 601 个按月收费周期', () => {
    const startDate = '2026-01-01';
    const endDate = '2076-01-31';
    expect(() => allocateFeesToStages([{ startDate, endDate }], [
      { costName: '物管费', costMethod: 4, costMoney: '10.00' },
    ], startDate, endDate, true)).toThrow(/2076-01-01/);
  });

  it('RC-01 月付：押金单列，12 期逐期逐字段对齐，第 1 期应收日=起租日', () => {
    const res = previewTenantReceivableBillsQft(rc01Input);

    expect(res.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      dueDate: '2026-01-01',
      amount: '3000.00',
    });

    expect(res.stages).toEqual([
      stage({
        payCount: 1,
        startDate: '2026-01-01',
        endDate: '2026-01-31',
        dueDate: '2026-01-01',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 2,
        startDate: '2026-02-01',
        endDate: '2026-02-28',
        dueDate: '2026-01-17',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 3,
        startDate: '2026-03-01',
        endDate: '2026-03-31',
        dueDate: '2026-02-14',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 4,
        startDate: '2026-04-01',
        endDate: '2026-04-30',
        dueDate: '2026-03-17',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 5,
        startDate: '2026-05-01',
        endDate: '2026-05-31',
        dueDate: '2026-04-16',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 6,
        startDate: '2026-06-01',
        endDate: '2026-06-30',
        dueDate: '2026-05-17',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 7,
        startDate: '2026-07-01',
        endDate: '2026-07-31',
        dueDate: '2026-06-16',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 8,
        startDate: '2026-08-01',
        endDate: '2026-08-31',
        dueDate: '2026-07-17',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 9,
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        dueDate: '2026-08-17',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 10,
        startDate: '2026-10-01',
        endDate: '2026-10-31',
        dueDate: '2026-09-16',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 11,
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        dueDate: '2026-10-17',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
      stage({
        payCount: 12,
        startDate: '2026-12-01',
        endDate: '2026-12-31',
        dueDate: '2026-11-16',
        grossRent: '3000.00',
        netPayableOrReceivable: '3000.00',
      }),
    ]);

    expect(res.totalRent).toBe('36000.00');
    expect(res.totalDeposit).toBe('3000.00');
    expect(res.totalOtherDeposits).toBe('0.00');
    expect(res.totalOtherFees).toBe('0.00');
    expect(res.appliedEarnestDeduction).toBe('0.00');
    expect(res.appliedCouponAmount).toBe('0.00');
    expect(res.totalGiveDaysDeduction).toBe('0.00');
    expect(res.totalReceivable).toBe('39000.00');
  });

  it('RC-02 季付、月末起租：链式切分 4 期，末期夹到合同止日且不多算 1 天', () => {
    const res = previewTenantReceivableBillsQft({
      leaseStarttime: '2026-01-31',
      leaseEndtime: '2027-01-30',
      leasePrice: '3000.00',
      depositMoney: '3000.00',
      paymentMethod: 3,
      beforePostpone: 'ADVANCE',
      advanceDay: 15,
    });

    expect(res.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-01-31',
      endDate: '2027-01-30',
      dueDate: '2026-01-31',
      amount: '3000.00',
    });
    expect(res.stages).toHaveLength(4);
    expect(res.stages.map((s) => s.startDate)).toEqual([
      '2026-01-31',
      '2026-04-30',
      '2026-07-30',
      '2026-10-30',
    ]);
    expect(res.stages.map((s) => s.endDate)).toEqual([
      '2026-04-29',
      '2026-07-29',
      '2026-10-29',
      '2027-01-30',
    ]);
    expect(res.stages.map((s) => s.dueDate)).toEqual([
      '2026-01-31',
      '2026-04-15',
      '2026-07-15',
      '2026-10-15',
    ]);
    expect(res.stages.map((s) => s.grossRent)).toEqual([
      '9000.00',
      '9000.00',
      '9000.00',
      '9000.00',
    ]);
    expect(res.stages.map((s) => s.netPayableOrReceivable)).toEqual([
      '9000.00',
      '9000.00',
      '9000.00',
      '9000.00',
    ]);
    expect(res.stages.map((s) => s.depositAmount)).toEqual(['0.00', '0.00', '0.00', '0.00']);
    expect(res.totalRent).toBe('36000.00');
    expect(res.totalDeposit).toBe('3000.00');
    expect(res.totalReceivable).toBe('39000.00');
  });

  it('S-2 月末 10-31 起租季付：链式切分 31→31→30→30，不回到 31 号', () => {
    const res = previewTenantReceivableBillsQft({
      leaseStarttime: '2026-10-31',
      leaseEndtime: '2027-10-30',
      leasePrice: '706.80',
      depositMoney: '800.00',
      paymentMethod: 3,
      beforePostpone: 'ADVANCE',
      advanceDay: 15,
    });

    expect(res.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-10-31',
      endDate: '2027-10-30',
      dueDate: '2026-10-31',
      amount: '800.00',
    });

    expect(res.stages).toEqual([
      stage({
        payCount: 1,
        startDate: '2026-10-31',
        endDate: '2027-01-30',
        dueDate: '2026-10-31',
        grossRent: '2120.40',
        netPayableOrReceivable: '2120.40',
      }),
      stage({
        payCount: 2,
        startDate: '2027-01-31',
        endDate: '2027-04-29',
        dueDate: '2027-01-16',
        grossRent: '2120.40',
        netPayableOrReceivable: '2120.40',
      }),
      stage({
        payCount: 3,
        startDate: '2027-04-30',
        endDate: '2027-07-29',
        dueDate: '2027-04-15',
        grossRent: '2120.40',
        netPayableOrReceivable: '2120.40',
      }),
      stage({
        payCount: 4,
        startDate: '2027-07-30',
        endDate: '2027-10-30',
        dueDate: '2027-07-15',
        grossRent: '2120.40',
        netPayableOrReceivable: '2120.40',
      }),
    ]);

    expect(res.totalRent).toBe('8481.60');
    expect(res.totalDeposit).toBe('800.00');
    expect(res.totalReceivable).toBe('9281.60');
  });

  it('RC-04a 半年付：两期各 18000，押金单列', () => {
    const res = previewTenantReceivableBillsQft({
      leaseStarttime: '2026-01-01',
      leaseEndtime: '2026-12-31',
      leasePrice: '3000.00',
      depositMoney: '3000.00',
      paymentMethod: 6,
      beforePostpone: 'ADVANCE',
      advanceDay: 15,
    });

    expect(res.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      dueDate: '2026-01-01',
      amount: '3000.00',
    });
    expect(res.stages).toHaveLength(2);
    expect(res.stages.map((s) => s.startDate)).toEqual(['2026-01-01', '2026-07-01']);
    expect(res.stages.map((s) => s.endDate)).toEqual(['2026-06-30', '2026-12-31']);
    expect(res.stages.map((s) => s.dueDate)).toEqual(['2026-01-01', '2026-06-16']);
    expect(res.stages.map((s) => s.grossRent)).toEqual(['18000.00', '18000.00']);
    expect(res.totalReceivable).toBe('39000.00');
  });

  it('RC-04b 全额支付：一期 36000，押金单列', () => {
    const res = previewTenantReceivableBillsQft({
      leaseStarttime: '2026-01-01',
      leaseEndtime: '2026-12-31',
      leasePrice: '3000.00',
      depositMoney: '3000.00',
      paymentMethod: 0,
      beforePostpone: 'ADVANCE',
      advanceDay: 15,
    });

    expect(res.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      dueDate: '2026-01-01',
      amount: '3000.00',
    });
    expect(res.stages).toHaveLength(1);
    expect(res.stages[0]).toEqual(
      stage({
        payCount: 1,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        dueDate: '2026-01-01',
        grossRent: '36000.00',
        netPayableOrReceivable: '36000.00',
      }),
    );
    expect(res.totalReceivable).toBe('39000.00');
  });

  it('RC-05 年付 + 按百分比递增 5%：两期 36000 / 37800，合计 76800', () => {
    const res = previewTenantReceivableBillsQft({
      leaseStarttime: '2026-01-01',
      leaseEndtime: '2027-12-31',
      leasePrice: '3000.00',
      depositMoney: '3000.00',
      paymentMethod: 12,
      beforePostpone: 'ADVANCE',
      advanceDay: 15,
      addType: 1,
      escalationValues: [5],
    });

    expect(res.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-01-01',
      endDate: '2027-12-31',
      dueDate: '2026-01-01',
      amount: '3000.00',
    });
    expect(res.stages).toHaveLength(2);
    expect(res.stages.map((s) => s.startDate)).toEqual(['2026-01-01', '2027-01-01']);
    expect(res.stages.map((s) => s.endDate)).toEqual(['2026-12-31', '2027-12-31']);
    expect(res.stages.map((s) => s.dueDate)).toEqual(['2026-01-01', '2026-12-17']);
    expect(res.stages.map((s) => s.grossRent)).toEqual(['36000.00', '37800.00']);
    expect(res.stages.map((s) => s.yearIndex)).toEqual([1, 2]);
    expect(res.totalRent).toBe('73800.00');
    expect(res.totalDeposit).toBe('3000.00');
    expect(res.totalReceivable).toBe('76800.00');
  });

  it('押金为 0：不生成押金单，应收合计等于房租合计', () => {
    const res = previewTenantReceivableBillsQft({
      ...rc01Input,
      depositMoney: '0.00',
    });

    expect(res.depositBill).toBeNull();
    expect(res.stages).toHaveLength(12);
    expect(res.totalDeposit).toBe('0.00');
    expect(res.totalRent).toBe('36000.00');
    expect(res.totalReceivable).toBe('36000.00');
  });

  it('定金 500 + 代金券 200：只抵第 1 期房租，押金单金额不变', () => {
    const res = previewTenantReceivableBillsQft({
      ...rc01Input,
      earnestDeduction: '500.00',
      couponAmount: '200.00',
    });

    expect(res.depositBill?.amount).toBe('3000.00');
    expect(res.stages[0]).toEqual(
      stage({
        payCount: 1,
        startDate: '2026-01-01',
        endDate: '2026-01-31',
        dueDate: '2026-01-01',
        grossRent: '3000.00',
        earnestDeduction: '500.00',
        couponDeduction: '200.00',
        netPayableOrReceivable: '2300.00',
      }),
    );
    expect(res.stages[1].netPayableOrReceivable).toBe('3000.00');
    expect(res.appliedEarnestDeduction).toBe('500.00');
    expect(res.appliedCouponAmount).toBe('200.00');
    expect(res.totalDeposit).toBe('3000.00');
    expect(res.totalReceivable).toBe('38300.00');
  });

  it('不规则缴费：照用户给的应收日，押金单列，其他押金仍并入第 1 期', () => {
    const res = previewTenantReceivableBillsQft({
      leaseStarttime: '2026-01-01',
      leaseEndtime: '2026-12-31',
      leasePrice: '3000.00',
      depositMoney: '3000.00',
      paymentMethod: -1,
      earnestDeduction: '500.00',
      otherDeposits: [{ costName: '钥匙押金', costMethod: 1, costMoney: '100.00' }],
      irregularPayList: [
        {
          payCount: 1,
          startDate: '2026-01-01',
          endDate: '2026-06-30',
          dueDate: '2026-02-01',
          stageAmount: '18000.00',
        },
        {
          payCount: 2,
          startDate: '2026-07-01',
          endDate: '2026-12-31',
          dueDate: '2026-07-01',
          stageAmount: '18000.00',
        },
      ],
    });

    expect(res.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      dueDate: '2026-01-01',
      amount: '3000.00',
    });
    expect(res.stages).toHaveLength(2);
    expect(res.stages[0]).toEqual(
      stage({
        payCount: 1,
        startDate: '2026-01-01',
        endDate: '2026-06-30',
        dueDate: '2026-02-01',
        grossRent: '18000.00',
        depositAmount: '100.00',
        earnestDeduction: '500.00',
        netPayableOrReceivable: '17600.00',
      }),
    );
    expect(res.stages[1]).toEqual(
      stage({
        payCount: 2,
        startDate: '2026-07-01',
        endDate: '2026-12-31',
        dueDate: '2026-07-01',
        grossRent: '18000.00',
        netPayableOrReceivable: '18000.00',
      }),
    );
    expect(res.totalRent).toBe('36000.00');
    expect(res.totalDeposit).toBe('3000.00');
    expect(res.totalOtherDeposits).toBe('100.00');
    expect(res.totalReceivable).toBe('38600.00');
  });

  it('房东侧复用：月付提前 5 天，首三期应付日为 01-01、01-27、02-24', () => {
    const periods = splitBillingPeriodsQft('2026-01-01', '2026-03-31', 1);

    expect(periods.map((p) => p.startDate)).toEqual(['2026-01-01', '2026-02-01', '2026-03-01']);
    expect(periods.map((p) => p.endDate)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
    expect(periods.map((p) => p.monthsEquivalent.mul(2000).toFixed(2))).toEqual([
      '2000.00',
      '2000.00',
      '2000.00',
    ]);

    expect(
      periods.map((p, idx) => computeStageDueDateQft(idx + 1, p.startDate, 'ADVANCE', 5)),
    ).toEqual(['2026-01-01', '2026-01-27', '2026-02-24']);
  });
});

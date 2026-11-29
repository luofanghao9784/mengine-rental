import { describe, expect, it } from 'vitest';
import { previewTenantReceivableBillsQft } from '../src';

function sampleA(giveDays: number, advanceDay?: number) {
  return previewTenantReceivableBillsQft({
    leaseStarttime: '2026-12-01',
    leaseEndtime: '2027-11-30',
    leasePrice: '1000.00',
    depositMoney: '1000.00',
    paymentMethod: 3,
    beforePostpone: 'ADVANCE',
    ...(advanceDay === undefined ? {} : { advanceDay }),
    giveDays,
  });
}

const sampleAExpectedRows = [
  {
    payCount: 1,
    yearIndex: 1,
    startDate: '2026-12-01',
    endDate: '2027-02-28',
    dueDate: '2026-12-01',
    grossRent: '3000.00',
    freeRentDays: 0,
    freeRentDeduction: '0.00',
    repairDeduction: '0.00',
    depositAmount: '0.00',
    otherFeeAdd: '0.00',
    otherFeeDeduct: '0.00',
    earnestDeduction: '0.00',
    couponDeduction: '0.00',
    netPayableOrReceivable: '3000.00',
  },
  {
    payCount: 2,
    yearIndex: 1,
    startDate: '2027-03-01',
    endDate: '2027-05-31',
    dueDate: '2027-02-14',
    grossRent: '3000.00',
    freeRentDays: 0,
    freeRentDeduction: '0.00',
    repairDeduction: '0.00',
    depositAmount: '0.00',
    otherFeeAdd: '0.00',
    otherFeeDeduct: '0.00',
    earnestDeduction: '0.00',
    couponDeduction: '0.00',
    netPayableOrReceivable: '3000.00',
  },
  {
    payCount: 3,
    yearIndex: 1,
    startDate: '2027-06-01',
    endDate: '2027-08-31',
    dueDate: '2027-05-17',
    grossRent: '3000.00',
    freeRentDays: 0,
    freeRentDeduction: '0.00',
    repairDeduction: '0.00',
    depositAmount: '0.00',
    otherFeeAdd: '0.00',
    otherFeeDeduct: '0.00',
    earnestDeduction: '0.00',
    couponDeduction: '0.00',
    netPayableOrReceivable: '3000.00',
  },
  {
    payCount: 4,
    yearIndex: 1,
    startDate: '2027-09-01',
    endDate: '2027-11-30',
    dueDate: '2027-08-17',
    grossRent: '3000.00',
    freeRentDays: 0,
    freeRentDeduction: '0.00',
    repairDeduction: '0.00',
    depositAmount: '0.00',
    otherFeeAdd: '0.00',
    otherFeeDeduct: '0.00',
    earnestDeduction: '0.00',
    couponDeduction: '0.00',
    netPayableOrReceivable: '3000.00',
  },
];

describe('第 5 批 6.5 D01：赠送天数不改全房通租客预览（样例 A）', () => {
  it.each([0, 15, 30])('赠送 %i 天：押金、4 期账期、应收日与金额逐行相同', (giveDays) => {
    const res = sampleA(giveDays, 15);

    expect(res.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-12-01',
      endDate: '2027-11-30',
      dueDate: '2026-12-01',
      amount: '1000.00',
    });
    expect(res.stages).toEqual(sampleAExpectedRows);
    expect(res.totalRent).toBe('12000.00');
    expect(res.totalDeposit).toBe('1000.00');
    expect(res.totalOtherFees).toBe('0.00');
    expect(res.totalGiveDaysDeduction).toBe('0.00');
    expect(res.totalReceivable).toBe('13000.00');
  });

  it('赠送 0 / 15 / 30 天的预览结果彼此完全相同', () => {
    expect(sampleA(15, 15)).toEqual(sampleA(0, 15));
    expect(sampleA(30, 15)).toEqual(sampleA(0, 15));
  });
});

describe('第 5 批 6.5 D02：租客全房通预览缺省提前 15 天', () => {
  it('缺省 advanceDay 时第 2 期应收日为 2027-02-14', () => {
    const res = sampleA(0);
    expect(res.stages[1]?.dueDate).toBe('2027-02-14');
  });

  it('显式传 advanceDay=5 时第 2 期应收日为 2027-02-24', () => {
    const res = sampleA(0, 5);
    expect(res.stages[1]?.dueDate).toBe('2027-02-24');
  });
});
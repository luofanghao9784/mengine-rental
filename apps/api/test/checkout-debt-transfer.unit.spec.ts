import { calculateTenantCheckoutSettlement } from '@mengine/domain-rules';
import { describe, expect, it } from 'vitest';
import { hashCheckoutDebtTransfers, planTenantCheckoutDebtTransfers, tenantCheckoutDebtLineTotal } from '../src/modules/contract/tenant-checkout-context';
import { carriedBillOverdueFields } from '../src/modules/finance/bill-balance';

const bills = [
  { id: '测试-勿用-首期', tradeDirection: 'RECEIVABLE', debtAmount: '60.00' },
  { id: '测试-勿用-对向', tradeDirection: 'PAYABLE', debtAmount: '120.00' },
  { id: '测试-勿用-零余额', tradeDirection: 'RECEIVABLE', debtAmount: '0.00' },
  { id: '测试-勿用-次期', tradeDirection: 'RECEIVABLE', debtAmount: '90.00' },
];

describe('租客退房欠款结转', () => {
  it.each([
    { amount: '75.01', expected: ['60.00', '15.01'] },
    { amount: '160.00', expected: ['60.00', '90.00'] },
    { amount: '0.00', expected: [] },
  ])('欠款行 $amount 按应收日结转，至多冲减同向原欠款', ({ amount, expected }) => {
    const settlement = calculateTenantCheckoutSettlement({
      depositHeld: '0.00',
      unpaidDebt: '150.00',
      deductLinesOverride: [
        { key: 'unpaid_debt', feeName: '欠款', amount, manuallyEdited: true },
        { key: 'penalty', feeName: '违约金', amount: '9.99' },
      ],
    });
    expect(planTenantCheckoutDebtTransfers(bills, tenantCheckoutDebtLineTotal(settlement))).toEqual(expected.map((value, index) => ({
      bill: index === 0 ? bills[0] : bills[3],
      amount: value,
    })));
  });

  it('欠款行被移除时不结转，旧版租客结算仍按原同向欠款合计结转', () => {
    const settlement = calculateTenantCheckoutSettlement({
      depositHeld: '0.00',
      unpaidDebt: '150.00',
      deductLinesOverride: [{ key: 'penalty', feeName: '违约金', amount: '9.99' }],
    });
    expect(planTenantCheckoutDebtTransfers(bills, tenantCheckoutDebtLineTotal(settlement))).toEqual([]);
    expect(planTenantCheckoutDebtTransfers(bills, '150.00')).toEqual([
      { bill: bills[0], amount: '60.00' },
      { bill: bills[3], amount: '90.00' },
    ]);
  });

  it('待审期间原单变更，即使欠款总额相同也不再匹配已提交的结转', () => {
    const settlement = calculateTenantCheckoutSettlement({ depositHeld: '0.00', unpaidDebt: '150.00' });
    const amount = tenantCheckoutDebtLineTotal(settlement);
    const original = planTenantCheckoutDebtTransfers(bills, amount);
    const changed = planTenantCheckoutDebtTransfers([
      { ...bills[0]!, debtAmount: '50.00' },
      { ...bills[3]!, debtAmount: '100.00' },
    ], amount);
    expect(hashCheckoutDebtTransfers(original)).not.toBe(hashCheckoutDebtTransfers(changed));
    expect(hashCheckoutDebtTransfers(original)).toBe(hashCheckoutDebtTransfers(planTenantCheckoutDebtTransfers(bills, amount)));
  });

  it('测试-勿用：结转原单按上海日历日和编辑后的待收判断逾期', () => {
    const due = new Date('2026-11-30T00:00:00Z');
    const beforeMidnight = new Date('2026-11-30T15:59:59Z');
    const afterMidnight = new Date('2026-11-30T16:00:00Z');
    expect(carriedBillOverdueFields(due, '30.00', beforeMidnight)).toEqual({ isOverdue: false, overdueDays: 0 });
    expect(carriedBillOverdueFields(due, '30.00', afterMidnight)).toEqual({ isOverdue: true, overdueDays: 1 });
    expect(carriedBillOverdueFields(due, '0.00', afterMidnight)).toEqual({ isOverdue: false, overdueDays: 0 });
  });

  it('测试-勿用：有待收按编辑日，已结清按末笔有效收款的上海日历日', () => {
    const due = new Date('2026-11-30T00:00:00Z');
    const editedAt = new Date('2026-12-04T10:00:00Z');
    const early = new Date('2026-11-29T15:59:59Z');
    const onTime = new Date('2026-11-30T15:59:59Z');
    const oneDayLate = new Date('2026-11-30T16:00:00Z');
    expect(carriedBillOverdueFields(due, '20.00', editedAt, onTime)).toEqual({ isOverdue: true, overdueDays: 4 });
    expect(carriedBillOverdueFields(due, '0.00', editedAt, oneDayLate)).toEqual({ isOverdue: true, overdueDays: 1 });
    expect(carriedBillOverdueFields(due, '0.00', editedAt, onTime)).toEqual({ isOverdue: false, overdueDays: 0 });
    expect(carriedBillOverdueFields(due, '0.00', editedAt, early)).toEqual({ isOverdue: false, overdueDays: 0 });
    expect(carriedBillOverdueFields(due, '0.00', editedAt, null)).toEqual({ isOverdue: false, overdueDays: 0 });
  });
});

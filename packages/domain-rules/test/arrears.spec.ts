import { describe, expect, it } from 'vitest';
import {
  ARREARS_COUNTERPARTY_BRANCH,
  arrearsBillHasDepositSignal,
  classifyArrearsCategory,
  matchesArrearsCategory,
  matchesArrearsOverdueTerm,
  matchesArrearsRepaymentFilter,
  resolveArrearsRepaymentStatus,
  sumUnpaidArrearsDebt,
} from '../src/arrears';

describe('欠款 domain 纯函数', () => {
  it('三类归属：应收 / 应付 / 分公司借款', () => {
    expect(classifyArrearsCategory({ tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT' })).toBe('OTHER_TO_US');
    expect(classifyArrearsCategory({ tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD' })).toBe('US_TO_OTHER');
    expect(
      classifyArrearsCategory({ tradeDirection: 'RECEIVABLE', counterpartyType: ARREARS_COUNTERPARTY_BRANCH }),
    ).toBe('INTER_BRANCH');
    expect(matchesArrearsCategory('US_TO_OTHER', { tradeDirection: 'PAYABLE', counterpartyType: 'OTHER' })).toBe(true);
  });

  it('还款状态：未还 / 已还完 / 坏账', () => {
    expect(resolveArrearsRepaymentStatus({ billStatus: 'PARTIAL', debtAmount: '1.00' })).toBe('UNPAID');
    expect(resolveArrearsRepaymentStatus({ billStatus: 'BAD_DEBT', isBadDebt: true, debtAmount: '10.00' })).toBe(
      'BAD_DEBT',
    );
    expect(
      resolveArrearsRepaymentStatus({ billStatus: 'SETTLED', debtAmount: '0.00', settledAfterOverdue: true }),
    ).toBe('SETTLED');
    expect(
      resolveArrearsRepaymentStatus({ billStatus: 'SETTLED', debtAmount: '0.00', settledAfterOverdue: false }),
    ).toBe(null);
    expect(matchesArrearsRepaymentFilter('UNPAID', { billStatus: 'OVERDUE', debtAmount: '5.00' })).toBe(true);
    expect(matchesArrearsRepaymentFilter('BAD_DEBT', { billStatus: 'BAD_DEBT', debtAmount: '5.00' })).toBe(true);
  });

  it('汇总未还金额：坏账不计入', () => {
    const total = sumUnpaidArrearsDebt([
      { debtAmount: '2000.00', repaymentStatus: 'UNPAID' },
      { debtAmount: '4500.00', repaymentStatus: 'BAD_DEBT' },
      { debtAmount: '0.00', repaymentStatus: 'SETTLED' },
    ]);
    expect(total).toBe('2000.00');
  });

  it('期限：overdueDays=0 但 isOverdue=true 仍算逾期', () => {
    expect(matchesArrearsOverdueTerm('OVERDUE', { isOverdue: true, overdueDays: 0 })).toBe(true);
    expect(matchesArrearsOverdueTerm('NOT_OVERDUE', { isOverdue: false, overdueDays: 0 })).toBe(true);
  });

  it('押金信号：账期 1/ 与明细押金字样', () => {
    expect(arrearsBillHasDepositSignal({ sourceType: 'DEPOSIT_EARNEST' })).toBe(true);
    expect(arrearsBillHasDepositSignal({ billTerm: '1/3期', items: [] })).toBe(true);
    expect(
      arrearsBillHasDepositSignal({
        items: [{ feeSubject: { subjectName: '房屋押金' } }],
      }),
    ).toBe(true);
  });

  it('边界：剩余为 0 且非结清曾逾期不进统计', () => {
    expect(resolveArrearsRepaymentStatus({ billStatus: 'SETTLED', debtAmount: '0.00', settledAfterOverdue: false })).toBe(
      null,
    );
    expect(resolveArrearsRepaymentStatus({ billStatus: 'PARTIAL', debtAmount: '0.00' })).toBe(null);
  });
});

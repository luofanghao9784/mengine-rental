import { describe, expect, it } from 'vitest';
import {
  addMonths,
  nextMonday,
  quickAccountingTotals,
  resolveAgreedDeposit,
  resolveContractEnd,
  resolveDepositDateQuick,
  toDateInput,
  type QuickAccountingRowDraft,
} from './qft-room-action-forms';

const base = new Date('2026-11-29T09:30:00');

describe('房间侧添加类表单的日期与金额快捷', () => {
  it('定金有效期 / 合同起算快捷：明天、后天、大后天、下周一', () => {
    expect(toDateInput(resolveDepositDateQuick('TOMORROW', base))).toBe('2026-11-30');
    expect(toDateInput(resolveDepositDateQuick('DAY_AFTER', base))).toBe('2026-12-01');
    expect(toDateInput(resolveDepositDateQuick('THREE_DAYS', base))).toBe('2026-12-02');
    expect(toDateInput(resolveDepositDateQuick('NEXT_MONDAY', base))).toBe('2026-11-30');
  });

  it('周日点击下周一落到次日，周一点击下周一落到 7 天后', () => {
    expect(toDateInput(nextMonday(new Date('2026-11-29T09:30:00')))).toBe('2026-11-30');
    expect(toDateInput(nextMonday(new Date('2026-11-30T09:30:00')))).toBe('2026-12-07');
  });

  it('租赁期限一年从起算日算到前一日', () => {
    expect(toDateInput(addMonths(new Date('2026-12-01T00:00:00'), 1))).toBe('2027-01-01');
    expect(resolveContractEnd('2026-12-01', 'ONE_YEAR')).toBe('2027-11-30');
    expect(resolveContractEnd('2026-12-01', 'HALF_YEAR')).toBe('2027-05-31');
    expect(resolveContractEnd('2026-12-01', 'THREE_MONTHS')).toBe('2027-02-28');
    expect(resolveContractEnd('2026-12-01', 'ONE_MONTH')).toBe('2026-12-31');
  });

  it('押一 / 押二按约定房租倍数计算', () => {
    expect(resolveAgreedDeposit('2800', 1)).toBe('2800.00');
    expect(resolveAgreedDeposit('2800', 2)).toBe('5600.00');
    expect(resolveAgreedDeposit('', 1)).toBe('');
  });

  it('快速记账合计：未收付全部计入剩余，已收付按实收计算剩余', () => {
    const rows: QuickAccountingRowDraft[] = [
      {
        key: '1',
        direction: 'RECEIVABLE',
        feeSubjectId: 's1',
        reason: '',
        receivableAmount: '1200.50',
        realAmount: '1000.00',
      },
      {
        key: '2',
        direction: 'PAYABLE',
        feeSubjectId: 's2',
        reason: '',
        receivableAmount: '300',
        realAmount: '300',
      },
    ];
    expect(quickAccountingTotals(rows, true)).toEqual({
      totalReceivable: '1500.50',
      totalReal: '1300.00',
      remaining: '200.50',
    });
    expect(quickAccountingTotals(rows, false)).toEqual({
      totalReceivable: '1500.50',
      totalReal: '0.00',
      remaining: '1500.50',
    });
  });
});
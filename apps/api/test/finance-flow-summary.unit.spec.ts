import { REDACTED_MONEY } from '@mengine/domain-rules';
import { describe, expect, it } from 'vitest';
import { summarizeFinanceFlows } from '../src/modules/finance/finance-flow-summary';

describe('流水列表命中记录的合计', () => {
  const income = { natureCode: 'NORMAL', tradeAmount: '99.70', tradeDirection: 'RECEIVABLE', visible: true };
  const expense = { ...income, tradeDirection: 'PAYABLE', tradeAmount: '19.95' };
  const refund = { ...income, natureCode: 'REVERSAL' };
  const voidPayment = { ...expense, natureCode: 'REVERSAL' };

  it('每笔冲正只抵消自己的方向，也能单独命中', () => {
    expect(summarizeFinanceFlows([refund, voidPayment])).toEqual({
      totalCount: 2, incomeTotal: '-99.70', expenseTotal: '-19.95', balance: '-79.75',
    });
    expect(summarizeFinanceFlows([income, refund, expense, voidPayment, expense])).toEqual({
      totalCount: 5, incomeTotal: '0.00', expenseTotal: '19.95', balance: '-19.95',
    });
  });

  it('即使成对抵消，不可见的冲正也要遮蔽该方向及净流入', () => {
    expect(summarizeFinanceFlows([income, { ...refund, visible: false }, expense])).toEqual({
      totalCount: 3, incomeTotal: REDACTED_MONEY, expenseTotal: '19.95', balance: REDACTED_MONEY,
    });
    expect(summarizeFinanceFlows([expense, { ...voidPayment, visible: false }])).toEqual({
      totalCount: 2, incomeTotal: '0.00', expenseTotal: REDACTED_MONEY, balance: REDACTED_MONEY,
    });
    expect(summarizeFinanceFlows([{ ...refund, visible: false, tradeAmount: REDACTED_MONEY }])).toEqual({
      totalCount: 1, incomeTotal: REDACTED_MONEY, expenseTotal: '0.00', balance: REDACTED_MONEY,
    });
  });
});

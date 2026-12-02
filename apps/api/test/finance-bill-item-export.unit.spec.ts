import { describe, expect, it } from 'vitest';
import { billItemSettlementColumns } from '../src/modules/finance/finance-bill-item-export';

describe('账单明细导出收付分列（#236）', () => {
  it.each([
    { scenario: '应收混合单', received: '95.00', paid: '10.00', netReceived: 85 },
    { scenario: '应付混合单', received: '90.00', paid: '105.00', netReceived: -15 },
  ])('$scenario 按明细方向保留原额', ({ received, paid, netReceived }) => {
    const receivable = billItemSettlementColumns('RECEIVABLE', received);
    const payable = billItemSettlementColumns('PAYABLE', paid);

    expect(receivable).toEqual({ tradeLabel: '收', receivedAmount: received, paidAmount: '' });
    expect(payable).toEqual({ tradeLabel: '付', receivedAmount: '', paidAmount: paid });
    expect(Number(receivable.receivedAmount) - Number(payable.paidAmount)).toBe(netReceived);
  });

  it('普通同向账单保留分列、两位小数和未核销时的零金额', () => {
    expect(billItemSettlementColumns('RECEIVABLE', '188.05')).toEqual({
      tradeLabel: '收',
      receivedAmount: '188.05',
      paidAmount: '',
    });
    expect(billItemSettlementColumns('PAYABLE', '0.00')).toEqual({
      tradeLabel: '付',
      receivedAmount: '',
      paidAmount: '0.00',
    });
  });

  it('只在明细对应列原样保留调用方给出的占位文本', () => {
    const placeholder = '（测试）遮蔽占位';
    expect(billItemSettlementColumns('RECEIVABLE', placeholder)).toEqual({
      tradeLabel: '收',
      receivedAmount: placeholder,
      paidAmount: '',
    });
    expect(billItemSettlementColumns('PAYABLE', placeholder)).toEqual({
      tradeLabel: '付',
      receivedAmount: '',
      paidAmount: placeholder,
    });
  });
});

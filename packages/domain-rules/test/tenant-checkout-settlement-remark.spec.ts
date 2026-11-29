import { describe, expect, it } from 'vitest';
import {
  formatTenantCheckoutSettlementRemark,
  type TenantCheckoutSettlementLine,
} from '../src/index';

type RemarkLine = Pick<TenantCheckoutSettlementLine, 'feeName' | 'amount' | 'side'>;

const SAMPLE_73: RemarkLine[] = [
  { feeName: '预存水费', amount: '100.00', side: 'REFUND' },
  { feeName: '押金', amount: '900.00', side: 'REFUND' },
  { feeName: '保洁费', amount: '60.00', side: 'DEDUCT' },
  { feeName: '预存电费', amount: '0.31', side: 'REFUND' },
  { feeName: '水费', amount: '287.00', side: 'DEDUCT' },
  { feeName: '违约金', amount: '900.00', side: 'DEDUCT' },
  { feeName: '超期房租', amount: '136.73', side: 'DEDUCT' },
  { feeName: '物管费', amount: '14.65', side: 'DEDUCT' },
];

describe('租客退房结算流水备注（7.3）', () => {
  it('按系统给定顺序编号，负数表示退还，正数表示收取，负项可夹在正项中间', () => {
    expect(formatTenantCheckoutSettlementRemark(SAMPLE_73)).toBe(
      '1.【预存水费】-100.00;2.【押金】-900.00;3.【保洁费】60.00;4.【预存电费】-0.31;5.【水费】287.00;6.【违约金】900.00;7.【超期房租】136.73;8.【物管费】14.65',
    );
    expect(formatTenantCheckoutSettlementRemark(SAMPLE_73)).not.toBe(
      formatTenantCheckoutSettlementRemark(
        [...SAMPLE_73].sort((a, b) => (a.side === 'REFUND' ? 0 : 1) - (b.side === 'REFUND' ? 0 : 1)),
      ),
    );
  });

  it('备注各行带符号合计等于流水实收 398.07', () => {
    const total = SAMPLE_73.reduce(
      (acc, line) => acc + (line.side === 'REFUND' ? -Number(line.amount) : Number(line.amount)),
      0,
    );
    expect(total.toFixed(2)).toBe('398.07');
  });

  it('零金额行不输出编号，剩余行仍按输入顺序连续编号', () => {
    expect(
      formatTenantCheckoutSettlementRemark([
        { feeName: '押金', amount: '0.00', side: 'REFUND' },
        { feeName: '保洁费', amount: '60.00', side: 'DEDUCT' },
        { feeName: '预存电费', amount: '0.31', side: 'REFUND' },
      ]),
    ).toBe('1.【保洁费】60.00;2.【预存电费】-0.31');
  });
});

import { describe, expect, it } from 'vitest';
import { buildCheckoutSettlementFlowRemark } from '../src/modules/finance/finance-checkout-remark';

function item(tradeDirection: 'PAYABLE' | 'RECEIVABLE', amount: string, feeName: string) {
  return { tradeDirection, amount, remark: `${feeName}：测试-勿用`, feeSubject: { subjectName: feeName } };
}

describe('退房结算流水备注生成（7.3）', () => {
  it('按明细系统顺序编号，退还类在前但负项可夹在收费类中间', () => {
    // 账单为应收（向租客收取 398.07）：同向明细=退还类，反向明细=收费类。
    const items = [
      item('RECEIVABLE', '100.00', '预存水费'),
      item('RECEIVABLE', '900.00', '押金'),
      item('PAYABLE', '60.00', '保洁费'),
      item('RECEIVABLE', '0.31', '预存电费'),
      item('PAYABLE', '287.00', '水费'),
      item('PAYABLE', '900.00', '违约金'),
      item('PAYABLE', '136.73', '超期房租'),
      item('PAYABLE', '14.65', '物管费'),
    ];
    expect(buildCheckoutSettlementFlowRemark('RECEIVABLE', items)).toBe(
      '1.【预存水费】-100.00;2.【押金】-900.00;3.【保洁费】60.00;4.【预存电费】-0.31;5.【水费】287.00;6.【违约金】900.00;7.【超期房租】136.73;8.【物管费】14.65',
    );
  });

  it('不按正负重排：把第 4 项负项移到末尾会得到不同备注', () => {
    const items = [
      item('PAYABLE', '60.00', '保洁费'),
      item('RECEIVABLE', '0.31', '预存电费'),
      item('PAYABLE', '287.00', '水费'),
    ];
    expect(buildCheckoutSettlementFlowRemark('RECEIVABLE', items)).toBe(
      '1.【保洁费】60.00;2.【预存电费】-0.31;3.【水费】287.00',
    );
    expect(
      buildCheckoutSettlementFlowRemark('RECEIVABLE', [items[0]!, items[2]!, items[1]!]),
    ).toBe('1.【保洁费】60.00;2.【水费】287.00;3.【预存电费】-0.31');
  });
});

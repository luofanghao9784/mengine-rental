import { Prisma } from '@mengine/database';
import { describe, expect, it } from 'vitest';
import { stageReversalReplayEvidence, stageReversalTransferProvesCurrentStore } from '../src/modules/finance/landlord-stage-receipt';

const at = (second: number) => new Date(Date.UTC(2032, 0, 1, 0, 0, second));
const step = (fromStore: string | null, toStore: string, second: number) => ({ fromStore, toStore, at: at(second) });

describe('分期红冲只接受付款后的唯一连续迁店链', () => {
  it('原店到中间店再到现店，可以按现店原单红冲', () => {
    expect(stageReversalTransferProvesCurrentStore('甲店', at(0), '丙店', [
      step('甲店', '乙店', 1), step('乙店', '丙店', 2),
    ])).toBe(true);
  });

  it('按每笔付款的可信写入时间开始核链，忽略付款前的移动', () => {
    expect(stageReversalTransferProvesCurrentStore('乙店', at(2), '丙店', [
      step('甲店', '乙店', 1), step('乙店', '丙店', 3),
    ])).toBe(true);
  });

  it('曾来过账单店但最终去了另一店，不算有效证据', () => {
    const steps = [step('甲店', '乙店', 1), step('乙店', '丙店', 2)];
    expect(stageReversalTransferProvesCurrentStore('甲店', at(0), '乙店', steps)).toBe(false);
  });

  it.each([
    { label: '从未到过账单店', steps: [step('甲店', '乙店', 1)] },
    { label: '断链', steps: [step('甲店', '丁店', 1), step('乙店', '丙店', 2)] },
    { label: '缺唯一同事务审计', steps: [step(null, '乙店', 1), step('乙店', '丙店', 2)] },
    { label: '只有换组', steps: [step(null, '甲店', 1), step('甲店', '乙店', 2), step('乙店', '丙店', 3)] },
    { label: '与付款同一时刻不可判序', steps: [step('甲店', '乙店', 0), step('乙店', '丙店', 2)] },
    { label: '两次搬迁同一时刻不可判序', steps: [step('甲店', '乙店', 1), step('乙店', '丙店', 1)] },
    { label: '到过账单店后记录断裂', steps: [step('甲店', '乙店', 1), step(null, '丙店', 2)] },
  ])('$label，不靠门店和金额猜配', ({ steps }) => {
    expect(stageReversalTransferProvesCurrentStore('甲店', at(0), '丙店', steps)).toBe(false);
  });
});

describe('红冲重放核验原笔的分摊和账单凭据', () => {
  const payment = { tradeDirection: 'PAYABLE', natureCode: 'NORMAL', reversedFromFlowId: null,
    tradeAmount: new Prisma.Decimal('19.70'), companyServiceFee: new Prisma.Decimal('0.30') } as const;
  const receipt = { billId: '测试-勿用-原单', gross: new Prisma.Decimal('20.00') };

  it.each([undefined, null])('无分摊且原单凭据 %s 时没有可授权的原单', evidence => {
    expect(stageReversalReplayEvidence(payment, 0, evidence)).toEqual({ kind: 'unproven' });
  });

  it('仅接受与原付款毛额相符的分期凭据', () => {
    expect(stageReversalReplayEvidence(payment, 0, receipt)).toEqual({ kind: 'stage', billId: receipt.billId });
    const otherGross = { ...receipt, gross: new Prisma.Decimal('19.70') };
    expect(stageReversalReplayEvidence(payment, 0, otherGross)).toEqual({ kind: 'unproven' });
  });

  it('实际有分摊且无分期凭据仍走普通红冲', () => {
    expect(stageReversalReplayEvidence(payment, 1, undefined)).toEqual({ kind: 'allocated' });
    expect(stageReversalReplayEvidence(payment, 1, receipt)).toEqual({ kind: 'unproven' });
    expect(stageReversalReplayEvidence(payment, 1, null)).toEqual({ kind: 'unproven' });
  });
});

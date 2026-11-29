import { describe, expect, it } from 'vitest';
import { isReceivedWithoutFlow } from '../src/modules/finance/finance-receipt-display';

describe('已收但无流水（7.4）的只读口径', () => {
  it('已收金额大于 0 且没有有效流水时成立', () => {
    expect(isReceivedWithoutFlow('699.05', false)).toBe(true);
  });

  it('存在有效流水、已收为 0 或金额遮蔽时不成立', () => {
    expect(isReceivedWithoutFlow('699.05', true)).toBe(false);
    expect(isReceivedWithoutFlow('0.00', false)).toBe(false);
    expect(isReceivedWithoutFlow('***', false)).toBe(false);
  });
});

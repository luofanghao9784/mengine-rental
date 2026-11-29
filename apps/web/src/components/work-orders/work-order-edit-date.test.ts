import { describe, expect, it } from 'vitest';
import { expectedVisitAtInputValue, expectedVisitAtSubmitValue } from './work-order-edit-date';

describe('工单编辑期望时间往返', () => {
  it('未改日期时原样回传 UTC 零点，不被本地时区挪前一天', () => {
    const original = '2026-12-01T00:00:00.000Z';
    const input = expectedVisitAtInputValue(original);
    expect(input).toBe('2026-12-01T00:00');
    expect(expectedVisitAtSubmitValue(input, original)).toBe(original);
  });

  it('用户明确改日期后才转换成新的 ISO；清空则回传 null', () => {
    const original = '2026-12-01T00:00:00.000Z';
    const next = expectedVisitAtSubmitValue('2026-12-03T09:30', original);
    expect(next).toBe(new Date('2026-12-03T09:30').toISOString());
    expect(next).not.toBe(original);
    expect(expectedVisitAtSubmitValue('', original)).toBeNull();
    expect(expectedVisitAtSubmitValue('2026-12-01T00:00', null)).toBe(new Date('2026-12-01T00:00').toISOString());
  });
});
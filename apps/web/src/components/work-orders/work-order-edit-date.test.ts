import { describe, expect, it } from 'vitest';
import {
  expectedVisitAtInputValue,
  expectedVisitAtSubmitValue,
  formatExpectedVisitAt,
} from './work-order-edit-date';

describe('工单编辑期望时间往返', () => {
  it('未改日期时原样回传 UTC 零点，不被本地时区挪前一天', () => {
    const original = '2026-12-01T00:00:00.000Z';
    const input = expectedVisitAtInputValue(original);
    expect(input).toBe('2026-12-01T00:00');
    expect(expectedVisitAtSubmitValue(input, original)).toBe(original);
  });

  it('用户明确改日期后按同一 UTC 墙上时间口径写回；清空则回传 null', () => {
    const original = '2026-12-01T00:00:00.000Z';
    const next = expectedVisitAtSubmitValue('2026-12-03T09:30', original);
    expect(next).toBe('2026-12-03T09:30:00.000Z');
    expect(next).not.toBe(original);
    expect(expectedVisitAtSubmitValue('', original)).toBeNull();
    expect(expectedVisitAtSubmitValue('2026-12-01T00:00', null)).toBe('2026-12-01T00:00:00.000Z');
  });

  it('Asia/Shanghai 的 2026-12-03 00:00 写入、回填与列表回显都是 12-03 00:00', () => {
    const submitted = expectedVisitAtSubmitValue('2026-12-03T00:00', null);
    expect(submitted).toBe('2026-12-03T00:00:00.000Z');
    expect(expectedVisitAtInputValue(submitted)).toBe('2026-12-03T00:00');
    expect(formatExpectedVisitAt(submitted)).toBe('2026-12-03 00:00');
    // 再次打开编辑不改日期时仍原样回传，不再按 UTC 截成前一天。
    expect(expectedVisitAtSubmitValue(expectedVisitAtInputValue(submitted), submitted)).toBe(submitted);
  });
});
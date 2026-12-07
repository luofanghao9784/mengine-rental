import { describe, expect, it } from 'vitest';
import { financeFlowDayRange } from '../src/modules/finance/finance-flow-day-range';

const at = (iso: string) => new Date(iso);
const inside = (range: { gte?: Date; lt?: Date }, iso: string) => {
  const value = at(iso);
  return (!range.gte || value >= range.gte) && (!range.lt || value < range.lt);
};

describe('流水账上海业务日日界', () => {
  it('起止日都换算为上海 00:00，止日次日 00:00 右开', () => {
    expect(financeFlowDayRange({ startDate: '2033-12-15', endDate: '2033-12-15' })).toEqual({
      gte: at('2033-12-14T16:00:00.000Z'),
      lt: at('2033-12-15T16:00:00.000Z'),
    });
  });

  it('只有开始或只有结束时不补另一端，两个都缺省不加谓词', () => {
    expect(financeFlowDayRange({ startDate: '2033-12-15' })).toEqual({
      gte: at('2033-12-14T16:00:00.000Z'),
    });
    expect(financeFlowDayRange({ endDate: '2033-12-15' })).toEqual({
      lt: at('2033-12-15T16:00:00.000Z'),
    });
    expect(financeFlowDayRange({})).toBeNull();
    expect(financeFlowDayRange({ startDate: '', endDate: '' })).toBeNull();
  });

  it('上海 00:00–07:59:59.999 与 08:00–23:59:59.999 同属当日，前一日末与次日 00:00 不含', () => {
    const range = financeFlowDayRange({ startDate: '2033-12-15', endDate: '2033-12-15' })!;
    for (const iso of [
      '2033-12-14T16:00:00.000Z', // 2033-12-15 00:00 上海
      '2033-12-14T23:59:59.999Z', // 2033-12-15 07:59:59.999 上海
      '2033-12-15T00:00:00.000Z', // 2033-12-15 08:00 上海
      '2033-12-15T15:59:59.999Z', // 2033-12-15 23:59:59.999 上海
    ]) {
      expect(inside(range, iso), iso).toBe(true);
    }
    for (const iso of [
      '2033-12-14T15:59:59.999Z', // 2033-12-14 23:59:59.999 上海
      '2033-12-15T16:00:00.000Z', // 2033-12-16 00:00 上海
    ]) {
      expect(inside(range, iso), iso).toBe(false);
    }
  });

  it('跨月与闰日按日历日换算，不依赖运行环境时区', () => {
    expect(financeFlowDayRange({ startDate: '2032-02-29', endDate: '2032-03-01' })).toEqual({
      gte: at('2032-02-28T16:00:00.000Z'),
      lt: at('2032-03-01T16:00:00.000Z'),
    });
    const previousTz = process.env.TZ;
    try {
      process.env.TZ = 'America/Los_Angeles';
      expect(financeFlowDayRange({ startDate: '2033-12-15', endDate: '2033-12-15' })).toEqual({
        gte: at('2033-12-14T16:00:00.000Z'),
        lt: at('2033-12-15T16:00:00.000Z'),
      });
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});
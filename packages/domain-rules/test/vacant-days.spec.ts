import { describe, expect, it } from 'vitest';
import {
  computeVacantDays,
  formatVacantDaysCard,
  formatVacantDaysTable,
  resolveVacantDaysFilterRange,
  shanghaiDayIndexToDateStr,
  shanghaiDayStartUtc,
  shanghaiNextDayStartUtc,
  toShanghaiDayIndex,
  VACANT_DAYS_CARD_CAP,
  VACANT_DAYS_PAUSE_DURING_FROZEN,
  VACANT_DAYS_RANGE_PRESETS,
  VACANT_DAYS_START_OFFSET,
  vacantDaysRangeToDateBounds,
} from '../src/vacant-days';

/** 验收文档固定「今天」= 2026-11-28（上海日历日，中午 12:00:00+08:00）。 */
const FIXED_TODAY = new Date('2026-11-28T04:00:00.000Z');

describe('空置期（vacantDays）纯函数推导与天数对账', () => {
  it('内部约定常量集中定义：退房当天为 0、冻结期不暂停、卡片上限 99', () => {
    expect(VACANT_DAYS_START_OFFSET).toBe(0);
    expect(VACANT_DAYS_PAUSE_DURING_FROZEN).toBe(false);
    expect(VACANT_DAYS_CARD_CAP).toBe(99);
  });

  it('天数对账1：房间 2026-11-20 退房、之后空置 → 显示 8（2026-11-28 − 2026-11-20）', () => {
    const days = computeVacantDays({
      leaseState: 'VACANT',
      vacantSince: new Date('2026-11-20T00:00:00.000Z'),
      now: FIXED_TODAY,
    });
    expect(days).toBe(8);
    expect(formatVacantDaysTable(days)).toBe('8');
    expect(formatVacantDaysCard(days)).toBe('8');
  });

  it('天数对账2：今天（2026-11-28）退房 → 显示 0', () => {
    const days = computeVacantDays({
      leaseState: 'VACANT',
      vacantSince: new Date('2026-11-28T00:00:00.000Z'),
      now: FIXED_TODAY,
    });
    expect(days).toBe(0);
    expect(formatVacantDaysTable(days)).toBe('0');
    expect(formatVacantDaysCard(days)).toBe('0');
  });

  it('天数对账3：空置 120 天（2026-07-31 退房）→ 表格 120，卡片 99+', () => {
    const days = computeVacantDays({
      leaseState: 'VACANT',
      vacantSince: '2026-07-31',
      now: FIXED_TODAY,
    });
    expect(days).toBe(120);
    expect(formatVacantDaysTable(days)).toBe('120');
    expect(formatVacantDaysCard(days)).toBe('99+');
    // 边界：99 天不截断，100 天显示 99+
    expect(formatVacantDaysCard(99)).toBe('99');
    expect(formatVacantDaysCard(100)).toBe('99+');
  });

  it('天数对账4：已租房（以及已定 / 已到期非空置房态）→ 固定返回 0', () => {
    expect(
      computeVacantDays({
        leaseState: 'LEASED',
        vacantSince: '2026-01-01',
        now: FIXED_TODAY,
      }),
    ).toBe(0);
    expect(
      computeVacantDays({
        leaseState: 'RESERVED',
        vacantSince: '2026-01-01',
        now: FIXED_TODAY,
      }),
    ).toBe(0);
    expect(
      computeVacantDays({
        leaseState: 'EXPIRED',
        vacantSince: '2026-01-01',
        now: FIXED_TODAY,
      }),
    ).toBe(0);
  });

  it('天数对账5：冻结期 10 天（内部约定不暂停）→ 仍计入', () => {
    const days = computeVacantDays({
      leaseState: 'VACANT',
      vacantSince: '2026-11-08',
      frozenRanges: [{ start: '2026-11-10', end: '2026-11-20' }],
      now: FIXED_TODAY,
    });
    expect(days).toBe(20);
  });

  it('口径切换预留：起算偏移改为 1 或冻结暂停改为 true 时一处可切', () => {
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: '2026-11-28',
        now: FIXED_TODAY,
        startOffset: 1,
      }),
    ).toBe(1);
    // 冻结期 [11-10, 11-20] 与 [11-15, 11-22] 重叠合并为 12 天：20 - 12 = 8
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: '2026-11-08',
        frozenRanges: [
          { start: '2026-11-10', end: '2026-11-20' },
          { start: '2026-11-15', end: '2026-11-22' },
        ],
        now: FIXED_TODAY,
        pauseDuringFrozen: true,
      }),
    ).toBe(8);
  });

  it('边界：跨月、闰年与平年 2 月、跨年按上海日历日精确计算', () => {
    // 跨月：10月有31天，31 - 25 + 5 = 11
    expect(
      computeVacantDays({ leaseState: 'VACANT', vacantSince: '2026-10-25', now: '2026-11-05' }),
    ).toBe(11);
    // 闰年 2 月：2024-02-28 → 2024-03-01 = 2 天（含 2 月 29 日）
    expect(
      computeVacantDays({ leaseState: 'VACANT', vacantSince: '2024-02-28', now: '2024-03-01' }),
    ).toBe(2);
    // 平年 2 月：2026-02-28 → 2026-03-01 = 1 天
    expect(
      computeVacantDays({ leaseState: 'VACANT', vacantSince: '2026-02-28', now: '2026-03-01' }),
    ).toBe(1);
    // 跨年：2025-12-28 → 2026-01-03 = 6 天
    expect(
      computeVacantDays({ leaseState: 'VACANT', vacantSince: '2025-12-28', now: '2026-01-03' }),
    ).toBe(6);
  });

  it('边界：Asia/Shanghai 日界 23:59:59 与 00:00:00 准确切换', () => {
    // 2026-11-27 23:59:59.999+08:00 = 2026-11-27T15:59:59.999Z → 距 2026-11-20 为 7 天
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: new Date('2026-11-20T00:00:00.000Z'),
        now: new Date('2026-11-27T15:59:59.999Z'),
      }),
    ).toBe(7);
    // 2026-11-28 00:00:00.000+08:00 = 2026-11-27T16:00:00.000Z → 距 2026-11-20 为 8 天
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: new Date('2026-11-20T00:00:00.000Z'),
        now: new Date('2026-11-27T16:00:00.000Z'),
      }),
    ).toBe(8);
    // 2026-11-28 23:59:59.999+08:00 = 2026-11-28T15:59:59.999Z → 仍为 8 天
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: new Date('2026-11-20T00:00:00.000Z'),
        now: new Date('2026-11-28T15:59:59.999Z'),
      }),
    ).toBe(8);
    // 退房时间戳本身在上海 23:59 vs 次日 00:00 亦准确归日
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: new Date('2026-11-20T15:59:59.999Z'), // 上海 11-20 23:59:59
        now: new Date('2026-11-27T16:00:00.000Z'), // 上海 11-28 00:00:00
      }),
    ).toBe(8);
    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: new Date('2026-11-20T16:00:00.000Z'), // 上海 11-21 00:00:00
        now: new Date('2026-11-27T16:00:00.000Z'), // 上海 11-28 00:00:00
      }),
    ).toBe(7);
  });

  it('边界：空置起点缺失返回 null（格式化为 -），未来起点夹紧为 0', () => {
    const missing = computeVacantDays({
      leaseState: 'VACANT',
      vacantSince: null,
      now: FIXED_TODAY,
    });
    expect(missing).toBeNull();
    expect(formatVacantDaysTable(missing)).toBe('-');
    expect(formatVacantDaysCard(missing)).toBe('-');

    expect(
      computeVacantDays({
        leaseState: 'VACANT',
        vacantSince: '2026-12-05',
        now: FIXED_TODAY,
      }),
    ).toBe(0);
  });
});

describe('空置时间筛选区间与 SQL 日历日边界等价证明', () => {
  it('raw2 全部 6 个预设区间两两互斥、无缝覆盖 0 到无穷大', () => {
    const keys = Object.keys(VACANT_DAYS_RANGE_PRESETS) as Array<keyof typeof VACANT_DAYS_RANGE_PRESETS>;
    expect(keys).toEqual(['0_7', '8_15', '16_20', '21_30', '31_50', '50_plus']);

    for (let d = 0; d <= 150; d += 1) {
      const matched = keys.filter((k) => {
        const p = VACANT_DAYS_RANGE_PRESETS[k];
        return d >= p.min && (p.max === null || d <= p.max);
      });
      expect(matched, `空置 ${d} 天应且仅应命中一个区间`).toHaveLength(1);
    }
  });

  it('SQL 日历日边界条件与 computeVacantDays 在所有预设及自定义区间上 100% 等价', () => {
    const todayIdx = toShanghaiDayIndex(FIXED_TODAY)!;
    const cases = [
      { vacantDaysRange: '0_7' },
      { vacantDaysRange: '8_15' },
      { vacantDaysRange: '16_20' },
      { vacantDaysRange: '21_30' },
      { vacantDaysRange: '31_50' },
      { vacantDaysRange: '50_plus' },
      { minVacantDays: '0', maxVacantDays: '0' },
      { minVacantDays: '8', maxVacantDays: '8' },
      { minVacantDays: '15' },
      { maxVacantDays: '10' },
    ];

    for (const startOffset of [0, 1]) {
      for (const filter of cases) {
        const range = resolveVacantDaysFilterRange(filter)!;
        expect(range.impossible).toBe(false);
        const bounds = vacantDaysRangeToDateBounds(range, FIXED_TODAY, startOffset);

        for (let delta = -3; delta <= 130; delta += 1) {
          const sinceIdx = todayIdx - delta;
          const sinceStr = shanghaiDayIndexToDateStr(sinceIdx);
          // 用上海当日 00:00:00 和 23:59:59.999 两个极端时间戳测试 SQL 边界
          const startTs = shanghaiDayStartUtc(sinceIdx);
          const endTs = new Date(shanghaiNextDayStartUtc(sinceIdx).getTime() - 1);

          for (const ts of [startTs, endTs]) {
            const derived = computeVacantDays({
              leaseState: 'VACANT',
              vacantSince: ts,
              now: FIXED_TODAY,
              startOffset,
            })!;
            const expectedMatch = derived >= range.min && (range.max === null || derived <= range.max);

            const sqlTsMatch =
              (bounds.maxVacantSinceExclusiveUtc === null || ts.getTime() < bounds.maxVacantSinceExclusiveUtc.getTime()) &&
              (bounds.minVacantSinceInclusiveUtc === null || ts.getTime() >= bounds.minVacantSinceInclusiveUtc.getTime());

            const sqlDateMatch =
              (bounds.maxVacantSinceDateStr === null || sinceStr <= bounds.maxVacantSinceDateStr) &&
              (bounds.minVacantSinceDateStr === null || sinceStr >= bounds.minVacantSinceDateStr);

            expect(
              sqlTsMatch,
              `时间戳 SQL 判定与推导值不一致: filter=${JSON.stringify(filter)}, offset=${startOffset}, delta=${delta}, ts=${ts.toISOString()}, derived=${derived}`,
            ).toBe(expectedMatch);
            expect(
              sqlDateMatch,
              `DATE SQL 判定与推导值不一致: filter=${JSON.stringify(filter)}, offset=${startOffset}, delta=${delta}, since=${sinceStr}, derived=${derived}`,
            ).toBe(expectedMatch);
          }
        }
      }
    }
  });

  it('矛盾或非法区间标记为 impossible，未传参返回 null', () => {
    expect(resolveVacantDaysFilterRange({})).toBeNull();
    expect(resolveVacantDaysFilterRange({ minVacantDays: '', maxVacantDays: '' })).toBeNull();
    expect(resolveVacantDaysFilterRange({ minVacantDays: '20', maxVacantDays: '10' })?.impossible).toBe(true);
    expect(resolveVacantDaysFilterRange({ maxVacantDays: '-1' })?.impossible).toBe(true);
    expect(resolveVacantDaysFilterRange({ vacantDaysRange: 'unknown' })?.impossible).toBe(true);
  });
});

/**
 * 空置期（vacantDays）读取时推导纯函数与筛选边界工具。
 *
 * 全房通对照依据：`docs/qft-replica/acceptance/batch3-vacant-days.md`
 * （验收表 R-27、gaps.md G-M12、FD-07、样本 S-7、raw2:24 更多筛选选项）。
 *
 * 历史上的 `rooms.vacant_days` 是落库静态整数，没有定时任务维护，空置多日后仍停留在旧值。
 * 本模块提供统一纯函数，在所有列表、房态图、详情、统计、导出、仪表盘读取处实时推导空置期，
 * 并将「空置时间」筛选边界换算为与本函数同口径的上海日历日区间，供数据库层 SQL 下推。
 */

const DAY_MS = 86_400_000;
const SHANGHAI_UTC_OFFSET_MS = 8 * 3_600_000;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const shanghaiCalendarFormatter = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/**
 * 空置期起算口径偏移（单位：天）。
 *
 * 【待与全房通核对】（gaps.md G-M12 / FD-07）：
 * - 内部约定 `0`：空置期 = 今天（上海日历日） − 空置起点（上海日历日），退房当天为 0。
 * - 若全房通实测退房当天显示 1，只需将本常量改为 `1` 并同步更新测试期望，所有读取与筛选自动联动。
 */
export const VACANT_DAYS_START_OFFSET = 0;

/**
 * 冻结 / 配置期间是否暂停累计空置期。
 *
 * 【待与全房通核对】（gaps.md G-M12）：
 * - 内部约定 `false`：不暂停，冻结期仍计入空置天数。
 * - 若全房通实测冻结期间暂停计数，将本常量改为 `true`，`computeVacantDays` 会自动扣除与空置期重叠的冻结天数。
 */
export const VACANT_DAYS_PAUSE_DURING_FROZEN = false;

/**
 * 房态图卡片超长空置展示上限（验收表 R-27 / qft-spec.md:127）。
 * 超过 99 天时卡片显示「99+」，表格列仍显示精确天数。
 */
export const VACANT_DAYS_CARD_CAP = 99;

export type VacantLeaseState = 'VACANT' | 'RESERVED' | 'LEASED' | 'EXPIRED';

/** 待与全房通核对：已定和已到期缺少天数样本，暂显示占位。 */
export const VACANT_DAYS_DISPLAY_POLICY = { counting: 'VACANT', zero: 'LEASED' } as const;

/** 待与全房通核对：空置时间只筛明确空置房，独立于「未租」筛选。 */
export const VACANT_DAYS_FILTER_STATE = 'VACANT';

export interface VacantFrozenRange {
  start: Date | string;
  end?: Date | string | null;
}

export interface ComputeVacantDaysInput {
  leaseState: VacantLeaseState | string;
  vacantSince: Date | string | null | undefined;
  frozenRanges?: ReadonlyArray<VacantFrozenRange> | null;
  now?: Date | string;
  /** 可选覆盖（默认读取 `VACANT_DAYS_START_OFFSET`），便于实测口径切换与单测验证。 */
  startOffset?: number;
  /** 可选覆盖（默认读取 `VACANT_DAYS_PAUSE_DURING_FROZEN`），便于实测口径切换与单测验证。 */
  pauseDuringFrozen?: boolean;
}

/**
 * 更多筛选「空置时间」预设区间（raw2:24）。
 *
 * 约定：`31_50` 为 `[31, 50]`，`50_plus` 为 `>= 51`（与 `31_50` 互不重叠；
 * 50 归属哪一档待与全房通核对）。
 */
export const VACANT_DAYS_RANGE_PRESETS = {
  '0_7': { label: '0-7天', min: 0, max: 7 },
  '8_15': { label: '8-15天', min: 8, max: 15 },
  '16_20': { label: '16-20天', min: 16, max: 20 },
  '21_30': { label: '21-30天', min: 21, max: 30 },
  '31_50': { label: '31-50天', min: 31, max: 50 },
  '50_plus': { label: '50天以上', min: 51, max: null },
} as const;

export type VacantDaysRangePresetKey = keyof typeof VACANT_DAYS_RANGE_PRESETS;

export interface VacantDaysNumericRange {
  /** 下限（含），非负整数。 */
  min: number;
  /** 上限（含），null 表示无上限。 */
  max: number | null;
  /** 是否为矛盾区间（如 min > max），矛盾时直接返回空集。 */
  impossible: boolean;
}

export interface VacantDaysDateBounds {
  /** 矛盾区间（恒不命中）。 */
  impossible: boolean;
  /**
   * 空置起点上界（上海日历日，含当天）：`vacantSince <= maxVacantSinceDateStr`。
   * `min === 0` 时无上界（为 `null`），因为未来日期夹紧为 0 天仍满足 `>= 0`。
   */
  maxVacantSinceDateStr: string | null;
  /**
   * 空置起点上界对应的 UTC 排他时间戳：`timestamp < maxVacantSinceExclusiveUtc`
   * 等价于 `shanghaiDate(timestamp) <= maxVacantSinceDateStr`。
   */
  maxVacantSinceExclusiveUtc: Date | null;
  /**
   * 空置起点上界对应的 Prisma `@db.Date`（UTC 零点）：`dateColumn <= maxVacantSinceUtcDate`。
   */
  maxVacantSinceUtcDate: Date | null;
  /**
   * 空置起点下界（上海日历日，含当天）：`vacantSince >= minVacantSinceDateStr`。
   * `max === null` 时无下界（为 `null`）。
   */
  minVacantSinceDateStr: string | null;
  /**
   * 空置起点下界对应的 UTC 包含时间戳：`timestamp >= minVacantSinceInclusiveUtc`
   * 等价于 `shanghaiDate(timestamp) >= minVacantSinceDateStr`。
   */
  minVacantSinceInclusiveUtc: Date | null;
  /**
   * 空置起点下界对应的 Prisma `@db.Date`（UTC 零点）：`dateColumn >= minVacantSinceUtcDate`。
   */
  minVacantSinceUtcDate: Date | null;
}

/**
 * 将 Date 或日期字符串转换为 `Asia/Shanghai` 日历日序号（自 1970-01-01 起的整数天）。
 * - 纯日期字符串 `YYYY-MM-DD` 直接视为上海日历日。
 * - Date 对象或带时间/时区的 ISO 字符串按 `Asia/Shanghai` 提取年月日。
 */
export function toShanghaiDayIndex(input: Date | string | null | undefined): number | null {
  if (input == null) return null;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const dateOnly = DATE_ONLY_PATTERN.exec(trimmed);
    if (dateOnly) {
      const y = Number(dateOnly[1]);
      const m = Number(dateOnly[2]);
      const d = Number(dateOnly[3]);
      const probe = new Date(Date.UTC(y, m - 1, d));
      if (
        probe.getUTCFullYear() !== y ||
        probe.getUTCMonth() !== m - 1 ||
        probe.getUTCDate() !== d
      ) {
        return null;
      }
      return Math.floor(probe.getTime() / DAY_MS);
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return dateToShanghaiDayIndex(parsed);
  }
  if (!(input instanceof Date) || Number.isNaN(input.getTime())) return null;
  return dateToShanghaiDayIndex(input);
}

function dateToShanghaiDayIndex(date: Date): number {
  const parts = shanghaiCalendarFormatter.formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
  }
  return Math.floor(Date.UTC(year, month - 1, day) / DAY_MS);
}

/** 日历日序号转 `YYYY-MM-DD`。 */
export function shanghaiDayIndexToDateStr(dayIndex: number): string {
  const d = new Date(dayIndex * DAY_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 上海日历日 `YYYY-MM-DD` 对应 00:00:00+08:00 的 UTC Date。 */
export function shanghaiDayStartUtc(dayIndex: number): Date {
  return new Date(dayIndex * DAY_MS - SHANGHAI_UTC_OFFSET_MS);
}

/** 上海日历日次日 00:00:00+08:00 的 UTC Date（当日排他上界）。 */
export function shanghaiNextDayStartUtc(dayIndex: number): Date {
  return new Date((dayIndex + 1) * DAY_MS - SHANGHAI_UTC_OFFSET_MS);
}

/** 计算与 `[sinceIdx, nowIdx]` 重叠的冻结上海日历天数（合并重叠区间）。 */
function countOverlappingFrozenDays(
  sinceIdx: number,
  nowIdx: number,
  frozenRanges: ReadonlyArray<VacantFrozenRange>,
): number {
  if (nowIdx <= sinceIdx || frozenRanges.length === 0) return 0;
  const intervals: Array<[number, number]> = [];
  for (const range of frozenRanges) {
    const startIdx = toShanghaiDayIndex(range.start);
    if (startIdx === null) continue;
    const rawEndIdx = range.end == null ? nowIdx : toShanghaiDayIndex(range.end);
    if (rawEndIdx === null) continue;
    const clampedStart = Math.max(sinceIdx, startIdx);
    const clampedEnd = Math.min(nowIdx, rawEndIdx);
    if (clampedEnd > clampedStart) {
      intervals.push([clampedStart, clampedEnd]);
    }
  }
  if (intervals.length === 0) return 0;
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let total = 0;
  let [curStart, curEnd] = intervals[0];
  for (let i = 1; i < intervals.length; i += 1) {
    const [nextStart, nextEnd] = intervals[i];
    if (nextStart <= curEnd) {
      curEnd = Math.max(curEnd, nextEnd);
    } else {
      total += curEnd - curStart;
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  total += curEnd - curStart;
  return total;
}

/**
 * 读取时推导房间空置期（单位：天，按 `Asia/Shanghai` 日历日）。
 *
 * - 已租显示 0，待核对的已定、已到期显示占位。
 * - `VACANT` 房态但无法推导 `vacantSince`：返回 `null`（前端显示 `-`）。
 * - `VACANT` 房态且存在 `vacantSince`：
 *   `Math.max(0, (todayShanghaiDay - vacantSinceShanghaiDay) - frozenOverlap + startOffset)`。
 */
export function computeVacantDays(input: ComputeVacantDaysInput): number | null {
  if (input.leaseState === VACANT_DAYS_DISPLAY_POLICY.zero) return 0;
  if (input.leaseState !== VACANT_DAYS_DISPLAY_POLICY.counting) return null;
  const sinceIdx = toShanghaiDayIndex(input.vacantSince);
  if (sinceIdx === null) return null;
  const nowIdx = toShanghaiDayIndex(input.now ?? new Date());
  if (nowIdx === null) return null;

  const startOffset = input.startOffset ?? VACANT_DAYS_START_OFFSET;
  const pauseDuringFrozen = input.pauseDuringFrozen ?? VACANT_DAYS_PAUSE_DURING_FROZEN;
  const frozenDays =
    pauseDuringFrozen && input.frozenRanges && input.frozenRanges.length > 0
      ? countOverlappingFrozenDays(sinceIdx, nowIdx, input.frozenRanges)
      : 0;

  return Math.max(0, nowIdx - sinceIdx - frozenDays + startOffset);
}

/** 表格列展示文本：空置显示精确数字，已租显示 `0`，缺失起点显示 `-`。 */
export function formatVacantDaysTable(days: number | null): string {
  if (days === null) return '-';
  return String(days);
}

/** 房态图卡片展示文本：超过 `VACANT_DAYS_CARD_CAP`（99）显示 `99+`，缺失起点显示 `-`。 */
export function formatVacantDaysCard(days: number | null): string {
  if (days === null) return '-';
  if (days > VACANT_DAYS_CARD_CAP) return `${VACANT_DAYS_CARD_CAP}+`;
  return String(days);
}

const PRESET_ALIAS_MAP: Record<string, VacantDaysRangePresetKey> = {
  '0_7': '0_7',
  '0-7': '0_7',
  '8_15': '8_15',
  '8-15': '8_15',
  '16_20': '16_20',
  '16-20': '16_20',
  '21_30': '21_30',
  '21-30': '21_30',
  '31_50': '31_50',
  '31-50': '31_50',
  '50_plus': '50_plus',
  '50+': '50_plus',
  '51+': '50_plus',
};

/**
 * 解析「空置时间」筛选参数（支持 raw2 预设区间与自定义起止天数）。
 * 未指定任何有效空置筛选时返回 `null`。
 */
export function resolveVacantDaysFilterRange(params: {
  vacantDaysRange?: string | null;
  minVacantDays?: string | number | null;
  maxVacantDays?: string | number | null;
}): VacantDaysNumericRange | null {
  const rawPreset = params.vacantDaysRange?.trim() ?? '';
  if (rawPreset && rawPreset !== 'custom') {
    const presetKey = PRESET_ALIAS_MAP[rawPreset];
    if (!presetKey) {
      return { min: 0, max: null, impossible: true };
    }
    const preset = VACANT_DAYS_RANGE_PRESETS[presetKey];
    return { min: preset.min, max: preset.max, impossible: false };
  }

  const parseBound = (v: string | number | null | undefined): number | null => {
    if (v == null) return null;
    const text = String(v).trim();
    if (!text) return null;
    const num = Number(text);
    if (!Number.isFinite(num)) return null;
    return Math.floor(num);
  };

  const rawMin = parseBound(params.minVacantDays);
  const rawMax = parseBound(params.maxVacantDays);
  if (rawMin === null && rawMax === null) return null;

  if (rawMax !== null && rawMax < 0) {
    return { min: 0, max: rawMax, impossible: true };
  }
  const min = rawMin !== null ? Math.max(0, rawMin) : 0;
  const max = rawMax;
  if (max !== null && min > max) {
    return { min, max, impossible: true };
  }
  return { min, max, impossible: false };
}

/**
 * 将「空置天数区间 `[min, max]`」换算为与 `computeVacantDays` 严格等价的
 * `vacantSince` 上海日历日边界，供 PostgreSQL SQL 直接下推过滤。
 *
 * 等价推导（当 `VACANT_DAYS_PAUSE_DURING_FROZEN === false`）：
 * - `days = max(0, (today - since) + offset)`
 * - 当 `min > 0`：`days >= min` ⇔ `since <= today + offset - min`
 * - 当 `min === 0`：`days >= 0` 恒成立（无上界，含今天与未来日期）
 * - 当 `max !== null`（且 `max >= 0`）：`days <= max` ⇔ `since >= today + offset - max`
 */
export function vacantDaysRangeToDateBounds(
  range: VacantDaysNumericRange,
  now: Date | string = new Date(),
  startOffset: number = VACANT_DAYS_START_OFFSET,
): VacantDaysDateBounds {
  if (range.impossible) {
    return {
      impossible: true,
      maxVacantSinceDateStr: null,
      maxVacantSinceExclusiveUtc: null,
      maxVacantSinceUtcDate: null,
      minVacantSinceDateStr: null,
      minVacantSinceInclusiveUtc: null,
      minVacantSinceUtcDate: null,
    };
  }
  const todayIdx = toShanghaiDayIndex(now);
  if (todayIdx === null) {
    return {
      impossible: true,
      maxVacantSinceDateStr: null,
      maxVacantSinceExclusiveUtc: null,
      maxVacantSinceUtcDate: null,
      minVacantSinceDateStr: null,
      minVacantSinceInclusiveUtc: null,
      minVacantSinceUtcDate: null,
    };
  }

  const maxSinceIdx = range.min > 0 ? todayIdx + startOffset - range.min : null;
  const minSinceIdx = range.max !== null ? todayIdx + startOffset - range.max : null;

  return {
    impossible: false,
    maxVacantSinceDateStr: maxSinceIdx !== null ? shanghaiDayIndexToDateStr(maxSinceIdx) : null,
    maxVacantSinceExclusiveUtc: maxSinceIdx !== null ? shanghaiNextDayStartUtc(maxSinceIdx) : null,
    maxVacantSinceUtcDate: maxSinceIdx !== null ? new Date(maxSinceIdx * DAY_MS) : null,
    minVacantSinceDateStr: minSinceIdx !== null ? shanghaiDayIndexToDateStr(minSinceIdx) : null,
    minVacantSinceInclusiveUtc: minSinceIdx !== null ? shanghaiDayStartUtc(minSinceIdx) : null,
    minVacantSinceUtcDate: minSinceIdx !== null ? new Date(minSinceIdx * DAY_MS) : null,
  };
}

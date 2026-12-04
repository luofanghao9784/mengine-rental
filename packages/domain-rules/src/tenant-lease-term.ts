export type TenantLeaseTerm = { limitYear: number; limitMonth: number; limitDay: number };
const DAY_MS = 86_400_000;

function parseLeaseDate(iso: string): Date | null {
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? date : null;
}

function addMonthsClampedUtc(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}

export function deriveLeaseTermFromDates(startIso: string, endIso: string): TenantLeaseTerm {
  const start = parseLeaseDate(startIso);
  const end = parseLeaseDate(endIso);
  if (!start || !end || end < start) {
    return { limitYear: 0, limitMonth: 0, limitDay: 0 };
  }
  const endPlus1 = new Date(end.getTime() + DAY_MS);
  let totalMonths = (endPlus1.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    endPlus1.getUTCMonth() - start.getUTCMonth();
  let limitDay = endPlus1.getUTCDate() - start.getUTCDate();
  if (limitDay < 0) {
    totalMonths = Math.max(0, totalMonths - 1);
    const anchor = addMonthsClampedUtc(start, totalMonths);
    limitDay = Math.max(0, Math.round((endPlus1.getTime() - anchor.getTime()) / DAY_MS));
  }
  return { limitYear: Math.floor(totalMonths / 12), limitMonth: totalMonths % 12, limitDay };
}

/** 期限正算包含止日。无匹配与“只能从日期反推”不同，后者不能用作原期限快照。 */
export function matchSavedLeaseTerm(
  extras: unknown, startIso: string, endIso: string,
): TenantLeaseTerm | null {
  if (!extras || typeof extras !== 'object' || Array.isArray(extras)) return null;
  const start = parseLeaseDate(startIso);
  const end = parseLeaseDate(endIso);
  if (!start || !end || end < start) return null;
  const fields = extras as Record<string, unknown>;
  const raw = [fields.limitYear, fields.limitMonth, fields.limitDay];
  if (raw.every((part) => part == null)) return null;
  const parts = raw.map((part) => {
    if (part == null) return 0;
    if (typeof part === 'number' || (typeof part === 'string' && part.trim())) return Number(part);
    return NaN;
  });
  if (!parts.every((value) => Number.isSafeInteger(value) && value >= 0)) return null;
  const [limitYear, limitMonth, limitDay] = parts;
  const anchor = addMonthsClampedUtc(start, limitYear * 12 + limitMonth);
  return anchor.getTime() + (limitDay - 1) * DAY_MS === end.getTime()
    ? { limitYear, limitMonth, limitDay } : null;
}

/** 最终日期先验本次明确选择，再验已核实的库中快照，否则反推。
 * 未改选时，普通改起日保留正算三格，只有止日发生变化才需尝试恢复快照。 */
export function resolveEditedLeaseTerm({ start, end, saved, selected, forward }: {
  start: string;
  end: string;
  saved?: TenantLeaseTerm | null;
  selected?: unknown;
  forward?: { term: TenantLeaseTerm; previousEnd?: string };
}): { term: TenantLeaseTerm; source: 'selected' | 'saved' | 'forward' | 'derived' } {
  const selection = matchSavedLeaseTerm(selected, start, end);
  if (selection) return { term: selection, source: 'selected' };
  if (!selected && forward && forward.previousEnd === end) return { term: forward.term, source: 'forward' };
  const snapshot = matchSavedLeaseTerm(saved, start, end);
  if (snapshot) return { term: snapshot, source: 'saved' };
  // 正在逐格填期限（无 previousEnd）或暂时清空起日时保留输入，不作为吻合的选择提交。
  if (forward && (!selected || forward.previousEnd === undefined || !start)) {
    return { term: forward.term, source: 'forward' };
  }
  return { term: deriveLeaseTermFromDates(start, end), source: 'derived' };
}

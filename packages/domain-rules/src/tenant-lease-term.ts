export type TenantLeaseTerm = { limitYear: number; limitMonth: number; limitDay: number };
const DAY_MS = 86_400_000;

function addMonthsClampedUtc(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}

export function deriveLeaseTermFromDates(startIso: string, endIso: string): TenantLeaseTerm {
  const start = new Date(`${startIso}T00:00:00Z`);
  const end = new Date(`${endIso}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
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
  extras: Record<string, unknown> | null | undefined, startIso: string, endIso: string,
): TenantLeaseTerm | null {
  if (!extras || !startIso || !endIso || endIso < startIso) return null;
  const raw = [extras.limitYear, extras.limitMonth, extras.limitDay];
  if (raw.every((part) => part == null)) return null;
  const parts = raw.map((part) => {
    if (part == null) return 0;
    if (typeof part === 'number' || (typeof part === 'string' && part.trim())) return Number(part);
    return NaN;
  });
  if (!parts.every((value) => Number.isSafeInteger(value) && value >= 0)) return null;
  const [limitYear, limitMonth, limitDay] = parts;
  const anchor = addMonthsClampedUtc(new Date(`${startIso}T00:00:00Z`), limitYear * 12 + limitMonth);
  return anchor.getTime() + (limitDay - 1) * DAY_MS === Date.parse(`${endIso}T00:00:00Z`)
    ? { limitYear, limitMonth, limitDay } : null;
}

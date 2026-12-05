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

function inclusiveEndTime(start: Date, { limitYear, limitMonth, limitDay }: TenantLeaseTerm): number {
  return addMonthsClampedUtc(start, limitYear * 12 + limitMonth).getTime() + (limitDay - 1) * DAY_MS;
}

function endForInput(start: string, term: TenantLeaseTerm): string {
  const date = parseLeaseDate(start);
  // 全零只是逐格填写的中间态：与 calculateEndDateByTerm 一致，止日显示起日。
  if (!date || (term.limitYear === 0 && term.limitMonth === 0 && term.limitDay === 0)) return start;
  const end = new Date(inclusiveEndTime(date, term));
  return Number.isFinite(end.getTime()) ? end.toISOString().slice(0, 10) : '';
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
  const term = { limitYear, limitMonth, limitDay };
  return inclusiveEndTime(start, term) === end.getTime() ? term : null;
}

/** 给定权威起止日，只解释三格，不改写止日：吻合的选择 → 已核实快照 → 反推。 */
export function resolveSavedLeaseTerm({ start, end, saved, selected }: {
  start: string;
  end: string;
  saved?: TenantLeaseTerm | null;
  selected?: unknown;
}): { term: TenantLeaseTerm; source: 'selected' | 'saved' | 'derived' } {
  const selection = matchSavedLeaseTerm(selected, start, end);
  if (selection) return { term: selection, source: 'selected' };
  const snapshot = matchSavedLeaseTerm(saved, start, end);
  if (snapshot) return { term: snapshot, source: 'saved' };
  return { term: deriveLeaseTermFromDates(start, end), source: 'derived' };
}

type OpeningDates = { start: string; end?: string; extras?: unknown };
interface LeaseTermEditState {
  initialStart: string;
  initialEnd: string;
  saved: TenantLeaseTerm | null;
  start: string;
  end: string;
  term: TenantLeaseTerm;
  source: 'saved' | 'selected' | 'derived' | 'linked';
  selected: TenantLeaseTerm | null;
  landlordEnd: string | null; // null：未对齐；空串：已勾选，预检还没有返回日期。
}

export function openLeaseTermEdit({ start, end, extras }: OpeningDates): LeaseTermEditState {
  // 登记没有原合同；修改/完善的不可见端由调用方传空串，不能补填。
  const initialTerm = { limitYear: 1, limitMonth: 0, limitDay: 0 };
  const initialEnd = end ?? endForInput(start, initialTerm);
  const saved = matchSavedLeaseTerm(extras, start, initialEnd);
  return {
    initialStart: start, initialEnd, saved, start, end: initialEnd, selected: null, landlordEnd: null,
    term: end === undefined ? initialTerm : saved ?? deriveLeaseTermFromDates(start, end),
    source: end === undefined ? 'linked' : saved ? 'saved' : 'derived',
  };
}

export type LeaseTermEditEvent =
  | ({ type: 'open' } & OpeningDates)
  | { type: 'setTerm'; parts: Partial<TenantLeaseTerm> }
  | { type: 'setStart'; start: string }
  | { type: 'setEnd'; end: string }
  | { type: 'landlordEndChanged'; landlordEnd: string }
  | { type: 'alignLandlord'; landlordEnd: string | null };

function termAtDates(state: LeaseTermEditState, start: string, end: string): LeaseTermEditState {
  return { ...state, start, end, ...resolveSavedLeaseTerm({ start, end, saved: state.saved, selected: state.selected }) };
}

function keepAlignment(landlordEnd: string | null, end: string) {
  return !landlordEnd || landlordEnd === end ? landlordEnd : null;
}

export function reduceLeaseTermEdit(state: LeaseTermEditState, event: LeaseTermEditEvent): LeaseTermEditState {
  const canLink = Boolean(state.initialStart && state.initialEnd);
  switch (event.type) {
    case 'open':
      return openLeaseTermEdit(event);
    case 'setTerm': {
      const term = { ...state.term, ...event.parts };
      const end = endForInput(state.start, term);
      return { ...state, term, end, selected: term, source: 'selected', landlordEnd: keepAlignment(state.landlordEnd, end) };
    }
    case 'setEnd': {
      const next = { ...state, end: event.end, landlordEnd: keepAlignment(state.landlordEnd, event.end) };
      return canLink ? termAtDates(next, next.start, next.end) : next;
    }
    case 'landlordEndChanged':
    case 'alignLandlord': {
      if (event.type === 'landlordEndChanged' && state.landlordEnd === null) return state;
      const target = event.landlordEnd;
      const next = { ...state, landlordEnd: target };
      if (!canLink || !target || !state.start || target < state.start) return next;
      if (target === state.end && matchSavedLeaseTerm(state.term, state.start, target)) return next;
      return termAtDates(next, state.start, target);
    }
    case 'setStart': {
      const { start } = event;
      if (!canLink) return { ...state, start };
      if (state.landlordEnd && start && state.landlordEnd >= start) return termAtDates(state, start, state.landlordEnd);
      // 普通改起日只用、且保留当前三格。两端回到打开值才恢复快照（吻合的明确输入优先）。
      const end = endForInput(start, state.term);
      if (state.saved && start === state.initialStart && end === state.initialEnd) return termAtDates(state, start, end);
      return { ...state, start, end, source: 'linked' };
    }
  }
}

function sameTerm(left: TenantLeaseTerm, right: TenantLeaseTerm | null): boolean {
  return right !== null && left.limitYear === right.limitYear &&
    left.limitMonth === right.limitMonth && left.limitDay === right.limitDay;
}

export function leaseTermDatePatch(state: LeaseTermEditState) {
  const { initialStart, initialEnd, start, end, saved, term, selected } = state;
  const patch: { leaseStarttime?: string; leaseEndtime?: string; selectedLeaseTerm?: TenantLeaseTerm } = {};
  if (initialStart && start && start !== initialStart) patch.leaseStarttime = start;
  if (initialEnd && end && end !== initialEnd) patch.leaseEndtime = end;
  // 日期未变不能单写期限；受限端也不能随选择重传。
  if ((!patch.leaseStarttime && !patch.leaseEndtime) || !initialStart || !initialEnd) return patch;
  const fallback = resolveSavedLeaseTerm({ start, end, saved });
  if ((sameTerm(term, selected) || !sameTerm(term, fallback.term)) && matchSavedLeaseTerm(term, start, end)) {
    return { leaseStarttime: start, leaseEndtime: end, selectedLeaseTerm: term };
  }
  return patch;
}

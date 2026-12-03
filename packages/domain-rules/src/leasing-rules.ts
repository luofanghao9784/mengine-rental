import Decimal from 'decimal.js';
import { toDecimal, toMoneyStr, type DecimalInput } from './money';

export interface IdCardParseResult {
  valid: boolean;
  checksumValid: boolean;
  format: '18' | '15' | null;
  birthDate: string | null;
  sex: 'MALE' | 'FEMALE' | null;
  age: number | null;
  error?: string;
}

const ID_CARD_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2] as const;
const ID_CARD_CHECKSUMS = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'] as const;

function parseIsoDateStrict(iso: string): { year: number; month: number; day: number; date: Date } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, date: d };
}

function formatUtcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDaysIso(iso: string, days: number): string {
  const parsed = parseIsoDateStrict(iso);
  if (!parsed) throw new Error(`Invalid ISO date: ${iso}`);
  return formatUtcDate(new Date(parsed.date.getTime() + days * 86_400_000));
}

function addMonthsClampedUtc(date: Date, months: number): Date {
  const targetYear = date.getUTCFullYear();
  const targetMonthIndex = date.getUTCMonth() + months;
  const desiredDay = date.getUTCDate();
  const firstOfMonth = new Date(Date.UTC(targetYear, targetMonthIndex, 1));
  const lastDayOfMonth = new Date(
    Date.UTC(firstOfMonth.getUTCFullYear(), firstOfMonth.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(
      firstOfMonth.getUTCFullYear(),
      firstOfMonth.getUTCMonth(),
      Math.min(desiredDay, lastDayOfMonth),
    ),
  );
}

function computeCalendarAge(birthYear: number, birthMonth: number, birthDay: number, refIso: string): number {
  const ref = parseIsoDateStrict(refIso);
  if (!ref) throw new Error(`Invalid referenceDate: ${refIso}`);
  let age = ref.year - birthYear;
  if (ref.month < birthMonth || (ref.month === birthMonth && ref.day < birthDay)) {
    age -= 1;
  }
  return age;
}

export function parseChineseIdCard(
  idCard: string,
  options?: { referenceDate?: string; strictChecksum?: boolean },
): IdCardParseResult {
  const clean = idCard.trim().toUpperCase();
  const referenceDate = options?.referenceDate ?? new Date().toISOString().slice(0, 10);
  if (!parseIsoDateStrict(referenceDate)) {
    throw new Error(`Invalid referenceDate: ${referenceDate}`);
  }
  const strictChecksum = options?.strictChecksum ?? true;

  if (/^\d{17}[\dX]$/.test(clean)) {
    const yearStr = clean.slice(6, 10);
    const monthStr = clean.slice(10, 12);
    const dayStr = clean.slice(12, 14);
    const birthIso = `${yearStr}-${monthStr}-${dayStr}`;
    const birthParsed = parseIsoDateStrict(birthIso);
    if (!birthParsed) {
      return {
        valid: false,
        checksumValid: false,
        format: '18',
        birthDate: null,
        sex: null,
        age: null,
        error: '身份证出生日期无效',
      };
    }

    let sum = 0;
    for (let i = 0; i < 17; i += 1) {
      sum += Number(clean[i]) * ID_CARD_WEIGHTS[i];
    }
    const expectedCheck = ID_CARD_CHECKSUMS[sum % 11];
    const checksumValid = clean[17] === expectedCheck;
    const sex: 'MALE' | 'FEMALE' = Number(clean[16]) % 2 === 1 ? 'MALE' : 'FEMALE';

    if (birthIso > referenceDate) {
      return {
        valid: false,
        checksumValid,
        format: '18',
        birthDate: birthIso,
        sex,
        age: null,
        error: '身份证出生日期不能晚于当前日期',
      };
    }

    if (strictChecksum && !checksumValid) {
      return {
        valid: false,
        checksumValid: false,
        format: '18',
        birthDate: birthIso,
        sex,
        age: computeCalendarAge(birthParsed.year, birthParsed.month, birthParsed.day, referenceDate),
        error: '身份证校验位不正确',
      };
    }

    const age = computeCalendarAge(birthParsed.year, birthParsed.month, birthParsed.day, referenceDate);
    return {
      valid: true,
      checksumValid,
      format: '18',
      birthDate: birthIso,
      sex,
      age,
    };
  }

  if (/^\d{15}$/.test(clean)) {
    const yearStr = `19${clean.slice(6, 8)}`;
    const monthStr = clean.slice(8, 10);
    const dayStr = clean.slice(10, 12);
    const birthIso = `${yearStr}-${monthStr}-${dayStr}`;
    const birthParsed = parseIsoDateStrict(birthIso);
    if (!birthParsed) {
      return {
        valid: false,
        checksumValid: false,
        format: '15',
        birthDate: null,
        sex: null,
        age: null,
        error: '15位身份证出生日期无效',
      };
    }
    const sex: 'MALE' | 'FEMALE' = Number(clean[14]) % 2 === 1 ? 'MALE' : 'FEMALE';
    if (birthIso > referenceDate) {
      return {
        valid: false,
        checksumValid: true,
        format: '15',
        birthDate: birthIso,
        sex,
        age: null,
        error: '身份证出生日期不能晚于当前日期',
      };
    }
    const age = computeCalendarAge(birthParsed.year, birthParsed.month, birthParsed.day, referenceDate);
    return {
      valid: true,
      checksumValid: true,
      format: '15',
      birthDate: birthIso,
      sex,
      age,
    };
  }

  return {
    valid: false,
    checksumValid: false,
    format: null,
    birthDate: null,
    sex: null,
    age: null,
    error: '身份证号必须为15位或18位有效格式',
  };
}

export function validateTenantAgeLimit(input: {
  idCard: string;
  identityType?: string;
  tenantAgeLimitStatus: boolean;
  minAge?: number | null;
  maxAge?: number | null;
  referenceDate?: string;
}): { valid: boolean; age: number | null; sex: 'MALE' | 'FEMALE' | null; birthDate: string | null; reason?: string } {
  if (!input.tenantAgeLimitStatus) {
    const parsed = input.idCard?.trim()
      ? parseChineseIdCard(input.idCard, { referenceDate: input.referenceDate, strictChecksum: false })
      : null;
    return {
      valid: true,
      age: parsed?.age ?? null,
      sex: parsed?.sex ?? null,
      birthDate: parsed?.birthDate ?? null,
    };
  }

  if (input.identityType && input.identityType !== 'ID_CARD') {
    return { valid: true, age: null, sex: null, birthDate: null };
  }

  const parsed = parseChineseIdCard(input.idCard, { referenceDate: input.referenceDate, strictChecksum: true });
  if (!parsed.valid || parsed.age === null) {
    return {
      valid: false,
      age: parsed.age,
      sex: parsed.sex,
      birthDate: parsed.birthDate,
      reason: parsed.error || '身份证号校验未通过',
    };
  }

  if (input.minAge !== undefined && input.minAge !== null && parsed.age < input.minAge) {
    return {
      valid: false,
      age: parsed.age,
      sex: parsed.sex,
      birthDate: parsed.birthDate,
      reason: `租客年龄(${parsed.age}岁)低于最小限制(${input.minAge}岁)`,
    };
  }

  if (input.maxAge !== undefined && input.maxAge !== null && parsed.age > input.maxAge) {
    return {
      valid: false,
      age: parsed.age,
      sex: parsed.sex,
      birthDate: parsed.birthDate,
      reason: `租客年龄(${parsed.age}岁)超过最大限制(${input.maxAge}岁)`,
    };
  }

  return {
    valid: true,
    age: parsed.age,
    sex: parsed.sex,
    birthDate: parsed.birthDate,
  };
}

export function computeTotalVacancyDays(vacancyYear: number, vacancyMonth: number, vacancyDay: number): number {
  const y = Math.max(0, Math.floor(vacancyYear));
  const m = Math.max(0, Math.floor(vacancyMonth));
  const d = Math.max(0, Math.floor(vacancyDay));
  return 360 * y + 30 * m + d;
}

/**
 * QFT 1:1 annual rent-free split formula (`freeRentType === 2`):
 * Divides total vacancy days across `contractYear` years, placing remainder on the final year.
 */
export function defaultcomputedRentFree(input: {
  freeRentType: 0 | 1 | 2 | 3 | 4 | 5;
  contractYear: number;
  vacancyYear: number;
  vacancyMonth: number;
  vacancyDay: number;
}): number[] {
  if (input.freeRentType !== 2 || input.contractYear <= 0) {
    return [];
  }
  const years = Math.floor(input.contractYear);
  const totalDays = computeTotalVacancyDays(input.vacancyYear, input.vacancyMonth, input.vacancyDay);
  const perYear = Math.floor(totalDays / years);
  const rem = totalDays % years;
  const result: number[] = [];
  for (let i = 0; i < years; i += 1) {
    result.push(i === years - 1 ? perYear + rem : perYear);
  }
  return result;
}

export interface EscalationYearRow {
  yearIndex: number;
  startDate: string;
  endDate: string;
  monthlyRent: string;
  escalationValue: string;
}

export function recalculateEscalationSchedule(input: {
  baseRent: DecimalInput;
  contractStart: string;
  contractYear: number;
  addType: 0 | 1 | 2 | 3;
  escalationValues?: number[];
  irregularRows?: Array<{ startDate: string; endDate: string; amount: DecimalInput }>;
  freeRentType?: number;
  externalPreFreeRentDays?: number;
  freeRentYear?: number;
  freeRentMonth?: number;
  freeRentDay?: number;
}): EscalationYearRow[] {
  const shiftDays =
    input.freeRentType === 4
      ? input.externalPreFreeRentDays !== undefined && input.externalPreFreeRentDays !== null
        ? Math.max(0, Math.floor(input.externalPreFreeRentDays))
        : computeTotalVacancyDays(input.freeRentYear ?? 0, input.freeRentMonth ?? 0, input.freeRentDay ?? 0)
      : 0;

  if (input.addType === 3) {
    const rows = input.irregularRows ?? [];
    return rows.map((row, idx) => ({
      yearIndex: idx + 1,
      startDate: shiftDays > 0 ? addDaysIso(row.startDate, shiftDays) : row.startDate,
      endDate: shiftDays > 0 ? addDaysIso(row.endDate, shiftDays) : row.endDate,
      monthlyRent: toMoneyStr(row.amount),
      escalationValue: '0.00',
    }));
  }

  const years = Math.max(1, Math.floor(input.contractYear));
  const baseStartParsed = parseIsoDateStrict(input.contractStart);
  if (!baseStartParsed) throw new Error(`Invalid contractStart: ${input.contractStart}`);

  const vals = input.escalationValues ?? [];
  const getYearDelta = (i: number): number => {
    if (i === 0) return 0;
    if (vals.length >= years) return vals[i] ?? 0;
    if (vals.length === years - 1) return vals[i - 1] ?? 0;
    return vals[i] ?? vals[i - 1] ?? 0;
  };

  const rows: EscalationYearRow[] = [];
  let prevRent = toDecimal(input.baseRent);

  for (let i = 0; i < years; i += 1) {
    const rawStart = addMonthsClampedUtc(baseStartParsed.date, i * 12);
    const rawNextStart = addMonthsClampedUtc(baseStartParsed.date, (i + 1) * 12);
    const rawEnd = new Date(rawNextStart.getTime() - 86_400_000);

    const startDate = shiftDays > 0 ? addDaysIso(formatUtcDate(rawStart), shiftDays) : formatUtcDate(rawStart);
    const endDate = shiftDays > 0 ? addDaysIso(formatUtcDate(rawEnd), shiftDays) : formatUtcDate(rawEnd);

    let currentRent = prevRent;
    let escValueStr = '0.00';

    if (i > 0) {
      const delta = getYearDelta(i);
      if (input.addType === 1) {
        currentRent = prevRent
          .mul(new Decimal(1).plus(new Decimal(delta).div(100)))
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        escValueStr = new Decimal(delta).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
      } else if (input.addType === 2) {
        currentRent = prevRent.plus(new Decimal(delta)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        escValueStr = new Decimal(delta).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
      }
    }

    rows.push({
      yearIndex: i + 1,
      startDate,
      endDate,
      monthlyRent: toMoneyStr(currentRent),
      escalationValue: escValueStr,
    });
    prevRent = currentRent;
  }

  return rows;
}

export function validatePaymentMethodAgainstLeaseTerm(input: {
  costMethod: number;
  costMoney: DecimalInput;
  limitYear: number;
  limitMonth: number;
  limitDay: number;
}): { valid: boolean; leaseMonths: number; requiredMonths: number; message?: string } {
  const leaseMonths =
    Math.max(0, input.limitYear) * 12 + Math.max(0, input.limitMonth) + Math.max(0, input.limitDay) / 30;
  const amount = toDecimal(input.costMoney);

  if (amount.gt(0) && input.costMethod > 3) {
    const requiredMonths = input.costMethod - 3;
    if (requiredMonths > leaseMonths) {
      return {
        valid: false,
        leaseMonths,
        requiredMonths,
        message: '其他费的缴费方式不能大于租赁期限！',
      };
    }
    return { valid: true, leaseMonths, requiredMonths };
  }

  return { valid: true, leaseMonths, requiredMonths: 0 };
}

export function alignLandlordEndDate(input: {
  leaseStarttime: string;
  leaseEndtime: string;
  hostingEndTime?: string | null;
  alignToLandlord?: boolean;
}): { valid: boolean; alignedEndDate: string; wasAligned: boolean; message?: string } {
  if (!input.hostingEndTime) {
    return {
      valid: input.leaseEndtime >= input.leaseStarttime,
      alignedEndDate: input.leaseEndtime,
      wasAligned: false,
      message: input.leaseEndtime < input.leaseStarttime ? '租客合同结束时间不能早于开始时间' : undefined,
    };
  }

  if (input.hostingEndTime < input.leaseStarttime) {
    return {
      valid: false,
      alignedEndDate: input.hostingEndTime,
      wasAligned: false,
      message: '房东托管到期时间不能早于租客合同开始时间',
    };
  }

  if (input.alignToLandlord) {
    return {
      valid: true,
      alignedEndDate: input.hostingEndTime,
      wasAligned: input.leaseEndtime !== input.hostingEndTime,
    };
  }

  if (input.leaseEndtime > input.hostingEndTime) {
    return {
      valid: false,
      alignedEndDate: input.hostingEndTime,
      wasAligned: false,
      message: '租客合同结束时间不能晚于房东托管到期时间',
    };
  }

  return {
    valid: true,
    alignedEndDate: input.leaseEndtime,
    wasAligned: false,
  };
}

export type AdvanceTimingType = 'ADVANCE' | 'POSTPONE' | 'FIXED';

export interface OtherFeePreviewInput {
  costName: string;
  costMethod: number;
  costMoney: DecimalInput;
}

export interface BillStageDetail {
  payCount: number;
  yearIndex: number;
  startDate: string;
  endDate: string;
  dueDate: string;
  grossRent: string;
  freeRentDays: number;
  freeRentDeduction: string;
  repairDeduction: string;
  depositAmount: string;
  otherFeeAdd: string;
  otherFeeDeduct: string;
  earnestDeduction: string;
  couponDeduction: string;
  netPayableOrReceivable: string;
}

function computeDueDate(
  stageStartIso: string,
  beforePostpone: AdvanceTimingType,
  advanceDay: number,
  fixedDay?: number | null,
): string {
  const parsed = parseIsoDateStrict(stageStartIso);
  if (!parsed) throw new Error(`Invalid stageStartIso: ${stageStartIso}`);

  if (beforePostpone === 'FIXED') {
    const desiredDay = fixedDay && fixedDay >= 1 ? Math.min(31, fixedDay) : parsed.day;
    const lastDay = new Date(Date.UTC(parsed.year, parsed.month, 0)).getUTCDate();
    const clampedDay = Math.min(desiredDay, lastDay);
    return formatUtcDate(new Date(Date.UTC(parsed.year, parsed.month - 1, clampedDay)));
  }

  const delta = Math.max(0, Math.floor(advanceDay));
  return beforePostpone === 'POSTPONE'
    ? addDaysIso(stageStartIso, delta)
    : addDaysIso(stageStartIso, -delta);
}

function computeMonthsEquivalent(startDate: Date, endDate: Date): Decimal {
  if (endDate < startDate) return new Decimal(0);
  let wholeMonths = 0;
  let cursor = startDate;
  while (wholeMonths < 1200) {
    const next = addMonthsClampedUtc(startDate, wholeMonths + 1);
    const periodEnd = new Date(next.getTime() - 86_400_000);
    if (periodEnd <= endDate) {
      wholeMonths += 1;
      cursor = next;
    } else {
      break;
    }
  }
  const remDays =
    cursor <= endDate ? Math.round((endDate.getTime() - cursor.getTime()) / 86_400_000) + 1 : 0;
  return new Decimal(wholeMonths).plus(new Decimal(remDays).div(30));
}

function computeCalendarYearsSpan(startIso: string, endIso: string): number {
  const start = parseIsoDateStrict(startIso)!;
  const end = parseIsoDateStrict(endIso)!;
  if (end.date <= start.date) return 1;
  let years = 1;
  while (years < 100) {
    const nextYearStart = addMonthsClampedUtc(start.date, years * 12);
    if (nextYearStart > end.date) break;
    years += 1;
  }
  return years;
}

function resolveEffectiveMonthlyBase(
  rawPrice: Decimal,
  priceUnit: 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY',
  insideAreaSqm?: DecimalInput | null,
): Decimal {
  if (priceUnit === 'PER_SQM_MONTH' && insideAreaSqm != null) {
    return rawPrice.mul(toDecimal(insideAreaSqm));
  }
  if (priceUnit === 'PER_HALF_MONTH') {
    return rawPrice.mul(2);
  }
  if (priceUnit === 'PER_DAY') {
    return rawPrice.mul(30);
  }
  return rawPrice;
}

function computeSliceGross(
  sliceDays: number,
  sliceMonthsEquivalent: Decimal,
  sliceMonthlyRent: Decimal,
  priceUnit: 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY',
  rawPrice: Decimal,
  addType: 0 | 1 | 2 | 3,
): Decimal {
  if (priceUnit === 'PER_DAY') {
    if (addType === 0) {
      return rawPrice.mul(sliceDays);
    }
    return sliceMonthlyRent.div(30).mul(sliceDays);
  }
  return sliceMonthlyRent.mul(sliceMonthsEquivalent);
}

function splitPeriods(
  startIso: string,
  endIso: string,
  paymentMethod: number,
): Array<{ startDate: string; endDate: string; days: number; monthsEquivalent: Decimal }> {
  const start = parseIsoDateStrict(startIso);
  const end = parseIsoDateStrict(endIso);
  if (!start || !end || end.date < start.date) {
    throw new Error('Contract end date must be >= start date');
  }

  if (paymentMethod === 0) {
    const totalDays = Math.round((end.date.getTime() - start.date.getTime()) / 86_400_000) + 1;
    const monthsEq = computeMonthsEquivalent(start.date, end.date);
    return [{ startDate: startIso, endDate: endIso, days: totalDays, monthsEquivalent: monthsEq }];
  }

  const periods: Array<{ startDate: string; endDate: string; days: number; monthsEquivalent: Decimal }> = [];
  if (paymentMethod === 49 || paymentMethod === 50) {
    const stepDays = paymentMethod === 49 ? 15 : 1;
    let cursor = start.date;
    let guard = 0;
    while (cursor <= end.date && guard < 1500) {
      const candidateEnd = new Date(cursor.getTime() + (stepDays - 1) * 86_400_000);
      const actualEnd = candidateEnd > end.date ? end.date : candidateEnd;
      const days = Math.round((actualEnd.getTime() - cursor.getTime()) / 86_400_000) + 1;
      periods.push({
        startDate: formatUtcDate(cursor),
        endDate: formatUtcDate(actualEnd),
        days,
        monthsEquivalent: new Decimal(days).div(30),
      });
      cursor = new Date(actualEnd.getTime() + 86_400_000);
      guard += 1;
    }
    return periods;
  }

  const stepMonths = paymentMethod > 0 ? paymentMethod : 1;
  let periodIndex = 0;
  let cursor = start.date;
  while (cursor <= end.date && periodIndex < 600) {
    const nextCursor = addMonthsClampedUtc(start.date, (periodIndex + 1) * stepMonths);
    const candidateEnd = new Date(nextCursor.getTime() - 86_400_000);
    const actualEnd = candidateEnd > end.date ? end.date : candidateEnd;
    const days = Math.round((actualEnd.getTime() - cursor.getTime()) / 86_400_000) + 1;

    const monthsEq =
      actualEnd.getTime() === candidateEnd.getTime()
        ? new Decimal(stepMonths)
        : new Decimal(days).div(30);

    periods.push({
      startDate: formatUtcDate(cursor),
      endDate: formatUtcDate(actualEnd),
      days,
      monthsEquivalent: monthsEq,
    });

    periodIndex += 1;
    cursor = nextCursor;
  }

  return periods;
}

function computePeriodRent(params: {
  periodStartIso: string;
  periodEndIso: string;
  periodDays: number;
  periodMonthsEquivalent: Decimal;
  escalationRows: EscalationYearRow[];
  fallbackMonthlyBase: Decimal;
  priceUnit: 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY';
  rawPrice: Decimal;
  addType: 0 | 1 | 2 | 3;
}): { yearIndex: number; grossRent: Decimal } {
  if (params.escalationRows.length === 0) {
    return {
      yearIndex: 1,
      grossRent: computeSliceGross(
        params.periodDays,
        params.periodMonthsEquivalent,
        params.fallbackMonthlyBase,
        params.priceUnit,
        params.rawPrice,
        params.addType,
      ).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    };
  }

  const sortedRows = [...params.escalationRows].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const slices: Array<{ startDate: string; endDate: string; yearIndex: number; monthlyRent: Decimal }> = [];

  let cursorIso = params.periodStartIso;
  let guard = 0;
  while (cursorIso <= params.periodEndIso && guard < 500) {
    guard += 1;
    const matched = sortedRows.find((r) => r.endDate >= cursorIso && r.startDate <= params.periodEndIso);
    if (!matched) {
      slices.push({
        startDate: cursorIso,
        endDate: params.periodEndIso,
        yearIndex: 1,
        monthlyRent: params.fallbackMonthlyBase,
      });
      break;
    }
    if (matched.startDate > cursorIso) {
      const gapEnd = addDaysIso(matched.startDate, -1);
      slices.push({
        startDate: cursorIso,
        endDate: gapEnd < params.periodEndIso ? gapEnd : params.periodEndIso,
        yearIndex: 1,
        monthlyRent: params.fallbackMonthlyBase,
      });
      cursorIso = matched.startDate;
      continue;
    }
    const sliceEnd = matched.endDate < params.periodEndIso ? matched.endDate : params.periodEndIso;
    slices.push({
      startDate: cursorIso,
      endDate: sliceEnd,
      yearIndex: matched.yearIndex,
      monthlyRent: toDecimal(matched.monthlyRent),
    });
    cursorIso = addDaysIso(sliceEnd, 1);
  }

  if (
    slices.length === 1 &&
    slices[0].startDate === params.periodStartIso &&
    slices[0].endDate === params.periodEndIso
  ) {
    return {
      yearIndex: slices[0].yearIndex,
      grossRent: computeSliceGross(
        params.periodDays,
        params.periodMonthsEquivalent,
        slices[0].monthlyRent,
        params.priceUnit,
        params.rawPrice,
        params.addType,
      ).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    };
  }

  let totalGross = new Decimal(0);
  for (const slice of slices) {
    const sStart = parseIsoDateStrict(slice.startDate)!.date;
    const sEnd = parseIsoDateStrict(slice.endDate)!.date;
    const sDays = Math.round((sEnd.getTime() - sStart.getTime()) / 86_400_000) + 1;
    const sMonthsEq = computeMonthsEquivalent(sStart, sEnd);
    totalGross = totalGross.plus(
      computeSliceGross(
        sDays,
        sMonthsEq,
        slice.monthlyRent,
        params.priceUnit,
        params.rawPrice,
        params.addType,
      ),
    );
  }

  return {
    yearIndex: slices[0]?.yearIndex ?? 1,
    grossRent: totalGross.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
  };
}

function allocateAnnualAmountToStages(
  stageRanges: Array<{ startDate: string; endDate: string }>,
  contractStartIso: string,
  contractEndIso: string,
  annualAmount: Decimal,
): Decimal[] {
  const perStage = stageRanges.map(() => new Decimal(0));
  if (stageRanges.length === 0 || annualAmount.lte(0)) return perStage;

  const calendarYears = computeCalendarYearsSpan(contractStartIso, contractEndIso);
  const contractStartDate = parseIsoDateStrict(contractStartIso)!.date;

  for (let y = 1; y <= calendarYears; y += 1) {
    const yearStartIso = formatUtcDate(addMonthsClampedUtc(contractStartDate, (y - 1) * 12));
    let targetIdx = stageRanges.findIndex((s) => s.startDate <= yearStartIso && yearStartIso <= s.endDate);
    if (targetIdx === -1) {
      targetIdx = stageRanges.findIndex((s) => s.endDate >= yearStartIso);
    }
    if (targetIdx === -1) {
      targetIdx = stageRanges.length - 1;
    }
    perStage[targetIdx] = perStage[targetIdx].plus(annualAmount);
  }

  return perStage;
}

/** 整数 costMethod；纯整数字符串如 "1" 可解析；非整数（含 "1.0"）返回 null，正算与回推共用。 */
export function readFeeCostMethod(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isSafeInteger(raw)) return raw;
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

/** 从合同快照 JSON 解析其他费行；与 property-registration / contract 详情展示共用。 */
export function coerceStoredOtherFeeRows(
  raw: unknown,
): OtherFeePreviewInput[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const fees: OtherFeePreviewInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const costMethod = readFeeCostMethod(row.costMethod);
    if (costMethod === null) continue;
    fees.push({
      costName: typeof row.costName === 'string' ? row.costName : '',
      costMethod,
      costMoney: row.costMoney == null ? '0' : String(row.costMoney),
    });
  }
  return fees;
}

function assertPeriodsReachEnd(periods: Array<{ endDate: string }>, contractEnd: string) {
  const lastEnd = periods.at(-1)?.endDate;
  if (lastEnd && lastEnd < contractEnd) throw new Error(`账期未覆盖 ${addDaysIso(lastEnd, 1)} 至 ${contractEnd}`);
}

export function allocateFeesToStages(
  stageRanges: Array<{ startDate: string; endDate: string }>,
  feeRows: OtherFeePreviewInput[] | undefined,
  contractStartIso: string,
  contractEndIso: string,
  requireFullTerm = false,
): Decimal[] {
  const perStage = stageRanges.map(() => new Decimal(0));
  if (!feeRows || feeRows.length === 0 || stageRanges.length === 0) return perStage;

  for (const fee of feeRows) {
    const costMethod = readFeeCostMethod(fee.costMethod);
    const amount = toDecimal(fee.costMoney);
    if (costMethod == null || costMethod === 0 || amount.lte(0)) continue;

    if (costMethod === 1) {
      perStage[0] = perStage[0].plus(amount);
    } else if (costMethod === 2) {
      const targetIdx = stageRanges.length >= 2 ? 1 : 0;
      perStage[targetIdx] = perStage[targetIdx].plus(amount);
    } else if (costMethod === 3) {
      const annualPerStage = allocateAnnualAmountToStages(stageRanges, contractStartIso, contractEndIso, amount);
      for (let i = 0; i < perStage.length; i += 1) {
        perStage[i] = perStage[i].plus(annualPerStage[i]);
      }
    } else if (costMethod > 3) {
      const cycleMonths = costMethod - 3;
      const cycles = splitPeriods(contractStartIso, contractEndIso, cycleMonths);
      if (requireFullTerm) assertPeriodsReachEnd(cycles, contractEndIso);
      for (const cycle of cycles) {
        const cycleAmount = amount.mul(cycle.monthsEquivalent).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        let targetIdx = stageRanges.findIndex((s) => s.startDate <= cycle.startDate && cycle.startDate <= s.endDate);
        if (targetIdx === -1) {
          targetIdx = stageRanges.findIndex((s) => s.endDate >= cycle.startDate);
        }
        if (targetIdx === -1) {
          targetIdx = stageRanges.length - 1;
        }
        perStage[targetIdx] = perStage[targetIdx].plus(cycleAmount);
      }
    }
  }

  return perStage;
}

/** New writes store period gross rent on ContractRentStage.stageAmount. Legacy rows stored the bill net. */
export const LANDLORD_RENT_STAGE_AMOUNT_KIND_GROSS = 'GROSS';

export interface LandlordPayableAdjustmentTerms {
  hostingStartTime: string;
  hostingEndTime: string;
  depositMoney?: DecimalInput | null;
  extendType?: number | null;
  extendRepairAmount?: DecimalInput | null;
  coverWithdraw?: OtherFeePreviewInput[];
  withdraw?: OtherFeePreviewInput[];
  freeRentType?: number | null;
  externalPreFreeRentDays?: number | null;
  freeRentYear?: number;
  freeRentMonth?: number;
  freeRentDay?: number;
}

/** Same pre-free shift preview uses before allocating annual repair and other fees. */
export function resolveLandlordPayableAllocationWindow(input: {
  hostingStartTime: string;
  hostingEndTime: string;
  freeRentType?: number | null;
  externalPreFreeRentDays?: number | null;
  freeRentYear?: number;
  freeRentMonth?: number;
  freeRentDay?: number;
}): { allocationStart: string; allocationEnd: string; preFreeShiftDays: number } {
  const freeRentType = input.freeRentType ?? 0;
  const preFreeShiftDays =
    freeRentType === 4
      ? input.externalPreFreeRentDays !== undefined && input.externalPreFreeRentDays !== null
        ? Math.max(0, Math.floor(Number(input.externalPreFreeRentDays)))
        : computeTotalVacancyDays(input.freeRentYear ?? 0, input.freeRentMonth ?? 0, input.freeRentDay ?? 0)
      : 0;
  const allocationStart =
    preFreeShiftDays > 0 ? addDaysIso(input.hostingStartTime, preFreeShiftDays) : input.hostingStartTime;
  const allocationEnd =
    preFreeShiftDays > 0 ? addDaysIso(input.hostingEndTime, preFreeShiftDays) : input.hostingEndTime;
  return { allocationStart, allocationEnd, preFreeShiftDays };
}

export interface LandlordStagePayableAdjustment {
  depositAmount: string;
  repairDeduction: string;
  otherFeeAdd: string;
  otherFeeDeduct: string;
}

/** Deposit, repair, and other add/deduct embedded in a stage net. Shared by preview and legacy inverse. */
export function landlordPayableStageAdjustments(
  stages: Array<{ payCount: number; startDate: string; endDate: string }>,
  terms: LandlordPayableAdjustmentTerms,
): LandlordStagePayableAdjustment[] {
  const { allocationStart, allocationEnd } = resolveLandlordPayableAllocationWindow(terms);
  const depositDecimal = toDecimal(terms.depositMoney ?? '0');
  const repairAmt = toDecimal(terms.extendRepairAmount ?? '0');
  const stageRanges = stages.map((row) => ({
    startDate: row.startDate,
    endDate: row.endDate,
    yearIndex: 1,
  }));
  const coverPerStage = allocateFeesToStages(stageRanges, terms.coverWithdraw, allocationStart, allocationEnd);
  const withdrawPerStage = allocateFeesToStages(stageRanges, terms.withdraw, allocationStart, allocationEnd);
  const repairPerStage =
    terms.extendType === 5
      ? allocateAnnualAmountToStages(stageRanges, allocationStart, allocationEnd, repairAmt)
      : stageRanges.map(() => new Decimal(0));
  return stages.map((row, idx) => {
    const isFirst = row.payCount === 1;
    let repair = new Decimal(0);
    if (terms.extendType === 3 && isFirst) repair = repairAmt;
    else if (terms.extendType === 5) repair = repairPerStage[idx] ?? new Decimal(0);
    return {
      depositAmount: toMoneyStr(isFirst ? depositDecimal : 0),
      repairDeduction: toMoneyStr(repair),
      otherFeeAdd: toMoneyStr(coverPerStage[idx] ?? 0),
      otherFeeDeduct: toMoneyStr(withdrawPerStage[idx] ?? 0),
    };
  });
}

/** Strict inverse of net = max(0, gross - free + deposit + otherAdd - repair - otherDeduct) when net was not clamped. */
export function grossRentFromLegacyNetPayable(input: {
  netPayableOrReceivable: DecimalInput;
  depositAmount?: DecimalInput;
  repairDeduction?: DecimalInput;
  otherFeeAdd?: DecimalInput;
  otherFeeDeduct?: DecimalInput;
  freeRentDeduction?: DecimalInput;
}): string {
  const gross = toDecimal(input.netPayableOrReceivable)
    .minus(toDecimal(input.depositAmount ?? 0))
    .minus(toDecimal(input.otherFeeAdd ?? 0))
    .plus(toDecimal(input.repairDeduction ?? 0))
    .plus(toDecimal(input.otherFeeDeduct ?? 0))
    .plus(toDecimal(input.freeRentDeduction ?? 0));
  return toMoneyStr(Decimal.max(0, gross));
}

/** Forward half of the same identity used by preview stage nets (before the zero clamp). */
export function netPayableFromGrossRent(input: {
  grossRent: DecimalInput;
  depositAmount?: DecimalInput;
  repairDeduction?: DecimalInput;
  otherFeeAdd?: DecimalInput;
  otherFeeDeduct?: DecimalInput;
  freeRentDeduction?: DecimalInput;
}): string {
  const net = toDecimal(input.grossRent)
    .minus(toDecimal(input.freeRentDeduction ?? 0))
    .plus(toDecimal(input.depositAmount ?? 0))
    .plus(toDecimal(input.otherFeeAdd ?? 0))
    .minus(toDecimal(input.repairDeduction ?? 0))
    .minus(toDecimal(input.otherFeeDeduct ?? 0));
  return toMoneyStr(Decimal.max(0, net));
}

/**
 * Display gross rent.
 * Marked GROSS rows are returned as stored.
 * Unmarked rows are treated as legacy nets only when forward(stored) does not reproduce the bill
 * and forward(inverse(stored)) does. Equality of bill and stageAmount alone is not enough.
 */
export function resolveDisplayedLandlordStageRent(input: {
  storedStageAmount: DecimalInput;
  rentStageAmountKind?: string | null;
  billNetAmount?: DecimalInput | null;
  depositAmount?: DecimalInput;
  repairDeduction?: DecimalInput;
  otherFeeAdd?: DecimalInput;
  otherFeeDeduct?: DecimalInput;
  freeRentDeduction?: DecimalInput;
}): string {
  const stored = toMoneyStr(input.storedStageAmount);
  if (input.rentStageAmountKind === LANDLORD_RENT_STAGE_AMOUNT_KIND_GROSS) return stored;
  if (input.billNetAmount == null || String(input.billNetAmount).trim() === '') return stored;
  const components = {
    depositAmount: input.depositAmount,
    repairDeduction: input.repairDeduction,
    otherFeeAdd: input.otherFeeAdd,
    otherFeeDeduct: input.otherFeeDeduct,
    freeRentDeduction: input.freeRentDeduction,
  };
  const bill = toMoneyStr(input.billNetAmount);
  if (netPayableFromGrossRent({ grossRent: stored, ...components }) === bill) return stored;
  const inferred = grossRentFromLegacyNetPayable({ netPayableOrReceivable: stored, ...components });
  if (netPayableFromGrossRent({ grossRent: inferred, ...components }) === bill) return inferred;
  return stored;
}

export function displayLandlordRentStageAmounts(input: {
  rentStageAmountKind?: string | null;
  stages: Array<{ payCount: number; startDate: string; endDate: string; stageAmount: DecimalInput }>;
  billNetByPayCount?: ReadonlyMap<number, string> | null;
  terms: LandlordPayableAdjustmentTerms;
}): string[] {
  const adjustments = landlordPayableStageAdjustments(
    input.stages.map((stage) => ({
      payCount: stage.payCount,
      startDate: stage.startDate,
      endDate: stage.endDate,
    })),
    input.terms,
  );
  return input.stages.map((stage, idx) => {
    const adj = adjustments[idx]!;
    return resolveDisplayedLandlordStageRent({
      storedStageAmount: stage.stageAmount,
      rentStageAmountKind: input.rentStageAmountKind,
      billNetAmount: input.billNetByPayCount?.get(stage.payCount),
      depositAmount: adj.depositAmount,
      repairDeduction: adj.repairDeduction,
      otherFeeAdd: adj.otherFeeAdd,
      otherFeeDeduct: adj.otherFeeDeduct,
    });
  });
}

export interface LandlordBillPreviewInput {
  trustType: 'LEASED_FROM_LANDLORD' | 'SELF_OWNED';
  hostingStartTime: string;
  hostingEndTime: string;
  limitYear?: number;
  joePrice: DecimalInput;
  priceUnit?: 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY';
  insideAreaSqm?: DecimalInput | null;
  depositMoney?: DecimalInput;
  paymentMethod: number;
  beforePostpone?: AdvanceTimingType;
  advanceDay?: number;
  fixedDay?: number | null;
  freeRentType?: 0 | 1 | 2 | 3 | 4 | 5;
  freeRentYear?: number;
  freeRentMonth?: number;
  freeRentDay?: number;
  annualFreeRentDays?: number[];
  irregularFreeRentList?: Array<{ startDate: string; endDate: string; freeRentDays: number }>;
  externalPreFreeRentDays?: number;
  addType?: 0 | 1 | 2 | 3;
  escalationValues?: number[];
  irregularIncreaseList?: Array<{ startDate: string; endDate: string; amount: DecimalInput }>;
  extendType?: 1 | 2 | 3 | 4 | 5 | null;
  extendRepairAmount?: DecimalInput | null;
  coverWithdraw?: OtherFeePreviewInput[];
  withdraw?: OtherFeePreviewInput[];
  irregularPayList?: Array<{
    payCount: number;
    startDate: string;
    endDate: string;
    dueDate: string;
    freeRentDays?: number;
    stageAmount: DecimalInput;
  }>;
}

export interface LandlordBillPreviewResult {
  stages: BillStageDetail[];
  totalRent: string;
  totalDeposit: string;
  totalFreeRentDeduction: string;
  totalRepairDeduction: string;
  totalOtherAdd: string;
  totalOtherDeduct: string;
  totalPayable: string;
  postFreeRentDays?: number;
  postFreeRentEndDate?: string;
}

export function previewLandlordPayableBills(input: LandlordBillPreviewInput): LandlordBillPreviewResult {
  if (input.trustType === 'SELF_OWNED') {
    return {
      stages: [],
      totalRent: '0.00',
      totalDeposit: '0.00',
      totalFreeRentDeduction: '0.00',
      totalRepairDeduction: '0.00',
      totalOtherAdd: '0.00',
      totalOtherDeduct: '0.00',
      totalPayable: '0.00',
    };
  }

  const priceUnit = input.priceUnit ?? 'PER_MONTH';
  const rawPrice = toDecimal(input.joePrice);
  const effectiveMonthlyBase = resolveEffectiveMonthlyBase(rawPrice, priceUnit, input.insideAreaSqm);
  const addType = input.addType ?? 0;

  const freeRentType = input.freeRentType ?? 0;
  const startParsed = parseIsoDateStrict(input.hostingStartTime);
  const endParsed = parseIsoDateStrict(input.hostingEndTime);
  if (!startParsed || !endParsed || endParsed.date < startParsed.date) {
    throw new Error('hostingEndTime must be >= hostingStartTime');
  }

  const allocationWindow = resolveLandlordPayableAllocationWindow({
    hostingStartTime: input.hostingStartTime,
    hostingEndTime: input.hostingEndTime,
    freeRentType,
    externalPreFreeRentDays: input.externalPreFreeRentDays,
    freeRentYear: input.freeRentYear,
    freeRentMonth: input.freeRentMonth,
    freeRentDay: input.freeRentDay,
  });
  const preFreeShiftDays = allocationWindow.preFreeShiftDays;
  const effectiveStart = allocationWindow.allocationStart;
  const effectiveEnd = allocationWindow.allocationEnd;

  const postFreeDays =
    freeRentType === 5
      ? computeTotalVacancyDays(input.freeRentYear ?? 0, input.freeRentMonth ?? 0, input.freeRentDay ?? 0)
      : 0;
  const postFreeMeta =
    freeRentType === 5 && postFreeDays > 0
      ? {
          postFreeRentDays: postFreeDays,
          postFreeRentEndDate: addDaysIso(input.hostingEndTime, postFreeDays),
        }
      : {};

  const calendarYears = computeCalendarYearsSpan(effectiveStart, effectiveEnd);
  const escalationYears = Math.max(1, input.limitYear ?? 0, calendarYears);
  const freeRentYears = input.limitYear && input.limitYear > 0 ? input.limitYear : calendarYears;

  const escalationRows = recalculateEscalationSchedule({
    baseRent: effectiveMonthlyBase,
    contractStart: input.hostingStartTime,
    contractYear: escalationYears,
    addType,
    escalationValues: input.escalationValues,
    irregularRows: input.irregularIncreaseList,
    freeRentType,
    externalPreFreeRentDays: preFreeShiftDays,
    freeRentYear: input.freeRentYear,
    freeRentMonth: input.freeRentMonth,
    freeRentDay: input.freeRentDay,
  });

  const beforePostpone = input.beforePostpone ?? 'ADVANCE';
  const advanceDay = input.advanceDay ?? 5;

  const stages: BillStageDetail[] = [];

  if (input.paymentMethod === -1 && input.irregularPayList && input.irregularPayList.length > 0) {
    const irregularStages = [...input.irregularPayList].sort((a, b) => a.payCount - b.payCount);
    const stageRanges = irregularStages.map((row) => ({
      startDate: row.startDate,
      endDate: row.endDate,
      yearIndex: computeCalendarYearsSpan(effectiveStart, row.startDate),
    }));
    const payableAdjustments = landlordPayableStageAdjustments(irregularStages, {
      hostingStartTime: input.hostingStartTime,
      hostingEndTime: input.hostingEndTime,
      depositMoney: input.depositMoney,
      extendType: input.extendType,
      extendRepairAmount: input.extendRepairAmount,
      coverWithdraw: input.coverWithdraw,
      withdraw: input.withdraw,
      freeRentType,
      externalPreFreeRentDays: input.externalPreFreeRentDays,
      freeRentYear: input.freeRentYear,
      freeRentMonth: input.freeRentMonth,
      freeRentDay: input.freeRentDay,
    });

    let totalRent = new Decimal(0);
    let totalDeposit = new Decimal(0);
    let totalRepair = new Decimal(0);
    let totalOtherAdd = new Decimal(0);
    let totalOtherDeduct = new Decimal(0);
    let totalPayable = new Decimal(0);

    irregularStages.forEach((row, idx) => {
      const yearIndex = stageRanges[idx].yearIndex;
      const gross = toDecimal(row.stageAmount);
      const adj = payableAdjustments[idx]!;
      const dep = toDecimal(adj.depositAmount);
      const rep = toDecimal(adj.repairDeduction);
      const addFee = toDecimal(adj.otherFeeAdd);
      const dedFee = toDecimal(adj.otherFeeDeduct);
      const net = Decimal.max(0, gross.plus(dep).plus(addFee).minus(rep).minus(dedFee));

      totalRent = totalRent.plus(gross);
      totalDeposit = totalDeposit.plus(dep);
      totalRepair = totalRepair.plus(rep);
      totalOtherAdd = totalOtherAdd.plus(addFee);
      totalOtherDeduct = totalOtherDeduct.plus(dedFee);
      totalPayable = totalPayable.plus(net);

      stages.push({
        payCount: row.payCount,
        yearIndex,
        startDate: row.startDate,
        endDate: row.endDate,
        dueDate: row.dueDate,
        grossRent: toMoneyStr(gross),
        freeRentDays: row.freeRentDays ?? 0,
        freeRentDeduction: '0.00',
        repairDeduction: toMoneyStr(rep),
        depositAmount: toMoneyStr(dep),
        otherFeeAdd: toMoneyStr(addFee),
        otherFeeDeduct: toMoneyStr(dedFee),
        earnestDeduction: '0.00',
        couponDeduction: '0.00',
        netPayableOrReceivable: toMoneyStr(net),
      });
    });

    return {
      stages,
      totalRent: toMoneyStr(totalRent),
      totalDeposit: toMoneyStr(totalDeposit),
      totalFreeRentDeduction: '0.00',
      totalRepairDeduction: toMoneyStr(totalRepair),
      totalOtherAdd: toMoneyStr(totalOtherAdd),
      totalOtherDeduct: toMoneyStr(totalOtherDeduct),
      totalPayable: toMoneyStr(totalPayable),
      ...postFreeMeta,
    };
  }

  const periods = splitPeriods(effectiveStart, effectiveEnd, input.paymentMethod);
  const periodRents = periods.map((period) =>
    computePeriodRent({
      periodStartIso: period.startDate,
      periodEndIso: period.endDate,
      periodDays: period.days,
      periodMonthsEquivalent: period.monthsEquivalent,
      escalationRows,
      fallbackMonthlyBase: effectiveMonthlyBase,
      priceUnit,
      rawPrice,
      addType,
    }),
  );
  const payableAdjustments = landlordPayableStageAdjustments(
    periods.map((period, idx) => ({
      payCount: idx + 1,
      startDate: period.startDate,
      endDate: period.endDate,
    })),
    {
      hostingStartTime: input.hostingStartTime,
      hostingEndTime: input.hostingEndTime,
      depositMoney: input.depositMoney,
      extendType: input.extendType,
      extendRepairAmount: input.extendRepairAmount,
      coverWithdraw: input.coverWithdraw,
      withdraw: input.withdraw,
      freeRentType,
      externalPreFreeRentDays: input.externalPreFreeRentDays,
      freeRentYear: input.freeRentYear,
      freeRentMonth: input.freeRentMonth,
      freeRentDay: input.freeRentDay,
    },
  );

  // Compute remaining free-rent days bucket per year or total
  let firstStageFreeRemaining =
    freeRentType === 1
      ? computeTotalVacancyDays(input.freeRentYear ?? 0, input.freeRentMonth ?? 0, input.freeRentDay ?? 0)
      : 0;

  const annualSplit =
    freeRentType === 2
      ? input.annualFreeRentDays && input.annualFreeRentDays.length > 0
        ? [...input.annualFreeRentDays]
        : defaultcomputedRentFree({
            freeRentType: 2,
            contractYear: freeRentYears,
            vacancyYear: input.freeRentYear ?? 0,
            vacancyMonth: input.freeRentMonth ?? 0,
            vacancyDay: input.freeRentDay ?? 0,
          })
      : [];

  const annualFreeRemaining = new Map<number, number>();
  annualSplit.forEach((days, idx) => annualFreeRemaining.set(idx + 1, days));

  const irregularFreeRemaining =
    freeRentType === 3 && input.irregularFreeRentList
      ? input.irregularFreeRentList.map((irr) => ({
          startDate: irr.startDate,
          endDate: irr.endDate,
          remainingDays: Math.max(0, Math.floor(irr.freeRentDays)),
        }))
      : [];

  let totalRent = new Decimal(0);
  let totalDeposit = new Decimal(0);
  let totalFreeRentDeduction = new Decimal(0);
  let totalRepairDeduction = new Decimal(0);
  let totalOtherAdd = new Decimal(0);
  let totalOtherDeduct = new Decimal(0);
  let totalPayable = new Decimal(0);

  periods.forEach((period, idx) => {
    const { yearIndex, grossRent: gross } = periodRents[idx];

    let freeDays = 0;
    if (freeRentType === 1 && firstStageFreeRemaining > 0) {
      freeDays = Math.min(firstStageFreeRemaining, period.days);
      firstStageFreeRemaining -= freeDays;
    } else if (freeRentType === 2) {
      const rem = annualFreeRemaining.get(yearIndex) ?? 0;
      if (rem > 0) {
        freeDays = Math.min(rem, period.days);
        annualFreeRemaining.set(yearIndex, rem - freeDays);
      }
    } else if (freeRentType === 3 && irregularFreeRemaining.length > 0) {
      for (const irr of irregularFreeRemaining) {
        if (irr.remainingDays <= 0 || freeDays >= period.days) continue;
        if (irr.startDate <= period.endDate && irr.endDate >= period.startDate) {
          const overlapStart = irr.startDate > period.startDate ? irr.startDate : period.startDate;
          const overlapEnd = irr.endDate < period.endDate ? irr.endDate : period.endDate;
          const overlapDays =
            Math.round(
              (parseIsoDateStrict(overlapEnd)!.date.getTime() - parseIsoDateStrict(overlapStart)!.date.getTime()) /
                86_400_000,
            ) + 1;
          const take = Math.min(irr.remainingDays, overlapDays, period.days - freeDays);
          if (take > 0) {
            freeDays += take;
            irr.remainingDays -= take;
          }
        }
      }
    }

    const freeDed =
      freeDays > 0
        ? gross.mul(freeDays).div(Math.max(1, period.days)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : new Decimal(0);

    const adj = payableAdjustments[idx]!;
    const repDed = toDecimal(adj.repairDeduction);
    const dep = toDecimal(adj.depositAmount);
    const addFee = toDecimal(adj.otherFeeAdd);
    const dedFee = toDecimal(adj.otherFeeDeduct);
    const net = Decimal.max(0, gross.minus(freeDed).plus(dep).plus(addFee).minus(repDed).minus(dedFee));

    totalRent = totalRent.plus(gross);
    totalDeposit = totalDeposit.plus(dep);
    totalFreeRentDeduction = totalFreeRentDeduction.plus(freeDed);
    totalRepairDeduction = totalRepairDeduction.plus(repDed);
    totalOtherAdd = totalOtherAdd.plus(addFee);
    totalOtherDeduct = totalOtherDeduct.plus(dedFee);
    totalPayable = totalPayable.plus(net);

    stages.push({
      payCount: idx + 1,
      yearIndex,
      startDate: period.startDate,
      endDate: period.endDate,
      dueDate: computeDueDate(period.startDate, beforePostpone, advanceDay, input.fixedDay),
      grossRent: toMoneyStr(gross),
      freeRentDays: freeDays,
      freeRentDeduction: toMoneyStr(freeDed),
      repairDeduction: toMoneyStr(repDed),
      depositAmount: toMoneyStr(dep),
      otherFeeAdd: toMoneyStr(addFee),
      otherFeeDeduct: toMoneyStr(dedFee),
      earnestDeduction: '0.00',
      couponDeduction: '0.00',
      netPayableOrReceivable: toMoneyStr(net),
    });
  });

  return {
    stages,
    totalRent: toMoneyStr(totalRent),
    totalDeposit: toMoneyStr(totalDeposit),
    totalFreeRentDeduction: toMoneyStr(totalFreeRentDeduction),
    totalRepairDeduction: toMoneyStr(totalRepairDeduction),
    totalOtherAdd: toMoneyStr(totalOtherAdd),
    totalOtherDeduct: toMoneyStr(totalOtherDeduct),
    totalPayable: toMoneyStr(totalPayable),
    ...postFreeMeta,
  };
}

/** Repair already baked into legacy irregular rows, using the same allocation window as preview. */
export function computeRepairDeductionEmbeddedInLegacyNet(
  stageRanges: Array<{ startDate: string; endDate: string }>,
  hostingStartTime: string,
  hostingEndTime: string,
  extendType: number | null | undefined,
  repairPlanAmount: string | null | undefined,
  allocation?: {
    freeRentType?: number | null;
    externalPreFreeRentDays?: number | null;
    freeRentYear?: number;
    freeRentMonth?: number;
    freeRentDay?: number;
  },
): Decimal[] {
  const adjustments = landlordPayableStageAdjustments(
    stageRanges.map((range, idx) => ({ payCount: idx + 1, startDate: range.startDate, endDate: range.endDate })),
    {
      hostingStartTime,
      hostingEndTime,
      depositMoney: '0',
      extendType,
      extendRepairAmount: repairPlanAmount,
      freeRentType: allocation?.freeRentType,
      externalPreFreeRentDays: allocation?.externalPreFreeRentDays,
      freeRentYear: allocation?.freeRentYear,
      freeRentMonth: allocation?.freeRentMonth,
      freeRentDay: allocation?.freeRentDay,
    },
  );
  return adjustments.map((row) => toDecimal(row.repairDeduction));
}

/** Undo a stored legacy net with the adjustments that were baked in when it was written. */
export function inferGrossRentFromLegacyNetPayable(input: {
  netPayableOrReceivable: string;
  payCount: number;
  depositForBackCalc: string;
  repairAlreadyInNet: string;
  otherFeeAddAlreadyInNet?: string;
  otherFeeDeductAlreadyInNet?: string;
  freeRentDeductionAlreadyInNet?: string;
}): string {
  return grossRentFromLegacyNetPayable({
    netPayableOrReceivable: input.netPayableOrReceivable,
    depositAmount: input.payCount === 1 ? input.depositForBackCalc : '0',
    repairDeduction: input.repairAlreadyInNet,
    otherFeeAdd: input.otherFeeAddAlreadyInNet,
    otherFeeDeduct: input.otherFeeDeductAlreadyInNet,
    freeRentDeduction: input.freeRentDeductionAlreadyInNet,
  });
}

export interface TenantBillPreviewInput {
  leaseStarttime: string;
  leaseEndtime: string;
  limitYear?: number;
  limitMonth?: number;
  limitDay?: number;
  leasePrice: DecimalInput;
  priceUnit?: 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY';
  insideAreaSqm?: DecimalInput | null;
  depositMoney: DecimalInput;
  paymentMethod: number;
  beforePostpone?: AdvanceTimingType;
  advanceDay?: number;
  fixedDay?: number | null;
  giveDays?: number;
  addType?: 0 | 1 | 2 | 3;
  escalationValues?: number[];
  irregularIncreaseList?: Array<{ startDate: string; endDate: string; amount: DecimalInput }>;
  otherDeposits?: OtherFeePreviewInput[];
  otherFees?: OtherFeePreviewInput[];
  earnestDeduction?: DecimalInput;
  couponAmount?: DecimalInput;
  irregularPayList?: Array<{
    payCount: number;
    startDate: string;
    endDate: string;
    dueDate: string;
    freeRentDays?: number;
    stageAmount: DecimalInput;
  }>;
}

export interface TenantBillPreviewResult {
  stages: BillStageDetail[];
  totalRent: string;
  totalDeposit: string;
  totalOtherDeposits: string;
  totalOtherFees: string;
  appliedEarnestDeduction: string;
  appliedCouponAmount: string;
  totalGiveDaysDeduction: string;
  totalReceivable: string;
}

export function previewTenantReceivableBills(input: TenantBillPreviewInput): TenantBillPreviewResult {
  const startParsed = parseIsoDateStrict(input.leaseStarttime);
  const endParsed = parseIsoDateStrict(input.leaseEndtime);
  if (!startParsed || !endParsed || endParsed.date < startParsed.date) {
    throw new Error('leaseEndtime must be >= leaseStarttime');
  }

  const totalDaysSpan = Math.round((endParsed.date.getTime() - startParsed.date.getTime()) / 86_400_000) + 1;
  const limitYear = input.limitYear ?? Math.floor(totalDaysSpan / 365);
  const limitMonth = input.limitMonth ?? Math.floor((totalDaysSpan % 365) / 30);
  const limitDay = input.limitDay ?? ((totalDaysSpan % 365) % 30);

  for (const fee of input.otherFees ?? []) {
    const check = validatePaymentMethodAgainstLeaseTerm({
      costMethod: fee.costMethod,
      costMoney: fee.costMoney,
      limitYear,
      limitMonth,
      limitDay,
    });
    if (!check.valid) {
      throw new Error(check.message);
    }
  }

  const priceUnit = input.priceUnit ?? 'PER_MONTH';
  const rawPrice = toDecimal(input.leasePrice);
  const effectiveMonthlyBase = resolveEffectiveMonthlyBase(rawPrice, priceUnit, input.insideAreaSqm);
  const addType = input.addType ?? 0;

  const calendarYears = computeCalendarYearsSpan(input.leaseStarttime, input.leaseEndtime);
  const derivedYears = Math.max(1, limitYear, calendarYears);

  const escalationRows = recalculateEscalationSchedule({
    baseRent: effectiveMonthlyBase,
    contractStart: input.leaseStarttime,
    contractYear: derivedYears,
    addType,
    escalationValues: input.escalationValues,
    irregularRows: input.irregularIncreaseList,
  });

  const beforePostpone = input.beforePostpone ?? 'ADVANCE';
  const advanceDay = input.advanceDay ?? 5;
  const depositDecimal = toDecimal(input.depositMoney);
  const otherDepositSum = (input.otherDeposits ?? [])
    .filter((r) => r.costMethod !== 0)
    .reduce((acc, r) => acc.plus(toDecimal(r.costMoney)), new Decimal(0));

  const maxEarnest = toDecimal(input.earnestDeduction ?? '0.00');
  const maxCoupon = toDecimal(input.couponAmount ?? '0.00');

  const stages: BillStageDetail[] = [];

  if (input.paymentMethod === -1 && input.irregularPayList && input.irregularPayList.length > 0) {
    const stageRanges = input.irregularPayList.map((row) => ({
      startDate: row.startDate,
      endDate: row.endDate,
      yearIndex: computeCalendarYearsSpan(input.leaseStarttime, row.startDate),
    }));
    const otherFeesPerStage = allocateFeesToStages(
      stageRanges,
      input.otherFees,
      input.leaseStarttime,
      input.leaseEndtime,
    );

    let totalRent = new Decimal(0);
    let totalDeposit = new Decimal(0);
    let totalOtherDeposits = new Decimal(0);
    let totalOtherFees = new Decimal(0);
    let appliedEarnest = new Decimal(0);
    let appliedCoupon = new Decimal(0);
    let totalReceivable = new Decimal(0);

    input.irregularPayList.forEach((row, idx) => {
      const isFirst = idx === 0;
      const gross = toDecimal(row.stageAmount);
      const earnest = isFirst ? Decimal.min(gross, maxEarnest) : new Decimal(0);
      const afterEarnest = gross.minus(earnest);
      const coupon = isFirst ? Decimal.min(afterEarnest, maxCoupon) : new Decimal(0);
      const dep = isFirst ? depositDecimal : new Decimal(0);
      const oDep = isFirst ? otherDepositSum : new Decimal(0);
      const oFee = otherFeesPerStage[idx];
      const net = gross.minus(earnest).minus(coupon).plus(dep).plus(oDep).plus(oFee);

      totalRent = totalRent.plus(gross);
      totalDeposit = totalDeposit.plus(dep);
      totalOtherDeposits = totalOtherDeposits.plus(oDep);
      totalOtherFees = totalOtherFees.plus(oFee);
      appliedEarnest = appliedEarnest.plus(earnest);
      appliedCoupon = appliedCoupon.plus(coupon);
      totalReceivable = totalReceivable.plus(net);

      stages.push({
        payCount: row.payCount,
        yearIndex: stageRanges[idx].yearIndex,
        startDate: row.startDate,
        endDate: row.endDate,
        dueDate: row.dueDate,
        grossRent: toMoneyStr(gross),
        freeRentDays: row.freeRentDays ?? 0,
        freeRentDeduction: '0.00',
        repairDeduction: '0.00',
        depositAmount: toMoneyStr(dep.plus(oDep)),
        otherFeeAdd: toMoneyStr(oFee),
        otherFeeDeduct: '0.00',
        earnestDeduction: toMoneyStr(earnest),
        couponDeduction: toMoneyStr(coupon),
        netPayableOrReceivable: toMoneyStr(net),
      });
    });

    return {
      stages,
      totalRent: toMoneyStr(totalRent),
      totalDeposit: toMoneyStr(totalDeposit),
      totalOtherDeposits: toMoneyStr(totalOtherDeposits),
      totalOtherFees: toMoneyStr(totalOtherFees),
      appliedEarnestDeduction: toMoneyStr(appliedEarnest),
      appliedCouponAmount: toMoneyStr(appliedCoupon),
      totalGiveDaysDeduction: '0.00',
      totalReceivable: toMoneyStr(totalReceivable),
    };
  }

  const periods = splitPeriods(input.leaseStarttime, input.leaseEndtime, input.paymentMethod);
  const periodRents = periods.map((period) =>
    computePeriodRent({
      periodStartIso: period.startDate,
      periodEndIso: period.endDate,
      periodDays: period.days,
      periodMonthsEquivalent: period.monthsEquivalent,
      escalationRows,
      fallbackMonthlyBase: effectiveMonthlyBase,
      priceUnit,
      rawPrice,
      addType,
    }),
  );
  const stageRanges = periods.map((period, idx) => ({
    startDate: period.startDate,
    endDate: period.endDate,
    yearIndex: periodRents[idx].yearIndex,
  }));
  const otherFeesPerStage = allocateFeesToStages(
    stageRanges,
    input.otherFees,
    input.leaseStarttime,
    input.leaseEndtime,
  );

  let remainingGiveDays = Math.max(0, Math.floor(input.giveDays ?? 0));

  let totalRent = new Decimal(0);
  let totalDeposit = new Decimal(0);
  let totalOtherDeposits = new Decimal(0);
  let totalOtherFees = new Decimal(0);
  let appliedEarnest = new Decimal(0);
  let appliedCoupon = new Decimal(0);
  let totalGiveDaysDeduction = new Decimal(0);
  let totalReceivable = new Decimal(0);

  periods.forEach((period, idx) => {
    const isFirst = idx === 0;
    const { yearIndex, grossRent: gross } = periodRents[idx];

    let freeDays = 0;
    if (remainingGiveDays > 0) {
      freeDays = Math.min(remainingGiveDays, period.days);
      remainingGiveDays -= freeDays;
    }

    const giveDed =
      freeDays > 0
        ? gross.mul(freeDays).div(Math.max(1, period.days)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : new Decimal(0);

    const rentAfterGive = Decimal.max(0, gross.minus(giveDed));
    const earnest = isFirst ? Decimal.min(rentAfterGive, maxEarnest) : new Decimal(0);
    const rentAfterEarnest = rentAfterGive.minus(earnest);
    const coupon = isFirst ? Decimal.min(rentAfterEarnest, maxCoupon) : new Decimal(0);

    const dep = isFirst ? depositDecimal : new Decimal(0);
    const oDep = isFirst ? otherDepositSum : new Decimal(0);
    const oFee = otherFeesPerStage[idx];

    const net = rentAfterEarnest.minus(coupon).plus(dep).plus(oDep).plus(oFee);

    totalRent = totalRent.plus(gross);
    totalDeposit = totalDeposit.plus(dep);
    totalOtherDeposits = totalOtherDeposits.plus(oDep);
    totalOtherFees = totalOtherFees.plus(oFee);
    appliedEarnest = appliedEarnest.plus(earnest);
    appliedCoupon = appliedCoupon.plus(coupon);
    totalGiveDaysDeduction = totalGiveDaysDeduction.plus(giveDed);
    totalReceivable = totalReceivable.plus(net);

    stages.push({
      payCount: idx + 1,
      yearIndex,
      startDate: period.startDate,
      endDate: period.endDate,
      dueDate: computeDueDate(period.startDate, beforePostpone, advanceDay, input.fixedDay),
      grossRent: toMoneyStr(gross),
      freeRentDays: freeDays,
      freeRentDeduction: toMoneyStr(giveDed),
      repairDeduction: '0.00',
      depositAmount: toMoneyStr(dep.plus(oDep)),
      otherFeeAdd: toMoneyStr(oFee),
      otherFeeDeduct: '0.00',
      earnestDeduction: toMoneyStr(earnest),
      couponDeduction: toMoneyStr(coupon),
      netPayableOrReceivable: toMoneyStr(net),
    });
  });

  return {
    stages,
    totalRent: toMoneyStr(totalRent),
    totalDeposit: toMoneyStr(totalDeposit),
    totalOtherDeposits: toMoneyStr(totalOtherDeposits),
    totalOtherFees: toMoneyStr(totalOtherFees),
    appliedEarnestDeduction: toMoneyStr(appliedEarnest),
    appliedCouponAmount: toMoneyStr(appliedCoupon),
    totalGiveDaysDeduction: toMoneyStr(totalGiveDaysDeduction),
    totalReceivable: toMoneyStr(totalReceivable),
  };
}

/** 全房通口径的押金账单：独立一张，账期覆盖整个合同。 */
export interface QftDepositBill {
  name: '缴纳押金';
  startDate: string;
  endDate: string;
  dueDate: string;
  amount: string;
}

/** 全房通租客应收预览结果：押金从第 1 期拆出为独立押金单。 */
export interface TenantBillPreviewQftResult {
  depositBill: QftDepositBill | null;
  /** depositAmount 只含其他押金；合同押金不在分期明细里。 */
  stages: BillStageDetail[];
  totalRent: string;
  totalDeposit: string;
  totalOtherDeposits: string;
  totalOtherFees: string;
  appliedEarnestDeduction: string;
  appliedCouponAmount: string;
  totalGiveDaysDeduction: string;
  totalReceivable: string;
}

export interface QftBillingPeriod {
  startDate: string;
  endDate: string;
  days: number;
  monthsEquivalent: Decimal;
}

/**
 * 全房通账期切分：期数与每期计费月数沿用「原起租日锚定」的结果（与 splitPeriods 一致），
 * 只有起止日按链式推进：
 * - 第 k+1 期起日 = 第 k 期止日 + 1 天；
 * - 每期止日 = addMonthsClamped(本期起日, 步长月数) - 1 天；
 * - 末期止日 = 合同止日。
 * 起日为 29/30 号、遇 2 月被夹时的后续账期同样按链式推导（推断，待核）。
 * 起日不在月末（如 1 号）时，链式与锚定结果相同。
 */
export function splitBillingPeriodsQft(
  startIso: string,
  endIso: string,
  paymentMethod: number,
  requireFullTerm = false,
): QftBillingPeriod[] {
  // 先取锚定结果，保证期数与 monthsEquivalent 与旧口径逐项一致。
  const anchored = splitPeriods(startIso, endIso, paymentMethod);
  if (requireFullTerm) assertPeriodsReachEnd(anchored, endIso);
  if (anchored.length === 0) return [];

  // 全额支付只有一期；49/50（半月付/日付）本来就是连续步进，链式与锚定相同。
  if (paymentMethod === 0 || paymentMethod === 49 || paymentMethod === 50) {
    return anchored.map((period) => ({ ...period }));
  }

  const start = parseIsoDateStrict(startIso);
  const end = parseIsoDateStrict(endIso);
  if (!start || !end) throw new Error('Invalid contract period');

  const stepMonths = paymentMethod > 0 ? paymentMethod : 1;
  const periods: QftBillingPeriod[] = [];
  let cursor = start.date;

  for (let idx = 0; idx < anchored.length; idx += 1) {
    const isLast = idx === anchored.length - 1;
    let periodEnd: Date;
    if (isLast) {
      periodEnd = end.date;
    } else {
      const candidateEnd = new Date(addMonthsClampedUtc(cursor, stepMonths).getTime() - 86_400_000);
      periodEnd = candidateEnd < end.date ? candidateEnd : end.date;
    }
    if (periodEnd < cursor) throw new Error('Invalid billing period');

    periods.push({
      startDate: formatUtcDate(cursor),
      endDate: formatUtcDate(periodEnd),
      days: Math.round((periodEnd.getTime() - cursor.getTime()) / 86_400_000) + 1,
      monthsEquivalent: anchored[idx].monthsEquivalent,
    });
    cursor = new Date(periodEnd.getTime() + 86_400_000);
  }

  return periods;
}

/**
 * 全房通应收/应付日：
 * - ADVANCE：第 1 期直接取账期起日（不提前）；第 2 期起 = 账期起日 - 提前天数。
 * - POSTPONE / FIXED：第 1 期规则「待采集」，先沿用现有 computeDueDate 算法。
 */
export function computeStageDueDateQft(
  stageIndex: number,
  stageStartIso: string,
  beforePostpone: AdvanceTimingType,
  advanceDay: number,
  fixedDay?: number | null,
): string {
  if (stageIndex === 1 && beforePostpone === 'ADVANCE') {
    return stageStartIso;
  }
  return computeDueDate(stageStartIso, beforePostpone, advanceDay, fixedDay);
}

/**
 * 全房通租客应收账单预览。
 * 与旧 previewTenantReceivableBills 的差异：
 * 1. 合同押金单列一张「缴纳押金」账单，账期 = 合同起止，应收日 = 合同起日；押金为 0 不生成（租客侧 0 押金为推断，待核）；
 * 2. 第 1 期应收日 = 账期起日，第 2 期起才提前（缺省提前 15 天）；
 * 3. 月末起租按链式切分账期，但期数与计费金额仍按原起租日锚定；
 * 4. 定金、代金券只作用于第 1 期房租；赠送天数（giveDays）不改变账期、应收日与金额，
 *    仍保存在合同上，仅不再按天折算扣减房租（规格 3.5 样例 A，D01）；其他押金（otherDeposits）暂保持并入第 1 期（放置规则待采集）。
 */
export function previewTenantReceivableBillsQft(input: TenantBillPreviewInput, requireFullTerm = false): TenantBillPreviewQftResult {
  const startParsed = parseIsoDateStrict(input.leaseStarttime);
  const endParsed = parseIsoDateStrict(input.leaseEndtime);
  if (!startParsed || !endParsed || endParsed.date < startParsed.date) {
    throw new Error('leaseEndtime must be >= leaseStarttime');
  }

  const totalDaysSpan = Math.round((endParsed.date.getTime() - startParsed.date.getTime()) / 86_400_000) + 1;
  const limitYear = input.limitYear ?? Math.floor(totalDaysSpan / 365);
  const limitMonth = input.limitMonth ?? Math.floor((totalDaysSpan % 365) / 30);
  const limitDay = input.limitDay ?? ((totalDaysSpan % 365) % 30);

  for (const fee of input.otherFees ?? []) {
    const check = validatePaymentMethodAgainstLeaseTerm({
      costMethod: fee.costMethod,
      costMoney: fee.costMoney,
      limitYear,
      limitMonth,
      limitDay,
    });
    if (!check.valid) {
      throw new Error(check.message);
    }
  }

  const priceUnit = input.priceUnit ?? 'PER_MONTH';
  const rawPrice = toDecimal(input.leasePrice);
  const effectiveMonthlyBase = resolveEffectiveMonthlyBase(rawPrice, priceUnit, input.insideAreaSqm);
  const addType = input.addType ?? 0;

  const calendarYears = computeCalendarYearsSpan(input.leaseStarttime, input.leaseEndtime);
  const derivedYears = Math.max(1, limitYear, calendarYears);

  const escalationRows = recalculateEscalationSchedule({
    baseRent: effectiveMonthlyBase,
    contractStart: input.leaseStarttime,
    contractYear: derivedYears,
    addType,
    escalationValues: input.escalationValues,
    irregularRows: input.irregularIncreaseList,
  });

  const beforePostpone = input.beforePostpone ?? 'ADVANCE';
  const advanceDay = input.advanceDay ?? 15;
  const depositDecimal = toDecimal(input.depositMoney);
  const otherDepositSum = (input.otherDeposits ?? [])
    .filter((r) => r.costMethod !== 0)
    .reduce((acc, r) => acc.plus(toDecimal(r.costMoney)), new Decimal(0));

  const maxEarnest = toDecimal(input.earnestDeduction ?? '0.00');
  const maxCoupon = toDecimal(input.couponAmount ?? '0.00');

  // 押金单列一张；押金为 0 时不生成（房东侧实测推断到租客侧，待核）。
  const depositBill: QftDepositBill | null = depositDecimal.gt(0)
    ? {
        name: '缴纳押金',
        startDate: input.leaseStarttime,
        endDate: input.leaseEndtime,
        dueDate: input.leaseStarttime,
        amount: toMoneyStr(depositDecimal),
      }
    : null;

  const stages: BillStageDetail[] = [];

  if (input.paymentMethod === -1 && input.irregularPayList && input.irregularPayList.length > 0) {
    const stageRanges = input.irregularPayList.map((row) => ({
      startDate: row.startDate,
      endDate: row.endDate,
      yearIndex: computeCalendarYearsSpan(input.leaseStarttime, row.startDate),
    }));
    const otherFeesPerStage = allocateFeesToStages(
      stageRanges,
      input.otherFees,
      input.leaseStarttime,
      input.leaseEndtime,
    );

    let totalRent = new Decimal(0);
    let totalOtherDeposits = new Decimal(0);
    let totalOtherFees = new Decimal(0);
    let appliedEarnest = new Decimal(0);
    let appliedCoupon = new Decimal(0);
    let totalStageNet = new Decimal(0);

    input.irregularPayList.forEach((row, idx) => {
      const isFirst = idx === 0;
      const gross = toDecimal(row.stageAmount);
      const earnest = isFirst ? Decimal.min(gross, maxEarnest) : new Decimal(0);
      const afterEarnest = gross.minus(earnest);
      const coupon = isFirst ? Decimal.min(afterEarnest, maxCoupon) : new Decimal(0);
      const oDep = isFirst ? otherDepositSum : new Decimal(0);
      const oFee = otherFeesPerStage[idx];
      // 押金单列，分期净额不再包含合同押金；其他押金仍并入第 1 期（待采集）。
      const net = gross.minus(earnest).minus(coupon).plus(oDep).plus(oFee);

      totalRent = totalRent.plus(gross);
      totalOtherDeposits = totalOtherDeposits.plus(oDep);
      totalOtherFees = totalOtherFees.plus(oFee);
      appliedEarnest = appliedEarnest.plus(earnest);
      appliedCoupon = appliedCoupon.plus(coupon);
      totalStageNet = totalStageNet.plus(net);

      stages.push({
        payCount: row.payCount,
        yearIndex: stageRanges[idx].yearIndex,
        startDate: row.startDate,
        endDate: row.endDate,
        // 不规则缴费照用户给的应收日，只把押金单列。
        dueDate: row.dueDate,
        grossRent: toMoneyStr(gross),
        freeRentDays: row.freeRentDays ?? 0,
        freeRentDeduction: '0.00',
        repairDeduction: '0.00',
        depositAmount: toMoneyStr(oDep),
        otherFeeAdd: toMoneyStr(oFee),
        otherFeeDeduct: '0.00',
        earnestDeduction: toMoneyStr(earnest),
        couponDeduction: toMoneyStr(coupon),
        netPayableOrReceivable: toMoneyStr(net),
      });
    });

    return {
      depositBill,
      stages,
      totalRent: toMoneyStr(totalRent),
      totalDeposit: toMoneyStr(depositDecimal),
      totalOtherDeposits: toMoneyStr(totalOtherDeposits),
      totalOtherFees: toMoneyStr(totalOtherFees),
      appliedEarnestDeduction: toMoneyStr(appliedEarnest),
      appliedCouponAmount: toMoneyStr(appliedCoupon),
      totalGiveDaysDeduction: '0.00',
      totalReceivable: toMoneyStr(totalStageNet.plus(depositDecimal)),
    };
  }

  const periods = splitBillingPeriodsQft(input.leaseStarttime, input.leaseEndtime, input.paymentMethod, requireFullTerm);
  const periodRents = periods.map((period) =>
    computePeriodRent({
      periodStartIso: period.startDate,
      periodEndIso: period.endDate,
      periodDays: period.days,
      periodMonthsEquivalent: period.monthsEquivalent,
      escalationRows,
      fallbackMonthlyBase: effectiveMonthlyBase,
      priceUnit,
      rawPrice,
      addType,
    }),
  );
  const stageRanges = periods.map((period, idx) => ({
    startDate: period.startDate,
    endDate: period.endDate,
    yearIndex: periodRents[idx].yearIndex,
  }));
  const otherFeesPerStage = allocateFeesToStages(
    stageRanges,
    input.otherFees,
    input.leaseStarttime,
    input.leaseEndtime,
  );

  let totalRent = new Decimal(0);
  let totalOtherDeposits = new Decimal(0);
  let totalOtherFees = new Decimal(0);
  let appliedEarnest = new Decimal(0);
  let appliedCoupon = new Decimal(0);
  let totalStageNet = new Decimal(0);

  periods.forEach((period, idx) => {
    const isFirst = idx === 0;
    const { yearIndex, grossRent: gross } = periodRents[idx];

    // 赠送天数不再按天折算扣减房租（D01）：账期、应收日与金额均不受 giveDays 影响。
    const earnest = isFirst ? Decimal.min(gross, maxEarnest) : new Decimal(0);
    const rentAfterEarnest = gross.minus(earnest);
    const coupon = isFirst ? Decimal.min(rentAfterEarnest, maxCoupon) : new Decimal(0);

    const oDep = isFirst ? otherDepositSum : new Decimal(0);
    const oFee = otherFeesPerStage[idx];

    // 押金单列，分期净额不再包含合同押金；其他押金仍并入第 1 期（待采集）。
    const net = rentAfterEarnest.minus(coupon).plus(oDep).plus(oFee);

    totalRent = totalRent.plus(gross);
    totalOtherDeposits = totalOtherDeposits.plus(oDep);
    totalOtherFees = totalOtherFees.plus(oFee);
    appliedEarnest = appliedEarnest.plus(earnest);
    appliedCoupon = appliedCoupon.plus(coupon);
    totalStageNet = totalStageNet.plus(net);

    stages.push({
      payCount: idx + 1,
      yearIndex,
      startDate: period.startDate,
      endDate: period.endDate,
      dueDate: computeStageDueDateQft(idx + 1, period.startDate, beforePostpone, advanceDay, input.fixedDay),
      grossRent: toMoneyStr(gross),
      freeRentDays: 0,
      freeRentDeduction: '0.00',
      repairDeduction: '0.00',
      depositAmount: toMoneyStr(oDep),
      otherFeeAdd: toMoneyStr(oFee),
      otherFeeDeduct: '0.00',
      earnestDeduction: toMoneyStr(earnest),
      couponDeduction: toMoneyStr(coupon),
      netPayableOrReceivable: toMoneyStr(net),
    });
  });

  return {
    depositBill,
    stages,
    totalRent: toMoneyStr(totalRent),
    totalDeposit: toMoneyStr(depositDecimal),
    totalOtherDeposits: toMoneyStr(totalOtherDeposits),
    totalOtherFees: toMoneyStr(totalOtherFees),
    appliedEarnestDeduction: toMoneyStr(appliedEarnest),
    appliedCouponAmount: toMoneyStr(appliedCoupon),
    totalGiveDaysDeduction: '0.00',
    totalReceivable: toMoneyStr(totalStageNet.plus(depositDecimal)),
  };
}

import { describe, expect, it } from 'vitest';
import { deriveLeaseTermFromDates, matchSavedLeaseTerm } from '../src/tenant-lease-term';

describe('含止日的租客合同期限', () => {
  const threeMonths = { limitYear: 0, limitMonth: 3, limitDay: 0 };
  const start = '2026-11-30';
  const end = '2027-02-27';

  it.each([threeMonths, { limitMonth: '3' }, { limitMonth: 3, limitDay: 0 },
    { limitYear: null, limitMonth: 3, limitDay: 0 }])('核实已存三个月 %#', (extras) => {
    expect(matchSavedLeaseTerm(extras, start, end)).toEqual(threeMonths);
  });

  it.each([undefined, {}, { limitMonth: 4 }, { limitMonth: -1 }, { limitMonth: 3.5 },
    { limitMonth: 3, limitDay: false }, { limitMonth: 3, limitDay: ' ' }, { limitMonth: Number.MAX_SAFE_INTEGER + 1 },
  ])('缺失、非法或不吻合时返回无匹配 %#', (extras) => {
    expect(matchSavedLeaseTerm(extras, start, end)).toBeNull();
    expect(deriveLeaseTermFromDates(start, end)).toEqual({ limitYear: 0, limitMonth: 2, limitDay: 29 });
  });

  it.each([
    ['2027-01-31', '2027-03-01', 0, 1, 2],
    ['2026-11-30', '2026-11-30', 0, 0, 1],
    ['2023-12-01', '2024-11-30', 1, 0, 0],
    ['2024-01-31', '2024-02-29', 0, 1, 1],
  ] as const)('%s 至 %s 反推并正算核验', (from, to, limitYear, limitMonth, limitDay) => {
    const term = { limitYear, limitMonth, limitDay };
    expect(deriveLeaseTermFromDates(from, to)).toEqual(term);
    expect(matchSavedLeaseTerm(term, from, to)).toEqual(term);
  });
});

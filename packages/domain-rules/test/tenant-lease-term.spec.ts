import { describe, expect, it } from 'vitest';
import { deriveLeaseTermFromDates, matchSavedLeaseTerm, resolveEditedLeaseTerm } from '../src/tenant-lease-term';

describe('含止日的租客合同期限', () => {
  const threeMonths = { limitYear: 0, limitMonth: 3, limitDay: 0 };
  const start = '2026-11-30';
  const end = '2027-02-27';
  const oldTerm = { limitYear: 0, limitMonth: 2, limitDay: 30 };
  const oneMonth = { limitYear: 0, limitMonth: 1, limitDay: 0 };
  const zero = { limitYear: 0, limitMonth: 0, limitDay: 0 };

  it.each([
    ['两者均吻合，停在 11-29 保存', oldTerm, threeMonths, '2026-11-29', end, threeMonths],
    ['继续调到 11-30', oldTerm, threeMonths, start, end, threeMonths],
    ['所选不符，恢复已存', threeMonths, oneMonth, '2026-11-29', end, threeMonths],
    ['两者均不符，反推', oldTerm, oneMonth, start, end, { ...oldTerm, limitDay: 29 }],
    ['未改选，新起日恢复原期限', threeMonths, null, '2026-11-29', end, threeMonths],
    ['未改选，原日期回显', threeMonths, null, start, end, threeMonths],
    ['未改选，手填止日', threeMonths, null, start, '2027-02-28', { ...threeMonths, limitDay: 1 }],
    ['取消对齐后改起日', threeMonths, null, '2026-11-28', end, threeMonths],
    ['无快照仅反推', null, null, start, end, { ...oldTerm, limitDay: 29 }],
    ['无快照有选择', null, threeMonths, start, end, threeMonths],
    ['所选与已存相同', threeMonths, threeMonths, start, end, threeMonths],
    ['起日缺失', threeMonths, threeMonths, '', end, zero],
    ['止日非法', threeMonths, threeMonths, start, '无效日期', zero],
    ['不存在的日历日', threeMonths, null, '2027-02-30', '2027-06-01', zero],
    ['起止倒置', threeMonths, threeMonths, end, start, zero],
  ] as const)('%s', (_label, saved, selected, from, to, expected) => {
    expect(resolveEditedLeaseTerm({ saved, selected, start: from, end: to }).term).toEqual(expected);
  });

  it.each([
    ['手填止日后改起日，算出的止日没动', oldTerm, threeMonths, '2026-11-29', end, end, threeMonths],
    ['起日联动算回原止日', threeMonths, { ...oldTerm, limitDay: 29 }, start, '2027-02-26', end, threeMonths],
    ['起日联动到月末，无快照吻合', threeMonths, oneMonth, '2027-01-31', '2026-12-29', end, oneMonth],
  ] as const)('%s', (_label, saved, term, from, previousEnd, to, expected) => {
    expect(resolveEditedLeaseTerm({ saved, start: from, end: to, forward: { term, previousEnd } }).term).toEqual(expected);
  });

  it('已明确选过期限，再改起日使两组都不符时按最终日期反推', () => {
    expect(resolveEditedLeaseTerm({ start: '2027-01-31', end, saved: threeMonths, selected: { limitMonth: 6 },
      forward: { term: oneMonth, previousEnd: '2026-12-29' } }).term).toEqual({ ...zero, limitDay: 28 });
  });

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

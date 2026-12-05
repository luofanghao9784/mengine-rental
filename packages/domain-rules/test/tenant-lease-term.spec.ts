import { describe, expect, it } from 'vitest';
import {
  deriveLeaseTermFromDates, leaseTermDatePatch, matchSavedLeaseTerm, openLeaseTermEdit,
  reduceLeaseTermEdit, resolveSavedLeaseTerm, type LeaseTermEditEvent, type TenantLeaseTerm,
} from '../src/tenant-lease-term';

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
    expect(resolveSavedLeaseTerm({ saved, selected, start: from, end: to }).term).toEqual(expected);
  });

  type Step = { event: LeaseTermEditEvent; end: string; term: TenantLeaseTerm };
  const moveStart = (start: string, end: string, term: TenantLeaseTerm): Step =>
    ({ event: { type: 'setStart', start }, end, term });
  const fillEnd = (end: string, term: TenantLeaseTerm): Step => ({ event: { type: 'setEnd', end }, end, term });
  const input = (parts: Partial<TenantLeaseTerm>, end: string, term: TenantLeaseTerm): Step =>
    ({ event: { type: 'setTerm', parts }, end, term });
  const align = (landlordEnd: string | null, end: string, term: TenantLeaseTerm): Step =>
    ({ event: { type: 'alignLandlord', landlordEnd }, end, term });
  const nov28 = '2026-11-28', nov29 = '2026-11-29', dec29 = '2026-12-29';
  const jan15 = '2027-01-15', jan28 = '2027-01-28', jan29 = '2027-01-29', jan31 = '2027-01-31';
  const feb14 = '2027-02-14', feb26 = '2027-02-26', feb28 = '2027-02-28';
  const common = { start, end, extras: threeMonths };
  const january = { start: jan28, end: '2027-04-27', extras: threeMonths };
  const oneDay = { start: jan15, end: jan15, extras: { ...zero, limitDay: 1 } };
  const prior = { start: nov28, end: feb26, extras: oldTerm };
  const roundTrip = { start: nov29, end, extras: oldTerm };
  const sixMonths = { ...zero, limitMonth: 6 };
  const threePlusDay = { ...threeMonths, limitDay: 1 };
  const two29 = { ...oldTerm, limitDay: 29 };
  const pickThree = input(threeMonths, end, threeMonths);
  const r2Return = [moveStart(nov28, feb26, oldTerm), fillEnd(end, threeMonths), moveStart(nov29, end, oldTerm)];
  const withSelection = (leaseStarttime: string, leaseEndtime: string, selectedLeaseTerm: TenantLeaseTerm) =>
    ({ leaseStarttime, leaseEndtime, selectedLeaseTerm });

  it.each([
    ['R2-1 手填止日后起日往返', january, [input(threeMonths, january.end, threeMonths), fillEnd(end, oneMonth),
      moveStart(jan29, end, oneMonth), moveStart(jan28, end, oneMonth)], { leaseEndtime: end }],
    ['R2-2 选过六月，月末起日往返', common, [input(sixMonths, '2027-05-29', sixMonths), fillEnd(dec29, oneMonth),
      moveStart(jan31, end, oneMonth), moveStart(start, dec29, oneMonth)], { leaseEndtime: dec29 }],
    ['R2-3 先清天再填月', oneDay, [input({ limitDay: 0 }, jan15, zero), input({ limitMonth: 1 }, feb14, oneMonth)],
      withSelection(jan15, feb14, oneMonth)],
    ['R2-4 两端恢复后未改', roundTrip, r2Return, {}],
    ['R2-4 恢复后继续改起日', roundTrip, [...r2Return, moveStart(start, feb28, oldTerm)],
      { leaseStarttime: start, leaseEndtime: feb28 }],
    ['P1 明确三个月连续改起日', prior, [pickThree, moveStart(nov29, end, threeMonths), moveStart(start, end, threeMonths)],
      withSelection(start, end, threeMonths)],
    ['手填止日后改起日，算出的止日没动', prior, [fillEnd(end, threeMonths), moveStart(nov29, end, threeMonths)],
      withSelection(nov29, end, threeMonths)],
    ['P2 起止往返', common, [moveStart(nov29, end, threeMonths), fillEnd(feb28, threePlusDay), fillEnd(end, threeMonths),
      moveStart(start, end, threeMonths)], {}],
    ['P2 对齐再取消', common, [moveStart(nov29, end, threeMonths), fillEnd(feb26, two29), align(end, end, threeMonths),
      align(null, end, threeMonths), moveStart(nov28, end, threeMonths)], { leaseStarttime: nov28 }],
    ['P3 两种期限吻合时保存', prior, [pickThree, moveStart(nov29, end, threeMonths)], withSelection(nov29, end, threeMonths)],
    ['P3 重开再改起日', { ...common, start: nov29 }, [moveStart(start, end, threeMonths)], { leaseStarttime: start }],
    ['R1 打开原样保存', common, [], {}],
    ['R1 只改起日', common, [moveStart(nov29, end, threeMonths)], { leaseStarttime: nov29 }],
    ['R1 手填止日恢复再改起日', common, [fillEnd(feb28, threePlusDay), fillEnd(end, threeMonths), moveStart(nov29, end, threeMonths)],
      { leaseStarttime: nov29 }],
    ['R1 起日联动恢复', common, [moveStart(nov29, end, threeMonths), fillEnd(feb26, two29), moveStart(start, end, threeMonths),
      moveStart(nov29, end, threeMonths)], { leaseStarttime: nov29 }],
    ['R1 对齐中改起日', common, [fillEnd(feb26, { ...oldTerm, limitDay: 28 }), align(end, end, threeMonths),
      moveStart(nov29, end, threeMonths)], { leaseStarttime: nov29 }],
    ['取消后到达的预检不再对齐', common, [align('', end, threeMonths), align(null, end, threeMonths),
      { event: { type: 'landlordEndChanged', landlordEnd: feb28 }, end, term: threeMonths }], {}],
    ['R1 未点预设的月末往返', common, [fillEnd(dec29, oneMonth), moveStart(jan31, end, oneMonth), moveStart(start, dec29, oneMonth)],
      { leaseEndtime: dec29 }],
    ['预设后逐格改再手填止日', oneDay, [input(threeMonths, '2027-04-14', threeMonths),
      input({ limitYear: 1 }, '2028-04-14', { ...threeMonths, limitYear: 1 }),
      input({ limitMonth: 1 }, '2028-02-14', { ...oneMonth, limitYear: 1 }),
      input({ limitDay: 2 }, '2028-02-16', { ...oneMonth, limitYear: 1, limitDay: 2 }), fillEnd(feb14, oneMonth)],
      { leaseEndtime: feb14 }],
    ['#360 手填后停在 01-29 保存显示的一个月', january, [fillEnd(end, oneMonth), moveStart(jan29, end, oneMonth)],
      withSelection(jan29, end, oneMonth)],
  ] as const)('%s', (_label, record, steps, expectedPatch) => {
    let state = openLeaseTermEdit(record);
    let expectedStart: string = record.start;
    let expectedEnd: string = record.end;
    let expectedTerm = record.extras;
    expect([state.start, state.end, state.term]).toEqual([expectedStart, expectedEnd, expectedTerm]);
    for (const { event, end, term } of steps) {
      state = reduceLeaseTermEdit(state, event);
      if (event.type === 'setStart') expectedStart = event.start;
      expectedEnd = end;
      expectedTerm = term;
      expect([state.start, state.end, state.term]).toEqual([expectedStart, end, term]);
    }
    const patch = leaseTermDatePatch(state);
    expect(patch).toEqual(expectedPatch);
    const storedStart = patch.leaseStarttime ?? record.start;
    const storedEnd = patch.leaseEndtime ?? record.end;
    const storedTerm = storedStart === record.start && storedEnd === record.end ? record.extras :
      resolveSavedLeaseTerm({ start: storedStart, end: storedEnd, saved: record.extras, selected: patch.selectedLeaseTerm }).term;
    expect([storedStart, storedEnd, storedTerm]).toEqual([expectedStart, expectedEnd, expectedTerm]);
    expect(openLeaseTermEdit({ start: storedStart, end: storedEnd, extras: storedTerm }).term).toEqual(expectedTerm);
  });

  it.each([
    ['手勾', '2027-01-28', '2027-01-31', '2027-02-27'],
    ['预检回填', '2027-01-28', '2027-01-31', '2027-02-27'],
    ['闰年手勾', '2028-01-29', '2028-01-31', '2028-02-28'],
  ] as const)('SKU-222 同止日保留手填后联动的一个月：%s', (path, initialStart, monthEndStart, end) => {
    const opening = openLeaseTermEdit({ start: initialStart });
    const filled = reduceLeaseTermEdit(opening, { type: 'setEnd', end });
    const before = reduceLeaseTermEdit(filled, { type: 'setStart', start: monthEndStart });
    expect(before).toMatchObject({ start: monthEndStart, end, term: oneMonth, source: 'linked', selected: null, saved: null });
    const aligned = path === '预检回填'
      ? reduceLeaseTermEdit(reduceLeaseTermEdit(before, { type: 'alignLandlord', landlordEnd: '' }),
        { type: 'landlordEndChanged', landlordEnd: end })
      : reduceLeaseTermEdit(before, { type: 'alignLandlord', landlordEnd: end });
    expect(aligned).toEqual({ ...before, landlordEnd: end });
    const unaligned = reduceLeaseTermEdit(aligned, { type: 'alignLandlord', landlordEnd: null });
    expect(unaligned).toEqual(before);
    expect(reduceLeaseTermEdit(unaligned, { type: 'setStart', start: initialStart }))
      .toMatchObject({ start: initialStart, end, term: oneMonth });
  });

  it('SKU-222 真改止日仍反推，取消后晚到的预检不能重新联动', () => {
    const opening = openLeaseTermEdit({ start: '2027-01-28' });
    const filled = reduceLeaseTermEdit(opening, { type: 'setEnd', end: '2027-02-27' });
    const before = reduceLeaseTermEdit(filled, { type: 'setStart', start: '2027-01-31' });
    const aligned = reduceLeaseTermEdit(before, { type: 'alignLandlord', landlordEnd: '2027-02-26' });
    expect(aligned).toMatchObject({ end: '2027-02-26', term: { limitYear: 0, limitMonth: 0, limitDay: 27 }, source: 'derived' });
    const unaligned = reduceLeaseTermEdit(aligned, { type: 'alignLandlord', landlordEnd: null });
    expect(reduceLeaseTermEdit(unaligned, { type: 'landlordEndChanged', landlordEnd: '2027-02-27' })).toEqual(unaligned);
  });

  it('SKU-222 一日合同保持一天；全零中间态不是可保留的一日快照', () => {
    const date = '2027-01-31';
    const day = { ...zero, limitDay: 1 };
    const opening = openLeaseTermEdit({ start: date, end: date, extras: day });
    const align = { type: 'alignLandlord', landlordEnd: date } satisfies LeaseTermEditEvent;
    expect(reduceLeaseTermEdit(opening, align)).toEqual({ ...opening, landlordEnd: date });
    const cleared = reduceLeaseTermEdit(opening, { type: 'setTerm', parts: zero });
    expect(cleared).toMatchObject({ start: date, end: date, term: zero });
    expect(reduceLeaseTermEdit(cleared, align)).toMatchObject({ end: date, term: day, source: 'saved' });
  });

  it('SKU-222 同止但不能正算吻合时沿用原解释；受限端不可联动', () => {
    const start = '2027-01-31';
    const end = '2027-02-28';
    const opening = openLeaseTermEdit({ start, end });
    const mismatch = { ...opening, term: oneMonth };
    expect(matchSavedLeaseTerm(mismatch.term, start, end)).toBeNull();
    expect(reduceLeaseTermEdit(mismatch, { type: 'alignLandlord', landlordEnd: end }))
      .toEqual({ ...opening, landlordEnd: end });
    const invalid = reduceLeaseTermEdit(opening, { type: 'setStart', start: '2027-02-30' });
    expect(reduceLeaseTermEdit(invalid, { type: 'alignLandlord', landlordEnd: invalid.end }))
      .toMatchObject({ end: invalid.end, term: zero, source: 'derived' });
    const restricted = openLeaseTermEdit({ start: '', end });
    const aligned = reduceLeaseTermEdit(restricted, { type: 'alignLandlord', landlordEnd: '2027-02-26' });
    expect(aligned).toEqual({ ...restricted, landlordEnd: '2027-02-26' });
    expect(leaseTermDatePatch(aligned)).toEqual({});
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

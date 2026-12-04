import { describe, expect, it } from 'vitest';
import { readFeeLease, readRegistrationFeeRows, registrationFeeSchedule } from '../src/modules/contract/tenant-registration-fees';

describe('登记租客其他付费的备注归属', () => {
  const legacy = { feeSubjectId: '11111111-0000-4000-8000-000000000001', amount: '20.00' };
  const fee = { costName: '物管费', costMethod: 1, costMoney: '86.00', remark: '测试-勿用 物管' };

  it.each([
    ['空白金额', { ...fee, costMoney: ' ' }],
    ['合法零额', { ...fee, costMoney: '0.00' }],
    ['方式 0', { ...fee, costMethod: 0 }],
  ] as const)('同行新版为%s时只取旧费', (_label, placeholder) => {
    expect(readRegistrationFeeRows([{ ...legacy, ...placeholder }])).toStrictEqual([{ legacy }]);
  });

  it('分行混传时旧费保留自己的备注', () => {
    const legacyWithRemark = { ...legacy, remark: '测试-勿用 旧费' };
    expect(readRegistrationFeeRows([{ ...fee, costMethod: 0 }, legacyWithRemark]))
      .toStrictEqual([{ legacy: legacyWithRemark }]);
  });
});

describe('带费登记的月末快捷租期', () => {
  const dates = { leaseStarttime: '2026-11-30', leaseEndtime: '2027-02-27' };
  const selected = { limitYear: 0, limitMonth: 3, limitDay: 0 };
  const derived = { limitYear: 0, limitMonth: 2, limitDay: 29 };

  it.each([
    ['明确选择三个月', selected, selected],
    ['只提交月数', { limitMonth: '3' }, selected],
    ['登记表单的年、天为空', { limitYear: null, limitMonth: '3', limitDay: '' }, selected],
    ['未填期限', {}, derived],
    ['显式期限与日期不符', { limitMonth: 4 }, derived],
  ] as const)('%s 时按起止日核实期限', (_label, term, expected) => {
    expect(readFeeLease({ ...dates, ...term }).term).toEqual(expected);
  });

  it('三个月租期允许每三个月收取物管费，按同一账期分摊', () => {
    const raw = { ...dates, ...selected, paymentMethod: 3, leasePrice: '1000.00' };
    const lease = readFeeLease(raw);
    const subject = { id: '11111111-0000-4000-8000-000000000001', groupCode: '57', subjectCode: 'tenant_mgmt', subjectName: '物管费' };
    const snapshot = { costName: '物管费', costMethod: 6, costMoney: '86.00', feeSubjectId: subject.id, dicId: null, remark: null };
    const schedule = registrationFeeSchedule(raw, lease, null, '0.00', [{ subject, snapshot }]);

    expect(schedule.preview.stages.map((s) => [s.startDate, s.endDate, s.grossRentAmount, s.otherFeesAmount, s.stageTotalAmount]))
      .toEqual([['2026-11-30', '2027-02-27', '3000.00', '258.00', '3258.00']]);
  });
});

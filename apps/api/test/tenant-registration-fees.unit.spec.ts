import { describe, expect, it } from 'vitest';
import { readRegistrationFeeRows } from '../src/modules/contract/tenant-registration-fees';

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

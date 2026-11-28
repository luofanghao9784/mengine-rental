import { describe, expect, it } from 'vitest';
import {
  grossRentFromLegacyNetPayable,
  landlordPayableStageAdjustments,
  netPayableFromGrossRent,
  readFeeCostMethod,
} from '../src/leasing-rules';

/**
 * 须与 apps/api property-registration.service.ts coerceLandlordOtherFees 保持同一口径。
 */
function coerceLandlordOtherFeesLikeApi(raw: unknown): Array<{ costName: string; costMethod: number; costMoney: string }> {
  if (!Array.isArray(raw)) return [];
  const fees: Array<{ costName: string; costMethod: number; costMoney: string }> = [];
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

describe('readFeeCostMethod', () => {
  it.each([
    [1, 1],
    ['1', 1],
    [' 2 ', 2],
    ['1.0', null],
    [1.5, null],
    ['abc', null],
    [null, null],
    [undefined, null],
    [9007199254740992, 9007199254740992],
  ] as const)('解析 %j → %j', (input, expected) => {
    expect(readFeeCostMethod(input)).toBe(expected);
  });
});

describe('coerceLandlordOtherFees 与 readFeeCostMethod 一致性', () => {
  const table: Array<{ label: string; raw: unknown; expectedMethods: number[] }> = [
    {
      label: '整数与整数字符串均保留',
      raw: [
        { costName: '测试-勿用 扣款A', costMethod: 1, costMoney: '200.00' },
        { costName: '测试-勿用 扣款B', costMethod: '1', costMoney: '100.00' },
      ],
      expectedMethods: [1, 1],
    },
    {
      label: '小数与非法值被忽略',
      raw: [
        { costName: '测试-勿用 无效', costMethod: '1.0', costMoney: '200.00' },
        { costName: '测试-勿用 文字', costMethod: 'abc', costMoney: '50.00' },
        { costName: '测试-勿用 有效', costMethod: 2, costMoney: '80.00' },
      ],
      expectedMethods: [2],
    },
  ];

  it.each(table)('$label', ({ raw, expectedMethods }) => {
    const coerced = coerceLandlordOtherFeesLikeApi(raw);
    expect(coerced.map((row) => row.costMethod)).toEqual(expectedMethods);
    for (const row of coerced) {
      expect(readFeeCostMethod(row.costMethod)).toBe(row.costMethod);
    }
  });
});

describe('costMethod 解析与期 1 手算净额一致', () => {
  const stages = [
    { payCount: 1, startDate: '2027-01-01', endDate: '2027-06-30' },
    { payCount: 2, startDate: '2027-07-01', endDate: '2027-12-31' },
  ];
  const gross = '9000.00';
  const deposit = '3000.00';
  const repair = '500.00';

  it.each([
    { costMethod: 1 as number | string, period1Net: '11300.00' },
    { costMethod: '1', period1Net: '11300.00' },
    { costMethod: '1.0', period1Net: '11500.00' },
  ])('withdraw costMethod=$costMethod → 期1净额 $period1Net', ({ costMethod, period1Net }) => {
    const withdraw = coerceLandlordOtherFeesLikeApi([
      { costName: '测试-勿用 扣除', costMethod, costMoney: '200.00' },
    ]);
    const adjustments = landlordPayableStageAdjustments(stages, {
      hostingStartTime: '2027-01-01',
      hostingEndTime: '2027-12-31',
      depositMoney: deposit,
      extendType: 3,
      extendRepairAmount: repair,
      withdraw,
    });
    const adj = adjustments.find((_, idx) => stages[idx]?.payCount === 1)!;
    const net = netPayableFromGrossRent({
      grossRent: gross,
      depositAmount: adj.depositAmount,
      repairDeduction: adj.repairDeduction,
      otherFeeAdd: adj.otherFeeAdd,
      otherFeeDeduct: adj.otherFeeDeduct,
    });
    expect(net).toBe(period1Net);

    const backGross = grossRentFromLegacyNetPayable({
      netPayableOrReceivable: period1Net,
      depositAmount: adj.depositAmount,
      repairDeduction: adj.repairDeduction,
      otherFeeAdd: adj.otherFeeAdd,
      otherFeeDeduct: adj.otherFeeDeduct,
    });
    expect(backGross).toBe(gross);
  });
});
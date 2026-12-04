import { expect, it } from 'vitest';
import type { Prisma } from '@mengine/database';
import { toDecimal } from '@mengine/domain-rules';
import { resolveEarnestRefundableInTx } from '../src/modules/property/earnest-deposit.helper';

const a = 'aaaaaaaa-0000-4000-8000-000000000001';
const b = 'bbbbbbbb-0000-4000-8000-000000000002';
const room = '测试-勿用-347-房间';
const originalTime = new Date('2026-11-01T00:00:00.000Z');

function contract(extras: Prisma.JsonValue, offsetMs: number, ...amounts: string[]) {
  return { extras, createdAt: new Date(originalTime.getTime() + offsetMs), amounts };
}

// 替身只按查询传入的合同 ID 返回周期行；归属、时间回退和金额运算都走实际 helper。
async function balance(history: ReturnType<typeof contract>[], billId = a, originalExists = true) {
  const contracts = history.map(({ extras, createdAt, amounts }, index) => ({
    id: `测试-勿用-347-合同-${index}`, contractExtrasJson: extras, createdAt,
    items: amounts.map(amount => ({ earnestMoney: toDecimal(amount) })),
  }));
  const tx = {
    contractTreaty: { findMany: () => contracts },
    financeBill: {
      findFirst: () => originalExists ? { createdAt: originalTime } : null,
      findMany: ({ where }: { where: { contractId: { in: string[] } } }) =>
        contracts.filter(row => where.contractId.in.includes(row.id)),
    },
  } as unknown as Prisma.TransactionClient;
  const { usedAmount, refundableAmount } = await resolveEarnestRefundableInTx(tx, room, {
    id: billId, receivableAmount: toDecimal('1000.00'),
  });
  return [usedAmount.toFixed(2), refundableAmount.toFixed(2)];
}

it.each([0, 1])('同房乙合同晚 %i 毫秒：按甲乙各自原单查余额', async offset => {
  const history = [contract({ earnestDeductionBillId: b }, offset, '300.00')];
  expect(await balance(history, b)).toEqual(['300.00', '700.00']);
  expect(await balance(history, a)).toEqual(['0.00', '1000.00']);
});

it('逐份判断：更早明记甲的所有行、同刻旧合同计入，更晚的乙排除', async () => {
  expect(await balance([
    contract({ earnestDeductionBillId: a }, -1, '100.00', '0.01'),
    contract({}, 0, '200.02'),
    contract({ earnestDeductionBillId: b }, 1, '300.04'),
  ])).toEqual(['300.03', '699.97']);
});

const unmarked: Prisma.JsonValue[] = [{}, { earnestDeductionBillId: null }, null, 42, [{ earnestDeductionBillId: b }],
  { earnestDeductionBillId: ' ' }, { earnestDeductionBillId: '测试-勿用-非ID' }, { earnestDeductionBillId: 1 },
];
it.each(unmarked.map(extras => ({ extras })))('没有明确 ID：$extras 按本房原单时间回退', async ({ extras }) => {
  for (const offset of [0, 1]) {
    expect(await balance([contract(extras, offset, '300.00')])).toEqual(['300.00', '700.00']);
  }
  expect(await balance([contract(extras, -1, '300.00')])).toEqual(['0.00', '1000.00']);
  expect(await balance([contract(extras, 1, '300.00')], a, false)).toEqual(['0.00', '1000.00']);
});

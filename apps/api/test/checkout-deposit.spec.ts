import { Prisma } from '@mengine/database';
import { calculateCheckoutPreview } from '@mengine/domain-rules';
import { expect, it, vi } from 'vitest';
import { computeCheckoutDeposit } from '../src/modules/contract/checkout-finalizer';

it.each([
  { lifecycleVersion: 1, expectedDeposit: '125.50', allocationQueries: 0 },
  { lifecycleVersion: 2, expectedDeposit: '0.00', allocationQueries: 1 },
])('退房按第 $lifecycleVersion 版合同规则结算押金', async ({
  lifecycleVersion,
  expectedDeposit,
  allocationQueries,
}) => {
  const findMany = vi.fn().mockResolvedValue([]);
  const tx = { financeFlowAllocation: { findMany } } as unknown as Prisma.TransactionClient;
  const depositMoney = await computeCheckoutDeposit(tx, {
    id: '虚构合同',
    rentType: 'LANDLORD_PAYABLE',
    lifecycleVersion,
    depositMoney: new Prisma.Decimal('125.50'),
  });

  expect(calculateCheckoutPreview({
    depositMoney,
    monthlyRent: '1000.00',
    contractStart: '2026-01-01',
    actualCheckoutDate: '2026-01-01',
    unpaidBillDebtSum: '0.00',
  })).toMatchObject({ depositHeld: expectedDeposit, netRefundOrCollect: expectedDeposit });
  expect(findMany).toHaveBeenCalledTimes(allocationQueries);
});

// 在内存明细上执行 where，避免 mock 无条件返回分摊掩盖旧合同过滤错误。
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return (value as Record<string, unknown>[]).some(part => matches(row, part));
    if (key === 'not') throw Error('not 只能用于标量');
    if (value && typeof value === 'object') {
      if ('not' in value) return row[key] !== value.not;
      return matches(row[key] as Record<string, unknown>, value as Record<string, unknown>);
    }
    return row[key] === value;
  });
}

it('等额换房保留原分摊，旧约读零，受让约只读有效押金 3000', async () => {
  const from = '测试-勿用-原约';
  const to = '测试-勿用-受让约';
  const payment = {
    allocatedAmount: new Prisma.Decimal(3000),
    bill: { contractId: from, deletedAt: null, sourceType: 'CONTRACT_CYCLE' },
    billItem: { level1Code: '121', level2Code: 'deposit', currentRefundContractId: to },
    flow: { tradeDirection: 'RECEIVABLE', isReversed: false, natureCode: 'NORMAL' },
  };
  const rows = [payment, { ...payment, flow: { ...payment.flow, isReversed: true } },
    { ...payment, flow: { ...payment.flow, natureCode: 'REVERSAL' } }];
  const tx = { financeFlowAllocation: { findMany: ({ where }: { where: Record<string, unknown> }) =>
    rows.filter(row => matches(row, where)) } } as unknown as Prisma.TransactionClient;
  const amounts = await Promise.all([from, to].map(id => computeCheckoutDeposit(tx, {
    id, rentType: 'TENANT_RECEIVABLE', lifecycleVersion: 2, depositMoney: new Prisma.Decimal(3000),
  })));
  expect(amounts).toEqual(['0.00', '3000.00']);
});

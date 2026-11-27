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

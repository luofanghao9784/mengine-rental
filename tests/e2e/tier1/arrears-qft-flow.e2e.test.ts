import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS } from '../lib/env.js';
import { ResourceTracker } from '../lib/fixtures.js';

describe('欠款统计：造账 → 部分收款 → 标坏账', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('部分收款后欠款列表出现，标坏账后进入坏账筛选', async () => {
    const { client } = await clientFor('adminAlpha');
    const subjects = assertApiSuccess(
      await client.get<Array<{ id: string }>>('/api/v1/finance/fee-subjects'),
      200,
    );
    const feeSubjectId = subjects[0]?.id;
    const bill = assertApiSuccess(
      await client.post<Record<string, unknown>>('/api/v1/finance/bills', {
        storeId: DEMO_IDS.storePudong,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'TENANT',
        counterpartyName: '测试-勿用 张三',
        propertyAddressSnapshot: '测试-勿用 小区A',
        tradeDate: '2026-02-01',
        items: [{ feeSubjectId, itemTradeDate: '2026-02-01', amount: '3000.00', costBearingParty: 'TENANT' }],
      }),
      [200, 201],
    );
    tracker.trackCustom(`financeBill:${bill.id}`, async () => {
      await client.delete(`/api/v1/finance/bills/${bill.id}`);
    });

    assertApiSuccess(
      await client.post(
        `/api/v1/finance/bills/${bill.id}/settle`,
        {
          paymentMethodCode: 'wechat_pay',
          tradeAmount: '1000.00',
          transactionAt: '2026-02-10T10:00:00.000Z',
          version: bill.version,
        },
        { headers: { 'Idempotency-Key': `arrears-e2e-settle-${randomUUID()}` } },
      ),
      200,
    );

    const arrears = assertApiSuccess(
      await client.get<{
        summary: { unpaidDebtTotal: string };
        items: Array<{ id: string; debtAmount: string }>;
      }>('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'),
      200,
    );
    const row = arrears.items.find((r) => r.id === bill.id);
    expect(row?.debtAmount).toBe('2000.00');

    const refreshed = assertApiSuccess(
      await client.get<{ version: number }>(`/api/v1/finance/bills/${bill.id}`),
      200,
    );
    assertApiSuccess(
      await client.patch(`/api/v1/finance/bills/${bill.id}`, {
        version: refreshed.version,
        isBadDebt: true,
        badDebtRemark: '测试-勿用 E2E坏账',
      }),
      200,
    );

    const badList = assertApiSuccess(
      await client.get<{ items: Array<{ id: string; repaymentStatus: string }> }>(
        '/api/v1/finance/arrears-records?repaymentFilter=BAD_DEBT',
      ),
      200,
    );
    expect(badList.items.some((r) => r.id === bill.id && r.repaymentStatus === 'BAD_DEBT')).toBe(true);
  });
});

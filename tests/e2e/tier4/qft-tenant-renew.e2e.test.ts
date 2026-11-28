import { describe, expect, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';

describe('全房通租客续约 E2E', () => {
  it('续租提示接口返回累计交租字段', async () => {
    const { client } = await clientFor('adminAlpha');
    const list = assertApiSuccess(
      await client.get<Array<{ id: string }>>('/api/v1/contracts?rentType=TENANT_RECEIVABLE&pageSize=1&tab=在租中'),
      200,
    );
  const contractId = list[0]?.id;
    expect(contractId, '种子数据中应存在在租中租客合同').toBeTruthy();
    const hint = assertApiSuccess(
      await client.get<{
        creditRatingLabel: string;
        creditReportConnected: boolean;
        totalRentPayments: number;
        overdueCount: number;
        maxOverdueDays: number;
      }>(`/api/v1/contracts/${contractId}/renewal-hint`),
      200,
    );
    expect(hint).toMatchObject({
      creditRatingLabel: '-',
      creditReportConnected: false,
      totalRentPayments: expect.any(Number),
      overdueCount: expect.any(Number),
      maxOverdueDays: expect.any(Number),
    });
    expect(hint.totalRentPayments).toBeGreaterThanOrEqual(0);
  });
});
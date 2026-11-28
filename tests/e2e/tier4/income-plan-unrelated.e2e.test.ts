import { describe, expect, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { WEB_BASE_URL } from '../lib/env.js';

describe('与房源无关收支计划 E2E', () => {
  it(
    '添加应收计划后列表出现并可删除',
    async () => {
      const { client } = await clientFor('adminAlpha');
      assertApiSuccess(await client.get('/api/v1/auth/me'), 200);
      const stores = assertApiSuccess(await client.get('/api/v1/org/stores'), 200).data as Array<{
        id: string;
        storeName: string;
      }>;
      const storeId = stores[0]?.id;
      expect(storeId).toBeTruthy();

      const create = assertApiSuccess(
        await client.post('/api/v1/finance/income-plans', {
          storeId,
          planDirection: 'RECEIVABLE',
          kindCode: '其他类收入',
          reasonText: '测试-勿用 E2E原因',
          relatedPartyType: '其他',
          relatedPartyName: '测试-勿用 单位',
          totalAmount: '1200.00',
          periodCount: 2,
          intervalMonths: 1,
          payMode: 'EVEN',
          firstDueDate: '2030-01-01',
        }),
        201,
      );
      const planId = create.data.id as string;

      const browser = await CdpBrowser.launch();
      try {
        await browser.loginWebUi('admin@demo.local', undefined, 45_000);
        await browser.goto(`${WEB_BASE_URL}/finance?tab=plan`);
        await browser.waitForText('与房源无关收支计划');
        await browser.clickByText('与房源无关收支计划');
        await browser.waitForText('列表中无数据存在！', 5000).catch(() => undefined);
        await browser.waitForText('测试-勿用 E2E原因', 60_000);
      } finally {
        await browser.close();
      }

      assertApiSuccess(await client.delete(`/api/v1/finance/income-plans/${planId}`), 200);
    },
    180_000,
  );
});
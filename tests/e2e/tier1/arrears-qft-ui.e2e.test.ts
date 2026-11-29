import { randomUUID } from 'node:crypto';
import { describe, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { DEMO_IDS, WEB_BASE_URL } from '../lib/env.js';
import { ResourceTracker } from '../lib/fixtures.js';

describe('欠款统计页面：造账 → 部分收款 → 列表 → 标坏账', () => {
  const tracker = new ResourceTracker();

  it(
    '浏览器走财务欠款 tab',
    async () => {
      const { client } = await clientFor('adminAlpha');
      const subjects = assertApiSuccess(
        await client.get<Array<{ id: string }>>('/api/v1/finance/fee-subjects'),
        200,
      );
      const feeSubjectId = subjects[0]?.id;
      const tag = `ARR-UI-${randomUUID().slice(0, 8)}`;
      const bill = assertApiSuccess(
        await client.post<Record<string, unknown>>('/api/v1/finance/bills', {
          storeId: DEMO_IDS.storePudong,
          tradeDirection: 'RECEIVABLE',
          sourceType: 'MANUAL_ENTRY',
          counterpartyType: 'TENANT',
          counterpartyName: `测试-勿用 UI租客 ${tag}`,
          propertyAddressSnapshot: `测试-勿用 UI地址 ${tag}`,
          tradeDate: '2026-05-01',
          items: [{ feeSubjectId, itemTradeDate: '2026-05-01', amount: '3000.00', costBearingParty: 'TENANT' }],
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
            transactionAt: '2026-05-10T10:00:00.000Z',
            version: bill.version,
          },
          { headers: { 'Idempotency-Key': `arrears-ui-settle-${randomUUID()}` } },
        ),
        200,
      );

      const browser = await CdpBrowser.launch();
      try {
        await browser.loginWebUi('admin@demo.local', undefined, 45_000);
        await browser.goto(`${WEB_BASE_URL}/finance?tab=arrears`);
        await browser.waitForSelector('.mw-saas-sheet');
        await browser.waitForText('他人欠公司', 45_000);
        await browser.waitForText('未还欠款总金额', 45_000);
        await browser.fill('input[placeholder="搜索"]', tag);
        await browser.waitForText('2000.00', 45_000);
        await browser.evaluate((needle: string) => {
          const row = Array.from(document.querySelectorAll('tr')).find((tr) => tr.textContent?.includes(needle));
          if (!row) throw new Error('未找到欠款行');
          const btn = Array.from(row.querySelectorAll('button')).find((b) => b.textContent?.trim() === '坏账');
          if (!(btn instanceof HTMLButtonElement)) throw new Error('未找到坏账按钮');
          btn.click();
        }, tag);
        await browser.waitForText('确认标记坏账');
        await browser.evaluate(() => {
          const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认标记坏账'));
          if (!(btn instanceof HTMLButtonElement)) throw new Error('未找到确认标记坏账');
          btn.click();
        });
        await browser.waitForText('坏账状态已更新', 45_000);
        // 「欠费状态」已由 MwSelect 改为单选「未还｜已还完｜坏账」，点击筛选区的坏账单选。
        await browser.evaluate(() => {
          const radio = document.querySelector<HTMLInputElement>(
            'input[name="arrears-repayment-status"][value="BAD_DEBT"]',
          );
          if (!radio) throw new Error('未找到欠费状态「坏账」单选');
          radio.click();
          if (!radio.checked) throw new Error('欠费状态「坏账」单选未选中');
        });
        await browser.waitForText(tag, 45_000);
        await browser.evaluate((needle: string) => {
          const row = Array.from(document.querySelectorAll('tr')).find((tr) => tr.textContent?.includes(needle));
          if (!row) throw new Error('坏账筛选后未找到欠款行');
          const status = Array.from(row.querySelectorAll('td')).find((td) => td.textContent?.trim() === '坏账');
          if (!status) throw new Error('欠款行的还款状态不是坏账');
        }, tag);
      } finally {
        await browser.close();
      }
    },
    180_000,
  );
});

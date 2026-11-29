import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertApiError, assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { WEB_BASE_URL } from '../lib/env.js';

async function clickButton(browser: CdpBrowser, text: string) {
  await browser.waitForText(text);
  await browser.evaluate((label: string) => {
    const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
    if (!button || button.disabled) throw new Error(`按钮不可用：${label}`);
    button.click();
  }, text);
}

describe('与房源无关收支计划 E2E', () => {
  it(
    '添加应收计划后列表出现并可删除',
    async () => {
      const { client } = await clientFor('adminAlpha');
      assertApiSuccess(await client.get('/api/v1/auth/me'), 200);
      const tag = randomUUID();
      const relatedPartyName = `测试-勿用 单位 ${tag}`;
      const endpoint = '/api/v1/finance/income-plans';
      const findPlans = async () => assertApiSuccess(
        await client.get<{ items: { id: string; reasonText: string; relatedPartyLabel: string }[] }>(
          endpoint,
          { query: { keyword: tag } },
        ), 200,
      ).items;

      const browser = await CdpBrowser.launch();
      try {
        await browser.loginWebUi('admin@demo.local', undefined, 45_000);
        await browser.goto(`${WEB_BASE_URL}/finance?tab=plan`);
        await clickButton(browser, '与房源无关收支计划');
        await browser.fill('input[placeholder="搜索"]', tag);
        await clickButton(browser, '添加计划');
        await browser.selectMwOption('应收种类', '其他类收入');
        await browser.selectMwOption('款项原因', '中介费');
        await browser.fill('input[name="totalAmount"]', '1200.00');
        await browser.fill('.mw-qft-modal input[type="number"]', '2');
        await browser.fill('.mw-qft-modal input[type="date"]', '2030-01-01');
        await browser.selectMwOption('款项关联人', '其他');
        await browser.fill('input[name="relatedPartyName"]', relatedPartyName);
        await clickButton(browser, '生成计划');

        await browser.waitForText(tag);
        const amounts = await browser.evaluate((tag: string) => {
          const row = Array.from(document.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes(tag));
          return row ? Array.from(row.querySelectorAll('td'), (td) => td.textContent) : [];
        }, tag);
        expect(amounts.slice(1, 8)).toEqual([
          '应收',
          '其他类收入',
          '中介费',
          `其他：${relatedPartyName}`,
          '2',
          '1个月',
          '1200.00',
        ]);
        const plans = await findPlans();
        expect(plans).toHaveLength(1);
        expect(plans[0].reasonText).toBe('中介费');
        expect(plans[0].relatedPartyLabel).toBe(`其他：${relatedPartyName}`);

        await browser.evaluate((tag: string) => {
          const row = Array.from(document.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes(tag));
          const button = Array.from(row?.querySelectorAll('button') ?? []).find((b) => b.textContent === '删除');
          if (!button) throw new Error('收支计划行缺少删除按钮');
          button.click();
        }, tag);
        await browser.waitForText('列表中无数据存在！');
        assertApiError(await client.get(`${endpoint}/${plans[0].id}`), 404, 'NOT_FOUND');
      } finally {
        await browser.close();
        for (const plan of await findPlans()) {
          assertApiSuccess(await client.delete(`${endpoint}/${plan.id}`), 200);
        }
      }
    },
    180_000,
  );
});

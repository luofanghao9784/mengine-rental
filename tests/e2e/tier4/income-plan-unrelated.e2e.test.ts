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

/**
 * 打开 MwSelect 前先把触发器滚进可视区，并等到“再滚一次位置也不会变”的稳定态。
 *
 * 弹窗内容区在 1440×900 视口里会轻微溢出（本机实测 scrollHeight 625 / clientHeight 568），
 * cdp-browser 的 click() 会在同一次浏览器调用里先 scrollIntoView 再 click。浏览器把这次
 * 滚动派发成晚一帧的 scroll 事件（实测点击后 7–25ms），MwSelect 的 scroll 监听会因此把
 * 刚打开的下拉关掉；能否在下一条轮询里抢到 option 全看这台机器的时序，所以用例偶发超时。
 *
 * 这里用与 click() 完全相同的 scrollIntoView 反复滚，直到滚动位置连续 3 帧不变、
 * 且触发器可见可点为止。之后 selectMwOption 里的 scrollIntoView 就是空操作，不会再产生
 * 新的 scroll 事件，下拉打开后不会被自己关掉。
 */
async function revealMwSelect(browser: CdpBrowser, ariaLabel: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let reason = '未执行';
  while (Date.now() < deadline) {
    const result = await browser.evaluate((label: string) => new Promise<{ ok: boolean; reason: string }>((resolve) => {
      const trigger = document.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`);
      if (!trigger) {
        resolve({ ok: false, reason: '找不到触发器' });
        return;
      }
      if (trigger.disabled) {
        resolve({ ok: false, reason: '触发器被禁用' });
        return;
      }
      // 先关掉上一个没关掉的 listbox，避免同时存在两个打开的下拉。
      if (document.querySelector('[role="listbox"]')) {
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      }

      const scrollables: Element[] = [];
      for (let node = trigger.parentElement; node; node = node.parentElement) {
        const style = window.getComputedStyle(node);
        if (/auto|scroll/.test(`${style.overflowY}${style.overflowX}`)
          && (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)) {
          scrollables.push(node);
        }
      }
      const snapshot = () => [
        window.scrollX,
        window.scrollY,
        ...scrollables.map((node) => `${node.scrollLeft},${node.scrollTop}`),
      ].join('|');

      const started = Date.now();
      let quietFrames = 0;
      let last = '';
      const step = () => {
        // 与 cdp-browser.click() 同一个调用，inline 也要一致，保证点击时它不再滚动。
        trigger.scrollIntoView({ block: 'center', inline: 'center' });
        const now = snapshot();
        quietFrames = now === last ? quietFrames + 1 : 0;
        last = now;

        const rect = trigger.getBoundingClientRect();
        const hit = rect.width > 0 && rect.height > 0
          ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
          : null;
        const hittable = Boolean(hit) && (hit === trigger || trigger.contains(hit));

        if (quietFrames >= 3 && hittable) {
          resolve({ ok: true, reason: '' });
          return;
        }
        if (Date.now() - started > 1200) {
          resolve({ ok: false, reason: hittable ? `滚动未停稳（${last}）` : '触发器被遮挡或不可点' });
          return;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }), ariaLabel);
    if (result.ok) return;
    reason = result.reason;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`等待 MwSelect("${ariaLabel}") 触发器可见可点超时：${reason}`);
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
        await revealMwSelect(browser, '应收种类');
        await browser.selectMwOption('应收种类', '其他类收入');
        await revealMwSelect(browser, '款项原因');
        await browser.selectMwOption('款项原因', '中介费');
        await browser.fill('input[name="totalAmount"]', '1200.00');
        await browser.fill('.mw-qft-modal input[type="number"]', '2');
        await browser.fill('.mw-qft-modal input[type="date"]', '2030-01-01');
        await revealMwSelect(browser, '款项关联人');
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

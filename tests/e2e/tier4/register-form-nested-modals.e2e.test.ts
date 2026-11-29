import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clientFor } from '../lib/auth.js';
import { assertApiSuccess } from '../lib/api-client.js';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { DEMO_IDS, WEB_BASE_URL } from '../lib/env.js';

const ACTIVE_FORM_DIALOG = 'dialog[open]';
const STRICT_CLICK = { strict: true as const };
const OVERLAP_PROMPT_TITLE = '系统提示';
const OVERLAP_PROMPT_BODY = '该物业地址在整租中已存相同门牌号';
const BILL_PREVIEW_TEXT = '核对房东应付账单明细';

async function strictClick(browser: CdpBrowser, selector: string): Promise<void> {
  await browser.click(selector, STRICT_CLICK);
}

async function waitForHostingStartInDialog(browser: CdpBrowser, expectedStart: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const current = await browser.evaluate(() => {
      const dlg = document.querySelector('dialog[open]');
      const label = Array.from(dlg?.querySelectorAll('label') ?? []).find((l) =>
        (l.textContent ?? '').includes('托管开始'),
      );
      const input = label?.parentElement?.querySelector('input[type="date"]') as HTMLInputElement | null;
      return input?.value ?? '';
    });
    if (current === expectedStart) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  const actual = await browser.evaluate(() => {
    const dlg = document.querySelector('dialog[open]');
    const label = Array.from(dlg?.querySelectorAll('label') ?? []).find((l) =>
      (l.textContent ?? '').includes('托管开始'),
    );
    return (label?.parentElement?.querySelector('input[type="date"]') as HTMLInputElement | null)?.value ?? '';
  });
  throw new Error(`托管开始日未回填为 ${expectedStart}，当前 ${actual}`);
}

async function waitForNoOpenRegisterDialog(browser: CdpBrowser, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await browser.evaluate(() => Boolean(document.querySelector('dialog[open]')));
    if (!open) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`登记 dialog 在 ${timeoutMs}ms 内未关闭`);
}

async function clickDialogButtonByText(browser: CdpBrowser, text: string): Promise<void> {
  const selector = await browser.evaluate((needle: string) => {
    const dlg = document.querySelector('dialog[open]');
    if (!dlg) throw new Error('无打开中的表单 dialog');
    const btn = Array.from(dlg.querySelectorAll('button')).find((b) => (b.textContent ?? '').includes(needle));
    if (!btn) throw new Error(`未找到按钮: ${needle}`);
    btn.setAttribute('data-e2e-target', needle.replace(/\s/g, '_'));
    return `dialog[open] button[data-e2e-target="${needle.replace(/\s/g, '_')}"]`;
  }, text);
  await strictClick(browser, selector);
}

async function closeTopRegisterDialog(browser: CdpBrowser): Promise<void> {
  const cancelSel = await browser.evaluate(() => {
    const dlg = document.querySelector('dialog[open]');
    const btn = Array.from(dlg?.querySelectorAll('button') ?? []).find(
      (b) => (b.textContent ?? '').trim() === '取消',
    ) as HTMLButtonElement | undefined;
    if (!btn) return null;
    btn.setAttribute('data-e2e-form-cancel', '1');
    return 'dialog[open] button[data-e2e-form-cancel]';
  });
  if (cancelSel) {
    await strictClick(browser, cancelSel);
  } else {
    await strictClick(browser, `${ACTIVE_FORM_DIALOG} button[aria-label="关闭表单"]`);
  }

  try {
    await browser.waitForText('放弃未保存', 2500);
    const discardSelector = await browser.evaluate(() => {
      const btn =
        (Array.from(document.querySelectorAll('button')).find((b) => (b.textContent ?? '').trim() === '放弃更改') as
          | HTMLButtonElement
          | undefined) ??
        (Array.from(document.querySelectorAll('button')).find((b) => (b.textContent ?? '').trim() === '确认关闭') as
          | HTMLButtonElement
          | undefined);
      if (!btn) return null;
      btn.setAttribute('data-e2e-discard-close', '1');
      return 'button[data-e2e-discard-close]';
    });
    if (discardSelector) await strictClick(browser, discardSelector);
  } catch {
    // 无脏数据确认层
  }

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const stillOpen = await browser.evaluate(() => Boolean(document.querySelector('dialog[open]')));
    if (!stillOpen) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('登记大表单 dialog 未关闭');
}

async function openRegisterLandlord(browser: CdpBrowser): Promise<void> {
  await browser.goto(`${WEB_BASE_URL}/renting/exclusive-house`);
  await browser.waitForSelector('.mw-qft-table', 15000);
  await browser.waitForText('登记房东', 15000);
  const opened = await browser.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button.mw-btn-primary')) as HTMLElement[];
    const target = btns.find((b) => {
      const t = b.textContent ?? '';
      return t.includes('登记房东') || t.includes('登记项目');
    });
    if (!target) return false;
    target.setAttribute('data-e2e-open-landlord', '1');
    return true;
  });
  expect(opened).toBe(true);
  await strictClick(browser, 'button[data-e2e-open-landlord]');
  await browser.waitForSelector(ACTIVE_FORM_DIALOG, 8000);
}

async function fillLeasedLandlordRequired(browser: CdpBrowser, doorNumber: string): Promise<void> {
  await browser.fill('dialog[open] input[placeholder="如 1001室"]', doorNumber);
  await browser.fill('dialog[open] input[placeholder="请输入真实姓名"]', 'E2E房东');
  await browser.fill('dialog[open] input[placeholder="请输入手机号"]', '13800138901');
}

async function selectCommunityByName(browser: CdpBrowser, communityName: string): Promise<void> {
  const already = await browser.evaluate((name) => {
    const btn = document.querySelector('dialog[open] button[aria-label="所属小区"]');
    return (btn?.textContent ?? '').trim() === name;
  }, communityName);
  if (already) return;

  const comboboxSel = 'dialog[open] button[aria-label="所属小区"]';
  const deadline = Date.now() + 45000;
  let lastErr: string | null = null;
  while (Date.now() < deadline) {
    await strictClick(browser, comboboxSel);
    const optionListVisibleDeadline = Date.now() + 5000;
    while (Date.now() < optionListVisibleDeadline) {
      const hasOption = await browser.evaluate(
        (name) =>
          Array.from(document.querySelectorAll('[role="option"]')).some(
            (el) => (el.textContent ?? '').trim() === name,
          ),
        communityName,
      );
      if (hasOption) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    const optionSel = await browser.evaluate((name) => {
      const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) =>
        (el.textContent ?? '').trim() === name,
      ) as HTMLElement | undefined;
      if (!option) return null;
      option.setAttribute('data-e2e-community-opt', '1');
      return '[data-e2e-community-opt]';
    }, communityName);
    if (optionSel) {
      await strictClick(browser, optionSel);
      return;
    }
    lastErr = `选项列表未渲染「${communityName}」`;
    await browser.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`小区选项「${communityName}」: ${lastErr ?? '超时'}`);
}

async function waitForRemakeBillPrompt(browser: CdpBrowser, timeoutMs = 25000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await browser.evaluate(() => {
      const text = document.body?.innerText ?? '';
      if (text.includes('是否重新生成未结账单')) return 'prompt';
      if (text.includes('保存房东信息失败') || text.includes('提交保存中')) return 'busy';
      return 'wait';
    });
    if (state === 'prompt') return;
    await new Promise((r) => setTimeout(r, 200));
  }
  const snippet = await browser.evaluate(() => (document.body?.innerText ?? '').slice(0, 400));
  throw new Error(`未出现「是否重新生成未结账单」确认层。页面片段: ${snippet}`);
}

async function fillBuilding(browser: CdpBrowser, building: string): Promise<void> {
  const buildingSel = await browser.evaluate(() => {
    const dlg = document.querySelector('dialog[open]');
    const label = Array.from(dlg?.querySelectorAll('label') ?? []).find((l) => (l.textContent ?? '').trim() === '楼栋');
    const input = label?.parentElement?.querySelector('input') as HTMLInputElement | null;
    if (!input) return null;
    input.setAttribute('data-e2e-building', '1');
    return 'dialog[open] input[data-e2e-building]';
  });
  expect(buildingSel, '楼栋输入框').toBeTruthy();
  await browser.fill(buildingSel!, building);
}

async function waitForOverlapDialog(browser: CdpBrowser, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await browser.evaluate(
      ({ title, body, previewText }) => {
        const dlg = document.querySelector('dialog[open]');
        const prompt = Array.from(dlg?.querySelectorAll('[role="dialog"]') ?? []).find((el) => {
          const heading = el.querySelector('h1, h2, h3, h4, h5, h6');
          return (heading?.textContent ?? '').trim() === title;
        });
        if (prompt) {
          return (prompt.textContent ?? '').includes(body) ? 'overlap' : 'title';
        }
        const pageText = document.body?.innerText ?? '';
        if (pageText.includes(previewText)) return 'preview';
        const err = dlg?.querySelector('.bg-\\[\\#fff6f5\\] span')?.textContent?.trim();
        if (err) return `error:${err}`;
        return null;
      },
      { title: OVERLAP_PROMPT_TITLE, body: OVERLAP_PROMPT_BODY, previewText: BILL_PREVIEW_TEXT },
    );
    if (state === 'overlap') return;
    if (state === 'preview') {
      throw new Error(`未出现「${OVERLAP_PROMPT_TITLE}」即进入账单预览（请检查小区/楼栋/门牌是否与种子一致）`);
    }
    if (typeof state === 'string' && state.startsWith('error:')) {
      throw new Error(state.slice('error:'.length));
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`核对账单后未出现「${OVERLAP_PROMPT_TITLE}」及正文「${OVERLAP_PROMPT_BODY}」`);
}

async function clickPropertySubTab(browser: CdpBrowser, label: string): Promise<void> {
  const tabSel = await browser.evaluate((tabLabel: string) => {
    const btn = Array.from(document.querySelectorAll('button')).find(
      (b) => (b.textContent ?? '').trim() === tabLabel,
    ) as HTMLButtonElement | undefined;
    if (!btn) return null;
    btn.setAttribute('data-e2e-property-subtab', tabLabel);
    return `button[data-e2e-property-subtab="${tabLabel}"]`;
  }, label);
  expect(tabSel, `房源子页签「${label}」`).toBeTruthy();
  await strictClick(browser, tabSel!);
  await browser.waitForSelector('.mw-qft-table', 8000);
}

async function openRegisterTenant(browser: CdpBrowser): Promise<void> {
  const roomId = DEMO_IDS.roomAlphaWhole1;
  await browser.waitForSelector(`.mw-qft-table tbody button.mw-qft-btn-register[data-room-id="${roomId}"]`, 15000);
  const regSel = `.mw-qft-table tbody button.mw-qft-btn-register[data-room-id="${roomId}"]`;
  await strictClick(browser, regSel);
  await browser.waitForSelector(ACTIVE_FORM_DIALOG, 15000);
}

async function nestedDialogState(
  browser: CdpBrowser,
  nestedTitle: string,
  titleOnly = false,
): Promise<{ hasNestedTitle: boolean; mainOpen: boolean }> {
  return browser.evaluate(
    ({ title, onlyTitleElements }) => {
      const dlg = document.querySelector('dialog[open]');
      if (!onlyTitleElements) {
        return { hasNestedTitle: (document.body?.innerText ?? '').includes(title), mainOpen: Boolean(dlg) };
      }
      const headings = dlg?.querySelectorAll(
        '[role="dialog"] h1, [role="dialog"] h2, [role="dialog"] h3, [role="dialog"] h4, [role="dialog"] h5, [role="dialog"] h6',
      );
      return {
        hasNestedTitle: Array.from(headings ?? []).some((el) => (el.textContent ?? '').trim() === title),
        mainOpen: Boolean(dlg),
      };
    },
    { title: nestedTitle, onlyTitleElements: titleOnly },
  );
}

async function waitForNestedDialogTitle(browser: CdpBrowser, nestedTitle: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await nestedDialogState(browser, nestedTitle, true)).hasNestedTitle) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for nested dialog title: "${nestedTitle}"`);
}

async function assertNestedDialogClosed(
  browser: CdpBrowser,
  nestedTitle: string,
  options: { titleOnly?: boolean } = {},
): Promise<void> {
  const titleOnly = options.titleOnly === true;
  const openDeadline = Date.now() + 5000;
  while (Date.now() < openDeadline) {
    if ((await nestedDialogState(browser, nestedTitle, titleOnly)).hasNestedTitle) break;
    await new Promise((r) => setTimeout(r, 120));
  }
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const state = await nestedDialogState(browser, nestedTitle, titleOnly);
    if (!state.hasNestedTitle && state.mainOpen) return;
    await new Promise((r) => setTimeout(r, 120));
  }
  const finalState = await nestedDialogState(browser, nestedTitle, titleOnly);
  expect(finalState.hasNestedTitle, `子弹窗「${nestedTitle}」应已关闭`).toBe(false);
  expect(finalState.mainOpen, '主登记 dialog 应保持打开').toBe(true);
}

describe('Tier 4: 登记大表单二级弹窗可点通（CDP 真实点击）', () => {
  it('S7b: 产权信息确认、同住人暂存、同址重叠与重算账单确认', async () => {
    const browser = await CdpBrowser.launch();
    const profileDir = browser.getUserDataDir();
    expect(existsSync(profileDir)).toBe(true);

    const { client: admin } = await clientFor('adminAlpha');
    const billSuffix = Date.now();
    const billHouseCode = `E2E-BILL-${billSuffix}`;
    const billDoor = `E2E-${billSuffix}室`;
    const createHousing = assertApiSuccess(
      await admin.post<{
        id: string;
        houseCode: string;
        landlordContractId: string;
        billCount: number;
      }>('/api/v1/housings/register', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: billHouseCode,
        doorNumber: billDoor,
        building: '9栋',
        landlordNature: 'PERSONAL',
        landlordName: 'E2E账单房东',
        landlordPhone: '13800138888',
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2028-06-30',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 3,
        rooms: [{ roomNumber: '整套', pricingAmount: '3000.00' }],
      }),
      201,
    );
    const billHousingId = createHousing.id;

    const billsBefore = assertApiSuccess(
      await admin.get<{
        landlordContract: {
          hostingEndTime?: string;
          bills: Array<{ id: string; billStatus: string; billTerm: string }>;
        } | null;
      }>(`/api/v1/housings/${billHousingId}/landlord-detail`),
      200,
    );
    const pendingBefore = billsBefore.landlordContract?.bills?.filter((b) => b.billStatus === 'PENDING') ?? [];
    const pendingBeforeIds = new Set(pendingBefore.map((b) => b.id));
    expect(pendingBefore.length).toBeGreaterThan(0);
    expect(billsBefore.landlordContract?.hostingEndTime).toBe('2028-06-30');

    const overlapPreCheck = assertApiSuccess(
      await admin.get<{ hasOverlap: boolean; conflictCount: number }>(
        `/api/v1/housings/check-overlap?${new URLSearchParams({
          communityId: DEMO_IDS.communityAlpha1,
          doorNumber: '1202室',
          building: '5栋',
          hostingStartTime: '2026-01-01',
          hostingEndTime: '2029-01-01',
        }).toString()}`,
      ),
      200,
    );
    expect(overlapPreCheck.hasOverlap, '种子数据应存在 5栋1202室 重叠').toBe(true);

    try {
      await browser.loginWebUi();
      await openRegisterLandlord(browser);

      await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        dlg?.querySelector<HTMLInputElement>('input[value="LEASED_FROM_LANDLORD"]')?.click();
        const scrollHost = dlg?.querySelector('.overflow-y-auto') ?? dlg;
        if (scrollHost) scrollHost.scrollTop = scrollHost.scrollHeight;
      });

      await clickDialogButtonByText(browser, '添加产权信息');
      await waitForNestedDialogTitle(browser, '产权信息', 8000);

      const ownerInputSel = await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        const label = Array.from(dlg?.querySelectorAll('label') ?? []).find(
          (l) => (l.textContent ?? '').trim() === '产权人',
        );
        const input = label?.parentElement?.querySelector('input') as HTMLInputElement | null;
        if (!input) throw new Error('产权人输入框未找到');
        input.setAttribute('data-e2e-owner-name', '1');
        return 'dialog[open] input[data-e2e-owner-name]';
      });
      await browser.fill(ownerInputSel, 'E2E产权测试');
      const certNoSel = await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        const label = Array.from(dlg?.querySelectorAll('label') ?? []).find(
          (l) => (l.textContent ?? '').trim() === '权属证明编号',
        );
        const input = label?.parentElement?.querySelector('input') as HTMLInputElement | null;
        if (!input) throw new Error('权属证明编号输入框未找到');
        input.setAttribute('data-e2e-cert-no', '1');
        return 'dialog[open] input[data-e2e-cert-no]';
      });
      const certNo = `E2E-CERT-${Date.now()}`;
      await browser.fill(certNoSel, certNo);
      await clickDialogButtonByText(browser, '确认');
      await assertNestedDialogClosed(browser, '产权信息', { titleOnly: true });
      await browser.waitForText('已录产权信息 (点击编辑)', 8000);

      await closeTopRegisterDialog(browser);
      await browser.waitForSelector('.mw-qft-table', 8000);

      await openRegisterLandlord(browser);
      await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        dlg?.querySelector<HTMLInputElement>('input[value="LEASED_FROM_LANDLORD"]')?.click();
        const scrollHost = dlg?.querySelector('.overflow-y-auto') ?? dlg;
        if (scrollHost) scrollHost.scrollTop = 0;
      });
      await selectCommunityByName(browser, '示例未来公寓');
      await fillBuilding(browser, '5栋');
      await fillLeasedLandlordRequired(browser, '1202室');
      const doorEcho = await browser.evaluate(
        () =>
          (document.querySelector('dialog[open] input[placeholder="如 1001室"]') as HTMLInputElement | null)?.value ??
          '',
      );
      expect(doorEcho, '门牌号应写入表单状态').toBe('1202室');

      await clickDialogButtonByText(browser, '核对账单后保存');
      await waitForOverlapDialog(browser);
      const overlapPrompt = await browser.evaluate(
        ({ title, body, previewText }) => {
          const dlg = document.querySelector('dialog[open]');
          const prompt = Array.from(dlg?.querySelectorAll('[role="dialog"]') ?? []).find((el) => {
            const heading = el.querySelector('h1, h2, h3, h4, h5, h6');
            return (heading?.textContent ?? '').trim() === title;
          });
          return {
            titleMatched: Boolean(prompt),
            bodyMatched: (prompt?.textContent ?? '').includes(body),
            buttonTexts: Array.from(prompt?.querySelectorAll('button') ?? []).map((b) => (b.textContent ?? '').trim()),
            mainDialogOpen: Boolean(dlg),
            previewVisible: (document.body?.innerText ?? '').includes(previewText),
          };
        },
        { title: OVERLAP_PROMPT_TITLE, body: OVERLAP_PROMPT_BODY, previewText: BILL_PREVIEW_TEXT },
      );
      expect(overlapPrompt.titleMatched, `同址重叠应出现「${OVERLAP_PROMPT_TITLE}」`).toBe(true);
      expect(overlapPrompt.bodyMatched, `同址重叠提示正文应为「${OVERLAP_PROMPT_BODY}」`).toBe(true);
      expect(overlapPrompt.buttonTexts, '同址重叠提示应只有「关闭」按钮').toEqual(['关闭']);
      expect(overlapPrompt.mainDialogOpen, '同址重叠提示出现时主登记 dialog 应保持打开').toBe(true);
      expect(overlapPrompt.previewVisible, '同址重叠时不应进入账单预览').toBe(false);

      const overlapCloseSel = await browser.evaluate((title: string) => {
        const dlg = document.querySelector('dialog[open]');
        const prompt = Array.from(dlg?.querySelectorAll('[role="dialog"]') ?? []).find((el) => {
          const heading = el.querySelector('h1, h2, h3, h4, h5, h6');
          return (heading?.textContent ?? '').trim() === title;
        });
        const btn = Array.from(prompt?.querySelectorAll('button') ?? []).find(
          (b) => (b.textContent ?? '').trim() === '关闭',
        ) as HTMLButtonElement | undefined;
        if (!btn) return null;
        btn.setAttribute('data-e2e-overlap-close', '1');
        return 'dialog[open] [role="dialog"] button[data-e2e-overlap-close]';
      }, OVERLAP_PROMPT_TITLE);
      expect(overlapCloseSel, '同址重叠提示应只有「关闭」按钮').toBeTruthy();
      await strictClick(browser, overlapCloseSel!);
      await assertNestedDialogClosed(browser, OVERLAP_PROMPT_TITLE, { titleOnly: true });
      const afterOverlapClose = await browser.evaluate(
        (previewText: string) => ({
          mainDialogOpen: Boolean(document.querySelector('dialog[open]')),
          previewVisible: (document.body?.innerText ?? '').includes(previewText),
          promptVisible: (document.body?.innerText ?? '').includes('该物业地址在整租中已存相同门牌号'),
        }),
        BILL_PREVIEW_TEXT,
      );
      expect(afterOverlapClose.mainDialogOpen, '关闭同址重叠提示后主登记 dialog 仍应打开').toBe(true);
      expect(afterOverlapClose.previewVisible, '关闭同址重叠提示后不应进入账单预览').toBe(false);
      expect(afterOverlapClose.promptVisible, '关闭同址重叠提示后提示应消失').toBe(false);

      await closeTopRegisterDialog(browser);
      await browser.waitForSelector('.mw-qft-table', 8000);

      await clickPropertySubTab(browser, '房东信息');
      const rowSel = await browser.evaluate((code: string) => {
        const row = Array.from(document.querySelectorAll('.mw-qft-table tbody tr')).find((tr) =>
          (tr.textContent ?? '').includes(code),
        ) as HTMLTableRowElement | undefined;
        if (!row) return null;
        const moreBtn = row.querySelector('button.mw-qft-btn-more') as HTMLButtonElement | null;
        if (!moreBtn) return null;
        moreBtn.setAttribute('data-e2e-bill-more', '1');
        return '.mw-qft-table tbody button[data-e2e-bill-more]';
      }, billHouseCode);
      expect(rowSel, `应找到测试房源 ${billHouseCode}`).toBeTruthy();
      await strictClick(browser, rowSel!);
      await browser.waitForText('房东管理', 8000);
      const editSel = await browser.evaluate(() => {
        const pop = document.querySelector('.mw-popover.fixed');
        const btn = Array.from(pop?.querySelectorAll('button') ?? []).find((b) =>
          (b.textContent ?? '').includes('修改房东'),
        ) as HTMLButtonElement | undefined;
        if (!btn) return null;
        btn.setAttribute('data-e2e-edit-landlord', '1');
        return 'button[data-e2e-edit-landlord]';
      });
      expect(editSel, '房东信息行操作菜单应含「修改房东」').toBeTruthy();
      await strictClick(browser, editSel!);
      await browser.waitForSelector(ACTIVE_FORM_DIALOG, 10000);
      await waitForHostingStartInDialog(browser, '2026-01-01', 20000);

      const fiveYearChipSel = await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        const btn = Array.from(dlg?.querySelectorAll('button') ?? []).find(
          (b) => (b.textContent ?? '').trim() === '5年',
        ) as HTMLButtonElement | undefined;
        if (!btn) return null;
        btn.setAttribute('data-e2e-term-5y', '1');
        return 'dialog[open] button[data-e2e-term-5y]';
      });
      expect(fiveYearChipSel, '托管期限快捷「5年」按钮').toBeTruthy();
      await strictClick(browser, fiveYearChipSel!);
      const extendedEnd = await browser.evaluate(
        () =>
          (
            document.querySelector('dialog[open] input[data-e2e-hosting-end]') as HTMLInputElement | null
          )?.value ??
          (() => {
            const dlg = document.querySelector('dialog[open]');
            const label = Array.from(dlg?.querySelectorAll('label') ?? []).find((l) =>
              (l.textContent ?? '').includes('托管结束日期'),
            );
            return (label?.parentElement?.querySelector('input[type="date"]') as HTMLInputElement | null)?.value ?? '';
          })(),
      );
      expect(extendedEnd, `托管结束日应为 2030-12-31，实际 ${extendedEnd}`).toBe('2030-12-31');
      await clickDialogButtonByText(browser, '核对账单后保存');
      await browser.waitForText('核对房东应付账单明细', 20000);
      await clickDialogButtonByText(browser, '确认保存修改');
      await waitForRemakeBillPrompt(browser);
      const remakeSel = await browser.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('button')).find((b) =>
          (b.textContent ?? '').includes('重算未结账单并保存'),
        ) as HTMLButtonElement | undefined;
        if (!btn) return null;
        btn.setAttribute('data-e2e-remake-bills', '1');
        return 'button[data-e2e-remake-bills]';
      });
      expect(remakeSel).toBeTruthy();
      await strictClick(browser, remakeSel!);
      await waitForNoOpenRegisterDialog(browser, 25000);

      type LandlordDetailBill = { id: string; billStatus: string; billTerm?: string; tradeDate?: string };
      type LandlordDetailAfter = {
        landlordContract?: {
          hostingEndTime?: string;
          bills: LandlordDetailBill[];
        };
      };
      let billsAfter: LandlordDetailAfter | null = null;
      const pollDeadline = Date.now() + 30000;
      while (Date.now() < pollDeadline) {
        billsAfter = assertApiSuccess(
          await admin.get<LandlordDetailAfter>(`/api/v1/housings/${billHousingId}/landlord-detail`),
          200,
        );
        const lc = billsAfter.landlordContract;
        const cancelled = lc?.bills?.filter((b) => b.billStatus === 'CANCELLED') ?? [];
        const pending = lc?.bills?.filter((b) => b.billStatus === 'PENDING') ?? [];
        const freshPending = pending.filter((b) => !pendingBeforeIds.has(b.id));
        const extended = lc?.hostingEndTime === '2030-12-31';
        if (extended && cancelled.length > 0 && freshPending.length > 0) {
          break;
        }
        await new Promise((r) => setTimeout(r, 400));
      }
      expect(billsAfter, '重算账单后 landlord-detail 应可读取').toBeTruthy();
      const lcAfter = billsAfter!.landlordContract;
      expect(lcAfter?.hostingEndTime, '托管结束日应为 2030-12-31').toBe('2030-12-31');
      const pendingAfter = lcAfter?.bills?.filter((b) => b.billStatus === 'PENDING') ?? [];
      const cancelledAfter = lcAfter?.bills?.filter((b) => b.billStatus === 'CANCELLED') ?? [];
      expect(cancelledAfter.length, '原未结账单应被作废为 CANCELLED').toBeGreaterThan(0);
      expect(pendingAfter.length).toBeGreaterThan(pendingBefore.length);
      expect(
        pendingAfter.some((b) => !pendingBeforeIds.has(b.id)),
        '应生成新的未结账单',
      ).toBe(true);

      await clickPropertySubTab(browser, '房间信息');
      await openRegisterTenant(browser);
      await browser.waitForText('网约人 / 同住人', 15000);
      const cohabitantOpenSel = await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        const btn = Array.from(dlg?.querySelectorAll('button') ?? []).find((b) =>
          (b.textContent ?? '').includes('网约人 / 同住人'),
        ) as HTMLButtonElement | undefined;
        if (!btn) return null;
        btn.setAttribute('data-e2e-open-cohabitants', '1');
        return 'dialog[open] button[data-e2e-open-cohabitants]';
      });
      expect(cohabitantOpenSel).toBeTruthy();
      await strictClick(browser, cohabitantOpenSel!);
      await browser.waitForText('同住人信息登记', 15000);

      await clickDialogButtonByText(browser, '新增同住人');
      const coNameSel = await browser.evaluate(() => {
        const dlg = document.querySelector('dialog[open]');
        const input = dlg?.querySelector<HTMLInputElement>('input[placeholder="姓名"]');
        if (!input) throw new Error('同住人姓名输入框未找到');
        input.setAttribute('data-e2e-co-name', '1');
        return 'dialog[open] input[data-e2e-co-name]';
      });
      await browser.fill(coNameSel, 'E2E同住人');
      await clickDialogButtonByText(browser, '确认暂存');
      await assertNestedDialogClosed(browser, '同住人信息登记');
      await browser.waitForText('网约人 / 同住人 (1)', 8000);

      expect(browser.getConsoleErrors()).toEqual([]);
      expect(browser.getPageErrors()).toEqual([]);
      expect(browser.getHttp5xxErrors()).toEqual([]);
    } finally {
      await assertApiSuccess(await admin.post(`/api/v1/housings/${billHousingId}/soft-delete`, {}), [200, 201, 204]);
      await browser.close();
    }

    expect(existsSync(profileDir)).toBe(false);
  });
});
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { DEMO_IDS, WEB_BASE_URL } from '../lib/env.js';

async function assertMengineVisualStyle(browser: CdpBrowser, contextLabel: string): Promise<void> {
  const styleAudit = await browser.evaluate(() => {
    const rootStyle = window.getComputedStyle(document.documentElement);
    const bodyStyle = window.getComputedStyle(document.body);
    const sheet = document.querySelector('.mw-saas-sheet');
    const sheetStyle = sheet ? window.getComputedStyle(sheet) : null;
    const primaryBtn = document.querySelector('.mw-btn-primary');
    const primaryBtnStyle = primaryBtn ? window.getComputedStyle(primaryBtn) : null;
    const tabularEl = document.querySelector('.tabular-nums');
    const tabularStyle = tabularEl ? window.getComputedStyle(tabularEl) : null;
    const bodyText = document.body?.innerText ?? '';
    const portalRoot = document.querySelector('nextjs-portal')?.shadowRoot ?? null;
    // The dev indicator's stylesheet mentions these selectors. Only a real overlay element counts.
    const hasErrorOverlay = Boolean(
      portalRoot?.querySelector(
        '[data-nextjs-dialog], .nextjs-container-errors-header, [data-nextjs-error-overlay]',
      ),
    );
    const hasNextError =
      bodyText.includes('Application error: a client-side exception') ||
      bodyText.includes('Unhandled Runtime Error') ||
      bodyText.includes('This page could not be found') ||
      hasErrorOverlay;

    return {
      mwPrimaryVar: rootStyle.getPropertyValue('--mw-primary').trim().toLowerCase(),
      bodyBg: bodyStyle.backgroundColor,
      bodyColor: bodyStyle.color,
      hasSheet: Boolean(sheet),
      sheetBg: sheetStyle?.backgroundColor ?? null,
      sheetRadius: sheetStyle?.borderRadius ?? null,
      primaryBtnBg: primaryBtnStyle?.backgroundColor ?? null,
      hasTabularEl: Boolean(tabularEl),
      tabularVariantNumeric: tabularStyle?.fontVariantNumeric ?? null,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      hasNextError,
    };
  });

  expect(styleAudit.hasNextError, `${contextLabel}: unexpected Next.js error / 404 overlay`).toBe(false);
  expect(styleAudit.hasSheet, `${contextLabel}: missing .mw-saas-sheet container`).toBe(true);
  expect(styleAudit.mwPrimaryVar, `${contextLabel}: --mw-primary token mismatch`).toBe('#245ce5');
  expect(styleAudit.bodyBg, `${contextLabel}: body background mismatch`).toBe('rgb(244, 246, 251)');
  expect(styleAudit.bodyColor, `${contextLabel}: body ink color mismatch`).toBe('rgb(25, 27, 46)');
  expect(styleAudit.sheetBg, `${contextLabel}: .mw-saas-sheet background mismatch`).toBe('rgb(255, 255, 255)');
  expect(styleAudit.sheetRadius, `${contextLabel}: .mw-saas-sheet border-radius mismatch`).toBe('12px');
  if (styleAudit.primaryBtnBg !== null) {
    expect(styleAudit.primaryBtnBg, `${contextLabel}: .mw-btn-primary background mismatch`).toBe('rgb(36, 92, 229)');
  }
  if (styleAudit.hasTabularEl) {
    expect(styleAudit.tabularVariantNumeric, `${contextLabel}: .tabular-nums fontVariantNumeric`).toContain(
      'tabular-nums',
    );
  }
  expect(
    styleAudit.scrollWidth,
    `${contextLabel}: horizontal overflow detected (${styleAudit.scrollWidth} > ${styleAudit.innerWidth + 1})`,
  ).toBeLessThanOrEqual(styleAudit.innerWidth + 1);
}

/** PR6+ 大表单使用 QftFormDialog（原生 dialog），详情等仍可能为 div[role=dialog] */
const ACTIVE_MODAL_SELECTOR = 'dialog[open], div[role="dialog"][aria-modal="true"]';

async function openLeasingMenu(browser: CdpBrowser) {
  const selector = 'nav[aria-label="租赁管理"]';
  await browser.click('button[aria-label="租赁管理"]');
  await browser.waitForSelector(selector);
  return browser.evaluate((menuSelector: string) => {
    const menu = document.querySelector<HTMLElement>(menuSelector);
    return {
      text: menu?.innerText ?? '',
      labels: Array.from(menu?.querySelectorAll('a') ?? [], (link) => link.innerText.trim()),
    };
  }, selector);
}

describe('Tier 4: Headless Chrome Web UI Smoke & mengine-rental Style Audit (S7 .. S8)', () => {
  it('S7: Core Leasing Views, Modals & mengine-rental Visual Style Check (WHOLE / JOINT / CENTRALIZED)', async () => {
    const browser = await CdpBrowser.launch();
    const profileDir = browser.getUserDataDir();
    expect(existsSync(profileDir)).toBe(true);

    try {
      // 1. Login via /login UI and verify redirect to /dashboard + localStorage tokens
      await browser.loginWebUi('admin@demo.local', 'DemoPass123!');
      const loginState = await browser.evaluate(() => {
        const head = JSON.parse(window.localStorage.getItem('mengine_auth_session_v2') ?? 'null');
        const session = JSON.parse(window.localStorage.getItem('mengine_auth_session_v2:tokens:' + head?.sessionId) ?? 'null');
        return {
          pathname: window.location.pathname,
          activeSession: head?.scoped === true && typeof head.sessionId === 'string' && head.sessionId.length > 0
            && window.localStorage.getItem('mengine_auth_session_v2:revoked:' + head.sessionId) === '0',
          hasAccessToken: typeof session?.accessToken === 'string' && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(session.accessToken),
          hasRefreshToken: typeof session?.refreshToken === 'string' && /^[0-9a-f]{96}$/.test(session.refreshToken),
          legacyAccessIsIsolated: window.localStorage.getItem('mengine_access_token') === 'session-v2-isolated',
          legacyRefreshIsIsolated: window.localStorage.getItem('mengine_refresh_token') === 'session-v2-isolated',
        };
      });
      expect(loginState.pathname).toBe('/dashboard');
      expect(loginState.activeSession).toBe(true);
      expect(loginState.hasAccessToken).toBe(true);
      expect(loginState.hasRefreshToken).toBe(true);
      expect(loginState.legacyAccessIsIsolated).toBe(true);
      expect(loginState.legacyRefreshIsIsolated).toBe(true);

      // 2. 打开租赁管理二级菜单，检查标题和三种房源管理入口
      const leasingMenu = await openLeasingMenu(browser);
      expect(leasingMenu.text.split('\n')).toContain('租赁管理');
      expect(leasingMenu.labels).toEqual(expect.arrayContaining(['整租管理', '合租管理', '集中管理']));

      // 3. Visit 整租 / 合租独立列表页
      await browser.goto(`${WEB_BASE_URL}/renting/exclusive-house`);
      await browser.waitForSelector('.mw-saas-sheet', 8000);
      await browser.waitForSelector('.mw-qft-table', 8000);
      await assertMengineVisualStyle(browser, '/renting/exclusive-house');

      await browser.goto(`${WEB_BASE_URL}/renting/shared-house`);
      await browser.waitForSelector('.mw-saas-sheet', 8000);
      await browser.waitForSelector('.mw-qft-table', 8000);
      await assertMengineVisualStyle(browser, '/renting/shared-house');

      // Switch view modes: table -> grid (房态图) -> classic (经典模式) -> table (简约模式)
      await browser.click('button[title="房态图"]');
      await new Promise((r) => setTimeout(r, 250));
      await browser.click('button[title="经典模式"]');
      await new Promise((r) => setTimeout(r, 250));
      await browser.click('button[title="简约模式"]');
      await browser.waitForSelector('.mw-qft-table', 6000);

      // Open <MwSelect aria-label="店面筛选"> -> assert role="listbox" opens & select 全部店面
      await browser.click('button[role="combobox"][aria-label="店面筛选"]');
      await browser.waitForSelector('div[role="listbox"]', 4000);
      await browser.click('div[role="listbox"] button[role="option"]');

      // PR5：点击指定房间的「查看」，弹窗 data-room-id 必须与按钮一致
      const targetRoomId = DEMO_IDS.roomAlphaJointA;
      const viewSelector = `button.mw-qft-btn-view[data-room-id="${targetRoomId}"]`;
      await browser.waitForSelector(viewSelector, 12_000);
      await browser.click(viewSelector);
      await browser.waitForSelector('div[role="dialog"][aria-modal="true"]', 8000);
      await browser.waitForSelector('div[role="dialog"][aria-modal="true"] h3', 8000);
      const modalCheck = await browser.evaluate(() => {
        const dlg = document.querySelector('div[role="dialog"][aria-modal="true"]');
        const aside = dlg?.querySelector('aside');
        const text = dlg?.textContent ?? '';
        const dialogRoomId = dlg?.getAttribute('data-room-id') ?? '';
        return {
          hasDialog: Boolean(dlg),
          dialogRoomId,
          hasRightRail: Boolean(aside),
          hasRoomInfoTab: text.includes('房间信息'),
          hasBasicSection: text.includes('基本信息'),
          hasMediaRail: text.includes('媒体 / 设备'),
        };
      });
      expect(modalCheck.hasDialog).toBe(true);
      expect(modalCheck.dialogRoomId, '弹窗 data-room-id 必须与点击的房间 id 一致').toBe(targetRoomId);
      expect(modalCheck.hasRightRail).toBe(true);
      expect(modalCheck.hasRoomInfoTab).toBe(true);
      expect(modalCheck.hasBasicSection).toBe(true);
      expect(modalCheck.hasMediaRail).toBe(true);
      await browser.click('div[role="dialog"][aria-modal="true"] button[aria-label*="关闭"]');
      await new Promise((r) => setTimeout(r, 200));
      const dialogGone = await browser.evaluate(
        () => !document.querySelector('div[role="dialog"][aria-modal="true"]'),
      );
      expect(dialogGone).toBe(true);

      // Click + 登记房东 -> opens modal cleanly -> close it
      const clickedRegister = await browser.evaluate(() => {
        const btns = Array.from(document.querySelectorAll('button.mw-btn-primary')) as HTMLElement[];
        const target = btns.find((b) => {
          const txt = b.textContent ?? '';
          return txt.includes('登记房东') || txt.includes('登记项目');
        });
        if (!target) return false;
        target.click();
        return true;
      });
      expect(clickedRegister).toBe(true);
      await browser.waitForSelector(ACTIVE_MODAL_SELECTOR, 8000);
      const registerModalOpened = await browser.evaluate(() => {
        const dlg =
          document.querySelector('dialog[open]') ??
          document.querySelector('div[role="dialog"][aria-modal="true"]');
        const txt = dlg?.textContent ?? '';
        return Boolean(
          dlg &&
            (txt.includes('登记房东') ||
              txt.includes('项目基本信息') ||
              txt.includes('登记租客信息录入') ||
              txt.includes('录入新房源') ||
              txt.includes('核对账单') ||
              txt.includes('取消')),
        );
      });
      expect(registerModalOpened).toBe(true);
      // Close register modal cleanly
      await browser.evaluate(() => {
        const dlg =
          document.querySelector('dialog[open]') ??
          document.querySelector('div[role="dialog"][aria-modal="true"]');
        const closeBtn = Array.from(dlg?.querySelectorAll('button') ?? []).find((b) => {
          const t = (b.textContent ?? '').trim();
          const al = b.getAttribute('aria-label') ?? '';
          return t === '取消' || al.includes('关闭');
        }) as HTMLElement | undefined;
        closeBtn?.click();
      });

      // 4. Visit 集中管理并验证项目信息子页签
      await browser.goto(`${WEB_BASE_URL}/renting/centralized-house`);
      await browser.waitForSelector('.mw-saas-sheet', 8000);
      const centralizedTabCheck = await browser.evaluate(() => {
        const sheet = document.querySelector('.mw-saas-sheet');
        return (sheet?.textContent ?? '').includes('项目信息');
      });
      expect(centralizedTabCheck, '集中管理必须显示「项目信息」子页签').toBe(true);
      await assertMengineVisualStyle(browser, '/renting/centralized-house');

      // 页面流程完成后，验证浏览器持久化的刷新凭据确实能换取服务端令牌。
      const refreshStatus = await browser.evaluate(async () => {
        const head = JSON.parse(window.localStorage.getItem('mengine_auth_session_v2') ?? 'null');
        const session = JSON.parse(window.localStorage.getItem('mengine_auth_session_v2:tokens:' + head?.sessionId) ?? 'null');
        const result = await fetch('/api/v1/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: session?.refreshToken }),
        });
        return result.status;
      });
      expect(refreshStatus).toBe(200);
      expect(browser.getConsoleErrors()).toEqual([]);
      expect(browser.getPageErrors()).toEqual([]);
      expect(browser.getHttp5xxErrors()).toEqual([]);
    } finally {
      await browser.close();
    }

    expect(existsSync(profileDir)).toBe(false);
  });

  it('S8: All Remaining 租赁管理 Submenus & New M5 Routes Smoke + Style Audit', async () => {
    const browser = await CdpBrowser.launch();
    const profileDir = browser.getUserDataDir();
    expect(existsSync(profileDir)).toBe(true);

    try {
      await browser.loginWebUi('admin@demo.local', 'DemoPass123!');
      const { labels } = await openLeasingMenu(browser);
      const requiredMenus = [
        '整租管理',
        '合租管理',
        '集中管理',
        '储备房源',
        '储备客源',
        '巡房管理',
        '维修保洁',
        '智能硬件',
      ];
      expect(labels, '租赁管理二级菜单应仅包含八个入口').toEqual(expect.arrayContaining(requiredMenus));
      expect(labels).toHaveLength(requiredMenus.length);

      const routes = [
        '/crm?tab=housings',
        '/crm?tab=customers',
        '/patrol',
        '/work-orders',
        '/iot',
        '/property-verify',
        '/hotel-orders',
        '/contracts',
        '/decorate-report',
        '/suppliers',
        '/assets',
      ];

      for (const route of routes) {
        await browser.goto(`${WEB_BASE_URL}${route}`);
        await browser.waitForSelector('.mw-saas-sheet', 4500);
        await assertMengineVisualStyle(browser, route);
      }

      expect(browser.getConsoleErrors()).toEqual([]);
      expect(browser.getPageErrors()).toEqual([]);
      expect(browser.getHttp5xxErrors()).toEqual([]);
    } finally {
      await browser.close();
    }

    expect(existsSync(profileDir)).toBe(false);
  });
});

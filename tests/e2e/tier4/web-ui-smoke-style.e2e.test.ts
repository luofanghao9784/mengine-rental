import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { WEB_BASE_URL } from '../lib/env.js';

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

async function expandSidebarIfCollapsed(browser: CdpBrowser): Promise<void> {
  const expandBtnExists = await browser.evaluate(() =>
    Boolean(document.querySelector('button[aria-label="展开导航菜单"]')),
  );
  if (expandBtnExists) {
    await browser.click('button[aria-label="展开导航菜单"]');
    await browser.waitForText('租赁管理', 5000);
  }
}

describe('Tier 4: Headless Chrome Web UI Smoke & mengine-rental Style Audit (S7 .. S8)', () => {
  it('S7: Core Leasing Views, Modals & mengine-rental Visual Style Check (WHOLE / JOINT / CENTRALIZED)', async () => {
    const browser = await CdpBrowser.launch();
    const profileDir = browser.getUserDataDir();
    expect(existsSync(profileDir)).toBe(true);

    try {
      // 1. Login via /login UI and verify redirect to /dashboard + localStorage tokens
      await browser.loginWebUi('admin@demo.local', 'DemoPass123!');
      const loginState = await browser.evaluate(() => ({
        pathname: window.location.pathname,
        accessToken: window.localStorage.getItem('mengine_access_token'),
        refreshToken: window.localStorage.getItem('mengine_refresh_token'),
      }));
      expect(loginState.pathname).toBe('/dashboard');
      expect(loginState.accessToken).toBeTruthy();
      expect(loginState.refreshToken).toBeTruthy();

      // 2. Expand sidebar and verify 租赁管理 + 3 property mode sub-items
      await expandSidebarIfCollapsed(browser);
      const sidebarText = await browser.evaluate(() => document.body.innerText);
      expect(sidebarText).toContain('租赁管理');
      expect(sidebarText).toContain('整租管理');
      expect(sidebarText).toContain('合租管理');
      expect(sidebarText).toContain('集中管理');

      // 3. Visit /property?mode=WHOLE and /property?mode=JOINT
      await browser.goto(`${WEB_BASE_URL}/property?mode=WHOLE`);
      await browser.waitForSelector('.mw-saas-sheet', 8000);
      await browser.waitForSelector('.mw-qft-table', 8000);
      await assertMengineVisualStyle(browser, '/property?mode=WHOLE');

      await browser.goto(`${WEB_BASE_URL}/property?mode=JOINT`);
      await browser.waitForSelector('.mw-saas-sheet', 8000);
      await browser.waitForSelector('.mw-qft-table', 8000);
      await assertMengineVisualStyle(browser, '/property?mode=JOINT');

      // Switch view modes: table -> grid (房态图) -> classic (经典模式) -> table (简约模式)
      await browser.click('button[title="房态图"]');
      await new Promise((r) => setTimeout(r, 250));
      await browser.click('button[title="经典模式"]');
      await new Promise((r) => setTimeout(r, 250));
      await browser.click('button[title="简约模式（列表）"]');
      await browser.waitForSelector('.mw-qft-table', 6000);

      // Open <MwSelect aria-label="店面筛选"> -> assert role="listbox" opens & select 全部店面
      await browser.click('button[role="combobox"][aria-label="店面筛选"]');
      await browser.waitForSelector('div[role="listbox"]', 4000);
      await browser.click('div[role="listbox"] button[role="option"]');

      // Click room 查看 -> opens <QftDetailModal /> (role="dialog") with tabs & right rail -> close
      await browser.waitForSelector('.mw-qft-btn-view', 6000);
      await browser.click('.mw-qft-btn-view');
      await browser.waitForSelector('div[role="dialog"][aria-modal="true"]', 6000);
      const modalCheck = await browser.evaluate(() => {
        const dlg = document.querySelector('div[role="dialog"][aria-modal="true"]');
        const aside = dlg?.querySelector('aside');
        const text = dlg?.textContent ?? '';
        return {
          hasDialog: Boolean(dlg),
          hasRightRail: Boolean(aside),
          hasRoomInfoTab: text.includes('房间信息'),
        };
      });
      expect(modalCheck.hasDialog).toBe(true);
      expect(modalCheck.hasRightRail).toBe(true);
      expect(modalCheck.hasRoomInfoTab).toBe(true);
      await browser.click('div[role="dialog"][aria-modal="true"] button[aria-label*="关闭"]');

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
      await new Promise((r) => setTimeout(r, 250));
      const registerModalOpened = await browser.evaluate(() => {
        const dlg =
          document.querySelector('div[role="dialog"][aria-modal="true"]') ??
          document.querySelector('div.fixed.inset-0');
        const txt = dlg?.textContent ?? '';
        return Boolean(
          dlg && (txt.includes('登记房东') || txt.includes('项目基本信息') || txt.includes('录入新房源') || txt.includes('取消')),
        );
      });
      expect(registerModalOpened).toBe(true);
      // Close register modal cleanly
      await browser.evaluate(() => {
        const dlg =
          document.querySelector('div[role="dialog"][aria-modal="true"]') ??
          document.querySelector('div.fixed.inset-0');
        const closeBtn = Array.from(dlg?.querySelectorAll('button') ?? []).find((b) => {
          const t = (b.textContent ?? '').trim();
          const al = b.getAttribute('aria-label') ?? '';
          return t === '取消' || al.includes('关闭');
        }) as HTMLElement | undefined;
        closeBtn?.click();
      });

      // 4. Visit /property?mode=CENTRALIZED and verify 项目信息 sub-tab & visual style
      await browser.goto(`${WEB_BASE_URL}/property?mode=CENTRALIZED`);
      await browser.waitForSelector('.mw-saas-sheet', 8000);
      const centralizedTabCheck = await browser.evaluate(() => {
        const sheet = document.querySelector('.mw-saas-sheet');
        return (sheet?.textContent ?? '').includes('项目信息');
      });
      expect(centralizedTabCheck, '集中管理 (/property?mode=CENTRALIZED) 必须显示「项目信息」子页签').toBe(true);
      await assertMengineVisualStyle(browser, '/property?mode=CENTRALIZED');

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
      await expandSidebarIfCollapsed(browser);

      // Verify live QFT 8 visible sidebar submenu items under 租赁管理 (and hidden add-on routes are not shown in sidebar)
      const sidebarLabels = await browser.evaluate(() => document.querySelector('aside')?.innerText ?? '');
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
      for (const label of requiredMenus) {
        expect(sidebarLabels, `侧边栏「租赁管理」缺少子菜单: ${label}`).toContain(label);
      }
      const hiddenAddonMenus = ['批量核验', '酒店订单', '装修报表', '供应商', '资产管理'];
      for (const label of hiddenAddonMenus) {
        expect(sidebarLabels, `侧边栏「租赁管理」不应展示现网未开通扩展菜单: ${label}`).not.toContain(label);
      }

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

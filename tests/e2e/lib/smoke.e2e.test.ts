import { existsSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { ApiClient, assertApiError, assertApiSuccess } from './api-client.js';
import { clientFor, loginRole } from './auth.js';
import { CdpBrowser } from './cdp-browser.js';
import { DEMO_IDS, WEB_BASE_URL } from './env.js';
import {
  ResourceTracker,
  createTempHousingAndRoom,
  generateChineseIdCard,
  uniqueTag,
} from './fixtures.js';

describe('E2E Test Infrastructure Smoke Suite', () => {
  const tracker = new ResourceTracker();

  afterAll(async () => {
    await tracker.cleanupAll();
  });

  it('verifies API auth sessions, envelope contract, and Alpha/Beta RLS isolation', async () => {
    const anon = new ApiClient();
    const unauthRes = await anon.get('/api/v1/auth/me');
    const unauthErr = assertApiError(unauthRes, 401, 'UNAUTHORIZED');
    expect(unauthErr.message).toBeTruthy();

    const [alphaSession, betaSession, agentSession] = await Promise.all([
      loginRole('adminAlpha'),
      loginRole('adminBeta'),
      loginRole('agentAlpha'),
    ]);

    expect(alphaSession.companyId).toBe(DEMO_IDS.companyAlpha);
    expect(betaSession.companyId).toBe(DEMO_IDS.companyBeta);
    expect(agentSession.companyId).toBe(DEMO_IDS.companyAlpha);
    expect(alphaSession.me.isSuperManager).toBe(true);
    expect(agentSession.me.isSuperManager).toBe(false);

    // Concurrent Alpha and Beta tokens remain valid without invalidating each other
    const alphaClient = new ApiClient({ token: alphaSession.accessToken });
    const betaClient = new ApiClient({ token: betaSession.accessToken });

    const alphaRoomRes = await alphaClient.get(`/api/v1/rooms/${DEMO_IDS.roomAlphaJointA}`);
    const alphaRoom = assertApiSuccess(alphaRoomRes, 200);
    expect(alphaRoom.id).toBe(DEMO_IDS.roomAlphaJointA);

    const crossTenantRes = await betaClient.get(`/api/v1/rooms/${DEMO_IDS.roomAlphaJointA}`);
    assertApiError(crossTenantRes, 404, 'NOT_FOUND');
  });

  it('verifies uniqueTag, Chinese ID checksum generator, and ResourceTracker housing lifecycle', async () => {
    const tag1 = uniqueTag('smoke');
    const tag2 = uniqueTag('smoke');
    expect(tag1).not.toBe(tag2);

    const ref = new Date(Date.UTC(2026, 10, 25));
    const maleId = generateChineseIdCard(25, 'M', ref);
    const femaleId = generateChineseIdCard(18, 'F', ref);
    expect(maleId).toMatch(/^\d{17}[\dX]$/);
    expect(femaleId).toMatch(/^\d{17}[\dX]$/);
    expect(maleId.slice(6, 14)).toBe('20011125');
    expect(femaleId.slice(6, 14)).toBe('20081125');
    expect(Number(maleId[16]) % 2).toBe(1);
    expect(Number(femaleId[16]) % 2).toBe(0);

    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);
    expect(housing.id).toBeTruthy();
    expect(primaryRoom.id).toBeTruthy();

    await tracker.cleanupAll();

    const afterCleanup = await client.get(`/api/v1/housings/${housing.id}`);
    assertApiError(afterCleanup, 404, 'NOT_FOUND');
  });

  it('verifies isolated headless Chrome login, /property?mode=JOINT render, visual tokens, and profile cleanup', async () => {
    const browser = await CdpBrowser.launch();
    const profileDir = browser.getUserDataDir();
    expect(existsSync(profileDir)).toBe(true);

    try {
      await browser.loginWebUi();
      await browser.click('button[aria-label="租赁管理"]');
      await browser.waitForSelector('nav[aria-label="租赁管理"]');
      const leasingMenuText = await browser.evaluate(() =>
        document.querySelector<HTMLElement>('nav[aria-label="租赁管理"]')?.innerText ?? '',
      );
      for (const label of ['租赁管理', '整租管理', '合租管理', '集中管理']) {
        expect(leasingMenuText.split('\n')).toContain(label);
      }

      await browser.goto(`${WEB_BASE_URL}/property?mode=JOINT`);
      await browser.waitForSelector('.mw-saas-sheet');
      await browser.waitForSelector('.mw-qft-table');

      const tokens = await browser.evaluate(() => {
        const bodyStyle = window.getComputedStyle(document.body);
        const sheet = document.querySelector('.mw-saas-sheet');
        const primaryBtn = document.querySelector('.mw-btn-primary');
        return {
          bodyBg: bodyStyle.backgroundColor,
          bodyColor: bodyStyle.color,
          sheetBorderRadius: sheet ? window.getComputedStyle(sheet).borderRadius : null,
          primaryBg: primaryBtn ? window.getComputedStyle(primaryBtn).backgroundColor : null,
          accessTokenPresent: Boolean(window.localStorage.getItem('mengine_access_token')),
        };
      });

      expect(tokens.accessTokenPresent).toBe(true);
      expect(tokens.bodyBg).toBe('rgb(244, 246, 251)');
      expect(tokens.bodyColor).toBe('rgb(25, 27, 46)');
      expect(tokens.sheetBorderRadius).toBe('12px');
      expect(tokens.primaryBg).toBe('rgb(36, 92, 229)');

      expect(browser.getConsoleErrors()).toEqual([]);
      expect(browser.getPageErrors()).toEqual([]);
      expect(browser.getHttp5xxErrors()).toEqual([]);
    } finally {
      await browser.close();
    }

    expect(existsSync(profileDir)).toBe(false);
  });
});

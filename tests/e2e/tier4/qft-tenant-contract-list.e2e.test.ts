import { afterEach, describe, expect, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { WEB_BASE_URL } from '../lib/env.js';
import { ResourceTracker, createTempHousingAndRoom, uniqueTag } from '../lib/fixtures.js';

describe('租客合同列表签字', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it(
    '造待签字合同后列表出现签字，签字后变为在租中',
    async () => {
      const { client } = await clientFor('adminAlpha');
      const name = `测试-勿用 张三${uniqueTag('nm').slice(-6)}`;
      const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
        houseCode: `测试-勿用-${uniqueTag('fy').slice(-8)}`,
        doorNumber: `测试-勿用-${uniqueTag('dr').slice(-6)}`,
      });
      const created = assertApiSuccess(
        await client.post<Record<string, unknown>>('/api/v1/contracts/register-tenant', {
          roomId: primaryRoom.id,
          housingId: housing.id,
          businessType: 'WHOLE',
          tenantNature: 'PERSONAL',
          name,
          phone: '13800000000',
          leaseStarttime: '2026-11-27',
          leaseEndtime: '2027-11-26',
          leasePrice: '1500.00',
          depositMoney: '1500.00',
          paymentMethod: 1,
        }),
        201,
      );
      tracker.trackContract(String(created.id), client);

      const browser = await CdpBrowser.launch();
      try {
        await browser.loginWebUi('admin@demo.local', undefined, 45_000);
        await browser.goto(`${WEB_BASE_URL}/contracts?tab=tenant`);
        await browser.waitForSelector('[data-tenant-contract-list]');
        await browser.fill('input[aria-label="综合查询"]', name);
        await browser.evaluate(() => {
          const button = Array.from(document.querySelectorAll('button')).find((el) => el.textContent?.trim() === '搜索');
          if (!button) throw new Error('找不到搜索');
          button.click();
        });
        await browser.waitForText(name);
        const before = await browser.evaluate((target: string) => {
          const row = Array.from(document.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes(target));
          return row?.textContent ?? '';
        }, name);
        expect(before).toContain('待签字');
        expect(before).toContain('签字');

        await browser.evaluate((target: string) => {
          const row = Array.from(document.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes(target));
          const button = Array.from(row?.querySelectorAll('button') ?? []).find((el) => el.textContent?.trim() === '签字');
          if (!button) throw new Error('找不到签字');
          button.click();
        }, name);

        const deadline = Date.now() + 15_000;
        let after = '';
        while (Date.now() < deadline) {
          after = await browser.evaluate((target: string) => {
            const row = Array.from(document.querySelectorAll('tbody tr')).find((tr) => tr.textContent?.includes(target));
            return row?.textContent ?? '';
          }, name);
          if (after.includes('在租中') && after.includes('查看') && !after.includes('签字')) break;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        expect(after).toContain('在租中');
        expect(after).toContain('查看');
        expect(after).not.toContain('签字');
      } finally {
        await browser.close();
      }
    },
    120_000,
  );
});

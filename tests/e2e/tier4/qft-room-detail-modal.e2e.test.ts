import { describe, expect, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { signThroughAfterAudit } from '../lib/contract-activation.js';
import { DEMO_IDS, WEB_BASE_URL } from '../lib/env.js';
import { createTempHousingAndRoom, ResourceTracker, uniqueTag } from '../lib/fixtures.js';

describe('QFT 房间详情弹窗 E2E', () => {
  it('API：detail-modal 可读演示房间且页面可通过 openQftRoomId 拉起弹窗入口', async () => {
    const { client } = await clientFor('adminAlpha');
    const res = await client.get<Record<string, unknown>>(
      `/api/v1/qft-replica/rooms/${DEMO_IDS.roomAlphaWhole1}/detail-modal`,
    );
    assertApiSuccess(res, 200);
    const payload = res.data as { modalTitle?: string; tenantBills?: unknown[] };
    expect(payload.modalTitle).toBeTruthy();
    expect(Array.isArray(payload.tenantBills)).toBe(true);

    const openUrl = `${WEB_BASE_URL}/renting/exclusive-house?openQftRoomId=${DEMO_IDS.roomAlphaWhole1}`;
    expect(openUrl).toContain('openQftRoomId=');
  });

  it('已生效合同的修改／完善回填半月单价和季付，保存不试算', async () => {
    const { client } = await clientFor('adminAlpha');
    const tracker = new ResourceTracker(client);
    const houseCode = `测试-勿用-${uniqueTag('B10238')}`;
    const depositName = '测试-勿用 门禁卡押金';
    const browser = await CdpBrowser.launch();
    try {
      const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
        houseCode, doorNumber: houseCode, ownerFloorPrice: null,
      });
      const roomId = String(primaryRoom.id);
      const start = new Date();
      const end = new Date(start);
      end.setUTCFullYear(start.getUTCFullYear() + 1);
      end.setUTCDate(end.getUTCDate() - 1);
      const created = assertApiSuccess(await client.post<{ id: string }>('/api/v1/contracts/register-tenant', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: housing.id,
        roomId,
        name: `测试-勿用 ${uniqueTag('半月计价')}`,
        phone: '13800000000',
        tenantNature: 'PERSONAL',
        identityType: 'PASSPORT',
        contractType: 'PAPER_ARCHIVE',
        leaseStarttime: start.toISOString().slice(0, 10),
        leaseEndtime: end.toISOString().slice(0, 10),
        leasePrice: '1000.00',
        priceUnit: 'PER_HALF_MONTH',
        depositMoney: '1500.00',
        paymentMethod: 3,
        otherDeposits: [{ costName: depositName, costMethod: 1, costMoney: '123.00' }],
        applyEarnestDeduction: false,
      }), 201);
      tracker.trackContract(created.id);
      const contractPath = `/api/v1/contracts/${created.id}`;
      await signThroughAfterAudit(client, created.id, {
        signMode: 'PAPER_UPLOAD',
        paperFileUrls: ['https://example.invalid/test-238.pdf'],
      });
      const before = assertApiSuccess(await client.get<{ version: number; rentStages: unknown[] }>(contractPath), 200);

      await browser.loginWebUi();
      await browser.goto(`${WEB_BASE_URL}/renting/exclusive-house?openQftRoomId=${roomId}`);
      await browser.waitForText('编辑租客');
      await browser.evaluate(() => performance.clearResourceTimings());
      for (const title of ['修改租客', '完善租客']) {
        for (const text of ['编辑租客', title]) {
          const selector = await browser.evaluate((label: string) => {
            const button = [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === label);
            if (!button) throw new Error(`未找到按钮：${label}`);
            button.setAttribute('data-e2e-edit-tenant', label);
            return `button[data-e2e-edit-tenant="${label}"]`;
          }, text);
          await browser.click(selector, { strict: true });
        }
        await browser.waitForSelector('dialog[open] input[value="1000.00"]');
        const terms = await browser.evaluate((deposit: string) => {
          const form = document.querySelector('dialog[open]');
          const selects = [...(form?.querySelectorAll<HTMLButtonElement>('button[role="combobox"]') ?? [])];
          return {
            title: form?.querySelector('h2')?.textContent,
            unitDisabled: selects.find((el) => el.textContent?.trim() === '元/半月')?.disabled,
            quarterly: selects.some((el) => el.textContent?.trim() === '季付'),
            depositAmount: form?.querySelector(`input[value="${deposit}"]`)?.parentElement
              ?.querySelectorAll<HTMLInputElement>('input')[1]?.value,
            footer: [...(form?.querySelectorAll('footer button') ?? [])].map((el) => el.textContent?.trim()),
          };
        }, depositName);
        expect(terms).toEqual({
          title, unitDisabled: title === '完善租客', quarterly: true, depositAmount: '123.00', footer: ['取消', '保存'],
        });
        await browser.click('dialog[open] footer button.mw-btn-primary', { strict: true });
        await expect.poll(
          () => browser.evaluate(() => Boolean(document.querySelector('dialog[open]'))),
          { timeout: 15000 },
        ).toBe(false);
      }
      const requestedPaths = await browser.evaluate(() => performance.getEntriesByType('resource').map(
        (entry) => new URL(entry.name).pathname,
      ));
      expect(requestedPaths.filter((path) => path === `${contractPath}/tenant`)).toHaveLength(2);
      expect(requestedPaths).not.toContain('/api/v1/contracts/preview-bills');
      const after = assertApiSuccess(await client.get(contractPath), 200);
      expect(after).toMatchObject({
        version: before.version + 2, rentPrice: '1000.00', priceUnit: 'PER_HALF_MONTH', paymentMethodCode: '3',
        rentStages: before.rentStages,
      });
    } finally {
      await browser.close();
      await tracker.cleanupAll();
    }
  }, 120_000);
});

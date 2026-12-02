import { describe, expect, it } from 'vitest';
import { ApiClient, assertApiSuccess } from '../lib/api-client.js';
import { clientFor, loginAs } from '../lib/auth.js';
import { CdpBrowser } from '../lib/cdp-browser.js';
import { DEMO_IDS, SEED_PASSWORD, WEB_BASE_URL } from '../lib/env.js';

/**
 * 第 3 批 PR16 储备房源：R1 录入一套「测试-勿用」假房源 → 出现在「我的房源」→
 * 另一个业务员登录看不到该私盘。页面只验入口与列头，权限细节由 API 套件覆盖。
 */

/** 用 API 造一个 SELF 数据范围的业务员：只看自己名下与公盘。 */
async function createSelfScopedAgent(stamp: string) {
  const { client: adminClient } = await clientFor('adminAlpha');
  const pos = assertApiSuccess(
    await adminClient.post<Record<string, unknown>>('/api/v1/rbac/positions', {
      roleCode: `QFT-RH-E2E-${stamp}`,
      roleName: `测试-勿用 储备房源业务员-${stamp}`,
      dataRange: 'SELF',
      viewHousingDataMode: 1,
      authCodes: ['lease:housing:view', 'lease:housing:write'],
      fieldMaskingConfig: { viewHouseJoePrice: false },
      corePermissions: {
        WHOLE: { landlordFields: {}, tenantFields: {}, creatorSelfBypass: true, salesmanSelfBypass: true, butlerSelfBypass: true },
        JOINT: { landlordFields: {}, tenantFields: {}, creatorSelfBypass: true, salesmanSelfBypass: true, butlerSelfBypass: true },
        CENTRALIZED: { landlordFields: {}, tenantFields: {}, creatorSelfBypass: true, salesmanSelfBypass: true, butlerSelfBypass: true },
      },
      visibleRangePolicy: {
        viewRefineDataMode: 1,
        primaryScopeMode: 'ALL',
        canSeeCityIds: [],
        canSeeStoreIds: [DEMO_IDS.storePudong],
        canSeeStoreGroupIds: [],
        canSeeOtherDepositStatus: false,
        canSeeOtherTreatCheckOut: false,
        canSeeOtherTreatBarter: false,
        canSeeOtherTreatSublease: false,
        canSeeRoomIsFreeze: false,
        otherStoreCityIds: [],
        otherStoreIds: [],
        otherStoreGroupIds: [],
        otherStoreNotRented: false,
        otherStoreOneselfDepositStatus: false,
        otherStoreOneselfAlreadyRented: false,
        otherStoreOneselfAlreadyRecv: false,
        otherStoreOtherTreatCheckOut: false,
        otherStoreOtherTreatBarter: false,
        otherStoreOtherTreatSublease: false,
        otherStoreRoomIsFreeze: false,
      },
    }),
    201,
  );
  const positionId = pos.id as string;

  // createEmployee 用手机号生成登录账号 u_<phone>。
  const phone = `1380000${stamp.slice(-4)}`;
  const account = `u_${phone}`;
  const employee = assertApiSuccess(
    await adminClient.post<Record<string, unknown>>('/api/v1/rbac/employees', {
      realName: `测试-勿用 储备房源业务员-${stamp}`,
      phone,
      departmentId: DEMO_IDS.deptAlphaPudong,
      positionId,
      storeId: DEMO_IDS.storePudong,
      userNumber: `QFTRHE2E${stamp}`,
      password: SEED_PASSWORD,
    }),
    [200, 201],
  );
  const memberId = employee.id as string;

  const session = await loginAs(account, DEMO_IDS.companyAlpha, SEED_PASSWORD);
  return {
    client: new ApiClient({ token: session.accessToken }),
    cleanup: async () => {
      // 员工是软删（转离职），职位随用例结束删除；两者都带「测试-勿用」前缀。
      await adminClient.delete(`/api/v1/rbac/employees/${memberId}`);
      await adminClient.delete(`/api/v1/rbac/positions/${positionId}`);
    },
  };
}

describe('QFT 储备房源对齐全房通', () => {
  it(
    '录入私盘假房源后出现在我的房源，其他业务员看不到',
    async () => {
      const { client } = await clientFor('adminAlpha');
      assertApiSuccess(await client.get('/api/v1/auth/me'), 200);

      const stamp = Date.now().toString().slice(-6);
      const address = `测试-勿用 小区A 储备房源-${stamp}`;
      const created = assertApiSuccess(
        await client.post<Record<string, unknown>>('/api/v1/crm/reserve-housings', {
          storeId: DEMO_IDS.storePudong,
          businessType: 'WHOLE',
          plateType: 'PRIVATE',
          propertyAddress: address,
          ownerSurname: '测试-勿用 张三',
          ownerPhone: '13800000000',
          sourceChannelCode: 'walk_in',
          renovationState: '精装',
          expectedPrice: '1800',
          doorNumber: `E2E-${stamp}`,
          layoutRooms: 2,
          suitableTypes: ['WHOLE'],
        }),
        [200, 201],
      );
      const id = created.id as string;
      const agent = await createSelfScopedAgent(stamp);
      const agentClient = agent.client;

      try {
        const mine = assertApiSuccess(
          await client.get<Array<Record<string, unknown>>>(
            `/api/v1/crm/reserve-housings?onlyMine=true&doorNumber=${encodeURIComponent(`E2E-${stamp}`)}`,
          ),
          200,
        );
        expect(mine.map((r) => r.id)).toContain(id);
        expect(mine[0].expectedPrice).toBe('1800.00');
        expect(mine[0].ownerPhoneMasked).toBe('138****0000');

        // 另一个业务员（SELF 数据范围）看不到这条私盘。
        // 种子账号里没有 SELF 业务员，临时造一个「测试-勿用」职位与账号，finally 里清理。
        const agentList = assertApiSuccess(
          await agentClient.get<Array<Record<string, unknown>>>('/api/v1/crm/reserve-housings?pageSize=100'),
          200,
        );
        expect(agentList.map((r) => r.id)).not.toContain(id);

        const agentDetail = await agentClient.get(`/api/v1/crm/reserve-housings/${id}`);
        expect(agentDetail.status).toBe(404);

        const browser = await CdpBrowser.launch();
        try {
          await browser.loginWebUi('admin@demo.local', undefined, 45_000);
          await browser.goto(`${WEB_BASE_URL}/crm?tab=housings`);
          await browser.waitForSelector('.mw-saas-sheet');
          await browser.waitForText('储备房源');
          const headers = await browser.evaluate(() =>
            Array.from(document.querySelectorAll('.mw-qft-table thead th')).map((th) => th.textContent?.trim() ?? ''),
          );
          // 第一列是表头全选框（无文案），其后按 batch-E 9.1 原文顺序锁定。
          expect(headers).toHaveLength(20);
          expect(headers[0]).toBe('');
          expect(headers.slice(1)).toEqual([
            '店面',
            '区域',
            '物业地址',
            '商圈',
            '门牌号',
            '户型',
            '建筑面积',
            '装修情况',
            '业主姓氏',
            '业主报价（元）',
            '来源渠道',
            '业务员',
            '录入日期',
            '录入人员',
            '钥匙',
            '跟进人',
            '房源状态',
            '',
            '其他操作',
          ]);
        } finally {
          await browser.close();
        }
      } finally {
        await client.delete(`/api/v1/crm/reserve-housings/${id}`);
        await agent.cleanup();
      }
    },
    120_000,
  );

  it('更多筛选和录入的业务员下拉显示员工显示名和归属店面，查看后关闭不保存', async () => {
    const browser = await CdpBrowser.launch();
    try {
      await browser.loginWebUi();
      await browser.goto(`${WEB_BASE_URL}/crm?tab=housings`);
      await browser.waitForSelector('button[aria-label="储备房源店面"]');

      const clickButtonByText = (text: string) => browser.evaluate((label: string) => {
        const button = Array.from(document.querySelectorAll('.mw-saas-sheet button')).find(
          (item) => item.textContent?.trim() === label,
        ) as HTMLButtonElement | undefined;
        if (!button) throw new Error(`找不到按钮：${label}`);
        button.click();
      }, text);

      const expectSalesmanOption = async (ariaLabel: string) => {
        const trigger = `button[role="combobox"][aria-label="${ariaLabel}"]`;
        const closedTrigger = `${trigger}[aria-expanded="false"]:enabled`;
        await browser.waitForSelector(closedTrigger);
        const listboxId = await browser.evaluate(async (selector: string) => {
          const button = document.querySelector<HTMLButtonElement>(selector);
          const listboxId = button?.getAttribute('aria-controls');
          if (!button || !listboxId) throw new Error(`业务员下拉不可用：${selector}`);

          // MwSelect 会在外部 scroll 时关闭；先完成滚动，等浏览器派发本次 scroll 后再点。
          button.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' });
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          if (!button.isConnected || !button.matches(selector)) {
            throw new Error(`业务员下拉不可用：${selector}`);
          }
          button.click();
          return listboxId;
        }, closedTrigger);

        // 员工和店名均为 seed-demo 的虚构示例；选项仍按成员 id 定位。
        const option = `[role="listbox"][id="${listboxId}"] button[role="option"][data-value="${DEMO_IDS.memberAlphaAgent}"]`;
        await browser.waitForSelector(option);
        const label = await browser.evaluate(
          (selector: string) => document.querySelector(selector)?.textContent?.trim(),
          option,
        );
        expect(label).toBe('浦东示例管家-浦东张江示范店');
        await browser.evaluate((selector: string) => {
          const button = document.querySelector<HTMLButtonElement>(selector);
          if (!button) throw new Error(`找不到已展开的业务员下拉：${selector}`);
          button.click();
        }, `${trigger}[aria-expanded="true"]`);
      };

      await clickButtonByText('展开');
      await expectSalesmanOption('更多筛选业务员');

      await clickButtonByText('录入房源');
      await expectSalesmanOption('业务员');
      await browser.click('form[aria-label="录入房源"] button[aria-label="关闭录入房源"]');
      expect(await browser.evaluate(() => Boolean(document.querySelector('form[aria-label="录入房源"]')))).toBe(false);
    } finally {
      await browser.close();
    }
  });
});

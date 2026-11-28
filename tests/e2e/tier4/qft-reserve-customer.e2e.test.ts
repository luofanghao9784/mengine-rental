import { describe, expect, it } from 'vitest';
import { ApiClient, assertApiSuccess } from '../lib/api-client.js';
import { clientFor, loginAs } from '../lib/auth.js';
import { DEMO_IDS, SEED_PASSWORD } from '../lib/env.js';

/**
 * 第 3 批 PR17 储备客源：R1 录入一条「测试-勿用」假求租（私客）→ 出现在列表与「我的客源」→
 * 另一个 SELF 业务员登录看不到该私客（列表、导出、编辑都不行）。权限细节由 API 套件覆盖。
 */

/** 用 API 造一个 SELF 数据范围的业务员：只看自己名下与公盘。 */
async function createSelfScopedAgent(stamp: string) {
  const { client: adminClient } = await clientFor('adminAlpha');
  const pos = assertApiSuccess(
    await adminClient.post<Record<string, unknown>>('/api/v1/rbac/positions', {
      roleCode: `QFT-RC-E2E-${stamp}`,
      roleName: `测试-勿用 储备客源业务员-${stamp}`,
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
  const phone = `1370000${stamp.slice(-4)}`;
  const account = `u_${phone}`;
  const employee = assertApiSuccess(
    await adminClient.post<Record<string, unknown>>('/api/v1/rbac/employees', {
      realName: `测试-勿用 储备客源业务员-${stamp}`,
      phone,
      departmentId: DEMO_IDS.deptAlphaPudong,
      positionId,
      storeId: DEMO_IDS.storePudong,
      userNumber: `QFTRCE2E${stamp}`,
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

describe('QFT 储备客源对齐全房通', () => {
  it(
    '录入私客假求租后出现在列表与我的客源，其他业务员看不到',
    async () => {
      const { client } = await clientFor('adminAlpha');
      assertApiSuccess(await client.get('/api/v1/auth/me'), 200);

      const stamp = Date.now().toString().slice(-6);
      const surname = `测试-勿用 求租${stamp}`;
      const phone = `139${stamp}00`.slice(0, 11);
      const created = assertApiSuccess(
        await client.post<Record<string, unknown>>('/api/v1/crm/reserve-customers', {
          storeId: DEMO_IDS.storePudong,
          clientSurname: surname,
          salutation: '先生',
          contactType: 'PHONE',
          phone,
          seekRentAddress: '测试-勿用 张江',
          rentScope: 'WHOLE',
          layoutRooms: '2室',
          purposeCode: '自住',
          minArea: '30',
          maxArea: '60',
          minMoney: '1000.00',
          maxMoney: '2000.00',
          urgencyLevel: 'MEDIUM',
          sourceChannelCode: '58同城',
          publicOrPrivate: 1,
        }),
        [200, 201],
      );
      const id = created.id as string;
      const agent = await createSelfScopedAgent(stamp);

      try {
        const rent = assertApiSuccess(
          await client.get<Array<Record<string, unknown>>>(
            `/api/v1/crm/reserve-customers?demandKind=RENT&clientSurname=${encodeURIComponent(surname)}`,
          ),
          200,
        );
        expect(rent.map((r) => r.id)).toEqual([id]);
        expect(rent[0].minMoney).toBe('1000.00');
        expect(rent[0].maxMoney).toBe('2000.00');
        expect(rent[0].minArea).toBe('30.00');
        expect(rent[0].maxArea).toBe('60.00');
        expect(rent[0].rentScope).toBe('WHOLE');
        expect(rent[0].dataSource).toBe('手动录入');
        expect(rent[0].phoneMasked).toBe(`${phone.slice(0, 3)}****${phone.slice(-4)}`);
        expect(JSON.stringify(rent[0])).not.toContain('phoneEncrypted');

        const mine = assertApiSuccess(
          await client.get<Array<Record<string, unknown>>>(
            `/api/v1/crm/reserve-customers?onlyMine=true&clientSurname=${encodeURIComponent(surname)}`,
          ),
          200,
        );
        expect(mine.map((r) => r.id)).toContain(id);

        const buy = assertApiSuccess(
          await client.get<Array<Record<string, unknown>>>(
            `/api/v1/crm/reserve-customers?demandKind=BUY&clientSurname=${encodeURIComponent(surname)}`,
          ),
          200,
        );
        expect(buy).toHaveLength(0);

        const agentList = assertApiSuccess(
          await agent.client.get<Array<Record<string, unknown>>>('/api/v1/crm/reserve-customers?pageSize=100'),
          200,
        );
        expect(agentList.map((r) => r.id)).not.toContain(id);

        const agentEdit = await agent.client.patch(`/api/v1/crm/reserve-customers/${id}`, { urgencyLevel: 'LOW' });
        expect(agentEdit.status).toBe(404);
      } finally {
        await client.delete(`/api/v1/crm/reserve-customers/${id}`);
        await agent.cleanup();
      }
    },
    120_000,
  );
});

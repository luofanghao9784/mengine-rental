import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient, assertApiError, assertApiSuccess } from '../lib/api-client.js';
import { clientFor, loginAs } from '../lib/auth.js';
import { DEMO_IDS } from '../lib/env.js';
import {
  ResourceTracker,
  configureStoreHouseCodePrefix,
  createTempHousingAndRoom,
  generateChineseIdCard,
  uniqueTag,
} from '../lib/fixtures.js';

function randomMobile(): string {
  const suffix = String(Math.floor(10000000 + Math.random() * 89999999));
  return `139${suffix}`;
}

async function createTempCommunity(client: ApiClient, namePrefix = 'E2E小区'): Promise<Record<string, any>> {
  const res = await client.post<Record<string, any>>('/api/v1/properties/communities', {
    cityId: DEMO_IDS.cityShanghai,
    areaName: '浦东新区',
    communityName: uniqueTag(namePrefix),
    address: uniqueTag('E2E测试路100号'),
  });
  return assertApiSuccess(res, [200, 201]);
}

async function createTempMember(
  client: ApiClient,
  tracker: ResourceTracker,
  overrides: { storeId?: string; groupId?: string | null; positionId?: string } = {},
): Promise<Record<string, any>> {
  const res = await client.post<Record<string, any>>('/api/v1/org/members', {
    phone: randomMobile(),
    realName: uniqueTag('测试员工'),
    storeId: overrides.storeId ?? DEMO_IDS.storePudong,
    groupId: overrides.groupId === undefined ? DEMO_IDS.groupPudongA : overrides.groupId,
    positionId: overrides.positionId ?? DEMO_IDS.posAlphaStoreMgr,
    userNumber: uniqueTag('EMP').slice(0, 24),
  });
  const member = assertApiSuccess(res, [200, 201]);
  tracker.trackMember(member.id, client);
  return member;
}

describe('Tier 2 Boundaries — F1–F5 Staff, Butler, Batch Salesman & Store Transfer', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  // ==========================================================================
  // F1: 协助人员字段与权限体系 (5 tests)
  // ==========================================================================
  describe('F1: 协助人员字段与权限体系 Boundaries', () => {
    it('F1-B1: rejects agentAlpha lacking helper edit permission with 403 FORBIDDEN', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { client: agentAlpha } = await clientFor('agentAlpha');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      const housingStaffRes = await agentAlpha.patch(`/api/v1/housings/${housing.id}/staff`, {
        helperMemberId: DEMO_IDS.memberAlphaMgr,
      });
      assertApiError(housingStaffRes, 403, 'FORBIDDEN');

      const roomStaffRes = await agentAlpha.patch(`/api/v1/rooms/${primaryRoom.id}/staff`, {
        helperMemberId: DEMO_IDS.memberAlphaMgr,
      });
      assertApiError(roomStaffRes, 403, 'FORBIDDEN');
    });

    it('F1-B2: rejects malformed UUID, non-existent UUID, and Beta-tenant member as helperMemberId', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { housing } = await createTempHousingAndRoom(adminAlpha, tracker);

      const badUuidRes = await adminAlpha.patch(`/api/v1/housings/${housing.id}/staff`, {
        helperMemberId: 'not-a-valid-uuid',
      });
      assertApiError(badUuidRes, 400, 'VALIDATION_ERROR');

      const missingMemberRes = await adminAlpha.patch(`/api/v1/housings/${housing.id}/staff`, {
        helperMemberId: '99999999-9999-4999-8999-999999999999',
      });
      assertApiError(missingMemberRes, [400, 404]);

      const crossTenantMemberRes = await adminAlpha.patch(`/api/v1/housings/${housing.id}/staff`, {
        helperMemberId: DEMO_IDS.memberBetaAdmin,
      });
      assertApiError(crossTenantMemberRes, [400, 404]);
    });

    it('F1-B3: perfect mode (完善租客) allows filling null helperMemberId but locks already-set helperMemberId', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      const createContractRes = await adminAlpha.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: uniqueTag('租客'),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(26, 'M', new Date('2026-12-01T00:00:00Z')),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethodCode: 'monthly',
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: null,
      });
      const contract = assertApiSuccess(createContractRes, [200, 201]);
      tracker.trackContract(contract.id, adminAlpha);

      // Fill helperMemberId while currently null in PERFECT mode -> allowed
      const fillRes = await adminAlpha.patch<Record<string, any>>(`/api/v1/contracts/${contract.id}`, {
        mode: 'PERFECT',
        version: contract.version ?? 1,
        helperMemberId: DEMO_IDS.memberAlphaMgr,
      });
      const filled = assertApiSuccess(fillRes, 200);
      expect(filled.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);

      // Attempt to overwrite already-set helperMemberId in PERFECT mode -> locked (rejected or unchanged)
      const overwriteRes = await adminAlpha.patch<Record<string, any>>(`/api/v1/contracts/${contract.id}`, {
        mode: 'PERFECT',
        version: filled.version ?? 2,
        helperMemberId: DEMO_IDS.memberAlphaAdmin,
      });
      if (!overwriteRes.ok) {
        assertApiError(overwriteRes, [400, 409]);
      }

      const detailRes = await adminAlpha.get<Record<string, any>>(`/api/v1/contracts/${contract.id}`);
      const detail = assertApiSuccess(detailRes, 200);
      expect(detail.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    });

    it('F1-B4: handles helperMemberId === salesmanMemberId cleanly and preserves helperMemberId independently', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { housing } = await createTempHousingAndRoom(adminAlpha, tracker);

      const assignSameRes = await adminAlpha.patch<Record<string, any>>(`/api/v1/housings/${housing.id}/staff`, {
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        helperMemberId: DEMO_IDS.memberAlphaAgent,
      });
      const updated = assertApiSuccess(assignSameRes, 200);
      expect(updated.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
      expect(updated.helperMemberId).toBe(DEMO_IDS.memberAlphaAgent);

      // Updating salesmanMemberId alone must NOT clear or overwrite helperMemberId
      const changeSalesmanRes = await adminAlpha.patch<Record<string, any>>(`/api/v1/housings/${housing.id}/staff`, {
        salesmanMemberId: DEMO_IDS.memberAlphaMgr,
      });
      const afterSalesmanChange = assertApiSuccess(changeSalesmanRes, 200);
      expect(afterSalesmanChange.salesmanMemberId).toBe(DEMO_IDS.memberAlphaMgr);
      expect(afterSalesmanChange.helperMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    });

    it('F1-B5: enforces cross-tenant RLS isolation so adminBeta cannot read or assign Alpha helperMemberId', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { client: adminBeta } = await clientFor('adminBeta');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/housings/${housing.id}/staff`, {
          helperMemberId: DEMO_IDS.memberAlphaMgr,
        }),
        200,
      );

      const betaReadRes = await adminBeta.get(`/api/v1/housings/${housing.id}`);
      assertApiError(betaReadRes, 404, 'NOT_FOUND');

      const betaPatchHousingRes = await adminBeta.patch(`/api/v1/housings/${housing.id}/staff`, {
        helperMemberId: DEMO_IDS.memberBetaAdmin,
      });
      assertApiError(betaPatchHousingRes, 404, 'NOT_FOUND');

      const betaPatchRoomRes = await adminBeta.patch(`/api/v1/rooms/${primaryRoom.id}/staff`, {
        helperMemberId: DEMO_IDS.memberBetaAdmin,
      });
      assertApiError(betaPatchRoomRes, 404, 'NOT_FOUND');

      const alphaVerify = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${housing.id}`),
        200,
      );
      expect(alphaVerify.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    });
  });

  // ==========================================================================
  // F2: 收房 vs 出房角色拆分与数据权限 (5 tests)
  // ==========================================================================
  describe('F2: 收房 vs 出房角色拆分与数据权限 Boundaries', () => {
    it('F2-B1: agentAlpha VisibleRangePolicy hides frozen room and masks phone/ID/floor-price fields', async () => {
      const { client: agentAlpha } = await clientFor('agentAlpha');

      const listRes = await agentAlpha.get<{ items?: Array<Record<string, any>> } | Array<Record<string, any>>>(
        '/api/v1/rooms',
        { query: { businessType: 'WHOLE', pageSize: 100 } },
      );
      const listData = assertApiSuccess(listRes, 200);
      const rows = Array.isArray(listData) ? listData : (listData.items ?? []);
      expect(rows.some((r) => r.id === DEMO_IDS.roomAlphaFrozen)).toBe(false);

      const frozenDetailRes = await agentAlpha.get(`/api/v1/rooms/${DEMO_IDS.roomAlphaFrozen}`);
      assertApiError(frozenDetailRes, [403, 404]);

      const leasedDetailRes = await agentAlpha.get<Record<string, any>>(`/api/v1/rooms/${DEMO_IDS.roomAlphaJointA}`);
      const leasedDetail = assertApiSuccess(leasedDetailRes, 200);
      const serializedRoom = JSON.stringify(leasedDetail);
      expect(serializedRoom).not.toContain('13900001001');

      const housingDetailRes = await agentAlpha.get<Record<string, any>>(
        `/api/v1/housings/${DEMO_IDS.housingAlphaJoint}`,
      );
      const housingDetail = assertApiSuccess(housingDetailRes, 200);
      if (housingDetail.fieldMasking) {
        expect(housingDetail.fieldMasking.viewHouseJoePrice).toBe(false);
      }
      expect(housingDetail.ownerFloorPrice === null || housingDetail.ownerFloorPrice === '***').toBe(true);
    });

    it('F2-B2: IN_ROOM_STAFF filter does not leak rooms where member is only OUT_ROOM_STAFF and vice versa', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      // Case 1: Agent is ONLY OUT_ROOM_STAFF (room.salesmanMemberId), Manager is IN_ROOM_STAFF (housing.salesmanMemberId)
      const outOnly = await createTempHousingAndRoom(adminAlpha, tracker);
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/housings/${outOnly.housing.id}/staff`, {
          salesmanMemberId: DEMO_IDS.memberAlphaMgr,
        }),
        200,
      );
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/rooms/${outOnly.primaryRoom.id}/staff`, {
          salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        }),
        200,
      );

      // Case 2: Agent is ONLY IN_ROOM_STAFF (housing.salesmanMemberId), Manager is OUT_ROOM_STAFF (room.salesmanMemberId)
      const inOnly = await createTempHousingAndRoom(adminAlpha, tracker);
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/housings/${inOnly.housing.id}/staff`, {
          salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        }),
        200,
      );
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/rooms/${inOnly.primaryRoom.id}/staff`, {
          salesmanMemberId: DEMO_IDS.memberAlphaMgr,
        }),
        200,
      );

      const inRoomFilterRes = await adminAlpha.get<{ items?: Array<Record<string, any>> } | Array<Record<string, any>>>(
        '/api/v1/rooms',
        {
          query: {
            staffRole: 'takeoverSalesman',
            staffMemberId: DEMO_IDS.memberAlphaAgent,
            pageSize: 100,
          },
        },
      );
      const inRoomData = assertApiSuccess(inRoomFilterRes, 200);
      const inRoomIds = (Array.isArray(inRoomData) ? inRoomData : (inRoomData.items ?? [])).map((r) => r.id);
      expect(inRoomIds).toContain(inOnly.primaryRoom.id);
      expect(inRoomIds).not.toContain(outOnly.primaryRoom.id);

      const outRoomFilterRes = await adminAlpha.get<{ items?: Array<Record<string, any>> } | Array<Record<string, any>>>(
        '/api/v1/rooms',
        {
          query: {
            staffRole: 'salesman',
            staffMemberId: DEMO_IDS.memberAlphaAgent,
            pageSize: 100,
          },
        },
      );
      const outRoomData = assertApiSuccess(outRoomFilterRes, 200);
      const outRoomIds = (Array.isArray(outRoomData) ? outRoomData : (outRoomData.items ?? [])).map((r) => r.id);
      expect(outRoomIds).toContain(outOnly.primaryRoom.id);
      expect(outRoomIds).not.toContain(inOnly.primaryRoom.id);
    });

    it('F2-B3: isolates HOUSE_KEEPER (butler) vs ROOM_BUTLER (roomButler) filters on GET /api/v1/rooms', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      // Case 1: Agent is HOUSE_KEEPER only; Manager is ROOM_BUTLER
      const housingButlerOnly = await createTempHousingAndRoom(adminAlpha, tracker);
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/housings/${housingButlerOnly.housing.id}/staff`, {
          butlerMemberId: DEMO_IDS.memberAlphaAgent,
        }),
        200,
      );
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/rooms/${housingButlerOnly.primaryRoom.id}/staff`, {
          butlerMemberId: DEMO_IDS.memberAlphaAgent,
          roomButlerMemberId: DEMO_IDS.memberAlphaMgr,
        }),
        200,
      );

      // Case 2: Agent is ROOM_BUTLER only; Manager is HOUSE_KEEPER
      const roomButlerOnly = await createTempHousingAndRoom(adminAlpha, tracker);
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/housings/${roomButlerOnly.housing.id}/staff`, {
          butlerMemberId: DEMO_IDS.memberAlphaMgr,
        }),
        200,
      );
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/rooms/${roomButlerOnly.primaryRoom.id}/staff`, {
          butlerMemberId: DEMO_IDS.memberAlphaMgr,
          roomButlerMemberId: DEMO_IDS.memberAlphaAgent,
        }),
        200,
      );

      const butlerRes = await adminAlpha.get<{ items?: Array<Record<string, any>> } | Array<Record<string, any>>>(
        '/api/v1/rooms',
        {
          query: {
            staffRole: 'butler',
            staffMemberId: DEMO_IDS.memberAlphaAgent,
            pageSize: 100,
          },
        },
      );
      const butlerData = assertApiSuccess(butlerRes, 200);
      const butlerRoomIds = (Array.isArray(butlerData) ? butlerData : (butlerData.items ?? [])).map((r) => r.id);
      expect(butlerRoomIds).toContain(housingButlerOnly.primaryRoom.id);
      expect(butlerRoomIds).not.toContain(roomButlerOnly.primaryRoom.id);

      const roomButlerRes = await adminAlpha.get<{ items?: Array<Record<string, any>> } | Array<Record<string, any>>>(
        '/api/v1/rooms',
        {
          query: {
            staffRole: 'roomButler',
            staffMemberId: DEMO_IDS.memberAlphaAgent,
            pageSize: 100,
          },
        },
      );
      const roomButlerData = assertApiSuccess(roomButlerRes, 200);
      const roomButlerIds = (Array.isArray(roomButlerData) ? roomButlerData : (roomButlerData.items ?? [])).map(
        (r) => r.id,
      );
      expect(roomButlerIds).toContain(roomButlerOnly.primaryRoom.id);
      expect(roomButlerIds).not.toContain(housingButlerOnly.primaryRoom.id);
    });

    it('F2-B4: blocks unauthenticated (401) and unauthorized role (403) callers on staff-scoped endpoints', async () => {
      const anon = new ApiClient();
      assertApiError(await anon.get('/api/v1/rooms'), 401, 'UNAUTHORIZED');
      assertApiError(await anon.get('/api/v1/housings'), 401, 'UNAUTHORIZED');
      assertApiError(
        await anon.patch(`/api/v1/housings/${DEMO_IDS.housingAlphaWhole}/staff`, {
          salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        }),
        401,
        'UNAUTHORIZED',
      );

      const { client: adminAlpha } = await clientFor('adminAlpha');
      const financePhone = randomMobile();
      const finRes = await adminAlpha.post<Record<string, any>>('/api/v1/org/members', {
        phone: financePhone,
        realName: uniqueTag('财务无房源权'),
        storeId: DEMO_IDS.storePudong,
        groupId: DEMO_IDS.groupPudongA,
        positionId: DEMO_IDS.posAlphaFinance,
        userNumber: uniqueTag('FIN').slice(0, 24),
      });
      const finMember = assertApiSuccess(finRes, [200, 201]);
      tracker.trackMember(finMember.id, adminAlpha);
      const finSession = await loginAs(financePhone, DEMO_IDS.companyAlpha);
      const financeClient = new ApiClient({ token: finSession.accessToken });

      assertApiError(await financeClient.get('/api/v1/rooms'), 403, 'FORBIDDEN');
      assertApiError(
        await financeClient.patch(`/api/v1/rooms/${DEMO_IDS.roomAlphaWhole1}/staff`, {
          salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        }),
        403,
        'FORBIDDEN',
      );
    });

    it('F2-B5: enforces cross-tenant RLS isolation on room profile and housing classic-bundle', async () => {
      const { client: adminBeta } = await clientFor('adminBeta');

      assertApiError(await adminBeta.get(`/api/v1/rooms/${DEMO_IDS.roomAlphaJointA}/profile`), 404, 'NOT_FOUND');
      assertApiError(
        await adminBeta.get(`/api/v1/housings/${DEMO_IDS.housingAlphaJoint}/classic-bundle`),
        404,
        'NOT_FOUND',
      );

      const betaSearchRes = await adminBeta.get<{ items?: Array<Record<string, any>> } | Array<Record<string, any>>>(
        '/api/v1/rooms',
        { query: { salesmanMemberId: DEMO_IDS.memberAlphaAgent, pageSize: 100 } },
      );
      const betaData = assertApiSuccess(betaSearchRes, 200);
      const betaRows = Array.isArray(betaData) ? betaData : (betaData.items ?? []);
      expect(betaRows).toEqual([]);
    });
  });

  // ==========================================================================
  // F3: 房源管家 & 出房管家分配/小区级联/清空/变更记录 (5 tests)
  // ==========================================================================
  describe('F3: 房源管家 & 出房管家分配/小区级联/清空/变更记录 Boundaries', () => {
    it('F3-B1: community cascade (insertType=2) returns next_step conflict; coverType=2 preserves existing while coverType=1 overwrites', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const community = await createTempCommunity(adminAlpha, 'E2E级联小区');
      const h1 = await createTempHousingAndRoom(adminAlpha, tracker, { communityId: community.id });
      const h2 = await createTempHousingAndRoom(adminAlpha, tracker, { communityId: community.id });

      // Assign Manager to H1 only
      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: h1.housing.id,
          butlerMemberId: DEMO_IDS.memberAlphaMgr,
          insertType: 1,
        }),
        [200, 201],
      );

      // Cascade Agent via H2 without coverType -> returns next_step conflict indicator
      const conflictRes = await adminAlpha.post<Record<string, any>>('/api/v1/butlers', {
        targetScope: 'HOUSING',
        businessType: 'WHOLE',
        housingId: h2.housing.id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 2,
      });
      const conflictData = assertApiSuccess(conflictRes, [200, 201]);
      expect(conflictData.value ?? conflictData.status ?? conflictData.nextStep).toMatch(/next_step|CONFLICT|true/i);

      // coverType=2 (only unassigned): H2 gets Agent, H1 keeps Manager
      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: h2.housing.id,
          butlerMemberId: DEMO_IDS.memberAlphaAgent,
          insertType: 2,
          coverType: 2,
        }),
        [200, 201],
      );
      const h1AfterCover2 = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${h1.housing.id}`),
        200,
      );
      const h2AfterCover2 = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${h2.housing.id}`),
        200,
      );
      expect(h1AfterCover2.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
      expect(h2AfterCover2.butlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);

      // coverType=1 (overwrite all): BOTH H1 and H2 become Agent
      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: h2.housing.id,
          butlerMemberId: DEMO_IDS.memberAlphaAgent,
          insertType: 2,
          coverType: 1,
        }),
        [200, 201],
      );
      const h1AfterCover1 = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${h1.housing.id}`),
        200,
      );
      expect(h1AfterCover1.butlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    });

    it('F3-B2: insertType=3 replaces ONLY previousButlerMemberId housings without touching other butlers', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const butlerOld = await createTempMember(adminAlpha, tracker);
      const butlerNew = await createTempMember(adminAlpha, tracker);
      const butlerUnrelated = await createTempMember(adminAlpha, tracker);

      const h1 = await createTempHousingAndRoom(adminAlpha, tracker);
      const h2 = await createTempHousingAndRoom(adminAlpha, tracker);
      const h3 = await createTempHousingAndRoom(adminAlpha, tracker);

      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: h1.housing.id,
          butlerMemberId: butlerOld.id,
          insertType: 1,
        }),
        [200, 201],
      );
      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: h2.housing.id,
          butlerMemberId: butlerOld.id,
          insertType: 1,
        }),
        [200, 201],
      );
      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: h3.housing.id,
          butlerMemberId: butlerUnrelated.id,
          insertType: 1,
        }),
        [200, 201],
      );

      // Replace all housings of H1's previous butler (butlerOld -> butlerNew)
      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: h1.housing.id,
          butlerMemberId: butlerNew.id,
          insertType: 3,
        }),
        [200, 201],
      );

      const h1Detail = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${h1.housing.id}`),
        200,
      );
      const h2Detail = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${h2.housing.id}`),
        200,
      );
      const h3Detail = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${h3.housing.id}`),
        200,
      );

      expect(h1Detail.butlerMemberId).toBe(butlerNew.id);
      expect(h2Detail.butlerMemberId).toBe(butlerNew.id);
      expect(h3Detail.butlerMemberId).toBe(butlerUnrelated.id);
    });

    it('F3-B3: clearing non-existent or cross-tenant butler via DELETE /api/v1/butlers/:id returns 404', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { client: adminBeta } = await clientFor('adminBeta');
      const { housing } = await createTempHousingAndRoom(adminAlpha, tracker);

      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: housing.id,
          butlerMemberId: DEMO_IDS.memberAlphaMgr,
          insertType: 1,
        }),
        [200, 201],
      );

      const missingRes = await adminAlpha.delete('/api/v1/butlers/99999999-9999-4999-8999-999999999999');
      assertApiError(missingRes, 404, 'NOT_FOUND');

      const betaClearRes = await adminBeta.delete(`/api/v1/butlers/${housing.id}`);
      assertApiError(betaClearRes, 404, 'NOT_FOUND');

      const alphaHousing = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${housing.id}`),
        200,
      );
      expect(alphaHousing.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    });

    it('F3-B4: missing ADD_*_BURLER permission on agentAlpha returns 403 FORBIDDEN', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { client: agentAlpha } = await clientFor('agentAlpha');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      const assignHousingRes = await agentAlpha.post('/api/v1/butlers', {
        targetScope: 'HOUSING',
        businessType: 'WHOLE',
        housingId: housing.id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 1,
      });
      assertApiError(assignHousingRes, 403, 'FORBIDDEN');

      const assignRoomRes = await agentAlpha.post('/api/v1/butlers/room', {
        targetScope: 'ROOM',
        businessType: 'WHOLE',
        housingId: housing.id,
        roomId: primaryRoom.id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 1,
      });
      assertApiError(assignRoomRes, 403, 'FORBIDDEN');

      const deleteRes = await agentAlpha.delete(`/api/v1/butlers/${housing.id}`);
      assertApiError(deleteRes, 403, 'FORBIDDEN');
    });

    it('F3-B5: community cascade updates housings outside patrol schedules and logs previousUserName -> nextUserName', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const community = await createTempCommunity(adminAlpha, 'E2E巡房外级联');
      const h1 = await createTempHousingAndRoom(adminAlpha, tracker, { communityId: community.id });
      const h2 = await createTempHousingAndRoom(adminAlpha, tracker, { communityId: community.id });

      // Neither h1 nor h2 is enrolled in any patrol rule/schedule; assign Mgr to h1 then cascade Agent
      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: h1.housing.id,
          butlerMemberId: DEMO_IDS.memberAlphaMgr,
          insertType: 1,
        }),
        [200, 201],
      );

      assertApiSuccess(
        await adminAlpha.post('/api/v1/butlers', {
          targetScope: 'HOUSING',
          businessType: 'WHOLE',
          housingId: h2.housing.id,
          butlerMemberId: DEMO_IDS.memberAlphaAgent,
          insertType: 2,
          coverType: 1,
        }),
        [200, 201],
      );

      const h1Updated = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${h1.housing.id}`),
        200,
      );
      const h2Updated = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${h2.housing.id}`),
        200,
      );
      expect(h1Updated.butlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);
      expect(h2Updated.butlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);

      const recordsRes = await adminAlpha.get<{ items?: Array<Record<string, any>> } | Array<Record<string, any>>>(
        '/api/v1/butlers/records',
        { query: { housingId: h1.housing.id } },
      );
      const recordsData = assertApiSuccess(recordsRes, 200);
      const records = Array.isArray(recordsData) ? recordsData : (recordsData.items ?? []);
      expect(records.length).toBeGreaterThanOrEqual(2);
      const latest = records[0]!;
      expect(latest.previousUserName || latest.previousButlerName).toBeTruthy();
      expect(latest.nextUserName || latest.nextButlerName).toBeTruthy();
      expect(latest.previousUserName || latest.previousButlerName).not.toBe(
        latest.nextUserName || latest.nextButlerName,
      );
    });
  });

  // ==========================================================================
  // F4: 业务员单个修改与全量/范围批量修改 (5 tests)
  // ==========================================================================
  describe('F4: 业务员单个修改与全量/范围批量修改 Boundaries', () => {
    it('F4-B1: batch salesman rejects oldSalesmanMemberId === newSalesmanMemberId with 400 VALIDATION_ERROR', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const res = await adminAlpha.post('/api/v1/housings/batch-salesman', {
        businessType: 'WHOLE',
        transferSide: 'ROOM',
        oldSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
        newSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
      });
      const err = assertApiError(res, 400, 'VALIDATION_ERROR');
      expect(err.message).toContain('新业务员不能与原业务员相同');
    });

    it('F4-B2: batch salesman rejects missing salesman IDs and cross-tenant newSalesmanMemberId', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const missingRes = await adminAlpha.post('/api/v1/housings/batch-salesman', {
        businessType: 'WHOLE',
        transferSide: 'LANDLORD',
        oldSalesmanMemberId: '',
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      });
      assertApiError(missingRes, 400, 'VALIDATION_ERROR');

      const crossTenantRes = await adminAlpha.post('/api/v1/housings/batch-salesman', {
        businessType: 'WHOLE',
        transferSide: 'LANDLORD',
        oldSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
        newSalesmanMemberId: DEMO_IDS.memberBetaAdmin,
      });
      assertApiError(crossTenantRes, [400, 404]);
    });

    it('F4-B3: transferSide=LANDLORD leaves Room.salesmanMemberId untouched and transferSide=ROOM leaves Housing.salesmanMemberId untouched', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const mTakeoverOld = await createTempMember(adminAlpha, tracker);
      const mTakeoverNew = await createTempMember(adminAlpha, tracker);
      const mLeaseOld = await createTempMember(adminAlpha, tracker);
      const mLeaseNew = await createTempMember(adminAlpha, tracker);

      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/housings/${housing.id}/staff`, {
          salesmanMemberId: mTakeoverOld.id,
        }),
        200,
      );
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/rooms/${primaryRoom.id}/staff`, {
          salesmanMemberId: mLeaseOld.id,
        }),
        200,
      );

      // Batch transfer LANDLORD side only
      assertApiSuccess(
        await adminAlpha.post('/api/v1/housings/batch-salesman', {
          businessType: 'WHOLE',
          transferSide: 'LANDLORD',
          oldSalesmanMemberId: mTakeoverOld.id,
          newSalesmanMemberId: mTakeoverNew.id,
        }),
        [200, 201],
      );

      const housingAfterLandlordTransfer = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${housing.id}`),
        200,
      );
      const roomAfterLandlordTransfer = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`),
        200,
      );
      expect(housingAfterLandlordTransfer.salesmanMemberId).toBe(mTakeoverNew.id);
      expect(roomAfterLandlordTransfer.salesmanMemberId).toBe(mLeaseOld.id);

      // Batch transfer ROOM side only
      assertApiSuccess(
        await adminAlpha.post('/api/v1/housings/batch-salesman', {
          businessType: 'WHOLE',
          transferSide: 'ROOM',
          oldSalesmanMemberId: mLeaseOld.id,
          newSalesmanMemberId: mLeaseNew.id,
        }),
        [200, 201],
      );

      const housingAfterRoomTransfer = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${housing.id}`),
        200,
      );
      const roomAfterRoomTransfer = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`),
        200,
      );
      expect(housingAfterRoomTransfer.salesmanMemberId).toBe(mTakeoverNew.id);
      expect(roomAfterRoomTransfer.salesmanMemberId).toBe(mLeaseNew.id);
    });

    it('F4-B4: businessType boundary — batch salesman on WHOLE does not alter same salesman JOINT housings', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const sOld = await createTempMember(adminAlpha, tracker);
      const sNew = await createTempMember(adminAlpha, tracker);

      const hWhole = await createTempHousingAndRoom(adminAlpha, tracker, { businessType: 'WHOLE' });
      const hJoint = await createTempHousingAndRoom(adminAlpha, tracker, { businessType: 'JOINT' });

      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/housings/${hWhole.housing.id}/staff`, { salesmanMemberId: sOld.id }),
        200,
      );
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/housings/${hJoint.housing.id}/staff`, { salesmanMemberId: sOld.id }),
        200,
      );

      assertApiSuccess(
        await adminAlpha.post('/api/v1/housings/batch-salesman', {
          businessType: 'WHOLE',
          transferSide: 'LANDLORD',
          oldSalesmanMemberId: sOld.id,
          newSalesmanMemberId: sNew.id,
        }),
        [200, 201],
      );

      const wholeDetail = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${hWhole.housing.id}`),
        200,
      );
      const jointDetail = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${hJoint.housing.id}`),
        200,
      );
      expect(wholeDetail.salesmanMemberId).toBe(sNew.id);
      expect(jointDetail.salesmanMemberId).toBe(sOld.id);
    });

    it('F4-B5: missing *_EDIT_HOUSING_SALEMAN permission on agentAlpha returns 403 FORBIDDEN', async () => {
      const { client: agentAlpha } = await clientFor('agentAlpha');

      const res = await agentAlpha.post('/api/v1/housings/batch-salesman', {
        businessType: 'WHOLE',
        transferSide: 'ROOM',
        oldSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      });
      assertApiError(res, 403, 'FORBIDDEN');
    });
  });

  // ==========================================================================
  // F5: 门店 / 分组房源批量转移 (5 tests)
  // ==========================================================================
  describe('F5: 门店 / 分组房源批量转移 Boundaries', () => {
    it('F5-B1: store transfer preview rejects target store without houseCode prefix (10104 / 400)', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const newStoreRes = await adminAlpha.post<Record<string, any>>('/api/v1/org/stores', {
        cityId: DEMO_IDS.cityShanghai,
        storeCode: uniqueTag('NPFX').slice(0, 16),
        storeName: uniqueTag('无前缀测试店'),
        isHeadquarters: false,
      });
      const newStore = assertApiSuccess(newStoreRes, [200, 201]);
      tracker.trackStore(newStore.id, adminAlpha);

      const previewRes = await adminAlpha.post('/api/v1/housings/transfer-store/preview', {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: newStore.id,
      });
      const err = assertApiError(previewRes, [400, 409]);
      expect(`${err.code}:${err.message}`).toMatch(/10104|前缀|houseCode|VALIDATION_ERROR|CONFLICT/i);
    });

    it('F5-B2: group transfer (transferType=2) rejects housing or request with no groupId (400)', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const res = await adminAlpha.post('/api/v1/housings/transfer-store', {
        transferType: 2,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        beforeGroupId: null,
        afterGroupId: DEMO_IDS.groupPudongB,
      });
      assertApiError(res, 400, 'VALIDATION_ERROR');
    });

    it('F5-B3: store transfer (transferType=1) preserves existing houseCode verbatim', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      assertApiSuccess(await adminAlpha.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
      await configureStoreHouseCodePrefix(adminAlpha, tracker, DEMO_IDS.storeXuhui, ['WHOLE'], 'XH-');
      const preservedCode = uniqueTag('KEEP-CODE');
      const { housing } = await createTempHousingAndRoom(adminAlpha, tracker, {
        storeId: DEMO_IDS.storePudong,
        houseCode: preservedCode,
      });

      const transferRes = await adminAlpha.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeXuhui,
        housingIds: [housing.id],
      });
      assertApiSuccess(transferRes, [200, 201]);

      const afterDetail = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${housing.id}`),
        200,
      );
      expect(afterDetail.storeId).toBe(DEMO_IDS.storeXuhui);
      expect(afterDetail.houseCode).toBe(preservedCode);
    });

    it('F5-B4: rejects cross-tenant afterStoreId (Beta store from Alpha session)', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const res = await adminAlpha.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeNanshan,
      });
      assertApiError(res, [400, 404]);
    });

    it('F5-B5: missing transfer permission on agentAlpha returns 403 FORBIDDEN', async () => {
      const { client: agentAlpha } = await clientFor('agentAlpha');

      const previewRes = await agentAlpha.post('/api/v1/housings/transfer-store/preview', {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeXuhui,
      });
      assertApiError(previewRes, 403, 'FORBIDDEN');

      const execRes = await agentAlpha.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeXuhui,
      });
      assertApiError(execRes, 403, 'FORBIDDEN');
    });
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient, assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS } from '../lib/env.js';
import {
  ResourceTracker,
  configureStoreHouseCodePrefix,
  createTempHousingAndRoom,
  uniqueTag,
} from '../lib/fixtures.js';

function randomMobile(): string {
  return `137${String(Math.floor(10000000 + Math.random() * 89999999))}`;
}

async function createTempMember(
  client: ApiClient,
  tracker: ResourceTracker,
  opts: { storeId?: string; groupId?: string | null; positionId?: string; label?: string } = {},
): Promise<Record<string, any>> {
  let positionId = opts.positionId;
  if (!positionId) {
    const posRes = await client.get<Array<Record<string, any>>>('/api/v1/rbac/positions');
    const positions = assertApiSuccess(posRes, 200);
    positionId = (positions.find((p) => p.roleCode === 'SALES_AGENT') ?? positions[0])!.id;
  }
  const tag = uniqueTag(opts.label ?? 'EMP').slice(0, 24);
  const res = await client.post<Record<string, any>>('/api/v1/org/members', {
    phone: randomMobile(),
    realName: `E2E员工_${tag}`,
    storeId: opts.storeId ?? DEMO_IDS.storePudong,
    groupId: opts.groupId ?? null,
    positionId,
    userNumber: `E2E-${tag}`.slice(0, 32),
  });
  const member = assertApiSuccess(res, [200, 201]);
  tracker.trackMember(member.id, client);
  return member;
}

async function createTempStore(
  client: ApiClient,
  tracker: ResourceTracker,
  prefix = 'E2E-ST',
): Promise<Record<string, any>> {
  const tag = uniqueTag(prefix).slice(0, 24);
  const res = await client.post<Record<string, any>>('/api/v1/org/stores', {
    cityId: DEMO_IDS.cityShanghai,
    storeCode: tag.toUpperCase(),
    storeName: `测试门店_${tag}`,
    isHeadquarters: false,
  });
  const store = assertApiSuccess(res, [200, 201]);
  tracker.trackStore(store.id, client);
  return store;
}

async function createTempGroup(
  client: ApiClient,
  storeId: string,
  namePrefix = 'E2E组',
): Promise<Record<string, any>> {
  const res = await client.post<Record<string, any>>('/api/v1/org/groups', {
    storeId,
    groupName: uniqueTag(namePrefix),
  });
  return assertApiSuccess(res, [200, 201]);
}

describe('Tier 1 — F3: Housing & Room Butler Assignment, Cascade, Clear & Audit Records (5 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F3-01: assigns housing butler via POST /butlers (insertType: 1)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing } = await createTempHousingAndRoom(client, tracker, { businessType: 'WHOLE' });

    const assignRes = await client.post<Record<string, any>>('/api/v1/butlers', {
      targetScope: 'HOUSING',
      businessType: 'WHOLE',
      housingId: housing.id,
      butlerMemberId: DEMO_IDS.memberAlphaMgr,
      insertType: 1,
    });
    assertApiSuccess(assignRes, [200, 201]);

    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    expect(hDetail.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
  });

  it('F3-02: reads housing butler (GET /butlers) and room butler (POST/GET /butlers/room)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, { businessType: 'JOINT' });

    assertApiSuccess(
      await client.post('/api/v1/butlers', {
        targetScope: 'HOUSING',
        businessType: 'JOINT',
        housingId: housing.id,
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
        insertType: 1,
      }),
      [200, 201],
    );

    assertApiSuccess(
      await client.post('/api/v1/butlers/room', {
        targetScope: 'ROOM',
        businessType: 'JOINT',
        housingId: housing.id,
        roomId: primaryRoom.id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 1,
      }),
      [200, 201],
    );

    const hButler = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/butlers', {
        query: { businessType: 'JOINT', housingId: housing.id },
      }),
      200,
    );
    const rButler = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/butlers/room', {
        query: { businessType: 'JOINT', roomId: primaryRoom.id },
      }),
      200,
    );

    expect(hButler.butlerMemberId ?? hButler.salesmanId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(rButler.butlerMemberId ?? rButler.roomButlerMemberId ?? rButler.salesmanId).toBe(DEMO_IDS.memberAlphaAgent);
  });

  it('F3-03: cascades housing butler across same community (insertType: 2, coverType: 1)', async () => {
    const { client } = await clientFor('adminAlpha');

    // Create dedicated temp community so cascade never affects seeded communities
    const commA = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/properties/communities', {
        cityId: DEMO_IDS.cityShanghai,
        areaName: '浦东新区',
        communityName: uniqueTag('级联小区A'),
        address: `张江高科测试路${uniqueTag('A')}号`,
      }),
      [200, 201],
    );
    const commB = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/properties/communities', {
        cityId: DEMO_IDS.cityShanghai,
        areaName: '浦东新区',
        communityName: uniqueTag('级联小区B'),
        address: `张江高科测试路${uniqueTag('B')}号`,
      }),
      [200, 201],
    );

    const { housing: h1 } = await createTempHousingAndRoom(client, tracker, { communityId: commA.id });
    const { housing: h2 } = await createTempHousingAndRoom(client, tracker, { communityId: commA.id });
    const { housing: hOther } = await createTempHousingAndRoom(client, tracker, { communityId: commB.id });

    // Pre-assign hOther to admin so we can verify community B is untouched
    assertApiSuccess(
      await client.patch(`/api/v1/housings/${hOther.id}/staff`, { butlerMemberId: DEMO_IDS.memberAlphaAdmin }),
      200,
    );

    const cascadeRes = await client.post<Record<string, any>>('/api/v1/butlers', {
      targetScope: 'HOUSING',
      businessType: 'WHOLE',
      housingId: h1.id,
      butlerMemberId: DEMO_IDS.memberAlphaMgr,
      insertType: 2,
      coverType: 1,
    });
    assertApiSuccess(cascadeRes, [200, 201]);

    const [d1, d2, dOther] = await Promise.all([
      client.get<Record<string, any>>(`/api/v1/housings/${h1.id}`).then((r) => assertApiSuccess(r, 200)),
      client.get<Record<string, any>>(`/api/v1/housings/${h2.id}`).then((r) => assertApiSuccess(r, 200)),
      client.get<Record<string, any>>(`/api/v1/housings/${hOther.id}`).then((r) => assertApiSuccess(r, 200)),
    ]);

    expect(d1.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(d2.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(dOther.butlerMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
  });

  it('F3-04: clears housing butler (DELETE /butlers/:id) and room butler (DELETE /butlers/room/:id)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, { businessType: 'JOINT' });

    assertApiSuccess(
      await client.post('/api/v1/butlers', {
        targetScope: 'HOUSING',
        businessType: 'JOINT',
        housingId: housing.id,
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
        insertType: 1,
      }),
      [200, 201],
    );
    assertApiSuccess(
      await client.post('/api/v1/butlers/room', {
        targetScope: 'ROOM',
        businessType: 'JOINT',
        housingId: housing.id,
        roomId: primaryRoom.id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 1,
      }),
      [200, 201],
    );

    const hButlerInfo = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/butlers', {
        query: { businessType: 'JOINT', housingId: housing.id },
      }),
      200,
    );
    const rButlerInfo = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/butlers/room', {
        query: { businessType: 'JOINT', roomId: primaryRoom.id },
      }),
      200,
    );

    const housingTargetId = String(hButlerInfo.butlerId ?? hButlerInfo.id ?? housing.id);
    const roomTargetId = String(rButlerInfo.butlerId ?? rButlerInfo.id ?? primaryRoom.id);

    assertApiSuccess(await client.delete(`/api/v1/butlers/${housingTargetId}`), [200, 204]);
    assertApiSuccess(await client.delete(`/api/v1/butlers/room/${roomTargetId}`), [200, 204]);

    const hAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    const rAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200);

    expect(hAfter.butlerMemberId).toBeNull();
    expect(rAfter.roomButlerMemberId).toBeNull();
  });

  it('F3-05: queries ButlerAssignmentRecord history (GET /butlers/records & /butlers/room/records)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, { businessType: 'JOINT' });

    assertApiSuccess(
      await client.post('/api/v1/butlers', {
        targetScope: 'HOUSING',
        businessType: 'JOINT',
        housingId: housing.id,
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
        insertType: 1,
      }),
      [200, 201],
    );
    assertApiSuccess(
      await client.post('/api/v1/butlers', {
        targetScope: 'HOUSING',
        businessType: 'JOINT',
        housingId: housing.id,
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
        insertType: 1,
      }),
      [200, 201],
    );

    assertApiSuccess(
      await client.post('/api/v1/butlers/room', {
        targetScope: 'ROOM',
        businessType: 'JOINT',
        housingId: housing.id,
        roomId: primaryRoom.id,
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
        insertType: 1,
      }),
      [200, 201],
    );

    const hRecRes = await client.get<unknown>('/api/v1/butlers/records', {
      query: { housingId: housing.id, page: 1, pageSize: 20 },
    });
    const hRecBody = assertApiSuccess(hRecRes, 200);
    const hRecords = Array.isArray(hRecBody)
      ? hRecBody
      : ((hRecBody as Record<string, any>).list ?? (hRecBody as Record<string, any>).items ?? []);
    expect(hRecords.length).toBeGreaterThanOrEqual(2);
    expect(
      hRecords.some(
        (rec: Record<string, any>) =>
          rec.nextButlerMemberId === DEMO_IDS.memberAlphaAgent || rec.presentUserName,
      ),
    ).toBe(true);

    const rRecRes = await client.get<unknown>('/api/v1/butlers/room/records', {
      query: { roomId: primaryRoom.id, page: 1, pageSize: 20 },
    });
    const rRecBody = assertApiSuccess(rRecRes, 200);
    const rRecords = Array.isArray(rRecBody)
      ? rRecBody
      : ((rRecBody as Record<string, any>).list ?? (rRecBody as Record<string, any>).items ?? []);
    expect(rRecords.length).toBeGreaterThanOrEqual(1);
    expect(
      rRecords.some(
        (rec: Record<string, any>) =>
          rec.nextButlerMemberId === DEMO_IDS.memberAlphaMgr || rec.presentUserName,
      ),
    ).toBe(true);
  });
});

describe('Tier 1 — F4: Single & Batch Salesman Modification (5 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F4-01: updates single housing staff via PATCH /housings/:id/staff', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing } = await createTempHousingAndRoom(client, tracker);

    const res = await client.patch<Record<string, any>>(`/api/v1/housings/${housing.id}/staff`, {
      salesmanMemberId: DEMO_IDS.memberAlphaMgr,
      helperMemberId: DEMO_IDS.memberAlphaAgent,
      butlerMemberId: DEMO_IDS.memberAlphaAdmin,
      reason: 'E2E 单房源业务员调整',
    });
    assertApiSuccess(res, 200);

    const detail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    expect(detail.salesmanMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(detail.helperMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(detail.butlerMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
  });

  it('F4-02: updates single room staff via PATCH /rooms/:id/staff without altering housing takeover staff', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    assertApiSuccess(
      await client.patch(`/api/v1/housings/${housing.id}/staff`, {
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      }),
      200,
    );

    const res = await client.patch<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/staff`, {
      salesmanMemberId: DEMO_IDS.memberAlphaAgent,
      helperMemberId: DEMO_IDS.memberAlphaMgr,
      roomButlerMemberId: DEMO_IDS.memberAlphaMgr,
      reason: 'E2E 单房间出房人员调整',
    });
    assertApiSuccess(res, 200);

    const roomDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200);
    const housingDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);

    expect(roomDetail.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(roomDetail.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(roomDetail.roomButlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(housingDetail.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
  });

  it('F4-03: fetches salesman preview via GET /housings/salesman-preview', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, { businessType: 'WHOLE' });

    assertApiSuccess(
      await client.patch(`/api/v1/housings/${housing.id}/staff`, {
        salesmanMemberId: DEMO_IDS.memberAlphaMgr,
      }),
      200,
    );

    const previewRes = await client.get<Record<string, any>>('/api/v1/housings/salesman-preview', {
      query: {
        businessType: 'WHOLE',
        housingId: housing.id,
        roomId: primaryRoom.id,
        transferSide: 'LANDLORD',
      },
    });
    const preview = assertApiSuccess(previewRes, 200);
    expect(preview.salesmanMemberId ?? preview.oldSalesmanMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(typeof (preview.salesmanName ?? preview.oldSalesmanName)).toBe('string');
  });

  it('F4-04: batch replaces takeover salesman (POST /housings/batch-salesman transferSide=LANDLORD)', async () => {
    const { client } = await clientFor('adminAlpha');
    const oldMember = await createTempMember(client, tracker, { label: 'OLD_IN' });
    const newMember = await createTempMember(client, tracker, { label: 'NEW_IN' });

    const { housing: hWhole1, primaryRoom: rWhole1 } = await createTempHousingAndRoom(client, tracker, {
      businessType: 'WHOLE',
    });
    const { housing: hWhole2 } = await createTempHousingAndRoom(client, tracker, {
      businessType: 'WHOLE',
    });
    const { housing: hJoint } = await createTempHousingAndRoom(client, tracker, {
      businessType: 'JOINT',
    });

    // Assign takeover salesman = oldMember on all 3 housings, and room salesman = oldMember on rWhole1
    await Promise.all([
      client.patch(`/api/v1/housings/${hWhole1.id}/staff`, { salesmanMemberId: oldMember.id }).then((r) => assertApiSuccess(r, 200)),
      client.patch(`/api/v1/housings/${hWhole2.id}/staff`, { salesmanMemberId: oldMember.id }).then((r) => assertApiSuccess(r, 200)),
      client.patch(`/api/v1/housings/${hJoint.id}/staff`, { salesmanMemberId: oldMember.id }).then((r) => assertApiSuccess(r, 200)),
      client.patch(`/api/v1/rooms/${rWhole1.id}/staff`, { salesmanMemberId: oldMember.id }).then((r) => assertApiSuccess(r, 200)),
    ]);

    const batchRes = await client.post<Record<string, any>>('/api/v1/housings/batch-salesman', {
      businessType: 'WHOLE',
      transferSide: 'LANDLORD',
      oldSalesmanMemberId: oldMember.id,
      newSalesmanMemberId: newMember.id,
    });
    assertApiSuccess(batchRes, [200, 201]);

    const [d1, d2, dJoint, dRoom1] = await Promise.all([
      client.get<Record<string, any>>(`/api/v1/housings/${hWhole1.id}`).then((r) => assertApiSuccess(r, 200)),
      client.get<Record<string, any>>(`/api/v1/housings/${hWhole2.id}`).then((r) => assertApiSuccess(r, 200)),
      client.get<Record<string, any>>(`/api/v1/housings/${hJoint.id}`).then((r) => assertApiSuccess(r, 200)),
      client.get<Record<string, any>>(`/api/v1/rooms/${rWhole1.id}`).then((r) => assertApiSuccess(r, 200)),
    ]);

    expect(d1.salesmanMemberId).toBe(newMember.id);
    expect(d2.salesmanMemberId).toBe(newMember.id);
    // Different businessType (JOINT) and lease-out Room.salesmanMemberId must remain untouched
    expect(dJoint.salesmanMemberId).toBe(oldMember.id);
    expect(dRoom1.salesmanMemberId).toBe(oldMember.id);
  });

  it('F4-05: batch replaces lease-out salesman (POST /housings/batch-salesman transferSide=ROOM)', async () => {
    const { client } = await clientFor('adminAlpha');
    const oldMember = await createTempMember(client, tracker, { label: 'OLD_OUT' });
    const newMember = await createTempMember(client, tracker, { label: 'NEW_OUT' });

    const { housing: hJoint, primaryRoom: rJoint1 } = await createTempHousingAndRoom(client, tracker, {
      businessType: 'JOINT',
      roomCount: 2,
    });
    const rJoint2 = hJoint.rooms[1] as Record<string, any>;
    const { primaryRoom: rWhole } = await createTempHousingAndRoom(client, tracker, {
      businessType: 'WHOLE',
    });

    await Promise.all([
      client.patch(`/api/v1/housings/${hJoint.id}/staff`, { salesmanMemberId: oldMember.id }).then((r) => assertApiSuccess(r, 200)),
      client.patch(`/api/v1/rooms/${rJoint1.id}/staff`, { salesmanMemberId: oldMember.id }).then((r) => assertApiSuccess(r, 200)),
      client.patch(`/api/v1/rooms/${rJoint2.id}/staff`, { salesmanMemberId: oldMember.id }).then((r) => assertApiSuccess(r, 200)),
      client.patch(`/api/v1/rooms/${rWhole.id}/staff`, { salesmanMemberId: oldMember.id }).then((r) => assertApiSuccess(r, 200)),
    ]);

    const batchRes = await client.post<Record<string, any>>('/api/v1/housings/batch-salesman', {
      businessType: 'JOINT',
      transferSide: 'ROOM',
      oldSalesmanMemberId: oldMember.id,
      newSalesmanMemberId: newMember.id,
    });
    assertApiSuccess(batchRes, [200, 201]);

    const [dHousing, dR1, dR2, dWhole] = await Promise.all([
      client.get<Record<string, any>>(`/api/v1/housings/${hJoint.id}`).then((r) => assertApiSuccess(r, 200)),
      client.get<Record<string, any>>(`/api/v1/rooms/${rJoint1.id}`).then((r) => assertApiSuccess(r, 200)),
      client.get<Record<string, any>>(`/api/v1/rooms/${rJoint2.id}`).then((r) => assertApiSuccess(r, 200)),
      client.get<Record<string, any>>(`/api/v1/rooms/${rWhole.id}`).then((r) => assertApiSuccess(r, 200)),
    ]);

    expect(dR1.salesmanMemberId).toBe(newMember.id);
    expect(dR2.salesmanMemberId).toBe(newMember.id);
    // Takeover housing salesman and WHOLE room must remain untouched
    expect(dHousing.salesmanMemberId).toBe(oldMember.id);
    expect(dWhole.salesmanMemberId).toBe(oldMember.id);
  });
});

describe('Tier 1 — F5: Store & Group Batch Housing Transfer (5 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F5-01: previews store housing transfer counts (POST /housings/transfer-store/preview)', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const storeA = await createTempStore(client, tracker, 'PREV-A');
    const storeB = await createTempStore(client, tracker, 'PREV-B');
    await configureStoreHouseCodePrefix(client, tracker, storeB.id, ['WHOLE'], 'PRV-');

    await createTempHousingAndRoom(client, tracker, { storeId: storeA.id, businessType: 'WHOLE', roomCount: 1 });
    await createTempHousingAndRoom(client, tracker, { storeId: storeA.id, businessType: 'WHOLE', roomCount: 1 });

    const previewRes = await client.post<Record<string, any>>('/api/v1/housings/transfer-store/preview', {
      transferType: 1,
      businessType: 'WHOLE',
      beforeStoreId: storeA.id,
      afterStoreId: storeB.id,
    });
    const preview = assertApiSuccess(previewRes, [200, 201]);

    expect(preview.housingCount ?? preview.wholeCount).toBe(2);
    expect(preview.roomCount ?? preview.wholeCount).toBeGreaterThanOrEqual(2);
  });

  it('F5-02: executes store transfer moving temp store housings & rooms to target store (transferType: 1)', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const storeA = await createTempStore(client, tracker, 'SRC-ST');
    const storeB = await createTempStore(client, tracker, 'DST-ST');
    await configureStoreHouseCodePrefix(client, tracker, storeB.id, ['WHOLE'], 'DST-');

    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
      storeId: storeA.id,
      businessType: 'WHOLE',
    });

    const transferRes = await client.post<Record<string, any>>('/api/v1/housings/transfer-store', {
      transferType: 1,
      businessType: 'WHOLE',
      beforeStoreId: storeA.id,
      afterStoreId: storeB.id,
    });
    assertApiSuccess(transferRes, [200, 201]);

    const hAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    const rAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200);

    expect(hAfter.storeId).toBe(storeB.id);
    expect(rAfter.storeId).toBe(storeB.id);
  });

  it('F5-03: executes group transfer moving group housings & rooms to target group (transferType: 2)', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const storeA = await createTempStore(client, tracker, 'GRP-ST');
    await configureStoreHouseCodePrefix(client, tracker, storeA.id, ['WHOLE'], 'GRP-');
    const group1 = await createTempGroup(client, storeA.id, 'G1');
    const group2 = await createTempGroup(client, storeA.id, 'G2');

    // Create housing under storeA assigned to group1
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
      storeId: storeA.id,
      groupId: group1.id,
      businessType: 'WHOLE',
    });

    const transferRes = await client.post<Record<string, any>>('/api/v1/housings/transfer-store', {
      transferType: 2,
      businessType: 'WHOLE',
      beforeStoreId: storeA.id,
      beforeGroupId: group1.id,
      afterGroupId: group2.id,
    });
    assertApiSuccess(transferRes, [200, 201]);

    const hAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    const rAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200);

    expect(hAfter.storeId).toBe(storeA.id);
    expect(hAfter.groupId).toBe(group2.id);
    expect(rAfter.groupId).toBe(group2.id);
  });

  it('F5-04: preserves houseCode verbatim after store transfer', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const storeA = await createTempStore(client, tracker, 'CODE-A');
    const storeB = await createTempStore(client, tracker, 'CODE-B');
    await configureStoreHouseCodePrefix(client, tracker, storeB.id, ['WHOLE'], 'CDB-');
    const originalHouseCode = uniqueTag('KEEP-HC');

    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
      storeId: storeA.id,
      businessType: 'WHOLE',
      houseCode: originalHouseCode,
    });

    assertApiSuccess(
      await client.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: storeA.id,
        afterStoreId: storeB.id,
      }),
      [200, 201],
    );

    const hAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    const rAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200);

    expect(hAfter.houseCode).toBe(originalHouseCode);
    expect(rAfter.houseCode).toBe(originalHouseCode);
  });

  it('F5-05: preserves historical financial flow store attribution while migrating active work orders & housings to new store', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const storeA = await createTempStore(client, tracker, 'HIST-A');
    const storeB = await createTempStore(client, tracker, 'HIST-B');
    await configureStoreHouseCodePrefix(client, tracker, storeB.id, ['WHOLE'], 'HSB-');

    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
      storeId: storeA.id,
      businessType: 'WHOLE',
    });

    // Discover a valid fee subject ID for creating a settled historical bill/flow in storeA
    const treeRes = await client.get<Array<Record<string, any>>>('/api/v1/finance/fee-subjects');
    const subjects = assertApiSuccess(treeRes, 200);
    expect(subjects.length).toBeGreaterThan(0);
    const feeSubjectId = subjects[0]!.id as string;

    const billRes = await client.post<Record<string, any>>('/api/v1/finance/bills', {
      storeId: storeA.id,
      housingId: housing.id,
      roomId: primaryRoom.id,
      tradeDirection: 'RECEIVABLE',
      sourceType: 'MANUAL_ENTRY',
      counterpartyType: 'TENANT',
      counterpartyName: `历史流水测试_${uniqueTag('FL')}`,
      tradeDate: '2026-11-01',
      settleImmediately: true,
      paymentMethodCode: 'wechat_pay',
      transactionAt: new Date().toISOString(),
      items: [
        {
          feeSubjectId,
          itemTradeDate: '2026-11-01',
          amount: '300.00',
          costBearingParty: 'TENANT',
        },
      ],
    });
    const billData = assertApiSuccess(billRes, [200, 201]);
    const flowId = (billData.flowId ?? billData.settledFlow?.id ?? billData.flows?.[0]?.id) as string | undefined;
    expect(flowId).toBeTruthy();

    // Create an active work order in storeA
    const woRes = await client.post<Record<string, any>>('/api/v1/work-orders', {
      storeId: storeA.id,
      roomId: primaryRoom.id,
      kind: 'REPAIR',
      source: 'PC',
      description: `门店转移工单联动_${uniqueTag('WO')}`,
      directEnterRepair: true,
      responsibility: 'COMPANY',
      collectCost: '0.00',
      partsCost: '50.00',
    });
    const workOrder = assertApiSuccess(woRes, [200, 201]);
    tracker.trackWorkOrder(workOrder.id, client);

    // Execute store transfer A -> B
    assertApiSuccess(
      await client.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: storeA.id,
        afterStoreId: storeB.id,
      }),
      [200, 201],
    );

    // Housing & active work order reflect new storeB
    const hAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    expect(hAfter.storeId).toBe(storeB.id);

    const woList = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/work-orders', {
        query: { storeId: storeB.id, pageSize: 50 },
      }),
      200,
    );
    expect(woList.some((w) => w.id === workOrder.id && w.storeId === storeB.id)).toBe(true);

    // Historical finance flow retains original storeA attribution
    const flowsStoreA = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/finance/flows', {
        query: { storeId: storeA.id, pageSize: 50 },
      }),
      200,
    );
    expect(flowsStoreA.some((f) => f.id === flowId)).toBe(true);
  });
});

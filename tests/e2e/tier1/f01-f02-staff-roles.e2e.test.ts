import { afterEach, describe, expect, it } from 'vitest';
import { assertApiError, assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS } from '../lib/env.js';
import {
  ResourceTracker,
  createRestrictedHelperMaskedMember,
  createTempHousingAndRoom,
  generateChineseIdCard,
  uniqueTag,
} from '../lib/fixtures.js';

function randomMobile(): string {
  const tail = String(Math.floor(10000000 + Math.random() * 89999999));
  return `139${tail}`;
}

describe('Tier 1 — F1: Helper Staff Field & RBAC Field Masking (6 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F1-01: creates and reads helperMemberId on Housing (POST /housings + GET /housings/:id)', async () => {
    const { client } = await clientFor('adminAlpha');
    const createRes = await client.post<Record<string, any>>('/api/v1/housings', {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      houseCode: uniqueTag('F1H'),
      doorNumber: uniqueTag('DR'),
      huxing: '2室1厅1卫',
      ownerFloorPrice: '2400.00',
      roomCount: 1,
      defaultPricingAmount: '3100.00',
      salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      helperMemberId: DEMO_IDS.memberAlphaMgr,
    });
    const created = assertApiSuccess(createRes, [200, 201]);
    tracker.trackHousing(created.id, client);

    expect(created.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);

    const detailRes = await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`);
    const detail = assertApiSuccess(detailRes, 200);
    expect(detail.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(typeof detail.helperName === 'string' && detail.helperName.length > 0).toBe(true);
  });

  it('F1-02: creates and reads helperMemberId on Room (POST /rooms + GET /rooms/:id)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing } = await createTempHousingAndRoom(client, tracker, {
      businessType: 'JOINT',
      roomCount: 1,
    });

    const roomRes = await client.post<Record<string, any>>('/api/v1/rooms', {
      housingId: housing.id,
      roomNumber: uniqueTag('B卧'),
      pricingAmount: '2150.00',
      floorNumber: 6,
      salesmanMemberId: DEMO_IDS.memberAlphaAgent,
      helperMemberId: DEMO_IDS.memberAlphaMgr,
    });
    const room = assertApiSuccess(roomRes, [200, 201]);
    expect(room.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);

    const detailRes = await client.get<Record<string, any>>(`/api/v1/rooms/${room.id}`);
    const detail = assertApiSuccess(detailRes, 200);
    expect(detail.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(detail.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
  });

  it('F1-03: creates and reads helperMemberId on Tenant Contract (POST /contracts + GET /contracts/:id)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const idCard = generateChineseIdCard(26, 'F', new Date('2026-12-01T00:00:00Z'));
    const contractRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      contractType: 'STANDARD_ELECTRONIC',
      housingId: housing.id,
      roomId: primaryRoom.id,
      counterpartyName: `协助签约租客_${uniqueTag('T')}`,
      counterpartyPhone: randomMobile(),
      counterpartyIdType: 'ID_CARD',
      counterpartyIdNumber: idCard,
      contractStart: '2026-12-01',
      contractEnd: '2027-11-30',
      rentPrice: '2800.00',
      depositMoney: '2800.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 0,
      salesmanMemberId: DEMO_IDS.memberAlphaAgent,
      helperMemberId: DEMO_IDS.memberAlphaMgr,
    });
    const contract = assertApiSuccess(contractRes, [200, 201]);
    tracker.trackContract(contract.id, client);

    expect(contract.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);

    const detailRes = await client.get<Record<string, any>>(`/api/v1/contracts/${contract.id}`);
    const detail = assertApiSuccess(detailRes, 200);
    expect(detail.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(typeof detail.helperName === 'string' && detail.helperName.length > 0).toBe(true);
  });

  it('F1-04: creates and persists helperMemberId on Earnest Deposit (POST /rooms/:id/register-deposit)', async () => {
    const { client } = await clientFor('adminAlpha');

    const rulesRes = await client.get<Array<Record<string, any>>>('/api/v1/rules/effective?ruleDomain=AUDIT_GATE');
    const rules = assertApiSuccess(rulesRes, 200);
    const gateRule = rules.find((r) => r.ruleKey === 'contract_gates');
    const origPayload = (gateRule?.effectiveValue ?? {}) as Record<string, unknown>;
    tracker.trackRuleSnapshot(
      {
        scopeType: 'COMPANY',
        scopeId: DEMO_IDS.companyAlpha,
        ruleDomain: 'AUDIT_GATE',
        businessType: null,
        ruleKey: 'contract_gates',
        rulePayload: origPayload,
      },
      client,
    );

    const putRule = await client.put(`/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
      ruleDomain: 'AUDIT_GATE',
      businessType: null,
      ruleKey: 'contract_gates',
      rulePayload: { ...origPayload, earnestRegister: false, earnestRefund: false },
    });
    assertApiSuccess(putRule, 200);

    const { primaryRoom } = await createTempHousingAndRoom(client, tracker);
    tracker.trackCustom('refund-temp-deposit', async () => {
      const profile = await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/profile`);
      const depositBill = Array.isArray(profile.data?.depositBills)
        ? profile.data.depositBills.find(
            (b: Record<string, any>) =>
              b.sourceType === 'DEPOSIT_EARNEST' && b.tradeDirection === 'RECEIVABLE' && b.billStatus !== 'CANCELLED',
          )
        : null;
      if (!depositBill?.id) return;
      await client.post(`/api/v1/rooms/${primaryRoom.id}/refund-deposit`, {
        earnestBillId: depositBill.id,
        refundAmount: '800.00',
        reason: 'E2E 清理定金退还',
      });
    });

    const depRes = await client.post<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/register-deposit`, {
      counterpartyName: `定金客_${uniqueTag('D')}`,
      counterpartyPhone: randomMobile(),
      depositAmount: '800.00',
      expectedMoveInDate: '2026-12-15',
      helperMemberId: DEMO_IDS.memberAlphaMgr,
      remark: 'E2E 定金协助人员测试',
    });
    const depData = assertApiSuccess(depRes, [200, 201]);
    expect(depData.room.leaseState).toBe('RESERVED');

    const depositHelperId = depData.helperMemberId ?? depData.earnest?.helperMemberId ?? depData.room?.helperMemberId;
    expect(depositHelperId).toBe(DEMO_IDS.memberAlphaMgr);

    const profileRes = await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/profile`);
    const profile = assertApiSuccess(profileRes, 200);
    const billHasHelper = Array.isArray(profile.depositBills) && profile.depositBills.some(
      (b: Record<string, any>) => b.helperMemberId === DEMO_IDS.memberAlphaMgr || Boolean(b.helperName),
    );
    expect(
      billHasHelper ||
        profile.room?.helperMemberId === DEMO_IDS.memberAlphaMgr ||
        depData.helperMemberId === DEMO_IDS.memberAlphaMgr,
    ).toBe(true);
  });

  it('F1-05: updates helperMemberId via PATCH /housings/:id/staff & PATCH /rooms/:id/staff', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const patchHousingRes = await client.patch<Record<string, any>>(`/api/v1/housings/${housing.id}/staff`, {
      helperMemberId: DEMO_IDS.memberAlphaMgr,
      reason: 'E2E 调整收房协助人员',
    });
    assertApiSuccess(patchHousingRes, 200);

    const patchRoomRes = await client.patch<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/staff`, {
      helperMemberId: DEMO_IDS.memberAlphaAgent,
      reason: 'E2E 调整出房协助人员',
    });
    assertApiSuccess(patchRoomRes, 200);

    const housingDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    const roomDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200);

    expect(housingDetail.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(roomDetail.helperMemberId).toBe(DEMO_IDS.memberAlphaAgent);
  });

  it('F1-06: enforces viewTenantsHelperName RBAC field masking (adminAlpha unmasked vs restricted position masked)', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const {
      member: restrictedMember,
      session: restrictedSession,
      client: restrictedClient,
    } = await createRestrictedHelperMaskedMember(adminClient, tracker, DEMO_IDS.storePudong);

    // Verify the temporary restricted position explicitly denies viewTenantsHelperName
    expect(restrictedSession.me.fieldMaskingConfig.viewTenantsHelperName).toBe(false);

    const { housing, primaryRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
    });

    // Assign restricted member as room salesman so room stays within its VisibleRangePolicy,
    // and assign memberAlphaMgr as helper so helper name is populated.
    const staffPatch = await adminClient.patch(`/api/v1/rooms/${primaryRoom.id}/staff`, {
      salesmanMemberId: restrictedMember.id,
      helperMemberId: DEMO_IDS.memberAlphaMgr,
    });
    assertApiSuccess(staffPatch, 200);

    const contractRes = await adminClient.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      contractType: 'STANDARD_ELECTRONIC',
      housingId: housing.id,
      roomId: primaryRoom.id,
      counterpartyName: `脱敏测试租客_${uniqueTag('M')}`,
      counterpartyPhone: randomMobile(),
      counterpartyIdType: 'ID_CARD',
      counterpartyIdNumber: generateChineseIdCard(24, 'M', new Date('2026-12-01T00:00:00Z')),
      contractStart: '2026-12-01',
      contractEnd: '2027-11-30',
      rentPrice: '2800.00',
      depositMoney: '2800.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 0,
      salesmanMemberId: restrictedMember.id,
      helperMemberId: DEMO_IDS.memberAlphaMgr,
    });
    const contract = assertApiSuccess(contractRes, [200, 201]);
    tracker.trackContract(contract.id, adminClient);

    const signRes = await adminClient.post(`/api/v1/contracts/${contract.id}/sign`, {
      signMode: 'ELECTRONIC_CA',
      paperFileUrls: [],
    });
    assertApiSuccess(signRes, 200);

    const adminRoom = assertApiSuccess(
      await adminClient.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`),
      200,
    );
    const restrictedRoom = assertApiSuccess(
      await restrictedClient.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`),
      200,
    );

    expect(adminRoom._fieldPermissions.viewTenantsHelperName).toBe(true);
    expect(adminRoom.activeHelperName).toBeTruthy();
    expect(adminRoom.activeHelperName).not.toContain('*');

    expect(restrictedRoom._fieldPermissions.viewTenantsHelperName).toBe(false);
    expect(restrictedRoom.activeHelperName).toBeTruthy();
    expect(restrictedRoom.activeHelperName).toContain('*');
    expect(restrictedRoom.activeHelperName).not.toBe(adminRoom.activeHelperName);
  });
});

describe('Tier 1 — F2: Takeover vs Lease-Out Role Split & Data Scope (6 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F2-01: separates Housing.salesmanMemberId (IN_ROOM_STAFF) from Room.salesmanMemberId (OUT_ROOM_STAFF)', async () => {
    const { client } = await clientFor('adminAlpha');

    const createRes = await client.post<Record<string, any>>('/api/v1/housings', {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'JOINT',
      houseCode: uniqueTag('F2S'),
      doorNumber: uniqueTag('DR'),
      roomCount: 1,
      defaultPricingAmount: '2400.00',
      salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
    });
    const housing = assertApiSuccess(createRes, [200, 201]);
    tracker.trackHousing(housing.id, client);

    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    const roomId = hDetail.rooms[0].id as string;

    // Reassign room lease-out salesman to agent without changing housing takeover salesman
    const patchRoom = await client.patch(`/api/v1/rooms/${roomId}/staff`, {
      salesmanMemberId: DEMO_IDS.memberAlphaAgent,
    });
    assertApiSuccess(patchRoom, 200);

    const updatedHousing = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    const updatedRoom = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${roomId}`), 200);

    expect(updatedHousing.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
    expect(updatedRoom.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
  });

  it('F2-02: separates Housing.butlerMemberId (HOUSE_KEEPER) from Room.roomButlerMemberId (ROOM_BUTLER)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
      businessType: 'JOINT',
    });

    const patchHousing = await client.patch(`/api/v1/housings/${housing.id}/staff`, {
      butlerMemberId: DEMO_IDS.memberAlphaMgr,
    });
    assertApiSuccess(patchHousing, 200);

    const patchRoom = await client.patch(`/api/v1/rooms/${primaryRoom.id}/staff`, {
      roomButlerMemberId: DEMO_IDS.memberAlphaAgent,
    });
    assertApiSuccess(patchRoom, 200);

    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200);
    const rDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200);
    const rProfile = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/profile`),
      200,
    );

    expect(hDetail.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(rDetail.roomButlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(rProfile.room.roomButlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(rProfile.room.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
  });

  it('F2-03: filters GET /api/v1/rooms by staffRole=roomButler|butler|salesman|takeoverSalesman', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker, {
      businessType: 'WHOLE',
    });

    assertApiSuccess(
      await client.patch(`/api/v1/housings/${housing.id}/staff`, {
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
      }),
      200,
    );
    assertApiSuccess(
      await client.patch(`/api/v1/rooms/${primaryRoom.id}/staff`, {
        salesmanMemberId: DEMO_IDS.memberAlphaAgent,
        roomButlerMemberId: DEMO_IDS.memberAlphaPending,
      }),
      200,
    );

    const checks: Array<{ staffRole: string; staffMemberId: string }> = [
      { staffRole: 'takeoverSalesman', staffMemberId: DEMO_IDS.memberAlphaAdmin },
      { staffRole: 'salesman', staffMemberId: DEMO_IDS.memberAlphaAgent },
      { staffRole: 'butler', staffMemberId: DEMO_IDS.memberAlphaMgr },
      { staffRole: 'roomButler', staffMemberId: DEMO_IDS.memberAlphaPending },
    ];

    for (const c of checks) {
      const listRes = await client.get<Array<Record<string, any>>>('/api/v1/rooms', {
        query: {
          staffRole: c.staffRole,
          staffMemberId: c.staffMemberId,
          keyword: housing.houseCode,
          pageSize: 50,
        },
      });
      const items = assertApiSuccess(listRes, 200);
      expect(items.some((r) => r.id === primaryRoom.id)).toBe(true);
    }
  });

  it('F2-04: attributes ContractTreaty.salesmanMemberId to takeover side (LANDLORD_PAYABLE) vs lease-out side (TENANT_RECEIVABLE)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    // Create landlord contract with takeover salesman (memberAlphaMgr)
    const landlordRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'LANDLORD_PAYABLE',
      businessType: 'WHOLE',
      contractType: 'ENTRUST_MANAGED',
      housingId: housing.id,
      counterpartyName: `收房房东_${uniqueTag('L')}`,
      counterpartyPhone: randomMobile(),
      counterpartyIdType: 'ID_CARD',
      counterpartyIdNumber: generateChineseIdCard(40, 'M', new Date('2026-11-01T00:00:00Z')),
      contractStart: '2026-11-01',
      contractEnd: '2028-10-31',
      rentPrice: '2200.00',
      depositMoney: '2200.00',
      paymentMethodCode: 'quarterly',
      freeRentDays: 0,
      salesmanMemberId: DEMO_IDS.memberAlphaMgr,
    });
    const landlordContract = assertApiSuccess(landlordRes, [200, 201]);
    tracker.trackContract(landlordContract.id, client);

    // Create tenant contract with lease-out salesman (memberAlphaAgent)
    const tenantRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      contractType: 'STANDARD_ELECTRONIC',
      housingId: housing.id,
      roomId: primaryRoom.id,
      counterpartyName: `出房租客_${uniqueTag('T')}`,
      counterpartyPhone: randomMobile(),
      counterpartyIdType: 'ID_CARD',
      counterpartyIdNumber: generateChineseIdCard(25, 'F', new Date('2026-12-01T00:00:00Z')),
      contractStart: '2026-12-01',
      contractEnd: '2027-11-30',
      rentPrice: '2900.00',
      depositMoney: '2900.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 0,
      salesmanMemberId: DEMO_IDS.memberAlphaAgent,
    });
    const tenantContract = assertApiSuccess(tenantRes, [200, 201]);
    tracker.trackContract(tenantContract.id, client);

    const lDetail = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${landlordContract.id}`),
      200,
    );
    const tDetail = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${tenantContract.id}`),
      200,
    );

    expect(lDetail.salesmanMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(tDetail.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
  });

  it('F2-05: enforces VisibleRangePolicy scoped listing for agentAlpha (excludes frozen & out-of-scope rooms)', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { client: agentClient } = await clientFor('agentAlpha');

    const adminRooms = assertApiSuccess(
      await adminClient.get<Array<Record<string, any>>>('/api/v1/rooms', { query: { pageSize: 100 } }),
      200,
    );
    const agentRooms = assertApiSuccess(
      await agentClient.get<Array<Record<string, any>>>('/api/v1/rooms', { query: { pageSize: 100 } }),
      200,
    );

    expect(adminRooms.some((r) => r.id === DEMO_IDS.roomAlphaFrozen)).toBe(true);
    expect(agentRooms.some((r) => r.id === DEMO_IDS.roomAlphaJointA)).toBe(true);
    expect(agentRooms.some((r) => r.id === DEMO_IDS.roomAlphaFrozen)).toBe(false);

    const frozenDetailRes = await agentClient.get(`/api/v1/rooms/${DEMO_IDS.roomAlphaFrozen}`);
    assertApiError(frozenDetailRes, 404, 'NOT_FOUND');
  });

  it('F2-06: surfaces takeover vs lease-out performance role split on workbench & reports', async () => {
    const { client } = await clientFor('adminAlpha');

    const [workbenchRes, reportsRes, bundleRes] = await Promise.all([
      client.get<Record<string, any>>('/api/v1/workbench/overview'),
      client.get<Record<string, any>>('/api/v1/reports/summary'),
      client.get<Record<string, any>>(`/api/v1/housings/${DEMO_IDS.housingAlphaJoint}/classic-bundle`),
    ]);

    const workbench = assertApiSuccess(workbenchRes, 200);
    const reports = assertApiSuccess(reportsRes, 200);
    const bundle = assertApiSuccess(bundleRes, 200);

    expect(workbench).toBeDefined();
    expect(reports).toBeDefined();
    expect(bundle.housing.id).toBe(DEMO_IDS.housingAlphaJoint);
    expect(bundle.housing.salesmanName).toBeTruthy();

    // Assert genuine takeover (收房) vs lease-out (出房) performance role split attribution
    const hasSplitInWorkbench = Boolean(
      workbench.performanceSplit ||
        (workbench.takeoverPerformance && workbench.leaseOutPerformance) ||
        workbench.roleStats,
    );
    const hasSplitInReports = Boolean(
      (reports.takeoverPerformance && reports.leaseOutPerformance) ||
        reports.roleSplit ||
        (Array.isArray(reports.staffPerformance) &&
          reports.staffPerformance.some(
            (s: Record<string, any>) => 'takeoverCount' in s && 'leaseOutCount' in s,
          )),
    );
    const hasSplitInBundle = Boolean(
      bundle.performanceSummary &&
        ('takeover' in bundle.performanceSummary || 'takeoverCount' in bundle.performanceSummary),
    );
    expect(hasSplitInWorkbench || hasSplitInReports || hasSplitInBundle).toBe(true);
  });
});

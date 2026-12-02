import { afterEach, describe, expect, it } from 'vitest';
import { AUTH_CODES } from '../../../packages/contracts/src/auth-codes.js';
import { ApiClient, assertApiSuccess } from '../lib/api-client.js';
import { signThroughAfterAudit } from '../lib/contract-activation.js';
import { loginAs, clientFor } from '../lib/auth.js';
import { API_BASE_URL, DEMO_IDS, EXT_IDS, SEED_PASSWORD } from '../lib/env.js';
import {
  ResourceTracker,
  configureStoreHouseCodePrefix,
  createTempHousingAndRoom,
  generateChineseIdCard,
  uniqueTag,
} from '../lib/fixtures.js';
import * as XLSX from '../../../apps/api/node_modules/xlsx';

function randomMobile(): string {
  return `139${String(Math.floor(10000000 + Math.random() * 89999999))}`;
}

async function releaseDepositRoom(adminClient: ApiClient, roomId: string) {
  const profile = await adminClient.get<Record<string, any>>(`/api/v1/rooms/${roomId}/profile`);
  const depositBill = Array.isArray(profile.data?.depositBills)
    ? profile.data.depositBills.find(
        (b: Record<string, any>) =>
          b.sourceType === 'DEPOSIT_EARNEST' && b.tradeDirection === 'RECEIVABLE' && b.billStatus !== 'CANCELLED',
      )
    : null;
  if (!depositBill?.id) return;
  const refRes = await adminClient.post<Record<string, any>>(`/api/v1/rooms/${roomId}/refund-deposit`, {
    earnestBillId: depositBill.id,
    refundAmount: '0.00',
    reason: 'Tier5 cleanup release',
  });
  if (refRes.ok && (refRes.data as any)?.approvalId) {
    await adminClient.post(`/api/v1/approvals/${(refRes.data as any).approvalId}/decision`, {
      decision: 'APPROVE',
      comment: 'Tier5 cleanup',
      version: 1,
    });
  }
}

async function createScopedRoleClient(
  adminClient: ApiClient,
  tracker: ResourceTracker,
  opts: {
    storeId: string;
    dataRange?: 'COMPANY' | 'STORE' | 'SELF';
    authCodes?: string[];
    fieldMaskingConfig?: Record<string, boolean>;
    coreLandlordFields?: Record<string, boolean>;
    coreTenantFields?: Record<string, boolean>;
    canSeeOtherDepositStatus?: boolean;
    visibleRangePolicy?: Record<string, unknown>;
  },
) {
  const coreSlice = {
    landlordFields: opts.coreLandlordFields ?? {},
    tenantFields: opts.coreTenantFields ?? {},
    creatorSelfBypass: false,
    salesmanSelfBypass: false,
    butlerSelfBypass: false,
  };
  const position = assertApiSuccess(
    await adminClient.post<Record<string, any>>('/api/v1/rbac/positions', {
      roleCode: uniqueTag('T5').slice(0, 32).toUpperCase(),
      roleName: uniqueTag('Tier5对抗岗'),
      description: 'Tier 5 白盒对抗测试临时岗位',
      dataRange: opts.dataRange ?? 'STORE',
      viewHousingDataMode: 1,
      authCodes: opts.authCodes ?? Object.values(AUTH_CODES),
      fieldMaskingConfig: opts.fieldMaskingConfig ?? {},
      corePermissions: { WHOLE: coreSlice, JOINT: coreSlice, CENTRALIZED: coreSlice },
      visibleRangePolicy: {
        viewRefineDataMode: 1,
        primaryScopeMode: 'ALL',
        canSeeCityIds: [],
        canSeeStoreIds: opts.dataRange === 'COMPANY' ? [] : [opts.storeId],
        canSeeStoreGroupIds: [],
        canSeeOtherDepositStatus: opts.canSeeOtherDepositStatus ?? true,
        canSeeOtherTreatCheckOut: true,
        canSeeOtherTreatBarter: true,
        canSeeOtherTreatSublease: true,
        canSeeRoomIsFreeze: true,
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
        ...(opts.visibleRangePolicy ?? {}),
      },
    }),
    [200, 201],
  );
  tracker.trackPosition(position.id, adminClient);

  const phone = `131${String(Math.floor(10000000 + Math.random() * 89999999))}`;
  const member = assertApiSuccess(
    await adminClient.post<Record<string, any>>('/api/v1/rbac/employees', {
      realName: uniqueTag('Tier5测试员'),
      phone,
      positionId: position.id,
      storeId: opts.storeId,
      groupId: null,
      password: SEED_PASSWORD,
      appLoginEnabled: true,
      autoLockDays: 0,
    }),
    [200, 201],
  );
  tracker.trackMember(member.id, adminClient);

  const session = await loginAs(phone, DEMO_IDS.companyAlpha, SEED_PASSWORD);
  return {
    position,
    member,
    session,
    client: new ApiClient({ token: session.accessToken }),
  };
}

describe('Tier 5 — White-Box Adversarial Parity & Security Gates', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('T5-GAP-01: STORE-scoped user cannot read, mutate, sign, extend, terminate, or batch-transfer cross-store contracts/housings/rooms', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    assertApiSuccess(await adminClient.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const pudongUser = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      dataRange: 'STORE',
    });

    const { housing: xhHousing, primaryRoom: xhRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha2,
    });
    const xhContract = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: xhHousing.id,
        roomId: xhRoom.id,
        counterpartyName: '徐汇跨店隔离测试客',
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(29, 'M', new Date('2026-12-01T00:00:00Z')),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '3600.00',
        depositMoney: '3600.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(xhContract.id, adminClient);

    const adminSummary = assertApiSuccess(
      await adminClient.get<Record<string, any>>('/api/v1/contracts/summary-counts', {
        query: { rentType: 'TENANT_RECEIVABLE' },
      }),
      200,
    );
    const pudongSummary = assertApiSuccess(
      await pudongUser.client.get<Record<string, any>>('/api/v1/contracts/summary-counts', {
        query: { rentType: 'TENANT_RECEIVABLE' },
      }),
      200,
    );
    expect(pudongSummary.allCount).toBeLessThan(adminSummary.allCount);

    const [getC, previewC, signC, extendC, termC, putLandlord, patchRoom, batchSalesman] = await Promise.all([
      pudongUser.client.get(`/api/v1/contracts/${xhContract.id}`),
      pudongUser.client.get(`/api/v1/contracts/${xhContract.id}/checkout-preview`, {
        query: { actualCheckoutDate: '2027-02-01', checkoutTypeCode: 'normal_expire' },
      }),
      pudongUser.client.post(`/api/v1/contracts/${xhContract.id}/sign`, {
        signMode: 'ELECTRONIC_CA',
        paperFileUrls: [],
      }),
      pudongUser.client.post(`/api/v1/contracts/${xhContract.id}/extend`, {
        newContractEnd: '2028-01-31',
        extendRentPrice: '3600.00',
        version: xhContract.version,
      }),
      pudongUser.client.post(`/api/v1/contracts/${xhContract.id}/terminate`, {}),
      pudongUser.client.put(`/api/v1/housings/${xhHousing.id}/landlord`, { doorNumber: xhHousing.doorNumber }),
      pudongUser.client.patch(`/api/v1/rooms/${xhRoom.id}`, { orientation: 'TAMPERED', version: 1 }),
      pudongUser.client.post('/api/v1/housings/batch-salesman', {
        businessType: 'WHOLE',
        transferSide: 'LANDLORD',
        oldSalesmanMemberId: DEMO_IDS.memberAlphaAdmin,
        newSalesmanMemberId: pudongUser.member.id,
        housingIds: [xhHousing.id],
      }),
    ]);

    for (const res of [getC, previewC, signC, extendC, termC, putLandlord, patchRoom]) {
      expect([403, 404]).toContain(res.status);
    }
    if (batchSalesman.ok) {
      expect((batchSalesman.data as any).updatedHousingCount).toBe(0);
    } else {
      expect([400, 403, 404]).toContain(batchSalesman.status);
    }

    // Recycle-bin cross-store isolation: Pudong STORE user cannot list, restore, or purge Xuhui deleted housings/rooms
    const { housing: xhBinHousing } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha2,
    });
    assertApiSuccess(await adminClient.post(`/api/v1/housings/${xhBinHousing.id}/soft-delete`, {}), 200);
    tracker.trackCustom(`purgeBinHousing:${xhBinHousing.id}`, async () => {
      await adminClient.delete(`/api/v1/recycle-bin/housings/${xhBinHousing.id}`);
    });

    const { rooms: xhJointRooms } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha2,
      businessType: 'JOINT',
      roomCount: 2,
    });
    const xhBinRoom = xhJointRooms[0]!;
    assertApiSuccess(await adminClient.post(`/api/v1/rooms/${xhBinRoom.id}/soft-delete`, {}), 200);
    tracker.trackCustom(`purgeBinRoom:${xhBinRoom.id}`, async () => {
      await adminClient.delete(`/api/v1/recycle-bin/rooms/${xhBinRoom.id}`);
    });

    const [binHousingsRes, binRoomsRes, restoreHRes, purgeHRes, restoreRRes, purgeRRes] = await Promise.all([
      pudongUser.client.get<Array<Record<string, any>>>('/api/v1/recycle-bin/housings'),
      pudongUser.client.get<Array<Record<string, any>>>('/api/v1/recycle-bin/rooms'),
      pudongUser.client.post(`/api/v1/recycle-bin/housings/${xhBinHousing.id}/restore`, {}),
      pudongUser.client.delete(`/api/v1/recycle-bin/housings/${xhBinHousing.id}`),
      pudongUser.client.post(`/api/v1/recycle-bin/rooms/${xhBinRoom.id}/restore`, {}),
      pudongUser.client.delete(`/api/v1/recycle-bin/rooms/${xhBinRoom.id}`),
    ]);

    expect(binHousingsRes.status).toBe(200);
    expect((Array.isArray(binHousingsRes.data) ? binHousingsRes.data : []).some((h) => h.id === xhBinHousing.id)).toBe(false);
    expect(binRoomsRes.status).toBe(200);
    expect((Array.isArray(binRoomsRes.data) ? binRoomsRes.data : []).some((r) => r.id === xhBinRoom.id)).toBe(false);
    for (const res of [restoreHRes, purgeHRes, restoreRRes, purgeRRes]) {
      expect([403, 404]).toContain(res.status);
    }
  });

  it('T5-GAP-02: updateHousingLandlord and updateTenantContract reject masked placeholder strings ("***", "张*", "139****2222") without overwriting real PII', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const h = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/housings/register', {
        businessType: 'WHOLE',
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: uniqueTag('MASK-GUARD'),
        landlordName: '真实房东张三丰',
        landlordPhone: '13911112222',
        landlordIdCard: generateChineseIdCard(35, 'M'),
        payeeAccount: {
          transferAccounts: '真实收款人张三丰',
          accountNumber: '6222021001112223333',
          transferBank: '工商银行上海分行',
        },
      }),
      [200, 201],
    );
    tracker.trackHousing(h.id, adminClient);
    const roomId = h.rooms?.[0]?.id;

    const badLandlordPut = await adminClient.put(`/api/v1/housings/${h.id}/landlord`, {
      landlordName: '张*',
      landlordPhone: '139****2222',
      landlordIdCard: '3101****1234',
      payeeAccount: {
        transferAccounts: '***',
        accountNumber: '***',
        transferBank: '***',
      },
    });
    expect(badLandlordPut.status).toBe(400);

    const landlordAfter = assertApiSuccess(
      await adminClient.get<Record<string, any>>(`/api/v1/housings/${h.id}/landlord-detail`),
      200,
    );
    expect(landlordAfter.landlordName).toBe('真实房东张三丰');
    expect(landlordAfter.payeeAccount?.transferAccounts).toBe('真实收款人张三丰');

    const c = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: h.id,
        roomId,
        counterpartyName: '真实租客李四',
        counterpartyPhone: '13933334444',
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(28, 'M', new Date('2026-12-01T00:00:00Z')),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(c.id, adminClient);

    const badTenantPut = await adminClient.put(`/api/v1/contracts/${c.id}/tenant`, {
      name: '李*',
      phone: '139****4444',
      idCard: '3101****9999',
      refundAccount: '***',
      refundBank: '***',
    });
    expect(badTenantPut.status).toBe(400);

    const contractAfter = assertApiSuccess(await adminClient.get<Record<string, any>>(`/api/v1/contracts/${c.id}`), 200);
    expect(contractAfter.counterpartyNameSnapshot).toBe('真实租客李四');
  });

  it('T5-GAP-03: earnestAmount and earnestSummary respect viewTenantsDepositMoney / TENANT.tenantDeposit gates', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const maskedUser = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      dataRange: 'STORE',
      fieldMaskingConfig: { viewTenantsDepositMoney: false },
      coreTenantFields: { tenantDeposit: false },
      canSeeOtherDepositStatus: true,
    });

    const { housing, primaryRoom } = await createTempHousingAndRoom(adminClient, tracker);
    assertApiSuccess(
      await adminClient.patch(`/api/v1/rooms/${primaryRoom.id}/staff`, { salesmanMemberId: maskedUser.member.id }),
      200,
    );
    assertApiSuccess(
      await adminClient.post(`/api/v1/rooms/${primaryRoom.id}/register-deposit`, {
        counterpartyName: '定金权限验证客',
        counterpartyPhone: randomMobile(),
        depositAmount: '888.00',
        expectedMoveInDate: '2026-12-15',
      }),
      [200, 201],
    );
    tracker.trackCustom(`relDep:${primaryRoom.id}`, () => releaseDepositRoom(adminClient, primaryRoom.id));

    const listRes = await maskedUser.client.get<Array<Record<string, any>>>('/api/v1/rooms', {
      query: { businessType: 'WHOLE', keyword: housing.doorNumber, pageSize: 50 },
    });
    const rows = Array.isArray(listRes.data) ? listRes.data : [];
    const item = rows.find((r) => r.id === primaryRoom.id);
    expect(item).toBeTruthy();
    expect(item?.earnestAmount).not.toBe('888.00');

    const detail = assertApiSuccess(await maskedUser.client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200);
    expect(detail.earnestSummary?.totalAmount).not.toBe('888.00');
    expect(detail.earnestSummary?.settledAmount).not.toBe('0.00');
  });

  it('T5-GAP-04: salesmanName, contractNature, contractStart/End, freeRentDays are masked across detail, classic-bundle, and Excel export', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const maskedUser = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      dataRange: 'STORE',
      fieldMaskingConfig: {
        viewTenantsSalesmanName: false,
        viewTenantsHelperName: false,
        viewTenantsContractNature: false,
        viewLeaseStarttime: false,
        viewLeaseEndtime: false,
        viewGiveDays: false,
        viewLeasePrice: false,
        viewTenantsDepositMoney: false,
      },
      coreTenantFields: {
        salesmanName: false,
        assistantName: false,
        rentPrice: false,
        tenantDeposit: false,
      },
    });

    const { housing, primaryRoom } = await createTempHousingAndRoom(adminClient, tracker);
    const c = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: '脱敏导出测试客',
        counterpartyPhone: randomMobile(),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '3100.00',
        depositMoney: '3100.00',
        paymentMethodCode: 'monthly',
        freeRentDays: 5,
        salesmanMemberId: DEMO_IDS.memberAlphaMgr,
        helperMemberId: DEMO_IDS.memberAlphaAgent,
      }),
      [200, 201],
    );
    tracker.trackContract(c.id, adminClient);
    assertApiSuccess(
      await adminClient.post(`/api/v1/contracts/${c.id}/sign`, { signMode: 'ELECTRONIC_CA', paperFileUrls: [] }),
      200,
    );

    const [roomDet, roomProfile, housingDet, contractDet, bundle] = await Promise.all([
      assertApiSuccess(await maskedUser.client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200),
      assertApiSuccess(await maskedUser.client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/profile`), 200),
      assertApiSuccess(await maskedUser.client.get<Record<string, any>>(`/api/v1/housings/${housing.id}`), 200),
      assertApiSuccess(await maskedUser.client.get<Record<string, any>>(`/api/v1/contracts/${c.id}`), 200),
      assertApiSuccess(await maskedUser.client.get<Record<string, any>>(`/api/v1/housings/${housing.id}/classic-bundle`), 200),
    ]);

    expect(roomDet.salesmanName).not.toBe('徐汇示例店长');
    expect(roomDet.activeContract?.salesmanName).not.toBe('徐汇示例店长');
    expect(roomProfile.room?.salesmanName).not.toBe('徐汇示例店长');
    expect(roomProfile.room?.housingSalesmanName).not.toBe('徐汇示例店长');
    expect(roomProfile.room?.activeSalesmanName).not.toBe('徐汇示例店长');
    expect(roomProfile.contracts?.length).toBeGreaterThanOrEqual(1);
    for (const pc of roomProfile.contracts ?? []) {
      if (pc.rentType === 'TENANT_RECEIVABLE') {
        expect(pc.contractNature).toBe('***');
        expect(pc.contractStart).toBe('***');
        expect(pc.contractEnd).toBe('***');
        expect(pc.giveDays).toBe('***');
      }
    }
    expect(housingDet.salesmanName).not.toBe('徐汇示例店长');
    for (const hr of housingDet.rooms ?? []) {
      expect(hr.salesmanName).not.toBe('徐汇示例店长');
    }
    expect(contractDet.salesmanName).not.toBe('徐汇示例店长');
    expect(contractDet.freeRentDays).not.toBe(5);
    expect(bundle.performanceSummary?.leaseOut?.contracts?.[0]?.salesmanName).not.toBe('徐汇示例店长');
    expect(bundle.tenantContracts?.length).toBeGreaterThanOrEqual(1);
    for (const tc of bundle.tenantContracts ?? []) {
      expect(tc.contractStart).toBe('***');
      expect(tc.contractEnd).toBe('***');
      expect(tc.contractNature).toBe('***');
    }

    const expRes = await fetch(
      `${API_BASE_URL}/api/v1/contracts/export?rentType=TENANT_RECEIVABLE&keyword=${encodeURIComponent(c.contractNo)}`,
      { headers: { Authorization: `Bearer ${maskedUser.session.accessToken}` } },
    );
    expect(expRes.status).toBe(200);
    const wb = XLSX.read(Buffer.from(await expRes.arrayBuffer()), { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[wb.SheetNames[0]]);
    expect(rows[0]?.['业务员']).not.toBe('徐汇示例店长');
    expect(rows[0]?.['合同性质']).not.toBe('新签合同');
    expect(rows[0]?.['合同期限']).not.toBe('2026-12-01至2027-11-30');
  });

  it('T5-GAP-05: batchTransferSalesman and transferStore reject empty housingIds: [] and cross-store group assignment in transferType=2', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    assertApiSuccess(await adminClient.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const salesmanA = await createScopedRoleClient(adminClient, tracker, { storeId: DEMO_IDS.storePudong });
    const { housing: h1 } = await createTempHousingAndRoom(adminClient, tracker, { salesmanMemberId: salesmanA.member.id });
    await createTempHousingAndRoom(adminClient, tracker, { salesmanMemberId: salesmanA.member.id });

    const batchEmpty = await adminClient.post('/api/v1/housings/batch-salesman', {
      businessType: 'WHOLE',
      transferSide: 'LANDLORD',
      oldSalesmanMemberId: salesmanA.member.id,
      newSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
      housingIds: [],
    });
    expect(batchEmpty.status).toBe(400);

    const transferEmptyPreview = await adminClient.post('/api/v1/housings/transfer-store/preview', {
      transferType: 1,
      businessType: 'WHOLE',
      beforeStoreId: DEMO_IDS.storePudong,
      afterStoreId: DEMO_IDS.storeXuhui,
      housingIds: [],
    });
    expect(transferEmptyPreview.status).toBe(400);

    const crossStoreGroup = await adminClient.post('/api/v1/housings/transfer-store/preview', {
      transferType: 2,
      businessType: 'WHOLE',
      beforeStoreId: DEMO_IDS.storePudong,
      beforeGroupId: DEMO_IDS.groupPudongA,
      afterGroupId: DEMO_IDS.groupXuhuiA,
      housingIds: [h1.id],
    });
    expect(crossStoreGroup.status).toBe(400);
  });

  it('T5-GAP-06: grantCoupon rejects billId belonging to a different room', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { primaryRoom: roomA } = await createTempHousingAndRoom(adminClient, tracker);
    const { primaryRoom: roomB } = await createTempHousingAndRoom(adminClient, tracker);

    assertApiSuccess(
      await adminClient.post(`/api/v1/rooms/${roomB.id}/register-deposit`, {
        counterpartyName: '跨房账单防护测试客',
        counterpartyPhone: randomMobile(),
        depositAmount: '600.00',
        expectedMoveInDate: '2026-12-12',
      }),
      [200, 201],
    );
    tracker.trackCustom(`relB:${roomB.id}`, () => releaseDepositRoom(adminClient, roomB.id));
    const profB = assertApiSuccess(await adminClient.get<Record<string, any>>(`/api/v1/rooms/${roomB.id}/profile`), 200);
    const billBId = profB.depositBills[0].id;

    const crossCoupon = await adminClient.post(`/api/v1/rooms/${roomA.id}/coupons`, {
      couponName: '跨房优惠券',
      amount: '100.00',
      billId: billBId,
    });
    expect(crossCoupon.status).toBe(400);
  });

  it('T5-GAP-07: extendContract rejects TO_BE_SIGNED and subleaseContract rejects TERMINATED and LANDLORD_PAYABLE contracts', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(adminClient, tracker);

    const tenantC = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: '状态机守卫测试客',
        counterpartyPhone: randomMobile(),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '2600.00',
        depositMoney: '2600.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(tenantC.id, adminClient);

    const extendUnsigned = await adminClient.post(`/api/v1/contracts/${tenantC.id}/extend`, {
      newContractEnd: '2028-01-31',
      extendRentPrice: '2600.00',
      version: tenantC.version,
    });
    expect([400, 409]).toContain(extendUnsigned.status);

    assertApiSuccess(await adminClient.post(`/api/v1/contracts/${tenantC.id}/terminate`, {}), 200);
    const afterTerm = assertApiSuccess(await adminClient.get<Record<string, any>>(`/api/v1/contracts/${tenantC.id}`), 200);
    const subleaseTerm = await adminClient.post(`/api/v1/contracts/${tenantC.id}/sublease`, {
      subleaseDate: '2027-01-01',
      newTenantName: '已作废转租攻击客',
      newTenantPhone: randomMobile(),
      newRentPrice: '2800.00',
      newDepositMoney: '2800.00',
      markOnly: false,
      version: afterTerm.version,
    });
    expect([400, 409]).toContain(subleaseTerm.status);

    const landlordC = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'LANDLORD_PAYABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        counterpartyName: '房东合同禁止转租',
        counterpartyPhone: randomMobile(),
        contractStart: '2026-12-01',
        contractEnd: '2028-11-30',
        rentPrice: '2000.00',
        depositMoney: '2000.00',
        paymentMethodCode: 'quarterly',
      }),
      [200, 201],
    );
    tracker.trackContract(landlordC.id, adminClient);
    const subleaseLandlord = await adminClient.post(`/api/v1/contracts/${landlordC.id}/sublease`, {
      subleaseDate: '2027-01-01',
      newTenantName: '房东合同转租攻击',
      newTenantPhone: randomMobile(),
      newRentPrice: '2800.00',
      newDepositMoney: '2800.00',
      markOnly: false,
      version: landlordC.version,
    });
    expect([400, 409]).toContain(subleaseLandlord.status);

    // Full sublease (markOnly: false) cancels future PENDING bills on old contract
    const { housing: subH, primaryRoom: subR } = await createTempHousingAndRoom(adminClient, tracker);
    const oldSubC = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: subH.id,
        roomId: subR.id,
        counterpartyName: '原承租人转租清理',
        counterpartyPhone: randomMobile(),
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(oldSubC.id, adminClient);
    const { signed: signedOld, active: activeOld } = await signThroughAfterAudit(adminClient, oldSubC.id, {
      signMode: 'ELECTRONIC_CA',
      paperFileUrls: [],
    });
    expect(signedOld.contractStatus).toBe('ACTIVE');
    expect(activeOld.contractStatus).toBe('ACTIVE');
    const newSubC = assertApiSuccess(
      await adminClient.post<Record<string, any>>(`/api/v1/contracts/${oldSubC.id}/sublease`, {
        subleaseDate: '2027-01-01',
        newTenantName: '新承租人接盘',
        newTenantPhone: randomMobile(),
        newRentPrice: '2900.00',
        newDepositMoney: '2900.00',
        markOnly: false,
        version: activeOld.version,
      }),
      [200, 201],
    );
    tracker.trackContract(newSubC.id, adminClient);
    const subProfile = assertApiSuccess(
      await adminClient.get<Record<string, any>>(`/api/v1/rooms/${subR.id}/profile`),
      200,
    );
    const futureBills = (subProfile.tenantBills ?? []).filter(
      (b: Record<string, any>) =>
        b.counterpartyName === '原承租人转租清理' &&
        b.sourceType === 'CONTRACT_CYCLE' &&
        String(b.tradeDate || '') > '2027-01-01',
    );
    expect(futureBills.length).toBeGreaterThanOrEqual(1);
    for (const fb of futureBills) {
      expect(fb.billStatus).toBe('CANCELLED');
    }
  });

  it('T5-GAP-08: empty string "" and non-UUID optional fields/query params return 400 VALIDATION_ERROR instead of 500 INTERNAL_ERROR', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(adminClient, tracker);

    const responses = await Promise.all([
      adminClient.post('/api/v1/housings/register', {
        businessType: 'WHOLE',
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: uniqueTag('BAD-UUID'),
        salesmanMemberId: '',
        landlordName: '空UUID测试',
        landlordPhone: randomMobile(),
      }),
      adminClient.put(`/api/v1/housings/${housing.id}/landlord`, { butlerMemberId: 'not-a-uuid' }),
      adminClient.post('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: '空业务员测试',
        counterpartyPhone: randomMobile(),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '2500.00',
        depositMoney: '2500.00',
        paymentMethodCode: 'monthly',
        salesmanMemberId: '',
      }),
      adminClient.get('/api/v1/rooms', { query: { storeId: 'not-a-uuid' } }),
      adminClient.get('/api/v1/contracts', { query: { rentType: 'TENANT_RECEIVABLE', storeId: 'not-a-uuid' } }),
      adminClient.get('/api/v1/butlers', { query: { housingId: 'not-a-uuid' } }),
      adminClient.get('/api/v1/housings/salesman-preview', { query: { businessType: 'WHOLE', oldSalesmanMemberId: 'not-a-uuid' } }),
      adminClient.get('/api/v1/crm/reserve-housings', { query: { storeId: 'not-a-uuid' } }),
      adminClient.get('/api/v1/work-orders', { query: { storeId: 'not-a-uuid' } }),
      adminClient.get('/api/v1/decorate-reports', { query: { storeId: 'not-a-uuid' } }),
      adminClient.get('/api/v1/assets', { query: { roomId: 'not-a-uuid' } }),
      adminClient.get('/api/v1/goods-work-orders', { query: { housingId: 'not-a-uuid' } }),
    ]);

    for (const res of responses) {
      expect(res.status).toBeLessThan(500);
      expect(res.status).toBe(400);
    }
  });

  it('T5-GAP-09: refund-deposit, grantCoupon, and IoT RECHARGE reject negative money and negative energy deltas', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(adminClient, tracker);

    const iotDev = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/iot/devices', {
        vendorAccountId: EXT_IDS.vendorZhifangAlpha,
        storeId: DEMO_IDS.storePudong,
        housingId: housing.id,
        roomId: primaryRoom.id,
        deviceType: 'ELECTRICITY_METER',
        deviceSerialNo: uniqueTag('ELEC-NEG').slice(0, 32),
        deviceName: '负值拦截测试电表',
        payModel: 'PREPAID',
        unitPrice: '1.2000',
        autoAuthorizeFlag: true,
      }),
      [200, 201],
    );
    tracker.trackIotDevice(iotDev.id, adminClient);

    const [negRefund, negCoupon, negRec, negCmd] = await Promise.all([
      adminClient.post(`/api/v1/rooms/${primaryRoom.id}/refund-deposit`, {
        refundAmount: '-100.00',
        reason: 'Negative refund test',
      }),
      adminClient.post(`/api/v1/rooms/${primaryRoom.id}/coupons`, {
        couponName: '负金额券',
        amount: '-50.00',
      }),
      adminClient.post(`/api/v1/iot/devices/${iotDev.id}/records`, {
        eventType: 'RECHARGE',
        amountYuan: '-100.00',
        quantityDelta: '-50.0000',
      }),
      adminClient.post(`/api/v1/iot/devices/${iotDev.id}/commands`, {
        commandType: 'RECHARGE',
        amount: '-80.00',
      }),
    ]);

    expect(negRefund.status).toBe(400);
    expect(negCoupon.status).toBe(400);
    expect(negRec.status).toBe(400);
    expect(negCmd.status).toBe(400);
  });

  it('T5-GAP-10: updateHousingLandlord modifying butlerMemberId writes a ButlerAssignmentRecord entry', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { housing } = await createTempHousingAndRoom(adminClient, tracker, {
      businessType: 'JOINT',
      roomCount: 2,
    });

    assertApiSuccess(
      await adminClient.put(`/api/v1/housings/${housing.id}/landlord`, {
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
      }),
      200,
    );

    const recRes = assertApiSuccess(
      await adminClient.get<any>('/api/v1/butlers/records', { query: { housingId: housing.id } }),
      200,
    );
    const records = Array.isArray(recRes) ? recRes : (recRes?.items ?? []);
    expect(records.length).toBeGreaterThanOrEqual(1);
    expect(records[0].newButlerMemberId ?? records[0].butlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);
  });

  it('T5-GAP-11: settled/terminated contract blocks repeat checkout, renew, and toggle-freeze with 409', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      roomCount: 1,
    });

    const created = assertApiSuccess(
      await adminClient.post<{ id: string; version: number }>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: '已退租防重入测试',
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(28, 'F', new Date('2026-01-01T00:00:00Z')),
        contractStart: '2026-01-01',
        contractEnd: '2027-01-31',
        rentPrice: '3200.00',
        depositMoney: '3200.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(created.id, adminClient);

    const { signed, active } = await signThroughAfterAudit(adminClient, created.id, {
      signMode: 'ELECTRONIC_CA',
      paperFileUrls: [],
    });
    expect(signed.contractStatus).toBe('ACTIVE');
    expect(active.contractStatus).toBe('ACTIVE');

    const checkout1 = await adminClient.post(`/api/v1/contracts/${created.id}/checkout`, {
      actualCheckoutDate: '2026-06-01',
      checkoutTypeCode: 'NORMAL',
      bypassApprovalGate: true,
      version: active.version,
    });
    expect(checkout1.status).toBeLessThan(300);

    const closed = assertApiSuccess(
      await adminClient.get<{ version: number; contractStatus: string }>(`/api/v1/contracts/${created.id}`),
      200,
    );
    expect(closed.contractStatus).toBe('SETTLED_CLOSED');

    const checkout2 = await adminClient.post(`/api/v1/contracts/${created.id}/checkout`, {
      actualCheckoutDate: '2026-06-02',
      checkoutTypeCode: 'NORMAL',
      bypassApprovalGate: true,
      version: closed.version,
    });
    expect(checkout2.status).toBe(409);

    const renewClosed = await adminClient.post(`/api/v1/contracts/${created.id}/renew`, {
      newContractEnd: '2028-01-31',
      newRentPrice: '3600.00',
      version: closed.version,
    });
    expect(renewClosed.status).toBe(409);

    const freezeClosed = await adminClient.post(`/api/v1/contracts/${created.id}/toggle-freeze`, {});
    expect(freezeClosed.status).toBe(409);
  });

  it('T5-GAP-12: updateHousingLandlord and updateContract persist utilityCardNumbers, ownershipInfo, physical fields, and enterpriseInfo', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const tag = uniqueTag('t5-gap12');
    const regRes = assertApiSuccess(
      await adminClient.post<{ id: string; rooms?: Array<{ id: string }> }>('/api/v1/housings/register', {
        businessType: 'WHOLE',
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: `G12-${tag}`,
        roomCount: 1,
        floorNumber: 5,
        totalFloor: 18,
        hasElevator: true,
        trustType: 'LEASED_FROM_LANDLORD',
        landlordNature: 'ENTERPRISE',
        landlordName: '初始房东企业',
        landlordPhone: randomMobile(),
        enterpriseInfo: {
          companyName: '初始房东企业',
          businessLicenseNo: '91310000MA1FL00012',
          legalPersonName: '旧房东法人',
          operatorName: '旧房东经办',
        },
        ownershipInfo: { ownerName: '旧产权人', certName: '不动产权证', certNo: 'OLD-CERT-12' },
        utilityCardNumbers: { waterCardNo: 'W-OLD-12', electricCardNo: 'E-OLD-12', gasCardNo: 'G-OLD-12' },
        hostingStartTime: '2026-01-01',
        hostingEndTime: '2028-12-31',
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
      }),
      [200, 201],
    );
    const housingId = regRes.id;
    tracker.trackHousing(housingId, adminClient);

    const detail1 = assertApiSuccess(
      await adminClient.get<{ version: number }>(`/api/v1/housings/${housingId}/landlord-detail`),
      200,
    );
    const bundle1 = assertApiSuccess(
      await adminClient.get<{ rooms: Array<{ id: string }> }>(`/api/v1/housings/${housingId}/classic-bundle`),
      200,
    );
    const roomId = regRes.rooms?.[0]?.id ?? bundle1.rooms[0]!.id;

    assertApiSuccess(
      await adminClient.put(`/api/v1/housings/${housingId}/landlord`, {
        mode: 'EDIT',
        version: detail1.version,
        floorNumber: 12,
        hasElevator: false,
        utilityCardNumbers: { waterCardNo: 'W-NEW-12', electricCardNo: 'E-NEW-12', gasCardNo: 'G-NEW-12' },
        ownershipInfo: { ownerName: '新产权人', certName: '不动产权证', certNo: 'NEW-CERT-12' },
        enterpriseInfo: {
          companyName: '新房东企业',
          businessLicenseNo: '91310000MA1FL99912',
          legalPersonName: '新房东法人',
          operatorName: '新房东经办',
        },
      }),
      200,
    );
    const detail2 = assertApiSuccess(
      await adminClient.get<{
        floorNumber: number | null;
        hasElevator: boolean | null;
        utilityCardNumbers: { waterCardNo?: string | null };
        propertyOwnershipMeta: { certNo?: string | null } | null;
        enterpriseInfo?: { legalPersonName?: string | null } | null;
      }>(`/api/v1/housings/${housingId}/landlord-detail`),
      200,
    );
    expect(detail2.floorNumber).toBe(12);
    expect(detail2.hasElevator).toBe(false);
    expect(detail2.utilityCardNumbers?.waterCardNo).toBe('W-NEW-12');
    expect(detail2.propertyOwnershipMeta?.certNo).toBe('NEW-CERT-12');
    expect(detail2.enterpriseInfo?.legalPersonName).toBe('新房东法人');

    const tenantRes = assertApiSuccess(
      await adminClient.post<{ id: string; version: number }>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId,
        roomId,
        tenantNature: 'ENTERPRISE',
        name: '初始承租企业',
        phone: randomMobile(),
        enterpriseInfo: {
          companyName: '初始承租企业',
          businessLicenseNo: '91310000MA1TZ00034',
          legalPersonName: '租客旧法人',
          operatorName: '租客旧经办',
        },
        leaseStarttime: '2026-02-01',
        leaseEndtime: '2027-01-31',
        leasePrice: '3500.00',
        depositMoney: '3500.00',
        paymentMethod: 1,
        registrationType: 'SIGNED',
      }),
      [200, 201],
    );
    tracker.trackContract(tenantRes.id, adminClient);

    assertApiSuccess(
      await adminClient.patch(`/api/v1/contracts/${tenantRes.id}`, {
        mode: 'EDIT',
        version: tenantRes.version,
        enterpriseInfo: {
          companyName: '更新承租企业',
          businessLicenseNo: '91310000MA1TZ99934',
          legalPersonName: '租客新法人',
          operatorName: '租客新经办',
        },
      }),
      200,
    );
    const updatedContract = assertApiSuccess(
      await adminClient.get<{ enterpriseInfo?: { companyName?: string; legalPersonName?: string } }>(
        `/api/v1/contracts/${tenantRes.id}`,
      ),
      200,
    );
    expect(updatedContract.enterpriseInfo?.companyName).toBe('更新承租企业');
    expect(updatedContract.enterpriseInfo?.legalPersonName).toBe('租客新法人');
  });

  it('T5-GAP-13: STORE-scoped user cannot read or mutate cross-store approvals, IoT locks, work orders, or CRM reserve housings', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    assertApiSuccess(await adminClient.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const xuhuiStaff = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storeXuhui,
      dataRange: 'STORE',
    });

    const tag = uniqueTag('t5-gap13');
    const { primaryRoom: pudongRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      roomCount: 1,
    });

    // 1. CRM ReserveHousing + Governance Approval in Pudong
    const rh = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/crm/reserve-housings', {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `浦东保密盘-${tag}`,
        ownerSurname: '浦东业主',
        ownerPhone: randomMobile(),
      }),
      [200, 201],
    );
    tracker.trackReserveHousing(rh.id, adminClient);

    const subApp = assertApiSuccess(
      await adminClient.post<{ approvalId: string }>(`/api/v1/crm/reserve-housings/${rh.id}/submit-approval`, {}),
      [200, 201],
    );

    const crmPatchXuhui = await xuhuiStaff.client.patch(`/api/v1/crm/reserve-housings/${rh.id}`, {
      ownerSurname: '跨店篡改',
    });
    expect([403, 404]).toContain(crmPatchXuhui.status);

    const appDetailXuhui = await xuhuiStaff.client.get(`/api/v1/approvals/${subApp.approvalId}`);
    expect([403, 404]).toContain(appDetailXuhui.status);
    const appDecideXuhui = await xuhuiStaff.client.post(`/api/v1/approvals/${subApp.approvalId}/decision`, {
      decision: 'REJECT',
      comment: 'cross-store',
      version: 1,
    });
    expect([403, 404]).toContain(appDecideXuhui.status);

    // 2. WorkOrder in Pudong
    const wo = assertApiSuccess(
      await adminClient.post<{ id: string; version: number }>('/api/v1/work-orders', {
        storeId: DEMO_IDS.storePudong,
        roomId: pudongRoom.id,
        kind: 'REPAIR',
        description: `浦东工单-${tag}`,
      }),
      [200, 201],
    );
    tracker.trackWorkOrder(wo.id, adminClient);

    const woTransXuhui = await xuhuiStaff.client.post(`/api/v1/work-orders/${wo.id}/transition`, {
      nextStatus: 'DISPATCHED',
      version: wo.version,
    });
    expect([403, 404]).toContain(woTransXuhui.status);

    // 3. IoT SmartLock in Pudong
    const unlockXuhui = await xuhuiStaff.client.post(`/api/v1/iot/devices/${EXT_IDS.deviceLockA}/commands`, {
      commandType: 'UNLOCK',
      remark: 'cross-store',
    });
    expect([403, 404]).toContain(unlockXuhui.status);
  });

  it('T5-GAP-14: non-existent foreign-key UUIDs return 400/404 instead of 500 Internal server error', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const fakeUuid = '00000000-0000-4000-8000-000000000999';

    const r1 = await adminClient.post('/api/v1/crm/reserve-housings', {
      storeId: fakeUuid,
      businessType: 'WHOLE',
      propertyAddress: '不存在门店测试地址',
    });
    expect([400, 404]).toContain(r1.status);

    const r2 = await adminClient.post('/api/v1/contract-channels', {
      legalSubjectId: fakeUuid,
      providerCode: 'INTERNAL_SEAL',
    });
    expect([400, 404]).toContain(r2.status);

    const r3 = await adminClient.post('/api/v1/wechat/viewings', {
      roomId: fakeUuid,
      visitorName: '测试访客',
      visitorPhone: '13800009999',
      lookingTime: new Date().toISOString(),
    });
    expect([400, 404]).toContain(r3.status);
  });

  it('T5-GAP-15: STORE-scoped user cannot read, export, create, freeze, settle, remind, or reverse cross-store finance bills/flows/wechat-payments', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    assertApiSuccess(await adminClient.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const { client: xuhuiMgrClient, session: xuhuiMgrSession } = await clientFor('managerAlpha'); // STORE_MANAGER in storeXuhui
    const xuhuiReverser = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storeXuhui,
      dataRange: 'STORE',
      authCodes: [
        'finance:bill:view',
        'finance:bill:settle',
        'finance:flow:view',
        'finance:flow:reverse',
      ],
    });

    const feeSubjects = assertApiSuccess(
      await adminClient.get<Array<{ id: string }>>('/api/v1/finance/fee-subjects'),
      200,
    );
    const feeSubjectId = feeSubjects[0]!.id;
    const tag = uniqueTag('t5-gap15');

    const b1 = assertApiSuccess(
      await adminClient.post<{ id: string; version: number }>('/api/v1/finance/bills', {
        storeId: DEMO_IDS.storePudong,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'TENANT',
        counterpartyName: `浦东账单隔离-${tag}`,
        tradeDate: '2026-06-01',
        items: [{ feeSubjectId, itemTradeDate: '2026-06-01', amount: '500.00' }],
      }),
      [200, 201],
    );
    const b2 = assertApiSuccess(
      await adminClient.post<{ id: string; version: number }>('/api/v1/finance/bills', {
        storeId: DEMO_IDS.storePudong,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'TENANT',
        counterpartyName: `浦东红冲隔离-${tag}`,
        tradeDate: '2026-06-01',
        items: [{ feeSubjectId, itemTradeDate: '2026-06-01', amount: '600.00' }],
      }),
      [200, 201],
    );

    let flowPudong: { id: string; version: number } | null = null;
    try {
      const listXuhui = assertApiSuccess(
        await xuhuiMgrClient.get<Array<{ id: string }>>(`/api/v1/finance/bills?keyword=${tag}`),
        200,
      );
      expect(listXuhui.some((b) => b.id === b1.id || b.id === b2.id)).toBe(false);

      const arrearsXuhui = assertApiSuccess(
        await xuhuiMgrClient.get<{ items: Array<{ id: string }> }>('/api/v1/finance/arrears'),
        200,
      );
      expect(arrearsXuhui.items.some((b) => b.id === b1.id || b.id === b2.id)).toBe(false);

      const expBillsRes = await fetch(
        `${API_BASE_URL}/api/v1/finance/bills/export?keyword=${encodeURIComponent(tag)}`,
        { headers: { Authorization: `Bearer ${xuhuiMgrSession.accessToken}` } },
      );
      expect(expBillsRes.status).toBe(200);
      const expWb = XLSX.read(Buffer.from(await expBillsRes.arrayBuffer()), { type: 'buffer' });
      const expRows = XLSX.utils.sheet_to_json<Record<string, any>>(expWb.Sheets[expWb.SheetNames[0]]);
      expect(expRows.some((r) => String(r['收付款人'] ?? '').includes(tag))).toBe(false);

      const detailXuhui = await xuhuiMgrClient.get(`/api/v1/finance/bills/${b1.id}`);
      expect([403, 404]).toContain(detailXuhui.status);

      const patchXuhui = await xuhuiMgrClient.patch(`/api/v1/finance/bills/${b1.id}`, {
        isFrozen: true,
        version: b1.version,
      });
      expect([403, 404]).toContain(patchXuhui.status);

      const settleXuhui = await xuhuiMgrClient.post(
        `/api/v1/finance/bills/${b1.id}/settle`,
        {
          paymentMethodCode: 'cash',
          tradeAmount: '500.00',
          transactionAt: new Date().toISOString(),
          evidencePictureUrls: [],
          version: b1.version,
        },
        { headers: { 'Idempotency-Key': `t5-gap15-settle-${tag}` } },
      );
      expect([403, 404]).toContain(settleXuhui.status);

      const remindXuhui = await xuhuiMgrClient.post('/api/v1/finance/bills/batch-remind', {
        billIds: [b1.id],
        channel: 'SMS',
      });
      expect([403, 404]).toContain(remindXuhui.status);

      const createPudongAsXuhui = await xuhuiMgrClient.post('/api/v1/finance/bills', {
        storeId: DEMO_IDS.storePudong,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'TENANT',
        counterpartyName: `跨店制单拦截-${tag}`,
        tradeDate: '2026-06-01',
        items: [{ feeSubjectId, itemTradeDate: '2026-06-01', amount: '100.00' }],
      });
      expect([403, 404]).toContain(createPudongAsXuhui.status);

      flowPudong = assertApiSuccess(
        await adminClient.post<{ id: string; version: number }>(
          `/api/v1/finance/bills/${b2.id}/settle`,
          {
            paymentMethodCode: 'cash',
            tradeAmount: '600.00',
            transactionAt: new Date().toISOString(),
            evidencePictureUrls: [],
            version: b2.version,
          },
          { headers: { 'Idempotency-Key': `t5-gap15-admin-${tag}` } },
        ),
        200,
      );

      const flowsXuhui = assertApiSuccess(
        await xuhuiReverser.client.get<Array<{ id: string }>>(`/api/v1/finance/flows?keyword=${tag}`),
        200,
      );
      expect(flowsXuhui.some((f) => f.id === flowPudong!.id)).toBe(false);

      const revXuhui = await xuhuiReverser.client.post(
        `/api/v1/finance/flows/${flowPudong.id}/reverse`,
        { reverseReason: 'cross-store reverse test', version: flowPudong.version },
        { headers: { 'Idempotency-Key': `t5-gap15-rev-${tag}` } },
      );
      expect([403, 404]).toContain(revXuhui.status);

      const wpXuhui = assertApiSuccess(
        await xuhuiMgrClient.get<{ items: Array<{ storeId: string }> }>('/api/v1/wechat/payments?channel=ALL'),
        200,
      );
      expect(wpXuhui.items.some((i) => i.storeId === DEMO_IDS.storePudong)).toBe(false);
    } finally {
      const cur1 = await adminClient.get<{ version: number }>(`/api/v1/finance/bills/${b1.id}`);
      if (cur1.ok) {
        await adminClient.delete(`/api/v1/finance/bills/${b1.id}`, {
          body: { reason: 't5-gap15 cleanup', version: cur1.data.version },
        });
      }
      if (flowPudong) {
        await adminClient.post(
          `/api/v1/finance/flows/${flowPudong.id}/reverse`,
          { reverseReason: 't5-gap15 cleanup reversal', version: flowPudong.version },
          { headers: { 'Idempotency-Key': `t5-gap15-clean-rev-${tag}` } },
        );
      }
      const cur2 = await adminClient.get<{ version: number }>(`/api/v1/finance/bills/${b2.id}`);
      if (cur2.ok) {
        await adminClient.delete(`/api/v1/finance/bills/${b2.id}`, {
          body: { reason: 't5-gap15 cleanup', version: cur2.data.version },
        });
      }
    }
  });

  it('T5-GAP-16: STORE-scoped manager cannot overwrite cross-store or company-wide IoT utility rules', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { client: xuhuiMgrClient } = await clientFor('managerAlpha');
    const { primaryRoom: pudongRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      roomCount: 1,
    });

    const basePayload = {
      utilityType: 'ELECTRICITY_METER',
      payModel: 'PREPAID',
      accountMode: 'ROOM',
      basePrice: '9.99',
      surchargePrice: '0.00',
      leaseStartClear: false,
      leaseEndClear: false,
      contractExpirePowerOff: true,
      billOverduePowerOff: true,
      billOverdueDays: 0,
      controlElectricOnWaterDebt: false,
      lowPowerProtectionEnabled: false,
      protectionStartHour: 0,
      protectionEndHour: 6,
      cutThreshold: '0.00',
      lowAlertThreshold: '20.00',
    };

    const crossRoom = await xuhuiMgrClient.put('/api/v1/iot/utility-rules', {
      ...basePayload,
      scopeType: 'ROOM',
      scopeId: pudongRoom.id,
    });
    expect([403, 404]).toContain(crossRoom.status);

    const crossStore = await xuhuiMgrClient.put('/api/v1/iot/utility-rules', {
      ...basePayload,
      scopeType: 'STORE',
      scopeId: DEMO_IDS.storePudong,
    });
    expect([403, 404]).toContain(crossStore.status);

    const crossCommunity = await xuhuiMgrClient.put('/api/v1/iot/utility-rules', {
      ...basePayload,
      scopeType: 'COMMUNITY',
      scopeId: DEMO_IDS.communityAlpha1,
    });
    expect([403, 404]).toContain(crossCommunity.status);

    const crossCompany = await xuhuiMgrClient.put('/api/v1/iot/utility-rules', {
      ...basePayload,
      scopeType: 'COMPANY',
    });
    expect([403, 404]).toContain(crossCompany.status);
  });

  it('T5-GAP-17: updateTenantContract rejects editing SETTLED_CLOSED or TERMINATED contracts with 409', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      roomCount: 1,
    });

    const created = assertApiSuccess(
      await adminClient.post<{ id: string; version: number }>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: '终态防篡改测试',
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(27, 'M', new Date('2026-01-01T00:00:00Z')),
        contractStart: '2026-01-01',
        contractEnd: '2026-12-31',
        rentPrice: '3100.00',
        depositMoney: '3100.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(created.id, adminClient);

    const { signed, active } = await signThroughAfterAudit(adminClient, created.id, {
      signMode: 'ELECTRONIC_CA',
      paperFileUrls: [],
    });
    expect(signed.contractStatus).toBe('ACTIVE');
    expect(active.contractStatus).toBe('ACTIVE');
    await adminClient.post(`/api/v1/contracts/${created.id}/checkout`, {
      actualCheckoutDate: '2026-06-01',
      checkoutTypeCode: 'NORMAL',
      bypassApprovalGate: true,
      version: active.version,
    });

    const closed = assertApiSuccess(
      await adminClient.get<{ version: number; contractStatus: string }>(`/api/v1/contracts/${created.id}`),
      200,
    );
    expect(closed.contractStatus).toBe('SETTLED_CLOSED');

    const patchClosed = await adminClient.patch(`/api/v1/contracts/${created.id}`, {
      mode: 'EDIT',
      version: closed.version,
      name: '篡改已退租姓名',
      leasePrice: '9999.00',
    });
    expect(patchClosed.status).toBe(409);

    const putClosed = await adminClient.put(`/api/v1/contracts/${created.id}/tenant`, {
      mode: 'EDIT',
      version: closed.version,
      name: '篡改已退租姓名',
    });
    expect(putClosed.status).toBe(409);

    const termCreated = assertApiSuccess(
      await adminClient.post<{ id: string; version: number }>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: '作废终态防篡改测试',
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(26, 'F', new Date('2026-03-01T00:00:00Z')),
        contractStart: '2026-03-01',
        contractEnd: '2027-02-28',
        rentPrice: '3100.00',
        depositMoney: '3100.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(termCreated.id, adminClient);

    const terminated = assertApiSuccess(
      await adminClient.post<{ version: number; contractStatus: string }>(`/api/v1/contracts/${termCreated.id}/terminate`, {}),
      200,
    );
    expect(terminated.contractStatus).toBe('TERMINATED');

    const patchTerminated = await adminClient.patch(`/api/v1/contracts/${termCreated.id}`, {
      mode: 'EDIT',
      version: terminated.version,
      name: '篡改已作废姓名',
    });
    expect(patchTerminated.status).toBe(409);
  });

  it('T5-GAP-18: reports/operation-analytics, reports/summary?storeId, and workbench/overview enforce STORE and SELF data scope without cross-store or peer leaks', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    assertApiSuccess(await adminClient.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const { client: xuhuiMgrClient } = await clientFor('managerAlpha');

    const selfUserA = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storeXuhui,
      dataRange: 'SELF',
    });
    const selfUserB = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storeXuhui,
      dataRange: 'SELF',
    });

    const tag = uniqueTag('t5-gap18');

    // 1. Pudong housing (2 rooms: 1 leased + 1 vacant) & active contract
    const { housing: pudongHousing, rooms: pudongRooms } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'JOINT',
      roomCount: 2,
    });
    const pudongDraft = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'JOINT',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: pudongHousing.id,
        roomId: pudongRooms[0]!.id,
        counterpartyName: `浦东分析保密客-${tag}`,
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(28, 'M', new Date('2026-01-01T00:00:00Z')),
        contractStart: '2026-01-01',
        contractEnd: '2027-12-31',
        rentPrice: '4200.00',
        depositMoney: '4200.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(pudongDraft.id, adminClient);
    const pudongSigned = await signThroughAfterAudit(adminClient, pudongDraft.id, {
      signMode: 'ELECTRONIC_CA',
      paperFileUrls: [],
    });
    expect(pudongSigned.signed.contractStatus).toBe('ACTIVE');
    expect(pudongSigned.active.contractStatus).toBe('ACTIVE');

    // 2. Xuhui housing & contract owned by selfUserA
    const { housing: xuhuiHousingA, primaryRoom: xuhuiRoomA } = await createTempHousingAndRoom(
      selfUserA.client,
      tracker,
      {
        storeId: DEMO_IDS.storeXuhui,
        communityId: DEMO_IDS.communityAlpha2,
        businessType: 'WHOLE',
        roomCount: 1,
      },
    );
    const xuhuiDraftA = assertApiSuccess(
      await selfUserA.client.post<{ id: string }>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: xuhuiHousingA.id,
        roomId: xuhuiRoomA.id,
        salesmanMemberId: selfUserA.member.id,
        counterpartyName: `徐汇本人A客-${tag}`,
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(26, 'F', new Date('2026-01-01T00:00:00Z')),
        contractStart: '2026-01-01',
        contractEnd: '2027-12-31',
        rentPrice: '3300.00',
        depositMoney: '3300.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(xuhuiDraftA.id, adminClient);
    const xuhuiSignedA = await signThroughAfterAudit(
      selfUserA.client,
      xuhuiDraftA.id,
      {
        signMode: 'ELECTRONIC_CA',
        paperFileUrls: [],
      },
      adminClient,
    );
    expect(xuhuiSignedA.active.contractStatus).toBe('ACTIVE');

    // 3. Xuhui housing & contract owned by colleague selfUserB
    const { housing: xuhuiHousingB, primaryRoom: xuhuiRoomB } = await createTempHousingAndRoom(
      selfUserB.client,
      tracker,
      {
        storeId: DEMO_IDS.storeXuhui,
        communityId: DEMO_IDS.communityAlpha2,
        businessType: 'WHOLE',
        roomCount: 1,
      },
    );
    const xuhuiDraftB = assertApiSuccess(
      await selfUserB.client.post<{ id: string }>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: xuhuiHousingB.id,
        roomId: xuhuiRoomB.id,
        salesmanMemberId: selfUserB.member.id,
        counterpartyName: `徐汇同事B保密客-${tag}`,
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(30, 'M', new Date('2026-01-01T00:00:00Z')),
        contractStart: '2026-01-01',
        contractEnd: '2027-12-31',
        rentPrice: '3900.00',
        depositMoney: '3900.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(xuhuiDraftB.id, adminClient);
    const xuhuiSignedB = await signThroughAfterAudit(
      selfUserB.client,
      xuhuiDraftB.id,
      {
        signMode: 'ELECTRONIC_CA',
        paperFileUrls: [],
      },
      adminClient,
    );
    expect(xuhuiSignedB.active.contractStatus).toBe('ACTIVE');

    interface OperationAnalyticsResp {
      liability: { byStore: Array<{ storeId: string; storeName: string }> };
      rentSpread: { items: Array<{ housingId: string; houseCode: string; storeName: string }> };
      vacancy: {
        byStore: Array<{ storeId: string; storeName: string }>;
        topVacantRooms: Array<{ roomId: string; storeName: string }>;
      };
      residualValue: { contracts: Array<{ contractId: string; counterpartyName: string }> };
    }

    // Admin (COMPANY) sees Pudong + both Xuhui contracts
    const oaAdmin = assertApiSuccess(
      await adminClient.get<OperationAnalyticsResp>('/api/v1/reports/operation-analytics'),
      200,
    );
    expect(oaAdmin.liability.byStore.some((s) => s.storeId === DEMO_IDS.storePudong)).toBe(true);
    expect(oaAdmin.rentSpread.items.some((h) => h.housingId === pudongHousing.id)).toBe(true);
    expect(oaAdmin.vacancy.byStore.some((s) => s.storeId === DEMO_IDS.storePudong)).toBe(true);
    expect(oaAdmin.residualValue.contracts.some((c) => c.contractId === pudongDraft.id)).toBe(true);
    expect(oaAdmin.residualValue.contracts.some((c) => c.contractId === xuhuiDraftA.id)).toBe(true);
    expect(oaAdmin.residualValue.contracts.some((c) => c.contractId === xuhuiDraftB.id)).toBe(true);

    // managerAlpha (Xuhui STORE) sees zero Pudong store/housing/room/contract records
    const oaMgr = assertApiSuccess(
      await xuhuiMgrClient.get<OperationAnalyticsResp>('/api/v1/reports/operation-analytics'),
      200,
    );
    expect(
      oaMgr.liability.byStore.some(
        (s) => s.storeId === DEMO_IDS.storePudong || s.storeName === '浦东张江示范店',
      ),
    ).toBe(false);
    expect(
      oaMgr.rentSpread.items.some(
        (h) => h.housingId === pudongHousing.id || h.storeName === '浦东张江示范店',
      ),
    ).toBe(false);
    expect(
      oaMgr.vacancy.byStore.some(
        (s) => s.storeId === DEMO_IDS.storePudong || s.storeName === '浦东张江示范店',
      ),
    ).toBe(false);
    expect(
      oaMgr.vacancy.topVacantRooms.some(
        (r) => r.roomId === pudongRooms[1]!.id || r.storeName === '浦东张江示范店',
      ),
    ).toBe(false);
    expect(oaMgr.residualValue.contracts.some((c) => c.contractId === pudongDraft.id)).toBe(false);
    expect(oaMgr.residualValue.contracts.some((c) => c.contractId === xuhuiDraftA.id)).toBe(true);

    // Passing unauthorized storeId filter returns empty data, never cross-store rows
    const oaMgrCrossStoreFilter = assertApiSuccess(
      await xuhuiMgrClient.get<OperationAnalyticsResp>(
        `/api/v1/reports/operation-analytics?storeId=${DEMO_IDS.storePudong}`,
      ),
      200,
    );
    expect(oaMgrCrossStoreFilter.liability.byStore).toHaveLength(0);
    expect(oaMgrCrossStoreFilter.rentSpread.items).toHaveLength(0);
    expect(oaMgrCrossStoreFilter.vacancy.byStore).toHaveLength(0);
    expect(oaMgrCrossStoreFilter.vacancy.topVacantRooms).toHaveLength(0);
    expect(oaMgrCrossStoreFilter.residualValue.contracts).toHaveLength(0);

    const summaryCrossStoreFilter = assertApiSuccess(
      await xuhuiMgrClient.get<{
        operationByStore: unknown[];
        performanceBySalesman: unknown[];
        checkoutStats: { totalCheckouts: number; recentCheckouts: unknown[] };
      }>(`/api/v1/reports/summary?storeId=${DEMO_IDS.storePudong}`),
      200,
    );
    expect(summaryCrossStoreFilter.operationByStore).toHaveLength(0);
    expect(summaryCrossStoreFilter.performanceBySalesman).toHaveLength(0);
    expect(summaryCrossStoreFilter.checkoutStats.recentCheckouts).toHaveLength(0);

    // SELF-scoped user sees only own housing/contract, never same-store colleague B or Pudong
    const oaSelfA = assertApiSuccess(
      await selfUserA.client.get<OperationAnalyticsResp>('/api/v1/reports/operation-analytics'),
      200,
    );
    expect(oaSelfA.liability.byStore.some((s) => s.storeId === DEMO_IDS.storePudong)).toBe(false);
    expect(oaSelfA.vacancy.byStore.some((s) => s.storeId === DEMO_IDS.storePudong)).toBe(false);
    expect(oaSelfA.rentSpread.items.some((h) => h.housingId === xuhuiHousingA.id)).toBe(true);
    expect(oaSelfA.rentSpread.items.some((h) => h.housingId === xuhuiHousingB.id)).toBe(false);
    expect(oaSelfA.rentSpread.items.some((h) => h.housingId === pudongHousing.id)).toBe(false);
    expect(oaSelfA.residualValue.contracts.some((c) => c.contractId === xuhuiDraftA.id)).toBe(true);
    expect(oaSelfA.residualValue.contracts.some((c) => c.contractId === xuhuiDraftB.id)).toBe(false);
    expect(oaSelfA.residualValue.contracts.some((c) => c.contractId === pudongDraft.id)).toBe(false);

    // Workbench overview for managerAlpha also excludes Pudong contract reminders
    const wbMgr = assertApiSuccess(
      await xuhuiMgrClient.get<{
        financeAnalytics: {
          reminderLists: {
            future30dTenant: Array<{ id: string }>;
            expiredTenant: Array<{ id: string }>;
            todayExpireTenant: Array<{ id: string }>;
          };
        };
      }>('/api/v1/workbench/overview?role=boss'),
      200,
    );
    const allReminderIds = [
      ...wbMgr.financeAnalytics.reminderLists.future30dTenant,
      ...wbMgr.financeAnalytics.reminderLists.expiredTenant,
      ...wbMgr.financeAnalytics.reminderLists.todayExpireTenant,
    ].map((c) => c.id);
    expect(allReminderIds).not.toContain(pudongDraft.id);
  });

  it('T5-GAP-19: cross-store read-only room viewing flags (otherStoreNotRented / otherStoreOtherTreatSublease) cannot escalate to cross-store room/housing/staff/contract mutations, and store transfer syncs SmartDevice.storeId', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    assertApiSuccess(await adminClient.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const tag = uniqueTag('t5-gap19');

    const { housing: pudongHousing, primaryRoom: pudongRoom } = await createTempHousingAndRoom(
      adminClient,
      tracker,
      {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        roomCount: 1,
      },
    );

    const { housing: pudongActiveHousing, primaryRoom: pudongActiveRoom } = await createTempHousingAndRoom(
      adminClient,
      tracker,
      {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        roomCount: 1,
      },
    );
    const activeContract = assertApiSuccess(
      await adminClient.post<{ id: string; version: number }>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: pudongActiveHousing.id,
        roomId: pudongActiveRoom.id,
        counterpartyName: `浦东合同防越权-${tag}`,
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(28, 'M', new Date('2026-06-01T00:00:00Z')),
        contractStart: '2026-06-01',
        contractEnd: '2027-05-31',
        rentPrice: '3500.00',
        depositMoney: '3500.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(activeContract.id, adminClient);
    const signedContract = assertApiSuccess(
      await adminClient.post<{ id: string; version: number }>(`/api/v1/contracts/${activeContract.id}/sign`, {
        signMode: 'ELECTRONIC_CA',
        paperFileUrls: [],
      }),
      [200, 201],
    );
    await adminClient.post(`/api/v1/contracts/${activeContract.id}/sublease`, {
      subleaseDate: '2026-07-01',
      markOnly: true,
      version: signedContract.version,
    });

    // Create a Xuhui STORE-scoped role with cross-store READ-ONLY viewing flags enabled
    const xuhuiCrossViewer = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storeXuhui,
      dataRange: 'STORE',
      authCodes: [
        'home_page_manage',
        'lease',
        'lease:housing:view',
        'lease:housing:write',
        'lease:room:state_change',
        'whole_edit_housing_saleman',
        'add_whole_burler',
        'whole_tenant_update',
        'whole_look__housing_info',
        'whole_look_tenant_info',
        'contract:treaty:view',
        'contract:treaty:create',
        'contract:treaty:checkout',
      ],
      visibleRangePolicy: {
        otherStoreNotRented: true,
        otherStoreOtherTreatSublease: true,
      },
    });

    // 房态只读配置不授权查看工作范围外的房间详情。
    const readDetailRes = await xuhuiCrossViewer.client.get(`/api/v1/rooms/${pudongRoom.id}`);
    expect(readDetailRes.status).toBe(404);

    // 1. Cross-store batch pricing, freeze, landlord edit, staff steal, and soft-delete must be rejected
    const priceRes = await xuhuiCrossViewer.client.post('/api/v1/rooms/batch-pricing', {
      roomIds: [pudongRoom.id],
      mode: 'FIXED',
      value: '1111.00',
    });
    expect([403, 404]).toContain(priceRes.status);

    const freezeRoomRes = await xuhuiCrossViewer.client.post(`/api/v1/rooms/${pudongRoom.id}/operational-flags`, {
      isFrozen: true,
      version: pudongRoom.version,
    });
    expect([403, 404]).toContain(freezeRoomRes.status);

    const llDetail = assertApiSuccess(
      await adminClient.get<{ version: number }>(`/api/v1/housings/${pudongHousing.id}/landlord-detail`),
      200,
    );
    const editLandlordRes = await xuhuiCrossViewer.client.put(`/api/v1/housings/${pudongHousing.id}/landlord`, {
      mode: 'UPDATE',
      version: llDetail.version,
      remark: 'cross-store tamper',
    });
    expect([403, 404]).toContain(editLandlordRes.status);

    const batchSalesRes = await xuhuiCrossViewer.client.post('/api/v1/housings/batch-salesman', {
      businessType: 'WHOLE',
      transferSide: 'ROOM',
      oldSalesmanMemberId: pudongRoom.salesmanMemberId,
      newSalesmanMemberId: xuhuiCrossViewer.member.id,
      roomIds: [pudongRoom.id],
    });
    expect(
      batchSalesRes.status === 403 ||
        batchSalesRes.status === 404 ||
        (batchSalesRes.ok && (batchSalesRes.data as { updatedCount?: number }).updatedCount === 0),
    ).toBe(true);

    const assignButlerRes = await xuhuiCrossViewer.client.post('/api/v1/butlers', {
      targetScope: 'HOUSING',
      businessType: 'WHOLE',
      housingId: pudongHousing.id,
      butlerMemberId: xuhuiCrossViewer.member.id,
      insertType: 1,
    });
    expect([403, 404]).toContain(assignButlerRes.status);

    const softDelRes = await xuhuiCrossViewer.client.post(`/api/v1/housings/${pudongHousing.id}/soft-delete`, {});
    expect([403, 404]).toContain(softDelRes.status);

    // 2. Cross-store contract mutation / freeze must be rejected even with otherStoreOtherTreatSublease=true
    const curContract = assertApiSuccess(
      await adminClient.get<{ version: number }>(`/api/v1/contracts/${activeContract.id}`),
      200,
    );
    const editContractRes = await xuhuiCrossViewer.client.patch(`/api/v1/contracts/${activeContract.id}`, {
      mode: 'EDIT',
      version: curContract.version,
      name: '跨店篡改租客',
    });
    expect([403, 404]).toContain(editContractRes.status);

    const freezeContractRes = await xuhuiCrossViewer.client.post(
      `/api/v1/contracts/${activeContract.id}/toggle-freeze`,
      {},
    );
    expect([403, 404]).toContain(freezeContractRes.status);

    // 3. executeStoreTransfer syncs SmartDevice.storeId to afterStoreId
    await configureStoreHouseCodePrefix(adminClient, tracker, DEMO_IDS.storeXuhui, ['WHOLE'], 'XH-');
    const iotDev = assertApiSuccess(
      await adminClient.post<{ id: string; storeId: string | null }>('/api/v1/iot/devices', {
        vendorAccountId: EXT_IDS.vendorScienerAlpha,
        storeId: DEMO_IDS.storePudong,
        housingId: pudongHousing.id,
        roomId: pudongRoom.id,
        deviceType: 'SMART_LOCK',
        deviceSerialNo: uniqueTag('LOCK-TR').slice(0, 32),
        deviceName: '门店转移门锁同步测试',
      }),
      [200, 201],
    );
    tracker.trackIotDevice(iotDev.id, adminClient);

    assertApiSuccess(
      await adminClient.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: DEMO_IDS.storePudong,
        afterStoreId: DEMO_IDS.storeXuhui,
        housingIds: [pudongHousing.id],
      }),
      [200, 201],
    );
    const [xuhuiDevices, pudongDevices] = await Promise.all([
      adminClient
        .get<Array<{ id: string; storeName: string | null }>>(
          `/api/v1/iot/devices?storeId=${DEMO_IDS.storeXuhui}&pageSize=100`,
        )
        .then((r) => assertApiSuccess(r, 200)),
      adminClient
        .get<Array<{ id: string; storeName: string | null }>>(
          `/api/v1/iot/devices?storeId=${DEMO_IDS.storePudong}&pageSize=100`,
        )
        .then((r) => assertApiSuccess(r, 200)),
    ]);
    expect(xuhuiDevices.some((d) => d.id === iotDev.id)).toBe(true);
    expect(pudongDevices.some((d) => d.id === iotDev.id)).toBe(false);
  });

  it('T5-GAP-20: STORE-scoped user cannot update, reorder, or delete cross-store room media assets', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { client: xuhuiMgrClient } = await clientFor('managerAlpha');
    const { primaryRoom: pudongRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      roomCount: 1,
    });

    const tinyPng =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const media = assertApiSuccess(
      await adminClient.post<{ id: string }>(`/api/v1/rooms/${pudongRoom.id}/media`, {
        mediaCategory: 'PHOTO',
        spaceTag: '卧室',
        fileName: `${uniqueTag('t5-gap20')}.png`,
        mimeType: 'image/png',
        dataBase64: tinyPng,
      }),
      [200, 201],
    );

    try {
      const patchRes = await xuhuiMgrClient.patch(`/api/v1/rooms/${pudongRoom.id}/media/${media.id}`, {
        spaceTag: '跨店篡改标签',
      });
      expect([403, 404]).toContain(patchRes.status);

      const reorderRes = await xuhuiMgrClient.patch(`/api/v1/rooms/${pudongRoom.id}/media/reorder`, {
        mediaCategory: 'PHOTO',
        orderedIds: [media.id],
      });
      expect([403, 404]).toContain(reorderRes.status);

      const delRes = await xuhuiMgrClient.delete(`/api/v1/rooms/${pudongRoom.id}/media/${media.id}`);
      expect([403, 404]).toContain(delRes.status);
    } finally {
      await adminClient.delete(`/api/v1/rooms/${pudongRoom.id}/media/${media.id}`).catch(() => {});
    }
  });

  it('T5-GAP-21: STORE-scoped user cannot read or mutate cross-store marketing orders/supervisions/campaigns/channels or wechat landlord-joins/reviews', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { client: xuhuiMgrClient } = await clientFor('managerAlpha');
    const tag = uniqueTag('t5-gap21');

    const { primaryRoom: pudongRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      roomCount: 1,
    });

    const ord58 = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/marketing/tenant58/orders', {
        roomId: pudongRoom.id,
        roomAddress: `浦东58保密-${tag}`,
        tenantName: `浦东租客-${tag}`,
        tenantPhone: randomMobile(),
        monthlyRent: '3200.00',
        leaseMonths: 12,
      }),
      [200, 201],
    );
    const sup = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/marketing/supervisions', {
        cityName: '上海',
        regulatorName: '浦东住建专户',
        bankName: '建行浦东支行',
        escrowAccountMasked: '6217****8888',
        roomAddress: `浦东监管-${tag}`,
        tenantName: `浦东租客-${tag}`,
        supervisedAmount: '6400.00',
      }),
      [200, 201],
    );
    const join = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/wechat/landlord-joins', {
        landlordName: `浦东房东-${tag}`,
        phone: randomMobile(),
        communityName: `浦东小区-${tag}`,
        joinMethod: '整租托管',
        storeId: DEMO_IDS.storePudong,
      }),
      [200, 201],
    );
    const rev = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/wechat/reviews', {
        roomId: pudongRoom.id,
        roomAddress: `浦东评价-${tag}`,
        storeId: DEMO_IDS.storePudong,
        tenantName: `浦东租客-${tag}`,
        tenantPhoneMasked: '138****0000',
        sceneType: 'SIGN',
        overallScore: 1,
        responseScore: 1,
        attitudeScore: 1,
        professionalScore: 1,
        tags: ['保洁'],
        comment: `浦东差评-${tag}`,
      }),
      [200, 201],
    );

    try {
      const list58 = assertApiSuccess(
        await xuhuiMgrClient.get<{ items: Array<{ id: string }> }>(`/api/v1/marketing/tenant58/orders?keyword=${tag}`),
        200,
      );
      expect(list58.items.some((i) => i.id === ord58.id)).toBe(false);
      expect([403, 404]).toContain((await xuhuiMgrClient.delete(`/api/v1/marketing/tenant58/orders/${ord58.id}`)).status);

      const listSup = assertApiSuccess(
        await xuhuiMgrClient.get<{ items: Array<{ id: string }> }>(`/api/v1/marketing/supervisions?keyword=${tag}`),
        200,
      );
      expect(listSup.items.some((i) => i.id === sup.id)).toBe(false);
      expect([403, 404]).toContain((await xuhuiMgrClient.delete(`/api/v1/marketing/supervisions/${sup.id}`)).status);

      const listJoins = assertApiSuccess(
        await xuhuiMgrClient.get<{ items: Array<{ id: string }> }>(`/api/v1/wechat/landlord-joins?keyword=${tag}`),
        200,
      );
      expect(listJoins.items.some((i) => i.id === join.id)).toBe(false);
      expect([403, 404]).toContain((await xuhuiMgrClient.delete(`/api/v1/wechat/landlord-joins/${join.id}`)).status);

      const listRevs = assertApiSuccess(
        await xuhuiMgrClient.get<{ items: Array<{ id: string }> }>(`/api/v1/wechat/reviews?keyword=${tag}`),
        200,
      );
      expect(listRevs.items.some((i) => i.id === rev.id)).toBe(false);
      expect([403, 404]).toContain((await xuhuiMgrClient.delete(`/api/v1/wechat/reviews/${rev.id}`)).status);

      // Company-wide marketing channel / coupon campaign templates must reject STORE-scoped mutations (403)
      const chMut = await xuhuiMgrClient.put('/api/v1/marketing/promotion/channels/XIANYU', {
        accountName: `越权修改渠道-${tag}`,
        authStatus: 'SANDBOX',
        autoSyncPrice: true,
        autoOffShelfWhenRented: true,
      });
      expect(chMut.status).toBe(403);

      const campMut = await xuhuiMgrClient.post('/api/v1/marketing/coupons/campaigns', {
        campaignName: `越权代金券模板-${tag}`,
        couponType: 'CASH',
        faceValue: '100.00',
        minSpendAmount: '1000.00',
        totalQuota: 10,
        applicableScope: 'ALL',
        validFrom: '2026-11-01',
        validTo: '2027-06-30',
        status: 'ACTIVE',
      });
      expect(campMut.status).toBe(403);
    } finally {
      await adminClient.delete(`/api/v1/marketing/tenant58/orders/${ord58.id}`).catch(() => {});
      await adminClient.delete(`/api/v1/marketing/supervisions/${sup.id}`).catch(() => {});
      await adminClient.delete(`/api/v1/wechat/landlord-joins/${join.id}`).catch(() => {});
      await adminClient.delete(`/api/v1/wechat/reviews/${rev.id}`).catch(() => {});
    }
  });

  it('T5-GAP-22: STORE-scoped user cannot overwrite company-wide CRM protect-rules', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { client: xuhuiMgrClient } = await clientFor('managerAlpha');

    const orig = assertApiSuccess(
      await adminClient.get<Record<string, unknown>>('/api/v1/crm/protect-rules'),
      200,
    );

    try {
      const putRes = await xuhuiMgrClient.put('/api/v1/crm/protect-rules', {
        ...orig,
        preventDuplicatePhone: false,
      });
      expect([403, 404]).toContain(putRes.status);
    } finally {
      await adminClient.put('/api/v1/crm/protect-rules', orig).catch(() => {});
    }
  });

  it('T5-GAP-23: STORE-scoped manager cannot bypass GAP-R4-04 or alter company/cross-store rules, settings, or business orders/apps', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { client: xuhuiMgrClient } = await clientFor('managerAlpha');
    const tag = uniqueTag('t5-gap23');

    const { primaryRoom: pudongRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      roomCount: 1,
    });

    const origProtect = assertApiSuccess(
      await adminClient.get<Record<string, unknown>>('/api/v1/crm/protect-rules'),
      200,
    );
    const origWechatCfg = assertApiSuccess(
      await adminClient.get<Record<string, unknown>>('/api/v1/settings/wechat-config'),
      200,
    );
    const bizOrder = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/business/orders', {
        orderCategory: 'RECHARGE',
        skuCode: 'SMS_PACK_1000',
        quantity: 1,
        payChannel: 'ALIPAY',
        payImmediately: false,
        remark: `T5-GAP-23订单-${tag}`,
      }),
      [200, 201],
    );

    try {
      // 1. Cannot bypass PUT /crm/protect-rules via PUT /rules/COMPANY/:companyId
      const bypassCrmRes = await xuhuiMgrClient.put(`/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
        ruleDomain: 'CRM_PROTECT',
        ruleKey: 'reserve_protect_policy',
        rulePayload: { ...origProtect, preventDuplicatePhone: false },
      });
      expect(bypassCrmRes.status).toBe(403);

      // 2. Cannot overwrite company-wide AUDIT_GATE or COMMUNITY rules
      const bypassAuditRes = await xuhuiMgrClient.put(`/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
        ruleDomain: 'AUDIT_GATE',
        ruleKey: 'contract_gates',
        rulePayload: { tenantsBefore: false, housingBefore: false, requirePropertyVerifyBeforeSign: false },
      });
      expect(bypassAuditRes.status).toBe(403);

      const communityRuleRes = await xuhuiMgrClient.put(`/api/v1/rules/COMMUNITY/${DEMO_IDS.communityAlpha1}`, {
        ruleDomain: 'RENTAL_DEFAULT',
        ruleKey: 't5_gap23_community_probe',
        rulePayload: { tampered: true },
      });
      expect(communityRuleRes.status).toBe(403);

      // 3. Cannot overwrite or read Pudong store or Pudong room rules
      const crossStoreRuleRes = await xuhuiMgrClient.put(`/api/v1/rules/STORE/${DEMO_IDS.storePudong}`, {
        ruleDomain: 'RENTAL_DEFAULT',
        ruleKey: 't5_gap23_probe',
        rulePayload: { tampered: true },
      });
      expect([403, 404]).toContain(crossStoreRuleRes.status);

      const crossRoomRuleRes = await xuhuiMgrClient.put(`/api/v1/rules/ROOM/${pudongRoom.id}`, {
        ruleDomain: 'RENTAL_DEFAULT',
        ruleKey: 't5_gap23_room_probe',
        rulePayload: { tampered: true },
      });
      expect([403, 404]).toContain(crossRoomRuleRes.status);

      const crossStoreReadRes = await xuhuiMgrClient.get(
        `/api/v1/rules/effective?ruleDomain=RENTAL_DEFAULT&storeId=${DEMO_IDS.storePudong}`,
      );
      expect([403, 404]).toContain(crossStoreReadRes.status);

      const crossRoomReadRes = await xuhuiMgrClient.get(
        `/api/v1/rules/effective?ruleDomain=RENTAL_DEFAULT&roomId=${pudongRoom.id}`,
      );
      expect([403, 404]).toContain(crossRoomReadRes.status);

      // 4. Cannot overwrite company-wide wechat-config or sms-templates
      const wechatRes = await xuhuiMgrClient.put('/api/v1/settings/wechat-config', {
        ...origWechatCfg,
        paymentBannerNotice: 't5-gap23-tamper',
      });
      expect(wechatRes.status).toBe(403);

      const smsRes = await xuhuiMgrClient.put('/api/v1/settings/sms-templates/SMS_SIGN_INVITE', {
        modelName: '越权篡改模板',
        moduleName: '在线签约',
        triggerMode: 'AUTO_EVENT',
        content: '越权修改短信模板内容',
        isEnabled: false,
      });
      expect(smsRes.status).toBe(403);

      // 5. Cannot mutate company-wide business orders or SaaS apps
      const createOrderRes = await xuhuiMgrClient.post('/api/v1/business/orders', {
        orderCategory: 'RECHARGE',
        skuCode: 'SMS_PACK_1000',
        quantity: 1,
        payChannel: 'ALIPAY',
        payImmediately: false,
      });
      expect(createOrderRes.status).toBe(403);

      const payOrderRes = await xuhuiMgrClient.post(`/api/v1/business/orders/${bizOrder.id}/pay`, {
        payChannel: 'ALIPAY',
      });
      expect(payOrderRes.status).toBe(403);

      const delOrderRes = await xuhuiMgrClient.delete(`/api/v1/business/orders/${bizOrder.id}`);
      expect(delOrderRes.status).toBe(403);

      const toggleAppRes = await xuhuiMgrClient.post('/api/v1/business/apps/APP_TAX_E_INVOICE/toggle', {
        subStatus: 'DISABLED',
      });
      expect(toggleAppRes.status).toBe(403);

      const afterProtect = assertApiSuccess(
        await adminClient.get<Record<string, unknown>>('/api/v1/crm/protect-rules'),
        200,
      );
      expect(afterProtect.preventDuplicatePhone).toBe(origProtect.preventDuplicatePhone);
    } finally {
      await adminClient.delete(`/api/v1/business/orders/${bizOrder.id}`).catch(() => {});
      await adminClient.put('/api/v1/crm/protect-rules', origProtect).catch(() => {});
      await adminClient.put('/api/v1/settings/wechat-config', origWechatCfg).catch(() => {});
    }
  });

  it('T5-GAP-24: non-owner / SELF user cannot overwrite or delete another user views, company-wide workbench settings/announcements, or cross-scope todos', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const { client: agentClient } = await clientFor('agentAlpha');
    const { client: xuhuiMgrClient } = await clientFor('managerAlpha');
    const tag = uniqueTag('t5-gap24');

    const selfClientInfo = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      dataRange: 'SELF',
      authCodes: [AUTH_CODES.MODULE_HOME, AUTH_CODES.LEASE_HOUSING_VIEW],
    });
    const selfClient = selfClientInfo.client;

    const { primaryRoom: pudongRoom } = await createTempHousingAndRoom(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      roomCount: 1,
    });

    const adminView = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/views/PROPERTY_BOARD', {
        scope: 'PERSONAL',
        viewName: `管理员个人视图-${tag}`,
        isDefault: false,
        rowHeight: 'COMPACT',
        filterConfig: {},
        columnConfig: [],
      }),
      [200, 201],
    );
    const adminCompanyView = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/views/PROPERTY_BOARD', {
        scope: 'COMPANY',
        viewName: `企业共享视图-${tag}`,
        isDefault: false,
        rowHeight: 'DEFAULT',
        filterConfig: {},
        columnConfig: [],
      }),
      [200, 201],
    );
    const adminWbView = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/workbench/views', {
        scope: 'PERSONAL',
        viewName: `管理员工作台视图-${tag}`,
        roleType: 'boss',
        selectedCardIds: ['housing_overview'],
      }),
      [200, 201],
    );
    const adminWbCompanyView = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/workbench/views', {
        scope: 'COMPANY',
        viewName: `企业工作台视图-${tag}`,
        roleType: 'boss',
        selectedCardIds: ['housing_overview'],
      }),
      [200, 201],
    );
    const ann = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/workbench/announcements', {
        title: `系统公告-${tag}`,
        content: '权限隔离测试公告',
        isPinned: false,
      }),
      [200, 201],
    );
    const pudongMemo = assertApiSuccess(
      await adminClient.post<{ id: string }>(`/api/v1/rooms/${pudongRoom.id}/memos`, {
        title: `浦东房间待办-${tag}`,
        content: '跨店待办隔离测试',
        remindAt: '2026-12-31T10:00:00.000Z',
        priority: 'NORMAL',
      }),
      [200, 201],
    );
    const origWbSettings = assertApiSuccess(
      await adminClient.get<{ settings: Record<string, unknown> }>('/api/v1/workbench/home-settings'),
      200,
    ).settings;

    try {
      // 1. Property views isolation
      const createCoViewRes = await agentClient.post('/api/v1/views/PROPERTY_BOARD', {
        scope: 'COMPANY',
        viewName: `越权全公司视图-${tag}`,
        isDefault: false,
        rowHeight: 'DEFAULT',
        filterConfig: {},
        columnConfig: [],
      });
      expect(createCoViewRes.status).toBe(403);

      const putViewRes = await agentClient.put(`/api/v1/views/PROPERTY_BOARD/${adminView.id}`, {
        scope: 'PERSONAL',
        viewName: '越权篡改视图',
        isDefault: false,
        rowHeight: 'DEFAULT',
        filterConfig: {},
        columnConfig: [],
      });
      expect([403, 404]).toContain(putViewRes.status);

      const delViewRes = await agentClient.delete(`/api/v1/views/PROPERTY_BOARD/${adminView.id}`);
      expect([403, 404]).toContain(delViewRes.status);

      const putCoViewRes = await agentClient.put(`/api/v1/views/PROPERTY_BOARD/${adminCompanyView.id}`, {
        scope: 'COMPANY',
        viewName: '越权篡改全公司视图',
        isDefault: false,
        rowHeight: 'DEFAULT',
        filterConfig: {},
        columnConfig: [],
      });
      expect(putCoViewRes.status).toBe(403);

      const delCoViewRes = await agentClient.delete(`/api/v1/views/PROPERTY_BOARD/${adminCompanyView.id}`);
      expect(delCoViewRes.status).toBe(403);

      // 2. Workbench views isolation
      const createCoWbViewRes = await agentClient.post('/api/v1/workbench/views', {
        scope: 'COMPANY',
        viewName: `越权工作台公司视图-${tag}`,
        roleType: 'boss',
        selectedCardIds: ['housing_overview'],
      });
      expect(createCoWbViewRes.status).toBe(403);

      const putWbViewRes = await agentClient.put(`/api/v1/workbench/views/${adminWbView.id}`, {
        scope: 'PERSONAL',
        viewName: '越权篡改工作台视图',
        roleType: 'boss',
        selectedCardIds: ['housing_overview'],
      });
      expect([403, 404]).toContain(putWbViewRes.status);

      const delWbViewRes = await agentClient.delete(`/api/v1/workbench/views/${adminWbView.id}`);
      expect([403, 404]).toContain(delWbViewRes.status);

      const putCoWbViewRes = await agentClient.put(`/api/v1/workbench/views/${adminWbCompanyView.id}`, {
        scope: 'COMPANY',
        viewName: '越权篡改公司工作台视图',
        roleType: 'boss',
        selectedCardIds: ['housing_overview'],
      });
      expect(putCoWbViewRes.status).toBe(403);

      const delCoWbViewRes = await agentClient.delete(`/api/v1/workbench/views/${adminWbCompanyView.id}`);
      expect(delCoWbViewRes.status).toBe(403);

      // 3. Home settings & announcements isolation
      const putWbSettingsRes = await agentClient.put('/api/v1/workbench/home-settings', {
        ...origWbSettings,
        bossDataScope: 'SELF_ONLY',
      });
      expect(putWbSettingsRes.status).toBe(403);

      const postAnnRes = await agentClient.post('/api/v1/workbench/announcements', {
        title: `越权公告-${tag}`,
        content: '不应允许普通员工发布',
        isPinned: false,
      });
      expect(postAnnRes.status).toBe(403);

      const delAnnRes = await agentClient.delete(`/api/v1/workbench/announcements/${ann.id}`);
      expect(delAnnRes.status).toBe(403);

      // 4. Workbench todos (RoomMemoReminder & AuditTodoAlert) cross-store / SELF isolation
      const readMemoSelfRes = await selfClient.post(`/api/v1/workbench/todos/${pudongMemo.id}/read?source=MEMO`, {});
      expect([403, 404]).toContain(readMemoSelfRes.status);

      const delMemoSelfRes = await selfClient.delete(`/api/v1/workbench/todos/${pudongMemo.id}?source=MEMO`);
      expect([403, 404]).toContain(delMemoSelfRes.status);

      const readMemoMgrRes = await xuhuiMgrClient.post(`/api/v1/workbench/todos/${pudongMemo.id}/read?source=MEMO`, {});
      expect([403, 404]).toContain(readMemoMgrRes.status);

      const delMemoMgrRes = await xuhuiMgrClient.delete(`/api/v1/workbench/todos/${pudongMemo.id}?source=MEMO`);
      expect([403, 404]).toContain(delMemoMgrRes.status);

      const readAlertAgentRes = await agentClient.post(`/api/v1/workbench/todos/${DEMO_IDS.alertAlpha1}/read?source=ALERT`, {});
      expect([403, 404]).toContain(readAlertAgentRes.status);

      const delAlertMgrRes = await xuhuiMgrClient.delete(`/api/v1/workbench/todos/${DEMO_IDS.alertAlpha1}?source=ALERT`);
      expect([403, 404]).toContain(delAlertMgrRes.status);
    } finally {
      await adminClient.delete(`/api/v1/views/PROPERTY_BOARD/${adminView.id}`).catch(() => {});
      await adminClient.delete(`/api/v1/views/PROPERTY_BOARD/${adminCompanyView.id}`).catch(() => {});
      await adminClient.delete(`/api/v1/workbench/views/${adminWbView.id}`).catch(() => {});
      await adminClient.delete(`/api/v1/workbench/views/${adminWbCompanyView.id}`).catch(() => {});
      await adminClient.delete(`/api/v1/workbench/announcements/${ann.id}`).catch(() => {});
      await adminClient.delete(`/api/v1/workbench/todos/${pudongMemo.id}?source=MEMO`).catch(() => {});
      await adminClient.put('/api/v1/workbench/home-settings', origWbSettings).catch(() => {});
    }
  });

  it('T5-GAP-25: STORE-scoped user cannot issue coupons from another store exclusive coupon campaign', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    assertApiSuccess(await adminClient.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const { client: xuhuiMgrClient } = await clientFor('managerAlpha');
    const tag = uniqueTag('t5-gap25');

    const camp = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/marketing/coupons/campaigns', {
        storeId: DEMO_IDS.storePudong,
        campaignName: `浦东专属券-${tag}`,
        couponType: 'CASH',
        faceValue: '50.00',
        minSpendAmount: '500.00',
        totalQuota: 1,
        applicableScope: 'ALL',
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
        status: 'ACTIVE',
        approvalRequired: false,
      }),
      [200, 201],
    );

    try {
      const issueRes = await xuhuiMgrClient.post('/api/v1/marketing/coupons/issues', {
        campaignId: camp.id,
        recipientName: `徐汇越权领券-${tag}`,
        recipientPhone: randomMobile(),
        storeId: DEMO_IDS.storeXuhui,
        roomAddress: '徐汇门店测试房',
      });
      expect([403, 404]).toContain(issueRes.status);

      const overview = assertApiSuccess(
        await adminClient.get<{ campaigns: Array<{ id: string; issuedCount: number; remainingQuota: number }> }>(
          `/api/v1/marketing/coupons?keyword=${tag}`,
        ),
        200,
      );
      const targetCamp = overview.campaigns.find((c) => c.id === camp.id);
      expect(targetCamp?.issuedCount).toBe(0);
      expect(targetCamp?.remainingQuota).toBe(1);
    } finally {
      await adminClient.delete(`/api/v1/marketing/coupons/campaigns/${camp.id}`).catch(() => {});
    }
  });

  it('T5-GAP-26: STORE-scoped manager or SELF user cannot read, forge, update, or delete cross-store or company-wide work-order shift plans', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    assertApiSuccess(await adminClient.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const { client: xuhuiMgrClient } = await clientFor('managerAlpha');
    const tag = uniqueTag('t5-gap26');

    const selfClientInfo = await createScopedRoleClient(adminClient, tracker, {
      storeId: DEMO_IDS.storePudong,
      dataRange: 'SELF',
      authCodes: [AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    const selfClient = selfClientInfo.client;

    const pudongPlan = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/work-orders/shift-plans', {
        staffName: `浦东专班-${tag}`,
        storeId: DEMO_IDS.storePudong,
        shiftType: 'MORNING',
        startTime: '08:00',
        endTime: '17:00',
        maxOrders: 5,
        workOrderKinds: ['REPAIR'],
        isActive: true,
        remark: `T5-GAP-26-${tag}`,
      }),
      [200, 201],
    );

    const companyPlan = assertApiSuccess(
      await adminClient.post<{ id: string }>('/api/v1/work-orders/shift-plans', {
        staffName: `全公司通用班-${tag}`,
        storeId: null,
        shiftType: 'FULL_DAY',
        startTime: '09:00',
        endTime: '18:00',
        maxOrders: 8,
        workOrderKinds: ['REPAIR', 'CLEANING'],
        isActive: true,
        remark: `T5-GAP-26-co-${tag}`,
      }),
      [200, 201],
    );

    let forgedPlanId: string | null = null;
    let xuhuiPlanId: string | null = null;
    let selfForgedId: string | null = null;
    try {
      // 1. Xuhui STORE-scoped manager must NOT see Pudong exclusive shift plan (but can read company-wide plan)
      const mgrList = assertApiSuccess(
        await xuhuiMgrClient.get<{ items: Array<{ id: string }> }>('/api/v1/work-orders/shift-plans'),
        200,
      );
      expect(mgrList.items.some((p) => p.id === pudongPlan.id)).toBe(false);
      expect(mgrList.items.some((p) => p.id === companyPlan.id)).toBe(true);

      // 2. Xuhui STORE-scoped manager cannot create a shift plan for Pudong or company-wide
      const forgePudongRes = await xuhuiMgrClient.post('/api/v1/work-orders/shift-plans', {
        staffName: `越权浦东排班-${tag}`,
        storeId: DEMO_IDS.storePudong,
        shiftType: 'NIGHT',
        startTime: '18:00',
        endTime: '23:00',
        maxOrders: 3,
        workOrderKinds: ['CLEANING'],
        isActive: true,
      });
      if (forgePudongRes.status < 300) {
        forgedPlanId = (forgePudongRes.data as { id?: string })?.id ?? null;
      }
      expect([403, 404]).toContain(forgePudongRes.status);

      const forgeCoRes = await xuhuiMgrClient.post('/api/v1/work-orders/shift-plans', {
        staffName: `越权全公司排班-${tag}`,
        storeId: null,
        shiftType: 'MORNING',
        startTime: '08:00',
        endTime: '12:00',
        maxOrders: 3,
        workOrderKinds: ['REPAIR'],
        isActive: true,
      });
      if (forgeCoRes.status < 300) {
        forgedPlanId = (forgeCoRes.data as { id?: string })?.id ?? forgedPlanId;
      }
      expect(forgeCoRes.status).toBe(403);

      // 3. Xuhui STORE-scoped manager CAN create/update in own Xuhui store (with default storeId),
      //    but CANNOT re-scope it to company-wide (403) or Pudong (404)
      const xuhuiCreated = assertApiSuccess(
        await xuhuiMgrClient.post<{ id: string; storeId: string | null }>('/api/v1/work-orders/shift-plans', {
          staffName: `徐汇本班-${tag}`,
          shiftType: 'MORNING',
          startTime: '08:30',
          endTime: '17:30',
          maxOrders: 6,
          workOrderKinds: ['REPAIR'],
          isActive: true,
        }),
        [200, 201],
      );
      xuhuiPlanId = xuhuiCreated.id;
      expect(xuhuiCreated.storeId).toBe(DEMO_IDS.storeXuhui);

      const escalateToCoRes = await xuhuiMgrClient.put(`/api/v1/work-orders/shift-plans/${xuhuiPlanId}`, {
        storeId: null,
      });
      expect(escalateToCoRes.status).toBe(403);

      const moveToPudongRes = await xuhuiMgrClient.put(`/api/v1/work-orders/shift-plans/${xuhuiPlanId}`, {
        storeId: DEMO_IDS.storePudong,
      });
      expect(moveToPudongRes.status).toBe(404);

      // 4. Xuhui STORE-scoped manager cannot update or delete Pudong or company-wide shift plans
      const putPudongRes = await xuhuiMgrClient.put(`/api/v1/work-orders/shift-plans/${pudongPlan.id}`, {
        staffName: `越权篡改-${tag}`,
        maxOrders: 99,
      });
      expect([403, 404]).toContain(putPudongRes.status);

      const delPudongRes = await xuhuiMgrClient.delete(`/api/v1/work-orders/shift-plans/${pudongPlan.id}`);
      expect([403, 404]).toContain(delPudongRes.status);

      const putCoRes = await xuhuiMgrClient.put(`/api/v1/work-orders/shift-plans/${companyPlan.id}`, {
        staffName: `越权篡改全公司-${tag}`,
      });
      expect(putCoRes.status).toBe(403);

      const delCoRes = await xuhuiMgrClient.delete(`/api/v1/work-orders/shift-plans/${companyPlan.id}`);
      expect(delCoRes.status).toBe(403);

      // 5. SELF-scoped user can read own-store & company-wide plans (not Xuhui), and all write ops return 403
      const selfList = assertApiSuccess(
        await selfClient.get<{ items: Array<{ id: string }> }>('/api/v1/work-orders/shift-plans'),
        200,
      );
      expect(selfList.items.some((p) => p.id === pudongPlan.id)).toBe(true);
      expect(selfList.items.some((p) => p.id === companyPlan.id)).toBe(true);
      expect(selfList.items.some((p) => p.id === xuhuiPlanId)).toBe(false);

      const selfCreateOwnRes = await selfClient.post('/api/v1/work-orders/shift-plans', {
        staffName: `个人越权建班-${tag}`,
        storeId: DEMO_IDS.storePudong,
        shiftType: 'MORNING',
        startTime: '08:00',
        endTime: '17:00',
        maxOrders: 4,
        workOrderKinds: ['REPAIR'],
        isActive: true,
      });
      if (selfCreateOwnRes.status < 300) {
        selfForgedId = (selfCreateOwnRes.data as { id?: string })?.id ?? null;
      }
      expect(selfCreateOwnRes.status).toBe(403);

      const selfCreateCoRes = await selfClient.post('/api/v1/work-orders/shift-plans', {
        staffName: `个人越权建全公司-${tag}`,
        storeId: null,
        shiftType: 'MORNING',
        startTime: '08:00',
        endTime: '17:00',
        maxOrders: 4,
        workOrderKinds: ['REPAIR'],
        isActive: true,
      });
      expect(selfCreateCoRes.status).toBe(403);

      const selfPutPudongRes = await selfClient.put(`/api/v1/work-orders/shift-plans/${pudongPlan.id}`, {
        maxOrders: 88,
      });
      expect(selfPutPudongRes.status).toBe(403);

      const selfDelPudongRes = await selfClient.delete(`/api/v1/work-orders/shift-plans/${pudongPlan.id}`);
      expect(selfDelPudongRes.status).toBe(403);

      const selfPutCoRes = await selfClient.put(`/api/v1/work-orders/shift-plans/${companyPlan.id}`, {
        maxOrders: 88,
      });
      expect(selfPutCoRes.status).toBe(403);

      const selfDelCoRes = await selfClient.delete(`/api/v1/work-orders/shift-plans/${companyPlan.id}`);
      expect(selfDelCoRes.status).toBe(403);

      // 6. Verify Admin still sees intact Pudong & company plans
      const afterList = assertApiSuccess(
        await adminClient.get<{ items: Array<{ id: string; staffName: string; maxOrders: number }> }>(
          '/api/v1/work-orders/shift-plans',
        ),
        200,
      );
      const intactPudong = afterList.items.find((p) => p.id === pudongPlan.id);
      expect(intactPudong?.staffName).toBe(`浦东专班-${tag}`);
      expect(intactPudong?.maxOrders).toBe(5);
      expect(afterList.items.some((p) => p.id === companyPlan.id)).toBe(true);
    } finally {
      if (forgedPlanId) {
        await adminClient.delete(`/api/v1/work-orders/shift-plans/${forgedPlanId}`).catch(() => {});
      }
      if (xuhuiPlanId) {
        await adminClient.delete(`/api/v1/work-orders/shift-plans/${xuhuiPlanId}`).catch(() => {});
      }
      if (selfForgedId) {
        await adminClient.delete(`/api/v1/work-orders/shift-plans/${selfForgedId}`).catch(() => {});
      }
      await adminClient.delete(`/api/v1/work-orders/shift-plans/${pudongPlan.id}`).catch(() => {});
      await adminClient.delete(`/api/v1/work-orders/shift-plans/${companyPlan.id}`).catch(() => {});
    }
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient, assertApiError, assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS } from '../lib/env.js';
import {
  ResourceTracker,
  configureStoreHouseCodePrefix,
  createRestrictedHelperMaskedMember,
  generateChineseIdCard,
  uniqueTag,
} from '../lib/fixtures.js';

function uniquePhone(): string {
  const digits = String(Math.floor(10000000 + Math.random() * 89999999));
  return `139${digits}`;
}

async function createTempStoreAndGroup(
  client: ApiClient,
  tracker: ResourceTracker,
  prefix = 'e2e-store',
): Promise<{ storeId: string; storeName: string; groupId: string; groupName: string }> {
  const tag = uniqueTag(prefix);
  const storeRes = await client.post<Record<string, any>>('/api/v1/org/stores', {
    cityId: DEMO_IDS.cityShanghai,
    storeCode: tag.slice(0, 32).toUpperCase(),
    storeName: `测试店面-${tag}`,
    isHeadquarters: false,
  });
  const store = assertApiSuccess(storeRes, [200, 201]);
  tracker.trackStore(store.id, client);

  const groupRes = await client.post<Record<string, any>>('/api/v1/org/groups', {
    storeId: store.id,
    groupName: `测试分组-${tag}`,
  });
  const group = assertApiSuccess(groupRes, [200, 201]);

  return {
    storeId: store.id,
    storeName: store.storeName,
    groupId: group.id,
    groupName: group.groupName,
  };
}

async function createTempStaff(
  client: ApiClient,
  tracker: ResourceTracker,
  opts: { storeId?: string; groupId?: string | null; label?: string } = {},
): Promise<{ id: string; displayName: string; phone: string; storeId: string }> {
  const tag = uniqueTag(opts.label ?? 'staff');
  const phone = uniquePhone();
  const res = await client.post<Record<string, any>>('/api/v1/org/members', {
    phone,
    realName: `测试员工-${tag.slice(-6)}`,
    storeId: opts.storeId ?? DEMO_IDS.storePudong,
    groupId: opts.groupId ?? null,
    positionId: DEMO_IDS.posAlphaStoreMgr,
    userNumber: `EMP-${tag.slice(-10).toUpperCase()}`,
  });
  const member = assertApiSuccess(res, [200, 201]);
  tracker.trackMember(member.id, client);
  return {
    id: member.id,
    displayName: member.displayName,
    phone,
    storeId: member.storeId,
  };
}

async function createTempCommunity(
  client: ApiClient,
  prefix = 'e2e-comm',
): Promise<{ id: string; communityName: string }> {
  const tag = uniqueTag(prefix);
  const res = await client.post<Record<string, any>>('/api/v1/properties/communities', {
    cityId: DEMO_IDS.cityShanghai,
    areaName: '浦东新区',
    communityName: `测试小区-${tag}`,
    address: `上海市浦东新区测试路${tag.slice(-4)}号`,
  });
  const comm = assertApiSuccess(res, [200, 201]);
  return { id: comm.id, communityName: comm.communityName };
}

async function approvePendingByEntity(client: ApiClient, bizEntityId: string, bizScene?: string): Promise<void> {
  const listRes = await client.get<Array<Record<string, any>>>('/api/v1/approvals', {
    query: {
      auditStatus: 'PENDING',
      ...(bizScene ? { bizScene } : {}),
      pageSize: 100,
    },
  });
  const list = assertApiSuccess(listRes, 200);
  const match = (Array.isArray(list) ? list : []).find((a) => a.bizEntityId === bizEntityId);
  if (match) {
    const decRes = await client.post(`/api/v1/approvals/${match.id}/decision`, {
      decision: 'APPROVE',
      comment: 'E2E 审批自动通过',
      version: match.version,
    });
    assertApiSuccess(decRes, 200);
  }
}

async function createVendorAndBindDevice(
  client: ApiClient,
  tracker: ResourceTracker,
  params: {
    roomId: string;
    housingId: string;
    storeId: string;
    deviceType: 'SMART_LOCK' | 'ELECTRICITY_METER' | 'COLD_WATER_METER' | 'HOT_WATER_METER';
    vendorAccountId?: string;
  },
): Promise<{ deviceId: string; vendorAccountId: string }> {
  let vendorAccountId = params.vendorAccountId;
  if (!vendorAccountId) {
    const vendorsRes = await client.get<Array<Record<string, any>>>('/api/v1/iot/vendor-accounts');
    const vendors = assertApiSuccess(vendorsRes, 200);
    if (Array.isArray(vendors) && vendors.length > 0) {
      vendorAccountId = vendors[0]!.id;
    } else {
      const brandsRes = await client.get<Array<Record<string, any>>>('/api/v1/iot/brands');
      const brands = assertApiSuccess(brandsRes, 200);
      const createVendorRes = await client.post<Record<string, any>>('/api/v1/iot/vendor-accounts', {
        brandNo: brands[0]!.brandNo,
        accountAlias: uniqueTag('iot-vendor'),
        credentialPlaceholder: 'e2e-sandbox-token',
        applicableStoreIds: [params.storeId],
      });
      vendorAccountId = assertApiSuccess(createVendorRes, [200, 201]).id;
    }
  }

  const serial = uniqueTag(`DEV-${params.deviceType.slice(0, 4)}`).toUpperCase();
  const devRes = await client.post<Record<string, any>>('/api/v1/iot/devices', {
    vendorAccountId,
    storeId: params.storeId,
    housingId: params.housingId,
    roomId: params.roomId,
    deviceType: params.deviceType,
    deviceSerialNo: serial,
    deviceName: `设备-${serial.slice(-6)}`,
    payModel: params.deviceType === 'SMART_LOCK' ? null : 'PREPAID',
    unitPrice: params.deviceType === 'SMART_LOCK' ? null : '0.8500',
    autoAuthorizeFlag: true,
  });
  const dev = assertApiSuccess(devRes, [200, 201]);
  tracker.trackIotDevice(dev.id, client);
  return { deviceId: dev.id, vendorAccountId: vendorAccountId! };
}

describe('Tier 3: Pairwise Cross-Feature Combination E2E Tests (T3-01 .. T3-12)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('T3-01: 登记房东(托管+免租+递增+收房业务员/协助人员) -> 登记租客(同住人+出房业务员/协助人员+对齐房东到期日) -> 校验收/出房角色拆分', async () => {
    const { client } = await clientFor('adminAlpha');
    const comm = await createTempCommunity(client, 't301');
    const inSalesman = await createTempStaff(client, tracker, { label: 'inS' });
    const inHelper = await createTempStaff(client, tracker, { label: 'inH' });
    const outSalesman = await createTempStaff(client, tracker, { label: 'outS' });
    const outHelper = await createTempStaff(client, tracker, { label: 'outH' });

    const houseCode = uniqueTag('FY-T301');
    const doorNumber = uniqueTag('DR-T301');
    const hostingStartTime = '2026-12-01';
    const hostingEndTime = '2029-11-30';

    // F6: Register landlord housing with trust terms, free-rent, escalation, and takeover staff/helper
    const housingRes = await client.post<Record<string, any>>('/api/v1/housings', {
      storeId: DEMO_IDS.storePudong,
      communityId: comm.id,
      businessType: 'JOINT',
      trustType: 'LEASED_FROM_LANDLORD',
      houseCode,
      doorNumber,
      huxing: '2室1厅1卫',
      roomCount: 1,
      defaultPricingAmount: '3600.00',
      ownerFloorPrice: '2800.00',
      landlordNature: 'PERSONAL',
      contractType: 'ENTRUST_MANAGED',
      landlordName: `房东-${uniqueTag('LL').slice(-6)}`,
      landlordIdType: 'ID_CARD',
      landlordIdCard: generateChineseIdCard(42, 'M'),
      landlordPhone: uniquePhone(),
      payeeAccount: {
        transferAccounts: '张三收款',
        accountNumber: '6222021001122334455',
        transferBank: '中国工商银行',
      },
      salesmanMemberId: inSalesman.id,
      helperMemberId: inHelper.id,
      hostingStartTime,
      hostingEndTime,
      limitYear: 3,
      joePrice: '2800.00',
      depositMoney: '2800.00',
      paymentMethod: 3,
      beforePostpone: 'ADVANCE',
      advanceDay: 7,
      freeRentType: 2,
      freeRentDay: 30,
      addType: 1,
      escalationValues: [0, 5, 5],
      extendType: 2,
      extendLeaseDay: 15,
    });
    const createdHousing = assertApiSuccess(housingRes, [200, 201]);
    tracker.trackHousing(createdHousing.id, client);

    const housingDetail = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/housings/${createdHousing.id}`),
      200,
    );
    const room = housingDetail.rooms[0]!;
    expect(housingDetail.salesmanMemberId).toBe(inSalesman.id);
    expect(housingDetail.helperMemberId).toBe(inHelper.id);

    // F7: Register tenant with cohabitant, out-side salesman/helper, and alignLandlord=true
    const tenantPhone = uniquePhone();
    const tenantRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'JOINT',
      contractType: 'STANDARD_ELECTRONIC',
      housingId: createdHousing.id,
      roomId: room.id,
      tenantNature: 'PERSONAL',
      counterpartyName: `租客-${uniqueTag('ZK').slice(-6)}`,
      name: `租客-${uniqueTag('ZK').slice(-6)}`,
      counterpartyPhone: tenantPhone,
      phone: tenantPhone,
      counterpartyIdType: 'ID_CARD',
      identityType: 'ID_CARD',
      counterpartyIdNumber: generateChineseIdCard(27, 'F', new Date('2026-12-10T00:00:00Z')),
      idCard: generateChineseIdCard(27, 'F', new Date('2026-12-10T00:00:00Z')),
      salesmanMemberId: outSalesman.id,
      helperMemberId: outHelper.id,
      contractStart: '2026-12-10',
      leaseStarttime: '2026-12-10',
      contractEnd: '2027-12-09',
      leaseEndtime: '2027-12-09',
      alignLandlord: true,
      rentPrice: '3600.00',
      leasePrice: '3600.00',
      depositMoney: '3600.00',
      paymentMethodCode: 'monthly',
      paymentMethod: 1,
      cohabitants: [
        {
          name: '同住人王五',
          phone: uniquePhone(),
          idNumber: generateChineseIdCard(26, 'M', new Date('2026-12-10T00:00:00Z')),
          idType: 'ID_CARD',
          checkTime: '2026-12-10',
          moveTime: hostingEndTime,
        },
      ],
    });
    const contract = assertApiSuccess(tenantRes, [200, 201]);
    tracker.trackContract(contract.id, client);

    // Aligned end date must match landlord hostingEndTime
    expect(contract.contractEnd).toBe(hostingEndTime);

    const signRes = await client.post<Record<string, any>>(`/api/v1/contracts/${contract.id}/sign`, {
      signMode: 'PAPER_UPLOAD',
      paperFileUrls: ['https://example.com/contract-t301.pdf'],
    });
    assertApiSuccess(signRes, 200);
    await approvePendingByEntity(client, contract.id, 'TENANT_AFTER_SIGN');

    // Verify F1 + F2 takeover vs lease-out role separation on classic-bundle & room profile
    const profile = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/rooms/${room.id}/profile`),
      200,
    );
    expect(profile.room.salesmanMemberId).toBe(outSalesman.id);
    expect(profile.room.helperMemberId).toBe(outHelper.id);

    const bundle = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/housings/${createdHousing.id}/classic-bundle`),
      200,
    );
    expect(bundle.housing.salesmanName).toBe(inSalesman.displayName);
    expect(bundle.housing.helperName ?? bundle.housing.helperMemberId).toBeTruthy();
    expect(bundle.landlordContracts.length).toBeGreaterThanOrEqual(1);
  });

  it('T3-02: 登记房东(F6) -> 分配房源管家本小区级联(F3) -> 分配单间出房管家(F3) -> 校验房间详情与经典视图双管家字段(F8)', async () => {
    const { client } = await clientFor('adminAlpha');
    const comm = await createTempCommunity(client, 't302');
    const housingButler = await createTempStaff(client, tracker, { label: 'hb' });
    const roomButler = await createTempStaff(client, tracker, { label: 'rb' });

    const h1 = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: comm.id,
        businessType: 'JOINT',
        houseCode: uniqueTag('FY-T302A'),
        doorNumber: uniqueTag('101'),
        roomCount: 2,
        defaultPricingAmount: '2500.00',
        ownerFloorPrice: '3800.00',
      }),
      [200, 201],
    );
    tracker.trackHousing(h1.id, client);

    const h2 = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: comm.id,
        businessType: 'JOINT',
        houseCode: uniqueTag('FY-T302B'),
        doorNumber: uniqueTag('102'),
        roomCount: 1,
        defaultPricingAmount: '2600.00',
        ownerFloorPrice: '2100.00',
      }),
      [200, 201],
    );
    tracker.trackHousing(h2.id, client);

    const h1Detail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${h1.id}`), 200);
    const room0 = h1Detail.rooms[0]!;
    const room1 = h1Detail.rooms[1]!;

    // F3: Community cascade housing butler assignment (insertType: 2)
    const assignHousingButlerRes = await client.post('/api/v1/butlers', {
      targetScope: 'HOUSING',
      businessType: 'JOINT',
      housingId: h1.id,
      butlerMemberId: housingButler.id,
      insertType: 2,
      coverType: 1,
    });
    assertApiSuccess(assignHousingButlerRes, [200, 201]);

    // Verify cascade updated sibling housing in the same community
    const h2Detail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${h2.id}`), 200);
    expect(h2Detail.butlerMemberId).toBe(housingButler.id);

    // F3: Single-room out-side room butler assignment
    const assignRoomButlerRes = await client.post('/api/v1/butlers', {
      targetScope: 'ROOM',
      businessType: 'JOINT',
      housingId: h1.id,
      roomId: room0.id,
      butlerMemberId: roomButler.id,
      insertType: 1,
    });
    assertApiSuccess(assignRoomButlerRes, [200, 201]);

    // F8: Verify dual butler fields on room profile & classic bundle
    const profile0 = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${room0.id}/profile`), 200);
    expect(profile0.room.butlerMemberId).toBe(housingButler.id);
    expect(profile0.room.butlerName).toBe(housingButler.displayName);
    expect(profile0.room.roomButlerMemberId).toBe(roomButler.id);
    expect(profile0.room.roomButlerName).toBe(roomButler.displayName);

    const profile1 = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${room1.id}/profile`), 200);
    expect(profile1.room.butlerMemberId).toBe(housingButler.id);
    expect(profile1.room.roomButlerMemberId).toBeNull();

    const bundle = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/housings/${h1.id}/classic-bundle`),
      200,
    );
    expect(bundle.housing.butlerName).toBe(housingButler.displayName);
    const classicRoom0 = bundle.rooms.find((r: Record<string, any>) => r.id === room0.id);
    expect(classicRoom0?.roomButlerMemberId).toBe(roomButler.id);
  });

  it('T3-03: 同一物业不同业务员收/出房 -> 批量修改收房业务员 type=1 (F4) -> 校验出房业务员不受影响且按新收房业务员筛选命中', async () => {
    const { client } = await clientFor('adminAlpha');
    const oldInSalesman = await createTempStaff(client, tracker, { label: 'oldIn' });
    const newInSalesman = await createTempStaff(client, tracker, { label: 'newIn' });
    const outSalesman = await createTempStaff(client, tracker, { label: 'outKeep' });

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: uniqueTag('FY-T303'),
        doorNumber: uniqueTag('DR-T303'),
        roomCount: 1,
        defaultPricingAmount: '3100.00',
        ownerFloorPrice: '2400.00',
        salesmanMemberId: oldInSalesman.id,
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);

    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    const room = hDetail.rooms[0]!;

    // Set room out-salesman distinctly from takeover salesman
    assertApiSuccess(
      await client.patch(`/api/v1/rooms/${room.id}/staff`, {
        salesmanMemberId: outSalesman.id,
      }),
      200,
    );

    // Batch update takeover salesman (transferSide: 'LANDLORD' == QFT type=1)
    const batchRes = await client.post<Record<string, any>>('/api/v1/housings/batch-salesman', {
      businessType: 'WHOLE',
      transferSide: 'LANDLORD',
      oldSalesmanMemberId: oldInSalesman.id,
      newSalesmanMemberId: newInSalesman.id,
    });
    assertApiSuccess(batchRes, [200, 201]);

    const afterHousing = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    expect(afterHousing.salesmanMemberId).toBe(newInSalesman.id);

    const afterRoom = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${room.id}`), 200);
    expect(afterRoom.salesmanMemberId).toBe(outSalesman.id);

    // Filter by takeover salesman should hit the room; filter by out-salesman should still hit by outSalesman
    const takeoverListRes = await client.get<Array<Record<string, any>>>('/api/v1/rooms', {
      query: {
        businessType: 'WHOLE',
        staffRole: 'takeoverSalesman',
        staffMemberId: newInSalesman.id,
        pageSize: 50,
      },
    });
    const takeoverList = assertApiSuccess(takeoverListRes, 200);
    expect(takeoverList.some((r) => r.id === room.id)).toBe(true);

    const outListRes = await client.get<Array<Record<string, any>>>('/api/v1/rooms', {
      query: {
        businessType: 'WHOLE',
        staffRole: 'salesman',
        staffMemberId: outSalesman.id,
        pageSize: 50,
      },
    });
    const outList = assertApiSuccess(outListRes, 200);
    expect(outList.some((r) => r.id === room.id)).toBe(true);
  });

  it('T3-04: 分配房源管家(F3) -> 本店房源批量转移(F5) -> 校验转移后管家归属与新店面房态统计一致', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const sourceStore = await createTempStoreAndGroup(client, tracker, 't304-src');
    const targetStore = await createTempStoreAndGroup(client, tracker, 't304-dst');
    await configureStoreHouseCodePrefix(client, tracker, targetStore.storeId, ['WHOLE'], 'T304-');
    const butler = await createTempStaff(client, tracker, { storeId: sourceStore.storeId, label: 'b304' });

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: sourceStore.storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: uniqueTag('FY-T304'),
        doorNumber: uniqueTag('DR-T304'),
        roomCount: 2,
        defaultPricingAmount: '2900.00',
        ownerFloorPrice: '2100.00',
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);

    assertApiSuccess(
      await client.post('/api/v1/butlers', {
        targetScope: 'HOUSING',
        businessType: 'WHOLE',
        housingId: created.id,
        butlerMemberId: butler.id,
        insertType: 1,
      }),
      [200, 201],
    );

    const previewRes = await client.post<Record<string, any>>('/api/v1/housings/transfer-store/preview', {
      transferType: 1,
      businessType: 'WHOLE',
      beforeStoreId: sourceStore.storeId,
      afterStoreId: targetStore.storeId,
      housingIds: [created.id],
    });
    assertApiSuccess(previewRes, [200, 201]);

    const transferRes = await client.post<Record<string, any>>('/api/v1/housings/transfer-store', {
      transferType: 1,
      businessType: 'WHOLE',
      beforeStoreId: sourceStore.storeId,
      afterStoreId: targetStore.storeId,
      housingIds: [created.id],
    });
    assertApiSuccess(transferRes, [200, 201]);

    const hAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    expect(hAfter.storeId).toBe(targetStore.storeId);
    expect(hAfter.butlerMemberId).toBe(butler.id);

    const srcStats = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/rooms/statistics', {
        query: { storeId: sourceStore.storeId, businessType: 'WHOLE' },
      }),
      200,
    );
    const dstStats = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/rooms/statistics', {
        query: { storeId: targetStore.storeId, businessType: 'WHOLE' },
      }),
      200,
    );
    expect(srcStats.totalRooms).toBe(0);
    expect(dstStats.totalRooms).toBe(2);
    expect(dstStats.vacantRooms).toBe(2);
  });

  it('T3-05: 批量修改出房业务员 type=2 (F4) -> 紧接本店房源转移(F5) -> 校验新业务员与新店面同时生效且 houseCode 保持不变', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const sourceStore = await createTempStoreAndGroup(client, tracker, 't305-src');
    const targetStore = await createTempStoreAndGroup(client, tracker, 't305-dst');
    await configureStoreHouseCodePrefix(client, tracker, targetStore.storeId, ['JOINT'], 'T305-');
    const oldOut = await createTempStaff(client, tracker, { storeId: sourceStore.storeId, label: 'old305' });
    const newOut = await createTempStaff(client, tracker, { storeId: targetStore.storeId, label: 'new305' });

    const originalHouseCode = uniqueTag('KEEP-305');
    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: sourceStore.storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'JOINT',
        houseCode: originalHouseCode,
        doorNumber: uniqueTag('DR-T305'),
        roomCount: 1,
        defaultPricingAmount: '2100.00',
        ownerFloorPrice: '1600.00',
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);

    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    const room = hDetail.rooms[0]!;

    assertApiSuccess(
      await client.patch(`/api/v1/rooms/${room.id}/staff`, {
        salesmanMemberId: oldOut.id,
      }),
      200,
    );

    // Step 1: Batch replace lease-out salesman (type=2 / ROOM)
    assertApiSuccess(
      await client.post('/api/v1/housings/batch-salesman', {
        businessType: 'JOINT',
        transferSide: 'ROOM',
        oldSalesmanMemberId: oldOut.id,
        newSalesmanMemberId: newOut.id,
        roomIds: [room.id],
      }),
      [200, 201],
    );

    // Step 2: Store transfer immediately afterwards
    assertApiSuccess(
      await client.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'JOINT',
        beforeStoreId: sourceStore.storeId,
        afterStoreId: targetStore.storeId,
        housingIds: [created.id],
      }),
      [200, 201],
    );

    const roomAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${room.id}`), 200);
    expect(roomAfter.salesmanMemberId).toBe(newOut.id);
    expect(roomAfter.storeId).toBe(targetStore.storeId);
    expect(roomAfter.houseCode).toBe(originalHouseCode);
  });

  it('T3-06: 登记房东(F6 托管到期日) -> 冻结房间 -> 登记租客被冻结拦截(F7) -> 解冻房间后登记租客成功(F7)', async () => {
    const { client } = await clientFor('adminAlpha');
    const hostingEndTime = '2028-12-31';

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('FY-T306'),
        doorNumber: uniqueTag('DR-T306'),
        roomCount: 1,
        defaultPricingAmount: '3400.00',
        ownerFloorPrice: '2700.00',
        landlordNature: 'PERSONAL',
        landlordName: '房东冻结测试',
        landlordPhone: uniquePhone(),
        hostingStartTime: '2026-12-01',
        hostingEndTime,
        joePrice: '2700.00',
        depositMoney: '2700.00',
        paymentMethod: 1,
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);

    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    const room = hDetail.rooms[0]!;

    // Freeze the room
    const frozenRoom = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/rooms/${room.id}/operational-flags`, {
        isFrozen: true,
        version: room.version,
      }),
      200,
    );
    expect(frozenRoom.isFrozen).toBe(true);

    // Attempt tenant registration while frozen -> MUST be blocked
    const tenantPhone = uniquePhone();
    const blockedRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      housingId: created.id,
      roomId: room.id,
      counterpartyName: '冻结拦截测试租客',
      name: '冻结拦截测试租客',
      counterpartyPhone: tenantPhone,
      phone: tenantPhone,
      contractStart: '2026-12-05',
      leaseStarttime: '2026-12-05',
      contractEnd: '2027-12-04',
      leaseEndtime: '2027-12-04',
      rentPrice: '3400.00',
      leasePrice: '3400.00',
      depositMoney: '3400.00',
      paymentMethodCode: 'monthly',
      paymentMethod: 1,
    });
    if (blockedRes.ok && blockedRes.data?.id) {
      tracker.trackContract(blockedRes.data.id, client);
    }
    assertApiError(blockedRes, [400, 409]);

    // Unfreeze room -> tenant registration now succeeds
    const unfrozenRoom = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/rooms/${room.id}/operational-flags`, {
        isFrozen: false,
        version: frozenRoom.version,
      }),
      200,
    );
    expect(unfrozenRoom.isFrozen).toBe(false);

    const okRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      housingId: created.id,
      roomId: room.id,
      counterpartyName: '解冻签约租客',
      name: '解冻签约租客',
      counterpartyPhone: tenantPhone,
      phone: tenantPhone,
      contractStart: '2026-12-05',
      leaseStarttime: '2026-12-05',
      contractEnd: '2027-12-04',
      leaseEndtime: '2027-12-04',
      rentPrice: '3400.00',
      leasePrice: '3400.00',
      depositMoney: '3400.00',
      paymentMethodCode: 'monthly',
      paymentMethod: 1,
    });
    const createdContract = assertApiSuccess(okRes, [200, 201]);
    tracker.trackContract(createdContract.id, client);
    expect(createdContract.contractEnd <= hostingEndTime).toBe(true);
  });

  it('T3-07: 分配房源管家(F3) -> 生成巡房任务与维修保洁工单(F10) -> 校验巡房/工单自动带出管家并在房间详情(F8)关联展示', async () => {
    const { client } = await clientFor('adminAlpha');
    const butler = await createTempStaff(client, tracker, { label: 'b307' });

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'JOINT',
        houseCode: uniqueTag('FY-T307'),
        doorNumber: uniqueTag('DR-T307'),
        roomCount: 1,
        defaultPricingAmount: '2300.00',
        ownerFloorPrice: '1800.00',
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);
    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    const room = hDetail.rooms[0]!;

    // Assign butler
    assertApiSuccess(
      await client.post('/api/v1/butlers', {
        targetScope: 'HOUSING',
        businessType: 'JOINT',
        housingId: created.id,
        butlerMemberId: butler.id,
        insertType: 1,
      }),
      [200, 201],
    );

    // Create patrol task without specifying butlerMemberId -> should auto-populate assigned butler
    const patrolTaskRes = await client.post<Record<string, any>>('/api/v1/patrol/tasks', {
      housingId: created.id,
      roomId: room.id,
      roomAddress: `${hDetail.communityName} ${hDetail.doorNumber} · ${room.roomNumber}`,
      storeId: DEMO_IDS.storePudong,
      inspectorName: butler.displayName,
      scheduledDate: '2026-12-01',
      remark: 'T3-07 巡房任务',
    });
    const patrolTask = assertApiSuccess(patrolTaskRes, [200, 201]);
    tracker.trackPatrolTask(patrolTask.id, client);

    // Create repair work order without specifying butlerMemberId -> should auto-populate butler
    const workOrderRes = await client.post<Record<string, any>>('/api/v1/work-orders', {
      storeId: DEMO_IDS.storePudong,
      roomId: room.id,
      kind: 'REPAIR',
      source: 'PC',
      description: 'T3-07 水龙头漏水维修',
      responsibility: 'COMPANY',
      collectCost: '0.00',
      partsCost: '50.00',
    });
    const workOrder = assertApiSuccess(workOrderRes, [200, 201]);
    tracker.trackWorkOrder(workOrder.id, client);

    // Verify patrol task and work order resolved butler
    const patrolOverview = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/patrol/overview'),
      200,
    );
    const matchedPatrol = (patrolOverview.tasks as Array<Record<string, any>>).find((t) => t.id === patrolTask.id);
    expect(matchedPatrol?.butlerMemberId).toBe(butler.id);

    const woList = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/work-orders', { query: { pageSize: 50 } }),
      200,
    );
    const matchedWo = woList.find((w) => w.id === workOrder.id);
    expect(matchedWo?.butlerMemberId).toBe(butler.id);

    // Verify Room Profile shows repair order and patrol tasks
    const profile = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${room.id}/profile`), 200);
    expect(profile.repairOrders.some((r: Record<string, any>) => r.id === workOrder.id)).toBe(true);
    expect((profile.patrolTasks ?? profile.patrols ?? []).some((p: Record<string, any>) => p.id === patrolTask.id)).toBe(true);
  });

  it('T3-08: 集中项目(F6) -> 门店转移(F5) -> 关联装修报表(F11) & 集中物品工单报表(F11) & 巡房/维修(F10) 均反映新门店', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const sourceStore = await createTempStoreAndGroup(client, tracker, 't308-src');
    const targetStore = await createTempStoreAndGroup(client, tracker, 't308-dst');
    await configureStoreHouseCodePrefix(client, tracker, targetStore.storeId, ['CENTRALIZED'], 'T308-');

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: sourceStore.storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'SELF_OWNED',
        houseCode: uniqueTag('JZ-T308'),
        doorNumber: uniqueTag('JZ-DR-308'),
        roomCount: 1,
        defaultPricingAmount: '2800.00',
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);
    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    const room = hDetail.rooms[0]!;
    const roomAddress = `${hDetail.communityName} ${hDetail.doorNumber} · ${room.roomNumber}`;

    // Create decorate report, goods work order, patrol task, and repair work order in sourceStore
    const decoRes = await client.post<Record<string, any>>('/api/v1/decorate-reports', {
      storeId: sourceStore.storeId,
      housingId: created.id,
      roomId: room.id,
      businessType: 'CENTRALIZED',
      houseCode: hDetail.houseCode,
      roomAddress,
      decorateStatus: 'DECORATED',
      foremanName: '工头李四',
      decorateTotalAmount: '4500.00',
      planCount: 1,
    });
    const deco = assertApiSuccess(decoRes, [200, 201]);
    tracker.trackDecorateReport(deco.id, client);

    const gwoRes = await client.post<Record<string, any>>('/api/v1/goods-work-orders', {
      storeId: sourceStore.storeId,
      housingId: created.id,
      roomId: room.id,
      roomAddress,
      operationType: 'ADD_ITEM',
      channelSource: 'NEW_PURCHASE',
      itemName: '双门冰箱',
      quantity: 1,
      unitPrice: '1500.00',
    });
    const gwo = assertApiSuccess(gwoRes, [200, 201]);
    tracker.trackGoodsWorkOrder(gwo.id, client);

    const patrolRes = await client.post<Record<string, any>>('/api/v1/patrol/tasks', {
      housingId: created.id,
      roomId: room.id,
      roomAddress,
      storeId: sourceStore.storeId,
      inspectorName: '巡房员',
      scheduledDate: '2026-12-02',
    });
    const patrol = assertApiSuccess(patrolRes, [200, 201]);
    tracker.trackPatrolTask(patrol.id, client);

    const woRes = await client.post<Record<string, any>>('/api/v1/work-orders', {
      storeId: sourceStore.storeId,
      roomId: room.id,
      kind: 'REPAIR',
      source: 'PC',
      description: 'T3-08 集中门禁检修',
    });
    const wo = assertApiSuccess(woRes, [200, 201]);
    tracker.trackWorkOrder(wo.id, client);

    // Execute store transfer
    assertApiSuccess(
      await client.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'CENTRALIZED',
        beforeStoreId: sourceStore.storeId,
        afterStoreId: targetStore.storeId,
        housingIds: [created.id],
      }),
      [200, 201],
    );

    // Verify all 4 linked records now reflect targetStore
    const decoList = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/decorate-reports', { query: { pageSize: 50 } }),
      200,
    );
    const movedDeco = decoList.find((d) => d.id === deco.id);
    expect(movedDeco?.storeId).toBe(targetStore.storeId);

    const gwoList = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/goods-work-orders', { query: { pageSize: 50 } }),
      200,
    );
    const movedGwo = gwoList.find((g) => g.id === gwo.id);
    expect(movedGwo?.storeId).toBe(targetStore.storeId);

    assertApiSuccess(await client.put('/api/v1/auth/work-context', {
      mode: 'STORE', storeId: targetStore.storeId,
    }), 200);
    const patrolOverview = assertApiSuccess(await client.get<Record<string, any>>('/api/v1/patrol/overview', { query: { storeId: targetStore.storeId } }), 200);
    const movedPatrol = (patrolOverview.tasks as Array<Record<string, any>>).find((t) => t.id === patrol.id);
    expect(movedPatrol?.storeId).toBe(targetStore.storeId);

    const woList = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/work-orders', { query: { storeId: targetStore.storeId, pageSize: 50 } }),
      200,
    );
    const movedWo = woList.find((w) => w.id === wo.id);
    expect(movedWo?.storeId).toBe(targetStore.storeId);
  });

  it('T3-09: 储备客源登记(带渠道与业务员) -> 批量修改储备客源业务员 -> 储备客源转租客签约(F9->F7)自动带出 channelDicId & salesmanMemberId', async () => {
    const { client } = await clientFor('adminAlpha');
    const staffB = await createTempStaff(client, tracker, { label: 'crmB' });

    const createdHousing = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'JOINT',
        houseCode: uniqueTag('FY-T309'),
        doorNumber: uniqueTag('DR-T309'),
        roomCount: 1,
        defaultPricingAmount: '2400.00',
        ownerFloorPrice: '1900.00',
      }),
      [200, 201],
    );
    tracker.trackHousing(createdHousing.id, client);
    const hDetail = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/housings/${createdHousing.id}`),
      200,
    );
    const room = hDetail.rooms[0]!;

    const custPhone = uniquePhone();
    const cust = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/crm/reserve-customers', {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `线索客-${uniqueTag('C').slice(-4)}`,
        phone: custPhone,
        businessType: 'JOINT',
        sourceChannelCode: '贝壳找房',
        publicOrPrivate: 1,
      }),
      [200, 201],
    );
    tracker.trackReserveCustomer(cust.id, client);

    // Batch update salesman on reserve customer
    assertApiSuccess(
      await client.post('/api/v1/crm/reserve-customers/batch-salesman', {
        targetType: 'RESERVE_CUSTOMER',
        ids: [cust.id],
        newSalesmanMemberId: staffB.id,
      }),
      [200, 201],
    );

    // Convert reserve customer to tenant contract -> auto-fills channelDicId and salesmanMemberId from reserve customer
    const contract = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'JOINT',
        housingId: createdHousing.id,
        roomId: room.id,
        reservedCustomerId: cust.id,
        counterpartyName: cust.clientSurname,
        name: cust.clientSurname,
        counterpartyPhone: custPhone,
        phone: custPhone,
        contractStart: '2026-12-01',
        leaseStarttime: '2026-12-01',
        contractEnd: '2027-11-30',
        leaseEndtime: '2027-11-30',
        rentPrice: '2400.00',
        leasePrice: '2400.00',
        depositMoney: '2400.00',
        paymentMethodCode: 'monthly',
        paymentMethod: 1,
      }),
      [200, 201],
    );
    tracker.trackContract(contract.id, client);

    expect(contract.salesmanMemberId).toBe(staffB.id);
    expect(contract.channelDicId).toBe('贝壳找房');
  });

  it('T3-10: 批量核验未通过/阻断 -> 核验通过(F10) -> 登记租客(F7) -> 绑定门锁/电表并配置异常通知角色拆分 管家/收房业务员/出房业务员', async () => {
    const { client } = await clientFor('adminAlpha');
    const butler = await createTempStaff(client, tracker, { label: 'b310' });
    const inSalesman = await createTempStaff(client, tracker, { label: 'in310' });
    const outSalesman = await createTempStaff(client, tracker, { label: 'out310' });

    // Snapshot & enable house verify pre-check rule (canonical AUDIT_GATE / contract_gates)
    const effRules = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/rules/effective', {
        query: { ruleDomain: 'AUDIT_GATE' },
      }),
      200,
    );
    const gateRule = effRules.find((e) => e.ruleKey === 'contract_gates');
    const origPayload = (gateRule?.effectiveValue ?? {
      tenantsBefore: false,
      tenantsAfter: true,
      housingBefore: false,
      housingAfter: true,
      reserveTakeRoomApprove: false,
    }) as Record<string, unknown>;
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

    assertApiSuccess(
      await client.put(`/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
        ruleDomain: 'AUDIT_GATE',
        businessType: null,
        ruleKey: 'contract_gates',
        rulePayload: {
          ...origPayload,
          requirePropertyVerifyBeforeSign: true,
        },
      }),
      200,
    );

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: uniqueTag('FY-T310'),
        doorNumber: uniqueTag('DR-T310'),
        roomCount: 1,
        defaultPricingAmount: '3300.00',
        ownerFloorPrice: '2600.00',
        salesmanMemberId: inSalesman.id,
        butlerMemberId: butler.id,
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);
    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    const room = hDetail.rooms[0]!;

    // Attempt tenant registration BEFORE verify -> blocked
    const tenantPhone = uniquePhone();
    const blockedRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      housingId: created.id,
      roomId: room.id,
      salesmanMemberId: outSalesman.id,
      counterpartyName: '核验前置租客',
      counterpartyPhone: tenantPhone,
      contractStart: '2026-12-01',
      contractEnd: '2027-11-30',
      rentPrice: '3300.00',
      depositMoney: '3300.00',
      paymentMethodCode: 'monthly',
    });
    if (blockedRes.ok && blockedRes.data?.id) {
      tracker.trackContract(blockedRes.data.id, client);
    }
    assertApiError(blockedRes, [400, 409]);

    // Batch verify & file room
    const verifyRes = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/property-verify/batch', {
        roomIds: [room.id],
        cityName: '上海市',
        verifyChannel: '上海市住房租赁公共服务平台(沙箱)',
      }),
      [200, 201],
    );
    const verifyId = verifyRes.ids[0]!;
    tracker.trackVerifyRecord(verifyId, client);

    assertApiSuccess(
      await client.post(`/api/v1/property-verify/${verifyId}/filing`, {
        filingNo: `WQ-T310-${uniqueTag('').slice(-4)}`,
      }),
      200,
    );

    // Tenant registration now succeeds
    const contract = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: created.id,
        roomId: room.id,
        salesmanMemberId: outSalesman.id,
        counterpartyName: '核验通过租客',
        counterpartyPhone: tenantPhone,
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '3300.00',
        depositMoney: '3300.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(contract.id, client);

    const signRes = await client.post<Record<string, any>>(`/api/v1/contracts/${contract.id}/sign`, {
      signMode: 'PAPER_UPLOAD',
      paperFileUrls: ['https://example.com/t310.pdf'],
    });
    assertApiSuccess(signRes, 200);
    await approvePendingByEntity(client, contract.id, 'TENANT_AFTER_SIGN');

    // Bind smart lock & electricity meter and configure abnormal alert role targets
    const lock = await createVendorAndBindDevice(client, tracker, {
      roomId: room.id,
      housingId: created.id,
      storeId: DEMO_IDS.storePudong,
      deviceType: 'SMART_LOCK',
    });
    const meter = await createVendorAndBindDevice(client, tracker, {
      roomId: room.id,
      housingId: created.id,
      storeId: DEMO_IDS.storePudong,
      deviceType: 'ELECTRICITY_METER',
      vendorAccountId: lock.vendorAccountId,
    });

    // Configure IoT abnormal notification target role split: BUTLER / IN_SALESMAN / OUT_SALESMAN
    const notifyRes = await client.put<Record<string, any>>('/api/v1/iot/utility-rules', {
      scopeType: 'ROOM',
      scopeId: room.id,
      utilityType: 'ELECTRICITY_METER',
      payModel: 'PREPAID',
      accountMode: 'DEVICE',
      basePrice: '0.8500',
      surchargePrice: '0.0000',
      abnormalNotifyRoles: ['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN'],
    });
    const savedRule = assertApiSuccess(notifyRes, 200);
    expect(savedRule.abnormalNotifyRoles ?? savedRule.notifyTargets).toBeTruthy();

    // Verify abnormal notification recipient preview/resolution splits 3 distinct staff roles
    const alertTargetRes = await client.get<Record<string, any>>(`/api/v1/iot/devices/${meter.deviceId}/notify-targets`);
    const targets = assertApiSuccess(alertTargetRes, 200);
    expect(targets.butlerMemberId).toBe(butler.id);
    expect(targets.inSalesmanMemberId).toBe(inSalesman.id);
    expect(targets.outSalesmanMemberId).toBe(outSalesman.id);
  });

  it('T3-11: 集中房间(F8) -> 创建装修报表审批(F11) + 物品增减工单(F11) -> 校验房间详情 20 页签中 物品增减 与 装修记录 同步返回', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storeXuhui,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'SELF_OWNED',
        houseCode: uniqueTag('JZ-T311'),
        doorNumber: uniqueTag('JZ-DR-311'),
        roomCount: 1,
        defaultPricingAmount: '2950.00',
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);
    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    const room = hDetail.rooms[0]!;
    const roomAddress = `${hDetail.communityName} ${hDetail.doorNumber} · ${room.roomNumber}`;

    // Create supplier
    const supplier = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/suppliers', {
        supplierName: `装修供应商-${uniqueTag('SUP').slice(-6)}`,
        supplierType: 'DECORATION',
        contactName: '陈师傅',
        contactPhone: uniquePhone(),
      }),
      [200, 201],
    );
    tracker.trackSupplier(supplier.id, client);

    // Create decorate report & advance audit
    const deco = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/decorate-reports', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: created.id,
        roomId: room.id,
        businessType: 'CENTRALIZED',
        houseCode: hDetail.houseCode,
        roomAddress,
        decorateStatus: 'DECORATED',
        foremanName: '陈师傅',
        supplierId: supplier.id,
        startDate: '2026-11-01',
        endDate: '2026-11-20',
        decorateTotalAmount: '6200.00',
        planCount: 1,
        planItems: [{ itemName: '全屋墙面刷新', amount: '6200.00' }],
      }),
      [200, 201],
    );
    tracker.trackDecorateReport(deco.id, client);

    assertApiSuccess(
      await client.post(`/api/v1/decorate-reports/${deco.id}/audit`, {
        stage: 'SUBMIT',
        decision: 'APPROVE',
      }),
      200,
    );
    assertApiSuccess(
      await client.post(`/api/v1/decorate-reports/${deco.id}/audit`, {
        stage: 'AUDIT',
        decision: 'APPROVE',
      }),
      200,
    );

    // Create asset + goods work order (物品增减)
    const asset = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/assets', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: created.id,
        roomId: room.id,
        roomAddress,
        assetName: '格力1.5匹空调',
        categoryCode: 'APPLIANCE',
        brandModel: 'GREE-KFR35',
        quantity: 1,
        unitPrice: '2400.00',
      }),
      [200, 201],
    );
    tracker.trackAsset(asset.id, client);

    const gwo = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/goods-work-orders', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: created.id,
        roomId: room.id,
        roomAddress,
        operationType: 'ADD_ITEM',
        channelSource: 'NEW_PURCHASE',
        assetId: asset.id,
        itemName: '格力1.5匹空调',
        quantity: 1,
        unitPrice: '2400.00',
      }),
      [200, 201],
    );
    tracker.trackGoodsWorkOrder(gwo.id, client);

    // Verify Centralized Room Detail returns both 物品增减 (goodsWorkOrders) & 装修记录 (decorateReports)
    const profile = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${room.id}/profile`), 200);
    expect(Array.isArray(profile.goodsWorkOrders)).toBe(true);
    expect(Array.isArray(profile.decorateReports)).toBe(true);
    expect((profile.goodsWorkOrders as Array<Record<string, any>>).some((g) => g.id === gwo.id)).toBe(true);
    expect((profile.decorateReports as Array<Record<string, any>>).some((d) => d.id === deco.id)).toBe(true);
  });

  it('T3-12: 储备房源转正式房源(F9) -> 补全房东信息含协助人员(F1, F6) -> 完善租客信息带协助人员与隐敏脱敏校验(F1, F7)', async () => {
    const { client: adminClient } = await clientFor('adminAlpha');
    const restricted = await createRestrictedHelperMaskedMember(adminClient, tracker, DEMO_IDS.storePudong);
    expect(restricted.session.me.fieldMaskingConfig.viewTenantsHelperName).toBe(false);
    const inHelper = await createTempStaff(adminClient, tracker, { label: 'ih312' });
    const outHelper = await createTempStaff(adminClient, tracker, { label: 'oh312' });

    // Create reserve housing -> submit approval -> approve -> convert to formal housing
    const reserve = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/crm/reserve-housings', {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `储备地址-${uniqueTag('RH')}`,
        ownerSurname: '赵业主',
        ownerPhone: uniquePhone(),
        expectedPrice: '3100.00',
      }),
      [200, 201],
    );
    tracker.trackReserveHousing(reserve.id, adminClient);

    const submitRes = assertApiSuccess(
      await adminClient.post<Record<string, any>>(`/api/v1/crm/reserve-housings/${reserve.id}/submit-approval`, {}),
      200,
    );
    expect(submitRes.approvalId).toBeTruthy();
    await approvePendingByEntity(adminClient, reserve.id, 'RESERVE_HOUSING');

    const convertRes = assertApiSuccess(
      await adminClient.post<Record<string, any>>(`/api/v1/crm/reserve-housings/${reserve.id}/convert`, {
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: uniqueTag('DR-T312'),
        roomNumber: '整套',
        pricingAmount: '3500.00',
        ownerFloorPrice: '3100.00',
      }),
      200,
    );
    tracker.trackHousing(convertRes.housingId, adminClient);

    const hBefore = assertApiSuccess(
      await adminClient.get<Record<string, any>>(`/api/v1/housings/${convertRes.housingId}`),
      200,
    );

    // Perfect landlord info with helperMemberId
    const hPatched = assertApiSuccess(
      await adminClient.patch<Record<string, any>>(`/api/v1/housings/${convertRes.housingId}`, {
        mode: 'PERFECT',
        helperMemberId: inHelper.id,
        landlordName: '赵先生本人',
        version: hBefore.version,
      }),
      200,
    );
    expect(hPatched.helperMemberId).toBe(inHelper.id);

    // Create tenant contract without helper, then complete via PATCH /contracts/:id (mode: 'PERFECT')
    const tenantPhone = uniquePhone();
    const contract = assertApiSuccess(
      await adminClient.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: convertRes.housingId,
        roomId: convertRes.roomId,
        counterpartyName: '孙租客',
        counterpartyPhone: tenantPhone,
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '3500.00',
        depositMoney: '3500.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(contract.id, adminClient);

    const signRes = await adminClient.post<Record<string, any>>(`/api/v1/contracts/${contract.id}/sign`, {
      signMode: 'PAPER_UPLOAD',
      paperFileUrls: ['https://example.com/t312.pdf'],
    });
    assertApiSuccess(signRes, 200);
    await approvePendingByEntity(adminClient, contract.id, 'TENANT_AFTER_SIGN');

    const latestContract = assertApiSuccess(
      await adminClient.get<Record<string, any>>(`/api/v1/contracts/${contract.id}`),
      200,
    );

    const patchedContract = assertApiSuccess(
      await adminClient.patch<Record<string, any>>(`/api/v1/contracts/${contract.id}`, {
        mode: 'PERFECT',
        helperMemberId: outHelper.id,
        version: latestContract.version,
      }),
      200,
    );
    expect(patchedContract.helperMemberId).toBe(outHelper.id);

    // Restricted position member (viewTenantsHelperName === false) must see masked helperName!
    const adminProfile = assertApiSuccess(
      await adminClient.get<Record<string, any>>(`/api/v1/rooms/${convertRes.roomId}/profile`),
      200,
    );
    expect(adminProfile.room.activeHelperName).toBe(outHelper.displayName);
    expect(adminProfile.room._fieldPermissions.viewTenantsHelperName).toBe(true);

    const restrictedProfile = assertApiSuccess(
      await restricted.client.get<Record<string, any>>(`/api/v1/rooms/${convertRes.roomId}/profile`),
      200,
    );
    expect(restrictedProfile.room._fieldPermissions.viewTenantsHelperName).toBe(false);
    expect(restrictedProfile.room.activeHelperName).toBeTruthy();
    expect(restrictedProfile.room.activeHelperName).toContain('*');
    expect(restrictedProfile.room.activeHelperName).not.toBe(outHelper.displayName);
  });
});

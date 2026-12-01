import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS, EXT_IDS } from '../lib/env.js';
import { ResourceTracker, createTempHousingAndRoom, uniqueTag } from '../lib/fixtures.js';

function randomMobile(): string {
  return `135${String(Math.floor(10000000 + Math.random() * 89999999))}`;
}

describe('Tier 1 — F9: Reserve Housing & Customer CRM Batch Transfer & Conversion (5 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F9-01: performs reserve housing CRUD and batch-salesman transfer (POST /crm/reserve-housings/batch-salesman)', async () => {
    const { client } = await clientFor('adminAlpha');

    const rh1 = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/crm/reserve-housings', {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `储备房源A_${uniqueTag('RH1')}`,
        ownerSurname: '赵业主',
        ownerPhone: randomMobile(),
        sourceChannelCode: 'direct',
        expectedPrice: '3800.00',
      }),
      [200, 201],
    );
    tracker.trackReserveHousing(rh1.id, client);

    const rh2 = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/crm/reserve-housings', {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `储备房源B_${uniqueTag('RH2')}`,
        ownerSurname: '钱业主',
        ownerPhone: randomMobile(),
        expectedPrice: '4100.00',
      }),
      [200, 201],
    );
    tracker.trackReserveHousing(rh2.id, client);

    const updated = assertApiSuccess(
      await client.patch<Record<string, any>>(`/api/v1/crm/reserve-housings/${rh1.id}`, {
        followUpNow: true,
        followUpNote: '已电话联系业主确认看房时间',
      }),
      200,
    );
    expect(Array.isArray(updated.followUpLogs) && updated.followUpLogs.length).toBeGreaterThanOrEqual(1);

    const batchRes = await client.post<Record<string, any>>('/api/v1/crm/reserve-housings/batch-salesman', {
      operationId: randomUUID(),
      targetType: 'RESERVE_HOUSING',
      ids: [rh1.id, rh2.id],
      newSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
    });
    assertApiSuccess(batchRes, [200, 201]);

    const list = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/crm/reserve-housings', { query: { pageSize: 100 } }),
      200,
    );
    const found1 = list.find((r) => r.id === rh1.id);
    const found2 = list.find((r) => r.id === rh2.id);
    expect(found1?.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(found2?.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
  });

  it('F9-02: approves reserve housing and converts it to formal Housing + Room', async () => {
    const { client } = await clientFor('adminAlpha');

    const rh = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/crm/reserve-housings', {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `储备转正式_${uniqueTag('CONV')}`,
        ownerSurname: '孙业主',
        ownerPhone: randomMobile(),
        expectedPrice: '3500.00',
      }),
      [200, 201],
    );
    tracker.trackReserveHousing(rh.id, client);

    const submitRes = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/crm/reserve-housings/${rh.id}/submit-approval`, {}),
      200,
    );
    expect(submitRes.approvalId).toBeTruthy();

    const appDetail = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/approvals/${submitRes.approvalId}`),
      200,
    );
    assertApiSuccess(
      await client.post(`/api/v1/approvals/${submitRes.approvalId}/decision`, {
        decision: 'APPROVE',
        comment: 'E2E 储备房源审批通过',
        version: appDetail.version,
      }),
      200,
    );

    const convertRes = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/crm/reserve-housings/${rh.id}/convert`, {
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: uniqueTag('CV'),
        roomNumber: '整套',
        pricingAmount: '4200.00',
        ownerFloorPrice: '3500.00',
      }),
      200,
    );
    expect(convertRes.housingId).toBeTruthy();
    expect(convertRes.roomId).toBeTruthy();
    tracker.trackHousing(convertRes.housingId, client);

    const formalHousing = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/housings/${convertRes.housingId}`),
      200,
    );
    expect(formalHousing.id).toBe(convertRes.housingId);
    expect(formalHousing.rooms.some((r: Record<string, any>) => r.id === convertRes.roomId)).toBe(true);
  });

  it('F9-03: performs reserve customer CRUD and follow-up logging', async () => {
    const { client } = await clientFor('adminAlpha');

    const rc = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/crm/reserve-customers', {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `李客_${uniqueTag('RC')}`,
        salutation: '先生',
        phone: randomMobile(),
        seekRentAddress: '浦东张江广兰路',
        businessType: 'JOINT',
        demandTypeCode: '1室',
        sourceChannelCode: 'beike',
        minMoney: '2000.00',
        maxMoney: '2800.00',
        urgencyLevel: 'HIGH',
        publicOrPrivate: 1,
      }),
      [200, 201],
    );
    tracker.trackReserveCustomer(rc.id, client);
    expect(rc.clientState).toBe('FOLLOWING');

    const patched = assertApiSuccess(
      await client.patch<Record<string, any>>(`/api/v1/crm/reserve-customers/${rc.id}`, {
        clientState: 'BOOKED',
        followUpNow: true,
        followUpNote: '已预约周六下午实地带看',
      }),
      200,
    );
    expect(patched.clientState).toBe('BOOKED');
    expect(Array.isArray(patched.followUpLogs) && patched.followUpLogs.length).toBeGreaterThanOrEqual(1);

    const list = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/crm/reserve-customers', { query: { pageSize: 100 } }),
      200,
    );
    expect(list.some((c) => c.id === rc.id && c.clientState === 'BOOKED')).toBe(true);
  });

  it('F9-04: batch reassigns reserve customers salesman (POST /crm/reserve-customers/batch-salesman)', async () => {
    const { client } = await clientFor('adminAlpha');

    const rc1 = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/crm/reserve-customers', {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `客源一_${uniqueTag('C1')}`,
        phone: randomMobile(),
        publicOrPrivate: 1,
      }),
      [200, 201],
    );
    tracker.trackReserveCustomer(rc1.id, client);

    const rc2 = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/crm/reserve-customers', {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `客源二_${uniqueTag('C2')}`,
        phone: randomMobile(),
        publicOrPrivate: 1,
      }),
      [200, 201],
    );
    tracker.trackReserveCustomer(rc2.id, client);

    const batchRes = await client.post<Record<string, any>>('/api/v1/crm/reserve-customers/batch-salesman', {
      targetType: 'RESERVE_CUSTOMER',
      ids: [rc1.id, rc2.id],
      newSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
    });
    assertApiSuccess(batchRes, [200, 201]);

    const list = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/crm/reserve-customers', { query: { pageSize: 100 } }),
      200,
    );
    expect(list.find((c) => c.id === rc1.id)?.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(list.find((c) => c.id === rc2.id)?.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
  });

  it('F9-05: reads CRM rankings & public/private pool protect-rules', async () => {
    const { client } = await clientFor('adminAlpha');

    const [rankingsRes, rulesRes] = await Promise.all([
      client.get<Record<string, any>>('/api/v1/crm/rankings'),
      client.get<Record<string, any>>('/api/v1/crm/protect-rules'),
    ]);

    const rankings = assertApiSuccess(rankingsRes, 200);
    const rules = assertApiSuccess(rulesRes, 200);

    expect(rankings.summary).toBeDefined();
    expect(Array.isArray(rankings.rankings) && rankings.rankings.length).toBeGreaterThanOrEqual(1);
    expect(typeof rules.privateProtectDays).toBe('number');
    expect(typeof rules.autoReleasePublicDays).toBe('number');
    expect(typeof rules.maxPrivateCustomersPerStaff).toBe('number');
    expect(typeof rules.reserveHousingRequireAudit).toBe('boolean');
    expect(typeof rules.preventDuplicatePhone).toBe('boolean');
  });
});

describe('Tier 1 — F10: Patrol, Work Orders, IoT, Property Verify & Hotel Orders Parity (5 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F10-01: creates patrol rule/task with butlerMemberId, completes task & reads period stats', async () => {
    const { client } = await clientFor('adminAlpha');
    const { primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const rule = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/patrol/rules', {
        ruleName: `E2E巡房计划_${uniqueTag('PR')}`,
        businessType: 'WHOLE',
        storeId: DEMO_IDS.storePudong,
        cycleType: 'MONTHLY',
        ruleMode: 'BUTLER_ALL',
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
        checklistItems: [{ itemName: '水电气阀门检查', required: true }],
        assigneeName: '浦东巡房管家',
        isActive: true,
      }),
      [200, 201],
    );
    tracker.trackPatrolRule(rule.id, client);

    const task = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/patrol/tasks', {
        ruleId: rule.id,
        roomId: primaryRoom.id,
        roomAddress: `示例未来公寓 ${uniqueTag('PT')}`,
        storeId: DEMO_IDS.storePudong,
        butlerMemberId: DEMO_IDS.memberAlphaMgr,
        triggerMode: 'MANUAL',
        inspectorName: '浦东巡房管家',
        scheduledDate: '2026-11-30',
        remark: 'E2E 巡房任务测试',
      }),
      [200, 201],
    );
    tracker.trackPatrolTask(task.id, client);

    assertApiSuccess(
      await client.post(`/api/v1/patrol/tasks/${task.id}/complete`, {
        status: 'COMPLETED',
        score: 98,
        checkResults: [{ itemName: '水电气阀门检查', passed: true }],
        remark: '设备运行正常',
      }),
      200,
    );

    const overview = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/patrol/overview'),
      200,
    );
    expect(overview.summary).toBeDefined();
    expect(typeof overview.summary.waitForNormalTotal).toBe('number');
    expect(typeof overview.summary.waitForOverTimeTotal).toBe('number');
    const foundTask = overview.tasks.find((t: Record<string, any>) => t.id === task.id);
    expect(foundTask?.status).toBe('COMPLETED');
    expect(foundTask?.butlerMemberId).toBe(DEMO_IDS.memberAlphaMgr);
  });

  it('F10-02: creates/updates work order with butlerMemberId (工单管家) & reads/creates shift schedule', async () => {
    const { client } = await clientFor('adminAlpha');
    const { primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const wo = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/work-orders', {
        storeId: DEMO_IDS.storePudong,
        roomId: primaryRoom.id,
        kind: 'REPAIR',
        source: 'PC',
        categoryCode: 'PLUMBING',
        description: `工单管家测试_${uniqueTag('WO')}`,
        directEnterRepair: true,
        responsibility: 'COMPANY',
        collectCost: '0.00',
        partsCost: '65.00',
        butlerMemberId: DEMO_IDS.memberAlphaAgent,
      }),
      [200, 201],
    );
    tracker.trackWorkOrder(wo.id, client);
    expect(wo.butlerMemberId).toBe(DEMO_IDS.memberAlphaAgent);

    assertApiSuccess(
      await client.patch(`/api/v1/work-orders/${wo.id}`, {
        description: `工单已更新_${uniqueTag('WOU')}`,
        version: wo.version,
      }),
      200,
    );

    const shiftRes = await client.get<unknown>('/api/v1/work-orders/shift-plans');
    assertApiSuccess(shiftRes, 200);
  });

  it('F10-03: supports IoT unified 4 device types & abnormal notification role configuration', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const deviceTypes = [
      'SMART_LOCK',
      'ELECTRICITY_METER',
      'COLD_WATER_METER',
      'HOT_WATER_METER',
    ] as const;

    const createdIds: string[] = [];
    for (const dt of deviceTypes) {
      const dev = assertApiSuccess(
        await client.post<Record<string, any>>('/api/v1/iot/devices', {
          vendorAccountId: EXT_IDS.vendorScienerAlpha,
          storeId: DEMO_IDS.storePudong,
          housingId: housing.id,
          roomId: primaryRoom.id,
          deviceType: dt,
          deviceSerialNo: uniqueTag(`IOT-${dt.slice(0, 4)}`),
          deviceName: `测试${dt}`,
          payModel: dt === 'SMART_LOCK' ? null : 'PREPAID',
          unitPrice: dt === 'SMART_LOCK' ? null : '1.2000',
          autoAuthorizeFlag: true,
        }),
        [200, 201],
      );
      tracker.trackIotDevice(dev.id, client);
      createdIds.push(dev.id);
    }

    const lockId = createdIds[0]!;
    const patched = assertApiSuccess(
      await client.patch<Record<string, any>>(`/api/v1/iot/devices/${lockId}`, {
        abnormalNotifyRoles: ['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN'],
      }),
      200,
    );
    expect(patched.abnormalNotifyRoles).toEqual(['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN']);

    const summary = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/iot/devices/summary'),
      200,
    );
    expect(summary.total).toBeGreaterThanOrEqual(4);
  });

  it('F10-04: runs batch property verification & filing (POST /property-verify/batch + /:id/filing)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const batch = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/property-verify/batch', {
        roomIds: [primaryRoom.id],
        cityName: '上海市',
        verifyChannel: '上海市住房租赁公共服务平台(沙箱)',
        certNoPrefix: uniqueTag('CERT'),
      }),
      [200, 201],
    );
    expect(batch.verifiedCount).toBe(1);
    const verifyId = batch.ids[0] as string;
    tracker.trackVerifyRecord(verifyId, client);

    const filingNo = uniqueTag('WQ-FILING');
    const filed = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/property-verify/${verifyId}/filing`, {
        filingNo,
      }),
      200,
    );
    expect(filed.verifyStatus).toBe('FILED');
    expect(filed.filingNo).toBe(filingNo);

    const overview = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/property-verify/overview', {
        query: { verifyStatus: 'FILED', keyword: filingNo },
      }),
      200,
    );
    expect(overview.items.some((r: Record<string, any>) => r.id === verifyId && r.verifyStatus === 'FILED')).toBe(true);
  });

  it('F10-05: creates hotel order with roomTypeName linkage and transitions CHECK_IN -> CHECK_OUT', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

    const order = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/hotel-orders', {
        roomId: DEMO_IDS.roomAlphaFocus1,
        roomTypeName: '阳光大床房',
        roomAddress: `集中公寓日租_${uniqueTag('HTL')}`,
        storeId: DEMO_IDS.storeXuhui,
        channelSource: 'MEITUAN',
        guestName: `日租住客_${uniqueTag('G')}`,
        guestPhone: randomMobile(),
        checkInDate: '2026-12-01',
        checkOutDate: '2026-12-03',
        nightlyRate: '220.00',
        depositAmount: '200.00',
        paidAmount: '440.00',
      }),
      [200, 201],
    );
    tracker.trackHotelOrder(order.id, client);
    expect(order.nights).toBe(2);
    expect(order.totalAmount).toBe('440.00');
    expect(order.orderStatus).toBe('RESERVED');

    const checkedIn = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/hotel-orders/${order.id}/transition`, {
        action: 'CHECK_IN',
        postToFinance: false,
      }),
      200,
    );
    expect(checkedIn.orderStatus).toBe('CHECKED_IN');
    expect(checkedIn.doorPasswordCode).toBeTruthy();

    const checkedOut = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/hotel-orders/${order.id}/transition`, {
        action: 'CHECK_OUT',
        postToFinance: false,
      }),
      200,
    );
    expect(checkedOut.orderStatus).toBe('CHECKED_OUT');

    const list = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/hotel-orders', { query: { keyword: order.orderNo } }),
      200,
    );
    const saved = list.items.find((o: Record<string, any>) => o.id === order.id);
    expect(saved?.roomTypeName).toBe('阳光大床房');
    expect(saved?.orderStatus).toBe('CHECKED_OUT');
  });
});

describe('Tier 1 — F11: Leasing Submenus (Decorate Reports, Suppliers, Assets & Goods Work Orders) (5 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F11-01: performs decorate-reports CRUD & multi-stage audit transition (SUBMIT -> AUDIT -> RECHECK -> APPROVED)', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

    const report = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/decorate-reports', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: DEMO_IDS.housingAlphaFocus,
        roomId: DEMO_IDS.roomAlphaFocus1,
        businessType: 'CENTRALIZED',
        roomAddress: `集中公寓装修_${uniqueTag('DEC')}`,
        decorateStatus: 'DECORATED',
        foremanName: '张工长',
        startDate: '2026-11-01',
        endDate: '2026-11-15',
        decorateTotalAmount: '6800.00',
        planCount: 2,
        planItems: [
          { itemName: '墙面乳胶漆刷新', amount: '3800.00' },
          { itemName: '地板更换', amount: '3000.00' },
        ],
        remark: 'E2E 集中房间装修验收',
      }),
      [200, 201],
    );
    tracker.trackDecorateReport(report.id, client);

    const list = assertApiSuccess(
      await client.get<unknown>('/api/v1/decorate-reports', { query: { roomId: DEMO_IDS.roomAlphaFocus1 } }),
      200,
    );
    const rows = Array.isArray(list) ? list : ((list as Record<string, any>).items ?? []);
    expect(rows.some((r: Record<string, any>) => r.id === report.id)).toBe(true);

    const patched = assertApiSuccess(
      await client.patch<Record<string, any>>(`/api/v1/decorate-reports/${report.id}`, {
        foremanName: '张工长(已核验)',
      }),
      200,
    );
    expect(patched.foremanName).toBe('张工长(已核验)');

    const submitAudit = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/decorate-reports/${report.id}/audit`, {
        stage: 'SUBMIT',
        decision: 'APPROVE',
      }),
      200,
    );
    expect(submitAudit.auditStatus).toBe('PENDING_AUDIT');

    const firstAudit = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/decorate-reports/${report.id}/audit`, {
        stage: 'AUDIT',
        decision: 'APPROVE',
      }),
      200,
    );
    expect(firstAudit.auditStatus).toBe('PENDING_RECHECK');

    const recheck = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/decorate-reports/${report.id}/audit`, {
        stage: 'RECHECK',
        decision: 'APPROVE',
      }),
      200,
    );
    expect(recheck.auditStatus).toBe('APPROVED');
  });

  it('F11-02: performs suppliers CRUD & enable/disable toggle', async () => {
    const { client } = await clientFor('adminAlpha');
    const supplierName = `上海优居维保_${uniqueTag('SUP')}`;

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/suppliers', {
        supplierCode: uniqueTag('SP').slice(0, 24),
        supplierName,
        supplierType: 'REPAIR',
        contactName: '周经理',
        contactPhone: randomMobile(),
        address: '上海市浦东新区张江路200号',
        settlementBankName: '工商银行',
        settlementAccountName: supplierName,
        settlementAccount: '6222021001115556666',
        isEnabled: true,
      }),
      [200, 201],
    );
    tracker.trackSupplier(created.id, client);
    expect(created.isEnabled).toBe(true);

    const listRes = assertApiSuccess(
      await client.get<unknown>('/api/v1/suppliers', { query: { keyword: supplierName } }),
      200,
    );
    const items = Array.isArray(listRes) ? listRes : ((listRes as Record<string, any>).items ?? []);
    expect(items.some((s: Record<string, any>) => s.id === created.id)).toBe(true);

    const disabled = assertApiSuccess(
      await client.put<Record<string, any>>(`/api/v1/suppliers/${created.id}`, {
        isEnabled: false,
      }),
      200,
    );
    expect(disabled.isEnabled).toBe(false);
  });

  it('F11-03: performs assets CRUD & room linkage (POST/GET/PATCH/DELETE /assets)', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const assetName = `格力变频空调_${uniqueTag('AST')}`;

    const asset = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/assets', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: DEMO_IDS.housingAlphaFocus,
        roomId: DEMO_IDS.roomAlphaFocus1,
        roomAddress: '示例集中公寓 101',
        assetCode: uniqueTag('ZC').slice(0, 24),
        assetName,
        categoryCode: 'APPLIANCE',
        brandModel: 'GREE KFR-35GW',
        sourceType: 'NEW_PURCHASE',
        quantity: 1,
        unitPrice: '2899.00',
        assetStatus: 'IN_USE',
      }),
      [200, 201],
    );
    tracker.trackAsset(asset.id, client);

    const list = assertApiSuccess(
      await client.get<unknown>('/api/v1/assets', { query: { roomId: DEMO_IDS.roomAlphaFocus1 } }),
      200,
    );
    const items = Array.isArray(list) ? list : ((list as Record<string, any>).items ?? []);
    expect(items.some((a: Record<string, any>) => a.id === asset.id && a.roomId === DEMO_IDS.roomAlphaFocus1)).toBe(true);

    const updated = assertApiSuccess(
      await client.patch<Record<string, any>>(`/api/v1/assets/${asset.id}`, {
        assetStatus: 'IDLE',
        remark: '设备检查待周转',
      }),
      200,
    );
    expect(updated.assetStatus).toBe('IDLE');

    assertApiSuccess(await client.delete(`/api/v1/assets/${asset.id}`), [200, 204]);
  });

  it('F11-04: creates ADD_ITEM/REMOVE_ITEM/REPLACE_ITEM goods work orders & fetches statistics', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

    const ops = [
      { operationType: 'ADD_ITEM', channelSource: '全新购买', itemName: `智能电视_${uniqueTag('G1')}` },
      { operationType: 'REMOVE_ITEM', channelSource: '公司库房', itemName: `旧书桌_${uniqueTag('G2')}` },
      { operationType: 'REPLACE_ITEM', channelSource: '其他房间搬入', itemName: `双人床垫_${uniqueTag('G3')}` },
    ] as const;

    for (const op of ops) {
      const created = assertApiSuccess(
        await client.post<Record<string, any>>('/api/v1/goods-work-orders', {
          storeId: DEMO_IDS.storeXuhui,
          housingId: DEMO_IDS.housingAlphaFocus,
          roomId: DEMO_IDS.roomAlphaFocus1,
          roomAddress: '示例集中公寓 101',
          operationType: op.operationType,
          channelSource: op.channelSource,
          itemName: op.itemName,
          quantity: 1,
          unitPrice: '1200.00',
          handlerMemberId: DEMO_IDS.memberAlphaMgr,
          handlerName: '徐汇管家',
        }),
        [200, 201],
      );
      tracker.trackGoodsWorkOrder(created.id, client);
      expect(created.operationType).toBe(op.operationType);
    }

    const [listRes, statsRes] = await Promise.all([
      client.get<unknown>('/api/v1/goods-work-orders', { query: { roomId: DEMO_IDS.roomAlphaFocus1 } }),
      client.get<Record<string, any>>('/api/v1/goods-work-orders/statistics'),
    ]);

    const listBody = assertApiSuccess(listRes, 200);
    const items = Array.isArray(listBody) ? listBody : ((listBody as Record<string, any>).items ?? []);
    expect(items.length).toBeGreaterThanOrEqual(3);

    const stats = assertApiSuccess(statsRes, 200);
    expect(stats.totalCount ?? stats.total).toBeGreaterThanOrEqual(3);
  });

  it('F11-05: surfaces linked asset, goods work order & decorate report records on centralized room profile', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

    const asset = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/assets', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: DEMO_IDS.housingAlphaFocus,
        roomId: DEMO_IDS.roomAlphaFocus1,
        roomAddress: '示例集中公寓 101',
        assetName: `联动台灯_${uniqueTag('LA')}`,
        categoryCode: 'FURNITURE',
        quantity: 1,
        unitPrice: '199.00',
      }),
      [200, 201],
    );
    tracker.trackAsset(asset.id, client);

    const goodsWo = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/goods-work-orders', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: DEMO_IDS.housingAlphaFocus,
        roomId: DEMO_IDS.roomAlphaFocus1,
        roomAddress: '示例集中公寓 101',
        operationType: 'ADD_ITEM',
        channelSource: '全新购买',
        assetId: asset.id,
        itemName: asset.assetName,
        quantity: 1,
        unitPrice: '199.00',
      }),
      [200, 201],
    );
    tracker.trackGoodsWorkOrder(goodsWo.id, client);

    const decReport = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/decorate-reports', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: DEMO_IDS.housingAlphaFocus,
        roomId: DEMO_IDS.roomAlphaFocus1,
        businessType: 'CENTRALIZED',
        roomAddress: '示例集中公寓 101',
        decorateStatus: 'DECORATED',
        decorateTotalAmount: '1500.00',
      }),
      [200, 201],
    );
    tracker.trackDecorateReport(decReport.id, client);

    const profile = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/rooms/${DEMO_IDS.roomAlphaFocus1}/profile`),
      200,
    );

    expect(
      Array.isArray(profile.goodsWorkOrders) &&
        profile.goodsWorkOrders.some((g: Record<string, any>) => g.id === goodsWo.id),
    ).toBe(true);
    expect(
      Array.isArray(profile.decorateReports) &&
        profile.decorateReports.some((d: Record<string, any>) => d.id === decReport.id),
    ).toBe(true);
    expect(
      Array.isArray(profile.assets) &&
        profile.assets.some((a: Record<string, any>) => a.id === asset.id),
    ).toBe(true);
  });
});

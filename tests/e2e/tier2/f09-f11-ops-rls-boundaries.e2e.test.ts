import { randomUUID } from 'node:crypto';
import { afterEach, describe, it } from 'vitest';
import { assertApiError, assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS, EXT_IDS } from '../lib/env.js';
import {
  ResourceTracker,
  createTempHousingAndRoom,
  generateChineseIdCard,
  uniqueTag,
} from '../lib/fixtures.js';

function randomMobile(): string {
  const suffix = String(Math.floor(10000000 + Math.random() * 89999999));
  return `137${suffix}`;
}

function extractItems(data: unknown): Array<Record<string, any>> {
  if (Array.isArray(data)) return data as Array<Record<string, any>>;
  if (data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).items)) {
    return (data as Record<string, unknown>).items as Array<Record<string, any>>;
  }
  return [];
}

describe('Tier 2 Boundaries — F9–F11 CRM, Operations, IoT & Leasing Submenus', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  // ==========================================================================
  // F9: 储备房源 & 储备客源批量转移与转化联动 (5 tests)
  // ==========================================================================
  describe('F9: 储备房源 & 储备客源批量转移与转化联动 Boundaries', () => {
    it('F9-B1: private-pool protection (protect-rules) blocks duplicate phone and excess private leads', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const origProtectRes = await adminAlpha.get<Record<string, any>>('/api/v1/crm/protect-rules');
      const origProtect = assertApiSuccess(origProtectRes, 200);
      tracker.trackCustom('crmProtectRules', async () => {
        await adminAlpha.put('/api/v1/crm/protect-rules', {
          privateProtectDays: origProtect.privateProtectDays ?? 15,
          autoReleasePublicDays: origProtect.autoReleasePublicDays ?? 30,
          maxPrivateCustomersPerStaff: origProtect.maxPrivateCustomersPerStaff ?? 50,
          reserveHousingRequireAudit: origProtect.reserveHousingRequireAudit ?? true,
          preventDuplicatePhone: origProtect.preventDuplicatePhone ?? true,
        });
      });

      const listMineRes = await adminAlpha.get<unknown>('/api/v1/crm/reserve-customers', {
        query: { publicOrPrivate: 2, onlyMine: 'true', pageSize: 100 },
      });
      const currentPrivateCount = extractItems(assertApiSuccess(listMineRes, 200)).length;

      assertApiSuccess(
        await adminAlpha.put('/api/v1/crm/protect-rules', {
          privateProtectDays: 15,
          autoReleasePublicDays: 30,
          maxPrivateCustomersPerStaff: currentPrivateCount + 1,
          reserveHousingRequireAudit: true,
          preventDuplicatePhone: true,
        }),
        200,
      );

      const sharedPhone = randomMobile();
      const firstRes = await adminAlpha.post<Record<string, any>>('/api/v1/crm/reserve-customers', {
        storeId: DEMO_IDS.storePudong,
        clientSurname: uniqueTag('私客1'),
        phone: sharedPhone,
        businessType: 'WHOLE',
        publicOrPrivate: 2,
      });
      const first = assertApiSuccess(firstRes, [200, 201]);
      tracker.trackReserveCustomer(first.id, adminAlpha);

      // Duplicate phone must be blocked
      const dupPhoneRes = await adminAlpha.post<Record<string, any>>('/api/v1/crm/reserve-customers', {
        storeId: DEMO_IDS.storePudong,
        clientSurname: uniqueTag('重号客'),
        phone: sharedPhone,
        businessType: 'WHOLE',
        publicOrPrivate: 1,
      });
      if (dupPhoneRes.ok && dupPhoneRes.data?.id) {
        tracker.trackReserveCustomer(dupPhoneRes.data.id, adminAlpha);
      }
      assertApiError(dupPhoneRes, [400, 409]);

      // Exceeding maxPrivateCustomersPerStaff must be blocked
      const excessPrivateRes = await adminAlpha.post<Record<string, any>>('/api/v1/crm/reserve-customers', {
        storeId: DEMO_IDS.storePudong,
        clientSurname: uniqueTag('超额私客'),
        phone: randomMobile(),
        businessType: 'WHOLE',
        publicOrPrivate: 2,
      });
      if (excessPrivateRes.ok && excessPrivateRes.data?.id) {
        tracker.trackReserveCustomer(excessPrivateRes.data.id, adminAlpha);
      }
      assertApiError(excessPrivateRes, [400, 409]);
    });

    it('F9-B2: CRM batch salesman transfer validates BatchTransferCrmSalesmanSchema (empty ids, invalid targetType, invalid/cross-tenant newSalesmanMemberId)', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const emptyIdsRes = await adminAlpha.post('/api/v1/crm/reserve-customers/batch-salesman', {
        targetType: 'RESERVE_CUSTOMER',
        ids: [],
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      });
      assertApiError(emptyIdsRes, 400, 'VALIDATION_ERROR');

      const invalidTargetTypeRes = await adminAlpha.post('/api/v1/crm/reserve-housings/batch-salesman', {
        targetType: 'INVALID_TARGET',
        ids: [EXT_IDS.reserveH1],
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      });
      assertApiError(invalidTargetTypeRes, 400, 'VALIDATION_ERROR');

      const badSalesmanUuidRes = await adminAlpha.post('/api/v1/crm/reserve-housings/batch-salesman', {
        operationId: randomUUID(),
        targetType: 'RESERVE_HOUSING',
        ids: [EXT_IDS.reserveH1],
        newSalesmanMemberId: 'not-a-valid-uuid',
      });
      assertApiError(badSalesmanUuidRes, 400, 'VALIDATION_ERROR');

      const missingSalesmanRes = await adminAlpha.post('/api/v1/crm/reserve-housings/batch-salesman', {
        operationId: randomUUID(),
        targetType: 'RESERVE_HOUSING',
        ids: [EXT_IDS.reserveH1],
        newSalesmanMemberId: '99999999-9999-4999-8999-999999999999',
        newFollowerMemberId: DEMO_IDS.memberAlphaAgent,
      });
      assertApiError(missingSalesmanRes, [400, 404]);

      const crossTenantSalesmanRes = await adminAlpha.post('/api/v1/crm/reserve-customers/batch-salesman', {
        targetType: 'RESERVE_CUSTOMER',
        ids: [EXT_IDS.reserveC1],
        newSalesmanMemberId: DEMO_IDS.memberBetaAdmin,
      });
      assertApiError(crossTenantSalesmanRes, [400, 404]);
    });

    it('F9-B3: cross-tenant RLS prevents adminBeta from reading or batch-transferring Alpha CRM leads', async () => {
      const { client: adminBeta } = await clientFor('adminBeta');

      assertApiError(
        await adminBeta.patch(`/api/v1/crm/reserve-housings/${EXT_IDS.reserveH1}`, {
          ownerSurname: '越权篡改',
        }),
        404,
        'NOT_FOUND',
      );

      assertApiError(
        await adminBeta.patch(`/api/v1/crm/reserve-customers/${EXT_IDS.reserveC1}`, {
          clientSurname: '越权篡改',
        }),
        404,
        'NOT_FOUND',
      );

      const batchCrossRes = await adminBeta.post('/api/v1/crm/reserve-customers/batch-salesman', {
        targetType: 'RESERVE_CUSTOMER',
        ids: [EXT_IDS.reserveC1],
        newSalesmanMemberId: DEMO_IDS.memberBetaAdmin,
      });
      assertApiError(batchCrossRes, 404, 'NOT_FOUND');
    });

    it('F9-B4: missing RESERVE_* batch transfer permission on agentAlpha returns 403 FORBIDDEN', async () => {
      const { client: agentAlpha } = await clientFor('agentAlpha');

      const custRes = await agentAlpha.post('/api/v1/crm/reserve-customers/batch-salesman', {
        targetType: 'RESERVE_CUSTOMER',
        ids: [EXT_IDS.reserveC1],
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      });
      assertApiError(custRes, 403, 'FORBIDDEN');

      const housingRes = await agentAlpha.post('/api/v1/crm/reserve-housings/batch-salesman', {
        targetType: 'RESERVE_HOUSING',
        ids: [EXT_IDS.reserveH1],
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      });
      assertApiError(housingRes, 403, 'FORBIDDEN');
    });

    it('F9-B5: converting a non-approved reserve housing returns 400/409', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const createRes = await adminAlpha.post<Record<string, any>>('/api/v1/crm/reserve-housings', {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PUBLIC',
        propertyAddress: uniqueTag('未审批储备房源'),
        ownerSurname: '赵',
        ownerPhone: randomMobile(),
        expectedPrice: '2600.00',
      });
      const rh = assertApiSuccess(createRes, [200, 201]);
      tracker.trackReserveHousing(rh.id, adminAlpha);

      const convertRes = await adminAlpha.post<Record<string, any>>(`/api/v1/crm/reserve-housings/${rh.id}/convert`, {
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: uniqueTag('DR-CONV'),
        roomNumber: '整套',
        pricingAmount: '2800.00',
      });
      if (convertRes.ok && convertRes.data?.housingId) {
        tracker.trackHousing(convertRes.data.housingId, adminAlpha);
      }
      assertApiError(convertRes, [400, 409]);
    });
  });

  // ==========================================================================
  // F10: 巡房管理 / 维修保洁 / 智能硬件 / 批量核验 / 酒店订单 1:1 补齐 (5 tests)
  // ==========================================================================
  describe('F10: 巡房/维修保洁/智能硬件/批量核验/酒店订单 Boundaries', () => {
    it('F10-B1: patrol rule blocks cross-tenant update/delete (404) and rejects re-completing completed task', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { client: adminBeta } = await clientFor('adminBeta');

      assertApiError(
        await adminBeta.patch(`/api/v1/patrol/rules/${EXT_IDS.patrolRule1}`, {
          ruleName: '跨租户修改巡房规则',
          assigneeName: '越权',
        }),
        404,
        'NOT_FOUND',
      );
      assertApiError(await adminBeta.delete(`/api/v1/patrol/rules/${EXT_IDS.patrolRule1}`), 404, 'NOT_FOUND');

      const taskRes = await adminAlpha.post<Record<string, any>>('/api/v1/patrol/tasks', {
        roomId: DEMO_IDS.roomAlphaWhole1,
        roomAddress: uniqueTag('巡房测试房间'),
        storeId: DEMO_IDS.storePudong,
        inspectorName: '巡房管家',
        scheduledDate: '2026-12-05',
      });
      const task = assertApiSuccess(taskRes, [200, 201]);
      tracker.trackPatrolTask(task.id, adminAlpha);

      assertApiSuccess(
        await adminAlpha.post(`/api/v1/patrol/tasks/${task.id}/complete`, {
          status: 'COMPLETED',
          score: 100,
        }),
        200,
      );

      const secondCompleteRes = await adminAlpha.post(`/api/v1/patrol/tasks/${task.id}/complete`, {
        status: 'COMPLETED',
        score: 95,
      });
      assertApiError(secondCompleteRes, [400, 409]);
    });

    it('F10-B2: work order invalid state transition (PENDING_ACCEPT -> REVISIT) is rejected', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const createWoRes = await adminAlpha.post<Record<string, any>>('/api/v1/work-orders', {
        storeId: DEMO_IDS.storePudong,
        roomId: DEMO_IDS.roomAlphaWhole1,
        kind: 'REPAIR',
        source: 'PC',
        description: uniqueTag('水龙头漏水测试'),
      });
      const wo = assertApiSuccess(createWoRes, [200, 201]);
      tracker.trackWorkOrder(wo.id, adminAlpha);

      const invalidTransRes = await adminAlpha.post(`/api/v1/work-orders/${wo.id}/transition`, {
        nextStatus: 'REVISIT',
        version: wo.version ?? 1,
      });
      assertApiError(invalidTransRes, [400, 409]);
    });

    it('F10-B3: IoT device rejects duplicate serial binding, offline command, and invalid abnormal alert role', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);
      const serialNo = uniqueTag('IOT-SN');

      const createDevRes = await adminAlpha.post<Record<string, any>>('/api/v1/iot/devices', {
        vendorAccountId: EXT_IDS.vendorScienerAlpha,
        storeId: DEMO_IDS.storePudong,
        housingId: housing.id,
        roomId: primaryRoom.id,
        deviceType: 'SMART_LOCK',
        deviceSerialNo: serialNo,
        deviceName: uniqueTag('门锁测试'),
      });
      const device = assertApiSuccess(createDevRes, [200, 201]);
      tracker.trackIotDevice(device.id, adminAlpha);

      // Duplicate serial binding -> 409 CONFLICT
      const dupRes = await adminAlpha.post<Record<string, any>>('/api/v1/iot/devices', {
        vendorAccountId: EXT_IDS.vendorScienerAlpha,
        storeId: DEMO_IDS.storePudong,
        housingId: housing.id,
        roomId: primaryRoom.id,
        deviceType: 'SMART_LOCK',
        deviceSerialNo: serialNo,
        deviceName: '重复序列号设备',
      });
      if (dupRes.ok && dupRes.data?.id) tracker.trackIotDevice(dupRes.data.id, adminAlpha);
      assertApiError(dupRes, [400, 409]);

      // Invalid abnormal alert target role (not in 1|2|3 / BUTLER|IN_SALESMAN|OUT_SALESMAN)
      const invalidRoleRes = await adminAlpha.patch(`/api/v1/iot/devices/${device.id}`, {
        abnormalNotifyRoles: ['INVALID_TARGET_ROLE'],
      });
      assertApiError(invalidRoleRes, 400, 'VALIDATION_ERROR');

      // Command on unbound/non-existent or offline device rejected
      const offlineCmdRes = await adminAlpha.post('/api/v1/iot/devices/99999999-9999-4999-8999-999999999999/commands', {
        commandType: 'UNLOCK',
      });
      assertApiError(offlineCmdRes, [400, 404, 409]);
    });

    it('F10-B4: mandatory property-verify filing gate blocks tenant contract on unverified room', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const rulesRes = await adminAlpha.get<Array<Record<string, any>>>('/api/v1/rules/effective', {
        query: { ruleDomain: 'AUDIT_GATE' },
      });
      const rules = assertApiSuccess(rulesRes, 200);
      const gateRule = rules.find((r) => r.ruleKey === 'contract_gates');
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
        adminAlpha,
      );

      assertApiSuccess(
        await adminAlpha.put(`/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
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

      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      const blockedRes = await adminAlpha.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: uniqueTag('未核验签约'),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(25, 'M', new Date('2026-12-01T00:00:00Z')),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethodCode: 'monthly',
      });
      if (blockedRes.ok && blockedRes.data?.id) {
        tracker.trackContract(blockedRes.data.id, adminAlpha);
      }
      assertApiError(blockedRes, [400, 409]);
    });

    it('F10-B5: hotel order rejects checkOut <= checkIn and invalid transition (RESERVED -> CHECK_OUT)', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      assertApiSuccess(await adminAlpha.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

      const badDatesRes = await adminAlpha.post<Record<string, any>>('/api/v1/hotel-orders', {
        roomId: DEMO_IDS.roomAlphaFocus1,
        roomAddress: uniqueTag('酒店房间'),
        storeId: DEMO_IDS.storeXuhui,
        channelSource: 'DIRECT',
        guestName: '张旅客',
        guestPhone: randomMobile(),
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-08',
        nightlyRate: '220.00',
      });
      if (badDatesRes.ok && badDatesRes.data?.id) tracker.trackHotelOrder(badDatesRes.data.id, adminAlpha);
      assertApiError(badDatesRes, 400, 'VALIDATION_ERROR');

      const validOrderRes = await adminAlpha.post<Record<string, any>>('/api/v1/hotel-orders', {
        roomId: DEMO_IDS.roomAlphaFocus1,
        roomAddress: uniqueTag('酒店房间2'),
        storeId: DEMO_IDS.storeXuhui,
        channelSource: 'DIRECT',
        guestName: '李旅客',
        guestPhone: randomMobile(),
        checkInDate: '2026-12-10',
        checkOutDate: '2026-12-12',
        nightlyRate: '220.00',
      });
      const order = assertApiSuccess(validOrderRes, [200, 201]);
      tracker.trackHotelOrder(order.id, adminAlpha);

      const skipCheckInRes = await adminAlpha.post(`/api/v1/hotel-orders/${order.id}/transition`, {
        action: 'CHECK_OUT',
      });
      assertApiError(skipCheckInRes, [400, 409]);
    });
  });

  // ==========================================================================
  // F11: 租赁补充子菜单 (装修报表, 供应商, 资产管理 & 集中物品工单报表) (5 tests)
  // ==========================================================================
  describe('F11: 装修报表 / 供应商 / 资产管理 / 集中物品工单报表 Boundaries', () => {
    it('F11-B1: decorate-report rejects invalid audit state transition (PENDING_SUBMIT skipping to RECHECK/APPROVED)', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      assertApiSuccess(await adminAlpha.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

      const createRes = await adminAlpha.post<Record<string, any>>('/api/v1/decorate-reports', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: DEMO_IDS.housingAlphaFocus,
        roomId: DEMO_IDS.roomAlphaFocus1,
        businessType: 'CENTRALIZED',
        roomAddress: uniqueTag('集中装修房'),
        decorateStatus: 'NO_DECORATION_PENDING',
        foremanName: '王工长',
        decorateTotalAmount: '8500.00',
        planCount: 1,
      });
      const report = assertApiSuccess(createRes, [200, 201]);
      tracker.trackDecorateReport(report.id, adminAlpha);

      const skipRes = await adminAlpha.post(`/api/v1/decorate-reports/${report.id}/audit`, {
        stage: 'RECHECK',
        decision: 'APPROVE',
        comment: '跳级审核测试',
      });
      assertApiError(skipRes, [400, 409]);
    });

    it('F11-B2: supplier rejects missing required fields and duplicate supplierCode (409 CONFLICT)', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const missingFieldsRes = await adminAlpha.post<Record<string, any>>('/api/v1/suppliers', {
        supplierName: '',
        contactName: '联系人',
        contactPhone: '',
      });
      if (missingFieldsRes.ok && missingFieldsRes.data?.id) tracker.trackSupplier(missingFieldsRes.data.id, adminAlpha);
      assertApiError(missingFieldsRes, 400, 'VALIDATION_ERROR');

      const dupCode = uniqueTag('SUP');
      const firstRes = await adminAlpha.post<Record<string, any>>('/api/v1/suppliers', {
        supplierCode: dupCode,
        supplierName: uniqueTag('测试维修供应商'),
        supplierType: 'REPAIR',
        contactName: '周师傅',
        contactPhone: randomMobile(),
      });
      const first = assertApiSuccess(firstRes, [200, 201]);
      tracker.trackSupplier(first.id, adminAlpha);

      const dupRes = await adminAlpha.post<Record<string, any>>('/api/v1/suppliers', {
        supplierCode: dupCode,
        supplierName: uniqueTag('重复编码供应商'),
        supplierType: 'REPAIR',
        contactName: '吴师傅',
        contactPhone: randomMobile(),
      });
      if (dupRes.ok && dupRes.data?.id) tracker.trackSupplier(dupRes.data.id, adminAlpha);
      assertApiError(dupRes, 409, 'CONFLICT');
    });

    it('F11-B3: assets reject negative quantity/unitPrice (400) and non-existent roomId (400/404)', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      assertApiSuccess(await adminAlpha.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

      const negQtyRes = await adminAlpha.post<Record<string, any>>('/api/v1/assets', {
        storeId: DEMO_IDS.storeXuhui,
        roomId: DEMO_IDS.roomAlphaFocus1,
        assetName: '空调',
        categoryCode: 'appliance',
        quantity: -2,
        unitPrice: '-100.00',
      });
      if (negQtyRes.ok && negQtyRes.data?.id) tracker.trackAsset(negQtyRes.data.id, adminAlpha);
      assertApiError(negQtyRes, 400, 'VALIDATION_ERROR');

      const missingRoomRes = await adminAlpha.post<Record<string, any>>('/api/v1/assets', {
        storeId: DEMO_IDS.storeXuhui,
        roomId: '99999999-9999-4999-8999-999999999999',
        assetName: '冰箱',
        categoryCode: 'appliance',
        quantity: 1,
        unitPrice: '1500.00',
      });
      if (missingRoomRes.ok && missingRoomRes.data?.id) tracker.trackAsset(missingRoomRes.data.id, adminAlpha);
      assertApiError(missingRoomRes, [400, 404]);
    });

    it('F11-B4: goods-work-orders reject non-centralized (WHOLE) room and invalid operationType', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      assertApiSuccess(await adminAlpha.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

      const wholeRoomRes = await adminAlpha.post<Record<string, any>>('/api/v1/goods-work-orders', {
        storeId: DEMO_IDS.storePudong,
        housingId: DEMO_IDS.housingAlphaWhole,
        roomId: DEMO_IDS.roomAlphaWhole1,
        roomAddress: '整租房间不允许集中物品工单',
        operationType: 'ADD_ITEM',
        channelSource: 'NEW_PURCHASE',
        itemName: '洗衣机',
        quantity: 1,
        unitPrice: '1200.00',
      });
      if (wholeRoomRes.ok && wholeRoomRes.data?.id) tracker.trackGoodsWorkOrder(wholeRoomRes.data.id, adminAlpha);
      assertApiError(wholeRoomRes, [400, 409]);

      const invalidOpRes = await adminAlpha.post<Record<string, any>>('/api/v1/goods-work-orders', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: DEMO_IDS.housingAlphaFocus,
        roomId: DEMO_IDS.roomAlphaFocus1,
        roomAddress: '集中房间',
        operationType: 'INVALID_OP',
        channelSource: 'NEW_PURCHASE',
        itemName: '书桌',
        quantity: 1,
      });
      if (invalidOpRes.ok && invalidOpRes.data?.id) tracker.trackGoodsWorkOrder(invalidOpRes.data.id, adminAlpha);
      assertApiError(invalidOpRes, 400, 'VALIDATION_ERROR');
    });

    it('F11-B5: enforces cross-tenant RLS (404) and RBAC 403 across decorate-reports, suppliers, assets, and goods-work-orders', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      assertApiSuccess(await adminAlpha.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
      const { client: adminBeta } = await clientFor('adminBeta');
      const { client: agentAlpha } = await clientFor('agentAlpha');

      const rep = assertApiSuccess(
        await adminAlpha.post<Record<string, any>>('/api/v1/decorate-reports', {
          storeId: DEMO_IDS.storeXuhui,
          housingId: DEMO_IDS.housingAlphaFocus,
          roomId: DEMO_IDS.roomAlphaFocus1,
          businessType: 'CENTRALIZED',
          roomAddress: uniqueTag('RLS装修'),
        }),
        [200, 201],
      );
      tracker.trackDecorateReport(rep.id, adminAlpha);

      const sup = assertApiSuccess(
        await adminAlpha.post<Record<string, any>>('/api/v1/suppliers', {
          supplierCode: uniqueTag('RLSSUP'),
          supplierName: uniqueTag('RLS供应商'),
          supplierType: 'REPAIR',
          contactName: '孙师傅',
          contactPhone: randomMobile(),
        }),
        [200, 201],
      );
      tracker.trackSupplier(sup.id, adminAlpha);

      const asset = assertApiSuccess(
        await adminAlpha.post<Record<string, any>>('/api/v1/assets', {
          storeId: DEMO_IDS.storeXuhui,
          roomId: DEMO_IDS.roomAlphaFocus1,
          assetName: uniqueTag('RLS资产'),
          categoryCode: 'appliance',
          quantity: 1,
          unitPrice: '500.00',
        }),
        [200, 201],
      );
      tracker.trackAsset(asset.id, adminAlpha);

      const gwo = assertApiSuccess(
        await adminAlpha.post<Record<string, any>>('/api/v1/goods-work-orders', {
          storeId: DEMO_IDS.storeXuhui,
          housingId: DEMO_IDS.housingAlphaFocus,
          roomId: DEMO_IDS.roomAlphaFocus1,
          roomAddress: uniqueTag('RLS物品工单'),
          operationType: 'ADD_ITEM',
          channelSource: 'NEW_PURCHASE',
          itemName: '床头柜',
          quantity: 1,
          unitPrice: '300.00',
        }),
        [200, 201],
      );
      tracker.trackGoodsWorkOrder(gwo.id, adminAlpha);

      // Cross-tenant RLS (404)
      assertApiError(await adminBeta.get(`/api/v1/decorate-reports/${rep.id}`), 404, 'NOT_FOUND');
      assertApiError(await adminBeta.delete(`/api/v1/suppliers/${sup.id}`), 404, 'NOT_FOUND');
      assertApiError(await adminBeta.delete(`/api/v1/assets/${asset.id}`), 404, 'NOT_FOUND');
      assertApiError(await adminBeta.delete(`/api/v1/goods-work-orders/${gwo.id}`), 404, 'NOT_FOUND');

      // RBAC 403 for restricted agentAlpha
      assertApiError(
        await agentAlpha.post(`/api/v1/decorate-reports/${rep.id}/audit`, { stage: 'SUBMIT', decision: 'APPROVE' }),
        403,
        'FORBIDDEN',
      );
      const agentSupRes = await agentAlpha.post<Record<string, any>>('/api/v1/suppliers', {
        supplierName: '无权新建供应商',
        contactName: '无权',
        contactPhone: randomMobile(),
      });
      if (agentSupRes.ok && agentSupRes.data?.id) tracker.trackSupplier(agentSupRes.data.id, adminAlpha);
      assertApiError(agentSupRes, 403, 'FORBIDDEN');
      assertApiError(await agentAlpha.delete(`/api/v1/assets/${asset.id}`), 403, 'FORBIDDEN');
      const agentGwoRes = await agentAlpha.post<Record<string, any>>('/api/v1/goods-work-orders', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: DEMO_IDS.housingAlphaFocus,
        roomId: DEMO_IDS.roomAlphaFocus1,
        roomAddress: '无权物品工单',
        operationType: 'ADD_ITEM',
        channelSource: 'NEW_PURCHASE',
        itemName: '椅子',
        quantity: 1,
      });
      if (agentGwoRes.ok && agentGwoRes.data?.id) tracker.trackGoodsWorkOrder(agentGwoRes.data.id, adminAlpha);
      assertApiError(agentGwoRes, 403, 'FORBIDDEN');
    });
  });
});

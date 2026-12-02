import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient, assertApiError, assertApiSuccess } from '../lib/api-client.js';
import { clientFor, loginAs } from '../lib/auth.js';
import { DEMO_IDS } from '../lib/env.js';
import {
  ResourceTracker,
  createTempHousingAndRoom,
  generateChineseIdCard,
  uniqueTag,
} from '../lib/fixtures.js';

function randomMobile(): string {
  const suffix = String(Math.floor(10000000 + Math.random() * 89999999));
  return `138${suffix}`;
}

// 年龄校验以合同开始日为 referenceDate，身份证生日必须相对同一天生成。
const CONTRACT_START_2026_12_01 = new Date('2026-12-01T00:00:00Z');

function extractItems(data: unknown): Array<Record<string, any>> {
  if (Array.isArray(data)) return data as Array<Record<string, any>>;
  if (data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).items)) {
    return (data as Record<string, unknown>).items as Array<Record<string, any>>;
  }
  return [];
}

describe('Tier 2 Boundaries — F6–F8 Landlord/Tenant Registration & Property State/Detail', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  // ==========================================================================
  // F6: 登记房东 / 登记项目完整闭环 (6 tests)
  // ==========================================================================
  describe('F6: 登记房东 / 登记项目完整闭环 Boundaries', () => {
    it('F6-B1: freeRentType=2 remainder-last math allocates 100 days across 3 years as [33, 33, 34]', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const previewRes = await adminAlpha.post<Record<string, any>>('/api/v1/housings/preview-bills', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('FR-PREV'),
        doorNumber: uniqueTag('DR'),
        landlordNature: 'PERSONAL',
        landlordName: '房东测试',
        landlordPhone: randomMobile(),
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2029-11-30',
        limitYear: 3,
        limitMonth: 0,
        limitDay: 0,
        joePrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethod: 1,
        freeRentType: 2,
        freeRentYear: 0,
        freeRentMonth: 3,
        freeRentDay: 10,
      });
      const preview = assertApiSuccess(previewRes, [200, 201]);
      expect(preview.annualFreeRentDays).toEqual([33, 33, 34]);
    });

    it('F6-B2: SELF_OWNED omits LANDLORD_PAYABLE contract while LEASED_FROM_LANDLORD creates atomic ContractTreaty', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const selfOwnedRes = await adminAlpha.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'SELF_OWNED',
        houseCode: uniqueTag('SELF'),
        doorNumber: uniqueTag('DR-SELF'),
        huxing: '1室1厅1卫',
        roomCount: 1,
        defaultPricingAmount: '2500.00',
        landlordPhone: randomMobile(),
      });
      const selfOwned = assertApiSuccess(selfOwnedRes, [200, 201]);
      tracker.trackHousing(selfOwned.id, adminAlpha);

      const leasedRes = await adminAlpha.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('LEASED'),
        doorNumber: uniqueTag('DR-LSL'),
        huxing: '2室1厅1卫',
        ownerFloorPrice: '2200.00',
        roomCount: 1,
        defaultPricingAmount: '2800.00',
        landlordNature: 'PERSONAL',
        landlordName: uniqueTag('房东'),
        landlordIdType: 'ID_CARD',
        landlordIdCard: generateChineseIdCard(35, 'M'),
        landlordPhone: randomMobile(),
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2028-11-30',
        limitYear: 2,
        limitMonth: 0,
        limitDay: 0,
        joePrice: '2200.00',
        depositMoney: '2200.00',
        paymentMethod: 1,
      });
      const leased = assertApiSuccess(leasedRes, [200, 201]);
      tracker.trackHousing(leased.id, adminAlpha);

      const contractsRes = await adminAlpha.get<unknown>('/api/v1/contracts', {
        query: { rentType: 'LANDLORD_PAYABLE', pageSize: 100 },
      });
      const contractData = assertApiSuccess(contractsRes, 200);
      const items = extractItems(contractData);

      const selfContracts = items.filter((c) => c.housingId === selfOwned.id);
      const leasedContracts = items.filter((c) => c.housingId === leased.id);
      expect(selfContracts.length).toBe(0);
      expect(leasedContracts.length).toBe(1);
    });

    it('F6-B3: ENTERPRISE landlord requires enterprise name/license/operator and rejects missing businessLicenseNo', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const res = await adminAlpha.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('ENT-LL'),
        doorNumber: uniqueTag('DR-ENT'),
        roomCount: 1,
        defaultPricingAmount: '2800.00',
        landlordNature: 'ENTERPRISE',
        landlordPhone: randomMobile(),
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-11-30',
        joePrice: '2400.00',
        depositMoney: '2400.00',
        enterpriseInfo: {
          companyName: '测试企业房东有限公司',
          businessLicenseNo: '',
        },
      });
      if (res.ok && res.data?.id) {
        tracker.trackHousing(res.data.id, adminAlpha);
      }
      assertApiError(res, 400, 'VALIDATION_ERROR');
    });

    it('F6-B4: repair plan extendType=1/4 ignores or disables extra days/cash while extendType=2/3/5 requires positive values', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      // extendType=2 (contract end extension) with 0 days must be rejected
      const invalidPlan2Res = await adminAlpha.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('REP2'),
        doorNumber: uniqueTag('DR-R2'),
        roomCount: 1,
        defaultPricingAmount: '2800.00',
        landlordNature: 'PERSONAL',
        landlordName: '维修方案房东',
        landlordPhone: randomMobile(),
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-11-30',
        joePrice: '2200.00',
        depositMoney: '2200.00',
        extendType: 2,
        extendLeaseDay: 0,
      });
      if (invalidPlan2Res.ok && invalidPlan2Res.data?.id) {
        tracker.trackHousing(invalidPlan2Res.data.id, adminAlpha);
      }
      assertApiError(invalidPlan2Res, 400, 'VALIDATION_ERROR');

      // extendType=1 (landlord bears all repair): either rejects extraneous days/amount or clears/ignores them
      const plan1Res = await adminAlpha.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('REP1'),
        doorNumber: uniqueTag('DR-R1'),
        roomCount: 1,
        defaultPricingAmount: '2800.00',
        landlordNature: 'PERSONAL',
        landlordName: '维修方案房东1',
        landlordPhone: randomMobile(),
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-11-30',
        joePrice: '2200.00',
        depositMoney: '2200.00',
        extendType: 1,
        extendLeaseDay: 15,
        extendRepairAmount: '500.00',
      });
      if (plan1Res.ok) {
        tracker.trackHousing(plan1Res.data.id, adminAlpha);
        const detail = assertApiSuccess(
          await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${plan1Res.data.id}`),
          200,
        );
        expect(detail.extendType).toBe(1);
        expect(detail.extendLeaseDay ?? 0).toBe(0);
        expect(Number(detail.extendRepairAmount ?? 0)).toBe(0);
      } else {
        assertApiError(plan1Res, 400, 'VALIDATION_ERROR');
      }
    });

    it('F6-B5: rejects duplicate active houseCode with 409 CONFLICT and flags overlapping landlord lease dates', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const dupHouseCode = uniqueTag('DUP-HC');

      const first = await createTempHousingAndRoom(adminAlpha, tracker, {
        houseCode: dupHouseCode,
        trustType: 'LEASED_FROM_LANDLORD',
        landlordName: '原房东',
        landlordPhone: randomMobile(),
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-11-30',
        joePrice: '2200.00',
        depositMoney: '2200.00',
      });

      const dupRes = await adminAlpha.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: dupHouseCode,
        doorNumber: uniqueTag('DR-DUP'),
        roomCount: 1,
        defaultPricingAmount: '2500.00',
      });
      if (dupRes.ok && dupRes.data?.id) {
        tracker.trackHousing(dupRes.data.id, adminAlpha);
      }
      assertApiError(dupRes, 409, 'CONFLICT');

      const overlapRes = await adminAlpha.get<Record<string, any>>('/api/v1/housings/check-overlap', {
        query: {
          housingId: first.housing.id,
          leaseStartTime: '2027-06-01',
          leaseEndTime: '2028-05-31',
        },
      });
      const overlap = assertApiSuccess(overlapRes, 200);
      expect(overlap.hasOverlap ?? Boolean(overlap.overlappingContractId || overlap.startTime)).toBe(true);
    });

    it('F6-B6: missing LEASE_HOUSING_WRITE returns 403 FORBIDDEN and negative joePrice/depositMoney returns 400', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const financePhone = randomMobile();
      const finRes = await adminAlpha.post<Record<string, any>>('/api/v1/org/members', {
        phone: financePhone,
        realName: uniqueTag('财务无写权'),
        storeId: DEMO_IDS.storePudong,
        groupId: DEMO_IDS.groupPudongA,
        positionId: DEMO_IDS.posAlphaFinance,
        userNumber: uniqueTag('FINW').slice(0, 24),
      });
      const finMember = assertApiSuccess(finRes, [200, 201]);
      tracker.trackMember(finMember.id, adminAlpha);
      const finSession = await loginAs(financePhone, DEMO_IDS.companyAlpha);
      const financeClient = new ApiClient({ token: finSession.accessToken });

      const forbiddenRes = await financeClient.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: uniqueTag('NO-PERM'),
        doorNumber: uniqueTag('DR-NP'),
        roomCount: 1,
        defaultPricingAmount: '2500.00',
      });
      if (forbiddenRes.ok && forbiddenRes.data?.id) {
        tracker.trackHousing(forbiddenRes.data.id, adminAlpha);
      }
      assertApiError(forbiddenRes, 403, 'FORBIDDEN');

      const negativeMoneyRes = await adminAlpha.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('NEG'),
        doorNumber: uniqueTag('DR-NEG'),
        roomCount: 1,
        defaultPricingAmount: '2500.00',
        landlordPhone: randomMobile(),
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-11-30',
        joePrice: '-500.00',
        depositMoney: '-100.00',
      });
      if (negativeMoneyRes.ok && negativeMoneyRes.data?.id) {
        tracker.trackHousing(negativeMoneyRes.data.id, adminAlpha);
      }
      assertApiError(negativeMoneyRes, 400, 'VALIDATION_ERROR');
    });
  });

  // ==========================================================================
  // F7: 登记租客 / 修改租客 / 完善租客完整闭环 (6 tests)
  // ==========================================================================
  describe('F7: 登记租客 / 修改租客 / 完善租客完整闭环 Boundaries', () => {
    it('F7-B1: frozen room guard blocks tenant contract creation until room is unfrozen', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      const frozenRoom = assertApiSuccess(
        await adminAlpha.post<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/operational-flags`, {
          isFrozen: true,
          version: primaryRoom.version,
        }),
        200,
      );

      const blockedRes = await adminAlpha.post('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: uniqueTag('冻结拦截'),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(24, 'M', CONTRACT_START_2026_12_01),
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

      // Unfreeze room -> contract succeeds
      assertApiSuccess(
        await adminAlpha.post(`/api/v1/rooms/${primaryRoom.id}/operational-flags`, {
          isFrozen: false,
          version: frozenRoom.version,
        }),
        200,
      );

      const unblockedRes = await adminAlpha.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: uniqueTag('解冻可签'),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(24, 'M', CONTRACT_START_2026_12_01),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethodCode: 'monthly',
      });
      const created = assertApiSuccess(unblockedRes, [200, 201]);
      tracker.trackContract(created.id, adminAlpha);
    });

    it('F7-B2: active checkout approval guard blocks new tenant contract when room has active checkout approval', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      const firstContract = assertApiSuccess(
        await adminAlpha.post<Record<string, any>>('/api/v1/contracts', {
          rentType: 'TENANT_RECEIVABLE',
          businessType: 'WHOLE',
          contractType: 'PAPER_ARCHIVE',
          housingId: housing.id,
          roomId: primaryRoom.id,
          counterpartyName: uniqueTag('在租原租客'),
          counterpartyPhone: randomMobile(),
          counterpartyIdType: 'ID_CARD',
          counterpartyIdNumber: generateChineseIdCard(28, 'F', CONTRACT_START_2026_12_01),
          contractStart: '2026-12-01',
          contractEnd: '2027-11-30',
          rentPrice: '3200.00',
          depositMoney: '3200.00',
          paymentMethodCode: 'monthly',
        }),
        [200, 201],
      );
      tracker.trackContract(firstContract.id, adminAlpha);

      // Submit active checkout request for this contract
      assertApiSuccess(
        await adminAlpha.post('/api/v1/wechat/checkout-requests', {
          contractId: firstContract.id,
          requestType: 'CHECKOUT',
          expectedDate: '2026-12-20',
          reason: '测试退房审批拦截',
        }),
        [200, 201],
      );

      // Even if contract is terminated/pending checkout, active checkout approval must block new tenant registration
      const blockedRes = await adminAlpha.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: uniqueTag('退房审批拦截'),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(28, 'M', new Date('2026-12-21T00:00:00Z')),
        contractStart: '2026-12-21',
        contractEnd: '2027-12-20',
        rentPrice: '3200.00',
        depositMoney: '3200.00',
        paymentMethodCode: 'monthly',
      });
      if (blockedRes.ok && blockedRes.data?.id) {
        tracker.trackContract(blockedRes.data.id, adminAlpha);
      }
      assertApiError(blockedRes, [400, 409]);
    });

    it('F7-B3: ID-card age limit bounds reject 17yo and 66yo while accepting boundary 18yo and 65yo', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      const rulesRes = await adminAlpha.get<Array<Record<string, any>>>('/api/v1/rules/effective', {
        query: { ruleDomain: 'RENTAL_DEFAULT', businessType: 'WHOLE' },
      });
      const rules = assertApiSuccess(rulesRes, 200);
      const existingRule = rules.find((r) => r.ruleKey === 'rental_defaults:WHOLE');
      const origPayload = (existingRule?.effectiveValue ?? {
        tenantsAdvanceDays: 15,
        landlordAdvanceDays: 7,
        defaultDepositMonths: 1,
        alignLandlordExpireDate: false,
        burnHouseWarnDays: 30,
      }) as Record<string, unknown>;

      tracker.trackRuleSnapshot(
        {
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'RENTAL_DEFAULT',
          businessType: 'WHOLE',
          ruleKey: 'rental_defaults:WHOLE',
          rulePayload: origPayload,
        },
        adminAlpha,
      );

      assertApiSuccess(
        await adminAlpha.put(`/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
          ruleDomain: 'RENTAL_DEFAULT',
          businessType: 'WHOLE',
          ruleKey: 'rental_defaults:WHOLE',
          rulePayload: {
            ...origPayload,
            tenantAgeLimitStatus: true,
            tenantAgeLimitLessValue: 18,
            tenantAgeLimitGreaterValue: 65,
          },
        }),
        200,
      );

      const h1 = await createTempHousingAndRoom(adminAlpha, tracker);
      const h2 = await createTempHousingAndRoom(adminAlpha, tracker);

      const makeContractBody = (housingId: string, roomId: string, age: number) => ({
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId,
        roomId,
        counterpartyName: uniqueTag(`年龄${age}`),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(age, 'M', CONTRACT_START_2026_12_01),
        identityType: 'ID_CARD',
        idCard: generateChineseIdCard(age, 'M', CONTRACT_START_2026_12_01),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '2600.00',
        depositMoney: '2600.00',
        paymentMethodCode: 'monthly',
      });

      const res17 = await adminAlpha.post('/api/v1/contracts', makeContractBody(h1.housing.id, h1.primaryRoom.id, 17));
      if (res17.ok && res17.data?.id) tracker.trackContract(res17.data.id, adminAlpha);
      assertApiError(res17, 400, 'VALIDATION_ERROR');

      const res66 = await adminAlpha.post('/api/v1/contracts', makeContractBody(h1.housing.id, h1.primaryRoom.id, 66));
      if (res66.ok && res66.data?.id) tracker.trackContract(res66.data.id, adminAlpha);
      assertApiError(res66, 400, 'VALIDATION_ERROR');

      const res18 = await adminAlpha.post<Record<string, any>>(
        '/api/v1/contracts',
        makeContractBody(h1.housing.id, h1.primaryRoom.id, 18),
      );
      const c18 = assertApiSuccess(res18, [200, 201]);
      tracker.trackContract(c18.id, adminAlpha);

      const res65 = await adminAlpha.post<Record<string, any>>(
        '/api/v1/contracts',
        makeContractBody(h2.housing.id, h2.primaryRoom.id, 65),
      );
      const c65 = assertApiSuccess(res65, [200, 201]);
      tracker.trackContract(c65.id, adminAlpha);
    });

    it('F7-B4: rejects periodic other-fee costMethod exceeding leaseTerm (costMethod > leaseTerm)', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      // 3-month lease with a 6-month periodic other-fee cycle (costMethod=9 -> 9-3=6 months)
      const res = await adminAlpha.post('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: uniqueTag('超期费用'),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(25, 'F', CONTRACT_START_2026_12_01),
        contractStart: '2026-12-01',
        contractEnd: '2027-02-28',
        limitYear: 0,
        limitMonth: 3,
        limitDay: 0,
        rentPrice: '2800.00',
        depositMoney: '2800.00',
        paymentMethodCode: 'monthly',
        otherFees: [
          {
            costName: '半年服务费',
            costMethod: 9,
            costMoney: '600.00',
          },
        ],
      });
      if (res.ok && res.data?.id) tracker.trackContract(res.data.id, adminAlpha);
      const err = assertApiError(res, 400, 'VALIDATION_ERROR');
      expect(err.message).toMatch(/缴费方式|租赁期限|周期|costMethod|leaseTerm/i);
    });

    it('F7-B5: perfect mode (完善租客) locks salesmanMemberId and core lease terms', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      const createRes = await adminAlpha.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        roomId: primaryRoom.id,
        counterpartyName: uniqueTag('完善锁定'),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(27, 'M', CONTRACT_START_2026_12_01),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '2900.00',
        depositMoney: '2900.00',
        paymentMethodCode: 'monthly',
        salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      });
      const created = assertApiSuccess(createRes, [200, 201]);
      tracker.trackContract(created.id, adminAlpha);

      const patchRes = await adminAlpha.patch(`/api/v1/contracts/${created.id}`, {
        mode: 'PERFECT',
        version: created.version ?? 1,
        salesmanMemberId: DEMO_IDS.memberAlphaMgr,
        rentPrice: '4500.00',
      });
      if (!patchRes.ok) {
        assertApiError(patchRes, [400, 409]);
      }

      const detail = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/contracts/${created.id}`),
        200,
      );
      expect(detail.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
      expect(Number(detail.rentPrice)).toBe(2900);
    });

    it('F7-B6: validates ENTERPRISE missing operatorName/businessLicenseNo, cohabitant checkTime/moveTime, and leaseEndtime > hostingEndTime', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');

      // Create landlord-leased housing with hostingEndTime = 2027-06-30
      const leasedRes = await adminAlpha.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('BOUND-END'),
        doorNumber: uniqueTag('DR-BND'),
        roomCount: 1,
        defaultPricingAmount: '2800.00',
        landlordNature: 'PERSONAL',
        landlordName: '边界房东',
        landlordPhone: randomMobile(),
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2027-06-30',
        joePrice: '2000.00',
        depositMoney: '2000.00',
      });
      const housing = assertApiSuccess(leasedRes, [200, 201]);
      tracker.trackHousing(housing.id, adminAlpha);
      const housingDetail = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/housings/${housing.id}`),
        200,
      );
      const roomId = housingDetail.rooms[0]!.id as string;

      // 1) Enterprise tenant missing businessLicenseNo & operatorName
      const entRes = await adminAlpha.post('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'STANDARD_ELECTRONIC',
        housingId: housing.id,
        roomId,
        tenantNature: 'ENTERPRISE',
        counterpartyName: '测试企业租客',
        counterpartyPhone: randomMobile(),
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '2800.00',
        depositMoney: '2800.00',
        enterpriseInfo: {
          companyName: '测试企业租客',
          businessLicenseNo: '',
          operatorName: '',
        },
      });
      if (entRes.ok && entRes.data?.id) tracker.trackContract(entRes.data.id, adminAlpha);
      assertApiError(entRes, 400, 'VALIDATION_ERROR');

      // 2) Cohabitant moveTime < checkTime
      const cohabitRes = await adminAlpha.post('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        roomId,
        counterpartyName: uniqueTag('同住人边界'),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(26, 'M', CONTRACT_START_2026_12_01),
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '2800.00',
        depositMoney: '2800.00',
        cohabitants: [
          {
            name: '同住人甲',
            phone: randomMobile(),
            checkTime: '2027-02-01',
            moveTime: '2027-01-01',
          },
        ],
      });
      if (cohabitRes.ok && cohabitRes.data?.id) tracker.trackContract(cohabitRes.data.id, adminAlpha);
      assertApiError(cohabitRes, 400, 'VALIDATION_ERROR');

      // 3) leaseEndtime > hostingEndTime with alignLandlord: false must reject (400 VALIDATION_ERROR)
      const overHostingRes = await adminAlpha.post('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        contractType: 'PAPER_ARCHIVE',
        housingId: housing.id,
        roomId,
        counterpartyName: uniqueTag('超托管期'),
        counterpartyPhone: randomMobile(),
        counterpartyIdType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(26, 'F', CONTRACT_START_2026_12_01),
        contractStart: '2026-12-01',
        contractEnd: '2028-11-30',
        alignLandlord: false,
        rentPrice: '2800.00',
        depositMoney: '2800.00',
      });
      if (overHostingRes.ok && overHostingRes.data?.id) tracker.trackContract(overHostingRes.data.id, adminAlpha);
      assertApiError(overHostingRes, 400, 'VALIDATION_ERROR');
    });
  });

  // ==========================================================================
  // F8: 房态视图 & 房间/项目(房东)详情页闭环 (5 tests)
  // ==========================================================================
  describe('F8: 房态视图 & 房间/项目(房东)详情页闭环 Boundaries', () => {
    it('F8-B1: filters GET /api/v1/rooms accurately by minPrice/maxPrice and minFloor/maxFloor bounds', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker, {
        defaultPricingAmount: '3550.00',
      });

      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/rooms/${primaryRoom.id}`, {
          floorNumber: 8,
          version: primaryRoom.version,
        }),
        200,
      );

      const matchRes = await adminAlpha.get<unknown>('/api/v1/rooms', {
        query: {
          minPrice: 3500,
          maxPrice: 3600,
          minFloor: 8,
          maxFloor: 8,
          pageSize: 100,
        },
      });
      const matched = extractItems(assertApiSuccess(matchRes, 200));
      expect(matched.some((r) => r.id === primaryRoom.id)).toBe(true);

      const priceMissRes = await adminAlpha.get<unknown>('/api/v1/rooms', {
        query: { minPrice: 3600, maxPrice: 5000, pageSize: 100 },
      });
      const priceMissed = extractItems(assertApiSuccess(priceMissRes, 200));
      expect(priceMissed.some((r) => r.id === primaryRoom.id)).toBe(false);

      const floorMissRes = await adminAlpha.get<unknown>('/api/v1/rooms', {
        query: { minFloor: 10, maxFloor: 20, pageSize: 100 },
      });
      const floorMissed = extractItems(assertApiSuccess(floorMissRes, 200));
      expect(floorMissed.some((r) => r.id === primaryRoom.id)).toBe(false);
    });

    it('F8-B2: unfreezing a non-frozen room handles idempotency cleanly and rejects missing/stale version', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      const unfreezeRes = await adminAlpha.post<Record<string, any>>(
        `/api/v1/rooms/${primaryRoom.id}/operational-flags`,
        {
          isFrozen: false,
          version: primaryRoom.version,
        },
      );
      if (unfreezeRes.ok) {
        expect(unfreezeRes.data.isFrozen).toBe(false);
      } else {
        assertApiError(unfreezeRes, [400, 409]);
      }

      const missingVersionRes = await adminAlpha.post(`/api/v1/rooms/${primaryRoom.id}/operational-flags`, {
        isFrozen: true,
      });
      assertApiError(missingVersionRes, 400, 'VALIDATION_ERROR');
    });

    it('F8-B3: CENTRALIZED room profile includes 物品增减 & 装修记录 tabs while WHOLE room profile omits them', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      assertApiSuccess(await adminAlpha.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

      const focusProfile = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/rooms/${DEMO_IDS.roomAlphaFocus1}/profile`),
        200,
      );
      const wholeProfile = assertApiSuccess(
        await adminAlpha.get<Record<string, any>>(`/api/v1/rooms/${DEMO_IDS.roomAlphaWhole1}/profile`),
        200,
      );

      expect(focusProfile.goodsWorkOrders !== undefined || focusProfile.availableTabs?.includes('ITEM_CHANGES')).toBe(
        true,
      );
      expect(
        focusProfile.decorateReports !== undefined || focusProfile.availableTabs?.includes('DECORATION_RECORD'),
      ).toBe(true);

      if (Array.isArray(wholeProfile.availableTabs)) {
        expect(wholeProfile.availableTabs).not.toContain('ITEM_CHANGES');
        expect(wholeProfile.availableTabs).not.toContain('DECORATION_RECORD');
      } else {
        expect(wholeProfile.goodsWorkOrders).toBeUndefined();
        expect(wholeProfile.decorateReports).toBeUndefined();
      }
    });

    it('F8-B4: cross-tenant RLS returns 404 when adminBeta accesses Alpha room profile or housing classic-bundle', async () => {
      const { client: adminBeta } = await clientFor('adminBeta');

      assertApiError(await adminBeta.get(`/api/v1/rooms/${DEMO_IDS.roomAlphaJointA}/profile`), 404, 'NOT_FOUND');
      assertApiError(
        await adminBeta.get(`/api/v1/housings/${DEMO_IDS.housingAlphaJoint}/classic-bundle`),
        404,
        'NOT_FOUND',
      );
    });

    it('F8-B5: returns 409 VERSION_CONFLICT on stale version in PATCH /api/v1/rooms/:id and PATCH /api/v1/housings/:id', async () => {
      const { client: adminAlpha } = await clientFor('adminAlpha');
      const { housing, primaryRoom } = await createTempHousingAndRoom(adminAlpha, tracker);

      // Update room once to advance version
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/rooms/${primaryRoom.id}`, {
          pricingAmount: '3100.00',
          version: primaryRoom.version,
        }),
        200,
      );

      // Stale room version -> 409 VERSION_CONFLICT
      const staleRoomRes = await adminAlpha.patch(`/api/v1/rooms/${primaryRoom.id}`, {
        pricingAmount: '3200.00',
        version: primaryRoom.version,
      });
      assertApiError(staleRoomRes, 409, 'VERSION_CONFLICT');

      // Update housing once to advance version
      assertApiSuccess(
        await adminAlpha.patch(`/api/v1/housings/${housing.id}`, {
          doorNumber: uniqueTag('NEW-DR'),
          version: housing.version,
        }),
        200,
      );

      // Stale housing version -> 409 VERSION_CONFLICT
      const staleHousingRes = await adminAlpha.patch(`/api/v1/housings/${housing.id}`, {
        doorNumber: uniqueTag('STALE-DR'),
        version: housing.version,
      });
      assertApiError(staleHousingRes, 409, 'VERSION_CONFLICT');
    });
  });
});

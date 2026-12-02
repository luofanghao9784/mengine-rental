import { afterEach, describe, expect, it } from 'vitest';
import { assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { signThroughAfterAudit } from '../lib/contract-activation.js';
import { DEMO_IDS } from '../lib/env.js';
import {
  ResourceTracker,
  createTempHousingAndRoom,
  generateChineseIdCard,
  uniqueTag,
} from '../lib/fixtures.js';

function randomMobile(): string {
  return `136${String(Math.floor(10000000 + Math.random() * 89999999))}`;
}

describe('Tier 1 — F6: Landlord & Centralized Project Registration Lifecycle (6 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F6-01: registers WHOLE LEASED_FROM_LANDLORD housing + room + LANDLORD_PAYABLE contract + delivery/bank/remarks', async () => {
    const { client } = await clientFor('adminAlpha');
    const houseCode = uniqueTag('F6W');
    const landlordName = `整租房东_${uniqueTag('LD')}`;

    const res = await client.post<Record<string, any>>('/api/v1/housings', {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      trustType: 'LEASED_FROM_LANDLORD',
      houseCode,
      building: 'A幢',
      unitName: '1单元',
      doorNumber: uniqueTag('801'),
      floorNumber: 8,
      totalFloors: 18,
      hasElevator: true,
      insideAreaSqm: '88.50',
      bedroomCount: 2,
      livingRoomCount: 1,
      kitchenCount: 1,
      bathroomCount: 1,
      huxing: '2室1厅1卫',
      roomCount: 1,
      defaultPricingAmount: '3600.00',
      ownerFloorPrice: '2800.00',
      landlordNature: 'PERSONAL',
      contractType: 'ENTRUST_MANAGED',
      landlordName,
      landlordIdType: 'ID_CARD',
      landlordIdCard: generateChineseIdCard(42, 'M'),
      contactType: 'MOBILE',
      landlordPhone: randomMobile(),
      payeeAccount: {
        transferAccounts: landlordName,
        accountNumber: '6222021001112228888',
        transferBank: '招商银行上海张江支行',
      },
      salesmanMemberId: DEMO_IDS.memberAlphaMgr,
      helperMemberId: DEMO_IDS.memberAlphaAgent,
      hostingStartTime: '2026-11-01',
      hostingEndTime: '2028-10-31',
      limitYear: 2,
      limitMonth: 0,
      limitDay: 0,
      joePrice: '2800.00',
      priceUnit: 'PER_MONTH',
      depositMoney: '2800.00',
      paymentMethod: 3,
      beforePostpone: 'ADVANCE',
      advanceDay: 5,
      freeRentType: 0,
      addType: 0,
      extendType: 1,
      deliveryItems: [
        { itemKey: 'water_meter', itemLabel: '水表底数', readingValue: '102.5' },
        { itemKey: 'electric_meter', itemLabel: '电表底数', readingValue: '2450.0' },
      ],
      utilityCardNumbers: {
        waterCardNo: 'WC-889901',
        electricCardNo: 'EC-889902',
        gasCardNo: 'GC-889903',
      },
      contractRemark: '合同备注：全屋家电齐全',
      internalRemark: '内部备注：业主直签优先打款',
    });
    const created = assertApiSuccess(res, [200, 201]);
    tracker.trackHousing(created.id, client);

    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    expect(hDetail.houseCode).toBe(houseCode);
    expect(hDetail.rooms.length).toBe(1);
    expect(hDetail.salesmanMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(hDetail.helperMemberId).toBe(DEMO_IDS.memberAlphaAgent);

    // Must atomically create LANDLORD_PAYABLE contract
    const contracts = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/contracts', {
        query: { rentType: 'LANDLORD_PAYABLE', keyword: houseCode, pageSize: 20 },
      }),
      200,
    );
    const landlordContract = contracts.find((c) => c.houseCodeSnapshot === houseCode || c.housingId === created.id);
    expect(landlordContract).toBeTruthy();
    tracker.trackContract(landlordContract!.id, client);

    // Must generate PAYABLE bills for the landlord contract
    const bills = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/finance/bills', {
        query: { tradeDirection: 'PAYABLE', keyword: houseCode, pageSize: 20 },
      }),
      200,
    );
    expect(bills.some((b) => b.contractId === landlordContract!.id)).toBe(true);
  });

  it('F6-02: registers JOINT multi-room takeover housing creating split rooms and landlord contract', async () => {
    const { client } = await clientFor('adminAlpha');
    const houseCode = uniqueTag('F6J');

    const res = await client.post<Record<string, any>>('/api/v1/housings', {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'JOINT',
      trustType: 'LEASED_FROM_LANDLORD',
      houseCode,
      doorNumber: uniqueTag('902'),
      huxing: '3室1厅1卫',
      roomCount: 3,
      defaultPricingAmount: '2100.00',
      ownerFloorPrice: '4500.00',
      landlordNature: 'PERSONAL',
      contractType: 'ENTRUST_MANAGED',
      landlordName: `合租房东_${uniqueTag('JL')}`,
      landlordIdType: 'ID_CARD',
      landlordIdCard: generateChineseIdCard(38, 'F'),
      landlordPhone: randomMobile(),
      salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      hostingStartTime: '2026-11-01',
      hostingEndTime: '2029-10-31',
      limitYear: 3,
      joePrice: '4500.00',
      depositMoney: '4500.00',
      paymentMethod: 3,
    });
    const created = assertApiSuccess(res, [200, 201]);
    tracker.trackHousing(created.id, client);

    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    expect(hDetail.businessType).toBe('JOINT');
    expect(hDetail.rooms.length).toBe(3);

    const contracts = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/contracts', {
        query: { rentType: 'LANDLORD_PAYABLE', keyword: houseCode, pageSize: 20 },
      }),
      200,
    );
    const lc = contracts.find((c) => c.houseCodeSnapshot === houseCode || c.housingId === created.id);
    expect(lc).toBeTruthy();
    tracker.trackContract(lc!.id, client);
  });

  it('F6-03: registers CENTRALIZED SELF_OWNED project with 3-step roomTypes & room allocation (no landlord payable contract)', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const houseCode = uniqueTag('F6CS');

    const res = await client.post<Record<string, any>>('/api/v1/housings', {
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha2,
      businessType: 'CENTRALIZED',
      trustType: 'SELF_OWNED',
      houseCode,
      building: 'B幢',
      doorNumber: uniqueTag('PRJ'),
      totalFloors: 10,
      hasElevator: true,
      insideAreaSqm: '1200.00',
      roomCount: 3,
      defaultPricingAmount: '2900.00',
      projectDescription: '自持集中式公寓测试项目',
      roomTypes: [
        {
          roomTypeName: '阳光大床房',
          pricingAmount: '2900.00',
          insideAreaSqm: '28.00',
          roomNumbers: ['101', '102'],
        },
        {
          roomTypeName: '行政套房',
          pricingAmount: '3800.00',
          insideAreaSqm: '42.00',
          roomNumbers: ['201'],
        },
      ],
    });
    const created = assertApiSuccess(res, [200, 201]);
    tracker.trackHousing(created.id, client);

    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    expect(hDetail.businessType).toBe('CENTRALIZED');
    expect(hDetail.rooms.length).toBe(3);

    const room101 = hDetail.rooms.find((r: Record<string, any>) => r.roomNumber === '101');
    const room201 = hDetail.rooms.find((r: Record<string, any>) => r.roomNumber === '201');
    expect(room101?.roomTypeName).toBe('阳光大床房');
    expect(room101?.pricingAmount).toBe('2900.00');
    expect(room201?.roomTypeName).toBe('行政套房');
    expect(room201?.pricingAmount).toBe('3800.00');

    // SELF_OWNED project must NOT generate LANDLORD_PAYABLE contract
    assertApiSuccess(await client.put('/api/v1/auth/work-context', {
      mode: 'STORE', storeId: DEMO_IDS.storeXuhui,
    }), 200);
    const contracts = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/contracts', {
        query: { rentType: 'LANDLORD_PAYABLE', storeId: DEMO_IDS.storeXuhui, keyword: houseCode, pageSize: 20 },
      }),
      200,
    );
    expect(contracts.some((c) => c.houseCodeSnapshot === houseCode || c.housingId === created.id)).toBe(false);
  });

  it('F6-04: registers CENTRALIZED LEASED_FROM_LANDLORD with rent-free (freeRentType=2), escalation (addType=1), and repair plan (extendType=2)', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const houseCode = uniqueTag('F6CL');

    const res = await client.post<Record<string, any>>('/api/v1/housings', {
      storeId: DEMO_IDS.storeXuhui,
      communityId: DEMO_IDS.communityAlpha2,
      businessType: 'CENTRALIZED',
      trustType: 'LEASED_FROM_LANDLORD',
      houseCode,
      building: 'C幢',
      doorNumber: uniqueTag('PRJL'),
      totalFloors: 6,
      hasElevator: true,
      insideAreaSqm: '800.00',
      roomCount: 2,
      defaultPricingAmount: '3100.00',
      ownerFloorPrice: '20000.00',
      roomTypes: [
        {
          roomTypeName: '标准单间',
          pricingAmount: '3100.00',
          roomNumbers: ['301', '302'],
        },
      ],
      landlordNature: 'ENTERPRISE',
      contractType: 'ENTRUST_MANAGED',
      landlordName: `集中物业企业_${uniqueTag('ENT')}`,
      landlordIdType: 'BUSINESS_LICENSE',
      landlordIdCard: '91310115MA1K998877',
      landlordPhone: randomMobile(),
      enterpriseInfo: {
        companyName: `集中物业企业_${uniqueTag('ENT')}`,
        businessLicenseNo: '91310115MA1K998877',
        legalPersonName: '王法人',
        operatorName: '李经办',
      },
      salesmanMemberId: DEMO_IDS.memberAlphaMgr,
      hostingStartTime: '2026-11-01',
      hostingEndTime: '2029-10-31',
      limitYear: 3,
      joePrice: '20000.00',
      depositMoney: '20000.00',
      paymentMethod: 3,
      freeRentType: 2,
      freeRentYear: 0,
      freeRentMonth: 1,
      freeRentDay: 0,
      addType: 1,
      escalationValues: [0, 5, 5],
      extendType: 2,
      extendLeaseDay: 15,
    });
    const created = assertApiSuccess(res, [200, 201]);
    tracker.trackHousing(created.id, client);

    assertApiSuccess(await client.put('/api/v1/auth/work-context', {
      mode: 'STORE', storeId: DEMO_IDS.storeXuhui,
    }), 200);
    const contracts = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/contracts', {
        query: { rentType: 'LANDLORD_PAYABLE', storeId: DEMO_IDS.storeXuhui, keyword: houseCode, pageSize: 20 },
      }),
      200,
    );
    const lc = contracts.find((c) => c.houseCodeSnapshot === houseCode || c.housingId === created.id);
    expect(lc).toBeTruthy();
    tracker.trackContract(lc!.id, client);

    const lcDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/contracts/${lc!.id}`), 200);
    expect(lcDetail.freeRentDays).toBeGreaterThanOrEqual(30);
    expect(Number(lcDetail.annualEscalationPct ?? 0)).toBeGreaterThanOrEqual(0);
  });

  it('F6-05: fetches GET /housings/next-house-code and previews landlord payable bills via POST /housings/preview-bills', async () => {
    const { client } = await clientFor('adminAlpha');

    const codeRes = await client.get<Record<string, any>>('/api/v1/housings/next-house-code', {
      query: { businessType: 'WHOLE', storeId: DEMO_IDS.storePudong },
    });
    const codeData = assertApiSuccess(codeRes, 200);
    expect(typeof codeData.houseCode === 'string' && codeData.houseCode.length > 0).toBe(true);

    const previewRes = await client.post<Record<string, any>>('/api/v1/housings/preview-bills', {
      storeId: DEMO_IDS.storePudong,
      communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE',
      trustType: 'LEASED_FROM_LANDLORD',
      houseCode: codeData.houseCode,
      doorNumber: uniqueTag('PRV'),
      landlordPhone: randomMobile(),
      hostingStartTime: '2026-11-01',
      hostingEndTime: '2027-10-31',
      limitYear: 1,
      joePrice: '2400.00',
      depositMoney: '2400.00',
      paymentMethod: 3,
      freeRentType: 2,
      freeRentDay: 15,
      addType: 0,
    });
    const preview = assertApiSuccess(previewRes, [200, 201]);
    const stages = preview.stages ?? preview.expendBillList ?? [];
    expect(Array.isArray(stages) && stages.length).toBeGreaterThanOrEqual(4);
  });

  it('F6-06: updates housing & landlord info via PATCH /housings/:id', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing } = await createTempHousingAndRoom(client, tracker, {
      doorNumber: uniqueTag('OLD'),
      ownerFloorPrice: '2100.00',
    });

    const newDoor = uniqueTag('NEW');
    const patchRes = await client.patch<Record<string, any>>(`/api/v1/housings/${housing.id}`, {
      mode: 'UPDATE',
      doorNumber: newDoor,
      ownerFloorPrice: '2350.00',
      salesmanMemberId: DEMO_IDS.memberAlphaMgr,
      helperMemberId: DEMO_IDS.memberAlphaAgent,
      version: housing.version,
    });
    const updated = assertApiSuccess(patchRes, 200);

    expect(updated.doorNumber).toBe(newDoor);
    expect(updated.ownerFloorPrice).toBe('2350.00');
    expect(updated.version).toBeGreaterThan(housing.version);
    expect(updated.salesmanMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(updated.helperMemberId).toBe(DEMO_IDS.memberAlphaAgent);
  });
});

describe('Tier 1 — F7: Tenant Registration, Modify/Perfect, Preview, Renew & Checkout (6 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F7-01: registers personal tenant with identityType, salesman, helper, channel, cohabitants, refundBank & internalRemark', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const tenantName = `个人租客_${uniqueTag('PT')}`;
    const idCard = generateChineseIdCard(27, 'F', new Date('2026-12-01T00:00:00Z'));
    const res = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      contractType: 'STANDARD_ELECTRONIC',
      housingId: housing.id,
      roomId: primaryRoom.id,
      tenantNature: 'PERSONAL',
      identityType: 'ID_CARD',
      counterpartyName: tenantName,
      counterpartyPhone: randomMobile(),
      counterpartyIdType: 'ID_CARD',
      counterpartyIdNumber: idCard,
      name: tenantName,
      phone: randomMobile(),
      idCard,
      contractStart: '2026-12-01',
      contractEnd: '2027-11-30',
      leaseStarttime: '2026-12-01',
      leaseEndtime: '2027-11-30',
      rentPrice: '3000.00',
      leasePrice: '3000.00',
      depositMoney: '3000.00',
      paymentMethodCode: 'monthly',
      paymentMethod: 1,
      freeRentDays: 0,
      salesmanMemberId: DEMO_IDS.memberAlphaAgent,
      helperMemberId: DEMO_IDS.memberAlphaMgr,
      channelDicId: 'beike',
      idAddress: '上海市浦东新区张江路100号',
      otherPhone: randomMobile(),
      refundBank: {
        transferAccounts: tenantName,
        accountNumber: '6222021001119991111',
        transferBank: '中国建设银行',
      },
      cohabitants: [
        {
          name: '同住人张三',
          phone: randomMobile(),
          idType: 'ID_CARD',
          idNumber: generateChineseIdCard(28, 'M', new Date('2026-12-01T00:00:00Z')),
          checkTime: '2026-12-01',
          moveTime: '2027-11-30',
        },
      ],
      internalRemark: '内部备注：优质企业员工',
    });
    const created = assertApiSuccess(res, [200, 201]);
    tracker.trackContract(created.id, client);

    const detail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/contracts/${created.id}`), 200);
    expect(detail.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);
    expect(detail.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(detail.channelDicId).toBe('beike');
    expect(detail.internalRemark).toBe('内部备注：优质企业员工');
    expect(Array.isArray(detail.cohabitants) && detail.cohabitants.length).toBe(1);
  });

  it('F7-02: registers enterprise tenant with tenantNature=ENTERPRISE & business license/legalPerson/operator', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const companyName = `星辰科技_${uniqueTag('CORP')}`;
    const res = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      contractType: 'ENTERPRISE_BULK',
      housingId: housing.id,
      roomId: primaryRoom.id,
      tenantNature: 'ENTERPRISE',
      identityType: 'BUSINESS_LICENSE',
      counterpartyName: companyName,
      counterpartyPhone: randomMobile(),
      counterpartyIdType: 'BUSINESS_LICENSE',
      counterpartyIdNumber: '91310115MA1K776655',
      name: companyName,
      phone: randomMobile(),
      idCard: '91310115MA1K776655',
      enterpriseInfo: {
        companyName,
        businessLicenseNo: '91310115MA1K776655',
        legalPersonName: '赵法人',
        legalPersonIdType: 'ID_CARD',
        legalPersonIdCard: generateChineseIdCard(45, 'M', new Date('2026-12-01T00:00:00Z')),
        operatorName: '钱经办',
        operatorIdType: 'ID_CARD',
        operatorIdCard: generateChineseIdCard(30, 'F', new Date('2026-12-01T00:00:00Z')),
      },
      contractStart: '2026-12-01',
      contractEnd: '2027-11-30',
      leaseStarttime: '2026-12-01',
      leaseEndtime: '2027-11-30',
      rentPrice: '4500.00',
      leasePrice: '4500.00',
      depositMoney: '4500.00',
      paymentMethodCode: 'quarterly',
      paymentMethod: 3,
      freeRentDays: 0,
      salesmanMemberId: DEMO_IDS.memberAlphaMgr,
    });
    const created = assertApiSuccess(res, [200, 201]);
    tracker.trackContract(created.id, client);

    const detail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/contracts/${created.id}`), 200);
    expect(detail.tenantNature).toBe('ENTERPRISE');
    expect(detail.enterpriseInfo?.companyName ?? detail.counterpartyNameSnapshot).toContain(companyName);
  });

  it('F7-03: previews tenant bills with advanceDay, tenantAdvanceFixedState & giveDays', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const previewRes = await client.post<Record<string, any>>('/api/v1/contracts/preview-bills', {
      rentType: 'TENANT_RECEIVABLE',
      housingId: housing.id,
      roomId: primaryRoom.id,
      contractStart: '2026-12-01',
      contractEnd: '2027-05-31',
      rentPrice: '3000.00',
      depositMoney: '3000.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 5,
      giveDays: 5,
      beforePostpone: 'ADVANCE',
      tenantAdvanceFixedState: 'ADVANCE',
      advanceDay: 10,
      annualEscalationPct: 0,
      otherFees: [],
      applyEarnestDeduction: false,
      couponAmount: '0.00',
      generateAllStageBills: true,
    });
    const preview = assertApiSuccess(previewRes, 200);

    expect(preview.totalStages).toBe(6);
    expect(preview.billsToGenerateCount).toBe(6);
    expect(Number(preview.depositAmount)).toBe(3000);
    expect(Array.isArray(preview.stages) && preview.stages.length).toBe(6);
    // 4.2a：第 1 期 ADVANCE 应收日 = 合同起日；提前付租从第 2 期开始。
    // D01（6.5）：赠送天数不改账期与金额，首期净额仍为 3000。
    expect(preview.stages[0].dueDate).toBe('2026-12-01');
    expect(Number(preview.stages[0].netRentAmount)).toBe(3000);
    expect(preview.depositBill).toEqual({
      name: '缴纳押金',
      startDate: '2026-12-01',
      endDate: '2027-05-31',
      dueDate: '2026-12-01',
      amount: '3000.00',
    });
  });

  it('F7-04: modifies and enriches tenant contract via PATCH /contracts/:id (UPDATE & PERFECT modes)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const contractRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      contractType: 'STANDARD_ELECTRONIC',
      housingId: housing.id,
      roomId: primaryRoom.id,
      counterpartyName: `修改租客_${uniqueTag('UT')}`,
      counterpartyPhone: randomMobile(),
      counterpartyIdType: 'ID_CARD',
      counterpartyIdNumber: generateChineseIdCard(26, 'M', new Date('2026-12-01T00:00:00Z')),
      contractStart: '2026-12-01',
      contractEnd: '2027-11-30',
      rentPrice: '2800.00',
      depositMoney: '2800.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 0,
    });
    const contract = assertApiSuccess(contractRes, [200, 201]);
    tracker.trackContract(contract.id, client);

    const updateRes = await client.patch<Record<string, any>>(`/api/v1/contracts/${contract.id}`, {
      mode: 'UPDATE',
      helperMemberId: DEMO_IDS.memberAlphaMgr,
      internalRemark: '修改模式补充内部备注',
      version: contract.version,
    });
    const updated = assertApiSuccess(updateRes, 200);
    expect(updated.helperMemberId).toBe(DEMO_IDS.memberAlphaMgr);
    expect(updated.internalRemark).toBe('修改模式补充内部备注');

    const perfectRes = await client.patch<Record<string, any>>(`/api/v1/contracts/${contract.id}`, {
      mode: 'PERFECT',
      idAddress: '上海市徐汇区漕河泾开发区88号',
      refundBank: {
        transferAccounts: '完善退费收款人',
        accountNumber: '6222021001118887777',
        transferBank: '中国银行',
      },
      version: updated.version,
    });
    const perfected = assertApiSuccess(perfectRes, 200);
    expect(perfected.idAddress).toBe('上海市徐汇区漕河泾开发区88号');
    expect(perfected.version).toBeGreaterThan(updated.version);
  });

  it('F7-05: renews signed tenant contract via POST /contracts/:id/renew', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const initialRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      contractType: 'STANDARD_ELECTRONIC',
      housingId: housing.id,
      roomId: primaryRoom.id,
      counterpartyName: `续约租客_${uniqueTag('RN')}`,
      counterpartyPhone: randomMobile(),
      counterpartyIdType: 'ID_CARD',
      counterpartyIdNumber: generateChineseIdCard(29, 'F', new Date('2026-11-01T00:00:00Z')),
      contractStart: '2026-11-01',
      contractEnd: '2027-10-31',
      rentPrice: '2800.00',
      depositMoney: '2800.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 0,
    });
    const initial = assertApiSuccess(initialRes, [200, 201]);
    tracker.trackContract(initial.id, client);

    const { signed, active } = await signThroughAfterAudit(client, initial.id, {
      signMode: 'ELECTRONIC_CA',
      paperFileUrls: [],
    });
    expect(signed.contractStatus).toBe('ACTIVE');
    expect(active.contractStatus).toBe('ACTIVE');

    const renewRes = await client.post<Record<string, any>>(`/api/v1/contracts/${initial.id}/renew`, {
      newContractEnd: '2028-10-31',
      newRentPrice: '2950.00',
      newDepositMoney: '2950.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 0,
      version: active.version,
    });
    const renewed = assertApiSuccess(renewRes, [200, 201]);
    tracker.trackContract(renewed.id, client);

    expect(renewed.contractNature).toBe('RENEWAL');
    expect(renewed.rentPrice).toBe('2950.00');
    expect(renewed.contractStart).toBe('2027-11-01');
    expect(renewed.contractEnd).toBe('2028-10-31');

    const parentAfter = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${initial.id}`),
      200,
    );
    expect(parentAfter.isRenewed).toBe(true);
    expect(parentAfter.contractStatus).toBe('SETTLED_CLOSED');
  });

  it('F7-06: previews and executes tenant checkout via checkout-preview & checkout', async () => {
    const { client } = await clientFor('adminAlpha');
    const { housing, primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const contractRes = await client.post<Record<string, any>>('/api/v1/contracts', {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      contractType: 'STANDARD_ELECTRONIC',
      housingId: housing.id,
      roomId: primaryRoom.id,
      counterpartyName: `退房租客_${uniqueTag('CO')}`,
      counterpartyPhone: randomMobile(),
      counterpartyIdType: 'ID_CARD',
      counterpartyIdNumber: generateChineseIdCard(31, 'M', new Date('2026-11-01T00:00:00Z')),
      contractStart: '2026-11-01',
      contractEnd: '2027-10-31',
      rentPrice: '2800.00',
      depositMoney: '2800.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 0,
    });
    const contract = assertApiSuccess(contractRes, [200, 201]);
    tracker.trackContract(contract.id, client);

    const { signed, active } = await signThroughAfterAudit(client, contract.id, {
      signMode: 'ELECTRONIC_CA',
      paperFileUrls: [],
    });
    expect(signed.contractStatus).toBe('ACTIVE');
    expect(active.contractStatus).toBe('ACTIVE');

    const actualCheckoutDate = '2026-11-20';
    const previewCheckout = async () => assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${contract.id}/checkout-preview`, {
        query: { actualCheckoutDate },
      }),
      200,
    );
    expect((await previewCheckout()).depositHeld).toBe('0.00');

    const bills = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/finance/bills', {
        query: { keyword: housing.houseCode, tradeDirection: 'RECEIVABLE', pageSize: 50 },
      }),
      200,
    );
    const contractBills = bills.filter((bill) => bill.contractId === contract.id);
    const firstBill = contractBills.find((bill) => bill.billTerm?.startsWith('1/'));
    const depositBill = contractBills.find((bill) => bill.billTerm === '押金');
    expect(firstBill).toBeDefined();
    expect(depositBill?.billTerm).toBe('押金');

    // 押金已拆成独立账单，需分别结清押金单和首期房租，押金实收后 checkout 的 depositHeld 才为合同押金。
    const settlementTargets = [
      { bill: depositBill!, keySuffix: 'deposit' },
      { bill: firstBill!, keySuffix: 'rent' },
    ];
    for (const { bill, keySuffix } of settlementTargets) {
      assertApiSuccess(
        await client.post(
          `/api/v1/finance/bills/${bill.id}/settle`,
          {
            paymentMethodCode: 'wechat_pay',
            tradeAmount: bill.debtAmount,
            transactionAt: '2026-11-01T12:00:00.000Z',
            evidencePictureUrls: ['https://example.com/f7-06-test-receipt.png'],
            version: bill.version,
          },
          { headers: { 'Idempotency-Key': uniqueTag(`f7-06-settle-${keySuffix}`) } },
        ),
        200,
      );
    }

    const preview = await previewCheckout();
    expect(preview.contractId).toBe(contract.id);
    expect(preview.depositHeld).toBe('2800.00');
    expect(preview.netRefundOrCollect).toBeDefined();

    const checkoutRes = await client.post<Record<string, any>>(`/api/v1/contracts/${contract.id}/checkout`, {
      actualCheckoutDate,
      checkoutTypeCode: 'normal_expire',
      refundAccountName: '退房租客',
      refundBankName: '招商银行',
      refundAccountNo: '6222021001113334444',
      adjustments: [],
      bypassApprovalGate: true,
      version: active.version,
    });
    const closed = assertApiSuccess(checkoutRes, 200);
    expect(closed.contractStatus).toBe('SETTLED_CLOSED');

    const roomAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}`), 200);
    expect(roomAfter.leaseState).toBe('VACANT');
  });
});

describe('Tier 1 — F8: Room State Views, Panoramic Profiles & Saved Views (5 tests)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('F8-01: lists rooms across WHOLE/JOINT/CENTRALIZED and fetches consistent GET /rooms/statistics', async () => {
    const { client } = await clientFor('adminAlpha');

    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);

    const [wholeRooms, jointRooms, centRooms, stats] = await Promise.all([
      client.get<Array<Record<string, any>>>('/api/v1/rooms', { query: { businessType: 'WHOLE', pageSize: 50 } }).then((r) => assertApiSuccess(r, 200)),
      client.get<Array<Record<string, any>>>('/api/v1/rooms', { query: { businessType: 'JOINT', pageSize: 50 } }).then((r) => assertApiSuccess(r, 200)),
      client.get<Array<Record<string, any>>>('/api/v1/rooms', { query: { businessType: 'CENTRALIZED', pageSize: 50 } }).then((r) => assertApiSuccess(r, 200)),
      client.get<Record<string, any>>('/api/v1/rooms/statistics').then((r) => assertApiSuccess(r, 200)),
    ]);

    expect(wholeRooms.length).toBeGreaterThanOrEqual(1);
    expect(jointRooms.length).toBeGreaterThanOrEqual(1);
    expect(centRooms.length).toBeGreaterThanOrEqual(1);
    expect(wholeRooms.every((r) => r.businessType === 'WHOLE')).toBe(true);
    expect(jointRooms.every((r) => r.businessType === 'JOINT')).toBe(true);
    expect(centRooms.every((r) => r.businessType === 'CENTRALIZED')).toBe(true);

    expect(stats.totalRooms).toBe(
      stats.byBusinessType.WHOLE.total + stats.byBusinessType.JOINT.total + stats.byBusinessType.CENTRALIZED.total,
    );
    expect(stats.vacancyBuckets).toBeDefined();
  });

  it('F8-02: toggles room operational flags (isFrozen, isDirty, isConfiguring)', async () => {
    const { client } = await clientFor('adminAlpha');
    const { primaryRoom } = await createTempHousingAndRoom(client, tracker);

    const onRes = await client.post<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/operational-flags`, {
      isFrozen: true,
      isDirty: true,
      isConfiguring: true,
      version: primaryRoom.version,
    });
    const flagged = assertApiSuccess(onRes, 200);
    expect(flagged.isFrozen).toBe(true);
    expect(flagged.isDirty).toBe(true);
    expect(flagged.isConfiguring).toBe(true);
    expect(flagged.version).toBe(primaryRoom.version + 1);

    const offRes = await client.post<Record<string, any>>(`/api/v1/rooms/${primaryRoom.id}/operational-flags`, {
      isFrozen: false,
      isDirty: false,
      isConfiguring: false,
      version: flagged.version,
    });
    const restored = assertApiSuccess(offRes, 200);
    expect(restored.isFrozen).toBe(false);
    expect(restored.isDirty).toBe(false);
    expect(restored.isConfiguring).toBe(false);
  });

  it('F8-03: reads GET /rooms/:id/profile panoramic tabs incl. centralized goodsWorkOrders & decorateReports', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const profileRes = await client.get<Record<string, any>>(`/api/v1/rooms/${DEMO_IDS.roomAlphaFocus1}/profile`);
    const profile = assertApiSuccess(profileRes, 200);

    expect(profile.room.id).toBe(DEMO_IDS.roomAlphaFocus1);
    expect(profile.room.businessType).toBe('CENTRALIZED');
    expect(profile.landlordInfo).toBeDefined();
    expect(profile.media).toBeDefined();
    expect(Array.isArray(profile.smartDevices)).toBe(true);
    expect(Array.isArray(profile.tenantBills)).toBe(true);
    expect(Array.isArray(profile.contracts)).toBe(true);
    expect(Array.isArray(profile.followUps)).toBe(true);
    expect(Array.isArray(profile.memos)).toBe(true);
    expect(Array.isArray(profile.repairOrders)).toBe(true);
    expect(Array.isArray(profile.cleaningOrders)).toBe(true);
    // Centralized room profile must expose 物品增减 & 装修记录 tabs
    expect(Array.isArray(profile.goodsWorkOrders)).toBe(true);
    expect(Array.isArray(profile.decorateReports)).toBe(true);
  });

  it('F8-04: reads GET /housings/:id/classic-bundle with landlord/project detail, right-rail butler & split summary', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const bundleRes = await client.get<Record<string, any>>(
      `/api/v1/housings/${DEMO_IDS.housingAlphaFocus}/classic-bundle`,
    );
    const bundle = assertApiSuccess(bundleRes, 200);

    expect(bundle.housing.id).toBe(DEMO_IDS.housingAlphaFocus);
    expect(bundle.housing.businessType).toBe('CENTRALIZED');
    expect(Array.isArray(bundle.rooms) && bundle.rooms.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(bundle.landlordContracts)).toBe(true);
    expect(Array.isArray(bundle.tenantContracts)).toBe(true);
    expect(Array.isArray(bundle.landlordBills)).toBe(true);
    expect(Array.isArray(bundle.tenantBills)).toBe(true);
    // Right-rail butler +收/出房 performance summary
    expect('butlerName' in bundle.housing).toBe(true);
    expect(bundle.performanceSummary ?? bundle.roleSplitSummary).toBeDefined();
  });

  it('F8-05: performs full Saved Views CRUD (/api/v1/views/:viewCode)', async () => {
    const { client } = await clientFor('adminAlpha');
    const viewCode = uniqueTag('e2e_view');
    const viewName = uniqueTag('E2E视图');

    const created = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/views/${viewCode}`, {
        scope: 'PERSONAL',
        viewName,
        isDefault: false,
        rowHeight: 'COMPACT',
        filterConfig: { leaseState: 'VACANT' },
        columnConfig: [{ key: 'houseCode', visible: true }],
      }),
      [200, 201],
    );
    expect(created.createdNow).toBe(true);
    tracker.trackCustom(`view:${created.id}`, async () => {
      await client.delete(`/api/v1/views/${viewCode}/${created.id}`);
    });

    const listAfterCreate = assertApiSuccess(
      await client.get<Array<Record<string, any>>>(`/api/v1/views/${viewCode}`),
      200,
    );
    expect(listAfterCreate.some((v) => v.id === created.id && v.viewName === viewName)).toBe(true);

    const updatedName = `${viewName}_已更新`;
    const updated = assertApiSuccess(
      await client.put<Record<string, any>>(`/api/v1/views/${viewCode}/${created.id}`, {
        scope: 'PERSONAL',
        expectedVersion: created.version,
        viewName: updatedName,
        isDefault: false,
        rowHeight: 'RELAXED',
        filterConfig: { leaseState: 'LEASED' },
        columnConfig: [{ key: 'houseCode', visible: true }],
      }),
      200,
    );
    expect(updated.viewName).toBe(updatedName);
    expect(updated.rowHeight).toBe('RELAXED');

    assertApiSuccess(await client.delete(`/api/v1/views/${viewCode}/${created.id}`), [200, 204]);
    const listAfterDelete = assertApiSuccess(
      await client.get<Array<Record<string, any>>>(`/api/v1/views/${viewCode}`),
      200,
    );
    expect(listAfterDelete.some((v) => v.id === created.id)).toBe(false);
  });
});

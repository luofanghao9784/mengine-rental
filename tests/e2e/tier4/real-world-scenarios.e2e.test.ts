import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiClient, assertApiSuccess } from '../lib/api-client.js';
import { clientFor } from '../lib/auth.js';
import { DEMO_IDS } from '../lib/env.js';
import {
  ResourceTracker,
  configureStoreHouseCodePrefix,
  generateChineseIdCard,
  uniqueTag,
} from '../lib/fixtures.js';

function uniquePhone(): string {
  const digits = String(Math.floor(10000000 + Math.random() * 89999999));
  return `138${digits}`;
}

async function createTempStoreAndGroup(
  client: ApiClient,
  tracker: ResourceTracker,
  prefix = 's-store',
): Promise<{ storeId: string; storeName: string; groupId: string }> {
  const tag = uniqueTag(prefix);
  const storeRes = await client.post<Record<string, any>>('/api/v1/org/stores', {
    cityId: DEMO_IDS.cityShanghai,
    storeCode: tag.slice(0, 32).toUpperCase(),
    storeName: `场景门店-${tag}`,
    isHeadquarters: false,
  });
  const store = assertApiSuccess(storeRes, [200, 201]);
  tracker.trackStore(store.id, client);

  const groupRes = await client.post<Record<string, any>>('/api/v1/org/groups', {
    storeId: store.id,
    groupName: `场景分组-${tag}`,
  });
  const group = assertApiSuccess(groupRes, [200, 201]);

  return { storeId: store.id, storeName: store.storeName, groupId: group.id };
}

async function createTempStaff(
  client: ApiClient,
  tracker: ResourceTracker,
  opts: { storeId?: string; groupId?: string | null; label?: string } = {},
): Promise<{ id: string; displayName: string; phone: string }> {
  const tag = uniqueTag(opts.label ?? 'staff');
  const phone = uniquePhone();
  const res = await client.post<Record<string, any>>('/api/v1/org/members', {
    phone,
    realName: `场景员工-${tag.slice(-6)}`,
    storeId: opts.storeId ?? DEMO_IDS.storePudong,
    groupId: opts.groupId ?? null,
    positionId: DEMO_IDS.posAlphaStoreMgr,
    userNumber: `EMP-${tag.slice(-10).toUpperCase()}`,
  });
  const member = assertApiSuccess(res, [200, 201]);
  tracker.trackMember(member.id, client);
  return { id: member.id, displayName: member.displayName, phone };
}

async function createTempCommunity(client: ApiClient, prefix = 's-comm'): Promise<{ id: string; communityName: string }> {
  const tag = uniqueTag(prefix);
  const res = await client.post<Record<string, any>>('/api/v1/properties/communities', {
    cityId: DEMO_IDS.cityShanghai,
    areaName: '徐汇区',
    communityName: `场景小区-${tag}`,
    address: `上海市徐汇区场景大道${tag.slice(-4)}号`,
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
    assertApiSuccess(
      await client.post(`/api/v1/approvals/${match.id}/decision`, {
        decision: 'APPROVE',
        comment: 'E2E 场景审批通过',
        version: match.version,
      }),
      200,
    );
  }
}

describe('Tier 4: Real-World Business Lifecycle E2E Scenarios (S1 .. S6)', () => {
  const tracker = new ResourceTracker();

  afterEach(async () => {
    await tracker.cleanupAll();
  });

  it('S1: 整租/合租托管全生命周期: 登记房东 -> 分配房源管家(小区级联) -> 登记租客(对齐/同住人/协助人员) -> 续约 -> 退房预览与退房完结', async () => {
    const { client } = await clientFor('adminAlpha');
    const comm = await createTempCommunity(client, 's1');
    const inSalesman = await createTempStaff(client, tracker, { label: 's1in' });
    const inHelper = await createTempStaff(client, tracker, { label: 's1ih' });
    const butler = await createTempStaff(client, tracker, { label: 's1bt' });
    const outSalesman = await createTempStaff(client, tracker, { label: 's1out' });
    const outHelper = await createTempStaff(client, tracker, { label: 's1oh' });

    // 1. Register landlord housing (JOINT, trustType=LEASED_FROM_LANDLORD, free-rent + escalation)
    const hostingEndTime = '2029-11-30';
    const h1 = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: comm.id,
        businessType: 'JOINT',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('FY-S1A'),
        doorNumber: uniqueTag('S1-101'),
        huxing: '3室1厅1卫',
        roomCount: 2,
        defaultPricingAmount: '2600.00',
        ownerFloorPrice: '4200.00',
        landlordNature: 'PERSONAL',
        contractType: 'ENTRUST_MANAGED',
        landlordName: '周房东',
        landlordIdType: 'ID_CARD',
        landlordIdCard: generateChineseIdCard(45, 'M'),
        landlordPhone: uniquePhone(),
        payeeAccount: {
          transferAccounts: '周房东',
          accountNumber: '6228480018123456789',
          transferBank: '中国农业银行',
        },
        salesmanMemberId: inSalesman.id,
        helperMemberId: inHelper.id,
        hostingStartTime: '2026-12-01',
        hostingEndTime,
        limitYear: 3,
        joePrice: '4200.00',
        depositMoney: '4200.00',
        paymentMethod: 3,
        beforePostpone: 'ADVANCE',
        advanceDay: 5,
        freeRentType: 2,
        freeRentDay: 30,
        addType: 1,
        escalationValues: [0, 5, 5],
        extendType: 2,
        extendLeaseDay: 15,
      }),
      [200, 201],
    );
    tracker.trackHousing(h1.id, client);

    // Sibling housing in same community to validate cascade
    const h2 = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: comm.id,
        businessType: 'JOINT',
        houseCode: uniqueTag('FY-S1B'),
        doorNumber: uniqueTag('S1-102'),
        roomCount: 1,
        defaultPricingAmount: '2500.00',
        ownerFloorPrice: '2000.00',
      }),
      [200, 201],
    );
    tracker.trackHousing(h2.id, client);

    // 2. Assign housing butler with community cascade
    assertApiSuccess(
      await client.post('/api/v1/butlers', {
        targetScope: 'HOUSING',
        businessType: 'JOINT',
        housingId: h1.id,
        butlerMemberId: butler.id,
        insertType: 2,
        coverType: 1,
      }),
      [200, 201],
    );
    const h2Detail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${h2.id}`), 200);
    expect(h2Detail.butlerMemberId).toBe(butler.id);

    const h1Detail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${h1.id}`), 200);
    const roomA = h1Detail.rooms[0]!;

    // 3. Register tenant with cohabitants, out-side salesman/helper, alignLandlord=true
    const tenantPhone = uniquePhone();
    const initialContract = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'JOINT',
        housingId: h1.id,
        roomId: roomA.id,
        tenantNature: 'PERSONAL',
        counterpartyName: '陈租客',
        name: '陈租客',
        counterpartyPhone: tenantPhone,
        phone: tenantPhone,
        counterpartyIdType: 'ID_CARD',
        identityType: 'ID_CARD',
        counterpartyIdNumber: generateChineseIdCard(28, 'F', new Date('2026-12-01T00:00:00Z')),
        idCard: generateChineseIdCard(28, 'F', new Date('2026-12-01T00:00:00Z')),
        salesmanMemberId: outSalesman.id,
        helperMemberId: outHelper.id,
        contractStart: '2026-12-01',
        leaseStarttime: '2026-12-01',
        contractEnd: '2027-11-30',
        leaseEndtime: '2027-11-30',
        alignLandlord: true,
        rentPrice: '2600.00',
        leasePrice: '2600.00',
        depositMoney: '2600.00',
        paymentMethodCode: 'monthly',
        paymentMethod: 1,
        cohabitants: [
          {
            name: '陈同住人',
            phone: uniquePhone(),
            idNumber: generateChineseIdCard(29, 'M', new Date('2026-12-01T00:00:00Z')),
            idType: 'ID_CARD',
            checkTime: '2026-12-01',
            moveTime: hostingEndTime,
          },
        ],
      }),
      [200, 201],
    );
    tracker.trackContract(initialContract.id, client);
    expect(initialContract.contractEnd).toBe(hostingEndTime);

    assertApiSuccess(
      await client.post(`/api/v1/contracts/${initialContract.id}/sign`, {
        signMode: 'PAPER_UPLOAD',
        paperFileUrls: ['https://example.com/s1-sign.pdf'],
      }),
      200,
    );
    await approvePendingByEntity(client, initialContract.id, 'TENANT_AFTER_SIGN');

    const activeContract = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${initialContract.id}`),
      200,
    );
    expect(activeContract.contractStatus).toBe('ACTIVE');

    // 4. Renew tenant contract
    const renewed = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/contracts/${activeContract.id}/renew`, {
        newContractEnd: '2030-11-30',
        newRentPrice: '2750.00',
        newDepositMoney: '2750.00',
        paymentMethodCode: 'monthly',
        freeRentDays: 0,
        version: activeContract.version,
      }),
      [200, 201],
    );
    tracker.trackContract(renewed.id, client);
    await approvePendingByEntity(client, renewed.id, 'TENANT_BEFORE_SIGN');

    const renewedDetail = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${renewed.id}`),
      200,
    );
    expect(renewedDetail.contractNature).toBe('RENEWAL');

    // 5. Checkout preview & execute checkout -> room returns to VACANT
    const preview = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/contracts/${renewed.id}/checkout-preview`, {
        query: { actualCheckoutDate: '2029-12-15' },
      }),
      200,
    );
    expect(preview.contractId).toBe(renewed.id);

    const checkedOut = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/contracts/${renewed.id}/checkout`, {
        actualCheckoutDate: '2029-12-15',
        checkoutTypeCode: 'NORMAL_EXPIRE',
        bypassApprovalGate: true,
        version: renewedDetail.version,
      }),
      200,
    );
    expect(checkedOut.contractStatus).toBe('SETTLED_CLOSED');

    const roomAfterCheckout = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${roomA.id}`), 200);
    expect(roomAfterCheckout.leaseState).toBe('VACANT');
  });

  it('S2: 集中项目双模式运营闭环: 自持与租赁他人物业3步建档 -> 多间出房签约 -> 批量修改收/出房业务员(type=1 vs type=2隔离) -> 门店合并批量转移与统计验证', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const sourceStore = await createTempStoreAndGroup(client, tracker, 's2-src');
    const targetStore = await createTempStoreAndGroup(client, tracker, 's2-dst');
    await configureStoreHouseCodePrefix(client, tracker, targetStore.storeId, ['CENTRALIZED'], 'S2-');
    const inSalesmanOld = await createTempStaff(client, tracker, { storeId: sourceStore.storeId, label: 's2inOld' });
    const inSalesmanNew = await createTempStaff(client, tracker, { storeId: targetStore.storeId, label: 's2inNew' });
    const outSalesmanOld = await createTempStaff(client, tracker, { storeId: sourceStore.storeId, label: 's2outOld' });
    const outSalesmanNew = await createTempStaff(client, tracker, { storeId: targetStore.storeId, label: 's2outNew' });

    // Project 1: SELF_OWNED centralized project with roomTypes (3-step wizard payload)
    const projSelf = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: sourceStore.storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'SELF_OWNED',
        houseCode: uniqueTag('JZ-SELF'),
        doorNumber: uniqueTag('A座'),
        totalFloors: 6,
        hasElevator: true,
        insideAreaSqm: '180.00',
        roomCount: 2,
        defaultPricingAmount: '3000.00',
        salesmanMemberId: inSalesmanOld.id,
        roomTypes: [
          {
            roomTypeName: '阳光大床房',
            pricingAmount: '3000.00',
            insideAreaSqm: '28.00',
            roomNumbers: ['801', '802'],
          },
        ],
      }),
      [200, 201],
    );
    tracker.trackHousing(projSelf.id, client);

    // Project 2: LEASED_FROM_LANDLORD centralized project
    const projLeased = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: sourceStore.storeId,
        communityId: DEMO_IDS.communityAlpha2,
        businessType: 'CENTRALIZED',
        trustType: 'LEASED_FROM_LANDLORD',
        houseCode: uniqueTag('JZ-LEASED'),
        doorNumber: uniqueTag('B座'),
        totalFloors: 8,
        hasElevator: true,
        insideAreaSqm: '240.00',
        roomCount: 2,
        defaultPricingAmount: '3200.00',
        ownerFloorPrice: '4500.00',
        landlordNature: 'ENTERPRISE',
        enterpriseInfo: {
          companyName: '示例置业有限公司',
          businessLicenseNo: '91310115MA1K998877',
          legalPersonName: '李法人',
          operatorName: '王经办',
        },
        landlordPhone: uniquePhone(),
        salesmanMemberId: inSalesmanOld.id,
        hostingStartTime: '2026-12-01',
        hostingEndTime: '2029-11-30',
        joePrice: '4500.00',
        depositMoney: '4500.00',
        paymentMethod: 3,
        roomTypes: [
          {
            roomTypeName: 'Loft复式',
            pricingAmount: '3200.00',
            insideAreaSqm: '35.00',
            roomNumbers: ['901', '902'],
          },
        ],
      }),
      [200, 201],
    );
    tracker.trackHousing(projLeased.id, client);

    const selfDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${projSelf.id}`), 200);
    const leasedDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${projLeased.id}`), 200);
    expect(selfDetail.rooms.length).toBe(2);
    expect(leasedDetail.rooms.length).toBe(2);

    // Sign tenant contracts on one room from each project with outSalesmanOld
    const targetRooms = [selfDetail.rooms[0]!, leasedDetail.rooms[0]!];
    for (const rm of targetRooms) {
      const c = assertApiSuccess(
        await client.post<Record<string, any>>('/api/v1/contracts', {
          rentType: 'TENANT_RECEIVABLE',
          businessType: 'CENTRALIZED',
          housingId: rm.housingId,
          roomId: rm.id,
          salesmanMemberId: outSalesmanOld.id,
          counterpartyName: `集中租客-${rm.roomNumber}`,
          counterpartyPhone: uniquePhone(),
          contractStart: '2026-12-01',
          contractEnd: '2027-11-30',
          rentPrice: rm.pricingAmount,
          depositMoney: rm.pricingAmount,
          paymentMethodCode: 'monthly',
        }),
        [200, 201],
      );
      tracker.trackContract(c.id, client);
      assertApiSuccess(
        await client.post(`/api/v1/contracts/${c.id}/sign`, {
          signMode: 'PAPER_UPLOAD',
          paperFileUrls: ['https://example.com/s2.pdf'],
        }),
        200,
      );
      await approvePendingByEntity(client, c.id, 'TENANT_AFTER_SIGN');
    }

    // Batch replace takeover salesman (type=1 / LANDLORD) -> out-salesman must remain outSalesmanOld
    assertApiSuccess(
      await client.post('/api/v1/housings/batch-salesman', {
        businessType: 'CENTRALIZED',
        transferSide: 'LANDLORD',
        oldSalesmanMemberId: inSalesmanOld.id,
        newSalesmanMemberId: inSalesmanNew.id,
      }),
      [200, 201],
    );
    const selfAfterIn = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${projSelf.id}`), 200);
    expect(selfAfterIn.salesmanMemberId).toBe(inSalesmanNew.id);
    const rm0Check = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${targetRooms[0]!.id}`), 200);
    expect(rm0Check.salesmanMemberId).toBe(outSalesmanOld.id);

    // Batch replace lease-out salesman (type=2 / ROOM) -> takeover salesman must remain inSalesmanNew
    assertApiSuccess(
      await client.post('/api/v1/housings/batch-salesman', {
        businessType: 'CENTRALIZED',
        transferSide: 'ROOM',
        oldSalesmanMemberId: outSalesmanOld.id,
        newSalesmanMemberId: outSalesmanNew.id,
      }),
      [200, 201],
    );

    // Store merge: transfer sourceStore -> targetStore
    assertApiSuccess(
      await client.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'CENTRALIZED',
        beforeStoreId: sourceStore.storeId,
        afterStoreId: targetStore.storeId,
      }),
      [200, 201],
    );

    const srcStats = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/rooms/statistics', {
        query: { storeId: sourceStore.storeId, businessType: 'CENTRALIZED' },
      }),
      200,
    );
    const dstStats = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/rooms/statistics', {
        query: { storeId: targetStore.storeId, businessType: 'CENTRALIZED' },
      }),
      200,
    );
    expect(srcStats.totalRooms).toBe(0);
    expect(dstStats.totalRooms).toBe(4);
    expect(dstStats.leasedRooms).toBe(2);
    expect(dstStats.vacantRooms).toBe(2);
  });

  it('S3: 集中资产与运维协同闭环: 集中房间创建 -> 供应商登记 -> 装修报表发起/审核/复核 -> 资产入库与物品增配/置换工单 -> 巡房管家任务转维修工单', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const butler = await createTempStaff(client, tracker, { storeId: DEMO_IDS.storeXuhui, label: 's3bt' });

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storeXuhui,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'SELF_OWNED',
        houseCode: uniqueTag('JZ-S3'),
        doorNumber: uniqueTag('S3-1栋'),
        roomCount: 2,
        defaultPricingAmount: '3100.00',
        butlerMemberId: butler.id,
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);
    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    const room1 = hDetail.rooms[0]!;
    const room2 = hDetail.rooms[1]!;
    const room1Addr = `${hDetail.communityName} ${hDetail.doorNumber} · ${room1.roomNumber}`;

    // 1. Register supplier + worker
    const supplier = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/suppliers', {
        supplierName: `全能家装服务商-${uniqueTag('S3').slice(-5)}`,
        supplierType: 'DECORATION',
        contactName: '张工长',
        contactPhone: uniquePhone(),
        settlementBankName: '招商银行',
        settlementAccountName: '全能家装',
        settlementAccount: '6225880100223344',
      }),
      [200, 201],
    );
    tracker.trackSupplier(supplier.id, client);

    const worker = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/suppliers/${supplier.id}/workers`, {
        supplierId: supplier.id,
        workerName: '李维修',
        workerPhone: uniquePhone(),
        skillTags: ['水电维修', '墙面粉刷'],
      }),
      [200, 201],
    );
    expect(worker.id).toBeTruthy();

    // 2. Decorate report lifecycle: create -> SUBMIT -> AUDIT -> RECHECK (APPROVED)
    const deco = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/decorate-reports', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: created.id,
        roomId: room1.id,
        businessType: 'CENTRALIZED',
        houseCode: hDetail.houseCode,
        roomAddress: room1Addr,
        decorateStatus: 'DECORATED',
        foremanName: '张工长',
        supplierId: supplier.id,
        startDate: '2026-11-01',
        endDate: '2026-11-15',
        decorateTotalAmount: '8500.00',
        planCount: 2,
        planItems: [
          { itemName: '硬装改造', amount: '5500.00' },
          { itemName: '灯具窗帘安装', amount: '3000.00' },
        ],
      }),
      [200, 201],
    );
    tracker.trackDecorateReport(deco.id, client);

    for (const stage of ['SUBMIT', 'AUDIT', 'RECHECK'] as const) {
      assertApiSuccess(
        await client.post(`/api/v1/decorate-reports/${deco.id}/audit`, { stage, decision: 'APPROVE' }),
        200,
      );
    }

    // 3. Asset entry + GoodsWorkOrder (ADD_ITEM & REPLACE_ITEM)
    const asset = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/assets', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: created.id,
        roomId: room1.id,
        roomAddress: room1Addr,
        assetName: '海尔滚筒洗衣机',
        categoryCode: 'APPLIANCE',
        brandModel: 'EG100MATESL6',
        quantity: 1,
        unitPrice: '2199.00',
      }),
      [200, 201],
    );
    tracker.trackAsset(asset.id, client);

    const gwoAdd = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/goods-work-orders', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: created.id,
        roomId: room1.id,
        roomAddress: room1Addr,
        operationType: 'ADD_ITEM',
        channelSource: 'NEW_PURCHASE',
        assetId: asset.id,
        itemName: '海尔滚筒洗衣机',
        quantity: 1,
        unitPrice: '2199.00',
        handlerMemberId: butler.id,
        handlerName: butler.displayName,
      }),
      [200, 201],
    );
    tracker.trackGoodsWorkOrder(gwoAdd.id, client);

    const gwoReplace = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/goods-work-orders', {
        storeId: DEMO_IDS.storeXuhui,
        housingId: created.id,
        roomId: room1.id,
        targetRoomId: room2.id,
        roomAddress: room1Addr,
        operationType: 'REPLACE_ITEM',
        channelSource: 'MOVE_FROM_OTHER_ROOM',
        itemName: '实木书桌',
        quantity: 1,
        unitPrice: '600.00',
      }),
      [200, 201],
    );
    tracker.trackGoodsWorkOrder(gwoReplace.id, client);

    // 4. Patrol rule -> create/execute patrol task -> issue found -> convert to repair work order
    const patrolRule = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/patrol/rules', {
        ruleName: `S3管家巡房-${uniqueTag('').slice(-5)}`,
        businessType: 'CENTRALIZED',
        storeId: DEMO_IDS.storeXuhui,
        cycleType: 'MONTHLY',
        ruleMode: 'BUTLER_ALL',
        butlerMemberId: butler.id,
        checklistItems: [{ itemName: '卫浴防水检查', required: true }],
        assigneeName: butler.displayName,
        isActive: true,
      }),
      [200, 201],
    );
    tracker.trackPatrolRule(patrolRule.id, client);

    const patrolTask = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/patrol/tasks', {
        ruleId: patrolRule.id,
        housingId: created.id,
        roomId: room1.id,
        roomAddress: room1Addr,
        storeId: DEMO_IDS.storeXuhui,
        butlerMemberId: butler.id,
        triggerMode: 'MANUAL',
        inspectorName: butler.displayName,
        scheduledDate: '2026-12-01',
      }),
      [200, 201],
    );
    tracker.trackPatrolTask(patrolTask.id, client);

    assertApiSuccess(
      await client.post(`/api/v1/patrol/tasks/${patrolTask.id}/complete`, {
        status: 'ISSUE_FOUND',
        score: 75,
        checkResults: [{ itemName: '卫浴防水检查', passed: false, note: '淋浴房玻璃胶渗水' }],
        issueSummary: '淋浴房玻璃胶渗水需返修',
      }),
      200,
    );

    const repairConv = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/patrol/tasks/${patrolTask.id}/convert-repair`, {}),
      200,
    );
    tracker.trackWorkOrder(repairConv.workOrderId, client);
    expect(repairConv.workOrderId).toBeTruthy();

    // Verify room profile aggregates decorate report, goods work orders, and converted repair order
    const profile = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/rooms/${room1.id}/profile`), 200);
    expect((profile.decorateReports as Array<Record<string, any>>).some((d) => d.id === deco.id)).toBe(true);
    expect((profile.goodsWorkOrders as Array<Record<string, any>>).some((g) => g.id === gwoAdd.id)).toBe(true);
    expect((profile.repairOrders as Array<Record<string, any>>).some((w) => w.id === repairConv.workOrderId)).toBe(true);
  });

  it('S4: 门店架构调整与流水隔离: 临时源/目标门店与业务员 -> 整/合租房源与出房账单流水 -> 批量业务员替换 -> 门店转移 -> 验证 houseCode 与历史流水保持原样且房态归属新店', async () => {
    const { client } = await clientFor('adminAlpha');
    assertApiSuccess(await client.put('/api/v1/auth/work-context', { mode: 'COMPANY' }), 200);
    const sourceStore = await createTempStoreAndGroup(client, tracker, 's4-src');
    const targetStore = await createTempStoreAndGroup(client, tracker, 's4-dst');
    await configureStoreHouseCodePrefix(client, tracker, targetStore.storeId, ['WHOLE', 'JOINT'], 'S4-');
    const staffOld = await createTempStaff(client, tracker, { storeId: sourceStore.storeId, label: 's4old' });
    const staffNew = await createTempStaff(client, tracker, { storeId: targetStore.storeId, label: 's4new' });

    const codeWhole = uniqueTag('WH-S4');
    const codeJoint = uniqueTag('JT-S4');

    const hWhole = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: sourceStore.storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: codeWhole,
        doorNumber: uniqueTag('S4-W'),
        roomCount: 1,
        defaultPricingAmount: '3800.00',
        ownerFloorPrice: '3000.00',
        salesmanMemberId: staffOld.id,
      }),
      [200, 201],
    );
    tracker.trackHousing(hWhole.id, client);

    const hJoint = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: sourceStore.storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'JOINT',
        houseCode: codeJoint,
        doorNumber: uniqueTag('S4-J'),
        roomCount: 2,
        defaultPricingAmount: '2200.00',
        ownerFloorPrice: '3200.00',
        salesmanMemberId: staffOld.id,
      }),
      [200, 201],
    );
    tracker.trackHousing(hJoint.id, client);

    const hWholeDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${hWhole.id}`), 200);
    const wholeRoom = hWholeDetail.rooms[0]!;

    // Sign tenant contract & settle first bill to generate historical FinanceFlowRecord on sourceStore
    const contract = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: hWhole.id,
        roomId: wholeRoom.id,
        salesmanMemberId: staffOld.id,
        counterpartyName: 'S4结算租客',
        counterpartyPhone: uniquePhone(),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '3800.00',
        depositMoney: '3800.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(contract.id, client);

    assertApiSuccess(
      await client.post(`/api/v1/contracts/${contract.id}/sign`, {
        signMode: 'PAPER_UPLOAD',
        paperFileUrls: ['https://example.com/s4.pdf'],
      }),
      200,
    );
    await approvePendingByEntity(client, contract.id, 'TENANT_AFTER_SIGN');

    const bills = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/finance/bills', {
        query: { storeId: sourceStore.storeId, pageSize: 50 },
      }),
      200,
    );
    const targetBill = bills.find((b) => b.contractId === contract.id);
    expect(targetBill).toBeTruthy();

    const flow = assertApiSuccess(
      await client.post<Record<string, any>>(
        `/api/v1/finance/bills/${targetBill!.id}/settle`,
        {
          paymentMethodCode: 'wechat_pay',
          tradeAmount: targetBill!.debtAmount,
          transactionAt: new Date().toISOString(),
          evidencePictureUrls: ['https://example.com/receipt.png'],
          version: targetBill!.version,
        },
        { headers: { 'Idempotency-Key': `s4-settle-${randomUUID()}` } },
      ),
      200,
    );

    // Batch salesman transfer (BOTH sides) for WHOLE & JOINT
    assertApiSuccess(
      await client.post('/api/v1/housings/batch-salesman', {
        businessType: 'WHOLE',
        transferSide: 'BOTH',
        oldSalesmanMemberId: staffOld.id,
        newSalesmanMemberId: staffNew.id,
      }),
      [200, 201],
    );
    assertApiSuccess(
      await client.post('/api/v1/housings/batch-salesman', {
        businessType: 'JOINT',
        transferSide: 'BOTH',
        oldSalesmanMemberId: staffOld.id,
        newSalesmanMemberId: staffNew.id,
      }),
      [200, 201],
    );

    // Store transfer WHOLE & JOINT from sourceStore -> targetStore
    assertApiSuccess(
      await client.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'WHOLE',
        beforeStoreId: sourceStore.storeId,
        afterStoreId: targetStore.storeId,
      }),
      [200, 201],
    );
    assertApiSuccess(
      await client.post('/api/v1/housings/transfer-store', {
        transferType: 1,
        businessType: 'JOINT',
        beforeStoreId: sourceStore.storeId,
        afterStoreId: targetStore.storeId,
      }),
      [200, 201],
    );

    // Verify invariants:
    // 1. houseCode untouched
    const wAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${hWhole.id}`), 200);
    const jAfter = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${hJoint.id}`), 200);
    expect(wAfter.houseCode).toBe(codeWhole);
    expect(jAfter.houseCode).toBe(codeJoint);
    expect(wAfter.storeId).toBe(targetStore.storeId);
    expect(jAfter.storeId).toBe(targetStore.storeId);
    expect(wAfter.salesmanMemberId).toBe(staffNew.id);

    // 2. Historical FinanceFlowRecord preserves original sourceStore.storeId
    const srcFlows = assertApiSuccess(
      await client.get<Array<Record<string, any>>>('/api/v1/finance/flows', {
        query: { storeId: sourceStore.storeId, pageSize: 50 },
      }),
      200,
    );
    expect(srcFlows.some((f) => f.id === flow.id)).toBe(true);

    // 3. Target store room statistics now include all 3 rooms (1 leased WHOLE + 2 vacant JOINT)
    const dstStats = assertApiSuccess(
      await client.get<Record<string, any>>('/api/v1/rooms/statistics', {
        query: { storeId: targetStore.storeId },
      }),
      200,
    );
    expect(dstStats.totalRooms).toBe(3);
    expect(dstStats.leasedRooms).toBe(1);
    expect(dstStats.vacantRooms).toBe(2);
  });

  it('S5: CRM 线索到租客签约全闭环: 储备房源录入/审批/转化 + 储备客源录入/跟进/公转私/批量换业务员 -> 转化登记租客 -> 校验收出房业绩归属', async () => {
    const { client } = await clientFor('adminAlpha');
    const inSalesman = await createTempStaff(client, tracker, { label: 's5in' });
    const outSalesman = await createTempStaff(client, tracker, { label: 's5out' });

    // 1. Reserve Housing -> assign/approve -> convert to formal housing
    const rh = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/crm/reserve-housings', {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `S5储备物业-${uniqueTag('RH')}`,
        ownerSurname: '林业主',
        ownerPhone: uniquePhone(),
        sourceChannelCode: '老客户转介绍',
        expectedPrice: '3200.00',
      }),
      [200, 201],
    );
    tracker.trackReserveHousing(rh.id, client);

    await client.post('/api/v1/crm/reserve-housings/batch-salesman', {
      operationId: randomUUID(),
      targetType: 'RESERVE_HOUSING',
      ids: [rh.id],
      newSalesmanMemberId: inSalesman.id,
    });

    assertApiSuccess(
      await client.post(`/api/v1/crm/reserve-housings/${rh.id}/submit-approval`, {}),
      200,
    );
    await approvePendingByEntity(client, rh.id, 'RESERVE_HOUSING');

    const converted = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/crm/reserve-housings/${rh.id}/convert`, {
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: uniqueTag('S5-202'),
        roomNumber: '整套',
        pricingAmount: '3900.00',
        ownerFloorPrice: '3200.00',
      }),
      200,
    );
    tracker.trackHousing(converted.housingId, client);

    // 2. Reserve Customer: public (2) -> follow-up -> public-to-private (1) -> batch salesman transfer
    const custPhone = uniquePhone();
    const rc = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/crm/reserve-customers', {
        storeId: DEMO_IDS.storePudong,
        clientSurname: '吴线索',
        salutation: '先生',
        phone: custPhone,
        seekRentAddress: '浦东张江',
        businessType: 'WHOLE',
        sourceChannelCode: '58同城',
        minMoney: '3500.00',
        maxMoney: '4200.00',
        publicOrPrivate: 2,
      }),
      [200, 201],
    );
    tracker.trackReserveCustomer(rc.id, client);

    assertApiSuccess(
      await client.patch(`/api/v1/crm/reserve-customers/${rc.id}`, {
        publicOrPrivate: 1,
        followUpNow: true,
        followUpNote: '客户已看房，拟签约整租房源',
      }),
      200,
    );

    assertApiSuccess(
      await client.post('/api/v1/crm/reserve-customers/batch-salesman', {
        targetType: 'RESERVE_CUSTOMER',
        ids: [rc.id],
        newSalesmanMemberId: outSalesman.id,
      }),
      [200, 201],
    );

    // 3. Convert reserve customer to tenant contract -> auto-inherits channel & out-salesman
    const contract = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: converted.housingId,
        roomId: converted.roomId,
        reservedCustomerId: rc.id,
        counterpartyName: '吴线索',
        name: '吴线索',
        counterpartyPhone: custPhone,
        phone: custPhone,
        contractStart: '2026-12-01',
        leaseStarttime: '2026-12-01',
        contractEnd: '2027-11-30',
        leaseEndtime: '2027-11-30',
        rentPrice: '3900.00',
        leasePrice: '3900.00',
        depositMoney: '3900.00',
        paymentMethodCode: 'monthly',
        paymentMethod: 1,
      }),
      [200, 201],
    );
    tracker.trackContract(contract.id, client);

    assertApiSuccess(
      await client.post(`/api/v1/contracts/${contract.id}/sign`, {
        signMode: 'PAPER_UPLOAD',
        paperFileUrls: ['https://example.com/s5.pdf'],
      }),
      200,
    );
    await approvePendingByEntity(client, contract.id, 'TENANT_AFTER_SIGN');

    expect(contract.channelDicId).toBe('58同城');
    expect(contract.salesmanMemberId).toBe(outSalesman.id);

    const formalHousing = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/housings/${converted.housingId}`),
      200,
    );
    expect(formalHousing.salesmanMemberId).toBe(inSalesman.id);

    const rankings = assertApiSuccess(await client.get<Record<string, any>>('/api/v1/crm/rankings'), 200);
    expect(Array.isArray(rankings.rankings)).toBe(true);
  });

  it('S6: 核验门禁与智能硬件异常协同闭环: 批量核验提交/通过 -> 登记租客 -> 绑定4设备 -> 下发/冻结密码 -> 异常告警通知角色拆分 + 酒店订单房型下单与退房', async () => {
    const { client } = await clientFor('adminAlpha');
    const butler = await createTempStaff(client, tracker, { label: 's6bt' });
    const inSalesman = await createTempStaff(client, tracker, { label: 's6in' });
    const outSalesman = await createTempStaff(client, tracker, { label: 's6out' });

    const created = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/housings', {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'CENTRALIZED',
        trustType: 'SELF_OWNED',
        houseCode: uniqueTag('JZ-S6'),
        doorNumber: uniqueTag('S6-C栋'),
        roomCount: 1,
        defaultPricingAmount: '3000.00',
        salesmanMemberId: inSalesman.id,
        butlerMemberId: butler.id,
        roomTypes: [
          {
            roomTypeName: '商务标准间',
            pricingAmount: '3000.00',
            roomNumbers: ['601'],
          },
        ],
      }),
      [200, 201],
    );
    tracker.trackHousing(created.id, client);
    const hDetail = assertApiSuccess(await client.get<Record<string, any>>(`/api/v1/housings/${created.id}`), 200);
    const room = hDetail.rooms[0]!;
    const roomAddr = `${hDetail.communityName} ${hDetail.doorNumber} · ${room.roomNumber}`;

    // 1. Batch verify & file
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
    assertApiSuccess(await client.post(`/api/v1/property-verify/${verifyId}/filing`, {}), 200);

    // 2. Register & sign tenant contract
    const contract = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/contracts', {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'CENTRALIZED',
        housingId: created.id,
        roomId: room.id,
        salesmanMemberId: outSalesman.id,
        counterpartyName: '周智能租客',
        counterpartyPhone: uniquePhone(),
        contractStart: '2026-12-01',
        contractEnd: '2027-11-30',
        rentPrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethodCode: 'monthly',
      }),
      [200, 201],
    );
    tracker.trackContract(contract.id, client);
    assertApiSuccess(
      await client.post(`/api/v1/contracts/${contract.id}/sign`, {
        signMode: 'PAPER_UPLOAD',
        paperFileUrls: ['https://example.com/s6.pdf'],
      }),
      200,
    );
    await approvePendingByEntity(client, contract.id, 'TENANT_AFTER_SIGN');

    // 3. Bind 4 IoT devices (SMART_LOCK, ELECTRICITY_METER, COLD_WATER_METER, HOT_WATER_METER)
    const vendors = assertApiSuccess(await client.get<Array<Record<string, any>>>('/api/v1/iot/vendor-accounts'), 200);
    let vendorAccountId = vendors[0]?.id as string | undefined;
    if (!vendorAccountId) {
      const brands = assertApiSuccess(await client.get<Array<Record<string, any>>>('/api/v1/iot/brands'), 200);
      const va = assertApiSuccess(
        await client.post<Record<string, any>>('/api/v1/iot/vendor-accounts', {
          brandNo: brands[0]!.brandNo,
          accountAlias: uniqueTag('s6-iot'),
          credentialPlaceholder: 'e2e-token',
          applicableStoreIds: [DEMO_IDS.storePudong],
        }),
        [200, 201],
      );
      vendorAccountId = va.id;
    }

    const boundDevices: Record<string, string> = {};
    for (const dt of ['SMART_LOCK', 'ELECTRICITY_METER', 'COLD_WATER_METER', 'HOT_WATER_METER'] as const) {
      const dev = assertApiSuccess(
        await client.post<Record<string, any>>('/api/v1/iot/devices', {
          vendorAccountId,
          storeId: DEMO_IDS.storePudong,
          housingId: created.id,
          roomId: room.id,
          deviceType: dt,
          deviceSerialNo: uniqueTag(`S6-${dt.slice(0, 4)}`).toUpperCase(),
          payModel: dt === 'SMART_LOCK' ? null : 'PREPAID',
          unitPrice: dt === 'SMART_LOCK' ? null : '1.0000',
          autoAuthorizeFlag: true,
        }),
        [200, 201],
      );
      tracker.trackIotDevice(dev.id, client);
      boundDevices[dt] = dev.id;
    }

    // 4. Issue lock password & toggle freeze
    const pwd = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/iot/devices/${boundDevices['SMART_LOCK']}/passwords`, {
        holderName: '周智能租客',
        authMode: 1,
        passwordType: 1,
        passcodePlain: '654321',
        contractId: contract.id,
        validStartAt: '2026-12-01T00:00:00Z',
        validEndAt: '2027-11-30T23:59:59Z',
      }),
      [200, 201],
    );
    const frozenPwd = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/iot/passwords/${pwd.id}/toggle-freeze`, {}),
      200,
    );
    expect(frozenPwd.status).toBe('FROZEN');

    // 5. Abnormal notification target split across 管家 / 收房业务员 / 出房业务员
    assertApiSuccess(
      await client.put('/api/v1/iot/utility-rules', {
        scopeType: 'ROOM',
        scopeId: room.id,
        utilityType: 'ELECTRICITY_METER',
        payModel: 'PREPAID',
        accountMode: 'DEVICE',
        basePrice: '1.0000',
        surchargePrice: '0.0000',
        abnormalNotifyRoles: ['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN'],
      }),
      200,
    );
    const notifyTargets = assertApiSuccess(
      await client.get<Record<string, any>>(`/api/v1/iot/devices/${boundDevices['ELECTRICITY_METER']}/notify-targets`),
      200,
    );
    expect(notifyTargets.butlerMemberId).toBe(butler.id);
    expect(notifyTargets.inSalesmanMemberId).toBe(inSalesman.id);
    expect(notifyTargets.outSalesmanMemberId).toBe(outSalesman.id);

    // 6. Hotel order linked to centralized roomTypeName -> CHECK_IN -> CHECK_OUT (postToFinance)
    const hotelOrder = assertApiSuccess(
      await client.post<Record<string, any>>('/api/v1/hotel-orders', {
        roomId: room.id,
        roomTypeName: '商务标准间',
        roomAddress: roomAddr,
        storeId: DEMO_IDS.storePudong,
        channelSource: 'MEITUAN',
        guestName: '短租旅客',
        guestPhone: uniquePhone(),
        checkInDate: '2026-12-20',
        checkOutDate: '2026-12-22',
        nightlyRate: '220.00',
        depositAmount: '200.00',
        paidAmount: '440.00',
      }),
      [200, 201],
    );
    tracker.trackHotelOrder(hotelOrder.id, client);
    expect(hotelOrder.nights).toBe(2);

    const checkedIn = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/hotel-orders/${hotelOrder.id}/transition`, {
        action: 'CHECK_IN',
      }),
      200,
    );
    expect(checkedIn.orderStatus).toBe('CHECKED_IN');

    const checkedOut = assertApiSuccess(
      await client.post<Record<string, any>>(`/api/v1/hotel-orders/${hotelOrder.id}/transition`, {
        action: 'CHECK_OUT',
        postToFinance: true,
      }),
      200,
    );
    expect(checkedOut.orderStatus).toBe('CHECKED_OUT');
    expect(checkedOut.financeBillId).toBeTruthy();
  });
});

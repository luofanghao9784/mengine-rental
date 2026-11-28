import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@mengine/domain-rules';
import { AUTH_CODES } from '@mengine/contracts';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const VIEW_FLAGS = [
  'viewHouseJoePrice',
  'viewTenantsPhone',
  'viewTenantsName',
  'viewIdCard',
  'viewLeasePrice',
  'viewTenantsDepositMoney',
  'viewHouseDepositMoney',
  'viewHouseName',
  'viewHousePhone',
  'viewTransferBank',
  'viewAccountNumber',
  'viewTransferAccounts',
  'viewTenantsHelperName',
  'viewTenantsSalesmanName',
  'viewTenantsOtherPhone',
  'viewIdAddress',
  'viewPayInfo',
  'viewCohabit',
  'viewTenantsChannelDicName',
  'viewTenantsContractNature',
  'viewLeaseStarttime',
  'viewLeaseEndtime',
  'viewGiveDays',
] as const;

function viewFlags(on: string[] = []): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const key of VIEW_FLAGS) flags[key] = on.includes(key);
  return flags;
}

function coreSlice() {
  return {
    landlordFields: { bankCardNo: false, landlordPhone: false, landlordName: false },
    tenantFields: { tenantPhone: false, tenantName: false, idNumber: false },
    creatorSelfBypass: false,
    salesmanSelfBypass: false,
    butlerSelfBypass: false,
  };
}

function visiblePolicy(storeIds: string[]) {
  return {
    viewRefineDataMode: 1,
    primaryScopeMode: 'ALL',
    canSeeCityIds: [],
    canSeeStoreIds: storeIds,
    canSeeStoreGroupIds: [],
    canSeeOtherDepositStatus: true,
    canSeeOtherTreatCheckOut: true,
    canSeeOtherTreatBarter: true,
    canSeeOtherTreatSublease: true,
    canSeeRoomIsFreeze: true,
    otherStoreCityIds: [],
    otherStoreIds: [],
    otherStoreGroupIds: [],
    otherStoreNotRented: true,
    otherStoreOneselfDepositStatus: true,
    otherStoreOneselfAlreadyRented: true,
    otherStoreOneselfAlreadyRecv: true,
    otherStoreOtherTreatCheckOut: true,
    otherStoreOtherTreatBarter: true,
    otherStoreOtherTreatSublease: true,
    otherStoreRoomIsFreeze: true,
  };
}

interface WorkOrderAmountRow {
  id: string;
  orderNo: string;
  description: string;
  collectCost: string;
  partsCost?: string;
}

interface RoomProfileBody {
  repairOrders: WorkOrderAmountRow[];
  cleaningOrders: WorkOrderAmountRow[];
}

interface ClassicBundleBody {
  repairs: WorkOrderAmountRow[];
  cleanings: WorkOrderAmountRow[];
  renovationRecords: WorkOrderAmountRow[];
}

describe('房间详情 / 经典分栏的工单金额遮蔽', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  const tokens: Record<string, string> = {};
  const userIds: string[] = [];
  const memberIds: string[] = [];
  const positionIds: string[] = [];
  const housingIds: string[] = [];
  const roomIds: string[] = [];
  const orderIds: string[] = [];
  const stamp = Date.now().toString().slice(-6);
  let housingId = '';
  let roomId = '';

  function requirePassword(): string {
    const value = process.env.E2E_SEED_PASSWORD;
    if (!value) throw new Error('E2E_SEED_PASSWORD must be set for property-work-order-amount-mask.spec.ts');
    return value;
  }

  async function req(
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    opts?: { token?: string; body?: unknown },
  ) {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = res.body;
    const json = text
      ? (JSON.parse(text) as { data?: unknown; error?: { message?: string } })
      : null;
    return { status: res.statusCode, json };
  }

  async function reqBinary(url: string, token: string) {
    const res = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, buffer: res.rawPayload };
  }

  async function createStaff(input: {
    key: string;
    roleName: string;
    storeId: string;
    authCodes: string[];
  }) {
    const password = requirePassword();
    const created = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `WOM${input.key}${stamp}`.slice(0, 32),
        roleName: `测试-勿用 ${input.roleName}${stamp}`,
        dataRange: 'STORE',
        viewHousingDataMode: 1,
        authCodes: input.authCodes,
        fieldMaskingConfig: viewFlags([]),
        corePermissions: {
          WHOLE: coreSlice(),
          JOINT: coreSlice(),
          CENTRALIZED: coreSlice(),
        },
        visibleRangePolicy: visiblePolicy([input.storeId]),
      },
    });
    expect(created.status).toBe(201);
    const positionId = (created.json?.data as { id: string }).id;
    positionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    memberIds.push(memberId);
    const username = `wo.mask.${input.key}.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: `测试-勿用 ${input.roleName}`,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(password),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: `测试-勿用 ${input.roleName}`,
          userNumber: `WOM${input.key}${stamp}`.slice(0, 20),
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: input.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    tokens[input.key] = (login.json?.data as { tokens: { accessToken: string } }).tokens.accessToken;
  }

  async function createOrder(input: {
    kind: 'REPAIR' | 'CLEANING' | 'PATROL';
    description: string;
    collectCost: string;
    partsCost?: string;
    categoryCode?: string;
  }) {
    const created = await req('POST', '/api/v1/work-orders', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        roomId,
        kind: input.kind,
        source: 'PC',
        categoryCode: input.categoryCode ?? null,
        description: input.description,
        directEnterRepair: false,
        responsibility: 'TENANT',
        collectCost: input.collectCost,
        partsCost: input.partsCost ?? '0.00',
      },
    });
    expect(created.status).toBe(201);
    const id = (created.json?.data as { id: string }).id;
    orderIds.push(id);
    return id;
  }

  beforeAll(async () => {
    const password = requirePassword();
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password, companyId: DEMO_IDS.companyAlpha },
    });
    expect(adminLogin.status).toBe(200);
    adminToken = (adminLogin.json?.data as { tokens: { accessToken: string } }).tokens.accessToken;
    const adminScope = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect(adminScope.status).toBe(200);

    await createStaff({
      key: 'noview',
      roleName: '房屋详情无金额',
      storeId: DEMO_IDS.storePudong,
      authCodes: [AUTH_CODES.LEASE_HOUSING_VIEW, AUTH_CODES.WORKORDER_REPAIR_MANAGE],
    });
    await createStaff({
      key: 'withview',
      roleName: '房屋详情有金额',
      storeId: DEMO_IDS.storePudong,
      authCodes: [
        AUTH_CODES.LEASE_HOUSING_VIEW,
        AUTH_CODES.WORKORDER_REPAIR_MANAGE,
        AUTH_CODES.FINANCE_BILL_VIEW,
      ],
    });
    await createStaff({
      key: 'otherstore',
      roleName: '房屋详情他店',
      storeId: DEMO_IDS.storeXuhui,
      authCodes: [
        AUTH_CODES.LEASE_HOUSING_VIEW,
        AUTH_CODES.WORKORDER_REPAIR_MANAGE,
        AUTH_CODES.FINANCE_BILL_VIEW,
      ],
    });

    const housing = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode: `WOM${stamp}`.slice(0, 32),
        doorNumber: `测试-勿用戊${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '2800.00',
        ownerFloorPrice: '2200.00',
      },
    });
    expect(housing.status).toBe(201);
    housingId = (housing.json?.data as { id: string }).id;
    housingIds.push(housingId);
    const detail = await req('GET', `/api/v1/housings/${housingId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    const createdRoomId = (detail.json?.data as { rooms: Array<{ id: string }> }).rooms[0]?.id;
    expect(createdRoomId).toMatch(/^[0-9a-f-]{36}$/);
    roomId = createdRoomId as string;
    roomIds.push(roomId);

    await createOrder({
      kind: 'REPAIR',
      description: `测试-勿用 遮蔽维修${stamp}`,
      collectCost: '200.00',
      partsCost: '80.00',
      categoryCode: '水管',
    });
    await createOrder({
      kind: 'CLEANING',
      description: `测试-勿用 遮蔽保洁${stamp}`,
      collectCost: '60.00',
    });
    await createOrder({
      kind: 'PATROL',
      description: `测试-勿用 遮蔽装修${stamp}`,
      collectCost: '45.00',
      categoryCode: 'DECORATION',
    });
  });

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (orderIds.length > 0) {
          await tx.approvalInstance.deleteMany({ where: { bizEntityId: { in: orderIds } } });
          await tx.repairWorkOrder.deleteMany({ where: { id: { in: orderIds } } });
        }
        if (roomIds.length > 0) await tx.room.deleteMany({ where: { id: { in: roomIds } } });
        if (housingIds.length > 0) await tx.housing.deleteMany({ where: { id: { in: housingIds } } });
        if (memberIds.length > 0) await tx.companyMember.deleteMany({ where: { id: { in: memberIds } } });
        if (positionIds.length > 0) await tx.positionRole.deleteMany({ where: { id: { in: positionIds } } });
      });
      if (userIds.length > 0) {
        await tenantPrisma.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
      }
    }
    if (app) await app.close();
  });

  it('无金额权限读房间详情，工单金额是掩码，编号与描述仍可见', async () => {
    const res = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: tokens.noview });
    expect(res.status).toBe(200);
    const body = res.json?.data as RoomProfileBody;
    expect(body.repairOrders).toHaveLength(1);
    expect(body.cleaningOrders).toHaveLength(2);
    expect(body.repairOrders[0]?.collectCost).toBe('***');
    expect(body.repairOrders[0]?.partsCost).toBe('***');
    expect(body.repairOrders[0]?.orderNo.length > 0).toBe(true);
    expect(body.repairOrders[0]?.description).toBe(`测试-勿用 遮蔽维修${stamp}`);
    for (const row of body.cleaningOrders) {
      expect(row.collectCost).toBe('***');
      expect(row.description.startsWith('测试-勿用 遮蔽')).toBe(true);
    }
  });

  it('有金额权限读房间详情，工单金额是手写字面量明文', async () => {
    const res = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: tokens.withview });
    expect(res.status).toBe(200);
    const body = res.json?.data as RoomProfileBody;
    expect(body.repairOrders).toHaveLength(1);
    expect(body.repairOrders[0]?.collectCost).toBe('200.00');
    expect(body.repairOrders[0]?.partsCost).toBe('80.00');
    const byDescription = new Map(body.cleaningOrders.map((row) => [row.description, row.collectCost]));
    expect(byDescription.get(`测试-勿用 遮蔽保洁${stamp}`)).toBe('60.00');
    expect(byDescription.get(`测试-勿用 遮蔽装修${stamp}`)).toBe('45.00');
  });

  it('经典分栏双向权限：无金额权限掩码，有金额权限明文', async () => {
    const hidden = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: tokens.noview });
    expect(hidden.status).toBe(200);
    const hiddenBody = hidden.json?.data as ClassicBundleBody;
    expect(hiddenBody.repairs).toHaveLength(1);
    expect(hiddenBody.cleanings).toHaveLength(1);
    expect(hiddenBody.renovationRecords).toHaveLength(1);
    expect(hiddenBody.repairs[0]?.collectCost).toBe('***');
    expect(hiddenBody.cleanings[0]?.collectCost).toBe('***');
    expect(hiddenBody.renovationRecords[0]?.collectCost).toBe('***');

    const visible = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: tokens.withview });
    expect(visible.status).toBe(200);
    const visibleBody = visible.json?.data as ClassicBundleBody;
    expect(visibleBody.repairs[0]?.collectCost).toBe('200.00');
    expect(visibleBody.cleanings[0]?.collectCost).toBe('60.00');
    expect(visibleBody.renovationRecords[0]?.collectCost).toBe('45.00');
  });

  it('他店和他公司读不到这两个接口的数据', async () => {
    const otherStoreProfile = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: tokens.otherstore });
    expect(otherStoreProfile.status).toBe(404);
    const otherStoreBundle = await req(
      'GET',
      `/api/v1/housings/${housingId}/classic-bundle`,
      { token: tokens.otherstore },
    );
    expect(otherStoreBundle.status).toBe(404);

    const password = requirePassword();
    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    const betaToken = (betaLogin.json?.data as { tokens: { accessToken: string } }).tokens.accessToken;
    const betaScope = await req('PUT', '/api/v1/auth/work-context', {
      token: betaToken,
      body: { mode: 'COMPANY' },
    });
    expect(betaScope.status).toBe(200);
    const betaProfile = await req('GET', `/api/v1/rooms/${roomId}/profile`, { token: betaToken });
    expect(betaProfile.status).toBe(404);
    const betaBundle = await req('GET', `/api/v1/housings/${housingId}/classic-bundle`, { token: betaToken });
    expect(betaBundle.status).toBe(404);
  });

  it('创建时间相同的工单跨 100 条分页与导出都不重不漏', async () => {
    const sameCreatedAt = new Date('2026-11-20T02:00:00.000Z');
    const tieTag = `测试-勿用 同秒分页${stamp}`;
    const tieRows: Array<{ id: string; orderNo: string }> = [];
    const total = 130;
    for (let index = 0; index < total; index += 1) {
      tieRows.push({
        id: randomUUID(),
        orderNo: `GD-TIE-${stamp}-${String(index).padStart(3, '0')}`,
      });
    }
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.repairWorkOrder.createMany({
        data: tieRows.map((row) => ({
          id: row.id,
          companyId: DEMO_IDS.companyAlpha,
          orderNo: row.orderNo,
          storeId: DEMO_IDS.storePudong,
          roomId,
          kind: 'REPAIR' as const,
          source: 'PC' as const,
          description: `${tieTag} ${row.orderNo}`,
          responsibility: 'TENANT' as const,
          collectCost: '1.00',
          partsCost: '0.00',
          createdAt: sameCreatedAt,
          updatedAt: sameCreatedAt,
        })),
      });
    });
    orderIds.push(...tieRows.map((row) => row.id));

    const query = `keyword=${encodeURIComponent(tieTag)}`;
    const page1 = await req('GET', `/api/v1/work-orders?${query}&page=1&pageSize=100`, { token: adminToken });
    const page2 = await req('GET', `/api/v1/work-orders?${query}&page=2&pageSize=100`, { token: adminToken });
    expect(page1.status).toBe(200);
    expect(page2.status).toBe(200);
    const page1Rows = (page1.json?.data ?? []) as WorkOrderAmountRow[];
    const page2Rows = (page2.json?.data ?? []) as WorkOrderAmountRow[];
    expect(page1Rows).toHaveLength(100);
    expect(page2Rows).toHaveLength(30);

    const pagedIds = [...page1Rows, ...page2Rows].map((row) => row.id);
    expect(new Set(pagedIds).size).toBe(total);
    expect(new Set(pagedIds)).toEqual(new Set(tieRows.map((row) => row.id)));

    // 创建时间完全相同，只能靠 id 次级键定序；接口必须稳定返回 createAt 相同的 id 降序。
    const expectedOrder = [...tieRows.map((row) => row.id)].sort().reverse();
    expect(pagedIds).toEqual(expectedOrder);

    const exported = await reqBinary(`/api/v1/work-orders/export?${query}`, adminToken);
    expect(exported.status).toBe(200);
    const sheet = XLSX.utils.sheet_to_json<Record<string, string>>(
      XLSX.read(exported.buffer, { type: 'buffer' }).Sheets['第1页'] as XLSX.WorkSheet,
    );
    const exportedOrderNos = sheet.map((row) => row['维修编号']);
    expect(exportedOrderNos).toHaveLength(total);
    expect(new Set(exportedOrderNos).size).toBe(total);
    expect(new Set(exportedOrderNos)).toEqual(new Set(tieRows.map((row) => row.orderNo)));
  });
});

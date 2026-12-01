import 'reflect-metadata';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { hashPassword } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { PATROL_PLAN_ROOM_LIMIT, splitPatrolPlanRooms } from '../src/modules/operations/qft-lease-extensions.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * 验收口径：docs/qft-replica/acceptance/batch3-patrol.md
 * 数量是手算字面量：4 套 × 3 天 = 12，5 套 × 3 天 = 15，4 套 × 5 个工作日 = 20。
 */

const SEED_PASSWORD = 'DemoPass123!';
const PRICE = '1000.00';

interface ApiResult {
  status: number;
  json: {
    data?: {
      id?: string;
      tokens?: { accessToken?: string };
      createdCount?: number;
      taskIds?: string[];
      roomCounts?: { CENTRALIZED: number; JOINT: number; WHOLE: number; total: number };
      dates?: string[];
      remindersDisconnected?: boolean;
      tasks?: TaskJson[];
      planRooms?: Array<{ id: string; communityName?: string }>;
      candidateButlers?: Array<{ id: string }>;
      butlerRoomCounts?: { CENTRALIZED: number; JOINT: number; WHOLE: number; total: number } | null;
      summary?: { pendingCount?: number; doneTotal?: number; cancelTotal?: number; totalTasks?: number };
      rules?: Array<{ id: string }>;
    };
    error?: { message?: string; code?: string };
  };
  buffer?: Buffer;
}

interface TaskJson {
  id: string;
  roomId: string | null;
  houseCode: string | null;
  propertyAddress: string | null;
  doorNumber: string | null;
  planName: string | null;
  repairStatus: string;
  cleaningStatus: string;
  roomAddress: string;
  status: string;
}

interface RoomFixture {
  id: string;
  housingId: string;
  businessType: 'CENTRALIZED' | 'JOINT' | 'WHOLE';
  storeId: string;
  doorNumber: string;
  roomNumber: string;
  communityName: string;
  houseCode: string;
  frozen: boolean;
}

describe('巡房计划对齐全房通', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  const stamp = Date.now().toString(36);
  const pudongName = `测试-勿用 浦东巡房${stamp}`;
  const xuhuiName = `测试-勿用 徐汇巡房${stamp}`;
  const hangzhouName = `测试-勿用 杭州巡房${stamp}`;
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdCommunityIds: string[] = [];
  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdRuleIds: string[] = [];
  const createdTaskIds: string[] = [];
  const createdWorkOrderIds: string[] = [];
  let hangzhouStoreId = '';

  let adminToken = '';
  let betaToken = '';
  let r2: { token: string; memberId: string };
  let r3: { token: string; memberId: string };
  let r4: { token: string; memberId: string };
  let r5: { token: string; memberId: string };
  let r6: { token: string; memberId: string };
  let r7: { token: string; memberId: string };
  let r8: { token: string; memberId: string };
  let noHousing: { token: string; memberId: string };
  let writer: { token: string; memberId: string };
  let repairer: { token: string; memberId: string };
  let butler: { token: string; memberId: string };
  let legacyButlerId = '';
  let housingButlerId = '';

  let qRooms: RoomFixture[] = [];
  let qFrozen: RoomFixture | undefined;
  let butlerRooms: RoomFixture[] = [];
  let xuhuiButlerRoom: RoomFixture | undefined;
  let legacyRooms: RoomFixture[] = [];
  let pudongScopeTaskId = '';
  let xuhuiScopeTaskId = '';
  let hangzhouScopeTaskId = '';
  let r4OwnTaskId = '';
  let r4HiddenTaskId = '';
  let r4ManagedTaskId = '';
  let r5VisibleTaskId = '';
  let r5HiddenTaskId = '';

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown },
  ): Promise<ApiResult> {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = res.body;
    return { status: res.statusCode, json: text ? (JSON.parse(text) as ApiResult['json']) : {} };
  }

  async function reqFile(url: string, token: string): Promise<ApiResult> {
    const res = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, json: {}, buffer: res.rawPayload };
  }

  function coreSlice(moneyVisible: boolean, butlerSelfBypass = false) {
    return {
      landlordFields: {
        landlordName: true,
        landlordPhone: false,
        landlordIdCard: false,
        landlordBankAccount: false,
        purchasePrice: moneyVisible,
        houseDeposit: moneyVisible,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: false,
        tenantIdCard: false,
        leasePrice: moneyVisible,
        tenantDeposit: moneyVisible,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass,
    };
  }

  function visibleRange(storeIds: string[], primaryScopeMode: 'ALL' | 'SELF_RELATED' = 'ALL') {
    return {
      viewRefineDataMode: 1,
      primaryScopeMode,
      canSeeCityIds: [],
      canSeeStoreIds: storeIds,
      canSeeStoreGroupIds: [],
      canSeeOtherDepositStatus: false,
      canSeeOtherTreatCheckOut: false,
      canSeeOtherTreatBarter: false,
      canSeeOtherTreatSublease: false,
      canSeeRoomIsFreeze: false,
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
    };
  }

  async function createStaff(input: {
    roleCode: string;
    roleName: string;
    dataRange: 'SELF' | 'STORE' | 'COMPANY';
    authCodes: string[];
    moneyVisible: boolean;
    storeId: string;
    departmentId: string;
    displayName: string;
    primaryScopeMode?: 'ALL' | 'SELF_RELATED';
    butlerSelfBypass?: boolean;
  }): Promise<{ token: string; memberId: string; positionId: string }> {
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: input.roleCode,
        roleName: input.roleName,
        dataRange: input.dataRange,
        viewHousingDataMode: 1,
        authCodes: input.authCodes,
        fieldMaskingConfig: {
          viewHouseJoePrice: input.moneyVisible,
          viewHouseDepositMoney: input.moneyVisible,
          viewLeasePrice: input.moneyVisible,
          viewTenantsDepositMoney: input.moneyVisible,
        },
        corePermissions: {
          WHOLE: coreSlice(input.moneyVisible, input.butlerSelfBypass),
          JOINT: coreSlice(input.moneyVisible, input.butlerSelfBypass),
          CENTRALIZED: coreSlice(input.moneyVisible, input.butlerSelfBypass),
        },
        visibleRangePolicy: visibleRange(input.storeId ? [input.storeId] : [], input.primaryScopeMode ?? 'ALL'),
      },
    });
    expect(pos.status, input.roleName).toBe(201);
    const positionId = pos.json.data?.id as string;
    createdPositionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    await prisma.runtime.userAccount.create({
      data: {
        id: userId,
        username: `${input.roleCode.toLowerCase()}@demo.local`,
        realName: input.displayName,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(SEED_PASSWORD),
        status: 'ACTIVE',
      },
    });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: input.displayName,
          userNumber: input.roleCode,
          departmentId: input.departmentId,
          storeId: input.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: `${input.roleCode.toLowerCase()}@demo.local`, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status, input.roleName).toBe(200);
    return { token: login.json.data?.tokens?.accessToken as string, memberId, positionId };
  }

  async function switchScope(token: string, body: { mode: 'STORE'; storeId: string } | { mode: 'CITY'; cityId: string } | { mode: 'COMPANY' }) {
    return req('PUT', '/api/v1/auth/work-context', { token, body });
  }

  async function makeRoom(input: {
    communityId: string;
    communityName: string;
    storeId: string;
    businessType: 'CENTRALIZED' | 'JOINT' | 'WHOLE';
    doorNumber: string;
    roomNumber: string;
    frozen: boolean;
    butlerMemberId?: string | null;
    houseCode: string;
  }): Promise<RoomFixture> {
    return prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const housing = await tx.housing.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          storeId: input.storeId,
          communityId: input.communityId,
          businessType: input.businessType,
          houseCode: input.houseCode,
          doorNumber: input.doorNumber,
          butlerMemberId: input.butlerMemberId ?? null,
        },
      });
      const room = await tx.room.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          housingId: housing.id,
          storeId: input.storeId,
          businessType: input.businessType,
          houseCode: input.houseCode,
          roomNumber: input.roomNumber,
          floorNumber: 2,
          pricingAmount: PRICE,
          isFrozen: input.frozen,
          butlerMemberId: input.butlerMemberId ?? null,
        },
      });
      createdHousingIds.push(housing.id);
      createdRoomIds.push(room.id);
      return {
        id: room.id,
        housingId: housing.id,
        businessType: input.businessType,
        storeId: input.storeId,
        doorNumber: input.doorNumber,
        roomNumber: input.roomNumber,
        communityName: input.communityName,
        houseCode: input.houseCode,
        frozen: input.frozen,
      };
    });
  }

  async function insertTask(input: {
    room: RoomFixture;
    address: string;
    butlerMemberId?: string | null;
    status?: string;
  }): Promise<string> {
    const id = randomUUID();
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.patrolTask.create({
        data: {
          id,
          companyId: DEMO_IDS.companyAlpha,
          taskNo: `XF-T-${id.slice(0, 8)}`,
          housingId: input.room.housingId,
          roomId: input.room.id,
          roomAddress: input.address,
          storeId: input.room.storeId,
          storeName: '测试-勿用 门店',
          inspectorName: '测试-勿用 张三',
          butlerMemberId: input.butlerMemberId ?? null,
          scheduledDate: new Date('2026-12-01'),
          status: input.status ?? 'PENDING',
          resultStatus: 'NOT_STARTED',
        },
      });
    });
    createdTaskIds.push(id);
    return id;
  }

  function trackPlan(result: ApiResult) {
    const id = result.json.data?.id;
    if (id) createdRuleIds.push(id);
    for (const taskId of result.json.data?.taskIds ?? []) createdTaskIds.push(taskId);
  }

  function housingBody(roomIds: string[], extra: Record<string, unknown> = {}) {
    return {
      planMode: 'BY_HOUSING',
      ruleName: `测试-勿用 按房源${stamp}`,
      businessType: 'CENTRALIZED',
      patrolType: 'CUSTOM',
      roomIds,
      includeFrozen: false,
      inspectorSource: 'CUSTOM',
      inspectorMemberId: DEMO_IDS.memberAlphaAdmin,
      itemConfig: { roomItemPreset: '日常巡房', checklistItems: [{ itemName: '日常巡房', required: true }] },
      dateStart: '2026-12-01',
      dateEnd: '2026-12-01',
      skipHolidays: false,
      planTimeStart: '09:00',
      planTimeEnd: '18:00',
      overdueRemind: 'NONE',
      abnormalRemind: 'NONE',
      ...extra,
    };
  }

  function exportCells(buffer: Buffer): string[] {
    const book = XLSX.read(buffer, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<(string | number | null)[]>(book.Sheets[book.SheetNames[0]], { header: 1 });
    return rows.flat().map((cell) => (cell == null ? '' : String(cell)));
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ logger: false }), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    adminToken = login.json.data?.tokens?.accessToken as string;
    const beta = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(beta.status).toBe(200);
    betaToken = beta.json.data?.tokens?.accessToken as string;

    const financeCodes = [
      'finance:bill:view',
      'finance:bill:create',
      'finance:flow:view',
      'lease:patrol:view',
      'lease:patrol:operate',
      'lease:housing:view',
      'lease:housing:write',
      'patrol_house_change_user',
    ];
    r2 = await createStaff({
      roleCode: `P18R2${stamp}`,
      roleName: `测试-勿用 财务${stamp}`,
      dataRange: 'COMPANY',
      authCodes: financeCodes,
      moneyVisible: true,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      displayName: '测试-勿用 财务',
    });
    r3 = await createStaff({
      roleCode: `P18R3${stamp}`,
      roleName: `测试-勿用 店长${stamp}`,
      dataRange: 'STORE',
      authCodes: financeCodes,
      moneyVisible: true,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 店长',
    });
    r4 = await createStaff({
      roleCode: `P18R4${stamp}`,
      roleName: `测试-勿用 业务员${stamp}`,
      dataRange: 'SELF',
      authCodes: ['lease:patrol:view', 'lease:housing:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 业务员',
    });
    r5 = await createStaff({
      roleCode: `P18R5${stamp}`,
      roleName: `测试-勿用 管家${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:patrol:view', 'lease:housing:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 管家',
      primaryScopeMode: 'SELF_RELATED',
      butlerSelfBypass: true,
    });
    r6 = await createStaff({
      roleCode: `P18R6${stamp}`,
      roleName: `测试-勿用 只读${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:patrol:view', 'lease:housing:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 只读',
    });
    r7 = await createStaff({
      roleCode: `P18R7${stamp}`,
      roleName: `测试-勿用 无模块${stamp}`,
      dataRange: 'STORE',
      authCodes: ['finance:flow:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 无模块',
    });
    r8 = await createStaff({
      roleCode: `P18R8${stamp}`,
      roleName: `测试-勿用 他店${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:patrol:view', 'lease:patrol:operate', 'lease:housing:view', 'lease:housing:write', 'patrol_house_change_user'],
      moneyVisible: true,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      displayName: '测试-勿用 他店',
    });
    noHousing = await createStaff({
      roleCode: `P18NH${stamp}`,
      roleName: `测试-勿用 无房源${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:patrol:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 无房源',
    });
    writer = await createStaff({
      roleCode: `P18WR${stamp}`,
      roleName: `测试-勿用 巡房人${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:patrol:view', 'lease:housing:view', 'lease:housing:write'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 巡房人',
    });
    repairer = await createStaff({
      roleCode: `P18RP${stamp}`,
      roleName: `测试-勿用 维修${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'workorder:repair:manage'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 维修',
    });
    butler = await createStaff({
      roleCode: `P18BT${stamp}`,
      roleName: `测试-勿用 计划管家${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 计划管家',
    });
    legacyButlerId = randomUUID();
    housingButlerId = randomUUID();
    createdMemberIds.push(legacyButlerId, housingButlerId);
    const legacyUser = randomUUID();
    const housingUser = randomUUID();
    createdUserIds.push(legacyUser, housingUser);
    await prisma.runtime.userAccount.createMany({
      data: [
        {
          id: legacyUser,
          username: `p18lg${stamp}@demo.local`,
          realName: '测试-勿用 旧管家',
          phoneEncrypted: `enc-${legacyUser}`,
          phoneHash: `ph-${legacyUser}`,
          phoneMasked: '138****0000',
          passwordHash: hashPassword(SEED_PASSWORD),
          status: 'ACTIVE',
        },
        {
          id: housingUser,
          username: `p18hb${stamp}@demo.local`,
          realName: '测试-勿用 房源管家',
          phoneEncrypted: `enc-${housingUser}`,
          phoneHash: `ph-${housingUser}`,
          phoneMasked: '138****0000',
          passwordHash: hashPassword(SEED_PASSWORD),
          status: 'ACTIVE',
        },
      ],
    });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const city = await tx.companyCity.findFirstOrThrow({ where: { id: DEMO_IDS.cityHangzhou } });
      const store = await tx.storeFront.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          cityId: city.id,
          storeCode: `P18HZ${stamp}`,
          storeName: `测试-勿用 杭州店${stamp}`,
        },
      });
      hangzhouStoreId = store.id;
      const communities = await Promise.all(
        [
          { name: pudongName, cityId: DEMO_IDS.cityShanghai },
          { name: xuhuiName, cityId: DEMO_IDS.cityShanghai },
          { name: hangzhouName, cityId: DEMO_IDS.cityHangzhou },
        ].map((item) =>
          tx.propertyCommunity.create({
            data: { companyId: DEMO_IDS.companyAlpha, cityId: item.cityId, communityName: item.name, address: '测试-勿用 地址' },
          }),
        ),
      );
      createdCommunityIds.push(...communities.map((item) => item.id));
      await tx.companyMember.createMany({
        data: [
          {
            id: legacyButlerId,
            companyId: DEMO_IDS.companyAlpha,
            userId: legacyUser,
            displayName: '测试-勿用 旧管家',
            userNumber: `P18LG${stamp}`,
            departmentId: DEMO_IDS.deptAlphaPudong,
            storeId: DEMO_IDS.storePudong,
            positionId: (await tx.companyMember.findFirstOrThrow({ where: { id: DEMO_IDS.memberAlphaAdmin } })).positionId,
            employmentStatus: 'ACTIVE',
          },
          {
            id: housingButlerId,
            companyId: DEMO_IDS.companyAlpha,
            userId: housingUser,
            displayName: '测试-勿用 房源管家',
            userNumber: `P18HB${stamp}`,
            departmentId: DEMO_IDS.deptAlphaPudong,
            storeId: DEMO_IDS.storePudong,
            positionId: (await tx.companyMember.findFirstOrThrow({ where: { id: DEMO_IDS.memberAlphaAdmin } })).positionId,
            employmentStatus: 'ACTIVE',
          },
        ],
      });
    });

    const pudongCommunityId = createdCommunityIds[0];
    const xuhuiCommunityId = createdCommunityIds[1];
    const hangzhouCommunityId = createdCommunityIds[2];
    qRooms = [];
    for (let index = 0; index < 5; index += 1) {
      qRooms.push(
        await makeRoom({
          communityId: pudongCommunityId,
          communityName: pudongName,
          storeId: DEMO_IDS.storePudong,
          businessType: 'CENTRALIZED',
          doorNumber: `勿用Q${index}`,
          roomNumber: `Q${index}`,
          frozen: index === 4,
          houseCode: `P18Q${stamp}${index}`,
        }),
      );
    }
    qFrozen = qRooms[4];
    butlerRooms = [];
    for (const [index, businessType] of (['CENTRALIZED', 'JOINT', 'WHOLE'] as const).entries()) {
      butlerRooms.push(
        await makeRoom({
          communityId: pudongCommunityId,
          communityName: pudongName,
          storeId: DEMO_IDS.storePudong,
          businessType,
          doorNumber: `勿用B${index}`,
          roomNumber: `B${index}`,
          frozen: false,
          butlerMemberId: butler.memberId,
          houseCode: `P18B${stamp}${index}`,
        }),
      );
    }
    butlerRooms.push(
      await makeRoom({
        communityId: pudongCommunityId,
        communityName: pudongName,
        storeId: DEMO_IDS.storePudong,
        businessType: 'CENTRALIZED',
        doorNumber: '勿用BF',
        roomNumber: 'BF',
        frozen: true,
        butlerMemberId: butler.memberId,
        houseCode: `P18BF${stamp}`,
      }),
    );
    xuhuiButlerRoom = await makeRoom({
      communityId: xuhuiCommunityId,
      communityName: xuhuiName,
      storeId: DEMO_IDS.storeXuhui,
      businessType: 'CENTRALIZED',
      doorNumber: '勿用X',
      roomNumber: 'X1',
      frozen: false,
      butlerMemberId: butler.memberId,
      houseCode: `P18X${stamp}`,
    });
    legacyRooms = [
      await makeRoom({
        communityId: pudongCommunityId,
        communityName: pudongName,
        storeId: DEMO_IDS.storePudong,
        businessType: 'CENTRALIZED',
        doorNumber: '勿用L0',
        roomNumber: 'L0',
        frozen: false,
        butlerMemberId: legacyButlerId,
        houseCode: `P18L0${stamp}`,
      }),
      await makeRoom({
        communityId: pudongCommunityId,
        communityName: pudongName,
        storeId: DEMO_IDS.storePudong,
        businessType: 'CENTRALIZED',
        doorNumber: '勿用L1',
        roomNumber: 'L1',
        frozen: true,
        butlerMemberId: legacyButlerId,
        houseCode: `P18L1${stamp}`,
      }),
    ];
    const hangzhouRoom = await makeRoom({
      communityId: hangzhouCommunityId,
      communityName: hangzhouName,
      storeId: hangzhouStoreId,
      businessType: 'CENTRALIZED',
      doorNumber: '勿用H',
      roomNumber: 'H1',
      frozen: false,
      houseCode: `P18H${stamp}`,
    });
    pudongScopeTaskId = await insertTask({ room: qRooms[0], address: pudongName });
    xuhuiScopeTaskId = await insertTask({ room: xuhuiButlerRoom, address: xuhuiName });
    hangzhouScopeTaskId = await insertTask({ room: hangzhouRoom, address: hangzhouName });
    r4OwnTaskId = await insertTask({ room: qRooms[1], address: `${pudongName}-本人`, butlerMemberId: r4.memberId });
    r4HiddenTaskId = await insertTask({ room: qRooms[2], address: `${pudongName}-他人`, butlerMemberId: writer.memberId });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.room.update({ where: { id: qRooms[2].id }, data: { salesmanMemberId: r4.memberId, butlerMemberId: null } });
      await tx.housing.update({ where: { id: qRooms[2].housingId }, data: { butlerMemberId: null, salesmanMemberId: r4.memberId } });
    });
    r4ManagedTaskId = await insertTask({ room: qRooms[3], address: `${pudongName}-管辖`, butlerMemberId: writer.memberId });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.room.update({ where: { id: qRooms[3].id }, data: { butlerMemberId: r4.memberId } });
    });
    const r5Room = await makeRoom({
      communityId: pudongCommunityId,
      communityName: pudongName,
      storeId: DEMO_IDS.storePudong,
      businessType: 'CENTRALIZED',
      doorNumber: '勿用R5',
      roomNumber: 'R5',
      frozen: false,
      butlerMemberId: r5.memberId,
      houseCode: `P18R5${stamp}`,
    });
    r5VisibleTaskId = await insertTask({ room: r5Room, address: `${pudongName}-管家可见`, butlerMemberId: writer.memberId });
    r5HiddenTaskId = await insertTask({ room: qRooms[0], address: `${pudongName}-管家不可见`, butlerMemberId: writer.memberId });
    const scope = await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(scope.status).toBe(200);
  });

  afterAll(async () => {
    try {
      if (!prisma) return;
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (createdWorkOrderIds.length > 0) await tx.repairWorkOrder.deleteMany({ where: { id: { in: createdWorkOrderIds } } });
        if (createdRoomIds.length > 0) await tx.repairWorkOrder.deleteMany({ where: { roomId: { in: createdRoomIds } } });
        if (createdTaskIds.length > 0) await tx.patrolTask.deleteMany({ where: { id: { in: createdTaskIds } } });
        if (createdRuleIds.length > 0) await tx.patrolRule.deleteMany({ where: { id: { in: createdRuleIds } } });
        if (createdRoomIds.length > 0) await tx.room.deleteMany({ where: { id: { in: createdRoomIds } } });
        if (createdHousingIds.length > 0) await tx.housing.deleteMany({ where: { id: { in: createdHousingIds } } });
        if (createdCommunityIds.length > 0) await tx.propertyCommunity.deleteMany({ where: { id: { in: createdCommunityIds } } });
        if (hangzhouStoreId) await tx.storeFront.deleteMany({ where: { id: hangzhouStoreId } });
        if (createdMemberIds.length > 0) await tx.companyMember.deleteMany({ where: { id: { in: createdMemberIds } } });
        if (createdPositionIds.length > 0) await tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } });
      });
      if (createdUserIds.length > 0) await prisma.runtime.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
    } finally {
      await app?.close();
    }
  });

  it('清单1：R1 在单店、城市和全公司之间切换，并能创建、取消、换人', async () => {
    const storeView = await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(storeView.status).toBe(200);
    const storeList = await req('GET', '/api/v1/patrol/overview', { token: adminToken });
    expect(storeList.status).toBe(200);
    const storeIds = (storeList.json.data?.tasks ?? []).map((task) => task.id);
    expect(storeIds.filter((id) => id === pudongScopeTaskId)).toEqual([pudongScopeTaskId]);
    expect(storeIds.filter((id) => id === xuhuiScopeTaskId)).toEqual([]);
    expect(storeIds.filter((id) => id === hangzhouScopeTaskId)).toEqual([]);

    const cityView = await switchScope(adminToken, { mode: 'CITY', cityId: DEMO_IDS.cityShanghai });
    expect(cityView.status).toBe(200);
    const cityList = await req('GET', '/api/v1/patrol/overview', { token: adminToken });
    const cityIds = (cityList.json.data?.tasks ?? []).map((task) => task.id);
    expect(cityIds.filter((id) => id === pudongScopeTaskId)).toEqual([pudongScopeTaskId]);
    expect(cityIds.filter((id) => id === xuhuiScopeTaskId)).toEqual([xuhuiScopeTaskId]);
    expect(cityIds.filter((id) => id === hangzhouScopeTaskId)).toEqual([]);

    const companyView = await switchScope(adminToken, { mode: 'COMPANY' });
    expect(companyView.status).toBe(200);
    const companyList = await req('GET', '/api/v1/patrol/overview', { token: adminToken });
    const companyIds = (companyList.json.data?.tasks ?? []).map((task) => task.id);
    expect(companyIds.filter((id) => id === hangzhouScopeTaskId)).toEqual([hangzhouScopeTaskId]);

    const denied = await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storeNanshan });
    expect(denied.status).toBe(403);

    const back = await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(back.status).toBe(200);
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody([qRooms[0].id], { ruleName: `测试-勿用 清单1${stamp}`, dateStart: '2026-12-02', dateEnd: '2026-12-02' }),
    });
    expect(created.status).toBe(201);
    trackPlan(created);
    expect(created.json.data?.createdCount).toBe(1);
    const taskId = created.json.data?.taskIds?.[0] as string;
    const changed = await req('POST', `/api/v1/patrol/tasks/${taskId}/change-user`, {
      token: adminToken,
      body: { butlerMemberId: writer.memberId, inspectorName: '测试-勿用 巡房人' },
    });
    expect(changed.status).toBe(200);
    const cancelled = await req('POST', `/api/v1/patrol/tasks/${taskId}/cancel`, {
      token: adminToken,
      body: { cancelType: 'MANUAL' },
    });
    expect(cancelled.status).toBe(200);
    const cancelledList = await req('GET', '/api/v1/patrol/overview?statusGroup=CANCELLED', { token: adminToken });
    expect((cancelledList.json.data?.tasks ?? []).filter((task) => task.id === taskId)).toHaveLength(1);
    const pendingList = await req('GET', '/api/v1/patrol/overview?statusGroup=PENDING', { token: adminToken });
    expect((pendingList.json.data?.tasks ?? []).filter((task) => task.id === taskId)).toHaveLength(0);
  });

  it('清单2：R2 和 R3 的选择框没有他店房源或管家，直接传他店房源 404', async () => {
    for (const actor of [r2, r3]) {
      const overview = await req('GET', '/api/v1/patrol/overview', { token: actor.token });
      expect(overview.status).toBe(200);
      const rooms = overview.json.data?.planRooms ?? [];
      expect(rooms.filter((room) => room.id === xuhuiButlerRoom?.id)).toEqual([]);
      expect(rooms.filter((room) => room.id === qRooms[0].id)).toHaveLength(1);
      expect((overview.json.data?.candidateButlers ?? []).filter((item) => item.id === r8.memberId)).toEqual([]);
      const denied = await req('POST', '/api/v1/patrol/plans', {
        token: actor.token,
        body: housingBody([xuhuiButlerRoom!.id], { inspectorMemberId: actor.memberId, ruleName: `测试-勿用 越店${stamp}` }),
      });
      expect(denied.status).toBe(404);
      expect(denied.json.error?.message).toBe('房源不存在');
    }
  });

  it('清单3：R4 只看到自己是巡房人或房间管家的任务', async () => {
    const overview = await req('GET', '/api/v1/patrol/overview', { token: r4.token });
    expect(overview.status).toBe(200);
    const ids = (overview.json.data?.tasks ?? []).map((task) => task.id);
    expect(ids.filter((id) => id === r4OwnTaskId)).toEqual([r4OwnTaskId]);
    expect(ids.filter((id) => id === r4ManagedTaskId)).toEqual([r4ManagedTaskId]);
    expect(ids.filter((id) => id === r4HiddenTaskId)).toEqual([]);
    const r5List = await req('GET', '/api/v1/patrol/overview', { token: r5.token });
    const r5Ids = (r5List.json.data?.tasks ?? []).map((task) => task.id);
    expect(r5Ids.filter((id) => id === r5VisibleTaskId)).toEqual([r5VisibleTaskId]);
    expect(r5Ids.filter((id) => id === r5HiddenTaskId)).toEqual([]);
  });

  it('清单4 与 Q1：不含冻结时 4 套 × 3 天 = 12，冻结房源不生成', async () => {
    const scoped = await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(scoped.status).toBe(200);
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody(qRooms.map((room) => room.id), {
        ruleName: `测试-勿用 Q1${stamp}`,
        includeFrozen: false,
        dateStart: '2026-12-01',
        dateEnd: '2026-12-03',
        skipHolidays: false,
      }),
    });
    expect(created.status).toBe(201);
    trackPlan(created);
    expect(created.json.data?.createdCount).toBe(12);
    expect(created.json.data?.taskIds).toHaveLength(12);
    const rows = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.patrolTask.findMany({ where: { id: { in: created.json.data?.taskIds ?? [] } } }),
    );
    expect(rows).toHaveLength(12);
    expect(rows.filter((row) => row.roomId === qFrozen?.id)).toEqual([]);
    for (const room of qRooms.filter((item) => !item.frozen)) {
      expect(rows.filter((row) => row.roomId === room.id)).toHaveLength(3);
    }
    const sample = rows.find((row) => row.roomId === qRooms[0].id);
    const listed = await req('GET', '/api/v1/patrol/overview', { token: adminToken });
    const task = (listed.json.data?.tasks ?? []).find((item) => item.id === sample?.id);
    expect(task?.houseCode).toBe(qRooms[0].houseCode);
    expect(task?.propertyAddress).toBe(pudongName);
    expect(task?.doorNumber).toBe(qRooms[0].doorNumber);
    expect(task?.planName).toBe(`测试-勿用 Q1${stamp}`);
    expect(task?.repairStatus).toBe('-');
    expect(task?.cleaningStatus).toBe('-');
  });

  it('Q2：含冻结时 5 套 × 3 天 = 15', async () => {
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody(qRooms.map((room) => room.id), {
        ruleName: `测试-勿用 Q2${stamp}`,
        includeFrozen: true,
        dateStart: '2026-12-01',
        dateEnd: '2026-12-03',
      }),
    });
    expect(created.status).toBe(201);
    trackPlan(created);
    expect(created.json.data?.createdCount).toBe(15);
    const rows = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.patrolTask.findMany({ where: { id: { in: created.json.data?.taskIds ?? [] } } }),
    );
    expect(rows.filter((row) => row.roomId === qFrozen?.id)).toHaveLength(3);
  });

  it('Q3：过滤周末后只保留五个工作日，4 套 × 5 天 = 20', async () => {
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody(
        qRooms.filter((room) => !room.frozen).map((room) => room.id),
        {
          ruleName: `测试-勿用 Q3${stamp}`,
          includeFrozen: false,
          skipHolidays: true,
          dateStart: '2026-12-01',
          dateEnd: '2026-12-07',
        },
      ),
    });
    expect(created.status).toBe(201);
    trackPlan(created);
    expect(created.json.data?.createdCount).toBe(20);
    expect(created.json.data?.dates).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']);
    const rows = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.patrolTask.findMany({ where: { id: { in: created.json.data?.taskIds ?? [] } } }),
    );
    const dates = [...new Set(rows.map((row) => row.scheduledDate.toISOString().slice(0, 10)))].sort();
    expect(dates).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']);
    expect(rows.filter((row) => row.roomId === qFrozen?.id)).toEqual([]);
  });

  it('清单5 与 Q4：按管家套数不含他店和冻结房，套数乘日期等于生成数', async () => {
    const scoped = await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(scoped.status).toBe(200);
    const preview = await req(
      'GET',
      `/api/v1/patrol/overview?butlerCountId=${butler.memberId}&countIncludeFrozen=false`,
      { token: adminToken },
    );
    expect(preview.status).toBe(200);
    expect(preview.json.data?.butlerRoomCounts).toEqual({ CENTRALIZED: 1, JOINT: 1, WHOLE: 1, total: 3 });
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: {
        planMode: 'BY_BUTLER',
        ruleName: `测试-勿用 Q4${stamp}`,
        patrolType: 'ALL',
        includeFrozen: false,
        butlerMemberId: butler.memberId,
        itemConfig: { roomItemPreset: '日常巡房', checklistItems: [{ itemName: '日常巡房', required: true }] },
        dateStart: '2026-12-01',
        dateEnd: '2026-12-01',
        skipHolidays: false,
        planTimeStart: '09:00',
        planTimeEnd: '18:00',
        overdueRemind: 'NONE',
        abnormalRemind: 'NONE',
      },
    });
    expect(created.status).toBe(201);
    trackPlan(created);
    expect(created.json.data?.roomCounts).toEqual({ CENTRALIZED: 1, JOINT: 1, WHOLE: 1, total: 3 });
    expect(created.json.data?.createdCount).toBe(3);
    const rows = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.patrolTask.findMany({ where: { id: { in: created.json.data?.taskIds ?? [] } } }),
    );
    expect(rows.filter((row) => row.roomId === xuhuiButlerRoom?.id)).toEqual([]);
    expect(rows.filter((row) => row.inspectorName === '测试-勿用 计划管家')).toHaveLength(3);
    const foreignButler = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: {
        planMode: 'BY_BUTLER',
        patrolType: 'ALL',
        includeFrozen: false,
        butlerMemberId: r8.memberId,
        itemConfig: { roomItemPreset: '日常巡房', checklistItems: [] },
        dateStart: '2026-12-01',
        dateEnd: '2026-12-01',
        skipHolidays: false,
        planTimeStart: '09:00',
        planTimeEnd: '18:00',
        overdueRemind: 'NONE',
        abnormalRemind: 'NONE',
      },
    });
    expect(foreignButler.status).toBe(404);
    expect(foreignButler.json.error?.message).toBe('巡房管家不存在');
  });

  it('清单6：没有房源查看权限时任务列表为空，有权限时能看到房源编号', async () => {
    const hidden = await req('GET', '/api/v1/patrol/overview', { token: noHousing.token });
    expect(hidden.status).toBe(200);
    expect(hidden.json.data?.tasks).toEqual([]);
    expect(hidden.json.data?.planRooms).toEqual([]);
    expect(hidden.json.data?.summary?.totalTasks).toBe(0);
    expect(JSON.stringify(hidden.json).indexOf(pudongName)).toBe(-1);
    expect(JSON.stringify(hidden.json).indexOf(qRooms[0].houseCode)).toBe(-1);
    const visible = await req('GET', '/api/v1/patrol/overview', { token: r6.token });
    expect(visible.status).toBe(200);
    const task = (visible.json.data?.tasks ?? []).find((item) => item.id === pudongScopeTaskId);
    expect(task?.houseCode).toBe(qRooms[0].houseCode);
    expect(task?.propertyAddress).toBe(pudongName);
    expect(JSON.stringify(visible.json).indexOf(PRICE)).toBe(-1);
    const denied = await req('POST', '/api/v1/patrol/plans', {
      token: r6.token,
      body: housingBody([qRooms[0].id], { inspectorMemberId: r6.memberId }),
    });
    expect(denied.status).toBe(403);
  });

  it('清单7：提醒可以存成店长，但不出站消息', async () => {
    const before = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.domainOutboxEvent.count());
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody([qRooms[0].id], {
        ruleName: `测试-勿用 提醒${stamp}`,
        dateStart: '2026-12-04',
        dateEnd: '2026-12-04',
        overdueRemind: 'STORE_MANAGER',
        abnormalRemind: 'STORE_MANAGER',
      }),
    });
    expect(created.status).toBe(201);
    trackPlan(created);
    expect(created.json.data?.remindersDisconnected).toBe(true);
    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.domainOutboxEvent.count());
    expect(after).toBe(before);
    const rule = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.patrolRule.findFirst({ where: { id: created.json.data?.id } }),
    );
    expect(rule?.overdueRemind).toBe('STORE_MANAGER');
    expect(rule?.abnormalRemind).toBe('STORE_MANAGER');
  });

  it('清单8：导出跟当前工作范围一致，不含范围外任务', async () => {
    const scoped = await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(scoped.status).toBe(200);
    const file = await reqFile('/api/v1/patrol/tasks/export', adminToken);
    expect(file.status).toBe(200);
    const cells = exportCells(file.buffer ?? Buffer.alloc(0));
    expect(cells.filter((cell) => cell === pudongName)).toHaveLength(1);
    expect(cells.filter((cell) => cell === xuhuiName)).toHaveLength(0);
    expect(cells.filter((cell) => cell === hangzhouName)).toHaveLength(0);
    const city = await switchScope(adminToken, { mode: 'CITY', cityId: DEMO_IDS.cityShanghai });
    expect(city.status).toBe(200);
    const cityFile = await reqFile('/api/v1/patrol/tasks/export', adminToken);
    const cityCells = exportCells(cityFile.buffer ?? Buffer.alloc(0));
    expect(cityCells.filter((cell) => cell === pudongName)).toHaveLength(1);
    expect(cityCells.filter((cell) => cell === xuhuiName)).toHaveLength(1);
    expect(cityCells.filter((cell) => cell === hangzhouName)).toHaveLength(0);
  });

  it('清单9：R7 没有巡房权限时查看、创建、完成、取消、换人、转报修和导出都是 403', async () => {
    const missing = '00000000-0000-4000-8000-000000000099';
    const calls: Array<Promise<ApiResult>> = [
      req('GET', '/api/v1/patrol/overview', { token: r7.token }),
      reqFile('/api/v1/patrol/tasks/export', r7.token),
      req('POST', '/api/v1/patrol/plans', { token: r7.token, body: housingBody([qRooms[0].id]) }),
      req('POST', '/api/v1/patrol/rules', { token: r7.token, body: { ruleName: '测试-勿用', assigneeName: '测试-勿用 张三' } }),
      req('PATCH', `/api/v1/patrol/rules/${missing}`, { token: r7.token, body: { ruleName: '测试-勿用', assigneeName: '测试-勿用 张三' } }),
      req('DELETE', `/api/v1/patrol/rules/${missing}`, { token: r7.token }),
      req('POST', `/api/v1/patrol/rules/${missing}/generate`, { token: r7.token, body: { scheduledDate: '2026-12-01', limit: 1 } }),
      req('POST', '/api/v1/patrol/tasks', { token: r7.token, body: { roomAddress: '测试-勿用', inspectorName: '测试-勿用 张三', scheduledDate: '2026-12-01' } }),
      req('POST', `/api/v1/patrol/tasks/${missing}/complete`, { token: r7.token, body: {} }),
      req('POST', `/api/v1/patrol/tasks/${missing}/change-user`, { token: r7.token, body: { butlerMemberId: writer.memberId } }),
      req('POST', `/api/v1/patrol/tasks/${missing}/cancel`, { token: r7.token, body: {} }),
      req('POST', `/api/v1/patrol/tasks/${missing}/convert-repair`, { token: r7.token, body: {} }),
      req('DELETE', `/api/v1/patrol/tasks/${missing}`, { token: r7.token }),
    ];
    const results = await Promise.all(calls);
    expect(results.map((item) => item.status)).toEqual([403, 403, 403, 403, 403, 403, 403, 403, 403, 403, 403, 403, 403]);
  });

  it('清单10：R8 看不到他店任务，R9 读不到也写不了本公司数据', async () => {
    const otherStore = await req('GET', '/api/v1/patrol/overview', { token: r8.token });
    expect(otherStore.status).toBe(200);
    const ids = (otherStore.json.data?.tasks ?? []).map((task) => task.id);
    expect(ids.filter((id) => id === xuhuiScopeTaskId)).toEqual([xuhuiScopeTaskId]);
    expect(ids.filter((id) => id === pudongScopeTaskId)).toEqual([]);
    const createDenied = await req('POST', '/api/v1/patrol/plans', {
      token: r8.token,
      body: housingBody([qRooms[0].id], { inspectorMemberId: r8.memberId, ruleName: `测试-勿用 他店计划${stamp}` }),
    });
    expect(createDenied.status).toBe(404);
    const completeDenied = await req('POST', `/api/v1/patrol/tasks/${pudongScopeTaskId}/complete`, {
      token: r8.token,
      body: { status: 'COMPLETED', score: 100, checkResults: [] },
    });
    expect(completeDenied.status).toBe(404);
    const betaList = await req('GET', '/api/v1/patrol/overview', { token: betaToken });
    expect(betaList.status).toBe(200);
    expect(JSON.stringify(betaList.json).indexOf(pudongName)).toBe(-1);
    expect((betaList.json.data?.tasks ?? []).filter((task) => task.id === pudongScopeTaskId)).toEqual([]);
    const betaWrite = await req('POST', '/api/v1/patrol/plans', {
      token: betaToken,
      body: housingBody([qRooms[0].id], { inspectorMemberId: DEMO_IDS.memberBetaAdmin }),
    });
    expect(betaWrite.status).toBe(404);
    const betaComplete = await req('POST', `/api/v1/patrol/tasks/${pudongScopeTaskId}/complete`, {
      token: betaToken,
      body: { status: 'COMPLETED', score: 100, checkResults: [] },
    });
    expect(betaComplete.status).toBe(404);
  });

  it('清单11：有写权限的巡房人可以完成，没有写权限或维修权限的人是 403', async () => {
    const taskId = await insertTask({ room: qRooms[0], address: `${pudongName}-完成`, butlerMemberId: writer.memberId });
    const convertTaskId = await insertTask({ room: qRooms[0], address: `${pudongName}-转报修`, butlerMemberId: writer.memberId });
    const forbidden = await req('POST', `/api/v1/patrol/tasks/${taskId}/complete`, {
      token: r6.token,
      body: { status: 'COMPLETED', score: 100, checkResults: [{ itemName: '日常巡房', passed: true }] },
    });
    expect(forbidden.status).toBe(403);
    const done = await req('POST', `/api/v1/patrol/tasks/${taskId}/complete`, {
      token: writer.token,
      body: { status: 'COMPLETED', score: 100, checkResults: [{ itemName: '日常巡房', passed: true }] },
    });
    expect(done.status).toBe(200);
    const issue = await req('POST', `/api/v1/patrol/tasks/${convertTaskId}/complete`, {
      token: writer.token,
      body: { status: 'ISSUE_FOUND', score: 75, checkResults: [{ itemName: '日常巡房', passed: false }] },
    });
    expect(issue.status).toBe(200);
    const noRepair = await req('POST', `/api/v1/patrol/tasks/${convertTaskId}/convert-repair`, { token: writer.token, body: {} });
    expect(noRepair.status).toBe(403);
    const repaired = await req('POST', `/api/v1/patrol/tasks/${convertTaskId}/convert-repair`, { token: repairer.token, body: {} });
    expect(repaired.status).toBe(200);
    const workOrderId = (repaired.json.data as { workOrderId?: string } | undefined)?.workOrderId;
    if (workOrderId) createdWorkOrderIds.push(workOrderId);
    const doneList = await req('GET', '/api/v1/patrol/overview?statusGroup=DONE', { token: adminToken });
    expect((doneList.json.data?.tasks ?? []).filter((task) => task.id === taskId)).toHaveLength(1);
  });

  it('关联维修和保洁工单显示状态，没有关联时是 -', async () => {
    const room = qRooms[1];
    const bareRoom = await makeRoom({
      communityId: createdCommunityIds[0],
      communityName: pudongName,
      storeId: DEMO_IDS.storePudong,
      businessType: 'CENTRALIZED',
      doorNumber: '勿用WO',
      roomNumber: 'WO',
      frozen: false,
      houseCode: `P18WO${stamp}`,
    });
    const taskId = await insertTask({ room, address: `${pudongName}-工单` });
    const bareId = await insertTask({ room: bareRoom, address: `${pudongName}-无工单` });
    const repairId = randomUUID();
    const cleaningId = randomUUID();
    createdWorkOrderIds.push(repairId, cleaningId);
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.repairWorkOrder.create({
        data: {
          id: repairId,
          companyId: DEMO_IDS.companyAlpha,
          storeId: room.storeId,
          roomId: room.id,
          orderNo: `P18R${stamp}`,
          kind: 'REPAIR',
          description: '测试-勿用 维修',
          orderStatus: 'IN_PROGRESS',
        },
      });
      await tx.repairWorkOrder.create({
        data: {
          id: cleaningId,
          companyId: DEMO_IDS.companyAlpha,
          storeId: room.storeId,
          roomId: room.id,
          orderNo: `P18C${stamp}`,
          kind: 'CLEANING',
          description: '测试-勿用 保洁',
          orderStatus: 'COMPLETED_WAIT_CONFIRM',
        },
      });
    });
    const listed = await req('GET', '/api/v1/patrol/overview', { token: adminToken });
    const linked = (listed.json.data?.tasks ?? []).find((task) => task.id === taskId);
    const bare = (listed.json.data?.tasks ?? []).find((task) => task.id === bareId);
    expect(linked?.repairStatus).toBe('上门维修中');
    expect(linked?.cleaningStatus).toBe('待交差验收');
    expect(bare?.repairStatus).toBe('-');
    expect(bare?.cleaningStatus).toBe('-');
  });

  it('旧规则在新列缺省时仍生成冻结房源，字段与改前一致', async () => {
    const scoped = await switchScope(adminToken, { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    expect(scoped.status).toBe(200);
    const ruleName = `测试-勿用 旧规则${stamp}`;
    const assigneeName = '测试-勿用 旧巡房人';
    const created = await req('POST', '/api/v1/patrol/rules', {
      token: adminToken,
      body: {
        ruleName,
        businessType: 'CENTRALIZED',
        storeId: DEMO_IDS.storePudong,
        cycleType: 'MONTHLY',
        ruleMode: 'BUTLER_ALL',
        butlerMemberId: legacyButlerId,
        checklistItems: [{ itemName: '日常巡房', required: true }],
        assigneeName,
        isActive: true,
      },
    });
    expect(created.status).toBe(201);
    const ruleId = created.json.data?.id as string;
    createdRuleIds.push(ruleId);
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.patrolRule.update({ where: { id: ruleId }, data: { skipHolidays: true, includeFrozen: false } });
    });
    const generated = await req('POST', `/api/v1/patrol/rules/${ruleId}/generate`, {
      token: adminToken,
      body: { scheduledDate: '2026-12-05', limit: 10 },
    });
    expect(generated.status).toBe(200);
    expect(generated.json.data?.createdCount).toBe(2);
    for (const taskId of generated.json.data?.taskIds ?? []) createdTaskIds.push(taskId);
    const rows = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.patrolTask.findMany({ where: { ruleId }, orderBy: { roomAddress: 'asc' } }),
    );
    expect(rows.map((row) => row.roomId).sort()).toEqual(legacyRooms.map((room) => room.id).sort());
    for (const row of rows) {
      const room = legacyRooms.find((item) => item.id === row.roomId);
      expect(row.triggerMode).toBe('RULE');
      expect(row.resultStatus).toBe('NOT_STARTED');
      expect(row.status).toBe('PENDING');
      expect(row.score).toBe(100);
      expect(row.inspectorName).toBe(assigneeName);
      expect(row.butlerMemberId).toBe(legacyButlerId);
      expect(row.remark).toBe(`由巡房计划【${ruleName}】自动派发`);
      expect(row.roomAddress).toBe(`${room?.communityName} ${room?.doorNumber} · ${room?.roomNumber}`);
      expect(row.storeName).toBe('浦东张江示范店');
    }
    const patched = await req('PATCH', `/api/v1/patrol/rules/${ruleId}`, {
      token: adminToken,
      body: {
        ruleName: `测试-勿用 旧规则改名${stamp}`,
        businessType: 'CENTRALIZED',
        storeId: DEMO_IDS.storePudong,
        cycleType: 'MONTHLY',
        ruleMode: 'BUTLER_ALL',
        butlerMemberId: legacyButlerId,
        checklistItems: [{ itemName: '日常巡房', required: true }],
        assigneeName,
        isActive: true,
      },
    });
    expect(patched.status).toBe(200);
    const saved = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.patrolRule.findFirst({ where: { id: ruleId } }));
    expect(saved?.planMode).toBeNull();
    expect(saved?.includeFrozen).toBe(false);
    expect(saved?.skipHolidays).toBe(true);
    expect(saved?.ruleName).toBe(`测试-勿用 旧规则改名${stamp}`);
  });

  it('修改新计划的名称时保留包含冻结和计划模式', async () => {
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody([qRooms[0].id], { ruleName: `测试-勿用 新计划${stamp}`, includeFrozen: true, dateStart: '2026-12-02', dateEnd: '2026-12-02' }),
    });
    expect(created.status).toBe(201);
    trackPlan(created);
    const ruleId = created.json.data?.id as string;
    const patched = await req('PATCH', `/api/v1/patrol/rules/${ruleId}`, {
      token: adminToken,
      body: {
        ruleName: `测试-勿用 新计划改名${stamp}`,
        businessType: 'CENTRALIZED',
        cycleType: 'MONTHLY',
        ruleMode: 'CUSTOM',
        checklistItems: [{ itemName: '日常巡房', required: true }],
        assigneeName: '系统示范管理员',
        isActive: true,
      },
    });
    expect(patched.status).toBe(200);
    const saved = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.patrolRule.findFirst({ where: { id: ruleId } }));
    expect(saved?.planMode).toBe('BY_HOUSING');
    expect(saved?.includeFrozen).toBe(true);
    expect(saved?.ruleName).toBe(`测试-勿用 新计划改名${stamp}`);
  });

  it('巡房人读取房源管家；没有管家时用未设置管家', async () => {
    const withButler = await makeRoom({
      communityId: createdCommunityIds[0],
      communityName: pudongName,
      storeId: DEMO_IDS.storePudong,
      businessType: 'CENTRALIZED',
      doorNumber: '勿用HB',
      roomNumber: 'HB',
      frozen: false,
      butlerMemberId: housingButlerId,
      houseCode: `P18HB${stamp}`,
    });
    const withoutButler = await makeRoom({
      communityId: createdCommunityIds[0],
      communityName: pudongName,
      storeId: DEMO_IDS.storePudong,
      businessType: 'CENTRALIZED',
      doorNumber: '勿用HN',
      roomNumber: 'HN',
      frozen: false,
      butlerMemberId: null,
      houseCode: `P18HN${stamp}`,
    });
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody([withButler.id, withoutButler.id], {
        ruleName: `测试-勿用 管家取值${stamp}`,
        inspectorSource: 'HOUSING_BUTLER',
        inspectorMemberId: undefined,
        dateStart: '2026-12-02',
        dateEnd: '2026-12-02',
      }),
    });
    expect(created.status).toBe(201);
    trackPlan(created);
    expect(created.json.data?.createdCount).toBe(2);
    const rows = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.patrolTask.findMany({ where: { id: { in: created.json.data?.taskIds ?? [] } } }),
    );
    expect(rows.find((row) => row.roomId === withButler.id)?.inspectorName).toBe('测试-勿用 房源管家');
    expect(rows.find((row) => row.roomId === withoutButler.id)?.inspectorName).toBe('未设置管家');
  });

  it('计划起止日期落库并随列表返回，界面按列头显示', async () => {
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody([qRooms[0].id], {
        ruleName: `测试-勿用 日期${stamp}`,
        dateStart: '2026-12-01',
        dateEnd: '2026-12-03',
      }),
    });
    expect(created.status).toBe(201);
    trackPlan(created);
    const ruleId = created.json.data?.id as string;
    const saved = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.patrolRule.findFirst({ where: { id: ruleId } }));
    expect(saved?.planStartDate?.toISOString().slice(0, 10)).toBe('2026-12-01');
    expect(saved?.planEndDate?.toISOString().slice(0, 10)).toBe('2026-12-03');
    const listed = await req('GET', '/api/v1/patrol/overview', { token: adminToken });
    const row = (listed.json.data?.rules ?? []).find((item) => item.id === ruleId) as
      | { ruleName?: string; planStartDate?: string | null; planEndDate?: string | null }
      | undefined;
    expect(row?.planStartDate).toBe('2026-12-01');
    expect(row?.planEndDate).toBe('2026-12-03');
    expect(row?.ruleName).toBe(`测试-勿用 日期${stamp}`);
    const patched = await req('PATCH', `/api/v1/patrol/rules/${ruleId}`, {
      token: adminToken,
      body: {
        ruleName: `测试-勿用 日期改名${stamp}`,
        businessType: 'CENTRALIZED',
        cycleType: 'MONTHLY',
        ruleMode: 'CUSTOM',
        checklistItems: [{ itemName: '日常巡房', required: true }],
        assigneeName: '系统示范管理员',
        isActive: true,
      },
    });
    expect(patched.status).toBe(200);
    const afterPatch = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.patrolRule.findFirst({ where: { id: ruleId } }));
    expect(afterPatch?.ruleName).toBe(`测试-勿用 日期改名${stamp}`);
    expect(afterPatch?.planStartDate?.toISOString().slice(0, 10)).toBe('2026-12-01');
    expect(afterPatch?.planEndDate?.toISOString().slice(0, 10)).toBe('2026-12-03');
  });

  it('过滤周末后区间没有工作日时不建空计划，接口返回中文错误', async () => {
    const before = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.patrolRule.count());
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody([qRooms[0].id], {
        ruleName: `测试-勿用 全周末${stamp}`,
        skipHolidays: true,
        dateStart: '2026-12-05',
        dateEnd: '2026-12-06',
      }),
    });
    expect(created.status).toBe(400);
    expect(created.json.error?.message).toBe('勾选「过滤节假日」后，所选日期区间没有可巡房的工作日，请调整计划巡房日期');
    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.patrolRule.count());
    expect(after).toBe(before);
  });

  it('所选房源全是冻结房源且不含冻结时不建空计划', async () => {
    const before = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.patrolRule.count());
    const created = await req('POST', '/api/v1/patrol/plans', {
      token: adminToken,
      body: housingBody([qFrozen!.id], {
        ruleName: `测试-勿用 只冻结${stamp}`,
        includeFrozen: false,
        dateStart: '2026-12-02',
        dateEnd: '2026-12-02',
      }),
    });
    expect(created.status).toBe(400);
    expect(created.json.error?.message).toBe('所选范围内没有可巡房的房源，请调整房源范围或改为包含冻结房源');
    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.patrolRule.count());
    expect(after).toBe(before);
  });

  it('升级前只有房源查看权限的职位补发巡房查看权限后能打开巡房页', async () => {
    const legacy = await createStaff({
      roleCode: `P18LG2${stamp}`,
      roleName: `测试-勿用 升级旧职位${stamp}`,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 升级旧职位',
    });
    const beforeOverview = await req('GET', '/api/v1/patrol/overview', { token: legacy.token });
    expect(beforeOverview.status).toBe(403);
    const beforeExport = await reqFile('/api/v1/patrol/tasks/export', legacy.token);
    expect(beforeExport.status).toBe(403);

    const migrationSql = readFileSync(
      path.resolve(__dirname, '../../../packages/database/prisma/migrations/20261129070000_patrol_plan_date_range/migration.sql'),
      'utf8',
    );
    const backfill = migrationSql.slice(migrationSql.indexOf('INSERT INTO "position_permissions"'));
    expect(backfill.indexOf('lease:patrol:view') >= 0).toBe(true);
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.$executeRawUnsafe(backfill);
    });

    const granted = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.positionPermission.findMany({ where: { positionId: legacy.positionId }, select: { authCode: true } }),
    );
    expect(granted.map((item) => item.authCode).sort()).toEqual(['lease:housing:view', 'lease:patrol:view']);
    const afterOverview = await req('GET', '/api/v1/patrol/overview', { token: legacy.token });
    expect(afterOverview.status).toBe(200);
    const afterExport = await reqFile('/api/v1/patrol/tasks/export', legacy.token);
    expect(afterExport.status).toBe(200);
  });

  it('候选房源超过 500 套时给出截断标记，不超过时原样返回', () => {
    const rooms = Array.from({ length: PATROL_PLAN_ROOM_LIMIT + 1 }, (_, index) => `room-${index}`);
    const overLimit = splitPatrolPlanRooms(rooms);
    expect(overLimit.rooms).toHaveLength(500);
    expect(overLimit.truncated).toBe(true);
    expect(overLimit.rooms[0]).toBe('room-0');
    expect(overLimit.rooms[499]).toBe('room-499');
    const exact = splitPatrolPlanRooms(rooms.slice(0, PATROL_PLAN_ROOM_LIMIT));
    expect(exact.rooms).toHaveLength(500);
    expect(exact.truncated).toBe(false);
  });
});

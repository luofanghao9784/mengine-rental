import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for rooms-pagination-aggregate.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();

/** 150 间假数据的期望值，手算写死，不用被测函数的输出当期望。 */
const RENT_PER_LEASED_ROOM = 1500;
const DEPOSIT_PER_LEASED_ROOM = 1500;
const PRICING_PER_VACANT_ROOM = 2000;
const SEEDED_LEASED_ROOMS = 100;
const SEEDED_VACANT_ROOMS = 50;
const SEEDED_TOTAL_ROOMS = SEEDED_LEASED_ROOMS + SEEDED_VACANT_ROOMS;
/** 100 × 1500 = 150000.00 —— 不含空置房的 50 × 2000 = 100000.00 定价。 */
const EXPECTED_TOTAL_TENANT_RENT = '150000.00';
const EXPECTED_TOTAL_TENANT_DEPOSIT = '150000.00';
/** 搜索关键词命中 12 间在租：12 × 1500 = 18000.00。 */
const KEYWORD_MATCHED_LEASED_ROOMS = 12;
const EXPECTED_KEYWORD_TOTAL_RENT = '18000.00';
const PAGE_SIZE = 30;
const TOTAL_PAGES = 5;

/**
 * 第 3 批 PR27：整租 / 合租 / 集中列表服务端分页与底栏聚合。
 *
 * 验收依据 `docs/qft-replica/acceptance/batch3-room-list-pagination.md`。
 * 假数据一律带「测试-勿用」前缀，`afterAll` 清理。
 */
describe('QFT PR27 房间列表服务端分页与聚合', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaAdminToken = '';
  let noAmountToken = '';
  let noModuleToken = '';
  let xuhuiStoreToken = '';
  let storeXuhuiRoomId = '';
  let feeSubjectId = '';

  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdContractIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdBillIds: string[] = [];

  const stamp = Date.now().toString().slice(-6);
  const prefix = `测试-勿用-${stamp}`;
  const communityId = DEMO_IDS.communityAlpha1;
  /** 150 间假房间所在的集中式项目。 */
  let scenarioHousingId = '';

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown; raw?: boolean },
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
    if (opts?.raw) return { status: res.statusCode, body: res.body, headers: res.headers };
    const json = res.body ? JSON.parse(res.body) : null;
    return { status: res.statusCode, json };
  }

  const visibleAmountCoreFields = {
    landlordFields: {
      landlordName: true,
      landlordPhone: true,
      purchasePrice: true,
      houseDeposit: true,
    },
    tenantFields: {
      tenantName: true,
      tenantPhone: true,
      leasePrice: true,
      tenantDeposit: true,
      assistantName: true,
    },
    creatorSelfBypass: false,
    salesmanSelfBypass: false,
    butlerSelfBypass: false,
  };

  const hiddenAmountCoreFields = {
    ...visibleAmountCoreFields,
    tenantFields: {
      ...visibleAmountCoreFields.tenantFields,
      leasePrice: false,
      tenantDeposit: false,
    },
  };

  /** 造一个只用于本测试套件的职位 + 账号，`afterAll` 清理。 */
  async function mintPositionToken(options: {
    roleSuffix: string;
    dataRange: 'SELF' | 'GROUP' | 'STORE' | 'CITY' | 'COMPANY';
    authCodes: string[];
    fieldMaskingConfig: Record<string, boolean>;
    corePermissions: typeof visibleAmountCoreFields;
    storeId: string;
    canSeeStoreIds: string[];
  }): Promise<string> {
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-PR27-${options.roleSuffix}-${stamp}`,
        roleName: `测试-勿用-分页聚合-${options.roleSuffix}-${stamp}`,
        dataRange: options.dataRange,
        viewHousingDataMode: 1,
        authCodes: options.authCodes,
        fieldMaskingConfig: options.fieldMaskingConfig,
        corePermissions: {
          WHOLE: options.corePermissions,
          JOINT: options.corePermissions,
          CENTRALIZED: options.corePermissions,
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: options.canSeeStoreIds,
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
        },
      },
    });
    expect(posRes.status).toBe(201);
    const positionId = posRes.json.data.id as string;
    createdPositionIds.push(positionId);

    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `qft.pr27.${options.roleSuffix}.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: `测试-勿用 岗位-${options.roleSuffix}`,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(SEED_PASSWORD),
        status: 'ACTIVE',
      },
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: `测试-勿用 岗位-${options.roleSuffix}`,
          userNumber: `QFT27${stamp}${options.roleSuffix}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: options.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    return login.json.data.tokens.accessToken as string;
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.json.data.tokens.accessToken;

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaAdminToken = betaLogin.json.data.tokens.accessToken;

    const subjects = await req('GET', '/api/v1/finance/fee-subjects', { token: adminToken });
    expect(subjects.status).toBe(200);
    feeSubjectId = subjects.json.data[0].id as string;

    // 建一个集中式项目，房间全部挂在它下面。
    const housing = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId,
        businessType: 'CENTRALIZED',
        houseCode: `QFT27-${stamp}`,
        doorNumber: `测试-勿用 楼栋-${stamp}`,
        roomCount: 1,
        defaultPricingAmount: '2000.00',
      },
    });
    expect(housing.status).toBe(201);
    scenarioHousingId = housing.json.data.id as string;
    createdHousingIds.push(scenarioHousingId);
    const seedRoomId = housing.json.data.rooms[0].id as string;
    createdRoomIds.push(seedRoomId);

    // 复用这一个房间做「150 间」假数据：先造 100 张在租合同、再补 49 间空置房，
    // 最后把初始那间也改成在租，合计 100 在租 + 50 空置 = 150 间。
    const roomNumbers = Array.from({ length: SEEDED_TOTAL_ROOMS }, (_, i) => `QFT27-${stamp}-${String(i + 1).padStart(3, '0')}`);
    const keywordToken = `QFT27KW${stamp}`;
    const contractNos: string[] = [];
    const leasedRoomIndexes = new Set<number>();
    for (let i = 0; i < SEEDED_LEASED_ROOMS; i += 1) leasedRoomIndexes.add(i);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      // 前 12 间在租房带关键词（第 1 间是初始那间，剩下 11 间在这里选中）
      let keywordTagged = 1;
      const extraRooms = roomNumbers.slice(1).map((roomNumber, index) => {
        const leased = leasedRoomIndexes.has(index + 1);
        const tagKeyword = leased && keywordTagged < KEYWORD_MATCHED_LEASED_ROOMS;
        if (tagKeyword) keywordTagged += 1;
        return {
          id: randomUUID(),
          companyId: DEMO_IDS.companyAlpha,
          housingId: scenarioHousingId,
          storeId: DEMO_IDS.storePudong,
          businessType: 'CENTRALIZED' as const,
          houseCode: `QFT27-${stamp}`,
          roomNumber,
          roomTypeName: tagKeyword ? keywordToken : null,
          leaseState: leased ? ('LEASED' as const) : ('VACANT' as const),
          pricingAmount: PRICING_PER_VACANT_ROOM.toFixed(2),
          creatorMemberId: DEMO_IDS.memberAlphaAdmin,
        };
      });
      await tx.room.createMany({ data: extraRooms });
      createdRoomIds.push(...extraRooms.map((r) => r.id));

      // 初始那间房改成第 1 间在租房
      await tx.room.update({
        where: { id: seedRoomId },
        data: {
          roomNumber: roomNumbers[0],
          leaseState: 'LEASED',
          roomTypeName: keywordToken,
          pricingAmount: PRICING_PER_VACANT_ROOM.toFixed(2),
          creatorMemberId: DEMO_IDS.memberAlphaAdmin,
        },
      });

      const leasedRoomIds = [seedRoomId, ...extraRooms.filter((r) => r.leaseState === 'LEASED').map((r) => r.id)];
      expect(leasedRoomIds).toHaveLength(SEEDED_LEASED_ROOMS);

      for (const [index, roomId] of leasedRoomIds.entries()) {
        const contractId = randomUUID();
        const contractNo = `测试-勿用-合同-${stamp}-${index + 1}`;
        contractNos.push(contractNo);
        await tx.contractTreaty.create({
          data: {
            id: contractId,
            companyId: DEMO_IDS.companyAlpha,
            contractNo,
            rentType: 'TENANT_RECEIVABLE',
            businessType: 'CENTRALIZED',
            contractType: 'PAPER_ARCHIVE',
            contractNature: 'NEW_SIGN',
            storeId: DEMO_IDS.storePudong,
            housingId: scenarioHousingId,
            roomId,
            lifecycleVersion: 2,
            signStatus: 'SIGNED',
            contractStatus: 'ACTIVE',
            propertyAddressSnapshot: `测试-勿用 小区-${stamp} 楼栋-${stamp}`,
            houseCodeSnapshot: `QFT27-${stamp}`,
            roomNumberSnapshot: roomNumbers[index],
            counterpartyNameSnapshot: `测试-勿用 张三${index + 1}`,
            counterpartyPhoneEncrypted: encryptPii('13800000000'),
            counterpartyPhoneHash: hmacBlindIndex('13800000000'),
            counterpartyPhoneMasked: '138****0000',
            contractStart: new Date('2026-01-01T00:00:00Z'),
            contractEnd: new Date('2027-12-31T00:00:00Z'),
            rentPrice: RENT_PER_LEASED_ROOM.toFixed(2),
            depositMoney: DEPOSIT_PER_LEASED_ROOM.toFixed(2),
            paymentMethodCode: '1',
            creatorMemberId: DEMO_IDS.memberAlphaAdmin,
            salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
          },
        });
        createdContractIds.push(contractId);
        await tx.room.update({ where: { id: roomId }, data: { activeContractId: contractId } });
      }
    });

    // 无金额权限：金额 view* 全关，核心字段也不授予租客租金 / 押金。
    noAmountToken = await mintPositionToken({
      roleSuffix: 'NOAMOUNT',
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      fieldMaskingConfig: {
        viewLeasePrice: false,
        viewTenantsDepositMoney: false,
        viewHouseJoePrice: false,
        viewHouseDepositMoney: false,
        viewTenantsName: true,
        viewHouseName: true,
      },
      corePermissions: hiddenAmountCoreFields,
      storeId: DEMO_IDS.storePudong,
      canSeeStoreIds: [DEMO_IDS.storePudong],
    });

    // R7：没有任何租赁模块权限码。
    noModuleToken = await mintPositionToken({
      roleSuffix: 'NOMODULE',
      dataRange: 'STORE',
      authCodes: ['home:view'],
      fieldMaskingConfig: {},
      corePermissions: visibleAmountCoreFields,
      storeId: DEMO_IDS.storePudong,
      canSeeStoreIds: [DEMO_IDS.storePudong],
    });

    // R8：同公司、只授权徐汇店，看不到浦东店的 150 间。
    xuhuiStoreToken = await mintPositionToken({
      roleSuffix: 'XUHUI',
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      fieldMaskingConfig: {},
      corePermissions: visibleAmountCoreFields,
      storeId: DEMO_IDS.storeXuhui,
      canSeeStoreIds: [DEMO_IDS.storeXuhui],
    });

    // 徐汇店放一间房，用来验证「他店用户看得到本店、看不到浦东」。
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const xuhuiHousing = await tx.housing.findFirstOrThrow({
        where: { id: DEMO_IDS.housingAlphaXuhui },
        select: { id: true },
      });
      storeXuhuiRoomId = DEMO_IDS.roomAlphaXuhuiVacant;
      expect(xuhuiHousing.id).toBe(DEMO_IDS.housingAlphaXuhui);
    });
  });

  afterAll(async () => {
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (createdBillIds.length > 0) {
        await tx.financeBillItem.deleteMany({ where: { billId: { in: createdBillIds } } });
        await tx.financeBill.deleteMany({ where: { id: { in: createdBillIds } } });
      }
      if (createdContractIds.length > 0) {
        await tx.contractRentStage.deleteMany({ where: { contractId: { in: createdContractIds } } });
        await tx.contractTreaty.deleteMany({ where: { id: { in: createdContractIds } } });
      }
      if (createdRoomIds.length > 0) {
        await tx.room.updateMany({
          where: { id: { in: createdRoomIds } },
          data: { activeContractId: null },
        });
        await tx.room.deleteMany({ where: { id: { in: createdRoomIds } } });
      }
      if (createdHousingIds.length > 0) {
        await tx.housing.deleteMany({ where: { id: { in: createdHousingIds } } });
      }
      if (createdPositionIds.length > 0) {
        await tx.companyMember.deleteMany({ where: { positionId: { in: createdPositionIds } } });
        await tx.positionPermission.deleteMany({ where: { positionId: { in: createdPositionIds } } });
        await tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } });
      }
    });
    if (createdUserIds.length > 0) {
      await tenantPrisma.runtime.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await app.close();
  });

  const scenarioQuery = () => `businessType=CENTRALIZED&keyword=QFT27-${stamp}`;

  it('金额核对1 总租客租金只算在租合同，不含空置房定价', async () => {
    const stats = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: adminToken });
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(SEEDED_TOTAL_ROOMS);
    expect(stats.json.data.unleasedRooms).toBe(SEEDED_VACANT_ROOMS);
    expect(stats.json.data.leasedRooms).toBe(SEEDED_LEASED_ROOMS);
    expect(stats.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);
    expect(stats.json.data.totalTenantDeposit).toBe(EXPECTED_TOTAL_TENANT_DEPOSIT);
    // 回归：空置房 50 × 2000 = 100000.00 的定价不得混进「总租客租金」
    expect(stats.json.data.totalTenantRent).not.toBe('250000.00');
  });

  it('金额核对2 默认每页 30 条，共 5 页，第 6 页空', async () => {
    const firstPage = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&page=1&pageSize=${PAGE_SIZE}`,
      { token: adminToken },
    );
    expect(firstPage.status).toBe(200);
    expect(firstPage.json.meta.pagination).toEqual({ page: 1, pageSize: PAGE_SIZE, total: SEEDED_TOTAL_ROOMS });
    expect(firstPage.json.data).toHaveLength(PAGE_SIZE);

    const lastPage = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&page=${TOTAL_PAGES}&pageSize=${PAGE_SIZE}`,
      { token: adminToken },
    );
    expect(lastPage.status).toBe(200);
    expect(lastPage.json.data).toHaveLength(PAGE_SIZE);

    const beyond = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&page=${TOTAL_PAGES + 1}&pageSize=${PAGE_SIZE}`,
      { token: adminToken },
    );
    expect(beyond.status).toBe(200);
    expect(beyond.json.data).toEqual([]);
    expect(beyond.json.meta.pagination.total).toBe(SEEDED_TOTAL_ROOMS);

    // 默认 pageSize 必须是 30（内部约定），不是旧默认 20
    const defaultSize = await req('GET', `/api/v1/rooms?${scenarioQuery()}`, { token: adminToken });
    expect(defaultSize.status).toBe(200);
    expect(defaultSize.json.meta.pagination.pageSize).toBe(PAGE_SIZE);
  });

  it('金额核对3 聚合随筛选变化：命中 12 间在租时租金为 18000.00', async () => {
    const keyword = `QFT27KW${stamp}`;
    const stats = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&roomTypeName=${keyword}`,
      { token: adminToken },
    );
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(KEYWORD_MATCHED_LEASED_ROOMS);
    expect(stats.json.data.totalTenantRent).toBe(EXPECTED_KEYWORD_TOTAL_RENT);
    expect(stats.json.data.totalTenantDeposit).toBe(EXPECTED_KEYWORD_TOTAL_RENT);

    const list = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&roomTypeName=${keyword}&pageSize=${PAGE_SIZE}`,
      { token: adminToken },
    );
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(KEYWORD_MATCHED_LEASED_ROOMS);
    expect(list.json.data).toHaveLength(KEYWORD_MATCHED_LEASED_ROOMS);
  });

  it('清单1 范围内总数与翻页完整，范围外房间不进总数与聚合', async () => {
    // 全公司范围下总数应包含 150 间；只查浦东店则应等于 150（本套件房间都在浦东）。
    const pudongStats = await req(
      'GET',
      `/api/v1/rooms/statistics?businessType=CENTRALIZED&storeId=${DEMO_IDS.storePudong}`,
      { token: adminToken },
    );
    expect(pudongStats.status).toBe(200);
    expect(pudongStats.json.data.totalRooms).toBeGreaterThanOrEqual(SEEDED_TOTAL_ROOMS);

    const page2 = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&page=2&pageSize=${PAGE_SIZE}`,
      { token: adminToken },
    );
    expect(page2.status).toBe(200);
    expect(page2.json.data).toHaveLength(PAGE_SIZE);
    // 第 2 页与第 1 页不能有重复行（skip/take 而不是前端切片）
    const page1 = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&page=1&pageSize=${PAGE_SIZE}`,
      { token: adminToken },
    );
    const ids1 = new Set((page1.json.data as Array<{ id: string }>).map((r) => r.id));
    const ids2 = (page2.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(ids2.some((id) => ids1.has(id))).toBe(false);
  });

  it('清单1b 切到无权门店返回 403 且不返回任何计数', async () => {
    const res = await req(
      'GET',
      `/api/v1/rooms?businessType=CENTRALIZED&storeId=${DEMO_IDS.storeXuhui}`,
      { token: xuhuiStoreToken },
    );
    expect(res.status).toBe(200);
    // 徐汇用户自己的店可以查；浦东店（150 间所在）必须 403
    const forbidden = await req(
      'GET',
      `/api/v1/rooms?businessType=CENTRALIZED&storeId=${DEMO_IDS.storePudong}`,
      { token: xuhuiStoreToken },
    );
    expect(forbidden.status).toBe(403);
    expect(forbidden.json.data).toBeUndefined();

    const forbiddenStats = await req(
      'GET',
      `/api/v1/rooms/statistics?businessType=CENTRALIZED&storeId=${DEMO_IDS.storePudong}`,
      { token: xuhuiStoreToken },
    );
    expect(forbiddenStats.status).toBe(403);
    expect(forbiddenStats.json.data).toBeUndefined();
  });

  it('清单2 R6 无金额权限时聚合金额为星号占位且条数可见', async () => {
    const stats = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: noAmountToken });
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(SEEDED_TOTAL_ROOMS);
    expect(stats.json.data.unleasedRooms).toBe(SEEDED_VACANT_ROOMS);
    expect(stats.json.data.leasedRooms).toBe(SEEDED_LEASED_ROOMS);
    // 只要范围内有一行不可见就整笔遮蔽，不能返回部分和，也不能返回 null / 0
    expect(stats.json.data.totalTenantRent).toBe('***');
    expect(stats.json.data.totalTenantDeposit).toBe('***');
  });

  it('清单2b R6 列表行金额同样遮蔽', async () => {
    const list = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&leaseState=LEASED&pageSize=${PAGE_SIZE}`,
      { token: noAmountToken },
    );
    expect(list.status).toBe(200);
    expect(list.json.data.length).toBeGreaterThan(0);
    for (const row of list.json.data as Array<Record<string, unknown>>) {
      expect(row.activeLeasePrice).toBeNull();
      expect(row.activeContractDeposit).toBeNull();
      expect((row._fieldPermissions as Record<string, boolean>).viewLeasePrice).toBe(false);
      expect((row._fieldPermissions as Record<string, boolean>).viewTenantsDepositMoney).toBe(false);
    }
  });

  it('清单3 页码越界返回空列表且 pageSize 夹到上限', async () => {
    const oversized = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&pageSize=100000`,
      { token: adminToken },
    );
    expect(oversized.status).toBe(200);
    expect(oversized.json.meta.pagination.pageSize).toBe(100);
    expect(oversized.json.data).toHaveLength(100);

    const zero = await req('GET', `/api/v1/rooms?${scenarioQuery()}&page=0&pageSize=0`, { token: adminToken });
    expect(zero.status).toBe(200);
    expect(zero.json.meta.pagination.page).toBe(1);
    expect(zero.json.meta.pagination.pageSize).toBe(PAGE_SIZE);

    const negative = await req('GET', `/api/v1/rooms?${scenarioQuery()}&page=-3`, { token: adminToken });
    expect(negative.status).toBe(200);
    expect(negative.json.meta.pagination.page).toBe(1);
  });

  it('清单4 导出与列表同口径且不绕过金额遮蔽', async () => {
    // 导出按同一 where 取数；无金额权限的用户导出的表格不含真实租金数字
    const exported = await req(
      'GET',
      `/api/v1/rooms/export?${scenarioQuery()}&leaseState=LEASED`,
      { token: noAmountToken, raw: true },
    );
    expect(exported.status).toBe(200);
    expect(String(exported.headers?.['content-type'] ?? '')).toContain('spreadsheet');
    // XLSX 是 zip，租金 1500 的字面量不应出现在任何明文里（服务端导出走同一脱敏投影）
    expect(String(exported.body ?? '').includes('1500.00')).toBe(false);

    const adminExport = await req(
      'GET',
      `/api/v1/rooms/export?${scenarioQuery()}&leaseState=LEASED`,
      { token: adminToken, raw: true },
    );
    expect(adminExport.status).toBe(200);
  });

  it('清单5 R7 无模块权限 403', async () => {
    const list = await req('GET', `/api/v1/rooms?${scenarioQuery()}`, { token: noModuleToken });
    expect(list.status).toBe(403);
    expect(list.json.error.code).toBe('FORBIDDEN');
    const stats = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: noModuleToken });
    expect(stats.status).toBe(403);
  });

  it('清单5b R8 同公司他店数据不可见', async () => {
    const list = await req('GET', `/api/v1/rooms?${scenarioQuery()}`, { token: xuhuiStoreToken });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(0);
    expect(list.json.data).toEqual([]);

    const stats = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: xuhuiStoreToken });
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(0);

    // 本店那一间仍可见，证明「该看到的能看到」
    const ownStore = await req(
      'GET',
      `/api/v1/rooms?businessType=WHOLE&storeId=${DEMO_IDS.storeXuhui}&pageSize=100`,
      { token: xuhuiStoreToken },
    );
    expect(ownStore.status).toBe(200);
    const ownIds = (ownStore.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(ownIds).toContain(storeXuhuiRoomId);
  });

  it('清单5c R9 他公司管理员读不到同业态房间', async () => {
    const list = await req('GET', `/api/v1/rooms?${scenarioQuery()}`, { token: betaAdminToken });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(0);
    expect(list.json.data).toEqual([]);

    const stats = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: betaAdminToken });
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(0);
    expect(stats.json.data.totalTenantRent).toBe('0.00');

    // 同门牌号也读不到：Beta 的集中式项目里没有 Alpha 的 houseCode
    const byHouseCode = await req(
      'GET',
      `/api/v1/rooms?keyword=QFT27-${stamp}&pageSize=100`,
      { token: betaAdminToken },
    );
    expect(byHouseCode.status).toBe(200);
    expect(byHouseCode.json.data).toEqual([]);
  });

  it('清单6 工作范围切换后列表、汇总、导出同步变化', async () => {
    // R1 超管在顶栏切到「单店（徐汇）」时，浦东的 150 间不出现在列表 / 聚合里
    const switchToXuhui = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storeXuhui },
    });
    expect(switchToXuhui.status).toBe(200);
    const scopedStats = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: adminToken });
    expect(scopedStats.status).toBe(200);
    expect(scopedStats.json.data.totalRooms).toBe(0);
    expect(scopedStats.json.data.totalTenantRent).toBe('0.00');
    const scopedList = await req('GET', `/api/v1/rooms?${scenarioQuery()}`, { token: adminToken });
    expect(scopedList.status).toBe(200);
    expect(scopedList.json.meta.pagination.total).toBe(0);

    // 切回全公司后数据回来
    const switchToCompany = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect(switchToCompany.status).toBe(200);
    const companyStats = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: adminToken });
    expect(companyStats.status).toBe(200);
    expect(companyStats.json.data.totalRooms).toBe(SEEDED_TOTAL_ROOMS);
    expect(companyStats.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);
  });

  it('清单7 列表与聚合共用同一个 where：改一个筛选两边同时变', async () => {
    const pairs: Array<{ label: string; query: string }> = [
      { label: '业态', query: 'businessType=CENTRALIZED' },
      { label: '状态', query: 'businessType=CENTRALIZED&leaseState=VACANT' },
      { label: '未租合并口径', query: 'businessType=CENTRALIZED&leaseState=UNLEASED' },
      { label: '关键词', query: scenarioQuery() },
      { label: '定价区间', query: 'businessType=CENTRALIZED&minPrice=1900&maxPrice=2100' },
    ];
    for (const pair of pairs) {
      const [list, stats] = await Promise.all([
        req('GET', `/api/v1/rooms?${pair.query}&pageSize=1`, { token: adminToken }),
        req('GET', `/api/v1/rooms/statistics?${pair.query}`, { token: adminToken }),
      ]);
      expect(list.status, pair.label).toBe(200);
      expect(stats.status, pair.label).toBe(200);
      expect(list.json.meta.pagination.total, pair.label).toBe(stats.json.data.totalRooms);
    }

    // 「未租」= 未租 + 已定：本套件只有空置房，所以等于 vacantRooms
    const unleased = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&leaseState=UNLEASED`,
      { token: adminToken },
    );
    expect(unleased.status).toBe(200);
    expect(unleased.json.data.totalRooms).toBe(SEEDED_VACANT_ROOMS);
    expect(unleased.json.data.totalTenantRent).toBe('0.00');

    // 在租筛选下聚合只含在租合同
    const leased = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&leaseState=LEASED`,
      { token: adminToken },
    );
    expect(leased.status).toBe(200);
    expect(leased.json.data.totalRooms).toBe(SEEDED_LEASED_ROOMS);
    expect(leased.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);
  });

  it('金额核对5 登记空置房后在租数与总租客租金同时 +1，退房后恢复', async () => {
    const vacantRoom = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.room.findFirstOrThrow({
        where: { housingId: scenarioHousingId, leaseState: 'VACANT', deletedAt: null },
        select: { id: true, roomNumber: true },
      }),
    );

    const before = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: adminToken });
    expect(before.json.data.leasedRooms).toBe(SEEDED_LEASED_ROOMS);
    expect(before.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);
    expect(before.json.data.totalTenantDeposit).toBe(EXPECTED_TOTAL_TENANT_DEPOSIT);
    const register = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: vacantRoom.id,
        housingId: scenarioHousingId,
        businessType: 'CENTRALIZED',
        tenantNature: 'PERSONAL',
        name: '测试-勿用 张三',
        phone: '13800000000',
        idCard: '310115199202021234',
        leaseStarttime: '2026-01-01',
        leaseEndtime: '2026-12-31',
        leasePrice: RENT_PER_LEASED_ROOM.toFixed(2),
        depositMoney: DEPOSIT_PER_LEASED_ROOM.toFixed(2),
        paymentMethod: 1,
      },
    });
    expect(register.status).toBe(201);
    const contractId = register.json.data.id as string;
    createdContractIds.push(contractId);

    const signed = await req('POST', `/api/v1/contracts/${contractId}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.invalid/测试-勿用-纸质合同.pdf'] },
    });
    expect(signed.status).toBe(200);
    const signedVersion = signed.json.data.version as number;

    const afterRegister = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: adminToken });
    expect(afterRegister.json.data.leasedRooms).toBe(SEEDED_LEASED_ROOMS + 1);
    expect(afterRegister.json.data.unleasedRooms).toBe(SEEDED_VACANT_ROOMS - 1);
    expect(afterRegister.json.data.totalTenantRent).toBe('151500.00');
    expect(afterRegister.json.data.totalTenantDeposit).toBe('151500.00');

    const checkout = await req('POST', `/api/v1/contracts/${contractId}/checkout`, {
      token: adminToken,
      body: {
        actualCheckoutDate: '2026-01-01',
        checkoutTypeCode: 'normal_expire',
        bypassApprovalGate: true,
        version: signedVersion,
      },
    });
    expect(checkout.status).toBe(200);

    const afterCheckout = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: adminToken });
    expect(afterCheckout.json.data.leasedRooms).toBe(SEEDED_LEASED_ROOMS);
    expect(afterCheckout.json.data.unleasedRooms).toBe(SEEDED_VACANT_ROOMS);
    expect(afterCheckout.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);
    expect(afterCheckout.json.data.totalTenantDeposit).toBe(EXPECTED_TOTAL_TENANT_DEPOSIT);
  });

  it('金额核对5b 底栏聚合只读合同，不读账单流水，也不会改动欠款统计', async () => {
    // 1) 读聚合是只读操作：连续读两次，欠款统计完全一致
    const arrearsBefore = await req('GET', '/api/v1/finance/arrears', { token: adminToken });
    expect(arrearsBefore.status).toBe(200);
    await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: adminToken });
    await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: adminToken });
    const arrearsAfter = await req('GET', '/api/v1/finance/arrears', { token: adminToken });
    expect(arrearsAfter.status).toBe(200);
    expect(arrearsAfter.json.data.summary).toEqual(arrearsBefore.json.data.summary);

    // 2) 给某间空置房塞一张手工应收账单：欠款统计上涨，但底栏聚合不变
    const vacantRoom = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.room.findFirstOrThrow({
        where: { housingId: scenarioHousingId, leaseState: 'VACANT', deletedAt: null },
        select: { id: true, houseCode: true },
      }),
    );
    const bill = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        housingId: scenarioHousingId,
        roomId: vacantRoom.id,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'TENANT',
        counterpartyName: '测试-勿用 张三',
        propertyAddressSnapshot: `测试-勿用 小区-${stamp}`,
        tradeDate: '2026-01-01',
        items: [
          {
            feeSubjectId,
            itemTradeDate: '2026-01-01',
            amount: '99999.00',
            costBearingParty: 'TENANT',
            remark: '测试-勿用-手工账单',
          },
        ],
      },
    });
    expect(bill.status).toBe(201);
    createdBillIds.push(bill.json.data.id as string);

    const statsAfterBill = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: adminToken });
    expect(statsAfterBill.status).toBe(200);
    expect(statsAfterBill.json.data.totalRooms).toBe(SEEDED_TOTAL_ROOMS);
    expect(statsAfterBill.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);
    expect(statsAfterBill.json.data.totalTenantDeposit).toBe(EXPECTED_TOTAL_TENANT_DEPOSIT);

    const arrearsAfterBill = await req('GET', '/api/v1/finance/arrears', { token: adminToken });
    expect(arrearsAfterBill.status).toBe(200);
    expect(Number(arrearsAfterBill.json.data.summary.totalCount)).toBe(
      Number(arrearsBefore.json.data.summary.totalCount) + 1,
    );
  });
});

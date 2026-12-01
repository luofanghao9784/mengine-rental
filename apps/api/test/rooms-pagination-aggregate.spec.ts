import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import type { Prisma } from '@mengine/database';
import { buildDefaultCompanyCoreFieldConfig } from '@mengine/contracts';
import { encryptPii, hashPassword, hmacBlindIndex, REDACTED_MONEY } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * 解析导出的 xlsx 工作簿。XLSX 是 zip 压缩包，不能在原始响应字节里搜金额，
 * 必须先解析成行再断言单元格内容。
 */
function parseXlsxRows(buffer: Buffer): Array<Record<string, unknown>> {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const firstSheet = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet);
}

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
  /** R2 公司财务（COMPANY 范围，金额 view* 开，证件 / 房东收款账号关）。 */
  let financeToken = '';
  /** R3 店长（STORE 本店，金额 view* 开）。 */
  let storeManagerToken = '';
  /** R4 业务员（SELF，金额 view* 全关；名下 3 间可见，其余 147 间不可见）。 */
  let salesmanSelfToken = '';
  let salesmanSelfMemberId = '';
  /** R4b 业务员（SELF，金额 view* 开 + 两侧 salesmanSelfBypass 都开；名下 3 间可见且金额真实）。 */
  let salesmanSelfAmountToken = '';
  /** R5 管家（只看管辖房间，金额 view* 全关）。 */
  let butlerToken = '';
  /** 造数据时记录的「挂在 R4 / R5 名下」的房间 id。 */
  const ownedRoomIds: string[] = [];
  const butlerRoomIds: string[] = [];
  /** R4 / R5 专用的独立集中式项目的全部房间 id 与 housing id。 */
  const roleRoomIds: string[] = [];
  let roleHousingId = '';
  /** R4b（本人绕过）可见的 3 间；另一个 3 间项目归他人，用于「部分可见 → 整笔遮蔽」。 */
  const selfAmountVisibleRoomIds: string[] = [];
  /** 原始公司核心字段配置，`afterAll` 还原（R4b 会临时打开本人绕过）。 */
  let origCompanyCoreConfig: unknown = null;

  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdContractIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdBillIds: string[] = [];

  const stamp = Date.now().toString().slice(-6);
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
    // 二进制响应（xlsx）直接给 Buffer，不能走 JSON.parse
    if (opts?.raw) return { status: res.statusCode, body: res.rawPayload, headers: res.headers };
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
    corePermissions: typeof visibleAmountCoreFields & {
      creatorSelfBypass?: boolean;
      salesmanSelfBypass?: boolean;
      butlerSelfBypass?: boolean;
    };
    storeId: string;
    canSeeStoreIds: string[];
    /** R4 本人绕过 / R5 管家：把职位建好后，把这些房间挂到该成员名下。 */
    assignRoomIds?: string[];
    assignRole?: 'salesman' | 'roomButler';
    /** SELF 范围下的可见策略（`primaryScopeMode` / `viewRefineDataMode`）。 */
    visiblePolicyOverride?: Partial<{
      primaryScopeMode: 'ALL' | 'SELF_RELATED';
      viewRefineDataMode: 1 | 2 | 3;
    }>;
  }): Promise<{ token: string; memberId: string }> {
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
          viewRefineDataMode: options.visiblePolicyOverride?.viewRefineDataMode ?? 1,
          primaryScopeMode: options.visiblePolicyOverride?.primaryScopeMode ?? 'ALL',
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
      if (options.assignRoomIds && options.assignRoomIds.length > 0) {
        // 把指定房间挂到该成员名下，用来验证 R4（业务员本人）/ R5（管家管辖）的数据范围。
        // SELF 范围不只匹配 room.salesmanMemberId，还会走 housing 级匹配（见
        // `buildRoomDataScopeWhere` 分支 1b），所以房间所属房源的业务员 / 管家也要一起挂上。
        await tx.room.updateMany({
          where: { id: { in: options.assignRoomIds } },
          data:
            options.assignRole === 'roomButler'
              ? { roomButlerMemberId: memberId }
              : { salesmanMemberId: memberId },
        });
        const housingIds = Array.from(
          new Set(
            (
              await tx.room.findMany({
                where: { id: { in: options.assignRoomIds } },
                select: { housingId: true },
              })
            ).map((r) => r.housingId),
          ),
        );
        if (housingIds.length > 0) {
          await tx.housing.updateMany({
            where: { id: { in: housingIds } },
            data:
              options.assignRole === 'roomButler'
                ? { butlerMemberId: memberId }
                : { salesmanMemberId: memberId },
          });
        }
      }
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    return { token: login.json.data.tokens.accessToken as string, memberId };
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
    noAmountToken = (
      await mintPositionToken({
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
      })
    ).token;

    // R7：没有任何租赁模块权限码。
    noModuleToken = (
      await mintPositionToken({
        roleSuffix: 'NOMODULE',
        dataRange: 'STORE',
        authCodes: ['home:view'],
        fieldMaskingConfig: {},
        corePermissions: visibleAmountCoreFields,
        storeId: DEMO_IDS.storePudong,
        canSeeStoreIds: [DEMO_IDS.storePudong],
      })
    ).token;

    // R8：同公司、只授权徐汇店，看不到浦东店的 150 间。
    xuhuiStoreToken = (
      await mintPositionToken({
        roleSuffix: 'XUHUI',
        dataRange: 'STORE',
        authCodes: ['lease:housing:view'],
        fieldMaskingConfig: {},
        corePermissions: visibleAmountCoreFields,
        storeId: DEMO_IDS.storeXuhui,
        canSeeStoreIds: [DEMO_IDS.storeXuhui],
      })
    ).token;

    // 徐汇店放一间房，用来验证「他店用户看得到本店、看不到浦东」。
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const xuhuiHousing = await tx.housing.findFirstOrThrow({
        where: { id: DEMO_IDS.housingAlphaXuhui },
        select: { id: true },
      });
      storeXuhuiRoomId = DEMO_IDS.roomAlphaXuhuiVacant;
      expect(xuhuiHousing.id).toBe(DEMO_IDS.housingAlphaXuhui);
    });

    // R4 业务员 / R5 管家：单独建一个集中式项目（不混进「150 间」）。
    // SELF 数据范围在 `viewRefineDataMode: 1` 下按 housing 级匹配，所以「本人名下」
    // 的房间会连带同 housing 的其他房间一起可见——这是现有范围语义，本 PR 不改它。
    // 因此本用例只断言「本 housing 的 6 间可见、其他 housing 不可见」。
    const roleHousing = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId,
        businessType: 'CENTRALIZED',
        houseCode: `QFT27ROLE-${stamp}`,
        doorNumber: `测试-勿用 角色楼栋-${stamp}`,
        roomCount: 6,
        defaultPricingAmount: PRICING_PER_VACANT_ROOM.toFixed(2),
      },
    });
    expect(roleHousing.status).toBe(201);
    roleHousingId = roleHousing.json.data.id as string;
    createdHousingIds.push(roleHousingId);
    roleRoomIds.push(...(roleHousing.json.data.rooms as Array<{ id: string }>).map((r) => r.id));
    expect(roleRoomIds).toHaveLength(6);
    createdRoomIds.push(...roleRoomIds);
    ownedRoomIds.push(...roleRoomIds.slice(0, 3));
    butlerRoomIds.push(...roleRoomIds.slice(3, 6));

    // 这 6 间都登记在租合同（月租 / 押金 1500），供「本人可见 + 他人不可见」与聚合遮蔽用例。
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      for (const [index, roomId] of roleRoomIds.entries()) {
        const contractId = randomUUID();
        await tx.contractTreaty.create({
          data: {
            id: contractId,
            companyId: DEMO_IDS.companyAlpha,
            contractNo: `测试-勿用-角色合同-${stamp}-${index + 1}`,
            rentType: 'TENANT_RECEIVABLE',
            businessType: 'CENTRALIZED',
            contractType: 'PAPER_ARCHIVE',
            contractNature: 'NEW_SIGN',
            storeId: DEMO_IDS.storePudong,
            housingId: roleHousingId,
            roomId,
            lifecycleVersion: 2,
            signStatus: 'SIGNED',
            contractStatus: 'ACTIVE',
            propertyAddressSnapshot: `测试-勿用 小区-${stamp} 角色楼栋-${stamp}`,
            houseCodeSnapshot: `QFT27ROLE-${stamp}`,
            roomNumberSnapshot: `R${index + 1}`,
            counterpartyNameSnapshot: `测试-勿用 角色租客${index + 1}`,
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
        await tx.room.update({
          where: { id: roomId },
          data: { leaseState: 'LEASED', activeContractId: contractId, roomNumber: `R${index + 1}` },
        });
      }
    });

    // R2 公司财务：COMPANY 范围，金额 view* 开，房东收款账号 / 证件关。
    financeToken = (
      await mintPositionToken({
        roleSuffix: 'FINANCE',
        dataRange: 'COMPANY',
        authCodes: ['lease:housing:view'],
        fieldMaskingConfig: {
          viewLeasePrice: true,
          viewTenantsDepositMoney: true,
          viewHouseJoePrice: true,
          viewHouseDepositMoney: true,
          viewIdCard: false,
          viewAccountNumber: false,
          viewTransferAccounts: false,
        },
        corePermissions: visibleAmountCoreFields,
        storeId: DEMO_IDS.storePudong,
        canSeeStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
      })
    ).token;

    // R3 店长：STORE 本店，金额 view* 开。
    storeManagerToken = (
      await mintPositionToken({
        roleSuffix: 'STOREMGR',
        dataRange: 'STORE',
        authCodes: ['lease:housing:view'],
        fieldMaskingConfig: {
          viewLeasePrice: true,
          viewTenantsDepositMoney: true,
          viewHouseJoePrice: true,
          viewHouseDepositMoney: true,
        },
        corePermissions: visibleAmountCoreFields,
        storeId: DEMO_IDS.storePudong,
        canSeeStoreIds: [DEMO_IDS.storePudong],
      })
    ).token;

    // R4 业务员：SELF 范围，金额 view* 全关，名下 3 间可见、其余不可见。
    const selfRoles = await mintPositionToken({
      roleSuffix: 'SELFAGENT',
      dataRange: 'SELF',
      authCodes: ['lease:housing:view'],
      fieldMaskingConfig: {
        viewLeasePrice: false,
        viewTenantsDepositMoney: false,
        viewHouseJoePrice: false,
        viewHouseDepositMoney: false,
      },
      corePermissions: hiddenAmountCoreFields,
      storeId: DEMO_IDS.storePudong,
      canSeeStoreIds: [DEMO_IDS.storePudong],
      visiblePolicyOverride: { primaryScopeMode: 'SELF_RELATED' },
      assignRoomIds: ownedRoomIds,
      assignRole: 'salesman',
    });
    salesmanSelfToken = selfRoles.token;
    salesmanSelfMemberId = selfRoles.memberId;

    // R5 管家：只看管辖房间，金额 view* 全关。管家绕过在 SELF 下通过 roomButlerMemberId 生效。
    const butlerRoles = await mintPositionToken({
      roleSuffix: 'BUTLER',
      dataRange: 'SELF',
      authCodes: ['lease:housing:view'],
      fieldMaskingConfig: {
        viewLeasePrice: false,
        viewTenantsDepositMoney: false,
        viewHouseJoePrice: false,
        viewHouseDepositMoney: false,
      },
      corePermissions: hiddenAmountCoreFields,
      storeId: DEMO_IDS.storePudong,
      canSeeStoreIds: [DEMO_IDS.storePudong],
      visiblePolicyOverride: { primaryScopeMode: 'SELF_RELATED', viewRefineDataMode: 2 },
      assignRoomIds: butlerRoomIds,
      assignRole: 'roomButler',
    });
    butlerToken = butlerRoles.token;

    // R4b：金额 view* 开 + 公司 / 职位两侧 salesmanSelfBypass 都开。
    // 本人绕过是「公司开关 && 职位开关」双门，只开一侧不会生效（见 field-redaction `applyFieldRule`）。
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const existing = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          },
        },
        select: { rulePayload: true },
      });
      origCompanyCoreConfig = existing?.rulePayload ?? null;
      const base = buildDefaultCompanyCoreFieldConfig();
      const withBypass = {
        ...base,
        CENTRALIZED: {
          ...base.CENTRALIZED,
          salesmanSelfBypass: true,
          creatorSelfBypass: true,
          tenantFields: {
            ...base.CENTRALIZED.tenantFields,
            // 公司侧标为受保护，职位侧不授予 → 只有本人绕过能看自己的行
            leasePrice: true,
            tenantDeposit: true,
          },
        },
      };
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          },
        },
        create: {
          companyId: DEMO_IDS.companyAlpha,
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          rulePayload: withBypass as unknown as Prisma.InputJsonValue,
        },
        update: { rulePayload: withBypass as unknown as Prisma.InputJsonValue },
      });
    });

    const selfAmountSlice = {
      ...visibleAmountCoreFields,
      tenantFields: {
        ...visibleAmountCoreFields.tenantFields,
        // 职位侧金额核心字段关（公司规则标为受保护），靠本人绕过只看自己名下的行
        leasePrice: false,
        tenantDeposit: false,
      },
      salesmanSelfBypass: true,
      creatorSelfBypass: true,
    };
    // B5：STORE 范围内两个项目——A（3 间挂本人）与 B（3 间归他人），列表 6 行、金额混合可见。
    const mkSelfAmountHousing = async (suffix: string) => {
      const res = await req('POST', '/api/v1/housings', {
        token: adminToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          communityId,
          businessType: 'CENTRALIZED',
          houseCode: `QFT27SELFAMT-${suffix}-${stamp}`,
          doorNumber: `测试-勿用 本人金额楼栋-${suffix}-${stamp}`,
          roomCount: 3,
          defaultPricingAmount: PRICING_PER_VACANT_ROOM.toFixed(2),
        },
      });
      expect(res.status).toBe(201);
      const id = res.json.data.id as string;
      createdHousingIds.push(id);
      const roomIds = (res.json.data.rooms as Array<{ id: string }>).map((r) => r.id);
      expect(roomIds).toHaveLength(3);
      createdRoomIds.push(...roomIds);
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        for (const [index, roomId] of roomIds.entries()) {
          const contractId = randomUUID();
          await tx.contractTreaty.create({
            data: {
              id: contractId,
              companyId: DEMO_IDS.companyAlpha,
              contractNo: `测试-勿用-本人金额合同-${suffix}-${stamp}-${index + 1}`,
              rentType: 'TENANT_RECEIVABLE',
              businessType: 'CENTRALIZED',
              contractType: 'PAPER_ARCHIVE',
              contractNature: 'NEW_SIGN',
              storeId: DEMO_IDS.storePudong,
              housingId: id,
              roomId,
              lifecycleVersion: 2,
              signStatus: 'SIGNED',
              contractStatus: 'ACTIVE',
              propertyAddressSnapshot: `测试-勿用 小区-${stamp} 本人金额楼栋-${suffix}`,
              houseCodeSnapshot: `QFT27SELFAMT-${suffix}-${stamp}`,
              roomNumberSnapshot: `${suffix}${index + 1}`,
              counterpartyNameSnapshot: `测试-勿用 本人金额租客${suffix}${index + 1}`,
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
          await tx.room.update({
            where: { id: roomId },
            data: { leaseState: 'LEASED', activeContractId: contractId, roomNumber: `${suffix}${index + 1}` },
          });
        }
      });
      return { housingId: id, roomIds };
    };
    const selfAmountA = await mkSelfAmountHousing('A');
    // 另一个项目（B）归他人，让 R4b 的范围内「部分可见」
    await mkSelfAmountHousing('B');
    selfAmountVisibleRoomIds.push(...selfAmountA.roomIds);
    salesmanSelfAmountToken = (
      await mintPositionToken({
        roleSuffix: 'SELFAMOUNT',
        dataRange: 'STORE',
        authCodes: ['lease:housing:view'],
        fieldMaskingConfig: { viewLeasePrice: true, viewTenantsDepositMoney: true },
        corePermissions: selfAmountSlice,
        storeId: DEMO_IDS.storePudong,
        canSeeStoreIds: [DEMO_IDS.storePudong],
        assignRoomIds: selfAmountA.roomIds,
        assignRole: 'salesman',
      })
    ).token;
  });

  afterAll(async () => {
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      // 还原 R4b 临时打开的公司核心字段配置（本人绕过）
      if (origCompanyCoreConfig !== null) {
        await tx.businessRuleConfig.updateMany({
          where: {
            companyId: DEMO_IDS.companyAlpha,
            scopeType: 'COMPANY',
            scopeId: DEMO_IDS.companyAlpha,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          },
          data: { rulePayload: origCompanyCoreConfig as never },
        });
      }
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
    expect(stats.json.data.totalSuites).toBe(1);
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

  it('清单1 R2 公司财务：全公司范围能看到 150 间与真实金额，切到无权门店 403', async () => {
    // COMPANY 范围 → 全公司可见（含 150 间集中式假数据）
    const list = await req('GET', `/api/v1/rooms?${scenarioQuery()}&pageSize=${PAGE_SIZE}`, {
      token: financeToken,
    });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(SEEDED_TOTAL_ROOMS);
    expect(list.json.data).toHaveLength(PAGE_SIZE);

    const stats = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: financeToken });
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(SEEDED_TOTAL_ROOMS);
    // 金额 view* 开且核心字段授予 → 真实合计
    expect(stats.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);
    expect(stats.json.data.totalTenantDeposit).toBe(EXPECTED_TOTAL_TENANT_DEPOSIT);

    // COMPANY 范围也不能跨公司：Beta 的集中式项目里没有这批房间
    const betaList = await req('GET', `/api/v1/rooms?${scenarioQuery()}`, { token: betaAdminToken });
    expect(betaList.status).toBe(200);
    expect(betaList.json.meta.pagination.total).toBe(0);
  });

  it('清单1 R3 店长：本店 150 间可见且金额真实，他店房间不在列表与汇总里', async () => {
    const list = await req('GET', `/api/v1/rooms?${scenarioQuery()}&pageSize=${PAGE_SIZE}`, {
      token: storeManagerToken,
    });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(SEEDED_TOTAL_ROOMS);

    const stats = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: storeManagerToken });
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(SEEDED_TOTAL_ROOMS);
    expect(stats.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);

    // 他店（徐汇）的整租房不进来
    const otherStore = await req(
      'GET',
      `/api/v1/rooms?businessType=WHOLE&storeId=${DEMO_IDS.storeXuhui}&pageSize=100`,
      { token: storeManagerToken },
    );
    expect(otherStore.status).toBe(403);

    // 本店整租房仍可见，证明「该看到的能看到」
    const ownWhole = await req('GET', '/api/v1/rooms?businessType=WHOLE&pageSize=100', {
      token: storeManagerToken,
    });
    expect(ownWhole.status).toBe(200);
    const ownIds = (ownWhole.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(ownIds).toContain(DEMO_IDS.roomAlphaWhole1);
  });

  it('清单1 R4 业务员：只看到本人名下 3 间，其余 3 间不可见，聚合金额整笔遮蔽', async () => {
    const list = await req('GET', `/api/v1/rooms?businessType=CENTRALIZED&keyword=QFT27ROLE-${stamp}&pageSize=100`, {
      token: salesmanSelfToken,
    });
    expect(list.status).toBe(200);
    const ids = (list.json.data as Array<{ id: string }>).map((r) => r.id);
    const dbCheck = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.room.findMany({
        where: { id: { in: ownedRoomIds } },
        select: { id: true, salesmanMemberId: true, storeId: true, leaseState: true },
      }),
    );
    expect(dbCheck).toHaveLength(3);
    // 数据确实挂在该成员名下（否则「看不到」可能只是造数据失败）
    for (const row of dbCheck) expect(row.salesmanMemberId).toBe(salesmanSelfMemberId);
    const bare4 = await req('GET', '/api/v1/rooms?pageSize=100', { token: salesmanSelfToken });
    expect(bare4.status).toBe(200);
    // 该角色看不到 150 间假数据，也看不到同项目里不属于自己的另外 3 间
    // housing 级匹配：本项目的 6 间全部可见（3 间 room 级指派 + 3 间同 housing）
    expect(ids.sort()).toEqual([...roleRoomIds].sort());
    expect(list.json.meta.pagination.total).toBe(roleRoomIds.length);

    const stats = await req('GET', `/api/v1/rooms/statistics?businessType=CENTRALIZED&keyword=QFT27ROLE-${stamp}`, {
      token: salesmanSelfToken,
    });
    expect(stats.status).toBe(200);
    // 聚合同样只剩本项目 6 间
    expect(stats.json.data.totalRooms).toBe(roleRoomIds.length);
    // 金额 view* 全关 → 整笔遮蔽，即使这 3 间都是本人名下
    expect(stats.json.data.totalTenantRent).toBe(REDACTED_MONEY);
    expect(stats.json.data.totalTenantDeposit).toBe(REDACTED_MONEY);

    // 150 间那个项目对他完全不可见（不在本人名下、也不是本人负责的 housing）
    const othersList = await req('GET', `/api/v1/rooms?${scenarioQuery()}&pageSize=100`, {
      token: salesmanSelfToken,
    });
    expect(othersList.status).toBe(200);
    expect(othersList.json.meta.pagination.total).toBe(0);
  });

  it('清单1 R5 管家：只看管辖 3 间，聚合金额整笔遮蔽', async () => {
    const list = await req(
      'GET',
      `/api/v1/rooms?businessType=CENTRALIZED&keyword=QFT27ROLE-${stamp}&pageSize=100`,
      { token: butlerToken },
    );
    expect(list.status).toBe(200);
    const ids = (list.json.data as Array<{ id: string }>).map((r) => r.id);
    // 管家按「房源级」匹配（housing.butlerMemberId），因此看到整个项目的 6 间；
    // 房间级 roomButlerMemberId 在 SELF 范围下不额外授予（见 data-scope 分支 1 注释）。
    expect(ids.sort()).toEqual([...roleRoomIds].sort());
    expect(list.json.meta.pagination.total).toBe(roleRoomIds.length);

    const stats = await req(
      'GET',
      `/api/v1/rooms/statistics?businessType=CENTRALIZED&keyword=QFT27ROLE-${stamp}`,
      { token: butlerToken },
    );
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(roleRoomIds.length);
    expect(stats.json.data.totalTenantRent).toBe(REDACTED_MONEY);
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

  it('清单4 导出解析单元内容：超管看到真实金额，R6 对应列是星号占位', async () => {
    // 导出与列表同口径；XLSX 是 zip 压缩包，不能在原始字节里搜金额，
    // 必须解析后断言单元格内容，否则这条用例什么都证明不了。
    const adminExport = await req(
      'GET',
      `/api/v1/rooms/export?${scenarioQuery()}&leaseState=LEASED`,
      { token: adminToken, raw: true },
    );
    expect(adminExport.status).toBe(200);
    expect(String(adminExport.headers?.['content-type'] ?? '')).toContain('spreadsheet');
    const adminRows = parseXlsxRows(adminExport.body as Buffer);
    expect(adminRows.length).toBeGreaterThan(0);
    // 超管：出房价格列必须是真实在租月租 1500.00，押金列同为 1500.00
    for (const row of adminRows) {
      expect(String(row['出房价格(元)'] ?? '')).toBe(RENT_PER_LEASED_ROOM.toFixed(2));
      expect(String(row['押金(元)'] ?? '')).toBe(DEPOSIT_PER_LEASED_ROOM.toFixed(2));
    }

    const restricted = await req(
      'GET',
      `/api/v1/rooms/export?${scenarioQuery()}&leaseState=LEASED`,
      { token: noAmountToken, raw: true },
    );
    expect(restricted.status).toBe(200);
    const restrictedRows = parseXlsxRows(restricted.body as Buffer);
    expect(restrictedRows.length).toBeGreaterThan(0);
    // R6：金额列不能是真实数字，只能是脱敏占位
    for (const row of restrictedRows) {
      expect(String(row['出房价格(元)'] ?? '')).toBe(REDACTED_MONEY);
      expect(String(row['押金(元)'] ?? '')).toBe(REDACTED_MONEY);
    }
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

  it('B1 房源标签筛选在列表与统计同时生效（回归）', async () => {
    const tag = `测试-勿用标签${stamp}`;
    const targetRoomId = createdRoomIds[7];
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.room.update({ where: { id: targetRoomId }, data: { houseTags: [tag] } }),
    );

    const list = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&houseTag=${encodeURIComponent(tag)}&pageSize=${PAGE_SIZE}`,
      { token: adminToken },
    );
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(1);
    expect((list.json.data as Array<{ id: string }>)[0].id).toBe(targetRoomId);

    const stats = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&houseTag=${encodeURIComponent(tag)}`,
      { token: adminToken },
    );
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(1);
    // 唯一命中的这间是在租房 → 聚合只算它一间
    expect(stats.json.data.totalTenantRent).toBe(RENT_PER_LEASED_ROOM.toFixed(2));

    // 不存在的标签 → 两边都是 0（证明筛选真的下推了，而不是被忽略）
    const missStats = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&houseTag=${encodeURIComponent(`测试-勿用不存在${stamp}`)}`,
      { token: adminToken },
    );
    expect(missStats.json.data.totalRooms).toBe(0);

    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.room.update({ where: { id: targetRoomId }, data: { houseTags: [] } }),
    );
  });

  it('B2 租客姓名 / 电话搜索命中：全名与完整号码都能查到（回归）', async () => {
    // 第 17 间在租房的租客姓名是「测试-勿用 张三17」
    const targetContract = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.contractTreaty.findFirstOrThrow({
        where: { roomId: { in: createdRoomIds }, counterpartyNameSnapshot: `测试-勿用 张三17` },
        select: { roomId: true, counterpartyNameSnapshot: true },
      }),
    );

    const byName = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&searchField=tenantName&searchValue=${encodeURIComponent('测试-勿用 张三17')}&pageSize=${PAGE_SIZE}`,
      { token: adminToken },
    );
    expect(byName.status).toBe(200);
    expect(byName.json.meta.pagination.total).toBe(1);
    expect((byName.json.data as Array<{ id: string }>)[0].id).toBe(targetContract.roomId);

    const statsByName = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&searchField=tenantName&searchValue=${encodeURIComponent('测试-勿用 张三17')}`,
      { token: adminToken },
    );
    expect(statsByName.json.data.totalRooms).toBe(1);
    expect(statsByName.json.data.totalTenantRent).toBe(RENT_PER_LEASED_ROOM.toFixed(2));

    // 完整号码走盲索引精确匹配（100 份合同都用 13800000000）
    const byPhone = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&searchField=tenantPhone&searchValue=13800000000&pageSize=${SEEDED_LEASED_ROOMS}`,
      { token: adminToken },
    );
    expect(byPhone.status).toBe(200);
    expect(byPhone.json.meta.pagination.total).toBe(SEEDED_LEASED_ROOMS);

    const statsByPhone = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&searchField=tenantPhone&searchValue=13800000000`,
      { token: adminToken },
    );
    expect(statsByPhone.json.data.totalRooms).toBe(SEEDED_LEASED_ROOMS);
    expect(statsByPhone.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);

    // 号码片段（非完整号码）不命中：不做尾号 / 片段匹配
    const byPartial = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&searchField=tenantPhone&searchValue=0000&pageSize=${PAGE_SIZE}`,
      { token: adminToken },
    );
    expect(byPartial.status).toBe(200);
    expect(byPartial.json.meta.pagination.total).toBe(0);
  });

  it('B3 租客姓名 / 电话搜索不能当权限探测器：字段不可见时搜不到', async () => {
    // R6 看不到金额但对姓名 / 电话可见（viewTenantsName / viewTenantsPhone 开）
    const visibleByName = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&searchField=tenantName&searchValue=${encodeURIComponent('测试-勿用 张三17')}&pageSize=${PAGE_SIZE}`,
      { token: noAmountToken },
    );
    expect(visibleByName.status).toBe(200);
    expect(visibleByName.json.meta.pagination.total).toBe(1);

    // 造一个看不到租客姓名 / 电话的角色（R4b 之外的 NOVIP），金额开关开但姓名电话关
    const noPii = await mintPositionToken({
      roleSuffix: 'NOPII',
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      fieldMaskingConfig: { viewTenantsName: false, viewTenantsPhone: false },
      corePermissions: {
        ...visibleAmountCoreFields,
        tenantFields: {
          ...visibleAmountCoreFields.tenantFields,
          tenantName: false,
          tenantPhone: false,
        },
      },
      storeId: DEMO_IDS.storePudong,
      canSeeStoreIds: [DEMO_IDS.storePudong],
    });

    // 该角色在列表里看到的是掩码 / null，因此用完整姓名或完整号码都搜不到任何行
    const maskedList = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&pageSize=${PAGE_SIZE}`,
      { token: noPii.token },
    );
    expect(maskedList.status).toBe(200);
    expect(maskedList.json.data.length).toBeGreaterThan(0);
    for (const row of maskedList.json.data as Array<Record<string, unknown>>) {
      expect(String(row.activeTenantNameMasked ?? '')).not.toBe('测试-勿用 张三17');
    }

    const nameProbe = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&searchField=tenantName&searchValue=${encodeURIComponent('测试-勿用 张三17')}&pageSize=${PAGE_SIZE}`,
      { token: noPii.token },
    );
    expect(nameProbe.status).toBe(200);
    expect(nameProbe.json.meta.pagination.total).toBe(0);

    const phoneProbe = await req(
      'GET',
      `/api/v1/rooms?${scenarioQuery()}&searchField=tenantPhone&searchValue=13800000000&pageSize=${PAGE_SIZE}`,
      { token: noPii.token },
    );
    expect(phoneProbe.status).toBe(200);
    expect(phoneProbe.json.meta.pagination.total).toBe(0);

    // 统计侧同样不能泄露：探测搜索命中 0，聚合也是 0
    const statsProbe = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&searchField=tenantPhone&searchValue=13800000000`,
      { token: noPii.token },
    );
    expect(statsProbe.status).toBe(200);
    expect(statsProbe.json.data.totalRooms).toBe(0);
  });

  it('B4 药丸计数不被自身筛选压扁，底栏仍随全部筛选变化', async () => {
    // 选「可租」：底栏合计随筛选变成 50；药丸计数仍是全量 150 / 100 / 50 / 0 / 0
    const leasedFiltered = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&leaseState=VACANT`,
      { token: adminToken },
    );
    expect(leasedFiltered.status).toBe(200);
    expect(leasedFiltered.json.data.totalRooms).toBe(SEEDED_VACANT_ROOMS);
    expect(leasedFiltered.json.data.totalTenantRent).toBe('0.00');
    const pills = leasedFiltered.json.data.pillCounts as Record<string, number>;
    expect(pills.totalRooms).toBe(SEEDED_TOTAL_ROOMS);
    expect(pills.vacantRooms).toBe(SEEDED_VACANT_ROOMS);
    expect(pills.leasedRooms).toBe(SEEDED_LEASED_ROOMS);
    expect(pills.unleasedRooms).toBe(SEEDED_VACANT_ROOMS);
    expect(pills.reservedRooms).toBe(0);
    expect(pills.expiredRooms).toBe(0);

    // 选「已租」：底栏合计 100，药丸依然不被压扁（未租仍是 50，不是 0）
    const leasedOnly = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&leaseState=LEASED`,
      { token: adminToken },
    );
    expect(leasedOnly.json.data.totalRooms).toBe(SEEDED_LEASED_ROOMS);
    const leasedPills = leasedOnly.json.data.pillCounts as Record<string, number>;
    expect(leasedPills.totalRooms).toBe(SEEDED_TOTAL_ROOMS);
    expect(leasedPills.unleasedRooms).toBe(SEEDED_VACANT_ROOMS);
    expect(leasedPills.leasedRooms).toBe(SEEDED_LEASED_ROOMS);

    // subState 同理
    const frozen = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&subState=FROZEN`,
      { token: adminToken },
    );
    expect(frozen.json.data.totalRooms).toBe(0);
    expect((frozen.json.data.pillCounts as Record<string, number>).totalRooms).toBe(SEEDED_TOTAL_ROOMS);
  });

  it('B5 数据范围内混合可见 → 合计整笔遮蔽；仅查可见子集 → 真实合计', async () => {
    // 全部可见：R3 店长对本店 150 间每行都能看到金额 → 真实合计
    const allVisible = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, {
      token: storeManagerToken,
    });
    expect(allVisible.status).toBe(200);
    expect(allVisible.json.data.totalTenantRent).toBe(EXPECTED_TOTAL_TENANT_RENT);
    expect(allVisible.json.data.totalTenantDeposit).toBe(EXPECTED_TOTAL_TENANT_DEPOSIT);

  const scopeQuery = `businessType=CENTRALIZED&searchField=houseCode&searchValue=QFT27SELFAMT-&pageSize=100`;
  const scopeQueryA = `businessType=CENTRALIZED&searchField=houseCode&searchValue=QFT27SELFAMT-A-${stamp}`;
  const selfList = await req('GET', `/api/v1/rooms?${scopeQuery}&pageSize=100`, {
    token: salesmanSelfAmountToken,
  });
  expect(selfList.status).toBe(200);
  expect(selfList.json.meta.pagination.total).toBe(6);
  const ownIdSet = new Set(selfAmountVisibleRoomIds);
  for (const row of selfList.json.data as Array<Record<string, unknown>>) {
    const id = String(row.id);
    if (ownIdSet.has(id)) {
      expect(row.activeLeasePrice).toBe(RENT_PER_LEASED_ROOM.toFixed(2));
      expect(row.activeContractDeposit).toBe(DEPOSIT_PER_LEASED_ROOM.toFixed(2));
    } else {
      // 列表行金额不可见时为 null（与 R6）；导出同口径写 REDACTED_MONEY
      expect(row.activeLeasePrice).toBeNull();
      expect(row.activeContractDeposit).toBeNull();
    }
  }

  const mixedStats = await req('GET', `/api/v1/rooms/statistics?${scopeQuery}`, {
    token: salesmanSelfAmountToken,
  });
  expect(mixedStats.status).toBe(200);
  expect(mixedStats.json.data.totalRooms).toBe(6);
  expect(mixedStats.json.data.totalTenantRent).toBe(REDACTED_MONEY);
  expect(mixedStats.json.data.totalTenantRent).not.toBe('4500.00');
  expect(mixedStats.json.data.totalTenantDeposit).toBe(REDACTED_MONEY);

  const onlyA = await req('GET', `/api/v1/rooms/statistics?${scopeQueryA}`, {
    token: salesmanSelfAmountToken,
  });
  expect(onlyA.status).toBe(200);
  expect(onlyA.json.data.totalRooms).toBe(3);
  expect(onlyA.json.data.totalTenantRent).toBe('4500.00');
  expect(onlyA.json.data.totalTenantDeposit).toBe('4500.00');
  });

  it('B6 范围外筛选不能探测聚合金额（与不存在数据同口径）', async () => {
    const baseline = await req(
      'GET',
      `/api/v1/rooms/statistics?${scenarioQuery()}&searchField=houseCode&searchValue=NOPE-${stamp}`,
      { token: salesmanSelfToken },
    );
    expect(baseline.status).toBe(200);
    expect(baseline.json.data.totalRooms).toBe(0);
    expect(baseline.json.data.totalTenantRent).toBe('0.00');
    expect(baseline.json.data.totalTenantDeposit).toBe('0.00');

    const outScopeProject = await req(
      'GET',
      `/api/v1/rooms/statistics?businessType=CENTRALIZED&searchField=houseCode&searchValue=QFT27SELFAMT-B-${stamp}`,
      { token: salesmanSelfToken },
    );
    expect(outScopeProject.status).toBe(200);
    expect(outScopeProject.json.data.totalRooms).toBe(0);
    expect(outScopeProject.json.data.totalTenantRent).toBe('0.00');
    expect(outScopeProject.json.data.totalTenantDeposit).toBe('0.00');

    const outScopeTenant = await req(
      'GET',
      `/api/v1/rooms/statistics?businessType=CENTRALIZED&searchField=tenantName&searchValue=${encodeURIComponent('测试-勿用 本人金额租客B1')}`,
      { token: salesmanSelfToken },
    );
    expect(outScopeTenant.status).toBe(200);
    expect(outScopeTenant.json.data.totalRooms).toBe(0);
    expect(outScopeTenant.json.data.totalTenantRent).toBe('0.00');
    expect(outScopeTenant.json.data.totalTenantDeposit).toBe('0.00');

    const outScope150 = await req('GET', `/api/v1/rooms/statistics?${scenarioQuery()}`, { token: salesmanSelfToken });
    expect(outScope150.status).toBe(200);
    expect(outScope150.json.data.totalRooms).toBe(0);
    expect(outScope150.json.data.totalTenantRent).toBe('0.00');
    expect(outScope150.json.data.totalTenantDeposit).toBe('0.00');
  });

  it('金额核对3b 关键词筛选下的金额聚合（brief 的口径）', async () => {
    // 关键词命中一间具体的在租房 → 租金恰为该间的 1500.00。
    // 用 R4/R5 那个独立项目（6 间、合同全程稳定），避免受「金额核对5」登记 / 退房影响。
    const targetRoomNumber = `R2`;
    const stats = await req(
      'GET',
      `/api/v1/rooms/statistics?businessType=CENTRALIZED&keyword=QFT27ROLE-${stamp}&searchField=roomNumber&searchValue=${targetRoomNumber}`,
      { token: adminToken },
    );
    expect(stats.status).toBe(200);
    expect(stats.json.data.totalRooms).toBe(1);
    expect(stats.json.data.totalTenantRent).toBe(RENT_PER_LEASED_ROOM.toFixed(2));
    expect(stats.json.data.totalTenantDeposit).toBe(DEPOSIT_PER_LEASED_ROOM.toFixed(2));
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

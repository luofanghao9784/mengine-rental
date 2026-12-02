import 'reflect-metadata';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { decryptPii, hashPassword, hmacBlindIndex } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { CrmService } from '../src/modules/crm/crm.service';
import { invalidPhoneWritebacks, unsupportedPhoneUpdates } from './phone-writeback-cases';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireSeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for reserve-housing-qft.spec.ts');
  }
  return value;
}
const SEED_PASSWORD = requireSeedPassword();

/** 核心字段全可见：公司没把字段标成受保护时人人可见，这里给测试角色一个干净起点。 */
const CORE_ALL_VISIBLE = {
  landlordFields: {
    landlordName: true,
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
  creatorSelfBypass: true,
  salesmanSelfBypass: true,
  butlerSelfBypass: true,
};

/** 报价只对自己负责 / 跟进的行可见：用于覆盖部分可见 + 空归属的筛选分支。 */
const CORE_PARTIAL_PRICE = {
  ...CORE_ALL_VISIBLE,
  landlordFields: { ...CORE_ALL_VISIBLE.landlordFields, purchasePrice: false },
};

const EMPTY_VISIBLE_RANGE = {
  viewRefineDataMode: 1,
  primaryScopeMode: 'ALL',
  canSeeCityIds: [] as string[],
  canSeeStoreIds: [] as string[],
  canSeeStoreGroupIds: [] as string[],
  canSeeOtherDepositStatus: false,
  canSeeOtherTreatCheckOut: false,
  canSeeOtherTreatBarter: false,
  canSeeOtherTreatSublease: false,
  canSeeRoomIsFreeze: false,
  otherStoreCityIds: [] as string[],
  otherStoreIds: [] as string[],
  otherStoreGroupIds: [] as string[],
  otherStoreNotRented: false,
  otherStoreOneselfDepositStatus: false,
  otherStoreOneselfAlreadyRented: false,
  otherStoreOneselfAlreadyRecv: false,
  otherStoreOtherTreatCheckOut: false,
  otherStoreOtherTreatBarter: false,
  otherStoreOtherTreatSublease: false,
  otherStoreRoomIsFreeze: false,
};

/**
 * 第 3 批 PR16 储备房源：权限清单 1–12、新列读写、底价四处一致与遮蔽、
 * 响应不含 ownerPhoneEncrypted、软删后列表 / 排行 / 导出都不出现。
 * 假数据统一带「测试-勿用」前缀，afterAll 清理。
 */
describe('储备房源对齐全房通（第3批 PR16）', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken = '';
  let betaAdminToken = '';
  let r2FinanceToken = '';
  let r3StoreMgrToken = '';
  let r4SelfToken = '';
  let r5DepositCoreDeniedToken = '';
  let r6NoAmountToken = '';
  let r7NoLeaseToken = '';
  let r8OtherStoreToken = '';
  let r9PartialPriceToken = '';
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdReserveHousingIds: string[] = [];
  const createdPropertyCommunityIds: string[] = [];
  const createdHousingIds: string[] = [];
  const createdGroupIds: string[] = [];
  const createdApprovalIds: string[] = [];
  const roleMemberIds: Record<string, string> = {};
  const tag = randomUUID().slice(0, 8);

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: { token?: string; body?: unknown; headers?: Record<string, string> },
  ) {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
        'idempotency-key': randomUUID(),
        ...(opts?.headers || {}),
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    const json = res.body && res.headers['content-type']?.toString().includes('json') ? JSON.parse(res.body) : null;
    return { status: res.statusCode, json, raw: res.rawPayload, headers: res.headers };
  }

  async function login(account: string, companyId: string): Promise<string> {
    const res = await req('POST', '/api/v1/auth/login', { body: { account, password: SEED_PASSWORD, companyId } });
    expect(res.status).toBe(200);
    return res.json.data.tokens.accessToken as string;
  }

  interface RoleSpec {
    label: string;
    account: string;
    memberId?: string;
    storeId: string;
    departmentId: string;
    dataRange: 'SELF' | 'STORE' | 'COMPANY';
    authCodes: string[];
    fieldMaskingConfig?: Record<string, boolean>;
    visibleRangePolicy?: Record<string, unknown>;
    /** 可覆盖职位核心字段权限；默认与 CORE_ALL_VISIBLE 相同。 */
    corePermissions?: Record<string, unknown>;
  }

  /** 按 PR 清单造临时职位 + 成员账号，afterAll 清理。 */
  async function createRole(spec: RoleSpec): Promise<string> {
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-RH-${tag}-${spec.label}`,
        roleName: `测试-勿用 储备房源-${spec.label}-${tag}`,
        dataRange: spec.dataRange,
        viewHousingDataMode: 1,
        authCodes: spec.authCodes,
        fieldMaskingConfig: spec.fieldMaskingConfig ?? {},
        corePermissions: spec.corePermissions ?? {
          WHOLE: CORE_ALL_VISIBLE,
          JOINT: CORE_ALL_VISIBLE,
          CENTRALIZED: CORE_ALL_VISIBLE,
        },
        visibleRangePolicy: { ...EMPTY_VISIBLE_RANGE, ...(spec.visibleRangePolicy ?? {}) },
      },
    });
    expect(posRes.status).toBe(201);
    const positionId = posRes.json.data.id as string;
    createdPositionIds.push(positionId);

    const userId = randomUUID();
    const memberId = spec.memberId ?? randomUUID();
    roleMemberIds[spec.label] = memberId;
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    await prisma.runtime.userAccount.create({
      data: {
        id: userId,
        username: spec.account,
        realName: `测试-勿用 ${spec.label}`,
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
          displayName: `测试-勿用 ${spec.label}`,
          userNumber: `QFTRH${tag}${spec.label}`.slice(0, 32),
          departmentId: spec.departmentId,
          storeId: spec.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    return login(spec.account, DEMO_IDS.companyAlpha);
  }

  /** 列表响应里本用例只用到的字段；托管金额按权限可能被遮蔽成 ***，故均为字符串。 */
  interface ReserveHousingListRow {
    id: string;
    trusteeshipInfo: {
      deposit: string;
      renovationCost: string;
      estimatedProfit: string;
      evaluationPrice: string;
    };
  }

  async function createReserveHousing(
    token: string,
    overrides: Record<string, unknown> = {},
  ): Promise<{ id: string; body: Record<string, unknown> }> {
    const res = await req('POST', '/api/v1/crm/reserve-housings', {
      token,
      body: {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `测试-勿用 小区A ${tag} ${randomUUID().slice(0, 6)}`,
        ownerSurname: '测试-勿用 张三',
        ownerPhone: '13800000000',
        sourceChannelCode: 'walk_in',
        renovationState: '精装',
        expectedPrice: '1800.00',
        ...overrides,
      },
    });
    expect(res.status).toBe(201);
    const id = res.json.data.id as string;
    createdReserveHousingIds.push(id);
    return { id, body: res.json.data as Record<string, unknown> };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false, bodyLimit: 20 * 1024 * 1024, maxParamLength: 2048 }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    adminToken = await login('admin@demo.local', DEMO_IDS.companyAlpha);
    // 造跨店夹具时管理员需要「全公司」工作范围，否则写他店会被工作上下文挡住。
    const adminCompanyScope = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect(adminCompanyScope.status).toBe(200);
    betaAdminToken = await login('admin@demo.local', DEMO_IDS.companyBeta);

    const leaseView = 'lease:housing:view';
    const leaseWrite = 'lease:housing:write';

    // R2 公司财务：COMPANY 范围，金额 view* 开，证件 / 房东收款账号类关。
    r2FinanceToken = await createRole({
      label: 'R2财务',
      account: `test.rh.r2.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      dataRange: 'COMPANY',
      authCodes: [leaseView, leaseWrite, 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: {
        viewHouseJoePrice: true,
        viewLeasePrice: true,
        viewHouseDepositMoney: true,
        viewTenantsDepositMoney: true,
        viewIdCard: false,
        viewAccountNumber: false,
        viewTransferBank: false,
        viewTransferAccounts: false,
      },
    });

    // R3 店长：STORE 范围（徐汇），本店可见，他店私盘不可见。
    r3StoreMgrToken = await createRole({
      label: 'R3店长',
      account: `test.rh.r3.${tag}@demo.local`,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      dataRange: 'STORE',
      authCodes: [leaseView, leaseWrite],
      fieldMaskingConfig: { viewHouseJoePrice: true },
      visibleRangePolicy: { canSeeCityIds: [DEMO_IDS.cityShanghai], canSeeStoreIds: [DEMO_IDS.storeXuhui] },
    });

    // R4 业务员：SELF 范围，金额 view* 全关。
    r4SelfToken = await createRole({
      label: 'R4业务员',
      account: `test.rh.r4.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'SELF',
      authCodes: [leaseView, leaseWrite],
      fieldMaskingConfig: { viewHouseJoePrice: false, viewHouseDepositMoney: false },
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });

    // R5 押金开关开但核心字段 houseDeposit 被职位禁：仍应看到背书占位、不可写。
    r5DepositCoreDeniedToken = await createRole({
      label: 'R5押金核心禁',
      account: `test.rh.r5.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: [leaseView, leaseWrite],
      fieldMaskingConfig: { viewHouseDepositMoney: true },
      corePermissions: {
        WHOLE: {
          ...CORE_ALL_VISIBLE,
          landlordFields: { ...CORE_ALL_VISIBLE.landlordFields, houseDeposit: false },
        },
        JOINT: {
          ...CORE_ALL_VISIBLE,
          landlordFields: { ...CORE_ALL_VISIBLE.landlordFields, houseDeposit: false },
        },
        CENTRALIZED: {
          ...CORE_ALL_VISIBLE,
          landlordFields: { ...CORE_ALL_VISIBLE.landlordFields, houseDeposit: false },
        },
      },
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });

    // R6 只读无金额：STORE 范围，有页面权限，金额 view* 全关。
    r6NoAmountToken = await createRole({
      label: 'R6无金额',
      account: `test.rh.r6.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: [leaseView],
      fieldMaskingConfig: { viewHouseJoePrice: false, viewHouseDepositMoney: false },
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });

    // R7 无模块权限：只有首页权限，读储备房源应 403。
    r7NoLeaseToken = await createRole({
      label: 'R7无权限',
      account: `test.rh.r7.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['home_page_manage'],
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });

    // R8 同公司他店：STORE 范围（徐汇），看不到浦东私盘。
    r8OtherStoreToken = await createRole({
      label: 'R8他店',
      account: `test.rh.r8.${tag}@demo.local`,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      dataRange: 'STORE',
      authCodes: [leaseView, leaseWrite],
      fieldMaskingConfig: { viewHouseJoePrice: true },
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storeXuhui] },
    });

    // R9 部分可看价：报价开关开，但核心字段 purchasePrice 只允许业务员本人 / 管家本人，
    // 未分配业务员的房源报价应隐藏为 *** 且仍出现在列表 / 总数 / 导出里。
    r9PartialPriceToken = await createRole({
      label: 'R9部分报价',
      account: `test.rh.r9.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: [leaseView, leaseWrite],
      fieldMaskingConfig: { viewHouseJoePrice: true },
      corePermissions: {
        WHOLE: CORE_PARTIAL_PRICE,
        JOINT: CORE_PARTIAL_PRICE,
        CENTRALIZED: CORE_PARTIAL_PRICE,
      },
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });
  });

  afterAll(async () => {
    for (const id of createdApprovalIds) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.approvalInstance.deleteMany({ where: { id } });
      });
    }
    for (const id of createdHousingIds) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.housing.updateMany({ where: { id }, data: { deletedAt: new Date() } });
      });
    }
    for (const id of createdReserveHousingIds) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.reserveHousing.deleteMany({ where: { id } });
      });
    }
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.propertyCommunity.deleteMany({ where: { id: { in: createdPropertyCommunityIds } } }),
    );
    for (const id of createdGroupIds) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.storeGroup.deleteMany({ where: { id } });
      });
    }
    for (const id of createdMemberIds) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.deleteMany({ where: { id } });
      });
    }
    for (const id of createdUserIds) {
      await prisma.runtime.userAccount.deleteMany({ where: { id } });
    }
    for (const id of createdPositionIds) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.positionRole.deleteMany({ where: { id } });
      });
    }
    await app.close();
  });

  it('清单1 R1超管可见全部列与业主底价原值', async () => {
    const created = await createReserveHousing(adminToken, {
      areaName: '测试-勿用 区域A',
      businessAreaName: '测试-勿用 商圈A',
      doorNumber: `门牌-${tag}`,
      layoutRooms: 3,
      layoutHalls: 1,
      layoutBaths: 1,
      layoutKitchens: 1,
      buildingArea: '88.5',
      innerArea: '75.00',
      buildingNo: '1幢',
      floorNo: '6层',
      unitNo: '2单元',
      suitableTypes: ['WHOLE', 'GENERAL'],
      expectedPayment: '月付',
      entrustType: 'EXCLUSIVE',
      keyNote: '测试-勿用 钥匙在门店',
      ownerSalutation: '先生【年轻男性】',
      detailInfo: {
        layoutComment: '方正',
        lighting: '通透',
        noise: '安静',
        communityFacilities: '好',
        busStation: '步行5分钟内',
        subwayStation: '步行10分钟内',
      },
      trusteeshipInfo: {
        renovationCost: '10000.00',
        furnitureCost: '5000.00',
        marketSituation: '商业核心',
        tenantGroup: '上班族',
        estimatedProfit: '30000.00',
        trusteeshipYears: '3',
        totalRentFreeDays: '15',
        deposit: '1800.00',
        evaluationPrice: '1500',
      },
      remark: '测试-勿用 备注',
      housingStatus: '未租',
    });

    const list = await req('GET', `/api/v1/crm/reserve-housings?pageSize=100`, { token: adminToken });
    expect(list.status).toBe(200);
    const row = (list.json.data as Array<Record<string, unknown>>).find((r) => r.id === created.id);
    expect(row?.id).toBe(created.id);
    expect(row?.expectedPrice).toBe('1800.00');
    expect(row!.areaName).toBe('测试-勿用 区域A');
    expect(row!.businessAreaName).toBe('测试-勿用 商圈A');
    expect(row!.doorNumber).toBe(`门牌-${tag}`);
    expect(row!.layoutRooms).toBe(3);
    expect(row!.layoutHalls).toBe(1);
    expect(row!.layoutBaths).toBe(1);
    expect(row!.layoutKitchens).toBe(1);
    expect(row!.buildingArea).toBe('88.50');
    expect(row!.innerArea).toBe('75.00');
    expect(row!.buildingNo).toBe('1幢');
    expect(row!.floorNo).toBe('6层');
    expect(row!.unitNo).toBe('2单元');
    expect(row!.suitableTypes).toEqual(['WHOLE', 'GENERAL']);
    expect(row!.expectedPayment).toBe('月付');
    expect(row!.entrustType).toBe('EXCLUSIVE');
    expect(row!.keyNote).toBe('测试-勿用 钥匙在门店');
    expect(row!.ownerSalutation).toBe('先生【年轻男性】');
    expect(row!.detailInfo).toEqual({
      layoutComment: '方正',
      lighting: '通透',
      noise: '安静',
      communityFacilities: '好',
      busStation: '步行5分钟内',
      subwayStation: '步行10分钟内',
    });
    expect(row!.trusteeshipInfo).toEqual({
      renovationCost: '10000.00',
      furnitureCost: '5000.00',
      marketSituation: '商业核心',
      tenantGroup: '上班族',
      estimatedProfit: '30000.00',
      trusteeshipYears: '3',
      totalRentFreeDays: '15',
      deposit: '1800.00',
      evaluationPrice: '1500',
    });
    expect(row!.remark).toBe('测试-勿用 备注');
    expect(row!.housingStatus).toBe('未租');
    expect(row!.creatorMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
  });

  it('清单2 R2公司财务在单店工作范围下只看到本店与公盘', async () => {
    const pudongPrivate = await createReserveHousing(adminToken, { storeId: DEMO_IDS.storePudong });
    const xuhuiPrivate = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区B 徐汇 ${tag}`,
    });
    const xuhuiPublic = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      plateType: 'PUBLIC',
      propertyAddress: `测试-勿用 小区C 徐汇公盘 ${tag}`,
    });

    // R2 有 COMPANY 数据范围，但登录后默认落在自己主店的「单店」工作范围，先切到「全公司」。
    const toCompany = await req('PUT', '/api/v1/auth/work-context', {
      token: r2FinanceToken,
      body: { mode: 'COMPANY' },
    });
    expect(toCompany.status).toBe(200);

    const companyScope = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: r2FinanceToken });
    expect(companyScope.status).toBe(200);
    const companyIds = (companyScope.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(companyIds).toContain(pudongPrivate.id);
    expect(companyIds).toContain(xuhuiPrivate.id);
    expect(companyIds).toContain(xuhuiPublic.id);

    const switchRes = await req('PUT', '/api/v1/auth/work-context', {
      token: r2FinanceToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
    });
    expect(switchRes.status).toBe(200);

    const singleStore = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: r2FinanceToken });
    expect(singleStore.status).toBe(200);
    const singleIds = (singleStore.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(singleIds).toContain(pudongPrivate.id);
    expect(singleIds).not.toContain(xuhuiPrivate.id);
    expect(singleIds).not.toContain(xuhuiPublic.id);
  });

  it('清单3 R3店长本店可见、他店私盘 404、传他店 storeId 403', async () => {
    const xuhuiPrivate = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区D 徐汇 ${tag}`,
    });
    const pudongPrivate = await createReserveHousing(adminToken, { storeId: DEMO_IDS.storePudong });

    const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: r3StoreMgrToken });
    expect(list.status).toBe(200);
    const ids = (list.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toContain(xuhuiPrivate.id);
    expect(ids).not.toContain(pudongPrivate.id);

    const foreignDetail = await req('GET', `/api/v1/crm/reserve-housings/${pudongPrivate.id}`, {
      token: r3StoreMgrToken,
    });
    expect(foreignDetail.status).toBe(404);

    const foreignStoreFilter = await req(
      'GET',
      `/api/v1/crm/reserve-housings?storeId=${DEMO_IDS.storePudong}`,
      { token: r3StoreMgrToken },
    );
    expect(foreignStoreFilter.status).toBe(403);
  });

  it('清单4 R4业务员列表、详情、导出、排行都看不到他人私盘', async () => {
    // R4 自己录入一套（私盘），管理员在浦东录入一套他人私盘，管理员再录一套公盘。
    const mine = await createReserveHousing(r4SelfToken, {
      propertyAddress: `测试-勿用 小区E 我的 ${tag}`,
    });
    const othersPrivate = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区F 他人私盘 ${tag}`,
    });
    const publicPool = await createReserveHousing(adminToken, {
      plateType: 'PUBLIC',
      propertyAddress: `测试-勿用 小区G 公盘 ${tag}`,
    });

    const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: r4SelfToken });
    expect(list.status).toBe(200);
    const ids = (list.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toContain(mine.id);
    expect(ids).toContain(publicPool.id);
    expect(ids).not.toContain(othersPrivate.id);

    const foreignDetail = await req('GET', `/api/v1/crm/reserve-housings/${othersPrivate.id}`, {
      token: r4SelfToken,
    });
    expect(foreignDetail.status).toBe(404);

    const exportRes = await req('GET', '/api/v1/crm/reserve-housings/export', { token: r4SelfToken });
    expect(exportRes.status).toBe(200);
    const wb = XLSX.read(exportRes.raw, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(sheet, { header: 1, defval: '' });
    const addresses = rows.slice(1).map((r) => String(r[2] ?? ''));
    expect(addresses).toContain(`测试-勿用 小区E 我的 ${tag}`);
    expect(addresses).toContain(`测试-勿用 小区G 公盘 ${tag}`);
    expect(addresses).not.toContain(`测试-勿用 小区F 他人私盘 ${tag}`);

    const rankings = await req('GET', '/api/v1/crm/rankings', { token: r4SelfToken });
    expect(rankings.status).toBe(200);
    const r4Member = (
      rankings.json.data.rankings as Array<{ memberId: string; reserveHousingCount: number }>
    ).find((r) => r.memberId === DEMO_IDS.memberAlphaAdmin);
    // 排行只出数量：管理员名下私盘对 R4 不可见，数量仍按工作范围统计（沿用现有行为，见验收表第 8 行）。
    expect(typeof r4Member?.reserveHousingCount === 'number').toBe(true);
    const serialized = JSON.stringify(rankings.json.data);
    expect(serialized).not.toContain('测试-勿用 小区F 他人私盘');
    expect(serialized).not.toContain('13800000000');
  });

  it('本人录入的私盘在业务员与跟进人均移交后仍在全部列表和摘要，报价继续遮蔽', async () => {
    const row = await createReserveHousing(r4SelfToken, { expectedPrice: '2345', plateType: 'PRIVATE' });
    const body = { operationId: randomUUID(), targetType: 'RESERVE_HOUSING', ids: [row.id], newSalesmanMemberId: DEMO_IDS.memberAlphaAdmin };
    const moved = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', { token: adminToken, body });
    expect(moved.json.data.updatedIds).toEqual([row.id]);
    const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: r4SelfToken });
    expect(list.json.data.find((item: { id: string }) => item.id === row.id)?.expectedPrice).toBe('***');
    const summary = await req('GET', '/api/v1/crm/reserve-housings/filter-summary', { token: r4SelfToken });
    expect(summary.json.data.items.some((item: { id: string }) => item.id === row.id)).toBe(true);
  });

  it('他店编辑在合法编辑持有行锁时仍直接返回 404', async () => {
    const row = await createReserveHousing(adminToken, {});
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.$queryRaw`SELECT id FROM reserve_housings WHERE id = ${row.id}::uuid FOR UPDATE`;
      const denied = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
        token: r8OtherStoreToken, body: { remark: '测试-勿用 他店编辑' },
      });
      expect(denied.status).toBe(404);
    });
  });

  it('清单5 R6业主底价列表与导出都是星号占位', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区H 遮蔽 ${tag}`,
    });

    const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: r6NoAmountToken });
    expect(list.status).toBe(200);
    const row = (list.json.data as Array<Record<string, unknown>>).find((r) => r.id === created.id);
    expect(row?.id).toBe(created.id);
    expect(row?.expectedPrice).toBe('***');
    expect(row!.propertyAddress).toBe(`测试-勿用 小区H 遮蔽 ${tag}`);
    expect(row!.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

    const detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: r6NoAmountToken });
    expect(detail.status).toBe(200);
    expect(detail.json.data.expectedPrice).toBe('***');

    const exportRes = await req('GET', `/api/v1/crm/reserve-housings/export?doorNumber=none-${tag}`, {
      token: r6NoAmountToken,
    });
    expect(exportRes.status).toBe(200);
    const exportAll = await req('GET', '/api/v1/crm/reserve-housings/export', { token: r6NoAmountToken });
    const wb = XLSX.read(exportAll.raw, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(sheet, { header: 1, defval: '' });
    const target = rows.slice(1).find((r) => r[2] === `测试-勿用 小区H 遮蔽 ${tag}`);
    expect(target?.[2]).toBe(`测试-勿用 小区H 遮蔽 ${tag}`);
    expect(target?.[9]).toBe('***');
  });

  it('清单6 列表、详情、导出响应序列化后没有明文电话与 ownerPhoneEncrypted', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区I 电话 ${tag}`,
      ownerPhone: '13800000001',
    });

    for (const [token, label] of [
      [adminToken, 'R1'],
      [r6NoAmountToken, 'R6'],
      [r4SelfToken, 'R4'],
    ] as const) {
      const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token });
      expect(list.status).toBe(200);
      const serialized = JSON.stringify(list.json);
      expect(serialized, `${label} 列表不得出现明文电话`).not.toContain('13800000001');
      expect(serialized, `${label} 列表不得出现 ownerPhoneEncrypted`).not.toContain('ownerPhoneEncrypted');
    }

    const detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: adminToken });
    expect(detail.status).toBe(200);
    expect(detail.json.data.ownerPhoneMasked).toBe('138****0001');
    const detailSerialized = JSON.stringify(detail.json);
    expect(detailSerialized).not.toContain('13800000001');
    expect(detailSerialized).not.toContain('ownerPhoneEncrypted');

    const exportRes = await req('GET', '/api/v1/crm/reserve-housings/export', { token: adminToken });
    expect(exportRes.status).toBe(200);
    expect(exportRes.raw.toString('utf8')).not.toContain('13800000001');
  });

  it('清单7 底价写星号与掩码电话写回都被 400 拒绝且真值不变', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区J 写回 ${tag}`,
      ownerPhone: '13800000002',
    });

    const maskedPrice = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { expectedPrice: '***' },
    });
    expect(maskedPrice.status).toBe(400);

    const maskedPhone = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { ownerPhone: '138****0002' },
    });
    expect(maskedPhone.status).toBe(400);

    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(after.expectedPrice?.toString()).toBe('1800');
    expect(after.ownerPhoneMasked).toBe('138****0002');

    // R6 没有写权限：编辑被 403 挡住，底价保持。
    const r6Edit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r6NoAmountToken,
      body: { propertyAddress: `测试-勿用 小区J R6改了地址 ${tag}` },
    });
    expect(r6Edit.status).toBe(403);

    const adminEdit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { propertyAddress: `测试-勿用 小区J 只改地址 ${tag}` },
    });
    expect(adminEdit.status).toBe(200);
    const afterEdit = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(afterEdit.expectedPrice?.toString()).toBe('1800');
    expect(afterEdit.ownerPhoneMasked).toBe('138****0002');
    expect(afterEdit.ownerPhoneEncrypted).toBe(after.ownerPhoneEncrypted);
    expect(afterEdit.doorNumber).toBeNull();
    expect(afterEdit.areaName).toBeNull();
    expect(afterEdit.keyNote).toBeNull();
    expect(afterEdit.detailInfo).toBeNull();
    expect(afterEdit.suitableTypes).toBeNull();

    const clear = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { ownerPhone: '' },
    });
    expect(clear.status).toBe(200);
    const cleared = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(cleared.ownerPhoneEncrypted).toBeNull();
    expect(cleared.ownerPhoneMasked).toBeNull();
  });

  it('无权查看时的报价 / 押金展示占位写回被 400 拒绝，真值保持', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区J1 金额占位写回 ${tag}`,
      expectedPrice: '1800.00',
      trusteeshipInfo: { deposit: '1800.00', renovationCost: '10000.00' },
    });
    const url = `/api/v1/crm/reserve-housings/${created.id}`;

    for (const expectedPrice of ['无权查看，保持原报价', ' 无权查看，保持原报价\u200b ']) {
      const res = await req('PATCH', url, { token: adminToken, body: { expectedPrice } });
      expect(res.status).toBe(400);
    }
    for (const deposit of ['无权查看，保持原押金', ' 无权查看，保持原押金\u200b ']) {
      const res = await req('PATCH', url, { token: adminToken, body: { trusteeshipInfo: { deposit } } });
      expect(res.status).toBe(400);
    }

    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.expectedPrice?.toString()).toBe('1800');
    expect(raw.trusteeshipInfo).toEqual({ deposit: '1800.00', renovationCost: '10000.00' });
  });

  it('房源电话拒绝掩码、纯空白和会留在库内的不可见字符并保留原密文', async () => {
    const ownerPhone = '13812340000';
    const created = await createReserveHousing(adminToken, { ownerPhone });
    const readPhone = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.findUniqueOrThrow({
        where: { id: created.id }, select: { ownerPhoneEncrypted: true, ownerPhoneMasked: true },
      }),
    );
    const before = await readPhone();
    expect(decryptPii(before.ownerPhoneEncrypted!)).toBe(ownerPhone);
    expect(created.body.ownerPhoneMasked).toBe('138****0000');

    const url = `/api/v1/crm/reserve-housings/${created.id}`;
    for (const phone of [
      ...invalidPhoneWritebacks(String(created.body.ownerPhoneMasked)),
      ...unsupportedPhoneUpdates(ownerPhone),
      `${ownerPhone}\u200b`,
      ` ${ownerPhone} `,
    ]) {
      const patch = await req('PATCH', url, { token: adminToken, body: { ownerPhone: phone } });
      expect(patch.status).toBe(400);
      expect(await readPhone()).toEqual(before);
    }
  });

  it('创建返回的含换行电话掩码写回时返回 400，保留原密文', async () => {
    const ownerPhone = '𝟙2\n345678901';
    const created = await createReserveHousing(adminToken, { ownerPhone });
    const before = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(created.body.ownerPhoneMasked).toBe('𝟙2\n****8901');
    expect(decryptPii(before.ownerPhoneEncrypted!)).toBe(ownerPhone);

    const patch = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { ownerPhone: created.body.ownerPhoneMasked },
    });
    expect(patch.status).toBe(400);

    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(after.ownerPhoneEncrypted).toBe(before.ownerPhoneEncrypted);
  });

  it('清单8 排行只含姓名与计数，不含业主姓名电话底价；SELF 沿用现有可见性', async () => {
    const res = await req('GET', '/api/v1/crm/rankings', { token: adminToken });
    expect(res.status).toBe(200);
    const serialized = JSON.stringify(res.json.data);
    expect(serialized).not.toContain('测试-勿用 张三');
    expect(serialized).not.toContain('13800000000');
    expect(serialized).not.toContain('expectedPrice');
    for (const row of res.json.data.rankings as Array<Record<string, unknown>>) {
      expect(Object.keys(row).sort()).toEqual(
        [
          'convertedHousingCount',
          'displayName',
          'formalHousingCount',
          'leasedRoomCount',
          'memberId',
          'privateCustomerCount',
          'reserveCustomerCount',
          'reserveHousingCount',
          'reserveHousingThisMonthCount',
          'score',
          'signedCustomerCount',
          'storeName',
        ].sort(),
      );
    }
    expect(res.json.data.reserveHousingMonthly).toHaveLength(6);
    expect(res.json.data.reserveHousingForCurrentMember.memberId).toBe(DEMO_IDS.memberAlphaAdmin);
  });

  it('清单9 无写权限提交审核 403、他店房源提交审核 404', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区K 审批 ${tag}`,
    });

    const noWrite = await req('POST', `/api/v1/crm/reserve-housings/${created.id}/submit-approval`, {
      token: r6NoAmountToken,
    });
    expect(noWrite.status).toBe(403);

    const otherStore = await req('POST', `/api/v1/crm/reserve-housings/${created.id}/submit-approval`, {
      token: r8OtherStoreToken,
    });
    expect(otherStore.status).toBe(404);
  });

  it('清单10 无 lease:housing:view 时列表、导出、操作日志 403', async () => {
    expect((await req('GET', '/api/v1/crm/reserve-housings', { token: r7NoLeaseToken })).status).toBe(403);
    expect((await req('GET', '/api/v1/crm/reserve-housings/export', { token: r7NoLeaseToken })).status).toBe(403);
    expect(
      (await req('GET', '/api/v1/crm/reserve-housings/operation-logs', { token: r7NoLeaseToken })).status,
    ).toBe(403);
  });

  it('清单11 R8 他店详情 404、R9 他公司列表为空且详情 404', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区L 跨店 ${tag}`,
    });

    const r8Detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: r8OtherStoreToken });
    expect(r8Detail.status).toBe(404);

    const r9List = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: betaAdminToken });
    expect(r9List.status).toBe(200);
    const r9Ids = (r9List.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(r9Ids).not.toContain(created.id);

    const r9Detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: betaAdminToken });
    expect(r9Detail.status).toBe(404);

    const r9Patch = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: betaAdminToken,
      body: { propertyAddress: `测试-勿用 跨公司篡改 ${tag}` },
    });
    expect(r9Patch.status).toBe(404);
  });

  it('清单12 软删后列表、排行、导出都不再出现', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区M 软删 ${tag}`,
    });

    const beforeRank = await req('GET', '/api/v1/crm/rankings', { token: adminToken });
    const beforeSummary = beforeRank.json.data.summary.totalReserveHousings as number;
    const beforeMember = (
      beforeRank.json.data.rankings as Array<{ memberId: string; reserveHousingCount: number }>
    ).find((r) => r.memberId === DEMO_IDS.memberAlphaAdmin)!.reserveHousingCount;

    const del = await req('DELETE', `/api/v1/crm/reserve-housings/${created.id}`, { token: adminToken });
    expect(del.status).toBe(204);

    const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: adminToken });
    expect((list.json.data as Array<{ id: string }>).map((r) => r.id)).not.toContain(created.id);

    const afterRank = await req('GET', '/api/v1/crm/rankings', { token: adminToken });
    expect(afterRank.json.data.summary.totalReserveHousings).toBe(beforeSummary - 1);
    expect(
      (afterRank.json.data.rankings as Array<{ memberId: string; reserveHousingCount: number }>).find(
        (r) => r.memberId === DEMO_IDS.memberAlphaAdmin,
      )!.reserveHousingCount,
    ).toBe(beforeMember - 1);

    const exportRes = await req('GET', '/api/v1/crm/reserve-housings/export', { token: adminToken });
    const wb = XLSX.read(exportRes.raw, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]], {
      header: 1,
      defval: '',
    });
    expect(rows.slice(1).map((r) => String(r[2] ?? ''))).not.toContain(`测试-勿用 小区M 软删 ${tag}`);
  });

  it('迁移后旧数据（新列为空）行为不变，只改地址不会把新列写成 null 之外的值', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区N 旧数据 ${tag}`,
    });

    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.areaName).toBeNull();
    expect(raw.businessAreaName).toBeNull();
    expect(raw.doorNumber).toBeNull();
    expect(raw.layoutRooms).toBeNull();
    expect(raw.layoutHalls).toBeNull();
    expect(raw.layoutBaths).toBeNull();
    expect(raw.layoutKitchens).toBeNull();
    expect(raw.buildingArea).toBeNull();
    expect(raw.innerArea).toBeNull();
    expect(raw.buildingNo).toBeNull();
    expect(raw.floorNo).toBeNull();
    expect(raw.unitNo).toBeNull();
    expect(raw.suitableTypes).toBeNull();
    expect(raw.expectedPayment).toBeNull();
    expect(raw.entrustType).toBeNull();
    expect(raw.keyNote).toBeNull();
    expect(raw.detailInfo).toBeNull();
    expect(raw.ownerSalutation).toBeNull();
    expect(raw.trusteeshipInfo).toBeNull();
    expect(raw.remark).toBeNull();
    expect(raw.housingStatus).toBeNull();

    const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: adminToken });
    const row = (list.json.data as Array<Record<string, unknown>>).find((r) => r.id === created.id)!;
    expect(row.areaName).toBeNull();
    expect(row.doorNumber).toBeNull();
    expect(row.layoutRooms).toBeNull();
    expect(row.buildingArea).toBeNull();
    expect(row.suitableTypes).toBeNull();
    expect(row.detailInfo).toBeNull();
    expect(row.expectedPrice).toBe('1800.00');

    // 写入一套带新列的数据，再只改地址，证明未传字段保持原值。
    const filled = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区O 保留 ${tag}`,
      doorNumber: `保留-${tag}`,
      areaName: '测试-勿用 区域B',
      layoutRooms: 2,
      keyNote: '测试-勿用 钥匙保留',
      suitableTypes: ['JOINT'],
      detailInfo: { layoutComment: '方正' },
      trusteeshipInfo: { renovationCost: '10000' },
      remark: '测试-勿用 保留备注',
    });
    const patch = await req('PATCH', `/api/v1/crm/reserve-housings/${filled.id}`, {
      token: adminToken,
      body: { propertyAddress: `测试-勿用 小区O 改地址 ${tag}` },
    });
    expect(patch.status).toBe(200);
    const kept = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: filled.id } }),
    );
    expect(kept.doorNumber).toBe(`保留-${tag}`);
    expect(kept.areaName).toBe('测试-勿用 区域B');
    expect(kept.layoutRooms).toBe(2);
    expect(kept.keyNote).toBe('测试-勿用 钥匙保留');
    expect(kept.suitableTypes).toEqual(['JOINT']);
    expect(kept.detailInfo).toEqual({ layoutComment: '方正' });
    expect(kept.trusteeshipInfo).toEqual({ renovationCost: '10000' });
    expect(kept.remark).toBe('测试-勿用 保留备注');
    expect(kept.expectedPrice?.toString()).toBe('1800');
    expect(kept.ownerPhoneMasked).toBe('138****0000');
  });

  it('新列筛选：分组与门牌号只收窄结果，不放大范围', async () => {
    const group = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.storeGroup.create({
        data: { companyId: DEMO_IDS.companyAlpha, storeId: DEMO_IDS.storePudong, groupName: `测试-勿用 分组-${tag}` },
      }),
    );
    createdGroupIds.push(group.id);

    const inGroup = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区P 分组 ${tag}`,
      groupId: group.id,
      doorNumber: `P-${tag}`,
    });
    const outGroup = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Q 无分组 ${tag}`,
      doorNumber: `Q-${tag}`,
    });

    const byGroup = await req('GET', `/api/v1/crm/reserve-housings?groupId=${group.id}&pageSize=100`, {
      token: adminToken,
    });
    expect(byGroup.status).toBe(200);
    const groupIds = (byGroup.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(groupIds).toContain(inGroup.id);
    expect(groupIds).not.toContain(outGroup.id);

    const byDoor = await req('GET', `/api/v1/crm/reserve-housings?doorNumber=${encodeURIComponent(`P-${tag}`)}`, {
      token: adminToken,
    });
    expect(byDoor.status).toBe(200);
    const doorIds = (byDoor.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(doorIds).toContain(inGroup.id);
    expect(doorIds).not.toContain(outGroup.id);

    // R3 店长（徐汇）用浦东的 groupId 过滤：只能收窄，不能看到浦东数据。
    const crossStore = await req('GET', `/api/v1/crm/reserve-housings?groupId=${group.id}&pageSize=100`, {
      token: r3StoreMgrToken,
    });
    expect(crossStore.status).toBe(200);
    expect((crossStore.json.data as Array<{ id: string }>).map((r) => r.id)).not.toContain(inGroup.id);
  });

  it('操作日志只返回本模块实体的审计流水', async () => {
    const res = await req('GET', '/api/v1/crm/reserve-housings/operation-logs?pageSize=20', { token: adminToken });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.json.data)).toBe(true);
    for (const row of res.json.data as Array<{ actionCode: string; entityType: string }>) {
      expect(row.actionCode.startsWith('CRM_RESERVE_HOUSING')).toBe(true);
      expect(['ReserveHousing', 'Housing']).toContain(row.entityType);
    }
  });

  it('金额核对：列表 / 详情 / 导出 / 转房预填四处底价一致（R1 1800.00，R6 ***）', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区R 四处一致 ${tag}`,
      expectedPrice: '1800',
    });

    const adminList = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: adminToken });
    const adminRow = (adminList.json.data as Array<{ id: string; expectedPrice: string }>).find(
      (r) => r.id === created.id,
    )!;
    expect(adminRow.expectedPrice).toBe('1800.00');

    const adminDetail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: adminToken });
    expect(adminDetail.json.data.expectedPrice).toBe('1800.00');

    const adminExport = await req('GET', '/api/v1/crm/reserve-housings/export', { token: adminToken });
    const wb = XLSX.read(adminExport.raw, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]], {
      header: 1,
      defval: '',
    });
    const exportRow = rows.slice(1).find((r) => r[2] === `测试-勿用 小区R 四处一致 ${tag}`)!;
    expect(exportRow[9]).toBe('1800.00');

    // 转房预填取自同一个 expectedPrice，前端把列表值直接塞进 convertForm。
    const convertSource = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: adminToken });
    expect(convertSource.json.data.expectedPrice).toBe(adminRow.expectedPrice);

    const r6List = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: r6NoAmountToken });
    const r6Row = (r6List.json.data as Array<{ id: string; expectedPrice: string }>).find((r) => r.id === created.id)!;
    expect(r6Row.expectedPrice).toBe('***');

    const r6Detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: r6NoAmountToken });
    expect(r6Detail.json.data.expectedPrice).toBe('***');

    const r6Export = await req('GET', '/api/v1/crm/reserve-housings/export', { token: r6NoAmountToken });
    const r6Wb = XLSX.read(r6Export.raw, { type: 'buffer' });
    const r6Rows = XLSX.utils.sheet_to_json<Array<string | number>>(r6Wb.Sheets[r6Wb.SheetNames[0]], {
      header: 1,
      defval: '',
    });
    const r6ExportRow = r6Rows.slice(1).find((r) => r[2] === `测试-勿用 小区R 四处一致 ${tag}`)!;
    expect(r6ExportRow[9]).toBe('***');
  });

  it('提交审核后审批通过、转房预填沿用同一底价', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区S 转房 ${tag}`,
      expectedPrice: '1800',
    });

    const submit = await req('POST', `/api/v1/crm/reserve-housings/${created.id}/submit-approval`, {
      token: adminToken,
    });
    expect(submit.status).toBe(200);
    const approvalId = submit.json.data.approvalId as string;
    createdApprovalIds.push(approvalId);

    const detail = await req('GET', `/api/v1/approvals/${approvalId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    const decide = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
      token: adminToken,
      body: { decision: 'APPROVE', comment: '测试-勿用 储备房源审批', version: detail.json.data.version },
    });
    expect(decide.status).toBe(200);

    const after = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: adminToken });
    expect(after.status).toBe(200);
    expect(after.json.data.auditStatus).toBe('APPROVED');
    expect(after.json.data.expectedPrice).toBe('1800.00');
  });
  /**
   * B1：无金额权限的角色用「前端同形请求体」编辑时，不得清掉业主底价，也不得清掉
   * 表单里没有输入框的区域 / 商圈。前端在占位回显时已经不传 expectedPrice，
   * 这里模拟最坏情况：请求体照旧只带改过的字段。
   */
  it('B1 R4 / R6 用前端同形请求体编辑后，底价与区域保持原值', async () => {
    // R4 是 SELF 数据范围，只能看到自己名下（业务员 / 跟进人）的私盘，所以这条由 R4 录入；
    // R6 是 STORE 范围，能看到同店的这条。两人都看不到业主底价。
    const created = await createReserveHousing(r4SelfToken, {
      propertyAddress: `测试-勿用 小区T B1 ${tag}`,
      areaName: '测试-勿用 区域A',
      businessAreaName: '测试-勿用 商圈A',
      expectedPrice: '1800',
    });

    // 前端编辑请求体：只有表单里有输入框、且用户改过的字段（不带 expectedPrice / areaName）。
    const frontendShapedBody = {
      businessType: 'WHOLE',
      plateType: 'PRIVATE',
      propertyAddress: `测试-勿用 小区T B1 改过地址 ${tag}`,
      ownerSurname: '测试-勿用 张三',
      sourceChannelCode: 'walk_in',
      renovationState: '简装',
      doorNumber: `B1-${tag}`,
      layoutRooms: 2,
      layoutHalls: 1,
      layoutBaths: 1,
      layoutKitchens: 1,
      buildingArea: null,
      innerArea: null,
      buildingNo: null,
      floorNo: null,
      unitNo: null,
      suitableTypes: null,
      expectedPayment: null,
      entrustType: null,
      keyNote: null,
      detailInfo: null,
    };

    // R4 有 lease:housing:write，能改自己名下的行；R6 只有查看权限，编辑直接 403。
    for (const [token, label, expectedStatus] of [
      [r4SelfToken, 'R4', 200],
      [r6NoAmountToken, 'R6', 403],
    ] as const) {
      const patch = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
        token,
        body: frontendShapedBody,
      });
      expect(patch.status, `${label} 编辑状态`).toBe(expectedStatus);

      const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
      );
      expect(raw.expectedPrice?.toString(), `${label} 编辑后底价不应被清空`).toBe('1800');
      expect(raw.areaName, `${label} 编辑后区域不应被清空`).toBe('测试-勿用 区域A');
      expect(raw.businessAreaName, `${label} 编辑后商圈不应被清空`).toBe('测试-勿用 商圈A');
    }
  });

  it('SELF 用户编辑中交出归属后，更新响应不得返回已不在范围内的报价', async () => {
    const selfPriceToken = await createRole({
      label: 'R12自身看价',
      account: `test.rh.r12.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'SELF',
      authCodes: ['lease:housing:view', 'lease:housing:write'],
      fieldMaskingConfig: { viewHouseJoePrice: true },
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });
    const selfPriceMemberId = roleMemberIds['R12自身看价'];
    const created = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z12 交出归属 ${tag}`,
      salesmanMemberId: selfPriceMemberId,
      expectedPrice: '1800.00',
    });

    // 打开编辑前，房源由本人负责，报价可见。
    const before = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: selfPriceToken });
    expect(before.status).toBe(200);
    expect(before.json.data.expectedPrice).toBe('1800.00');

    // 同一次编辑把业务员交给同店其他人：更新后的行已不在 SELF 范围内，
    // 不能再借更新响应返回报价（此时再读该房源也会 404）。
    const handoff = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: selfPriceToken,
      body: { salesmanMemberId: roleMemberIds['R6无金额'] },
    });
    expect(handoff.status).toBe(404);
    expect(JSON.stringify(handoff.json).includes('1800.00')).toBe(false);

    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    // 响应拒绝时整个更新回滚，不能留下“已经交出但响应没说”的半完成状态。
    expect(raw.salesmanMemberId).toBe(selfPriceMemberId);
    const after = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token: selfPriceToken });
    expect(after.status).toBe(200);
    expect(after.json.data.expectedPrice).toBe('1800.00');
  });

  it('B1 无金额权限的角色直接 PATCH 新底价 → 403，库不变', async () => {
    const created = await createReserveHousing(r4SelfToken, {
      propertyAddress: `测试-勿用 小区U 盲写 ${tag}`,
      expectedPrice: '1800',
    });

    for (const [token, label] of [
      [r4SelfToken, 'R4'],
      [r6NoAmountToken, 'R6'],
    ] as const) {
      const blindWrite = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
        token,
        body: { expectedPrice: '99999.00' },
      });
      expect(blindWrite.status, `${label} 直写底价必须 403`).toBe(403);

      // 带 null 也算改价：同样拒绝，避免把真值清空。
      const nullWrite = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
        token,
        body: { expectedPrice: null },
      });
      expect(nullWrite.status, `${label} 用 null 清空底价必须 403`).toBe(403);
    }

    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.expectedPrice?.toString()).toBe('1800');
  });

  it('B1 有权看价的 R1 / R3 可以改底价，也可以主动清空', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区V 有权改价 ${tag}`,
      expectedPrice: '1800',
    });

    const r1Change = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { expectedPrice: '1900' },
    });
    expect(r1Change.status).toBe(200);
    let raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.expectedPrice?.toString()).toBe('1900');

    const r3Change = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r3StoreMgrToken,
      body: { expectedPrice: '2000' },
    });
    // R3 是徐汇店长，浦东这行不在其范围：404 而不是 403，仍是「写不了」。
    expect(r3Change.status).toBe(404);

    const xuhuiOwn = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区W 徐汇改价 ${tag}`,
      expectedPrice: '1800',
    });
    const r3OwnChange = await req('PATCH', `/api/v1/crm/reserve-housings/${xuhuiOwn.id}`, {
      token: r3StoreMgrToken,
      body: { expectedPrice: '2100' },
    });
    expect(r3OwnChange.status).toBe(200);
    raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: xuhuiOwn.id } }),
    );
    expect(raw.expectedPrice?.toString()).toBe('2100');

    const r1Clear = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { expectedPrice: null },
    });
    expect(r1Clear.status).toBe(200);
    raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.expectedPrice).toBeNull();
  });

  it('B3 R4 转正式房源不带 ownerFloorPrice 时，正式房源房东底价沿用 1800.00', async () => {
    const created = await createReserveHousing(r4SelfToken, {
      propertyAddress: `测试-勿用 小区X 转房真值 ${tag}`,
      expectedPrice: '1800',
    });

    const submit = await req('POST', `/api/v1/crm/reserve-housings/${created.id}/submit-approval`, {
      token: adminToken,
    });
    expect(submit.status).toBe(200);
    const approvalId = submit.json.data.approvalId as string;
    createdApprovalIds.push(approvalId);
    const detail = await req('GET', `/api/v1/approvals/${approvalId}`, { token: adminToken });
    const decide = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
      token: adminToken,
      body: { decision: 'APPROVE', comment: '测试-勿用 转房真值审批', version: detail.json.data.version },
    });
    expect(decide.status).toBe(200);

    // R4 看不到底价：前端转房弹窗不预填金额，只带必填的挂牌月租。
    const convert = await req('POST', `/api/v1/crm/reserve-housings/${created.id}/convert`, {
      token: r4SelfToken,
      body: {
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: `B3-${tag}`,
        roomNumber: '整套',
        pricingAmount: '1800',
      },
    });
    expect(convert.status).toBe(200);
    const housingId = convert.json.data.housingId as string;
    createdHousingIds.push(housingId);

    const housing = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.housing.findUniqueOrThrow({ where: { id: housingId } }),
    );
    expect(housing.ownerFloorPrice?.toString()).toBe('1800');
  });

  it('B3 无金额权限的角色转房时自带 ownerFloorPrice → 403', async () => {
    const created = await createReserveHousing(r4SelfToken, {
      propertyAddress: `测试-勿用 小区Y 转房盲写 ${tag}`,
      expectedPrice: '1800',
    });

    const submit = await req('POST', `/api/v1/crm/reserve-housings/${created.id}/submit-approval`, {
      token: adminToken,
    });
    expect(submit.status).toBe(200);
    const approvalId = submit.json.data.approvalId as string;
    createdApprovalIds.push(approvalId);
    const detail = await req('GET', `/api/v1/approvals/${approvalId}`, { token: adminToken });
    const decide = await req('POST', `/api/v1/approvals/${approvalId}/decision`, {
      token: adminToken,
      body: { decision: 'APPROVE', comment: '测试-勿用 转房盲写审批', version: detail.json.data.version },
    });
    expect(decide.status).toBe(200);

    const convert = await req('POST', `/api/v1/crm/reserve-housings/${created.id}/convert`, {
      token: r4SelfToken,
      body: {
        communityId: DEMO_IDS.communityAlpha1,
        doorNumber: `B3X-${tag}`,
        roomNumber: '整套',
        pricingAmount: '1800',
        ownerFloorPrice: '4000.00',
      },
    });
    expect(convert.status).toBe(403);

    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.deletedAt).toBeNull();
    expect(raw.expectedPrice?.toString()).toBe('1800');
  });

  it('托管押金双向权限：无权列表 / 详情遮蔽，有权看真值，其余托管金额不扩大遮蔽', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z 押金权限 ${tag}`,
      trusteeshipInfo: {
        renovationCost: '10000.00',
        furnitureCost: '5000.00',
        estimatedProfit: '30000.00',
        deposit: '1800.00',
        evaluationPrice: '1500',
      },
    });

    // 无 viewHouseDepositMoney（R6）与核心字段 houseDeposit 被禁（R5）都必须看到 ***。
    for (const [token, label] of [
      [r6NoAmountToken, 'R6'],
      [r5DepositCoreDeniedToken, 'R5'],
    ] as const) {
      const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token });
      expect(list.status).toBe(200);
      const row = (list.json.data as ReserveHousingListRow[]).find((r) => r.id === created.id)!;
      expect(row.trusteeshipInfo.deposit, `${label} 列表押金必须遮蔽`).toBe('***');
      // 只保护押金：装修改造、评估价等仍按原口径返回，不在本次扩大权限范围。
      expect(row.trusteeshipInfo.renovationCost).toBe('10000.00');
      expect(row.trusteeshipInfo.estimatedProfit).toBe('30000.00');
      expect(row.trusteeshipInfo.evaluationPrice).toBe('1500');

      const detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token });
      expect(detail.status).toBe(200);
      expect(detail.json.data.trusteeshipInfo.deposit, `${label} 详情押金必须遮蔽`).toBe('***');
    }

    // 有权限的人看到真值：管理员与 viewHouseDepositMoney + 核心字段都开的 R2。
    for (const [token, label] of [
      [adminToken, 'R1'],
      [r2FinanceToken, 'R2'],
    ] as const) {
      const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token });
      expect(list.status).toBe(200);
      const row = (list.json.data as ReserveHousingListRow[]).find((r) => r.id === created.id)!;
      expect(row.trusteeshipInfo.deposit, `${label} 列表应看到押金真值`).toBe('1800.00');
      const detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token });
      expect(detail.json.data.trusteeshipInfo.deposit, `${label} 详情应看到押金真值`).toBe('1800.00');
    }
  });

  it('缺押金键的旧行：无权列表 / 详情也回显 ***，改其他托管键不往库里补押金', async () => {
    const created = await createReserveHousing(r4SelfToken, {
      propertyAddress: `测试-勿用 小区Z0 缺押金键 ${tag}`,
      trusteeshipInfo: {
        renovationCost: '10000.00',
        estimatedProfit: '30000.00',
      },
    });

    for (const [token, label] of [
      [r4SelfToken, 'R4'],
      [r5DepositCoreDeniedToken, 'R5'],
      [r6NoAmountToken, 'R6'],
    ] as const) {
      const list = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token });
      expect(list.status).toBe(200);
      const row = (list.json.data as ReserveHousingListRow[]).find((r) => r.id === created.id)!;
      expect(row.trusteeshipInfo.deposit, `${label} 缺键旧行列表也必须遮蔽`).toBe('***');
      const detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, { token });
      expect(detail.status).toBe(200);
      expect(detail.json.data.trusteeshipInfo.deposit, `${label} 缺键旧行详情也必须遮蔽`).toBe('***');
    }

    const edit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r4SelfToken,
      body: { trusteeshipInfo: { renovationCost: '12000.00' } },
    });
    expect(edit.status).toBe(200);
    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    // 库里仍是「缺键」形态，不能把展示占位 *** 当成真值写回。
    expect(raw.trusteeshipInfo).toEqual({
      renovationCost: '12000.00',
      estimatedProfit: '30000.00',
    });
    expect(Object.prototype.hasOwnProperty.call(raw.trusteeshipInfo, 'deposit')).toBe(false);
  });

  it('并发改押金与其他托管键不会用过期快照回滚新押金', async () => {
    const created = await createReserveHousing(r4SelfToken, {
      propertyAddress: `测试-勿用 小区Z1 并发押金 ${tag}`,
      trusteeshipInfo: {
        renovationCost: '10000.00',
        estimatedProfit: '30000.00',
        deposit: '1800.00',
      },
    });

    // R2（有押金权限）与 R4（无押金权限）同时提交不同键。
    const [r2Edit, r4Edit] = await Promise.all([
      req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
        token: r2FinanceToken,
        body: { trusteeshipInfo: { deposit: '2100.00' } },
      }),
      req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
        token: r4SelfToken,
        body: { trusteeshipInfo: { renovationCost: '12000.00' } },
      }),
    ]);
    expect(r2Edit.status).toBe(200);
    expect(r4Edit.status).toBe(200);

    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    // 后写的 R4 不能把 R2 刚写入的新押金写回 1800，也不能清掉其他键。
    expect(raw.trusteeshipInfo).toEqual({
      renovationCost: '12000.00',
      estimatedProfit: '30000.00',
      deposit: '2100.00',
    });
  });

  it('并发改不同 detailInfo 键时后写不会丢掉先写的另一个键', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z2 并发详情 ${tag}`,
      detailInfo: { layoutComment: '方正', ventilation: '南北通透' },
    });

    const [lightingEdit, noiseEdit] = await Promise.all([
      req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
        token: adminToken,
        body: { detailInfo: { lighting: '通透' } },
      }),
      req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
        token: adminToken,
        body: { detailInfo: { noise: '安静' } },
      }),
    ]);
    expect(lightingEdit.status).toBe(200);
    expect(noiseEdit.status).toBe(200);

    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.detailInfo).toEqual({
      layoutComment: '方正',
      lighting: '通透',
      noise: '安静',
      ventilation: '南北通透',
    });
  });

  it('无权者编辑其他字段时保留原押金，直写 / 清空押金 403；有权者可改押金', async () => {
    const created = await createReserveHousing(r4SelfToken, {
      propertyAddress: `测试-勿用 小区Z1 押金写保护 ${tag}`,
      trusteeshipInfo: {
        renovationCost: '10000.00',
        estimatedProfit: '30000.00',
        deposit: '1800.00',
      },
    });

    const readRaw = async () =>
      prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
      );

    // R4 有房源写权但没有押金字段权限：改备注 / 其他托管键都不得动到押金。
    const remarkEdit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r4SelfToken,
      body: { remark: '测试-勿用 无押金权限只改备注' },
    });
    expect(remarkEdit.status).toBe(200);
    let raw = await readRaw();
    expect(raw.trusteeshipInfo).toEqual({
      renovationCost: '10000.00',
      estimatedProfit: '30000.00',
      deposit: '1800.00',
    });

    const otherTrustEdit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r4SelfToken,
      body: { trusteeshipInfo: { renovationCost: '12000.00' } },
    });
    expect(otherTrustEdit.status).toBe(200);
    raw = await readRaw();
    expect(raw.trusteeshipInfo).toEqual({
      renovationCost: '12000.00',
      estimatedProfit: '30000.00',
      deposit: '1800.00',
    });

    const blindDeposit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r4SelfToken,
      body: { trusteeshipInfo: { deposit: '999.00' } },
    });
    expect(blindDeposit.status).toBe(403);
    const blindClear = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r4SelfToken,
      body: { trusteeshipInfo: { deposit: null } },
    });
    expect(blindClear.status).toBe(403);
    raw = await readRaw();
    expect(raw.trusteeshipInfo).toEqual({
      renovationCost: '12000.00',
      estimatedProfit: '30000.00',
      deposit: '1800.00',
    });

    // R5 押金开关开但核心字段被禁：同样不能改，改备注也不能清掉。
    const r5Remark = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r5DepositCoreDeniedToken,
      body: { remark: '测试-勿用 R5 只改备注' },
    });
    expect(r5Remark.status).toBe(200);
    const r5Deposit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r5DepositCoreDeniedToken,
      body: { trusteeshipInfo: { deposit: '777.00' } },
    });
    expect(r5Deposit.status).toBe(403);
    raw = await readRaw();
    expect((raw.trusteeshipInfo as Record<string, unknown>).deposit).toBe('1800.00');

    // R2 有权限：可以改押金，且服务端按键合并，不清掉其他托管键。
    const r2Edit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r2FinanceToken,
      body: { trusteeshipInfo: { deposit: '2000.00' } },
    });
    expect(r2Edit.status).toBe(200);
    raw = await readRaw();
    expect(raw.trusteeshipInfo).toEqual({
      renovationCost: '12000.00',
      estimatedProfit: '30000.00',
      deposit: '2000.00',
    });
    const r2Detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r2FinanceToken,
    });
    expect(r2Detail.json.data.trusteeshipInfo.deposit).toBe('2000.00');
    const r6Detail = await req('GET', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r6NoAmountToken,
    });
    expect(r6Detail.json.data.trusteeshipInfo.deposit).toBe('***');
  });

  it('改备注后旧 detailInfo 的 ventilation / squareness 等存量键仍在（精确 toEqual）', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z2 详情保留 ${tag}`,
      detailInfo: {
        layoutComment: '客厅异形',
        lighting: '通透',
        noise: '安静',
        communityFacilities: '好',
        busStation: '步行5分钟内',
        subwayStation: '步行10分钟内',
        ventilation: '南北通透',
        squareness: '旧方正',
      },
    });

    const readDetail = async () =>
      prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
      );

    const remarkEdit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { remark: '测试-勿用 只改备注保留详情' },
    });
    expect(remarkEdit.status).toBe(200);
    let raw = await readDetail();
    expect(raw.detailInfo).toEqual({
      layoutComment: '客厅异形',
      lighting: '通透',
      noise: '安静',
      communityFacilities: '好',
      busStation: '步行5分钟内',
      subwayStation: '步行10分钟内',
      ventilation: '南北通透',
      squareness: '旧方正',
    });
    // 列表 GET 响应也必须带回未展示的历史键，不能只在数据库断言里保留。
    const listAfterRemark = await req('GET', '/api/v1/crm/reserve-housings?pageSize=100', { token: adminToken });
    expect(listAfterRemark.status).toBe(200);
    const listRow = (listAfterRemark.json.data as Array<{ id: string; detailInfo: Record<string, string> }>).find(
      (r) => r.id === created.id,
    );
    expect(listRow?.detailInfo).toEqual({
      layoutComment: '客厅异形',
      lighting: '通透',
      noise: '安静',
      communityFacilities: '好',
      busStation: '步行5分钟内',
      subwayStation: '步行10分钟内',
      ventilation: '南北通透',
      squareness: '旧方正',
    });

    // 只改一个新展示键，未展示的 ventilation / squareness 不能被整包覆盖掉。
    const lightingEdit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { detailInfo: { lighting: '偏暗' } },
    });
    expect(lightingEdit.status).toBe(200);
    raw = await readDetail();
    expect(raw.detailInfo).toEqual({
      layoutComment: '客厅异形',
      lighting: '偏暗',
      noise: '安静',
      communityFacilities: '好',
      busStation: '步行5分钟内',
      subwayStation: '步行10分钟内',
      ventilation: '南北通透',
      squareness: '旧方正',
    });

    // 表单全部清空（detailInfo: null）时，清六个展示键与回显来源 squareness，其他无关历史键继续保留。
    const clearShown = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { detailInfo: null },
    });
    expect(clearShown.status).toBe(200);
    raw = await readDetail();
    expect(raw.detailInfo).toEqual({
      ventilation: '南北通透',
    });
  });

  it('明确清空回显的旧户型评价，只删除对应的 squareness', async () => {
    const row = await createReserveHousing(adminToken, { detailInfo: { squareness: '旧方正', ventilation: '通透' } });
    const update = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: adminToken, body: { detailInfo: { layoutComment: null } },
    });
    expect(update.status).toBe(200);
    const detail = await req('GET', `/api/v1/crm/reserve-housings/${row.id}`, { token: adminToken });
    expect(detail.json.data.detailInfo).toEqual({ ventilation: '通透' });
  });

  it('旧客户端提交 detailInfo 历史键不被 strict 拒绝，且按键合并保留双方键', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z3 旧客户端 ${tag}`,
      detailInfo: { layoutComment: '方正', ventilation: '南北通透', squareness: '旧方正' },
    });

    const legacyEdit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { detailInfo: { ventilation: '南北通透（旧客户端）', squareness: '旧方正（更新）' } },
    });
    expect(legacyEdit.status).toBe(200);
    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.detailInfo).toEqual({
      layoutComment: '方正',
      ventilation: '南北通透（旧客户端）',
      squareness: '旧方正（更新）',
    });
  });

  it('旧行编辑保留多值 suitableTypes：整租 + 普租', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z4 多业态 ${tag}`,
      suitableTypes: ['WHOLE', 'GENERAL'],
    });
    const edit = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { remark: '测试-勿用 多业态只改备注' },
    });
    expect(edit.status).toBe(200);
    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.suitableTypes).toEqual(['WHOLE', 'GENERAL']);
  });

  it('筛选：户型 1室0厅、旧精装按精装房、完整电话、无报价不被当成 0', async () => {
    const layoutRow = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z5 筛选A ${tag}`,
      doorNumber: `FA-${tag}`,
      layoutRooms: 1,
      layoutHalls: 0,
      layoutBaths: 0,
      layoutKitchens: 0,
      renovationState: '精装',
      sourceChannelCode: 'walk_in',
      ownerPhone: '13800000003',
      expectedPrice: '1200.00',
      housingStatus: '未租',
    });
    const otherRow = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z5 筛选B ${tag}`,
      doorNumber: `FB-${tag}`,
      layoutRooms: 2,
      layoutHalls: 1,
      layoutBaths: 1,
      layoutKitchens: 1,
      renovationState: '毛坯',
      sourceChannelCode: '58',
      ownerPhone: '13811110003',
      expectedPrice: null,
      housingStatus: '已租',
    });

    const idsOf = (json: { data: Array<{ id: string }> }) => json.data.map((r) => r.id);
    const list = (query: string) => req('GET', `/api/v1/crm/reserve-housings?${query}&pageSize=100`, { token: adminToken });

    const byLayout = await list(`layout=${encodeURIComponent('1室0厅')}`);
    expect(byLayout.status).toBe(200);
    expect(idsOf(byLayout.json)).toContain(layoutRow.id);
    expect(idsOf(byLayout.json)).not.toContain(otherRow.id);

    const byLegacyRenovation = await list(`renovationState=${encodeURIComponent('精装房')}`);
    expect(idsOf(byLegacyRenovation.json)).toContain(layoutRow.id);
    expect(idsOf(byLegacyRenovation.json)).not.toContain(otherRow.id);

    const byLegacySource = await list(`sourceChannelCode=${encodeURIComponent('自己主动上门')}`);
    expect(idsOf(byLegacySource.json)).toContain(layoutRow.id);
    expect(idsOf(byLegacySource.json)).not.toContain(otherRow.id);

    const byPhone = await list(`ownerPhone=${encodeURIComponent('13800000003')}`);
    expect(idsOf(byPhone.json)).toContain(layoutRow.id);
    expect(idsOf(byPhone.json)).not.toContain(otherRow.id);

    const restricted = await req('GET', '/api/v1/crm/reserve-housings/filter-summary?ownerPhone=13800000003', { token: r6NoAmountToken });
    expect(restricted.status).toBe(200);
    expect(restricted.json.data.items).toEqual([]);

    const byPrice = await list('priceMin=100');
    expect(idsOf(byPrice.json)).toContain(layoutRow.id);
    // 无报价不能被 Number(null) 当成 0 元，从而被 priceMin 筛进来。
    expect(idsOf(byPrice.json)).not.toContain(otherRow.id);
  });

  it('无报价权限者用区间筛选不能探测隐藏底价：列表、总数、导出同一口径', async () => {
    const low = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z5 报价泄露 ${tag}`,
      expectedPrice: '1000.00',
    });
    const high = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z5 报价泄露 ${tag}`,
      expectedPrice: '9000.00',
    });
    const address = encodeURIComponent(`测试-勿用 小区Z5 报价泄露 ${tag}`);
    const query = `propertyAddress=${address}&priceMin=5000&pageSize=100`;

    // R6 没有报价权限：两条隐藏报价都不能因区间「命中 / 不命中」而暴露。
    const r6Filtered = await req('GET', `/api/v1/crm/reserve-housings?${query}`, { token: r6NoAmountToken });
    expect(r6Filtered.status).toBe(200);
    const r6Ids = (r6Filtered.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(r6Ids).toContain(low.id);
    expect(r6Ids).toContain(high.id);
    expect(r6Filtered.json.meta.pagination.total).toBe(2);
    expect((r6Filtered.json.data as Array<{ expectedPrice: string }>).every((r) => r.expectedPrice === '***')).toBe(true);

    // 管理员有权看价：同一个区间只命中高报价那条。
    const adminFiltered = await req('GET', `/api/v1/crm/reserve-housings?${query}`, { token: adminToken });
    expect(adminFiltered.status).toBe(200);
    const adminIds = (adminFiltered.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(adminIds).toContain(high.id);
    expect(adminIds).not.toContain(low.id);
    expect(adminFiltered.json.meta.pagination.total).toBe(1);

    // 导出与列表 / 总数同口径：无价权限的导出仍包含两条，只遮蔽金额列。
    const exportRes = await req(
      'GET',
      `/api/v1/crm/reserve-housings/export?propertyAddress=${address}&priceMin=5000`,
      { token: r6NoAmountToken },
    );
    expect(exportRes.status).toBe(200);
    const wb = XLSX.read(exportRes.raw, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(sheet, { header: 1, defval: '' });
    const exported = rows.slice(1).filter((r) => r[2] === `测试-勿用 小区Z5 报价泄露 ${tag}`);
    expect(exported).toHaveLength(2);
    expect(exported.every((r) => r[9] === '***')).toBe(true);
  });

  it('部分可看价时未分配业务员的房源仍保留：列表、总数、导出都显示 *** ', async () => {
    const address = `测试-勿用 小区Z5 部分报价 ${tag}`;
    const assigned = await createReserveHousing(adminToken, {
      propertyAddress: address,
      doorNumber: `PA-${tag}`,
      expectedPrice: '1800.00',
      salesmanMemberId: roleMemberIds['R9部分报价'],
    });
    const unassigned = await createReserveHousing(adminToken, {
      propertyAddress: address,
      doorNumber: `PB-${tag}`,
      // 隐藏行的真实报价故意落在区间外：仍应保留，证明区间没有先筛隐藏底价。
      expectedPrice: '9000.00',
    });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveHousing.update({ where: { id: unassigned.id }, data: { salesmanMemberId: null } });
    });
    const encoded = encodeURIComponent(address);
    const query = `propertyAddress=${encoded}&priceMin=1000&priceMax=5000&pageSize=100`;

    const list = await req('GET', `/api/v1/crm/reserve-housings?${query}`, { token: r9PartialPriceToken });
    expect(list.status).toBe(200);
    const rows = list.json.data as Array<{ id: string; expectedPrice: string }>;
    expect(rows.map((row) => row.id)).toContain(assigned.id);
    expect(rows.map((row) => row.id)).toContain(unassigned.id);
    expect(list.json.meta.pagination.total).toBe(2);
    expect(rows.find((row) => row.id === assigned.id)?.expectedPrice).toBe('1800.00');
    expect(rows.find((row) => row.id === unassigned.id)?.expectedPrice).toBe('***');

    const exportRes = await req(
      'GET',
      `/api/v1/crm/reserve-housings/export?propertyAddress=${encoded}&priceMin=1000&priceMax=5000`,
      { token: r9PartialPriceToken },
    );
    expect(exportRes.status).toBe(200);
    const wb = XLSX.read(exportRes.raw, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const exportedRows = XLSX.utils.sheet_to_json<Array<string | number>>(sheet, { header: 1, defval: '' });
    const exported = exportedRows.slice(1).filter((row) => row[2] === address);
    expect(exported).toHaveLength(2);
    expect(exported.find((row) => row[4] === `PA-${tag}`)?.[9]).toBe('1800.00');
    expect(exported.find((row) => row[4] === `PB-${tag}`)?.[9]).toBe('***');
  });

  it('报价筛选非法输入在列表与导出都返回 400，不落到 500', async () => {
    for (const bad of ['.', 'abc', '1..2', '12.']) {
      const encoded = encodeURIComponent(bad);
      const list = await req('GET', `/api/v1/crm/reserve-housings?priceMin=${encoded}`, { token: adminToken });
      expect(list.status, `列表 priceMin=${bad}`).toBe(400);
      const exportRes = await req(
        'GET',
        `/api/v1/crm/reserve-housings/export?priceMin=${encoded}`,
        { token: adminToken },
      );
      expect(exportRes.status, `导出 priceMin=${bad}`).toBe(400);
    }
    const badMax = await req('GET', '/api/v1/crm/reserve-housings?priceMax=1%2C000', { token: adminToken });
    expect(badMax.status).toBe(400);
  });

  it('日期筛选非法输入在列表 / 摘要 / 导出 / 操作日志都返回 400，不构造成 Invalid Date', async () => {
    const badDates = ['not-a-date', '2026-02-30', '2026-13-01'];
    for (const bad of badDates) {
      const encoded = encodeURIComponent(bad);
      const list = await req('GET', `/api/v1/crm/reserve-housings?createdFrom=${encoded}`, { token: adminToken });
      expect(list.status, `列表 createdFrom=${bad}`).toBe(400);
      const summary = await req('GET', `/api/v1/crm/reserve-housings/filter-summary?createdTo=${encoded}`, {
        token: adminToken,
      });
      expect(summary.status, `摘要 createdTo=${bad}`).toBe(400);
      const exportRes = await req('GET', `/api/v1/crm/reserve-housings/export?createdFrom=${encoded}`, {
        token: adminToken,
      });
      expect(exportRes.status, `导出 createdFrom=${bad}`).toBe(400);
      const logsFrom = await req(
        'GET',
        `/api/v1/crm/reserve-housings/operation-logs?operatedFrom=${encoded}&pageSize=20`,
        { token: adminToken },
      );
      expect(logsFrom.status, `操作日志 operatedFrom=${bad}`).toBe(400);
      const logsTo = await req(
        'GET',
        `/api/v1/crm/reserve-housings/operation-logs?operatedTo=${encoded}&pageSize=20`,
        { token: adminToken },
      );
      expect(logsTo.status, `操作日志 operatedTo=${bad}`).toBe(400);
    }
    // 合法日期仍按原口径返回 200。
    const valid = await req('GET', '/api/v1/crm/reserve-housings?createdFrom=2026-11-01&createdTo=2026-11-30', {
      token: adminToken,
    });
    expect(valid.status).toBe(200);
  });

  it('批量改派候选 / 页脚分项使用全量筛选结果，不受当前页限制', async () => {
    const address = `测试-勿用 小区Z5 跨页候选 ${tag}`;
    for (let i = 0; i < 3; i += 1) {
      await createReserveHousing(adminToken, {
        propertyAddress: address,
        plateType: i === 2 ? 'PUBLIC' : 'PRIVATE',
      });
    }
    const encoded = encodeURIComponent(address);
    const list = await req('GET', `/api/v1/crm/reserve-housings?propertyAddress=${encoded}&pageSize=2`, {
      token: adminToken,
    });
    expect(list.status).toBe(200);
    expect((list.json.data as Array<{ id: string }>)).toHaveLength(2);
    expect(list.json.meta.pagination.total).toBe(3);

    const summary = await req(
      'GET',
      `/api/v1/crm/reserve-housings/filter-summary?propertyAddress=${encoded}&pageSize=2`,
      { token: adminToken },
    );
    expect(summary.status).toBe(200);
    expect((summary.json.data.items as Array<{ id: string }>)).toHaveLength(3);
    expect(summary.json.data.total).toBe(3);
    expect(summary.json.data.plateTypeCounts).toEqual({ PRIVATE: 2, PUBLIC: 1 });
    // 页脚「待审批 / 已过审」也取全量摘要，不能随当前页缩水。
    expect(summary.json.data.auditStatusCounts).toEqual({ PENDING: 3, APPROVED: 0 });
  });

  it('区域筛选候选来自权限范围内全量房源，独立于列表分页', async () => {
    const areaA = `测试-勿用 区域候选A ${tag}`;
    const areaB = `测试-勿用 区域候选B ${tag}`;
    const areaC = `测试-勿用 区域候选徐汇 ${tag}`;
    await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      areaName: areaA,
      propertyAddress: `测试-勿用 小区Z6 区域A ${tag}`,
    });
    await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      areaName: areaB,
      propertyAddress: `测试-勿用 小区Z6 区域B ${tag}`,
    });
    await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      areaName: areaC,
      propertyAddress: `测试-勿用 小区Z6 区域C ${tag}`,
    });

    // 分页只取 1 条时，候选仍要包含本店全部区域，而不是只从当前页 items 提取。
    const firstPage = await req('GET', '/api/v1/crm/reserve-housings?pageSize=1', { token: adminToken });
    expect(firstPage.json.data).toHaveLength(1);
    const adminOptions = await req('GET', '/api/v1/crm/reserve-housings/area-options', { token: adminToken });
    expect(adminOptions.status).toBe(200);
    expect(adminOptions.json.data).toContain(areaA);
    expect(adminOptions.json.data).toContain(areaB);
    expect(adminOptions.json.data).toContain(areaC);

    // R3 是徐汇单店：候选里不能出现浦东区域，权限范围仍然生效。
    const r3Options = await req('GET', '/api/v1/crm/reserve-housings/area-options', { token: r3StoreMgrToken });
    expect(r3Options.status).toBe(200);
    expect(r3Options.json.data).toContain(areaC);
    expect(r3Options.json.data).not.toContain(areaA);
    expect(r3Options.json.data).not.toContain(areaB);
  });

  it('来源渠道筛选双向兼容：展示值「小程序」与旧码 miniapp / mini_program 都命中', async () => {
    const miniappRow = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z5 miniapp ${tag}`,
      sourceChannelCode: 'miniapp',
    });
    const miniProgramRow = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z5 mini_program ${tag}`,
      sourceChannelCode: 'mini_program',
    });
    const list = async (value: string) =>
      req('GET', `/api/v1/crm/reserve-housings?sourceChannelCode=${encodeURIComponent(value)}&pageSize=100`, {
        token: adminToken,
      });
    const idsOf = (json: { data: Array<{ id: string }> }) => json.data.map((r) => r.id);

    for (const value of ['小程序', 'miniapp', 'mini_program']) {
      const res = await list(value);
      expect(res.status).toBe(200);
      expect(idsOf(res.json), `筛选值 ${value} 应命中 miniapp 行`).toContain(miniappRow.id);
      expect(idsOf(res.json), `筛选值 ${value} 应命中 mini_program 行`).toContain(miniProgramRow.id);
    }
  });

  it('来源渠道筛选双向兼容：展示值「其他渠道」与旧码 other 都命中旧行', async () => {
    const otherRow = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z5 other ${tag}`,
      sourceChannelCode: 'other',
    });
    const walkInRow = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z5 walk_in ${tag}`,
      sourceChannelCode: 'walk_in',
    });
    const list = async (value: string) =>
      req('GET', `/api/v1/crm/reserve-housings?sourceChannelCode=${encodeURIComponent(value)}&pageSize=100`, {
        token: adminToken,
      });
    const idsOf = (json: { data: Array<{ id: string }> }) => json.data.map((r) => r.id);

    for (const value of ['其他渠道', 'other']) {
      const res = await list(value);
      expect(res.status).toBe(200);
      expect(idsOf(res.json), `筛选值 ${value} 应命中旧码 other 行`).toContain(otherRow.id);
      expect(idsOf(res.json), `筛选值 ${value} 不应命中 walk_in 行`).not.toContain(walkInRow.id);
    }
  });

  it('导出与列表共用筛选条件，房源状态列输出 housingStatus', async () => {
    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z6 导出筛选 ${tag}`,
      doorNumber: `FE-${tag}`,
      layoutRooms: 1,
      layoutHalls: 0,
      layoutBaths: 0,
      layoutKitchens: 0,
      renovationState: '精装',
      expectedPrice: '1200.00',
      housingStatus: '未租',
    });
    const excluded = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z6 导出排除 ${tag}`,
      doorNumber: `FX-${tag}`,
      layoutRooms: 2,
      layoutHalls: 1,
      layoutBaths: 1,
      layoutKitchens: 1,
      expectedPrice: '1300.00',
      housingStatus: '已租',
    });

    const exportRes = await req(
      'GET',
      `/api/v1/crm/reserve-housings/export?layout=${encodeURIComponent('1室0厅')}`,
      { token: adminToken },
    );
    expect(exportRes.status).toBe(200);
    const wb = XLSX.read(exportRes.raw, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]], {
      header: 1,
      defval: '',
    });
    const addresses = rows.slice(1).map((r) => String(r[2] ?? ''));
    const createdAddress = String(created.body.propertyAddress ?? '');
    const excludedAddress = String(excluded.body.propertyAddress ?? '');
    expect(createdAddress).not.toBe('');
    expect(excludedAddress).not.toBe('');
    expect(addresses).toContain(createdAddress);
    expect(addresses).not.toContain(excludedAddress);
    const exported = rows.slice(1).find((r) => r[2] === createdAddress)!;
    expect(exported[16]).toBe('未租');
    expect(exported[16]).not.toBe('PENDING');
  });

  it('操作日志搜索条件生效：日期 / 动作 / 地址过滤，不再忽略后重取前 50 条', async () => {
    const pudong = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z7 日志浦东 ${tag}`,
      doorNumber: `LP-${tag}`,
    });
    const xuhui = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区Z7 日志徐汇 ${tag}`,
      doorNumber: `LX-${tag}`,
    });
    const base = {
      companyId: DEMO_IDS.companyAlpha,
      entityType: 'ReserveHousing',
      actionCode: 'CRM_RESERVE_HOUSING_TEST_SCOPE',
      actorMemberId: DEMO_IDS.memberAlphaAdmin,
      afterState: { test: tag },
    };
    const pudongLog = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financialAuditLog.create({
        data: { ...base, entityId: pudong.id, createdAt: new Date('2026-11-15T10:00:00.000Z') },
      }),
    );
    const xuhuiLog = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financialAuditLog.create({
        data: { ...base, entityId: xuhui.id, createdAt: new Date('2026-11-20T10:00:00.000Z') },
      }),
    );
    // 审计表仅追加、无删除权限，测试库由 globalSetup 重灌；这里只插入固定日志做筛选断言。
    const logs = async (query: string, token = adminToken) =>
      req('GET', `/api/v1/crm/reserve-housings/operation-logs?${query}&pageSize=100`, { token });
    const logIds = (json: { data: Array<{ id: string }> }) => json.data.map((r) => r.id);

    const byAddress = await logs(`propertyAddress=${encodeURIComponent(`测试-勿用 小区Z7 日志浦东 ${tag}`)}`);
    expect(byAddress.status).toBe(200);
    expect(logIds(byAddress.json)).toContain(pudongLog.id);
    expect(logIds(byAddress.json)).not.toContain(xuhuiLog.id);

    const byAction = await logs('action=CRM_RESERVE_HOUSING_TEST_SCOPE');
    expect(logIds(byAction.json)).toContain(pudongLog.id);
    expect(logIds(byAction.json)).toContain(xuhuiLog.id);

    const byDate = await logs('operatedFrom=2026-11-01&operatedTo=2026-11-30');
    expect(logIds(byDate.json)).toContain(pudongLog.id);
    expect(logIds(byDate.json)).toContain(xuhuiLog.id);

    const future = await logs('operatedFrom=2099-01-01');
    expect(logIds(future.json)).not.toContain(pudongLog.id);
    expect(logIds(future.json)).not.toContain(xuhuiLog.id);

    // 单店用户 R3（徐汇）只能看到本店房源的日志，浦东日志及其动作 / 时间不能出现。
    const r3Xuhui = await logs(
      `propertyAddress=${encodeURIComponent(`测试-勿用 小区Z7 日志徐汇 ${tag}`)}`,
      r3StoreMgrToken,
    );
    expect(logIds(r3Xuhui.json)).toContain(xuhuiLog.id);
    expect(logIds(r3Xuhui.json)).not.toContain(pudongLog.id);
    const r3Pudong = await logs(
      `propertyAddress=${encodeURIComponent(`测试-勿用 小区Z7 日志浦东 ${tag}`)}`,
      r3StoreMgrToken,
    );
    expect(logIds(r3Pudong.json)).not.toContain(pudongLog.id);
    expect(JSON.stringify(r3Pudong.json)).not.toContain('CRM_RESERVE_HOUSING_TEST_SCOPE');
  });

  it('批量改派日志按生产形态收口：entityId 是员工，房源在 afterState.ids', async () => {
    const pudong = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z9 批量他店 ${tag}`,
      doorNumber: `BP-${tag}`,
    });
    const xuhui = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区Z9 批量本店 ${tag}`,
      doorNumber: `BX-${tag}`,
    });

    const target = roleMemberIds['R3店长'];
    const transfer = async (ids: string[]) => {
      const res = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: { operationId: randomUUID(), targetType: 'RESERVE_HOUSING', ids, newSalesmanMemberId: target },
      });
      expect(res.status).toBe(200);
      return res;
    };

    // 批次一：只有他店（浦东）房源，目标员工在徐汇。
    await transfer([pudong.id]);
    // 批次二：本店（徐汇）房源，本店店长按地址筛选时不能漏掉。
    await transfer([xuhui.id]);

    const readBatchLog = async (housingId: string) =>
      prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.financialAuditLog.findFirstOrThrow({
          where: {
            entityType: 'ReserveHousing',
            entityId: target,
            actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN',
            afterState: { path: ['ids'], array_contains: [housingId] },
          },
          orderBy: { createdAt: 'desc' },
        }),
      );
    const pudongLog = await readBatchLog(pudong.id);
    const xuhuiLog = await readBatchLog(xuhui.id);
    // 生产形态：entityId 是目标员工，房源 ID 在 afterState.ids。
    expect(pudongLog.entityId).toBe(target);
    expect((pudongLog.afterState as { ids: string[] }).ids).toContain(pudong.id);

    const logs = async (query: string) =>
      req('GET', `/api/v1/crm/reserve-housings/operation-logs?${query}&pageSize=100`, {
        token: r3StoreMgrToken,
      });
    const logIds = (json: { data: Array<{ id: string }> }) => json.data.map((r) => r.id);
    const actionQuery = 'action=CRM_RESERVE_HOUSING_BATCH_SALESMAN';

    // 目标员工在 R3 本店，但该批次只改了他店房源：单店用户不能因此看到。
    const r3All = await logs(actionQuery);
    expect(r3All.status).toBe(200);
    expect(logIds(r3All.json)).not.toContain(pudongLog.id);
    expect(logIds(r3All.json)).toContain(xuhuiLog.id);

    const otherStoreByAddress = await logs(
      `${actionQuery}&propertyAddress=${encodeURIComponent(`测试-勿用 小区Z9 批量他店 ${tag}`)}`,
    );
    expect(otherStoreByAddress.status).toBe(200);
    expect(logIds(otherStoreByAddress.json)).not.toContain(pudongLog.id);

    // 本店房源的批量改派：按店面 / 地址 / 门牌筛选都必须命中，而不是只认 entityId = 房源 ID。
    const ownStoreByStore = await logs(`${actionQuery}&storeId=${DEMO_IDS.storeXuhui}`);
    expect(ownStoreByStore.status).toBe(200);
    expect(logIds(ownStoreByStore.json)).toContain(xuhuiLog.id);

    const ownStoreByAddress = await logs(
      `${actionQuery}&propertyAddress=${encodeURIComponent(`测试-勿用 小区Z9 批量本店 ${tag}`)}`,
    );
    expect(ownStoreByAddress.status).toBe(200);
    expect(logIds(ownStoreByAddress.json)).toContain(xuhuiLog.id);

    const ownStoreByDoor = await logs(`${actionQuery}&doorNumber=${encodeURIComponent(`BX-${tag}`)}`);
    expect(ownStoreByDoor.status).toBe(200);
    expect(logIds(ownStoreByDoor.json)).toContain(xuhuiLog.id);
  });

  it('批量改派日志 afterState.ids 只记录实际更新成功的房源，未命中原业务员的行不扩大日志范围', async () => {
    const matched = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区Z9 日志实际命中 ${tag}`,
      salesmanMemberId: roleMemberIds['R3店长'],
    });
    const unmatched = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z9 日志未命中 ${tag}`,
      salesmanMemberId: roleMemberIds['R4业务员'],
    });

    const target = roleMemberIds['R8他店'];
    const transfer = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: adminToken,
      body: {
        operationId: randomUUID(),
        targetType: 'RESERVE_HOUSING',
        ids: [matched.id, unmatched.id],
        oldSalesmanMemberId: roleMemberIds['R3店长'],
        newSalesmanMemberId: target,
      },
    });
    expect(transfer.status, JSON.stringify(transfer.json)).toBe(200);
    expect(transfer.json.data.updatedCount).toBe(1);

    const batchLog = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financialAuditLog.findFirstOrThrow({
        where: {
          entityType: 'ReserveHousing',
          entityId: target,
          actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN',
        },
        orderBy: { createdAt: 'desc' },
      }),
    );
    const loggedIds = (batchLog.afterState as { ids: string[] }).ids;
    expect(loggedIds).toEqual([matched.id]);
    expect(loggedIds).not.toContain(unmatched.id);

    const logsForStore = async (query: string, token: string) =>
      req('GET', `/api/v1/crm/reserve-housings/operation-logs?${query}&pageSize=100`, { token });
    const logIds = (json: { data: Array<{ id: string }> }) => json.data.map((row) => row.id);
    const actionQuery = 'action=CRM_RESERVE_HOUSING_BATCH_SALESMAN';

    // 徐汇店能看到本店实际被改派的记录；浦东店不能因为提交过该店 ID 就看到操作人 / 动作 / 时间。
    const xuhuiLogs = await logsForStore(actionQuery, r3StoreMgrToken);
    expect(logIds(xuhuiLogs.json)).toContain(batchLog.id);
    const pudongLogs = await logsForStore(actionQuery, r4SelfToken);
    expect(logIds(pudongLogs.json)).not.toContain(batchLog.id);
    expect(JSON.stringify(pudongLogs.json)).not.toContain(batchLog.id);
  });

  it('旧批量日志 ids 含未命中的他店 ID 时，受限查询不得按交集放行', async () => {
    const xuhui = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区Z9 旧日志证明徐汇 ${tag}`,
    });
    const xuhuiProvable = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区Z9 旧日志可证明徐汇 ${tag}`,
    });
    const pudong = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z9 旧日志未命中浦东 ${tag}`,
    });

    const base = {
      companyId: DEMO_IDS.companyAlpha,
      entityType: 'ReserveHousing',
      actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN',
      actorMemberId: DEMO_IDS.memberAlphaAdmin,
    };
    // 旧日志形态：ids 是提交的全部 ID，updatedCount 才是实际命中数。
    // updatedCount 与 ids 长度不一致时无法证明“实际命中范围”，无论 entityId 是员工还是房源都不得作为交集放行。
    const unprovenByMember = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financialAuditLog.create({
        data: {
          ...base,
          entityId: roleMemberIds['R3店长'],
          afterState: { ids: [xuhui.id, pudong.id], updatedCount: 1 },
          createdAt: new Date('2026-11-25T10:00:00.000Z'),
        },
      }),
    );
    const unprovenByHousing = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financialAuditLog.create({
        data: {
          ...base,
          entityId: pudong.id,
          afterState: { ids: [xuhui.id, pudong.id], updatedCount: 1 },
          createdAt: new Date('2026-11-25T10:00:00.500Z'),
        },
      }),
    );
    // 可证明批次：所有 ids 都是实际更新成功的行，仍应按本店可见房源放行。
    const provable = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financialAuditLog.create({
        data: {
          ...base,
          entityId: roleMemberIds['R3店长'],
          afterState: { ids: [xuhuiProvable.id], updatedCount: 1 },
          createdAt: new Date('2026-11-25T10:00:01.000Z'),
        },
      }),
    );

    const logs = async (token: string) =>
      req('GET', '/api/v1/crm/reserve-housings/operation-logs?action=CRM_RESERVE_HOUSING_BATCH_SALESMAN&pageSize=100', {
        token,
      });
    const idsOf = (json: { data: Array<{ id: string }> }) => json.data.map((row) => row.id);

    const xuhuiLogs = await logs(r3StoreMgrToken);
    expect(xuhuiLogs.status).toBe(200);
    expect(idsOf(xuhuiLogs.json).filter((id) => id === provable.id)).toEqual([provable.id]);
    expect(idsOf(xuhuiLogs.json).includes(unprovenByMember.id)).toBe(false);
    expect(idsOf(xuhuiLogs.json).includes(unprovenByHousing.id)).toBe(false);
    expect(JSON.stringify(xuhuiLogs.json).includes(unprovenByMember.id)).toBe(false);
    expect(JSON.stringify(xuhuiLogs.json).includes(unprovenByHousing.id)).toBe(false);

    // 浦东店即使旧日志 ids 里出现本店 ID，也不能证明该行实际被改，同样不得放行。
    const pudongLogs = await logs(r6NoAmountToken);
    expect(pudongLogs.status).toBe(200);
    expect(idsOf(pudongLogs.json).includes(unprovenByMember.id)).toBe(false);
    expect(idsOf(pudongLogs.json).includes(unprovenByHousing.id)).toBe(false);
  });

  it('R2 公司角色切到单店后，不带筛选打开操作日志也看不到他店记录', async () => {
    const pudong = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z9 日志工作范围浦东 ${tag}`,
    });
    const xuhui = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区Z9 日志工作范围徐汇 ${tag}`,
    });
    const base = {
      companyId: DEMO_IDS.companyAlpha,
      entityType: 'ReserveHousing',
      actionCode: `CRM_RESERVE_HOUSING_TEST_WORK_SCOPE_${tag}`,
      actorMemberId: DEMO_IDS.memberAlphaAdmin,
      afterState: { test: tag },
    };
    const [pudongLog, xuhuiLog] = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const p = await tx.financialAuditLog.create({
        data: { ...base, entityId: pudong.id, createdAt: new Date('2026-11-26T10:00:00.000Z') },
      });
      const x = await tx.financialAuditLog.create({
        data: { ...base, entityId: xuhui.id, createdAt: new Date('2026-11-26T10:00:01.000Z') },
      });
      return [p, x] as const;
    });

    // 全公司范围能看到两条；切到单店后即使不带任何筛选，也只能看到本店房源日志。
    expect(
      (
        await req('PUT', '/api/v1/auth/work-context', {
          token: r2FinanceToken,
          body: { mode: 'COMPANY' },
        })
      ).status,
    ).toBe(200);
    const companyLogs = await req('GET', '/api/v1/crm/reserve-housings/operation-logs?pageSize=100', {
      token: r2FinanceToken,
    });
    const companyIds = (companyLogs.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(companyIds).toContain(pudongLog.id);
    expect(companyIds).toContain(xuhuiLog.id);

    expect(
      (
        await req('PUT', '/api/v1/auth/work-context', {
          token: r2FinanceToken,
          body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
        })
      ).status,
    ).toBe(200);
    const storeLogs = await req('GET', '/api/v1/crm/reserve-housings/operation-logs?pageSize=100', {
      token: r2FinanceToken,
    });
    expect(storeLogs.status).toBe(200);
    const storeIds = (storeLogs.json.data as Array<{ id: string }>).map((r) => r.id);
    expect(storeIds).toContain(pudongLog.id);
    expect(storeIds).not.toContain(xuhuiLog.id);
  });

  it('业务员请求体真正落库，且无 system:org:manage 也能拉到范围内人员', async () => {
    // R4 只有房源查看 / 写入权限，没有组织管理权限。
    const orgMembers = await req('GET', '/api/v1/org/members?pageSize=100', { token: r4SelfToken });
    expect(orgMembers.status).toBe(403);

    const salesmen = await req('GET', '/api/v1/crm/reserve-housings/salesmen', { token: r4SelfToken });
    expect(salesmen.status).toBe(200);
    const salesmanIds = (salesmen.json.data as Array<{ id: string }>).map((m) => m.id);
    expect(salesmanIds).toContain(roleMemberIds['R4业务员']);
    // 徐汇店长不在 R4 的浦东数据范围内。
    expect(salesmanIds).not.toContain(roleMemberIds['R3店长']);

    const created = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z8 指派 ${tag}`,
      salesmanMemberId: roleMemberIds['R4业务员'],
    });
    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    // 不再固定写当前登录人（管理员），而是真正落所选业务员。
    expect(raw.salesmanMemberId).toBe(roleMemberIds['R4业务员']);
    expect(raw.salesmanMemberId).not.toBe(DEMO_IDS.memberAlphaAdmin);

    const r4Mine = await req('GET', '/api/v1/crm/reserve-housings?onlyMine=true&pageSize=100', {
      token: r4SelfToken,
    });
    expect((r4Mine.json.data as Array<{ id: string }>).map((r) => r.id)).toContain(created.id);
    const r2Mine = await req('GET', '/api/v1/crm/reserve-housings?onlyMine=true&pageSize=100', {
      token: r2FinanceToken,
    });
    expect((r2Mine.json.data as Array<{ id: string }>).map((r) => r.id)).not.toContain(created.id);

    // 排名也随业务员归属统计到 R4 名下。
    const rankings = await req('GET', '/api/v1/crm/rankings', { token: r4SelfToken });
    expect(rankings.status).toBe(200);
    const r4Rank = (
      rankings.json.data.rankings as Array<{ memberId: string; reserveHousingThisMonthCount: number }>
    ).find((r) => r.memberId === roleMemberIds['R4业务员']);
    expect(r4Rank?.reserveHousingThisMonthCount).toBeGreaterThanOrEqual(1);

    // 超出数据范围指派必须 403，不能把房源写到范围外员工。
    const outOfScope = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r4SelfToken,
      body: { salesmanMemberId: roleMemberIds['R3店长'] },
    });
    expect(outOfScope.status).toBe(403);

    // 管理员同公司范围内改派给 R2，编辑也真正落库。
    const reassign = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: adminToken,
      body: { salesmanMemberId: roleMemberIds['R2财务'] },
    });
    expect(reassign.status).toBe(200);
    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(after.salesmanMemberId).toBe(roleMemberIds['R2财务']);
  });

  it('业务员候选分开返回成员 id、员工显示名和归属门店显示名', async () => {
    const salesmen = await req('GET', '/api/v1/crm/reserve-housings/salesmen', { token: r4SelfToken });
    expect(salesmen.status).toBe(200);
    const memberId = roleMemberIds['R4业务员'];
    const member = (salesmen.json.data as Array<{ id: string }>).find((item) => item.id === memberId);
    expect(member).toMatchObject({
      id: memberId,
      displayName: '测试-勿用 R4业务员',
      storeName: '浦东张江示范店', // seed-demo 的虚构门店显示名。
    });
  });

  it('公司角色切到单店后，业务员候选与写入校验都只认当前工作门店', async () => {
    const switchRes = await req('PUT', '/api/v1/auth/work-context', {
      token: r2FinanceToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
    });
    expect(switchRes.status).toBe(200);

    const salesmen = await req('GET', '/api/v1/crm/reserve-housings/salesmen', { token: r2FinanceToken });
    expect(salesmen.status).toBe(200);
    const salesmanIds = (salesmen.json.data as Array<{ id: string }>).map((m) => m.id);
    expect(salesmanIds).toContain(roleMemberIds['R2财务']);
    // R3 在徐汇，R2 已切到浦东单店，候选不得再列出他店员工。
    expect(salesmanIds).not.toContain(roleMemberIds['R3店长']);

    const created = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z8 工作范围改派 ${tag}`,
    });
    const patchOutOfScope = await req('PATCH', `/api/v1/crm/reserve-housings/${created.id}`, {
      token: r2FinanceToken,
      body: { salesmanMemberId: roleMemberIds['R3店长'] },
    });
    expect(patchOutOfScope.status).toBe(403);

    const batchOutOfScope = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: r2FinanceToken,
      body: {
        operationId: randomUUID(),
        targetType: 'RESERVE_HOUSING',
        ids: [created.id],
        newSalesmanMemberId: roleMemberIds['R3店长'],
      },
    });
    expect(batchOutOfScope.status).toBe(403);

    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: created.id } }),
    );
    expect(raw.salesmanMemberId).not.toBe(roleMemberIds['R3店长']);
  });

  it('他店目标人员统一按范围返回 403，不因停用 / 离职差异暴露资格', async () => {
    await createRole({
      label: 'R13他店停用',
      account: `test.rh.r13.${tag}@demo.local`,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storeXuhui] },
    });
    const disabledOtherStoreId = roleMemberIds['R13他店停用'];
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.update({ where: { id: disabledOtherStoreId }, data: { isDisabled: true } });
    });

    const switched = await req('PUT', '/api/v1/auth/work-context', {
      token: r2FinanceToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
    });
    expect(switched.status).toBe(200);

    const visible = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z8 范围外资格 ${tag}`,
    });

    // 本店可见房源指定徐汇目标：在职的 R3 与已停用的 R13 都必须是 403，
    // 不能先按全公司判断在职 / 停用再返回 400，从而暴露候选名单外的他店人员状态。
    for (const targetId of [roleMemberIds['R3店长'], disabledOtherStoreId]) {
      const patch = await req('PATCH', `/api/v1/crm/reserve-housings/${visible.id}`, {
        token: r2FinanceToken,
        body: { salesmanMemberId: targetId },
      });
      expect(patch.status).toBe(403);
      const batch = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: r2FinanceToken,
        body: {
          operationId: randomUUID(),
          targetType: 'RESERVE_HOUSING',
          ids: [visible.id],
          newSalesmanMemberId: targetId,
        },
      });
      expect(batch.status).toBe(403);
    }

    const missingId = randomUUID();
    const missingPatch = await req('PATCH', `/api/v1/crm/reserve-housings/${visible.id}`, {
      token: r2FinanceToken,
      body: { salesmanMemberId: missingId },
    });
    expect(missingPatch.status).toBe(404);
    const missingBatch = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: r2FinanceToken,
      body: { operationId: randomUUID(), targetType: 'RESERVE_HOUSING', ids: [visible.id], newSalesmanMemberId: missingId },
    });
    expect(missingBatch.status).toBe(404);

    for (const oldSalesmanMemberId of [disabledOtherStoreId, randomUUID()]) {
      const result = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: r2FinanceToken,
        body: { operationId: randomUUID(), targetType: 'RESERVE_HOUSING', ids: [visible.id], oldSalesmanMemberId, newSalesmanMemberId: roleMemberIds['R2财务'] },
      });
      expect(result.status).toBe(404);
      expect(result.json.error.message).toBe('可见线索中没有该原业务员');
    }

    const untouched = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: visible.id } }),
    );
    expect(untouched.salesmanMemberId).not.toBe(roleMemberIds['R3店长']);
    expect(untouched.salesmanMemberId).not.toBe(disabledOtherStoreId);
  });

  it('同批并发提交与丢响应后重放均返回首次结果，保留后续归属且仅写一次日志和事件', async () => {
    const row = await createReserveHousing(adminToken, {});
    const newSalesmanMemberId = roleMemberIds['R2财务'];
    const operationId = randomUUID();
    const body = { targetType: 'RESERVE_HOUSING', ids: [row.id], newSalesmanMemberId, operationId };
    const submit = () => req('POST', '/api/v1/crm/reserve-housings/batch-salesman', { token: adminToken, body });
    const countEvents = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.domainOutboxEvent.count({ where: { aggregateId: newSalesmanMemberId, eventType: 'crm.batch_salesman_transferred' } }));
    const before = await countEvents();
    const [first, concurrent] = await Promise.all([submit(), submit()]);
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);
    expect(concurrent.json.data).toEqual(first.json.data);
    const nextOwner = roleMemberIds['R6无金额'];
    const edit = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: adminToken, body: { salesmanMemberId: nextOwner },
    });
    expect(edit.status).toBe(200);
    const replay = await submit();
    expect(replay.json.data).toEqual(first.json.data);
    const conflict = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: adminToken, body: { ...body, newSalesmanMemberId: nextOwner },
    });
    expect(conflict.status).toBe(409);
    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.findUniqueOrThrow({ where: { id: row.id } }));
    expect(after.salesmanMemberId).toBe(nextOwner);
    const auditCount = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.count({ where: { afterState: { path: ['operationId'], equals: operationId } } }));
    expect(auditCount).toBe(1);
    expect(await countEvents()).toBe(before + 1);
  });

  it('批量改派在同批另一笔改派移出行级范围后不得覆盖新归属', async () => {
    const selfBatchToken = await createRole({
      label: 'R14自身批改',
      account: `test.rh.r14.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'SELF',
      authCodes: ['lease:housing:view', 'lease:housing:write', 'reserve_housing_batch_saleman'],
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });
    const selfMemberId = roleMemberIds['R14自身批改'];
    const first = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z17 并发第一套 ${tag}`,
      salesmanMemberId: selfMemberId,
    });
    const second = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z17 并发第二套 ${tag}`,
      salesmanMemberId: selfMemberId,
    });
    const concurrentOwnerId = roleMemberIds['R6无金额'];
    const targetId = roleMemberIds['R2财务'];

    let releaseLock!: () => void;
    const lockReleased = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    let lockUpdated!: () => void;
    const lockUpdatedSignal = new Promise<void>((resolve) => {
      lockUpdated = resolve;
    });
    const lockTx = prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "reserve_housings" WHERE "id" = ${second.id}::uuid FOR UPDATE`;
      await tx.reserveHousing.update({
        where: { id: second.id },
        data: { salesmanMemberId: concurrentOwnerId },
      });
      lockUpdated();
      await lockReleased;
    });
    await lockUpdatedSignal;

    // 计数发生在锁事务提交前，仍能看到第二条属于当前 SELF 用户；随后实际更新会被行锁挡住。
    const operationId = randomUUID();
    const request = req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: selfBatchToken,
      body: {
        operationId,
        targetType: 'RESERVE_HOUSING',
        ids: [first.id, second.id],
        newSalesmanMemberId: targetId,
      },
    });

    // 确认批量请求已经进入 UPDATE 并等待行锁，再提交另一笔改派，稳定复现两段语句之间的窗口。
    const startedAt = Date.now();
    let blocked = false;
    while (Date.now() - startedAt < 3000) {
      const waiting = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        tx.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*)::bigint AS "count"
          FROM pg_stat_activity
          WHERE wait_event_type = 'Lock'
            AND query ILIKE '%UPDATE%reserve_housings%'
        `,
      );
      if ((waiting[0]?.count ?? 0n) > 0n) {
        blocked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(blocked).toBe(true);

    // 房源 UPDATE 等待期间，目标员工行也必须阻挡人事修改。NOWAIT 明确区分行锁与普通读取。
    const employeeLock = prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.$queryRaw`SELECT id FROM company_members WHERE id = ${targetId}::uuid FOR UPDATE NOWAIT`);
    try {
      await expect(employeeLock).rejects.toMatchObject({ meta: { code: '55P03' } });
    } finally {
      releaseLock();
    }
    await lockTx;
    const res = await request;
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json.data.updatedCount).toBe(1);

    const [afterFirst, afterSecond] = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const a = await tx.reserveHousing.findUniqueOrThrow({ where: { id: first.id } });
      const b = await tx.reserveHousing.findUniqueOrThrow({ where: { id: second.id } });
      return [a, b] as const;
    });
    // 第一条仍在范围内，正常更新；第二条已被并发改派移出范围，不能被本次批量覆盖。
    expect(afterFirst.salesmanMemberId).toBe(targetId);
    expect(afterSecond.salesmanMemberId).toBe(concurrentOwnerId);
    const receipt = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.findFirstOrThrow({ where: { afterState: { path: ['operationId'], equals: operationId } } }),
    );
    expect(receipt.afterState).toMatchObject({
      ids: [first.id],
      scopeRecords: [{ salesmanMemberId: selfMemberId }],
    });
    expect(JSON.stringify(receipt.afterState)).not.toContain(concurrentOwnerId);
  });

  it('仅获某店分组权限时，业务员候选仍保留当前登录人本人', async () => {
    const group = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.storeGroup.create({
        data: { companyId: DEMO_IDS.companyAlpha, storeId: DEMO_IDS.storePudong, groupName: `测试-勿用 分组权限-${tag}` },
      }),
    );
    createdGroupIds.push(group.id);
    const groupOnlyToken = await createRole({
      label: 'R9分组权限',
      account: `test.rh.r9g.${tag}@demo.local`,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      // 没有任何主可见门店，只能通过徐汇主店 + 浦东分组切入工作范围。
      visibleRangePolicy: { canSeeStoreIds: [], canSeeStoreGroupIds: [group.id] },
    });
    const switched = await req('PUT', '/api/v1/auth/work-context', {
      token: groupOnlyToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
    });
    expect(switched.status).toBe(200);

    const salesmen = await req('GET', '/api/v1/crm/reserve-housings/salesmen', { token: groupOnlyToken });
    expect(salesmen.status).toBe(200);
    const ids = (salesmen.json.data as Array<{ id: string }>).map((member) => member.id);
    // resolveAllowedStoreIds 此时为空，本人仍必须可选；他店 / 本店其他员工不能混进来。
    expect(ids).toContain(roleMemberIds['R9分组权限']);
    expect(ids).not.toContain(roleMemberIds['R6无金额']);
    expect(ids).not.toContain(roleMemberIds['R3店长']);
  });

  it('批量改派对新业务员 / 新跟进人校验在职未停用，历史原业务员仍可按离职人移交', async () => {
    await createRole({
      label: 'R10离职',
      account: `test.rh.r10.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });
    await createRole({
      label: 'R11停用',
      account: `test.rh.r11.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view'],
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });
    const leftId = roleMemberIds['R10离职'];
    const disabledId = roleMemberIds['R11停用'];
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.update({ where: { id: leftId }, data: { employmentStatus: 'RESIGNED' } });
      await tx.companyMember.update({ where: { id: disabledId }, data: { isDisabled: true } });
    });

    const target = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z10 批量资格 ${tag}`,
    });
    const batch = (body: Record<string, unknown>) =>
      req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: { operationId: randomUUID(), targetType: 'RESERVE_HOUSING', ...body },
      });

    const byLeft = await batch({ ids: [target.id], newSalesmanMemberId: leftId });
    expect(byLeft.status).toBe(400);
    const byDisabled = await batch({ ids: [target.id], newSalesmanMemberId: disabledId });
    expect(byDisabled.status).toBe(400);
    const followerLeft = await batch({
      ids: [target.id],
      newSalesmanMemberId: roleMemberIds['R2财务'],
      newFollowerMemberId: leftId,
    });
    expect(followerLeft.status).toBe(400);
    const untouched = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: target.id } }),
    );
    expect(untouched.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

    // 历史原业务员已离职：允许作为「按原业务员移交」的筛选条件，但目标不能是他本人。
    const historical = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区Z10 历史离职移交 ${tag}`,
    });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveHousing.update({ where: { id: historical.id }, data: { salesmanMemberId: leftId } });
    });
    const historicalSummary = await req(
      'GET',
      `/api/v1/crm/reserve-housings/filter-summary?propertyAddress=${encodeURIComponent(`测试-勿用 小区Z10 历史离职移交 ${tag}`)}`,
      { token: adminToken },
    );
    expect(historicalSummary.status).toBe(200);
    expect(historicalSummary.json.data.items[0]).toMatchObject({
      id: historical.id,
      salesmanMemberId: leftId,
      salesmanName: '测试-勿用 R10离职',
    });
    const transfer = await batch({
      ids: [historical.id],
      oldSalesmanMemberId: leftId,
      newSalesmanMemberId: roleMemberIds['R2财务'],
    });
    expect(transfer.status, JSON.stringify(transfer.json)).toBe(200);
    expect(transfer.json.data.updatedCount).toBe(1);
    const afterTransfer = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: historical.id } }),
    );
    expect(afterTransfer.salesmanMemberId).toBe(roleMemberIds['R2财务']);
  });

  it('编辑显式提交 salesmanMemberId:null 真正清空，不再提示成功却保留原人', async () => {
    const row = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z10 显式清空业务员 ${tag}`,
      salesmanMemberId: roleMemberIds['R2财务'],
    });
    const cleared = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: adminToken,
      body: { salesmanMemberId: null },
    });
    expect(cleared.status).toBe(200);
    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: row.id } }),
    );
    expect(after.salesmanMemberId).toBeNull();
  });

  it('空业务员的旧行改备注后库里业务员仍为空，不补当前登录人', async () => {
    const row = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storePudong,
          businessType: 'WHOLE',
          plateType: 'PRIVATE',
          propertyAddress: `测试-勿用 小区Z10 空业务员 ${tag}`,
          salesmanMemberId: null,
          followerMemberId: null,
          creatorMemberId: DEMO_IDS.memberAlphaAdmin,
        },
      }),
    );
    createdReserveHousingIds.push(row.id);

    // 前端同形请求体：编辑空业务员的旧行只改备注，不再发送未改动的业务员键。
    const edit = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: adminToken,
      body: { remark: '测试-勿用 空业务员只改备注' },
    });
    expect(edit.status).toBe(200);
    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: row.id } }),
    );
    expect(after.salesmanMemberId).toBeNull();
  });

  it('别人改派后保存旧备注草稿：不带 salesmanMemberId 的 PATCH 不会把新业务员写回旧值', async () => {
    const row = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区Z10 改派后旧草稿 ${tag}`,
    });
    const reassign = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: adminToken,
      body: { salesmanMemberId: roleMemberIds['R2财务'] },
    });
    expect(reassign.status).toBe(200);

    // 旧草稿只改了备注，业务员键完全省略；服务端必须保留刚改派的新业务员。
    const staleDraftSave = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: adminToken,
      body: { remark: '测试-勿用 旧草稿只改备注' },
    });
    expect(staleDraftSave.status).toBe(200);
    const after = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: row.id } }),
    );
    expect(after.salesmanMemberId).toBe(roleMemberIds['R2财务']);
    expect(after.salesmanMemberId).not.toBe(DEMO_IDS.memberAlphaAdmin);
  });

  it('偏好设置只按键更新 reserveHousingRequireAudit，其他防撞单 / 保护天数键仍在', async () => {
    const original = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
    expect(original.status).toBe(200);
    const baseline = {
      privateProtectDays: 21,
      autoReleasePublicDays: 45,
      maxPrivateCustomersPerStaff: 33,
      reserveHousingRequireAudit: false,
      preventDuplicatePhone: false,
    };

    // 非系统规则管理员不得调用新接口。
    const forbidden = await req('PUT', '/api/v1/crm/protect-rules/reserve-housing-audit', {
      token: r3StoreMgrToken,
      body: { reserveHousingRequireAudit: true },
    });
    expect(forbidden.status).toBe(403);

    try {
      const seed = await req('PUT', '/api/v1/crm/protect-rules', { token: adminToken, body: baseline });
      expect(seed.status).toBe(200);

      // 客源入口保存其余四项时省略拿房审核：服务端必须保留原值，而不是回落到默认 true。
      const customerEntry = await req('PUT', '/api/v1/crm/protect-rules', {
        token: adminToken,
        body: {
          privateProtectDays: 23,
          autoReleasePublicDays: baseline.autoReleasePublicDays,
          maxPrivateCustomersPerStaff: baseline.maxPrivateCustomersPerStaff,
          preventDuplicatePhone: baseline.preventDuplicatePhone,
        },
      });
      expect(customerEntry.status).toBe(200);
      const expectedAfterCustomerEntry = { ...baseline, privateProtectDays: 23, reserveHousingRequireAudit: false };
      const afterCustomerEntry = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
      expect(afterCustomerEntry.json.data).toEqual(expectedAfterCustomerEntry);

      const edited = await req('PATCH', '/api/v1/crm/protect-rules', {
        token: adminToken, body: { privateProtectDays: 23, reserveHousingRequireAudit: false },
      });
      expect(edited.status).toBe(200);
      const afterPatch = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
      expect(afterPatch.json.data).toEqual({ ...afterCustomerEntry.json.data, privateProtectDays: 23, reserveHousingRequireAudit: false });
      const restoreDays = await req('PATCH', '/api/v1/crm/protect-rules', {
        token: adminToken, body: { privateProtectDays: afterCustomerEntry.json.data.privateProtectDays },
      });
      expect(restoreDays.status).toBe(200);

      const enable = await req('PUT', '/api/v1/crm/protect-rules/reserve-housing-audit', {
        token: adminToken,
        body: { reserveHousingRequireAudit: true },
      });
      expect(enable.status).toBe(200);

      const afterEnable = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
      expect(afterEnable.json.data).toEqual({ ...expectedAfterCustomerEntry, reserveHousingRequireAudit: true });

      const disable = await req('PUT', '/api/v1/crm/protect-rules/reserve-housing-audit', {
        token: adminToken,
        body: { reserveHousingRequireAudit: false },
      });
      expect(disable.status).toBe(200);
      const afterDisable = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
      // 不是 toMatchObject：其它四个键必须逐键仍是原值，不能被整包回写。
      expect(afterDisable.json.data).toEqual(expectedAfterCustomerEntry);
    } finally {
      const restore = await req('PUT', '/api/v1/crm/protect-rules', {
        token: adminToken,
        body: {
          privateProtectDays: original.json.data.privateProtectDays,
          autoReleasePublicDays: original.json.data.autoReleasePublicDays,
          maxPrivateCustomersPerStaff: original.json.data.maxPrivateCustomersPerStaff,
          reserveHousingRequireAudit: original.json.data.reserveHousingRequireAudit,
          preventDuplicatePhone: original.json.data.preventDuplicatePhone,
        },
      });
      expect(restore.status).toBe(200);
    }
  });

  it('交错保存私客规则与拿房审核：数据库按键合并后两个键都在', async () => {
    const original = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
    expect(original.status).toBe(200);

    try {
      const seed = await req('PUT', '/api/v1/crm/protect-rules', {
        token: adminToken,
        body: {
          privateProtectDays: 26,
          autoReleasePublicDays: 44,
          maxPrivateCustomersPerStaff: 36,
          reserveHousingRequireAudit: false,
          preventDuplicatePhone: true,
        },
      });
      expect(seed.status).toBe(200);

      // 两位管理员几乎同时保存不同键：一个改私客保护天数，一个打开拿房审核。
      const [customerRules, auditRule] = await Promise.all([
        req('PUT', '/api/v1/crm/protect-rules', {
          token: adminToken,
          body: {
            privateProtectDays: 41,
            autoReleasePublicDays: 44,
            maxPrivateCustomersPerStaff: 36,
            preventDuplicatePhone: true,
          },
        }),
        req('PUT', '/api/v1/crm/protect-rules/reserve-housing-audit', {
          token: adminToken,
          body: { reserveHousingRequireAudit: true },
        }),
      ]);
      expect(customerRules.status).toBe(200);
      expect(auditRule.status).toBe(200);

      const after = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
      // 私客入口省略审核键，不得覆盖或默认成 true / false；两个键必须同时保留。
      expect(after.json.data).toEqual({
        privateProtectDays: 41,
        autoReleasePublicDays: 44,
        maxPrivateCustomersPerStaff: 36,
        reserveHousingRequireAudit: true,
        preventDuplicatePhone: true,
      });
    } finally {
      const restore = await req('PUT', '/api/v1/crm/protect-rules', {
        token: adminToken,
        body: {
          privateProtectDays: original.json.data.privateProtectDays,
          autoReleasePublicDays: original.json.data.autoReleasePublicDays,
          maxPrivateCustomersPerStaff: original.json.data.maxPrivateCustomersPerStaff,
          reserveHousingRequireAudit: original.json.data.reserveHousingRequireAudit,
          preventDuplicatePhone: original.json.data.preventDuplicatePhone,
        },
      });
      expect(restore.status).toBe(200);
    }
  });

  it('切换到单店后不得重放读取公司范围下提交的跨店改派回执', async () => {
    const pudong = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区R1 浦东 ${tag}`,
    });
    const xuhui = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 小区R1 徐汇 ${tag}`,
    });
    const targetMemberId = roleMemberIds['R2财务'];
    const operationId = randomUUID();

    try {
      const toCompany = await req('PUT', '/api/v1/auth/work-context', {
        token: r2FinanceToken,
        body: { mode: 'COMPANY' },
      });
      expect(toCompany.status).toBe(200);

      const body = {
        operationId,
        targetType: 'RESERVE_HOUSING',
        ids: [pudong.id, xuhui.id],
        newSalesmanMemberId: targetMemberId,
      };
      const first = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: r2FinanceToken,
        body,
      });
      expect(first.status).toBe(200);
      expect(first.json.data.updatedIds).toEqual(expect.arrayContaining([pudong.id, xuhui.id]));

      const countEvents = () =>
        prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.domainOutboxEvent.count({
            where: { aggregateId: targetMemberId, eventType: 'crm.batch_salesman_transferred' },
          }),
        );
      const eventCountBefore = await countEvents();
      const auditCountBefore = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financialAuditLog.count({ where: { afterState: { path: ['operationId'], equals: operationId } } }),
      );

      const toSingleStore = await req('PUT', '/api/v1/auth/work-context', {
        token: r2FinanceToken,
        body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
      });
      expect(toSingleStore.status).toBe(200);

      const replayInSingleStore = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: r2FinanceToken,
        body,
      });
      expect(replayInSingleStore.status).toBe(403);
      expect(JSON.stringify(replayInSingleStore.json)).not.toContain(xuhui.id);
      expect(JSON.stringify(replayInSingleStore.json)).not.toContain('updatedIds');
      expect(await countEvents()).toBe(eventCountBefore);
      const auditCountAfter = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.financialAuditLog.count({ where: { afterState: { path: ['operationId'], equals: operationId } } }),
      );
      expect(auditCountAfter).toBe(auditCountBefore);

      const backToCompany = await req('PUT', '/api/v1/auth/work-context', {
        token: r2FinanceToken,
        body: { mode: 'COMPANY' },
      });
      expect(backToCompany.status).toBe(200);
      const replayInCompany = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: r2FinanceToken,
        body,
      });
      expect(replayInCompany.status).toBe(200);
      expect(replayInCompany.json.data).toEqual(first.json.data);
      expect(await countEvents()).toBe(eventCountBefore);
    } finally {
      await req('PUT', '/api/v1/auth/work-context', {
        token: r2FinanceToken,
        body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
      });
    }
  });

  it('房源批量改派缺少或空白 operationId 返回 400，且不写库或日志', async () => {
    const row = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区R2 缺标识 ${tag}`,
    });
    const beforeLogCount = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.count({ where: { actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN' } }),
    );
    const missingRes = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: adminToken,
      body: {
        targetType: 'RESERVE_HOUSING',
        ids: [row.id],
        newSalesmanMemberId: roleMemberIds['R2财务'],
      },
    });
    expect(missingRes.status).toBe(400);

    const blankRes = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: adminToken,
      body: {
        operationId: '                ',
        targetType: 'RESERVE_HOUSING',
        ids: [row.id],
        newSalesmanMemberId: roleMemberIds['R2财务'],
      },
    });
    expect(blankRes.status).toBe(400);

    const afterLogCount = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.count({ where: { actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN' } }),
    );
    expect(afterLogCount).toBe(beforeLogCount);
    const raw = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: row.id } }),
    );
    expect(raw.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
  });

  it('物业筛选精确匹配选项且批量移交原子复核最新报价与筛选条件', async () => {
    const exactAddr = `金阳安置房-${tag}`;
    const buildingA = `${exactAddr}-A栋`;
    const buildingB = `${exactAddr}-B栋`;
    const community = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.propertyCommunity.create({
      data: {
        companyId: DEMO_IDS.companyAlpha, cityId: DEMO_IDS.cityShanghai,
        communityName: exactAddr, address: exactAddr,
      },
    }));
    createdPropertyCommunityIds.push(community.id);

    const exactRow1 = await createReserveHousing(adminToken, {
      propertyAddress: exactAddr,
      propertyCommunityId: community.id,
      expectedPrice: '3000.00',
    });
    const exactRow2 = await createReserveHousing(adminToken, {
      propertyAddress: exactAddr,
      propertyCommunityId: community.id,
      expectedPrice: '3200.00',
    });
    const buildingARow = await createReserveHousing(adminToken, {
      propertyAddress: buildingA,
      expectedPrice: '3000.00',
    });
    const buildingBRow = await createReserveHousing(adminToken, {
      propertyAddress: buildingB,
      expectedPrice: '3000.00',
    });

    const encodedExact = encodeURIComponent(exactAddr);
    const listRes = await req('GET', `/api/v1/crm/reserve-housings?propertyAddress=${encodedExact}&pageSize=100`, {
      token: adminToken,
    });
    expect(listRes.status).toBe(200);
    const listedIds = (listRes.json.data as Array<{ id: string }>).map((item) => item.id);
    expect(listedIds).toContain(exactRow1.id);
    expect(listedIds).toContain(exactRow2.id);
    expect(listedIds).not.toContain(buildingARow.id);
    expect(listedIds).not.toContain(buildingBRow.id);

    const summaryRes = await req(
      'GET',
      `/api/v1/crm/reserve-housings/filter-summary?propertyAddress=${encodedExact}`,
      { token: adminToken },
    );
    expect(summaryRes.status).toBe(200);
    const summaryIds = (summaryRes.json.data.items as Array<{ id: string }>).map((item) => item.id);
    expect(summaryIds).toEqual(expect.arrayContaining([exactRow1.id, exactRow2.id]));
    expect(summaryIds).not.toContain(buildingARow.id);
    expect(summaryIds).not.toContain(buildingBRow.id);

    // 摘要之后、批量提交之前，exactRow2 报价被改为超出筛选上限 5000。
    const priceChanged = await req('PATCH', `/api/v1/crm/reserve-housings/${exactRow2.id}`, {
      token: adminToken,
      body: { expectedPrice: '8000.00' },
    });
    expect(priceChanged.status).toBe(200);

    const targetId = roleMemberIds['R2财务'];
    const batch = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: adminToken,
      body: {
        operationId: randomUUID(),
        targetType: 'RESERVE_HOUSING',
        ids: [exactRow1.id, exactRow2.id],
        newSalesmanMemberId: targetId,
        filters: {
          propertyAddress: exactAddr,
          priceMin: '1000',
          priceMax: '5000',
        },
      },
    });
    expect(batch.status).toBe(200);
    expect(batch.json.data.updatedIds).toEqual([exactRow1.id]);
    expect(batch.json.data.updatedCount).toBe(1);

    const after2 = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: exactRow2.id } }),
    );
    expect(after2.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

    // 无看价权限者带价格筛选条件提交批量移交：不得命中不可核实报价的房源。
    const r6BatchPermToken = await createRole({
      label: 'R6批改无价',
      account: `test.rh.r6b.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: false },
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });
    const hiddenPriceRow = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: exactAddr,
      propertyCommunityId: community.id,
      expectedPrice: '3100.00',
    });
    const noPricePermBatch = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: r6BatchPermToken,
      body: {
        operationId: randomUUID(),
        targetType: 'RESERVE_HOUSING',
        ids: [hiddenPriceRow.id],
        newSalesmanMemberId: targetId,
        filters: {
          propertyAddress: exactAddr,
          priceMin: '1000',
          priceMax: '5000',
        },
      },
    });
    expect(noPricePermBatch.status).toBe(200);
    expect(noPricePermBatch.json.data.updatedIds).toEqual([]);
    expect(noPricePermBatch.json.data.updatedCount).toBe(0);
  });

  it('SELF 原录入人移交私盘后保留读权限但不得编辑、改派、删除或取消待审实例', async () => {
    const selfTokenWithAllPerms = await createRole({
      label: 'R4全权录入',
      account: `test.rh.r4w.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'SELF',
      authCodes: ['lease:housing:view', 'lease:housing:write', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: false, viewHouseDepositMoney: false },
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });

    const row = await createReserveHousing(selfTokenWithAllPerms, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 小区R5 录入后移交 ${tag}`,
      expectedPrice: '2800.00',
      plateType: 'PRIVATE',
    });

    const submit = await req('POST', `/api/v1/crm/reserve-housings/${row.id}/submit-approval`, {
      token: selfTokenWithAllPerms,
    });
    expect(submit.status).toBe(200);
    const approvalId = submit.json.data.approvalId as string;
    createdApprovalIds.push(approvalId);

    const handoff = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: adminToken,
      body: {
        operationId: randomUUID(),
        targetType: 'RESERVE_HOUSING',
        ids: [row.id],
        newSalesmanMemberId: roleMemberIds['R2财务'],
        newFollowerMemberId: roleMemberIds['R2财务'],
      },
    });
    expect(handoff.status).toBe(200);

    // 读接口（列表、摘要、详情）仍允许原录入人查看且报价脱敏。
    const detail = await req('GET', `/api/v1/crm/reserve-housings/${row.id}`, { token: selfTokenWithAllPerms });
    expect(detail.status).toBe(200);
    expect(detail.json.data.expectedPrice).toBe('***');

    // 写接口（编辑、批量改派、删除、发起审批）全部返回 403 且数据与待审单不被篡改。
    const editRes = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: selfTokenWithAllPerms,
      body: { remark: '测试-勿用 越权修改' },
    });
    expect(editRes.status).toBe(403);

    const batchRes = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: selfTokenWithAllPerms,
      body: {
        operationId: randomUUID(),
        targetType: 'RESERVE_HOUSING',
        ids: [row.id],
        newSalesmanMemberId: roleMemberIds['R4全权录入'],
      },
    });
    expect(batchRes.status).toBe(403);

    const delRes = await req('DELETE', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: selfTokenWithAllPerms,
    });
    expect(delRes.status).toBe(403);

    const submitAgain = await req('POST', `/api/v1/crm/reserve-housings/${row.id}/submit-approval`, {
      token: selfTokenWithAllPerms,
    });
    expect(submitAgain.status).toBe(403);

    const rawRow = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: row.id } }),
    );
    expect(rawRow.deletedAt).toBeNull();
    expect(rawRow.salesmanMemberId).toBe(roleMemberIds['R2财务']);

    const approval = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.approvalInstance.findUniqueOrThrow({ where: { id: approvalId } }),
    );
    expect(approval.auditStatus).toBe('PENDING');
  });

  it('detailInfo 对历史键 squareness / ventilation 恢复字符串类型校验，拒绝非字符串写入', async () => {
    const createInvalid = await req('POST', '/api/v1/crm/reserve-housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        plateType: 'PRIVATE',
        propertyAddress: `测试-勿用 小区R6 非法squareness ${tag}`,
        detailInfo: { squareness: 123 },
      },
    });
    expect(createInvalid.status).toBe(400);

    const validRow = await createReserveHousing(adminToken, {
      propertyAddress: `测试-勿用 小区R6 正常行 ${tag}`,
    });
    const patchInvalidSquareness = await req('PATCH', `/api/v1/crm/reserve-housings/${validRow.id}`, {
      token: adminToken,
      body: { detailInfo: { squareness: { bad: true } } },
    });
    expect(patchInvalidSquareness.status).toBe(400);

    const patchInvalidVentilation = await req('PATCH', `/api/v1/crm/reserve-housings/${validRow.id}`, {
      token: adminToken,
      body: { detailInfo: { ventilation: false } },
    });
    expect(patchInvalidVentilation.status).toBe(400);
  });

  it('回执核验覆盖 primaryScopeMode 收窄与外店分组授权放行及撤销', async () => {
    // 1a: STORE 角色从 ALL 收窄为 SELF_RELATED 后，原跨他人私盘回执必须 403，且不重复写。
    const narrowToken = await createRole({
      label: 'R3收窄',
      account: `test.rh.narrow.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'lease:housing:write', 'reserve_housing_batch_saleman'],
      visibleRangePolicy: { primaryScopeMode: 'ALL', canSeeStoreIds: [DEMO_IDS.storePudong] },
    });
    const otherPrivate = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      plateType: 'PRIVATE',
      propertyAddress: `测试-勿用 收窄回执-${tag}`,
    });
    const narrowOpId = randomUUID();
    const narrowBody = {
      operationId: narrowOpId,
      targetType: 'RESERVE_HOUSING',
      ids: [otherPrivate.id],
      newSalesmanMemberId: roleMemberIds['R2财务'],
    };
    const firstNarrow = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: narrowToken,
      body: narrowBody,
    });
    expect(firstNarrow.status).toBe(200);
    expect(firstNarrow.json.data.updatedIds).toEqual([otherPrivate.id]);

    const narrowAuditCountBefore = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.count({ where: { afterState: { path: ['operationId'], equals: narrowOpId } } }),
    );
    const narrowPositionId = (
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.companyMember.findUniqueOrThrow({ where: { id: roleMemberIds['R3收窄'] }, select: { positionId: true } }),
      )
    ).positionId;
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.visibleRangePolicy.update({
        where: { positionId: narrowPositionId },
        data: { primaryScopeMode: 'SELF_RELATED' },
      }),
    );

    const replayNarrowed = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: narrowToken,
      body: narrowBody,
    });
    expect(replayNarrowed.status).toBe(403);
    expect(JSON.stringify(replayNarrowed.json)).not.toContain(otherPrivate.id);
    expect(JSON.stringify(replayNarrowed.json)).not.toContain('updatedIds');
    const narrowAuditCountAfter = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.count({ where: { afterState: { path: ['operationId'], equals: narrowOpId } } }),
    );
    expect(narrowAuditCountAfter).toBe(narrowAuditCountBefore);

    // 1b: 仅获外店分组授权的员工切到该外店改派后，同一范围重放必须 200；撤销该分组后返回 403。
    const extGroup = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.storeGroup.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storeXuhui,
          groupName: `测试-勿用 外店组-${tag}`,
        },
      }),
    );
    createdGroupIds.push(extGroup.id);

    const extGroupToken = await createRole({
      label: 'R3外店组',
      account: `test.rh.extg.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'lease:housing:write', 'reserve_housing_batch_saleman'],
      visibleRangePolicy: {
        primaryScopeMode: 'ALL',
        canSeeStoreIds: [DEMO_IDS.storePudong],
        canSeeStoreGroupIds: [extGroup.id],
      },
    });
    const extRow = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      groupId: extGroup.id,
      plateType: 'PRIVATE',
      propertyAddress: `测试-勿用 外店分组-${tag}`,
    });

    const switchToXuhui = await req('PUT', '/api/v1/auth/work-context', {
      token: extGroupToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storeXuhui },
    });
    expect(switchToXuhui.status).toBe(200);

    const extOpId = randomUUID();
    const extBody = {
      operationId: extOpId,
      targetType: 'RESERVE_HOUSING',
      ids: [extRow.id],
      newSalesmanMemberId: roleMemberIds['R3外店组'],
    };
    const firstExt = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: extGroupToken,
      body: extBody,
    });
    expect(firstExt.status).toBe(200);
    expect(firstExt.json.data.updatedIds).toEqual([extRow.id]);

    const extAuditBefore = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.count({ where: { actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN', entityId: roleMemberIds['R3外店组'] } }),
    );
    const replaySameExt = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: extGroupToken,
      body: extBody,
    });
    expect(replaySameExt.status).toBe(200);
    expect(replaySameExt.json.data).toEqual(firstExt.json.data);
    const extAuditAfter = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.count({ where: { actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN', entityId: roleMemberIds['R3外店组'] } }),
    );
    expect(extAuditAfter).toBe(extAuditBefore);

    // 撤销外店分组授权后，原回执不得再读取。
    const extPositionId = (
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.companyMember.findUniqueOrThrow({ where: { id: roleMemberIds['R3外店组'] }, select: { positionId: true } }),
      )
    ).positionId;
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.visibleRangePolicy.update({
        where: { positionId: extPositionId },
        data: { canSeeStoreGroupIds: [] },
      }),
    );
    const replayRevokedExt = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
      token: extGroupToken,
      body: extBody,
    });
    expect(replayRevokedExt.status).toBe(403);
    expect(JSON.stringify(replayRevokedExt.json)).not.toContain(extRow.id);
    expect(JSON.stringify(replayRevokedExt.json)).not.toContain('updatedIds');
  });

  it('兼容 7518189 旧回执哈希与带首尾空格的 operationId，且保留范围隔离与冲突校验', async () => {
    const rowPudong = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storePudong,
      propertyAddress: `测试-勿用 旧回执浦东-${tag}`,
    });
    const rowXuhui = await createReserveHousing(adminToken, {
      storeId: DEMO_IDS.storeXuhui,
      propertyAddress: `测试-勿用 旧回执徐汇-${tag}`,
    });
    const targetMemberId = roleMemberIds['R2财务'];
    const legacyOpRaw = `\u3000  legacy-${randomUUID()}  \u3000`;
    const legacyOpTrimmed = legacyOpRaw.trim();
    const assignment = {
      target: 'HOUSING',
      targetType: 'RESERVE_HOUSING',
      oldSalesmanMemberId: null,
      newSalesmanMemberId: targetMemberId,
      newFollowerMemberId: targetMemberId,
    };
    const legacyRequestHash = createHash('sha256')
      .update(JSON.stringify([assignment, [rowPudong.id, rowXuhui.id].sort()]))
      .digest('hex');

    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          entityType: 'ReserveHousing',
          entityId: targetMemberId,
          actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN',
          actorMemberId: targetMemberId,
          requestId: `legacy-${tag}`,
          afterState: {
            ...assignment,
            operationId: legacyOpRaw,
            requestHash: legacyRequestHash,
            ids: [rowPudong.id, rowXuhui.id],
            updatedCount: 2,
          },
        },
      }),
    );

    try {
      await req('PUT', '/api/v1/auth/work-context', {
        token: r2FinanceToken,
        body: { mode: 'COMPANY' },
      });

      const countBatchLogs = () =>
        prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.financialAuditLog.count({
            where: {
              actorMemberId: targetMemberId,
              actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN',
            },
          }),
        );
      const beforeLogs = await countBatchLogs();

      // 用带原空格的 operationId（无筛选）续办：必须直接命中旧回执返回 200。
      const replayRaw = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: r2FinanceToken,
        body: {
          operationId: legacyOpRaw,
          targetType: 'RESERVE_HOUSING',
          ids: [rowPudong.id, rowXuhui.id],
          newSalesmanMemberId: targetMemberId,
        },
      });
      expect(replayRaw.status).toBe(200);
      expect(replayRaw.json.data).toEqual({
        ...assignment,
        updatedCount: 2,
        updatedIds: [rowPudong.id, rowXuhui.id],
      });
      expect(await countBatchLogs()).toBe(beforeLogs);

      // 用 trim 后的 operationId 重放：同样命中旧回执、绝不漏查并重复写。
      const replayTrimmed = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: r2FinanceToken,
        body: {
          operationId: legacyOpTrimmed,
          targetType: 'RESERVE_HOUSING',
          ids: [rowPudong.id, rowXuhui.id],
          newSalesmanMemberId: targetMemberId,
        },
      });
      expect(replayTrimmed.status).toBe(200);
      expect(replayTrimmed.json.data).toEqual(replayRaw.json.data);
      expect(await countBatchLogs()).toBe(beforeLogs);

      // 不同批次共用同一标识必须仍返 409。
      const conflictRes = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: r2FinanceToken,
        body: {
          operationId: legacyOpTrimmed,
          targetType: 'RESERVE_HOUSING',
          ids: [rowPudong.id],
          newSalesmanMemberId: targetMemberId,
        },
      });
      expect(conflictRes.status).toBe(409);

      // 切到单店浦东后不得读取含徐汇门店的旧回执。
      await req('PUT', '/api/v1/auth/work-context', {
        token: r2FinanceToken,
        body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
      });
      const singleStoreReplay = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: r2FinanceToken,
        body: {
          operationId: legacyOpTrimmed,
          targetType: 'RESERVE_HOUSING',
          ids: [rowPudong.id, rowXuhui.id],
          newSalesmanMemberId: targetMemberId,
        },
      });
      expect(singleStoreReplay.status).toBe(403);
      expect(JSON.stringify(singleStoreReplay.json)).not.toContain(rowXuhui.id);
    } finally {
      await req('PUT', '/api/v1/auth/work-context', {
        token: r2FinanceToken,
        body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
      });
    }
  });

  it.each(['SELF', 'STORE'] as const)('原跟进人（%s）移交后仍可核验回执，失去报价权限后不能核验按报价移交的回执', async (dataRange) => {
    const account = `test.rh.r15.${dataRange.toLowerCase()}.${tag}@demo.local`;
    const label = `R15回执字段-${dataRange}`;
    const token = await createRole({
      label,
      account,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange,
      ...(dataRange === 'STORE' ? { visibleRangePolicy: { primaryScopeMode: 'SELF_RELATED' } } : {}),
      authCodes: ['lease:housing:view', 'lease:housing:write', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: true },
      corePermissions: { WHOLE: CORE_ALL_VISIBLE, JOINT: CORE_PARTIAL_PRICE, CENTRALIZED: CORE_PARTIAL_PRICE },
    });
    const actorId = roleMemberIds[label];
    const legacyRow = await createReserveHousing(adminToken);
    const pricedRow = await createReserveHousing(adminToken, { expectedPrice: '1800.00', businessType: 'JOINT' });
    const skippedRow = await createReserveHousing(adminToken);
    const positionId = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveHousing.updateMany({
        where: { id: { in: [legacyRow.id, pricedRow.id] } },
        data: { salesmanMemberId: DEMO_IDS.memberAlphaAdmin, followerMemberId: actorId },
      });
      return (await tx.companyMember.findUniqueOrThrow({ where: { id: actorId } })).positionId;
    });
    const assignment = {
      targetType: 'RESERVE_HOUSING',
      newSalesmanMemberId: roleMemberIds['R2财务'],
    };
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const legacy = { ...assignment, ids: [legacyRow.id], operationId: randomUUID() };
    const priced = {
      ...assignment, ids: [pricedRow.id], operationId: randomUUID(), filters: { priceMax: '2000' },
      oldSalesmanMemberId: DEMO_IDS.memberAlphaAdmin,
    };
    const firstLegacy = await req('POST', url, { token, body: legacy });
    const firstPriced = await req('POST', url, { token, body: priced });
    expect(firstLegacy.status).toBe(200);
    expect(firstLegacy.json.data.updatedIds).toEqual([legacyRow.id]);
    expect(firstPriced.status).toBe(200);
    expect(firstPriced.json.data.updatedIds).toEqual([pricedRow.id]);

    const legacyOperationId = randomUUID();
    const oldestOperationId = randomUUID();
    const pricedLegacyOperationId = randomUUID();
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const current = await tx.financialAuditLog.findFirstOrThrow({
        where: { afterState: { path: ['operationId'], equals: legacy.operationId } },
      });
      const afterState: Prisma.JsonObject = { ...(current.afterState as Prisma.JsonObject), operationId: legacyOperationId };
      // 模拟旧版本在同一事务里写房源和审计回执。
      await tx.reserveHousing.updateMany({
        where: { id: { in: [legacyRow.id, pricedRow.id] } },
        data: { salesmanMemberId: assignment.newSalesmanMemberId, followerMemberId: assignment.newSalesmanMemberId },
      });
      delete afterState.scopeRecords;
      delete afterState.filterScopeRecords;
      await tx.financialAuditLog.create({
        data: {
          companyId: current.companyId,
          entityType: current.entityType,
          entityId: current.entityId,
          actionCode: current.actionCode,
          actorMemberId: current.actorMemberId,
          requestId: `legacy-follower-${tag}`,
          afterState,
        },
      });
      delete afterState.workScope;
      const actor = await tx.companyMember.findUniqueOrThrow({
        where: { id: actorId },
        select: {
          updatedAt: true,
          position: { select: { updatedAt: true, visibleRangePolicy: { select: { updatedAt: true } } } },
        },
      });
      // 即使任职和职位记录的时间戳均早于回执，最早的格式也缺少原工作范围。
      const lastAuthorizationUpdate = Math.max(
        actor.updatedAt.getTime(),
        actor.position.updatedAt.getTime(),
        actor.position.visibleRangePolicy?.updatedAt.getTime() ?? 0,
      );
      await tx.financialAuditLog.create({
        data: {
          companyId: current.companyId,
          entityType: current.entityType,
          entityId: current.entityId,
          actionCode: current.actionCode,
          actorMemberId: current.actorMemberId,
          requestId: `oldest-follower-${tag}`,
          createdAt: new Date(lastAuthorizationUpdate + 1),
          afterState: { ...afterState, operationId: oldestOperationId },
        },
      });
      const pricedReceipt = await tx.financialAuditLog.findFirstOrThrow({
        where: { afterState: { path: ['operationId'], equals: priced.operationId } },
      });
      const legacyPricedState: Prisma.JsonObject = {
        ...(pricedReceipt.afterState as Prisma.JsonObject), operationId: pricedLegacyOperationId,
      };
      delete legacyPricedState.filterScopeRecords;
      delete legacyPricedState.scopeRecords;
      const legacyPriceHash = createHash('sha256').update(JSON.stringify([
        {
          target: 'HOUSING', targetType: priced.targetType, oldSalesmanMemberId: priced.oldSalesmanMemberId,
          newSalesmanMemberId: priced.newSalesmanMemberId, newFollowerMemberId: priced.newSalesmanMemberId,
        },
        [pricedRow.id, skippedRow.id].sort(),
        priced.filters,
      ])).digest('hex');
      await tx.financialAuditLog.create({
        data: {
          companyId: pricedReceipt.companyId,
          entityType: pricedReceipt.entityType,
          entityId: pricedReceipt.entityId,
          actionCode: pricedReceipt.actionCode,
          actorMemberId: pricedReceipt.actorMemberId,
          requestId: 'legacy-priced-' + tag,
          afterState: { ...legacyPricedState, requestHash: legacyPriceHash },
        },
      });
    });
    const legacyBody = { ...legacy, operationId: legacyOperationId };
    const receipt = await req('POST', `${url}/receipt`, { token, body: legacyBody });
    expect(receipt.status).toBe(200);
    expect(receipt.json.data).toEqual({ confirmed: true });
    const replay = await req('POST', url, { token, body: legacyBody });
    expect(replay.status).toBe(200);
    expect(replay.json.data).toEqual(firstLegacy.json.data);
    const readLoginTimestamps = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.companyMember.findUniqueOrThrow({
      where: { id: actorId }, select: { updatedAt: true, lastPcLoginAt: true },
    }));
    const beforeLogin = await readLoginTimestamps();
    const newLoginToken = await login(account, DEMO_IDS.companyAlpha);
    const afterLogin = await readLoginTimestamps();
    expect(afterLogin.updatedAt).toEqual(beforeLogin.updatedAt);
    expect(afterLogin.lastPcLoginAt!.getTime()).toBeGreaterThan(beforeLogin.lastPcLoginAt!.getTime());
    const oldestReceipt = await req('POST', url + '/receipt?includeResult=true', {
      token: newLoginToken, body: { ...legacy, operationId: oldestOperationId },
    });
    expect(oldestReceipt.status).toBe(403);
    expect(JSON.stringify(oldestReceipt.json)).not.toContain(legacyRow.id);
    expect(JSON.stringify(oldestReceipt.json)).not.toContain('updatedIds');
    const oldestReplay = await req('POST', url, { token: newLoginToken, body: { ...legacy, operationId: oldestOperationId } });
    expect(oldestReplay.status).toBe(403);
    expect(JSON.stringify(oldestReplay.json)).not.toContain(legacyRow.id);
    expect(JSON.stringify(oldestReplay.json)).not.toContain('updatedIds');
    const pricedLegacyBody = { ...priced, operationId: pricedLegacyOperationId, ids: [pricedRow.id, skippedRow.id] };
    const legacyPriceReceipt = await req('POST', url + '/receipt?includeResult=true', { token: newLoginToken, body: pricedLegacyBody });
    expect(legacyPriceReceipt.status, JSON.stringify(legacyPriceReceipt.json)).toBe(200);
    expect(legacyPriceReceipt.json.data).toEqual({ confirmed: true, updatedCount: 1, updatedIds: [pricedRow.id] });
    const legacyPriceReplay = await req('POST', url, { token: newLoginToken, body: pricedLegacyBody });
    expect(legacyPriceReplay.status).toBe(200);
    expect(legacyPriceReplay.json.data.updatedIds).toEqual([pricedRow.id]);

    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.positionRole.update({ where: { id: positionId }, data: { fieldMaskingConfig: { viewHouseJoePrice: false } } }),
    );
    const revoked = await req('POST', url, { token, body: priced });
    expect(revoked.status).toBe(403);
    expect(JSON.stringify(revoked.json)).not.toContain(pricedRow.id);
    expect(JSON.stringify(revoked.json)).not.toContain('updatedIds');
    const revokedLegacy = await req('POST', url + '/receipt', { token: newLoginToken, body: pricedLegacyBody });
    expect(revokedLegacy.status).toBe(403);
    expect(JSON.stringify(revokedLegacy.json)).not.toContain(pricedRow.id);
    expect(JSON.stringify(revokedLegacy.json)).not.toContain('updatedIds');
  });

  it('店级旧回执以原 onlyMine 筛选证明跟进关系，撤销跟进人报价豁免后即失权', async () => {
    const token = await createRole({
      label: 'R21跟进人报价',
      account: 'test.rh.r21.' + tag + '@demo.local',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: true },
      corePermissions: { WHOLE: CORE_ALL_VISIBLE, JOINT: CORE_PARTIAL_PRICE, CENTRALIZED: CORE_PARTIAL_PRICE },
    });
    const employee = roleMemberIds['R21跟进人报价'];
    const row = await createReserveHousing(adminToken, { businessType: 'JOINT' });
    const positionId = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveHousing.update({
        where: { id: row.id },
        data: { salesmanMemberId: DEMO_IDS.memberAlphaAdmin, followerMemberId: employee },
      });
      return (await tx.companyMember.findUniqueOrThrow({ where: { id: employee } })).positionId;
    });
    const newSalesmanMemberId = roleMemberIds['R2财务'];
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id],
      oldSalesmanMemberId: DEMO_IDS.memberAlphaAdmin, newSalesmanMemberId, filters: { onlyMine: true, priceMax: '2000' },
    };
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);

    const legacyBody = { ...body, operationId: randomUUID() };
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const receipt = await tx.financialAuditLog.findFirstOrThrow({
        where: { afterState: { path: ['operationId'], equals: body.operationId } },
      });
      const oldReceipt = { ...(receipt.afterState as Prisma.JsonObject) };
      delete oldReceipt.scopeRecords;
      delete oldReceipt.filterScopeRecords;
      await tx.financialAuditLog.create({
        data: {
          companyId: receipt.companyId,
          entityType: receipt.entityType,
          entityId: receipt.entityId,
          actionCode: receipt.actionCode,
          actorMemberId: receipt.actorMemberId,
          afterState: { ...oldReceipt, operationId: legacyBody.operationId },
        },
      });
      await tx.reserveHousing.update({
        where: { id: row.id }, data: { salesmanMemberId: newSalesmanMemberId, followerMemberId: newSalesmanMemberId },
      });
    });
    const allowed = await req('POST', url + '/receipt?includeResult=true', { token, body: legacyBody });
    expect(allowed.status).toBe(200);
    expect(allowed.json.data).toEqual({ confirmed: true, updatedCount: 1, updatedIds: [row.id] });
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.positionRole.update({
      where: { id: positionId },
      data: {
        corePermissions: {
          WHOLE: CORE_ALL_VISIBLE,
          JOINT: { ...CORE_PARTIAL_PRICE, butlerSelfBypass: false },
          CENTRALIZED: CORE_PARTIAL_PRICE,
        },
      },
    }));
    const denied = await req('POST', url, { token, body: legacyBody });
    expect(denied.status).toBe(403);
    expect(JSON.stringify(denied.json)).not.toContain(row.id);
  });

  it('无行快照时，仅录入人不得重放，原请求 onlyMine 命中能证明录入人也是原跟进人', async () => {
    const label = 'R22原录入人';
    const token = await createRole({
      label,
      account: `test.rh.r22.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'SELF',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
    });
    const row = await createReserveHousing(adminToken);
    const actorId = roleMemberIds[label];
    const oldSalesmanMemberId = DEMO_IDS.memberAlphaAdmin;
    const newSalesmanMemberId = roleMemberIds['R2财务'];
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id],
      oldSalesmanMemberId, newSalesmanMemberId,
    };
    const assignment = {
      target: 'HOUSING', targetType: body.targetType, oldSalesmanMemberId,
      newSalesmanMemberId, newFollowerMemberId: newSalesmanMemberId,
    };
    const requestHash = createHash('sha256').update(JSON.stringify([assignment, body.ids])).digest('hex');
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.update({
      where: { id: row.id },
      data: { creatorMemberId: actorId, salesmanMemberId: oldSalesmanMemberId, followerMemberId: oldSalesmanMemberId },
    }));
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveHousing.update({
        where: { id: row.id }, data: { salesmanMemberId: newSalesmanMemberId, followerMemberId: newSalesmanMemberId },
      });
      await tx.financialAuditLog.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          entityType: 'ReserveHousing',
          entityId: newSalesmanMemberId,
          actionCode: 'CRM_RESERVE_HOUSING_BATCH_SALESMAN',
          actorMemberId: actorId,
          afterState: { ...assignment, operationId: body.operationId, requestHash, ids: body.ids, updatedCount: 1 },
        },
      });
    });
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const denied = await req('POST', endpoint, { token, body });
      expect(denied.status).toBe(403);
      expect(JSON.stringify(denied.json)).not.toContain(row.id);
      expect(JSON.stringify(denied.json)).not.toContain('updatedIds');
      const changedRequest = await req('POST', endpoint, { token, body: { ...body, filters: { onlyMine: true } } });
      expect(changedRequest.status).toBe(403);
      expect(JSON.stringify(changedRequest.json)).not.toContain(row.id);
      expect(JSON.stringify(changedRequest.json)).not.toContain('updatedIds');
    }

    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.update({
      where: { id: row.id }, data: { salesmanMemberId: oldSalesmanMemberId, followerMemberId: actorId },
    }));
    const onlyMine = { ...body, operationId: randomUUID(), filters: { onlyMine: true } };
    const first = await req('POST', url, { token, body: onlyMine });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);
    onlyMine.operationId = await copyLegacyHousingReceipt(onlyMine.operationId);
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const allowed = await req('POST', endpoint, { token, body: onlyMine });
      expect(allowed.status).toBe(200);
      expect(allowed.json.data.updatedCount).toBe(1);
      expect(allowed.json.data.updatedIds).toEqual([row.id]);
    }
  });

  function readLegacyHousingCandidates(ids: string[]) {
    return prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.findMany({
      where: { id: { in: ids } },
      select: { storeId: true, groupId: true, plateType: true, salesmanMemberId: true, followerMemberId: true },
    }));
  }

  async function copyLegacyHousingReceipt(
    operationId: string,
    candidates?: Awaited<ReturnType<typeof readLegacyHousingCandidates>>,
    options?: { dropFieldPolicyHash?: boolean },
  ) {
    const legacyOperationId = randomUUID();
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const receipt = await tx.financialAuditLog.findFirstOrThrow({ where: { afterState: { path: ['operationId'], equals: operationId } } });
      const afterState: Prisma.JsonObject = { ...(receipt.afterState as Prisma.JsonObject), operationId: legacyOperationId };
      delete afterState.filterScopeRecords;
      // 缺证旧回执还需要去掉字段规则指纹；需要放行历史字段证据的新用例保留该字段。
      if (options?.dropFieldPolicyHash) delete afterState.fieldPolicyHash;
      if (candidates) {
        afterState.scopeRecords = candidates;
        afterState.storeIds = [...new Set(candidates.map((row) => row.storeId))].sort();
      } else {
        delete afterState.scopeRecords;
      }
      // 旧回执与实际命中的房源在同一事务写入；未命中的候选只出现在锁前快照中。
      await tx.reserveHousing.updateMany({
        where: { id: { in: afterState.ids as string[] } },
        data: { salesmanMemberId: afterState.newSalesmanMemberId as string, followerMemberId: afterState.newFollowerMemberId as string | null },
      });
      await tx.financialAuditLog.create({
        data: {
          companyId: receipt.companyId, entityType: receipt.entityType, entityId: receipt.entityId,
          actionCode: receipt.actionCode, actorMemberId: receipt.actorMemberId, afterState,
        },
      });
    });
    return legacyOperationId;
  }

  it('R23 缺证旧回执在范围收窄后拒绝两个入口，锁前及事后盘型均不能补证', async () => {
    const label = 'R23原归属快照';
    const token = await createRole({
      label,
      account: `test.rh.r23.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: true },
      corePermissions: { WHOLE: CORE_ALL_VISIBLE, JOINT: CORE_PARTIAL_PRICE, CENTRALIZED: CORE_PARTIAL_PRICE },
    });
    const actorId = roleMemberIds[label];
    const inherited = await createReserveHousing(adminToken, { businessType: 'JOINT' });
    const outsider = await createReserveHousing(adminToken);
    const stalePublic = await createReserveHousing(adminToken, { plateType: 'PUBLIC' });
    const skippedPrivate = await createReserveHousing(adminToken, { salesmanMemberId: actorId, expectedPrice: '3800.00' });
    const beforeLock = await readLegacyHousingCandidates([stalePublic.id, skippedPrivate.id]);
    expect(beforeLock).toEqual(expect.arrayContaining([
      expect.objectContaining({ plateType: 'PUBLIC', salesmanMemberId: DEMO_IDS.memberAlphaAdmin }),
      expect.objectContaining({ plateType: 'PRIVATE', salesmanMemberId: actorId }),
    ]));
    const positionId = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveHousing.update({ where: { id: inherited.id }, data: { followerMemberId: actorId } });
      await tx.reserveHousing.update({ where: { id: stalePublic.id }, data: { plateType: 'PRIVATE' } });
      return (await tx.companyMember.findUniqueOrThrow({ where: { id: actorId } })).positionId!;
    });
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const assignment = { targetType: 'RESERVE_HOUSING', newSalesmanMemberId: roleMemberIds['R2财务'] };
    const unprovenBody = { ...assignment, operationId: randomUUID(), ids: [inherited.id], filters: { priceMax: '2000' } };
    const deniedBody = { ...assignment, operationId: randomUUID(), ids: [outsider.id] };
    const staleBody = {
      ...assignment, operationId: randomUUID(), ids: [stalePublic.id, skippedPrivate.id], filters: { plateType: 'PRIVATE', priceMax: '2000' },
    };
    for (const [body, candidates, expectedHits] of [
      [unprovenBody, await readLegacyHousingCandidates(unprovenBody.ids), unprovenBody.ids],
      [deniedBody, await readLegacyHousingCandidates(deniedBody.ids), deniedBody.ids],
      [staleBody, beforeLock, [stalePublic.id]],
    ] as const) {
      const first = await req('POST', url, { token, body });
      expect(first.status).toBe(200);
      expect(first.json.data.updatedIds).toEqual(expectedHits);
      body.operationId = await copyLegacyHousingReceipt(body.operationId, candidates);
    }
    const edited = await req('PATCH', `/api/v1/crm/reserve-housings/${inherited.id}`, {
      token: r2FinanceToken, body: { followUpNote: '测试-勿用 承接人仅改备注' },
    });
    expect(edited.status).toBe(200);
    const madePublic = await req('PATCH', `/api/v1/crm/reserve-housings/${outsider.id}`, {
      token: r2FinanceToken, body: { plateType: 'PUBLIC' },
    });
    expect(madePublic.status).toBe(200);
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.visibleRangePolicy.update({
      where: { positionId }, data: { primaryScopeMode: 'SELF_RELATED' },
    }));
    const received = await req('POST', url + '/receipt?includeResult=true', { token, body: unprovenBody });
    expect(received.status).toBe(403);
    expect(JSON.stringify(received.json)).not.toContain(inherited.id);
    expect(JSON.stringify(received.json)).not.toContain('updatedIds');
    const replay = await req('POST', url, { token, body: unprovenBody });
    expect(replay.status).toBe(403);
    expect(JSON.stringify(replay.json)).not.toContain(inherited.id);
    expect(JSON.stringify(replay.json)).not.toContain('updatedIds');
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const denied = await req('POST', endpoint, { token, body: deniedBody });
      expect(denied.status).toBe(403);
      expect(JSON.stringify(denied.json)).not.toContain(outsider.id);
      expect(JSON.stringify(denied.json)).not.toContain('updatedIds');
      const stale = await req('POST', endpoint, { token, body: staleBody });
      expect(stale.status).toBe(403);
      expect(JSON.stringify(stale.json)).not.toContain(stalePublic.id);
      expect(JSON.stringify(stale.json)).not.toContain(skippedPrivate.id);
      expect(JSON.stringify(stale.json)).not.toContain('updatedIds');
    }
    // 备注编辑后，旧快照不能证明原业态。即使当前行是 JOINT，单独撤销 CENTRALIZED 的跟进人豁免也须拒绝。
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.positionRole.update({
      where: { id: positionId },
      data: { corePermissions: {
        WHOLE: CORE_ALL_VISIBLE, JOINT: CORE_PARTIAL_PRICE, CENTRALIZED: { ...CORE_PARTIAL_PRICE, butlerSelfBypass: false },
      } },
    }));
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const revoked = await req('POST', endpoint, { token, body: unprovenBody });
      expect(revoked.status).toBe(403);
      expect(JSON.stringify(revoked.json)).not.toContain(inherited.id);
      expect(JSON.stringify(revoked.json)).not.toContain('updatedIds');
    }
  });

  it('R24 零命中的旧回执缺少原行范围，具备或失去全业态报价权限均返回 403', async () => {
    const label = 'R24零命中';
    const token = await createRole({
      label,
      account: `test.rh.r24.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: true },
    });
    const whole = await createReserveHousing(adminToken, { expectedPrice: '2800.00' });
    const joint = await createReserveHousing(adminToken, { expectedPrice: '2800.00', businessType: 'JOINT' });
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [whole.id, joint.id],
      newSalesmanMemberId: roleMemberIds['R2财务'], filters: { priceMax: '2000' },
    };
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedCount).toBe(0);
    expect(first.json.data.updatedIds).toEqual([]);
    const legacyBody = { ...body, operationId: await copyLegacyHousingReceipt(body.operationId) };
    const received = await req('POST', url + '/receipt?includeResult=true', { token, body: legacyBody });
    const replay = await req('POST', url, { token, body: legacyBody });
    for (const result of [received, replay]) {
      expect(result.status).toBe(403);
      expect(JSON.stringify(result.json)).not.toContain(whole.id);
      expect(JSON.stringify(result.json)).not.toContain(joint.id);
      expect(JSON.stringify(result.json)).not.toContain('updatedIds');
    }
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const actor = await tx.companyMember.findUniqueOrThrow({ where: { id: roleMemberIds[label] } });
      await tx.positionRole.update({ where: { id: actor.positionId! }, data: { fieldMaskingConfig: { viewHouseJoePrice: false } } });
    });
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const denied = await req('POST', endpoint, { token, body: legacyBody });
      expect(denied.status).toBe(403);
      expect(JSON.stringify(denied.json)).not.toContain(whole.id);
      expect(JSON.stringify(denied.json)).not.toContain(joint.id);
      expect(JSON.stringify(denied.json)).not.toContain('updatedIds');
    }
  });

  it.each(['pre-lock-public', 'later-public'] as const)(
    '零命中 %s 的回执在收窄为 SELF_RELATED 后，两个入口均无法证明原筛选的行范围',
    async (format) => {
      const label = `零命中-${format}`;
      const token = await createRole({
        label, account: `test.rh.zero.${format}.${tag}@demo.local`, dataRange: 'STORE',
        storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong,
        authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      });
      const row = await createReserveHousing(adminToken, {
        plateType: format === 'pre-lock-public' ? 'PUBLIC' : 'PRIVATE',
        doorNumber: `零命中-${tag}`,
      });
      const ids = [row.id];
      const preLockCandidates = format === 'pre-lock-public' ? await readLegacyHousingCandidates(ids) : undefined;
      if (preLockCandidates) {
        expect(preLockCandidates).toMatchObject([{ plateType: 'PUBLIC' }]);
        const changed = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
          token: adminToken, body: { plateType: 'PRIVATE' },
        });
        expect(changed.status).toBe(200);
      }
      expect(await readLegacyHousingCandidates(ids)).toMatchObject([{
        plateType: 'PRIVATE', salesmanMemberId: DEMO_IDS.memberAlphaAdmin, followerMemberId: DEMO_IDS.memberAlphaAdmin,
      }]);
      const url = '/api/v1/crm/reserve-housings/batch-salesman';
      const body = {
        targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids,
        newSalesmanMemberId: roleMemberIds['R2财务'], filters: { doorNumber: `无匹配-${tag}` },
      };
      const first = await req('POST', url, { token, body });
      expect(first.status).toBe(200);
      expect(first.json.data.updatedCount).toBe(0);
      expect(first.json.data.updatedIds).toEqual([]);
      const legacyBody = { ...body, operationId: await copyLegacyHousingReceipt(body.operationId, preLockCandidates) };
      if (format === 'later-public') {
        const changed = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
          token: adminToken, body: { plateType: 'PUBLIC' },
        });
        expect(changed.status).toBe(200);
        expect(await readLegacyHousingCandidates(ids)).toMatchObject([{ plateType: 'PUBLIC' }]);
      }
      await narrowHousingVisibility(roleMemberIds[label]);
      for (const receiptBody of [legacyBody, body]) {
        for (const endpoint of [url + '/receipt?includeResult=true', url]) {
          const denied = await req('POST', endpoint, { token, body: receiptBody });
          expect(denied.status).toBe(403);
          expect(JSON.stringify(denied.json)).not.toContain(row.id);
          expect(JSON.stringify(denied.json)).not.toContain('updatedIds');
        }
      }
    },
  );

  it.each(['STORE', 'COMPANY'] as const)('旧回执按原业务员只命中 A，%s 范围收窄后仍可单独核验和重放 A', async (dataRange) => {
    const label = `R25整批候选-${dataRange}`;
    const token = await createRole({
      label, account: `test.rh.r25.${dataRange.toLowerCase()}.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong, dataRange,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: true },
    });
    if (dataRange === 'COMPANY') {
      const switched = await req('PUT', '/api/v1/auth/work-context', { token, body: { mode: 'COMPANY' } });
      expect(switched.status).toBe(200);
    }
    const actor = roleMemberIds[label];
    const hit = await createReserveHousing(adminToken, { salesmanMemberId: actor });
    const skipped = await createReserveHousing(adminToken, {
      storeId: dataRange === 'STORE' ? DEMO_IDS.storePudong : DEMO_IDS.storeXuhui,
    });
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [hit.id, skipped.id],
      oldSalesmanMemberId: actor, newSalesmanMemberId: roleMemberIds['R2财务'],
      filters: { priceMax: '2000' },
    };
    const candidates = await readLegacyHousingCandidates(body.ids);
    expect(candidates).toHaveLength(2);
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([hit.id]);
    const legacy = { ...body, operationId: await copyLegacyHousingReceipt(body.operationId, candidates) };
    if (dataRange === 'STORE') {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const member = await tx.companyMember.findUniqueOrThrow({ where: { id: actor } });
        await tx.visibleRangePolicy.update({ where: { positionId: member.positionId! }, data: { primaryScopeMode: 'SELF_RELATED' } });
      });
    } else {
      const narrowed = await req('PUT', '/api/v1/auth/work-context', { token, body: { mode: 'STORE', storeId: DEMO_IDS.storePudong } });
      expect(narrowed.status).toBe(200);
    }
    for (const receiptBody of [legacy, body]) {
      const receipt = await req('POST', url + '/receipt?includeResult=true', { token, body: receiptBody });
      expect(receipt.status).toBe(200);
      expect(receipt.json.data).toEqual({ confirmed: true, updatedCount: 1, updatedIds: [hit.id] });
      const replay = await req('POST', url, { token, body: receiptBody });
      expect(replay.status).toBe(200);
      expect(replay.json.data).toEqual(first.json.data);
    }
  });

  it('旧回执在承接人改备注后，按已匹配的原请求核验锁前盘型冲突', async () => {
    const label = 'R26备注后的盘型';
    const token = await createRole({
      label, account: `test.rh.r26.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong, dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: true },
    });
    const actorId = roleMemberIds[label];
    const outsider = await createReserveHousing(adminToken, { plateType: 'PUBLIC' });
    const unedited = await createReserveHousing(adminToken, { plateType: 'PUBLIC' });
    const belonging = await createReserveHousing(adminToken, { plateType: 'PUBLIC', salesmanMemberId: actorId });
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const assignment = { targetType: 'RESERVE_HOUSING', newSalesmanMemberId: roleMemberIds['R2财务'] };
    const outsiderBody = { ...assignment, operationId: randomUUID(), ids: [outsider.id] };
    const uneditedBody = { ...assignment, operationId: randomUUID(), ids: [unedited.id] };
    const belongingBody = {
      ...assignment, operationId: randomUUID(), ids: [belonging.id],
      filters: { storeId: DEMO_IDS.storePudong, plateType: 'PRIVATE', salesmanMemberId: actorId, priceMax: '2000' },
    };
    for (const body of [outsiderBody, belongingBody, uneditedBody]) {
      const candidates = await readLegacyHousingCandidates(body.ids);
      expect(candidates).toMatchObject([{ plateType: 'PUBLIC' }]);
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.update({
        where: { id: body.ids[0] }, data: { plateType: 'PRIVATE' },
      }));
      const first = await req('POST', url, { token, body });
      expect(first.status).toBe(200);
      expect(first.json.data.updatedIds).toEqual(body.ids);
      body.operationId = await copyLegacyHousingReceipt(body.operationId, candidates);
      if (body === uneditedBody) continue;
      const edited = await req('PATCH', `/api/v1/crm/reserve-housings/${body.ids[0]}`, {
        token: r2FinanceToken, body: { followUpNote: '测试-勿用 承接人只改备注' },
      });
      expect(edited.status).toBe(200);
    }
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const member = await tx.companyMember.findUniqueOrThrow({ where: { id: actorId } });
      await tx.visibleRangePolicy.update({ where: { positionId: member.positionId! }, data: { primaryScopeMode: 'SELF_RELATED' } });
    });
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const denied = await req('POST', endpoint, { token, body: outsiderBody });
      expect(denied.status).toBe(403);
      expect(JSON.stringify(denied.json)).not.toContain(outsider.id);
      expect(JSON.stringify(denied.json)).not.toContain('updatedIds');

      const sameVersion = await req('POST', endpoint, { token, body: uneditedBody });
      expect(sameVersion.status).toBe(403);
      expect(JSON.stringify(sameVersion.json)).not.toContain(unedited.id);
      expect(JSON.stringify(sameVersion.json)).not.toContain('updatedIds');

      const received = await req('POST', endpoint, { token, body: belongingBody });
      expect(received.status).toBe(200);
      expect(received.json.data.updatedCount).toBe(1);
      expect(received.json.data.updatedIds).toEqual([belonging.id]);
    }
  });

  it('旧回执命中行锁前变更盘型和业务员时，不借用同店组未命中房源的原跟进关系', async () => {
    const label = 'R27未命中跟进人';
    const token = await createRole({
      label, account: `test.rh.r27.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong, dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
    });
    const actorId = roleMemberIds[label];
    const doorNumber = `R27-A-${tag}`;
    const hit = await createReserveHousing(adminToken, {
      doorNumber, plateType: 'PUBLIC', salesmanMemberId: DEMO_IDS.memberAlphaAgent,
    });
    const skipped = await createReserveHousing(adminToken, { doorNumber: `R27-B-${tag}` });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveHousing.updateMany({
        where: { id: { in: [hit.id, skipped.id] } }, data: { groupId: DEMO_IDS.groupPudongA },
      });
      await tx.reserveHousing.update({ where: { id: skipped.id }, data: { followerMemberId: actorId } });
    });
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [hit.id, skipped.id],
      oldSalesmanMemberId: DEMO_IDS.memberAlphaAdmin, newSalesmanMemberId: roleMemberIds['R2财务'],
      filters: { doorNumber },
    };
    const candidates = await readLegacyHousingCandidates(body.ids);
    expect(candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ plateType: 'PUBLIC', salesmanMemberId: DEMO_IDS.memberAlphaAgent }),
      expect.objectContaining({ plateType: 'PRIVATE', salesmanMemberId: DEMO_IDS.memberAlphaAdmin, followerMemberId: actorId }),
    ]));
    const positionId = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveHousing.update({
        where: { id: hit.id }, data: { plateType: 'PRIVATE', salesmanMemberId: DEMO_IDS.memberAlphaAdmin },
      });
      return (await tx.companyMember.findUniqueOrThrow({ where: { id: actorId } })).positionId!;
    });
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([hit.id]);
    const legacy = { ...body, operationId: await copyLegacyHousingReceipt(body.operationId, candidates) };
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.visibleRangePolicy.update({
      where: { positionId }, data: { primaryScopeMode: 'SELF_RELATED' },
    }));
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const denied = await req('POST', endpoint, { token, body: legacy });
      expect(denied.status).toBe(403);
      expect(JSON.stringify(denied.json)).not.toContain(hit.id);
      expect(JSON.stringify(denied.json)).not.toContain(skipped.id);
      expect(JSON.stringify(denied.json)).not.toContain('updatedIds');
    }
  });

  it('新版报价筛选回执按 UUID 值核验字段权限，仍按原请求匹配哈希', async () => {
    const memberId = `a${randomUUID().slice(1)}`;
    const token = await createRole({
      memberId, label: 'R28大写业务员筛选', account: `test.rh.r28.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong, dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: true },
    });
    const row = await createReserveHousing(adminToken, { salesmanMemberId: memberId });
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id],
      newSalesmanMemberId: roleMemberIds['R2财务'],
      filters: { salesmanMemberId: memberId.toUpperCase(), priceMax: '2000' },
    };
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const received = await req('POST', endpoint, { token, body });
      expect(received.status).toBe(200);
      expect(received.json.data.updatedCount).toBe(1);
      expect(received.json.data.updatedIds).toEqual([row.id]);
      const recased = await req('POST', endpoint, { token, body: { ...body, filters: { ...body.filters, salesmanMemberId: memberId } } });
      expect(recased.status).toBe(409);
      expect(JSON.stringify(recased.json)).not.toContain('updatedIds');
    }
  });

  async function narrowHousingVisibility(memberId: string) {
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const member = await tx.companyMember.findUniqueOrThrow({ where: { id: memberId } });
      await tx.visibleRangePolicy.update({ where: { positionId: member.positionId! }, data: { primaryScopeMode: 'SELF_RELATED' } });
    });
  }

  it('R29 大写业务员筛选命中同事务私盘，收窄后不能沿用锁前已失效的跟进关系', async () => {
    const role = {
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong, dataRange: 'STORE' as const,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
    };
    const salesman = `a${randomUUID().slice(1)}`;
    await createRole({ ...role, label: 'R29原业务员', memberId: salesman, account: `test.rh.r29.sales.${tag}@demo.local` });
    const label = 'R29锁前跟进人';
    const token = await createRole({ ...role, label, account: `test.rh.r29.${tag}@demo.local` });
    const row = await createReserveHousing(adminToken, { salesmanMemberId: salesman });
    const actor = roleMemberIds[label];
    const setFollower = (followerMemberId: string) => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.update({ where: { id: row.id }, data: { followerMemberId } }));
    await setFollower(actor);
    const candidates = await readLegacyHousingCandidates([row.id]);
    expect(candidates).toMatchObject([{ plateType: 'PRIVATE', salesmanMemberId: salesman, followerMemberId: actor }]);
    await setFollower(DEMO_IDS.memberAlphaAdmin);
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id], newSalesmanMemberId: roleMemberIds['R2财务'],
      filters: { salesmanMemberId: salesman.toUpperCase() },
    };
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);
    body.operationId = await copyLegacyHousingReceipt(body.operationId, candidates);
    await narrowHousingVisibility(actor);
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const denied = await req('POST', endpoint, { token, body });
      expect(denied.status).toBe(403);
      expect(JSON.stringify(denied.json)).not.toContain(row.id);
      expect(JSON.stringify(denied.json)).not.toContain('updatedIds');
    }
  });

  it('R30 本店公盘未筛盘型，承接人只改备注后原 SELF 员工仍能核验和重放', async () => {
    const label = 'R30公盘移交';
    const token = await createRole({
      label, account: `test.rh.r30.${tag}@demo.local`, dataRange: 'SELF',
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
    });
    const row = await createReserveHousing(adminToken, { plateType: 'PUBLIC' });
    const candidates = await readLegacyHousingCandidates([row.id]);
    expect(candidates).toMatchObject([{
      plateType: 'PUBLIC', salesmanMemberId: DEMO_IDS.memberAlphaAdmin, followerMemberId: DEMO_IDS.memberAlphaAdmin,
    }]);
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id], newSalesmanMemberId: roleMemberIds['R2财务'],
    };
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);
    body.operationId = await copyLegacyHousingReceipt(body.operationId, candidates);
    const edited = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: r2FinanceToken, body: { followUpNote: '测试-勿用 承接人只改公盘备注' },
    });
    expect(edited.status).toBe(200);
    const receipt = await req('POST', url + '/receipt?includeResult=true', { token, body });
    expect(receipt.status).toBe(200);
    expect(receipt.json.data).toEqual({ confirmed: true, updatedCount: 1, updatedIds: [row.id] });
    const replay = await req('POST', url, { token, body });
    expect(replay.status).toBe(200);
    expect(replay.json.data).toEqual(first.json.data);
  });

  it('R32 SELF 私盘单条实际命中时，兼任录入人的原跟进人仍可核验和重放', async () => {
    const label = 'R32录入人兼跟进人';
    const token = await createRole({
      label, account: `test.rh.r32.${tag}@demo.local`, dataRange: 'SELF',
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
    });
    const actorId = roleMemberIds[label];
    const oldSalesmanMemberId = DEMO_IDS.memberAlphaAdmin;
    const newSalesmanMemberId = roleMemberIds['R2财务'];
    const row = await createReserveHousing(adminToken);
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.update({
      where: { id: row.id },
      data: { creatorMemberId: actorId, salesmanMemberId: oldSalesmanMemberId, followerMemberId: actorId },
    }));
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id],
      oldSalesmanMemberId, newSalesmanMemberId, filters: { plateType: 'PRIVATE' },
    };
    const candidates = await readLegacyHousingCandidates(body.ids);
    expect(candidates).toMatchObject([{
      plateType: 'PRIVATE', salesmanMemberId: oldSalesmanMemberId, followerMemberId: actorId,
    }]);
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);
    body.operationId = await copyLegacyHousingReceipt(body.operationId, candidates);
    const edited = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: r2FinanceToken, body: { followUpNote: '测试-勿用 承接人只改备注' },
    });
    expect(edited.status).toBe(200);
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const allowed = await req('POST', endpoint, { token, body });
      expect(allowed.status).toBe(200);
      expect(allowed.json.data.updatedCount).toBe(1);
      expect(allowed.json.data.updatedIds).toEqual([row.id]);
    }
  });

  it('R33 完整电话筛选与原报价同样用于核验旧回执，不误拒原跟进人', async () => {
    const label = 'R33完整电话';
    const token = await createRole({
      label, account: `test.rh.r33.${tag}@demo.local`, dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: true, viewHousePhone: true },
      corePermissions: { WHOLE: CORE_ALL_VISIBLE, JOINT: CORE_PARTIAL_PRICE, CENTRALIZED: CORE_PARTIAL_PRICE },
    });
    const actorId = roleMemberIds[label];
    const oldSalesmanMemberId = DEMO_IDS.memberAlphaAdmin;
    const row = await createReserveHousing(adminToken, {
      businessType: 'JOINT', expectedPrice: '1800.00', ownerPhone: '13800000000',
    });
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.update({
      where: { id: row.id }, data: { salesmanMemberId: oldSalesmanMemberId, followerMemberId: actorId },
    }));
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id],
      oldSalesmanMemberId, newSalesmanMemberId: roleMemberIds['R2财务'],
      filters: { businessType: 'JOINT', priceMax: '2000', ownerPhone: '13800000000' },
    };
    const candidates = await readLegacyHousingCandidates(body.ids);
    expect(candidates).toMatchObject([{
      plateType: 'PRIVATE', salesmanMemberId: oldSalesmanMemberId, followerMemberId: actorId,
    }]);
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);
    body.operationId = await copyLegacyHousingReceipt(body.operationId, candidates);
    const edited = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: r2FinanceToken, body: { followUpNote: '测试-勿用 承接人只改备注' },
    });
    expect(edited.status).toBe(200);
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const allowed = await req('POST', endpoint, { token, body });
      expect(allowed.status).toBe(200);
      expect(allowed.json.data.updatedCount).toBe(1);
      expect(allowed.json.data.updatedIds).toEqual([row.id]);
    }
  });

  it('R34 本店私盘旧回执按原业态核验报价，不要求该归属在所有业态都能看价', async () => {
    const label = 'R34业态报价';
    const token = await createRole({
      label, account: `test.rh.r34.${tag}@demo.local`, dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: true },
      corePermissions: { WHOLE: CORE_ALL_VISIBLE, JOINT: CORE_PARTIAL_PRICE, CENTRALIZED: CORE_PARTIAL_PRICE },
    });
    const row = await createReserveHousing(adminToken, { businessType: 'WHOLE', expectedPrice: '1800.00' });
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id],
      newSalesmanMemberId: roleMemberIds['R2财务'],
      filters: { storeId: DEMO_IDS.storePudong, plateType: 'PRIVATE', priceMax: '2000' },
    };
    const candidates = await readLegacyHousingCandidates(body.ids);
    expect(candidates).toMatchObject([{ plateType: 'PRIVATE' }]);
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);
    body.operationId = await copyLegacyHousingReceipt(body.operationId, candidates);
    const edited = await req('PATCH', `/api/v1/crm/reserve-housings/${row.id}`, {
      token: r2FinanceToken, body: { followUpNote: '测试-勿用 承接人只改备注' },
    });
    expect(edited.status).toBe(200);
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const allowed = await req('POST', endpoint, { token, body });
      expect(allowed.status).toBe(200);
      expect(allowed.json.data.updatedCount).toBe(1);
      expect(allowed.json.data.updatedIds).toEqual([row.id]);
    }
  });

  it.each(['position', 'batch-scope'] as const)('R31 经 %s 收窄后仅有报价命中证据的旧回执返回 403', async (scopePath) => {
    const label = `R31-${scopePath}`;
    const role = {
      dataRange: 'STORE' as const,
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'], fieldMaskingConfig: { viewHouseJoePrice: true },
      corePermissions: {
        WHOLE: CORE_ALL_VISIBLE, JOINT: { ...CORE_PARTIAL_PRICE, salesmanSelfBypass: false }, CENTRALIZED: CORE_ALL_VISIBLE,
      },
    };
    const token = await createRole({ ...role, label, account: `test.rh.r31.${scopePath}.${tag}@demo.local` });
    const hit = await createReserveHousing(adminToken, { businessType: 'JOINT', expectedPrice: '1800.00' });
    const skipped = await createReserveHousing(adminToken, { businessType: 'JOINT', expectedPrice: '3800.00' });
    const ids = [hit.id, skipped.id];
    const actor = roleMemberIds[label];
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.updateMany({
      where: { id: { in: ids } }, data: { followerMemberId: actor },
    }));
    const candidates = await readLegacyHousingCandidates(ids);
    expect(candidates).toHaveLength(2);
    expect(candidates.every((row) => row.plateType === 'PRIVATE' && row.followerMemberId === actor)).toBe(true);
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids, newSalesmanMemberId: roleMemberIds['R2财务'],
      filters: { businessType: 'JOINT', priceMax: '2000' },
    };
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([hit.id]);
    body.operationId = await copyLegacyHousingReceipt(body.operationId, candidates, { dropFieldPolicyHash: true });
    const positionId = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      (await tx.companyMember.findUniqueOrThrow({ where: { id: actor } })).positionId!,
    );
    const positionUrl = `/api/v1/rbac/positions/${positionId}`;
    const originalPosition = await req('GET', positionUrl, { token: adminToken });
    expect(originalPosition.status).toBe(200);
    if (scopePath === 'position') {
      const narrowed = await req('PUT', positionUrl, {
        token: adminToken,
        body: { ...originalPosition.json.data, visibleRangePolicy: { ...EMPTY_VISIBLE_RANGE, primaryScopeMode: 'SELF_RELATED' } },
      });
      expect(narrowed.status).toBe(200);
    } else {
      const source = await req('POST', '/api/v1/rbac/positions', {
        token: adminToken,
        body: {
          ...role, roleCode: `QFT-RH-R31-source-${tag}`, roleName: `测试-勿用 储备房源-R31授权源-${tag}`,
          visibleRangePolicy: { ...EMPTY_VISIBLE_RANGE, primaryScopeMode: 'SELF_RELATED' },
        },
      });
      expect(source.status).toBe(201);
      const sourceId = source.json.data.id as string;
      createdPositionIds.push(sourceId);
      const narrowed = await req('POST', `/api/v1/rbac/positions/${sourceId}/batch-scope`, {
        token: adminToken, body: { targetPositionIds: [positionId] },
      });
      expect(narrowed.status).toBe(200);
      expect(narrowed.json.data.updatedCount).toBe(1);
    }
    const updatedPosition = await req('GET', positionUrl, { token: adminToken });
    expect(updatedPosition.status).toBe(200);
    expect(updatedPosition.json.data.visibleRangePolicy.primaryScopeMode).toBe('SELF_RELATED');
    expect(updatedPosition.json.data.corePermissions).toEqual(originalPosition.json.data.corePermissions);
    // 缺字段规则指纹的存量回执不能按当前报价规则补证，两个入口仍须失败关闭。
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const denied = await req('POST', endpoint, { token, body });
      expect(denied.status).toBe(403);
      expect(JSON.stringify(denied.json)).not.toContain(hit.id);
      expect(JSON.stringify(denied.json)).not.toContain(skipped.id);
      expect(JSON.stringify(denied.json)).not.toContain('updatedIds');
    }
  });

  it.each(['position', 'batch-scope'] as const)(
    '正式收窄可见范围后，移交当时已记录字段规则指纹的回执仍放行两个入口（%s）',
    async (scopePath) => {
      const label = `R31-evidence-${scopePath}`;
      const role = {
        dataRange: 'STORE' as const,
        storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong,
        authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'], fieldMaskingConfig: { viewHouseJoePrice: true },
        corePermissions: {
          WHOLE: CORE_ALL_VISIBLE, JOINT: { ...CORE_PARTIAL_PRICE, salesmanSelfBypass: false }, CENTRALIZED: CORE_ALL_VISIBLE,
        },
      };
      const token = await createRole({ ...role, label, account: `test.rh.r31.evidence.${scopePath}.${tag}@demo.local` });
      const hit = await createReserveHousing(adminToken, { businessType: 'JOINT', expectedPrice: '1800.00' });
      const skipped = await createReserveHousing(adminToken, { businessType: 'JOINT', expectedPrice: '3800.00' });
      const ids = [hit.id, skipped.id];
      const actor = roleMemberIds[label];
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.updateMany({
        where: { id: { in: ids } }, data: { followerMemberId: actor },
      }));
      const candidates = await readLegacyHousingCandidates(ids);
      expect(candidates).toHaveLength(2);
      expect(candidates.every((row) => row.plateType === 'PRIVATE' && row.followerMemberId === actor)).toBe(true);
      const url = '/api/v1/crm/reserve-housings/batch-salesman';
      const body = {
        targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids, newSalesmanMemberId: roleMemberIds['R2财务'],
        filters: { businessType: 'JOINT', priceMax: '2000' },
      };
      const first = await req('POST', url, { token, body });
      expect(first.status).toBe(200);
      expect(first.json.data.updatedIds).toEqual([hit.id]);
      // 保留字段规则指纹，只移除 filterScopeRecords 以核验“移交当时字段规则”独立证据路径。
      body.operationId = await copyLegacyHousingReceipt(body.operationId, candidates);
      const positionId = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
        (await tx.companyMember.findUniqueOrThrow({ where: { id: actor } })).positionId!,
      );
      const positionUrl = `/api/v1/rbac/positions/${positionId}`;
      const originalPosition = await req('GET', positionUrl, { token: adminToken });
      expect(originalPosition.status).toBe(200);
      if (scopePath === 'position') {
        const narrowed = await req('PUT', positionUrl, {
          token: adminToken,
          body: { ...originalPosition.json.data, visibleRangePolicy: { ...EMPTY_VISIBLE_RANGE, primaryScopeMode: 'SELF_RELATED' } },
        });
        expect(narrowed.status).toBe(200);
      } else {
        const source = await req('POST', '/api/v1/rbac/positions', {
          token: adminToken,
          body: {
            ...role, roleCode: `QFT-RH-R31-evidence-source-${tag}-${scopePath}`,
            roleName: `测试-勿用 储备房源-R31证据源-${tag}-${scopePath}`,
            visibleRangePolicy: { ...EMPTY_VISIBLE_RANGE, primaryScopeMode: 'SELF_RELATED' },
          },
        });
        expect(source.status).toBe(201);
        const sourceId = source.json.data.id as string;
        createdPositionIds.push(sourceId);
        const narrowed = await req('POST', `/api/v1/rbac/positions/${sourceId}/batch-scope`, {
          token: adminToken, body: { targetPositionIds: [positionId] },
        });
        expect(narrowed.status).toBe(200);
        expect(narrowed.json.data.updatedCount).toBe(1);
      }
      const updatedPosition = await req('GET', positionUrl, { token: adminToken });
      expect(updatedPosition.status).toBe(200);
      expect(updatedPosition.json.data.visibleRangePolicy.primaryScopeMode).toBe('SELF_RELATED');
      expect(updatedPosition.json.data.corePermissions).toEqual(originalPosition.json.data.corePermissions);
      for (const endpoint of [url + '/receipt?includeResult=true', url]) {
        const allowed = await req('POST', endpoint, { token, body });
        expect(allowed.status).toBe(200);
        expect(allowed.json.data.updatedCount).toBe(1);
        expect(allowed.json.data.updatedIds).toEqual([hit.id]);
        expect(JSON.stringify(allowed.json).includes(skipped.id)).toBe(false);
      }
    },
  );

  it('并发收窄可见范围和报价权限后，早于回执的职位时间戳不能让两个入口泄露他人私盘', async () => {
    const label = '并发收窄回执';
    const token = await createRole({
      label, account: `test.rh.concurrent-receipt.${tag}@demo.local`, dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'], fieldMaskingConfig: { viewHouseJoePrice: true },
    });
    const row = await createReserveHousing(adminToken, { businessType: 'JOINT', expectedPrice: '1800.00' });
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id],
      newSalesmanMemberId: roleMemberIds['R2财务'], filters: { businessType: 'JOINT', priceMax: '2000' },
    };
    const candidates = await readLegacyHousingCandidates(body.ids);
    expect(candidates).toMatchObject([{
      plateType: 'PRIVATE', salesmanMemberId: DEMO_IDS.memberAlphaAdmin, followerMemberId: DEMO_IDS.memberAlphaAdmin,
    }]);

    const { operationId, updatedAt } = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const member = await tx.companyMember.findUniqueOrThrow({ where: { id: roleMemberIds[label] } });
      const { updatedAt } = await tx.positionRole.update({
        where: { id: member.positionId! },
        data: {
          corePermissions: {
            WHOLE: CORE_ALL_VISIBLE, JOINT: { ...CORE_PARTIAL_PRICE, salesmanSelfBypass: false }, CENTRALIZED: CORE_ALL_VISIBLE,
          },
        },
      });
      await tx.visibleRangePolicy.update({ where: { positionId: member.positionId! }, data: { primaryScopeMode: 'SELF_RELATED' } });

      // 权限事务尚未提交，移交用旧权限写入。触发器已把新职位的 updatedAt 设为该事务的开始时间。
      const first = await req('POST', url, { token, body });
      expect(first.status).toBe(200);
      expect(first.json.data.updatedIds).toEqual([row.id]);
      return { operationId: await copyLegacyHousingReceipt(body.operationId, candidates), updatedAt };
    });
    const legacy = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financialAuditLog.findFirstOrThrow({ where: { afterState: { path: ['operationId'], equals: operationId } } }),
    );
    expect(updatedAt.getTime()).toBeLessThan(legacy.createdAt.getTime());
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const denied = await req('POST', endpoint, { token, body: { ...body, operationId } });
      expect(denied.status).toBe(403);
      expect(JSON.stringify(denied.json)).not.toContain(row.id);
      expect(JSON.stringify(denied.json)).not.toContain('updatedIds');
    }
  });

  it('回放通过守卫后编辑职位，两个入口不能组合旧行范围和新合租报价权限', async () => {
    const label = '回放职位换版';
    const token = await createRole({
      label, account: `test.rh.replay-position.${tag}@demo.local`, dataRange: 'STORE',
      storeId: DEMO_IDS.storePudong, departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'], fieldMaskingConfig: { viewHouseJoePrice: true },
    });
    const actor = roleMemberIds[label];
    const row = await createReserveHousing(adminToken, { businessType: 'JOINT', expectedPrice: '1800.00' });
    const ids = [row.id];
    const candidates = await readLegacyHousingCandidates(ids);
    expect(candidates).toMatchObject([{
      plateType: 'PRIVATE', salesmanMemberId: DEMO_IDS.memberAlphaAdmin, followerMemberId: DEMO_IDS.memberAlphaAdmin,
    }]);
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids,
      newSalesmanMemberId: roleMemberIds['R2财务'], filters: { businessType: 'JOINT', priceMax: '2000' },
    };
    const first = await req('POST', url, { token, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual(ids);
    const legacyWithCandidates = { ...body, operationId: await copyLegacyHousingReceipt(body.operationId, candidates) };
    const legacyWithoutCandidates = { ...body, operationId: await copyLegacyHousingReceipt(body.operationId) };
    const positionId = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      (await tx.companyMember.findUniqueOrThrow({ where: { id: actor } })).positionId,
    );
    const positionUrl = `/api/v1/rbac/positions/${positionId}`;
    const originalPosition = await req('GET', positionUrl, { token: adminToken });
    expect(originalPosition.status).toBe(200);

    const editPosition = async (primaryScopeMode: 'ALL' | 'SELF_RELATED', joint: typeof CORE_ALL_VISIBLE) => {
      const edited = await req('PUT', positionUrl, {
        token: adminToken,
        body: {
          ...originalPosition.json.data,
          visibleRangePolicy: { ...EMPTY_VISIBLE_RANGE, primaryScopeMode },
          corePermissions: { WHOLE: CORE_ALL_VISIBLE, JOINT: joint, CENTRALIZED: CORE_ALL_VISIBLE },
        },
      });
      expect(edited.status).toBe(200);
    };
    const crm = app.get(CrmService);
    const batchTransfer = crm.batchTransferReserveSalesman.bind(crm);
    for (const receiptBody of [legacyWithCandidates, legacyWithoutCandidates, body]) {
      for (const endpoint of [url + '/receipt?includeResult=true', url]) {
        await editPosition('ALL', { ...CORE_PARTIAL_PRICE, salesmanSelfBypass: false, butlerSelfBypass: false });
        const assertDenied = async () => {
          const result = await req('POST', endpoint, { token, body: receiptBody });
          expect(result.status).toBe(403);
          expect(JSON.stringify(result.json)).not.toContain(row.id);
          expect(JSON.stringify(result.json)).not.toContain('updatedIds');
        };
        await assertDenied();
        const editAfterGuard = vi.spyOn(crm, 'batchTransferReserveSalesman').mockImplementationOnce(async (...args) => {
          expect(args[0].memberId).toBe(actor);
          expect(args[0].visibleRangePolicy.primaryScopeMode).toBe('ALL');
          await editPosition('SELF_RELATED', CORE_ALL_VISIBLE);
          return batchTransfer(...args);
        });
        try {
          await assertDenied();
          expect(editAfterGuard).toHaveBeenCalledTimes(1);
        } finally {
          editAfterGuard.mockRestore();
        }
        await assertDenied();
      }
    }
  });

  it('旧回执不能用现任 SELF 岗位补作移交前的原跟进人', async () => {
    const role = {
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
    };
    await createRole({
      ...role,
      label: 'R19旧自有岗位',
      account: 'test.rh.r19.' + tag + '@demo.local',
      dataRange: 'SELF',
    });
    const account = 'test.rh.r20.' + tag + '@demo.local';
    const storeToken = await createRole({ ...role, label: 'R20原店级', account, dataRange: 'STORE' });
    const row = await createReserveHousing(adminToken);
    const body = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id],
      newSalesmanMemberId: roleMemberIds['R2财务'],
    };
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const first = await req('POST', url, { token: storeToken, body });
    expect(first.status).toBe(200);
    expect(first.json.data.updatedIds).toEqual([row.id]);

    const legacyBody = { ...body, operationId: randomUUID() };
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const receipt = await tx.financialAuditLog.findFirstOrThrow({
        where: { afterState: { path: ['operationId'], equals: body.operationId } },
      });
      const oldReceipt = { ...(receipt.afterState as Prisma.JsonObject) };
      delete oldReceipt.workScope;
      delete oldReceipt.scopeRecords;
      delete oldReceipt.filterScopeRecords;
      await tx.financialAuditLog.create({
        data: {
          companyId: receipt.companyId,
          entityType: receipt.entityType,
          entityId: receipt.entityId,
          actionCode: receipt.actionCode,
          actorMemberId: receipt.actorMemberId,
          afterState: { ...oldReceipt, operationId: legacyBody.operationId },
        },
      });
      await tx.reserveHousing.update({
        where: { id: row.id },
        data: { salesmanMemberId: body.newSalesmanMemberId, followerMemberId: body.newSalesmanMemberId },
      });
    });
    const oldReceipt = await req('POST', url + '/receipt?includeResult=true', { token: storeToken, body: legacyBody });
    expect(oldReceipt.json.data.updatedIds).toEqual([row.id]);
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const selfMember = await tx.companyMember.findUniqueOrThrow({ where: { id: roleMemberIds['R19旧自有岗位'] } });
      await tx.companyMember.update({
        where: { id: roleMemberIds['R20原店级'] },
        data: { positionId: selfMember.positionId },
      });
    });
    const selfToken = await login(account, DEMO_IDS.companyAlpha);
    for (const endpoint of [url + '/receipt?includeResult=true', url]) {
      const result = await req('POST', endpoint, { token: selfToken, body: legacyBody });
      expect(result.status).toBe(403);
      expect(JSON.stringify(result.json)).not.toContain(row.id);
      expect(JSON.stringify(result.json)).not.toContain('updatedIds');
    }
  });

  it('等待批量行锁时一条房源失权，已提交的同批结果仍可核验和重放', async () => {
    const token = await createRole({
      label: 'R17部分回执',
      account: 'test.rh.r17.' + tag + '@demo.local',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'SELF',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
    });
    const actor = roleMemberIds['R17部分回执'];
    const moved = await createReserveHousing(adminToken);
    const stays = await createReserveHousing(adminToken);
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.updateMany({
      where: { id: { in: [moved.id, stays.id] } },
      data: { followerMemberId: actor },
    }));
    let releaseLock!: () => void;
    let lockReady!: (pid: number) => void;
    const release = new Promise<void>((resolve) => { releaseLock = resolve; });
    const locked = new Promise<number>((resolve) => { lockReady = resolve; });
    const holder = prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.$queryRaw`SELECT id FROM reserve_housings WHERE id = ${moved.id}::uuid FOR UPDATE`;
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      lockReady(pid);
      await release;
      await tx.reserveHousing.update({
        where: { id: moved.id }, data: { followerMemberId: DEMO_IDS.memberAlphaAdmin },
      });
    });
    const lockerPid = await Promise.race([locked, holder.then(() => { throw new Error('未取得并发行锁'); })]);
    const url = '/api/v1/crm/reserve-housings/batch-salesman';
    const body = {
      operationId: randomUUID(), targetType: 'RESERVE_HOUSING', ids: [moved.id, stays.id],
      newSalesmanMemberId: roleMemberIds['R2财务'],
    };
    const writing = req('POST', url, { token, body });
    let waitingOnLock = false;
    try {
      const deadline = Date.now() + 2000;
      while (!waitingOnLock && Date.now() < deadline) {
        const [{ waiting }] = await prisma.runtime.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE ${lockerPid}::int = ANY(pg_blocking_pids(pid))
          ) AS waiting
        `;
        waitingOnLock = waiting;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      releaseLock();
    }
    await holder;
    const response = await writing;
    expect(waitingOnLock).toBe(true);
    expect(response.status, JSON.stringify(response.json)).toBe(200);
    expect(response.json.data.updatedIds).toEqual([stays.id]);
    const receipt = await req('POST', url + '/receipt?includeResult=true', { token, body });
    expect(receipt.status).toBe(200);
    expect(receipt.json.data).toEqual({ confirmed: true, updatedCount: 1, updatedIds: [stays.id] });
    const replay = await req('POST', url, { token, body });
    expect(replay.status).toBe(200);
    expect(replay.json.data).toEqual(response.json.data);
    const unchanged = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: moved.id } }),
    );
    expect(unchanged.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
  });

  it('候选核验单独限制批量权限、写范围与原报价筛选', async () => {
    const row = await createReserveHousing(adminToken, { expectedPrice: '1800.00' });
    const summary = '/api/v1/crm/reserve-housings/filter-summary';
    const body = { ids: [row.id], filters: { priceMax: '2000' } };
    const viewOnly = await req('GET', summary, { token: r6NoAmountToken });
    expect(viewOnly.status).toBe(200);
    const noBatch = await req('POST', summary, { token: r6NoAmountToken, body });
    expect(noBatch.status).toBe(403);

    const batchToken = await createRole({
      label: 'R16候选无价',
      account: 'test.rh.r16.' + tag + '@demo.local',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['lease:housing:view', 'reserve_housing_batch_saleman'],
      fieldMaskingConfig: { viewHouseJoePrice: false },
    });
    const ordinary = await req('POST', summary, { token: batchToken, body: { ids: [row.id] } });
    expect(ordinary.status).toBe(200);
    expect(ordinary.json.data.items).toEqual([{ id: row.id }]);
    const noPrice = await req('POST', summary, { token: batchToken, body });
    expect(noPrice.status).toBe(200);
    expect(noPrice.json.data.items).toEqual([]);
    const authorized = await req('POST', summary, { token: adminToken, body });
    expect(authorized.status).toBe(200);
    expect(authorized.json.data.items).toEqual([{ id: row.id }]);

    const transferOnly = await createRole({
      label: 'R18改派无查看',
      account: 'test.rh.r18.' + tag + '@demo.local',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['reserve_housing_batch_saleman'],
    });
    const transferUrl = '/api/v1/crm/reserve-housings/batch-salesman';
    const transferBody = {
      targetType: 'RESERVE_HOUSING', operationId: randomUUID(), ids: [row.id],
      newSalesmanMemberId: roleMemberIds['R2财务'],
    };
    const denied = await req('POST', transferUrl, { token: transferOnly, body: transferBody });
    expect(denied.status).toBe(403);
    const deniedReceipt = await req('POST', transferUrl + '/receipt', { token: transferOnly, body: transferBody });
    expect(deniedReceipt.status).toBe(403);
    const auditCount = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.financialAuditLog.count({
      where: { afterState: { path: ['operationId'], equals: transferBody.operationId } },
    }));
    expect(auditCount).toBe(0);
    const unchanged = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveHousing.findUniqueOrThrow({ where: { id: row.id } }),
    );
    expect(unchanged.salesmanMemberId).not.toBe(transferBody.newSalesmanMemberId);
  });

  it('同名物业按 propertyCommunityId 隔离跨城选项，旧房源未绑定时阻止按筛选移交且拒绝非法户型', async () => {
    const sharedCommunityName = `金阳同名物业-${tag}`;
    const uniqueLayoutAddr = `户型严格校验-${tag}`;
    const hzStoreId = randomUUID();
    const commShAId = randomUUID();
    const commShBId = randomUUID();
    const commHzId = randomUUID();

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.storeFront.create({
        data: {
          id: hzStoreId,
          companyId: DEMO_IDS.companyAlpha,
          cityId: DEMO_IDS.cityHangzhou,
          storeCode: `HZ-${tag}`.slice(0, 24),
          storeName: `测试-勿用 杭州店-${tag}`,
        },
      });
      await tx.propertyCommunity.createMany({
        data: [
          {
            id: commShAId,
            companyId: DEMO_IDS.companyAlpha,
            cityId: DEMO_IDS.cityShanghai,
            communityName: sharedCommunityName,
            address: `上海一号院-${tag}`,
          },
          {
            id: commShBId,
            companyId: DEMO_IDS.companyAlpha,
            cityId: DEMO_IDS.cityShanghai,
            communityName: sharedCommunityName,
            address: `上海二号院-${tag}`,
          },
          {
            id: commHzId,
            companyId: DEMO_IDS.companyAlpha,
            cityId: DEMO_IDS.cityHangzhou,
            communityName: sharedCommunityName,
            address: `杭州一号院-${tag}`,
          },
        ],
      });
    });

    try {
      const legacyUnboundRows = await Promise.all([
        createReserveHousing(adminToken, { propertyAddress: uniqueLayoutAddr }),
        createReserveHousing(adminToken, { propertyAddress: uniqueLayoutAddr }),
      ]);
      const unboundIds = legacyUnboundRows.map(({ id }) => id);
      const missingDirectory = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: {
          operationId: randomUUID(), targetType: 'RESERVE_HOUSING', ids: unboundIds,
          newSalesmanMemberId: roleMemberIds['R2财务'], filters: { propertyAddress: uniqueLayoutAddr },
        },
      });
      expect(missingDirectory.status).toBe(400);
      const unboundAfter = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.count({ where: { id: { in: unboundIds }, salesmanMemberId: DEMO_IDS.memberAlphaAdmin } }),
      );
      expect(unboundAfter).toBe(2);

      const layoutCommunity = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.propertyCommunity.create({
        data: {
          companyId: DEMO_IDS.companyAlpha, cityId: DEMO_IDS.cityShanghai,
          communityName: uniqueLayoutAddr, address: uniqueLayoutAddr,
        },
      }));
      createdPropertyCommunityIds.push(layoutCommunity.id);

      const wrongCity = await req('POST', '/api/v1/crm/reserve-housings', {
        token: adminToken,
        body: {
          storeId: DEMO_IDS.storePudong,
          businessType: 'WHOLE',
          propertyAddress: sharedCommunityName,
          propertyCommunityId: commHzId,
        },
      });
      expect(wrongCity.status).toBe(400);
      const shRow = await createReserveHousing(adminToken, {
        storeId: DEMO_IDS.storePudong,
        propertyAddress: sharedCommunityName,
        propertyCommunityId: commShAId,
      });
      const hzRow = await createReserveHousing(adminToken, {
        storeId: hzStoreId,
        propertyAddress: sharedCommunityName,
        propertyCommunityId: commHzId,
      });

      // 传 Hangzhou 唯一物业 ID：列表与批量移交均只命中杭州物业下的房源，不波及上海同名房源。
      const hzList = await req(
        'GET',
        `/api/v1/crm/reserve-housings?propertyCommunityId=${commHzId}&propertyAddress=${encodeURIComponent(sharedCommunityName)}&pageSize=100`,
        { token: adminToken },
      );
      expect(hzList.status).toBe(200);
      const hzListIds = (hzList.json.data as Array<{ id: string }>).map((item) => item.id);
      expect(hzListIds).toEqual([hzRow.id]);

      const transferHz = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: {
          operationId: randomUUID(),
          targetType: 'RESERVE_HOUSING',
          ids: [shRow.id, hzRow.id],
          newSalesmanMemberId: roleMemberIds['R2财务'],
          filters: {
            propertyCommunityId: commHzId,
            propertyAddress: sharedCommunityName,
          },
        },
      });
      expect(transferHz.status).toBe(200);
      expect(transferHz.json.data.updatedIds).toEqual([hzRow.id]);

      // 旧客户端可录入文本，但这条未绑定的同名房源不能参与按物业移交。
      await createReserveHousing(adminToken, {
        storeId: DEMO_IDS.storePudong,
        propertyAddress: sharedCommunityName,
      });
      const blockedShTransfer = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: {
          operationId: randomUUID(),
          targetType: 'RESERVE_HOUSING',
          ids: [shRow.id],
          newSalesmanMemberId: roleMemberIds['R2财务'],
          filters: {
            propertyCommunityId: commShAId,
            propertyAddress: sharedCommunityName,
          },
        },
      });
      expect(blockedShTransfer.status).toBe(400);

      const blockedRawNameTransfer = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: {
          operationId: randomUUID(),
          targetType: 'RESERVE_HOUSING',
          ids: [shRow.id],
          newSalesmanMemberId: roleMemberIds['R2财务'],
          filters: { propertyAddress: sharedCommunityName },
        },
      });
      expect(blockedRawNameTransfer.status).toBe(400);

      const shAfterBlocked = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id: shRow.id } }),
      );
      expect(shAfterBlocked.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

      // 不按同名筛选，直接按勾选 ID 提交可正常移交。
      const directById = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: {
          operationId: randomUUID(),
          targetType: 'RESERVE_HOUSING',
          ids: [shRow.id],
          newSalesmanMemberId: roleMemberIds['R2财务'],
        },
      });
      expect(directById.status).toBe(200);
      expect(directById.json.data.updatedIds).toEqual([shRow.id]);

      // 第 5 条：不可执行的 layout 条件（如 2室1厅1卫）必须在更新前直接 400 拒绝，绝不静默放行批内其他户型。
      const row211 = await createReserveHousing(adminToken, {
        storeId: DEMO_IDS.storePudong,
        propertyAddress: uniqueLayoutAddr,
        propertyCommunityId: layoutCommunity.id,
        layoutRooms: 2,
        layoutHalls: 1,
        layoutBaths: 1,
      });
      const row32 = await createReserveHousing(adminToken, {
        storeId: DEMO_IDS.storePudong,
        propertyAddress: uniqueLayoutAddr,
        propertyCommunityId: layoutCommunity.id,
        layoutRooms: 3,
        layoutHalls: 2,
      });

      const invalidLayoutTransfer = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: {
          operationId: randomUUID(),
          targetType: 'RESERVE_HOUSING',
          ids: [row211.id, row32.id],
          newSalesmanMemberId: roleMemberIds['R2财务'],
          filters: { propertyAddress: uniqueLayoutAddr, layout: '2室1厅1卫' },
        },
      });
      expect(invalidLayoutTransfer.status).toBe(400);
      const missingLayout = await createReserveHousing(adminToken, {
        propertyAddress: uniqueLayoutAddr, propertyCommunityId: layoutCommunity.id,
      });
      const outOfRangeLayoutTransfer = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: {
          operationId: randomUUID(),
          targetType: 'RESERVE_HOUSING',
          ids: [missingLayout.id],
          newSalesmanMemberId: roleMemberIds['R2财务'],
          filters: { propertyAddress: uniqueLayoutAddr, layout: `${'9'.repeat(400)}室1厅` },
        },
      });
      expect(outOfRangeLayoutTransfer.status).toBe(400);
      const afterOversizedLayout = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id: missingLayout.id } }),
      );
      expect(afterOversizedLayout.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

      const afterInvalidLayout = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.findMany({ where: { id: { in: [row211.id, row32.id] } } }),
      );
      expect(afterInvalidLayout.every((row) => row.salesmanMemberId === DEMO_IDS.memberAlphaAdmin)).toBe(true);

      const validLayoutTransfer = await req('POST', '/api/v1/crm/reserve-housings/batch-salesman', {
        token: adminToken,
        body: {
          operationId: randomUUID(),
          targetType: 'RESERVE_HOUSING',
          ids: [row211.id, row32.id],
          newSalesmanMemberId: roleMemberIds['R2财务'],
          filters: { propertyAddress: uniqueLayoutAddr, layout: '2室1厅' },
        },
      });
      expect(validLayoutTransfer.status).toBe(200);
      expect(validLayoutTransfer.json.data.updatedIds).toEqual([row211.id]);
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.reserveHousing.deleteMany({ where: { storeId: hzStoreId } });
        await tx.propertyCommunity.deleteMany({ where: { id: { in: [commShAId, commShBId, commHzId] } } });
        await tx.storeFront.deleteMany({ where: { id: hzStoreId } });
      });
    }
  });

  it('转正式房源与发起审批在同一事务内锁定并复核储备行，并发移交/双转正/删除不产生孤儿或超扣配额', async () => {
    const selfConvertToken = await createRole({
      label: 'R4并发转房',
      account: `test.rh.conv.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'SELF',
      authCodes: ['lease:housing:view', 'lease:housing:write'],
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });

    const createdHousingIdsLocal: string[] = [];
    const boundCommunityId = 'abababab-0005-4000-8000-' + randomUUID().slice(-12);
    const quotaBefore = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: DEMO_IDS.companyAlpha, quotaType: 'ROOM_COUNT' } },
      }),
    );
    let ledgerUsedRestoreDelta = 0;

    try {
      // 7a: 锁期间已移交 -> 原录入人转正必须返回 403，且不生成正式房源、不扣配额、不软删。
      const rowMove = await createReserveHousing(selfConvertToken, {
        storeId: DEMO_IDS.storePudong,
        propertyAddress: `测试-勿用 并发移交转正-${tag}`,
      });
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.update({ where: { id: rowMove.id }, data: { auditStatus: 'APPROVED' } }),
      );

      let releaseHandoffTx!: () => void;
      const handoffLocked = new Promise<void>((resolve) => {
        const blocker = new Promise<void>((res) => {
          releaseHandoffTx = res;
        });
        void prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "reserve_housings" WHERE "id" = ${rowMove.id}::uuid FOR UPDATE`;
          resolve();
          await blocker;
          await tx.reserveHousing.update({
            where: { id: rowMove.id },
            data: {
              salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
              followerMemberId: DEMO_IDS.memberAlphaAdmin,
            },
          });
        });
      });
      await handoffLocked;

      const concurrentConvertPromise = req('POST', `/api/v1/crm/reserve-housings/${rowMove.id}/convert`, {
        token: selfConvertToken,
        body: {
          communityId: DEMO_IDS.communityAlpha1,
          doorNumber: `CV-M-${tag}`,
          roomNumber: '整套',
          pricingAmount: '3200.00',
          ownerFloorPrice: '2800.00',
        },
      });
      await new Promise((r) => setTimeout(r, 80));
      releaseHandoffTx();
      const moveConvertRes = await concurrentConvertPromise;
      expect(moveConvertRes.status).toBe(403);

      const moveRowAfter = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id: rowMove.id } }),
      );
      expect(moveRowAfter.deletedAt).toBeNull();
      expect(moveRowAfter.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

      // 7b: 并发两次转正同一条已审批储备房源：恰好 1 次成功、1 次失败，配额仅扣减 1 次。
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.propertyCommunity.create({
        data: {
          id: boundCommunityId,
          companyId: DEMO_IDS.companyAlpha,
          cityId: DEMO_IDS.cityShanghai,
          communityName: `测试-勿用 转正大小写物业-${tag}`,
          address: `测试-勿用 转正大小写地址-${tag}`,
        },
      }));
      const rowDouble = await createReserveHousing(adminToken, {
        storeId: DEMO_IDS.storePudong,
        propertyAddress: `测试-勿用 并发双转正-${tag}`,
        propertyCommunityId: boundCommunityId,
      });
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.update({ where: { id: rowDouble.id }, data: { auditStatus: 'APPROVED' } }),
      );
      const wrongProperty = await req('POST', '/api/v1/crm/reserve-housings/' + rowDouble.id + '/convert', {
        token: adminToken,
        body: {
          communityId: DEMO_IDS.communityAlpha2, doorNumber: 'CV-WRONG-' + tag,
          roomNumber: '整套', pricingAmount: '3200.00',
        },
      });
      expect(wrongProperty.status).toBe(409);
      const afterWrongProperty = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => ({
        reserve: await tx.reserveHousing.findUniqueOrThrow({ where: { id: rowDouble.id } }),
        housingCount: await tx.housing.count({ where: { doorNumber: 'CV-WRONG-' + tag } }),
        quota: await tx.tenantQuotaLedger.findUnique({
          where: { companyId_quotaType: { companyId: DEMO_IDS.companyAlpha, quotaType: 'ROOM_COUNT' } },
        }),
      }));
      expect(afterWrongProperty.reserve.deletedAt).toBeNull();
      expect(afterWrongProperty.reserve.propertyCommunityId).toBe(boundCommunityId);
      expect(afterWrongProperty.housingCount).toBe(0);
      expect(afterWrongProperty.quota?.usedAmount).toBe(quotaBefore?.usedAmount);

      const foreignCommunity = await req('POST', `/api/v1/crm/reserve-housings/${rowDouble.id}/convert`, {
        token: adminToken,
        body: {
          communityId: DEMO_IDS.communityBeta1,
          doorNumber: `CV-FOREIGN-${tag}`,
          roomNumber: '整套',
          pricingAmount: '3600.00',
        },
      });
      expect(foreignCommunity.status).toBe(404);
      const stillReserved = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id: rowDouble.id } }),
      );
      expect(stillReserved.deletedAt).toBeNull();

      const [resA, resB] = await Promise.all([
        req('POST', `/api/v1/crm/reserve-housings/${rowDouble.id}/convert`, {
          token: adminToken,
          body: {
            communityId: boundCommunityId.toUpperCase(),
            doorNumber: `CV-A-${tag}`,
            roomNumber: '整套',
            pricingAmount: '3600.00',
            ownerFloorPrice: '3000.00',
          },
        }),
        req('POST', `/api/v1/crm/reserve-housings/${rowDouble.id}/convert`, {
          token: adminToken,
          body: {
            communityId: boundCommunityId.toUpperCase(),
            doorNumber: `CV-B-${tag}`,
            roomNumber: '整套',
            pricingAmount: '3600.00',
            ownerFloorPrice: '3000.00',
          },
        }),
      ]);
      const successes = [resA, resB].filter((r) => r.status === 200);
      const failures = [resA, resB].filter((r) => r.status !== 200);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect([404, 409]).toContain(failures[0]!.status);
      const housingId = successes[0]!.json.data.housingId as string;
      createdHousingIdsLocal.push(housingId);
      const convertedHousing = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.housing.findUniqueOrThrow({ where: { id: housingId } }),
      );
      expect(convertedHousing.communityId).toBe(boundCommunityId);

      if (quotaBefore) {
        ledgerUsedRestoreDelta = 1;
        const quotaAfter = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.tenantQuotaLedger.findUniqueOrThrow({ where: { id: quotaBefore.id } }),
        );
        expect(quotaAfter.usedAmount).toBe(quotaBefore.usedAmount + 1);
      }

      // 7c: 删除事务持锁软删并撤回审批后，并发发起审批不得再插入 PENDING 孤儿审批单。
      const rowDel = await createReserveHousing(adminToken, {
        storeId: DEMO_IDS.storePudong,
        propertyAddress: `测试-勿用 并发删除审批-${tag}`,
      });
      let releaseDeleteTx!: () => void;
      const deleteLocked = new Promise<void>((resolve) => {
        const blocker = new Promise<void>((res) => {
          releaseDeleteTx = res;
        });
        void prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "reserve_housings" WHERE "id" = ${rowDel.id}::uuid FOR UPDATE`;
          resolve();
          await blocker;
          await tx.reserveHousing.update({ where: { id: rowDel.id }, data: { deletedAt: new Date() } });
          await tx.approvalInstance.updateMany({
            where: { companyId: DEMO_IDS.companyAlpha, bizEntityType: 'ReserveHousing', bizEntityId: rowDel.id },
            data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
          });
        });
      });
      await deleteLocked;

      const submitPromise = req('POST', `/api/v1/crm/reserve-housings/${rowDel.id}/submit-approval`, {
        token: adminToken,
      });
      await new Promise((r) => setTimeout(r, 80));
      releaseDeleteTx();
      const submitAfterDelete = await submitPromise;
      expect(submitAfterDelete.status).toBe(404);

      const orphanApprovals = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.approvalInstance.findMany({
          where: { companyId: DEMO_IDS.companyAlpha, bizEntityType: 'ReserveHousing', bizEntityId: rowDel.id },
        }),
      );
      expect(orphanApprovals).toHaveLength(0);
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (createdHousingIdsLocal.length > 0) {
          await tx.tenantQuotaTransaction.deleteMany({
            where: { bizRefType: 'Housing', bizRefId: { in: createdHousingIdsLocal } },
          });
          await tx.room.deleteMany({ where: { housingId: { in: createdHousingIdsLocal } } });
          await tx.housing.deleteMany({ where: { id: { in: createdHousingIdsLocal } } });
        }
        await tx.propertyCommunity.deleteMany({ where: { id: boundCommunityId } });
        if (quotaBefore && ledgerUsedRestoreDelta > 0) {
          await tx.tenantQuotaLedger.update({
            where: { id: quotaBefore.id },
            data: { usedAmount: { decrement: ledgerUsedRestoreDelta } },
          });
        }
      });
    }
  });

  describe('储备房源编辑与转正（审核 6130888877）', () => {
    const convertedHousingIds: string[] = [];
    const convertedReserveIds: string[] = [];

    async function approve(id: string, groupId?: string | null) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.update({ where: { id }, data: { auditStatus: 'APPROVED', groupId } }),
      );
    }

    function convert(id: string, doorNumber: string, overrides: Record<string, unknown> = {}) {
      return req('POST', `/api/v1/crm/reserve-housings/${id}/convert`, {
        token: adminToken,
        body: {
          communityId: DEMO_IDS.communityAlpha1,
          doorNumber: `${doorNumber}-${tag}`,
          roomNumber: '整套',
          pricingAmount: '3200.00',
          ...overrides,
        },
      });
    }

    async function readConversion(id: string, response: Awaited<ReturnType<typeof convert>>) {
      expect(response.status).toBe(200);
      const { housingId, roomId } = response.json.data as { housingId: string; roomId: string };
      convertedHousingIds.push(housingId);
      convertedReserveIds.push(id);
      return prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => ({
        housing: await tx.housing.findUniqueOrThrow({ where: { id: housingId } }),
        room: await tx.room.findUniqueOrThrow({ where: { id: roomId } }),
        reserve: await tx.reserveHousing.findUniqueOrThrow({ where: { id } }),
      }));
    }

    async function listWholeRoomIds(houseCode: string, filters: string | Record<string, string> = {}) {
      const query = new URLSearchParams({
        businessType: 'WHOLE', keyword: houseCode,
        ...(typeof filters === 'string' ? { decorationState: filters } : filters),
      });
      const res = await req('GET', `/api/v1/rooms?${query}`, { token: adminToken });
      expect(res.status).toBe(200);
      return (res.json.data as Array<{ id: string }>).map((row) => row.id);
    }

    async function adminConversionCount() {
      const res = await req('GET', '/api/v1/crm/rankings', { token: adminToken });
      expect(res.status).toBe(200);
      const admin = (res.json.data.rankings as Array<{ memberId: string; convertedHousingCount: number }>)
        .find((row) => row.memberId === DEMO_IDS.memberAlphaAdmin);
      expect(admin).toBeDefined();
      return admin!.convertedHousingCount;
    }

    afterAll(async () => {
      if (convertedHousingIds.length === 0) return;
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const quotaDebits = await tx.tenantQuotaTransaction.deleteMany({
          where: { bizRefType: 'Housing', bizRefId: { in: convertedHousingIds } },
        });
        if (quotaDebits.count > 0) {
          await tx.tenantQuotaLedger.update({
            where: { companyId_quotaType: { companyId: DEMO_IDS.companyAlpha, quotaType: 'ROOM_COUNT' } },
            data: { usedAmount: { decrement: quotaDebits.count } },
          });
        }
        await tx.domainOutboxEvent.deleteMany({
          where: {
            aggregateType: 'ReserveHousing', eventType: 'reserve_housing.converted',
            aggregateId: { in: convertedReserveIds },
          },
        });
        await tx.room.deleteMany({ where: { housingId: { in: convertedHousingIds } } });
        await tx.housing.deleteMany({ where: { id: { in: convertedHousingIds } } });
      });
    });

    it('PATCH 可以修改同城物业，省略或额外传入 storeId 都不会改变所属店面', async () => {
      const { id } = await createReserveHousing(adminToken);
      for (const body of [
        { propertyCommunityId: DEMO_IDS.communityAlpha1 },
        { propertyCommunityId: DEMO_IDS.communityAlpha2, storeId: DEMO_IDS.storeXuhui },
      ]) {
        const response = await req('PATCH', `/api/v1/crm/reserve-housings/${id}`, { token: adminToken, body });
        expect(response.status).toBe(200);
        const reserve = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.reserveHousing.findUniqueOrThrow({ where: { id } }),
        );
        expect(reserve).toMatchObject({ storeId: DEMO_IDS.storePudong, propertyCommunityId: body.propertyCommunityId });
      }
    });

    it.each([
      { label: '跨店空分组时保持为空', storeId: DEMO_IDS.storeXuhui, reserveGroup: null, expected: null },
      { label: '同店空分组时补入本店分组', storeId: DEMO_IDS.storePudong, reserveGroup: null, expected: DEMO_IDS.groupPudongA },
      { label: '跨店保留已有的目标店分组', storeId: DEMO_IDS.storeXuhui, reserveGroup: DEMO_IDS.groupXuhuiA, expected: DEMO_IDS.groupXuhuiA },
      { label: '丢弃储备行上的他店分组', storeId: DEMO_IDS.storePudong, reserveGroup: DEMO_IDS.groupXuhuiA, expected: null },
    ])('$label', async ({ storeId, reserveGroup, expected }) => {
      const { id } = await createReserveHousing(adminToken, { storeId });
      await approve(id, reserveGroup);

      const { housing, room } = await readConversion(id, await convert(id, `CV-G-${id.slice(0, 8)}`));
      expect(housing).toMatchObject({ storeId, groupId: expected });
      expect(room).toMatchObject({ housingId: housing.id, storeId, groupId: expected });
    });

    it('操作者虽与储备房源同店，所属分组在他店时不补入空分组', async () => {
      const where = { id: DEMO_IDS.memberAlphaAdmin };
      const original = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.companyMember.findUniqueOrThrow({ where, select: { groupId: true, storeId: true } }),
      );
      try {
        const { id } = await createReserveHousing(adminToken, { storeId: original.storeId });
        await approve(id, null);
        await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.companyMember.update({ where, data: { groupId: DEMO_IDS.groupXuhuiA } }),
        );

        const { housing, room } = await readConversion(id, await convert(id, 'CV-OPERATOR-GROUP'));
        expect(housing).toMatchObject({ storeId: original.storeId, groupId: null });
        expect(room).toMatchObject({ storeId: original.storeId, groupId: null });
      } finally {
        await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.companyMember.update({ where, data: { groupId: original.groupId } }),
        );
      }
    });

    it('转正从锁定行保留座幢、单元、户型和装修，排行榜只统计有转正记录的软删', async () => {
      const beforeCount = await adminConversionCount();
      const { id } = await createReserveHousing(adminToken, {
        buildingNo: '3栋', unitNo: '2单元', doorNumber: '原门牌',
        layoutRooms: 3, layoutHalls: 2, layoutKitchens: 0, layoutBaths: 2, renovationState: '精装房',
      });
      await approve(id);
      const { housing, room, reserve } = await readConversion(id, await convert(id, 'CV-DETAIL', {
        roomNumber: '主卧', pricingAmount: '3456.00', ownerFloorPrice: '2345.00',
      }));

      expect(housing).toMatchObject({
        building: '3栋', unitName: '2单元', doorNumber: `CV-DETAIL-${tag}`,
        huxing: '3室2厅0厨2卫', bedroomCount: 3, livingRoomCount: 2, kitchenCount: 0, bathroomCount: 2,
        housingType: '精装房', decorationStateCode: 'FINE',
      });
      expect(housing.ownerFloorPrice?.toFixed(2)).toBe('2345.00');
      expect(room.roomNumber).toBe('主卧');
      expect(room.pricingAmount.toFixed(2)).toBe('3456.00');
      expect(reserve.deletedAt).toBeInstanceOf(Date);
      expect(reserve.renovationState).toBe('精装房');
      expect(await listWholeRoomIds(housing.houseCode, 'FINE')).toEqual([room.id]);
      expect(await listWholeRoomIds(housing.houseCode, 'SIMPLE')).toEqual([]);
      expect(await adminConversionCount()).toBe(beforeCount + 1);

      const ordinary = await createReserveHousing(adminToken, { renovationState: '已转正式房源' });
      const deleted = await req('DELETE', `/api/v1/crm/reserve-housings/${ordinary.id}`, { token: adminToken });
      expect(deleted.status).toBe(204);
      expect(await adminConversionCount()).toBe(beforeCount + 1);
    });

    it('显式的座幢和单元优先，超出正式房源列容量的储备值可以用显式值覆盖', async () => {
      const { id } = await createReserveHousing(adminToken, { buildingNo: '栋'.repeat(41), unitNo: '2单元' });
      await approve(id);

      const tooLong = await convert(id, 'CV-LONG');
      expect(tooLong.status).toBe(400);
      const afterFailure = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id } }),
      );
      expect(afterFailure.deletedAt).toBeNull();
      expect(afterFailure.buildingNo).toBe('栋'.repeat(41));

      const { housing } = await readConversion(id, await convert(id, 'CV-OVERRIDE', {
        building: '5栋', unitName: '4单元',
      }));
      expect(housing).toMatchObject({ building: '5栋', unitName: '4单元' });
    });

    it.each([
      ['简装房', 'SIMPLE'],
      ['毛坯房', 'ROUGH'],
    ])('%s 转正后保留房屋类型，装修状态为 %s', async (renovationState, decorationStateCode) => {
      const { id } = await createReserveHousing(adminToken, { renovationState });
      await approve(id);
      const { housing, reserve } = await readConversion(id, await convert(id, `CV-DECOR-${id.slice(0, 8)}`));
      expect(housing).toMatchObject({ housingType: renovationState, decorationStateCode });
      expect(reserve.renovationState).toBe(renovationState);
    });

    it('改装房转正保留房屋类型，装修状态为空，按新装待配置或精装筛选均不命中', async () => {
      const { id } = await createReserveHousing(adminToken, { renovationState: '改装房' });
      await approve(id);
      const { housing, room, reserve } = await readConversion(id, await convert(id, 'CV-REMODELED'));
      expect(housing).toMatchObject({ housingType: '改装房', decorationStateCode: null });
      expect(reserve.renovationState).toBe('改装房');
      expect(await listWholeRoomIds(housing.houseCode)).toEqual([room.id]);
      expect(await listWholeRoomIds(housing.houseCode, 'NEW')).toEqual([]);
      expect(await listWholeRoomIds(housing.houseCode, 'FINE')).toEqual([]);
    });

    it('转正保留楼层、套内面积和业主电话，整租列表可精确筛选，房东详情显示原掩码', async () => {
      const ownerPhone = '13800001234';
      const { id, body } = await createReserveHousing(adminToken, {
        floorNo: '8', innerArea: '60.00', ownerPhone,
      });
      const original = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id }, select: { ownerPhoneEncrypted: true, ownerPhoneMasked: true } }),
      );
      expect(original.ownerPhoneEncrypted).toBeTruthy();
      expect(original.ownerPhoneEncrypted).not.toBe(ownerPhone);
      expect(original.ownerPhoneMasked).toBe('138****1234');

      await approve(id);
      const response = await convert(id, 'CV-FLOOR-AREA-PHONE');
      const { housing, room, reserve } = await readConversion(id, response);
      expect(housing.floorNumber).toBe(8);
      expect(room.floorNumber).toBe(8);
      expect(room.insideAreaSqm?.toFixed(2)).toBe('60.00');
      expect(housing.totalAreaSqm).toBeNull();
      expect(reserve.ownerPhoneEncrypted).toBe(original.ownerPhoneEncrypted);
      expect(housing.landlordPhoneEncrypted).toBe(reserve.ownerPhoneEncrypted);
      expect(housing.landlordPhoneMasked).toBe(original.ownerPhoneMasked);
      expect(housing.landlordPhoneHash).toBe(hmacBlindIndex(ownerPhone));
      expect(JSON.stringify([housing, room, reserve])).not.toContain(ownerPhone);

      expect(await listWholeRoomIds(housing.houseCode, { minFloor: '8', maxFloor: '8' })).toEqual([room.id]);
      expect(await listWholeRoomIds(housing.houseCode, { minFloor: '7', maxFloor: '7' })).toEqual([]);
      expect(await listWholeRoomIds(housing.houseCode, { minArea: '60', maxArea: '60' })).toEqual([room.id]);
      expect(await listWholeRoomIds(housing.houseCode, { minArea: '61', maxArea: '61' })).toEqual([]);

      const detail = await req('GET', `/api/v1/housings/${housing.id}/landlord-detail`, { token: adminToken });
      expect(detail.status).toBe(200);
      expect(detail.json.data.landlordPhoneMasked).toBe('138****1234');
      const serialized = JSON.stringify([body, response.json, detail.json]);
      expect(serialized).not.toContain(ownerPhone);
      expect(serialized).not.toContain(original.ownerPhoneEncrypted!);
    });

    it.each([
      ['08', 8], ['6层', 6], ['7楼', 7],
    ] as const)('储备楼层 %s 转正后房源和房间均为 %i 层', async (floorNo, expected) => {
      const { id } = await createReserveHousing(adminToken, { floorNo });
      await approve(id);
      const { housing, room } = await readConversion(id, await convert(id, `CV-FLOOR-${id.slice(0, 8)}`));
      expect(housing.floorNumber).toBe(expected);
      expect(room.floorNumber).toBe(expected);
    });

    it.each(['8-9层', '2147483648'])('储备楼层 %s 无法转为正式楼层时返回 400，保留储备行', async (floorNo) => {
      const { id } = await createReserveHousing(adminToken, { floorNo });
      await approve(id);
      const door = `CV-INVALID-${id.slice(0, 8)}`;
      expect((await convert(id, door)).status).toBe(400);
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const reserve = await tx.reserveHousing.findUniqueOrThrow({ where: { id } });
        expect(reserve.deletedAt).toBeNull();
        expect(reserve.floorNo).toBe(floorNo);
        expect(await tx.housing.count({ where: { doorNumber: `${door}-${tag}` } })).toBe(0);
      });
    });
  });
});

describe('储备房源编辑业主姓名中的普通空格', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let token: string;
  const url = '/api/v1/crm/reserve-housings';

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.statusCode, login.body).toBe(200);
    token = login.json().data.tokens.accessToken;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('中间的普通空格原样入库，非法姓名返回 400 且保留已保存的姓名', async () => {
    const headers = { authorization: `Bearer ${token}` };
    const created = await app.inject({
      method: 'POST',
      url,
      headers,
      payload: {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        propertyAddress: `测试-勿用 姓名编辑 ${randomUUID()}`,
        ownerSurname: '李明',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json().data as { id: string };
    try {
      const readName = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveHousing.findUniqueOrThrow({ where: { id }, select: { ownerSurname: true } }),
      );
      const patchName = (ownerSurname: string) => app.inject({
        method: 'PATCH', url: `${url}/${id}`, headers, payload: { ownerSurname },
      });
      const ownerSurname = '测试-勿用 张三';
      const updated = await patchName(ownerSurname);
      expect(updated.statusCode, updated.body).toBe(200);
      expect(await readName()).toEqual({ ownerSurname });

      for (const invalidName of [
        ` ${ownerSurname}`,
        `${ownerSurname} `,
        '测试-勿用\u00a0张三',
        '测试-勿用\u3000张三',
        '张\u007f三',
        '张\u0001三',
        '张\u2060三',
        '王* *',
      ]) {
        const rejected = await patchName(invalidName);
        expect(rejected.statusCode, JSON.stringify(invalidName)).toBe(400);
        expect(await readName()).toEqual({ ownerSurname });
      }
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.delete({ where: { id } }));
    }
  });
});

describe('储备房源业主姓氏拒绝含空格的掩码写回', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let headers: { authorization: string };
  const url = '/api/v1/crm/reserve-housings';

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.statusCode, login.body).toBe(200);
    headers = { authorization: `Bearer ${login.json().data.tokens.accessToken}` };
  });

  afterAll(async () => {
    await app?.close();
  });

  it('拒绝银行卡与旧电话掩码并保留原业主姓氏', async () => {
    const ownerSurname = '王 小明';
    const created = await app.inject({
      method: 'POST', url, headers,
      payload: {
        storeId: DEMO_IDS.storePudong,
        businessType: 'WHOLE',
        propertyAddress: `测试-勿用 掩码写回 ${randomUUID()}`,
        ownerSurname,
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json().data as { id: string };
    try {
      for (const maskedName of ['**** **** **** 1234', '13 ****0000']) {
        const rejected = await app.inject({
          method: 'PATCH', url: `${url}/${id}`, headers, payload: { ownerSurname: maskedName },
        });
        expect(rejected.statusCode, rejected.body).toBe(400);
        const row = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.reserveHousing.findUniqueOrThrow({ where: { id }, select: { ownerSurname: true } }),
        );
        expect(row.ownerSurname).toBe(ownerSurname);
      }
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveHousing.delete({ where: { id } }));
    }
  });
});

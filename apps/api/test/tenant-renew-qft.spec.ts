import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateContractRentStages, hashPassword } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for tenant-renew-qft.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const BASE_RENT = '500.00';
const BASE_DEPOSIT = '600.00';
const LEASE_START = '2026-11-27';
const LEASE_END = '2027-11-26';
const RENEW_END = '2028-11-26';
const HIDDEN_MONEY = '***';

const CORE_VISIBLE = {
  landlordFields: {
    landlordName: false,
    landlordPhone: false,
    purchasePrice: false,
    houseDeposit: false,
  },
  tenantFields: {
    tenantName: true,
    tenantPhone: true,
    leasePrice: true,
    tenantDeposit: true,
    assistantName: true,
    startDate: true,
    endDate: true,
    salesmanName: true,
  },
  creatorSelfBypass: false,
  salesmanSelfBypass: false,
  butlerSelfBypass: false,
};

const CORE_NO_MONEY = {
  ...CORE_VISIBLE,
  tenantFields: {
    ...CORE_VISIBLE.tenantFields,
    leasePrice: false,
    tenantDeposit: false,
  },
};

describe('全房通租客续约 QFT（PR15）', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  let r6Token = '';
  let r7Token = '';
  let r3Token = '';
  let r4Token = '';
  let r8Token = '';
  let r4MemberId = '';
  let originalAdminWork:
    | { mode: 'STORE'; storeId: string }
    | { mode: 'CITY'; cityId: string }
    | { mode: 'COMPANY' } = { mode: 'STORE', storeId: DEMO_IDS.storePudong };
  const storeId = DEMO_IDS.storePudong;
  let communityId: string = DEMO_IDS.communityAlpha1;

  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdContractIds: string[] = [];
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
        ...(opts?.headers ?? {}),
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = res.body;
    const json = text ? JSON.parse(text) : null;
    return { status: res.statusCode, json };
  }

  function expectOk(res: { status: number; json: unknown }, status: number) {
    expect({ status: res.status, body: res.json }).toMatchObject({ status });
  }

  async function setAdminWorkContext(
    body: { mode: 'STORE'; storeId: string } | { mode: 'CITY'; cityId: string } | { mode: 'COMPANY' },
  ) {
    const res = await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body });
    expectOk(res, 200);
  }

  async function mint(input: {
    suffix: string;
    dataRange: 'SELF' | 'STORE' | 'COMPANY';
    storeId: string;
    authCodes: string[];
    flags: Record<string, boolean>;
    core?: typeof CORE_VISIBLE;
    displayName: string;
  }) {
    const stamp = Date.now().toString().slice(-8);
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `TRQ-${input.suffix}-${stamp}`,
        roleName: `测试-勿用 ${input.suffix}`,
        dataRange: input.dataRange,
        viewHousingDataMode: 1,
        authCodes: input.authCodes,
        fieldMaskingConfig: input.flags,
        corePermissions: {
          WHOLE: input.core ?? CORE_VISIBLE,
          JOINT: input.core ?? CORE_VISIBLE,
          CENTRALIZED: input.core ?? CORE_VISIBLE,
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: [input.storeId],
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
        },
      },
    });
    expectOk(posRes, 201);
    const posId = posRes.json.data.id as string;
    createdPositionIds.push(posId);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `trq.${input.suffix}.${stamp}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: input.displayName,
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
          displayName: input.displayName,
          userNumber: `Q${input.suffix}${stamp}`,
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId: input.storeId,
          positionId: posId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expectOk(login, 200);
    return { token: login.json.data.tokens.accessToken as string, memberId };
  }

  async function createHousing(tag: string, targetStoreId: string = storeId) {
    const houseCode = `测试-勿用-${tag}`;
    const doorNumber = `测试-勿用-${tag}`;
    const created = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: targetStoreId,
        communityId,
        businessType: 'WHOLE',
        houseCode,
        doorNumber,
        roomCount: 1,
        defaultPricingAmount: BASE_RENT,
      },
    });
    expectOk(created, 201);
    const housingId = created.json.data.id as string;
    createdHousingIds.push(housingId);
    const roomId = (created.json.data.rooms?.[0]?.id ?? created.json.data.room?.id) as string;
    if (!roomId) {
      const detail = await req('GET', `/api/v1/housings/${housingId}`, { token: adminToken });
      expectOk(detail, 200);
      createdRoomIds.push(detail.json.data.rooms[0].id as string);
      return { housingId, roomId: detail.json.data.rooms[0].id as string, houseCode };
    }
    createdRoomIds.push(roomId);
    return { housingId, roomId, houseCode };
  }

  let phoneSeq = 0;
  function nextPhone(): string {
    phoneSeq += 1;
    return `1396666${String(phoneSeq).padStart(4, '0')}`;
  }

  function qftRegisterBody(
    room: { housingId: string; roomId: string },
    extra: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      rentType: 'TENANT_RECEIVABLE',
      businessType: 'WHOLE',
      housingId: room.housingId,
      roomId: room.roomId,
      leaseStarttime: LEASE_START,
      leaseEndtime: LEASE_END,
      limitYear: 1,
      limitMonth: 0,
      limitDay: 0,
      leasePrice: BASE_RENT,
      depositMoney: BASE_DEPOSIT,
      beforePostpone: 'ADVANCE',
      advanceDay: 0,
      giveDays: 0,
      addType: 0,
      priceUnit: 'PER_MONTH',
      applyEarnestDeduction: false,
      alignLandlord: false,
      ...extra,
    };
  }

  async function registerBaseTenant(tag: string, options: { storeId?: string } = {}) {
    const housing = await createHousing(tag, options.storeId);
    const created = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        ...qftRegisterBody(housing, { paymentMethod: 3 }),
        name: `测试-勿用 续约${tag}`,
        phone: nextPhone(),
        tenantNature: 'PERSONAL',
        identityType: 'PASSPORT',
        internalRemark: '测试-勿用 续约登记',
      },
    });
    expectOk(created, 201);
    const id = created.json.data.id as string;
    createdContractIds.push(id);
    const detail = await req('GET', `/api/v1/contracts/${id}`, { token: adminToken });
    expectOk(detail, 200);
    return { id, version: detail.json.data.version as number, housing };
  }

  /** 管理员默认工作范围是浦东；造他店（徐汇）合同时临时切换，用完恢复。 */
  async function registerInStore(tag: string, targetStoreId: string) {
    if (targetStoreId === storeId) return registerBaseTenant(tag);
    await setAdminWorkContext({ mode: 'STORE', storeId: targetStoreId });
    try {
      return await registerBaseTenant(tag, { storeId: targetStoreId });
    } finally {
      await setAdminWorkContext(originalAdminWork);
    }
  }

  async function renewParent(
    parentId: string,
    version: number,
    extra: {
      newRentPrice?: string;
      newDepositMoney?: string;
      freeRentDays?: number;
      paymentMethodCode?: string;
      omitOptional?: boolean;
      newContractEnd?: string;
    } = {},
  ) {
    const body = extra.omitOptional
      ? { newContractEnd: extra.newContractEnd ?? RENEW_END, newRentPrice: extra.newRentPrice ?? '520.00', version }
      : {
          newContractEnd: extra.newContractEnd ?? RENEW_END,
          newRentPrice: extra.newRentPrice ?? '520.00',
          newDepositMoney: extra.newDepositMoney ?? BASE_DEPOSIT,
          paymentMethodCode: extra.paymentMethodCode ?? 'quarterly',
          freeRentDays: extra.freeRentDays ?? 0,
          version,
        };
    const renewed = await req('POST', `/api/v1/contracts/${parentId}/renew`, {
      token: adminToken,
      body,
    });
    if (renewed.status === 201 && typeof renewed.json?.data?.id === 'string') {
      createdContractIds.push(renewed.json.data.id);
    }
    return renewed;
  }

  function stageAmounts(detail: { json: { data: { rentStages: Array<{ stageAmount: string }> } } }) {
    return detail.json.data.rentStages.map((s) => s.stageAmount);
  }

  async function depositTopUpOnContract(contractId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const items = await tx.financeBillItem.findMany({
        where: {
          bill: { contractId, deletedAt: null, sourceType: 'CONTRACT_CYCLE' },
          level2Code: 'deposit',
        },
        select: { amount: true },
      });
      return items.map((row) => row.amount.toFixed(2));
    });
  }

  async function cycleBills(contractId: string) {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeBill.findMany({
        where: { contractId, deletedAt: null, sourceType: 'CONTRACT_CYCLE', billPeriodStart: { not: null } },
        orderBy: { billPeriodStart: 'asc' },
        select: { id: true, version: true, tradeDate: true, debtAmount: true, receivableAmount: true },
      }),
    );
  }

  async function settleBill(
    bill: { id: string; version: number; tradeDate: Date },
    lateDays = 0,
    expectedDebtAmount = '1500.00',
  ) {
    const due = bill.tradeDate.toISOString().slice(0, 10);
    const dueMs = new Date(`${due}T00:00:00Z`).getTime();
    const txAt = new Date(dueMs + lateDays * 86_400_000).toISOString();
    const detail = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.financeBill.findFirst({ where: { id: bill.id }, select: { debtAmount: true, version: true } }),
    );
    expect(detail?.debtAmount.toFixed(2)).toBe(expectedDebtAmount);
    const res = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, {
      token: adminToken,
      headers: { 'idempotency-key': `trq-settle-${randomUUID()}` },
      body: {
        paymentMethodCode: 'CASH',
        tradeAmount: String(detail!.debtAmount),
        transactionAt: txAt,
        evidencePictureUrls: [],
        version: detail!.version,
      },
    });
    expectOk(res, 200);
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false, bodyLimit: 20 * 1024 * 1024, maxParamLength: 2048 }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    tenantPrisma = app.get(TenantPrismaService);

    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expectOk(adminLogin, 200);
    adminToken = adminLogin.json.data.tokens.accessToken;
    const adminWork = await req('GET', '/api/v1/auth/work-context', { token: adminToken });
    expectOk(adminWork, 200);
    const workCtx = adminWork.json.data.context as {
      workScopeMode: 'STORE' | 'CITY' | 'COMPANY';
      currentWorkStoreId: string | null;
      currentWorkCityId: string | null;
    };
    originalAdminWork =
      workCtx.workScopeMode === 'COMPANY'
        ? { mode: 'COMPANY' }
        : workCtx.workScopeMode === 'CITY' && workCtx.currentWorkCityId
          ? { mode: 'CITY', cityId: workCtx.currentWorkCityId }
          : { mode: 'STORE', storeId: workCtx.currentWorkStoreId ?? storeId };

    const community = await req('POST', '/api/v1/properties/communities', {
      token: adminToken,
      body: {
        cityId: DEMO_IDS.cityShanghai,
        communityName: `测试-勿用 续约小区-${Date.now().toString().slice(-6)}`,
        address: '测试-勿用 示例路 1 号',
      },
    });
    expectOk(community, 201);
    communityId = community.json.data.id as string;

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expectOk(betaLogin, 200);
    betaToken = betaLogin.json.data.tokens.accessToken;

    const viewFlags = {
      viewTenantsName: true,
      viewTenantsPhone: true,
      viewLeasePrice: true,
      viewTenantsDepositMoney: true,
      viewLeaseStarttime: true,
      viewLeaseEndtime: true,
      viewTenantsSalesmanName: true,
      viewTenantsContractNature: true,
    };

    const r6 = await mint({
      suffix: 'R6',
      dataRange: 'STORE',
      storeId,
      authCodes: ['contract:treaty:view', 'contract:treaty:create'],
      flags: { ...viewFlags, viewLeasePrice: false, viewTenantsDepositMoney: false },
      core: CORE_NO_MONEY,
      displayName: '测试-勿用 续约无金额',
    });
    r6Token = r6.token;

    const renewAuthCodes = ['contract:treaty:view', 'contract:treaty:create'];
    const r3 = await mint({
      suffix: 'R3',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storeXuhui,
      authCodes: renewAuthCodes,
      flags: viewFlags,
      displayName: '测试-勿用 续约店长',
    });
    r3Token = r3.token;

    const r4 = await mint({
      suffix: 'R4',
      dataRange: 'SELF',
      storeId,
      authCodes: renewAuthCodes,
      flags: viewFlags,
      displayName: '测试-勿用 续约业务员',
    });
    r4Token = r4.token;
    r4MemberId = r4.memberId;

    const r8 = await mint({
      suffix: 'R8',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storeXuhui,
      authCodes: renewAuthCodes,
      flags: viewFlags,
      displayName: '测试-勿用 续约他店',
    });
    r8Token = r8.token;

    const r7 = await mint({
      suffix: 'R7',
      dataRange: 'STORE',
      storeId,
      authCodes: ['lease:housing:view'],
      flags: viewFlags,
      displayName: '测试-勿用 无续约权限',
    });
    r7Token = r7.token;

    await req('PUT', '/api/v1/auth/work-context', {
      token: r6Token,
      body: { mode: 'STORE', storeId },
    });
    await req('PUT', '/api/v1/auth/work-context', {
      token: r7Token,
      body: { mode: 'STORE', storeId },
    });
  }, 120_000);

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (createdContractIds.length > 0) {
          await tx.financeBill.updateMany({
            where: { contractId: { in: createdContractIds } },
            data: { deletedAt: new Date() },
          });
          await tx.contractTreaty.updateMany({
            where: { id: { in: createdContractIds } },
            data: { salesmanMemberId: null, deletedAt: new Date() },
          });
        }
        if (createdRoomIds.length > 0) {
          await tx.room.updateMany({
            where: { id: { in: createdRoomIds } },
            data: { salesmanMemberId: null, deletedAt: new Date() },
          });
        }
        if (createdHousingIds.length > 0) {
          await tx.housing.updateMany({
            where: { id: { in: createdHousingIds } },
            data: { deletedAt: new Date() },
          });
        }
        for (const id of createdMemberIds) {
          await tx.companyMember.deleteMany({ where: { id } });
        }
        for (const id of createdPositionIds) {
          await tx.positionRole.deleteMany({ where: { id } });
        }
      });
      for (const id of createdUserIds) {
        await tenantPrisma.runtime.userAccount.deleteMany({ where: { id } });
      }
    }
    await app?.close();
  });

  it('金额场景1：新月租 520 押金不变，季付 4 期各 1560.00', async () => {
    const parent = await registerBaseTenant('AMT1');
    const renewed = await renewParent(parent.id, parent.version, {
      newRentPrice: '520.00',
      newDepositMoney: '600.00',
    });
    expectOk(renewed, 201);
    const childId = renewed.json.data.id as string;
    const detail = await req('GET', `/api/v1/contracts/${childId}`, { token: adminToken });
    expectOk(detail, 200);
    expect(stageAmounts(detail)).toEqual(['1560.00', '1560.00', '1560.00', '1560.00']);
    const depositLines = await depositTopUpOnContract(childId);
    expect(depositLines.filter((a) => a === '200.00')).toHaveLength(0);
  });

  it('金额场景2：押金升至 800，补押金账单 200.00，租金仍 1560.00/期', async () => {
    const parent = await registerBaseTenant('AMT2');
    const renewed = await renewParent(parent.id, parent.version, {
      newRentPrice: '520.00',
      newDepositMoney: '800.00',
    });
    expectOk(renewed, 201);
    const childId = renewed.json.data.id as string;
    const detail = await req('GET', `/api/v1/contracts/${childId}`, { token: adminToken });
    expectOk(detail, 200);
    expect(stageAmounts(detail)[0]).toBe('1560.00');
    const depositLines = await depositTopUpOnContract(childId);
    expect(depositLines).toEqual(['200.00']);
  });

  it('金额场景3：押金降至 400，无补押金账单', async () => {
    const parent = await registerBaseTenant('AMT3');
    const renewed = await renewParent(parent.id, parent.version, {
      newRentPrice: '520.00',
      newDepositMoney: '400.00',
    });
    expectOk(renewed, 201);
    const childId = renewed.json.data.id as string;
    const depositLines = await depositTopUpOnContract(childId);
    expect(depositLines).toHaveLength(0);
    const detail = await req('GET', `/api/v1/contracts/${childId}`, { token: adminToken });
    expectOk(detail, 200);
    expect(stageAmounts(detail)).toEqual(['1560.00', '1560.00', '1560.00', '1560.00']);
  });

  it('金额场景4：免租 15 天，首期 1305.65（与 generateContractRentStages 一致）', async () => {
    const parent = await registerBaseTenant('AMT4');
    const renewed = await renewParent(parent.id, parent.version, {
      newRentPrice: '520.00',
      newDepositMoney: '600.00',
      freeRentDays: 15,
    });
    expectOk(renewed, 201);
    const childId = renewed.json.data.id as string;
    const detail = await req('GET', `/api/v1/contracts/${childId}`, { token: adminToken });
    expectOk(detail, 200);
    const expected = generateContractRentStages({
      contractStart: '2027-11-27',
      contractEnd: RENEW_END,
      rentPrice: '520.00',
      paymentMethodCode: 'quarterly',
      freeRentDays: 15,
    });
    expect(stageAmounts(detail)).toEqual(expected.map((s) => s.stageAmount));
    expect(stageAmounts(detail)[0]).toBe('1305.65');
    const total = stageAmounts(detail).reduce((sum, cur) => sum + Number(cur), 0);
    expect(total.toFixed(2)).toBe('5985.65');
  });

  it('续约仅必填项：返回结构与续约合同关键字段一致', async () => {
    const parent = await registerBaseTenant('MIN');
    const renewed = await renewParent(parent.id, parent.version, {
      newRentPrice: '520.00',
      omitOptional: true,
    });
    expectOk(renewed, 201);
    const data = renewed.json.data;
    expect(data).toMatchObject({
      lifecycleVersion: 2,
      contractNature: 'RENEWAL',
      contractStart: '2027-11-27',
      contractEnd: RENEW_END,
      rentPrice: '520.00',
      isRenewed: false,
    });
    const link = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.contractTreaty.findFirst({
        where: { id: data.id as string },
        select: { renewedFromContractId: true },
      }),
    );
    expect(link?.renewedFromContractId).toBe(parent.id);
    const parentAfter = await req('GET', `/api/v1/contracts/${parent.id}`, { token: adminToken });
    expectOk(parentAfter, 200);
    expect(parentAfter.json.data.isRenewed).toBe(true);
    expect(parentAfter.json.data.contractStatus).toBe('SETTLED_CLOSED');
  });

  it('续租提示场景6：链 A→B，结清 2 期且 1 期逾期 3 天', async () => {
    const contractA = await registerBaseTenant('HINT6');
    const signed = await req('POST', `/api/v1/contracts/${contractA.id}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.invalid/测试-勿用-renew.pdf'] },
    });
    expectOk(signed, 200);

    const bills = await cycleBills(contractA.id);
    expect(bills).toHaveLength(4);
    await settleBill(bills[0]!, 0, '2100.00');
    await settleBill(bills[1]!, 3, '1500.00');

    const detailA = await req('GET', `/api/v1/contracts/${contractA.id}`, { token: adminToken });
    expectOk(detailA, 200);
    const renewed = await renewParent(contractA.id, detailA.json.data.version as number);
    expectOk(renewed, 201);
    const contractB = renewed.json.data.id as string;

    const hintA = await req('GET', `/api/v1/contracts/${contractA.id}/renewal-hint`, { token: adminToken });
    expectOk(hintA, 200);
    const hintB = await req('GET', `/api/v1/contracts/${contractB}/renewal-hint`, { token: adminToken });
    expectOk(hintB, 200);

    for (const hint of [hintA, hintB]) {
      expect(hint.json.data).toMatchObject({
        creditRatingLabel: '-',
        creditReportConnected: false,
        moveInDate: LEASE_START,
        totalRentPayments: 2,
        overdueCount: 1,
        maxOverdueDays: 3,
      });
      expect(Object.prototype.hasOwnProperty.call(hint.json.data, 'rentPrice')).toBe(false);
    }
  });

  it('R3 店长：本店合同可续约，他店合同续约与续租提示均 404', async () => {
    const own = await registerInStore('R3OWN', DEMO_IDS.storeXuhui);
    const ownRenew = await req('POST', `/api/v1/contracts/${own.id}/renew`, {
      token: r3Token,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        newDepositMoney: BASE_DEPOSIT,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: own.version,
      },
    });
    expectOk(ownRenew, 201);
    createdContractIds.push(ownRenew.json.data.id as string);

    const other = await registerBaseTenant('R3OTHER');
    const otherRenew = await req('POST', `/api/v1/contracts/${other.id}/renew`, {
      token: r3Token,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        newDepositMoney: BASE_DEPOSIT,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: other.version,
      },
    });
    expect(otherRenew.status).toBe(404);
    const hint = await req('GET', `/api/v1/contracts/${other.id}/renewal-hint`, { token: r3Token });
    expect(hint.status).toBe(404);
    const unchanged = await req('GET', `/api/v1/contracts/${other.id}`, { token: adminToken });
    expectOk(unchanged, 200);
    expect(unchanged.json.data.isRenewed).toBe(false);
  });

  it('R4 业务员 SELF：本人名下合同可续约，他人名下合同 404', async () => {
    const own = await registerBaseTenant('R4OWN');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({
        where: { id: own.id },
        data: { salesmanMemberId: r4MemberId },
      });
      await tx.room.update({
        where: { id: own.housing.roomId },
        data: { salesmanMemberId: r4MemberId },
      });
    });
    const ownRenew = await req('POST', `/api/v1/contracts/${own.id}/renew`, {
      token: r4Token,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        newDepositMoney: BASE_DEPOSIT,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: own.version,
      },
    });
    expectOk(ownRenew, 201);
    createdContractIds.push(ownRenew.json.data.id as string);

    const other = await registerBaseTenant('R4OTHER');
    const otherRenew = await req('POST', `/api/v1/contracts/${other.id}/renew`, {
      token: r4Token,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        newDepositMoney: BASE_DEPOSIT,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: other.version,
      },
    });
    expect(otherRenew.status).toBe(404);
    const unchanged = await req('GET', `/api/v1/contracts/${other.id}`, { token: adminToken });
    expectOk(unchanged, 200);
    expect(unchanged.json.data.isRenewed).toBe(false);
  });

  it('R8 同公司他店用户：续约本店合同 404', async () => {
    const other = await registerBaseTenant('R8OTHER');
    const renew = await req('POST', `/api/v1/contracts/${other.id}/renew`, {
      token: r8Token,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        newDepositMoney: BASE_DEPOSIT,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: other.version,
      },
    });
    expect(renew.status).toBe(404);
    const hint = await req('GET', `/api/v1/contracts/${other.id}/renewal-hint`, { token: r8Token });
    expect(hint.status).toBe(404);
    const unchanged = await req('GET', `/api/v1/contracts/${other.id}`, { token: adminToken });
    expectOk(unchanged, 200);
    expect(unchanged.json.data.isRenewed).toBe(false);
  });

  it('R9 他公司：续租提示与续约均 404', async () => {
    const parent = await registerBaseTenant('R9');
    const hint = await req('GET', `/api/v1/contracts/${parent.id}/renewal-hint`, { token: betaToken });
    expect(hint.status).toBe(404);
    const renew = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: betaToken,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        newDepositMoney: BASE_DEPOSIT,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: 1,
      },
    });
    expect(renew.status).toBe(404);
  });

  it('R6 无金额权限：掩码金额提交续约返回 400', async () => {
    const parent = await registerBaseTenant('R6');
    const masked = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: r6Token,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: HIDDEN_MONEY,
        newDepositMoney: HIDDEN_MONEY,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: parent.version,
      },
    });
    expect(masked.status).toBe(400);
  });

  it('R7 无 contract:treaty:create：续租提示与续约 403', async () => {
    const parent = await registerBaseTenant('R7');
    const hint = await req('GET', `/api/v1/contracts/${parent.id}/renewal-hint`, { token: r7Token });
    expect(hint.status).toBe(403);
    const renew = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: r7Token,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        version: parent.version,
      },
    });
    expect(renew.status).toBe(403);
  });

  it('重复 version 续约返回 409', async () => {
    const parent = await registerBaseTenant('VER');
    const first = await renewParent(parent.id, parent.version);
    expectOk(first, 201);
    const dup = await renewParent(parent.id, parent.version);
    expect(dup.status).toBe(409);
  });

  it('已续约父合同再次续约返回 409', async () => {
    const parent = await registerBaseTenant('REREN');
    const first = await renewParent(parent.id, parent.version);
    expectOk(first, 201);
    const detail = await req('GET', `/api/v1/contracts/${parent.id}`, { token: adminToken });
    expectOk(detail, 200);
    const again = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: adminToken,
      body: {
        newContractEnd: '2029-11-26',
        newRentPrice: '530.00',
        newDepositMoney: BASE_DEPOSIT,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: detail.json.data.version as number,
      },
    });
    expect(again.status).toBe(409);
  });

  it('v1 生命周期合同续约返回 409', async () => {
    const parent = await registerBaseTenant('V1');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({ where: { id: parent.id }, data: { lifecycleVersion: 1 } });
    });
    const renew = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: adminToken,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        newDepositMoney: BASE_DEPOSIT,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: parent.version,
      },
    });
    expect(renew.status).toBe(409);
  });

  it('续约请求体拒绝掩码金额（租金或押金含 *）', async () => {
    const parent = await registerBaseTenant('MASK');
    const rentMasked = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: adminToken,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '5**00',
        version: parent.version,
      },
    });
    expect(rentMasked.status).toBe(400);
    const depMasked = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: adminToken,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        newDepositMoney: '***',
        version: parent.version,
      },
    });
    expect(depMasked.status).toBe(400);
  });

  it('续租提示沿续约链遍历有上限，深链调用不挂起', async () => {
    const parent = await registerBaseTenant('CHAIN');
    const detail0 = await req('GET', `/api/v1/contracts/${parent.id}`, { token: adminToken });
    expectOk(detail0, 200);
    let currentId = parent.id;
    let version = detail0.json.data.version as number;
    for (let i = 0; i < 3; i += 1) {
      const renewed = await renewParent(currentId, version, { newContractEnd: `${2028 + i}-11-26` });
      expectOk(renewed, 201);
      currentId = renewed.json.data.id as string;
      version = renewed.json.data.version as number;
    }
    const started = Date.now();
    const hint = await req('GET', `/api/v1/contracts/${currentId}/renewal-hint`, { token: adminToken });
    expectOk(hint, 200);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(hint.json.data.moveInDate).toBe(LEASE_START);
  });
});
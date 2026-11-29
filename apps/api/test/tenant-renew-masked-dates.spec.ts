import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { hashPassword } from '@mengine/domain-rules';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for tenant-renew-masked-dates.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const BASE_RENT = '500.00';
const BASE_DEPOSIT = '600.00';
const LEASE_START = '2026-11-27';
const LEASE_END = '2027-11-26';
const NEXT_START = '2027-11-27';
const RENEW_END = '2028-11-26';
const REDACTED = '***';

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

const CORE_NO_DATES = {
  ...CORE_VISIBLE,
  tenantFields: {
    ...CORE_VISIBLE.tenantFields,
    startDate: false,
    endDate: false,
  },
};

const VIEW_ALL_DATES = {
  viewTenantsName: true,
  viewTenantsPhone: true,
  viewLeasePrice: true,
  viewTenantsDepositMoney: true,
  viewLeaseStarttime: true,
  viewLeaseEndtime: true,
  viewTenantsSalesmanName: true,
  viewTenantsContractNature: true,
};

const VIEW_NO_DATES = {
  ...VIEW_ALL_DATES,
  viewLeaseStarttime: false,
  viewLeaseEndtime: false,
};

describe('租客续约：租约起止打码时的续约起始日', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  let maskedToken = '';
  let otherStoreToken = '';
  let noCreateToken = '';
  let readOnlyScopeToken = '';
  let originalAdminWork:
    | { mode: 'STORE'; storeId: string }
    | { mode: 'CITY'; cityId: string }
    | { mode: 'COMPANY' } = { mode: 'STORE', storeId: DEMO_IDS.storePudong };
  const storeId = DEMO_IDS.storePudong;
  let communityId: string;
  let phoneSeq = 0;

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

  function nextPhone(): string {
    phoneSeq += 1;
    return `1397777${String(phoneSeq).padStart(4, '0')}`;
  }

  async function setAdminWorkContext(
    body: { mode: 'STORE'; storeId: string } | { mode: 'CITY'; cityId: string } | { mode: 'COMPANY' },
  ) {
    const res = await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body });
    expectOk(res, 200);
  }

  async function setWorkContext(token: string, targetStoreId: string) {
    expectOk(
      await req('PUT', '/api/v1/auth/work-context', { token, body: { mode: 'STORE', storeId: targetStoreId } }),
      200,
    );
  }

  async function mint(input: {
    suffix: string;
    dataRange: 'SELF' | 'STORE' | 'COMPANY';
    storeId: string;
    authCodes: string[];
    flags: Record<string, boolean>;
    core?: typeof CORE_VISIBLE;
    displayName: string;
    visibleRangePolicy?: Record<string, unknown>;
  }) {
    const stamp = Date.now().toString().slice(-8);
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `TRMD-${input.suffix}-${stamp}`,
        roleName: `测试-勿用 续约打码 ${input.suffix}`,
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
          ...(input.visibleRangePolicy ?? {}),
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
    const username = `trmd.${input.suffix}.${stamp}@demo.local`;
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

  async function createHousing(tag: string) {
    const created = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId,
        communityId,
        businessType: 'WHOLE',
        houseCode: `测试-勿用-${tag}`,
        doorNumber: `测试-勿用-${tag}`,
        roomCount: 1,
        defaultPricingAmount: BASE_RENT,
      },
    });
    expectOk(created, 201);
    const housingId = created.json.data.id as string;
    createdHousingIds.push(housingId);
    let roomId = (created.json.data.rooms?.[0]?.id ?? created.json.data.room?.id) as string | undefined;
    if (!roomId) {
      const detail = await req('GET', `/api/v1/housings/${housingId}`, { token: adminToken });
      expectOk(detail, 200);
      roomId = detail.json.data.rooms[0].id as string;
    }
    createdRoomIds.push(roomId);
    return { housingId, roomId };
  }

  async function registerBaseTenant(tag: string) {
    const housing = await createHousing(tag);
    const created = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: housing.housingId,
        roomId: housing.roomId,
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
        paymentMethod: 3,
        name: `测试-勿用 续约打码${tag}`,
        phone: nextPhone(),
        tenantNature: 'PERSONAL',
        identityType: 'PASSPORT',
        internalRemark: '测试-勿用 续约打码',
      },
    });
    expectOk(created, 201);
    const id = created.json.data.id as string;
    createdContractIds.push(id);
    const detail = await req('GET', `/api/v1/contracts/${id}`, { token: adminToken });
    expectOk(detail, 200);
    return { id, version: detail.json.data.version as number, housing, contractEnd: LEASE_END };
  }

  async function renewalHint(token: string, contractId: string) {
    return req('GET', `/api/v1/contracts/${contractId}/renewal-hint`, { token });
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

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expectOk(betaLogin, 200);
    betaToken = betaLogin.json.data.tokens.accessToken;

    const community = await req('POST', '/api/v1/properties/communities', {
      token: adminToken,
      body: {
        cityId: DEMO_IDS.cityShanghai,
        communityName: `测试-勿用 续约打码小区-${Date.now().toString().slice(-6)}`,
        address: '测试-勿用 示例路 52 号',
      },
    });
    expectOk(community, 201);
    communityId = community.json.data.id as string;

    const masked = await mint({
      suffix: 'MASKED',
      dataRange: 'STORE',
      storeId,
      authCodes: ['contract:treaty:view', 'contract:treaty:create'],
      flags: VIEW_NO_DATES,
      core: CORE_NO_DATES,
      displayName: '测试-勿用 续约打码管家',
    });
    maskedToken = masked.token;
    await setWorkContext(maskedToken, storeId);

    const otherStore = await mint({
      suffix: 'OTHER',
      dataRange: 'STORE',
      storeId: DEMO_IDS.storeXuhui,
      authCodes: ['contract:treaty:view', 'contract:treaty:create'],
      flags: VIEW_ALL_DATES,
      displayName: '测试-勿用 续约他店店长',
    });
    otherStoreToken = otherStore.token;
    await setWorkContext(otherStoreToken, DEMO_IDS.storeXuhui);

    const noCreate = await mint({
      suffix: 'NOAUTH',
      dataRange: 'STORE',
      storeId,
      authCodes: ['contract:treaty:view'],
      flags: VIEW_ALL_DATES,
      displayName: '测试-勿用 续约无权限',
    });
    noCreateToken = noCreate.token;
    await setWorkContext(noCreateToken, storeId);

    // 读范围看全店、但运营/写范围要求本人关联（SELF_RELATED）：读得到合同，不能续约。
    const readOnlyScope = await mint({
      suffix: 'READONLY',
      dataRange: 'STORE',
      storeId,
      authCodes: ['contract:treaty:view', 'contract:treaty:create'],
      flags: VIEW_ALL_DATES,
      displayName: '测试-勿用 续约只读范围',
      visibleRangePolicy: { primaryScopeMode: 'SELF_RELATED', viewRefineDataMode: 1 },
    });
    readOnlyScopeToken = readOnlyScope.token;
    await setWorkContext(readOnlyScopeToken, storeId);
  }, 120_000);

  afterAll(async () => {
    if (tenantPrisma) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        const contracts = { in: createdContractIds };
        await tx.room.updateMany({ where: { id: { in: createdRoomIds } }, data: { activeContractId: null, leaseState: 'VACANT' } });
        await tx.financeFlowRecord.deleteMany({ where: { allocations: { some: { bill: { contractId: contracts } } } } });
        await tx.contractRentStage.deleteMany({ where: { contractId: contracts } });
        await tx.financeBill.deleteMany({ where: { contractId: contracts } });
        await tx.contractTreaty.deleteMany({ where: { id: contracts } });
      });
      if (createdHousingIds.length) {
        await setAdminWorkContext({ mode: 'COMPANY' });
        try {
          for (const id of createdHousingIds) {
            expectOk(await req('POST', `/api/v1/housings/${id}/soft-delete`, { token: adminToken }), 200);
            expectOk(await req('DELETE', `/api/v1/recycle-bin/housings/${id}`, { token: adminToken }), 204);
          }
        } finally {
          await setAdminWorkContext(originalAdminWork);
        }
      }
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (communityId) await tx.propertyCommunity.delete({ where: { id: communityId } });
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

  it('a 租约起止打码的本店管家：列表/详情仍打码，续约起始日=原到期日+1，可试算并完成续约', async () => {
    const parent = await registerBaseTenant('MASKEDA');

    const list = await req(
      'GET',
      `/api/v1/contracts?rentType=TENANT_RECEIVABLE&pageSize=50&keyword=${encodeURIComponent(`测试-勿用-MASKEDA`)}`,
      { token: maskedToken },
    );
    expectOk(list, 200);
    const listed = (list.json.data as Array<Record<string, unknown>>).find((item) => item.id === parent.id);
    expect(listed).toBeTruthy();
    expect(listed?.contractStart).toBe(REDACTED);
    expect(listed?.contractEnd).toBe(REDACTED);

    const detail = await req('GET', `/api/v1/contracts/${parent.id}`, { token: maskedToken });
    expectOk(detail, 200);
    expect(detail.json.data.contractStart).toBe(REDACTED);
    expect(detail.json.data.contractEnd).toBe(REDACTED);

    const hint = await renewalHint(maskedToken, parent.id);
    expectOk(hint, 200);
    expect(hint.json.data.moveInDate).toBeNull();
    expect(hint.json.data.renewalStartDate).toBe(NEXT_START);

    const preview = await req('POST', '/api/v1/contracts/preview-bills', {
      token: maskedToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: parent.housing.housingId,
        roomId: parent.housing.roomId,
        contractStart: hint.json.data.renewalStartDate,
        contractEnd: RENEW_END,
        rentPrice: BASE_RENT,
        depositMoney: '0.00',
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        applyEarnestDeduction: false,
      },
    });
    expectOk(preview, 200);

    const renewed = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: maskedToken,
      body: {
        newContractEnd: RENEW_END,
        newRentPrice: '520.00',
        newDepositMoney: BASE_DEPOSIT,
        paymentMethodCode: 'quarterly',
        freeRentDays: 0,
        version: parent.version,
      },
    });
    expectOk(renewed, 201);
    const childId = renewed.json.data.id as string;
    createdContractIds.push(childId);
    const saved = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.contractTreaty.findUniqueOrThrow({ where: { id: childId }, select: { contractStart: true } }),
    );
    expect(saved.contractStart.toISOString().slice(0, 10)).toBe(NEXT_START);

    const childHint = await renewalHint(maskedToken, childId);
    expectOk(childHint, 200);
    expect(childHint.json.data.renewalStartDate).toBe('2028-11-27');
  });

  it('b 有日期权限的超管：renewalStartDate 同样等于 contractEnd+1', async () => {
    const parent = await registerBaseTenant('ADMINB');
    const detail = await req('GET', `/api/v1/contracts/${parent.id}`, { token: adminToken });
    expectOk(detail, 200);
    expect(detail.json.data.contractEnd).toBe(LEASE_END);
    const hint = await renewalHint(adminToken, parent.id);
    expectOk(hint, 200);
    expect(hint.json.data.renewalStartDate).toBe(NEXT_START);
  });

  it('c 越权：他店/他公司 404，无 contract:treaty:create 403 且响应不带 renewalStartDate', async () => {
    const parent = await registerBaseTenant('SCOPE');

    const otherHint = await renewalHint(otherStoreToken, parent.id);
    expect(otherHint.status).toBe(404);
    const otherRenew = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: otherStoreToken,
      body: { newContractEnd: RENEW_END, newRentPrice: '520.00', version: parent.version },
    });
    expect(otherRenew.status).toBe(404);

    const betaHint = await renewalHint(betaToken, parent.id);
    expect(betaHint.status).toBe(404);
    const betaRenew = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: betaToken,
      body: { newContractEnd: RENEW_END, newRentPrice: '520.00', version: parent.version },
    });
    expect(betaRenew.status).toBe(404);

    const noAuthHint = await renewalHint(noCreateToken, parent.id);
    expect(noAuthHint.status).toBe(403);
    expect(JSON.stringify(noAuthHint.json)).not.toContain('renewalStartDate');
    const noAuthRenew = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: noCreateToken,
      body: { newContractEnd: RENEW_END, newRentPrice: '520.00', version: parent.version },
    });
    expect(noAuthRenew.status).toBe(403);

    const unchanged = await req('GET', `/api/v1/contracts/${parent.id}`, { token: adminToken });
    expectOk(unchanged, 200);
    expect(unchanged.json.data.isRenewed).toBe(false);
  });

  it('d 不可续约：已续约父合同、v1 生命周期合同的 renewalStartDate 均为 null', async () => {
    const parent = await registerBaseTenant('DONE');
    const renewed = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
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
    expectOk(renewed, 201);
    createdContractIds.push(renewed.json.data.id as string);
    const parentHint = await renewalHint(adminToken, parent.id);
    expectOk(parentHint, 200);
    expect(parentHint.json.data.renewalStartDate).toBeNull();

    const v1 = await registerBaseTenant('V1ONLY');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.contractTreaty.update({ where: { id: v1.id }, data: { lifecycleVersion: 1 } }),
    );
    const v1Hint = await renewalHint(adminToken, v1.id);
    expectOk(v1Hint, 200);
    expect(v1Hint.json.data.renewalStartDate).toBeNull();
  });

  it('e 读范围内但不在运营/写范围：renewalStartDate 为 null，续约仍 404', async () => {
    const parent = await registerBaseTenant('READONLYE');
    const detail = await req('GET', `/api/v1/contracts/${parent.id}`, { token: readOnlyScopeToken });
    expectOk(detail, 200);
    expect(detail.json.data.id).toBe(parent.id);

    const hint = await renewalHint(readOnlyScopeToken, parent.id);
    expectOk(hint, 200);
    expect(hint.json.data.renewalStartDate).toBeNull();

    const renew = await req('POST', `/api/v1/contracts/${parent.id}/renew`, {
      token: readOnlyScopeToken,
      body: { newContractEnd: RENEW_END, newRentPrice: '520.00', version: parent.version },
    });
    expect(renew.status).toBe(404);
  });
});
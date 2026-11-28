import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for contract-list-qft.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const MONEY = '1500.00';
const HIDDEN_MONEY = '***';
const HIDDEN_PHONE = '***********';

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

describe('全房通租客合同列表', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  let originalWork: { mode: 'COMPANY' } | { mode: 'CITY'; cityId: string } | { mode: 'STORE'; storeId: string } = {
    mode: 'STORE',
    storeId: DEMO_IDS.storePudong,
  };

  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdHousingIds: string[] = [];
  const createdRoomIds: string[] = [];
  const createdContractIds: string[] = [];
  const createdStoreIds: string[] = [];

  let storeA = '';
  let storeB = '';
  let r2Token = '';
  let r3Token = '';
  let r4Token = '';
  let r4MemberId = '';
  let r6Token = '';
  let nameBlindToken = '';
  let phoneBlindToken = '';
  let r7Token = '';
  let r8Token = '';

  let moneyId = '';
  let moneyName = '';
  let moneyPhone = '';
  let moneyHouseCode = '';
  let moneyDoor = '';
  let paperId = '';
  let v1Id = '';
  let storeBContractId = '';
  let storeBHouseCode = '';
  const salesmanName = '测试-勿用 业务员';

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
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
    const json = text ? JSON.parse(text) : null;
    return { status: res.statusCode, json };
  }

  function expectOk(res: { status: number; json: unknown }, status: number) {
    expect({ status: res.status, body: res.json }).toMatchObject({ status });
  }

  async function switchWork(
    token: string,
    body: { mode: 'COMPANY' } | { mode: 'CITY'; cityId: string } | { mode: 'STORE'; storeId: string },
  ) {
    const res = await req('PUT', '/api/v1/auth/work-context', { token, body });
    expectOk(res, 200);
  }

  async function list(token: string, query: Record<string, string>) {
    const params = new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', pageSize: '100', ...query });
    return req('GET', `/api/v1/contracts?${params.toString()}`, { token });
  }

  function idsOf(res: { json: { data: Array<{ id: string }> } }) {
    return res.json.data.map((item) => item.id);
  }

  async function exportRows(token: string, query: Record<string, string>) {
    const params = new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', ...query });
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/contracts/export?${params.toString()}`,
      headers: { authorization: `Bearer ${token}` },
    });
    if (res.statusCode !== 200) {
      return { status: res.statusCode, rows: [] as Array<Array<string | number>> };
    }
    const workbook = XLSX.read(res.rawPayload, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(workbook.Sheets[workbook.SheetNames[0]!]!, {
      header: 1,
      raw: false,
    });
    return { status: res.statusCode, rows };
  }

  function cell(rows: Array<Array<string | number>>, header: string) {
    const headers = rows[0] ?? [];
    const index = headers.findIndex((item) => String(item) === header);
    expect(index).toBeGreaterThanOrEqual(0);
    return rows[1]?.[index];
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
        roleCode: `TCL-${input.suffix}-${stamp}`,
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
    const username = `tcl.${input.suffix}.${stamp}@demo.local`;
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
          userNumber: `T${input.suffix}${stamp}`,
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

  async function createHousing(storeId: string, tag: string) {
    const houseCode = `测试-勿用-${tag}`;
    const doorNumber = `测试-勿用-${tag}`;
    const created = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        houseCode,
        doorNumber,
        huxing: '1室1厅',
        roomCount: 1,
        defaultPricingAmount: MONEY,
      },
    });
    expectOk(created, 201);
    const housingId = created.json.data.id as string;
    createdHousingIds.push(housingId);
    const detail = await req('GET', `/api/v1/housings/${housingId}`, { token: adminToken });
    expectOk(detail, 200);
    const roomId = detail.json.data.rooms[0].id as string;
    createdRoomIds.push(roomId);
    return { housingId, roomId, houseCode, doorNumber };
  }

  async function registerTenant(input: {
    roomId: string;
    housingId: string;
    name: string;
    phone: string;
    start: string;
    end: string;
    contractType?: string;
    salesmanMemberId?: string;
  }) {
    const created = await req('POST', '/api/v1/contracts/register-tenant', {
      token: adminToken,
      body: {
        roomId: input.roomId,
        housingId: input.housingId,
        businessType: 'WHOLE',
        tenantNature: 'PERSONAL',
        contractType: input.contractType ?? 'STANDARD_ELECTRONIC',
        name: input.name,
        phone: input.phone,
        leaseStarttime: input.start,
        leaseEndtime: input.end,
        leasePrice: MONEY,
        depositMoney: MONEY,
        paymentMethod: 1,
        ...(input.salesmanMemberId ? { salesmanMemberId: input.salesmanMemberId } : {}),
      },
    });
    expectOk(created, 201);
    const id = created.json.data.id as string;
    createdContractIds.push(id);
    return id;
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
    expectOk(adminLogin, 200);
    adminToken = adminLogin.json.data.tokens.accessToken;
    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expectOk(betaLogin, 200);
    betaToken = betaLogin.json.data.tokens.accessToken;

    const current = await req('GET', '/api/v1/auth/work-context', { token: adminToken });
    expectOk(current, 200);
    const ctx = current.json.data.context as { workScopeMode: string; currentWorkCityId: string | null; currentWorkStoreId: string | null };
    if (ctx.workScopeMode === 'COMPANY') originalWork = { mode: 'COMPANY' };
    else if (ctx.workScopeMode === 'CITY' && ctx.currentWorkCityId) originalWork = { mode: 'CITY', cityId: ctx.currentWorkCityId };
    else originalWork = { mode: 'STORE', storeId: ctx.currentWorkStoreId ?? DEMO_IDS.storePudong };
    await switchWork(adminToken, { mode: 'COMPANY' });

    const stamp = Date.now().toString().slice(-8);
    const storeARes = await req('POST', '/api/v1/org/stores', {
      token: adminToken,
      body: { cityId: DEMO_IDS.cityShanghai, storeCode: `TCLA${stamp}`, storeName: '测试-勿用 门店A', isHeadquarters: false },
    });
    expectOk(storeARes, 201);
    storeA = storeARes.json.data.id as string;
    createdStoreIds.push(storeA);
    const storeBRes = await req('POST', '/api/v1/org/stores', {
      token: adminToken,
      body: { cityId: DEMO_IDS.cityShanghai, storeCode: `TCLB${stamp}`, storeName: '测试-勿用 门店B', isHeadquarters: false },
    });
    expectOk(storeBRes, 201);
    storeB = storeBRes.json.data.id as string;
    createdStoreIds.push(storeB);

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
    const contractView = ['contract:treaty:view', 'finance:bill:view'];
    const r2 = await mint({
      suffix: 'R2',
      dataRange: 'COMPANY',
      storeId: storeA,
      authCodes: contractView,
      flags: viewFlags,
      displayName: '测试-勿用 财务',
    });
    r2Token = r2.token;
    const r3 = await mint({
      suffix: 'R3',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: ['contract:treaty:view', 'contract:treaty:sign', 'contract:treaty:checkout', 'contract:treaty:create'],
      flags: viewFlags,
      displayName: '测试-勿用 店长',
    });
    r3Token = r3.token;
    const r4 = await mint({
      suffix: 'R4',
      dataRange: 'SELF',
      storeId: storeA,
      authCodes: ['contract:treaty:view'],
      flags: { ...viewFlags, viewLeasePrice: false, viewTenantsDepositMoney: false },
      core: CORE_NO_MONEY,
      displayName: salesmanName,
    });
    r4Token = r4.token;
    r4MemberId = r4.memberId;
    const r6 = await mint({
      suffix: 'R6',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: ['contract:treaty:view'],
      flags: { ...viewFlags, viewLeasePrice: false, viewTenantsDepositMoney: false },
      core: CORE_NO_MONEY,
      displayName: '测试-勿用 只读',
    });
    r6Token = r6.token;
    const nameBlind = await mint({
      suffix: 'NM',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: ['contract:treaty:view'],
      flags: { ...viewFlags, viewTenantsName: false },
      displayName: '测试-勿用 无名',
    });
    nameBlindToken = nameBlind.token;
    const phoneBlind = await mint({
      suffix: 'PH',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: ['contract:treaty:view'],
      flags: { ...viewFlags, viewTenantsPhone: false },
      displayName: '测试-勿用 无电话',
    });
    phoneBlindToken = phoneBlind.token;
    const r7 = await mint({
      suffix: 'R7',
      dataRange: 'COMPANY',
      storeId: storeA,
      authCodes: ['lease:housing:view'],
      flags: viewFlags,
      displayName: '测试-勿用 无模块',
    });
    r7Token = r7.token;
    const r8 = await mint({
      suffix: 'R8',
      dataRange: 'STORE',
      storeId: storeB,
      authCodes: ['contract:treaty:view', 'contract:treaty:create'],
      flags: viewFlags,
      displayName: '测试-勿用 他店',
    });
    r8Token = r8.token;

    const moneyHousing = await createHousing(storeA, `FY${stamp}`);
    const paperHousing = await createHousing(storeA, `ZZ${stamp}`);
    const v1Housing = await createHousing(storeA, `V1${stamp}`);
    const otherHousing = await createHousing(storeB, `FB${stamp}`);
    moneyName = `测试-勿用 张三${stamp}`;
    moneyPhone = '13800006721';
    moneyHouseCode = moneyHousing.houseCode;
    moneyDoor = moneyHousing.doorNumber;
    moneyId = await registerTenant({
      roomId: moneyHousing.roomId,
      housingId: moneyHousing.housingId,
      name: moneyName,
      phone: moneyPhone,
      start: '2026-11-27',
      end: '2027-11-26',
      salesmanMemberId: r4MemberId,
    });
    paperId = await registerTenant({
      roomId: paperHousing.roomId,
      housingId: paperHousing.housingId,
      name: '测试-勿用 纸质客',
      phone: '13800006722',
      start: '2026-01-01',
      end: '2026-06-01',
      contractType: 'PAPER_ARCHIVE',
    });
    v1Id = await registerTenant({
      roomId: v1Housing.roomId,
      housingId: v1Housing.housingId,
      name: '测试-勿用 旧数据',
      phone: '13800006723',
      start: '2026-05-01',
      end: '2026-12-01',
    });
    storeBHouseCode = otherHousing.houseCode;
    storeBContractId = await registerTenant({
      roomId: otherHousing.roomId,
      housingId: otherHousing.housingId,
      name: '测试-勿用 他店客',
      phone: '13800006724',
      start: '2026-11-27',
      end: '2027-11-26',
    });
    const signed = await req('POST', `/api/v1/contracts/${paperId}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.invalid/测试-勿用.pdf'] },
    });
    expectOk(signed, 200);
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({ where: { id: v1Id }, data: { lifecycleVersion: 1 } });
      await tx.room.update({ where: { id: moneyHousing.roomId }, data: { salesmanMemberId: r4MemberId } });
    });
  });

  afterAll(async () => {
    if (adminToken) {
      await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body: originalWork });
    }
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

  it('R1 超管在列表、详情、导出看到同一份 1500.00，计数与列表一致', async () => {
    await switchWork(adminToken, { mode: 'STORE', storeId: storeA });
    const listed = await list(adminToken, { keyword: moneyHouseCode });
    expectOk(listed, 200);
    expect(idsOf(listed)).toEqual([moneyId]);
    const item = listed.json.data[0];
    expect(item.rentPrice).toBe(MONEY);
    expect(item.depositMoney).toBe(MONEY);
    expect(item.contractStart).toBe('2026-11-27');
    expect(item.contractEnd).toBe('2027-11-26');
    expect(item.counterpartyNameSnapshot).toBe(moneyName);

    const detail = await req('GET', `/api/v1/contracts/${moneyId}`, { token: adminToken });
    expectOk(detail, 200);
    expect(detail.json.data.rentPrice).toBe(MONEY);
    expect(detail.json.data.depositMoney).toBe(MONEY);

    const exported = await exportRows(adminToken, { keyword: moneyHouseCode });
    expect(exported.status).toBe(200);
    expect(exported.rows).toHaveLength(2);
    expect(cell(exported.rows, '租金')).toBe(MONEY);
    expect(cell(exported.rows, '押金')).toBe(MONEY);

    const counts = await req('GET', '/api/v1/contracts/summary-counts?rentType=TENANT_RECEIVABLE', { token: adminToken });
    expectOk(counts, 200);
    const all = await list(adminToken, {});
    expectOk(all, 200);
    expect(counts.json.data.allCount).toBe(all.json.meta.pagination.total);
    expect(counts.json.data.allCount).toBe(3);
    const pending = await list(adminToken, { tabStatus: '待签字' });
    const active = await list(adminToken, { tabStatus: '在租中' });
    expect(idsOf(pending).sort()).toEqual([moneyId, v1Id].sort());
    expect(idsOf(active)).toEqual([paperId]);
    expect(counts.json.data.toBeSignCount).toBe(pending.json.meta.pagination.total);
    expect(counts.json.data.activeCount).toBe(active.json.meta.pagination.total);
    expect(counts.json.data.renewedCount).toBe(0);
    expect(counts.json.data.settledCount).toBe(0);
  });

  it('R2 公司财务切到单店后列表和计数不含他店', async () => {
    await switchWork(r2Token, { mode: 'COMPANY' });
    const both = await list(r2Token, { keyword: moneyName });
    expectOk(both, 200);
    expect(idsOf(both)).toEqual([moneyId]);
    const other = await list(r2Token, { keyword: storeBHouseCode });
    expect(idsOf(other)).toEqual([storeBContractId]);
    expect(both.json.data[0].rentPrice).toBe(MONEY);

    await switchWork(r2Token, { mode: 'STORE', storeId: storeA });
    const scoped = await list(r2Token, {});
    expectOk(scoped, 200);
    expect(idsOf(scoped).sort()).toEqual([moneyId, paperId, v1Id].sort());
    const hidden = await list(r2Token, { keyword: storeBHouseCode });
    expect(idsOf(hidden)).toEqual([]);
    const counts = await req('GET', '/api/v1/contracts/summary-counts?rentType=TENANT_RECEIVABLE', { token: r2Token });
    expectOk(counts, 200);
    expect(counts.json.data.allCount).toBe(scoped.json.meta.pagination.total);
    expect(counts.json.data.allCount).toBe(3);
  });

  it('R3 店长看不到他店合同，传入他店 storeId 返回 403', async () => {
    const own = await list(r3Token, {});
    expectOk(own, 200);
    expect(idsOf(own).sort()).toEqual([moneyId, paperId, v1Id].sort());
    const counts = await req('GET', '/api/v1/contracts/summary-counts?rentType=TENANT_RECEIVABLE', { token: r3Token });
    expectOk(counts, 200);
    expect(counts.json.data.allCount).toBe(own.json.meta.pagination.total);
    expect(counts.json.data.allCount).toBe(3);
    const forbidden = await list(r3Token, { storeId: storeB });
    expect(forbidden.status).toBe(403);
    const detail = await req('GET', `/api/v1/contracts/${storeBContractId}`, { token: r3Token });
    expect(detail.status).toBe(404);
  });

  it('R4 业务员只看到自己房间的合同，计数只含自己的', async () => {
    const own = await list(r4Token, {});
    expectOk(own, 200);
    expect(idsOf(own)).toEqual([moneyId]);
    const counts = await req('GET', '/api/v1/contracts/summary-counts?rentType=TENANT_RECEIVABLE', { token: r4Token });
    expectOk(counts, 200);
    expect(counts.json.data.allCount).toBe(1);
    expect(counts.json.data.allCount).toBe(own.json.meta.pagination.total);
    const other = await req('GET', `/api/v1/contracts/${paperId}`, { token: r4Token });
    expect(other.status).toBe(404);
  });

  it('R6 无租金押金权限时列表和导出是 ***，详情是 null，期限仍可见', async () => {
    const listed = await list(r6Token, { keyword: moneyHouseCode });
    expectOk(listed, 200);
    const item = listed.json.data[0];
    expect(item.rentPrice).toBe(HIDDEN_MONEY);
    expect(item.depositMoney).toBe(HIDDEN_MONEY);
    expect(item.contractStart).toBe('2026-11-27');
    expect(item.contractEnd).toBe('2027-11-26');
    expect(item.displayStatus).toBe('待签字');
    const detail = await req('GET', `/api/v1/contracts/${moneyId}`, { token: r6Token });
    expectOk(detail, 200);
    expect(detail.json.data.rentPrice).toBeNull();
    expect(detail.json.data.depositMoney).toBeNull();
    expect(detail.json.data.contractStart).toBe('2026-11-27');
    const exported = await exportRows(r6Token, { keyword: moneyHouseCode });
    expect(exported.status).toBe(200);
    expect(cell(exported.rows, '租金')).toBe(HIDDEN_MONEY);
    expect(cell(exported.rows, '押金')).toBe(HIDDEN_MONEY);
    expect(cell(exported.rows, '合同期限')).toBe('2026-11-27至2027-11-26');
  });

  it('无权看姓名或电话时，完整姓名和完整电话不能命中', async () => {
    const byName = await list(nameBlindToken, { keyword: moneyName });
    expectOk(byName, 200);
    expect(idsOf(byName)).toEqual([]);
    const nameByCode = await list(nameBlindToken, { keyword: moneyHouseCode });
    expect(idsOf(nameByCode)).toEqual([moneyId]);
    expect(nameByCode.json.data[0].counterpartyNameSnapshot).not.toBe(moneyName);
    expect(nameByCode.json.data[0].counterpartyNameSnapshot).toBe(`${moneyName[0]}${'*'.repeat(moneyName.length - 1)}`);

    const byPhone = await list(phoneBlindToken, { keyword: moneyPhone });
    expectOk(byPhone, 200);
    expect(idsOf(byPhone)).toEqual([]);
    const phoneByDoor = await list(phoneBlindToken, { keyword: moneyDoor });
    expect(idsOf(phoneByDoor)).toEqual([moneyId]);
    const visibleName = await list(r3Token, { keyword: moneyName });
    expect(idsOf(visibleName)).toEqual([moneyId]);
    const visiblePhone = await list(r3Token, { keyword: moneyPhone });
    expect(idsOf(visiblePhone)).toEqual([moneyId]);
    expect(visiblePhone.json.data[0].counterpartyPhoneMasked).toBe('138****6721');
    expect(visiblePhone.json.data[0].counterpartyPhoneMasked).not.toBe(moneyPhone);

    const exported = await exportRows(phoneBlindToken, { keyword: moneyHouseCode });
    expect(exported.status).toBe(200);
    expect(cell(exported.rows, '租客电话')).toBe(HIDDEN_PHONE);
    expect(cell(exported.rows, '租金')).toBe(MONEY);
  });

  it('租客合同列表不回传房东银行账号和证件', async () => {
    const listed = await list(adminToken, { keyword: moneyHouseCode, storeId: storeA });
    expectOk(listed, 200);
    const item = listed.json.data[0] as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(item, 'payeeBankAccountMasked')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(item, 'legalPersonIdCard')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(item, 'counterpartyIdNumber')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(item, 'landlordPhone')).toBe(false);
    const flags = item.fieldMasking as Record<string, boolean>;
    expect(flags.viewLeasePrice).toBe(true);
    expect(flags.viewTenantsDepositMoney).toBe(true);
    expect(flags.viewTenantsName).toBe(true);
    expect(flags.viewTenantsPhone).toBe(true);
    for (const value of Object.values(flags)) {
      expect(typeof value).toBe('boolean');
    }
    expect(JSON.stringify(item).includes(moneyPhone)).toBe(false);
  });

  it('没有签字权限时签字接口返回 403', async () => {
    const denied = await req('POST', `/api/v1/contracts/${moneyId}/sign`, {
      token: r6Token,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: [] },
    });
    expect(denied.status).toBe(403);
    const still = await req('GET', `/api/v1/contracts/${moneyId}`, { token: adminToken });
    expectOk(still, 200);
    expect(still.json.data.signStatus).toBe('PENDING_SIGN');
  });

  it('没有退房权限时退房接口返回 403，v1 待签字行的退换续为 false', async () => {
    const denied = await req('POST', `/api/v1/contracts/${moneyId}/checkout`, {
      token: r6Token,
      body: {
        actualCheckoutDate: '2026-11-28',
        checkoutTypeCode: 'normal_expire',
        refundAccountName: '测试-勿用 张三',
        version: 1,
      },
    });
    expect(denied.status).toBe(403);
    const listed = await list(adminToken, { storeId: storeA, tabStatus: '待签字' });
    expectOk(listed, 200);
    const v1 = listed.json.data.find((item: { id: string }) => item.id === v1Id);
    const v2 = listed.json.data.find((item: { id: string }) => item.id === moneyId);
    expect(v1.lifecycleVersion).toBe(1);
    expect(v1.rowActions).toEqual({
      sign: true,
      view: true,
      checkout: false,
      exchange: false,
      renew: false,
      upload: false,
      remove: false,
      pendingCollection: false,
    });
    expect(v2.lifecycleVersion).toBe(2);
    expect(v2.rowActions.checkout).toBe(true);
    expect(v2.rowActions.exchange).toBe(true);
    expect(v2.rowActions.renew).toBe(true);
    expect(v2.rowActions.sign).toBe(true);
  });

  it('没有合同查看权限时列表、导出、计数都是 403', async () => {
    const listed = await list(r7Token, {});
    expect(listed.status).toBe(403);
    const counts = await req('GET', '/api/v1/contracts/summary-counts?rentType=TENANT_RECEIVABLE', { token: r7Token });
    expect(counts.status).toBe(403);
    const exported = await exportRows(r7Token, { keyword: moneyHouseCode });
    expect(exported.status).toBe(403);
  });

  it('他店详情 404，他公司列表为空且详情 404', async () => {
    const otherStore = await list(r8Token, { keyword: moneyHouseCode });
    expectOk(otherStore, 200);
    expect(idsOf(otherStore)).toEqual([]);
    const own = await list(r8Token, { keyword: storeBHouseCode });
    expect(idsOf(own)).toEqual([storeBContractId]);
    const missing = await req('GET', `/api/v1/contracts/${moneyId}`, { token: r8Token });
    expect(missing.status).toBe(404);

    const betaList = await list(betaToken, { keyword: moneyName });
    expectOk(betaList, 200);
    expect(idsOf(betaList)).toEqual([]);
    const betaDetail = await req('GET', `/api/v1/contracts/${moneyId}`, { token: betaToken });
    expect(betaDetail.status).toBe(404);
    const betaExport = await exportRows(betaToken, { keyword: moneyHouseCode });
    expect(betaExport.status).toBe(200);
    expect(betaExport.rows).toHaveLength(1);
  });

  it('合同种类、是否签字、是否上传、到期排序、合同类别和合同开始按约定筛选', async () => {
    await switchWork(adminToken, { mode: 'STORE', storeId: storeA });
    const paper = await list(adminToken, { contractKind: '纸质' });
    expect(idsOf(paper)).toEqual([paperId]);
    const electronic = await list(adminToken, { contractKind: '电子' });
    expect(idsOf(electronic).sort()).toEqual([moneyId, v1Id].sort());
    const unknownKind = await list(adminToken, { contractKind: '未知' });
    expect(unknownKind.json.meta.pagination.total).toBe(3);

    const signed = await list(adminToken, { isSigned: 'true' });
    expect(idsOf(signed)).toEqual([paperId]);
    const unsigned = await list(adminToken, { isSigned: 'false' });
    expect(idsOf(unsigned).sort()).toEqual([moneyId, v1Id].sort());

    const uploaded = await list(adminToken, { isUploaded: 'true' });
    expect(idsOf(uploaded)).toEqual([paperId]);
    const notUploaded = await list(adminToken, { isUploaded: 'false' });
    expect(idsOf(notUploaded).sort()).toEqual([moneyId, v1Id].sort());

    const asc = await list(adminToken, { expireSort: 'asc' });
    expect(idsOf(asc)).toEqual([paperId, v1Id, moneyId]);
    const desc = await list(adminToken, { expireSort: 'desc' });
    expect(idsOf(desc)).toEqual([moneyId, v1Id, paperId]);

    const categorized = await list(adminToken, { contractCategory: '待采集' });
    expect(categorized.json.meta.pagination.total).toBe(3);

    const started = await list(adminToken, { startDate: '2026-11-27', endDate: '2026-11-27' });
    expect(idsOf(started)).toEqual([moneyId]);

    const bySalesman = await list(adminToken, { keyword: salesmanName });
    expect(idsOf(bySalesman)).toEqual([moneyId]);
  });
});

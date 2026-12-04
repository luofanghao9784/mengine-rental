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
  let originalCorePayload: unknown = null;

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
  const exchangeReceiptIds: string[] = [];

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
        ...opts?.headers,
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

  async function list(token: string, query: Record<string, string>, storeIds: string[] = []) {
    const params = new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', pageSize: '100', ...query });
    for (const id of storeIds) params.append('storeIds', id);
    return req('GET', `/api/v1/contracts?${params.toString()}`, { token });
  }

  function idsOf(res: { json: { data: Array<{ id: string }> } }) {
    return res.json.data.map((item) => item.id);
  }

  async function exportRows(token: string, query: Record<string, string>, storeIds: string[] = []) {
    const params = new URLSearchParams({ rentType: 'TENANT_RECEIVABLE', ...query });
    for (const id of storeIds) params.append('storeIds', id);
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

    const coreRule = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.businessRuleConfig.findFirst({
        where: {
          companyId: DEMO_IDS.companyAlpha,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
        },
        select: { rulePayload: true },
      }),
    );
    originalCorePayload = coreRule?.rulePayload ?? null;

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
        if (originalCorePayload) {
          await tx.businessRuleConfig.update({
            where: {
              companyId_scopeType_scopeId_ruleDomain_ruleKey: {
                companyId: DEMO_IDS.companyAlpha,
                scopeType: 'COMPANY',
                scopeId: DEMO_IDS.companyAlpha,
                ruleDomain: 'CRM_PROTECT',
                ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
              },
            },
            data: { rulePayload: originalCorePayload as never },
          });
        }
        if (createdContractIds.length > 0) {
          await tx.financeFlowAllocation.deleteMany({ where: { flowId: { in: exchangeReceiptIds } } });
          await tx.financeFlowRecord.deleteMany({ where: { id: { in: exchangeReceiptIds } } });
          await tx.domainOutboxEvent.deleteMany({ where: { aggregateType: 'FinanceFlowRecord', aggregateId: { in: exchangeReceiptIds } } });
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
    expect(cell(exported.rows, '合同类别')).toBe('待采集');
    expect(cell(exported.rows, '合同种类')).toBe('待采集');
    expect(cell(exported.rows, '合同类型')).toBe('电子合同');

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

  it('多店列表是各单店的并集，翻页总数一致，并与业务类型等条件取交集', async () => {
    await switchWork(adminToken, { mode: 'COMPANY' });
    try {
      const stores = [storeA, storeB];
      const [firstStore, secondStore, both] = await Promise.all([
        list(adminToken, {}, [storeA]),
        list(adminToken, {}, [storeB]),
        list(adminToken, {}, [...stores, storeA]),
      ]);
      for (const result of [firstStore, secondStore, both]) expectOk(result, 200);
      expect(idsOf(firstStore).sort()).toEqual([moneyId, paperId, v1Id].sort());
      expect(idsOf(secondStore)).toEqual([storeBContractId]);
      expect(idsOf(both).sort()).toEqual([...idsOf(firstStore), ...idsOf(secondStore)].sort());
      expect(both.json.meta.pagination.total).toBe(firstStore.json.meta.pagination.total + secondStore.json.meta.pagination.total);

      const [page1, page2] = await Promise.all([
        list(adminToken, { page: '1', pageSize: '2' }, stores),
        list(adminToken, { page: '2', pageSize: '2' }, stores),
      ]);
      expectOk(page1, 200);
      expectOk(page2, 200);
      expect(page1.json.meta.pagination).toMatchObject({ page: 1, pageSize: 2, total: 4 });
      expect(page2.json.meta.pagination).toMatchObject({ page: 2, pageSize: 2, total: 4 });
      expect([...idsOf(page1), ...idsOf(page2)]).toEqual(idsOf(both));

      const paper = await list(adminToken, { businessType: 'WHOLE', contractType: 'PAPER_ARCHIVE' }, stores);
      expectOk(paper, 200);
      expect(idsOf(paper)).toEqual([paperId]);
      expect(paper.json.meta.pagination.total).toBe(1);
      const centralized = await list(adminToken, { businessType: 'CENTRALIZED' }, stores);
      expectOk(centralized, 200);
      expect(idsOf(centralized)).toEqual([]);
      expect(centralized.json.meta.pagination.total).toBe(0);

      const exported = await exportRows(adminToken, {}, stores);
      expect(exported.status).toBe(200);
      const storeColumn = exported.rows[0]?.indexOf('店面') ?? -1;
      expect(storeColumn).toBeGreaterThanOrEqual(0);
      expect(exported.rows.slice(1).map((record) => record[storeColumn]).sort()).toEqual([
        '测试-勿用 门店A', '测试-勿用 门店A', '测试-勿用 门店A', '测试-勿用 门店B',
      ]);
    } finally {
      await switchWork(adminToken, { mode: 'STORE', storeId: storeA });
    }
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

  it('多店筛选不扩大工作范围或房间可见范围，拒绝非法 ID', async () => {
    await switchWork(r2Token, { mode: 'STORE', storeId: storeA });
    const stores = [storeA, storeB];
    const [unfiltered, mixed, otherStore, ownRows, forged, invalid] = await Promise.all([
      list(r3Token, {}),
      list(r3Token, {}, stores),
      list(r3Token, {}, [storeB]),
      list(r4Token, {}, stores),
      list(r2Token, {}, stores),
      list(r3Token, {}, [storeA, 'not-a-store-id']),
    ]);
    for (const result of [unfiltered, mixed, otherStore, ownRows, forged]) expectOk(result, 200);
    expect(idsOf(unfiltered).sort()).toEqual([moneyId, paperId, v1Id].sort());
    expect(unfiltered.json.meta.pagination.total).toBe(3);
    expect(idsOf(mixed)).toEqual(idsOf(unfiltered));
    expect(mixed.json.meta.pagination.total).toBe(unfiltered.json.meta.pagination.total);
    expect(idsOf(otherStore)).toEqual([]);
    expect(otherStore.json.meta.pagination.total).toBe(0);
    expect(idsOf(ownRows)).toEqual([moneyId]);
    expect(ownRows.json.meta.pagination.total).toBe(1);
    expect(idsOf(forged)).toEqual(idsOf(unfiltered));
    expect(forged.json.meta.pagination.total).toBe(unfiltered.json.meta.pagination.total);
    expect(invalid.status).toBe(400);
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
    expect(phoneByDoor.json.data[0].counterpartyPhoneMasked).toBe(HIDDEN_PHONE);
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
    const paper = await list(adminToken, { contractType: 'PAPER_ARCHIVE' });
    expect(idsOf(paper)).toEqual([paperId]);
    const electronic = await list(adminToken, { contractType: 'STANDARD_ELECTRONIC' });
    expect(idsOf(electronic).sort()).toEqual([moneyId, v1Id].sort());
    const kindIgnored = await list(adminToken, { contractKind: '纸质' });
    expect(kindIgnored.json.meta.pagination.total).toBe(3);
    const renewal = await list(adminToken, { contractNature: 'RENEWAL' });
    expect(idsOf(renewal)).toEqual([]);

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

    const categorized = await list(adminToken, { contractCategory: '双方合同' });
    expect(categorized.json.meta.pagination.total).toBe(3);

    const started = await list(adminToken, { startDate: '2026-11-27', endDate: '2026-11-27' });
    expect(idsOf(started)).toEqual([moneyId]);

    // 日期类型切到「合同结束」时按 contractEnd 过滤，不再写死合同开始。
    const ended = await list(adminToken, { dateType: 'END', startDate: '2026-12-01', endDate: '2026-12-01' });
    expect(idsOf(ended)).toEqual([v1Id]);
    const endedStartedOnSameDay = await list(adminToken, {
      dateType: 'START',
      startDate: '2026-12-01',
      endDate: '2026-12-01',
    });
    expect(idsOf(endedStartedOnSameDay)).toEqual([]);

    const bySalesman = await list(adminToken, { keyword: salesmanName });
    expect(idsOf(bySalesman)).toEqual([moneyId]);
  });

  it('核心字段保护且全局查看开启时，姓名电话业务员和合同开始不能命中，到期排序退回默认顺序', async () => {
    await switchWork(adminToken, { mode: 'COMPANY' });
    const hidden = await mint({
      suffix: 'CORE',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: ['contract:treaty:view'],
      flags: {
        viewTenantsName: true,
        viewTenantsPhone: true,
        viewLeasePrice: true,
        viewTenantsDepositMoney: true,
        viewLeaseStarttime: true,
        viewLeaseEndtime: true,
        viewTenantsSalesmanName: true,
        viewTenantsContractNature: true,
      },
      core: {
        ...CORE_VISIBLE,
        tenantFields: {
          ...CORE_VISIBLE.tenantFields,
          tenantName: false,
          tenantPhone: false,
          salesmanName: false,
          startDate: false,
          endDate: false,
        },
        salesmanSelfBypass: true,
        creatorSelfBypass: false,
        butlerSelfBypass: false,
      },
      displayName: '测试-勿用 核心关',
    });
    await switchWork(hidden.token, { mode: 'STORE', storeId: storeA });
    const selfHousing = await createHousing(storeA, `HX${Date.now().toString().slice(-6)}`);
    const selfName = `测试-勿用 本人${Date.now().toString().slice(-4)}`;
    const selfPhone = '13800006731';
    const selfId = await registerTenant({
      roomId: selfHousing.roomId,
      housingId: selfHousing.housingId,
      name: selfName,
      phone: selfPhone,
      start: '2026-11-27',
      end: '2027-11-26',
      salesmanMemberId: hidden.memberId,
    });
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({ where: { id: selfId }, data: { salesmanMemberId: hidden.memberId } });
    });

    const coreWhere = {
      companyId_scopeType_scopeId_ruleDomain_ruleKey: {
        companyId: DEMO_IDS.companyAlpha,
        scopeType: 'COMPANY' as const,
        scopeId: DEMO_IDS.companyAlpha,
        ruleDomain: 'CRM_PROTECT' as const,
        ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
      },
    };
    const existing = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.businessRuleConfig.findUnique({ where: coreWhere, select: { rulePayload: true } }),
    );
    const savedPayload = existing?.rulePayload;
    expect(savedPayload !== null && typeof savedPayload === 'object' && !Array.isArray(savedPayload)).toBe(true);
    const previous = existing?.rulePayload;
    const payload = JSON.parse(JSON.stringify(previous)) as Record<string, { tenantFields?: Record<string, boolean>; salesmanSelfBypass?: boolean }>;
    for (const biz of ['WHOLE', 'JOINT', 'CENTRALIZED']) {
      payload[biz] = payload[biz] ?? { tenantFields: {} };
      payload[biz].tenantFields = {
        ...(payload[biz].tenantFields ?? {}),
        tenantName: true,
        tenantPhone: true,
        salesmanName: true,
        startDate: true,
        endDate: true,
      };
      payload[biz].salesmanSelfBypass = true;
    }
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.update({ where: coreWhere, data: { rulePayload: payload as never } });
    });
    try {
      const adminHit = await list(adminToken, { keyword: moneyName, storeId: storeA });
      expect(idsOf(adminHit)).toEqual([moneyId]);

      const byName = await list(hidden.token, { keyword: moneyName });
      expect(idsOf(byName)).toEqual([]);
      const byPhone = await list(hidden.token, { keyword: moneyPhone });
      expect(idsOf(byPhone)).toEqual([]);
      const bySalesman = await list(hidden.token, { keyword: salesmanName });
      expect(idsOf(bySalesman)).toEqual([]);
      const byDate = await list(hidden.token, { startDate: '2026-11-27', endDate: '2026-11-27' });
      expect(idsOf(byDate)).toEqual([selfId]);

      const plain = await list(hidden.token, {});
      const asc = await list(hidden.token, { expireSort: 'asc' });
      const desc = await list(hidden.token, { expireSort: 'desc' });
      expect(idsOf(asc)).toEqual(idsOf(plain));
      expect(idsOf(desc)).toEqual(idsOf(plain));
      const adminAsc = await list(adminToken, { storeId: storeA, expireSort: 'asc' });
      expect(idsOf(adminAsc)[0]).toBe(paperId);
      expect(idsOf(plain)[0]).not.toBe(paperId);

      const selfByName = await list(hidden.token, { keyword: selfName });
      expect(idsOf(selfByName)).toEqual([selfId]);
      const selfByPhone = await list(hidden.token, { keyword: selfPhone });
      expect(idsOf(selfByPhone)).toEqual([selfId]);

      const masked = await list(hidden.token, { keyword: moneyHouseCode });
      expect(idsOf(masked)).toEqual([moneyId]);
      expect(masked.json.data[0].counterpartyNameSnapshot).not.toBe(moneyName);
      expect(masked.json.data[0].contractStart).toBe('***');
      expect(masked.json.data[0].contractEnd).toBe('***');
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.businessRuleConfig.update({ where: coreWhere, data: { rulePayload: previous as never } });
      });
    }
  });

  it('全局查看全开、核心字段全关的角色，姓名电话业务员和合同开始全部不命中', async () => {
    await switchWork(adminToken, { mode: 'COMPANY' });
    const strict = await mint({
      suffix: 'STRICT',
      dataRange: 'STORE',
      storeId: storeA,
      authCodes: ['contract:treaty:view'],
      flags: {
        viewTenantsName: true,
        viewTenantsPhone: true,
        viewLeasePrice: true,
        viewTenantsDepositMoney: true,
        viewLeaseStarttime: true,
        viewLeaseEndtime: true,
        viewTenantsSalesmanName: true,
        viewTenantsContractNature: true,
      },
      core: {
        ...CORE_VISIBLE,
        tenantFields: {
          ...CORE_VISIBLE.tenantFields,
          tenantName: false,
          tenantPhone: false,
          salesmanName: false,
          startDate: false,
          endDate: false,
        },
        creatorSelfBypass: false,
        salesmanSelfBypass: false,
        butlerSelfBypass: false,
      },
      displayName: '测试-勿用 全关',
    });
    const tag = Date.now().toString().slice(-6);
    const housing = await createHousing(storeA, `SC${tag}`);
    const ownName = `测试-勿用 全关租客${tag}`;
    const ownPhone = '13800006741';
    const ownId = await registerTenant({
      roomId: housing.roomId,
      housingId: housing.housingId,
      name: ownName,
      phone: ownPhone,
      start: '2026-11-27',
      end: '2027-11-26',
      salesmanMemberId: strict.memberId,
    });

    const coreWhere = {
      companyId_scopeType_scopeId_ruleDomain_ruleKey: {
        companyId: DEMO_IDS.companyAlpha,
        scopeType: 'COMPANY' as const,
        scopeId: DEMO_IDS.companyAlpha,
        ruleDomain: 'CRM_PROTECT' as const,
        ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
      },
    };
    const existing = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.businessRuleConfig.findUnique({ where: coreWhere, select: { rulePayload: true } }),
    );
    const previous = existing?.rulePayload;
    const payload = JSON.parse(JSON.stringify(previous)) as Record<string, { tenantFields?: Record<string, boolean>; salesmanSelfBypass?: boolean }>;
    for (const biz of ['WHOLE', 'JOINT', 'CENTRALIZED']) {
      payload[biz] = payload[biz] ?? { tenantFields: {} };
      payload[biz].tenantFields = {
        ...(payload[biz].tenantFields ?? {}),
        tenantName: true,
        tenantPhone: true,
        salesmanName: true,
        startDate: true,
        endDate: true,
      };
      payload[biz].salesmanSelfBypass = false;
    }
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.update({ where: coreWhere, data: { rulePayload: payload as never } });
    });
    try {
      await switchWork(strict.token, { mode: 'STORE', storeId: storeA });
      const visible = await list(strict.token, { keyword: housing.houseCode });
      expect(idsOf(visible)).toEqual([ownId]);
      expect(visible.json.data[0].counterpartyNameSnapshot).not.toBe(ownName);
      expect(visible.json.data[0].contractStart).toBe('***');

      const byName = await list(strict.token, { keyword: ownName });
      expect(idsOf(byName)).toEqual([]);
      const byPhone = await list(strict.token, { keyword: ownPhone });
      expect(idsOf(byPhone)).toEqual([]);
      const bySalesman = await list(strict.token, { keyword: '测试-勿用 全关' });
      expect(idsOf(bySalesman)).toEqual([]);
      const byDate = await list(strict.token, { startDate: '2026-11-27', endDate: '2026-11-27' });
      expect(idsOf(byDate)).toEqual([]);

      const plain = await list(strict.token, {});
      const asc = await list(strict.token, { expireSort: 'asc' });
      const desc = await list(strict.token, { expireSort: 'desc' });
      expect(idsOf(asc)).toEqual(idsOf(plain));
      expect(idsOf(desc)).toEqual(idsOf(plain));

      const adminAsc = await list(adminToken, { storeId: storeA, expireSort: 'asc' });
      expect(idsOf(adminAsc)[0]).toBe(paperId);
      expect(idsOf(plain)[0]).not.toBe(paperId);
    } finally {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.businessRuleConfig.update({ where: coreWhere, data: { rulePayload: previous as never } });
      });
    }
  });

  it('v1 待签字的退房换房续约接口返回 409 且状态不变，v2 待签字通过操作门', async () => {
    await switchWork(adminToken, { mode: 'COMPANY' });
    const stamp = Date.now().toString().slice(-6);
    async function unsigned(tag: string, phone: string) {
      const housing = await createHousing(storeA, tag);
      const id = await registerTenant({
        roomId: housing.roomId,
        housingId: housing.housingId,
        name: `测试-勿用 门${tag}`,
        phone,
        start: '2026-11-27',
        end: '2027-11-26',
      });
      const detail = await req('GET', `/api/v1/contracts/${id}`, { token: adminToken });
      expectOk(detail, 200);
      return { id, version: detail.json.data.version as number };
    }
    const old = await unsigned(`V1${stamp}`, '13800006732');
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.contractTreaty.update({ where: { id: old.id }, data: { lifecycleVersion: 1 } });
    });
    const vacant = await createHousing(storeA, `EX${stamp}`);
    const checkoutBody = {
      actualCheckoutDate: '2026-11-28',
      checkoutTypeCode: 'normal_expire',
      refundAccountName: '测试-勿用 张三',
      refundBankName: '中国工商银行',
      refundAccountNo: '6222000000000000',
      adjustments: [],
      version: old.version,
    };
    const renewBody = {
      newContractEnd: '2028-11-26',
      newRentPrice: MONEY,
      newDepositMoney: MONEY,
      paymentMethodCode: 'monthly',
      freeRentDays: 0,
      version: old.version,
    };
    const exchangeBody = {
      targetRoomId: vacant.roomId,
      exchangeDate: '2026-11-28',
      newRentPrice: MONEY,
      newDepositMoney: MONEY,
      paymentMethodCode: 'monthly',
      mode: 'RE_SIGN',
      serviceFee: '0.00',
      version: old.version,
    };
    const checkoutDenied = await req('POST', `/api/v1/contracts/${old.id}/checkout`, { token: adminToken, body: checkoutBody });
    const renewDenied = await req('POST', `/api/v1/contracts/${old.id}/renew`, { token: adminToken, body: renewBody });
    const exchangeDenied = await req('POST', `/api/v1/contracts/${old.id}/exchange`, { token: adminToken, body: exchangeBody });
    expect(checkoutDenied.status).toBe(409);
    expect(renewDenied.status).toBe(409);
    expect(exchangeDenied.status).toBe(409);
    const still = await req('GET', `/api/v1/contracts/${old.id}`, { token: adminToken });
    expectOk(still, 200);
    expect(still.json.data.contractStatus).toBe('TO_BE_SIGNED');
    expect(still.json.data.version).toBe(old.version);

    const checkoutContract = await unsigned(`C2${stamp}`, '13800006733');
    const checked = await req('POST', `/api/v1/contracts/${checkoutContract.id}/checkout`, {
      token: adminToken,
      body: { ...checkoutBody, version: checkoutContract.version },
    });
    expect(checked.status).toBe(200);

    const renewContract = await unsigned(`C3${stamp}`, '13800006734');
    const renewed = await req('POST', `/api/v1/contracts/${renewContract.id}/renew`, {
      token: adminToken,
      body: { ...renewBody, version: renewContract.version },
    });
    expect(renewed.status).toBe(201);
    if (typeof renewed.json?.data?.id === 'string') createdContractIds.push(renewed.json.data.id);

    const exchangeContract = await unsigned(`C4${stamp}`, '13800006735');
    const payable = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, tx => tx.financeBill.findMany({
      where: { contractId: exchangeContract.id, OR: [{ billTerm: '押金' }, { billPeriodStart: new Date('2026-11-27') }] },
    }));
    expect(payable).toHaveLength(2);
    for (const bill of payable) {
      const collected = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, { token: adminToken,
        headers: { 'idempotency-key': `321-${bill.id}` },
        body: { tradeAmount: bill.debtAmount.toFixed(2), paymentMethodCode: 'CASH', transactionAt: '2026-11-27T08:00:00Z',
          evidencePictureUrls: [], version: bill.version } });
      expectOk(collected, 200);
      exchangeReceiptIds.push(collected.json.data.id);
    }
    const exchanged = await req('POST', `/api/v1/contracts/${exchangeContract.id}/exchange`, {
      token: adminToken,
      body: { ...exchangeBody, targetRoomId: vacant.roomId, version: exchangeContract.version },
    });
    expect(exchanged.status).toBe(200);
    if (typeof exchanged.json?.data?.id === 'string') createdContractIds.push(exchanged.json.data.id);
  });
});

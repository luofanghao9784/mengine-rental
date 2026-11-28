import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import {
  RESERVE_CUSTOMER_EXPORT_HEADERS,
  RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
  RESERVE_CUSTOMER_SOURCE_ALL_LABEL,
  buildReserveCustomerEditPatch,
  reserveCustomerRowToEditFormSnapshot,
} from '@mengine/contracts';
import { hashPassword } from '@mengine/domain-rules';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireSeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for reserve-customer-qft.spec.ts');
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
 * 第 3 批 PR17 储备客源：权限清单 1–12、求租 / 求购过滤、电话只出掩码且非超管搜索不命中、
 * 掩码写回 400、导出同口径、响应不含 phoneEncrypted。
 * 假数据统一带「测试-勿用」前缀，afterAll 清理。
 */
describe('储备客源对齐全房通（第3批 PR17）', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken = '';
  let betaAdminToken = '';
  let r2FinanceToken = '';
  let r3StoreMgrToken = '';
  let r4SelfToken = '';
  let r6NoAmountToken = '';
  let r7NoLeaseToken = '';
  let r8OtherStoreToken = '';
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  const createdCustomerIds: string[] = [];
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
    storeId: string;
    departmentId: string;
    dataRange: 'SELF' | 'STORE' | 'COMPANY';
    authCodes: string[];
    fieldMaskingConfig?: Record<string, boolean>;
    visibleRangePolicy?: Record<string, unknown>;
  }

  /** 按 PR 清单造临时职位 + 成员账号，afterAll 清理。 */
  async function createRole(spec: RoleSpec): Promise<string> {
    const posRes = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `QFT-RC-${tag}-${spec.label}`,
        roleName: `测试-勿用 储备客源-${spec.label}-${tag}`,
        dataRange: spec.dataRange,
        viewHousingDataMode: 1,
        authCodes: spec.authCodes,
        fieldMaskingConfig: spec.fieldMaskingConfig ?? {},
        corePermissions: {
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
    const memberId = randomUUID();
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
          userNumber: `QFTRC${tag}${spec.label}`.slice(0, 32),
          departmentId: spec.departmentId,
          storeId: spec.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    return login(spec.account, DEMO_IDS.companyAlpha);
  }

  function newPhone(): string {
    return `139${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;
  }

  function qftBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      storeId: DEMO_IDS.storePudong,
      clientSurname: `测试-勿用 客户${tag}${randomUUID().slice(0, 4)}`,
      salutation: '先生',
      contactType: 'PHONE',
      dataSource: '手动录入',
      phone: newPhone(),
      seekRentAddress: `测试-勿用 求租位置 ${tag}`,
      rentScope: 'WHOLE',
      layoutRooms: '2室',
      purposeCode: '自住',
      minArea: '30',
      maxArea: '60',
      minMoney: '1000.00',
      maxMoney: '2000.00',
      urgencyLevel: 'HIGH',
      sourceChannelCode: '58同城',
      publicOrPrivate: 1,
      ...overrides,
    };
  }

  async function createCustomer(
    token: string,
    overrides: Record<string, unknown> = {},
  ): Promise<{ id: string; body: Record<string, unknown>; sent: Record<string, unknown> }> {
    const sent = qftBody(overrides);
    const res = await req('POST', '/api/v1/crm/reserve-customers', { token, body: sent });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const id = res.json.data.id as string;
    createdCustomerIds.push(id);
    return { id, body: res.json.data as Record<string, unknown>, sent };
  }

  interface CustomerRow {
    id: string;
    storeId: string;
    clientSurname: string;
    demandKind: string;
    contactType: string | null;
    dataSource: string;
    rentScope: string;
    businessType: string | null;
    demandTypeCode?: string | null;
    layoutRooms: string | null;
    purposeCode: string | null;
    sourceChannelCode?: string | null;
    seekRentAddress?: string | null;
    minArea: string | null;
    maxArea: string | null;
    minMoney: string | null;
    maxMoney: string | null;
    urgencyLevel: string | null;
    createdByMemberId: string | null;
    createdByName: string | null;
    salesmanMemberId: string | null;
    salesmanName: string | null;
    followUpCount: number;
    storeName: string;
    phoneMasked: string | null;
    rentTypeLabel?: string;
    layoutLabel?: string;
    sourceChannelLabel?: string;
    purposeLabel?: string;
  }

  async function listCustomers(token: string, query = ''): Promise<CustomerRow[]> {
    const res = await req('GET', `/api/v1/crm/reserve-customers?pageSize=100${query ? `&${query}` : ''}`, { token });
    expect(res.status).toBe(200);
    return res.json.data as CustomerRow[];
  }

  function listRowToEditSnapshot(row: CustomerRow) {
    return reserveCustomerRowToEditFormSnapshot({
      storeId: row.storeId,
      salesmanMemberId: row.salesmanMemberId,
      sourceChannelCode: row.sourceChannelCode,
      clientSurname: row.clientSurname,
      contactType: row.contactType,
      businessType: row.businessType,
      rentScope: row.rentScope,
      demandTypeCode: row.demandTypeCode,
      layoutRooms: row.layoutRooms,
      purposeCode: row.purposeCode,
      minArea: row.minArea,
      maxArea: row.maxArea,
      minMoney: row.minMoney,
      maxMoney: row.maxMoney,
      urgencyLevel: row.urgencyLevel,
      seekRentAddress: row.seekRentAddress,
    });
  }

  function sheetRows(raw: Buffer): Array<Array<string | number>> {
    const wb = XLSX.read(raw, { type: 'buffer' });
    return XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  }

  async function exportSurnames(token: string, query = ''): Promise<string[]> {
    const res = await req('GET', `/api/v1/crm/reserve-customers/export${query ? `?${query}` : ''}`, { token });
    expect(res.status).toBe(200);
    return sheetRows(res.raw)
      .slice(1)
      .map((r) => String(r[1] ?? ''));
  }

  async function rawRow(id: string) {
    return prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => tx.reserveCustomer.findUniqueOrThrow({ where: { id } }));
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
    const adminCompanyScope = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect(adminCompanyScope.status).toBe(200);
    betaAdminToken = await login('admin@demo.local', DEMO_IDS.companyBeta);

    const leaseView = 'lease:housing:view';
    const leaseWrite = 'lease:housing:write';
    const batchCode = 'reserve_bacth_editsalesman';

    r2FinanceToken = await createRole({
      label: 'R2财务',
      account: `test.rc.r2.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      dataRange: 'COMPANY',
      authCodes: [leaseView, leaseWrite],
    });

    r3StoreMgrToken = await createRole({
      label: 'R3店长',
      account: `test.rc.r3.${tag}@demo.local`,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      dataRange: 'STORE',
      authCodes: [leaseView, leaseWrite, batchCode],
      visibleRangePolicy: { canSeeCityIds: [DEMO_IDS.cityShanghai], canSeeStoreIds: [DEMO_IDS.storeXuhui] },
    });

    r4SelfToken = await createRole({
      label: 'R4业务员',
      account: `test.rc.r4.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'SELF',
      authCodes: [leaseView, leaseWrite],
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });

    r6NoAmountToken = await createRole({
      label: 'R6只读',
      account: `test.rc.r6.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: [leaseView],
      fieldMaskingConfig: { viewHouseJoePrice: false },
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });

    r7NoLeaseToken = await createRole({
      label: 'R7无权限',
      account: `test.rc.r7.${tag}@demo.local`,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      dataRange: 'STORE',
      authCodes: ['home_page_manage'],
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storePudong] },
    });

    r8OtherStoreToken = await createRole({
      label: 'R8他店',
      account: `test.rc.r8.${tag}@demo.local`,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      dataRange: 'STORE',
      authCodes: [leaseView, leaseWrite],
      visibleRangePolicy: { canSeeStoreIds: [DEMO_IDS.storeXuhui] },
    });
  });

  afterAll(async () => {
    for (const id of createdCustomerIds) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.reserveCustomer.deleteMany({ where: { id } });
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

  it('清单1 R1超管录入求租后列表含全部新列、导出16列且与列表一致', async () => {
    const created = await createCustomer(adminToken, {
      groupId: DEMO_IDS.groupPudongA,
      contactType: 'WECHAT',
      dataSource: '58同城',
    });
    expect(created.body.demandKind).toBe('RENT');
    expect(created.body.createdByMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
    expect(created.body.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

    const row = (await listCustomers(adminToken)).find((r) => r.id === created.id)!;
    expect(row.demandKind).toBe('RENT');
    expect(row.contactType).toBe('WECHAT');
    expect(row.dataSource).toBe('58同城');
    expect(row.rentScope).toBe('WHOLE');
    expect(row.businessType).toBe('WHOLE');
    expect(row.layoutRooms).toBe('2室');
    expect(row.purposeCode).toBe('自住');
    expect(row.minArea).toBe('30.00');
    expect(row.maxArea).toBe('60.00');
    expect(row.minMoney).toBe('1000.00');
    expect(row.maxMoney).toBe('2000.00');
    expect(row.urgencyLevel).toBe('HIGH');
    expect(row.createdByMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
    expect(typeof row.createdByName).toBe('string');
    expect(row.salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
    expect(typeof row.salesmanName).toBe('string');
    expect(row.followUpCount).toBe(0);
    expect(row.storeName).toContain('浦东');

    const exportRes = await req('GET', '/api/v1/crm/reserve-customers/export', { token: adminToken });
    expect(exportRes.status).toBe(200);
    const rows = sheetRows(exportRes.raw);
    expect(rows[0]).toEqual([...RESERVE_CUSTOMER_EXPORT_HEADERS]);
    const line = rows.slice(1).find((r) => r[1] === created.sent.clientSurname)!;
    expect(line[2]).toBe(created.sent.seekRentAddress);
    expect(line[3]).toBe('整租');
    expect(line[4]).toBe('2室');
    expect(line[5]).toBe('30.00-60.00');
    expect(line[6]).toBe('1000.00-2000.00');
    expect(line[7]).toBe('58同城');
    expect(line[8]).toBe('自住');
    expect(line[10]).toBe('着急');
    expect(line[11]).toBe(0);
    expect(line[12]).toBe('跟进中');
    expect(line[13]).toBe('58同城');

    // 公客 / 私客切换后价格与面积区间不变（验收表第 3 节）。
    const toPublic = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
      token: adminToken,
      body: { publicOrPrivate: 2 },
    });
    expect(toPublic.status).toBe(200);
    const after = (await listCustomers(adminToken)).find((r) => r.id === created.id)!;
    expect([after.minArea, after.maxArea, after.minMoney, after.maxMoney]).toEqual([
      '30.00',
      '60.00',
      '1000.00',
      '2000.00',
    ]);
  });

  it('清单1 筛选：demandKind、purposeCode、groupId、clientSurname、onlyMine 各自生效', async () => {
    const mine = await createCustomer(adminToken, {
      groupId: DEMO_IDS.groupPudongA,
      purposeCode: '办公',
      clientSurname: `测试-勿用 筛选甲${tag}`,
    });
    const other = await createCustomer(adminToken, {
      groupId: DEMO_IDS.groupPudongB,
      purposeCode: '宿舍',
      clientSurname: `测试-勿用 筛选乙${tag}`,
    });

    const byPurpose = (await listCustomers(adminToken, `purposeCode=${encodeURIComponent('办公')}`)).map((r) => r.id);
    expect(byPurpose).toContain(mine.id);
    expect(byPurpose).not.toContain(other.id);

    const byGroup = (await listCustomers(adminToken, `groupId=${DEMO_IDS.groupPudongB}`)).map((r) => r.id);
    expect(byGroup).toContain(other.id);
    expect(byGroup).not.toContain(mine.id);

    const bySurname = (await listCustomers(adminToken, `clientSurname=${encodeURIComponent(`筛选甲${tag}`)}`)).map(
      (r) => r.id,
    );
    expect(bySurname).toEqual([mine.id]);

    const rent = (await listCustomers(adminToken, 'demandKind=RENT')).map((r) => r.id);
    expect(rent).toContain(mine.id);
    const buy = (await listCustomers(adminToken, 'demandKind=BUY')).map((r) => r.id);
    expect(buy).not.toContain(mine.id);

    const badKind = await req('GET', '/api/v1/crm/reserve-customers?demandKind=XXX', { token: adminToken });
    expect(badKind.status).toBe(400);

    // onlyMine = 业务员或跟进人是自己；转给别人后不再是「我的客源」。
    const adminOnlyMine = (await listCustomers(adminToken, 'onlyMine=true')).map((r) => r.id);
    expect(adminOnlyMine).toContain(mine.id);
    const r2Mine = (await listCustomers(r2FinanceToken, 'onlyMine=true')).map((r) => r.id);
    expect(r2Mine).not.toContain(mine.id);

    // 只有跟进人是自己（业务员不是）也算「我的客源」。
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const r2 = await tx.companyMember.findFirstOrThrow({ where: { userNumber: `QFTRC${tag}R2财务`.slice(0, 32) } });
      await tx.reserveCustomer.update({ where: { id: mine.id }, data: { followerMemberId: r2.id } });
    });
    const r2MineAfter = (await listCustomers(r2FinanceToken, 'onlyMine=true')).map((r) => r.id);
    expect(r2MineAfter).toContain(mine.id);
  });

  it('清单2 R2公司财务在全公司范围看到两店，单店工作范围下不含他店', async () => {
    const pudong = await createCustomer(adminToken, { storeId: DEMO_IDS.storePudong });
    const xuhui = await createCustomer(adminToken, { storeId: DEMO_IDS.storeXuhui });

    const toCompany = await req('PUT', '/api/v1/auth/work-context', { token: r2FinanceToken, body: { mode: 'COMPANY' } });
    expect(toCompany.status).toBe(200);
    const companyIds = (await listCustomers(r2FinanceToken)).map((r) => r.id);
    expect(companyIds).toContain(pudong.id);
    expect(companyIds).toContain(xuhui.id);

    const switchRes = await req('PUT', '/api/v1/auth/work-context', {
      token: r2FinanceToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
    });
    expect(switchRes.status).toBe(200);
    const singleIds = (await listCustomers(r2FinanceToken)).map((r) => r.id);
    expect(singleIds).toContain(pudong.id);
    expect(singleIds).not.toContain(xuhui.id);
    expect(await exportSurnames(r2FinanceToken)).not.toContain(xuhui.sent.clientSurname);
  });

  it('清单3 R3店长本店可见、他店私客不可见、传他店 storeId 403', async () => {
    const xuhuiPrivate = await createCustomer(adminToken, { storeId: DEMO_IDS.storeXuhui });
    const pudongPrivate = await createCustomer(adminToken, { storeId: DEMO_IDS.storePudong });
    const pudongPublic = await createCustomer(adminToken, { storeId: DEMO_IDS.storePudong, publicOrPrivate: 2 });

    const ids = (await listCustomers(r3StoreMgrToken)).map((r) => r.id);
    expect(ids).toContain(xuhuiPrivate.id);
    expect(ids).not.toContain(pudongPrivate.id);
    // 公客只在可见门店范围内放行，不跨店泄露。
    expect(ids).not.toContain(pudongPublic.id);

    const foreignStore = await req('GET', `/api/v1/crm/reserve-customers?storeId=${DEMO_IDS.storePudong}`, {
      token: r3StoreMgrToken,
    });
    expect(foreignStore.status).toBe(403);
    const foreignExport = await req('GET', `/api/v1/crm/reserve-customers/export?storeId=${DEMO_IDS.storePudong}`, {
      token: r3StoreMgrToken,
    });
    expect(foreignExport.status).toBe(403);
  });

  it('清单4 R4业务员列表与导出只含自己名下与公客，看不到他人私客', async () => {
    const mine = await createCustomer(r4SelfToken, { clientSurname: `测试-勿用 我的${tag}` });
    const othersPrivate = await createCustomer(adminToken, { clientSurname: `测试-勿用 他人私客${tag}` });
    const publicPool = await createCustomer(adminToken, {
      clientSurname: `测试-勿用 公客${tag}`,
      publicOrPrivate: 2,
    });

    const ids = (await listCustomers(r4SelfToken)).map((r) => r.id);
    expect(ids).toContain(mine.id);
    expect(ids).toContain(publicPool.id);
    expect(ids).not.toContain(othersPrivate.id);

    const exported = await exportSurnames(r4SelfToken);
    expect(exported).toContain(mine.sent.clientSurname);
    expect(exported).toContain(publicPool.sent.clientSurname);
    expect(exported).not.toContain(othersPrivate.sent.clientSurname);

    const bySurname = await listCustomers(r4SelfToken, `clientSurname=${encodeURIComponent(`他人私客${tag}`)}`);
    expect(bySurname).toHaveLength(0);

    const rankings = await req('GET', '/api/v1/crm/rankings', { token: r4SelfToken });
    expect(rankings.status).toBe(200);
    expect(JSON.stringify(rankings.json.data)).not.toContain(`他人私客${tag}`);
  });

  it('清单5 电话只出掩码；响应与导出无明文与 phoneEncrypted；非超管按电话搜索不命中', async () => {
    const phone = newPhone();
    const created = await createCustomer(adminToken, { phone, clientSurname: `测试-勿用 电话${tag}` });
    expect(JSON.stringify(created.body)).not.toContain('phoneEncrypted');
    expect(JSON.stringify(created.body)).not.toContain(phone);

    const listRes = await req('GET', '/api/v1/crm/reserve-customers?pageSize=100', { token: adminToken });
    const serialized = listRes.raw.toString('utf8');
    expect(serialized).not.toContain('phoneEncrypted');
    expect(serialized).not.toContain('phoneHash');
    expect(serialized).not.toContain(phone);
    const row = (listRes.json.data as CustomerRow[]).find((r) => r.id === created.id)!;
    expect(row.phoneMasked).toBe(`${phone.slice(0, 3)}****${phone.slice(-4)}`);
    expect('phoneEncrypted' in row).toBe(false);

    const patchRes = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
      token: adminToken,
      body: { urgencyLevel: 'LOW' },
    });
    expect(patchRes.status).toBe(200);
    expect(JSON.stringify(patchRes.json)).not.toContain('phoneEncrypted');

    const exportRes = await req('GET', '/api/v1/crm/reserve-customers/export', { token: adminToken });
    expect(exportRes.raw.toString('latin1')).not.toContain(phone);
    expect(sheetRows(exportRes.raw).flat().map(String)).not.toContain(phone);

    // 超管：完整电话精确命中；其他角色：同一个电话查不到，与有没有这个客户无关。
    const superHit = await listCustomers(adminToken, `phone=${phone}`);
    expect(superHit.map((r) => r.id)).toEqual([created.id]);
    const superMiss = await listCustomers(adminToken, `phone=${newPhone()}`);
    expect(superMiss).toHaveLength(0);

    await req('PUT', '/api/v1/auth/work-context', { token: r2FinanceToken, body: { mode: 'COMPANY' } });
    const nonSuperExisting = await listCustomers(r2FinanceToken, `phone=${phone}`);
    const nonSuperMissing = await listCustomers(r2FinanceToken, `phone=${newPhone()}`);
    expect(nonSuperExisting).toHaveLength(0);
    expect(nonSuperMissing).toHaveLength(0);
    const nonSuperExport = await exportSurnames(r2FinanceToken, `phone=${phone}`);
    expect(nonSuperExport).toHaveLength(0);

    const dbRow = await rawRow(created.id);
    expect(dbRow.phoneEncrypted).toBeTruthy();
    expect(dbRow.phoneEncrypted).not.toContain(phone);
  });

  it('清单6 价格与面积区间对有查看权限的 R6 可见（内部约定不遮蔽）', async () => {
    const created = await createCustomer(adminToken, { clientSurname: `测试-勿用 预算${tag}` });
    const row = (await listCustomers(r6NoAmountToken)).find((r) => r.id === created.id)!;
    expect(row.minMoney).toBe('1000.00');
    expect(row.maxMoney).toBe('2000.00');
    expect(row.minArea).toBe('30.00');
    expect(row.maxArea).toBe('60.00');
    expect(row.phoneMasked).toMatch(/\*{4}/);
  });

  it('清单7 编辑与录入提交掩码电话 400，真值不变；其他新字段可编辑', async () => {
    const phone = newPhone();
    const created = await createCustomer(adminToken, { phone, clientSurname: `测试-勿用 写回${tag}` });
    const before = await rawRow(created.id);

    const masked = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
      token: adminToken,
      body: { phone: `${phone.slice(0, 3)}****${phone.slice(-4)}` },
    });
    expect(masked.status).toBe(400);
    const stars = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
      token: adminToken,
      body: { phone: '***' },
    });
    expect(stars.status).toBe(400);

    const afterMasked = await rawRow(created.id);
    expect(afterMasked.phoneEncrypted).toBe(before.phoneEncrypted);
    expect(afterMasked.phoneHash).toBe(before.phoneHash);
    expect(afterMasked.phoneMasked).toBe(before.phoneMasked);

    const createMasked = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({ phone: '139****0000' }),
    });
    expect(createMasked.status).toBe(400);

    const edit = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
      token: adminToken,
      body: {
        rentScope: 'JOINT',
        layoutRooms: '3室',
        purposeCode: '办公',
        contactType: 'QQ',
        dataSource: '闲鱼',
        minArea: '40',
        maxArea: '80.5',
      },
    });
    expect(edit.status).toBe(200);
    const after = await rawRow(created.id);
    expect(after.businessType).toBe('JOINT');
    expect(after.demandTypeCode).toBe('3室');
    expect(after.purposeCode).toBe('办公');
    expect(after.contactType).toBe('QQ');
    expect(after.dataSource).toBe('闲鱼');
    expect(after.minArea?.toString()).toBe('40');
    expect(after.maxArea?.toString()).toBe('80.5');
    expect(after.phoneHash).toBe(before.phoneHash);

    const badArea = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
      token: adminToken,
      body: { minArea: '100' },
    });
    expect(badArea.status).toBe(400);
  });

  it('B1 旧口径 CENTRALIZED+join_demand 仅改着急程度不丢 businessType 与 demandTypeCode', async () => {
    const phone = newPhone();
    const created = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 B1-${tag}`,
        phone,
        businessType: 'CENTRALIZED',
        demandTypeCode: 'join_demand',
        sourceChannelCode: 'mini_program',
        purposeCode: 'lease_self_occupation',
        minMoney: '1000.00',
        maxMoney: '2000.00',
        urgencyLevel: 'HIGH',
        publicOrPrivate: 1,
      },
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    createdCustomerIds.push(created.json.data.id);
    const listed = (await listCustomers(adminToken)).find((r) => r.id === created.json.data.id)!;
    expect(listed.rentTypeLabel).toBe('集中（旧口径）');
    expect(listed.layoutLabel).toBe('合租求租（旧口径）');

    const listedRow = (await listCustomers(adminToken)).find((r) => r.id === created.json.data.id)!;
    const baseline = listRowToEditSnapshot(listedRow);
    const patchOnly = await req('PATCH', `/api/v1/crm/reserve-customers/${created.json.data.id}`, {
      token: adminToken,
      body: buildReserveCustomerEditPatch({ ...baseline, urgencyLevel: 'LOW' }, baseline),
    });
    expect(patchOnly.status).toBe(200);
    const raw = await rawRow(created.json.data.id);
    expect(raw.businessType).toBe('CENTRALIZED');
    expect(raw.demandTypeCode).toBe('join_demand');
    expect(raw.purposeCode).toBe('lease_self_occupation');
  });

  it('B5 前端 diff 编辑：用途 null 与映射表外码只改着急程度时 purposeCode 不变', async () => {
    const phoneNull = newPhone();
    const nullPurpose = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 B5-null-${tag}`,
        phone: phoneNull,
        businessType: 'WHOLE',
        demandTypeCode: '2室',
        sourceChannelCode: 'walk_in',
        minMoney: '1000.00',
        maxMoney: '2000.00',
        publicOrPrivate: 1,
      },
    });
    expect(nullPurpose.status).toBe(201);
    createdCustomerIds.push(nullPurpose.json.data.id);
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.update({
        where: { id: nullPurpose.json.data.id },
        data: { purposeCode: null },
      });
    });
    let row = (await listCustomers(adminToken)).find((r) => r.id === nullPurpose.json.data.id)!;
    const baseNull = listRowToEditSnapshot({ ...row, purposeCode: null });
    const patchNull = await req('PATCH', `/api/v1/crm/reserve-customers/${row.id}`, {
      token: adminToken,
      body: buildReserveCustomerEditPatch({ ...baseNull, urgencyLevel: 'LOW' }, baseNull),
    });
    expect(patchNull.status).toBe(200);
    expect((await rawRow(row.id)).purposeCode).toBeNull();

    const phoneXyz = newPhone();
    const xyz = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 B5-xyz-${tag}`,
        phone: phoneXyz,
        businessType: 'WHOLE',
        demandTypeCode: '2室',
        purposeCode: 'lease_xyz',
        minMoney: '1000.00',
        maxMoney: '2000.00',
        publicOrPrivate: 1,
      },
    });
    expect(xyz.status).toBe(201);
    createdCustomerIds.push(xyz.json.data.id);
    row = (await listCustomers(adminToken)).find((r) => r.id === xyz.json.data.id)!;
    const baseXyz = listRowToEditSnapshot(row);
    const patchXyz = await req('PATCH', `/api/v1/crm/reserve-customers/${row.id}`, {
      token: adminToken,
      body: buildReserveCustomerEditPatch({ ...baseXyz, urgencyLevel: 'MEDIUM' }, baseXyz),
    });
    expect(patchXyz.status).toBe(200);
    expect((await rawRow(row.id)).purposeCode).toBe('lease_xyz');

    const bad = await req('PATCH', `/api/v1/crm/reserve-customers/${row.id}`, {
      token: adminToken,
      body: { purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL },
    });
    expect(bad.status).toBe(400);
  });

  it('B6 用户主动 rentScope ANY 与 layoutRooms 修改落库', async () => {
    const phone = newPhone();
    const created = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 B6-${tag}`,
        phone,
        businessType: 'CENTRALIZED',
        demandTypeCode: 'join_demand',
        minMoney: '1000.00',
        maxMoney: '2000.00',
        publicOrPrivate: 1,
      },
    });
    expect(created.status).toBe(201);
    createdCustomerIds.push(created.json.data.id);
    const anyRes = await req('PATCH', `/api/v1/crm/reserve-customers/${created.json.data.id}`, {
      token: adminToken,
      body: { rentScope: 'ANY' },
    });
    expect(anyRes.status).toBe(200);
    expect((await rawRow(created.json.data.id)).businessType).toBeNull();

    const phone2 = newPhone();
    const created2 = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 B6-layout-${tag}`,
        phone: phone2,
        businessType: 'CENTRALIZED',
        demandTypeCode: 'join_demand',
        minMoney: '1000.00',
        maxMoney: '2000.00',
        publicOrPrivate: 1,
      },
    });
    expect(created2.status).toBe(201);
    createdCustomerIds.push(created2.json.data.id);
    const row2 = (await listCustomers(adminToken)).find((r) => r.id === created2.json.data.id)!;
    const base2 = listRowToEditSnapshot(row2);
    const layoutPatch = await req('PATCH', `/api/v1/crm/reserve-customers/${row2.id}`, {
      token: adminToken,
      body: buildReserveCustomerEditPatch({ ...base2, layoutRooms: '2室' }, base2),
    });
    expect(layoutPatch.status).toBe(200);
    expect((await rawRow(row2.id)).demandTypeCode).toBe('2室');
  });

  it('B7 录入与编辑拒绝占位文案；新行不得改为集中；来源 PATCH 落库（MF7b/MF11）', async () => {
    const qftPurpose = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({ purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL }),
    });
    expect(qftPurpose.status).toBe(400);

    const qftSource = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({ sourceChannelCode: RESERVE_CUSTOMER_SOURCE_ALL_LABEL }),
    });
    expect(qftSource.status).toBe(400);

    const qftLayout = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({ layoutRooms: '合租求租（旧口径）' }),
    });
    expect(qftLayout.status).toBe(400);

    const qftAddr = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({ seekRentAddress: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL }),
    });
    expect(qftAddr.status).toBe(400);

    const legacyLayout = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 B7-legacy-${tag}`,
        phone: newPhone(),
        businessType: 'WHOLE',
        demandTypeCode: '合租求租（旧口径）',
        minMoney: '1000.00',
        maxMoney: '2000.00',
        publicOrPrivate: 1,
      },
    });
    expect(legacyLayout.status).toBe(400);

    const legacyPurpose = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 B7-legacy-p-${tag}`,
        phone: newPhone(),
        businessType: 'WHOLE',
        demandTypeCode: '2室',
        purposeCode: RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
        minMoney: '1000.00',
        maxMoney: '2000.00',
        publicOrPrivate: 1,
      },
    });
    expect(legacyPurpose.status).toBe(400);

    const fresh = await createCustomer(adminToken, { clientSurname: `测试-勿用 B7-whole-${tag}` });
    const centralizedBt = await req('PATCH', `/api/v1/crm/reserve-customers/${fresh.id}`, {
      token: adminToken,
      body: { businessType: 'CENTRALIZED' },
    });
    expect(centralizedBt.status).toBe(400);
    expect((await rawRow(fresh.id)).businessType).toBe('WHOLE');

    const centralizedRs = await req('PATCH', `/api/v1/crm/reserve-customers/${fresh.id}`, {
      token: adminToken,
      body: { rentScope: 'CENTRALIZED' },
    });
    expect(centralizedRs.status).toBe(400);

    const srcPatch = await req('PATCH', `/api/v1/crm/reserve-customers/${fresh.id}`, {
      token: adminToken,
      body: { sourceChannelCode: '闲鱼' },
    });
    expect(srcPatch.status).toBe(200);
    expect((await rawRow(fresh.id)).sourceChannelCode).toBe('闲鱼');

    for (const purposeCode of [' 待采集', '待采集 ', `待采集\u200b`]) {
      const zw = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: qftBody({ purposeCode }),
      });
      expect(zw.status).toBe(400);
    }
  });

  it('B3 导出客户来源与用途中文与列表一致（旧英文码）', async () => {
    const phone = newPhone();
    const created = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 B3-${tag}`,
        phone,
        businessType: 'WHOLE',
        demandTypeCode: 'whole_demand',
        sourceChannelCode: 'walk_in',
        purposeCode: 'lease_work',
        minMoney: '1200.00',
        maxMoney: '2200.00',
        urgencyLevel: 'MEDIUM',
        publicOrPrivate: 1,
      },
    });
    expect(created.status).toBe(201);
    createdCustomerIds.push(created.json.data.id);
    const surname = `测试-勿用 B3-${tag}`;
    const listed = (await listCustomers(adminToken, `clientSurname=${encodeURIComponent(surname)}`)).find(
      (r) => r.id === created.json.data.id,
    )!;
    expect(listed.sourceChannelLabel).toBe('上门咨询');
    expect(listed.purposeLabel).toBe('办公');
    expect(listed.layoutLabel).toBe('整租求租（旧口径）');

    const exportRes = await req('GET', `/api/v1/crm/reserve-customers/export?clientSurname=${encodeURIComponent(surname)}`, {
      token: adminToken,
    });
    expect(exportRes.status).toBe(200);
    const rows = sheetRows(exportRes.raw);
    const header = rows[0].map((c) => String(c));
    const srcCol = header.indexOf('客户来源');
    const purCol = header.indexOf('用途');
    expect(srcCol).toBeGreaterThanOrEqual(0);
    expect(purCol).toBeGreaterThanOrEqual(0);
    const dataRow = rows.find((r) => String(r[1]) === surname);
    expect(dataRow, `export rows: ${rows.map((r) => r[1]).join(',')}`).toBeDefined();
    expect(String(dataRow![srcCol])).toBe('上门咨询');
    expect(String(dataRow![purCol])).toBe('办公');
  });

  it('N3 重复 query 参数返回 400 而非 500', async () => {
    expect((await req('GET', '/api/v1/crm/reserve-customers?demandKind=RENT&demandKind=BUY', { token: adminToken })).status).toBe(
      400,
    );
    expect((await req('GET', '/api/v1/crm/reserve-customers?phone=1&phone=2', { token: adminToken })).status).toBe(400);
  });

  it('清单8 求租 / 求购按 tab 过滤；录入 BUY 返回 400；旧请求体仍可录入', async () => {
    const buyAttempt = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({ demandKind: 'BUY' }),
    });
    expect(buyAttempt.status).toBe(400);

    const rent = await createCustomer(adminToken, { clientSurname: `测试-勿用 求租${tag}` });
    expect((await rawRow(rent.id)).demandKind).toBe('RENT');

    // 求购列与表单待采集：库里的 BUY 行只可能来自后续导入，这里直接落库验证 tab 过滤。
    const buyId = randomUUID();
    createdCustomerIds.push(buyId);
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.create({
        data: {
          id: buyId,
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storePudong,
          demandKind: 'BUY',
          clientSurname: `测试-勿用 求购${tag}`,
          publicOrPrivate: 2,
        },
      });
    });
    const buyIds = (await listCustomers(adminToken, 'demandKind=BUY')).map((r) => r.id);
    expect(buyIds).toContain(buyId);
    expect(buyIds).not.toContain(rent.id);
    const rentIds = (await listCustomers(adminToken, 'demandKind=RENT')).map((r) => r.id);
    expect(rentIds).toContain(rent.id);
    expect(rentIds).not.toContain(buyId);

    const legacy = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 旧体${tag}`,
        phone: newPhone(),
        businessType: 'WHOLE',
        demandTypeCode: '2室',
        minMoney: '1500.00',
        maxMoney: '2500.00',
        urgencyLevel: 'MEDIUM',
        publicOrPrivate: 1,
      },
    });
    expect(legacy.status, JSON.stringify(legacy.json)).toBe(201);
    createdCustomerIds.push(legacy.json.data.id);
    const legacyRow = await rawRow(legacy.json.data.id);
    expect(legacyRow.demandKind).toBe('RENT');
    expect(legacyRow.businessType).toBe('WHOLE');
    expect(legacyRow.createdByMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
    const legacyListed = (await listCustomers(adminToken)).find((r) => r.id === legacy.json.data.id)!;
    expect(legacyListed.dataSource).toBe('手动录入');
    expect(legacyListed.minArea).toBeNull();

    // 带 rentScope 却缺必填 / 夹带未知字段的请求不能被当成旧体放行。
    const halfQft = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: { clientSurname: `测试-勿用 半截${tag}`, phone: newPhone(), rentScope: 'WHOLE' },
    });
    expect(halfQft.status).toBe(400);
  });

  it('清单9 导出同口径：与列表同筛选、同范围，不含他人私客与电话', async () => {
    const mine = await createCustomer(r4SelfToken, { clientSurname: `测试-勿用 导出我的${tag}`, purposeCode: '库房' });
    const others = await createCustomer(adminToken, { clientSurname: `测试-勿用 导出他人${tag}`, purposeCode: '库房' });

    const adminExport = await exportSurnames(adminToken, `purposeCode=${encodeURIComponent('库房')}`);
    expect(adminExport).toContain(mine.sent.clientSurname);
    expect(adminExport).toContain(others.sent.clientSurname);

    const r4Export = await exportSurnames(r4SelfToken, `purposeCode=${encodeURIComponent('库房')}`);
    expect(r4Export).toContain(mine.sent.clientSurname);
    expect(r4Export).not.toContain(others.sent.clientSurname);

    const listIds = (await listCustomers(r4SelfToken, `purposeCode=${encodeURIComponent('库房')}`)).map((r) => r.id);
    expect(listIds).toEqual([mine.id]);

    const exportRes = await req('GET', '/api/v1/crm/reserve-customers/export', { token: r4SelfToken });
    expect(exportRes.headers['content-type']).toContain('spreadsheet');
    expect(exportRes.raw.toString('utf8')).not.toContain('phoneEncrypted');
  });

  it('清单10 批量转业务员无权限 403、跨店 404；删除跨店 404', async () => {
    const pudong = await createCustomer(adminToken, { storeId: DEMO_IDS.storePudong });

    const noPerm = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: r4SelfToken,
      body: {
        targetType: 'RESERVE_CUSTOMER',
        ids: [pudong.id],
        newSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
      },
    });
    expect(noPerm.status).toBe(403);

    const crossStore = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: r3StoreMgrToken,
      body: {
        targetType: 'RESERVE_CUSTOMER',
        ids: [pudong.id],
        newSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
      },
    });
    expect(crossStore.status).toBe(404);
    expect((await rawRow(pudong.id)).salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);

    const crossDelete = await req('DELETE', `/api/v1/crm/reserve-customers/${pudong.id}`, { token: r8OtherStoreToken });
    expect(crossDelete.status).toBe(404);
    expect((await rawRow(pudong.id)).deletedAt).toBeNull();

    const ok = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: adminToken,
      body: {
        targetType: 'RESERVE_CUSTOMER',
        ids: [pudong.id],
        newSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
      },
    });
    expect(ok.status).toBe(200);
    expect((await rawRow(pudong.id)).salesmanMemberId).toBe(DEMO_IDS.memberAlphaAgent);

    const del = await req('DELETE', `/api/v1/crm/reserve-customers/${pudong.id}`, { token: adminToken });
    expect(del.status).toBe(204);
    expect((await listCustomers(adminToken)).map((r) => r.id)).not.toContain(pudong.id);
    expect(await exportSurnames(adminToken)).not.toContain(pudong.sent.clientSurname);
  });

  it('清单11 R7 无 lease:housing:view 时列表与导出 403', async () => {
    expect((await req('GET', '/api/v1/crm/reserve-customers', { token: r7NoLeaseToken })).status).toBe(403);
    expect((await req('GET', '/api/v1/crm/reserve-customers/export', { token: r7NoLeaseToken })).status).toBe(403);
  });

  it('清单12 R8 他店编辑 / 删除 404；R9 他公司列表为空、编辑 404', async () => {
    const created = await createCustomer(adminToken, { clientSurname: `测试-勿用 跨店${tag}` });

    const r8Patch = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
      token: r8OtherStoreToken,
      body: { urgencyLevel: 'LOW' },
    });
    expect(r8Patch.status).toBe(404);
    expect((await listCustomers(r8OtherStoreToken)).map((r) => r.id)).not.toContain(created.id);

    const r9List = await listCustomers(betaAdminToken);
    expect(r9List.map((r) => r.id)).not.toContain(created.id);
    const r9Search = await listCustomers(betaAdminToken, `clientSurname=${encodeURIComponent(`跨店${tag}`)}`);
    expect(r9Search).toHaveLength(0);
    expect(await exportSurnames(betaAdminToken)).not.toContain(created.sent.clientSurname);

    const r9Patch = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
      token: betaAdminToken,
      body: { urgencyLevel: 'LOW' },
    });
    expect(r9Patch.status).toBe(404);
    const r9Delete = await req('DELETE', `/api/v1/crm/reserve-customers/${created.id}`, { token: betaAdminToken });
    expect(r9Delete.status).toBe(404);
    expect((await rawRow(created.id)).urgencyLevel).toBe('HIGH');
  });

  it('迁移默认：不带 demandKind 直接落库的旧行读出 RENT 且新列为空，接口折成「手动录入」', async () => {
    const id = randomUUID();
    createdCustomerIds.push(id);
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.create({
        data: {
          id,
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storePudong,
          clientSurname: `测试-勿用 旧行${tag}`,
          demandTypeCode: 'join_demand',
          publicOrPrivate: 2,
        },
      });
    });
    const raw = await rawRow(id);
    expect(raw.demandKind).toBe('RENT');
    expect(raw.createdByMemberId).toBeNull();
    expect(raw.dataSource).toBeNull();

    const row = (await listCustomers(adminToken, `clientSurname=${encodeURIComponent(`旧行${tag}`)}`))[0];
    expect(row.id).toBe(id);
    expect(row.demandKind).toBe('RENT');
    expect(row.dataSource).toBe('手动录入');
    expect(row.createdByMemberId).toBeNull();
    expect(row.createdByName).toBeNull();
    expect(row.followUpCount).toBe(0);
    expect(row.layoutRooms).toBeNull();

    const lines = await exportSurnames(adminToken, `clientSurname=${encodeURIComponent(`旧行${tag}`)}`);
    expect(lines).toEqual([`测试-勿用 旧行${tag}`]);
  });
});

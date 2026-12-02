import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { Prisma } from '@mengine/database';
import {
  RESERVE_CUSTOMER_BUY_EXPORT_HEADERS,
  RESERVE_CUSTOMER_EXPORT_COUNT_HEADER,
  RESERVE_CUSTOMER_EXPORT_HEADERS,
  RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER,
  RESERVE_CUSTOMER_MIXED_EXPORT_HEADERS,
  RESERVE_CUSTOMER_PENDING_COLLECT_LABEL,
  RESERVE_CUSTOMER_SOURCE_ALL_LABEL,
  buildReserveCustomerEditPatch,
  reserveCustomerRowToEditFormSnapshot,
} from '@mengine/contracts';
import { decryptPii, encryptPii, hashPassword, hmacBlindIndex, maskPhone } from '@mengine/domain-rules';
import { CrmService } from '../src/modules/crm/crm.service';
import { resolveTenantFromBearer } from '../src/common/resolve-tenant-bearer';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { invalidPhoneWritebacks, unsupportedPhoneUpdates } from './phone-writeback-cases';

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
  async function createRole(spec: RoleSpec, memberId: string = randomUUID()): Promise<string> {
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

  function buyBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      storeId: DEMO_IDS.storePudong,
      demandKind: 'BUY',
      clientSurname: `测试-勿用 求购客户${tag}${randomUUID().slice(0, 4)}`,
      salutation: '小姐',
      contactType: 'PHONE',
      phone: newPhone(),
      sourceChannelCode: '闲鱼',
      seekRentAddress: `测试-勿用 求购位置 ${tag}`,
      layoutRooms: '2室1厅',
      buyHouseType: '高层',
      purposeCode: '投资',
      paymentMethod: '按揭',
      decorationDemand: '精装房',
      remark: `测试-勿用 求购备注 ${tag}`,
      minArea: '60',
      maxArea: '100',
      minMoney: '100.00',
      maxMoney: '150.00',
      urgencyLevel: 'HIGH',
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
    buyHouseType?: string | null;
    buyHouseTypeLabel?: string | null;
    paymentMethod?: string | null;
    decorationDemand?: string | null;
    remark?: string | null;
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

  afterEach(async () => {
    // 各用例独立释放自己创建的客源，避免占用下一个用例的私客名额。
    const ids = createdCustomerIds.splice(0);
    if (ids.length) {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.deleteMany({ where: { id: { in: ids } } }));
    }
  });

  afterAll(async () => {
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
    expect(rows[0]).toEqual([...RESERVE_CUSTOMER_MIXED_EXPORT_HEADERS]);
    const line = rows.slice(1).find((r) => r[1] === created.sent.clientSurname)!;
    expect(line[2]).toBe(created.sent.seekRentAddress);
    expect(line[3]).toBe('整租');
    expect(line[4]).toBe('2室');
    expect(line[5]).toBe('30.00-60.00');
    expect(line[6]).toBe('1000.00-2000.00 元');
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

  it('清单8 求租 / 求购按 tab 过滤；录入 BUY 落库；旧请求体仍可录入', async () => {
    const buySent = buyBody({ clientSurname: `测试-勿用 求购录入${tag}` });
    const buyCreated = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buySent });
    expect(buyCreated.status, JSON.stringify(buyCreated.json)).toBe(201);
    createdCustomerIds.push(buyCreated.json.data.id);
    const buyRow = (await listCustomers(adminToken, `clientSurname=${encodeURIComponent(`求购录入${tag}`)}`)).find(
      (r) => r.id === buyCreated.json.data.id,
    )!;
    expect(buyRow.demandKind).toBe('BUY');
    expect(buyRow.layoutRooms).toBe('2室1厅');
    expect(buyRow.buyHouseType).toBe('高层');
    expect(buyRow.paymentMethod).toBe('按揭');
    expect(buyRow.decorationDemand).toBe('精装房');
    expect(buyRow.remark).toBe(`测试-勿用 求购备注 ${tag}`);
    expect(buyRow.purposeCode).toBe('投资');
    expect(buyRow.minMoney).toBe('100.00');
    expect(buyRow.maxMoney).toBe('150.00');
    const rawBuy = await rawRow(buyCreated.json.data.id);
    expect(rawBuy.demandKind).toBe('BUY');
    expect(rawBuy.businessType).toBeNull();
    expect(rawBuy.demandTypeCode).toBe('2室1厅');

    const rent = await createCustomer(adminToken, { clientSurname: `测试-勿用 求租${tag}` });
    expect((await rawRow(rent.id)).demandKind).toBe('RENT');

    // 直接落库一条 BUY 行，验证 tab 过滤与录入路径互不混淆。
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

  it('9.2 求购创建必填字段拒绝普通空格与零宽空格', async () => {
    const cases: Array<Record<string, unknown>> = [
      { clientSurname: ' ' },
      { clientSurname: '\u200b' },
      { phone: ' ' },
      { phone: '\u200b' },
      { seekRentAddress: ' ' },
      { seekRentAddress: '\u200b' },
      { sourceChannelCode: ' ' },
      { sourceChannelCode: '\u200b' },
      { buyHouseType: ' ' },
      { buyHouseType: '\u200b' },
      { clientSurname: '\u0085' },
      { phone: '\u0085' },
      { seekRentAddress: '\u0085' },
      { sourceChannelCode: '\u0085' },
      { buyHouseType: '\u0085' },
    ];
    for (const override of cases) {
      const res = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: buyBody(override),
      });
      expect(res.status, `${JSON.stringify(override)} -> ${JSON.stringify(res.json)}`).toBe(400);
    }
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

  it('业务员可从组织树取得本店分组，管理接口依旧受限', async () => {
    const tree = await req('GET', '/api/v1/org/tree', { token: r4SelfToken });
    expect(tree.status).toBe(200);
    const stores = tree.json.data.flatMap((city: { children: { id: string }[] }) => city.children);
    const store = stores.find((node: { id: string }) => node.id === DEMO_IDS.storePudong);
    expect(store.children.some((node: { id: string; nodeType: string }) =>
      node.nodeType === 'GROUP' && node.id === DEMO_IDS.groupPudongA)).toBe(true);
    expect((await req('GET', '/api/v1/org/groups', { token: r4SelfToken })).status).toBe(403);
  });

  it('批量改派校验两个接手人，原业务员停用后仍可转出', async () => {
    const customer = await createCustomer(r4SelfToken);
    const memberId = (await rawRow(customer.id)).salesmanMemberId!;
    const url = '/api/v1/crm/reserve-customers/batch-salesman';
    const transfer = (newSalesmanMemberId: string, newFollowerMemberId: string, oldSalesmanMemberId?: string) =>
      req('POST', url, { token: adminToken, body: {
        targetType: 'RESERVE_CUSTOMER', ids: [customer.id], newSalesmanMemberId, newFollowerMemberId, oldSalesmanMemberId,
      } });
    const setMember = (employmentStatus: 'ACTIVE' | 'PROBATION' | 'RESIGNED', isDisabled: boolean) =>
      prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.companyMember.update({
        where: { id: memberId }, data: { employmentStatus, isDisabled },
      }));
    try {
      for (const [status, disabled] of [['ACTIVE', true], ['PROBATION', true], ['RESIGNED', false]] as const) {
        await setMember(status, disabled);
        const tree = await req('GET', '/api/v1/org/tree', { token: r3StoreMgrToken });
        expect(tree.status).toBe(200);
        expect(JSON.stringify(tree.json.data).includes(memberId)).toBe(false);
        expect((await transfer(memberId, DEMO_IDS.memberAlphaAdmin)).status).toBe(404);
        expect((await transfer(DEMO_IDS.memberAlphaAdmin, memberId, memberId)).status).toBe(404);
        const row = await rawRow(customer.id);
        expect([row.salesmanMemberId, row.followerMemberId]).toEqual([memberId, memberId]);
      }

      await setMember('ACTIVE', true);
      expect((await transfer(DEMO_IDS.memberAlphaAdmin, DEMO_IDS.memberAlphaAdmin, memberId)).status).toBe(200);
      await setMember('PROBATION', false);
      expect((await transfer(memberId, memberId)).status).toBe(200);
      const row = await rawRow(customer.id);
      expect([row.salesmanMemberId, row.followerMemberId]).toEqual([memberId, memberId]);
    } finally {
      await setMember('ACTIVE', false);
    }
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

  it('9.2 求购导出使用求购列头，价格区间按万元原样展示', async () => {
    const sent = buyBody({ clientSurname: `测试-勿用 求购导出${tag}` });
    const created = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: sent });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    createdCustomerIds.push(created.json.data.id);

    const exportRes = await req(
      'GET',
      `/api/v1/crm/reserve-customers/export?demandKind=BUY&clientSurname=${encodeURIComponent(`求购导出${tag}`)}`,
      { token: adminToken },
    );
    expect(exportRes.status).toBe(200);
    const rows = sheetRows(exportRes.raw);
    expect(rows[0].map((c) => String(c))).toEqual([
      '店面',
      '客户姓氏',
      '求购位置',
      '需求户型',
      '求购房型',
      '面积区间（㎡）',
      '价格区间（万元）',
      '客户来源',
      '用途',
      '业务员',
      '着急程度',
      '付款方式',
      '跟进',
      '客户状态',
      '录入人员',
      '登记时间',
    ]);
    const line = rows[1];
    expect(line[2]).toBe(sent.seekRentAddress);
    expect(line[3]).toBe('2室1厅');
    expect(line[4]).toBe('高层');
    expect(line[5]).toBe('60.00-100.00');
    expect(line[6]).toBe('100.00-150.00');
    expect(line[8]).toBe('投资');
    expect(line[11]).toBe('按揭');
    expect(line[13]).toBe('跟进中');
  });

  it('9.2 求购 / 求租 / 混合导出的登记时间按北京时间取自然日，凌晨不写成前一天', async () => {
    const base = `测试-勿用 登记日期${tag}`;
    const rent = await createCustomer(adminToken, { clientSurname: `${base}租` });
    const buySent = buyBody({ clientSurname: `${base}购` });
    const buy = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buySent });
    expect(buy.status, JSON.stringify(buy.json)).toBe(201);
    const buyId = buy.json.data.id as string;
    createdCustomerIds.push(buyId);

    // API 无法指定登记时间，直接改库模拟北京时间 2026-11-30 00:30 登记的客源。
    const stamp = new Date('2026-11-29T16:30:00.000Z');
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.update({ where: { id: rent.id }, data: { createdAt: stamp } });
      await tx.reserveCustomer.update({ where: { id: buyId }, data: { createdAt: stamp } });
    });

    const rentExport = await req(
      'GET',
      `/api/v1/crm/reserve-customers/export?demandKind=RENT&clientSurname=${encodeURIComponent(`${base}租`)}`,
      { token: adminToken },
    );
    expect(rentExport.status).toBe(200);
    const rentRows = sheetRows(rentExport.raw);
    expect(String(rentRows[1][rentRows[0].length - 1])).toBe('2026-11-30');

    const buyExport = await req(
      'GET',
      `/api/v1/crm/reserve-customers/export?demandKind=BUY&clientSurname=${encodeURIComponent(`${base}购`)}`,
      { token: adminToken },
    );
    expect(buyExport.status).toBe(200);
    const buyRows = sheetRows(buyExport.raw);
    expect(String(buyRows[1][buyRows[0].length - 1])).toBe('2026-11-30');

    const mixedExport = await req(
      'GET',
      `/api/v1/crm/reserve-customers/export?clientSurname=${encodeURIComponent(base)}`,
      { token: adminToken },
    );
    expect(mixedExport.status).toBe(200);
    const mixedRows = sheetRows(mixedExport.raw);
    const dateColumn = mixedRows[0].length - 1;
    expect(mixedRows.slice(1).map((row) => String(row[dateColumn]))).toEqual(['2026-11-30', '2026-11-30']);
  });

  it('9.2 求购编辑：求购房型 / 付款方式 / 装修需求 / 备注 / 客户状态可保存', async () => {
    const created = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buyBody() });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);

    const edit = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: {
        buyHouseType: '洋房',
        paymentMethod: '全款',
        decorationDemand: '毛坯房',
        remark: '测试-勿用 已确认',
        layoutRooms: '3室2厅',
        clientState: 'BOUGHT',
      },
    });
    expect(edit.status, JSON.stringify(edit.json)).toBe(200);
    const raw = await rawRow(id);
    expect(raw.buyHouseType).toBe('洋房');
    expect(raw.paymentMethod).toBe('全款');
    expect(raw.decorationDemand).toBe('毛坯房');
    expect(raw.remark).toBe('测试-勿用 已确认');
    expect(raw.demandTypeCode).toBe('3室2厅');
    expect(raw.clientState).toBe('BOUGHT');
  });

  it('9.2 求购创建校验：缺客户来源 / 求购房型 / 非法户型均 400，合法户型可读回', async () => {
    const noSource = buyBody();
    delete noSource.sourceChannelCode;
    const noSourceRes = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: noSource });
    expect(noSourceRes.status, JSON.stringify(noSourceRes.json)).toBe(400);

    const emptySourceRes = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ sourceChannelCode: '' }),
    });
    expect(emptySourceRes.status, JSON.stringify(emptySourceRes.json)).toBe(400);

    const noHouseType = buyBody();
    delete noHouseType.buyHouseType;
    const noHouseTypeRes = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: noHouseType,
    });
    expect(noHouseTypeRes.status, JSON.stringify(noHouseTypeRes.json)).toBe(400);

    const rentLayoutRes = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ layoutRooms: '2室' }),
    });
    expect(rentLayoutRes.status, JSON.stringify(rentLayoutRes.json)).toBe(400);

    const unknownLayoutRes = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ layoutRooms: '8室9厅' }),
    });
    expect(unknownLayoutRes.status, JSON.stringify(unknownLayoutRes.json)).toBe(400);

    const valid = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({
        clientSurname: `测试-勿用 求购户型${tag}`,
        layoutRooms: '3室2厅',
        buyHouseType: '洋房',
      }),
    });
    expect(valid.status, JSON.stringify(valid.json)).toBe(201);
    createdCustomerIds.push(valid.json.data.id);
    const listed = (await listCustomers(adminToken, `clientSurname=${encodeURIComponent(`求购户型${tag}`)}`)).find(
      (r) => r.id === valid.json.data.id,
    )!;
    expect(listed.layoutRooms).toBe('3室2厅');
    expect(listed.layoutLabel).toBe('3室2厅');
    expect(listed.buyHouseType).toBe('洋房');
    const raw = await rawRow(valid.json.data.id);
    expect(raw.demandTypeCode).toBe('3室2厅');
    expect(raw.buyHouseType).toBe('洋房');
  });

  it('9.2 求租创建需求户型只接受七个已采档位，旧格式仍走兼容分支', async () => {
    for (const layoutRooms of [' ', '\u200b', '2室1厅', '8室9厅']) {
      const rejected = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: qftBody({ layoutRooms }),
      });
      expect(rejected.status, `${layoutRooms} -> ${JSON.stringify(rejected.json)}`).toBe(400);
    }

    const valid = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({
        clientSurname: `测试-勿用 求租户型${tag}`,
        layoutRooms: '7室以上',
      }),
    });
    expect(valid.status, JSON.stringify(valid.json)).toBe(201);
    createdCustomerIds.push(valid.json.data.id as string);
    const raw = await rawRow(valid.json.data.id as string);
    expect(raw.demandTypeCode).toBe('7室以上');
    const listed = (await listCustomers(adminToken, `clientSurname=${encodeURIComponent(`求租户型${tag}`)}`)).find(
      (row) => row.id === valid.json.data.id,
    )!;
    expect(listed.layoutRooms).toBe('7室以上');

    // 旧格式不走新式 RENT 合约，仍按兼容分支保留旧口径户型码。
    const legacy = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 旧体户型${tag}`,
        phone: newPhone(),
        businessType: 'WHOLE',
        demandTypeCode: '2室1厅',
        minMoney: '100.00',
        maxMoney: '200.00',
        urgencyLevel: 'MEDIUM',
        publicOrPrivate: 1,
      },
    });
    expect(legacy.status, JSON.stringify(legacy.json)).toBe(201);
    createdCustomerIds.push(legacy.json.data.id as string);
    expect((await rawRow(legacy.json.data.id as string)).demandTypeCode).toBe('2室1厅');
  });

  it('9.2 录入求购须同时具备写权限与可写门店：只读岗位 403 且零落库、有写权限可录入', async () => {
    const readonlySurname = `测试-勿用 只读求购${tag}${randomUUID().slice(0, 4)}`;
    const selfOtherSurname = `测试-勿用 求购指定他人${tag}${randomUUID().slice(0, 4)}`;
    const crossStoreSurname = `测试-勿用 求购跨店业务员${tag}${randomUUID().slice(0, 4)}`;
    const writableSurname = `测试-勿用 求购可写${tag}${randomUUID().slice(0, 4)}`;
    const attemptedSurnames = [readonlySurname, selfOtherSurname, crossStoreSurname];
    const countBySurname = (clientSurname: string) =>
      prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveCustomer.count({ where: { clientSurname, deletedAt: null } }));
    const r4Tenant = (await resolveTenantFromBearer(prisma, `Bearer ${r4SelfToken}`, 'buy-create-write'))!;

    try {
      // R6 只有 lease:housing:view；即使在本店并以本人为业务员，创建 BUY 也必须 403 且不落库。
      const readonly = await req('POST', '/api/v1/crm/reserve-customers', {
        token: r6NoAmountToken,
        body: buyBody({ clientSurname: readonlySurname }),
      });
      expect(readonly.status, JSON.stringify(readonly.json)).toBe(403);
      expect(await countBySurname(readonlySurname)).toBe(0);

      // 有写权限且门店可写：本人录入 BUY 仍成功，保留 issue#98 已采字段与单位口径。
      const writable = await req('POST', '/api/v1/crm/reserve-customers', {
        token: r4SelfToken,
        body: buyBody({ clientSurname: writableSurname, salesmanMemberId: r4Tenant.memberId }),
      });
      expect(writable.status, JSON.stringify(writable.json)).toBe(201);
      const writableId = writable.json.data.id as string;
      createdCustomerIds.push(writableId);
      const writableRow = await rawRow(writableId);
      expect(writableRow.demandKind).toBe('BUY');
      expect(writableRow.demandTypeCode).toBe('2室1厅');
      expect(writableRow.buyHouseType).toBe('高层');
      expect(writableRow.paymentMethod).toBe('按揭');
      expect(writableRow.minMoney?.toString()).toBe('100');
      expect(writableRow.maxMoney?.toString()).toBe('150');
      expect([writableRow.salesmanMemberId, writableRow.followerMemberId]).toEqual([
        r4Tenant.memberId,
        r4Tenant.memberId,
      ]);

      // 写权限不改变既有口径：SELF 指定他人 403，跨店业务员 404，均不得落库。
      const selfOther = await req('POST', '/api/v1/crm/reserve-customers', {
        token: r4SelfToken,
        body: buyBody({ clientSurname: selfOtherSurname, salesmanMemberId: DEMO_IDS.memberAlphaAdmin }),
      });
      expect(selfOther.status, JSON.stringify(selfOther.json)).toBe(403);
      expect(await countBySurname(selfOtherSurname)).toBe(0);

      const crossStore = await req('POST', '/api/v1/crm/reserve-customers', {
        token: r2FinanceToken,
        body: buyBody({ clientSurname: crossStoreSurname, salesmanMemberId: DEMO_IDS.memberAlphaMgr }),
      });
      expect(crossStore.status, JSON.stringify(crossStore.json)).toBe(404);
      expect(await countBySurname(crossStoreSurname)).toBe(0);
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveCustomer.deleteMany({ where: { clientSurname: { in: attemptedSurnames } } }));
    }
  });

  it('9.2 求购 PATCH 按 demandKind 拒绝求租字段与已签约状态；已购可保存', async () => {
    const created = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buyBody() });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);

    const rentScopePatch = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { rentScope: 'WHOLE' },
    });
    expect(rentScopePatch.status).toBe(400);
    const businessTypePatch = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { businessType: 'WHOLE' },
    });
    expect(businessTypePatch.status).toBe(400);
    const signedPatch = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { clientState: 'SIGNED' },
    });
    expect(signedPatch.status).toBe(400);
    expect(await rawRow(id)).toMatchObject({ businessType: null, clientState: 'FOLLOWING' });

    const boughtPatch = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { clientState: 'BOUGHT' },
    });
    expect(boughtPatch.status).toBe(200);
    expect((await rawRow(id)).clientState).toBe('BOUGHT');

    const rent = await createCustomer(adminToken, { clientSurname: `测试-勿用 求租拒求购${tag}` });
    const rentBuyFieldPatch = await req('PATCH', `/api/v1/crm/reserve-customers/${rent.id}`, {
      token: adminToken,
      body: { buyHouseType: '高层' },
    });
    expect(rentBuyFieldPatch.status).toBe(400);
  });

  it('求购只接受自住、投资或清空；历史用途只改备注时保留', async () => {
    const url = '/api/v1/crm/reserve-customers';
    const invalid = await req('POST', url, { token: adminToken, body: buyBody({ purposeCode: '宿舍' }) });
    expect(invalid.status).toBe(400);
    const created = await req('POST', url, { token: adminToken, body: buyBody({ purposeCode: '自住' }) });
    expect(created.status).toBe(201);
    const id = created.json.data.id;
    createdCustomerIds.push(id);

    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.update({
      where: { id }, data: { purposeCode: '宿舍' },
    }));
    const remark = await req('PATCH', `${url}/${id}`, { token: adminToken, body: { remark: '测试-勿用 保留旧用途' } });
    expect(remark.status).toBe(200);
    expect((await rawRow(id)).purposeCode).toBe('宿舍');
    const rejected = await req('PATCH', `${url}/${id}`, { token: adminToken, body: { purposeCode: '宿舍' } });
    expect(rejected.status).toBe(400);
    for (const purposeCode of ['投资', null]) {
      const patch = await req('PATCH', `${url}/${id}`, { token: adminToken, body: { purposeCode } });
      expect(patch.status).toBe(200);
      expect((await rawRow(id)).purposeCode).toBe(purposeCode);
    }
  });

  it('9.2 历史求购 SIGNED 行只追加跟进不提交 clientState：成功并保留原状态', async () => {
    const created = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buyBody() });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.update({ where: { id }, data: { clientState: 'SIGNED' } });
    });

    const followOnly = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { followUpNow: true, followUpNote: '测试-勿用 历史签约行只追加跟进' },
    });
    expect(followOnly.status, JSON.stringify(followOnly.json)).toBe(200);
    const raw = await rawRow(id);
    expect(raw.clientState).toBe('SIGNED');
    const logs = raw.followUpLogs as Array<{ content: string }>;
    expect(logs).toHaveLength(1);
    expect(logs[0].content).toBe('测试-勿用 历史签约行只追加跟进');

    // 甲打开未购后乙改为已购，甲随后只写跟进：省略 clientState 必须保留已购，不得改回旧快照。
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.update({ where: { id }, data: { clientState: 'BOUGHT' } });
    });
    const followAfterConcurrent = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { followUpNow: true, followUpNote: '测试-勿用 乙改已购后甲只写跟进' },
    });
    expect(followAfterConcurrent.status, JSON.stringify(followAfterConcurrent.json)).toBe(200);
    const afterConcurrent = await rawRow(id);
    expect(afterConcurrent.clientState).toBe('BOUGHT');
    const concurrentLogs = afterConcurrent.followUpLogs as Array<{ content: string }>;
    expect(concurrentLogs[0].content).toBe('测试-勿用 乙改已购后甲只写跟进');
  });

  it('9.2 求购创建拒绝纯空白客户来源 / 求购房型', async () => {
    const blankSource = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ sourceChannelCode: ' ' }),
    });
    expect(blankSource.status, JSON.stringify(blankSource.json)).toBe(400);

    const blankHouseType = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ buyHouseType: ' ' }),
    });
    expect(blankHouseType.status, JSON.stringify(blankHouseType.json)).toBe(400);
  });

  it('9.2 编辑拒绝空白和会留在库内的不可见字符，省略联系方式仍保留旧值', async () => {
    const phone = newPhone();
    const clientSurname = `测试-勿用 编辑联系方式${tag}`;
    const created = await createCustomer(adminToken, { phone, clientSurname });
    const before = await rawRow(created.id);

    for (const body of [
      { phone: ' ' },
      { phone: '\u200b' },
      { phone: '\u0085' },
      ...unsupportedPhoneUpdates(phone).map((value) => ({ phone: value })),
      { clientSurname: ' ' },
      { clientSurname: '\u200b' },
      { clientSurname: '\u0085' },
      { clientSurname: '\u0085\u2002\u2029' },
      { clientSurname: `${clientSurname}\u0085` },
      { clientSurname: '王***' },
    ]) {
      const rejected = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
        token: adminToken,
        body,
      });
      expect(rejected.status, `${JSON.stringify(body)} -> ${JSON.stringify(rejected.json)}`).toBe(400);
    }

    const afterInvalid = await rawRow(created.id);
    expect(afterInvalid.clientSurname).toBe(clientSurname);
    expect(afterInvalid.phoneEncrypted).toBe(before.phoneEncrypted);
    expect(afterInvalid.phoneHash).toBe(before.phoneHash);
    expect(afterInvalid.phoneDedupeKey).toBe(before.phoneDedupeKey);
    expect(afterInvalid.phoneMasked).toBe(before.phoneMasked);

    const remarkOnly = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
      token: adminToken,
      body: { remark: '测试-勿用 编辑省略联系方式' },
    });
    expect(remarkOnly.status, JSON.stringify(remarkOnly.json)).toBe(200);
    const afterRemark = await rawRow(created.id);
    expect(afterRemark.clientSurname).toBe(clientSurname);
    expect(afterRemark.phoneEncrypted).toBe(before.phoneEncrypted);
    expect(afterRemark.phoneHash).toBe(before.phoneHash);
    expect(afterRemark.phoneDedupeKey).toBe(before.phoneDedupeKey);
    expect(afterRemark.phoneMasked).toBe(before.phoneMasked);
  });

  it.each([
    ['求租', qftBody],
    ['求购', buyBody],
    ['旧格式', (fields: Record<string, unknown>) => ({ storeId: DEMO_IDS.storePudong, ...fields })],
  ] as const)('%s客源拒绝空白及掩码电话，创建不新增记录，编辑保留所有电话字段', async (kind, buildBody) => {
    const url = '/api/v1/crm/reserve-customers';
    const clientSurname = `测试-勿用 ${kind}电话写回${tag}`;
    const phone = newPhone();
    const body = buildBody({ clientSurname, phone, publicOrPrivate: 2 });
    const created = await req('POST', url, { token: adminToken, body });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);
    const readPhones = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveCustomer.findMany({
        where: { clientSurname },
        select: { id: true, phoneEncrypted: true, phoneHash: true, phoneMasked: true, phoneDedupeKey: true },
      }),
    );
    const before = await readPhones();
    expect(before).toHaveLength(1);
    expect(before[0].phoneDedupeKey).toBe(hmacBlindIndex(phone));
    for (const invalid of invalidPhoneWritebacks(maskPhone(phone))) {
      const post = await req('POST', url, { token: adminToken, body: { ...body, phone: invalid } });
      expect(post.status, JSON.stringify(post.json)).toBe(400);
      expect(await readPhones()).toEqual(before);
      const patch = await req('PATCH', `${url}/${id}`, { token: adminToken, body: { phone: invalid } });
      expect(patch.status, JSON.stringify(patch.json)).toBe(400);
      expect(await readPhones()).toEqual(before);
    }
  });

  it('9.2 边界 U+0085 / White_Space 号码落库后与可见号码同一密文、哈希和去重键', async () => {
    const phone = newPhone();
    const variant = `${phone}\u0085`;
    const created = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({ phone: variant, clientSurname: `测试-勿用 规范化落库${tag}`, publicOrPrivate: 2 }),
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);
    const row = await rawRow(id);
    expect(decryptPii(row.phoneEncrypted!)).toBe(phone);
    expect(row.phoneHash).toBe(hmacBlindIndex(phone));
    expect(row.phoneDedupeKey).toBe(hmacBlindIndex(phone));
    expect(row.phoneMasked).toBe(maskPhone(phone));
  });

  it('9.2 同一号码带尾部零宽 / 全角空白仍按同一去重键冲突', async () => {
    const policy = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
    expect(policy.status).toBe(200);
    expect(policy.json.data.preventDuplicatePhone).toBe(true);

    const phone = newPhone();
    const first = await createCustomer(adminToken, {
      phone,
      clientSurname: `测试-勿用 规范化撞单${tag}`,
      publicOrPrivate: 2,
    });
    const firstRaw = await rawRow(first.id);

    for (const variant of [
      `${phone}\u200b`,
      `${phone}\u3000`,
      `${phone}\u0085`,
      `${phone}\u2007`,
      `${phone}\u2028`,
      `${phone}\u00a0`,
      `${phone}\u1680`,
      `${phone}\u202f`,
      `${phone}\u205f`,
      `${phone.slice(0, 3)}\u2060${phone.slice(3)}`,
      `${phone.slice(0, 3)}\u0085${phone.slice(3)}`,
    ]) {
      const duplicate = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: qftBody({
          phone: variant,
          clientSurname: `测试-勿用 规范化重复${tag}`,
          publicOrPrivate: 2,
        }),
      });
      expect(duplicate.status, JSON.stringify(duplicate.json)).toBe(409);
    }

    const rows = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveCustomer.count({
        where: { companyId: DEMO_IDS.companyAlpha, deletedAt: null, phoneHash: firstRaw.phoneHash },
      }),
    );
    expect(rows).toBe(1);
    expect(firstRaw.phoneMasked).toBe(`${phone.slice(0, 3)}****${phone.slice(-4)}`);
  });

  it('9.2 脱敏占位带零宽 / 全角空白仍拒绝写回', async () => {
    const phone = newPhone();
    const created = await createCustomer(adminToken, {
      phone,
      clientSurname: `测试-勿用 掩码规范化${tag}`,
      publicOrPrivate: 2,
    });
    const before = await rawRow(created.id);
    for (const masked of [
      `${phone.slice(0, 3)}****${phone.slice(-4)}\u200b`,
      `${phone.slice(0, 3)}****${phone.slice(-4)}\u3000`,
      `${phone.slice(0, 3)}**\u2060**${phone.slice(-4)}`,
    ]) {
      const rejected = await req('PATCH', `/api/v1/crm/reserve-customers/${created.id}`, {
        token: adminToken,
        body: { phone: masked },
      });
      expect(rejected.status, JSON.stringify(rejected.json)).toBe(400);
      const createdMasked = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: qftBody({ phone: masked }),
      });
      expect(createdMasked.status, JSON.stringify(createdMasked.json)).toBe(400);
    }
    const after = await rawRow(created.id);
    expect(after.phoneEncrypted).toBe(before.phoneEncrypted);
    expect(after.phoneHash).toBe(before.phoneHash);
    expect(after.phoneMasked).toBe(before.phoneMasked);
  });

  it('掩码姓氏在创建和编辑时都被拒绝，编辑失败保留原姓氏', async () => {
    const customer = await createCustomer(adminToken);
    for (const clientSurname of ['王*', '王\u2060*']) {
      const created = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken, body: qftBody({ clientSurname }),
      });
      const updated = await req('PATCH', `/api/v1/crm/reserve-customers/${customer.id}`, {
        token: adminToken, body: { clientSurname },
      });
      expect([created.status, updated.status]).toEqual([400, 400]);
    }
    expect((await rawRow(customer.id)).clientSurname).toBe(customer.sent.clientSurname);
  });

  it('旧哈希可按原串搜索并参与创建、改号查重，历史重复行保留空键', async () => {
    const phone = newPhone();
    const raw = `  ${phone.slice(0, 3)}\u200b${phone.slice(3)}  `;
    const oldHash = hmacBlindIndex(raw.trim());
    const first = await createCustomer(adminToken);
    const second = await createCustomer(adminToken);
    const other = await createCustomer(adminToken);
    const historicalIds = [first.id, second.id].sort();
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.updateMany({
      where: { id: { in: historicalIds } },
      data: { phoneHash: oldHash, phoneEncrypted: encryptPii(raw.trim()), phoneMasked: maskPhone(raw.trim()), phoneDedupeKey: null },
    }));
    const query = new URLSearchParams({ phone: raw }).toString();
    expect((await listCustomers(adminToken, query)).map((row) => row.id).sort()).toEqual(historicalIds);
    expect(await listCustomers(r4SelfToken, query)).toEqual([]);

    for (const body of [qftBody({ phone: raw }), { clientSurname: '测试-勿用 旧格式', phone: raw }]) {
      const duplicate = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body });
      expect(duplicate.status).toBe(409);
    }
    const change = await req('PATCH', `/api/v1/crm/reserve-customers/${other.id}`, {
      token: adminToken, body: { phone: raw },
    });
    expect(change.status).toBe(409);
    const same = await req('PATCH', `/api/v1/crm/reserve-customers/${first.id}`, {
      token: adminToken, body: { phone: raw, remark: '测试-勿用 保留旧号' },
    });
    expect(same.status).toBe(200);
    for (const id of historicalIds) {
      const row = await rawRow(id);
      expect([row.phoneHash, row.phoneDedupeKey]).toEqual([oldHash, null]);
    }
    expect((await listCustomers(adminToken, query)).map((row) => row.id).sort()).toEqual(historicalIds);
  });

  it('9.2 旧格式创建拒绝纯空白姓氏 / 电话，保留旧请求形状与号码长度限制', async () => {
    const legacyBase = {
      storeId: DEMO_IDS.storePudong,
      clientSurname: `测试-勿用 旧格式空白${tag}`,
      phone: newPhone(),
    };
    const cases = [
      { clientSurname: ' ' },
      { clientSurname: '      ' },
      { clientSurname: '\u200b' },
      { clientSurname: '\u3000' },
      { phone: '12345 ' },
      { phone: '12\u2060345' },
      { phone: '1'.repeat(33) },
      { phone: '      ' },
      { phone: '\u200b\u200b\u200b\u200b\u200b\u200b' },
      { phone: '\u3000\u3000\u3000\u3000\u3000\u3000' },
    ];
    for (const overrides of cases) {
      const res = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: { ...legacyBase, ...overrides },
      });
      expect(res.status, `${JSON.stringify(overrides)} -> ${JSON.stringify(res.json)}`).toBe(400);
    }
  });

  it('旧格式号码长度边界按去除不可见字符后的值计算', async () => {
    for (const length of [6, 32]) {
      const value = newPhone().padEnd(length, '0').slice(0, length);
      const created = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken, body: { clientSurname: '测试-勿用 旧格式', phone: ` \u2060${value} ` },
      });
      expect(created.status).toBe(201);
      createdCustomerIds.push(created.json.data.id);
      expect((await rawRow(created.json.data.id)).phoneHash).toBe(hmacBlindIndex(value));
    }
  });

  it('9.2 通用 rules 入口写防撞单规则时与共享锁互斥', async () => {
    const before = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
    expect(before.status).toBe(200);
    const policy = before.json.data as Record<string, unknown>;
    const disable = await req('PUT', '/api/v1/crm/protect-rules', {
      token: adminToken,
      body: { ...policy, maxPrivateCustomersPerStaff: 1000, preventDuplicatePhone: false },
    });
    expect(disable.status, JSON.stringify(disable.json)).toBe(200);

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const locking = prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock_shared(hashtextextended(${`${DEMO_IDS.companyAlpha}:crm:reserve_protect_policy`}, 0))
      `;
      await held;
    });

    let settled = false;
    const genericPut = req('PUT', `/api/v1/rules/COMPANY/${DEMO_IDS.companyAlpha}`, {
      token: adminToken,
      body: {
        ruleDomain: 'CRM_PROTECT',
        ruleKey: 'reserve_protect_policy',
        rulePayload: { ...policy, maxPrivateCustomersPerStaff: 1000, preventDuplicatePhone: true },
      },
    }).then((res) => {
      settled = true;
      return res;
    });

    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(settled).toBe(false);
    } finally {
      release();
    }
    await locking.catch((err) => {
      throw err;
    });
    const saved = await genericPut;
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    const enabled = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
    expect(enabled.json.data.preventDuplicatePhone).toBe(true);

    const restore = await req('PUT', '/api/v1/crm/protect-rules', { token: adminToken, body: policy });
    expect(restore.status, JSON.stringify(restore.json)).toBe(200);
  });

  it('9.2 求购 PATCH 拒绝与 demandKind 不符的户型 / 状态', async () => {
    const created = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buyBody() });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);

    const rentLayout = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { layoutRooms: '2室' },
    });
    expect(rentLayout.status, JSON.stringify(rentLayout.json)).toBe(400);
    const afterLayout = await rawRow(id);
    expect(afterLayout.demandTypeCode).toBe('2室1厅');
    const listedBuy = (await listCustomers(adminToken, `clientSurname=${encodeURIComponent(String(created.json.data.clientSurname))}`)).find(
      (row) => row.id === id,
    )!;
    expect(listedBuy.layoutRooms).toBe('2室1厅');

    const rentedState = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { clientState: 'RENTED' },
    });
    expect(rentedState.status, JSON.stringify(rentedState.json)).toBe(400);
    expect((await rawRow(id)).clientState).toBe('FOLLOWING');

    const rent = await createCustomer(adminToken, { clientSurname: `测试-勿用 求租拒已购${tag}` });
    const boughtOnRent = await req('PATCH', `/api/v1/crm/reserve-customers/${rent.id}`, {
      token: adminToken,
      body: { clientState: 'BOUGHT' },
    });
    expect(boughtOnRent.status, JSON.stringify(boughtOnRent.json)).toBe(400);
    expect((await rawRow(rent.id)).clientState).toBe('FOLLOWING');
  });

  it('9.2 编辑价格沿用创建校验：仅改下限造成 200–150 时 400；旧行只改备注不校验历史倒置', async () => {
    const created = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buyBody() });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);

    const inverted = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { minMoney: '200.00' },
    });
    expect(inverted.status, JSON.stringify(inverted.json)).toBe(400);
    const unchanged = await rawRow(id);
    expect(String(unchanged.minMoney)).toBe('100');
    expect(String(unchanged.maxMoney)).toBe('150');

    const legacyId = randomUUID();
    createdCustomerIds.push(legacyId);
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.create({
        data: {
          id: legacyId,
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storePudong,
          demandKind: 'BUY',
          clientSurname: `测试-勿用 旧行倒置价格${tag}`,
          minMoney: '200.00',
          maxMoney: '150.00',
          publicOrPrivate: 2,
        },
      });
    });
    const remarkOnly = await req('PATCH', `/api/v1/crm/reserve-customers/${legacyId}`, {
      token: adminToken,
      body: { remark: '测试-勿用 旧行仅改备注' },
    });
    expect(remarkOnly.status, JSON.stringify(remarkOnly.json)).toBe(200);
    expect((await rawRow(legacyId)).remark).toBe('测试-勿用 旧行仅改备注');
  });

  it('9.2 旧格式创建拒绝倒置预算，合法旧格式仍可正常写入', async () => {
    const inverted = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 旧体倒置预算${tag}`,
        phone: newPhone(),
        businessType: 'WHOLE',
        demandTypeCode: '2室',
        minMoney: '200.00',
        maxMoney: '100.00',
        urgencyLevel: 'MEDIUM',
        publicOrPrivate: 1,
      },
    });
    expect(inverted.status, JSON.stringify(inverted.json)).toBe(400);

    const legacy = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 旧体正常预算${tag}`,
        phone: newPhone(),
        businessType: 'WHOLE',
        demandTypeCode: '2室',
        minMoney: '100.00',
        maxMoney: '200.00',
        urgencyLevel: 'MEDIUM',
        publicOrPrivate: 1,
      },
    });
    expect(legacy.status, JSON.stringify(legacy.json)).toBe(201);
    createdCustomerIds.push(legacy.json.data.id as string);
    const raw = await rawRow(legacy.json.data.id as string);
    expect(raw.minMoney?.toString()).toBe('100');
    expect(raw.maxMoney?.toString()).toBe('200');
  });

  it('9.2 并发 PATCH 分别只改价格一端时串行校验，最终不留下倒置区间', async () => {
    const created = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ minMoney: '100.00', maxMoney: '200.00' }),
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);

    const [raiseMin, lowerMax] = await Promise.all([
      req('PATCH', `/api/v1/crm/reserve-customers/${id}`, { token: adminToken, body: { minMoney: '175.00' } }),
      req('PATCH', `/api/v1/crm/reserve-customers/${id}`, { token: adminToken, body: { maxMoney: '150.00' } }),
    ]);
    expect([raiseMin.status, lowerMax.status].sort((a, b) => a - b)).toEqual([200, 400]);

    const after = await rawRow(id);
    const min = Number(after.minMoney);
    const max = Number(after.maxMoney);
    expect(Number.isFinite(min) && Number.isFinite(max)).toBe(true);
    expect(min).toBeLessThanOrEqual(max);
    // 先提交的一笔保留，后到的一笔因看到新区间而被 400 拒绝。
    expect(`${min}-${max}`).toBe(raiseMin.status === 200 ? '175-200' : '100-150');
  });

  it('工作台「租客意向」「租客来源」不统计求购，储备客源总数仍按原口径', async () => {
    const overviewBefore = await req('GET', '/api/v1/workbench/overview?role=boss', { token: adminToken });
    expect(overviewBefore.status, JSON.stringify(overviewBefore.json)).toBe(200);
    const followingBefore = overviewBefore.json.data.contracts.tenantIntention.following as number;
    const totalBefore = overviewBefore.json.data.housingOverview.reserveStats.customersTotal as number;
    const channel = `测试-勿用来源-${tag}`;
    const sourceCount = (overview: typeof overviewBefore) =>
      (overview.json.data.customerAndAfterSales.tenantSources as Array<{ label: string; count: number }>).find(
        (item) => item.label === channel,
      )?.count ?? 0;
    expect(sourceCount(overviewBefore)).toBe(0);

    const created = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ sourceChannelCode: channel }),
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);
    expect((await rawRow(id)).clientState).toBe('FOLLOWING');
    expect((await rawRow(id)).demandKind).toBe('BUY');

    const overviewAfter = await req('GET', '/api/v1/workbench/overview?role=boss', { token: adminToken });
    expect(overviewAfter.status, JSON.stringify(overviewAfter.json)).toBe(200);
    expect(overviewAfter.json.data.contracts.tenantIntention.following).toBe(followingBefore);
    expect(sourceCount(overviewAfter)).toBe(0);
    expect(overviewAfter.json.data.housingOverview.reserveStats.customersTotal).toBe(totalBefore + 1);
  });

  it('9.2 迁移后 buy_house_type 为 NULL 的旧求购行只改备注可保存，户型仍为空', async () => {
    const id = randomUUID();
    createdCustomerIds.push(id);
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.create({
        data: {
          id,
          companyId: DEMO_IDS.companyAlpha,
          storeId: DEMO_IDS.storePudong,
          demandKind: 'BUY',
          clientSurname: `测试-勿用 旧求购空户型${tag}`,
          publicOrPrivate: 2,
        },
      });
    });
    const patch = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { remark: '测试-勿用 仅改备注' },
    });
    expect(patch.status, JSON.stringify(patch.json)).toBe(200);
    const raw = await rawRow(id);
    expect(raw.remark).toBe('测试-勿用 仅改备注');
    expect(raw.buyHouseType).toBeNull();
    expect(raw.demandTypeCode).toBeNull();
  });

  it('9.2 我的客源混合导出列头不带单位，按行标注求租元 / 求购万元', async () => {
    const base = `测试-勿用 混合导出${tag}`;
    const rent = await createCustomer(adminToken, { clientSurname: `${base}租` });
    const buySent = buyBody({ clientSurname: `${base}购` });
    const buy = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buySent });
    expect(buy.status, JSON.stringify(buy.json)).toBe(201);
    createdCustomerIds.push(buy.json.data.id);

    const exportRes = await req(
      'GET',
      `/api/v1/crm/reserve-customers/export?onlyMine=true&clientSurname=${encodeURIComponent(base)}`,
      { token: adminToken },
    );
    expect(exportRes.status).toBe(200);
    const rows = sheetRows(exportRes.raw);
    expect(rows[0].map((c) => String(c))).toEqual([
      '店面',
      '客户姓氏',
      '求租位置',
      '求租类型',
      '需求户型',
      '面积区间（㎡）',
      '价格区间',
      '客户来源',
      '用途',
      '业务员',
      '着急程度',
      '跟进',
      '客户状态',
      '数据来源',
      '录入人员',
      '登记时间',
    ]);
    const rentLine = rows.find((r) => String(r[1]) === rent.sent.clientSurname)!;
    const buyLine = rows.find((r) => String(r[1]) === buySent.clientSurname)!;
    expect(String(rentLine[6])).toBe('1000.00-2000.00 元');
    expect(String(buyLine[6])).toBe('100.00-150.00 万元');
  });

  it('9.2 未指定 demandKind 的通用导出使用中性列头并按行标注单位', async () => {
    const base = `测试-勿用 通用导出${tag}`;
    const rent = await createCustomer(adminToken, { clientSurname: `${base}租` });
    const buySent = buyBody({ clientSurname: `${base}购` });
    const buy = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buySent });
    expect(buy.status, JSON.stringify(buy.json)).toBe(201);
    createdCustomerIds.push(buy.json.data.id);

    const exportRes = await req(
      'GET',
      `/api/v1/crm/reserve-customers/export?clientSurname=${encodeURIComponent(base)}`,
      { token: adminToken },
    );
    expect(exportRes.status).toBe(200);
    const rows = sheetRows(exportRes.raw);
    expect(rows[0].map((c) => String(c))).toEqual([
      '店面',
      '客户姓氏',
      '求租位置',
      '求租类型',
      '需求户型',
      '面积区间（㎡）',
      '价格区间',
      '客户来源',
      '用途',
      '业务员',
      '着急程度',
      '跟进',
      '客户状态',
      '数据来源',
      '录入人员',
      '登记时间',
    ]);
    expect(String(rows[0][rows[0].length - 1])).toBe('登记时间');
    const rentLine = rows.find((r) => String(r[1]) === rent.sent.clientSurname)!;
    const buyLine = rows.find((r) => String(r[1]) === buySent.clientSurname)!;
    expect(String(rentLine[6])).toBe('1000.00-2000.00 元');
    expect(String(buyLine[6])).toBe('100.00-150.00 万元');
  });

  it('9.2 只按姓氏筛选导出不依赖 onlyMine：单求购与混合均为中性列头并标注万元 / 元', async () => {
    const base = `测试-勿用 按ID导出${tag}`;
    const rent = await createCustomer(adminToken, { clientSurname: `${base}租` });
    const buySent = buyBody({ clientSurname: `${base}购` });
    const buy = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: buySent });
    expect(buy.status, JSON.stringify(buy.json)).toBe(201);
    const buyId = buy.json.data.id as string;
    createdCustomerIds.push(buyId);

    const onlyBuy = await req(
      'GET',
      `/api/v1/crm/reserve-customers/export?${new URLSearchParams({ clientSurname: String(buySent.clientSurname) })}`,
      { token: adminToken },
    );
    expect(onlyBuy.status).toBe(200);
    const onlyBuyRows = sheetRows(onlyBuy.raw);
    const onlyBuyHeaders = onlyBuyRows[0].map((c) => String(c));
    expect(onlyBuyHeaders).toEqual([...RESERVE_CUSTOMER_MIXED_EXPORT_HEADERS]);
    expect(onlyBuyHeaders[6]).toBe('价格区间');
    expect(onlyBuyHeaders.includes('价格区间（元）')).toBe(false);
    expect(onlyBuyHeaders.includes('价格区间（万元）')).toBe(false);
    expect(String(onlyBuyRows[1][6])).toBe('100.00-150.00 万元');

    const mixed = await req(
      'GET',
      `/api/v1/crm/reserve-customers/export?${new URLSearchParams({ clientSurname: base })}`,
      { token: adminToken },
    );
    expect(mixed.status).toBe(200);
    const mixedRows = sheetRows(mixed.raw);
    const mixedBuyLine = mixedRows.find((r) => String(r[1]) === buySent.clientSurname)!;
    const mixedRentLine = mixedRows.find((r) => String(r[1]) === rent.sent.clientSurname)!;
    expect(String(mixedBuyLine[6])).toBe('100.00-150.00 万元');
    expect(String(mixedRentLine[6])).toBe('1000.00-2000.00 元');
  });

  it('9.2 普通筛选导出命中的子集，筛不到结果导出零行，非法 ids 返回 400', async () => {
    const base = `测试-勿用 导出子集${tag}`;
    const first = await createCustomer(adminToken, { clientSurname: `${base}甲` });
    const second = await createCustomer(adminToken, { clientSurname: `${base}乙` });

    const subset = await exportSurnames(adminToken, new URLSearchParams({
      clientSurname: String(first.sent.clientSurname),
    }).toString());
    expect(subset).toEqual([first.sent.clientSurname]);
    expect(subset.includes(String(second.sent.clientSurname))).toBe(false);

    const none = await exportSurnames(adminToken, new URLSearchParams({ clientSurname: `${base}无匹配` }).toString());
    expect(none).toEqual([]);

    const invalid = await req('GET', '/api/v1/crm/reserve-customers/export?ids=not-a-uuid', { token: adminToken });
    expect(invalid.status).toBe(400);
  });

  it('#205 导出 150 条并与列表逐页同序；全部更多筛选在分页前生效', async () => {
    const base = `导出分页${tag}`;
    const phone = newPhone();
    // 北京时间 11 月 30 日 00:30；150 行同一登记时间，验证翻页不会重复或漏行。
    const createdAt = new Date('2026-11-29T16:30:00.000Z');
    const match: Prisma.ReserveCustomerCreateManyInput = {
      companyId: DEMO_IDS.companyAlpha,
      storeId: DEMO_IDS.storePudong,
      clientSurname: '',
      demandKind: 'BUY',
      demandTypeCode: '1室1厅',
      decorationDemand: '精装房',
      minArea: '30.00',
      maxArea: '50.00',
      minMoney: '150.00',
      maxMoney: null,
      contactType: 'WECHAT',
      urgencyLevel: 'HIGH',
      sourceChannelCode: '58',
      salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      createdAt,
      followUpAt: new Date(),
      followUpLogs: [{ content: '测试-勿用 跟进记录' }],
      phoneEncrypted: encryptPii(phone),
      phoneHash: hmacBlindIndex(phone),
      phoneMasked: maskPhone(phone),
      publicOrPrivate: 2,
    };
    const misses: Array<Partial<Prisma.ReserveCustomerCreateManyInput>> = [
      { demandKind: 'RENT' },
      { demandTypeCode: 'join_demand' },
      { decorationDemand: '毛坯房' },
      { minArea: null, maxArea: null },
      { maxArea: '49.99' },
      { minMoney: '150.01' },
      { contactType: 'PHONE' },
      { contactType: null },
      { urgencyLevel: 'LOW' },
      { sourceChannelCode: '闲鱼' },
      { salesmanMemberId: DEMO_IDS.memberAlphaAgent },
      { createdAt: new Date('2026-11-29T15:59:59.999Z') },
      { createdAt: new Date('2026-11-30T16:00:00.000Z') },
      { followUpLogs: [] },
      { followUpLogs: { content: '测试-勿用 历史非数组' } },
      { followUpLogs: Prisma.JsonNull },
      { followUpAt: null },
      { followUpAt: new Date(Date.now() - 9 * 86_400_000) },
    ];
    const matching = Array.from({ length: 150 }, (_, index) => ({
      ...match, id: randomUUID(), clientSurname: `测试-勿用 ${base}-${index}`,
    }));
    const excluded = misses.map((miss, index) => ({
      ...match, ...miss, id: randomUUID(), clientSurname: `测试-勿用 ${base}-排除${index}`,
    }));
    const fixtures = [...matching, ...excluded];
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.createMany({ data: fixtures }));
    createdCustomerIds.push(...fixtures.map((row) => row.id));

    const query = new URLSearchParams({
      clientSurname: base,
      demandKind: 'BUY',
      layoutRooms: '1室1厅',
      decorationDemand: '精装房',
      areaBand: '50-100',
      priceBand: '100-150',
      contactType: 'WECHAT',
      urgencyLevel: 'HIGH',
      sourceChannelCode: '58同城',
      salesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      createdFrom: '2026-11-30',
      createdTo: '2026-11-30',
      followUpCycle: '0-7天',
    });
    const first = await req('GET', `/api/v1/crm/reserve-customers?${query}&pageSize=100&page=1&withSummary=true`, { token: adminToken });
    const second = await listCustomers(adminToken, `${query}&page=2`);
    expect(first.status).toBe(200);
    expect(first.json.meta.pagination).toEqual({
      page: 1, pageSize: 100, total: 150,
      summary: { privateCount: 0, publicCount: 150, urgentCount: 150, bookedCount: 0 },
    });
    expect(first.json.data).toHaveLength(100);
    expect(second).toHaveLength(50);
    const list = [...(first.json.data as CustomerRow[]), ...second].map((row) => row.clientSurname);
    expect([...list].sort()).toEqual(matching.map((row) => row.clientSurname).sort());

    const result = await req('GET', `/api/v1/crm/reserve-customers/export?${query}&page=2&pageSize=20`, { token: adminToken });
    expect(result.status).toBe(200);
    expect(result.headers[RESERVE_CUSTOMER_EXPORT_COUNT_HEADER.toLowerCase()]).toBe('150');
    expect(result.headers[RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER.toLowerCase()]).toBe('false');
    const [headers, ...rows] = sheetRows(result.raw);
    expect(headers).toEqual([...RESERVE_CUSTOMER_BUY_EXPORT_HEADERS]);
    expect(rows.map((row) => row[1])).toEqual(list);
    expect(rows.flat()).not.toContain(phone);
    expect(rows.flat()).not.toContain(maskPhone(phone));

    query.delete('demandKind');
    query.delete('layoutRooms');
    expect(await exportSurnames(adminToken, query.toString())).not.toContain(excluded[0].clientSurname);
    query.set('followUpCycle', '未跟进');
    expect((await exportSurnames(adminToken, query.toString())).sort())
      .toEqual(excluded.slice(13, 16).map((row) => row.clientSurname).sort());
  });

  it('#205 保持门店、私客和租户范围；拒绝手拼 ids', async () => {
    const base = `导出范围${tag}`;
    const mine = await createCustomer(r4SelfToken, { clientSurname: `测试-勿用 ${base}我的` });
    const hidden = await createCustomer(adminToken, { clientSurname: `测试-勿用 ${base}他人私客` });
    await createCustomer(adminToken, { storeId: DEMO_IDS.storeXuhui, clientSurname: `测试-勿用 ${base}他店公客`, publicOrPrivate: 2 });
    const query = new URLSearchParams({ clientSurname: base, rentScope: 'WHOLE' });
    expect(await exportSurnames(r4SelfToken, query.toString())).toEqual([mine.sent.clientSurname]);
    expect(await exportSurnames(betaAdminToken, query.toString())).toEqual([]);
    for (const ids of [mine.id, `${mine.id},${hidden.id}`, hidden.id, '', 'not-a-uuid']) {
      query.set('ids', ids);
      const res = await req('GET', `/api/v1/crm/reserve-customers/export?${query}`, { token: r4SelfToken });
      expect(res.status).toBe(400);
      expect(res.json.error.message).toContain('导出不接受 ids 参数');
    }
    query.delete('ids');
    query.set('rentScope', 'JOINT');
    expect(await exportSurnames(r4SelfToken, query.toString())).toEqual([]);
  });

  it('#205 联系方式类型缺失的旧行仅在超管用完整号码命中后导出', async () => {
    const phone = newPhone();
    const base = `导出旧号码${tag}`;
    const customer = await createCustomer(adminToken, {
      clientSurname: `测试-勿用 ${base}`, phone, publicOrPrivate: 2,
    });
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.update({
      where: { id: customer.id }, data: { contactType: null },
    }));
    const query = new URLSearchParams({ clientSurname: base, contactType: 'QQ' });
    expect(await exportSurnames(adminToken, query.toString())).toEqual([]);
    query.set('phone', phone.slice(0, 7));
    expect(await exportSurnames(adminToken, query.toString())).toEqual([]);
    query.set('phone', phone);
    expect(await exportSurnames(r4SelfToken, query.toString())).toEqual([]);
    expect(await exportSurnames(adminToken, query.toString())).toEqual([customer.sent.clientSurname]);
  });

  it('#205 5001 条只导出排序后的前 5000 条；恰好 5000 条不提示截断', async () => {
    const base = `导出上限${tag}`;
    const fixtures = Array.from({ length: 5001 }, (_, index) => ({
      id: randomUUID(),
      companyId: DEMO_IDS.companyAlpha,
      storeId: DEMO_IDS.storePudong,
      clientSurname: `测试-勿用 ${base}-${index}`,
      createdAt: new Date(1_800_000_000_000 + index * 1000),
    }));
    for (let start = 0; start < fixtures.length; start += 1000) {
      const chunk = fixtures.slice(start, start + 1000);
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.createMany({ data: chunk }));
      createdCustomerIds.push(...chunk.map((row) => row.id));
    }
    const query = new URLSearchParams({ clientSurname: base, demandKind: 'RENT' });
    const first = await req('GET', `/api/v1/crm/reserve-customers/export?${query}`, { token: adminToken });
    expect(first.status).toBe(200);
    expect(first.headers[RESERVE_CUSTOMER_EXPORT_COUNT_HEADER.toLowerCase()]).toBe('5000');
    expect(first.headers[RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER.toLowerCase()]).toBe('true');
    expect(first.headers['access-control-expose-headers']).toContain(RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER);
    const [headers, ...rows] = sheetRows(first.raw);
    expect(headers).toEqual([...RESERVE_CUSTOMER_EXPORT_HEADERS]);
    expect(rows.map((row) => row[1])).toEqual(fixtures.slice(1).reverse().map((row) => row.clientSurname));

    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.delete({ where: { id: fixtures[0].id } }));
    const exact = await req('GET', `/api/v1/crm/reserve-customers/export?${query}`, { token: adminToken });
    expect(exact.status).toBe(200);
    expect(exact.headers[RESERVE_CUSTOMER_EXPORT_COUNT_HEADER.toLowerCase()]).toBe('5000');
    expect(exact.headers[RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER.toLowerCase()]).toBe('false');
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

  it('9.2 防撞单命中他店不可见私客时只返回通用冲突提示，不泄露对方姓氏', async () => {
    const phone = newPhone();
    const otherSurname = `测试-勿用 他店私客${tag}`;
    const other = await req('POST', '/api/v1/crm/reserve-customers', {
      token: r8OtherStoreToken,
      body: qftBody({
        storeId: DEMO_IDS.storeXuhui,
        clientSurname: otherSurname,
        phone,
        publicOrPrivate: 1,
      }),
    });
    expect(other.status, JSON.stringify(other.json)).toBe(201);
    createdCustomerIds.push(other.json.data.id as string);

    const hit = await req('POST', '/api/v1/crm/reserve-customers', {
      token: r4SelfToken,
      body: qftBody({
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 本店撞单${tag}`,
        phone,
        publicOrPrivate: 1,
      }),
    });
    expect(hit.status, JSON.stringify(hit.json)).toBe(409);
    expect(hit.json.error.message).toBe('客户手机号已存在（防撞单保护已开启）');
    expect(hit.json.error.message).not.toContain('他店私客');
    expect(JSON.stringify(hit.json)).not.toContain(otherSurname);
  });

  it('9.2 本次提交的求购 / 求租预算拒绝负数，历史负值只改备注不被误伤', async () => {
    const buyNegative = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ minMoney: '-2.00', maxMoney: '-1.00' }),
    });
    expect(buyNegative.status, JSON.stringify(buyNegative.json)).toBe(400);

    const rentNegative = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({ minMoney: '-1.00', maxMoney: '10.00' }),
    });
    expect(rentNegative.status, JSON.stringify(rentNegative.json)).toBe(400);

    const created = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ clientSurname: `测试-勿用 预算旧行${tag}` }),
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);

    const patchNegative = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { minMoney: '-0.50' },
    });
    expect(patchNegative.status, JSON.stringify(patchNegative.json)).toBe(400);

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.update({
        where: { id },
        data: { minMoney: '-1.00', maxMoney: '-0.50' },
      });
    });
    const remarkOnly = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { remark: '测试-勿用 历史负预算只改备注' },
    });
    expect(remarkOnly.status, JSON.stringify(remarkOnly.json)).toBe(200);
    const raw = await rawRow(id);
    expect(raw.minMoney?.toString()).toBe('-1');
    expect(raw.maxMoney?.toString()).toBe('-0.5');
    expect(raw.remark).toBe('测试-勿用 历史负预算只改备注');
  });

  it('9.2 求购房型 / 付款方式按各自枚举校验，旧行未提交字段可继续留空', async () => {
    const wrongHouseType = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ buyHouseType: '按揭' }),
    });
    expect(wrongHouseType.status, JSON.stringify(wrongHouseType.json)).toBe(400);

    const wrongPayment = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ paymentMethod: '高层' }),
    });
    expect(wrongPayment.status, JSON.stringify(wrongPayment.json)).toBe(400);

    const created = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ clientSurname: `测试-勿用 枚举旧行${tag}` }),
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);

    const wrongHouseTypePatch = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { buyHouseType: '按揭' },
    });
    expect(wrongHouseTypePatch.status, JSON.stringify(wrongHouseTypePatch.json)).toBe(400);
    const wrongPaymentPatch = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { paymentMethod: '高层' },
    });
    expect(wrongPaymentPatch.status, JSON.stringify(wrongPaymentPatch.json)).toBe(400);
    const afterInvalid = await rawRow(id);
    expect(afterInvalid.buyHouseType).toBe('高层');
    expect(afterInvalid.paymentMethod).toBe('按揭');

    // 旧行把两个字段留空时，只改备注仍可通过，且不被强制补值。
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.reserveCustomer.update({
        where: { id },
        data: { buyHouseType: null, paymentMethod: null },
      });
    });
    const remarkOnly = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { remark: '测试-勿用 旧行枚举留空只改备注' },
    });
    expect(remarkOnly.status, JSON.stringify(remarkOnly.json)).toBe(200);
    const raw = await rawRow(id);
    expect(raw.buyHouseType).toBeNull();
    expect(raw.paymentMethod).toBeNull();
  });

  it('9.2 防撞单开启时并发录入同号只成功一条，关闭时仍允许合法重复', async () => {
    const phone = newPhone();
    const attempts = Array.from({ length: 4 }, (_, index) =>
      req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: qftBody({
          clientSurname: `测试-勿用 并发撞单${tag}-${index}`,
          phone,
        }),
      }),
    );
    const results = await Promise.all(attempts);
    const succeeded = results.filter((res) => res.status === 201);
    const conflicts = results.filter((res) => res.status === 409);
    expect(succeeded, results.map((res) => `${res.status}:${JSON.stringify(res.json)}`).join('\n')).toHaveLength(1);
    expect(conflicts).toHaveLength(3);
    const createdId = succeeded[0].json.data.id as string;
    createdCustomerIds.push(createdId);
    const raw = await rawRow(createdId);
    const samePhoneRows = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) =>
      tx.reserveCustomer.count({
        where: {
          companyId: DEMO_IDS.companyAlpha,
          deletedAt: null,
          phoneHash: raw.phoneHash,
        },
      }),
    );
    expect(samePhoneRows).toBe(1);

    const before = await req('GET', '/api/v1/crm/protect-rules', { token: adminToken });
    expect(before.status).toBe(200);
    const policy = before.json.data as Record<string, unknown>;
    const disable = await req('PUT', '/api/v1/crm/protect-rules', {
      token: adminToken,
      body: { ...policy, maxPrivateCustomersPerStaff: 1000, preventDuplicatePhone: false },
    });
    expect(disable.status, JSON.stringify(disable.json)).toBe(200);
    const duplicatePhone = newPhone();
    try {
      const first = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: qftBody({ clientSurname: `测试-勿用 关闭撞单甲${tag}`, phone: duplicatePhone }),
      });
      const second = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: qftBody({ clientSurname: `测试-勿用 关闭撞单乙${tag}`, phone: duplicatePhone }),
      });
      expect(first.status, JSON.stringify(first.json)).toBe(201);
      expect(second.status, JSON.stringify(second.json)).toBe(201);
      createdCustomerIds.push(first.json.data.id as string, second.json.data.id as string);
      expect((await rawRow(first.json.data.id)).phoneDedupeKey).toBeNull();
      expect((await rawRow(second.json.data.id)).phoneDedupeKey).toBeNull();
    } finally {
      const restore = await req('PUT', '/api/v1/crm/protect-rules', {
        token: adminToken,
        body: policy,
      });
      expect(restore.status, JSON.stringify(restore.json)).toBe(200);
    }

    // 关闭期间写入的空去重键行，在重新开启后仍按号码哈希参与查重。
    const afterRestore = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: qftBody({ clientSurname: `测试-勿用 重开撞单${tag}`, phone: duplicatePhone }),
    });
    expect(afterRestore.status, JSON.stringify(afterRestore.json)).toBe(409);
  });
  it('旧版实际生成的长短电话掩码及其可见文本均不能创建或覆盖客源', async () => {
    const customer = await createCustomer(adminToken, { publicOrPrivate: 2 });
    const before = await rawRow(customer.id);
    for (const original of ['1\u20603800000001', '1\u200b3456\u20607', '\u2060\u200b80000\u200b\u2060001']) {
      const mask = maskPhone(original);
      for (const phone of [mask, mask.replace(/[\u2060\u200b]/g, '')]) {
        const create = await req('POST', '/api/v1/crm/reserve-customers', { token: adminToken, body: qftBody({ phone }) });
        const patch = await req('PATCH', `/api/v1/crm/reserve-customers/${customer.id}`, { token: adminToken, body: { phone } });
        expect([create.status, patch.status]).toEqual([400, 400]);
        const after = await rawRow(customer.id);
        expect([after.phoneEncrypted, after.phoneHash, after.phoneDedupeKey]).toEqual([
          before.phoneEncrypted, before.phoneHash, before.phoneDedupeKey,
        ]);
      }
    }
  });

  it('含补充平面字符的联系方式掩码不能覆盖原号码', async () => {
    const phone = '1234567890𝟙';
    const customer = await createCustomer(adminToken, { phone });
    const before = await rawRow(customer.id);
    expect(customer.body.phoneMasked).toBe('123****890𝟙');
    expect(decryptPii(before.phoneEncrypted!)).toBe(phone);

    const patch = await req('PATCH', `/api/v1/crm/reserve-customers/${customer.id}`, {
      token: adminToken,
      body: { phone: customer.body.phoneMasked },
    });
    expect(patch.status).toBe(400);
    const after = await rawRow(customer.id);
    expect([after.phoneEncrypted, after.phoneHash, after.phoneMasked, after.phoneDedupeKey]).toEqual([
      before.phoneEncrypted, before.phoneHash, before.phoneMasked, before.phoneDedupeKey,
    ]);
  });

  it('纯格式字符的历史原串仍是精确电话条件，列表与导出只匹配对应的旧哈希', async () => {
    const rawPhone = '\u2060\u200b'.repeat(4);
    const historic = await createCustomer(adminToken, { publicOrPrivate: 2 });
    const unrelated = await createCustomer(adminToken, { publicOrPrivate: 2 });
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.update({
      where: { id: historic.id },
      data: { phoneHash: hmacBlindIndex(rawPhone), phoneEncrypted: encryptPii(rawPhone), phoneDedupeKey: null },
    }));
    const query = new URLSearchParams({ phone: rawPhone }).toString();
    expect((await listCustomers(r4SelfToken)).some((row) => row.id === unrelated.id)).toBe(true);
    expect((await listCustomers(adminToken, query)).map((row) => row.id)).toEqual([historic.id]);
    expect(await exportSurnames(adminToken, query)).toEqual([historic.sent.clientSurname]);
    expect(await listCustomers(r4SelfToken, query)).toEqual([]);
    expect(await exportSurnames(r4SelfToken, query)).toEqual([]);
    expect(await listCustomers(adminToken, new URLSearchParams({ phone: '\u2060'.repeat(6) }).toString())).toEqual([]);
  });

  it('历史复姓的原串和规范化子串均命中，正常字符不能被当作不可见分隔符', async () => {
    const rawName = `欧\u2060阳${tag}`;
    const customer = await createCustomer(adminToken, { publicOrPrivate: 2 });
    await createCustomer(adminToken, { clientSurname: `欧甲阳${tag}`, publicOrPrivate: 2 });
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.update({
      where: { id: customer.id }, data: { clientSurname: rawName },
    }));
    for (const clientSurname of [rawName, `欧阳${tag}`, `欧阳${tag.slice(0, 4)}`]) {
      const query = new URLSearchParams({ clientSurname }).toString();
      expect((await listCustomers(adminToken, query)).map((row) => row.id)).toEqual([customer.id]);
      expect(await exportSurnames(adminToken, query)).toEqual([rawName]);
    }
    expect((await rawRow(customer.id)).clientSurname).toBe(rawName);
  });

  it('微信联系方式只改大小写也更新密文，既有合法重复和空键继续保留', async () => {
    const first = await createCustomer(adminToken, { contactType: 'WECHAT', publicOrPrivate: 2 });
    const second = await createCustomer(adminToken, { contactType: 'WECHAT', publicOrPrivate: 2 });
    const before = 'WTest001';
    const after = 'wtest001';
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.updateMany({
      where: { id: { in: [first.id, second.id] } },
      data: { phoneHash: hmacBlindIndex(before), phoneEncrypted: encryptPii(before), phoneDedupeKey: null },
    }));
    const same = await rawRow(second.id);
    const patch = await req('PATCH', `/api/v1/crm/reserve-customers/${first.id}`, { token: adminToken, body: { phone: after } });
    expect(patch.status).toBe(200);
    const row = await rawRow(first.id);
    expect([decryptPii(row.phoneEncrypted!), row.phoneHash, row.phoneDedupeKey]).toEqual([after, hmacBlindIndex(before), null]);
    expect((await rawRow(second.id)).phoneEncrypted).toBe(same.phoneEncrypted);
  });

  it('旧微信号含格式字符时按实际写入的哈希防撞，原样重提保留历史密文与空键', async () => {
    const original = `W\u2060Test001${tag}`;
    const submitted = original.toLowerCase();
    const canonical = submitted.replace('\u2060', '');
    const historical = await createCustomer(adminToken, { contactType: 'WECHAT' });
    const occupied = await createCustomer(adminToken, { contactType: 'WECHAT', phone: canonical });
    const before = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.update({
      where: { id: historical.id },
      data: { phoneEncrypted: encryptPii(original), phoneHash: hmacBlindIndex(original), phoneDedupeKey: null },
    }));
    const patch = (phone: string) => req('PATCH', `/api/v1/crm/reserve-customers/${historical.id}`, { token: adminToken, body: { phone } });
    expect((await patch(original)).status).toBe(200);
    expect((await patch(submitted)).status).toBe(409);
    const retained = await rawRow(historical.id);
    expect([retained.phoneEncrypted, retained.phoneHash, retained.phoneDedupeKey]).toEqual([before.phoneEncrypted, before.phoneHash, null]);
    expect((await rawRow(occupied.id)).phoneDedupeKey).toBe(hmacBlindIndex(canonical));

    // 关闭期间产生的占用记录没有唯一键，也必须由改号查重发现。
    await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.update({
      where: { id: occupied.id }, data: { phoneDedupeKey: null },
    }));
    expect((await patch(submitted)).status).toBe(409);
    expect((await rawRow(occupied.id)).phoneDedupeKey).toBeNull();
    const release = await req('PATCH', `/api/v1/crm/reserve-customers/${occupied.id}`, { token: adminToken, body: { phone: newPhone() } });
    expect(release.status).toBe(200);
    expect((await patch(submitted)).status).toBe(200);
    const changed = await rawRow(historical.id);
    expect([decryptPii(changed.phoneEncrypted!), changed.phoneHash, changed.phoneDedupeKey])
      .toEqual([canonical, hmacBlindIndex(canonical), hmacBlindIndex(canonical)]);
  });

  it('查询候选和正式改派都要求查看与改派权限，单独授予任一项均不能改动归属', async () => {
    const transferOnly = await createRole({
      label: '仅改派', account: `test.rc.transfer.${tag}@demo.local`, departmentId: DEMO_IDS.deptAlphaPudong,
      storeId: DEMO_IDS.storePudong, dataRange: 'STORE', authCodes: ['reserve_bacth_editsalesman'],
    });
    const customer = await createCustomer(adminToken, { publicOrPrivate: 2 });
    const before = await rawRow(customer.id);
    const ids = [customer.id];
    expect((await req('GET', '/api/v1/crm/reserve-customers', { token: transferOnly })).status).toBe(403);
    expect((await listCustomers(r6NoAmountToken)).some((row) => row.id === customer.id)).toBe(true);
    for (const token of [transferOnly, r6NoAmountToken]) {
      const candidates = await req('POST', '/api/v1/crm/reserve-customers/transfer-candidates', { token, body: { ids } });
      const assign = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
        token, body: { ids, targetType: 'RESERVE_CUSTOMER', newSalesmanMemberId: DEMO_IDS.memberAlphaAgent },
      });
      expect([candidates.status, assign.status]).toEqual([403, 403]);
    }
    const after = await rawRow(customer.id);
    expect([after.salesmanMemberId, after.followerMemberId]).toEqual([before.salesmanMemberId, before.followerMemberId]);
  });

  it('两个接手人都须能在目标门店查看私客，跨店授权按门店或具体分组生效', async () => {
    const tenant = (await resolveTenantFromBearer(prisma, `Bearer ${r4SelfToken}`, 'crm-transfer-scope'))!;
    const inGroup = await createCustomer(adminToken, { storeId: DEMO_IDS.storeXuhui, groupId: DEMO_IDS.groupXuhuiA });
    const outsideGroup = await createCustomer(adminToken, { storeId: DEMO_IDS.storeXuhui });
    const candidate = async (ids: string[]) => {
      const result = await req('POST', '/api/v1/crm/reserve-customers/transfer-candidates', { token: adminToken, body: { ids } });
      expect(result.status).toBe(200);
      return (result.json.data as string[]).includes(tenant.memberId);
    };
    const transfer = (ids: string[], salesman: string, follower: string) => req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: adminToken, body: { ids, targetType: 'RESERVE_CUSTOMER', newSalesmanMemberId: salesman, newFollowerMemberId: follower },
    });
    const setRange = (stores: string[], groups: string[]) => prisma.withTenant(tenant.companyId, (tx) =>
      tx.visibleRangePolicy.update({ where: { positionId: tenant.positionId }, data: { canSeeStoreIds: stores, canSeeStoreGroupIds: groups } }));
    const ids = [inGroup.id, outsideGroup.id];
    try {
      expect(await candidate(ids)).toBe(false);
      expect((await transfer(ids, tenant.memberId, DEMO_IDS.memberAlphaAdmin)).status).toBe(404);
      expect((await transfer(ids, DEMO_IDS.memberAlphaAdmin, tenant.memberId)).status).toBe(404);
      expect((await rawRow(inGroup.id)).salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
      await setRange([], [DEMO_IDS.groupXuhuiA]);
      expect(await candidate([inGroup.id])).toBe(true);
      expect(await candidate(ids)).toBe(false);
      expect((await transfer(ids, tenant.memberId, tenant.memberId)).status).toBe(404);
      expect((await transfer([inGroup.id], tenant.memberId, tenant.memberId)).status).toBe(200);
      const switched = await req('PUT', '/api/v1/auth/work-context', { token: r4SelfToken, body: { mode: 'STORE', storeId: DEMO_IDS.storeXuhui } });
      expect(switched.status).toBe(200);
      expect((await listCustomers(r4SelfToken)).some((row) => row.id === inGroup.id)).toBe(true);
      await setRange([DEMO_IDS.storeXuhui], []);
      expect(await candidate(ids)).toBe(true);
      expect((await transfer(ids, tenant.memberId, tenant.memberId)).status).toBe(200);
      expect((await listCustomers(r4SelfToken)).some((row) => row.id === outsideGroup.id)).toBe(true);
    } finally {
      await setRange(tenant.visibleRangePolicy.canSeeStoreIds ?? [], tenant.visibleRangePolicy.canSeeStoreGroupIds);
      await req('PUT', '/api/v1/auth/work-context', { token: r4SelfToken, body: { mode: 'STORE', storeId: tenant.storeId } });
    }
  });

  it('改派真实事务在提交前持有两个接手人的成员锁，独立事务不能插入停用操作', async () => {
    const tenant = (await resolveTenantFromBearer(prisma, `Bearer ${adminToken}`, 'crm-transfer-lock'))!;
    const customer = await createCustomer(adminToken, { publicOrPrivate: 2 });
    const recipients = [DEMO_IDS.memberAlphaAgent, DEMO_IDS.memberAlphaMgr];
    await prisma.withTenant(tenant.companyId, async (tx) => {
      const transactionalPrisma: TenantPrismaService = Object.create(prisma);
      transactionalPrisma.withTenant = (_companyId, fn) => fn(tx);
      const result = await new CrmService(transactionalPrisma).batchTransferReserveSalesman(tenant, 'CUSTOMER', {
        ids: [customer.id], newSalesmanMemberId: recipients[0], newFollowerMemberId: recipients[1],
      });
      expect(result!.updatedCount).toBe(1);
      for (const id of recipients) {
        const disable = prisma.withTenant(tenant.companyId, async (other) => {
          await other.$executeRaw`SET LOCAL lock_timeout = '100ms'`;
          return other.$executeRaw`UPDATE company_members SET is_disabled = true WHERE id = ${id}::uuid`;
        });
        await expect(disable).rejects.toMatchObject({ code: 'P2010', meta: { code: '55P03' } });
      }
    });
    const row = await rawRow(customer.id);
    expect([row.salesmanMemberId, row.followerMemberId]).toEqual(recipients);
  });

  it('跨店分组改派在提交前锁住门店和授权组；目标组先删除时，同店其他授权组不能代替它', async () => {
    const actor = (await resolveTenantFromBearer(prisma, `Bearer ${adminToken}`, 'crm-group-lock'))!;
    const recipient = (await resolveTenantFromBearer(prisma, `Bearer ${r4SelfToken}`, 'crm-group-recipient'))!;
    const group = await prisma.withTenant(actor.companyId, (tx) => tx.storeGroup.create({
      data: { companyId: actor.companyId, storeId: DEMO_IDS.storeXuhui, groupName: `测试-勿用 改派组${tag}` },
    }));
    const customer = await createCustomer(adminToken, { storeId: group.storeId, groupId: group.id });
    const other = await createCustomer(adminToken, { storeId: group.storeId, groupId: group.id });
    try {
      await prisma.withTenant(actor.companyId, (tx) => tx.visibleRangePolicy.update({
        where: { positionId: recipient.positionId }, data: { canSeeStoreGroupIds: [group.id, DEMO_IDS.groupXuhuiA] },
      }));
      await prisma.withTenant(actor.companyId, async (tx) => {
        const transactionalPrisma: TenantPrismaService = Object.create(prisma);
        transactionalPrisma.withTenant = (_companyId, fn) => fn(tx);
        const result = await new CrmService(transactionalPrisma).batchTransferReserveSalesman(actor, 'CUSTOMER', {
          ids: [customer.id], newSalesmanMemberId: recipient.memberId,
        });
        expect(result!.updatedCount).toBe(1);
        const deleteGroup = prisma.withTenant(actor.companyId, async (otherTx) => {
          await otherTx.$executeRaw`SET LOCAL lock_timeout = '100ms'`;
          return otherTx.$executeRaw`UPDATE store_groups SET deleted_at = now() WHERE id = ${group.id}::uuid`;
        });
        await expect(deleteGroup).rejects.toMatchObject({ code: 'P2010', meta: { code: '55P03' } });
        for (const storeId of [group.storeId, recipient.storeId]) {
          const changeStore = prisma.withTenant(actor.companyId, (otherTx) => otherTx.$queryRaw`
            SELECT id FROM store_fronts WHERE id = ${storeId}::uuid FOR UPDATE NOWAIT
          `);
          await expect(changeStore).rejects.toMatchObject({ code: 'P2010', meta: { code: '55P03' } });
        }
      });
      expect((await rawRow(customer.id)).salesmanMemberId).toBe(recipient.memberId);
      await prisma.withTenant(actor.companyId, (tx) => tx.storeGroup.update({ where: { id: group.id }, data: { deletedAt: new Date() } }));
      const candidates = await req('POST', '/api/v1/crm/reserve-customers/transfer-candidates', { token: adminToken, body: { ids: [other.id] } });
      expect(candidates.status).toBe(200);
      expect(candidates.json.data).not.toContain(recipient.memberId);
      const assign = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
        token: adminToken, body: { ids: [other.id], targetType: 'RESERVE_CUSTOMER', newSalesmanMemberId: recipient.memberId },
      });
      expect(assign.status).toBe(404);
      expect((await rawRow(other.id)).salesmanMemberId).toBe(actor.memberId);
    } finally {
      await prisma.withTenant(actor.companyId, async (tx) => {
        await tx.visibleRangePolicy.update({
          where: { positionId: recipient.positionId }, data: { canSeeStoreGroupIds: recipient.visibleRangePolicy.canSeeStoreGroupIds },
        });
        await tx.reserveCustomer.deleteMany({ where: { id: { in: [customer.id, other.id] } } });
        await tx.storeGroup.delete({ where: { id: group.id } });
      });
    }
  });

  it('发起人不能凭已软删除或跨店错配的授权分组访问客源列表、导出或改派目标集', async () => {
    const [groupA, groupB] = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => Promise.all([
      tx.storeGroup.create({
        data: { companyId: DEMO_IDS.companyAlpha, storeId: DEMO_IDS.storeXuhui, groupName: `测试-勿用 甲组${tag}` },
      }),
      tx.storeGroup.create({
        data: { companyId: DEMO_IDS.companyAlpha, storeId: DEMO_IDS.storeXuhui, groupName: `测试-勿用 乙组${tag}` },
      }),
    ]));
    const createdIds: string[] = [];

    try {
      const storeToken = await createRole({
        label: '跨店组受限',
        account: `test.rc.crossgrp.${tag}@demo.local`,
        storeId: DEMO_IDS.storePudong,
        departmentId: DEMO_IDS.deptAlphaPudong,
        dataRange: 'STORE',
        authCodes: ['lease:housing:view', 'reserve_bacth_editsalesman'],
        visibleRangePolicy: { canSeeStoreGroupIds: [groupA.id, groupB.id, DEMO_IDS.groupPudongA] },
      });
      const groupScopeToken = await createRole({
        label: '组权限跨店受限',
        account: `test.rc.grpmin.${tag}@demo.local`,
        storeId: DEMO_IDS.storePudong,
        departmentId: DEMO_IDS.deptAlphaPudong,
        dataRange: 'STORE',
        authCodes: ['lease:housing:view', 'reserve_bacth_editsalesman'],
        visibleRangePolicy: { canSeeStoreGroupIds: [groupA.id, groupB.id] },
      });
      const groupRoleTenant = (await resolveTenantFromBearer(prisma, `Bearer ${groupScopeToken}`, 'crm-grp-role'))!;
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.positionRole.update({
        where: { id: groupRoleTenant.positionId },
        data: { dataRange: 'GROUP' },
      }));

      const deletedGroupCustomer = await createCustomer(adminToken, {
        storeId: DEMO_IDS.storeXuhui,
        groupId: groupA.id,
        clientSurname: `测试-勿用 甲组私客${tag}`,
      });
      const activeGroupCustomer = await createCustomer(adminToken, {
        storeId: DEMO_IDS.storeXuhui,
        groupId: groupB.id,
        clientSurname: `测试-勿用 乙组私客${tag}`,
      });
      const mismatchedGroupCustomer = await createCustomer(adminToken, {
        storeId: DEMO_IDS.storeXuhui,
        clientSurname: `测试-勿用 错店组私客${tag}`,
      });
      createdIds.push(deletedGroupCustomer.id, activeGroupCustomer.id, mismatchedGroupCustomer.id);
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.update({
        where: { id: mismatchedGroupCustomer.id },
        data: { groupId: DEMO_IDS.groupPudongA },
      }));

      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.storeGroup.update({
        where: { id: groupA.id },
        data: { deletedAt: new Date() },
      }));

      for (const token of [storeToken, groupScopeToken]) {
        const switched = await req('PUT', '/api/v1/auth/work-context', {
          token,
          body: { mode: 'STORE', storeId: DEMO_IDS.storeXuhui },
        });
        expect(switched.status).toBe(200);

        const rows = await listCustomers(token);
        expect(rows.some((r) => r.id === activeGroupCustomer.id)).toBe(true);
        expect(rows.some((r) => r.id === deletedGroupCustomer.id)).toBe(false);
        expect(rows.some((r) => r.id === mismatchedGroupCustomer.id)).toBe(false);

        const surnames = await exportSurnames(token);
        expect(surnames.includes(String(activeGroupCustomer.sent.clientSurname))).toBe(true);
        expect(surnames.includes(String(deletedGroupCustomer.sent.clientSurname))).toBe(false);
        expect(surnames.includes(String(mismatchedGroupCustomer.sent.clientSurname))).toBe(false);

        const activeCandidates = await req('POST', '/api/v1/crm/reserve-customers/transfer-candidates', {
          token,
          body: { ids: [activeGroupCustomer.id] },
        });
        expect(activeCandidates.status).toBe(200);

        for (const forbiddenId of [deletedGroupCustomer.id, mismatchedGroupCustomer.id]) {
          const candidates = await req('POST', '/api/v1/crm/reserve-customers/transfer-candidates', {
            token,
            body: { ids: [forbiddenId] },
          });
          expect(candidates.status).toBe(404);
          const transfer = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
            token,
            body: {
              ids: [forbiddenId],
              targetType: 'RESERVE_CUSTOMER',
              newSalesmanMemberId: DEMO_IDS.memberAlphaAdmin,
            },
          });
          expect(transfer.status).toBe(404);
          expect((await rawRow(forbiddenId)).salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
        }
      }
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        if (createdIds.length) {
          await tx.reserveCustomer.deleteMany({ where: { id: { in: createdIds } } });
        }
        await tx.storeGroup.deleteMany({ where: { id: { in: [groupA.id, groupB.id] } } });
      });
    }
  });

  it('改派事务持锁期间原 SELF 业务员并发删除，改派提交后删除返回 404 且新归属客源未被删', async () => {
    const actor = (await resolveTenantFromBearer(prisma, `Bearer ${adminToken}`, 'crm-delete-race'))!;
    const customer = await createCustomer(r4SelfToken, { publicOrPrivate: 1 });
    let waitedOnRowLock = false;
    let deletePromise!: ReturnType<typeof req>;

    await prisma.withTenant(actor.companyId, async (tx) => {
      const transactionalPrisma: TenantPrismaService = Object.create(prisma);
      transactionalPrisma.withTenant = (_companyId, fn) => fn(tx);
      const result = await new CrmService(transactionalPrisma).batchTransferReserveSalesman(actor, 'CUSTOMER', {
        ids: [customer.id],
        newSalesmanMemberId: DEMO_IDS.memberAlphaAdmin,
      });
      expect(result!.updatedCount).toBe(1);

      deletePromise = req('DELETE', `/api/v1/crm/reserve-customers/${customer.id}`, { token: r4SelfToken });
      for (let step = 0; step < 60; step += 1) {
        const waiting = await tx.$queryRaw<{ cnt: number }[]>`
          SELECT COUNT(*)::int AS cnt FROM pg_locks
          WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
        `;
        if ((waiting[0]?.cnt ?? 0) > 0) {
          waitedOnRowLock = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });

    expect(waitedOnRowLock).toBe(true);
    const delRes = await deletePromise;
    expect(delRes.status).toBe(404);
    const row = await rawRow(customer.id);
    expect(row.deletedAt).toBeNull();
    expect([row.salesmanMemberId, row.followerMemberId]).toEqual([
      DEMO_IDS.memberAlphaAdmin,
      DEMO_IDS.memberAlphaAdmin,
    ]);
  });

  it('录入求购指定他人时必须校验账号启用与客源查看权限，不合格人员 404', async () => {
    const r7Tenant = (await resolveTenantFromBearer(prisma, `Bearer ${r7NoLeaseToken}`, 'crm-buy-r7'))!;
    const r6Tenant = (await resolveTenantFromBearer(prisma, `Bearer ${r6NoAmountToken}`, 'crm-buy-r6'))!;
    const r4Tenant = (await resolveTenantFromBearer(prisma, `Bearer ${r4SelfToken}`, 'crm-buy-r4'))!;

    const noViewSurname = `测试-勿用 无权限接手${tag}`;
    const noViewRes = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({
        storeId: DEMO_IDS.storePudong,
        clientSurname: noViewSurname,
        salesmanMemberId: r7Tenant.memberId,
      }),
    });
    expect(noViewRes.status).toBe(404);
    expect(await listCustomers(adminToken, `clientSurname=${encodeURIComponent(noViewSurname)}`)).toEqual([]);

    const disabledUserSurname = `测试-勿用 停用账号接手${tag}`;
    await prisma.runtime.userAccount.update({ where: { id: r6Tenant.userId }, data: { status: 'DISABLED' } });
    try {
      const disabledRes = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: buyBody({
          storeId: DEMO_IDS.storePudong,
          clientSurname: disabledUserSurname,
          salesmanMemberId: r6Tenant.memberId,
        }),
      });
      expect(disabledRes.status).toBe(404);
      expect(await listCustomers(adminToken, `clientSurname=${encodeURIComponent(disabledUserSurname)}`)).toEqual([]);
    } finally {
      await prisma.runtime.userAccount.update({ where: { id: r6Tenant.userId }, data: { status: 'ACTIVE' } });
    }

    const okRes = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({
        storeId: DEMO_IDS.storePudong,
        clientSurname: `测试-勿用 合格接手${tag}`,
        salesmanMemberId: r4Tenant.memberId,
        publicOrPrivate: 1,
      }),
    });
    expect(okRes.status, JSON.stringify(okRes.json)).toBe(201);
    const createdId = okRes.json.data.id as string;
    createdCustomerIds.push(createdId);
    expect([okRes.json.data.salesmanMemberId, okRes.json.data.followerMemberId]).toEqual([
      r4Tenant.memberId,
      r4Tenant.memberId,
    ]);
    const row = await rawRow(createdId);
    expect([row.salesmanMemberId, row.followerMemberId]).toEqual([r4Tenant.memberId, r4Tenant.memberId]);
    expect((await listCustomers(r4SelfToken)).some((item) => item.id === createdId)).toBe(true);
  });

  it('四位联系方式创建、改号后的列表响应完全遮蔽原字符，新旧短号掩码均禁止写回', async () => {
    const surname = `测试-勿用 四位短号${tag}`;
    const created = await req('POST', '/api/v1/crm/reserve-customers', {
      token: adminToken,
      body: buyBody({ clientSurname: surname, phone: '1234' }),
    });
    expect(created.status, JSON.stringify(created.json)).toBe(201);
    const id = created.json.data.id as string;
    createdCustomerIds.push(id);
    expect(created.json.data.phoneMasked).toBe('****');

    const listedAfterCreate = await listCustomers(adminToken, `clientSurname=${encodeURIComponent(surname)}`);
    expect(listedAfterCreate).toHaveLength(1);
    expect(listedAfterCreate[0].phoneMasked).toBe('****');

    const patched = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { phone: '5678' },
    });
    expect(patched.status, JSON.stringify(patched.json)).toBe(200);
    expect(patched.json.data.phoneMasked).toBe('****');

    const listedAfterPatch = await listCustomers(adminToken, `clientSurname=${encodeURIComponent(surname)}`);
    expect(listedAfterPatch).toHaveLength(1);
    expect(listedAfterPatch[0].phoneMasked).toBe('****');
    const storedBeforeMaskAttempt = await rawRow(id);
    expect(decryptPii(storedBeforeMaskAttempt.phoneEncrypted!)).toBe('5678');

    for (const maskedPhone of ['****', '12****34']) {
      const createBuyMasked = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: buyBody({ phone: maskedPhone }),
      });
      const createRentMasked = await req('POST', '/api/v1/crm/reserve-customers', {
        token: adminToken,
        body: qftBody({ phone: maskedPhone }),
      });
      const patchMasked = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
        token: adminToken,
        body: { phone: maskedPhone },
      });
      expect([createBuyMasked.status, createRentMasked.status, patchMasked.status]).toEqual([400, 400, 400]);
      const storedAfterMaskAttempt = await rawRow(id);
      expect([
        storedAfterMaskAttempt.phoneEncrypted,
        storedAfterMaskAttempt.phoneHash,
        storedAfterMaskAttempt.phoneDedupeKey,
        storedAfterMaskAttempt.phoneMasked,
      ]).toEqual([
        storedBeforeMaskAttempt.phoneEncrypted,
        storedBeforeMaskAttempt.phoneHash,
        storedBeforeMaskAttempt.phoneDedupeKey,
        storedBeforeMaskAttempt.phoneMasked,
      ]);
    }

    const fiveDigitPatch = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { phone: '12345' },
    });
    expect(fiveDigitPatch.status, JSON.stringify(fiveDigitPatch.json)).toBe(200);
    expect(fiveDigitPatch.json.data.phoneMasked).toBe('12****45');
    const listedFive = await listCustomers(adminToken, `clientSurname=${encodeURIComponent(surname)}`);
    expect(listedFive[0].phoneMasked).toBe('12****45');
    const writeBackFive = await req('PATCH', `/api/v1/crm/reserve-customers/${id}`, {
      token: adminToken,
      body: { phone: '12****45' },
    });
    expect(writeBackFive.status).toBe(400);
  });

  it('原业务员筛选零命中时候选接口返回空数组且改派返回 404，不泄露全公司查看资格', async () => {
    const customer = await createCustomer(adminToken, { publicOrPrivate: 1 });
    const candidates = await req('POST', '/api/v1/crm/reserve-customers/transfer-candidates', {
      token: adminToken,
      body: { ids: [customer.id], oldSalesmanMemberId: DEMO_IDS.memberAlphaAgent },
    });
    expect(candidates.status).toBe(200);
    expect(candidates.json.data).toEqual([]);

    const assign = await req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: adminToken,
      body: {
        ids: [customer.id],
        targetType: 'RESERVE_CUSTOMER',
        oldSalesmanMemberId: DEMO_IDS.memberAlphaAgent,
        newSalesmanMemberId: DEMO_IDS.memberAlphaMgr,
      },
    });
    expect(assign.status).toBe(404);
    expect((await rawRow(customer.id)).salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
  });

  it('原业务员 UUID 的大小写不影响候选查询和正式改派', async () => {
    const oldSalesmanMemberId = `ab${randomUUID().slice(2)}`;
    const oldSalesmanToken = await createRole({
      label: '改派原归属',
      account: `test.rc.transfer-uuid.${tag}@demo.local`,
      departmentId: DEMO_IDS.deptAlphaPudong,
      storeId: DEMO_IDS.storePudong,
      dataRange: 'SELF',
      authCodes: ['lease:housing:view', 'lease:housing:write'],
    }, oldSalesmanMemberId);
    const customer = await createCustomer(oldSalesmanToken);
    const ids = [customer.id];
    const uppercaseId = oldSalesmanMemberId.toUpperCase();
    for (const originalId of [oldSalesmanMemberId, uppercaseId]) {
      const candidates = await req('POST', '/api/v1/crm/reserve-customers/transfer-candidates', {
        token: adminToken,
        body: { ids, oldSalesmanMemberId: originalId },
      });
      expect(candidates.status).toBe(200);
      expect(candidates.json.data).toContain(DEMO_IDS.memberAlphaAdmin);
    }

    const assign = (newSalesmanMemberId: string) => req('POST', '/api/v1/crm/reserve-customers/batch-salesman', {
      token: adminToken,
      body: { ids, targetType: 'RESERVE_CUSTOMER', oldSalesmanMemberId: uppercaseId, newSalesmanMemberId },
    });
    expect((await assign(oldSalesmanMemberId)).status).toBe(400);
    const transferred = await assign(DEMO_IDS.memberAlphaAdmin);
    expect(transferred.status).toBe(200);
    expect(transferred.json.data.updatedCount).toBe(1);
    expect((await rawRow(customer.id)).salesmanMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
  });

});

describe('储备客源编辑拒绝控制字符和拆开的掩码', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let token: string;
  let customerId: string | undefined;
  const url = '/api/v1/crm/reserve-customers';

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
    expect(login.statusCode).toBe(200);
    token = login.json().data.tokens.accessToken;
  });

  afterAll(async () => {
    try {
      if (customerId) {
        await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.reserveCustomer.deleteMany({ where: { id: customerId } }),
        );
      }
    } finally {
      await app?.close();
    }
  });

  it('非法电话或姓名返回 400，每次都保留原姓名、密文、哈希、去重键和掩码', async () => {
    const phone = `139${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    const created = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${token}` },
      payload: { storeId: DEMO_IDS.storePudong, clientSurname: '王明', phone },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().data.id as string;
    customerId = id;
    const readContact = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.reserveCustomer.findUniqueOrThrow({
        where: { id },
        select: { clientSurname: true, phoneEncrypted: true, phoneHash: true, phoneDedupeKey: true, phoneMasked: true },
      }),
    );
    const before = await readContact();
    expect(decryptPii(before.phoneEncrypted!)).toBe(phone);
    expect(before.phoneHash).toBe(hmacBlindIndex(phone));

    const invalidContacts = [
      ...['\u007f', '\u0001', '\u009f'].flatMap((character) => [
        { phone: character },
        { phone: `${phone}${character}` },
        { clientSurname: character },
        { clientSurname: `李${character}明` },
      ]),
      { phone: `\t${phone}` },
      { phone: `${phone}\u2060` },
      { phone: `\u3000${phone}` },
      { phone: `${phone.slice(0, 3)} ${phone.slice(3)}` },
      { clientSurname: '\t李明' },
      { clientSurname: '李\u2060明' },
      { clientSurname: '李\u3000明' },
      { clientSurname: '王* *' },
      { phone: before.phoneMasked!.replace('****', '**\u007f**') },
    ];
    for (const payload of invalidContacts) {
      const rejected = await app.inject({
        method: 'PATCH',
        url: `${url}/${id}`,
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
      expect(rejected.statusCode, JSON.stringify(payload)).toBe(400);
      expect(await readContact()).toStrictEqual(before);
    }
  });
});

describe('储备客源编辑保护历史原号与姓名', () => {
  const url = '/api/v1/crm/reserve-customers';
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let headers: { authorization: string };

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { account: 'agent@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.statusCode, login.body).toBe(200);
    headers = { authorization: `Bearer ${login.json().data.tokens.accessToken}` };
    const tenant = await resolveTenantFromBearer(prisma, headers.authorization, randomUUID());
    expect(tenant).toMatchObject({ memberId: DEMO_IDS.memberAlphaAgent, isSuperManager: false });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('有编辑权限的业务员提交需规范化的历史号时，命中与不命中返回相同的错误', async () => {
    const suffix = String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
    const phone = `1390${suffix}`;
    const otherPhone = `1391${suffix}`;
    const clientSurname = '测试-勿用 王小明';
    const created = await app.inject({
      method: 'POST', url, headers,
      payload: { storeId: DEMO_IDS.storePudong, clientSurname, phone },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json().data as { id: string };
    try {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveCustomer.update({ where: { id }, data: { phoneDedupeKey: null } }),
      );
      const readPhone = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
        tx.reserveCustomer.findUniqueOrThrow({
          where: { id },
          select: { phoneEncrypted: true, phoneHash: true, phoneMasked: true, phoneDedupeKey: true },
        }),
      );
      const before = await readPhone();
      expect(before.phoneMasked).toBe(maskPhone(otherPhone));
      const patch = (payload: Record<string, string>) =>
        app.inject({ method: 'PATCH', url: `${url}/${id}`, headers, payload });
      const validEdit = await patch({ remark: '测试-勿用 更新备注' });
      expect(validEdit.statusCode, validEdit.body).toBe(200);

      for (const format of [(value: string) => ` ${value} `, (value: string) => `${value}\u2060`]) {
        const match = await patch({ phone: format(phone) });
        const miss = await patch({ phone: format(otherPhone) });
        expect([match.statusCode, miss.statusCode], `${match.body}\n${miss.body}`).toEqual([400, 400]);
        expect(match.json().error).toEqual({
          code: 'VALIDATION_ERROR',
          message: '联系电话含不支持的空白或不可见字符，请重新输入',
        });
        expect(miss.json().error).toEqual(match.json().error);
        expect(await readPhone()).toStrictEqual(before);
      }
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.delete({ where: { id } }));
    }
  });

  it('拒绝将含普通空格的银行卡或旧电话掩码写入客户姓名', async () => {
    const phone = `139${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    const clientSurname = '王 小明';
    const created = await app.inject({
      method: 'POST', url, headers,
      payload: { storeId: DEMO_IDS.storePudong, clientSurname, phone },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = created.json().data as { id: string };
    try {
      for (const maskedName of ['**** **** **** 1234', '13 ****0000']) {
        const rejected = await app.inject({
          method: 'PATCH', url: `${url}/${id}`, headers, payload: { clientSurname: maskedName },
        });
        expect(rejected.statusCode, rejected.body).toBe(400);
        const row = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
          tx.reserveCustomer.findUniqueOrThrow({ where: { id }, select: { clientSurname: true } }),
        );
        expect(row.clientSurname).toBe(clientSurname);
      }
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.reserveCustomer.delete({ where: { id } }));
    }
  });
});

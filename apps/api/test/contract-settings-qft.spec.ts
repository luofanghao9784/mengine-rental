import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '@mengine/domain-rules';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { mergeContractGatePayload } from '../src/modules/contract/contract-template-qft';
import { sanitizeContractTemplateHtml } from '../src/modules/contract/template-html';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const SIGN_BLOCKED = 'Contract must be TO_BE_SIGNED to sign (current: PENDING_BEFORE_AUDIT)';
const BILL_BLOCKED = '租前审核通过后才可操作应收应支';
const DIRTY_HTML = '<p onclick="alert(1)">承租人 {{counterpartyName}}</p><script>alert(1)</script><img src="https://evil.example/a.png"><a href="javascript:alert(1)">x</a>';

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) throw new Error('E2E_SEED_PASSWORD must be set for contract-settings-qft.spec.ts');
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();

function stable(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, sortValue(record[key])]));
  }
  return value;
}

type JsonRecord = Record<string, unknown>;

type ApiData = {
  id?: string;
  tokens?: { accessToken?: string };
  [key: string]: unknown;
};

type ApiResult = {
  status: number;
  json: {
    data?: ApiData;
    error?: { message?: string };
  };
};

describe('合同模板 HTML 净化与开关合并', () => {
  it('清单5 模板预览净化脚本和外链且不展开占位符', () => {
    const clean = sanitizeContractTemplateHtml(DIRTY_HTML);
    expect(clean).toContain('{{counterpartyName}}');
    expect(clean).toContain('承租人');
    expect(clean.includes('<script')).toBe(false);
    expect(clean.includes('https://')).toBe(false);
    expect(clean.includes('javascript:')).toBe(false);
    expect(clean.includes('onclick')).toBe(false);
    expect(clean.includes('测试-勿用 真实租客')).toBe(false);
  });

  it('清单6 合并函数不覆盖未提交的键', () => {
    const current = {
      tenantsBefore: false,
      housingBefore: false,
      requirePropertyVerifyBeforeSign: true,
      reserveTakeRoomApprove: false,
    };
    const next = mergeContractGatePayload(current, { tenantsBefore: true });
    expect(next).toEqual({
      tenantsBefore: true,
      housingBefore: false,
      requirePropertyVerifyBeforeSign: true,
      reserveTakeRoomApprove: false,
    });
    expect(current.tenantsBefore).toBe(false);
  });
});

describe('合同设置与审批开关', () => {
  let app: NestFastifyApplication;
  let tenantPrisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  let companyFinanceToken = '';
  let companyViewerToken = '';
  let storeManagerToken = '';
  let storeRulesToken = '';
  let salesmanToken = '';
  let readOnlyToken = '';
  let noModuleToken = '';
  let otherStoreToken = '';
  let gateId = '';
  let originalPayload: Record<string, unknown> = {};
  let originalStable = '';
  let rentSubjectId = '';
  const createdHousingIds: string[] = [];
  const createdTemplateIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];
  let seq = 0;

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
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
      },
      payload: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = res.body;
    const json = text ? (JSON.parse(text) as ApiResult['json']) : {};
    return { status: res.statusCode, json };
  }

  function nextPhone(): string {
    seq += 1;
    return `1380008${String(seq).padStart(4, '0')}`;
  }

  function coreSlice(moneyVisible: boolean) {
    return {
      landlordFields: {
        landlordName: true,
        landlordPhone: false,
        purchasePrice: moneyVisible,
        houseDeposit: moneyVisible,
      },
      tenantFields: {
        tenantName: true,
        tenantPhone: false,
        leasePrice: moneyVisible,
        tenantDeposit: moneyVisible,
        assistantName: true,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: false,
      butlerSelfBypass: false,
    };
  }

  function visibleRange(storeIds: string[]) {
    return {
      viewRefineDataMode: 1,
      primaryScopeMode: 'ALL',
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
  }): Promise<{ token: string; memberId: string }> {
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
          WHOLE: coreSlice(input.moneyVisible),
          JOINT: coreSlice(input.moneyVisible),
          CENTRALIZED: coreSlice(input.moneyVisible),
        },
        visibleRangePolicy: visibleRange([input.storeId]),
      },
    });
    expect(pos.status, input.roleName).toBe(201);
    const positionId = pos.json.data?.id as string;
    createdPositionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    const username = `${input.roleCode.toLowerCase()}@demo.local`;
    await tenantPrisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: input.displayName,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0008',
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
          userNumber: input.roleCode,
          departmentId: input.departmentId,
          storeId: input.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status, input.roleName).toBe(200);
    const loginData = login.json.data as { tokens?: { accessToken?: string } };
    return { token: loginData.tokens?.accessToken ?? '', memberId };
  }

  async function loadGate(): Promise<{ id: string; payload: Record<string, unknown> }> {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const row = await tx.businessRuleConfig.findFirst({
        where: {
          scopeType: 'COMPANY',
          scopeId: DEMO_IDS.companyAlpha,
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
        },
      });
      if (!row || !row.rulePayload || typeof row.rulePayload !== 'object' || Array.isArray(row.rulePayload)) {
        throw new Error('缺少 contract_gates');
      }
      return { id: row.id, payload: { ...(row.rulePayload as Record<string, unknown>) } };
    });
  }

  async function restoreGates() {
    await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.businessRuleConfig.update({
        where: { id: gateId },
        data: { rulePayload: originalPayload as Prisma.InputJsonValue },
      });
    });
  }

  async function readGatePayload(): Promise<Record<string, unknown>> {
    const loaded = await loadGate();
    return loaded.payload;
  }

  async function readTemplateSnapshot(templateId: string): Promise<string> {
    return tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const row = await tx.contractTemplate.findFirst({
        where: { id: templateId },
        select: {
          templateName: true,
          isActive: true,
          applicableStoreIds: true,
          stampPersonOnly: true,
        },
      });
      return stable(row);
    });
  }

  async function createTemplate(token: string, body: Record<string, unknown>) {
    const created = await req('POST', '/api/v1/contract-templates', { token, body });
    const createdId = (created.json.data as { id?: string } | undefined)?.id;
    if (created.status === 201 && typeof createdId === 'string') {
      createdTemplateIds.push(createdId);
    }
    return created;
  }

  function templateBody(name: string, extra: Record<string, unknown> = {}) {
    return {
      templateName: name,
      businessType: 'WHOLE',
      rentType: 'TENANT_RECEIVABLE',
      contractType: 'STANDARD_ELECTRONIC',
      contractKind: 'STANDARD',
      ...extra,
    };
  }

  async function listTemplates(token: string, query = '') {
    return req('GET', `/api/v1/contract-templates${query}`, { token });
  }

  function rowsOf(result: ApiResult): JsonRecord[] {
    const data: unknown = result.json.data;
    if (!Array.isArray(data)) return [];
    return data.filter((item): item is JsonRecord => typeof item === 'object' && item !== null);
  }

  function namesOf(result: ApiResult): string[] {
    return rowsOf(result).map((row) => String(row.templateName ?? ''));
  }

  async function createVacantRoom(label: string): Promise<{ housingId: string; roomId: string }> {
    const houseCode = `FY-QFT21-${label}-${seq}-${Date.now().toString().slice(-4)}`;
    const created = await req('POST', '/api/v1/housings', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        communityId: DEMO_IDS.communityAlpha1,
        businessType: 'WHOLE',
        trustType: 'SELF_OWNED',
        houseCode,
        doorNumber: `D${seq}${Date.now().toString().slice(-4)}`,
        roomCount: 1,
        defaultPricingAmount: '3000.00',
      },
    });
    expect(created.status, `${label} 建房`).toBe(201);
    const housingId = created.json.data?.id as string;
    createdHousingIds.push(housingId);
    const rooms = await req('GET', `/api/v1/rooms?keyword=${encodeURIComponent(houseCode)}`, { token: adminToken });
    expect(rooms.status, `${label} 查房间`).toBe(200);
    const room = (Array.isArray(rooms.json.data) ? rooms.json.data[0] : undefined) as { id?: string } | undefined;
    expect(typeof room?.id, `${label} 房间编号`).toBe('string');
    return { housingId, roomId: room?.id as string };
  }

  async function registerTenant(label: string) {
    const place = await createVacantRoom(label);
    const created = await req('POST', '/api/v1/contracts', {
      token: adminToken,
      body: {
        rentType: 'TENANT_RECEIVABLE',
        businessType: 'WHOLE',
        housingId: place.housingId,
        roomId: place.roomId,
        counterpartyName: '测试-勿用 张三',
        counterpartyPhone: nextPhone(),
        contractStart: '2026-12-01',
        contractEnd: '2027-05-31',
        rentPrice: '3000.00',
        depositMoney: '3000.00',
        paymentMethodCode: 'monthly',
      },
    });
    expect(created.status, `${label} 登记租客`).toBe(201);
    return created;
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
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.json.data?.tokens?.accessToken as string;
    const companyScope = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect(companyScope.status).toBe(200);

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaToken = betaLogin.json.data?.tokens?.accessToken as string;

    const gate = await loadGate();
    gateId = gate.id;
    originalPayload = gate.payload;
    originalStable = stable(originalPayload);

    const subject = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.feeSubject.findFirst({
        where: { groupCode: '121', subjectCode: 'rent' },
        select: { id: true },
      });
    });
    expect(typeof subject?.id).toBe('string');
    rentSubjectId = subject?.id as string;

    const stamp = Date.now().toString().slice(-6);
    const finance = await createStaff({
      roleCode: `QFT21-R2-${stamp}`,
      roleName: '测试-勿用 公司财务',
      dataRange: 'COMPANY',
      authCodes: ['system:rules:manage', 'contract:treaty:view'],
      moneyVisible: true,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      displayName: '测试-勿用 财务',
    });
    companyFinanceToken = finance.token;
    const viewer = await createStaff({
      roleCode: `QFT21-VIEW-${stamp}`,
      roleName: '测试-勿用 无设置权限',
      dataRange: 'COMPANY',
      authCodes: ['contract:treaty:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      displayName: '测试-勿用 只读',
    });
    companyViewerToken = viewer.token;
    const manager = await createStaff({
      roleCode: `QFT21-R3-${stamp}`,
      roleName: '测试-勿用 店长',
      dataRange: 'STORE',
      authCodes: ['contract:treaty:view'],
      moneyVisible: true,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 店长',
    });
    storeManagerToken = manager.token;
    const storeRules = await createStaff({
      roleCode: `QFT21-STR-${stamp}`,
      roleName: '测试-勿用 本店设置',
      dataRange: 'STORE',
      authCodes: ['system:rules:manage', 'contract:treaty:view'],
      moneyVisible: true,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 本店设置',
    });
    storeRulesToken = storeRules.token;
    const salesman = await createStaff({
      roleCode: `QFT21-R4-${stamp}`,
      roleName: '测试-勿用 业务员',
      dataRange: 'SELF',
      authCodes: ['contract:treaty:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 业务员',
    });
    salesmanToken = salesman.token;
    const readOnly = await createStaff({
      roleCode: `QFT21-R6-${stamp}`,
      roleName: '测试-勿用 只读无金额',
      dataRange: 'STORE',
      authCodes: ['contract:treaty:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 只读无金额',
    });
    readOnlyToken = readOnly.token;
    const noModule = await createStaff({
      roleCode: `QFT21-R7-${stamp}`,
      roleName: '测试-勿用 无模块',
      dataRange: 'STORE',
      authCodes: ['statistics'],
      moneyVisible: false,
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 无模块',
    });
    noModuleToken = noModule.token;
    const otherStore = await createStaff({
      roleCode: `QFT21-R8-${stamp}`,
      roleName: '测试-勿用 他店',
      dataRange: 'STORE',
      authCodes: ['contract:treaty:view'],
      moneyVisible: false,
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      displayName: '测试-勿用 他店',
    });
    otherStoreToken = otherStore.token;
  });

  afterEach(async () => {
    if (gateId) await restoreGates();
    if (adminToken) {
      await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body: { mode: 'COMPANY' } });
    }
  });

  afterAll(async () => {
    if (gateId) await restoreGates();
    if (createdTemplateIds.length > 0) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.contractTemplate.deleteMany({ where: { id: { in: createdTemplateIds } } });
      });
    }
    for (const id of createdMemberIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.companyMember.deleteMany({ where: { id } });
      });
    }
    for (const id of createdUserIds) {
      await tenantPrisma.runtime.userAccount.deleteMany({ where: { id } });
    }
    for (const id of createdPositionIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.positionRole.deleteMany({ where: { id } });
      });
    }
    for (const id of createdHousingIds) {
      await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
        await tx.housing.updateMany({ where: { id }, data: { deletedAt: new Date() } });
      });
    }
    await app?.close();
  });

  it('清单1 R1超管可以改模板、盖章设置和审批开关', async () => {
    const created = await createTemplate(adminToken, templateBody('测试-勿用 超管模板', {
      templateContentHtml: DIRTY_HTML,
      houseTypeCode: 'WHOLE',
      trustType: 1,
    }));
    expect(created.status).toBe(201);
    expect(created.json.data?.contractKind).toBe('STANDARD');
    expect(created.json.data?.applicableStoreLabel).toBe('全部');
    expect(created.json.data?.stampPersonOnly).toBe(false);
    const templateId = created.json.data?.id as string;
    const renamed = await req('PATCH', `/api/v1/contract-templates/${templateId}`, {
      token: adminToken,
      body: { templateName: '测试-勿用 超管模板已改', contractKind: 'NON_STANDARD' },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.json.data?.templateName).toBe('测试-勿用 超管模板已改');
    expect(renamed.json.data?.contractKind).toBe('NON_STANDARD');
    const stamped = await req('PUT', `/api/v1/contract-templates/${templateId}/stamp`, {
      token: adminToken,
      body: { stampPersonOnly: true, personMemberIds: [createdMemberIds[0] as string] },
    });
    expect(stamped.status).toBe(200);
    expect(stamped.json.data?.stampPersonOnly).toBe(true);
    expect((stamped.json.data?.stampConfig as { personMemberIds?: string[] })?.personMemberIds).toEqual([
      createdMemberIds[0],
    ]);
    const denied = await req('POST', `/api/v1/contract-templates/${templateId}/stamp-mark`, { token: adminToken });
    expect(denied.status).toBe(403);
    expect(denied.json.error?.message).toBe('当前用户不在企业盖章人名单');
    const opened = await req('PUT', `/api/v1/contract-templates/${templateId}/stamp`, {
      token: adminToken,
      body: { stampPersonOnly: false, personMemberIds: [DEMO_IDS.memberAlphaAdmin] },
    });
    expect(opened.status).toBe(200);
    const marked = await req('POST', `/api/v1/contract-templates/${templateId}/stamp-mark`, { token: adminToken });
    expect(marked.status).toBe(201);
    expect(marked.json.data?.channelStatus).toBe('NOT_CONNECTED');
    expect(marked.json.data?.marked).toBe(true);
    const gates = await req('PATCH', '/api/v1/contract-gates', {
      token: adminToken,
      body: { housingBefore: true },
    });
    expect(gates.status).toBe(200);
    expect(gates.json.data?.housingBefore).toBe(true);
    const stopped = await req('PATCH', `/api/v1/contract-templates/${templateId}`, {
      token: adminToken,
      body: { isActive: false },
    });
    expect(stopped.status).toBe(200);
    const hidden = namesOf(await listTemplates(adminToken));
    expect(hidden.includes('测试-勿用 超管模板已改')).toBe(false);
    const shown = namesOf(await listTemplates(adminToken, '?includeInactive=true'));
    expect(shown.includes('测试-勿用 超管模板已改')).toBe(true);
  });

  it('清单2 R2有设置权限可以改本公司开关', async () => {
    const saved = await req('PATCH', '/api/v1/contract-gates', {
      token: companyFinanceToken,
      body: { tenantsBefore: true },
    });
    expect(saved.status).toBe(200);
    expect(saved.json.data?.tenantsBefore).toBe(true);
    const payload = await readGatePayload();
    expect(payload.tenantsBefore).toBe(true);
  });

  it('清单2b 无设置权限写开关返回403', async () => {
    const saved = await req('PATCH', '/api/v1/contract-gates', {
      token: companyViewerToken,
      body: { tenantsBefore: true },
    });
    expect(saved.status).toBe(403);
    const created = await createTemplate(companyViewerToken, templateBody('测试-勿用 无权模板'));
    expect(created.status).toBe(403);
    expect(stable(await readGatePayload())).toBe(originalStable);
  });

  it('清单3 R3店长只读本店模板且不能改公司开关和他店范围', async () => {
    const allName = `测试-勿用 全部${seq}`;
    const ownName = `测试-勿用 本店${seq}`;
    const otherName = `测试-勿用 徐汇${seq}`;
    expect((await createTemplate(adminToken, templateBody(allName))).status).toBe(201);
    expect((await createTemplate(adminToken, templateBody(ownName, { applicableStoreIds: [DEMO_IDS.storePudong] }))).status).toBe(201);
    const other = await createTemplate(adminToken, templateBody(otherName, { applicableStoreIds: [DEMO_IDS.storeXuhui] }));
    expect(other.status).toBe(201);
    const listed = await listTemplates(storeManagerToken);
    expect(listed.status).toBe(200);
    const names = namesOf(listed);
    expect(names.includes(allName)).toBe(true);
    expect(names.includes(ownName)).toBe(true);
    expect(names.includes(otherName)).toBe(false);
    const detail = await req('GET', `/api/v1/contract-templates/${other.json.data?.id}`, { token: storeManagerToken });
    expect(detail.status).toBe(404);
    expect(detail.json.error?.message).toBe('合同模板不存在');
    const gates = await req('PATCH', '/api/v1/contract-gates', {
      token: storeManagerToken,
      body: { tenantsBefore: true },
    });
    expect(gates.status).toBe(403);
    const rewrite = await req('PATCH', `/api/v1/contract-templates/${other.json.data?.id}`, {
      token: storeManagerToken,
      body: { applicableStoreIds: [DEMO_IDS.storePudong] },
    });
    expect(rewrite.status).toBe(403);
  });

  it('清单4 R4和R6写入403且响应没有他人盖章人名单', async () => {
    const created = await createTemplate(adminToken, templateBody('测试-勿用 盖章名单模板'));
    expect(created.status).toBe(201);
    const templateId = created.json.data?.id as string;
    const stamped = await req('PUT', `/api/v1/contract-templates/${templateId}/stamp`, {
      token: adminToken,
      body: { stampPersonOnly: true, personMemberIds: [DEMO_IDS.memberAlphaAdmin] },
    });
    expect(stamped.status).toBe(200);
    for (const token of [salesmanToken, readOnlyToken]) {
      const write = await req('PATCH', '/api/v1/contract-gates', { token, body: { tenantsBefore: true } });
      expect(write.status).toBe(403);
      const edit = await req('PATCH', `/api/v1/contract-templates/${templateId}`, {
        token,
        body: { templateName: '测试-勿用 越权改名' },
      });
      expect(edit.status).toBe(403);
      const detail = await req('GET', `/api/v1/contract-templates/${templateId}`, { token });
      expect(detail.status).toBe(200);
      expect(detail.json.data?.viewerIsStampPerson).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(detail.json.data, 'stampConfig')).toBe(false);
      expect(JSON.stringify(detail.json.data).includes(DEMO_IDS.memberAlphaAdmin)).toBe(false);
      const listed = await listTemplates(token);
      const row = rowsOf(listed).find((item) => item.id === templateId);
      expect(row?.viewerIsStampPerson).toBe(false);
      expect(JSON.stringify(row).includes(DEMO_IDS.memberAlphaAdmin)).toBe(false);
    }
  });

  it('清单5 接口返回的模板 HTML 已净化且占位符不展开', async () => {
    const created = await createTemplate(adminToken, templateBody('测试-勿用 预览模板', { templateContentHtml: DIRTY_HTML }));
    expect(created.status).toBe(201);
    const html = String(created.json.data?.templateContentHtml ?? '');
    expect(html).toContain('{{counterpartyName}}');
    expect(html.includes('<script')).toBe(false);
    expect(html.includes('https://')).toBe(false);
    expect(html.includes('onclick')).toBe(false);
    expect(html.includes('测试-勿用 真实租客')).toBe(false);
  });

  it('清单6 保存开关只合并本弹窗的键且不影响他公司', async () => {
    const betaBefore = await tenantPrisma.withTenant(DEMO_IDS.companyBeta, async (tx) => {
      const row = await tx.businessRuleConfig.findFirst({
        where: { scopeType: 'COMPANY', ruleDomain: 'AUDIT_GATE', ruleKey: 'contract_gates' },
      });
      return stable(row?.rulePayload ?? null);
    });
    const saved = await req('PATCH', '/api/v1/contract-gates', {
      token: adminToken,
      body: { tenantsBefore: true },
    });
    expect(saved.status).toBe(200);
    const payload = await readGatePayload();
    expect(payload.tenantsBefore).toBe(true);
    const rest = { ...payload, tenantsBefore: originalPayload.tenantsBefore };
    expect(stable(rest)).toBe(originalStable);
    const rejected = await req('PATCH', '/api/v1/contract-gates', {
      token: adminToken,
      body: { couponGrant: true },
    });
    expect(rejected.status).toBe(400);
    expect((await readGatePayload()).tenantsBefore).toBe(true);
    expect(stable({ ...(await readGatePayload()), tenantsBefore: originalPayload.tenantsBefore })).toBe(originalStable);
    const betaAfter = await tenantPrisma.withTenant(DEMO_IDS.companyBeta, async (tx) => {
      const row = await tx.businessRuleConfig.findFirst({
        where: { scopeType: 'COMPANY', ruleDomain: 'AUDIT_GATE', ruleKey: 'contract_gates' },
      });
      return stable(row?.rulePayload ?? null);
    });
    expect(betaAfter).toBe(betaBefore);
    const empty = await req('PATCH', '/api/v1/contract-gates', { token: adminToken, body: {} });
    expect(empty.status).toBe(400);
    expect(empty.json.error?.message).toBe('没有可保存的审批开关');
  });

  it('清单7 适用店面超出工作范围返回400不存在返回404', async () => {
    const gates = await req('PATCH', '/api/v1/contract-gates', {
      token: storeRulesToken,
      body: { tenantsBefore: true },
    });
    expect(gates.status).toBe(403);
    expect(gates.json.error?.message).toBe('仅公司级管理员可修改审批开关');
    const other = await createTemplate(storeRulesToken, templateBody('测试-勿用 越店模板', {
      applicableStoreIds: [DEMO_IDS.storeXuhui],
    }));
    expect(other.status).toBe(400);
    expect(other.json.error?.message).toBe('适用店面超出当前工作范围');
    const missing = await createTemplate(storeRulesToken, templateBody('测试-勿用 不存在店', {
      applicableStoreIds: [randomUUID()],
    }));
    expect(missing.status).toBe(404);
    expect(missing.json.error?.message).toBe('适用店面不存在');
    const allStores = await createTemplate(storeRulesToken, templateBody('测试-勿用 空范围', {
      applicableStoreIds: [],
    }));
    expect(allStores.status).toBe(400);
    expect(allStores.json.error?.message).toBe('适用店面为空表示全部店面，超出当前工作范围');
    const own = await createTemplate(storeRulesToken, templateBody('测试-勿用 本店可写', {
      applicableStoreIds: [DEMO_IDS.storePudong],
    }));
    expect(own.status).toBe(201);
    expect(own.json.data?.applicableStoreIds).toEqual([DEMO_IDS.storePudong]);
  });

  it('清单3b 本店设置员不能改全部店面或含他店的模板', async () => {
    const globalName = `测试-勿用 全局${seq}`;
    const twoStoreName = `测试-勿用 两店${seq}`;
    const ownName = `测试-勿用 浦东原名${seq}`;
    const globalTemplate = await createTemplate(adminToken, templateBody(globalName));
    const twoStore = await createTemplate(adminToken, templateBody(twoStoreName, {
      applicableStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
    }));
    const ownOnly = await createTemplate(adminToken, templateBody(ownName, {
      applicableStoreIds: [DEMO_IDS.storePudong],
    }));
    expect(globalTemplate.status).toBe(201);
    expect(twoStore.status).toBe(201);
    expect(ownOnly.status).toBe(201);
    const globalId = globalTemplate.json.data?.id as string;
    const twoStoreId = twoStore.json.data?.id as string;
    const beforeGlobal = await readTemplateSnapshot(globalId);
    const beforeTwoStore = await readTemplateSnapshot(twoStoreId);

    const narrowTwoStore = await req('PATCH', `/api/v1/contract-templates/${twoStoreId}`, {
      token: storeRulesToken,
      body: { applicableStoreIds: [DEMO_IDS.storePudong] },
    });
    const narrowGlobal = await req('PATCH', `/api/v1/contract-templates/${globalId}`, {
      token: storeRulesToken,
      body: { applicableStoreIds: [DEMO_IDS.storePudong] },
    });
    const renameDisableGlobal = await req('PATCH', `/api/v1/contract-templates/${globalId}`, {
      token: storeRulesToken,
      body: { templateName: '测试-勿用 越权改名', isActive: false },
    });
    const stampGlobal = await req('PUT', `/api/v1/contract-templates/${globalId}/stamp`, {
      token: storeRulesToken,
      body: { stampPersonOnly: true, personMemberIds: [] },
    });
    for (const result of [narrowTwoStore, narrowGlobal, renameDisableGlobal, stampGlobal]) {
      expect(result.status).toBe(403);
      expect(result.json.error?.message).toBe('模板适用范围超出当前工作范围，不能修改');
    }
    expect(await readTemplateSnapshot(globalId)).toBe(beforeGlobal);
    expect(await readTemplateSnapshot(twoStoreId)).toBe(beforeTwoStore);

    const seenByXuhui = namesOf(await listTemplates(otherStoreToken));
    expect(seenByXuhui.includes(globalName)).toBe(true);
    expect(seenByXuhui.includes(twoStoreName)).toBe(true);

    const renamedOwn = await req('PATCH', `/api/v1/contract-templates/${ownOnly.json.data?.id}`, {
      token: storeRulesToken,
      body: { templateName: '测试-勿用 浦东已改' },
    });
    expect(renamedOwn.status).toBe(200);
    expect(renamedOwn.json.data?.templateName).toBe('测试-勿用 浦东已改');
  });

  it('清单8 保存开关写入审计且日志没有敏感值', async () => {
    const saved = await req('PATCH', '/api/v1/contract-gates', {
      token: adminToken,
      body: { landlordCheckout: true },
    });
    expect(saved.status).toBe(200);
    const log = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.financialAuditLog.findFirst({
        where: { actionCode: 'CONTRACT_GATES_MERGED', entityType: 'BusinessRuleConfig' },
        orderBy: { createdAt: 'desc' },
      });
    });
    expect(log?.actionCode).toBe('CONTRACT_GATES_MERGED');
    expect(log?.actorMemberId).toBe(DEMO_IDS.memberAlphaAdmin);
    expect(log?.createdAt instanceof Date).toBe(true);
    const before = log?.beforeState as Record<string, unknown>;
    const after = log?.afterState as Record<string, unknown>;
    expect(Object.keys(before).sort()).toEqual([
      'housingAfter',
      'housingBefore',
      'landlordCheckout',
      'tenantCheckout',
      'tenantsAfter',
      'tenantsBefore',
    ]);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    expect(before.landlordCheckout).toBe(false);
    expect(after.landlordCheckout).toBe(true);
    for (const value of [...Object.values(before), ...Object.values(after)]) {
      expect(typeof value).toBe('boolean');
    }
    const text = JSON.stringify({ before, after });
    expect(text.includes('1380008')).toBe(false);
    expect(text.includes('身份证')).toBe(false);
    expect(text.includes('6222')).toBe(false);
  });

  it('清单9 R7无模块权限全部403', async () => {
    const listed = await listTemplates(noModuleToken);
    expect(listed.status).toBe(403);
    const created = await createTemplate(noModuleToken, templateBody('测试-勿用 无模块模板'));
    expect(created.status).toBe(403);
    const gates = await req('GET', '/api/v1/contract-gates', { token: noModuleToken });
    expect(gates.status).toBe(403);
    const write = await req('PATCH', '/api/v1/contract-gates', {
      token: noModuleToken,
      body: { tenantsBefore: true },
    });
    expect(write.status).toBe(403);
  });

  it('清单10 R8他店详情404且R9他公司404', async () => {
    const created = await createTemplate(adminToken, templateBody('测试-勿用 浦东专用', {
      applicableStoreIds: [DEMO_IDS.storePudong],
    }));
    expect(created.status).toBe(201);
    const templateId = created.json.data?.id as string;
    const otherList = await listTemplates(otherStoreToken);
    expect(otherList.status).toBe(200);
    expect(namesOf(otherList).includes('测试-勿用 浦东专用')).toBe(false);
    const otherDetail = await req('GET', `/api/v1/contract-templates/${templateId}`, { token: otherStoreToken });
    expect(otherDetail.status).toBe(404);
    expect(otherDetail.json.error?.message).toBe('合同模板不存在');
    const betaDetail = await req('GET', `/api/v1/contract-templates/${templateId}`, { token: betaToken });
    expect(betaDetail.status).toBe(404);
    expect(betaDetail.json.error?.message).toBe('合同模板不存在');
    const betaWrite = await req('PATCH', `/api/v1/contract-templates/${templateId}`, {
      token: betaToken,
      body: { templateName: '测试-勿用 他公司改名' },
    });
    expect(betaWrite.status).toBe(404);
    const betaList = await listTemplates(betaToken);
    expect(betaList.status).toBe(200);
    expect(namesOf(betaList).includes('测试-勿用 浦东专用')).toBe(false);
  });

  it('工作范围 R1切到单店只保留该店和全部模板，切无权门店403', async () => {
    const allName = `测试-勿用 范围全部${seq}`;
    const pudongName = `测试-勿用 范围浦东${seq}`;
    const xuhuiName = `测试-勿用 范围徐汇${seq}`;
    expect((await createTemplate(adminToken, templateBody(allName))).status).toBe(201);
    expect((await createTemplate(adminToken, templateBody(pudongName, { applicableStoreIds: [DEMO_IDS.storePudong] }))).status).toBe(201);
    expect((await createTemplate(adminToken, templateBody(xuhuiName, { applicableStoreIds: [DEMO_IDS.storeXuhui] }))).status).toBe(201);
    const narrowed = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storePudong },
    });
    expect(narrowed.status).toBe(200);
    const names = namesOf(await listTemplates(adminToken));
    expect(names.includes(allName)).toBe(true);
    expect(names.includes(pudongName)).toBe(true);
    expect(names.includes(xuhuiName)).toBe(false);
    const denied = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storeNanshan },
    });
    expect(denied.status).toBe(403);
    expect(denied.json.error?.message).toBe('无权切换到该工作范围');
  });

  it('旧创建请求省略适用店面仍写入全部', async () => {
    const created = await createTemplate(adminToken, {
      templateName: '测试-勿用 旧表单模板',
      businessType: 'WHOLE',
      rentType: 'TENANT_RECEIVABLE',
      contractType: 'PAPER_ARCHIVE',
    });
    expect(created.status).toBe(201);
    expect(created.json.data?.applicableStoreIds).toEqual([]);
    expect(created.json.data?.applicableStoreLabel).toBe('全部');
    expect(created.json.data?.contractKind).toBe('STANDARD');
    expect(created.json.data?.stampPersonOnly).toBe(false);
    const paper = namesOf(await listTemplates(adminToken, '?templateMedium=PAPER'));
    expect(paper.includes('测试-勿用 旧表单模板')).toBe(true);
    const deposit = await listTemplates(adminToken, '?templateMedium=DEPOSIT');
    expect(deposit.status).toBe(200);
    expect(deposit.json.data).toEqual([]);
  });

  it('行为核对1 打开租客租前审核后不能生成合同和应收房租，关闭后恢复', async () => {
    const opened = await req('PATCH', '/api/v1/contract-gates', {
      token: adminToken,
      body: { tenantsBefore: true },
    });
    expect(opened.status).toBe(200);
    const blocked = await registerTenant('before-on');
    expect(blocked.json.data?.contractStatus).toBe('PENDING_BEFORE_AUDIT');
    expect(blocked.json.data?.beforeAuditStatus).toBe('PENDING');
    const sign = await req('POST', `/api/v1/contracts/${blocked.json.data?.id}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: [] },
    });
    expect(sign.status).toBe(409);
    expect(sign.json.error?.message).toBe(SIGN_BLOCKED);
    const bill = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        contractId: blocked.json.data?.id,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'TENANT',
        counterpartyName: '测试-勿用 张三',
        tradeDate: '2026-12-01',
        items: [{ feeSubjectId: rentSubjectId, itemTradeDate: '2026-12-01', amount: '100.00' }],
      },
    });
    expect(bill.status).toBe(409);
    expect(bill.json.error?.message).toBe(BILL_BLOCKED);
    const closed = await req('PATCH', '/api/v1/contract-gates', {
      token: adminToken,
      body: { tenantsBefore: false },
    });
    expect(closed.status).toBe(200);
    const again = await registerTenant('before-off');
    expect(again.json.data?.contractStatus).toBe('TO_BE_SIGNED');
    expect(again.json.data?.beforeAuditStatus).toBe('NOT_REQUIRED');
    const signed = await req('POST', `/api/v1/contracts/${again.json.data?.id}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: [] },
    });
    expect(signed.status).toBe(200);
    expect(signed.json.data?.contractStatus).toBe(originalPayload.tenantsAfter === true ? 'PENDING_AFTER_AUDIT' : 'ACTIVE');
  });

  it('行为核对2 打开租客退房审批后退房待审，关闭后直接结算', async () => {
    const prepared = await req('PATCH', '/api/v1/contract-gates', {
      token: adminToken,
      body: { tenantsBefore: false, tenantsAfter: false, tenantCheckout: true },
    });
    expect(prepared.status).toBe(200);
    const waiting = await registerTenant('checkout-on');
    const signed = await req('POST', `/api/v1/contracts/${waiting.json.data?.id}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: [] },
    });
    expect(signed.status).toBe(200);
    expect(signed.json.data?.contractStatus).toBe('ACTIVE');
    const checkout = await req('POST', `/api/v1/contracts/${waiting.json.data?.id}/checkout`, {
      token: adminToken,
      body: {
        actualCheckoutDate: '2026-12-15',
        checkoutTypeCode: 'normal_expire',
        adjustments: [],
        bypassApprovalGate: false,
        version: signed.json.data?.version,
      },
    });
    expect(checkout.status).toBe(200);
    expect(checkout.json.data?.contractStatus).toBe('CHECKING_OUT');
    const approval = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.approvalInstance.findFirst({
        where: {
          bizEntityId: waiting.json.data?.id,
          bizScene: 'TENANT_CHECKOUT',
          auditStatus: 'PENDING',
        },
      });
    });
    expect(approval?.bizScene).toBe('TENANT_CHECKOUT');
    expect(approval?.auditStatus).toBe('PENDING');

    const closed = await req('PATCH', '/api/v1/contract-gates', {
      token: adminToken,
      body: { tenantCheckout: false },
    });
    expect(closed.status).toBe(200);
    const direct = await registerTenant('checkout-off');
    const signedDirect = await req('POST', `/api/v1/contracts/${direct.json.data?.id}/sign`, {
      token: adminToken,
      body: { signMode: 'PAPER_UPLOAD', paperFileUrls: [] },
    });
    expect(signedDirect.status).toBe(200);
    const settled = await req('POST', `/api/v1/contracts/${direct.json.data?.id}/checkout`, {
      token: adminToken,
      body: {
        actualCheckoutDate: '2026-12-15',
        checkoutTypeCode: 'normal_expire',
        adjustments: [],
        bypassApprovalGate: false,
        version: signedDirect.json.data?.version,
      },
    });
    expect(settled.status).toBe(200);
    expect(settled.json.data?.contractStatus).toBe('SETTLED_CLOSED');
  });

  it('行为核对3 保存开关不改变已有合同和账单', async () => {
    const created = await registerTenant('snapshot');
    const contractId = created.json.data?.id as string;
    const beforeContract = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminToken });
    expect(beforeContract.status).toBe(200);
    const beforeBills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.financeBill.findMany({
        where: { contractId, deletedAt: null },
        select: { id: true, receivableAmount: true, billStatus: true },
        orderBy: { id: 'asc' },
      });
    });
    const beforeSnap = beforeBills.map((bill) => ({
      id: bill.id,
      receivableAmount: bill.receivableAmount.toFixed(2),
      billStatus: bill.billStatus,
    }));
    // 6 期房租 + 1 张独立押金单；第 1 期不再并入押金。
    expect(beforeSnap).toHaveLength(7);
    expect(beforeSnap.map((bill) => bill.billStatus)).toEqual([
      'PENDING',
      'PENDING',
      'PENDING',
      'PENDING',
      'PENDING',
      'PENDING',
      'PENDING',
    ]);
    expect([...beforeSnap.map((bill) => bill.receivableAmount)].sort()).toEqual([
      '3000.00',
      '3000.00',
      '3000.00',
      '3000.00',
      '3000.00',
      '3000.00',
      '3000.00',
    ]);
    const saved = await req('PATCH', '/api/v1/contract-gates', {
      token: adminToken,
      body: { housingBefore: true },
    });
    expect(saved.status).toBe(200);
    const afterContract = await req('GET', `/api/v1/contracts/${contractId}`, { token: adminToken });
    expect(afterContract.json.data?.contractStatus).toBe(beforeContract.json.data?.contractStatus);
    expect(afterContract.json.data?.version).toBe(beforeContract.json.data?.version);
    const afterBills = await tenantPrisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      return tx.financeBill.findMany({
        where: { contractId, deletedAt: null },
        select: { id: true, receivableAmount: true, billStatus: true },
        orderBy: { id: 'asc' },
      });
    });
    expect(afterBills.map((bill) => ({
      id: bill.id,
      receivableAmount: bill.receivableAmount.toFixed(2),
      billStatus: bill.billStatus,
    }))).toEqual(beforeSnap);
  });

  it('行为核对4 迁移不改已有开关，种子函数仍默认关闭', async () => {
    const sql = fs.readFileSync(
      path.resolve(__dirname, '../../../packages/database/prisma/migrations/20261129080000_contract_template_qft_fields/migration.sql'),
      'utf8',
    );
    expect(/\b(update|insert\s+into|delete\s+from)\s+"?business_rule_configs/i.test(sql)).toBe(false);
    expect(sql.includes("DEFAULT 'STANDARD'")).toBe(true);
    expect(sql.includes('DEFAULT false')).toBe(true);
    expect(sql.includes("DEFAULT '[]'")).toBe(true);
    const rows = await tenantPrisma.runtime.$queryRaw<Array<{ def: string }>>`
      SELECT pg_get_functiondef('public.seed_company_defaults(uuid)'::regprocedure) AS def
    `;
    const definition = rows[0]?.def ?? '';
    expect(definition.includes('"tenantsBefore": false')).toBe(true);
    expect(definition.includes('"tenantsAfter": false')).toBe(true);
    expect(definition.includes('"housingBefore": false')).toBe(true);
    expect(definition.includes('"housingAfter": false')).toBe(true);
    await restoreGates();
    expect(stable(await readGatePayload())).toBe(originalStable);
  });
});

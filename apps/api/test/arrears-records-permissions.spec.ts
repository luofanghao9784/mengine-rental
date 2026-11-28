import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { hashPassword, REDACTED_MONEY } from '@mengine/domain-rules';
import { AUTH_CODES } from '@mengine/contracts';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const HIDDEN_PHONE = '***********';

type MoneyMode = 'all' | 'none' | 'tenant-only' | 'landlord-only';

describe('欠款统计 arrears-records 权限（PR8 验收 B5）', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken = '';
  let receivableFeeSubjectId = '';
  let payableFeeSubjectId = '';
  const stamp = Date.now().toString().slice(-6);
  const scopeTag = `ARR-PERM-${stamp}`;
  const billIds: string[] = [];
  const positionIds: string[] = [];
  const userIds: string[] = [];
  const memberIds: string[] = [];
  let staffSeq = 0;

  const seedPassword = (() => {
    const value = process.env.E2E_SEED_PASSWORD;
    if (!value) throw new Error('E2E_SEED_PASSWORD 未设置');
    return value;
  })();

  let r2Token = '';
  let r3Token = '';
  let r4Token = '';
  let r4MemberId = '';
  let r5Token = '';
  let r5MemberId = '';
  let r6Token = '';
  let r8Token = '';
  let viewOnlyToken = '';
  let asymmetricToken = '';
  let reverseAsymmetricToken = '';

  let pudongBillId = '';
  let xuhuiBillId = '';
  let r4OwnBillId = '';
  let r4OtherBillId = '';
  let butlerBillId = '';
  let tenantAsymBillId = '';
  let landlordAsymBillId = '';
  let legacyFixtureBillId = '';
  let r2BadDebtBillId = '';
  let maskProbeBillId = '';

  const viewFlags = (on: string[] = []) => {
    const keys = [
      'viewLeasePrice',
      'viewTenantsDepositMoney',
      'viewHouseJoePrice',
      'viewHouseDepositMoney',
      'viewTenantsName',
      'viewHouseName',
      'viewTenantsPhone',
      'viewHousePhone',
    ] as const;
    const flags: Record<string, boolean> = {};
    for (const k of keys) flags[k] = on.includes(k);
    return flags;
  };

  function visibleRangePolicy(storeIds: string[], primaryScopeMode: 'ALL' | 'SELF_RELATED' = 'ALL') {
    return {
      viewRefineDataMode: 1,
      primaryScopeMode,
      canSeeCityIds: [] as string[],
      canSeeStoreIds: storeIds,
      canSeeStoreGroupIds: [] as string[],
      canSeeOtherDepositStatus: true,
      canSeeOtherTreatCheckOut: true,
      canSeeOtherTreatBarter: true,
      canSeeOtherTreatSublease: true,
      canSeeRoomIsFreeze: true,
      otherStoreCityIds: [] as string[],
      otherStoreIds: [] as string[],
      otherStoreGroupIds: [] as string[],
      otherStoreNotRented: true,
      otherStoreOneselfDepositStatus: true,
      otherStoreOneselfAlreadyRented: true,
      otherStoreOneselfAlreadyRecv: true,
      otherStoreOtherTreatCheckOut: true,
      otherStoreOtherTreatBarter: true,
      otherStoreOtherTreatSublease: true,
      otherStoreRoomIsFreeze: true,
    };
  }

  function coreSlice(mode: MoneyMode, opts?: { butlerSelfBypass?: boolean; salesmanSelfBypass?: boolean }) {
    const tenantRent = mode === 'all' || mode === 'tenant-only';
    const landlordRent = mode === 'all' || mode === 'landlord-only';
    const tenantDep = mode === 'all' || mode === 'tenant-only';
    const landlordDep = mode === 'all' || mode === 'landlord-only';
    return {
      landlordFields: {
        purchasePrice: landlordRent,
        houseDeposit: landlordDep,
        landlordName: false,
        landlordPhone: false,
      },
      tenantFields: {
        leasePrice: tenantRent,
        tenantDeposit: tenantDep,
        tenantName: false,
        tenantPhone: false,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: opts?.salesmanSelfBypass ?? false,
      butlerSelfBypass: opts?.butlerSelfBypass ?? false,
    };
  }

  function moneyFieldFlags(mode: MoneyMode) {
    return {
      viewHouseJoePrice: mode === 'all' || mode === 'landlord-only',
      viewHouseDepositMoney: mode === 'all' || mode === 'landlord-only',
      viewLeasePrice: mode === 'all' || mode === 'tenant-only',
      viewTenantsDepositMoney: mode === 'all' || mode === 'tenant-only',
    };
  }

  async function req(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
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
    const json = res.body ? JSON.parse(res.body) : null;
    return { status: res.statusCode, json, raw: res.rawPayload as Buffer };
  }

  async function reqFile(url: string, token: string) {
    const res = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    return { status: res.statusCode, buffer: res.rawPayload as Buffer };
  }

  function scopedUrl(path: string) {
    const joiner = path.includes('?') ? '&' : '?';
    return `${path}${joiner}keyword=${encodeURIComponent(scopeTag)}`;
  }

  async function mintStaff(input: {
    roleCode: string;
    roleName: string;
    dataRange: 'SELF' | 'STORE' | 'COMPANY';
    authCodes: string[];
    money: MoneyMode;
    storeId: string;
    departmentId: string;
    displayName: string;
    visibleStoreIds: string[];
    primaryScopeMode?: 'ALL' | 'SELF_RELATED';
    butlerSelfBypass?: boolean;
    masking?: string[];
  }): Promise<{ token: string; memberId: string }> {
    staffSeq += 1;
    const slice = coreSlice(input.money, {
      butlerSelfBypass: input.butlerSelfBypass,
    });
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: input.roleCode,
        roleName: input.roleName,
        dataRange: input.dataRange,
        viewHousingDataMode: 1,
        authCodes: input.authCodes,
        fieldMaskingConfig: { ...viewFlags(input.masking ?? []), ...moneyFieldFlags(input.money) },
        corePermissions: {
          WHOLE: slice,
          JOINT: slice,
          CENTRALIZED: slice,
        },
        visibleRangePolicy: visibleRangePolicy(input.visibleStoreIds, input.primaryScopeMode ?? 'ALL'),
      },
    });
    expect(pos.status, input.roleName).toBe(201);
    const positionId = pos.json.data.id as string;
    positionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    memberIds.push(memberId);
    const username = `${input.roleCode.toLowerCase()}.${staffSeq}@demo.local`;
    await prisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: input.displayName,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(seedPassword),
        status: 'ACTIVE',
      },
    });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: input.displayName,
          userNumber: `${input.roleCode}${stamp}`.slice(0, 20),
          departmentId: input.departmentId,
          storeId: input.storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: seedPassword, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    return { token: login.json.data.tokens.accessToken as string, memberId };
  }

  async function createBill(input: {
    storeId: string;
    tradeDirection: 'RECEIVABLE' | 'PAYABLE';
    counterpartyType: 'TENANT' | 'LANDLORD';
    amount: string;
    label: string;
    tradeDate?: string;
  }) {
    const tradeDate = input.tradeDate ?? '2026-05-15';
    const feeSubjectId = input.tradeDirection === 'PAYABLE' ? payableFeeSubjectId : receivableFeeSubjectId;
    const res = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId: input.storeId,
        tradeDirection: input.tradeDirection,
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: input.counterpartyType,
        counterpartyName: `测试-勿用 ${input.label} ${scopeTag}`,
        propertyAddressSnapshot: `测试-勿用 地址 ${scopeTag} ${input.label}`,
        tradeDate,
        items: [{ feeSubjectId, itemTradeDate: tradeDate, amount: input.amount, costBearingParty: input.counterpartyType }],
      },
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    billIds.push(res.json.data.id);
    return res.json.data as { id: string; version: number };
  }

  async function assignBillMembers(billId: string, patch: { salesmanMemberId?: string; butlerMemberId?: string; contractId?: string }) {
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({ where: { id: billId }, data: patch });
    });
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ logger: false }), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: seedPassword, companyId: DEMO_IDS.companyAlpha },
    });
    adminToken = login.json.data.tokens.accessToken;

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      receivableFeeSubjectId = (
        await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'RECEIVABLE' } })
      ).id;
      payableFeeSubjectId = (await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'PAYABLE' } })).id;
    });

    const financeViewCreate = [AUTH_CODES.FINANCE_BILL_VIEW, AUTH_CODES.FINANCE_BILL_CREATE];
    const financeViewOnly = [AUTH_CODES.FINANCE_BILL_VIEW];

    const r2 = await mintStaff({
      roleCode: `ARRP-R2-${stamp}`,
      roleName: `测试-勿用 R2财务-${stamp}`,
      dataRange: 'COMPANY',
      authCodes: financeViewCreate,
      money: 'all',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      displayName: '测试-勿用 R2公司财务',
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
    });
    r2Token = r2.token;

    const r3 = await mintStaff({
      roleCode: `ARRP-R3-${stamp}`,
      roleName: `测试-勿用 R3店长-${stamp}`,
      dataRange: 'STORE',
      authCodes: financeViewCreate,
      money: 'all',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 R3浦东店长',
      visibleStoreIds: [DEMO_IDS.storePudong],
    });
    r3Token = r3.token;

    const r4 = await mintStaff({
      roleCode: `ARRP-R4-${stamp}`,
      roleName: `测试-勿用 R4业务员-${stamp}`,
      dataRange: 'SELF',
      authCodes: financeViewOnly,
      money: 'all',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 R4业务员',
      visibleStoreIds: [DEMO_IDS.storePudong],
    });
    r4Token = r4.token;
    r4MemberId = r4.memberId;

    const r5 = await mintStaff({
      roleCode: `ARRP-R5-${stamp}`,
      roleName: `测试-勿用 R5管家-${stamp}`,
      dataRange: 'STORE',
      authCodes: financeViewOnly,
      money: 'none',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 R5管家',
      visibleStoreIds: [DEMO_IDS.storePudong],
      primaryScopeMode: 'SELF_RELATED',
      butlerSelfBypass: true,
    });
    r5Token = r5.token;
    r5MemberId = r5.memberId;

    const r6 = await mintStaff({
      roleCode: `ARRP-R6-${stamp}`,
      roleName: `测试-勿用 R6只读-${stamp}`,
      dataRange: 'COMPANY',
      authCodes: financeViewOnly,
      money: 'none',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaPudong,
      displayName: '测试-勿用 R6只读无金额',
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
    });
    r6Token = r6.token;

    const r8 = await mintStaff({
      roleCode: `ARRP-R8-${stamp}`,
      roleName: `测试-勿用 R8他店-${stamp}`,
      dataRange: 'STORE',
      authCodes: financeViewCreate,
      money: 'all',
      storeId: DEMO_IDS.storeXuhui,
      departmentId: DEMO_IDS.deptAlphaXuhui,
      displayName: '测试-勿用 R8徐汇店员',
      visibleStoreIds: [DEMO_IDS.storeXuhui],
    });
    r8Token = r8.token;

    const viewOnly = await mintStaff({
      roleCode: `ARRP-VIEW-${stamp}`,
      roleName: `测试-勿用 仅查看-${stamp}`,
      dataRange: 'COMPANY',
      authCodes: financeViewOnly,
      money: 'all',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      displayName: '测试-勿用 无制单权',
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
    });
    viewOnlyToken = viewOnly.token;

    const asymmetric = await mintStaff({
      roleCode: `ARRP-ASYM-${stamp}`,
      roleName: `测试-勿用 不对称-${stamp}`,
      dataRange: 'COMPANY',
      authCodes: financeViewOnly,
      money: 'tenant-only',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      displayName: '测试-勿用 租客金额可见',
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
    });
    asymmetricToken = asymmetric.token;

    const reverseAsymmetric = await mintStaff({
      roleCode: `ARRP-ASYM2-${stamp}`,
      roleName: `测试-勿用 不对称房东-${stamp}`,
      dataRange: 'COMPANY',
      authCodes: financeViewOnly,
      money: 'landlord-only',
      storeId: DEMO_IDS.storePudong,
      departmentId: DEMO_IDS.deptAlphaFinance,
      displayName: '测试-勿用 房东金额可见',
      visibleStoreIds: [DEMO_IDS.storePudong, DEMO_IDS.storeXuhui],
    });
    reverseAsymmetricToken = reverseAsymmetric.token;

    const companyScope = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect(companyScope.status).toBe(200);

    const pudong = await createBill({
      storeId: DEMO_IDS.storePudong,
      tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT',
      amount: '1200.00',
      label: '浦东欠款',
    });
    pudongBillId = pudong.id;

    const xuhui = await createBill({
      storeId: DEMO_IDS.storeXuhui,
      tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT',
      amount: '1800.00',
      label: '徐汇欠款',
    });
    xuhuiBillId = xuhui.id;

    const own = await createBill({
      storeId: DEMO_IDS.storePudong,
      tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT',
      amount: '900.00',
      label: '业务员本人',
    });
    r4OwnBillId = own.id;
    await assignBillMembers(own.id, { salesmanMemberId: r4MemberId });

    const other = await createBill({
      storeId: DEMO_IDS.storePudong,
      tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT',
      amount: '800.00',
      label: '他人业务员',
    });
    r4OtherBillId = other.id;
    await assignBillMembers(other.id, { salesmanMemberId: DEMO_IDS.memberAlphaAgent });

    const butler = await createBill({
      storeId: DEMO_IDS.storePudong,
      tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT',
      amount: '750.00',
      label: '管家负责',
    });
    butlerBillId = butler.id;
    await assignBillMembers(butler.id, { butlerMemberId: r5MemberId });

    const tenantAsym = await createBill({
      storeId: DEMO_IDS.storePudong,
      tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT',
      amount: '2100.00',
      label: '不对称应收',
    });
    tenantAsymBillId = tenantAsym.id;

    const landlordAsym = await createBill({
      storeId: DEMO_IDS.storePudong,
      tradeDirection: 'PAYABLE',
      counterpartyType: 'LANDLORD',
      amount: '3300.00',
      label: '不对称应付',
    });
    landlordAsymBillId = landlordAsym.id;

    const legacyFix = await createBill({
      storeId: DEMO_IDS.storePudong,
      tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT',
      amount: '2800.00',
      label: '旧接口对照',
    });
    legacyFixtureBillId = legacyFix.id;

    const badDebtTarget = await createBill({
      storeId: DEMO_IDS.storePudong,
      tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT',
      amount: '1600.00',
      label: 'R2标坏账',
    });
    r2BadDebtBillId = badDebtTarget.id;

    const maskProbe = await createBill({
      storeId: DEMO_IDS.storePudong,
      tradeDirection: 'RECEIVABLE',
      counterpartyType: 'TENANT',
      amount: '1999.00',
      label: '掩码探测',
    });
    maskProbeBillId = maskProbe.id;
    await assignBillMembers(maskProbe.id, { contractId: DEMO_IDS.contractAlphaTenant1 });
  });

  afterAll(async () => {
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (billIds.length) {
        await tx.financeFlowAllocation.deleteMany({ where: { billId: { in: billIds } } });
        await tx.financeBillItem.deleteMany({ where: { billId: { in: billIds } } });
        await tx.financeBill.deleteMany({ where: { id: { in: billIds } } });
      }
      if (memberIds.length) await tx.companyMember.deleteMany({ where: { id: { in: memberIds } } });
      if (positionIds.length) await tx.positionRole.deleteMany({ where: { id: { in: positionIds } } });
    });
    if (userIds.length) await prisma.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  it('R2 公司财务：COMPANY 数据范围 FINANCE_BILL_VIEW+CREATE 可列本公司欠款并 PATCH 标坏账 200', async () => {
    const scope = await req('PUT', '/api/v1/auth/work-context', { token: r2Token, body: { mode: 'COMPANY' } });
    expect(scope.status).toBe(200);
    const list = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: r2Token,
    });
    expect(list.status).toBe(200);
    const ids = new Set(list.json.data.items.map((r: { id: string }) => r.id));
    expect(ids.has(pudongBillId)).toBe(true);
    expect(ids.has(xuhuiBillId)).toBe(true);

    const fresh = await req('GET', `/api/v1/finance/bills/${r2BadDebtBillId}`, { token: r2Token });
    expect(fresh.status).toBe(200);
    const patch = await req('PATCH', `/api/v1/finance/bills/${r2BadDebtBillId}`, {
      token: r2Token,
      body: { version: fresh.json.data.version, isBadDebt: true, badDebtRemark: '测试-勿用 R2坏账' },
    });
    expect(patch.status).toBe(200);
    expect(patch.json.data.isBadDebt).toBe(true);
  });

  it('R3 店长：仅浦东可见范围可见浦东账单不可见徐汇账单；带徐汇 storeId 查询 404', async () => {
    const list = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: r3Token,
    });
    expect(list.status).toBe(200);
    const ids = list.json.data.items.map((r: { id: string }) => r.id);
    expect(ids.includes(pudongBillId)).toBe(true);
    expect(ids.includes(xuhuiBillId)).toBe(false);
    expect(ids.filter((id: string) => id === pudongBillId || id === xuhuiBillId).length).toBe(1);

    const scoped = await req(
      'GET',
      `/api/v1/finance/arrears-records?category=OTHER_TO_US&storeId=${encodeURIComponent(DEMO_IDS.storeXuhui)}`,
      { token: r3Token },
    );
    expect(scoped.status).toBe(404);
  });

  it('R4 业务员 SELF：本人 salesman 欠款可见、他人业务员欠款不可见', async () => {
    const list = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: r4Token,
    });
    expect(list.status).toBe(200);
    const ids = new Set(list.json.data.items.map((r: { id: string }) => r.id));
    expect(ids.has(r4OwnBillId)).toBe(true);
    expect(ids.has(r4OtherBillId)).toBe(false);
    expect(list.json.data.items.length).toBe(1);
  });

  it('R5 管家：butlerSelfBypass 可见本人管家账单', async () => {
    const list = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: r5Token,
    });
    expect(list.status).toBe(200);
    const ids = new Set(list.json.data.items.map((r: { id: string }) => r.id));
    expect(ids.has(butlerBillId)).toBe(true);
    expect(ids.has(r4OtherBillId)).toBe(false);
    expect(list.json.data.items.find((r: { id: string }) => r.id === butlerBillId)?.receivableAmount).toBe(REDACTED_MONEY);
  });

  it('R6 只读无金额：姓名电话掩码、列表与导出金额 ***', async () => {
    const adminList = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: adminToken,
    });
    expect(adminList.status).toBe(200);
    const adminProbe = adminList.json.data.items.find((r: { id: string }) => r.id === maskProbeBillId)!;
    expect(adminProbe.counterpartyPhone).toBe('139****1001');

    const list = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: r6Token,
    });
    expect(list.status).toBe(200);
    const probe = list.json.data.items.find((r: { id: string }) => r.id === maskProbeBillId);
    expect(probe?.id).toBe(maskProbeBillId);
    const probeRow = probe!;
    expect(probeRow.counterpartyName).not.toBe(`测试-勿用 掩码探测 ${scopeTag}`);
    expect(probeRow.counterpartyPhone).toBe(HIDDEN_PHONE);
    expect(probeRow.receivableAmount).toBe(REDACTED_MONEY);
    expect(probeRow.debtAmount).toBe(REDACTED_MONEY);
    expect(list.json.data.summary.unpaidDebtTotal).toBe(REDACTED_MONEY);

    const adminPhoneHit = await req(
      'GET',
      `/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID&keyword=${encodeURIComponent('1001')}`,
      { token: adminToken },
    );
    expect(adminPhoneHit.status).toBe(200);
    expect(adminPhoneHit.json.data.items.some((r: { id: string }) => r.id === maskProbeBillId)).toBe(true);

    const r6PhoneMiss = await req(
      'GET',
      `/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID&keyword=${encodeURIComponent('1001')}`,
      { token: r6Token },
    );
    expect(r6PhoneMiss.status).toBe(200);
    expect(r6PhoneMiss.json.data.items.some((r: { id: string }) => r.id === maskProbeBillId)).toBe(false);

    const exportRes = await reqFile(scopedUrl('/api/v1/finance/arrears-records/export?category=OTHER_TO_US&repaymentFilter=UNPAID'), r6Token);
    expect(exportRes.status).toBe(200);
    const wb = XLSX.read(exportRes.buffer, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, defval: '' });
    const exportMasked = rows
      .slice(1)
      .find((r) => String(r[3]).includes('掩码探测') && r[8] === HIDDEN_PHONE && r[10] === REDACTED_MONEY && r[11] === REDACTED_MONEY);
    expect(exportMasked === undefined).toBe(false);
  });

  it('不对称权限：租客应收金额可见、房东应付 ***；旧欠款汇总含混合行时 ***', async () => {
    const recv = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: asymmetricToken,
    });
    expect(recv.status).toBe(200);
    const tenantRow = recv.json.data.items.find((r: { id: string }) => r.id === tenantAsymBillId)!;
    expect(tenantRow.debtAmount).toBe('2100.00');
    expect(tenantRow.receivableAmount).toBe('2100.00');

    const pay = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=US_TO_OTHER&repaymentFilter=UNPAID'), {
      token: asymmetricToken,
    });
    expect(pay.status).toBe(200);
    const landlordRow = pay.json.data.items.find((r: { id: string }) => r.id === landlordAsymBillId)!;
    expect(landlordRow.debtAmount).toBe(REDACTED_MONEY);
    expect(landlordRow.receivableAmount).toBe(REDACTED_MONEY);

    const legacy = await req('GET', '/api/v1/finance/arrears', { token: asymmetricToken });
    expect(legacy.status).toBe(200);
    const legacyTenant = legacy.json.data.items.find((r: { id: string }) => r.id === tenantAsymBillId);
    const legacyLandlord = legacy.json.data.items.find((r: { id: string }) => r.id === landlordAsymBillId);
    expect(legacyTenant?.debtAmount).toBe('2100.00');
    expect(legacyLandlord?.debtAmount).toBe(REDACTED_MONEY);
    expect(legacy.json.data.summary.restTotalMoney).toBe(REDACTED_MONEY);
  });

  it('不对称权限（反向）：房东应付金额可见、租客应收 ***', async () => {
    const recv = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: reverseAsymmetricToken,
    });
    expect(recv.status).toBe(200);
    const tenantRow = recv.json.data.items.find((r: { id: string }) => r.id === tenantAsymBillId)!;
    expect(tenantRow.debtAmount).toBe(REDACTED_MONEY);
    expect(tenantRow.receivableAmount).toBe(REDACTED_MONEY);

    const pay = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=US_TO_OTHER&repaymentFilter=UNPAID'), {
      token: reverseAsymmetricToken,
    });
    expect(pay.status).toBe(200);
    const landlordRow = pay.json.data.items.find((r: { id: string }) => r.id === landlordAsymBillId)!;
    expect(landlordRow.debtAmount).toBe('3300.00');
    expect(landlordRow.receivableAmount).toBe('3300.00');

    const legacy = await req('GET', '/api/v1/finance/arrears', { token: reverseAsymmetricToken });
    expect(legacy.status).toBe(200);
    const legacyTenant = legacy.json.data.items.find((r: { id: string }) => r.id === tenantAsymBillId);
    const legacyLandlord = legacy.json.data.items.find((r: { id: string }) => r.id === landlordAsymBillId);
    expect(legacyTenant?.debtAmount).toBe(REDACTED_MONEY);
    expect(legacyLandlord?.debtAmount).toBe('3300.00');
    expect(legacy.json.data.summary.restTotalMoney).toBe(REDACTED_MONEY);
  });

  it('旧接口 GET /finance/arrears：超管数值与 arrears-records 一致，R6 金额 ***', async () => {
    const records = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: adminToken,
    });
    expect(records.status).toBe(200);
    const recordRow = records.json.data.items.find((r: { id: string }) => r.id === legacyFixtureBillId)!;
    expect(recordRow.debtAmount).toBe('2800.00');

    const legacy = await req('GET', '/api/v1/finance/arrears', { token: adminToken });
    expect(legacy.status).toBe(200);
    const legacyRow = legacy.json.data.items.find((r: { id: string }) => r.id === legacyFixtureBillId)!;
    expect(legacyRow.debtAmount).toBe('2800.00');

    const legacyR6 = await req('GET', '/api/v1/finance/arrears', { token: r6Token });
    expect(legacyR6.status).toBe(200);
    expect(legacyR6.json.data.items.some((r: { id: string }) => r.id === legacyFixtureBillId)).toBe(true);
    const maskedRow = legacyR6.json.data.items.find((r: { id: string }) => r.id === legacyFixtureBillId)!;
    expect(maskedRow.id).toBe(legacyFixtureBillId);
    expect(maskedRow.debtAmount).toBe(REDACTED_MONEY);
    expect(maskedRow.counterpartyName).not.toBe(`测试-勿用 旧接口对照 ${scopeTag}`);
    expect(legacyR6.json.data.summary.restTotalMoney).toBe(REDACTED_MONEY);

    const legacyExport = await reqFile('/api/v1/finance/arrears/export', r6Token);
    expect(legacyExport.status).toBe(200);
    const legacyWb = XLSX.read(legacyExport.buffer, { type: 'buffer' });
    const legacyRows = XLSX.utils.sheet_to_json<Array<string | number>>(legacyWb.Sheets[legacyWb.SheetNames[0]!]!, {
      header: 1,
      defval: '',
    });
    const legacyRecord = records.json.data.items.find((r: { id: string }) => r.id === legacyFixtureBillId)!;
    const legacyXlsxRow = legacyRows.slice(1).find((r) => r[0] === legacyRecord.billCode);
    expect(legacyXlsxRow).toBeDefined();
    expect(legacyXlsxRow![7]).toBe(REDACTED_MONEY);
    expect(legacyXlsxRow![8]).toBe(REDACTED_MONEY);
    expect(legacyXlsxRow![9]).toBe(REDACTED_MONEY);
  });

  it('无 FINANCE_BILL_CREATE：PATCH 标坏账 403', async () => {
    const fresh = await req('GET', `/api/v1/finance/bills/${pudongBillId}`, { token: viewOnlyToken });
    expect(fresh.status).toBe(200);
    const patch = await req('PATCH', `/api/v1/finance/bills/${pudongBillId}`, {
      token: viewOnlyToken,
      body: { version: fresh.json.data.version, isBadDebt: true, badDebtRemark: '测试-勿用 应拒绝' },
    });
    expect(patch.status).toBe(403);
  });

  it('R8 他店店员：欠款列表不含浦东 fixture', async () => {
    const list = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: r8Token,
    });
    expect(list.status).toBe(200);
    const ids = list.json.data.items.map((r: { id: string }) => r.id);
    expect(ids).not.toContain(pudongBillId);
    expect(ids).toContain(xuhuiBillId);
  });

  it('R8/R10 他店 STORE：PATCH 他店账单 404', async () => {
    const fresh = await req('GET', `/api/v1/finance/bills/${pudongBillId}`, { token: r8Token });
    expect(fresh.status).toBe(404);
    const patch = await req('PATCH', `/api/v1/finance/bills/${pudongBillId}`, {
      token: r8Token,
      body: { version: 1, isBadDebt: true, badDebtRemark: '测试-勿用 跨店' },
    });
    expect(patch.status).toBe(404);
  });

  it('R1 工作上下文：切到徐汇后浦东 scoped 账单不在列表且汇总变化', async () => {
    const before = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: adminToken,
    });
    expect(before.status).toBe(200);
    const beforeIds = new Set(before.json.data.items.map((r: { id: string }) => r.id));
    expect(beforeIds.has(pudongBillId)).toBe(true);
    expect(beforeIds.has(xuhuiBillId)).toBe(true);
    const beforeSummary = before.json.data.summary.unpaidDebtTotal as string;

    const switched = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'STORE', storeId: DEMO_IDS.storeXuhui },
    });
    expect(switched.status).toBe(200);

    const after = await req('GET', scopedUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: adminToken,
    });
    expect(after.status).toBe(200);
    const afterIds = after.json.data.items.map((r: { id: string }) => r.id);
    expect(afterIds.includes(pudongBillId)).toBe(false);
    expect(afterIds.includes(xuhuiBillId)).toBe(true);
    expect(after.json.data.summary.unpaidDebtTotal).not.toBe(beforeSummary);
    expect(after.json.data.summary.unpaidDebtTotal).toBe('1800.00');

    const exportRes = await reqFile(
      scopedUrl('/api/v1/finance/arrears-records/export?category=OTHER_TO_US&repaymentFilter=UNPAID'),
      adminToken,
    );
    expect(exportRes.status).toBe(200);
    const wb = XLSX.read(exportRes.buffer, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, defval: '' });
    const body = rows.slice(1);
    expect(body.some((r) => String(r[3]).includes('徐汇欠款') && String(r[11]) === '1800.00')).toBe(true);
    expect(body.some((r) => String(r[3]).includes('浦东欠款'))).toBe(false);

    await req('PUT', '/api/v1/auth/work-context', { token: adminToken, body: { mode: 'COMPANY' } });
  });

  it('掩码回写：PATCH 账单 receivableAmount 为 *** 返回 400', async () => {
    const fresh = await req('GET', `/api/v1/finance/bills/${maskProbeBillId}`, { token: adminToken });
    expect(fresh.status).toBe(200);
    const patch = await req('PATCH', `/api/v1/finance/bills/${maskProbeBillId}`, {
      token: adminToken,
      body: { version: fresh.json.data.version, receivableAmount: REDACTED_MONEY },
    });
    expect(patch.status).toBe(400);
  });
});

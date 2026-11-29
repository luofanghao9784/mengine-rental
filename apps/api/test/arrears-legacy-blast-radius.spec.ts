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

/**
 * 期望值来自 main 21ad4c0 实跑：同一夹具的旧列表行、导出表头和单元格（包括类型）。
 */
describe('旧欠款接口 blast-radius（/finance/arrears）', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken = '';
  let r6Token = '';
  let receivableFeeSubjectId = '';
  const stamp = Date.now().toString().slice(-6);
  const scopeTag = `ARR-LEGACY-BR-${stamp}`;
  const fixtureName = `测试-勿用 旧接口快照 ${scopeTag}`;
  const fixtureAddress = `测试-勿用 旧欠款地址 ${scopeTag}`;
  const billIds: string[] = [];
  const positionIds: string[] = [];
  const userIds: string[] = [];
  const memberIds: string[] = [];
  let fixtureBillId = '';
  let fixtureBillCode = '';

  const seedPassword = (() => {
    const value = process.env.E2E_SEED_PASSWORD;
    if (!value) throw new Error('E2E_SEED_PASSWORD 未设置');
    return value;
  })();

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

  const r6CoreSlice = {
    landlordFields: { purchasePrice: false, houseDeposit: false, landlordName: false, landlordPhone: false },
    tenantFields: { leasePrice: false, tenantDeposit: false, tenantName: false, tenantPhone: false },
    creatorSelfBypass: false,
    salesmanSelfBypass: false,
    butlerSelfBypass: false,
  };

  function visibleRangePolicy(storeIds: string[]) {
    return {
      viewRefineDataMode: 1,
      primaryScopeMode: 'ALL' as const,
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

  async function req(
    method: 'GET' | 'POST',
    url: string,
    opts?: { token?: string; body?: unknown },
  ) {
    const res = await app.inject({
      method,
      url,
      headers: {
        ...(opts?.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts?.body ? { 'content-type': 'application/json' } : {}),
        'idempotency-key': randomUUID(),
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
    });

    const createPos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `ARR-LBR6-${stamp}`,
        roleName: `测试-勿用 旧欠款R6-${stamp}`,
        dataRange: 'COMPANY',
        viewHousingDataMode: 1,
        authCodes: [AUTH_CODES.FINANCE_BILL_VIEW],
        fieldMaskingConfig: viewFlags([]),
        corePermissions: {
          WHOLE: r6CoreSlice,
          JOINT: r6CoreSlice,
          CENTRALIZED: r6CoreSlice,
        },
        visibleRangePolicy: visibleRangePolicy([DEMO_IDS.storePudong, DEMO_IDS.storeXuhui]),
      },
    });
    expect(createPos.status).toBe(201);
    const positionId = createPos.json.data.id as string;
    positionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    memberIds.push(memberId);
    const username = `arr.legacy.r6.${stamp}@demo.local`;
    await prisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: '测试-勿用 旧欠款R6',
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
          displayName: '测试-勿用 旧欠款R6',
          userNumber: `ALR6${stamp}`.slice(0, 20),
          departmentId: DEMO_IDS.deptAlphaFinance,
          storeId: DEMO_IDS.storePudong,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const r6Login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: seedPassword, companyId: DEMO_IDS.companyAlpha },
    });
    expect(r6Login.status).toBe(200);
    r6Token = r6Login.json.data.tokens.accessToken;

    const bill = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId: DEMO_IDS.storePudong,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'TENANT',
        counterpartyName: fixtureName,
        propertyAddressSnapshot: fixtureAddress,
        tradeDate: '2026-05-20',
        items: [
          {
            feeSubjectId: receivableFeeSubjectId,
            itemTradeDate: '2026-05-20',
            amount: '2222.22',
            costBearingParty: 'TENANT',
          },
        ],
      },
    });
    expect(bill.status).toBe(201);
    fixtureBillId = bill.json.data.id;
    fixtureBillCode = bill.json.data.billCode;
    billIds.push(fixtureBillId);

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({
        where: { id: fixtureBillId },
        data: { contractId: DEMO_IDS.contractAlphaTenant1 },
      });
    });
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

  it('超管 GET /finance/arrears 与 export：fixture 行字段与冻结快照一致', async () => {
    const legacy = await req('GET', '/api/v1/finance/arrears', { token: adminToken });
    expect(legacy.status).toBe(200);
    const row = legacy.json.data.items.find((r: { id: string }) => r.id === fixtureBillId);
    expect(row).toBeDefined();
    expect(Object.keys(row).sort()).toEqual([
      'areaName', 'badDebtRemark', 'billCode', 'billPeriodEnd', 'billPeriodStart', 'billStatus',
      'billTerm', 'businessType', 'butlerName', 'contractId', 'counterpartyName', 'counterpartyType',
      'debtAmount', 'evidencePictures', 'houseCode', 'id', 'isBadDebt', 'isFrozen', 'isOverdue',
      'lateFeeAmount', 'overdueDays', 'propertyAddressSnapshot', 'realAmount', 'receivableAmount',
      'salesmanName', 'sourceType', 'storeId', 'storeName', 'syncStatus', 'tradeDate', 'tradeDirection', 'version',
    ]);
    expect(row).toStrictEqual({
      areaName: null,
      badDebtRemark: null,
      billCode: fixtureBillCode,
      billPeriodEnd: null,
      billPeriodStart: null,
      billStatus: 'PENDING',
      billTerm: null,
      businessType: null,
      butlerName: null,
      contractId: '11111111-0008-4000-8000-000000000001',
      counterpartyName: fixtureName,
      counterpartyType: 'TENANT',
      debtAmount: '2222.22',
      evidencePictures: [],
      houseCode: null,
      id: fixtureBillId,
      isBadDebt: false,
      isFrozen: false,
      isOverdue: false,
      lateFeeAmount: '0.00',
      overdueDays: 0,
      propertyAddressSnapshot: fixtureAddress,
      realAmount: '0.00',
      receivableAmount: '2222.22',
      salesmanName: '系统示范管理员',
      sourceType: 'MANUAL_ENTRY',
      storeId: '11111111-0002-4000-8000-000000000001',
      storeName: '浦东张江示范店',
      syncStatus: 'PENDING_SYNC',
      tradeDate: '2026-05-20',
      tradeDirection: 'RECEIVABLE',
      version: 1,
    });

    const exported = await reqFile('/api/v1/finance/arrears/export', adminToken);
    expect(exported.status).toBe(200);
    const wb = XLSX.read(exported.buffer, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, defval: '' });
    const xlsxRow = rows.slice(1).find((r) => r[0] === fixtureBillCode);
    expect(xlsxRow).toBeDefined();
    expect(rows[0]).toStrictEqual([
      '账单编号', '交易方向', '欠款人身份', '欠款人姓名', '物业地址', '应收付日',
      '逾期天数', '应收金额', '已结金额', '待结欠款', '状态',
    ]);
    expect(xlsxRow!.map((cell) => typeof cell)).toStrictEqual([
      'string', 'string', 'string', 'string', 'string', 'string',
      'number', 'number', 'number', 'number', 'string',
    ]);
    expect(xlsxRow).toStrictEqual([
      fixtureBillCode, '应收', '租客', fixtureName, fixtureAddress, '2026-05-20',
      0, 2222.22, 0, 2222.22, 'PENDING',
    ]);
  });

  it('账单列表/详情保留 7.1 新字段，且不反灌旧欠款字段集', async () => {
    const list = await req('GET', `/api/v1/finance/bills?keyword=${encodeURIComponent(scopeTag)}`, { token: adminToken });
    expect(list.status).toBe(200);
    const listRow = list.json.data.find((r: { id: string }) => r.id === fixtureBillId);
    expect(listRow).toBeDefined();
    expect(listRow).toHaveProperty('receivedWithoutFlow');
    expect(listRow).not.toHaveProperty('counterpartyPhone');
    expect(listRow).not.toHaveProperty('counterpartyType');

    const detail = await req('GET', `/api/v1/finance/bills/${fixtureBillId}`, { token: adminToken });
    expect(detail.status).toBe(200);
    expect(detail.json.data).toHaveProperty('counterpartyPhone');
    expect(detail.json.data).toHaveProperty('receivedWithoutFlow');
    expect(detail.json.data).not.toHaveProperty('counterpartyType');
  });

  it('R6 旧接口列表姓名掩码、export 金额列为 ***', async () => {
    const legacyR6 = await req('GET', '/api/v1/finance/arrears', { token: r6Token });
    expect(legacyR6.status).toBe(200);
    const row = legacyR6.json.data.items.find((r: { id: string }) => r.id === fixtureBillId);
    expect(row).toBeDefined();
    expect(row!.debtAmount).toBe(REDACTED_MONEY);
    expect(row!.receivableAmount).toBe(REDACTED_MONEY);
    expect(row!.realAmount).toBe(REDACTED_MONEY);
    expect(row!.counterpartyName).not.toBe(`测试-勿用 旧接口快照 ${scopeTag}`);
    expect(legacyR6.json.data.summary.restTotalMoney).toBe(REDACTED_MONEY);

    const recordsR6 = await req(
      'GET',
      `/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID&keyword=${encodeURIComponent(scopeTag)}`,
      { token: r6Token },
    );
    expect(recordsR6.status).toBe(200);
    const recordRow = recordsR6.json.data.items.find((r: { id: string }) => r.id === fixtureBillId)!;
    expect(recordRow.counterpartyPhone).toBe(HIDDEN_PHONE);

    const exported = await reqFile('/api/v1/finance/arrears/export', r6Token);
    expect(exported.status).toBe(200);
    const wb = XLSX.read(exported.buffer, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, defval: '' });
    const xlsxRow = rows.slice(1).find((r) => r[0] === fixtureBillCode);
    expect(xlsxRow).toBeDefined();
    expect(xlsxRow![7]).toBe(REDACTED_MONEY);
    expect(xlsxRow![8]).toBe(REDACTED_MONEY);
    expect(xlsxRow![9]).toBe(REDACTED_MONEY);
  });
});

import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, REDACTED_MONEY } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import type { Prisma } from '@mengine/database';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for finance-pagination-aggregate.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const BATCH_TAG = `测试-勿用-PR28-${randomUUID().slice(0, 8)}`;

describe('第3批 PR28 财务账单与流水账分页及汇总', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken = '';
  let betaAdminToken = '';
  let r6Token = '';
  let feeSubjectRecvId = '';
  let _feeSubjectPayId = '';
  let storePudong = '';
  let storeXuhui = '';
  const createdBillIds: string[] = [];
  const createdFlowIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];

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
    const json = res.body ? JSON.parse(res.body) : null;
    return { status: res.statusCode, json };
  }

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(login.status).toBe(200);
    adminToken = login.json.data.tokens.accessToken;

    const betaLogin = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: SEED_PASSWORD, companyId: DEMO_IDS.companyBeta },
    });
    expect(betaLogin.status).toBe(200);
    betaAdminToken = betaLogin.json.data.tokens.accessToken;

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const recv = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'RECEIVABLE' } });
      const pay = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'PAYABLE' } });
      feeSubjectRecvId = recv.id;
      _feeSubjectPayId = pay.id;
      storePudong = DEMO_IDS.storePudong;
      storeXuhui = DEMO_IDS.storeXuhui;

      const bills: Prisma.FinanceBillCreateManyInput[] = [];
      for (let i = 0; i < 130; i += 1) {
        const settled = i < 40;
        bills.push({
          companyId: DEMO_IDS.companyAlpha,
          billCode: `${BATCH_TAG}-R-${String(i + 1).padStart(3, '0')}`,
          storeId: storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'OTHER',
          counterpartyName: '测试-勿用 张三',
          propertyAddressSnapshot: '测试-勿用 小区A',
          tradeDate: i < 20 ? new Date('2035-01-15') : new Date('2035-06-15'),
          receivableAmount: '1000.00',
          realAmount: settled ? '1000.00' : '0.00',
          debtAmount: settled ? '0.00' : '1000.00',
          billStatus: settled ? 'SETTLED' : 'PENDING',
        });
      }
      for (let i = 0; i < 25; i += 1) {
        const settled = i < 10;
        bills.push({
          companyId: DEMO_IDS.companyAlpha,
          billCode: `${BATCH_TAG}-P-${String(i + 1).padStart(3, '0')}`,
          storeId: storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'PAYABLE',
          counterpartyType: 'OTHER',
          counterpartyName: '测试-勿用 李四',
          propertyAddressSnapshot: '测试-勿用 小区A',
          tradeDate: new Date('2035-06-15'),
          receivableAmount: '800.00',
          realAmount: settled ? '800.00' : '0.00',
          debtAmount: settled ? '0.00' : '800.00',
          billStatus: settled ? 'SETTLED' : 'PENDING',
        });
      }
      await tx.financeBill.createMany({ data: bills });
      const inserted = await tx.financeBill.findMany({
        where: { billCode: { startsWith: BATCH_TAG } },
        select: { id: true },
      });
      createdBillIds.push(...inserted.map((b) => b.id));

      for (let i = 0; i < 60; i += 1) {
        const payable = i >= 30;
        const flow = await tx.financeFlowRecord.create({
          data: {
            companyId: DEMO_IDS.companyAlpha,
            serialNumber: `${BATCH_TAG}-F-${String(i + 1).padStart(3, '0')}`,
            storeId: storePudong,
            tradeDirection: payable ? 'PAYABLE' : 'RECEIVABLE',
            paymentMethodCode: 'cash',
            tradeAmount: payable ? '300.00' : '500.00',
            transactionAt: new Date('2035-07-01T10:00:00Z'),
            auditStatus: 'APPROVED',
            reviewStatus: 'APPROVED',
            cashierStatus: 'APPROVED',
            finalAuditStatus: 'SKIPPED',
            ledgerStatus: 'NONE',
          },
        });
        createdFlowIds.push(flow.id);
      }

      await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: `${BATCH_TAG}-XUHUI-1`,
          storeId: storeXuhui,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'OTHER',
          counterpartyName: '测试-勿用 他店',
          tradeDate: new Date('2035-06-15'),
          receivableAmount: '1.00',
          realAmount: '0.00',
          debtAmount: '1.00',
          billStatus: 'PENDING',
        },
      });
    });

    const stamp = Date.now();
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `PR28-R6-${stamp}`,
        roleName: `测试-勿用 只读无金额${stamp}`,
        dataRange: 'COMPANY',
        viewHousingDataMode: 1,
        authCodes: ['finance:bill:view', 'finance:flow:view'],
        fieldMaskingConfig: {
          viewLeasePrice: false,
          viewTenantsDepositMoney: false,
          viewHouseJoePrice: false,
          viewHouseDepositMoney: false,
        },
        corePermissions: {
          WHOLE: {},
          JOINT: {},
          CENTRALIZED: {},
        },
        visibleRangePolicy: {
          viewRefineDataMode: 1,
          primaryScopeMode: 'ALL',
          canSeeCityIds: [],
          canSeeStoreIds: [],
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
    expect(pos.status).toBe(201);
    createdPositionIds.push(pos.json.data.id as string);
    const userId = randomUUID();
    const memberId = randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    await prisma.runtime.userAccount.create({
      data: {
        id: userId,
        username: `pr28-r6-${stamp}@demo.local`,
        realName: '测试-勿用 只读无金额',
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(SEED_PASSWORD),
        status: 'ACTIVE',
      },
    });
    const dept = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.orgDepartment.findFirstOrThrow({ where: { companyId: DEMO_IDS.companyAlpha } }),
    );
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: '测试-勿用 只读无金额',
          userNumber: `PR28-R6-${stamp}`,
          departmentId: dept.id,
          storeId: storePudong,
          positionId: pos.json.data.id as string,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const r6Login = await req('POST', '/api/v1/auth/login', {
      body: { account: `pr28-r6-${stamp}@demo.local`, password: SEED_PASSWORD, companyId: DEMO_IDS.companyAlpha },
    });
    expect(r6Login.status).toBe(200);
    r6Token = r6Login.json.data.tokens.accessToken;
  });

  afterAll(async () => {
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (createdFlowIds.length) {
        await tx.financeFlowRecord.deleteMany({ where: { id: { in: createdFlowIds } } });
      }
      await tx.financeBill.deleteMany({
        where: { OR: [{ billCode: { startsWith: BATCH_TAG } }, { id: { in: createdBillIds } }] },
      });
      if (createdMemberIds.length) {
        await tx.companyMember.deleteMany({ where: { id: { in: createdMemberIds } } });
      }
      if (createdPositionIds.length) {
        await tx.positionRole.deleteMany({ where: { id: { in: createdPositionIds } } });
      }
    });
    if (createdUserIds.length) {
      await prisma.runtime.userAccount.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await app.close();
  });

  it('清单1 范围内账单分页总数与第6页条数正确', async () => {
    const keyword = encodeURIComponent(BATCH_TAG);
    const storeQs = `storeId=${storePudong}&keyword=${keyword}`;
    const page1 = await req('GET', `/api/v1/finance/bills?${storeQs}&page=1&pageSize=30`, { token: adminToken });
    expect(page1.status).toBe(200);
    expect(page1.json.meta.pagination.total).toBe(155);
    expect(page1.json.data).toHaveLength(30);

    const page4 = await req('GET', `/api/v1/finance/bills?${storeQs}&page=4&pageSize=30`, { token: adminToken });
    expect(page4.status).toBe(200);
    expect(page4.json.data).toHaveLength(30);

    const page6 = await req('GET', `/api/v1/finance/bills?${storeQs}&page=6&pageSize=30`, { token: adminToken });
    expect(page6.status).toBe(200);
    expect(page6.json.data).toHaveLength(5);
  });

  it('清单1b 应收付日筛选后总数与汇总只统计筛选子集', async () => {
    const qs = `storeId=${storePudong}&keyword=${encodeURIComponent(BATCH_TAG)}&startDate=2035-01-01&endDate=2035-01-31`;
    const list = await req('GET', `/api/v1/finance/bills?${qs}`, { token: adminToken });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(20);

    const summary = await req('GET', `/api/v1/finance/bills/balance-summary?${qs}`, { token: adminToken });
    expect(summary.status).toBe(200);
    expect(summary.json.data.income.receivable).toBe('20000.00');
    expect(summary.json.data.income.received).toBe('20000.00');
    expect(summary.json.data.income.pendingRecv).toBe('0.00');
  });

  it('清单1c 金额核对：155条账单汇总与手算一致', async () => {
    const keyword = encodeURIComponent(BATCH_TAG);
    const summary = await req(
      'GET',
      `/api/v1/finance/bills/balance-summary?storeId=${storePudong}&keyword=${keyword}`,
      { token: adminToken },
    );
    expect(summary.status).toBe(200);
    expect(summary.json.data.income.receivable).toBe('130000.00');
    expect(summary.json.data.income.received).toBe('40000.00');
    expect(summary.json.data.income.pendingRecv).toBe('90000.00');
    expect(summary.json.data.expense.payable).toBe('20000.00');
    expect(summary.json.data.expense.paid).toBe('8000.00');
    expect(summary.json.data.expense.pendingPay).toBe('12000.00');
  });

  it('清单2 R6无金额权限时列表行金额与汇总均为遮蔽值', async () => {
    const keyword = encodeURIComponent(BATCH_TAG);
    const list = await req(
      'GET',
      `/api/v1/finance/bills?storeId=${storePudong}&keyword=${keyword}&page=1&pageSize=5`,
      { token: r6Token },
    );
    expect(list.status).toBe(200);
    expect(list.json.data[0]?.receivableAmount).toBe(REDACTED_MONEY);
    const summary = await req(
      'GET',
      `/api/v1/finance/bills/balance-summary?storeId=${storePudong}&keyword=${keyword}`,
      { token: r6Token },
    );
    expect(summary.json.data.income.receivable).toBe(REDACTED_MONEY);
    expect(summary.json.data.expense.payable).toBe(REDACTED_MONEY);
  });

  it('清单4 pageSize超过100时夹到100', async () => {
    const res = await req('GET', '/api/v1/finance/bills?pageSize=500', { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.json.meta.pagination.pageSize).toBe(100);
    expect(res.json.data.length).toBeLessThanOrEqual(100);
  });

  it('清单4b 越界页码返回空数据且total不变', async () => {
    const keyword = encodeURIComponent(BATCH_TAG);
    const res = await req(
      'GET',
      `/api/v1/finance/bills?storeId=${storePudong}&keyword=${keyword}&page=999&pageSize=30`,
      { token: adminToken },
    );
    expect(res.status).toBe(200);
    expect(res.json.meta.pagination.total).toBe(155);
    expect(res.json.data).toHaveLength(0);
  });

  it('清单5 R8他店门店账单不出现在本店列表', async () => {
    const res = await req('GET', `/api/v1/finance/bills?storeId=${storePudong}&keyword=${encodeURIComponent(BATCH_TAG)}`, {
      token: adminToken,
    });
    expect(res.status).toBe(200);
    expect(res.json.meta.pagination.total).toBe(155);
    const codes = res.json.data.map((b: { billCode: string }) => b.billCode);
    expect(codes.some((c: string) => c.includes('XUHUI'))).toBe(false);
  });

  it('清单6 R9他公司管理员无法读取本公司账单列表', async () => {
    const res = await req('GET', `/api/v1/finance/bills?keyword=${encodeURIComponent(BATCH_TAG)}`, {
      token: betaAdminToken,
    });
    expect(res.status).toBe(200);
    expect(res.json.meta.pagination.total).toBe(0);
    expect(res.json.data).toHaveLength(0);
  });

  it('清单7 流水60条分页与汇总金额手算一致', async () => {
    const keyword = encodeURIComponent(BATCH_TAG);
    const list = await req('GET', `/api/v1/finance/flows?keyword=${keyword}&page=1&pageSize=30`, { token: adminToken });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(60);
    expect(list.json.data).toHaveLength(30);

    const summary = await req('GET', `/api/v1/finance/flows/summary?keyword=${keyword}`, { token: adminToken });
    expect(summary.status).toBe(200);
    expect(summary.json.data.incomeTotal).toBe('15000.00');
    expect(summary.json.data.expenseTotal).toBe('9000.00');
    expect(summary.json.data.balance).toBe('6000.00');
    expect(summary.json.data.totalCount).toBe(60);
  });

  it('清单8 完整业务流程：登记账单、部分收款后汇总与流水一致', async () => {
    const tag = `${BATCH_TAG}-FLOW`;
    const create = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId: storePudong,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'OTHER',
        counterpartyName: `${tag} 流程核对`,
        propertyAddressSnapshot: '测试-勿用 小区A',
        tradeDate: '2035-08-01',
        settleImmediately: false,
        items: [{ feeSubjectId: feeSubjectRecvId, itemTradeDate: '2035-08-01', amount: '2000.00', costBearingParty: 'TENANT' }],
      },
    });
    expect(create.status).toBe(201);
    const billId = create.json.data.id as string;

    const partial = await req('POST', `/api/v1/finance/bills/${billId}/settle`, {
      token: adminToken,
      body: {
        paymentMethodCode: 'cash',
        tradeAmount: '800.00',
        transactionAt: '2035-08-02T10:00:00.000Z',
        evidencePictureUrls: [],
        version: create.json.data.version as number,
      },
    });
    expect(partial.status).toBe(200);

    const detail = await req('GET', `/api/v1/finance/bills/${billId}`, { token: adminToken });
    expect(detail.json.data.realAmount).toBe('800.00');
    expect(detail.json.data.debtAmount).toBe('1200.00');

    const keyword = encodeURIComponent(`${tag} 流程核对`);
    const summary = await req(
      'GET',
      `/api/v1/finance/bills/balance-summary?storeId=${storePudong}&keyword=${keyword}`,
      { token: adminToken },
    );
    expect(summary.json.data.income.received).toBe('800.00');
    expect(summary.json.data.income.pendingRecv).toBe('1200.00');

    const flows = await req('GET', `/api/v1/finance/flows?keyword=${keyword}`, { token: adminToken });
    expect(flows.json.meta.pagination.total).toBe(1);
    expect(flows.json.data[0]?.tradeAmount).toBe('800.00');

    await req('DELETE', `/api/v1/finance/bills/${billId}`, {
      token: adminToken,
      body: { reason: '测试-勿用 清理', version: detail.json.data.version },
    });
  });
});
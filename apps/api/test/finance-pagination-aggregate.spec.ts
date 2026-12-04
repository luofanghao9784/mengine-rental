import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword, REDACTED_MONEY, redactSettlementCommentNumbers } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import type { Prisma } from '@mengine/database';
import { AppModule } from '../src/app.module';
import { buildQftExcelBuffer } from '../src/common/excel.util';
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
const stamp = randomUUID().slice(0, 8);
const BATCH_TAG = `测试-勿用-PR28-${stamp}`;
const EXTRA_TAG = `测试-勿用-PR28-EXTRA-${stamp}`;
const FILTER_TAG = `${EXTRA_TAG}-FILTER`;
const CANCEL_TAG = `${EXTRA_TAG}-CANCEL`;

describe('第3批 PR28 财务账单与流水账分页及汇总', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken = '';
  let betaAdminToken = '';
  let r6Token = '';
  let r3PartialToken = '';
  let r3FlowPartialToken = '';
  let storeXuhuiToken = '';
  let storePudongScopeToken = '';
  let r4Token = '';
  const r4MemberId = randomUUID();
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

  async function createFinanceTestUser(opts: {
    tag: string;
    dataRange: 'COMPANY' | 'STORE' | 'SELF';
    memberId?: string;
    memberStoreId: string;
    fieldMaskingConfig: {
      viewLeasePrice: boolean;
      viewTenantsDepositMoney: boolean;
      viewHouseJoePrice: boolean;
      viewHouseDepositMoney: boolean;
    };
  }): Promise<string> {
    const stamp = `${Date.now()}-${randomUUID().slice(0, 4)}`;
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `测试-勿用-PR28-${opts.tag}-${stamp}`,
        roleName: `测试-勿用 ${opts.tag} ${stamp}`,
        dataRange: opts.dataRange,
        viewHousingDataMode: 1,
        authCodes: ['finance:bill:view', 'finance:flow:view'],
        fieldMaskingConfig: opts.fieldMaskingConfig,
        corePermissions: { WHOLE: {}, JOINT: {}, CENTRALIZED: {} },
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
    const memberId = opts.memberId ?? randomUUID();
    createdUserIds.push(userId);
    createdMemberIds.push(memberId);
    await prisma.runtime.userAccount.create({
      data: {
        id: userId,
        username: `测试-勿用-pr28-${opts.tag}-${stamp}@demo.local`,
        realName: `测试-勿用 ${opts.tag}`,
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
          displayName: `测试-勿用 ${opts.tag}`,
          userNumber: `测试-勿用-PR28-${opts.tag}-${stamp}`,
          departmentId: dept.id,
          storeId: opts.memberStoreId,
          positionId: pos.json.data.id as string,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: {
        account: `测试-勿用-pr28-${opts.tag}-${stamp}@demo.local`,
        password: SEED_PASSWORD,
        companyId: DEMO_IDS.companyAlpha,
      },
    });
    expect(login.status).toBe(200);
    return login.json.data.tokens.accessToken as string;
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
            companyServiceFee: '7.00',
            tenantServiceFee: '8.00',
            payeeServiceFee: '9.00',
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

      await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: `${EXTRA_TAG}-MIX-RENT`,
          storeId: storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'OTHER',
          counterpartyName: '测试-勿用 混合可见',
          propertyAddressSnapshot: '测试-勿用 小区A',
          billTerm: '2/12',
          tradeDate: new Date('2035-06-15'),
          receivableAmount: '100.00',
          realAmount: '0.00',
          debtAmount: '100.00',
          billStatus: 'PENDING',
        },
      });
      await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: `${EXTRA_TAG}-MIX-DEP`,
          storeId: storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'OTHER',
          counterpartyName: '测试-勿用 混合押金',
          propertyAddressSnapshot: '测试-勿用 小区A',
          billTerm: '1/12',
          tradeDate: new Date('2035-06-15'),
          receivableAmount: '500.00',
          realAmount: '0.00',
          debtAmount: '500.00',
          billStatus: 'PENDING',
        },
      });

      await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: `${EXTRA_TAG}-OFF-1`,
          storeId: storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'OTHER',
          counterpartyName: '测试-勿用 抵与服务费',
          propertyAddressSnapshot: '测试-勿用 小区A',
          tradeDate: new Date('2035-06-15'),
          receivableAmount: '100.00',
          realAmount: '0.00',
          debtAmount: '100.00',
          billStatus: 'PENDING',
          serviceFeeAmount: '15.00',
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `${EXTRA_TAG}-OFF-I1`,
              feeSubjectId: recv.id,
              level1Code: 'income',
              level2Code: 'rent',
              tradeDirection: 'RECEIVABLE',
              itemTradeDate: new Date('2035-06-15'),
              amount: '100.00',
              couponMoney: '3.00',
              discountMoney: '2.00',
              costBearingParty: 'TENANT',
            },
          },
        },
      });

      const flowRecv = await tx.financeFlowRecord.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          serialNumber: `${EXTRA_TAG}-FLOW-PARTIAL-R`,
          storeId: storePudong,
          tradeDirection: 'RECEIVABLE',
          paymentMethodCode: 'cash',
          tradeAmount: '1000.00',
          transactionAt: new Date('2035-07-02T10:00:00Z'),
          auditStatus: 'APPROVED',
          reviewStatus: 'APPROVED',
          cashierStatus: 'APPROVED',
          finalAuditStatus: 'SKIPPED',
          ledgerStatus: 'NONE',
        },
      });
      const flowPay = await tx.financeFlowRecord.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          serialNumber: `${EXTRA_TAG}-FLOW-PARTIAL-P`,
          storeId: storePudong,
          tradeDirection: 'PAYABLE',
          paymentMethodCode: 'cash',
          tradeAmount: '500.00',
          transactionAt: new Date('2035-07-02T11:00:00Z'),
          auditStatus: 'APPROVED',
          reviewStatus: 'APPROVED',
          cashierStatus: 'APPROVED',
          finalAuditStatus: 'SKIPPED',
          ledgerStatus: 'NONE',
        },
      });
      createdFlowIds.push(flowRecv.id, flowPay.id);
    });

    r6Token = await createFinanceTestUser({
      tag: 'R6',
      dataRange: 'COMPANY',
      memberStoreId: storePudong,
      fieldMaskingConfig: {
        viewLeasePrice: false,
        viewTenantsDepositMoney: false,
        viewHouseJoePrice: false,
        viewHouseDepositMoney: false,
      },
    });

    r3PartialToken = await createFinanceTestUser({
      tag: 'R3-PARTIAL',
      dataRange: 'COMPANY',
      memberStoreId: storePudong,
      fieldMaskingConfig: {
        viewLeasePrice: true,
        viewTenantsDepositMoney: false,
        viewHouseJoePrice: true,
        viewHouseDepositMoney: true,
      },
    });
    r3FlowPartialToken = await createFinanceTestUser({
      tag: 'R3-FLOW',
      dataRange: 'COMPANY',
      memberStoreId: storePudong,
      fieldMaskingConfig: {
        viewLeasePrice: true,
        viewTenantsDepositMoney: true,
        viewHouseJoePrice: false,
        viewHouseDepositMoney: true,
      },
    });
    storeXuhuiToken = await createFinanceTestUser({
      tag: 'STORE-XH',
      dataRange: 'STORE',
      memberStoreId: storeXuhui,
      fieldMaskingConfig: {
        viewLeasePrice: true,
        viewTenantsDepositMoney: true,
        viewHouseJoePrice: true,
        viewHouseDepositMoney: true,
      },
    });
    storePudongScopeToken = await createFinanceTestUser({
      tag: 'STORE-PD',
      dataRange: 'STORE',
      memberStoreId: storePudong,
      fieldMaskingConfig: {
        viewLeasePrice: true,
        viewTenantsDepositMoney: true,
        viewHouseJoePrice: true,
        viewHouseDepositMoney: true,
      },
    });

    r4Token = await createFinanceTestUser({
      tag: 'R4-SELF',
      dataRange: 'SELF',
      memberId: r4MemberId,
      memberStoreId: storePudong,
      fieldMaskingConfig: {
        viewLeasePrice: true,
        viewTenantsDepositMoney: true,
        viewHouseJoePrice: true,
        viewHouseDepositMoney: true,
      },
    });

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const base = {
        companyId: DEMO_IDS.companyAlpha,
        storeId: storePudong,
        sourceType: 'MANUAL_ENTRY',
        tradeDirection: 'RECEIVABLE',
        counterpartyType: 'OTHER',
        counterpartyName: '测试-勿用 筛选与作废',
        tradeDate: new Date('2035-06-15'),
        billStatus: 'PENDING',
      } as const;

      await tx.financeBill.createMany({
        data: [
          {
            ...base,
            billCode: `${FILTER_TAG}-SELF`,
            salesmanMemberId: r4MemberId,
            housingId: DEMO_IDS.housingAlphaWhole,
            receivableAmount: '11.00',
            debtAmount: '11.00',
          },
          {
            ...base,
            billCode: `${FILTER_TAG}-SETTLED`,
            sourceType: 'WORK_ORDER',
            billStatus: 'SETTLED',
            receivableAmount: '23.00',
            realAmount: '23.00',
          },
          {
            ...base,
            billCode: `${FILTER_TAG}-PAYABLE`,
            tradeDirection: 'PAYABLE',
            receivableAmount: '31.00',
            debtAmount: '31.00',
          },
          {
            ...base,
            billCode: `${CANCEL_TAG}-ACTIVE`,
            receivableAmount: '13.00',
            debtAmount: '13.00',
          },
          {
            ...base,
            billCode: `${CANCEL_TAG}-VISIBLE`,
            billStatus: 'CANCELLED',
            receivableAmount: '79.00',
            debtAmount: '79.00',
          },
          {
            ...base,
            billCode: `${CANCEL_TAG}-DELETED`,
            billStatus: 'CANCELLED',
            deletedAt: new Date('2035-06-16'),
            receivableAmount: '97.00',
          },
        ],
      });
    });
  });

  afterAll(async () => {
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (createdFlowIds.length) {
        await tx.financeFlowRecord.deleteMany({ where: { id: { in: createdFlowIds } } });
      }
      await tx.financeBill.deleteMany({
        where: {
          OR: [
            { billCode: { startsWith: BATCH_TAG } },
            { billCode: { startsWith: EXTRA_TAG } },
            { id: { in: createdBillIds } },
          ],
        },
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

  it('清单1d 抵与技术服务费汇总与手算一致', async () => {
    const qs = `keyword=${encodeURIComponent(`${EXTRA_TAG}-OFF`)}`;
    const summary = await req('GET', `/api/v1/finance/bills/balance-summary?${qs}`, { token: adminToken });
    expect(summary.status).toBe(200);
    expect(summary.json.data.income.receivable).toBe('100.00');
    expect(summary.json.data.income.offset).toBe('5.00');
    expect(summary.json.data.income.serviceFee).toBe('15.00');
    expect(summary.json.data.income.received).toBe('0.00');
    expect(summary.json.data.income.pendingRecv).toBe('100.00');
  });

  it('清单1d-2 支出侧「抵」「技术服务费」汇总与手算一致', async () => {
    const billCode = `${EXTRA_TAG}-PAY-OFF`;
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode,
          storeId: storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'PAYABLE',
          counterpartyType: 'LANDLORD',
          counterpartyName: '测试-勿用 支出抵与服务费',
          propertyAddressSnapshot: '测试-勿用 小区A',
          tradeDate: new Date('2035-06-15'),
          receivableAmount: '100.00',
          realAmount: '0.00',
          debtAmount: '100.00',
          billStatus: 'PENDING',
          serviceFeeAmount: '15.00',
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `${billCode}-I1`,
              feeSubjectId: _feeSubjectPayId,
              level1Code: 'expense',
              level2Code: 'rent',
              tradeDirection: 'PAYABLE',
              itemTradeDate: new Date('2035-06-15'),
              amount: '100.00',
              couponMoney: '3.00',
              discountMoney: '2.00',
              costBearingParty: 'LANDLORD',
            },
          },
        },
      });
    });

    const qs = `keyword=${encodeURIComponent(billCode)}`;
    const summary = await req('GET', `/api/v1/finance/bills/balance-summary?${qs}`, { token: adminToken });
    expect(summary.status).toBe(200);
    expect(summary.json.data.expense.payable).toBe('100.00');
    expect(summary.json.data.expense.offset).toBe('5.00');
    expect(summary.json.data.expense.serviceFee).toBe('15.00');
    expect(summary.json.data.expense.paid).toBe('0.00');
    expect(summary.json.data.expense.pendingPay).toBe('100.00');
    expect(summary.json.data.income.receivable).toBe('0.00');
  });

  it('清单1e dataRange=STORE 用户只见本店账单流水与汇总', async () => {
    const keyword = encodeURIComponent(BATCH_TAG);
    const xuhuiList = await req('GET', `/api/v1/finance/bills?keyword=${keyword}`, { token: storeXuhuiToken });
    expect(xuhuiList.status).toBe(200);
    expect(xuhuiList.json.meta.pagination.total).toBe(1);
    expect(xuhuiList.json.data).toHaveLength(1);
    expect(xuhuiList.json.data[0]?.billCode).toBe(`${BATCH_TAG}-XUHUI-1`);

    const xuhuiSummary = await req('GET', `/api/v1/finance/bills/balance-summary?keyword=${keyword}`, {
      token: storeXuhuiToken,
    });
    expect(xuhuiSummary.json.data.income.receivable).toBe('1.00');

    const xuhuiFlows = await req('GET', `/api/v1/finance/flows?keyword=${keyword}`, { token: storeXuhuiToken });
    expect(xuhuiFlows.json.meta.pagination.total).toBe(0);

    const xuhuiFlowSummary = await req('GET', `/api/v1/finance/flows/summary?keyword=${keyword}`, {
      token: storeXuhuiToken,
    });
    expect(xuhuiFlowSummary.json.data.totalCount).toBe(0);

    const pudongList = await req('GET', `/api/v1/finance/bills?keyword=${keyword}`, { token: storePudongScopeToken });
    expect(pudongList.json.meta.pagination.total).toBe(155);
    const codes = pudongList.json.data.map((b: { billCode: string }) => b.billCode);
    expect(codes.every((c: string) => !c.includes('XUHUI'))).toBe(true);
  });

  it('清单1f R4仅本人范围看不到未归属本人的账单列表、总数与汇总', async () => {
    const qs = `keyword=${encodeURIComponent(BATCH_TAG)}`;
    const list = await req('GET', `/api/v1/finance/bills?${qs}`, { token: r4Token });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(0);
    expect(list.json.data).toEqual([]);

    const summary = await req('GET', `/api/v1/finance/bills/balance-summary?${qs}`, { token: r4Token });
    expect(summary.status).toBe(200);
    expect(summary.json.data.income.receivable).toBe('0.00');
    expect(summary.json.data.expense.payable).toBe('0.00');
  });

  it('清单1g R4仅本人范围看不到未归属本人的流水列表、总数与汇总', async () => {
    const qs = `keyword=${encodeURIComponent(BATCH_TAG)}`;
    const list = await req('GET', `/api/v1/finance/flows?${qs}`, { token: r4Token });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(0);
    expect(list.json.data).toEqual([]);

    const summary = await req('GET', `/api/v1/finance/flows/summary?${qs}`, { token: r4Token });
    expect(summary.status).toBe(200);
    expect(summary.json.data).toEqual({
      totalCount: 0,
      incomeTotal: '0.00',
      expenseTotal: '0.00',
      balance: '0.00',
    });
  });

  it('清单1h R4仅本人范围能看到归到自己名下的账单', async () => {
    const qs = `keyword=${encodeURIComponent(FILTER_TAG)}`;
    const list = await req('GET', `/api/v1/finance/bills?${qs}`, { token: r4Token });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(1);
    const codes = list.json.data.map((bill: { billCode: string }) => bill.billCode);
    expect(codes).toEqual([`${FILTER_TAG}-SELF`]);

    const summary = await req('GET', `/api/v1/finance/bills/balance-summary?${qs}`, { token: r4Token });
    expect(summary.status).toBe(200);
    expect(summary.json.data.income.receivable).toBe('11.00');
    expect(summary.json.data.expense.payable).toBe('0.00');
  });

  it('清单1i 列表显示未删除的作废账单，汇总只计入有效账单', async () => {
    const qs = `keyword=${encodeURIComponent(CANCEL_TAG)}`;
    const list = await req('GET', `/api/v1/finance/bills?${qs}`, { token: adminToken });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(2);
    const bills = list.json.data.map(
      ({ billCode, billStatus }: { billCode: string; billStatus: string }) => `${billCode}:${billStatus}`,
    );
    expect(bills.sort()).toEqual([`${CANCEL_TAG}-ACTIVE:PENDING`, `${CANCEL_TAG}-VISIBLE:CANCELLED`]);

    const summary = await req('GET', `/api/v1/finance/bills/balance-summary?${qs}`, { token: adminToken });
    expect(summary.status).toBe(200);
    expect(summary.json.data.income.receivable).toBe('13.00');
    expect(summary.json.data.income.pendingRecv).toBe('13.00');

    const cancelledList = await req('GET', `/api/v1/finance/bills?${qs}&billStatus=CANCELLED`, { token: adminToken });
    expect(cancelledList.status).toBe(200);
    expect(cancelledList.json.meta.pagination.total).toBe(1);
    expect(cancelledList.json.data[0]?.billCode).toBe(`${CANCEL_TAG}-VISIBLE`);

    const cancelledSummary = await req('GET', `/api/v1/finance/bills/balance-summary?${qs}&billStatus=CANCELLED`, {
      token: adminToken,
    });
    expect(cancelledSummary.status).toBe(200);
    expect(cancelledSummary.json.data.income.receivable).toBe('0.00');
  });

  it.each([
    { filter: 'salesmanMemberId', value: r4MemberId, total: 1, receivable: '11.00', payable: '0.00' },
    { filter: 'sourceType', value: 'WORK_ORDER', total: 1, receivable: '23.00', payable: '0.00' },
    { filter: 'businessType', value: 'WHOLE', total: 1, receivable: '11.00', payable: '0.00' },
    { filter: 'quickFilter', value: 'PENDING_RECV', total: 1, receivable: '11.00', payable: '0.00' },
    { filter: 'billStatus', value: 'PENDING', total: 2, receivable: '11.00', payable: '31.00' },
    { filter: 'tradeDirection', value: 'PAYABLE', total: 1, receivable: '0.00', payable: '31.00' },
  ])('清单1j 筛选 $filter 后账单列表总数与汇总同步变化', async ({
    filter, value, total, receivable, payable,
  }) => {
    const qs = `keyword=${encodeURIComponent(FILTER_TAG)}`;
    const unfilteredList = await req('GET', `/api/v1/finance/bills?${qs}`, { token: adminToken });
    expect(unfilteredList.status).toBe(200);
    expect(unfilteredList.json.meta.pagination.total).toBe(3);

    const unfilteredSummary = await req('GET', `/api/v1/finance/bills/balance-summary?${qs}`, { token: adminToken });
    expect(unfilteredSummary.status).toBe(200);
    expect(unfilteredSummary.json.data.income.receivable).toBe('34.00');
    expect(unfilteredSummary.json.data.expense.payable).toBe('31.00');

    const filteredQs = `${qs}&${filter}=${value}`;
    const list = await req('GET', `/api/v1/finance/bills?${filteredQs}`, { token: adminToken });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(total);
    expect(list.json.data).toHaveLength(total);

    const summary = await req('GET', `/api/v1/finance/bills/balance-summary?${filteredQs}`, { token: adminToken });
    expect(summary.status).toBe(200);
    expect(summary.json.data.income.receivable).toBe(receivable);
    expect(summary.json.data.expense.payable).toBe(payable);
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

  it('清单2b R6无金额权限时流水行与汇总均为遮蔽值', async () => {
    const keyword = encodeURIComponent(BATCH_TAG);
    const list = await req(
      'GET',
      `/api/v1/finance/flows?keyword=${keyword}&page=1&pageSize=5`,
      { token: r6Token },
    );
    expect(list.status).toBe(200);
    expect(list.json.data).toHaveLength(5);
    expect(list.json.data[0]?.tradeAmount).toBe(REDACTED_MONEY);
    expect(list.json.data[0]?.companyServiceFee).toBe(REDACTED_MONEY);
    expect(list.json.data[0]?.tenantServiceFee).toBe(REDACTED_MONEY);
    expect(list.json.data[0]?.payeeServiceFee).toBe(REDACTED_MONEY);
    const summary = await req('GET', `/api/v1/finance/flows/summary?keyword=${keyword}`, { token: r6Token });
    expect(summary.json.data.incomeTotal).toBe(REDACTED_MONEY);
    expect(summary.json.data.expenseTotal).toBe(REDACTED_MONEY);
    expect(summary.json.data.balance).toBe(REDACTED_MONEY);
    expect(summary.json.data.totalCount).toBe(60);
  });

  it('未出纳明细：超管和 R6 查同号同科目的两项分摊，按金额权展示抵扣和电费备注', async () => {
    const billCode = `${EXTRA_TAG}-304`;
    const date = new Date('2035-06-15');
    const electricity = '测试-勿用 预存电费：预存电费，共5.00元=电量剩余10度*0.50元/度';
    const item = { companyId: DEMO_IDS.companyAlpha, itemTradeDate: date };
    const bill = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.financeBill.create({
      data: {
        companyId: DEMO_IDS.companyAlpha, storeId: storePudong, billCode, tradeDate: date,
        sourceType: 'CHECKOUT_SETTLEMENT', tradeDirection: 'RECEIVABLE', counterpartyType: 'OTHER',
        counterpartyName: `${billCode}退房`, receivableAmount: '80.50', debtAmount: '80.50',
        items: { create: [
          { ...item, billItemCode: `${billCode}-1`, tradeDirection: 'RECEIVABLE', level1Code: 'income',
            level2Code: 'rent', feeSubjectId: feeSubjectRecvId, amount: '85.50' },
          { ...item, billItemCode: `${billCode}-2`, tradeDirection: 'PAYABLE', level1Code: 'expense',
            level2Code: 'electricity', feeSubjectId: _feeSubjectPayId, amount: '5.00', remark: electricity },
        ] },
      },
      include: { items: { include: { feeSubject: true } } },
    }));
    const settled = await req('POST', `/api/v1/finance/bills/${bill.id}/settle`, {
      token: adminToken,
      body: { paymentMethodCode: 'cash', tradeAmount: '80.50', transactionAt: date.toISOString(),
        evidencePictureUrls: [], version: bill.version },
    });
    expect(settled.status).toBe(200);
    createdFlowIds.push(settled.json.data.id);
    const serial = settled.json.data.serialNumber;
    const qs = new URLSearchParams({ keyword: serial, cashierStatus: 'PENDING', natureCode: 'NORMAL', storeId: storePudong });
    for (const [token, visible] of [[adminToken, true], [r6Token, false]] as const) {
      const list = await req('GET', `/api/v1/finance/flows?${qs}`, { token });
      expect(list.status).toBe(200);
      expect(list.json.meta.pagination.total).toBe(1);
      expect(list.json.data).toHaveLength(1);
      const [row] = list.json.data;
      expect(row.serialNumber).toBe(serial);
      expect(row.tradeAmount).toBe(visible ? '80.50' : REDACTED_MONEY);
      expect(row.itemDetails).toHaveLength(2);
      for (const detail of bill.items) {
        const offset = detail.tradeDirection === 'PAYABLE';
        expect(row.itemDetails).toContainEqual(expect.objectContaining({
          subjectName: detail.feeSubject.subjectName, level2Code: detail.level2Code,
          allocatedAmount: visible ? (offset ? '-5.00' : '85.50') : REDACTED_MONEY,
          remark: offset && !visible ? redactSettlementCommentNumbers(electricity) : detail.remark,
        }));
      }
    }
  });

  async function importRemarkCell(serialNumber: string, token: string, cell: string) {
    const buffer = buildQftExcelBuffer(['财务流水号', '备注'], [[serialNumber, cell]]);
    const result = await req('POST', '/api/v1/finance/flows/import-remarks', {
      token, body: { fileName: '测试-勿用-流水备注.xlsx', dataBase64: buffer.toString('base64') },
    });
    expect(result.status).toBe(200);
    return result.json.data;
  }

  it('租客交押金现金收入：从账单详情导回受限备注保留原文和版本，有押金权者可修改', async () => {
    const entry = await req('POST', '/api/v1/finance/ledger-entries', {
      token: adminToken, body: {
        businessType: 'WHOLE', counterpartyType: 'TENANT', counterpartyName: '测试-勿用 租客',
        propertyAddress: '测试-勿用 地址', storeId: storePudong, tradeDate: '2035-06-15',
        settled: true, generateFlow: true, paymentMethodCode: 'cash', imageUrls: [],
        rows: [{ direction: 'RECEIVABLE', feeSubjectId: feeSubjectRecvId, detailItem: '租客交押金',
          receivableAmount: '80.50', realAmount: '80.50' }],
      },
    });
    expect(entry.status).toBe(201);
    expect(entry.json.data.billIds).toHaveLength(1);
    expect(entry.json.data.flowIds).toHaveLength(1);
    const [billId] = entry.json.data.billIds;
    const [flowId] = entry.json.data.flowIds;
    createdBillIds.push(billId);
    createdFlowIds.push(flowId);
    const stored = () => prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.financeFlowRecord.findUniqueOrThrow({
      where: { id: flowId }, select: { serialNumber: true, version: true, remark: true },
    }));
    const initial = await stored();
    const original = '测试-勿用 实收８０．５０元';
    const skipped = { totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] };
    expect(await importRemarkCell(initial.serialNumber, adminToken, original)).toEqual({ ...skipped, updatedCount: 1 });
    const unchanged = { ...initial, remark: original, version: initial.version + 1 };
    expect(await stored()).toEqual(unchanged);

    async function detailRemark(token: string): Promise<string> {
      const detail = await req('GET', `/api/v1/finance/bills/${billId}`, { token });
      expect(detail.status).toBe(200);
      expect(detail.json.data.flows).toHaveLength(1);
      expect(detail.json.data.flows[0].id).toBe(flowId);
      return detail.json.data.flows[0].remark;
    }
    const displayed = await detailRemark(r3PartialToken);
    expect(displayed).toBe(`测试-勿用 实收${REDACTED_MONEY}元`);
    const list = await req('GET', `/api/v1/finance/flows?keyword=${initial.serialNumber}`, { token: r3PartialToken });
    expect(list.status).toBe(200);
    expect(list.json.data).toHaveLength(1);
    const [row] = list.json.data;
    expect(row).toMatchObject({ serialNumber: initial.serialNumber, tradeAmount: '80.50' });
    expect(await importRemarkCell(row.serialNumber, r3PartialToken, displayed)).toEqual(skipped);
    expect(await stored()).toEqual(unchanged);
    expect(await importRemarkCell(row.serialNumber, r3PartialToken, `${displayed} 已核对`)).toEqual({
      ...skipped, errors: [{ rowNo: 2, message: '备注含脱敏金额，请由可查看该方向金额的员工修改' }],
    });
    expect(await stored()).toEqual(unchanged);

    const visible = await detailRemark(r3FlowPartialToken);
    expect(visible).toBe(original);
    const edited = `${visible} 已核对`;
    expect(await importRemarkCell(row.serialNumber, r3FlowPartialToken, edited)).toEqual({ ...skipped, updatedCount: 1 });
    expect(await stored()).toEqual({ ...unchanged, remark: edited, version: unchanged.version + 1 });
  });

  it.each([
    ['未出纳', 'RECEIVABLE'],
    ['流水账', 'PAYABLE'],
    ['冲红', 'PAYABLE'],
  ] as const)('%s：导入所见金额占位后超管复查原备注和版本', async (tab, direction) => {
    const serialNumber = `${EXTRA_TAG}-304-${tab}`;
    const original = '测试-勿用 1.【预存电费】-80.50';
    const flow = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.financeFlowRecord.create({
      data: {
        companyId: DEMO_IDS.companyAlpha, storeId: storePudong, serialNumber, tradeDirection: direction,
        paymentMethodCode: 'cash', tradeAmount: '80.50', transactionAt: new Date('2035-06-15'),
        remark: original, cashierStatus: tab === '未出纳' ? 'PENDING' : 'APPROVED', isReversed: tab === '冲红',
      },
    }));
    createdFlowIds.push(flow.id);
    const qs = new URLSearchParams({ storeId: storePudong, keyword: serialNumber });
    if (tab === '冲红') qs.set('natureCode', 'REVERSAL');
    if (tab === '未出纳') {
      qs.set('natureCode', 'NORMAL');
      qs.set('cashierStatus', 'PENDING');
    }
    async function readRemark(token: string) {
      const result = await req('GET', `/api/v1/finance/flows?${qs}`, { token });
      expect(result.status).toBe(200);
      expect(result.json.data).toHaveLength(1);
      expect(result.json.data[0].serialNumber).toBe(serialNumber);
      return result.json.data[0] as { remark: string; version: number };
    }
    const importCell = (token: string, cell: string) => importRemarkCell(serialNumber, token, cell);
    const restricted = direction === 'PAYABLE' ? r3FlowPartialToken : r6Token;
    const { remark: displayed } = await readRemark(restricted);
    expect(displayed).toBe(`测试-勿用 ${REDACTED_MONEY}.【预存电费】-${REDACTED_MONEY}`);
    const unchanged = { remark: original, version: flow.version };
    const skipped = { totalRows: 1, updatedCount: 0, notFoundSerials: [], errors: [] };
    expect(await importCell(restricted, displayed)).toEqual(skipped);
    expect(await readRemark(adminToken)).toMatchObject(unchanged);

    const maskedEdit = `${displayed} 已核对`;
    expect(await importCell(restricted, maskedEdit)).toEqual({
      ...skipped, errors: [{ rowNo: 2, message: '备注含脱敏金额，请由可查看该方向金额的员工修改' }],
    });
    expect(await readRemark(adminToken)).toMatchObject(unchanged);

    const allowed = direction === 'RECEIVABLE' ? r3FlowPartialToken : adminToken;
    expect(await readRemark(allowed)).toMatchObject(unchanged);
    const originalEdit = `${original} 已核对`;
    expect(await importCell(allowed, originalEdit)).toEqual({ ...skipped, updatedCount: 1 });
    expect(await readRemark(adminToken)).toMatchObject({ remark: originalEdit, version: flow.version + 1 });
  });

  it('清单3 存在不可见行时账单汇总各字段为星号占位', async () => {
    const qs = `keyword=${encodeURIComponent(`${EXTRA_TAG}-MIX`)}`;
    const list = await req('GET', `/api/v1/finance/bills?${qs}&pageSize=10`, { token: r3PartialToken });
    expect(list.status).toBe(200);
    expect(list.json.data).toHaveLength(2);
    const amounts = list.json.data.map((b: { receivableAmount: string }) => b.receivableAmount);
    expect([...amounts].sort()).toEqual(['100.00', REDACTED_MONEY].sort());
    const summary = await req('GET', `/api/v1/finance/bills/balance-summary?${qs}`, { token: r3PartialToken });
    expect(summary.json.data.income.receivable).toBe(REDACTED_MONEY);
    expect(summary.json.data.income.received).toBe(REDACTED_MONEY);
    expect(summary.json.data.income.pendingRecv).toBe(REDACTED_MONEY);
    expect(summary.json.data.income.offset).toBe(REDACTED_MONEY);
    expect(summary.json.data.income.serviceFee).toBe(REDACTED_MONEY);
  });

  it('清单3b 流水一侧可见一侧不可见时汇总按侧遮蔽', async () => {
    const qs = `keyword=${encodeURIComponent(`${EXTRA_TAG}-FLOW-PARTIAL`)}`;
    const summary = await req('GET', `/api/v1/finance/flows/summary?${qs}`, { token: r3FlowPartialToken });
    expect(summary.status).toBe(200);
    expect(summary.json.data.incomeTotal).toBe('1000.00');
    expect(summary.json.data.expenseTotal).toBe(REDACTED_MONEY);
    expect(summary.json.data.balance).toBe(REDACTED_MONEY);
    expect(summary.json.data.totalCount).toBe(2);
  });

  it('清单4 pageSize超过100时夹到100', async () => {
    const res = await req('GET', '/api/v1/finance/bills?pageSize=500', { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.json.meta.pagination.pageSize).toBe(100);
    expect(res.json.data).toHaveLength(100);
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
    expect(codes.every((c: string) => !c.includes('XUHUI'))).toBe(true);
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
    const tag = `${EXTRA_TAG}-SETTLE`;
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
    createdBillIds.push(billId);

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
    createdFlowIds.push(partial.json.data.id as string);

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

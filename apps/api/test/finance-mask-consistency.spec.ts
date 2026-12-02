import 'reflect-metadata';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { hashPassword, REDACTED_MONEY } from '@mengine/domain-rules';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

function requireE2ESeedPassword(): string {
  const value = process.env.E2E_SEED_PASSWORD;
  if (!value) {
    throw new Error('E2E_SEED_PASSWORD must be set for finance-mask-consistency.spec.ts');
  }
  return value;
}

const SEED_PASSWORD = requireE2ESeedPassword();
const stamp = randomUUID().slice(0, 8);
const TAG = `测试-勿用-I47-${stamp}`;
const BYPASS_TAG = `测试-勿用-I47B-${stamp}`;
const PAY_BILL_CODE = `${TAG}-PAY`;
const RECV_BILL_CODE = `${TAG}-RECV`;
const BYPASS_OWN_CODE = `${BYPASS_TAG}-OWN`;
const BYPASS_OTHER_CODE = `${BYPASS_TAG}-OTHER`;
const TRADE_DATE = '2036-03-15';

function parseXlsxRows(buffer: Buffer): Array<Record<string, unknown>> {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const firstSheet = wb.Sheets[wb.SheetNames[0]!]!;
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, { raw: false, defval: '' });
}

describe('Issue #47 账单汇总与明细遮蔽口径统一', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken = '';
  let agentToken = '';
  let managerToken = '';
  let betaAdminToken = '';
  let noFinanceToken = '';
  let editNoAmountToken = '';
  let bypassToken = '';
  let payBillId = '';
  let bypassOwnBillId = '';
  let bypassOtherBillId = '';
  const bypassMemberId = randomUUID();
  const createdPositionIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdMemberIds: string[] = [];

  async function req(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    opts?: {
      token?: string;
      body?: unknown;
      headers?: Record<string, string>;
      raw?: boolean;
    },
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
    if (opts?.raw) {
      return { status: res.statusCode, body: res.rawPayload, headers: res.headers };
    }
    const json = res.body ? JSON.parse(res.body) : null;
    return { status: res.statusCode, json };
  }

  async function login(account: string, companyId: string): Promise<string> {
    const res = await req('POST', '/api/v1/auth/login', {
      body: { account, password: SEED_PASSWORD, companyId },
    });
    expect(res.status).toBe(200);
    return res.json.data.tokens.accessToken as string;
  }

  async function createFinanceTestUser(opts: {
    tag: string;
    authCodes: string[];
    memberId?: string;
    memberStoreId: string;
    fieldMaskingConfig: Record<string, boolean>;
    corePermissions: Record<string, unknown>;
  }): Promise<string> {
    const unique = `${Date.now()}-${randomUUID().slice(0, 4)}`;
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `${TAG}-${opts.tag}-${unique}`,
        roleName: `测试-勿用 ${opts.tag} ${unique}`,
        dataRange: 'COMPANY',
        viewHousingDataMode: 1,
        authCodes: opts.authCodes,
        fieldMaskingConfig: opts.fieldMaskingConfig,
        corePermissions: opts.corePermissions,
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
        username: `${TAG}-${opts.tag}-${unique}@demo.local`,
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
          userNumber: `${TAG}-${opts.tag}-${unique}`,
          departmentId: dept.id,
          storeId: opts.memberStoreId,
          positionId: pos.json.data.id as string,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    return login(`${TAG}-${opts.tag}-${unique}@demo.local`, DEMO_IDS.companyAlpha);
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

    adminToken = await login('admin@demo.local', DEMO_IDS.companyAlpha);
    agentToken = await login('agent@demo.local', DEMO_IDS.companyAlpha);
    managerToken = await login('manager@demo.local', DEMO_IDS.companyAlpha);
    betaAdminToken = await login('admin@demo.local', DEMO_IDS.companyBeta);

    noFinanceToken = await createFinanceTestUser({
      tag: 'NOFIN',
      authCodes: ['lease:housing:view'],
      memberStoreId: DEMO_IDS.storePudong,
      fieldMaskingConfig: {},
      corePermissions: { WHOLE: {}, JOINT: {}, CENTRALIZED: {} },
    });

    editNoAmountToken = await createFinanceTestUser({
      tag: 'BUTLER-EDIT',
      authCodes: ['finance:bill:view', 'finance:bill:create'],
      memberStoreId: DEMO_IDS.storePudong,
      fieldMaskingConfig: {
        viewLeasePrice: false,
        viewTenantsDepositMoney: false,
        viewHouseJoePrice: false,
        viewHouseDepositMoney: false,
      },
      corePermissions: { WHOLE: {}, JOINT: {}, CENTRALIZED: {} },
    });

    const bypassSlice = {
      landlordFields: {
        purchasePrice: false,
        houseDeposit: false,
      },
      tenantFields: {
        leasePrice: false,
        tenantDeposit: false,
      },
      creatorSelfBypass: false,
      salesmanSelfBypass: true,
      butlerSelfBypass: false,
    };
    bypassToken = await createFinanceTestUser({
      tag: 'SALES-BYPASS',
      authCodes: ['finance:bill:view'],
      memberId: bypassMemberId,
      memberStoreId: DEMO_IDS.storePudong,
      fieldMaskingConfig: {
        viewLeasePrice: false,
        viewTenantsDepositMoney: false,
        viewHouseJoePrice: true,
        viewHouseDepositMoney: true,
      },
      corePermissions: { WHOLE: bypassSlice, JOINT: bypassSlice, CENTRALIZED: bypassSlice },
    });

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const recv = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'RECEIVABLE' } });
      const pay = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'PAYABLE' } });

      const payBill = await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: PAY_BILL_CODE,
          storeId: DEMO_IDS.storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'PAYABLE',
          counterpartyType: 'LANDLORD',
          counterpartyName: '测试-勿用 房东应付',
          propertyAddressSnapshot: '测试-勿用 小区A',
          tradeDate: new Date(`${TRADE_DATE}T00:00:00Z`),
          receivableAmount: '5200.00',
          realAmount: '0.00',
          debtAmount: '5200.00',
          lateFeeAmount: '0.00',
          billStatus: 'PENDING',
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `${PAY_BILL_CODE}-I1`,
              feeSubjectId: pay.id,
              level1Code: 'expense',
              level2Code: 'rent',
              tradeDirection: 'PAYABLE',
              itemTradeDate: new Date(`${TRADE_DATE}T00:00:00Z`),
              amount: '5200.00',
              realAmount: '0.00',
              couponMoney: '0.00',
              discountMoney: '0.00',
              lateMoney: '0.00',
              costBearingParty: 'LANDLORD',
            },
          },
        },
      });

      await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: RECV_BILL_CODE,
          storeId: DEMO_IDS.storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'RECEIVABLE',
          counterpartyType: 'TENANT',
          counterpartyName: '测试-勿用 租客应收',
          propertyAddressSnapshot: '测试-勿用 小区A',
          billTerm: '2/12',
          tradeDate: new Date(`${TRADE_DATE}T00:00:00Z`),
          receivableAmount: '1200.00',
          realAmount: '0.00',
          debtAmount: '1200.00',
          lateFeeAmount: '0.00',
          billStatus: 'PENDING',
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `${RECV_BILL_CODE}-I1`,
              feeSubjectId: recv.id,
              level1Code: 'income',
              level2Code: 'rent',
              tradeDirection: 'RECEIVABLE',
              itemTradeDate: new Date(`${TRADE_DATE}T00:00:00Z`),
              amount: '1200.00',
              realAmount: '0.00',
              couponMoney: '0.00',
              discountMoney: '0.00',
              lateMoney: '0.00',
              costBearingParty: 'TENANT',
            },
          },
        },
      });

      const bypassOwn = await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: BYPASS_OWN_CODE,
          storeId: DEMO_IDS.storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'PAYABLE',
          counterpartyType: 'LANDLORD',
          counterpartyName: '测试-勿用 本人业务房东',
          propertyAddressSnapshot: '测试-勿用 小区A',
          billTerm: '2/12',
          salesmanMemberId: bypassMemberId,
          tradeDate: new Date(`${TRADE_DATE}T00:00:00Z`),
          receivableAmount: '5200.00',
          realAmount: '0.00',
          debtAmount: '5200.00',
          lateFeeAmount: '0.00',
          billStatus: 'PENDING',
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `${BYPASS_OWN_CODE}-I1`,
              feeSubjectId: pay.id,
              level1Code: 'expense',
              level2Code: 'rent',
              tradeDirection: 'PAYABLE',
              itemTradeDate: new Date(`${TRADE_DATE}T00:00:00Z`),
              amount: '5200.00',
              realAmount: '0.00',
              couponMoney: '0.00',
              discountMoney: '0.00',
              lateMoney: '0.00',
              costBearingParty: 'LANDLORD',
            },
          },
        },
      });

      const bypassOther = await tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode: BYPASS_OTHER_CODE,
          storeId: DEMO_IDS.storePudong,
          sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'PAYABLE',
          counterpartyType: 'LANDLORD',
          counterpartyName: '测试-勿用 他人业务房东',
          propertyAddressSnapshot: '测试-勿用 小区A',
          billTerm: '2/12',
          salesmanMemberId: DEMO_IDS.memberAlphaAgent,
          tradeDate: new Date(`${TRADE_DATE}T00:00:00Z`),
          receivableAmount: '5200.00',
          realAmount: '0.00',
          debtAmount: '5200.00',
          lateFeeAmount: '0.00',
          billStatus: 'PENDING',
          items: {
            create: {
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `${BYPASS_OTHER_CODE}-I1`,
              feeSubjectId: pay.id,
              level1Code: 'expense',
              level2Code: 'rent',
              tradeDirection: 'PAYABLE',
              itemTradeDate: new Date(`${TRADE_DATE}T00:00:00Z`),
              amount: '5200.00',
              realAmount: '0.00',
              couponMoney: '0.00',
              discountMoney: '0.00',
              lateMoney: '0.00',
              costBearingParty: 'LANDLORD',
            },
          },
        },
      });

      payBillId = payBill.id;
      bypassOwnBillId = bypassOwn.id;
      bypassOtherBillId = bypassOther.id;
    });
  });

  afterAll(async () => {
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.deleteMany({
        where: { OR: [{ billCode: { startsWith: TAG } }, { billCode: { startsWith: BYPASS_TAG } }] },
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

  it('a 管家汇总视图、明细视图、导出的房东应付行金额均为占位', async () => {
    const list = await req(
      'GET',
      `/api/v1/finance/bills?storeId=${DEMO_IDS.storePudong}&keyword=${encodeURIComponent(TAG)}&pageSize=20`,
      { token: agentToken },
    );
    expect(list.status).toBe(200);
    const payRow = list.json.data.find((row: { billCode: string }) => row.billCode === PAY_BILL_CODE);
    expect(payRow).toMatchObject({
      receivableAmount: REDACTED_MONEY,
      realAmount: REDACTED_MONEY,
      debtAmount: REDACTED_MONEY,
      lateFeeAmount: REDACTED_MONEY,
    });
    const recvRow = list.json.data.find((row: { billCode: string }) => row.billCode === RECV_BILL_CODE);
    expect(recvRow).toMatchObject({
      receivableAmount: '1200.00',
      realAmount: '0.00',
      debtAmount: '1200.00',
      lateFeeAmount: '0.00',
    });

    const detail = await req('GET', `/api/v1/finance/bills/${payBillId}`, { token: agentToken });
    expect(detail.status).toBe(200);
    expect(detail.json.data).toMatchObject({
      receivableAmount: REDACTED_MONEY,
      realAmount: REDACTED_MONEY,
      debtAmount: REDACTED_MONEY,
      lateFeeAmount: REDACTED_MONEY,
    });
    expect(detail.json.data.items[0]).toMatchObject({
      amount: REDACTED_MONEY,
      realAmount: REDACTED_MONEY,
      lateMoney: REDACTED_MONEY,
    });

    const items = await req(
      'GET',
      `/api/v1/finance/bill-items?startDate=${TRADE_DATE}&endDate=${TRADE_DATE}&pageSize=100`,
      { token: agentToken },
    );
    expect(items.status).toBe(200);
    const payItem = items.json.data.find((row: { billCode: string }) => row.billCode === PAY_BILL_CODE);
    expect(payItem).toMatchObject({ amount: REDACTED_MONEY, realAmount: REDACTED_MONEY });
    const recvItem = items.json.data.find((row: { billCode: string }) => row.billCode === RECV_BILL_CODE);
    expect(recvItem).toMatchObject({ amount: '1200.00', realAmount: '0.00' });

    const summary = await req(
      'GET',
      `/api/v1/finance/bills/balance-summary?storeId=${DEMO_IDS.storePudong}&keyword=${encodeURIComponent(TAG)}`,
      { token: agentToken },
    );
    expect(summary.status).toBe(200);
    expect(summary.json.data.expense).toEqual({
      pendingPay: REDACTED_MONEY,
      payable: REDACTED_MONEY,
      offset: REDACTED_MONEY,
      serviceFee: REDACTED_MONEY,
      paid: REDACTED_MONEY,
      companyOwed: REDACTED_MONEY,
      summaryPaid: REDACTED_MONEY,
    });
    expect(summary.json.data.income).toEqual({
      pendingRecv: '1200.00',
      receivable: '1200.00',
      offset: '0.00',
      serviceFee: '0.00',
      received: '0.00',
      coupon: '0.00',
      earnest: '0.00',
      companyOwed: '0.00',
      summaryReceived: '1200.00',
    });

    const exportSummary = await req(
      'GET',
      `/api/v1/finance/bills/export?viewMode=summary&keyword=${encodeURIComponent(TAG)}`,
      { token: agentToken, raw: true },
    );
    expect(exportSummary.status).toBe(200);
    const summaryRows = parseXlsxRows(exportSummary.body as Buffer);
    const payExportRow = summaryRows.find((row) => row['账单编号'] === PAY_BILL_CODE)!;
    expect(payExportRow['逾期费用']).toBe(REDACTED_MONEY);
    expect(payExportRow['应收付金额']).toBe(REDACTED_MONEY);
    expect(payExportRow['实付金额']).toBe(REDACTED_MONEY);
    const recvExportRow = summaryRows.find((row) => row['账单编号'] === RECV_BILL_CODE)!;
    expect(recvExportRow['逾期费用']).toBe('0.00');
    expect(recvExportRow['应收付金额']).toBe('1200.00');
    expect(recvExportRow['实收金额']).toBe('0.00');

    const exportItems = await req(
      'GET',
      `/api/v1/finance/bills/export?viewMode=items&keyword=${encodeURIComponent(TAG)}`,
      { token: agentToken, raw: true },
    );
    expect(exportItems.status).toBe(200);
    const itemRows = parseXlsxRows(exportItems.body as Buffer);
    const payExportItem = itemRows.find((row) => row['账单编号'] === PAY_BILL_CODE)!;
    expect(payExportItem['逾期费用']).toBe(REDACTED_MONEY);
    expect(payExportItem['应收付金额']).toBe(REDACTED_MONEY);
    expect(payExportItem['实付金额']).toBe(REDACTED_MONEY);
    const recvExportItem = itemRows.find((row) => row['账单编号'] === RECV_BILL_CODE)!;
    expect(recvExportItem['应收付金额']).toBe('1200.00');
    expect(recvExportItem['实收金额']).toBe('0.00');
  });

  it('f 无支出侧金额权限者带金额改账单 403，只改备注 200 且金额不被回写', async () => {
    const before = await req('GET', `/api/v1/finance/bills/${payBillId}`, { token: adminToken });
    expect(before.status).toBe(200);
    const version = before.json.data.version as number;

    const denied = await req('PATCH', `/api/v1/finance/bills/${payBillId}`, {
      token: editNoAmountToken,
      body: {
        receivableAmount: '9999.00',
        tradeDate: TRADE_DATE,
        remark: '测试-勿用 越权改金额',
        isBadDebt: false,
        isFrozen: false,
        version,
      },
    });
    expect(denied.status).toBe(403);
    expect(denied.json.error.message).toBe('无权修改该账单金额');

    const afterDenied = await req('GET', `/api/v1/finance/bills/${payBillId}`, { token: adminToken });
    expect(afterDenied.status).toBe(200);
    expect(afterDenied.json.data.receivableAmount).toBe('5200.00');
    expect(afterDenied.json.data.version).toBe(version);

    const ok = await req('PATCH', `/api/v1/finance/bills/${payBillId}`, {
      token: editNoAmountToken,
      body: {
        tradeDate: TRADE_DATE,
        remark: '测试-勿用 只改备注',
        isBadDebt: false,
        isFrozen: false,
        version,
      },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.data.receivableAmount).toBe(REDACTED_MONEY);
    expect(ok.json.data.realAmount).toBe(REDACTED_MONEY);
    expect(ok.json.data.debtAmount).toBe(REDACTED_MONEY);
    expect(ok.json.data.lateFeeAmount).toBe(REDACTED_MONEY);

    const stored = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBill.findUnique({
        where: { id: payBillId },
        select: { receivableAmount: true, version: true },
      }),
    );
    expect(stored?.receivableAmount.toFixed(2)).toBe('5200.00');
    expect(stored?.version).toBe(version + 1);

    const afterOk = await req('GET', `/api/v1/finance/bills/${payBillId}`, { token: adminToken });
    expect(afterOk.status).toBe(200);
    expect(afterOk.json.data.receivableAmount).toBe('5200.00');
    expect(afterOk.json.data.version).toBe(version + 1);
  });

  it('b 超管在汇总视图、明细视图、导出都看到手写真值', async () => {
    const list = await req(
      'GET',
      `/api/v1/finance/bills?storeId=${DEMO_IDS.storePudong}&keyword=${encodeURIComponent(TAG)}&pageSize=20`,
      { token: adminToken },
    );
    expect(list.status).toBe(200);
    const payRow = list.json.data.find((row: { billCode: string }) => row.billCode === PAY_BILL_CODE);
    expect(payRow).toMatchObject({
      receivableAmount: '5200.00',
      realAmount: '0.00',
      debtAmount: '5200.00',
      lateFeeAmount: '0.00',
    });

    const items = await req(
      'GET',
      `/api/v1/finance/bill-items?startDate=${TRADE_DATE}&endDate=${TRADE_DATE}&pageSize=100`,
      { token: adminToken },
    );
    const payItem = items.json.data.find((row: { billCode: string }) => row.billCode === PAY_BILL_CODE);
    expect(payItem).toMatchObject({ amount: '5200.00', realAmount: '0.00' });

    const summary = await req(
      'GET',
      `/api/v1/finance/bills/balance-summary?storeId=${DEMO_IDS.storePudong}&keyword=${encodeURIComponent(TAG)}`,
      { token: adminToken },
    );
    expect(summary.status).toBe(200);
    expect(summary.json.data.expense).toEqual({
      pendingPay: '5200.00',
      payable: '5200.00',
      offset: '0.00',
      serviceFee: '0.00',
      paid: '0.00',
      companyOwed: '0.00',
      summaryPaid: '5200.00',
    });
    expect(summary.json.data.income.receivable).toBe('1200.00');

    const exportSummary = await req(
      'GET',
      `/api/v1/finance/bills/export?viewMode=summary&keyword=${encodeURIComponent(TAG)}`,
      { token: adminToken, raw: true },
    );
    const summaryRows = parseXlsxRows(exportSummary.body as Buffer);
    const payExportRow = summaryRows.find((row) => row['账单编号'] === PAY_BILL_CODE)!;
    expect(payExportRow['逾期费用']).toBe('0.00');
    expect(payExportRow['应收付金额']).toBe('5200.00');
    expect(payExportRow['实付金额']).toBe('0.00');

    const exportItems = await req(
      'GET',
      `/api/v1/finance/bills/export?viewMode=items&keyword=${encodeURIComponent(TAG)}`,
      { token: adminToken, raw: true },
    );
    const itemRows = parseXlsxRows(exportItems.body as Buffer);
    const payExportItem = itemRows.find((row) => row['账单编号'] === PAY_BILL_CODE)!;
    expect(payExportItem['逾期费用']).toBe('0.00');
    expect(payExportItem['应收付金额']).toBe('5200.00');
    expect(payExportItem['实付金额']).toBe('0.00');
  });

  it('c 他店店长与同公司其他管理员读不到本店账单', async () => {
    const list = await req('GET', `/api/v1/finance/bills?keyword=${encodeURIComponent(TAG)}`, {
      token: managerToken,
    });
    expect(list.status).toBe(200);
    expect(list.json.meta.pagination.total).toBe(0);
    expect(list.json.data).toEqual([]);

    const summary = await req(
      'GET',
      `/api/v1/finance/bills/balance-summary?keyword=${encodeURIComponent(TAG)}`,
      { token: managerToken },
    );
    expect(summary.status).toBe(200);
    expect(summary.json.data.expense.payable).toBe('0.00');

    const detail = await req('GET', `/api/v1/finance/bills/${payBillId}`, { token: managerToken });
    expect(detail.status).toBe(404);

    const betaList = await req('GET', `/api/v1/finance/bills?keyword=${encodeURIComponent(TAG)}`, {
      token: betaAdminToken,
    });
    expect(betaList.status).toBe(200);
    expect(betaList.json.meta.pagination.total).toBe(0);
  });

  it('d 无财务模块权限的角色访问分页/汇总/导出接口逐个 403', async () => {
    const cases = [
      '/api/v1/finance/bills',
      '/api/v1/finance/bills/balance-summary',
      '/api/v1/finance/bills/export',
      '/api/v1/finance/bill-items',
      '/api/v1/finance/flows',
      '/api/v1/finance/flows/summary',
      '/api/v1/finance/flows/export',
    ];
    for (const url of cases) {
      const res = await req('GET', url, { token: noFinanceToken });
      expect(res.status, url).toBe(403);
    }
  });

  it('e 业务员本人绕过只对本人名下账单生效，他人名下金额仍为占位', async () => {
    const own = await req('GET', `/api/v1/finance/bills?keyword=${encodeURIComponent(BYPASS_OWN_CODE)}`, {
      token: bypassToken,
    });
    expect(own.status).toBe(200);
    expect(own.json.data).toHaveLength(1);
    expect(own.json.data[0]).toMatchObject({
      billCode: BYPASS_OWN_CODE,
      receivableAmount: '5200.00',
      debtAmount: '5200.00',
    });

    const other = await req('GET', `/api/v1/finance/bills?keyword=${encodeURIComponent(BYPASS_OTHER_CODE)}`, {
      token: bypassToken,
    });
    expect(other.status).toBe(200);
    expect(other.json.data).toHaveLength(1);
    expect(other.json.data[0]).toMatchObject({
      billCode: BYPASS_OTHER_CODE,
      receivableAmount: REDACTED_MONEY,
      debtAmount: REDACTED_MONEY,
    });

    const otherDetail = await req('GET', `/api/v1/finance/bills/${bypassOtherBillId}`, {
      token: bypassToken,
    });
    expect(otherDetail.status).toBe(200);
    expect(otherDetail.json.data.receivableAmount).toBe(REDACTED_MONEY);

    const ownDetail = await req('GET', `/api/v1/finance/bills/${bypassOwnBillId}`, {
      token: bypassToken,
    });
    expect(ownDetail.status).toBe(200);
    expect(ownDetail.json.data.receivableAmount).toBe('5200.00');
  });

  it('g 非法日期与分页参数返回 400，合法边界与 main 一致', async () => {
    const badStartDate = await req('GET', '/api/v1/finance/bills?startDate=2026-13-40', { token: adminToken });
    expect(badStartDate.status).toBe(400);
    expect(badStartDate.json.error.message).toBe('startDate 必须为 YYYY-MM-DD 格式的合法日期');

    const nonDate = await req('GET', '/api/v1/finance/bills?startDate=abc', { token: adminToken });
    expect(nonDate.status).toBe(400);
    expect(nonDate.json.error.message).toBe('startDate 必须为 YYYY-MM-DD 格式的合法日期');

    const badPageSize = await req('GET', '/api/v1/finance/bills?pageSize=abc', { token: adminToken });
    expect(badPageSize.status).toBe(400);
    expect(badPageSize.json.error.message).toBe('pageSize 必须为正整数');

    const zeroPageSize = await req('GET', '/api/v1/finance/bills?pageSize=0', { token: adminToken });
    expect(zeroPageSize.status).toBe(400);
    expect(zeroPageSize.json.error.message).toBe('pageSize 必须为正整数');

    const negativePage = await req('GET', '/api/v1/finance/bills?page=-1', { token: adminToken });
    expect(negativePage.status).toBe(400);
    expect(negativePage.json.error.message).toBe('page 必须为正整数');

    const summary = await req(
      'GET',
      '/api/v1/finance/bills/balance-summary?endDate=2026-02-30',
      { token: adminToken },
    );
    expect(summary.status).toBe(400);
    expect(summary.json.error.message).toBe('endDate 必须为 YYYY-MM-DD 格式的合法日期');

    const items = await req('GET', '/api/v1/finance/bill-items?pageSize=abc', { token: adminToken });
    expect(items.status).toBe(400);
    expect(items.json.error.message).toBe('pageSize 必须为正整数');

    const boundary = await req('GET', '/api/v1/finance/bills?pageSize=100', { token: adminToken });
    expect(boundary.status).toBe(200);
    expect(boundary.json.meta.pagination.pageSize).toBe(100);

    const oversized = await req('GET', '/api/v1/finance/bills?pageSize=101', { token: adminToken });
    expect(oversized.status).toBe(200);
    expect(oversized.json.meta.pagination.pageSize).toBe(100);

    const defaulted = await req('GET', `/api/v1/finance/bills?keyword=${encodeURIComponent(TAG)}`, {
      token: adminToken,
    });
    expect(defaulted.status).toBe(200);
    expect(defaulted.json.meta.pagination.pageSize).toBe(30);
  });

  it.each([
    { tradeDirection: 'RECEIVABLE' as const, received: '95.00', paid: '10.00', netAmount: '85.00' },
    { tradeDirection: 'PAYABLE' as const, received: '90.00', paid: '105.00', netAmount: '15.00' },
  ])('Issue #236 $tradeDirection 混合退房账单导出明细分列后与单头实收付相符', async ({
    tradeDirection, received, paid, netAmount,
  }) => {
    const billCode = `测试-勿用-I236-${stamp}-${tradeDirection}`;
    const tradeDate = new Date(`${TRADE_DATE}T00:00:00Z`);
    const bill = await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const rentSubject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'rent' } });
      const depositSubject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'deposit' } });
      const items = [
        { suffix: 'ARREARS', subject: rentSubject, direction: 'RECEIVABLE' as const, amount: received },
        { suffix: 'DEPOSIT', subject: depositSubject, direction: 'PAYABLE' as const, amount: paid },
      ];
      return tx.financeBill.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          billCode,
          storeId: DEMO_IDS.storePudong,
          sourceType: 'CHECKOUT_SETTLEMENT',
          tradeDirection,
          counterpartyType: 'TENANT',
          counterpartyName: '测试-勿用 混合退房账单',
          tradeDate,
          receivableAmount: netAmount,
          realAmount: netAmount,
          billStatus: 'SETTLED',
          items: {
            create: items.map(({ suffix, subject, direction, amount }) => ({
              companyId: DEMO_IDS.companyAlpha,
              billItemCode: `${billCode}-${suffix}`,
              feeSubjectId: subject.id,
              level1Code: subject.groupCode,
              level2Code: subject.subjectCode,
              tradeDirection: direction,
              itemTradeDate: tradeDate,
              amount,
              realAmount: amount,
            })),
          },
        },
        select: { id: true, realAmount: true },
      });
    });

    try {
      const res = await req(
        'GET',
        `/api/v1/finance/bills/export?viewMode=items&keyword=${encodeURIComponent(billCode)}`,
        { token: adminToken, raw: true },
      );
      expect(res.status).toBe(200);
      const rows = parseXlsxRows(res.body as Buffer);
      expect(rows).toHaveLength(2);
      expect(rows.find((row) => row['账单明细编号'] === `${billCode}-ARREARS`)).toMatchObject({
        账单编号: billCode,
        收付标记: '收',
        应收付金额: received,
        实收金额: received,
        实付金额: '',
      });
      expect(rows.find((row) => row['账单明细编号'] === `${billCode}-DEPOSIT`)).toMatchObject({
        账单编号: billCode,
        收付标记: '付',
        应收付金额: paid,
        实收金额: '',
        实付金额: paid,
      });
      const netReceived = rows.reduce((net, row) => net + Number(row['实收金额']) - Number(row['实付金额']), 0);
      expect(tradeDirection === 'RECEIVABLE' ? netReceived : -netReceived).toBe(Number(bill.realAmount));
    } finally {
      await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) => tx.financeBill.delete({ where: { id: bill.id } }));
    }
  });

  it('Issue #236 普通同向账单的明细导出逐字段保持原样', async () => {
    const billItemCode = `${RECV_BILL_CODE}-I1`;
    const item = await prisma.withTenant(DEMO_IDS.companyAlpha, (tx) =>
      tx.financeBillItem.findFirstOrThrow({
        where: { billItemCode },
        include: { feeSubject: true, bill: { include: { store: { include: { city: true } } } } },
      }),
    );
    const res = await req(
      'GET',
      `/api/v1/finance/bills/export?viewMode=items&keyword=${encodeURIComponent(RECV_BILL_CODE)}`,
      { token: adminToken, raw: true },
    );
    expect(res.status).toBe(200);
    expect(parseXlsxRows(res.body as Buffer)).toEqual([{
      账单编号: RECV_BILL_CODE,
      账单明细编号: billItemCode,
      房源编号: '',
      店面: item.bill.store.storeName,
      区域: item.bill.store.city?.cityName || '',
      业务类型: '其他',
      物业地址: '测试-勿用 小区A',
      收付款人: '测试-勿用 租客应收',
      收付款人电话: '',
      应收付日: TRADE_DATE,
      缴费次数: '2/12',
      账单开始日期: '',
      账单结束日期: '',
      收付标记: '收',
      账单明细类型: item.feeSubject.subjectName,
      是否逾期: '否',
      逾期费用: '0.00',
      应收付金额: '1200.00',
      实收金额: '0.00',
      实付金额: '',
      收付状态: '待平账：+1200',
      代金券: '0.00',
      定金抵扣: '0.00',
      欠款抵扣: '0.00',
      优惠: '0.00',
      免租期: '0.00',
      未生成流水: '0.00',
      逾期费减免: '0.00',
      抵扣其它账单: '0.00',
      业务员: '',
      管家: '',
      备注: '',
    }]);
  });
});

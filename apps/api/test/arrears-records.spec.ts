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

describe('欠款统计 arrears-records 与旧接口脱敏', () => {
  let app: NestFastifyApplication;
  let prisma: TenantPrismaService;
  let adminToken = '';
  let betaToken = '';
  let feeSubjectId = '';
  let storeId = '';
  const stamp = Date.now().toString().slice(-6);
  const arrearsScopeTag = `ARR-E2E-${stamp}`;
  const billIds: string[] = [];
  let r6Token = '';
  let legacyProbeBillId = '';
  const positionIds: string[] = [];
  const userIds: string[] = [];
  const memberIds: string[] = [];
  const userPassword = process.env.E2E_SEED_PASSWORD;
  if (!userPassword) throw new Error('E2E_SEED_PASSWORD 未设置');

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

  const r7CoreSlice = {
    landlordFields: { bankCardNo: false, landlordPhone: false, landlordName: false },
    tenantFields: { tenantPhone: false, tenantName: false, idNumber: false },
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
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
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

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter({ logger: false }), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(TenantPrismaService);

    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: userPassword, companyId: DEMO_IDS.companyAlpha },
    });
    adminToken = login.json.data.tokens.accessToken;
    const beta = await req('POST', '/api/v1/auth/login', {
      body: { account: 'admin@demo.local', password: userPassword, companyId: DEMO_IDS.companyBeta },
    });
    betaToken = beta.json.data.tokens.accessToken;

    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      const subject = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'RECEIVABLE' } });
      feeSubjectId = subject.id;
      const store = await tx.storeFront.create({
        data: {
          companyId: DEMO_IDS.companyAlpha,
          cityId: DEMO_IDS.cityShanghai,
          storeCode: arrearsScopeTag,
          storeName: `测试-勿用 欠款门店 ${stamp}`,
        },
      });
      storeId = store.id;
    });

    const companyScope = await req('PUT', '/api/v1/auth/work-context', {
      token: adminToken,
      body: { mode: 'COMPANY' },
    });
    expect(companyScope.status).toBe(200);

    const createPos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `ARR-R6-${stamp}`,
        roleName: `欠款无金额-${stamp}`,
        dataRange: 'COMPANY',
        viewHousingDataMode: 1,
        authCodes: [AUTH_CODES.FINANCE_BILL_VIEW],
        fieldMaskingConfig: viewFlags([]),
        corePermissions: {
          WHOLE: r6CoreSlice,
          JOINT: r6CoreSlice,
          CENTRALIZED: r6CoreSlice,
        },
        visibleRangePolicy: visibleRangePolicy([storeId]),
      },
    });
    expect(createPos.status).toBe(201);
    const positionId = createPos.json.data.id;
    positionIds.push(positionId);
    const userId = randomUUID();
    const memberId = randomUUID();
    userIds.push(userId);
    memberIds.push(memberId);
    const username = `arr.r6.${stamp}@demo.local`;
    await prisma.runtime.userAccount.create({
      data: {
        id: userId,
        username,
        realName: `测试-勿用 欠款R6`,
        phoneEncrypted: `enc-${userId}`,
        phoneHash: `ph-${userId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(userPassword),
        status: 'ACTIVE',
      },
    });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: memberId,
          companyId: DEMO_IDS.companyAlpha,
          userId,
          displayName: '测试-勿用 欠款R6',
          userNumber: `ARR6${stamp}`.slice(0, 20),
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId,
          positionId,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const r6Login = await req('POST', '/api/v1/auth/login', {
      body: { account: username, password: userPassword, companyId: DEMO_IDS.companyAlpha },
    });
    expect(r6Login.status).toBe(200);
    r6Token = r6Login.json.data.tokens.accessToken;
  });

  function arrearsRecordsUrl(query: string) {
    if (query.includes('keyword=')) return query;
    const joiner = query.includes('?') ? '&' : '?';
    return `${query}${joiner}keyword=${encodeURIComponent(arrearsScopeTag)}`;
  }

  afterAll(async () => {
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      if (billIds.length) {
        await tx.financeFlowAllocation.deleteMany({ where: { billId: { in: billIds } } });
        await tx.financeBillItem.deleteMany({ where: { billId: { in: billIds } } });
        await tx.financeBill.deleteMany({ where: { id: { in: billIds } } });
      }
      if (memberIds.length) await tx.companyMember.deleteMany({ where: { id: { in: memberIds } } });
      if (positionIds.length) await tx.positionRole.deleteMany({ where: { id: { in: positionIds } } });
      if (storeId) {
        await tx.financeFlowRecord.deleteMany({ where: { storeId } });
        await tx.storeFront.deleteMany({ where: { id: storeId } });
      }
    });
    if (userIds.length) await prisma.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  async function createReceivableBill(amount: string, tradeDate: string, tenantName: string) {
    const res = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'TENANT',
        counterpartyName: `${tenantName} ${arrearsScopeTag}`,
        propertyAddressSnapshot: `测试-勿用 小区A 1幢101 ${arrearsScopeTag}`,
        tradeDate,
        items: [{ feeSubjectId, itemTradeDate: tradeDate, amount, costBearingParty: 'TENANT' }],
      },
    });
    expect(res.status).toBe(201);
    billIds.push(res.json.data.id);
    return res.json.data;
  }

  it('金额核对：部分收款、逾期、坏账不计汇总、应付 tab 隔离', async () => {
    const bill1 = await createReceivableBill('3000.00', '2026-08-01', '测试-勿用 张三');
    const settle1 = await req('POST', `/api/v1/finance/bills/${bill1.id}/settle`, {
      token: adminToken,
      body: {
        paymentMethodCode: 'wechat_pay',
        tradeAmount: '1000.00',
        transactionAt: '2026-08-15T10:00:00.000Z',
        version: bill1.version,
      },
    });
    expect(settle1.status).toBe(200);

    const bill2 = await createReceivableBill('4500.00', '2026-01-01', '测试-勿用 李四');
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({
        where: { id: bill2.id },
        data: { isOverdue: true, overdueDays: 30, billStatus: 'OVERDUE' },
      });
    });

    const list1 = await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: adminToken,
    });
    expect(list1.status).toBe(200);
    const row1 = list1.json.data.items.find((r: { id: string }) => r.id === bill1.id);
    const row2 = list1.json.data.items.find((r: { id: string }) => r.id === bill2.id);
    expect(row1.debtAmount).toBe('2000.00');
    expect(row1.receivableAmount).toBe('3000.00');
    expect(row1.repaymentStatus).toBe('UNPAID');
    expect(row2.debtAmount).toBe('4500.00');
    expect(row2.isOverdue).toBe(true);
    expect(list1.json.data.summary.unpaidDebtTotal).toBe('6500.00');

    const unpaidQuery = arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID');
    const hidden = await req('GET', unpaidQuery, { token: r6Token });
    expect(hidden.status).toBe(200);
    expect(hidden.json.data.items.map((r: { id: string }) => r.id).sort()).toEqual([bill1.id, bill2.id].sort());
    for (const row of hidden.json.data.items) {
      expect(row.receivableAmount).toBe('***');
      expect(row.debtAmount).toBe('***');
    }
    expect(hidden.json.data.summary.unpaidDebtTotal).toBe('***');
    const hiddenExport = await reqFile(unpaidQuery.replace('arrears-records?', 'arrears-records/export?'), r6Token);
    expect(hiddenExport.status).toBe(200);
    const wb = XLSX.read(hiddenExport.buffer, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1 });
    expect(rows.slice(1).map((r) => [r[9], r[10], r[11]])).toEqual([
      ['2026-01-01', '***', '***'],
      ['2026-08-01', '***', '***'],
    ]);

    const bill2fresh = await req('GET', `/api/v1/finance/bills/${bill2.id}`, { token: adminToken });
    const bad = await req('PATCH', `/api/v1/finance/bills/${bill2.id}`, {
      token: adminToken,
      body: { version: bill2fresh.json.data.version, isBadDebt: true, badDebtRemark: '测试-勿用 坏账说明' },
    });
    expect(bad.status).toBe(200);

    const listAfterBad = await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: adminToken,
    });
    expect(listAfterBad.json.data.summary.unpaidDebtTotal).toBe('2000.00');
    const allFilter = await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=ALL'), {
      token: adminToken,
    });
    expect(allFilter.status).toBe(200);
    expect(allFilter.json.data.summary.unpaidDebtTotal).toBe('2000.00');
    const badFilter = await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=BAD_DEBT'), {
      token: adminToken,
    });
    expect(badFilter.json.data.items.some((r: { id: string }) => r.id === bill2.id)).toBe(true);

    const legacy = await req('GET', '/api/v1/finance/arrears', { token: adminToken });
    expect(legacy.json.data.items.some((r: { id: string }) => r.id === bill2.id)).toBe(false);

    const payBill = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId,
        tradeDirection: 'PAYABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'LANDLORD',
        counterpartyName: `测试-勿用 房东A ${arrearsScopeTag}`,
        propertyAddressSnapshot: `测试-勿用 小区A ${arrearsScopeTag}`,
        tradeDate: '2026-08-01',
        items: [{ feeSubjectId, itemTradeDate: '2026-08-01', amount: '5000.00', costBearingParty: 'LANDLORD' }],
      },
    });
    billIds.push(payBill.json.data.id);
    const paySettle = await req('POST', `/api/v1/finance/bills/${payBill.json.data.id}/settle`, {
      token: adminToken,
      body: {
        paymentMethodCode: 'bank_transfer',
        tradeAmount: '1500.00',
        transactionAt: '2026-08-20T10:00:00.000Z',
        version: payBill.json.data.version,
      },
    });
    expect(paySettle.status).toBe(200);
    const payList = await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=US_TO_OTHER&repaymentFilter=UNPAID'), {
      token: adminToken,
    });
    const payRow = payList.json.data.items.find((r: { id: string }) => r.id === payBill.json.data.id);
    expect(payRow?.debtAmount).toBe('3500.00');
    expect(listAfterBad.json.data.items.every((r: { tradeDirection: string }) => r.tradeDirection === 'RECEIVABLE')).toBe(
      true,
    );

    expect(payList.json.data.items.map((r: { id: string }) => r.id)).toEqual([payBill.json.data.id]);
    const remaining = await req('POST', `/api/v1/finance/bills/${bill1.id}/settle`, {
      token: adminToken,
      body: {
        paymentMethodCode: 'wechat_pay',
        tradeAmount: '2000.00',
        transactionAt: '2026-08-16T10:00:00.000Z',
        version: row1.version,
      },
    });
    expect(remaining.status).toBe(200);
    const repaid = await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=SETTLED'), {
      token: adminToken,
    });
    expect(repaid.status).toBe(200);
    const paidRow = repaid.json.data.items.find((r: { id: string }) => r.id === bill1.id);
    expect(paidRow.repaymentStatus).toBe('SETTLED');
    expect(paidRow.debtAmount).toBe('0.00');
  });

  it('统计月份：上海自然月闭区间含 3/1–3/31 不含 2/28 与 4/1', async () => {
    const feb = await createReceivableBill('100.00', '2026-02-28', '测试-勿用 二月');
    const marStart = await createReceivableBill('200.00', '2026-03-01', '测试-勿用 三月头');
    const marEnd = await createReceivableBill('400.00', '2026-03-31', '测试-勿用 三月尾');
    const apr = await createReceivableBill('800.00', '2026-04-01', '测试-勿用 四月');
    const mar = await req(
      'GET',
      arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=ALL&statMonth=2026-03'),
      { token: adminToken },
    );
    expect(mar.status).toBe(200);
    const marIds = new Set(mar.json.data.items.map((r: { id: string }) => r.id));
    expect(marIds.has(feb.id)).toBe(false);
    expect(marIds.has(marStart.id)).toBe(true);
    expect(marIds.has(marEnd.id)).toBe(true);
    expect(marIds.has(apr.id)).toBe(false);
    expect(mar.json.data.summary.unpaidDebtTotal).toBe('600.00');
    const febOnly = await req(
      'GET',
      arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=ALL&statMonth=2026-02'),
      { token: adminToken },
    );
    const febIds = new Set(febOnly.json.data.items.map((r: { id: string }) => r.id));
    expect(febIds.has(feb.id)).toBe(true);
    expect(febIds.has(marStart.id)).toBe(false);
  });

  it('R6 姓名关键字搜索不匹配脱敏侧；金额与汇总遮蔽', async () => {
    const fixture = await createReceivableBill('3000.00', '2026-08-01', '测试-勿用 姓名搜索');
    const fixtureBillId = fixture.id;
    const probe = await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
      token: adminToken,
    });
    expect(billIds.includes(fixtureBillId)).toBe(true);
    const sampleBill = probe.json.data.items.find((r: { id: string }) => r.id === fixtureBillId);
    expect(sampleBill?.id).toBe(fixtureBillId);
    const sampleName = sampleBill!.counterpartyName as string;
    const adminHit = await req(
      'GET',
      arrearsRecordsUrl(
        `/api/v1/finance/arrears-records?category=OTHER_TO_US&keyword=${encodeURIComponent(sampleName)}`,
      ),
      { token: adminToken },
    );
    expect(adminHit.json.data.items.length).toBe(1);
    expect(adminHit.json.data.items[0].id).toBe(fixtureBillId);
    const r6Hit = await req(
      'GET',
      arrearsRecordsUrl(
        `/api/v1/finance/arrears-records?category=OTHER_TO_US&keyword=${encodeURIComponent(sampleName)}`,
      ),
      { token: r6Token },
    );
    expect(r6Hit.json.data.items.length).toBe(0);
    const masked = await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US'), { token: r6Token });
    expect(masked.status).toBe(200);
    expect(masked.json.data.items.some((r: { id: string }) => r.id === fixtureBillId)).toBe(true);
    for (const row of masked.json.data.items) {
      if (row.tradeDirection === 'RECEIVABLE') {
        expect(row.receivableAmount).toBe(REDACTED_MONEY);
        expect(row.debtAmount).toBe(REDACTED_MONEY);
      }
    }
    expect(masked.json.data.summary.unpaidDebtTotal).toBe(REDACTED_MONEY);

    const legacyProbeRes = await req('POST', '/api/v1/finance/bills', {
      token: adminToken,
      body: {
        storeId,
        tradeDirection: 'RECEIVABLE',
        sourceType: 'MANUAL_ENTRY',
        counterpartyType: 'TENANT',
        counterpartyName: `测试-勿用 旧接口探针 ${arrearsScopeTag}`,
        propertyAddressSnapshot: `测试-勿用 旧接口探针 ${arrearsScopeTag}`,
        tradeDate: '2026-06-10',
        items: [{ feeSubjectId, itemTradeDate: '2026-06-10', amount: '1700.00', costBearingParty: 'TENANT' }],
      },
    });
    expect(legacyProbeRes.status).toBe(201);
    const legacyProbe = legacyProbeRes.json.data;
    billIds.push(legacyProbe.id);
    legacyProbeBillId = legacyProbe.id;
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({
        where: { id: legacyProbeBillId },
        data: { contractId: DEMO_IDS.contractAlphaTenant1 },
      });
    });

    const adminPhoneRow = (
      await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
        token: adminToken,
      })
    ).json.data.items.find((r: { id: string }) => r.id === legacyProbeBillId);
    expect(adminPhoneRow?.counterpartyPhone).toBe('139****1001');
    const r6PhoneRow = (
      await req('GET', arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'), {
        token: r6Token,
      })
    ).json.data.items.find((r: { id: string }) => r.id === legacyProbeBillId);
    expect(r6PhoneRow?.counterpartyPhone).toBe(HIDDEN_PHONE);

    const r6Export = await reqFile(
      arrearsRecordsUrl('/api/v1/finance/arrears-records/export?category=OTHER_TO_US&repaymentFilter=UNPAID'),
      r6Token,
    );
    expect(r6Export.status).toBe(200);
    const wb = XLSX.read(r6Export.buffer, { type: 'buffer' });
    const exportRows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets[wb.SheetNames[0]!]!, {
      header: 1,
      defval: '',
    });
    const phoneMaskedRow = exportRows.slice(1).find((r) => String(r[3]).includes('旧接口探针'));
    expect(phoneMaskedRow?.[8]).toBe(HIDDEN_PHONE);

    const legacyAdmin = await req('GET', '/api/v1/finance/arrears', { token: adminToken });
    const legacyR6 = await req('GET', '/api/v1/finance/arrears', { token: r6Token });
    expect(legacyAdmin.status).toBe(200);
    expect(legacyR6.status).toBe(200);
    expect(legacyAdmin.json.data.summary).toHaveProperty('restTotalMoney');
    expect(legacyR6.json.data.items.some((r: { id: string }) => r.id === legacyProbeBillId)).toBe(true);
    const legacyFixture = legacyR6.json.data.items.find((r: { id: string }) => r.id === legacyProbeBillId)!;
    expect(legacyFixture.debtAmount).toBe(REDACTED_MONEY);
  });

  it('M15 上海时区 settledAfterOverdue：次日全额结清进 SETTLED，当日全额结清不入榜', async () => {
    const settledAfter = await createReceivableBill('800.00', '2026-07-01', '测试-勿用 M15次日');
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({
        where: { id: settledAfter.id },
        data: { isOverdue: true, overdueDays: 3, billStatus: 'OVERDUE' },
      });
    });
    const settledAfterFresh = await req('GET', `/api/v1/finance/bills/${settledAfter.id}`, { token: adminToken });
    expect(settledAfterFresh.status).toBe(200);
    const settleNext = await req('POST', `/api/v1/finance/bills/${settledAfter.id}/settle`, {
      token: adminToken,
      body: {
        paymentMethodCode: 'wechat_pay',
        tradeAmount: '800.00',
        transactionAt: '2026-07-01T23:30:00.000Z',
        version: settledAfterFresh.json.data.version,
      },
    });
    expect(settleNext.status).toBe(200);

    const sameDay = await createReceivableBill('600.00', '2026-07-01', '测试-勿用 M15当日');
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.financeBill.update({
        where: { id: sameDay.id },
        data: { isOverdue: true, overdueDays: 2, billStatus: 'OVERDUE' },
      });
    });
    const sameDayFresh = await req('GET', `/api/v1/finance/bills/${sameDay.id}`, { token: adminToken });
    expect(sameDayFresh.status).toBe(200);
    const partialSameDay = await req('POST', `/api/v1/finance/bills/${sameDay.id}/settle`, {
      token: adminToken,
      body: {
        paymentMethodCode: 'wechat_pay',
        tradeAmount: '200.00',
        transactionAt: '2026-07-01T14:00:00.000Z',
        version: sameDayFresh.json.data.version,
      },
    });
    expect(partialSameDay.status).toBe(200);

    const unpaidList = await req(
      'GET',
      arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=UNPAID'),
      { token: adminToken },
    );
    expect(unpaidList.status).toBe(200);
    const sameDayRow = unpaidList.json.data.items.find((r: { id: string }) => r.id === sameDay.id)!;
    expect(sameDayRow.repaymentStatus).toBe('UNPAID');
    expect(sameDayRow.isOverdue).toBe(true);
    expect(sameDayRow.debtAmount).toBe('400.00');
    expect(unpaidList.json.data.items.some((r: { id: string }) => r.id === settledAfter.id)).toBe(false);

    const settleSameDay = await req('POST', `/api/v1/finance/bills/${sameDay.id}/settle`, {
      token: adminToken,
      body: {
        paymentMethodCode: 'wechat_pay',
        tradeAmount: '400.00',
        transactionAt: '2026-07-01T15:00:00.000Z',
        version: sameDayRow.version,
      },
    });
    expect(settleSameDay.status).toBe(200);
    const paid = await req('GET', `/api/v1/finance/bills/${sameDay.id}`, { token: adminToken });
    expect(paid.status).toBe(200);
    expect(paid.json.data.billStatus).toBe('SETTLED');
    expect(paid.json.data.debtAmount).toBe('0.00');

    const settledList = await req(
      'GET',
      arrearsRecordsUrl('/api/v1/finance/arrears-records?category=OTHER_TO_US&repaymentFilter=SETTLED'),
      { token: adminToken },
    );
    expect(settledList.status).toBe(200);
    expect(settledList.json.data.items.some((r: { id: string }) => r.id === settledAfter.id)).toBe(true);
    expect(settledList.json.data.items.some((r: { id: string }) => r.id === sameDay.id)).toBe(false);
  });

  it('R9 他公司列表不含本公司账单；带本公司 storeId 返回 404', async () => {
    const { id: alphaBillId } = await createReceivableBill('3000.00', '2026-08-01', '测试-勿用 R9');
    expect(billIds.includes(alphaBillId)).toBe(true);
    const cross = await req('GET', '/api/v1/finance/arrears-records', { token: betaToken });
    expect(cross.status).toBe(200);
    expect(cross.json.data.items.some((r: { id: string }) => r.id === alphaBillId)).toBe(false);
    const betaStoreProbe = await req('GET', `/api/v1/finance/arrears-records?storeId=${encodeURIComponent(storeId)}`, {
      token: betaToken,
    });
    expect(betaStoreProbe.status).toBe(404);
  });

  it('R7 无 FINANCE_BILL_VIEW 返回 403', async () => {
    const pos = await req('POST', '/api/v1/rbac/positions', {
      token: adminToken,
      body: {
        roleCode: `ARR-R7-${stamp}`,
        roleName: `欠款无模块-${stamp}`,
        dataRange: 'COMPANY',
        viewHousingDataMode: 1,
        authCodes: [],
        fieldMaskingConfig: viewFlags([]),
        corePermissions: {
          WHOLE: r7CoreSlice,
          JOINT: r7CoreSlice,
          CENTRALIZED: r7CoreSlice,
        },
        visibleRangePolicy: visibleRangePolicy([storeId]),
      },
    });
    expect(pos.status).toBe(201);
    positionIds.push(pos.json.data.id);
    const r7UserId = randomUUID();
    const r7MemberId = randomUUID();
    userIds.push(r7UserId);
    memberIds.push(r7MemberId);
    const r7Username = `arr.r7.${stamp}@demo.local`;
    await prisma.runtime.userAccount.create({
      data: {
        id: r7UserId,
        username: r7Username,
        realName: '测试-勿用 R7',
        phoneEncrypted: `enc-${r7UserId}`,
        phoneHash: `ph-${r7UserId}`,
        phoneMasked: '138****0000',
        passwordHash: hashPassword(userPassword),
        status: 'ACTIVE',
      },
    });
    await prisma.withTenant(DEMO_IDS.companyAlpha, async (tx) => {
      await tx.companyMember.create({
        data: {
          id: r7MemberId,
          companyId: DEMO_IDS.companyAlpha,
          userId: r7UserId,
          displayName: '测试-勿用 R7',
          userNumber: `ARR7${stamp}`.slice(0, 20),
          departmentId: DEMO_IDS.deptAlphaPudong,
          storeId,
          positionId: pos.json.data.id,
          employmentStatus: 'ACTIVE',
        },
      });
    });
    const login = await req('POST', '/api/v1/auth/login', {
      body: { account: r7Username, password: userPassword, companyId: DEMO_IDS.companyAlpha },
    });
    const denied = await req('GET', '/api/v1/finance/arrears-records', { token: login.json.data.tokens.accessToken });
    expect(denied.status).toBe(403);
  });
});

import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AUTH_CODES, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { DEMO_IDS as ids } from '@mengine/database/scripts/seed-demo';
import { addMoney, encryptPii, hashPassword, hmacBlindIndex, maskPhone, REDACTED_MONEY, subMoney } from '@mengine/domain-rules';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { WorkbenchService } from '../src/modules/operations/workbench.service';

type Cards = Awaited<ReturnType<WorkbenchService['getOverview']>>['financeAnalytics'];
type Bill = { id: string; version: number };
type Flow = Bill & { serialNumber: string };
const prefix = `测试-勿用-${randomUUID().slice(0, 8)}-389-`;
const finance = '/api/v1/finance';
const date = new Date('2032-01-01T12:00:00Z');
const phone = () => `138${randomInt(10000000, 100000000)}`;
const companyId = ids.companyAlpha, storeId = ids.storePudong;

describe('工作台房东分期增量 HTTP', () => {
  let app: NestFastifyApplication, db: TenantPrismaService, admin: string;
  const adminSessions: string[] = [];
  const users: string[] = [], positions: string[] = [], houses: string[] = [];
  const transferStoreId = randomUUID();
  let movedHousingId: string | undefined;
  const sites = [
    { companyId, storeId, housingId: '', contracts: [] as string[], keys: [] as string[] },
    { companyId, storeId: ids.storeXuhui, housingId: ids.housingAlphaXuhui, contracts: [] as string[], keys: [] as string[] },
    { companyId: ids.companyBeta, storeId: ids.storeNanshan, housingId: ids.housingBetaWhole, contracts: [] as string[], keys: [] as string[] },
  ];
  async function request<T>(actor: string, method: 'POST' | 'GET' | 'PUT', url: string, body?: object, status = 200, key = randomUUID()) {
    const res = await app.inject({ method, url, headers: { ...(actor && { authorization: `Bearer ${actor}` }),
      'idempotency-key': key, ...(body && { 'content-type': 'application/json' }) }, payload: body && JSON.stringify(body) });
    expect(res.statusCode, `${method} ${url}`).toBe(status);
    return res.json().data as T;
  }
  async function login(account: string, company: string) {
    const data = await request<{ tokens: { accessToken: string } }>('', 'POST', '/api/v1/auth/login',
      { account, companyId: company, password: process.env.E2E_SEED_PASSWORD });
    return data.tokens.accessToken;
  }
  const select = (actor: string, store: string) => request(actor, 'PUT', '/api/v1/auth/work-context', { mode: 'STORE', storeId: store });
  const cards = async (actor: string) => (await request<{ financeAnalytics: Cards }>(actor, 'GET', '/api/v1/workbench/overview')).financeAnalytics;
  async function check(actor: string, base: Cards, amount: string, count: number) {
    const { flowStats, profitStats } = await cards(actor);
    expect(flowStats).toEqual({ totalCount: base.flowStats.totalCount + count, incomeAmount: base.flowStats.incomeAmount,
      payoutAmount: addMoney(base.flowStats.payoutAmount, amount), netFlowAmount: subMoney(base.flowStats.netFlowAmount, amount) });
    expect(profitStats).toEqual({ totalIncome: base.profitStats.totalIncome, totalExpense: addMoney(base.profitStats.totalExpense, amount),
      netProfit: subMoney(base.profitStats.netProfit, amount) });
  }
  async function employee(visible: boolean) {
    const label = `${prefix}${visible ? '有权' : '无权'}`, account = `${label}@example.invalid`, number = phone();
    const user = await db.runtime.userAccount.create({ data: { username: account, realName: label,
      passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!), phoneHash: hmacBlindIndex(number),
      phoneEncrypted: encryptPii(number), phoneMasked: maskPhone(number) } });
    users.push(user.id);
    const position = await db.withTenant(companyId, async tx => {
      const role = await tx.positionRole.create({ data: { companyId, roleCode: label, roleName: label, dataRange: 'GROUP',
        corePermissions: buildDefaultPositionCorePermissions(true) as unknown as Prisma.InputJsonValue,
        fieldMaskingConfig: { viewHouseJoePrice: visible, viewLeasePrice: true, viewHouseDepositMoney: false },
        visibleRangePolicy: { create: { companyId, primaryScopeMode: 'ALL', canSeeStoreIds: [ids.storeXuhui] } } } });
      const perms = await tx.platformPermissionCatalog.findMany({
        where: { authCode: { in: [AUTH_CODES.FINANCE_BILL_VIEW, AUTH_CODES.FINANCE_FLOW_VIEW] } },
      });
      expect(perms).toHaveLength(2);
      await tx.positionPermission.createMany({ data: perms.map(p => ({ companyId, positionId: role.id, permissionId: p.id, authCode: p.authCode })) });
      await tx.companyMember.create({ data: { companyId, storeId, userId: user.id, positionId: role.id,
        groupId: ids.groupPudongA, userNumber: label, displayName: label } });
      return role.id;
    });
    positions.push(position);
    const actor = await login(account, companyId);
    await select(actor, storeId);
    expect(await request(actor, 'GET', '/api/v1/auth/me')).toMatchObject({ isSuperManager: false,
      groupId: ids.groupPudongA, dataRange: 'GROUP', fieldMaskingConfig: { viewHouseJoePrice: visible, viewHouseDepositMoney: false } });
    return actor;
  }
  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(TenantPrismaService);
    admin = await login('admin@demo.local', companyId);
    adminSessions.push(admin);
    expect(await request(admin, 'GET', '/api/v1/auth/me')).toMatchObject({ companyId, isSuperManager: true });
    await select(admin, storeId);
  });
  async function register(label: string, groupId: string) {
    const name = prefix + label;
    const house = await request<{ id: string; landlordContractId: string }>(admin, 'POST', '/api/v1/housings/register', {
      storeId, groupId, communityId: ids.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
      houseCode: name, doorNumber: name, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
      landlordName: name, landlordPhone: phone(), hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31',
      joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
    }, 201);
    houses.push(house.id);
    for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN'] as const) {
      const pending = await db.withTenant(companyId, tx => tx.approvalInstance.findMany({ where: { companyId,
        bizEntityId: house.landlordContractId, auditStatus: 'PENDING', bizScene: scene } }));
      for (const p of pending) await request(admin, 'POST', `/api/v1/approvals/${p.id}/decision`, { decision: 'APPROVE', version: p.version });
    }
    const rows = await request<(Bill & { contractId: string; billTerm: string })[]>(admin, 'GET', `${finance}/bills?keyword=${encodeURIComponent(name)}`);
    const matches = rows.filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
    expect(matches).toHaveLength(1);
    return { ...matches[0], housingId: house.id };
  }
  const head = async (bill: Bill, paid: string, debt: string) => {
    const detail = await request<Bill>(admin, 'GET', `${finance}/bills/${bill.id}`);
    expect(detail).toMatchObject({ receivableAmount: '100.00', realAmount: paid, debtAmount: debt, items: [] });
    return detail;
  };
  function pay(bill: Bill, amount: string, site = sites[0], actor = admin) {
    const key = randomUUID();
    site.keys.push(key);
    return request<Flow>(actor, 'POST', `${finance}/bills/${bill.id}/settle`, { version: bill.version, tradeAmount: amount,
      transactionAt: date.toISOString(), paymentMethodCode: 'cash', evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'] }, 200, key);
  }
  const reverse = (f: Flow) => request(admin, 'POST', `${finance}/flows/${f.id}/reverse`, { version: f.version, reverseReason: `${prefix}冲回` });

  // 异地对照借用种子房源，只创建独立合同和分期，不消耗房间配额。付款仍走真实 HTTP。
  async function localStage(site: typeof sites[number]) {
    const { companyId, storeId, housingId } = site;
    const name = `${prefix}对照`, number = phone();
    const result = await db.withTenant(companyId, async tx => {
      const contract = await tx.contractTreaty.create({ data: { companyId, storeId, housingId, contractNo: name,
        rentType: 'LANDLORD_PAYABLE', businessType: 'WHOLE', contractType: 'PAPER_ARCHIVE', contractStatus: 'ACTIVE',
        propertyAddressSnapshot: name, houseCodeSnapshot: name, counterpartyNameSnapshot: name,
        counterpartyPhoneEncrypted: encryptPii(number), counterpartyPhoneHash: hmacBlindIndex(number), counterpartyPhoneMasked: maskPhone(number),
        rentPrice: '100.00', contractStart: date, contractEnd: new Date('2032-01-31') } });
      const bill = await tx.financeBill.create({ data: { companyId, storeId, housingId, contractId: contract.id, billCode: name,
        sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD', counterpartyName: name,
        billTerm: '第1期', tradeDate: date, receivableAmount: '100.00', debtAmount: '100.00' } });
      await tx.contractRentStage.create({ data: { companyId, contractId: contract.id, generatedBillId: bill.id, payCount: 1,
        startDate: date, dueDate: date, endDate: contract.contractEnd, stageAmount: '100.00' } });
      return bill;
    });
    site.contracts.push(result.contractId!);
    return result;
  }
  it('两张新单逐步核账；同组金额权、同店他组、切店与另一企业分别对照自身基线', async () => {
    const scoped = await employee(true), masked = await employee(false);
    await select(scoped, ids.storeXuhui);
    const otherBase = await cards(scoped);
    await select(scoped, storeId);
    const [allBase, scopeBase, maskedBase] = await Promise.all([cards(admin), cards(scoped), cards(masked)]);
    async function both(amount: string, count: number) {
      await check(admin, allBase, amount, count);
      await check(scoped, scopeBase, amount, count);
    }
    const a = await register('甲', ids.groupPudongA), b = await register('乙', ids.groupPudongA);
    await head(a, '0.00', '100.00');
    await head(b, '0.00', '100.00');
    await both('0.00', 0);
    const first = await pay(a, '20.00');
    await head(a, '20.00', '80.00');
    expect(await db.withTenant(companyId, tx => tx.financeFlowRecord.findUniqueOrThrow({
      where: { id: first.id }, select: { auditorMemberId: true, reviewerMemberId: true, cashierMemberId: true,
        finalAuditorMemberId: true, _count: { select: { allocations: true } } },
    }))).toEqual({ auditorMemberId: null, reviewerMemberId: null, cashierMemberId: null, finalAuditorMemberId: null,
      _count: { allocations: 0 } });
    await both('20.00', 1);
    for (const [actor, amount] of [[scoped, '20.00'], [masked, REDACTED_MONEY]]) {
      expect(await request(actor, 'GET', `${finance}/bills/${a.id}`)).toMatchObject({ id: a.id, realAmount: REDACTED_MONEY });
      expect(await request(actor, 'GET', `${finance}/flows?keyword=${encodeURIComponent(first.serialNumber)}`))
        .toMatchObject([{ id: first.id, tradeAmount: amount }]);
    }
    expect(await cards(masked)).toMatchObject({
      flowStats: { totalCount: maskedBase.flowStats.totalCount + 1, incomeAmount: maskedBase.flowStats.incomeAmount,
        payoutAmount: REDACTED_MONEY, netFlowAmount: REDACTED_MONEY },
      profitStats: { totalIncome: maskedBase.profitStats.totalIncome, totalExpense: REDACTED_MONEY, netProfit: REDACTED_MONEY },
    });
    await reverse(first);
    await head(a, '0.00', '100.00');
    await both('0.00', 0);
    await pay(b, '20.00');
    const partial = await head(b, '20.00', '80.00');
    await both('20.00', 1);
    const last = await pay(partial, '80.00');
    await head(b, '100.00', '0.00');
    await both('100.00', 2);
    await reverse(last);
    await head(b, '20.00', '80.00');
    await both('20.00', 1);
    await pay(await register('他组', ids.groupPudongB), '20.00');
    await check(admin, allBase, '40.00', 2);
    await check(scoped, scopeBase, '20.00', 1);
    await select(scoped, ids.storeXuhui);
    await check(scoped, otherBase, '0.00', 0);
    await select(scoped, storeId);
    await request(admin, 'PUT', '/api/v1/auth/work-context', { mode: 'COMPANY' });
    const companyBase = await cards(admin);
    await select(admin, ids.storeXuhui);
    const xuhuiBase = await cards(admin);
    await pay(await localStage(sites[1]), '20.00', sites[1]);
    await check(admin, xuhuiBase, '20.00', 1);
    await select(admin, storeId);
    await check(admin, allBase, '40.00', 2);
    await check(scoped, scopeBase, '20.00', 1);
    await request(admin, 'PUT', '/api/v1/auth/work-context', { mode: 'COMPANY' });
    await check(admin, companyBase, '20.00', 1);
    const beta = await login('admin@demo.local', ids.companyBeta);
    adminSessions.push(beta);
    await select(beta, ids.storeNanshan);
    const betaBase = await cards(beta);
    await pay(await localStage(sites[2]), '20.00', sites[2], beta);
    await check(beta, betaBase, '20.00', 1);
    await check(admin, companyBase, '20.00', 1);
    await check(scoped, scopeBase, '20.00', 1);
  });
  it('真实部分付款后转店：原店、全公司各保留 20.00 和一笔，转入店及错误关联不增加', async () => {
    await db.withTenant(companyId, tx => tx.storeFront.create({ data: {
      id: transferStoreId, companyId, cityId: ids.cityShanghai, storeCode: `${prefix}乙`, storeName: `${prefix}转入店`,
      houseCodePrefix: '测试-勿用-乙',
    } }));
    const company = () => request(admin, 'PUT', '/api/v1/auth/work-context', { mode: 'COMPANY' });
    await company();
    const companyBase = await cards(admin);
    await select(admin, transferStoreId);
    const targetBase = await cards(admin);
    await select(admin, storeId);
    const originalBase = await cards(admin);
    const bill = await register('转店', ids.groupPudongA);
    movedHousingId = bill.housingId;
    await head(bill, '0.00', '100.00');
    const first = await pay(bill, '20.00');
    await head(bill, '20.00', '80.00');
    await check(admin, originalBase, '20.00', 1);
    expect(await request(admin, 'POST', '/api/v1/housings/transfer-store', {
      transferType: 1, businessType: 'WHOLE', beforeStoreId: storeId, afterStoreId: transferStoreId, housingIds: [bill.housingId],
    })).toMatchObject({ transferredHousingCount: 1 });
    await db.withTenant(companyId, async tx => {
      expect(await tx.financeBill.findUniqueOrThrow({ where: { id: bill.id } })).toMatchObject({ storeId: transferStoreId, billStatus: 'PARTIAL' });
      expect(await tx.financeFlowRecord.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ storeId, isReversed: false });
    });
    async function checkViews() {
      await select(admin, storeId);
      await check(admin, originalBase, '20.00', 1);
      await select(admin, transferStoreId);
      await check(admin, targetBase, '0.00', 0);
      await company();
      await check(admin, companyBase, '20.00', 1);
    }
    await checkViews();
    // 同店同额的另一笔流错指确实迁走的原单，但原单的核销记录只指向 first。
    const key = randomUUID();
    sites[0].keys.push(key);
    await db.withTenant(companyId, async tx => {
      const wrong = await tx.financeFlowRecord.create({ data: { companyId, storeId, idempotencyKey: key,
        serialNumber: `${prefix}错指`, tradeDirection: 'PAYABLE', paymentMethodCode: 'cash', tradeAmount: '20.00', transactionAt: date } });
      await tx.financialAuditLog.create({ data: { companyId, entityType: 'FinanceFlowRecord', entityId: wrong.id,
        actionCode: 'LANDLORD_STAGE_SETTLED', deltaAmount: '20.00', afterState: { billId: bill.id, tradeDirection: 'PAYABLE' } } });
    });
    await checkViews();
  });
  afterAll(async () => {
    try {
      if (!db) return;
      for (const site of sites) await db.withTenant(site.companyId, async tx => {
        const scope = { companyId: site.companyId, storeId: site.storeId };
        const originals = await tx.financeFlowRecord.findMany({ where: { ...scope, idempotencyKey: { in: site.keys } } });
        const children = await tx.financeFlowRecord.findMany({ where: { ...scope, reversedFromFlowId: { in: originals.map(f => f.id) } } });
        const flows = [...originals, ...children].map(f => f.id);
        await tx.auditTodoAlert.deleteMany({ where: { companyId: scope.companyId, entityId: { in: flows }, alertType: 'FLOW_REVERSED' } });
        await tx.domainOutboxEvent.deleteMany({ where: { companyId: scope.companyId, aggregateId: { in: flows } } });
        await tx.financeFlowRecord.deleteMany({ where: { ...scope, id: { in: children.map(f => f.id) } } });
        await tx.financeFlowRecord.deleteMany({ where: { ...scope, id: { in: originals.map(f => f.id) } } });
        if (site === sites[0]) {
          if (movedHousingId) {
            // 公共清理只接收浦东的本轮房源；仅归位这一套夹具，再按 ID 清两店的合同和账单。
            await tx.housing.updateMany({ where: { companyId, storeId: transferStoreId, id: movedHousingId,
              houseCode: { startsWith: prefix }, doorNumber: { startsWith: prefix } }, data: { storeId } });
            await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateType: 'StoreFront', aggregateId: transferStoreId,
              eventType: 'housing.store_transferred', payload: { path: ['housingIds'], equals: [movedHousingId] } } });
          }
          const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
          expect(await cleanup(tx, { prefix, housingIds: houses })).toBeTruthy();
          await tx.storeFront.deleteMany({ where: { companyId, id: transferStoreId, storeCode: `${prefix}乙` } });
        } else {
          await tx.financeBill.deleteMany({ where: { ...scope, contractId: { in: site.contracts }, billCode: { startsWith: prefix } } });
          await tx.contractTreaty.deleteMany({ where: { ...scope, id: { in: site.contracts }, contractNo: { startsWith: prefix } } });
        }
      });
      await db.withTenant(companyId, async tx => {
        await tx.companyMember.deleteMany({ where: { companyId, userId: { in: users } } });
        await tx.positionRole.deleteMany({ where: { companyId, id: { in: positions } } });
      });
      await db.runtime.userAccount.deleteMany({ where: { id: { in: users } } });
    } finally {
      try {
        for (const actor of adminSessions) {
          const res = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { authorization: `Bearer ${actor}` } });
          expect(res.statusCode).toBe(204);
        }
      } finally { await app?.close(); }
    }
  });
});

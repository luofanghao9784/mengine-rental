import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AUTH_CODES, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS as ids } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone, REDACTED_MONEY } from '@mengine/domain-rules';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

type Bill = { id: string; version: number };
type Flow = Bill & { serialNumber: string };
type MoneyRow = [Flow, number | string, number | string];
const prefix = `测试-勿用-${randomUUID().slice(0, 8)}-388-`;
const companyId = ids.companyAlpha, storeId = ids.storePudong;
const finance = '/api/v1/finance', billView = AUTH_CODES.FINANCE_BILL_VIEW, flowView = AUTH_CODES.FINANCE_FLOW_VIEW;
const day = '2032-01-01', transactionAt = `${day}T12:00:00Z`;
const phone = () => `138${randomInt(10000000, 100000000)}`;

describe('#388 分期流水汇总导出 HTTP', () => {
  let app: NestFastifyApplication, db: TenantPrismaService, admin: string;
  const users: string[] = [], positions: string[] = [], houses: string[] = [], sessions: string[] = [];
  const transferStoreId = randomUUID(), foreignId = randomUUID();
  const keys: string[] = [];
  let movedHousingId: string | undefined;

  async function request<T>(actor: string, method: 'GET' | 'PUT' | 'POST', url: string, body?: object, status = 200, key?: string) {
    const res = await app.inject({ method, url, headers: { ...(actor && { authorization: `Bearer ${actor}` }),
      ...(key && { 'idempotency-key': key }), ...(body && { 'content-type': 'application/json' }) }, payload: body && JSON.stringify(body) });
    expect(res.statusCode, `${method} ${url}`).toBe(status);
    return res.json().data as T;
  }
  async function login(account: string, company: string = companyId) {
    const data = await request<{ tokens: { accessToken: string } }>('', 'POST', '/api/v1/auth/login',
      { account, companyId: company, password: process.env.E2E_SEED_PASSWORD });
    sessions.push(data.tokens.accessToken);
    return data.tokens.accessToken;
  }
  const selectStore = (actor: string, store: string) => request(actor, 'PUT', '/api/v1/auth/work-context', { mode: 'STORE', storeId: store });
  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(TenantPrismaService);
    admin = await login('admin@demo.local');
    await selectStore(admin, storeId);
  });

  async function employee(label: string, codes: string[], deposit = true, dataRange: 'GROUP' | 'STORE' = 'GROUP') {
    const name = prefix + label, account = `${name}@example.invalid`, number = phone();
    const user = await db.runtime.userAccount.create({ data: { realName: name, username: account,
      passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!), phoneHash: hmacBlindIndex(number),
      phoneEncrypted: encryptPii(number), phoneMasked: maskPhone(number) } });
    users.push(user.id);
    const fieldMaskingConfig = { viewHouseJoePrice: true, viewHouseDepositMoney: deposit };
    const position = await db.withTenant(companyId, async tx => {
      const role = await tx.positionRole.create({ data: { companyId, roleName: name, roleCode: name, dataRange, fieldMaskingConfig,
        corePermissions: buildDefaultPositionCorePermissions(true) as unknown as Prisma.InputJsonValue,
        visibleRangePolicy: { create: { companyId, primaryScopeMode: 'ALL', canSeeStoreIds: [ids.storeXuhui] } } } });
      const perms = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: codes } } });
      expect(perms).toHaveLength(codes.length);
      await tx.positionPermission.createMany({ data: perms.map(p => ({ companyId, positionId: role.id, permissionId: p.id, authCode: p.authCode })) });
      await tx.companyMember.create({ data: { companyId, storeId, groupId: ids.groupPudongA, userId: user.id,
        positionId: role.id, userNumber: name, displayName: name } });
      return role.id;
    });
    positions.push(position);
    const actor = await login(account);
    const me = await request<{ memberId: string; authCodes: string[] }>(actor, 'GET', '/api/v1/auth/me');
    expect(me).toMatchObject({ companyId, storeId, groupId: ids.groupPudongA, isSuperManager: false, dataRange,
      fieldMaskingConfig, workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId } });
    expect(me.authCodes.slice().sort()).toEqual([...codes].sort());
    return { actor, memberId: me.memberId };
  }

  async function register(label: string, groupId: string) {
    const name = prefix + label;
    const house = await request<{ id: string; landlordContractId: string }>(admin, 'POST', '/api/v1/housings/register', {
      storeId, groupId, communityId: ids.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
      houseCode: name, doorNumber: name, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
      landlordName: name, landlordPhone: phone(), hostingStartTime: day, hostingEndTime: '2032-01-31',
      joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
    }, 201);
    houses.push(house.id);
    for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN'] as const) {
      const pending = await db.withTenant(companyId, tx => tx.approvalInstance.findMany({ where: { companyId,
        bizEntityId: house.landlordContractId, auditStatus: 'PENDING', bizScene: scene } }));
      for (const p of pending) await request(admin, 'POST', `/api/v1/approvals/${p.id}/decision`, { decision: 'APPROVE', version: p.version });
    }
    const list = await request<(Bill & { contractId: string; billTerm: string })[]>(admin, 'GET', `${finance}/bills?keyword=${encodeURIComponent(name)}`);
    const stages = list.filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
    expect(stages).toHaveLength(1);
    return { ...stages[0], housingId: house.id };
  }
  async function head(bill: Bill, paid: string, debt: string, active: Flow[]) {
    const detail = await request<Bill & { flows: Flow[] }>(admin, 'GET', `${finance}/bills/${bill.id}`);
    expect(detail).toMatchObject({ receivableAmount: '100.00', realAmount: paid, debtAmount: debt, items: [] });
    expect(detail.flows.map(f => f.id).sort()).toEqual(active.map(f => f.id).sort());
    return detail;
  }
  function pay(bill: Bill, amount: string) {
    const key = randomUUID();
    keys.push(key);
    return request<Flow>(admin, 'POST', `${finance}/bills/${bill.id}/settle`, { version: bill.version, tradeAmount: amount,
      transactionAt, paymentMethodCode: 'cash', evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'] }, 200, key);
  }
  const reverse = (flow: Flow) => request<Flow>(admin, 'POST', `${finance}/flows/${flow.id}/reverse`, {
    version: flow.version, reverseReason: `${prefix}核账冲回`,
  }, 200, randomUUID());
  function ordinary(label: string, auditorMemberId?: string) {
    const key = randomUUID();
    keys.push(key);
    return db.withTenant(companyId, tx => tx.financeFlowRecord.create({ data: { companyId, storeId, idempotencyKey: key, auditorMemberId,
      serialNumber: prefix + label, tradeDirection: 'PAYABLE', tradeAmount: '20.00', paymentMethodCode: 'cash', transactionAt } }));
  }
  async function download(actor: string, filters: Record<string, string>) {
    const params = new URLSearchParams({ viewMode: 'summary', ...filters });
    const res = await app.inject({ method: 'GET', url: `${finance}/flows/export?${params}`, headers: { authorization: `Bearer ${actor}` } });
    expect(res.statusCode).toBe(200);
    const sheet = XLSX.read(res.rawPayload).Sheets['第1页'];
    expect(XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 })[0])
      .toEqual(expect.arrayContaining(['财务流水号', '应收付金额', '实付金额', '实收金额']));
    return XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet);
  }
  function checkRows(rows: Record<string, unknown>[], expected: MoneyRow[]) {
    expect(rows.map(r => r['财务流水号']).sort()).toEqual(expected.map(([f]) => f.serialNumber).sort());
    for (const [f, due, paid] of expected) {
      expect(rows.filter(r => r['财务流水号'] === f.serialNumber)).toMatchObject([
        { 财务流水号: f.serialNumber, 应收付金额: due, 实付金额: paid, 实收金额: '' },
      ]);
    }
  }
  async function bySerial(actor: string, f: Flow, expected: MoneyRow[], filters: Record<string, string> = {}) {
    checkRows(await download(actor, { ...filters, keyword: f.serialNumber }), expected);
  }

  it('同号只差账单查看权：详情 403／200，汇总均 200；逐笔核首付、续付和两次冲回', async () => {
    const scoped = await employee('看账单', [flowView, billView]), limited = await employee('只看流水', [flowView]);
    const masked = await employee('缺首期字段', [flowView, billView], false), denied = await employee('无流水权', [billView]);
    const a = await register('本组', ids.groupPudongA), b = await register('他组', ids.groupPudongB);
    const normal = { natureCode: 'NORMAL' }, history = { natureCode: 'REVERSAL' };
    await head(a, '0.00', '100.00', []);
    const before = await download(scoped.actor, { ...normal, startDate: day, endDate: day });
    let first = await pay(a, '20.00');
    expect(before.map(row => row['财务流水号'])).not.toContain(first.serialNumber);
    const partial = await head(a, '20.00', '80.00', [first]);
    const detail = `${finance}/bills/${a.id}`;
    await request(limited.actor, 'GET', detail, undefined, 403);
    expect(await request(scoped.actor, 'GET', detail)).toMatchObject({ id: a.id, receivableAmount: '100.00' });
    await bySerial(limited.actor, first, [[first, REDACTED_MONEY, 20]]);
    await bySerial(scoped.actor, first, [[first, 100, 20]]);
    await bySerial(masked.actor, first, [[first, REDACTED_MONEY, 20]]);
    await bySerial(scoped.actor, first, [[first, 20, 20]], { viewMode: 'items' });
    await request(denied.actor, 'GET', `${finance}/flows/export?viewMode=summary&keyword=${first.serialNumber}`, undefined, 403);
    const plain = await ordinary('无证普通流', limited.memberId);
    await bySerial(limited.actor, plain, [[plain, 20, 20]]);
    const pair = await download(limited.actor, { startDate: day, endDate: day });
    checkRows(pair.filter(r => r['财务流水号'] === first.serialNumber || r['财务流水号'] === plain.serialNumber),
      [[first, REDACTED_MONEY, 20], [plain, 20, 20]]);
    const other = await pay(b, '20.00');
    await head(b, '20.00', '80.00', [other]);
    await bySerial(admin, other, [[other, 100, 20]]);
    await bySerial(scoped.actor, other, []);
    await selectStore(scoped.actor, ids.storeXuhui);
    await bySerial(scoped.actor, first, []);
    await selectStore(scoped.actor, storeId);

    for (const stage of ['AUDIT', 'REVIEW', 'CASHIER']) {
      first = await request<Flow>(admin, 'POST', `${finance}/flows/${first.id}/audit-transition`, {
        stage, decision: 'APPROVED', version: first.version,
      });
    }
    await bySerial(scoped.actor, first, [[first, 100, 20]], { ...normal, cashierStatus: 'APPROVED' });
    const last = await pay(partial, '80.00');
    await head(a, '100.00', '0.00', [first, last]);
    await bySerial(scoped.actor, first, [[first, 100, 20]], normal);
    await bySerial(scoped.actor, last, [[last, 100, 80]], normal);
    const lastChild = await reverse(last);
    await head(a, '20.00', '80.00', [first]);
    await bySerial(scoped.actor, first, [[first, 100, 20]], normal);
    await bySerial(admin, last, [], normal);
    // 搜原号会同时命中冲正号；按两次回包各自的完整号检查历史。
    await bySerial(admin, last, [[last, 80, 80], [lastChild, 80, 80]], history);
    const firstChild = await reverse(first);
    await head(a, '0.00', '100.00', []);
    await bySerial(admin, first, [], normal);
    await bySerial(admin, last, [], normal);
    await bySerial(admin, first, [[first, 20, 20], [firstChild, 20, 20]], history);
    await bySerial(admin, last, [[last, 80, 80], [lastChild, 80, 80]], history);
  });

  it('部分付款迁出后甲店整店财务仍有行；与同额普通流及乙企业独有号对照', async () => {
    const { actor } = await employee('整店', [flowView, billView], true, 'STORE');
    await db.withTenant(companyId, tx => tx.storeFront.create({ data: { id: transferStoreId, companyId,
      cityId: ids.cityShanghai, storeCode: `${prefix}乙`, storeName: `${prefix}迁入店`, houseCodePrefix: '测试-勿用-乙' } }));
    const bill = await register('迁出', ids.groupPudongA);
    movedHousingId = bill.housingId;
    const moved = await pay(bill, '20.00'), plain = await ordinary('同额对照');
    await head(bill, '20.00', '80.00', [moved]);
    await bySerial(actor, moved, [[moved, 100, 20]]);
    expect(await request(admin, 'POST', '/api/v1/housings/transfer-store', {
      transferType: 1, businessType: 'WHOLE', beforeStoreId: storeId, afterStoreId: transferStoreId, housingIds: [movedHousingId],
    })).toMatchObject({ transferredHousingCount: 1 });
    expect(await db.withTenant(companyId, tx => tx.financeBill.findUniqueOrThrow({ where: { id: bill.id } })))
      .toMatchObject({ storeId: transferStoreId, billStatus: 'PARTIAL' });
    await bySerial(actor, moved, [[moved, REDACTED_MONEY, 20]]);
    await bySerial(actor, plain, [[plain, 20, 20]]);
    const pair = await download(actor, { startDate: day, endDate: day });
    checkRows(pair.filter(r => r['财务流水号'] === moved.serialNumber || r['财务流水号'] === plain.serialNumber),
      [[moved, REDACTED_MONEY, 20], [plain, 20, 20]]);

    const beta = await login('admin@demo.local', ids.companyBeta);
    await selectStore(beta, ids.storeNanshan);
    const foreign = await db.withTenant(ids.companyBeta, tx => tx.financeFlowRecord.create({ data: { id: foreignId,
      companyId: ids.companyBeta, storeId: ids.storeNanshan, serialNumber: `${prefix}乙企业独有`, tradeDirection: 'PAYABLE',
      tradeAmount: '20.00', transactionAt, paymentMethodCode: 'cash' } }));
    await bySerial(beta, foreign, [[foreign, 20, 20]]);
    await bySerial(actor, foreign, []);
    await request(admin, 'PUT', '/api/v1/auth/work-context', { mode: 'COMPANY' });
    await bySerial(admin, foreign, []);
  });

  afterAll(async () => {
    try {
      if (!db) return;
      for (const actor of sessions) {
        const res = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { authorization: `Bearer ${actor}` } });
        expect(res.statusCode).toBe(204);
      }
    } finally {
      try {
        if (db) {
          await db.withTenant(companyId, async tx => {
            const originals = await tx.financeFlowRecord.findMany({ where: { companyId, storeId, idempotencyKey: { in: keys } }, select: { id: true } });
            const parents = originals.map(f => f.id);
            const children = await tx.financeFlowRecord.findMany({ where: { companyId, storeId, reversedFromFlowId: { in: parents } }, select: { id: true } });
            const childIds = children.map(f => f.id), flows = [...parents, ...childIds];
            await tx.auditTodoAlert.deleteMany({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: { in: flows }, alertType: 'FLOW_REVERSED' } });
            await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: { in: flows } } });
            await tx.financeFlowRecord.deleteMany({ where: { companyId, storeId, id: { in: childIds } } });
            await tx.financeFlowRecord.deleteMany({ where: { companyId, storeId, id: { in: parents } } });
            if (movedHousingId) {
              await tx.housing.updateMany({ where: { companyId, storeId: transferStoreId, id: movedHousingId,
                houseCode: { startsWith: prefix }, doorNumber: { startsWith: prefix } }, data: { storeId } });
              await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateType: 'StoreFront', aggregateId: transferStoreId,
                eventType: 'housing.store_transferred', payload: { path: ['housingIds'], equals: [movedHousingId] } } });
            }
            const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
            expect(await cleanup(tx, { prefix, housingIds: houses })).toBeTruthy();
            await tx.storeFront.deleteMany({ where: { companyId, id: transferStoreId, storeCode: `${prefix}乙` } });
          });
          await db.withTenant(ids.companyBeta, tx => tx.financeFlowRecord.deleteMany({ where: { companyId: ids.companyBeta,
            storeId: ids.storeNanshan, id: foreignId, serialNumber: `${prefix}乙企业独有` } }));
          await db.withTenant(companyId, async tx => {
            await tx.companyMember.deleteMany({ where: { companyId, userId: { in: users } } });
            await tx.positionRole.deleteMany({ where: { companyId, id: { in: positions } } });
          });
          await db.runtime.userAccount.deleteMany({ where: { id: { in: users } } });
        }
      } finally { await app?.close(); }
    }
  });
});

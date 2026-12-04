import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
const companyId = DEMO_IDS.companyAlpha;
const storeId = DEMO_IDS.storePudong;
const prefix = `测试-勿用-${randomUUID().replaceAll('-', '').slice(0, 16)}-`;
const start = '2026-12-01';
const end = '2026-12-31';
const endpoint = '/api/v1/finance/bills';
const gate = { companyId, scopeId: companyId, scopeType: 'COMPANY', ruleDomain: 'AUDIT_GATE', ruleKey: 'contract_gates' } as const;
const policyId = randomUUID();
const housingIds: string[] = [];
let originalGates: Prisma.JsonValue;
let app: NestFastifyApplication;
let db: TenantPrismaService;
let token: string;
let rentSubject: string;
let managementSubject: string;

type Row = {
  id: string; level2Code: string; amount: string; realAmount: string; couponMoney: string; earnestMoney: string;
  discountMoney: string; rentFreeMoney: string; remark: string | null;
};
type Detail = { id: string; contractId: string | null; version: number; billStatus: string; items: Row[]; receivableAmount: string; realAmount: string; debtAmount: string };
async function request(method: 'POST' | 'PATCH' | 'GET' | 'PUT', url: string, body?: object) {
  return app.inject({
    method, url, headers: { authorization: `Bearer ${token ?? ''}`, 'idempotency-key': randomUUID(), 'content-type': 'application/json' },
    payload: body && JSON.stringify(body),
  });
}
async function data<T>(method: Parameters<typeof request>[0], url: string, status: number, body?: object) {
  const response = await request(method, url, body);
  expect(response.statusCode, `${method} ${url}: ${response.json().error?.code ?? ''}`).toBe(status);
  return response.json().data as T;
}
function detail(id: string) { return data<Detail>('GET', `${endpoint}/${id}`, 200); }
function inTx<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) { return db.withTenant(companyId, work); }

beforeAll(async () => {
  app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  db = app.get(TenantPrismaService);
  const login = await data<{ tokens: { accessToken: string } }>('POST', '/api/v1/auth/login', 200,
    { companyId, account: 'admin@demo.local', password: process.env.E2E_SEED_PASSWORD });
  token = login.tokens.accessToken;
  await data('PUT', '/api/v1/auth/work-context', 200, { mode: 'STORE', storeId });
  await inTx(async (tx) => {
    const where = { companyId_scopeType_scopeId_ruleDomain_ruleKey: gate };
    originalGates = (await tx.businessRuleConfig.findUniqueOrThrow({ where })).rulePayload;
    await tx.businessRuleConfig.update({ where, data: { rulePayload: {
      ...originalGates as Prisma.JsonObject, tenantsBefore: false, tenantsAfter: false, housingBefore: false, earnestRegister: false, earnestRefund: false,
    } } });
    await tx.businessRuleConfig.create({ data: { ...gate, id: policyId, ruleDomain: 'FINANCE_POLICY', ruleKey: prefix, rulePayload: { noUpdateMoney: false } } });
    rentSubject = (await tx.feeSubject.findFirstOrThrow({ where: { subjectCode: 'rent', groupCode: '121' } })).id;
    managementSubject = (await tx.feeSubject.findFirstOrThrow({ where: { subjectCode: 'tenant_mgmt', isActive: true, tradeDirection: 'RECEIVABLE' } })).id;
  });
});
afterAll(async () => {
  try {
    if (db && originalGates !== undefined) await inTx(async (tx) => {
      await tx.businessRuleConfig.deleteMany({ where: { companyId, id: policyId } });
      await tx.businessRuleConfig.update({ where: { companyId_scopeType_scopeId_ruleDomain_ruleKey: gate },
        data: { rulePayload: originalGates as Prisma.InputJsonValue } });
    });
  } finally {
    try {
      if (db) {
        const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
        expect(await inTx((tx) => cleanup(tx, { prefix, housingIds }))).toBeTruthy();
      }
    } finally { await app?.close(); }
  }
});

async function room(landlord = false) {
  const name = `${prefix}${housingIds.length}`;
  const base = { storeId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', houseCode: name,
    doorNumber: name, roomCount: 1, defaultPricingAmount: '100.00' };
  const url = '/api/v1/housings';
  const housing = landlord
    ? await data<{ id: string }>('POST', `${url}/register`, 201, {
      ...base, trustType: 'LEASED_FROM_LANDLORD', landlordNature: 'PERSONAL', landlordName: `${name}房东`,
      landlordPhone: '13800000320', hostingStartTime: start, hostingEndTime: end, joePrice: '100.00', depositMoney: '20.00', paymentMethod: 1,
    })
    : await data<{ id: string }>('POST', url, 201, base);
  housingIds.push(housing.id);
  const r = await inTx((tx) => tx.room.findFirstOrThrow({ where: { housingId: housing.id } }));
  return { housingId: housing.id, roomId: r.id };
}
async function tenant(r: Awaited<ReturnType<typeof room>>, price: string, extra = {}, sign = true) {
  const contract = await data<{ id: string }>('POST', '/api/v1/contracts/register-tenant', 201, {
    ...r, rentType: 'TENANT_RECEIVABLE', businessType: 'WHOLE', tenantNature: 'PERSONAL', name: `${prefix}租客`,
    phone: '13900000320', leaseStarttime: start, leaseEndtime: end, leasePrice: price, depositMoney: '0.00',
    paymentMethod: 1, beforePostpone: 'ADVANCE', advanceDay: 15, ...extra,
  });
  if (sign) await data('POST', `/api/v1/contracts/${contract.id}/sign`, 200, {
    signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.invalid/测试-勿用-320.pdf'],
  });
  const stage = await inTx((tx) => tx.contractRentStage.findFirstOrThrow({ where: { companyId, contractId: contract.id, payCount: 1 } }));
  return detail(stage.generatedBillId!);
}
async function manual(amount: string, coupon = '0.00', second = false) {
  const r = await room();
  const item = { feeSubjectId: rentSubject, amount, couponMoney: coupon, itemTradeDate: start, costBearingParty: 'TENANT', remark: `${prefix}说明` };
  const result = await data<{ id: string }>('POST', endpoint, 201, {
    ...r, storeId, tradeDate: start, tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT', counterpartyName: `${prefix}收费对象`,
    sourceType: 'MANUAL_ENTRY', items: second ? [item, { ...item, feeSubjectId: managementSubject, amount: '80.00' }] : [item],
  });
  return detail(result.id);
}
async function collect(bill: Detail, amount: string) {
  await data('POST', `${endpoint}/${bill.id}/settle`, 200, { version: bill.version, tradeAmount: amount, paymentMethodCode: 'cash',
    evidencePictureUrls: [], transactionAt: `${start}T12:00:00.000Z` });
  return detail(bill.id);
}
function effects(id: string) {
  return inTx(async (tx) => {
    const where = { companyId, entityId: id, entityType: 'FinanceBill' };
    return {
      audits: await tx.financialAuditLog.findMany({ where: { ...where, actionCode: 'BILL_AMOUNT_MODIFIED' }, orderBy: { createdAt: 'asc' } }),
      todos: await tx.auditTodoAlert.findMany({ where: { ...where, alertType: 'BILL_AMOUNT_MODIFIED' }, orderBy: { createdAt: 'asc' } }),
      allocations: await tx.financeFlowAllocation.findMany({ where: { billId: id }, orderBy: { id: 'asc' }, include: { flow: true } }),
    };
  });
}
const cents = (amount: string) => Number(amount.replace('.', ''));
function amounts(bill: Detail, head: string, paid: string, debt: string) {
  expect([bill.receivableAmount, bill.realAmount, bill.debtAmount]).toEqual([head, paid, debt]);
}
function rowBalances(bill: Detail, alreadyNet: boolean) {
  const balances = bill.items.map((r) => {
    const discounts = [r.couponMoney, r.earnestMoney, r.discountMoney, r.rentFreeMoney].reduce((sum, v) => sum + cents(v), 0);
    const settlement = cents(r.amount) - (alreadyNet ? 0 : discounts);
    return [settlement, cents(r.realAmount), settlement - cents(r.realAmount)];
  });
  expect([0, 1, 2].map(i => balances.reduce((s, row) => s + row[i], 0)))
    .toEqual([bill.receivableAmount, bill.realAmount, bill.debtAmount].map(cents));
  return balances;
}
async function refuse(bill: Detail, next: string, message: string) {
  const before = await effects(bill.id);
  const response = await request('PATCH', `${endpoint}/${bill.id}`, { version: bill.version, receivableAmount: next, remark: `${prefix}拒绝` });
  expect(response.statusCode).toBe(409);
  expect(response.json().error).toMatchObject({ code: 'STATE_TRANSITION_INVALID', message });
  const sorted = (b: Detail) => ({ ...b, items: [...b.items].sort((a, c) => a.id.localeCompare(c.id)) });
  expect(sorted(await detail(bill.id))).toEqual(sorted(bill));
  expect(await effects(bill.id)).toEqual(before);
}
async function accept(bill: Detail, next: string, rowAmount: string | null, net = true) {
  const before = await effects(bill.id);
  const res = await data<Detail>('PATCH', `${endpoint}/${bill.id}`, 200, { version: bill.version, receivableAmount: next });
  const after = await detail(bill.id);
  expect([res.id, res.version, after.id, after.version]).toEqual([bill.id, bill.version + 1, bill.id, bill.version + 1]);
  amounts(after, next, bill.realAmount, ((cents(next) - cents(bill.realAmount)) / 100).toFixed(2));
  if (rowAmount === null) expect(after.items).toEqual([]);
  else {
    expect(bill.items).toHaveLength(1);
    expect(after.items).toEqual([{ ...bill.items[0], amount: rowAmount }]);
    rowBalances(after, net);
  }
  const side = await effects(bill.id);
  expect(side.allocations).toEqual(before.allocations);
  expect(side.audits.slice(0, -1)).toEqual(before.audits);
  expect(side.audits.at(-1)?.deltaAmount?.toFixed(2)).toBe(((cents(next) - cents(bill.receivableAmount)) / 100).toFixed(2));
  expect(side.todos.slice(0, -1)).toEqual(before.todos);
  expect(side.todos.at(-1)?.amountInvolved?.toFixed(2)).toBe(next);
  return after;
}
const deposit = (amount: string) => ({ otherDeposits: [{ costName: `${prefix}其他押金`, costMethod: 1, costMoney: amount }] });
const excess = '降幅超过首行可扣待收，请先按费用项分别核对、调整';
const mismatch = '账单明细与原账不一致，无法降价';
it('登记未收的首期混单，3100→10 整笔拒绝', async () => {
  const bill = await tenant(await room(), '3000.00', { ...deposit('80.00'), otherFees: [{ costName: '物管费', costMethod: 1, costMoney: '20.00' }] });
  amounts(bill, '3100.00', '0.00', '3100.00');
  expect(bill.items.map(i => [i.level2Code, i.amount, i.realAmount]).sort()).toEqual([
    ['rent', '3000.00', '0.00'], ['deposit', '80.00', '0.00'], ['tenant_mgmt', '20.00', '0.00'],
  ].sort());
  rowBalances(bill, true);
  await refuse(bill, '10.00', excess);
});
it('已净的合同券旧账：不能再扣券把 40 当作 30', async () => {
  const bill = await tenant(await room(), '100.00', { ...deposit('20.00'), couponAmount: '10.00' });
  amounts(bill, '110.00', '0.00', '110.00');
  const rent = bill.items.find(i => i.level2Code === 'rent')!;
  expect([rent.amount, rent.couponMoney]).toEqual(['90.00', '10.00']);
  await inTx(async (tx) => {
    await tx.financeBill.update({ where: { id: bill.id }, data: { receivableAmount: '30', debtAmount: '30' } });
    await tx.financeBillItem.update({ where: { id: rent.id }, data: { amount: '20' } });
  });
  const old = await detail(bill.id);
  expect(old.items.map(i => i.amount)).toEqual(['20.00', '20.00']);
  await refuse(old, '29.00', mismatch);
});
it.each([true, false])('合法初始券：合同已净=%s，保留原行和券', async (net) => {
  const bill = net ? await tenant(await room(), '100.00', { couponAmount: '10.00' }) : await manual('100.00', '10.00');
  amounts(bill, '90.00', '0.00', '90.00');
  expect(bill.items[0]).toMatchObject({ amount: net ? '90.00' : '100.00', couponMoney: '10.00' });
  await accept(bill, '89.00', net ? '89.00' : '99.00', net);
});
it('在租房间添加欠费，批准现金券后两次改价均不再扣券', async () => {
  const r = await room();
  await tenant(r, '100.00');
  const manualRent = await data<{ id: string }>('POST', `${endpoint}/room-arrears`, 201, { ...r, storeId, tradeDate: start,
    items: [{ feeSubjectId: rentSubject, amount: '100.00', costBearingParty: 'TENANT' }] });
  const approval = await data<{ approvalId: string }>('POST', `/api/v1/rooms/${r.roomId}/coupons`, 200, {
    billId: manualRent.id, couponName: `${prefix}十元券`, couponType: 'CASH', amount: '10.00',
  });
  await data('POST', `/api/v1/approvals/${approval.approvalId}/decision`, 200, { version: 1, decision: 'APPROVE' });
  const bill = await detail(manualRent.id);
  amounts(bill, '90.00', '0.00', '90.00');
  expect(bill.items[0]).toMatchObject({ amount: '90.00', couponMoney: '10.00' });
  const changed = await accept(bill, '89.00', '89.00');
  await accept(changed, '88.00', '88.00');
});
it.each([false, true])('定金抵租 300：原单部分收款=%s', async (partial) => {
  const r = await room();
  const { billId } = await data<{ billId: string }>('POST', `/api/v1/rooms/${r.roomId}/register-deposit`, 200, {
    counterpartyName: `${prefix}定金客`, counterpartyPhone: '13800000320', depositAmount: '1000.00', expectedMoveInDate: start,
  });
  if (partial) await collect(await detail(billId), '200.00');
  const rent = await tenant(r, '300.00', { applyEarnestDeduction: true }, false);
  expect(rent.items[0].earnestMoney).toBe('300.00');
  if (partial) {
    const bill = await detail(billId);
    amounts(bill, '1000.00', '200.00', '800.00');
    amounts(await accept(bill, '300.00', '300.00'), '300.00', '200.00', '100.00');
  } else {
    await data('POST', `/api/v1/rooms/${r.roomId}/refund-deposit`, 200, { earnestBillId: billId, refundAmount: '700.00', reason: `${prefix}退余款` });
    const bill = await detail(billId);
    amounts(bill, '300.00', '0.00', '300.00');
    expect(bill.items[0]).toMatchObject({ amount: '300.00', realAmount: '0.00' });
    await refuse(bill, '0.00', '调整后定金不能低于已抵租金额');
  }
  expect((await detail(rent.id)).items).toEqual(rent.items);
});
it('单独破坏头待收，不能通过降价把欠额调高', async () => {
  const bill = await collect(await manual('100.00'), '20.00');
  expect(rowBalances(bill, true)).toEqual([[10000, 2000, 8000]]);
  await inTx(tx => tx.financeBill.update({ where: { id: bill.id }, data: { debtAmount: '30' } }));
  const old = await detail(bill.id);
  amounts(old, '100.00', '20.00', '30.00');
  await refuse(old, '90.00', mismatch);
});

it('同房合同明确抵乙 300：甲降到 299.99 成功，乙同降整笔拒绝', async () => {
  const r = await room();
  const { billId: bId } = await data<{ billId: string }>('POST', `/api/v1/rooms/${r.roomId}/register-deposit`, 200, {
    counterpartyName: `${prefix}乙`, counterpartyPhone: '13800000347', depositAmount: '1000.00', expectedMoveInDate: start,
  });
  const rent = await tenant(r, '300.00', { applyEarnestDeduction: true }, false);
  expect(rent.items).toEqual([expect.objectContaining({ level2Code: 'rent', earnestMoney: '300.00' })]);
  const { createHistoryBill } = await import(path.resolve(__dirname, '../../../tests/post-deploy/earnest-history.fixture.mjs'));
  const { aId } = await inTx<{ aId: string }>(tx => createHistoryBill(tx, { prefix, housingIds, ...r, bId, contractId: rent.contractId }));
  const a = await detail(aId);
  const b = await detail(bId);
  for (const original of [a, b]) {
    amounts(original, '1000.00', '0.00', '1000.00');
    expect(rowBalances(original, true)).toEqual([[100000, 0, 100000]]);
  }
  const bEffects = await effects(bId);
  await accept(a, '299.99', '299.99');
  await refuse(b, '299.99', '调整后定金不能低于已抵租金额');
  expect(await effects(bId)).toEqual(bEffects);
  expect((await detail(rent.id)).items).toEqual(rent.items);
});
it('部分收款的混单 180→90 不能侵占首行已收；普通单行可降至实收', async () => {
  const mixed = await collect(await manual('100.00', '0.00', true), '90.00');
  expect(rowBalances(mixed, true).sort()).toEqual([[10000, 9000, 1000], [8000, 0, 8000]].sort());
  await refuse(mixed, '90.00', excess);
  const paid = await collect(await manual('100.00'), '20.00');
  expect((await accept(paid, '20.00', '20.00')).billStatus).toBe('SETTLED');
  const before = await effects(paid.id);
  const stale = await request('PATCH', `${endpoint}/${paid.id}`, { version: paid.version, receivableAmount: '19.99' });
  expect(stale.statusCode).toBe(409);
  expect(stale.json().error.code).toBe('VERSION_CONFLICT');
  expect(await effects(paid.id)).toEqual(before);
});

it('降价预读后收款先提交：旧版本写回回滚，收款行和分摊保留', async () => {
  const bill = await manual('100.00');
  let ready!: () => void;
  let resume!: () => void;
  const writing = new Promise<void>(resolve => { ready = resolve; });
  const released = new Promise<void>(resolve => { resume = resolve; });
  const run = db.withTenant.bind(db);
  const spy = vi.spyOn(db, 'withTenant').mockImplementation((id, work, opts) => run(id, tx => {
    const items = new Proxy(tx.financeBillItem, {
      get(target, key, receiver) {
        if (key !== 'update') return Reflect.get(target, key, receiver);
        return async (args: Prisma.FinanceBillItemUpdateArgs) => {
          if (args.where.id === bill.items[0].id && args.data.amount === '90.00') {
            ready();
            await released;
          }
          return target.update(args);
        };
      },
    });
    return work(new Proxy(tx, {
      get(target, key, receiver) { return key === 'financeBillItem' ? items : Reflect.get(target, key, receiver); },
    }));
  }, opts));
  const patch = request('PATCH', `${endpoint}/${bill.id}`, { version: bill.version, receivableAmount: '90.00' });
  try {
    await Promise.race([writing, patch.then(() => { throw new Error('降价没有到达写行边界'); })]);
    const winner = await collect(bill, '30.00');
    amounts(winner, '100.00', '30.00', '70.00');
    expect(winner.items).toEqual([{ ...bill.items[0], realAmount: '30.00' }]);
    expect(winner.version).toBe(bill.version + 1);
    const side = await effects(bill.id);
    expect(side.allocations.map(a => a.allocatedAmount.toFixed(2))).toEqual(['30.00']);
    resume();
    const response = await patch;
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('VERSION_CONFLICT');
    expect(await detail(bill.id)).toEqual(winner);
    expect(await effects(bill.id)).toEqual(side);
  } finally {
    resume();
    spy.mockRestore();
    await patch;
  }
});
it.each(['登记', '重算', '降至已付', '低于已付', '缺押金行'])('房东分期或独立押金：%s', async (kind) => {
  const { housingId } = await room(true);
  if (kind === '重算') {
    const landlord = await data<{ version: number }>('GET', `/api/v1/housings/${housingId}/landlord-detail`, 200);
    await data('PUT', `/api/v1/housings/${housingId}/landlord`, 200, { version: landlord.version, needRemakeBill: true, paymentMethod: 1 });
  }
  const bill = await inTx(tx => tx.financeBill.findFirstOrThrow({
    where: { housingId, companyId, deletedAt: null, billStatus: { not: 'CANCELLED' }, billTerm: kind === '缺押金行' ? '押金' : '第1期' },
  }));
  if (kind === '缺押金行') {
    expect((await detail(bill.id)).items).toHaveLength(1);
    await inTx(tx => tx.financeBillItem.deleteMany({ where: { billId: bill.id } }));
    await refuse(await detail(bill.id), '19.99', '无法核实无明细分期账单，不能降价');
    return;
  }
  const stage = () => inTx(tx => tx.contractRentStage.findFirstOrThrow({ where: { companyId, contractId: bill.contractId!, generatedBillId: bill.id, payCount: 1 } }));
  const originalStage = await stage();
  const unpaid = await detail(bill.id);
  expect(unpaid.items).toEqual([]);
  amounts(unpaid, '100.00', '0.00', '100.00');
  if (kind === '登记' || kind === '重算') await accept(unpaid, '99.99', null);
  else {
    await inTx(tx => tx.financeBill.update({ where: { id: bill.id }, data: { realAmount: '20', debtAmount: '80', billStatus: 'PARTIAL' } }));
    const paid = await detail(bill.id);
    if (kind === '降至已付') expect((await accept(paid, '20.00', null)).billStatus).toBe('SETTLED');
    else await refuse(paid, '19.99', '调整后金额不能为负数或低于已核销金额');
  }
  expect(await stage()).toEqual(originalStage);
});

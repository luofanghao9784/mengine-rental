import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import type { TenantContext } from '../src/common/tenant.context';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { FinanceService } from '../src/modules/finance/finance.service';
import { applyEarnestRefundAccountingInTx } from '../src/modules/property/earnest-deposit.helper';

const companyId = DEMO_IDS.companyAlpha;
const storeId = DEMO_IDS.storePudong;
const prefix = `测试-勿用-${randomUUID().replaceAll('-', '').slice(0, 16)}-`;
const voucher = { companyId, entityType: 'FinanceFlowRecord', actionCode: 'LANDLORD_STAGE_SETTLED' };
const bills = '/api/v1/finance/bills';
const flows = '/api/v1/finance/flows';
const transactionAt = '2032-01-01T12:00:00.000Z';
const reason = `${prefix}逐笔冲回`;

// 也能在没有 PG 的工作树上运行。走公开批付入口，观察付款事务实际写入的凭据。
describe('无库核销回归', () => {
  it.each(['第1期', '押金', '差一分'])('%s：只为账实相符的原分期记余款 80.00', async kind => {
    const id = randomUUID();
    const flowId = randomUUID();
    const bill = {
      id, companyId, storeId, items: [], sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE',
      counterpartyType: 'LANDLORD', contractId: randomUUID(), contract: { rentType: 'LANDLORD_PAYABLE' },
      billTerm: kind === '押金' ? kind : '第1期', billStatus: 'PARTIAL', version: 2,
      receivableAmount: new Prisma.Decimal(100), realAmount: new Prisma.Decimal(20),
      debtAmount: new Prisma.Decimal(kind === '差一分' ? '79.99' : '80.00'),
    };
    const tx = {
      $executeRaw: vi.fn(), contractRentStage: { findFirst: async () => ({ payCount: 1 }) },
      financialAuditLog: { create: vi.fn() }, financeBill: { findMany: async () => [bill], updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      financeFlowRecord: { findFirst: async () => null, create: async () => ({ id: flowId }) },
    };
    const service = new FinanceService({ withTenant: (_: string, work: (t: typeof tx) => unknown) => work(tx) } as unknown as TenantPrismaService);
    const result = service.batchSettleBills({ companyId, isSuperManager: true } as TenantContext, randomUUID(),
      { billIds: [id], transactionAt, paymentMethodCode: 'cash' });
    if (kind !== '第1期') {
      await expect(result).rejects.toMatchObject({ errorCode: 'STATE_TRANSITION_INVALID' });
      expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
      expect(tx.financialAuditLog.create).not.toHaveBeenCalled();
      return;
    }
    expect(await result).toEqual({ generatedFlowIds: [flowId], settledCount: 1 });
    expect(tx.financialAuditLog.create).toHaveBeenCalledTimes(1);
    expect(tx.financialAuditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      ...voucher, entityId: flowId, deltaAmount: '80.00', afterState: { billId: id, tradeDirection: 'PAYABLE' },
    }) });
  });
  it('两笔有效付款的账头只扣后笔 80，重放同一冲正', async () => {
    const id = randomUUID(), key = randomUUID();
    const money = (v: number) => new Prisma.Decimal(v);
    const bill = { id, companyId, storeId, contractId: randomUUID(), sourceType: 'CONTRACT_CYCLE', billTerm: '第1期',
      counterpartyType: 'LANDLORD', tradeDirection: 'PAYABLE', contract: { rentType: 'LANDLORD_PAYABLE' },
      items: [], receivableAmount: money(100), realAmount: money(100), debtAmount: money(0), billStatus: 'SETTLED', version: 3 };
    const originals = [20, 80].map(n => ({ id: randomUUID(), companyId, storeId, version: 1, natureCode: 'NORMAL',
      isReversed: false, reversedFromFlowId: null, tradeDirection: 'PAYABLE', tradeAmount: money(n), companyServiceFee: money(0),
      tenantServiceFee: money(0), payeeServiceFee: money(0), transactionAt: new Date(), remarkTenantName: null,
      serialNumber: `${prefix}${n}`, allocations: [], _count: { allocations: 0 } }));
    const last = originals[1];
    const logs = originals.map(f => ({ entityId: f.id, afterState: { billId: id, tradeDirection: 'PAYABLE' }, deltaAmount: f.tradeAmount }));
    let reversal: object | null = null;
    const tx = {
      $executeRaw: vi.fn(), contractRentStage: { findFirst: async () => ({ payCount: 1 }) },
      financialAuditLog: { findMany: async ({ where }: { where: { entityId?: { in: string[] } | string } }) =>
        logs.filter(l => !where.entityId || (typeof where.entityId === 'string' ? where.entityId === l.entityId : where.entityId.in.includes(l.entityId))),
      create: vi.fn() },
      financeFlowRecord: {
        findFirst: async ({ where }: { where: { idempotencyKey?: string } }) => where.idempotencyKey ? reversal : last,
        findMany: async () => originals, update: vi.fn(),
        create: vi.fn(async () => (reversal = { ...last, id: randomUUID(), natureCode: 'REVERSAL', reversedFromFlowId: last.id })),
      },
      financeBill: { findFirst: async () => bill, findMany: async () => [bill], update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      companyMember: { findFirst: async () => null }, auditTodoAlert: { create: vi.fn() }, domainOutboxEvent: { create: vi.fn() },
    };
    const service = new FinanceService({ withTenant: (_: string, work: (t: typeof tx) => unknown) => work(tx) } as unknown as TenantPrismaService);
    const reverse = () => service.reverseFlow({ companyId, isSuperManager: true } as TenantContext, last.id, key, { version: 1, reverseReason: reason });
    const result = await reverse();
    expect(result.reversedFromFlowId).toBe(last.id);
    expect((await reverse()).id).toBe(result.id);
    expect(tx.financeFlowRecord.create).toHaveBeenCalledTimes(1);
    expect([...tx.financeBill.update.mock.calls, ...tx.financeBill.updateMany.mock.calls]).toEqual([[expect.objectContaining({
      where: expect.objectContaining({ id }), data: expect.objectContaining({ realAmount: '20.00', debtAmount: '80.00', billStatus: 'PARTIAL' }),
    })]]);
  });
  it.each(['单付', '批付'])('%s：待付少一分，即使导致超限或零余款也报账证冲突', async kind => {
    const id = randomUUID();
    const bill = { id, companyId, storeId, tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE', counterpartyType: 'LANDLORD',
      items: [], billTerm: '第1期', contract: { rentType: 'LANDLORD_PAYABLE' }, contractId: randomUUID(), version: 1, billStatus: 'PARTIAL',
      receivableAmount: new Prisma.Decimal(100), realAmount: new Prisma.Decimal('99.99'), debtAmount: new Prisma.Decimal(0) };
    const tx = {
      $executeRaw: vi.fn(), financeBill: { findFirst: async () => bill, findMany: async () => [bill], updateMany: vi.fn() },
      businessRuleConfig: { findMany: async () => [] }, financeFlowRecord: { findFirst: async () => null, create: vi.fn() },
    };
    const service = new FinanceService({ withTenant: (_: string, work: (t: typeof tx) => unknown) => work(tx) } as unknown as TenantPrismaService);
    const tenant = { companyId, isSuperManager: true } as TenantContext;
    const input = { transactionAt, paymentMethodCode: 'cash' };
    const result = kind === '单付'
      ? service.settleBill(tenant, id, randomUUID(), { ...input, version: 1, tradeAmount: '0.01', evidencePictureUrls: [] })
      : service.batchSettleBills(tenant, randomUUID(), { ...input, billIds: [id] });
    await expect(result).rejects.toMatchObject({ errorCode: 'STATE_TRANSITION_INVALID' });
    expect(tx.financeFlowRecord.create).not.toHaveBeenCalled();
    expect(tx.financeBill.updateMany).not.toHaveBeenCalled();
  });
});

type Bill = { id: string; billCode: string; version: number; billStatus: string; billTerm: string;
  receivableAmount: string; realAmount: string; debtAmount: string; contractId: string;
  items: { id: string; level2Code: string; realAmount: string; subjectName: string }[] };
type Flow = { id: string; version: number; tradeAmount: string; serialNumber: string; isReversed: boolean;
  linkedBills: { billId: string; billCode: string }[] };

describe('无明细房东分期逐笔核销与红冲 HTTP', () => {
  let app: NestFastifyApplication;
  let db: TenantPrismaService;
  let token: string;
  const housingIds: string[] = [];
  const paymentKeys: string[] = [];
  function inTx<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) { return db.withTenant(companyId, work); }
  async function request<T>(method: 'POST' | 'PUT' | 'GET', url: string, status: number, body?: object, key: string = randomUUID()) {
    const res = await app.inject({
      method, url, headers: { ...(token && { authorization: `Bearer ${token}` }), 'idempotency-key': key,
        ...(body && { 'content-type': 'application/json' }) }, payload: body && JSON.stringify(body),
    });
    expect(res.statusCode, `${method} ${url}: ${res.json().error?.code ?? ''}`).toBe(status);
    if (status === 409) expect(res.json().error.code).toBe('STATE_TRANSITION_INVALID');
    return res.json().data as T;
  }
  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(TenantPrismaService);
    const login = await request<{ tokens: { accessToken: string } }>('POST', '/api/v1/auth/login', 200,
      { account: 'admin@demo.local', companyId, password: process.env.E2E_SEED_PASSWORD });
    token = login.tokens.accessToken;
    await request('PUT', '/api/v1/auth/work-context', 200, { mode: 'STORE', storeId });
  });
  afterAll(async () => {
    try {
      if (db) {
        const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
        await inTx(async tx => {
          const originals = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: { in: paymentKeys } }, select: { id: true } });
          const ids = originals.map(f => f.id);
          const reversals = { companyId, reversedFromFlowId: { in: ids } };
          const children = await tx.financeFlowRecord.findMany({ where: reversals, select: { id: true } });
          await tx.auditTodoAlert.deleteMany({ where: { companyId, entityId: { in: ids }, alertType: 'FLOW_REVERSED' } });
          await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateId: { in: [...ids, ...children.map(f => f.id)] } } });
          await tx.financeFlowRecord.deleteMany({ where: reversals });
          await tx.financeFlowAllocation.deleteMany({ where: { companyId, flowId: { in: ids } } });
          await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: ids } } });
          expect(await cleanup(tx, { prefix, housingIds })).toBeTruthy();
        });
      }
    } finally { await app?.close(); }
  });
  const detail = (id: string) => request<Bill>('GET', `${bills}/${id}`, 200);
  async function register(price = '100.00') {
    const label = `${prefix}${housingIds.length}`;
    const house = await request<{ id: string; landlordContractId: string; rooms: { id: string }[] }>('POST', '/api/v1/housings/register', 201, {
      storeId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
      houseCode: label, doorNumber: label, roomCount: 1, defaultPricingAmount: price, landlordNature: 'PERSONAL',
      landlordName: `${label}房东`, landlordPhone: `138${randomInt(10_000_000, 100_000_000)}`,
      hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31', joePrice: price, depositMoney: '100.00', paymentMethod: 1,
    });
    housingIds.push(house.id);
    const approvals = await inTx(tx => tx.approvalInstance.findMany({ where: { companyId, bizEntityId: house.landlordContractId, auditStatus: 'PENDING' } }));
    for (const a of approvals) await request('POST', `/api/v1/approvals/${a.id}/decision`, 200, { decision: 'APPROVE', version: a.version });
    async function find(term: string) {
      const rows = await request<Bill[]>('GET', `${bills}?keyword=${encodeURIComponent(label)}&tradeDirection=PAYABLE`, 200);
      const match = rows.filter(b => b.contractId === house.landlordContractId && b.billTerm === term && b.billStatus !== 'CANCELLED');
      expect(match).toHaveLength(1);
      return detail(match[0].id);
    }
    return { house, find, stage: await find('第1期') };
  }
  function pay(b: Bill, amount: string, key: string = randomUUID(), status = 200, method = 'cash') {
    paymentKeys.push(key);
    return request<Flow>('POST', `${bills}/${b.id}/settle`, status, { tradeAmount: amount, version: b.version,
      paymentMethodCode: method, transactionAt, evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'] }, key);
  }
  function batch(bs: Bill[], key: string = randomUUID(), status = 200) {
    paymentKeys.push(...bs.map(b => `${key}:${b.id}`));
    return request<{ generatedFlowIds: string[]; settledCount: number }>('POST', `${bills}/batch-settle`, status,
      { billIds: bs.map(b => b.id), paymentMethodCode: 'cash', transactionAt }, key);
  }
  function reverse(f: Pick<Flow, 'id' | 'version'>, key: string = randomUUID(), status = 200) {
    return request<Flow>('POST', `${flows}/${f.id}/reverse`, status, { version: f.version, reverseReason: reason }, key);
  }
  async function head(b: Bill, paid: string, debt: string, state: string) {
    expect(await detail(b.id)).toMatchObject({ billCode: b.billCode, receivableAmount: '100.00',
      realAmount: paid, debtAmount: debt, billStatus: state, items: [] });
    expect(await inTx(tx => tx.financeFlowAllocation.count({ where: { companyId, billId: b.id } }))).toBe(0);
  }
  async function list(b: Bill, paid: string, receivedWithoutFlow = false) {
    const rows = await request<Bill[]>('GET', `${bills}?keyword=${b.billCode}`, 200);
    expect(rows).toEqual([expect.objectContaining({ id: b.id, billCode: b.billCode, realAmount: paid, receivedWithoutFlow })]);
  }
  async function checkVoucher(b: Bill, flowId: string, amount: string) {
    const logs = await inTx(tx => tx.financialAuditLog.findMany({ where: { ...voucher, entityId: flowId } }));
    expect(logs.map(l => [l.afterState, l.deltaAmount?.toFixed(2)])).toEqual([[{ billId: b.id, tradeDirection: 'PAYABLE' }, amount]]);
  }
  function effects(b: Bill, flowId: string) {
    return inTx(async tx => ({
      bill: await tx.financeBill.findUniqueOrThrow({ where: { id: b.id }, include: { items: true, flowAllocations: true } }),
      original: await tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId } }),
      reversals: await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: flowId } }),
      audits: await tx.financialAuditLog.count({ where: { companyId, entityId: flowId, actionCode: 'FLOW_REVERSED' } }),
      todos: await tx.auditTodoAlert.count({ where: { companyId, entityId: flowId, alertType: 'FLOW_REVERSED' } }),
      events: await tx.domainOutboxEvent.findMany({ where: { companyId, aggregateId: flowId, eventType: 'flow.reversed' } }),
    }));
  }
  it.each([['20.00', '80.00'], ['0.01', '99.99']])('单付 %s，同键仍是同一原流，红冲精确归零', async (amount, debt) => {
    const { stage: b } = await register();
    await head(b, '0.00', '100.00', 'PENDING');
    const key = randomUUID();
    const f = await pay(b, amount, key);
    expect((await pay(b, amount, key)).id).toBe(f.id);
    await head(b, amount, debt, 'PARTIAL');
    await checkVoucher(b, f.id, amount);
    const rev = await reverse(f);
    await head(b, '0.00', '100.00', 'PENDING');
    expect((await effects(b, f.id)).events.map(e => e.payload)).toEqual([{ reversalFlowId: rev.id, affectedBillIds: [b.id] }]);
    // 模拟随后不生成流水的账头实付，已冲原流的历史凭据不能让列表显示有流。
    await inTx(tx => tx.financeBill.update({ where: { id: b.id }, data: { realAmount: amount, debtAmount: debt, billStatus: 'PARTIAL' } }));
    await list(b, amount, true);
  });
  async function unposted(ids: string[]) {
    const rows = await request<Flow[]>('GET', `${flows}?cashierStatus=PENDING&natureCode=NORMAL&startDate=2032-01-01&endDate=2032-01-01&pageSize=100`, 200);
    const found = rows.filter(f => ids.includes(f.id));
    expect(found).toHaveLength(ids.length);
    return found;
  }
  it('同批两张等额单按完整单号选流，只重开重算后的指定新单', async () => {
    const { house, stage: old, find } = await register('90.00');
    const landlord = await request<{ version: number }>('GET', `/api/v1/housings/${house.id}/landlord-detail`, 200);
    await request('PUT', `/api/v1/housings/${house.id}/landlord`, 200, { version: landlord.version, joePrice: '100.00', needRemakeBill: true });
    const a = await find('第1期'), b = (await register()).stage;
    expect(a.id).not.toBe(old.id);
    const cancelled = await detail(old.id);
    expect(cancelled.billStatus).toBe('CANCELLED');
    const key = randomUUID();
    const paid = await batch([a, b], key);
    expect(paid.settledCount).toBe(2);
    expect((await batch([a, b], key)).generatedFlowIds.sort()).toEqual([...paid.generatedFlowIds].sort());
    const found = await unposted(paid.generatedFlowIds);
    for (const bill of [a, b]) {
      await head(bill, '100.00', '0.00', 'SETTLED');
      const flow = found.find(f => f.linkedBills.length === 1 && f.linkedBills[0].billCode === bill.billCode);
      expect(flow?.tradeAmount).toBe('100.00');
      expect(flow?.linkedBills).toEqual([{ billId: bill.id, billCode: bill.billCode }]);
      await checkVoucher(bill, flow!.id, '100.00');
    }
    const other = await effects(b, found.find(f => f.linkedBills[0].billCode === b.billCode)!.id);
    await reverse(found.find(f => f.linkedBills[0].billCode === a.billCode)!);
    await head(a, '0.00', '100.00', 'PENDING');
    expect(await effects(b, other.original.id)).toEqual(other);
    expect(await detail(old.id)).toEqual(cancelled);
  });
  it('单付 20、批付 80，只冲后笔；红冲同键重放、换键拒绝均不再写账', async () => {
    const { stage: b } = await register();
    const f = await pay(b, '20.00');
    await head(b, '20.00', '80.00', 'PARTIAL');
    await list(b, '20.00');
    const first = (await effects(b, f.id)).original;
    const { generatedFlowIds } = await batch([b]);
    expect(generatedFlowIds).toHaveLength(1);
    await head(b, '100.00', '0.00', 'SETTLED');
    await list(b, '100.00');
    const [last] = await unposted(generatedFlowIds);
    expect(last.linkedBills.map(l => l.billCode)).toEqual([b.billCode]);
    expect(last.tradeAmount).toBe('80.00');
    await checkVoucher(b, f.id, '20.00');
    await checkVoucher(b, last.id, '80.00');
    const key = randomUUID();
    const rev = await reverse(last, key);
    await head(b, '20.00', '80.00', 'PARTIAL');
    await list(b, '20.00');
    const after = await effects(b, last.id);
    expect(after).toMatchObject({ todos: 1, audits: 1, original: { isReversed: true },
      reversals: [{ id: rev.id }], events: [{ payload: { affectedBillIds: [b.id], reversalFlowId: rev.id } }] });
    expect((await reverse(last, key)).id).toBe(rev.id);
    await reverse(after.original, randomUUID(), 409);
    expect(await effects(b, last.id)).toEqual(after);
    expect((await effects(b, f.id)).original).toEqual(first);
  });
  it.each(['重复凭据', '凭据与分摊并存', '待付少一分', '已付多一分'])('%s：409 且整笔无副作用', async kind => {
    const { stage, find } = await register();
    const b = kind === '凭据与分摊并存' ? await find('押金') : stage;
    const f = await pay(b, '20.00');
    await inTx(async tx => {
      if (kind.endsWith('一分')) {
        await tx.financeBill.update({ where: { id: b.id }, data: { debtAmount: '79.99', ...(kind === '已付多一分' && { realAmount: '20.01' }) } });
      } else {
        await tx.financialAuditLog.create({ data: { ...voucher, entityId: f.id, deltaAmount: '20.00', afterState: { billId: b.id, tradeDirection: 'PAYABLE' } } });
      }
    });
    const before = await effects(b, f.id);
    await reverse(f, randomUUID(), 409);
    expect(await effects(b, f.id)).toEqual(before);
  });
  it.each(['单付', '批付'])('缺行押金拒绝%s：不写头、流或凭据', async kind => {
    const b = await (await register()).find('押金');
    expect(b.items.map(i => i.level2Code)).toEqual(['deposit']);
    await inTx(tx => tx.financeBillItem.delete({ where: { id: b.items[0].id } }));
    const before = await detail(b.id);
    const n = () => inTx(tx => tx.financialAuditLog.count({ where: { ...voucher, afterState: { path: ['billId'], equals: b.id } } }));
    expect(await n()).toBe(0);
    const key = randomUUID();
    if (kind === '单付') await pay(before, '20.00', key, 409);
    else await batch([before], key, 409);
    expect(await detail(b.id)).toEqual(before);
    expect(await inTx(tx => tx.financeFlowRecord.count({ where: { companyId, idempotencyKey: { in: [key, `${key}:${b.id}`] } } }))).toBe(0);
    expect(await n()).toBe(0);
  });
  it('完整房东押金仍走原分摊，无专用凭据', async () => {
    const b = await (await register()).find('押金');
    const f = await pay(b, '100.00');
    const paid = await effects(b, f.id);
    expect(paid.bill.flowAllocations.map(a => [a.billItemId, a.allocatedAmount.toFixed(2)])).toEqual([[b.items[0].id, '100.00']]);
    expect((await detail(b.id)).items.map(i => i.realAmount)).toEqual(['100.00']);
    expect(await inTx(tx => tx.financialAuditLog.count({ where: { ...voucher, entityId: f.id } }))).toBe(0);
    await reverse(f);
    expect(await detail(b.id)).toMatchObject({ realAmount: '0.00', debtAmount: '100.00', billStatus: 'PENDING', items: [{ realAmount: '0.00' }] });
  });
  it.each([false, true])('带明细定金线上收 100，按毛额冲回；已退款作废=%s', async cancelled => {
    const { house } = await register();
    const roomId = house.rooms[0].id;
    const feeSubjectId = await inTx(async tx => (await tx.feeSubject.findFirstOrThrow({ where: { companyId, subjectCode: 'deposit' } })).id);
    const b = await request<Bill>('POST', bills, 201, {
      storeId, housingId: house.id, roomId, tradeDirection: 'RECEIVABLE', sourceType: 'DEPOSIT_EARNEST',
      counterpartyType: 'TENANT', counterpartyName: `${prefix}定金客`, tradeDate: '2032-01-01',
      items: [{ feeSubjectId, amount: '100.00', itemTradeDate: '2032-01-01', costBearingParty: 'TENANT' }],
    });
    const f = await pay(await detail(b.id), '100.00', randomUUID(), 200, 'online_collect');
    expect(f).toMatchObject({ tradeAmount: '99.70', companyServiceFee: '0.30' });
    if (cancelled) {
      expect(await inTx(async tx => {
        const bill = await tx.financeBill.findUniqueOrThrow({ where: { id: b.id } });
        return applyEarnestRefundAccountingInTx(tx, roomId, bill, { receivableAmount: bill.receivableAmount,
          refundableAmount: bill.receivableAmount, usedAmount: new Prisma.Decimal(0) }, bill.receivableAmount);
      })).toBe('CANCELLED');
    }
    await reverse(f);
    const after = await detail(b.id);
    expect(after).toMatchObject({ realAmount: '0.00', debtAmount: cancelled ? '0.00' : '100.00', billStatus: cancelled ? 'CANCELLED' : 'PENDING' });
    expect(after.items.map(i => i.realAmount)).toEqual(['0.00', '0.00']);
    expect(after.items.filter(i => i.subjectName === '信息技术服务费（商户）')).toHaveLength(1);
    expect((await effects(b, f.id)).bill.isInvalid).toBe(cancelled);
  });
});

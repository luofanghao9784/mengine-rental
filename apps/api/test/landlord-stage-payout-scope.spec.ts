import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AUTH_CODES } from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { addMoney, encryptPii, hashPassword, hmacBlindIndex, maskPhone } from '@mengine/domain-rules';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong, groupId = DEMO_IDS.groupPudongA;
const prefix = `测试-勿用-${randomUUID().replaceAll('-', '').slice(0, 16)}-`;
const flows = '/api/v1/finance/flows', bills = '/api/v1/finance/bills';
type Flow = { id: string; serialNumber: string; version: number };
type Bill = { id: string; version: number; billTerm: string; contractId: string };
type Actor = { token: string; memberId: string };
type Order = { id: string; orderNo: string; financeFlowId: string; orderStatus: string };
type Summary = { totalCount: number; totalActualAmount: string };
const payouts = '/api/v1/finance/payouts';
const amounts = { shouldAmount: '20.00', platformFee: '0.00', channelFee: '0.00', finalNetAmount: '20.00' };
const view = [AUTH_CODES.FINANCE_FLOW_VIEW, AUTH_CODES.FINANCE_BILL_VIEW];

describe('无明细房东分期立即代付 HTTP', () => {
  let app: NestFastifyApplication, db: TenantPrismaService, admin: string;
  let writer: Actor, colleague: Actor, reader: Actor;
  const housingIds: string[] = [], keys: string[] = [], users: string[] = [], roles: string[] = [];
  const inTx = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => db.withTenant(companyId, fn);
  async function request<T>(token: string | null, method: 'GET' | 'PUT' | 'POST', url: string, status: number,
    body?: object, key: string = randomUUID(), code?: string) {
    const res = await app.inject({ method, url, payload: body, headers: {
      'idempotency-key': key, ...(token && { authorization: `Bearer ${token}` }),
    } });
    expect(res.statusCode, `${method} ${url}: ${res.json().error?.code ?? ''}`).toBe(status);
    if (code) expect(res.json().error.code).toBe(code);
    return res.json().data as T;
  }
  async function login(account: string, company: string = companyId) {
    const data = await request<{ tokens: { accessToken: string } }>(null, 'POST', '/api/v1/auth/login', 200,
      { account, companyId: company, password: process.env.E2E_SEED_PASSWORD });
    return data.tokens.accessToken;
  }
  async function employee(label: string, codes: string[]) {
    const name = `${prefix}${label}`, username = `${name}@example.invalid`, phone = `000${randomInt(10000000, 100000000)}`;
    const user = await db.runtime.userAccount.create({ data: { username, realName: name,
      passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!), phoneEncrypted: encryptPii(phone),
      phoneHash: hmacBlindIndex(phone), phoneMasked: maskPhone(phone) } });
    users.push(user.id);
    const member = await inTx(async tx => {
      const role = await tx.positionRole.create({ data: { companyId, roleCode: name, roleName: name, dataRange: 'GROUP',
        visibleRangePolicy: { create: { companyId, canSeeStoreIds: [DEMO_IDS.storeXuhui] } } } });
      roles.push(role.id);
      const permissions = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: codes } } });
      await tx.positionPermission.createMany({ data: permissions.map(p => ({
        companyId, positionId: role.id, permissionId: p.id, authCode: p.authCode,
      })) });
      return tx.companyMember.create({ data: { companyId, storeId, groupId, userId: user.id, positionId: role.id,
        userNumber: name, displayName: name } });
    });
    const token = await login(username);
    const me = await request<{ authCodes: string[] }>(token, 'GET', '/api/v1/auth/me', 200);
    expect(me).toMatchObject({ isSuperManager: false, memberId: member.id, groupId, dataRange: 'GROUP' });
    expect(me.authCodes.sort()).toEqual([...codes].sort());
    return { token, memberId: member.id };
  }
  const switchStore = (token: string, id: string) => request(token, 'PUT', '/api/v1/auth/work-context', 200, { mode: 'STORE', storeId: id });
  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(TenantPrismaService);
    admin = await login('admin@demo.local');
    await switchStore(admin, storeId);
    writer = await employee('代付', [...view, AUTH_CODES.FINANCE_PAYOUT_MANAGE, AUTH_CODES.FINANCE_BILL_SETTLE]);
    colleague = await employee('核销', [...view, AUTH_CODES.FINANCE_BILL_SETTLE]);
    reader = await employee('只读', view);
  });
  afterAll(async () => {
    try {
      if (db) {
        const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
        await inTx(async tx => {
          const original = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: { in: keys } }, select: { id: true } });
          const ids = original.map(f => f.id);
          const children = { companyId, reversedFromFlowId: { in: ids } };
          const all = [...ids, ...(await tx.financeFlowRecord.findMany({ where: children, select: { id: true } })).map(f => f.id)];
          await tx.entrustPayoutOrder.deleteMany({ where: { companyId, financeFlowId: { in: all }, payeeName: `${prefix}收款` } });
          await tx.auditTodoAlert.deleteMany({ where: { companyId, entityId: { in: all }, alertType: 'FLOW_REVERSED' } });
          await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateId: { in: all } } });
          await tx.financeFlowRecord.deleteMany({ where: children });
          await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: ids } } });
          expect(await cleanup(tx, { prefix, housingIds })).toBeTruthy();
          await tx.companyMember.deleteMany({ where: { companyId, userId: { in: users } } });
          await tx.positionRole.deleteMany({ where: { companyId, id: { in: roles } } });
        });
        await db.runtime.userAccount.deleteMany({ where: { id: { in: users } } });
      }
    } finally { await app?.close(); }
  });
  async function head(bill: Bill, flow?: Flow) {
    expect(await request(admin, 'GET', `${bills}/${bill.id}`, 200)).toMatchObject({ receivableAmount: '100.00',
      realAmount: flow ? '20.00' : '0.00', debtAmount: flow ? '80.00' : '100.00', billStatus: flow ? 'PARTIAL' : 'PENDING',
      items: [], flows: flow ? [{ id: flow.id, allocatedAmount: '-20.00', billItemId: null }] : [] });
  }
  async function prepare(otherGroup = false) {
    const label = `${prefix}${housingIds.length}`;
    const house = await request<{ id: string; landlordContractId: string }>(admin, 'POST', '/api/v1/housings/register', 201, {
      storeId, groupId: otherGroup ? DEMO_IDS.groupPudongB : groupId, communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD', houseCode: label, doorNumber: label, roomCount: 1,
      defaultPricingAmount: '100.00', landlordNature: 'PERSONAL', landlordName: `${label}房东`,
      landlordPhone: `138${randomInt(10000000, 100000000)}`, hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31',
      joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
    });
    housingIds.push(house.id);
    const approvals = await inTx(tx => tx.approvalInstance.findMany({ where: { companyId, bizEntityId: house.landlordContractId, auditStatus: 'PENDING' } }));
    for (const a of approvals) await request(admin, 'POST', `/api/v1/approvals/${a.id}/decision`, 200, { decision: 'APPROVE', version: a.version });
    const rows = await request<Bill[]>(admin, 'GET', `${bills}?keyword=${encodeURIComponent(label)}&tradeDirection=PAYABLE`, 200);
    const first = rows.filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
    expect(first).toHaveLength(1);
    const [bill] = first;
    await head(bill);
    // 他组房源由管理员登记，代付员只有临时的账单协助关系。
    const setHelper = (id: string | null) => inTx(tx => tx.financeBill.update({ where: { id: bill.id }, data: { helperMemberId: id } }));
    if (otherGroup) await setHelper(writer.memberId);
    const key = randomUUID();
    keys.push(key);
    const flow = await request<Flow>(otherGroup ? writer.token : colleague.token, 'POST', `${bills}/${bill.id}/settle`, 200, {
      tradeAmount: '20.00', version: bill.version, paymentMethodCode: 'cash', transactionAt: '2032-01-01T12:00:00Z',
      evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
    }, key);
    expect(await inTx(tx => tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flow.id },
      include: { _count: { select: { allocations: true } } } }))).toMatchObject({
      auditorMemberId: null, reviewerMemberId: null, cashierMemberId: null, finalAuditorMemberId: null, _count: { allocations: 0 },
    });
    expect(await inTx(tx => tx.financialAuditLog.count({ where: { companyId, entityId: flow.id, actionCode: 'LANDLORD_STAGE_SETTLED',
      actorMemberId: otherGroup ? writer.memberId : colleague.memberId } }))).toBe(1);
    await head(bill, flow);
    return { bill, flow, setHelper };
  }
  const lookup = (token: string, f: Flow) => request<Flow[]>(token, 'GET', `${flows}?cashierStatus=PENDING&keyword=${encodeURIComponent(f.serialNumber)}`, 200);
  const submit = (token: string, f: Flow, status: number, key: string = randomUUID(), store: string = storeId) =>
    request<Order>(token, 'POST', payouts, status, {
      financeFlowId: f.id, walletId: DEMO_IDS.walletAlpha, storeId: store, publicTag: 'PRIVATE_PERSON',
      shouldAmount: '20.00', platformFee: '0.00', channelFee: '0.00',
      payeeName: `${prefix}收款`, bankName: `${prefix}银行`, bankAccountNo: '0000000000000000',
    }, key);
  const list = (token: string) => request<Order[]>(token, 'GET', `${payouts}?pageSize=100`, 200);
  const summary = (token: string, successOnly: boolean) => request<Summary>(token, 'GET', `${payouts}/summary${successOnly ? '?successOnly=true' : ''}`, 200);
  const counts = (company: string = companyId) => db.withTenant(company, async tx => ({
    orders: await tx.entrustPayoutOrder.count(), audits: await tx.financialAuditLog.count({ where: { actionCode: 'ENTRUST_PAYOUT_SUBMITTED' } }),
  }));
  it('受限员工为所选原流入队，合法重放只记一次；逐态查同单、导出、核汇总和账头', async () => {
    const { bill, flow } = await prepare(), key = randomUUID();
    expect(await lookup(writer.token, flow)).toMatchObject([{ id: flow.id }]);
    const before = await counts();
    const [all, success] = await Promise.all([summary(writer.token, false), summary(writer.token, true)]);
    const order = await submit(writer.token, flow, 201, key);
    expect(order).toMatchObject({ ...amounts, financeFlowId: flow.id, orderStatus: 'QUEUED' });
    for (const status of ['QUEUED', 'SUCCESS', 'BANK_RETURNED_FAILED'] as const) {
      if (status !== 'QUEUED') await inTx(tx => tx.entrustPayoutOrder.update({ where: { id: order.id }, data: { orderStatus: status } }));
      expect(await submit(writer.token, flow, 201, key)).toMatchObject({ id: order.id, orderNo: order.orderNo, orderStatus: status });
      expect((await list(writer.token)).filter(o => o.id === order.id)).toMatchObject([{
        ...amounts, orderNo: order.orderNo, financeFlowId: flow.id, orderStatus: status, actualAmount: '20.00',
      }]);
      for (const [only, baseline] of [[true, success], [false, all]] as const) {
        const delta = Number(!only || status === 'SUCCESS');
        expect(await summary(writer.token, only)).toMatchObject({ totalCount: baseline.totalCount + delta,
          totalActualAmount: addMoney(baseline.totalActualAmount, delta ? '20.00' : '0.00') });
      }
      await head(bill, flow);
    }
    const exportFile = await app.inject({ method: 'GET', url: `${payouts}/export`, headers: { authorization: `Bearer ${writer.token}` } });
    expect(exportFile.statusCode).toBe(200);
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(XLSX.read(exportFile.rawPayload).Sheets['第1页']);
    expect(rows.filter(row => row['代付单号'] === order.orderNo)).toMatchObject([{ 应代付金额: 20, 最终实付净额: 20 }]);
    expect(await counts()).toEqual({ orders: before.orders + 1, audits: before.audits + 1 });
    expect(await inTx(tx => tx.financialAuditLog.count({ where: { entityId: order.id, actionCode: 'ENTRUST_PAYOUT_SUBMITTED' } }))).toBe(1);
    const reversed = await request<Flow>(admin, 'POST', `${flows}/${flow.id}/reverse`, 200, { version: flow.version, reverseReason: `${prefix}冲回首期` });
    await head(bill);
    for (const originalOrReversal of [flow, reversed]) await submit(writer.token, originalOrReversal, 403);
    expect(await counts()).toEqual({ orders: before.orders + 1, audits: before.audits + 1 });
  });
  it('只读、撤协助仅留本人日志、切店和异企业均不能新增或重放；可见的另一流返回 400', async () => {
    const own = await prepare(), second = await prepare(), other = await prepare(true);
    const key = randomUUID(), hiddenKey = randomUUID();
    const order = await submit(admin, own.flow, 201, key);
    const hidden = await submit(writer.token, other.flow, 201, hiddenKey);
    await other.setHelper(null);
    // 以真实原单范围复查，确认没有同组、管家、房间或房源等候补授权。
    await request(writer.token, 'GET', `${bills}/${other.bill.id}`, 404);
    const before = await counts();
    expect(await lookup(reader.token, own.flow)).toMatchObject([{ id: own.flow.id }]);
    await submit(reader.token, own.flow, 403);
    for (const url of [payouts, `${payouts}/summary`, `${payouts}/export`]) await request(reader.token, 'GET', url, 403);
    expect(await lookup(writer.token, other.flow)).toEqual([]);
    expect((await list(writer.token)).map(o => o.id)).not.toContain(hidden.id);
    await submit(writer.token, other.flow, 403);
    await submit(writer.token, other.flow, 403, hiddenKey);
    await submit(writer.token, own.flow, 403, hiddenKey);
    await submit(writer.token, second.flow, 400, key);
    await switchStore(writer.token, DEMO_IDS.storeXuhui);
    try {
      expect((await list(writer.token)).map(o => o.id)).not.toContain(order.id);
      expect(await lookup(writer.token, own.flow)).toEqual([]);
      await submit(writer.token, own.flow, 403, key, DEMO_IDS.storeXuhui);
    } finally { await switchStore(writer.token, storeId); }
    const beta = await login('admin@demo.local', DEMO_IDS.companyBeta);
    const beforeBeta = await counts(DEMO_IDS.companyBeta);
    expect((await list(beta)).map(o => o.id)).not.toContain(order.id);
    expect(await lookup(beta, own.flow)).toEqual([]);
    await submit(beta, own.flow, 403, key, DEMO_IDS.storeNanshan);
    expect(await counts(DEMO_IDS.companyBeta)).toEqual(beforeBeta);
    expect(await counts()).toEqual(before);
    for (const p of [own, other, second]) await head(p.bill, p.flow);
  });
});

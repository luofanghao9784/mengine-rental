import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AUTH_CODES } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { DEMO_IDS as ids } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone } from '@mengine/domain-rules';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import { lockBillBalance } from '../src/modules/finance/bill-balance';
import { stageSettlementAudit } from '../src/modules/finance/landlord-stage-receipt';

const companyId = ids.companyAlpha, originalStore = ids.storePudong, newStore = randomUUID(), lastStore = randomUUID();
const prefix = `测试-勿用-${randomUUID().replaceAll('-', '').slice(0, 16)}-`;
const finance = '/api/v1/finance';
const phone = () => `138${randomInt(10000000, 100000000)}`;
const transactionAt = '2032-01-01T12:00:00Z';
type Bill = { id: string; version: number; billTerm: string; contractId: string };
type Flow = { id: string; version: number; serialNumber: string };

describe('房东分期转店后红冲 HTTP', () => {
  let app: NestFastifyApplication, db: TenantPrismaService, admin: string, otherCompanyAdmin: string, operator: string, reader: string;
  const housingIds: string[] = [], payKeys: string[] = [], userIds: string[] = [], positionIds: string[] = [];
  async function send(actor: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: object, key: string = randomUUID()) {
    return app.inject({ method, url, headers: { ...(actor && { authorization: `Bearer ${actor}` }), 'idempotency-key': key,
      ...(body && { 'content-type': 'application/json' }) }, payload: body && JSON.stringify(body) });
  }
  async function request<T>(actor: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: object, status = 200, key?: string) {
    const response = await send(actor, method, url, body, key);
    expect(response.statusCode, `${method} ${url} ${response.statusCode === status ? '' : JSON.stringify(response.json().error)}`).toBe(status);
    return response.json().data as T;
  }
  async function login(account: string, company: string = companyId) {
    const { tokens } = await request<{ tokens: { accessToken: string } }>('', 'POST', '/api/v1/auth/login',
      { account, companyId: company, password: process.env.E2E_SEED_PASSWORD });
    return tokens.accessToken;
  }
  const scope = (actor: string, storeId?: string) => request(actor, 'PUT', '/api/v1/auth/work-context',
    storeId ? { mode: 'STORE', storeId } : { mode: 'COMPANY' });
  const billDetail = (actor: string, billId: string, status = 200) => request<Bill>(actor, 'GET', `${finance}/bills/${billId}`, undefined, status);
  const readFlows = (actor: string, serial: string) => request<Flow[]>(actor, 'GET', `${finance}/flows?keyword=${encodeURIComponent(serial)}`);
  const reverse = (actor: string, flow: Pick<Flow, 'id' | 'version'>, key = randomUUID()) =>
    send(actor, 'POST', `${finance}/flows/${flow.id}/reverse`, { version: flow.version, reverseReason: `${prefix}测试冲回` }, key);

  async function employee(canReverse: boolean) {
    const label = `${prefix}${canReverse ? '经办' : '只读'}`, account = `${label}@example.invalid`, number = phone();
    const user = await db.runtime.userAccount.create({ data: { username: account, realName: label,
      passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!), phoneHash: hmacBlindIndex(number),
      phoneEncrypted: encryptPii(number), phoneMasked: maskPhone(number) } });
    userIds.push(user.id);
    await db.withTenant(companyId, async tx => {
      const codes = [AUTH_CODES.FINANCE_BILL_VIEW, AUTH_CODES.FINANCE_FLOW_VIEW, ...(canReverse ? [AUTH_CODES.FINANCE_FLOW_REVERSE] : [])];
      const role = await tx.positionRole.create({ data: { companyId, roleCode: label, roleName: label, dataRange: 'COMPANY',
        fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true, viewLeasePrice: true, viewTenantsDepositMoney: true },
        visibleRangePolicy: { create: { companyId, primaryScopeMode: 'ALL' } } } });
      positionIds.push(role.id);
      const perms = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: codes } } });
      expect(perms).toHaveLength(codes.length);
      await tx.positionPermission.createMany({ data: perms.map(p => ({ companyId, positionId: role.id, permissionId: p.id, authCode: p.authCode })) });
      await tx.companyMember.create({ data: { companyId, storeId: originalStore, userId: user.id, positionId: role.id,
        groupId: ids.groupPudongA, userNumber: label, displayName: label } });
    });
    const session = await login(account);
    await scope(session);
    const me = await request<{ isSuperManager: boolean; dataRange: string; authCodes: string[]; workContext: { workScopeMode: string } }>(
      session, 'GET', '/api/v1/auth/me');
    expect(me).toMatchObject({ isSuperManager: false, dataRange: 'COMPANY', workContext: { workScopeMode: 'COMPANY' } });
    expect(me.authCodes.includes(AUTH_CODES.FINANCE_FLOW_REVERSE)).toBe(canReverse);
    return session;
  }
  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(TenantPrismaService);
    admin = await login('admin@demo.local');
    otherCompanyAdmin = await login('admin@demo.local', ids.companyBeta);
    await db.withTenant(companyId, tx => tx.storeFront.createMany({ data: [[newStore, '乙'], [lastStore, '丙']].map(([id, label]) => ({
      id, companyId, cityId: ids.cityShanghai, storeCode: `${prefix}${label}`, storeName: `${prefix}${label}迁入店`, houseCodePrefix: `测试-勿用-${label}`,
    })) }));
    await scope(admin);
    operator = await employee(true);
    reader = await employee(false);
  });
  async function register(label: string, depositMoney = '0.00') {
    const name = prefix + label;
    await scope(admin, originalStore);
    const house = await request<{ id: string; landlordContractId: string }>(admin, 'POST', '/api/v1/housings/register', {
      storeId: originalStore, groupId: ids.groupPudongA, communityId: ids.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
      houseCode: name, doorNumber: name, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
      landlordName: name, landlordPhone: phone(), hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31',
      joePrice: '100.00', depositMoney, paymentMethod: 1,
    }, 201);
    housingIds.push(house.id);
    for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN'] as const) {
      const pending = await db.withTenant(companyId, tx => tx.approvalInstance.findMany({ where: { companyId,
        bizEntityId: house.landlordContractId, auditStatus: 'PENDING', bizScene: scene } }));
      for (const p of pending) await request(admin, 'POST', `/api/v1/approvals/${p.id}/decision`, { decision: 'APPROVE', version: p.version });
    }
    const rows = await request<Bill[]>(admin, 'GET', `${finance}/bills?keyword=${encodeURIComponent(name)}`);
    const matches = rows.filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
    expect(matches).toHaveLength(1);
    return { ...matches[0], housingId: house.id };
  }
  async function pay(billId: string, amount: string) {
    const bill = await billDetail(admin, billId), key = randomUUID();
    payKeys.push(key);
    return request<Flow>(admin, 'POST', `${finance}/bills/${bill.id}/settle`, { version: bill.version, tradeAmount: amount,
      transactionAt, paymentMethodCode: 'cash', evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'] }, 200, key);
  }
  async function move(housingId: string, from = String(originalStore), to = newStore) {
    expect(await request(admin, 'POST', '/api/v1/housings/transfer-store', {
      transferType: 1, businessType: 'WHOLE', beforeStoreId: from, afterStoreId: to, housingIds: [housingId],
    })).toMatchObject({ transferredHousingCount: 1 });
    await scope(admin, to);
  }
  function read(billId: string, flowId: string) {
    return db.withTenant(companyId, async tx => {
      const bill = await tx.financeBill.findUniqueOrThrow({ where: { id: billId }, select: { storeId: true, receivableAmount: true,
        realAmount: true, debtAmount: true, billStatus: true, version: true, billPeriodStart: true, billPeriodEnd: true, tradeDate: true } });
      const flow = await tx.financeFlowRecord.findUniqueOrThrow({ where: { id: flowId }, select: { storeId: true, isReversed: true,
        tradeAmount: true, version: true } });
      const reversals = await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: flowId },
        select: { id: true, storeId: true, natureCode: true, tradeAmount: true } });
      const audit = await tx.financialAuditLog.count({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: flowId, actionCode: 'FLOW_REVERSED' } });
      const todo = await tx.auditTodoAlert.count({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: flowId, alertType: 'FLOW_REVERSED' } });
      const outbox = await tx.domainOutboxEvent.findMany({ where: { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: flowId,
        eventType: 'flow.reversed' }, select: { payload: true } });
      return { bill, flow, reversals, audit, todo, outbox };
    });
  }
  const money = (s: string) => new Prisma.Decimal(s);
  function expectNotFound(response: Awaited<ReturnType<typeof reverse>>) {
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ success: false, error: { code: 'NOT_FOUND', message: 'Finance flow not found' },
      meta: { requestId: expect.stringMatching(/^[\w.-]+$/), timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/), pagination: null } });
  }
  async function waitForBalanceLockWaiter(holderPid: number) {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const [row] = await db.runtime.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
          AND ${holderPid}::int = ANY(pg_blocking_pids(pid))) AS waiting`;
      if (row.waiting) return;
      await delay(15);
    }
    throw new Error('红冲没有进入账单余额锁的等待队列');
  }

  async function checkMoveEvidence(bill: { id: string; housingId: string }, flow: Flow) {
    const proof = await db.withTenant(companyId, tx => tx.$queryRaw(Prisma.sql`
      SELECT a.xmin = e.xmin AS "sameTransaction",
        a.after_state->>'beforeStoreId' AS "fromStore", a.after_state->>'afterStoreId' AS "toStore",
        a.after_state->'afterGroupId' = e.payload->'newGroupId' AS "sameGroup",
        a.after_state->'transferredHousingCount' = to_jsonb(jsonb_array_length(e.payload->'housingIds')) AS "sameHousingCount",
        a.after_state->'transferredRoomCount' = to_jsonb(jsonb_array_length(e.payload->'roomIds')) AS "sameRoomCount",
        e.created_at > p.created_at AS "paymentBeforeMove", e.payload->>'newStoreId' = e.aggregate_id::text AS "eventStoreMatches"
      FROM domain_outbox_events e
      JOIN financial_audit_logs a ON a.company_id = e.company_id AND a.entity_id = e.aggregate_id AND a.action_code = 'HOUSING_TRANSFER_STORE'
      JOIN financial_audit_logs p ON p.company_id = e.company_id AND p.entity_id = ${bill.id}::uuid AND p.action_code = 'BILL_SETTLED'
        AND p.after_state->>'flowId' = ${flow.id}
      WHERE e.company_id = ${companyId}::uuid AND e.aggregate_id = ${newStore}::uuid AND e.event_type = 'housing.store_transferred'
        AND e.payload->'housingIds' = jsonb_build_array(${bill.housingId}::text)`));
    expect(proof).toEqual([{ fromStore: originalStore, toStore: newStore, sameTransaction: true,
      sameGroup: true, sameHousingCount: true, sameRoomCount: true, paymentBeforeMove: true, eventStoreMatches: true }]);
  }

  it('非超管在同一工作上下文可读两端才可冲回；范围、权限和版本拒绝不写，竞争只写一次', async () => {
    const bill = await register('单付'), flow = await pay(bill.id, '20.00');
    await move(bill.housingId);
    await checkMoveEvidence(bill, flow);
    const before = await read(bill.id, flow.id);
    expect(before).toMatchObject({ bill: { storeId: newStore, receivableAmount: money('100.00'), realAmount: money('20.00'),
      debtAmount: money('80.00'), billStatus: 'PARTIAL' }, flow: { storeId: originalStore, isReversed: false, version: flow.version },
      audit: 0, todo: 0, outbox: [], reversals: [] });
    await scope(operator, originalStore);
    expect(await readFlows(operator, flow.serialNumber)).toContainEqual(expect.objectContaining({ id: flow.id }));
    await billDetail(operator, bill.id, 404);
    const originalOnly = await reverse(operator, flow);
    expect(originalOnly.statusCode).toBe(404);
    expect(originalOnly.json().error).toEqual({ code: 'NOT_FOUND', message: 'Finance flow not found' });
    expect(await read(bill.id, flow.id)).toEqual(before);

    await scope(operator, newStore);
    expect(await billDetail(operator, bill.id)).toMatchObject({ id: bill.id });
    expect(await readFlows(operator, flow.serialNumber)).toEqual([]);
    expect((await reverse(operator, flow)).statusCode).toBe(404);
    expect(await read(bill.id, flow.id)).toEqual(before);

    expect(await readFlows(reader, flow.serialNumber)).toContainEqual(expect.objectContaining({ id: flow.id }));
    expect(await billDetail(reader, bill.id)).toMatchObject({ id: bill.id });
    expect((await reverse(reader, flow)).statusCode).toBe(403);
    expect(await read(bill.id, flow.id)).toEqual(before);

    expect(await readFlows(otherCompanyAdmin, flow.serialNumber)).toEqual([]);
    await billDetail(otherCompanyAdmin, bill.id, 404);
    expect((await reverse(otherCompanyAdmin, flow)).statusCode).toBe(404);
    expect(await read(bill.id, flow.id)).toEqual(before);

    await scope(operator);
    const stale = await reverse(operator, { id: flow.id, version: flow.version + 1 });
    expect(stale.statusCode).toBe(409);
    expect(await read(bill.id, flow.id)).toEqual(before);
    const keys = [randomUUID(), randomUUID()];
    const responses = await Promise.all(keys.map(key => reverse(operator, flow, key)));
    expect(responses.map(res => res.statusCode).sort(), JSON.stringify(responses.map(res => res.json().error?.code))).toEqual([200, 409]);
    const index = responses.findIndex(res => res.statusCode === 200);
    const reversalId: string = responses[index].json().data.id;
    const replay = await reverse(operator, flow, keys[index]);
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data.id).toBe(reversalId);
    await scope(operator, originalStore);
    const deniedReplay = await reverse(operator, flow, keys[index]);
    expect(deniedReplay.statusCode).toBe(404);
    expect(deniedReplay.json().error).toEqual({ code: 'NOT_FOUND', message: 'Finance flow not found' });
    await scope(operator);
    expect((await reverse(operator, { ...flow, id: randomUUID() }, keys[index])).statusCode).toBe(404);
    expect((await reverse(operator, { id: flow.id, version: flow.version + 1 })).statusCode).toBe(409);
    expect(await read(bill.id, flow.id)).toEqual({
      bill: { ...before.bill, realAmount: money('0.00'), debtAmount: money('100.00'), billStatus: 'PENDING', version: before.bill.version + 1 },
      flow: { ...before.flow, isReversed: true, version: before.flow.version + 1 },
      reversals: [{ id: reversalId, storeId: originalStore, natureCode: 'REVERSAL', tradeAmount: money('20.00') }],
      audit: 1, todo: 1, outbox: [{ payload: { reversalFlowId: reversalId, affectedBillIds: [bill.id] } }],
    });
  });

  it('分期原单凭据重复，拒绝无范围证明的红冲且不返回资料或写入', async () => {
    const bill = await register('重放凭据重复'), flow = await pay(bill.id, '20.00');
    const key = randomUUID();
    await move(bill.housingId);
    await scope(operator);
    const first = await reverse(operator, flow, key);
    expect(first.statusCode).toBe(200);
    const after = await read(bill.id, flow.id);
    expect(after).toMatchObject({ bill: { storeId: newStore, realAmount: money('0.00'), debtAmount: money('100.00') },
      flow: { storeId: originalStore, isReversed: true }, audit: 1, todo: 1 });
    expect(after.reversals).toEqual([{ id: first.json().data.id, storeId: originalStore, natureCode: 'REVERSAL', tradeAmount: money('20.00') }]);
    expect(after.outbox).toHaveLength(1);
    const where = { companyId, ...stageSettlementAudit, entityId: flow.id };
    await db.withTenant(companyId, async tx => {
      expect(await tx.financeFlowAllocation.count({ where: { companyId, flowId: flow.id } })).toBe(0);
      expect(await tx.financialAuditLog.count({ where })).toBe(1);
      await tx.financialAuditLog.create({ data: { ...where, afterState: { billId: bill.id, tradeDirection: 'PAYABLE' }, deltaAmount: '20.00' } });
      expect(await tx.financialAuditLog.count({ where })).toBe(2);
    });
    expectNotFound(await reverse(operator, flow, key));
    expect(await read(bill.id, flow.id)).toEqual(after);
    await scope(operator, originalStore);
    await billDetail(operator, bill.id, 404);
    expectNotFound(await reverse(operator, flow, key));
    expect(await read(bill.id, flow.id)).toEqual(after);
    expectNotFound(await reverse(operator, { id: flow.id, version: flow.version }, randomUUID()));
    expect(await read(bill.id, flow.id)).toEqual(after);
    expectNotFound(await reverse(operator, { id: flow.id, version: after.flow.version }, randomUUID()));
    expect(await read(bill.id, flow.id)).toEqual(after);
  });

  it('异店原单范围先于旧版本和已冲校验；双范围的冲突语义不变', async () => {
    const bill = await register('范围先于冲突'), flow = await pay(bill.id, '20.00');
    await move(bill.housingId);
    const before = await read(bill.id, flow.id);
    const stale = { ...flow, version: flow.version + 1 };
    await scope(operator, originalStore);
    expect(await readFlows(operator, flow.serialNumber)).toContainEqual(expect.objectContaining({ id: flow.id }));
    await billDetail(operator, bill.id, 404);
    expectNotFound(await reverse(operator, stale));
    expect(await read(bill.id, flow.id)).toEqual(before);

    await scope(operator);
    const wrongVersion = await reverse(operator, stale);
    expect(wrongVersion.statusCode).toBe(409);
    expect(wrongVersion.json().error.code).toBe('VERSION_CONFLICT');
    expect(await read(bill.id, flow.id)).toEqual(before);
    expect((await reverse(operator, flow)).statusCode).toBe(200);
    const after = await read(bill.id, flow.id);
    expect(after).toMatchObject({ flow: { isReversed: true, version: flow.version + 1 }, audit: 1, todo: 1 });
    expect(after.reversals).toHaveLength(1);
    expect(after.outbox).toHaveLength(1);
    await scope(operator, originalStore);
    expectNotFound(await reverse(operator, flow));
    expect(await read(bill.id, flow.id)).toEqual(after);
    expectNotFound(await reverse(operator, { ...flow, version: after.flow.version }));
    expect(await read(bill.id, flow.id)).toEqual(after);
    await scope(operator);
    const already = await reverse(operator, { ...flow, version: after.flow.version });
    expect(already.statusCode).toBe(409);
    expect(already.json().error.code).toBe('STATE_TRANSITION_INVALID');
    expect(await read(bill.id, flow.id)).toEqual(after);
  });

  it('普通有分摊押金仍可同键重放同一冲正且不重复写入', async () => {
    const housing = await register('押金分摊重放', '100.00');
    const bills = await request<Bill[]>(admin, 'GET', `${finance}/bills?keyword=${encodeURIComponent(`${prefix}押金分摊重放`)}`);
    const deposits = bills.filter(b => b.contractId === housing.contractId && b.billTerm === '押金');
    expect(deposits).toHaveLength(1);
    const bill = deposits[0], flow = await pay(bill.id, '100.00');
    const allocations = await db.withTenant(companyId, tx => tx.financeFlowAllocation.findMany({
      where: { companyId, flowId: flow.id }, select: { billId: true, allocatedAmount: true },
    }));
    expect(allocations).toEqual([{ billId: bill.id, allocatedAmount: money('100.00') }]);
    const key = randomUUID();
    await scope(operator, originalStore);
    const first = await reverse(operator, flow, key);
    expect(first.statusCode).toBe(200);
    const after = await read(bill.id, flow.id);
    expect(after).toMatchObject({ bill: { realAmount: money('0.00'), debtAmount: money('100.00') }, audit: 1, todo: 1 });
    expect(after.reversals).toHaveLength(1);
    expect(after.outbox).toHaveLength(1);
    const replay = await reverse(operator, flow, key);
    expect(replay.statusCode).toBe(200);
    expect(replay.json().data.id).toBe(first.json().data.id);
    expect(await read(bill.id, flow.id)).toEqual(after);
  });

  it('红冲等余额锁期间另一连接转店先提交，使用转店后的账单范围而不写旧账', async () => {
    const bill = await register('转店抢先'), flow = await pay(bill.id, '20.00');
    const before = await read(bill.id, flow.id);
    await scope(operator, originalStore);
    expect(await billDetail(operator, bill.id)).toMatchObject({ id: bill.id, version: before.bill.version });
    expect(await readFlows(operator, flow.serialNumber)).toContainEqual(expect.objectContaining({ id: flow.id }));
    let pending: ReturnType<typeof reverse> | undefined;
    try {
      const afterMove = await db.withTenant(companyId, async holder => {
        await lockBillBalance(holder, bill.id);
        const [{ pid }] = await holder.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        pending = reverse(operator, flow);
        await waitForBalanceLockWaiter(pid);
        await move(bill.housingId);
        return read(bill.id, flow.id);
      });
      expect(afterMove).toEqual({ ...before, bill: { ...before.bill, storeId: newStore, version: before.bill.version + 1 } });
      if (!pending) throw new Error('未发起红冲');
      expectNotFound(await pending);
      expect(await read(bill.id, flow.id)).toEqual(afterMove);
    } finally {
      await pending;
    }
  });

  it.each([{ paid: '30.00', beforeDebt: '50.00', afterDebt: '70.00', beforeStatus: 'PARTIAL' },
    { paid: '80.00', beforeDebt: '0.00', afterDebt: '20.00', beforeStatus: 'SETTLED' }])(
    '转店后再付 $paid，红冲原店 20.00 不动现店有效付款', async ({ paid, beforeDebt, afterDebt, beforeStatus }) => {
      const bill = await register(`补付${paid}`), oldFlow = await pay(bill.id, '20.00');
      await move(bill.housingId);
      const newFlow = await pay(bill.id, paid);
      const before = await read(bill.id, newFlow.id);
      expect(before).toMatchObject({ bill: { debtAmount: money(beforeDebt), billStatus: beforeStatus }, flow: { storeId: newStore } });
      await scope(operator);
      expect((await reverse(operator, oldFlow)).statusCode).toBe(200);
      const after = await read(bill.id, newFlow.id);
      expect(after).toEqual({ ...before, bill: { ...before.bill, realAmount: money(paid), debtAmount: money(afterDebt),
        billStatus: 'PARTIAL', version: before.bill.version + 1 } });
      expect((await read(bill.id, oldFlow.id)).reversals).toEqual([expect.objectContaining({ storeId: originalStore, natureCode: 'REVERSAL' })]);
    });

  it('即使目标流在现店，整单另一笔异店批付缺账单侧反证也拒绝且不写', async () => {
    const bill = await register('异店批付'), first = await pay(bill.id, '20.00'), key = randomUUID();
    payKeys.push(`${key}:${bill.id}`);
    const batch = await request<{ generatedFlowIds: string[] }>(admin, 'POST', `${finance}/bills/batch-settle`,
      { billIds: [bill.id], paymentMethodCode: 'cash', transactionAt }, 200, key);
    expect(batch.generatedFlowIds).toHaveLength(1);
    const batchId = batch.generatedFlowIds[0];
    expect((await reverse(admin, first)).statusCode).toBe(200);
    await move(bill.housingId);
    const local = await pay(bill.id, '10.00');
    const before = await read(bill.id, local.id), batchBefore = await read(bill.id, batchId);
    expect(before).toMatchObject({ bill: { storeId: newStore, realAmount: money('90.00'), debtAmount: money('10.00') }, flow: { storeId: newStore } });
    expect(batchBefore.flow).toMatchObject({ storeId: originalStore, isReversed: false, tradeAmount: money('80.00') });
    await scope(operator);
    expect((await reverse(operator, local)).statusCode).toBe(409);
    expect(await read(bill.id, local.id)).toEqual(before);
    expect(await read(bill.id, batchId)).toEqual(batchBefore);
  });

  it('连续跨两次店也只冲原店流水，恢复末店原单', async () => {
    const bill = await register('连续转店'), flow = await pay(bill.id, '20.00');
    await move(bill.housingId);
    await move(bill.housingId, newStore, lastStore);
    const before = await read(bill.id, flow.id);
    expect(before).toMatchObject({ bill: { storeId: lastStore, realAmount: money('20.00') }, flow: { storeId: originalStore } });
    await scope(operator);
    expect((await reverse(operator, flow)).statusCode).toBe(200);
    expect(await read(bill.id, flow.id)).toMatchObject({ bill: { storeId: lastStore, realAmount: money('0.00'), debtAmount: money('100.00'),
      version: before.bill.version + 1 }, reversals: [{ storeId: originalStore, natureCode: 'REVERSAL' }] });
  });

  it.each(['资产转移事件缺失', '资产转移事件无法和审计证明同事务'] as const)('%s 则拒绝，账、流与副作用不变', async (failure) => {
    const bill = await register(failure), flow = await pay(bill.id, '20.00');
    await move(bill.housingId);
    const where = { companyId, aggregateId: newStore, eventType: 'housing.store_transferred', payload: { path: ['housingIds'], equals: [bill.housingId] } };
    const changed = await db.withTenant(companyId, tx => failure === '资产转移事件缺失'
      ? tx.domainOutboxEvent.deleteMany({ where })
      : tx.domainOutboxEvent.updateMany({ where, data: { retryCount: { increment: 1 } } }));
    expect(changed.count).toBe(1);
    const before = await read(bill.id, flow.id);
    expect(before.bill).toMatchObject({ storeId: newStore, realAmount: money('20.00'), debtAmount: money('80.00') });
    await scope(operator);
    expect((await reverse(operator, flow)).statusCode).toBe(409);
    expect(await read(bill.id, flow.id)).toEqual(before);
  });

  it('同事务同目标有多条迁店事件时，不凭相同件数猜配', async () => {
    const bill = await register('迁店双事件'), flow = await pay(bill.id, '20.00');
    await move(bill.housingId);
    const aggregate = { companyId, aggregateType: 'StoreFront', aggregateId: newStore, eventType: 'housing.store_transferred' };
    await db.withTenant(companyId, async tx => {
      const where = { ...aggregate, payload: { path: ['housingIds'], equals: [bill.housingId] } };
      const removed = await tx.domainOutboxEvent.deleteMany({ where });
      expect(removed.count).toBe(1);
      await tx.financialAuditLog.create({ data: { companyId, entityType: 'StoreFront', entityId: newStore,
        actionCode: 'HOUSING_TRANSFER_STORE', afterState: { transferType: 1, beforeStoreId: originalStore, afterStoreId: newStore,
          afterGroupId: null, transferredHousingCount: 1, transferredRoomCount: 0 } } });
      const created = await tx.domainOutboxEvent.createMany({ data: [bill.housingId, randomUUID()].map(id => ({
        ...aggregate, payload: { housingIds: [id], roomIds: [], newStoreId: newStore, newGroupId: null }, status: 'PENDING',
      })) });
      expect(created.count).toBe(2);
    });
    const before = await read(bill.id, flow.id);
    await scope(operator);
    expect((await reverse(operator, flow)).statusCode).toBe(409);
    expect(await read(bill.id, flow.id)).toEqual(before);
  });

  afterAll(async () => {
    try {
      if (!db) return;
      for (const actor of [operator, reader, admin, otherCompanyAdmin].filter(Boolean)) {
        expect((await send(actor, 'POST', '/api/v1/auth/logout')).statusCode).toBe(204);
      }
      await db.withTenant(companyId, async tx => {
        const originals = (await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: { in: payKeys } }, select: { id: true } })).map(f => f.id);
        const reversals = (await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: { in: originals } }, select: { id: true } })).map(f => f.id);
        await tx.auditTodoAlert.deleteMany({ where: { companyId, alertType: 'FLOW_REVERSED', entityId: { in: originals } } });
        await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateId: { in: [...originals, ...reversals] } } });
        await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: reversals } } });
        await tx.financeFlowAllocation.deleteMany({ where: { companyId, flowId: { in: originals } } });
        await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: originals } } });
        await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateType: 'StoreFront', eventType: 'housing.store_transferred',
          aggregateId: { in: [newStore, lastStore] } } });
        await tx.housing.updateMany({ where: { companyId, storeId: { in: [newStore, lastStore] }, id: { in: housingIds }, houseCode: { startsWith: prefix } }, data: { storeId: originalStore } });
        const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
        expect(await cleanup(tx, { prefix, housingIds })).toMatchObject({ released: expect.any(Number) });
        await tx.companyMember.deleteMany({ where: { companyId, userId: { in: userIds } } });
        await tx.positionRole.deleteMany({ where: { companyId, id: { in: positionIds } } });
        await tx.storeFront.deleteMany({ where: { companyId, id: { in: [newStore, lastStore] }, storeCode: { in: [`${prefix}乙`, `${prefix}丙`] } } });
      });
      await db.runtime.userAccount.deleteMany({ where: { id: { in: userIds } } });
    } finally { await app?.close(); }
  });
});

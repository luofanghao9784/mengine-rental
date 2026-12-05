import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AUTH_CODES, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone, REDACTED_MONEY } from '@mengine/domain-rules';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';

// 仅在指定流水写推进日志时越过 request_id 列长，让真实 INSERT 在 UPDATE 之后失败。
let failAuditFor: string | undefined;
vi.mock('../src/common/outbox.service', async importOriginal => {
  const original = await importOriginal<typeof import('../src/common/outbox.service')>();
  return { ...original, appendAuditLog: (tx, data) => original.appendAuditLog(tx,
    data.entityId === failAuditFor && data.actionCode === 'FLOW_AUDIT_APPROVED'
      ? { ...data, requestId: '测试-勿用-'.repeat(16) } : data),
  } satisfies typeof original;
});

const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong, groupId = DEMO_IDS.groupPudongA;
const prefix = `测试-勿用-${randomUUID().replaceAll('-', '').slice(0, 16)}-`;
const flows = '/api/v1/finance/flows', bills = '/api/v1/finance/bills';
type Stage = 'AUDIT' | 'REVIEW' | 'CASHIER';
type Flow = { id: string; serialNumber: string; version: number };
type Bill = { id: string; version: number; billTerm: string; contractId: string };
type Actor = { token: string; memberId: string };
const view = [AUTH_CODES.FINANCE_FLOW_VIEW, AUTH_CODES.FINANCE_BILL_VIEW];
const visibleAmounts = { tradeAmount: '20.00', companyServiceFee: '0.00', tenantServiceFee: '0.00', payeeServiceFee: '0.00' };
const hiddenAmounts = { tradeAmount: REDACTED_MONEY, companyServiceFee: REDACTED_MONEY,
  tenantServiceFee: REDACTED_MONEY, payeeServiceFee: REDACTED_MONEY };

describe('无明细房东分期单审和批审 HTTP', () => {
  let app: NestFastifyApplication, db: TenantPrismaService, admin: string;
  let auditor: Actor, reviewer: Actor, cashier: Actor, reader: Actor;
  const housingIds: string[] = [], keys: string[] = [], users: string[] = [], roles: string[] = [];
  const transferStoreId = randomUUID();
  let movedHousingId: string | undefined;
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
  async function employee(label: string, codes: string[], fieldMaskingConfig?: Record<string, boolean>,
    dataRange: 'GROUP' | 'STORE' = 'GROUP') {
    const name = `${prefix}${label}`, username = `${name}@example.invalid`, phone = `000${randomInt(10000000, 100000000)}`;
    const user = await db.runtime.userAccount.create({ data: { username, realName: name,
      passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!), phoneEncrypted: encryptPii(phone),
      phoneHash: hmacBlindIndex(phone), phoneMasked: maskPhone(phone) } });
    users.push(user.id);
    const member = await inTx(async tx => {
      const role = await tx.positionRole.create({ data: { companyId, roleCode: name, roleName: name, dataRange,
        ...(fieldMaskingConfig && { fieldMaskingConfig, corePermissions: buildDefaultPositionCorePermissions(true) as unknown as Prisma.InputJsonValue }),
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
    expect(me).toMatchObject({ isSuperManager: false, companyId, memberId: member.id, positionId: member.positionId,
      groupId, storeId, dataRange, ...(fieldMaskingConfig && { fieldMaskingConfig }), workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId } });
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
    auditor = await employee('审核', [...view, AUTH_CODES.FINANCE_FLOW_AUDIT, AUTH_CODES.FINANCE_BILL_SETTLE]);
    reviewer = await employee('复核', [...view, AUTH_CODES.FINANCE_FLOW_AUDIT]);
    cashier = await employee('出纳', [...view, AUTH_CODES.FINANCE_FLOW_CASHIER_FINAL]);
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
          await tx.auditTodoAlert.deleteMany({ where: { companyId, entityId: { in: all }, alertType: 'FLOW_REVERSED' } });
          await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateId: { in: all } } });
          await tx.financeFlowRecord.deleteMany({ where: children });
          await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: ids } } });
          if (movedHousingId) {
            await tx.housing.updateMany({ where: { companyId, id: movedHousingId, storeId: transferStoreId,
              houseCode: { startsWith: prefix }, doorNumber: { startsWith: prefix } }, data: { storeId } });
            await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateType: 'StoreFront', aggregateId: transferStoreId,
              eventType: 'housing.store_transferred', payload: { path: ['housingIds'], equals: [movedHousingId] } } });
          }
          expect(await cleanup(tx, { prefix, housingIds })).toBeTruthy();
          await tx.storeFront.deleteMany({ where: { companyId, id: transferStoreId, storeCode: `${prefix}乙` } });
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
  async function register(otherGroup = false) {
    const label = `${prefix}${housingIds.length}`;
    const house = await request<{ id: string; landlordContractId: string }>(admin, 'POST', '/api/v1/housings/register', 201, {
      storeId, groupId: otherGroup ? DEMO_IDS.groupPudongB : groupId, communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD', houseCode: label, doorNumber: label, roomCount: 1,
      defaultPricingAmount: '100.00', landlordNature: 'PERSONAL', landlordName: `${label}房东`,
      landlordPhone: `138${randomInt(10000000, 100000000)}`, hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31',
      joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
    });
    housingIds.push(house.id);
    return { ...house, label };
  }
  async function payStage(token: string, bill: Bill, amount: string) {
    const key = randomUUID();
    keys.push(key);
    return request<Flow>(token, 'POST', `${bills}/${bill.id}/settle`, 200, {
      tradeAmount: amount, version: bill.version, paymentMethodCode: 'cash', transactionAt: '2032-01-01T12:00:00Z',
      evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
    }, key);
  }
  async function prepare(otherGroup = false) {
    const house = await register(otherGroup);
    const approvals = await inTx(tx => tx.approvalInstance.findMany({ where: { companyId, bizEntityId: house.landlordContractId, auditStatus: 'PENDING' } }));
    for (const a of approvals) await request(admin, 'POST', `/api/v1/approvals/${a.id}/decision`, 200, { decision: 'APPROVE', version: a.version });
    const rows = await request<Bill[]>(admin, 'GET', `${bills}?keyword=${encodeURIComponent(house.label)}&tradeDirection=PAYABLE`, 200);
    const first = rows.filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
    expect(first).toHaveLength(1);
    const [bill] = first;
    await head(bill);
    // 他组对照曾由审核员协助并实际付款；撤回协助关系后只有审计日志仍有其 ID。
    const setHelper = (id: string | null) => inTx(tx => tx.financeBill.update({ where: { id: bill.id }, data: { helperMemberId: id } }));
    if (otherGroup) await setHelper(auditor.memberId);
    const flow = await payStage(otherGroup ? auditor.token : admin, bill, '20.00');
    if (otherGroup) {
      await setHelper(null);
      expect(await inTx(tx => tx.financialAuditLog.count({ where: { companyId, entityId: flow.id, actionCode: 'LANDLORD_STAGE_SETTLED',
        actorMemberId: auditor.memberId } }))).toBe(1);
    }
    await head(bill, flow);
    return { bill, flow, housingId: house.id };
  }
  const snapshot = (f: Flow) => inTx(async tx => ({
    row: await tx.financeFlowRecord.findUniqueOrThrow({ where: { id: f.id } }),
    logs: await tx.financialAuditLog.findMany({ where: { companyId, entityId: f.id, actionCode: { startsWith: 'FLOW_' } }, orderBy: { createdAt: 'asc' } }),
  }));
  const lookup = (token: string, f: Flow) => request<Flow[]>(token, 'GET',
    `${flows}?keyword=${encodeURIComponent(f.serialNumber)}&cashierStatus=PENDING&natureCode=NORMAL`, 200);
  const single = (token: string, f: Flow, stage: Stage | 'FINAL_AUDIT', status: number, code?: string) => request<Flow>(
    token, 'POST', `${flows}/${f.id}/audit-transition`, status, { stage, version: f.version, decision: 'APPROVED' }, undefined, code);
  const batch = (token: string, flowIds: string[], targetStage: Stage, status = 200) =>
    request<{ advancedCount: number; errors: { flowId: string; message: string }[] }>(token, 'POST', `${flows}/batch-audit-transition`,
      status, { flowIds, targetStage, decision: 'APPROVED' });
  const storedBill = (bill: Bill) => inTx(tx => tx.financeBill.findUniqueOrThrow({ where: { id: bill.id } }));
  async function checkedSingle(actor: Actor, flow: Flow, stage: 'AUDIT' | 'REVIEW', amounts: typeof visibleAmounts) {
    const before = await snapshot(flow);
    expect(await lookup(actor.token, flow)).toMatchObject([{ id: flow.id, serialNumber: flow.serialNumber, version: flow.version, ...amounts }]);
    const result = await single(actor.token, flow, stage, 200);
    const status = stage === 'AUDIT' ? 'auditStatus' : 'reviewStatus';
    expect(result).toMatchObject({ id: flow.id, serialNumber: flow.serialNumber, version: flow.version + 1,
      [status]: 'APPROVED', ...amounts, linkedBills: [], itemDetails: [], houseCode: null, sourceType: null, counterpartyName: null,
      propertyAddress: null, billTradeDate: null });
    expect(result).not.toHaveProperty('receivableAmount');
    const after = await snapshot(flow);
    expect(after.row).toMatchObject({ version: flow.version + 1, [status]: 'APPROVED',
      [stage === 'AUDIT' ? 'auditorMemberId' : 'reviewerMemberId']: actor.memberId,
      [stage === 'AUDIT' ? 'auditedAt' : 'reviewedAt']: expect.any(Date) });
    expect(after.logs).toHaveLength(before.logs.length + 1);
    expect(after.logs.at(-1)).toMatchObject({ actionCode: `FLOW_${stage}_APPROVED`, actorMemberId: actor.memberId });
    return result;
  }
  it('同店同组只差租金字段权：同一有分摊收入逐级核四项，第二笔交换审核和复核人', async () => {
    const codes = [...view, AUTH_CODES.FINANCE_FLOW_AUDIT];
    const full = await employee('看收入', codes, { viewLeasePrice: true });
    const masked = await employee('遮收入', codes, { viewLeasePrice: false });
    expect(masked.memberId).not.toBe(full.memberId);
    const house = await register();
    const room = await inTx(tx => tx.room.findFirstOrThrow({ where: { companyId, housingId: house.id, storeId, groupId } }));
    const rent = await inTx(tx => tx.feeSubject.findUniqueOrThrow({
      where: { companyId_groupCode_subjectCode: { companyId, groupCode: '121', subjectCode: 'rent' } },
    }));
    for (const [first, second] of [[full, masked], [masked, full]]) {
      const bill = await request<Bill>(admin, 'POST', `${bills}/room-arrears`, 201, {
        storeId, housingId: house.id, roomId: room.id, tradeDate: '2032-01-01', counterpartyName: `${house.label}租客`,
        items: [{ feeSubjectId: rent.id, itemTradeDate: '2032-01-01', amount: '100.00', costBearingParty: 'TENANT' }],
      });
      expect(bill).toMatchObject({ tradeDirection: 'RECEIVABLE', receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00' });
      // 这笔有分摊的流由房源清理器按分摊关系回收。
      const flow = await request<Flow>(admin, 'POST', `${bills}/${bill.id}/settle`, 200, { version: bill.version,
        tradeAmount: '20.00', paymentMethodCode: 'cash', transactionAt: '2032-01-01T12:00:00Z',
        evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'] });
      const detail = await request(admin, 'GET', `${bills}/${bill.id}`, 200);
      expect(detail).toMatchObject({ receivableAmount: '100.00', realAmount: '20.00', debtAmount: '80.00',
        flows: [{ id: flow.id, billItemId: expect.any(String), allocatedAmount: '20.00' }] });
      const next = await checkedSingle(first, flow, 'AUDIT', first === full ? visibleAmounts : hiddenAmounts);
      await checkedSingle(second, next, 'REVIEW', second === full ? visibleAmounts : hiddenAmounts);
      expect(await request(admin, 'GET', `${bills}/${bill.id}`, 200)).toEqual(detail);
    }
  });
  it('同笔有效凭据只差原单查看权：详情 200／403，单审均见本流 20；仅缺流水查看权不能单审', async () => {
    const fields = { viewHouseJoePrice: true, viewHouseDepositMoney: true };
    const full = await employee('可看原单', [...view, AUTH_CODES.FINANCE_FLOW_AUDIT], fields);
    const flowOnly = await employee('仅看流', [AUTH_CODES.FINANCE_FLOW_VIEW, AUTH_CODES.FINANCE_FLOW_AUDIT], fields);
    const noFlow = await employee('缺流水码', [AUTH_CODES.FINANCE_BILL_VIEW, AUTH_CODES.FINANCE_FLOW_AUDIT], fields);
    const { bill, flow } = await prepare();
    const header = await storedBill(bill), before = await snapshot(flow);
    expect(await request(full.token, 'GET', `${bills}/${bill.id}`, 200)).toMatchObject({ receivableAmount: '100.00' });
    await request(flowOnly.token, 'GET', `${bills}/${bill.id}`, 403, undefined, undefined, 'FORBIDDEN');
    await single(noFlow.token, flow, 'AUDIT', 403, 'FORBIDDEN');
    expect(await snapshot(flow)).toEqual(before);
    expect(await storedBill(bill)).toEqual(header);
    const next = await checkedSingle(flowOnly, flow, 'AUDIT', visibleAmounts);
    await checkedSingle(full, next, 'REVIEW', visibleAmounts);
    expect(await storedBill(bill)).toEqual(header);
  });
  it('真实迁出部分付款原单：甲店旧行权仍可审，与无证同额旧流对照；仅靠原单者失权', async () => {
    const masked = await employee('甲店财务', [...view, AUTH_CODES.FINANCE_FLOW_AUDIT], { viewHouseJoePrice: false }, 'STORE');
    await inTx(tx => tx.storeFront.create({ data: { companyId, id: transferStoreId, cityId: DEMO_IDS.cityShanghai,
      storeCode: `${prefix}乙`, storeName: `${prefix}迁入店`, houseCodePrefix: '测试-勿用-乙' } }));
    const { bill, flow, housingId } = await prepare();
    movedHousingId = housingId;
    const key = randomUUID();
    keys.push(key);
    const plain = await inTx(tx => tx.financeFlowRecord.create({ data: { companyId, storeId, serialNumber: `${prefix}无证`,
      tradeDirection: 'PAYABLE', tradeAmount: '20.00', transactionAt: '2032-01-01T12:00:00Z', paymentMethodCode: 'cash', idempotencyKey: key } }));
    expect(await lookup(reviewer.token, flow)).toMatchObject([{ id: flow.id }]);
    expect(await request(admin, 'POST', '/api/v1/housings/transfer-store', 200, {
      transferType: 1, businessType: 'WHOLE', beforeStoreId: storeId, afterStoreId: transferStoreId, housingIds: [housingId],
    })).toMatchObject({ transferredHousingCount: 1 });
    const header = await storedBill(bill), before = await snapshot(flow);
    expect(header).toMatchObject({ storeId: transferStoreId, billStatus: 'PARTIAL' });
    expect(before.row.storeId).toBe(storeId);
    await single(reviewer.token, flow, 'AUDIT', 404, 'NOT_FOUND');
    expect(await snapshot(flow)).toEqual(before);
    for (const f of [flow, plain]) {
      const next = await checkedSingle(masked, f, 'AUDIT', hiddenAmounts);
      await checkedSingle({ token: admin, memberId: DEMO_IDS.memberAlphaAdmin }, next, 'REVIEW', visibleAmounts);
    }
    expect(await storedBill(bill)).toEqual(header);
    expect([header.receivableAmount, header.realAmount, header.debtAmount].map(n => n.toFixed(2))).toEqual(['100.00', '20.00', '80.00']);
  });
  it('三级分别由无旧授权的同组员工推进；错权、跳级、旧版本不落账', async () => {
    const { bill, flow } = await prepare();
    const before = await snapshot(flow);
    const header = await storedBill(bill);
    expect(before.row).toMatchObject({ auditorMemberId: null, reviewerMemberId: null, cashierMemberId: null, finalAuditorMemberId: null });
    expect(await lookup(reader.token, flow)).toMatchObject([{ id: flow.id }]);
    await single(auditor.token, flow, 'FINAL_AUDIT', 403, 'FORBIDDEN');
    for (const [actor, stage] of [[reader, 'AUDIT'], [cashier, 'REVIEW'], [auditor, 'CASHIER']] as const) {
      await single(actor.token, flow, stage, 403, 'FORBIDDEN');
      await batch(actor.token, [flow.id], stage, 403);
      await head(bill, flow);
      expect(await snapshot(flow)).toEqual(before);
      expect(await storedBill(bill)).toEqual(header);
    }
    await single(reviewer.token, flow, 'REVIEW', 409, 'STATE_TRANSITION_INVALID');
    expect(await snapshot(flow)).toEqual(before);
    expect(await storedBill(bill)).toEqual(header);
    await head(bill, flow);
    let current = flow;
    for (const [actor, stage, status, member, time] of [
      [auditor, 'AUDIT', 'auditStatus', 'auditorMemberId', 'auditedAt'],
      [reviewer, 'REVIEW', 'reviewStatus', 'reviewerMemberId', 'reviewedAt'],
      [cashier, 'CASHIER', 'cashierStatus', 'cashierMemberId', 'cashierConfirmedAt'],
    ] as const) {
      const { row, logs } = await snapshot(current);
      expect([row.auditorMemberId, row.reviewerMemberId, row.cashierMemberId, row.finalAuditorMemberId]).not.toContain(actor.memberId);
      expect(await lookup(actor.token, flow)).toMatchObject([{ id: flow.id, version: current.version }]);
      if (stage === 'REVIEW') {
        await single(actor.token, flow, stage, 409, 'VERSION_CONFLICT');
        expect(await snapshot(flow)).toEqual({ row, logs });
        expect(await storedBill(bill)).toEqual(header);
        await head(bill, flow);
      }
      current = await single(actor.token, current, stage, 200);
      expect(current).toMatchObject({ id: flow.id, version: row.version + 1, [status]: 'APPROVED' });
      const after = await snapshot(flow);
      expect(after.row).toMatchObject({ [status]: 'APPROVED', [member]: actor.memberId, [time]: expect.any(Date),
        ...(stage === 'CASHIER' && { finalAuditStatus: 'SKIPPED' }) });
      expect(after.logs).toHaveLength(logs.length + 1);
      expect(after.logs.at(-1)).toMatchObject({ actionCode: `FLOW_${stage}_APPROVED`, actorMemberId: actor.memberId });
      await head(bill, flow);
      expect(await storedBill(bill)).toEqual(header);
    }
    const last = await payStage(admin, await request<Bill>(admin, 'GET', `${bills}/${bill.id}`, 200), '80.00');
    const paid = await request<{ flows: Flow[] }>(admin, 'GET', `${bills}/${bill.id}`, 200);
    expect(paid).toMatchObject({ billStatus: 'SETTLED', receivableAmount: '100.00', realAmount: '100.00', debtAmount: '0.00' });
    expect(paid.flows).toHaveLength(2);
    expect(paid.flows).toEqual(expect.arrayContaining([expect.objectContaining({ id: flow.id, allocatedAmount: '-20.00' }),
      expect.objectContaining({ id: last.id, allocatedAmount: '-80.00' })]));
    const lastChild = await request<Flow>(admin, 'POST', `${flows}/${last.id}/reverse`, 200, {
      version: last.version, reverseReason: `${prefix}冲回续付`,
    });
    await head(bill, flow);
    // 原单仍有 20 元有效付款，单靠凭据不能审已冲的 80；有旧行权者按原状态机推进。
    const partial = await storedBill(bill), lastHistory = await snapshot(last);
    expect(lastHistory.row).toMatchObject({ isReversed: true, auditStatus: 'PENDING' });
    await single(reviewer.token, lastHistory.row, 'AUDIT', 404, 'NOT_FOUND');
    expect(await snapshot(last)).toEqual(lastHistory);
    const advanced = await single(admin, lastHistory.row, 'AUDIT', 200);
    expect(advanced).toMatchObject({ id: last.id, version: lastHistory.row.version + 1,
      auditStatus: 'APPROVED', isReversed: true, ...visibleAmounts, tradeAmount: '80.00' });
    const after = await snapshot(last);
    expect(after.row).toMatchObject({ auditorMemberId: DEMO_IDS.memberAlphaAdmin, auditedAt: expect.any(Date), version: advanced.version });
    expect(after.logs).toHaveLength(lastHistory.logs.length + 1);
    expect(after.logs.at(-1)).toMatchObject({ actionCode: 'FLOW_AUDIT_APPROVED', actorMemberId: DEMO_IDS.memberAlphaAdmin });
    expect(await storedBill(bill)).toEqual(partial);
    const reversed = await request<Flow>(admin, 'POST', `${flows}/${flow.id}/reverse`, 200, {
      version: current.version, reverseReason: `${prefix}冲回付款`,
    });
    await head(bill);
    expect(await batch(admin, [flow.id, reversed.id], 'AUDIT')).toEqual({ advancedCount: 0, errors: [] });
    await head(bill);
    const reopened = await storedBill(bill);
    for (const [original, child, amount] of [[flow, reversed, '20.00'], [last, lastChild, '80.00']] as const) {
      expect(child).toMatchObject({ natureCode: 'REVERSAL', tradeDirection: 'PAYABLE', tradeAmount: amount, reversedFromFlowId: original.id });
      const uri = `${flows}?keyword=${encodeURIComponent(original.serialNumber)}&natureCode=`;
      expect(await request(admin, 'GET', `${uri}NORMAL`, 200)).toEqual([]);
      const history = await request<Flow[]>(admin, 'GET', `${uri}REVERSAL`, 200);
      expect(history.map(f => f.id).sort()).toEqual([original.id, child.id].sort());
      const previous = await snapshot(child);
      await single(admin, child, 'AUDIT', 409, 'STATE_TRANSITION_INVALID');
      // 同组但无旧行权，冲正不能靠原付款凭据补权。
      await single(reviewer.token, child, 'AUDIT', 404, 'NOT_FOUND');
      expect(await snapshot(child)).toEqual(previous);
      expect(await storedBill(bill)).toEqual(reopened);
    }
  });
  it('同店他组日志操作人、另一可选店、异企业均查空、404／跳过；同批两笔提交且不重复计数', async () => {
    const a = await prepare(), b = await prepare(), other = await prepare(true);
    const checkOutside = async (token: string, p: typeof a) => {
      const before = await snapshot(p.flow);
      const header = await storedBill(p.bill);
      expect(await lookup(token, p.flow)).toEqual([]);
      await single(token, p.flow, 'AUDIT', 404, 'NOT_FOUND');
      expect(await batch(token, [p.flow.id], 'AUDIT')).toEqual({ advancedCount: 0, errors: [] });
      expect(await snapshot(p.flow)).toEqual(before);
      expect(await storedBill(p.bill)).toEqual(header);
      await head(p.bill, p.flow);
    };
    await checkOutside(auditor.token, other);
    await switchStore(auditor.token, DEMO_IDS.storeXuhui);
    try { await checkOutside(auditor.token, a); } finally { await switchStore(auditor.token, storeId); }
    await checkOutside(await login('admin@demo.local', DEMO_IDS.companyBeta), a);
    const ids = [a.flow.id, other.flow.id, b.flow.id, a.flow.id];
    const unchanged = await snapshot(other.flow);
    expect(await batch(auditor.token, ids, 'AUDIT')).toEqual({ advancedCount: 2, errors: [] });
    expect(await batch(auditor.token, ids, 'AUDIT')).toEqual({ advancedCount: 0, errors: [] });
    expect(await snapshot(other.flow)).toEqual(unchanged);
    for (const p of [a, b]) {
      const { row, logs } = await snapshot(p.flow);
      expect(row).toMatchObject({ auditStatus: 'APPROVED', auditorMemberId: auditor.memberId, version: p.flow.version + 1 });
      expect(logs).toMatchObject([{ actionCode: 'FLOW_AUDIT_APPROVED' }]);
      await head(p.bill, p.flow);
    }
  });
  it('单项审计 INSERT 失败回滚该项，后项仍能提交；与前置未过分别核对', async () => {
    const bad = await prepare(), good = await prepare();
    const before = await snapshot(bad.flow);
    failAuditFor = bad.flow.id;
    try {
      const result = await batch(auditor.token, [bad.flow.id, good.flow.id], 'AUDIT');
      expect(result).toEqual({ advancedCount: 1, errors: [{ flowId: bad.flow.id, message: expect.stringMatching(/too long/i) }] });
    } finally { failAuditFor = undefined; }
    expect(await snapshot(bad.flow)).toEqual(before);
    expect(await snapshot(good.flow)).toMatchObject({ row: { auditStatus: 'APPROVED', auditorMemberId: auditor.memberId,
      auditedAt: expect.any(Date), version: good.flow.version + 1 }, logs: [{ actionCode: 'FLOW_AUDIT_APPROVED' }] });
    for (const p of [bad, good]) await head(p.bill, p.flow);
    expect(await batch(reviewer.token, [bad.flow.id, good.flow.id], 'REVIEW')).toEqual({
      advancedCount: 1, errors: [{ flowId: bad.flow.id, message: 'AUDIT must pass before REVIEW' }],
    });
    expect(await snapshot(bad.flow)).toEqual(before);
    for (const p of [bad, good]) await head(p.bill, p.flow);
    const rejected = await request<Flow>(auditor.token, 'POST', `${flows}/${bad.flow.id}/audit-transition`, 200,
      { stage: 'AUDIT', decision: 'REJECTED', version: bad.flow.version, comment: `${prefix}驳回` });
    const rejectedState = await snapshot(bad.flow);
    expect(rejectedState).toMatchObject({ row: { auditStatus: 'REJECTED', auditorMemberId: auditor.memberId },
      logs: [{ actionCode: 'FLOW_AUDIT_REJECTED', afterState: { comment: `${prefix}驳回` } }] });
    await head(bad.bill, bad.flow);
    await single(reviewer.token, rejected, 'REVIEW', 409, 'STATE_TRANSITION_INVALID');
    expect(await snapshot(bad.flow)).toEqual(rejectedState);
    await head(bad.bill, bad.flow);
  });
});

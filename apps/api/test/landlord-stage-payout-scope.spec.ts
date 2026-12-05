import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AUTH_CODES, buildDefaultPositionCorePermissions } from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { addMoney, encryptPii, hashPassword, hmacBlindIndex, maskPhone, REDACTED_MONEY as hidden } from '@mengine/domain-rules';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { OperationsService } from '../src/modules/operations/operations.service';

const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong, groupId = randomUUID();
const prefix = `测试-勿用-${randomUUID().replaceAll('-', '').slice(0, 16)}-`;
const flows = '/api/v1/finance/flows', bills = '/api/v1/finance/bills';
type Flow = { id: string; serialNumber: string; version: number };
type Bill = { id: string; version: number; billTerm: string; contractId: string };
type Actor = { token: string; memberId: string };
type Order = { id: string; orderNo: string; financeFlowId: string; orderStatus: string };
type Summary = { totalCount: number; totalActualAmount: string };
const payouts = '/api/v1/finance/payouts';
const amounts = { shouldAmount: '20.00', platformFee: '0.00', channelFee: '0.00', finalNetAmount: '20.00' };
const hiddenFour = { shouldAmount: hidden, platformFee: hidden, channelFee: hidden, finalNetAmount: hidden };
const reportUrl = '/api/v1/reports/summary';
function totals(count: number, principal: string, fee: string) {
  return { totalCount: count, totalShouldAmount: principal, totalPlatformFee: fee, totalChannelFee: fee,
    totalFinalNetAmount: principal, totalPayableAmount: principal, totalActualAmount: principal,
    totalBillAmount: principal, totalPayeeServiceFee: fee, totalServiceFee: fee };
}
const view = [AUTH_CODES.FINANCE_FLOW_VIEW, AUTH_CODES.FINANCE_BILL_VIEW];

describe('无明细房东分期立即代付 HTTP', () => {
  let app: NestFastifyApplication, db: TenantPrismaService, admin: string;
  let writer: Actor, full: Actor, noFlow: Actor, noBill: Actor, colleague: Actor, reader: Actor;
  const housingIds: string[] = [], keys: string[] = [], users: string[] = [], roles: string[] = [];
  let nextHouse = 0;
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
  async function employee(label: string, codes: string[], viewHouseJoePrice = false,
    tenantAmounts?: { viewLeasePrice: boolean; viewTenantsDepositMoney: boolean }) {
    const fieldMaskingConfig = { viewHouseJoePrice, viewHouseDepositMoney: true, ...tenantAmounts };
    const name = `${prefix}${label}`, username = `${name}@example.invalid`, phone = `000${randomInt(10000000, 100000000)}`;
    const user = await db.runtime.userAccount.create({ data: { username, realName: name,
      passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!), phoneEncrypted: encryptPii(phone),
      phoneHash: hmacBlindIndex(phone), phoneMasked: maskPhone(phone) } });
    users.push(user.id);
    const member = await inTx(async tx => {
      const role = await tx.positionRole.create({ data: { companyId, roleCode: name, roleName: name, dataRange: 'GROUP',
        fieldMaskingConfig,
        corePermissions: buildDefaultPositionCorePermissions(true) as unknown as Prisma.InputJsonValue,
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
    expect(me).toMatchObject({ isSuperManager: false, memberId: member.id, groupId, storeId, dataRange: 'GROUP',
      fieldMaskingConfig });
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
    await inTx(tx => tx.storeGroup.create({ data: { id: groupId, companyId, storeId, groupName: `${prefix}代付组` } }));
    const codes = [...view, AUTH_CODES.FINANCE_PAYOUT_MANAGE, AUTH_CODES.FINANCE_BILL_SETTLE];
    writer = await employee('代付', codes);
    full = await employee('金额', codes, true);
    noFlow = await employee('无流水查看', codes.filter(c => c !== AUTH_CODES.FINANCE_FLOW_VIEW), true);
    noBill = await employee('无账单查看', codes.filter(c => c !== AUTH_CODES.FINANCE_BILL_VIEW), true);
    colleague = await employee('核销', [...view, AUTH_CODES.FINANCE_BILL_SETTLE], true);
    reader = await employee('只读', view, true);
  });
  afterEach(async () => {
    if (!db) return;
    const { cleanup } = await import(path.resolve(__dirname, '../../../scripts/post-deploy/cleanup-fixtures.mjs'));
    await inTx(async tx => {
      const original = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: { in: keys } }, select: { id: true } });
      const ids = original.map(f => f.id);
      const children = { companyId, reversedFromFlowId: { in: ids } };
      const all = [...ids, ...(await tx.financeFlowRecord.findMany({ where: children, select: { id: true } })).map(f => f.id)];
      const orders = { companyId, financeFlowId: { in: all }, payeeName: `${prefix}收款` };
      const outbox = { companyId, aggregateId: { in: all } };
      await tx.entrustPayoutOrder.deleteMany({ where: orders });
      await tx.auditTodoAlert.deleteMany({ where: { companyId, entityId: { in: all }, alertType: 'FLOW_REVERSED' } });
      await tx.domainOutboxEvent.deleteMany({ where: outbox });
      await tx.financeFlowAllocation.deleteMany({ where: { companyId, flowId: { in: ids } } });
      await tx.financeFlowRecord.deleteMany({ where: children });
      await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: ids } } });
      expect(await cleanup(tx, { prefix, housingIds })).toBeTruthy();
      expect(await tx.entrustPayoutOrder.count({ where: orders })).toBe(0);
      expect(await tx.financeFlowRecord.count({ where: { companyId, id: { in: all } } })).toBe(0);
      expect(await tx.domainOutboxEvent.count({ where: outbox })).toBe(0);
    });
    keys.length = 0;
    housingIds.length = 0;
  });
  afterAll(async () => {
    try {
      if (db) {
        await inTx(async tx => {
          await tx.companyMember.deleteMany({ where: { companyId, userId: { in: users } } });
          await tx.positionRole.deleteMany({ where: { companyId, id: { in: roles } } });
          await tx.storeGroup.deleteMany({ where: { companyId, id: groupId } });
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
  async function registerHouse(otherGroup = false) {
    const label = `${prefix}${++nextHouse}`;
    const house = await request<{ id: string; landlordContractId: string }>(admin, 'POST', '/api/v1/housings/register', 201, {
      storeId, groupId: otherGroup ? DEMO_IDS.groupPudongB : groupId, communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD', houseCode: label, doorNumber: label, roomCount: 1,
      defaultPricingAmount: '100.00', landlordNature: 'PERSONAL', landlordName: `${label}房东`,
      landlordPhone: `138${randomInt(10000000, 100000000)}`, hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31',
      joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
    });
    housingIds.push(house.id);
    return { house, label };
  }
  async function prepare(otherGroup = false) {
    const { house, label } = await registerHouse(otherGroup);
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
    return { bill, flow, housingId: house.id, setHelper };
  }
  const lookup = (token: string, f: Flow) => request<Flow[]>(token, 'GET', `${flows}?cashierStatus=PENDING&keyword=${encodeURIComponent(f.serialNumber)}`, 200);
  const submit = (token: string, f: Flow, status: number, key: string = randomUUID(), store: string = storeId) =>
    request<Order>(token, 'POST', payouts, status, {
      financeFlowId: f.id, walletId: DEMO_IDS.walletAlpha, storeId: store, publicTag: 'PRIVATE_PERSON',
      shouldAmount: '20.00', platformFee: '0.00', channelFee: '0.00',
      payeeName: `${prefix}收款`, bankName: `${prefix}银行`, bankAccountNo: '0000000000000000',
    }, key);
  async function list(token: string) {
    const res = await app.inject({ method: 'GET', url: `${payouts}?pageSize=100`, headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    const { data, meta } = res.json();
    expect(data).toHaveLength(Math.min(meta.pagination.total, 100));
    return data as Order[];
  }
  const summary = (token: string, successOnly: boolean) => request<Summary>(token, 'GET', `${payouts}/summary${successOnly ? '?successOnly=true' : ''}`, 200);
  async function workbook(token: string, url: string) {
    const response = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
    expect(response.statusCode).toBe(200);
    return XLSX.utils.sheet_to_json<Record<string, unknown>>(XLSX.read(response.rawPayload).Sheets['第1页']);
  }
  const counts = (company: string = companyId) => db.withTenant(company, async tx => ({
    orders: await tx.entrustPayoutOrder.count(), audits: await tx.financialAuditLog.count({ where: { actionCode: 'ENTRUST_PAYOUT_SUBMITTED' } }),
  }));
  it.each(['无支出字段权', '有支出字段权'])('%s 员工首次入队，合法重放只记一次；逐态查同单、导出、核汇总和账头', async permission => {
    const { bill, flow } = await prepare(), key = randomUUID();
    for (const actor of [writer, full]) expect(await lookup(actor.token, flow)).toMatchObject([{
      id: flow.id, serialNumber: flow.serialNumber, tradeAmount: actor === writer ? hidden : '20.00',
    }]);
    const before = await counts();
    for (const actor of [writer, full]) for (const only of [true, false]) {
      expect(await summary(actor.token, only)).toEqual(totals(0, '0.00', '0.00'));
    }
    const creator = permission === '无支出字段权' ? writer : full;
    const order = await submit(creator.token, flow, 201, key);
    expect(order).toMatchObject({ ...(creator === writer ? hiddenFour : amounts), financeFlowId: flow.id, orderStatus: 'QUEUED' });
    await request(noBill.token, 'GET', `${bills}/${bill.id}`, 403);
    await request(noBill.token, 'GET', reportUrl, 403);
    for (const status of ['QUEUED', 'SUCCESS', 'BANK_RETURNED_FAILED'] as const) {
      if (status !== 'QUEUED') await inTx(tx => tx.entrustPayoutOrder.update({ where: { id: order.id }, data: { orderStatus: status } }));
      for (const actor of [writer, full, noBill]) {
        const four = actor === writer ? hiddenFour : amounts;
        expect(await submit(actor.token, flow, 201, key)).toMatchObject({ ...four, id: order.id, orderNo: order.orderNo, orderStatus: status });
        expect((await list(actor.token)).filter(o => o.id === order.id)).toMatchObject([{
          ...four, orderNo: order.orderNo, financeFlowId: flow.id, orderStatus: status, actualAmount: four.shouldAmount,
          payableAmount: four.finalNetAmount, serviceFee: four.platformFee, payeeServiceFee: four.platformFee, billAmount: four.finalNetAmount,
        }]);
        for (const only of [true, false]) {
          const counted = !only || status === 'SUCCESS';
          expect(await summary(actor.token, only)).toEqual(counted ? totals(1, four.shouldAmount, four.platformFee) : totals(0, '0.00', '0.00'));
        }
      }
      await head(bill, flow);
    }
    for (const actor of [writer, full, noBill]) {
      const rows = await workbook(actor.token, `${payouts}/export`);
      const [sum, fee] = actor === writer ? [hidden, hidden] : [20, 0];
      expect(rows.filter(row => row['代付单号'] === order.orderNo)).toMatchObject([{ 应代付金额: sum, 平台服务费: fee, 渠道手续费: fee, 最终实付净额: sum }]);
    }
    for (const actor of [reader, full, writer, noBill]) for (const mode of ['summary', 'items']) {
      const rows = await workbook(actor.token, `${flows}/export?viewMode=${mode}&cashierStatus=PENDING&keyword=${encodeURIComponent(flow.serialNumber)}`);
      expect(rows).toMatchObject([{ 财务流水号: flow.serialNumber, 实付金额: actor === writer ? hidden : 20,
        代付摘要: `${order.orderNo}(¥${actor === reader || actor === writer ? hidden : '20'})` }]);
      if (mode === 'summary' && actor === noBill) expect(rows[0]['应收付金额']).toBe(hidden);
    }
    expect(await counts()).toEqual({ orders: before.orders + 1, audits: before.audits + 1 });
    expect(await inTx(tx => tx.financialAuditLog.count({ where: { entityId: order.id, actionCode: 'ENTRUST_PAYOUT_SUBMITTED' } }))).toBe(1);
    const reversed = await request<Flow>(admin, 'POST', `${flows}/${flow.id}/reverse`, 200, { version: flow.version, reverseReason: `${prefix}冲回首期` });
    await head(bill);
    for (const originalOrReversal of [flow, reversed]) await submit(writer.token, originalOrReversal, 403);
    expect(await counts()).toEqual({ orders: before.orders + 1, audits: before.audits + 1 });
  });
  it('有普通分摊的成功单：仅撤流水查看码仍可查订单；报表两项独立验管理码和支出权', async () => {
    const { housingId } = await prepare();
    // 用本组普通分摊授予行权，避免把报表未计入的分期单误作金额遮蔽。
    async function allocatedOrder(label: string, shouldAmount: string, platformFee: string, channelFee: string, day: string) {
      const name = `${prefix}${label}`, date = new Date(`${day}T12:00:00Z`), payKey = randomUUID();
      keys.push(payKey);
      const flow = await inTx(async tx => {
        const subject = await tx.feeSubject.findFirstOrThrow({ where: { tradeDirection: 'PAYABLE', isActive: true } });
        const bill = await tx.financeBill.create({ data: { companyId, storeId, housingId, billCode: name, sourceType: 'MANUAL_ENTRY',
          tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD', counterpartyName: name, tradeDate: date,
          receivableAmount: shouldAmount, realAmount: shouldAmount, billStatus: 'SETTLED' } });
        const item = await tx.financeBillItem.create({ data: { companyId, billId: bill.id, billItemCode: name, feeSubjectId: subject.id,
          level1Code: subject.groupCode, level2Code: subject.subjectCode, tradeDirection: 'PAYABLE', itemTradeDate: date,
          amount: shouldAmount, realAmount: shouldAmount } });
        const flow = await tx.financeFlowRecord.create({ data: { companyId, storeId, serialNumber: name, tradeDirection: 'PAYABLE',
          tradeAmount: shouldAmount, payeeServiceFee: '0.35', paymentMethodCode: 'cash', transactionAt: date, idempotencyKey: payKey } });
        await tx.financeFlowAllocation.create({ data: { companyId, flowId: flow.id, billId: bill.id, billItemId: item.id, allocatedAmount: shouldAmount } });
        return flow;
      });
      const order = await request<Order>(noBill.token, 'POST', payouts, 201, {
        financeFlowId: flow.id, walletId: DEMO_IDS.walletAlpha, storeId, publicTag: 'PRIVATE_PERSON', shouldAmount, platformFee, channelFee,
        payeeName: `${prefix}收款`, bankName: `${prefix}银行`, bankAccountNo: '0000000000000000',
      });
      expect(order).toMatchObject({ shouldAmount, platformFee, channelFee, financeFlowId: flow.id, orderStatus: 'QUEUED' });
      await inTx(tx => tx.entrustPayoutOrder.update({ where: { id: order.id }, data: { orderStatus: 'SUCCESS', createdAt: date } }));
      return { order, flow };
    }
    const { order, flow } = await allocatedOrder('流水费', '30.00', '1.20', '0.80', '2032-01-01');
    expect(order).toMatchObject({ finalNetAmount: '28.00' });
    await request(noFlow.token, 'GET', flows, 403);
    for (const fee of ['0.35', '0.00']) {
      if (fee === '0.00') await inTx(tx => tx.financeFlowRecord.update({ where: { id: flow.id }, data: { payeeServiceFee: fee } }));
      for (const actor of [full, noFlow]) {
        const payeeServiceFee = actor === full ? fee : hidden;
        const billAmount = actor === noFlow ? hidden : fee === '0.35' ? '28.35' : '28.00';
        expect(await list(actor.token)).toMatchObject([{ id: order.id, orderNo: order.orderNo, payableAmount: '28.00', payeeServiceFee, billAmount }]);
        for (const only of [true, false]) expect(await summary(actor.token, only)).toEqual({
          totalCount: 1, totalShouldAmount: '30.00', totalPlatformFee: '1.20', totalChannelFee: '0.80', totalFinalNetAmount: '28.00',
          totalPayableAmount: '28.00', totalServiceFee: '2.00', totalActualAmount: '30.00', totalPayeeServiceFee: payeeServiceFee, totalBillAmount: billAmount,
        });
      }
    }
    const { order: reportOrder } = await allocatedOrder('报表', '5200.00', '26.00', '15.60', '2032-02-01');
    expect(reportOrder).toMatchObject({ finalNetAmount: '5158.40' });
    for (const actor of [full, writer, colleague]) {
      const data = await request(actor.token, 'GET', `${reportUrl}?storeId=${storeId}&startDate=2032-02-01&endDate=2032-02-01`, 200);
      expect(data).toMatchObject({ financeSummary: { payoutSuccessNetTotal: actor === full ? '5158.40' : hidden,
        payoutFeeTotal: actor === full ? '41.60' : hidden } });
    }
  });
  it('同店凌晨收付和成功代付只贡献给上海 5 日：按原流水号、代付单号对账', async () => {
    type Report = Awaited<ReturnType<OperationsService['getReportsSummary']>>;
    const day = '2026-12-05', prev = '2026-12-04', at = '2026-12-04T17:00:00Z';
    const report = async (token: string, start: string, end = start) =>
      (await request<Report>(token, 'GET', `${reportUrl}?storeId=${storeId}&startDate=${start}&endDate=${end}`, 200)).financeSummary;
    const { house } = await registerHouse();
    const before = { prev: await report(admin, prev), day: await report(admin, day), limitedPrev: await report(writer.token, prev),
      limitedDay: await report(writer.token, day) };
    async function settle(tradeDirection: 'RECEIVABLE' | 'PAYABLE', amount: string) {
      const subject = await inTx(tx => tx.feeSubject.findFirstOrThrow({ where: { tradeDirection, isActive: true } }));
      const party = tradeDirection === 'PAYABLE' ? 'LANDLORD' : 'TENANT';
      const bill = await request<Bill>(admin, 'POST', bills, 201, { storeId, housingId: house.id,
        tradeDirection, sourceType: 'MANUAL_ENTRY', counterpartyType: party, counterpartyName: `${prefix}报表${party}`,
        tradeDate: day, items: [{ feeSubjectId: subject.id, itemTradeDate: day, amount, costBearingParty: party }] });
      const key = randomUUID();
      keys.push(key);
      const flow = await request<Flow>(admin, 'POST', `${bills}/${bill.id}/settle`, 200, {
        version: bill.version, tradeAmount: amount, paymentMethodCode: 'cash', transactionAt: at,
        evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
      }, key);
      expect(await lookup(full.token, flow)).toMatchObject([{ id: flow.id, serialNumber: flow.serialNumber }]);
      expect(await request(writer.token, 'GET', `${bills}/${bill.id}`, 200))
        .toMatchObject({ receivableAmount: hidden, realAmount: hidden, debtAmount: hidden });
      return flow;
    }
    await settle('RECEIVABLE', '40.00');
    const paid = await settle('PAYABLE', '30.00');
    const fees = { shouldAmount: '30.00', platformFee: '1.20', channelFee: '0.80' };
    const order = await request<Order>(full.token, 'POST', payouts, 201, {
      storeId, walletId: DEMO_IDS.walletAlpha, publicTag: 'PRIVATE_PERSON', financeFlowId: paid.id, ...fees,
      payeeName: `${prefix}收款`, bankName: `${prefix}银行`, bankAccountNo: '0000000000000000',
    });
    const batchNo = `${prefix}凌晨`;
    await inTx(tx => tx.entrustPayoutOrder.update({ where: { companyId, id: order.id }, data: {
      batchNo, orderStatus: 'SUCCESS', createdAt: new Date(at), actualPaidAt: new Date('2026-12-05T17:12:34Z'),
    } }));
    for (const token of [admin, writer.token]) {
      const listed = await request<Order[]>(token, 'GET', `${payouts}?storeId=${storeId}&batchNo=${encodeURIComponent(batchNo)}`, 200);
      expect(listed).toMatchObject([{ ...(token === admin ? { ...fees, finalNetAmount: '28.00' } : hiddenFour), id: order.id, orderNo: order.orderNo,
        financeFlowId: paid.id, flowSerialNumber: paid.serialNumber, orderStatus: 'SUCCESS',
        createdAt: '2026-12-05 01:00', actualPaidAt: '2026-12-06 01:12' }]);
    }
    expect(await report(admin, prev)).toEqual(before.prev);
    expect(await report(writer.token, prev)).toEqual(before.limitedPrev);
    const expectedDay = (base: Report['financeSummary'], limited: boolean) => ({
      ...base,
      receivableTotal: limited ? hidden : addMoney(base.receivableTotal, '40.00'),
      receivableSettled: limited ? hidden : addMoney(base.receivableSettled, '40.00'),
      receivableDebt: limited ? hidden : base.receivableDebt,
      payableTotal: limited ? hidden : addMoney(base.payableTotal, '30.00'),
      payableSettled: limited ? hidden : addMoney(base.payableSettled, '30.00'),
      payableDebt: limited ? hidden : base.payableDebt,
      validFlowCount: base.validFlowCount + 2,
      payoutSuccessNetTotal: limited ? hidden : addMoney(base.payoutSuccessNetTotal, '28.00'),
      payoutFeeTotal: limited ? hidden : addMoney(base.payoutFeeTotal, '2.00'),
    });
    expect(await report(admin, day)).toEqual(expectedDay(before.day, false));
    expect(await report(writer.token, day)).toEqual(expectedDay(before.limitedDay, true));
    expect(await report(admin, day, prev)).toEqual({ receivableTotal: '0.00', receivableSettled: '0.00', receivableDebt: '0.00',
      payableTotal: '0.00', payableSettled: '0.00', payableDebt: '0.00', validFlowCount: 0, payoutSuccessNetTotal: '0.00', payoutFeeTotal: '0.00' });
    expect(await report(admin, '2026-02-30')).toEqual(await report(admin, '2026-03-02'));
    await request(admin, 'GET', `${reportUrl}?storeId=${storeId}&startDate=bad`, 500, undefined, undefined, 'INTERNAL_ERROR');
  });
  it('财务报表部分核销：同组按账单字段权分侧汇总，混有隐藏贡献时不返回金额', async () => {
    type Report = Awaited<ReturnType<OperationsService['getReportsSummary']>>;
    const both = await employee('报表收付', view, true, { viewLeasePrice: true, viewTenantsDepositMoney: true });
    const recOnly = await employee('报表租金', view, false, { viewLeasePrice: true, viewTenantsDepositMoney: false });
    const payOnly = await employee('报表房东', view, true, { viewLeasePrice: false, viewTenantsDepositMoney: false });
    const neither = await employee('报表唯读', view, false, { viewLeasePrice: false, viewTenantsDepositMoney: false });
    const { house } = await registerHouse();
    const outside = await registerHouse(true);
    const day = '2032-01-19', mixed = '2032-01-20', empty = '2032-01-21';
    const report = async (token: string, startDate: string, endDate = startDate) =>
      (await request<Report>(token, 'GET', `${reportUrl}?storeId=${storeId}&startDate=${startDate}&endDate=${endDate}`, 200)).financeSummary;
    const detail = (actor: Actor, id: string) => request(actor.token, 'GET', `${bills}/${id}`, 200);
    const billAmounts = (receivableAmount: string, realAmount: string, debtAmount: string) => ({ receivableAmount, realAmount, debtAmount });
    async function partial(housingId: string, tradeDirection: 'RECEIVABLE' | 'PAYABLE', tradeDate: string,
      amount: string, settled: string, remark?: string) {
      const subjectKey = tradeDirection === 'RECEIVABLE'
        ? { groupCode: '121', subjectCode: 'rent' }
        : { groupCode: '102', subjectCode: 'landlord_rent' };
      const subject = await inTx(tx => tx.feeSubject.findUniqueOrThrow({
        where: { companyId_groupCode_subjectCode: { companyId, ...subjectKey } },
      }));
      const party = tradeDirection === 'PAYABLE' ? 'LANDLORD' : 'TENANT';
      const bill = await request<Bill>(admin, 'POST', bills, 201, { storeId, housingId, tradeDirection,
        sourceType: 'MANUAL_ENTRY', counterpartyType: party, counterpartyName: `${prefix}报表${party}`, tradeDate,
        items: [{ feeSubjectId: subject.id, itemTradeDate: tradeDate, amount, costBearingParty: party, remark }],
      });
      const key = randomUUID();
      keys.push(key);
      await request<Flow>(admin, 'POST', `${bills}/${bill.id}/settle`, 200, {
        version: bill.version, tradeAmount: settled, paymentMethodCode: 'cash', transactionAt: `${tradeDate}T04:00:00Z`,
        evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
      }, key);
      return bill.id;
    }
    const rec = await partial(house.id, 'RECEIVABLE', day, '96.00', '25.00');
    const pay = await partial(house.id, 'PAYABLE', day, '82.00', '23.00');
    const deposit = await partial(house.id, 'RECEIVABLE', mixed, '57.00', '19.00', `${prefix}押金`);
    const other = await partial(outside.house.id, 'PAYABLE', day, '44.00', '13.00');
    await request(both.token, 'GET', `${bills}/${other}`, 404);
    const hiddenBill = billAmounts(hidden, hidden, hidden);
    const recVisible = { receivableTotal: '96.00', receivableSettled: '25.00', receivableDebt: '71.00' };
    const payVisible = { payableTotal: '82.00', payableSettled: '23.00', payableDebt: '59.00' };
    const recHidden = { receivableTotal: hidden, receivableSettled: hidden, receivableDebt: hidden };
    const payHidden = { payableTotal: hidden, payableSettled: hidden, payableDebt: hidden };
    for (const [actor, canRecv, canPay] of [[both, true, true], [recOnly, true, false],
      [payOnly, false, true], [neither, false, false]] as const) {
      expect(await detail(actor, rec)).toMatchObject(canRecv ? billAmounts('96.00', '25.00', '71.00') : hiddenBill);
      expect(await detail(actor, pay)).toMatchObject(canPay ? billAmounts('82.00', '23.00', '59.00') : hiddenBill);
      expect(await report(actor.token, day)).toMatchObject({ ...(canRecv ? recVisible : recHidden), ...(canPay ? payVisible : payHidden) });
    }
    expect(await detail(both, deposit)).toMatchObject(billAmounts('57.00', '19.00', '38.00'));
    expect(await detail(recOnly, deposit)).toMatchObject(hiddenBill);
    expect(await report(both.token, day, mixed)).toMatchObject({ ...payVisible,
      receivableTotal: '153.00', receivableSettled: '44.00', receivableDebt: '109.00',
    });
    expect(await report(recOnly.token, day, mixed)).toMatchObject({ ...recHidden, ...payHidden });
    const payZero = { payableTotal: '0.00', payableSettled: '0.00', payableDebt: '0.00' };
    expect(await report(recOnly.token, mixed)).toMatchObject({ ...recHidden, ...payZero });
    expect(await report(neither.token, empty)).toMatchObject({ ...payZero,
      receivableTotal: '0.00', receivableSettled: '0.00', receivableDebt: '0.00',
    });
  });

  it('只读、撤协助仅留本人日志、切店和异企业均不能新增或重放；可见的另一流返回 400', async () => {
    const own = await prepare(), second = await prepare(), other = await prepare(true);
    const key = randomUUID(), hiddenKey = randomUUID();
    const order = await submit(admin, own.flow, 201, key);
    const hidden = await submit(writer.token, other.flow, 201, hiddenKey);
    expect(hidden).toMatchObject({ ...hiddenFour, financeFlowId: other.flow.id, orderStatus: 'QUEUED' });
    await other.setHelper(null);
    // 以真实原单范围复查，确认没有同组、管家、房间或房源等候补授权。
    await request(writer.token, 'GET', `${bills}/${other.bill.id}`, 404);
    const before = await counts();
    expect(await lookup(reader.token, own.flow)).toMatchObject([{ id: own.flow.id }]);
    await submit(reader.token, own.flow, 403);
    await submit(reader.token, own.flow, 403, key);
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

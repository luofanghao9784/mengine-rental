import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { buildDefaultPositionCorePermissions } from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone, REDACTED_MONEY as mask } from '@mengine/domain-rules';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { WorkbenchService } from '../src/modules/operations/workbench.service';

type Overview = Awaited<ReturnType<WorkbenchService['getOverview']>>;
type Bill = { id: string; version: number };
type Flow = Bill & { serialNumber: string };
const prefix = `测试-勿用-430-${randomUUID().slice(0, 8)}-`;
const phone = () => `138${randomInt(10000000, 100000000)}`;
const companyId = DEMO_IDS.companyAlpha, storeId = randomUUID(), groupId = randomUUID();
const housingId = randomUUID(), roomId = randomUUID();
const scope = { companyId, storeId };
const finance = '/api/v1/finance', bills = `${finance}/bills`, flows = `${finance}/flows`;
const flags = { viewHouseJoePrice: true, viewHouseDepositMoney: true, viewLeasePrice: true, viewTenantsDepositMoney: true };
const codes = ['finance:flow:audit', 'finance:flow:view', 'finance:bill:view'];
const gate = { companyId_scopeType_scopeId_ruleDomain_ruleKey: { companyId, scopeId: companyId, scopeType: 'COMPANY',
  ruleDomain: 'AUDIT_GATE', ruleKey: 'contract_gates' } } as const;
const users: string[] = [], positions: string[] = [];
let app: NestFastifyApplication, db: TenantPrismaService, admin: string, today: string, txnDate: Date;
let full: string, noFlow: string, noBill: string, noRent: string, noDeposit: string, noFirst: string, noAudit: string;
let auditor: { token: string; memberId: string };
const inTx = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => db.withTenant(companyId, work);
async function request<T>(token: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: object, status = 200) {
  const res = await app.inject({ method, url, headers: { ...(token && { authorization: `Bearer ${token}` }),
    'idempotency-key': randomUUID(), ...(body && { 'content-type': 'application/json' }) }, payload: body && JSON.stringify(body) });
  expect(res.statusCode, `${method} ${url}`).toBe(status);
  return res.json().data as T;
}
async function login(account: string) {
  const r = await request<{ tokens: { accessToken: string } }>('', 'POST', '/api/v1/auth/login',
    { account, companyId, password: process.env.E2E_SEED_PASSWORD });
  const token = r.tokens.accessToken;
  await request(token, 'PUT', '/api/v1/auth/work-context', { mode: 'STORE', storeId });
  return token;
}
async function employee(label: string, missing?: string) {
  const name = prefix + label, number = phone(), username = `${name}@example.invalid`;
  const user = await db.runtime.userAccount.create({ data: { username, realName: name, passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!),
    phoneHash: hmacBlindIndex(number), phoneEncrypted: encryptPii(number), phoneMasked: maskPhone(number) } });
  users.push(user.id);
  const fieldMaskingConfig = { ...flags, ...(missing && missing in flags && { [missing]: false }) };
  const authCodes = codes.filter(c => c !== missing);
  const member = await inTx(async tx => {
    const role = await tx.positionRole.create({ data: { companyId, roleCode: name, roleName: name, dataRange: 'GROUP',
      corePermissions: buildDefaultPositionCorePermissions(true) as unknown as Prisma.InputJsonValue, fieldMaskingConfig,
      // 首页按可见房间统计时，各岗位须同样能看本组他人的已定房，才能单独对比金额权限。
      visibleRangePolicy: { create: { companyId, primaryScopeMode: 'ALL', canSeeOtherDepositStatus: true } } } });
    positions.push(role.id);
    const perms = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: authCodes } } });
    await tx.positionPermission.createMany({ data: perms.map(p => ({ companyId, positionId: role.id, authCode: p.authCode, permissionId: p.id })) });
    return tx.companyMember.create({ data: { ...scope, userId: user.id, positionId: role.id, groupId, userNumber: name, displayName: name } });
  });
  const token = await login(username);
  const me = await request<{ authCodes: string[] }>(token, 'GET', '/api/v1/auth/me');
  expect(me).toMatchObject({ ...scope, memberId: member.id, groupId, dataRange: 'GROUP', isSuperManager: false, fieldMaskingConfig,
    visibleRangePolicy: { canSeeOtherDepositStatus: true },
    workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId } });
  expect(me.authCodes.sort()).toEqual(authCodes.sort());
  return { token, memberId: member.id };
}
const overview = (token: string) => request<Overview>(token, 'GET', '/api/v1/workbench/overview?role=finance');

beforeAll(async () => {
  app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  db = app.get(TenantPrismaService);
  // 两个退款入口使用当前时刻生成 DATE 列；登录前固定在同一上海业务日的中午。
  const businessDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${businessDay}T04:00:00Z`));
  await inTx(async tx => {
    await tx.storeFront.create({ data: { companyId, id: storeId, cityId: DEMO_IDS.cityShanghai, storeCode: prefix, storeName: prefix } });
    await tx.storeGroup.create({ data: { ...scope, id: groupId, groupName: prefix } });
    await tx.housing.create({ data: { ...scope, id: housingId, groupId, communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE', houseCode: prefix, doorNumber: prefix } });
    await tx.room.create({ data: { ...scope, id: roomId, housingId, groupId, businessType: 'WHOLE', houseCode: prefix, roomNumber: prefix, pricingAmount: '100' } });
  });
  admin = await login('admin@demo.local');
  expect(await request(admin, 'GET', '/api/v1/auth/me')).toMatchObject({ companyId, isSuperManager: true, workContext: { currentWorkStoreId: storeId } });
  full = (await employee('全权')).token;
  noFlow = (await employee('缺流水码', 'finance:flow:view')).token;
  noBill = (await employee('缺账单码', 'finance:bill:view')).token;
  noRent = (await employee('缺租金', 'viewLeasePrice')).token;
  noDeposit = (await employee('缺租押', 'viewTenantsDepositMoney')).token;
  noFirst = (await employee('缺首押', 'viewHouseDepositMoney')).token;
  noAudit = (await employee('缺审核码', 'finance:flow:audit')).token;
  auditor = await employee('缺支出', 'viewHouseJoePrice');
});
beforeEach(async () => {
  const base = await overview(full);
  today = base.meta.todayStr;
  txnDate = new Date(`${today}T00:00:00Z`);
  expect(base.financeAnalytics).toMatchObject({ flowStats: { totalCount: 0, incomeAmount: '0.00', payoutAmount: '0.00' },
    monthPayable: { total: '0.00' }, monthReceivable: { total: '0.00' }, depositStats: { earnestBillCount: 0 } });
});

async function stageBill() {
  const number = phone(), name = `${prefix}房东`;
  return inTx(async tx => {
    const contract = await tx.contractTreaty.create({ data: { ...scope, housingId, contractNo: name, rentType: 'LANDLORD_PAYABLE',
      businessType: 'WHOLE', contractType: 'PAPER_ARCHIVE', contractStatus: 'ACTIVE', propertyAddressSnapshot: prefix, houseCodeSnapshot: prefix,
      counterpartyNameSnapshot: name, counterpartyPhoneEncrypted: encryptPii(number), counterpartyPhoneHash: hmacBlindIndex(number),
      counterpartyPhoneMasked: maskPhone(number), rentPrice: '100', contractStart: txnDate, contractEnd: txnDate } });
    const bill = await tx.financeBill.create({ data: { ...scope, housingId, contractId: contract.id, billCode: `${prefix}首期`,
      sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD', counterpartyName: name,
      billTerm: '第1期', tradeDate: txnDate, receivableAmount: '100', debtAmount: '100' } });
    await tx.contractRentStage.create({ data: { companyId, contractId: contract.id, generatedBillId: bill.id,
      payCount: 1, startDate: txnDate, dueDate: txnDate, endDate: txnDate, stageAmount: '100' } });
    return bill;
  });
}
async function rentBill() {
  const subject = await inTx(tx => tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'rent' } }));
  return request<Bill>(admin, 'POST', bills, { storeId, housingId, roomId, tradeDate: today, tradeDirection: 'RECEIVABLE',
    counterpartyType: 'TENANT', counterpartyName: `${prefix}租客`, sourceType: 'MANUAL_ENTRY',
    items: [{ feeSubjectId: subject.id, itemTradeDate: today, amount: '100.00', costBearingParty: 'TENANT' }] }, 201);
}
const settle = (b: Bill, amount = '20.00') => request<Flow>(admin, 'POST', `${bills}/${b.id}/settle`, { version: b.version,
  tradeAmount: amount, paymentMethodCode: 'cash', transactionAt: txnDate.toISOString(), evidencePictureUrls: ['https://example.invalid/测试-勿用.png'] });
function checkFlows(a: Overview['financeAnalytics'], count: number, income: string, expense: string, net: string) {
  expect(a.flowStats).toEqual({ totalCount: count, incomeAmount: income, payoutAmount: expense, netFlowAmount: net });
  expect(a.profitStats).toEqual({ totalIncome: income, totalExpense: expense, netProfit: net });
}
function checkBill(v: Overview, bill: Bill, recv: boolean, total: string, paid: string, debt: string) {
  const a = v.financeAnalytics;
  expect(recv ? a.monthReceivable : a.monthPayable).toEqual({ total, settled: paid, unsettled: debt, badDebt: '0.00' });
  expect(recv ? v.kpis.dueReceivableAmount : v.kpis.duePayableAmount).toBe(debt);
  expect(recv ? a.dueReceivableAging : a.duePayableAging).toEqual({
    totalAmount: debt, todayAmount: debt, d1_3Amount: '0.00', d4_10Amount: '0.00', d10plusAmount: '0.00',
  });
  expect(recv ? a.reminderLists.dueRecv : a.reminderLists.duePay).toMatchObject([{ id: bill.id, amount: debt }]);
}
it('A1/A4：同一首付，操作码与原单首押分别授权，增加收入后仍按方向投影', async () => {
  const bill = await stageBill(), f = await settle(bill);
  const lookup = `${flows}?keyword=${encodeURIComponent(f.serialNumber)}`;
  for (const token of [admin, full, noFlow, noBill, noFirst]) {
    const v = await overview(token);
    const hide = token === noBill || token === noFirst;
    if (token === noBill) await request(token, 'GET', `${bills}/${bill.id}`, undefined, 403);
    else expect(await request(token, 'GET', `${bills}/${bill.id}`)).toMatchObject({ id: bill.id, items: [],
      receivableAmount: hide ? mask : '100.00', realAmount: hide ? mask : '20.00', debtAmount: hide ? mask : '80.00' });
    checkBill(v, bill, false, hide ? mask : '100.00', hide ? mask : '20.00', hide ? mask : '80.00');
    if (token === noFlow) {
      await request(token, 'GET', lookup, undefined, 403);
      await request(token, 'GET', `${flows}/summary`, undefined, 403);
      checkFlows(v.financeAnalytics, 1, '0.00', mask, mask);
    } else {
      expect(await request(token, 'GET', lookup)).toMatchObject([{ id: f.id, serialNumber: f.serialNumber, tradeAmount: '20.00' }]);
      expect(await request(token, 'GET', `${flows}/summary`)).toMatchObject({ totalCount: 1, expenseTotal: '20.00' });
      checkFlows(v.financeAnalytics, 1, '0.00', '20.00', '-20.00');
    }
  }
  await settle(await rentBill(), '80.00');
  checkFlows((await overview(full)).financeAnalytics, 2, '80.00', '20.00', '60.00');
  checkFlows((await overview(noFlow)).financeAnalytics, 2, mask, mask, mask);
  checkFlows((await overview(noRent)).financeAnalytics, 2, mask, '20.00', mask);
});
it('A2：同张租金账单、同笔分摊收款，缺租客租金的月卡和到期行同时遮', async () => {
  const bill = await rentBill();
  const flow = await settle(bill);
  for (const token of [full, admin, noRent]) {
    const hide = token === noRent, v = await overview(token);
    expect(await request(token, 'GET', `${bills}/${bill.id}`)).toMatchObject({ id: bill.id, receivableAmount: hide ? mask : '100.00',
      realAmount: hide ? mask : '20.00', debtAmount: hide ? mask : '80.00', flows: [{ id: flow.id }] });
    checkBill(v, bill, true, hide ? mask : '100.00', hide ? mask : '20.00', hide ? mask : '80.00');
    checkFlows(v.financeAnalytics, 1, hide ? mask : '20.00', '0.00', hide ? mask : '20.00');
  }
});
it.each([false, true])('A3：退款审批开关 %s，同张定金从应收作废到应付，累计格仍只有一笔', async approve => {
  const original = await inTx(tx => tx.businessRuleConfig.findUniqueOrThrow({ where: gate }));
  try {
    await inTx(tx => tx.businessRuleConfig.update({ where: gate, data: {
      rulePayload: { ...original.rulePayload as Prisma.JsonObject, earnestRegister: false, earnestRefund: approve },
    } }));
    const registration = await request<{ billId: string }>(admin, 'POST', `/api/v1/rooms/${roomId}/register-deposit`, {
      counterpartyName: `${prefix}定金租客`, counterpartyPhone: phone(), depositAmount: '80.00', expectedMoveInDate: today,
    });
    expect(registration).toMatchObject({ room: { id: roomId, leaseState: 'RESERVED' }, billId: expect.any(String) });
    const earnest = await inTx(tx => tx.financeBill.findUniqueOrThrow({ where: { id: registration.billId } }));
    expect(earnest).toMatchObject({ ...scope, roomId, sourceType: 'DEPOSIT_EARNEST', tradeDirection: 'RECEIVABLE',
      billStatus: 'PENDING', deletedAt: null, isInvalid: false });
    expect(earnest.receivableAmount.toFixed(2)).toBe('80.00');
    const receipt = await settle(earnest, '80.00');
    expect(await request(admin, 'GET', `${bills}/${earnest.id}`)).toMatchObject({ id: earnest.id, storeId,
      sourceType: 'DEPOSIT_EARNEST', tradeDirection: 'RECEIVABLE', billStatus: 'SETTLED',
      receivableAmount: '80.00', realAmount: '80.00', debtAmount: '0.00', flows: [{ id: receipt.id }] });
    for (const [role, token] of [['超管', admin], ['全权', full], ['缺租押', noDeposit]]) {
      const { monthReceivable, depositStats } = (await overview(token)).financeAnalytics;
      const amount = token === noDeposit ? mask : '80.00';
      expect(monthReceivable.total, role).toBe(amount);
      expect(depositStats, role).toMatchObject({ earnestTotal: amount, earnestBillCount: 1 });
    }
    const r = await request<{ mode: string; earnestBillId: string; approvalId: string; refundBillId: string }>(admin, 'POST',
      `/api/v1/rooms/${roomId}/refund-deposit`, { earnestBillId: earnest.id, refundAmount: '80.00', reason: `${prefix}退还`, refundAccountName: prefix });
    expect(r).toMatchObject({ mode: approve ? 'PENDING_APPROVAL' : 'DIRECT_REFUNDED', earnestBillId: earnest.id });
    if (approve) {
      const approval = await inTx(tx => tx.approvalInstance.findUniqueOrThrow({ where: { id: r.approvalId } }));
      await request(admin, 'POST', `/api/v1/approvals/${approval.id}/decision`, { version: approval.version, decision: 'APPROVE' });
    }
    const refunds = await inTx(tx => tx.financeBill.findMany({ where: { ...scope, roomId, tradeDirection: 'PAYABLE', sourceType: 'DEPOSIT_EARNEST' } }));
    expect(refunds).toHaveLength(1);
    const [bill] = refunds;
    if (!approve) expect(bill.id).toBe(r.refundBillId);
    expect(await inTx(tx => tx.financeBill.findUniqueOrThrow({ where: { id: earnest.id } }))).toMatchObject({ billStatus: 'CANCELLED', isInvalid: true });
    for (const token of [admin, full, noDeposit, noRent]) {
      const hide = token === noDeposit || token === noRent, v = await overview(token);
      const debt = hide ? mask : '80.00';
      expect(await request(token, 'GET', `${bills}/${bill.id}`)).toMatchObject({ id: bill.id, receivableAmount: debt });
      checkBill(v, bill, false, debt, hide ? mask : '0.00', debt);
      expect(v.financeAnalytics.depositStats).toMatchObject({ earnestBillCount: 1, earnestTotal: debt });
    }
  } finally {
    await inTx(tx => tx.businessRuleConfig.update({ where: gate, data: { rulePayload: original.rulePayload as Prisma.InputJsonValue } }));
  }
});

it.each(['单审', '批审'])('#429 保绿：缺支出字段权者本人%s，同号审前审后不获金额权', async method => {
  const bill = await stageBill();
  for (const token of [full, auditor.token]) checkFlows((await overview(token)).financeAnalytics, 0, '0.00', '0.00', '0.00');
  const f = await settle(bill);
  const auditPath = `${flows}/${f.id}/audit-transition`, batchPath = `${flows}/batch-audit-transition`;
  const single = { stage: 'AUDIT', decision: 'APPROVED', version: f.version };
  const batch = { flowIds: [f.id], targetStage: 'AUDIT', decision: 'APPROVED' };
  const row = () => inTx(tx => tx.financeFlowRecord.findUniqueOrThrow({ where: { id: f.id } }));
  const logs = () => inTx(tx => tx.financialAuditLog.findMany({ where: { companyId, entityId: f.id, actionCode: 'FLOW_AUDIT_APPROVED' } }));
  async function compare(status: string) {
    for (const token of [full, auditor.token]) {
      const expense = token === full ? '20.00' : mask;
      expect(await request(token, 'GET', `${flows}?cashierStatus=PENDING&keyword=${encodeURIComponent(f.serialNumber)}`))
        .toMatchObject([{ id: f.id, tradeAmount: expense, auditStatus: status }]);
      checkFlows((await overview(token)).financeAnalytics, 1, '0.00', expense, token === full ? '-20.00' : mask);
    }
  }
  await compare('PENDING');
  await request(noAudit, 'POST', auditPath, single, 403);
  await request(noAudit, 'POST', batchPath, batch, 403);
  expect(await row()).toMatchObject({ auditorMemberId: null, version: f.version });
  expect(await logs()).toEqual([]);
  if (method === '单审') expect(await request(auditor.token, 'POST', auditPath, single))
    .toMatchObject({ id: f.id, version: f.version + 1, auditStatus: 'APPROVED', tradeAmount: mask });
  else expect(await request(auditor.token, 'POST', batchPath, batch)).toEqual({ advancedCount: 1, errors: [] });
  expect(await row()).toMatchObject({ auditorMemberId: auditor.memberId, version: f.version + 1, auditStatus: 'APPROVED' });
  expect(await logs()).toMatchObject([{ actorMemberId: auditor.memberId }]);
  await compare('APPROVED');
});

it('同张首期续付、逐笔冲回：有效支出归零，账单仍有贡献，受限已支零仍遮', async () => {
  const b = await stageBill();
  async function compare(paid: string, debt: string, count: number, net: string) {
    for (const token of [full, noBill]) {
      const v = await overview(token), hidden = token === noBill;
      checkFlows(v.financeAnalytics, count, '0.00', paid, net);
      expect(v.financeAnalytics.monthPayable).toEqual({ total: hidden ? mask : '100.00', settled: hidden ? mask : paid,
        unsettled: hidden ? mask : debt, badDebt: '0.00' });
    }
    checkFlows((await overview(noFlow)).financeAnalytics, count, '0.00', count ? mask : '0.00', count ? mask : '0.00');
  }
  const reverse = async (f: Flow) => expect(await request(admin, 'POST', `${flows}/${f.id}/reverse`,
    { version: f.version, reverseReason: `${prefix}逐笔冲回` })).toMatchObject({ reversedFromFlowId: f.id });
  await compare('0.00', '100.00', 0, '0.00');
  const first = await settle(b);
  await compare('20.00', '80.00', 1, '-20.00');
  const next = await settle(await request<Bill>(admin, 'GET', `${bills}/${b.id}`), '80.00');
  await compare('100.00', '0.00', 2, '-100.00');
  await reverse(next);
  await compare('20.00', '80.00', 1, '-20.00');
  await reverse(first);
  await compare('0.00', '100.00', 0, '0.00');
});

afterEach(async () => {
  if (!db) return;
  await inTx(async tx => {
    const rows = await tx.financeBill.findMany({ where: { ...scope, housingId } });
    const linked = await tx.financeFlowRecord.findMany({ where: scope });
    const approvals = await tx.approvalInstance.findMany({ where: { companyId, bizEntityId: roomId } });
    const contractIds = rows.flatMap(b => b.contractId ? [b.contractId] : []);
    const entityIds = [roomId, ...contractIds, ...[...rows, ...linked, ...approvals].map(r => r.id)];
    await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateId: { in: entityIds } } });
    await tx.auditTodoAlert.deleteMany({ where: { companyId, entityId: { in: entityIds } } });
    await tx.approvalInstance.deleteMany({ where: { companyId, bizEntityId: roomId } });
    await tx.financeFlowRecord.deleteMany({ where: scope });
    await tx.contractRentStage.deleteMany({ where: { companyId, contractId: { in: contractIds } } });
    await tx.financeBill.deleteMany({ where: { ...scope, housingId } });
    await tx.contractTreaty.deleteMany({ where: { ...scope, housingId } });
    // 登记后若断言失败，下一种退款路径仍从空房开始。
    await tx.room.updateMany({ where: { ...scope, id: roomId, leaseState: 'RESERVED' }, data: { leaseState: 'VACANT' } });
  });
});
afterAll(async () => {
  try {
    if (admin) await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { authorization: `Bearer ${admin}` } });
    if (!db) return;
    await inTx(async tx => {
      await tx.room.deleteMany({ where: { ...scope, id: roomId } });
      await tx.housing.deleteMany({ where: { ...scope, id: housingId } });
      await tx.companyMember.deleteMany({ where: { ...scope, userId: { in: users } } });
      await tx.positionRole.deleteMany({ where: { companyId, id: { in: positions } } });
      await tx.storeGroup.deleteMany({ where: { ...scope, id: groupId } });
      await tx.storeFront.deleteMany({ where: { companyId, id: storeId, storeCode: prefix } });
    });
    await db.runtime.userAccount.deleteMany({ where: { id: { in: users } } });
  } finally { vi.useRealTimers(); await app?.close(); }
});

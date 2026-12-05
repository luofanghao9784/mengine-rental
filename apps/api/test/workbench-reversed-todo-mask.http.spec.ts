import 'reflect-metadata';
import { randomInt, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { buildDefaultPositionCorePermissions } from '@mengine/contracts';
import type { AuditTodoAlert, Prisma } from '@mengine/database';
import { DEMO_IDS } from '@mengine/database/scripts/seed-demo';
import { encryptPii, hashPassword, hmacBlindIndex, maskPhone, REDACTED_MONEY } from '@mengine/domain-rules';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { TenantPrismaService } from '../src/common/tenant-prisma.service';
import type { WorkbenchService } from '../src/modules/operations/workbench.service';

type Overview = Awaited<ReturnType<WorkbenchService['getOverview']>>;
type Flow = { id: string; version: number; serialNumber: string };
type Alert = { id: string; entityId: string; summaryText: string; amountInvolved: string | null; isAcknowledged: boolean };
const prefix = `测试-勿用-461-${randomUUID().slice(0, 8)}`;
const companyId = DEMO_IDS.companyAlpha, storeId = randomUUID(), groupId = randomUUID(), housingId = randomUUID();
const scope = { companyId, storeId };
const ackCode = 'approval:audit_alert:ack', flowCode = 'finance:flow:view', billCode = 'finance:bill:view';
const allCodes = [ackCode, flowCode, billCode];
const fields = { viewLeasePrice: true, viewTenantsDepositMoney: true, viewHouseJoePrice: true, viewHouseDepositMoney: true };
const alerts = '/api/v1/audit-alerts', bills = '/api/v1/finance/bills', flows = '/api/v1/finance/flows';
const reason = `${prefix}：票面100.00，已付20.00，付款方式录错`;
const noAmount = '资金流水已红冲', onlyPaid = '资金流水已红冲（实付 20.00 元）';
const positions: string[] = [], users: string[] = [];
const phone = () => `138${randomInt(10000000, 100000000)}`;
let app: NestFastifyApplication, db: TenantPrismaService, admin: string, full: string;
let reader: Awaited<ReturnType<typeof employee>>;
let original: AuditTodoAlert, history: AuditTodoAlert, title: string, billId: string, flow: Flow;
const inTx = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => db.withTenant(companyId, fn);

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
async function role(label: string, missing = '', dataRange: 'COMPANY' | 'GROUP' = 'COMPANY') {
  const fieldMaskingConfig = Object.fromEntries(Object.keys(fields).map(k => [k, missing !== '字段全关' && k !== missing]));
  const authCodes = allCodes.filter(code => code !== missing);
  const id = await inTx(async tx => {
    const name = prefix + label;
    const p = await tx.positionRole.create({ data: { companyId, roleCode: name, roleName: name, dataRange, fieldMaskingConfig,
      corePermissions: buildDefaultPositionCorePermissions(true) as unknown as Prisma.InputJsonValue,
      visibleRangePolicy: { create: { companyId, primaryScopeMode: 'ALL' } } } });
    const perms = await tx.platformPermissionCatalog.findMany({ where: { authCode: { in: authCodes } } });
    await tx.positionPermission.createMany({ data: perms.map(c => ({ companyId, positionId: p.id, authCode: c.authCode, permissionId: c.id })) });
    return p.id;
  });
  positions.push(id);
  return { id, authCodes, dataRange, fieldMaskingConfig };
}
async function employee(label: string, positionId: string) {
  const name = prefix + label, username = `${name}@example.invalid`, number = phone();
  const user = await db.runtime.userAccount.create({ data: { username, realName: name, passwordHash: hashPassword(process.env.E2E_SEED_PASSWORD!),
    phoneHash: hmacBlindIndex(number), phoneEncrypted: encryptPii(number), phoneMasked: maskPhone(number) } });
  users.push(user.id);
  const member = await inTx(tx => tx.companyMember.create({ data: { ...scope, userId: user.id, groupId, positionId,
    displayName: name, userNumber: name } }));
  return { username, memberId: member.id };
}
async function loginAs(person: typeof reader, p: Awaited<ReturnType<typeof role>>) {
  const token = await login(person.username);
  const me = await request<{ authCodes: string[] }>(token, 'GET', '/api/v1/auth/me');
  expect(me).toMatchObject({ ...scope, groupId, memberId: person.memberId, isSuperManager: false, positionId: p.id,
    dataRange: p.dataRange, fieldMaskingConfig: p.fieldMaskingConfig, workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId } });
  expect([...me.authCodes].sort()).toEqual([...p.authCodes].sort());
  return token;
}
async function readerWith(label: string, missing: string, dataRange: 'COMPANY' | 'GROUP' = 'COMPANY') {
  const p = await role(label, missing, dataRange);
  await inTx(tx => tx.companyMember.update({ where: { id: reader.memberId }, data: { positionId: p.id } }));
  return loginAs(reader, p);
}
const overview = (token: string) => request<Overview>(token, 'GET', '/api/v1/workbench/overview?role=finance');
const list = (token: string, read: boolean) => request<Alert[]>(token, 'GET', `${alerts}?isAcknowledged=${read}`);
const ack = (token: string, id: string, status = 200) => request<Alert>(token, 'POST', `${alerts}/${id}/acknowledge`, undefined, status);

beforeAll(async () => {
  app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), { logger: false });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  db = app.get(TenantPrismaService);
  await inTx(async tx => {
    await tx.storeFront.create({ data: { companyId, id: storeId, cityId: DEMO_IDS.cityShanghai, storeCode: prefix, storeName: prefix } });
    await tx.storeGroup.create({ data: { ...scope, id: groupId, groupName: prefix } });
    await tx.housing.create({ data: { ...scope, id: housingId, groupId, communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE', houseCode: prefix, doorNumber: prefix } });
  });
  admin = await login('admin@demo.local');
  expect(await request(admin, 'GET', '/api/v1/auth/me')).toMatchObject({ companyId, isSuperManager: true, workContext: { currentWorkStoreId: storeId } });
  const p = await role('基准');
  reader = await employee('收件人', p.id);
  full = await loginAs(await employee('对照人', p.id), p);
  const base = await overview(full), date = new Date(`${base.meta.todayStr}T00:00:00Z`);
  expect(base.financeAnalytics.flowStats).toEqual({ totalCount: 0, incomeAmount: '0.00', payoutAmount: '0.00', netFlowAmount: '0.00' });
  const bill = await inTx(async tx => {
    const number = phone(), name = `${prefix}房东`;
    const contract = await tx.contractTreaty.create({ data: { ...scope, housingId, contractNo: name, rentType: 'LANDLORD_PAYABLE',
      businessType: 'WHOLE', contractType: 'PAPER_ARCHIVE', contractStatus: 'ACTIVE', propertyAddressSnapshot: prefix, houseCodeSnapshot: prefix,
      counterpartyNameSnapshot: name, counterpartyPhoneEncrypted: encryptPii(number), counterpartyPhoneHash: hmacBlindIndex(number),
      counterpartyPhoneMasked: maskPhone(number), rentPrice: '100', contractStart: date, contractEnd: date } });
    const b = await tx.financeBill.create({ data: { ...scope, housingId, contractId: contract.id, billCode: prefix,
      sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD', counterpartyName: name,
      billTerm: '第1期', tradeDate: date, receivableAmount: '100', debtAmount: '100' } });
    await tx.contractRentStage.create({ data: { companyId, contractId: contract.id, generatedBillId: b.id, payCount: 1,
      startDate: date, dueDate: date, endDate: date, stageAmount: '100' } });
    return b;
  });
  billId = bill.id;
  flow = await request<Flow>(admin, 'POST', `${bills}/${billId}/settle`, { version: bill.version, tradeAmount: '20.00',
    paymentMethodCode: 'cash', transactionAt: date.toISOString(), evidencePictureUrls: ['https://example.invalid/测试-勿用.png'] });
  expect((await overview(full)).financeAnalytics).toMatchObject({ flowStats: { totalCount: 1, payoutAmount: '20.00' }, profitStats: { totalExpense: '20.00' } });
  const child = await request<Flow>(admin, 'POST', `${flows}/${flow.id}/reverse`, { version: flow.version, reverseReason: reason });
  expect(child).toMatchObject({ natureCode: 'REVERSAL', reversedFromFlowId: flow.id });
  const after = await overview(full);
  expect(after.financeAnalytics.flowStats).toEqual(base.financeAnalytics.flowStats);
  expect(after.financeAnalytics.profitStats).toEqual(base.financeAnalytics.profitStats);
  title = `资金流水 ${flow.serialNumber} 发生反平账冲正 (20.00 元)，原因：${reason}`;
  const rows = await inTx(tx => tx.auditTodoAlert.findMany({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: flow.id, alertType: 'FLOW_REVERSED' } }));
  expect(rows).toHaveLength(1);
  [original] = rows;
  expect(original.summaryText).toBe(title);
  expect(original.targetMemberId).not.toBe(reader.memberId);
  history = await inTx(tx => tx.auditTodoAlert.create({ data: { ...original, id: randomUUID(), targetMemberId: reader.memberId } }));
});

// 每个岗位重登时恢复同一条自然告警和同一条本人历史告警的未读初态。
beforeEach(async () => {
  await inTx(tx => tx.auditTodoAlert.updateMany({ where: { id: { in: [original.id, history.id] } },
    data: { isAcknowledged: false, acknowledgedAt: null, acknowledgedById: null } }));
});
function check(row: { title: string; amount: string | null } | Alert | undefined, text: string, amount: string) {
  expect(row).toBeDefined();
  const result = row && ('title' in row ? row : { title: row.summaryText, amount: row.amountInvolved });
  expect(result?.title).toBe(text);
  expect(result?.amount).toBe(amount);
  expect(result?.title.includes(reason)).toBe(text === title);
}
async function checkWorkbench(token: string, read: boolean, text: string, amount: string) {
  const { todos } = await overview(token);
  for (const { id } of [history, original]) {
    check((read ? todos.read : todos.unread).find(r => r.id === id), text, amount);
    expect((read ? todos.unread : todos.read).some(r => r.id === id)).toBe(false);
  }
}

it.each([
  ['全权', '', '原文'], ['缺流水码', flowCode, '无额'], ['缺账单码', billCode, '仅实付'],
  ['缺租金', 'viewLeasePrice', '原文'], ['缺租押', 'viewTenantsDepositMoney', '原文'],
  ['缺首押', 'viewHouseDepositMoney', '仅实付'], ['缺收购价', 'viewHouseJoePrice', '无额'], ['企业无字段', '字段全关', '无额'],
])('同原流同收件人：%s，工作台未读／已读、高敏列表与确认回包', async (label, missing, mode) => {
  const token = await readerWith(label, missing);
  const text = mode === '原文' ? title : mode === '仅实付' ? onlyPaid : noAmount;
  const amount = mode === '无额' ? REDACTED_MONEY : '20.00';
  if (missing === billCode) await request(token, 'GET', `${bills}/${billId}`, undefined, 403);
  else expect(await request(token, 'GET', `${bills}/${billId}`)).toMatchObject({ id: billId, items: [],
    receivableAmount: ['viewHouseDepositMoney', 'viewHouseJoePrice', '字段全关'].includes(missing) ? REDACTED_MONEY : '100.00' });
  const url = `${flows}?keyword=${encodeURIComponent(flow.serialNumber)}`;
  if (missing === flowCode) await request(token, 'GET', url, undefined, 403);
  else {
    const rows = await request<Flow[]>(token, 'GET', url);
    expect(rows.find(r => r.id === flow.id && r.serialNumber === flow.serialNumber)).toMatchObject({ tradeAmount: amount, isReversed: true });
  }
  for (const control of [admin, full]) {
    await checkWorkbench(control, false, title, '20.00');
    expect(await request(control, 'GET', `${bills}/${billId}`)).toMatchObject({ id: billId, realAmount: '0.00', receivableAmount: '100.00' });
  }
  await checkWorkbench(token, false, text, amount);
  const unread = await list(token, false);
  check(unread.find(r => r.id === history.id && r.entityId === flow.id), text, amount);
  expect(unread.some(r => r.id === original.id)).toBe(false);
  check((await list(admin, false)).find(r => r.id === original.id), title, '20.00');
  for (const a of [history, original]) {
    const reply = await ack(token, a.id);
    expect(reply).toMatchObject({ id: a.id, entityId: flow.id, isAcknowledged: true });
    check(reply, text, amount);
  }
  const read = await list(token, true);
  check(read.find(r => r.id === history.id), text, amount);
  expect(read.some(r => r.id === original.id)).toBe(false);
  await checkWorkbench(token, true, text, amount);
  for (const control of [admin, full]) await checkWorkbench(control, true, title, '20.00');
  const snapshots = await inTx(tx => tx.auditTodoAlert.findMany({ where: { id: { in: [history.id, original.id] } } }));
  expect(snapshots).toHaveLength(2);
  for (const snapshot of snapshots) {
    expect(snapshot.summaryText).toBe(title);
    expect(snapshot.amountInvolved?.toFixed(2)).toBe('20.00');
  }
  const logs = await inTx(tx => tx.financialAuditLog.findMany({ where: { companyId, entityId: flow.id } }));
  expect(logs.find(l => l.actionCode === 'FLOW_REVERSED')?.afterState).toMatchObject({ reverseReason: reason });
  const receipt = logs.filter(l => l.actionCode === 'LANDLORD_STAGE_SETTLED');
  expect(receipt).toHaveLength(1);
  expect(receipt[0].afterState).toMatchObject({ billId, tradeDirection: 'PAYABLE' });
  expect(receipt[0].deltaAmount?.toFixed(2)).toBe('20.00');
});

it('切出原流店再切回，告警可读但实付和原因同步隐藏／恢复；工作台标已读后重读', async () => {
  try {
    await request(admin, 'PUT', '/api/v1/auth/work-context', { mode: 'STORE', storeId: DEMO_IDS.storePudong });
    await checkWorkbench(admin, false, noAmount, REDACTED_MONEY);
    check((await list(admin, false)).find(r => r.id === original.id), noAmount, REDACTED_MONEY);
  } finally { await request(admin, 'PUT', '/api/v1/auth/work-context', { mode: 'STORE', storeId }); }
  await checkWorkbench(admin, false, title, '20.00');
  check(await ack(admin, history.id), title, '20.00');
  expect(await request(admin, 'POST', `/api/v1/workbench/todos/${original.id}/read?source=ALERT`))
    .toEqual({ updated: true, source: 'ALERT' });
  await checkWorkbench(admin, true, title, '20.00');
});
it('确认码和收件范围仍生效', async () => {
  const noAck = await readerWith('缺确认码', ackCode);
  await request(noAck, 'GET', alerts, undefined, 403);
  await ack(noAck, history.id, 403);
  const group = await readerWith('小组', '', 'GROUP');
  await ack(group, original.id, 404);
  expect((await list(group, false)).some(r => r.id === original.id)).toBe(false);
});

it('历史告警：错实体、失联、快照冲突均不回退；原流已核实但缺证仅给实付', async () => {
  const token = await readerWith('历史', '');
  const legacy = await inTx(tx => tx.financeFlowRecord.create({ data: { ...scope, serialNumber: `${prefix}历史`,
    paymentMethodCode: 'cash', transactionAt: new Date(), tradeDirection: 'PAYABLE', tradeAmount: '20', isReversed: true } }));
  try {
    const cases: [Prisma.AuditTodoAlertUpdateInput, string, string][] = [
      [{ entityType: 'FinanceBill' }, noAmount, REDACTED_MONEY], [{ entityId: randomUUID() }, noAmount, REDACTED_MONEY],
      [{ amountInvolved: '100' }, noAmount, REDACTED_MONEY], [{ entityId: legacy.id }, onlyPaid, '20.00'],
    ];
    for (const [change, expectedTitle, amount] of cases) {
      await inTx(tx => tx.auditTodoAlert.update({ where: { id: history.id }, data: { entityType: original.entityType,
        entityId: original.entityId, amountInvolved: original.amountInvolved, isAcknowledged: false, ...change } }));
      check((await overview(token)).todos.unread.find(r => r.id === history.id), expectedTitle, amount);
      check((await list(token, false)).find(r => r.id === history.id), expectedTitle, amount);
      check(await ack(token, history.id), expectedTitle, amount);
    }
  } finally {
    await inTx(tx => tx.auditTodoAlert.update({ where: { id: history.id }, data: {
      entityType: original.entityType, entityId: original.entityId, amountInvolved: original.amountInvolved } }));
  }
});

it('历史实收关联两单：只缺其中一单押金权，保留实收但不回显原因', async () => {
  const token = await readerWith('分摊', 'viewTenantsDepositMoney');
  const f = await inTx(async tx => {
    const date = new Date();
    const receipt = await tx.financeFlowRecord.create({ data: { ...scope, serialNumber: `${prefix}分摊`, tradeDirection: 'RECEIVABLE',
      transactionAt: date, tradeAmount: '20', paymentMethodCode: 'cash', isReversed: true } });
    const subject = await tx.feeSubject.findFirstOrThrow({ where: { groupCode: '121', subjectCode: 'rent' } });
    for (const code of ['rent', 'deposit']) {
      const b = await tx.financeBill.create({ data: { ...scope, housingId, billCode: prefix + code, sourceType: 'MANUAL_ENTRY',
        tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT', counterpartyName: prefix, tradeDate: date, receivableAmount: '50', debtAmount: '50' } });
      const item = await tx.financeBillItem.create({ data: { companyId, billId: b.id, billItemCode: prefix + code,
        feeSubjectId: subject.id, level1Code: '121', level2Code: code, tradeDirection: 'RECEIVABLE', itemTradeDate: date, amount: '50' } });
      await tx.financeFlowAllocation.create({ data: { companyId, flowId: receipt.id, billId: b.id, billItemId: item.id, allocatedAmount: '10' } });
    }
    return receipt;
  });
  const summaryText = `资金流水 ${f.serialNumber} 发生反平账冲正 (20.00 元)，原因：${reason}`;
  const a = await inTx(tx => tx.auditTodoAlert.create({ data: { ...history, id: randomUUID(), entityId: f.id, summaryText } }));
  for (const [session, text] of [[full, summaryText], [token, '资金流水已红冲（实收 20.00 元）']]) {
    const row = (await overview(session)).todos.unread.find(r => r.id === a.id);
    expect(row).toMatchObject({ title: text, amount: '20.00' });
    expect(row?.title.includes(reason)).toBe(session === full);
  }
  check((await list(token, false)).find(r => r.id === a.id), '资金流水已红冲（实收 20.00 元）', '20.00');
  check(await ack(token, a.id), '资金流水已红冲（实收 20.00 元）', '20.00');
});

afterAll(async () => {
  try {
    if (!db) return;
    await inTx(async tx => {
      const linked = await tx.financeFlowRecord.findMany({ where: scope, select: { id: true } });
      const ids = linked.map(f => f.id);
      await tx.auditTodoAlert.deleteMany({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: { in: ids } } });
      await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateId: { in: [...ids, ...(billId ? [billId] : [])] } } });
      await tx.financeFlowRecord.deleteMany({ where: scope });
      await tx.contractRentStage.deleteMany({ where: { companyId, contract: { ...scope, housingId } } });
      await tx.financeBill.deleteMany({ where: { ...scope, housingId } });
      await tx.contractTreaty.deleteMany({ where: { ...scope, housingId } });
      await tx.housing.deleteMany({ where: { ...scope, id: housingId } });
      await tx.companyMember.deleteMany({ where: { ...scope, userId: { in: users } } });
      await tx.positionRole.deleteMany({ where: { companyId, id: { in: positions } } });
      await tx.storeGroup.deleteMany({ where: { ...scope, id: groupId } });
      await tx.storeFront.deleteMany({ where: { companyId, id: storeId, storeCode: prefix } });
    });
    await db.runtime.userAccount.deleteMany({ where: { id: { in: users } } });
  } finally { await app?.close(); }
});

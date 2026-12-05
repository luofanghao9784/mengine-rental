import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { addMoney, subMoney } from '../../packages/domain-rules/src/money.js';
import { REDACTED_MONEY } from '../../packages/domain-rules/src/redacted-money.js';
import { ApiClient } from '../e2e/lib/api-client.js';
import type { AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, DEMO_IDS, SEED_ACCOUNTS, WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, NetworkLog, readText, selectMwOption } from './browser.js';
import { apiData, billDetail, shanghaiToday } from './fixtures.js';

const host = 'http://mengine-test.tail368a7a.ts.net:8080';
const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong;
const lock = `/opt/mengine-rental/shared/.ui-check-${companyId}.lock`;
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const finance = '/api/v1/finance', views = '/api/v1/workbench/views';
const switcher = 'button[aria-label="切换工作台视图"]';
const labels = ['有效流水总数', '实收现金收入', '实付现金支出', '净现金结余', '营业实收总额', '营业实付成本', '经营净现金流'] as const;
type Values = Record<typeof labels[number], string>;
type Context = { workScopeMode: 'STORE' | 'CITY' | 'COMPANY'; currentWorkStoreId: string | null; currentWorkCityId: string | null };
type Profile = AuthMePayload & { workContext: Context };
type Session = { api: ApiClient; browser: CdpBrowser; me: Profile; viewName: string; viewId?: string; originalView?: string };
type Bill = { housingId: string; contractId: string; billId: string };
type Entry = Bill & { payKey: string; flowId?: string; reverseKey?: string };
type Flow = { id: string; serialNumber: string; version: number; tradeAmount: string };
const entries: Entry[] = [], sessions: Session[] = [], browsers: CdpBrowser[] = [];
let prefix: string, file: string, admin: Session, group: Session, reader: Session;
let ownGroup: string, otherGroup: string;
const profile = async (api: ApiClient) => apiData('核实当前账号与工作店', await api.get<Profile>('/api/v1/auth/me'));
function save() { writeFileSync(file, JSON.stringify({ prefix, entries }), { mode: 0o600 }); }

async function login(label: string, account?: string, password?: string): Promise<Session> {
  if (!account || !password) throw new Error(`${label}缺少预置账号`);
  const browser = await CdpBrowser.launch();
  browsers.push(browser);
  await browser.loginWebUi(account, password).catch(() => { throw new Error(`${label}浏览器登录失败`); });
  const token = await browser.evaluate<string | null>(() => {
    const key = 'mengine_auth_session_v2', head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken ?? null;
  });
  if (!token) throw new Error(`${label}缺少有效会话`);
  const api = new ApiClient({ token }), me = await profile(api);
  expect(me.companyId).toBe(companyId);
  const session = { api, browser, me, viewName: `${prefix}389-${label}` };
  sessions.push(session);
  return session;
}

beforeAll(async () => {
  const state = process.env.POST_DEPLOY_STATE;
  if (!state || API_BASE_URL !== host || WEB_BASE_URL !== host) throw new Error('仅限 mengine-test 独占窗口');
  prefix = JSON.parse(readFileSync(state, 'utf8')).prefix;
  if (!/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) || execFileSync('ssh', [...ssh, `readlink ${lock}`], { encoding: 'utf8' }).trim() !== prefix) {
    throw new Error('没有本轮独占锁');
  }
  file = `${state}.389.json`;
  group = await login('受限', process.env.POST_DEPLOY_FINANCE_SCOPE_ACCOUNT, process.env.POST_DEPLOY_FINANCE_SCOPE_PASSWORD);
  expect(group.me).toMatchObject({ isSuperManager: false, dataRange: 'GROUP', storeId,
    workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId } });
  const groups: string[] = [DEMO_IDS.groupPudongA, DEMO_IDS.groupPudongB];
  if (!group.me.groupId || !groups.includes(group.me.groupId)) throw new Error('账号不属于浦东夹具组');
  ownGroup = group.me.groupId;
  otherGroup = groups.find(id => id !== ownGroup)!;
  expect(group.me.visibleRangePolicy.canSeeStoreGroupIds).not.toContain(otherGroup);
  const options = apiData('核实受限端可选门店', await group.api.get<{ stores: { id: string }[] }>('/api/v1/auth/work-context'));
  expect(options.stores.map(s => s.id)).toEqual(expect.arrayContaining([storeId, DEMO_IDS.storeXuhui]));
  admin = await login('全范围', SEED_ACCOUNTS.adminAlpha.account, SEED_ACCOUNTS.adminAlpha.password);
  expect(admin.me).toMatchObject({ isSuperManager: true, memberId: DEMO_IDS.memberAlphaAdmin });
  reader = await login('只读', process.env.POST_DEPLOY_FINANCE_READONLY_ACCOUNT, process.env.POST_DEPLOY_FINANCE_READONLY_PASSWORD);
  expect(reader.me.isSuperManager).toBe(false);
  expect(reader.me.authCodes).toContain('finance:flow:view');
  expect(reader.me.authCodes).not.toContain('finance:flow:reverse');
  expect(new Set(sessions.map(s => s.me.memberId)).size).toBe(3);
  for (const s of sessions) {
    await s.browser.goto(`${WEB_BASE_URL}/dashboard`);
    s.originalView = await readText(s.browser, switcher);
    apiData('选择浦东工作店', await s.api.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
    expect((await profile(s.api)).workContext.currentWorkStoreId).toBe(storeId);
    const cards = ['finance_flow_card', 'profit_stats'];
    try {
      const view = apiData('建立本轮个人视图', await s.api.post<{ id: string }>(views, {
        scope: 'PERSONAL', viewName: s.viewName, roleType: 'finance', selectedCardIds: cards, cardOrder: cards,
      }));
      s.viewId = view.id;
      expect(view).toMatchObject({ viewName: s.viewName, scope: 'PERSONAL', selectedCardIds: cards });
    } catch (error) {
      // 创建已提交但回包丢失时，由原会话核对本轮唯一名称，取回 ID 供 finally 清理。
      const mine = apiData('查回个人视图 ID', await s.api.get<{ scope: string; viewName: string; id: string }[]>(views))
        .filter(v => v.scope === 'PERSONAL' && v.viewName === s.viewName);
      expect(mine.length).toBeLessThanOrEqual(1);
      s.viewId ??= mine[0]?.id;
      throw error;
    }
  }
});

async function screen({ browser, viewName }: Session): Promise<Values> {
  // 每次硬刷新都回到老板首页，重新选择个人财务视图，再等此次请求及两卡渲染。
  await browser.goto(`${WEB_BASE_URL}/dashboard`);
  await browser.click(switcher);
  await browser.waitForText(viewName);
  await browser.evaluate(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const path = new URL(String(url), location.origin);
      const res = await send(url, init);
      if (path.pathname === '/api/v1/workbench/overview' && path.searchParams.get('role') === 'finance') {
        document.body.dataset.stageOverview = String(res.status);
        window.fetch = send;
      }
      return res;
    };
  });
  await clickText(browser, 'body', viewName);
  await browser.waitForSelector('body[data-stage-overview]');
  expect(await browser.evaluate(() => document.body.dataset.stageOverview)).toBe('200');
  expect(await readText(browser, switcher)).toContain(viewName);
  await browser.waitForText('有效流水总数');
  await browser.waitForText('营业实付成本');
  return browser.evaluate((names: readonly string[]) => Object.fromEntries(names.map(name => {
    const matches = Array.from(document.querySelectorAll<HTMLElement>('[draggable="true"] span')).filter(el =>
      el.innerText === name && el.getClientRects().length);
    if (matches.length !== 1 || !matches[0].nextElementSibling) throw new Error(`未读到卡片字段：${name}`);
    return [name, matches[0].nextElementSibling.textContent];
  })) as Values, labels);
}

function expected(base: Values, amount: string, count: number, incomeVisible: boolean): Values {
  const money = (key: keyof Values) => {
    expect(base[key]).toMatch(/^¥-?\d+\.\d{2}$/);
    return base[key].slice(1);
  };
  const netAfterPayment = (key: '净现金结余' | '经营净现金流') => {
    if (incomeVisible) return `¥${subMoney(money(key), amount)}`;
    const masked = `¥${REDACTED_MONEY}`;
    expect(base[key]).toBe(masked);
    return masked;
  };
  expect(base.有效流水总数).toMatch(/^\d+ 笔$/);
  return { ...base, 有效流水总数: `${parseInt(base.有效流水总数, 10) + count} 笔`,
    实付现金支出: `¥${addMoney(money('实付现金支出'), amount)}`, 营业实付成本: `¥${addMoney(money('营业实付成本'), amount)}`,
    净现金结余: netAfterPayment('净现金结余'), 经营净现金流: netAfterPayment('经营净现金流') };
}

async function switchStore(s: Session, id: string) {
  const network = await NetworkLog.attach(s.browser);
  try {
    const from = network.mark();
    await selectMwOption(s.browser, 'body', { selector: 'button[aria-label="工作门店"]' }, { value: id });
    const call = await network.next(from, 'work-context', '顶栏切店', c => c.method === 'PUT');
    expect(call.status).toBe(200);
    expect(call.body).toEqual({ mode: 'STORE', storeId: id });
    expect((await profile(s.api)).workContext).toMatchObject({ workScopeMode: 'STORE', currentWorkStoreId: id });
  } finally { network.close(); }
}

async function register(label: string, groupId: string): Promise<Bill> {
  const houseCode = `${prefix}389-${label}`;
  const house = apiData('按组登记本轮整租房源', await admin.api.post<{ id: string; landlordContractId: string }>('/api/v1/housings/register', {
    storeId, groupId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
    houseCode, doorNumber: houseCode, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
    landlordName: `${houseCode}房东`, landlordPhone: `138${randomInt(10000000, 100000000)}`,
    hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31', joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
  }));
  const stateFile = process.env.POST_DEPLOY_STATE!;
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  expect(state.prefix).toBe(prefix);
  state.housingIds.push(house.id);
  writeFileSync(stateFile, JSON.stringify(state));
  for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN']) {
    const pending = apiData('查本轮待审', await admin.api.get<{ id: string; version: number; bizEntityId: string }[]>('/api/v1/approvals', {
      query: { bizScene: scene, auditStatus: 'PENDING', pageSize: 100 },
    }));
    for (const a of pending.filter(a => a.bizEntityId === house.landlordContractId)) {
      apiData('通过本轮合同审批', await admin.api.post(`/api/v1/approvals/${a.id}/decision`, { decision: 'APPROVE', version: a.version }));
    }
  }
  const rows = apiData('查本轮首期', await admin.api.get<{ id: string; contractId: string; billTerm: string }[]>(`${finance}/bills`, {
    query: { keyword: houseCode, tradeDirection: 'PAYABLE' },
  }));
  const first = rows.filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
  expect(first).toHaveLength(1);
  const bill = { billId: first[0].id, housingId: house.id, contractId: house.landlordContractId };
  await head(bill, '0.00');
  return bill;
}
async function head(bill: Bill, paid: string) {
  const current = await billDetail(admin.api, bill.billId);
  expect(current).toMatchObject({ id: bill.billId, contractId: bill.contractId, receivableAmount: '100.00',
    realAmount: paid, debtAmount: subMoney('100.00', paid), items: [] });
  return current;
}
async function pay(bill: Bill, paid: string, amount: string) {
  const current = await head(bill, paid);
  const entry: Entry = { ...bill, payKey: randomUUID() };
  entries.push(entry);
  save();
  const flow = apiData('支付指定分期', await admin.api.post<Flow>(`${finance}/bills/${bill.billId}/settle`, {
    version: current.version, tradeAmount: amount, transactionAt: `${shanghaiToday()}T12:00:00Z`, paymentMethodCode: 'cash',
    evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
  }, { headers: { 'Idempotency-Key': entry.payKey } }));
  entry.flowId = flow.id;
  save();
  await head(bill, addMoney(paid, amount));
  return { flow, entry };
}
async function reverse({ flow, entry }: Awaited<ReturnType<typeof pay>>, remaining: string) {
  entry.reverseKey = randomUUID();
  save();
  const child = apiData('按原流 ID 红冲', await admin.api.post<{ reversedFromFlowId: string }>(`${finance}/flows/${flow.id}/reverse`,
    { version: flow.version, reverseReason: `${prefix}逐笔冲回` }, { headers: { 'Idempotency-Key': entry.reverseKey } }));
  expect(child.reversedFromFlowId).toBe(flow.id);
  await head(entry, remaining);
}

let adminBase: Values, groupBase: Values, readerBase: Values, otherBase: Values, adminOtherBase: Values;
let a: Bill, first: Awaited<ReturnType<typeof pay>>;
async function both(amount: string, count: number) {
  const [all, scoped] = await Promise.all([screen(admin), screen(group)]);
  expect(all).toEqual(expected(adminBase, amount, count, true));
  expect(scoped).toEqual(expected(groupBase, amount, count, false));
}

it('按账号、工作店及个人视图取基线；登记单不增加现金，首付仅增 20.00 和一笔', async () => {
  [adminBase, groupBase, readerBase] = await Promise.all([screen(admin), screen(group), screen(reader)]);
  for (const s of [admin, group]) {
    await switchStore(s, DEMO_IDS.storeXuhui);
    const base = await screen(s);
    if (s === admin) adminOtherBase = base;
    else otherBase = base;
    await switchStore(s, storeId);
  }
  a = await register('甲', ownGroup);
  await both('0.00', 0);
  first = await pay(a, '0.00', '20.00');
  await both('20.00', 1);
});

it('只读者确实能查到同一原流且支出金额遮蔽时，核四个遮蔽值和笔数', async () => {
  const { flow } = first;
  const rows = apiData('只读账号按完整流水号查询', await reader.api.get<Flow[]>(`${finance}/flows`, { query: { keyword: flow.serialNumber } }));
  const row = rows.find(f => f.id === flow.id);
  if (!row || row.tradeAmount !== REDACTED_MONEY) {
    throw new Error(`无支出金额权方向未完成部署读屏：只读账号${row ? '可看该原流金额' : '不可见同一原流'}。`);
  }
  const masked = `¥${REDACTED_MONEY}`;
  expect(readerBase.有效流水总数).toMatch(/^\d+ 笔$/);
  expect(await screen(reader)).toEqual({ ...readerBase, 实付现金支出: masked, 营业实付成本: masked,
    净现金结余: masked, 经营净现金流: masked, 有效流水总数: `${parseInt(readerBase.有效流水总数, 10) + 1} 笔` });
});

it('只冲甲回到基线；乙续付至 100.00 后只冲 80.00，留下 20.00 和一笔', async () => {
  await reverse(first, '0.00');
  await both('0.00', 0);
  const b = await register('乙', ownGroup);
  await pay(b, '0.00', '20.00');
  await both('20.00', 1);
  const last = await pay(b, '20.00', '80.00');
  await both('100.00', 2);
  await reverse(last, '20.00');
  await both('20.00', 1);
});

it('浦东他组仅全范围账号增加；两端切徐汇重新选卡后浦东贡献为零', async () => {
  await pay(await register('他组', otherGroup), '0.00', '20.00');
  for (const [s, base, amount, count, xuhui] of [
    [admin, adminBase, '40.00', 2, adminOtherBase], [group, groupBase, '20.00', 1, otherBase],
  ] as const) {
    const pudong = expected(base, amount, count, s === admin);
    expect(await screen(s)).toEqual(pudong);
    await switchStore(s, DEMO_IDS.storeXuhui);
    expect(await screen(s)).toEqual(xuhui);
    await switchStore(s, storeId);
    expect(await screen(s)).toEqual(pudong);
  }
});

// 零分摊付款不在公共 EXIT 按房源查流的路径上；在独占锁内核准归属再逐笔清理。
function cleanPayments() {
  if (!entries.length) return;
  const state = readFileSync(file).toString('base64');
  const script = `
    import { readlink } from 'node:fs/promises';
    import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';
    const { prefix, entries } = JSON.parse(Buffer.from(process.env.STAGE_WORKBENCH, 'base64'));
    const check = ok => { if (!ok) throw new Error('本轮归属核验失败'); };
    const companyId = '${companyId}', storeId = '${storeId}';
    const db = createRuntimePrismaClient();
    try {
      check(/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) && await readlink('${lock}') === prefix);
      await runInTenantTx(db, companyId, async tx => {
        for (const e of entries) {
          const scope = { companyId, storeId };
          check(await tx.financeBill.count({ where: { ...scope, id: e.billId, housingId: e.housingId, contractId: e.contractId,
            tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD', sourceType: 'CONTRACT_CYCLE', billTerm: '第1期',
            contract: { ...scope, housingId: e.housingId, counterpartyNameSnapshot: { startsWith: prefix } },
            housing: { ...scope, houseCode: { startsWith: prefix }, doorNumber: { startsWith: prefix } } } }) === 1);
          const include = { _count: { select: { allocations: true } } };
          const originals = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: e.payKey }, include });
          check(originals.length === 1 || (!originals.length && !e.flowId));
          if (!originals.length) continue;
          const [f] = originals;
          check(f.storeId === storeId && f.tradeDirection === 'PAYABLE' && f.natureCode === 'NORMAL' &&
            !f.reversedFromFlowId && !f._count.allocations && (!e.flowId || f.id === e.flowId));
          const logs = await tx.financialAuditLog.findMany({ where: { companyId, entityType: 'FinanceFlowRecord',
            entityId: f.id, actionCode: 'LANDLORD_STAGE_SETTLED' } });
          check(logs.length === 1 && logs[0].afterState?.billId === e.billId && logs[0].afterState.tradeDirection === 'PAYABLE' &&
            logs[0].deltaAmount?.gt(0) && logs[0].deltaAmount.eq(f.tradeAmount.plus(f.companyServiceFee)));
          const children = await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: f.id }, include });
          check(children.every(c => c.storeId === storeId && c.natureCode === 'REVERSAL' && !c._count.allocations &&
            c.tradeDirection === 'PAYABLE' && e.reverseKey && c.idempotencyKey === e.reverseKey));
          const ids = [f.id, ...children.map(c => c.id)];
          const alerts = { companyId, entityType: 'FinanceFlowRecord', entityId: { in: ids }, alertType: 'FLOW_REVERSED' };
          const events = { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: { in: ids }, eventType: { in: ['flow.settled', 'flow.reversed'] } };
          await tx.auditTodoAlert.deleteMany({ where: alerts });
          await tx.domainOutboxEvent.deleteMany({ where: events });
          await tx.financeFlowRecord.deleteMany({ where: { ...scope, id: { in: children.map(c => c.id) } } });
          await tx.financeFlowRecord.delete({ where: { ...scope, id: f.id } });
          check(!await tx.auditTodoAlert.count({ where: alerts }) && !await tx.domainOutboxEvent.count({ where: events }) &&
            !await tx.financeFlowRecord.count({ where: { companyId, id: { in: ids } } }));
        }
      });
    } catch { process.exitCode = 1; } finally { await db.$disconnect(); }`;
  try {
    execFileSync('ssh', [...ssh, `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && STAGE_WORKBENCH=${state} node --input-type=module -`],
      { input: script, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch { throw new Error(`流水清理未通过，保留本轮清单：${file}`); }
  unlinkSync(file);
}

afterAll(async () => {
  try {
    const results = await Promise.allSettled(sessions.map(async ({ api, browser, me, viewId, originalView }) => {
      try {
        if (viewId) apiData('按创建 ID 删除本轮个人视图', await api.delete(`${views}/${viewId}`));
      } finally {
        const c = me.workContext;
        try {
          apiData('恢复工作范围', await api.put('/api/v1/auth/work-context', c.workScopeMode === 'STORE' ?
            { mode: 'STORE', storeId: c.currentWorkStoreId } : c.workScopeMode === 'CITY' ?
              { mode: 'CITY', cityId: c.currentWorkCityId } : { mode: 'COMPANY' }));
          expect((await profile(api)).workContext).toEqual(c);
          if (originalView) {
            await browser.goto(`${WEB_BASE_URL}/dashboard`);
            expect(await readText(browser, switcher)).toBe(originalView);
          }
        } finally { apiData('退出会话', await api.post('/api/v1/auth/logout')); }
      }
    }));
    expect(results.map(r => r.status)).toEqual(sessions.map(() => 'fulfilled'));
  } finally {
    try { await Promise.all(browsers.map(b => b.close())); } finally { cleanPayments(); }
  }
});

import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ApiClient } from '../e2e/lib/api-client.js';
import { loginRole, type AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, NetworkLog, readText, selectMwOption } from './browser.js';
import { apiData, billDetail, openFinanceBill, shanghaiToday } from './fixtures.js';

const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong;
const host = 'http://mengine-test.tail368a7a.ts.net:8080';
const lock = `/opt/mengine-rental/shared/.ui-check-${companyId}.lock`;
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const flows = '/api/v1/finance/flows', bills = '/api/v1/finance/bills';
const sheet = '.mw-saas-sheet', table = 'table:has([aria-label="全选当前页流水"])';
const dialog = '[role="dialog"][aria-label^="流水详情"]';
const audit = 'finance:flow:audit', cashier = 'finance:flow:cashier_final';
type Context = { workScopeMode: 'STORE' | 'CITY' | 'COMPANY'; currentWorkStoreId: string | null; currentWorkCityId: string | null };
type Profile = AuthMePayload & { workContext: Context };
type Bill = Awaited<ReturnType<typeof billDetail>>;
type Flow = { id: string; serialNumber: string; version: number };
type Entry = { billId: string; billCode: string; housingId: string; contractId: string; payKey: string; flow?: Flow };
type Fixture = { bill: Bill; flow: Flow };
const entries: Entry[] = [], browsers: CdpBrowser[] = [];
const sessions: { api: ApiClient; original: Context }[] = [];
let prefix: string, file: string, admin: ApiClient, scoped: ApiClient, readonly: ApiClient;
let writer: CdpBrowser, reader: CdpBrowser, network: NetworkLog;
let single: Fixture, first: Fixture, second: Fixture, other: Fixture;

function save() { writeFileSync(file, JSON.stringify({ prefix, entries }), { mode: 0o600 }); }
const profile = async (api: ApiClient) => apiData('核当前会话', await api.get<Profile>('/api/v1/auth/me'));
async function remember(api: ApiClient) {
  const me = await profile(api);
  sessions.push({ api, original: me.workContext });
  expect(me.companyId).toBe(companyId);
  return me;
}
async function login(account?: string, password?: string) {
  if (!account || !password) throw new Error('未配置受限财务点检账号');
  const browser = await CdpBrowser.launch();
  browsers.push(browser);
  await browser.loginWebUi(account, password).catch(() => { throw new Error('受限账号登录失败'); });
  const token = await browser.evaluate<string | null>(() => {
    const key = 'mengine_auth_session_v2', head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken ?? null;
  });
  if (!token) throw new Error('受限浏览器缺少有效会话');
  const api = new ApiClient({ token });
  return { browser, api, me: await remember(api) };
}
async function prepare(label: string, groupId: string): Promise<Fixture> {
  const code = `${prefix}385-${label}`;
  const house = apiData('按组登记房源', await admin.post<{ id: string; landlordContractId: string }>('/api/v1/housings/register', {
    storeId, groupId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
    houseCode: code, doorNumber: code, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
    landlordName: `${code}房东`, landlordPhone: `138${randomInt(10000000, 100000000)}`,
    hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31', joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
  }));
  const stateFile = process.env.POST_DEPLOY_STATE!, state = JSON.parse(readFileSync(stateFile, 'utf8'));
  expect(state.prefix).toBe(prefix);
  state.housingIds.push(house.id);
  writeFileSync(stateFile, JSON.stringify(state));
  for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN']) {
    const approvals = apiData('查本轮房东合同待审', await admin.get<{ id: string; version: number; bizEntityId: string }[]>('/api/v1/approvals', {
      query: { bizScene: scene, auditStatus: 'PENDING', pageSize: 100 },
    }));
    for (const a of approvals.filter(a => a.bizEntityId === house.landlordContractId)) {
      apiData('通过本轮合同审批', await admin.post(`/api/v1/approvals/${a.id}/decision`, { decision: 'APPROVE', version: a.version }));
    }
  }
  const rows = apiData('按完整房号找原单', await admin.get<Bill[]>(bills, { query: { keyword: code, tradeDirection: 'PAYABLE' } }));
  const stages = rows.filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
  expect(stages).toHaveLength(1);
  const bill = await billDetail(admin, stages[0].id);
  expect(bill).toMatchObject({ receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00', items: [], flows: [] });
  const entry: Entry = { billId: bill.id, billCode: bill.billCode, housingId: house.id, contractId: bill.contractId, payKey: randomUUID() };
  entries.push(entry);
  save();
  const paid = apiData('现金付 20', await admin.post<Flow>(`${bills}/${bill.id}/settle`, { version: bill.version,
    tradeAmount: '20.00', transactionAt: `${shanghaiToday()}T12:00:00Z`, paymentMethodCode: 'cash',
    evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
  }, { headers: { 'Idempotency-Key': entry.payKey } }));
  entry.flow = { id: paid.id, serialNumber: paid.serialNumber, version: paid.version };
  save();
  expect(paid).toMatchObject({ auditStatus: 'PENDING', reviewStatus: 'PENDING', cashierStatus: 'PENDING', finalAuditStatus: 'PENDING' });
  return { bill, flow: entry.flow };
}

beforeAll(async () => {
  const state = process.env.POST_DEPLOY_STATE;
  if (WEB_BASE_URL !== host || API_BASE_URL !== host || !state) throw new Error('仅限 mengine-test 的 Alpha 独占窗口');
  prefix = JSON.parse(readFileSync(state, 'utf8')).prefix;
  const remote = (command: string) => execFileSync('ssh', [...ssh, command], { encoding: 'utf8' }).trim();
  if (!/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) || remote(`readlink ${lock}`) !== prefix ||
    remote('cat /opt/mengine-rental/current/REVISION') !== execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()) {
    throw new Error('独占锁或部署 SHA 与本轮不符');
  }
  file = `${state}.385.json`;
  const w = await login(process.env.POST_DEPLOY_FINANCE_SCOPE_ACCOUNT, process.env.POST_DEPLOY_FINANCE_SCOPE_PASSWORD);
  writer = w.browser; scoped = w.api;
  expect(w.me).toMatchObject({ isSuperManager: false, dataRange: 'GROUP', storeId, workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId },
    fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true } });
  expect(w.me.authCodes).toEqual(expect.arrayContaining(['finance:bill:view', 'finance:flow:view', audit, cashier]));
  const groups: string[] = [DEMO_IDS.groupPudongA, DEMO_IDS.groupPudongB];
  const own = groups.find(id => id === w.me.groupId), outside = groups.find(id => id !== w.me.groupId);
  if (!own || !outside) throw new Error('受限账号须属于夹具组');
  expect(w.me.visibleRangePolicy.canSeeStoreGroupIds).not.toContain(outside);
  const options = apiData('核可选工作店', await scoped.get<{ stores: { id: string }[] }>('/api/v1/auth/work-context'));
  expect(options.stores.map(s => s.id)).toEqual(expect.arrayContaining([storeId, DEMO_IDS.storeXuhui]));
  const r = await login(process.env.POST_DEPLOY_FINANCE_READONLY_ACCOUNT, process.env.POST_DEPLOY_FINANCE_READONLY_PASSWORD);
  reader = r.browser; readonly = r.api;
  expect(r.me.isSuperManager).toBe(false);
  expect(r.me.authCodes).toContain('finance:flow:view');
  for (const code of [audit, cashier]) expect(r.me.authCodes).not.toContain(code);
  const manager = await loginRole('adminAlpha').catch(() => { throw new Error('备数账号登录失败'); });
  admin = new ApiClient({ token: manager.accessToken });
  expect((await remember(admin)).isSuperManager).toBe(true);
  for (const api of [admin, readonly]) apiData('选择夹具工作店', await api.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
  network = await NetworkLog.attach(writer);
  single = await prepare('三级单审', own);
  first = await prepare('勾选甲', own);
  second = await prepare('勾选乙', own);
  other = await prepare('他组', outside);
  for (const p of [single, first, second]) {
    expect(await billDetail(scoped, p.bill.id)).toMatchObject({ receivableAmount: '100.00', realAmount: '20.00', debtAmount: '80.00',
      billStatus: 'PARTIAL', flows: [{ id: p.flow.id, billItemId: null, allocatedAmount: '-20.00' }] });
  }
  expect((await scoped.get(`${bills}/${other.bill.id}`)).status).toBe(404);
});

const unposted = (browser: CdpBrowser) => browser.goto(`${WEB_BASE_URL}/finance?tab=unposted`);
async function search(browser: CdpBrowser, flow: Flow, visible = true) {
  const input = `${sheet} input[placeholder^="综合查询"]`;
  await browser.waitForSelector(input);
  await browser.evaluate((serial: string) => {
    delete document.body.dataset.stageList;
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const path = new URL(String(url), location.origin);
      const res = await send(url, init);
      if (path.pathname === '/api/v1/finance/flows' && path.searchParams.get('keyword') === serial) {
        const { data, meta } = await res.clone().json();
        document.body.dataset.stageList = JSON.stringify({ status: res.status, ids: data?.map((f: Flow) => f.id), total: meta?.pagination?.total,
          cashier: path.searchParams.get('cashierStatus'), store: path.searchParams.get('storeId') });
        window.fetch = send;
      }
      return res;
    };
  }, flow.serialNumber);
  await browser.fill(input, flow.serialNumber);
  await browser.waitForSelector('body[data-stage-list]');
  expect(await browser.evaluate(() => JSON.parse(document.body.dataset.stageList!))).toEqual({
    status: 200, ids: visible ? [flow.id] : [], total: visible ? 1 : 0, cashier: 'PENDING', store: null,
  });
  const row = `${table} tbody tr:has(input[aria-label=${JSON.stringify(`选择流水 ${flow.serialNumber}`)}])`;
  if (visible) await browser.waitForSelector(row);
  else await browser.waitForText('暂无匹配的实收付流水记录');
  return row;
}

// 发出真实按钮请求前核对清单，避免勾错时改到其他流水。只观察业务请求，不记录请求头。
async function clickTransition(scope: string, label: string, path: string, body: object) {
  await writer.evaluate((expectedPath: string, expected: Record<string, unknown>) => {
    delete document.body.dataset.stageWrite;
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (init?.method !== 'POST') return send(url, init);
      window.fetch = send;
      const path = new URL(String(url), location.origin), actual = JSON.parse(String(init.body));
      if (path.origin !== location.origin || path.pathname !== expectedPath ||
        Object.keys(expected).length !== Object.keys(actual).length ||
        !Object.keys(expected).every(k => JSON.stringify(actual[k]) === JSON.stringify(expected[k]))) {
        throw new Error('审级请求与本轮清单不符');
      }
      const res = await send(url, init);
      const { data } = await res.clone().json();
      document.body.dataset.stageWrite = JSON.stringify({ status: res.status, data });
      return res;
    };
  }, path, body);
  await clickText(writer, scope, label);
  await writer.waitForSelector('body[data-stage-write]');
  const result = await writer.evaluate(() => JSON.parse(document.body.dataset.stageWrite!));
  expect(result.status).toBe(200);
  return result.data;
}
async function switchStore(id: string) {
  const from = network.mark();
  await selectMwOption(writer, 'body', { selector: 'button[aria-label="工作门店"]' }, { value: id });
  const call = await network.next(from, 'work-context', '顶栏切店', c => c.method === 'PUT');
  expect(call.status).toBe(200);
  expect(call.body).toEqual({ mode: 'STORE', storeId: id });
  expect((await profile(scoped)).workContext).toMatchObject({ workScopeMode: 'STORE', currentWorkStoreId: id });
}
async function denied(api: ApiClient, flow: Flow, status: 403 | 404) {
  expect((await api.post(`${flows}/${flow.id}/audit-transition`, { stage: 'AUDIT', decision: 'APPROVED', version: flow.version })).status).toBe(status);
  const batch = await api.post(`${flows}/batch-audit-transition`, { flowIds: [flow.id], targetStage: 'AUDIT', decision: 'APPROVED' });
  expect(batch.status).toBe(status === 403 ? 403 : 200);
  if (status === 404) expect(batch.data).toEqual({ advancedCount: 0, errors: [] });
}
async function checkBill(p: Fixture) {
  const detail = await openFinanceBill({ browser: writer, network, api: scoped }, p.bill, 'PAYABLE', '100.00', '20.00', '80.00');
  expect(detail).toMatchObject({ billStatus: 'PARTIAL', items: [], flows: [{ id: p.flow.id, billItemId: null, allocatedAmount: '-20.00' }] });
}
it('仍待审的可见原流只读者不能写；审核员不能操作同店他组或切店前的流', async () => {
  // 只读者可能属于另一组。先以其自己的会话按号确认可见且尚待审核。
  let pending: Flow | undefined;
  for (const { flow } of [first, other, second, single]) {
    const rows = apiData('只读者查待审对照', await readonly.get<(Flow & { auditStatus: string })[]>(flows,
      { query: { keyword: flow.serialNumber, cashierStatus: 'PENDING', natureCode: 'NORMAL' } }));
    pending = rows.find(r => r.id === flow.id && r.version === flow.version && r.auditStatus === 'PENDING');
    if (pending) break;
  }
  if (!pending) throw new Error('只读账号没有确实可见的本轮待审原流');
  await unposted(reader);
  await search(reader, pending);
  for (const label of ['批量审核', '批量复核', '批量出纳']) expect(await readText(reader, sheet)).not.toContain(label);
  await denied(readonly, pending, 403);
  await unposted(writer);
  await search(writer, other.flow, false);
  await denied(scoped, other.flow, 404);
  await switchStore(DEMO_IDS.storeXuhui);
  try {
    await unposted(writer);
    await search(writer, single.flow, false);
    await denied(scoped, single.flow, 404);
  } finally { await switchStore(storeId); }
  for (const p of [first, single]) await checkBill(p);
  expect(await billDetail(admin, other.bill.id)).toMatchObject({ receivableAmount: '100.00', realAmount: '20.00', debtAmount: '80.00',
    flows: [{ id: other.flow.id }] });
});
it('按完整流水号逐级单审，每级重新打开原单核三数', async () => {
  let version = single.flow.version;
  for (const [stage, key] of [['AUDIT', 'auditStatus'], ['REVIEW', 'reviewStatus'], ['CASHIER', 'cashierStatus']]) {
    await unposted(writer);
    const row = await search(writer, single.flow);
    await clickText(writer, row, '查看');
    expect(await readText(writer, dialog)).toContain(single.bill.billCode);
    const result = await clickTransition(dialog, '推进下一审级', `${flows}/${single.flow.id}/audit-transition`, { stage, decision: 'APPROVED', version });
    expect(result).toMatchObject({ id: single.flow.id, version: version + 1, [key]: 'APPROVED', tradeAmount: '20.00',
      ...(stage === 'CASHIER' && { finalAuditStatus: 'SKIPPED' }) });
    version = result.version;
    await writer.waitForText(`流水 ${single.flow.serialNumber} 已推进审核阶段 (${stage})`);
    await checkBill(single);
  }
});
it('分别按完整号勾选清单中的两笔，核批审请求、回包和成功笔数', async () => {
  await unposted(writer);
  for (const p of [first, second]) {
    const row = await search(writer, p.flow);
    await writer.click(`${row} input[type=checkbox]`);
    await writer.waitForSelector(`${row} input:checked`);
  }
  const body = { flowIds: [first.flow.id, second.flow.id], targetStage: 'AUDIT', decision: 'APPROVED' };
  expect(await clickTransition(sheet, '批量审核 (2)', `${flows}/batch-audit-transition`, body)).toEqual({ advancedCount: 2, errors: [] });
  await writer.waitForText('已完成批量审核（成功 2 笔）');
  for (const p of [first, second]) {
    const rows = apiData('重读已审原流', await scoped.get<Flow[]>(flows, { query: { keyword: p.flow.serialNumber } }));
    expect(rows).toMatchObject([{ id: p.flow.id, auditStatus: 'APPROVED', version: p.flow.version + 1 }]);
    await checkBill(p);
  }
});

// 公共清理找不到零分摊流；先按清单核企业、店、单、付款键及唯一凭据，再交还 runner。
function cleanPayments() {
  if (!entries.length) return;
  const state = readFileSync(file).toString('base64');
  const script = `
    import { readlink } from 'node:fs/promises';
    import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';
    const { prefix, entries } = JSON.parse(Buffer.from(process.env.STAGE_SCOPE, 'base64'));
    const check = ok => { if (!ok) throw new Error('本轮归属核验失败'); };
    const companyId = '${companyId}', storeId = '${storeId}';
    const db = createRuntimePrismaClient();
    try {
      check(/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) && await readlink('${lock}') === prefix);
      await runInTenantTx(db, companyId, async tx => {
        for (const e of entries) {
          check(await tx.financeBill.count({ where: { companyId, storeId, id: e.billId, billCode: e.billCode,
            housingId: e.housingId, contractId: e.contractId, tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE', billTerm: '第1期',
            housing: { companyId, storeId, houseCode: { startsWith: prefix }, doorNumber: { startsWith: prefix } } } }) === 1);
          const originals = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: e.payKey },
            include: { _count: { select: { allocations: true } } } });
          check(originals.length === 1 || (!e.flow && !originals.length));
          if (!originals.length) continue;
          const [f] = originals;
          check(f.storeId === storeId && f.natureCode === 'NORMAL' && !f.reversedFromFlowId && !f._count.allocations &&
            f.tradeDirection === 'PAYABLE' && f.tradeAmount.eq(20) && (!e.flow || (e.flow.id === f.id && e.flow.serialNumber === f.serialNumber)));
          const logs = await tx.financialAuditLog.findMany({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: f.id, actionCode: 'LANDLORD_STAGE_SETTLED' } });
          check(logs.length === 1 && logs[0].afterState?.billId === e.billId && logs[0].afterState?.tradeDirection === 'PAYABLE' && logs[0].deltaAmount?.eq(20));
          const children = await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: f.id }, include: { _count: { select: { allocations: true } } } });
          check(children.every(c => c.storeId === storeId && c.natureCode === 'REVERSAL' && !c._count.allocations));
          const ids = [f.id, ...children.map(c => c.id)];
          await tx.auditTodoAlert.deleteMany({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: { in: ids }, alertType: 'FLOW_REVERSED' } });
          await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: { in: ids } } });
          await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: children.map(c => c.id) } } });
          await tx.financeFlowRecord.delete({ where: { companyId, id: f.id } });
          check(!await tx.financeFlowRecord.count({ where: { companyId, id: { in: ids } } }));
        }
      });
    } catch { process.exitCode = 1; } finally { await db.$disconnect(); }`;
  try {
    execFileSync('ssh', [...ssh, `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && STAGE_SCOPE=${state} node --input-type=module -`],
      { input: script, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch { throw new Error(`分期流水清理未通过，保留清单：${file}`); }
  unlinkSync(file);
}

afterAll(async () => {
  try {
    const restored = await Promise.allSettled(sessions.map(async ({ api, original: c }) => {
      try {
        const selection = c.workScopeMode === 'STORE' ? { mode: 'STORE', storeId: c.currentWorkStoreId } :
          c.workScopeMode === 'CITY' ? { mode: 'CITY', cityId: c.currentWorkCityId } : { mode: 'COMPANY' };
        apiData('恢复原工作范围', await api.put('/api/v1/auth/work-context', selection));
        expect((await profile(api)).workContext).toEqual(c);
      } finally { apiData('退出本轮会话', await api.post('/api/v1/auth/logout')); }
    }));
    expect(restored.map(r => r.status)).toEqual(sessions.map(() => 'fulfilled'));
  } finally {
    try {
      network?.close();
      await Promise.all(browsers.map(b => b.close()));
    } finally { cleanPayments(); }
  }
});

import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ApiClient } from '../e2e/lib/api-client.js';
import { loginRole, type AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, field, fieldValue, NetworkLog, readText, selectMwOption } from './browser.js';
import { apiData, billDetail, openFinanceBill, shanghaiToday } from './fixtures.js';

const xlsx = createRequire(new URL('../../apps/api/package.json', import.meta.url))('xlsx') as typeof import('../../apps/api/node_modules/xlsx');
const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong;
const host = 'http://mengine-test.tail368a7a.ts.net:8080';
const lock = `/opt/mengine-rental/shared/.ui-check-${companyId}.lock`;
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const flows = '/api/v1/finance/flows', bills = '/api/v1/finance/bills';
const payouts = '/api/v1/finance/payouts', walletsUrl = '/api/v1/finance/wallets';
const manage = 'finance:payout:manage';
const amount = { shouldAmount: '20.00', platformFee: '0.00', channelFee: '0.00' };
const sheet = '.mw-saas-sheet', table = 'table:has([aria-label="全选当前页流水"])';
type Context = { workScopeMode: 'STORE' | 'CITY' | 'COMPANY'; currentWorkStoreId: string | null; currentWorkCityId: string | null };
type Profile = AuthMePayload & { workContext: Context };
type Bill = Awaited<ReturnType<typeof billDetail>>;
type Flow = { id: string; serialNumber: string; version: number };
type Order = { id: string; orderNo: string; financeFlowId: string; bankAccountMasked: string };
type Wallet = { id: string; walletName: string };
type Entry = { billId: string; billCode: string; housingId: string; contractId: string; payKey: string; flow?: Flow;
  payeeName: string; orders: { key: string; id?: string }[] };
type Fixture = { bill: Bill; flow: Flow; entry: Entry };
const entries: Entry[] = [], browsers: CdpBrowser[] = [];
const sessions: { api: ApiClient; original: Context }[] = [];
let prefix: string, file: string, admin: ApiClient, scoped: ApiClient, readonly: ApiClient;
let writer: CdpBrowser, reader: CdpBrowser, network: NetworkLog;
let target: Fixture, control: Fixture, walletId: string;

function save() {
  writeFileSync(`${file}.tmp`, JSON.stringify({ prefix, companyId, storeId, walletId, entries }), { mode: 0o600, flush: true });
  renameSync(`${file}.tmp`, file);
}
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
  const code = `${prefix}386-${label}`;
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
  const entry: Entry = { billId: bill.id, billCode: bill.billCode, housingId: house.id, contractId: bill.contractId,
    payKey: randomUUID(), payeeName: `${code}收款`, orders: [] };
  entries.push(entry);
  save();
  const paid = apiData('现金付 20', await admin.post<Flow>(`${bills}/${bill.id}/settle`, { version: bill.version,
    tradeAmount: '20.00', transactionAt: `${shanghaiToday()}T12:00:00Z`, paymentMethodCode: 'cash',
    evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
  }, { headers: { 'Idempotency-Key': entry.payKey } }));
  entry.flow = { id: paid.id, serialNumber: paid.serialNumber, version: paid.version };
  save();
  expect(paid).toMatchObject({ auditStatus: 'PENDING', reviewStatus: 'PENDING', cashierStatus: 'PENDING', finalAuditStatus: 'PENDING' });
  return { bill, flow: entry.flow, entry };
}

async function firstTestWallet(api: ApiClient) {
  const wallets = apiData('读取启用钱包', await api.get<Wallet[]>(walletsUrl));
  const isTest = (w: Wallet) => w.id === DEMO_IDS.walletAlpha || w.walletName.startsWith('测试-勿用');
  if (!wallets.some(isTest)) throw new Error('缺启用的测试钱包');
  if (!isTest(wallets[0])) throw new Error('wallets[0] 不是启用的测试钱包，停止点检');
  return wallets[0].id;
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
  file = `${state}.386.json`;
  const w = await login(process.env.POST_DEPLOY_FINANCE_SCOPE_ACCOUNT, process.env.POST_DEPLOY_FINANCE_SCOPE_PASSWORD);
  writer = w.browser; scoped = w.api;
  expect(w.me).toMatchObject({ displayName: '测试-勿用-财务范围点检', isSuperManager: false, dataRange: 'GROUP', storeId,
    workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId },
    fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true } });
  expect(w.me.authCodes).toEqual(expect.arrayContaining(['finance', 'finance:bill:view', 'finance:flow:view', 'finance:flow:reverse',
    'finance:flow:audit', 'finance:flow:cashier_final', manage]));
  walletId = await firstTestWallet(scoped);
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
  expect(r.me.authCodes).not.toContain(manage);
  const manager = await loginRole('adminAlpha').catch(() => { throw new Error('备数账号登录失败'); });
  admin = new ApiClient({ token: manager.accessToken });
  expect((await remember(admin)).isSuperManager).toBe(true);
  for (const api of [admin, readonly]) apiData('选择夹具工作店', await api.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
  network = await NetworkLog.attach(writer);
  target = await prepare('同组', own);
  // /auth/me 没有核心字段矩阵。实读整租房东首期，须同时通过 purchasePrice 和 houseDeposit 的有效访问检查。
  expect(await billDetail(scoped, target.bill.id), '核实整租房东 purchasePrice／houseDeposit 有效读权').toMatchObject({
    receivableAmount: '100.00', realAmount: '20.00', debtAmount: '80.00', billStatus: 'PARTIAL', items: [],
    flows: [{ id: target.flow.id, billItemId: null, allocatedAmount: '-20.00' }],
  });
  control = await prepare('他组', outside);
  expect((await scoped.get(`${bills}/${control.bill.id}`)).status).toBe(404);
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
async function checkDownload(own: Order, hidden: Order) {
  const dir = mkdtempSync(join(writer.getUserDataDir(), '386-'));
  const [port, path] = readFileSync(join(writer.getUserDataDir(), 'DevToolsActivePort'), 'utf8').trim().split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  try {
    await once(socket, 'open');
    const configured = once(socket, 'message');
    socket.send(JSON.stringify({ id: 1, method: 'Browser.setDownloadBehavior', params: { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true } }));
    expect(JSON.parse((await configured)[0].data)).toEqual({ id: 1, result: {} });
    // 等 Chrome 自身的完成事件再读磁盘；导出成功提示出现时文件仍可能在写入。
    const downloaded = new Promise<{ filename: string; guid: string; state: string }>(resolve => {
      let filename: string, guid: string;
      socket.addEventListener('message', ({ data }) => {
        const { method, params } = JSON.parse(data);
        if (method === 'Browser.downloadWillBegin') {
          filename = params.suggestedFilename;
          guid = params.guid;
        }
        if (method === 'Browser.downloadProgress' && params.guid === guid && params.state !== 'inProgress') {
          resolve({ filename, guid, state: params.state });
        }
      });
    });
    await clickText(writer, sheet, '导出报表');
    await writer.waitForText('已导出代付报表 Excel：代付清分报表_');
    const { state, guid, filename } = await downloaded;
    expect(state).toBe('completed');
    expect(filename).toMatch(/^代付清分报表_\d{4}-\d{2}-\d{2}\.xlsx$/);
    const workbook = xlsx.read(readFileSync(join(dir, guid)));
    const rows = xlsx.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets['第1页']);
    expect(rows.filter(r => r['代付单号'] === own.orderNo)).toMatchObject([{
      应代付金额: 20, 平台服务费: 0, 渠道手续费: 0, 最终实付净额: 20, 状态: 'QUEUED', 收款账号: own.bankAccountMasked,
    }]);
    expect(rows.some(r => r['代付单号'] === hidden.orderNo)).toBe(false);
  } finally { socket.close(); }
}

function orderBody(p: Fixture) {
  if (!entries.includes(p.entry) || p.entry.flow?.id !== p.flow.id || !walletId) throw new Error('代付目标不在本轮清单');
  return { financeFlowId: p.flow.id, storeId, walletId, publicTag: 'PRIVATE_PERSON', ...amount,
    payeeName: p.entry.payeeName, bankAccountNo: '0000000000000000' };
}
function recordRequest(p: Fixture, key: string) {
  const request: Entry['orders'][number] = { key };
  p.entry.orders.push(request);
  save();
  return request;
}
async function directOrder(api: ApiClient, p: Fixture, status: number) {
  const body = { ...orderBody(p), bankName: `${prefix}银行` };
  const request = recordRequest(p, randomUUID());
  const response = await api.post<Order>(payouts, body, { headers: { 'Idempotency-Key': request.key } });
  expect(response.status).toBe(status);
  if (status === 201) {
    expect(response.data).toMatchObject({ ...amount, financeFlowId: p.flow.id, finalNetAmount: '20.00', orderStatus: 'QUEUED' });
    request.id = response.data.id;
    save();
  }
  return response.data;
}

async function queueFromRow() {
  await unposted(writer);
  const row = await search(writer, target.flow);
  // 弹窗没有钱包选择器，核浏览器自己的钱包响应，再核实际 POST，均不得更改。
  await writer.evaluate(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const res = await send(url, init);
      if (new URL(String(url), location.origin).pathname === '/api/v1/finance/wallets') {
        window.fetch = send;
        document.body.dataset.firstWallet = (await res.clone().json()).data?.[0]?.id ?? '';
      }
      return res;
    };
  });
  await writer.click(`${row} button[title="立即代付"]`);
  await writer.waitForSelector('body[data-first-wallet]');
  expect(await writer.evaluate(() => document.body.dataset.firstWallet)).toBe(walletId);
  const expected = orderBody(target);
  expect(await fieldValue(writer, await field(writer, 'form', '应付金额'))).toBe('20.00');
  for (const [label, value] of [['平台费', '0.00'], ['通道费', '0.00'], ['收款人姓名', expected.payeeName],
    ['银行卡号 (自动 AES-256-GCM 加密存库)', expected.bankAccountNo]]) {
    await writer.fill(await field(writer, 'form', label), value);
  }
  await writer.evaluate((expected: Record<string, string>) => {
    const send = window.fetch.bind(window);
    let submitted = false;
    window.fetch = async (url, init) => {
      if (init?.method !== 'POST') return send(url, init);
      const path = new URL(String(url), location.origin);
      const actual = JSON.parse(String(init.body)), key = new Headers(init.headers).get('Idempotency-Key');
      if (submitted || path.origin !== location.origin || path.pathname !== '/api/v1/finance/payouts' || !key ||
        !Object.entries(expected).every(([name, value]) => actual[name] === value)) throw new Error('代付请求与本轮清单不符');
      submitted = true;
      document.body.dataset.payoutKey = key;
      await new Promise<void>(resolve => window.addEventListener('payout-key-saved', () => resolve(), { once: true }));
      const res = await send(url, init);
      const data = (await res.clone().json()).data;
      document.body.dataset.payoutResult = JSON.stringify({ status: res.status, data });
      return res;
    };
  }, expected);
  await clickText(writer, 'form', '确认代付排队');
  await writer.waitForSelector('body[data-payout-key]');
  const request = recordRequest(target, await writer.evaluate(() => document.body.dataset.payoutKey!));
  await writer.evaluate(() => window.dispatchEvent(new Event('payout-key-saved')));
  await writer.waitForSelector('body[data-payout-result]');
  const result = await writer.evaluate(() => JSON.parse(document.body.dataset.payoutResult!));
  expect(result.status).toBe(201);
  expect(result.data).toMatchObject({ ...amount, financeFlowId: target.flow.id, finalNetAmount: '20.00', orderStatus: 'QUEUED' });
  request.id = result.data.id;
  save();
  await writer.waitForText('四段净额守恒代付出款单已入队');
  return result.data as Order;
}

async function successFooter() {
  await writer.goto(`${WEB_BASE_URL}/finance?tab=payouts`);
  // 按夹具店触发真实汇总并等待响应，避免拿加载期间的默认零值作为成功底栏。
  await writer.evaluate((store: string) => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const path = new URL(String(url), location.origin), res = await send(url, init);
      if (path.pathname === '/api/v1/finance/payouts/summary' && path.searchParams.get('storeId') === store &&
        path.searchParams.get('successOnly') === 'true') {
        const { data } = await res.clone().json();
        document.body.dataset.successSummary = JSON.stringify({ status: res.status, data });
        window.fetch = send;
      }
      return res;
    };
  }, storeId);
  await selectMwOption(writer, sheet, { selector: '[aria-label="代付店面筛选"]' }, { value: storeId });
  await writer.waitForSelector('body[data-success-summary]');
  const { status, data } = await writer.evaluate(() => JSON.parse(document.body.dataset.successSummary!));
  expect(status).toBe(200);
  await writer.waitForText(`总笔数：${data.totalCount}笔 | 总账单：${data.totalBillAmount}元`);
  await writer.waitForText(`总实付：${data.totalActualAmount}元`);
  const text = await readText(writer, '[data-probe="payout-summary"]');
  expect(text).toContain(`总应付：${data.totalPayableAmount}元`);
  expect(text).toContain('此处只统计成功的订单');
  return text;
}
async function fixtureOrders() {
  const found: Order[] = [];
  for (let page = 1; ; page++) {
    const res = await scoped.get<Order[]>(payouts, { query: { page, pageSize: 100 } });
    const rows = apiData('查询当前范围代付单', res);
    found.push(...rows.filter(o => entries.some(e => e.flow?.id === o.financeFlowId)));
    const pagination = res.meta?.pagination;
    if (!pagination || pagination.page !== page) throw new Error('代付分页回包不符');
    if (page * 100 >= pagination.total) return found;
  }
}

it('从所选原流入队；管理页、下载及底栏一致；同店他组、切店及只读均不得代付', async () => {
  let readable: Fixture | undefined;
  for (const p of [target, control]) {
    const rows = apiData('只读查本轮原流', await readonly.get<Flow[]>(flows, { query: { keyword: p.flow.serialNumber, cashierStatus: 'PENDING' } }));
    if (rows.some(f => f.id === p.flow.id)) { readable = p; break; }
  }
  if (!readable) throw new Error('只读账号无可见的本轮原流');
  await unposted(reader);
  const readRow = await search(reader, readable.flow);
  expect(await reader.evaluate(sel => Boolean(document.querySelector(`${sel} button[title="立即代付"]`)), readRow)).toBe(false);
  for (const url of [payouts, `${payouts}/summary`, `${payouts}/export`]) expect((await readonly.get(url)).status).toBe(403);

  const baseline = await successFooter();
  const own = await queueFromRow();
  expect(await firstTestWallet(admin)).toBe(walletId);
  const controlFlow = apiData('核对他组原流与门店', await admin.get<Flow[]>(flows, { query: { keyword: control.flow.serialNumber } }));
  expect(controlFlow).toMatchObject([{ id: control.flow.id, storeId, tradeAmount: '20.00' }]);
  const hidden = await directOrder(admin, control, 201);
  expect(await successFooter()).toBe(baseline);
  expect((await fixtureOrders()).map(o => [o.id, o.orderNo])).toEqual([[own.id, own.orderNo]]);
  await writer.fill('input[placeholder="转款姓名"]', target.entry.payeeName);
  await writer.waitForText(target.entry.payeeName);
  const row = `${sheet} .mw-qft-table tbody tr`;
  expect(await readText(writer, row)).toContain(target.entry.payeeName);
  await clickText(writer, row, '查看');
  const detail = '[role="dialog"][aria-label="订单详情"]';
  for (const value of [own.orderNo, target.flow.serialNumber, '20.00元']) expect(await readText(writer, detail)).toContain(value);
  await clickText(writer, detail, '关闭');
  await checkDownload(own, hidden);
  expect(await openFinanceBill({ browser: writer, network, api: scoped }, target.bill, 'PAYABLE', '100.00', '20.00', '80.00'))
    .toMatchObject({ items: [], flows: [{ id: target.flow.id }] });

  await directOrder(readonly, readable, 403);
  await unposted(writer);
  await search(writer, control.flow, false);
  await directOrder(scoped, control, 403);
  await switchStore(DEMO_IDS.storeXuhui);
  try {
    await unposted(writer);
    await search(writer, target.flow, false);
    expect(await fixtureOrders()).toHaveLength(0);
    await directOrder(scoped, target, 403);
  } finally { await switchStore(storeId); }
});

async function switchStore(id: string) {
  const from = network.mark();
  await selectMwOption(writer, 'body', { selector: 'button[aria-label="工作门店"]' }, { value: id });
  const call = await network.next(from, 'work-context', '顶栏切店', c => c.method === 'PUT');
  expect(call.status).toBe(200);
  expect(call.body).toEqual({ mode: 'STORE', storeId: id });
  expect((await profile(scoped)).workContext).toMatchObject({ workScopeMode: 'STORE', currentWorkStoreId: id });
}
// 公共清理找不到零分摊流；先按清单核企业、店、单、付款键及唯一凭据，再交还 runner。
function cleanPayments() {
  if (!entries.length) return;
  const state = readFileSync(file).toString('base64');
  const script = `
    import { readlink } from 'node:fs/promises';
    import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';
    const manifest = JSON.parse(Buffer.from(process.env.STAGE_SCOPE, 'base64'));
    const { prefix, entries, walletId } = manifest;
    const check = ok => { if (!ok) throw new Error('本轮归属核验失败'); };
    const companyId = '${companyId}', storeId = '${storeId}';
    const db = createRuntimePrismaClient();
    try {
      check(manifest.companyId === companyId && manifest.storeId === storeId &&
        /^测试-勿用-[a-f0-9]{16}-$/.test(prefix) && await readlink('${lock}') === prefix);
      await runInTenantTx(db, companyId, async tx => {
        const originalIds = [], reversalIds = [], orderIds = [];
        for (const e of entries) {
          check(await tx.financeBill.count({ where: { companyId, storeId, id: e.billId, billCode: e.billCode,
            housingId: e.housingId, contractId: e.contractId, tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE', billTerm: '第1期',
            housing: { companyId, storeId, houseCode: { startsWith: prefix }, doorNumber: { startsWith: prefix } } } }) === 1);
          const originals = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: e.payKey },
            include: { _count: { select: { allocations: true } } } });
          check(originals.length === 1 || (!e.flow && !originals.length));
          if (!originals.length) { check(!e.orders.length); continue; }
          const [f] = originals;
          check(f.storeId === storeId && f.natureCode === 'NORMAL' && !f.reversedFromFlowId && !f._count.allocations &&
            f.tradeDirection === 'PAYABLE' && f.tradeAmount.eq(20) && (!e.flow || (e.flow.id === f.id && e.flow.serialNumber === f.serialNumber)));
          const logs = await tx.financialAuditLog.findMany({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: f.id, actionCode: 'LANDLORD_STAGE_SETTLED' } });
          check(logs.length === 1 && logs[0].afterState?.billId === e.billId && logs[0].afterState?.tradeDirection === 'PAYABLE' && logs[0].deltaAmount?.eq(20));
          const orders = await tx.entrustPayoutOrder.findMany({ where: { companyId,
            OR: [{ financeFlowId: f.id }, { idempotencyKey: { in: e.orders.map(r => r.key) } }] },
            select: { id: true, idempotencyKey: true, storeId: true, walletId: true, financeFlowId: true, payeeName: true } });
          check(e.payeeName.startsWith(prefix) && e.orders.every(r => !r.id || orders.some(o => o.id === r.id && o.idempotencyKey === r.key)));
          for (const o of orders) {
            check(o.storeId === storeId && o.walletId === walletId && o.financeFlowId === f.id && o.payeeName === e.payeeName &&
              e.orders.some(r => r.key === o.idempotencyKey && (!r.id || r.id === o.id)));
            orderIds.push(o.id);
          }
          const children = await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: f.id }, include: { _count: { select: { allocations: true } } } });
          check(children.every(c => c.storeId === storeId && c.natureCode === 'REVERSAL' && !c._count.allocations));
          originalIds.push(f.id);
          reversalIds.push(...children.map(c => c.id));
        }
        const ids = [...originalIds, ...reversalIds];
        const orderWhere = { companyId, storeId, id: { in: orderIds } };
        const outbox = { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: { in: ids } };
        const alerts = { companyId, entityType: 'FinanceFlowRecord', entityId: { in: ids }, alertType: 'FLOW_REVERSED' };
        await tx.entrustPayoutOrder.deleteMany({ where: orderWhere });
        await tx.domainOutboxEvent.deleteMany({ where: outbox });
        await tx.auditTodoAlert.deleteMany({ where: alerts });
        await tx.financeFlowRecord.deleteMany({ where: { companyId, storeId, id: { in: reversalIds } } });
        await tx.financeFlowRecord.deleteMany({ where: { companyId, storeId, id: { in: originalIds } } });
        check(!await tx.entrustPayoutOrder.count({ where: orderWhere }) && !await tx.domainOutboxEvent.count({ where: outbox }) &&
          !await tx.auditTodoAlert.count({ where: alerts }) && !await tx.financeFlowRecord.count({ where: { companyId, id: { in: ids } } }));
      });
    } catch { process.exitCode = 1; } finally { await db.$disconnect(); }`;
  try {
    execFileSync('ssh', [...ssh, `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && STAGE_SCOPE=${state} node --input-type=module -`],
      { input: script, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch { throw new Error(`代付单或分期流水清理未通过，保留清单：${file}`); }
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
  if (entries.length) unlinkSync(file);
});

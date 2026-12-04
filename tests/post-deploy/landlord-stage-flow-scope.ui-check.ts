import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ApiClient } from '../e2e/lib/api-client.js';
import { loginRole, type AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, field, NetworkLog, readText, selectMwOption } from './browser.js';
import { apiData, billDetail, openFinanceBill, shanghaiToday } from './fixtures.js';

const xlsx = createRequire(new URL('../../apps/api/package.json', import.meta.url))('xlsx') as typeof import('../../apps/api/node_modules/xlsx');
const host = 'http://mengine-test.tail368a7a.ts.net:8080';
const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong;
const lock = `/opt/mengine-rental/shared/.ui-check-${companyId}.lock`;
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const sheet = '.mw-saas-sheet', table = 'table:has([aria-label="全选当前页流水"])';
const dialog = '[role="dialog"][aria-label^="流水详情"]';
const finance = '/api/v1/finance';
type Context = { workScopeMode: 'STORE' | 'CITY' | 'COMPANY'; currentWorkStoreId: string | null; currentWorkCityId: string | null };
type Profile = AuthMePayload & { workContext: Context };
type Flow = { id: string; serialNumber: string; version: number };
type Bill = Awaited<ReturnType<typeof billDetail>>;
type Entry = { billId: string; housingId: string; contractId: string; payKey: string; flow?: Flow; reverseKeys: string[] };
const entries: Entry[] = [];
const browsers: CdpBrowser[] = [];
const sessions: { api: ApiClient; original: Context }[] = [];
let file: string, prefix: string, admin: ApiClient, writer: CdpBrowser, reader: CdpBrowser;
let scoped: ApiClient, readonly: ApiClient, network: NetworkLog;
let target: { bill: Bill; flow: Flow; entry: Entry }, control: typeof target;

function save() { writeFileSync(file, JSON.stringify({ prefix, entries }), { mode: 0o600 }); }
const profile = async (api: ApiClient) => apiData('读取当前会话身份与工作范围', await api.get<Profile>('/api/v1/auth/me'));
async function remember(api: ApiClient) {
  const me = await profile(api);
  sessions.push({ api, original: me.workContext });
  expect(me.companyId).toBe(companyId);
  return me;
}
async function login(account?: string, password?: string) {
  if (!account || !password) throw new Error('未配置预置的受限财务点检账号');
  const browser = await CdpBrowser.launch();
  browsers.push(browser);
  await browser.loginWebUi(account, password).catch(() => { throw new Error('受限财务点检登录失败'); });
  const token = await browser.evaluate<string | null>(() => {
    const key = 'mengine_auth_session_v2', head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken ?? null;
  });
  if (!token) throw new Error('受限浏览器缺少有效会话');
  const api = new ApiClient({ token });
  return { browser, api, me: await remember(api) };
}

async function prepare(label: string, groupId: string) {
  const houseCode = `${prefix}${label}`;
  const house = apiData('按组登记本轮整租房源', await admin.post<{ id: string; landlordContractId: string }>('/api/v1/housings/register', {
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
    const pending = apiData('查本轮房东待审', await admin.get<{ id: string; version: number; bizEntityId: string }[]>('/api/v1/approvals', {
      query: { bizScene: scene, auditStatus: 'PENDING', pageSize: 100 },
    }));
    for (const a of pending.filter(a => a.bizEntityId === house.landlordContractId)) {
      apiData('通过本轮合同审批', await admin.post(`/api/v1/approvals/${a.id}/decision`, { decision: 'APPROVE', version: a.version }));
    }
  }
  const rows = apiData('查本轮首期', await admin.get<Bill[]>(`${finance}/bills`, { query: { keyword: houseCode, tradeDirection: 'PAYABLE' } }));
  const first = rows.filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
  expect(first).toHaveLength(1);
  const bill = await billDetail(admin, first[0].id);
  expect(bill).toMatchObject({ receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00', items: [] });
  const entry: Entry = { billId: bill.id, housingId: house.id, contractId: bill.contractId, payKey: randomUUID(), reverseKeys: [] };
  entries.push(entry);
  save();
  const flow = apiData('现金付 20', await admin.post<Flow>(`${finance}/bills/${bill.id}/settle`, {
    version: bill.version, tradeAmount: '20.00', transactionAt: `${shanghaiToday()}T12:00:00Z`, paymentMethodCode: 'cash',
    evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
  }, { headers: { 'Idempotency-Key': entry.payKey } }));
  entry.flow = { id: flow.id, serialNumber: flow.serialNumber, version: flow.version };
  save();
  expect(await billDetail(admin, bill.id)).toMatchObject({ realAmount: '20.00', debtAmount: '80.00',
    flows: [{ id: flow.id, billItemId: null, allocatedAmount: '-20.00' }] });
  return { bill, flow, entry };
}

beforeAll(async () => {
  const state = process.env.POST_DEPLOY_STATE;
  if (WEB_BASE_URL !== host || API_BASE_URL !== host || !state) throw new Error('仅限 mengine-test 独占窗口');
  prefix = JSON.parse(readFileSync(state, 'utf8')).prefix;
  if (!/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) || execFileSync('ssh', [...ssh, `readlink ${lock}`], { encoding: 'utf8' }).trim() !== prefix) {
    throw new Error('没有本轮独占锁');
  }
  file = `${state}.384.json`;
  const w = await login(process.env.POST_DEPLOY_FINANCE_SCOPE_ACCOUNT, process.env.POST_DEPLOY_FINANCE_SCOPE_PASSWORD);
  writer = w.browser; scoped = w.api;
  expect(w.me).toMatchObject({ isSuperManager: false, dataRange: 'GROUP', storeId,
    workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId } });
  expect(w.me.authCodes).toEqual(expect.arrayContaining(['finance:bill:view', 'finance:flow:view', 'finance:flow:reverse']));
  expect(w.me.fieldMaskingConfig).toMatchObject({ viewHouseJoePrice: true, viewHouseDepositMoney: true });
  const groups: string[] = [DEMO_IDS.groupPudongA, DEMO_IDS.groupPudongB];
  const own = groups.find(id => id === w.me.groupId), other = groups.find(id => id !== w.me.groupId);
  if (!own || !other) throw new Error('受限经办人须属于浦东两个夹具组之一');
  expect(w.me.visibleRangePolicy.canSeeStoreGroupIds).not.toContain(other);
  const options = apiData('核实可选门店', await scoped.get<{ stores: { id: string }[] }>('/api/v1/auth/work-context'));
  expect(options.stores.map(s => s.id)).toEqual(expect.arrayContaining([storeId, DEMO_IDS.storeXuhui]));
  const r = await login(process.env.POST_DEPLOY_FINANCE_READONLY_ACCOUNT, process.env.POST_DEPLOY_FINANCE_READONLY_PASSWORD);
  reader = r.browser; readonly = r.api;
  expect(r.me.isSuperManager).toBe(false);
  expect(r.me.authCodes).toContain('finance:flow:view');
  expect(r.me.authCodes).not.toContain('finance:flow:reverse');
  const manager = await loginRole('adminAlpha').catch(() => { throw new Error('夹具账号登录失败'); });
  admin = new ApiClient({ token: manager.accessToken });
  expect((await remember(admin)).isSuperManager).toBe(true);
  for (const api of [admin, readonly]) apiData('选择夹具门店', await api.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
  network = await NetworkLog.attach(writer);
  target = await prepare('384-同组', own);
  control = await prepare('384-他组', other);
});

async function search(browser: CdpBrowser, tab: 'unposted' | 'flows', flow: Flow, visible: boolean) {
  await browser.goto(`${WEB_BASE_URL}/finance?tab=${tab}`);
  const input = `${sheet} input[placeholder^="综合查询"]`;
  await browser.waitForSelector(input);
  // 等按本号的真实 200 响应，不能把加载占位或带原店筛选的 403 当查空。
  await browser.evaluate((serial: string) => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const path = new URL(String(url), location.origin);
      const res = await send(url, init);
      if (path.pathname === '/api/v1/finance/flows' && path.searchParams.get('keyword') === serial) {
        const { data, meta } = await res.clone().json();
        document.body.dataset.stageScopeList = JSON.stringify({
          status: res.status, store: path.searchParams.get('storeId'), total: meta?.pagination?.total,
          cashier: path.searchParams.get('cashierStatus'), ids: Array.isArray(data) ? data.map(f => f.id) : [],
        });
        window.fetch = send;
      }
      return res;
    };
  }, flow.serialNumber);
  await browser.fill(input, flow.serialNumber);
  await browser.waitForSelector('body[data-stage-scope-list]');
  expect(await browser.evaluate(() => JSON.parse(document.body.dataset.stageScopeList!))).toEqual({
    status: 200, store: null, total: visible ? 1 : 0, cashier: tab === 'unposted' ? 'PENDING' : null, ids: visible ? [flow.id] : [],
  });
  await browser.waitForText(`第 1 页/共 ${visible ? 1 : 0} 条`);
  const row = `${table} tr:has(input[aria-label=${JSON.stringify(`选择流水 ${flow.serialNumber}`)}])`;
  if (visible) await browser.waitForSelector(row);
  else await browser.waitForText('暂无匹配的实收付流水记录');
  return row;
}

async function checkDownload(label: string, serials: string[]) {
  const dir = mkdtempSync(join(writer.getUserDataDir(), '384-'));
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
    await clickText(writer, sheet, `导出${label}`);
    await writer.waitForText(`已导出实收付流水 Excel：流水账${label}列表_`);
    const { state, guid, filename } = await downloaded;
    expect(state).toBe('completed');
    expect(filename).toMatch(new RegExp(`^流水账${label}列表_\\d+\\.xlsx$`));
    const workbook = xlsx.read(readFileSync(join(dir, guid)));
    expect(xlsx.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets['第1页']).map(r => r['财务流水号'])).toEqual(serials);
  } finally { socket.close(); }
}

async function denied(api: ApiClient, fixture: typeof target, status: number) {
  const key = randomUUID();
  fixture.entry.reverseKeys.push(key);
  save();
  expect((await api.post(`${finance}/flows/${fixture.flow.id}/reverse`, {
    version: fixture.flow.version, reverseReason: `${prefix}权限对照`,
  }, { headers: { 'Idempotency-Key': key } })).status).toBe(status);
}

async function switchStore(id: string) {
  const from = network.mark();
  await selectMwOption(writer, 'body', { selector: 'button[aria-label="工作门店"]' }, { value: id });
  const call = await network.next(from, 'work-context', '顶栏切换工作门店', c => c.method === 'PUT');
  expect(call.status).toBe(200);
  expect(call.body).toEqual({ mode: 'STORE', storeId: id });
  expect((await profile(scoped)).workContext).toMatchObject({ workScopeMode: 'STORE', currentWorkStoreId: id });
}

it('受限账号按完整号查两页签、统计及两种下载，同店他组和切店均不能冲', async () => {
  for (const tab of ['unposted', 'flows'] as const) {
    for (const [fixture, visible] of [[target, true], [control, false]] as const) {
      await search(writer, tab, fixture.flow, visible);
      await clickText(writer, sheet, '展开收支余额统计');
      await writer.waitForText(`总笔数：${visible ? 1 : 0} 笔`);
      for (const value of ['收入流水合计：¥0.00', `支出流水合计：¥${visible ? '20.00' : '0.00'}`, `净流入额：¥${visible ? '-20.00' : '0.00'}`]) {
        expect(await readText(writer, sheet)).toContain(value);
      }
      for (const label of ['汇总', '明细']) await checkDownload(label, visible ? [fixture.flow.serialNumber] : []);
    }
  }
  await denied(scoped, control, 404);
  await switchStore(DEMO_IDS.storeXuhui);
  await search(writer, 'flows', target.flow, false);
  await denied(scoped, target, 404);
  await switchStore(storeId);
  const row = await search(reader, 'unposted', target.flow, true);
  await clickText(reader, row, '查看');
  expect(await readText(reader, dialog)).not.toContain('红冲该笔流水');
  await denied(readonly, target, 403);
});

it('切回后从原行红冲，重新打开原单核账', async () => {
  const ui = { browser: writer, network, api: scoped };
  await openFinanceBill(ui, target.bill, 'PAYABLE', '100.00', '20.00', '80.00');
  const row = await search(writer, 'unposted', target.flow, true);
  await clickText(writer, row, '查看');
  expect(await readText(writer, dialog)).toContain(target.bill.billCode);
  await clickText(writer, dialog, '红冲该笔流水');
  const reason = `${prefix}冲回同组首期`;
  await writer.fill(await field(writer, 'form', '红冲原因（必填，至少4字）'), reason);
  // 真实按钮生成请求键，先把键写入本轮清单再发送；不复制登录头或更改请求。
  await writer.evaluate((id: string, version: number, reason: string) => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (init?.method !== 'POST') return send(url, init);
      const path = new URL(String(url), location.origin), body = JSON.parse(String(init.body));
      const key = new Headers(init.headers).get('Idempotency-Key');
      if (path.origin !== location.origin || path.pathname !== `/api/v1/finance/flows/${id}/reverse` ||
        body.version !== version || body.reverseReason !== reason || !key) throw new Error('红冲表单与本轮目标不符');
      document.body.dataset.stageReverseKey = key;
      await new Promise<void>(resolve => window.addEventListener('stage-key-saved', () => resolve(), { once: true }));
      return send(url, init);
    };
  }, target.flow.id, target.flow.version, reason);
  await clickText(writer, 'form', '确认红冲');
  await writer.waitForSelector('body[data-stage-reverse-key]');
  target.entry.reverseKeys.push(await writer.evaluate(() => document.body.dataset.stageReverseKey!));
  save();
  await writer.evaluate(() => window.dispatchEvent(new Event('stage-key-saved')));
  await writer.waitForText('已完成反平账红冲');
  expect((await openFinanceBill(ui, target.bill, 'PAYABLE', '100.00', '0.00', '100.00')).flows).toEqual([]);
  expect(await billDetail(admin, control.bill.id)).toMatchObject({ realAmount: '20.00', debtAmount: '80.00', flows: [{ id: control.flow.id }] });
});

// 公共 EXIT 清理按房源和分摊找流；零分摊原流与冲正必须先按本轮原单及完整请求键清理。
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
          check(await tx.financeBill.count({ where: { companyId, storeId, id: e.billId, housingId: e.housingId,
            contractId: e.contractId, tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE', billTerm: '第1期',
            housing: { companyId, storeId, houseCode: { startsWith: prefix }, doorNumber: { startsWith: prefix } } } }) === 1);
          const include = { _count: { select: { allocations: true } } };
          const originals = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: e.payKey }, include });
          check(originals.length === 1 || (!e.flow && !originals.length));
          if (!originals.length) continue;
          const [f] = originals;
          check(f.storeId === storeId && f.tradeDirection === 'PAYABLE' && f.natureCode === 'NORMAL' &&
            !f.reversedFromFlowId && !f._count.allocations && (!e.flow || f.id === e.flow.id));
          const logs = await tx.financialAuditLog.findMany({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: f.id, actionCode: 'LANDLORD_STAGE_SETTLED' } });
          check(logs.every(l => l.afterState?.billId === e.billId));
          const children = await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: f.id }, include });
          check(children.every(c => c.storeId === storeId && c.natureCode === 'REVERSAL' && !c._count.allocations && e.reverseKeys.includes(c.idempotencyKey)));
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
      await Promise.all(browsers.map(browser => browser.close()));
    } finally { cleanPayments(); }
  }
});

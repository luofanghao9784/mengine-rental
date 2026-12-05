import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { REDACTED_MONEY } from '../../packages/domain-rules/src/redacted-money.js';
import { ApiClient } from '../e2e/lib/api-client.js';
import { loginRole, type AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, NetworkLog, selectMwOption } from './browser.js';
import { apiData, billDetail, contractBills, shanghaiToday } from './fixtures.js';

const xlsx = createRequire(new URL('../../apps/api/package.json', import.meta.url))('xlsx') as typeof import('../../apps/api/node_modules/xlsx');
const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong;
const host = 'http://mengine-test.tail368a7a.ts.net:8080', lock = `/opt/mengine-rental/shared/.ui-check-${companyId}.lock`;
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const finance = '/api/v1/finance', sheet = '.mw-saas-sheet';
type Context = { workScopeMode: 'STORE' | 'CITY' | 'COMPANY'; currentWorkCityId: string | null; currentWorkStoreId: string | null };
type Profile = AuthMePayload & { workContext: Context };
type Flow = { id: string; serialNumber: string };
type Entry = { housingId: string; contractId: string; billId: string; payKey: string; flow?: Flow };
const entries: Entry[] = [], browsers: CdpBrowser[] = [], sessions: { api: ApiClient; context?: Context }[] = [];
let manifest: string, prefix: string, admin: ApiClient, network: NetworkLog;
let group: Awaited<ReturnType<typeof login>>, reader: typeof group;
let target: Awaited<ReturnType<typeof prepare>>, other: typeof target;

const profile = async (api: ApiClient) => apiData('核对当前会话', await api.get<Profile>('/api/v1/auth/me'));
async function remember(api: ApiClient) {
  const session: typeof sessions[number] = { api };
  sessions.push(session);
  const me = await profile(api);
  session.context = me.workContext;
  expect(me.companyId).toBe(companyId);
  return me;
}
async function login(account?: string, password?: string) {
  if (!account || !password) throw new Error('缺少预置财务点检账号');
  const browser = await CdpBrowser.launch();
  browsers.push(browser);
  await browser.loginWebUi(account, password).catch(() => { throw new Error('受限财务登录失败'); });
  const token = await browser.evaluate(() => {
    const key = 'mengine_auth_session_v2', head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken ?? null;
  });
  if (typeof token !== 'string' || !token) throw new Error('浏览器没有有效会话');
  const api = new ApiClient({ token });
  return { browser, api, me: await remember(api) };
}

function save() { writeFileSync(manifest, JSON.stringify({ prefix, entries }), { mode: 0o600 }); }
async function prepare(label: string, groupId: string) {
  const houseCode = `${prefix}388-${label}`;
  const house = apiData('登记本轮指定组的房源', await admin.post<{ id: string; landlordContractId: string }>('/api/v1/housings/register', {
    storeId, groupId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
    houseCode, doorNumber: houseCode, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
    landlordName: `${houseCode}房东`, landlordPhone: `138${randomInt(10000000, 100000000)}`,
    hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31', joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
  }));
  const stateFile = process.env.POST_DEPLOY_STATE!, state = JSON.parse(readFileSync(stateFile, 'utf8'));
  expect(state.prefix).toBe(prefix);
  state.housingIds.push(house.id);
  writeFileSync(stateFile, JSON.stringify(state));
  const contractId = house.landlordContractId;
  for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN']) {
    const pending = apiData('查本轮房东待审合同', await admin.get<{ id: string; version: number; bizEntityId: string }[]>('/api/v1/approvals', {
      query: { bizScene: scene, auditStatus: 'PENDING', pageSize: 100 },
    }));
    for (const a of pending.filter(row => row.bizEntityId === contractId)) {
      apiData('通过本轮合同审批', await admin.post(`/api/v1/approvals/${a.id}/decision`, { decision: 'APPROVE', version: a.version }));
    }
  }
  const stages = (await contractBills(admin, { houseCode, contractId })).filter(b => b.tradeDirection === 'PAYABLE' && b.billTerm === '第1期');
  expect(stages).toHaveLength(1);
  const bill = await billDetail(admin, stages[0].id);
  expect(bill).toMatchObject({ receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00', items: [], flows: [] });
  const entry: Entry = { housingId: house.id, contractId, billId: bill.id, payKey: randomUUID() };
  entries.push(entry);
  save();
  const flow = apiData('管理员现金付款', await admin.post<Flow>(`${finance}/bills/${bill.id}/settle`, {
    version: bill.version, tradeAmount: '20.00', paymentMethodCode: 'cash', transactionAt: `${shanghaiToday()}T12:00:00Z`,
    evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
  }, { headers: { 'Idempotency-Key': entry.payKey } }));
  entry.flow = { id: flow.id, serialNumber: flow.serialNumber };
  save();
  expect(await billDetail(admin, bill.id)).toMatchObject({ receivableAmount: '100.00', realAmount: '20.00', debtAmount: '80.00',
    items: [], flows: [{ id: flow.id, serialNumber: flow.serialNumber, billItemId: null, allocatedAmount: '-20.00' }] });
  return { flow, bill };
}

beforeAll(async () => {
  const state = process.env.POST_DEPLOY_STATE;
  if (!state || WEB_BASE_URL !== host || API_BASE_URL !== host) throw new Error('仅限 mengine-test 独占窗口');
  prefix = JSON.parse(readFileSync(state, 'utf8')).prefix;
  if (!/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) || execFileSync('ssh', [...ssh, `readlink ${lock}`], { encoding: 'utf8' }).trim() !== prefix) {
    throw new Error('未持有本轮 Alpha 点检锁');
  }
  manifest = `${state}.388.json`;
  group = await login(process.env.POST_DEPLOY_FINANCE_SCOPE_ACCOUNT, process.env.POST_DEPLOY_FINANCE_SCOPE_PASSWORD);
  expect(group.me).toMatchObject({ isSuperManager: false, dataRange: 'GROUP', storeId,
    workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId }, fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true } });
  expect(group.me.authCodes).toEqual(expect.arrayContaining(['finance:flow:view', 'finance:bill:view']));
  const groups: string[] = [DEMO_IDS.groupPudongA, DEMO_IDS.groupPudongB];
  const own = groups.find(id => id === group.me.groupId), unrelated = groups.find(id => id !== group.me.groupId);
  if (!own || !unrelated) throw new Error('GROUP 账号不属于浦东夹具组');
  expect(group.me.visibleRangePolicy.canSeeStoreGroupIds).not.toContain(unrelated);
  const options = apiData('核可选工作店', await group.api.get<{ stores: { id: string }[] }>('/api/v1/auth/work-context'));
  expect(options.stores.map(s => s.id)).toEqual(expect.arrayContaining([storeId, DEMO_IDS.storeXuhui]));
  reader = await login(process.env.POST_DEPLOY_FINANCE_READONLY_ACCOUNT, process.env.POST_DEPLOY_FINANCE_READONLY_PASSWORD);
  expect(reader.me).toMatchObject({ isSuperManager: false, fieldMaskingConfig: { viewHouseDepositMoney: false } });
  expect(reader.me.memberId).not.toBe(group.me.memberId);
  expect(reader.me.authCodes).toContain('finance:flow:view');
  const manager = await loginRole('adminAlpha').catch(() => { throw new Error('管理员登录失败'); });
  admin = new ApiClient({ token: manager.accessToken });
  expect((await remember(admin)).isSuperManager).toBe(true);
  for (const api of [admin, reader.api]) {
    apiData('选择夹具工作店', await api.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
    expect((await profile(api)).workContext.currentWorkStoreId).toBe(storeId);
  }
  network = await NetworkLog.attach(group.browser);
  target = await prepare('同组', own);
  other = await prepare('他组', unrelated);
});

// 监听本号列表和导出：查空也必须是成功响应，不能把过期页面或 403 当成空表。
async function search(page: CdpBrowser, flow: Flow, visible: boolean) {
  const input = `${sheet} input[placeholder^="综合查询"]`;
  await page.waitForSelector(input);
  await page.evaluate((serial: string) => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const path = new URL(String(url), location.origin), res = await send(url, init);
      if (path.searchParams.get('keyword') !== serial) return res;
      if (path.pathname === '/api/v1/finance/flows') {
        const { data, meta } = await res.clone().json();
        document.body.dataset.summaryList = JSON.stringify({ status: res.status, total: meta?.pagination?.total, ids: data?.map((f: Flow) => f.id) });
      }
      if (path.pathname === '/api/v1/finance/flows/export' && path.searchParams.get('viewMode') === 'summary') {
        document.body.dataset.summaryDownload = String(res.status);
        window.fetch = send;
      }
      return res;
    };
  }, flow.serialNumber);
  await page.fill(input, flow.serialNumber);
  await page.waitForSelector('body[data-summary-list]');
  expect(await page.evaluate(() => JSON.parse(document.body.dataset.summaryList!))).toEqual({
    status: 200, total: visible ? 1 : 0, ids: visible ? [flow.id] : [],
  });
  await page.waitForText(`第 1 页/共 ${visible ? 1 : 0} 条`);
}

async function download(page: CdpBrowser, flow: Flow, amounts?: [number | string, number | string]) {
  await search(page, flow, Boolean(amounts));
  const dir = mkdtempSync(join(page.getUserDataDir(), '388-'));
  const [port, path] = readFileSync(join(page.getUserDataDir(), 'DevToolsActivePort'), 'utf8').trim().split('\n');
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  try {
    await once(socket, 'open');
    const configured = once(socket, 'message');
    socket.send(JSON.stringify({ id: 1, method: 'Browser.setDownloadBehavior', params: { behavior: 'allowAndName', downloadPath: dir, eventsEnabled: true } }));
    expect(JSON.parse((await configured)[0].data)).toEqual({ id: 1, result: {} });
    const downloaded = new Promise<{ guid: string; filename: string; state: string }>(resolve => {
      let guid: string, filename: string;
      socket.addEventListener('message', ({ data }) => {
        const { method, params } = JSON.parse(data);
        if (method === 'Browser.downloadWillBegin') { guid = params.guid; filename = params.suggestedFilename; }
        if (method === 'Browser.downloadProgress' && params.guid === guid && params.state !== 'inProgress') resolve({ guid, filename, state: params.state });
      });
    });
    await clickText(page, sheet, '导出汇总');
    await page.waitForSelector('body[data-summary-download]');
    expect(await page.evaluate(() => document.body.dataset.summaryDownload)).toBe('200');
    await page.waitForText('已导出实收付流水 Excel：流水账汇总列表_');
    const { guid, filename, state } = await downloaded;
    expect(state).toBe('completed');
    expect(filename).toMatch(/^流水账汇总列表_\d+\.xlsx$/);
    const workbook = xlsx.read(readFileSync(join(dir, guid)));
    const [headers, ...rows] = xlsx.utils.sheet_to_json<(string | number)[]>(workbook.Sheets['第1页'], { header: 1 });
    const columns = ['财务流水号', '应收付金额', '实付金额', '实收金额'];
    expect(headers).toEqual(expect.arrayContaining(columns));
    expect(rows.map(row => columns.map(column => row[headers.indexOf(column)])))
      .toEqual(amounts ? [[flow.serialNumber, ...amounts, '']] : []);
  } finally { socket.close(); }
}

it('GROUP 本组、只读同号、同店他组和切店，按真实下载核票面和实付', async () => {
  const url = `${WEB_BASE_URL}/finance?tab=flows`;
  await group.browser.goto(url);
  await download(group.browser, target.flow, [100, 20]);
  await group.browser.goto(url);
  await download(group.browser, other.flow);
  const cursor = network.mark();
  await selectMwOption(group.browser, 'body', { selector: 'button[aria-label="工作门店"]' }, { value: DEMO_IDS.storeXuhui });
  const switched = await network.next(cursor, 'work-context', '顶栏切工作店', c => c.method === 'PUT');
  expect(switched.status).toBe(200);
  expect(switched.body).toEqual({ mode: 'STORE', storeId: DEMO_IDS.storeXuhui });
  expect((await profile(group.api)).workContext.currentWorkStoreId).toBe(DEMO_IDS.storeXuhui);
  await group.browser.goto(url);
  await download(group.browser, target.flow);

  // 流水列表按原方向判权；只取同一首付作实付对照，收入侧汇总不参与核账。
  const rows = apiData('按已知完整号核只读账号的支出字段', await reader.api.get<(Flow & { tradeAmount: string })[]>(`${finance}/flows`, {
    query: { keyword: target.flow.serialNumber },
  }));
  expect(rows).toMatchObject([{ id: target.flow.id, serialNumber: target.flow.serialNumber }]);
  const paid = rows[0].tradeAmount;
  expect(reader.me.fieldMaskingConfig.viewHouseJoePrice ? ['20.00', REDACTED_MONEY] : [REDACTED_MONEY]).toContain(paid);
  if (reader.me.authCodes.includes('finance:bill:view')) {
    console.info('现有点检账号均有账单查看权；仅差该权限的同号对照见 #388 数据库 HTTP 用例。');
    expect(await billDetail(reader.api, target.bill.id)).toMatchObject({ receivableAmount: REDACTED_MONEY });
    await reader.browser.goto(url);
    await download(reader.browser, target.flow, [REDACTED_MONEY, paid === '20.00' ? 20 : REDACTED_MONEY]);
  } else {
    expect((await reader.api.get(`${finance}/bills/${target.bill.id}`)).status).toBe(403);
    // 默认布局未必有财务流水卡；仅在已有缺码账号时使用本轮个人视图，不改共享视图或岗位。
    const views = '/api/v1/workbench/views', name = `${prefix}388-财务流水`;
    try {
      apiData('准备本轮个人财务流水卡', await reader.api.post(views, { scope: 'PERSONAL', viewName: name,
        roleType: 'finance', selectedCardIds: ['finance_flow_card'], cardOrder: ['finance_flow_card'] }));
      await reader.browser.goto(`${WEB_BASE_URL}/dashboard`);
      await reader.browser.click('button[aria-label="切换工作台视图"]');
      await clickText(reader.browser, 'body', name);
      const link = 'a[href="/finance?tab=flows"]';
      await reader.browser.waitForSelector(link);
      await clickText(reader.browser, 'body', '更多>', link);
      await download(reader.browser, target.flow, [REDACTED_MONEY, paid === '20.00' ? 20 : REDACTED_MONEY]);
    } finally {
      const mine = apiData('取回本轮视图（含创建回包丢失）', await reader.api.get<{ id: string; scope: string; viewName: string }[]>(views))
        .filter(v => v.scope === 'PERSONAL' && v.viewName === name);
      expect(mine.length).toBeLessThanOrEqual(1);
      for (const v of mine) apiData('清本轮个人视图', await reader.api.delete(`${views}/${v.id}`));
    }
  }
});

// 公共 EXIT 只经分摊查流。本项没有冲红；只处理核准原流和它的 flow.settled 事件。
function cleanPayments() {
  if (!entries.length) return;
  const state = readFileSync(manifest).toString('base64');
  const script = `
    import { readlink } from 'node:fs/promises';
    import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';
    const { prefix, entries } = JSON.parse(Buffer.from(process.env.STAGE_SUMMARY, 'base64'));
    const check = ok => { if (!ok) throw new Error('本轮归属或清理核验失败'); };
    const companyId = '${companyId}', storeId = '${storeId}', scope = { companyId, storeId }, db = createRuntimePrismaClient();
    try {
      check(/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) && await readlink('${lock}') === prefix);
      await runInTenantTx(db, companyId, async tx => {
        for (const e of entries) {
          check(await tx.financeBill.count({ where: { ...scope, id: e.billId, housingId: e.housingId, contractId: e.contractId,
            tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE', counterpartyType: 'LANDLORD', billTerm: '第1期', items: { none: {} },
            contract: { ...scope, housingId: e.housingId, counterpartyNameSnapshot: { startsWith: prefix } },
            housing: { ...scope, houseCode: { startsWith: prefix }, doorNumber: { startsWith: prefix } } } }) === 1);
          const originals = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: e.payKey },
            include: { _count: { select: { allocations: true } } } });
          check(originals.length === 1 || (!e.flow && !originals.length));
          if (!originals.length) continue;
          const [f] = originals;
          check(f.storeId === storeId && f.tradeDirection === 'PAYABLE' && f.natureCode === 'NORMAL' && !f.isReversed &&
            !f.reversedFromFlowId && !f._count.allocations && f.tradeAmount.eq('20.00') && f.companyServiceFee.isZero() &&
            (!e.flow || (e.flow.id === f.id && e.flow.serialNumber === f.serialNumber)));
          const receipts = await tx.financialAuditLog.findMany({ where: { companyId, entityType: 'FinanceFlowRecord',
            entityId: f.id, actionCode: 'LANDLORD_STAGE_SETTLED' } });
          check(receipts.length === 1 && receipts[0].afterState?.billId === e.billId &&
            receipts[0].afterState.tradeDirection === 'PAYABLE' && receipts[0].deltaAmount?.eq(f.tradeAmount));
          check(!await tx.financeFlowRecord.count({ where: { companyId, reversedFromFlowId: f.id } }));
          const events = { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: f.id };
          await tx.domainOutboxEvent.deleteMany({ where: { ...events, eventType: 'flow.settled' } });
          check(!await tx.domainOutboxEvent.count({ where: events }));
          await tx.financeFlowRecord.delete({ where: { ...scope, id: f.id } });
          check(!await tx.financeFlowRecord.count({ where: { companyId, id: f.id } }));
        }
      });
    } catch { process.exitCode = 1; } finally { await db.$disconnect(); }`;
  try {
    execFileSync('ssh', [...ssh, `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && STAGE_SUMMARY=${state} node --input-type=module -`],
      { input: script, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch { throw new Error(`流水清理未通过，保留清单：${manifest}`); }
  unlinkSync(manifest);
}

afterAll(async () => {
  try {
    const restored = await Promise.allSettled(sessions.map(async ({ api, context: c }) => {
      try {
        if (c) {
          const selection = c.workScopeMode === 'STORE' ? { mode: 'STORE', storeId: c.currentWorkStoreId } :
            c.workScopeMode === 'CITY' ? { mode: 'CITY', cityId: c.currentWorkCityId } : { mode: 'COMPANY' };
          apiData('恢复原工作范围', await api.put('/api/v1/auth/work-context', selection));
          expect((await profile(api)).workContext).toEqual(c);
        }
      } finally { apiData('退出本轮会话', await api.post('/api/v1/auth/logout')); }
    }));
    expect(restored.map(r => r.status)).toEqual(sessions.map(() => 'fulfilled'));
  } finally {
    try {
      network?.close();
      await Promise.all(browsers.map(b => b.close())); // 下载目录随各自浏览器清理。
    } finally { cleanPayments(); }
  }
});

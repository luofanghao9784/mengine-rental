import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { redactSettlementCommentNumbers } from '../../packages/domain-rules/src/tenant-checkout-settlement.js';
import { ApiClient } from '../e2e/lib/api-client.js';
import { loginRole, type AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, dialog, NetworkLog, readText, selectMwOption } from './browser.js';
import { apiData, billDetail, contractBills, openFinanceBill, shanghaiToday } from './fixtures.js';

const xlsx = createRequire(new URL('../../apps/api/package.json', import.meta.url))('xlsx') as typeof import('../../apps/api/node_modules/xlsx');
const host = 'http://mengine-test.tail368a7a.ts.net:8080';
const companyId = DEMO_IDS.companyAlpha, storeId = DEMO_IDS.storePudong;
const lock = `/opt/mengine-rental/shared/.ui-check-${companyId}.lock`;
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const finance = '/api/v1/finance', sheet = '.mw-saas-sheet';
type Context = { workScopeMode: 'STORE' | 'CITY' | 'COMPANY'; currentWorkCityId: string | null; currentWorkStoreId: string | null };
type Profile = AuthMePayload & { workContext: Context };
type Flow = { id: string; serialNumber: string; version: number; remark: string | null };
type Entry = { housingId: string; contractId: string; billId: string; payKey: string; reverseKeys: string[]; flow?: Pick<Flow, 'id' | 'serialNumber'> };
const entries: Entry[] = [], sessions: { api: ApiClient; context: Context }[] = [];
let manifest: string, prefix: string, dir: string;
let browser: CdpBrowser, reader: CdpBrowser, network: NetworkLog, admin: ApiClient, employee: ApiClient;
let target: Awaited<ReturnType<typeof prepare>>, control: typeof target;

const profile = async (api: ApiClient) => apiData('读取当前会话', await api.get<Profile>('/api/v1/auth/me'));
async function remember(api: ApiClient) {
  const me = await profile(api);
  sessions.push({ api, context: me.workContext });
  expect(me.companyId).toBe(companyId);
  return me;
}
function save() { writeFileSync(manifest, JSON.stringify({ prefix, entries }), { mode: 0o600 }); }

async function loginEmployee(page: CdpBrowser, account?: string, password?: string) {
  if (!account || !password) throw new Error('未配置受限财务账号');
  await page.loginWebUi(account, password).catch(() => { throw new Error('受限账号登录失败'); });
  const token = await page.evaluate<string | null>(() => {
    const key = 'mengine_auth_session_v2', head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken ?? null;
  });
  if (!token) throw new Error('当前浏览器没有有效会话');
  return new ApiClient({ token });
}

async function prepare(label: string, groupId: string) {
  const houseCode = `${prefix}387-${label}`;
  const house = apiData('在指定组登记本轮房源', await admin.post<{ id: string; landlordContractId: string }>('/api/v1/housings/register', {
    storeId, groupId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
    houseCode, doorNumber: houseCode, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
    landlordName: `${houseCode}房东`, landlordPhone: `138${randomInt(10000000, 100000000)}`,
    hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31', joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
  }));
  const stateFile = process.env.POST_DEPLOY_STATE!, state = JSON.parse(readFileSync(stateFile, 'utf8'));
  expect(state.prefix).toBe(prefix);
  state.housingIds.push(house.id);
  writeFileSync(stateFile, JSON.stringify(state));
  for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN']) {
    const pending = apiData('查本轮房东待审合同', await admin.get<{ id: string; version: number; bizEntityId: string }[]>('/api/v1/approvals', {
      query: { bizScene: scene, auditStatus: 'PENDING', pageSize: 100 },
    }));
    for (const a of pending.filter(row => row.bizEntityId === house.landlordContractId)) {
      apiData('通过本轮合同审批', await admin.post(`/api/v1/approvals/${a.id}/decision`, { decision: 'APPROVE', version: a.version }));
    }
  }
  const contractId = house.landlordContractId;
  const stages = (await contractBills(admin, { houseCode, contractId })).filter(b => b.tradeDirection === 'PAYABLE' && b.billTerm === '第1期');
  expect(stages).toHaveLength(1);
  const first = await billDetail(admin, stages[0].id);
  expect(first).toMatchObject({ receivableAmount: '100.00', debtAmount: '100.00', realAmount: '0.00', items: [], flows: [] });
  const entry: Entry = { housingId: house.id, contractId, billId: first.id, payKey: randomUUID(), reverseKeys: [] };
  entries.push(entry);
  save();
  const flow = apiData('管理员现金付 20', await admin.post<Flow>(`${finance}/bills/${first.id}/settle`, {
    version: first.version, tradeAmount: '20.00', paymentMethodCode: 'cash', transactionAt: `${shanghaiToday()}T12:00:00Z`,
    evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
  }, { headers: { 'Idempotency-Key': entry.payKey } }));
  entry.flow = { id: flow.id, serialNumber: flow.serialNumber };
  save();
  const bill = await billDetail(admin, first.id);
  expect(bill).toMatchObject({ receivableAmount: '100.00', debtAmount: '80.00', realAmount: '20.00', items: [],
    flows: [{ id: flow.id, billItemId: null, allocatedAmount: '-20.00' }] });
  return { flow, bill };
}

beforeAll(async () => {
  const stateFile = process.env.POST_DEPLOY_STATE;
  if (!stateFile || WEB_BASE_URL !== host || API_BASE_URL !== host) throw new Error('仅限 mengine-test 独占窗口');
  prefix = JSON.parse(readFileSync(stateFile, 'utf8')).prefix;
  if (!/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) || execFileSync('ssh', [...ssh, `readlink ${lock}`], { encoding: 'utf8' }).trim() !== prefix) {
    throw new Error('没有本版本 Alpha 点检锁');
  }
  manifest = `${stateFile}.387.json`;
  browser = await CdpBrowser.launch();
  employee = await loginEmployee(browser, process.env.POST_DEPLOY_FINANCE_SCOPE_ACCOUNT, process.env.POST_DEPLOY_FINANCE_SCOPE_PASSWORD);
  const me = await remember(employee);
  expect(me).toMatchObject({ isSuperManager: false, dataRange: 'GROUP', storeId, workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId },
    fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true } });
  expect(me.authCodes).toEqual(expect.arrayContaining(['finance:bill:view', 'finance:flow:view']));
  const groups: string[] = [DEMO_IDS.groupPudongA, DEMO_IDS.groupPudongB];
  const own = groups.find(g => g === me.groupId), other = groups.find(g => g !== me.groupId);
  if (!own || !other) throw new Error('受限账号须属于本店两个夹具组之一');
  expect(me.visibleRangePolicy.canSeeStoreGroupIds).not.toContain(other);
  const options = apiData('检查可切换门店', await employee.get<{ stores: { id: string }[] }>('/api/v1/auth/work-context'));
  expect(options.stores.map(s => s.id)).toEqual(expect.arrayContaining([storeId, DEMO_IDS.storeXuhui]));
  reader = await CdpBrowser.launch();
  const readonly = await loginEmployee(reader, process.env.POST_DEPLOY_FINANCE_READONLY_ACCOUNT, process.env.POST_DEPLOY_FINANCE_READONLY_PASSWORD);
  const readerMe = await remember(readonly);
  expect(readerMe.memberId).not.toBe(me.memberId);
  expect(readerMe).toMatchObject({ isSuperManager: false, storeId, fieldMaskingConfig: { viewHouseDepositMoney: false } });
  expect(readerMe.authCodes).toContain('finance:flow:view');
  apiData('只读账号选择夹具门店', await readonly.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
  const manager = await loginRole('adminAlpha').catch(() => { throw new Error('夹具账号登录失败'); });
  admin = new ApiClient({ token: manager.accessToken });
  expect((await remember(admin)).isSuperManager).toBe(true);
  apiData('管理员选择夹具门店', await admin.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
  target = await prepare('同组', own);
  control = await prepare('他组', other);
  network = await NetworkLog.attach(browser);
  dir = mkdtempSync(join(browser.getUserDataDir(), '387-'));
});

async function searchTarget(page = browser) {
  await page.goto(`${WEB_BASE_URL}/finance?tab=flows`);
  await page.waitForSelector(`${sheet} input[placeholder^="综合查询"]`);
  await page.evaluate((serial: string) => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const path = new URL(String(url), location.origin);
      if (path.pathname !== '/api/v1/finance/flows' || path.searchParams.get('keyword') !== serial) return send(url, init);
      window.fetch = send;
      const res = await send(url, init);
      const { data, meta } = await res.clone().json();
      document.body.dataset.remarkList = JSON.stringify({ status: res.status, ids: data?.map((f: Flow) => f.id), total: meta?.pagination?.total });
      return res;
    };
  }, target.flow.serialNumber);
  await page.fill(`${sheet} input[placeholder^="综合查询"]`, target.flow.serialNumber);
  await page.waitForSelector('body[data-remark-list]');
  expect(await page.evaluate(() => JSON.parse(document.body.dataset.remarkList!))).toEqual({ status: 200, ids: [target.flow.id], total: 1 });
  await page.waitForText('第 1 页/共 1 条');
  const row = `table tr:has(input[aria-label=${JSON.stringify(`选择流水 ${target.flow.serialNumber}`)}])`;
  await page.waitForSelector(row);
  return row;
}
async function download(page = browser, mode: '汇总' | '明细' = '汇总') {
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
    await clickText(page, sheet, `导出${mode}`);
    await page.waitForText(`已导出实收付流水 Excel：流水账${mode}列表_`);
    const { guid, filename, state } = await downloaded;
    expect(state).toBe('completed');
    expect(filename).toMatch(new RegExp(`^流水账${mode}列表_\\d+\\.xlsx$`));
    const file = join(dir, `${guid}-${filename}`);
    renameSync(join(dir, guid), file);
    return file;
  } finally { socket.close(); }
}

async function upload(file: string, totalRows: number, updatedCount: number, missing: string[], expectedStore: string) {
  await clickText(browser, sheet, '导入备注');
  await browser.waitForText('导入实收付流水备注');
  // 只观察此弹窗实际发出的请求及响应，不记录身份凭据或文件内容。
  await browser.evaluate(() => {
    delete document.body.dataset.remarkResult;
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (init?.method !== 'POST' || new URL(String(url), location.origin).pathname !== '/api/v1/finance/flows/import-remarks') return send(url, init);
      window.fetch = send;
      const { expectedWorkContext } = JSON.parse(String(init.body));
      const res = await send(url, init);
      const { data } = await res.clone().json();
      document.body.dataset.remarkResult = JSON.stringify({ status: res.status, store: expectedWorkContext?.currentWorkStoreId, data });
      return res;
    };
  });
  const { root } = await browser.send<{ root: { nodeId: number } }>('DOM.getDocument');
  const { nodeId } = await browser.send<{ nodeId: number }>('DOM.querySelector', { nodeId: root.nodeId, selector: `${dialog} input[type=file]` });
  expect(nodeId).toBeGreaterThan(0);
  await browser.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  await browser.waitForSelector('body[data-remark-result]');
  expect(await browser.evaluate(() => JSON.parse(document.body.dataset.remarkResult!))).toEqual({
    status: 200, store: expectedStore, data: { totalRows, updatedCount, notFoundSerials: missing, errors: [] },
  });
  await browser.waitForText(`共解析 ${totalRows} 行：成功更新 ${updatedCount} 笔流水备注，未匹配流水号 ${missing.length} 条`);
  if (missing.length) expect(await readText(browser, dialog)).toContain(`未匹配到的财务流水号：${missing.join('、')}`);
  await clickText(browser, dialog, '关闭');
}

async function checkPayment({ bill, flow }: typeof target, version: number, remark: string | null) {
  const rows = apiData('按完整号核原流', await admin.get<Flow[]>(`${finance}/flows`, { query: { keyword: flow.serialNumber } }));
  expect(rows).toMatchObject([{ id: flow.id, serialNumber: flow.serialNumber, version, remark, tradeAmount: '20.00' }]);
  expect(await billDetail(admin, bill.id)).toMatchObject({ version: bill.version, receivableAmount: '100.00', realAmount: '20.00',
    debtAmount: '80.00', flows: [{ id: flow.id, billItemId: null, allocatedAmount: '-20.00', remark }] });
}

it('受限经办人导出后原件 0、改单格 1；同店他组和切店后的旧号均未匹配', async () => {
  const emptyDetail = await openFinanceBill({ api: employee, browser, network }, target.bill, 'PAYABLE', '100.00', '20.00', '80.00');
  expect(emptyDetail.flows).toMatchObject([{ id: target.flow.id, remark: null }]);
  const display = (await readText(browser, '[aria-label="流水汇总"] span.break-all')) ?? '';
  expect(display).toBe('备注：—');
  await searchTarget();
  const original = await download(), workbook = xlsx.readFile(original), worksheet = workbook.Sheets['第1页'];
  const [headers, row, ...rest] = xlsx.utils.sheet_to_json<string[]>(worksheet, { header: 1, defval: '' });
  const serial = headers.indexOf('财务流水号'), remark = headers.indexOf('备注');
  expect([row[serial], row[remark], rest.length]).toEqual([target.flow.serialNumber, target.flow.remark ?? '', 0]);
  await upload(original, 1, 0, [], storeId);
  await checkPayment(target, target.flow.version, target.flow.remark);
  const template = xlsx.utils.book_new(), copied = join(dir, `${prefix}复制空备注.xlsx`);
  xlsx.utils.book_append_sheet(template, xlsx.utils.aoa_to_sheet([
    ['财务流水号', '备注'], [row[serial], display.slice('备注：'.length)],
  ]), '第1页');
  xlsx.writeFile(template, copied);
  await upload(copied, 1, 0, [], storeId);
  await checkPayment(target, target.flow.version, null);
  const note = `${prefix}已核对，已付20.00元`, changed = join(dir, `${prefix}改单格.xlsx`);
  worksheet[xlsx.utils.encode_cell({ r: 1, c: remark })] = { t: 's', v: note };
  xlsx.writeFile(workbook, changed);
  await upload(changed, 1, 1, [], storeId);
  expect(await readText(browser, await searchTarget())).toContain(note);
  await searchTarget(reader);
  for (const mode of ['汇总', '明细'] as const) {
    const file = await download(reader, mode);
    const masked = xlsx.readFile(file);
    expect(xlsx.utils.sheet_to_json(masked.Sheets['第1页'])).toMatchObject([
      { 财务流水号: target.flow.serialNumber, 备注: redactSettlementCommentNumbers(note) },
    ]);
    await upload(file, 1, 0, [], storeId);
    await checkPayment(target, target.flow.version + 1, note);
  }
  const otherRow = [...row];
  otherRow[serial] = control.flow.serialNumber;
  otherRow[remark] = `${prefix}不可写`;
  xlsx.utils.sheet_add_aoa(worksheet, [otherRow], { origin: -1 });
  const mixed = join(dir, `${prefix}混合.xlsx`);
  xlsx.writeFile(workbook, mixed);
  await upload(mixed, 2, 0, [control.flow.serialNumber], storeId);
  const detail = await openFinanceBill({ api: employee, browser, network }, target.bill, 'PAYABLE', '100.00', '20.00', '80.00');
  expect(detail.flows).toMatchObject([{ id: target.flow.id, billItemId: null, allocatedAmount: '-20.00', remark: note }]);
  await browser.goto(`${WEB_BASE_URL}/finance?tab=flows`);
  const from = network.mark();
  await selectMwOption(browser, 'body', { selector: 'button[aria-label="工作门店"]' }, { value: DEMO_IDS.storeXuhui });
  const call = await network.next(from, 'work-context', '受限账号切店', c => c.method === 'PUT');
  expect(call.status).toBe(200);
  expect(call.body).toEqual({ mode: 'STORE', storeId: DEMO_IDS.storeXuhui });
  expect((await profile(employee)).workContext.currentWorkStoreId).toBe(DEMO_IDS.storeXuhui);
  await browser.goto(`${WEB_BASE_URL}/finance?tab=flows`);
  await upload(original, 1, 0, [target.flow.serialNumber], DEMO_IDS.storeXuhui);
  await checkPayment(target, target.flow.version + 1, note);
  await checkPayment(control, control.flow.version, control.flow.remark);
});

// 公共 EXIT 通过分摊查流；先用锁、原单、请求键和凭据核归属。此点检没有发起红冲。
function cleanPayments() {
  if (!entries.length) return;
  const state = readFileSync(manifest).toString('base64');
  const script = `
    import { readlink } from 'node:fs/promises';
    import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';
    const { prefix, entries } = JSON.parse(Buffer.from(process.env.STAGE_REMARK, 'base64'));
    const check = ok => { if (!ok) throw new Error('本轮归属核验失败'); };
    const companyId = '${companyId}', storeId = '${storeId}', db = createRuntimePrismaClient();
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
          check(f.storeId === storeId && f.tradeDirection === 'PAYABLE' && f.natureCode === 'NORMAL' && !f.reversedFromFlowId &&
            !f._count.allocations && (!e.flow || (e.flow.id === f.id && e.flow.serialNumber === f.serialNumber)));
          const receipts = await tx.financialAuditLog.findMany({ where: { companyId, entityType: 'FinanceFlowRecord',
            entityId: f.id, actionCode: 'LANDLORD_STAGE_SETTLED' } });
          check(receipts.every(r => r.afterState?.billId === e.billId));
          const children = await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: f.id }, include });
          check(children.every(c => c.storeId === storeId && c.natureCode === 'REVERSAL' &&
            !c._count.allocations && e.reverseKeys.includes(c.idempotencyKey)));
          const childIds = children.map(c => c.id), ids = [f.id, ...childIds];
          await tx.auditTodoAlert.deleteMany({ where: { companyId, entityType: 'FinanceFlowRecord', entityId: { in: ids }, alertType: 'FLOW_REVERSED' } });
          await tx.domainOutboxEvent.deleteMany({ where: { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: { in: ids } } });
          await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: childIds } } });
          await tx.financeFlowRecord.delete({ where: { companyId, id: f.id } });
          check(!await tx.financeFlowRecord.count({ where: { companyId, id: { in: ids } } }));
        }
      });
    } catch { process.exitCode = 1; } finally { await db.$disconnect(); }`;
  try {
    execFileSync('ssh', [...ssh, `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && STAGE_REMARK=${state} node --input-type=module -`],
      { input: script, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch { throw new Error(`分期流水清理未通过，保留清单：${manifest}`); }
  unlinkSync(manifest);
}

afterAll(async () => {
  try {
    const restored = await Promise.allSettled(sessions.map(async ({ api, context: c }) => {
      try {
        const selection = c.workScopeMode === 'STORE' ? { mode: 'STORE', storeId: c.currentWorkStoreId } :
          c.workScopeMode === 'CITY' ? { mode: 'CITY', cityId: c.currentWorkCityId } : { mode: 'COMPANY' };
        apiData('恢复工作范围', await api.put('/api/v1/auth/work-context', selection));
        expect((await profile(api)).workContext).toEqual(c);
      } finally { apiData('退出本轮会话', await api.post('/api/v1/auth/logout')); }
    }));
    expect(restored.map(r => r.status)).toEqual(sessions.map(() => 'fulfilled'));
  } finally {
    try {
      network?.close();
      await Promise.all([browser?.close(), reader?.close()]); // 临时 XLSX 与本轮浏览器目录一起清理。
    } finally { cleanPayments(); }
  }
});

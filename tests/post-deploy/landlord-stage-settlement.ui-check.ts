import { execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import type { ApiClient } from '../e2e/lib/api-client.js';
import { clickText, field, NetworkLog, readText, selectMwOption, switchToPudong } from './browser.js';
import { apiData, createVacantHousing, fixtureApi } from './fixtures.js';
import { billQuery } from './network-match.js';

const sheet = '.mw-saas-sheet';
const search = `${sheet} input[placeholder^="综合查询"]`;
const detail = '[role="dialog"][aria-label="查看详情"]';
const flowDetail = '[role="dialog"][aria-label^="流水详情"]';
const finance = '/api/v1/finance';
const host = 'http://mengine-test.tail368a7a.ts.net:8080';
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const windowLock = `/opt/mengine-rental/shared/.ui-check-${DEMO_IDS.companyAlpha}.lock`;
type Bill = { id: string; billCode: string; contractId: string; housingId: string };
type Submit = { kind: 'single' | 'batch' | 'reverse'; key: string; bills: string[]; returned: string[]; original?: string };
type Journal = { prefix: string; bills: Bill[]; submissions: Submit[] };
let file: string;
let journal: Journal;
let browser: CdpBrowser;
let network: NetworkLog;
let api: ApiClient;
let mixed: Bill, target: Bill, other: Bill, old: Bill;

function save() { writeFileSync(file, JSON.stringify(journal), { mode: 0o600 }); }
async function registerSingleInUi() {
  const label = `${journal.prefix}352-首期`;
  const form = 'dialog[open]';
  const codeInput = `${form} div:has(> button[title="自动生成编号"]) > input`;
  await browser.goto(`${WEB_BASE_URL}/renting/exclusive-house`);
  const from = network.mark();
  await clickText(browser, '[data-qft-rent-business-type="WHOLE"]', '登记房东');
  await browser.waitForSelector(`${codeInput}[value]:not([value=""])`);
  await selectMwOption(browser, form, { selector: 'button[aria-label="所属小区"]' }, { value: DEMO_IDS.communityAlpha1 });
  await browser.fill(`${form} input[placeholder="如 1001室"]`, label);
  await browser.fill(`${form} input[placeholder="请输入真实姓名"]`, `${label}房东`);
  await browser.fill(`${form} input[placeholder="请输入手机号"]`, `138${randomInt(10_000_000, 100_000_000)}`);
  for (const [name, value] of [
    ['* 托管开始日期', '2031-01-01'], ['* 托管结束日期', '2031-01-31'],
    ['* 收房价格', '100.00'], ['房东押金 (元)', '0.00'],
  ]) {
    // 收房价格的输入框还包有单位，按可见字段名定位各自的输入框。
    await browser.evaluate((scope, name) => {
      const title = Array.from(document.querySelectorAll<HTMLElement>(`${scope} :is(label, span)`))
        .find(el => el.innerText.trim() === name);
      const input = title?.closest('div:has(input)')?.querySelector('input');
      if (!input) throw new Error(`未找到登记字段：${name}`);
      document.querySelector('[data-stage-field]')?.removeAttribute('data-stage-field');
      input.setAttribute('data-stage-field', '');
    }, form, name);
    await browser.fill(`${form} input[data-stage-field]`, value);
  }
  await clickText(browser, form, '月');
  // 旧部署打开弹窗和补齐工作门店都可能取号；首个非空回显并不代表取号结束。
  await network.waitForHouseCodes(from);
  await browser.fill(codeInput, label);
  await clickText(browser, form, '核对账单后保存');
  await clickText(browser, form, '确认登记并生成账单');
  await browser.waitForText(`已成功登记房东房源「${label} · ${label}」`);
  const rooms = apiData('查本轮界面登记的整租房间', await api.get<{ houseCode: string; housingId: string; doorNumber: string }[]>('/api/v1/rooms', {
    query: { storeId: DEMO_IDS.storePudong, businessType: 'WHOLE', keyword: label },
  }));
  expect(rooms).toMatchObject([{ houseCode: label, doorNumber: label }]);
  const { housingId } = rooms[0];
  const stateFile = process.env.POST_DEPLOY_STATE!;
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  expect(state.prefix).toBe(journal.prefix);
  state.housingIds.push(housingId);
  writeFileSync(stateFile, JSON.stringify(state));
  return { label, housingId, houseCode: label };
}

async function prepare(house: { label: string; housingId: string; houseCode: string }, remake = false) {
  const landlord = `/api/v1/housings/${house.housingId}/landlord`;
  type Landlord = { id: string; storeId: string; houseCode: string; version: number; landlordContract: { id: string } };
  const loadLandlord = async () => apiData('按本轮房源读取房东合同', await api.get<Landlord>(`${landlord}-detail`));
  const owner = await loadLandlord();
  expect([owner.id, owner.storeId, owner.houseCode]).toEqual([house.housingId, DEMO_IDS.storePudong, house.label]);
  const contractId = owner.landlordContract.id;
  const first = async () => {
    type Row = { id: string; billCode: string; billTerm: string; contractId: string; houseCode: string; storeId: string };
    const rows = apiData('按夹具房源取未付首期', await api.get<Row[]>(`${finance}/bills`, {
      query: { keyword: house.houseCode, tradeDirection: 'PAYABLE', sourceType: 'CONTRACT_CYCLE', billStatus: 'PENDING' },
    })).filter(b => b.contractId === contractId && b.billTerm === '第1期');
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect([row.storeId, row.houseCode]).toEqual([owner.storeId, owner.houseCode]);
    return { id: row.id, billCode: row.billCode, contractId, housingId: house.housingId };
  };
  let bill = await first();
  for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN']) {
    const approvals = apiData('查本房东合同待审', await api.get<{ id: string; version: number; bizEntityId: string }[]>('/api/v1/approvals', {
      query: { bizScene: scene, auditStatus: 'PENDING', pageSize: 100 },
    }));
    for (const a of approvals.filter(a => a.bizEntityId === bill.contractId)) {
      apiData('通过本轮房东审核', await api.post(`/api/v1/approvals/${a.id}/decision`, { decision: 'APPROVE', version: a.version }));
    }
  }
  if (remake) {
    for (const joePrice of ['90.00', '100.00']) {
      const { version } = await loadLandlord();
      apiData('改价并重算未结账单', await api.put(landlord, { version, joePrice, needRemakeBill: true }));
      old = bill;
      bill = await first();
      expect(bill.id).not.toBe(old.id);
    }
  }
  journal.bills.push(bill);
  save();
  return bill;
}

beforeAll(async () => {
  const stateFile = process.env.POST_DEPLOY_STATE;
  if (!stateFile || WEB_BASE_URL !== host || API_BASE_URL !== host) throw new Error('仅限独占窗口内的 mengine-test');
  const { prefix } = JSON.parse(readFileSync(stateFile, 'utf8'));
  if (!/^测试-勿用-[a-f0-9]{16}-$/.test(prefix)) throw new Error('无效的本轮夹具前缀');
  const lockOwner = execFileSync('ssh', [...ssh, `readlink ${windowLock}`], { encoding: 'utf8' }).trim();
  if (lockOwner !== prefix) throw new Error('本轮未持有 runner 的独占锁');
  file = `${stateFile}.346.json`;
  journal = { prefix, bills: [], submissions: [] };
  api = await fixtureApi();
  const me = apiData('核实全公司财务权限账号', await api.get<{ companyId: string; isSuperManager: boolean; dataRange: string }>('/api/v1/auth/me'));
  expect([me.companyId, me.isSuperManager, me.dataRange]).toEqual([DEMO_IDS.companyAlpha, true, 'COMPANY']);
  // createVacantHousing 会给结束日加一年；只建一个完整月，避免按房源查询时跨页。
  const house = (name: string) => createVacantHousing(api, name, { start: '2031-01-01', end: '2030-01-31' });
  mixed = await prepare(await house('346-余款'));
  target = await prepare(await house('346-重算'), true);
  other = await prepare(await house('346-对照'));
  browser = await CdpBrowser.launch();
  await browser.loginWebUi().catch(() => { throw new Error('房东分期点检登录失败'); });
  network = await NetworkLog.attach(browser);
  await switchToPudong(browser, network);
});

// runner 的公共清理沿分摊找流；本案的无分摊付款须在其 EXIT 清房源前独立核验、清除。
const cleanupModule = `
import { readlink } from 'node:fs/promises';
import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';
const companyId = '${DEMO_IDS.companyAlpha}', storeId = '${DEMO_IDS.storePudong}';
const { prefix, bills, submissions } = JSON.parse(Buffer.from(process.env.STAGE_CHECK, 'base64'));
const check = ok => { if (!ok) throw new Error('夹具归属或清理核对失败'); };
const db = createRuntimePrismaClient();
try {
  check(/^测试-勿用-[a-f0-9]{16}-$/.test(prefix));
  check(await readlink('${windowLock}') === prefix);
  await runInTenantTx(db, companyId, async tx => {
    for (const b of bills) {
      check(await tx.financeBill.count({ where: { companyId, storeId, id: b.id, housingId: b.housingId,
        contractId: b.contractId, billCode: b.billCode, sourceType: 'CONTRACT_CYCLE', tradeDirection: 'PAYABLE',
        counterpartyType: 'LANDLORD', billTerm: '第1期', items: { none: {} },
        housing: { companyId, storeId, doorNumber: { startsWith: prefix }, houseCode: { startsWith: prefix } } } }) === 1);
    }
    const audit = { companyId, entityType: 'FinanceFlowRecord', actionCode: 'LANDLORD_STAGE_SETTLED' };
    const originals = new Map();
    for (const s of submissions.filter(s => s.kind !== 'reverse')) {
      const matched = [];
      for (const id of s.bills) {
        check(bills.some(b => b.id === id));
        const key = s.kind === 'batch' ? s.key + ':' + id : s.key;
        const rows = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: key },
          include: { _count: { select: { allocations: true } } } });
        check(rows.length <= 1);
        if (!rows.length) continue; // 请求未入账
        const [f] = rows;
        check(f.storeId === storeId && f.tradeDirection === 'PAYABLE' && f.natureCode === 'NORMAL' &&
          !f.reversedFromFlowId && !f._count.allocations && !originals.has(f.id));
        const logs = await tx.financialAuditLog.findMany({ where: { ...audit, entityId: f.id } });
        // 基线可能没有凭据；完整请求键来自已核实的本单提交，不用键后缀或金额猜归属。
        check(logs.every(l => l.afterState?.billId === id && l.afterState?.tradeDirection === 'PAYABLE'));
        originals.set(f.id, id);
        matched.push(f.id);
      }
      check(!s.returned.length || JSON.stringify(matched.sort()) === JSON.stringify(s.returned.slice().sort()));
    }
    const ids = [...originals.keys()];
    const receipts = await tx.financialAuditLog.findMany({ where: { ...audit,
      OR: bills.map(b => ({ afterState: { path: ['billId'], equals: b.id } })) } });
    check(receipts.every(r => originals.get(r.entityId) === r.afterState.billId));
    const children = await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: { in: ids } },
      include: { _count: { select: { allocations: true } } } });
    const reverses = submissions.filter(s => s.kind === 'reverse');
    for (const f of children) {
      check(f.storeId === storeId && f.natureCode === 'REVERSAL' && !f._count.allocations &&
        reverses.some(s => s.key === f.idempotencyKey && s.original === f.reversedFromFlowId &&
          originals.get(s.original) === s.bills[0] && (!s.returned.length || s.returned[0] === f.id)));
    }
    check(reverses.every(s => s.returned.every(id => children.some(f => f.id === id))));
    const childIds = children.map(f => f.id);
    const all = { in: [...ids, ...childIds] };
    const todo = { companyId, entityType: 'FinanceFlowRecord', entityId: all, alertType: 'FLOW_REVERSED' };
    const event = { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: all };
    await tx.auditTodoAlert.deleteMany({ where: todo });
    await tx.domainOutboxEvent.deleteMany({ where: event });
    await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: childIds } } });
    await tx.financeFlowRecord.deleteMany({ where: { companyId, id: { in: ids } } });
    check(!(await tx.financeFlowRecord.count({ where: { companyId, OR: [{ id: all }, { reversedFromFlowId: { in: ids } }] } })));
    check(!(await tx.auditTodoAlert.count({ where: todo })) && !(await tx.domainOutboxEvent.count({ where: event })));
  });
} catch { process.exitCode = 1; } finally { await db.$disconnect(); }
`;

function cleanPayments() {
  if (!journal?.bills.length) return;
  try {
    const encoded = Buffer.from(JSON.stringify(journal)).toString('base64');
    execFileSync('ssh', [...ssh,
      `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && STAGE_CHECK=${encoded} node --input-type=module -`],
    { input: cleanupModule, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch { throw new Error(`房东分期点检清理未通过，保留本轮房源、单、请求键及流水清单：${file}`); }
  unlinkSync(file);
}

afterAll(async () => {
  try {
    network?.close();
    await browser?.close();
  } finally { cleanPayments(); }
});

const billRow = (code: string) => `tr:has(button[aria-label="账单更多操作 ${code}"])`;
const closeBill = () => browser.click(`${detail} [aria-label="关闭详情弹窗"]`);
async function openBill(b: Bill, paid: string, debt: string, state: string, amount = '100.00') {
  await browser.goto(`${WEB_BASE_URL}/finance?tab=bills`);
  await clickText(browser, sheet, '全部', 'button:not([role="combobox"])');
  const from = network.mark();
  await browser.fill(search, b.billCode);
  const call = await network.next(from, 'bills', '按完整账单号刷新', billQuery(b.billCode, null));
  expect(call.status).toBe(200);
  expect((await network.data<Bill[]>(call)).map(bill => [bill.billCode, bill.id])).toEqual([[b.billCode, b.id]]);
  // 已付款、已作废行没有「更多」按钮；两者仍须从同一张表进入「查看」。
  const row = 'table:has([aria-label="全选待核销账单"]) tbody tr:only-child:has(button)';
  await browser.waitForSelector(row);
  const visible = await browser.evaluate(sel => {
    const row = document.querySelector<HTMLTableRowElement>(sel)!;
    const columns = Array.from(row.closest('table')!.tHead!.rows[0].cells, th => th.innerText.trim());
    return row.cells[columns.indexOf('实收付金额')].innerText.trim();
  }, row);
  expect(visible).toBe(`¥${paid}`);
  await clickText(browser, row, '查看');
  const info = await readText(browser, `${detail} section[aria-label="基本信息"]`);
  for (const text of [`账单编号：${b.billCode}`, `收付状态：${state}`, `应收金额：-¥${amount}`, `已收金额：-¥${paid}`, `待平账金额：-¥${debt}`]) {
    expect(info).toContain(text);
  }
  expect(await readText(browser, `${detail} section[aria-label="明细"] tbody`)).toBe('暂无费用明细');
}

// 只观察本次表单 POST。让原 fetch 在本地清单记下真实键之后发出，丢响应也可凭完整键复核。
// 不替换请求、响应或幂等键，不复制登录头。非本轮单或非屏上选中流水不得发出。
type Capture = { key: Promise<string>; release: () => void; result: Promise<string[]> };
declare global { interface Window { stageCheck: Capture } }
async function submit(kind: Submit['kind'], selected: Bill[], button: string, originalIds: string[] = []) {
  const ids = selected.map(b => b.id);
  await browser.evaluate((kind: Submit['kind'], ids: string[], originals: string[]) => {
    const fetchPage = window.fetch.bind(window);
    let record!: (key: string) => void, release!: () => void, finish!: (ids: string[]) => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    window.stageCheck = { key: new Promise(resolve => { record = resolve; }), release,
      result: new Promise(resolve => { finish = resolve; }) };
    window.fetch = async (url, options) => {
      const path = new URL(String(url), location.origin);
      if (options?.method !== 'POST' || !path.pathname.startsWith('/api/v1/finance/')) return fetchPage(url, options);
      // 到下一次整页刷新前每张表单只允许一次写入，避免认证刷新后再发未登记的新键。
      window.fetch = (url, options) => {
        if (options?.method === 'POST' && new URL(String(url), location.origin).pathname.startsWith('/api/v1/finance/')) {
          throw new Error('同一表单不得再次发起财务写入');
        }
        return fetchPage(url, options);
      };
      const payload = JSON.parse(String(options.body));
      const valid = kind === 'reverse' ? originals.some(id => path.pathname === `/api/v1/finance/flows/${id}/reverse`) :
        kind === 'single' ? path.pathname === `/api/v1/finance/bills/${ids[0]}/settle` && payload.tradeAmount === '20.00' :
          path.pathname === '/api/v1/finance/bills/batch-settle' && JSON.stringify([...payload.billIds].sort()) === JSON.stringify([...ids].sort());
      const key = new Headers(options.headers).get('Idempotency-Key');
      if (path.origin !== location.origin || !valid || !key || (kind !== 'reverse' && payload.paymentMethodCode !== 'cash')) {
        record(''); throw new Error('点检表单目标或付款方式不符');
      }
      record(JSON.stringify([key, kind === 'reverse' ? path.pathname.split('/').at(-2) : null]));
      await gate;
      try {
        const response = await fetchPage(url, options);
        const { data } = await response.clone().json();
        finish(response.ok ? (kind === 'batch' ? data.generatedFlowIds : [data.id]) : []);
        return response;
      } catch (error) {
        finish([]);
        throw error;
      }
    };
  }, kind, ids, originalIds);
  await clickText(browser, 'form', button);
  const captured = await browser.evaluate(() => window.stageCheck.key);
  if (!captured) throw new Error('未取得本轮请求键');
  const [key, original] = JSON.parse(captured);
  const s: Submit = { kind, bills: ids, key, original, returned: [] };
  journal.submissions.push(s);
  save();
  s.returned = await browser.evaluate(() => { window.stageCheck.release(); return window.stageCheck.result; });
  save();
  expect(s.returned).toHaveLength(ids.length);
  return s.returned;
}

async function cash() {
  await selectMwOption(browser, 'form', { selector: 'button[role="combobox"]' }, { value: 'cash' });
}
async function payTwenty(b: Bill) {
  await openBill(b, '0.00', '100.00', '待平账');
  await clickText(browser, detail, '核销平账');
  await browser.fill(await field(browser, 'form', '核销金额 (当前欠款 ¥100.00)'), '20.00');
  await cash();
  await browser.fill('input[placeholder="https://oss.example.com/receipts/001.jpg"]', 'https://example.invalid/测试-勿用-凭证.png');
  const ids = await submit('single', [b], '幂等确认入账');
  await browser.waitForText('已生成实收付资金流水并完成账单核销');
  await openBill(b, '20.00', '80.00', '部分结清');
  return ids;
}
async function batchPay(selected: Bill[]) {
  await closeBill();
  for (const b of selected) {
    await browser.fill(search, b.billCode);
    await browser.click(`${billRow(b.billCode)}:only-child input[type="checkbox"]:not(:checked)`);
  }
  await clickText(browser, sheet, `批量生成流水 (${selected.length})`);
  await cash();
  const ids = await submit('batch', selected, '确认批量核销');
  await browser.waitForText(`已完成批量核销生成流水，共结清 ${selected.length} 笔账单`);
  return ids;
}

async function openUnposted() {
  await browser.goto(`${WEB_BASE_URL}/finance?tab=bills`);
  await browser.fill(search, '');
  await clickText(browser, sheet, '未出纳财务');
}
const flowTable = 'table:has([aria-label="全选当前页流水"])';
const closeFlow = () => browser.click(`${flowDetail} [aria-label="关闭详情弹窗"]`);
async function findPayment(b: Bill, amount: string) {
  await openUnposted();
  // 按屏上支出金额缩小候选，逐行查看关联单号；同批的两笔金额、时间均相同。
  for (let page = 1; ; page++) {
    await browser.waitForText(`第 ${page} 页/共`);
    await browser.waitForSelector(`${flowTable} tbody input[aria-label^="选择流水 "]`);
    const candidates = await browser.evaluate((table, amount) => {
      const rows = document.querySelectorAll<HTMLTableRowElement>(`${table} tbody tr`);
      return Array.from(rows).filter(r => Array.from(r.cells).some(c => c.innerText.trim() === `-¥${amount}`))
        .map(r => r.querySelector('input')!.getAttribute('aria-label')!);
    }, flowTable, amount);
    for (const label of candidates) {
      await clickText(browser, `${flowTable} tr:has(input[aria-label=${JSON.stringify(label)}])`, '查看');
      await browser.waitForSelector(flowDetail);
      const values = await browser.evaluate(sel => {
        const spans = Array.from(document.querySelectorAll<HTMLSpanElement>(`${sel} span`));
        const field = (label: string) => spans.find(s => s.innerText === label)?.nextElementSibling?.textContent?.trim();
        return { bill: field('关联账单号：'), serial: field('流水号：'), amount: field('交易金额') };
      }, flowDetail);
      if (values.bill === b.billCode) {
        const serial = label.slice('选择流水 '.length);
        expect([values.serial, values.amount]).toEqual([serial, `¥${amount}`]);
        return serial;
      }
      await closeFlow();
    }
    if (!await browser.evaluate(() => !!document.querySelector('button[aria-label="下一页"]:not(:disabled)'))) break;
    await browser.click('button[aria-label="下一页"]');
  }
  throw new Error(`未找到 ${b.billCode} 的 ${amount} 元原付款`);
}
async function reverse(b: Bill, amount: string, ids: string[]) {
  const serial = await findPayment(b, amount);
  await clickText(browser, flowDetail, '红冲该笔流水');
  await browser.fill(await field(browser, 'form', '红冲原因（必填，至少4字）'), `${journal.prefix}冲回本笔`);
  await submit('reverse', [b], '确认红冲', ids);
  await browser.waitForText('已完成反平账红冲');
  await browser.goto(`${WEB_BASE_URL}/finance?tab=reversals`);
  await browser.fill(search, serial);
  const original = `${flowTable} tr:has(input[aria-label="选择流水 ${serial}"])`;
  await browser.waitForSelector(`${flowTable} tr input[aria-label^="选择流水 ${serial}-REV-"]`);
  await clickText(browser, original, '查看');
  const text = await readText(browser, flowDetail);
  expect(text).toContain('已红冲');
  expect(text).not.toContain('红冲该笔流水');
}

it('界面登记后单付 20，原单只显示这笔支出；按关联单号冲回后恢复全额待付', async () => {
  const single = await prepare(await registerSingleInUi());
  const ids = await payTwenty(single);
  const paid = apiData('按原单复核界面付款返回的流水 ID', await api.get<{
    id: string; flows: { id: string; transactionAt: string }[];
  }>(`${finance}/bills/${single.id}`));
  expect(paid).toMatchObject({ id: single.id, receivedWithoutFlow: false, items: [],
    flows: [{ id: ids[0], billItemId: null, allocatedAmount: '-20.00', paymentMethodCode: 'cash', tradeDirection: 'PAYABLE', isReversed: false }] });
  const rows = await browser.evaluate(scope => Array.from(
    document.querySelectorAll(`${scope} section[aria-label="流水汇总"] > div > div`),
    row => Array.from(row.firstElementChild!.children, cell => cell.textContent?.trim()),
  ), detail);
  expect(rows).toEqual([['已支出', '-20.00元', '现金收讫', `【${paid.flows[0].transactionAt.slice(0, 10)}】`]]);
  await reverse(single, '20.00', ids);
  await openBill(single, '0.00', '100.00', '待平账');
});
it('同批两张等额分期只冲重算新单，另一原付款仍有效', async () => {
  await openBill(target, '0.00', '100.00', '待平账');
  await openBill(other, '0.00', '100.00', '待平账');
  const ids = await batchPay([target, other]);
  await openBill(target, '100.00', '0.00', '已付款');
  await openBill(other, '100.00', '0.00', '已付款');
  await findPayment(other, '100.00');
  await reverse(target, '100.00', ids);
  await openBill(target, '0.00', '100.00', '待平账');
  await openBill(other, '100.00', '0.00', '已付款');
  await findPayment(other, '100.00');
  expect(await readText(browser, flowDetail)).toContain('红冲该笔流水');
  await openBill(old, '0.00', '90.00', '已作废', '90.00');
});
it('同一单单付 20、批付 80，只冲后笔，实收付回到 20', async () => {
  await payTwenty(mixed);
  const ids = await batchPay([mixed]);
  await openBill(mixed, '100.00', '0.00', '已付款');
  await reverse(mixed, '80.00', ids);
  await openBill(mixed, '20.00', '80.00', '部分结清');
  await findPayment(mixed, '20.00');
  expect(await readText(browser, flowDetail)).toContain('红冲该笔流水');
});

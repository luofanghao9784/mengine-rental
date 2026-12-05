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
import { apiData, billDetail, contractBills, shiftDay } from './fixtures.js';

const host = 'http://mengine-test.tail368a7a.ts.net:8080';
const { companyAlpha: companyId, storePudong: storeId, storeXuhui: otherStore } = DEMO_IDS;
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const lock = `/opt/mengine-rental/shared/.ui-check-${companyId}.lock`;
const workbench = '/api/v1/workbench', views = `${workbench}/views`, alerts = '/api/v1/audit-alerts', finance = '/api/v1/finance';
const switcher = 'button[aria-label="切换工作台视图"]', card = '[draggable="true"]:has([aria-label="移除 我的待办"])';
const labels = ['有效流水总数', '实收现金收入', '实付现金支出', '净现金结余', '营业实收总额', '营业实付成本', '经营净现金流'] as const;
type Profile = AuthMePayload & { workContext: { workScopeMode: string; currentWorkStoreId: string | null; currentWorkCityId: string | null } };
type Todo = { id: string; title: string; amount: string; isRead: boolean; createdAt: string };
type Overview = { meta: { todayStr: string }; todos: { read: Todo[]; unread: Todo[] } };
type Alert = { id: string; entityType: string; entityId: string; alertType: string; summaryText: string; amountInvolved: string; isAcknowledged: boolean };
type Flow = { id: string; version: number; serialNumber: string; reversedFromFlowId: string | null };
type Entry = { housingId: string; contractId: string; billId: string; payKey: string; reverseKey: string; flowId?: string; childId?: string; alertId?: string };
let browser: CdpBrowser, api: ApiClient, initial: Profile, initialView: string | undefined;
let prefix: string, stateFile: string, viewName: string, viewAttempted = false;
let entry: Entry | undefined, flow: Flow, title: string, reason: string, alertId: string, baseline: string[];
const overview = async () => apiData('财务视图待办', await api.get<Overview>(`${workbench}/overview?role=finance`));
const profile = async () => apiData('核对账号、企业和工作店', await api.get<Profile>('/api/v1/auth/me'));
const pending = async () => apiData('未确认高敏列表', await api.get<Alert[]>(`${alerts}?isAcknowledged=false`));
const save = () => writeFileSync(`${stateFile}.461.json`, JSON.stringify({ prefix, entry }), { mode: 0o600 });

beforeAll(async () => {
  stateFile = process.env.POST_DEPLOY_STATE ?? '';
  if (!stateFile || WEB_BASE_URL !== host || API_BASE_URL !== host) throw new Error('仅限测试机独占点检窗口');
  prefix = JSON.parse(readFileSync(stateFile, 'utf8')).prefix;
  expect(prefix).toMatch(/^测试-勿用-[a-f0-9]{16}-$/);
  expect(execFileSync('ssh', [...ssh, `readlink ${lock}`], { encoding: 'utf8' }).trim()).toBe(prefix);
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  expect(execFileSync('ssh', [...ssh, 'cat /opt/mengine-rental/current/REVISION'], { encoding: 'utf8' }).trim()).toBe(sha);
  browser = await CdpBrowser.launch();
  await browser.loginWebUi(SEED_ACCOUNTS.adminAlpha.account, SEED_ACCOUNTS.adminAlpha.password)
    .catch(() => { throw new Error('点检超管登录失败'); });
  const token = await browser.evaluate(() => {
    const key = 'mengine_auth_session_v2', head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken as string | undefined;
  });
  if (!token) throw new Error('点检会话无效');
  api = new ApiClient({ token });
  initial = await profile();
  expect(initial).toMatchObject({ companyId, memberId: DEMO_IDS.memberAlphaAdmin, isSuperManager: true });
  await browser.goto(`${WEB_BASE_URL}/dashboard`);
  initialView = await readText(browser, switcher);
  apiData('选择原店', await api.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
  expect((await profile()).workContext).toMatchObject({ workScopeMode: 'STORE', currentWorkStoreId: storeId });
  viewName = `${prefix}461`;
  const cards = ['finance_flow_card', 'profit_stats', 'my_todos'];
  viewAttempted = true;
  apiData('建立个人财务视图', await api.post(views, { scope: 'PERSONAL', viewName, roleType: 'finance', selectedCardIds: cards, cardOrder: cards }));
});

async function openView() {
  await browser.goto(`${WEB_BASE_URL}/dashboard`);
  await browser.click(switcher);
  await browser.waitForText(viewName);
  await browser.evaluate(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const res = await send(url, init), path = new URL(res.url);
      if (path.pathname === '/api/v1/workbench/overview' && path.searchParams.get('role') === 'finance') {
        document.body.dataset.reversalOverview = String(res.status);
        window.fetch = send;
      }
      return res;
    };
  });
  await clickText(browser, 'body', viewName);
  await browser.waitForSelector('body[data-reversal-overview]');
  expect(await browser.evaluate(() => document.body.dataset.reversalOverview)).toBe('200');
  expect(await readText(browser, switcher)).toContain(viewName);
  await browser.waitForSelector(card);
}
async function cashCards() {
  await openView();
  return browser.evaluate((keys: readonly string[]) => keys.map(key => {
    const cells = [...document.querySelectorAll<HTMLElement>('[draggable="true"] span')].filter(s => s.innerText === key && s.getClientRects().length);
    if (cells.length !== 1 || !cells[0].nextElementSibling) throw new Error(`未找到唯一字段：${key}`);
    return cells[0].nextElementSibling.textContent ?? '';
  }), labels);
}

it('独立首期：首付后两卡支出与成本各增 20.00，再红冲同一原流回到基线', async () => {
  const today = (await overview()).meta.todayStr, end = shiftDay(today, 27);
  const houseCode = `${prefix}461`;
  const house = apiData('建本轮整租房源', await api.post<{ id: string; landlordContractId: string }>('/api/v1/housings/register', {
    storeId, groupId: DEMO_IDS.groupPudongA, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
    houseCode, doorNumber: houseCode, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
    landlordName: `${houseCode}房东`, landlordPhone: `138${randomInt(10000000, 100000000)}`,
    hostingStartTime: today, hostingEndTime: end, joePrice: '100.00', depositMoney: '0.00', paymentMethod: -1,
    irregularPayList: [{ payCount: 1, startDate: today, endDate: end, dueDate: today, stageAmount: '100.00' }],
  }));
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  expect(state.prefix).toBe(prefix);
  state.housingIds.push(house.id);
  writeFileSync(stateFile, JSON.stringify(state));
  for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN']) {
    const rows = apiData('查本轮签约审批', await api.get<{ id: string; version: number; bizEntityId: string }[]>('/api/v1/approvals',
      { query: { bizScene: scene, auditStatus: 'PENDING', pageSize: 100 } }));
    for (const a of rows.filter(r => r.bizEntityId === house.landlordContractId))
      apiData('通过本轮审批', await api.post(`/api/v1/approvals/${a.id}/decision`, { decision: 'APPROVE', version: a.version }));
  }
  const stages = (await contractBills(api, { contractId: house.landlordContractId, houseCode })).filter(b => b.billTerm === '第1期' && b.tradeDirection === 'PAYABLE');
  expect(stages).toHaveLength(1);
  const stage = await billDetail(api, stages[0].id);
  expect(stage).toMatchObject({ receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00', items: [] });
  baseline = await cashCards();
  expect(baseline[0]).toMatch(/^\d+ 笔$/);
  for (const value of baseline.slice(1)) expect(value).toMatch(/^¥-?\d+\.\d{2}$/);
  entry = { housingId: house.id, contractId: house.landlordContractId, billId: stage.id, payKey: randomUUID(), reverseKey: randomUUID() };
  save();
  flow = apiData('核销 20.00', await api.post<Flow>(`${finance}/bills/${stage.id}/settle`, {
    version: stage.version, paymentMethodCode: 'cash', tradeAmount: '20.00', transactionAt: `${today}T12:00:00Z`,
    evidencePictureUrls: ['https://example.invalid/测试-勿用.png'],
  }, { headers: { 'Idempotency-Key': entry.payKey } }));
  entry.flowId = flow.id;
  save();
  expect(await billDetail(api, stage.id)).toMatchObject({ realAmount: '20.00', debtAmount: '80.00', flows: [{ id: flow.id, billItemId: null }] });
  const [count, income, paid, net, revenue, cost, profit] = baseline;
  expect(await cashCards()).toEqual([`${parseInt(count, 10) + 1} 笔`, income, `¥${addMoney(paid.slice(1), '20')}`,
    `¥${subMoney(net.slice(1), '20')}`, revenue, `¥${addMoney(cost.slice(1), '20')}`, `¥${subMoney(profit.slice(1), '20')}`]);
  reason = `${prefix}票面100.00，已付20.00，付款方式录错`;
  const child = apiData('按原流 ID 红冲', await api.post<Flow>(`${finance}/flows/${flow.id}/reverse`, { version: flow.version, reverseReason: reason },
    { headers: { 'Idempotency-Key': entry.reverseKey } }));
  entry.childId = child.id;
  save();
  expect(child).toMatchObject({ natureCode: 'REVERSAL', reversedFromFlowId: flow.id });
  const linked = apiData('按完整原号查回原流与子流', await api.get<Flow[]>(`${finance}/flows`, { query: { keyword: flow.serialNumber } }));
  expect(linked.find(f => f.id === flow.id)).toMatchObject({ isReversed: true, serialNumber: flow.serialNumber, reversedFromFlowId: null });
  expect(linked.find(f => f.id === child.id)).toMatchObject({ reversedFromFlowId: flow.id, natureCode: 'REVERSAL' });
  expect(await billDetail(api, stage.id)).toMatchObject({ realAmount: '0.00', debtAmount: '100.00' });
  expect(await cashCards()).toEqual(baseline);
  const found = (await pending()).filter(a => a.alertType === 'FLOW_REVERSED' && a.entityType === 'FinanceFlowRecord' && a.entityId === flow.id);
  expect(found).toHaveLength(1);
  alertId = found[0].id;
  entry.alertId = alertId;
  save();
  title = `资金流水 ${flow.serialNumber} 发生反平账冲正 (20.00 元)，原因：${reason}`;
  console.info(`本轮账单 ${stage.billCode}、原流 ${flow.serialNumber}（${flow.id}）、冲正 ${child.id}、告警 ${alertId}；两卡已归基线。`);
});

async function switchStore(id: string) {
  const network = await NetworkLog.attach(browser);
  try {
    const from = network.mark();
    await selectMwOption(browser, 'body', { selector: 'button[aria-label="工作门店"]' }, { value: id });
    const call = await network.next(from, 'work-context', '切换工作店', c => c.method === 'PUT');
    expect(call.status).toBe(200);
    expect(call.body).toEqual({ mode: 'STORE', storeId: id });
    expect((await profile()).workContext).toMatchObject({ currentWorkStoreId: id, workScopeMode: 'STORE' });
  } finally { network.close(); }
}

async function readTodo(read: boolean, text: string, amount: string) {
  await openView();
  const { todos } = await overview();
  const rows = read ? todos.read : todos.unread;
  const index = rows.findIndex(r => r.id === alertId);
  expect(index).toBeGreaterThanOrEqual(0);
  expect(rows[index]).toMatchObject({ title: text, amount, isRead: read });
  expect((read ? todos.unread : todos.read).some(r => r.id === alertId)).toBe(false);
  if (!read) {
    expect(index).toBeLessThan(12);
    const line = await browser.evaluate((sel, i) => document.querySelectorAll(`${sel} button span.line-clamp-2`)[i]?.textContent, card, index);
    expect(line).toBe(`【${rows[index].createdAt.slice(0, 16).replace('T', ' ')}】${text}`);
  }
  await clickText(browser, card, '更多>');
  await browser.waitForText('我的待办事项');
  const modal = '.fixed.inset-0:has(input[placeholder="搜索提醒类型或内容"])';
  if (read) await clickText(browser, modal, `已读 (${rows.length})`);
  const line = await readText(browser, `${modal} div.space-y-2\\.5 > div:nth-child(${index + 1}) .mt-1.font-medium`);
  expect(line).toBe(text);
  expect(line?.includes(reason)).toBe(amount !== REDACTED_MONEY);
  await browser.click(`${modal} h3 + button`);
}

async function readAlert(text: string, amount: string) {
  const rows = await pending(), index = rows.findIndex(a => a.id === alertId && a.entityId === flow.id);
  expect(index).toBeGreaterThanOrEqual(0);
  expect(rows[index]).toMatchObject({ summaryText: text, amountInvolved: amount, isAcknowledged: false });
  await clickText(browser, 'body', '消息', 'button span');
  await browser.waitForText('高敏感账务审计待办');
  const row = `.fixed.inset-0 div.space-y-3 > div:nth-child(${index + 1})`;
  expect(await readText(browser, `${row} > p`)).toBe(text);
  expect(await readText(browser, `${row} > p + div`)).toBe(`涉及金额：¥${amount}`);
  await browser.click('.fixed.inset-0 div:has(> h3) + button');
}

it('同一未读告警：原店 → 店外 → 原店，工作台与高敏逐格核实付和原因', async () => {
  expect(alertId).toBeTruthy();
  await readTodo(false, title, '20.00');
  await readAlert(title, '20.00');
  await switchStore(otherStore);
  await readTodo(false, '资金流水已红冲', REDACTED_MONEY);
  await readAlert('资金流水已红冲', REDACTED_MONEY);
  await switchStore(storeId);
  await readTodo(false, title, '20.00');
  await readAlert(title, '20.00');
});

it('按本轮告警 ID 确认，再打开工作台已读列表核对同号', async () => {
  expect((await profile()).workContext.currentWorkStoreId).toBe(storeId);
  const reply = apiData('确认本轮红冲待办', await api.post<Alert>(`${alerts}/${alertId}/acknowledge`));
  expect(reply).toMatchObject({ id: alertId, entityId: flow.id, summaryText: title, amountInvolved: '20.00', isAcknowledged: true });
  expect((await pending()).some(r => r.id === alertId)).toBe(false);
  await readTodo(true, title, '20.00');
});

// 房源、原单和配额由公共 EXIT 清理。零分摊流水按本轮清单独立核证，保留不可变审计。
function cleanPayment() {
  if (!entry) return;
  const file = `${stateFile}.461.json`, state = readFileSync(file).toString('base64');
  const script = `
    import { readlink } from 'node:fs/promises';
    import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';
    const { prefix, entry: e } = JSON.parse(Buffer.from(process.env.TODO_STATE, 'base64'));
    const check = ok => { if (!ok) throw new Error('归属或残留核验失败'); };
    const companyId = '${companyId}', scope = { companyId, storeId: '${storeId}' }, db = createRuntimePrismaClient();
    try {
      check(/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) && await readlink('${lock}') === prefix);
      await runInTenantTx(db, companyId, async tx => {
        check(await tx.financeBill.count({ where: { ...scope, id: e.billId, housingId: e.housingId, contractId: e.contractId,
          sourceType: 'CONTRACT_CYCLE', billTerm: '第1期', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD',
          housing: { ...scope, houseCode: prefix+'461', doorNumber: prefix+'461' },
          contract: { ...scope, housingId: e.housingId, counterpartyNameSnapshot: prefix+'461房东' } } }) === 1);
        const include = { _count: { select: { allocations: true } } };
        const flows = await tx.financeFlowRecord.findMany({ where: { companyId, idempotencyKey: e.payKey }, include });
        if (!flows.length) { check(!e.flowId); return; }
        const [f] = flows;
        check(flows.length === 1 && (!e.flowId || e.flowId === f.id) && f.storeId === scope.storeId && !f._count.allocations &&
          !f.reversedFromFlowId && f.natureCode === 'NORMAL' && f.tradeDirection === 'PAYABLE' && f.tradeAmount.eq(20) && f.companyServiceFee.isZero());
        const logs = await tx.financialAuditLog.findMany({ where: { companyId, entityId: f.id, entityType: 'FinanceFlowRecord', actionCode: 'LANDLORD_STAGE_SETTLED' } });
        check(logs.length === 1 && logs[0].afterState?.billId === e.billId && logs[0].afterState.tradeDirection === 'PAYABLE' && logs[0].deltaAmount?.eq(20));
        const children = await tx.financeFlowRecord.findMany({ where: { companyId, reversedFromFlowId: f.id }, include });
        check(children.length === Number(f.isReversed) && (!e.childId || children[0]?.id === e.childId) &&
          children.every(c => c.storeId === f.storeId && c.idempotencyKey === e.reverseKey && c.natureCode === 'REVERSAL' &&
            c.tradeDirection === 'PAYABLE' && !c._count.allocations && c.tradeAmount.eq(20)));
        const ids = [f.id, ...children.map(c => c.id)];
        const alerts = { companyId, entityType: 'FinanceFlowRecord', entityId: { in: ids } };
        const events = { companyId, aggregateType: 'FinanceFlowRecord', aggregateId: { in: ids } };
        if (e.alertId) check(await tx.auditTodoAlert.count({ where: { ...alerts, entityId:f.id, id:e.alertId, alertType:'FLOW_REVERSED' } }) === 1);
        await tx.auditTodoAlert.deleteMany({ where: { ...alerts, alertType: 'FLOW_REVERSED' } });
        await tx.domainOutboxEvent.deleteMany({ where: events });
        await tx.financeFlowRecord.deleteMany({ where: { ...scope, id: { in: children.map(c => c.id) } } });
        await tx.financeFlowRecord.delete({ where: { ...scope, id: f.id } });
        check(!await tx.financeFlowRecord.count({ where: { companyId, id: { in: ids } } }) &&
          !await tx.auditTodoAlert.count({ where: alerts }) && !await tx.domainOutboxEvent.count({ where: events }));
      });
    } catch { process.exitCode = 1; } finally { await db.$disconnect(); }`;
  try {
    execFileSync('ssh', [...ssh, `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && TODO_STATE=${state} node --input-type=module -`],
      { input: script, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch { throw new Error(`红冲点检清理失败，保留清单：${file}`); }
  unlinkSync(file);
}
afterAll(async () => {
  try {
    if (viewAttempted) {
      const findView = async () => apiData('按本轮唯一名称查个人视图', await api.get<{ id: string; viewName: string; scope: string }[]>(views))
        .filter(v => v.scope === 'PERSONAL' && v.viewName === viewName);
      const mine = await findView();
      expect(mine.length).toBeLessThanOrEqual(1);
      for (const v of mine) apiData('删除本轮个人视图', await api.delete(`${views}/${v.id}`));
      expect(await findView()).toEqual([]);
    }
  } finally {
    try {
      if (initial) {
        const c = initial.workContext;
        apiData('恢复初始工作范围', await api.put('/api/v1/auth/work-context', c.workScopeMode === 'STORE' ?
          { mode: 'STORE', storeId: c.currentWorkStoreId } : c.workScopeMode === 'CITY' ? { mode: 'CITY', cityId: c.currentWorkCityId } : { mode: 'COMPANY' }));
        expect((await profile()).workContext).toEqual(c);
        await browser.goto(`${WEB_BASE_URL}/dashboard`);
        if (initialView) expect(await readText(browser, switcher)).toBe(initialView);
      }
    } finally {
      try { if (api) apiData('退出点检会话', await api.post('/api/v1/auth/logout')); }
      finally { try { await browser?.close(); } finally { cleanPayment(); } }
    }
  }
});

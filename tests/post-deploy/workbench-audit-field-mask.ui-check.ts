import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { addMoney, subMoney } from '../../packages/domain-rules/src/money.js';
import { REDACTED_MONEY as mask } from '../../packages/domain-rules/src/redacted-money.js';
import { ApiClient } from '../e2e/lib/api-client.js';
import type { AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, WEB_BASE_URL, DEMO_IDS, SEED_ACCOUNTS } from '../e2e/lib/env.js';
import { clickText, readText } from './browser.js';
import { apiData, billDetail, shiftDay } from './fixtures.js';

const host = 'http://mengine-test.tail368a7a.ts.net:8080', { companyAlpha: companyId, storePudong: storeId } = DEMO_IDS;
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const lock = `/opt/mengine-rental/shared/.ui-check-${companyId}.lock`;
const views = '/api/v1/workbench/views', bills = '/api/v1/finance/bills', flows = '/api/v1/finance/flows';
const switcher = 'button[aria-label="切换工作台视图"]', cards = ['finance_flow_card', 'profit_stats', 'month_recv_pay', 'due_recv_pay_aging'];
const monthly = '[draggable="true"]:has([aria-label="移除 本月应收/应支"])';
const aging = '[draggable="true"]:has([aria-label="移除 已到期应收/应付"])';
const labels = ['有效流水总数', '实收现金收入', '实付现金支出', '净现金结余', '营业实收总额', '营业实付成本', '经营净现金流'] as const;
type Screen = Record<typeof labels[number], string>;
type Month = { total: string; settled: string; unsettled: string; badDebt: string };
type Overview = { meta: { todayStr: string }; financeAnalytics: { monthReceivable: Month; monthPayable: Month } };
type Profile = AuthMePayload & { workContext: { workScopeMode: string; currentWorkStoreId: string | null; currentWorkCityId: string | null } };
type Session = { api: ApiClient; browser: CdpBrowser; me: Profile; name: string; originalView?: string; viewId?: string };
type Flow = { id: string; version: number; serialNumber: string };
type Entry = { housingId: string; contractId: string; billId: string; payKey: string; flowId?: string };
const sessions: Session[] = [], browsers: CdpBrowser[] = [];
let admin: Session, group: Session, stateFile: string, prefix: string, today: string, housingId: string;
let stage: Awaited<ReturnType<typeof billDetail>>, rent: typeof stage, flow: Flow, entry: Entry | undefined;
const beforeBills = new Map<Session, Overview['financeAnalytics']>(), beforePayment = new Map<Session, Screen>();
const profile = async (api: ApiClient) => apiData('核工作店和账号', await api.get<Profile>('/api/v1/auth/me'));
const overview = async (s: Session) => apiData('财务视图基线', await s.api.get<Overview>('/api/v1/workbench/overview?role=finance'));
async function login(label: string, account?: string, password?: string) {
  if (!account || !password) throw new Error(`未配置${label}点检账号`);
  const browser = await CdpBrowser.launch();
  browsers.push(browser);
  await browser.loginWebUi(account, password).catch(() => { throw new Error(`${label}登录失败`); });
  const token = await browser.evaluate(() => {
    const key = 'mengine_auth_session_v2', head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken as string | undefined;
  });
  if (!token) throw new Error(`${label}登录会话无效`);
  const api = new ApiClient({ token }), me = await profile(api);
  const s: Session = { api, browser, me, name: `${prefix}430-${label}` };
  sessions.push(s);
  expect(me.companyId).toBe(companyId);
  await browser.goto(`${WEB_BASE_URL}/dashboard`);
  s.originalView = await readText(browser, switcher);
  apiData('选择浦东店', await api.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
  expect((await profile(api)).workContext).toMatchObject({ workScopeMode: 'STORE', currentWorkStoreId: storeId });
  try {
    s.viewId = apiData('建立个人视图', await api.post<{ id: string }>(views, { scope: 'PERSONAL', roleType: 'finance',
      viewName: s.name, selectedCardIds: cards, cardOrder: cards })).id;
  } catch (error) {
    const mine = apiData('查回本轮个人视图', await api.get<{ scope: string; viewName: string; id: string }[]>(views))
      .filter(v => v.scope === 'PERSONAL' && v.viewName === s.name);
    expect(mine.length).toBeLessThanOrEqual(1);
    s.viewId = mine[0]?.id;
    throw error;
  }
  return s;
}
beforeAll(async () => {
  stateFile = process.env.POST_DEPLOY_STATE ?? '';
  if (!stateFile || WEB_BASE_URL !== host || API_BASE_URL !== host) throw new Error('仅限独占点检窗口');
  prefix = JSON.parse(readFileSync(stateFile, 'utf8')).prefix;
  expect(prefix).toMatch(/^测试-勿用-[a-f0-9]{16}-$/);
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  expect(execFileSync('ssh', [...ssh, 'cat /opt/mengine-rental/current/REVISION'], { encoding: 'utf8' }).trim()).toBe(sha);
  expect(execFileSync('ssh', [...ssh, `readlink ${lock}`], { encoding: 'utf8' }).trim()).toBe(prefix);
  group = await login('初审', process.env.POST_DEPLOY_FINANCE_SCOPE_ACCOUNT, process.env.POST_DEPLOY_FINANCE_SCOPE_PASSWORD);
  expect(group.me).toMatchObject({ isSuperManager: false, storeId, dataRange: 'GROUP',
    workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId },
    fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true, viewLeasePrice: false } });
  expect([DEMO_IDS.groupPudongA, DEMO_IDS.groupPudongB]).toContain(group.me.groupId);
  expect([...group.me.authCodes].sort()).toEqual(['finance', 'finance:bill:view', 'finance:flow:view', 'finance:flow:reverse',
    'finance:flow:audit', 'finance:flow:cashier_final', 'finance:payout:manage'].sort());
  admin = await login('超管', SEED_ACCOUNTS.adminAlpha.account, SEED_ACCOUNTS.adminAlpha.password);
  expect(admin.me.isSuperManager).toBe(true);
});

async function screen({ browser, name }: Session): Promise<Screen> {
  await browser.goto(`${WEB_BASE_URL}/dashboard`);
  await browser.click(switcher);
  await browser.waitForText(name);
  await browser.evaluate(() => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const res = await send(url, init), path = new URL(String(url), location.origin);
      if (path.pathname === '/api/v1/workbench/overview' && path.searchParams.get('role') === 'finance') {
        document.body.dataset.maskOverview = String(res.status);
        window.fetch = send;
      }
      return res;
    };
  });
  await clickText(browser, 'body', name);
  await browser.waitForSelector('body[data-mask-overview]');
  expect(await browser.evaluate(() => document.body.dataset.maskOverview)).toBe('200');
  expect(await readText(browser, switcher)).toContain(name);
  await browser.waitForText('营业实付成本');
  return browser.evaluate((keys: readonly string[]) => Object.fromEntries(keys.map(k => {
    const els = [...document.querySelectorAll<HTMLElement>('[draggable="true"] span')].filter(el => el.innerText === k && el.getClientRects().length);
    if (els.length !== 1 || !els[0].nextElementSibling) throw new Error(`未找到唯一卡片字段：${k}`);
    return [k, els[0].nextElementSibling.textContent];
  })) as Screen, labels);
}

it('同组当日首期与租金：先建非空收入，再取得两岗付款前的读屏基线', async () => {
  for (const s of sessions) beforeBills.set(s, (await overview(s)).financeAnalytics);
  today = (await overview(admin)).meta.todayStr;
  const name = `${prefix}430`, end = shiftDay(today, 27);
  const house = apiData('登记同组首期', await admin.api.post<{ id: string; landlordContractId: string }>('/api/v1/housings/register', {
    storeId, groupId: group.me.groupId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
    houseCode: name, doorNumber: name, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
    landlordName: `${name}房东`, landlordPhone: `138${randomInt(10000000, 100000000)}`,
    hostingStartTime: today, hostingEndTime: end, joePrice: '100.00', depositMoney: '0.00', paymentMethod: -1,
    irregularPayList: [{ payCount: 1, startDate: today, endDate: end, dueDate: today, stageAmount: '100.00' }],
  }));
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  housingId = house.id;
  expect(state.prefix).toBe(prefix);
  state.housingIds.push(house.id);
  writeFileSync(stateFile, JSON.stringify(state));
  for (const scene of ['LANDLORD_BEFORE_SIGN', 'LANDLORD_AFTER_SIGN']) {
    const pending = apiData('查合同审批', await admin.api.get<{ id: string; version: number; bizEntityId: string }[]>('/api/v1/approvals',
      { query: { bizScene: scene, auditStatus: 'PENDING', pageSize: 100 } }));
    for (const a of pending.filter(a => a.bizEntityId === house.landlordContractId))
      apiData('通过本轮合同审批', await admin.api.post(`/api/v1/approvals/${a.id}/decision`, { decision: 'APPROVE', version: a.version }));
  }
  const stages = apiData('查询首期', await admin.api.get<typeof stage[]>(bills, { query: { keyword: name, tradeDirection: 'PAYABLE' } }))
    .filter(b => b.contractId === house.landlordContractId && b.billTerm === '第1期');
  expect(stages).toHaveLength(1);
  stage = await billDetail(admin.api, stages[0].id);
  expect(stage).toMatchObject({ tradeDate: today, receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00', items: [] });
  const { rooms } = apiData('找本轮房间', await admin.api.get<{ rooms: { id: string }[] }>(`/api/v1/housings/${house.id}`));
  expect(rooms).toHaveLength(1);
  const subjects = apiData('租金科目', await admin.api.get<{ id: string; subjectCode: string }[]>('/api/v1/finance/fee-subjects', { query: { groupCode: '121' } }));
  const subject = subjects.find(s => s.subjectCode === 'rent');
  if (!subject) throw new Error('缺少租金科目');
  const bill = apiData('建同组租金应收', await admin.api.post<{ id: string }>(bills, { storeId, housingId: house.id, roomId: rooms[0].id,
    tradeDate: today, tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT', counterpartyName: `${name}租客`, sourceType: 'MANUAL_ENTRY',
    items: [{ feeSubjectId: subject.id, itemTradeDate: today, amount: '100.00', costBearingParty: 'TENANT' }] }));
  rent = await billDetail(admin.api, bill.id);
  const receipt = await pay(rent, randomUUID());
  expect(await billDetail(admin.api, rent.id)).toMatchObject({ debtAmount: '80.00', flows: [{ id: receipt.id }] });
  expect(apiData('按完整号核实受限收入', await group.api.get<Flow[]>(flows, { query: { keyword: receipt.serialNumber } })))
    .toMatchObject([{ id: receipt.id, tradeAmount: mask }]);
  await Promise.all(sessions.map(async s => beforePayment.set(s, await screen(s))));
  for (const key of ['实收现金收入', '营业实收总额', '净现金结余', '经营净现金流'] as const)
    expect(beforePayment.get(group)![key]).toBe(`¥${mask}`);
});
function pay(b: typeof stage, key: string) {
  return admin.api.post<Flow>(`${bills}/${b.id}/settle`, { version: b.version, tradeAmount: '20.00', transactionAt: `${today}T12:00:00Z`,
    paymentMethodCode: 'cash', evidencePictureUrls: ['https://example.invalid/测试-勿用.png'] }, { headers: { 'Idempotency-Key': key } })
    .then(r => apiData('本轮核销', r));
}
async function compareCash(phase: '初审前' | '初审后') {
  await Promise.all(sessions.map(async s => {
    const base = beforePayment.get(s)!, expected = { ...base };
    expect(base.有效流水总数).toMatch(/^\d+ 笔$/);
    expected.有效流水总数 = `${parseInt(base.有效流水总数, 10) + 1} 笔`;
    for (const k of ['实付现金支出', '营业实付成本'] as const) {
      expect(base[k]).toMatch(/^¥-?\d+\.\d{2}$/);
      expected[k] = `¥${addMoney(base[k].slice(1), '20.00')}`;
    }
    for (const k of ['净现金结余', '经营净现金流'] as const) {
      expected[k] = s === group ? `¥${mask}` : `¥${subMoney(base[k].slice(1), '20.00')}`;
    }
    expect(await screen(s)).toEqual(expected);
    const evidence = s === group ? `七码 GROUP：两收入、两净额均为 ¥${mask}` : '超管：两收入不变、两净额各减 20.00';
    console.info(`${phase}，${evidence}；支出、成本较付款前各加 20.00，笔数加一。原流 ${flow.serialNumber}`);
  }));
}
it('付款后初审前，两岗支出和成本各增 20.00、笔数加一', async () => {
  expect(beforePayment.size).toBe(2);
  entry = { housingId, contractId: stage.contractId, billId: stage.id, payKey: randomUUID() };
  const save = () => writeFileSync(`${stateFile}.430.json`, JSON.stringify({ prefix, entry }), { mode: 0o600 });
  save();
  flow = await pay(stage, entry.payKey);
  entry.flowId = flow.id;
  save();
  expect(await billDetail(group.api, stage.id)).toMatchObject({ receivableAmount: '100.00', realAmount: '20.00', debtAmount: '80.00',
    flows: [{ id: flow.id, billItemId: null }] });
  await compareCash('初审前');
});
it('按完整号在未出纳列表亲自推进初审，刷新同一视图核两张卡', async () => {
  const { browser } = group;
  await browser.goto(`${WEB_BASE_URL}/finance?tab=unposted`);
  const input = '.mw-saas-sheet input[placeholder^="综合查询"]';
  await browser.waitForSelector(input);
  await browser.fill(input, flow.serialNumber);
  const row = `table:has([aria-label="全选当前页流水"]) tbody tr:has(input[aria-label=${JSON.stringify(`选择流水 ${flow.serialNumber}`)}])`;
  await browser.waitForSelector(row);
  await clickText(browser, row, '查看');
  const dialog = '[role="dialog"][aria-label^="流水详情"]';
  expect(await readText(browser, dialog)).toContain(stage.billCode);
  await clickText(browser, dialog, '推进下一审级');
  await browser.waitForText(`流水 ${flow.serialNumber} 已推进审核阶段 (AUDIT)`);
  expect(apiData('按完整号重读已审原流', await group.api.get<Flow[]>(flows, { query: { keyword: flow.serialNumber } })))
    .toMatchObject([{ id: flow.id, auditStatus: 'APPROVED', version: flow.version + 1, tradeAmount: '20.00' }]);
  await compareCash('初审后');
});

it('共享店按各自基线读月卡；到期明细按完整账单号核 80.00 或占位', async () => {
  await Promise.all(sessions.map(async s => {
    await screen(s);
    const a = (await overview(s)).financeAnalytics, base = beforeBills.get(s)!;
    for (const recv of [true, false]) {
      const key = recv ? 'monthReceivable' : 'monthPayable', month = a[key];
      if (!recv) await clickText(s.browser, monthly, '本月应支');
      for (const [col, change] of [['total', '100.00'], ['settled', '20.00'], ['unsettled', '80.00']] as const) {
        const old = base[key][col];
        expect(month[col]).toBe((recv && s === group) || old === mask ? mask : addMoney(old, change));
      }
      const text = await s.browser.evaluate(sel => document.querySelector(sel)?.textContent, monthly);
      const compact = (v: string) => {
        if (v === mask) return mask;
        const n = Number(v);
        return Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(2)}万` : `${n.toFixed(2)}元`;
      };
      expect(text).toContain(`总: ${compact(month.total)}`);
      expect(text).toContain(`未结: ${compact(month.unsettled)}`);
      const restricted = Object.values(month).includes(mask);
      const paidLabel = recv ? '已收' : '已支', debtLabel = recv ? '未收' : '未支';
      for (const [label, value] of [[paidLabel, month.settled], [debtLabel, month.unsettled], ['坏账', month.badDebt]])
        expect(text).toContain(`${label}${restricted ? compact(value) : Math.round(Number(value))}`);
      if (!recv) await clickText(s.browser, aging, '已到期应付');
      await clickText(s.browser, aging, '详情>');
      const code = recv ? rent.billCode : stage.billCode;
      await s.browser.waitForText(code);
      const cells = await s.browser.evaluate((target: string) => [...document.querySelectorAll<HTMLTableRowElement>('tbody tr')]
        .filter(tr => tr.cells[0]?.textContent?.trim() === target).map(tr => tr.cells[4]?.textContent?.trim()), code);
      expect(cells).toEqual([`¥${recv && s === group ? mask : '80.00'}`]);
      const evidence = (['total', 'settled', 'unsettled'] as const).map((col, i) => month[col] === mask ? mask : `+${['100.00', '20.00', '80.00'][i]}`);
      console.info(`${s === group ? '七码 GROUP' : '超管'} 本月应${recv ? '收' : '支'}，总／已／未（可见格记增量）：${evidence.join('／')}；${code} 未结 ${cells[0]}`);
      await s.browser.click('div.fixed.inset-0 h3 + button');
    }
  }));
});

// 有分摊的租金收款、房源、账单及配额由公共 EXIT 清理；零分摊首付须先独立核证。
function cleanPayment() {
  if (!entry) return;
  const file = `${stateFile}.430.json`, state = readFileSync(file).toString('base64');
  const script = `
    import { readlink } from 'node:fs/promises';
    import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';
    const {prefix,entry:e} = JSON.parse(Buffer.from(process.env.MASK_STATE,'base64'));
    const check = ok => { if (!ok) throw new Error('归属检查未通过'); };
    const db = createRuntimePrismaClient(), scope = {companyId:'${companyId}',storeId:'${storeId}'};
    try {
      check(/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) && await readlink('${lock}') === prefix);
      await runInTenantTx(db,scope.companyId,async tx => {
        check(await tx.financeBill.count({where:{...scope,id:e.billId,contractId:e.contractId,housingId:e.housingId,
          sourceType:'CONTRACT_CYCLE',billTerm:'第1期',counterpartyType:'LANDLORD',tradeDirection:'PAYABLE',
          housing:{...scope,houseCode:prefix+'430',doorNumber:prefix+'430'},contract:{...scope,counterpartyNameSnapshot:{startsWith:prefix}}}}) === 1);
        const f = await tx.financeFlowRecord.findFirst({where:{...scope,idempotencyKey:e.payKey},include:{_count:{select:{allocations:true}}}});
        if (!f) { check(!e.flowId); return; }
        check((!e.flowId || f.id === e.flowId) && !f._count.allocations && f.tradeDirection === 'PAYABLE' && f.natureCode === 'NORMAL'
          && !f.reversedFromFlowId && !f.isReversed && f.tradeAmount.eq(20) && f.companyServiceFee.isZero());
        const logs = await tx.financialAuditLog.findMany({where:{companyId:scope.companyId,entityType:'FinanceFlowRecord',entityId:f.id,actionCode:'LANDLORD_STAGE_SETTLED'}});
        check(logs.length === 1 && logs[0].afterState?.billId === e.billId && logs[0].afterState?.tradeDirection === 'PAYABLE' && logs[0].deltaAmount?.eq(20));
        await tx.domainOutboxEvent.deleteMany({where:{companyId:scope.companyId,aggregateType:'FinanceFlowRecord',aggregateId:f.id}});
        await tx.auditTodoAlert.deleteMany({where:{companyId:scope.companyId,entityType:'FinanceFlowRecord',entityId:f.id}});
        await tx.financeFlowRecord.delete({where:{...scope,id:f.id}});
      });
    } catch { process.exitCode = 1; } finally { await db.$disconnect(); }`;
  try {
    execFileSync('ssh', [...ssh, `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && MASK_STATE=${state} node --input-type=module -`],
      { input: script, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch { throw new Error(`首付清理未通过，保留清单：${file}`); }
  unlinkSync(file);
}
afterAll(async () => {
  try {
    const results = await Promise.allSettled(sessions.map(async s => {
      try {
        if (s.viewId) apiData('删除本轮个人视图', await s.api.delete(`${views}/${s.viewId}`));
      } finally {
        const c = s.me.workContext;
        try {
          apiData('恢复工作范围', await s.api.put('/api/v1/auth/work-context', c.workScopeMode === 'STORE' ?
            { mode: 'STORE', storeId: c.currentWorkStoreId } : c.workScopeMode === 'CITY' ? { mode: 'CITY', cityId: c.currentWorkCityId } : { mode: 'COMPANY' }));
          expect((await profile(s.api)).workContext).toEqual(c);
          if (s.originalView) {
            await s.browser.goto(`${WEB_BASE_URL}/dashboard`);
            expect(await readText(s.browser, switcher)).toBe(s.originalView);
          }
        } finally { apiData('退出本轮登录', await s.api.post('/api/v1/auth/logout')); }
      }
    }));
    expect(results.map(r => r.status)).toEqual(sessions.map(() => 'fulfilled'));
  } finally {
    try { await Promise.all(browsers.map(b => b.close())); } finally { cleanPayment(); }
  }
});

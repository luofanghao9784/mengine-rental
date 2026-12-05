import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { formatReserveCustomerShanghaiDateTime } from '../../packages/contracts/src/reserve-customer-display.js';
import { ApiClient } from '../e2e/lib/api-client.js';
import { loginRole, type AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, selectMwOption } from './browser.js';
import { apiData, billDetail, feeSubjects, shiftDay } from './fixtures.js';

const { companyAlpha: companyId, storePudong: storeId } = DEMO_IDS;
const host = 'http://mengine-test.tail368a7a.ts.net:8080';
const lock = `/opt/mengine-rental/shared/.ui-check-${companyId}.lock`;
const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test'];
const bills = '/api/v1/finance/bills', payouts = '/api/v1/finance/payouts', reports = '/api/v1/reports/summary';
const days = ['2026-12-04', '2026-12-05'] as const;
const amount = '30.00';
type Context = { workScopeMode: 'STORE' | 'CITY' | 'COMPANY'; currentWorkStoreId: string | null; currentWorkCityId: string | null };
type Profile = AuthMePayload & { workContext: Context };
type Report = { financeSummary: { validFlowCount: number } };
type Order = { id: string; orderNo: string };
type Manifest = { prefix: string; groupId: string; walletId: string; payKey: string; orderKey: string;
  housingId?: string; billId?: string; flowId?: string; orderId?: string };
const sessions: { api: ApiClient; original: Context }[] = [];
let admin: ApiClient, scoped: ApiClient, browser: CdpBrowser, file: string, m: Manifest;
const profile = async (api: ApiClient) => apiData('核当前账号和工作范围', await api.get<Profile>('/api/v1/auth/me'));
function save() {
  writeFileSync(`${file}.tmp`, JSON.stringify(m), { mode: 0o600, flush: true });
  renameSync(`${file}.tmp`, file);
}

beforeAll(async () => {
  const state = process.env.POST_DEPLOY_STATE;
  if (!state || WEB_BASE_URL !== host || API_BASE_URL !== host) throw new Error('仅限测试机 Alpha 独占点检窗口');
  const { prefix } = JSON.parse(readFileSync(state, 'utf8'));
  expect(prefix).toMatch(/^测试-勿用-[a-f0-9]{16}-$/);
  const remote = (command: string) => execFileSync('ssh', [...ssh, command], { encoding: 'utf8' }).trim();
  expect(remote(`readlink ${lock}`)).toBe(prefix);
  expect(remote('cat /opt/mengine-rental/current/REVISION')).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  const account = process.env.POST_DEPLOY_FINANCE_SCOPE_ACCOUNT, password = process.env.POST_DEPLOY_FINANCE_SCOPE_PASSWORD;
  if (!account || !password) throw new Error('未配置 GROUP 财务点检账号');
  browser = await CdpBrowser.launch();
  await browser.loginWebUi(account, password).catch(() => { throw new Error('点检账号登录失败'); });
  const token = await browser.evaluate(() => {
    const key = 'mengine_auth_session_v2', head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken as string | undefined;
  });
  if (!token) throw new Error('点检会话无效');
  scoped = new ApiClient({ token });
  const me = await profile(scoped);
  sessions.push({ api: scoped, original: me.workContext });
  expect(me).toMatchObject({ companyId, storeId, displayName: '测试-勿用-财务范围点检', isSuperManager: false, dataRange: 'GROUP',
    workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId }, fieldMaskingConfig: { viewHouseJoePrice: true, viewHouseDepositMoney: true } });
  expect(me.authCodes.filter(c => c === 'finance' || c.startsWith('finance:')).sort()).toEqual([
    'finance', 'finance:bill:view', 'finance:flow:view', 'finance:flow:reverse', 'finance:flow:audit', 'finance:flow:cashier_final', 'finance:payout:manage',
  ].sort());
  expect([DEMO_IDS.groupPudongA, DEMO_IDS.groupPudongB]).toContain(me.groupId);
  const wallets = apiData('查启用的测试钱包', await scoped.get<{ id: string; walletName: string }[]>('/api/v1/finance/wallets'));
  const wallet = wallets.find(w => w.id === DEMO_IDS.walletAlpha || w.walletName.startsWith('测试-勿用'));
  if (!wallet) throw new Error('缺少启用的测试钱包');
  const manager = await loginRole('adminAlpha').catch(() => { throw new Error('备数账号登录失败'); });
  admin = new ApiClient({ token: manager.accessToken });
  const original = await profile(admin);
  sessions.push({ api: admin, original: original.workContext });
  expect(original).toMatchObject({ companyId, isSuperManager: true, memberId: DEMO_IDS.memberAlphaAdmin });
  apiData('管理员切到夹具门店', await admin.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));
  file = `${state}.476.json`;
  m = { prefix, groupId: me.groupId!, walletId: wallet.id, payKey: randomUUID(), orderKey: randomUUID() };
  save();
});

async function settleFixture() {
  const label = `${m.prefix}476`;
  const house = apiData('管理员登记本轮同组房源', await admin.post<{ id: string }>('/api/v1/housings/register', {
    storeId, groupId: m.groupId, communityId: DEMO_IDS.communityAlpha1, businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD',
    houseCode: label, doorNumber: label, roomCount: 1, defaultPricingAmount: '100.00', landlordNature: 'PERSONAL',
    landlordName: `${label}房东`, landlordPhone: `138${randomInt(10000000, 100000000)}`, hostingStartTime: '2032-01-01',
    hostingEndTime: '2032-01-31', joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1,
  }));
  m.housingId = house.id;
  save();
  const stateFile = process.env.POST_DEPLOY_STATE!, state = JSON.parse(readFileSync(stateFile, 'utf8'));
  expect(state.prefix).toBe(m.prefix);
  state.housingIds.push(house.id);
  writeFileSync(stateFile, JSON.stringify(state));
  const subject = (await feeSubjects(admin)).find(s => s.tradeDirection === 'PAYABLE' && s.isActive);
  if (!subject) throw new Error('缺少启用的支出科目');
  const bill = apiData('管理员建普通支出账单', await admin.post<{ id: string; version: number }>(bills, {
    storeId, housingId: house.id, sourceType: 'MANUAL_ENTRY', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD',
    counterpartyName: `${label}收款`, tradeDate: days[1],
    items: [{ feeSubjectId: subject.id, amount, costBearingParty: 'LANDLORD', itemTradeDate: days[1] }],
  }));
  m.billId = bill.id;
  save();
  const flow = apiData('管理员按上海凌晨 01:00 核销', await admin.post<{ id: string; serialNumber: string }>(`${bills}/${bill.id}/settle`, {
    version: bill.version, tradeAmount: amount, paymentMethodCode: 'cash', transactionAt: '2026-12-04T17:00:00Z',
    evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'],
  }, { headers: { 'Idempotency-Key': m.payKey } }));
  m.flowId = flow.id;
  save();
  expect(await billDetail(scoped, bill.id)).toMatchObject({ id: bill.id, realAmount: amount, debtAmount: '0.00',
    flows: [{ id: flow.id }] });
  return flow;
}

// 只观察浏览器发出的最终同店、同日起止请求；页面初始占位零不能充当响应。
async function checkReportDay(day: string, expected: number) {
  await browser.evaluate((day: string, store: string, path: string) => {
    delete document.body.dataset.dayReport;
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const res = await send(input, init), url = new URL(res.url);
      if (url.pathname === path && url.searchParams.get('storeId') === store &&
        url.searchParams.get('startDate') === day && url.searchParams.get('endDate') === day) {
        const { data } = await res.clone().json();
        document.body.dataset.dayReport = JSON.stringify([res.status, data?.financeSummary?.validFlowCount]);
        window.fetch = send;
      }
      return res;
    };
  }, day, storeId, reports);
  await browser.fill('input[aria-label="起始日期"]', day);
  await browser.fill('input[aria-label="截止日期"]', day);
  await browser.waitForSelector('body[data-day-report]');
  expect(await browser.evaluate(() => JSON.parse(document.body.dataset.dayReport!))).toEqual([200, expected]);
  await browser.waitForText(`${expected} 笔`);
  expect(await browser.evaluate(() => Array.from(document.querySelectorAll('span'))
    .find(s => s.textContent === '有效非红冲流水')?.nextElementSibling?.textContent)).toBe(`${expected} 笔`);
}

// 清理用同组房源、收款标识、两次写入键定位；HTTP 回包丢失时也能找回已提交的行。
function fixtureDb(mode: 'createdAt' | 'clean') {
  const manifest = readFileSync(file).toString('base64');
  const script = `
    import { readlink } from 'node:fs/promises';
    import { createRuntimePrismaClient, runInTenantTx } from '@mengine/database';
    const m = JSON.parse(Buffer.from(process.env.MANIFEST, 'base64'));
    const check = ok => { if (!ok) throw new Error('本轮归属或残留核验失败'); };
    const companyId = '${companyId}', storeId = '${storeId}', label = m.prefix + '476', payeeName = label + '收款';
    const db = createRuntimePrismaClient();
    try {
      check(/^测试-勿用-[a-f0-9]{16}-$/.test(m.prefix) && await readlink('${lock}') === m.prefix);
      await runInTenantTx(db, companyId, async tx => {
        const orderWhere = { companyId, storeId, walletId: m.walletId, payeeName, idempotencyKey: m.orderKey };
        if ('${mode}' === 'createdAt') {
          const order = await tx.entrustPayoutOrder.findFirstOrThrow({ where: { ...orderWhere, id: m.orderId,
            financeFlowId: m.flowId, orderStatus: 'QUEUED', actualPaidAt: null }, select: { createdAt: true } });
          process.stdout.write(order.createdAt.toISOString());
          return;
        }
        const billWhere = { companyId, storeId, sourceType: 'MANUAL_ENTRY', tradeDirection: 'PAYABLE', counterpartyName: payeeName,
          housing: { companyId, storeId, groupId: m.groupId, houseCode: label, doorNumber: label } };
        const ids = rows => rows.map(r => r.id);
        const bills = await tx.financeBill.findMany({ where: billWhere, select: { id: true, housingId: true } });
        check(bills.every(b => b.housingId === m.housingId));
        const billIds = ids(bills);
        const flowWhere = { companyId, storeId, idempotencyKey: m.payKey };
        const flows = await tx.financeFlowRecord.findMany({ where: flowWhere, select: { id: true, allocations: { select: { billId: true } } } });
        const flowIds = ids(flows);
        const orders = await tx.entrustPayoutOrder.findMany({ where: orderWhere, select: { id: true, financeFlowId: true } });
        const orderIds = ids(orders);
        check(billIds.length <= 1 && flowIds.length <= 1 && orderIds.length <= 1 && (!m.billId || billIds.includes(m.billId)) &&
          (!m.flowId || flowIds.includes(m.flowId)) && (!m.orderId || orderIds.includes(m.orderId)));
        check(flows.every(f => f.allocations.length === 1 && billIds.includes(f.allocations[0].billId)) &&
          orders.every(o => flowIds.includes(o.financeFlowId)));
        const allocations = { companyId, OR: [{ billId: { in: billIds } }, { flowId: { in: flowIds } }] };
        check(await tx.financeFlowAllocation.count({ where: allocations }) === flows.length);
        const items = { companyId, billId: { in: billIds } };
        const outbox = { companyId, aggregateId: { in: [...billIds, ...flowIds, ...orderIds] } };
        await tx.entrustPayoutOrder.deleteMany({ where: orderWhere });
        await tx.domainOutboxEvent.deleteMany({ where: outbox });
        await tx.financeFlowAllocation.deleteMany({ where: allocations });
        await tx.financeFlowRecord.deleteMany({ where: flowWhere });
        await tx.financeBillItem.deleteMany({ where: items });
        await tx.financeBill.deleteMany({ where: billWhere });
        const remaining = await Promise.all([tx.entrustPayoutOrder.count({ where: orderWhere }),
          tx.financeFlowAllocation.count({ where: allocations }), tx.financeFlowRecord.count({ where: flowWhere }),
          tx.financeBillItem.count({ where: items }), tx.financeBill.count({ where: billWhere }), tx.domainOutboxEvent.count({ where: outbox })]);
        check(remaining.every(n => n === 0));
      });
    } catch { process.exitCode = 1; } finally { await db.$disconnect(); }`;
  try {
    return execFileSync('ssh', [...ssh, `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && MANIFEST=${manifest} node --input-type=module -`],
      { input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  } catch { throw new Error(`本轮数据库${mode === 'clean' ? '清理' : '核时'}未通过，清单：${file}`); }
}

it('同店报表的凌晨流水增量 0/+1；本轮排队单按库中创建日核列表和详情', async () => {
  const before = await Promise.all(days.map(async day => apiData('GROUP 查同店原笔数', await scoped.get<Report>(reports, {
    query: { storeId, startDate: day, endDate: day },
  })).financeSummary.validFlowCount));
  const flow = await settleFixture();
  await browser.goto(`${WEB_BASE_URL}/reports?tab=finance`);
  await selectMwOption(browser, 'main', { selector: '[aria-label="筛选门店"]' }, { value: storeId });
  await checkReportDay(days[0], before[0]);
  await checkReportDay(days[1], before[1] + 1);

  const name = `${m.prefix}476收款`;
  const order = apiData('GROUP 用测试钱包入队', await scoped.post<Order>(payouts, {
    storeId, walletId: m.walletId, financeFlowId: flow.id, publicTag: 'PRIVATE_PERSON', shouldAmount: amount,
    platformFee: '1.20', channelFee: '0.80', payeeName: name, bankName: `${m.prefix}银行`, bankAccountNo: '0000000000000000',
  }, { headers: { 'Idempotency-Key': m.orderKey } }));
  m.orderId = order.id;
  save();
  expect(order).toMatchObject({ orderStatus: 'QUEUED', financeFlowId: flow.id, finalNetAmount: '28.00' });
  const minute = formatReserveCustomerShanghaiDateTime(fixtureDb('createdAt'));
  expect(minute).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  const listed = apiData('按原单核 API 两个时间字段', await scoped.get<Order[]>(payouts, { query: { storeId, pageSize: 100 } }));
  expect(listed.filter(r => r.id === order.id)).toMatchObject([{ orderNo: order.orderNo, createdAt: minute, actualPaidAt: null }]);
  await browser.goto(`${WEB_BASE_URL}/finance?tab=payouts`);
  const sheet = '.mw-saas-sheet', row = `${sheet} .mw-qft-table tbody tr:only-child`;
  await browser.fill('input[placeholder="转款姓名"]', name);
  await clickText(browser, sheet, '更多');
  const day = minute.slice(0, 10);
  async function filterDay(value: string) {
    await browser.fill('input[aria-label="操作日期开始"]', value);
    await browser.fill('input[aria-label="操作日期结束"]', value);
  }
  await filterDay(day);
  await browser.waitForText(name);
  expect(await browser.evaluate((sel: string) => {
    const cells = document.querySelector<HTMLTableRowElement>(sel)?.cells;
    return [2, 13, 14].map(i => cells?.[i]?.textContent);
  }, row)).toEqual([name, minute, '—']);
  await clickText(browser, row, '查看');
  const dialog = '[role="dialog"][aria-label="订单详情"]';
  await browser.waitForSelector(dialog);
  expect(await browser.evaluate((sel: string) => {
    const root = document.querySelector(sel)!;
    const next = (label: string) => Array.from(root.querySelectorAll('dt,span')).find(el => el.textContent === label)?.nextElementSibling?.textContent;
    return [next('订单号：'), next('流水号'), next('操作人'), next('支付时间')];
  }, dialog)).toEqual([order.orderNo, flow.serialNumber, `—【${minute}】`, '—']);
  await clickText(browser, dialog, '关闭');
  await filterDay(shiftDay(day, -1));
  await browser.waitForText('暂无匹配的代付流水记录');
});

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
    try { await browser?.close(); } finally { if (m) fixtureDb('clean'); }
  }
  if (m) unlinkSync(file);
});

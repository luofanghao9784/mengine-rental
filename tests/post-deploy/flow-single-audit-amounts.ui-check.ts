import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { REDACTED_MONEY } from '../../packages/domain-rules/src/redacted-money.js';
import { ApiClient } from '../e2e/lib/api-client.js';
import type { AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { API_BASE_URL, DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, NetworkLog } from './browser.js';
import { apiData, billDetail, feeSubjects, openFinanceBill, shanghaiToday } from './fixtures.js';

const host = 'http://mengine-test.tail368a7a.ts.net:8080';
const { companyAlpha: companyId, storePudong: storeId } = DEMO_IDS;
const bills = '/api/v1/finance/bills', flows = '/api/v1/finance/flows';
type Context = { workScopeMode: 'STORE' | 'CITY' | 'COMPANY'; currentWorkCityId: string | null; currentWorkStoreId: string | null };
type Profile = AuthMePayload & { workContext: Context };
type Flow = { id: string; serialNumber: string; version: number };
type Bill = Awaited<ReturnType<typeof billDetail>>;
const browsers: CdpBrowser[] = [];
const sessions: { api: ApiClient; original?: Context }[] = [];
const profile = async (api: ApiClient) => apiData('核当前会话', await api.get<Profile>('/api/v1/auth/me'));
async function login(account?: string, password?: string) {
  const browser = await CdpBrowser.launch();
  browsers.push(browser);
  await browser.loginWebUi(account, password).catch(() => { throw new Error('单审点检登录失败'); });
  const token = await browser.evaluate<string | null>(() => {
    const key = 'mengine_auth_session_v2', head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken ?? null;
  });
  if (!token) throw new Error('单审点检缺少有效会话');
  const api = new ApiClient({ token });
  const session: (typeof sessions)[number] = { api };
  sessions.push(session);
  const me = await profile(api);
  session.original = me.workContext;
  expect(me.companyId).toBe(companyId);
  return { browser, api, me };
}
type Session = Awaited<ReturnType<typeof login>>;
let scoped: Session, admin: Session, bill: Bill, flow: Flow;

async function flowStats(api: ApiClient) {
  const overview = apiData('读取工作台财务流水汇总', await api.get<{
    financeAnalytics: { flowStats: { incomeAmount: string; totalCount: number } };
  }>('/api/v1/workbench/overview', { query: { role: 'finance' } }));
  return overview.financeAnalytics.flowStats;
}

beforeAll(async () => {
  const stateFile = process.env.POST_DEPLOY_STATE;
  if (!stateFile || API_BASE_URL !== host || WEB_BASE_URL !== host) throw new Error('仅限 mengine-test 独占窗口');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const prefix = state.prefix;
  const remote = (command: string) => execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '--', 'mengine-test', command], { encoding: 'utf8' }).trim();
  if (!/^测试-勿用-[a-f0-9]{16}-$/.test(prefix) ||
    remote(`readlink /opt/mengine-rental/shared/.ui-check-${companyId}.lock`) !== prefix ||
    remote('cat /opt/mengine-rental/current/REVISION') !== execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()) {
    throw new Error('部署 SHA 或独占锁不符');
  }
  const account = process.env.POST_DEPLOY_FINANCE_SCOPE_ACCOUNT, password = process.env.POST_DEPLOY_FINANCE_SCOPE_PASSWORD;
  if (!account || !password) throw new Error('缺少预置 GROUP 财务账号');
  scoped = await login(account, password);
  expect(scoped.me).toMatchObject({ isSuperManager: false, dataRange: 'GROUP', storeId,
    workContext: { workScopeMode: 'STORE', currentWorkStoreId: storeId }, fieldMaskingConfig: { viewHouseJoePrice: true } });
  expect(scoped.me.fieldMaskingConfig.viewLeasePrice ?? false, '岗位未开放收入金额').toBe(false);
  expect(scoped.me.authCodes.filter(code => code === 'finance' || code.startsWith('finance:')).sort()).toEqual([
    'finance', 'finance:bill:view', 'finance:flow:view', 'finance:flow:reverse', 'finance:flow:audit',
    'finance:flow:cashier_final', 'finance:payout:manage',
  ].sort());
  const groupId = scoped.me.groupId;
  expect([DEMO_IDS.groupPudongA, DEMO_IDS.groupPudongB]).toContain(groupId);
  admin = await login();
  expect(admin.me.isSuperManager).toBe(true);
  apiData('超管切至夹具门店', await admin.api.put('/api/v1/auth/work-context', { mode: 'STORE', storeId }));

  const code = `${prefix}447`, today = shanghaiToday();
  const house = apiData('在受限账号所属组登记房源', await admin.api.post<{ id: string; groupId: string; rooms: { id: string }[] }>(
    '/api/v1/housings/register', { storeId, groupId, communityId: DEMO_IDS.communityAlpha1,
      businessType: 'WHOLE', trustType: 'LEASED_FROM_LANDLORD', houseCode: code, doorNumber: code, roomCount: 1,
      defaultPricingAmount: '100.00', landlordNature: 'PERSONAL', landlordName: `${code}房东`,
      landlordPhone: `138${randomInt(10000000, 100000000)}`, hostingStartTime: '2032-01-01', hostingEndTime: '2032-01-31',
      joePrice: '100.00', depositMoney: '0.00', paymentMethod: 1 }));
  // 登记到 runner 的清单；即使后面的断言失败，也能从房源和分摊清到流及出箱。
  const save = () => writeFileSync(stateFile, JSON.stringify(state));
  state.housingIds.push(house.id);
  save();
  expect(house.groupId).toBe(groupId);
  expect(house.rooms).toHaveLength(1);
  const subject = (await feeSubjects(admin.api)).find(s => s.isActive && s.tradeDirection === 'RECEIVABLE');
  if (!subject) throw new Error('缺少启用的应收科目');
  bill = apiData('登记一项租客应收', await admin.api.post<Bill>(`${bills}/room-arrears`, { storeId, housingId: house.id,
    roomId: house.rooms[0].id, tradeDate: today, counterpartyName: `${code}租客`, items: [{ feeSubjectId: subject.id,
      itemTradeDate: today, costBearingParty: 'TENANT', amount: '100.00', remark: `${code}单审` }] }));
  const payKey = randomUUID();
  state.singleAudit = { housingId: house.id, billId: bill.id, billCode: bill.billCode, payKey };
  save();
  expect(bill).toMatchObject({ receivableAmount: '100.00', realAmount: '0.00', debtAmount: '100.00', flows: [] });
  const before = await flowStats(scoped.api);
  flow = apiData('现金收款 20', await admin.api.post<Flow>(`${bills}/${bill.id}/settle`, { version: bill.version,
    paymentMethodCode: 'cash', tradeAmount: '20.00', transactionAt: `${today}T12:00:00Z`,
    evidencePictureUrls: ['https://example.invalid/测试-勿用-凭证.png'] }, { headers: { 'Idempotency-Key': payKey } }));
  Object.assign(state.singleAudit, { flowId: flow.id, serialNumber: flow.serialNumber });
  save();
  expect(await billDetail(admin.api, bill.id)).toMatchObject({ billStatus: 'PARTIAL',
    flows: [{ id: flow.id, billItemId: expect.any(String), allocatedAmount: '20.00' }] });
  expect(await flowStats(scoped.api)).toMatchObject({ totalCount: before.totalCount + 1, incomeAmount: REDACTED_MONEY });
});

async function advance({ browser, api }: Session, current: Flow, stage: 'AUDIT' | 'REVIEW') {
  const amount = stage === 'AUDIT' ? REDACTED_MONEY : '20.00', fee = stage === 'AUDIT' ? REDACTED_MONEY : '0.00';
  const amounts = { tradeAmount: amount, companyServiceFee: fee, tenantServiceFee: fee, payeeServiceFee: fee };
  const { id, serialNumber, version } = current;
  expect(apiData('按完整号对照未出纳列表四项金额', await api.get<Flow[]>(flows, {
    query: { keyword: serialNumber, natureCode: 'NORMAL', cashierStatus: 'PENDING' },
  }))).toMatchObject([{ id, serialNumber, version, ...amounts }]);
  await browser.goto(`${WEB_BASE_URL}/finance?tab=unposted`);
  await browser.fill('.mw-saas-sheet input[placeholder^="综合查询"]', serialNumber);
  const row = `tr:has(input[aria-label=${JSON.stringify(`选择流水 ${serialNumber}`)}])`;
  await browser.waitForText('第 1 页/共 1 条');
  await browser.waitForSelector(row);
  expect(await browser.evaluate((selector: string) => {
    const record = document.querySelector<HTMLTableRowElement>(selector)!;
    const headers = Array.from(record.closest('table')!.querySelectorAll('thead th'), th => th.textContent?.trim());
    return record.cells[headers.indexOf('实收付金额')]?.innerText.trim();
  }, row)).toBe(`¥${amount}`);
  await clickText(browser, row, '查看');
  const dialog = `[role="dialog"][aria-label=${JSON.stringify(`流水详情 · ${serialNumber}`)}]`;
  await browser.waitForSelector(dialog);
  expect(await browser.evaluate((selector: string) => {
    const label = Array.from(document.querySelectorAll(`${selector} span`)).find(el => el.textContent === '交易金额');
    return label?.nextElementSibling?.textContent;
  }, dialog)).toBe(`¥${amount}`);

  // 按钮会关闭详情并丢弃回包。在发送前核对本轮流和版本，只采集响应，不记录请求头。
  await browser.evaluate((path: string, stage: string, version: number) => {
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (init?.method !== 'POST') return send(url, init);
      window.fetch = send;
      const target = new URL(String(url), location.origin), body = JSON.parse(String(init.body));
      if (target.origin !== location.origin || target.pathname !== path || Object.keys(body).length !== 3 ||
        body.stage !== stage || body.version !== version || body.decision !== 'APPROVED') throw new Error('单审请求与本轮清单不符');
      const res = await send(url, init);
      const { data } = await res.clone().json();
      document.body.dataset.singleAudit = JSON.stringify({ status: res.status, data });
      return res;
    };
  }, `${flows}/${id}/audit-transition`, stage, version);
  await clickText(browser, dialog, '推进下一审级');
  await browser.waitForSelector('body[data-single-audit]');
  const result = await browser.evaluate<{ status: number; data: Flow }>(() => JSON.parse(document.body.dataset.singleAudit!));
  expect(result).toMatchObject({ status: 200, data: { id, serialNumber, version: version + 1, ...amounts,
    [stage === 'AUDIT' ? 'auditStatus' : 'reviewStatus']: 'APPROVED', itemDetails: [], linkedBills: [] } });
  await browser.waitForText(`流水 ${serialNumber} 已推进审核阶段 (${stage})`);
  return result.data;
}

it('GROUP 审核时四项全遮，超管用返回版本复核同一流水并重开原单核账', async () => {
  const audited = await advance(scoped, flow, 'AUDIT');
  await advance(admin, audited, 'REVIEW');
  const network = await NetworkLog.attach(admin.browser);
  try {
    const detail = await openFinanceBill({ ...admin, network }, bill, 'RECEIVABLE', '100.00', '20.00', '80.00');
    expect(detail.flows).toMatchObject([{ id: flow.id, allocatedAmount: '20.00' }]);
  } finally { network.close(); }
});

afterAll(async () => {
  try {
    const restored = await Promise.allSettled(sessions.map(async ({ api, original: c }) => {
      try {
        if (c) {
          const selection = c.workScopeMode === 'STORE' ? { mode: 'STORE', storeId: c.currentWorkStoreId } :
            c.workScopeMode === 'CITY' ? { mode: 'CITY', cityId: c.currentWorkCityId } : { mode: 'COMPANY' };
          apiData('恢复原工作范围', await api.put('/api/v1/auth/work-context', selection));
          expect((await profile(api)).workContext).toEqual(c);
        }
      } finally { apiData('退出点检会话', await api.post('/api/v1/auth/logout')); }
    }));
    expect(restored.map(r => r.status)).toEqual(sessions.map(() => 'fulfilled'));
  } finally { await Promise.all(browsers.map(b => b.close())); }
});

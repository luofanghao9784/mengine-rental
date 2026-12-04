import { afterAll, beforeAll, expect, it } from 'vitest';
import { REDACTED_MONEY } from '../../packages/domain-rules/src/redacted-money.js';
import { redactSettlementCommentNumbers } from '../../packages/domain-rules/src/tenant-checkout-settlement.js';
import { ApiClient } from '../e2e/lib/api-client.js';
import type { AuthMePayload } from '../e2e/lib/auth.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { DEMO_IDS } from '../e2e/lib/env.js';
import { clickText } from './browser.js';
import { apiData, createRental, feeSubjects, shiftDay } from './fixtures.js';

const browsers: CdpBrowser[] = [];
const sheet = '.mw-saas-sheet';
let admin: CdpBrowser;
let reader: CdpBrowser;
let serial: string;
let items: { subject: string; amount: string; remark: string }[];

function currentAccessToken(browser: CdpBrowser) {
  return browser.evaluate<string | null>(() => {
    // 旧版分离键只是登录态标记；只读本浏览器当前会话的凭据。
    const key = 'mengine_auth_session_v2';
    const head = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!head?.scoped || !head.sessionId || localStorage.getItem(`${key}:revoked:${head.sessionId}`) !== '0') return null;
    return JSON.parse(localStorage.getItem(`${key}:tokens:${head.sessionId}`) ?? 'null')?.accessToken ?? null;
  });
}

async function login(account?: string, password?: string) {
  const browser = await CdpBrowser.launch();
  browsers.push(browser);
  await browser.loginWebUi(account, password).catch(() => { throw new Error('未出纳点检：浏览器登录失败'); });
  // 夹具与 /auth/me 均使用当前浏览器会话，不另开 API 登录。
  const token = await currentAccessToken(browser);
  if (!token) throw new Error('未出纳点检：没有已登录的会话');
  return { browser, api: new ApiClient({ token }) };
}

type Profile = AuthMePayload & {
  workContext: { workScopeMode: string; currentWorkStoreId: string | null; currentWorkCityId: string | null };
};

async function checkReader(api: ApiClient) {
  const me = apiData('预检只读账号', await api.get<Profile>('/api/v1/auth/me'));
  expect(me.companyId).toBe(DEMO_IDS.companyAlpha);
  expect(me.storeId).toBe(DEMO_IDS.storePudong);
  expect(me.isSuperManager).toBe(false);
  expect(me.authCodes.filter((code) => code.startsWith('finance:')).sort(), '只读财务权限').toEqual([
    'finance:bill:view', 'finance:flow:view',
  ]);
  expect(me.fieldMaskingConfig.viewLeasePrice, '收入金额开关').toBe(false);
  expect(['STORE', 'CITY', 'COMPANY'], '数据范围允许读取他人录入的本店流水').toContain(me.dataRange);
  expect(me.visibleRangePolicy.primaryScopeMode, '排除仅本人相关').toBe('ALL');
  const ctx = me.workContext;
  const coversStore = ctx?.workScopeMode === 'COMPANY' ||
    (ctx?.workScopeMode === 'CITY' && ctx.currentWorkCityId === DEMO_IDS.cityShanghai) ||
    (ctx?.workScopeMode === 'STORE' && ctx.currentWorkStoreId === DEMO_IDS.storePudong);
  expect(coversStore, '当前工作范围包含夹具所在的浦东门店').toBe(true);
}

beforeAll(async () => {
  const account = process.env.POST_DEPLOY_FINANCE_READONLY_ACCOUNT;
  const password = process.env.POST_DEPLOY_FINANCE_READONLY_PASSWORD;
  if (!account || !password) throw new Error('未配置预置的同店财务只读点检账号');
  const restricted = await login(account, password);
  reader = restricted.browser;
  await checkReader(restricted.api);

  const manager = await login();
  admin = manager.browser;
  const api = manager.api;
  const me = apiData('预检夹具超管', await api.get<Profile>('/api/v1/auth/me'));
  expect(me.companyId).toBe(DEMO_IDS.companyAlpha);
  expect(me.isSuperManager).toBe(true);
  apiData('超管会话选定夹具门店', await api.put('/api/v1/auth/work-context', {
    mode: 'STORE', storeId: DEMO_IDS.storePudong,
  }));
  const subjects = (await feeSubjects(api)).filter((subject) => subject.isActive && subject.tradeDirection === 'RECEIVABLE');
  const first = subjects[0];
  const second = subjects.find((subject) => subject.subjectName !== first?.subjectName);
  if (!first || !second) throw new Error('夹具需要两个名称不同的启用应收科目');
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const rental = await createRental(api, '未出纳明细', { start: shiftDay(today, -10), end: shiftDay(today, 19) });
  const lines = [
    { subject: first, amount: '31.25', remark: `${rental.label}甲项31.25元` },
    { subject: second, amount: '12.75', remark: `${rental.label}乙项12.75元` },
  ];
  const bill = apiData('在本轮房间建两项应收账单', await api.post<{ id: string; version: number }>(
    '/api/v1/finance/bills/room-arrears', {
      storeId: DEMO_IDS.storePudong, housingId: rental.housingId, roomId: rental.roomId, tradeDate: today,
      items: lines.map(({ subject, amount, remark }) => ({
        feeSubjectId: subject.id, itemTradeDate: today, amount, remark, costBearingParty: 'TENANT',
      })),
    },
  ));
  const flow = apiData('现金核销 44.00 元', await api.post<{ serialNumber: string }>(`/api/v1/finance/bills/${bill.id}/settle`, {
    paymentMethodCode: 'cash', tradeAmount: '44.00', transactionAt: `${today}T12:00:00Z`,
    evidencePictureUrls: [], version: bill.version,
  }, { headers: { 'Idempotency-Key': `post-deploy-304-${bill.id}` } }));
  expect(flow.serialNumber).toBeTruthy();
  serial = flow.serialNumber;
  items = lines.map(({ subject, amount, remark }) => ({ subject: subject.subjectName, amount, remark }));
});

afterAll(async () => {
  const closed = await Promise.allSettled(browsers.map(async (browser) => {
    try {
      const token = await currentAccessToken(browser);
      if (token) apiData('退出点检会话', await new ApiClient({ token }).post('/api/v1/auth/logout'));
    } finally {
      await browser.close();
    }
  }));
  expect(closed.every(({ status }) => status === 'fulfilled'), '退出全部点检会话并关闭浏览器').toBe(true);
  // run-ui-check.sh 的 EXIT trap 按 createRental 登记的前缀、房源 ID 清理并核验残留。
});

async function visibleColumns(browser: CdpBrowser, labels: string[]) {
  return browser.evaluate((scope: string, labels: string[]) => {
    const table = document.querySelector<HTMLTableElement>(`${scope} table.mw-qft-table`);
    if (!table) throw new Error('页面缺少流水表');
    const headers = Array.from(table.querySelectorAll('thead th'), (th) => th.textContent?.trim());
    const indices = labels.map((label) => {
      const index = headers.indexOf(label);
      if (index === -1) throw new Error(`流水表缺少列：${label}`);
      return index;
    });
    return Array.from(table.tBodies[0].rows, (row) => indices.map((i) => row.cells[i].innerText.trim()));
  }, sheet, labels);
}

it.each(['超管', '同店只读'] as const)('%s 从财务菜单查同一未出纳流水，汇总一笔与两项明细双向切换', async (role) => {
  const visible = role === '超管';
  const browser = visible ? admin : reader;
  await browser.click('nav[aria-label="一级导航"] button[aria-label="财务管理"]');
  await clickText(browser, 'nav[aria-label="财务管理"]', '流水账', 'a');
  await clickText(browser, sheet, '未出纳财务');
  await browser.fill(`${sheet} input[placeholder^="综合查询"]`, serial);
  await clickText(browser, sheet, '搜索');
  const checkSummary = async () => {
    await browser.waitForSelector(`${sheet} input[aria-label="选择流水 ${serial}"]`);
    await browser.waitForText('第 1 页/共 1 条');
    expect(await visibleColumns(browser, ['实收付金额', '出纳'])).toEqual([[`¥${visible ? '44.00' : REDACTED_MONEY}`, '未收入']]);
  };
  await checkSummary();
  await clickText(browser, sheet, '明细');
  await browser.waitForText('分摊核销金额');
  const rows = await visibleColumns(browser, ['流水号', '费用科目', '分摊核销金额', '备注']);
  expect(rows).toHaveLength(2);
  for (const item of items) {
    expect(rows).toContainEqual([
      serial, item.subject, `¥${visible ? item.amount : REDACTED_MONEY}`,
      visible ? item.remark : redactSettlementCommentNumbers(item.remark),
    ]);
  }
  await browser.waitForText('第 1 页/共 1 条');
  await clickText(browser, sheet, '汇总');
  await checkSummary();
});

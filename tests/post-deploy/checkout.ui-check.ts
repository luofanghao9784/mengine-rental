import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { addMoney, subMoney } from '../../packages/domain-rules/src/money.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import type { ApiClient } from '../e2e/lib/api-client.js';
import { WEB_BASE_URL } from '../e2e/lib/env.js';
import {
  clickText, dialog, field, fieldValue, NetworkLog, openContractCheckout, openRoomAction,
  openRoomPage, readText, switchToPudong,
} from './browser.js';
import {
  addFixtureArrears, apiData, createRental, feeSubjects, fixtureApi, NOV_END, NOV_MID,
  settle, shiftDay, type Rental,
} from './fixtures.js';
import type { Call } from './network-match.js';

interface Line {
  key: string;
  feeName: string;
  amount: string;
  manuallyEdited?: boolean;
}

interface Preview {
  netRefundOrCollect: string;
  settlementDirection: string;
  checkoutAuditRequired: boolean;
  unpaidBills: { id: string }[];
  settlement: { refundLines: Line[]; deductLines: Line[] };
}

interface CheckoutBody {
  actualCheckoutDate: string;
  checkoutNature?: string;
  settlementRefundLines: Line[];
  settlementDeductLines: Line[];
  refundAccountName?: string;
  refundBankName?: string;
}

let browser: CdpBrowser;
let network: NetworkLog;
let api: ApiClient;

beforeAll(async () => {
  if (!process.env.POST_DEPLOY_STATE) throw new Error('请通过 scripts/post-deploy/run-ui-check.sh 执行');
  browser = await CdpBrowser.launch();
  await browser.loginWebUi().catch(() => { throw new Error('浏览器演示超管登录失败'); });
  network = await NetworkLog.attach(browser);
  await switchToPudong(browser, network);
  api = await fixtureApi();
});

afterAll(async () => {
  network?.close();
  await browser?.close();
});

const roomDate = `${dialog} input[type="date"]`;
const nextRoomStep = () => clickText(browser, dialog, '下一步：核对退款账户');
const confirmRoom = () => clickText(browser, dialog, '确认退房平账并释放房间');

function previewDate({ query, body }: Pick<Call, 'query' | 'body'>) {
  return query.get('actualCheckoutDate') ?? (body as CheckoutBody | null)?.actualCheckoutDate;
}

interface PreviewMatch {
  method?: 'GET' | 'POST';
  params?: Record<string, string>;
  firstForContract?: boolean;
}

async function preview(
  from: number, rental: Rental, step: string, date: string,
  { method = 'GET', params = {}, firstForContract = false }: PreviewMatch = {},
) {
  const path = `/api/v1/contracts/${rental.contractId}/checkout-preview`;
  const queryParams = Object.entries(params);
  const call = await network.next(from, 'checkout-preview', step, (entry) =>
    entry.method === method && entry.path === path &&
    // 首次打开场景校验首笔试算的日期；其他场景等待本次输入对应的试算。
    (firstForContract || previewDate(entry) === date) &&
    queryParams.every(([key, value]) => entry.query.get(key) === value),
  );
  expect({ method: call.method, path: call.path }, `${step} 试算请求`).toEqual({ method, path });
  const sentDate = previewDate(call);
  expect(sentDate, `${step} 试算日期`).toBe(date);
  expect(call.status, `${step} 试算 HTTP ${call.path}，日期 ${sentDate}`).toBe(200);
  return call;
}

async function submit(from: number, rental: Rental, step: string, date: string, status = 200) {
  const path = `/api/v1/contracts/${rental.contractId}/checkout`;
  const call = await network.next(from, 'checkout', step, (entry) => entry.method === 'POST' && entry.path === path);
  const body = call.body as CheckoutBody;
  expect({ method: call.method, path: call.path, date: body?.actualCheckoutDate }, `${step} 提交合同与日期`).toEqual({
    method: 'POST', path, date,
  });
  expect(call.status, `${step} POST HTTP；提交日期 ${body.actualCheckoutDate}，性质 ${body.checkoutNature ?? '房源页'}`).toBe(status);
  return { call, body };
}

async function roomPreview(from: number, rental: Rental, date: string, step: string, { firstForContract = false } = {}) {
  return preview(from, rental, step, date, { method: 'POST', firstForContract });
}

it('#266 房源页退房：跨房、带入申请及同房 409 均保留正确日期', async () => {
  const utcDay = new Date().toISOString().slice(0, 10);
  const edited = shiftDay(utcDay, -3);
  const applied = shiftDay(utcDay, -2);
  const term = { start: shiftDay(utcDay, -10), end: shiftDay(utcDay, 19) };
  const a = await createRental(api, '266-A', term);
  const b = await createRental(api, '266-B', term);
  apiData('#266 准备 A 的小程序退房申请', await api.post('/api/v1/wechat/checkout-requests', {
    contractId: a.contractId, requestType: 'CHECKOUT', expectedDate: applied, reason: `${a.label}申请`,
  }));
  await openRoomPage(browser);

  let from = network.mark();
  await openRoomAction(browser, a, '退房');
  const d0 = await fieldValue(browser, roomDate);
  expect(d0, '#266.1 A 默认实际退房日').toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(d0, '#266.1 A 默认实际退房日与 D1、申请日不同').not.toBe(edited);
  expect(d0).not.toBe(applied);
  await roomPreview(from, a, d0!, '#266.1 A 首笔试算 D0', { firstForContract: true });
  from = network.mark();
  await browser.fill(roomDate, edited);
  await roomPreview(from, a, edited, '#266.2 A 改 D1 试算');
  await nextRoomStep();
  await clickText(browser, dialog, '上一步');
  expect(await fieldValue(browser, roomDate), '#266.2 A 返回上一步仍为 D1').toBe(edited);
  await clickText(browser, dialog, '取消');

  // 先核对 B 的首次打开；在带入申请后再打开、核对并提交同一间 B。
  from = network.mark();
  await openRoomAction(browser, b, '退房');
  expect(await fieldValue(browser, roomDate), '#266.3 B 默认日不串 A 草稿').toBe(d0);
  await roomPreview(from, b, d0!, '#266.3 B 首笔试算', { firstForContract: true });
  await clickText(browser, dialog, '取消');
  await openRoomAction(browser, a, '退房');
  await browser.waitForText(`小程序退房申请：${applied}`);
  from = network.mark();
  await clickText(browser, dialog, '带入申请信息');
  expect(await fieldValue(browser, roomDate), '#266.5 A 带入申请日').toBe(applied);
  await roomPreview(from, a, applied, '#266.5 A 带入申请后试算');
  await clickText(browser, dialog, '取消');

  from = network.mark();
  await openRoomAction(browser, b, '退房');
  expect(await fieldValue(browser, roomDate), '#266.5 B 不串 A 小程序申请日').toBe(d0);
  await roomPreview(from, b, d0!, '#266.5 B 重开试算仍为 D0', { firstForContract: true });
  await nextRoomStep();
  from = network.mark();
  await confirmRoom();
  await submit(from, b, '#266.3 B 确认提交', d0!);

  from = network.mark();
  await openRoomAction(browser, a, '退房');
  await roomPreview(from, a, d0!, '#266.4 A 重开默认日', { firstForContract: true });
  from = network.mark();
  await browser.fill(roomDate, edited);
  await roomPreview(from, a, edited, '#266.4 A 冲突前试算');
  await nextRoomStep();
  const subject = (await feeSubjects(api)).find((row) => row.tradeDirection === 'RECEIVABLE');
  if (!subject) throw new Error('#266.4 缺少可用于并发入账的应收科目');
  // 另一个经办动作变更真实账单基线，应用服务返回 409；不拦截或伪造响应。
  await addFixtureArrears(api, a, edited, subject);
  from = network.mark();
  await confirmRoom();
  await submit(from, a, '#266.4 A 旧试算提交冲突', edited, 409);
  await roomPreview(from, a, edited, '#266.4 A 409 后自动重试算');
  expect(await fieldValue(browser, roomDate), '#266.4 A 409 回到试算后仍为 D1').toBe(edited);
  await nextRoomStep();
  from = network.mark();
  await confirmRoom();
  await submit(from, a, '#266.4 A 再次提交仍为 D1', edited);
});

const quantity = '预存电量剩余（度）';
const unitPrice = '电价（元/度）';
const penalty = '违约盈利（元）';
const electricKeys = ['prepaidElectricityQuantity', 'prepaidElectricityUnitPrice', 'prepaidElectricity'];
const contractDate = () => field(browser, dialog, '实际退房时间（必填）');

async function screenshot(name: string) {
  const dir = process.env.POST_DEPLOY_SCREENSHOT_DIR;
  if (!dir) return;
  const clip = await browser.evaluate((scope) => {
    const rect = document.querySelector(scope)?.getBoundingClientRect();
    return rect && { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 };
  }, dialog);
  if (!clip) throw new Error(`#234 ${name} 截图：未找到退房弹窗`);
  const { data } = await browser.send<{ data: string }>('Page.captureScreenshot', { format: 'png', clip });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${name}.png`), Buffer.from(data, 'base64'));
}

async function visibleLines() {
  return browser.evaluate((scope) => Array.from(
    document.querySelectorAll<HTMLButtonElement>(`${scope} button[aria-label^="删除结算行："]`),
  ).filter((button) => button.getClientRects().length).map((button) => ({
    name: button.getAttribute('aria-label')?.slice('删除结算行：'.length),
    amount: button.parentElement?.querySelector('input')?.value,
  })), dialog);
}

function assertNoFields(keys: string[], forbidden: string[], step: string) {
  expect(keys.filter((key) => forbidden.includes(key)), `${step} 不应有隐藏字段；实际字段 ${keys.join(', ')}`).toEqual([]);
}

function netRefund(body: CheckoutBody) {
  const total = (lines: Line[]) => lines.reduce((sum, { amount }) => addMoney(sum, amount), '0.00');
  return subMoney(total(body.settlementRefundLines), total(body.settlementDeductLines));
}

async function contractPreview(from: number, rental: Rental, step: string, expected: Record<string, string> = {}, date = NOV_END) {
  const params = { checkoutNature: 'NORMAL', ...expected };
  const call = await preview(from, rental, step, date, { params });
  const actual = Object.fromEntries(Object.keys(params).map((key) => [key, call.query.get(key)]));
  expect(actual, `${step} 试算参数`).toEqual(params);
  return call;
}

it('#234 合同退房：隐藏电费、违约金和过期系统行不参与结算', async () => {
  const term = { start: '2026-11-01', end: NOV_END, coupon: true };
  const a = await createRental(api, '234-A', term);
  const b = await createRental(api, '234-B', term);
  await browser.goto(`${WEB_BASE_URL}/contracts`);
  await openContractCheckout(browser, a, network);
  let from = network.mark();
  await browser.fill(await contractDate(), NOV_END);
  await contractPreview(from, a, '#234.1 A 选 11-30');
  from = network.mark();
  await browser.fill(await field(browser, dialog, unitPrice), '0.60');
  await browser.fill(await field(browser, dialog, quantity), '20');
  await contractPreview(from, a, '#234.1 A 电费试算', {
    prepaidElectricityQuantity: '20.00', prepaidElectricityUnitPrice: '0.60',
  });
  await browser.waitForText('应退给租客22.00元');
  expect(await visibleLines(), '#234.1 A 预存电费行').toContainEqual({ name: '预存电费', amount: '12.00' });
  await screenshot('234-A-预存电费');
  from = network.mark();
  await clickText(browser, dialog, '关闭');
  await openContractCheckout(browser, b, network);
  const firstB = await preview(from, b, '#234.2 关闭 A 后 B 首笔试算', new Date().toISOString().slice(0, 10), {
    firstForContract: true,
  });
  assertNoFields([...firstB.query.keys()], electricKeys, '#234.2 B 首笔试算');
  expect(network.submissionsSince(from), '#234.1 A 关闭且未提交').toEqual([]);

  from = network.mark();
  await browser.fill(await contractDate(), NOV_END);
  let call = await contractPreview(from, b, '#234.2 B 不填电量');
  assertNoFields([...call.query.keys()], electricKeys, '#234.2 B 不填电量的试算查询串');
  const plain = await network.data<Preview>(call);
  expect(plain.settlementDirection, '#234.2 B 应付方向').toBe('PAY_TO_COUNTERPARTY');
  await browser.waitForText('应退给租客10.00元');
  expect(await fieldValue(browser, await field(browser, dialog, quantity)), '#234.2 B 电量为空').toBe('');
  expect(await fieldValue(browser, await field(browser, dialog, unitPrice)), '#234.2 B 电价显示默认值').toBe('0.60');
  expect(await visibleLines(), '#234.2 B 无电费行').not.toEqual(expect.arrayContaining([expect.objectContaining({ name: '预存电费' })]));
  expect((await visibleLines()).map(({ amount }) => amount), '#234.2 B 无 12.00').not.toContain('12.00');
  await screenshot('234-B-不填电量');

  from = network.mark();
  await clickText(browser, dialog, '违约退房');
  await contractPreview(from, b, '#234.3 B 选违约', { checkoutNature: 'BREACH' });
  from = network.mark();
  await browser.fill(await field(browser, dialog, penalty), '20.00');
  await contractPreview(from, b, '#234.3 B 违约金试算', { checkoutNature: 'BREACH', penaltyAmount: '20.00' });
  await browser.waitForText('10.00元（租客还需补交）');
  expect(await visibleLines(), '#234.3 B 违约金行').toContainEqual({ name: '违约金', amount: '20.00' });
  await screenshot('234-B-违约');

  // 使用同账期的另外两天，让切换后的试算必有新请求（同一参数会命中客户端缓存）。
  for (const [button, nature, date] of [
    ['正常退房', 'NORMAL', '2026-11-29'], ['没有签成', 'NO_DEAL', '2026-11-28'],
  ] as const) {
    if (nature === 'NO_DEAL') {
      await clickText(browser, dialog, '违约退房');
      await browser.fill(await field(browser, dialog, penalty), '20.00');
    }
    from = network.mark();
    await browser.fill(await contractDate(), date);
    await contractPreview(from, b, `#234.3 B 违约试算 ${date}`, { checkoutNature: 'BREACH', penaltyAmount: '20.00' }, date);
    await browser.waitForText('10.00元（租客还需补交）');
    from = network.mark();
    await clickText(browser, dialog, button);
    call = await contractPreview(from, b, `#234.3 B 改回${button}`, { checkoutNature: nature }, date);
    assertNoFields([...call.query.keys()], ['penaltyAmount'], `#234.3 ${button}试算`);
    expect(await readText(browser, dialog), `#234.3 ${button}隐藏违约金输入`).not.toContain(penalty);
    expect(await visibleLines(), `#234.3 ${button}无违约金行`).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: '违约金' })]));
    expect((await visibleLines()).map(({ amount }) => amount), `#234.3 ${button}无 20.00`).not.toContain('20.00');
    if (nature === 'NORMAL') await browser.waitForText('应退给租客10.00元');
    await screenshot(`234-B-${button}`);
  }

  await clickText(browser, dialog, '正常退房');
  await browser.fill(await contractDate(), NOV_END);
  const next = '下一步：填写退款银行卡';
  from = network.mark();
  const action = await clickText(browser, dialog, [next, '确定', '提交退房审批']);
  if (action === next) {
    await browser.fill(await field(browser, dialog, '收款人户名'), b.label);
    expect(await fieldValue(browser, await field(browser, dialog, '开户银行')), '#234.4 B 开户行默认值').toBe('中国工商银行');
    await clickText(browser, dialog, ['确认退房平账并释放房源', '提交退房审批']);
  }
  const { body } = await submit(from, b, '#234.4 B 确认提交', NOV_END);
  expect(body.checkoutNature, '#234.4 B POST 正常退房').toBe('NORMAL');
  if (action === next) expect(body.refundAccountName, '#234.4 B POST 所填退款户名').toBe(b.label);
  assertNoFields(Object.keys(body), [...electricKeys, 'penaltyAmount'], '#234.4 B POST');
  const sent = [...body.settlementRefundLines, ...body.settlementDeductLines];
  expect(sent.map(({ amount }) => amount), '#234.4 B POST 结算行金额').not.toContain('12.00');
  expect(sent.map(({ amount }) => amount), '#234.4 B POST 结算行金额').not.toContain('20.00');
  expect(sent.map(({ key }) => key), '#234.4 B POST 结算行科目').not.toContain('prepaid_electricity');
  expect(sent.map(({ key }) => key), '#234.4 B POST 结算行科目').not.toContain('penalty');
  expect(netRefund(body), '#234.4 B POST 结算净额（正数应退）').toBe('10.00');

  // 另造一条仅在 11-30 适用的欠款系统行：先付清 A 的 90 元租金，再追加 11-25 欠费。
  await settle(api, a.rent, '90.00', NOV_END);
  const subject = (await feeSubjects(api)).find((row) => row.tradeDirection === 'RECEIVABLE');
  if (!subject) throw new Error('#234.5 缺少应收科目');
  await addFixtureArrears(api, a, '2026-11-25', subject);
  await browser.goto(`${WEB_BASE_URL}/contracts`);
  await openContractCheckout(browser, a, network);
  from = network.mark();
  await browser.fill(await contractDate(), NOV_END);
  await contractPreview(from, a, '#234.5 A 11-30 试算');
  const debt = `${dialog} div:has(> button[aria-label="删除结算行：欠款"]) > input`;
  await browser.waitForSelector(debt);
  expect(await fieldValue(browser, debt), '#234.5 A 待修改的系统欠款').toBe('31.00');
  await browser.fill(debt, '37.00');
  expect(await visibleLines(), '#234.5 A 手改系统行').toContainEqual({ name: '欠款', amount: '37.00' });
  await screenshot('234-A-过期行手改');
  from = network.mark();
  await browser.fill(await contractDate(), NOV_MID);
  call = await preview(from, a, '#234.5 A 改到 11-15', NOV_MID);
  const early = await network.data<Preview>(call);
  // 实收押金 100.00 + 剩余房租 90.00 × 15/30；11-25 的欠费不计入。
  const expectedEarlyRefund = '145.00';
  expect(early.settlement.deductLines.map(({ key }) => key), '#234.5 新试算已无欠款系统行').not.toContain('unpaid_debt');
  expect(early.netRefundOrCollect, '#234.5 A 新试算净额（正数应退）').toBe(expectedEarlyRefund);
  await browser.waitForText(`应退给租客${expectedEarlyRefund}元`);
  const earlyTotal = `退房结算合计 ⓘ：-${expectedEarlyRefund}元（应退给租客${expectedEarlyRefund}元）`;
  expect(await readText(browser, dialog), '#234.5 A 页面金额和方向').toContain(earlyTotal);
  expect(early.settlementDirection, '#234.5 A 新试算应付方向').toBe('PAY_TO_COUNTERPARTY');
  expect(await visibleLines(), '#234.5 A 页面丢弃过期欠款行').not.toEqual(expect.arrayContaining([expect.objectContaining({ name: '欠款' })]));
  await screenshot('234-A-改日期后');

  // 再回到旧日期时行可以恢复，但原先的手改不能恢复。
  await browser.fill(await contractDate(), NOV_END);
  await browser.waitForSelector(debt);
  expect(await fieldValue(browser, debt), '#234.5 A 旧日期重现系统默认值，不恢复手改').toBe('31.00');
  await browser.fill(await contractDate(), NOV_MID);
  await browser.waitForText(earlyTotal);
  from = network.mark();
  await clickText(browser, dialog, early.checkoutAuditRequired ? '提交退房审批' : '确定');
  const { body: earlyBody } = await submit(from, a, '#234.5 A 新日期提交', NOV_MID);
  const lines = (items: Line[]) => items.map(({ key, amount }) => ({ key, amount }));
  expect(lines(earlyBody.settlementDeductLines), '#234.5 A POST 扣项，无过期手改').toEqual(lines(early.settlement.deductLines));
  expect(lines(earlyBody.settlementRefundLines), '#234.5 A POST 退项').toEqual(lines(early.settlement.refundLines));
  expect(netRefund(earlyBody), '#234.5 A POST 净额（正数应退）').toBe(expectedEarlyRefund);
});

it('#269 / #276 添加欠费：上海发生日、应收科目及退房计入边界', async () => {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const yesterday = shiftDay(today, -1);
  const rental = await createRental(api, '269', { start: shiftDay(today, -10), end: shiftDay(today, 19) });
  await settle(api, rental.rent, '100.00', today);
  const subjects = await feeSubjects(api);
  const receivable = subjects.filter((subject) => subject.isActive && subject.tradeDirection !== 'PAYABLE');
  const payable = subjects.filter((subject) => subject.isActive && subject.tradeDirection === 'PAYABLE');
  expect(payable.length, '#269.3 测试环境有仅应付科目，排除断言有效').toBeGreaterThan(0);
  await openRoomPage(browser);
  await openRoomAction(browser, rental, '添加欠费');
  expect(await fieldValue(browser, '#room-arrears-trade-date'), '#269.2 默认发生日是上海当天').toBe(today);

  const selector = '#room-arrears-fee-subject';
  await browser.waitForSelector(`${selector}:not(:disabled)`);
  const options = await browser.evaluate((sel) => Array.from(
    document.querySelectorAll<HTMLOptionElement>(`${sel} option:not(:disabled)`),
    (option) => ({ id: option.value, title: option.text }),
  ), selector);
  expect(await fieldValue(browser, selector), '#269.3 未预选科目').toBe('');
  expect(options, '#269.3 可选科目数').toHaveLength(receivable.length);
  expect(options, '#269.3 可选科目为全部启用应收/通用科目，不含仅应付').toEqual(expect.arrayContaining(
    receivable.map((subject) => ({ id: subject.id, title: subject.subjectName })),
  ));
  const selected = options.slice(1).find(({ title }) => title === '其他费用') ?? options[1];
  if (!selected) throw new Error('#269.3 期望至少两个可选应收科目');
  await browser.evaluate((sel, id) => {
    const select = document.querySelector<HTMLSelectElement>(sel)!;
    select.value = id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, selector, selected.id);
  await browser.fill('input[placeholder="例如 200 或 200.50"]', '50.00');
  await browser.fill(await field(browser, 'form:has(#room-arrears-trade-date)', '摘要备注'), `${rental.label}欠费点检`);
  let from = network.mark();
  await clickText(browser, 'form:has(#room-arrears-trade-date)', '确认入账');
  const created = await network.next(from, 'room-arrears', '#269.3 确认入账', ({ method }) => method === 'POST');
  expect(created.method, '#269.3 入账方法').toBe('POST');
  expect(created.status, '#269.3 入账 HTTP').toBe(201);
  expect(created.body, '#269.3 入账请求日期、科目与金额').toMatchObject({
    roomId: rental.roomId, tradeDate: today,
    items: [{ feeSubjectId: selected.id, itemTradeDate: today, amount: '50.00' }],
  });
  const bill = await network.data<{
    id: string; billCode: string; tradeDate: string;
    items: { feeSubjectId: string; itemTradeDate: string }[];
  }>(created);
  expect(bill, '#269.4 持久化账单及明细日期、科目').toMatchObject({
    tradeDate: today, items: [{ feeSubjectId: selected.id, itemTradeDate: today }],
  });

  await browser.goto(`${WEB_BASE_URL}/finance?tab=bills`);
  await browser.fill('input[placeholder="综合查询：物业地址/门牌号/房源编号/收付款人"]', rental.houseCode);
  await clickText(browser, `tr:has(button[aria-label="账单更多操作 ${bill.billCode}"])`, '查看');
  await browser.waitForText(bill.billCode);
  expect(await readText(browser, 'section[aria-label="基本信息"]'), '#269.4 可见账单日期').toContain(`应收款日：${today}`);
  const rows = await browser.evaluate(() => Array.from(
    document.querySelectorAll<HTMLTableRowElement>('section[aria-label="明细"] tbody tr'),
    (row) => Array.from(row.cells, (cell) => cell.innerText.trim()),
  ));
  expect(rows, '#269.4 可见账单明细独立科目列、金额列与日期列').toEqual([[
    selected.title, '¥50.00', expect.any(String), `应收款日【${today}】`, expect.any(String),
  ]]);

  await openRoomPage(browser);
  from = network.mark();
  await openRoomAction(browser, rental, '退房');
  const defaultDay = (await fieldValue(browser, roomDate))!;
  const initial = await roomPreview(from, rental, defaultDay, '#269.5 首次打开试算', { firstForContract: true });
  for (const [date, amount, includes] of [[yesterday, '0.00', false], [today, '50.00', true]] as const) {
    const step = `#269.5 / #276 实际退房日 ${date}：欠费应计入 ${amount}`;
    let call = initial;
    if (await fieldValue(browser, roomDate) !== date) {
      from = network.mark();
      await browser.fill(roomDate, date);
      call = await roomPreview(from, rental, date, step);
    }
    const trial = await network.data<Preview>(call);
    expect(trial.unpaidBills.some(({ id }) => id === bill.id), `${step}，账单 ${bill.id}`).toBe(includes);
    await browser.waitForSelector(`${dialog} button.mw-btn-primary:not(:disabled)`);
    expect(await readText(browser, dialog), `${step}，试算页面`).toContain(`未结账单 (${includes ? 1 : 0} 笔)\n-¥${amount}`);
  }
  await clickText(browser, dialog, '取消');
});

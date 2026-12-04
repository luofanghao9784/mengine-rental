import { afterAll, beforeAll, expect, it } from 'vitest';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import type { ApiClient } from '../e2e/lib/api-client.js';
import { WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, field, fieldValue, NetworkLog, openContractAction, readText, selectMwOption, switchToPudong } from './browser.js';
import {
  apiData, cashSettleOpenBill, checkoutAndPay, checkNoRefundableDeposit, contractBills, createRental, createVacantHousing,
  exchangeRequest, exchangedRental, fixtureApi, openFinanceBill, receiptSnapshot, settle, shanghaiToday, shiftDay, type ExchangeChild,
} from './fixtures.js';
import { billQuery } from './network-match.js';

const modal = '[data-testid="tenant-room-exchange-modal"]';
const detail = '[role="dialog"][aria-label="查看详情"]';
const search = 'input[placeholder="综合查询：物业地址/门牌号/房源编号/收付款人"]';
const billTable = 'table:has(input[aria-label="全选待核销账单"])';
const term = { start: '2026-11-01', end: '2026-11-30' };
let browser: CdpBrowser;
let network: NetworkLog;
let api: ApiClient;

beforeAll(async () => {
  if (!process.env.POST_DEPLOY_STATE) throw new Error('请通过 scripts/post-deploy/run-ui-check.sh 执行');
  browser = await CdpBrowser.launch();
  await browser.loginWebUi().catch(() => { throw new Error('换房点检登录失败'); });
  network = await NetworkLog.attach(browser);
  await switchToPudong(browser, network);
  api = await fixtureApi();
});
afterAll(async () => {
  network?.close();
  await browser?.close();
});

async function roomState(id: string) {
  const room = apiData('读房源编号、房态和版本', await api.get<{ houseCode: string; leaseState: string; version: number }>(`/api/v1/rooms/${id}`));
  expect(room.version).toBeGreaterThan(0);
  return { houseCode: room.houseCode, leaseState: room.leaseState, version: room.version };
}

async function openBill(code: string) {
  await browser.goto(`${WEB_BASE_URL}/finance?tab=bills`);
  await clickText(browser, 'main', '全部');
  const cursor = network.mark();
  await browser.fill(search, code);
  const list = await network.next(cursor, 'bills', '全部账单按完整单号查询', billQuery(code, null));
  expect([list.status, list.query.get('keyword'), list.query.get('quickFilter')]).toEqual([200, code, null]);
  expect((await network.data<{ billCode: string }[]>(list)).map((bill) => bill.billCode)).toEqual([code]);
  await clickText(browser, `${billTable} tbody tr:only-child`, '查看');
  const info = await readText(browser, `${detail} section[aria-label="基本信息"]`);
  expect(info).toContain(`账单编号：${code}`);
  const rows = await browser.evaluate((sel) => Array.from(
    document.querySelectorAll<HTMLTableRowElement>(`${sel} section[aria-label="明细"] tbody tr`),
    (row) => Array.from(row.cells).slice(0, 3).map((cell) => cell.innerText.trim()),
  ), detail);
  return { info, rows };
}

it.each([false, true])('账期首日换房重签，旧租已部分核销：%s', async (paid) => {
  expect(term.start <= shanghaiToday(), '原账期首日不得晚于上海今天').toBe(true);
  const name = paid ? '313-B' : '313-A';
  const source = await createRental(api, `${name}-原`, term);
  const target = await createVacantHousing(api, `${name}-新`, term);
  const rooms = () => Promise.all([roomState(source.roomId), roomState(target.roomId)]);
  const bill = apiData('确认原单起日及身份', await api.get<{ billPeriodStart: string; contractId: string }>(
    `/api/v1/finance/bills/${source.rent.id}`));
  expect(bill).toMatchObject({ billPeriodStart: term.start, contractId: source.contractId });
  if (paid) await settle(api, source.rent, '30.00', term.start);
  const before = await rooms();
  expect(before.map((r) => r.leaseState)).toEqual(['LEASED', 'VACANT']);
  const roomCode = before[1].houseCode;

  await browser.goto(`${WEB_BASE_URL}/contracts`);
  await openContractAction(browser, source, '换房', network);
  const choose = 'button[aria-label="选择新房间"]';
  const optionText = await selectMwOption(browser, modal, { selector: choose }, { value: target.roomId });
  expect(optionText.split(' · ')[0]).toBe(roomCode);
  expect(await fieldValue(browser, `${modal} :has(> button[aria-label="选择新房间"]) > input`)).toBe(target.roomId);
  expect((await readText(browser, `${modal} ${choose}`))?.split(' · ')[0]).toBe(roomCode);
  for (const [label, value] of [['退房时间*', bill.billPeriodStart], ['新月租', '3600'], ['新押金', '200'], ['换房服务费 (元)', '50']]) {
    await browser.fill(await field(browser, modal, label), value);
  }
  const from = network.mark();
  await clickText(browser, modal, '保存');
  const exchangePath = `/api/v1/contracts/${source.contractId}/exchange`;
  const call = await network.next(from, 'exchange', '按原账期首日换房',
    ({ method, path }) => method === 'POST' && path === exchangePath);
  expect([call.method, call.path]).toEqual(['POST', exchangePath]);
  expect(call.body).toMatchObject({ targetRoomId: target.roomId, exchangeDate: term.start });
  expect(call.status).toBe(paid ? 409 : 200);
  if (paid) {
    await browser.waitForText(source.rent.billCode);
    expect(await readText(browser, modal)).toContain(source.rent.billCode);
    expect(await rooms()).toEqual(before);
    const original = await openBill(source.rent.billCode);
    expect(original.info).toContain('收付状态：部分结清');
    expect(original.info).toContain('待平账金额：+¥70.00');
    expect(original.rows).toEqual([['房租', '¥100.00', '(实收30.00 待收70.00)']]);
    return;
  }

  await browser.waitForText(`合同 ${source.contractNo} 已完成换房重签`);
  const child = await network.data<ExchangeChild>(call);
  const old = await openBill(source.rent.billCode);
  expect(old.info).toContain('收付状态：已作废');
  expect(old.info).toContain('应收金额：+¥100.00');
  expect(old.info).toContain('已收金额：+¥0.00');
  expect(old.info).toContain('待平账金额：+¥0.00');
  expect(old.rows).toEqual([['房租', '¥100.00', '(实收0.00 待收0.00)']]);
  await browser.click(`${detail} [aria-label="关闭详情弹窗"]`);
  const cursor = network.mark();
  await clickText(browser, 'main', '待收');
  const list = await network.next(cursor, 'bills', '待收按原账单号查询', billQuery(source.rent.billCode, 'PENDING_RECV'));
  expect([list.status, list.query.get('keyword'), list.query.get('quickFilter')]).toEqual([200, source.rent.billCode, 'PENDING_RECV']);
  expect(await network.data(list)).toEqual([]);
  await browser.waitForText('当前筛选条件下暂无账单记录');
  expect(await browser.evaluate((table) => document.querySelectorAll(`${table} tbody tr:has(input[type="checkbox"])`).length, billTable)).toBe(0);
  const bills = apiData('找到新约首单', await api.get<{ contractId: string; billCode: string; billPeriodStart: string }[]>(
    '/api/v1/finance/bills', { query: { keyword: target.houseCode, tradeDirection: 'RECEIVABLE', sourceType: 'CONTRACT_CYCLE' } }));
  const first = bills.filter((b) => b.contractId === child.id && b.billPeriodStart === term.start);
  expect(first).toHaveLength(1);
  const fresh = await openBill(first[0].billCode);
  expect(fresh.info).toContain(`账单周期：${term.start} ~ ${term.end}`);
  expect(fresh.info).toContain('应收金额：+¥3850.00');
  expect(fresh.info).toContain('待平账金额：+¥3850.00');
  expect(fresh.rows.sort()).toEqual([
    ['房租', '¥3600.00', '(实收0.00 待收3600.00)'], ['押金', '¥200.00', '(实收0.00 待收200.00)'],
    ['租客服务费', '¥50.00', '(实收0.00 待收50.00)'],
  ].sort());

  const ui = { browser, network, api };
  const b = await exchangedRental(api, source, target, term.start, child);
  expect(b.rent.billCode).toBe(first[0].billCode);
  await cashSettleOpenBill(browser, b.rent.billCode, '3850.00', '3850.00');
  const collected = await openFinanceBill(ui, b.rent, 'RECEIVABLE', '3850.00', '3850.00', '0.00');
  const deposit = collected.items.filter(item => item.level2Code === 'deposit');
  expect(deposit).toMatchObject([{ amount: '200.00', realAmount: '200.00' }]);
  expect(collected.flows.filter(f => f.billItemId === deposit[0].id)).toMatchObject([{
    allocatedAmount: '200.00', tradeDirection: 'RECEIVABLE', paymentMethodCode: 'cash', isReversed: false,
  }]);
  const receipts = await receiptSnapshot(api, b);
  const third = await createVacantHousing(api, '313-A-第三间', term);
  const mid = shiftDay(term.start, 14);
  const next = await exchangeRequest(ui, b, third, mid, '200.00');
  expect(next.status).toBe(200);
  const c = await exchangedRental(api, b, third, mid, await network.data<ExchangeChild>(next));
  const cycles = (await contractBills(api, c)).filter(bill => bill.sourceType === 'CONTRACT_CYCLE');
  expect(cycles.map(bill => bill.id)).toEqual([c.rent.id]);
  const zero = await openFinanceBill(ui, c.rent, 'RECEIVABLE', '0.00', '0.00', '0.00');
  expect(zero.items.map(item => item.level2Code)).toEqual(['rent']);
  const date = shiftDay(mid, 1);
  await checkNoRefundableDeposit(api, b, date);
  await checkoutAndPay(ui, c, date, '200.00', '0.00', '200.00');
  expect(await receiptSnapshot(api, b)).toEqual(receipts);
});

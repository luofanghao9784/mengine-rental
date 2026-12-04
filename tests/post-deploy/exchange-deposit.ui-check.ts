import { afterAll, beforeAll, expect, it } from 'vitest';
import { addPlanIntervalMonths } from '../../packages/domain-rules/src/income-plan.js';
import { subMoney } from '../../packages/domain-rules/src/money.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { WEB_BASE_URL } from '../e2e/lib/env.js';
import { clickText, field, NetworkLog, readText, switchToPudong } from './browser.js';
import {
  apiData, billDetail, cashSettleOpenBill, checkCheckoutPreview, checkoutAndPay, checkNoRefundableDeposit, contractBills,
  createRental, createVacantHousing, exchangeRequest, exchangedRental, fixtureApi, openFinanceBill,
  receiptSnapshot, settle, shiftDay, shanghaiToday, type CheckPage, type ExchangeChild, type Rental,
} from './fixtures.js';

let browser: CdpBrowser;
let network: NetworkLog;
let ui: CheckPage;
const review = '押金无法承接，请转财务复核';

beforeAll(async () => {
  if (!process.env.POST_DEPLOY_STATE) throw new Error('请通过 scripts/post-deploy/run-ui-check.sh 执行');
  browser = await CdpBrowser.launch();
  await browser.loginWebUi().catch(() => { throw new Error('换房押金点检登录失败'); });
  network = await NetworkLog.attach(browser);
  await switchToPudong(browser, network);
  ui = { browser, network, api: await fixtureApi() };
});

afterAll(async () => {
  network?.close();
  await browser?.close();
});

async function prepare(name: string, deposit = '3000.00', paid = deposit) {
  // 上一个完整的上海自然月：原约恰好一期 100 元，换房和退房都已到期。
  const end = shiftDay(`${shanghaiToday().slice(0, 7)}-01`, -1);
  const start = `${end.slice(0, 7)}-01`;
  const exchangeDate = shiftDay(start, 9);
  const checkoutDate = shiftDay(exchangeDate, 1);
  const rooms = await prepareRooms(name, { start, end }, deposit, paid);
  return { ...rooms, exchangeDate, checkoutDate };
}

async function prepareRooms(name: string, term: { start: string; end: string; limitMonth?: number }, deposit: string, paid = deposit) {
  const source = await createRental(ui.api, `${name}-原`, { ...term, depositMoney: deposit });
  const target = await createVacantHousing(ui.api, `${name}-新`, term);
  const independent = (await contractBills(ui.api, source)).filter(b => b.billTerm === '押金');
  expect(independent).toHaveLength(1);
  const [bill] = independent;
  expect(bill).toMatchObject({ sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE', debtAmount: deposit });
  await settle(ui.api, bill, paid, term.start);
  await settle(ui.api, source.rent, '100.00', term.start);
  const detail = await openFinanceBill(ui, bill, 'RECEIVABLE', deposit, paid, subMoney(deposit, paid));
  expect(detail.items).toMatchObject([{ level2Code: 'deposit', amount: deposit, realAmount: paid }]);
  expect(detail.flows).toMatchObject([{
    billItemId: detail.items[0].id, allocatedAmount: paid, tradeDirection: 'RECEIVABLE', paymentMethodCode: 'cash', isReversed: false,
  }]);
  expect(await billDetail(ui.api, source.rent.id)).toMatchObject({
    contractId: source.contractId, receivableAmount: '100.00', realAmount: '100.00', debtAmount: '0.00',
  });
  return { source, target, depositBill: detail };
}

async function exchange(pair: Awaited<ReturnType<typeof prepare>>, deposit: string) {
  const { source, target, exchangeDate } = pair;
  const call = await exchangeRequest(ui, source, target, exchangeDate, deposit);
  expect(call.status).toBe(200);
  return exchangedRental(ui.api, source, target, exchangeDate, await network.data<ExchangeChild>(call));
}

it('等额重签：旧约不退款，新约只开一张结算单、实付 3000.00', async () => {
  const pair = await prepare('321-等额');
  const oldReceipts = await receiptSnapshot(ui.api, pair.source);
  const b = await exchange(pair, '3000.00');
  const newReceipts = await receiptSnapshot(ui.api, b);
  expect(newReceipts).toEqual([{ billId: b.rent.id, flows: [] }]);
  const zero = await openFinanceBill(ui, b.rent, 'RECEIVABLE', '0.00', '0.00', '0.00');
  expect(zero.items.map(i => i.level2Code)).toEqual(['rent']);
  await checkNoRefundableDeposit(ui.api, pair.source, pair.checkoutDate);
  await checkoutAndPay(ui, b, pair.checkoutDate, '3000.00', '0.00', '3000.00');
  const oldBills = await contractBills(ui.api, pair.source);
  expect(oldBills.filter(bill => bill.tradeDirection === 'PAYABLE' || bill.sourceType === 'CHECKOUT_SETTLEMENT')).toEqual([]);
  expect(await receiptSnapshot(ui.api, pair.source)).toEqual(oldReceipts);
  expect(await receiptSnapshot(ui.api, b)).toEqual(newReceipts);
});

it.each([
  ['0.00', '3000.00', '500.00', '2500.00'],
  ['200.00', '3200.00', '300.00', '2900.00'],
  ['500.00', '3500.00', '0.00', '3500.00'],
])('升押补差 500.00 已到期，现金补收 %s 后按净应付退房', async (paid, held, debt, net) => {
  const pair = await prepare(`321-补${paid.split('.')[0]}`);
  const b = await exchange(pair, '3500.00');
  const initial = await openFinanceBill(ui, b.rent, 'RECEIVABLE', '500.00', '0.00', '500.00');
  expect(initial.tradeDate).toBe(pair.exchangeDate);
  const deposit = initial.items.filter(i => i.level2Code === 'deposit');
  expect(deposit).toMatchObject([{ amount: '500.00', realAmount: '0.00' }]);
  if (paid !== '0.00') {
    await cashSettleOpenBill(browser, b.rent.billCode, '500.00', paid);
    await openFinanceBill(ui, b.rent, 'RECEIVABLE', '500.00', paid, debt);
  }
  const before = await billDetail(ui.api, b.rent.id);
  expect(before.items.find(i => i.id === deposit[0].id)?.realAmount).toBe(paid);
  expect(before.flows).toMatchObject(paid === '0.00' ? [] : [{
    billItemId: deposit[0].id, allocatedAmount: paid, paymentMethodCode: 'cash', tradeDirection: 'RECEIVABLE',
  }]);
  await checkoutAndPay(ui, b, pair.checkoutDate, held, debt, net);
  const after = await billDetail(ui.api, b.rent.id);
  expect(after.debtAmount).toBe('0.00');
  expect(after.flows).toEqual(before.flows);
});

it('升押换房、起租前退房（新约带正租金）：直接确认后原单只付 3000.00', async () => {
  const today = shanghaiToday();
  const tomorrow = shiftDay(today, 1);
  const start = `${today.slice(0, 7)}-01`;
  // 原约覆盖本月和下月，哪怕明天是下月一号，新约首期也有完整一个月。
  const end = shiftDay(addPlanIntervalMonths(start, 2), -1);
  const { source, target, depositBill } = await prepareRooms('406-正租金', { start, end, limitMonth: 2 }, '3000.00');
  const call = await exchangeRequest(ui, source, target, tomorrow, '3500.00', { tomorrow: true, newRentPrice: '3600.00' });
  expect(call.status).toBe(200);
  const child = await network.data<ExchangeChild>(call);
  expect(child).toMatchObject({ displayStatus: '将搬入' });
  const b = await exchangedRental(ui.api, source, target, tomorrow, child);
  const first = await openFinanceBill(ui, b.rent, 'RECEIVABLE', '4100.00', '0.00', '4100.00');
  expect(first.items.map(i => [i.level2Code, i.amount, i.realAmount]).sort()).toEqual([
    ['deposit', '500.00', '0.00'], ['rent', '3600.00', '0.00'],
  ]);
  expect(first.flows).toEqual([]);

  await checkoutAndPay(ui, b, today, '3000.00', '0.00', '3000.00', { nature: 'NO_DEAL', directOnly: true });
  expect(await billDetail(ui.api, first.id)).toMatchObject({ billStatus: 'CANCELLED', realAmount: '0.00', flows: [] });
  const flows = await ui.api.get('/api/v1/finance/flows', { query: { keyword: b.houseCode } });
  expect(apiData('按新房号核对全部收支流水', flows)).toMatchObject([{
    sourceType: 'CHECKOUT_SETTLEMENT', tradeDirection: 'PAYABLE', tradeAmount: '3000.00', isReversed: false,
  }]);
  expect(flows.meta?.pagination?.total).toBe(1);
  expect((await billDetail(ui.api, depositBill.id)).flows).toEqual(depositBill.flows);
});

// 只取本轮房号下的合同，包含已关合同，不能用“当前有效合同数”代替无新约。
async function roomContracts(houseCode: string) {
  const rows = apiData('按夹具房号查租客合同', await ui.api.get<{ id: string; contractStatus: string; version: number }[]>(
    '/api/v1/contracts', { query: { rentType: 'TENANT_RECEIVABLE', keyword: houseCode } }));
  return rows.map(({ id, contractStatus, version }) => ({ id, contractStatus, version }));
}

async function roomState(roomId: string) {
  const { leaseState, version } = apiData('读取夹具房态', await ui.api.get<{ leaseState: string; version: number }>(`/api/v1/rooms/${roomId}`));
  return { leaseState, version };
}

async function renew(b: Rental) {
  await browser.goto(`${WEB_BASE_URL}/contracts`);
  const list = '[data-tenant-contract-list]';
  await browser.fill(`${list} input[aria-label="综合查询"]`, b.contractNo);
  await clickText(browser, list, '搜索');
  const row = `${list} tbody tr:only-child:has(a[href$="openQftRoomId=${b.roomId}"])`;
  await clickText(browser, row, '更多');
  await clickText(browser, '[data-row-menu]', '续约');
  await browser.waitForText('租客续约');
  await browser.fill(await field(browser, 'body', '出房价格（元/月）*'), '100.00');
  await clickText(browser, 'body', '核对账单');
  await clickText(browser, 'body', '确认无误并提交签约');
  const hint = 'div:has(> h4):has(> div button:disabled)';
  const from = browser.getHttpErrors().length;
  await clickText(browser, hint, '继续续约');
  await browser.waitForText(review);
  const rejected = browser.getHttpErrors().slice(from).filter(e => new URL(e.url).pathname === `/api/v1/contracts/${b.contractId}/renew`);
  expect(rejected.map(e => [e.method, e.status])).toEqual([['POST', 409]]);
  await clickText(browser, hint, '关闭');
  await browser.waitForText('确认无误并提交签约');
  expect(await readText(browser, 'div.fixed:has(table)')).toContain(review);
}

it('承接约实际提交续约被拦：无新约、房态和可退押金不变', async () => {
  const pair = await prepare('321-续约');
  const b = await exchange(pair, '3000.00');
  const contracts = await roomContracts(b.houseCode);
  expect(contracts.map(c => c.id)).toEqual([b.contractId]);
  const room = await roomState(b.roomId);
  expect(room.leaseState).toBe('LEASED');
  await renew(b);
  expect(await roomContracts(b.houseCode)).toEqual(contracts);
  expect(await roomState(b.roomId)).toEqual(room);
  await checkCheckoutPreview(ui, b, pair.checkoutDate, '3000.00', '0.00', '3000.00');
});

it('旧主押金部分收 1200.00：换房拒办且两房、旧约和欠额不变', async () => {
  const pair = await prepare('321-旧约部分收', '3000.00', '1200.00');
  const { source, target, exchangeDate, depositBill } = pair;
  const before = async () => ({
    rooms: [await roomState(source.roomId), await roomState(target.roomId)],
    source: await roomContracts(source.houseCode), target: await roomContracts(target.houseCode),
  });
  const original = await before();
  expect(original.rooms.map(r => r.leaseState)).toEqual(['LEASED', 'VACANT']);
  expect(original.target).toEqual([]);
  const call = await exchangeRequest(ui, source, target, exchangeDate, '3000.00');
  expect(call.status).toBe(409);
  expect((await network.envelope(call)).error).toMatchObject({ code: 'CONFLICT', message: review });
  await browser.waitForText(review);
  expect(await readText(browser, '[data-testid="tenant-room-exchange-modal"]')).toContain(review);
  expect(await before()).toEqual(original);
  expect(await billDetail(ui.api, depositBill.id)).toEqual(depositBill);
  await openFinanceBill(ui, depositBill, 'RECEIVABLE', '3000.00', '1200.00', '1800.00');
});

it('独立主押金 80.00 全收后升到 280.00，未收的 200.00 不算实收', async () => {
  const pair = await prepare('321-首次补差', '80.00');
  const b = await exchange(pair, '280.00');
  const first = await openFinanceBill(ui, b.rent, 'RECEIVABLE', '200.00', '0.00', '200.00');
  expect(first.items.filter(i => i.level2Code === 'deposit')).toMatchObject([{ amount: '200.00', realAmount: '0.00' }]);
  await checkCheckoutPreview(ui, b, pair.checkoutDate, '80.00', '200.00', '-120.00');
});

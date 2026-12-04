import { randomInt } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect } from 'vitest';
import { addMoney, subMoney } from '../../packages/domain-rules/src/money.js';
import { ApiClient, type ApiResponse } from '../e2e/lib/api-client.js';
import { loginRole } from '../e2e/lib/auth.js';
import type { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { DEMO_IDS, WEB_BASE_URL } from '../e2e/lib/env.js';
import { generateChineseIdCard, uniqueTag } from '../e2e/lib/fixtures.js';
import { signThroughAfterAudit } from '../e2e/lib/contract-activation.js';
import { clickText, dialog, field, openContractAction, readText, selectMwOption, type NetworkLog } from './browser.js';
import { billQuery } from './network-match.js';

export const NOV_END = '2026-11-30';
export const NOV_MID = '2026-11-15';

export interface Rental {
  label: string;
  houseCode: string;
  housingId: string;
  roomId: string;
  contractId: string;
  contractNo: string;
  rent: Bill;
}

interface Bill {
  id: string;
  billCode: string;
  billTerm: string;
  sourceType: string;
  debtAmount: string;
  version: number;
}

export interface Subject {
  id: string;
  subjectName: string;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE' | null;
  isActive: boolean;
}

export function apiData<T>(step: string, response: ApiResponse<T>): T {
  expect(response.ok && response.error === null, `${step}：期望 HTTP 2xx，实际 HTTP ${response.status}`).toBe(true);
  return response.data;
}

export async function fixtureApi(): Promise<ApiClient> {
  const session = await loginRole('adminAlpha').catch(() => {
    throw new Error('准备夹具：演示超管 API 登录失败');
  });
  const client = new ApiClient({ token: session.accessToken });
  apiData('准备夹具：切到浦东门店模式', await client.put('/api/v1/auth/work-context', {
    mode: 'STORE',
    storeId: DEMO_IDS.storePudong,
  }));
  return client;
}

export function shiftDay(day: string, offset: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export async function settle(client: ApiClient, bill: Bill, amount: string, date: string) {
  apiData(`核销账单 ${bill.id} ${amount}`, await client.post(`/api/v1/finance/bills/${bill.id}/settle`, {
    paymentMethodCode: 'cash',
    tradeAmount: amount,
    transactionAt: `${date}T12:00:00.000Z`,
    evidencePictureUrls: [],
    version: bill.version,
  }, { headers: { 'Idempotency-Key': uniqueTag('post-deploy-settle') } }));
}

const fixturePhone = () => `138${randomInt(10_000_000, 100_000_000)}`;

export async function createVacantHousing(
  client: ApiClient,
  name: string,
  options: { start: string; end: string; roomNumberSuffix?: string },
) {
  const stateFile = process.env.POST_DEPLOY_STATE;
  if (!stateFile) throw new Error('请通过 scripts/post-deploy/run-ui-check.sh 创建可清理夹具');
  const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { prefix: string; housingIds: string[] };
  const label = `${state.prefix}${name}`;
  const storeId = DEMO_IDS.storePudong;
  const { id: housingId } = apiData(`${name} 登记房源`, await client.post<{ id: string }>('/api/v1/housings/register', {
    storeId,
    communityId: DEMO_IDS.communityAlpha1,
    businessType: 'WHOLE',
    trustType: 'LEASED_FROM_LANDLORD',
    houseCode: label,
    doorNumber: label,
    ...(options.roomNumberSuffix ? { rooms: [{ roomNumber: label + options.roomNumberSuffix }] } : {}),
    roomCount: 1,
    defaultPricingAmount: '100.00',
    landlordNature: 'PERSONAL',
    landlordName: `${label}房东`,
    landlordPhone: fixturePhone(),
    hostingStartTime: options.start,
    hostingEndTime: shiftDay(options.end, 365),
    joePrice: '100.00',
    depositMoney: '0.00',
    paymentMethod: 1,
  }));
  state.housingIds.push(housingId);
  writeFileSync(stateFile, JSON.stringify(state));
  const { houseCode, rooms } = apiData(`${name} 查找房间`, await client.get<{
    houseCode: string; rooms: { id: string }[];
  }>(`/api/v1/housings/${housingId}`));
  expect(rooms, `${name} 房间数`).toHaveLength(1);
  const roomId = rooms[0].id;
  return { label, housingId, houseCode, roomId };
}

export async function createRental(
  client: ApiClient,
  name: string,
  options: { start: string; end: string; coupon?: boolean; depositMoney?: string; limitMonth?: number },
): Promise<Rental> {
  const { label, housingId, houseCode, roomId } = await createVacantHousing(client, name, options);
  const { id: contractId, contractNo } = apiData(`${name} 登记租客合同`, await client.post<{
    id: string; contractNo: string;
  }>('/api/v1/contracts/register-tenant', {
    housingId,
    roomId,
    businessType: 'WHOLE',
    contractType: 'PAPER_ARCHIVE',
    registrationType: 'NEW_SIGN',
    tenantNature: 'PERSONAL',
    name: `${label}租客`,
    phone: fixturePhone(),
    identityType: 'ID_CARD',
    idCard: generateChineseIdCard(randomInt(18, 65), 'M', new Date(`${shiftDay(options.start, -randomInt(0, 365))}T00:00:00Z`)),
    leaseStarttime: options.start,
    leaseEndtime: options.end,
    limitYear: 0,
    limitMonth: options.limitMonth ?? 1,
    limitDay: 0,
    leasePrice: '100.00',
    depositMoney: options.depositMoney ?? (options.coupon ? '100.00' : '0.00'),
    paymentMethod: 1,
    beforePostpone: 'ADVANCE',
    advanceDay: 15,
    generateAllStageBills: false,
  }));
  await signThroughAfterAudit(client, contractId, {
    signMode: 'PAPER_UPLOAD',
    paperFileUrls: ['https://example.invalid/post-deploy-contract.pdf'],
  }).catch(() => {
    throw new Error(`${name} 签约失败：期望合同 ${contractId} 生效`);
  });
  const bills = apiData(`${name} 查找周期账单`, await client.get<Bill[]>('/api/v1/finance/bills', {
    query: { keyword: houseCode, sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE' },
  }));
  const rent = bills.find((bill) => !bill.billTerm.includes('押金'));
  expect(rent?.debtAmount, `${name} 租金欠额`).toBe('100.00');
  if (!rent) throw new Error(`${name} 缺少租金账单`);
  if (options.coupon) {
    const deposit = bills.find((bill) => bill.billTerm.includes('押金'));
    if (!deposit) throw new Error(`${name} 缺少押金账单`);
    await settle(client, deposit, '100.00', NOV_END);
    const { approvalId } = apiData(`${name} 申请十元券`, await client.post<{ approvalId: string }>(`/api/v1/rooms/${roomId}/coupons`, {
      billId: rent.id, couponName: `${label}十元券`, couponType: 'CASH', amount: '10.00',
    }));
    apiData(`${name} 批准十元券`, await client.post(`/api/v1/approvals/${approvalId}/decision`, {
      version: 1, decision: 'APPROVE',
    }));
    Object.assign(rent, apiData(`${name} 查抵券后租金`, await client.get<Bill>(`/api/v1/finance/bills/${rent.id}`)));
    expect(rent.debtAmount, `${name} 抵券后欠租`).toBe('90.00');
  }
  return { label, houseCode, housingId, roomId, contractId, contractNo, rent };
}

export function feeSubjects(client: ApiClient) {
  return client.get<Subject[]>('/api/v1/finance/fee-subjects').then((response) => apiData('查询启用科目', response));
}

export function addFixtureArrears(client: ApiClient, rental: Rental, date: string, subject: Subject) {
  return client.post('/api/v1/finance/bills/room-arrears', {
    storeId: DEMO_IDS.storePudong,
    housingId: rental.housingId,
    roomId: rental.roomId,
    tradeDate: date,
    items: [{
      feeSubjectId: subject.id, itemTradeDate: date, amount: '31.00',
      costBearingParty: 'TENANT', remark: `${rental.label}追加欠费`,
    }],
  }).then((response) => apiData(`${rental.label} 追加欠费`, response));
}

export interface CheckPage {
  api: ApiClient;
  browser: CdpBrowser;
  network: NetworkLog;
}

type Housing = Awaited<ReturnType<typeof createVacantHousing>>;
type Direction = 'RECEIVABLE' | 'PAYABLE';
interface ContractBill extends Bill {
  contractId: string;
  tradeDirection: Direction;
  receivableAmount: string;
  realAmount: string;
  billPeriodStart: string | null;
  tradeDate: string;
}

interface BillDetail extends ContractBill {
  items: { id: string; level2Code: string; subjectName: string; amount: string; realAmount: string }[];
  flows: {
    id: string; billItemId: string; allocatedAmount: string; tradeDirection: Direction;
    paymentMethodCode: string; isReversed: boolean;
  }[];
}

export function shanghaiToday() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

export async function contractBills(api: ApiClient, rental: Pick<Rental, 'houseCode' | 'contractId'>) {
  const response = await api.get<ContractBill[]>('/api/v1/finance/bills', {
    query: { keyword: rental.houseCode, pageSize: 100 },
  });
  const rows = apiData('按本轮房号查全部方向账单', response);
  expect(rows.length, '夹具账单不能漏页').toBe(response.meta?.pagination?.total);
  return rows.filter(b => b.contractId === rental.contractId);
}

export async function billDetail(api: ApiClient, id: string) {
  return apiData('按账单 ID 复核明细及流水分摊', await api.get<BillDetail>(`/api/v1/finance/bills/${id}`));
}

export async function receiptSnapshot(api: ApiClient, rental: Rental) {
  const bills = (await contractBills(api, rental)).filter(b => b.tradeDirection === 'RECEIVABLE');
  return Promise.all(bills.sort((a, b) => a.id.localeCompare(b.id)).map(async b => {
    const { flows } = await billDetail(api, b.id);
    return { billId: b.id, flows: flows.sort((a, b) => a.id.localeCompare(b.id) || a.billItemId.localeCompare(b.billItemId)) };
  }));
}

export async function exchangeRequest(
  { browser, network }: CheckPage, source: Rental, target: Housing, date: string, deposit: string,
  { tomorrow = false, newRentPrice = '0.00' }: { tomorrow?: boolean; newRentPrice?: string } = {},
) {
  if (tomorrow) expect(date, '起租前退房样本的换房日').toBe(shiftDay(shanghaiToday(), 1));
  else expect(date <= shanghaiToday(), '换房日不得晚于上海今天').toBe(true);
  await browser.goto(`${WEB_BASE_URL}/contracts`);
  await openContractAction(browser, source, '换房', network);
  const modal = '[data-testid="tenant-room-exchange-modal"]';
  await selectMwOption(browser, modal, { selector: 'button[aria-label="选择新房间"]' }, { value: target.roomId });
  for (const [label, value] of [['退房时间*', date], ['新月租', newRentPrice], ['新押金', deposit], ['换房服务费 (元)', '0.00']]) {
    await browser.fill(await field(browser, modal, label), value);
  }
  const from = network.mark();
  await clickText(browser, modal, '保存');
  const call = await network.next(from, 'exchange', '普通重签', ({ method, path }) =>
    method === 'POST' && path === `/api/v1/contracts/${source.contractId}/exchange`);
  expect(call.body).toMatchObject({
    mode: 'RE_SIGN', targetRoomId: target.roomId, exchangeDate: date, newRentPrice, newDepositMoney: deposit, serviceFee: '0.00',
  });
  return call;
}

export interface ExchangeChild {
  id: string;
  roomId: string;
  housingId: string;
  contractNo: string;
  contractStart: string;
}

export async function exchangedRental(api: ApiClient, source: Rental, target: Housing, date: string, child: ExchangeChild): Promise<Rental> {
  expect(child).toMatchObject({ roomId: target.roomId, housingId: target.housingId, contractStart: date });
  expect(child.id).not.toBe(source.contractId);
  const identity = { ...target, label: source.label, contractId: child.id, contractNo: child.contractNo };
  const first = (await contractBills(api, identity)).filter(b => b.sourceType === 'CONTRACT_CYCLE' && b.billPeriodStart === date);
  expect(first).toHaveLength(1);
  // 更多菜单用原租客标签找行；房间、合同及首单必须取本次换房返回的新身份。
  return { ...identity, rent: first[0] };
}

export async function checkNoRefundableDeposit(api: ApiClient, rental: Rental, date: string) {
  const trial = apiData('按合同核可退押金，不含其他应退租金', await api.get<{
    contractId: string; depositHeld: string; settlement: { refundLines: { key: string }[] };
  }>(`/api/v1/contracts/${rental.contractId}/checkout-preview`, { query: { actualCheckoutDate: date, checkoutNature: 'NORMAL' } }));
  expect(trial).toMatchObject({ contractId: rental.contractId, depositHeld: '0.00' });
  expect(trial.settlement.refundLines.filter(line => line.key === 'deposit')).toEqual([]);
}

const financeDetail = '[role="dialog"][aria-label="查看详情"]';

export async function openFinanceBill(
  { api, browser, network }: CheckPage, bill: Bill, direction: Direction, amount: string, paid: string, debt: string,
) {
  const { id, billCode } = bill;
  await browser.goto(`${WEB_BASE_URL}/finance?tab=bills`);
  await clickText(browser, 'main', '全部', 'button:not([role="combobox"])');
  const from = network.mark();
  await browser.fill('input[placeholder="综合查询：物业地址/门牌号/房源编号/收付款人"]', billCode);
  const list = await network.next(from, 'bills', '按完整单号查唯一账单', billQuery(billCode, null));
  expect(list.status).toBe(200);
  const expected = { id, billCode, tradeDirection: direction, receivableAmount: amount, realAmount: paid, debtAmount: debt };
  expect(await network.data(list)).toMatchObject([expected]);
  await clickText(browser, 'table:has(input[aria-label="全选待核销账单"]) tbody tr:only-child', '查看');
  const info = await readText(browser, `${financeDetail} section[aria-label="基本信息"]`);
  const sign = direction === 'PAYABLE' ? '-' : '+';
  expect(await readText(browser, financeDetail)).toContain(direction === 'PAYABLE' ? '应付账单' : '应收账单');
  for (const text of [`账单编号：${billCode}`, `应收金额：${sign}¥${amount}`, `已收金额：${sign}¥${paid}`, `待平账金额：${sign}¥${debt}`]) {
    expect(info).toContain(text);
  }
  const detail = await billDetail(api, id);
  expect(detail).toMatchObject(expected);
  if (detail.sourceType === 'CONTRACT_CYCLE') {
    const deposits = detail.items.filter(i => i.level2Code === 'deposit');
    const rows = await browser.evaluate((scope: string) => Array.from(
      document.querySelectorAll<HTMLTableRowElement>(`${scope} section[aria-label="明细"] tbody tr`),
      row => Array.from(row.cells).slice(0, 3).map(cell => cell.innerText.trim()),
    ).filter(([name]) => name === '押金'), financeDetail);
    expect(rows).toEqual(deposits.map(i => ['押金', `¥${i.amount}`, `(实收${i.realAmount} 待收${subMoney(i.amount, i.realAmount)})`]));
  }
  return detail;
}

export async function cashSettleOpenBill(browser: CdpBrowser, code: string, debt: string, amount: string) {
  await clickText(browser, financeDetail, '核销平账');
  await browser.waitForText(`核销平账 — ${code}`);
  const form = 'form:has(input[placeholder="https://oss.example.com/receipts/001.jpg"])';
  await browser.fill(await field(browser, form, `核销金额 (当前欠款 ¥${debt})`), amount);
  await selectMwOption(browser, form, { selector: 'button[role="combobox"]' }, { value: 'cash' });
  await browser.fill(`${form} input[placeholder="https://oss.example.com/receipts/001.jpg"]`, 'https://example.invalid/测试-勿用-凭证.png');
  await clickText(browser, form, '幂等确认入账');
  await browser.waitForText('已生成实收付资金流水并完成账单核销');
}

interface CheckoutPreview {
  checkoutAuditRequired: boolean;
  settlement: { refundLines: { key: string; amount: string }[]; deductLines: { key: string; amount: string }[] };
}

export async function checkCheckoutPreview(
  { browser, network }: CheckPage, rental: Rental, date: string, held: string, debt: string, net: string,
  nature: 'NORMAL' | 'NO_DEAL' = 'NORMAL',
) {
  await browser.goto(`${WEB_BASE_URL}/contracts`);
  const from = network.mark();
  await openContractAction(browser, rental, '退房', network);
  await browser.fill(await field(browser, dialog, '实际退房时间（必填）'), date);
  if (nature === 'NO_DEAL') await clickText(browser, dialog, '没有签成');
  const preview = await network.next(from, 'checkout-preview', '按合同、日期及退房性质试算', ({ method, path, query }) =>
    method === 'GET' && path === `/api/v1/contracts/${rental.contractId}/checkout-preview` &&
    query.get('actualCheckoutDate') === date && query.get('checkoutNature') === nature);
  expect(preview.status).toBe(200);
  const trial = await network.data<CheckoutPreview>(preview);
  const collect = net.startsWith('-');
  expect(trial).toMatchObject({
    contractId: rental.contractId, depositHeld: held, unpaidBillsTotal: debt, netRefundOrCollect: net,
    settlementDirection: collect ? 'COLLECT_FROM_COUNTERPARTY' : 'PAY_TO_COUNTERPARTY',
    settlement: {
      refundLines: [{ key: 'deposit', amount: held }],
      deductLines: debt === '0.00' ? [] : [{ key: 'unpaid_debt', amount: debt }],
    },
  });
  const total = collect ? `${net.slice(1)}元（租客还需补交）` : `-${net}元（应退给租客${net}元）`;
  await browser.waitForText(`退房结算合计 ⓘ：${total}`);
  const lines = await browser.evaluate((scope: string) => Array.from(
    document.querySelectorAll<HTMLButtonElement>(`${scope} button[aria-label^="删除结算行："]`),
  ).filter(el => el.getClientRects().length).map(el => [
    el.getAttribute('aria-label'), el.parentElement?.querySelector('input')?.value,
  ]), dialog);
  const expected = [['删除结算行：押金', held]];
  if (debt !== '0.00') expected.push(['删除结算行：欠款', debt]);
  expect(lines).toEqual(expected);
  return trial;
}

async function approveCheckout({ api, browser }: CheckPage, rental: Rental, net: string) {
  const approvals = apiData('按合同 ID 定位本次待审退房', await api.get<{
    bizEntityId: string; approvalNo: string; payloadSnapshot: { address: string; contractNo: string; netRefundOrCollect: string };
  }[]>('/api/v1/approvals', { query: { bizScene: 'TENANT_CHECKOUT', auditStatus: 'PENDING', pageSize: 100 } }));
  const matches = approvals.filter(a => a.bizEntityId === rental.contractId);
  expect(matches).toMatchObject([{ payloadSnapshot: { contractNo: rental.contractNo, netRefundOrCollect: net } }]);
  const { approvalNo, payloadSnapshot } = matches[0];
  await browser.goto(`${WEB_BASE_URL}/approvals?tab=business`);
  await clickText(browser, '[data-testid="approval-type-menu"]', '租客退房审批', 'button > span');
  await browser.fill('input[aria-label="门牌号筛选"]', payloadSnapshot.address);
  const row = `tr:only-child:has(td[title=${JSON.stringify(payloadSnapshot.address)}])`;
  await clickText(browser, row, '查看');
  const modal = `[role="dialog"][aria-label="审批单详情 · ${approvalNo}"]`;
  await clickText(browser, modal, '审批通过');
  await browser.waitForText(`审批单 ${approvalNo} 已完成处置并实时联动关联实体状态`);
}

export async function checkoutAndPay(
  ui: CheckPage, rental: Rental, date: string, held: string, debt: string, net: string,
  { nature = 'NORMAL', directOnly = false }: { nature?: 'NORMAL' | 'NO_DEAL'; directOnly?: boolean } = {},
) {
  const { api, browser, network } = ui;
  const trial = await checkCheckoutPreview(ui, rental, date, held, debt, net, nature);
  if (directOnly) expect(trial.checkoutAuditRequired, '本场景要求直接确认退房').toBe(false);
  const from = network.mark();
  await clickText(browser, dialog, trial.checkoutAuditRequired ? '提交退房审批' : '确定');
  const call = await network.next(from, 'checkout', '确认本合同退房', ({ method, path }) =>
    method === 'POST' && path === `/api/v1/contracts/${rental.contractId}/checkout`);
  expect(call.status).toBe(200);
  expect(call.body).toMatchObject({
    actualCheckoutDate: date, checkoutNature: nature,
    settlementRefundLines: trial.settlement.refundLines, settlementDeductLines: trial.settlement.deductLines,
  });
  expect(await network.data(call)).toMatchObject({
    id: rental.contractId, contractStatus: trial.checkoutAuditRequired ? 'CHECKING_OUT' : 'SETTLED_CLOSED',
  });
  if (trial.checkoutAuditRequired) await approveCheckout(ui, rental, net);
  const settlements = async () => (await contractBills(api, rental)).filter(b => b.sourceType === 'CHECKOUT_SETTLEMENT');
  const bills = await settlements();
  expect(bills).toMatchObject([{ billTerm: '退房结算单', tradeDirection: 'PAYABLE', tradeDate: date }]);
  const [bill] = bills;
  const unpaid = await openFinanceBill(ui, bill, 'PAYABLE', net, '0.00', net);
  expect(unpaid.flows).toEqual([]);
  await cashSettleOpenBill(browser, bill.billCode, net, net);
  const paid = await openFinanceBill(ui, bill, 'PAYABLE', net, net, '0.00');
  expect(new Set(paid.flows.map(f => f.id)).size).toBe(1);
  for (const flow of paid.flows) expect(flow).toMatchObject({ tradeDirection: 'PAYABLE', paymentMethodCode: 'cash', isReversed: false });
  expect(paid.flows.reduce((sum, flow) => addMoney(sum, flow.allocatedAmount), '0.00')).toBe(net);
  expect((await settlements()).map(b => [b.id, b.billCode])).toEqual([[bill.id, bill.billCode]]);
  await checkNoRefundableDeposit(api, rental, date);
}

import { randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { WEB_BASE_URL } from '../e2e/lib/env.js';
import { generateChineseIdCard } from '../e2e/lib/fixtures.js';
import { signThroughAfterAudit } from '../e2e/lib/contract-activation.js';
import { clickText, field, NetworkLog, readText, switchToPudong } from './browser.js';
import { apiData, createVacantHousing, fixtureApi } from './fixtures.js';
import { billQuery } from './network-match.js';

const detail = '[role="dialog"][aria-label="查看详情"]';
type Bill = { id: string; billCode: string; billTerm: string; version: number; contractId: string | null };

async function createBills() {
  const api = await fixtureApi();
  const dates = { start: '2026-11-01', end: '2026-12-31' };
  const { label, roomId, housingId, houseCode } = await createVacantHousing(api, '320', dates);
  const contract = apiData('登记两期租客', await api.post<{ id: string }>('/api/v1/contracts/register-tenant', {
    housingId, roomId, businessType: 'WHOLE', contractType: 'PAPER_ARCHIVE', registrationType: 'NEW_SIGN', tenantNature: 'PERSONAL',
    name: `${label}租客`, phone: `138${randomInt(10_000_000, 100_000_000)}`, identityType: 'ID_CARD',
    idCard: generateChineseIdCard(randomInt(18, 65), 'M'), leaseStarttime: dates.start, leaseEndtime: dates.end,
    limitYear: 0, limitMonth: 2, limitDay: 0, leasePrice: '3000.00', depositMoney: '0.00', paymentMethod: 1,
    beforePostpone: 'ADVANCE', advanceDay: 15, generateAllStageBills: true,
    otherDeposits: [{ costName: `${label}其他押金`, costMethod: 1, costMoney: '80.00' }],
    otherFees: [{ costName: '物管费', costMethod: 1, costMoney: '20.00' }],
  }));
  await signThroughAfterAudit(api, contract.id, { signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.invalid/测试-勿用-320.pdf'] })
    .catch(() => { throw new Error(`点检合同 ${contract.id} 未生效`); });
  const bills = apiData('查本约周期账单', await api.get<Bill[]>('/api/v1/finance/bills', {
    query: { keyword: houseCode, sourceType: 'CONTRACT_CYCLE', tradeDirection: 'RECEIVABLE' },
  })).filter(b => b.contractId === contract.id).sort((a, b) => a.billTerm.localeCompare(b.billTerm));
  expect(bills.map(b => b.billTerm)).toEqual(['1/2期', '2/2期']);
  return bills;
}

async function openAndCheck(browser: CdpBrowser, network: NetworkLog, bill: Bill, expected: [string, string][], total: string) {
  await browser.goto(`${WEB_BASE_URL}/finance?tab=bills`);
  await clickText(browser, 'main', '全部');
  const from = network.mark();
  await browser.fill('input[placeholder="综合查询：物业地址/门牌号/房源编号/收付款人"]', bill.billCode);
  const list = await network.next(from, 'bills', '按完整单号查唯一行', billQuery(bill.billCode, null));
  expect(list.status).toBe(200);
  expect((await network.data<Bill[]>(list)).map(b => [b.billCode, b.id])).toEqual([[bill.billCode, bill.id]]);
  await clickText(browser, 'table:has(input[aria-label="全选待核销账单"]) tbody tr:only-child', '查看');
  const info = await readText(browser, `${detail} section[aria-label="基本信息"]`);
  expect(info).toContain(`账单编号：${bill.billCode}`);
  const rows = await browser.evaluate(sel => Array.from(document.querySelectorAll<HTMLTableRowElement>(
    `${sel} section[aria-label="明细"] tbody tr`), row => Array.from(row.cells).slice(0, 3).map(td => td.innerText.trim())), detail);
  expect(rows.sort()).toEqual(expected.map(([name, amount]) => [name, `¥${amount}`, `(实收0.00 待收${amount})`]).sort());
  const sums = [0, 0, 0];
  for (const [, amount, balances] of rows) {
    const [, paid, debt] = /^\(实收(\d+\.\d{2}) 待收(\d+\.\d{2})\)$/.exec(balances)!;
    [amount.slice(1), paid, debt].forEach((v, i) => { sums[i] += Number(v.replace('.', '')); });
  }
  expect(sums).toEqual([Number(total.replace('.', '')), 0, Number(total.replace('.', ''))]);
  for (const [i, label] of ['应收金额', '已收金额', '待平账金额'].entries()) {
    expect(info).toContain(`${label}：+¥${(sums[i] / 100).toFixed(2)}`);
  }
}

async function edit(browser: CdpBrowser, network: NetworkLog, bill: Bill, next: number) {
  await clickText(browser, detail, '编辑账单');
  const form = 'form:has(h3)';
  await browser.waitForText(`修改未结账单 — ${bill.billCode}`);
  await browser.fill(await field(browser, form, '调整后应收/付金额 (元)'), String(next));
  const from = network.mark();
  await clickText(browser, form, '保存账单修改');
  const call = await network.next(from, 'bill-update', '改价', ({ method, path }) => method === 'PATCH' && path === `/api/v1/finance/bills/${bill.id}`);
  expect(call.body).toMatchObject({ receivableAmount: next.toFixed(2), version: bill.version });
  return call;
}

it('编辑账单：混单大降幅整笔拒绝，次期小降幅保存，刷新重开后逐行对账', async () => {
  const state = process.env.POST_DEPLOY_STATE;
  if (!state || !process.env.BILL_PRICE_WINDOW_OPEN) throw new Error('需要 runner 已核实的独占改价窗口');
  const browser = await CdpBrowser.launch();
  let network: NetworkLog | undefined;
  try {
    await browser.loginWebUi().catch(() => { throw new Error('改价点检登录失败'); });
    network = await NetworkLog.attach(browser);
    await switchToPudong(browser, network);
    const [mixed, rent] = await createBills();
    const items: [string, string][] = [['房租', '3000.00'], ['押金', '80.00'], ['租客物管费', '20.00']];
    await openAndCheck(browser, network, mixed, items, '3100.00');
    const refused = await edit(browser, network, mixed, 10);
    expect(refused.status).toBe(409);
    expect(await network.envelope(refused)).toMatchObject({ error: { code: 'STATE_TRANSITION_INVALID', message: '降幅超过首行可扣待收，请先按费用项分别核对、调整' } });
    await openAndCheck(browser, network, mixed, items, '3100.00');
    await openAndCheck(browser, network, rent, [['房租', '3000.00']], '3000.00');
    const saved = await edit(browser, network, rent, 2990);
    expect(saved.status).toBe(200);
    expect(await network.data(saved)).toMatchObject({ id: rent.id, version: rent.version + 1 });
    await openAndCheck(browser, network, rent, [['房租', '2990.00']], '2990.00');
    writeFileSync(`${state}.verified`, '320\n', { flag: 'wx' });
  } finally {
    network?.close();
    await browser.close();
  }
});

it('合同已明确抵乙 300.00：甲降至 299.99 成功，乙同降因已抵租拒绝', async () => {
  const state = process.env.POST_DEPLOY_STATE;
  const sha = process.env.POST_DEPLOY_SHA;
  const until = Number(process.env.POST_DEPLOY_WINDOW_UNTIL);
  const testUrl = 'http://mengine-test.tail368a7a.ts.net:8080';
  if (!state || process.env.BILL_PRICE_WINDOW_OPEN !== '1' || !sha || !/^[0-9a-f]{40}$/.test(sha) ||
      !(Date.now() < until) || WEB_BASE_URL !== testUrl || process.env.E2E_API_BASE_URL !== testUrl) {
    throw new Error('需要 runner 已核实的 mengine-test 独占改价窗口');
  }
  const api = await fixtureApi();
  const dates = { start: '2026-12-01', end: '2026-12-31' };
  const { label, housingId, roomId } = await createVacantHousing(api, '347', dates);
  const { billId: bId } = apiData('登记未收定金乙', await api.post<{ billId: string }>(`/api/v1/rooms/${roomId}/register-deposit`, {
    counterpartyName: `${label}乙`, counterpartyPhone: `138${randomInt(10_000_000, 100_000_000)}`,
    depositAmount: '1000.00', expectedMoveInDate: dates.start, remark: `${label}乙定金`,
  }));
  const { id: contractId } = apiData('登记单期租约抵乙', await api.post<{ id: string }>('/api/v1/contracts/register-tenant', {
    housingId, roomId, businessType: 'WHOLE', contractType: 'PAPER_ARCHIVE', registrationType: 'NEW_SIGN', tenantNature: 'PERSONAL',
    name: `${label}租客`, phone: `138${randomInt(10_000_000, 100_000_000)}`, identityType: 'ID_CARD',
    idCard: generateChineseIdCard(randomInt(18, 65), 'M'), leaseStarttime: dates.start, leaseEndtime: dates.end,
    limitYear: 0, limitMonth: 1, limitDay: 0, leasePrice: '300.00', depositMoney: '0.00', paymentMethod: 1,
    beforePostpone: 'ADVANCE', advanceDay: 15, applyEarnestDeduction: true,
  }));
  const manifest = JSON.parse(readFileSync(state, 'utf8'));
  const payload = Buffer.from(JSON.stringify({ ...manifest, sha, until, housingId, roomId, bId, contractId })).toString('base64');
  const result = execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', 'mengine-test',
    `cd /opt/mengine-rental/current/apps/api && set -a && . /opt/mengine-rental/shared/.env && set +a && CHECK_STATE=${payload} node --input-type=module -`,
  ], { encoding: 'utf8', input: readFileSync(new URL('./earnest-history.fixture.mjs', import.meta.url)) });
  const { aId, rentId, rentItemId } = JSON.parse(result) as { aId: string; rentId: string; rentItemId: string };
  const getBill = async (id: string) => apiData('按 ID 读账单', await api.get<Bill & {
    items: { id: string; level2Code: string; earnestMoney: string }[];
  }>(`/api/v1/finance/bills/${id}`));
  const a = await getBill(aId);
  const b = await getBill(bId);
  const browser = await CdpBrowser.launch();
  let network: NetworkLog | undefined;
  try {
    await browser.loginWebUi().catch(() => { throw new Error('定金改价点检登录失败'); });
    network = await NetworkLog.attach(browser);
    await switchToPudong(browser, network);
    await openAndCheck(browser, network, a, [['定金', '1000.00']], '1000.00');
    const saved = await edit(browser, network, a, 299.99);
    expect(saved.status).toBe(200);
    expect(await network.data(saved)).toMatchObject({ id: aId, version: a.version + 1 });
    await openAndCheck(browser, network, a, [['定金', '299.99']], '299.99');
    await openAndCheck(browser, network, b, [['定金', '1000.00']], '1000.00');
    const refused = await edit(browser, network, b, 299.99);
    expect(refused.status).toBe(409);
    expect(await network.envelope(refused)).toMatchObject({
      error: { code: 'STATE_TRANSITION_INVALID', message: '调整后定金不能低于已抵租金额' },
    });
    await openAndCheck(browser, network, b, [['定金', '1000.00']], '1000.00');
    expect((await getBill(bId)).version).toBe(b.version);
    expect(await getBill(rentId)).toMatchObject({
      contractId, items: [{ id: rentItemId, level2Code: 'rent', earnestMoney: '300.00' }],
    });
    writeFileSync(`${state}.347-verified`, '347\n', { flag: 'wx' });
  } finally {
    network?.close();
    await browser.close();
  }
});

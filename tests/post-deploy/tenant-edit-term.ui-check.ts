import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ApiClient } from '../e2e/lib/api-client.js';
import { CdpBrowser } from '../e2e/lib/cdp-browser.js';
import { signThroughAfterAudit } from '../e2e/lib/contract-activation.js';
import { WEB_BASE_URL } from '../e2e/lib/env.js';
import { generateChineseIdCard } from '../e2e/lib/fixtures.js';
import { clickText, field, fieldValue, NetworkLog, openRoomPage, readText, switchToPudong } from './browser.js';
import { apiData, createVacantHousing, fixtureApi } from './fixtures.js';

const start = '2026-11-30';
const end = '2027-02-27';
const newStart = '2026-11-29';
const term = { limitYear: 0, limitMonth: 3, limitDay: 0 };
const form = 'dialog[open]';
const preview = '[role="dialog"][aria-label="生成账单"]';
let browser: CdpBrowser;
let network: NetworkLog;
let api: ApiClient;

beforeAll(async () => {
  if (!process.env.POST_DEPLOY_STATE) throw new Error('请通过 scripts/post-deploy/run-ui-check.sh 执行');
  browser = await CdpBrowser.launch();
  await browser.loginWebUi().catch(() => { throw new Error('租客期限点检登录失败'); });
  network = await NetworkLog.attach(browser);
  await switchToPudong(browser, network);
  api = await fixtureApi();
});

afterAll(async () => {
  network?.close();
  await browser?.close();
});

interface ContractDetail {
  id: string;
  roomId: string;
  contractStart: string;
  contractEnd: string;
  contractExtrasJson: typeof term;
  internalRemark: string | null;
  version: number;
  contractStatus: string;
}

async function register(room: Awaited<ReturnType<typeof createVacantHousing>>, registrationStart = start, manualEnd?: string) {
  await openRoomPage(browser);
  await browser.fill('input[aria-label="综合查询"]', room.houseCode);
  await browser.waitForText(room.label);
  const matches = await browser.evaluate((label: string) => {
    const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-qft-rent-business-type] div[role="button"]'));
    const targets = cards.filter((card) => card.innerText.includes(label) && card.querySelector('button[aria-label="登记租客"]'));
    if (targets.length === 1) targets[0].setAttribute('data-term-check-room', '');
    return targets.length;
  }, room.label);
  expect(matches, '唯一的本轮空房').toBe(1);
  await browser.click('[data-term-check-room] button[aria-label="登记租客"]', { strict: true });
  await browser.waitForText('基本信息（来自房间，只读）');
  await clickText(browser, form, '电子合同', 'button[role="combobox"]');
  await clickText(browser, '[role="listbox"]', '纸质合同');
  await browser.fill(`${form} input[placeholder="请输入真实姓名"]`, `${room.label}租客`);
  await browser.fill(`${form} input[placeholder="11位手机号"]`, `138${randomInt(10_000_000, 100_000_000)}`);
  await browser.fill(`${form} input[placeholder="请输入证件号（身份证自动解析年龄）"]`, generateChineseIdCard(30, 'F', new Date(registrationStart)));
  await browser.fill(await field(browser, form, '* 起租日期'), registrationStart);
  if (manualEnd) await browser.fill(await field(browser, form, '* 到期日期'), manualEnd);
  else await clickText(browser, form, '3月');
  expect(await fieldValue(browser, await field(browser, form, '* 到期日期'))).toBe(manualEnd ?? end);
  await clickText(browser, form, '押一付三');
  await clickText(browser, form, '核对账单');
  const checked = await readText(browser, preview);
  expect(checked).toContain(`${registrationStart} ~ ${manualEnd ?? end}`);
  expect(checked).toContain('押金：¥100.00');
  if (!manualEnd) {
    expect(checked).toContain('租金总额：¥300.00');
    expect(checked).toContain('应收合计：¥400.00');
  }
  const cursor = network.mark();
  await clickText(browser, preview, '保存租客');
  const call = await network.next(cursor, 'register-tenant', '登记本轮租客', ({ method }) => method === 'POST');
  expect(call.status).toBe(201);
  const created = await network.data<ContractDetail>(call);
  expect(created.roomId).toBe(room.roomId);
  if (created.contractStatus !== 'ACTIVE') {
    await signThroughAfterAudit(api, created.id, {
      signMode: 'PAPER_UPLOAD', paperFileUrls: ['https://example.invalid/test-307.pdf'],
    }).catch(() => { throw new Error('本轮租客纸质签约未生效'); });
  }
  return created.id;
}

interface Bill {
  id: string;
  contractId: string;
  billPeriodStart: string;
  billPeriodEnd: string;
  tradeDate: string;
  receivableAmount: string;
  debtAmount: string;
}

async function bills(contractId: string, houseCode: string) {
  const rows = apiData('按本轮房源读取应收账单', await api.get<Bill[]>('/api/v1/finance/bills', {
    query: { keyword: houseCode, tradeDirection: 'RECEIVABLE' },
  }));
  return rows.filter((bill) => bill.contractId === contractId)
    .map(({ id, billPeriodStart, billPeriodEnd, tradeDate, receivableAmount, debtAmount }) =>
      ({ id, billPeriodStart, billPeriodEnd, tradeDate, receivableAmount, debtAmount }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function openEditor(roomId: string, title: string, expectedStart: string, expectedEnd = end, expectedTerm = term) {
  // 整页重载，保证此次回显来自重新读取的合同。
  await browser.goto(`${WEB_BASE_URL}/renting/exclusive-house?openQftRoomId=${roomId}`);
  await clickText(browser, 'body', '编辑租客');
  await clickText(browser, 'body', title);
  await browser.waitForSelector(`${form} footer button.mw-btn-primary:not(:disabled)`);
  expect(await readText(browser, `${form} h2`)).toBe(title);
  await expectDates(expectedStart, expectedEnd, expectedTerm, title === '完善租客');
}

async function expectDates(expectedStart: string, expectedEnd: string, expectedTerm: typeof term, disabled = false) {
  expect(await fieldValue(browser, await field(browser, form, '* 起租日期'))).toBe(expectedStart);
  expect(await fieldValue(browser, await field(browser, form, '* 到期日期'))).toBe(expectedEnd);
  const fields = await browser.evaluate((scope: string) => {
    const label = Array.from(document.querySelectorAll(`${scope} span`)).find((el) => el.textContent === '合同租期（年 / 月 / 天）');
    return Array.from(label?.parentElement?.parentElement?.querySelectorAll<HTMLInputElement>('input[type="number"]') ?? [],
      (input) => ({ value: input.value, disabled: input.disabled }));
  }, form);
  expect(fields).toEqual([expectedTerm.limitYear, expectedTerm.limitMonth, expectedTerm.limitDay]
    .map((part) => ({ value: String(part), disabled })));
}

it('月末三个月：修改原样保存、完善仅改备注、修改仅改起租日', async () => {
  const room = await createVacantHousing(api, '307', { start: '2026-11-01', end: '2027-02-28', roomNumberSuffix: '房' });
  const id = await register(room);
  const path = `/api/v1/contracts/${id}`;
  const getDetail = async () => apiData('独立读取本轮合同', await api.get<ContractDetail>(path));
  let detail = await getDetail();
  expect([detail.id, detail.roomId, detail.contractStart, detail.contractEnd]).toEqual([id, room.roomId, start, end]);
  expect(detail.contractExtrasJson).toMatchObject(term);
  const originalBills = await bills(id, room.houseCode);
  expect(originalBills.map((b) => b.receivableAmount).sort()).toEqual(['100.00', '300.00']);
  for (const bill of originalBills) {
    expect(bill.id).toBeTruthy();
    expect([bill.billPeriodStart, bill.billPeriodEnd, bill.tradeDate, bill.debtAmount]).toEqual([start, end, start, bill.receivableAmount]);
  }

  const remark = `${room.label}内部备注`;
  await openEditor(room.roomId, '修改租客', start);
  for (const step of ['原样保存', '只改备注', '起止日往返', '只改起日'] as const) {
    const title = step === '只改备注' ? '完善租客' : '修改租客';
    const changes: Record<string, string> = {};
    if (step === '只改备注') {
      const internalRemark = await field(browser, form, '内部备注（对当前租约的备注信息，一般不对外展示，用于内部查看）', 'textarea');
      await browser.fill(internalRemark, remark);
      changes.internalRemark = remark;
    }
    if (step === '只改起日') {
      await browser.fill(await field(browser, form, '* 起租日期'), newStart);
      expect(await fieldValue(browser, await field(browser, form, '* 到期日期'))).toBe(end);
      changes.leaseStarttime = newStart;
    }
    if (step === '起止日往返') {
      await browser.fill(await field(browser, form, '* 起租日期'), newStart);
      await expectDates(newStart, end, term);
      await browser.fill(await field(browser, form, '* 到期日期'), '2027-02-28');
      await expectDates(newStart, '2027-02-28', { ...term, limitDay: 1 });
      await browser.fill(await field(browser, form, '* 到期日期'), end);
      await expectDates(newStart, end, term);
      await browser.fill(await field(browser, form, '* 起租日期'), start);
      await expectDates(start, end, term);
    }
    const cursor = network.mark();
    await clickText(browser, `${form} footer`, '保存');
    const call = await network.next(cursor, 'tenant', step, (req) => req.method === 'PUT' && req.path === `${path}/tenant`);
    expect(call.status, `${step} 对应 PUT 的 HTTP 状态`).toBe(200);
    const body = call.body as Record<string, unknown>;
    const expected = { version: detail.version, mode: title === '完善租客' ? 'PERFECT' : 'UPDATE', ...changes };
    expect(Object.keys(body).sort()).toEqual(Object.keys(expected).sort());
    expect(Object.entries(expected).every(([key, value]) => body[key] === value), `${step} 仅提交本次编辑`).toBe(true);
    detail = await getDetail();
    const expectedStart = changes.leaseStarttime ?? start;
    expect([detail.id, detail.version, detail.contractStart, detail.contractEnd]).toEqual([id, expected.version + 1, expectedStart, end]);
    expect(detail.contractExtrasJson).toMatchObject(term);
    if (step !== '原样保存') expect(detail.internalRemark).toBe(remark);
    await openEditor(room.roomId, step === '原样保存' ? '完善租客' : '修改租客', expectedStart);
  }
  expect(await bills(id, room.houseCode)).toEqual(originalBills);
});

it.each(['连续改起日', '停在 11-29 保存并重开'])('手填止日登记后改选三个月，%s 仍保存 02-27', async (step) => {
  const registrationStart = '2026-11-28';
  const registrationEnd = '2027-02-26';
  const registeredTerm = { limitYear: 0, limitMonth: 2, limitDay: 30 };
  const name = step === '连续改起日' ? '307改期' : '307重开';
  const room = await createVacantHousing(api, name, { start: '2026-11-01', end: '2027-02-28', roomNumberSuffix: '房' });
  const id = await register(room, registrationStart, registrationEnd);
  const path = `/api/v1/contracts/${id}`;
  const getDetail = async () => apiData('独立读取改期合同', await api.get<ContractDetail>(path));
  const registered = await getDetail();
  expect([registered.id, registered.roomId, registered.contractStart, registered.contractEnd])
    .toEqual([id, room.roomId, registrationStart, registrationEnd]);
  expect(registered.contractExtrasJson).toMatchObject(registeredTerm);

  await openEditor(room.roomId, '修改租客', registrationStart, registrationEnd, registeredTerm);
  await clickText(browser, form, '3月');
  await expectDates(registrationStart, end, term);
  let version = registered.version;
  async function saveStart(leaseStarttime: string, withSelection: boolean) {
    const cursor = network.mark();
    await clickText(browser, `${form} footer`, '保存');
    const call = await network.next(cursor, 'tenant', step, (req) => req.method === 'PUT' && req.path === `${path}/tenant`);
    expect(call.status).toBe(200);
    const body = call.body as Record<string, unknown>;
    const expected = { mode: 'UPDATE', version, leaseStarttime, ...(withSelection ? { leaseEndtime: end, selectedLeaseTerm: term } : {}) };
    expect(Object.keys(body).sort()).toEqual(Object.keys(expected).sort());
    for (const [key, value] of Object.entries(expected)) expect(body[key]).toEqual(value);
    version += 1;
    for (const detail of [await network.data<ContractDetail>(call), await getDetail()]) {
      expect([detail.id, detail.version, detail.contractStart, detail.contractEnd]).toEqual([id, version, leaseStarttime, end]);
      expect(detail.contractExtrasJson).toMatchObject(term);
    }
  }
  await browser.fill(await field(browser, form, '* 起租日期'), newStart);
  await expectDates(newStart, end, term);
  if (step === '停在 11-29 保存并重开') {
    await saveStart(newStart, true);
    await openEditor(room.roomId, '修改租客', newStart);
  }
  await browser.fill(await field(browser, form, '* 起租日期'), start);
  await expectDates(start, end, term);
  await saveStart(start, step === '连续改起日');
});

it('两端回到打开值，再改起日按已存的两个月三十天保存', async () => {
  const room = await createVacantHousing(api, '307恢复', { start: '2026-11-01', end: '2027-02-28', roomNumberSuffix: '房' });
  const id = await register(room, newStart, end);
  const path = `/api/v1/contracts/${id}`;
  const getDetail = async () => apiData('独立读取恢复期限合同', await api.get<ContractDetail>(path));
  const original = await getDetail();
  const saved = { limitYear: 0, limitMonth: 2, limitDay: 30 };
  expect(original.contractExtrasJson).toMatchObject(saved);
  await openEditor(room.roomId, '修改租客', newStart, end, saved);
  await browser.fill(await field(browser, form, '* 起租日期'), '2026-11-28');
  await expectDates('2026-11-28', '2027-02-26', saved);
  await browser.fill(await field(browser, form, '* 到期日期'), end);
  await expectDates('2026-11-28', end, term);
  await browser.fill(await field(browser, form, '* 起租日期'), newStart);
  await expectDates(newStart, end, saved);
  await browser.fill(await field(browser, form, '* 起租日期'), start);
  const finalEnd = '2027-02-28';
  await expectDates(start, finalEnd, saved);
  const cursor = network.mark();
  await clickText(browser, `${form} footer`, '保存');
  const call = await network.next(cursor, 'tenant', '恢复快照后改起日', (req) => req.method === 'PUT' && req.path === `${path}/tenant`);
  expect(call.status).toBe(200);
  const expected = { mode: 'UPDATE', version: original.version, leaseStarttime: start, leaseEndtime: finalEnd };
  const body = call.body as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual(Object.keys(expected).sort());
  for (const [key, value] of Object.entries(expected)) expect(body[key]).toEqual(value);
  for (const detail of [await network.data<ContractDetail>(call), await getDetail()]) {
    expect([detail.id, detail.version, detail.contractStart, detail.contractEnd]).toEqual([id, original.version + 1, start, finalEnd]);
    expect(detail.contractExtrasJson).toMatchObject(saved);
  }
});

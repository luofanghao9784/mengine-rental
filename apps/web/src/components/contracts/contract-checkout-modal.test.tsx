// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContractCheckoutModal,
  type ContractCheckoutTarget,
} from '@/components/contracts/contract-checkout-modal';
import type { SettlementLineRow } from '@/components/contracts/settlement-lines-editor';
import { ApiClientError } from '@/lib/api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  apiRequest,
}));

interface RecordedCall {
  path: string;
  method: string;
  body: unknown;
  withIdempotency: boolean;
}

const calls: RecordedCall[] = [];

const CONTRACT: ContractCheckoutTarget = {
  id: 'c-1',
  contractNo: 'HT-测试-勿用-049',
  counterpartyNameSnapshot: '测试-勿用 张三',
  version: 3,
};

const CONTRACT_V2: ContractCheckoutTarget = { ...CONTRACT, lifecycleVersion: 2 };

function settlementLine(key: string, amount: string, side: 'REFUND' | 'DEDUCT'): SettlementLineRow {
  return {
    key,
    feeName: side === 'REFUND' ? '测试-勿用 租金' : '测试-勿用 水电费',
    side,
    amount,
    periodLabel: null,
    comment: '',
  };
}

function makePreview(overrides: Record<string, unknown> = {}) {
  return {
    contractId: CONTRACT.id,
    lifecycleVersion: 2,
    depositHeld: '600.00',
    proratedRentAmount: '1483.70',
    unpaidBillsTotal: '0.00',
    netRefundOrCollect: '-2289.96',
    canConfirmCheckout: true,
    checkoutAuditRequired: false,
    settlement: {
      moneyVisible: true,
      settlementDisplayTotal: '-2289.96',
      refundTotal: '2289.96',
      deductTotal: '0.00',
      refundLines: [settlementLine('refund-rent', '2289.96', 'REFUND')],
      deductLines: [settlementLine('deduct-energy', '0.00', 'DEDUCT')],
    },
    ...overrides,
  };
}

function previewSettlement(amount: string) {
  return {
    moneyVisible: true,
    settlementDisplayTotal: `-${amount}`,
    refundTotal: amount,
    deductTotal: '0.00',
    refundLines: [settlementLine('refund-rent', amount, 'REFUND')],
    deductLines: [settlementLine('deduct-energy', '0.00', 'DEDUCT')],
  };
}

function record(path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) {
  calls.push({
    path,
    method: init?.method ?? 'GET',
    body: init?.body ?? null,
    withIdempotency: init?.withIdempotency === true,
  });
}

function searchParams(path: string): URLSearchParams {
  return new URL(path, 'http://local').searchParams;
}

function previewCalls(): RecordedCall[] {
  return calls.filter((call) => call.path.includes('checkout-preview'));
}

function postCalls(pathSuffix: string): RecordedCall[] {
  return calls.filter((call) => call.method === 'POST' && call.path.endsWith(pathSuffix));
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function wait(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find(
    (el) => el.textContent?.replace(/\s+/g, '') === name.replace(/\s+/g, ''),
  );
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

async function clickText(scope: ParentNode, name: string) {
  await act(async () => {
    buttonByText(scope, name).click();
  });
}

function inputByLabel(scope: ParentNode, label: string): HTMLInputElement {
  const labels = Array.from(scope.querySelectorAll('label'));
  const found = labels.find((el) => el.textContent?.trim() === label);
  const input = found?.parentElement?.querySelector('input');
  if (!(input instanceof HTMLInputElement)) throw new Error(`找不到输入框：${label}`);
  return input;
}

async function setInputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** 结算行里「金额（元）」输入框：费用名所在的最内层行。 */
function settlementAmountInput(host: ParentNode, feeName: string): HTMLInputElement {
  const candidates = Array.from(host.querySelectorAll('div')).filter((el) =>
    el.textContent?.includes(feeName),
  );
  const row = candidates[candidates.length - 1];
  const input = row?.querySelector('input');
  if (!(input instanceof HTMLInputElement)) throw new Error(`找不到结算行金额输入框：${feeName}`);
  return input;
}

function dateInput(host: ParentNode): HTMLInputElement {
  return inputByLabel(host, '实际退房时间（必填）');
}

/** 结算区折叠标题，例如「收 应退还租客：¥2289.96」。 */
function settlementSectionTitle(host: ParentNode, title: string): string {
  const button = Array.from(host.querySelectorAll('button')).find((el) =>
    el.textContent?.trim().startsWith(title),
  );
  if (!button) throw new Error(`找不到结算区标题：${title}`);
  return button.textContent?.trim() ?? '';
}

/** 组件实际渲染的「退房结算合计」整行文本。 */
function settlementTotalText(host: ParentNode): string {
  const row = Array.from(host.querySelectorAll('div'))
    .filter((el) => el.textContent?.trim().startsWith('退房结算合计 ⓘ：'))
    .pop();
  if (!row) throw new Error('找不到退房结算合计');
  return row.textContent?.trim() ?? '';
}

/** 结算行数量（两段折叠区合计）。 */
function settlementRowCount(host: ParentNode): number {
  return host.querySelectorAll('div.mb-1').length;
}

function feeNameText(host: ParentNode, feeName: string): string {
  const span = Array.from(host.querySelectorAll('span')).find(
    (el) => el.textContent?.trim() === feeName,
  );
  if (!span) throw new Error(`找不到费用名：${feeName}`);
  return span.textContent ?? '';
}

describe('租客退房弹窗：稳定形态、输入保留与防抖（Issue #49）', () => {
  let host: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: vi.fn() });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: vi.fn() });
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: { getItem: () => '1', setItem: () => undefined },
    });
    calls.length = 0;
    apiRequest.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    queryClient.clear();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  async function renderModal(contract: ContractCheckoutTarget) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ContractCheckoutModal contract={contract} onClose={() => undefined} onCompleted={() => undefined} />
        </QueryClientProvider>,
      );
    });
  }

  it('#248 旧版租客核对过的基线不被后台刷新覆盖，409 后回到更新后的试算', async () => {
    const stale = 'a'.repeat(64);
    const fresh = 'b'.repeat(64);
    const date = new Date().toISOString().slice(0, 10);
    const message = '结算账单已变化，请重新试算后再提交退房';
    const initialPreview = {
      contractId: CONTRACT.id, depositHeld: '95.00', proratedRentAmount: '0.00',
      unpaidBillsTotal: '100.00', netRefundOrCollect: '-5.00', settlementDirection: 'COLLECT_FROM_COUNTERPARTY',
      previewBillLineKeys: stale, checkoutAuditRequired: true,
    };
    const trial = vi.fn().mockReturnValueOnce(initialPreview).mockReturnValue({
      ...initialPreview, unpaidBillsTotal: '90.00', netRefundOrCollect: '5.00', settlementDirection: 'PAY_TO_COUNTERPARTY',
      previewBillLineKeys: fresh,
    });
    const submit = vi.fn().mockRejectedValueOnce(new ApiClientError(409, 'CONFLICT', message))
      .mockResolvedValueOnce({ contractStatus: 'CHECKING_OUT' });
    const checkoutPath = `/api/v1/contracts/${CONTRACT.id}/checkout`;
    apiRequest.mockImplementation(async (path: string) => (
      path.includes('checkout-preview') ? { data: trial() } : submit()
    ));
    await renderModal({ ...CONTRACT, lifecycleVersion: 1, rentType: 'TENANT_RECEIVABLE' });
    await settle();
    expect(host.textContent).toContain('应收 ¥5.00');
    await clickText(host, '下一步：填写退款银行卡');
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['checkout-preview'] }); });
    await settle();
    expect(host.textContent).toContain('步骤 2/2：核对退款银行账户');
    await clickText(host, '提交退房审批');
    await settle();
    expect(trial).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain(message);
    expect(host.textContent).toContain('步骤 1/2：退房清算试算');
    expect(host.textContent).toContain('应退 ¥5.00');
    await clickText(host, '下一步：填写退款银行卡');
    await clickText(host, '提交退房审批');
    expect(apiRequest.mock.calls.filter(([path]) => path.startsWith(`${checkoutPath}?`))).toEqual(
      [stale, fresh].map((key) => [`${checkoutPath}?previewBillLineKeys=${key}`, {
        method: 'POST', withIdempotency: true, body: {
          actualCheckoutDate: date, checkoutTypeCode: 'normal_expire',
          version: CONTRACT.version, adjustments: [], refundAccountName: CONTRACT.counterpartyNameSnapshot,
          refundBankName: '中国工商银行', refundAccountNo: null,
        },
      }]),
    );
  });

  it('#249 旧版退房弹窗直接切换合同后，不沿用上一合同的退款账户', async () => {
    vi.useFakeTimers();
    const contractA = { ...CONTRACT, id: '测试-勿用-contract-a', lifecycleVersion: 1 };
    const contractB = {
      ...contractA, id: '测试-勿用-contract-b', contractNo: '测试-勿用 合同B',
      counterpartyNameSnapshot: '测试-勿用 B房租客',
    };
    const baseline = 'a'.repeat(64);
    apiRequest.mockResolvedValueOnce({ data: makePreview({
      contractId: contractA.id, lifecycleVersion: 1, previewBillLineKeys: baseline,
    }) }).mockResolvedValueOnce({ data: makePreview({
      contractId: contractB.id, lifecycleVersion: 1, previewBillLineKeys: baseline,
    }) });
    await renderModal(contractA);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await clickText(host, '下一步：填写退款银行卡');
    await setInputValue(inputByLabel(host, '收款人户名'), '测试-勿用 A房户名');
    await setInputValue(inputByLabel(host, '开户银行'), '测试-勿用 A房开户行');
    await setInputValue(inputByLabel(host, '退款银行卡号'), '测试-勿用 0000000000000000');

    await renderModal(contractB);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(host.textContent).toContain(`步骤 1/2：退房清算试算 — ${contractB.contractNo}`);
    await clickText(host, '下一步：填写退款银行卡');
    expect(inputByLabel(host, '收款人户名').placeholder).toBe(contractB.counterpartyNameSnapshot);
    expect(inputByLabel(host, '收款人户名').value).toBe('');
    expect(inputByLabel(host, '开户银行').value).toBe('中国工商银行');
    expect(inputByLabel(host, '退款银行卡号').value).toBe('');
  });

  it('提交未编辑的试算行遇到欠款冲突时，弹窗显示服务端的重新试算提示', async () => {
    const debt = { ...settlementLine('unpaid_debt', '100.00', 'DEDUCT'), feeName: '欠款', manuallyEdited: false };
    const message = '欠款已变化，请重新试算后再提交退房';
    apiRequest.mockResolvedValueOnce({ data: makePreview({
      checkoutAuditRequired: true,
      previewBillLineKeys: 'unpaid_debt',
      settlement: {
        moneyVisible: true, refundLines: [], deductLines: [debt],
        refundTotal: '0.00', deductTotal: '100.00', settlementDisplayTotal: '100.00',
      },
    }) }).mockRejectedValueOnce(new Error(message));
    await renderModal(CONTRACT_V2);
    await settle();
    await clickText(host, '提交退房审批');
    expect(apiRequest).toHaveBeenCalledWith(`/api/v1/contracts/${CONTRACT.id}/checkout?previewBillLineKeys=unpaid_debt`, expect.objectContaining({
      method: 'POST',
      body: expect.objectContaining({ settlementRefundLines: [], settlementDeductLines: [debt] }),
    }));
    expect(host.textContent).toContain(message);
  });

  it('承接草稿的两行手改后刷新，仍提交最初试算的资金摘要', async () => {
    const original = `ex1-${'a'.repeat(64)}`;
    const refreshed = `ex1-${'b'.repeat(64)}`;
    const trial = (baseline: string, received: string, owed: string) => ({ data: makePreview({
      previewBillLineKeys: baseline,
      settlement: { moneyVisible: true,
        refundLines: [{ ...settlementLine('deposit', received, 'REFUND'), feeName: '押金' }],
        deductLines: [{ ...settlementLine('unpaid_debt', owed, 'DEDUCT'), feeName: '欠款' }],
      },
    }) });
    apiRequest.mockResolvedValueOnce(trial(original, '3200.00', '300.00'))
      .mockResolvedValueOnce(trial(refreshed, '3300.00', '200.00'))
      .mockRejectedValueOnce(new Error('资金已变化，请重新试算'));
    await renderModal(CONTRACT_V2);
    await settle();
    await setInputValue(settlementAmountInput(host, '押金'), '190.00');
    await setInputValue(settlementAmountInput(host, '欠款'), '150.00');
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['checkout-preview-v2'] }); });
    await settle();
    await clickText(host, '确定');
    expect(apiRequest).toHaveBeenLastCalledWith(`/api/v1/contracts/${CONTRACT.id}/checkout?previewBillLineKeys=${original}`,
      expect.objectContaining({ body: expect.objectContaining({
        settlementRefundLines: [expect.objectContaining({ amount: '190.00', manuallyEdited: true })],
        settlementDeductLines: [expect.objectContaining({ amount: '150.00', manuallyEdited: true })],
      }) }));
  });

  it('可删除非最后一行；最后一行只能改额，两侧小计、净额方向与提交行一致', async () => {
    const deposit = { ...settlementLine('deposit', '100.00', 'REFUND'), feeName: '押金' };
    const prepaid = { ...settlementLine('prepaid_electricity', '5.00', 'REFUND'), feeName: '预存电费' };
    const debt = { ...settlementLine('unpaid_debt', '90.00', 'DEDUCT'), feeName: '欠款' };
    apiRequest.mockResolvedValueOnce({ data: makePreview({
      previewBillLineKeys: 'unpaid_debt,deposit',
      settlement: {
        moneyVisible: true, refundLines: [deposit, prepaid], deductLines: [debt],
        refundTotal: '105.00', deductTotal: '90.00', settlementDisplayTotal: '-15.00',
      },
    }) }).mockResolvedValueOnce({ data: { contractStatus: 'SETTLED_CLOSED' } });
    await renderModal(CONTRACT_V2);
    await settle();

    function removeButton(feeName: string) {
      const button = host.querySelector<HTMLButtonElement>(`button[aria-label="删除结算行：${feeName}"]`);
      if (!button) throw new Error(`找不到删除按钮：${feeName}`);
      return button;
    }

    expect(removeButton('欠款').disabled).toBe(true);
    expect(removeButton('预存电费').disabled).toBe(false);
    await act(async () => removeButton('预存电费').click());
    expect(settlementSectionTitle(host, '收 应退还租客')).toBe('收 应退还租客：¥100.00');
    expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：-10.00元（应退给租客10.00元）');
    expect(removeButton('押金').disabled).toBe(true);
    await act(async () => removeButton('押金').click());
    expect(settlementRowCount(host)).toBe(2);
    expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：-10.00元（应退给租客10.00元）');

    const amount = settlementAmountInput(host, '押金');
    await setInputValue(amount, '');
    expect(buttonByText(host, '确定').disabled).toBe(true);
    await setInputValue(amount, '0.00');
    expect(settlementSectionTitle(host, '收 应退还租客')).toBe('收 应退还租客：¥0.00');
    expect(settlementSectionTitle(host, '收 应扣除租客')).toBe('收 应扣除租客：¥90.00');
    expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：90.00元（租客还需补交）');
    await clickText(host, '确定');
    expect(apiRequest).toHaveBeenLastCalledWith(
      `/api/v1/contracts/${CONTRACT.id}/checkout?previewBillLineKeys=unpaid_debt%2Cdeposit`,
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({
          settlementRefundLines: [{ ...deposit, amount: '0.00', manuallyEdited: true, comment: '（手改）' }],
          settlementDeductLines: [debt],
        }),
      }),
    );
  });

  it.each(['REFUND', 'DEDUCT'] as const)('%s：删除默认行、清空输入重试算，再加零元行，合计和提交仍保留回显行', async (side) => {
    const refundSide = side === 'REFUND';
    const deposit = { ...settlementLine('deposit', '100.00', 'REFUND'), feeName: '押金' };
    const debt = { ...settlementLine('unpaid_debt', '90.00', 'DEDUCT'), feeName: '欠款' };
    const temporary = refundSide
      ? { ...settlementLine('prepaid_electricity', '6.00', side), feeName: '预存电费' }
      : { ...settlementLine('penalty', '10.00', side), feeName: '违约金' };
    apiRequest.mockImplementation(async (path: string) => {
      if (!path.includes('checkout-preview')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      const hasInput = searchParams(path).has(refundSide ? 'prepaidElectricityQuantity' : 'penaltyAmount');
      return { data: makePreview({
        previewBillLineKeys: 'unpaid_debt,deposit',
        settlement: {
          moneyVisible: true,
          refundLines: refundSide && hasInput ? [deposit, temporary] : [deposit],
          deductLines: !refundSide && hasInput ? [debt, temporary] : [debt],
        },
      }) };
    });
    await renderModal(CONTRACT_V2);
    await settle();
    if (!refundSide) await clickText(host, '违约退房');
    const input = inputByLabel(host, refundSide ? '预存电量剩余（度）' : '违约盈利（元）');
    await setInputValue(input, '10');
    await wait(450);
    await settle();
    const removed = refundSide ? deposit : debt;
    const selector = `button[aria-label="删除结算行：${removed.feeName}"]`;
    expect(settlementAmountInput(host, temporary.feeName).value).toBe(temporary.amount);
    await act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
    expect(host.querySelector(selector)).toBeNull();

    await setInputValue(input, '');
    await wait(450);
    await settle();
    function expectDefaultAmounts() {
      expect(settlementAmountInput(host, '押金').value).toBe('100.00');
      expect(settlementAmountInput(host, '欠款').value).toBe('90.00');
      expect(settlementSectionTitle(host, '收 应退还租客')).toBe('收 应退还租客：¥100.00');
      expect(settlementSectionTitle(host, '收 应扣除租客')).toBe('收 应扣除租客：¥90.00');
      expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：-10.00元（应退给租客10.00元）');
    }
    expect(settlementRowCount(host)).toBe(2);
    expectDefaultAmounts();
    await clickText(host, refundSide ? '+ 添加退还费用' : '+ 添加应扣费用');
    const added = {
      ...settlementLine(`custom-${side.toLowerCase()}-1`, '0.00', side), feeName: refundSide ? '其他退还' : '其他扣款',
    };
    expect(settlementRowCount(host)).toBe(3);
    expect(settlementAmountInput(host, added.feeName).value).toBe('0.00');
    expectDefaultAmounts();
    await clickText(host, '确定');
    expect(apiRequest).toHaveBeenLastCalledWith(
      `/api/v1/contracts/${CONTRACT.id}/checkout?previewBillLineKeys=unpaid_debt%2Cdeposit`,
      expect.objectContaining({ method: 'POST', body: expect.objectContaining({
        settlementRefundLines: refundSide ? [deposit, added] : [deposit],
        settlementDeductLines: refundSide ? [debt] : [debt, added],
      }) }),
    );
  });

  /**
   * 修改日期后新试算挂起期间，弹窗必须仍是 v2、日期输入框不能被卸载。
   * 分别覆盖「合同自带 lifecycleVersion」和「靠首次试算锁存」两种来源。
   */
  async function expectStaysV2WhilePreviewPending(contract: ContractCheckoutTarget) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-15T08:00:00Z'));
    let v2RequestCount = 0;
    let releasePendingPreview: (() => void) | null = null;
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) {
        if (searchParams(path).has('checkoutNature')) {
          v2RequestCount += 1;
          if (v2RequestCount === 1) return { data: makePreview() };
          return new Promise((resolve) => {
            releasePendingPreview = () => resolve({ data: makePreview({ netRefundOrCollect: '-999.00' }) });
          });
        }
        return { data: makePreview() };
      }
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });

    await renderModal(contract);
    await settle();

    const heading = () => host.querySelector('h3')?.textContent?.trim();
    expect(heading()).toBe('租客退房 — HT-测试-勿用-049');
    expect(previewCalls().filter((c) => searchParams(c.path).has('checkoutNature'))).toHaveLength(1);
    const date = dateInput(host);
    expect(date.value).not.toBe('2026-12-01');

    await setInputValue(date, '2026-12-01');
    // 等待日期防抖窗口过去，新的 v2 试算请求发出并挂起。
    await wait(450);

    expect(v2RequestCount).toBe(2);
    expect(typeof releasePendingPreview).toBe('function');
    expect(heading()).toBe('租客退房 — HT-测试-勿用-049');
    expect(host.textContent).not.toContain('步骤 1/2');
    expect(dateInput(host)).toBe(date);

    await act(async () => {
      releasePendingPreview?.();
      await Promise.resolve();
    });
    await settle();

    expect(heading()).toBe('租客退房 — HT-测试-勿用-049');
    expect(host.textContent).not.toContain('步骤 1/2');
    expect(dateInput(host)).toBe(date);
    expect(dateInput(host).value).toBe('2026-12-01');
  }

  it('a1. 合同自带 lifecycleVersion:2 时首屏即 v2、全程只发带 checkoutNature 的试算，改日期挂起期间保留上次结算', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-15T08:00:00Z'));
    let releaseFirstPreview: (() => void) | null = null;
    let releaseNextPreview: (() => void) | null = null;
    let v2RequestCount = 0;
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) {
        if (!searchParams(path).has('checkoutNature')) throw new Error(`不应发只带日期的试探请求：${path}`);
        v2RequestCount += 1;
        if (v2RequestCount === 1) {
          return new Promise((resolve) => {
            releaseFirstPreview = () => resolve({ data: makePreview() });
          });
        }
        return new Promise((resolve) => {
          releaseNextPreview = () =>
            resolve({ data: makePreview({ settlement: previewSettlement('2389.96') }) });
        });
      }
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });

    await renderModal(CONTRACT_V2);
    await act(async () => {
      await Promise.resolve();
    });

    // 首次渲染、任何试算返回前，合同自带版本就直接是 v2 标题。
    expect(host.querySelector('h3')?.textContent?.trim()).toBe('租客退房 — HT-测试-勿用-049');
    expect(v2RequestCount).toBe(1);
    expect(typeof releaseFirstPreview).toBe('function');
    expect(host.textContent).not.toContain('正在加载退房试算');

    await act(async () => {
      releaseFirstPreview?.();
      await Promise.resolve();
    });
    await settle();

    // 上一次试算的基线：两条折叠标题、合计文案、结算行数量。
    expect(settlementSectionTitle(host, '收 应退还租客')).toBe('收 应退还租客：¥2289.96');
    expect(settlementSectionTitle(host, '收 应扣除租客')).toBe('收 应扣除租客：¥0.00');
    expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：-2289.96元（应退给租客2289.96元）');
    expect(settlementRowCount(host)).toBe(2);

    const date = dateInput(host);
    expect(date.value).toBe('2026-03-15');
    await setInputValue(date, '2026-12-01');
    // 等待日期防抖窗口过去，新的 v2 试算请求发出并挂起。
    await wait(450);

    // 挂起期间必须仍是上一次试算结果，不能回退成空数据/0.00。
    expect(v2RequestCount).toBe(2);
    expect(typeof releaseNextPreview).toBe('function');
    expect(settlementSectionTitle(host, '收 应退还租客')).toBe('收 应退还租客：¥2289.96');
    expect(settlementSectionTitle(host, '收 应扣除租客')).toBe('收 应扣除租客：¥0.00');
    expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：-2289.96元（应退给租客2289.96元）');
    expect(settlementRowCount(host)).toBe(2);
    expect(buttonByText(host, '确定').disabled).toBe(true);
    expect(dateInput(host)).toBe(date);
    expect(dateInput(host).value).toBe('2026-12-01');

    // 新试算返回不同 settlement 后，标题、合计与行数一起更新。
    await act(async () => {
      releaseNextPreview?.();
      await Promise.resolve();
    });
    await settle();

    expect(settlementSectionTitle(host, '收 应退还租客')).toBe('收 应退还租客：¥2389.96');
    expect(settlementSectionTitle(host, '收 应扣除租客')).toBe('收 应扣除租客：¥0.00');
    expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：-2389.96元（应退给租客2389.96元）');
    expect(settlementRowCount(host)).toBe(2);
    expect(buttonByText(host, '确定').disabled).toBe(false);

    // 全程请求路径精确比较：没有任何只带日期的试探请求。
    expect(calls.map((call) => call.path)).toEqual([
      `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=2026-03-15&checkoutNature=NORMAL`,
      `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=2026-12-01&checkoutNature=NORMAL`,
    ]);
    expect(previewCalls().map((call) => searchParams(call.path).has('checkoutNature'))).toEqual([
      true,
      true,
    ]);
  });

  it('a2. 合同未带版本时靠首次试算锁存 v2，改日期等待试算期间不切旧版、日期输入框不重挂', async () => {
    await expectStaysV2WhilePreviewPending(CONTRACT);
  });

  it('b. 试算返回新结算后，用户输入与手工改过的结算行都保留', async () => {
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) {
        const params = searchParams(path);
        const prepaid = params.get('prepaidElectricityQuantity');
        const penalty = params.get('penaltyAmount');
        const changed = prepaid === '99.00' || penalty === '600.00';
        return {
          data: makePreview({
            settlement: previewSettlement(changed ? '120.00' : '100.00'),
          }),
        };
      }
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });

    await renderModal(CONTRACT_V2);
    await settle();

    // 用户手工改一条结算行金额。
    const amount = settlementAmountInput(host, '测试-勿用 租金');
    await setInputValue(amount, '88.00');
    expect(amount.value).toBe('88.00');

    await clickText(host, '违约退房');
    await setInputValue(inputByLabel(host, '预存电量剩余（度）'), '99');
    await setInputValue(inputByLabel(host, '违约盈利（元）'), '600');
    await wait(450);
    await settle();

    expect(inputByLabel(host, '预存电量剩余（度）').value).toBe('99');
    expect(inputByLabel(host, '违约盈利（元）').value).toBe('600');
    expect(settlementAmountInput(host, '测试-勿用 租金').value).toBe('88.00');
  });

  it('c. 连续按键只触发一次试算，参数为 normalizeMoneyInput 后的 123.00', async () => {
    vi.useFakeTimers();
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) return { data: makePreview() };
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });

    await renderModal(CONTRACT_V2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    const prepaid = inputByLabel(host, '预存电量剩余（度）');
    await setInputValue(prepaid, '1');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await setInputValue(prepaid, '12');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await setInputValue(prepaid, '123');
    // 还在防抖窗口内：不应产生带预存电量参数的请求。
    expect(previewCalls().filter((call) => searchParams(call.path).has('prepaidElectricityQuantity'))).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    const prepaidRequests = previewCalls().filter((call) => searchParams(call.path).has('prepaidElectricityQuantity'));
    expect(prepaidRequests).toHaveLength(1);
    expect(searchParams(prepaidRequests[0]!.path).get('prepaidElectricityQuantity')).toBe('123.00');

    await clickText(host, '违约退房');
    const penalty = inputByLabel(host, '违约盈利（元）');
    await setInputValue(penalty, '1');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await setInputValue(penalty, '12');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await setInputValue(penalty, '123');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    const penaltyRequests = previewCalls().filter((call) => searchParams(call.path).has('penaltyAmount'));
    expect(penaltyRequests).toHaveLength(1);
    expect(searchParams(penaltyRequests[0]!.path).get('penaltyAmount')).toBe('123.00');
  });

  it('d. 提交请求体使用用户最后输入的即时值', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-15T08:00:00Z'));
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) return { data: makePreview() };
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });

    await renderModal(CONTRACT_V2);
    await settle();

    await clickText(host, '违约退房');
    await setInputValue(dateInput(host), '2026-12-01');
    await setInputValue(inputByLabel(host, '预存电量剩余（度）'), '123');
    await setInputValue(inputByLabel(host, '违约盈利（元）'), '600');
    // 试算还没跟上即时输入时「确定」必须禁用，避免按旧试算结果提交。
    expect(buttonByText(host, '确定').disabled).toBe(true);
    await wait(450);
    await settle();

    const confirm = buttonByText(host, '确定');
    expect(confirm.disabled).toBe(false);
    await clickText(host, '确定');
    await settle();

    const checkoutCalls = postCalls('/checkout');
    expect(checkoutCalls).toHaveLength(1);
    const body = checkoutCalls[0]!.body as Record<string, unknown>;
    expect(body.actualCheckoutDate).toBe('2026-12-01');
    expect(body.penaltyAmount).toBe('600.00');
    expect(body.checkoutNature).toBe('BREACH');
    expect(body.prepaidElectricity).toEqual({ quantity: '123.00', unitPrice: '0.60' });
  });

  it('e. 房东合同即使 lifecycleVersion:2 也仍走旧版退房流程', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-15T08:00:00Z'));
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) {
        return {
          data: {
            contractId: CONTRACT.id,
            depositHeld: '600.00',
            proratedRentAmount: '0.00',
            unpaidBillsTotal: '0.00',
            netRefundOrCollect: '600.00',
            checkoutAuditRequired: false,
          },
        };
      }
      return { data: {} };
    });

    await renderModal({ ...CONTRACT, rentType: 'LANDLORD_PAYABLE', lifecycleVersion: 2 });
    await settle();

    expect(host.querySelector('h3')?.textContent?.trim()).toBe(
      '步骤 1/2：退房清算试算 — HT-测试-勿用-049',
    );
    expect(host.textContent).not.toContain('租客退房 —');
    // 弹窗默认退房日期为 new Date().toISOString().slice(0, 10)，上面已把系统时间固定在 2026-03-15。
    expect(inputByLabel(host, '实际退房日').value).toBe('2026-03-15');
    // 房东合同只发「只带日期」的旧版试算，不应再发带 checkoutNature 的 v2 试算。
    expect(calls.map((call) => call.path)).toEqual([
      `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=2026-03-15`,
    ]);
    vi.useRealTimers();
  });

  it('f. 合同未带版本且首次试算未返回时显示加载态，不先渲染旧版向导', async () => {
    let releasePreview: (() => void) | null = null;
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) {
        return new Promise((resolve) => {
          releasePreview = () => resolve({ data: makePreview() });
        });
      }
      return { data: {} };
    });

    await renderModal(CONTRACT);
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.querySelector('h3')?.textContent?.trim()).toBe('退房清算试算 — HT-测试-勿用-049');
    const loading = Array.from(host.querySelectorAll('p')).find(
      (el) => el.textContent?.trim() === '正在加载退房试算…',
    );
    expect(loading?.textContent).toBe('正在加载退房试算…');
    expect(host.textContent).not.toContain('步骤 1/2');

    await act(async () => {
      releasePreview?.();
      await Promise.resolve();
    });
    await settle();

    expect(host.querySelector('h3')?.textContent?.trim()).toBe('租客退房 — HT-测试-勿用-049');
  });

  it('g. 实际退房日、违约金、预存电量各自单独改动：防抖窗口内「确定」禁用，试算返回后启用', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-15T08:00:00Z'));
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) return { data: makePreview() };
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });

    await renderModal(CONTRACT_V2);
    await settle();
    expect(buttonByText(host, '确定').disabled).toBe(false);

    // 只改实际退房日，其余输入不动。
    await setInputValue(dateInput(host), '2026-12-01');
    expect(buttonByText(host, '确定').disabled).toBe(true);
    await wait(450);
    await settle();
    expect(buttonByText(host, '确定').disabled).toBe(false);

    // 违约金输入框只在违约退房时出现；先切过去并等这次性质试算返回。
    await clickText(host, '违约退房');
    await settle();
    expect(buttonByText(host, '确定').disabled).toBe(false);

    // 只改违约金，其余输入不动。
    await setInputValue(inputByLabel(host, '违约盈利（元）'), '600');
    expect(buttonByText(host, '确定').disabled).toBe(true);
    await wait(450);
    await settle();
    expect(buttonByText(host, '确定').disabled).toBe(false);

    // 只改预存电量，其余输入不动。
    await setInputValue(inputByLabel(host, '预存电量剩余（度）'), '99');
    expect(buttonByText(host, '确定').disabled).toBe(true);
    await wait(450);
    await settle();
    expect(buttonByText(host, '确定').disabled).toBe(false);

    const lastPreview = previewCalls().at(-1);
    expect(searchParams(lastPreview!.path).get('prepaidElectricityQuantity')).toBe('99.00');
  });

  it('h. 防抖窗口过后试算请求挂起期间「确定」保持禁用，resolve 后启用', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-03-15T08:00:00Z'));
    let hangNextPreview = false;
    let releasePendingPreview: (() => void) | null = null;
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) {
        if (hangNextPreview) {
          return new Promise((resolve) => {
            releasePendingPreview = () => resolve({ data: makePreview() });
          });
        }
        return { data: makePreview() };
      }
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });

    await renderModal(CONTRACT_V2);
    await settle();
    expect(buttonByText(host, '确定').disabled).toBe(false);

    // 防抖窗口过后才发出的这次试算请求挂起，期间「确定」应保持禁用。
    hangNextPreview = true;
    await setInputValue(dateInput(host), '2026-12-02');
    await wait(450);
    expect(typeof releasePendingPreview).toBe('function');
    expect(buttonByText(host, '确定').disabled).toBe(true);

    await act(async () => {
      releasePendingPreview?.();
      await Promise.resolve();
    });
    await settle();
    expect(buttonByText(host, '确定').disabled).toBe(false);
  });

  it('i. 用户新增的结算行在服务端返回不同 settlement 后仍保留费用名与金额', async () => {
    apiRequest.mockImplementation(async (path: string, init?: { method?: string; body?: unknown; withIdempotency?: boolean }) => {
      record(path, init);
      if (path.includes('checkout-preview')) {
        const prepaid = searchParams(path).get('prepaidElectricityQuantity');
        return {
          data: makePreview({
            settlement: previewSettlement(prepaid === '99.00' ? '120.00' : '100.00'),
          }),
        };
      }
      if (path.endsWith('/checkout')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
      return { data: {} };
    });

    await renderModal(CONTRACT_V2);
    await settle();

    // 在「应退还」区新增一行并改金额。
    await clickText(host, '+ 添加退还费用');
    await settle();
    expect(settlementRowCount(host)).toBe(3);
    const customAmount = settlementAmountInput(host, '其他退还');
    await setInputValue(customAmount, '66.00');
    expect(settlementAmountInput(host, '其他退还').value).toBe('66.00');
    expect(feeNameText(host, '其他退还')).toBe('其他退还');

    // 改预存电量让服务端返回不同 settlement，新增行必须保留。
    await setInputValue(inputByLabel(host, '预存电量剩余（度）'), '99');
    await wait(450);
    await settle();

    expect(feeNameText(host, '其他退还')).toBe('其他退还');
    expect(settlementAmountInput(host, '其他退还').value).toBe('66.00');
    expect(settlementRowCount(host)).toBe(3);
    // 用户没改过的服务端行照常更新。
    expect(settlementAmountInput(host, '测试-勿用 租金').value).toBe('120.00');
  });

  describe.each(['REFUND', 'DEDUCT'] as const)('%s：删除一条系统结算行后', (side) => {
    const refundSide = side === 'REFUND';
    const deposit = { ...settlementLine('deposit', '100.00', 'REFUND'), feeName: '押金' };
    const debt = { ...settlementLine('unpaid_debt', '90.00', 'DEDUCT'), feeName: '欠款' };
    const otherLine = refundSide
      ? { ...settlementLine('prepaid_electricity', '6.00', side), feeName: '预存电费' }
      : { ...settlementLine('penalty', '10.00', side), feeName: '违约金' };
    const inputLabel = refundSide ? '预存电量剩余（度）' : '违约盈利（元）';
    const removedSelector = `button[aria-label="删除结算行：${refundSide ? '押金' : '欠款'}"]`;
    const repreviewedAmount = refundSide ? '12.00' : '20.00';

    beforeEach(async () => {
      apiRequest.mockImplementation(async (path: string) => {
        if (!path.includes('checkout-preview')) return { data: { contractStatus: 'SETTLED_CLOSED' } };
        const input = searchParams(path).get(refundSide ? 'prepaidElectricityQuantity' : 'penaltyAmount');
        const line = { ...otherLine, amount: input === '20.00' ? repreviewedAmount : otherLine.amount };
        return { data: makePreview({
          previewBillLineKeys: 'unpaid_debt,deposit',
          settlement: {
            moneyVisible: true,
            refundLines: refundSide && input ? [deposit, line] : [deposit],
            deductLines: !refundSide && input ? [line, debt] : [debt],
          },
        }) };
      });
      await renderModal(CONTRACT_V2);
      await settle();
      if (!refundSide) await clickText(host, '违约退房');
      await setInputValue(inputByLabel(host, inputLabel), '10');
      await wait(450);
      await settle();
      expect(settlementAmountInput(host, otherLine.feeName).value).toBe(otherLine.amount);
      const remove = host.querySelector<HTMLButtonElement>(removedSelector)!;
      expect(remove.disabled).toBe(false);
      await act(async () => remove.click());
      expect(host.querySelector(removedSelector)).toBeNull();
    });

    async function expectVisibleAndSubmitted(line: SettlementLineRow, net: string) {
      expect(host.querySelector(removedSelector)).toBeNull();
      expect(settlementRowCount(host)).toBe(2);
      expect(settlementAmountInput(host, line.feeName).value).toBe(line.amount);
      expect(settlementSectionTitle(host, '收 应退还租客')).toBe(`收 应退还租客：¥${refundSide ? line.amount : deposit.amount}`);
      expect(settlementSectionTitle(host, '收 应扣除租客')).toBe(`收 应扣除租客：¥${refundSide ? debt.amount : line.amount}`);
      expect(settlementTotalText(host)).toBe(`退房结算合计 ⓘ：${net}`);
      expect(buttonByText(host, '确定').disabled).toBe(false);
      await clickText(host, '确定');
      expect(apiRequest).toHaveBeenLastCalledWith(
        `/api/v1/contracts/${CONTRACT.id}/checkout?previewBillLineKeys=unpaid_debt%2Cdeposit`,
        expect.objectContaining({ method: 'POST', body: expect.objectContaining({
          settlementRefundLines: refundSide ? [line] : [deposit],
          settlementDeductLines: refundSide ? [debt] : [line],
        }) }),
      );
    }

    it('另一笔费用从非零重试算到非零，删除、结算方向与提交行一致', async () => {
      await setInputValue(inputByLabel(host, inputLabel), '20');
      await wait(450);
      await settle();
      await expectVisibleAndSubmitted(
        { ...otherLine, amount: repreviewedAmount },
        refundSide ? '78.00元（租客还需补交）' : '-80.00元（应退给租客80.00元）',
      );
    });

    it('手改同侧另一行金额，重试算后仍保留手改值与删除', async () => {
      const amount = refundSide ? '18.00' : '25.00';
      await setInputValue(settlementAmountInput(host, otherLine.feeName), amount);
      expect(host.querySelector(removedSelector)).toBeNull();
      expect(settlementAmountInput(host, otherLine.feeName).value).toBe(amount);
      await setInputValue(inputByLabel(host, inputLabel), '20');
      await wait(450);
      await settle();
      await expectVisibleAndSubmitted(
        { ...otherLine, amount, manuallyEdited: true, comment: '（手改）' },
        refundSide ? '72.00元（租客还需补交）' : '-75.00元（应退给租客75.00元）',
      );
    });
  });

  describe('退房条件失效后不再参与结算（Issue #234）', () => {
    const deposit = { ...settlementLine('deposit', '100.00', 'REFUND'), feeName: '押金' };
    const debt = { ...settlementLine('unpaid_debt', '90.00', 'DEDUCT'), feeName: '欠款' };
    const prepaid = { ...settlementLine('prepaid_electricity', '12.00', 'REFUND'), feeName: '预存电费' };
    const penalty = { ...settlementLine('penalty', '20.00', 'DEDUCT'), feeName: '违约金' };
    const contractB = {
      ...CONTRACT_V2,
      id: 'c-2',
      contractNo: '测试-勿用 合同B',
      counterpartyNameSnapshot: '测试-勿用 租客B',
      version: 5,
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-03-15T08:00:00Z'));
      apiRequest.mockImplementation(async (path: string, init?: Parameters<typeof record>[1]) => {
        record(path, init);
        if (init?.method === 'POST') return { data: { contractStatus: 'SETTLED_CLOSED' } };
        const url = new URL(path, 'http://local');
        const electricityLine = url.searchParams.get('prepaidElectricityUnitPrice') === '0.75'
          ? { ...prepaid, amount: '15.00' }
          : prepaid;
        // 模拟现有接口：只要请求带了费用参数就生成该行。
        return { data: makePreview({
          contractId: url.pathname.split('/').at(-2),
          depositHeld: deposit.amount,
          unpaidBillsTotal: debt.amount,
          previewBillLineKeys: 'unpaid_debt,deposit',
          settlement: {
            moneyVisible: true,
            refundLines: url.searchParams.has('prepaidElectricityQuantity') ? [deposit, electricityLine] : [deposit],
            deductLines: url.searchParams.has('penaltyAmount') ? [penalty, debt] : [debt],
          },
        }) };
      });
    });

    async function expectRefundCheckout(target: ContractCheckoutTarget, date: string, nature: string) {
      expect(settlementSectionTitle(host, '收 应退还租客')).toBe('收 应退还租客：¥100.00');
      expect(settlementSectionTitle(host, '收 应扣除租客')).toBe('收 应扣除租客：¥90.00');
      expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：-10.00元（应退给租客10.00元）');
      expect(settlementRowCount(host)).toBe(2);
      expect(host.textContent).not.toContain('预存电费');
      expect(host.textContent).not.toContain('违约金');
      expect(buttonByText(host, '确定').disabled).toBe(false);
      await clickText(host, '确定');
      expect(calls.filter((call) => call.method === 'POST')).toEqual([{
        path: `/api/v1/contracts/${target.id}/checkout?previewBillLineKeys=unpaid_debt%2Cdeposit`,
        method: 'POST',
        withIdempotency: true,
        body: {
          actualCheckoutDate: date,
          checkoutTypeCode: 'normal_expire',
          checkoutNature: nature,
          settlementRefundLines: [deposit],
          settlementDeductLines: [debt],
          version: target.version,
        },
      }]);
    }

    it.each([
      { action: '关闭 A 后打开 B', close: true, target: contractB, price: '0.60', electricity: '12.00' },
      { action: '直接从 A 切到 B', close: false, target: contractB, price: '0.75', electricity: '15.00' },
      { action: '关闭后重开 A', close: true, target: CONTRACT_V2, price: '0.75', electricity: '15.00' },
    ])('$action：新表单第一次试算、页面和提交均与上次输入隔离', async ({ close, target, price, electricity }) => {
      const onClose = vi.fn();
      async function show(contract: ContractCheckoutTarget | null) {
        await act(async () => {
          root.render(
            <QueryClientProvider client={queryClient}>
              <ContractCheckoutModal contract={contract} onClose={onClose} onCompleted={() => undefined} />
            </QueryClientProvider>,
          );
        });
      }

      await show(CONTRACT_V2);
      await settle();
      await setInputValue(dateInput(host), '2026-03-20');
      await clickText(host, '违约退房');
      await clickText(host, '正常到期退房');
      await clickText(document.body, '租客提前退房');
      await setInputValue(inputByLabel(host, '违约盈利（元）'), '20');
      await setInputValue(inputByLabel(host, '预存电量剩余（度）'), '20');
      await setInputValue(inputByLabel(host, '电价（元/度）'), price);
      await wait(450);
      await settle();
      expect(searchParams(previewCalls().at(-1)!.path)).toEqual(new URLSearchParams({
        actualCheckoutDate: '2026-03-20',
        checkoutNature: 'BREACH',
        penaltyAmount: '20.00',
        prepaidElectricityQuantity: '20.00',
        prepaidElectricityUnitPrice: price,
      }));
      expect(settlementAmountInput(host, '预存电费').value).toBe(electricity);
      await setInputValue(settlementAmountInput(host, '押金'), '80.00');
      await clickText(host, '+ 添加应扣费用');

      if (close) {
        await clickText(host, '关闭');
        expect(onClose).toHaveBeenCalledOnce();
        await show(null);
        expect(host.querySelector('h3')).toBeNull();
      }
      const start = previewCalls().length;
      vi.setSystemTime(new Date('2026-03-16T08:00:00Z'));
      await show(target);
      await settle();
      expect(previewCalls().slice(start).map(({ path }) => path)).toEqual([
        `/api/v1/contracts/${target.id}/checkout-preview?actualCheckoutDate=2026-03-16&checkoutNature=NORMAL`,
      ]);
      expect(host.querySelector('h3')?.textContent).toBe(`租客退房 — ${target.contractNo}`);
      expect(dateInput(host).value).toBe('2026-03-16');
      expect(host.querySelector('[role="combobox"]')?.textContent?.trim()).toBe('正常到期退房');
      expect(inputByLabel(host, '预存电量剩余（度）').value).toBe('');
      expect(inputByLabel(host, '电价（元/度）').value).toBe('0.60');
      expect(host.textContent).not.toContain('违约盈利（元）');
      expect(host.textContent).not.toContain('其他扣款');
      await expectRefundCheckout(target, '2026-03-16', 'NORMAL');
    });

    it.each([
      { label: '正常退房', nature: 'NORMAL' },
      { label: '没有签成', nature: 'NO_DEAL' },
    ])('从违约退房切到「$label」：试算和提交无违约金额或手改行，切回为空', async ({ label, nature }) => {
      await renderModal(CONTRACT_V2);
      await settle();
      await clickText(host, '违约退房');
      await setInputValue(inputByLabel(host, '违约盈利（元）'), '20');
      await wait(450);
      await settle();
      expect(searchParams(previewCalls().at(-1)!.path).get('penaltyAmount')).toBe('20.00');
      expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：10.00元（租客还需补交）');
      await setInputValue(settlementAmountInput(host, '违约金'), '25.00');
      expect(settlementAmountInput(host, '违约金').value).toBe('25.00');

      const start = previewCalls().length;
      await clickText(host, label);
      expect(host.textContent).not.toContain('违约盈利（元）');
      expect(host.textContent).not.toContain('违约金');
      await settle();
      expect(previewCalls().slice(start).map(({ path }) => path)).toEqual([
        `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=2026-03-15&checkoutNature=${nature}`,
      ]);
      await expectRefundCheckout(CONTRACT_V2, '2026-03-15', nature);

      await clickText(host, '违约退房');
      await settle();
      expect(inputByLabel(host, '违约盈利（元）').value).toBe('');
      expect(searchParams(previewCalls().at(-1)!.path).get('checkoutNature')).toBe('BREACH');
      expect(searchParams(previewCalls().at(-1)!.path).has('penaltyAmount')).toBe(false);
      expect(host.textContent).not.toContain('违约金');
    });

    it('两次无违约金额的试算尚未返回时，立即切回违约也不回显旧违约金', async () => {
      await renderModal(CONTRACT_V2);
      await settle();
      const releasePreviews: Array<() => void> = [];
      function holdPreview(path: string, init?: Parameters<typeof record>[1]) {
        record(path, init);
        return new Promise((resolve) => {
          releasePreviews.push(() => resolve({ data: makePreview({
            previewBillLineKeys: 'unpaid_debt,deposit',
            settlement: { moneyVisible: true, refundLines: [deposit], deductLines: [debt] },
          }) }));
        });
      }
      apiRequest.mockImplementationOnce(holdPreview);
      await clickText(host, '违约退房');
      await setInputValue(inputByLabel(host, '违约盈利（元）'), '20');
      await wait(450);
      await settle();
      expect(settlementAmountInput(host, '违约金').value).toBe('20.00');

      apiRequest.mockImplementationOnce(holdPreview);
      await clickText(host, '没有签成');
      await clickText(host, '违约退房');
      expect(releasePreviews).toHaveLength(2);
      expect(inputByLabel(host, '违约盈利（元）').value).toBe('');
      expect(host.textContent).not.toContain('违约金');
      expect(buttonByText(host, '确定').disabled).toBe(true);
      expect(previewCalls().map(({ path }) => path)).toEqual([
        `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=2026-03-15&checkoutNature=NORMAL`,
        `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=2026-03-15&checkoutNature=BREACH`,
        `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=2026-03-15&checkoutNature=BREACH&penaltyAmount=20.00`,
        `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=2026-03-15&checkoutNature=NO_DEAL`,
      ]);

      await act(async () => {
        for (const release of releasePreviews) release();
      });
      await settle();
      await expectRefundCheckout(CONTRACT_V2, '2026-03-15', 'BREACH');
    });

    it('清空电量后，单独改电价不会试算或提交已失效的手改预存电费', async () => {
      await renderModal(CONTRACT_V2);
      await settle();
      const quantity = inputByLabel(host, '预存电量剩余（度）');
      await setInputValue(quantity, '20');
      await wait(450);
      await settle();
      expect(settlementAmountInput(host, '预存电费').value).toBe('12.00');
      await setInputValue(settlementAmountInput(host, '预存电费'), '18.00');
      expect(settlementAmountInput(host, '预存电费').value).toBe('18.00');
      await setInputValue(quantity, '');
      await wait(450);
      await settle();
      expect(previewCalls().at(-1)!.path).toBe(
        `/api/v1/contracts/${CONTRACT.id}/checkout-preview?actualCheckoutDate=2026-03-15&checkoutNature=NORMAL`,
      );

      const previewCount = previewCalls().length;
      await setInputValue(inputByLabel(host, '电价（元/度）'), '0.75');
      await wait(450);
      await settle();
      expect(previewCalls()).toHaveLength(previewCount);
      await expectRefundCheckout(CONTRACT_V2, '2026-03-15', 'NORMAL');
    });
  });

  describe('改实际退房日后的结算草稿（Issue #234）', () => {
    const midPeriod = '2026-04-15';
    const periodEnd = '2026-04-30';

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(`${midPeriod}T08:00:00Z`));
    });

    async function showSettlement(previewForDate: (date: string | null) => {
      refundLines: SettlementLineRow[];
      deductLines: SettlementLineRow[];
    }) {
      apiRequest.mockImplementation(async (path: string, init?: Parameters<typeof record>[1]) => {
        record(path, init);
        if (init?.method === 'POST') return { data: { contractStatus: 'SETTLED_CLOSED' } };
        const settlement = previewForDate(searchParams(path).get('actualCheckoutDate'));
        return { data: makePreview({
          previewBillLineKeys: [...settlement.deductLines, ...settlement.refundLines].map((line) => line.key).join(','),
          settlement: { moneyVisible: true, ...settlement },
        }) };
      });
      await renderModal(CONTRACT_V2);
      await settle();
    }

    it.each([
      { key: 'remaining_rent', feeName: '测试-勿用 剩余房租', side: 'REFUND', nextDate: periodEnd },
      { key: 'remaining_property_mgmt', feeName: '测试-勿用 物管费', side: 'REFUND', nextDate: periodEnd },
      { key: 'extra-refund-0', feeName: '测试-勿用 未住账期已收', side: 'REFUND', nextDate: '2026-05-30' },
      { key: 'unpaid_debt', feeName: '测试-勿用 欠款', side: 'DEDUCT', nextDate: '2026-04-10' },
    ] as const)('改日期后不显示也不提交已失效的手改行：$feeName', async ({ key, feeName, side, nextDate }) => {
      const line = { ...settlementLine(key, '150.00', side), feeName };
      await showSettlement((date) => ({
        refundLines: date === midPeriod && side === 'REFUND' ? [line] : [],
        deductLines: date === midPeriod && side === 'DEDUCT' ? [line] : [],
      }));
      const amount = settlementAmountInput(host, feeName);
      expect(amount.value).toBe('150.00');
      await setInputValue(amount, '100.00');
      expect(settlementTotalText(host)).toBe(side === 'REFUND'
        ? '退房结算合计 ⓘ：-100.00元（应退给租客100.00元）'
        : '退房结算合计 ⓘ：100.00元（租客还需补交）');

      await setInputValue(dateInput(host), nextDate);
      expect(buttonByText(host, '确定').disabled).toBe(true);
      await wait(450);
      await settle();

      expect(searchParams(previewCalls().at(-1)!.path).get('actualCheckoutDate')).toBe(nextDate);
      expect(host.textContent).not.toContain(feeName);
      expect(settlementSectionTitle(host, '收 应退还租客')).toBe('收 应退还租客：¥0.00');
      expect(settlementSectionTitle(host, '收 应扣除租客')).toBe('收 应扣除租客：¥0.00');
      expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：0.00元');
      expect(buttonByText(host, '确定').disabled).toBe(false);
      await clickText(host, '确定');
      expect(apiRequest).toHaveBeenLastCalledWith(
        `/api/v1/contracts/${CONTRACT.id}/checkout?previewBillLineKeys=`,
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({
            actualCheckoutDate: nextDate,
            settlementRefundLines: [],
            settlementDeductLines: [],
          }),
        }),
      );
    });

    it('改日期保留两侧新增行和仍适用的手改行，已失效的行重新出现时使用新试算金额', async () => {
      const deposit = { ...settlementLine('deposit', '40.00', 'REFUND'), feeName: '测试-勿用 押金' };
      const remainingRent = { ...settlementLine('remaining_rent', '150.00', 'REFUND'), feeName: '测试-勿用 剩余房租' };
      const penultimateDay = '2026-04-29';
      const freshRent = { ...remainingRent, amount: '10.00' };
      await showSettlement((date) => ({
        refundLines: date === periodEnd ? [deposit] : [deposit, date === penultimateDay ? freshRent : remainingRent],
        deductLines: [],
      }));
      await setInputValue(settlementAmountInput(host, deposit.feeName), '20.00');
      await setInputValue(settlementAmountInput(host, remainingRent.feeName), '100.00');
      await clickText(host, '+ 添加退还费用');
      await setInputValue(settlementAmountInput(host, '其他退还'), '66.00');
      await clickText(host, '+ 添加应扣费用');
      await setInputValue(settlementAmountInput(host, '其他扣款'), '16.00');

      await setInputValue(dateInput(host), periodEnd);
      await wait(450);
      await settle();
      expect(host.textContent).not.toContain(remainingRent.feeName);
      expect(settlementAmountInput(host, '其他退还').value).toBe('66.00');
      expect(settlementAmountInput(host, '其他扣款').value).toBe('16.00');
      expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：-70.00元（应退给租客70.00元）');

      await setInputValue(dateInput(host), penultimateDay);
      await wait(450);
      await settle();
      expect(settlementAmountInput(host, remainingRent.feeName).value).toBe('10.00');
      expect(settlementSectionTitle(host, '收 应退还租客')).toBe('收 应退还租客：¥96.00');
      expect(settlementSectionTitle(host, '收 应扣除租客')).toBe('收 应扣除租客：¥16.00');
      expect(settlementTotalText(host)).toBe('退房结算合计 ⓘ：-80.00元（应退给租客80.00元）');
      await clickText(host, '确定');
      expect(apiRequest).toHaveBeenLastCalledWith(
        `/api/v1/contracts/${CONTRACT.id}/checkout?previewBillLineKeys=deposit%2Cremaining_rent`,
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({
            actualCheckoutDate: penultimateDay,
            settlementRefundLines: [
              { ...deposit, amount: '20.00', manuallyEdited: true, comment: '（手改）' },
              freshRent,
              { ...settlementLine('custom-refund-1', '66.00', 'REFUND'), feeName: '其他退还', manuallyEdited: true, comment: '（手改）' },
            ],
            settlementDeductLines: [
              { ...settlementLine('custom-deduct-2', '16.00', 'DEDUCT'), feeName: '其他扣款', manuallyEdited: true, comment: '（手改）' },
            ],
          }),
        }),
      );
    });
  });
});

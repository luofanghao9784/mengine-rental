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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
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
      refundLines: [settlementLine('refund-rent', '100.00', 'REFUND')],
      deductLines: [settlementLine('deduct-energy', '0.00', 'DEDUCT')],
    },
    ...overrides,
  };
}

function previewSettlement(amount: string) {
  return {
    moneyVisible: true,
    settlementDisplayTotal: '-2389.96',
    refundTotal: '2389.96',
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

function Harness({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('租客退房弹窗：稳定形态、输入保留与防抖（Issue #49）', () => {
  let host: HTMLDivElement;
  let root: Root;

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
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  async function renderModal(contract: ContractCheckoutTarget) {
    await act(async () => {
      root.render(
        <Harness>
          <ContractCheckoutModal contract={contract} onClose={() => undefined} onCompleted={() => undefined} />
        </Harness>,
      );
    });
  }

  /**
   * 修改日期后新试算挂起期间，弹窗必须仍是 v2、日期输入框不能被卸载。
   * 分别覆盖「合同自带 lifecycleVersion」和「靠首次试算锁存」两种来源。
   */
  async function expectStaysV2WhilePreviewPending(contract: ContractCheckoutTarget) {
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

  it('a1. 合同自带 lifecycleVersion:2 时，改日期等待试算期间不切旧版、日期输入框不重挂', async () => {
    await expectStaysV2WhilePreviewPending(CONTRACT_V2);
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
});
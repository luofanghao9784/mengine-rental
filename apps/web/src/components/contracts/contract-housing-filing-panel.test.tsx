// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HousingFilingView } from '@mengine/contracts';
import { ApiClientError } from '@/lib/api';
import { ContractHousingFilingPanel } from './contract-housing-filing-panel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => {
  class MockApiClientError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return { apiRequest, ApiClientError: MockApiClientError };
});

const enabledView: HousingFilingView = {
  enabled: true,
  filing: {
    status: 'PENDING_ENTRY', version: 1, acceptedOn: null, finalReviewedOn: null, filedAt: null,
    finalReviewResult: null, finalReviewReason: null,
  },
  canModify: true,
  allowedActions: ['MARK_ENTERED'],
  events: [],
  hasMore: false,
  nextCursor: null,
};

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

function view(overrides: Partial<HousingFilingView> = {}): HousingFilingView {
  return { ...enabledView, ...overrides };
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}


async function choose(el: HTMLSelectElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function render(contractId: string, canEdit = true, authorizationKey = '测试-勿用 门店甲') {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ContractHousingFilingPanel contractId={contractId} canEdit={canEdit} authorizationKey={authorizationKey} sessionEpoch={1} />
      </QueryClientProvider>,
    );
  });
  await flush();
}

function button(label: string) {
  return Array.from(container.querySelectorAll('button')).find((candidate) => candidate.textContent === label);
}

async function clickButton(label: string) {
  await act(async () => button(label)?.click());
  await flush();
}

function patchCalls() {
  return apiRequest.mock.calls.filter(([, options]) => options?.method === 'PATCH');
}

async function enterDraft() {
  const select = container.querySelector<HTMLSelectElement>('[aria-label="备案操作"]');
  if (!select) throw new Error('缺少备案操作控件');
  await choose(select, 'MARK_ENTERED');
  const date = container.querySelector<HTMLInputElement>('[aria-label="受理日"]');
  if (!date) throw new Error('缺少受理日控件');
  await type(date, '2026-12-01');
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  apiRequest.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  queryClient.clear();
});

describe('住建备案面板', () => {
  it('开关关闭时整块不渲染，也不显示任何备案数据', async () => {
    apiRequest.mockResolvedValueOnce({ data: view({ enabled: false, filing: null, canModify: false, allowedActions: [] }) });
    await render('c-1');
    expect(container.querySelector('[data-testid="housing-filing-panel"]')).toBeNull();
    expect(container.textContent).not.toMatch(/待录入/);
  });

  it('无备案记录显示未建立备案且不给写控件', async () => {
    apiRequest.mockResolvedValueOnce({ data: view({ filing: null, allowedActions: [] }) });
    await render('c-2');
    expect(container.textContent).toMatch(/未建立备案/);
    expect(container.querySelector('select[aria-label="备案操作"]')).toBeNull();
  });

  it('只读身份（无编辑权）能看状态与流水但不出现写控件', async () => {
    apiRequest.mockResolvedValueOnce({
      data: view({
        events: [{
          id: '11111111-1111-4111-8111-111111111111', fromStatus: 'PENDING_ENTRY', toStatus: 'ENTERED',
          finalReviewResult: null, note: null, acceptedOn: '2026-12-01', finalReviewedOn: null,
          occurredAt: '2026-12-01T03:00:00.000Z', operatorDisplayName: null, operatorRemoved: true,
        }],
      }),
    });
    await render('c-3', false);
    expect(container.textContent).toMatch(/待录入/);
    expect(container.textContent).toMatch(/操作人已移除/);
    expect(container.querySelector('select[aria-label="备案操作"]')).toBeNull();
  });

  it('流水以上海自然日展示解除结果，并以游标加载较早的记录', async () => {
    const newest = {
      id: '11111111-1111-4111-8111-111111111112', fromStatus: 'FINAL_REJECTED', toStatus: 'FINAL_REJECTED',
      finalReviewResult: 'TERMINATE_CONTRACT', note: null, acceptedOn: '2026-12-01', finalReviewedOn: '2026-12-01',
      occurredAt: '2026-12-01T16:30:00.000Z', operatorDisplayName: null, operatorRemoved: true,
    } satisfies HousingFilingView['events'][number];
    const older = {
      ...newest, id: '11111111-1111-4111-8111-111111111111', fromStatus: 'PENDING_ENTRY', toStatus: 'ENTERED',
      finalReviewResult: null, finalReviewedOn: null, occurredAt: '2026-12-01T15:30:00.000Z',
    } satisfies HousingFilingView['events'][number];
    apiRequest.mockResolvedValueOnce({ data: view({ events: [newest], hasMore: true, nextCursor: newest.id }) });
    apiRequest.mockResolvedValueOnce({ data: view({ events: [older] }) });
    await render('c-events', false);
    expect(container.querySelector('ol li time')?.textContent).toBe('2026-12-02');
    expect(Array.from(container.querySelectorAll('ol li span'), (item) => item.textContent)).toEqual([
      '终审未通过 → 终审未通过', '受理 2026-12-01', '终审 2026-12-01', '结果：终止合同', '操作人已移除',
    ]);
    expect(apiRequest.mock.calls).toHaveLength(1);
    await clickButton('加载较早流水');
    expect(apiRequest).toHaveBeenNthCalledWith(2, `/api/v1/contracts/c-events/housing-filing?cursor=${newest.id}`, { sessionEpoch: 1 });
    expect(Array.from(container.querySelectorAll('ol li time'), (item) => item.textContent)).toEqual(['2026-12-02', '2026-12-01']);
    expect(button('加载较早流水')).toBeUndefined();
  });

  it('提交登记受理时只发窄载荷并带当前版本；成功后按读接口刷新', async () => {
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockResolvedValueOnce({ data: { status: 'ENTERED', version: 2 } });
    apiRequest.mockResolvedValueOnce({
      data: view({
        filing: { ...enabledView.filing!, status: 'ENTERED', version: 2, acceptedOn: '2026-12-01' },
        allowedActions: ['SUBMIT_FINAL_REVIEW'],
      }),
    });
    await render('c-4');

    const select = container.querySelector('select[aria-label="备案操作"]') as HTMLSelectElement;
    await choose(select, 'MARK_ENTERED');
    const date = container.querySelector('input[aria-label="受理日"]') as HTMLInputElement;
    await type(date, '2026-12-01');
    const submit = Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent === '提交') as HTMLButtonElement;
    await act(async () => submit.click());
    await flush();

    expect(apiRequest).toHaveBeenCalledWith('/api/v1/contracts/c-4/housing-filing', {
      method: 'PATCH',
      sessionEpoch: 1,
      body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(container.textContent).toMatch(/版本 2/);
  });

  it('503 固定提示后只在用户点手动重新提交时用原版本重发，不自动重试', async () => {
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockRejectedValueOnce(new ApiClientError(503, 'HOUSING_FILING_RETRYABLE', '备案繁忙'));
    apiRequest.mockResolvedValueOnce({ data: { status: 'ENTERED', version: 2 } });
    apiRequest.mockResolvedValueOnce({ data: view({ filing: { ...enabledView.filing!, status: 'ENTERED', version: 2 } }) });
    await render('c-5');

    const select = container.querySelector('select[aria-label="备案操作"]') as HTMLSelectElement;
    await choose(select, 'MARK_ENTERED');
    const date = container.querySelector('input[aria-label="受理日"]') as HTMLInputElement;
    await type(date, '2026-12-01');
    await act(async () => {
      (Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent === '提交') as HTMLButtonElement).click();
    });
    await flush();

    expect(container.textContent).toMatch(/备案繁忙，本次未保存，请稍后手动重新提交/);
    const patchCalls = apiRequest.mock.calls.filter(([, opts]) => (opts as { method?: string })?.method === 'PATCH');
    expect(patchCalls).toHaveLength(1);

    await act(async () => {
      (Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent === '手动重新提交') as HTMLButtonElement).click();
    });
    await flush();
    const afterRetry = apiRequest.mock.calls.filter(([, opts]) => (opts as { method?: string })?.method === 'PATCH');
    expect(afterRetry).toHaveLength(2);
    expect(afterRetry[1]?.[1]).toEqual({ method: 'PATCH', sessionEpoch: 1, body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' } });
    expect(container.querySelector('section header span')?.textContent).toBe('已录入 · 版本 2');
  });

  it.each([
    [409, 'VERSION_CONFLICT', '备案版本已变化，请刷新后确认', '刷新'],
    [500, 'INTERNAL_ERROR', '本次提交结果未知，请核对后再刷新，不要直接重发', '核对后刷新'],
    [500, 'HOUSING_FILING_RETRYABLE', '本次提交结果未知，请核对后再刷新，不要直接重发', '核对后刷新'],
  ] as const)('拒绝沿用旧草稿（HTTP %i / %s），刷新后须重新填写', async (status, code, message, refreshLabel) => {
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockRejectedValueOnce(new ApiClientError(status, code, message));
    apiRequest.mockResolvedValue({ data: view({ filing: { ...enabledView.filing!, version: 2 } }) });
    await render('c-6');
    await enterDraft();
    await clickButton('提交');

    expect(container.querySelector('[role="alert"] p')?.textContent).toBe(message);
    expect(button('手动重新提交')).toBeUndefined();
    await clickButton('提交');
    expect(patchCalls()).toHaveLength(1);

    await clickButton(refreshLabel);
    expect(container.querySelector('section header span')?.textContent).toBe('待录入 · 版本 2');
    expect(container.querySelector<HTMLSelectElement>('[aria-label="备案操作"]')?.value).toBe('');
    await clickButton('提交');
    expect(patchCalls()).toHaveLength(1);
    await enterDraft();
    await clickButton('提交');
    expect(patchCalls()).toHaveLength(2);
    expect(patchCalls()[1]?.[1]?.body).toEqual({ action: 'MARK_ENTERED', expectedVersion: 2, acceptedOn: '2026-12-01' });
  });

  it('失去编辑权后不能重提此前的固定 503', async () => {
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockRejectedValueOnce(new ApiClientError(503, 'HOUSING_FILING_RETRYABLE', '备案繁忙'));
    apiRequest.mockResolvedValue({ data: view() });
    await render('c-revoked');
    await enterDraft();
    await clickButton('提交');
    expect(button('手动重新提交')?.disabled).toBe(false);
    await render('c-revoked', false);
    await clickButton('手动重新提交');
    expect(button('手动重新提交')).toBeUndefined();
    expect(patchCalls()).toHaveLength(1);
  });

  it('同合同切工作范围后独立读新视图，旧提交的晚到错误不能创建重提入口', async () => {
    let rejectOld: (error: Error) => void = () => { throw new Error('旧请求尚未启动'); };
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; }));
    apiRequest.mockResolvedValueOnce({ data: view({ filing: { ...enabledView.filing!, version: 3 } }) });
    await render('c-same');
    await enterDraft();
    await clickButton('提交');
    expect(patchCalls()).toHaveLength(1);

    await render('c-same', true, '测试-勿用 门店乙');
    expect(container.querySelector('section header span')?.textContent).toBe('待录入 · 版本 3');
    expect(container.querySelector<HTMLSelectElement>('[aria-label="备案操作"]')?.value).toBe('');
    await act(async () => rejectOld(new ApiClientError(503, 'HOUSING_FILING_RETRYABLE', '备案繁忙')));
    await flush();
    await clickButton('手动重新提交');
    expect(button('手动重新提交')).toBeUndefined();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(patchCalls()).toHaveLength(1);
    expect(apiRequest.mock.calls).toHaveLength(3);
  });

  it('同合同切岗后丢弃上一上下文晚到的读取，不回显上一岗位版本', async () => {
    let resolveOld: (response: { data: HousingFilingView }) => void = () => { throw new Error('旧查询尚未启动'); };
    apiRequest.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    apiRequest.mockResolvedValueOnce({ data: view({ filing: { ...enabledView.filing!, version: 3 } }) });
    await render('c-same-read');
    await render('c-same-read', true, '测试-勿用 岗位乙');
    await act(async () => resolveOld({ data: view({ filing: { ...enabledView.filing!, version: 9 } }) }));
    await flush();
    expect(container.querySelector('section header span')?.textContent).toBe('待录入 · 版本 3');
    expect(apiRequest.mock.calls).toHaveLength(2);
    expect(patchCalls()).toHaveLength(0);
  });

  it('服务端拒绝访问后立即移除之前已读的备案信息且不再提交', async () => {
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockRejectedValueOnce(new ApiClientError(403, 'FORBIDDEN', '无权限'));
    await render('c-denied');
    await enterDraft();
    await clickButton('提交');
    expect(container.querySelector('[data-testid="housing-filing-panel"]')).toBeNull();
    expect(button('手动重新提交')).toBeUndefined();
    expect(container.querySelector('[role="alert"] p')?.textContent).toBe('备案信息不可访问，请确认权限后刷新');
    expect(patchCalls()).toHaveLength(1);
  });

  it('首页开启、次页收到关停：面板、旧流水与写入口立即消失，草稿和重提资格丢弃且零 PATCH', async () => {
    const newest = {
      id: '11111111-1111-4111-8111-111111111112', fromStatus: 'PENDING_ENTRY', toStatus: 'ENTERED',
      finalReviewResult: null, note: null, acceptedOn: '2026-12-01', finalReviewedOn: null,
      occurredAt: '2026-12-01T03:00:00.000Z', operatorDisplayName: null, operatorRemoved: true,
    } satisfies HousingFilingView['events'][number];
    apiRequest.mockResolvedValueOnce({ data: view({ events: [newest], hasMore: true, nextCursor: newest.id }) });
    apiRequest.mockResolvedValueOnce({ data: view({ enabled: false, filing: null, canModify: false, allowedActions: [], events: [] }) });
    await render('c-revoke-page');
    expect(container.querySelector('[data-testid="housing-filing-panel"]')).not.toBeNull();
    expect(container.querySelectorAll('ol li')).toHaveLength(1);
    await enterDraft();
    expect(container.querySelector<HTMLInputElement>('input[aria-label="受理日"]')?.value).toBe('2026-12-01');

    await clickButton('加载较早流水');

    expect(container.querySelector('[data-testid="housing-filing-panel"]')).toBeNull();
    expect(container.textContent).toBe('');
    expect(patchCalls()).toHaveLength(0);

    // 开关重新打开后不得复用被关停期间的草稿或手动重提资格。
    apiRequest.mockResolvedValueOnce({ data: view() });
    const tracked = queryClient.getQueryCache().getAll().filter((entry) => entry.queryKey[0] === 'contract-housing-filing');
    expect(tracked).toHaveLength(1);
    await act(async () => { await queryClient.refetchQueries({ queryKey: tracked[0]!.queryKey, exact: true }); });
    await flush();
    expect(container.querySelector('[data-testid="housing-filing-panel"]')).not.toBeNull();
    expect(container.querySelectorAll('ol li')).toHaveLength(0);
    expect(container.querySelector<HTMLSelectElement>('[aria-label="备案操作"]')?.value).toBe('');
    expect(container.querySelector('input[aria-label="受理日"]')).toBeNull();
    expect(button('手动重新提交')).toBeUndefined();
    await clickButton('提交');
    expect(container.textContent).toMatch(/请先选择操作并填写必填的备案时间/);
    expect(patchCalls()).toHaveLength(0);
  });

  it('次页关停后废弃已有的 503 原版本重提资格，重开同版本也不重发旧载荷', async () => {
    const cursor = '11111111-1111-4111-8111-111111111112';
    apiRequest.mockResolvedValueOnce({ data: view({ hasMore: true, nextCursor: cursor }) });
    apiRequest.mockRejectedValueOnce(new ApiClientError(503, 'HOUSING_FILING_RETRYABLE', '备案繁忙'));
    apiRequest.mockResolvedValueOnce({ data: view({ enabled: false, filing: null, canModify: false, allowedActions: [] }) });
    await render('c-revoke-retry');
    await enterDraft();
    await clickButton('提交');
    expect(button('手动重新提交')?.disabled).toBe(false);
    expect(patchCalls()).toHaveLength(1);

    await clickButton('加载较早流水');
    expect(apiRequest).toHaveBeenNthCalledWith(3, `/api/v1/contracts/c-revoke-retry/housing-filing?cursor=${cursor}`, { sessionEpoch: 1 });
    expect(container.querySelector('[data-testid="housing-filing-panel"]')).toBeNull();
    expect(button('手动重新提交')).toBeUndefined();
    expect(patchCalls()).toHaveLength(1);

    apiRequest.mockResolvedValueOnce({ data: view() });
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['contract-housing-filing', 'c-revoke-retry'] }); });
    await flush();
    expect(container.querySelector('section header span')?.textContent).toBe('待录入 · 版本 1');
    expect(container.querySelector<HTMLSelectElement>('[aria-label="备案操作"]')?.value).toBe('');
    expect(button('手动重新提交')).toBeUndefined();
    expect(patchCalls()).toHaveLength(1);
  });

  it('切换合同清空已选操作与错误提示，旧合同状态不串到新合同', async () => {
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockRejectedValueOnce(new ApiClientError(409, 'VERSION_CONFLICT', '版本冲突'));
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockResolvedValueOnce({ data: view() });
    await render('c-7');
    const select = container.querySelector('select[aria-label="备案操作"]') as HTMLSelectElement;
    await choose(select, 'MARK_ENTERED');
    const date = container.querySelector('input[aria-label="受理日"]') as HTMLInputElement;
    await type(date, '2026-12-01');
    await act(async () => {
      (Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent === '提交') as HTMLButtonElement).click();
    });
    await flush();
    expect(container.textContent).toMatch(/备案版本已变化/);

    await render('c-8');
    expect((container.querySelector('select[aria-label="备案操作"]') as HTMLSelectElement).value).toBe('');
    expect(container.textContent).not.toMatch(/备案版本已变化/);
  });
});
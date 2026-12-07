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

async function render(contractId: string, canEdit = true) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ContractHousingFilingPanel contractId={contractId} canEdit={canEdit} />
      </QueryClientProvider>,
    );
  });
  await flush();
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
      body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' },
    });
    expect(container.textContent).toMatch(/版本 2/);
  });

  it('503 固定提示后只在用户点手动重新提交时用原版本重发，不自动重试', async () => {
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockRejectedValueOnce(new ApiClientError(503, 'HOUSING_FILING_RETRYABLE', '备案繁忙'));
    apiRequest.mockResolvedValueOnce({ data: view() });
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
    expect(afterRetry[1]?.[1]).toEqual({ method: 'PATCH', body: { action: 'MARK_ENTERED', expectedVersion: 1, acceptedOn: '2026-12-01' } });
  });

  it('409 显示版本已变化并可刷新；未知失败只提示核对后刷新，不提供重发', async () => {
    apiRequest.mockResolvedValueOnce({ data: view() });
    apiRequest.mockRejectedValueOnce(new ApiClientError(409, 'VERSION_CONFLICT', '版本冲突'));
    apiRequest.mockResolvedValueOnce({ data: view() });
    await render('c-6');
    const select = container.querySelector('select[aria-label="备案操作"]') as HTMLSelectElement;
    await choose(select, 'MARK_ENTERED');
    const date = container.querySelector('input[aria-label="受理日"]') as HTMLInputElement;
    await type(date, '2026-12-01');
    await act(async () => {
      (Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent === '提交') as HTMLButtonElement).click();
    });
    await flush();
    expect(container.textContent).toMatch(/备案版本已变化，请刷新后确认/);
    expect(Array.from(container.querySelectorAll('button')).some((btn) => btn.textContent === '手动重新提交')).toBe(false);

    apiRequest.mockImplementation(async (_path: string, opts?: { method?: string }) => {
      if (opts?.method === 'PATCH') throw new ApiClientError(500, 'INTERNAL_ERROR', 'boom');
      return { data: view() };
    });
    await act(async () => {
      (Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent === '刷新') as HTMLButtonElement).click();
    });
    await flush();
    await act(async () => {
      (Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent === '提交') as HTMLButtonElement).click();
    });
    await flush();
    expect(container.textContent).toMatch(/本次提交结果未知，请核对后再刷新，不要直接重发/);
    expect(Array.from(container.querySelectorAll('button')).some((btn) => btn.textContent === '手动重新提交')).toBe(false);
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
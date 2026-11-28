// @vitest-environment jsdom

import React, { useState } from 'react';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArrearsTabPanel, ArrearsTabRoot, ArrearsTabSubTabs, ArrearsTabToolbar } from './arrears-tab';

const apiRequest = vi.hoisted(() => vi.fn());
const apiDownloadFile = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({ apiRequest, apiDownloadFile }));

function recordsPayload(items: unknown[] = []) {
  return {
    summary: { totalCount: items.length, unpaidDebtTotal: '0.00' },
    items,
    page: 1,
    pageSize: 20,
  };
}

function arrearsPaths(): string[] {
  return apiRequest.mock.calls.map((call) => String(call[0])).filter((path) => path.includes('/arrears-records'));
}

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function Harness() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  return (
    <QueryClientProvider client={client}>
      <ArrearsTabRoot
        active
        companyId="co-1"
        profileReady
        keyword={keyword}
        onKeywordChange={setKeyword}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        onResetFilters={() => {
          setKeyword('');
          setPage(1);
        }}
        onViewBill={() => undefined}
        onSettleBill={() => undefined}
        onNotice={() => undefined}
        onError={() => undefined}
      >
        <ArrearsTabSubTabs />
        <ArrearsTabToolbar />
        <ArrearsTabPanel />
      </ArrearsTabRoot>
    </QueryClientProvider>
  );
}

describe('欠款统计标签', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).includes('arrears-records')) return { data: recordsPayload() };
      return { data: {} };
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it('子 tab 与筛选发起服务端请求，不在前端过滤', async () => {
    await act(async () => {
      root.render(createElement(Harness));
    });
    await settle();
    expect(arrearsPaths()[0]).toContain('category=OTHER_TO_US');
    const companyTab = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '公司欠他人');
    await act(async () => companyTab?.click());
    await settle();
    expect(arrearsPaths().some((p) => p.includes('category=US_TO_OTHER'))).toBe(true);
  });

  it('「应收账单收部分」不可点且带待采集提示', async () => {
    await act(async () => root.render(createElement(Harness)));
    await settle();
    const btn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('应收账单收部分'));
    expect(btn?.disabled).toBe(true);
    expect(btn?.title).toContain('待采集');
  });

  it('分公司之间借款空态文案', async () => {
    await act(async () => root.render(createElement(Harness)));
    await settle();
    const tab = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === '分公司之间借款');
    await act(async () => tab?.click());
    await settle();
    expect(host.textContent).toContain('暂无分公司借款数据');
  });

  it('金额掩码 *** 不渲染为 NaN', async () => {
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).includes('arrears-records')) {
        return {
          data: recordsPayload([
            {
              id: '1',
              billCode: 'X',
              version: 1,
              counterpartyType: 'TENANT',
              counterpartyName: '张*',
              tradeDate: '2026-01-01',
              receivableAmount: '***',
              debtAmount: '***',
              repaymentStatus: 'UNPAID',
              tradeDirection: 'RECEIVABLE',
              isOverdue: false,
              overdueDays: 0,
              billStatus: 'PARTIAL',
            },
          ]),
        };
      }
      return { data: {} };
    });
    await act(async () => root.render(createElement(Harness)));
    await settle();
    expect(host.textContent).toContain('***');
    expect(host.textContent).not.toContain('NaN');
  });
});
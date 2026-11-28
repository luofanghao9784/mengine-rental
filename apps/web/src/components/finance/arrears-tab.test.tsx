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

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile,
}));

interface FixtureBill {
  id: string;
  billCode: string;
  version: number;
  storeName: string;
  houseCode: string;
  propertyAddressSnapshot: string;
  counterpartyName: string;
  counterpartyType: string;
  tradeDate: string;
  overdueDays: number;
  isOverdue: boolean;
  receivableAmount: string;
  realAmount: string;
  debtAmount: string;
  lateFeeAmount: string;
  billTerm: string | null;
  syncStatus: string;
  billStatus: string;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  repaymentStatus: 'UNPAID' | 'SETTLED' | 'BAD_DEBT';
}

const EMPTY_SUMMARY = { totalCount: 0, unpaidDebtTotal: '0.00' };

function fixtureBill(overrides: Partial<FixtureBill> & Pick<FixtureBill, 'id' | 'billCode' | 'tradeDirection'>): FixtureBill {
  return {
    version: 1,
    storeName: '测试-勿用 门店A',
    houseCode: 'TEST-H-1',
    propertyAddressSnapshot: '测试-勿用 小区A 1幢',
    counterpartyName: '测试-勿用 张三',
    counterpartyType: 'TENANT',
    tradeDate: '2026-11-01',
    overdueDays: 0,
    isOverdue: false,
    receivableAmount: '100.00',
    realAmount: '40.00',
    debtAmount: '60.00',
    lateFeeAmount: '0.00',
    billTerm: '1/1',
    syncStatus: 'SYNCED',
    billStatus: 'PARTIAL',
    repaymentStatus: 'UNPAID',
    ...overrides,
  };
}

let catalog: FixtureBill[] = [];
let summary = { ...EMPTY_SUMMARY };

function applyServerFilters(path: string): { summary: typeof EMPTY_SUMMARY; items: FixtureBill[] } {
  const url = new URL(path, 'http://localhost');
  const category = url.searchParams.get('category') ?? 'OTHER_TO_US';
  const repaymentFilter = url.searchParams.get('repaymentFilter') ?? 'ALL';
  const counterpartyIdentity = url.searchParams.get('counterpartyIdentity') ?? '';
  const keyword = (url.searchParams.get('keyword') ?? '').trim().toLowerCase();
  const page = Math.max(1, Number(url.searchParams.get('page') || 1));
  const pageSize = Math.max(1, Number(url.searchParams.get('pageSize') || 20));

  const filteredAll = catalog.filter((b) => {
    if (category === 'OTHER_TO_US' && b.tradeDirection !== 'RECEIVABLE') return false;
    if (category === 'US_TO_OTHER' && b.tradeDirection !== 'PAYABLE') return false;
    if (category === 'INTER_BRANCH' && b.counterpartyType !== 'BRANCH_COMPANY') return false;
    if (repaymentFilter !== 'ALL' && b.repaymentStatus !== repaymentFilter) return false;
    if (counterpartyIdentity && b.counterpartyType !== counterpartyIdentity) return false;
    if (keyword) {
      const hit =
        b.billCode.toLowerCase().includes(keyword) ||
        b.counterpartyName.toLowerCase().includes(keyword) ||
        b.propertyAddressSnapshot.toLowerCase().includes(keyword);
      if (!hit) return false;
    }
    return true;
  });

  const unpaid = filteredAll
    .filter((b) => b.repaymentStatus === 'UNPAID')
    .reduce((sum, b) => sum + Number(b.debtAmount), 0);
  const start = (page - 1) * pageSize;
  const items = filteredAll.slice(start, start + pageSize);
  return {
    summary: {
      totalCount: filteredAll.length,
      unpaidDebtTotal: summary.unpaidDebtTotal || unpaid.toFixed(2),
    },
    items,
  };
}

function arrearsPaths(): string[] {
  return apiRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.startsWith('/api/v1/finance/arrears-records'));
}

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

async function clickText(scope: ParentNode, name: string) {
  await act(async () => {
    buttonByText(scope, name).click();
  });
}

function Harness({
  active = true,
  profileReady = true,
  companyId = 'company-a',
}: {
  active?: boolean;
  profileReady?: boolean;
  companyId?: string;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false } },
      }),
  );
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [viewedId, setViewedId] = useState('');
  const [settledCode, setSettledCode] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  return (
    <QueryClientProvider client={client}>
      <ArrearsTabRoot
        active={active}
        companyId={companyId}
        profileReady={profileReady}
        keyword={keyword}
        onKeywordChange={(value) => {
          setKeyword(value);
          setPage(1);
        }}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPage(1);
        }}
        onResetFilters={() => {
          setKeyword('');
          setPage(1);
        }}
        onViewBill={setViewedId}
        onSettleBill={(row) => setSettledCode(row.billCode)}
        onNotice={setNotice}
        onError={(message) => setError(message ?? '')}
      >
        <ArrearsTabSubTabs />
        <ArrearsTabToolbar />
        <ArrearsTabPanel />
        <output data-probe="viewed">{viewedId}</output>
        <output data-probe="settled">{settledCode}</output>
        <output data-probe="notice">{notice}</output>
        <output data-probe="error">{error}</output>
      </ArrearsTabRoot>
    </QueryClientProvider>
  );
}

describe('欠款统计标签（arrears-records）', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    catalog = [];
    summary = { ...EMPTY_SUMMARY };
    apiRequest.mockReset();
    apiDownloadFile.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).startsWith('/api/v1/finance/arrears-records')) {
        const filtered = applyServerFilters(path);
        return { data: { ...filtered, page: 1, pageSize: 20 } };
      }
      return { data: [] };
    });
    apiDownloadFile.mockResolvedValue('欠款统计明细_2026-11-28.xlsx');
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
  });

  async function mount(node: React.ReactElement) {
    await act(async () => {
      root.render(node);
    });
    await settle();
  }

  it('空列表时子标签、筛选占位、导出按钮、汇总和表头与全房通列一致', async () => {
    await mount(createElement(Harness));

    expect(buttonByText(host, '他人欠公司').className).toContain('font-semibold');
    expect(buttonByText(host, '他人欠公司').className).toContain('text-[#245ce5]');
    expect(buttonByText(host, '公司欠他人').className).not.toContain('font-semibold');
    expect(buttonByText(host, '分公司之间借款').className).not.toContain('font-semibold');
    expect(host.querySelector('input[placeholder="搜索"]')).not.toBeNull();
    expect(buttonByText(document.body, '全部')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(document.body, '全部状态')).toBeInstanceOf(HTMLButtonElement);
    expect(host.textContent).toContain('重置');
    expect(host.textContent).toContain('导出欠款');
    expect(host.textContent).toContain('未还欠款总金额');
    expect(host.textContent).toContain('0.00');
    expect(host.textContent).toContain('共 0 条');
    expect(Array.from(host.querySelectorAll('thead th')).map((th) => th.textContent?.trim())).toEqual([
      '房源编号',
      '店面',
      '区域',
      '物业地址',
      '座栋',
      '门牌号',
      '姓名',
      '身份',
      '电话',
      '欠款时间',
      '欠款总金额（元）',
      '剩余欠款（元）',
      '还款期限',
      '欠款说明',
      '录入人员',
      '还款状态',
      '操作',
    ]);
    expect(host.textContent).toContain('列表中无数据存在！');
    expect(arrearsPaths()[0]).toContain('/api/v1/finance/arrears-records?');
    expect(arrearsPaths()[0]).toContain('category=OTHER_TO_US');
  });

  it('子标签、身份和坏账筛选发服务端请求，且切走再回来仍记住子标签', async () => {
    catalog = [
      fixtureBill({ id: 'recv', billCode: 'AR-RECV', tradeDirection: 'RECEIVABLE', counterpartyType: 'TENANT', isOverdue: true, overdueDays: 2 }),
      fixtureBill({ id: 'pay', billCode: 'AR-PAY', tradeDirection: 'PAYABLE', counterpartyType: 'LANDLORD', counterpartyName: '测试-勿用 李四', debtAmount: '10.00' }),
      fixtureBill({
        id: 'bad',
        billCode: 'AR-BAD',
        tradeDirection: 'RECEIVABLE',
        counterpartyType: 'TENANT',
        repaymentStatus: 'BAD_DEBT',
        billStatus: 'BAD_DEBT',
        debtAmount: '70.00',
      }),
    ];
    summary = { totalCount: 3, unpaidDebtTotal: '130.00' };
    await mount(createElement(Harness));

    expect(host.textContent).toContain('测试-勿用 张三');
    expect(host.textContent).not.toContain('测试-勿用 李四');
    expect(host.textContent).toContain('未还');

    await clickText(host, '公司欠他人');
    await settle();
    expect(host.textContent).toContain('测试-勿用 李四');
    expect(host.textContent).not.toContain('测试-勿用 张三');
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');
    expect(arrearsPaths().some((p) => p.includes('category=US_TO_OTHER'))).toBe(true);

    await clickText(host, '分公司之间借款');
    await settle();
    expect(host.textContent).toContain('暂无分公司借款数据');

    await clickText(host, '他人欠公司');
    await clickText(document.body, '全部状态');
    await clickText(document.body, '坏账');
    await settle();
    expect(host.textContent).toContain('坏账');
    expect(host.textContent).not.toContain('测试-勿用 李四');

    await clickText(host, '公司欠他人');
    await mount(createElement(Harness, { active: false }));
    expect(host.querySelector('thead')).toBeNull();
    await mount(createElement(Harness, { active: true }));
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');
    expect(buttonByText(document.body, '坏账')).toBeInstanceOf(HTMLButtonElement);
  });

  it('关键字随查询参数发到服务端，重置清空关键字但不改子标签和身份', async () => {
    catalog = [
      fixtureBill({ id: 'a', billCode: 'AR-KEEP', tradeDirection: 'RECEIVABLE', propertyAddressSnapshot: '测试-勿用 小区A' }),
      fixtureBill({ id: 'b', billCode: 'AR-DROP', tradeDirection: 'RECEIVABLE', propertyAddressSnapshot: '测试-勿用 小区B' }),
    ];
    summary = { totalCount: 2, unpaidDebtTotal: '120.00' };
    await mount(createElement(Harness));
    const input = host.querySelector('input[placeholder="搜索"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, '小区B');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    expect(arrearsPaths().some((p) => p.includes('keyword=%E5%B0%8F%E5%8C%BAB') || p.includes('keyword=小区B'))).toBe(true);

    await clickText(host, '公司欠他人');
    await clickText(document.body, '全部');
    await clickText(document.body, '租客');
    await settle();
    expect(arrearsPaths().some((p) => p.includes('counterpartyIdentity=TENANT'))).toBe(true);

    await clickText(host, '重置');
    expect((host.querySelector('input[placeholder="搜索"]') as HTMLInputElement).value).toBe('');
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');
    expect(buttonByText(document.body, '租客')).toBeInstanceOf(HTMLButtonElement);
  });

  it('接口返回星号时金额列和汇总原样显示，不换成 0', async () => {
    catalog = [
      fixtureBill({
        id: 'mask',
        billCode: 'AR-MASK',
        tradeDirection: 'RECEIVABLE',
        receivableAmount: '***',
        realAmount: '***',
        debtAmount: '***',
      }),
    ];
    summary = { totalCount: 1, unpaidDebtTotal: '***' };
    await mount(createElement(Harness));
    const text = host.textContent ?? '';
    expect(text).toContain('***');
    expect(text).not.toContain('NaN');
    expect(text).toContain('测试-勿用 张三');
  });

  it('无档案或不在欠款标签时不请求欠款接口', async () => {
    await mount(createElement(Harness, { active: false }));
    expect(arrearsPaths()).toEqual([]);
    await mount(createElement(Harness, { profileReady: false }));
    expect(arrearsPaths()).toEqual([]);
  });

  it('公司变化会重发欠款请求，导出地址和成功文案正确', async () => {
    await mount(createElement(Harness, { companyId: 'company-a' }));
    expect(arrearsPaths().length).toBe(1);
    await mount(createElement(Harness, { companyId: 'company-b' }));
    expect(arrearsPaths().length).toBe(2);

    const spy = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-11-28T00:00:00.000Z');
    await clickText(host, '导出欠款');
    await settle();
    expect(apiDownloadFile).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/finance/arrears-records/export?'),
      '欠款统计明细_2026-11-28.xlsx',
    );
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toBe('已导出欠款 Excel：欠款统计明细_2026-11-28.xlsx');
    spy.mockRestore();

    apiDownloadFile.mockRejectedValueOnce(new Error('导出被拒绝'));
    await clickText(host, '导出欠款');
    await settle();
    expect(host.querySelector('[data-probe="error"]')?.textContent).toBe('导出被拒绝');

    apiDownloadFile.mockRejectedValueOnce(new Error(''));
    await clickText(host, '导出欠款');
    await settle();
    expect(host.querySelector('[data-probe="error"]')?.textContent).toBe('导出 Excel 失败');
  });

  it('查看和收款把当前行交回页面', async () => {
    catalog = [fixtureBill({ id: 'row-1', billCode: 'AR-ROW', tradeDirection: 'RECEIVABLE' })];
    summary = { totalCount: 1, unpaidDebtTotal: '60.00' };
    await mount(createElement(Harness));
    await clickText(host, '查看');
    expect(host.querySelector('[data-probe="viewed"]')?.textContent).toBe('row-1');
    await clickText(host, '收款');
    expect(host.querySelector('[data-probe="settled"]')?.textContent).toBe('AR-ROW');
  });

  it('「应收账单收部分」不可点且带待采集提示', async () => {
    await mount(createElement(Harness));
    const btn = buttonByText(host, '应收账单收部分（待采集）');
    expect(btn.disabled).toBe(true);
    expect(btn.title).toContain('待采集');
  });
});
// @vitest-environment jsdom

import React, { useState } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { AUTH_CODES } from '@mengine/contracts';
import FinancePage from '@/app/finance/page';

const nav = vi.hoisted(() => ({ tab: 'arrears' }));
const deniedPermissions = vi.hoisted(() => new Set<string>());
const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: (url: string) => {
      nav.tab = new URL(url, 'http://localhost').searchParams.get('tab') || 'bills';
    },
    push: vi.fn(),
  }),
  usePathname: () => '/finance',
  useSearchParams: () => ({
    get: (key: string) => (key === 'tab' ? nav.tab : null),
  }),
}));

vi.mock('next/link', () => ({
  default: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: {
      userId: 'user-a',
      memberId: 'member-a',
      companyId: 'company-a',
      displayName: '测试-勿用 张三',
      phoneMasked: '138****0000',
      storeId: 'store-a',
      workContext: {
        currentWorkCityId: 'city-a',
        currentWorkStoreId: 'store-a',
        workScopeMode: 'STORE',
      },
      groupId: null,
      positionId: 'pos-a',
      isSuperManager: true,
      dataRange: 'COMPANY',
      authCodes: [
        'finance:bill:view',
        'finance:bill:create',
        'finance:payout:manage',
        'finance:flow:view',
      ],
      fieldMaskingConfig: {},
      visibleRangePolicy: {},
      availableCompanies: [],
    },
    loading: false,
    hasPermission: (code: string) => !deniedPermissions.has(code),
  }),
}));

function arrearsItems() {
  return Array.from({ length: 21 }, (_, index) => {
    const code = `AR-${String(index + 1).padStart(2, '0')}`;
    return {
      id: code,
      billCode: code,
      version: 1,
      storeName: '测试-勿用 门店A',
      houseCode: `TEST-H-${String(index + 1).padStart(2, '0')}`,
      propertyAddressSnapshot: '测试-勿用 小区A',
      counterpartyName: '测试-勿用 张三',
      counterpartyType: 'TENANT',
      tradeDirection: 'RECEIVABLE' as const,
      tradeDate: '2026-11-01',
      overdueDays: 0,
      isOverdue: false,
      receivableAmount: '10.00',
      realAmount: '0.00',
      debtAmount: '10.00',
      lateFeeAmount: '0.00',
      billTerm: '1/1',
      syncStatus: 'SYNCED',
      billStatus: 'PENDING',
      repaymentStatus: 'UNPAID' as const,
    };
  });
}

function mockArrearsRecords(path: string) {
  const url = new URL(path, 'http://localhost');
  const page = Math.max(1, Number(url.searchParams.get('page') || 1));
  const pageSize = Math.max(1, Number(url.searchParams.get('pageSize') || 20));
  const keyword = (url.searchParams.get('keyword') ?? '').trim();
  let all = arrearsItems();
  if (keyword) {
    all = all.filter((row) => row.propertyAddressSnapshot.includes(keyword) || row.counterpartyName.includes(keyword));
  }
  const items = all.slice((page - 1) * pageSize, page * pageSize);
  return {
    summary: { totalCount: all.length, unpaidDebtTotal: '210.00' },
    items,
    page,
    pageSize,
  };
}

function flowItems() {
  return Array.from({ length: 40 }, (_, index) => {
    const code = `测试-勿用 FLOW-${String(index + 1).padStart(2, '0')}`;
    return {
      id: code,
      serialNumber: code,
      storeName: '测试-勿用 门店A',
      tradeDirection: 'RECEIVABLE' as const,
      paymentMethodCode: 'cash',
      tradeAmount: '10.00',
      transactionAt: '2026-11-01T10:00:00.000Z',
      auditStatus: 'APPROVED',
      reviewStatus: 'APPROVED',
      cashierStatus: 'APPROVED',
      finalAuditStatus: 'SKIPPED',
      ledgerStatus: 'NONE',
      syncStatus: 'SYNCED',
      version: 1,
    };
  });
}

function billItems() {
  return Array.from({ length: 35 }, (_, index) => {
    const code = `测试-勿用 BILL-${String(index + 1).padStart(2, '0')}`;
    return {
      id: code,
      billCode: code,
      storeName: '测试-勿用 门店A',
      houseCode: `H-${String(index + 1).padStart(2, '0')}`,
      propertyAddressSnapshot: '测试-勿用 小区A',
      counterpartyName: '测试-勿用 张三',
      tradeDirection: 'RECEIVABLE' as const,
      tradeDate: '2026-11-01',
      receivableAmount: '10.00',
      realAmount: '0.00',
      debtAmount: '0.00',
      lateFeeAmount: '0.00',
      billStatus: 'PENDING',
      syncStatus: 'SYNCED',
      isOverdue: false,
      overdueDays: 0,
      billTerm: '1/1',
      version: 1,
    };
  });
}

function paths(): string[] {
  return apiRequest.mock.calls.map((call) => String(call[0]));
}

function textIncludes(scope: ParentNode, fragment: string): boolean {
  return (scope.textContent ?? '').includes(fragment);
}

function summaryRowTexts(scope: ParentNode): string[] {
  return Array.from(scope.querySelectorAll('div'))
    .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter(
      (text) =>
        (text.startsWith('收入汇总：') && !text.includes('支出汇总')) ||
        (text.startsWith('支出汇总：') && !text.includes('收入汇总')),
    );
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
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

async function clickLabel(scope: ParentNode, label: string) {
  const found = scope.querySelector(`button[aria-label="${label}"]`);
  if (!(found instanceof HTMLButtonElement)) throw new Error(`找不到按钮：${label}`);
  await act(async () => {
    found.click();
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function inputByPlaceholder(host: ParentNode, placeholder: string): HTMLInputElement {
  const found = host.querySelector(`input[placeholder="${placeholder}"]`);
  if (!(found instanceof HTMLInputElement)) throw new Error(`找不到输入框：${placeholder}`);
  return found;
}

function comboboxByLabel(scope: ParentNode, labelText: string): HTMLButtonElement {
  const label = Array.from(scope.querySelectorAll('label')).find((el) =>
    (el.textContent ?? '').trim().startsWith(labelText),
  );
  const trigger = label?.parentElement?.querySelector<HTMLButtonElement>('button[role="combobox"]');
  if (!trigger) throw new Error(`找不到下拉：${labelText}`);
  return trigger;
}

async function openOptionList(trigger: HTMLButtonElement): Promise<HTMLButtonElement[]> {
  await act(async () => {
    trigger.click();
  });
  const listboxes = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]'));
  const listbox = listboxes[listboxes.length - 1];
  if (!listbox) throw new Error('下拉选项未展开');
  return Array.from(listbox.querySelectorAll<HTMLButtonElement>('[role="option"]'));
}

function optionValues(options: HTMLButtonElement[]): Array<string | null> {
  return options.map((el) => el.getAttribute('data-value'));
}

function optionLabels(options: HTMLButtonElement[]): string[] {
  return options.map((el) => (el.textContent ?? '').trim());
}

function formContaining(scope: ParentNode, text: string): HTMLFormElement {
  const form = Array.from(scope.querySelectorAll('form')).find((el) => (el.textContent ?? '').includes(text));
  if (!(form instanceof HTMLFormElement)) throw new Error(`找不到弹窗表单：${text}`);
  return form;
}

function paymentMethodBill() {
  return {
    ...billItems()[0]!,
    id: '测试-勿用-BILL-01',
    billCode: '测试-勿用-BILL-01',
    storeName: '测试-勿用 门店A',
    houseCode: '测试-勿用-H-01',
    propertyAddressSnapshot: '测试-勿用 小区A',
    counterpartyName: '测试-勿用 张三',
    receivableAmount: '10.00',
    debtAmount: '10.00',
    tradeDate: '2026-11-01',
    billStatus: 'PENDING',
  };
}

function Harness() {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false } },
      }),
  );
  const [, setTick] = useState(0);
  return (
    <QueryClientProvider client={client}>
      <button type="button" onClick={() => setTick((n) => n + 1)}>
        同步地址栏
      </button>
      <FinancePage />
    </QueryClientProvider>
  );
}

describe('财务页拆标签后的共享状态', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    nav.tab = 'arrears';
    deniedPermissions.clear();
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.includes('/api/v1/finance/arrears-records')) {
        return { data: mockArrearsRecords(url) };
      }
      if (url.startsWith('/api/v1/finance/bills?')) {
        const u = new URL(url, 'http://localhost');
        const page = Number(u.searchParams.get('page') || 1);
        const pageSize = Number(u.searchParams.get('pageSize') || 30);
        const keyword = u.searchParams.get('keyword') ?? '';
        const all = billItems().filter((row) => row.propertyAddressSnapshot.includes(keyword));
        const start = (page - 1) * pageSize;
        return {
          data: all.slice(start, start + pageSize),
          meta: { requestId: 'test', timestamp: '', pagination: { page, pageSize, total: all.length } },
        };
      }
      if (url.startsWith('/api/v1/finance/flows?')) {
        const u = new URL(url, 'http://localhost');
        const page = Number(u.searchParams.get('page') || 1);
        const pageSize = Number(u.searchParams.get('pageSize') || 30);
        const keyword = u.searchParams.get('keyword') ?? '';
        const all = flowItems().filter((row) => row.serialNumber.includes(keyword));
        const start = (page - 1) * pageSize;
        return {
          data: all.slice(start, start + pageSize),
          meta: { requestId: 'test', timestamp: '', pagination: { page, pageSize, total: all.length } },
        };
      }
      if (url.startsWith('/api/v1/finance/flows/summary?')) {
        return { data: { incomeTotal: '400.00', expenseTotal: '0.00', balance: '400.00', totalCount: 40 } };
      }
      if (url.startsWith('/api/v1/finance/bills/balance-summary?')) {
        return {
          data: {
            income: {
              pendingRecv: '0.00',
              receivable: '350.00',
              offset: '0.00',
              serviceFee: '0.00',
              received: '0.00',
              coupon: '0.00',
              earnest: '0.00',
              companyOwed: '0.00',
              summaryReceived: '0.00',
            },
            expense: {
              pendingPay: '0.00',
              payable: '0.00',
              offset: '0.00',
              serviceFee: '0.00',
              paid: '0.00',
              companyOwed: '0.00',
              summaryPaid: '0.00',
            },
          },
        };
      }
      if (url.startsWith('/api/v1/finance/payouts/summary')) {
        return {
          data: {
            totalCount: 0,
            totalShouldAmount: '0.00',
            totalPlatformFee: '0.00',
            totalChannelFee: '0.00',
            totalFinalNetAmount: '0.00',
          },
        };
      }
      if (url.startsWith('/api/v1/auth/work-context/stores')) {
        return {
          data: [{ id: 'store-a', storeName: '测试-勿用 门店A', cityId: 'city-a', cityName: '测试-勿用 城市A' }],
        };
      }
      if (url.startsWith('/api/v1/finance/plan')) {
        return { data: [] };
      }
      if (url.startsWith('/api/v1/finance/income-plans')) {
        return {
          data: {
            items: [],
            pagination: { page: 1, pageSize: 20, total: 0 },
            summary: { totalAmount: '0.00', completedAmount: '0.00' },
          },
        };
      }
      return { data: [] };
    });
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
    vi.restoreAllMocks();
  });

  async function mount() {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
  }

  async function goto(tab: string) {
    nav.tab = tab;
    await clickText(host, '同步地址栏');
    await settle();
  }

  function flowFooterButtons(): HTMLButtonElement[] {
    const panels = Array.from(host.querySelectorAll<HTMLElement>('div')).filter(
      (el) => el.className.includes('shrink-0') && el.className.includes('border-t'),
    );
    const panel = panels[panels.length - 1];
    if (!panel) throw new Error('找不到流水底栏');
    const left = panel.firstElementChild;
    if (!left) throw new Error('找不到流水底栏左侧按钮区');
    return Array.from(left.querySelectorAll<HTMLButtonElement>('button'));
  }

  async function clickFooterText(name: string) {
    const found = flowFooterButtons().find((el) => el.textContent?.trim() === name);
    if (!found) throw new Error(`找不到底栏按钮：${name}`);
    await act(async () => {
      found.click();
    });
  }

  function flowHeaders(): string[] {
    const table = host.querySelector('table.mw-qft-table');
    if (!table) throw new Error('找不到流水表格');
    return Array.from(table.querySelectorAll('thead th'))
      .slice(1)
      .map((th) => (th.textContent ?? '').trim());
  }

  it('账单和流水仍共用分页：切标签回到第 1 页，页大小和关键字保持，空态文案不变', async () => {
    await mount();
    const arrearsCalls = [...new Set(paths().filter((path) => path.includes('/api/v1/finance/arrears-records')))];
    expect(arrearsCalls).toHaveLength(1);
    const initialArrearsUrl = new URL(arrearsCalls[0]!, 'http://localhost');
    expect(initialArrearsUrl.searchParams.get('category')).toBe('OTHER_TO_US');
    expect(initialArrearsUrl.pathname).toBe('/api/v1/finance/arrears-records');

    await clickText(host, '30条/页');
    await clickText(document.body, '20条/页');
    await settle();
    expect(textIncludes(host, '未还欠款总金额')).toBe(true);
    expect(host.querySelector('strong.font-mono')?.textContent).toBe('210.00元');
    expect(textIncludes(host, '共 21 条')).toBe(true);
    expect(textIncludes(host, 'TEST-H-01')).toBe(true);
    expect(textIncludes(host, 'TEST-H-21')).toBe(false);
    expect(textIncludes(host, '测试-勿用 他公司')).toBe(false);

    await clickLabel(host, '下一页');
    await settle();
    expect(
      paths().some((path) => {
        const parsed = new URL(path, 'http://localhost');
        return parsed.pathname === '/api/v1/finance/arrears-records' && parsed.searchParams.get('page') === '2';
      }),
    ).toBe(true);
    expect(textIncludes(host, '第 2 页/共 21 条')).toBe(true);
    expect(textIncludes(host, 'TEST-H-21')).toBe(true);
    expect(textIncludes(host, 'TEST-H-01')).toBe(false);

    const paginationLabels = () =>
      Array.from(host.querySelectorAll('span'), (span) => span.textContent).filter((label) =>
        label?.startsWith('第 ') && label.endsWith(' 条'),
      );
    const billHouseCodes = () =>
      Array.from(host.querySelectorAll('tbody tr button.font-mono'), (button) => button.textContent);
    const expectedHouseCodes = billItems().map((bill) => bill.houseCode);
    const latestListPath = (list: 'bills' | 'flows') =>
      paths().filter((path) => path.startsWith(`/api/v1/finance/${list}?`)).at(-1);

    await goto('bills');
    await clickText(host, '20条/页');
    await clickText(document.body, '30条/页');
    await settle();
    expect(paginationLabels()).toEqual(['第 1 页/共 35 条']);
    expect(billHouseCodes()).toEqual(expectedHouseCodes.slice(0, 30));
    expect(latestListPath('bills')).toBe('/api/v1/finance/bills?quickFilter=UNSETTLED&page=1&pageSize=30');

    await clickLabel(host, '下一页');
    await settle();
    expect(paginationLabels()).toEqual(['第 2 页/共 35 条']);
    expect(billHouseCodes()).toEqual(['H-31', 'H-32', 'H-33', 'H-34', 'H-35']);
    expect(latestListPath('bills')).toBe('/api/v1/finance/bills?quickFilter=UNSETTLED&page=2&pageSize=30');

    await clickText(host, '流水账');
    await settle();
    expect(paginationLabels()).toEqual(['第 1 页/共 40 条']);
    expect(host.textContent).not.toMatch(/H-21|H-31/);
    expect(billHouseCodes()).toEqual([]);
    expect(host.querySelector('input[aria-label="选择流水 测试-勿用 FLOW-01"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="选择流水 测试-勿用 FLOW-31"]')).toBeNull();
    expect(latestListPath('flows')).toBe('/api/v1/finance/flows?page=1&pageSize=30');

    await clickText(host, '账单');
    const billSearch = inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人');
    await act(async () => {
      setInputValue(billSearch, '测试-勿用 小区B');
    });
    expect(billSearch.value).toBe('测试-勿用 小区B');
    await settle();
    expect(host.querySelector('tbody td[colspan]')?.textContent?.trim()).toBe('当前筛选条件下暂无账单记录');
    expect(billHouseCodes()).toEqual([]);

    await clickText(host, '流水账');
    await settle();
    expect(inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人').value).toBe('测试-勿用 小区B');
    expect(paginationLabels()).toEqual(['第 1 页/共 0 条']);
    expect(host.querySelector('tbody td[colspan]')?.textContent?.trim()).toBe('暂无匹配的实收付流水记录');

    await goto('arrears');
    expect(inputByPlaceholder(host, '搜索').value).toBe('测试-勿用 小区B');
    expect(textIncludes(host, '列表中无数据存在！')).toBe(true);

    await goto('bills');
    expect(inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人').value).toBe('测试-勿用 小区B');
    await clickText(host, '重置');
    await settle();
    expect(inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人').value).toBe('');
    expect(billHouseCodes()).toEqual(expectedHouseCodes.slice(0, 30));

    await clickText(host, '30条/页');
    await clickText(document.body, '50条/页');
    await settle();
    expect(paginationLabels()).toEqual(['第 1 页/共 35 条']);
    expect(billHouseCodes()).toEqual(expectedHouseCodes);
    expect(latestListPath('bills')).toBe('/api/v1/finance/bills?quickFilter=UNSETTLED&page=1&pageSize=50');

    await clickText(host, '流水账');
    await settle();
    expect(buttonByText(host, '50条/页')).toBeInstanceOf(HTMLButtonElement);
    expect(paginationLabels()).toEqual(['第 1 页/共 40 条']);
    expect(latestListPath('flows')).toBe('/api/v1/finance/flows?page=1&pageSize=50');
  });

  it('欠款、计划和代付的子筛选在切走后保留，页面重置仍清掉代付筛选', async () => {
    await mount();
    await clickText(host, '公司欠他人');
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');

    await goto('plan');
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/income-plans'))).toEqual([
      '/api/v1/finance/income-plans?page=1&pageSize=30',
    ]);
    expect((host.textContent ?? '').includes('列表中无数据存在！')).toBe(true);
    await clickText(host, '与房源有关收支计划');
    await settle();
    expect(buttonByText(host, '与房源有关收支计划').className.includes('font-semibold')).toBe(true);
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/plan')).at(-1)).toBe(
      '/api/v1/finance/plan?hasHousing=true',
    );
    expect((host.textContent ?? '').includes('暂无收支计划数据')).toBe(true);
    await clickText(host, '与房源无关收支计划');
    await settle();
    expect(buttonByText(host, '与房源无关收支计划').className.includes('font-semibold')).toBe(true);
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/income-plans')).length).toBe(2);

    await goto('payouts');
    expect(buttonByText(host, '账单批量代付').className).toContain('font-semibold');
    expect(Array.from(host.querySelectorAll('button')).filter((el) => el.textContent?.trim() === '批量代付导入')).toHaveLength(0);
    await clickText(host, '文件批量代付');
    const payee = inputByPlaceholder(host, '转款姓名');
    await act(async () => {
      setInputValue(payee, '测试-勿用 李四');
    });
    expect(payee.value).toBe('测试-勿用 李四');
    expect(Array.from(host.querySelectorAll('button')).filter((el) => el.textContent?.trim() === '批量代付导入')).toHaveLength(1);

    await goto('arrears');
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');
    expect(host.textContent).not.toContain('转款姓名');
    await clickText(host, '重置');
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');
    expect(inputByPlaceholder(host, '搜索').value).toBe('');

    await goto('plan');
    expect(buttonByText(host, '与房源无关收支计划').className.includes('font-semibold')).toBe(true);
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/income-plans')).length).toBe(3);

    await goto('payouts');
    expect(inputByPlaceholder(host, '转款姓名').value).toBe('');
    expect(buttonByText(host, '文件批量代付').className).toContain('font-semibold');
    expect(Array.from(host.querySelectorAll('button')).filter((el) => el.textContent?.trim() === '批量代付导入')).toHaveLength(1);
  });

  it('关账只出现在流水账工具栏，且位于全部展开之后、导入备注之前', async () => {
    const toolbarLabels = () =>
      Array.from(host.querySelectorAll('button'))
        .map((button) => button.textContent?.trim() ?? '')
        .filter((label) => ['全部展开', '关账', '导入备注', '导出汇总', '导出明细'].includes(label));

    await mount();
    expect(toolbarLabels().includes('关账')).toBe(false);

    await goto('unposted');
    expect(toolbarLabels()).toEqual(['全部展开', '导入备注', '导出汇总', '导出明细']);

    await goto('flows');
    expect(toolbarLabels()).toEqual(['全部展开', '关账', '导入备注', '导出汇总', '导出明细']);

    await goto('reversals');
    expect(toolbarLabels().includes('关账')).toBe(false);

    await goto('bills');
    expect(toolbarLabels().includes('关账')).toBe(false);
  });

  it('流水翻页取服务端 total，展开汇总时请求 bills/balance-summary 并展示六项/四项原文', async () => {
    await mount();
    await goto('flows');
    await settle();
    expect(paths()).toContain('/api/v1/finance/flows?page=1&pageSize=30');
    expect(host.textContent).toContain('第 1 页/共 40 条');
    await clickLabel(host, '下一页');
    await settle();
    expect(paths()).toContain('/api/v1/finance/flows?page=2&pageSize=30');
    expect(host.querySelector('input[aria-label="选择流水 测试-勿用 FLOW-31"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="选择流水 测试-勿用 FLOW-01"]')).toBeNull();
    const search = inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人');
    const startDate = host.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async () => {
      setInputValue(search, '测试-勿用 FLOW');
      setInputValue(startDate, '2026-11-01');
    });
    await settle();
    await clickText(host, '展开收支余额统计');
    await settle();
    const filters = 'keyword=%E6%B5%8B%E8%AF%95-%E5%8B%BF%E7%94%A8+FLOW&startDate=2026-11-01';
    expect(paths()).toContain(`/api/v1/finance/flows?${filters}&page=1&pageSize=30`);
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/bills/balance-summary'))).toEqual([
      `/api/v1/finance/bills/balance-summary?${filters}`,
    ]);
    const summaryRows = Array.from(host.querySelectorAll('div'))
      .map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
      .filter(
        (text) =>
          (text.startsWith('收入汇总：') && !text.includes('支出汇总')) ||
          (text.startsWith('支出汇总：') && !text.includes('收入汇总')),
      );
    expect(summaryRows).toEqual([
      '收入汇总：应收 +350.00｜代金券 0.00｜定金抵扣 0.00｜技术服务费结算 0.00｜公司欠他人 0.00｜汇总实收 0.00',
      '支出汇总：应付 0.00｜技术服务费结算 0.00｜他人欠公司 0.00｜汇总实付 0.00',
    ]);
  });

  it('日期筛选变化时账单与流水都重置到第 1 页', async () => {
    nav.tab = 'bills';
    await mount();
    await clickLabel(host, '下一页');
    await settle();
    expect(
      paths().filter((path) => path.startsWith('/api/v1/finance/bills?')).at(-1),
    ).toBe('/api/v1/finance/bills?quickFilter=UNSETTLED&page=2&pageSize=30');

    const billStart = host.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async () => {
      setInputValue(billStart, '2026-11-01');
    });
    await settle();
    expect(
      paths().filter((path) => path.startsWith('/api/v1/finance/bills?')).at(-1),
    ).toBe('/api/v1/finance/bills?startDate=2026-11-01&quickFilter=UNSETTLED&page=1&pageSize=30');

    await clickText(host, '流水账');
    await settle();
    await clickLabel(host, '下一页');
    await settle();
    expect(
      paths().filter((path) => path.startsWith('/api/v1/finance/flows?')).at(-1),
    ).toBe('/api/v1/finance/flows?startDate=2026-11-01&page=2&pageSize=30');

    const flowDates = host.querySelectorAll<HTMLInputElement>('input[type="date"]');
    await act(async () => {
      setInputValue(flowDates[1]!, '2026-11-02');
    });
    await settle();
    expect(
      paths().filter((path) => path.startsWith('/api/v1/finance/flows?')).at(-1),
    ).toBe('/api/v1/finance/flows?startDate=2026-11-01&endDate=2026-11-02&page=1&pageSize=30');
  });

  it('流水合计遮蔽时不出现 NaN', async () => {
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/flows?')) {
        const u = new URL(url, 'http://localhost');
        return {
          data: flowItems().slice(0, Number(u.searchParams.get('pageSize') || 30)),
          meta: {
            requestId: 'test',
            timestamp: '',
            pagination: { page: 1, pageSize: 30, total: 40 },
          },
        };
      }
      if (url.startsWith('/api/v1/finance/bills/balance-summary?')) {
        return {
          data: {
            income: {
              pendingRecv: '***', receivable: '***', offset: '***', serviceFee: '***', received: '***',
              coupon: '***', earnest: '***', companyOwed: '***', summaryReceived: '***',
            },
            expense: {
              pendingPay: '***', payable: '***', offset: '***', serviceFee: '***', paid: '***',
              companyOwed: '***', summaryPaid: '***',
            },
          },
        };
      }
      if (url.startsWith('/api/v1/finance/arrears-records')) {
        return { data: mockArrearsRecords(url) };
      }
      if (url.startsWith('/api/v1/finance/bills?')) {
        return {
          data: [],
          meta: { requestId: 'test', timestamp: '', pagination: { page: 1, pageSize: 30, total: 0 } },
        };
      }
      if (url.startsWith('/api/v1/auth/work-context/stores')) {
        return {
          data: [{ id: 'store-a', storeName: '测试-勿用 门店A', cityId: 'city-a', cityName: '测试-勿用 城市A' }],
        };
      }
      return { data: [] };
    });
    await mount();
    await goto('flows');
    await settle();
    await clickText(host, '展开收支余额统计');
    await settle();
    expect(
      textIncludes(
        host,
        '收入汇总：应收 ***｜代金券 ***｜定金抵扣 ***｜技术服务费结算 ***｜公司欠他人 ***｜汇总实收 ***',
      ),
    ).toBe(true);
    expect(host.textContent).not.toContain('NaN');
  });

  it('账单展开汇总时发送列表的关键字和方向筛选', async () => {
    nav.tab = 'bills';
    await mount();
    const search = inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人');
    await act(async () => {
      setInputValue(search, '测试-勿用 小区A');
    });
    await clickText(host, '应收');
    await settle();

    await clickText(host, '展开收支余额统计');
    await settle();
    const filters = 'keyword=%E6%B5%8B%E8%AF%95-%E5%8B%BF%E7%94%A8+%E5%B0%8F%E5%8C%BAA&tradeDirection=RECEIVABLE';
    expect(paths()).toContain(`/api/v1/finance/bills?${filters}&page=1&pageSize=30`);
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/bills/balance-summary'))).toEqual([
      `/api/v1/finance/bills/balance-summary?${filters}`,
    ]);
    expect(
      textIncludes(
        host,
        '收入汇总：应收 +350.00｜代金券 0.00｜定金抵扣 0.00｜技术服务费结算 0.00｜公司欠他人 0.00｜汇总实收 0.00',
      ),
    ).toBe(true);
  });

  it('未删除的作废账单显示已作废并禁用核销', async () => {
    nav.tab = 'bills';
    const defaultRequest = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/finance/bills?quickFilter=UNSETTLED&page=1&pageSize=30') {
        return {
          data: [{ ...billItems()[0]!, billStatus: 'CANCELLED', debtAmount: '10.00' }],
          meta: { pagination: { page: 1, pageSize: 30, total: 1 } },
        };
      }
      return defaultRequest(path);
    });

    await mount();
    const row = host.querySelector('tbody tr')!;
    expect(row.textContent).toContain('H-01');
    expect(row.textContent).toContain('已作废');
    expect(row.textContent).not.toContain('核销');
    expect(row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled).toBe(true);
  });

  it('被遮蔽的账单编辑弹窗金额只读，提交请求体不带 receivableAmount', async () => {
    nav.tab = 'bills';
    const defaultRequest = apiRequest.getMockImplementation()!;
    const bill = {
      ...billItems()[0]!,
      id: 'BILL-EDIT-1',
      billCode: '测试-勿用-BILL-EDIT-1',
      houseCode: 'H-EDIT-1',
      version: 3,
      debtAmount: REDACTED_MONEY,
      receivableAmount: REDACTED_MONEY,
      realAmount: REDACTED_MONEY,
      lateFeeAmount: REDACTED_MONEY,
    };
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/finance/bills?quickFilter=UNSETTLED&page=1&pageSize=30') {
        return { data: [bill], meta: { pagination: { page: 1, pageSize: 30, total: 1 } } };
      }
      if (path === '/api/v1/finance/bills/BILL-EDIT-1') {
        return { data: { ...bill, remark: '', items: [], flows: [] } };
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, 'H-EDIT-1');
    await settle();
    await clickText(host, '编辑账单');

    const form = formContaining(document.body, '修改未结账单');
    const inputs = form.querySelectorAll<HTMLInputElement>('input');
    expect(inputs[0]?.value).toBe(REDACTED_MONEY);
    expect(inputs[0]?.readOnly).toBe(true);
    expect(inputs[1]?.value).toBe('2026-11-01');

    await act(async () => {
      setInputValue(inputs[2]!, '测试-勿用 只改备注');
    });
    await clickText(form, '保存账单修改');
    await settle();

    const patchCall = apiRequest.mock.calls.find(
      (call) => String(call[0]) === '/api/v1/finance/bills/BILL-EDIT-1' && call[1]?.method === 'PATCH',
    );
    if (!patchCall) throw new Error('未提交账单修改请求');
    expect(patchCall[1]?.body).toEqual({
      tradeDate: '2026-11-01',
      remark: '测试-勿用 只改备注',
      isBadDebt: false,
      isFrozen: false,
      version: 3,
    });
    expect(patchCall[1]?.body).not.toHaveProperty('receivableAmount');
  });

  it('金额可见时编辑弹窗可改金额，提交请求体与 main 一致', async () => {
    nav.tab = 'bills';
    const defaultRequest = apiRequest.getMockImplementation()!;
    const bill = {
      ...billItems()[0]!,
      id: 'BILL-EDIT-2',
      billCode: '测试-勿用-BILL-EDIT-2',
      houseCode: 'H-EDIT-2',
      version: 4,
      debtAmount: '5200.00',
      receivableAmount: '5200.00',
      realAmount: '0.00',
      lateFeeAmount: '0.00',
    };
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/finance/bills?quickFilter=UNSETTLED&page=1&pageSize=30') {
        return { data: [bill], meta: { pagination: { page: 1, pageSize: 30, total: 1 } } };
      }
      if (path === '/api/v1/finance/bills/BILL-EDIT-2') {
        return { data: { ...bill, remark: '', items: [], flows: [] } };
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, 'H-EDIT-2');
    await settle();
    await clickText(host, '编辑账单');

    const form = formContaining(document.body, '修改未结账单');
    const inputs = form.querySelectorAll<HTMLInputElement>('input');
    expect(inputs[0]?.value).toBe('5200.00');
    expect(inputs[0]?.readOnly).toBe(false);

    await act(async () => {
      setInputValue(inputs[0]!, '5300.50');
      setInputValue(inputs[2]!, '测试-勿用 可见改价');
    });
    await clickText(form, '保存账单修改');
    await settle();

    const patchCall = apiRequest.mock.calls.find(
      (call) => String(call[0]) === '/api/v1/finance/bills/BILL-EDIT-2' && call[1]?.method === 'PATCH',
    );
    if (!patchCall) throw new Error('未提交账单修改请求');
    expect(patchCall[1]?.body).toEqual({
      receivableAmount: '5300.50',
      tradeDate: '2026-11-01',
      remark: '测试-勿用 可见改价',
      isBadDebt: false,
      isFrozen: false,
      version: 4,
    });
  });

  it('未出纳财务第 2 页从出纳列「未支出」发起代付时提交该行流水与门店', async () => {
    nav.tab = 'unposted';
    const defaultRequest = apiRequest.getMockImplementation()!;
    const flow = {
      ...flowItems()[39]!,
      tradeDirection: 'PAYABLE',
      cashierStatus: 'PENDING',
      storeId: 'store-a',
      counterpartyName: '测试-勿用 代付收款人',
    };
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/finance/flows?cashierStatus=PENDING&natureCode=NORMAL&page=2&pageSize=30') {
        return {
          data: [...flowItems().slice(30, 39), flow],
          meta: { pagination: { page: 2, pageSize: 30, total: 40 } },
        };
      }
      if (path === '/api/v1/finance/wallets') return { data: [{ id: '测试-勿用-WALLET' }] };
      return defaultRequest(path);
    });

    await mount();
    await clickLabel(host, '下一页');
    await settle();
    expect(Array.from(host.querySelectorAll('button')).some((el) => el.textContent?.trim() === '代付')).toBe(false);
    await clickText(host, '未支出');
    await settle();
    expect(host.textContent).toContain('提交四段净额守恒代付单');
    await clickText(host, '确认代付排队');
    await settle();

    expect(apiRequest).toHaveBeenCalledWith('/api/v1/finance/payouts', expect.objectContaining({
      method: 'POST',
      body: expect.objectContaining({
        financeFlowId: flow.id,
        storeId: 'store-a',
        payeeName: '测试-勿用 代付收款人',
        shouldAmount: '10.00',
      }),
    }));
  });

  it('流水明细视图沿用服务端流水分页，不再二次切片', async () => {
    nav.tab = 'flows';
    await mount();
    await clickText(host, '明细');
    await settle();

    const footer = () =>
      Array.from(host.querySelectorAll('span'), (span) => span.textContent).filter(
        (label) => label?.startsWith('第 ') && label.endsWith(' 条'),
      );
    expect(footer()).toEqual(['第 1 页/共 40 条']);
    const next = host.querySelector<HTMLButtonElement>('button[aria-label="下一页"]');
    expect(next).not.toBeNull();
    expect(next?.disabled).toBe(false);

    await clickLabel(host, '下一页');
    await settle();
    expect(paths()).toContain('/api/v1/finance/flows?page=2&pageSize=30');
    expect(textIncludes(host, '测试-勿用 FLOW-31')).toBe(true);
    expect(textIncludes(host, '测试-勿用 FLOW-01')).toBe(false);
  });

  it('流水明细视图把一笔流水的多条分摊展开成多行，页脚总数仍是流水笔数', async () => {
    nav.tab = 'flows';
    const defaultRequest = apiRequest.getMockImplementation()!;
    const all: Array<
      ReturnType<typeof flowItems>[number] & {
        itemDetails?: Array<{
          subjectName: string;
          level1Code: string;
          level2Code: string;
          remark: null;
          allocatedAmount: string;
        }>;
      }
    > = flowItems();
    all[0] = {
      ...all[0]!,
      itemDetails: [
        {
          subjectName: '测试-勿用 科目A',
          level1Code: 'RENT',
          level2Code: 'RENT',
          remark: null,
          allocatedAmount: '4.00',
        },
        {
          subjectName: '测试-勿用 科目B',
          level1Code: 'RENT',
          level2Code: 'RENT',
          remark: null,
          allocatedAmount: '6.00',
        },
      ],
    };
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/flows?')) {
        const parsed = new URL(url, 'http://localhost');
        const page = Number(parsed.searchParams.get('page') || 1);
        const pageSize = Number(parsed.searchParams.get('pageSize') || 30);
        const start = (page - 1) * pageSize;
        return {
          data: all.slice(start, start + pageSize),
          meta: { pagination: { page, pageSize, total: 40 } },
        };
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, '明细');
    await settle();

    expect(host.querySelectorAll('tbody tr')).toHaveLength(31);
    expect(textIncludes(host, '测试-勿用 科目A')).toBe(true);
    expect(textIncludes(host, '测试-勿用 科目B')).toBe(true);
    expect(textIncludes(host, '第 1 页/共 40 条')).toBe(true);
  });

  it('冲红流水明细视图同样按服务端分页翻页', async () => {
    nav.tab = 'reversals';
    await mount();
    await clickText(host, '明细');
    await settle();

    expect(textIncludes(host, '第 1 页/共 40 条')).toBe(true);
    await clickLabel(host, '下一页');
    await settle();
    expect(paths()).toContain('/api/v1/finance/flows?natureCode=REVERSAL&page=2&pageSize=30');
    expect(textIncludes(host, '测试-勿用 FLOW-31')).toBe(true);
    expect(textIncludes(host, '测试-勿用 FLOW-01')).toBe(false);
  });

  it('账单汇总挂起时不回退到本页求和，遮蔽金额不产生 NaN', async () => {
    nav.tab = 'bills';
    const defaultRequest = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/bills?')) {
        const data = billItems()
          .slice(0, 30)
          .map((bill) => ({ ...bill, receivableAmount: '***', realAmount: '***', debtAmount: '***' }));
        return { data, meta: { pagination: { page: 1, pageSize: 30, total: 35 } } };
      }
      if (url.startsWith('/api/v1/finance/bills/balance-summary?')) {
        return new Promise(() => {});
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, '展开收支余额统计');
    await settle();
    expect(textIncludes(host, '收支余额统计加载中…')).toBe(true);
    expect(host.textContent).not.toContain('NaN');
    expect(host.textContent).not.toContain('应收付合计');
  });

  it('账单汇总请求失败时显示破折号而不是本页求和', async () => {
    nav.tab = 'bills';
    const defaultRequest = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/bills/balance-summary?')) {
        throw new Error('测试-勿用 汇总失败');
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, '展开收支余额统计');
    await settle();
    expect(textIncludes(host, '收支余额统计加载失败：—')).toBe(true);
    expect(host.textContent).not.toContain('NaN');
    expect(host.textContent).not.toContain('应收付合计');
  });

  it('账单换筛选后新汇总未返回时不显示旧值或本页求和', async () => {
    nav.tab = 'bills';
    const defaultRequest = apiRequest.getMockImplementation()!;
    let summaryCalls = 0;
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/bills/balance-summary?')) {
        summaryCalls += 1;
        if (summaryCalls === 1) {
          return {
            data: {
              income: {
                pendingRecv: '0.00',
                receivable: '350.00',
                offset: '0.00',
                serviceFee: '0.00',
                received: '0.00',
                coupon: '0.00',
                earnest: '0.00',
                companyOwed: '0.00',
                summaryReceived: '0.00',
              },
              expense: {
                pendingPay: '0.00',
                payable: '0.00',
                offset: '0.00',
                serviceFee: '0.00',
                paid: '0.00',
                companyOwed: '0.00',
                summaryPaid: '0.00',
              },
            },
          };
        }
        return new Promise(() => {});
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, '展开收支余额统计');
    await settle();
    expect(textIncludes(host, '应收 +350.00')).toBe(true);

    const search = inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人');
    await act(async () => {
      setInputValue(search, '测试-勿用 小区A');
    });
    await settle();
    expect(textIncludes(host, '收支余额统计加载中…')).toBe(true);
    expect(host.textContent).not.toContain('¥350.00');
    expect(host.textContent).not.toContain('应收付合计');
  });

  it('流水汇总挂起时不回退到本页求和，遮蔽金额不产生 NaN', async () => {
    nav.tab = 'flows';
    const defaultRequest = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/flows?')) {
        const data = flowItems()
          .slice(0, 30)
          .map((flow) => ({ ...flow, tradeAmount: '***' }));
        return { data, meta: { pagination: { page: 1, pageSize: 30, total: 40 } } };
      }
      if (url.startsWith('/api/v1/finance/bills/balance-summary?')) {
        return new Promise(() => {});
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, '展开收支余额统计');
    await settle();
    expect(textIncludes(host, '收支余额统计加载中…')).toBe(true);
    expect(host.textContent).not.toContain('NaN');
    expect(summaryRowTexts(host)).toEqual([]);
  });

  it('流水汇总请求失败时显示破折号而不是本页求和', async () => {
    nav.tab = 'flows';
    const defaultRequest = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/bills/balance-summary?')) {
        throw new Error('测试-勿用 汇总失败');
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, '展开收支余额统计');
    await settle();
    expect(textIncludes(host, '收支余额统计加载失败：—')).toBe(true);
    expect(host.textContent).not.toContain('NaN');
    expect(summaryRowTexts(host)).toEqual([]);
  });

  it('流水换筛选后新汇总未返回时不显示旧值或本页求和', async () => {
    nav.tab = 'flows';
    const defaultRequest = apiRequest.getMockImplementation()!;
    let summaryCalls = 0;
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/bills/balance-summary?')) {
        summaryCalls += 1;
        if (summaryCalls === 1) {
          return {
            data: {
              income: {
                pendingRecv: '0.00', receivable: '400.00', offset: '0.00', serviceFee: '0.00', received: '400.00',
                coupon: '0.00', earnest: '0.00', companyOwed: '0.00', summaryReceived: '400.00',
              },
              expense: {
                pendingPay: '0.00', payable: '0.00', offset: '0.00', serviceFee: '0.00', paid: '0.00',
                companyOwed: '0.00', summaryPaid: '0.00',
              },
            },
          };
        }
        return new Promise(() => {});
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, '展开收支余额统计');
    await settle();
    expect(textIncludes(host, '收入汇总：应收 +400.00')).toBe(true);

    const search = inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人');
    await act(async () => {
      setInputValue(search, '测试-勿用 FLOW');
    });
    await settle();
    expect(textIncludes(host, '收支余额统计加载中…')).toBe(true);
    expect(
      textIncludes(
        host,
        '收入汇总：应收 +400.00｜代金券 0.00｜定金抵扣 0.00｜技术服务费结算 0.00｜公司欠他人 0.00｜汇总实收 400.00',
      ),
    ).toBe(false);
    expect(summaryRowTexts(host)).toEqual([]);
  });

  it('单笔核销弹窗的收支方式含现金，选现金后请求体 paymentMethodCode 为 cash', async () => {
    nav.tab = 'bills';
    const defaultRequest = apiRequest.getMockImplementation()!;
    const bill = paymentMethodBill();
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/finance/bills?quickFilter=UNSETTLED&page=1&pageSize=30') {
        return {
          data: [bill],
          meta: { requestId: 'test', timestamp: '', pagination: { page: 1, pageSize: 30, total: 1 } },
        };
      }
      if (path === `/api/v1/finance/bills/${bill.id}/settle`) {
        return { data: {} };
      }
      return defaultRequest(path);
    });

    await mount();
    await clickText(host, '核销');
    await settle();

    const form = formContaining(document.body, '核销平账');
    const trigger = comboboxByLabel(form, '收支方式');
    const options = await openOptionList(trigger);
    expect(optionValues(options)).toEqual(['wechat_pay', 'alipay', 'bank_transfer', 'cash']);
    expect(optionLabels(options)).toEqual(['微信线上支付', '支付宝', '银行对公/对私转账', '现金收讫']);

    const cashOption = options.find((el) => el.getAttribute('data-value') === 'cash');
    if (!cashOption) throw new Error('未找到现金收讫选项');
    await act(async () => {
      cashOption.click();
    });
    expect(trigger.textContent?.trim()).toBe('现金收讫');

    await clickText(form, '幂等确认入账');
    await settle();

    const settleCall = apiRequest.mock.calls.find((call) => String(call[0]).endsWith('/settle'));
    if (!settleCall) throw new Error('未提交核销请求');
    expect(String(settleCall[0])).toBe(`/api/v1/finance/bills/${bill.id}/settle`);
    expect(settleCall[1]).toEqual(
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({
          paymentMethodCode: 'cash',
          tradeAmount: '10.00',
          version: 1,
        }),
      }),
    );
  });

  it('记账双权限：有 finance:bill:create 显示记账，无权限不显示且不发请求', async () => {
    nav.tab = 'bills';
    await mount();
    expect(buttonByText(host, '记账').disabled).toBe(false);

    deniedPermissions.add(AUTH_CODES.FINANCE_BILL_CREATE);
    await mount();
    expect(Array.from(host.querySelectorAll('button')).some((button) => button.textContent?.trim() === '记账')).toBe(false);
  });

  it('记账弹窗的交易方式覆盖线上收款且支模式含采集到的 8 项', async () => {
    nav.tab = 'bills';
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: () => undefined },
      close: { configurable: true, value: () => undefined },
    });

    await mount();
    await clickText(host, '记账');
    await settle();

    const dialog = document.querySelector('dialog');
    if (!(dialog instanceof HTMLDialogElement)) throw new Error('未打开记账弹窗');
    const trigger = dialog.querySelector('select[aria-label="交易方式"]');
    if (!(trigger instanceof HTMLSelectElement)) throw new Error('找不到交易方式下拉');
    expect(Array.from(trigger.options).map((option) => option.value)).toEqual([
      '',
      'online_collect',
      'bank_transfer',
      'cash',
      'wechat_pay',
      'alipay',
      'other',
      'qr_code',
      'file_payout',
    ]);
    expect(Array.from(trigger.options).map((option) => option.textContent?.trim())).toEqual([
      '请选择交易方式',
      '线上收款',
      '银行渠道收付',
      '现金',
      '微信',
      '支付宝',
      '其他',
      '二维码',
      '文件代付',
    ]);
  });

  it('批量核销弹窗的收付款方式选项与单笔核销完全一致', async () => {
    nav.tab = 'bills';
    const defaultRequest = apiRequest.getMockImplementation()!;
    const bill = paymentMethodBill();
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/finance/bills?quickFilter=UNSETTLED&page=1&pageSize=30') {
        return {
          data: [bill],
          meta: { requestId: 'test', timestamp: '', pagination: { page: 1, pageSize: 30, total: 1 } },
        };
      }
      return defaultRequest(path);
    });

    await mount();
    const selectAll = host.querySelector<HTMLInputElement>('input[aria-label="全选待核销账单"]');
    if (!selectAll) throw new Error('未找到全选待核销账单');
    await act(async () => {
      selectAll.click();
    });
    const batchButton = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('批量生成流水'),
    );
    if (!batchButton) throw new Error('未找到批量生成流水按钮');
    await act(async () => {
      batchButton.click();
    });
    await settle();

    const form = formContaining(document.body, '批量核销并生成流水');
    const trigger = comboboxByLabel(form, '收付款方式');
    const options = await openOptionList(trigger);
    expect(optionValues(options)).toEqual(['wechat_pay', 'alipay', 'bank_transfer', 'cash']);
    expect(optionLabels(options)).toEqual(['微信线上支付', '支付宝', '银行对公/对私转账', '现金收讫']);
  });

  it('账单状态药丸文字与顺序精确为 9 个，不含自拟的「待摊」', async () => {
    nav.tab = 'bills';
    await mount();
    const pillGroup = buttonByText(host, '全部').parentElement;
    expect(Array.from(pillGroup?.querySelectorAll('button') ?? []).map((el) => el.textContent?.trim())).toEqual([
      '全部',
      '应收',
      '应付',
      '待收',
      '待付',
      '逾期',
      '已收',
      '已付',
      '待平账',
    ]);
    expect(host.textContent).not.toContain('待摊');
  });

  it('流水账四个 tab 文案与顺序精确为账单、未出纳财务、流水账、冲红流水', async () => {
    nav.tab = 'bills';
    await mount();
    const strip = buttonByText(host, '账单').parentElement;
    if (!strip) throw new Error('找不到流水账 tab 条');
    expect(Array.from(strip.querySelectorAll('button')).map((el) => el.textContent?.trim())).toEqual([
      '账单',
      '未出纳财务',
      '流水账',
      '冲红流水',
    ]);
    expect(host.textContent).not.toContain('未出帐财务');
  });

  it('未出纳财务请求 cashierStatus=PENDING 且不带 ledgerStatus，流水账与冲红流水取数不变', async () => {
    nav.tab = 'unposted';
    await mount();
    const latestFlowListPath = () =>
      paths()
        .filter((path) => path.startsWith('/api/v1/finance/flows?'))
        .at(-1);
    const unpostedPath = latestFlowListPath();
    expect(unpostedPath).toBe(
      '/api/v1/finance/flows?cashierStatus=PENDING&natureCode=NORMAL&page=1&pageSize=30',
    );
    expect(unpostedPath).not.toContain('ledgerStatus');

    await goto('flows');
    expect(latestFlowListPath()).toBe('/api/v1/finance/flows?page=1&pageSize=30');

    await goto('reversals');
    expect(latestFlowListPath()).toBe('/api/v1/finance/flows?natureCode=REVERSAL&page=1&pageSize=30');
  });

  it('未出纳财务 tab 表头列精确，含出纳与收支账号，登记日期不再是登记时间', async () => {
    nav.tab = 'unposted';
    await mount();
    expect(flowHeaders()).toEqual([
      '房源编号',
      '店面',
      '物业地址',
      '收付款人',
      '流水来源',
      '入账日期',
      '应收支时间',
      '登记日期',
      '交易方式',
      '收支账号',
      '实收付金额',
      '备注',
      '审核',
      '复核',
      '出纳',
      '操作',
    ]);
    expect(flowHeaders()).not.toContain('登记时间');
  });

  it('未出纳财务的收支账号列显示流水钱包名，无钱包时显示短横线', async () => {
    nav.tab = 'unposted';
    const defaultRequest = apiRequest.getMockImplementation()!;
    const rows = flowItems()
      .slice(0, 2)
      .map((flow, index) => ({ ...flow, walletName: index === 0 ? '测试-勿用 收支账号A' : null }));
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).startsWith('/api/v1/finance/flows?')) {
        return { data: rows, meta: { pagination: { page: 1, pageSize: 30, total: 2 } } };
      }
      return defaultRequest(path);
    });
    await mount();
    const tableRows = host.querySelectorAll('tbody tr');
    expect(tableRows[0]?.querySelectorAll('td')[10]?.textContent).toBe('测试-勿用 收支账号A');
    expect(tableRows[1]?.querySelectorAll('td')[10]?.textContent).toBe('-');
  });

  it('流水账 tab 表头精确，只有出纳列没有审核复核列', async () => {
    nav.tab = 'flows';
    await mount();
    expect(flowHeaders()).toEqual([
      '房源编号',
      '店面',
      '物业地址',
      '收付款人',
      '流水来源',
      '入账日期',
      '应收支时间',
      '登记日期',
      '交易方式',
      '收支账号',
      '实收付金额',
      '备注',
      '出纳',
      '操作',
    ]);
    expect(flowHeaders()).not.toContain('审核');
    expect(flowHeaders()).not.toContain('复核');
  });

  it('冲红流水 tab 表头精确，没有出纳审核复核列', async () => {
    nav.tab = 'reversals';
    await mount();
    expect(flowHeaders()).toEqual([
      '房源编号',
      '店面',
      '物业地址',
      '收付款人',
      '流水来源',
      '入账日期',
      '应收支时间',
      '登记日期',
      '交易方式',
      '收支账号',
      '实收付金额',
      '备注',
      '操作',
    ]);
    expect(flowHeaders()).not.toContain('出纳');
    expect(flowHeaders()).not.toContain('审核');
    expect(flowHeaders()).not.toContain('复核');
  });

  it('未出纳财务底栏按钮精确为批量审核、复核、出纳、代付和更多下三项', async () => {
    nav.tab = 'unposted';
    await mount();
    expect(flowFooterButtons().map((el) => el.textContent?.trim())).toEqual([
      '批量审核',
      '批量复核',
      '批量出纳',
      '批量代付',
      '更多',
    ]);
    await clickFooterText('更多');
    expect(flowFooterButtons().map((el) => el.textContent?.trim())).toEqual([
      '批量审核',
      '批量复核',
      '批量出纳',
      '批量代付',
      '更多',
      '批量打印票据',
      '批量删除',
      '批量冲红删除',
    ]);
  });

  it('流水账底栏只有批量打印票据、批量删除、批量冲红删除', async () => {
    nav.tab = 'flows';
    await mount();
    expect(flowFooterButtons().map((el) => el.textContent?.trim())).toEqual([
      '批量打印票据',
      '批量删除',
      '批量冲红删除',
    ]);
    expect(flowFooterButtons().every((el) => el.disabled)).toBe(true);
    expect(flowFooterButtons().every((el) => el.title === '待采集')).toBe(true);
    expect(Array.from(host.querySelectorAll('button')).some((el) => el.textContent?.trim() === '批量审核')).toBe(false);
  });

  it('冲红流水底栏只有批量打印票据', async () => {
    nav.tab = 'reversals';
    await mount();
    expect(flowFooterButtons().map((el) => el.textContent?.trim())).toEqual(['批量打印票据']);
    expect(flowFooterButtons()[0]?.disabled).toBe(true);
    expect(flowFooterButtons()[0]?.title).toBe('待采集');
  });

  it('待采集按钮禁用且带 title，点击不发出请求', async () => {
    nav.tab = 'unposted';
    await mount();
    await clickFooterText('更多');
    const disabled = flowFooterButtons().filter((el) => el.title === '待采集');
    expect(disabled.map((el) => el.textContent?.trim())).toEqual([
      '批量代付',
      '批量打印票据',
      '批量删除',
      '批量冲红删除',
    ]);
    expect(disabled.every((el) => el.disabled)).toBe(true);
    const before = apiRequest.mock.calls.length;
    await act(async () => {
      disabled.forEach((el) => el.click());
    });
    expect(apiRequest.mock.calls.length).toBe(before);

    await goto('flows');
    const closeButton = buttonByText(host, '关账');
    expect(closeButton.disabled).toBe(false);
    expect(closeButton.title).toBe('');
    expect(closeButton.className).toBe(
      'mw-btn-primary inline-flex h-[28px] items-center gap-1 px-2.5 text-[11.5px] font-medium',
    );
    const flowsBefore = apiRequest.mock.calls.length;
    await act(async () => {
      closeButton.click();
    });
    expect(apiRequest.mock.calls.length).toBe(flowsBefore);
    expect(host.querySelector('[role="dialog"][aria-label="关账"]')).not.toBeNull();
  });

  it('批量审核在未出纳财务 tab 可用并提交审核阶段，在流水账 tab 不存在', async () => {
    nav.tab = 'unposted';
    const defaultRequest = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/finance/flows/batch-audit-transition') {
        return { data: { advancedCount: 1, errors: [] } };
      }
      return defaultRequest(path);
    });
    await mount();
    const selectAll = host.querySelector<HTMLInputElement>('input[aria-label="全选当前页流水"]');
    if (!selectAll) throw new Error('未找到全选当前页流水');
    await act(async () => {
      selectAll.click();
    });
    await settle();
    const auditButton = Array.from(host.querySelectorAll('button')).find((el) =>
      el.textContent?.trim().startsWith('批量审核'),
    );
    if (!auditButton) throw new Error('未找到批量审核按钮');
    expect(auditButton.disabled).toBe(false);
    await act(async () => {
      auditButton.click();
    });
    await settle();
    const batchCall = apiRequest.mock.calls.find(
      (call) => String(call[0]) === '/api/v1/finance/flows/batch-audit-transition',
    );
    if (!batchCall) throw new Error('未提交批量审核请求');
    expect(batchCall[1]).toEqual(
      expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({ targetStage: 'AUDIT', decision: 'APPROVED' }),
      }),
    );
    expect(host.textContent).toContain('已完成批量审核（成功 1 笔）');

    await goto('flows');
    expect(Array.from(host.querySelectorAll('button')).some((el) => el.textContent?.trim() === '批量审核')).toBe(
      false,
    );
    expect(Array.from(host.querySelectorAll('button')).some((el) => el.textContent?.trim() === '批量复核')).toBe(
      false,
    );
    expect(Array.from(host.querySelectorAll('button')).some((el) => el.textContent?.trim() === '批量出纳')).toBe(
      false,
    );
  });

  it('无审核权限时未出纳财务看不到批量审核和批量复核，但看得到批量出纳', async () => {
    deniedPermissions.add('finance:flow:audit');
    nav.tab = 'unposted';
    await mount();
    const labels = Array.from(host.querySelectorAll('button')).map((el) => el.textContent?.trim());
    expect(labels).not.toContain('批量审核');
    expect(labels).not.toContain('批量复核');
    expect(labels).toContain('批量出纳');
  });

  it('无出纳终审权限时未出纳财务看不到批量出纳，但看得到批量审核和批量复核', async () => {
    deniedPermissions.add('finance:flow:cashier_final');
    nav.tab = 'unposted';
    await mount();
    const labels = Array.from(host.querySelectorAll('button')).map((el) => el.textContent?.trim());
    expect(labels).not.toContain('批量出纳');
    expect(labels).toContain('批量审核');
    expect(labels).toContain('批量复核');
  });

  it('未出纳财务审核列显示未审核、未复核、未收入/未支出，筛选不再出现终审', async () => {
    nav.tab = 'unposted';
    const defaultRequest = apiRequest.getMockImplementation()!;
    const pending = flowItems()
      .slice(0, 2)
      .map((flow, index) => ({
        ...flow,
        tradeDirection: (index === 0 ? 'RECEIVABLE' : 'PAYABLE') as 'RECEIVABLE' | 'PAYABLE',
        auditStatus: 'PENDING',
        reviewStatus: 'PENDING',
        cashierStatus: 'PENDING',
      }));
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).startsWith('/api/v1/finance/flows?')) {
        return { data: pending, meta: { pagination: { page: 1, pageSize: 30, total: 2 } } };
      }
      return defaultRequest(path);
    });
    await mount();
    const rows = host.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('未审核');
    expect(rows[0]?.textContent).toContain('未复核');
    expect(rows[0]?.textContent).toContain('未收入');
    expect(rows[1]?.textContent).toContain('未支出');
    expect(host.textContent).not.toContain('待终审');
    expect(host.textContent).not.toContain('已终审');
  });

  it('账单 tab 默认高亮待平账并带上对应筛选请求', async () => {
    nav.tab = 'bills';
    await mount();
    const pendingPill = buttonByText(host, '待平账');
    expect(pendingPill.className).toContain('border-[#245ce5]');
    expect(pendingPill.className).toContain('font-medium');
    expect(buttonByText(host, '全部').className).not.toContain('font-medium');
    expect(paths()).toContain('/api/v1/finance/bills?quickFilter=UNSETTLED&page=1&pageSize=30');
  });
});

describe('财务入口与工作范围刷新保持原样', () => {
  const here = dirname(fileURLToPath(import.meta.url));

  it('财务菜单只在有账单查看权限时出现，三个标签入口地址不变', () => {
    const source = readFileSync(resolve(here, '../app-shell.tsx'), 'utf8');
    const finance = source.slice(source.indexOf("key: 'finance'"), source.indexOf("key: 'approval'"));
    expect(finance).toContain("label: '财务管理'");
    expect(finance).toContain('show: hasPermission(AUTH_CODES.FINANCE_BILL_VIEW)');
    expect(finance).toContain("label: '欠款统计'");
    expect(finance).toContain("href: '/finance?tab=arrears'");
    expect(finance).toContain("label: '收支计划'");
    expect(finance).toContain("href: '/finance?tab=plan'");
    expect(finance).toContain("label: '代付管理'");
    expect(finance).toContain("href: '/finance?tab=payouts'");
  });

  it('顶栏切换工作范围后仍整页刷新，而不是只改查询键', () => {
    const source = readFileSync(resolve(here, '../store-city-switcher.tsx'), 'utf8');
    expect(source).toContain('window.location.reload()');
  });

  it('财务页与工作区标签不再出现旧文案未出帐财务', () => {
    const page = readFileSync(resolve(here, '../../app/finance/page.tsx'), 'utf8');
    const tabs = readFileSync(resolve(here, '../workspace-tabs-provider.tsx'), 'utf8');
    expect(page).not.toContain('未出帐财务');
    expect(tabs).not.toContain('未出帐财务');
    expect(page).toContain('未出纳财务');
    expect(tabs).toContain('未出纳财务');
  });
});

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
import FinancePage from '@/app/finance/page';

const nav = vi.hoisted(() => ({ tab: 'arrears' }));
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
    hasPermission: () => true,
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

function billItems() {
  return Array.from({ length: 21 }, (_, index) => {
    const code = `BILL-${String(index + 1).padStart(2, '0')}`;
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
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.includes('/api/v1/finance/arrears-records')) {
        return { data: mockArrearsRecords(url) };
      }
      if (url.startsWith('/api/v1/finance/bills?')) return { data: billItems() };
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

  it('账单和流水仍共用分页：切标签回到第 1 页，页大小和关键字保持，空态文案不变', async () => {
    await mount();
    expect(textIncludes(host, '未还欠款总金额')).toBe(true);
    expect(host.querySelector('strong.font-mono')?.textContent).toBe('¥210.00');
    expect(textIncludes(host, '共 21 条')).toBe(true);
    expect(textIncludes(host, 'TEST-H-01')).toBe(true);
    expect(textIncludes(host, 'TEST-H-21')).toBe(false);
    expect(textIncludes(host, '测试-勿用 他公司')).toBe(false);
    const arrearsCalls = [...new Set(paths().filter((path) => path.includes('/api/v1/finance/arrears-records')))];
    expect(arrearsCalls).toHaveLength(1);
    const initialArrearsUrl = new URL(arrearsCalls[0]!, 'http://localhost');
    expect(initialArrearsUrl.searchParams.get('category')).toBe('OTHER_TO_US');
    expect(initialArrearsUrl.pathname).toBe('/api/v1/finance/arrears-records');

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

    await goto('bills');
    expect(textIncludes(host, '第 1 页/共 21 条')).toBe(true);
    expect(textIncludes(host, 'H-01')).toBe(true);
    expect(textIncludes(host, 'H-21')).toBe(false);
    expect(paths().some((path) => path === '/api/v1/finance/bills?pageSize=100')).toBe(true);

    await clickLabel(host, '下一页');
    expect(textIncludes(host, '第 2 页/共 21 条')).toBe(true);
    expect(textIncludes(host, 'H-21')).toBe(true);
    expect(textIncludes(host, 'H-01')).toBe(false);

    await clickText(host, '流水账');
    await settle();
    expect(textIncludes(host, '第 1 页/共 0 条')).toBe(true);
    expect(textIncludes(host, '暂无匹配的实收付流水记录')).toBe(true);
    expect(textIncludes(host, 'H-21')).toBe(false);
    expect(paths().some((path) => path === '/api/v1/finance/flows?pageSize=100')).toBe(true);

    await clickText(host, '账单');
    const billSearch = inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人');
    await act(async () => {
      setInputValue(billSearch, '测试-勿用 小区B');
    });
    expect(billSearch.value).toBe('测试-勿用 小区B');
    expect(textIncludes(host, '当前筛选条件下暂无账单记录')).toBe(true);
    expect(textIncludes(host, 'H-01')).toBe(false);

    await goto('arrears');
    expect(inputByPlaceholder(host, '搜索').value).toBe('测试-勿用 小区B');
    expect(textIncludes(host, '列表中无数据存在！')).toBe(true);

    await goto('bills');
    expect(inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人').value).toBe('测试-勿用 小区B');
    await clickText(host, '重置');
    expect(inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人').value).toBe('');
    expect(textIncludes(host, 'H-01')).toBe(true);

    await clickText(document.body, '20条/页');
    await clickText(document.body, '50条/页');
    expect(textIncludes(host, '第 1 页/共 21 条')).toBe(true);
    expect(textIncludes(host, 'H-01')).toBe(true);
    expect(textIncludes(host, 'H-21')).toBe(true);

    await clickText(host, '流水账');
    await settle();
    expect(buttonByText(host, '50条/页')).toBeInstanceOf(HTMLButtonElement);
    expect(textIncludes(host, '第 1 页/共 0 条')).toBe(true);
  });

  it('欠款、计划和代付的子筛选在切走后保留，页面重置仍清掉代付筛选', async () => {
    await mount();
    await clickText(host, '公司欠他人');
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');

    await goto('plan');
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/income-plans'))).toEqual([
      '/api/v1/finance/income-plans?page=1&pageSize=20',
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
    expect(host.textContent).not.toContain('导入文件批次');
    await clickText(host, '文件批量代付');
    const payee = inputByPlaceholder(host, '收款人姓名');
    await act(async () => {
      setInputValue(payee, '测试-勿用 李四');
    });
    expect(payee.value).toBe('测试-勿用 李四');
    expect(host.textContent).toContain('导入文件批次');

    await goto('arrears');
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');
    expect(host.textContent).not.toContain('收款人姓名');
    await clickText(host, '重置');
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');
    expect(inputByPlaceholder(host, '搜索').value).toBe('');

    await goto('plan');
    expect(buttonByText(host, '与房源无关收支计划').className.includes('font-semibold')).toBe(true);
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/income-plans')).length).toBe(3);

    await goto('payouts');
    expect(inputByPlaceholder(host, '收款人姓名').value).toBe('');
    expect(buttonByText(host, '文件批量代付').className).toContain('font-semibold');
    expect(host.textContent).toContain('导入文件批次');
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
});

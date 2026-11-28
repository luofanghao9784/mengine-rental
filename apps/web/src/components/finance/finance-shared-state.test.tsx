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

const ARREARS_SUMMARY = {
  totalCount: 35,
  arrearageMoney: '350.00',
  realPayMoney: '0.00',
  restTotalMoney: '350.00',
  overdueBuckets: { d1_3: 35, d4_7: 0, d8_15: 0, d15plus: 0 },
};

function arrearsItems() {
  return Array.from({ length: 35 }, (_, index) => {
    const code = `AR-${String(index + 1).padStart(2, '0')}`;
    return {
      id: code,
      billCode: code,
      storeName: '测试-勿用 门店A',
      houseCode: 'TEST-H',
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
      isBadDebt: false,
      billStatus: 'PENDING',
      billTerm: '1/1',
      lateFeeAmount: '0.00',
      syncStatus: 'SYNCED',
      version: 1,
    };
  });
}

function billItems() {
  return Array.from({ length: 35 }, (_, index) => {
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

function listQueryParams(apiPathPrefix: string, occurrence: 'first' | 'last' = 'first'): URLSearchParams {
  const matched = paths().filter((p) => p.startsWith(apiPathPrefix));
  const path = occurrence === 'last' ? matched.at(-1) : matched[0];
  expect(path, `应请求 ${apiPathPrefix}`).toBeDefined();
  return new URL(path!, 'http://localhost').searchParams;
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
      if (url.startsWith('/api/v1/finance/arrears')) {
        return { data: { summary: ARREARS_SUMMARY, items: arrearsItems() } };
      }
      if (url.startsWith('/api/v1/finance/bills?')) {
        const u = new URL(url, 'http://localhost');
        const page = Number(u.searchParams.get('page') || 1);
        const pageSize = Number(u.searchParams.get('pageSize') || 30);
        const all = billItems();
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
        return {
          data: [],
          meta: { requestId: 'test', timestamp: '', pagination: { page, pageSize, total: 0 } },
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
    expect(host.textContent).toContain('共 35 笔未结');
    expect(host.textContent).toContain('¥350.00');
    expect(host.textContent).toContain('1-3天: 35');
    expect(host.textContent).toContain('AR-01');
    expect(host.textContent).not.toContain('AR-31');
    expect(host.textContent).not.toContain('测试-勿用 他公司');
    expect([...new Set(paths().filter((path) => path.startsWith('/api/v1/finance/arrears')))]).toEqual([
      '/api/v1/finance/arrears',
    ]);

    await clickLabel(host, '下一页');
    expect(host.textContent).toContain('第 2 页/共 35 条');
    expect(host.textContent).toContain('AR-31');
    expect(host.textContent).not.toContain('AR-01');

    await goto('bills');
    expect(host.textContent).toContain('第 1 页/共 35 条');
    expect(host.textContent).toContain('H-01');
    expect(host.textContent).not.toContain('H-31');
    expect(listQueryParams('/api/v1/finance/bills?').get('pageSize')).toBe('30');
    expect(listQueryParams('/api/v1/finance/bills?').get('page')).toBe('1');

    await clickLabel(host, '下一页');
    await settle();
    expect(host.textContent).toContain('第 2 页/共 35 条');
    expect(host.textContent).toContain('H-31');
    expect(host.textContent).not.toContain('H-01');
    expect(listQueryParams('/api/v1/finance/bills?', 'last').get('page')).toBe('2');
    expect(listQueryParams('/api/v1/finance/bills?', 'last').get('pageSize')).toBe('30');

    await clickText(host, '流水账');
    await settle();
    expect(host.textContent).toContain('第 1 页/共 0 条');
    expect(host.textContent).toContain('暂无匹配的实收付流水记录');
    expect(host.textContent).not.toContain('H-21');
    expect(listQueryParams('/api/v1/finance/flows?').get('pageSize')).toBe('30');
    expect(listQueryParams('/api/v1/finance/flows?').get('page')).toBe('1');

    await clickText(host, '账单');
    const billSearch = inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人');
    await act(async () => {
      setInputValue(billSearch, '测试-勿用 小区B');
    });
    expect(billSearch.value).toBe('测试-勿用 小区B');
    expect(host.textContent).toContain('当前筛选条件下暂无账单记录');
    expect(host.textContent).not.toContain('H-01');

    await goto('arrears');
    expect(inputByPlaceholder(host, '账单号 / 物业地址 / 欠款人').value).toBe('测试-勿用 小区B');
    expect(host.textContent).toContain('暂无匹配的欠款账单记录');

    await goto('bills');
    expect(inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人').value).toBe('测试-勿用 小区B');
    await clickText(host, '重置');
    expect(inputByPlaceholder(host, '综合查询：物业地址/门牌号/房源编号/收付款人').value).toBe('');
    expect(host.textContent).toContain('H-01');

    const pageSizeSelect = host.querySelector('[aria-label="每页显示条数"]') as HTMLSelectElement;
    expect(pageSizeSelect).toBeInstanceOf(HTMLSelectElement);
    await act(async () => {
      pageSizeSelect.value = '50';
      pageSizeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(pageSizeSelect.value).toBe('50');
    expect(host.textContent).toContain('第 1 页/共 35 条');
    expect(host.textContent).toContain('H-01');
    expect(host.textContent).toContain('H-31');
    expect(listQueryParams('/api/v1/finance/bills?', 'last').get('pageSize')).toBe('50');

    await clickText(host, '流水账');
    await settle();
    const flowPageSizeSelect = host.querySelector('[aria-label="每页显示条数"]') as HTMLSelectElement;
    expect(flowPageSizeSelect.value).toBe('50');
    expect(host.textContent).toContain('第 1 页/共 0 条');
    expect(listQueryParams('/api/v1/finance/flows?', 'last').get('pageSize')).toBe('50');
  });

  it('欠款、计划和代付的子筛选在切走后保留，页面重置仍清掉代付筛选', async () => {
    await mount();
    await clickText(host, '公司欠他人');
    expect(buttonByText(host, '公司欠他人').className).toContain('font-semibold');

    await goto('plan');
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/plan'))).toEqual([
      '/api/v1/finance/plan?hasHousing=true',
    ]);
    expect(host.textContent).toContain('暂无收支计划数据');
    await clickText(host, '与房源无关收支计划');
    await settle();
    expect(buttonByText(host, '与房源无关收支计划').className).toContain('font-semibold');
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/plan')).at(-1)).toBe(
      '/api/v1/finance/plan?hasHousing=false',
    );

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
    expect(inputByPlaceholder(host, '账单号 / 物业地址 / 欠款人').value).toBe('');

    await goto('plan');
    expect(buttonByText(host, '与房源无关收支计划').className).toContain('font-semibold');
    expect(paths().filter((path) => path.startsWith('/api/v1/finance/plan')).at(-1)).toBe(
      '/api/v1/finance/plan?hasHousing=false',
    );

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

// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_CODES } from '@mengine/contracts';
import { REDACTED_MONEY, redactSettlementCommentNumbers } from '@mengine/domain-rules';
import FinancePage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const apiDownloadFile = vi.hoisted(() => vi.fn());
const navState = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  replace: vi.fn(),
}));
const authState = vi.hoisted(() => ({
  allowed: new Set<string>(),
  profile: {
    companyId: 'company-a',
    memberId: 'member-a',
    displayName: '测试-勿用 财务',
    workContext: {
      workScopeMode: 'STORE' as 'STORE' | 'CITY' | 'COMPANY',
      currentWorkCityId: 'city-1' as string | null,
      currentWorkStoreId: 'store-a' as string | null,
    } as
      | {
          workScopeMode: 'STORE' | 'CITY' | 'COMPANY';
          currentWorkCityId: string | null;
          currentWorkStoreId: string | null;
        }
      | undefined,
  },
}));

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile,
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => navState.searchParams,
  useRouter: () => ({ replace: navState.replace }),
  usePathname: () => '/finance',
}));

vi.mock('next/link', async () => {
  const ReactModule = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: unknown; children?: React.ReactNode }) =>
      ReactModule.createElement('a', { href: typeof href === 'string' ? href : '', ...rest }, children),
  };
});

vi.mock('@/components/app-shell', async () => {
  const ReactModule = await import('react');
  return {
    AppShell: ({ children }: { children?: React.ReactNode }) => ReactModule.createElement('div', null, children),
  };
});

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: authState.profile,
    loading: false,
    hasPermission: (code: string) => authState.allowed.has(code),
  }),
}));

vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({ data: [{ id: 'store-a', storeName: '测试-勿用 门店A' }] }),
}));

vi.mock('@/components/finance/arrears-tab', async () => {
  const ReactModule = await import('react');
  const Root = ({ children }: { children?: React.ReactNode }) => ReactModule.createElement('div', null, children);
  return {
    ArrearsTabRoot: Root,
    ArrearsTabPanel: () => null,
    ArrearsTabSubTabs: () => null,
    ArrearsTabToolbar: () => null,
  };
});

vi.mock('@/components/finance/plan-tab', async () => {
  const ReactModule = await import('react');
  const Root = ({ children }: { children?: React.ReactNode }) => ReactModule.createElement('div', null, children);
  return {
    PlanTabRoot: Root,
    PlanTabPanel: () => null,
    PlanTabSubTabs: () => null,
    PlanTabToolbar: () => null,
  };
});

vi.mock('@/components/finance/payouts-tab', async () => {
  const ReactModule = await import('react');
  const Root = ({ children }: { children?: React.ReactNode }) => ReactModule.createElement('div', null, children);
  return {
    PayoutsTabRoot: Root,
    PayoutsTabPanel: () => null,
    PayoutsTabSubTabs: () => null,
    PayoutsTabToolbar: () => null,
  };
});

interface BillFixture {
  id: string;
  billCode: string;
  storeId?: string | null;
  storeName?: string | null;
  houseCode?: string | null;
  areaName?: string | null;
  businessType?: string | null;
  salesmanName?: string | null;
  butlerName?: string | null;
  sourceType?: string;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  counterpartyName: string;
  propertyAddressSnapshot: string | null;
  billTerm: string | null;
  tradeDate: string;
  receivableAmount: string;
  realAmount: string;
  debtAmount: string;
  lateFeeAmount: string;
  billStatus: string;
  syncStatus: string;
  isOverdue: boolean;
  overdueDays: number;
  isBadDebt?: boolean;
  isFrozen?: boolean;
  remark?: string | null;
  evidencePictures?: string[];
  receivedWithoutFlow?: boolean;
  counterpartyPhone?: string | null;
  version: number;
}

interface CollectionRecordFixture {
  id: string;
  billId: string;
  registeredByMemberId: string;
  registeredByName: string;
  registeredAt: string;
  remark: string;
  createdAt: string;
}

interface FlowFixture {
  id: string;
  serialNumber: string;
  storeId?: string;
  storeName?: string | null;
  walletName?: string | null;
  houseCode?: string | null;
  sourceType?: string | null;
  counterpartyName?: string | null;
  propertyAddress?: string | null;
  billTradeDate?: string | null;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  paymentMethodCode: string;
  natureCode: string;
  tradeAmount: string;
  auditStatus: string;
  reviewStatus: string;
  cashierStatus: string;
  finalAuditStatus: string;
  ledgerStatus: string;
  isReversed: boolean;
  remark?: string | null;
  transactionAt: string;
  createdAt?: string;
  linkedBills?: Array<{
    billId: string;
    billCode: string;
    counterpartyName: string;
    propertyAddressSnapshot: string | null;
  }>;
  itemDetails?: Array<{
    subjectName: string;
    level1Code: string;
    level2Code: string;
    remark: string | null;
    allocatedAmount: string;
  }>;
  version: number;
}

function fixtureBill(overrides: Partial<BillFixture> = {}): BillFixture {
  return {
    id: 'bill-1',
    billCode: 'BILL-001',
    storeId: 'store-1',
    storeName: '测试-勿用 门店A',
    houseCode: 'TEST-H-1',
    areaName: '测试-勿用 区域A',
    businessType: 'LEASE',
    salesmanName: '测试-勿用 业务员',
    butlerName: '测试-勿用 管家',
    sourceType: 'MANUAL_ENTRY',
    tradeDirection: 'RECEIVABLE',
    counterpartyName: '测试-勿用 张三',
    propertyAddressSnapshot: '测试-勿用 小区A 1幢',
    billTerm: '1/1',
    tradeDate: '2026-11-01',
    receivableAmount: '100.00',
    realAmount: '0.00',
    debtAmount: '100.00',
    lateFeeAmount: '0.00',
    billStatus: 'PENDING',
    syncStatus: 'SYNCED',
    isOverdue: false,
    overdueDays: 0,
    isBadDebt: false,
    isFrozen: false,
    remark: '测试-勿用 备注',
    version: 1,
    ...overrides,
  };
}

function fixtureFlow(overrides: Partial<FlowFixture> = {}): FlowFixture {
  return {
    id: 'flow-1',
    serialNumber: 'FLOW-001',
    storeId: 'store-1',
    storeName: '测试-勿用 门店A',
    walletName: '默认账户',
    houseCode: 'TEST-H-1',
    sourceType: 'MANUAL_ENTRY',
    counterpartyName: '测试-勿用 房东',
    propertyAddress: '测试-勿用 小区A 1幢',
    billTradeDate: '2026-11-01',
    tradeDirection: 'PAYABLE',
    paymentMethodCode: 'bank_transfer',
    natureCode: 'NORMAL',
    tradeAmount: '100.00',
    auditStatus: 'APPROVED',
    reviewStatus: 'APPROVED',
    cashierStatus: 'PENDING',
    finalAuditStatus: 'PENDING',
    ledgerStatus: 'UNPOSTED',
    isReversed: false,
    remark: '测试-勿用 流水备注',
    transactionAt: '2026-11-01T10:00:00.000Z',
    createdAt: '2026-11-01T10:00:00.000Z',
    linkedBills: [
      {
        billId: 'bill-1',
        billCode: 'BILL-001',
        counterpartyName: '测试-勿用 房东',
        propertyAddressSnapshot: '测试-勿用 小区A 1幢',
      },
    ],
    itemDetails: [],
    version: 2,
    ...overrides,
  };
}

let billCatalog: BillFixture[] = [];
let flowCatalog: FlowFixture[] = [];
let collectionCatalog: CollectionRecordFixture[] = [];
let detailOverrides: Record<string, unknown> = {};

function fixtureCollectionRecord(overrides: Partial<CollectionRecordFixture> = {}): CollectionRecordFixture {
  return {
    id: 'collection-1',
    billId: 'bill-1',
    registeredByMemberId: 'member-a',
    registeredByName: '测试-勿用 财务',
    registeredAt: '2026-11-29',
    remark: '测试-勿用 第一次催收',
    createdAt: '2026-11-29T09:00:00.000Z',
    ...overrides,
  };
}

function fixtureBillItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 'item-1',
    billItemCode: 'ITEM-001',
    level1Code: 'RENT',
    level2Code: 'rent',
    subjectName: '房租',
    remark: null,
    amount: '100.00',
    realAmount: '0.00',
    couponMoney: '0.00',
    earnestMoney: '0.00',
    discountMoney: '0.00',
    rentFreeMoney: '0.00',
    lateMoney: '0.00',
    costBearingParty: 'TENANT',
    ...overrides,
  };
}

function isApiPath(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}?`);
}

function apiCallsTo(pathPrefix: string) {
  return apiRequest.mock.calls.filter((call) => String(call[0]).startsWith(pathPrefix));
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function buttonsByText(scope: ParentNode, name: string): HTMLButtonElement[] {
  return Array.from(scope.querySelectorAll('button')).filter((el) => el.textContent?.trim() === name);
}

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = buttonsByText(scope, name)[0];
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found;
}

function rowByText(scope: ParentNode, text: string): HTMLTableRowElement {
  const found = Array.from(scope.querySelectorAll('tr')).find((tr) => tr.textContent?.includes(text));
  if (!found) throw new Error(`找不到行：${text}`);
  return found;
}

async function click(element: Element | null) {
  if (!element) throw new Error('找不到要点击的元素');
  await act(async () => {
    (element as HTMLElement).click();
  });
  await settle();
}

async function typeTextarea(element: HTMLTextAreaElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

function menuButtons(menu: Element): string[] {
  return Array.from(menu.querySelectorAll('button')).map((el) => el.textContent?.trim() ?? '');
}

function Harness() {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <FinancePage />
    </QueryClientProvider>
  );
}

let mountSeq = 0;

function rowMoreButtons(scope: ParentNode, kind: 'bill' | 'flow'): HTMLButtonElement[] {
  const selector =
    kind === 'bill' ? 'button[aria-label^="账单更多操作 "]' : 'button[aria-label^="流水更多操作 "]';
  return Array.from(scope.querySelectorAll(selector)) as HTMLButtonElement[];
}

describe('财务账单行与流水行「更多」菜单对齐全房通', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    billCatalog = [fixtureBill()];
    flowCatalog = [fixtureFlow()];
    collectionCatalog = [];
    detailOverrides = {};
    navState.searchParams = new URLSearchParams('tab=bills');
    navState.replace.mockReset();
    authState.allowed = new Set<string>(Object.values(AUTH_CODES));
    authState.profile = {
      companyId: 'company-a',
      memberId: 'member-a',
      displayName: '测试-勿用 财务',
      workContext: {
        workScopeMode: 'STORE',
        currentWorkCityId: 'city-1',
        currentWorkStoreId: 'store-a',
      },
    };
    apiRequest.mockReset();
    apiDownloadFile.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/finance/bills/import') {
        return { data: { totalRows: 1, successCount: 1, failedCount: 0, errors: [] } };
      }
      if (path === '/api/v1/finance/flows/import-remarks') {
        return { data: { totalRows: 1, updatedCount: 1, notFoundSerials: [] } };
      }
      if (path === '/api/v1/finance/payouts/import') {
        return { data: { totalRows: 1, successCount: 1, failedCount: 0, errors: [] } };
      }
      if (isApiPath(path, '/api/v1/finance/bills')) {
        return { data: billCatalog, meta: { pagination: { total: billCatalog.length, page: 1, pageSize: 30 } } };
      }
      if (path.startsWith('/api/v1/finance/bills/bill-1/collection-records')) {
        return { data: { ...fixtureCollectionRecord({ remark: '测试-勿用 已保存' }) } };
      }
      if (path === '/api/v1/finance/bills/bill-1') {
        return {
          data: {
            ...(billCatalog[0] ?? fixtureBill()),
            items: [],
            flows: [],
            collectionRecords: collectionCatalog,
            ...detailOverrides,
          },
        };
      }
      if (isApiPath(path, '/api/v1/finance/flows')) {
        return { data: flowCatalog, meta: { pagination: { total: flowCatalog.length, page: 1, pageSize: 30 } } };
      }
      if (path.startsWith('/api/v1/org/members')) return { data: [] };
      return { data: [] };
    });
    apiDownloadFile.mockResolvedValue('测试-勿用.xlsx');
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

  async function mount(tab: 'bills' | 'flows' | 'unposted' | 'reversals') {
    navState.searchParams = new URLSearchParams(`tab=${tab}`);
    mountSeq += 1;
    await act(async () => {
      root.render(<Harness key={mountSeq} />);
    });
    await settle();
  }

  async function setFlowFilters(tab: 'flows' | 'reversals' | 'unposted', keyword: string) {
    async function selectFilter(label: string, option: string) {
      await click(host.querySelector(`[role="combobox"][aria-label="${label}"]`));
      await click(buttonByText(document.querySelector('[role="listbox"]')!, option));
    }
    await selectFilter('流水店面', '测试-勿用 门店A');
    await selectFilter('流水性质', '收入');
    await selectFilter('交易方式', '现金收讫');
    if (tab !== 'unposted') await selectFilter('审核状态', '待终审');

    const [start, end] = host.querySelectorAll<HTMLInputElement>('input[type="date"]');
    const search = host.querySelector<HTMLInputElement>('input[placeholder^="综合查询"]')!;
    await act(async () => {
      for (const [input, value] of [[search, keyword], [start, '2026-11-01'], [end, '2026-11-30']] as const) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await settle();
  }

  it.each(['flows', 'reversals', 'unposted'] as const)('%s 两种导出都使用列表的完整筛选，不带分页', async (tab) => {
    await mount(tab);
    const keyword = '测试-勿用 流水&289';
    await setFlowFilters(tab, keyword);
    const listPath = apiCallsTo('/api/v1/finance/flows?').at(-1)![0];
    const filters = new URL(listPath, 'http://localhost').searchParams;
    filters.delete('page');
    filters.delete('pageSize');
    expect(Object.fromEntries(filters)).toEqual({
      ...(tab === 'reversals' ? { natureCode: 'REVERSAL' } : {}),
      ...(tab === 'unposted' ? { cashierStatus: 'PENDING', natureCode: 'NORMAL' } : { finalAuditStatus: 'PENDING' }),
      storeId: 'store-a', tradeDirection: 'RECEIVABLE', paymentMethodCode: 'cash',
      keyword, startDate: '2026-11-01', endDate: '2026-11-30',
    });

    await click(buttonByText(host, '导出汇总'));
    await click(buttonByText(host, '导出明细'));
    expect(apiDownloadFile.mock.calls.map(([path]) => path)).toEqual([
      `/api/v1/finance/flows/export?${filters}&viewMode=summary`,
      `/api/v1/finance/flows/export?${filters}&viewMode=items`,
    ]);
  });

  function flowTableColumns(...labels: string[]) {
    const table = host.querySelector<HTMLTableElement>('.mw-qft-table');
    const headers = Array.from(table?.querySelectorAll('thead th') ?? [], (cell) => cell.textContent);
    for (const label of labels) expect(headers).toContain(label);
    return Array.from(table!.tBodies[0].rows, (row) => labels.map((label) => row.cells[headers.indexOf(label)].textContent));
  }

  const serial = '测试-勿用-未出纳流水';
  const rent = '测试-勿用 房租';
  const power = '测试-勿用 预存电费';
  const powerRemark = '测试-勿用 预存电费：预存电费，共5.00元=电量剩余10度*0.50元/度';
  const detailLabels = ['流水号', '费用科目', '分摊核销金额', '备注'];

  it.each([true, false])('未出纳明细：金额可见=%s，一笔两项逐格核对，切回一行', async (visible) => {
    const amount = (value: string) => visible ? value : REDACTED_MONEY;
    const remark = visible ? powerRemark : redactSettlementCommentNumbers(powerRemark);
    flowCatalog = [fixtureFlow({
      serialNumber: serial, tradeDirection: 'RECEIVABLE', tradeAmount: amount('80.50'),
      itemDetails: [
        { subjectName: rent, level1Code: 'income', level2Code: 'rent', remark: null, allocatedAmount: amount('85.50') },
        { subjectName: power, level1Code: 'expense', level2Code: 'electricity', remark, allocatedAmount: amount('-5.00') },
      ],
    })];
    await mount('unposted');
    expect(flowTableColumns('实收付金额')).toEqual([[`¥${amount('80.50')}`]]);
    await click(buttonByText(host, '明细'));
    expect(flowTableColumns(...detailLabels)).toEqual([
      [serial, rent, `¥${amount('85.50')}`, '—'], [serial, power, `¥${amount('-5.00')}`, remark],
    ]);
    expect(host.textContent).toContain('第 1 页/共 1 条');
    await click(buttonByText(host, '汇总'));
    expect(flowTableColumns('实收付金额')).toEqual([[`¥${amount('80.50')}`]]);
    expect(host.querySelector(`tbody input[aria-label="选择流水 ${serial}"]`)).not.toBeNull();
  });

  it.each([true, false])('未出纳明细：金额可见=%s，缺少分摊或空分摊均回退到流水金额和备注', async (visible) => {
    const original = '测试-勿用 1.【预存电费】-5.00';
    const remark = visible ? original : redactSettlementCommentNumbers(original);
    const tradeAmount = visible ? '5.00' : REDACTED_MONEY;
    flowCatalog = [
      fixtureFlow({ serialNumber: `${serial}收`, tradeDirection: 'RECEIVABLE', itemDetails: undefined, tradeAmount, remark }),
      fixtureFlow({ id: `${serial}付`, serialNumber: `${serial}付`, tradeDirection: 'PAYABLE', itemDetails: [], tradeAmount, remark }),
    ];
    await mount('unposted');
    await click(buttonByText(host, '明细'));
    expect(flowTableColumns(...detailLabels)).toEqual([
      [`${serial}收`, '应收核销', `¥${tradeAmount}`, remark], [`${serial}付`, '应付核销', `¥${tradeAmount}`, remark],
    ]);
  });

  it('未出纳明细：线上收款明细为分摊毛额，汇总为扣服务费后的净额', async () => {
    flowCatalog = [fixtureFlow({
      serialNumber: serial, tradeDirection: 'RECEIVABLE', paymentMethodCode: 'online_collect', tradeAmount: '99.70',
      itemDetails: [{ subjectName: rent, level1Code: 'income', level2Code: 'rent', allocatedAmount: '100.00', remark: null }],
    })];
    await mount('unposted');
    await click(buttonByText(host, '明细'));
    expect(flowTableColumns(...detailLabels)).toEqual([[serial, rent, '¥100.00', '—']]);
    await click(buttonByText(host, '汇总'));
    expect(flowTableColumns('实收付金额')).toEqual([['¥99.70']]);
  });

  it('未出纳明细：零笔时仍有表头和空态', async () => {
    flowCatalog = [];
    await mount('unposted');
    await click(buttonByText(host, '明细'));
    expect(host.querySelector('thead')?.textContent).toContain('分摊核销金额');
    expect(host.querySelector('tbody')?.textContent?.trim()).toBe('暂无匹配的流水明细记录');
  });

  it('未出纳明细：两次从第 2 页切换都保留筛选并回到第 1 页', async () => {
    flowCatalog = Array.from({ length: 31 }, (_, index) => fixtureFlow({
      id: `${serial}-${index}`, serialNumber: `${serial}-${index}`, tradeDirection: 'RECEIVABLE', paymentMethodCode: 'cash',
    }));
    const defaultRequest = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path: string) => {
      if (!isApiPath(path, '/api/v1/finance/flows')) return defaultRequest(path);
      const page = Number(new URL(path, 'http://localhost').searchParams.get('page'));
      return { data: flowCatalog.slice((page - 1) * 30, page * 30), meta: { pagination: { page, pageSize: 30, total: 31 } } };
    });
    await mount('unposted');
    await setFlowFilters('unposted', serial);
    function checkPage(page: number) {
      const path = apiCallsTo('/api/v1/finance/flows?').at(-1)![0];
      expect(Object.fromEntries(new URL(path, 'http://localhost').searchParams)).toEqual({
        storeId: 'store-a', tradeDirection: 'RECEIVABLE', paymentMethodCode: 'cash',
        keyword: serial, startDate: '2026-11-01', endDate: '2026-11-30',
        cashierStatus: 'PENDING', natureCode: 'NORMAL', page: String(page), pageSize: '30',
      });
      expect(host.textContent).toContain(`第 ${page} 页/共 31 条`);
    }
    for (const view of ['明细', '汇总']) {
      await click(host.querySelector('[aria-label="下一页"]'));
      checkPage(2);
      expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
      await click(buttonByText(host, view));
      checkPage(1);
      expect(host.querySelectorAll('tbody tr')).toHaveLength(30);
    }
  });

  it.each([
    ['收取张**99.70元', 1, '99.70'], ['信息技术服务费（商户）', 1, '99.70'], ['张小明', 0, '0.00'],
  ] as const)('流水账综合查询 %s：收支余额统计与列表用同一条件', async (keyword, count, income) => {
    const flow = fixtureFlow({
      tradeDirection: 'RECEIVABLE', tradeAmount: '99.70', counterpartyName: '张**',
      remark: '收取张**99.70元,1:【房租】100.00元;2:【信息技术服务费（商户）】-0.30元;',
    });
    apiRequest.mockImplementation(async (path: string) => {
      const url = new URL(path, 'http://localhost');
      const matches = flow.remark!.includes(url.searchParams.get('keyword') ?? '');
      if (url.pathname === '/api/v1/finance/flows') return { data: matches ? [flow] : [] };
      if (url.pathname === '/api/v1/finance/flows/summary') {
        const amount = matches ? '99.70' : '0.00';
        return { data: { totalCount: matches ? 1 : 0, incomeTotal: amount, expenseTotal: '0.00', balance: amount } };
      }
      if (url.pathname === '/api/v1/finance/bills/balance-summary') {
        return { data: { income: { summaryReceived: '0.00' }, expense: { summaryPaid: '0.00' } } };
      }
      return { data: [] };
    });
    await mount('flows');
    const input = host.querySelector<HTMLInputElement>('input[placeholder^="综合查询"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, keyword);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    await click(buttonByText(host, '展开收支余额统计'));
    const listQuery = new URL(apiCallsTo('/api/v1/finance/flows?').at(-1)![0], 'http://localhost').searchParams;
    expect(listQuery.get('keyword')).toBe(keyword);
    listQuery.delete('page');
    listQuery.delete('pageSize');
    expect(apiCallsTo('/api/v1/finance/flows/summary?').map(([url]) => url)).toEqual([
      `/api/v1/finance/flows/summary?${listQuery}`,
    ]);
    expect(apiCallsTo('/api/v1/finance/bills/balance-summary')).toEqual([]);
    expect(host.querySelectorAll('input[aria-label^="选择流水 "]').length).toBe(count);
    const remarks = host.querySelectorAll(`tbody td[title="${flow.remark}"]`);
    expect(Array.from(remarks, (cell) => cell.previousElementSibling?.textContent)).toEqual(count ? ['¥99.70'] : []);
    const stats = buttonByText(host, '收起收支余额统计').parentElement!;
    expect(Array.from(stats.querySelectorAll('strong'), (value) => value.textContent)).toEqual([
      `¥${income}`, '¥0.00', `¥${income}`, String(count),
    ]);
  });

  it('流水账列表的入账日期按上海业务日显示：上海 00:30 不写成前一天', async () => {
    flowCatalog = [fixtureFlow({ counterpartyName: '测试-勿用-上海日付款人', transactionAt: '2026-11-29T16:30:00.000Z' })];
    await mount('flows');
    const row = rowByText(host, '测试-勿用-上海日付款人');
    expect(row.textContent).toContain('2026-11-30');
    expect(row.textContent).not.toContain('2026-11-29');
  });

  it('未出纳明细的交易时间按上海业务日显示到分钟', async () => {
    flowCatalog = [fixtureFlow({
      counterpartyName: '测试-勿用-上海日付款人', transactionAt: '2026-11-29T16:30:00.000Z',
      itemDetails: [{ subjectName: '房租', level1Code: 'income', level2Code: 'rent', allocatedAmount: '100.00', remark: null }],
    })];
    await mount('unposted');
    await click(buttonByText(host, '明细'));
    expect(host.textContent).toContain('2026-11-30 00:30');
    expect(host.textContent).not.toContain('2026-11-29 16:30');
  });

  it('账单行操作只有「查看」+「更多」，更多菜单 4 项文本与顺序精确', async () => {
    billCatalog = [fixtureBill(), fixtureBill({ id: 'bill-2', billCode: 'BILL-002', counterpartyName: '测试-勿用 李四' })];
    await mount('bills');

    expect(buttonsByText(host, '查看')).toHaveLength(2);
    expect(rowMoreButtons(host, 'bill')).toHaveLength(2);
    expect(buttonsByText(host, '改价调整')).toHaveLength(0);

    await click(rowMoreButtons(host, 'bill')[0]!);
    const menu = host.querySelector('[aria-label="账单更多操作"]');
    expect(menu).not.toBeNull();
    expect(menuButtons(menu!)).toEqual(['添加催收过程', '修改', '删除', '发送催收短信']);

    const menuItems = Array.from(menu!.querySelectorAll('button'));
    expect(menuItems[0]!.disabled).toBe(false);
    expect(menuItems[2]!.disabled).toBe(true);
    expect(menuItems[2]!.title).toBe('待采集');
    expect(menuItems[3]!.disabled).toBe(true);
    expect(menuItems[3]!.title).toBe('待接入');
  });

  it('账单更多菜单 待采集/待接入项点击不发请求，点外部与 Esc 关闭，同一时刻只开一个', async () => {
    billCatalog = [fixtureBill(), fixtureBill({ id: 'bill-2', billCode: 'BILL-002' })];
    await mount('bills');
    const before = apiRequest.mock.calls.length;

    await click(rowMoreButtons(host, 'bill')[0]!);
    let menu = host.querySelector('[aria-label="账单更多操作"]')!;
    await click(menu.querySelectorAll('button')[0]!);
    expect(apiRequest.mock.calls.length).toBe(before);
    const collectionDialog = host.querySelector('[role="dialog"][aria-label="催收记录"]');
    expect(collectionDialog).not.toBeNull();
    await click(buttonByText(collectionDialog!, '关闭'));
    expect(host.querySelector('[role="dialog"][aria-label="催收记录"]')).toBeNull();

    await click(rowMoreButtons(host, 'bill')[0]!);
    menu = host.querySelector('[aria-label="账单更多操作"]')!;
    await click(menu.querySelectorAll('button')[2]!);
    await click(menu.querySelectorAll('button')[3]!);
    expect(apiRequest.mock.calls.length).toBe(before);
    expect(host.querySelector('[aria-label="账单更多操作"]')).not.toBeNull();

    await click(rowMoreButtons(host, 'bill')[1]!);
    expect(host.querySelectorAll('[aria-label="账单更多操作"]')).toHaveLength(1);

    await act(async () => {
      document.body.click();
    });
    await settle();
    expect(host.querySelector('[aria-label="账单更多操作"]')).toBeNull();

    await click(rowMoreButtons(host, 'bill')[0]!);
    expect(host.querySelector('[aria-label="账单更多操作"]')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await settle();
    expect(host.querySelector('[aria-label="账单更多操作"]')).toBeNull();
  });

  it('修改打开现有编辑账单弹窗，提交请求体与 main 一致；无金额权限时不提交金额', async () => {
    await mount('bills');
    await click(rowMoreButtons(host, 'bill')[0]!);
    await click(buttonsByText(host.querySelector('[aria-label="账单更多操作"]')!, '修改')[0]!);

    expect(host.textContent).toContain('修改未结账单 — BILL-001');
    await click(buttonByText(host, '保存账单修改'));
    expect(apiCallsTo('/api/v1/finance/bills/bill-1')).toHaveLength(1);
    expect(apiRequest.mock.calls.find((call) => String(call[0]) === '/api/v1/finance/bills/bill-1')?.[1]).toEqual({
      method: 'PATCH',
      sessionEpoch: 0,
      body: {
        receivableAmount: '100.00',
        tradeDate: '2026-11-01',
        remark: '测试-勿用 备注',
        isBadDebt: false,
        isFrozen: false,
        version: 1,
      },
    });

    apiRequest.mockClear();
    billCatalog = [fixtureBill({ receivableAmount: '***', debtAmount: '***' })];
    await mount('bills');
    await click(rowMoreButtons(host, 'bill')[0]!);
    await click(buttonByText(host.querySelector('[aria-label="账单更多操作"]')!, '修改'));
    const amountInput = host.querySelector('input[readonly]') as HTMLInputElement;
    expect(amountInput).toBeInstanceOf(HTMLInputElement);
    expect(amountInput.value).toBe('***');
    await click(buttonByText(host, '保存账单修改'));

    const patch = apiRequest.mock.calls.find((call) => String(call[0]) === '/api/v1/finance/bills/bill-1');
    expect(patch?.[1]).toEqual({
      method: 'PATCH',
      sessionEpoch: 0,
      body: {
        tradeDate: '2026-11-01',
        remark: '测试-勿用 备注',
        isBadDebt: false,
        isFrozen: false,
        version: 1,
      },
    });
  });

  it('作废能力保留在修改弹窗（待核），不把删除冒充作废', async () => {
    await mount('bills');
    await click(rowMoreButtons(host, 'bill')[0]!);
    const menu = host.querySelector('[aria-label="账单更多操作"]')!;
    expect(menuButtons(menu)).not.toContain('作废账单');
    await click(buttonByText(menu, '修改'));
    const legacyVoid = buttonsByText(host, '作废账单')[0]!;
    expect(legacyVoid.title).toBe('全房通无独立作废入口，保留既有能力（待核）');
    await click(legacyVoid);
    expect(host.textContent).toContain('作废未平账账单 — BILL-001');
  });

  it('流水行只有「查看」+「更多」，更多菜单 6 项文本与顺序精确，行上不再有红冲/推进审级/代付按钮', async () => {
    flowCatalog = [fixtureFlow(), fixtureFlow({ id: 'flow-2', serialNumber: 'FLOW-002' })];
    await mount('flows');

    expect(buttonsByText(host, '查看')).toHaveLength(2);
    expect(rowMoreButtons(host, 'flow')).toHaveLength(2);
    expect(buttonsByText(host, '红冲')).toHaveLength(0);
    expect(buttonsByText(host, '推进审级')).toHaveLength(0);
    expect(buttonsByText(host, '代付')).toHaveLength(0);

    await click(rowMoreButtons(host, 'flow')[0]!);
    const menu = host.querySelector('[aria-label="流水更多操作"]');
    expect(menu).not.toBeNull();
    expect(menuButtons(menu!)).toEqual([
      '修改财务流水',
      '删除财务',
      '冲红删除',
      '打印票据',
      '发送电子票据',
      '复制一条',
    ]);

    const items = Array.from(menu!.querySelectorAll('button'));
    expect(items[0]!.disabled).toBe(true);
    expect(items[0]!.title).toBe('待采集');
    expect(items[1]!.disabled).toBe(true);
    expect(items[1]!.title).toBe('待采集');
    expect(items[2]!.disabled).toBe(false);
    expect(items[3]!.disabled).toBe(true);
    expect(items[3]!.title).toBe('待采集');
    expect(items[4]!.disabled).toBe(true);
    expect(items[4]!.title).toBe('待接入');
    expect(items[5]!.disabled).toBe(true);
    expect(items[5]!.title).toBe('待采集');
  });

  it('流水待采集/待接入项点击不发请求，冲红删除请求路径/方法/请求体与 main 一致', async () => {
    await mount('flows');
    const before = apiRequest.mock.calls.length;
    await click(rowMoreButtons(host, 'flow')[0]!);
    const menu = host.querySelector('[aria-label="流水更多操作"]')!;
    const items = Array.from(menu.querySelectorAll('button'));
    await click(items[0]!);
    await click(items[1]!);
    await click(items[3]!);
    await click(items[4]!);
    await click(items[5]!);
    expect(apiRequest.mock.calls.length).toBe(before);
    expect(host.querySelector('[aria-label="流水更多操作"]')).not.toBeNull();

    await click(buttonByText(menu, '冲红删除'));
    expect(host.textContent).toContain('反平账红冲 — FLOW-001');
    await click(buttonByText(host, '确认红冲'));
    const reverseCall = apiRequest.mock.calls.find((call) => String(call[0]) === '/api/v1/finance/flows/flow-1/reverse');
    expect(reverseCall?.[1]).toEqual({
      method: 'POST',
      sessionEpoch: 0,
      withIdempotency: true,
      body: { reverseReason: '收付方式录入错误，需红冲重核', version: 2 },
    });
  });

  it('流水更多菜单点外部与 Esc 关闭，多行同一时刻只开一个', async () => {
    flowCatalog = [fixtureFlow(), fixtureFlow({ id: 'flow-2', serialNumber: 'FLOW-002' })];
    await mount('flows');

    await click(rowMoreButtons(host, 'flow')[0]!);
    await click(rowMoreButtons(host, 'flow')[1]!);
    expect(host.querySelectorAll('[aria-label="流水更多操作"]')).toHaveLength(1);

    await act(async () => {
      document.body.click();
    });
    await settle();
    expect(host.querySelector('[aria-label="流水更多操作"]')).toBeNull();

    await click(rowMoreButtons(host, 'flow')[0]!);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await settle();
    expect(host.querySelector('[aria-label="流水更多操作"]')).toBeNull();
  });

  it('未出纳财务 tab 出纳列「未支出」：有代付权限且出纳 PENDING 可点开代付弹窗，否则纯文本', async () => {
    await mount('unposted');
    const payoutButton = buttonsByText(host, '未支出')[0]!;
    expect(payoutButton.title).toBe('立即代付');
    await click(payoutButton);
    expect(host.textContent).toContain('提交四段净额守恒代付单');
    const amountInputs = Array.from(host.querySelectorAll('input')) as HTMLInputElement[];
    expect(amountInputs.some((input) => input.value === '100.00')).toBe(true);
  });

  it('未支出对无代付权限者、已出纳流水均为纯文本，不出现可点按钮', async () => {
    authState.allowed = new Set(
      Object.values(AUTH_CODES).filter((code) => code !== AUTH_CODES.FINANCE_PAYOUT_MANAGE),
    );
    await mount('unposted');
    expect(buttonsByText(host, '未支出')).toHaveLength(0);
    expect(host.textContent).toContain('未支出');

    authState.allowed = new Set<string>(Object.values(AUTH_CODES));
    flowCatalog = [fixtureFlow({ cashierStatus: 'APPROVED', finalAuditStatus: 'APPROVED' })];
    await mount('unposted');
    expect(buttonsByText(host, '未支出')).toHaveLength(0);
    expect(host.textContent).toContain('已支出');
  });

  it('权限双向：无账单制单权限不显示账单「更多」，无红冲权限不显示流水「更多」', async () => {
    authState.allowed = new Set(
      Object.values(AUTH_CODES).filter(
        (code) => code !== AUTH_CODES.FINANCE_BILL_CREATE && code !== AUTH_CODES.FINANCE_FLOW_REVERSE,
      ),
    );
    await mount('bills');
    expect(buttonsByText(host, '查看')).toHaveLength(1);
    expect(rowMoreButtons(host, 'bill')).toHaveLength(0);

    await mount('flows');
    expect(buttonsByText(host, '查看')).toHaveLength(1);
    expect(rowMoreButtons(host, 'flow')).toHaveLength(0);
  });

  it('冲红流水 tab 行操作保持现状：只有「查看」', async () => {
    flowCatalog = [fixtureFlow({ natureCode: 'REVERSAL', isReversed: true, cashierStatus: 'APPROVED' })];
    await mount('reversals');
    expect(buttonsByText(host, '查看')).toHaveLength(1);
    expect(rowMoreButtons(host, 'flow')).toHaveLength(0);
    expect(buttonsByText(host, '红冲')).toHaveLength(0);
    expect(buttonsByText(host, '推进审级')).toHaveLength(0);
    expect(buttonsByText(host, '代付')).toHaveLength(0);
  });

  it('账单行「添加催收过程」打开「催收记录」表单：字段、占位、0/200、说明原文、关闭/保存', async () => {
    await mount('bills');
    await click(rowMoreButtons(host, 'bill')[0]!);
    await click(buttonByText(host.querySelector('[aria-label="账单更多操作"]')!, '添加催收过程'));

    const dialog = host.querySelector('[role="dialog"][aria-label="催收记录"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain('登记时间');
    expect(dialog!.textContent).toContain('登记人');
    expect(dialog!.textContent).toContain('备注');
    expect(dialog!.textContent).toContain('0/200');
    expect(dialog!.textContent).toContain(
      '催收过程可以多次添加，新加的催收过程会在列表中替换之前的催收过程。点击列表中催收过程可查看该项的所有催收过程。',
    );

    const textarea = dialog!.querySelector('textarea')!;
    expect(textarea.placeholder).toBe('请输入备注内容');
    expect(textarea.getAttribute('maxlength')).toBe('200');

    const readOnlyInputs = Array.from(dialog!.querySelectorAll('input')).filter((input) => input.readOnly);
    expect(readOnlyInputs).toHaveLength(2);
    expect(readOnlyInputs[0]!.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(readOnlyInputs[1]!.value).toBe('测试-勿用 财务');

    await click(buttonByText(dialog!, '关闭'));
    expect(host.querySelector('[role="dialog"][aria-label="催收记录"]')).toBeNull();
    expect(apiCallsTo('/api/v1/finance/bills/bill-1/collection-records')).toHaveLength(0);

    await click(rowMoreButtons(host, 'bill')[0]!);
    await click(buttonByText(host.querySelector('[aria-label="账单更多操作"]')!, '添加催收过程'));
    const secondDialog = host.querySelector('[role="dialog"][aria-label="催收记录"]')!;
    const remark = '测试-勿用 催收备注';
    await typeTextarea(secondDialog.querySelector('textarea')!, remark);
    expect(secondDialog.textContent).toContain(`${remark.length}/200`);
    await click(buttonByText(secondDialog, '保存'));

    const post = apiCallsTo('/api/v1/finance/bills/bill-1/collection-records').find(
      (call) => String(call[0]) === '/api/v1/finance/bills/bill-1/collection-records',
    );
    expect(post?.[1]).toEqual({ method: 'POST', sessionEpoch: 0, body: { remark } });
    expect(host.querySelector('[role="dialog"][aria-label="催收记录"]')).toBeNull();
  });

  it('备注超过 200 字不能保存', async () => {
    await mount('bills');
    await click(rowMoreButtons(host, 'bill')[0]!);
    await click(buttonByText(host.querySelector('[aria-label="账单更多操作"]')!, '添加催收过程'));
    const dialog = host.querySelector('[role="dialog"][aria-label="催收记录"]')!;
    const before = apiCallsTo('/api/v1/finance/bills/bill-1/collection-records').length;

    await typeTextarea(dialog.querySelector('textarea')!, '测'.repeat(201));
    expect(dialog.textContent).toContain('201/200');
    const save = buttonByText(dialog, '保存');
    expect(save.disabled).toBe(true);
    await click(save);
    expect(apiCallsTo('/api/v1/finance/bills/bill-1/collection-records')).toHaveLength(before);
  });

  it('查看详情里链接名为「添加催收记录」，默认展示最新一条并可展开全部', async () => {
    collectionCatalog = [
      fixtureCollectionRecord({
        id: 'collection-2',
        remark: '测试-勿用 第二次催收',
        createdAt: '2026-11-29T10:00:00.000Z',
      }),
      fixtureCollectionRecord({
        id: 'collection-1',
        remark: '测试-勿用 第一次催收',
        createdAt: '2026-11-29T09:00:00.000Z',
      }),
    ];
    await mount('bills');
    await click(buttonsByText(host, '查看')[0]!);

    const detailDialog = host.querySelector('[role="dialog"][aria-label="查看详情"]');
    expect(detailDialog).not.toBeNull();
    expect(detailDialog!.textContent).toContain('添加催收记录');
    expect(detailDialog!.textContent).toContain('测试-勿用 第二次催收');
    expect(detailDialog!.textContent).not.toContain('测试-勿用 第一次催收');

    await click(buttonByText(host, '查看全部催收过程（2）'));
    expect(host.textContent).toContain('测试-勿用 第一次催收');

    await click(buttonByText(host, '添加催收记录'));
    expect(host.querySelector('[role="dialog"][aria-label="催收记录"]')).not.toBeNull();
  });

  it('查看详情按已采顺序铺开六个分区，基本信息字段齐全，底部「恢复为未收」可见但不写库', async () => {
    detailOverrides = {
      counterpartyPhone: '138****0000',
      remark: '测试-勿用 账单备注',
      items: [fixtureBillItem({ remark: '测试-勿用 明细备注' })],
      flows: [],
      collectionRecords: [fixtureCollectionRecord()],
      evidencePictures: [],
    };
    await mount('bills');
    await click(buttonsByText(host, '查看')[0]!);

    const dialog = host.querySelector('[role="dialog"][aria-label="查看详情"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelector('button[aria-label="关闭详情弹窗"]')).not.toBeNull();
    const sections = Array.from(dialog!.querySelectorAll('section')).map((s) => s.getAttribute('aria-label'));
    expect(sections).toEqual(['基本信息', '明细', '流水汇总', '备注', '图片', '催收记录']);
    expect(dialog!.textContent?.includes('费用明细')).toBe(false);
    expect(dialog!.textContent?.includes('关联流水')).toBe(false);

    const basicLabels = Array.from(
      dialog!.querySelectorAll('section[aria-label="基本信息"] > div > div'),
    ).map((field) => field.querySelector('span')?.textContent);
    expect(basicLabels).toEqual([
      '待平账金额：',
      '物业地址：',
      '收付状态：',
      '应收款日：',
      '店面：',
      '账单周期：',
      '应收金额：',
      '付款方姓名：',
      '账单编号：',
      '已收金额：',
      '联系电话：',
      '账单来源：',
    ]);
    expect(dialog!.textContent?.includes('138****0000')).toBe(true);

    const restore = buttonsByText(dialog!, '恢复为未收');
    expect(restore).toHaveLength(1);
    expect(restore[0]!.disabled).toBe(true);
    expect(restore[0]!.title).toBe('待采集（本次不写库）');

    expect(buttonsByText(dialog!, '添加催收记录')).toHaveLength(1);
    expect(buttonsByText(dialog!, '修改备注')).toHaveLength(0);
    expect(apiCallsTo('/api/v1/finance/bills/bill-1/settle')).toHaveLength(0);
    expect(apiCallsTo('/api/v1/finance/bills/bill-1')).toHaveLength(1);
  });

  it('流水汇总按已采形态展示已收入、交易方式、日期、备注与「修改备注」', async () => {
    const settlementRemark =
      '1.【预存水费】-100.00;2.【押金】-900.00;3.【保洁费】60.00;4.【预存电费】-0.31;5.【水费】287.00;6.【违约金】900.00;7.【超期房租】136.73;8.【物管费】14.65';
    detailOverrides = {
      items: [fixtureBillItem()],
      flows: [
        {
          id: 'flow-1',
          billItemId: 'item-1',
          serialNumber: 'FLOW-001',
          tradeDirection: 'RECEIVABLE',
          paymentMethodCode: 'online_collect',
          allocatedAmount: '398.07',
          finalAuditStatus: 'APPROVED',
          isReversed: false,
          transactionAt: '2026-11-29T10:00:00.000Z',
          remark: settlementRemark,
        },
      ],
      collectionRecords: [],
    };
    await mount('bills');
    await click(buttonsByText(host, '查看')[0]!);

    const dialog = host.querySelector('[role="dialog"][aria-label="查看详情"]')!;
    const flowSection = dialog.querySelector('section[aria-label="流水汇总"]')!;
    expect(flowSection.textContent?.includes('已收入 +398.07元 线上收款【2026-11-29】')).toBe(true);
    const remark = flowSection.querySelector('.break-all');
    expect(remark?.textContent).toBe(`备注：${settlementRemark}`);
    expect(buttonsByText(flowSection, '修改备注')).toHaveLength(1);
  });

  it.each(['-20.00', REDACTED_MONEY])('查看无明细房东首期：仅展示未冲现金支出（%s）', async allocatedAmount => {
    const hidden = allocatedAmount === REDACTED_MONEY;
    billCatalog = [fixtureBill({
      sourceType: 'CONTRACT_CYCLE', billTerm: '第1期', tradeDirection: 'PAYABLE', billStatus: 'PARTIAL',
      receivableAmount: hidden ? REDACTED_MONEY : '100.00', realAmount: hidden ? REDACTED_MONEY : '20.00',
      debtAmount: hidden ? REDACTED_MONEY : '80.00',
    })];
    const flow = {
      id: '测试-勿用-原流', billItemId: null, tradeDirection: 'PAYABLE', serialNumber: '测试-勿用-现金',
      paymentMethodCode: 'cash', allocatedAmount, transactionAt: '2032-01-01T12:00:00.000Z',
      finalAuditStatus: 'PENDING', isReversed: false, remark: null,
    };
    detailOverrides = { items: [], flows: [
      flow, { ...flow, id: '测试-勿用-已冲', isReversed: true, allocatedAmount: '-80.00' },
    ] };
    await mount('bills');
    await click(buttonsByText(host, '查看')[0]!);
    const summary = host.querySelector('[role="dialog"] section[aria-label="流水汇总"]')!;
    expect(buttonsByText(summary, '修改备注')).toHaveLength(1);
    expect(summary.textContent).toContain(`已支出 ${allocatedAmount}元 现金收讫【2032-01-01】`);
    expect(summary.textContent).not.toContain('-80.00元');
  });

  it('已收但无流水：详情已收金额与应收一致、流水汇总暂无流水，列表实收付金额显示 0', async () => {
    billCatalog = [
      fixtureBill({
        receivableAmount: '699.05',
        realAmount: '699.05',
        debtAmount: '0.00',
        billStatus: 'SETTLED',
        receivedWithoutFlow: true,
      }),
    ];
    detailOverrides = {
      items: [
        fixtureBillItem({ id: 'item-rent', billItemCode: 'ITEM-RENT', subjectName: '房租', amount: '631.40' }),
        fixtureBillItem({ id: 'item-mgmt', billItemCode: 'ITEM-MGMT', subjectName: '物管费', amount: '67.65' }),
      ],
      flows: [],
      collectionRecords: [
        fixtureCollectionRecord({ id: 'collection-2', remark: '测试-勿用 运营费扣除' }),
      ],
    };
    await mount('bills');

    const row = rowByText(host, 'TEST-H-1');
    expect(row.cells[13]!.textContent).toBe('¥0.00');

    await click(buttonsByText(host, '查看')[0]!);
    const dialog = host.querySelector('[role="dialog"][aria-label="查看详情"]')!;
    const basic = dialog.querySelector('section[aria-label="基本信息"]')!;
    expect(basic.textContent?.includes('收付状态：已收款')).toBe(true);
    expect(basic.textContent?.includes('已收金额：+¥699.05')).toBe(true);
    expect(dialog.querySelector('section[aria-label="流水汇总"]')!.textContent?.includes('暂无流水')).toBe(true);
    expect(dialog.textContent?.includes('(实收0.00 待收0.00)')).toBe(true);
    expect(dialog.textContent?.includes('测试-勿用 运营费扣除')).toBe(true);
    expect(apiCallsTo('/api/v1/finance/bills/bill-1/settle')).toHaveLength(0);
  });

  it('抵券已入账的单行明细待收等于扣券后金额，不再重复减券', async () => {
    billCatalog = [fixtureBill({ receivableAmount: '90.00', debtAmount: '90.00' })];
    detailOverrides = {
      receivableAmount: '90.00',
      debtAmount: '90.00',
      items: [
        fixtureBillItem({ id: 'item-rent', billItemCode: 'ITEM-RENT', amount: '90.00', couponMoney: '10.00' }),
      ],
      flows: [],
      collectionRecords: [],
    };
    await mount('bills');
    await click(buttonsByText(host, '查看')[0]!);

    const dialog = host.querySelector('[role="dialog"][aria-label="查看详情"]')!;
    expect(dialog.querySelector('section[aria-label="基本信息"]')!.textContent?.includes('待平账金额：+¥90.00')).toBe(true);
    expect(dialog.textContent?.includes('(实收0.00 待收90.00)')).toBe(true);
    expect(dialog.textContent?.includes('(实收0.00 待收80.00)')).toBe(false);
  });

  it('欠租结转后详情保留历史应收，基本信息和租金明细均显示待收 0.00', async () => {
    billCatalog = [fixtureBill({
      sourceType: 'CONTRACT_CYCLE', billStatus: 'SETTLED', receivableAmount: '0.00', debtAmount: '0.00',
    })];
    detailOverrides = {
      originalReceivableAmount: '90.00',
      items: [fixtureBillItem({
        subjectName: '测试-勿用 房租', amount: '90.00', realAmount: '0.00', couponMoney: '10.00', outstandingAmount: '0.00',
      })],
    };
    await mount('bills');
    await click(buttonsByText(host, '查看')[0]!);

    const dialog = host.querySelector('[role="dialog"][aria-label="查看详情"]')!;
    const basic = dialog.querySelector('section[aria-label="基本信息"]')!;
    expect(basic.textContent).toContain('待平账金额：+¥0.00');
    expect(basic.textContent).toContain('应收金额：+¥90.00');
    const rent = rowByText(dialog.querySelector('section[aria-label="明细"]')!, '测试-勿用 房租');
    expect(rent.cells[1]!.textContent).toBe('¥90.00');
    expect(rent.cells[2]!.textContent).toBe('(实收0.00 待收0.00)');
    expect(buttonsByText(dialog, '核销平账')).toHaveLength(0);
  });

  it('抵券已入账的两行明细待收为 40.00、50.00，合计等于账单欠款 90.00', async () => {
    billCatalog = [fixtureBill({ receivableAmount: '90.00', debtAmount: '90.00' })];
    detailOverrides = {
      receivableAmount: '90.00',
      debtAmount: '90.00',
      items: [
        fixtureBillItem({ id: 'item-1', billItemCode: 'ITEM-001', amount: '40.00', couponMoney: '10.00' }),
        fixtureBillItem({ id: 'item-2', billItemCode: 'ITEM-002', amount: '50.00' }),
      ],
      flows: [],
      collectionRecords: [],
    };
    await mount('bills');
    await click(buttonsByText(host, '查看')[0]!);

    const dialog = host.querySelector('[role="dialog"][aria-label="查看详情"]')!;
    expect(dialog.textContent?.includes('(实收0.00 待收40.00)')).toBe(true);
    expect(dialog.textContent?.includes('(实收0.00 待收50.00)')).toBe(true);
    expect(dialog.textContent?.includes('(实收0.00 待收30.00)')).toBe(false);
  });

  it('导入账单和流水备注时携带选文件时的工作范围，缺少工作范围时阻止提交（#1）', async () => {
    class MockFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        setTimeout(() => {
          this.result = 'data:application/octet-stream;base64,QQ==';
          this.onload?.();
        }, 0);
      }
    }
    vi.stubGlobal('FileReader', MockFileReader);

    await mount('bills');
    await click(buttonByText(host, '批量导入'));

    const billInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    const billFile = new File(['abc'], 'store-a-bills.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    Object.defineProperty(billInput, 'files', { value: [billFile], configurable: true });
    await act(async () => {
      billInput.dispatchEvent(new Event('change', { bubbles: true }));
      // 模拟文件读取完成前工作范围引用变化，仍应携带选文件瞬间的甲店范围。
      authState.profile.workContext = {
        workScopeMode: 'STORE',
        currentWorkCityId: 'city-1',
        currentWorkStoreId: 'store-b',
      };
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();

    const billImportCalls = apiCallsTo('/api/v1/finance/bills/import');
    expect(billImportCalls).toHaveLength(1);
    expect(billImportCalls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: {
        fileName: 'store-a-bills.xlsx',
        expectedWorkContext: {
          workScopeMode: 'STORE',
          currentWorkCityId: 'city-1',
          currentWorkStoreId: 'store-a',
        },
      },
    });

    await mount('flows');
    await click(buttonByText(host, '导入备注'));
    const flowInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    const flowFile = new File(['def'], 'store-b-remarks.xlsx');
    Object.defineProperty(flowInput, 'files', { value: [flowFile], configurable: true });
    await act(async () => {
      flowInput.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await settle();

    const remarkCalls = apiCallsTo('/api/v1/finance/flows/import-remarks');
    expect(remarkCalls).toHaveLength(1);
    expect(remarkCalls[0]?.[1]).toMatchObject({
      method: 'POST',
      body: {
        fileName: 'store-b-remarks.xlsx',
        expectedWorkContext: {
          workScopeMode: 'STORE',
          currentWorkCityId: 'city-1',
          currentWorkStoreId: 'store-b',
        },
      },
    });

    authState.profile.workContext = undefined;
    await mount('bills');
    await click(buttonByText(host, '批量导入'));
    const blockedInput = host.querySelector('input[type="file"]') as HTMLInputElement;
    const blockedFile = new File(['ghi'], 'blocked.xlsx');
    Object.defineProperty(blockedInput, 'files', { value: [blockedFile], configurable: true });
    await act(async () => {
      blockedInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(apiCallsTo('/api/v1/finance/bills/import')).toHaveLength(1);
    expect(host.textContent?.includes('当前工作范围未就绪，请刷新页面后再导入')).toBe(true);
    vi.unstubAllGlobals();
  });
});

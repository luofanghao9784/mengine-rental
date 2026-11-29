// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_CODES } from '@mengine/contracts';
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
  profile: { companyId: 'company-a', memberId: 'member-a', displayName: '测试-勿用 财务' },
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
  useWorkStores: () => ({ data: [] }),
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
    navState.searchParams = new URLSearchParams('tab=bills');
    navState.replace.mockReset();
    authState.allowed = new Set<string>(Object.values(AUTH_CODES));
    apiRequest.mockReset();
    apiDownloadFile.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      if (isApiPath(path, '/api/v1/finance/bills')) {
        return { data: billCatalog, meta: { pagination: { total: billCatalog.length, page: 1, pageSize: 30 } } };
      }
      if (path.startsWith('/api/v1/finance/bills/bill-1/collection-records')) {
        return { data: { ...fixtureCollectionRecord({ remark: '测试-勿用 已保存' }) } };
      }
      if (path === '/api/v1/finance/bills/bill-1') {
        return {
          data: {
            ...fixtureBill(),
            items: [],
            flows: [],
            collectionRecords: collectionCatalog,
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
    expect(post?.[1]).toEqual({ method: 'POST', body: { remark } });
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

    const collectionTab = Array.from(host.querySelectorAll('button')).find((button) =>
      button.textContent?.startsWith('催收记录'),
    );
    expect(collectionTab).toBeDefined();
    await click(collectionTab!);

    expect(host.textContent).toContain('添加催收记录');
    expect(host.textContent).toContain('测试-勿用 第二次催收');
    expect(host.textContent).not.toContain('测试-勿用 第一次催收');

    await click(buttonByText(host, '查看全部催收过程（2）'));
    expect(host.textContent).toContain('测试-勿用 第一次催收');

    await click(buttonByText(host, '添加催收记录'));
    expect(host.querySelector('[role="dialog"][aria-label="催收记录"]')).not.toBeNull();
  });
});

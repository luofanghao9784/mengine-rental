// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanTabPanel, PlanTabRoot, PlanTabSubTabs, PlanTabToolbar } from './plan-tab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const apiDownloadFile = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: {
      displayName: '测试-勿用 管理员',
      workContext: { currentWorkStoreId: 'store-a' },
    },
  }),
}));

vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({
    data: [{ id: 'store-a', storeName: '测试-勿用 门店A' }],
  }),
}));

interface PlanMonth {
  month: string;
  receivableTotal: string;
  payableTotal: string;
  settledReceivable: string;
  settledPayable: string;
  openReceivable: string;
  openPayable: string;
  netPlanned: string;
  billCount: number;
}

const INCOME_PLAN_LIST = '/api/v1/finance/income-plans?page=1&pageSize=20';
const INCOME_PLAN_EXPORT = '/api/v1/finance/income-plans/export?';

let housingRows: PlanMonth[] = [];
let unrelatedItems: unknown[] = [];
let unrelatedSummary = { totalAmount: '0.00', completedAmount: '0.00' };

function housingPlanPaths(): string[] {
  return apiRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.startsWith('/api/v1/finance/plan'));
}

function incomePlanPaths(): string[] {
  return apiRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.startsWith('/api/v1/finance/income-plans') && !path.includes('/export'));
}

function expectSubTabSelected(scope: ParentNode, label: string) {
  const className = buttonByText(scope, label).className;
  expect(className.includes('font-semibold')).toBe(true);
  expect(className.includes('text-[#245ce5]')).toBe(true);
}

function expectSubTabIdle(scope: ParentNode, label: string) {
  const className = buttonByText(scope, label).className;
  expect(className.includes('font-semibold')).toBe(false);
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

function Harness({
  active = true,
  profileReady = true,
  companyId = 'company-a',
  canCreateBill = true,
}: {
  active?: boolean;
  profileReady?: boolean;
  companyId?: string;
  canCreateBill?: boolean;
}) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }));
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  return (
    <QueryClientProvider client={client}>
      <PlanTabRoot
        active={active}
        companyId={companyId}
        profileReady={profileReady}
        canCreateBill={canCreateBill}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPage(1);
        }}
        onNotice={setNotice}
        onError={(message) => setError(message ?? '')}
      >
        <PlanTabSubTabs />
        <PlanTabToolbar />
        <PlanTabPanel />
        <output data-probe="notice">{notice}</output>
        <output data-probe="error">{error}</output>
      </PlanTabRoot>
    </QueryClientProvider>
  );
}

describe('收支计划标签（PR6 与房源无关）', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    housingRows = [];
    unrelatedItems = [];
    unrelatedSummary = { totalAmount: '0.00', completedAmount: '0.00' };
    apiRequest.mockReset();
    apiDownloadFile.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/plan')) return { data: housingRows };
      if (url.startsWith('/api/v1/finance/income-plans')) {
        return {
          data: {
            items: unrelatedItems,
            pagination: { page: 1, pageSize: 20, total: unrelatedItems.length },
            summary: unrelatedSummary,
          },
        };
      }
      return { data: [] };
    });
    apiDownloadFile.mockResolvedValue('与房源无关收支计划_2026-11-28.xlsx');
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

  async function mount(node: React.ReactElement) {
    await act(async () => {
      root.render(node);
    });
    await settle();
  }

  it('默认在「与房源无关」子标签并拉取 income-plans', async () => {
    await mount(<Harness />);
    expectSubTabSelected(host, '与房源无关收支计划');
    expectSubTabIdle(host, '与房源有关收支计划');
    const text = host.textContent ?? '';
    expect(text.includes('添加计划')).toBe(true);
    expect(text.includes('功能说明')).toBe(true);
    expect(text.includes('导出计划')).toBe(true);
    expect(Array.from(host.querySelectorAll('thead th')).map((th) => th.textContent?.trim())).toEqual([
      '店面',
      '计划类型',
      '款项种类',
      '款项原因',
      '款项关联人',
      '合计期数',
      '缴费间隔',
      '计划总金额',
      '录入人员',
      '已完成金额',
      '审核',
      '备注',
      '其他操作',
    ]);
    expect(text.includes('列表中无数据存在！')).toBe(true);
    expect(incomePlanPaths()).toEqual([INCOME_PLAN_LIST]);
    expect(housingPlanPaths()).toEqual([]);
  });

  it('无关筛选：计划类型为全部/应支/应收，更多展开款项种类、原因与审核状态', async () => {
    await mount(<Harness />);
    const planType = host.querySelector('button[aria-label="计划类型"]');
    if (!(planType instanceof HTMLButtonElement)) throw new Error('找不到计划类型下拉框');
    await act(async () => {
      planType.click();
    });
    expect(
      Array.from(document.querySelectorAll('button[role="option"]')).map((el) => el.textContent?.trim()),
    ).toEqual(['全部', '应支', '应收']);
    await act(async () => {
      planType.click();
    });

    expect(host.querySelector('button[aria-label="款项种类"]')).toBeNull();
    await clickText(host, '更多');
    expect(host.querySelector('button[aria-label="款项种类"]')).toBeInstanceOf(HTMLButtonElement);
    expect(host.querySelector('button[aria-label="款项原因"]')).toBeInstanceOf(HTMLButtonElement);
    expect(host.querySelector('button[aria-label="审核状态"]')).toBeInstanceOf(HTMLButtonElement);
    await clickText(host, '收起');
    expect(host.querySelector('button[aria-label="款项种类"]')).toBeNull();
  });

  it('无制单权限时不显示添加计划，无关列表仍请求', async () => {
    await mount(<Harness canCreateBill={false} />);
    const text = host.textContent ?? '';
    expect(text.includes('添加计划')).toBe(false);
    expect(text.includes('导出计划')).toBe(true);
    expect(incomePlanPaths()).toEqual([INCOME_PLAN_LIST]);
  });

  it('子标签切换分别请求 plan 与 income-plans，离开再回来仍默认无关', async () => {
    await mount(<Harness />);
    await clickText(host, '与房源有关收支计划');
    await settle();
    expect(housingPlanPaths()).toEqual(['/api/v1/finance/plan?hasHousing=true']);
    expectSubTabSelected(host, '与房源有关收支计划');
    expect((host.textContent ?? '').includes('暂无收支计划数据')).toBe(true);

    await clickText(host, '与房源无关收支计划');
    await settle();
    expect(incomePlanPaths().length).toBe(2);

    await mount(<Harness active={false} />);
    expect(host.querySelector('thead')).toBeNull();
    await mount(<Harness active />);
    expectSubTabSelected(host, '与房源无关收支计划');
  });

  it('有关子标签金额按接口字符串原样加人民币符号，正负净额颜色与改前一致', async () => {
    housingRows = [
      {
        month: '2026-11',
        receivableTotal: '120.50',
        payableTotal: '80.25',
        settledReceivable: '20.50',
        settledPayable: '30.25',
        openReceivable: '100.00',
        openPayable: '50.00',
        netPlanned: '40.25',
        billCount: 2,
      },
      {
        month: '2026-12',
        receivableTotal: '***',
        payableTotal: '***',
        settledReceivable: '***',
        settledPayable: '***',
        openReceivable: '***',
        openPayable: '***',
        netPlanned: '***',
        billCount: 1,
      },
      {
        month: '2027-01',
        receivableTotal: '10.00',
        payableTotal: '25.00',
        settledReceivable: '0.00',
        settledPayable: '0.00',
        openReceivable: '10.00',
        openPayable: '25.00',
        netPlanned: '-15.00',
        billCount: 1,
      },
    ];
    await mount(<Harness />);
    await clickText(host, '与房源有关收支计划');
    await settle();
    const text = host.textContent ?? '';
    expect(text.includes('2026-11')).toBe(true);
    expect(text.includes('2 笔')).toBe(true);
    expect(text.includes('¥120.50')).toBe(true);
    expect(text.includes('¥20.50')).toBe(true);
    expect(text.includes('¥100.00')).toBe(true);
    expect(text.includes('¥80.25')).toBe(true);
    expect(text.includes('¥30.25')).toBe(true);
    expect(text.includes('¥50.00')).toBe(true);
    expect(text.includes('¥40.25')).toBe(true);
    expect(text.includes('¥***')).toBe(true);
    expect(text.split('¥***').length - 1).toBe(7);
    expect(text.includes('¥-15.00')).toBe(true);

    const cellsOf = (month: string) => {
      const monthCell = Array.from(host.querySelectorAll('td')).find((td) => td.textContent?.trim() === month);
      const row = monthCell?.parentElement;
      if (!row) throw new Error(`找不到月份行：${month}`);
      return Array.from(row.querySelectorAll('td'));
    };
    const november = cellsOf('2026-11');
    const december = cellsOf('2026-12');
    const january = cellsOf('2027-01');
    expect(november[8]?.textContent?.trim()).toBe('¥40.25');
    expect(november[8]?.className.includes('text-[#245ce5]')).toBe(true);
    expect(december[2]?.textContent?.trim()).toBe('¥***');
    expect(december[8]?.textContent?.trim()).toBe('¥***');
    expect(december[8]?.className.includes('text-[#a43e42]')).toBe(true);
    expect(january[8]?.textContent?.trim()).toBe('¥-15.00');
    expect(january[8]?.className.includes('text-[#a43e42]')).toBe(true);
  });

  it('不在计划标签或没有档案时不请求，公司变化会重发', async () => {
    await mount(<Harness active={false} />);
    expect(incomePlanPaths()).toEqual([]);
    expect(housingPlanPaths()).toEqual([]);
    await mount(<Harness profileReady={false} />);
    expect(incomePlanPaths()).toEqual([]);
    await mount(<Harness companyId="company-a" />);
    await mount(<Harness companyId="company-b" />);
    expect(incomePlanPaths()).toEqual([INCOME_PLAN_LIST, INCOME_PLAN_LIST]);
  });

  it('导出：有关走 plan/export，无关走 income-plans/export', async () => {
    await mount(<Harness />);
    await clickText(host, '与房源有关收支计划');
    await settle();

    apiDownloadFile.mockResolvedValueOnce('收支计划汇总_2026-11-28.xlsx');
    const planSpy = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-11-28T00:00:00.000Z');
    await clickText(host, '导出计划');
    await settle();
    expect(apiDownloadFile).toHaveBeenCalledWith(
      '/api/v1/finance/plan/export?hasHousing=true',
      '收支计划汇总_2026-11-28.xlsx',
    );
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toBe(
      '已导出收支计划 Excel：收支计划汇总_2026-11-28.xlsx',
    );
    planSpy.mockRestore();

    await clickText(host, '与房源无关收支计划');
    await settle();
    apiDownloadFile.mockResolvedValueOnce('与房源无关收支计划_2026-11-28.xlsx');
    const unrelatedSpy = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-11-28T00:00:00.000Z');
    await clickText(host, '导出计划');
    await settle();
    expect(apiDownloadFile).toHaveBeenCalledWith(INCOME_PLAN_EXPORT, '与房源无关收支计划_2026-11-28.xlsx');
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toBe('已导出：与房源无关收支计划_2026-11-28.xlsx');
    unrelatedSpy.mockRestore();

    apiDownloadFile.mockRejectedValueOnce(new Error(''));
    await clickText(host, '导出计划');
    await settle();
    expect(host.querySelector('[data-probe="error"]')?.textContent).toBe('导出失败');
  });

  it('有关 tab 点添加计划只出现系统提示，不打开任何表单', async () => {
    await mount(<Harness />);
    await clickText(host, '与房源有关收支计划');
    await settle();
    await clickText(host, '添加计划');
    expect(host.textContent?.includes('添加与房源有关的计划需到对应的房源下面进行操作')).toBe(true);
    expect(host.querySelector('h2')?.textContent).toBe('系统提示');
    expect(host.textContent?.includes('添加其他计划')).toBe(false);
    expect(host.textContent?.includes('录入人员：')).toBe(false);
    await clickText(host, '关闭');
    expect(host.textContent?.includes('添加与房源有关的计划需到对应的房源下面进行操作')).toBe(false);
    expect(host.querySelector('h2')).toBeNull();
  });

  it('列表有数据时渲染各列、掩码金额和汇总，不可删除的行没有删除按钮', async () => {
    unrelatedItems = [
      {
        id: 'plan-protected',
        storeName: '测试-勿用 门店A',
        planTypeLabel: '应收',
        kindCode: '房租或押金类收入',
        reasonText: '测试-勿用 房租',
        relatedPartyLabel: '其他：测试-勿用 单位',
        periodCount: 12,
        intervalLabel: '1个月',
        totalAmount: '***',
        registrarName: '测试-勿用 管理员',
        completedAmount: '***',
        auditLabel: '未审核',
        remark: '测试-勿用 备注',
        canDelete: false,
      },
      {
        id: 'plan-normal',
        storeName: '测试-勿用 门店A',
        planTypeLabel: '应支',
        kindCode: '其他类支出',
        reasonText: '测试-勿用 普通',
        relatedPartyLabel: '供应商：测试-勿用 供应商',
        periodCount: 4,
        intervalLabel: '3个月',
        totalAmount: '200.00',
        registrarName: '测试-勿用 管理员',
        completedAmount: '0.00',
        auditLabel: '未审核',
        remark: '',
        canDelete: true,
      },
    ];
    unrelatedSummary = { totalAmount: '***', completedAmount: '***' };
    await mount(<Harness />);

    const rows = Array.from(host.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(2);
    expect(Array.from(rows[0].querySelectorAll('td')).map((td) => td.textContent?.trim())).toEqual([
      '测试-勿用 门店A',
      '应收',
      '房租或押金类收入',
      '测试-勿用 房租',
      '其他：测试-勿用 单位',
      '12',
      '1个月',
      '***',
      '测试-勿用 管理员',
      '***',
      '未审核',
      '测试-勿用 备注',
      '',
    ]);
    expect(Array.from(rows[1].querySelectorAll('td')).map((td) => td.textContent?.trim())).toEqual([
      '测试-勿用 门店A',
      '应支',
      '其他类支出',
      '测试-勿用 普通',
      '供应商：测试-勿用 供应商',
      '4',
      '3个月',
      '200.00',
      '测试-勿用 管理员',
      '0.00',
      '未审核',
      '',
      '删除',
    ]);
    const summaryText = Array.from(host.querySelectorAll('div'))
      .map((el) => el.textContent?.trim())
      .find((text) => text?.startsWith('计划总金额汇总：'));
    expect(summaryText).toBe('计划总金额汇总：***　已完成金额汇总：***');
    expect(Array.from(rows[0].querySelectorAll('button')).some((b) => b.textContent?.trim() === '删除')).toBe(false);
    expect(Array.from(rows[1].querySelectorAll('button')).some((b) => b.textContent?.trim() === '删除')).toBe(true);
  });

  it('点「收支计划统计报表」在当前应用内打开报表，不再提示未接入', async () => {
    await mount(<Harness />);
    await clickText(host, '收支计划统计报表');
    await settle();
    const text = host.textContent ?? '';
    expect(text.includes('与房源有关的应收计划报表')).toBe(true);
    expect(text.includes('与房源有关的应支计划报表')).toBe(true);
    expect(text.includes('与房源无关的应收计划报表')).toBe(true);
    expect(text.includes('与房源无关的应支计划报表')).toBe(true);
    expect(text.includes('未接入')).toBe(false);
    expect(text.includes('应收总额：0元 | 实收总额：0元')).toBe(true);
  });
});

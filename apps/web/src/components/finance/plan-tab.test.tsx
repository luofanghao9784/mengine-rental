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

let housingRows: PlanMonth[] = [];
let unrelatedItems: unknown[] = [];

function housingPlanPaths(): string[] {
  return apiRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.startsWith('/api/v1/finance/plan'));
}

function incomePlanPaths(): string[] {
  return apiRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.startsWith('/api/v1/finance/income-plans'));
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
  onAddPlan = () => undefined,
}: {
  active?: boolean;
  profileReady?: boolean;
  companyId?: string;
  canCreateBill?: boolean;
  onAddPlan?: () => void;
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
        onAddPlan={onAddPlan}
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
            summary: { totalAmount: '0.00', completedAmount: '0.00' },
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
    expect(buttonByText(host, '与房源无关收支计划').className).toContain('font-semibold');
    expect(buttonByText(host, '与房源有关收支计划').className).not.toContain('font-semibold');
    expect(host.textContent).toContain('添加计划');
    expect(host.textContent).toContain('功能说明');
    expect(host.textContent).toContain('导出计划');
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
    expect(host.textContent).toContain('列表中无数据存在！');
    expect(incomePlanPaths().length).toBeGreaterThan(0);
    expect(housingPlanPaths()).toEqual([]);
  });

  it('无制单权限时不显示添加计划，无关列表仍请求', async () => {
    await mount(<Harness canCreateBill={false} />);
    expect(host.textContent).not.toContain('添加计划');
    expect(host.textContent).toContain('导出计划');
    expect(incomePlanPaths().length).toBeGreaterThan(0);
  });

  it('子标签切换分别请求 plan 与 income-plans，离开再回来仍默认无关', async () => {
    await mount(<Harness />);
    await clickText(host, '与房源有关收支计划');
    await settle();
    expect(housingPlanPaths()).toContain('/api/v1/finance/plan?hasHousing=true');
    expect(buttonByText(host, '与房源有关收支计划').className).toContain('font-semibold');
    expect(host.textContent).toContain('暂无收支计划数据');

    await clickText(host, '与房源无关收支计划');
    await settle();
    expect(incomePlanPaths().length).toBeGreaterThan(1);

    await mount(<Harness active={false} />);
    expect(host.querySelector('thead')).toBeNull();
    await mount(<Harness active />);
    expect(buttonByText(host, '与房源无关收支计划').className).toContain('font-semibold');
  });

  it('有关子标签金额按接口字符串原样加人民币符号', async () => {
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
    expect(text).toContain('¥120.50');
    expect(text).toContain('¥-15.00');
    const january = Array.from(host.querySelectorAll('td')).find((td) => td.textContent?.trim() === '2027-01')?.parentElement;
    const netCell = january ? Array.from(january.querySelectorAll('td'))[8] : null;
    expect(netCell?.textContent?.trim()).toBe('¥-15.00');
    expect(netCell?.className).toContain('text-[#a43e42]');
  });

  it('不在计划标签或没有档案时不请求', async () => {
    await mount(<Harness active={false} />);
    expect(incomePlanPaths()).toEqual([]);
    expect(housingPlanPaths()).toEqual([]);
    await mount(<Harness profileReady={false} />);
    expect(incomePlanPaths()).toEqual([]);
    await mount(<Harness companyId="company-a" />);
    await mount(<Harness companyId="company-b" />);
    expect(incomePlanPaths().length).toBeGreaterThan(1);
  });

  it('导出与添加：有关走 onAddPlan 与 plan/export，无关走 income-plans/export', async () => {
    const added = vi.fn();
    await mount(<Harness onAddPlan={added} />);
    await clickText(host, '与房源有关收支计划');
    await settle();
    await clickText(host, '添加计划');
    expect(added).toHaveBeenCalledTimes(1);

    const planSpy = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-11-28T00:00:00.000Z');
    await clickText(host, '导出计划');
    await settle();
    expect(apiDownloadFile).toHaveBeenCalledWith(
      '/api/v1/finance/plan/export?hasHousing=true',
      '收支计划汇总_2026-11-28.xlsx',
    );
    planSpy.mockRestore();

    await clickText(host, '与房源无关收支计划');
    await settle();
    apiDownloadFile.mockResolvedValueOnce('与房源无关收支计划_2026-11-28.xlsx');
    const unrelatedSpy = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-11-28T00:00:00.000Z');
    await clickText(host, '导出计划');
    await settle();
    expect(apiDownloadFile).toHaveBeenCalledWith(
      expect.stringMatching(/^\/api\/v1\/finance\/income-plans\/export\?/),
      '与房源无关收支计划_2026-11-28.xlsx',
    );
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toContain('已导出');
    unrelatedSpy.mockRestore();

    apiDownloadFile.mockRejectedValueOnce(new Error(''));
    await clickText(host, '导出计划');
    await settle();
    expect(host.querySelector('[data-probe="error"]')?.textContent).toBe('导出失败');
  });
});
// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_CODES } from '@mengine/contracts';
import ApprovalsPage from './page';
import {
  AFTER_AUDIT_NOT_OPENED,
  APPROVAL_BUSINESS_TYPES,
  DELIVERY_NOT_OPENED,
  TENANT_BEFORE_NOT_OPENED,
} from '@/components/approvals/approval-business-config';
import { BATCH_APPROVE_CONFIRM_TEXT } from '@/components/settings/batch-approve-button';
import { APPROVAL_SETTINGS_MAIN_TABS } from '@/components/settings/approval-settings-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const navState = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  replace: vi.fn(),
}));
const authState = vi.hoisted(() => ({
  allowed: new Set<string>(),
  profile: { companyId: 'company-test', memberId: 'member-test', displayName: '测试-勿用 审批员' },
  approvalRows: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/lib/api', () => ({
  apiRequest,
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => navState.searchParams,
  useRouter: () => ({ replace: navState.replace }),
  usePathname: () => '/approvals',
}));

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
  useWorkStores: () => ({
    data: [
      { id: 'store-test-a', storeName: '测试-勿用 门店A', cityId: 'city-test', cityName: '测试城市' },
      { id: 'store-test-b', storeName: '测试-勿用 门店B', cityId: 'city-test', cityName: '测试城市' },
    ],
  }),
}));

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

function maybeButtonByText(scope: ParentNode, name: string): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name) as HTMLButtonElement | undefined;
}

function texts(scope: ParentNode, selector: string): string[] {
  return Array.from(scope.querySelectorAll(selector)).map((el) => el.textContent?.trim() ?? '');
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe('业务审批页 F4', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;
  let queryClient: QueryClient | null = null;

  beforeEach(() => {
    navState.searchParams = new URLSearchParams();
    navState.replace.mockReset();
    authState.allowed = new Set<string>();
    authState.approvalRows = [];
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (url: string) => {
      if (url === '/api/v1/approvals/scene-counts') return { data: {} };
      if (url.startsWith('/api/v1/approvals/')) return { data: { id: 'approval-test', approvalNo: 'AP-TEST', steps: [] } };
      if (url.startsWith('/api/v1/approvals')) return { data: authState.approvalRows };
      return { data: [] };
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    queryClient?.clear();
    queryClient = null;
  });

  async function renderPage() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    act(() => {
      root?.render(
        <QueryClientProvider client={queryClient!}>
          <ApprovalsPage />
        </QueryClientProvider>,
      );
    });
    await settle();
  }

  it('顶部两个业态胶囊文案不带待采集，左侧 10 项按 F4 顺序', async () => {
    await renderPage();
    expect(buttonByText(container!, '整租合租类').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText(container!, '集中类').getAttribute('aria-pressed')).toBe('false');
    expect(Array.from(container!.querySelectorAll('button')).filter((el) => (el.textContent ?? '').includes('待采集'))).toEqual([]);
    expect(texts(container!, '[data-testid="approval-type-item"]')).toEqual([
      '租客租前审核',
      '房东租前审核',
      '租客退房审批',
      '交割单审批',
      '代金券审批',
      '租客租后审核',
      '房东租后审核',
      '房东退房审批',
      '定金退款审批',
      '定金登记审批',
    ]);
    expect(container!.querySelector('[aria-label="系统提示"]')).toBeNull();
    await act(async () => {
      buttonByText(container!, '集中类').click();
    });
    expect(buttonByText(container!, '集中类').getAttribute('aria-pressed')).toBe('true');
  });

  it('通用筛选、初始列名与空态按 F4 原文', async () => {
    await renderPage();
    expect(container!.querySelector('button[aria-label="店面筛选"]')).toBeInstanceOf(HTMLButtonElement);
    expect(container!.querySelector('button[aria-label="分组筛选"]')).toBeInstanceOf(HTMLButtonElement);
    expect(container!.querySelector('button[aria-label="审批状态筛选"]')).toBeInstanceOf(HTMLButtonElement);
    expect(container!.querySelector('input[aria-label="门牌号筛选"]')).toBeInstanceOf(HTMLInputElement);
    expect(buttonByText(container!, '搜索')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '更多')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '导出报表')).toBeInstanceOf(HTMLButtonElement);
    expect(texts(container!, 'table thead th')).toEqual(
      APPROVAL_BUSINESS_TYPES[0]!.columns.map((column) => column.label),
    );
    expect(container!.querySelector('[data-testid="approval-empty-state"]')?.textContent?.trim()).toBe('列表中无数据存在！');
    expect(container!.querySelector('[data-testid="approval-record-range"]')?.textContent?.trim()).toBe('显示 0 到 0 条记录');
  });

  it('未开启提示用 F4 已采原文，按钮只有关闭', async () => {
    await renderPage();

    await act(async () => {
      buttonByText(container!, '交割单审批').click();
    });
    let dialog = container!.querySelector('[aria-label="系统提示"]') as HTMLElement;
    expect(dialog).toBeInstanceOf(HTMLElement);
    expect(dialog.querySelector('p')?.textContent).toBe(DELIVERY_NOT_OPENED);
    expect(texts(dialog, 'button')).toEqual(['关闭']);
    await act(async () => {
      buttonByText(dialog, '关闭').click();
    });
    expect(container!.querySelector('[aria-label="系统提示"]')).toBeNull();

    await act(async () => {
      buttonByText(container!, '租客租后审核').click();
    });
    dialog = container!.querySelector('[aria-label="系统提示"]') as HTMLElement;
    expect(dialog.querySelector('p')?.textContent).toBe(AFTER_AUDIT_NOT_OPENED);
    await act(async () => {
      buttonByText(dialog, '关闭').click();
    });

    await act(async () => {
      buttonByText(container!, '租客租前审核').click();
    });
    dialog = container!.querySelector('[aria-label="系统提示"]') as HTMLElement;
    expect(dialog.querySelector('p')?.textContent).toBe(TENANT_BEFORE_NOT_OPENED);
    expect(texts(dialog, 'button')).toEqual(['关闭']);
  });

  it('代金券状态用「未通过/通过」，房东退房列与筛选项按已采原文', async () => {
    await renderPage();
    await act(async () => {
      buttonByText(container!, '代金券审批').click();
    });
    const statusTrigger = container!.querySelector('button[aria-label="审批状态筛选"]') as HTMLButtonElement;
    await act(async () => {
      statusTrigger.click();
    });
    expect(Array.from(document.querySelectorAll('[role="option"]')).map((el) => el.textContent?.trim())).toEqual([
      '全部',
      '未审批',
      '未通过',
      '通过',
    ]);
    await act(async () => {
      statusTrigger.click();
    });

    await act(async () => {
      buttonByText(container!, '房东退房审批').click();
    });
    expect(texts(container!, 'table thead th')).toEqual([
      '店面',
      '物业地址 门牌号 房间号',
      '业务类型',
      '退房性质',
      '房东姓名',
      '应退金额',
      '房东应退还',
      '被房东扣除',
      '实际应退',
      '物品增配处理',
      '发起时间',
      '审批状态',
      '基本操作',
    ]);
    expect(container!.querySelector('button[aria-label="房东退房性质筛选"]')).toBeInstanceOf(HTMLButtonElement);
    expect(container!.querySelector('button[aria-label="业务类型筛选"]')).toBeInstanceOf(HTMLButtonElement);
  });

  it('批量审核显示只读确认原文且不提交；导出/更多不请求写接口', async () => {
    authState.allowed = new Set<string>([AUTH_CODES.APPROVAL_BUSINESS_DECIDE, AUTH_CODES.SYSTEM_RULES_MANAGE]);
    await renderPage();
    apiRequest.mockClear();

    await act(async () => {
      buttonByText(container!, '批量审核').click();
    });
    const batchDialog = container!.querySelector('[aria-label="批量审核提示"]') as HTMLElement;
    expect(batchDialog).toBeInstanceOf(HTMLElement);
    expect(batchDialog.querySelector('p')?.textContent).toBe(BATCH_APPROVE_CONFIRM_TEXT);
    expect(apiRequest).not.toHaveBeenCalled();
    await act(async () => {
      buttonByText(batchDialog, '关闭').click();
    });

    await act(async () => {
      buttonByText(container!, '导出报表').click();
    });
    expect(container!.querySelector('[data-testid="approval-info-notice"]')?.textContent).toBe('导出报表未接入，待采集；本任务不发起导出请求。');
    expect(apiRequest).not.toHaveBeenCalled();

    await act(async () => {
      buttonByText(container!, '交割单审批').click();
    });
    const noticeDialog = container!.querySelector('[aria-label="系统提示"]') as HTMLElement;
    await act(async () => {
      buttonByText(noticeDialog, '关闭').click();
    });
    apiRequest.mockClear();
    await act(async () => {
      buttonByText(container!, '更多').click();
    });
    expect(container!.querySelector('[data-testid="approval-info-notice"]')?.textContent).toBe('「更多」筛选未采集，待采集。');
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('审批设置入口打开 F5-3 弹窗；权限不足时批量审核与行内危险按钮不出现', async () => {
    await renderPage();
    expect(maybeButtonByText(container!, '批量审核')).toBeUndefined();
    expect(maybeButtonByText(container!, '审批设置')).toBeUndefined();

    authState.allowed = new Set<string>([AUTH_CODES.APPROVAL_BUSINESS_DECIDE, AUTH_CODES.SYSTEM_RULES_MANAGE]);
    authState.approvalRows = [
      {
        id: 'approval-row-test',
        approvalNo: 'AP-TEST-001',
        bizScene: 'TENANT_BEFORE_SIGN',
        bizEntityType: 'TENANT',
        bizEntityId: 'tenant-test',
        auditStatus: 'PENDING',
        currentStepNo: 1,
        payloadSnapshot: {
          storeName: '测试-勿用 门店A',
          propertyAddress: '测试-勿用 小区 1-101',
          tenantName: '测试-勿用 租客',
          rentPrice: '1000.00',
        },
        submittedAt: '2026-11-29T10:00:00.000Z',
        version: 1,
      },
    ];
    act(() => {
      root?.unmount();
    });
    container?.remove();
    await renderPage();
    expect(maybeButtonByText(container!, '批量审核')).toBeInstanceOf(HTMLButtonElement);
    expect(maybeButtonByText(container!, '通过')).toBeInstanceOf(HTMLButtonElement);
    await act(async () => {
      buttonByText(container!, '审批设置').click();
    });
    expect(texts(container!, '[data-testid="approval-settings-main-tab"]')).toEqual(
      APPROVAL_SETTINGS_MAIN_TABS.map((tab) => tab.label),
    );

    act(() => {
      root?.unmount();
    });
    container?.remove();
    authState.allowed = new Set<string>();
    await renderPage();
    expect(maybeButtonByText(container!, '通过')).toBeUndefined();
    expect(maybeButtonByText(container!, '不通过')).toBeUndefined();
  });

  it('储备审批展示 F5-2 未启用原文与已采空列表列名', async () => {
    navState.searchParams = new URLSearchParams('tab=reserve');
    await renderPage();
    const dialog = container!.querySelector('[aria-label="系统提示"]') as HTMLElement;
    expect(dialog).toBeInstanceOf(HTMLElement);
    expect(dialog.querySelector('p')?.textContent).toBe(
      '你尚未启用储备审批功能！功能说明：开启后，员工录入储备房源后可发起审批，审批通过后该房源将转到整租或合租房源列表里面去。点此跳转到拿房签约审批开启界面。',
    );
    expect(texts(dialog, 'button')).toEqual(['关闭']);
    await act(async () => {
      buttonByText(dialog, '关闭').click();
    });
    expect(texts(container!, 'table thead th')).toEqual([
      '店面',
      '物业地址',
      '适合业态',
      '户型',
      '业主报价',
      '评估价',
      '装修情况',
      '支付方式',
      '业务员',
      '提交人',
      '提交日期',
      '审批日期',
      '审核人',
      '查看房源',
    ]);
    expect(container!.querySelector('[data-testid="reserve-empty-state"]')?.textContent?.trim()).toBe('列表中无数据存在！');
  });

  it('切到申请管理展示 F5-2 五个入口与默认考勤空态', async () => {
    navState.searchParams = new URLSearchParams('tab=applications');
    await renderPage();
    expect(buttonByText(container!, '申请管理')).toBeInstanceOf(HTMLButtonElement);
    for (const label of ['考勤类申请', '报销类申请', '采购类申请', '其他申请', '请假申请报表']) {
      expect(maybeButtonByText(container!, label)).toBeInstanceOf(HTMLButtonElement);
    }
    expect(
      Array.from(container!.querySelectorAll('div')).some((el) => el.textContent?.trim() === '暂无考勤类申请记录'),
    ).toBe(true);

    await act(async () => {
      buttonByText(container!, '采购类申请').click();
    });
    expect(
      Array.from(container!.querySelectorAll('span')).some((el) => el.textContent?.trim() === '采购类申请待采集'),
    ).toBe(true);
  });
});

// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLEANING_COLUMN_HEADERS, CleaningTab } from './cleaning-tab';
import {
  CLEANING_TYPE_OPTIONS,
  INITIAL_WORK_ORDER_MORE_FILTERS,
  type WorkOrderTabProps,
} from './repair-tab';

const noop = () => undefined;

function props(overrides: Partial<WorkOrderTabProps> = {}): WorkOrderTabProps {
  return {
    rows: [],
    stores: [],
    communities: [],
    members: [],
    filters: { statMonth: '', storeId: '', categoryCode: '', doorNumber: '', keyword: '' },
    onFiltersChange: noop,
    moreFilters: INITIAL_WORK_ORDER_MORE_FILTERS,
    onMoreFiltersChange: noop,
    onReset: noop,
    onOpenSettings: noop,
    canManage: true,
    selectedIds: [],
    onToggleRow: noop,
    onTogglePage: noop,
    onView: noop,
    onEdit: noop,
    onDelete: noop,
    onBatchDelete: noop,
    summary: { wechatCount: 0, staffReportCount: 0, collectCost: '0.00', partsCost: '0.00' },
    page: 1,
    pageSize: 20,
    total: 0,
    onPageChange: noop,
    onPageSizeChange: noop,
    ...overrides,
  };
}

function renderTab(overrides: Partial<WorkOrderTabProps> = {}) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(CleaningTab, props(overrides)));
  });
  return { host, root };
}

function normalizedText(element: Element | null | undefined) {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function rowCellText(host: HTMLElement, header: string, rowIndex = 0) {
  const headers = [...host.querySelectorAll('thead th')].map((cell) => normalizedText(cell));
  const columnIndex = headers.indexOf(header);
  const row = host.querySelectorAll('tbody tr')[rowIndex];
  return normalizedText(row?.querySelectorAll('td')[columnIndex]);
}

describe('保洁 tab', () => {
  let root: Root | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('保洁列头顺序与 batch-E 9.4 原文一致', () => {
    const view = renderTab();
    root = view.root;
    expect(CLEANING_COLUMN_HEADERS).toEqual([
      '保洁编号',
      '房源编号',
      '店面',
      '物业地址',
      '户型',
      '登记时间',
      '保洁类型',
      '保洁详情',
      '业务类型',
      '责任归属',
      '登记人',
      '期望时间',
      '客户电话',
      '保洁人员',
      '任务领取',
      '进展',
      '完成时间',
      '收租客费',
      '是否交差',
      '回访结果',
      '回访时间',
      '审核入账',
      '是否允许直接进门',
      '派单人',
      '派单时间',
      '工单管家',
      '其他操作',
    ]);
    const headers = [...view.host.querySelectorAll('thead th')]
      .map((cell) => cell.textContent?.trim() ?? '')
      .filter((text) => text.length > 0);
    expect(headers).toEqual([...CLEANING_COLUMN_HEADERS]);
    const typeTrigger = view.host.querySelector<HTMLButtonElement>('button[aria-label="保洁类型"]');
    expect(typeTrigger?.getAttribute('aria-label')).toBe('保洁类型');
    expect(normalizedText(typeTrigger)).toBe('请选择');
    const toolbarButtons = [
      ...view.host.querySelectorAll('.mw-saas-sheet-toolbar button:not([role="combobox"])'),
    ].map((button) => normalizedText(button));
    expect(toolbarButtons).toEqual(['默认视图', '设置', '搜索', '更多筛选', '重置']);
  });

  it('保洁类型下拉原文为全部、空房保洁、定时保洁、收费保洁', () => {
    const view = renderTab();
    root = view.root;
    const trigger = view.host.querySelector('button[aria-label="保洁类型"]') as HTMLButtonElement;
    expect(trigger?.getAttribute('role')).toBe('combobox');
    act(() => {
      trigger.click();
    });
    const options = [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((item) =>
      item.textContent?.trim(),
    );
    expect(options).toEqual([...CLEANING_TYPE_OPTIONS]);
    expect(options).toEqual(['全部', '空房保洁', '定时保洁', '收费保洁']);
  });

  it('空态写暂无数据，底栏有确认删除和收租客费 0.00元，不含配件花费', () => {
    const view = renderTab();
    root = view.root;
    expect(normalizedText(view.host.querySelector('tbody td'))).toBe('暂无数据');
    expect(view.host.querySelector('[data-testid="cleaning-confirm-delete"]')?.textContent).toBe('确认删除');
    expect(view.host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('0.00元');
    expect(view.host.querySelector('[data-testid="work-order-parts-total"]')).toBeNull();
    const summaryBar = view.host.querySelector('[data-testid="work-order-summary-bar"]');
    expect(normalizedText(summaryBar)).toBe('确认删除收租客费：0.00元');
    expect(normalizedText(summaryBar?.querySelector(':scope > span'))).toBe('收租客费：0.00元');
  });

  it('有数据时更多菜单与维修相同，客户电话列展示掩码', () => {
    const view = renderTab({
      rows: [
        {
          id: 'clean-1',
          orderNo: 'GD-BJ-1',
          storeName: '测试-勿用 门店A',
          roomLabel: '测试-勿用 小区A',
          layoutText: '2室1厅',
          createdAt: '2026-11-28T01:02:00.000Z',
          description: '退房保洁',
          orderStatus: 'SUBMITTED',
          customerPhone: '138****0000',
          collectCost: '***',
          partsCost: '0.00',
          allowDirectEnterLabel: '否',
          creditPostLabel: '未入账',
        },
      ],
      summary: { wechatCount: 0, staffReportCount: 0, collectCost: '***', partsCost: '0.00' },
      total: 1,
    });
    root = view.root;
    const more = view.host.querySelector('button[aria-label="GD-BJ-1 更多"]');
    act(() => {
      more?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const menu = document.querySelector('[role="menu"][aria-label="其他操作"]');
    expect(menu?.className).toBe('mw-popover fixed z-50 w-32 p-1.5 text-[12px]');
    expect(view.host.contains(menu)).toBe(false);
    const items = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((item) => item.textContent?.trim());
    expect(items).toEqual(['修改', '删除', '批量删除']);
    expect(rowCellText(view.host, '客户电话')).toBe('138****0000');
    expect(rowCellText(view.host, '户型')).toBe('2室1厅');
    expect(rowCellText(view.host, '收租客费')).toBe('*** 元');
    expect(view.host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('***元');
    expect(view.host.textContent?.includes('0.00元')).toBe(false);
    expect(view.host.textContent?.includes('0.00 元')).toBe(false);
  });

  it('保洁更多筛选打开时带顶栏最新店面，选全部店面才清空', () => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: vi.fn(),
    });
    try {
      const onFiltersChange = vi.fn();
      const view = renderTab({
        stores: [
          { id: 'store-a', storeName: '测试-勿用 门店A' },
          { id: 'store-b', storeName: '测试-勿用 门店B' },
        ],
        filters: { statMonth: '', storeId: 'store-a', categoryCode: '', doorNumber: '', keyword: '' },
        moreFilters: { ...INITIAL_WORK_ORDER_MORE_FILTERS, storeId: 'store-b' },
        onFiltersChange,
      });
      root = view.root;
      const moreButton = [...view.host.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === '更多筛选',
      ) as HTMLButtonElement;
      act(() => {
        moreButton.click();
      });
      const drawerStore = view.host.querySelector('button[aria-label="筛选店面"]');
      expect(normalizedText(drawerStore)).toBe('测试-勿用 门店A');
      act(() => {
        (drawerStore as HTMLButtonElement).click();
      });
      const all = [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(
        (item) => item.textContent?.trim() === '全部店面',
      ) as HTMLButtonElement;
      act(() => {
        all.click();
      });
      const dialog = view.host.querySelector('dialog');
      const search = [...(dialog?.querySelectorAll('button') ?? [])].find(
        (button) => button.textContent?.trim() === '搜索',
      ) as HTMLButtonElement;
      act(() => {
        search.click();
      });
      const last = onFiltersChange.mock.calls.at(-1)?.[0] as { storeId: string };
      expect(last.storeId).toBe('');
    } finally {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    }
  });

  it('切到保洁时清掉维修类型，避免保洁列表被维修类型滤空', () => {
    const onFiltersChange = vi.fn();
    const onMoreFiltersChange = vi.fn();
    renderTab({
      filters: { statMonth: '', storeId: 'store-a', categoryCode: '租客报修', doorNumber: '', keyword: '' },
      onFiltersChange,
      onMoreFiltersChange,
    });
    const calls = onFiltersChange.mock.calls as unknown as Array<[Record<string, unknown>]>;
    expect(calls.length).toBeGreaterThanOrEqual(1);
    const last = calls[calls.length - 1][0];
    expect(last.categoryCode).toBe('');
    expect(last.storeId).toBe('store-a');
  });
});
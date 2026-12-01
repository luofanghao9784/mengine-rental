// @vitest-environment jsdom

import type { ReactElement } from 'react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INITIAL_WORK_ORDER_MORE_FILTERS,
  REPAIR_COLUMN_HEADERS,
  REPAIR_TYPE_OPTIONS,
  RepairTab,
  WORK_ORDER_PAGE_TABS,
  WORK_ORDER_PROGRESS_EXAMPLES_PENDING_QFT,
  WorkOrderAccessNotice,
  WorkOrderViewTabs,
  dispatchAssigneePlaceholder,
  initialDispatchAssigneeId,
  type WorkOrderFilterState,
  type WorkOrderMoreFilterState,
  type WorkOrderTabProps,
} from './repair-tab';

function render(node: ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return { host, root };
}

function normalizedText(element: Element | null | undefined) {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const button = [...host.querySelectorAll('button')].find((item) => item.textContent?.trim() === text);
  if (!button) throw new Error(`button ${text} not found`);
  return button as HTMLButtonElement;
}

function rowCellText(host: HTMLElement, header: string, rowIndex = 0) {
  const headers = [...host.querySelectorAll('thead th')].map((cell) => normalizedText(cell));
  const columnIndex = headers.indexOf(header);
  const row = host.querySelectorAll('tbody tr')[rowIndex];
  return normalizedText(row?.querySelectorAll('td')[columnIndex]);
}

function summarySegments(host: HTMLElement) {
  const bar = host.querySelector('[data-testid="work-order-summary-bar"]');
  return [...(bar?.children ?? [])]
    .filter((child) => child.tagName === 'SPAN' && normalizedText(child) !== '|')
    .map((child) => normalizedText(child));
}

const noop = () => undefined;

function chooseCombo(host: HTMLElement, label: string, option: string) {
  const trigger = host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
  if (!trigger) throw new Error(`combobox ${label} not found`);
  act(() => {
    trigger.click();
  });
  const target = [...document.querySelectorAll('[role="listbox"] [role="option"]')].find(
    (item) => item.textContent?.trim() === option,
  ) as HTMLButtonElement | undefined;
  if (!target) throw new Error(`option ${option} not found in ${label}`);
  act(() => {
    target.click();
  });
}

function setInputValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(element, value);
  act(() => {
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function ControlledRepairTab({
  initialFilters,
  initialMoreFilters,
  onFiltersChangeSpy,
  onMoreFiltersChangeSpy,
}: {
  initialFilters: WorkOrderFilterState;
  initialMoreFilters: WorkOrderMoreFilterState;
  onFiltersChangeSpy?: (next: WorkOrderFilterState) => void;
  onMoreFiltersChangeSpy?: (next: WorkOrderMoreFilterState) => void;
}) {
  const [filters, setFilters] = useState(initialFilters);
  const [moreFilters, setMoreFilters] = useState(initialMoreFilters);
  return createElement(
    RepairTab,
    props({
      stores: [
        { id: 'store-a', storeName: '测试-勿用 门店A' },
        { id: 'store-b', storeName: '测试-勿用 门店B' },
      ],
      filters,
      moreFilters,
      onFiltersChange: (next) => {
        onFiltersChangeSpy?.(next);
        setFilters(next);
      },
      onMoreFiltersChange: (next) => {
        onMoreFiltersChangeSpy?.(next);
        setMoreFilters(next);
      },
    }),
  );
}

function props(overrides: Partial<WorkOrderTabProps> = {}): WorkOrderTabProps {
  return {
    rows: [],
    stores: [{ id: 'store-a', storeName: '测试-勿用 门店A' }],
    communities: [{ id: 'community-a', communityName: '示例小区A', cityName: '示例市', areaName: '示例区' }],
    members: [{ id: 'member-a', displayName: '测试-勿用 员工A' }],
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
    summary: { wechatCount: 2, staffReportCount: 3, collectCost: '350.50', partsCost: '80.00' },
    page: 1,
    pageSize: 20,
    total: 0,
    onPageChange: noop,
    onPageSizeChange: noop,
    ...overrides,
  };
}

describe('维修 tab', () => {
  let root: Root | null = null;

  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
  });

  it('顶部只有维修、保洁两个原文 tab，设置从工具栏进入', () => {
    const view = render(createElement(WorkOrderViewTabs, { active: 'REPAIR', onChange: noop }));
    root = view.root;
    expect(WORK_ORDER_PAGE_TABS.map((tab) => tab.label)).toEqual(['维修', '保洁']);
    const tabs = [...view.host.querySelectorAll('[role="tab"]')];
    expect(tabs.map((tab) => normalizedText(tab))).toEqual(['维修', '保洁']);
    expect(tabs).toHaveLength(2);
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false']);
  });

  it('维修列头顺序与 batch-E 9.4 原文一致，空态为暂无数据', () => {
    const view = render(createElement(RepairTab, props()));
    root = view.root;
    expect(REPAIR_COLUMN_HEADERS).toEqual([
      '维修编号',
      '房源编号',
      '店面',
      '物业地址',
      '登记时间',
      '报修物品',
      '上报事件',
      '维修类型',
      '业务类型',
      '责任归属',
      '登记人',
      '期望时间',
      '客户电话',
      '维修人员',
      '任务领取',
      '进展',
      '完成时间',
      '收租客费',
      '配件花费',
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
    expect(headers).toEqual([...REPAIR_COLUMN_HEADERS]);
    expect(normalizedText(view.host.querySelector('tbody td'))).toBe('暂无数据');
    expect(view.host.querySelectorAll('tbody tr')).toHaveLength(1);
    const pageText = [...view.host.querySelectorAll('span')]
      .map((span) => normalizedText(span))
      .find((text) => text.includes('页/共'));
    expect(pageText).toBe('第 1 页/共 0 条');
    expect(view.host.querySelector('button[aria-label="首页"]')?.hasAttribute('disabled')).toBe(true);
    expect(view.host.querySelector('button[aria-label="末页"]')?.hasAttribute('disabled')).toBe(true);
  });

  it('工具栏按原文有默认视图、设置、统计月份、店面、维修类型、门牌号、搜索、更多筛选、重置', () => {
    const view = render(createElement(RepairTab, props()));
    root = view.root;
    const statMonth = view.host.querySelector<HTMLInputElement>('input[aria-label="统计月份"]');
    expect(statMonth?.type).toBe('month');
    const storeTrigger = view.host.querySelector<HTMLButtonElement>('button[aria-label="店面"]');
    expect(storeTrigger?.getAttribute('aria-label')).toBe('店面');
    const repairTypeTrigger = view.host.querySelector<HTMLButtonElement>('button[aria-label="维修类型"]');
    expect(repairTypeTrigger?.getAttribute('aria-label')).toBe('维修类型');
    const doorNumber = view.host.querySelector<HTMLInputElement>('input[aria-label="门牌号"]');
    expect(doorNumber?.type).toBe('text');
    for (const label of ['默认视图', '设置', '搜索', '更多筛选', '重置']) {
      expect(
        [...view.host.querySelectorAll('button')].some((item) => item.textContent?.trim() === label),
      ).toBe(true);
    }
    // 本页未采到列设置、导出、新建维修/新建保洁入口；工具栏不发明这些按钮。
    const toolbarButtons = [
      ...view.host.querySelectorAll('.mw-saas-sheet-toolbar button:not([role="combobox"])'),
    ].map((button) => normalizedText(button));
    expect(toolbarButtons).toEqual(['默认视图', '设置', '搜索', '更多筛选', '重置']);
    expect(toolbarButtons).toHaveLength(5);
    expect(toolbarButtons.join('|')).toBe('默认视图|设置|搜索|更多筛选|重置');
    const toolbarComboboxes = [...view.host.querySelectorAll('.mw-saas-sheet-toolbar [role="combobox"]')].map((el) =>
      el.getAttribute('aria-label'),
    );
    expect(toolbarComboboxes).toEqual(['店面', '维修类型']);
    expect(normalizedText(repairTypeTrigger)).toBe('请选择');
    expect(view.host.querySelector('[aria-label="综合查询"]')).toBeNull();
  });

  it('维修类型下拉原文为全部、租客报修、空置维修、公区维修、在线报修', () => {
    const view = render(createElement(RepairTab, props()));
    root = view.root;
    const trigger = view.host.querySelector('button[aria-label="维修类型"]') as HTMLButtonElement;
    expect(trigger?.getAttribute('role')).toBe('combobox');
    act(() => {
      trigger.click();
    });
    const options = [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((item) =>
      item.textContent?.trim(),
    );
    expect(options).toEqual([...REPAIR_TYPE_OPTIONS]);
    expect(options).toEqual(['全部', '租客报修', '空置维修', '公区维修', '在线报修']);
  });

  it('底栏逐字显示微信报修、员工报修、收租客费、配件花费且不重算行金额', () => {
    const view = render(
      createElement(
        RepairTab,
        props({
          rows: [
            {
              id: 'row-1',
              orderNo: 'GD-WX-1',
              storeName: '测试-勿用 门店A',
              roomLabel: '测试-勿用 小区A',
              createdAt: '2026-11-28T01:02:00.000Z',
              description: '水管',
              orderStatus: 'SUBMITTED',
              collectCost: '1.00',
              partsCost: '1.00',
            },
            {
              id: 'row-2',
              orderNo: 'GD-WX-2',
              storeName: '测试-勿用 门店A',
              roomLabel: '测试-勿用 小区A',
              createdAt: '2026-11-28T01:03:00.000Z',
              description: '电路',
              orderStatus: 'SUBMITTED',
              collectCost: '1.00',
              partsCost: '1.00',
            },
          ],
          summary: { wechatCount: 4, staffReportCount: 27, collectCost: '31.00', partsCost: '0.00' },
          total: 31,
        }),
      ),
    );
    root = view.root;
    expect(view.host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('31.00元');
    expect(view.host.querySelector('[data-testid="work-order-parts-total"]')?.textContent).toBe('0.00元');
    const barSegments = summarySegments(view.host);
    expect(barSegments).toEqual([
      '微信报修：4条',
      '员工报修：27条',
      '收租客费：31.00元',
      '配件花费：0.00元',
    ]);
    expect(barSegments.join(' | ')).toBe(
      '微信报修：4条 | 员工报修：27条 | 收租客费：31.00元 | 配件花费：0.00元',
    );
    expect(barSegments).toHaveLength(4);
    expect(view.host.querySelector('[data-testid="work-order-summary-bar"]')?.children).toHaveLength(7);
    expect(barSegments[3]).toBe('配件花费：0.00元');
    // 两行各 1.00，整页不能出现错误的行合计 2.00；底栏只能显示服务端 31.00。
    expect(view.host.textContent?.includes('2.00元')).toBe(false);
    expect(view.host.textContent?.includes('2.00 元')).toBe(false);
    expect(view.host.textContent?.includes('31.00元')).toBe(true);
  });

  it('无金额权限时收租客费和配件花费显示星号，不当成零', () => {
    const view = render(
      createElement(
        RepairTab,
        props({
          rows: [
            {
              id: 'row-1',
              orderNo: 'GD-WX-1',
              storeName: '测试-勿用 门店A',
              roomLabel: '测试-勿用 小区A',
              createdAt: '2026-11-28T01:02:00.000Z',
              description: '水管',
              orderStatus: 'SUBMITTED',
              collectCost: '***',
              partsCost: '***',
            },
          ],
          summary: { wechatCount: 0, staffReportCount: 1, collectCost: '***', partsCost: '***' },
          total: 1,
        }),
      ),
    );
    root = view.root;
    expect(view.host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('***元');
    expect(view.host.querySelector('[data-testid="work-order-parts-total"]')?.textContent).toBe('***元');
    expect(summarySegments(view.host).join(' | ')).toBe(
      '微信报修：0条 | 员工报修：1条 | 收租客费：***元 | 配件花费：***元',
    );
    expect(rowCellText(view.host, '收租客费')).toBe('*** 元');
    expect(rowCellText(view.host, '配件花费')).toBe('*** 元');
    expect(view.host.textContent?.includes('0.00元')).toBe(false);
    expect(view.host.textContent?.includes('0.00 元')).toBe(false);
    // 榜单汇总必须用服务端值；两行各 1.00，整页不能出现错误的行合计 2.00。
    expect(view.host.textContent?.includes('2.00元')).toBe(false);
    expect(view.host.textContent?.includes('2.00 元')).toBe(false);
  });

  it('进展列只读展示已有文本，点击不打开编辑器、不发改进展请求', () => {
    const view = render(
      createElement(
        RepairTab,
        props({
          rows: [
            {
              id: 'row-1',
              orderNo: 'GD-WX-1',
              storeName: '测试-勿用 门店A',
              roomLabel: '测试-勿用 小区A',
              createdAt: '2026-11-28T01:02:00.000Z',
              description: '水管',
              orderStatus: 'SUBMITTED',
              progressLabel: '等待物业确认处理方案',
              collectCost: '0.00',
              partsCost: '0.00',
            },
          ],
          total: 1,
        }),
      ),
    );
    root = view.root;
    const cell = view.host.querySelector('[data-work-order-progress-pending="true"]');
    expect(cell?.textContent).toBe('等待物业确认处理方案');
    expect(cell?.getAttribute('title')).toBe('进展编辑待采集');
    expect(cell?.querySelector('input, textarea, select, button')).toBeNull();
    act(() => {
      cell?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(view.host.querySelector('[data-work-order-progress-pending="true"]')?.textContent).toBe(
      '等待物业确认处理方案',
    );
    expect(view.host.querySelector('dialog')).toBeNull();
    // 筛选里没有进展下拉，也不把已采例句当成下拉选项。
    const labels = [...view.host.querySelectorAll('.mw-saas-sheet-toolbar [role="combobox"]')].map((el) =>
      el.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['店面', '维修类型']);
    const optionTexts = [...view.host.querySelectorAll('[role="option"]')].map((option) => option.textContent ?? '');
    for (const example of WORK_ORDER_PROGRESS_EXAMPLES_PENDING_QFT) {
      expect(optionTexts.some((text) => text.includes(example))).toBe(false);
      // 已采例句只用于说明，不能以任何形式落进整页展示文本。
      expect(view.host.textContent?.includes(example)).toBe(false);
    }
  });

  it('行上只有查看和更多，更多里是修改、删除、批量删除', () => {
    const view = render(
      createElement(
        RepairTab,
        props({
          rows: [
            {
              id: 'row-1',
              orderNo: 'GD-WX-1',
              storeName: '测试-勿用 门店A',
              roomLabel: '测试-勿用 小区A',
              createdAt: '2026-11-28T01:02:00.000Z',
              description: '水管',
              orderStatus: 'SUBMITTED',
              progressLabel: '待派单',
              taskClaimLabel: '未领取',
              handbackLabel: '未交差',
              visitResultLabel: '未回访',
              collectCost: '200.00',
              partsCost: '80.00',
            },
          ],
          total: 1,
        }),
      ),
    );
    root = view.root;
    const rowActions = [...view.host.querySelectorAll('tbody tr td:last-child button')].map((button) =>
      normalizedText(button),
    );
    expect(rowActions).toEqual(['查看', '更多']);
    expect(rowActions).toHaveLength(2);
    const more = view.host.querySelector('button[aria-label="GD-WX-1 更多"]');
    expect(normalizedText(more)).toBe('更多');
    act(() => {
      more?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const menu = document.querySelector('[role="menu"][aria-label="其他操作"]');
    expect(menu?.className).toBe('mw-popover fixed z-50 w-32 p-1.5 text-[12px]');
    expect(view.host.contains(menu)).toBe(false);
    const items = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((item) => item.textContent?.trim());
    expect(items).toEqual(['修改', '删除', '批量删除']);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.querySelector('[role="menu"][aria-label="其他操作"]')).toBeNull();
    act(() => {
      more?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(document.querySelector('[role="menu"][aria-label="其他操作"]')).not.toBeNull();
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(document.querySelector('[role="menu"][aria-label="其他操作"]')).toBeNull();
    expect(rowCellText(view.host, '任务领取')).toBe('未领取');
    expect(rowCellText(view.host, '进展')).toBe('待派单');
    expect(rowCellText(view.host, '是否交差')).toBe('未交差');
    expect(rowCellText(view.host, '回访结果')).toBe('未回访');
    expect(rowCellText(view.host, '报修物品')).toBe('待接入');
  });

  it('期望时间单元格拼接接口返回的时间段，不自行推算', () => {
    const view = render(
      createElement(
        RepairTab,
        props({
          rows: [
            {
              id: 'row-1',
              orderNo: 'GD-WX-1',
              storeName: '测试-勿用 门店A',
              roomLabel: '测试-勿用 小区A',
              createdAt: '2026-11-28T01:02:00.000Z',
              expectedVisitAt: '2026-12-01T00:00:00.000Z',
              timeSlot: '上午都可以',
              description: '水管',
              orderStatus: 'SUBMITTED',
              collectCost: '0.00',
              partsCost: '0.00',
            },
          ],
          total: 1,
        }),
      ),
    );
    root = view.root;
    expect(rowCellText(view.host, '期望时间')).toBe('2026-12-01 00:00 上午都可以');
  });

  it('更多筛选空店面不清顶栏店面，工单管家进入筛选，冻结条件展示不丢弃', () => {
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
      const onMoreFiltersChange = vi.fn();
      const view = render(
        createElement(
          RepairTab,
          props({
            filters: { statMonth: '', storeId: 'store-a', categoryCode: '', doorNumber: '', keyword: '' },
            onFiltersChange,
            onMoreFiltersChange,
          }),
        ),
      );
      root = view.root;
      act(() => {
        buttonByText(view.host, '更多筛选').click();
      });
      const dialog = view.host.querySelector('dialog');
      expect(dialog).not.toBeNull();
      chooseCombo(view.host, '工单管家', '测试-勿用 员工A');
      const freeze = dialog?.querySelector('input[type="checkbox"]') as HTMLInputElement;
      act(() => {
        freeze.click();
      });
      const search = [...(dialog?.querySelectorAll('button') ?? [])].find(
        (button) => button.textContent?.trim() === '搜索',
      ) as HTMLButtonElement;
      act(() => {
        search.click();
      });
      const lastFilters = onFiltersChange.mock.calls[onFiltersChange.mock.calls.length - 1][0] as {
        storeId: string;
        butlerMemberId?: string;
      };
      expect(lastFilters.storeId).toBe('store-a');
      expect(lastFilters.butlerMemberId).toBe('member-a');
      const lastMore = onMoreFiltersChange.mock.calls[onMoreFiltersChange.mock.calls.length - 1][0] as {
        storeId: string;
        butlerMemberId?: string;
      };
      expect(lastMore.storeId).toBe('store-a');
      expect(lastMore.butlerMemberId).toBe('member-a');
      const frozen = normalizedText(view.host.querySelector('[data-testid="work-order-frozen-conditions"]'));
      expect(frozen.includes('店面：测试-勿用 门店A')).toBe(true);
      expect(frozen.includes('工单管家：测试-勿用 员工A')).toBe(true);
    } finally {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    }
  });

  it('打开抽屉带顶栏最新店面，直接搜索不回退旧抽屉值，明确选全部才清店面', () => {
    const onFiltersChange = vi.fn();
    const onMoreFiltersChange = vi.fn();
    const view = render(
      createElement(ControlledRepairTab, {
        initialFilters: {
          statMonth: '',
          storeId: 'store-a',
          categoryCode: '',
          doorNumber: '',
          keyword: '',
        },
        initialMoreFilters: INITIAL_WORK_ORDER_MORE_FILTERS,
        onFiltersChangeSpy: onFiltersChange,
        onMoreFiltersChangeSpy: onMoreFiltersChange,
      }),
    );
    root = view.root;

    const drawerSearch = () => {
      const dialog = view.host.querySelector('dialog');
      const search = [...(dialog?.querySelectorAll('button') ?? [])].find(
        (button) => button.textContent?.trim() === '搜索',
      ) as HTMLButtonElement;
      act(() => {
        search.click();
      });
    };

    // 抽屉先应用甲店。
    act(() => {
      buttonByText(view.host, '更多筛选').click();
    });
    chooseCombo(view.host, '筛选店面', '测试-勿用 门店A');
    drawerSearch();
    expect(onFiltersChange.mock.calls.at(-1)?.[0]).toMatchObject({ storeId: 'store-a' });

    // 顶栏随后改成乙店。
    chooseCombo(view.host, '店面', '测试-勿用 门店B');
    expect(onFiltersChange.mock.calls.at(-1)?.[0]).toMatchObject({ storeId: 'store-b' });

    // 再打开抽屉必须显示顶栏的乙店，而不是上次抽屉的甲店。
    act(() => {
      buttonByText(view.host, '更多筛选').click();
    });
    const drawerStore = view.host.querySelector('button[aria-label="筛选店面"]');
    expect(normalizedText(drawerStore)).toBe('测试-勿用 门店B');
    drawerSearch();
    const afterDirectSearch = onFiltersChange.mock.calls.at(-1)?.[0] as WorkOrderFilterState;
    expect(afterDirectSearch.storeId).toBe('store-b');
    expect(onMoreFiltersChange.mock.calls.at(-1)?.[0]).toMatchObject({ storeId: 'store-b' });

    // 用户在抽屉明确选「全部店面」时才清空店面。
    act(() => {
      buttonByText(view.host, '更多筛选').click();
    });
    chooseCombo(view.host, '筛选店面', '全部店面');
    drawerSearch();
    const afterExplicitAll = onFiltersChange.mock.calls.at(-1)?.[0] as WorkOrderFilterState;
    expect(afterExplicitAll.storeId).toBe('');
    expect(onMoreFiltersChange.mock.calls.at(-1)?.[0]).toMatchObject({ storeId: '' });
  });

  it('冻结派单时间等条件后生成冻结标签', () => {
    const view = render(
      createElement(
        RepairTab,
        props({
          filters: { statMonth: '', storeId: '', categoryCode: '', doorNumber: '', keyword: '' },
        }),
      ),
    );
    root = view.root;
    act(() => {
      buttonByText(view.host, '更多筛选').click();
    });
    const dialog = view.host.querySelector('dialog');
    setInputValue(dialog?.querySelector('input[aria-label="派单时间开始"]') as HTMLInputElement, '2026-12-01');
    setInputValue(dialog?.querySelector('input[aria-label="派单时间结束"]') as HTMLInputElement, '2026-12-02');
    const freeze = dialog?.querySelector('input[type="checkbox"]') as HTMLInputElement;
    act(() => {
      freeze.click();
    });
    const search = [...(dialog?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === '搜索',
    ) as HTMLButtonElement;
    act(() => {
      search.click();
    });
    const frozen = normalizedText(view.host.querySelector('[data-testid="work-order-frozen-conditions"]'));
    expect(frozen).toBe('已冻结条件：派单时间：2026-12-01 至 2026-12-02');
  });

  it('派单默认值保留工单原执行人，不回退到名单第一个人', () => {
    expect(initialDispatchAssigneeId({ assigneeMemberId: 'member-b' })).toBe('member-b');
    expect(initialDispatchAssigneeId({ assigneeMemberId: null })).toBe('');
    expect(initialDispatchAssigneeId({})).toBe('');
  });

  it('派单弹窗未选人时文案与实际行为一致：有原执行人保留，没有则由当前操作者接单', () => {
    expect(dispatchAssigneePlaceholder({ assigneeMemberId: 'member-b' })).toBe('保留原执行人');
    expect(dispatchAssigneePlaceholder({ assigneeMemberId: null })).toBe('由当前操作者接单');
    expect(dispatchAssigneePlaceholder({})).toBe('由当前操作者接单');
  });

  it('无工单权限时页面提示无工单权限', () => {
    const view = render(createElement(WorkOrderAccessNotice));
    root = view.root;
    expect(view.host.textContent).toBe('无工单权限');
  });
});
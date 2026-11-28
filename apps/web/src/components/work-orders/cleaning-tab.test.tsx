// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { CLEANING_COLUMN_HEADERS, CleaningTab } from './cleaning-tab';
import type { WorkOrderTabProps } from './repair-tab';

const noop = () => undefined;

function props(overrides: Partial<WorkOrderTabProps> = {}): WorkOrderTabProps {
  return {
    rows: [],
    stores: [],
    filters: { statMonth: '', storeId: '', categoryCode: '', doorNumber: '', keyword: '' },
    onFiltersChange: noop,
    onReset: noop,
    onExport: noop,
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

describe('保洁 tab', () => {
  let root: Root | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('保洁列头顺序与规格一致', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(CleaningTab, props()));
    });
    const headers = [...host.querySelectorAll('thead th')]
      .map((cell) => cell.textContent?.trim() ?? '')
      .filter((text) => text.length > 0);
    expect(headers).toEqual([...CLEANING_COLUMN_HEADERS]);
    expect(host.querySelector('[aria-label="保洁类型"]')).toBeTruthy();
  });

  it('空态写暂无数据，底栏有确认删除和收租客费 0.00 元', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(createElement(CleaningTab, props()));
    });
    expect(host.textContent).toContain('暂无数据');
    expect(host.querySelector('[data-testid="cleaning-confirm-delete"]')?.textContent).toBe('确认删除');
    expect(host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('0.00 元');
  });

  it('有数据时更多菜单与维修相同，客户电话列展示掩码', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(
          CleaningTab,
          props({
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
          }),
        ),
      );
    });
    const more = host.querySelector('button[aria-label="GD-BJ-1 更多"]');
    act(() => {
      more?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const menu = document.querySelector('[role="menu"][aria-label="其他操作"]');
    expect(menu?.className).toContain('fixed');
    expect(host.contains(menu)).toBe(false);
    const items = [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((item) => item.textContent?.trim());
    expect(items).toEqual(['修改', '删除', '批量删除']);
    expect(host.textContent).toContain('138****0000');
    expect(host.textContent).toContain('2室1厅');
    expect(host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('*** 元');
  });
});

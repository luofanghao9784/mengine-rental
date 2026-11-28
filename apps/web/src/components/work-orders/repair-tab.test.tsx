// @vitest-environment jsdom

import type { ReactElement } from 'react';
import fs from 'node:fs';
import path from 'node:path';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import {
  REPAIR_COLUMN_HEADERS,
  RepairTab,
  WORK_ORDER_PAGE_TABS,
  WORK_ORDER_PROGRESS_EXAMPLES_PENDING_QFT,
  WorkOrderAccessNotice,
  WorkOrderViewTabs,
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

const noop = () => undefined;

function props(overrides: Partial<WorkOrderTabProps> = {}): WorkOrderTabProps {
  return {
    rows: [],
    stores: [{ id: 'store-a', storeName: '测试-勿用 门店A' }],
    filters: { statMonth: '', storeId: '', categoryCode: '', doorNumber: '', keyword: '' },
    onFiltersChange: noop,
    onReset: noop,
    onExport: noop,
    onCreate: noop,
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

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('顶部有维修、保洁、班次三个原文 tab', () => {
    const view = render(createElement(WorkOrderViewTabs, { active: 'REPAIR', onChange: noop }));
    root = view.root;
    expect(WORK_ORDER_PAGE_TABS.map((tab) => tab.label)).toEqual(['维修', '保洁', '班次']);
    expect(view.host.textContent).toContain('维修');
    expect(view.host.textContent).toContain('保洁');
    expect(view.host.textContent).toContain('班次');
  });

  it('维修列头顺序与规格一致，空态为暂无数据', () => {
    const view = render(createElement(RepairTab, props()));
    root = view.root;
    const headers = [...view.host.querySelectorAll('thead th')]
      .map((cell) => cell.textContent?.trim() ?? '')
      .filter((text) => text.length > 0);
    expect(headers).toEqual([...REPAIR_COLUMN_HEADERS]);
    expect(view.host.textContent).toContain('暂无数据');
    expect(view.host.textContent).toContain('第');
    expect(view.host.textContent).toContain('页/共');
    expect(view.host.textContent).toContain('0');
    expect(view.host.textContent).toContain('条');
  });

  it('筛选和工具使用已采文案，设置、列设置、更多筛选只出待采集占位', () => {
    const view = render(createElement(RepairTab, props()));
    root = view.root;
    expect(view.host.querySelector('[aria-label="综合查询"]')).toBeTruthy();
    expect(view.host.querySelector('[aria-label="统计月份"]')).toBeTruthy();
    expect(view.host.querySelector('[aria-label="店面"]')).toBeTruthy();
    expect((view.host.querySelector('[aria-label="维修类型"]') as HTMLInputElement).placeholder).toBe('类型待采集');
    expect(view.host.querySelector('[aria-label="门牌号"]')).toBeTruthy();
    expect(view.host.textContent).toContain('搜索');
    expect(view.host.textContent).toContain('重置');
    expect(view.host.textContent).toContain('默认视图');
    expect(view.host.textContent).toContain('导出');
    const placeholders: Array<[string, string]> = [
      ['设置', '设置页待采集'],
      ['列设置', '列设置待采集'],
      ['更多筛选', '更多筛选项待采集'],
    ];
    for (const [label, expected] of placeholders) {
      const button = [...view.host.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
      expect(button).toBeTruthy();
      act(() => {
        button?.click();
      });
      expect(view.host.textContent).toContain(expected);
    }
    expect(view.host.textContent).toContain('新建表单待采集');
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
    expect(view.host.textContent).toContain('查看');
    expect(view.host.textContent).not.toContain('回访归档');
    const more = view.host.querySelector('button[aria-label="GD-WX-1 更多"]');
    expect(more).toBeTruthy();
    act(() => {
      more?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const menu = document.querySelector('[role="menu"][aria-label="其他操作"]');
    expect(menu?.className).toContain('fixed');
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
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(document.querySelector('[role="menu"][aria-label="其他操作"]')).toBeNull();
    expect(view.host.textContent).toContain('未领取');
    expect(view.host.textContent).toContain('待派单');
    expect(view.host.textContent).toContain('未交差');
    expect(view.host.textContent).toContain('未回访');
    expect(view.host.textContent).toContain('待接入');
    for (const example of WORK_ORDER_PROGRESS_EXAMPLES_PENDING_QFT) {
      expect(view.host.textContent?.includes(example)).toBe(false);
    }
  });

  it('金额按服务端汇总值显示，遮蔽值保持星号，不把已加载行加总', () => {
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
    expect(view.host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('31.00 元');
    expect(view.host.querySelector('[data-testid="work-order-parts-total"]')?.textContent).toBe('0.00 元');
    expect(view.host.textContent).toContain('微信报修：');
    expect(view.host.textContent).toContain('4');
    expect(view.host.textContent).toContain('员工报修：');
    expect(view.host.textContent).toContain('27');
    expect(view.host.textContent?.includes('2.00 元')).toBe(false);
  });

  it('无金额权限时收租客费和配件费显示星号，不当成零', () => {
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
    expect(view.host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('*** 元');
    expect(view.host.querySelector('[data-testid="work-order-parts-total"]')?.textContent).toBe('*** 元');
    expect(view.host.textContent).toContain('*** 元');
    expect(view.host.textContent?.includes('0.00 元')).toBe(false);
  });

  it('无工单权限时页面提示无工单权限', () => {
    const view = render(createElement(WorkOrderAccessNotice));
    root = view.root;
    expect(view.host.textContent).toBe('无工单权限');
  });

  it('班次视图仍留在工单页', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../app/work-orders/page.tsx'), 'utf8');
    expect(source).toContain('班次');
    expect(source).toContain('shift-plans');
    expect(source).toContain('暂无维修保洁排班计划');
  });
});

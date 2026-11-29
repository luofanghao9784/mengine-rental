// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INITIAL_WORK_ORDER_MORE_FILTERS,
  WORK_ORDER_BUSINESS_OPTIONS,
  WORK_ORDER_CLAIM_OPTIONS,
  WORK_ORDER_DIRECT_ENTRY_OPTIONS,
  WORK_ORDER_HANDBACK_OPTIONS_CLEANING,
  WORK_ORDER_HANDBACK_OPTIONS_REPAIR,
  WORK_ORDER_VISIT_OPTIONS,
} from './repair-tab';
import { WorkOrderMoreFiltersDrawer } from './work-order-more-filters';

const stores = [{ id: 'store-a', storeName: '测试-勿用 门店A' }];
const communities = [
  { id: 'community-a', communityName: '示例小区A', cityName: '示例市', areaName: '示例区' },
  { id: 'community-b', communityName: '示例小区B', cityName: '示例市', areaName: '另一个区' },
];
const members = [{ id: 'member-a', displayName: '测试-勿用 员工A' }];

function renderDrawer(kind: 'REPAIR' | 'CLEANING') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      createElement(WorkOrderMoreFiltersDrawer, {
        open: true,
        kind,
        value: INITIAL_WORK_ORDER_MORE_FILTERS,
        stores,
        communities,
        members,
        onApply: () => undefined,
        onClose: () => undefined,
      }),
    );
  });
  return { host, root };
}

describe('维修保洁更多筛选抽屉', () => {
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

  it('维修抽屉按已采字段铺开，不含未采的进展字段', () => {
    const view = renderDrawer('REPAIR');
    root = view.root;
    const labels = [...view.host.querySelectorAll('[data-wo-more-filter]')].map((el) =>
      el.getAttribute('data-wo-more-filter'),
    );
    expect(labels).toEqual([
      '统计月份',
      '店面',
      '维修类型',
      '门牌号',
      '是否交差',
      '区域',
      '物业地址',
      '座幢/单元',
      '是否回访',
      '业务类型',
      '维修人员',
      '是否允许直接进门',
      '派单人',
      '派单时间',
      '工单管家',
      '领取任务',
      '登记人',
      '时间段',
      '完成时间',
      '回访时间',
      '房源编号',
      '维修编号',
    ]);
    expect(labels).not.toContain('进展');
    expect(view.host.textContent).not.toContain('进展');
    const optionsOf = (host: HTMLElement, label: string) => {
      const trigger = host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
      expect(trigger?.getAttribute('role')).toBe('combobox');
      act(() => {
        trigger.click();
      });
      const options = [...document.querySelectorAll('[role="listbox"] [role="option"]')].map((item) =>
        item.textContent?.trim(),
      );
      act(() => {
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      return options;
    };
    expect(optionsOf(view.host, '是否交差')).toEqual([...WORK_ORDER_HANDBACK_OPTIONS_REPAIR]);
    expect(optionsOf(view.host, '是否回访')).toEqual([...WORK_ORDER_VISIT_OPTIONS]);
    expect(optionsOf(view.host, '业务类型')).toEqual([...WORK_ORDER_BUSINESS_OPTIONS]);
    expect(optionsOf(view.host, '是否允许直接进门')).toEqual([...WORK_ORDER_DIRECT_ENTRY_OPTIONS]);
    expect(optionsOf(view.host, '领取任务')).toEqual([...WORK_ORDER_CLAIM_OPTIONS]);
    // 区域/物业地址来自本系统数据，不写采集账号的小区名。
    expect(optionsOf(view.host, '区域')).toEqual(['全部区域', '示例区', '另一个区']);
    expect(optionsOf(view.host, '物业地址')).toEqual(['全部物业地址', '示例小区A', '示例小区B']);
  });

  it('保洁抽屉的保洁类型替代维修类型，是否交差只有 3 项', () => {
    const view = renderDrawer('CLEANING');
    root = view.root;
    const labels = [...view.host.querySelectorAll('[data-wo-more-filter]')].map((el) =>
      el.getAttribute('data-wo-more-filter'),
    );
    expect(labels).toContain('保洁类型');
    expect(labels).toContain('保洁人员');
    expect(labels).toContain('保洁编号');
    expect(labels).not.toContain('维修类型');
    expect(labels).not.toContain('维修人员');
    expect(labels).not.toContain('维修编号');
    const handback = view.host.querySelector('button[aria-label="是否交差"]') as HTMLButtonElement;
    act(() => {
      handback.click();
    });
    expect([...document.querySelectorAll('[role="listbox"] [role="option"]')].map((item) => item.textContent?.trim())).toEqual([
      ...WORK_ORDER_HANDBACK_OPTIONS_CLEANING,
    ]);
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    const type = view.host.querySelector('button[aria-label="筛选保洁类型"]') as HTMLButtonElement;
    act(() => {
      type.click();
    });
    expect([...document.querySelectorAll('[role="listbox"] [role="option"]')].map((item) => item.textContent?.trim())).toEqual([
      '全部',
      '空房保洁',
      '定时保洁',
      '收费保洁',
    ]);
  });
});

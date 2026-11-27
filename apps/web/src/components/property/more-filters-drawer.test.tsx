// @vitest-environment jsdom

import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INITIAL_EXTENDED_FILTERS, MoreFiltersDrawer } from './more-filters-drawer';

const appliedFilters = {
  ...INITIAL_EXTENDED_FILTERS,
  searchField: 'roomNumber',
  searchValue: '虚构房间-TEST-A',
  keyword: '虚构小区-TEST-B',
  minPrice: '123',
};

describe('房源更多筛选抽屉', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onApply = vi.fn();

  function Fixture() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>更多筛选</button>
        <MoreFiltersDrawer
          open={open}
          filters={appliedFilters}
          stores={[]}
          members={[]}
          frozen
          onApply={onApply}
          onClose={() => setOpen(false)}
        />
      </>
    );
  }

  function clickButton(label: string) {
    const button = Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === label);
    if (!button) throw new Error(`未找到按钮「${label}」`);
    act(() => button.click());
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: vi.fn() },
      close: { configurable: true, value: vi.fn() },
    });
    onApply.mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => root.render(<Fixture />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    vi.unstubAllGlobals();
  });

  it('清空后搜索提交默认筛选、解冻条件并通知列表重置', () => {
    clickButton('清空');
    expect(onApply).not.toHaveBeenCalled();

    clickButton('搜索');
    expect(onApply).toHaveBeenCalledExactlyOnceWith(INITIAL_EXTENDED_FILTERS, false, true);
  });

  it('修改筛选后取消，重新打开仍使用原来的条件', () => {
    const facilityLabel = Array.from(container.querySelectorAll('label')).find((label) => label.textContent === '独卫');
    const checkbox = facilityLabel?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!checkbox) throw new Error('未找到「独卫」筛选项');
    act(() => checkbox.click());
    expect(checkbox.checked).toBe(true);
    clickButton('取消');
    expect(onApply).not.toHaveBeenCalled();

    clickButton('更多筛选');
    clickButton('搜索');
    expect(onApply).toHaveBeenCalledExactlyOnceWith(appliedFilters, true, false);
  });
});

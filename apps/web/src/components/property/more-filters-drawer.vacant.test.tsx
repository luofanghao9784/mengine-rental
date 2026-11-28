// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getFrozenRoomConditions,
  INITIAL_EXTENDED_FILTERS,
  MoreFiltersDrawer,
} from './more-filters-drawer';

describe('更多筛选抽屉：空置时间预设与自定义区间（raw2:24）', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onApply = vi.fn();

  function openVacantSelect(): HTMLElement {
    const combo = container.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="空置时间"]');
    if (!combo) throw new Error('未找到「空置时间」下拉触发器');
    act(() => combo.click());
    const listbox = document.body.querySelector<HTMLElement>('[role="listbox"]');
    if (!listbox) throw new Error('未打开「空置时间」选项列表');
    return listbox;
  }

  function pickVacantOption(label: string) {
    const listbox = openVacantSelect();
    const option = Array.from(listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
      (o) => o.textContent?.trim() === label,
    );
    if (!option) throw new Error(`未找到「空置时间」选项：${label}`);
    act(() => option.click());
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
    act(() =>
      root.render(
        <MoreFiltersDrawer
          open
          filters={INITIAL_EXTENDED_FILTERS}
          stores={[]}
          members={[]}
          frozen={false}
          onApply={onApply}
          onClose={() => {}}
        />,
      ),
    );
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    vi.unstubAllGlobals();
  });

  it('空置时间下拉包含 raw2 全部 6 个预设区间及自定义项', () => {
    const listbox = openVacantSelect();
    const labels = Array.from(listbox.querySelectorAll('[role="option"]')).map((o) =>
      o.textContent?.trim(),
    );
    expect(labels).toEqual([
      '不限',
      '0-7天',
      '8-15天',
      '16-20天',
      '21-30天',
      '31-50天',
      '50天以上',
      '自定义',
    ]);
  });

  it('选择 8-15天 预设后搜索，提交 vacantDaysRange=8_15 并生成对应冻结标签', () => {
    pickVacantOption('8-15天');
    const searchBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '搜索',
    );
    if (!searchBtn) throw new Error('未找到搜索按钮');
    act(() => searchBtn.click());

    expect(onApply).toHaveBeenCalledTimes(1);
    const submitted = onApply.mock.calls[0][0];
    expect(submitted.vacantDaysRange).toBe('8_15');
    expect(submitted.minVacantDays).toBe('');
    expect(submitted.maxVacantDays).toBe('');

    const frozen = getFrozenRoomConditions(submitted, true, [], []);
    expect(frozen).toEqual([{ key: 'vacantDaysRange', label: '空置时间', value: '8-15天' }]);
  });

  it('切换到自定义后显示起止天数输入框并提交自定义上下限', () => {
    pickVacantOption('自定义');

    const minInput = container.querySelector<HTMLInputElement>('input[aria-label="最少空置天数"]');
    const maxInput = container.querySelector<HTMLInputElement>('input[aria-label="最多空置天数"]');
    if (!minInput || !maxInput) throw new Error('自定义区间起止输入框未显示');
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      inputSetter.call(minInput, '8');
      minInput.dispatchEvent(new Event('input', { bubbles: true }));
      inputSetter.call(maxInput, '15');
      maxInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const searchBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '搜索',
    );
    if (!searchBtn) throw new Error('未找到搜索按钮');
    act(() => searchBtn.click());

    const submitted = onApply.mock.calls[0][0];
    expect(submitted.vacantDaysRange).toBe('custom');
    expect(submitted.minVacantDays).toBe('8');
    expect(submitted.maxVacantDays).toBe('15');
  });
});

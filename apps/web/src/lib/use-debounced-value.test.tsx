// @vitest-environment jsdom

import React, { act, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendRoomListPaging,
  buildRoomListFilterSignature,
  type RoomListFilterInput,
} from './room-list-query';
import { useDebouncedValue } from './use-debounced-value';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EMPTY_FILTER: RoomListFilterInput = {
  businessType: 'JOINT',
  leaseState: '',
  opFilter: 'ALL',
  storeFilter: '',
  keyword: '',
  houseCodeInput: '',
  searchField: 'doorNumber',
  searchValue: '',
  staffRole: 'salesman',
  staffMemberId: '',
  decorationState: '',
  minPrice: '',
  maxPrice: '',
  minFloorPrice: '',
  maxFloorPrice: '',
  orientation: '',
  minFloor: '',
  maxFloor: '',
  minArea: '',
  maxArea: '',
  roomTypeName: '',
  houseTag: '',
  minVacantDays: '',
  salesmanMemberId: '',
  butlerMemberId: '',
  hasPrivateBath: false,
  hasBalcony: false,
  hasAirConditioner: false,
  hasSmartLock: false,
  hasSmartMeter: false,
  onlyDirty: false,
  onlyFrozen: false,
  onlyConfiguring: false,
  onlyExpired: false,
  burnHouseOnly: false,
  onlyWegArrears: false,
};

/**
 * 模拟列表页的取数行为：筛选签名先防抖，再拼分页参数。
 * 用来验证「输入时只发最后一次请求」与「翻页立即生效」。
 */
function useRoomListRequest(filter: RoomListFilterInput, page: number, pageSize: number, delay: number) {
  const signature = buildRoomListFilterSignature(filter);
  const debounced = useDebouncedValue(signature, delay);
  return appendRoomListPaging(debounced, { viewMode: 'table', subView: 'rooms' }, page, pageSize);
}

function Harness({ onChange }: { onChange: (query: string) => void }) {
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const query = useRoomListRequest({ ...EMPTY_FILTER, keyword }, page, 30, 50);
  const lastEmitted = useRef('');

  useEffect(() => {
    if (lastEmitted.current === query) return;
    lastEmitted.current = query;
    onChange(query);
  }, [query, onChange]);

  return (
    <div>
      <input
        aria-label="关键词"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />
      <button type="button" onClick={() => setPage((p) => p + 3)}>
        跳到第 4 页
      </button>
      <output data-testid="page">{page}</output>
    </div>
  );
}

describe('房源列表取数：防抖与翻页', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  function typeKeyword(value: string) {
    const input = container.querySelector('input[aria-label="关键词"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('连续输入关键词时中间状态不发请求，只发最后稳定下来的那一次', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    act(() => root.render(<Harness onChange={onChange} />));
    const initialCalls = onChange.mock.calls.length;

    typeKeyword('测');
    act(() => vi.advanceTimersByTime(10));
    typeKeyword('测试');
    act(() => vi.advanceTimersByTime(10));
    typeKeyword('测试-勿用');
    // 还在输入中，防抖窗口没过：不应产生新的请求
    expect(onChange.mock.calls.length).toBe(initialCalls);

    act(() => vi.advanceTimersByTime(60));
    expect(onChange.mock.calls.length).toBe(initialCalls + 1);
    const query = String(onChange.mock.calls.at(-1)?.[0]);
    expect(new URLSearchParams(query).get('keyword')).toBe('测试-勿用');
    expect(new URLSearchParams(query).get('page')).toBe('1');
  });

  it('翻页立即生效，不需要等防抖窗口', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    act(() => root.render(<Harness onChange={onChange} />));
    act(() => vi.advanceTimersByTime(60));
    const beforePage = onChange.mock.calls.length;

    const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '跳到第 4 页')!;
    act(() => button.click());

    // 页码变化不改筛选签名，所以不需要再次防抖，请求立刻带 page=4
    expect(onChange.mock.calls.length).toBe(beforePage + 1);
    const query = String(onChange.mock.calls.at(-1)?.[0]);
    expect(new URLSearchParams(query).get('page')).toBe('4');
    expect(new URLSearchParams(query).get('pageSize')).toBe('30');
    expect(container.querySelector('[data-testid="page"]')?.textContent).toBe('4');
  });
});

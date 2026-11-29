// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CollectorTab } from './collector-tab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({ apiRequest }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: { companyId: 'company-a', memberId: 'm1', displayName: '测试-勿用 张三' },
  }),
}));

const emptySummary = {
  total: 0,
  onlineTotal: 0,
  offlineTotal: 0,
  onTotal: 0,
  offTotal: 0,
  lowBatteryTotal: 0,
  lowSurplusTotal: 0,
  linkedTotal: 0,
  unlinkedTotal: 0,
};

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function attrs(name: string): string[] {
  return Array.from(document.querySelectorAll(`[${name}]`)).map((el) => el.getAttribute(name) ?? '');
}

function headers(): string[] {
  return Array.from(document.querySelectorAll('thead th')).map((th) => (th.textContent ?? '').replace(/\s+/g, ''));
}

function buttonByText(name: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll('button')).find((el) => (el.textContent ?? '').replace(/\s+/g, '') === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

async function chooseFilter(label: string, optionText: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!trigger) throw new Error(`找不到筛选：${label}`);
  await act(async () => {
    trigger.click();
  });
  const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => (el.textContent ?? '').trim() === optionText);
  if (!option) throw new Error(`找不到选项：${optionText}`);
  await act(async () => {
    option.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
}

function latestCollectorQuery(): string {
  return apiRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.includes('/iot/unified/GATEWAY_COLLECTOR'))
    .at(-1) ?? '';
}

function pillPressed(label: string): string | null {
  return document.querySelector(`[data-qft-pill="${label}"]`)?.getAttribute('aria-pressed') ?? null;
}

function filterTrigger(label: string): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

function Harness() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      <CollectorTab />
    </QueryClientProvider>
  );
}

describe('采集器标签', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).startsWith('/api/v1/iot/brands')) {
        return {
          data: [
            { brandNo: 'B-1', brandName: '示例品牌甲' },
            { brandNo: 'B-2', brandName: '示例品牌乙' },
          ],
        };
      }
      return { data: { items: [], summary: emptySummary, pagination: { page: 1, pageSize: 30, total: 0 } } };
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('药丸、筛选、列头和新增按钮按原文排列，品牌默认全部，手选品牌带 brandNo', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
    expect(attrs('data-qft-pill')).toEqual(['全部', '在线', '离线', '未关联', '已关联']);
    expect(attrs('data-qft-filter')).toEqual(['联网状态', '设备品牌', '关联状态', '搜索', '重置']);
    expect(attrs('data-qft-tool')).toEqual(['设备异常', '设备授权', '硬件配置']);
    expect(attrs('data-qft-search')).toEqual(['综合查询']);
    expect(document.querySelector('[data-qft-search] input')?.getAttribute('placeholder')).toBe('搜索电表编号/物业地址/门牌号');
    expect(headers()).toEqual(['联网状态', '设备品牌', '采集器名称', '采集器编号', '关联设备数', '最近上报', '操作']);
    expect(document.querySelector('tbody td[colspan]')?.textContent).toBe('暂无数据');
    expect(buttonByText('新增采集器').textContent).toBe('新增采集器');
    expect(document.querySelector('[data-qft-tool="批量绑定"]')).toBeNull();
    expect(document.body.textContent).not.toContain('智房PRO');
    const unified = apiRequest.mock.calls
      .map((call) => String(call[0]))
      .filter((path) => path.includes('/iot/unified/GATEWAY_COLLECTOR'));
    expect(unified).toHaveLength(1);
    expect(unified[0].includes('brandNo=')).toBe(false);
    expect(unified[0]).not.toContain('智房');

    const brandSelect = document.querySelector<HTMLButtonElement>('button[aria-label="设备品牌"]');
    if (!brandSelect) throw new Error('找不到设备品牌下拉');
    await act(async () => {
      brandSelect.click();
    });
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.trim() === '示例品牌乙');
    if (!option) throw new Error('找不到品牌乙选项');
    await act(async () => {
      option.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    const selected = apiRequest.mock.calls
      .map((call) => String(call[0]))
      .filter((path) => path.includes('/iot/unified/GATEWAY_COLLECTOR'))
      .at(-1);
    if (!selected) throw new Error('缺少手选品牌后的采集器查询');
    expect(selected.includes('brandNo=B-2')).toBe(true);
    expect(selected.includes('brandNo=B-1')).toBe(false);
  });

  it('状态卡与联网/关联筛选互相同步，先离线再选在线不再带 onlineState=0', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
    const lastQuery = () => apiRequest.mock.calls
      .map((call) => String(call[0]))
      .filter((path) => path.includes('/iot/unified/GATEWAY_COLLECTOR'))
      .at(-1) ?? '';

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-qft-pill="离线"]')?.click();
    });
    await settle();
    expect(lastQuery().includes('onlineState=0')).toBe(true);

    const onlineSelect = document.querySelector<HTMLButtonElement>('button[aria-label="联网状态"]');
    if (!onlineSelect) throw new Error('找不到联网状态筛选');
    await act(async () => {
      onlineSelect.click();
    });
    const onlineOption = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.trim() === '在线');
    if (!onlineOption) throw new Error('找不到在线选项');
    await act(async () => {
      onlineOption.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(lastQuery().includes('onlineState=1')).toBe(true);
    expect(lastQuery().includes('onlineState=0')).toBe(false);
    expect(document.querySelector('[data-qft-pill="在线"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-qft-pill="离线"]')?.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-qft-pill="未关联"]')?.click();
    });
    await settle();
    expect(lastQuery().includes('linkState=UNLINKED')).toBe(true);
    expect(lastQuery().includes('onlineState=')).toBe(false);

    const linkSelect = document.querySelector<HTMLButtonElement>('button[aria-label="关联状态"]');
    if (!linkSelect) throw new Error('找不到关联状态筛选');
    await act(async () => {
      linkSelect.click();
    });
    const linkedOption = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.trim() === '已关联');
    if (!linkedOption) throw new Error('找不到已关联选项');
    await act(async () => {
      linkedOption.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(lastQuery().includes('linkState=LINKED')).toBe(true);
    expect(lastQuery().includes('linkState=UNLINKED')).toBe(false);
    expect(document.querySelector('[data-qft-pill="已关联"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-qft-pill="未关联"]')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('先离线再选已关联，把关联状态改回全部后仍按离线恢复高亮', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-qft-pill="离线"]')?.click();
    });
    await settle();
    expect(latestCollectorQuery().includes('onlineState=0')).toBe(true);

    await chooseFilter('关联状态', '已关联');
    expect(latestCollectorQuery().includes('onlineState=0')).toBe(true);
    expect(latestCollectorQuery().includes('linkState=LINKED')).toBe(true);
    expect(pillPressed('已关联')).toBe('true');

    await chooseFilter('关联状态', '全部');
    expect(latestCollectorQuery().includes('onlineState=0')).toBe(true);
    expect(latestCollectorQuery().includes('linkState=')).toBe(false);
    expect(pillPressed('离线')).toBe('true');
    expect(pillPressed('全部')).toBe('false');
    expect(pillPressed('已关联')).toBe('false');
    expect(filterTrigger('关联状态')?.textContent).toBe('全部');
  });

  it('先选已关联再选离线，把联网状态改回全部后仍按已关联恢复高亮', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();

    await chooseFilter('关联状态', '已关联');
    expect(latestCollectorQuery().includes('linkState=LINKED')).toBe(true);

    await chooseFilter('联网状态', '离线');
    expect(latestCollectorQuery().includes('linkState=LINKED')).toBe(true);
    expect(latestCollectorQuery().includes('onlineState=0')).toBe(true);
    expect(pillPressed('离线')).toBe('true');

    await chooseFilter('联网状态', '全部');
    expect(latestCollectorQuery().includes('onlineState=')).toBe(false);
    expect(latestCollectorQuery().includes('linkState=LINKED')).toBe(true);
    expect(pillPressed('已关联')).toBe('true');
    expect(pillPressed('全部')).toBe('false');
    expect(pillPressed('离线')).toBe('false');
    expect(filterTrigger('联网状态')?.textContent).toBe('全部');
  });
});

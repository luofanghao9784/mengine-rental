// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LockTab } from './lock-tab';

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

function calls(): Array<{ path: string; method: string; body?: Record<string, unknown> }> {
  return apiRequest.mock.calls.map((call) => ({
    path: String(call[0]),
    method: String((call[1] as { method?: string } | undefined)?.method ?? 'GET'),
    body: (call[1] as { body?: Record<string, unknown> } | undefined)?.body,
  }));
}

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

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function Harness() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      <LockTab />
    </QueryClientProvider>
  );
}

describe('门锁标签', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string, options?: { method?: string }) => {
      if (String(path).startsWith('/api/v1/iot/brands')) {
        return { data: [{ brandNo: 'B-1', brandName: '示例品牌甲' }] };
      }
      if (String(path).startsWith('/api/v1/iot/vendor-accounts')) {
        return { data: [{ id: 'v1', brandName: '示例品牌甲', accountAlias: '测试-勿用 账号' }] };
      }
      if (String(path).startsWith('/api/v1/rooms')) {
        return { data: [{ id: 'r1', housingId: 'h1', storeId: 's1', communityName: '测试-勿用 小区A', doorNumber: '1号', roomNumber: '101' }] };
      }
      if (options?.method === 'POST') return { data: { id: 'new-device' } };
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

  it('药丸、筛选、工具和列头按全房通原文与顺序显示，空态为暂无数据', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
    expect(attrs('data-qft-pill')).toEqual(['全部', '在线', '离线', '电量预警']);
    expect(document.querySelector('[data-qft-pill="电量预警"]')?.className).toContain('text-[#a43e42]');
    expect(attrs('data-qft-filter')).toEqual(['联网状态', '业务类型', '物业地址', '座栋', '单元', '设备品牌', '管家', '搜索', '重置']);
    expect(attrs('data-qft-tool')).toEqual(['默认视图', '批量绑定', '设备异常', '设备授权', '硬件配置']);
    expect(attrs('data-qft-search')).toEqual(['综合查询']);
    expect(document.querySelector('[data-qft-search] span')?.textContent).toBe('综合查询');
    expect(document.querySelector('[data-qft-search] input')?.getAttribute('placeholder')).toBe('搜索电表编号/物业地址/门牌号');
    expect(headers()).toEqual(['勾选', '联网状态', '绑定房源', '业务类型', '设备品牌', '门锁编号', '电量', '管家', '操作']);
    expect(document.body.textContent).toContain('暂无数据');
    expect(document.body.textContent).not.toContain('暂无设备数据');
    expect(document.querySelector('[data-qft-tool="批量绑定"]')?.textContent).toBe('批量绑定');
    expect(document.querySelector('[data-qft-tool="批量设置"]')).toBeNull();
  });

  it('搜索、离线药丸和电量排序只改统一列表参数', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
    const input = document.querySelector('input[placeholder="搜索电表编号/物业地址/门牌号"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('找不到综合查询');
    await typeInto(input, '测试-勿用');
    await act(async () => {
      buttonByText('搜索').click();
    });
    await settle();
    const searched = calls().filter((call) => call.path.includes('/iot/unified/SMART_LOCK')).at(-1)?.path ?? '';
    expect(decodeURIComponent(searched)).toContain('keyword=测试-勿用');

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-qft-pill="离线"]')?.click();
    });
    await settle();
    const offline = calls().filter((call) => call.path.includes('/iot/unified/SMART_LOCK')).at(-1)?.path ?? '';
    expect(offline).toContain('onlineState=0');

    await act(async () => {
      buttonByText('电量').click();
    });
    await settle();
    const sorted = calls().filter((call) => call.path.includes('/iot/unified/SMART_LOCK')).at(-1)?.path ?? '';
    expect(sorted).toContain('sort=battery');
    expect(sorted).toContain('sortOrder=asc');
    expect(calls().some((call) => call.path.includes('/commands') || call.path.includes('/passwords'))).toBe(false);
  });

  it('联网状态筛选与状态卡互相同步，先离线再选在线并搜索时以筛选为准', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-qft-pill="离线"]')?.click();
    });
    await settle();
    const offline = calls().filter((call) => call.path.includes('/iot/unified/SMART_LOCK')).at(-1)?.path ?? '';
    expect(offline.includes('onlineState=0')).toBe(true);

    const select = document.querySelector<HTMLButtonElement>('button[aria-label="联网状态"]');
    if (!select) throw new Error('找不到联网状态筛选');
    await act(async () => {
      select.click();
    });
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.trim() === '在线');
    if (!option) throw new Error('找不到在线选项');
    await act(async () => {
      option.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    const online = calls().filter((call) => call.path.includes('/iot/unified/SMART_LOCK')).at(-1)?.path ?? '';
    expect(online.includes('onlineState=1')).toBe(true);
    expect(online.includes('onlineState=0')).toBe(false);
    expect(document.querySelector('[data-qft-pill="在线"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-qft-pill="离线"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="联网状态"]')?.textContent?.trim()).toBe('在线');

    const input = document.querySelector('input[placeholder="搜索电表编号/物业地址/门牌号"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('找不到综合查询');
    await typeInto(input, '测试-勿用');
    await act(async () => {
      buttonByText('搜索').click();
    });
    await settle();
    const searched = calls().filter((call) => call.path.includes('/iot/unified/SMART_LOCK')).at(-1)?.path ?? '';
    const decoded = decodeURIComponent(searched);
    expect(decoded.includes('keyword=测试-勿用')).toBe(true);
    expect(decoded.includes('onlineState=1')).toBe(true);
    expect(decoded.includes('onlineState=0')).toBe(false);
  });

  it('绑定门锁只在确定后提交本地设备记录', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
    await act(async () => {
      buttonByText('绑定门锁').click();
    });
    await settle();
    expect(calls().some((call) => call.method === 'POST')).toBe(false);
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[aria-label="厂商账号"]')?.click();
    });
    await act(async () => {
      Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('测试-勿用 账号'))?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[aria-label="房间"]')?.click();
    });
    await act(async () => {
      Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.includes('测试-勿用 小区A'))?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const serial = document.querySelector<HTMLInputElement>('[aria-label="设备编号"]');
    if (!serial) throw new Error('找不到设备编号');
    await typeInto(serial, 'LOCK-8841');
    await act(async () => {
      buttonByText('确定').click();
    });
    await settle();
    const posted = calls().find((call) => call.method === 'POST');
    expect(posted?.path).toBe('/api/v1/iot/devices');
    expect(posted?.body).toMatchObject({
      vendorAccountId: 'v1',
      roomId: 'r1',
      housingId: 'h1',
      storeId: 's1',
      deviceType: 'SMART_LOCK',
      deviceSerialNo: 'LOCK-8841',
    });
    expect(calls().some((call) => /\/commands|\/passwords|\/webhooks|\/utility-rules|batch-bind/.test(call.path))).toBe(false);
  });
});

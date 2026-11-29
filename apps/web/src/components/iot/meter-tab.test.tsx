// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { METER_SINGLE_TABLE_CONFIG_OPTIONS } from './iot-shared';
import { MeterTab } from './meter-tab';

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

const meterRow = {
  id: 'm1',
  deviceType: 'ELECTRICITY_METER',
  brandNo: 'B-1',
  brandName: '示例品牌甲',
  deviceSerialNo: 'EM-1',
  deviceName: '测试-勿用 电表',
  storeName: '测试-勿用 门店A',
  roomLabel: '测试-勿用 小区A 1号 · 101',
  businessType: 'WHOLE',
  onlineState: 1,
  relayState: 1,
  batteryPct: null,
  lowBatteryFlag: false,
  payModel: 'PREPAID',
  unitPrice: '1.2300',
  surplusQuantity: '12.5000',
  unpaidQuantity: '3.2500',
  linkedDeviceCount: null,
  butlerName: '测试-勿用 张三',
  lastSyncedAt: null,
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

function lastUnifiedQuery(kind: string): string {
  return apiRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.includes(`/iot/unified/${kind}`))
    .at(-1) ?? '';
}

function pillPressed(label: string): string | null {
  return document.querySelector(`[data-qft-pill="${label}"]`)?.getAttribute('aria-pressed') ?? null;
}

function filterTrigger(label: string): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

function Harness({ kind }: { kind: 'ELECTRICITY_METER' | 'COLD_WATER_METER' | 'HOT_WATER_METER' }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      <MeterTab kind={kind} />
    </QueryClientProvider>
  );
}

describe('电表与水表标签', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      if (String(path).startsWith('/api/v1/iot/brands')) {
        return { data: [{ brandNo: 'B-1', brandName: '示例品牌甲' }] };
      }
      if (String(path).startsWith('/api/v1/auth/work-context/stores')) {
        return { data: [{ id: 's1', storeName: '测试-勿用 门店A', cityId: 'c1', cityName: '上海' }] };
      }
      const deviceType = String(path).includes('COLD_WATER')
        ? 'COLD_WATER_METER'
        : String(path).includes('HOT_WATER')
          ? 'HOT_WATER_METER'
          : 'ELECTRICITY_METER';
      return {
        data: {
          items: deviceType === 'ELECTRICITY_METER' ? [meterRow] : [],
          summary: { ...emptySummary, total: deviceType === 'ELECTRICITY_METER' ? 1 : 0 },
          pagination: { page: 1, pageSize: 30, total: deviceType === 'ELECTRICITY_METER' ? 1 : 0 },
        },
      };
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('电表药丸、筛选、列头、工具和底部按钮按原文排列，读数原样显示', async () => {
    await act(async () => {
      root.render(<Harness kind="ELECTRICITY_METER" />);
    });
    await settle();
    expect(attrs('data-qft-pill')).toEqual(['全部', '通电', '断电', '低电量']);
    expect(attrs('data-qft-filter')).toEqual(['联网状态', '店面', '业务类型', '物业地址', '设备品牌', '管家', '通电状态', '单表配置']);
    expect(attrs('data-qft-tool')).toEqual(['默认视图', '批量绑定', '设备异常', '设备授权', '硬件配置']);
    expect(attrs('data-qft-bottom')).toEqual(['电表批量设置', '关闭勾选的房间配置（0）', '关闭全部房间配置']);
    expect(headers()).toEqual([
      '勾选', '通电状态', '联网状态', '店面', '绑定房源', '业务类型', '设备品牌', '电表编号', '付费模式',
      '单价(元/度)', '待结算电量(度)', '剩余电量(度)', '管家', '操作',
    ]);
    expect(METER_SINGLE_TABLE_CONFIG_OPTIONS).toEqual([]);
    const single = document.querySelector('[aria-label="单表配置"]');
    expect(single instanceof HTMLButtonElement && single.disabled).toBe(true);
    expect(single?.textContent).toContain('待采集');
    expect(document.body.textContent).toContain('1.2300');
    expect(document.body.textContent).toContain('12.5000');
    expect(document.body.textContent).toContain('3.2500');
    expect(document.body.textContent).toContain('预付费');
    expect(document.body.textContent).toContain('通电');
    expect(document.body.textContent).toContain('电表设置');
    expect(document.body.textContent).toContain('未接入真实设备');
  });

  it('冷水表和热水表换成吨和通水文案，没有电表底部按钮', async () => {
    await act(async () => {
      root.render(<Harness kind="COLD_WATER_METER" />);
    });
    await settle();
    expect(attrs('data-qft-pill')).toEqual(['全部', '通水', '断水', '低水量']);
    expect(attrs('data-qft-tool')).toEqual(['默认视图', '批量绑定', '设备异常', '设备授权', '硬件配置']);
    expect(attrs('data-qft-bottom')).toEqual(['水表批量设置', '关闭勾选的房间配置（0）', '关闭全部房间配置']);
    expect(headers()).toEqual([
      '勾选', '通水状态', '联网状态', '店面', '绑定房源', '业务类型', '设备品牌', '水表编号', '付费模式',
      '单价(元/吨)', '待结算水量(吨)', '剩余水量(吨)', '管家', '操作',
    ]);
    expect(document.body.textContent).toContain('暂无数据');
    expect(document.body.textContent).not.toContain('电表设置');
    expect(document.body.textContent).not.toContain('电表批量设置');
    expect(document.querySelector('[data-qft-bottom="水表批量设置"]')?.textContent).toBe('水表批量设置');

    act(() => root.unmount());
    host.remove();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(<Harness kind="HOT_WATER_METER" />);
    });
    await settle();
    expect(attrs('data-qft-tool')).toEqual(['默认视图', '批量绑定', '设备异常', '设备授权', '硬件配置']);
    expect(attrs('data-qft-pill')).toEqual(['全部', '通水', '断水', '低水量']);
    expect(headers()[0]).toBe('勾选');
    expect(headers()[1]).toBe('通水状态');
  });

  it.each([
    { kind: 'ELECTRICITY_METER' as const, filter: '通电状态', on: '通电', off: '断电', low: '低电量' },
    { kind: 'COLD_WATER_METER' as const, filter: '通水状态', on: '通水', off: '断水', low: '低水量' },
    { kind: 'HOT_WATER_METER' as const, filter: '通水状态', on: '通水', off: '断水', low: '低水量' },
  ])('$filter：下拉选断电后点通电卡、再点全部卡，请求与下拉保持同一个有效值', async ({ kind, filter, on, off, low }) => {
    await act(async () => {
      root.render(<Harness kind={kind} />);
    });
    await settle();

    await chooseFilter(filter, off);
    expect(lastUnifiedQuery(kind).includes('relayState=0')).toBe(true);
    expect(pillPressed(off)).toBe('true');
    expect(filterTrigger(filter)?.textContent).toBe(off);

    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[data-qft-pill="${on}"]`)?.click();
    });
    await settle();
    expect(lastUnifiedQuery(kind).includes('relayState=1')).toBe(true);
    expect(lastUnifiedQuery(kind).includes('relayState=0')).toBe(false);
    expect(pillPressed(on)).toBe('true');
    expect(pillPressed(off)).toBe('false');
    expect(filterTrigger(filter)?.textContent).toBe(on);

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-qft-pill="全部"]')?.click();
    });
    await settle();
    expect(lastUnifiedQuery(kind).includes('relayState=')).toBe(false);
    expect(pillPressed('全部')).toBe('true');
    expect(pillPressed(on)).toBe('false');
    expect(filterTrigger(filter)?.textContent).toBe('全部');

    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[data-qft-pill="${low}"]`)?.click();
    });
    await settle();
    expect(lastUnifiedQuery(kind).includes('lowSurplus=true')).toBe(true);
    expect(lastUnifiedQuery(kind).includes('relayState=')).toBe(false);
    expect(pillPressed(low)).toBe('true');
    expect(filterTrigger(filter)?.textContent).toBe('全部');

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-qft-pill="全部"]')?.click();
    });
    await settle();
    expect(lastUnifiedQuery(kind).includes('lowSurplus=')).toBe(false);
    expect(lastUnifiedQuery(kind).includes('relayState=')).toBe(false);
    expect(pillPressed('全部')).toBe('true');
    expect(filterTrigger(filter)?.textContent).toBe('全部');
  });
});

// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CollectorTab } from './collector-tab';
import { LockTab } from './lock-tab';
import { MeterTab } from './meter-tab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({ apiRequest }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: { companyId: 'company-a', memberId: 'm1', displayName: '测试-勿用 张三' },
  }),
}));

const summary = {
  total: 1,
  onlineTotal: 1,
  offlineTotal: 0,
  onTotal: 1,
  offTotal: 0,
  lowBatteryTotal: 0,
  lowSurplusTotal: 0,
  linkedTotal: 0,
  unlinkedTotal: 1,
};

function row(deviceType: string) {
  return {
    id: `${deviceType}-1`,
    deviceType,
    brandNo: 'B-1',
    brandName: '示例品牌甲',
    deviceSerialNo: `${deviceType}-SN`,
    deviceName: '测试-勿用 设备',
    storeName: '测试-勿用 门店A',
    roomLabel: '测试-勿用 小区A',
    businessType: 'WHOLE',
    onlineState: 1,
    relayState: deviceType === 'SMART_LOCK' || deviceType === 'GATEWAY_COLLECTOR' ? null : 1,
    batteryPct: deviceType === 'SMART_LOCK' ? 18 : null,
    lowBatteryFlag: false,
    payModel: deviceType === 'SMART_LOCK' ? null : 'PREPAID',
    unitPrice: deviceType === 'ELECTRICITY_METER' ? '1.2300' : null,
    surplusQuantity: deviceType === 'ELECTRICITY_METER' ? '12.5000' : null,
    unpaidQuantity: deviceType === 'ELECTRICITY_METER' ? '3.2500' : null,
    linkedDeviceCount: deviceType === 'GATEWAY_COLLECTOR' ? 0 : null,
    butlerName: '测试-勿用 张三',
    lastSyncedAt: null,
  };
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function Harness() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      <LockTab />
      <MeterTab kind="ELECTRICITY_METER" />
      <MeterTab kind="COLD_WATER_METER" />
      <MeterTab kind="HOT_WATER_METER" />
      <CollectorTab />
    </QueryClientProvider>
  );
}

describe('智能硬件未接入按钮', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/iot/brands')) {
        return { data: [{ brandNo: 'B-1', brandName: '示例品牌甲' }] };
      }
      if (url.startsWith('/api/v1/auth/work-context/stores')) {
        return { data: [{ id: 's1', storeName: '测试-勿用 门店A', cityId: 'c1', cityName: '上海' }] };
      }
      const deviceType = url.includes('SMART_LOCK')
        ? 'SMART_LOCK'
        : url.includes('ELECTRICITY_METER')
          ? 'ELECTRICITY_METER'
          : url.includes('COLD_WATER_METER')
            ? 'COLD_WATER_METER'
            : url.includes('HOT_WATER_METER')
              ? 'HOT_WATER_METER'
              : 'GATEWAY_COLLECTOR';
      return {
        data: {
          items: [row(deviceType)],
          summary,
          pagination: { page: 1, pageSize: 30, total: 1 },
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

  it('清单11 未接入按钮不发起网络请求', async () => {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
    const buttons = Array.from(document.querySelectorAll('button')).filter((el) => el.textContent?.includes('未接入'));
    expect(buttons.map((el) => (el.textContent ?? '').replace(/\s+/g, ''))).toEqual([
      '远程开锁未接入',
      '电表设置未接入',
      '关闭勾选的房间配置（0）未接入真实设备',
      '关闭全部房间配置未接入真实设备',
      '关闭勾选的房间配置（0）未接入真实设备',
      '关闭全部房间配置未接入真实设备',
      '关闭勾选的房间配置（0）未接入真实设备',
      '关闭全部房间配置未接入真实设备',
    ]);
    const before = apiRequest.mock.calls.length;
    for (const button of buttons) {
      await act(async () => {
        button.click();
      });
    }
    await settle();
    expect(apiRequest.mock.calls.length).toBe(before);
    const paths = apiRequest.mock.calls.map((call) => String(call[0]));
    expect(paths.some((path) => /\/commands|\/passwords|\/webhooks|\/utility-rules|batch-bind/.test(path))).toBe(false);
    expect(document.body.textContent).toContain('未接入真实设备');
  });
});

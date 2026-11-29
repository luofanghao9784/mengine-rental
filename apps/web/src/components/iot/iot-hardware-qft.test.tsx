// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IotPage from '@/app/iot/page';
import { IotDeviceAuthDialog, IotHardwareConfigDialog, HARDWARE_CONFIG_TITLE, SUPPLIER_BRANDS } from './iot-hardware-dialogs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { apiRequest, auth, navigation } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  auth: { codes: [] as string[] },
  navigation: { query: '' },
}));

vi.mock('@/lib/api', () => ({ apiRequest }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: { companyId: '测试-勿用-公司', memberId: '测试-勿用-员工', isSuperManager: false, authCodes: auth.codes },
    hasPermission: (code: string) => auth.codes.includes(code),
  }),
}));
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(navigation.query) }));

const summary = {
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

let unifiedRows: Array<Record<string, unknown>> = [];

function meterRow(): Record<string, unknown> {
  return {
    id: '测试-勿用-电表',
    deviceType: 'ELECTRICITY_METER',
    brandNo: '测试-勿用-品牌编号',
    brandName: '测试-勿用 品牌',
    deviceSerialNo: '测试-勿用-电表编号',
    deviceName: '测试-勿用 电表',
    storeName: '测试-勿用 门店',
    roomLabel: '测试-勿用 房间',
    roomId: '测试-勿用-房间',
    autoAuthorizeFlag: true,
    abnormalNotifyRoles: ['BUTLER'],
    businessType: 'WHOLE',
    onlineState: 1,
    relayState: 1,
    batteryPct: null,
    lowBatteryFlag: false,
    payModel: 'PREPAID',
    unitPrice: null,
    surplusQuantity: null,
    unpaidQuantity: null,
    linkedDeviceCount: null,
    butlerName: null,
    lastSyncedAt: null,
  };
}

async function update(action?: () => void) {
  await act(async () => { action?.(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

function button(container: ParentNode, text: string) {
  const found = Array.from(container.querySelectorAll('button')).find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`找不到按钮 ${text}`);
  return found;
}

function dialog() {
  const found = document.querySelector('[role="dialog"]');
  if (!(found instanceof HTMLElement)) throw new Error('缺少弹窗');
  return found;
}

function input(container: ParentNode, label: string) {
  const found = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!found) throw new Error(`找不到输入框 ${label}`);
  return found;
}

describe('智能硬件 batch-E 对齐', () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    auth.codes = ['lease:housing:view', 'iot:device:manage'];
    navigation.query = '';
    unifiedRows = [];
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string, options?: { method?: string }) => {
      const url = new URL(path, 'http://localhost');
      if (options?.method && options.method !== 'GET') return { data: { id: '测试-勿用-本地记录' } };
      if (url.pathname.endsWith('/brands')) return { data: [] };
      if (url.pathname.endsWith('/stores')) return { data: [] };
      if (url.pathname.endsWith('/vendor-accounts')) return { data: [] };
      if (url.pathname.endsWith('/rooms')) return { data: { items: [] } };
      if (url.pathname.includes('/unified/')) {
        const type = url.pathname.split('/').at(-1);
        const items = type === 'ELECTRICITY_METER' ? unifiedRows : [];
        return {
          data: {
            items,
            summary: { ...summary, total: items.length, onlineTotal: items.length, onTotal: items.length },
            pagination: { page: 1, pageSize: 20, total: items.length },
          },
        };
      }
      if (url.pathname.endsWith('/utility-rules')) return { data: [] };
      throw new Error(`未预期请求 ${path}`);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    host.remove();
  });

  async function render(element: React.ReactNode = <IotPage />) {
    await update(() => root.render(<QueryClientProvider client={client}>{element}</QueryClientProvider>));
  }

  it('五个 tab 的工具栏与主按钮按原文排列，采集器没有批量绑定', async () => {
    await render();
    const toolNames = () => Array.from(host.querySelectorAll('[data-qft-tool]')).map((el) => el.getAttribute('data-qft-tool'));
    expect(toolNames()).toEqual(['默认视图', '批量绑定', '设备异常', '设备授权', '硬件配置']);
    expect(button(host, '绑定门锁')).toBeInstanceOf(HTMLButtonElement);

    await update(() => button(host, '电表').click());
    expect(toolNames()).toEqual(['默认视图', '批量绑定', '设备异常', '设备授权', '硬件配置']);
    expect(button(host, '绑定电表')).toBeInstanceOf(HTMLButtonElement);

    await update(() => button(host, '冷水表').click());
    expect(button(host, '绑定冷水表')).toBeInstanceOf(HTMLButtonElement);

    await update(() => button(host, '热水表').click());
    expect(button(host, '绑定热水表')).toBeInstanceOf(HTMLButtonElement);

    await update(() => button(host, '采集器').click());
    expect(toolNames()).toEqual(['设备异常', '设备授权', '硬件配置']);
    expect(button(host, '新增采集器')).toBeInstanceOf(HTMLButtonElement);
    expect(host.textContent?.includes('批量绑定')).toBe(false);
  });

  it('设备异常在采集时禁用，不打开臆造弹窗', async () => {
    await render();
    const abnormal = button(host, '设备异常');
    expect(abnormal.disabled).toBe(true);
    expect(abnormal.getAttribute('title')).toBe('弹窗内容待采集');
    await update(() => abnormal.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('批量绑定与电表批量设置未勾选时提示至少选择一条数据，且不发请求', async () => {
    navigation.query = 'tab=ELECTRICITY_METER';
    await render();
    const before = apiRequest.mock.calls.length;
    await update(() => button(host, '批量绑定').click());
    expect(host.textContent?.includes('至少选择一条数据！')).toBe(true);
    await update(() => button(host, '电表批量设置').click());
    expect(host.textContent?.includes('至少选择一条数据！')).toBe(true);
    expect(apiRequest.mock.calls.length).toBe(before);
    const paths = apiRequest.mock.calls.map(([path]) => String(path));
    expect(paths.some((path) => /\/commands|\/passwords|\/webhooks|batch-bind/.test(path))).toBe(false);
  });

  it('勾选行后批量设置只提示弹窗待采集，不打开臆造表单', async () => {
    unifiedRows = [meterRow()];
    navigation.query = 'tab=ELECTRICITY_METER';
    await render();
    const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="勾选 测试-勿用-电表编号"]');
    expect(checkbox).toBeInstanceOf(HTMLInputElement);
    await update(() => checkbox?.click());
    const before = apiRequest.mock.calls.length;
    await update(() => button(host, '电表批量设置').click());
    expect(host.textContent?.includes('弹窗内容待采集')).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(apiRequest.mock.calls.length).toBe(before);
  });

  it('设备授权弹窗铺齐空态原文、27 项供应商品牌与列头，添加授权不提交', async () => {
    await render(<IotDeviceAuthDialog onClose={vi.fn()} />);
    const panel = dialog();
    expect(panel.getAttribute('aria-label')).toBe('授权账号');
    expect(panel.textContent?.includes('当前还没有可用的授权账号，请先完成授权后再继续绑定门锁。')).toBe(true);
    expect(Array.from(panel.querySelectorAll('thead th')).map((th) => th.textContent)).toEqual([
      '账号自定义名称', '供应商品牌', '供应商账号', '账号下设备数量', '授权日期', '授权状态', '操作',
    ]);
    expect(panel.textContent?.includes('暂无数据')).toBe(true);
    expect(SUPPLIER_BRANDS).toEqual([
      '云丁', '超仪', '智房', '科技侠', '蜂电', '智房门锁', '领虎', '辰域', '创佳门锁', '慧享佳', '宜管家', '集社',
      '乐开', '凯迪仕', '科德', '全民认证', '久婵物联', '小之物联', '合众致达', '汉光', '雷优', '威流', '若禅',
      '安科瑞', '亿玛', '杨格', '华立',
    ]);
    const brandSelect = panel.querySelector<HTMLButtonElement>('button[aria-label="供应商品牌"]');
    expect(brandSelect).toBeInstanceOf(HTMLButtonElement);
    await update(() => brandSelect?.click());
    const options = Array.from(document.querySelectorAll('[role="option"]')).map((el) => el.textContent?.trim());
    expect(options).toEqual(['全部', ...SUPPLIER_BRANDS]);

    const before = apiRequest.mock.calls.length;
    await update(() => button(panel, '添加授权').click());
    expect(panel.textContent?.includes('添加授权表单待采集')).toBe(true);
    expect(apiRequest.mock.calls.length).toBe(before);
  });

  it('硬件配置弹窗按原文标题、左侧四项与底部按钮，电价默认不是 0.59 且保存不下发控制', async () => {
    await render(<IotHardwareConfigDialog onClose={vi.fn()} />);
    const panel = dialog();
    expect(panel.getAttribute('aria-label')).toBe(HARDWARE_CONFIG_TITLE);
    expect(Array.from(panel.querySelectorAll('[data-qft-config-nav]')).map((el) => el.getAttribute('data-qft-config-nav')))
      .toEqual(['门锁配置', '电表配置', '水表配置', '操作记录']);
    expect(button(panel, '取消')).toBeInstanceOf(HTMLButtonElement);
    expect(button(panel, '保存当前配置')).toBeInstanceOf(HTMLButtonElement);

    await update(() => button(panel, '电表配置').click());
    const price = input(panel, '价格');
    expect(price.value).toBe('');
    expect(panel.textContent?.includes('0.59')).toBe(false);
    expect(panel.textContent?.includes('全局默认价格，如有特殊价格请去房间内单独设置')).toBe(true);

    const before = apiRequest.mock.calls.length;
    await update(() => button(panel, '保存当前配置').click());
    expect(panel.textContent?.includes('保存接口与生效逻辑待采集')).toBe(true);
    expect(panel.textContent?.includes('未下发控制指令')).toBe(true);
    expect(apiRequest.mock.calls.length).toBe(before);
    const paths = apiRequest.mock.calls.map(([path]) => String(path));
    expect(paths.some((path) => /\/commands|\/passwords|\/webhooks|\/utility-rules|\/devices|batch-bind/.test(path))).toBe(false);
  });
});
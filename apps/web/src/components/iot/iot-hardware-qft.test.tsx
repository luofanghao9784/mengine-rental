// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IotPage from '@/app/iot/page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { apiRequest, auth, navigation } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  auth: { codes: [] as string[], profileNull: false },
  navigation: { query: '' },
}));

vi.mock('@/lib/api', () => ({ apiRequest }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: auth.profileNull
      ? null
      : { companyId: '测试-勿用-公司', memberId: '测试-勿用-员工', isSuperManager: false, authCodes: auth.codes },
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

const SUPPLIER_BRAND_LABELS = [
  '云丁', '超仪', '智房', '科技侠', '蜂电', '智房门锁', '领虎', '辰域', '创佳门锁', '慧享佳', '宜管家', '集社',
  '乐开', '凯迪仕', '科德', '全民认证', '久婵物联', '小之物联', '合众致达', '汉光', '雷优', '威流', '若禅',
  '安科瑞', '亿玛', '杨格', '华立',
];

const HARDWARE_CONFIG_TITLE_TEXT = '智能硬件配置（支持科技侠、智房门锁、智房联网锁、创佳门锁、慧享佳，其他品牌将陆续支持，敬请期待）';

let unifiedRows: Array<Record<string, unknown>> = [];
let vendorAccounts: Array<Record<string, unknown>> = [];
let vendorFailure: Error | null = null;
let vendorPending = false;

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

function tool(container: ParentNode, name: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`[data-qft-tool="${name}"]`);
  if (!found) throw new Error(`找不到工具栏 ${name}`);
  return found;
}

function bottomTool(container: ParentNode, name: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`[data-qft-bottom="${name}"]`);
  if (!found) throw new Error(`找不到底部按钮 ${name}`);
  return found;
}

function section(name: string): HTMLElement {
  const found = document.querySelector(`section[aria-label="${name}"]`);
  if (!(found instanceof HTMLElement)) throw new Error(`缺少 ${name} 标签`);
  return found;
}

function noticeText(container: ParentNode): string {
  const found = container.querySelector('[role="status"]');
  if (!found) throw new Error('缺少提示');
  return found.textContent?.trim() ?? '';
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

function tableRows(container: ParentNode): string[][] {
  return Array.from(container.querySelectorAll('tbody tr')).map((row) => (
    Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent ?? '')
  ));
}

async function chooseOption(trigger: HTMLElement, label: string) {
  await update(() => trigger.click());
  const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.trim() === label);
  if (!option) throw new Error(`找不到下拉选项 ${label}`);
  await update(() => option.dispatchEvent(new MouseEvent('click', { bubbles: true })));
}

function setInputValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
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
    auth.profileNull = false;
    navigation.query = '';
    unifiedRows = [];
    vendorAccounts = [];
    vendorFailure = null;
    vendorPending = false;
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string, options?: { method?: string }) => {
      const url = new URL(path, 'http://localhost');
      if (options?.method && options.method !== 'GET') return { data: { id: '测试-勿用-本地记录' } };
      if (url.pathname.endsWith('/brands')) return { data: [] };
      if (url.pathname.endsWith('/stores')) return { data: [] };
      if (url.pathname.endsWith('/vendor-accounts')) {
        if (vendorPending) return new Promise(() => undefined);
        if (vendorFailure) throw vendorFailure;
        return { data: vendorAccounts };
      }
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

  async function openAuthFromToolbar() {
    await render();
    await update(() => tool(host, '设备授权').click());
    return dialog();
  }

  async function openConfigFromToolbar() {
    await render();
    await update(() => tool(host, '硬件配置').click());
    return dialog();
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
    expect(host.querySelector('[data-qft-tool="批量绑定"]')).toBeNull();
  });

  it('设备异常在采集时禁用，不打开臆造弹窗', async () => {
    await render();
    const abnormal = button(host, '设备异常');
    expect(abnormal.disabled).toBe(true);
    expect(abnormal.getAttribute('title')).toBe('弹窗内容待采集');
    await update(() => abnormal.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('门锁批量绑定未勾选时只提示至少选择一条数据，不发写请求', async () => {
    await render();
    const lock = section('门锁');
    const before = apiRequest.mock.calls.length;
    await update(() => tool(lock, '批量绑定').click());
    expect(noticeText(lock)).toBe('至少选择一条数据！');
    expect(apiRequest.mock.calls.length).toBe(before);
    const writes = apiRequest.mock.calls
      .slice(before)
      .filter(([, options]) => String((options as { method?: string } | undefined)?.method ?? 'GET').toUpperCase() !== 'GET');
    expect(writes).toEqual([]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('电表批量设置未勾选时只提示至少选择一条数据，不发写请求', async () => {
    navigation.query = 'tab=ELECTRICITY_METER';
    await render();
    const meter = section('电表');
    const before = apiRequest.mock.calls.length;
    await update(() => bottomTool(meter, '电表批量设置').click());
    expect(noticeText(meter)).toBe('至少选择一条数据！');
    expect(apiRequest.mock.calls.length).toBe(before);
    const writes = apiRequest.mock.calls
      .slice(before)
      .filter(([, options]) => String((options as { method?: string } | undefined)?.method ?? 'GET').toUpperCase() !== 'GET');
    expect(writes).toEqual([]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('电表工具栏批量绑定未勾选时只提示至少选择一条数据，不发写请求', async () => {
    navigation.query = 'tab=ELECTRICITY_METER';
    await render();
    const meter = section('电表');
    const toolbarBind = tool(meter, '批量绑定');
    expect(toolbarBind.textContent?.trim()).toBe('批量绑定');
    expect(bottomTool(meter, '电表批量设置')).toBeInstanceOf(HTMLButtonElement);
    const before = apiRequest.mock.calls.length;
    await update(() => toolbarBind.click());
    expect(noticeText(meter)).toBe('至少选择一条数据！');
    expect(apiRequest.mock.calls.length).toBe(before);
    const writes = apiRequest.mock.calls
      .slice(before)
      .filter(([, options]) => String((options as { method?: string } | undefined)?.method ?? 'GET').toUpperCase() !== 'GET');
    expect(writes).toEqual([]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('勾选行后批量设置只提示弹窗待采集，不打开臆造表单', async () => {
    unifiedRows = [meterRow()];
    navigation.query = 'tab=ELECTRICITY_METER';
    await render();
    const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="勾选 测试-勿用-电表编号"]');
    expect(checkbox).toBeInstanceOf(HTMLInputElement);
    await update(() => checkbox?.click());
    const before = apiRequest.mock.calls.length;
    await update(() => bottomTool(section('电表'), '电表批量设置').click());
    expect(noticeText(section('电表'))).toBe('弹窗内容待采集');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(apiRequest.mock.calls.length).toBe(before);
  });

  it('勾选后解绑成功会从已选设备移除，底部勾选数归 0', async () => {
    unifiedRows = [meterRow()];
    navigation.query = 'tab=ELECTRICITY_METER';
    await render();
    const meter = section('电表');
    const checkbox = host.querySelector<HTMLInputElement>('input[aria-label="勾选 测试-勿用-电表编号"]');
    expect(checkbox).toBeInstanceOf(HTMLInputElement);
    await update(() => checkbox?.click());
    expect(bottomTool(meter, '关闭勾选的房间配置（1）')).toBeInstanceOf(HTMLButtonElement);

    await update(() => button(meter, '解绑').click());
    expect(apiRequest.mock.calls.some(([, options]) => (options as { method?: string } | undefined)?.method === 'DELETE')).toBe(false);
    await update(() => button(host, '确认解绑').click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/devices/测试-勿用-电表', { method: 'DELETE' });
    expect(noticeText(meter)).toBe('已解绑设备 测试-勿用-电表编号');
    expect(bottomTool(meter, '关闭勾选的房间配置（0）')).toBeInstanceOf(HTMLButtonElement);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="勾选 测试-勿用-电表编号"]')?.checked).toBe(false);

    await update(() => bottomTool(section('电表'), '关闭勾选的房间配置（0）').click());
    expect(noticeText(section('电表'))).toBe('未接入真实设备');
    await update(() => bottomTool(section('电表'), '电表批量设置').click());
    expect(noticeText(section('电表'))).toBe('至少选择一条数据！');
    expect(noticeText(section('电表'))).not.toBe('弹窗内容待采集');
  });

  it('设备授权从工具栏打开，空态原文、27 项供应商品牌与列头齐全，添加授权不提交', async () => {
    const panel = await openAuthFromToolbar();
    expect(panel.getAttribute('aria-label')).toBe('授权账号');
    expect(panel.querySelector('p')?.textContent).toBe('当前还没有可用的授权账号，请先完成授权后再继续绑定门锁。');
    expect(Array.from(panel.querySelectorAll('thead th')).map((th) => th.textContent)).toEqual([
      '账号自定义名称', '供应商品牌', '供应商账号', '账号下设备数量', '授权日期', '授权状态', '操作',
    ]);
    expect(tableRows(panel)).toEqual([['暂无数据']]);
    const brandSelect = panel.querySelector<HTMLButtonElement>('button[aria-label="供应商品牌"]');
    expect(brandSelect).toBeInstanceOf(HTMLButtonElement);
    await update(() => brandSelect?.click());
    const options = Array.from(document.querySelectorAll('[role="option"]')).map((el) => el.textContent?.trim());
    expect(options).toEqual(['全部', ...SUPPLIER_BRAND_LABELS]);

    const before = apiRequest.mock.calls.length;
    await update(() => button(panel, '添加授权').click());
    expect(noticeText(panel)).toBe('添加授权表单待采集');
    expect(apiRequest.mock.calls.length).toBe(before);
    const writes = apiRequest.mock.calls
      .slice(before)
      .filter(([, options]) => String((options as { method?: string } | undefined)?.method ?? 'GET').toUpperCase() !== 'GET');
    expect(writes).toEqual([]);
  });

  it('设备授权按品牌编号过滤带英文后缀的种子品牌，并显示接口返回的授权状态', async () => {
    vendorAccounts = [
      { id: '测试-勿用-科技侠账号', brandNo: '10004', brandName: '科技侠 (Sciener)', accountAlias: '浦东科技侠总账号', authStatus: 'ACTIVE' },
      { id: '测试-勿用-智房账号', brandNo: '10003', brandName: '智房电水表 (Zhifang)', accountAlias: '华东智房水电账号', authStatus: 'EXPIRED' },
    ];
    const panel = await openAuthFromToolbar();
    expect(tableRows(panel)).toEqual([
      ['浦东科技侠总账号', '科技侠 (Sciener)', '—', '—', '—', 'ACTIVE', '—'],
      ['华东智房水电账号', '智房电水表 (Zhifang)', '—', '—', '—', 'EXPIRED', '—'],
    ]);
    expect(panel.textContent?.indexOf('当前还没有可用的授权账号')).toBe(-1);

    const brandSelect = panel.querySelector<HTMLButtonElement>('button[aria-label="供应商品牌"]');
    if (!brandSelect) throw new Error('找不到供应商品牌下拉');
    await chooseOption(brandSelect, '科技侠');
    expect(tableRows(panel)).toEqual([
      ['浦东科技侠总账号', '科技侠 (Sciener)', '—', '—', '—', 'ACTIVE', '—'],
    ]);
    expect(panel.textContent?.indexOf('智房电水表 (Zhifang)')).toBe(-1);

    await update(() => button(panel, '重置').click());
    expect(tableRows(panel)).toHaveLength(2);
  });

  it('智房筛选覆盖 10003/10015/10030 且不收智房门锁 10006，智房门锁独立', async () => {
    vendorAccounts = [
      { id: '测试-勿用-智房电水表', brandNo: '10003', brandName: '智房电水表 (Zhifang)', accountAlias: '智房电水表账号' },
      { id: '测试-勿用-智房新版', brandNo: '10015', brandName: '智房新版 (ZhifangV2)', accountAlias: '智房新版账号' },
      { id: '测试-勿用-智房网关', brandNo: '10030', brandName: '智房网关 (Gateway)', accountAlias: '智房网关账号' },
      { id: '测试-勿用-智房门锁', brandNo: '10006', brandName: '智房门锁 (Zhifang)', accountAlias: '智房门锁账号' },
      { id: '测试-勿用-智房历史', brandName: '智房新版（历史无品牌编号）', accountAlias: '智房历史账号' },
      { id: '测试-勿用-智房门锁历史', brandName: '智房门锁（历史无品牌编号）', accountAlias: '智房门锁历史账号' },
    ];
    const panel = await openAuthFromToolbar();
    expect(tableRows(panel)).toHaveLength(6);
    const brandSelect = panel.querySelector<HTMLButtonElement>('button[aria-label="供应商品牌"]');
    if (!brandSelect) throw new Error('找不到供应商品牌下拉');

    await chooseOption(brandSelect, '智房');
    expect(tableRows(panel).map((row) => row[0])).toEqual(['智房电水表账号', '智房新版账号', '智房网关账号', '智房历史账号']);
    expect(panel.textContent?.indexOf('智房门锁账号')).toBe(-1);
    expect(panel.textContent?.indexOf('智房门锁历史账号')).toBe(-1);

    await chooseOption(brandSelect, '智房门锁');
    expect(tableRows(panel).map((row) => row[0])).toEqual(['智房门锁账号', '智房门锁历史账号']);
  });

  it('设备授权请求失败时不显示空态原文，显示失败提示', async () => {
    vendorFailure = new Error('403 无权限');
    const panel = await openAuthFromToolbar();
    expect(panel.querySelector('[role="alert"]')?.textContent).toBe('授权账号加载失败，请稍后重试。');
    expect(tableRows(panel)).toEqual([['加载失败']]);
    expect(panel.textContent?.indexOf('当前还没有可用的授权账号，请先完成授权后再继续绑定门锁。')).toBe(-1);
    expect(panel.textContent?.indexOf('暂无数据')).toBe(-1);
  });

  it('设备授权成功且 0 条时才显示空态原文与暂无数据', async () => {
    const panel = await openAuthFromToolbar();
    expect(tableRows(panel)).toEqual([['暂无数据']]);
    expect(panel.querySelector('p')?.textContent).toBe('当前还没有可用的授权账号，请先完成授权后再继续绑定门锁。');
    expect(panel.querySelector('[role="alert"]')).toBeNull();
    expect(panel.textContent?.indexOf('正在加载...')).toBe(-1);
    expect(panel.textContent?.indexOf('加载失败')).toBe(-1);
  });

  it('设备授权加载中不提前显示空态原文或暂无数据', async () => {
    vendorPending = true;
    const panel = await openAuthFromToolbar();
    expect(tableRows(panel)).toEqual([['正在加载...']]);
    expect(panel.textContent?.indexOf('当前还没有可用的授权账号，请先完成授权后再继续绑定门锁。')).toBe(-1);
    expect(panel.textContent?.indexOf('暂无数据')).toBe(-1);
    expect(panel.textContent?.indexOf('加载失败')).toBe(-1);
  });

  it('设备授权查询尚未成功且不在加载中时不落到空表文案', async () => {
    auth.profileNull = true;
    const panel = await openAuthFromToolbar();
    expect(tableRows(panel)).toEqual([['正在加载...']]);
    expect(panel.textContent?.indexOf('当前还没有可用的授权账号，请先完成授权后再继续绑定门锁。')).toBe(-1);
    expect(panel.textContent?.indexOf('暂无数据')).toBe(-1);
    expect(panel.textContent?.indexOf('加载失败')).toBe(-1);
  });

  it('硬件配置从工具栏打开，标题用原文，电价默认不是 0.59 且保存不下发控制', async () => {
    const panel = await openConfigFromToolbar();
    expect(panel.getAttribute('aria-label')).toBe(HARDWARE_CONFIG_TITLE_TEXT);
    expect(panel.querySelector('h2')?.textContent).toBe(HARDWARE_CONFIG_TITLE_TEXT);
    expect(Array.from(panel.querySelectorAll('[data-qft-config-nav]')).map((el) => el.getAttribute('data-qft-config-nav')))
      .toEqual(['门锁配置', '电表配置', '水表配置', '操作记录']);
    expect(button(panel, '取消')).toBeInstanceOf(HTMLButtonElement);
    expect(button(panel, '保存当前配置')).toBeInstanceOf(HTMLButtonElement);

    await update(() => button(panel, '电表配置').click());
    const price = input(panel, '价格');
    expect(price.value).toBe('');
    expect(panel.textContent?.indexOf('0.59')).toBe(-1);
    const priceHint = Array.from(panel.querySelectorAll('p')).find((item) => item.textContent === '全局默认价格，如有特殊价格请去房间内单独设置');
    expect(priceHint).toBeInstanceOf(HTMLParagraphElement);

    const before = apiRequest.mock.calls.length;
    await update(() => button(panel, '保存当前配置').click());
    expect(noticeText(panel)).toBe('当前配置已保留在界面，保存接口与生效逻辑待采集，未下发控制指令。');
    expect(apiRequest.mock.calls.length).toBe(before);
    const paths = apiRequest.mock.calls.map(([path]) => String(path));
    expect(paths.some((path) => /\/commands|\/passwords|\/webhooks|\/utility-rules|\/devices|batch-bind/.test(path))).toBe(false);
  });

  it('操作记录重置同时清空开始日期、结束日期与提示', async () => {
    const panel = await openConfigFromToolbar();
    await update(() => button(panel, '操作记录').click());
    await update(() => button(panel, '搜索').click());
    expect(noticeText(panel)).toBe('操作记录筛选待采集');
    const start = input(panel, '操作日期开始');
    const end = input(panel, '操作日期结束');
    await update(() => setInputValue(start, '2026-01-01'));
    await update(() => setInputValue(end, '2026-01-31'));
    expect(start.value).toBe('2026-01-01');
    expect(end.value).toBe('2026-01-31');
    await update(() => button(panel, '重置').click());
    expect(input(panel, '操作日期开始').value).toBe('');
    expect(input(panel, '操作日期结束').value).toBe('');
    expect(panel.querySelector('[role="status"]')).toBeNull();
  });
});
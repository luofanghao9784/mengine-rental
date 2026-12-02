// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import IotPage from '@/app/iot/page';
import { QftRoomDetailModal } from '@/components/qft/qft-room-detail-modal';
import { IotBindDialog, csvCell, iotExportNotice, type IotDeviceRow, type IotSummary } from './iot-shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { apiRequest, auth, navigation } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  auth: { codes: [] as string[] },
  navigation: { query: '' },
}));

vi.mock('@/lib/api', () => ({ apiRequest }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: { companyId: '测试-勿用-公司', isSuperManager: false, authCodes: auth.codes },
    hasPermission: (code: string) => auth.codes.includes(code),
  }),
}));
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(navigation.query) }));

const summary: IotSummary = {
  total: 35, onlineTotal: 35, offlineTotal: 0, onTotal: 35, offTotal: 0,
  lowBatteryTotal: 0, lowSurplusTotal: 0, linkedTotal: 0, unlinkedTotal: 35,
};

const tabs = [
  ['门锁', 'SMART_LOCK', '离线'],
  ['电表', 'ELECTRICITY_METER', '断电'],
  ['冷水表', 'COLD_WATER_METER', '断水'],
  ['热水表', 'HOT_WATER_METER', '断水'],
  ['采集器', 'GATEWAY_COLLECTOR', '未关联'],
] as const;

function fakeRow(deviceType: string, index: number): IotDeviceRow {
  return {
    id: `测试-勿用-${deviceType}-${index}`,
    deviceType,
    brandNo: '测试-勿用-品牌编号',
    brandName: '测试-勿用 品牌',
    deviceSerialNo: `测试-勿用-序列号-${index}`,
    deviceName: `测试-勿用-设备-${index}`,
    storeName: '测试-勿用 门店',
    roomLabel: '测试-勿用 房间',
    roomId: '测试-勿用-房间',
    autoAuthorizeFlag: true,
    abnormalNotifyRoles: ['BUTLER'],
    businessType: 'WHOLE',
    onlineState: 1,
    relayState: 1,
    batteryPct: 85,
    lowBatteryFlag: false,
    payModel: 'PREPAID',
    unitPrice: '1.2300',
    surplusQuantity: '12.5000',
    unpaidQuantity: '3.2500',
    linkedDeviceCount: 0,
    butlerName: '测试-勿用 管家',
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

function queryFor(type: string) {
  const url = apiRequest.mock.calls.map(([path]) => String(path))
    .filter((path) => path.startsWith(`/api/v1/iot/unified/${type}?`)).at(-1);
  if (!url) throw new Error(`缺少 ${type} 统一列表查询`);
  return new URL(url, 'http://localhost').searchParams;
}

function input(container: ParentNode, label: string) {
  const found = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!found) throw new Error(`找不到输入框 ${label}`);
  return found;
}

function enterValue(field: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('智能硬件审核回归', () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;
  let removed: Set<string>;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient();
    removed = new Set();
    auth.codes = ['lease:housing:view', 'iot:device:manage'];
    navigation.query = '';
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string, options?: { method?: string }) => {
      const url = new URL(path, 'http://localhost');
      if (options?.method === 'DELETE') {
        removed.add(decodeURIComponent(url.pathname.split('/').at(-1) ?? ''));
        return { data: { unbound: true } };
      }
      if (url.pathname.endsWith('/records') && options?.method === 'POST') {
        return { data: { generatedBill: { billCode: '测试-勿用-账单' } } };
      }
      if (options?.method === 'POST' || options?.method === 'PATCH' || options?.method === 'PUT') {
        return { data: { id: '测试-勿用-本地记录' } };
      }
      if (url.pathname.endsWith('/brands')) {
        return { data: [{ brandNo: '测试-勿用-品牌编号', brandName: '测试-勿用 品牌' }] };
      }
      if (url.pathname.endsWith('/stores')) return { data: [] };
      if (url.pathname.endsWith('/vendor-accounts')) {
        return { data: [{ id: '测试-勿用-厂商', brandName: '测试-勿用 品牌', accountAlias: '测试-勿用 厂商账号' }] };
      }
      if (url.pathname.endsWith('/rooms')) {
        return { data: { items: [{
          id: '测试-勿用-房间', housingId: '测试-勿用-房源', storeId: '测试-勿用-门店', communityName: '测试-勿用 小区',
        }] } };
      }
      if (url.pathname.endsWith('/detail-modal')) {
        return { data: {
          modalTitle: '测试-勿用 房间',
          tabCounts: { meters: 0 },
          tenantIntent: {},
          roomInfo: {
            tenantContract: null,
            basic: {},
            tenant: {},
            billReminder: { nextRentCollectionDate: '—' },
            lease: null,
            remark: '—',
            internalRemark: '—',
          },
          rightRail: {
            media: { photos: [] },
            smartDevices: [{ deviceType: 'HOT_WATER_METER' }],
          },
        } };
      }
      if (url.pathname.endsWith('/records')) return { data: [] };
      if (url.pathname.endsWith('/notify-targets')) {
        return { data: { abnormalNotifyRoles: ['BUTLER'], recipients: [{
          role: 'BUTLER', memberId: '测试-勿用-管家编号', displayName: '测试-勿用 张三', phoneMasked: null,
        }] } };
      }
      if (url.pathname.endsWith('/passwords')) {
        return { data: [{
          id: '测试-勿用-密码记录', holderName: '测试-勿用 张三', passwordType: 1,
          validEndAt: '2027-01-01T00:00:00Z', status: 'ACTIVE',
        }] };
      }
      if (url.pathname.endsWith('/utility-rules')) {
        return { data: [{
          id: '测试-勿用-水电规则', utilityType: 'COLD_WATER_METER', scopeType: 'ROOM', scopeId: '测试-勿用-房间',
          accountMode: 'ROOM', basePrice: '4.5000', surchargePrice: '0.0000', billOverdueDays: 3,
          protectionStartHour: 18, protectionEndHour: 9, abnormalNotifyRoles: ['BUTLER'],
        }] };
      }
      if (url.pathname.includes('/unified/')) {
        const type = url.pathname.split('/').at(-1) ?? '';
        const page = Number(url.searchParams.get('page'));
        const pageSize = Number(url.searchParams.get('pageSize'));
        const rows = Array.from({ length: 35 }, (_, index) => fakeRow(type, index + 1))
          .filter((row) => !removed.has(row.id));
        const items = rows.slice((page - 1) * pageSize, page * pageSize);
        return { data: { items, summary, pagination: { page, pageSize, total: rows.length } } };
      }
      throw new Error(`未预期请求 ${path}`);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    host.remove();
  });

  async function render(element = <IotPage />) {
    await update(() => root.render(<QueryClientProvider client={client}>{element}</QueryClientProvider>));
  }

  it.each(tabs)('%s 的 35 台设备可翻页，切药丸和改每页条数回第一页', async (tab, type, pill) => {
    await render();
    if (type !== 'SMART_LOCK') await update(() => button(host, tab).click());
    expect(queryFor(type).get('pageSize')).toBe('20');
    expect(host.textContent).toContain('共 35 条');
    const next = host.querySelector<HTMLButtonElement>('button[aria-label="下一页"]');
    expect(next?.disabled).toBe(false);
    await update(() => next?.click());
    expect(queryFor(type).get('page')).toBe('2');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(15);
    expect(host.textContent).toContain('测试-勿用-序列号-35');

    const status = host.querySelector<HTMLButtonElement>(`[data-qft-pill="${pill}"]`);
    expect(status).toBeInstanceOf(HTMLButtonElement);
    await update(() => status?.click());
    expect(queryFor(type).get('page')).toBe('1');

    const nextAfterPill = host.querySelector<HTMLButtonElement>('button[aria-label="下一页"]');
    await update(() => nextAfterPill?.click());
    expect(queryFor(type).get('page')).toBe('2');
    const size = host.querySelector<HTMLButtonElement>('[aria-label="每页显示条数"]');
    await update(() => size?.click());
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent === '50条/页');
    expect(option).toBeInstanceOf(HTMLElement);
    await update(() => (option as HTMLElement).click());
    expect(queryFor(type).get('page')).toBe('1');
    expect(queryFor(type).get('pageSize')).toBe('50');
    expect(host.querySelectorAll('tbody tr')).toHaveLength(35);
  });

  it.each(tabs)('%s 行内确认解绑后发送 DELETE 并移除设备', async (tab, type) => {
    await render();
    if (type !== 'SMART_LOCK') await update(() => button(host, tab).click());
    await update(() => button(host.querySelector('tbody tr')!, '解绑').click());
    expect(apiRequest.mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(false);
    await update(() => button(host, '确认解绑').click());
    expect(apiRequest).toHaveBeenCalledWith(`/api/v1/iot/devices/测试-勿用-${type}-1`, { method: 'DELETE' });
    const serials = Array.from(host.querySelectorAll('tbody tr td')).map((cell) => cell.textContent);
    expect(serials).not.toContain('测试-勿用-序列号-1');
    expect(host.textContent).toContain('共 34 条');
  });

  it('房源列表房间详情的水电页签生成对应表计和房间链接', async () => {
    await render(<QftRoomDetailModal roomId="测试-勿用-房间" initialTab="meters" onClose={vi.fn()} />);
    const link = host.querySelector<HTMLAnchorElement>('a[href^="/iot?"]');
    expect(link?.textContent?.trim()).toBe('前往水电充值/抄表');
    expect(new URL(link!.href).searchParams.get('roomId')).toBe('测试-勿用-房间');
    expect(new URL(link!.href).searchParams.get('tab')).toBe('HOT_WATER_METER');
  });

  it('房间详情链接打开对应水表与充值抄表入口', async () => {
    navigation.query = 'tab=HOT_WATER_METER&roomId=测试-勿用-房间';
    await render();
    expect(queryFor('HOT_WATER_METER').get('roomId')).toBe('测试-勿用-房间');
    await update(() => button(host, '充值与抄表记录').click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/devices/测试-勿用-HOT_WATER_METER-1/records');
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(button(dialog, '远程抄表 · 未接入').disabled).toBe(true);
    await update(() => button(dialog, '充值').click());
    expect(button(dialog, '确认充值').disabled).toBe(true);
    await update(() => enterValue(input(dialog, '充值金额（元）'), '10'));
    await update(() => button(dialog, '确认充值').click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/devices/测试-勿用-HOT_WATER_METER-1/records', {
      method: 'POST',
      body: { eventType: 'RECHARGE', amountYuan: '10.00', quantityDelta: undefined, generateBill: true, remark: undefined },
    });
    expect(dialog.textContent).toContain('测试-勿用-账单');
  });

  it('保存门锁参数与通知角色，预览接收人并冻结本地密码', async () => {
    await render();
    const firstRow = host.querySelector('tbody tr')!;
    await update(() => button(firstRow, '详情').click());
    const dialog = host.querySelector('[role="dialog"]')!;
    await update(() => button(dialog, '通知接收人预览').click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/devices/测试-勿用-SMART_LOCK-1/notify-targets');
    expect(dialog.textContent).toContain('测试-勿用 张三');
    await update(() => button(dialog, '门锁密码').click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/devices/测试-勿用-SMART_LOCK-1/passwords');
    const before = apiRequest.mock.calls.length;
    await update(() => {
      button(dialog, '密码下发 · 未接入').click();
      button(dialog, '真实设备冻结 · 未接入').click();
    });
    expect(apiRequest.mock.calls).toHaveLength(before);
    await update(() => button(dialog, '冻结本地密码').click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/passwords/测试-勿用-密码记录/toggle-freeze', { method: 'POST' });

    await update(() => button(dialog, '参数设置').click());
    await update(() => enterValue(input(dialog, '设备名称'), '测试-勿用-修改后'));
    const role = Array.from(dialog.querySelectorAll('fieldset label')).find((label) => label.textContent?.includes('收房业务员'));
    expect(role).toBeInstanceOf(HTMLElement);
    await update(() => role?.querySelector('input')?.click());
    await update(() => button(dialog, '保存参数').click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/devices/测试-勿用-SMART_LOCK-1', {
      method: 'PATCH',
      body: { deviceName: '测试-勿用-修改后', autoAuthorizeFlag: true, abnormalNotifyRoles: ['BUTLER', 'IN_SALESMAN'] },
    });
  });

  it('水电规则按原配置范围保存', async () => {
    navigation.query = 'tab=COLD_WATER_METER';
    await render();
    await update(() => button(host, '水电规则').click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/utility-rules');
    const dialog = host.querySelector('[role="dialog"]')!;
    const toggle = Array.from(dialog.querySelectorAll('label')).find((label) => label.textContent?.includes('欠水费联动'));
    expect(toggle).toBeInstanceOf(HTMLElement);
    await update(() => toggle?.querySelector('input')?.click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/utility-rules', {
      method: 'PUT',
      body: expect.objectContaining({
        scopeType: 'ROOM', scopeId: '测试-勿用-房间', accountMode: 'ROOM', controlElectricOnWaterDebt: true,
      }),
    });
  });

  it('门锁搜索与地址筛选应用时返回第一页', async () => {
    await render();
    const next = host.querySelector<HTMLButtonElement>('button[aria-label="下一页"]');
    await update(() => next?.click());
    expect(queryFor('SMART_LOCK').get('page')).toBe('2');
    await update(() => enterValue(input(host, '座栋'), '测试-勿用-座栋'));
    await update(() => button(host, '搜索').click());
    expect(queryFor('SMART_LOCK').get('page')).toBe('1');
    expect(queryFor('SMART_LOCK').get('building')).toBe('测试-勿用-座栋');
  });

  it('没有房源权限时禁用详细地址筛选', async () => {
    auth.codes = ['smart_device_unified'];
    await render();
    for (const label of ['物业地址', '座栋', '单元']) expect(input(host, label).disabled).toBe(true);
    expect(host.querySelector('input[placeholder="搜索门锁编号/名称"]')).toBeInstanceOf(HTMLInputElement);
    await update(() => button(host, '电表').click());
    expect(input(host, '物业地址').disabled).toBe(true);
  });

  it('本地绑定留空名称时请求体省略设备名称', async () => {
    await render(<IotBindDialog open title="绑定门锁" deviceType="SMART_LOCK" onClose={vi.fn()} onBound={vi.fn()} />);
    for (const [label, option] of [['厂商账号', '测试-勿用 厂商账号'], ['房间', '测试-勿用 小区']]) {
      const select = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(select).toBeInstanceOf(HTMLButtonElement);
      await update(() => select?.click());
      const match = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((el) => el.textContent?.includes(option));
      expect(match).toBeInstanceOf(HTMLElement);
      await update(() => match?.click());
    }
    expect(input(host, '设备名称').placeholder).toBe('设备名称');
    await update(() => enterValue(input(host, '设备编号'), '测试-勿用-绑定留空'));
    await update(() => button(host, '确定').click());
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/iot/devices', {
      method: 'POST',
      body: {
        vendorAccountId: '测试-勿用-厂商',
        roomId: '测试-勿用-房间',
        housingId: '测试-勿用-房源',
        storeId: '测试-勿用-门店',
        deviceType: 'SMART_LOCK',
        deviceSerialNo: '测试-勿用-绑定留空',
        autoAuthorizeFlag: true,
      },
    });
  });

  it('CSV 转义公式前缀，并在结果超出上限时显示导出数量', () => {
    expect(['=', '+', '-', '@'].map((prefix) => csvCell(`${prefix}测试-勿用`)))
      .toEqual(["'=测试-勿用", "'+测试-勿用", "'-测试-勿用", "'@测试-勿用"]);
    expect(csvCell('测试-勿用,"字段"')).toBe('"测试-勿用,""字段"""');
    const items = Array.from({ length: 1000 }, (_, index) => fakeRow('SMART_LOCK', index));
    expect(iotExportNotice({ items, summary, pagination: { page: 1, pageSize: 1000, total: 1001 } }))
      .toBe('仅导出前 1000 条，共 1001 条。请缩小筛选范围后导出其余设备。');
  });
});

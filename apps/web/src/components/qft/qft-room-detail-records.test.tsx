// @vitest-environment jsdom

import React from 'react';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QftRoomDetailModal } from './qft-room-detail-modal';
import {
  QFT_AUDIT_ACTIONS,
  QFT_AUDIT_FILTER_LABELS,
  QFT_AUDIT_LOG_COLUMNS,
  QFT_CLEANING_COLUMNS,
  QFT_CLEANING_ENTRY_LABELS,
  QFT_COUPON_COLUMNS,
  QFT_COUPON_NO_TENANT_TEXT,
  QFT_METER_COLUMNS,
  QFT_METER_FOOTER_ITEMS,
  QFT_RECORDS_EMPTY_TEXT,
  QFT_REPAIR_COLUMNS,
  QFT_REPAIR_ENTRY_LABELS,
  QFT_VIEWING_COLUMNS,
  QFT_VIEWING_TIP,
  recordsPendingText,
} from './qft-room-detail-records';
import { QFT_ROOM_DETAIL_IMPLEMENTED, type QftRoomDetailTabKey } from './qft-room-detail-tabs';

const apiRequest = vi.hoisted(() => vi.fn());

const state = vi.hoisted(() => ({
  hasTenant: true,
  roomInfoMissing: false,
  tenantMissing: false,
  repairs: 0,
  cleanings: 0,
  coupons: 0,
  auditLogs: 0,
  viewings: 0,
  meters: 0,
  canManageWorkOrder: true,
}));

vi.mock('@/lib/api', () => ({ apiRequest }));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ hasPermission: () => state.canManageWorkOrder, profile: { displayName: '测试-勿用 管理员' } }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: {
      modalTitle: '示例小区A-1栋0101',
      roomId: '00000000-0000-4000-8000-000000000001',
      storeId: '00000000-0000-4000-8000-0000000000aa',
      businessType: 'WHOLE',
      leaseState: state.hasTenant ? 'LEASED' : 'VACANT',
      tenantIntent: {
        treatCheckOut: false,
        treatSublease: false,
        treatBarter: false,
        treatRenew: false,
      },
      roomInfo: state.roomInfoMissing
        ? undefined
        : {
            tenantContract: null,
            basic: {},
            tenant: state.tenantMissing
              ? undefined
              : {
                  tenantNature: state.hasTenant ? 'PERSONAL' : '-',
                  tenantName: state.hasTenant ? '张三' : '—',
                },
            billReminder: { nextRentCollectionDate: '—' },
            lease: null,
            remark: '—',
            internalRemark: '—',
          },
      tenantBills: [],
      billToolbarSummary: null,
      followUps: [],
      memos: [],
      depositBills: [],
      contracts: [],
      rightRail: {
        photoCount: 0,
        videoCount: 0,
        docCount: 0,
        earnestLabel: '未设置',
        pricingAmount: '0.00',
        checkoutLabel: '—',
        lockLabel: '未安装',
        coldWaterLabel: '未安装',
        hotWaterLabel: '未安装',
        landlordLabel: '未设置',
        media: { photos: [], videos: [], docs: [] },
        landlordInfo: { communityName: '示例小区A', doorNumber: '0101', houseCode: 'DEMO-01' },
        smartDevices: [{ deviceType: 'HOT_WATER_METER' }],
      },
      tabCounts: {
        repairs: state.repairs,
        cleanings: state.cleanings,
        coupons: state.coupons,
        audit_logs: state.auditLogs,
        viewings: state.viewings,
        meters: state.meters,
      },
      placeholderTabs: [],
    },
    isLoading: false,
    error: null,
  }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

let container: HTMLDivElement;
let root: Root;

function normalizeText(value: string | null | undefined) {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function resetState() {
  state.hasTenant = true;
  state.roomInfoMissing = false;
  state.tenantMissing = false;
  state.repairs = 0;
  state.cleanings = 0;
  state.coupons = 0;
  state.auditLogs = 0;
  state.viewings = 0;
  state.meters = 0;
  state.canManageWorkOrder = true;
}

function renderModal(initialTab: QftRoomDetailTabKey) {
  act(() => {
    root.render(
      <QftRoomDetailModal
        roomId="00000000-0000-4000-8000-000000000001"
        initialTab={initialTab}
        onClose={vi.fn()}
      />,
    );
  });
}

function columnLabels(tableKey: string) {
  const table = container.querySelector<HTMLTableElement>(`[data-qft-records-table="${tableKey}"]`);
  return Array.from(table?.querySelectorAll('th') ?? []).map((th) => (th.textContent ?? '').trim());
}

function paginationText(tableKey: string) {
  return normalizeText(container.querySelector(`[data-qft-pagination="${tableKey}"]`)?.textContent);
}

function emptyText(kind: 'empty' | 'no-tenant') {
  return container.querySelector(`[data-qft-empty="${kind}"]`)?.textContent?.trim();
}

function pendingText() {
  return container.querySelector('[data-qft-pending="true"]')?.textContent?.trim();
}

beforeEach(() => {
  resetState();
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('房间详情 · 维修记录', () => {
  it('列头顺序与 batch-B 第 5 节一致', () => {
    renderModal('repairs');
    expect(QFT_REPAIR_COLUMNS).toEqual([
      '维修编号',
      '报修时间',
      '登记人',
      '报修物品',
      '报修事件',
      '责任归属',
      '客户期望时间',
      '是否允许直接进门',
      '客户电话',
      '维修人',
      '派单人',
      '派单时间',
      '工单管家',
      '领取任务',
      '进展',
      '完成确认',
      '回访',
      '其他操作',
    ]);
    expect(columnLabels('repairs')).toEqual([...QFT_REPAIR_COLUMNS]);
  });

  it('空态为暂无数据，分页为第 1 页/共 0 条/前往/确认', () => {
    renderModal('repairs');
    expect(emptyText('empty')).toBe(QFT_RECORDS_EMPTY_TEXT);
    expect(emptyText('empty')).toBe('暂无数据');
    const pagination = paginationText('repairs');
    expect(pagination.match(/第 \d+ 页\/共 \d+ 条/)?.[0]).toBe('第 1 页/共 0 条');
    expect(pagination.includes('前往')).toBe(true);
    expect(pagination.includes('确认')).toBe(true);
  });

  it('空置维修入口接通补采表单，关闭不提交', () => {
    renderModal('repairs');
    expect(QFT_REPAIR_ENTRY_LABELS).toEqual(['空置维修']);
    const button = container.querySelector<HTMLButtonElement>('[data-qft-records-action="空置维修"]');
    expect(button?.textContent?.trim()).toBe('空置维修');
    expect(button?.disabled).toBe(false);
    expect(container.querySelector('[data-testid="vacant-repair-dialog"]')).toBeNull();
    act(() => button?.click());
    const dialog = container.querySelector('[data-testid="vacant-repair-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('h3')?.textContent?.trim()).toBe('空置维修');
    const close = [...(dialog?.querySelectorAll('button') ?? [])].find((item) => item.textContent?.trim() === '关闭');
    act(() => close?.click());
    expect(container.querySelector('[data-testid="vacant-repair-dialog"]')).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('无工单管理权限时房间详情不出现空置维修入口', () => {
    state.canManageWorkOrder = false;
    renderModal('repairs');
    expect(container.querySelector('[data-qft-records-action="空置维修"]')).toBeNull();
    expect(container.querySelector('[data-testid="vacant-repair-dialog"]')).toBeNull();
  });

  it('有计数但明细未采时只显示待采集计数，不编造维修行', () => {
    state.repairs = 2;
    renderModal('repairs');
    expect(pendingText()).toBe(recordsPendingText(2));
    expect(pendingText()).toBe('已采集到 2 条计数，明细字段待采集');
    expect(container.querySelector('[data-qft-empty]')).toBeNull();
  });
});

describe('房间详情 · 保洁记录', () => {
  it('列头顺序与 batch-B 第 5 节一致', () => {
    renderModal('cleanings');
    expect(QFT_CLEANING_COLUMNS).toEqual([
      '保洁编号',
      '登记时间',
      '登记人',
      '期望时间',
      '保洁类型',
      '保洁详情',
      '责任归属',
      '是否允许直接进门',
      '客户电话',
      '保洁人员',
      '派单人',
      '派单时间',
      '工单管家',
      '领取任务',
      '进展',
      '回访',
      '操作',
    ]);
    expect(columnLabels('cleanings')).toEqual([...QFT_CLEANING_COLUMNS]);
  });

  it('空态为暂无数据，登记保洁入口接通补采表单且关闭不提交', () => {
    renderModal('cleanings');
    expect(emptyText('empty')).toBe('暂无数据');
    expect(QFT_CLEANING_ENTRY_LABELS).toEqual(['登记保洁']);
    const button = container.querySelector<HTMLButtonElement>('[data-qft-records-action="登记保洁"]');
    expect(button?.textContent?.trim()).toBe('登记保洁');
    expect(button?.disabled).toBe(false);
    act(() => button?.click());
    const dialog = container.querySelector('[data-testid="cleaning-register-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('h3')?.textContent?.trim()).toBe('登记保洁');
    const close = [...(dialog?.querySelectorAll('button') ?? [])].find((item) => item.textContent?.trim() === '关闭');
    act(() => close?.click());
    expect(container.querySelector('[data-testid="cleaning-register-dialog"]')).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('无工单管理权限时房间详情不出现登记保洁入口', () => {
    state.canManageWorkOrder = false;
    renderModal('cleanings');
    expect(container.querySelector('[data-qft-records-action="登记保洁"]')).toBeNull();
    expect(container.querySelector('[data-testid="cleaning-register-dialog"]')).toBeNull();
  });

  it('有计数但明细未采时只显示待采集计数', () => {
    state.cleanings = 3;
    renderModal('cleanings');
    expect(pendingText()).toBe('已采集到 3 条计数，明细字段待采集');
  });
});

describe('房间详情 · 代金券', () => {
  it('列头顺序与 batch-B 第 5 节一致', () => {
    renderModal('coupons');
    expect(QFT_COUPON_COLUMNS).toEqual([
      '租客姓名',
      '名称',
      '有效期',
      '生效日期',
      '面值',
      '发放人',
      '发放时间',
      '备注',
      '审核',
      '状态',
      '其他操作',
    ]);
    expect(columnLabels('coupons')).toEqual([...QFT_COUPON_COLUMNS]);
  });

  it('无租客时逐字展示拦截原文，且不出现添加按钮', () => {
    state.hasTenant = false;
    renderModal('coupons');
    expect(emptyText('no-tenant')).toBe(QFT_COUPON_NO_TENANT_TEXT);
    expect(emptyText('no-tenant')).toBe('该房间没有租客，无法添加代金券！');
    expect(container.querySelector('[data-qft-records-panel="coupons"] [data-qft-records-action]')).toBeNull();
    const pagination = paginationText('coupons');
    expect(pagination.match(/第 \d+ 页\/共 \d+ 条/)?.[0]).toBe('第 1 页/共 0 条');
  });

  it('有租客但无记录时展示暂无数据，不编添加表单', () => {
    renderModal('coupons');
    expect(emptyText('empty')).toBe('暂无数据');
    expect(emptyText('no-tenant')).toBeUndefined();
    expect(container.textContent?.includes(QFT_COUPON_NO_TENANT_TEXT)).toBe(false);
    expect(container.querySelector('[data-qft-records-panel="coupons"] [data-qft-records-action]')).toBeNull();
  });

  it('有计数但明细未采时只显示待采集计数', () => {
    state.coupons = 2;
    renderModal('coupons');
    expect(pendingText()).toBe('已采集到 2 条计数，明细字段待采集');
  });

  it.each([
    { label: '缺少 roomInfo', prepare: () => { state.roomInfoMissing = true; } },
    { label: '缺少 tenant', prepare: () => { state.tenantMissing = true; } },
  ])('$label时打开代金券不崩溃，也不误判无租客', ({ prepare }) => {
    prepare();
    state.coupons = 1;
    renderModal('coupons');
    expect(columnLabels('coupons')).toEqual([...QFT_COUPON_COLUMNS]);
    expect(container.querySelector('[data-qft-empty="no-tenant"]')).toBeNull();
    expect(emptyText('no-tenant')).toBeUndefined();
    expect(container.textContent?.includes(QFT_COUPON_NO_TENANT_TEXT)).toBe(false);
    expect(pendingText()).toBe('已采集到 1 条计数，明细字段待采集');
  });
});

describe('房间详情 · 修改记录', () => {
  it('列头顺序与 batch-B 第 5 节一致，不编系统查看详情日志行', () => {
    renderModal('audit_logs');
    expect(QFT_AUDIT_LOG_COLUMNS).toEqual([
      '操作时间',
      '操作对象',
      '操作类型',
      '操作内容',
      '操作人',
      '操作设备',
    ]);
    expect(columnLabels('audit_logs')).toEqual([...QFT_AUDIT_LOG_COLUMNS]);
    expect(container.textContent).not.toContain('查看了房间详情');
    expect(container.querySelector('[data-qft-records-table="audit_logs"] tbody td')?.textContent?.trim()).toBe(
      '暂无数据',
    );
  });

  it('已采筛选为操作类型下拉与时间段至，搜索重置按钮待采集', () => {
    renderModal('audit_logs');
    const labels = Array.from(container.querySelectorAll('[data-qft-filter-label]')).map((el) =>
      el.getAttribute('data-qft-filter-label'),
    );
    expect(labels).toEqual([...QFT_AUDIT_FILTER_LABELS]);
    expect(labels).toEqual(['操作类型', '时间段']);

    const type = container.querySelector<HTMLSelectElement>('select[aria-label="操作类型"]');
    expect(type?.disabled).toBe(true);
    expect(normalizeText(container.querySelector('[data-qft-filter="时间段"]')?.textContent).includes('至')).toBe(
      true,
    );

    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-qft-records-action]'));
    expect(buttons.map((button) => button.textContent?.trim())).toEqual([...QFT_AUDIT_ACTIONS]);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['搜索', '重置']);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('title')).toBe('待采集');
      act(() => button.click());
    }
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('空态为暂无数据，有计数但无明细时只显示待采集计数', () => {
    renderModal('audit_logs');
    expect(emptyText('empty')).toBe('暂无数据');

    state.auditLogs = 5;
    renderModal('audit_logs');
    expect(pendingText()).toBe('已采集到 5 条计数，明细字段待采集');
    expect(container.querySelector('[data-qft-empty]')).toBeNull();
  });
});

describe('房间详情 · 带看记录', () => {
  it('列头顺序与 batch-B 第 5 节一致', () => {
    renderModal('viewings');
    expect(QFT_VIEWING_COLUMNS).toEqual([
      '业务员',
      '客户姓氏',
      '联系电话',
      '带看反馈',
      '跟进说明',
      '定位地址',
      '定位状态',
      '定位拍照',
      '数据来源',
      '带看时间',
    ]);
    expect(columnLabels('viewings')).toEqual([...QFT_VIEWING_COLUMNS]);
  });

  it('空态为暂无数据，功能说明逐字展示', () => {
    renderModal('viewings');
    expect(emptyText('empty')).toBe('暂无数据');
    const tip = normalizeText(container.querySelector('[data-qft-viewing-tip]')?.textContent);
    expect(tip).toBe(QFT_VIEWING_TIP);
    expect(tip).toBe(
      '功能说明：带看功能主要用于有的公司领导需要看每套房子在空置时累计被人看了多少次房，未成交原因是什么，对公司精细化管理非常有用，带看只能在手机APP端房间租客界面或储备客源的跟进界面进行添加。',
    );
  });

  it('当前空置带看分析按钮待采集，点击不发请求', () => {
    renderModal('viewings');
    const button = container.querySelector<HTMLButtonElement>(
      '[data-qft-records-action="当前空置带看分析"]',
    );
    expect(button?.textContent?.trim()).toBe('当前空置带看分析');
    expect(button?.disabled).toBe(true);
    expect(button?.getAttribute('title')).toBe('待采集');
    act(() => button?.click());
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('有计数但明细未采时只显示待采集计数', () => {
    state.viewings = 7;
    renderModal('viewings');
    expect(pendingText()).toBe('已采集到 7 条计数，明细字段待采集');
  });
});

describe('房间详情 · 水电记录', () => {
  it('列头顺序与 batch-B 第 5 节一致', () => {
    renderModal('meters');
    expect(QFT_METER_COLUMNS).toEqual([
      '创建时间',
      '应收时间',
      '性质',
      '收支项目',
      '缴费时间',
      '起数',
      '止数',
      '金额（元）',
      '经办人',
      '备注',
      '其他操作',
    ]);
    expect(columnLabels('meters')).toEqual([...QFT_METER_COLUMNS]);
  });

  it('空态为暂无数据，底栏逐字展示总预存/总支出/余额', () => {
    renderModal('meters');
    expect(emptyText('empty')).toBe('暂无数据');
    const footer = Array.from(container.querySelectorAll('[data-qft-meter-footer-item]')).map((el) =>
      (el.textContent ?? '').trim(),
    );
    expect(footer).toEqual([...QFT_METER_FOOTER_ITEMS]);
    expect(footer).toEqual(['总预存：0.00元', '总支出：0.00元', '余额：0元']);
  });

  it('保留前往水电充值/抄表的房间链接', () => {
    renderModal('meters');
    const link = container.querySelector<HTMLAnchorElement>('a[href^="/iot?"]');
    expect(link?.textContent?.trim()).toBe('前往水电充值/抄表');
    const url = new URL(link!.href);
    expect(url.searchParams.get('roomId')).toBe('00000000-0000-4000-8000-000000000001');
    expect(url.searchParams.get('tab')).toBe('HOT_WATER_METER');
  });

  it('有计数但明细未采时只显示待采集计数，不重算金额', () => {
    state.meters = 4;
    renderModal('meters');
    expect(pendingText()).toBe('已采集到 4 条计数，明细字段待采集');
    const footerItems = Array.from(container.querySelectorAll('[data-qft-meter-footer-item]')).map((el) =>
      (el.textContent ?? '').trim(),
    );
    expect(footerItems).toEqual(['总预存：0.00元', '总支出：0.00元', '余额：0元']);
    expect(footerItems.join('|')).toBe('总预存：0.00元|总支出：0.00元|余额：0元');
  });
});

describe('房间详情 · 记录类 tab 已实现清单', () => {
  it.each([
    'repairs',
    'cleanings',
    'coupons',
    'audit_logs',
    'viewings',
    'meters',
  ] as const)('%s 已加入 QFT_ROOM_DETAIL_IMPLEMENTED', (key) => {
    expect(QFT_ROOM_DETAIL_IMPLEMENTED.includes(key)).toBe(true);
  });

  it.each([
    { tab: 'repairs' as const, table: 'repairs' },
    { tab: 'cleanings' as const, table: 'cleanings' },
    { tab: 'audit_logs' as const, table: 'audit_logs' },
    { tab: 'viewings' as const, table: 'viewings' },
    { tab: 'meters' as const, table: 'meters' },
  ])('$tab 渲染已采列表而不是占位正文', ({ tab, table }) => {
    renderModal(tab);
    expect(container.querySelector(`[data-qft-records-table="${table}"]`)).not.toBeNull();
    expect(container.textContent).not.toContain('该页签字段与列表尚未完成采集对齐');
    expect(
      container.querySelector(`[data-qft-records-table="${table}"] tbody td`)?.textContent?.trim(),
    ).toBe('暂无数据');
  });
});

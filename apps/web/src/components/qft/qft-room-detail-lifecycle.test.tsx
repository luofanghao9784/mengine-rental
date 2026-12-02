// @vitest-environment jsdom

import React from 'react';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QftRoomDetailModal } from './qft-room-detail-modal';
import {
  QFT_CHECKOUT_EXCHANGE_COLUMNS,
  QFT_CHECKOUT_EXCHANGE_PENDING_ENTRIES,
  QFT_LIFECYCLE_EMPTY_TEXT,
  QFT_RENEWAL_COLUMNS,
  QFT_RENEWAL_PENDING_ENTRIES,
  QFT_SUBLEASE_COLUMNS,
  QFT_SUBLEASE_PENDING_ENTRIES,
  lifecyclePendingText,
} from './qft-room-detail-lifecycle';
import { QFT_ROOM_DETAIL_IMPLEMENTED, type QftRoomDetailTabKey } from './qft-room-detail-tabs';

const apiRequest = vi.hoisted(() => vi.fn());

const state = vi.hoisted(() => ({
  checkoutExchange: 0,
  sublease: 0,
  renewal: 0,
  roomInfoMissing: false,
}));

vi.mock('@/lib/api', () => ({ apiRequest }));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ hasPermission: () => true }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: {
      modalTitle: '示例小区A-1栋0101',
      roomId: '00000000-0000-4000-8000-000000000001',
      businessType: 'WHOLE',
      leaseState: 'VACANT',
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
            tenant: undefined,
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
        smartDevices: [],
      },
      tabCounts: {
        checkout_exchange: state.checkoutExchange,
        sublease: state.sublease,
        renewal: state.renewal,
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
  state.checkoutExchange = 0;
  state.sublease = 0;
  state.renewal = 0;
  state.roomInfoMissing = false;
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
  const table = container.querySelector<HTMLTableElement>(`[data-qft-lifecycle-table="${tableKey}"]`);
  return Array.from(table?.querySelectorAll('th') ?? []).map((th) => (th.textContent ?? '').trim());
}

function paginationText(tableKey: string) {
  return normalizeText(container.querySelector(`[data-qft-pagination="${tableKey}"]`)?.textContent);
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

describe('房间详情 · 退/换房记录', () => {
  it('列头顺序与 batch-B 第 5 节一致', () => {
    renderModal('checkout_exchange');
    expect(QFT_CHECKOUT_EXCHANGE_COLUMNS).toEqual([
      '退房性质',
      '退房类型',
      '退房时间',
      '姓名',
      '出房价格',
      '合同开始',
      '合同结束',
      '应退金额',
      '应扣金额',
      '实退金额',
      '违约盈利',
      '退房审批',
      '电子退房单',
      '历史应收',
      '代缴记录',
      '其他操作',
    ]);
    expect(columnLabels('checkout_exchange')).toEqual([...QFT_CHECKOUT_EXCHANGE_COLUMNS]);
  });

  it('无记录时逐字展示暂无数据，分页为第 1 页/共 0 条/前往/确认', () => {
    renderModal('checkout_exchange');
    expect(container.querySelector('[data-qft-empty="empty"]')?.textContent?.trim()).toBe(
      QFT_LIFECYCLE_EMPTY_TEXT,
    );
    expect(container.querySelector('[data-qft-empty="empty"]')?.textContent?.trim()).toBe('暂无数据');

    const pagination = paginationText('checkout_exchange');
    expect(pagination.match(/第 \d+ 页\/共 \d+ 条/)?.[0]).toBe('第 1 页/共 0 条');
    expect(pagination.includes('前往')).toBe(true);
    expect(pagination.includes('确认')).toBe(true);
  });

  it('有计数但无明细时只显示待采集计数，入口禁用且点击不发请求', () => {
    state.checkoutExchange = 2;
    renderModal('checkout_exchange');
    expect(container.querySelector('[data-qft-pending="true"]')?.textContent?.trim()).toBe(
      lifecyclePendingText(2),
    );
    expect(container.querySelector('[data-qft-pending="true"]')?.textContent?.trim()).toBe(
      '已采集到 2 条计数，明细字段待采集',
    );
    expect(container.querySelector('[data-qft-empty]')).toBeNull();

    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-qft-lifecycle-entry]'),
    );
    expect(buttons.map((button) => button.getAttribute('data-qft-lifecycle-entry'))).toEqual([
      ...QFT_CHECKOUT_EXCHANGE_PENDING_ENTRIES,
    ]);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['电子退房单', '历史应收']);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('title')).toBe('待采集');
      act(() => button.click());
    }
    expect(apiRequest).not.toHaveBeenCalled();
  });
});

describe('房间详情 · 转租记录', () => {
  it('列头顺序与 batch-B 第 5 节一致', () => {
    renderModal('sublease');
    expect(QFT_SUBLEASE_COLUMNS).toEqual([
      '转租时间',
      '转租类型',
      '转租性质',
      '原租客姓名',
      '原租金',
      '服务费',
      '经办人',
      '转租结算',
      '电子结算单',
      '历史应收',
      '其他操作',
    ]);
    expect(columnLabels('sublease')).toEqual([...QFT_SUBLEASE_COLUMNS]);
  });

  it('无记录时逐字展示暂无数据，分页为第 1 页/共 0 条/前往/确认', () => {
    renderModal('sublease');
    expect(container.querySelector('[data-qft-empty="empty"]')?.textContent?.trim()).toBe('暂无数据');
    const pagination = paginationText('sublease');
    expect(pagination.match(/第 \d+ 页\/共 \d+ 条/)?.[0]).toBe('第 1 页/共 0 条');
    expect(pagination.includes('前往')).toBe(true);
    expect(pagination.includes('确认')).toBe(true);
  });

  it('有计数但无明细时只显示待采集计数，入口禁用且点击不发请求', () => {
    state.sublease = 1;
    renderModal('sublease');
    expect(container.querySelector('[data-qft-pending="true"]')?.textContent?.trim()).toBe(
      '已采集到 1 条计数，明细字段待采集',
    );

    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-qft-lifecycle-entry]'),
    );
    expect(buttons.map((button) => button.getAttribute('data-qft-lifecycle-entry'))).toEqual([
      ...QFT_SUBLEASE_PENDING_ENTRIES,
    ]);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['电子结算单', '历史应收']);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      act(() => button.click());
    }
    expect(apiRequest).not.toHaveBeenCalled();
  });
});

describe('房间详情 · 续约记录', () => {
  it('列头顺序与 batch-B 第 5 节一致', () => {
    renderModal('renewal');
    expect(QFT_RENEWAL_COLUMNS).toEqual([
      '续约时间',
      '续前开始时间',
      '续后开始时间',
      '续后结束时间',
      '合同期限',
      '出房价格',
      '缴费方式',
      '历史应收',
      '登记人',
      '操作',
    ]);
    expect(columnLabels('renewal')).toEqual([...QFT_RENEWAL_COLUMNS]);
  });

  it('无记录时逐字展示暂无数据，分页为第 1 页/共 0 条/前往/确认', () => {
    renderModal('renewal');
    expect(container.querySelector('[data-qft-empty="empty"]')?.textContent?.trim()).toBe('暂无数据');
    const pagination = paginationText('renewal');
    expect(pagination.match(/第 \d+ 页\/共 \d+ 条/)?.[0]).toBe('第 1 页/共 0 条');
    expect(pagination.includes('前往')).toBe(true);
    expect(pagination.includes('确认')).toBe(true);
  });

  it('有计数但无明细时只显示待采集计数，历史应收入口禁用且点击不发请求', () => {
    state.renewal = 3;
    renderModal('renewal');
    expect(container.querySelector('[data-qft-pending="true"]')?.textContent?.trim()).toBe(
      '已采集到 3 条计数，明细字段待采集',
    );

    const buttons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-qft-lifecycle-entry]'),
    );
    expect(buttons.map((button) => button.getAttribute('data-qft-lifecycle-entry'))).toEqual([
      ...QFT_RENEWAL_PENDING_ENTRIES,
    ]);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['历史应收']);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      act(() => button.click());
    }
    expect(apiRequest).not.toHaveBeenCalled();
  });
});

describe('房间详情 · 生命周期 tab 已实现清单', () => {
  it('三个 key 均进入 QFT_ROOM_DETAIL_IMPLEMENTED', () => {
    expect(QFT_ROOM_DETAIL_IMPLEMENTED.includes('checkout_exchange')).toBe(true);
    expect(QFT_ROOM_DETAIL_IMPLEMENTED.includes('sublease')).toBe(true);
    expect(QFT_ROOM_DETAIL_IMPLEMENTED.includes('renewal')).toBe(true);
  });

  it.each([
    { tab: 'checkout_exchange' as const, label: '退/换房记录' },
    { tab: 'sublease' as const, label: '转租记录' },
    { tab: 'renewal' as const, label: '续约记录' },
  ])('roomInfo 未就绪时打开$label不崩溃', ({ tab }) => {
    state.roomInfoMissing = true;
    state.checkoutExchange = 1;
    state.sublease = 1;
    state.renewal = 1;
    renderModal(tab);
    expect(container.querySelector('[data-qft-lifecycle-table]')).not.toBeNull();
    expect(container.querySelector('[data-qft-pending="true"]')?.textContent?.trim()).toBe(
      '已采集到 1 条计数，明细字段待采集',
    );
  });
});

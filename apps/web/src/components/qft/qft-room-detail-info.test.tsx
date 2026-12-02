// @vitest-environment jsdom

import React from 'react';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QftRoomDetailModal } from './qft-room-detail-modal';
import { QFT_TENANT_INTENT_OPTIONS, resolveQftTenantIntent } from './qft-room-detail-intent';

const apiRequest = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({
  canChangeRoomState: true,
  tenantNature: 'PERSONAL' as string | undefined,
  intent: {
    treatCheckOut: false,
    treatSublease: false,
    treatBarter: false,
    treatRenew: false,
  },
}));

vi.mock('@/lib/api', () => ({ apiRequest }));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ hasPermission: () => state.canChangeRoomState }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: {
      modalTitle: '示例小区A-1栋0101',
      roomId: '00000000-0000-4000-8000-000000000001',
      businessType: 'WHOLE',
      leaseState: 'LEASED',
      tenantIntent: state.intent,
      roomInfo: {
        tenantContract: { id: 'ctr-1', contractStatus: 'ACTIVE' },
        basic: {},
        tenant: {
          tenantNature: state.tenantNature ?? '',
          tenantName: '张三',
        },
        billReminder: { nextRentCollectionDate: '2026-12-01' },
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
      tabCounts: {},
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

function resetState() {
  state.canChangeRoomState = true;
  state.tenantNature = 'PERSONAL';
  state.intent = {
    treatCheckOut: false,
    treatSublease: false,
    treatBarter: false,
    treatRenew: false,
  };
}

function renderModal(initialTab: 'info' | 'tenant_bills' = 'info') {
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

describe('全房通房间信息骨架', () => {
  it('展示租客性质为个人，不出现租客性别', () => {
    renderModal();
    const text = container.textContent ?? '';
    expect(text).toContain('租客性质：个人');
    expect(text).not.toContain('租客性别');
  });

  it('无性质字段时显示 -', () => {
    state.tenantNature = undefined;
    renderModal();
    expect(container.textContent).toContain('租客性质：-');
  });

  it('租客意向四个选项文本精确，多标记时只选中第一个', () => {
    state.intent = {
      treatCheckOut: true,
      treatSublease: true,
      treatBarter: true,
      treatRenew: true,
    };
    renderModal();
    const options = Array.from(container.querySelectorAll('[data-intent-option]')).map((el) =>
      (el.textContent ?? '').trim(),
    );
    expect(options).toEqual(['待退', '待转', '待换', '待续']);
    const selected = Array.from(container.querySelectorAll('[data-selected="true"]')).map((el) =>
      (el.textContent ?? '').trim(),
    );
    expect(selected).toEqual(['待退']);
    expect(resolveQftTenantIntent(state.intent)).toBe('treatCheckOut');
    expect(QFT_TENANT_INTENT_OPTIONS.map((o) => o.label)).toEqual(['待退', '待转', '待换', '待续']);
  });

  it('四个标记都未置位时不选中任何意向', () => {
    renderModal();
    const selected = container.querySelectorAll('[data-selected="true"]');
    expect(selected.length).toBe(0);
    expect(resolveQftTenantIntent(state.intent)).toBeNull();
  });

  it('有房态变更权限时意向仍只读，点选不发请求', () => {
    state.canChangeRoomState = true;
    state.intent = { ...state.intent, treatCheckOut: true };
    renderModal();
    const group = container.querySelector('[role="radiogroup"][aria-label="租客意向"]');
    expect(group?.getAttribute('data-intent-editable')).toBe('true');
    const buttons = Array.from(group?.querySelectorAll('button') ?? []);
    expect(buttons.length).toBe(4);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('title')).toBe('待接入');
      act(() => button.click());
    }
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('无房态变更权限时只读展示且不发请求', () => {
    state.canChangeRoomState = false;
    state.intent = { ...state.intent, treatSublease: true };
    renderModal();
    const group = container.querySelector('[role="radiogroup"][aria-label="租客意向"]');
    expect(group?.getAttribute('data-intent-editable')).toBe('false');
    expect(group?.querySelectorAll('button').length).toBe(0);
    const options = Array.from(group?.querySelectorAll('[data-intent-option]') ?? []);
    expect(options.length).toBe(4);
    for (const option of options) {
      act(() => option.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    }
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('租客账单底栏按钮精确为批量收款/批量作废/打印清单且均为待接入', () => {
    renderModal('tenant_bills');
    const bottom = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[data-bill-toolbar-action]'),
    );
    expect(bottom.map((el) => (el.textContent ?? '').trim())).toEqual(['批量收款', '批量作废', '打印清单']);
    for (const button of bottom) {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('title')).toBe('待接入');
    }
    const top = Array.from(container.querySelectorAll('[data-bill-toolbar-top-action]'));
    expect(top.map((el) => (el.textContent ?? '').trim())).toEqual(['全部展开', '重新生成', '添加账单']);
  });
});
// @vitest-environment jsdom

import type { ReactElement } from 'react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTH_CODES } from '@mengine/contracts';
import { RoomDetailModal, type RoomModalSummary } from './room-detail-modal';

const profileState = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
const permissions = vi.hoisted(() => ({ canWriteHousing: true }));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: unknown }) =>
    createElement('a', { href }, children as never),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: async () => undefined }),
  useQuery: (options: { queryKey?: unknown[] }) => {
    if (options.queryKey?.[0] === 'room-profile') {
      return { data: profileState.current, isLoading: false, error: null, refetch: async () => undefined };
    }
    return { data: undefined, isLoading: false, error: null, refetch: async () => undefined };
  },
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    hasPermission: (code: string) => code === AUTH_CODES.LEASE_HOUSING_WRITE ? permissions.canWriteHousing : true,
    profile: null,
  }),
}));

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(async () => ({ success: true, data: [] })),
}));

vi.mock('@/components/room-media-section', () => ({
  RoomMediaSection: () => createElement('div', { 'data-testid': 'room-media-section' }, '媒体'),
}));

const room: RoomModalSummary = {
  id: '00000000-0000-4000-8000-000000000001',
  housingId: '00000000-0000-4000-8000-000000000002',
  storeId: '00000000-0000-4000-8000-000000000003',
  storeName: '测试-勿用 门店A',
  communityName: '测试-勿用 小区A',
  doorNumber: '1-101',
  businessType: 'WHOLE',
  houseCode: 'WH-0001',
  roomNumber: '101',
  leaseState: 'LEASED',
  isDirty: false,
  isConfiguring: false,
  isFrozen: false,
  treatCheckOut: false,
  treatSublease: false,
  treatBarter: false,
  pricingAmount: '2800.00',
  ownerFloorPrice: '2200.00',
  activeTenantNameMasked: null,
  activeTenantPhoneMasked: null,
  vacantDays: 0,
  availableActions: [],
  _fieldPermissions: {},
  version: 1,
};

function profileWithWorkOrders(collectCost: string, partsCost: string) {
  return {
    availableTabs: ['BASIC', 'REPAIR'],
    room: {
      ...room,
      communityId: '00000000-0000-4000-8000-000000000004',
      address: null,
      building: null,
      unitName: null,
      huxing: '1室1厅',
      insideAreaSqm: null,
      orientation: null,
      floorNumber: null,
      roomTypeName: null,
      hasPrivateBath: false,
      hasBalcony: false,
      hasAirConditioner: true,
      houseTags: [],
      lowPriceAmount: null,
      salesmanMemberId: null,
      salesmanName: null,
      helperMemberId: null,
      helperName: null,
      butlerMemberId: null,
      butlerName: null,
      roomButlerMemberId: null,
      roomButlerName: null,
      housingSalesmanMemberId: null,
      housingSalesmanName: null,
      housingHelperMemberId: null,
      housingHelperName: null,
      activeHelperMemberId: null,
      activeHelperName: null,
    },
    landlordInfo: {
      housingId: room.housingId,
      houseCode: room.houseCode,
      communityName: '测试-勿用 小区A',
      doorNumber: room.doorNumber,
      huxing: '1室1厅',
      totalAreaSqm: null,
      ownerFloorPrice: null,
      landlordContract: null,
    },
    media: { photos: [], videos: [], docs: [] },
    smartDevices: [],
    hardwareFlags: {
      hasLock: false,
      hasElectricity: false,
      hasColdWater: false,
      hasHotWater: false,
      hasActiveDeposit: false,
    },
    tenantBills: [],
    otherPlans: [],
    financeFlows: [],
    arrearsBills: [],
    depositBills: [],
    contracts: [],
    checkoutExchangeRecords: [],
    subleaseRecords: [],
    renewalRecords: [],
    followUps: [],
    memos: [],
    repairOrders: [
      {
        id: '00000000-0000-4000-8000-000000000010',
        orderNo: 'GD-WX-000001',
        source: 'PC',
        description: '测试-勿用 维修记录',
        orderStatus: 'SUBMITTED',
        collectCost,
        partsCost,
        assigneeName: null,
        createdAt: '2026-11-20',
      },
    ],
    cleaningOrders: [
      {
        id: '00000000-0000-4000-8000-000000000011',
        orderNo: 'GD-BJ-000001',
        kind: 'CLEANING',
        source: 'PC',
        description: '测试-勿用 保洁记录',
        orderStatus: 'SUBMITTED',
        collectCost,
        assigneeName: null,
        createdAt: '2026-11-20',
      },
    ],
    coupons: [],
    auditLogs: [],
    viewings: [],
    meterRecords: [],
    deliveryAssets: [],
    patrols: [],
  };
}

function render(node: ReactElement) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return { host, root };
}

function noop() {
  return undefined;
}

function modal(initialTab: 'repairs' | 'cleanings' | 'follow_ups' | 'memos') {
  return createElement(RoomDetailModal, {
    key: initialTab,
    room,
    companyId: '00000000-0000-4000-8000-000000000005',
    initialTab,
    canWrite: false,
    canStateChange: false,
    onClose: noop,
    onRunRoomAction: noop,
    onToggleFlag: async () => undefined,
    onOpenDelivery: noop,
    onRequestDeleteRoom: noop,
    onRemoteDeviceCmd: async () => undefined,
    onProfileChanged: async () => undefined,
  });
}

function amountCellsOf(host: HTMLElement): string[] {
  return [...host.querySelectorAll('tbody tr td')]
    .map((cell) => cell.textContent?.trim() ?? '')
    .filter((value) => value.includes('*') || value.startsWith('¥'));
}

describe('房间详情弹窗的工单金额', () => {
  let root: Root | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('无金额权限时维修记录显示 *** 掩码，不显示明文金额', () => {
    profileState.current = profileWithWorkOrders('***', '***');
    const view = render(modal('repairs'));
    root = view.root;
    const text = view.host.textContent ?? '';
    expect(text).toMatch(/测试-勿用 维修记录/);
    expect(amountCellsOf(view.host)).toEqual(['*** / ***']);
    expect(text.includes('¥200.00')).toBe(false);
    expect(text.includes('¥80.00')).toBe(false);
  });

  it('无金额权限时保洁记录显示 *** 掩码，不显示明文金额', () => {
    profileState.current = profileWithWorkOrders('***', '***');
    const view = render(modal('cleanings'));
    root = view.root;
    const text = view.host.textContent ?? '';
    expect(text).toMatch(/测试-勿用 保洁记录/);
    expect(amountCellsOf(view.host)).toEqual(['***']);
    expect(text.includes('¥60.00')).toBe(false);
  });

  it('有金额权限时维修记录显示服务端返回的明文金额', () => {
    profileState.current = profileWithWorkOrders('200.00', '80.00');
    const view = render(modal('repairs'));
    root = view.root;
    expect(amountCellsOf(view.host)).toEqual(['¥200.00 / ¥80.00']);
    expect((view.host.textContent ?? '').includes('***')).toBe(false);
  });

  it('有金额权限时保洁记录显示服务端返回的明文金额', () => {
    profileState.current = profileWithWorkOrders('60.00', '0.00');
    const view = render(modal('cleanings'));
    root = view.root;
    expect(amountCellsOf(view.host)).toEqual(['¥60.00']);
    expect((view.host.textContent ?? '').includes('***')).toBe(false);
  });
});

describe('旧版房间详情的跟进和备忘权限', () => {
  let root: Root | undefined;

  afterEach(() => {
    act(() => root?.unmount());
    document.body.innerHTML = '';
    permissions.canWriteHousing = true;
  });

  it.each([false, true])('房源写权限为 %s 时，新增、完成和删除按钮按权限启禁', (canWriteHousing) => {
    permissions.canWriteHousing = canWriteHousing;
    profileState.current = {
      ...profileWithWorkOrders('0.00', '0.00'),
      availableTabs: ['BASIC', 'FOLLOW_UP', 'MEMO'],
      followUps: [{
        id: 'follow-test',
        followType: 'GENERAL',
        content: '测试-勿用 跟进',
        authorName: '测试-勿用 员工',
        createdAt: '2026-11-20',
      }],
      memos: [{
        id: 'memo-test',
        title: '测试-勿用 备忘',
        priority: 'NORMAL',
        remindAt: '2026-11-20',
        creatorName: '测试-勿用 员工',
        isCompleted: false,
      }],
    };
    const view = render(modal('follow_ups'));
    root = view.root;
    expect(view.host.textContent).toContain('测试-勿用 跟进');
    expect(view.host.querySelector<HTMLButtonElement>('button[aria-label="删除跟进记录"]')?.disabled).toBe(!canWriteHousing);
    expect(view.host.querySelector<HTMLTextAreaElement>('textarea[placeholder^="输入跟进内容"]')?.disabled).toBe(!canWriteHousing);

    act(() => root?.render(modal('memos')));

    expect(view.host.textContent).toContain('测试-勿用 备忘');
    for (const label of ['标记完成 测试-勿用 备忘', '删除备忘 测试-勿用 备忘']) {
      expect(view.host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.disabled).toBe(!canWriteHousing);
    }
    expect(view.host.querySelector<HTMLInputElement>('input[placeholder^="提醒事项标题"]')?.disabled).toBe(!canWriteHousing);
  });
});

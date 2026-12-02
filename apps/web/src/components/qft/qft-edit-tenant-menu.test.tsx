// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AUTH_CODES } from '@mengine/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RegisterTenantModalProps } from '@/components/property/register-tenant-modal';
import { QftRoomDetailModal } from './qft-room-detail-modal';
import type { QftRoomDetailModalData } from './qft-room-detail-types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { apiRequest, hasPermission } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  hasPermission: vi.fn<(code: string) => boolean>(),
}));
vi.mock('@/lib/api', () => ({ apiRequest }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ hasPermission }),
}));
vi.mock('@/components/property/register-tenant-modal', () => ({
  RegisterTenantModal: ({ open, mode, contractId, onClose, onSuccess }: RegisterTenantModalProps) => (
    open && (
      <div role="dialog" aria-label="测试-勿用 租客表单" data-mode={mode} data-contract-id={contractId}>
        <button type="button" onClick={() => onSuccess('测试-勿用 保存成功')}>保存</button>
        <button type="button" onClick={onClose}>取消</button>
      </div>
    )
  ),
}));

const roomId = '00000000-0000-4000-8000-000000000001';
const contractId = '00000000-0000-4000-8000-000000000002';
const queryKey = ['qft-room-detail-modal', roomId];
const detail: QftRoomDetailModalData = {
  modalTitle: '测试-勿用 房间',
  roomId,
  storeId: '测试-勿用-门店',
  businessType: 'WHOLE',
  leaseState: 'LEASED',
  tenantIntent: { treatCheckOut: false, treatSublease: false, treatBarter: false, treatRenew: false },
  roomInfo: {
    tenantContract: { id: contractId, contractStatus: 'ACTIVE' },
    basic: {},
    tenant: { tenantName: '测试-勿用 租客' },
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
    pricingAmount: '',
    checkoutLabel: '—',
    lockLabel: '未安装',
    coldWaterLabel: '未安装',
    hotWaterLabel: '未安装',
    landlordLabel: '未设置',
    media: { photos: [], videos: [], docs: [] },
    landlordInfo: { communityName: '测试-勿用 小区', doorNumber: '101', houseCode: 'TEST-01' },
    smartDevices: [],
  },
  tabCounts: {},
  placeholderTabs: [],
};

describe('测试-勿用：房间信息编辑租客入口', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  const onRoomClose = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    hasPermission.mockImplementation((code) => code === AUTH_CODES.WHOLE_TENANT_UPDATE);
    queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    queryClient.clear();
    container.remove();
  });

  function renderModal(data = detail) {
    queryClient.setQueryData(queryKey, data);
    act(() => root.render(
      <QueryClientProvider client={queryClient}>
        <QftRoomDetailModal roomId={roomId} onClose={onRoomClose} />
      </QueryClientProvider>,
    ));
  }

  function findButton(label: string) {
    return Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === label);
  }

  function click(label: string) {
    const button = findButton(label);
    if (!button) throw new Error(`找不到按钮：${label}`);
    act(() => button.click());
  }

  function tenantForm() {
    return container.querySelector('[role="dialog"][aria-label="测试-勿用 租客表单"]');
  }

  it.each([
    ['WHOLE', AUTH_CODES.WHOLE_TENANT_UPDATE],
    ['WHOLE', AUTH_CODES.WHOLE_HOUSING_TENANT_UPDATE],
    ['JOINT', AUTH_CODES.JOINT_TENANT_UPDATE],
    ['JOINT', AUTH_CODES.JOINT_HOUSING_TENANT_UPDATE],
    ['CENTRALIZED', AUTH_CODES.FOCUS_TENANT_UPDATE],
    ['CENTRALIZED', AUTH_CODES.FOCUS_HOUSING_TENANT_UPDATE],
  ])('有当前租客和 %s 对应权限 %s 时显示可用按钮', (businessType, authCode) => {
    hasPermission.mockImplementation((code) => code === authCode);
    renderModal({ ...detail, businessType });
    expect(findButton('编辑租客')?.disabled).toBe(false);
  });

  it('空置房有修改权限也不显示按钮', () => {
    renderModal({
      ...detail,
      leaseState: 'VACANT',
      roomInfo: { ...detail.roomInfo, tenantContract: null, tenant: { tenantName: '—' } },
    });
    expect(findButton('编辑租客')).toBeUndefined();
  });

  it('有租客但只有其他业务类型的租客修改权限时不显示按钮', () => {
    hasPermission.mockImplementation((code) => code === AUTH_CODES.JOINT_TENANT_UPDATE);
    renderModal();
    expect(findButton('编辑租客')).toBeUndefined();
  });

  it('终态合同返回 tenantContract 为 null，仍显示历史租客姓名时也没有编辑按钮', () => {
    renderModal({ ...detail, roomInfo: { ...detail.roomInfo, tenantContract: null } });
    expect(container.textContent).toContain('测试-勿用 租客');
    expect(findButton('编辑租客')).toBeUndefined();
  });

  it('点菜单外或按 Escape 收起菜单，房间详情保持打开', () => {
    renderModal();
    click('编辑租客');
    expect(findButton('编辑租客')?.getAttribute('aria-expanded')).toBe('true');
    expect(findButton('修改租客')).toBeDefined();
    expect(findButton('完善租客')).toBeDefined();

    act(() => container.querySelector('h3')?.click());
    expect(findButton('编辑租客')?.getAttribute('aria-expanded')).toBe('false');
    expect(findButton('修改租客')).toBeUndefined();

    click('编辑租客');
    act(() => findButton('完善租客')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(findButton('编辑租客')?.getAttribute('aria-expanded')).toBe('false');
    expect(findButton('完善租客')).toBeUndefined();
    expect(onRoomClose).not.toHaveBeenCalled();
  });

  it.each([
    ['修改租客', 'edit'],
    ['完善租客', 'perfect'],
  ])('点「%s」以 %s 模式打开当前租客合同', (label, mode) => {
    renderModal();
    click('编辑租客');
    click(label);
    expect(findButton('编辑租客')?.getAttribute('aria-expanded')).toBe('false');
    expect(tenantForm()?.getAttribute('data-mode')).toBe(mode);
    expect(tenantForm()?.getAttribute('data-contract-id')).toBe(contractId);
  });

  it('保存成功关闭租客弹窗，失效详情查询并显示更新后的租客姓名', async () => {
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
    const updatedName = '测试-勿用 更新后租客';
    apiRequest.mockResolvedValue({
      data: { ...detail, roomInfo: { ...detail.roomInfo, tenant: { tenantName: updatedName } } },
    });
    renderModal();
    expect(container.textContent).toContain('测试-勿用 租客');
    click('编辑租客');
    click('修改租客');

    click('保存');
    expect(tenantForm()).toBeNull();
    expect(onRoomClose).not.toHaveBeenCalled();
    expect(invalidateQueries).toHaveBeenCalledExactlyOnceWith({ queryKey });
    await act(async () => {
      await invalidateQueries.mock.results[0]?.value;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(`/api/v1/qft-replica/rooms/${roomId}/detail-modal`);
    expect(container.textContent).toContain(updatedName);
  });

  it('租客弹窗执行关闭回调时只关闭表单，不刷新详情', () => {
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
    renderModal();
    click('编辑租客');
    click('完善租客');
    click('取消');
    expect(tenantForm()).toBeNull();
    expect(onRoomClose).not.toHaveBeenCalled();
    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});

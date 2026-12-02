// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const roomQueries = vi.hoisted(() => ({
  rooms: [] as unknown[],
  feeSubjects: [] as unknown[],
  invalidateQueries: vi.fn(async () => undefined),
}));

vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: {
      companyId: 'company-a',
      memberId: 'member-1',
      displayName: '测试-勿用',
    },
    hasPermission: () => true,
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/renting/shared-house',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
}));

vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({ data: [] }),
}));

vi.mock('@/components/qft/qft-room-detail-provider', () => ({
  useQftRoomDetail: () => ({
    openRoomDetailById: vi.fn(),
    closeRoomDetail: vi.fn(),
    isOpen: false,
    activeRoomId: null,
  }),
}));

vi.mock('@tanstack/react-query', () => {
  const emptyQuery = {
    data: undefined,
    refetch: async () => undefined,
    isLoading: false,
    isFetching: false,
  };
  return {
    useQueryClient: () => ({ invalidateQueries: roomQueries.invalidateQueries }),
    useQuery: (options: { queryKey?: unknown[] }) => {
      const key = options.queryKey?.[0];
      if (key === 'room-stats') {
        // 部分响应：只有套数和总间数，没有 pillCounts。
        return { ...emptyQuery, data: { totalSuites: 4, totalRooms: 9 } };
      }
      if (key === 'rooms') {
        return { ...emptyQuery, data: { items: roomQueries.rooms, total: roomQueries.rooms.length } };
      }
      if (key === 'fee-subjects') {
        return { ...emptyQuery, data: roomQueries.feeSubjects };
      }
      if (key === 'views') {
        return { ...emptyQuery, data: [] };
      }
      return emptyQuery;
    },
    useMutation: () => ({
      mutate: vi.fn(),
      mutateAsync: vi.fn(async () => undefined),
      isPending: false,
    }),
  };
});

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(async () => ({ data: undefined })),
  getAuthSessionEpoch: () => 0,
  isStoredAuthSessionCurrent: () => true,
}));

import ExclusiveHouseRentPage from '@/app/renting/exclusive-house/page';
import SharedHouseRentPage from '@/app/renting/shared-house/page';
import { apiRequest } from '@/lib/api';
import { PropertyContent } from './property-rent-list-inner';

describe('租赁列表页面对部分统计响应的容错（9.6 复审 #3）', () => {
  it('stats 只有 totalSuites/totalRooms、缺少 pillCounts 时整页仍可渲染', () => {
    const html = renderToStaticMarkup(<PropertyContent />);
    // 页面主体与合租底栏都能显示，而不是因 pillCounts 缺失抛 TypeError 白屏。
    expect(html).toContain('共4套|合计9间');
    expect(html).toContain('未租—间');
    expect(html).toContain('已租—间');
    // 药丸仍渲染，但没有可读计数时不显示虚假的 0。
    expect(html).toContain('全部');
    expect(html).toContain('可租');
    expect(html).toContain('已定');
    expect(html).toContain('冻结');
  });
});

describe('整租管理的租客扫码登记弹窗（#207）', () => {
  it('每次打开都以当前时刻加 24 小时，图内显示到分钟；说明原地展开，保存图片不发请求', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['Date'] });
    const openWindow = vi.spyOn(window, 'open').mockImplementation(() => null);
    const fetchRequest = vi.spyOn(globalThis, 'fetch');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<ExclusiveHouseRentPage />));
      vi.mocked(apiRequest).mockClear();
      const openButton = host.querySelector<HTMLButtonElement>('button[aria-label="租客扫码登记"]')!;
      const findDialog = () => host.querySelector('[role="dialog"][aria-label="租客扫码登记"]');
      vi.setSystemTime(new Date(2032, 11, 31, 23, 58, 47));
      await act(async () => openButton.click());

      const dialog = findDialog()!;
      const figure = dialog.querySelector('[aria-label="租客登记二维码"]')!.closest('figure')!;
      const caption = figure.querySelector('figcaption');
      expect(caption?.textContent).toContain('二维码失效时间');
      expect(caption?.querySelector('time')?.textContent).toBe('2033-01-01 23:58');
      expect(caption?.querySelector('time')?.dateTime).toBe(new Date(2033, 0, 1, 23, 58, 47).toISOString());

      const buttons = Array.from(dialog.querySelectorAll('button'));
      const detailsButton = buttons.find((button) => button.textContent === '点击查看详细功能说明')!;
      const saveButton = buttons.find((button) => button.textContent === '保存图片')!;
      expect(detailsButton.getAttribute('aria-expanded')).toBe('false');
      expect(dialog.querySelector('ol')).toBeNull();
      const pageUrl = window.location.href;
      vi.setSystemTime(new Date(2033, 0, 1, 0, 1, 8));
      await act(async () => detailsButton.click());
      expect(detailsButton.getAttribute('aria-expanded')).toBe('true');
      expect(Array.from(dialog.querySelectorAll('ol li'), (item) => item.textContent)).toEqual([
        '租客扫描二维码录入自己姓名证件银行卡等相关信息',
        '业务员在登记租客时输入租客姓名2个字，自动带出租客录入的所有信息',
      ]);
      expect(caption?.querySelector('time')?.textContent).toBe('2033-01-01 23:58');
      expect(window.location.href).toBe(pageUrl);
      expect(openWindow).not.toHaveBeenCalled();
      await act(async () => detailsButton.click());
      expect(dialog.querySelector('ol')).toBeNull();
      await act(async () => saveButton.click());
      expect(dialog.querySelector('[role="status"]')?.textContent).toBe('待采集：保存图片接口尚未采集，本次不发请求');
      expect(apiRequest).not.toHaveBeenCalled();
      expect(fetchRequest).not.toHaveBeenCalled();
      expect(openWindow).not.toHaveBeenCalled();

      const closeButton = dialog.querySelector<HTMLButtonElement>('button[aria-label="关闭租客扫码登记"]')!;
      await act(async () => closeButton.click());
      expect(findDialog()).toBeNull();
      await act(async () => openButton.click());
      expect(findDialog()?.querySelector('figcaption time')?.textContent).toBe('2033-01-02 00:01');
      expect(findDialog()?.querySelector('[role="status"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      openWindow.mockRestore();
      fetchRequest.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('房源页添加欠费（#258）', () => {
  it.each([
    { name: '整租列表', Page: ExclusiveHouseRentPage, businessType: 'WHOLE', grid: false },
    { name: '合租房态卡', Page: SharedHouseRentPage, businessType: 'JOINT', grid: true },
  ])('$name 只提交房间等账单信息，由服务端确定合同', async ({ Page, businessType, grid }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2032-10-27T08:00:00Z'));
    const room = {
      id: '测试-勿用-房间',
      housingId: '测试-勿用-房源',
      storeId: '测试-勿用-门店',
      businessType,
      houseCode: '测试-勿用-房源编号',
      roomNumber: '测试-勿用-房间号',
      leaseState: 'LEASED',
      pricingAmount: '1200.00',
      activeTenantNameMasked: '测试-勿用-租客',
      activeContractId: '测试-勿用-前端合同',
      availableActions: [],
      _fieldPermissions: {},
    };
    const subject = { id: '测试-勿用-其他费用', groupCode: '122', subjectCode: 'other_misc' };
    roomQueries.rooms = [room];
    roomQueries.feeSubjects = [subject];
    roomQueries.invalidateQueries.mockClear();
    vi.mocked(apiRequest).mockClear();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Page />));
      if (grid) {
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="房态图"]')!.click());
      }
      const more = host.querySelector<HTMLButtonElement>(grid ? 'button[aria-label="更多"]' : 'button.mw-qft-btn-more')!;
      await act(async () => more.click());
      const add = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === '添加欠费')!;
      await act(async () => add.click());

      const amountInput = host.querySelector<HTMLInputElement>('input[placeholder="例如 200 或 200.50"]')!;
      const form = amountInput.form!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amountInput, '50');
        amountInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());

      expect(apiRequest).toHaveBeenCalledTimes(1);
      expect(apiRequest).toHaveBeenCalledWith('/api/v1/finance/bills/room-arrears', expect.objectContaining({
        method: 'POST',
        withIdempotency: true,
        body: {
          storeId: room.storeId,
          housingId: room.housingId,
          roomId: room.id,
          counterpartyName: room.activeTenantNameMasked,
          tradeDate: '2032-10-27',
          items: [{
            feeSubjectId: subject.id,
            itemTradeDate: '2032-10-27',
            amount: '50.00',
            costBearingParty: 'TENANT',
            remark: `${room.houseCode}-${room.roomNumber} 追加欠费账单`,
          }],
        },
      }));
      expect(host.contains(form)).toBe(false);
      expect(host.textContent).toContain('已为房间生成快速应收/欠费账单');
      expect(roomQueries.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['room-checkout-preview'] });
    } finally {
      await act(async () => root.unmount());
      host.remove();
      roomQueries.rooms = [];
      roomQueries.feeSubjects = [];
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

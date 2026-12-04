// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { maskPersonName } from '@mengine/domain-rules';
import type { ClassicSplitView } from '@/components/property/classic-split-view';

const roomQueries = vi.hoisted(() => ({
  rooms: [] as unknown[],
  feeSubjects: [] as unknown[],
  views: [],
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

vi.mock('@/components/property/classic-split-view', () => ({
  // 经典分屏只转发房间动作；用回调覆盖没有单独菜单项的空置弹窗分支。
  ClassicSplitView: ({ groupedHousings, onOpenRoomAction }: React.ComponentProps<typeof ClassicSplitView>) => (
    <button type="button" onClick={() => onOpenRoomAction?.(groupedHousings[0].rooms[0].id, 'add_arrears')}>
      添加欠费
    </button>
  ),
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
        return { ...emptyQuery, data: roomQueries.views };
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

import CentralizedHouseRentPage from '@/app/renting/centralized-house/page';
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

describe('房态列表字段权限（#280）', () => {
  it('勾选缴费方式和赠送天数后，受限行不显示原值，有权行正常显示', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const rooms = ['受限', '有权', '授权零天'].map((label) => ({
      id: `测试-勿用-房间-${label}`, housingId: `测试-勿用-房源-${label}`, businessType: 'WHOLE',
      houseCode: `测试-勿用-编号-${label}`, roomNumber: `测试-勿用-${label}`,
      leaseState: 'LEASED', pricingAmount: '3000.00', availableActions: [],
      activeContractId: `测试-勿用-合同-${label}`, _fieldPermissions: { viewGiveDays: true },
      activePaymentMethod: label === '授权零天' ? '3' : 'quarterly', activeGiveDays: label === '授权零天' ? 0 : 7,
    }));
    roomQueries.rooms = rooms;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<ExclusiveHouseRentPage />));
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="列显示设置"]')!.click());
      const dialog = host.querySelector('[data-testid="qft-column-settings"]')!;
      const labels = ['缴费方式', '赠送天数'];
      for (const label of labels) {
        const box = dialog.querySelector<HTMLInputElement>(`input[aria-label="显示 ${label}"]`)!;
        expect(box.checked).toBe(false);
        await act(async () => box.click());
        expect(box.checked).toBe(true);
      }
      const save = Array.from(dialog.querySelectorAll('button')).find((button) => button.textContent === '保存')!;
      await act(async () => save.click());
      expect(host.contains(dialog)).toBe(false);

      function cellsFor(room: (typeof rooms)[number]) {
        const row = host.querySelector(`input[aria-label="选择 ${room.houseCode}-${room.roomNumber}"]`)?.closest('tr');
        expect(row).toBeTruthy();
        const headers = Array.from(row!.closest('table')!.querySelectorAll('thead th'), (th) => th.textContent);
        return labels.map((label) => {
          const index = headers.indexOf(label);
          expect(index, label).toBeGreaterThanOrEqual(0);
          const cell = row!.cells.item(index);
          expect(cell, label).not.toBeNull();
          return cell!.textContent;
        });
      }

      // 基线响应会让受限行也显示原值；刷新为按合同裁剪的响应，保留相同的列偏好。
      expect(cellsFor(rooms[0])).toEqual(['季付', '7天']);
      roomQueries.rooms = [{ ...rooms[0], activePaymentMethod: null, activeGiveDays: '***' }, ...rooms.slice(1)];
      await act(async () => root.render(<ExclusiveHouseRentPage />));
      expect(cellsFor(rooms[0])).toEqual(['—', '***']);
      const restrictedRow = host.querySelector(`input[aria-label="选择 ${rooms[0].houseCode}-${rooms[0].roomNumber}"]`)!.closest('tr')!;
      expect(restrictedRow.innerHTML).not.toMatch(/quarterly|季付|7天/);
      expect(cellsFor(rooms[1])).toEqual(['季付', '7天']);
      expect(cellsFor(rooms[2])).toEqual(['季付', '0天']);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      roomQueries.rooms = [];
      vi.unstubAllGlobals();
    }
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

describe('房源页添加欠费（#258、#269）', () => {
  it.each([
    { name: '整租在租列表', Page: ExclusiveHouseRentPage, businessType: 'WHOLE', view: 'table', leaseState: 'LEASED', opensBeforeMidnight: true },
    { name: '合租在租房态卡', Page: SharedHouseRentPage, businessType: 'JOINT', view: 'grid', leaseState: 'LEASED', opensBeforeMidnight: false },
    { name: '集中式到期未退且姓名脱敏的房态卡', Page: CentralizedHouseRentPage, businessType: 'CENTRALIZED', view: 'grid', leaseState: 'EXPIRED', opensBeforeMidnight: false },
    { name: '整租在租经典分屏回调', Page: ExclusiveHouseRentPage, businessType: 'WHOLE', view: 'classic', leaseState: 'LEASED', opensBeforeMidnight: true },
    { name: '整租空置经典分屏回调', Page: ExclusiveHouseRentPage, businessType: 'WHOLE', view: 'classic', leaseState: 'VACANT', opensBeforeMidnight: false },
  ])('$name 显示收费对象和上海发生日，并提交选中的科目', async ({ Page, businessType, view, leaseState, opensBeforeMidnight }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers({ toFake: ['Date'] });
    const beforeMidnight = new Date('2032-10-27T15:59:59Z');
    const afterMidnight = new Date('2032-10-27T16:00:00Z');
    vi.setSystemTime(beforeMidnight);
    const inLease = leaseState !== 'VACANT';
    const nameVisible = leaseState !== 'EXPIRED';
    const tenantName = '测试-勿用-租客';
    const manualName = '测试-勿用-手填对象';
    const room = {
      id: '测试-勿用-房间',
      housingId: '测试-勿用-房源',
      storeId: '测试-勿用-门店',
      businessType,
      houseCode: '测试-勿用-房源编号',
      roomNumber: '测试-勿用-房间号',
      leaseState,
      pricingAmount: '1200.00',
      activeTenantNameMasked: inLease ? (nameVisible ? tenantName : maskPersonName(tenantName)) : null,
      activeContractId: inLease ? '测试-勿用-前端合同' : null,
      availableActions: [],
      _fieldPermissions: { viewTenantsName: nameVisible },
    };
    const subject = {
      id: '测试-勿用-其他费用', groupCode: '122', subjectCode: 'other_misc', subjectName: '测试-勿用 其他费用', tradeDirection: null,
    };
    const electricity = {
      id: '测试-勿用-电费', groupCode: '104', subjectCode: 'electricity_fee', subjectName: '测试-勿用 电费', tradeDirection: null,
    };
    const rent = { id: '测试-勿用-房租', subjectName: '测试-勿用 房租', tradeDirection: 'RECEIVABLE' };
    const payable = { id: '测试-勿用-应付', subjectName: '测试-勿用 应付', tradeDirection: 'PAYABLE' };
    roomQueries.rooms = [room];
    roomQueries.feeSubjects = [electricity, rent, payable, subject];
    roomQueries.invalidateQueries.mockClear();
    vi.mocked(apiRequest).mockClear();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Page />));
      if (view === 'grid') {
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="房态图"]')!.click());
      }
      if (view === 'classic') {
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="经典模式"]')!.click());
      } else {
        const more = host.querySelector<HTMLButtonElement>(view === 'grid' ? 'button[aria-label="更多"]' : 'button.mw-qft-btn-more')!;
        await act(async () => more.click());
      }
      const add = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.trim() === '添加欠费')!;
      if (!opensBeforeMidnight) vi.setSystemTime(afterMidnight);
      await act(async () => add.click());

      const amountInput = host.querySelector<HTMLInputElement>('input[placeholder="例如 200 或 200.50"]')!;
      const form = amountInput.form!;
      const defaultDate = opensBeforeMidnight ? '2032-10-27' : '2032-10-28';
      const dateInput = form.querySelector<HTMLInputElement>('#room-arrears-trade-date')!;
      expect(dateInput.value).toBe(defaultDate);
      vi.setSystemTime(afterMidnight);
      const subjectSelect = form.querySelector<HTMLSelectElement>('#room-arrears-fee-subject')!;
      const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      expect(subjectSelect.value).toBe('');
      expect(Array.from(subjectSelect.options, (option) => option.value)).toEqual(['', electricity.id, rent.id, subject.id]);
      expect(submit.disabled).toBe(true);
      await act(async () => {
        subjectSelect.value = subject.id;
        subjectSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(subjectSelect.selectedOptions[0].textContent).toBe(subject.subjectName);

      const counterpartyInput = form.querySelector<HTMLInputElement>('#room-arrears-counterparty')!;
      expect(counterpartyInput.readOnly).toBe(inLease);
      expect(counterpartyInput.required).toBe(!inLease);
      expect(counterpartyInput.value).toBe(room.activeTenantNameMasked ?? '');
      const enter = (input: HTMLInputElement, value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      if (!inLease) await enter(counterpartyInput, manualName);
      const submittedDate = inLease ? defaultDate : '2032-10-26';
      if (!inLease) await enter(dateInput, submittedDate);
      await enter(amountInput, '50');
      await act(async () => submit.click());

      expect(apiRequest).toHaveBeenCalledTimes(1);
      expect(apiRequest).toHaveBeenCalledWith('/api/v1/finance/bills/room-arrears', expect.objectContaining({
        method: 'POST',
        withIdempotency: true,
        body: {
          storeId: room.storeId,
          housingId: room.housingId,
          roomId: room.id,
          ...(!inLease && { counterpartyName: manualName }),
          tradeDate: submittedDate,
          items: [{
            feeSubjectId: subject.id,
            itemTradeDate: submittedDate,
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

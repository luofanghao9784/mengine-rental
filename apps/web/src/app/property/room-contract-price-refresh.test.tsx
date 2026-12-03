// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { paymentMethodCodeToMonths, previewTenantReceivableBills, previewTenantReceivableBillsQft } from '@mengine/domain-rules';
import { describe, expect, it, vi } from 'vitest';
import ExclusiveHouseRentPage from '@/app/renting/exclusive-house/page';

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiRequest: request, getAuthSessionEpoch: () => 0 }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: { companyId: '测试-勿用-企业', memberId: '测试-勿用-员工' },
    sessionEpoch: 0,
    hasPermission: () => true,
  }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/renting/exclusive-house',
}));
vi.mock('@/components/qft/qft-room-detail-provider', () => ({ useQftRoomDetail: () => ({}) }));
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: React.PropsWithChildren) => children }));

function button(scope: ParentNode, text: string) {
  const found = [...scope.querySelectorAll('button')].find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found;
}

describe('房源页取消办理、修改原合同后再次办理', () => {
  it.each([
    {
      action: '续约', endpoint: 'renew', oldPrice: '1000.00', oldUnit: 'PER_HALF_MONTH',
      oldLabel: '新租金（元/半月）', newUnit: 'PER_MONTH', newLabel: '新月租金', monthlyDue: '1000.00',
    },
    {
      action: '换房', endpoint: 'exchange', oldPrice: '2000.00', oldUnit: 'PER_MONTH',
      oldLabel: '新月租', newUnit: 'PER_HALF_MONTH', newLabel: '新租金（元/半月）', monthlyDue: '2000.00',
    },
  ] as const)('$action：保留最新详情的默认单价、单位和版本，月付完整一期 $monthlyDue', async ({
    action, endpoint, oldPrice, oldUnit, oldLabel, newUnit, newLabel, monthlyDue,
  }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2032-12-01T12:00:00Z'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const contract = {
      id: `测试-勿用-${action}合同`, contractNo: `测试-勿用-${action}合同号`, contractEnd: '2032-12-31',
      rentPrice: oldPrice, priceUnit: oldUnit, depositMoney: '0.00', version: 3,
    };
    const path = `/api/v1/contracts/${contract.id}`;
    const room = {
      id: '测试-勿用-原房间', housingId: '测试-勿用-房源', houseCode: '测试-勿用-房源编号',
      roomNumber: '测试-勿用-原房号', leaseState: 'LEASED', businessType: 'WHOLE',
      pricingAmount: oldPrice, activeContractId: contract.id, availableActions: [],
    };
    const vacantRoom = { ...room, id: '测试-勿用-空房', leaseState: 'VACANT', activeContractId: null };
    const readDetail = vi.fn().mockResolvedValueOnce({ data: contract });
    request.mockReset().mockImplementation(async (url: string) => {
      if (url === path) return readDetail();
      if (url.startsWith('/api/v1/rooms?')) {
        return { data: url.includes('leaseState=VACANT') ? [vacantRoom] : [room] };
      }
      return { data: [] };
    });
    const open = async () => {
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click());
      await act(async () => button(host, action).click());
    };
    const form = () => button(host, endpoint === 'renew' ? '确认续约生成账单' : '保存').form!;
    const rentInput = (label: string) => [...form().querySelectorAll('label')]
      .find((el) => el.textContent?.trim() === label)?.parentElement?.querySelector('input');
    const flushQueryNotifications = () => act(async () => { await vi.advanceTimersByTimeAsync(1); });
    try {
      await act(async () => root.render(
        <QueryClientProvider client={client}><ExclusiveHouseRentPage /></QueryClientProvider>,
      ));
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="房态图"]')!.click());
      await flushQueryNotifications();
      await open();
      await flushQueryNotifications();
      expect(rentInput(oldLabel)?.value).toBe(oldPrice);
      await act(async () => button(form(), endpoint === 'renew' ? '取消' : '关闭').click());

      // 模拟「修改租客」已保存：服务端是版本 4，同一页面仍缓存版本 3。
      const updated = { ...contract, rentPrice: '1000.00', priceUnit: newUnit, version: 4 };
      let finishReload!: () => void;
      readDetail.mockImplementationOnce(() => new Promise((resolve) => {
        finishReload = () => resolve({ data: updated });
      }));
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      await open();
      expect(readDetail).toHaveBeenCalledTimes(2);
      await act(async () => finishReload());
      await flushQueryNotifications();
      expect.soft(rentInput(newLabel)?.value).toBe('1000.00');
      await act(async () => form().querySelector<HTMLButtonElement>('button[type="submit"]')!.click());

      const submits = request.mock.calls.filter(([url]) => url === `${path}/${endpoint}`);
      expect(submits).toHaveLength(1);
      const [, options] = submits[0];
      expect(options.method).toBe('POST');
      expect.soft(options.body).toEqual({
        ...(endpoint === 'renew'
          ? { newContractEnd: '2033-12-31', freeRentDays: 0 }
          : { targetRoomId: vacantRoom.id, exchangeDate: '2032-12-01', mode: 'RE_SIGN', serviceFee: '0.00' }),
        paymentMethodCode: 'monthly', newDepositMoney: '0.00',
        newRentPrice: '1000.00', priceUnit: newUnit, version: 4,
      });
      const preview = endpoint === 'renew' ? previewTenantReceivableBillsQft : previewTenantReceivableBills;
      const { stages } = preview({
        leaseStarttime: endpoint === 'renew' ? '2033-01-01' : options.body.exchangeDate,
        leaseEndtime: endpoint === 'renew' ? options.body.newContractEnd : contract.contractEnd,
        leasePrice: options.body.newRentPrice, priceUnit: options.body.priceUnit,
        paymentMethod: paymentMethodCodeToMonths(options.body.paymentMethodCode), depositMoney: '0.00',
      });
      expect(stages[0].netPayableOrReceivable).toBe(monthlyDue);
    } finally {
      await act(async () => root.unmount());
      client.clear();
      host.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

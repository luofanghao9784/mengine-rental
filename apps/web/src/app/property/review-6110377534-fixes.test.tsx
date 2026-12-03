// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockState = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  apiRequest: vi.fn(),
  routerReplace: vi.fn(),
  routerPush: vi.fn(),
}));

vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: {
      companyId: 'comp-a',
      memberId: 'mem-a',
      storeId: 'store-a',
      displayName: '测试员',
      workContext: {
        workScopeMode: 'STORE',
        currentWorkCityId: 'city-a',
        currentWorkStoreId: 'store-a',
      },
    },
    sessionEpoch: 0,
    hasPermission: () => true,
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/renting/shared-house',
  useRouter: () => ({ replace: mockState.routerReplace, push: mockState.routerPush }),
  useSearchParams: () => mockState.searchParams,
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({ data: [{ id: 'store-a', storeName: '甲店' }] }),
}));

vi.mock('@/components/qft/qft-room-detail-provider', () => ({
  useQftRoomDetail: () => ({
    openRoomDetailById: vi.fn(),
    closeRoomDetail: vi.fn(),
    isOpen: false,
    activeRoomId: null,
  }),
}));

vi.mock('@/lib/auth-session', () => ({
  getAuthSessionEpoch: () => 0,
  isStoredAuthSessionCurrent: () => true,
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  apiRequest: mockState.apiRequest,
  apiDownloadFile: vi.fn(),
  getAuthSessionEpoch: () => 0,
  isStoredAuthSessionCurrent: () => true,
}));

import { ReserveCustomerTab } from '@/components/crm/reserve-customer-tab';
import { RegisterTenantModal } from '@/components/property/register-tenant-modal';
import ExclusiveHouseRentPage from '@/app/renting/exclusive-house/page';
import SharedHouseRentPage from '@/app/renting/shared-house/page';
import { ApiClientError } from '@/lib/api';
import { PropertyContent } from './property-rent-list-inner';

function makeValidIdCard(prefix14 = '11010119900101', seq = '001'): string {
  const body17 = `${prefix14}${seq}`;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const codes = '10X98765432';
  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    sum += Number(body17[i]) * weights[i];
  }
  return `${body17}${codes[sum % 11]}`;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function buttonByText(host: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === text);
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error(`找不到按钮：${text}`);
  }
  return found;
}

describe('审核 6110377534 修复验证（#3 CRM签约可见性 & #4 单步原子提交）', () => {
  let host: HTMLDivElement;
  let root: Root;
  let originalShowModal: (() => void) | undefined;
  let originalClose: ((returnValue?: string) => void) | undefined;

  beforeEach(() => {
    originalShowModal = HTMLDialogElement.prototype.showModal;
    originalClose = HTMLDialogElement.prototype.close;
    HTMLDialogElement.prototype.showModal = vi.fn();
    HTMLDialogElement.prototype.close = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    mockState.apiRequest.mockReset();
    mockState.routerReplace.mockReset();
    mockState.routerPush.mockReset();
    mockState.searchParams = new URLSearchParams();
    window.history.replaceState(null, '', '/renting/shared-house');
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/renting/shared-house');
    if (originalShowModal === undefined) {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    } else {
      HTMLDialogElement.prototype.showModal = originalShowModal;
    }
    if (originalClose === undefined) {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    } else {
      HTMLDialogElement.prototype.close = originalClose;
    }
  });

  it('#3 客源选房签约链接仅携带客户主键与来源身份，不拼接预填姓名或渠道', async () => {
    mockState.apiRequest.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/v1/crm/reserve-customers?')) {
        return {
          success: true,
          data: [
            {
              id: 'rc-1',
              storeId: 'store-a',
              storeName: '甲店',
              purposeCode: 'RENT',
              rentScope: 'JOINT',
              publicOrPrivate: 1,
              clientState: 'FOLLOWING',
              clientSurname: '李四',
              salutation: '女士',
              sourceChannelCode: 'ch-1',
              salesmanMemberId: 'mem-a',
              followUpCount: 0,
              followUpLogs: [],
              createdAt: '2032-01-01T00:00:00.000Z',
            },
          ],
          meta: { requestId: 'req-1', timestamp: '' },
        };
      }
      return { success: true, data: [], meta: { requestId: 'req-1', timestamp: '' } };
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ReserveCustomerTab
            orgTree={undefined}
            tabButtons={null}
            canBatchSalesman={false}
            onOpenProtectSettings={vi.fn()}
            onOpenRankings={vi.fn()}
            onRefresh={async () => undefined}
            onNotice={vi.fn()}
            onError={vi.fn()}
            memberMap={new Map([['mem-a', '业务员甲']])}
            members={[{ id: 'mem-a', displayName: '业务员甲' }]}
            profileCompanyId="comp-a"
            profileDisplayName="业务员甲"
            profileMemberId="mem-a"
            protectRuleData={undefined}
          />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const signLink = Array.from(host.querySelectorAll('a')).find(
      (a) => a.textContent?.trim() === '选房签约',
    );
    expect(signLink).not.toBeUndefined();
    const parsedUrl = new URL(signLink!.getAttribute('href') || '', 'http://localhost');
    expect(parsedUrl.pathname).toBe('/renting/shared-house');
    expect(parsedUrl.searchParams.get('action')).toBe('registerTenant');
    expect(parsedUrl.searchParams.get('sourceCompanyId')).toBe('comp-a');
    expect(parsedUrl.searchParams.get('sourceMemberId')).toBe('mem-a');
    expect(parsedUrl.searchParams.get('reserveCustomerId')).toBe('rc-1');
    expect(parsedUrl.searchParams.get('prefillName')).toBeNull();
    expect(parsedUrl.searchParams.get('prefillPhone')).toBeNull();
    expect(parsedUrl.searchParams.get('channelDicId')).toBeNull();
    expect(parsedUrl.searchParams.get('salesmanMemberId')).toBeNull();
  });

  it('#3 消费签约链接时调用客源详情接口重核可见性：404 拒绝预填并报错，200 按服务端结果回填', async () => {
    mockState.apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/crm/reserve-customers/rc-lost') {
        throw new Error('Reserve customer not found');
      }
      if (path === '/api/v1/crm/reserve-customers/rc-ok') {
        return {
          success: true,
          data: {
            id: 'rc-ok',
            clientSurname: '王',
            salutation: '先生',
            sourceChannelCode: 'ch-server',
            salesmanMemberId: 'mem-a',
          },
          meta: { requestId: 'req-2', timestamp: '' },
        };
      }
      if (path.startsWith('/api/v1/rooms/statistics?')) {
        return {
          success: true,
          data: {
            totalSuites: 0,
            totalRooms: 0,
            totalMonthlyRent: '0.00',
            totalMonthlyDeposit: '0.00',
            totalTenantRent: '0.00',
            totalTenantDeposit: '0.00',
            expectedMonthlyRentTotal: '0.00',
          },
          meta: { requestId: 'req-2', timestamp: '' },
        };
      }
      if (path.startsWith('/api/v1/rooms?')) {
        return {
          success: true,
          data: [],
          meta: { requestId: 'req-2', timestamp: '', pagination: { total: 0 } },
        };
      }
      return { success: true, data: [], meta: { requestId: 'req-2', timestamp: '' } };
    });

    const lostQuery =
      'action=registerTenant&sourceCompanyId=comp-a&sourceMemberId=mem-a&reserveCustomerId=rc-lost&prefillName=%E6%81%B6%E6%84%8F%E5%A7%93%E5%90%8D';
    mockState.searchParams = new URLSearchParams(lostQuery);
    window.history.replaceState(null, '', `/renting/shared-house?${lostQuery}`);

    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc1}>
          <PropertyContent />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(mockState.apiRequest).toHaveBeenCalledWith('/api/v1/crm/reserve-customers/rc-lost', {
      sessionEpoch: 0,
    });
    expect(host.textContent?.includes('来源客源不在当前工作门店或已无权查看，已取消自动带入')).toBe(true);
    expect(host.textContent?.includes('从私海客源直接签约')).toBe(false);
    expect(host.textContent?.includes('恶意姓名')).toBe(false);

    // 切到仍可见的客源：必须使用服务端返回的「王先生」，忽略 URL 上伪造的 prefillName
    await act(async () => {
      root.unmount();
    });
    root = createRoot(host);
    mockState.apiRequest.mockClear();

    const okQuery =
      'action=registerTenant&sourceCompanyId=comp-a&sourceMemberId=mem-a&reserveCustomerId=rc-ok&prefillName=%E6%81%B6%E6%84%8F%E5%A7%93%E5%90%8D';
    mockState.searchParams = new URLSearchParams(okQuery);
    window.history.replaceState(null, '', `/renting/shared-house?${okQuery}`);

    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc2}>
          <PropertyContent />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(mockState.apiRequest).toHaveBeenCalledWith('/api/v1/crm/reserve-customers/rc-ok', {
      sessionEpoch: 0,
    });
    expect(host.textContent?.includes('从私海客源直接签约 — 请选择空置房间')).toBe(true);
    expect(host.textContent?.includes('王先生')).toBe(true);
    expect(host.textContent?.includes('恶意姓名')).toBe(false);
  });

  it('#4 带储备客源签约提交仅发送单笔 register-tenant 请求，不再发第二笔 PATCH 改客源状态', async () => {
    mockState.apiRequest.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === '/api/v1/rooms/room-1/sign-precheck') {
        return {
          success: true,
          data: {
            roomId: 'room-1',
            housingId: 'h-1',
            businessType: 'JOINT',
            houseCode: 'H01',
            roomNumber: '101',
            huxing: '1室1厅',
            insideAreaSqm: '30.00',
            totalAreaSqm: '35.00',
            storeName: '甲店',
            recordedAt: null,
            communityName: '测试小区',
            doorNumber: '1-101',
            leaseState: 'VACANT',
            isFrozen: false,
            canSign: true,
            blockers: [],
            warnings: [],
            landlordEndTime: null,
            propertyVerify: { required: false, verified: false, verifyNo: null, verifyStatus: 'UNVERIFIED' },
            availableDeposits: [],
            pricingAmount: '2600.00',
          },
          meta: { requestId: 'req-3', timestamp: '' },
        };
      }
      if (path === '/api/v1/contracts/register-tenant/check' && init?.method === 'POST') {
        return { success: true, data: { canSign: true, warnings: [] }, meta: { requestId: 'req-3', timestamp: '' } };
      }
      if (path === '/api/v1/contracts/preview-bills' && init?.method === 'POST') {
        return {
          success: true,
          data: {
            totalStages: 1,
            depositBill: null,
            totalAmount: '5200.00',
            totalRentAmount: '2600.00',
            depositAmount: '2600.00',
            earnestDeduction: '0.00',
            couponDeduction: '0.00',
            stages: [
              {
                payCount: 1,
                startDate: '2032-01-01',
                endDate: '2032-01-31',
                dueDate: '2032-01-01',
                grossRentAmount: '2600.00',
                netRentAmount: '2600.00',
                depositAmount: '2600.00',
                earnestDeducted: '0.00',
                couponDeducted: '0.00',
                otherFeesAmount: '0.00',
                stageTotalAmount: '5200.00',
              },
            ],
          },
          meta: { requestId: 'req-3', timestamp: '' },
        };
      }
      if (path === '/api/v1/contracts/register-tenant' && init?.method === 'POST') {
        return { success: true, data: { id: 'ct-1' }, meta: { requestId: 'req-3', timestamp: '' } };
      }
      return { success: true, data: [], meta: { requestId: 'req-3', timestamp: '' } };
    });

    const onSuccess = vi.fn();
    const onClose = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <RegisterTenantModal
            open
            mode="create"
            roomId="room-1"
            crmPrefill={{ reserveCustomerId: 'rc-1', prefillName: '王先生' }}
            onClose={onClose}
            onSuccess={onSuccess}
          />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const phoneInput = host.querySelector('input[placeholder="11位手机号"]') as HTMLInputElement;
    const idCardInput = host.querySelector('input[placeholder="请输入证件号（身份证自动解析年龄）"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(phoneInput, '13800138000');
      setInputValue(idCardInput, makeValidIdCard());
    });

    await act(async () => {
      buttonByText(host, '核对账单').click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    await act(async () => {
      buttonByText(host, '保存租客').click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const registerCalls = mockState.apiRequest.mock.calls.filter(
      (call) => call[0] === '/api/v1/contracts/register-tenant' && call[1]?.method === 'POST',
    );
    const reservePatchCalls = mockState.apiRequest.mock.calls.filter(
      (call) => typeof call[0] === 'string' && call[0].startsWith('/api/v1/crm/reserve-customers'),
    );

    expect(registerCalls).toHaveLength(1);
    expect(registerCalls[0]?.[1]?.body).toMatchObject({
      roomId: 'room-1',
      reservedCustomerId: 'rc-1',
      name: '王先生',
    });
    expect(reservePatchCalls).toHaveLength(0);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('#4 保存并提交交割单审批仅发单笔 submit-delivery-approval（含 items），不额外发 PUT delivery-assets', async () => {
    const leasedRoom = {
      id: 'room-deliv-1',
      housingId: 'h-1',
      storeId: 'store-a',
      storeName: '甲店',
      communityName: '测试小区',
      propertyAddress: '测试路1号',
      doorNumber: '1-201',
      businessType: 'JOINT' as const,
      houseCode: 'H02',
      roomNumber: '201',
      leaseState: 'LEASED' as const,
      isDirty: false,
      isConfiguring: false,
      isFrozen: false,
      treatCheckOut: false,
      treatSublease: false,
      treatBarter: false,
      pricingAmount: '2800.00',
      ownerFloorPrice: null,
      activeTenantNameMasked: '赵*',
      activeTenantPhoneMasked: '139****0000',
      vacantDays: null,
      version: 1,
    };

    const secondRoom = { ...leasedRoom, id: 'room-deliv-2', roomNumber: '202' };
    async function openDeliveryFromRoomCard(roomNumber: string) {
      const moreButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button[title="更多"]')).find((button) => {
        const card = button.closest('[role="button"]');
        return Array.from(card?.querySelectorAll('span') ?? []).some((label) => label.textContent === roomNumber);
      });
      expect(moreButton).toBeDefined();
      await act(async () => { moreButton!.click(); });
      await act(async () => { buttonByText(host, '创建交割单').click(); });
    }

    let finishRead!: () => void;
    const reading = new Promise<void>((resolve) => { finishRead = resolve; });
    let deliveryReadAllowed = true;
    let deliveryVersion = 'a'.repeat(64);
    mockState.apiRequest.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/api/v1/rooms/statistics?')) {
        return {
          success: true,
          data: {
            totalSuites: 1,
            totalRooms: 1,
            totalMonthlyRent: '2800.00',
            totalMonthlyDeposit: '2800.00',
            totalTenantRent: '2800.00',
            totalTenantDeposit: '2800.00',
            expectedMonthlyRentTotal: '2800.00',
          },
          meta: { requestId: 'req-4', timestamp: '' },
        };
      }
      if (path.startsWith('/api/v1/rooms?')) {
        return {
          success: true,
          data: [leasedRoom, secondRoom],
          meta: { requestId: 'req-4', timestamp: '', pagination: { total: 2 } },
        };
      }
      if (path === '/api/v1/rooms/room-deliv-1/delivery-assets' && (!init?.method || init.method === 'GET')) {
        await reading;
        if (!deliveryReadAllowed) throw Object.assign(new Error('房间不在当前工作范围内'), { status: 404 });
        return {
          success: true,
          data: {
            version: deliveryVersion,
            items: [
              {
                itemCode: 'AC_1',
                remark: '保留原交割备注',
                itemName: '格力空调',
                quantity: 1,
                unitValue: '2200.00',
                condition: 'GOOD',
                isVerified: true,
              },
              {
                itemCode: 'CHAIR_1',
                itemName: '椅子',
                quantity: 1,
                unitValue: null,
                condition: 'GOOD',
                isVerified: true,
                remark: null,
              },
            ],
          },
          meta: { requestId: 'req-4', timestamp: '' },
        };
      }
      if (path === '/api/v1/rooms/room-deliv-2/delivery-assets' && !init?.method) {
        throw new Error('乙房清单读取失败');
      }
      if (path === '/api/v1/rooms/room-deliv-1/submit-delivery-approval' && init?.method === 'POST') {
        return { success: true, data: { approvalId: 'app-1' }, meta: { requestId: 'req-4', timestamp: '' } };
      }
      if (path === '/api/v1/rooms/room-deliv-1/delivery-assets' && init?.method === 'PUT') {
        return { success: true, data: [], meta: { requestId: 'req-4', timestamp: '' } };
      }
      return { success: true, data: [], meta: { requestId: 'req-4', timestamp: '' } };
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <PropertyContent />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    await act(async () => {
      buttonByText(host, '更多').click();
    });
    const listMenu = host.querySelector('[aria-label="更多行操作"]')!;
    expect(listMenu.textContent).not.toContain('创建交割单');
    mockState.apiRequest.mockClear();
    await act(async () => {
      buttonByText(listMenu, '列表功能设置').click();
    });
    expect(host.textContent).toContain('列表功能设置待核');
    expect(host.querySelector('[aria-label="更多行操作"]')).toBeNull();
    expect(host.querySelector('dialog, [role="dialog"]')).toBeNull();
    expect(mockState.apiRequest).not.toHaveBeenCalled();

    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="房态图"]')!.click(); });
    await openDeliveryFromRoomCard(leasedRoom.roomNumber);
    expect(buttonByText(host, '仅保存交割单').disabled).toBe(true);
    expect(buttonByText(host, '保存并提交交割单审批').disabled).toBe(true);
    await act(async () => finishRead());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    mockState.apiRequest.mockClear();

    await act(async () => {
      buttonByText(host, '保存并提交交割单审批').click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const submitApprovalCalls = mockState.apiRequest.mock.calls.filter(
      (call) => call[0] === '/api/v1/rooms/room-deliv-1/submit-delivery-approval' && call[1]?.method === 'POST',
    );
    const putDeliveryCalls = mockState.apiRequest.mock.calls.filter(
      (call) => call[0] === '/api/v1/rooms/room-deliv-1/delivery-assets' && call[1]?.method === 'PUT',
    );

    expect(submitApprovalCalls).toHaveLength(1);
    expect(submitApprovalCalls[0]?.[1]?.body).toEqual({
      expectedVersion: 'a'.repeat(64),
      items: [
        {
          itemCode: 'AC_1',
          remark: '保留原交割备注',
          itemName: '格力空调',
          quantity: 1,
          unitValue: '2200.00',
          condition: 'GOOD',
          isVerified: true,
        },
        {
          itemCode: 'CHAIR_1',
          itemName: '椅子',
          quantity: 1,
          unitValue: null,
          condition: 'GOOD',
          isVerified: true,
          remark: null,
        },
      ],
    });
    expect(putDeliveryCalls).toHaveLength(0);

    // 重新打开弹窗点「仅保存交割单」时仍走 PUT delivery-assets
    await openDeliveryFromRoomCard(leasedRoom.roomNumber);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    const deliveryForm = buttonByText(host, '仅保存交割单').form!;
    const itemNameInput = deliveryForm.querySelector<HTMLInputElement>('input[value="格力空调"]')!;
    await act(async () => { setInputValue(itemNameInput, '核验后空调'); });

    mockState.apiRequest.mockClear();
    deliveryReadAllowed = false;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['room-delivery-assets'] });
      deliveryForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(deliveryForm.textContent).toContain('交割清单读取失败');
    expect(deliveryForm.querySelector('input')).toBeNull();
    expect(buttonByText(deliveryForm, '仅保存交割单').disabled).toBe(true);
    expect(buttonByText(deliveryForm, '保存并提交交割单审批').disabled).toBe(true);
    await act(async () => {
      buttonByText(deliveryForm, '仅保存交割单').click();
      buttonByText(deliveryForm, '保存并提交交割单审批').click();
      deliveryForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(mockState.apiRequest.mock.calls.filter(([, init]) =>
      init?.method === 'PUT' || init?.method === 'POST',
    )).toHaveLength(0);

    deliveryReadAllowed = true;
    deliveryVersion = 'b'.repeat(64);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['room-delivery-assets'] });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(deliveryForm.querySelector('input[value="核验后空调"]')).not.toBeNull();
    expect(buttonByText(deliveryForm, '保存并提交交割单审批').disabled).toBe(false);
    mockState.apiRequest.mockClear();

    await act(async () => {
      const saveOnlyBtn = buttonByText(host, '仅保存交割单');
      saveOnlyBtn.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const putCallsAfterSaveOnly = mockState.apiRequest.mock.calls.filter(
      (call) => call[0] === '/api/v1/rooms/room-deliv-1/delivery-assets' && call[1]?.method === 'PUT',
    );
    const submitCallsAfterSaveOnly = mockState.apiRequest.mock.calls.filter(
      (call) => call[0] === '/api/v1/rooms/room-deliv-1/submit-delivery-approval' && call[1]?.method === 'POST',
    );
    expect(putCallsAfterSaveOnly).toHaveLength(1);
    expect(putCallsAfterSaveOnly[0]?.[1]?.body).toMatchObject({
      expectedVersion: 'a'.repeat(64),
      items: [{ remark: '保留原交割备注', unitValue: '2200.00' }, { itemCode: 'CHAIR_1', unitValue: null }],
    });
    expect(putCallsAfterSaveOnly[0]?.[1]?.body.items[0].itemName).toBe('核验后空调');
    expect(submitCallsAfterSaveOnly).toHaveLength(0);

    await openDeliveryFromRoomCard(secondRoom.roomNumber);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('交割清单读取失败');
    expect(buttonByText(host, '仅保存交割单').disabled).toBe(true);
    expect(buttonByText(host, '保存并提交交割单审批').disabled).toBe(true);
    const form = buttonByText(host, '仅保存交割单').form!;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(mockState.apiRequest.mock.calls.filter(([path, init]) =>
      path.includes('/room-deliv-2/') && (init?.method === 'PUT' || init?.method === 'POST'),
    )).toHaveLength(0);
  });

  it('房间页「现金券直抵账单」发券时提交目标账单 billId', async () => {
    const leasedRoom = {
      id: 'room-coupon-1',
      housingId: 'h-coupon',
      storeId: 'store-a',
      storeName: '甲店',
      communityName: '测试小区',
      propertyAddress: '测试路1号',
      doorNumber: '1-201',
      businessType: 'JOINT' as const,
      houseCode: 'H-CP',
      roomNumber: '201',
      leaseState: 'LEASED' as const,
      isDirty: false,
      isConfiguring: false,
      isFrozen: false,
      treatCheckOut: false,
      treatSublease: false,
      treatBarter: false,
      pricingAmount: '2800.00',
      ownerFloorPrice: null,
      activeTenantNameMasked: '赵*',
      activeTenantPhoneMasked: '139****0000',
      activeContractId: 'contract-current',
      vacantDays: null,
      version: 1,
    };

    const depositBill = {
      id: 'bill-deposit-1',
      billCode: 'DEP-001',
      contractId: 'contract-current',
      tradeDirection: 'RECEIVABLE',
      billStatus: 'PENDING',
      sourceType: 'CONTRACT_CYCLE',
      billTerm: '押金',
      receivableAmount: '100.00',
      realAmount: '0.00',
      debtAmount: '100.00',
      hasRentItem: false,
      rentDebtAmount: '0.00',
    };
    const oldRentBill = {
      id: 'bill-old-rent-1',
      billCode: 'OLD-001',
      contractId: 'contract-old',
      tradeDirection: 'RECEIVABLE',
      billStatus: 'PENDING',
      sourceType: 'CONTRACT_CYCLE',
      billTerm: '12/12',
      receivableAmount: '100.00',
      realAmount: '0.00',
      debtAmount: '100.00',
      hasRentItem: true,
      rentDebtAmount: '100.00',
    };
    const rentBill = {
      id: 'bill-coupon-1',
      billCode: 'BILL-001',
      contractId: 'contract-current',
      tradeDirection: 'RECEIVABLE',
      billStatus: 'PENDING',
      sourceType: 'CONTRACT_CYCLE',
      billTerm: '1/1',
      receivableAmount: '100.00',
      realAmount: '0.00',
      debtAmount: '100.00',
      hasRentItem: true,
      rentDebtAmount: '100.00',
    };
    const depositOnlyBalanceBill = {
      ...rentBill,
      id: 'bill-zero-rent-with-deposit',
      billTerm: '1/12期',
      receivableAmount: '50.00',
      debtAmount: '50.00',
      rentDebtAmount: '0.00',
    };
    let profileBills = [depositBill, oldRentBill, depositOnlyBalanceBill, rentBill];

    mockState.apiRequest.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/v1/rooms/statistics?')) {
        return {
          success: true,
          data: {
            totalSuites: 1,
            totalRooms: 1,
            totalMonthlyRent: '2800.00',
            totalMonthlyDeposit: '2800.00',
            totalTenantRent: '2800.00',
            totalTenantDeposit: '2800.00',
            expectedMonthlyRentTotal: '2800.00',
          },
          meta: { requestId: 'req-coupon', timestamp: '' },
        };
      }
      if (path.startsWith('/api/v1/rooms?')) {
        return {
          success: true,
          data: [leasedRoom],
          meta: { requestId: 'req-coupon', timestamp: '', pagination: { total: 1 } },
        };
      }
      if (path === '/api/v1/rooms/room-coupon-1/profile') {
        return {
          success: true,
          data: { tenantBills: profileBills },
          meta: { requestId: 'req-coupon', timestamp: '' },
        };
      }
      if (path === '/api/v1/rooms/room-coupon-1/coupons') {
        return {
          success: true,
          data: { approvalId: 'approval-coupon-1', approvalNo: 'SP-Q-000001' },
          meta: { requestId: 'req-coupon', timestamp: '' },
        };
      }
      return { success: true, data: [], meta: { requestId: 'req-coupon', timestamp: '' } };
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <PropertyContent />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    await act(async () => {
      buttonByText(host, '更多').click();
    });
    await act(async () => {
      buttonByText(host, '现金抵用券').click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const couponForm = Array.from(host.querySelectorAll('form')).find((form) =>
      form.textContent?.includes('发放租金代金券'),
    )!;
    const inputs = couponForm.querySelectorAll<HTMLInputElement>('input');
    expect(inputs).toHaveLength(3);
    expect(couponForm.textContent).toContain('1/1 · 待收 ¥100.00');
    expect(couponForm.textContent).not.toContain('押金 · 待收');
    expect(couponForm.textContent).not.toContain('12/12 · 待收');
    expect(couponForm.textContent).not.toContain('1/12期 · 待收');
    expect(buttonByText(couponForm, '确认发放抵扣券').disabled).toBe(false);
    await act(async () => { setInputValue(inputs[0]!, '现金直抵券'); });
    await act(async () => { setInputValue(inputs[1]!, '10.00'); });
    await act(async () => { setInputValue(inputs[2]!, '测试-勿用 房间页发券'); });
    await act(async () => { buttonByText(couponForm, '确认发放抵扣券').click(); });

    const couponCalls = mockState.apiRequest.mock.calls.filter(
      ([path, init]) => path === '/api/v1/rooms/room-coupon-1/coupons' && init?.method === 'POST',
    );
    expect(couponCalls).toHaveLength(1);
    expect(couponCalls[0]?.[1]?.body).toMatchObject({
      roomId: 'room-coupon-1',
      couponType: 'CASH',
      amount: '10.00',
      billId: 'bill-coupon-1',
    });

    // 当前合同首期仅剩押金待收，合同押金和旧租客欠款也不能作为抵扣目标。
    profileBills = [depositBill, oldRentBill, depositOnlyBalanceBill];
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
    await act(async () => { buttonByText(host, '更多').click(); });
    await act(async () => { buttonByText(host, '现金抵用券').click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 25)); });
    const noTargetForm = Array.from(host.querySelectorAll('form')).find((form) =>
      form.textContent?.includes('发放租金代金券'),
    )!;
    const noTargetInputs = noTargetForm.querySelectorAll<HTMLInputElement>('input');
    await act(async () => { setInputValue(noTargetInputs[0]!, '无目标券'); });
    await act(async () => { setInputValue(noTargetInputs[1]!, '10.00'); });
    expect(noTargetForm.textContent).toContain('当前房间没有可抵扣的待收租金账单');
    expect(buttonByText(noTargetForm, '确认发放抵扣券').disabled).toBe(true);
    await act(async () => {
      noTargetForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(mockState.apiRequest.mock.calls.filter(
      ([path, init]) => path === '/api/v1/rooms/room-coupon-1/coupons' && init?.method === 'POST',
    )).toHaveLength(1);
  });
});

describe('#219 房源页「更多 → 退房」', () => {
  const roomA = {
    id: '测试-勿用-room-a', roomNumber: '测试-勿用 A房',
    activeContractId: '测试-勿用-contract-checkout', counterpartyNameSnapshot: '测试-勿用 租客',
  };
  const roomB = {
    id: '测试-勿用-room-b', roomNumber: '测试-勿用 B房',
    activeContractId: '测试-勿用-contract-checkout-b', counterpartyNameSnapshot: '测试-勿用 B房租客',
  };
  type CheckoutEntry = 'card' | 'list' | 'quick' | 'operation';
  const contractId = roomA.activeContractId;
  const contractPath = `/api/v1/contracts/${contractId}`;
  const contractBPath = `/api/v1/contracts/${roomB.activeContractId}`;
  const next = '下一步：核对退款账户';
  const confirm = '确认退房平账并释放房间';
  const date = '2032-01-01';
  const adjustment = { label: '测试-勿用 水电杂费', direction: 'DEDUCT', amount: '50.00' };
  const checkoutPath = `${contractPath}/checkout`;
  const isCheckoutPath = (path: string) => path === checkoutPath || path.startsWith(`${checkoutPath}?`);
  const keys = 'unpaid_debt,deposit';
  const checkoutWithKeys = `${checkoutPath}?previewBillLineKeys=unpaid_debt%2Cdeposit`;
  const legacyPreview = {
    contractId, depositHeld: '95.00', proratedRentAmount: '0.00', unpaidBillsTotal: '90.00',
    netRefundOrCollect: '5.00', settlementDirection: 'PAY_TO_COUNTERPARTY', previewBillLineKeys: 'b'.repeat(64),
  };
  const refundDraft = ['测试-勿用 A房户名', '测试-勿用 A房开户行', '测试-勿用 0000000000000000'];
  const depositLine = (amount: string) => ({
    key: 'deposit', side: 'REFUND', feeName: '押金', amount, comment: '押金',
    periodLabel: null, manuallyEdited: false, level1Code: '121', level2Code: 'deposit',
  });
  const debtLine = (amount: string) => ({
    key: 'unpaid_debt', side: 'DEDUCT', feeName: '欠款', amount, comment: '退房前未结清账单',
    periodLabel: null, manuallyEdited: false, level1Code: null, level2Code: null,
  });
  const adjustmentLine = {
    key: 'extra-deduct-0', side: 'DEDUCT', feeName: adjustment.label, amount: adjustment.amount,
    comment: adjustment.label, periodLabel: null, manuallyEdited: false, level1Code: null, level2Code: null,
  };
  let host: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(`${date}T12:00:00Z`));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockState.apiRequest.mockReset();
    mockState.searchParams = new URLSearchParams();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    host.remove();
    vi.useRealTimers();
  });

  const advance = async (ms = 1) => {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  };
  const click = async (name: string) => {
    await act(async () => buttonByText(host, name).click());
  };
  const trialCalls = (target = contractPath) =>
    mockState.apiRequest.mock.calls.filter(([path]) => path === `${target}/checkout-preview`);
  const submitCalls = () => mockState.apiRequest.mock.calls.filter(([path]) => isCheckoutPath(path));

  function refundInputs() {
    const labels = Array.from(host.querySelectorAll('label'));
    return ['收款人户名', '开户银行', '银行卡号 (密文归档)'].map((name) => {
      const input = labels.find((label) => label.textContent === name)?.parentElement?.querySelector('input');
      if (!input) throw new Error(`找不到输入框：${name}`);
      return input;
    });
  }

  async function fillRefundDraft() {
    await act(async () => {
      refundInputs().forEach((input, index) => setInputValue(input, refundDraft[index]!));
    });
  }

  async function openRoomCheckout(room: typeof roomA, entry: CheckoutEntry) {
    const target = entry === 'list'
      ? host.querySelector(`[data-room-id="${room.id}"]`)?.closest('tr')
      : Array.from(host.querySelectorAll('section[aria-label="房态图"] [role="button"]')).find(
        (card) => card.textContent?.includes(room.roomNumber),
      );
    if (!target) throw new Error(`找不到房间：${room.roomNumber}`);

    if (entry === 'quick') {
      await act(async () => buttonByText(target, '退').click());
    } else {
      const more = entry === 'card'
        ? target.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!
        : buttonByText(target, entry === 'operation' ? '操作' : '更多');
      await act(async () => more.click());
      await click('退房');
    }
    await advance(400);
    await advance();
  }

  async function openCheckout(
    businessType: 'WHOLE' | 'JOINT',
    trial: ReturnType<typeof vi.fn>,
    submit: ReturnType<typeof vi.fn>,
    entry: CheckoutEntry = 'list',
  ) {
    const targets = [roomA, roomB];
    const rooms = targets.map((room) => ({
      ...room, housingId: '测试-勿用-housing', storeId: 'store-a',
      communityName: '测试-勿用 小区', doorNumber: '测试-勿用 门牌', houseCode: '测试-勿用 房源',
      businessType, leaseState: entry === 'list' ? 'EXPIRED' : 'LEASED', pricingAmount: '100.00',
      version: 1, availableActions: [], _fieldPermissions: {},
    }));
    mockState.apiRequest.mockImplementation(async (path: string, init?: { body?: unknown }) => {
      if (path.startsWith('/api/v1/rooms/statistics?')) return { data: { totalSuites: 1, totalRooms: rooms.length, pillCounts: {} } };
      if (path.startsWith('/api/v1/rooms?')) return { data: rooms, meta: { pagination: { total: rooms.length } } };
      const target = targets.find((room) => path === `/api/v1/contracts/${room.activeContractId}`);
      if (target) return { data: { id: target.activeContractId, version: 3, counterpartyNameSnapshot: target.counterpartyNameSnapshot } };
      if (path === `${contractPath}/checkout-preview`) return { data: await trial(init?.body) };
      if (path === `${contractBPath}/checkout-preview`) return { data: { ...legacyPreview, contractId: roomB.activeContractId } };
      if (isCheckoutPath(path)) return { data: await submit() };
      if (path.startsWith(`${contractBPath}/checkout?`)) return { data: { contractStatus: 'CHECKING_OUT' } };
      return { data: [] };
    });
    const RentPage = businessType === 'WHOLE' ? ExclusiveHouseRentPage : SharedHouseRentPage;
    await act(async () => root.render(<QueryClientProvider client={queryClient}><RentPage /></QueryClientProvider>));
    await advance();
    if (entry !== 'list') {
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="房态图"]')!.click());
    }
    await openRoomCheckout(roomA, entry);
  }

  it('整租 v2：提交核对过的两侧行和键；409 后按新金额核对并保留 A 房账户，提交后 B 房恢复默认', async () => {
    const trial = vi.fn()
      .mockReturnValueOnce({
        contractId, depositHeld: '95.00', proratedRentAmount: '0.00', unpaidBillsTotal: '100.00',
        netRefundOrCollect: '-5.00', settlementDirection: 'COLLECT_FROM_COUNTERPARTY',
        lifecycleVersion: 2, previewBillLineKeys: keys,
        settlement: { refundLines: [depositLine('95.00')], deductLines: [debtLine('100.00')], moneyVisible: true },
      })
      .mockReturnValue({
        contractId, depositHeld: '95.00', proratedRentAmount: '0.00', unpaidBillsTotal: '90.00',
        netRefundOrCollect: '5.00', settlementDirection: 'PAY_TO_COUNTERPARTY',
        lifecycleVersion: 2, previewBillLineKeys: keys,
        settlement: { refundLines: [depositLine('95.00')], deductLines: [debtLine('90.00')], moneyVisible: true },
      });
    const message = '欠款已变化，请重新试算后再提交退房';
    const submit = vi.fn().mockRejectedValueOnce(new ApiClientError(409, 'CONFLICT', message))
      .mockResolvedValueOnce({ contractStatus: 'CHECKING_OUT' });
    await openCheckout('WHOLE', trial, submit, 'card');
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应收 ¥5.00');
    await click(next);
    expect(refundInputs().map((input) => input.value)).toEqual(['', '中国工商银行', '']);
    await fillRefundDraft();

    // 账户页即使发生后台试算更新，也必须提交用户核对过的旧快照，由服务端拒绝并要求重核。
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['room-checkout-preview'] }); });
    await advance();
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应收 ¥5.00');
    await click(confirm);
    await advance();
    expect(submitCalls()).toEqual([[checkoutWithKeys, expect.objectContaining({
      method: 'POST', body: expect.objectContaining({
        actualCheckoutDate: date, version: 3, adjustments: [],
        refundAccountName: refundDraft[0], refundBankName: refundDraft[1], refundAccountNo: refundDraft[2],
        settlementRefundLines: [depositLine('95.00')], settlementDeductLines: [debtLine('100.00')],
      }),
    })]]);
    expect(trialCalls()).toHaveLength(3);
    expect(host.textContent).toContain(message);
    expect(host.textContent).toContain('步骤 1/2：退房清算试算');
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应退 ¥5.00');

    await click(next);
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应退 ¥5.00');
    expect(refundInputs().map((input) => input.value)).toEqual(refundDraft);
    await click(confirm);
    expect(submitCalls()).toHaveLength(2);
    expect(submitCalls()[1]).toEqual([checkoutWithKeys, expect.objectContaining({
      method: 'POST', body: expect.objectContaining({
        adjustments: [], settlementRefundLines: [depositLine('95.00')], settlementDeductLines: [debtLine('90.00')],
        refundAccountName: refundDraft[0], refundBankName: refundDraft[1], refundAccountNo: refundDraft[2],
      }),
    })]);
    expect(host.textContent).toContain('已提交退房审批单');
    expect(host.textContent).not.toContain('步骤 2/2：确认退款银行账户');

    await openRoomCheckout(roomB, 'card');
    await click(next);
    expect(refundInputs().map((input) => input.value)).toEqual(['', '中国工商银行', '']);
    await click(confirm);
    expect(mockState.apiRequest).toHaveBeenCalledWith(
      `${contractBPath}/checkout?previewBillLineKeys=${legacyPreview.previewBillLineKeys}`,
      expect.objectContaining({
        method: 'POST', body: expect.objectContaining({
          refundAccountName: roomB.counterpartyNameSnapshot, refundBankName: '中国工商银行', refundAccountNo: null,
        }),
      }),
    );
  });

  it.each([
    { entry: 'card', nextEntry: 'quick', conflict: false },
    { entry: 'list', nextEntry: 'list', conflict: true },
  ] as const)('#249 合租：从 $entry 取消后再由 $nextEntry 打开 B 房，不沿用 A 房账户', async ({ entry, nextEntry, conflict }) => {
    const message = '测试-勿用 结算账单已变化，请重新试算后再提交退房';
    const submit = vi.fn().mockRejectedValueOnce(new ApiClientError(409, 'CONFLICT', message));
    await openCheckout('JOINT', vi.fn().mockReturnValue(legacyPreview), submit, entry);
    await click(next);
    await fillRefundDraft();
    expect(refundInputs().map((input) => input.value)).toEqual(refundDraft);

    if (conflict) {
      await click(confirm);
      await advance();
      expect(host.textContent).toContain(message);
    } else {
      await click('上一步');
    }
    expect(host.textContent).toContain('步骤 1/2：退房清算试算');
    await click('取消');
    expect(host.textContent).not.toContain('步骤 1/2：退房清算试算');

    await openRoomCheckout(roomB, nextEntry);
    await click(next);
    expect(host.textContent).toContain(`步骤 2/2：确认退款银行账户 — 测试-勿用 房源 · ${roomB.roomNumber}`);
    expect(refundInputs().map((input) => input.value)).toEqual(['', '中国工商银行', '']);
  });

  it.each([
    { businessType: 'WHOLE', entry: 'card', nextEntry: 'card', finishA: 'submit' },
    { businessType: 'JOINT', entry: 'card', nextEntry: 'quick', finishA: 'cancel' },
    { businessType: 'JOINT', entry: 'list', nextEntry: 'list', finishA: 'cancel' },
    { businessType: 'JOINT', entry: 'operation', nextEntry: 'operation', finishA: 'cancelApplication' },
  ] as const)('#266 $businessType $entry → $nextEntry ($finishA)：B 房按默认日期试算并提交', async ({
    businessType, entry, nextEntry, finishA,
  }) => {
    const editedDate = '2032-01-15';
    const message = '测试-勿用 结算账单已变化，请重新试算后再提交退房';
    const submit = vi.fn().mockResolvedValue({ contractStatus: 'CHECKING_OUT' });
    if (finishA === 'submit') {
      submit.mockRejectedValueOnce(new ApiClientError(409, 'CONFLICT', message));
    }
    const trial = vi.fn().mockReturnValue({
      ...legacyPreview,
      ...(finishA === 'cancelApplication' && {
        latestWechatCheckout: {
          id: '测试-勿用-checkout-application-a',
          requestType: 'CHECKOUT',
          expectedDate: editedDate,
          reason: null,
          refundAccountName: null,
          refundBankName: null,
          refundBranchName: null,
          refundAccountMasked: null,
        },
      }),
    });
    const dateInput = () => {
      const label = Array.from(host.querySelectorAll('label')).find((el) => el.textContent === '实际退房日');
      const input = label?.parentElement?.querySelector('input[type="date"]');
      if (!(input instanceof HTMLInputElement)) throw new Error('找不到实际退房日');
      return input;
    };
    const previewRequest = (target: string, actualCheckoutDate: string) => [
      `${target}/checkout-preview`,
      expect.objectContaining({ method: 'POST', body: { actualCheckoutDate, adjustments: [] } }),
    ];

    await openCheckout(businessType, trial, submit, entry);
    expect(dateInput().value).toBe(date);
    if (finishA === 'cancelApplication') {
      await click('带入申请信息');
    } else {
      await act(async () => setInputValue(dateInput(), editedDate));
    }
    await advance();
    expect(dateInput().value).toBe(editedDate);
    expect(trialCalls()).toEqual([previewRequest(contractPath, date), previewRequest(contractPath, editedDate)]);
    await click(next);
    if (finishA === 'submit') {
      await click(confirm);
      await advance();
      expect(host.textContent).toContain(message);
      expect(host.textContent).toContain('步骤 1/2：退房清算试算');
      expect(dateInput().value).toBe(editedDate);
      expect(trialCalls()).toEqual([
        previewRequest(contractPath, date),
        previewRequest(contractPath, editedDate),
        previewRequest(contractPath, editedDate),
      ]);
      await click(next);
      await click(confirm);
      expect(submitCalls().map(([, init]) => init?.body?.actualCheckoutDate)).toEqual([editedDate, editedDate]);
      expect(host.textContent).toContain('已提交退房审批单');
    } else {
      await click('上一步');
      expect(dateInput().value).toBe(editedDate);
      await click('取消');
      expect(submitCalls()).toEqual([]);
    }
    expect(host.textContent).not.toContain('退房清算试算');
    expect(host.textContent).not.toContain('确认退款银行账户');

    // 提交场景跨 UTC 日再开 B，默认日期应按打开时计算。
    const roomBDate = finishA === 'submit' ? '2032-01-02' : date;
    vi.setSystemTime(new Date(`${roomBDate}T12:00:00Z`));
    await openRoomCheckout(roomB, nextEntry);
    expect(dateInput().value).toBe(roomBDate);
    expect(trialCalls(contractBPath)).toEqual([previewRequest(contractBPath, roomBDate)]);
    await click(next);
    await click(confirm);
    expect(mockState.apiRequest).toHaveBeenCalledWith(
      `${contractBPath}/checkout?previewBillLineKeys=${legacyPreview.previewBillLineKeys}`,
      expect.objectContaining({ method: 'POST', body: expect.objectContaining({ actualCheckoutDate: roomBDate }) }),
    );
  });

  it.each([
    { businessType: 'WHOLE', entry: 'list' },
    { businessType: 'JOINT', entry: 'quick' },
  ] as const)('#248 $businessType 旧版退房（$entry）：409 后重试算并回传新基线', async ({ businessType, entry }) => {
    const stale = 'a'.repeat(64);
    const fresh = 'b'.repeat(64);
    const message = '结算账单已变化，请重新试算后再提交退房';
    const trial = vi.fn()
      .mockReturnValueOnce({
        contractId, depositHeld: '95.00', proratedRentAmount: '0.00', unpaidBillsTotal: '100.00',
        netRefundOrCollect: '-5.00', settlementDirection: 'COLLECT_FROM_COUNTERPARTY', previewBillLineKeys: stale,
      })
      .mockReturnValueOnce({
        contractId, depositHeld: '95.00', proratedRentAmount: '0.00', unpaidBillsTotal: '90.00',
        netRefundOrCollect: '5.00', settlementDirection: 'PAY_TO_COUNTERPARTY', previewBillLineKeys: fresh,
      });
    const submit = vi.fn().mockRejectedValueOnce(new ApiClientError(409, 'CONFLICT', message))
      .mockResolvedValueOnce({ contractStatus: 'SETTLED_CLOSED' });
    await openCheckout(businessType, trial, submit, entry);
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应收 ¥5.00');
    await click(next);
    await click(confirm);
    await advance();
    expect(trialCalls()).toHaveLength(2);
    expect(host.textContent).toContain(message);
    expect(host.textContent).toContain('步骤 1/2：退房清算试算');
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应退 ¥5.00');
    await click(next);
    await click(confirm);
    expect(submitCalls()).toEqual([stale, fresh].map((key) => [
      `${checkoutPath}?previewBillLineKeys=${key}`,
      expect.objectContaining({
        method: 'POST', withIdempotency: true, body: {
          actualCheckoutDate: date, checkoutTypeCode: 'normal_expire', version: 3, adjustments: [],
          refundAccountName: '测试-勿用 租客', refundBankName: '中国工商银行', refundAccountNo: null,
        },
      }),
    ]));
  });

  it.each([
    { businessType: 'JOINT', lifecycleVersion: 2 },
    { businessType: 'WHOLE', lifecycleVersion: 1 },
  ] as const)('$businessType v$lifecycleVersion：清空 50 元扣款名称后，页面和确认请求都排除该行', async ({ businessType, lifecycleVersion }) => {
    const legacyKey = 'a'.repeat(64);
    const trial = vi.fn(({ adjustments }: { adjustments: unknown[] }) => ({
      contractId, depositHeld: '100.00', proratedRentAmount: '0.00', unpaidBillsTotal: '90.00',
      netRefundOrCollect: adjustments.length ? '-40.00' : '10.00',
      settlementDirection: adjustments.length ? 'COLLECT_FROM_COUNTERPARTY' : 'PAY_TO_COUNTERPARTY',
      previewBillLineKeys: lifecycleVersion === 2 ? keys : legacyKey,
      ...(lifecycleVersion === 2 && {
        lifecycleVersion,
        settlement: {
          refundLines: [depositLine('100.00')],
          deductLines: adjustments.length ? [debtLine('90.00'), adjustmentLine] : [debtLine('90.00')],
          moneyVisible: true,
        },
      }),
    }));
    await openCheckout(businessType, trial, vi.fn().mockResolvedValue({ contractStatus: 'CHECKING_OUT' }));
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应退 ¥10.00');
    await click('+ 添加加减项');
    const input = host.querySelector<HTMLInputElement>('input[aria-label="费用名称"]')!;
    await act(async () => setInputValue(input, ` ${adjustment.label} `));
    expect(buttonByText(host, next).disabled).toBe(true);
    await advance(400);
    await advance();
    expect(trialCalls().at(-1)).toEqual([`${contractPath}/checkout-preview`, expect.objectContaining({
      method: 'POST', body: { actualCheckoutDate: date, adjustments: [adjustment] },
    })]);
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应收 ¥40.00');

    await act(async () => setInputValue(input, '   '));
    expect(buttonByText(host, next).disabled).toBe(true);
    await advance(400);
    await advance();
    expect(trialCalls().at(-1)).toEqual([`${contractPath}/checkout-preview`, expect.objectContaining({
      method: 'POST', body: { actualCheckoutDate: date, adjustments: [] },
    })]);
    expect(host.textContent).toContain('费用名称为空的加减项不计入结算，也不会提交。');
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应退 ¥10.00');
    await click(next);
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应退 ¥10.00');
    await click(confirm);
    expect(submitCalls()).toEqual([[
      lifecycleVersion === 2 ? checkoutWithKeys : `${checkoutPath}?previewBillLineKeys=${legacyKey}`,
      expect.objectContaining({
        method: 'POST', body: {
          actualCheckoutDate: date, checkoutTypeCode: 'normal_expire', version: 3, adjustments: [],
          refundAccountName: '测试-勿用 租客', refundBankName: '中国工商银行', refundAccountNo: null,
          ...(lifecycleVersion === 2 && {
            settlementRefundLines: [depositLine('100.00')], settlementDeductLines: [debtLine('90.00')],
          }),
        },
      }),
    ]]);
  });

  it('v2 无默认账单行时保留空基线键；退费的名称、方向和规范化金额与试算提交相同', async () => {
    const refund = { label: '测试-勿用 退款', direction: 'REFUND', amount: '12.30' };
    const refundLine = {
      ...adjustmentLine, key: 'extra-refund-0', feeName: refund.label, side: refund.direction,
      amount: refund.amount, comment: refund.label,
    };
    const trial = vi.fn(({ adjustments }: { adjustments: unknown[] }) => ({
      contractId, depositHeld: '0.00', proratedRentAmount: '0.00', unpaidBillsTotal: '0.00',
      netRefundOrCollect: adjustments.length ? '12.30' : '0.00',
      settlementDirection: adjustments.length ? 'PAY_TO_COUNTERPARTY' : 'NONE',
      lifecycleVersion: 2, previewBillLineKeys: '',
      settlement: { refundLines: adjustments.length ? [refundLine] : [], deductLines: [], moneyVisible: true },
    }));
    await openCheckout('JOINT', trial, vi.fn().mockResolvedValue({ contractStatus: 'CHECKING_OUT' }));
    await click('+ 添加加减项');
    const feeInput = host.querySelector<HTMLInputElement>('input[aria-label="费用名称"]')!;
    const amountInput = feeInput.parentElement!.querySelectorAll('input')[1]!;
    await act(async () => {
      setInputValue(feeInput, ` ${refund.label} `);
      setInputValue(amountInput, '012.3');
    });
    await click('扣(-)');
    await act(async () => buttonByText(document.body, '退(+)').click());
    await advance(400);
    await advance();
    expect(trialCalls().at(-1)).toEqual([`${contractPath}/checkout-preview`, expect.objectContaining({
      method: 'POST', body: { actualCheckoutDate: date, adjustments: [refund] },
    })]);
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应退 ¥12.30');
    await click(next);
    expect(host.textContent).toContain('最终净退/应收 (含调整项)应退 ¥12.30');
    await click(confirm);
    expect(submitCalls()).toEqual([[`${checkoutPath}?previewBillLineKeys=`, expect.objectContaining({
      method: 'POST', body: expect.objectContaining({
        adjustments: [refund], settlementRefundLines: [refundLine], settlementDeductLines: [],
      }),
    })]]);
  });
});

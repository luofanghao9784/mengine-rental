// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import { RegisterLandlordModal } from './register-landlord-modal';

const detailState = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
const detailQueryError = vi.hoisted(() => ({
  isError: false,
  error: null as { status?: number; message?: string } | null,
}));
const authState = vi.hoisted(() => ({
  profile: null as { storeId?: string; workContext?: { currentWorkStoreId?: string } } | null,
}));
const workStoresState = vi.hoisted(() => ({
  data: [] as Array<{ id: string; storeName: string }>,
}));
const listQueryData = vi.hoisted(() => ({
  communities: undefined as Array<{ id: string; communityName: string }> | undefined,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: async () => undefined }),
  useQuery: (options: { queryKey?: unknown[] }) => {
    if (options.queryKey?.[0] === 'housing-landlord-detail') {
      if (detailQueryError.isError) {
        return {
          data: undefined,
          isError: true,
          error: detailQueryError.error,
          refetch: async () => undefined,
        };
      }
      return { data: detailState.current, isError: false, error: null, refetch: async () => undefined };
    }
    if (options.queryKey?.[0] === 'communities') {
      return {
        data: listQueryData.communities,
        isError: false,
        error: null,
        refetch: async () => undefined,
      };
    }
    return { data: undefined, isError: false, error: null, refetch: async () => undefined };
  },
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ profile: authState.profile }),
}));

vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({ data: workStoresState.data }),
}));

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(),
}));

function lateDetail(roomNumbers: string[], housingId: string) {
  return {
    id: housingId,
    storeId: 'store-1',
    groupId: null,
    communityId: 'community-1',
    communityName: '测试小区',
    businessType: 'CENTRALIZED',
    trustType: 'LEASED_FROM_LANDLORD',
    houseCode: 'JZ-1001',
    building: '1',
    unitName: '1',
    doorNumber: '项目',
    huxing: null,
    floorNumber: 1,
    totalFloors: 8,
    hasElevator: true,
    ownerFloorPrice: null,
    joePrice: null,
    extendType: null,
    extendLeaseDay: 0,
    extendRepairAmount: '0.00',
    salesmanMemberId: null,
    helperMemberId: null,
    butlerMemberId: null,
    landlordNature: 'PERSONAL',
    landlordName: '迟到草稿',
    landlordPhoneMasked: null,
    landlordIdCardMasked: null,
    enterpriseName: null,
    payeeAccount: null,
    propertyOwnershipMeta: null,
    utilityCardNumbers: null,
    deliveryItems: [],
    landlordContract: null,
    incompleteCentralizedProject: true,
    centralizedRoomTypesDraft: [
      {
        roomTypeName: '真实户型',
        pricingAmount: '2600.00',
        insideAreaSqm: '28.00',
        roomNumbers,
      },
    ],
    version: 1,
  };
}

const roomNumberSelector = 'input[placeholder="如 201, 202, 203"]';

function roomNumberInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(roomNumberSelector);
  if (!input) throw new Error('未找到房间号输入框');
  return input;
}

function addRoomTypeButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('button[data-testid="cent-add-room-type"]');
  if (!button) throw new Error('未找到添加房型按钮');
  return button;
}

describe('centralized wizard room types when landlord detail arrives late', () => {
  let container: HTMLDivElement;
  let root: Root;

  function renderModal(housingId: string) {
    act(() => {
      root.render(
        <RegisterLandlordModal
          open
          mode="create"
          defaultBusinessType="CENTRALIZED"
          continueCentralizedProject
          housingId={housingId}
          onClose={() => undefined}
          onSuccess={() => undefined}
        />,
      );
    });
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: vi.fn() },
      close: { configurable: true, value: vi.fn() },
    });
    detailState.current = null;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    detailState.current = null;
    vi.unstubAllGlobals();
  });

  it('hides room types while loading and fills the real draft when landlord detail arrives', () => {
    renderModal('housing-late');
    expect(container.querySelector('input')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe('正在加载房东信息，请稍候');

    detailState.current = lateDetail(['301', '302'], 'housing-late');
    renderModal('housing-late');

    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(roomNumberInput(container).value).toBe('301, 302');
    expect(container.textContent).toContain('第 2 步：集中式项目房型配置');
  });

  it('blocks adding room types during loading and allows editing the draft afterward', () => {
    renderModal('housing-edited');
    const addRoomType = addRoomTypeButton(container);
    expect(addRoomType.disabled).toBe(true);
    act(() => addRoomType.click());
    expect(container.querySelector(roomNumberSelector)).toBeNull();

    detailState.current = lateDetail(['501', '502'], 'housing-edited');
    renderModal('housing-edited');

    expect(addRoomTypeButton(container).disabled).toBe(false);
    expect(roomNumberInput(container).value).toBe('501, 502');
    setNativeValue(roomNumberInput(container), '401');
    expect(roomNumberInput(container).value).toBe('401');
  });

  it('blocks moving to step 3 until the landlord detail arrives', () => {
    renderModal('housing-step');
    const next = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('下一步：分配房间'),
    );
    if (!next) throw new Error('未找到下一步按钮');
    expect(next.disabled).toBe(true);
    act(() => next.click());
    expect(container.querySelector('h4')?.textContent).toBe('第 2 步：集中式项目房型配置');
    expect(container.textContent?.includes('第 3 步：集中式项目房间分配预览')).toBe(false);
    expect(container.querySelector(roomNumberSelector)).toBeNull();

    detailState.current = lateDetail(['301', '302'], 'housing-step');
    renderModal('housing-step');

    expect(next.disabled).toBe(false);
    act(() => next.click());
    expect(container.textContent).toContain('第 3 步：集中式项目房间分配预览');
    expect(container.textContent).not.toContain('第 2 步：集中式项目房型配置');
    expect(container.textContent).toContain('301');
    expect(container.textContent).not.toContain('201');
  });

  it('keeps room types added after the landlord detail arrives when the detail refreshes', () => {
    renderModal('housing-added');
    detailState.current = lateDetail(['501'], 'housing-added');
    renderModal('housing-added');

    act(() => addRoomTypeButton(container).click());
    expect(container.querySelectorAll(roomNumberSelector)).toHaveLength(2);

    detailState.current = lateDetail(['501', '502'], 'housing-added');
    renderModal('housing-added');

    const roomNumbers = Array.from(container.querySelectorAll<HTMLInputElement>(roomNumberSelector), (input) => input.value);
    expect(roomNumbers).toEqual(['501', '301, 302']);
  });

  it('opening a second project replaces the previous project room numbers', () => {
    detailState.current = lateDetail(['101'], 'housing-a');
    renderModal('housing-a');
    expect(roomNumberInput(container).value).toBe('101');

    detailState.current = null;
    renderModal('housing-b');
    detailState.current = lateDetail(['301', '302'], 'housing-b');
    renderModal('housing-b');

    expect(roomNumberInput(container).value).toBe('301, 302');
    expect(roomNumberInput(container).value).not.toContain('101');
  });
});

function ok<T>(data: T) {
  return {
    success: true as const,
    data,
    meta: { requestId: 'test', timestamp: '2026-11-28T00:00:00.000Z' },
  };
}

const emptyPreview = {
  stages: [],
  totalRent: '0.00',
  totalDeposit: '0.00',
  totalFreeRentDeduction: '0.00',
  totalRepairDeduction: '0.00',
  totalOtherAdd: '0.00',
  totalOtherDeduct: '0.00',
  totalPayable: '0.00',
  annualFreeRentDays: [],
  extendedEndDate: null,
  expendBillList: [],
};

function continueDetail(
  housingId: string,
  draft: Array<{ roomTypeName: string; pricingAmount: string; insideAreaSqm: string; roomNumbers: string[] }>,
  money: { joePrice: string; depositMoney: string },
) {
  return {
    id: housingId,
    storeId: 'store-1',
    groupId: null,
    communityId: 'community-1',
    communityName: '测试-勿用 小区A',
    businessType: 'CENTRALIZED',
    trustType: 'LEASED_FROM_LANDLORD',
    houseCode: 'JZ-1001',
    building: '1',
    unitName: '1',
    doorNumber: '项目',
    huxing: null,
    floorNumber: 1,
    totalFloors: 8,
    hasElevator: true,
    ownerFloorPrice: null,
    joePrice: money.joePrice,
    extendType: 1,
    extendLeaseDay: 30,
    extendRepairAmount: '0.00',
    salesmanMemberId: null,
    helperMemberId: null,
    butlerMemberId: null,
    landlordNature: 'PERSONAL',
    landlordName: '测试-勿用 张三',
    landlordPhoneMasked: '138****0000',
    landlordIdCardMasked: null,
    enterpriseName: null,
    payeeAccount: null,
    propertyOwnershipMeta: null,
    utilityCardNumbers: null,
    deliveryItems: [],
    incompleteCentralizedProject: true,
    centralizedRoomTypesDraft: draft,
    landlordContract: {
      id: 'contract-1',
      contractNo: 'HT-1001',
      hostingStartTime: '2027-01-01',
      hostingEndTime: '2027-12-31',
      rentPrice: money.joePrice,
      depositMoney: money.depositMoney,
      paymentMethod: 1,
      extendType: 1,
      extendLeaseDay: 30,
      extendRepairAmount: '0.00',
      freeRentType: 0,
      addType: 0,
    },
    version: 1,
  };
}

function resetContinueFixtures() {
  detailState.current = null;
  detailQueryError.isError = false;
  detailQueryError.error = null;
  authState.profile = null;
  workStoresState.data = [];
  listQueryData.communities = undefined;
  vi.mocked(apiRequest).mockReset();
}

function setNativeValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function inputByLabel(container: HTMLElement, labelText: string): HTMLInputElement {
  const label = Array.from(container.querySelectorAll('label')).find((item) => item.textContent?.includes(labelText));
  const input = label?.parentElement?.querySelector('input');
  if (!(input instanceof HTMLInputElement)) throw new Error(`未找到输入框：${labelText}`);
  return input;
}

async function clickButton(container: HTMLElement, text: string) {
  const button = Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.includes(text));
  if (!button) throw new Error(`未找到按钮：${text}`);
  await act(async () => {
    button.click();
  });
  return button as HTMLButtonElement;
}

function completeRegistrationCalls() {
  return vi.mocked(apiRequest).mock.calls.filter((call) => String(call[0]).includes('complete-centralized-registration'));
}

describe('续登集中式项目的加载、空草稿与权限响应', () => {
  let container: HTMLDivElement;
  let root: Root;

  function renderModal(props: { housingId?: string; continueCentralizedProject?: boolean; mode?: 'create' | 'edit' }) {
    act(() => {
      root.render(
        <RegisterLandlordModal
          open
          mode={props.mode ?? 'create'}
          defaultBusinessType="CENTRALIZED"
          continueCentralizedProject={props.continueCentralizedProject ?? false}
          housingId={props.housingId}
          onClose={() => undefined}
          onSuccess={() => undefined}
        />,
      );
    });
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: vi.fn() },
      close: { configurable: true, value: vi.fn() },
    });
    resetContinueFixtures();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetContinueFixtures();
    vi.unstubAllGlobals();
  });

  it('续登详情未返回时点到确认不调用完成登记，并提示正在加载房东信息', async () => {
    authState.profile = {
      storeId: 'store-a',
      workContext: { currentWorkStoreId: 'store-a' },
    };
    workStoresState.data = [{ id: 'store-a', storeName: '测试-勿用 门店A' }];
    listQueryData.communities = [{ id: 'community-a', communityName: '测试-勿用 小区A' }];
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (String(path).includes('next-code')) return ok({ nextHouseCode: 'JZ-9001' });
      if (String(path).includes('complete-centralized-registration')) return ok(emptyPreview);
      return ok({});
    });

    await act(async () => {
      root.render(
        <RegisterLandlordModal
          open
          mode="create"
          defaultBusinessType="CENTRALIZED"
          continueCentralizedProject
          housingId="housing-loading"
          onClose={() => undefined}
          onSuccess={() => undefined}
        />,
      );
    });

    await clickButton(container, '上一步');
    const selfOwned = Array.from(container.querySelectorAll('label')).find((label) => label.textContent?.includes('自持物业'));
    const radio = selfOwned?.querySelector('input');
    if (!(radio instanceof HTMLInputElement)) throw new Error('未找到自持物业');
    await act(async () => {
      radio.click();
    });
    const houseCode = inputByLabel(container, '房源编号');
    if (!houseCode.value) setNativeValue(houseCode, 'JZ-9001');

    await clickButton(container, '保存并下一步');
    if (container.textContent?.includes('下一步：分配房间')) {
      await clickButton(container, '下一步：分配房间');
    }
    if (Array.from(container.querySelectorAll('button')).some((button) => button.textContent?.includes('核对账单后保存'))) {
      await clickButton(container, '核对账单后保存');
    }
    if (Array.from(container.querySelectorAll('button')).some((button) => button.textContent?.includes('确认保存自持房源'))) {
      await clickButton(container, '确认保存自持房源');
    }

    expect(container.textContent).toContain('正在加载房东信息，请稍候');
    expect(completeRegistrationCalls()).toEqual([]);
  });

  it('续登详情草稿为空时房型列表为空，且不提交示例房号', async () => {
    detailState.current = continueDetail('housing-empty', [], { joePrice: '2600.00', depositMoney: '2600.00' });
    renderModal({ housingId: 'housing-empty', continueCentralizedProject: true });

    expect(container.querySelector('input[placeholder="如 201, 202, 203"]')).toBeNull();
    expect(container.textContent).not.toContain('201');
    expect(container.textContent).not.toContain('标准单间');

    await clickButton(container, '下一步：分配房间');
    expect(container.textContent).toContain('请至少配置一个房型及房间号');
    expect(completeRegistrationCalls()).toEqual([]);
  });

  it('续登详情带回草稿房号时只显示草稿，不显示示例房号', () => {
    detailState.current = continueDetail(
      'housing-draft',
      [{ roomTypeName: '测试-勿用 真实户型', pricingAmount: '2600.00', insideAreaSqm: '28.00', roomNumbers: ['301', '302'] }],
      { joePrice: '2600.00', depositMoney: '2600.00' },
    );
    renderModal({ housingId: 'housing-draft', continueCentralizedProject: true });

    expect(roomNumberInput(container).value).toBe('301, 302');
    expect(roomNumberInput(container).value).not.toContain('201');
    const nameInput = container.querySelector('input');
    expect(nameInput?.value).toBe('测试-勿用 真实户型');
  });

  it('创建模式打开第 2 步仍预填标准单间示例房型', async () => {
    authState.profile = {
      storeId: 'store-a',
      workContext: { currentWorkStoreId: 'store-a' },
    };
    workStoresState.data = [{ id: 'store-a', storeName: '测试-勿用 门店A' }];
    listQueryData.communities = [{ id: 'community-a', communityName: '测试-勿用 小区A' }];
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (String(path).includes('next-code')) return ok({ nextHouseCode: 'JZ-9001' });
      return ok({});
    });

    await act(async () => {
      root.render(
        <RegisterLandlordModal
          open
          mode="create"
          defaultBusinessType="CENTRALIZED"
          onClose={() => undefined}
          onSuccess={() => undefined}
        />,
      );
    });

    const selfOwned = Array.from(container.querySelectorAll('label')).find((label) => label.textContent?.includes('自持物业'));
    const radio = selfOwned?.querySelector('input');
    if (!(radio instanceof HTMLInputElement)) throw new Error('未找到自持物业');
    await act(async () => {
      radio.click();
    });
    const houseCode = inputByLabel(container, '房源编号');
    if (!houseCode.value) setNativeValue(houseCode, 'JZ-9001');
    await clickButton(container, '保存并下一步');

    expect(container.textContent).toContain('第 2 步：集中式项目房型配置');
    expect(roomNumberInput(container).value).toBe('201, 202, 203');
    const nameInputs = Array.from(container.querySelectorAll('input')).map((input) => input.value);
    expect(nameInputs).toContain('标准单间');
  });

  it('续登收房价格为掩码时原样显示，提交体不写回掩码也不带示例房号', async () => {
    detailState.current = continueDetail(
      'housing-mask',
      [{ roomTypeName: '测试-勿用 真实户型', pricingAmount: '2600.00', insideAreaSqm: '28.00', roomNumbers: ['301', '302'] }],
      { joePrice: '***', depositMoney: '***' },
    );
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (String(path).includes('preview')) return ok(emptyPreview);
      return ok({ id: 'housing-mask' });
    });
    renderModal({ housingId: 'housing-mask', continueCentralizedProject: true });

    expect(roomNumberInput(container).value).toBe('301, 302');
    await clickButton(container, '上一步');
    expect(inputByLabel(container, '收房价格').value).toBe('***');
    await clickButton(container, '保存并下一步');
    await clickButton(container, '下一步：分配房间');
    await clickButton(container, '核对账单后保存');
    expect(container.textContent).toContain('核对房东应付账单明细');
    await clickButton(container, '确认登记并生成账单');

    const complete = vi
      .mocked(apiRequest)
      .mock.calls.find((call) => String(call[0]) === '/api/v1/housings/housing-mask/complete-centralized-registration');
    expect(String(complete?.[0])).toBe('/api/v1/housings/housing-mask/complete-centralized-registration');
    const body = (complete?.[1] as { body?: { roomTypes?: unknown; joePrice?: unknown; depositMoney?: unknown } } | undefined)
      ?.body;
    expect(JSON.stringify(body)).not.toContain('***');
    expect(JSON.stringify(body)).not.toContain('201');
    expect(body?.joePrice).toBeUndefined();
    expect(body?.depositMoney).toBeUndefined();
    expect(body?.roomTypes).toEqual([
      {
        roomTypeName: '测试-勿用 真实户型',
        pricingAmount: '2600.00',
        insideAreaSqm: '28.00',
        roomNumbers: ['301', '302'],
      },
    ]);
  });

  it('续登房型租金为掩码时原样显示，确认不会把掩码提交成金额', async () => {
    detailState.current = continueDetail(
      'housing-price-mask',
      [{ roomTypeName: '测试-勿用 真实户型', pricingAmount: '***', insideAreaSqm: '28.00', roomNumbers: ['301', '302'] }],
      { joePrice: '2600.00', depositMoney: '2600.00' },
    );
    vi.mocked(apiRequest).mockImplementation(async () => ok(emptyPreview));
    renderModal({ housingId: 'housing-price-mask', continueCentralizedProject: true });

    expect(inputByLabel(container, '默认月租').value).toBe('***');
    expect(roomNumberInput(container).value).toBe('301, 302');
    await clickButton(container, '下一步：分配房间');
    await clickButton(container, '核对账单后保存');

    expect(container.textContent).toContain('金额已遮蔽，不能把掩码提交为房型租金');
    expect(completeRegistrationCalls()).toEqual([]);
    for (const call of vi.mocked(apiRequest).mock.calls) {
      expect(JSON.stringify(call[1] ?? {})).not.toContain('***');
      expect(JSON.stringify(call[1] ?? {})).not.toContain('2800.00');
      expect(JSON.stringify(call[1] ?? {})).not.toContain('2500.00');
    }
  });

  it.each([
    [404, '未找到该项目'],
    [403, '无权查看该项目'],
  ])('续登详情 %s 时显示加载失败，确认方向的按钮不可提交', async (status, detail) => {
    detailQueryError.isError = true;
    detailQueryError.error = { status, message: detail };
    vi.mocked(apiRequest).mockImplementation(async () => ok(emptyPreview));
    renderModal({ housingId: `housing-${status}`, continueCentralizedProject: true });

    expect(container.textContent).toContain('房东信息加载失败');
    expect(container.textContent).toContain(detail);
    expect(container.textContent).not.toContain('201, 202, 203');
    expect(container.querySelector('input[placeholder="如 201, 202, 203"]')).toBeNull();
    const forward = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('下一步：分配房间') || button.textContent?.includes('核对账单后保存'),
    );
    expect(forward).toBeInstanceOf(HTMLButtonElement);
    expect((forward as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      forward?.click();
    });
    expect(completeRegistrationCalls()).toEqual([]);
  });
});

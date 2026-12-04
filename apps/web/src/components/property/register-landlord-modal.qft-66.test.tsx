// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import {
  DECORATION_STATE_OPTIONS,
  HOUSING_TYPE_OPTIONS,
  LANDLORD_REPAIR_PLAN_AMOUNT_CONFIG,
  LANDLORD_REPAIR_PLAN_LABELS,
} from './property-labels';
import { RegisterLandlordModal, type RegisterLandlordModalProps } from './register-landlord-modal';

const authState = vi.hoisted(() => ({
  profile: null as { storeId?: string; workContext?: { currentWorkStoreId?: string } } | null,
}));
const workStoresState = vi.hoisted(() => ({
  data: [] as Array<{ id: string; storeName: string }>,
}));
const listQueryData = vi.hoisted(() => ({
  communities: undefined as Array<{ id: string; communityName: string }> | undefined,
  landlordDetail: undefined as Record<string, unknown> | undefined,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: async () => undefined }),
  useQuery: (options: { queryKey?: unknown[] }) => {
    if (options.queryKey?.[0] === 'communities') {
      return { data: listQueryData.communities, isError: false, error: null, refetch: async () => undefined };
    }
    if (options.queryKey?.[0] === 'housing-landlord-detail') {
      return { data: listQueryData.landlordDetail, isError: false, error: null, refetch: async () => undefined };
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

function ok<T>(data: T) {
  return {
    success: true as const,
    data,
    meta: { requestId: 'test', timestamp: '2026-11-29T00:00:00.000Z' },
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

function setNativeValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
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

async function chooseSelectOption(container: HTMLElement, ariaLabel: string, value: string) {
  const trigger = container.querySelector<HTMLButtonElement>(`button[aria-label="${ariaLabel}"]`);
  if (!trigger) throw new Error(`未找到下拉框：${ariaLabel}`);
  await act(async () => {
    trigger.click();
  });
  const option = document.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`);
  if (!option) throw new Error(`未找到下拉选项：${value}`);
  await act(async () => {
    option.click();
  });
}

function callsTo(pathFragment: string) {
  return vi.mocked(apiRequest).mock.calls.filter((call) => String(call[0]).includes(pathFragment));
}

const nextHouseCodes = new Map([
  ['WHOLE', 'MH-9001'],
  ['JOINT', 'HZ-9002'],
  ['CENTRALIZED', 'JZ-9003'],
]);

function nextCodeTargets() {
  return callsTo('/next-code?').map(([path]) =>
    Object.fromEntries(new URL(String(path), 'http://localhost').searchParams));
}

function pendingNextCode() {
  const pending = Promise.withResolvers<ReturnType<typeof ok<{ nextHouseCode: string }>>>();
  vi.mocked(apiRequest).mockImplementationOnce(() => pending.promise);
  return pending;
}

describe('登记房东 D06/D07 余项', () => {
  let container: HTMLDivElement;
  let root: Root;

  async function renderModal(props: Partial<RegisterLandlordModalProps> = {}) {
    await act(async () => {
      root.render(
        <RegisterLandlordModal
          open
          mode="create"
          onClose={() => undefined}
          onSuccess={() => undefined}
          {...props}
        />,
      );
    });
  }

  async function fillRequiredCreateFields() {
    const name = inputByLabel(container, '房东姓名');
    if (!name.value) setNativeValue(name, '测试-勿用 房东A');
    const phone = inputByLabel(container, '房东联系电话');
    if (!phone.value) setNativeValue(phone, '13800000000');
    const door = inputByLabel(container, '门牌号');
    if (!door.value) setNativeValue(door, '测试-勿用 1001');
  }

  async function expectCentralizedRegistration(houseCode: string) {
    await fillRequiredCreateFields();
    await clickButton(container, '保存并下一步');
    await clickButton(container, '下一步：分配房间');
    await clickButton(container, '核对账单后保存');
    expect(callsTo('/expend-bill-preview').at(-1)?.[1]?.body).toMatchObject({ houseCode });
    await clickButton(container, '确认登记并生成账单');
    expect(vi.mocked(apiRequest)).toHaveBeenCalledWith('/api/v1/housings/register',
      expect.objectContaining({ body: expect.objectContaining({ houseCode }) }));
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: vi.fn() },
      close: { configurable: true, value: vi.fn() },
    });
    authState.profile = {
      storeId: 'store-a',
      workContext: { currentWorkStoreId: 'store-a' },
    };
    workStoresState.data = [{ id: 'store-a', storeName: '测试-勿用 门店A' }];
    listQueryData.communities = [{ id: 'community-a', communityName: '测试-勿用 小区A' }];
    listQueryData.landlordDetail = undefined;
    vi.mocked(apiRequest).mockReset();
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (String(path).includes('/next-code?')) {
        const businessType = new URL(path, 'http://localhost').searchParams.get('businessType');
        return ok({ nextHouseCode: nextHouseCodes.get(businessType ?? '') });
      }
      if (String(path).includes('check-overlap')) {
        return ok({ hasOverlap: false, conflicts: [] });
      }
      if (String(path).includes('expend-bill-preview')) return ok(emptyPreview);
      if (String(path).includes('register-check')) return ok({});
      if (String(path).includes('/register')) return ok({ id: 'housing-1' });
      return ok({});
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('从关闭首次打开集中登记，只按集中取号并用于核对账单和最终登记', async () => {
    await renderModal({ open: false });
    expect(nextCodeTargets()).toEqual([]);
    await renderModal({ defaultBusinessType: 'CENTRALIZED' });
    expect(nextCodeTargets()).toEqual([{ storeId: 'store-a', businessType: 'CENTRALIZED' }]);
    expect(inputByLabel(container, '房源编号').value).toBe('JZ-9003');
    await expectCentralizedRegistration('JZ-9003');
  });

  it('从关闭首次打开集中登记，保存并结束提交集中编号', async () => {
    await renderModal({ open: false });
    await renderModal({ defaultBusinessType: 'CENTRALIZED' });
    await fillRequiredCreateFields();
    await clickButton(container, '保存并结束');
    expect(vi.mocked(apiRequest)).toHaveBeenCalledWith('/api/v1/housings/register-project',
      expect.objectContaining({ body: expect.objectContaining({ houseCode: 'JZ-9003' }) }));
  });

  it('从关闭首次打开合租登记，只按合租取号并用于核对账单和自持登记', async () => {
    await renderModal({ open: false });
    expect(nextCodeTargets()).toEqual([]);
    await renderModal({ defaultBusinessType: 'JOINT' });
    expect(nextCodeTargets()).toEqual([{ storeId: 'store-a', businessType: 'JOINT' }]);
    expect(inputByLabel(container, '房源编号').value).toBe('HZ-9002');
    await fillRequiredCreateFields();
    await clickButton(container, '核对账单后下一步');
    expect(callsTo('/expend-bill-preview').at(-1)?.[1]?.body).toMatchObject({ houseCode: 'HZ-9002' });
    await clickButton(container, '下一步：分配房间');
    expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path === '/api/v1/housings/register')).toBe(false);
    await clickButton(container, '上一步');

    const selfOwned = Array.from(container.querySelectorAll('label'))
      .find((label) => label.textContent?.includes('自持物业'))?.querySelector('input[type="radio"]');
    if (!(selfOwned instanceof HTMLInputElement)) throw new Error('未找到自持物业');
    act(() => selfOwned.click());
    await clickButton(container, '确认保存自持房源');
    expect(vi.mocked(apiRequest)).toHaveBeenCalledWith('/api/v1/housings/register',
      expect.objectContaining({ body: expect.objectContaining({ houseCode: 'HZ-9002' }) }));
  });

  it('从关闭首次打开整租登记，只按整租取号一次', async () => {
    await renderModal({ open: false });
    await renderModal();
    expect(nextCodeTargets()).toEqual([{ storeId: 'store-a', businessType: 'WHOLE' }]);
    expect(inputByLabel(container, '房源编号').value).toBe('MH-9001');
  });

  it('关闭整租后重开集中登记，旧取号不影响集中编号及提交', async () => {
    await renderModal({ open: false });
    const oldCode = pendingNextCode();
    await renderModal();
    await renderModal({ open: false });
    vi.mocked(apiRequest).mockClear();
    await renderModal({ defaultBusinessType: 'CENTRALIZED' });
    expect(nextCodeTargets()).toEqual([{ storeId: 'store-a', businessType: 'CENTRALIZED' }]);
    await act(async () => oldCode.resolve(ok({ nextHouseCode: 'MH-9001' })));
    expect(inputByLabel(container, '房源编号').value).toBe('JZ-9003');
    await expectCentralizedRegistration('JZ-9003');
  });

  it('工作门店晚到时，按本次打开的集中类型只取号一次', async () => {
    authState.profile = null;
    workStoresState.data = [];
    await renderModal({ open: false });
    await renderModal({ defaultBusinessType: 'CENTRALIZED' });
    expect(nextCodeTargets()).toEqual([]);
    workStoresState.data = [{ id: 'store-a', storeName: '测试-勿用 门店A' }];
    await renderModal({ defaultBusinessType: 'CENTRALIZED' });
    expect(nextCodeTargets()).toEqual([{ storeId: 'store-a', businessType: 'CENTRALIZED' }]);
    expect(inputByLabel(container, '房源编号').value).toBe('JZ-9003');
  });

  it('切换已选门店和业务类型后，只回填新取号', async () => {
    workStoresState.data.push({ id: 'store-b', storeName: '测试-勿用 门店B' });
    await renderModal();
    vi.mocked(apiRequest).mockClear();
    const storeCode = pendingNextCode();
    await chooseSelectOption(container, '所属店面', 'store-b');
    await clickButton(container, '合租');
    expect(nextCodeTargets()).toEqual([
      { storeId: 'store-b', businessType: 'WHOLE' },
      { storeId: 'store-b', businessType: 'JOINT' },
    ]);
    await act(async () => storeCode.resolve(ok({ nextHouseCode: 'MH-9004' })));
    expect(inputByLabel(container, '房源编号').value).toBe('HZ-9002');
  });

  it.each(['edit', 'perfect'] as const)('%s 模式只回显详情编号并禁用输入', async (mode) => {
    listQueryData.landlordDetail = {
      businessType: 'WHOLE', trustType: 'SELF_OWNED', storeId: 'store-a', communityId: 'community-a', houseCode: 'MH-9005',
      hasElevator: true,
    };
    await renderModal({ mode, housingId: 'housing-1' });
    expect(nextCodeTargets()).toEqual([]);
    const code = inputByLabel(container, '房源编号');
    expect(code.disabled).toBe(true);
    expect(code.value).toBe('MH-9005');
  });

  it('集中项目继续登记时不自动取号，详情编号也不受此前发出的取号影响', async () => {
    await renderModal({ open: false });
    const props = { defaultBusinessType: 'CENTRALIZED', continueCentralizedProject: true, housingId: 'housing-1' } as const;
    await renderModal(props);
    expect(nextCodeTargets()).toEqual([]);
    await clickButton(container, '上一步');
    const request = pendingNextCode();
    await act(async () => container.querySelector<HTMLButtonElement>('button[title="自动生成编号"]')!.click());
    listQueryData.landlordDetail = {
      businessType: 'CENTRALIZED', trustType: 'SELF_OWNED', storeId: 'store-a', communityId: 'community-a', houseCode: 'JZ-9006',
      hasElevator: true,
      incompleteCentralizedProject: true,
    };
    await renderModal(props);
    await act(async () => request.resolve(ok({ nextHouseCode: 'JZ-9003' })));
    await clickButton(container, '上一步');
    expect(inputByLabel(container, '房源编号').value).toBe('JZ-9006');
  });

  it('当前取号失败且未手填时回填对应类型的备用编号', async () => {
    await renderModal({ defaultBusinessType: 'CENTRALIZED' });
    const code = inputByLabel(container, '房源编号');
    setNativeValue(code, '测试-勿用-原编号');
    const request = pendingNextCode();
    await act(async () => container.querySelector<HTMLButtonElement>('button[title="自动生成编号"]')!.click());
    await act(async () => request.reject(new Error('测试-勿用-取号失败')));
    expect(code.value).toMatch(/^JZ-\d{4}$/);
  });

  it.each(['成功', '失败'])('自动编号请求晚到（%s）时，核对和最终登记仍使用后输入的编号', async outcome => {
    await renderModal();
    const manualCode = '测试-勿用-手填编号';
    const pending = Promise.withResolvers<ReturnType<typeof ok<{ nextHouseCode: string }>>>();
    vi.mocked(apiRequest).mockImplementationOnce(() => pending.promise);
    const generate = container.querySelector<HTMLButtonElement>('button[title="自动生成编号"]')!;
    act(() => generate.click());
    const code = inputByLabel(container, '房源编号');
    setNativeValue(code, manualCode);
    await act(async () => {
      if (outcome === '成功') pending.resolve(ok({ nextHouseCode: '测试-勿用-旧自动编号' }));
      else pending.reject(new Error('测试-勿用-取号失败'));
    });
    expect(code.value).toBe(manualCode);
    await fillRequiredCreateFields();
    await clickButton(container, '核对账单后保存');
    expect(callsTo('/expend-bill-preview').at(-1)?.[1]?.body).toMatchObject({ houseCode: manualCode });
    await clickButton(container, '确认登记并生成账单');
    expect(vi.mocked(apiRequest)).toHaveBeenCalledWith('/api/v1/housings/register',
      expect.objectContaining({ body: expect.objectContaining({ houseCode: manualCode }) }));
  });

  it('整租主按钮为「核对账单后保存」，合租为「核对账单后下一步」', async () => {
    await renderModal();
    expect(container.textContent).toContain('核对账单后保存');
    expect(container.textContent).not.toContain('核对账单后下一步');

    await clickButton(container, '合租');
    expect(container.textContent).toContain('核对账单后下一步');
    expect(container.textContent).toContain('1. 录入项目基本信息');
    expect(container.textContent).toContain('2. 分配房间');
    expect(container.textContent).toContain('（第 2 步待核）');
  });

  it('同址重叠只弹「系统提示」原文且仅「关闭」，不进预览、不继续保存', async () => {
    await renderModal();
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (String(path).includes('next-code')) return ok({ nextHouseCode: 'MH-9001' });
      if (String(path).includes('check-overlap')) {
        return ok({
          hasOverlap: true,
          conflicts: [{ houseCode: 'MH-0001', doorNumber: '1001', reason: '同一小区门牌号已存在有效房源' }],
        });
      }
      if (String(path).includes('expend-bill-preview')) return ok(emptyPreview);
      return ok({});
    });
    await fillRequiredCreateFields();
    await clickButton(container, '核对账单后保存');

    const notice = container.querySelector('[role="dialog"][aria-modal="true"]');
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain('系统提示');
    expect(notice?.textContent).toContain('该物业地址在整租中已存相同门牌号');
    expect(notice?.textContent).not.toContain('是否仍继续核对账单并录入');
    const noticeButtons = Array.from(notice?.querySelectorAll('button') ?? []);
    expect(noticeButtons).toHaveLength(1);
    expect(noticeButtons[0]?.textContent).toBe('关闭');

    expect(callsTo('expend-bill-preview')).toHaveLength(0);
    expect(callsTo('/api/v1/housings/register')).toHaveLength(0);
    expect(container.textContent).not.toContain('核对房东应付账单明细');
  });

  it('维修方案五种选项的单位和金额框禁用状态按规格联动', async () => {
    await renderModal();
    const cases: Array<{ type: string; label: string; unit: string; disabled: boolean }> = [
      { type: '1', label: '房东自行承担维修', unit: '元', disabled: true },
      { type: '2', label: '合同结束延长时间', unit: '天', disabled: false },
      { type: '3', label: '首次房租扣现金', unit: '元', disabled: false },
      { type: '4', label: '公司全部承担', unit: '元', disabled: true },
      { type: '5', label: '房东每年支付', unit: '元/年', disabled: false },
    ];
    for (const item of cases) {
      await chooseSelectOption(container, '维修方案', item.type);
      expect(container.textContent).toContain(item.label);
      const amount = container.querySelector<HTMLInputElement>('input[aria-label="维修方案金额"]');
      expect(amount).toBeInstanceOf(HTMLInputElement);
      expect(amount?.disabled).toBe(item.disabled);
      expect(amount?.parentElement?.textContent).toContain(item.unit);
    }

    expect(LANDLORD_REPAIR_PLAN_AMOUNT_CONFIG[1]).toEqual({ editable: false, unit: '元', field: 'amount' });
    expect(LANDLORD_REPAIR_PLAN_AMOUNT_CONFIG[5]).toEqual({ editable: true, unit: '元/年', field: 'amount' });
    expect(Object.keys(LANDLORD_REPAIR_PLAN_LABELS)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('禁用选项不提交金额，启用选项按对应口径提交', async () => {
    await renderModal();
    await fillRequiredCreateFields();

    await chooseSelectOption(container, '维修方案', '1');
    await clickButton(container, '核对账单后保存');
    const check1 = callsTo('register-check')[0];
    const body1 = (check1?.[1] as { body?: Record<string, unknown> } | undefined)?.body;
    expect(body1?.extendType).toBe(1);
    expect(body1?.extendRepairAmount).toBeUndefined();
    expect(body1?.extendLeaseDay).toBeUndefined();
    await clickButton(container, '返回修改条款');

    await chooseSelectOption(container, '维修方案', '2');
    const days = container.querySelector<HTMLInputElement>('input[aria-label="维修方案金额"]');
    if (days) setNativeValue(days, '15');
    await clickButton(container, '核对账单后保存');
    const preview2 = callsTo('expend-bill-preview').at(-1);
    const body2 = (preview2?.[1] as { body?: Record<string, unknown> } | undefined)?.body;
    expect(body2?.extendType).toBe(2);
    expect(body2?.extendLeaseDay).toBe(15);
    expect(body2?.extendRepairAmount).toBeUndefined();
    await clickButton(container, '返回修改条款');

    await chooseSelectOption(container, '维修方案', '5');
    const amount = container.querySelector<HTMLInputElement>('input[aria-label="维修方案金额"]');
    if (amount) setNativeValue(amount, '1200');
    await clickButton(container, '核对账单后保存');
    const preview5 = callsTo('expend-bill-preview').at(-1);
    const body5 = (preview5?.[1] as { body?: Record<string, unknown> } | undefined)?.body;
    expect(body5?.extendType).toBe(5);
    expect(body5?.extendRepairAmount).toBe('1200.00');
    expect(body5?.extendLeaseDay).toBeUndefined();
  });

  it('房屋类型只有毛坯房/简装房/改装房/精装房，装修状态选项不受影响', async () => {
    await renderModal();
    expect(HOUSING_TYPE_OPTIONS.map((option) => option.label)).toEqual(['毛坯房', '简装房', '改装房', '精装房']);
    expect(DECORATION_STATE_OPTIONS.map((option) => option.label)).toEqual(['精装', '简装', '毛坯', '新装待配置']);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="房屋类型"]');
    if (!trigger) throw new Error('未找到房屋类型下拉框');
    await act(async () => {
      trigger.click();
    });
    const labels = Array.from(document.querySelectorAll('[role="option"]'), (option) => option.textContent);
    expect(labels).toEqual(expect.arrayContaining(['毛坯房', '简装房', '改装房', '精装房']));
    expect(labels).not.toContain('住宅');
  });

  it('产权信息弹窗标题与已采字段存在，可添加多组产权人', async () => {
    await renderModal();
    await clickButton(container, '添加产权信息');
    const modal = container.querySelector('[role="dialog"][aria-modal="true"]');
    expect(modal?.textContent).toContain('产权信息');
    for (const label of [
      '坐落',
      '权属证明名称',
      '权属证明编号',
      '丘权号',
      '房屋买卖合同',
      '其他证明文件',
      '产权人',
      '联系电话',
      '证件名称',
      '证件号码',
      '产权证照片',
      '上传图片',
      '发布委托书',
      '上传委托书',
      '关闭',
      '确认',
    ]) {
      expect(modal?.textContent).toContain(label);
    }

    await clickButton(container, '添加产权人');
    expect(container.querySelector('input[aria-label="产权人2"]')).toBeInstanceOf(HTMLInputElement);
    expect(container.querySelector('input[aria-label="联系电话2"]')).toBeInstanceOf(HTMLInputElement);
    expect(container.querySelector('input[aria-label="证件名称2"]')).toBeInstanceOf(HTMLInputElement);
    expect(container.querySelector('input[aria-label="证件号码2"]')).toBeInstanceOf(HTMLInputElement);
  });
});

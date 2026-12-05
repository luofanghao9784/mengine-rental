// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdentityTypeCodeSchema, RegisterTenantSchema } from '@mengine/contracts';
import { previewTenantReceivableBillsQft, validatePaymentMethodAgainstLeaseTerm } from '@mengine/domain-rules';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { apiRequest } from '@/lib/api';
import { RegisterTenantModal } from './register-tenant-modal';

const queryState = vi.hoisted(() => ({
  defaultSets: {} as Record<string, unknown>,
  precheckOverride: null as Record<string, unknown> | null,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: async () => undefined }),
  useQuery: (options: { queryKey?: unknown[] }) => {
    if (options.queryKey?.[0] === 'room-sign-precheck') {
      return { data: queryState.precheckOverride ?? precheckFixture(), refetch: async () => undefined };
    }
    if (options.queryKey?.[0] === 'leasing-default-sets') {
      return { data: queryState.defaultSets };
    }
    return { data: undefined };
  },
}));

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(),
}));

function precheckFixture() {
  return {
    roomId: 'room-1',
    housingId: 'housing-1',
    businessType: 'JOINT',
    houseCode: 'JD-1001',
    roomNumber: '101',
    huxing: null,
    insideAreaSqm: null,
    totalAreaSqm: null,
    storeName: '测试-勿用 门店A',
    recordedAt: '2026-11-01',
    communityName: '测试-勿用 小区A',
    doorNumber: '1-1',
    leaseState: 'VACANT',
    isFrozen: false,
    canSign: true,
    blockers: [],
    warnings: [],
    landlordEndTime: null,
    propertyVerify: { required: false, verified: true, verifyNo: null, verifyStatus: 'PASSED' },
    availableDeposits: [],
    pricingAmount: '3000.00',
  };
}

function ok<T>(data: T) {
  return {
    success: true as const,
    data,
    meta: { requestId: 'test', timestamp: '2026-11-28T00:00:00.000Z' },
  };
}

const previewFixture = {
  totalStages: 4,
  totalAmount: '13000.00',
  totalRentAmount: '12000.00',
  depositAmount: '1000.00',
  otherDepositsTotal: '0.00',
  otherFeesTotal: '0.00',
  earnestDeduction: '0.00',
  couponDeduction: '0.00',
  depositBill: {
    name: '缴纳押金',
    startDate: '2026-12-01',
    endDate: '2027-11-30',
    dueDate: '2026-12-01',
    amount: '1000.00',
  },
  stages: [
    {
      payCount: 1,
      startDate: '2026-12-01',
      endDate: '2027-02-28',
      dueDate: '2026-12-01',
      freeRentDays: 0,
      grossRentAmount: '3000.00',
      netRentAmount: '3000.00',
      depositAmount: '0.00',
      earnestDeducted: '0.00',
      couponDeducted: '0.00',
      otherFeesAmount: '0.00',
      stageTotalAmount: '3000.00',
    },
    {
      payCount: 2,
      startDate: '2027-03-01',
      endDate: '2027-05-31',
      dueDate: '2027-02-14',
      freeRentDays: 0,
      grossRentAmount: '3000.00',
      netRentAmount: '3000.00',
      depositAmount: '0.00',
      earnestDeducted: '0.00',
      couponDeducted: '0.00',
      otherFeesAmount: '0.00',
      stageTotalAmount: '3000.00',
    },
  ],
};

function setNativeValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`未找到按钮：${text}`);
  return found as HTMLButtonElement;
}

async function clickButton(scope: ParentNode, text: string) {
  const button = buttonByText(scope, text);
  await act(async () => {
    button.click();
  });
}

function advanceDayInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('input[type="number"][min="0"][max="90"]');
  if (!input) throw new Error('未找到提前天数输入框');
  return input;
}

function comboboxByLabel(container: HTMLElement, labelText: string): HTMLButtonElement {
  const label = Array.from(container.querySelectorAll('label')).find((el) => el.textContent?.trim() === labelText);
  const group = label?.closest('div')?.parentElement;
  const trigger = group?.querySelector<HTMLButtonElement>('button[role="combobox"]');
  if (!trigger) throw new Error(`未找到下拉：${labelText}`);
  return trigger;
}

async function chooseOption(container: HTMLElement, labelText: string, optionText: string) {
  const trigger = comboboxByLabel(container, labelText);
  await act(async () => {
    trigger.click();
  });
  const option = Array.from(document.body.querySelectorAll('[role="option"]')).find(
    (el) => el.textContent?.trim() === optionText,
  );
  if (!option) throw new Error(`未找到选项：${optionText}`);
  await act(async () => {
    (option as HTMLElement).click();
  });
}

describe('第 5 批 6.5：登记租客表单（D02/D03/D04/D05）', () => {
  let container: HTMLDivElement;
  let root: Root;

  function renderModal(roomId = 'room-1') {
    act(() => {
      root.render(
        <RegisterTenantModal
          open
          mode="create"
          roomId={roomId}
          onClose={() => undefined}
          onSuccess={() => undefined}
        />,
      );
    });
  }

  function fillBasicIdentity(input: { idCard?: string; phone?: string } = {}) {
    setNativeValue(
      container.querySelector<HTMLInputElement>('input[placeholder="请输入真实姓名"]') as HTMLInputElement,
      '测试-勿用 张三',
    );
    setNativeValue(
      container.querySelector<HTMLInputElement>('input[placeholder="11位手机号"]') as HTMLInputElement,
      input.phone ?? '13800000000',
    );
    if (input.idCard !== undefined) {
      setNativeValue(
        container.querySelector<HTMLInputElement>('input[placeholder="请输入证件号（身份证自动解析年龄）"]') as HTMLInputElement,
        input.idCard,
      );
    }
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: vi.fn() },
      close: { configurable: true, value: vi.fn() },
    });
    queryState.defaultSets = {};
    queryState.precheckOverride = null;
    vi.mocked(apiRequest).mockReset();
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (String(path).includes('/contracts/preview-bills')) return ok(previewFixture);
      if (String(path) === '/api/v1/contracts/register-tenant') return ok({ id: 'contract-1' });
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

  it('D02 默认提前天数 15：无门店默认值时保持 15', async () => {
    renderModal();
    await act(async () => undefined);
    expect(advanceDayInput(container).value).toBe('15');
  });

  it('D02 有门店默认值（10）时用门店默认值覆盖', async () => {
    queryState.defaultSets = { tenantsAdvanceDays: 10 };
    renderModal();
    await act(async () => undefined);
    expect(advanceDayInput(container).value).toBe('10');
  });

  it('D03 录入层只有「核对账单」，没有保存按钮', async () => {
    renderModal();
    const labels = Array.from(container.querySelectorAll('button')).map((el) => el.textContent?.trim() ?? '');
    expect(labels).toContain('核对账单');
    expect(labels).not.toContain('保存租客');
    expect(labels).not.toContain('保存并打印合同');
    expect(labels).not.toContain('确认签约并生成账单');
  });

  it('D03 预览标题「生成账单」、底部按钮「返回修改 / 保存并打印合同 / 保存租客」', async () => {
    renderModal();
    fillBasicIdentity({ idCard: '11010519491231002X' });
    await clickButton(container, '核对账单');
    const preview = container.querySelector('[role="dialog"][aria-label="生成账单"]');
    expect(preview).toBeTruthy();
    expect(preview?.textContent).toContain('生成账单');
    const labels = Array.from(preview?.querySelectorAll('button') ?? []).map((el) => el.textContent?.trim() ?? '');
    expect(labels).toContain('返回修改');
    expect(labels).toContain('保存并打印合同');
    expect(labels).toContain('保存租客');
  });

  it('D03 录入层点取消提示原文与「取消 / 确认」按钮', async () => {
    renderModal();
    setNativeValue(
      container.querySelector<HTMLInputElement>('input[placeholder="请输入真实姓名"]') as HTMLInputElement,
      '测试-勿用 张三',
    );
    await clickButton(container, '取消');
    expect(container.textContent).toContain('租客信息还未保存，请确认是否关闭？');
    const buttons = Array.from(container.querySelectorAll('button')).map((el) => el.textContent?.trim() ?? '');
    expect(buttons).toContain('取消');
    expect(buttons).toContain('确认');
  });

  it('D04 证件类型 9 项及顺序', async () => {
    renderModal();
    const trigger = comboboxByLabel(container, '证件类型');
    await act(async () => {
      trigger.click();
    });
    const options = Array.from(document.body.querySelectorAll('[role="option"]')).map((el) =>
      el.textContent?.trim(),
    );
    expect(options).toEqual([
      '身份证',
      '港澳通行证',
      '台胞证',
      '护照',
      '社会保障卡',
      '户口簿',
      '临时居民身份证',
      '外国人永久居住证',
      '营业执照',
    ]);
  });

  it('D04 证件类型 value 与 IdentityTypeCodeSchema 枚举逐项一致', async () => {
    renderModal();
    const trigger = comboboxByLabel(container, '证件类型');
    await act(async () => {
      trigger.click();
    });
    const options = Array.from(document.body.querySelectorAll('[role="option"]')).map((el) => ({
      value: (el as HTMLElement).dataset.value ?? '',
      label: el.textContent?.trim() ?? '',
    }));
    expect(options.map((option) => option.value)).toEqual([...IdentityTypeCodeSchema.options]);
    expect(options.map((option) => option.label)).toEqual([
      '身份证',
      '港澳通行证',
      '台胞证',
      '护照',
      '社会保障卡',
      '户口簿',
      '临时居民身份证',
      '外国人永久居住证',
      '营业执照',
    ]);
  });

  it('D04 同住人证件类型下拉复用同一组枚举值，不再出现旧码', async () => {
    renderModal();
    const openCohabitants = Array.from(container.querySelectorAll('button')).find((el) =>
      el.textContent?.includes('网约人 / 同住人'),
    );
    if (!openCohabitants) throw new Error('未找到「网约人 / 同住人」按钮');
    await act(async () => {
      openCohabitants.click();
    });
    await clickButton(container, '新增同住人');
    const dialog = Array.from(container.querySelectorAll('[role="dialog"]')).find((el) =>
      el.textContent?.includes('同住人信息登记'),
    );
    const trigger = dialog?.querySelector<HTMLButtonElement>('button[role="combobox"]');
    if (!trigger) throw new Error('未找到同住人证件类型下拉');
    await act(async () => {
      trigger.click();
    });
    const values = Array.from(document.body.querySelectorAll('[role="option"]')).map(
      (el) => (el as HTMLElement).dataset.value ?? '',
    );
    expect(values).toEqual([...IdentityTypeCodeSchema.options]);
    expect(values).not.toContain('SOCIAL_SECURITY_CARD');
    expect(values).not.toContain('HOUSEHOLD_REGISTER');
    expect(values).not.toContain('TEMP_RESIDENT_ID');
    expect(values).not.toContain('FOREIGN_PERMIT');
  });

  it('D04 护照号 T00000000 不做 18 位校验并可进入预览', async () => {
    renderModal();
    fillBasicIdentity({ idCard: 'T00000000' });
    await chooseOption(container, '证件类型', '护照');
    await clickButton(container, '核对账单');
    expect(container.textContent).not.toContain('请输入正确的18位身份证号');
    expect(container.querySelector('[role="dialog"][aria-label="生成账单"]')).toBeTruthy();
  });

  it('D04 身份证错误号被拒绝并提示原文；空证件号提示 18 位', async () => {
    renderModal();
    fillBasicIdentity({ idCard: '123456789012345678' });
    await clickButton(container, '核对账单');
    expect(container.textContent).toContain('请输入正确的18位身份证号');

    await act(async () => root.unmount());
    root = createRoot(container);
    renderModal();
    fillBasicIdentity();
    await clickButton(container, '核对账单');
    expect(container.textContent).toContain('身份证号为18位数字');
  });

  it('D05 其他付费：初始不展示字段，勾选确认后出现', async () => {
    renderModal();
    expect(container.textContent).not.toContain('物管费');
    await clickButton(container, '添加租客其他付费项目');
    const chooser = container.querySelector('[role="dialog"][aria-label="租客付费信息设置（勾选显示）"]');
    expect(chooser).toBeTruthy();
    const optionLabels = Array.from(chooser?.querySelectorAll('label') ?? []).map((el) => el.textContent?.trim());
    expect(optionLabels).toEqual(['物管费', '服务费', '预存费', '中介费', '宽带费']);
    expect(chooser?.textContent).toContain('项目不够可跳转字典添加或修改');
    const feeOption = Array.from(chooser?.querySelectorAll('label') ?? []).find(
      (el) => el.textContent?.trim() === '物管费',
    );
    await act(async () => {
      (feeOption?.querySelector('input') as HTMLInputElement).click();
    });
    await clickButton(chooser as HTMLElement, '确认');
    expect(container.textContent).toContain('物管费');
  });

  async function fillManagementFee(value: string, method = '1') {
    renderModal();
    fillBasicIdentity({ idCard: '11010519491231002X' });
    return addManagementFee(value, method);
  }

  async function addManagementFee(value: string, method: string) {
    await clickButton(container, '添加租客其他付费项目');
    const chooser = container.querySelector<HTMLElement>('[aria-label="租客付费信息设置（勾选显示）"]')!;
    act(() => chooser.querySelector('input')!.click());
    await clickButton(chooser, '确认');
    const row = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === '物管费')!.parentElement!;
    await act(async () => row.querySelector<HTMLButtonElement>('[role="combobox"]')!.click());
    const option = document.body.querySelector<HTMLElement>(`[role="option"][data-value="${method}"]`);
    expect(option).toBeTruthy();
    act(() => option!.click());
    setNativeValue(row.querySelector('input')!, value);
    return row;
  }

  function requestBody(endpoint: string) {
    const call = vi.mocked(apiRequest).mock.calls.find(([url]) => url === `/api/v1/contracts/${endpoint}`);
    return call?.[1]?.body;
  }

  it.each([
    { path: '手勾', late: false, fee: false, total: '4100.00' },
    { path: '默认对齐后预检补回止日', late: true, fee: true, total: '4180.00' },
  ])('SKU-222 $path：登记和账单保留一个月', async ({ late, fee, total }) => {
    const roomId = '00000000-0000-4000-8000-000000000221';
    const housingId = '00000000-0000-4000-8000-000000000222';
    const end = '2027-02-27';
    const precheck = { ...precheckFixture(), roomId, housingId, pricingAmount: '3100.00' };
    queryState.precheckOverride = { ...precheck, landlordEndTime: late ? null : end };
    if (late) queryState.defaultSets = { alignLandlordExpireDate: true };
    renderModal(roomId);
    fillBasicIdentity({ idCard: '11010519491231002X' });

    const dateInput = (label: string) => {
      const field = [...container.querySelectorAll('label')].find((item) => item.textContent?.trim().endsWith(label));
      const input = field?.parentElement?.querySelector<HTMLInputElement>('input[type="date"]');
      if (!input) throw new Error(`未找到日期：${label}`);
      return input;
    };
    const startInput = dateInput('起租日期');
    const endInput = dateInput('到期日期');
    const termPanel = buttonByText(container, '3月').parentElement?.parentElement?.parentElement;
    const term = () => [...(termPanel?.querySelectorAll<HTMLInputElement>('input[type="number"]') ?? [])].map((el) => el.value);
    setNativeValue(startInput, '2027-01-28');
    setNativeValue(endInput, end);
    setNativeValue(startInput, '2027-01-31');
    expect(term()).toEqual(['0', '1', '0']);
    if (late) {
      queryState.precheckOverride = { ...precheck, landlordEndTime: end };
      renderModal(roomId);
    }
    const alignment = [...container.querySelectorAll('label')].find((el) => el.textContent?.includes(`对齐房东到期日 (${end})`))
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!alignment) throw new Error('未找到房东对齐复选框');
    if (!late) act(() => alignment.click());
    expect(alignment.checked).toBe(true);
    expect(endInput.value).toBe(end);
    const alignedTerm = term();
    act(() => alignment.click());
    expect(alignment.checked).toBe(false);
    const unalignedTerm = term();
    setNativeValue(startInput, '2027-01-28');

    await clickButton(container, '押一付一');
    const depositLabel = [...container.querySelectorAll('span')].find((el) => el.textContent === '押金 (元)');
    const depositInput = depositLabel?.parentElement?.parentElement?.querySelector<HTMLInputElement>('input');
    if (!depositInput) throw new Error('未找到押金输入框');
    setNativeValue(depositInput, '1000.00');
    if (fee) await addManagementFee('80.00', '4');

    vi.mocked(apiRequest).mockImplementation(async (path, options) => {
      if (!path.endsWith('/preview-bills')) return ok({ id: 'contract-1' });
      // 只替换 HTTP；试算使用弹窗实际发出的请求和生产账期规则。
      const result = previewTenantReceivableBillsQft(RegisterTenantSchema.parse(options?.body), true);
      return ok({
        totalStages: result.stages.length,
        totalAmount: result.totalReceivable,
        totalRentAmount: result.totalRent,
        depositAmount: result.totalDeposit,
        earnestDeduction: result.appliedEarnestDeduction,
        couponDeduction: result.appliedCouponAmount,
        depositBill: result.depositBill,
        stages: result.stages.map((stage) => ({
          ...stage,
          grossRentAmount: stage.grossRent,
          netRentAmount: stage.grossRent,
          earnestDeducted: stage.earnestDeduction,
          couponDeducted: stage.couponDeduction,
          otherFeesAmount: stage.otherFeeAdd,
          stageTotalAmount: stage.netPayableOrReceivable,
        })),
      });
    });
    await clickButton(container, '核对账单');
    const preview = container.querySelector('[role="dialog"][aria-label="生成账单"]');
    const feeErrors = [...container.querySelectorAll('span')].map((el) => el.textContent)
      .filter((text) => text?.startsWith('其他付费「物管费」的收费周期'));
    expect(feeErrors).toEqual([]);
    const expected = {
      leaseStarttime: '2027-01-28', leaseEndtime: end, limitYear: 0, limitMonth: 1, limitDay: 0,
      alignLandlord: false, leasePrice: '3100.00', depositMoney: '1000.00', paymentMethod: 1, advanceDay: 15,
      otherFees: fee ? [{ costName: '物管费', costMethod: 4, costMoney: '80.00' }] : [],
    };
    expect(requestBody('register-tenant/check')).toMatchObject(expected);
    expect(requestBody('preview-bills')).toMatchObject(expected);
    if (fee) {
      const { otherFees, limitYear, limitMonth, limitDay } = RegisterTenantSchema.parse(requestBody('preview-bills'));
      expect(validatePaymentMethodAgainstLeaseTerm({ ...otherFees[0], limitYear, limitMonth, limitDay }))
        .toEqual({ valid: true, leaseMonths: 1, requiredMonths: 1 });
    }
    const totalText = [...(preview?.querySelectorAll('span') ?? [])]
      .find((el) => el.textContent?.startsWith('应收合计：'))?.textContent;
    expect(totalText).toBe(`应收合计：¥${total}`);
    const rows = [...(preview?.querySelectorAll('tbody tr') ?? [])].map((row) =>
      [...row.querySelectorAll('td')].map((cell) => cell.textContent?.trim()));
    expect(rows).toEqual([
      ['缴纳押金', `2027-01-28 ~ ${end}`, '2027-01-28', '—', '¥1000.00', '—', '¥1000.00'],
      ['第 1 期', `2027-01-28 ~ ${end}`, '2027-01-28', '¥3100.00', fee ? '¥80.00' : '¥0.00', '-¥0.00', fee ? '¥3180.00' : '¥3100.00'],
    ]);
    await clickButton(container, '保存租客');
    expect(requestBody('register-tenant')).toMatchObject({
      ...expected, incomeList: [{ payCount: 1, startDate: '2027-01-28', endDate: end, dueDate: '2027-01-28', stageAmount: '3100.00' }],
    });
    expect(alignedTerm).toEqual(['0', '1', '0']);
    expect(unalignedTerm).toEqual(['0', '1', '0']);
  });

  it('#278 非法金额保留在勾选行，修正后核对与登记同收 86 元，分期仍传租金', async () => {
    const row = await fillManagementFee('86元');
    await clickButton(container, '核对账单');
    expect(row.textContent).toContain('物管费：金额格式无效');
    expect(row.querySelector('input')!.value).toBe('86元');
    expect(vi.mocked(apiRequest).mock.calls.filter(([url]) => url.includes('/contracts/'))).toHaveLength(0);
    await clickButton(container, '添加租客其他付费项目');
    const chooser = container.querySelector<HTMLElement>('[aria-label="租客付费信息设置（勾选显示）"]')!;
    expect(chooser.querySelector('input')!.checked).toBe(true);
    await clickButton(chooser, '确认');
    setNativeValue(row.querySelector('input')!, '86.00');
    vi.mocked(apiRequest).mockImplementation(async (url) => url.endsWith('/preview-bills')
      ? ok({ ...previewFixture, stages: [{ ...previewFixture.stages[0], otherFeesAmount: '86.00', stageTotalAmount: '3086.00' }] })
      : ok({ id: 'contract-1' }));
    await clickButton(container, '核对账单');
    await clickButton(container, '保存租客');
    const fees = [{ costName: '物管费', costMethod: 1, costMoney: '86.00' }];
    expect(requestBody('preview-bills')).toMatchObject({ otherFees: fees });
    expect(requestBody('register-tenant')).toMatchObject({ otherFees: fees, incomeList: [{ stageAmount: '3000.00' }] });
  });

  it.each([['', '1'], ['0.00', '1'], ['86.00', '0']])('#278 占位金额 %s 方式 %s 不进入请求', async (amount, method) => {
    await fillManagementFee(amount, method);
    await clickButton(container, '核对账单');
    await clickButton(container, '保存租客');
    expect(requestBody('preview-bills')).toMatchObject({ otherFees: [] });
    expect(requestBody('register-tenant')).toMatchObject({ otherFees: [] });
  });

  it('#278 规则分期毛租金不可见时，保留费用并让保存入口重建账期', async () => {
    await fillManagementFee('86.00');
    vi.mocked(apiRequest).mockImplementation(async (url) => url.endsWith('/preview-bills')
      ? ok({ ...previewFixture, stages: [{ ...previewFixture.stages[0], grossRentAmount: REDACTED_MONEY }] })
      : ok({ id: 'contract-1' }));
    await clickButton(container, '核对账单');
    await clickButton(container, '保存租客');
    const body = requestBody('register-tenant');
    expect(body).toMatchObject({ otherFees: [{ costMoney: '86.00' }] });
    expect(body).not.toHaveProperty('incomeList');
  });

  it('#278 带费的不规则手填表由服务端核对，保存保留原日期及租金', async () => {
    await fillManagementFee('86.00');
    const irregular = Array.from(container.querySelectorAll('label')).find((el) => el.textContent?.includes('不规则分期'))!;
    act(() => irregular.querySelector('input')!.click());
    await clickButton(container, '+ 添加期次');
    const inputs = buttonByText(container, '+ 添加期次').closest('fieldset')!.querySelectorAll('input');
    setNativeValue(inputs[2], '2026-12-08');
    setNativeValue(inputs[3], '321.09');
    const stage = { payCount: 1, startDate: inputs[0].value, endDate: inputs[1].value, dueDate: '2026-12-08', stageAmount: '321.09', freeRentDays: 0 };
    await clickButton(container, '核对账单');
    expect(requestBody('preview-bills')).toMatchObject({ paymentMethod: -1, irregularPayList: [stage] });
    await clickButton(container, '保存租客');
    expect(requestBody('register-tenant')).toMatchObject({ irregularPayList: [stage], incomeList: [stage] });
  });

  it('D05 其他信息：初始无字段，勾选确认后出现；再次打开可重新勾选', async () => {
    renderModal();
    expect(container.textContent).not.toContain('总水表底数');
    await clickButton(container, '添加租客其他信息项目');
    const chooser = container.querySelector('[role="dialog"][aria-label="租客其他信息设置（勾选显示）"]');
    expect(chooser).toBeTruthy();
    const optionLabels = Array.from(chooser?.querySelectorAll('label') ?? []).map((el) => el.textContent?.trim());
    expect(optionLabels).toEqual([
      '总水表底数',
      '总电表底数',
      '总气表底数',
      '总热水表底数',
      '分水表底数',
      '分电表底数',
      '入住人数',
      '性别',
      '年龄',
      '租客邮箱',
      '职业',
      'QQ/微信',
      '公司地址',
      '租客学历',
      '户籍地',
      '所在单位',
      '联系地址',
      '紧急联系人',
      '紧急联系电话',
      '首期支付金额',
    ]);
    const option = Array.from(chooser?.querySelectorAll('label') ?? []).find(
      (el) => el.textContent?.trim() === '总水表底数',
    );
    await act(async () => {
      (option?.querySelector('input') as HTMLInputElement).click();
    });
    await clickButton(chooser as HTMLElement, '确认');
    expect(container.textContent).toContain('总水表底数');

    await clickButton(container, '添加租客其他信息项目');
    const reopened = container.querySelector('[role="dialog"][aria-label="租客其他信息设置（勾选显示）"]');
    const checked = Array.from(reopened?.querySelectorAll('label') ?? [])
      .filter((el) => (el.querySelector('input') as HTMLInputElement).checked)
      .map((el) => el.textContent?.trim());
    expect(checked).toEqual(['总水表底数']);
  });

  it.each([
    { label: '签前驳回后抵扣剩余 700 元', billStatus: 'PENDING', paid: '1000.00', deductible: '700.00', due: '300.00' },
    { label: '未收款定金标记坏账后应收 1000 元', billStatus: 'BAD_DEBT', paid: '0.00', deductible: '0.00', due: '1000.00' },
  ])('不规则分期核对账单：$label', async ({ billStatus, paid, deductible, due }) => {
    queryState.precheckOverride = {
      ...precheckFixture(),
      pricingAmount: '0.00',
      availableDeposits: [
        {
          id: 'earnest-1',
          billCode: 'ZD-DJ-1',
          customerName: '测试-勿用 定金客',
          amount: '1000.00',
          paidAmount: paid,
          refundableAmount: deductible,
          billStatus,
          helperMemberId: null,
        },
      ],
    };
    renderModal();
    fillBasicIdentity({ idCard: '11010519491231002X' });

    const deductLabel = Array.from(container.querySelectorAll('label')).find((el) =>
      el.textContent?.includes('自动抵扣定金'),
    );
    expect(deductLabel).toBeTruthy();
    expect((deductLabel?.querySelector('input') as HTMLInputElement).checked).toBe(true);

    const irregularLabel = Array.from(container.querySelectorAll('label')).find((el) =>
      el.textContent?.includes('不规则分期'),
    );
    expect(irregularLabel).toBeTruthy();
    await act(async () => {
      (irregularLabel?.querySelector('input') as HTMLInputElement).click();
    });

    await clickButton(container, '+ 添加期次');
    const heading = Array.from(container.querySelectorAll('span')).find(
      (el) => el.textContent?.trim() === '自定义不规则分期收款计划',
    );
    const amountInput = Array.from(heading?.parentElement?.parentElement?.querySelectorAll('input') ?? []).find(
      (el) => el.type !== 'date',
    );
    expect(amountInput).toBeTruthy();
    setNativeValue(amountInput as HTMLInputElement, '1000.00');

    await clickButton(container, '核对账单');
    expect(container.textContent).toContain(`定金抵扣：¥${deductible}`);
    const firstStageRow = Array.from(container.querySelectorAll('tbody tr')).find((row) =>
      row.textContent?.includes('第 1 期'),
    );
    const cells = Array.from(firstStageRow?.querySelectorAll('td') ?? []).map((cell) => cell.textContent?.trim());
    expect(cells[3]).toBe('¥1000.00');
    expect(cells[4]).toBe('¥0.00');
    expect(cells[5]).toBe(`-¥${deductible}`);
    expect(cells[6]).toBe(`¥${due}`);
  });
});

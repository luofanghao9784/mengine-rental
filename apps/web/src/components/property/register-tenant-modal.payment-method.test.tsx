// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import { RegisterTenantModal } from './register-tenant-modal';

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: async () => undefined }),
  useQuery: (options: { queryKey?: unknown[] }) => {
    if (options.queryKey?.[0] === 'room-sign-precheck') {
      return { data: precheckFixture(), refetch: async () => undefined };
    }
    if (options.queryKey?.[0] === 'leasing-default-sets') {
      return { data: {} };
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

const fullPaymentPreview = {
  totalStages: 1,
  totalAmount: '39000.00',
  totalRentAmount: '36000.00',
  depositAmount: '3000.00',
  otherDepositsTotal: '0.00',
  otherFeesTotal: '0.00',
  earnestDeduction: '0.00',
  couponDeduction: '0.00',
  depositBill: {
    name: '缴纳押金',
    startDate: '2026-12-01',
    endDate: '2027-11-30',
    dueDate: '2026-12-01',
    amount: '3000.00',
  },
  stages: [
    {
      payCount: 1,
      startDate: '2026-12-01',
      endDate: '2027-11-30',
      dueDate: '2026-12-01',
      freeRentDays: 0,
      grossRentAmount: '36000.00',
      netRentAmount: '36000.00',
      depositAmount: '0.00',
      earnestDeducted: '0.00',
      couponDeducted: '0.00',
      otherFeesAmount: '0.00',
      stageTotalAmount: '36000.00',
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
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.includes(text));
  if (!found) throw new Error(`未找到按钮：${text}`);
  return found as HTMLButtonElement;
}

async function clickButton(scope: ParentNode, text: string) {
  const button = buttonByText(scope, text);
  await act(async () => {
    button.click();
  });
}

/** 付款方式下拉在该分组内，按「付款方式」标签定位，避免误选其他下拉。 */
function paymentMethodCombobox(container: HTMLElement): HTMLButtonElement {
  const label = Array.from(container.querySelectorAll('span')).find((el) => el.textContent?.trim() === '付款方式');
  const group = label?.closest('div')?.parentElement;
  const trigger = group?.querySelector<HTMLButtonElement>('button[role="combobox"]');
  if (!trigger) throw new Error('未找到付款方式下拉');
  return trigger;
}

describe('登记租客弹窗的缴费方式提交值', () => {
  let container: HTMLDivElement;
  let root: Root;

  function renderModal() {
    act(() => {
      root.render(
        <RegisterTenantModal
          open
          mode="create"
          roomId="room-1"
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
    vi.mocked(apiRequest).mockReset();
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (String(path).includes('/contracts/preview-bills')) return ok(fullPaymentPreview);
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

  it('选「全额支付」核对账单并提交时，请求体 paymentMethod 为 0 而不是 1', async () => {
    renderModal();

    const combobox = paymentMethodCombobox(container);
    expect(combobox.textContent?.trim()).toBe('月付');

    await act(async () => {
      combobox.click();
    });
    const fullPaymentOption = Array.from(container.querySelectorAll('[role="option"]')).find((el) =>
      el.textContent?.includes('全额支付'),
    );
    if (!fullPaymentOption) throw new Error('未找到「全额支付」选项');
    await act(async () => {
      (fullPaymentOption as HTMLElement).click();
    });
    expect(paymentMethodCombobox(container).textContent?.trim()).toBe('全额支付');

    setNativeValue(
      container.querySelector<HTMLInputElement>('input[placeholder="请输入真实姓名"]') as HTMLInputElement,
      '测试-勿用 张三',
    );
    setNativeValue(
      container.querySelector<HTMLInputElement>('input[placeholder="11位手机号"]') as HTMLInputElement,
      '13800000000',
    );
    setNativeValue(
      container.querySelector<HTMLInputElement>('input[placeholder="请输入证件号（身份证自动解析年龄）"]') as HTMLInputElement,
      '11010519491231002X',
    );

    await clickButton(container, '核对账单');
    const rows = container.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    const depositCells = Array.from(rows[0]?.querySelectorAll('td') ?? []).map((td) => td.textContent?.trim());
    expect(depositCells).toEqual([
      '缴纳押金',
      '2026-12-01 ~ 2027-11-30',
      '2026-12-01',
      '—',
      '¥3000.00',
      '—',
      '¥3000.00',
    ]);

    await clickButton(container, '保存租客');

    const registerCall = vi
      .mocked(apiRequest)
      .mock.calls.find((call) => String(call[0]) === '/api/v1/contracts/register-tenant');
    if (!registerCall) throw new Error('未提交租客登记请求');
    const body = (registerCall[1] as { body?: { paymentMethod?: unknown } } | undefined)?.body;
    expect(body?.paymentMethod).toBe(0);
  });

  it('预览列表第一行显示「缴纳押金」；无押金权限时金额显示 ***', async () => {
    vi.mocked(apiRequest).mockImplementation(async (path: string) => {
      if (String(path).includes('/contracts/preview-bills')) {
        return ok({
          ...fullPaymentPreview,
          depositAmount: '***',
          depositBill: { ...fullPaymentPreview.depositBill, amount: '***' },
        });
      }
      return ok({});
    });
    renderModal();
    setNativeValue(
      container.querySelector<HTMLInputElement>('input[placeholder="请输入真实姓名"]') as HTMLInputElement,
      '测试-勿用 张三',
    );
    setNativeValue(
      container.querySelector<HTMLInputElement>('input[placeholder="11位手机号"]') as HTMLInputElement,
      '13800000001',
    );
    setNativeValue(
      container.querySelector<HTMLInputElement>('input[placeholder="请输入证件号（身份证自动解析年龄）"]') as HTMLInputElement,
      '11010519491231002X',
    );
    await clickButton(container, '核对账单');
    const rows = container.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(2);
    const depositCells = Array.from(rows[0]?.querySelectorAll('td') ?? []).map((td) => td.textContent?.trim());
    expect(depositCells).toEqual([
      '缴纳押金',
      '2026-12-01 ~ 2027-11-30',
      '2026-12-01',
      '—',
      '***',
      '—',
      '***',
    ]);
  });
});

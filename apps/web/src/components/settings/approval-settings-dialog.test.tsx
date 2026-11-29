// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AFTER_AUDIT_HINT,
  APPROVAL_ORDER_LABELS,
  APPROVAL_SCAN_TABS,
  APPROVAL_SETTINGS_MAIN_TABS,
  APPROVAL_SETTINGS_SUB_TABS,
  APPROVER_OPTIONS,
  ApprovalBusinessClassTabs,
  ApprovalSettingsDialog,
  BEFORE_AUDIT_HINT,
  CHECKOUT_AUDIT_HINT,
  SCAN_AUDIT_HINT,
  approvalGateSaveBody,
} from './approval-settings-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
}));

const GATES = {
  tenantsBefore: false,
  housingBefore: false,
  tenantsAfter: false,
  housingAfter: false,
  tenantCheckout: false,
  landlordCheckout: false,
};

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

function texts(scope: ParentNode, selector: string): string[] {
  return Array.from(scope.querySelectorAll(selector)).map((el) => el.textContent?.trim() ?? '');
}

function paragraphByText(scope: ParentNode, text: string): HTMLParagraphElement {
  const found = Array.from(scope.querySelectorAll('p')).find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`找不到段落：${text}`);
  return found as HTMLParagraphElement;
}

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe('审批设置弹窗', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    apiRequest.mockReset();
  });

  it('一级/二级页签按 F5-3 原文，保存只提交当前已接线子 tab 的键', async () => {
    apiRequest.mockResolvedValue({ data: GATES });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const onSaved = vi.fn();
    act(() => {
      root?.render(<ApprovalSettingsDialog open onClose={() => undefined} onSaved={onSaved} />);
    });
    await settle();

    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(apiRequest.mock.calls[0]?.[0]).toBe('/api/v1/contract-gates');
    expect(texts(container, '[data-testid="approval-settings-main-tab"]')).toEqual([
      '开启审批设置',
      '审批扫描设置',
      '审批排序',
    ]);
    expect(texts(container, '[data-testid="approval-settings-sub-tab"]')).toEqual([
      '租前租后审核',
      '退房审核设置',
      '代金券审批设置',
      '交割单审批设置',
      '定金审批设置',
      '操作日志',
    ]);
    expect(paragraphByText(container, BEFORE_AUDIT_HINT).textContent).toBe(
      '开启后，在未审核通过情况下，该房源或租客的“生成合同”功能和“应收或应支房租”将无法操作。',
    );
    expect(paragraphByText(container, AFTER_AUDIT_HINT).textContent).toBe(
      '开启后，在超过30天都还未审核通过的情况下，系统会自动禁止该房间收/支房租、转续租办理操作，提醒审核人审核。',
    );
    for (const option of APPROVER_OPTIONS) {
      expect(container.querySelector(`input[aria-label="housingBefore-审批人-${option}"]`)).toBeInstanceOf(HTMLInputElement);
    }
    expect(container.querySelector('input[aria-label="housingBefore-审批人-开启发送待办"]')).toBeInstanceOf(HTMLInputElement);
    expect(container.querySelector('input[aria-label="housingAfter-审批人-开启发送待办"]')).toBeNull();

    const callsBeforeIdle = apiRequest.mock.calls.length;
    await act(async () => {
      buttonByText(container!, '代金券审批设置').click();
    });
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await act(async () => {
      buttonByText(container!, '审批扫描设置').click();
    });
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await act(async () => {
      buttonByText(container!, '审批排序').click();
    });
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    expect(apiRequest.mock.calls.length).toBe(callsBeforeIdle);
    expect(onSaved).not.toHaveBeenCalled();

    await act(async () => {
      buttonByText(container!, '开启审批设置').click();
    });
    await act(async () => {
      buttonByText(container!, '租前租后审核').click();
    });
    const tenantBefore = container.querySelector('input[aria-label="启用租客租前审核"]') as HTMLInputElement;
    expect(tenantBefore.checked).toBe(false);
    await act(async () => {
      tenantBefore.click();
    });
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await settle();
    const beforeAfterCall = apiRequest.mock.calls.find((call) => call[1]?.method === 'PATCH' && call[1]?.body?.tenantsBefore === true);
    expect(beforeAfterCall?.[1]?.body).toEqual({
      housingBefore: false,
      tenantsBefore: true,
      housingAfter: false,
      tenantsAfter: false,
    });
    expect(Object.keys(beforeAfterCall?.[1]?.body as object).sort()).toEqual([
      'housingAfter',
      'housingBefore',
      'tenantsAfter',
      'tenantsBefore',
    ]);

    await act(async () => {
      buttonByText(container!, '退房审核设置').click();
    });
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    await settle();
    const checkoutCall = apiRequest.mock.calls.filter((call) => call[1]?.method === 'PATCH').at(-1);
    expect(checkoutCall?.[1]?.body).toEqual({
      tenantCheckout: false,
      landlordCheckout: false,
    });
    expect(onSaved).toHaveBeenNthCalledWith(1, '已保存租前租后审核开关');
    expect(onSaved).toHaveBeenNthCalledWith(2, '已保存退房审核设置');
    expect(approvalGateSaveBody('COUPON', GATES)).toBeNull();
    expect(approvalGateSaveBody('DELIVERY', GATES)).toBeNull();
    expect(approvalGateSaveBody('EARNEST', GATES)).toBeNull();
    expect(approvalGateSaveBody('LOG', GATES)).toBeNull();
    expect(buttonByText(container!, '关闭')).toBeInstanceOf(HTMLButtonElement);
    expect(APPROVAL_SETTINGS_MAIN_TABS.map((tab) => tab.label)).toEqual(['开启审批设置', '审批扫描设置', '审批排序']);
    expect(APPROVAL_SETTINGS_SUB_TABS.map((tab) => tab.label)).toEqual([
      '租前租后审核',
      '退房审核设置',
      '代金券审批设置',
      '交割单审批设置',
      '定金审批设置',
      '操作日志',
    ]);
  });

  it('整租合租类和集中类两个入口可切换，文案不带待采集', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    function Harness() {
      const [value, setValue] = useState<'WHOLE_JOINT' | 'CENTRALIZED'>('WHOLE_JOINT');
      return <ApprovalBusinessClassTabs value={value} onChange={setValue} />;
    }
    act(() => {
      root?.render(<Harness />);
    });
    expect(buttonByText(container, '整租合租类').getAttribute('aria-pressed')).toBe('true');
    const pendingLabels = Array.from(container.querySelectorAll('button')).filter((el) =>
      (el.textContent ?? '').includes('待采集'),
    );
    expect(pendingLabels).toEqual([]);
    act(() => {
      buttonByText(container!, '集中类').click();
    });
    expect(buttonByText(container, '集中类').getAttribute('aria-pressed')).toBe('true');
    expect(buttonByText(container, '整租合租类').getAttribute('aria-pressed')).toBe('false');
  });

  it('审批扫描默认租客退房审核，其余 8 个子页签标待采集且保存不发请求', async () => {
    apiRequest.mockResolvedValue({ data: GATES });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<ApprovalSettingsDialog open onClose={() => undefined} onSaved={() => undefined} />);
    });
    await settle();
    await act(async () => {
      buttonByText(container!, '审批扫描设置').click();
    });
    expect(texts(container, '[data-testid="approval-scan-tab"]')).toEqual([...APPROVAL_SCAN_TABS]);
    expect(paragraphByText(container, SCAN_AUDIT_HINT).textContent).toBe(
      '设置好参考值后，系统会自动将被审核的关键数据与此处设置的值进行比对，展示扫描结果，用作审核依据。',
    );
    for (const label of [
      '退还租客租金大于',
      '退还租客预存费大于',
      '清洁费低于',
      '上传水电底数照片少于',
      '上传退房照片少于',
      '退还租客押金大于',
      '退还租客租金大于',
      '退还租客预存水电费大于',
    ]) {
      expect(container.querySelector(`input[aria-label="${label}"]`)).toBeInstanceOf(HTMLInputElement);
    }
    for (const label of [
      '未结算水电气费【水电气费全为0】视为异常',
      '未结算物业费【物业费为0】视为异常',
      '有超期房租未计算或少算视为异常',
      '没有填写水电气止数视为异常',
    ]) {
      expect(container.querySelector(`input[aria-label="${label}"]`)).toBeInstanceOf(HTMLInputElement);
    }
    expect(paragraphByText(container, '有应退金额视为异常').textContent).toBe('有应退金额视为异常');

    const callsBefore = apiRequest.mock.calls.length;
    await act(async () => {
      buttonByText(container!, '租客新签合同审核').click();
    });
    expect(container!.querySelector('[data-testid="scan-placeholder"]')?.textContent?.trim()).toBe('该子页签待采集');
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    expect(apiRequest.mock.calls.length).toBe(callsBefore);
  });

  it('审批排序按 F4 同组 10 项列出序号 1–10，未保存到接口', async () => {
    apiRequest.mockResolvedValue({ data: GATES });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<ApprovalSettingsDialog open onClose={() => undefined} onSaved={() => undefined} />);
    });
    await settle();
    await act(async () => {
      buttonByText(container!, '审批排序').click();
    });
    const items = Array.from(container.querySelectorAll('[data-testid="approval-order-item"]'));
    expect(items.length).toBe(10);
    expect(items.map((item) => item.querySelectorAll('span')[2]?.textContent)).toEqual(APPROVAL_ORDER_LABELS);
    expect(items.map((item) => item.querySelectorAll('span')[0]?.textContent)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
    ]);
    const callsBefore = apiRequest.mock.calls.length;
    await act(async () => {
      buttonByText(container!, '保存').click();
    });
    expect(apiRequest.mock.calls.length).toBe(callsBefore);
  });

  it('交割单设置原样记录已勾选与业务页提示差异；退房说明与操作日志为已采原文', async () => {
    apiRequest.mockResolvedValue({ data: GATES });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<ApprovalSettingsDialog open onClose={() => undefined} onSaved={() => undefined} />);
    });
    await settle();

    await act(async () => {
      buttonByText(container!, '退房审核设置').click();
    });
    expect(paragraphByText(container, CHECKOUT_AUDIT_HINT).textContent).toBe(
      '启用退房审批后，员工点击退房后该房屋仍然为出租状态，审批人查看结算没有问题后点击审核通过，该房才会变为退房状态。',
    );
    expect(container.querySelector('input[aria-label="开启退房审批通过后才可发起退房单签字"]')).toBeInstanceOf(HTMLInputElement);

    await act(async () => {
      buttonByText(container!, '交割单审批设置').click();
    });
    const deliverySwitch = container.querySelector('input[aria-label="是否启用交割单审批"]') as HTMLInputElement;
    expect(deliverySwitch.checked).toBe(true);
    expect(deliverySwitch.disabled).toBe(true);

    await act(async () => {
      buttonByText(container!, '操作日志').click();
    });
    const objectSelect = container.querySelector('select[aria-label="操作对象筛选"]') as HTMLSelectElement;
    expect(Array.from(objectSelect.options).map((option) => option.textContent)).toEqual([
      '全部',
      '租前租后审核',
      '退房审核设置',
      '代金券审核设置',
      '交割单审核设置',
      '定金审批设置',
    ]);
    expect(container.querySelector('input[aria-label="操作日志统计时间开始"]')).toBeInstanceOf(HTMLInputElement);
    expect(container.querySelector('[data-testid="operation-log-empty"]')?.textContent?.trim()).toBe('暂无操作日志记录');
  });

  it('读取成功之前和读取失败时不能保存', async () => {
    let release: (value: { data: typeof GATES }) => void = () => undefined;
    apiRequest.mockImplementation(() => new Promise((resolve) => {
      release = resolve;
    }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<ApprovalSettingsDialog open onClose={() => undefined} onSaved={() => undefined} />);
    });
    const saveWhileLoading = buttonByText(container, '保存');
    expect(saveWhileLoading.disabled).toBe(true);
    await act(async () => {
      saveWhileLoading.click();
    });
    expect(apiRequest.mock.calls.filter((call) => call[1]?.method === 'PATCH')).toHaveLength(0);
    await act(async () => {
      release({ data: GATES });
    });
    await settle();
    expect(buttonByText(container, '保存').disabled).toBe(false);

    act(() => {
      root?.render(null);
    });
    apiRequest.mockReset();
    apiRequest.mockRejectedValue(new Error('读取审批开关失败'));
    act(() => {
      root?.render(<ApprovalSettingsDialog open onClose={() => undefined} onSaved={() => undefined} />);
    });
    await settle();
    const saveAfterFailure = buttonByText(container!, '保存');
    expect(saveAfterFailure.disabled).toBe(true);
    expect(container!.querySelector('[data-testid="approval-settings-error"]')?.textContent).toBe('读取审批开关失败');
    await act(async () => {
      saveAfterFailure.click();
    });
    expect(apiRequest.mock.calls.filter((call) => call[1]?.method === 'PATCH')).toHaveLength(0);
  });
});

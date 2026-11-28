// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AFTER_AUDIT_HINT,
  APPROVAL_SETTINGS_MAIN_TABS,
  APPROVAL_SETTINGS_SUB_TABS,
  ApprovalBusinessClassTabs,
  ApprovalSettingsDialog,
  BEFORE_AUDIT_HINT,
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

  it('待接入子 tab 不发请求，保存只提交当前子 tab 的键', async () => {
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
    for (const tab of APPROVAL_SETTINGS_MAIN_TABS) {
      expect(container!.textContent).toContain(tab.label);
    }
    for (const tab of APPROVAL_SETTINGS_SUB_TABS) {
      expect(container!.textContent).toContain(tab.label);
    }
    expect(container!.textContent).toContain(BEFORE_AUDIT_HINT);
    expect(BEFORE_AUDIT_HINT).toBe('开启后,在未审核通过情况下,该房源或租客的「生成合同」和「应收或应支房租」将无法操作。');
    expect(container!.textContent).toContain(AFTER_AUDIT_HINT);
    expect(container!.textContent).toContain('各店店长审核');
    expect(container!.textContent).toContain('在权限中授权指定人员审核');
    expect(container!.textContent).toContain('开启发送待办');
    expect(container!.textContent).toContain('待接入');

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
      buttonByText(container!, '开房审批设置').click();
    });
    await act(async () => {
      buttonByText(container!, '租前租后审核').click();
    });
    const tenantBefore = container!.querySelector('input[aria-label="启用租客租前审核"]') as HTMLInputElement;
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
  });

  it('整租合租类和集中类两个入口可切换', () => {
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
    act(() => {
      buttonByText(container!, '集中类（待采集）').click();
    });
    expect(buttonByText(container, '集中类（待采集）').getAttribute('aria-pressed')).toBe('true');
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
    expect(container!.textContent).toContain('读取审批开关失败');
    await act(async () => {
      saveAfterFailure.click();
    });
    expect(apiRequest.mock.calls.filter((call) => call[1]?.method === 'PATCH')).toHaveLength(0);
  });
});

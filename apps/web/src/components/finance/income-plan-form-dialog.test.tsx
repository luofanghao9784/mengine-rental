// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IncomePlanFormDialog } from './income-plan-form-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

function inputByLabel(scope: ParentNode, labelText: string): HTMLInputElement {
  const label = Array.from(scope.querySelectorAll('label')).find((el) =>
    el.textContent?.includes(labelText),
  );
  const input = label?.querySelector('input');
  if (!(input instanceof HTMLInputElement)) throw new Error(`找不到输入框：${labelText}`);
  return input;
}

function setNativeValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('无法设置输入框值');
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function clickText(scope: ParentNode, name: string) {
  const button = buttonByText(scope, name);
  await act(async () => {
    button.click();
  });
}

async function chooseOption(scope: ParentNode, labelText: string, optionText: string) {
  const label = Array.from(scope.querySelectorAll('label')).find((el) =>
    el.textContent?.includes(labelText),
  );
  const trigger = label?.querySelector('button[role="combobox"]');
  if (!(trigger instanceof HTMLButtonElement)) throw new Error(`找不到下拉框：${labelText}`);
  await act(async () => {
    trigger.click();
  });
  const option = Array.from(document.querySelectorAll('button[role="option"]')).find(
    (el) => el.textContent?.trim() === optionText,
  );
  if (!(option instanceof HTMLButtonElement)) throw new Error(`找不到选项：${optionText}`);
  await act(async () => {
    option.click();
  });
}

describe('IncomePlanFormDialog 渲染', () => {
  let host: HTMLDivElement;
  let root: Root;
  let onSubmit: ReturnType<typeof vi.fn>;
  let onClose: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    onSubmit = vi.fn(async () => undefined);
    onClose = vi.fn();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  async function mount() {
    await act(async () => {
      root.render(
        <IncomePlanFormDialog
          open
          defaultStoreId="store-a"
          stores={[{ id: 'store-a', storeName: '测试-勿用 门店A' }]}
          registrarName="测试-勿用 管理员"
          onClose={onClose}
          onSubmit={onSubmit}
        />,
      );
    });
  }

  it('缺必填项点「生成计划」显示「请填写所有必填项」且不发请求', async () => {
    await mount();
    await clickText(host, '生成计划');
    expect((host.textContent ?? '').includes('请填写所有必填项')).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('改总额或期数后每期金额跟着变且输入框只读', async () => {
    await mount();
    const periodInput = inputByLabel(host, '收款期数');
    await act(async () => {
      setNativeValue(periodInput, '6');
    });

    const totalInput = inputByLabel(host, '计划总金额');
    await act(async () => {
      setNativeValue(totalInput, '100.00');
    });
    const preview = inputByLabel(host, '每期金额');
    expect(preview.value).toBe('16.67');
    expect(preview.readOnly).toBe(true);

    await act(async () => {
      setNativeValue(totalInput, '200.00');
    });
    expect(inputByLabel(host, '每期金额').value).toBe('33.33');

    await act(async () => {
      setNativeValue(periodInput, '3');
    });
    expect(inputByLabel(host, '每期金额').value).toBe('66.67');
  });

  it('选「按期数不规则缴费」显示「待采集，暂未开放」且不提交', async () => {
    await mount();
    await chooseOption(host, '缴费方式', '按期数不规则缴费');
    expect((host.textContent ?? '').includes('待采集，暂未开放')).toBe(true);
    await clickText(host, '生成计划');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PAYABLE_PLAN_KIND_CODES,
  PAYABLE_PLAN_REASON_LINKS,
  RECEIVABLE_PLAN_KIND_CODES,
  RECEIVABLE_PLAN_REASON_LINKS,
} from '@/lib/income-plan-ui-constants';
import { IncomePlanFormDialog } from './income-plan-form-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

function labelByText(scope: ParentNode, labelText: string): HTMLLabelElement {
  const label = Array.from(scope.querySelectorAll('label')).find((el) =>
    el.textContent?.includes(labelText),
  );
  if (!(label instanceof HTMLLabelElement)) throw new Error(`找不到标签：${labelText}`);
  return label;
}

function inputByLabel(scope: ParentNode, labelText: string): HTMLInputElement {
  const input = labelByText(scope, labelText).querySelector('input');
  if (!(input instanceof HTMLInputElement)) throw new Error(`找不到输入框：${labelText}`);
  return input;
}

function textareaByLabel(scope: ParentNode, labelText: string): HTMLTextAreaElement {
  const textarea = labelByText(scope, labelText).querySelector('textarea');
  if (!(textarea instanceof HTMLTextAreaElement)) throw new Error(`找不到多行输入框：${labelText}`);
  return textarea;
}

function comboboxByLabel(scope: ParentNode, labelText: string): HTMLButtonElement {
  const trigger = labelByText(scope, labelText).querySelector('button[role="combobox"]');
  if (!(trigger instanceof HTMLButtonElement)) throw new Error(`找不到下拉框：${labelText}`);
  return trigger;
}

function setNativeValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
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

async function openOptions(scope: ParentNode, labelText: string) {
  const trigger = comboboxByLabel(scope, labelText);
  await act(async () => {
    trigger.click();
  });
  return Array.from(document.querySelectorAll('button[role="option"]')).map(
    (el) => el.textContent?.trim() ?? '',
  );
}

async function closeOptions(scope: ParentNode, labelText: string) {
  const trigger = comboboxByLabel(scope, labelText);
  await act(async () => {
    trigger.click();
  });
}

async function chooseOption(scope: ParentNode, labelText: string, optionText: string) {
  const trigger = comboboxByLabel(scope, labelText);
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

  it('标题、tab、录入人员日期与按钮使用已采原文', async () => {
    await mount();
    expect(host.querySelector('h2')?.textContent).toBe('添加其他计划');
    expect(buttonByText(host, '应收计划').textContent).toBe('应收计划');
    expect(buttonByText(host, '应支计划').textContent).toBe('应支计划');
    expect(buttonByText(host, '生成计划').textContent).toBe('生成计划');
    expect(buttonByText(host, '关闭').textContent).toBe('关闭');
    const today = new Date().toISOString().slice(0, 10);
    const registrarLine = Array.from(host.querySelectorAll('p')).find((el) =>
      el.textContent?.startsWith('录入人员：'),
    );
    expect(registrarLine?.textContent).toBe(`录入人员：测试-勿用 管理员【${today}】`);
  });

  it('应收种类、款项原因、收款间隔、款项关联人选项与字典完全一致', async () => {
    await mount();
    const kindOptions = await openOptions(host, '应收种类');
    expect(kindOptions).toEqual(['请选择', ...RECEIVABLE_PLAN_KIND_CODES]);
    await closeOptions(host, '应收种类');

    await chooseOption(host, '应收种类', '房租或押金类收入');
    const reasonOptions = await openOptions(host, '款项原因');
    expect(reasonOptions).toEqual(['请选择', ...RECEIVABLE_PLAN_REASON_LINKS['房租或押金类收入']]);
    await closeOptions(host, '款项原因');

    await chooseOption(host, '应收种类', '其他类收入');
    const otherReasonOptions = await openOptions(host, '款项原因');
    expect(otherReasonOptions).toEqual(['请选择', ...RECEIVABLE_PLAN_REASON_LINKS['其他类收入']]);
    await closeOptions(host, '款项原因');

    const intervalOptions = await openOptions(host, '收款间隔');
    expect(intervalOptions).toEqual(['请选择', '1个月', '2个月', '3个月', '4个月', '6个月', '1年', '2年']);
    await closeOptions(host, '收款间隔');

    const partyOptions = await openOptions(host, '款项关联人');
    expect(partyOptions).toEqual(['请选择', '股东', '供应商', '装修公司', '物业', '其他']);
    await closeOptions(host, '款项关联人');
  });

  it('应支种类完整，其他类支出无款项原因且采购类原因只在采购类支出出现', async () => {
    await mount();
    await clickText(host, '应支计划');
    const kindOptions = await openOptions(host, '应支种类');
    expect(kindOptions).toEqual(['请选择', ...PAYABLE_PLAN_KIND_CODES]);
    await closeOptions(host, '应支种类');

    await chooseOption(host, '应支种类', '其他类支出');
    const reasonCombobox = comboboxByLabel(host, '款项原因');
    expect(reasonCombobox.disabled).toBe(true);
    expect(PAYABLE_PLAN_REASON_LINKS['其他类支出']).toEqual([]);

    await chooseOption(host, '应支种类', '采购类支出');
    const purchaseReasons = await openOptions(host, '款项原因');
    expect(purchaseReasons).toEqual(['请选择', '办公用品采购', '维修用品采购', '家具电器采购']);
    await closeOptions(host, '款项原因');
  });

  it('缴费方式默认平均，切到不规则时收款间隔与每期金额禁用，切回后恢复', async () => {
    await mount();
    expect(comboboxByLabel(host, '缴费方式').textContent?.trim()).toBe('按期数平均缴费');
    expect(comboboxByLabel(host, '收款间隔').disabled).toBe(false);
    expect(inputByLabel(host, '每期金额').disabled).toBe(false);
    expect(inputByLabel(host, '每期金额').readOnly).toBe(true);

    await chooseOption(host, '缴费方式', '按期数不规则缴费');
    expect(comboboxByLabel(host, '收款间隔').disabled).toBe(true);
    expect(inputByLabel(host, '每期金额').disabled).toBe(true);

    await clickText(host, '应支计划');
    expect(comboboxByLabel(host, '缴费方式').textContent?.trim()).toBe('按期数不规则缴费');
    expect(comboboxByLabel(host, '付款间隔').disabled).toBe(true);
    await clickText(host, '应收计划');
    expect(comboboxByLabel(host, '缴费方式').textContent?.trim()).toBe('按期数不规则缴费');
    expect(comboboxByLabel(host, '收款间隔').disabled).toBe(true);

    await chooseOption(host, '缴费方式', '按期数平均缴费');
    expect(comboboxByLabel(host, '收款间隔').disabled).toBe(false);
    expect(inputByLabel(host, '每期金额').disabled).toBe(false);
  });

  it('每期金额由总金额与期数精确计算且只读', async () => {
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

    await act(async () => {
      setNativeValue(totalInput, '0.05');
    });
    expect(inputByLabel(host, '每期金额').value).toBe('0.02');

    await act(async () => {
      setNativeValue(totalInput, '1234.56');
      setNativeValue(periodInput, '7');
    });
    expect(inputByLabel(host, '每期金额').value).toBe('176.37');
  });

  it('备注为多行 200 字占位与上限，关联人文本框占位为已采原文', async () => {
    await mount();
    const remark = textareaByLabel(host, '备注');
    expect(remark.tagName).toBe('TEXTAREA');
    expect(remark.placeholder).toBe('限制200字以内');
    expect(remark.maxLength).toBe(200);
    expect(inputByLabel(host, '具体关联人或单位').placeholder).toBe('填写其他关联人或单位');
  });

  it('缺必填项点「生成计划」显示「请填写所有必填项」且不发请求', async () => {
    await mount();
    await clickText(host, '生成计划');
    expect((host.textContent ?? '').includes('请填写所有必填项')).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('选「按期数不规则缴费」后不提交并提示分期明细待采集', async () => {
    await mount();
    await chooseOption(host, '缴费方式', '按期数不规则缴费');
    await clickText(host, '生成计划');
    expect((host.textContent ?? '').includes('按期数不规则缴费的分期明细待采集，暂未开放')).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

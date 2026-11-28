// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STAMP_PERSON_HINT, StampSettingDialog } from './stamp-setting-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

describe('企业盖章人设置弹窗', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('默认关闭，说明原文，保存时带回已有盖章人，并标明未接入', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const personMemberIds = ['11111111-0004-4000-8000-000000000001'];
    const onSave = vi.fn();
    act(() => {
      root?.render(
        <StampSettingDialog
          open
          templateName="测试-勿用 标准模板"
          stampPersonOnly={false}
          personMemberIds={personMemberIds}
          onClose={() => undefined}
          onSave={onSave}
        />,
      );
    });
    expect(container.textContent).toContain('合同设置');
    expect(container.textContent).toContain(STAMP_PERSON_HINT);
    expect(STAMP_PERSON_HINT).toBe('开启后，在企业签约时，只能由设置的盖章人进行签约。');
    expect(container.textContent).toContain('未接入');
    expect(container.textContent).toContain('盖章人选择待采集');
    const checkbox = container.querySelector('input[aria-label="企业盖章人设置"]') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    act(() => {
      checkbox.click();
    });
    act(() => {
      buttonByText(container!, '保存').click();
    });
    expect(onSave).toHaveBeenCalledWith({ stampPersonOnly: true, personMemberIds });
    expect(buttonByText(container!, '关闭')).toBeInstanceOf(HTMLButtonElement);
  });
});

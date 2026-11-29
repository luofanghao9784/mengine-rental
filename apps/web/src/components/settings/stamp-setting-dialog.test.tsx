// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ContractStampSettingsDialog,
  ENTERPRISE_STAMP_DIALOG_TITLE,
  STAMP_PERSON_HINT,
  StampSettingDialog,
  TEMPLATE_STAMP_DIALOG_TITLE,
  TEMPLATE_STAMP_HINT,
  TEMPLATE_STAMP_ITEMS,
} from './stamp-setting-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

describe('合同设置相关盖章弹窗', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('旧企业盖章人弹窗标题与合同设置区分，仍标明未接入', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const onSave = vi.fn();
    const onClose = vi.fn();
    act(() => {
      root?.render(
        <StampSettingDialog
          open
          templateName="测试-勿用 标准模板"
          stampPersonOnly={false}
          personMemberIds={['11111111-0004-4000-8000-000000000001']}
          onClose={onClose}
          onSave={onSave}
        />,
      );
    });
    expect(ENTERPRISE_STAMP_DIALOG_TITLE).toBe('企业盖章人设置');
    expect(container.querySelector('h3')?.textContent).toBe(ENTERPRISE_STAMP_DIALOG_TITLE);
    expect(container.textContent?.includes('合同设置')).toBe(false);
    expect(container.querySelector('[data-testid="stamp-person-hint"]')?.textContent).toBe(STAMP_PERSON_HINT);
    expect(STAMP_PERSON_HINT).toBe('开启后，在企业签约时，只能由设置的盖章人进行签约。');
    expect(container.querySelector('[data-testid="stamp-person-unconnected"]')?.textContent).toBe('未接入');
    expect(container.querySelector('[data-testid="stamp-person-pending"]')?.textContent).toBe('已设置盖章人 1 人。盖章人选择待采集。');
    act(() => {
      buttonByText(container!, '关闭').click();
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('F5-4 盖章设置弹窗标题、拖拽项与只读确认', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const onNotice = vi.fn();
    const onClose = vi.fn();
    act(() => {
      root?.render(
        <ContractStampSettingsDialog
          open
          templateName="测试-勿用 标准模板"
          onClose={onClose}
          onNotice={onNotice}
        />,
      );
    });
    expect(TEMPLATE_STAMP_DIALOG_TITLE).toBe(
      '盖章设置（默认取最新一套房源进行信息植入，进行预览，暂无房源则不读取信息）',
    );
    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-label')).toBe(TEMPLATE_STAMP_DIALOG_TITLE);
    expect(dialog?.querySelector('h3')?.textContent).toBe(TEMPLATE_STAMP_DIALOG_TITLE);
    expect(container.querySelector('[data-testid="stamp-panel-title"]')?.textContent).toBe('盖章设置');
    expect(container.querySelector('[data-testid="stamp-panel-hint"]')?.textContent).toBe(TEMPLATE_STAMP_HINT);
    expect(TEMPLATE_STAMP_HINT).toBe('可将印章拖放在您需要的位置');
    expect(TEMPLATE_STAMP_ITEMS).toEqual(['租客签字/印章', '公寓方印章']);
    const itemTexts = Array.from(dialog?.querySelectorAll('[draggable="true"]') ?? []).map((item) => item.textContent?.trim());
    expect(itemTexts).toEqual(['租客签字/印章', '公寓方印章']);
    expect(dialog?.querySelector('[data-testid="stamp-preview"]')).toBeInstanceOf(HTMLElement);
    expect(container.querySelector('[data-testid="stamp-confirm-note"]')?.textContent).toBe('确认不写库，印章位置保存未接入。');
    act(() => {
      buttonByText(container!, '确认').click();
    });
    expect(onNotice).toHaveBeenCalledWith('盖章设置未接入，未保存印章位置');
    act(() => {
      (container!.querySelector('button[aria-label="关闭盖章设置"]') as HTMLButtonElement).click();
    });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

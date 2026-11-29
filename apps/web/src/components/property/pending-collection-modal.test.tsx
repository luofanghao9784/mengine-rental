// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PendingCollectionModal } from '@/components/property/pending-collection-modal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('未采集办理流程占位', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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
  });

  it('只显示待采集提示，不出现任何自拟表单字段', async () => {
    let closed = 0;
    await act(async () => {
      root.render(<PendingCollectionModal flowName="原条件换房" onClose={() => { closed += 1; }} />);
    });
    const dialog = host.querySelector('[data-testid="pending-collection-modal"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('原条件换房');
    expect(dialog?.textContent).toContain('待采集');
    expect(dialog?.querySelectorAll('input')).toHaveLength(0);
    expect(dialog?.querySelectorAll('textarea')).toHaveLength(0);
    expect(dialog?.querySelectorAll('select')).toHaveLength(0);
    expect(dialog?.querySelectorAll('[role="combobox"]')).toHaveLength(0);

    const close = Array.from(dialog?.querySelectorAll('button') ?? []).find(
      (el) => el.textContent?.trim() === '关闭',
    );
    if (!(close instanceof HTMLButtonElement)) throw new Error('找不到关闭按钮');
    await act(async () => {
      close.click();
    });
    expect(closed).toBe(1);
  });
});
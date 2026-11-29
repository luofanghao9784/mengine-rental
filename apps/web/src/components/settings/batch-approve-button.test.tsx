// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BATCH_APPROVE_CONFIRM_TEXT, BatchApproveButton } from './batch-approve-button';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
}));

describe('批量审核按钮', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    apiRequest.mockReset();
  });

  it('按钮使用 F4 文案「批量审核」，点击只打开确认文案，不发请求', () => {
    const onOpen = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<BatchApproveButton onOpen={onOpen} />);
    });
    const button = container.querySelector('button');
    expect(button?.textContent).toBe('批量审核');
    expect(button?.disabled).toBe(false);
    act(() => {
      button?.click();
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(apiRequest).not.toHaveBeenCalled();
    expect(BATCH_APPROVE_CONFIRM_TEXT).toBe(
      '确定将当前页选中的所有未审核批量修改为已通过？ 此处批量审核，只能审核当前页，其他页的审核 要在对应页去点击批量审核。',
    );
  });
});

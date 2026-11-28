// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BatchApproveButton } from './batch-approve-button';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
}));

describe('批量审批按钮', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    apiRequest.mockReset();
  });

  it('按钮禁用并标待接入，点击不发请求', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<BatchApproveButton />);
    });
    const button = container.querySelector('button');
    expect(button?.textContent).toBe('批量审批（待接入）');
    expect(button?.disabled).toBe(true);
    act(() => {
      button?.click();
    });
    expect(apiRequest).not.toHaveBeenCalled();
  });
});
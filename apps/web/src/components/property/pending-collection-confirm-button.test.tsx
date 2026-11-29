// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PendingCollectionConfirmButton } from '@/components/property/pending-collection-confirm-button';
import { legacyPendingConfirmNotice } from '@/lib/legacy-pending-confirm';

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({ apiRequest }));

describe('未采集办理流程的确认按钮', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    host?.remove();
    host = null;
    document.body.innerHTML = '';
    apiRequest.mockReset();
  });

  function render(flow: '延期' | '转租' | '原条件换房', onBlocked: (notice: string) => void) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <PendingCollectionConfirmButton flow={flow} onBlocked={onBlocked}>
          确认
        </PendingCollectionConfirmButton>,
      );
    });
    const button = host.querySelector('button');
    if (!button) throw new Error('未找到确认按钮');
    return button as HTMLButtonElement;
  }

  it('延期确认按钮只提示待采集并关闭，不是 submit，也不发任何请求', () => {
    const onBlocked = vi.fn();
    const button = render('延期', onBlocked);
    expect(button.type).toBe('button');

    act(() => {
      button.click();
    });

    expect(onBlocked).toHaveBeenCalledTimes(1);
    const notice = onBlocked.mock.calls[0][0] as string;
    expect(notice).toBe(legacyPendingConfirmNotice('延期'));
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('转租确认按钮只提示待采集并关闭，房间与合同状态不变', () => {
    const onBlocked = vi.fn();
    const button = render('转租', onBlocked);
    expect(button.type).toBe('button');

    act(() => {
      button.click();
    });

    const notice = onBlocked.mock.calls[0][0] as string;
    expect(notice).toBe(legacyPendingConfirmNotice('转租'));
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('原条件换房确认按钮只提示待采集，不发换房或门锁请求', () => {
    const onBlocked = vi.fn();
    const button = render('原条件换房', onBlocked);
    expect(button.type).toBe('button');

    act(() => {
      button.click();
    });

    const notice = onBlocked.mock.calls[0][0] as string;
    expect(notice).toBe(legacyPendingConfirmNotice('原条件换房'));
    expect(apiRequest).not.toHaveBeenCalled();
  });
});
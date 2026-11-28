// @vitest-environment jsdom

import { useState } from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArrearsMarkBadDebtDialog } from './arrears-mark-bad-debt-dialog';

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ apiRequest, apiDownloadFile: vi.fn() }));

describe('ArrearsMarkBadDebtDialog', () => {
  let host: HTMLDivElement;
  let root: Root;

  function Harness() {
    const [open, setOpen] = useState(true);
  return createElement(ArrearsMarkBadDebtDialog, {
      open,
      billId: 'bill-1',
      billCode: 'B-001',
      version: 2,
      onClose: () => setOpen(false),
      onSuccess: () => undefined,
      onError: () => undefined,
    });
  }

  beforeEach(() => {
    apiRequest.mockReset();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('标坏账提交 PATCH 请求', async () => {
    apiRequest.mockResolvedValue({ data: {} });
    await act(async () => {
      root.render(createElement(Harness));
    });
    const btn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('确认标记坏账'));
    if (!(btn instanceof HTMLButtonElement)) throw new Error('找不到确认标记坏账按钮');
    await act(async () => {
      btn.click();
    });
    expect(apiRequest).toHaveBeenCalledWith(
      '/api/v1/finance/bills/bill-1',
      expect.objectContaining({
        method: 'PATCH',
        body: expect.objectContaining({ isBadDebt: true, version: 2, badDebtRemark: null }),
      }),
    );
    const labels = Array.from(host.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels.some((t) => t === '撤销坏账')).toBe(false);
  });
});

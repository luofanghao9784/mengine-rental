// @vitest-environment jsdom

import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import { PreferenceSettingsModal } from './preference-settings-modal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(),
}));

function buttonByText(host: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === text);
  if (!(found instanceof HTMLButtonElement)) throw new Error(`找不到按钮：${text}`);
  return found;
}

describe('偏好设置读取就绪前禁止编辑与保存（#7）', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    vi.mocked(apiRequest).mockReset();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    document.body.innerHTML = '';
  });

  function Harness({ companyId, identityKey }: { companyId: string; identityKey?: string }) {
    const [client] = useState(
      () =>
        new QueryClient({
          defaultOptions: { queries: { retry: false } },
        }),
    );
    return (
      <QueryClientProvider client={client}>
        <PreferenceSettingsModal
          open
          companyId={companyId}
          identityKey={identityKey}
          onClose={() => undefined}
        />
      </QueryClientProvider>
    );
  }

  it('首次读取未完成前保存与表单控件均禁用，点击保存不发 PUT；读取成功后回填并允许保存', async () => {
    let resolveFetch!: (value: { data: Array<{ ruleKey: string; effectiveValue: Record<string, unknown> }> }) => void;
    vi.mocked(apiRequest).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve as typeof resolveFetch;
        }),
    );

    await act(async () => {
      root.render(<Harness companyId="comp-a" identityKey="comp-a:mem-a" />);
    });

    const saveBtnLoading = buttonByText(host, '保存');
    const fieldsetLoading = host.querySelector('fieldset') as HTMLFieldSetElement;
    expect(saveBtnLoading.disabled).toBe(true);
    expect(fieldsetLoading.disabled).toBe(true);
    expect(host.querySelector('[data-testid="preference-loading-notice"]')).not.toBeNull();

    await act(async () => {
      saveBtnLoading.click();
    });
    expect(vi.mocked(apiRequest).mock.calls.filter((c) => c[1]?.method === 'PUT')).toHaveLength(0);

    await act(async () => {
      resolveFetch({
        data: [
          {
            ruleKey: 'qft_lease_preferences',
            effectiveValue: { houseCodePrefix: 'CUSTOM-A-', billGraceDays: 9 },
          },
        ],
      });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const prefixInput = host.querySelector('input[type="text"]') as HTMLInputElement;
    expect(prefixInput.value).toBe('CUSTOM-A-');
    expect((host.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(false);
    expect(buttonByText(host, '保存').disabled).toBe(false);
  });

  it('读取失败时禁止编辑与保存，不覆盖已有配置，点重新加载成功后恢复可保存', async () => {
    vi.mocked(apiRequest)
      .mockRejectedValueOnce(new Error('查询超时'))
      .mockResolvedValueOnce({
        success: true,
        data: [{ ruleKey: 'qft_lease_preferences', effectiveValue: { houseCodePrefix: 'SAFE-' } }],
        meta: { requestId: 't', timestamp: '' },
      });

    await act(async () => {
      root.render(<Harness companyId="comp-err" identityKey="comp-err:mem-1" />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(host.querySelector('[data-testid="preference-load-error"]')).not.toBeNull();
    expect(buttonByText(host, '保存').disabled).toBe(true);
    expect((host.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
    expect(vi.mocked(apiRequest).mock.calls.filter((c) => c[1]?.method === 'PUT')).toHaveLength(0);

    await act(async () => {
      buttonByText(host, '重新加载').click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect((host.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('SAFE-');
    expect(buttonByText(host, '保存').disabled).toBe(false);
  });

  it('确认无配置（成功返回空数组）时允许编辑保存；切换到另一公司读取期间立刻重置并禁用保存', async () => {
    let resolveB!: (value: { data: Array<{ ruleKey: string; effectiveValue: Record<string, unknown> }> }) => void;
    vi.mocked(apiRequest)
      .mockResolvedValueOnce({
        success: true,
        data: [{ ruleKey: 'qft_lease_preferences', effectiveValue: { houseCodePrefix: 'COMP-A-' } }],
        meta: { requestId: 't', timestamp: '' },
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveB = resolve as typeof resolveB;
          }),
      );

    await act(async () => {
      root.render(<Harness companyId="comp-a" identityKey="comp-a:mem-a" />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect((host.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('COMP-A-');
    expect(buttonByText(host, '保存').disabled).toBe(false);

    // 切换到企业 B，读取尚未返回前不得保留企业 A 的值，也不允许保存。
    await act(async () => {
      root.render(<Harness companyId="comp-b" identityKey="comp-b:mem-b" />);
    });
    expect((host.querySelector('input[type="text"]') as HTMLInputElement).value).toBe('FY-');
    expect(buttonByText(host, '保存').disabled).toBe(true);
    expect((host.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true);

    // 服务端明确返回空数组（企业 B 确实尚未保存过偏好）后允许编辑和保存。
    await act(async () => {
      resolveB({ data: [] });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(buttonByText(host, '保存').disabled).toBe(false);
    expect((host.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(false);
  });
});

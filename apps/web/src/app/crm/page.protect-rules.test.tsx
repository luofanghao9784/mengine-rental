// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiRequest = vi.hoisted(() => vi.fn());
const queryData = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('@/lib/api', () => ({ apiRequest }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('tab=customers'),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({
    data: queryData.current[String(queryKey[0])],
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children),
}));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: { companyId: 'c1', memberId: 'm1', displayName: '测试-勿用 管理员' },
    hasPermission: () => true,
  }),
}));
vi.mock('@/components/crm/reserve-housing-tab', () => ({
  ReserveHousingTab: () => null,
}));
vi.mock('@/components/crm/reserve-customer-tab', () => ({
  ReserveCustomerTab: ({ onOpenProtectSettings }: { onOpenProtectSettings: () => void }) =>
    React.createElement('button', { onClick: onOpenProtectSettings, type: 'button' }, '打开客源偏好'),
}));
vi.mock('@/components/crm/reserve-preference-settings-modal', () => ({
  ReserveHousingPreferenceModal: () => null,
}));

import CrmPage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RULES = {
  privateProtectDays: 15,
  autoReleasePublicDays: 30,
  maxPrivateCustomersPerStaff: 50,
  reserveHousingRequireAudit: true,
  preventDuplicatePhone: true,
};

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found as HTMLButtonElement;
}

async function settle(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe('客源保护规则弹窗：审核开关只在用户真正改动时写回', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockResolvedValue({ data: RULES });
    queryData.current = {
      'crm-protect-rules': { ...RULES },
      'crm-members': [],
      'crm-rankings': undefined,
    };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<CrmPage />);
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('后台刷新规则后未改开关，保存只写改过的保护天数，不调用审核接口也不写回旧值', async () => {
    await act(async () => {
      buttonByText(container!, '打开客源偏好').click();
    });
    await settle(2);
    expect(container!.textContent).toContain('偏好设置');
    // 打开时真实值为 true。
    const audit = container!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(audit.checked).toBe(true);

    // 模拟后台刷新：服务端已被别人改成 false，本草稿未改过开关。
    queryData.current['crm-protect-rules'] = { ...RULES, reserveHousingRequireAudit: false };
    await act(async () => {
      root!.render(<CrmPage />);
    });
    await settle(2);

    const days = container!.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(days, '21');
      days.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      buttonByText(container!, '保存规则').click();
    });
    await settle(4);

    const auditCalls = apiRequest.mock.calls.filter(([url]) =>
      String(url).includes('/api/v1/crm/protect-rules/reserve-housing-audit'),
    );
    expect(auditCalls).toHaveLength(0);
    const patchCalls = apiRequest.mock.calls.filter(([url]) => String(url) === '/api/v1/crm/protect-rules');
    expect(patchCalls).toHaveLength(1);
    const body = patchCalls[0]![1]?.body as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(body, 'reserveHousingRequireAudit')).toBe(false);
    expect(body.privateProtectDays).toBe(21);
    expect(patchCalls[0]![1]).toEqual({ method: 'PATCH', body: { privateProtectDays: 21 } });
  });

  it('审核开关改回本次草稿初值后保存：省略审核键且不调用专用接口', async () => {
    await act(async () => {
      buttonByText(container!, '打开客源偏好').click();
    });
    await settle(2);
    const audit = container!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(audit.checked).toBe(true);

    // 先改掉，再改回打开时的初值；这不算本次草稿的有效改动。
    await act(async () => {
      audit.click();
    });
    await settle(1);
    expect(audit.checked).toBe(false);
    await act(async () => {
      audit.click();
    });
    await settle(1);
    expect(audit.checked).toBe(true);

    await act(async () => {
      (container!.querySelectorAll('input[type="checkbox"]')[1] as HTMLInputElement).click();
    });
    await act(async () => {
      buttonByText(container!, '保存规则').click();
    });
    await settle(4);

    const auditCalls = apiRequest.mock.calls.filter(([url]) =>
      String(url).includes('/api/v1/crm/protect-rules/reserve-housing-audit'),
    );
    expect(auditCalls).toHaveLength(0);
    const patchCalls = apiRequest.mock.calls.filter(([url]) => String(url) === '/api/v1/crm/protect-rules');
    expect(patchCalls).toHaveLength(1);
    const body = patchCalls[0]![1]?.body as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(body, 'reserveHousingRequireAudit')).toBe(false);
  });

  it('保存期间关闭再打开的新草稿，不被旧请求成功回调关掉', async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    apiRequest.mockReset();
    apiRequest.mockImplementation((url: string) => {
      if (url === '/api/v1/crm/protect-rules' && !resolveFirst) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ data: RULES });
    });

    await act(async () => {
      buttonByText(container!, '打开客源偏好').click();
    });
    await settle(2);
    await act(async () => {
      (container!.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
    });
    await act(async () => {
      buttonByText(container!, '保存规则').click();
    });
    await settle(1);
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/crm/protect-rules', {
      method: 'PATCH', body: { reserveHousingRequireAudit: false },
    });

    // 关闭后重新打开一份新草稿。
    await act(async () => {
      buttonByText(container!, '取消').click();
    });
    await settle(1);
    await act(async () => {
      buttonByText(container!, '打开客源偏好').click();
    });
    await settle(2);
    expect(container!.textContent).toContain('保存规则');

    // 第一次请求现在才成功：会话已变，不得关闭第二份草稿。
    await act(async () => {
      resolveFirst?.({ data: RULES });
    });
    await settle(4);
    expect(container!.textContent).toContain('偏好设置');
    expect(container!.textContent).toContain('保存规则');
  });
});
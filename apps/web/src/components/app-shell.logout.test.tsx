// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './app-shell';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pushMock = vi.hoisted(() => vi.fn());
const replaceMock = vi.hoisted(() => vi.fn());
const logoutMock = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
const apiRequestMock = vi.hoisted(() => vi.fn(async () => ({ data: [] })));

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: pushMock, replace: replaceMock }),
}));

vi.mock('next/link', async () => {
  const ReactModule = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: unknown; children?: React.ReactNode }) =>
      ReactModule.createElement('a', { href: typeof href === 'string' ? href : '', ...rest }, children),
  };
});

vi.mock('@/lib/api', () => ({
  apiRequest: apiRequestMock,
}));

vi.mock('./auth-provider', () => ({
  useAuth: () => {
    const [logoutError, setLogoutError] = React.useState<string | null>(null);
    return {
      profile: {
        userId: 'user-1',
        memberId: 'member-1',
        companyId: 'company-a',
        displayName: '测试-勿用',
        phoneMasked: '138****0000',
        storeId: 'store-1',
        workContext: { workScopeMode: 'STORE', currentWorkCityId: 'city-1', currentWorkStoreId: 'store-1' },
        groupId: null,
        positionId: 'pos-1',
        isSuperManager: true,
        dataRange: 'COMPANY',
        authCodes: [],
        fieldMaskingConfig: {},
        visibleRangePolicy: {},
        availableCompanies: [
          { companyId: 'company-a', companyCode: 'A', companyName: '企业A', memberId: 'member-1' },
        ],
      },
      loading: false,
      switchingCompany: false,
      switchCompany: vi.fn(),
      loggingOut: false,
      logoutError,
      logout: async () => {
        try {
          return await logoutMock();
        } catch (error) {
          setLogoutError((error as Error).message);
          throw error;
        }
      },
      hasPermission: () => false,
    };
  },
}));

vi.mock('./workspace-tabs-provider', () => ({
  useWorkspaceTabs: () => ({
    tabs: [{ key: '/dashboard', label: '工作台', pinned: true }],
    activeKey: '/dashboard',
    closeTab: vi.fn(),
    togglePinTab: vi.fn(),
    closeOtherTabs: vi.fn(),
    closeRightTabs: vi.fn(),
    closeAllTabs: vi.fn(),
  }),
}));

vi.mock('./store-city-switcher', () => ({
  StoreCitySwitcher: () => null,
}));

vi.mock('./workspace/workspace-footer', () => ({
  WorkspaceFooter: () => null,
}));

vi.mock('./workspace/workspace-navigation', () => ({
  WorkspaceNavigation: () => null,
}));

describe('顶栏退出仅在撤销成功后跳转登录页（#5）', () => {
  let host: HTMLDivElement;
  let root: Root;
  let originalCss: typeof globalThis.CSS | undefined;
  let originalScrollIntoView: typeof Element.prototype.scrollIntoView | undefined;

  beforeEach(() => {
    originalCss = globalThis.CSS;
    originalScrollIntoView = Element.prototype.scrollIntoView;
    Object.defineProperty(globalThis, 'CSS', {
      configurable: true,
      writable: true,
      value: { escape: (s: string) => s },
    });
    Element.prototype.scrollIntoView = vi.fn();
    pushMock.mockReset();
    replaceMock.mockReset();
    logoutMock.mockReset();
    apiRequestMock.mockClear();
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
    if (originalCss === undefined) {
      Reflect.deleteProperty(globalThis, 'CSS');
    } else {
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        writable: true,
        value: originalCss,
      });
    }
    if (originalScrollIntoView === undefined) {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    } else {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  async function renderAndClickLogout() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <AppShell>
            <div>工作区</div>
          </AppShell>
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
    const profileBtn = Array.from(host.querySelectorAll('button')).find((el) =>
      el.textContent?.includes('测试-勿用'),
    );
    expect(profileBtn).not.toBeUndefined();
    await act(async () => {
      profileBtn!.click();
    });
    const logoutBtn = Array.from(host.querySelectorAll('button')).find((el) =>
      el.textContent?.includes('退出登录'),
    );
    expect(logoutBtn).not.toBeUndefined();
    await act(async () => {
      logoutBtn!.click();
      await Promise.resolve();
    });
  }

  it('logout 返回 false（已被切企取代）时不跳转到 /login', async () => {
    logoutMock.mockResolvedValueOnce(false);
    await renderAndClickLogout();
    expect(logoutMock).toHaveBeenCalledTimes(1);
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('logout 抛错（服务端撤销失败）时不跳转到 /login 并展示错误', async () => {
    logoutMock.mockRejectedValueOnce(new Error('退出服务不可用'));
    await renderAndClickLogout();
    expect(logoutMock).toHaveBeenCalledTimes(1);
    expect(pushMock).not.toHaveBeenCalled();
    expect(host.textContent?.includes('退出服务不可用')).toBe(true);
  });

  it('logout 返回 true 时跳转到 /login', async () => {
    logoutMock.mockResolvedValueOnce(true);
    await renderAndClickLogout();
    expect(logoutMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith('/login');
  });
});

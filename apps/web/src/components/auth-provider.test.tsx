// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTestWebLocks } from '../lib/test-web-locks';
import {
  AuthProvider,
  useAuth,
  type SessionProfile,
} from './auth-provider';
import {
  AUTH_SESSION_STORAGE_KEY,
  apiRequest,
  ApiClientError,
  getAuthSessionEpoch,
  getStoredTokens,
  startAuthSession,
  withRotationLock,
} from '@/lib/api';
import { setStoredTokens } from '@/lib/auth-session';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function profile(companyId: string, memberId: string): SessionProfile {
  return {
    userId: `user-${companyId}`,
    memberId,
    companyId,
    displayName: companyId,
    phoneMasked: '138****0000',
    storeId: 'store-1',
    workContext: {} as SessionProfile['workContext'],
    groupId: null,
    positionId: 'position-1',
    isSuperManager: true,
    dataRange: 'COMPANY',
    authCodes: [],
    fieldMaskingConfig: {},
    visibleRangePolicy: {} as SessionProfile['visibleRangePolicy'],
    availableCompanies: [],
  };
}

function success<T>(data: T) {
  return {
    success: true,
    data,
    meta: { requestId: 'test', timestamp: '', pagination: null },
  };
}

function response(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    json: async () => body,
    headers: new Headers(),
    blob: async () => new Blob(),
  } as unknown as Response;
}

function tokenKeyForCurrentSession() {
  const { sessionId } = JSON.parse(window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY)!);
  return AUTH_SESSION_STORAGE_KEY + ':tokens:' + sessionId;
}

function rotateInOtherTab(deliverEvent: boolean) {
  const key = tokenKeyForCurrentSession();
  window.localStorage.setItem(key, JSON.stringify({ accessToken: 'rotated-access', refreshToken: 'rotated-refresh' }));
  if (deliverEvent) window.dispatchEvent(new StorageEvent('storage', { key }));
}

type IndexedDBFailure = 'deleteDatabase' | 'deleteDatabase 同步异常' | 'open' | 'open 同步异常';

function installTestIndexedDB(failure?: IndexedDBFailure) {
  const error = new DOMException('无法打开会话锁数据库', 'UnknownError');
  const connection: { close: () => void; onclose?: () => void } = { close: vi.fn() };
  type RequestHandlers = { onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void };

  vi.stubGlobal('navigator', {});
  vi.stubGlobal('indexedDB', {
    deleteDatabase() {
      if (failure === 'deleteDatabase 同步异常') throw error;
      const request: RequestHandlers & { error: DOMException | null } = {
        error: failure === 'deleteDatabase' ? error : null,
      };
      queueMicrotask(() => {
        if (request.error) request.onerror?.();
        else request.onsuccess?.();
      });
      return request;
    },
    open() {
      if (failure === 'open 同步异常') throw error;
      const request: RequestHandlers & { error: DOMException | null; result: typeof connection } = {
        error: failure === 'open' ? error : null,
        result: connection,
      };
      queueMicrotask(() => {
        if (request.error) {
          request.onerror?.();
        } else {
          request.onupgradeneeded?.();
          request.onsuccess?.();
        }
      });
      return request;
    },
  });
  return connection;
}

let runSwitchCompany: (() => Promise<void>) | null = null;
let runLogin: ((account: string, password: string) => Promise<boolean>) | null = null;
let runLogout: (() => Promise<boolean>) | null = null;
let nextSwitchCompany = 'company-b';
let businessQueryClient: QueryClient | null = null;
let seedBusinessCache: ((data: unknown) => void) | null = null;

function BusinessCacheProbe() {
  const queryClient = useQueryClient();
  businessQueryClient = queryClient;
  seedBusinessCache = (value) => queryClient.setQueryData(['tenant-bills'], value);
  const data = React.useSyncExternalStore(
    (onChange) => queryClient.getQueryCache().subscribe(onChange),
    () => queryClient.getQueryData(['tenant-bills']),
  );
  return <span data-testid="bills">{data ? 'loaded' : 'none'}</span>;
}

function Probe() {
  const { profile: current, loading, loggingOut, logoutError, switchCompany, login, logout } = useAuth();
  runSwitchCompany = () => switchCompany(nextSwitchCompany);
  runLogin = (account, password) => login(account, password);
  runLogout = () => logout();
  return (
    <span
      data-testid="profile"
      data-loading={loading}
      data-logging-out={loggingOut}
      data-logout-error={logoutError ?? ''}
    >
      {current?.companyId ?? 'none'}
    </span>
  );
}

describe('切企时令牌与页面身份必须原子提交（9.6 复审 #1）', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    installTestWebLocks();
    window.localStorage.clear();
    nextSwitchCompany = 'company-b';
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    startAuthSession('access-a', 'refresh-a');
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('先确认新令牌对应的身份，再一次性提交令牌与 profile；中间窗口仍保持旧会话', async () => {
    let resolveNewProfile!: (value: Response) => void;
    const newProfilePending = new Promise<Response>((resolve) => {
      resolveNewProfile = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/switch-company')) {
        return response(200, success({ accessToken: 'access-b', refreshToken: 'refresh-b' }));
      }
      if (url.endsWith('/auth/me') && authorization === 'Bearer access-a') {
        return response(200, success(profile('company-a', 'member-a')));
      }
      if (url.endsWith('/auth/me') && authorization === 'Bearer access-b') {
        return newProfilePending;
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-a');
    const epochBeforeSwitch = getAuthSessionEpoch();

    let switchPromise!: Promise<void>;
    await act(async () => {
      switchPromise = runSwitchCompany!();
      await Promise.resolve();
      await Promise.resolve();
    });

    // 已发出 B 的 /auth/me，但身份尚未返回：localStorage 与登录会话必须仍是 A，
    // 这样在途保存看到的身份与凭据一致，不会出现「A 身份 + B 凭据」。
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/auth/switch-company'))).toBe(
      true,
    );
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input).endsWith('/auth/me') &&
          (init?.headers as Record<string, string> | undefined)?.Authorization === 'Bearer access-b',
      ),
    ).toBe(true);
    expect(getStoredTokens()).toEqual({
      accessToken: 'access-a',
      refreshToken: 'refresh-a',
    });
    expect(getAuthSessionEpoch()).toBe(epochBeforeSwitch);
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-a');

    await act(async () => {
      resolveNewProfile(response(200, success(profile('company-b', 'member-b'))));
      await switchPromise;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');
    expect(getStoredTokens()).toEqual({
      accessToken: 'access-b',
      refreshToken: 'refresh-b',
    });
    // 令牌与 profile 同步提交时递增登录会话代号，立即让旧保存失效。
    expect(getAuthSessionEpoch()).toBe(epochBeforeSwitch + 1);
  });

  it('服务端已受理切企、B 身份尚未提交时，旧 401 不登出也不刷新', async () => {
    let finishOld!: (res: Response) => void;
    let finishProfile!: (res: Response) => void;
    let readingB!: () => void;
    const profileStarted = new Promise<void>((resolve) => { readingB = resolve; });
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (url === '/old') return new Promise<Response>((resolve) => { finishOld = resolve; });
      if (url === '/api/v1/auth/switch-company') {
        return response(200, success({ accessToken: 'access-b', refreshToken: 'refresh-b' }));
      }
      if ((init?.headers as Record<string, string>).Authorization === 'Bearer access-b') {
        readingB();
        return new Promise<Response>((resolve) => { finishProfile = resolve; });
      }
      return response(200, success(profile('company-a', 'member-a')));
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => { root.render(<AuthProvider><Probe /></AuthProvider>); });
    const old = apiRequest('/old');
    let switching!: Promise<void>;
    await act(async () => {
      switching = runSwitchCompany!();
      await profileStarted;
    });
    finishOld(response(401, {}));
    await expect(old).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/v1/auth/refresh')).toBe(false);
    await act(async () => {
      finishProfile(response(200, success(profile('company-b', 'member-b'))));
      await switching;
    });
    expect(host.textContent).toBe('company-b');
    expect(getStoredTokens().refreshToken).toBe('refresh-b');
  });

  it.each(['network', '5xx'])('storage 事件前晚到的 /me 失败保留 B 凭据 (%s)', async (kind) => {
    let fail!: () => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve, reject) => {
      fail = () => kind === 'network' ? reject(new Error('offline')) : resolve(response(503, {}));
    })));
    await act(async () => { root.render(<AuthProvider><Probe /></AuthProvider>); });
    window.localStorage.setItem(
      AUTH_SESSION_STORAGE_KEY,
      JSON.stringify({ accessToken: 'access-b', refreshToken: 'refresh-b', sessionId: 'sid-b' }),
    );
    await act(async () => { fail(); });
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
    expect(host.textContent).toBe('none');
  });

  it('新身份读取失败：提交已轮换的 B 令牌并清空 profile，不留下 A 身份配失效令牌', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/switch-company')) {
        return response(200, success({ accessToken: 'access-b', refreshToken: 'refresh-b' }));
      }
      if (url.endsWith('/auth/me') && authorization === 'Bearer access-a') {
        return response(200, success(profile('company-a', 'member-a')));
      }
      if (url.endsWith('/auth/me')) {
        return response(401, { success: false, error: { code: 'UNAUTHORIZED', message: '失效' } });
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-a');
    const epochBeforeSwitch = getAuthSessionEpoch();

    await act(async () => {
      await expect(runSwitchCompany!()).rejects.toBeInstanceOf(ApiClientError);
      await Promise.resolve();
      await Promise.resolve();
    });

    // 服务端已受理 switch-company 并轮换了令牌：不能继续显示 A 再留着失效的 A 令牌；
    // 也不能清掉已经提交的 B 令牌。改为提交 B 令牌、清空 profile 与缓存。
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('none');
    expect(getStoredTokens()).toEqual({
      accessToken: 'access-b',
      refreshToken: 'refresh-b',
    });
    expect(getAuthSessionEpoch()).toBe(epochBeforeSwitch + 1);
  });

  it('其他标签页换令牌：旧 profile 立即清空，晚到的旧 /auth/me 成功响应不写回', async () => {
    let resolveOldMe!: (value: Response) => void;
    const oldMe = new Promise<Response>((resolve) => {
      resolveOldMe = resolve;
    });
    let resolveNewMe!: (value: Response) => void;
    const newMe = new Promise<Response>((resolve) => {
      resolveNewMe = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/me') && authorization === 'Bearer access-b') {
        return newMe;
      }
      if (url.endsWith('/auth/me')) {
        return oldMe;
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
    });
    const epochBefore = getAuthSessionEpoch();

    await act(async () => {
      // 另一标签页切企：本页 localStorage 被改写并收到 storage 事件。
      window.localStorage.setItem(
        AUTH_SESSION_STORAGE_KEY,
        JSON.stringify({ accessToken: 'access-b', refreshToken: 'refresh-b', sessionId: 'sid-b' }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: AUTH_SESSION_STORAGE_KEY,
          newValue: 'access-b',
          storageArea: window.localStorage,
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // 旧身份立即作废，B 身份返回前不再显示 A。
    expect(getAuthSessionEpoch()).toBe(epochBefore + 1);
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('none');

    await act(async () => {
      resolveNewMe(response(200, success(profile('company-b', 'member-b'))));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');

    // A 标签页的旧 /auth/me 晚到成功：不得覆盖 B 的 profile。
    await act(async () => {
      resolveOldMe(response(200, success(profile('company-a', 'member-a'))));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
  });

  it('旧 /auth/me 晚到失败：不得清掉其他标签页已经提交的新会话', async () => {
    let rejectOldMe!: (error: unknown) => void;
    const oldMe = new Promise<Response>((_resolve, reject) => {
      rejectOldMe = reject;
    });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/me') && authorization === 'Bearer access-b') {
        return response(200, success(profile('company-b', 'member-b')));
      }
      if (url.endsWith('/auth/me')) {
        return oldMe;
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      window.localStorage.setItem(
        AUTH_SESSION_STORAGE_KEY,
        JSON.stringify({ accessToken: 'access-b', refreshToken: 'refresh-b', sessionId: 'sid-b' }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: AUTH_SESSION_STORAGE_KEY,
          newValue: 'refresh-b',
          storageArea: window.localStorage,
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');

    await act(async () => {
      rejectOldMe(new Error('old request failed'));
      await Promise.resolve();
      await Promise.resolve();
    });
    // 旧请求失败不能走 clearAuthSession 把 B 的令牌删掉。
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
  });

  it('连续切企串行提交，第二次必须使用第一次提交的凭据，晚到的第一笔不能覆盖最终会话', async () => {
    let resolveFirstSwitch!: (value: Response) => void;
    const firstSwitchMe = new Promise<Response>((resolve) => {
      resolveFirstSwitch = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/switch-company')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { companyId?: string };
        if (body.companyId === 'company-c') {
          return response(200, success({ accessToken: 'access-c', refreshToken: 'refresh-c' }));
        }
        return response(200, success({ accessToken: 'access-b', refreshToken: 'refresh-b' }));
      }
      if (url.endsWith('/auth/me') && authorization === 'Bearer access-c') {
        return response(200, success(profile('company-c', 'member-c')));
      }
      if (url.endsWith('/auth/me') && authorization === 'Bearer access-b') {
        return firstSwitchMe;
      }
      if (url.endsWith('/auth/me')) {
        return response(200, success(profile('company-a', 'member-a')));
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-a');

    let firstSwitch!: Promise<void>;
    let secondSwitch!: Promise<void>;
    await act(async () => {
      nextSwitchCompany = 'company-b';
      firstSwitch = runSwitchCompany!();
      await Promise.resolve();
      nextSwitchCompany = 'company-c';
      secondSwitch = runSwitchCompany!();
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/switch-company'))).toHaveLength(1);
      resolveFirstSwitch(response(200, success(profile('company-b', 'member-b'))));
      await secondSwitch;
      await Promise.resolve();
    });
    const switches = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/switch-company'));
    expect(switches).toHaveLength(2);
    expect(switches[1]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer access-b' });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-c');
    expect(getStoredTokens()).toEqual({ accessToken: 'access-c', refreshToken: 'refresh-c' });

    await act(async () => {
      await firstSwitch;
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-c');
    expect(getStoredTokens()).toEqual({ accessToken: 'access-c', refreshToken: 'refresh-c' });
    await expect(firstSwitch).resolves.toBeUndefined();
  });

  it('普通令牌刷新持锁期间点击退出：等待刷新完成后用新凭据撤销服务端会话并返回 true（#5）', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/me')) {
        return response(200, success(profile('company-a', 'member-a')));
      }
      if (url.endsWith('/auth/logout') && authorization === 'Bearer access-a2') {
        return response(204, null);
      }
      if (url.endsWith('/auth/logout')) {
        return response(401, { success: false, error: { code: 'UNAUTHORIZED', message: '旧令牌失效' } });
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-a');

    let releaseLock!: () => void;
    const holdRefresh = withRotationLock(
      () =>
        new Promise<void>((resolve) => {
          releaseLock = resolve;
        }),
    );
    await Promise.resolve();

    let logoutPromise!: Promise<boolean>;
    await act(async () => {
      logoutPromise = runLogout!();
      await Promise.resolve();
      // 刷新尚未释放锁时，退出请求尚未发送。
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/logout'))).toHaveLength(0);
      setStoredTokens('access-a2', 'refresh-a2');
      releaseLock();
      await holdRefresh;
    });

    await expect(logoutPromise).resolves.toBe(true);
    const logoutCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/logout'));
    expect(logoutCalls).toHaveLength(1);
    expect(logoutCalls[0]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer access-a2' });
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('none');
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toBe('');
  });

  it('退出等待另一页普通轮换时，旧身份作废并重读 /me，退出只使用轮换后的凭据', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (path) => String(path).endsWith('/auth/me')
      ? response(200, success(profile('company-a', 'member-a')))
      : response(204, null));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    const before = getAuthSessionEpoch();
    let release!: () => void;
    const rotating = withRotationLock(() => new Promise<void>((resolve) => { release = resolve; }));
    await Promise.resolve();
    let logout!: Promise<boolean>;
    await act(async () => {
      logout = runLogout!();
      rotateInOtherTab(true);
      expect(getAuthSessionEpoch()).toBe(before + 1);
      release();
      await rotating;
      expect(await logout).toBe(true);
    });
    const requests = fetchMock.mock.calls.map(([url, init]) => [url, (init?.headers as Record<string, string>).Authorization]);
    expect(requests).toContainEqual(['/api/v1/auth/me', 'Bearer rotated-access']);
    expect(requests).toContainEqual(['/api/v1/auth/logout', 'Bearer rotated-access']);
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
  });

  it('跨页轮换后退出失败：不吞 500，仍结束加载并清除当前会话', async () => {
    let finishMe!: (value: Response) => void;
    const pendingMe = new Promise<Response>((resolve) => { finishMe = resolve; });
    const currentProfile = profile('company-a', 'member-a');
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/me')) {
        return authorization === 'Bearer rotated-access' ? pendingMe : response(200, success(currentProfile));
      }
      if (url.endsWith('/auth/logout') && authorization === 'Bearer rotated-access') {
        return response(500, {
          success: false, error: { code: 'INTERNAL_ERROR', message: '退出服务不可用' },
        });
      }
      return response(401, { success: false, error: { code: 'UNAUTHORIZED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    let release!: () => void;
    const rotating = withRotationLock(() => new Promise<void>((resolve) => { release = resolve; }));
    await Promise.resolve();

    await act(async () => {
      const failedLogout = expect(runLogout!()).rejects.toMatchObject({ status: 500 });
      rotateInOtherTab(false);
      release();
      await rotating;
      await failedLogout;
    });
    const probe = () => host.querySelector<HTMLElement>('[data-testid="profile"]');
    // 500 仍向上抛出，不伪装成撤销成功；但当前会话的本地凭据与身份必须清除。
    expect(probe()?.dataset.loading).toBe('false');
    expect(probe()?.dataset.loggingOut).toBe('false');
    expect(probe()?.textContent).toBe('none');
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });

    // 跨页轮换发起、退出已清理后，晚到的 /me 也不得把旧身份写回。
    await act(async () => finishMe(response(200, success(currentProfile))));
    expect(probe()?.dataset.loading).toBe('false');
    expect(probe()?.textContent).toBe('none');
  });

  it('服务器报告旧退出已被切企取代时，等待跨页新身份且保留凭据', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/me')) {
        return response(200, success(authorization === 'Bearer access-b'
          ? profile('company-b', 'member-b') : profile('company-a', 'member-a')));
      }
      return response(409, { success: false, error: { code: 'SESSION_REPLACED', message: '当前会话已切换企业' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    await act(async () => {
      await expect(runLogout!()).resolves.toBe(false);
    });
    expect(getStoredTokens()).toEqual({ accessToken: 'access-a', refreshToken: 'refresh-a' });
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toBe('');

    await act(async () => {
      window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify({
        accessToken: 'access-b', refreshToken: 'refresh-b', sessionId: 'different-company-session',
      }));
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
  });

  it('当前会话退出收到 410 SESSION_INACTIVE：清除凭据、身份和查询缓存', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/auth/me')) {
        return response(200, success(profile('company-a', 'member-a')));
      }
      if (url.endsWith('/auth/logout')) {
        return response(410, {
          success: false, error: { code: 'SESSION_INACTIVE', message: '原会话已失效，请重新验证登录身份' },
        });
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
          <BusinessCacheProbe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-a');
    await act(async () => {
      seedBusinessCache!({ tenantName: '租客甲', amount: 5200 });
    });
    expect(host.querySelector('[data-testid="bills"]')?.textContent).toBe('loaded');
    const epochBeforeLogout = getAuthSessionEpoch();

    await act(async () => {
      await expect(runLogout!()).resolves.toBe(true);
    });

    // 410 表示服务端会话已失效，按退出成功处理，同时清掉本地凭据、身份与业务缓存。
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('none');
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toBe('');
    expect(businessQueryClient?.getQueryData(['tenant-bills'])).toBe(undefined);
    expect(host.querySelector('[data-testid="bills"]')?.textContent).toBe('none');
    expect(getAuthSessionEpoch()).toBe(epochBeforeLogout + 1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/logout'))).toHaveLength(1);
  });

  it('旧退出的 410 晚于新登录到达时，新会话仍保留', async () => {
    let resolveLogout!: (value: Response) => void;
    const lateLogout = new Promise<Response>((resolve) => { resolveLogout = resolve; });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/me')) {
        return response(200, success(authorization === 'Bearer access-b'
          ? profile('company-b', 'member-b') : profile('company-a', 'member-a')));
      }
      if (url.endsWith('/auth/logout')) {
        return lateLogout;
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-a');

    let logoutPromise!: Promise<boolean>;
    await act(async () => {
      logoutPromise = runLogout!();
      await Promise.resolve();
    });
    const logoutCalls = fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/logout'));
    expect(logoutCalls).toHaveLength(1);
    expect(logoutCalls[0]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer access-a' });

    // 另一页完成新登录，提交 B 的凭据和身份。
    await act(async () => {
      window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify({
        accessToken: 'access-b', refreshToken: 'refresh-b', sessionId: 'session-b',
      }));
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');

    await act(async () => {
      resolveLogout(response(410, {
        success: false, error: { code: 'SESSION_INACTIVE', message: '原会话已失效，请重新验证登录身份' },
      }));
      await expect(logoutPromise).resolves.toBe(false);
    });

    // 旧退出的失败结果不能清掉已经提交的新会话。
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');
  });

  it.each([
    { status: 410, code: 'SESSION_INACTIVE', message: '原会话已失效，请重新验证登录身份' },
    { status: 401, code: 'UNAUTHORIZED', message: '凭据过期' },
    { status: 500, code: 'INTERNAL_ERROR', message: '退出服务不可用' },
  ])('旧退出收到 $status 时先清除原会话，再交锁给另一页的新登录', async ({ status, code, message }) => {
    let resolveLogout!: (value: Response) => void;
    const pendingLogout = new Promise<Response>((resolve) => { resolveLogout = resolve; });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/me')) {
        return response(200, success(authorization === 'Bearer access-b'
          ? profile('company-b', 'member-b') : profile('company-a', 'member-a')));
      }
      if (url.endsWith('/auth/refresh')) return response(401, { success: false, error: { code, message } });
      if (url.endsWith('/auth/logout')) return pendingLogout;
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-a');

    const nextTokens = { accessToken: 'access-b', refreshToken: 'refresh-b' };
    let tokensAtHandoff: ReturnType<typeof getStoredTokens> | undefined;
    await act(async () => {
      const oldLogout = runLogout!();
      const outcome = status === 410
        ? expect(oldLogout).resolves.toBe(true)
        : status === 401
          ? expect(oldLogout).rejects.toThrow('未能确认服务器会话已退出')
          : expect(oldLogout).rejects.toMatchObject({ status, code });
      expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/logout', expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer access-a' }),
      }));
      // B 已准备好提交，在 A 的退出响应抵达前排队等同一把锁。
      const commitNewLogin = withRotationLock(() => {
        tokensAtHandoff = getStoredTokens();
        window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify({ ...nextTokens, sessionId: 'session-b' }));
      }, true);
      expect(tokensAtHandoff).toBeUndefined();
      resolveLogout(response(status, { success: false, error: { code, message } }));
      await Promise.all([outcome, commitNewLogin]);
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
    });

    expect(tokensAtHandoff).toEqual({ accessToken: null, refreshToken: null });
    expect(getStoredTokens()).toEqual(nextTokens);
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toBe('');
  });

  it('access token 已过期时点退出：持锁刷新后重发 /auth/logout 完成服务端撤销（#5）', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/me')) {
        return response(200, success(profile('company-a', 'member-a')));
      }
      if (url.endsWith('/auth/refresh')) {
        return response(200, success({ accessToken: 'access-a2', refreshToken: 'refresh-a2' }));
      }
      if (url.endsWith('/auth/logout') && authorization === 'Bearer access-a2') {
        return response(204, null);
      }
      if (url.endsWith('/auth/logout')) {
        return response(401, { success: false, error: { code: 'UNAUTHORIZED', message: '过期' } });
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    let result = false;
    await act(async () => {
      result = await runLogout!();
    });
    expect(result).toBe(true);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh'))).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/logout'))).toHaveLength(2);
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
  });

  it('跨页切企持锁期间点退出：等待切企完成后返回 false，不撤销也不清掉 B 会话（#5）', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/auth/me')) {
        return response(200, success(profile('company-a', 'member-a')));
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    let releaseSwitch!: () => void;
    const holdSwitch = withRotationLock(
      () =>
        new Promise<void>((resolve) => {
          releaseSwitch = resolve;
        }),
    );
    await Promise.resolve();

    let logoutPromise!: Promise<boolean>;
    await act(async () => {
      logoutPromise = runLogout!();
      await Promise.resolve();
      startAuthSession('access-b', 'refresh-b');
      releaseSwitch();
      await holdSwitch;
    });

    await expect(logoutPromise).resolves.toBe(false);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/auth/logout'))).toHaveLength(0);
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
  });

  it('升级页的旧访问凭据过期时仍清除本地会话并提示退出尚未确认', async () => {
    window.localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
    window.localStorage.setItem('mengine_access_token', 'legacy-access');
    window.localStorage.setItem('mengine_refresh_token', 'legacy-refresh');
    window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
    const fetchMock = vi.fn<typeof fetch>(async (path) => String(path).endsWith('/auth/me')
      ? response(200, success(profile('company-a', 'member-a')))
      : response(401, { success: false, error: { code: 'UNAUTHORIZED', message: 'expired' } }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    await act(async () => {
      await expect(runLogout!()).rejects.toThrow('未能确认服务器会话已退出');
    });
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(window.localStorage.getItem('mengine_refresh_token')).toBeNull();
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('none');
  });

  it('退出时访问和刷新都返回 401，仍不报告成功但清除本地会话', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (path) => String(path).endsWith('/auth/me')
      ? response(200, success(profile('company-a', 'member-a')))
      : response(401, { success: false, error: { code: 'UNAUTHORIZED', message: 'expired' } }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    await act(async () => {
      await expect(runLogout!()).rejects.toThrow('未能确认服务器会话已退出');
    });
    expect(fetchMock.mock.calls.map(([path]) => path)).toContain('/api/v1/auth/refresh');
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('none');
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError)
      .toBe('未能确认服务器会话已退出，请重新验证登录身份');
  });

  it('/auth/logout 返回 500 时不吞错但清除本地会话（#5）', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/auth/me')) {
        return response(200, success(profile('company-a', 'member-a')));
      }
      if (url.endsWith('/auth/logout')) {
        return response(500, { success: false, error: { code: 'INTERNAL_ERROR', message: '退出服务异常' } });
      }
      return response(500, { success: false, error: { code: 'UNEXPECTED', message: url } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await expect(runLogout!()).rejects.toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    });
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('none');
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toBe('退出服务异常');
  });

  it('退出请求网络失败时，清除本地会话、记录提示并传回原错误', async () => {
    const networkError = new TypeError('网络不可用');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => {
      if (String(path).endsWith('/auth/me')) return response(200, success(profile('company-a', 'member-a')));
      throw networkError;
    }));
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));

    await act(async () => {
      await expect(runLogout!()).rejects.toBe(networkError);
    });

    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('none');
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toBe('网络不可用');
  });

  it.each(['Web Locks', 'Web Locks 空锁', 'deleteDatabase', 'deleteDatabase 同步异常', 'open', 'open 同步异常'] as const)(
    '获取会话锁失败（%s）时，清除 A 的本地会话和缓存并提示退出未确认',
    async (failure) => {
      if (failure === 'Web Locks') {
        vi.stubGlobal('navigator', {
          locks: { request: vi.fn().mockRejectedValue(new DOMException('锁请求被拒绝', 'AbortError')) },
        });
      } else if (failure === 'Web Locks 空锁') {
        vi.stubGlobal('navigator', {
          locks: { request: (_name: string, _options: unknown, run: LockGrantedCallback<unknown>) => run(null) },
        });
      } else {
        installTestIndexedDB(failure);
      }
      const fetchMock = vi.fn<typeof fetch>(async () => response(200, success(profile('company-a', 'member-a'))));
      vi.stubGlobal('fetch', fetchMock);
      await act(async () => root.render(<AuthProvider><Probe /><BusinessCacheProbe /></AuthProvider>));
      await act(async () => { seedBusinessCache!({ tenantName: '租客甲' }); });
      const probe = () => host.querySelector<HTMLElement>('[data-testid="profile"]');
      expect(probe()?.textContent).toBe('company-a');
      expect(host.querySelector('[data-testid="bills"]')?.textContent).toBe('loaded');
      const epoch = getAuthSessionEpoch();

      await act(async () => {
        await expect(runLogout!()).rejects.toThrow('登录会话锁不可用');
      });

      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/auth/me']);
      expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
      expect(getAuthSessionEpoch()).toBe(epoch + 1);
      expect(probe()?.textContent).toBe('none');
      expect(probe()?.dataset.loggingOut).toBe('false');
      expect(probe()?.dataset.logoutError).toBe('未能确认服务器会话已退出，登录会话锁不可用，请重新验证登录身份');
      expect(businessQueryClient?.getQueryData(['tenant-bills'])).toBeUndefined();
    },
  );

  it.each([false, true])('等锁时 A 在另一页轮换，storage 事件已到达=%s，锁失败仍删除轮换后的 A', async (delivered) => {
    vi.stubGlobal('navigator', { locks: { request: async () => {
      rotateInOtherTab(delivered);
      throw new DOMException('锁请求被拒绝', 'AbortError');
    } } });
    vi.stubGlobal('fetch', vi.fn(async () => response(200, success(profile('company-a', 'member-a')))));
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    const key = tokenKeyForCurrentSession();
    const epoch = getAuthSessionEpoch();

    await act(async () => { await expect(runLogout!()).rejects.toThrow('登录会话锁不可用'); });

    expect(getAuthSessionEpoch()).toBe(epoch + (delivered ? 2 : 1));
    expect(window.localStorage.getItem(key)).toBeNull();
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    const probe = host.querySelector<HTMLElement>('[data-testid="profile"]');
    expect(probe?.textContent).toBe('none');
    expect(probe?.dataset.logoutError).toBe('未能确认服务器会话已退出，登录会话锁不可用，请重新验证登录身份');
  });

  it('无锁核对看到 A，第一笔删除落地前另一页提交 B，保留 B 并返回 false', async () => {
    vi.resetModules();
    const otherTab = await import('@/lib/auth-session');
    vi.stubGlobal('navigator', { locks: { request: vi.fn().mockRejectedValue(new Error('锁不可用')) } });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_path, init) => response(200, success(
      (init?.headers as Record<string, string>).Authorization === 'Bearer access-b'
        ? profile('company-b', 'member-b') : profile('company-a', 'member-a'),
    ))));
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    const remove = Storage.prototype.removeItem;
    const deletion = vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(function (this: Storage, key) {
      otherTab.startAuthSession('access-b', 'refresh-b');
      remove.call(this, key);
    });
    const epoch = getAuthSessionEpoch();

    await act(async () => { await expect(runLogout!()).resolves.toBe(false); });

    expect(deletion).toHaveBeenCalled();
    expect(getAuthSessionEpoch()).toBe(epoch);
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
    expect(window.localStorage.getItem('mengine_access_token')).toBe('session-v2-isolated');
    expect(window.localStorage.getItem('mengine_refresh_token')).toBe('session-v2-isolated');
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY })); });
    const probe = host.querySelector<HTMLElement>('[data-testid="profile"]');
    expect(probe?.textContent).toBe('company-b');
    expect(probe?.dataset.logoutError).toBe('');
  });

  it('无锁核对 A 后、撤销标记写入前 B 用相同令牌登录，只按会话代号识别 B', async () => {
    vi.resetModules();
    const otherTab = await import('@/lib/auth-session');
    vi.stubGlobal('navigator', { locks: { request: vi.fn().mockRejectedValue(new Error('锁不可用')) } });
    vi.stubGlobal('fetch', vi.fn(async () => response(200, success(profile('company-a', 'member-a')))));
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    const originalId = otherTab.getBoundSessionId();
    const set = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(function (this: Storage, key, value) {
      otherTab.startAuthSession('access-a', 'refresh-a');
      set.call(this, key, value);
    });

    await act(async () => { await expect(runLogout!()).resolves.toBe(false); });

    const head = JSON.parse(window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY)!);
    expect(head.sessionId).toBe(otherTab.getBoundSessionId());
    expect(head.sessionId).not.toBe(originalId);
    expect(getStoredTokens()).toEqual({ accessToken: 'access-a', refreshToken: 'refresh-a' });
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toBe('');
  });

  it.each([false, true])('共享指针仍是 A、令牌记录暂时不可读，获取锁失败=%s，退出仍清理 A', async (lockFails) => {
    const fetchMock = vi.fn(async () => response(200, success(profile('company-a', 'member-a'))));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    const key = tokenKeyForCurrentSession();
    window.localStorage.setItem(key, '{');
    if (lockFails) vi.stubGlobal('navigator', { locks: { request: vi.fn().mockRejectedValue(new Error('锁不可用')) } });

    await act(async () => { await expect(runLogout!()).rejects.toThrow('未能确认服务器会话已退出'); });

    expect(window.localStorage.getItem(key)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const probe = host.querySelector<HTMLElement>('[data-testid="profile"]');
    expect(probe?.textContent).toBe('none');
    expect(probe?.dataset.logoutError).toContain('未能确认服务器会话已退出');
  });

  it('服务端明确报告 SESSION_REPLACED 时，同一 A 的轮换不遮住服务端响应', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => {
      if (String(path).endsWith('/auth/me')) return response(200, success(profile('company-a', 'member-a')));
      rotateInOtherTab(true);
      return response(409, { success: false, error: { code: 'SESSION_REPLACED', message: '会话已切换' } });
    }));
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));

    await act(async () => { await expect(runLogout!()).resolves.toBe(false); });

    expect(getStoredTokens()).toEqual({ accessToken: 'rotated-access', refreshToken: 'rotated-refresh' });
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toBe('');
  });

  it('旧格式 A 在升级时已无法取得锁，退出立即对新页面失效，恢复锁后清掉历史凭据', async () => {
    window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify({
      sessionId: 'legacy-a', accessToken: 'legacy-access', refreshToken: 'legacy-refresh',
    }));
    window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
    const request = vi.fn().mockRejectedValue(new Error('锁不可用'));
    vi.stubGlobal('navigator', { locks: { request } });
    vi.stubGlobal('fetch', vi.fn(async () => response(200, success(profile('company-a', 'member-a')))));
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));

    await act(async () => { await expect(runLogout!()).rejects.toThrow('登录会话锁不可用'); });

    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toContain('登录会话锁不可用');
    installTestWebLocks();
    await act(async () => {
      root.render(<AuthProvider key="reload"><Probe /></AuthProvider>);
    });
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('none');
    expect(window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY)).toBe(JSON.stringify({ sessionId: 'legacy-a', scoped: true }));
    expect(window.localStorage.getItem(tokenKeyForCurrentSession())).toBeNull();
  });

  it('获取锁失败前另一页已提交 B，storage 事件尚未到达时也要保留 B', async () => {
    const nextTokens = { accessToken: 'access-b', refreshToken: 'refresh-b' };
    vi.stubGlobal('navigator', {
      locks: {
        async request() {
          window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify({ ...nextTokens, sessionId: 'session-b' }));
          throw new DOMException('锁请求被拒绝', 'AbortError');
        },
      },
    });
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      return response(200, success(authorization === 'Bearer access-b'
        ? profile('company-b', 'member-b') : profile('company-a', 'member-a')));
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    const epoch = getAuthSessionEpoch();

    await act(async () => {
      await expect(runLogout!()).resolves.toBe(false);
    });

    expect(getStoredTokens()).toEqual(nextTokens);
    expect(getAuthSessionEpoch()).toBe(epoch);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/auth/me']);
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
    });
    const probe = host.querySelector<HTMLElement>('[data-testid="profile"]');
    expect(probe?.textContent).toBe('company-b');
    expect(probe?.dataset.logoutError).toBe('');
  });

  it.each([
    { status: 204, companyAfterClose: 'company-a' },
    { status: 401, companyAfterClose: 'company-a' },
    { status: 204, companyAfterClose: 'company-b' },
  ])('持锁时 IndexedDB 连接关闭，$companyAfterClose 在退出响应 $status 到达前仍是当前会话',
    async ({ status, companyAfterClose }) => {
      const connection = installTestIndexedDB();
      const newLogin = companyAfterClose === 'company-b';
      const nextTokens = { accessToken: 'access-b', refreshToken: 'refresh-b' };
      const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
        if (String(input).endsWith('/auth/me')) {
          const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
          return response(200, success(authorization === 'Bearer access-b'
            ? profile('company-b', 'member-b') : profile('company-a', 'member-a')));
        }
        if (String(input).endsWith('/auth/logout')) {
          expect(connection.onclose).toEqual(expect.any(Function));
          connection.onclose!();
          if (newLogin) {
            // B 已提交到共享存储，storage 事件还未到达。
            window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify({ ...nextTokens, sessionId: 'session-b' }));
          }
          return status === 204
            ? response(204, null)
            : response(401, { success: false, error: { code: 'UNAUTHORIZED', message: '过期' } });
        }
        return response(500, { success: false, error: { code: 'UNEXPECTED', message: String(input) } });
      });
      vi.stubGlobal('fetch', fetchMock);
      await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
      const probe = () => host.querySelector<HTMLElement>('[data-testid="profile"]');
      expect(probe()?.textContent).toBe('company-a');

      await act(async () => {
        const pending = runLogout!();
        if (newLogin) await expect(pending).resolves.toBe(false);
        else await expect(pending).rejects.toThrow('登录会话锁不可用');
      });

      expect(connection.close).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/v1/auth/refresh');
      expect(probe()?.dataset.loggingOut).toBe('false');
      if (newLogin) {
        expect(getStoredTokens()).toEqual(nextTokens);
        expect(probe()?.textContent).toBe('company-b');
        expect(probe()?.dataset.logoutError).toBe('');
      } else {
        expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
        expect(probe()?.textContent).toBe('none');
        expect(probe()?.dataset.logoutError).toBe('未能确认服务器会话已退出，登录会话锁不可用，请重新验证登录身份');
      }
    },
  );

  it.each([false, true])('持锁期间连接关闭后，同一 A 轮换且 storage 事件已到达=%s，清理最新凭据', async (delivered) => {
    const connection = installTestIndexedDB();
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith('/auth/me')) return response(200, success(profile('company-a', 'member-a')));
      connection.onclose!();
      rotateInOtherTab(delivered);
      return response(204, null);
    }));
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    const key = tokenKeyForCurrentSession();

    await act(async () => { await expect(runLogout!()).rejects.toThrow('登录会话锁不可用'); });

    expect(connection.close).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(key)).toBeNull();
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    const probe = host.querySelector<HTMLElement>('[data-testid="profile"]');
    expect(probe?.textContent).toBe('none');
    expect(probe?.dataset.logoutError).toBe('未能确认服务器会话已退出，登录会话锁不可用，请重新验证登录身份');
  });

  it('并发登录被取代后返回 false，不覆盖后提交的新会话（#6）', async () => {
    let resolveMeA!: (res: Response) => void;
    let meAStarted!: () => void;
    const meAInFlight = new Promise<void>((resolve) => {
      meAStarted = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith('/auth/login')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { account?: string };
        if (body.account === 'user-b') {
          return response(200, success({ tokens: { accessToken: 'access-b', refreshToken: 'refresh-b' } }));
        }
        return response(200, success({ tokens: { accessToken: 'access-a-new', refreshToken: 'refresh-a-new' } }));
      }
      if (url.endsWith('/auth/me') && authorization === 'Bearer access-a-new') {
        meAStarted();
        return new Promise<Response>((resolve) => {
          resolveMeA = resolve;
        });
      }
      if (url.endsWith('/auth/me') && authorization === 'Bearer access-b') {
        return response(200, success(profile('company-b', 'member-b')));
      }
      return response(200, success(profile('company-a', 'member-a')));
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    let loginAPromise!: Promise<boolean>;
    let loginBResult = false;
    await act(async () => {
      loginAPromise = runLogin!('user-a', 'pass');
      await meAInFlight;
      loginBResult = await runLogin!('user-b', 'pass');
    });
    expect(loginBResult).toBe(true);
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');

    await act(async () => {
      resolveMeA(response(200, success(profile('company-a', 'member-a'))));
    });
    await expect(loginAPromise).resolves.toBe(false);
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-b');
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
  });
});

describe('无 sessionId 的历史会话退出', () => {
  const storage = window.localStorage;
  const accessKey = 'mengine_access_token';
  const refreshKey = 'mengine_refresh_token';
  const a = { accessToken: 'old-access-a', refreshToken: 'old-refresh-a' };
  const b = { accessToken: 'old-access-b', refreshToken: 'old-refresh-b' };
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    storage.clear();
    host = document.createElement('div');
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    storage.clear();
  });

  function writeLegacy(tokens: typeof a, inline: boolean) {
    storage.setItem(accessKey, tokens.accessToken);
    storage.setItem(refreshKey, tokens.refreshToken);
    if (inline) storage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(tokens));
  }

  async function mountLegacyA(inline: boolean) {
    writeLegacy(a, inline);
    window.dispatchEvent(new StorageEvent('storage', { key: accessKey }));
    const fetchMock = vi.fn<typeof fetch>(async path => String(path).endsWith('/auth/me')
      ? response(200, success(profile('company-a', 'member-a')))
      : response(204, null));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));
    expect(host.querySelector('[data-testid="profile"]')?.textContent).toBe('company-a');
    return fetchMock;
  }

  function disableLocks() {
    vi.stubGlobal('navigator', { locks: { request: vi.fn().mockRejectedValue(new Error('锁不可用')) } });
  }

  it.each([false, true])('持续无锁时旧页也读不到 A 的凭据，含内联副本=%s', async inline => {
    disableLocks();
    const fetchMock = await mountLegacyA(inline);

    await act(async () => { await expect(runLogout!()).rejects.toThrow('登录会话锁不可用'); });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/auth/me']);
    expect(storage.getItem(accessKey)).toBeNull();
    expect(storage.getItem(refreshKey)).toBeNull();
    expect(JSON.parse(storage.getItem(AUTH_SESSION_STORAGE_KEY) ?? 'null')?.accessToken).toBeUndefined();
    expect(JSON.parse(storage.getItem(AUTH_SESSION_STORAGE_KEY) ?? 'null')?.refreshToken).toBeUndefined();
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError)
      .toBe('未能确认服务器会话已退出，登录会话锁不可用，请重新验证登录身份');
  });

  it.each([false, true])('A 写撤销标记时旧页提交无代号的 B，含内联副本=%s', async inline => {
    disableLocks();
    const fetchMock = await mountLegacyA(inline);
    const set = Storage.prototype.setItem;
    const revoked: string[] = [];
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith(AUTH_SESSION_STORAGE_KEY + ':revoked:') && value === '1') {
        writeLegacy(b, inline);
        revoked.push(key);
      }
      set.call(this, key, value);
    });

    await act(async () => { await expect(runLogout!()).resolves.toBe(false); });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/auth/me']);
    expect(revoked).toHaveLength(1);
    expect(storage.getItem(revoked[0]!)).toBe('1');
    expect(storage.getItem(accessKey)).toBe(b.accessToken);
    expect(storage.getItem(refreshKey)).toBe(b.refreshToken);
    if (inline) expect(JSON.parse(storage.getItem(AUTH_SESSION_STORAGE_KEY)!)).toEqual(b);
    expect(getStoredTokens()).toEqual({ accessToken: b.accessToken, refreshToken: inline ? b.refreshToken : null });
    expect(host.querySelector<HTMLElement>('[data-testid="profile"]')?.dataset.logoutError).toBe('');
  });

  it.each([false, true])('两次旧键删除之间 B 提交了相同 bearer 和新 refresh，含内联副本=%s', async inline => {
    disableLocks();
    await mountLegacyA(inline);
    const next = { accessToken: a.accessToken, refreshToken: b.refreshToken };
    const remove = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
      remove.call(this, key);
      if (key === refreshKey) writeLegacy(next, inline);
    });

    await act(async () => { await expect(runLogout!()).resolves.toBe(false); });

    expect(storage.getItem(accessKey)).toBe(next.accessToken);
    expect(storage.getItem(refreshKey)).toBe(next.refreshToken);
    if (inline) expect(JSON.parse(storage.getItem(AUTH_SESSION_STORAGE_KEY)!)).toEqual(next);
    expect(getStoredTokens()).toEqual({ accessToken: next.accessToken, refreshToken: inline ? next.refreshToken : null });
  });

  it.each([
    { inline: false, missingMarker: false },
    { inline: true, missingMarker: false },
    { inline: true, missingMarker: true },
  ])('配额拒写时在交锁前清除 A 并记录失败，内联=$inline、缺少预留键=$missingMarker', async ({ inline, missingMarker }) => {
    installTestWebLocks();
    const fetchMock = await mountLegacyA(inline);
    const { sessionId, scoped } = JSON.parse(storage.getItem(AUTH_SESSION_STORAGE_KEY)!);
    const revoked = AUTH_SESSION_STORAGE_KEY + ':revoked:' + sessionId;
    const key = tokenKeyForCurrentSession();
    expect(scoped).toBe(true);
    expect(storage.getItem(revoked)).toBe('0');
    expect(JSON.parse(storage.getItem(key)!)).toEqual({ accessToken: a.accessToken, refreshToken: inline ? a.refreshToken : null });
    expect(storage.getItem(accessKey)).toBeNull();
    expect(storage.getItem(refreshKey)).toBeNull();
    expect(Object.keys(storage).join(' ')).not.toMatch(/old-(access|refresh)-a/);
    // 已经运行过旧迁移的浏览器可能没有预留键。仍在运行的旧页也可能写回分离键。
    if (missingMarker) storage.removeItem(revoked);
    writeLegacy(a, false);

    const message = '本地会话撤销标记写入失败，请重新验证登录身份';
    const writes: { held: boolean; tokens: (string | null)[] }[] = [];
    let held = false;
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, run: LockGrantedCallback<unknown>) => {
      held = true;
      try {
        return await run({ name: 'mengine-auth-rotation', mode: 'exclusive' });
      } finally {
        held = false;
      }
    } } });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
      expect([name, value]).toEqual([revoked, '1']);
      writes.push({ held, tokens: [this.getItem(key), this.getItem(accessKey), this.getItem(refreshKey)] });
      throw new DOMException('存储已满', 'QuotaExceededError');
    });

    await act(async () => { await expect(runLogout!()).rejects.toThrow(message); });

    expect(writes).toEqual([{ held: true, tokens: [null, null, null] }]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/auth/me', '/api/v1/auth/logout']);
    expect(storage.getItem(key)).toBeNull();
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    const probe = host.querySelector<HTMLElement>('[data-testid="profile"]');
    expect(probe?.textContent).toBe('none');
    expect(probe?.dataset.logoutError).toBe(message);
  });

  it('升级前只有固定撤销标记时保持已退出，显式新登录接管后可正常读取', async () => {
    installTestWebLocks();
    writeLegacy(a, true);
    storage.setItem(AUTH_SESSION_STORAGE_KEY + ':revoked:legacy-fixed', '1');
    window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<AuthProvider><Probe /></AuthProvider>));

    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(JSON.parse(storage.getItem(AUTH_SESSION_STORAGE_KEY)!)).toEqual(a);
    expect(storage.getItem(accessKey)).toBe(a.accessToken);
    expect(storage.getItem(refreshKey)).toBe(a.refreshToken);
    await act(async () => startAuthSession(b.accessToken, b.refreshToken));
    expect(getStoredTokens()).toEqual(b);
    expect(storage.getItem(AUTH_SESSION_STORAGE_KEY + ':revoked:legacy-fixed')).toBeNull();
  });
});

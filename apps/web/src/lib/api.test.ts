// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTestWebLocks } from './test-web-locks';
import {
  AUTH_SESSION_STORAGE_KEY,
  ApiClientError,
  apiDownloadFile,
  apiRequest,
  clearAuthSession,
  getAuthSessionEpoch,
  getStoredTokens,
  isStoredAuthSessionCurrent,
  startAuthSession,
  subscribeAuthSessionChange,
} from './api';
import { clearAuthSessionIfOwned, getBoundSessionId, migrateLegacyAuthSession, setStoredTokens } from './auth-session';

function response(
  status: number,
  body: unknown,
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    json: async () => body,
    headers: new Headers(),
    blob: async () => new Blob(),
  } as unknown as Response;
}

function success<T>(data: T) {
  return { success: true, data, meta: { requestId: 'test', timestamp: '', pagination: null } };
}

function failure(code: string, message = '未授权') {
  return { success: false, error: { code, message, details: null } };
}

describe('apiRequest 401 自动重发必须复核登录会话（9.6 复审 #1）', () => {
  beforeEach(() => {
    installTestWebLocks();
    window.localStorage.clear();
    clearAuthSession();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('同一会话内 401 仍正常刷新令牌并重发一次', async () => {
    startAuthSession('access-a', 'refresh-a');
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(401, failure('UNAUTHORIZED')))
      .mockResolvedValueOnce(
        response(200, success({ accessToken: 'access-a2', refreshToken: 'refresh-a2' })),
      )
      .mockResolvedValueOnce(response(200, success({ ok: true })));
    vi.stubGlobal('fetch', fetchMock);

    const result = await apiRequest<{ ok: boolean }>('/api/v1/thing');
    expect(result.data.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/v1/auth/refresh');
    expect(fetchMock.mock.calls[2]?.[1]?.headers).toEqual({
      Authorization: 'Bearer access-a2',
    });
    expect(getStoredTokens()).toEqual({
      accessToken: 'access-a2',
      refreshToken: 'refresh-a2',
    });
  });

  it('请求在途期间切企：拿到 401 后不得用 B 的 refresh token 重发 A 的请求', async () => {
    startAuthSession('access-a', 'refresh-a');
    let resolveFirst!: (value: Response) => void;
    const first = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>().mockReturnValueOnce(first);
    vi.stubGlobal('fetch', fetchMock);

    const pending = apiRequest('/api/v1/views/ROOM_JOINT');
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: 'Bearer access-a',
    });

    // 切企成功：令牌与登录会话代号同步换新。
    startAuthSession('access-b', 'refresh-b');
    resolveFirst(response(401, failure('UNAUTHORIZED')));

    const error = await pending.catch((err) => err as unknown);
    expect(error).toBeInstanceOf(ApiClientError);
    expect((error as ApiClientError).code).toBe('SESSION_CHANGED');
    // 没有 refresh，也没有用 B 的令牌重发原请求。
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getStoredTokens()).toEqual({
      accessToken: 'access-b',
      refreshToken: 'refresh-b',
    });
  });

  it('刷新令牌期间切企：丢弃刷新结果，不覆盖新会话令牌', async () => {
    startAuthSession('access-a', 'refresh-a');
    let resolveRefresh!: (value: Response) => void;
    const refresh = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(401, failure('UNAUTHORIZED')))
      .mockReturnValueOnce(refresh);
    vi.stubGlobal('fetch', fetchMock);

    const pending = apiRequest('/api/v1/views/ROOM_JOINT');
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/v1/auth/refresh');

    startAuthSession('access-b', 'refresh-b');
    resolveRefresh(
      response(200, success({ accessToken: 'access-a2', refreshToken: 'refresh-a2' })),
    );

    await expect(pending).rejects.toBeInstanceOf(ApiClientError);
    // 刷新结果没有覆盖切企后的令牌，也没有第三次重发。
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getStoredTokens()).toEqual({
      accessToken: 'access-b',
      refreshToken: 'refresh-b',
    });
  });

  it('登录 / 切企读身份使用显式令牌时不参与 localStorage 自动刷新', async () => {
    startAuthSession('access-a', 'refresh-a');
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(401, failure('UNAUTHORIZED')));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      apiRequest('/api/v1/auth/me', { accessToken: 'access-b' }),
    ).rejects.toBeInstanceOf(ApiClientError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      Authorization: 'Bearer access-b',
    });
    // 未提交的新会话不触碰 localStorage。
    expect(getStoredTokens()).toEqual({
      accessToken: 'access-a',
      refreshToken: 'refresh-a',
    });
  });

  it('下载文件在途切企后同样不自动重发', async () => {
    startAuthSession('access-a', 'refresh-a');
    const epochBefore = getAuthSessionEpoch();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        startAuthSession('access-b', 'refresh-b');
        return response(401, failure('UNAUTHORIZED'));
      });
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiDownloadFile('/api/v1/files/a.xlsx', 'a.xlsx')).rejects.toMatchObject({
      code: 'SESSION_CHANGED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getAuthSessionEpoch()).toBe(epochBefore + 1);
  });

  it('其他标签页改写令牌触发 storage 事件：立即递增会话并把新令牌视为身份已变', () => {
    startAuthSession('access-a', 'refresh-a');
    const epochBefore = getAuthSessionEpoch();

    window.localStorage.setItem(
      AUTH_SESSION_STORAGE_KEY,
      JSON.stringify({ accessToken: 'access-b', refreshToken: 'refresh-b', sessionId: 'sid-b' }),
    );
    // storage 事件尚未到达前，页面也不能把新令牌当作本页会话。
    expect(isStoredAuthSessionCurrent()).toBe(false);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: AUTH_SESSION_STORAGE_KEY,
        newValue: 'access-b',
        storageArea: window.localStorage,
      }),
    );

    expect(getAuthSessionEpoch()).toBe(epochBefore + 1);
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
    expect(isStoredAuthSessionCurrent()).toBe(true);
  });

  it('请求在途期间其他标签页换令牌：401 后不得用新标签页的 refresh token 重发', async () => {
    startAuthSession('access-a', 'refresh-a');
    let resolveFirst!: (value: Response) => void;
    const first = new Promise<Response>((resolve) => {
      resolveFirst = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>().mockReturnValueOnce(first);
    vi.stubGlobal('fetch', fetchMock);

    const pending = apiRequest('/api/v1/views/ROOM_JOINT');
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 另一标签页写入 B 的令牌并广播 storage 事件，本页尚未重渲染 profile。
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
    resolveFirst(response(401, failure('UNAUTHORIZED')));

    const error = await pending.catch((err) => err as unknown);
    expect(error).toBeInstanceOf(ApiClientError);
    expect((error as ApiClientError).code).toBe('SESSION_CHANGED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
  });

  it('刷新失败晚于新会话提交时，不清掉已经提交的新会话令牌', async () => {
    startAuthSession('access-a', 'refresh-a');
    let resolveRefresh!: (value: Response) => void;
    const refresh = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(401, failure('UNAUTHORIZED')))
      .mockReturnValueOnce(refresh);
    vi.stubGlobal('fetch', fetchMock);

    const pending = apiRequest('/api/v1/views/ROOM_JOINT');
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    startAuthSession('access-b', 'refresh-b');
    resolveRefresh(response(401, failure('REFRESH_EXPIRED')));

    await expect(pending).rejects.toBeInstanceOf(ApiClientError);
    // A 的刷新失败不得删掉 B 已经提交的令牌。
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('事件未送达时，旧请求的 401 和已在途刷新的失败都保留外部令牌', async () => {
    for (const phase of ['request', 'refresh']) {
      startAuthSession('access-a', 'refresh-a');
      let finish!: (value: Response) => void;
      let started!: () => void;
      const inFlight = new Promise<void>((resolve) => { started = resolve; });
      const fetchMock = vi.fn<typeof fetch>(async (url) => {
        if (phase === 'request' || String(url).endsWith('/auth/refresh')) {
          started();
          return new Promise<Response>((resolve) => { finish = resolve; });
        }
        return response(401, failure('UNAUTHORIZED'));
      });
      vi.stubGlobal('fetch', fetchMock);
      const pending = apiRequest('/api/v1/views/ROOM_JOINT');
      await inFlight;
      window.localStorage.setItem(
        AUTH_SESSION_STORAGE_KEY,
        JSON.stringify({ accessToken: 'access-b', refreshToken: 'refresh-b', sessionId: 'sid-b' }),
      );
      finish(response(401, failure('UNAUTHORIZED')));
      await expect(pending).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
      expect(fetchMock).toHaveBeenCalledTimes(phase === 'request' ? 1 : 2);
      expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
    }
  });

  it('下载成功也检查身份，在读取文件之前和读取期间均可作废', async () => {
    for (const phase of ['headers', 'blob']) {
      startAuthSession('access-a', 'refresh-a');
      const switchStorage = () =>
        window.localStorage.setItem(
          AUTH_SESSION_STORAGE_KEY,
          JSON.stringify({ accessToken: 'access-b', refreshToken: 'refresh-b', sessionId: 'sid-b' }),
        );
      const blob = vi.fn(async () => { switchStorage(); return new Blob(); });
      vi.stubGlobal('fetch', vi.fn(async () => {
        if (phase === 'headers') switchStorage();
        return { ...response(200, null), blob };
      }));
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
      await expect(apiDownloadFile('/report', 'report.xlsx')).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
      expect(blob).toHaveBeenCalledTimes(phase === 'headers' ? 0 : 1);
      expect(click).not.toHaveBeenCalled();
    }
  });

  it('已有登录冷启动后、首次比较之前外部换令牌，以及 clear 的空键事件均能识别', async () => {
    window.localStorage.setItem(
      AUTH_SESSION_STORAGE_KEY,
      JSON.stringify({ accessToken: 'cold-a', refreshToken: 'refresh-a', sessionId: 'sid-cold-a' }),
    );
    vi.resetModules();
    const cold = await import('./api');
    const changed = vi.fn();
    const unsubscribe = cold.subscribeAuthSessionChange(changed);
    window.localStorage.setItem(
      AUTH_SESSION_STORAGE_KEY,
      JSON.stringify({ accessToken: 'cold-b', refreshToken: 'refresh-b', sessionId: 'sid-cold-b' }),
    );
    expect(cold.isStoredAuthSessionCurrent()).toBe(false);
    window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
    window.localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(changed).toHaveBeenCalledTimes(2);
    expect(changed.mock.lastCall?.[0]).toMatchObject({
      source: 'external', tokens: { accessToken: null, refreshToken: null },
    });
    unsubscribe();
  });

  it('用户操作绑定发起页，文件读取完成或校验返回后均不能用新会话继续写', async () => {
    startAuthSession('access-a', 'refresh-a');
    const sessionEpoch = getAuthSessionEpoch();
    let complete!: (res: Response) => void;
    const send = vi.fn<typeof fetch>(() => new Promise<Response>((resolve) => { complete = resolve; }));
    vi.stubGlobal('fetch', send);
    const check = apiRequest('/api/v1/contracts/register-tenant/check', { method: 'POST', sessionEpoch });
    startAuthSession('access-b', 'refresh-b');
    complete(response(200, success({})));
    await expect(check).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    for (const path of ['/api/v1/finance/bills/import', '/api/v1/contracts/preview-bills', '/api/v1/contracts/register-tenant']) {
      await expect(apiRequest(path, { method: 'POST', sessionEpoch })).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    }
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('两个独立页面共用切企锁，B 身份尚未提交时另一页的旧 401 不得刷新', async () => {
    startAuthSession('access-a', 'refresh-a');
    const firstTab = await import('./api');
    firstTab.startAuthSession('access-a', 'refresh-a');
    vi.resetModules();
    const otherTab = await import('./api');
    let complete!: (res: Response) => void;
    const send = vi.fn<typeof fetch>(() => new Promise<Response>((resolve) => { complete = resolve; }));
    vi.stubGlobal('fetch', send);
    const old = otherTab.apiRequest('/old');
    await firstTab.withCompanySwitch(async () => {
      complete(response(401, failure('UNAUTHORIZED')));
      await expect(old).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
      expect(send).toHaveBeenCalledTimes(1);
      expect(firstTab.getStoredTokens()).toEqual({ accessToken: 'access-a', refreshToken: 'refresh-a' });
      firstTab.startAuthSession('access-b', 'refresh-b');
    });
    expect(otherTab.getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
  });

  it('完整凭据来自一次提交，旧 bearer 的并发写不改变当前令牌对，仅旧键存在时不信任旧 refresh', () => {
    startAuthSession('access-b', 'refresh-b');
    window.localStorage.setItem('mengine_access_token', 'access-a');
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
    window.localStorage.setItem('mengine_refresh_token', 'unverified-old-refresh');
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });

    window.localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
    expect(getStoredTokens()).toEqual({ accessToken: 'access-a', refreshToken: null });
  });

  it('隔离新版凭据与旧键：旧页无法读取 B 的真实凭据，删旧键也不清掉新会话', () => {
    startAuthSession('access-b', 'refresh-b');
    expect(window.localStorage.getItem('mengine_access_token')).toBe('session-v2-isolated');
    expect(window.localStorage.getItem('mengine_refresh_token')).toBe('session-v2-isolated');

    const changed = vi.fn();
    const unsubscribe = subscribeAuthSessionChange(changed);
    const epochBefore = getAuthSessionEpoch();

    // 模拟仍在运行 origin/main 的旧标签页因 401 刷新失败，删除两个旧键。
    window.localStorage.removeItem('mengine_access_token');
    window.dispatchEvent(new StorageEvent('storage', { key: 'mengine_access_token' }));
    window.localStorage.removeItem('mengine_refresh_token');
    window.dispatchEvent(new StorageEvent('storage', { key: 'mengine_refresh_token' }));

    expect(getAuthSessionEpoch()).toBe(epochBefore);
    expect(isStoredAuthSessionCurrent()).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    expect(getStoredTokens()).toEqual({ accessToken: 'access-b', refreshToken: 'refresh-b' });
    unsubscribe();
  });

  it('无锁退出落在旧刷新最后一次检查与写入之间，晚到的令牌不能让 A 复活', async () => {
    startAuthSession('access-a', 'refresh-a');
    const id = getBoundSessionId()!;
    vi.resetModules();
    const refreshingTab = await import('./auth-session');
    const set = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(function (this: Storage, key, value) {
      expect(clearAuthSessionIfOwned(id)).toBe(getAuthSessionEpoch());
      set.call(this, key, value);
    });

    refreshingTab.setStoredTokens('late-access', 'late-refresh');

    expect(window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY + ':tokens:' + id)).toBeNull();
    expect(refreshingTab.getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
  });

  it('历史凭据在迁移前遇到锁故障，对其他页和冷启动立即失效，恢复锁后擦除原始记录', async () => {
    window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify({
      sessionId: 'old-a', accessToken: 'old-access', refreshToken: 'old-refresh',
    }));
    window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));

    expect(clearAuthSessionIfOwned('old-a')).toBe(getAuthSessionEpoch());
    vi.resetModules();
    const cold = await import('./auth-session');
    expect(cold.getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
    expect(cold.getBoundSessionId()).toBeNull();

    const { withRotationLock } = await import('./api');
    await withRotationLock((owner) => migrateLegacyAuthSession('old-a', owner), true);

    const storage = window.localStorage;
    expect(storage.getItem(AUTH_SESSION_STORAGE_KEY)).toBe(JSON.stringify({ sessionId: 'old-a', scoped: true }));
    expect(storage.getItem(AUTH_SESSION_STORAGE_KEY + ':tokens:old-a')).toBeNull();
    expect(cold.getStoredTokens()).toEqual({ accessToken: null, refreshToken: null });
  });

  it('同会话另一标签页完成普通令牌刷新：事件前阻止旧请求，事件到达后作废旧身份', async () => {
    startAuthSession('access-a1', 'refresh-a1');
    const tab1 = await import('./api');
    tab1.startAuthSession('access-a1', 'refresh-a1');
    const epochBefore = tab1.getAuthSessionEpoch();

    vi.resetModules();
    const tab2 = await import('./api');
    const tab2Session = await import('./auth-session');
    tab2Session.setStoredTokens('access-a2', 'refresh-a2');

    expect(tab1.isStoredAuthSessionCurrent()).toBe(false);
    const changed = vi.fn();
    const unsubscribe = tab1.subscribeAuthSessionChange(changed);
    window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
    expect(tab1.getAuthSessionEpoch()).toBe(epochBefore + 1);
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ source: 'external', epoch: epochBefore + 1 }));
    expect(tab1.isStoredAuthSessionCurrent()).toBe(true);
    unsubscribe();
    expect(tab1.getStoredTokens()).toEqual({ accessToken: 'access-a2', refreshToken: 'refresh-a2' });
    expect(tab2.getStoredTokens()).toEqual({ accessToken: 'access-a2', refreshToken: 'refresh-a2' });

    // 本地也可继续使用 setStoredTokens 保持同 sessionId 轮换。
    setStoredTokens('access-a3', 'refresh-a3');
    expect(getStoredTokens()).toEqual({ accessToken: 'access-a3', refreshToken: 'refresh-a3' });
  });
});

import type { ApiErrorEnvelope, ApiSuccessEnvelope } from '@mengine/contracts';

import {
  clearAuthSessionIfOwned, getAuthSessionEpoch, getBoundSessionId, getBoundTokens,
  getLegacySessionId, isStoredAuthSessionCurrent, migrateLegacyAuthSession, setStoredTokens,
} from './auth-session';

export {
  AUTH_SESSION_STORAGE_KEY, adoptExternalTokenChange, getBoundSessionId, ownsStoredSession, revokeAuthSessionIfOwned,
  clearAuthSession, clearAuthSessionIfOwned, getAuthSessionEpoch, getStoredTokens, isStoredAuthSessionCurrent,
  startAuthSession, subscribeAuthSessionChange,
} from './auth-session';
export type { AuthSessionTokens, AuthSessionChange, AuthSessionChangeSource } from './auth-session';

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
}

const ROTATION_LOCK = 'mengine-auth-rotation';
type CheckRotationOwner = () => void;
let localSwitchOwner: CheckRotationOwner | undefined;
const activeRotationOwners = new Set<CheckRotationOwner>();

function rotationBusy(): ApiClientError {
  return new ApiClientError(401, 'SESSION_CHANGED', '登录凭据正在切换，请稍后再操作');
}

// HTTP 来源可能没有 Web Locks。IndexedDB 的删除会被其他标签页持有的连接阻塞，
// 只有成功新建数据库的调用者拥有本次轮换权。关闭标签页时浏览器自动释放连接。
function acquireRotationDatabase(wait: boolean): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const deletion = indexedDB.deleteDatabase(ROTATION_LOCK);
    let cancelled = false;
    deletion.onblocked = () => {
      if (!wait) {
        cancelled = true;
        reject(rotationBusy());
      }
    };
    deletion.onerror = () => reject(deletion.error);
    deletion.onsuccess = () => {
      if (cancelled) return;
      let opening: IDBOpenDBRequest;
      try {
        opening = indexedDB.open(ROTATION_LOCK);
      } catch (error) {
        reject(error);
        return;
      }
      let created = false;
      opening.onupgradeneeded = () => { created = true; };
      opening.onerror = () => reject(opening.error);
      opening.onsuccess = () => {
        if (created) {
          resolve(opening.result);
        } else {
          opening.result.close();
          if (wait) {
            setTimeout(() => {
              void acquireRotationDatabase(wait).then(resolve, reject);
            }, 10);
          } else {
            reject(rotationBusy());
          }
        }
      };
    };
  });
}

export async function withRotationLock<T>(
  action: (checkOwner: CheckRotationOwner) => Promise<T> | T,
  wait = false,
): Promise<T> {
  const runWithOwner = async (rawCheck: CheckRotationOwner): Promise<T> => {
    const checkOwner: CheckRotationOwner = () => rawCheck();
    activeRotationOwners.add(checkOwner);
    try {
      return await action(checkOwner);
    } finally {
      activeRotationOwners.delete(checkOwner);
    }
  };
  if (navigator.locks) {
    return navigator.locks.request(ROTATION_LOCK, { ifAvailable: !wait }, (lock) => {
      if (!lock) throw rotationBusy();
      return runWithOwner(() => {});
    });
  }
  const db = await acquireRotationDatabase(wait);
  let closed = false;
  db.onclose = () => { closed = true; };
  try {
    return await runWithOwner(() => {
      if (closed) throw rotationBusy();
    });
  } finally {
    db.close();
  }
}

/** 冷启动时先尝试将历史凭据搬到按会话寻址的键。锁暂不可用时，下次持锁再迁移。 */
export function prepareStoredAuthSession(expectedId?: string): void {
  const id = getLegacySessionId();
  if (id && (expectedId === undefined || expectedId === id)) {
    void withRotationLock((checkOwner) => migrateLegacyAuthSession(id, checkOwner), true).catch(() => {
      // 锁不可用时保留兼容读取，下次取得锁再处理固定键。
    });
  }
}

export function isCompanySwitchPending(): boolean {
  return localSwitchOwner !== undefined;
}

export async function withCompanySwitch(action: (owner: CheckRotationOwner) => Promise<void>): Promise<void> {
  const epoch = getAuthSessionEpoch();
  return withRotationLock(async (checkOwner) => {
    requireCurrentSession(epoch);
    localSwitchOwner = checkOwner;
    try {
      checkOwner();
      await action(checkOwner);
    } finally {
      localSwitchOwner = undefined;
    }
  });
}

function requireCurrentSession(epoch: number): void {
  if (epoch !== getAuthSessionEpoch() || !isStoredAuthSessionCurrent()) {
    throw new ApiClientError(401, 'SESSION_CHANGED', '登录身份已切换，已取消原请求');
  }
}

async function fetchWithSession(
  send: (token: string | null) => Promise<Response>,
  epoch: number,
  rotationOwner?: CheckRotationOwner,
  clearOnRefreshRejection = true,
): Promise<Response> {
  requireCurrentSession(epoch);
  const tokens = getBoundTokens();
  const sessionId = getBoundSessionId();
  const response = await send(tokens.accessToken);
  if (response.status !== 401) return response;

  const refresh = async (checkOwner: () => void) => {
    const check = () => {
      checkOwner();
      requireCurrentSession(epoch);
    };
    check();
    if (tokens === getBoundTokens() && tokens.refreshToken) {
      const base = process.env.NEXT_PUBLIC_API_BASE_URL || '';
      const refreshed = await fetch(`${base}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokens.refreshToken }),
      });
      check();
      if (!refreshed.ok) {
        if (refreshed.status === 401 && clearOnRefreshRejection && sessionId) {
          clearAuthSessionIfOwned(sessionId, checkOwner);
        }
        throw new ApiClientError(refreshed.status, 'REFRESH_FAILED', '登录凭据刷新失败');
      }
      const payload = (await refreshed.json()) as ApiSuccessEnvelope<{ accessToken: string; refreshToken: string }>;
      check();
      if (sessionId) migrateLegacyAuthSession(sessionId, checkOwner);
      setStoredTokens(payload.data.accessToken, payload.data.refreshToken);
    }
    return tokens !== getBoundTokens() ? getBoundTokens().accessToken : null;
  };
  const refreshedToken = rotationOwner && activeRotationOwners.has(rotationOwner)
    ? await refresh(rotationOwner)
    : await withRotationLock(refresh);
  requireCurrentSession(epoch);
  return refreshedToken ? send(refreshedToken) : response;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    withIdempotency?: boolean;
    skipAuth?: boolean;
    sessionEpoch?: number;
    switchOwner?: CheckRotationOwner;
    rotationOwner?: CheckRotationOwner;
    /**
     * 使用指定令牌发送（登录 / 切企时尚未提交的新会话）。
     * 显式令牌请求不参与 localStorage 的 401 自动刷新：刷新会用当前已提交
     * 会话的 refresh token，可能把旧身份的结果混进新会话。
     */
    accessToken?: string;
  } = {},
): Promise<ApiSuccessEnvelope<T>> {
  const method = options.method || 'GET';
  const base = process.env.NEXT_PUBLIC_API_BASE_URL || '';
  const pinnedToken = options.accessToken;
  const sessionEpoch = options.sessionEpoch ?? getAuthSessionEpoch();

  const buildHeaders = (token: string | null) => {
    const h: Record<string, string> = {};
    if (!options.skipAuth && token) {
      h['Authorization'] = `Bearer ${token}`;
    }
    if (options.body !== undefined) {
      h['Content-Type'] = 'application/json';
    }
    if (options.withIdempotency && (method === 'POST' || method === 'PUT' || method === 'PATCH')) {
      h['Idempotency-Key'] = generateIdempotencyKey();
    }
    return h;
  };

  const sendFetch = (token: string | null) =>
    fetch(`${base}${path}`, {
      method,
      headers: buildHeaders(token),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

  const owner = options.rotationOwner ?? options.switchOwner;
  // 退出调用方仍在原轮换锁内，按原 sessionId 处理结果。令牌轮换不能遮住服务端的 SESSION_REPLACED。
  const ownedLogout = path === '/api/v1/auth/logout' && !!owner && activeRotationOwners.has(owner);
  const checkResponseEpoch = options.sessionEpoch !== undefined && !ownedLogout;
  const res = options.skipAuth || pinnedToken
    ? await sendFetch(pinnedToken ?? null)
    // 刷新被拒也可能是令牌已轮换。退出须保留现场，直到服务端确认原会话撤销。
    : await fetchWithSession(sendFetch, sessionEpoch, owner, path !== '/api/v1/auth/logout');

  if (checkResponseEpoch) requireCurrentSession(sessionEpoch);
  if (res.status === 204) {
    return {
      success: true,
      data: undefined as T,
      meta: { requestId: 'web', timestamp: new Date().toISOString(), pagination: null },
    };
  }

  const json = (await res.json()) as ApiSuccessEnvelope<T> | ApiErrorEnvelope;
  if (checkResponseEpoch) requireCurrentSession(sessionEpoch);
  if (!res.ok || !json.success) {
    const err = json as ApiErrorEnvelope;
    throw new ApiClientError(res.status, err?.error?.code || 'REQUEST_FAILED', err?.error?.message || res.statusText);
  }
  return json as ApiSuccessEnvelope<T>;
}

/**
 * Download an authenticated binary file (such as server-generated Excel workbooks) via Blob URL.
 */
export async function apiDownloadFile(
  path: string,
  fallbackFilename: string,
  onDownloaded?: (headers: Headers) => void,
): Promise<string> {
  const base = process.env.NEXT_PUBLIC_API_BASE_URL || '';
  const sessionEpoch = getAuthSessionEpoch();

  const doFetch = (token: string | null) =>
    fetch(`${base}${path}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });

  const res = await fetchWithSession(doFetch, sessionEpoch);
  requireCurrentSession(sessionEpoch);
  if (!res.ok) {
    let msg = res.statusText || '下载失败';
    let code = 'DOWNLOAD_FAILED';
    try {
      const errJson = (await res.json()) as ApiErrorEnvelope;
      if (errJson?.error?.message) msg = errJson.error.message;
      if (errJson?.error?.code) code = errJson.error.code;
    } catch {
      // ignore non-JSON error body
    }
    throw new ApiClientError(res.status, code, msg);
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  let filename = fallbackFilename;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plainMatch = disposition.match(/filename="([^"]+)"/i);
  if (utf8Match?.[1]) {
    try {
      filename = decodeURIComponent(utf8Match[1]);
    } catch {
      filename = utf8Match[1];
    }
  } else if (plainMatch?.[1]) {
    filename = plainMatch[1];
  }

  const blob = await res.blob();
  requireCurrentSession(sessionEpoch);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  onDownloaded?.(res.headers);
  return filename;
}

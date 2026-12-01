export const AUTH_SESSION_STORAGE_KEY = 'mengine_auth_session_v2';
const SESSION_PREFIX = AUTH_SESSION_STORAGE_KEY + ':';
const credentialsKey = (id: string) => SESSION_PREFIX + 'tokens:' + id;
const revokedKey = (id: string) => SESSION_PREFIX + 'revoked:' + id;
const ACCESS_TOKEN_KEY = 'mengine_access_token';
const REFRESH_TOKEN_KEY = 'mengine_refresh_token';
const LEGACY_SESSION_ID = 'legacy-fixed';
/** 旧版键值只保留非凭据占位符，供冻结 E2E 登录态检测使用，绝不向旧标签页暴露真实 JWT 或刷新令牌。 */
const LEGACY_SESSION_MARKER = 'session-v2-isolated';

export interface AuthSessionTokens {
  accessToken: string | null;
  refreshToken: string | null;
}

interface StoredAuthSessionState extends AuthSessionTokens {
  sessionId: string | null;
}

export type AuthSessionChangeSource = 'local' | 'external' | 'logout';

export interface AuthSessionChange {
  source: AuthSessionChangeSource;
  epoch: number;
  tokens: AuthSessionTokens;
}

function generateSessionId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return 'sid-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function toPublicTokens(state: StoredAuthSessionState): AuthSessionTokens {
  return { accessToken: state.accessToken, refreshToken: state.refreshToken };
}

const emptySession: StoredAuthSessionState = { accessToken: null, refreshToken: null, sessionId: null };

interface SessionHead {
  sessionId: string;
  // 升级前的固定键曾直接保存令牌。新版的共享键只公布 sessionId。
  inline?: AuthSessionTokens;
}

function readSessionHead(): SessionHead | null {
  if (typeof window === 'undefined') return null;
  const storage = window.localStorage;
  const isolated = storage.getItem(AUTH_SESSION_STORAGE_KEY);
  if (isolated !== null) {
    try {
      const head = JSON.parse(isolated);
      const id = typeof head?.sessionId === 'string' && head.sessionId;
      if (head?.scoped === true && id) return { sessionId: id };
      if (typeof head?.accessToken === 'string' && typeof head.refreshToken === 'string') {
        return {
          sessionId: id || LEGACY_SESSION_ID,
          inline: { accessToken: head.accessToken, refreshToken: head.refreshToken },
        };
      }
    } catch {
      // 损坏的新版记录不提供凭据，也不回退读取旧键。
    }
    return null;
  }
  const accessToken = storage.getItem(ACCESS_TOKEN_KEY);
  if (!accessToken || accessToken === LEGACY_SESSION_MARKER || storage.getItem(REFRESH_TOKEN_KEY) === LEGACY_SESSION_MARKER) {
    return null;
  }
  // 旧版分开写两项，不能证明旧 refresh 与 access 来自同一次提交。
  return { sessionId: LEGACY_SESSION_ID, inline: { accessToken, refreshToken: null } };
}

function isRevoked(sessionId: string): boolean {
  return window.localStorage.getItem(revokedKey(sessionId)) === '1';
}

export function ownsStoredSession(sessionId: string): boolean {
  return readSessionHead()?.sessionId === sessionId && !isRevoked(sessionId);
}

function readStoredSessionState(): StoredAuthSessionState {
  const head = readSessionHead();
  if (!head) return emptySession;
  const storage = window.localStorage;
  const { sessionId } = head;
  if (isRevoked(sessionId)) return emptySession;
  if (head.inline) return { ...head.inline, sessionId };
  try {
    const pair = JSON.parse(storage.getItem(credentialsKey(sessionId)) ?? 'null');
    if (typeof pair?.accessToken === 'string' && (typeof pair.refreshToken === 'string' || pair.refreshToken === null)) {
      return { sessionId, accessToken: pair.accessToken, refreshToken: pair.refreshToken };
    }
  } catch {
    // 共享指针只认自己的凭据记录。
  }
  return emptySession;
}

export function getStoredTokens(): AuthSessionTokens {
  return toPublicTokens(readStoredSessionState());
}

/** 本页当前绑定的令牌快照；跨标签页比较变化时以它为基准，保持引用稳定以便识别同会话刷新。 */
let boundSession: StoredAuthSessionState = readStoredSessionState();
let boundTokens: AuthSessionTokens = toPublicTokens(boundSession);

function setBoundState(nextState: StoredAuthSessionState): void {
  boundSession = nextState;
  boundTokens = toPublicTokens(nextState);
}

function sessionStateEqual(a: StoredAuthSessionState, b: StoredAuthSessionState): boolean {
  return a.accessToken === b.accessToken && a.refreshToken === b.refreshToken && a.sessionId === b.sessionId;
}

export function getBoundSessionId(): string | null {
  return boundSession.sessionId;
}

function publishSessionId(sessionId: string): void {
  window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify({ sessionId, scoped: true }));
}

export function setStoredTokens(accessToken: string, refreshToken: string): void {
  const sessionId = boundSession.sessionId;
  if (!sessionId || !ownsStoredSession(sessionId)) return;
  const storage = window.localStorage;
  const key = credentialsKey(sessionId);
  storage.setItem(key, JSON.stringify({ accessToken, refreshToken }));
  // 刷新只写原会话的令牌对。并发无锁退出或新登录已经生效时，不得重新激活 A。
  if (!ownsStoredSession(sessionId)) {
    storage.removeItem(key);
    return;
  }
  setBoundState({ sessionId, accessToken, refreshToken });
}

/**
 * 登录会话代号：登录 / 切企 / 登出 / 其他标签页换会话时同步递增，仅本页发起的普通令牌刷新不递增。
 *
 * 切企时页面 profile 要等下一次渲染才更新，但令牌已经换新；只凭 profile
 * 组成的身份键会留下「旧身份 + 新凭据」的窗口。保存请求在发送前和写回前
 * 比对会话代号，切企后立即失效，不需要等 React 重渲染。
 */
let authSessionEpoch = 0;
const authSessionListeners = new Set<(change: AuthSessionChange) => void>();

export function getAuthSessionEpoch(): number {
  return authSessionEpoch;
}

/** storage 事件到达前也要挡住旧请求，不能用其他标签页的新凭据继续操作。 */
export function isStoredAuthSessionCurrent(): boolean {
  return sessionStateEqual(readStoredSessionState(), boundSession);
}

/** 订阅令牌会话变化；返回取消订阅函数。 */
export function subscribeAuthSessionChange(
  listener: (change: AuthSessionChange) => void,
): () => void {
  authSessionListeners.add(listener);
  return () => {
    authSessionListeners.delete(listener);
  };
}

function notifyAuthSessionChange(source: AuthSessionChangeSource): void {
  const change: AuthSessionChange = {
    source,
    epoch: authSessionEpoch,
    tokens: boundTokens,
  };
  for (const listener of authSessionListeners) listener(change);
}

/** 另一标签页的任意令牌变化均作废本页身份，并触发重新读取 /auth/me。 */
export function adoptExternalTokenChange(): void {
  const next = readStoredSessionState();
  if (sessionStateEqual(next, boundSession)) return;
  setBoundState(next);
  authSessionEpoch += 1;
  notifyAuthSessionChange('external');
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (
      event.key !== null &&
      event.key !== AUTH_SESSION_STORAGE_KEY &&
      !event.key.startsWith(SESSION_PREFIX) &&
      event.key !== ACCESS_TOKEN_KEY &&
      event.key !== REFRESH_TOKEN_KEY
    ) {
      return;
    }
    adoptExternalTokenChange();
  });
}

/** 先准备新会话自己的凭据，最后一次写共享指针才向各页公布新会话。 */
export function startAuthSession(accessToken: string, refreshToken: string): void {
  if (typeof window === 'undefined') return;
  const storage = window.localStorage;
  const previous = readSessionHead();
  const sessionId = generateSessionId();
  const key = credentialsKey(sessionId);
  storage.setItem(key, JSON.stringify({ accessToken, refreshToken }));
  try {
    // 退出只须改写等长的标记并删除令牌，存储已满也无需再分配一个键。
    storage.setItem(revokedKey(sessionId), '0');
    storage.setItem(ACCESS_TOKEN_KEY, LEGACY_SESSION_MARKER);
    storage.setItem(REFRESH_TOKEN_KEY, LEGACY_SESSION_MARKER);
    publishSessionId(sessionId);
  } catch (error) {
    storage.removeItem(key);
    storage.removeItem(revokedKey(sessionId));
    throw error;
  }
  if (previous) {
    storage.removeItem(credentialsKey(previous.sessionId));
    storage.removeItem(revokedKey(previous.sessionId));
  }
  setBoundState({ sessionId, accessToken, refreshToken });
  authSessionEpoch += 1;
  notifyAuthSessionChange('local');
}

export function getLegacySessionId(): string | null {
  const head = readSessionHead();
  return head?.inline ? head.sessionId : null;
}

/** 只有持原轮换锁才可替换历史固定键。迁移保留原会话代号及凭据。 */
export function migrateLegacyAuthSession(sessionId: string, checkOwner: () => void): void {
  const head = readSessionHead();
  if (!head?.inline || head.sessionId !== sessionId) return;
  checkOwner();
  const storage = window.localStorage;
  const key = credentialsKey(sessionId);
  if (!isRevoked(sessionId)) {
    storage.setItem(key, JSON.stringify(head.inline));
  }
  try {
    publishSessionId(sessionId);
  } catch (error) {
    storage.removeItem(key);
    throw error;
  }
  if (head.inline.refreshToken === null) {
    // 分离键来自最早版本，迁移后擦除旧 bearer 以及从未信任的旧 refresh。
    storage.removeItem(ACCESS_TOKEN_KEY);
    storage.removeItem(REFRESH_TOKEN_KEY);
  }
  if (isRevoked(sessionId)) storage.removeItem(key);
}

/** 撤销只写 A 自己的键。后读共享指针只决定向本页发布何种结果。 */
function deleteOwnedTokens(sessionId: string, checkOwner?: () => void): boolean {
  const head = readSessionHead();
  if (head?.sessionId !== sessionId) return false;
  const storage = window.localStorage;
  const revoked = revokedKey(sessionId);
  if (storage.getItem(revoked) === '1') return false;
  if (checkOwner) {
    checkOwner();
    if (head.inline) migrateLegacyAuthSession(sessionId, checkOwner);
  }
  storage.setItem(revoked, '1');
  storage.removeItem(credentialsKey(sessionId));
  if (readSessionHead()?.sessionId !== sessionId) return false;
  setBoundState(emptySession);
  return true;
}

function notifyLogout(): number {
  const clearedEpoch = ++authSessionEpoch;
  notifyAuthSessionChange('logout');
  return clearedEpoch;
}

export function clearAuthSessionIfOwned(sessionId: string, checkOwner?: () => void): number | null {
  return deleteOwnedTokens(sessionId, checkOwner) ? notifyLogout() : null;
}

export function clearStoredTokens(): boolean {
  if (!readSessionHead()) {
    setBoundState(emptySession);
    return true;
  }
  return !!boundSession.sessionId && deleteOwnedTokens(boundSession.sessionId);
}

export function clearAuthSession(): void {
  if (clearStoredTokens()) notifyLogout();
}

export function getBoundTokens(): AuthSessionTokens {
  return boundTokens;
}

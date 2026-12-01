export const AUTH_SESSION_STORAGE_KEY = 'mengine_auth_session_v2';
const SESSION_PREFIX = AUTH_SESSION_STORAGE_KEY + ':';
const credentialsKey = (id: string) => SESSION_PREFIX + 'tokens:' + id;
const revokedKey = (id: string) => SESSION_PREFIX + 'revoked:' + id;
const ACCESS_TOKEN_KEY = 'mengine_access_token';
const REFRESH_TOKEN_KEY = 'mengine_refresh_token';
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

interface LegacyRecord {
  accessToken: string;
  refreshToken: string | null;
  // 分离键没有共享记录。保留内联原文，用于写共享键前的逐值复核。
  rawHead: string | null;
  explicitId: boolean;
}

interface SessionHead {
  sessionId: string;
  legacy?: LegacyRecord;
}

function legacySessionId(access: string, refresh: string | null): string {
  // FNV-1a 128 仅用于给历史快照寻址。分离键的 refresh 参与区分，但不参与鉴权。
  const pair = new TextEncoder().encode(JSON.stringify([access, refresh]));
  let hash = 0x6c62272e07bb014262b821756295c58dn;
  for (const byte of pair) {
    hash = BigInt.asUintN(128, (hash ^ BigInt(byte)) * 0x1000000000000000000013bn);
  }
  return 'legacy-' + hash.toString(16).padStart(32, '0');
}

function usableLegacyTokens(record: LegacyRecord): AuthSessionTokens {
  return { accessToken: record.accessToken, refreshToken: record.rawHead === null ? null : record.refreshToken };
}

function legacyHead(record: LegacyRecord, id?: string): SessionHead {
  // 旧实现的撤销标记没有记录凭据归属。沿用其已退出状态，保留原始记录直到显式登录。
  if (!id && isRevoked('legacy-fixed')) return { sessionId: 'legacy-fixed' };
  return { sessionId: id || legacySessionId(record.accessToken, record.refreshToken), legacy: record };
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
        return legacyHead({
          accessToken: head.accessToken, refreshToken: head.refreshToken, rawHead: isolated, explicitId: !!id,
        }, id || undefined);
      }
    } catch {
      // 损坏的新版记录不提供凭据，也不回退读取旧键。
    }
    return null;
  }
  const accessToken = storage.getItem(ACCESS_TOKEN_KEY);
  const refreshToken = storage.getItem(REFRESH_TOKEN_KEY);
  if (!accessToken || accessToken === LEGACY_SESSION_MARKER || refreshToken === LEGACY_SESSION_MARKER) {
    return null;
  }
  // 旧版分开写两项，不能证明旧 refresh 与 access 来自同一次提交。
  return legacyHead({ accessToken, refreshToken, rawHead: null, explicitId: false });
}

function isRevoked(sessionId: string): boolean {
  return window.localStorage.getItem(revokedKey(sessionId)) === '1';
}

export function ownsStoredSession(sessionId: string): boolean {
  return readSessionHead()?.sessionId === sessionId && !isRevoked(sessionId);
}

function readScopedTokens(sessionId: string): StoredAuthSessionState {
  try {
    const pair = JSON.parse(window.localStorage.getItem(credentialsKey(sessionId)) ?? 'null');
    if (typeof pair?.accessToken === 'string' && (typeof pair.refreshToken === 'string' || pair.refreshToken === null)) {
      return { sessionId, accessToken: pair.accessToken, refreshToken: pair.refreshToken };
    }
  } catch {
    // 共享指针只认自己的凭据记录。
  }
  return emptySession;
}

function readStoredSessionState(): StoredAuthSessionState {
  const head = readSessionHead();
  if (!head || isRevoked(head.sessionId)) return emptySession;
  if (head.legacy) return { ...usableLegacyTokens(head.legacy), sessionId: head.sessionId };
  return readScopedTokens(head.sessionId);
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
  const revoked = revokedKey(sessionId);
  // 兼容已按代号迁移、尚未预留标记的旧数据。轮换只更新仍存在的凭据。
  if (storage.getItem(revoked) === null) storage.setItem(revoked, '0');
  if (storage.getItem(key) === null || storage.getItem(revoked) !== '0') return;
  storage.setItem(key, JSON.stringify({ accessToken, refreshToken }));
  // 刷新只写原会话的令牌对。并发无锁退出或新登录已经生效时，不得重新激活 A。
  if (storage.getItem(revoked) !== '0' || !ownsStoredSession(sessionId)) {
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
  return head?.legacy ? head.sessionId : null;
}

function removeLegacyCopies(sessionId: string, tokens: AuthSessionTokens): void {
  const storage = window.localStorage;
  const access = storage.getItem(ACCESS_TOKEN_KEY);
  const refresh = storage.getItem(REFRESH_TOKEN_KEY);
  const hasAccess = access !== null && access !== LEGACY_SESSION_MARKER;
  const hasRefresh = refresh !== null && refresh !== LEGACY_SESSION_MARKER;
  if (!hasAccess && !hasRefresh) return;
  // 轮换后的 A 也能认出迁移时的原始旧键。若其中一项已换成 B，保留 B 的凭据对。
  if ((hasAccess && access !== tokens.accessToken) || (hasRefresh && refresh !== tokens.refreshToken)) {
    if (!hasAccess || legacySessionId(access, refresh) !== sessionId) return;
  }
  if (hasRefresh && storage.getItem(ACCESS_TOKEN_KEY) === access && storage.getItem(REFRESH_TOKEN_KEY) === refresh) {
    storage.removeItem(REFRESH_TOKEN_KEY);
  }
  // 两次删除之间旧页可能已经发布了一对新值，即使它沿用原 bearer 也要保留。
  const remainingRefresh = storage.getItem(REFRESH_TOKEN_KEY);
  if (hasAccess && (remainingRefresh === null || remainingRefresh === LEGACY_SESSION_MARKER) &&
      storage.getItem(ACCESS_TOKEN_KEY) === access) {
    storage.removeItem(ACCESS_TOKEN_KEY);
  }
}

function clearInlineRecord(sessionId: string, record: LegacyRecord): void {
  if (record.rawHead === null) return;
  const storage = window.localStorage;
  const legacyAccess = storage.getItem(ACCESS_TOKEN_KEY);
  const keepPointer = record.explicitId && (!legacyAccess || legacyAccess === LEGACY_SESSION_MARKER);
  if (storage.getItem(AUTH_SESSION_STORAGE_KEY) !== record.rawHead) return;
  if (keepPointer) publishSessionId(sessionId);
  else storage.removeItem(AUTH_SESSION_STORAGE_KEY);
}

/** 只有持原轮换锁才可替换历史固定键。迁移保留原会话代号及凭据。 */
export function migrateLegacyAuthSession(sessionId: string, checkOwner: () => void): void {
  const head = readSessionHead();
  if (!head?.legacy || head.sessionId !== sessionId) return;
  checkOwner();
  const storage = window.localStorage;
  const key = credentialsKey(sessionId);
  const revoked = revokedKey(sessionId);
  const previousMarker = storage.getItem(revoked);
  if (previousMarker === '1') {
    storage.removeItem(key);
    removeLegacyCopies(sessionId, head.legacy);
    clearInlineRecord(sessionId, head.legacy);
    return;
  }
  let published = false;
  try {
    storage.setItem(key, JSON.stringify(usableLegacyTokens(head.legacy)));
    if (storage.getItem(revoked) === null) storage.setItem(revoked, '0');
    checkOwner();
    const current = readSessionHead();
    if (current?.sessionId !== sessionId || current.legacy?.rawHead !== head.legacy.rawHead) {
      return;
    }
    publishSessionId(sessionId);
    published = true;
  } finally {
    if (!published) {
      storage.removeItem(key);
      if (previousMarker === null && storage.getItem(revoked) === '0') storage.removeItem(revoked);
    }
  }
  removeLegacyCopies(sessionId, head.legacy);
  if (isRevoked(sessionId)) storage.removeItem(key);
}

function deleteOwnedTokens(sessionId: string, checkOwner?: () => void): { error?: Error } | null {
  const head = readSessionHead();
  if (head?.sessionId !== sessionId || isRevoked(sessionId)) return null;
  checkOwner?.();
  const storage = window.localStorage;
  const key = credentialsKey(sessionId);
  const tokens = head.legacy ?? readScopedTokens(sessionId);
  storage.removeItem(key);
  removeLegacyCopies(sessionId, tokens);
  let error: Error | undefined;
  try {
    if (head.legacy) clearInlineRecord(sessionId, head.legacy);
    storage.setItem(revokedKey(sessionId), '1');
  } catch (cause) {
    error = new Error('本地会话撤销标记写入失败，请重新验证登录身份', { cause });
    // 删除预留位也能阻止已开始的轮换写回，只操作 A 的键。
    if (storage.getItem(revokedKey(sessionId)) === '0') storage.removeItem(revokedKey(sessionId));
    const rawHead = head.legacy?.rawHead;
    if (rawHead != null && storage.getItem(AUTH_SESSION_STORAGE_KEY) === rawHead) storage.removeItem(AUTH_SESSION_STORAGE_KEY);
  }
  // 轮换页可能在第一次删除之后、撤销生效之前写回 A。
  if (storage.getItem(key) !== null) storage.removeItem(key);
  const current = readSessionHead();
  if (current && current.sessionId !== sessionId) return null;
  setBoundState(emptySession);
  return { error };
}

function notifyLogout(): number {
  const clearedEpoch = ++authSessionEpoch;
  notifyAuthSessionChange('logout');
  return clearedEpoch;
}

export function revokeAuthSessionIfOwned(sessionId: string, checkOwner?: () => void) {
  const result = deleteOwnedTokens(sessionId, checkOwner);
  return result && { epoch: notifyLogout(), error: result.error };
}

export function clearAuthSessionIfOwned(sessionId: string, checkOwner?: () => void): number | null {
  const result = revokeAuthSessionIfOwned(sessionId, checkOwner);
  if (result?.error) throw result.error;
  return result?.epoch ?? null;
}

export function clearStoredTokens(): boolean {
  if (!readSessionHead()) {
    setBoundState(emptySession);
    return true;
  }
  return !!boundSession.sessionId && deleteOwnedTokens(boundSession.sessionId) !== null;
}

export function clearAuthSession(): void {
  if (clearStoredTokens()) notifyLogout();
}

export function getBoundTokens(): AuthSessionTokens {
  return boundTokens;
}

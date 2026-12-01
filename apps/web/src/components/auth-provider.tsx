'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { ERROR_CODES, type VisibleRangePolicyDto, type WorkContextDto } from '@mengine/contracts';
import {
  ApiClientError,
  apiRequest,
  adoptExternalTokenChange,
  getBoundSessionId,
  ownsStoredSession,
  prepareStoredAuthSession,
  revokeAuthSessionIfOwned,
  getAuthSessionEpoch,
  getStoredTokens,
  isStoredAuthSessionCurrent,
  isCompanySwitchPending,
  withCompanySwitch,
  withRotationLock,
  startAuthSession,
  subscribeAuthSessionChange,
} from '@/lib/api';

export interface CompanyChoice {
  companyId: string;
  companyCode: string;
  companyName: string;
  memberId: string;
}

export interface SessionProfile {
  userId: string;
  memberId: string;
  companyId: string;
  displayName: string;
  phoneMasked: string;
  storeId: string;
  workContext: WorkContextDto;
  groupId: string | null;
  positionId: string;
  isSuperManager: boolean;
  dataRange: 'SELF' | 'GROUP' | 'STORE' | 'CITY' | 'COMPANY';
  authCodes: string[];
  fieldMaskingConfig: Record<string, boolean>;
  visibleRangePolicy: VisibleRangePolicyDto;
  availableCompanies: CompanyChoice[];
}

interface AuthContextValue {
  profile: SessionProfile | null;
  /** 当前 profile 对应的登录会话代号；与全局代号不一致时身份已过期。 */
  sessionEpoch: number;
  loading: boolean;
  switchingCompany: boolean;
  loggingOut: boolean;
  logoutError: string | null;
  login: (account: string, password: string, companyId?: string | null) => Promise<boolean>;
  switchCompany: (companyId: string) => Promise<void>;
  logout: () => Promise<boolean>;
  refreshProfile: () => Promise<void>;
  hasPermission: (authCode: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const logoutUnconfirmed = '未能确认服务器会话已退出，请重新验证登录身份';

function AuthStateProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<SessionProfile | null>(null);
  const [sessionEpoch, setSessionEpoch] = useState(() => getAuthSessionEpoch());
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();
  const [switchingCompany, setSwitchingCompany] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutFailure, setLogoutFailure] = useState<{ epoch: number; message: string } | null>(null);
  const switchTail = useRef<Promise<number> | null>(null);
  /**
   * 鉴权请求代号：登录 / 切企 / 刷新身份 / 其他标签页换令牌都会递增。
   * 晚到的 /auth/me 响应只能写回自己那一代请求，不能覆盖新会话。
   */
  const authRequestRef = useRef(0);
  const beginAuthRequest = useCallback(() => {
    authRequestRef.current += 1;
    return authRequestRef.current;
  }, []);
  const isOwnAuthRequest = useCallback(
    (requestId: number, epoch: number) =>
      authRequestRef.current === requestId && getAuthSessionEpoch() === epoch && isStoredAuthSessionCurrent(),
    [],
  );

  const loadMe = useCallback(async () => {
    if (isCompanySwitchPending()) return;
    const requestId = beginAuthRequest();
    const epoch = getAuthSessionEpoch();
    const { accessToken } = getStoredTokens();
    if (!accessToken) {
      if (isOwnAuthRequest(requestId, epoch)) {
        setProfile(null);
        setSessionEpoch(epoch);
        setLoading(false);
      }
      return;
    }
    try {
      const res = await apiRequest<SessionProfile>('/api/v1/auth/me');
      if (!isOwnAuthRequest(requestId, epoch)) return;
      setProfile(res.data);
      setSessionEpoch(epoch);
    } catch (error) {
      if (!isOwnAuthRequest(requestId, epoch)) return;
      if (error instanceof ApiClientError && error.status === 401 && error.code !== 'SESSION_CHANGED') {
        // 刷新端点在持有跨页锁时处理过期凭据。晚到的 /me 只作废本页身份。
        setProfile(null);
        queryClient.clear();
      }
    } finally {
      if (authRequestRef.current === requestId) setLoading(false);
    }
  }, [beginAuthRequest, isOwnAuthRequest, queryClient]);

  /**
   * 登录 / 切企时先用新令牌读回身份，确认成功后再一次性提交令牌与 profile。
   *
   * 绝不能先写 B 企业的令牌、再等 `/auth/me` 返回：这段窗口里 localStorage
   * 已是 B 的凭据，页面 profile 仍是 A，保存请求的身份核对会误判为 A 而
   * 放行，实际却用 B 的凭据写入。原子提交让「身份」与「凭据」始终同一会话。
   *
   * 返回值 `false` 表示读身份期间已经被更新的登录 / 切企 / 跨标签页令牌变化
   * 取代，本次响应必须丢弃。
   */
  const applyTokensWithProfile = useCallback(
    async (
      tokens: { accessToken: string; refreshToken: string },
      requestId: number,
      epoch: number,
      switchOwner?: () => void,
    ): Promise<boolean> => {
      const res = await apiRequest<SessionProfile>('/api/v1/auth/me', {
        accessToken: tokens.accessToken,
      });
      const commit = (checkOwner: () => void) => {
        checkOwner();
        if (!isOwnAuthRequest(requestId, epoch)) return false;
        startAuthSession(tokens.accessToken, tokens.refreshToken);
        setProfile(res.data);
        setSessionEpoch(getAuthSessionEpoch());
        setLoading(false);
        queryClient.clear();
        return true;
      };
      return switchOwner ? commit(switchOwner) : withRotationLock(commit, true);
    },
    [isOwnAuthRequest, queryClient],
  );

  useEffect(() => {
    prepareStoredAuthSession();
    void loadMe();
  }, [loadMe]);

  // 其他标签页登录 / 切企 / 登出后，localStorage 令牌变化：立即作废旧身份，
  // 清空查询缓存与页面草稿，再按新令牌读取身份。旧页不能继续用 B 的凭据。
  useEffect(() => {
    return subscribeAuthSessionChange((change) => {
      if (change.source === 'logout') {
        beginAuthRequest();
        queryClient.clear();
        setProfile(null);
        setSessionEpoch(change.epoch);
        setLoading(false);
        return;
      }
      if (change.source !== 'external') return;
      beginAuthRequest();
      queryClient.clear();
      setProfile(null);
      setSessionEpoch(change.epoch);
      if (!change.tokens.accessToken) {
        setLoading(false);
        return;
      }
      setLoading(true);
      void loadMe();
    });
  }, [beginAuthRequest, loadMe, queryClient]);

  const login = async (account: string, password: string, companyId?: string | null): Promise<boolean> => {
    const requestId = beginAuthRequest();
    const epoch = getAuthSessionEpoch();
    const res = await apiRequest<{
      tokens: { accessToken: string; refreshToken: string };
    }>('/api/v1/auth/login', {
      method: 'POST',
      skipAuth: true,
      body: { account, password, companyId: companyId ?? null, terminalMode: 'PC' },
    });
    if (!isOwnAuthRequest(requestId, epoch)) {
      return false;
    }
    // 先用新令牌读回身份，再原子提交令牌与 profile（见 applyTokensWithProfile）。
    return applyTokensWithProfile(res.data.tokens, requestId, epoch);
  };

  const switchCompany = async (companyId: string) => {
    const previous = switchTail.current;
    if (sessionEpoch !== getAuthSessionEpoch() || !isStoredAuthSessionCurrent()) return;
    const switchAfterPrevious = async () => {
      const epoch = previous ? await previous : sessionEpoch;
      if (epoch !== getAuthSessionEpoch() || !isStoredAuthSessionCurrent()) {
        throw new ApiClientError(401, 'SESSION_CHANGED', '登录身份已切换，已取消切企');
      }
      let committedEpoch = epoch;
      await withCompanySwitch(async (switchOwner) => {
        const requestId = beginAuthRequest();
        const { data: tokens } = await apiRequest<{ accessToken: string; refreshToken: string }>(
          '/api/v1/auth/switch-company',
          { method: 'POST', body: { companyId }, switchOwner, sessionEpoch: epoch },
        );
        if (!isOwnAuthRequest(requestId, epoch)) return;
        try {
          if (await applyTokensWithProfile(tokens, requestId, epoch, switchOwner)) {
            committedEpoch = getAuthSessionEpoch();
          }
        } catch (error) {
          switchOwner();
          if (isOwnAuthRequest(requestId, epoch)) {
            startAuthSession(tokens.accessToken, tokens.refreshToken);
            setProfile(null);
            setSessionEpoch(getAuthSessionEpoch());
            setLoading(false);
            queryClient.clear();
          }
          throw error;
        }
      });
      return committedEpoch;
    };

    setSwitchingCompany(true);
    const pending = switchAfterPrevious();
    switchTail.current = pending;
    try {
      await pending;
    } finally {
      if (switchTail.current === pending) {
        switchTail.current = null;
        setSwitchingCompany(false);
      }
    }
  };

  const logoutSessionId = sessionEpoch === getAuthSessionEpoch() ? getBoundSessionId() : null;
  const logout = async (): Promise<boolean> => {
    if (!logoutSessionId || !ownsStoredSession(logoutSessionId)) return false;
    const finishLogout = (rejection: { error: unknown } | null, checkOwner?: () => void) => {
      const cleared = revokeAuthSessionIfOwned(logoutSessionId, checkOwner);
      if (!cleared) return false;
      if (!cleared.error && !rejection) return true;
      const error = cleared.error ?? rejection?.error;
      setLogoutFailure({
        epoch: cleared.epoch,
        message: (error instanceof Error && error.message) || '退出登录失败，请稍后重试',
      });
      return { error };
    };
    setLoggingOut(true);
    setLogoutFailure(null);

    try {
      const result = await withRotationLock(async (rotationOwner) => {
        // 锁交接可能先于 storage 事件。只跟随同一会话的轮换，让已启动的 /me 继续完成。
        adoptExternalTokenChange();
        const epoch = getAuthSessionEpoch();
        if (logoutSessionId !== getBoundSessionId()) {
          // 指针仍是 A、令牌对暂不可读时也按 A 清理；若已是 B，删除直接失败。
          return finishLogout({ error: new Error(logoutUnconfirmed) }, rotationOwner);
        }
        rotationOwner();
        const rejection = await apiRequest('/api/v1/auth/logout', {
          method: 'POST',
          sessionEpoch: epoch,
          rotationOwner,
        }).then(() => null, (error: unknown) => ({ error }));

        adoptExternalTokenChange();
        const error = rejection?.error;
        if (error instanceof ApiClientError && error.code === ERROR_CODES.SESSION_REPLACED) return false;
        if (error instanceof ApiClientError && error.status === 410 && error.code === ERROR_CODES.SESSION_INACTIVE) {
          return finishLogout(null, rotationOwner);
        }
        return finishLogout(error instanceof ApiClientError && error.status === 401
          ? { error: new Error(logoutUnconfirmed) }
          : rejection, rotationOwner);
      }, true).catch((cause: unknown) => {
        // 锁获取失败或失去所有权时，同步核对原会话和共享存储后再清理。
        return finishLogout({ error: new Error('未能确认服务器会话已退出，登录会话锁不可用，请重新验证登录身份', { cause }) });
      });
      if (typeof result === 'boolean') return result;
      // 请求失败已在交锁前清理，这里只将失败传给调用方。
      throw result.error;
    } finally {
      setLoggingOut(false);
    }
  };

  const hasPermission = (authCode: string) => {
    if (!profile) return false;
    return profile.isSuperManager || profile.authCodes.includes(authCode);
  };

  return (
    <AuthContext.Provider
      key={sessionEpoch}
      value={{
        profile,
        sessionEpoch,
        loading,
        switchingCompany,
        loggingOut,
        logoutError: logoutFailure?.epoch === sessionEpoch ? logoutFailure.message : null,
        login,
        switchCompany,
        logout,
        refreshProfile: loadMe,
        hasPermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 10_000,
            retry: 1,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <AuthStateProvider>{children}</AuthStateProvider>
    </QueryClientProvider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

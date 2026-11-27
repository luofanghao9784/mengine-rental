'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import type { VisibleRangePolicyDto, WorkContextDto } from '@mengine/contracts';
import { apiRequest, clearStoredTokens, getStoredTokens, setStoredTokens } from '@/lib/api';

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
  loading: boolean;
  login: (account: string, password: string, companyId?: string | null) => Promise<void>;
  switchCompany: (companyId: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  hasPermission: (authCode: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function AuthStateProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<SessionProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const queryClient = useQueryClient();

  const loadMe = useCallback(async () => {
    const { accessToken } = getStoredTokens();
    if (!accessToken) {
      setProfile(null);
      setLoading(false);
      return;
    }
    try {
      const res = await apiRequest<SessionProfile>('/api/v1/auth/me');
      setProfile(res.data);
    } catch {
      clearStoredTokens();
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const login = async (account: string, password: string, companyId?: string | null) => {
    const res = await apiRequest<{
      tokens: { accessToken: string; refreshToken: string };
    }>('/api/v1/auth/login', {
      method: 'POST',
      skipAuth: true,
      body: { account, password, companyId: companyId ?? null, terminalMode: 'PC' },
    });
    setStoredTokens(res.data.tokens.accessToken, res.data.tokens.refreshToken);
    queryClient.clear();
    await loadMe();
  };

  const switchCompany = async (companyId: string) => {
    const res = await apiRequest<{ accessToken: string; refreshToken: string }>('/api/v1/auth/switch-company', {
      method: 'POST',
      body: { companyId },
    });
    setStoredTokens(res.data.accessToken, res.data.refreshToken);
    queryClient.clear();
    await loadMe();
  };

  const logout = async () => {
    try {
      await apiRequest('/api/v1/auth/logout', { method: 'POST' });
    } catch {
      // ignore session already expired
    }
    clearStoredTokens();
    setProfile(null);
    queryClient.clear();
  };

  const hasPermission = (authCode: string) => {
    if (!profile) return false;
    return profile.isSuperManager || profile.authCodes.includes(authCode);
  };

  return (
    <AuthContext.Provider value={{ profile, loading, login, switchCompany, logout, refreshProfile: loadMe, hasPermission }}>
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

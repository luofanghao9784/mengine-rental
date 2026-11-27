'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SwitchWorkContextRequest, WorkContextOptionsDto } from '@mengine/contracts';
import { apiRequest } from '@/lib/api';
import { useAuth } from './auth-provider';
import { WorkspaceContextSwitcherSlot } from './workspace/workspace-context-switcher-slot';

export function StoreCitySwitcher() {
  const { profile } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { data, isError } = useQuery({
    queryKey: ['work-context', profile?.companyId, profile?.memberId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<WorkContextOptionsDto>('/api/v1/auth/work-context')).data,
  });

  async function switchTo(selection: SwitchWorkContextRequest) {
    setBusy(true);
    setError('');
    try {
      await apiRequest('/api/v1/auth/work-context', { method: 'PUT', body: selection });
      window.location.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '切换工作范围失败');
      setBusy(false);
    }
  }

  if (isError) return <span role="status" className="text-xs text-red-700">无法加载工作范围</span>;
  if (!data) return null;

  const { context, stores, canSelectCity, canSelectCompany } = data;
  const cities = [...new Map(stores.map((store) => [store.cityId, { id: store.cityId, cityName: store.cityName }])).values()];

  return (
    <WorkspaceContextSwitcherSlot
      current={{ cityId: context.currentWorkCityId, storeId: context.currentWorkStoreId, scopeMode: context.workScopeMode }}
      cities={cities}
      stores={stores}
      canSelectCity={canSelectCity}
      canSelectCompany={canSelectCompany}
      disabled={busy}
      error={error}
      onSwitch={(next) => {
        if (next.scopeMode === 'COMPANY') return switchTo({ mode: 'COMPANY' });
        if (next.scopeMode === 'CITY' && next.cityId) return switchTo({ mode: 'CITY', cityId: next.cityId });
        if (next.scopeMode === 'STORE' && next.storeId) return switchTo({ mode: 'STORE', storeId: next.storeId });
      }}
    />
  );
}

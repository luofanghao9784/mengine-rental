'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import type { SwitchWorkContextRequest, WorkContextOptionsDto } from '@mengine/contracts';
import { apiRequest } from '@/lib/api';
import { useAuth } from './auth-provider';
import { MwSelect } from './mw-select';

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
  const cities = [...new Map(stores.map((store) => [store.cityId, store.cityName]))];
  const cityStores = stores.filter((store) => store.cityId === context.currentWorkCityId);

  return (
    <div className="relative flex shrink-0 items-center gap-1">
      <MwSelect
        aria-label="工作城市"
        size="xs"
        className="w-[104px]"
        leadingIcon={<MapPin className="h-3.5 w-3.5 text-mw-cobalt" />}
        value={context.currentWorkCityId ?? 'COMPANY'}
        disabled={busy}
        onChange={({ target: { value } }) => {
          if (value === 'COMPANY') return void switchTo({ mode: 'COMPANY' });
          if (value === context.currentWorkCityId) return;
          if (canSelectCity) return void switchTo({ mode: 'CITY', cityId: value });
          const first = stores.find((store) => store.cityId === value);
          if (first) void switchTo({ mode: 'STORE', storeId: first.id });
        }}
      >
        {canSelectCompany && <option value="COMPANY">全公司</option>}
        {cities.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </MwSelect>
      {context.currentWorkCityId && (
        <MwSelect
          aria-label="工作门店"
          size="xs"
          className="w-[126px]"
          value={context.currentWorkStoreId ?? 'CITY'}
          disabled={busy}
          onChange={({ target: { value } }) => {
            if (value === 'CITY' && context.currentWorkCityId) {
              return void switchTo({ mode: 'CITY', cityId: context.currentWorkCityId });
            }
            if (value !== context.currentWorkStoreId) void switchTo({ mode: 'STORE', storeId: value });
          }}
        >
          {canSelectCity && <option value="CITY">该城市全部门店</option>}
          {cityStores.map((store) => <option key={store.id} value={store.id}>{store.storeName}</option>)}
        </MwSelect>
      )}
      {error && <span role="alert" className="mw-popover absolute right-0 top-full min-w-40 p-2 text-xs text-red-700">{error}</span>}
    </div>
  );
}

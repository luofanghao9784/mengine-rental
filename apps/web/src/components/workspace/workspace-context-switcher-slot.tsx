'use client';

import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { apiRequest } from '@/lib/api';
import { MwSelect } from '@/components/mw-select';

interface WorkspaceContextSelection {
  cityId: string | null;
  storeId: string | null;
  scopeMode: 'STORE' | 'CITY' | 'COMPANY';
}

export interface WorkspaceContextSwitcherSlotProps {
  /** 当前城市、当前门店及范围模式由工作上下文提供。 */
  current: WorkspaceContextSelection;
  cities: ReadonlyArray<{ id: string; cityName: string }>;
  /** 后续切换器通过此回调提交请求，由调用方更新工作上下文。 */
  onSwitch: (next: WorkspaceContextSelection) => void | Promise<void>;
}

export function WorkspaceContextSwitcherSlot({ current, cities, onSwitch }: WorkspaceContextSwitcherSlotProps) {
  return (
    <MwSelect
      aria-label="城市切换"
      size="xs"
      leadingIcon={<MapPin className="h-3.5 w-3.5 text-[var(--mw-primary)]" />}
      value={current.cityId ?? ''}
      onChange={(event) => {
        const cityId = event.target.value || null;
        void onSwitch({ cityId, storeId: null, scopeMode: cityId ? 'CITY' : 'COMPANY' });
      }}
      className="hidden w-[104px] lg:block"
    >
      <option value="">全部城市</option>
      {cities.map((city) => <option key={city.id} value={city.id}>{city.cityName}</option>)}
    </MwSelect>
  );
}

export function WorkspaceCityPreference({ companyId }: { companyId: string }) {
  const key = `mw_city_${companyId}`;
  const [cityId, setCityId] = useState<string | null>(null);
  const { data: cities = [] } = useQuery({
    queryKey: ['org-cities-shell', companyId],
    queryFn: async () => (await apiRequest<Array<{ id: string; cityName: string }>>('/api/v1/org/cities')).data,
  });

  useEffect(() => {
    try {
      setCityId(window.localStorage.getItem(key) || null);
    } catch {
      setCityId(null);
    }
  }, [key]);

  const visibleCityId = cities.some((city) => city.id === cityId) ? cityId : null;

  return (
    <WorkspaceContextSwitcherSlot
      current={{ cityId: visibleCityId, storeId: null, scopeMode: visibleCityId ? 'CITY' : 'COMPANY' }}
      cities={cities}
      onSwitch={(next) => {
        setCityId(next.cityId);
        try {
          window.localStorage.setItem(key, next.cityId ?? '');
        } catch {
          // 存储不可用时保留当前页面的选择。
        }
      }}
    />
  );
}

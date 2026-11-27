'use client';

import { MapPin } from 'lucide-react';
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
  stores: ReadonlyArray<{ id: string; cityId: string; storeName: string }>;
  canSelectCity: boolean;
  canSelectCompany: boolean;
  disabled?: boolean;
  error?: string;
  /** 由调用方提交并更新工作上下文。 */
  onSwitch: (next: WorkspaceContextSelection) => void | Promise<void>;
}

export function WorkspaceContextSwitcherSlot({
  current, cities, stores, canSelectCity, canSelectCompany, disabled, error, onSwitch,
}: WorkspaceContextSwitcherSlotProps) {
  const cityStores = stores.filter((store) => store.cityId === current.cityId);

  return (
    <div className="relative flex shrink-0 items-center gap-1">
      <MwSelect
        aria-label="工作城市"
        size="xs"
        className="w-[104px]"
        leadingIcon={<MapPin className="h-3.5 w-3.5 text-[var(--mw-primary)]" />}
        value={current.cityId ?? 'COMPANY'}
        disabled={disabled}
        onChange={({ target: { value } }) => {
          if (value === 'COMPANY') return void onSwitch({ scopeMode: 'COMPANY', cityId: null, storeId: null });
          if (value === current.cityId) return;
          if (canSelectCity) return void onSwitch({ scopeMode: 'CITY', cityId: value, storeId: null });
          const first = stores.find((store) => store.cityId === value);
          if (first) void onSwitch({ scopeMode: 'STORE', cityId: value, storeId: first.id });
        }}
      >
        {canSelectCompany && <option value="COMPANY">全公司</option>}
        {cities.map(({ id, cityName }) => <option key={id} value={id}>{cityName}</option>)}
      </MwSelect>
      {current.cityId && (
        <MwSelect
          aria-label="工作门店"
          size="xs"
          className="w-[126px]"
          value={current.storeId ?? 'CITY'}
          disabled={disabled}
          onChange={({ target: { value } }) => {
            if (value === 'CITY') return void onSwitch({ scopeMode: 'CITY', cityId: current.cityId, storeId: null });
            if (value !== current.storeId) void onSwitch({ scopeMode: 'STORE', cityId: current.cityId, storeId: value });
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

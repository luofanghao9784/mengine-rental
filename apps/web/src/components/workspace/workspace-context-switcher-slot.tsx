'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Building2, Check, ListTree, MapPin, Store } from 'lucide-react';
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

/**
 * 勾选结果到工作上下文的映射。
 *
 * 现有工作上下文接口一次只能落在「公司 / 城市 / 单个门店」三种范围，
 * 不支持一次提交多个门店。这里按可表达的最宽范围落：
 * - 显式点「全部」且允许公司范围 → COMPANY；
 * - 只有一个门店 → STORE；
 * - 所选门店同属一个城市 → CITY；
 * - 跨城多选 → 取第一个所选门店（界面仍保留多选，提交粒度受接口限制）。
 *
 * 逐店勾选恰好覆盖全部门店时不能命中 COMPANY：只有用户显式选择「全部」
 * 才提交公司范围，否则一律按跨城/同城规则降级并提示。
 */
export function resolveWorkspaceContextSwitch(
  selectedStoreIds: ReadonlyArray<string>,
  stores: ReadonlyArray<{ id: string; cityId: string }>,
  canSelectCompany: boolean,
  canSelectCity = true,
  options?: { explicitAll?: boolean },
): WorkspaceContextSelection | null {
  if (selectedStoreIds.length === 0) return null;
  const selected = new Set(selectedStoreIds);
  const selectedStores = stores.filter((store) => selected.has(store.id));
  if (selectedStores.length === 0) return null;
  if (
    options?.explicitAll &&
    canSelectCompany &&
    selectedStores.length === stores.length
  ) {
    return { scopeMode: 'COMPANY', cityId: null, storeId: null };
  }
  if (selectedStores.length === 1) {
    const only = selectedStores[0];
    return { scopeMode: 'STORE', cityId: only.cityId, storeId: only.id };
  }
  const cityIds = new Set(selectedStores.map((store) => store.cityId));
  if (cityIds.size === 1 && canSelectCity) {
    return { scopeMode: 'CITY', cityId: selectedStores[0].cityId, storeId: null };
  }
  // 无城市范围权限时，多店勾选必须在确定前落到可提交的单店范围，
  // 不能提交必然被服务端 403 的 CITY。
  const first = selectedStores[0];
  return { scopeMode: 'STORE', cityId: first.cityId, storeId: first.id };
}

/** 城市树初始勾选与顶栏当前工作范围保持一致。 */
function initialSelectedStoreIds(
  current: WorkspaceContextSelection,
  stores: ReadonlyArray<{ id: string; cityId: string }>,
): string[] {
  if (current.scopeMode === 'CITY' && current.cityId) {
    return stores.filter((store) => store.cityId === current.cityId).map((store) => store.id);
  }
  if (current.scopeMode === 'STORE' && current.storeId) {
    return stores.some((store) => store.id === current.storeId) ? [current.storeId] : [];
  }
  return stores.map((store) => store.id);
}

export function WorkspaceContextSwitcherSlot({
  current,
  cities,
  stores,
  canSelectCity,
  canSelectCompany,
  disabled,
  error,
  onSwitch,
}: WorkspaceContextSwitcherSlotProps) {
  const [open, setOpen] = useState(false);
  const [selectedStoreIds, setSelectedStoreIds] = useState<string[]>(() => initialSelectedStoreIds(current, stores));
  /** 只有显式点「全部」才允许提交 COMPANY；逐店勾满不能静默升级。 */
  const [allSelectionExplicit, setAllSelectionExplicit] = useState(
    () => current.scopeMode === 'COMPANY',
  );
  const [restrictionNotice, setRestrictionNotice] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const allStoreIds = useMemo(() => stores.map((store) => store.id), [stores]);
  const { scopeMode, cityId, storeId } = current;
  const initialSelection = useMemo(
    () => initialSelectedStoreIds({ scopeMode, cityId, storeId }, stores),
    [scopeMode, cityId, storeId, stores],
  );

  /**
   * 每次打开都按已生效的工作范围重新初始化勾选。
   * Esc / 点空白关闭只是放弃草稿，不能把上次未确认的勾选留到下一次打开。
   */
  useEffect(() => {
    if (!open) return;
    setSelectedStoreIds(initialSelection);
    setAllSelectionExplicit(scopeMode === 'COMPANY');
    setRestrictionNotice(null);
  }, [open, initialSelection, scopeMode]);

  const selectedSet = useMemo(() => new Set(selectedStoreIds), [selectedStoreIds]);
  const selectedStores = useMemo(
    () => stores.filter((store) => selectedSet.has(store.id)),
    [stores, selectedSet],
  );
  const pendingSwitch = useMemo(
    () =>
      resolveWorkspaceContextSwitch(selectedStoreIds, stores, canSelectCompany, canSelectCity, {
        explicitAll: allSelectionExplicit,
      }),
    [selectedStoreIds, stores, canSelectCompany, canSelectCity, allSelectionExplicit],
  );
  /**
   * 多店勾选但现有接口无法表达（跨城，或无城市权限）时，确定后会降级成单店。
   * 必须在点「确定」之前就显示具体生效门店，不能等提交后才静默刷新。
   */
  const downgradeTarget =
    pendingSwitch?.scopeMode === 'STORE' && selectedStores.length > 1
      ? selectedStores[0]
      : null;
  const downgradeReason = !canSelectCity
    ? '当前账号无城市范围权限'
    : '跨城多选无法同时生效';
  const allChecked = allStoreIds.length > 0 && allStoreIds.every((id) => selectedSet.has(id));
  const currentCityName = cities.find((city) => city.id === current.cityId)?.cityName ?? '';
  const currentCityStores = stores.filter((store) => store.cityId === current.cityId);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('click', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggleAll = () => {
    const nextAll = !allChecked;
    setSelectedStoreIds(nextAll ? allStoreIds : []);
    setAllSelectionExplicit(nextAll);
  };

  const toggleCity = (cityId: string) => {
    const cityStoreIds = stores.filter((store) => store.cityId === cityId).map((store) => store.id);
    const cityAllChecked = cityStoreIds.length > 0 && cityStoreIds.every((id) => selectedSet.has(id));
    setAllSelectionExplicit(false);
    setSelectedStoreIds((prev) => {
      const next = new Set(prev);
      for (const id of cityStoreIds) {
        if (cityAllChecked) next.delete(id);
        else next.add(id);
      }
      return Array.from(next);
    });
  };

  const toggleStore = (storeId: string) => {
    setAllSelectionExplicit(false);
    setSelectedStoreIds((prev) =>
      prev.includes(storeId) ? prev.filter((id) => id !== storeId) : [...prev, storeId],
    );
  };

  const confirm = () => {
    if (disabled || selectedStoreIds.length === 0) return;
    const next = resolveWorkspaceContextSwitch(selectedStoreIds, stores, canSelectCompany, canSelectCity, {
      explicitAll: allSelectionExplicit,
    });
    if (!next) return;
    if (next.scopeMode === 'STORE' && selectedStores.length > 1) {
      const target = stores.find((store) => store.id === next.storeId) ?? selectedStores[0];
      setRestrictionNotice(
        `${downgradeReason}，已按「${target?.storeName ?? '首个门店'}」单店范围提交`,
      );
    }
    setOpen(false);
    void onSwitch(next);
  };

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
          if (first) {
            setRestrictionNotice(
              `当前账号无城市范围权限，已按「${first.storeName ?? '首个门店'}」单店范围切换`,
            );
            void onSwitch({ scopeMode: 'STORE', cityId: value, storeId: first.id });
          }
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
          {currentCityStores.map((store) => <option key={store.id} value={store.id}>{store.storeName}</option>)}
        </MwSelect>
      )}

      <div ref={containerRef} className="relative flex items-center">
        <button
          type="button"
          aria-label="城市树多选"
          title="城市树多选"
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation();
            setOpen((value) => !value);
          }}
          className="flex h-[30px] items-center justify-center rounded-[8px] border border-[#dce4ec]/80 bg-white/85 px-2 text-[#4f5368] transition hover:bg-white disabled:opacity-60"
        >
          <ListTree className="h-3.5 w-3.5 shrink-0 text-[#245ce5]" />
        </button>

        {open && (
          <div
            role="dialog"
            aria-label="城市与门店选择"
            data-testid="qft-city-tree"
            onClick={(event) => event.stopPropagation()}
            className="mw-popover absolute right-0 top-9 z-50 w-[280px] p-2 text-[12px]"
          >
            <div className="px-2 py-1 text-[11px] font-medium text-[#8b8fa3]">
              {currentCityName ? `选择城市与门店（当前：${currentCityName}）` : '选择城市与门店'}
            </div>
            <div className="max-h-[320px] overflow-y-auto">
              {canSelectCompany && (
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[#f3f6fa]">
                  <input type="checkbox" aria-label="全部" checked={allChecked} onChange={toggleAll} />
                  <span className="font-medium text-[#191b2e]">全部</span>
                </label>
              )}
              {cities.map((city) => {
                const cityStores = stores.filter((store) => store.cityId === city.id);
                const cityChecked = cityStores.length > 0 && cityStores.every((store) => selectedSet.has(store.id));
                return (
                  <div key={city.id} className="mt-1">
                    <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[#f3f6fa]">
                      <input
                        type="checkbox"
                        aria-label={city.cityName}
                        checked={cityChecked}
                        disabled={disabled || (!canSelectCity && cityStores.length > 1)}
                        onChange={() => toggleCity(city.id)}
                      />
                      <Building2 className="h-3.5 w-3.5 text-[#245ce5]" />
                      <span className="font-medium text-[#191b2e]">{city.cityName}</span>
                    </label>
                    <div className="ml-5 border-l border-[#edf1f7] pl-2">
                      {cityStores.map((store) => (
                        <label
                          key={store.id}
                          className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-[#4f5368] hover:bg-[#f3f6fa]"
                        >
                          <input
                            type="checkbox"
                            aria-label={store.storeName}
                            checked={selectedSet.has(store.id)}
                            disabled={disabled}
                            onChange={() => toggleStore(store.id)}
                          />
                          <Store className="h-3.5 w-3.5 text-[#8b8fa3]" />
                          <span className="truncate">{store.storeName}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            {downgradeTarget && (
              <div
                role="status"
                data-testid="workspace-downgrade-target"
                className="mx-2 mb-1 rounded border border-[#f3d9a8] bg-[#fef7ec] px-2 py-1 text-[11px] text-[#9a5b10]"
              >
                {`当前选择 ${selectedStores.length} 家门店，${downgradeReason}，确定后将按「${downgradeTarget.storeName}」单店范围生效，不会提交城市范围。`}
              </div>
            )}
            <div className="mt-2 flex items-center justify-end border-t border-[#edf1f7] px-2 pt-2">
              <button
                type="button"
                disabled={disabled || selectedStoreIds.length === 0}
                onClick={confirm}
                className="mw-btn-primary inline-flex items-center gap-1 px-4 py-1.5 text-[12px] font-medium disabled:opacity-60"
              >
                <Check className="h-3.5 w-3.5" />
                确定
              </button>
            </div>
          </div>
        )}
      </div>

      {restrictionNotice && (
        <span
          role="status"
          className="mw-popover absolute right-0 top-full z-40 mt-1 min-w-52 p-2 text-[11px] text-[#9a5b10]"
        >
          {restrictionNotice}
        </span>
      )}

      {error && <span role="alert" className="mw-popover absolute right-0 top-full min-w-40 p-2 text-xs text-red-700">{error}</span>}
    </div>
  );
}
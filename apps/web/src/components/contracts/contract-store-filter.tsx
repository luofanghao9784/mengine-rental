'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';

export type ContractStoreOption = { id: string; storeName: string };

export function ContractStoreFilter({
  stores,
  value,
  onChange,
}: {
  stores: ContractStoreOption[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  const [position, setPosition] = useState<React.CSSProperties | null>(null);
  const [search, setSearch] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const selectionId = useId();
  const open = position !== null;

  const storesById = new Map(stores.map((store) => [store.id, store]));
  const selectedIds = value.filter((id) => storesById.has(id));
  const selected = new Set(selectedIds);
  const allSelected = stores.length > 0 && selected.size === stores.length;
  const first = allSelected ? stores[0] : storesById.get(selectedIds[0]);
  const keyword = search.trim().toLowerCase();
  const visibleStores = stores.filter((store) => store.storeName.toLowerCase().includes(keyword));

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const close = () => setPosition(null);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) close();
    };
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const toggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (open) {
      setPosition(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const gap = 6;
    const width = Math.min(256, window.innerWidth - gap * 2);
    const spaceBelow = window.innerHeight - rect.bottom - gap * 2;
    const spaceAbove = rect.top - gap * 2;
    const above = spaceBelow < 280 && spaceAbove > spaceBelow;
    setSearch('');
    setPosition({
      left: Math.max(gap, Math.min(rect.left, window.innerWidth - width - gap)),
      ...(above ? { bottom: window.innerHeight - rect.top + gap } : { top: rect.bottom + gap }),
      width,
      maxHeight: Math.min(280, above ? spaceAbove : spaceBelow),
    });
  };

  return (
    <div
      className="flex items-center gap-1 text-[#647189]"
      onBlur={(event) => {
        if (!triggerRef.current?.contains(event.relatedTarget) && !menuRef.current?.contains(event.relatedTarget)) {
          setPosition(null);
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        setPosition(null);
        triggerRef.current?.focus();
      }}
    >
      <span>店面</span>
      <button
        ref={triggerRef}
        type="button"
        aria-label="店面"
        aria-describedby={selectionId}
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        onClick={toggle}
        className={`mw-select-trigger flex h-[30px] min-w-[88px] max-w-[200px] items-center gap-1.5 rounded-[9px] px-2.5 text-[11.5px] ${open ? 'mw-select-trigger-open' : ''}`}
      >
        <span id={selectionId} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          {first ? (
            <span title={first.storeName} className="truncate rounded bg-[#e4eeff] px-1 text-[#185bb1]">{first.storeName}</span>
          ) : <span className="text-[#8b8fa3]">请选择</span>}
          {selected.size > 1 && <span className="shrink-0 text-[#526077]">+{selected.size - 1}</span>}
        </span>
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      </button>
      {position && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="group"
          aria-label="店面选项"
          style={position}
          className="mw-popover fixed z-[9999] flex flex-col p-1.5 text-[12px] text-[#3b4459]"
        >
          <input
            ref={searchRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="搜索店面"
            placeholder="请输入文字进行搜索"
            className="mb-1 h-7 w-full shrink-0 rounded-[6px] border border-[#dce4ec] px-2"
          />
          <label className="flex shrink-0 items-center gap-2 rounded-[6px] px-2 py-1.5 hover:bg-[#f3f6fa]">
            <input type="checkbox" checked={allSelected} disabled={!stores.length} onChange={() => onChange(allSelected ? [] : stores.map((store) => store.id))} />
            全选
          </label>
          <div className="min-h-0 overflow-y-auto">
            {visibleStores.map((store) => (
              <label key={store.id} title={store.storeName} className="flex items-center gap-2 rounded-[6px] px-2 py-1.5 hover:bg-[#f3f6fa]">
                <input
                  type="checkbox"
                  checked={selected.has(store.id)}
                  onChange={(event) => onChange(event.target.checked
                    ? [...selectedIds, store.id]
                    : selectedIds.filter((id) => id !== store.id))}
                />
                <span className="truncate">{store.storeName}</span>
              </label>
            ))}
            {visibleStores.length === 0 && <div className="px-2 py-1.5 text-[#8b8fa3]">暂无可选项</div>}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

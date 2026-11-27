'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface SearchableOption {
  value: string;
  label: string;
  subLabel?: string;
  keywords?: string;
}

interface SearchableMemberSelectProps {
  value: string;
  onChange: (value: string, option?: SearchableOption) => void;
  options: SearchableOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  allowClear?: boolean;
  disabled?: boolean;
  loading?: boolean;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  'aria-label'?: string;
  onSearch?: (query: string) => void;
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'h-[30px] rounded-[6px] pl-2.5 pr-7 text-[12px]',
  sm: 'h-[32px] rounded-[6px] pl-2.5 pr-8 text-[12px]',
  md: 'h-[36px] rounded-[8px] pl-3 pr-8 text-[13px]',
};

/**
 * Searchable dropdown selector following mengine-rental .mw-select-trigger & .mw-popover tokens.
 * Does NOT close when an ancestor modal body scrolls (only closes on click-outside, window resize, or Escape).
 */
export function SearchableMemberSelect({
  value,
  onChange,
  options,
  placeholder = '请选择',
  searchPlaceholder = '输入姓名/门店/关键字搜索...',
  emptyText = '暂无匹配项',
  allowClear = true,
  disabled = false,
  loading = false,
  size = 'sm',
  className = '',
  'aria-label': ariaLabel,
  onSearch,
}: SearchableMemberSelectProps) {
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [mounted, setMounted] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number; flip: boolean }>({
    top: 0,
    left: 0,
    width: 220,
    flip: false,
  });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) ?? null,
    [options, value],
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => {
      const text = `${o.label} ${o.subLabel || ''} ${o.keywords || ''}`.toLowerCase();
      return text.includes(q);
    });
  }, [options, query]);

  const updateCoords = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const flip = spaceBelow < 240 && rect.top > 240;
    setCoords({
      top: flip ? Math.max(8, rect.top - 4) : Math.min(window.innerHeight - 16, rect.bottom + 4),
      left: Math.min(Math.max(8, rect.left), window.innerWidth - Math.max(rect.width, 220) - 8),
      width: Math.max(rect.width, 220),
      flip,
    });
  };

  useEffect(() => {
    if (!open) return;
    updateCoords();
    requestAnimationFrame(() => inputRef.current?.focus());

    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onResize = () => updateCoords();

    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  return (
    <>
      <div className={`relative inline-flex w-full items-center ${className}`}>
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-label={ariaLabel || placeholder}
          aria-expanded={open}
          aria-controls={listboxId}
          aria-haspopup="listbox"
          disabled={disabled}
          onClick={() => {
            if (disabled) return;
            setOpen((prev) => !prev);
          }}
          className={`mw-select-trigger relative flex w-full items-center justify-between text-left ${SIZE_CLASSES[size]} ${
            open ? 'mw-select-trigger-open' : ''
          } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
        >
          <span className={`truncate ${selectedOption ? 'text-[#191b2e]' : 'text-[#8b8fa3]'}`}>
            {selectedOption
              ? selectedOption.subLabel
                ? `${selectedOption.label} (${selectedOption.subLabel})`
                : selectedOption.label
              : placeholder}
          </span>
          <ChevronDown className={`pointer-events-none absolute right-2 h-3.5 w-3.5 text-[#647189] transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {allowClear && value && !disabled && (
          <button
            type="button"
            aria-label="清空选择"
            onClick={(e) => {
              e.stopPropagation();
              onChange('', undefined);
            }}
            className="absolute right-6 rounded p-0.5 text-[#8b8fa3] hover:bg-[#f2f5fb] hover:text-[#191b2e]"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {mounted &&
        open &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              transform: coords.flip ? 'translateY(-100%)' : undefined,
              zIndex: 9999,
            }}
            className="mw-popover overflow-hidden p-1.5 text-[12px]"
          >
            <div className="relative mb-1.5">
              <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[#8b8fa3]" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  setQuery(val);
                  onSearch?.(val);
                }}
                placeholder={searchPlaceholder}
                className="h-[28px] w-full rounded-[6px] border border-[#dce4ec] bg-[#fafbfd] pl-7 pr-6 text-[12px] text-[#191b2e] focus:border-[#245ce5] focus:bg-white focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    onSearch?.('');
                  }}
                  className="absolute right-1.5 top-1.5 text-[#8b8fa3] hover:text-[#191b2e]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="max-h-56 overflow-y-auto">
              {loading ? (
                <div className="py-4 text-center text-[11.5px] text-[#8b8fa3]">正在检索...</div>
              ) : filteredOptions.length === 0 ? (
                <div className="py-4 text-center text-[11.5px] text-[#8b8fa3]">{emptyText}</div>
              ) : (
                filteredOptions.map((opt) => {
                  const active = opt.value === value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => {
                        onChange(opt.value, opt);
                        setOpen(false);
                        setQuery('');
                      }}
                      className={`flex w-full items-center justify-between rounded-[7px] px-2.5 py-1.5 text-left transition ${
                        active ? 'mw-select-option-active' : 'text-[#191b2e] hover:bg-[#f3f6fa]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{opt.label}</div>
                        {opt.subLabel && (
                          <div className="truncate text-[10.5px] text-[#647189]">{opt.subLabel}</div>
                        )}
                      </div>
                      {active && <Check className="ml-2 h-3.5 w-3.5 shrink-0 text-[#245ce5]" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          triggerRef.current?.closest('dialog') ?? document.body,
        )}
    </>
  );
}

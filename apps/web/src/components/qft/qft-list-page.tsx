'use client';

import React, { type ComponentProps, type ReactNode, useId } from 'react';
import { ChevronDown, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { QftPagination } from '../qft-pagination';

export function QftListPage({
  title, tabs, statuses, filters, toolbar, viewActions, children,
}: {
  title: string;
  tabs?: ReactNode;
  statuses?: ReactNode;
  filters?: ReactNode;
  toolbar?: ReactNode;
  viewActions?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="mw-saas-sheet">
      <header className="flex shrink-0 flex-wrap items-center gap-x-5 border-b border-[#e5eaf2] px-3.5">
        <h1 id={titleId} className="py-2 text-sm font-semibold text-[var(--mw-ink)]">{title}</h1>
        {tabs && <div role="group" aria-label="列表页签" className="flex items-center gap-6">{tabs}</div>}
      </header>
      {statuses && <div className="mw-saas-sheet-toolbar text-[12px]">{statuses}</div>}
      {filters}
      {(toolbar || viewActions) && (
        <div role="group" aria-label="列表工具栏" className="mw-saas-sheet-toolbar">
          <div className="flex flex-wrap items-center gap-1.5">{toolbar}</div>
          {viewActions}
        </div>
      )}
      {children}
    </section>
  );
}

export function QftStatusPill({
  label, count, active, onClick,
}: {
  label: string;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-[6px] border px-2.5 py-1 text-[12px] transition ${
        active
          ? 'border-[var(--mw-primary)] bg-[var(--mw-selected-bg)] font-medium text-[var(--mw-selected-ink)]'
          : 'border-[var(--mw-border)] bg-white text-[var(--mw-ink-2)] hover:bg-[var(--mw-surface-muted)]'
      }`}
    >
      {label}{count !== undefined && <span className="ml-1 tabular-nums">{count}</span>}
    </button>
  );
}

export function QftFilterBar({
  children, onSearch, onReset, more, frozenConditions,
}: {
  children?: ReactNode;
  onSearch: () => void;
  onReset: () => void;
  more?: { onOpen: () => void; active?: boolean };
  frozenConditions?: ReadonlyArray<{ key: string; label: string; value: string }>;
}) {
  return (
    <div className="mw-saas-sheet-filters justify-start text-[12px]">
      {children}
      <button type="button" onClick={onSearch} className="mw-btn-primary h-7 px-3 font-medium">搜索</button>
      {more && (
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={more.onOpen}
          className={`inline-flex h-7 items-center gap-1 px-2.5 ${
            more.active ? 'rounded-[6px] border border-[var(--mw-primary)] bg-[var(--mw-selected-bg)] text-[var(--mw-selected-ink)]' : 'mw-btn-secondary'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--mw-primary)]" />
          更多筛选
        </button>
      )}
      <button type="button" onClick={onReset} className="mw-btn-secondary inline-flex h-7 items-center gap-1 px-2.5">
        <RotateCcw className="h-3 w-3" />
        重置
      </button>
      {Boolean(frozenConditions?.length) && (
        <ul aria-label="已冻结筛选条件" className="flex w-full flex-wrap gap-1">
          {frozenConditions?.map(({ key, label, value }) => (
            <li key={key} className="rounded bg-[var(--mw-selected-bg)] px-2 py-0.5 text-[var(--mw-selected-ink)]">
              {label}：{value}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function QftListTable({
  children, pagination, beforeTable, rowDensity,
}: {
  children: ReactNode;
  pagination?: ComponentProps<typeof QftPagination>;
  beforeTable?: ReactNode;
  rowDensity?: 'COMPACT' | 'DEFAULT' | 'RELAXED';
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-qft-row-density={rowDensity}>
      {beforeTable}
      <div className="mw-saas-sheet-body">
        <table className="mw-qft-table">{children}</table>
      </div>
      {pagination && <QftPagination {...pagination} />}
    </div>
  );
}

export function QftRowActions({
  primary, onMore, expanded, roomId,
}: {
  primary?: { kind: 'view' | 'register'; onClick: () => void };
  onMore?: React.MouseEventHandler<HTMLButtonElement>;
  expanded?: boolean;
  roomId?: string;
}) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      {primary && (
        <button
          type="button"
          onClick={primary.onClick}
          className={`mw-qft-btn-${primary.kind}`}
          data-room-id={roomId}
        >
          {primary.kind === 'register' ? '登记' : '查看'}
        </button>
      )}
      {onMore && (
        <button type="button" aria-expanded={expanded} onClick={onMore} className="mw-qft-btn-more">
          更多
          <ChevronDown className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

export function QftRowActionMenu({
  children, title, style, className = '', bodyClassName,
}: {
  children: ReactNode;
  title: ReactNode;
  style: React.CSSProperties;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <div
      role="group"
      aria-label="更多行操作"
      onClick={(event) => event.stopPropagation()}
      style={style}
      className={`mw-popover fixed z-50 p-2 text-[12px] ${className}`}
    >
      <div className="mb-1 flex items-center justify-between border-b border-[var(--mw-border)] px-2 pb-1.5">{title}</div>
      <div className={bodyClassName ?? 'max-h-72 space-y-1 overflow-y-auto'}>{children}</div>
    </div>
  );
}

export function QftRowActionGroup({
  title, children, className = '',
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="group" aria-label={title} className={className}>
      <div className="px-2 pt-1 text-[10.5px] font-medium text-[var(--mw-ink-3)]">{title}</div>
      {children}
    </div>
  );
}

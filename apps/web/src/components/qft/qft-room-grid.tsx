import React, { type ReactNode } from 'react';

export function QftRoomGrid({
  legend, header, empty = false, emptyMessage = '暂无房源', grouped = false, children,
}: {
  legend?: ReactNode;
  header?: ReactNode;
  empty?: boolean;
  emptyMessage?: ReactNode;
  grouped?: boolean;
  children?: ReactNode;
}) {
  return (
    <section aria-label="房态图" className="flex min-h-0 flex-1 flex-col bg-[var(--mw-canvas)]">
      {header}
      {legend && (
        <div aria-label="房态图例" role="group" className="flex shrink-0 flex-wrap gap-3 border-b border-[var(--mw-border)] bg-white px-4 py-2 text-xs">
          {legend}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {empty ? (
          <div className="mw-card p-10 text-center text-[13px] text-[var(--mw-ink-3)]">{emptyMessage}</div>
        ) : (
          <div className={grouped ? 'space-y-4' : 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4'}>{children}</div>
        )}
      </div>
    </section>
  );
}

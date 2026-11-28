'use client';

import React from 'react';

export interface StatusPill {
  key: string;
  label: string;
  count: number;
  danger?: boolean;
  title?: string;
}

export function DeviceStatusPills({
  pills,
  active,
  onChange,
}: {
  pills: StatusPill[];
  active: string;
  onChange: (key: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
      {pills.map((pill) => {
        const selected = active === pill.key;
        return (
          <button
            key={pill.key}
            type="button"
            data-qft-pill={pill.label}
            title={pill.title}
            aria-pressed={selected}
            onClick={() => onChange(pill.key)}
            className={`rounded-full px-3 py-1 text-[12px] ${
              pill.danger ? 'font-semibold text-[#a43e42]' : 'text-[#526077]'
            } ${selected ? 'bg-[#e8eefc]' : 'bg-[#f4f6fb]'}`}
          >
            {pill.label} {pill.count}
          </button>
        );
      })}
    </div>
  );
}

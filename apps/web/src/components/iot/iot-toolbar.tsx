'use client';

import React from 'react';
import { HARDWARE_TABS, type HardwareTabCode } from './iot-shared';

export function IotTabStrip({
  active,
  onChange,
}: {
  active: HardwareTabCode;
  onChange: (code: HardwareTabCode) => void;
}) {
  return (
    <div className="flex items-center gap-5 overflow-x-auto">
      {HARDWARE_TABS.map((tab) => (
        <button
          key={tab.code}
          type="button"
          data-qft-tab={tab.label}
          onClick={() => onChange(tab.code)}
          className={`relative shrink-0 whitespace-nowrap py-1.5 text-[13.5px] ${
            active === tab.code
              ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:-bottom-[10px] after:h-[2px] after:bg-[#245ce5]'
              : 'text-[#526077]'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export interface IotToolItem {
  label: string;
  kind?: 'button' | 'search';
  placeholder?: string;
  value?: string;
  pressed?: boolean;
  disabled?: boolean;
  title?: string;
  unconnected?: '未接入' | '未接入真实设备';
  onChange?: (value: string) => void;
  onClick?: () => void;
}

export function IotSearchBox({
  value,
  placeholder,
  onChange,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <div data-qft-search="综合查询" className="relative flex items-center gap-1.5">
      <span className="shrink-0 text-[12px] text-[#526077]">综合查询</span>
      <input
        aria-label="综合查询"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="mw-input w-64"
      />
    </div>
  );
}

export function IotToolbar({ tools, marker = 'data-qft-tool' }: { tools: IotToolItem[]; marker?: 'data-qft-tool' | 'data-qft-bottom' }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {tools.map((tool) => {
        const markerProps = marker === 'data-qft-bottom'
          ? { 'data-qft-bottom': tool.label }
          : { 'data-qft-tool': tool.label };
        if (tool.kind === 'search') {
          return (
            <div key={tool.label} {...markerProps} className="relative">
              <input
                aria-label={tool.label}
                value={tool.value ?? ''}
                placeholder={tool.placeholder}
                onChange={(event) => tool.onChange?.(event.target.value)}
                className="mw-input w-64"
              />
            </div>
          );
        }
        return (
          <button
            key={tool.label}
            type="button"
            {...markerProps}
            aria-pressed={tool.pressed}
            disabled={tool.disabled}
            title={tool.title}
            onClick={tool.onClick}
            className={`${tool.pressed ? 'mw-btn border border-[#f3c9cb] bg-[#fff1f0] text-[#a43e42]' : 'mw-btn mw-btn-outline'} ${
              tool.disabled ? 'cursor-not-allowed opacity-50' : ''
            }`}
          >
            {tool.label}
            {tool.unconnected ? <span className="ml-1 text-[11px] text-[#a43e42]">{tool.unconnected}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

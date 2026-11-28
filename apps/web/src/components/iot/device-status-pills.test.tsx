// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { DeviceStatusPills } from './device-status-pills';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('设备状态药丸', () => {
  let host: HTMLDivElement;
  let root: Root;
  const clicks: string[] = [];

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    clicks.length = 0;
  });

  it('按给定顺序显示计数，危险药丸使用红色', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <DeviceStatusPills
          active="battery"
          onChange={(key) => clicks.push(key)}
          pills={[
            { key: 'all', label: '全部', count: 2 },
            { key: 'online', label: '在线', count: 1 },
            { key: 'offline', label: '离线', count: 1 },
            { key: 'battery', label: '电量预警', count: 3, danger: true },
          ]}
        />,
      );
    });
    expect(Array.from(host.querySelectorAll('[data-qft-pill]')).map((el) => el.getAttribute('data-qft-pill'))).toEqual([
      '全部', '在线', '离线', '电量预警',
    ]);
    const danger = host.querySelector('[data-qft-pill="电量预警"]');
    expect(danger?.className).toContain('text-[#a43e42]');
    expect(danger?.textContent).toContain('电量预警 3');
    act(() => {
      danger?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(clicks).toEqual(['battery']);
  });
});

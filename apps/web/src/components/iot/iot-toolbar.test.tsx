// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { IotTabStrip, IotToolbar } from './iot-toolbar';
import type { HardwareTabCode } from './iot-shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Tabs() {
  const [active, setActive] = useState<HardwareTabCode>('SMART_LOCK');
  return <IotTabStrip active={active} onChange={setActive} />;
}

describe('智能硬件标签条', () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('五个标签按门锁、电表、冷水表、热水表、采集器排列', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(<Tabs />);
    });
    expect(Array.from(host.querySelectorAll('[data-qft-tab]')).map((el) => el.textContent)).toEqual([
      '门锁', '电表', '冷水表', '热水表', '采集器',
    ]);
    act(() => {
      host.querySelector<HTMLButtonElement>('[data-qft-tab="热水表"]')?.click();
    });
    expect(host.querySelector('[data-qft-tab="热水表"]')?.className).toContain('text-[#245ce5]');
  });

  it('工具按钮按传入顺序渲染，未接入文案留在按钮上', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root.render(
        <IotToolbar
          tools={[
            { label: '设备授权', unconnected: '未接入' },
            { label: '电表批量设置', unconnected: '未接入真实设备' },
          ]}
        />,
      );
    });
    const tools = Array.from(host.querySelectorAll('[data-qft-tool]'));
    expect(tools.map((el) => el.getAttribute('data-qft-tool'))).toEqual(['设备授权', '电表批量设置']);
    expect(tools[0]?.textContent).toContain('设备授权');
    expect(tools[0]?.textContent).toContain('未接入');
    expect(tools[1]?.textContent).toContain('未接入真实设备');
  });
});

// @vitest-environment jsdom

import React from 'react';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FinancialStatementsPage from './page';

vi.mock('next/link', async () => {
  const ReactModule = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: unknown; children?: React.ReactNode }) =>
      ReactModule.createElement('a', { href: typeof href === 'string' ? href : '', ...rest }, children),
  };
});

vi.mock('@/components/app-shell', async () => {
  const ReactModule = await import('react');
  return {
    AppShell: ({ children }: { children?: React.ReactNode }) => ReactModule.createElement('div', null, children),
  };
});

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

describe('财务报表应收房租报表落地页', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    document.body.innerHTML = '';
  });

  it('顶部三个 tab 与四个子 tab 原文齐全，默认落在应收房租报表', async () => {
    await act(async () => {
      root.render(<FinancialStatementsPage />);
    });

    const topLabels = Array.from(host.querySelectorAll('a, span'))
      .map((el) => el.textContent?.trim())
      .filter((text): text is string => text === '流水账' || text === '欠款统计' || text === '财务报表');
    expect(topLabels).toEqual(['流水账', '欠款统计', '财务报表']);
    expect(host.querySelector('a[href="/finance?tab=flows"]')?.textContent?.trim()).toBe('流水账');
    expect(host.querySelector('a[href="/finance?tab=arrears"]')?.textContent?.trim()).toBe('欠款统计');

    expect(Array.from(host.querySelectorAll('button')).map((el) => el.textContent?.trim())).toEqual([
      '应收房租报表',
      '应支房租报表',
      '收支计划统计报表',
      '股东收益报表',
    ]);
    expect(buttonByText(host, '应收房租报表').className.includes('font-semibold')).toBe(true);
    expect(host.querySelector('h2')?.textContent).toBe('应收房租报表');
    expect(host.textContent?.includes('应收房租报表明细待采集。')).toBe(true);
  });

  it('切到其他未采集子 tab 不伪造报表内容', async () => {
    await act(async () => {
      root.render(<FinancialStatementsPage />);
    });
    await act(async () => {
      buttonByText(host, '应支房租报表').click();
    });
    expect(buttonByText(host, '应支房租报表').className.includes('font-semibold')).toBe(true);
    expect(host.querySelector('h2')).toBeNull();
    expect(host.textContent?.includes('该报表待采集。')).toBe(true);
  });
});
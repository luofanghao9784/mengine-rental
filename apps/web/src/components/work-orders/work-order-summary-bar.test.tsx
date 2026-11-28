// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkOrderSummaryBar } from './work-order-summary-bar';

describe('工单底栏', () => {
  let root: Root | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('维修底栏按原文写出微信报修、员工报修、收租客费和配件费', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(WorkOrderSummaryBar, {
          kind: 'REPAIR',
          wechatCount: 2,
          staffReportCount: 5,
          collectCost: '350.50',
          partsCost: '80.00',
          selectedCount: 0,
          canManage: true,
          onConfirmDelete: () => undefined,
        }),
      );
    });
    expect(host.textContent).toContain('微信报修：');
    expect(host.textContent).toContain('2');
    expect(host.textContent).toContain('条');
    expect(host.textContent).toContain('员工报修：');
    expect(host.textContent).toContain('5');
    expect(host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('350.50 元');
    expect(host.querySelector('[data-testid="work-order-parts-total"]')?.textContent).toBe('80.00 元');
  });

  it('保洁底栏保留确认删除，收租客费为零时写 0.00 元', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(WorkOrderSummaryBar, {
          kind: 'CLEANING',
          wechatCount: 0,
          staffReportCount: 0,
          collectCost: '0.00',
          partsCost: '0.00',
          selectedCount: 0,
          canManage: true,
          onConfirmDelete: () => undefined,
        }),
      );
    });
    const button = host.querySelector('[data-testid="cleaning-confirm-delete"]');
    expect(button?.textContent).toBe('确认删除');
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('0.00 元');
  });
});

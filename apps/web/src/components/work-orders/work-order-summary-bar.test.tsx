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

  it('维修底栏逐字写出微信报修、员工报修、收租客费、配件花费', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(WorkOrderSummaryBar, {
          kind: 'REPAIR',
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
    const text = (host.textContent ?? '').replace(/\s+/g, '');
    expect(text).toBe('微信报修：0条|员工报修：0条|收租客费：0.00元|配件花费：0.00元');
    expect(host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('0.00元');
    expect(host.querySelector('[data-testid="work-order-parts-total"]')?.textContent).toBe('0.00元');
  });

  it('有数据时展示接口快照，不在前端把底栏和行金额相加', () => {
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
    expect(host.querySelector('[data-testid="work-order-wechat-total"]')?.textContent).toBe('2');
    expect(host.querySelector('[data-testid="work-order-staff-total"]')?.textContent).toBe('5');
    expect(host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('350.50元');
    expect(host.querySelector('[data-testid="work-order-parts-total"]')?.textContent).toBe('80.00元');
    const text = (host.textContent ?? '').replace(/\s+/g, '');
    expect(text).toBe('微信报修：2条|员工报修：5条|收租客费：350.50元|配件花费：80.00元');
    expect(host.querySelectorAll('strong')).toHaveLength(4);
  });

  it('保洁底栏保留确认删除，收租客费为零时写 0.00元，且不出现配件花费', () => {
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
    expect(host.querySelector('[data-testid="work-order-collect-total"]')?.textContent).toBe('0.00元');
    expect(host.querySelector('[data-testid="work-order-parts-total"]')).toBeNull();
    const bar = host.querySelector('[data-testid="work-order-summary-bar"]');
    expect(bar?.textContent?.trim()).toBe('确认删除收租客费：0.00元');
    expect(bar?.querySelector(':scope > span')?.textContent?.trim()).toBe('收租客费：0.00元');
  });
});

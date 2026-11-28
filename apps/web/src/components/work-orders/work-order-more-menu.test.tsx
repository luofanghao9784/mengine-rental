// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkOrderMoreMenu, type WorkOrderMoreMenuProps } from './work-order-more-menu';

function MenuHarness(props: Omit<WorkOrderMoreMenuProps, 'anchorRef'>) {
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  return createElement(
    'div',
    null,
    createElement('button', { ref: anchorRef, type: 'button' }, '更多'),
    createElement(WorkOrderMoreMenu, { ...props, anchorRef }),
  );
}

describe('工单更多菜单', () => {
  let root: Root | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('只提供修改、删除、批量删除三项', () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const onBatchDelete = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        createElement(MenuHarness, {
          onClose: () => undefined,
          onEdit,
          onDelete,
          onBatchDelete,
        }),
      );
    });
    const menu = document.querySelector('[role="menu"][aria-label="其他操作"]');
    expect(menu?.className).toContain('fixed');
    expect(host.contains(menu)).toBe(false);
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim());
    expect(items).toEqual(['修改', '删除', '批量删除']);
    act(() => {
      document.querySelectorAll('[role="menuitem"]')[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledTimes(0);
    expect(onBatchDelete).toHaveBeenCalledTimes(0);
  });
});

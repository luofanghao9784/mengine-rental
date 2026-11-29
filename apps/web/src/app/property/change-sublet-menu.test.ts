// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildQftRoomMoreGroups, QftRoomMoreMenuGroups } from '@/components/qft/qft-room-more-menu';

function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
}

const PAGE_SOURCE = readSource('./property-rent-list-inner.tsx');
const OPTIONS = { canEditSalesman: true, canDeleteRoom: true };

/** 取从某个 case 标签到其后第一个 break; 的源码片段。 */
function caseBodyThroughBreak(action: string): string {
  const marker = `case '${action}':`;
  const start = PAGE_SOURCE.indexOf(marker);
  expect(start, `应存在 ${marker}`).toBeGreaterThan(-1);
  const end = PAGE_SOURCE.indexOf('break;', start);
  expect(end, `${marker} 后应有 break;`).toBeGreaterThan(start);
  return PAGE_SOURCE.slice(start, end);
}

function pendingBadgeButton(label: string): HTMLButtonElement {
  const button = [...document.querySelectorAll('button')].find((item) =>
    item.textContent?.trim().startsWith(label),
  );
  if (!button) throw new Error(`未找到按钮：${label}`);
  return button as HTMLButtonElement;
}

describe('已租「更多」· 换房 / 原条件换房 / 延期 / 转租', () => {
  let root: Root | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  it('四个入口都在 #66 分组菜单里，未采集项带待采集标记，原条件换房只打开占位', () => {
    // 菜单结构以 #66 的 QftRoomMoreMenuGroups 为准，不再回退到平铺按钮。
    expect(PAGE_SOURCE).toContain('<QftRoomMoreMenuGroups');
    expect(PAGE_SOURCE).toContain('onAction={(action) => runRoomAction(mr, action)}');
    expect(PAGE_SOURCE).not.toContain('QftRowActionGroup');

    const leasedLabels = buildQftRoomMoreGroups({ leaseState: 'LEASED' }, OPTIONS).flatMap((group) =>
      group.items.map((item) => item.label),
    );
    expect(leasedLabels).toEqual(expect.arrayContaining(['换房', '原条件换房', '延期', '转租']));

    const originalExchangeBody = caseBodyThroughBreak('original_exchange');
    expect(originalExchangeBody).toContain("setPendingCollectionFlow({ flowName: '原条件换房' })");
    expect(originalExchangeBody).not.toContain('setExchangeForm');
    expect(originalExchangeBody).not.toContain('setExchangeModalRoom');
    expect(PAGE_SOURCE).toContain('<PendingCollectionModal');

    // 已采的是「租客换房」；原条件换房的差异表单未采集，列表里不得再出现自拟模式入口。
    expect(PAGE_SOURCE).not.toContain('按原条件平移换房');
    expect(PAGE_SOURCE).not.toContain('原条件平移换房');
    expect(PAGE_SOURCE).not.toContain("mode: 'ORIGINAL_TERMS'");
  });

  it('「转租」「原条件换房」「延期」在新菜单里带待采集角标，点击仍发出各自 action', () => {
    const onAction = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        React.createElement(QftRoomMoreMenuGroups, {
          room: { leaseState: 'LEASED' },
          groups: buildQftRoomMoreGroups({ leaseState: 'LEASED' }, OPTIONS),
          deliveryApprovalEnabled: false,
          onAction,
          onNotice: vi.fn(),
          onToggleFlag: vi.fn(),
        }),
      );
    });

    for (const [label, actionId] of [
      ['转租', 'sublease'],
      ['原条件换房', 'original_exchange'],
      ['延期', 'extend'],
    ] as const) {
      const button = pendingBadgeButton(label);
      expect(button.querySelector('[data-pending-collection]')?.textContent).toBe('待采集');
      act(() => {
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(onAction).toHaveBeenLastCalledWith(actionId);
    }

    // 已采集的「换房」不应被误标待采集。
    expect(pendingBadgeButton('换房').querySelector('[data-pending-collection]')).toBeNull();
  });

  it('延期 / 转租现有内部表单保留，但明确标注未与全房通核对', () => {
    expect(PAGE_SOURCE).toContain('全房通「延期」办理表单待采集');
    expect(PAGE_SOURCE).toContain('全房通「转租」办理表单待采集');
  });
});
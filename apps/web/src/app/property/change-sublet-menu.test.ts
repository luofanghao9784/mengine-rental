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
    expect(PAGE_SOURCE.includes('<QftRoomMoreMenuGroups')).toBe(true);
    expect(PAGE_SOURCE.includes('onAction={(action) => runRoomAction(mr, action)}')).toBe(true);
    expect(PAGE_SOURCE.includes('QftRowActionGroup')).toBe(false);

    const leasedLabels = buildQftRoomMoreGroups({ leaseState: 'LEASED' }, OPTIONS).flatMap((group) =>
      group.items.map((item) => item.label),
    );
    expect(leasedLabels).toEqual(expect.arrayContaining(['换房', '原条件换房', '延期', '转租']));

    const originalExchangeBody = caseBodyThroughBreak('original_exchange');
    expect(originalExchangeBody.includes("setPendingCollectionFlow({ flowName: '原条件换房' })")).toBe(true);
    expect(originalExchangeBody.includes('setExchangeForm')).toBe(false);
    expect(originalExchangeBody.includes('setExchangeModalRoom')).toBe(false);
    expect(PAGE_SOURCE.includes('<PendingCollectionModal')).toBe(true);

    // 已采的是「租客换房」；原条件换房的差异表单未采集，列表里不得再出现自拟模式入口。
    expect(PAGE_SOURCE.includes('按原条件平移换房')).toBe(false);
    expect(PAGE_SOURCE.includes('原条件平移换房')).toBe(false);
    expect(PAGE_SOURCE.includes("mode: 'ORIGINAL_TERMS'")).toBe(false);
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

  it('延期 / 转租内部表单保留，但确认只提示待采集，不再提交延期或转租请求', () => {
    // 弹窗顶部说明是页面自己的整句文案；最终提示整句由 legacyPendingConfirmNotice 生成。
    expect(PAGE_SOURCE.includes('全房通「延期」办理表单待采集；以下为现有内部实现字段，未与全房通核对。')).toBe(true);
    expect(PAGE_SOURCE.includes('全房通「转租」办理表单待采集；以下为现有内部实现字段，未与全房通核对。')).toBe(true);

    // 旧确认按钮不再走会改到期日/顺延门锁、或改房间/合同状态的真实提交。
    expect(PAGE_SOURCE.includes('handleConfirmExtend')).toBe(false);
    expect(PAGE_SOURCE.includes('handleConfirmSublease')).toBe(false);
    expect(PAGE_SOURCE.includes('/extend')).toBe(false);
    expect(PAGE_SOURCE.includes('/sublease')).toBe(false);
    expect(PAGE_SOURCE.includes('智能门锁同步顺延')).toBe(false);
    expect(PAGE_SOURCE.includes('已完成转租承接换签')).toBe(false);
    expect(PAGE_SOURCE.includes('已为房间标注“待转租”控制状态')).toBe(false);

    expect(PAGE_SOURCE.includes('<PendingCollectionConfirmButton')).toBe(true);
    expect(PAGE_SOURCE.includes('flow="延期"')).toBe(true);
    expect(PAGE_SOURCE.includes('flow="转租"')).toBe(true);
    expect(PAGE_SOURCE.includes('确认延期（待采集，暂不提交）')).toBe(true);
    expect(PAGE_SOURCE.includes('提交转租处理（待采集，暂不提交）')).toBe(true);
  });
});
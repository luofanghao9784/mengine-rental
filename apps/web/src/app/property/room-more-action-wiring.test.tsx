// @vitest-environment jsdom

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildQftRoomMoreGroups,
  type QftRoomMoreAction,
  type QftRoomMoreRoom,
  QftRoomMoreMenuGroups,
} from '@/components/qft/qft-room-more-menu';
import { resolveInitialRefundDepositAmount } from './refund-deposit-default';

const PAGE_SOURCE = readFileSync(path.join(__dirname, 'property-rent-list-inner.tsx'), 'utf8');
const OPTIONS = { canEditSalesman: true, canDeleteRoom: true };
const LIST_OPTIONS = { ...OPTIONS, isListRow: true };
const LEASED_ROOM = { businessType: 'WHOLE', leaseState: 'LEASED' };

/** 取从某个 case 标签到其后第一个 break; 的源码片段。 */
function caseBodyThroughBreak(action: string): string {
  const marker = `case '${action}':`;
  const start = PAGE_SOURCE.indexOf(marker);
  expect(start, `应存在 ${marker}`).toBeGreaterThan(-1);
  const end = PAGE_SOURCE.indexOf('break;', start);
  expect(end, `${marker} 后应有 break;`).toBeGreaterThan(start);
  return PAGE_SOURCE.slice(start, end);
}

/** 已采房间列表里所有 action 项的 id，带全部可选权限。 */
function allMenuActionIds(): QftRoomMoreAction[] {
  const groups = [
    ...buildQftRoomMoreGroups({ businessType: 'JOINT', leaseState: 'VACANT' }, LIST_OPTIONS),
    ...buildQftRoomMoreGroups({ businessType: 'JOINT', leaseState: 'EXPIRED' }, LIST_OPTIONS),
  ];
  const ids = new Set<QftRoomMoreAction>();
  for (const item of groups.flatMap((group) => group.items)) {
    if (item.kind === 'action') ids.add(item.action);
  }
  return [...ids];
}

function clickButton(text: string) {
  const button = [...document.querySelectorAll('button')].find((item) => item.textContent?.includes(text));
  if (!button) throw new Error(`未找到按钮：${text}`);
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

describe('房间「更多」菜单 action 接线', () => {
  let root: Root | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    document.body.innerHTML = '';
  });

  function renderListMenu(room: QftRoomMoreRoom) {
    const onAction = vi.fn();
    const groups = buildQftRoomMoreGroups(room, LIST_OPTIONS);
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <QftRoomMoreMenuGroups
          room={room}
          groups={groups}
          deliveryApprovalEnabled
          onAction={onAction}
          onNotice={vi.fn()}
          onToggleFlag={vi.fn()}
        />,
      );
    });
    return { onAction, groups };
  }

  it('已租菜单「转租」点击后发出 sublease，且 runRoomAction 该分支打开转租办理弹窗', () => {
    const { onAction } = renderListMenu(LEASED_ROOM);
    act(() => {
      clickButton('转租');
    });
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith('sublease');

    const body = caseBodyThroughBreak('sublease');
    expect(body).toContain('setSubleaseModalRoom(targetRoom)');
    expect(body).not.toContain('openRoomDetail');
    expect(PAGE_SOURCE.slice(PAGE_SOURCE.indexOf('{subleaseModalRoom && ('))).toContain('转租办理');
  });

  it('打开退款表单时携带当前定金应收身份，提交时原样回传', () => {
    const openBody = caseBodyThroughBreak('refund_deposit');
    expect(openBody).toContain('earnestBillId: targetRoom.earnestBillId');
    expect(PAGE_SOURCE).toContain('earnestBillId: refundDepositForm.earnestBillId');
    expect(PAGE_SOURCE).toContain('refundAmount: normalizeMoneyInput(refundDepositForm.refundAmount)');
  });

  it('金额遮罩时退款表单不默认 1000.00，也不用 0 顶替真实可退额', () => {
    const openBody = caseBodyThroughBreak('refund_deposit');
    expect(openBody).toContain('resolveInitialRefundDepositAmount(targetRoom.earnestAmount)');
    expect(openBody).not.toContain('1000.00');
    expect(resolveInitialRefundDepositAmount('***')).toBe('');
    expect(resolveInitialRefundDepositAmount(null)).toBe('');
    expect(resolveInitialRefundDepositAmount(undefined)).toBe('');
    expect(resolveInitialRefundDepositAmount('1000.00')).toBe('1000.00');
  });

  it('旧版房间详情的 transfer 入口与 sublease 共用转租办理分支', () => {
    const body = caseBodyThroughBreak('transfer');
    expect(body).toContain("case 'sublease':");
    expect(body).toContain('setSubleaseModalRoom(targetRoom)');
    expect(body).not.toContain('openRoomDetail');
  });

  it.each([
    LEASED_ROOM,
    { businessType: 'JOINT', leaseState: 'VACANT' },
    { businessType: 'JOINT', leaseState: 'EXPIRED' },
  ])('$businessType $leaseState 列表菜单每个 action 项点击后都发出自己的 action id', (room) => {
    const { onAction, groups } = renderListMenu(room);
    const items = groups.flatMap((group) => group.items).filter((item) => item.kind === 'action');
    for (const item of items) {
      act(() => clickButton(item.label));
      expect(onAction).toHaveBeenLastCalledWith(item.action);
    }
  });

  it('登记维修/保洁从列表「更多」进入房间详情同款补采表单', () => {
    const repairBody = caseBodyThroughBreak('repair');
    expect(repairBody.includes("setWorkOrderForm({ room: targetRoom, kind: 'REPAIR' })")).toBe(true);
    expect(repairBody.includes('setWorkOrderModal')).toBe(false);
    const cleanBody = caseBodyThroughBreak('clean');
    expect(cleanBody.includes("setWorkOrderForm({ room: targetRoom, kind: 'CLEANING' })")).toBe(true);
    expect(cleanBody.includes('setWorkOrderModal')).toBe(false);
    expect(PAGE_SOURCE.includes('<VacantRepairDialog')).toBe(true);
    expect(PAGE_SOURCE.includes('<CleaningRegisterDialog')).toBe(true);
    expect(PAGE_SOURCE.includes('工单问题描述')).toBe(false);
    expect(PAGE_SOURCE.includes('canManageWorkOrders')).toBe(true);
  });

  it('菜单全部 action id 在 runRoomAction 里都有对应 case，不会落到 default 房间详情', () => {
    const ids = allMenuActionIds();
    expect(ids).toHaveLength(18);
    expect(ids).toContain('sublease');
    for (const id of ids) {
      expect(PAGE_SOURCE, `runRoomAction 缺少 case '${id}':`).toContain(`case '${id}':`);
    }
  });
});
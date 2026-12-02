// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TodoListModal } from './workbench-modals';
import type { WorkbenchOverviewData } from './workbench-types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Todo = WorkbenchOverviewData['todos']['unread'][number];

function createTodo(source: Todo['source'], isRead: boolean): Todo {
  const typeLabel = source === 'MEMO' ? '房源备忘' : '风控提醒';
  return {
    id: `${isRead ? 'read' : 'unread'}-${source}`,
    source,
    typeLabel,
    title: `测试-勿用 ${typeLabel}`,
    amount: null,
    createdAt: '2026-12-02T10:00:00.000Z',
    isRead,
    roomId: source === 'MEMO' ? 'test-room' : null,
  };
}

const todos = {
  unreadCount: 2,
  unread: [createTodo('ALERT', false), createTodo('MEMO', false)],
  read: [createTodo('ALERT', true), createTodo('MEMO', true)],
};

describe('工作台「我的待办」房源备忘权限', () => {
  let root: Root | undefined;

  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
  });

  it.each([
    { label: '无写权限时仅保留风控提醒操作', canWriteRoomMemos: false, sources: ['ALERT'] },
    { label: '有写权限时可以操作房源备忘与风控提醒', canWriteRoomMemos: true, sources: ['ALERT', 'MEMO'] },
  ])('$label', ({ canWriteRoomMemos, sources }) => {
    const onMarkRead = vi.fn(async () => {});
    const onDeleteTodo = vi.fn(async () => {});
    const host = document.createElement('div');
    root = createRoot(host);
    act(() => root!.render(
      <TodoListModal
        open
        todos={todos}
        canWriteRoomMemos={canWriteRoomMemos}
        onClose={vi.fn()}
        onMarkRead={onMarkRead}
        onDeleteTodo={onDeleteTodo}
      />,
    ));

    const buttons = (label: string) => [...host.querySelectorAll('button')]
      .filter((button) => button.textContent?.trim() === label);

    expect(host.textContent).toContain('测试-勿用 房源备忘');
    expect(host.textContent).toContain('测试-勿用 风控提醒');
    expect(buttons('标记已读')).toHaveLength(sources.length);
    expect(buttons('删除')).toHaveLength(sources.length);
    act(() => {
      buttons('标记已读').forEach((button) => button.click());
      buttons('删除').forEach((button) => button.click());
    });
    const unreadActions = sources.map((source) => [`unread-${source}`, source]);
    expect(onMarkRead.mock.calls).toEqual(unreadActions);
    expect(onDeleteTodo.mock.calls).toEqual(unreadActions);

    expect(buttons('已读 (2)')).toHaveLength(1);
    act(() => buttons('已读 (2)')[0].click());
    expect(host.textContent).toContain('测试-勿用 房源备忘');
    expect(buttons('标记已读')).toHaveLength(0);
    expect(buttons('删除')).toHaveLength(sources.length);
    act(() => buttons('删除').forEach((button) => button.click()));
    expect(onDeleteTodo.mock.calls).toEqual([
      ...unreadActions,
      ...sources.map((source) => [`read-${source}`, source]),
    ]);
  });
});

// @vitest-environment jsdom

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: {
      companyId: 'company-a',
      memberId: 'member-1',
      displayName: '测试-勿用',
    },
    hasPermission: () => true,
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/renting/shared-house',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
}));

vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({ data: [] }),
}));

vi.mock('@/components/qft/qft-room-detail-provider', () => ({
  useQftRoomDetail: () => ({
    openRoomDetailById: vi.fn(),
    closeRoomDetail: vi.fn(),
    isOpen: false,
    activeRoomId: null,
  }),
}));

vi.mock('@tanstack/react-query', () => {
  const emptyQuery = {
    data: undefined,
    refetch: async () => undefined,
    isLoading: false,
    isFetching: false,
  };
  return {
    useQueryClient: () => ({ invalidateQueries: async () => undefined }),
    useQuery: (options: { queryKey?: unknown[] }) => {
      const key = options.queryKey?.[0];
      if (key === 'room-stats') {
        // 部分响应：只有套数和总间数，没有 pillCounts。
        return { ...emptyQuery, data: { totalSuites: 4, totalRooms: 9 } };
      }
      if (key === 'rooms') {
        return { ...emptyQuery, data: { items: [], total: 0 } };
      }
      if (key === 'views') {
        return { ...emptyQuery, data: [] };
      }
      return emptyQuery;
    },
    useMutation: () => ({
      mutate: vi.fn(),
      mutateAsync: vi.fn(async () => undefined),
      isPending: false,
    }),
  };
});

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(async () => ({ data: undefined })),
  getAuthSessionEpoch: () => 0,
  isStoredAuthSessionCurrent: () => true,
}));

import { PropertyContent } from './property-rent-list-inner';

describe('租赁列表页面对部分统计响应的容错（9.6 复审 #3）', () => {
  it('stats 只有 totalSuites/totalRooms、缺少 pillCounts 时整页仍可渲染', () => {
    const html = renderToStaticMarkup(<PropertyContent />);
    // 页面主体与合租底栏都能显示，而不是因 pillCounts 缺失抛 TypeError 白屏。
    expect(html).toContain('共4套|合计9间');
    expect(html).toContain('未租—间');
    expect(html).toContain('已租—间');
    // 药丸仍渲染，但没有可读计数时不显示虚假的 0。
    expect(html).toContain('全部');
    expect(html).toContain('可租');
    expect(html).toContain('已定');
    expect(html).toContain('冻结');
  });
});
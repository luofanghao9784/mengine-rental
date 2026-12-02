// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import { AppShell } from './app-shell';

const userId = 'aaaaaaaa-0000-4000-8000-000000000001';

vi.mock('next/navigation', () => ({
  usePathname: () => '/renting/exclusive-house',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
}));

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(),
}));

vi.mock('./auth-provider', () => ({
  useAuth: () => ({
    profile: {
      userId,
      companyId: 'company-test',
      displayName: '测试-勿用',
      availableCompanies: [{ companyId: 'company-test', companyName: '测试-勿用企业' }],
    },
    loading: false,
    hasPermission: () => false,
  }),
}));

vi.mock('./workspace-tabs-provider', () => ({
  useWorkspaceTabs: () => ({ tabs: [], activeKey: null }),
}));
vi.mock('./store-city-switcher', () => ({ StoreCitySwitcher: () => null }));
vi.mock('./workspace/workspace-footer', () => ({ WorkspaceFooter: () => null }));
vi.mock('./workspace/workspace-navigation', () => ({ WorkspaceNavigation: () => null }));

describe('顶栏帮助中心与客服（#207）', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.mocked(apiRequest).mockClear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const queryClient = new QueryClient();
    await act(async () => root.render(
      <QueryClientProvider client={queryClient}>
        <AppShell>工作区</AppShell>
      </QueryClientProvider>,
    ));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function openHelpMenu() {
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="帮助中心"]')!;
    await act(async () => button.click());
    return host.querySelector('[role="menu"][aria-label="帮助中心菜单"]')!;
  }

  it('帮助中心目录保留原链接，更新日志打开不同的飞书页面，两者均为新标签页', async () => {
    const menu = await openHelpMenu();
    const links = Array.from(menu.querySelectorAll('a'));
    expect(links.map((link) => [link.textContent, link.getAttribute('href'), link.target])).toEqual([
      ['帮助中心', 'https://quanfangtong.feishu.cn/wiki/RGEVwfT37i5jK3kauqmcNcBQnGg', '_blank'],
      ['更新日志', 'https://quanfangtong.feishu.cn/wiki/T6powFrASin36HkvSlPcFN1dn0g', '_blank'],
    ]);
    expect(menu.textContent).not.toContain('待采集');
  });

  it('投诉电话在弹窗展示号码、服务时间和提示原文，不拨号', async () => {
    const menu = await openHelpMenu();
    const complaint = Array.from(menu.querySelectorAll('button')).find((button) => button.textContent === '400投诉电话')!;
    await act(async () => complaint.click());
    expect(host.contains(menu)).toBe(false);
    const dialog = host.querySelector('[role="dialog"][aria-label="400投诉电话"]')!;
    expect(Array.from(dialog.querySelectorAll('p'), (paragraph) => paragraph.textContent)).toEqual([
      '您可以拨打投诉热线反馈您的问题以获得帮助，我们期待您的宝贵意见！',
      '400 640 1818 (周一~周日 9：00-20：00)',
    ]);
    expect(dialog.querySelector('a')).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
    const closeButton = dialog.querySelector<HTMLButtonElement>('button[aria-label="关闭详情弹窗"]')!;
    await act(async () => closeButton.click());
    expect(host.contains(dialog)).toBe(false);
  });

  it('客服用当前账号 UUID 打开在线客服新标签页', () => {
    const link = host.querySelector<HTMLAnchorElement>('a[aria-label="客服"]')!;
    expect(link.getAttribute('href')).toBe(`https://chat.quanfangtongvip.com/chat/?visitorId=${userId}&product=qft`);
    expect(link.target).toBe('_blank');
    expect(link.title).toBe('在线客服');
    expect(link.textContent).toBe('客服');
  });
});

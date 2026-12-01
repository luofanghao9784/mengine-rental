// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pushMock = vi.hoisted(() => vi.fn());
const loginMock = vi.hoisted(() => vi.fn<(account: string, password: string) => Promise<boolean>>());
let logoutError: string | null = null;

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    login: loginMock,
    logoutError,
  }),
}));

describe('登录页并发登录被取代时不跳转（#6）', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    pushMock.mockReset();
    loginMock.mockReset();
    logoutError = null;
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

  it('login 返回 false 时不跳转到 /dashboard 并提示未生效', async () => {
    loginMock.mockResolvedValueOnce(false);
    await act(async () => {
      root.render(<LoginPage />);
    });

    const form = host.querySelector('form');
    expect(form).not.toBeNull();
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(loginMock).toHaveBeenCalledTimes(1);
    expect(pushMock).not.toHaveBeenCalled();
    expect(host.textContent?.includes('本次登录未生效')).toBe(true);
  });

  it('login 返回 true 时才跳转到 /dashboard', async () => {
    loginMock.mockResolvedValueOnce(true);
    await act(async () => {
      root.render(<LoginPage />);
    });

    const form = host.querySelector('form');
    expect(form).not.toBeNull();
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(loginMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith('/dashboard');
  });

  it('重新登录时展示上一会话的退出失败提示，本次登录失败后显示新错误', async () => {
    logoutError = '未能确认服务器会话已退出，登录会话锁不可用，请重新验证登录身份';
    loginMock.mockRejectedValueOnce(new Error('用户名或密码不正确'));
    await act(async () => root.render(<LoginPage />));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(logoutError);

    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(host.querySelector('[role="alert"]')?.textContent).toBe('用户名或密码不正确');
    expect(pushMock).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import { RbacEmployeesTab } from './rbac-employees-tab';

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(),
  apiDownloadFile: vi.fn(),
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ profile: { companyId: 'company-1' } }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === 'rbac-employees' ? {
      items: [],
      recentAuthorized: [{ id: 'employee-1', displayName: '王小明', positionName: '业务员' }],
    } : undefined,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

describe('员工编辑提交电话', () => {
  const employeeUrl = '/api/v1/rbac/employees/employee-1';
  const request = vi.mocked(apiRequest);
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    request.mockReset();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it.each([
    { displayed: '138****0000', edited: '+86138****0000', expected: undefined },
    { displayed: '138****0000', edited: '138***0000', expected: undefined },
    { displayed: '13812340000', edited: '13812340000', expected: undefined },
    { displayed: '138****0000', edited: '13912340000', expected: '13912340000' },
  ])('回显 $displayed、输入 $edited 时提交正确的请求体', async ({ displayed, edited, expected }) => {
    const meta = { requestId: 'test', timestamp: '2026-12-01T00:00:00.000Z' };
    request.mockResolvedValueOnce({
      success: true,
      meta,
      data: {
        displayName: '王小明',
        phone: displayed,
        userNumber: 'EMP-1',
        positionId: 'position-1',
        storeId: 'store-1',
        appLoginEnabled: true,
        autoLockDays: 0,
        loginInfo: { lastLoginIp: null, failedLoginAttempts: 0, lastPcLoginAt: null, lastAppLoginAt: null },
      },
    });
    request.mockResolvedValueOnce({ success: true, meta, data: null });

    await act(async () => root.render(
      <RbacEmployeesTab
        orgRefs={{ cities: [], stores: [], groups: [] }}
        positions={[]}
        filterPreset={null}
        onClearPreset={vi.fn()}
        onOpenCreatePosition={vi.fn()}
        onNotify={vi.fn()}
        onUnassignedCountChange={vi.fn()}
      />,
    ));

    const employeeButton = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('王小明'));
    expect(employeeButton).toBeDefined();
    await act(async () => employeeButton!.click());

    const form = host.querySelector('form')!;
    const phoneLabel = [...form.querySelectorAll('label')].find((label) => label.textContent === '手机号');
    const phoneInput = phoneLabel?.parentElement?.querySelector('input');
    expect(phoneInput?.value).toBe(displayed);
    if (edited !== displayed) {
      const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      act(() => {
        setInputValue.call(phoneInput, edited);
        phoneInput!.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    const patch = request.mock.calls.find(([url, options]) => url === employeeUrl && options?.method === 'PATCH');
    expect(patch).toBeDefined();
    if (expected === undefined) {
      expect(patch?.[1]?.body).not.toHaveProperty('phone');
    } else {
      expect(patch?.[1]?.body).toHaveProperty('phone', expected);
    }
  });
});

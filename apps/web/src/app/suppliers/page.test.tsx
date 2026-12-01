// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { apiRequest } from '@/lib/api';
import SuppliersPage from './page';

vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ profile: { companyId: 'company-1' }, hasPermission: () => true }),
}));
vi.mock('@/lib/api', () => ({ apiRequest: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: ({ queryKey }: { queryKey: string[] }) => {
    const suppliers = [
      { id: 'a', supplierName: '供应商甲', settlementAccountMasked: null },
      { id: 'b', supplierName: '供应商乙', settlementAccountMasked: '**** **** **** 1234' },
    ].map((row) => ({
      ...row, contactName: '王 小明', supplierCode: row.id, supplierType: 'REPAIR', workersCount: 0,
      isEnabled: true, createdAt: '2026-12-01', updatedAt: '2026-12-01',
    }));
    return { data: queryKey[0] === 'suppliers-list' ? { data: suppliers } : suppliers.find((s) => s.id === queryKey[2]) };
  },
}));

describe('供应商收款账号编辑', () => {
  it('从甲详情复制的空账号占位在乙的编辑框拦截，清空后提交保留原账号', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<SuppliersPage />));
      const buttons = () => Array.from(host.querySelectorAll('button'));
      act(() => buttons().find((b) => b.textContent === '供应商甲')!.click());
      const dialog = host.querySelector('[role="dialog"]')!;
      act(() => Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === '基本信息')!.click());
      const label = Array.from(dialog.querySelectorAll('span')).find((s) => s.textContent === '收款账号：');
      const copied = label?.nextElementSibling?.textContent;
      expect(copied).toBe('—');
      act(() => dialog.querySelector<HTMLButtonElement>('[aria-label="关闭详情弹窗"]')!.click());

      const targetRow = buttons().find((b) => b.textContent === '供应商乙')!.closest('tr')!;
      act(() => Array.from(targetRow.querySelectorAll('button')).find((b) => b.textContent === '编辑')!.click());
      const accountInput = host.querySelector<HTMLInputElement>('[placeholder="请输入收款账号"]')!;
      const form = accountInput.closest('form')!;
      expect(accountInput.value).toBe('');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      const enterAccount = (value: string) => act(() => {
        setValue.call(accountInput, value);
        accountInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const save = () => act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });

      enterAccount(copied!);
      await save();
      expect(form.textContent).toContain('请填写完整的收款账号');
      expect(apiRequest).not.toHaveBeenCalled();

      enterAccount('');
      await save();
      expect(apiRequest).toHaveBeenCalledTimes(1);
      const [url, options] = vi.mocked(apiRequest).mock.calls[0];
      expect(url).toBe('/api/v1/suppliers/b');
      expect(options?.method).toBe('PATCH');
      expect(options?.body).not.toHaveProperty('settlementAccount');
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});

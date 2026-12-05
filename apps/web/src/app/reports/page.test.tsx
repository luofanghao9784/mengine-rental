// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import ReportsPage from './page';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('tab=finance'),
}));

vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ profile: { companyId: '测试-勿用 报表企业' } }),
}));

it.each([['5158.40', '41.60'], [REDACTED_MONEY, REDACTED_MONEY], ['0.00', '0.00']])(
  '财务报表 CSV 与页面使用相同的结转后应收、实收、待收及代付金额：%s／%s', async (net, fee) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  queryClient.setQueryData(['reports-summary', '测试-勿用 报表企业', '', '', '', '', ''], {
    financeSummary: {
      receivableTotal: '90.00', receivableSettled: '30.00', receivableDebt: '60.00',
      payableTotal: '0.00', payableSettled: '0.00', payableDebt: '0.00',
      validFlowCount: 1, payoutSuccessNetTotal: net, payoutFeeTotal: fee,
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:report');
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = vi.fn();
  });
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  try {
    await act(async () => {
      root.render(<QueryClientProvider client={queryClient}><ReportsPage /></QueryClientProvider>);
    });
    expect(host.textContent).toContain('应收合计¥90.00');
    expect(host.textContent).toContain('已收核销¥30.00');
    expect(host.textContent).toContain('待收净欠¥60.00');
    expect(host.textContent).toContain(`代付到账净额¥${net}`);
    expect(host.textContent).toContain(`累计平台/通道手续费¥${fee}`);
    const exportButton = Array.from(host.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === '导出当前报表 CSV')!;
    await act(async () => exportButton.click());
    expect(download).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const [csv] = createObjectURL.mock.calls[0]!;
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(csv);
    });
    expect(text.split('\r\n').slice(0, 4)).toEqual(['指标项,金额/数量', '应收合计,90.00', '已收核销,30.00', '待收净欠,60.00']);
    expect(text.split('\r\n').filter(row => /^(代付到账净额|累计通道手续费),/.test(row)))
      .toEqual([`代付到账净额,${net}`, `累计通道手续费,${fee}`]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    download.mockRestore();
    vi.unstubAllGlobals();
  }
});

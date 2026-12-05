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

const labels = ['应收合计', '已收核销', '待收净欠', '应付合计', '已付实出', '待付净额'];
const receivable = ['90.00', '30.00', '60.00'];
const payable = ['83.00', '21.00', '62.00'];
const masked = Array<string>(3).fill(REDACTED_MONEY);
const empty = ['0.00', '0.00', '0.00'];

it.each([
  ['结转及代付可见', receivable, empty, '5158.40', '41.60'],
  ['结转可见、代付遮蔽', receivable, empty, REDACTED_MONEY, REDACTED_MONEY],
  ['结转可见、代付空集', receivable, empty, '0.00', '0.00'],
  ['双侧可见', receivable, payable, '5158.40', '41.60'],
  ['双侧遮蔽', masked, masked, REDACTED_MONEY, REDACTED_MONEY],
  ['仅应收遮蔽', masked, payable, '0.00', '0.00'],
  ['仅应付遮蔽', receivable, masked, '0.00', '0.00'],
  ['双侧空集', empty, empty, '0.00', '0.00'],
])('财务报表页面及实际 CSV：%s', async (_, [recTotal, recSettled, recDebt], [payTotal, paySettled, payDebt], net, fee) => {
  const values = [recTotal, recSettled, recDebt, payTotal, paySettled, payDebt];
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  queryClient.setQueryData(['reports-summary', '测试-勿用 报表企业', '', '', '', '', ''], {
    financeSummary: {
      receivableTotal: recTotal, receivableSettled: recSettled, receivableDebt: recDebt,
      payableTotal: payTotal, payableSettled: paySettled, payableDebt: payDebt,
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
    labels.forEach((label, index) => {
      const value = values[index];
      expect(host.textContent).toContain(`${label}${value === REDACTED_MONEY ? value : `¥${value}`}`);
    });
    expect(host.textContent).toContain('有效非红冲流水1 笔');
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
    expect(text.split('\r\n')).toEqual([
      '指标项,金额/数量', ...labels.map((label, index) => `${label},${values[index]}`),
      '有效非红冲流水笔数,1', `代付到账净额,${net}`, `累计通道手续费,${fee}`,
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    download.mockRestore();
    vi.unstubAllGlobals();
  }
});

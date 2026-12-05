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

type Amounts = readonly [total: string, settled: string, debt: string];

const receivable: Amounts = ['90.00', '30.00', '60.00'];
const payable: Amounts = ['83.00', '21.00', '62.00'];
const masked: Amounts = [REDACTED_MONEY, REDACTED_MONEY, REDACTED_MONEY];
const empty: Amounts = ['0.00', '0.00', '0.00'];

it.each([
  ['5158.40', '41.60'],
  [REDACTED_MONEY, REDACTED_MONEY],
  ['0.00', '0.00'],
])('结转后账款与代付在页面和 CSV 中一致：%s／%s', async (net, fee) => {
  await assertFinanceReport(receivable, empty, net, fee);
});

it.each([
  ['双侧可见', receivable, payable, '5158.40', '41.60'],
  ['双侧遮蔽', masked, masked, REDACTED_MONEY, REDACTED_MONEY],
  ['仅应收遮蔽', masked, payable, '0.00', '0.00'],
  ['仅应付遮蔽', receivable, masked, '0.00', '0.00'],
  ['双侧空集', empty, empty, '0.00', '0.00'],
])('六项账款在页面和 CSV 中一致：%s', async (_, incoming, outgoing, net, fee) => {
  await assertFinanceReport(incoming, outgoing, net, fee);
});

async function assertFinanceReport(
  [recTotal, recSettled, recDebt]: Amounts,
  [payTotal, paySettled, payDebt]: Amounts,
  net: string,
  fee: string,
) {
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
    const visibleValue = (label: string) => Array.from(host.querySelectorAll('span'))
      .find((span) => span.textContent === label)?.nextElementSibling?.textContent;
    const display = (amount: string) => amount === REDACTED_MONEY ? REDACTED_MONEY : `¥${amount}`;
    expect(['应收合计', '已收核销', '待收净欠'].map(visibleValue))
      .toEqual([recTotal, recSettled, recDebt].map(display));
    expect(['应付合计', '已付实出', '待付净额'].map(visibleValue))
      .toEqual([payTotal, paySettled, payDebt].map(display));
    expect(visibleValue('有效非红冲流水')).toBe('1 笔');
    expect(visibleValue('代付到账净额')).toBe(`¥${net}`);
    expect(visibleValue('累计平台/通道手续费')).toBe(`¥${fee}`);
    const exportButton = Array.from(host.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === '导出当前报表 CSV');
    if (!exportButton) throw new Error('缺少导出当前报表 CSV 按钮');
    await act(async () => exportButton.click());
    expect(download).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const [csv] = createObjectURL.mock.calls[0] ?? [];
    if (!csv) throw new Error('导出未生成 CSV 文件');
    expect(csv.type).toBe('text/csv;charset=utf-8;');
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(csv);
    });
    expect(text.split('\r\n')).toEqual([
      '指标项,金额/数量', `应收合计,${recTotal}`, `已收核销,${recSettled}`, `待收净欠,${recDebt}`,
      `应付合计,${payTotal}`, `已付实出,${paySettled}`, `待付净额,${payDebt}`,
      '有效非红冲流水笔数,1', `代付到账净额,${net}`, `累计通道手续费,${fee}`,
    ]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    download.mockRestore();
    vi.unstubAllGlobals();
  }
}

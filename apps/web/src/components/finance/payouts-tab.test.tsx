// @vitest-environment jsdom

import React, { useRef, useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PayoutsTabPanel, PayoutsTabRoot, PayoutsTabSubTabs, PayoutsTabToolbar } from './payouts-tab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const apiDownloadFile = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile,
}));

interface PayoutFixture {
  id: string;
  orderNo: string;
  batchNo: string | null;
  financeFlowId: string;
  storeName: string;
  publicTag?: string;
  merchantNo: string | null;
  shouldAmount: string;
  platformFee: string;
  channelFee: string;
  finalNetAmount: string;
  payeeName: string;
  bankAccountMasked: string;
  bankName: string;
  orderStatus: string;
  actualPaidAt?: string | null;
  createdAt?: string;
  propertyAddress: string;
  operatorName: string;
  flowSerialNumber: string;
  payeeServiceFee: string;
  billAmount: string;
  payableAmount: string;
  serviceFee: string;
  actualAmount: string;
}

interface SummaryFixture {
  totalCount: number;
  totalShouldAmount: string;
  totalPlatformFee: string;
  totalChannelFee: string;
  totalFinalNetAmount: string;
  totalBillAmount: string;
  totalPayableAmount: string;
  totalPayeeServiceFee: string;
  totalServiceFee: string;
  totalActualAmount: string;
}

const ZERO_SUMMARY: SummaryFixture = {
  totalCount: 0,
  totalShouldAmount: '0.00',
  totalPlatformFee: '0.00',
  totalChannelFee: '0.00',
  totalFinalNetAmount: '0.00',
  totalBillAmount: '0.00',
  totalPayableAmount: '0.00',
  totalPayeeServiceFee: '0.00',
  totalServiceFee: '0.00',
  totalActualAmount: '0.00',
};

const SUCCESS_SUMMARY: SummaryFixture = {
  totalCount: 1,
  totalShouldAmount: '1005.00',
  totalPlatformFee: '3.00',
  totalChannelFee: '2.00',
  totalFinalNetAmount: '1000.00',
  totalBillAmount: '1000.00',
  totalPayableAmount: '1000.00',
  totalPayeeServiceFee: '0.00',
  totalServiceFee: '5.00',
  totalActualAmount: '1005.00',
};

function successRow(overrides: Partial<PayoutFixture> = {}): PayoutFixture {
  return {
    id: 'p-success',
    orderNo: 'PO-SUCCESS',
    batchNo: 'BATCH-1',
    financeFlowId: 'flow-1',
    storeName: '测试-勿用 门店A',
    publicTag: 'PRIVATE_PERSON',
    merchantNo: 'MCH-TEST-1',
    shouldAmount: '1005.00',
    platformFee: '3.00',
    channelFee: '2.00',
    finalNetAmount: '1000.00',
    payeeName: '测试-勿用 张三',
    bankAccountMasked: '6222****0001',
    bankName: '测试银行',
    orderStatus: 'SUCCESS',
    actualPaidAt: '2026-11-28 17:15',
    createdAt: '2026-11-27 16:10',
    propertyAddress: '测试-勿用 小区A 1-101',
    operatorName: '测试-勿用 操作员甲',
    flowSerialNumber: 'FLOW-0001',
    payeeServiceFee: '0.00',
    billAmount: '1000.00',
    payableAmount: '1000.00',
    serviceFee: '5.00',
    actualAmount: '1005.00',
    ...overrides,
  };
}

function failedRow(overrides: Partial<PayoutFixture> = {}): PayoutFixture {
  return successRow({
    id: 'p-failed',
    orderNo: 'PO-FAILED',
    batchNo: 'BATCH-2',
    publicTag: 'CORPORATE_PUBLIC',
    shouldAmount: '800.00',
    platformFee: '0.00',
    channelFee: '0.00',
    finalNetAmount: '800.00',
    payeeName: '测试-勿用 李四',
    bankAccountMasked: '6222****0002',
    bankName: '测试农业银行',
    orderStatus: 'BANK_RETURNED_FAILED',
    actualPaidAt: null,
    createdAt: '2026-11-26 15:30',
    propertyAddress: '测试-勿用 小区B 2-202',
    operatorName: '测试-勿用 操作员乙',
    flowSerialNumber: 'FLOW-0002',
    payeeServiceFee: '0.00',
    billAmount: '800.00',
    payableAmount: '800.00',
    serviceFee: '0.00',
    actualAmount: '800.00',
    ...overrides,
  });
}

let rows: PayoutFixture[] = [];
let summary: SummaryFixture = ZERO_SUMMARY;

function payoutPaths(): string[] {
  return apiRequest.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.startsWith('/api/v1/finance/payouts'));
}

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

function buttonsByText(scope: ParentNode, name: string): HTMLButtonElement[] {
  return Array.from(scope.querySelectorAll('button')).filter((el) => el.textContent?.trim() === name) as HTMLButtonElement[];
}

async function clickText(scope: ParentNode, name: string) {
  await act(async () => {
    buttonByText(scope, name).click();
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function rowByText(scope: ParentNode, needle: string): HTMLTableRowElement {
  const found = Array.from(scope.querySelectorAll('tbody tr')).find((el) => el.textContent?.includes(needle));
  if (!found) throw new Error(`找不到行：${needle}`);
  return found as HTMLTableRowElement;
}

function cellTexts(row: HTMLTableRowElement): string[] {
  return Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent?.trim() ?? '');
}

async function openSelect(ariaLabel: string) {
  const trigger = document.querySelector(`button[aria-label="${ariaLabel}"]`) as HTMLButtonElement | null;
  if (!trigger) throw new Error(`找不到下拉：${ariaLabel}`);
  await act(async () => {
    trigger.click();
  });
}

function optionLabels(): string[] {
  return Array.from(document.querySelectorAll('[role="option"]')).map((el) => el.textContent?.trim() ?? '');
}

async function clickOption(label: string) {
  const option = Array.from(document.querySelectorAll('[role="option"]')).find(
    (el) => el.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
  if (!option) throw new Error(`找不到选项：${label}`);
  await act(async () => {
    option.click();
  });
}

function Harness({
  active = true,
  profileReady = true,
  companyId = 'company-a',
  canManagePayout = true,
  onNotice,
}: {
  active?: boolean;
  profileReady?: boolean;
  companyId?: string;
  canManagePayout?: boolean;
  onNotice?: (message: string) => void;
}) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }));
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const resetRef = useRef<() => void>(() => undefined);
  return (
    <QueryClientProvider client={client}>
      <PayoutsTabRoot
        active={active}
        companyId={companyId}
        profileReady={profileReady}
        canManagePayout={canManagePayout}
        stores={[{ id: 'store-a', storeName: '测试-勿用 门店A' }]}
        operators={[{ id: 'operator-a', displayName: '测试-勿用 操作员甲' }]}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPage(1);
        }}
        onResetFilters={() => {
          resetRef.current();
          setPage(1);
        }}
        onRegisterReset={(reset) => {
          resetRef.current = reset;
        }}
        onOpenImport={() => undefined}
        onOpenPayout={() => undefined}
        onNotice={(message) => {
          setNotice(message);
          onNotice?.(message);
        }}
        onError={(message) => setError(message ?? '')}
      >
        <div data-probe="payout-subtabs">
          <PayoutsTabSubTabs />
        </div>
        <PayoutsTabToolbar />
        <PayoutsTabPanel />
        <output data-probe="notice">{notice}</output>
        <output data-probe="error">{error}</output>
      </PayoutsTabRoot>
    </QueryClientProvider>
  );
}

describe('代付管理两个 tab', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    rows = [];
    summary = ZERO_SUMMARY;
    apiRequest.mockReset();
    apiDownloadFile.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.startsWith('/api/v1/finance/payouts/summary')) return { data: summary };
      if (url.startsWith('/api/v1/finance/payouts')) return { data: rows };
      return { data: [] };
    });
    apiDownloadFile.mockResolvedValue('代付清分报表_2026-11-28.xlsx');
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
    vi.restoreAllMocks();
  });

  async function mount(node: React.ReactElement) {
    await act(async () => {
      root.render(node);
    });
    await settle();
  }

  it('账单批量代付默认 tab、17 列表头、筛选、按钮、零汇总与请求路径精确', async () => {
    await mount(<Harness />);
    const subTabGroup = host.querySelector('[data-probe="payout-subtabs"]');
    expect(Array.from(subTabGroup?.querySelectorAll('button') ?? []).map((el) => el.textContent?.trim())).toEqual([
      '账单批量代付',
      '文件批量代付',
    ]);
    expect(buttonByText(host, '账单批量代付').className.includes('font-semibold')).toBe(true);
    expect(buttonByText(host, '文件批量代付').className.includes('font-semibold')).toBe(false);

    const text = host.textContent ?? '';
    for (const label of ['店面：', '物业地址：', '转款姓名：', '银行名称：', '搜索', '更多']) {
      expect(text.includes(label)).toBe(true);
    }
    expect(host.querySelector('input[placeholder="物业地址"]')).not.toBeNull();
    expect(host.querySelector('input[placeholder="转款姓名"]')).not.toBeNull();
    expect(host.querySelector('input[placeholder="银行名称"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="代付店面筛选"]')?.textContent?.trim()).toBe('全部');

    expect(buttonsByText(host, '导出报表')).toHaveLength(1);
    expect(buttonsByText(host, '批量下载(保存为1份)')).toHaveLength(1);
    expect(buttonsByText(host, '批量下载(自定义勾选)')).toHaveLength(1);
    expect(buttonsByText(host, '批量代付导入')).toHaveLength(0);
    expect(buttonsByText(host, '导入记录')).toHaveLength(0);
    expect(buttonsByText(host, '发起代付出款单')).toHaveLength(0);

    expect(Array.from(host.querySelectorAll('thead th')).map((th) => th.textContent?.trim())).toEqual([
      '店面',
      '物业地址',
      '收款人户名',
      '银行卡号',
      '银行名称',
      '代付金额',
      '收款方承担服务费',
      '应付金额',
      '服务费',
      '实付金额',
      '卡类型',
      '商户号',
      '操作人',
      '操作日期',
      '操作日期',
      '支付状态',
      '操作',
    ]);
    expect(Array.from(host.querySelectorAll('thead th')).filter((th) => th.textContent?.trim() === '操作日期')).toHaveLength(2);
    // 6.1 原文不含 6.2 的「支付时间」「批次号」；「店面」必须保留，第 14/15 列仍是两个「操作日期」。
    const billHeaders = Array.from(host.querySelectorAll('thead th')).map((th) => th.textContent?.trim());
    expect(billHeaders).toHaveLength(17);
    expect(billHeaders[13]).toBe('操作日期');
    expect(billHeaders[14]).toBe('操作日期');
    expect(billHeaders[0]).toBe('店面');
    expect(host.textContent?.includes('暂无匹配的代付流水记录')).toBe(true);
    expect(host.querySelector('[data-probe="payout-summary"]')?.textContent?.trim()).toBe(
      '总笔数：0笔 | 总账单：0.00元 | 总应付：0.00元(扣服务费0.00元) | 总实付：0.00元(含服务费0.00元) 【注：此处只统计成功的订单】',
    );
    expect(host.textContent?.includes('当前显示 0 到 0 条数据，共 0 条数据')).toBe(true);
    expect(payoutPaths()).toEqual([
      '/api/v1/finance/payouts?pageSize=100',
      '/api/v1/finance/payouts/summary?successOnly=true',
    ]);
  });

  it('无代付权限时不渲染按钮、不请求列表和汇总；不在代付 tab 或无档案时也不请求', async () => {
    await mount(<Harness canManagePayout={false} />);
    expect(host.textContent?.includes('账单批量代付')).toBe(true);
    expect(host.textContent?.includes('暂无匹配的代付流水记录')).toBe(true);
    expect(buttonsByText(host, '导出报表')).toHaveLength(0);
    expect(buttonsByText(host, '批量下载(保存为1份)')).toHaveLength(0);
    expect(buttonsByText(host, '批量下载(自定义勾选)')).toHaveLength(0);
    expect(payoutPaths()).toEqual([]);

    await mount(<Harness active={false} />);
    expect(host.querySelector('thead')).toBeNull();
    expect(payoutPaths()).toEqual([]);

    await mount(<Harness profileReady={false} />);
    expect(payoutPaths()).toEqual([]);

    await mount(<Harness companyId="company-a" />);
    await mount(<Harness companyId="company-b" />);
    expect(payoutPaths()).toEqual([
      '/api/v1/finance/payouts?pageSize=100',
      '/api/v1/finance/payouts/summary?successOnly=true',
      '/api/v1/finance/payouts?pageSize=100',
      '/api/v1/finance/payouts/summary?successOnly=true',
    ]);
  });

  it('更多展开字段、卡类型/操作人/支付状态选项原文，并可按状态筛选', async () => {
    rows = [successRow(), failedRow()];
    summary = SUCCESS_SUMMARY;
    await mount(<Harness />);
    await clickText(host, '更多');
    expect(host.textContent?.includes('房东姓名：')).toBe(true);
    expect(host.textContent?.includes('银行卡号：')).toBe(true);
    expect(host.textContent?.includes('卡类型：')).toBe(true);
    expect(host.textContent?.includes('操作人：')).toBe(true);
    expect(host.textContent?.includes('支付状态：')).toBe(true);
    expect(host.textContent?.includes('批次号：')).toBe(true);
    expect(host.textContent?.includes('操作日期：')).toBe(true);
    expect(host.textContent?.includes('商户号：')).toBe(true);
    expect(buttonByText(host, '收起')).toBeInstanceOf(HTMLButtonElement);

    await openSelect('卡类型筛选');
    expect(optionLabels()).toEqual(['请选择', '对私', '对公']);
    await clickOption('请选择');

    await openSelect('操作人筛选');
    expect(optionLabels()).toEqual(['请选择', '测试-勿用 操作员甲']);
    await clickOption('请选择');

    await openSelect('支付状态筛选');
    expect(optionLabels()).toEqual(['请选择', '未下单', '已下单,未确认', '待通知', '成功', '失败']);
    await clickOption('成功');

    expect(rowByText(host, '测试-勿用 张三')).toBeInstanceOf(HTMLTableRowElement);
    expect(Array.from(host.querySelectorAll('tbody tr')).some((row) => row.textContent?.includes('测试-勿用 李四'))).toBe(false);
    expect(host.textContent?.includes('当前显示 1 到 1 条数据，共 1 条数据')).toBe(true);
  });

  it('成功/失败行操作精确，实付=应付+服务费，底栏只展示成功汇总', async () => {
    rows = [successRow(), failedRow()];
    summary = SUCCESS_SUMMARY;
    await mount(<Harness />);

    const successCells = cellTexts(rowByText(host, '测试-勿用 张三'));
    expect(successCells).toHaveLength(17);
    expect(successCells[0]).toBe('测试-勿用 门店A');
    expect(successCells[1]).toBe('测试-勿用 小区A 1-101');
    expect(successCells[2]).toBe('测试-勿用 张三');
    expect(successCells[3]).toBe('6222****0001');
    expect(successCells[4]).toBe('测试银行');
    expect(successCells[5]).toBe('1000.00元');
    expect(successCells[6]).toBe('--');
    expect(successCells[7]).toBe('1000.00元');
    expect(successCells[8]).toBe('5.00元');
    expect(successCells[9]).toBe('1005.00元');
    expect(successCells[10]).toBe('对私');
    expect(successCells[11]).toBe('MCH-TEST-1');
    expect(successCells[12]).toBe('测试-勿用 操作员甲');
    expect(successCells[13]).toBe('2026-11-27 16:10');
    expect(successCells[14]).toBe('2026-11-28 17:15');
    expect(successCells[15]).toBe('成功');
    expect(successCells[16]).toBe('查看|刷新|下载确认单|查看银行回单');
    expect(Number(successCells[9].replace('元', ''))).toBe(
      Number(successCells[7].replace('元', '')) + Number(successCells[8].replace('元', '')),
    );

    expect(Array.from(rowByText(host, '测试-勿用 张三').querySelectorAll('button')).map((el) => el.textContent?.trim())).toEqual([
      '查看',
      '刷新',
      '下载确认单',
      '查看银行回单',
    ]);
    expect(Array.from(rowByText(host, '测试-勿用 李四').querySelectorAll('button')).map((el) => el.textContent?.trim())).toEqual([
      '查看',
      '刷新',
    ]);

    expect(host.querySelector('[data-probe="payout-summary"]')?.textContent?.trim()).toBe(
      '总笔数：1笔 | 总账单：1000.00元 | 总应付：1000.00元(扣服务费0.00元) | 总实付：1005.00元(含服务费5.00元) 【注：此处只统计成功的订单】',
    );
    expect(host.textContent?.includes('总笔数：2笔')).toBe(false);
    expect(host.textContent?.includes('当前显示 1 到 2 条数据，共 2 条数据')).toBe(true);

    await clickText(rowByText(host, '测试-勿用 张三'), '查看');
    const dialog = host.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    const dialogText = dialog.textContent ?? '';
    for (const field of ['订单详情', '订单号：', 'PO-SUCCESS', '实付金额：', '1005.00元', '支付成功', '订单信息', '物业地址', '测试-勿用 小区A 1-101', '转款姓名', '银行卡号', '6222****0001', '卡类型', '实付金额', '应付1000.00元，服务费5.00元', '支付时间', '操作人', '验证手机号', '流水号', 'FLOW-0001', '代付说明']) {
      expect(dialogText.includes(field)).toBe(true);
    }
    await clickText(dialog, '关闭');
    expect(host.querySelector('[role="dialog"]')).toBeNull();

    await clickText(rowByText(host, '测试-勿用 张三'), '刷新');
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toBe('PO-SUCCESS 刷新结果待采集，未调用银行或渠道');
  });

  it('同一笔凌晨代付按上海创建日筛选，不按到账日筛选', async () => {
    const order = successRow({ createdAt: '2026-12-05 01:00', actualPaidAt: '2026-12-06 01:12' });
    rows = [order];
    await mount(<Harness />);
    await clickText(host, '更多');
    for (const day of ['2026-12-05', '2026-12-04']) {
      await act(async () => {
        for (const label of ['操作日期开始', '操作日期结束']) {
          setInputValue(host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!, day);
        }
      });
      if (day === '2026-12-04') {
        expect(host.textContent).toContain('暂无匹配的代付流水记录');
      } else {
        const row = rowByText(host, order.payeeName);
        expect(cellTexts(row).slice(13, 15)).toEqual(['2026-12-05 01:00', '2026-12-06 01:12']);
        await clickText(row, '查看');
        const dialog = host.querySelector('[role="dialog"]')!;
        expect(dialog.textContent).toContain(order.orderNo);
        expect(dialog.textContent).toContain('支付时间2026-12-06 01:12');
        expect(dialog.textContent).toContain('测试-勿用 操作员甲【2026-12-05 01:00】');
        await clickText(dialog, '关闭');
      }
    }
  });

  it('文件批量代付：17 列、筛选、五个按钮、空底栏和导入只提示不落库', async () => {
    await mount(<Harness />);
    await clickText(host, '文件批量代付');

    expect(host.textContent?.includes('店面：')).toBe(false);
    for (const label of ['物业地址：', '转款姓名：', '银行名称：', '银行卡号：', '搜索', '更多']) {
      expect(host.textContent?.includes(label)).toBe(true);
    }
    expect(Array.from(host.querySelectorAll('thead th')).map((th) => th.textContent?.trim())).toEqual([
      '物业地址',
      '收款人户名',
      '银行卡号',
      '银行名称',
      '代付金额',
      '收款方承担服务费',
      '应付金额',
      '服务费',
      '实付金额',
      '支付时间',
      '卡类型',
      '操作人',
      '批次号',
      '商户号',
      '操作日期',
      '支付状态',
      '操作',
    ]);
    expect(Array.from(host.querySelectorAll('thead th')).filter((th) => th.textContent?.trim() === '操作日期')).toHaveLength(1);
    expect(buttonsByText(host, '批量代付导入')).toHaveLength(1);
    expect(buttonsByText(host, '导出报表')).toHaveLength(1);
    expect(buttonsByText(host, '导入记录')).toHaveLength(1);
    expect(buttonsByText(host, '批量下载(保存为1份)')).toHaveLength(1);
    expect(buttonsByText(host, '批量下载(自定义勾选)')).toHaveLength(1);
    expect(host.textContent?.includes('暂无文件批量代付数据')).toBe(true);
    expect(host.querySelector('[data-probe="payout-summary"]')?.textContent?.trim()).toBe(
      '总笔数：笔 | 总账单：元 | 总应付：元(扣服务费元) | 总实付：元(含服务费元) 【注：此处只统计成功的订单】',
    );
    expect(host.textContent?.includes('当前显示 0 到 0 条数据，共 0 条数据')).toBe(true);

    await clickText(host, '更多');
    for (const label of ['卡类型：', '操作人：', '支付状态：', '批次号：', '操作日期：', '商户号：']) {
      expect(host.textContent?.includes(label)).toBe(true);
    }
    expect(host.textContent?.includes('房东姓名：')).toBe(false);
    expect(host.textContent?.includes('店面：')).toBe(false);

    await clickText(host, '批量代付导入');
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toBe(
      '文件批量代付导入待采集，本系统暂未接入上传与落库',
    );
    expect(apiRequest.mock.calls.some((call) => String(call[0]).includes('/payouts/import'))).toBe(false);
    expect(host.querySelector('input[type="file"]')).toBeNull();

    await clickText(host, '导入记录');
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toBe('文件批量代付导入记录待采集');

    await clickText(host, '导出报表');
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toBe('文件批量代付导出待采集，未生成下载文件');
    expect(apiDownloadFile).not.toHaveBeenCalled();

    await clickText(host, '批量下载(保存为1份)');
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toBe('批量下载(保存为1份)待采集，未生成下载文件');
  });

  it('筛选在本地、店面走服务端、重置清空筛选并保留当前子 tab', async () => {
    rows = [successRow(), failedRow()];
    summary = SUCCESS_SUMMARY;
    await mount(<Harness />);
    expect(rowByText(host, '测试-勿用 张三')).toBeInstanceOf(HTMLTableRowElement);
    expect(rowByText(host, '测试-勿用 李四')).toBeInstanceOf(HTMLTableRowElement);

    const transfer = host.querySelector('input[placeholder="转款姓名"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(transfer, '张三');
    });
    expect(rowByText(host, '测试-勿用 张三')).toBeInstanceOf(HTMLTableRowElement);
    expect(Array.from(host.querySelectorAll('tbody tr')).some((row) => row.textContent?.includes('测试-勿用 李四'))).toBe(false);
    await act(async () => {
      setInputValue(transfer, '');
    });

    await openSelect('代付店面筛选');
    await clickOption('测试-勿用 门店A');
    await settle();
    expect(payoutPaths().includes('/api/v1/finance/payouts?pageSize=100&storeId=store-a')).toBe(true);
    expect(payoutPaths().includes('/api/v1/finance/payouts/summary?successOnly=true&storeId=store-a')).toBe(true);

    await clickText(host, '文件批量代付');
    expect(buttonByText(host, '文件批量代付').className.includes('font-semibold')).toBe(true);
    expect((host.querySelector('input[placeholder="转款姓名"]') as HTMLInputElement).value).toBe('');
    await clickText(host, '重置');
    expect((host.querySelector('input[placeholder="转款姓名"]') as HTMLInputElement).value).toBe('');
    expect(buttonByText(host, '文件批量代付').className.includes('font-semibold')).toBe(true);

    await clickText(host, '账单批量代付');
    expect(buttonByText(host, '账单批量代付').className.includes('font-semibold')).toBe(true);
    expect(document.querySelector('button[aria-label="代付店面筛选"]')?.textContent?.trim()).toBe('全部');
    expect((host.querySelector('input[placeholder="转款姓名"]') as HTMLInputElement).value).toBe('');
    expect(Array.from(host.querySelectorAll('thead th')).map((th) => th.textContent?.trim())).toHaveLength(17);
  });

  it('导出报表沿用真实导出入口，失败时提示导出失败', async () => {
    await mount(<Harness />);
    await openSelect('代付店面筛选');
    await clickOption('测试-勿用 门店A');
    const spy = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-11-28T00:00:00.000Z');
    await clickText(host, '导出报表');
    await settle();
    expect(apiDownloadFile).toHaveBeenCalledWith(
      '/api/v1/finance/payouts/export?storeId=store-a',
      '代付清分报表_2026-11-28.xlsx',
    );
    expect(host.querySelector('[data-probe="notice"]')?.textContent).toBe('已导出代付报表 Excel：代付清分报表_2026-11-28.xlsx');
    spy.mockRestore();

    apiDownloadFile.mockRejectedValueOnce(new Error(''));
    await clickText(host, '导出报表');
    await settle();
    expect(host.querySelector('[data-probe="error"]')?.textContent).toBe('导出 Excel 失败');
  });
});

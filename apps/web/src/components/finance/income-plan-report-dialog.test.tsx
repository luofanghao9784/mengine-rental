// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAYABLE_PLAN_KIND_CODES, RECEIVABLE_PLAN_KIND_CODES } from '@/lib/income-plan-ui-constants';
import { IncomePlanReportDialog } from './income-plan-report-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
}));

vi.mock('@/lib/work-stores', () => ({
  useWorkStores: () => ({
    data: [{ id: 'store-a', storeName: '测试-勿用 门店A' }],
  }),
}));

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

async function clickText(scope: ParentNode, name: string) {
  await act(async () => {
    buttonByText(scope, name).click();
  });
}

function comboByAria(scope: ParentNode, label: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button[role="combobox"]')).find(
    (el) => el.getAttribute('aria-label') === label,
  );
  if (!(found instanceof HTMLButtonElement)) throw new Error(`找不到下拉框：${label}`);
  return found;
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function bottomLine(host: ParentNode): string {
  const text = Array.from(host.querySelectorAll('div'))
    .map((el) => el.textContent?.trim())
    .find((value) =>
      value?.startsWith('应收总额：') ||
      value?.startsWith('应付总额：'),
    );
  return text ?? '';
}

describe('IncomePlanReportDialog 收支计划统计报表', () => {
  let host: HTMLDivElement;
  let root: Root;
  let onClose: ReturnType<typeof vi.fn>;
  let onNotice: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      const url = new URL(String(path), 'http://localhost');
      const hasHousing = url.searchParams.get('hasHousing');
      const direction = url.searchParams.get('planDirection');
      if (hasHousing === 'true' && direction === 'RECEIVABLE') {
        return { data: { summary: { totalAmount: '1200.00', completedAmount: '300.50' } } };
      }
      if (hasHousing === 'true' && direction === 'PAYABLE') {
        return { data: { summary: { totalAmount: '800.00', completedAmount: '200.00' } } };
      }
      return { data: { summary: { totalAmount: '0.00', completedAmount: '0.00' } } };
    });
    onClose = vi.fn();
    onNotice = vi.fn();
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

  async function mount() {
    function Harness() {
      const [client] = useState(
        () =>
          new QueryClient({
            defaultOptions: { queries: { retry: false } },
          }),
      );
      return (
        <QueryClientProvider client={client}>
          <IncomePlanReportDialog open onClose={onClose} onNotice={onNotice} />
        </QueryClientProvider>
      );
    }
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
  }

  it('四个子 tab 原文与原顺序，默认有关·应收', async () => {
    await mount();
    const labels = [
      '与房源有关的应收计划报表',
      '与房源有关的应支计划报表',
      '与房源无关的应收计划报表',
      '与房源无关的应支计划报表',
    ];
    for (const label of labels) {
      expect(buttonByText(host, label).textContent).toBe(label);
    }
    expect(buttonByText(host, labels[0]).className.includes('font-semibold')).toBe(true);
    expect(bottomLine(host)).toBe('应收总额：1200元 | 实收总额：300.5元');
  });

  it('有关·应收与有关·应支筛选字段按 5.4 铺开，底栏显示实际合计', async () => {
    await mount();
    const text = host.textContent ?? '';
    for (const field of ['统计方式', '统计月份', '店面', '分组', '收款状态', '业务类型', '区域', '物业地址', '时间段(至)', '门牌号', '导出报表']) {
      expect(text.includes(field)).toBe(true);
    }
    expect(text.includes('表格列名')).toBe(true);
    expect(host.querySelector('thead')).toBeNull();

    await clickText(host, '与房源有关的应支计划报表');
    await settle();
    expect(host.textContent?.includes('付款状态')).toBe(true);
    expect(bottomLine(host)).toBe('应付总额：800元 | 实付总额：200元');
    expect(apiRequest).toHaveBeenCalledWith(
      expect.stringContaining('planDirection=PAYABLE'),
    );
  });

  it('无关·应收与无关·应支显示款项种类、原因与 0 元底栏', async () => {
    await mount();
    await clickText(host, '与房源无关的应收计划报表');
    await settle();
    let text = host.textContent ?? '';
    expect(text.includes('收款状态')).toBe(true);
    expect(text.includes('款项种类')).toBe(true);
    expect(text.includes('款项原因')).toBe(true);
    expect(text.includes('业务类型')).toBe(false);
    expect(text.includes('门牌号')).toBe(false);
    expect(bottomLine(host)).toBe('应收总额：0元 | 实收总额：0元');

    await act(async () => {
      comboByAria(host, '款项种类').click();
    });
    const kindOptions = Array.from(document.querySelectorAll('button[role="option"]')).map(
      (el) => el.textContent?.trim() ?? '',
    );
    expect(kindOptions).toEqual(['请选择', ...RECEIVABLE_PLAN_KIND_CODES]);
    await act(async () => {
      comboByAria(host, '款项种类').click();
    });

    await clickText(host, '与房源无关的应支计划报表');
    await settle();
    text = host.textContent ?? '';
    expect(text.includes('付款状态')).toBe(true);
    expect(bottomLine(host)).toBe('应付总额：0元 | 实付总额：0元');
    await act(async () => {
      comboByAria(host, '款项种类').click();
    });
    const payableKindOptions = Array.from(document.querySelectorAll('button[role="option"]')).map(
      (el) => el.textContent?.trim() ?? '',
    );
    expect(payableKindOptions).toEqual(['请选择', ...PAYABLE_PLAN_KIND_CODES]);
  });

  it('导出报表只给出入口提示，不假装已导出文件', async () => {
    await mount();
    await clickText(host, '导出报表');
    expect(onNotice).toHaveBeenCalledWith('收支计划统计报表导出待采集');
  });
});

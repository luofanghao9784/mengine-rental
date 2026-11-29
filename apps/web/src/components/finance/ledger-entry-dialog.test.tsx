// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LedgerEntryDialog } from './ledger-entry-dialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile: vi.fn(),
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({
    profile: { companyId: 'company-a', memberId: 'member-a', workContext: { currentWorkStoreId: 'store-a' } },
    loading: false,
    hasPermission: () => true,
  }),
}));

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function buttonsByText(scope: ParentNode, name: string): HTMLButtonElement[] {
  return Array.from(scope.querySelectorAll('button')).filter((el) => el.textContent?.trim() === name) as HTMLButtonElement[];
}

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = buttonsByText(scope, name)[0];
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found;
}

function selectByLabel(scope: ParentNode, label: string): HTMLSelectElement {
  const found = scope.querySelector(`select[aria-label="${label}"]`);
  if (!(found instanceof HTMLSelectElement)) throw new Error(`找不到下拉：${label}`);
  return found;
}

function headers(scope: ParentNode): string[] {
  return Array.from(scope.querySelectorAll('thead th')).map((th) => (th.textContent ?? '').trim());
}

function optionTexts(select: HTMLSelectElement): string[] {
  return Array.from(select.options).map((option) => (option.textContent ?? '').trim());
}

function textIncludes(scope: ParentNode, fragment: string): boolean {
  return (scope.textContent ?? '').includes(fragment);
}

function Harness() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      <LedgerEntryDialog open defaultStoreId="store-a" onClose={() => {}} />
    </QueryClientProvider>
  );
}

describe('D22 财务页头「记账」弹窗', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value: () => undefined },
      close: { configurable: true, value: () => undefined },
    });
    apiRequest.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/v1/finance/fee-subjects') {
        return { data: [{ id: 'subject-a', groupCode: 'RENT', subjectCode: 'rent', subjectName: '房租' }] };
      }
      if (path === '/api/v1/auth/work-context/stores') {
        return { data: [{ id: 'store-a', storeName: '测试-勿用 门店A' }] };
      }
      return { data: {} };
    });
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

  async function mount() {
    await act(async () => {
      root.render(<Harness />);
    });
    await settle();
  }

  function dialog(): HTMLElement {
    const el = document.querySelector('dialog');
    if (!(el instanceof HTMLElement)) throw new Error('未打开记账弹窗');
    return el;
  }

  it('标题与已收付默认态、无应收种类控件、三个保存按钮', async () => {
    await mount();
    const el = dialog();
    expect(el.querySelector('h2')?.textContent).toBe('记账');
    expect(textIncludes(el, '应收种类')).toBe(false);
    expect(buttonByText(el, '取消')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(el, '保存（不生成流水）')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(el, '保存（生成流水）')).toBeInstanceOf(HTMLButtonElement);
    expect((el.querySelector('select[value="SETTLED"]') as HTMLSelectElement | null)?.value ?? 'SETTLED').toBe('SETTLED');
    expect(buttonByText(el, '整租').getAttribute('aria-pressed')).toBe('true');
    expect(buttonsByText(el, '其他')[1]?.getAttribute('aria-pressed')).toBe('true');
  });

  it('线上收款 2712.80 的 3‰ 预览精确到分：服务费 8.14、流水实收 2704.66', async () => {
    await mount();
    const el = dialog();
    const inputs = el.querySelectorAll<HTMLInputElement>('input[aria-label="应收付金额"]');
    const reals = el.querySelectorAll<HTMLInputElement>('input[aria-label="实收付金额"]');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(inputs[0], '2712.80');
      inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      setter?.call(reals[0], '2712.80');
      reals[0].dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
    expect(
      textIncludes(el, '线上收款按 3‰ 预扣「信息技术服务费（商户）」 ¥8.14，流水实收付金额 ¥2704.66'),
    ).toBe(true);
  });

  it('未收付模式只保留缩短字段：明细表去掉种类/原因与实收付金额，按钮只剩取消/保存', async () => {
    await mount();
    const el = dialog();
    const settleSelect = Array.from(el.querySelectorAll('select')).find((select) =>
      Array.from(select.options).some((option) => option.value === 'UNSETTLED'),
    );
    if (!settleSelect) throw new Error('找不到是否收付');
    await act(async () => {
      settleSelect.value = 'UNSETTLED';
      settleSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();

    expect(headers(el)).toEqual(['收支类型', '明细', '应收付金额', '操作']);
    expect(textIncludes(el, '种类/原因')).toBe(false);
    expect(textIncludes(el, '实收付金额')).toBe(false);
    expect(textIncludes(el, '入账日期')).toBe(false);
    expect(textIncludes(el, '剩余待收付金额')).toBe(false);
    expect(textIncludes(el, '交易方式')).toBe(false);
    expect(textIncludes(el, '最多上传30张')).toBe(false);
    expect(textIncludes(el, '备注')).toBe(true);
    expect(Array.from(el.querySelectorAll('footer button')).map((button) => button.textContent?.trim())).toEqual([
      '取消',
      '保存',
    ]);
  });

  it('图片区原文为最多 30 张、png/jpg/GIF、每张不超过 5M', async () => {
    await mount();
    const el = dialog();
    const input = el.querySelector('input[type="file"]');
    expect(input?.getAttribute('data-max-count')).toBe('30');
    expect(input?.getAttribute('data-max-bytes')).toBe(String(5 * 1024 * 1024));
    expect(textIncludes(el, '最多上传30张，支持png、jpg、GIF格式，每张不超过5M')).toBe(true);
    expect(textIncludes(el, '最多上传5张')).toBe(false);
  });

  it('种类/原因支模式按 5.1 订正：其他类支出无残留采购子项，分公司/股东/普租子项正确', async () => {
    await mount();
    const el = dialog();
    const direction = selectByLabel(el, '收支类型');
    await act(async () => {
      direction.value = 'PAYABLE';
      direction.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    const reason = selectByLabel(el, '种类/原因');
    const labels = optionTexts(reason);
    expect(labels.includes('还款给分公司')).toBe(true);
    expect(labels.includes('借款给分公司')).toBe(true);
    expect(labels.includes('股东分红')).toBe(true);
    expect(labels.includes('普租抵扣定金')).toBe(true);
    const groups = Array.from(reason.querySelectorAll('optgroup'));
    const otherExpense = groups.find((group) => group.getAttribute('label') === '其他类支出');
    expect(otherExpense?.getAttribute('label')).toBe('其他类支出');
    expect(Array.from(otherExpense!.querySelectorAll('option'))).toEqual([]);
    for (const group of groups.filter((item) => item.getAttribute('label') !== '采购类支出')) {
      const groupLabels = Array.from(group.querySelectorAll('option')).map((option) => option.textContent?.trim());
      expect(groupLabels.includes('办公用品采购')).toBe(false);
      expect(groupLabels.includes('维修用品采购')).toBe(false);
      expect(groupLabels.includes('家具电器采购')).toBe(false);
    }
  });

  it('收/支切换清空明细与种类/原因，明细首项在收入种类/支出种类间切换', async () => {
    await mount();
    const el = dialog();
    const detail = selectByLabel(el, '明细');
    expect(detail.options[0]?.textContent?.trim()).toBe('收入种类');
    await act(async () => {
      detail.value = '物业费';
      detail.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const reason = selectByLabel(el, '种类/原因');
    await act(async () => {
      reason.value = '房租或押金类收入/租客交房租';
      reason.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const direction = selectByLabel(el, '收支类型');
    await act(async () => {
      direction.value = 'PAYABLE';
      direction.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(selectByLabel(el, '明细').value).toBe('');
    expect(selectByLabel(el, '种类/原因').value).toBe('');
    expect(selectByLabel(el, '明细').options[0]?.textContent?.trim()).toBe('支出种类');
  });

  it('交易人类型联动：租客/房东缴费次数，员工账单周期无电话，店面下拉，其他手填+电话+账单周期', async () => {
    await mount();
    const el = dialog();
    await act(async () => {
      buttonByText(el, '租客').click();
    });
    expect(textIncludes(el, '缴费次数')).toBe(true);
    expect(textIncludes(el, '账单周期')).toBe(false);
    expect(textIncludes(el, '电话')).toBe(false);

    await act(async () => {
      buttonByText(el, '员工').click();
    });
    expect(textIncludes(el, '账单周期')).toBe(true);
    expect(textIncludes(el, '缴费次数')).toBe(false);
    expect(textIncludes(el, '电话')).toBe(false);

    await act(async () => {
      buttonByText(el, '店面').click();
    });
    const storeSelect = Array.from(el.querySelectorAll('select')).find((select) =>
      Array.from(select.options).some((option) => option.textContent?.trim() === '请选择'),
    );
    expect(storeSelect instanceof HTMLSelectElement).toBe(true);
    expect(textIncludes(el, '电话')).toBe(false);

    await act(async () => {
      buttonsByText(el, '其他')[1]!.click();
    });
    expect(textIncludes(el, '电话')).toBe(true);
    expect(textIncludes(el, '账单周期')).toBe(true);
  });
});

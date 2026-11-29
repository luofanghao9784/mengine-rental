// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContractRenewModal,
  nextRenewStartDate,
  previousRenewContractEnd,
  shouldShowEarlyRenewConfirm,
} from '@/components/contracts/contract-renew-modal';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 全房通原文（spec:531），不引用被测常量，改文案会让用例变红。
const EARLY_RENEW_CONFIRM_LITERAL =
  '当前时间距离原签合同到期时间超过 2 个月,是否继续续约? 续约后的合同开始时间将是 ';

const apiRequest = vi.hoisted(() => vi.fn().mockResolvedValue({ data: [] }));

vi.mock('@/lib/api', () => ({ apiRequest }));

const BASE = {
  id: 'cid',
  contractNo: 'HT-测试-勿用',
  contractStart: '2026-11-27',
  contractEnd: '2028-06-30',
  rentPrice: '500.00',
  depositMoney: '600.00',
  version: 2,
  counterpartyNameSnapshot: '测试-勿用 张三',
  housingId: 'hid',
  roomId: 'rid',
  businessType: 'WHOLE' as const,
};

describe('租客续约弹窗 QFT', () => {
  let host: HTMLDivElement;
  let root: Root;

  async function flush() {
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  }

  function inputByLabel(scope: ParentNode, label: string): HTMLInputElement {
    const labelEl = Array.from(scope.querySelectorAll('label')).find((el) => el.textContent?.trim() === label);
    const input = labelEl?.parentElement?.querySelector('input');
    if (!(input instanceof HTMLInputElement)) throw new Error(`找不到输入框：${label}`);
    return input;
  }

  function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
    const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.replace(/\s+/g, '') === name);
    if (!found) throw new Error(`找不到按钮：${name}`);
    return found as HTMLButtonElement;
  }

  const PREVIEW_RESPONSE = {
    totalStages: 1,
    billsToGenerateCount: 1,
    totalAmount: '1500.00',
    totalRentAmount: '1500.00',
    depositAmount: '0.00',
    earnestDeduction: '0.00',
    couponDeduction: '0.00',
    otherFeesTotal: '0.00',
    stages: [
      {
        payCount: 1,
        startDate: '2027-02-27',
        endDate: '2028-02-26',
        dueDate: '2027-02-27',
        freeRentDays: 0,
        willGenerateBill: true,
        grossRentAmount: '1500.00',
        netRentAmount: '1500.00',
        depositAmount: '0.00',
        earnestDeducted: '0.00',
        couponDeducted: '0.00',
        otherFeesAmount: '0.00',
        otherFeeItems: [],
        stageTotalAmount: '1500.00',
      },
    ],
  };

  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: vi.fn() });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: vi.fn() });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    apiRequest.mockReset();
    apiRequest.mockResolvedValue({ data: [] });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('先确认：到期日较远且今天较早时弹出原文案', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractRenewModal contract={BASE} onClose={() => undefined} onCompleted={() => undefined} todayIso="2025-01-01" />
        </QueryClientProvider>,
      );
    });
    const confirmParagraph = Array.from(host.querySelectorAll('p')).find((p) =>
      p.textContent?.includes('是否继续续约'),
    );
    expect(confirmParagraph?.textContent).toBe(
      `${EARLY_RENEW_CONFIRM_LITERAL}${nextRenewStartDate(BASE.contractEnd)} 开始!`,
    );
  });

  it('先确认：距到期不足两月时不弹', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractRenewModal
            contract={{ ...BASE, contractEnd: '2025-03-01' }}
            onClose={() => undefined}
            onCompleted={() => undefined}
            todayIso="2025-01-01"
          />
        </QueryClientProvider>,
      );
    });
    expect(shouldShowEarlyRenewConfirm('2025-03-01', '2025-01-01')).toBe(false);
    expect(
      Array.from(host.querySelectorAll('p')).filter((p) => p.textContent?.includes('是否继续续约')),
    ).toHaveLength(0);
  });

  it('标题与区块文案为「租客续约」「租客信息」', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractRenewModal
            contract={{ ...BASE, contractEnd: '2025-02-01' }}
            onClose={() => undefined}
            onCompleted={() => undefined}
            todayIso="2025-01-15"
          />
        </QueryClientProvider>,
      );
    });
    expect(host.querySelector('h2')?.textContent).toBe('租客续约');
    expect(host.querySelector('h4')?.textContent).toBe('租客信息');
    expect(host.querySelector<HTMLInputElement>('input[value="续约合同"]')?.value).toBe('续约合同');
    const previewButton = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === '核对账单');
    expect(previewButton?.textContent?.trim()).toBe('核对账单');
  });

  it('无金额权限时字段为 *** 且核对账单禁用', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractRenewModal
            contract={{ ...BASE, contractEnd: '2025-02-01', rentPrice: REDACTED_MONEY, depositMoney: REDACTED_MONEY }}
            onClose={() => undefined}
            onCompleted={() => undefined}
            todayIso="2025-01-15"
          />
        </QueryClientProvider>,
      );
    });
    const amounts = ['出房价格（元/月）*', '房屋押金（元）*'].map((label) =>
      Array.from(host.querySelectorAll('label')).find((el) => el.textContent === label)?.parentElement?.querySelector('input')?.value,
    );
    expect(amounts).toEqual(['***', '***']);
    const previewBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('核对账单'));
    expect(previewBtn?.hasAttribute('disabled')).toBe(true);
  });

  it('f contractEnd 打码时用 renewal-hint 的起始日，默认结束日与 2 年联动，试算请求体带该起始日', async () => {
    const previewBodies: unknown[] = [];
    apiRequest.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      const url = String(path);
      if (url.includes('renewal-hint')) {
        return {
          data: {
            creditRatingLabel: '-',
            creditReportConnected: false,
            moveInDate: null,
            renewalStartDate: '2027-02-27',
            totalRentPayments: 0,
            overdueCount: 0,
            maxOverdueDays: 0,
          },
        };
      }
      if (url.includes('contract-templates')) return { data: [] };
      if (url.includes('preview-bills')) {
        previewBodies.push(opts?.body);
        return { data: PREVIEW_RESPONSE };
      }
      return { data: {} };
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractRenewModal
            contract={{ ...BASE, contractStart: '***', contractEnd: '***' }}
            onClose={() => undefined}
            onCompleted={() => undefined}
            todayIso="2027-02-01"
          />
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(inputByLabel(host, '合同时间 · 起始日').value).toBe('2027-02-27');
    expect(inputByLabel(host, '结束日期 *').value).toBe('2028-02-26');
    await act(async () => {
      buttonByText(host, '2年').click();
    });
    expect(inputByLabel(host, '结束日期 *').value).toBe('2029-02-26');
    await act(async () => {
      buttonByText(host, '核对账单').click();
    });
    await flush();

    expect(previewBodies).toHaveLength(1);
    expect(previewBodies[0]).toMatchObject({ contractStart: '2027-02-27', contractEnd: '2029-02-26' });
  });

  it('g renewalStartDate 为 null 时起始日为空、核对账单禁用并提示，不发试算请求', async () => {
    let previewCalls = 0;
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.includes('renewal-hint')) {
        return {
          data: {
            creditRatingLabel: '-',
            creditReportConnected: false,
            moveInDate: null,
            renewalStartDate: null,
            totalRentPayments: 0,
            overdueCount: 0,
            maxOverdueDays: 0,
          },
        };
      }
      if (url.includes('contract-templates')) return { data: [] };
      if (url.includes('preview-bills')) {
        previewCalls += 1;
        return { data: PREVIEW_RESPONSE };
      }
      return { data: {} };
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractRenewModal
            contract={{ ...BASE, contractStart: '***', contractEnd: '***' }}
            onClose={() => undefined}
            onCompleted={() => undefined}
            todayIso="2027-02-01"
          />
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(inputByLabel(host, '合同时间 · 起始日').value).toBe('');
    expect(inputByLabel(host, '结束日期 *').value).toBe('');
    const preview = buttonByText(host, '核对账单');
    expect(preview.disabled).toBe(true);
    expect(host.textContent).toContain('无法获取原合同到期日，不能办理续约');
    await act(async () => {
      preview.click();
    });
    expect(previewCalls).toBe(0);
  });

  it('i contractEnd 打码时用 renewalStartDate 前一天判断早续约，确认框文案与起始日一致，点继续后不再出现', async () => {
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.includes('renewal-hint')) {
        return {
          data: {
            creditRatingLabel: '-',
            creditReportConnected: false,
            moveInDate: null,
            renewalStartDate: '2027-06-01',
            totalRentPayments: 0,
            overdueCount: 0,
            maxOverdueDays: 0,
          },
        };
      }
      if (url.includes('contract-templates')) return { data: [] };
      return { data: {} };
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractRenewModal
            contract={{ ...BASE, contractStart: '***', contractEnd: '***' }}
            onClose={() => undefined}
            onCompleted={() => undefined}
            todayIso="2026-11-29"
          />
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(shouldShowEarlyRenewConfirm(previousRenewContractEnd('2027-06-01'), '2026-11-29')).toBe(true);
    const confirmParagraph = Array.from(host.querySelectorAll('p')).find((p) =>
      p.textContent?.includes('是否继续续约'),
    );
    expect(confirmParagraph).toBeDefined();
    expect(confirmParagraph?.textContent).toContain('2027-06-01');
    expect(inputByLabel(host, '合同时间 · 起始日').value).toBe('2027-06-01');

    await act(async () => {
      buttonByText(host, '继续').click();
    });
    await flush();

    expect(
      Array.from(host.querySelectorAll('p')).filter((p) => p.textContent?.includes('是否继续续约')),
    ).toHaveLength(0);
    expect(inputByLabel(host, '合同时间 · 起始日').value).toBe('2027-06-01');

    await flush();
    expect(
      Array.from(host.querySelectorAll('p')).filter((p) => p.textContent?.includes('是否继续续约')),
    ).toHaveLength(0);
  });

  it('j contractEnd 打码且 renewalStartDate 为 null 时早续约确认框不出现', async () => {
    apiRequest.mockImplementation(async (path: string) => {
      const url = String(path);
      if (url.includes('renewal-hint')) {
        return {
          data: {
            creditRatingLabel: '-',
            creditReportConnected: false,
            moveInDate: null,
            renewalStartDate: null,
            totalRentPayments: 0,
            overdueCount: 0,
            maxOverdueDays: 0,
          },
        };
      }
      if (url.includes('contract-templates')) return { data: [] };
      return { data: {} };
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractRenewModal
            contract={{ ...BASE, contractStart: '***', contractEnd: '***' }}
            onClose={() => undefined}
            onCompleted={() => undefined}
            todayIso="2026-11-29"
          />
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(
      Array.from(host.querySelectorAll('p')).filter((p) => p.textContent?.includes('是否继续续约')),
    ).toHaveLength(0);
  });
});

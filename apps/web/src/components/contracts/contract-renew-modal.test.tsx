// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContractRenewModal,
  nextRenewStartDate,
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

  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: vi.fn() });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: vi.fn() });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    apiRequest.mockClear();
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
});

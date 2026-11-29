// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractExchangeModal } from '@/components/contracts/contract-exchange-modal';

vi.mock('@/lib/api', () => ({
  apiRequest: vi.fn(async () => ({ data: {} })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONTRACT = {
  id: 'c-1',
  contractNo: 'HT-测试-勿用-001',
  contractEnd: '2026-11-26',
  roomId: 'room-old',
  rentPrice: '1500.00',
  depositMoney: '1500.00',
  version: 3,
  counterpartyNameSnapshot: '测试-勿用 张三',
};

const ROOMS = [
  {
    id: 'room-a',
    housingId: 'h-a',
    businessType: 'WHOLE',
    houseCode: '测试-勿用-A',
    roomNumber: '101',
    pricingAmount: '1200.00',
  },
  {
    id: 'room-b',
    housingId: 'h-b',
    businessType: 'WHOLE',
    houseCode: '测试-勿用-B',
    roomNumber: '202',
    pricingAmount: '1600.00',
  },
];

function Harness({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function text(scope: ParentNode): string {
  return (scope.textContent ?? '').replace(/\s+/g, '');
}

describe('租客换房弹窗按第一轮已采字段校准', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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

  it('显示已采字段，换房原因限 500 字，结算金额不做自拟计算', async () => {
    await act(async () => {
      root.render(
        <Harness>
          <ContractExchangeModal
            contract={CONTRACT}
            companyId="company-a"
            vacantRooms={ROOMS}
            onClose={() => undefined}
            onCompleted={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();

    for (const label of [
      '使用说明',
      '回旧版租客换房',
      '选择新房间*',
      '原房间信息',
      '合同结束时间*',
      '退房时间*',
      '退房性质*',
      '退房结算合计',
      '应退还',
      '应扣除',
      '应扣能源费',
      '上次底数',
      '本次底数',
      '单价',
      '逾期费',
      '合计',
      '物业费',
      '交至',
      '合计欠费(月/天)',
      '交割信息',
      '换房原因',
      '退款账户',
      '备注',
      '关闭',
      '保存',
    ]) {
      expect(text(host)).toContain(label.replace(/\s+/g, ''));
    }

    const reason = Array.from(host.querySelectorAll('label')).find(
      (el) => el.textContent?.trim() === '换房原因',
    )?.parentElement?.querySelector('textarea');
    expect(reason).toBeInstanceOf(HTMLTextAreaElement);
    expect(reason?.getAttribute('maxLength')).toBe('500');
    expect(host.querySelector('[data-testid="exchange-settlement"]')?.textContent).toContain('待核');

    const nature = host.querySelector('[role="combobox"][aria-label="退房性质"]');
    expect(nature).toBeInstanceOf(HTMLButtonElement);
    expect(nature?.hasAttribute('disabled')).toBe(true);
    expect(nature?.textContent?.trim()).toBe('待采集');

    expect(host.querySelectorAll('[data-testid="exchange-energy-fees"] tbody tr')).toHaveLength(3);
    // 只展示已采字段；合计不做前端计算，也不写死金额。
    expect(host.querySelector('[data-testid="exchange-energy-fees"]')?.textContent).toContain('待核');
  });

  it('使用说明与回旧版只提示待采集，不切换旧版实现', async () => {
    await act(async () => {
      root.render(
        <Harness>
          <ContractExchangeModal
            contract={CONTRACT}
            companyId="company-a"
            vacantRooms={ROOMS}
            onClose={() => undefined}
            onCompleted={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();
    const click = async (name: string) => {
      const button = Array.from(host.querySelectorAll('button')).find(
        (el) => el.textContent?.trim() === name,
      );
      if (!(button instanceof HTMLButtonElement)) throw new Error(`找不到按钮：${name}`);
      await act(async () => {
        button.click();
      });
    };
    await click('使用说明');
    expect(host.querySelector('[data-testid="exchange-help-notice"]')?.textContent).toContain('待采集');
    await click('回旧版租客换房');
    expect(host.querySelector('[data-testid="exchange-legacy-notice"]')?.textContent).toContain('待采集');
  });
});
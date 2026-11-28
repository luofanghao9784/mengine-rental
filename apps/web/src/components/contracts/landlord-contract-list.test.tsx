// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractRowActionDecision } from '@mengine/domain-rules';
import { LANDLORD_CONTRACT_STATUS_HELP_LINES } from '@/components/contracts/landlord-contract-status-help';
import { LANDLORD_CONTRACT_COLUMNS, LandlordContractList, type LandlordContractRow } from '@/components/contracts/landlord-contract-list';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const apiDownloadFile = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile,
}));

const calls: string[] = [];

function row(partial: Partial<LandlordContractRow> & Pick<LandlordContractRow, 'id' | 'displayStatus' | 'rowActions'>): LandlordContractRow {
  return {
    contractNo: partial.id,
    version: 2,
    rentType: 'LANDLORD_PAYABLE',
    contractStatus: 'ACTIVE',
    signStatus: 'SIGNED',
    beforeAuditStatus: 'NOT_REQUIRED',
    afterAuditStatus: 'NOT_REQUIRED',
    storeName: '测试-勿用 门店A',
    contractType: 'STANDARD_ELECTRONIC',
    propertyAddressSnapshot: '测试-勿用 小区A',
    roomNumberSnapshot: null,
    counterpartyNameSnapshot: '测试-勿用 房东A',
    counterpartyPhoneMasked: '138****0000',
    contractStart: '2026-11-27',
    contractEnd: '2027-11-26',
    rentPrice: '1000.00',
    depositMoney: '2000.00',
    salesmanName: '测试-勿用 业务员',
    businessType: 'WHOLE',
    signedAt: '2026-11-27',
    createdAt: '2026-11-26',
    ...partial,
  };
}

const closed: ContractRowActionDecision = {
  sign: false,
  view: false,
  checkout: false,
  exchange: false,
  renew: false,
  upload: false,
  remove: false,
  pendingCollection: false,
};

const ROWS: LandlordContractRow[] = [
  row({
    id: 'landlord-active',
    displayStatus: '合约中',
    rowActions: { ...closed, view: true, checkout: true, renew: true },
  }),
  row({
    id: 'landlord-sign',
    displayStatus: '待签字',
    signedAt: null,
    rowActions: { ...closed, sign: true, checkout: true, renew: true },
  }),
  row({
    id: 'landlord-hidden',
    displayStatus: '合约中',
    rentPrice: '***',
    depositMoney: '***',
    rowActions: { ...closed, view: true },
  }),
];

function Harness({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.replace(/\s+/g, '') === name.replace(/\s+/g, ''));
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

describe('房东合同列表对齐', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    calls.length = 0;
    apiRequest.mockReset();
    apiDownloadFile.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      calls.push(path);
      if (path.includes('summary-counts')) {
        return {
          data: { allCount: 3, toBeSignCount: 1, activeCount: 2, renewedCount: 0, settledCount: 0 },
          meta: { requestId: 't', timestamp: 't', pagination: null },
        };
      }
      return {
        data: ROWS,
        meta: { requestId: 't', timestamp: 't', pagination: { page: 1, pageSize: 20, total: 3 } },
      };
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
      root.render(
        <Harness>
          <LandlordContractList
            stores={[{ id: 'store-a', storeName: '测试-勿用 门店A' }]}
            canCreate
            canSign
            canCheckout
            canRenew
            canEdit
            onRegister={() => undefined}
            onSign={() => undefined}
            onCheckout={() => undefined}
            onRenew={() => undefined}
            onNotice={() => undefined}
            onError={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();
  }

  it('五个状态 tab 文案为合约中而非在租中，且无将搬入', async () => {
    await mount();
    const labels = Array.from(host.querySelectorAll('button')).map((el) => el.textContent?.replace(/\s+/g, '') ?? '');
    expect(labels.filter((label) => /^(全部|待签字|合约中|已被续约|已退房)\(/.test(label))).toEqual([
      '全部(3)',
      '待签字(1)',
      '合约中(2)',
      '已被续约(0)',
      '已退房(0)',
    ]);
    expect(labels.some((label) => label.includes('在租中'))).toBe(false);
    expect(host.textContent?.includes('将搬入')).toBe(false);
  });

  it('状态说明弹窗包含七条原文且无将搬入', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '状态说明').click();
    });
    const lines = Array.from(host.querySelectorAll('[role="dialog"] li')).map((el) => el.textContent);
    expect(lines).toEqual([...LANDLORD_CONTRACT_STATUS_HELP_LINES]);
    expect(lines).toHaveLength(7);
    expect(lines.some((line) => line?.includes('将搬入'))).toBe(false);
  });

  it('列头顺序与租客页不同，综合查询占位无房间号', async () => {
    await mount();
    const headers = Array.from(host.querySelectorAll('thead th')).map((el) => el.textContent?.trim());
    expect(headers).toEqual([...LANDLORD_CONTRACT_COLUMNS]);
    expect(headers[11]).toBe('生成日期');
    expect(headers[12]).toBe('签约日期');
    expect(headers[13]).toBe('业务类型');
    const search = host.querySelector('input[aria-label="综合查询"]');
    expect(search).toBeInstanceOf(HTMLInputElement);
    expect((search as HTMLInputElement).placeholder).toBe('姓名/电话/物业地址/业务员/门牌号');
    expect((search as HTMLInputElement).placeholder.includes('房间号')).toBe(false);
    const cells = Array.from(host.querySelectorAll('tbody tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim()),
    );
    expect(cells[0]?.[11]).toBe('2026-11-26');
    expect(cells[0]?.[12]).toBe('2026-11-27');
    expect(cells[0]?.[13]).toBe('整租');
    expect(cells[2]?.[8]).toBe('***');
    expect(cells[2]?.[9]).toBe('***');
  });

  it('点合约中 tab 会带上 tabStatus=合约中', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '合约中(2)').click();
    });
    await settle();
    expect(calls.some((path) => decodeURIComponent(path).includes('tabStatus=合约中'))).toBe(true);
  });
});
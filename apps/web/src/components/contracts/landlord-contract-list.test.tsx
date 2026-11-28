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
    contractNature: 'NEW_SIGN',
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
  row({
    id: 'landlord-settled',
    displayStatus: '已退房',
    contractType: 'PAPER_ARCHIVE',
    rentPrice: '***',
    depositMoney: '***',
    rowActions: { ...closed, upload: true, remove: true },
  }),
  row({
    id: 'landlord-renewal',
    displayStatus: '合约中',
    contractNature: 'RENEWAL',
    counterpartyNameSnapshot: '测试-勿用 房东续签',
    rowActions: { ...closed, view: true },
  }),
  row({
    id: 'landlord-nature-masked',
    displayStatus: '合约中',
    contractNature: '***',
    counterpartyNameSnapshot: '测试-勿用 遮蔽类型',
    rowActions: { ...closed, view: true },
  }),
];

function lastListCall(): string {
  const hits = calls.filter((path) => path.startsWith('/api/v1/contracts?') && !path.includes('summary-counts'));
  return hits[hits.length - 1] ?? '';
}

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
          data: { allCount: 6, toBeSignCount: 1, activeCount: 4, renewedCount: 0, settledCount: 1 },
          meta: { requestId: 't', timestamp: 't', pagination: null },
        };
      }
      return {
        data: ROWS,
        meta: { requestId: 't', timestamp: 't', pagination: { page: 1, pageSize: 20, total: 6 } },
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
      '全部(6)',
      '待签字(1)',
      '合约中(4)',
      '已被续约(0)',
      '已退房(1)',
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
    expect(cells[0]?.[2]).toBe('电子合同');
    expect(cells[0]?.[3]).toBe('新签');
    expect(cells[0]?.[11]).toBe('2026-11-26');
    expect(cells[0]?.[12]).toBe('2026-11-27');
    expect(cells[0]?.[13]).toBe('整租');
    expect(cells[2]?.[8]).toBe('***');
    expect(cells[2]?.[9]).toBe('***');
  });

  it('点合约中 tab 会带上 tabStatus=合约中', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '合约中(4)').click();
    });
    await settle();
    expect(calls.some((path) => decodeURIComponent(path).includes('tabStatus=合约中'))).toBe(true);
  });

  it('筛选与分页会发送对应 query 参数，重置后清空', async () => {
    await mount();
    const pick = async (label: string, text: string) => {
      const control = host.querySelector(`[aria-label="${label}"]`);
      if (!(control instanceof HTMLElement)) throw new Error(`找不到${label}`);
      await act(async () => {
        control.click();
      });
      const opt = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.trim() === text);
      if (!(opt instanceof HTMLElement)) throw new Error(`找不到选项 ${text}`);
      await act(async () => {
        opt.click();
      });
    };
    await pick('业务类型', '整租');
    await pick('合同类型', '新签');
    await pick('合同种类', '电子');
    await pick('店面', '测试-勿用 门店A');
    await pick('合同到期排序', '升');
    await act(async () => {
      const search = host.querySelector('input[aria-label="综合查询"]');
      if (!(search instanceof HTMLInputElement)) throw new Error('无综合查询输入');
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      nativeInputValueSetter?.call(search, '门牌甲');
      search.dispatchEvent(new Event('input', { bubbles: true }));
      search.dispatchEvent(new Event('change', { bubbles: true }));
      buttonByText(host, '搜索').click();
    });
    await settle();
    const q = decodeURIComponent(lastListCall());
    expect(q).toContain('businessType=WHOLE');
    expect(q).toContain('contractNature=NEW_SIGN');
    expect(q).toContain('contractType=STANDARD_ELECTRONIC');
    expect(q).toContain('storeId=store-a');
    expect(q).toContain('expireSort=asc');
    expect(q).toContain('keyword');
    expect(q).toContain('page=1');
    expect(q).toContain('pageSize=20');
    await act(async () => {
      buttonByText(host, '重置').click();
    });
    await settle();
    const cleared = decodeURIComponent(lastListCall());
    expect(cleared).not.toContain('businessType=');
    expect(cleared).not.toContain('contractNature=');
    expect(cleared).not.toContain('contractType=');
    expect(cleared).not.toContain('storeId=');
    expect(cleared).not.toContain('keyword=');
  });

  it('导出请求去掉 page/pageSize 且保留筛选', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '合约中(4)').click();
    });
    await settle();
    await act(async () => {
      buttonByText(host, '导出').click();
    });
    await settle();
    const exportPath = apiDownloadFile.mock.calls[0]?.[0] as string;
    expect(exportPath).toContain('/api/v1/contracts/export?');
    expect(exportPath).not.toContain('page=');
    expect(exportPath).not.toContain('pageSize=');
    expect(decodeURIComponent(exportPath)).toContain('tabStatus=合约中');
  });

  it('有登记与签字权限时显示登记房东与待签字行签字', async () => {
    await mount();
    const registerBtn = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.trim() === '登记房东');
    expect(registerBtn).toBeDefined();
    const signRow = Array.from(host.querySelectorAll('tbody tr')).find((tr) => {
      const cells = Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim());
      return cells[1] === '待签字';
    });
    const signBtn = signRow
      ? Array.from(signRow.querySelectorAll('button')).find((el) => el.textContent?.trim() === '签字')
      : undefined;
    expect(signBtn).toBeDefined();
  });

  it('没有登记与签字权限时不显示对应按钮', async () => {
    await act(async () => {
      root.render(
        <Harness>
          <LandlordContractList
            stores={[{ id: 'store-a', storeName: '测试-勿用 门店A' }]}
            canCreate={false}
            canSign={false}
            canCheckout={false}
            canRenew={false}
            canEdit={false}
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
    expect(host.textContent?.includes('登记房东')).toBe(false);
    const signRow = Array.from(host.querySelectorAll('tbody tr')).find((el) => el.textContent?.includes('待签字'));
    expect(signRow?.querySelectorAll('button').length ?? 0).toBe(0);
  });

  it('行操作按显示态区分，遮蔽金额不出现 NaN', async () => {
    await mount();
    const tr = (...parts: string[]) => {
      const found = Array.from(host.querySelectorAll('tbody tr')).find((el) => parts.every((p) => el.textContent?.includes(p)));
      if (!found) throw new Error(`找不到行 ${parts.join('/')}`);
      return found;
    };
    const signRow = tr('待签字');
    expect(Array.from(signRow.querySelectorAll('button')).map((el) => el.textContent?.trim())).toEqual(['签字', '更多']);
    const active = tr('合约中', '测试-勿用 房东A');
    expect(Array.from(active.querySelectorAll('button')).map((el) => el.textContent?.trim())).toEqual(['查看', '更多']);
    const settled = tr('已退房');
    const settledButtons = Array.from(settled.querySelectorAll('button')).map((el) => el.textContent?.trim());
    expect(settledButtons[0]).toContain('上传');
    const cells = Array.from(settled.querySelectorAll('td')).map((td) => td.textContent?.trim());
    expect(cells[8]).toBe('***');
    expect(cells.some((c) => c?.includes('NaN'))).toBe(false);
  });

  it('合同类型列显示续签；遮蔽 contractNature 显示待采集（F5）', async () => {
    await mount();
    const renewalRow = Array.from(host.querySelectorAll('tbody tr')).find((el) => el.textContent?.includes('房东续签'));
    const renewalCells = Array.from(renewalRow!.querySelectorAll('td')).map((td) => td.textContent?.trim());
    expect(renewalCells[3]).toBe('续签');
    const maskedRow = Array.from(host.querySelectorAll('tbody tr')).find((el) => el.textContent?.includes('遮蔽类型'));
    const maskedCells = Array.from(maskedRow!.querySelectorAll('td')).map((td) => td.textContent?.trim());
    expect(maskedCells[3]).toBe('待采集');
  });

  it('合同种类是电子/纸质，合同类型是新签/续签（raw1:67）', async () => {
    await mount();
    const open = async (label: string) => {
      const control = host.querySelector(`[aria-label="${label}"]`);
      if (!(control instanceof HTMLElement)) throw new Error(`找不到${label}`);
      await act(async () => {
        control.click();
      });
      const labels = Array.from(document.querySelectorAll('[role="option"]')).map((el) => el.textContent?.trim());
      await act(async () => {
        control.click();
      });
      return labels;
    };
    expect(await open('合同种类')).toEqual(['全部', '电子', '纸质']);
    expect(await open('合同类型')).toEqual(['全部', '新签', '续签']);
    const kinds = Array.from(host.querySelectorAll('tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td'))[2]?.textContent?.trim());
    expect(kinds).toContain('电子合同');
  });
});
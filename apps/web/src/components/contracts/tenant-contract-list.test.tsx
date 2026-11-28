// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractRowActionDecision } from '@mengine/domain-rules';
import { CONTRACT_STATUS_HELP_LINES } from '@/components/contracts/contract-status-help-dialog';
import { TenantContractList, type TenantContractRow } from '@/components/contracts/tenant-contract-list';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const apiDownloadFile = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile,
}));

const calls: string[] = [];

function row(partial: Partial<TenantContractRow> & Pick<TenantContractRow, 'id' | 'displayStatus' | 'rowActions'>): TenantContractRow {
  return {
    contractNo: partial.id,
    version: 1,
    rentType: 'TENANT_RECEIVABLE',
    contractStatus: 'TO_BE_SIGNED',
    signStatus: 'PENDING_SIGN',
    beforeAuditStatus: 'NOT_REQUIRED',
    afterAuditStatus: 'NOT_REQUIRED',
    storeName: '测试-勿用 门店A',
    contractType: 'STANDARD_ELECTRONIC',
    propertyAddressSnapshot: '测试-勿用 小区A',
    roomNumberSnapshot: '101',
    counterpartyNameSnapshot: '测试-勿用 张三',
    counterpartyPhoneMasked: '138****0000',
    contractStart: '2026-11-27',
    contractEnd: '2027-11-26',
    rentPrice: '1500.00',
    depositMoney: '1500.00',
    salesmanName: '测试-勿用 李四',
    businessType: 'WHOLE',
    signedAt: '2026-11-27',
    createdAt: '2026-11-27',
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

const ROWS: TenantContractRow[] = [
  row({
    id: 'sign-v2',
    displayStatus: '待签字',
    signedAt: null,
    rowActions: { ...closed, sign: true, checkout: true, exchange: true, renew: true },
  }),
  row({
    id: 'sign-v1',
    displayStatus: '待签字',
    signedAt: null,
    counterpartyNameSnapshot: '测试-勿用 旧数据',
    rowActions: { ...closed, sign: true, view: true },
  }),
  row({
    id: 'active',
    displayStatus: '在租中',
    rowActions: { ...closed, view: true, checkout: true, exchange: true, renew: true },
  }),
  row({
    id: 'settled',
    displayStatus: '已退房',
    contractType: 'PAPER_ARCHIVE',
    rentPrice: '***',
    depositMoney: '***',
    rowActions: { ...closed, upload: true, remove: true },
  }),
  row({
    id: 'soon',
    displayStatus: '将到期',
    rowActions: { ...closed, view: true, checkout: true, exchange: true, renew: true, pendingCollection: true },
  }),
];

function Harness({
  children,
}: {
  children: React.ReactNode;
}) {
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

describe('租客合同列表对齐', () => {
  let host: HTMLDivElement;
  let root: Root;
  const signed: string[] = [];
  const checkouts: string[] = [];

  beforeEach(() => {
    calls.length = 0;
    signed.length = 0;
    checkouts.length = 0;
    apiRequest.mockReset();
    apiDownloadFile.mockReset();
    apiRequest.mockImplementation(async (path: string) => {
      calls.push(path);
      if (path.includes('summary-counts')) {
        return {
          data: { allCount: 5, toBeSignCount: 2, activeCount: 2, renewedCount: 0, settledCount: 1 },
          meta: { requestId: 't', timestamp: 't', pagination: null },
        };
      }
      return {
        data: ROWS,
        meta: { requestId: 't', timestamp: 't', pagination: { page: 1, pageSize: 20, total: 5 } },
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

  async function mount(perms: { canSign?: boolean; canCheckout?: boolean; canRenew?: boolean; canEdit?: boolean } = {}) {
    await act(async () => {
      root.render(
        <Harness>
          <TenantContractList
            stores={[{ id: 'store-a', storeName: '测试-勿用 门店A' }]}
            canCreate
            canSign={perms.canSign ?? true}
            canCheckout={perms.canCheckout ?? true}
            canRenew={perms.canRenew ?? true}
            canEdit={perms.canEdit ?? true}
            onRegister={() => undefined}
            onSign={(item) => signed.push(item.id)}
            onUpload={() => undefined}
            onCheckout={(item) => checkouts.push(item.id)}
            onExchange={() => undefined}
            onRenew={() => undefined}
            onNotice={() => undefined}
            onError={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();
  }

  it('五个状态 tab 带计数，且没有待审核', async () => {
    await mount();
    const labels = Array.from(host.querySelectorAll('button')).map((el) => el.textContent?.replace(/\s+/g, '') ?? '');
    expect(labels).toContain('全部(5)');
    expect(labels).toContain('待签字(2)');
    expect(labels).toContain('在租中(2)');
    expect(labels).toContain('已被续约(0)');
    expect(labels).toContain('已退房(1)');
    expect(host.textContent).not.toContain('待审核');
  });

  it('状态说明弹窗包含八条原文', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '状态说明').click();
    });
    for (const line of CONTRACT_STATUS_HELP_LINES) {
      expect(host.textContent).toContain(line);
    }
    expect(CONTRACT_STATUS_HELP_LINES).toHaveLength(8);
  });

  it('列头顺序与全房通一致，综合查询占位原文保留', async () => {
    await mount();
    const headers = Array.from(host.querySelectorAll('thead th')).map((el) => el.textContent?.trim());
    expect(headers).toEqual([
      '店面',
      '合同状态',
      '合同种类',
      '合同类型',
      '物业地址',
      '租客姓名',
      '租客电话',
      '合同期限',
      '租金',
      '押金',
      '业务员',
      '业务类型',
      '签约日期',
      '生成日期',
      '操作',
    ]);
    const search = host.querySelector('input[aria-label="综合查询"]');
    expect(search).toBeInstanceOf(HTMLInputElement);
    expect((search as HTMLInputElement).placeholder).toBe('姓名/电话/物业地址/业务员/门牌号/房间号');
    expect(host.querySelector('a[href="/contracts?tab=templates"]')?.textContent).toBe('合同设置');
    expect(host.textContent).toContain('2026-11-27 至 2027-11-26');
    expect(host.textContent).toContain('电子合同');
    expect(host.textContent).toContain('纸质合同');
    expect(host.textContent).toContain('第');
    expect(host.textContent).toContain('页/共');
    expect(host.textContent).toContain('5');
    expect(host.textContent).toContain('条');
  });

  it('行操作按显示态和数据版本区分，遮蔽金额不会变成 NaN', async () => {
    await mount();
    const tr = (...parts: string[]) => {
      const found = Array.from(host.querySelectorAll('tbody tr')).find((el) => parts.every((part) => el.textContent?.includes(part)));
      if (!found) throw new Error(`找不到行 ${parts.join(' / ')}`);
      return found;
    };
    const v2 = tr('待签字', '测试-勿用 张三');
    expect(v2.textContent).toContain('签字');
    expect(v2.textContent).toContain('-');
    await act(async () => {
      buttonByText(v2, '更多').click();
    });
    expect(v2.textContent).toContain('退房');
    expect(v2.textContent).toContain('换房');
    expect(v2.textContent).toContain('续约');
    await act(async () => {
      buttonByText(v2, '退房').click();
    });
    expect(checkouts).toEqual(['sign-v2']);

    const v1 = tr('待签字', '测试-勿用 旧数据');
    expect(v1.textContent).toContain('签字');
    expect(v1.textContent).not.toContain('更多');
    expect(v1.textContent).not.toContain('退房');

    const active = tr('在租中');
    expect(buttonByText(active, '查看').textContent).toBe('查看');
    const settled = tr('已退房');
    expect(settled.textContent).toContain('上传');
    expect(settled.textContent).toContain('***');
    expect(settled.textContent).not.toContain('NaN');
    expect(tr('将到期').textContent).toContain('待采集');
  });

  it('没有签字、退房、续约、编辑权限时，对应按钮不出现', async () => {
    await mount({ canSign: false, canCheckout: false, canRenew: false, canEdit: false });
    const labels = (idPart: string) => {
      const found = Array.from(host.querySelectorAll('tbody tr')).find((el) => el.textContent?.includes(idPart));
      if (!found) throw new Error(`找不到行 ${idPart}`);
      return Array.from(found.querySelectorAll('button')).map((el) => el.textContent?.trim());
    };
    expect(labels('测试-勿用 张三')).not.toContain('签字');
    expect(labels('测试-勿用 张三')).not.toContain('更多');
    expect(labels('测试-勿用 张三')).not.toContain('退房');
    expect(labels('已退房')).not.toContain('上传');
    expect(labels('已退房')).not.toContain('删除');
    expect(labels('在租中')).toContain('查看');
  });

  it('点待签字 tab 会带上 tabStatus', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '待签字(2)').click();
    });
    await settle();
    expect(calls.some((path) => decodeURIComponent(path).includes('tabStatus=待签字'))).toBe(true);
  });
});

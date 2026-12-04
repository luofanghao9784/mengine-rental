// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractRowActionDecision } from '@mengine/domain-rules';
import { CONTRACT_STATUS_HELP_LINES } from '@/components/contracts/contract-status-help-dialog';
import { CONTRACT_UPLOAD_HINT } from '@/components/contracts/contract-upload-dialog';
import { TenantContractList, type TenantContractRow } from '@/components/contracts/tenant-contract-list';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiRequest = vi.hoisted(() => vi.fn());
const apiDownloadFile = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api', () => ({
  apiRequest,
  apiDownloadFile,
}));

const calls: string[] = [];
const STORES = ['A', 'B', 'C', 'D'].map((suffix, index) => ({
  id: `00000000-0000-4000-8000-00000000000${index + 1}`,
  storeName: `测试-勿用 门店${suffix}`,
}));

function row(partial: Partial<TenantContractRow> & Pick<TenantContractRow, 'id' | 'displayStatus' | 'rowActions'>): TenantContractRow {
  return {
    housingId: `housing-${partial.id}`,
    roomId: `room-${partial.id}`,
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
    displayBadge: '退房中',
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
  staleTime,
}: {
  children: React.ReactNode;
  staleTime?: number;
}) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime }, mutations: { retry: false } } }),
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

function menuLabels(): string[] {
  return Array.from(document.querySelectorAll('[data-row-menu] button')).map((el) => el.textContent?.replace(/\s+/g, '') ?? '');
}

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.replace(/\s+/g, '') === name.replace(/\s+/g, ''));
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function listCalls() {
  return calls.filter((path) => path.startsWith('/api/v1/contracts?'));
}

function lastListParams() {
  return new URLSearchParams(listCalls().at(-1)?.split('?')[1]);
}

describe('租客合同列表对齐', () => {
  let host: HTMLDivElement;
  let root: Root;
  const signed: string[] = [];
  const checkouts: string[] = [];
  const notices: string[] = [];

  beforeEach(() => {
    calls.length = 0;
    signed.length = 0;
    checkouts.length = 0;
    notices.length = 0;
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

  async function mount(
    perms: { canSign?: boolean; canCheckout?: boolean; canRenew?: boolean; canEdit?: boolean } = {},
    stores = [{ id: 'store-a', storeName: '测试-勿用 门店A' }],
    staleTime?: number,
  ) {
    await act(async () => {
      root.render(
        <Harness staleTime={staleTime}>
          <TenantContractList
            stores={stores}
            canCreate
            canSign={perms.canSign ?? true}
            canCheckout={perms.canCheckout ?? true}
            canRenew={perms.canRenew ?? true}
            canEdit={perms.canEdit ?? true}
            onRegister={() => undefined}
            onSign={(item) => signed.push(item.id)}
            onCheckout={(item) => checkouts.push(item.id)}
            onExchange={() => undefined}
            onRenew={() => undefined}
            onNotice={(message) => notices.push(message)}
            onError={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();
  }

  function storeTrigger() {
    return host.querySelector<HTMLButtonElement>('button[aria-label="店面"]')!;
  }

  function storeMenu() {
    return document.querySelector('[role="group"][aria-label="店面选项"]')!;
  }

  function storeChoices() {
    return Array.from(storeMenu().querySelectorAll('label')).map((label) => label.textContent?.trim());
  }

  function storeCheckbox(name: string) {
    const label = Array.from(storeMenu().querySelectorAll('label')).find((item) => item.textContent?.trim() === name);
    if (!label) throw new Error(`找不到门店选项：${name}`);
    return label.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  }

  it('五个状态 tab 带计数，且没有待审核', async () => {
    await mount();
    const labels = Array.from(host.querySelectorAll('button')).map((el) => el.textContent?.replace(/\s+/g, '') ?? '');
    expect(labels.filter((label) => /^(全部|待签字|在租中|已被续约|已退房)\(/.test(label))).toEqual([
      '全部(5)',
      '待签字(2)',
      '在租中(2)',
      '已被续约(0)',
      '已退房(1)',
    ]);
    expect(labels.some((label) => label.includes('待审核'))).toBe(false);
    expect(host.textContent?.includes('待审核')).toBe(false);
  });

  it('状态说明弹窗包含八条原文', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '状态说明').click();
    });
    const lines = Array.from(host.querySelectorAll('[role="dialog"] li')).map((el) => el.textContent);
    expect(lines).toEqual([...CONTRACT_STATUS_HELP_LINES]);
    expect(lines).toHaveLength(8);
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
    expect(host.querySelector('a[href="/settings/contract"]')?.textContent).toBe('合同设置');
    const cells = Array.from(host.querySelectorAll('tbody tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim()),
    );
    expect(cells.map((row) => row[3])).toEqual(['电子合同', '电子合同', '电子合同', '纸质合同', '电子合同']);
    expect(cells.map((row) => row[2])).toEqual(['待采集', '待采集', '待采集', '待采集', '待采集']);
    expect(cells[2]?.[1]).toBe('在租中 退房中');
    expect(cells[0]?.[7]).toBe('2026-11-27 至 2027-11-26');
    expect(cells[0]?.[8]).toBe('1500.00');
    expect(cells[0]?.[9]).toBe('1500.00');
    const pager = Array.from(host.querySelectorAll('span')).find((el) => el.textContent?.includes('页/共'));
    expect(pager?.textContent?.replace(/\s+/g, ' ').trim()).toBe('第 1 页/共 5 条');
  });

  it('默认视图和列设置打开待采集占位', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '默认视图').click();
    });
    expect(host.querySelector('[role="dialog"][aria-label="默认视图"] h3')?.textContent).toBe('默认视图');
    expect(host.querySelector('[role="dialog"][aria-label="默认视图"] p')?.textContent).toBe('待采集');
    await act(async () => {
      buttonByText(host, '关闭').click();
    });
    await act(async () => {
      buttonByText(host, '列设置').click();
    });
    expect(host.querySelector('[role="dialog"][aria-label="列设置"] h3')?.textContent).toBe('列设置');
    expect(host.querySelector('[role="dialog"][aria-label="列设置"] p')?.textContent).toBe('待采集');
  });

  it('行操作按显示态和数据版本区分，遮蔽金额不会变成 NaN', async () => {
    await mount();
    const tr = (...parts: string[]) => {
      const found = Array.from(host.querySelectorAll('tbody tr')).find((el) => parts.every((part) => el.textContent?.includes(part)));
      if (!found) throw new Error(`找不到行 ${parts.join(' / ')}`);
      return found;
    };
    const buttons = (row: Element) => Array.from(row.querySelectorAll('button')).map((el) => el.textContent?.trim());
    const cells = (row: Element) => Array.from(row.querySelectorAll('td')).map((td) => td.textContent?.trim());
    const v2 = tr('待签字', '测试-勿用 张三');
    expect(cells(v2)[12]).toBe('-');
    expect(buttons(v2)).toEqual(['签字', '更多']);
    await act(async () => {
      buttonByText(v2, '更多').click();
    });
    expect(buttons(v2)).toEqual(['签字', '更多']);
    expect(menuLabels()).toEqual(['退房', '换房', '续约']);
    await act(async () => {
      buttonByText(document, '退房').click();
    });
    expect(checkouts).toEqual(['sign-v2']);

    const v1 = tr('待签字', '测试-勿用 旧数据');
    expect(buttons(v1)).toEqual(['签字']);

    const active = tr('在租中');
    expect(buttons(active)).toEqual(['查看', '更多']);
    const settled = tr('已退房');
    expect(buttons(settled)).toEqual(['上传（待接入）', '更多']);
    await act(async () => {
      buttonByText(settled, '上传（待接入）').click();
    });
    expect(host.querySelector('[role="dialog"][aria-label="上传合同"]')).toBeInstanceOf(HTMLElement);
    await act(async () => {
      buttonByText(host, '取消').click();
    });
    expect(host.querySelector('[role="dialog"][aria-label="上传合同"]')).toBeNull();
    await act(async () => {
      buttonByText(settled, '更多').click();
    });
    expect(buttons(settled)).toEqual(['上传（待接入）', '更多']);
    expect(menuLabels()).toEqual(['删除（待接入）']);
    await act(async () => {
      buttonByText(document, '删除（待接入）').click();
    });
    await act(async () => {
      buttonByText(host, '确认删除').click();
    });
    expect(notices).toEqual(['删除接口未接入']);
    expect(calls.every((path) => !path.toLowerCase().includes('delete'))).toBe(true);
    expect(cells(settled)[8]).toBe('***');
    expect(cells(settled)[9]).toBe('***');
    expect(cells(settled).some((cell) => cell?.includes('NaN'))).toBe(false);
    expect(Array.from(tr('将到期').querySelectorAll('span')).some((el) => el.textContent === '待采集')).toBe(true);
  });

  it('没有签字、退房、续约、编辑权限时，对应按钮不出现', async () => {
    await mount({ canSign: false, canCheckout: false, canRenew: false, canEdit: false });
    const labels = (idPart: string) => {
      const found = Array.from(host.querySelectorAll('tbody tr')).find((el) => el.textContent?.includes(idPart));
      if (!found) throw new Error(`找不到行 ${idPart}`);
      return Array.from(found.querySelectorAll('button')).map((el) => el.textContent?.trim());
    };
    expect(labels('测试-勿用 张三')).toEqual([]);
    expect(labels('已退房')).toEqual([]);
    expect(labels('在租中')).toEqual(['查看']);
  });

  it('点待签字 tab 会带上 tabStatus', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '待签字(2)').click();
    });
    await settle();
    expect(calls.some((path) => decodeURIComponent(path).includes('tabStatus=待签字'))).toBe(true);
  });

  it('筛选下拉按 F1 原文补齐，日期类型默认合同开始且不再有 PendingSelect 占位', async () => {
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
    expect(await open('业务类型')).toEqual(['请选择', '整租', '合租', '集中']);
    expect(await open('合同类别')).toEqual(['请选择', '双方合同', '三方合同']);
    expect(await open('合同类型')).toEqual(['请选择', '电子合同', '纸质合同']);
    expect(await open('合同性质')).toEqual(['请选择', '新签', '续签', '转租', '换房']);
    expect(await open('日期类型')).toEqual(['合同开始', '合同结束']);
    expect(await open('合同种类')).toEqual(['请选择', '租赁合同', '非租赁合同']);
    expect(storeTrigger().textContent).toBe('请选择');
    await act(async () => { storeTrigger().click(); });
    expect(storeChoices()).toEqual(['全选', '测试-勿用 门店A']);
    expect(storeMenu().querySelector('input[placeholder="请输入文字进行搜索"]')).toBeInstanceOf(HTMLInputElement);
    await act(async () => { storeTrigger().click(); });
    expect(await open('是否上传')).toEqual(['请选择', '已上传', '未上传']);
    expect(await open('是否签字')).toEqual(['请选择', '已签字', '未签字']);
    expect(await open('合同到期排序')).toEqual(['请选择', '从近到远', '从远到近']);

    const triggers = Array.from(host.querySelectorAll('[role="combobox"]')).map((el) => el.textContent?.trim());
    expect(triggers).toEqual([
      '请选择',
      '请选择',
      '请选择',
      '请选择',
      '合同开始',
      '请选择',
      '请选择',
      '请选择',
      '请选择',
      '20条/页',
    ]);
    expect(triggers).toHaveLength(10);
    expect(host.querySelector('input[aria-label="开始日期"]')).toBeInstanceOf(HTMLInputElement);
    expect(host.querySelector('input[aria-label="结束日期"]')).toBeInstanceOf(HTMLInputElement);
    expect(buttonByText(host, '搜索')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(host, '重置')).toBeInstanceOf(HTMLButtonElement);
  });

  it('租客合同列表的合同种类筛选选中后显示 F1 采集文案', async () => {
    await mount();
    const kind = host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="合同种类"]')!;

    for (const expectedLabel of ['租赁合同', '非租赁合同']) {
      await act(async () => {
        kind.click();
      });
      const listbox = document.getElementById(kind.getAttribute('aria-controls') ?? '');
      const option = Array.from(listbox?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])
        .find((item) => item.textContent?.trim() === expectedLabel);
      if (!option) throw new Error(`找不到合同种类选项：${expectedLabel}`);
      await act(async () => {
        option.click();
      });
      await settle();
      expect(kind.textContent?.trim()).toBe(expectedLabel);
    }
  });

  it('筛选值按接口枚举接线：续签仍用 RENEWAL，日期类型切到合同结束会带上 dateType', async () => {
    await mount();
    const pick = async (label: string, option: string) => {
      const control = host.querySelector(`[aria-label="${label}"]`);
      if (!(control instanceof HTMLElement)) throw new Error(`找不到${label}`);
      await act(async () => {
        control.click();
      });
      const target = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent?.trim() === option);
      if (!(target instanceof HTMLElement)) throw new Error(`找不到选项${option}`);
      await act(async () => {
        target.click();
      });
      await settle();
    };
    const lastQuery = () => new URLSearchParams((calls.at(-1) ?? '').split('?')[1] ?? '');
    await pick('合同性质', '续签');
    expect(lastQuery().get('contractNature')).toBe('RENEWAL');

    await pick('日期类型', '合同结束');
    expect(lastQuery().get('dateType')).toBe('END');
    const setValue = (label: string, value: string) => {
      const input = host.querySelector(`input[aria-label="${label}"]`);
      if (!(input instanceof HTMLInputElement)) throw new Error(`找不到${label}`);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => {
      setValue('开始日期', '2026-12-01');
      setValue('结束日期', '2026-12-01');
    });
    await settle();
    const last = lastQuery();
    expect(last.get('dateType')).toBe('END');
    expect(last.get('startDate')).toBe('2026-12-01');
    expect(last.get('endDate')).toBe('2026-12-01');
  });

  it('店面搜索仅缩小平铺选项，单选显示店名标签，多选显示首个标签和 +N', async () => {
    await mount({}, STORES);
    await act(async () => { storeTrigger().click(); });
    const search = storeMenu().querySelector<HTMLInputElement>('input[placeholder="请输入文字进行搜索"]')!;
    const requests = listCalls();
    await act(async () => { setInputValue(search, ' 门店b '); });
    expect(storeChoices()).toEqual(['全选', STORES[1].storeName]);
    expect(listCalls()).toEqual(requests);

    await act(async () => { storeCheckbox(STORES[1].storeName).click(); });
    await settle();
    expect(storeTrigger().querySelector('[title]')?.textContent).toBe(STORES[1].storeName);
    expect(storeTrigger().textContent).toBe(STORES[1].storeName);
    expect(lastListParams().getAll('storeIds')).toEqual([STORES[1].id]);

    await act(async () => { setInputValue(search, ''); });
    expect(storeChoices()).toEqual(['全选', ...STORES.map((store) => store.storeName)]);
    await act(async () => { storeCheckbox(STORES[0].storeName).click(); });
    await settle();
    expect(storeTrigger().textContent).toBe(`${STORES[1].storeName}+1`);
    expect(lastListParams().getAll('storeIds')).toEqual([STORES[0].id, STORES[1].id]);

    await act(async () => { storeCheckbox(STORES[2].storeName).click(); });
    await settle();
    expect(storeTrigger().textContent).toBe(`${STORES[1].storeName}+2`);
    expect(lastListParams().getAll('storeIds')).toEqual(STORES.slice(0, 3).map((store) => store.id));
    expect(lastListParams().has('storeId')).toBe(false);

    await act(async () => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(storeTrigger().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(storeTrigger());
  });

  it('全选勾选所有门店，部分取消后重新全选，再点击全选才能清空', async () => {
    await mount({}, STORES);
    const unfilteredQuery = lastListParams().toString();
    await act(async () => { storeTrigger().click(); });
    const all = storeCheckbox('全选');
    const checked = () => Array.from(storeMenu().querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      .map((input) => input.checked);
    const search = storeMenu().querySelector<HTMLInputElement>('input[placeholder="请输入文字进行搜索"]')!;
    expect(checked()).toEqual([false, false, false, false, false]);

    await act(async () => { setInputValue(search, '门店B'); });
    await act(async () => { all.click(); });
    await act(async () => { setInputValue(search, ''); });
    expect(checked()).toEqual([true, true, true, true, true]);
    expect(storeTrigger().textContent).toBe(`${STORES[0].storeName}+3`);
    await act(async () => { buttonByText(host, '搜索').click(); });
    await settle();
    expect(lastListParams().toString()).toBe(unfilteredQuery);

    await act(async () => { storeCheckbox(STORES[1].storeName).click(); });
    await settle();
    expect(checked()).toEqual([false, true, false, true, true]);
    expect(all.indeterminate).toBe(false);
    expect(lastListParams().getAll('storeIds')).toEqual([STORES[0].id, STORES[2].id, STORES[3].id]);

    await act(async () => { all.click(); });
    await settle();
    expect(checked()).toEqual([true, true, true, true, true]);
    expect(lastListParams().toString()).toBe(unfilteredQuery);
    await act(async () => { all.click(); });
    expect(checked()).toEqual([false, false, false, false, false]);
    expect(storeTrigger().textContent).toBe('请选择');
    expect(lastListParams().toString()).toBe(unfilteredQuery);
  });

  it('重置清空店面、业务类型和综合查询，保留列表与总数，重新搜索才请求', async () => {
    const defaultResponse = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path: string) => {
      const params = new URLSearchParams(path.split('?')[1]);
      if (!params.has('storeIds')) return defaultResponse(path);
      calls.push(path);
      return {
        data: [ROWS[0]],
        meta: { pagination: { page: 1, pageSize: 20, total: 1 } },
      };
    });
    await mount({}, STORES, 10_000);
    const businessType = host.querySelector<HTMLButtonElement>('button[aria-label="业务类型"]')!;
    const keyword = host.querySelector<HTMLInputElement>('input[aria-label="综合查询"]')!;

    await act(async () => { businessType.click(); });
    const whole = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find((option) => option.textContent === '整租')!;
    await act(async () => { whole.click(); });
    await act(async () => { storeTrigger().click(); });
    await act(async () => { storeCheckbox(STORES[0].storeName).click(); });
    await act(async () => { storeTrigger().click(); });
    await act(async () => { setInputValue(keyword, ' 测试-勿用 '); });
    await act(async () => { buttonByText(host, '搜索').click(); });
    await settle();

    expect(lastListParams().getAll('storeIds')).toEqual([STORES[0].id]);
    expect(lastListParams().get('businessType')).toBe('WHOLE');
    expect(lastListParams().get('keyword')).toBe('测试-勿用');
    const previousRows = host.querySelector('tbody')?.textContent;
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(host.textContent).toContain('第 1 页/共 1 条');
    const previousCalls = [...calls];

    await act(async () => { buttonByText(host, '重置').click(); });
    await settle();
    expect(storeTrigger().textContent).toBe('请选择');
    expect(businessType.textContent).toBe('请选择');
    expect(keyword.value).toBe('');
    expect(calls).toEqual(previousCalls);
    expect(host.querySelector('tbody')?.textContent).toBe(previousRows);
    expect(host.textContent).toContain('第 1 页/共 1 条');

    await act(async () => { buttonByText(host, '搜索').click(); });
    await settle();
    expect(calls).toHaveLength(previousCalls.length + 1);
    expect(lastListParams().has('storeIds')).toBe(false);
    expect(lastListParams().has('businessType')).toBe(false);
    expect(lastListParams().has('keyword')).toBe(false);
    expect(host.querySelectorAll('tbody tr')).toHaveLength(5);
    expect(host.textContent).toContain('第 1 页/共 5 条');
  });

  it.each([true, false])('搜索响应提交到表体后标记请求号，初始请求晚到也不替换结果（有行：%s）', async (hasRows) => {
    const keyword = '测试-勿用-HT-001';
    const response = (requestId: string, data: TenantContractRow[]) => ({
      data, meta: { requestId, pagination: { page: 1, pageSize: 20, total: data.length } },
    });
    const initial = Promise.withResolvers<ReturnType<typeof response>>();
    const searched = Promise.withResolvers<ReturnType<typeof response>>();
    const defaultResponse = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation((path: string) => {
      if (!path.startsWith('/api/v1/contracts?')) return defaultResponse(path);
      calls.push(path);
      return new URLSearchParams(path.split('?')[1]).has('keyword') ? searched.promise : initial.promise;
    });

    await mount();
    expect(lastListParams().has('keyword')).toBe(false);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="综合查询"]')!;
    await act(async () => { setInputValue(input, keyword); });
    await act(async () => { buttonByText(host, '搜索').click(); });
    expect(lastListParams().get('keyword')).toBe(keyword);
    const tbody = host.querySelector('tbody')!;
    expect(tbody.textContent).toBe('加载中');
    expect(tbody.hasAttribute('data-contract-list-request-id')).toBe(false);

    const requestId = '测试-勿用-搜索响应';
    const result = hasRows ? [{ ...ROWS[0], contractNo: keyword, counterpartyNameSnapshot: '测试-勿用-搜索租客' }] : [];
    searched.resolve(response(requestId, result));
    await settle();
    expect(tbody.getAttribute('data-contract-list-request-id')).toBe(requestId);
    expect(tbody.textContent).toContain(hasRows ? result[0].counterpartyNameSnapshot : '暂无租客合同');
    const rendered = tbody.textContent;

    initial.resolve(response('测试-勿用-初始响应', ROWS));
    await settle();
    expect(tbody.getAttribute('data-contract-list-request-id')).toBe(requestId);
    expect(tbody.textContent).toBe(rendered);
  });

  it('「查看」打开合同预览 PDF 阅读器，不是字段表单，且只读工具栏不提供写操作', async () => {
    await mount();
    const active = Array.from(host.querySelectorAll('tbody tr')).find((el) => el.textContent?.includes('在租中'));
    if (!active) throw new Error('找不到在租中');
    await act(async () => {
      buttonByText(active, '查看').click();
    });
    const dialog = host.querySelector('[role="dialog"][aria-label="合同预览"]');
    expect(dialog).toBeInstanceOf(HTMLElement);
    expect(dialog?.querySelector('h3')?.textContent).toBe('合同预览');
    expect(dialog?.querySelector('[data-contract-pdf-reader]')).toBeInstanceOf(HTMLElement);
    expect(dialog?.querySelector('[role="toolbar"][aria-label="PDF 工具栏"]')).toBeInstanceOf(HTMLElement);
    const toolbarButtons = Array.from(dialog?.querySelectorAll('[role="toolbar"] button') ?? []);
    expect(toolbarButtons.map((el) => el.textContent?.trim())).toEqual([
      '目录',
      '缩小',
      '放大',
      '适应页面',
      '旋转',
      '文字',
      '批注',
      '撤销',
      '重做',
      '下载',
      '打印',
      '更多',
    ]);
    expect(toolbarButtons.map((el) => el.getAttribute('title'))).toEqual([
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
      '只读展示，交互未接入',
    ]);
    expect(toolbarButtons.every((el) => (el as HTMLButtonElement).disabled)).toBe(true);
    expect(Array.from(dialog?.querySelectorAll('p') ?? []).map((el) => el.textContent)).toEqual([
      'active',
      '合同 PDF 文件待核，暂无可预览内容',
      '当前接口未返回可预览的合同文件；此处不展示合同字段详情，也不提供下载、打印、批注。',
    ]);
    expect(dialog?.querySelector('form')).toBeNull();
    const previewText = dialog?.textContent ?? '';
    expect(['甲方', '乙方', '租客姓名', '租金', '押金'].filter((label) => previewText.includes(label))).toEqual([]);
    await act(async () => {
      (dialog?.querySelector('button[aria-label="关闭合同预览"]') as HTMLButtonElement).click();
    });
    expect(host.querySelector('[role="dialog"][aria-label="合同预览"]')).toBeNull();
  });

  it('物业地址是链接，跳到集中管理房源页而不是合同详情', async () => {
    await mount();
    const active = Array.from(host.querySelectorAll('tbody tr')).find((el) => el.textContent?.includes('在租中'));
    if (!active) throw new Error('找不到在租中');
    const addressCell = active.querySelectorAll('td')[4];
    const link = addressCell?.querySelector('a');
    expect(link).toBeInstanceOf(HTMLAnchorElement);
    expect(link?.textContent).toBe('测试-勿用 小区A 101');
    expect(link?.getAttribute('href')).toBe('/renting/centralized-house?openQftRoomId=room-active');
    expect(link?.getAttribute('href')?.includes('/contracts')).toBe(false);
  });

  it('上传合同弹窗原文、格式限制与确认未接入', async () => {
    await mount();
    const settled = Array.from(host.querySelectorAll('tbody tr')).find((el) => el.textContent?.includes('已退房'));
    if (!settled) throw new Error('找不到已退房');
    await act(async () => {
      buttonByText(settled, '上传（待接入）').click();
    });
    const dialog = host.querySelector('[role="dialog"][aria-label="上传合同"]');
    expect(dialog).toBeInstanceOf(HTMLElement);
    expect(dialog?.querySelector('h3')?.textContent).toBe('上传合同');
    const hintParagraph = Array.from(dialog?.children ?? []).find((el) => el.tagName === 'P');
    expect(hintParagraph?.textContent).toBe(CONTRACT_UPLOAD_HINT);
    const uploadZone = dialog?.querySelector('input[type="file"]')?.parentElement;
    expect(uploadZone?.querySelector('button')?.textContent?.trim()).toBe('点击上传 / 拖拽/复制上传');
    expect(dialog?.querySelector('[data-upload-wechat] p')?.textContent).toBe('扫码微信上传（使用手机扫一扫 即可上传图片）');
    expect(buttonByText(dialog as HTMLElement, '取消')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(dialog as HTMLElement, '确认')).toBeInstanceOf(HTMLButtonElement);

    const input = dialog?.querySelector('input[type="file"]');
    expect(input).toBeInstanceOf(HTMLInputElement);
    expect((input as HTMLInputElement).accept).toBe('.png,.jpg,.jpeg,.gif,.pdf,image/png,image/jpeg,image/gif,application/pdf');
    expect((input as HTMLInputElement).multiple).toBe(true);
    expect((input as HTMLInputElement).type).toBe('file');
    expect((input as HTMLInputElement).getAttribute('aria-label')).toBe('选择合同文件');
    const changeFiles = async (files: File[]) => {
      await act(async () => {
        Object.defineProperty(input, 'files', { value: files, configurable: true });
        input?.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await settle();
    };

    await changeFiles([new File(['x'], '合同.txt', { type: 'text/plain' })]);
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe('合同.txt：仅支持PNG、JPG、GIF、PDF');
    await changeFiles([new File([new Uint8Array(10 * 1024 * 1024 + 1)], '超大.pdf', { type: 'application/pdf' })]);
    expect(dialog?.querySelector('[role="alert"]')?.textContent).toBe('超大.pdf：每张最大10M');
    await changeFiles([new File(['pdf'], '合同.PDF', { type: 'application/pdf' })]);
    expect(dialog?.querySelector('li span.truncate')?.textContent).toBe('1. 合同.PDF');
    expect(dialog?.querySelector('[role="alert"]')).toBeNull();

    await act(async () => {
      buttonByText(dialog as HTMLElement, '确认').click();
    });
    expect(notices).toEqual(['上传接口未接入，未写入合同文件']);
    expect(host.querySelector('[role="dialog"][aria-label="上传合同"]')).toBeNull();
    expect(calls.every((path) => !path.toLowerCase().includes('upload'))).toBe(true);
  });
});

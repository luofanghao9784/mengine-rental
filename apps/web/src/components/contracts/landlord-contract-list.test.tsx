// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractRowActionDecision } from '@mengine/domain-rules';
import { CONTRACT_UPLOAD_HINT } from '@/components/contracts/contract-upload-dialog';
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
const notices: string[] = [];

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
    isUploaded: false,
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
    contractKind: 'LEASE',
    displayStatus: '合约中',
    rowActions: { ...closed, view: true, checkout: true, renew: true },
  }),
  row({
    id: 'landlord-sign',
    contractKind: null,
    displayStatus: '待签字',
    signedAt: null,
    rowActions: { ...closed, sign: true, checkout: true, renew: true },
  }),
  row({
    id: 'landlord-paper-unuploaded',
    contractKind: 'NON_LEASE',
    displayStatus: '合约中',
    contractType: 'PAPER_ARCHIVE',
    isUploaded: false,
    counterpartyNameSnapshot: '测试-勿用 未上传纸质',
    rentPrice: '***',
    depositMoney: '***',
    rowActions: { ...closed, view: true, checkout: true, renew: true },
  }),
  row({
    id: 'landlord-settled',
    displayStatus: '已退房',
    contractType: 'PAPER_ARCHIVE',
    isUploaded: false,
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

function lastListQuery(): URLSearchParams {
  return new URLSearchParams(lastListCall().split('?')[1] ?? '');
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

describe('房东合同列表对齐 F2', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    calls.length = 0;
    notices.length = 0;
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
            onNotice={(message) => notices.push(message)}
            onError={() => undefined}
          />
        </Harness>,
      );
    });
    await settle();
  }

  function rowByText(...parts: string[]): HTMLTableRowElement {
    const found = Array.from(host.querySelectorAll('tbody tr')).find((el) => parts.every((p) => el.textContent?.includes(p)));
    if (!found) throw new Error(`找不到行 ${parts.join('/')}`);
    return found as HTMLTableRowElement;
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

  it('状态说明弹窗逐条锁定 F2 原文，无将搬入', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '状态说明').click();
    });
    const lines = Array.from(host.querySelectorAll('[role="dialog"] li')).map((el) => el.textContent);
    expect(lines).toEqual([
      '待签字：未生成合同或合同还未签字(仅电子合同)',
      '合约中：合约进行中',
      '将到期：合约剩余时间等于小于30天(不含今日)',
      '已到期：合约已到期但还未退房',
      '已退房：已办理退房',
      '已被续约：当前合约进行了续约操作',
      '房源已删除：当前合同关联的房源在回收站执行了删除',
    ]);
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
    const cells = Array.from(host.querySelectorAll('tbody tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim()),
    );
    expect(cells[0]?.[2]).toBe('租赁合同');
    expect(cells[0]?.[3]).toBe('电子合同');
    expect(cells[0]?.[11]).toBe('2026-11-26');
    expect(cells[0]?.[12]).toBe('2026-11-27');
    expect(cells[0]?.[13]).toBe('整租');
    expect(cells[2]?.[2]).toBe('非租赁合同');
    expect(cells[2]?.[3]).toBe('纸质合同');
    expect(cells[2]?.[8]).toBe('***');
    expect(cells[2]?.[9]).toBe('***');
  });

  it('点合约中 tab 会带上 tabStatus=合约中', async () => {
    await mount();
    await act(async () => {
      buttonByText(host, '合约中(4)').click();
    });
    await settle();
    expect(lastListQuery().get('tabStatus')).toBe('合约中');
  });

  it('筛选值按 F2 枚举接线，重置后回到合同开始并清空', async () => {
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
    await pick('合同类型', '纸质合同');
    await pick('合同性质', '续签');
    await pick('日期类型', '合同结束');
    await pick('合同种类', '租赁合同');
    await pick('是否上传', '未上传');
    await pick('是否签字', '已签字');
    await pick('合同到期排序', '从近到远');
    await pick('店面', '全选');
    await settle();
    expect(lastListQuery().get('storeId')).toBeNull();
    await pick('店面', '测试-勿用 门店A');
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
    const q = lastListQuery();
    expect(q.get('businessType')).toBe('WHOLE');
    expect(q.get('contractType')).toBe('PAPER_ARCHIVE');
    expect(q.get('contractNature')).toBe('RENEWAL');
    expect(q.get('dateType')).toBe('END');
    expect(q.get('contractKind')).toBe('LEASE');
    expect(q.get('isUploaded')).toBe('false');
    expect(q.get('isSigned')).toBe('true');
    expect(q.get('storeId')).toBe('store-a');
    expect(q.get('expireSort')).toBe('asc');
    expect(q.get('keyword')).toBe('门牌甲');
    expect(q.get('page')).toBe('1');
    expect(q.get('pageSize')).toBe('20');
    await act(async () => {
      buttonByText(host, '重置').click();
    });
    await settle();
    const cleared = lastListQuery();
    expect(cleared.get('businessType')).toBeNull();
    expect(cleared.get('contractType')).toBeNull();
    expect(cleared.get('contractNature')).toBeNull();
    expect(cleared.get('dateType')).toBe('START');
    expect(cleared.get('contractKind')).toBeNull();
    expect(cleared.get('isUploaded')).toBeNull();
    expect(cleared.get('isSigned')).toBeNull();
    expect(cleared.get('storeId')).toBeNull();
    expect(cleared.get('expireSort')).toBeNull();
    expect(cleared.get('keyword')).toBeNull();
  });

  it('筛选下拉逐项锁定 F2 原文，合同种类按原文铺出且标待采集', async () => {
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
    expect(await open('合同类型')).toEqual(['请选择', '电子合同', '纸质合同']);
    expect(await open('合同性质')).toEqual(['请选择', '新签', '续签']);
    expect(await open('日期类型')).toEqual(['合同开始', '合同结束']);
    expect(await open('合同种类')).toEqual(['请选择', '租赁合同', '非租赁合同']);
    expect(await open('店面')).toEqual(['请选择', '全选', '测试-勿用 门店A']);
    expect(await open('是否上传')).toEqual(['请选择', '已上传', '未上传']);
    expect(await open('是否签字')).toEqual(['请选择', '已签字', '未签字']);
    expect(await open('合同到期排序')).toEqual(['请选择', '从近到远', '从远到近']);
    expect(host.querySelector('[aria-label="合同类别"]')).toBeNull();
    expect(host.querySelector('input[aria-label="开始日期"]')).toBeInstanceOf(HTMLInputElement);
    expect(host.querySelector('input[aria-label="结束日期"]')).toBeInstanceOf(HTMLInputElement);
    expect(host.querySelector('input[aria-label="合同开始起"]')).toBeNull();
    expect(host.querySelector('input[aria-label="合同开始止"]')).toBeNull();
    const kindFilter = host.querySelector('[aria-label="合同种类"]')?.closest('label');
    expect(kindFilter?.getAttribute('data-filter-pending')).toBe('true');
    expect(kindFilter?.getAttribute('title')).toBe('选项已按 F2 铺出，筛选能力待采集');
    expect(lastListQuery().get('dateType')).toBe('START');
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
    expect(exportPath.startsWith('/api/v1/contracts/export?')).toBe(true);
    const exported = new URLSearchParams(exportPath.split('?')[1] ?? '');
    expect(exported.get('tabStatus')).toBe('合约中');
    expect(exported.get('dateType')).toBe('START');
    expect(exported.has('page')).toBe(false);
    expect(exported.has('pageSize')).toBe(false);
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

  it('合同类型仍按媒介；合同种类有值用中文，NULL 和旧响应缺键沿用占位', async () => {
    await mount();
    const cellsOf = (parts: string[]) => {
      const tr = rowByText(...parts);
      return Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim());
    };
    expect(cellsOf(['合约中', '测试-勿用 房东A'])[3]).toBe('电子合同');
    expect(cellsOf(['未上传纸质'])[3]).toBe('纸质合同');
    const kinds = Array.from(host.querySelectorAll('tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td'))[2]?.textContent?.trim());
    expect(kinds).toEqual(['租赁合同', '待采集', '非租赁合同', '待采集', '待采集', '待采集']);
  });

  it('未上传纸质行没有查看，主按钮上传，更多为上传/退房/续约/更多', async () => {
    await mount();
    const paper = rowByText('未上传纸质');
    const paperButtons = Array.from(paper.querySelectorAll('button')).map((el) => el.textContent?.trim());
    expect(paperButtons).toEqual(['上传', '更多']);
    expect(paperButtons.includes('查看')).toBe(false);
    await act(async () => {
      buttonByText(paper, '更多').click();
    });
    const menu = document.querySelector('[data-row-menu]');
    expect(menu).toBeInstanceOf(HTMLElement);
    const items = Array.from(menu?.querySelectorAll('button') ?? []).map((el) => el.textContent?.trim());
    expect(items).toEqual(['上传', '退房', '续约', '更多']);
    await act(async () => {
      const more = Array.from(menu?.querySelectorAll('button') ?? []).find((el) => el.textContent?.trim() === '更多');
      (more as HTMLButtonElement).click();
    });
    expect(notices).toEqual(['更多操作待采集']);
  });

  it('行操作按显示态区分，遮蔽金额不出现 NaN', async () => {
    await mount();
    const signRow = rowByText('待签字');
    expect(Array.from(signRow.querySelectorAll('button')).map((el) => el.textContent?.trim())).toEqual(['签字', '更多']);
    const active = rowByText('合约中', '测试-勿用 房东A');
    expect(Array.from(active.querySelectorAll('button')).map((el) => el.textContent?.trim())).toEqual(['查看', '更多']);
    const settled = rowByText('已退房');
    const settledButtons = Array.from(settled.querySelectorAll('button')).map((el) => el.textContent?.trim());
    expect(settledButtons).toEqual(['上传', '更多']);
    const cells = Array.from(settled.querySelectorAll('td')).map((td) => td.textContent?.trim());
    expect(cells[8]).toBe('***');
    expect(cells.some((c) => c?.includes('NaN'))).toBe(false);
  });

  it('上传合同弹窗原文、格式限制与确认未接入', async () => {
    await mount();
    const paper = rowByText('未上传纸质');
    await act(async () => {
      buttonByText(paper, '上传').click();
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

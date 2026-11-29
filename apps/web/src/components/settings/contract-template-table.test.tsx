// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONTRACT_TEMPLATE_COLUMN_HEADERS,
  CONTRACT_TEMPLATE_WARM_TIP,
  ContractTemplateTable,
  ELECTRONIC_TEMPLATE_COLUMNS,
  PAPER_TEMPLATE_COLUMNS,
  formatContractCategory,
  formatContractKind,
  formatTrustType,
  shouldRequestTemplateList,
  templateColumnHeaders,
  type ContractTemplateRow,
} from './contract-template-table';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row: ContractTemplateRow = {
  id: 'tpl-1',
  templateName: '测试-勿用 标准模板',
  categoryLabel: '电子合同',
  applicableStoreLabel: '全部',
  houseTypeCode: null,
  contractKindLabel: '标准',
  legalSubjectName: null,
  businessType: 'WHOLE',
  rentType: 'TENANT_RECEIVABLE',
  trustType: 1,
  templateContentHtml: '<p>{{counterpartyName}}</p>',
  stampPersonOnly: false,
  isActive: true,
};

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name) as HTMLButtonElement | undefined;
}

function renderTable(canManage: boolean, rows: ContractTemplateRow[] = [row], variant?: 'ELECTRONIC' | 'PAPER') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const handlers = {
    onPreview: vi.fn(),
    onEdit: vi.fn(),
    onStamp: vi.fn(),
    onMore: vi.fn(),
  };
  act(() => {
    root.render(
      <ContractTemplateTable
        rows={rows}
        canManage={canManage}
        variant={variant}
        onPreview={handlers.onPreview}
        onEdit={handlers.onEdit}
        onStamp={handlers.onStamp}
        onMore={handlers.onMore}
      />,
    );
  });
  return { container, root, handlers };
}

describe('合同模板表', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('电子合同列头顺序与 F3 原文一致，行内按钮齐备', () => {
    const view = renderTable(true);
    ({ container, root } = view);
    expect(ELECTRONIC_TEMPLATE_COLUMNS).toEqual([
      '合同类别',
      '模板名称',
      '适用店面',
      '房屋类型',
      '合同种类',
      '合同主体',
      '业务类型',
      '托管类型',
      '操作',
    ]);
    expect([...ELECTRONIC_TEMPLATE_COLUMNS]).toEqual([...CONTRACT_TEMPLATE_COLUMN_HEADERS]);
    expect(templateColumnHeaders('ELECTRONIC')).toEqual(ELECTRONIC_TEMPLATE_COLUMNS);
    expect(templateColumnHeaders('PAPER')).toEqual(PAPER_TEMPLATE_COLUMNS);
    const headers = Array.from(container!.querySelectorAll('th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([...ELECTRONIC_TEMPLATE_COLUMNS]);
    const rowCells = Array.from(container!.querySelectorAll('[data-testid="contract-template-table"] tbody tr:first-child td')).map((cell) => cell.textContent?.trim());
    expect(rowCells.slice(0, 8)).toEqual([
      '租客',
      '测试-勿用 标准模板',
      '全部',
      '—',
      '待核',
      '—',
      '整租',
      '待核',
    ]);
    expect(formatTrustType(null)).toBe('—');
    expect(formatTrustType(1)).toBe('待核');
    expect(formatContractCategory('TENANT_RECEIVABLE')).toBe('租客');
    expect(formatContractCategory('LANDLORD_PAYABLE')).toBe('房东');
    expect(formatContractCategory(null)).toBe('待核');
    expect(formatContractKind()).toBe('待核');
    expect(shouldRequestTemplateList('DEPOSIT')).toBe(false);
    expect(shouldRequestTemplateList('ELECTRONIC')).toBe(true);
    expect(shouldRequestTemplateList('PAPER')).toBe(true);
    act(() => {
      buttonByText(container!, '预览')?.click();
    });
    expect(view.handlers.onPreview).toHaveBeenCalledWith(row);
    expect(buttonByText(container!, '修改')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '盖章设置')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '更多')).toBeInstanceOf(HTMLButtonElement);
  });

  it('纸质合同列头去掉合同种类与合同主体，空态用 F3 暂无数据', () => {
    const view = renderTable(true, [], 'PAPER');
    ({ container, root } = view);
    expect(PAPER_TEMPLATE_COLUMNS).toEqual([
      '合同类别',
      '模板名称',
      '适用店面',
      '房屋类型',
      '业务类型',
      '托管类型',
      '操作',
    ]);
    const headers = Array.from(container!.querySelectorAll('th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([...PAPER_TEMPLATE_COLUMNS]);
    expect(container!.querySelector('[data-testid="contract-template-table"] tbody td')?.textContent?.trim()).toBe('暂无数据');
    expect(container!.textContent?.includes('暂无合同模板')).toBe(false);
  });

  it('无设置权限时不渲染修改、盖章设置和更多', () => {
    const view = renderTable(false);
    ({ container, root } = view);
    expect(buttonByText(container!, '预览')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '修改')).toBeUndefined();
    expect(buttonByText(container!, '盖章设置')).toBeUndefined();
    expect(buttonByText(container!, '更多')).toBeUndefined();
  });

  it('温馨提醒原文逐字锁定', () => {
    expect(CONTRACT_TEMPLATE_WARM_TIP).toBe(
      '温馨提醒：传统纸质合同浪费纸张，运营成本高昂，电子合同可为你节约费用成本，降低75%运营费，且电子合同能提高档案管理效率，减少传统公司合同文档扫描的过程，可直接下载存储，建议你使用电子合同。',
    );
  });
});

// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONTRACT_TEMPLATE_COLUMN_HEADERS,
  ContractTemplateTable,
  formatTrustType,
  shouldRequestTemplateList,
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
  trustType: null,
  templateContentHtml: '<p>{{counterpartyName}}</p>',
  stampPersonOnly: false,
  isActive: true,
};

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name) as HTMLButtonElement | undefined;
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

  it('列头顺序与原文一致，空店面显示全部', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const onPreview = vi.fn();
    act(() => {
      root?.render(
        <ContractTemplateTable
          rows={[row]}
          canManage
          onPreview={onPreview}
          onEdit={() => undefined}
          onStamp={() => undefined}
          onMore={() => undefined}
        />,
      );
    });
    const headers = Array.from(container.querySelectorAll('th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([...CONTRACT_TEMPLATE_COLUMN_HEADERS]);
    expect(container.textContent).toContain('全部');
    expect(container.textContent).toContain('测试-勿用 标准模板');
    expect(formatTrustType(null)).toBe('—');
    expect(shouldRequestTemplateList('DEPOSIT')).toBe(false);
    expect(shouldRequestTemplateList('ELECTRONIC')).toBe(true);
    expect(shouldRequestTemplateList('PAPER')).toBe(true);
    act(() => {
      buttonByText(container!, '预览')?.click();
    });
    expect(onPreview).toHaveBeenCalledWith(row);
    expect(buttonByText(container!, '修改')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '盖章设置')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '更多')).toBeInstanceOf(HTMLButtonElement);
  });

  it('无设置权限时不渲染修改、盖章设置和更多', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <ContractTemplateTable
          rows={[row]}
          canManage={false}
          onPreview={() => undefined}
          onEdit={() => undefined}
          onStamp={() => undefined}
          onMore={() => undefined}
        />,
      );
    });
    expect(buttonByText(container, '预览')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container, '修改')).toBeUndefined();
    expect(buttonByText(container, '盖章设置')).toBeUndefined();
    expect(buttonByText(container, '更多')).toBeUndefined();
  });
});

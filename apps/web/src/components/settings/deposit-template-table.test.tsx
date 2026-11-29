// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEPOSIT_TEMPLATE_BODY_HEAD,
  DEPOSIT_TEMPLATE_BODY_TAIL,
  DEPOSIT_TEMPLATE_COLUMNS,
  DEPOSIT_TEMPLATE_FUNCTION_NOTE,
  DEPOSIT_TEMPLATE_VARIABLES,
  DepositTemplateTable,
  type DepositTemplateRow,
} from './deposit-template-table';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rows: DepositTemplateRow[] = [{
  id: 'deposit-1',
  receiptName: '测试-勿用 定金收条',
  businessType: '通用',
  receiptType: '定金收条',
  contentText: '今收到#租客姓名#交来租赁#房源地址#，定金#定金金额#元',
  applicableStoreLabel: '测试-勿用 店面',
}];

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name) as HTMLButtonElement | undefined;
}

describe('电子定金模板表', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('列名、行内按钮与 F3 原文一致，并有权限门禁', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const onPreview = vi.fn();
    act(() => {
      root?.render(
        <DepositTemplateTable
          rows={rows}
          canManage
          onPreview={onPreview}
          onEdit={() => undefined}
          onDelete={() => undefined}
        />,
      );
    });
    expect(DEPOSIT_TEMPLATE_COLUMNS).toEqual([
      '定金收条名称',
      '业务类型',
      '收条类型',
      '模板内容',
      '适用店面',
      '操作',
    ]);
    const headers = Array.from(container.querySelectorAll('th')).map((cell) => cell.textContent?.trim());
    expect(headers).toEqual([...DEPOSIT_TEMPLATE_COLUMNS]);
    const firstCells = Array.from(container.querySelectorAll('[data-testid="deposit-template-table"] tbody tr:first-child td')).map((cell) => cell.textContent?.trim());
    expect(firstCells.slice(0, 5)).toEqual([
      '测试-勿用 定金收条',
      '通用',
      '定金收条',
      '今收到#租客姓名#交来租赁#房源地址#，定金#定金金额#元',
      '测试-勿用 店面',
    ]);
    act(() => {
      buttonByText(container!, '预览')?.click();
    });
    expect(onPreview).toHaveBeenCalledWith(rows[0]);
    expect(buttonByText(container!, '修改模板')).toBeInstanceOf(HTMLButtonElement);
    expect(buttonByText(container!, '删除')).toBeInstanceOf(HTMLButtonElement);
  });

  it('无设置权限时不渲染修改模板和删除', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <DepositTemplateTable
          rows={[]}
          canManage={false}
          onPreview={() => undefined}
          onEdit={() => undefined}
          onDelete={() => undefined}
        />,
      );
    });
    expect(container.querySelector('[data-testid="deposit-template-table"] tbody td')?.textContent?.trim()).toBe('暂无数据');
    expect(buttonByText(container, '预览')).toBeUndefined();
    expect(buttonByText(container, '修改模板')).toBeUndefined();
    expect(buttonByText(container, '删除')).toBeUndefined();
  });

  it('变量与功能说明原文逐字锁定', () => {
    expect(DEPOSIT_TEMPLATE_VARIABLES).toEqual([
      '#租客姓名#',
      '#房源地址#',
      '#定金金额#',
      '#定金大写#',
      '#租金#',
      '#租金单位#',
      '#租金大写#',
      '#押金#',
      '#押金大写#',
      '#缴费方式#',
      '#其他付费#',
      '#租赁期限#',
      '#合同起算#',
      '#定金有效期#',
    ]);
    expect(DEPOSIT_TEMPLATE_BODY_HEAD).toBe('今收到#租客姓名#交来租赁#房源地址#， 定金#定金金额#元（大写：#定金大写#），约定该房屋租金为…');
    expect(DEPOSIT_TEMPLATE_BODY_TAIL).toBe('若#租客姓名#因自身原因放弃承担或逾期未来签订正式租赁合同,定金不退');
    expect(DEPOSIT_TEMPLATE_FUNCTION_NOTE).toBe(
      '员工在需要收取租客定金的时候先在手机端录入定金信息，然后让租客在手机上签字并发送电子定金收条给租客，目的既是给租客一个凭据，也是与租客确认了定金约定的内容，避免租客耍赖。开通在线支付功能的客户还可以实现线上扫码交定金功能，有效避免员工线下收款。详情可咨询客服电话：400-640-1818。',
    );
  });
});

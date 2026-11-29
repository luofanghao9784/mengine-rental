// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApplicationsTab } from './applications-tab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const APPLICATION_TAB_LABELS = ['考勤类申请', '报销类申请', '采购类申请', '其他申请', '请假申请报表'];

const REIMBURSE_COLUMNS = [
  '店面',
  '房源编号',
  '申请人',
  '物业地址',
  '管家',
  '报销名称',
  '报销种类',
  '原因',
  '备注',
  '提交时间',
  '报销金额',
  '审批',
  '其他操作',
];

const REIMBURSE_SUMMARY = '审核通过报销 0元 / 未审核报销 0元 / 未通过报销 0元 / 总报销金额 0元';

function buttonByText(scope: ParentNode, name: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name);
  if (!found) throw new Error(`找不到按钮：${name}`);
  return found as HTMLButtonElement;
}

function maybeButtonByText(scope: ParentNode, name: string): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find((el) => el.textContent?.trim() === name) as HTMLButtonElement | undefined;
}

function texts(scope: ParentNode, selector: string): string[] {
  return Array.from(scope.querySelectorAll(selector)).map((el) => el.textContent?.trim() ?? '');
}

function divText(scope: ParentNode, text: string): string {
  const found = Array.from(scope.querySelectorAll('div')).find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`找不到文本：${text}`);
  return found.textContent?.trim() ?? '';
}

function spanText(scope: ParentNode, text: string): string {
  const found = Array.from(scope.querySelectorAll('span')).find((el) => el.textContent?.trim() === text);
  if (!found) throw new Error(`找不到文本：${text}`);
  return found.textContent?.trim() ?? '';
}

function Harness({ onNotify }: { onNotify: (msg: string) => void }) {
  const [message, setMessage] = useState('');
  return (
    <>
      <ApplicationsTab
        onNotify={(msg) => {
          onNotify(msg);
          setMessage(msg);
        }}
      />
      <div data-testid="notify-banner">{message}</div>
    </>
  );
}

describe('申请管理 F5-2 只读骨架', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  function renderTab(onNotify: Mock = vi.fn()): Mock {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<Harness onNotify={onNotify} />);
    });
    return onNotify;
  }

  it('五个入口按 F5-2 顺序铺出，默认停留在考勤空态', () => {
    renderTab();

    expect(texts(container!, 'button')).toEqual(APPLICATION_TAB_LABELS);
    expect(divText(container!, '暂无考勤类申请记录')).toBe('暂无考勤类申请记录');
    expect(spanText(container!, '本页签仅展示已采入口与空列表')).toBe('本页签仅展示已采入口与空列表');
  });

  it('报销类申请按 F5-2 列名、空态与底栏金额铺出，不触发待采集提示', () => {
    const onNotify = renderTab();

    act(() => {
      buttonByText(container!, '报销类申请').click();
    });

    expect(texts(container!, 'table thead th')).toEqual(REIMBURSE_COLUMNS);
    expect(container!.querySelector('table tbody td')?.textContent?.trim()).toBe('列表中无数据存在！');
    expect(spanText(container!, REIMBURSE_SUMMARY)).toBe(REIMBURSE_SUMMARY);
    expect(onNotify.mock.calls).toEqual([]);
  });

  it('采购类申请、其他申请、请假申请报表点击后提示待采集并出现在页面', () => {
    const onNotify = renderTab();

    for (const label of ['采购类申请', '其他申请', '请假申请报表']) {
      onNotify.mockClear();
      act(() => {
        buttonByText(container!, label).click();
      });
      expect(onNotify.mock.calls.at(-1)).toEqual([`${label}待采集`]);
      expect(container!.querySelector('[data-testid="notify-banner"]')?.textContent).toBe(`${label}待采集`);
      expect(divText(container!, `${label}待采集`)).toBe(`${label}待采集`);
    }
  });

  it('不出现发起新申请、通过、驳回、撤回、删除、导出等操作按钮', () => {
    renderTab();

    expect(texts(container!, 'button')).toEqual(APPLICATION_TAB_LABELS);
    for (const name of ['发起新申请', '通过', '驳回', '撤回', '删除', '导出', '导出报表']) {
      expect(maybeButtonByText(container!, name)).toBeUndefined();
    }
  });
});

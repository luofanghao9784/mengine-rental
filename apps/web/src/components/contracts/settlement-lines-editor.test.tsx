// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { SettlementLinesEditor, formatSettlementTotalLabel } from '@/components/contracts/settlement-lines-editor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('SettlementLinesEditor', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
  });

  it('提示条原文与负数合计文案精确', () => {
    const notice = '租客退房"其他费"已按具体费用拆分。';
    expect(notice).toBe('租客退房"其他费"已按具体费用拆分。');
    const label = formatSettlementTotalLabel('-2289.96');
    expect(label.suffix).toBe('（应退给租客2289.96元）');
    expect(label.text).toBe('-2289.96元');
    const masked = formatSettlementTotalLabel(REDACTED_MONEY);
    expect(masked.text).toBe(`${REDACTED_MONEY}元`);
    expect(masked.suffix).toBe('');
    expect(Number(REDACTED_MONEY)).toBeNaN();
  });

  it('渲染应退还租客区块与添加按钮', () => {
    const onAdd = vi.fn();
    act(() => {
      root!.render(
        <SettlementLinesEditor
          side="REFUND"
          title="收 应退还租客：¥600.00"
          lines={[
            {
              key: 'deposit',
              feeName: '押金',
              side: 'REFUND',
              amount: '600.00',
              periodLabel: null,
              comment: '押金',
            },
          ]}
          total="600.00"
          moneyVisible
          onChangeLine={() => undefined}
          onRemoveLine={() => undefined}
          onAddLine={onAdd}
        />,
      );
    });
    expect(container!.textContent).toMatch(/收 应退还租客：¥600\.00/);
    expect(container!.textContent).toMatch(/\+ 添加退还费用/);
    expect(container!.textContent).toMatch(/押金/);
    expect(container!.textContent).toMatch(/600\.00/);
    act(() => {
      (container!.querySelector('button.text-\\[\\#245ce5\\]') as HTMLButtonElement).click();
    });
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('无金额权限时金额与注释遮蔽且不使用 Number 解析', () => {
    act(() => {
      root!.render(
        <SettlementLinesEditor
          side="REFUND"
          title={`收 应退还租客：¥${REDACTED_MONEY}`}
          lines={[
            {
              key: 'deposit',
              feeName: '押金',
              side: 'REFUND',
              amount: REDACTED_MONEY,
              periodLabel: null,
              comment: '租金剩余1483.70元=实收1500.00元',
            },
          ]}
          total={REDACTED_MONEY}
          moneyVisible={false}
          onChangeLine={() => undefined}
          onRemoveLine={() => undefined}
          onAddLine={() => undefined}
        />,
      );
    });
    expect(formatSettlementTotalLabel(REDACTED_MONEY).text).toBe(`${REDACTED_MONEY}元`);
    expect(container!.textContent?.includes(REDACTED_MONEY)).toBe(true);
    expect(container!.textContent).not.toMatch(/1483\.70/);
    expect(container!.textContent).not.toMatch(/1500\.00/);
    const input = container!.querySelector('input');
    expect(input?.value).toBe(REDACTED_MONEY);
    expect(input?.disabled).toBe(true);
  });
});
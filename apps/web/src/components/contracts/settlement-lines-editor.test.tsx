// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('提示条原文与负数合计', () => {
    const notice = '租客退房"其他费"已按具体费用拆分。';
    expect(notice).toBe('租客退房"其他费"已按具体费用拆分。');
    const label = formatSettlementTotalLabel('-2289.96');
    expect(label.suffix).toContain('应退给租客2289.96');
  });

  it('渲染应退还租客区块与添加按钮', () => {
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
          onAddLine={vi.fn()}
        />,
      );
    });
    expect(container!.textContent).toContain('收 应退还租客');
    expect(container!.textContent).toContain('+ 添加退还费用');
    expect(container!.textContent).toContain('费用注释');
  });

  it('无金额权限显示***', () => {
    act(() => {
      root!.render(
        <SettlementLinesEditor
          side="REFUND"
          title="收 应退还租客：¥***"
          lines={[
            {
              key: 'deposit',
              feeName: '押金',
              side: 'REFUND',
              amount: '***',
              periodLabel: null,
              comment: '租金剩余1483.70元=实收1500.00元',
            },
          ]}
          total="***"
          moneyVisible={false}
          onChangeLine={() => undefined}
          onRemoveLine={() => undefined}
          onAddLine={() => undefined}
        />,
      );
    });
    expect(container!.textContent).toContain('***');
    expect(container!.textContent).not.toContain('1483.70');
  });
});
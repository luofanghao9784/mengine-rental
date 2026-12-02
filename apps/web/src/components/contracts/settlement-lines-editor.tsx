'use client';

import React from 'react';
import { Trash2 } from 'lucide-react';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';

export type SettlementLineSide = 'REFUND' | 'DEDUCT';

export interface SettlementLineRow {
  key: string;
  feeName: string;
  side: SettlementLineSide;
  amount: string;
  periodLabel: string | null;
  comment: string;
  manuallyEdited?: boolean;
}

export interface SettlementLinesEditorProps {
  side: SettlementLineSide;
  title: string;
  lines: SettlementLineRow[];
  total: string;
  moneyVisible: boolean;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  onChangeLine: (line: SettlementLineRow, patch: Partial<SettlementLineRow>) => void;
  onRemoveLine: (key: string) => void;
  onAddLine: () => void;
}

export function SettlementLinesEditor({
  side,
  title,
  lines,
  total,
  moneyVisible,
  collapsed,
  onToggleCollapsed,
  onChangeLine,
  onRemoveLine,
  onAddLine,
}: SettlementLinesEditorProps) {
  const displayTotal = moneyVisible ? total : REDACTED_MONEY;
  const lastLine = lines.length === 1;
  return (
    <div className="rounded-[12px] border border-[#dce4ec]">
      <button
        type="button"
        className="flex w-full items-center justify-between px-3 py-2 text-left text-[13px] font-semibold text-[#191b2e]"
        onClick={onToggleCollapsed}
      >
        <span>
          {title}：¥{displayTotal}
        </span>
      </button>
      {!collapsed && (
        <div className="border-t border-[#dce4ec] px-3 pb-3">
          <div className="grid grid-cols-[1.2fr,0.7fr,1fr,0.7fr,1.4fr,32px] gap-1 py-2 text-[11px] font-medium text-[#647189]">
            <span>费用名</span>
            <span>合计</span>
            <span>账期</span>
            <span>金额（元）</span>
            <span>费用注释</span>
            <span />
          </div>
          {lines.map((line) => (
            <div
              key={line.key}
              className="mb-1 grid grid-cols-[1.2fr,0.7fr,1fr,0.7fr,1.4fr,32px] gap-1 text-[12px]"
            >
              <span className="truncate">{line.feeName}</span>
              <span className="font-mono">{moneyVisible ? line.amount : REDACTED_MONEY}</span>
              <span className="truncate text-[#647189]">{line.periodLabel || '—'}</span>
              <input
                disabled={!moneyVisible}
                value={moneyVisible ? line.amount : REDACTED_MONEY}
                onChange={(e) =>
                  onChangeLine(line, {
                    amount: e.target.value,
                    manuallyEdited: true,
                    comment: `${line.comment.replace(/（手改）$/, '')}（手改）`,
                  })
                }
                className="h-[30px] rounded border border-[#dce4ec] px-1.5 font-mono"
              />
              <span className="truncate text-[#647189]" title={line.comment}>
                {moneyVisible ? line.comment : line.comment.replace(/\d+(?:\.\d+)?/g, REDACTED_MONEY)}
              </span>
              <button
                type="button"
                aria-label={`删除结算行：${line.feeName}`}
                className="text-[#a43e42] disabled:opacity-40"
                disabled={!moneyVisible || lastLine}
                onClick={() => onRemoveLine(line.key)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          {moneyVisible && lastLine && (
            <p className="text-[11px] text-[#647189]">最后一行不能删除，如不计入结算可将金额改为 0。</p>
          )}
          <button
            type="button"
            disabled={!moneyVisible}
            onClick={onAddLine}
            className="mt-2 text-[12px] text-[#245ce5] hover:underline disabled:text-[#9aa7b8]"
          >
            {side === 'REFUND' ? '+ 添加退还费用' : '+ 添加应扣费用'}
          </button>
        </div>
      )}
    </div>
  );
}

export function formatSettlementTotalLabel(displayTotal: string): { text: string; suffix: string } {
  if (displayTotal === REDACTED_MONEY) {
    return { text: `${REDACTED_MONEY}元`, suffix: '' };
  }
  const n = Number(displayTotal);
  if (!Number.isFinite(n)) return { text: displayTotal, suffix: '' };
  if (n < 0) {
    return { text: `${displayTotal}元`, suffix: `（应退给租客${Math.abs(n).toFixed(2)}元）` };
  }
  if (n > 0) {
    return { text: `${displayTotal}元`, suffix: '（租客还需补交）' };
  }
  return { text: '0.00元', suffix: '' };
}

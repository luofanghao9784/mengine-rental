'use client';

import React from 'react';

export interface WorkOrderSummaryBarProps {
  kind: 'REPAIR' | 'CLEANING';
  wechatCount: number;
  staffReportCount: number;
  collectCost: string;
  partsCost: string;
  selectedCount: number;
  canManage: boolean;
  onConfirmDelete: () => void;
}

function moneyText(amount: string): string {
  return `${amount}元`;
}

export function WorkOrderSummaryBar({
  kind,
  wechatCount,
  staffReportCount,
  collectCost,
  partsCost,
  selectedCount,
  canManage,
  onConfirmDelete,
}: WorkOrderSummaryBarProps) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-[12px] text-[#526077] tabular-nums" data-testid="work-order-summary-bar">
      {kind === 'CLEANING' && (
        <button
          type="button"
          data-testid="cleaning-confirm-delete"
          disabled={!canManage || selectedCount === 0}
          onClick={onConfirmDelete}
          className="inline-flex items-center rounded-[6px] border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-0.5 text-[11.5px] font-medium text-[#a43e42] disabled:cursor-not-allowed disabled:opacity-50"
        >
          确认删除
        </button>
      )}
      {kind === 'REPAIR' && selectedCount > 0 && canManage && (
        <button
          type="button"
          onClick={onConfirmDelete}
          className="inline-flex items-center rounded-[6px] border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-0.5 text-[11.5px] font-medium text-[#a43e42]"
        >
          批量删除 ({selectedCount})
        </button>
      )}
      {kind === 'REPAIR' ? (
        <>
          <span>
            微信报修：<strong data-testid="work-order-wechat-total" className="text-[#191b2e]">{wechatCount}</strong>条
          </span>
          <span className="text-[#c7cedb]">|</span>
          <span>
            员工报修：<strong data-testid="work-order-staff-total" className="text-[#191b2e]">{staffReportCount}</strong>条
          </span>
          <span className="text-[#c7cedb]">|</span>
          <span>
            收租客费：<strong data-testid="work-order-collect-total">{moneyText(collectCost)}</strong>
          </span>
          <span className="text-[#c7cedb]">|</span>
          <span>
            配件花费：<strong data-testid="work-order-parts-total">{moneyText(partsCost)}</strong>
          </span>
        </>
      ) : (
        <span>
          收租客费：<strong data-testid="work-order-collect-total">{moneyText(collectCost)}</strong>
        </span>
      )}
    </div>
  );
}

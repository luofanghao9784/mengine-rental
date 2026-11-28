'use client';

import React, { useState } from 'react';
import { apiRequest } from '@/lib/api';

export interface ArrearsMarkBadDebtDialogProps {
  open: boolean;
  billId: string;
  billCode: string;
  version: number;
  onClose: () => void;
  onSuccess: () => void;
  onError: (message: string) => void;
}

/** 标坏账：复用 PATCH /finance/bills/:id，不复制 updateBill。 */
export function ArrearsMarkBadDebtDialog({
  open,
  billId,
  billCode,
  version,
  onClose,
  onSuccess,
  onError,
}: ArrearsMarkBadDebtDialogProps) {
  const [remark, setRemark] = useState('');
  const [submitting, setSubmitting] = useState(false);
  if (!open) return null;

  const submit = async (isBadDebt: boolean) => {
    setSubmitting(true);
    onError('');
    try {
      await apiRequest(`/api/v1/finance/bills/${billId}`, {
        method: 'PATCH',
        body: {
          version,
          isBadDebt,
          badDebtRemark: remark || (isBadDebt ? `测试-勿用 欠款坏账标记` : null),
        },
      });
      onSuccess();
      onClose();
    } catch (err) {
      onError((err as Error).message || '更新坏账状态失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/35 p-4">
      <div className="w-full max-w-md rounded-[10px] border border-[#e5eaf2] bg-white p-4 shadow-xl">
        <h3 className="text-[14px] font-semibold text-[#191b2e]">坏账标记 · {billCode}</h3>
        <p className="mt-1 text-[12px] text-[#647189]">将账单标记为坏账后仍可在「坏账」筛选中查看。</p>
        <textarea
          value={remark}
          onChange={(e) => setRemark(e.target.value)}
          placeholder="欠款说明（可选）"
          className="mt-3 h-20 w-full rounded-[6px] border border-[#dce4ec] px-2.5 py-2 text-[12px] focus:border-[#245ce5] focus:outline-none"
        />
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="mw-btn-secondary h-[32px] px-3 text-[12px]" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className="mw-btn-secondary h-[32px] px-3 text-[12px]"
            onClick={() => void submit(false)}
            disabled={submitting}
          >
            撤销坏账
          </button>
          <button type="button" className="mw-btn-primary h-[32px] px-3 text-[12px]" onClick={() => void submit(true)} disabled={submitting}>
            确认标记坏账
          </button>
        </div>
      </div>
    </div>
  );
}
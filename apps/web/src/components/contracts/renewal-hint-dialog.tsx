'use client';

import React from 'react';

export interface RenewalHintData {
  creditRatingLabel: string;
  creditReportConnected: boolean;
  moveInDate: string | null;
  /** 续约起始日（原合同到期日次日）；无权限、不可续约或读取失败时为 null。 */
  renewalStartDate?: string | null;
  totalRentPayments: number;
  overdueCount: number;
  maxOverdueDays: number;
}

export function formatRenewalHintLine(hint: RenewalHintData): string {
  return `累计交租${hint.totalRentPayments}次【其中逾期${hint.overdueCount}次，最长逾期时间${hint.maxOverdueDays}天】`;
}

export function RenewalHintDialog({
  hint,
  tenantName,
  onClose,
  onContinue,
}: {
  hint: RenewalHintData;
  tenantName: string;
  onClose: () => void;
  onContinue: () => void;
}) {
  const moveIn = hint.moveInDate ?? '-';
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#191b2e]/45 p-4">
      <div className="w-full max-w-md rounded-[16px] bg-white p-5 shadow-2xl">
        <h4 className="text-[15px] font-semibold text-[#191b2e]">续租提示</h4>
        <div className="mt-3 space-y-2.5 text-[13px] text-[#3d4a5c]">
          <div className="flex flex-wrap items-center gap-2">
            <span>信用评级</span>
            <span className="font-medium text-[#191b2e]">{hint.creditRatingLabel}</span>
            <button type="button" disabled className="text-[#2d6cdf] opacity-60" title="未接入">
              查看信用报告（未接入）
            </button>
          </div>
          <p>
            该客户从 {moveIn} 入住至今
          </p>
          <p className="font-medium text-[#191b2e]">{formatRenewalHintLine(hint)}</p>
          <p className="text-[12px] text-[#7a8799]">租客：{tenantName}</p>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
            关闭
          </button>
          <button type="button" onClick={onContinue} className="mw-btn-primary px-3.5 py-2 text-[13px] font-medium">
            继续续约
          </button>
        </div>
      </div>
    </div>
  );
}
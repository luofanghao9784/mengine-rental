'use client';

import React from 'react';

/**
 * 全房通未采集的办理流程占位弹窗。
 *
 * 按本批硬性规则：没有采集到的表单只保留入口与「待采集」提示，
 * 不按帮助中心推断字段，也不渲染任何自拟输入框。
 */
export function PendingCollectionModal({
  flowName,
  onClose,
}: {
  flowName: string;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${flowName}待采集`}
        data-testid="pending-collection-modal"
        className="w-full max-w-md rounded-[20px] bg-white p-6 shadow-2xl"
      >
        <h3 className="text-[16px] font-semibold text-[#191b2e]">{flowName} — 待采集</h3>
        <p className="mt-3 text-[13px] leading-6 text-[#526077]">
          全房通「{flowName}」办理表单尚未采集，本页暂不提供录入字段，也不按帮助中心推断字段。
          待采集完成后再补表单；当前仅供确认菜单入口存在。
        </p>
        <p className="mt-2 rounded-[10px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[12px] text-[#9a5b10]">
          状态：待采集
        </p>
        <div className="mt-5 flex justify-end">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
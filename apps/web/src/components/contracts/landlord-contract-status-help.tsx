'use client';

import React from 'react';

/** spec:555-561，房东合同状态说明，一字不改。 */
export const LANDLORD_CONTRACT_STATUS_HELP_LINES = [
  '待签字：未生成合同或合同还未签字（仅电子合同）',
  '合约中：合约进行中',
  '将到期：合约剩余时间小于等于 30 天（不含今日）',
  '已到期：合约已到期但还未退房',
  '已退房：已办理退房',
  '已被续约：当前合约进行了续约操作',
  '房源已删除：当前合同关联的房源在回收站执行了删除',
] as const;

export function LandlordContractStatusHelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div role="dialog" aria-label="状态说明" className="w-full max-w-lg space-y-3 rounded-[16px] bg-white p-5 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">状态说明</h3>
        <ul className="space-y-1.5 text-[13px] leading-6 text-[#3b4459]">
          {LANDLORD_CONTRACT_STATUS_HELP_LINES.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <div className="flex justify-end">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
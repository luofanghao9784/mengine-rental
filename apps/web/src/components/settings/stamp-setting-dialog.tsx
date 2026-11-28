'use client';

import React, { useEffect, useState } from 'react';

export const STAMP_PERSON_HINT = '开启后，在企业签约时，只能由设置的盖章人进行签约。';

export function StampSettingDialog({
  open,
  templateName,
  stampPersonOnly,
  personMemberIds,
  onClose,
  onSave,
  error,
}: {
  open: boolean;
  templateName: string;
  stampPersonOnly: boolean;
  personMemberIds: string[];
  onClose: () => void;
  onSave: (input: { stampPersonOnly: boolean; personMemberIds: string[] }) => void;
  error?: string | null;
}) {
  const [enabled, setEnabled] = useState(stampPersonOnly);

  useEffect(() => {
    if (open) setEnabled(stampPersonOnly);
  }, [open, stampPersonOnly]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div className="w-full max-w-md space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
        <h3 className="text-[16px] font-semibold text-[#191b2e]">合同设置</h3>
        <p className="text-[12px] text-[#647189]">{templateName}</p>
        <label className="flex items-center justify-between rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] px-3 py-2 text-[13px]">
          <span className="font-medium text-[#191b2e]">企业盖章人设置</span>
          <input
            type="checkbox"
            aria-label="企业盖章人设置"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
        </label>
        <p className="text-[12px] leading-5 text-[#526077]">{STAMP_PERSON_HINT}</p>
        <p className="text-[12px] text-[#647189]">已设置盖章人 {personMemberIds.length} 人。盖章人选择待采集。</p>
        <p className="text-[12px] font-medium text-[#a43e42]">未接入</p>
        {error ? <p className="text-[12px] text-[#a43e42]">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className="mw-btn-secondary px-3.5 py-2 text-[12px]" onClick={onClose}>关闭</button>
          <button
            type="button"
            className="mw-btn-primary px-4 py-2 text-[12px]"
            onClick={() => onSave({ stampPersonOnly: enabled, personMemberIds })}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

'use client';

import React, { useEffect, useState } from 'react';

export const STAMP_PERSON_HINT = '开启后，在企业签约时，只能由设置的盖章人进行签约。';
export const ENTERPRISE_STAMP_DIALOG_TITLE = '企业盖章人设置';

export const TEMPLATE_STAMP_DIALOG_TITLE =
  '盖章设置（默认取最新一套房源进行信息植入，进行预览，暂无房源则不读取信息）';
export const TEMPLATE_STAMP_HINT = '可将印章拖放在您需要的位置';
export const TEMPLATE_STAMP_ITEMS = ['租客签字/印章', '公寓方印章'] as const;

/**
 * 旧的企业盖章人设置弹窗。F5-4 的模板「盖章设置」不是这一套形态，
 * 行内「盖章设置」已改为打开 ContractStampSettingsDialog。
 */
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
        <h3 className="text-[16px] font-semibold text-[#191b2e]">{ENTERPRISE_STAMP_DIALOG_TITLE}</h3>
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
        <p data-testid="stamp-person-hint" className="text-[12px] leading-5 text-[#526077]">{STAMP_PERSON_HINT}</p>
        <p data-testid="stamp-person-pending" className="text-[12px] text-[#647189]">已设置盖章人 {personMemberIds.length} 人。盖章人选择待采集。</p>
        <p data-testid="stamp-person-unconnected" className="text-[12px] font-medium text-[#a43e42]">未接入</p>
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

/**
 * F5-4 模板「盖章设置」：左侧合同预览，右侧拖放面板。
 * 确认只提示未接入，不写库、不假装保存了印章位置。
 */
export function ContractStampSettingsDialog({
  open,
  templateName,
  onClose,
  onNotice,
}: {
  open: boolean;
  templateName: string;
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div
        role="dialog"
        aria-label={TEMPLATE_STAMP_DIALOG_TITLE}
        className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-[16px] bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#e5eaf2] px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold leading-6 text-[#191b2e]">{TEMPLATE_STAMP_DIALOG_TITLE}</h3>
            <p className="truncate text-[11.5px] text-[#8b8fa3]">{templateName}</p>
          </div>
          <button
            type="button"
            aria-label="关闭盖章设置"
            onClick={onClose}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[18px] leading-none text-[#526077] hover:bg-[#f3f6fa]"
          >
            ×
          </button>
        </div>
        <div className="flex min-h-0 flex-1">
          <div data-testid="stamp-preview" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 border-r border-[#e5eaf2] bg-[#f3f6fa] px-6 text-center">
            <p className="text-[13px] font-medium text-[#3b4459]">合同预览待核</p>
            <p className="text-[12px] text-[#8b8fa3]">暂无房源时不读取信息，也不展示合同正文。</p>
          </div>
          <aside className="flex w-[280px] shrink-0 flex-col gap-3 p-4">
            <h4 data-testid="stamp-panel-title" className="text-[14px] font-semibold text-[#191b2e]">盖章设置</h4>
            <p data-testid="stamp-panel-hint" className="text-[12px] leading-5 text-[#526077]">{TEMPLATE_STAMP_HINT}</p>
            <div className="space-y-2">
              {TEMPLATE_STAMP_ITEMS.map((item) => (
                <div
                  key={item}
                  draggable
                  className="cursor-move rounded-[8px] border border-[#dce4ec] bg-[#f8fbff] px-3 py-2 text-[12px] text-[#191b2e]"
                >
                  {item}
                </div>
              ))}
            </div>
            <p data-testid="stamp-confirm-note" className="text-[12px] text-[#a43e42]">确认不写库，印章位置保存未接入。</p>
            <div className="mt-auto flex justify-end gap-2">
              <button
                type="button"
                className="mw-btn-secondary px-3.5 py-2 text-[12px]"
                onClick={() => onNotice('盖章设置未接入，未保存印章位置')}
              >
                确认
              </button>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

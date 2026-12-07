'use client';

import React from 'react';

const READONLY_TOOLBAR = [
  '目录',
  '缩小',
  '放大',
  '适应页面',
  '旋转',
  '文字',
  '批注',
  '撤销',
  '重做',
  '下载',
  '打印',
  '更多',
] as const;

/**
 * F1「查看」= 合同预览，里面是 PDF 阅读器，不是字段表单。
 * 本系统尚无合同 PDF 文件接口，因此仅铺已采到的只读工具栏；
 * 没有文件时显示空态并标「待核」，不编造合同字段详情。
 */
export function ContractPreviewDialog({
  open,
  fileUrl,
  contractNo,
  onClose,
  extraSlot,
}: {
  open: boolean;
  fileUrl?: string | null;
  contractNo?: string;
  onClose: () => void;
  /** 租客专用插槽（住建备案面板）；不传时预览行为与原来一致。 */
  extraSlot?: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div
        role="dialog"
        aria-label="合同预览"
        className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-[16px] bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#e5eaf2] px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">合同预览</h3>
            {contractNo && <p className="truncate text-[11.5px] text-[#8b8fa3]">{contractNo}</p>}
          </div>
          <button
            type="button"
            aria-label="关闭合同预览"
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-full text-[18px] leading-none text-[#526077] hover:bg-[#f3f6fa]"
          >
            ×
          </button>
        </div>
        <div data-contract-pdf-reader className="flex min-h-0 flex-1 flex-col bg-[#f3f6fa]">
          <div
            role="toolbar"
            aria-label="PDF 工具栏"
            className="flex flex-wrap items-center gap-1 border-b border-[#e5eaf2] bg-white px-3 py-1.5 text-[11.5px] text-[#647189]"
          >
            {READONLY_TOOLBAR.map((label) => (
              <button
                key={label}
                type="button"
                disabled
                title="只读展示，交互未接入"
                className="rounded-[6px] px-1.5 py-1 text-[#8b8fa3] disabled:cursor-not-allowed"
              >
                {label}
              </button>
            ))}
            <span className="ml-auto tabular-nums text-[#8b8fa3]">— / —</span>
            <span className="tabular-nums text-[#8b8fa3]">—%</span>
          </div>
          {fileUrl ? (
            <iframe title="合同 PDF" src={fileUrl} className="min-h-0 flex-1 bg-white" />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
              <p className="text-[13px] font-medium text-[#3b4459]">合同 PDF 文件待核，暂无可预览内容</p>
              <p className="text-[12px] text-[#8b8fa3]">
                当前接口未返回可预览的合同文件；此处不展示合同字段详情，也不提供下载、打印、批注。
              </p>
            </div>
          )}
        </div>
        {extraSlot && (
          <div className="max-h-[60%] shrink-0 overflow-y-auto overscroll-contain">{extraSlot}</div>
        )}
      </div>
    </div>
  );
}
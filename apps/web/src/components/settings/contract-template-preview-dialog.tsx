'use client';

import React from 'react';

export const TEMPLATE_PREVIEW_TITLE =
  '预览合同（默认取最新一套房源进行信息植入，进行预览，暂无房源则不读取信息）';

export const TEMPLATE_PREVIEW_TOOLBAR = [
  '侧栏',
  '页码',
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
 * F5-4 电子合同模板「预览」：只铺已采到的 PDF 阅读器形态。
 * 本系统尚无模板 PDF 文件接口，不编造合同正文；没有文件时只给待核空态。
 */
export function ContractTemplatePreviewDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div
        role="dialog"
        aria-label={TEMPLATE_PREVIEW_TITLE}
        className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-[16px] bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#e5eaf2] px-4 py-3">
          <h3 className="min-w-0 text-[14px] font-semibold leading-6 text-[#191b2e]">{TEMPLATE_PREVIEW_TITLE}</h3>
          <button
            type="button"
            aria-label="关闭模板预览"
            onClick={onClose}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[18px] leading-none text-[#526077] hover:bg-[#f3f6fa]"
          >
            ×
          </button>
        </div>
        <div data-template-pdf-reader className="flex min-h-0 flex-1 flex-col bg-[#f3f6fa]">
          <div
            role="toolbar"
            aria-label="模板 PDF 工具栏"
            className="flex flex-wrap items-center gap-1 border-b border-[#e5eaf2] bg-white px-3 py-1.5 text-[11.5px] text-[#647189]"
          >
            {TEMPLATE_PREVIEW_TOOLBAR.map((label) => (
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
          <div className="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
            <p data-testid="template-preview-empty" className="text-[13px] font-medium text-[#3b4459]">合同 PDF 文件待核，暂无可预览内容</p>
            <p className="text-[12px] text-[#8b8fa3]">
              当前接口未返回可预览的模板文件；此处不展示合同正文，也不提供下载、打印、批注。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

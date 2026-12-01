'use client';

import React, { useState } from 'react';
import { Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import { useSessionRequest } from '@/lib/use-session-request';
import { apiDownloadFile } from '@/lib/api';

interface ImportResult {
  importedCount: number;
  skippedCount: number;
  skippedRows: Array<{ rowNo: number; reason: string }>;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function RoomImportModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: (result: ImportResult) => Promise<void> | void;
}) {
  const apiRequest = useSessionRequest();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [downloadingTpl, setDownloadingTpl] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  if (!open) return null;

  const handleDownloadTemplate = async () => {
    setDownloadingTpl(true);
    setErrorMsg(null);
    try {
      await apiDownloadFile('/api/v1/rooms/export', '房源批量导入模板_示例.xlsx');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDownloadingTpl(false);
    }
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMsg('请先选择待导入的 .xlsx / .csv 房源明细表');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    setResult(null);
    try {
      const buf = await selectedFile.arrayBuffer();
      const dataBase64 = arrayBufferToBase64(buf);
      const res = await apiRequest<ImportResult>('/api/v1/rooms/import', {
        method: 'POST',
        body: { dataBase64 },
      });
      setResult(res.data);
      if (res.data.importedCount > 0) {
        await onImported(res.data);
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div className="w-full max-w-lg space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#edf1f7] pb-3">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-[#245ce5]" />
            <h3 className="text-[15.5px] font-semibold text-[#191b2e]">房源 Excel 批量导入（全房通标准格式）</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#647189] hover:bg-[#f2f5fb]"
            aria-label="关闭房源导入弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-3.5 text-[12px] text-[#4f5368]">
          <div className="font-semibold text-[#191b2e]">导入字段规范（自动校验 ROOM_COUNT 配额并写入配额流水）</div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-[#647189]">
            必填列：<code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">门牌号</code>、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">定价(元)</code>；可选列：
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">房源编号</code>、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">门店</code>、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">小区项目</code>、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">房间号</code>、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">业态</code>（合租/整租/集中式）、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">收房底价(元)</code>、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">朝向</code>、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">楼层</code>、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">套内面积(㎡)</code>、
            <code className="rounded bg-white px-1 py-0.5 text-[#191b2e]">房型</code>。
          </p>
          <button
            type="button"
            disabled={downloadingTpl}
            onClick={() => void handleDownloadTemplate()}
            className="mw-btn-secondary mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-medium text-[#245ce5]"
          >
            <Download className="h-3.5 w-3.5" />
            {downloadingTpl ? '正在导出模板...' : '下载当前房源导出表作为标准模板 (.xlsx)'}
          </button>
        </div>

        <form onSubmit={(e) => void handleUpload(e)} className="space-y-3">
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-[12px] border border-dashed border-[#bfd6ff] bg-[#fbfcfe] p-5 text-center transition hover:bg-[#f4f8ff]">
            <Upload className="h-6 w-6 text-[#245ce5]" />
            <span className="mt-2 text-[12.5px] font-medium text-[#191b2e]">
              {selectedFile ? selectedFile.name : '点击选择 .xlsx / .xls / .csv 房源表格'}
            </span>
            <span className="mt-0.5 text-[11px] text-[#8b8fa3]">单次支持最多 500 条房源行记录，自动跳过重复房间号</span>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                setSelectedFile(e.target.files?.[0] ?? null);
                setErrorMsg(null);
                setResult(null);
              }}
            />
          </label>

          {errorMsg && (
            <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
              {errorMsg}
            </div>
          )}

          {result && (
            <div className="space-y-1.5 rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-3.5 py-2.5 text-[12px] text-[#216c54]">
              <div className="font-semibold">
                导入完成：成功新增 {result.importedCount} 间，跳过 {result.skippedCount} 行
              </div>
              {result.skippedRows.length > 0 && (
                <div className="max-h-24 overflow-y-auto text-[11px] text-[#9a5b10]">
                  {result.skippedRows.map((s, idx) => (
                    <div key={idx}>
                      第 {s.rowNo} 行：{s.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
              关闭
            </button>
            <button
              type="submit"
              disabled={submitting || !selectedFile}
              className="mw-btn-primary px-4 py-2 text-[12px] font-medium disabled:opacity-50"
            >
              {submitting ? '正在校验并导入...' : '开始导入房源'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

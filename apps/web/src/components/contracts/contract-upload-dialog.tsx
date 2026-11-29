'use client';

import React, { useRef, useState } from 'react';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'application/pdf'];
const ALLOWED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.pdf'];
export const CONTRACT_UPLOAD_HINT =
  '纸质出房合同照片【电子合同可不传】（支持拖动排序，每张最大10M，仅支持PNG、JPG、GIF、PDF）';

function isAllowedFile(file: File): boolean {
  if (ALLOWED_MIME_TYPES.includes(file.type)) return true;
  const name = file.name.toLowerCase();
  return ALLOWED_EXTENSIONS.some((extension) => name.endsWith(extension));
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}M`;
  return `${Math.max(1, Math.round(bytes / 1024))}K`;
}

/**
 * F1 / F2「上传合同」：只做已采 UI。删除合同、电子签、微信扫码上传均未接入。
 * 确认时后端没有上传接口，明确提示未接入，不假装写入。
 */
export function ContractUploadDialog({
  open,
  contractNo,
  onClose,
  onNotice,
}: {
  open: boolean;
  contractNo?: string;
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const addFiles = (incoming: FileList | File[]) => {
    const next = Array.from(incoming);
    const rejected: string[] = [];
    const accepted: File[] = [];
    for (const file of next) {
      if (!isAllowedFile(file)) {
        rejected.push(`${file.name}：仅支持PNG、JPG、GIF、PDF`);
      } else if (file.size > MAX_FILE_BYTES) {
        rejected.push(`${file.name}：每张最大10M`);
      } else {
        accepted.push(file);
      }
    }
    if (accepted.length > 0) setFiles((current) => [...current, ...accepted]);
    setError(rejected.join('；'));
  };

  const close = () => {
    setFiles([]);
    setError('');
    setDragging(false);
    onClose();
  };

  const confirm = () => {
    if (files.length === 0) {
      setError('请先选择合同文件');
      return;
    }
    onNotice('上传接口未接入，未写入合同文件');
    close();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div
        role="dialog"
        aria-label="上传合同"
        className="w-full max-w-xl space-y-3 rounded-[16px] bg-white p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">上传合同</h3>
            {contractNo && <p className="truncate text-[11.5px] text-[#8b8fa3]">{contractNo}</p>}
          </div>
          <button
            type="button"
            aria-label="关闭上传合同"
            onClick={close}
            className="text-[18px] leading-none text-[#526077]"
          >
            ×
          </button>
        </div>
        <p className="text-[12px] leading-5 text-[#526077]">{CONTRACT_UPLOAD_HINT}</p>
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            addFiles(event.dataTransfer.files);
          }}
          onPaste={(event) => {
            const pasted = Array.from(event.clipboardData.files);
            if (pasted.length > 0) addFiles(pasted);
          }}
          className={`rounded-[12px] border border-dashed p-4 text-center ${
            dragging ? 'border-[#245ce5] bg-[#eef4ff]' : 'border-[#cfd8e5] bg-[#fafbfd]'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".png,.jpg,.jpeg,.gif,.pdf,image/png,image/jpeg,image/gif,application/pdf"
            aria-label="选择合同文件"
            className="hidden"
            onChange={(event) => {
              if (event.target.files) addFiles(event.target.files);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="mw-btn-secondary inline-flex h-[34px] items-center px-3 text-[12px]"
          >
            点击上传 / 拖拽/复制上传
          </button>
          {files.length > 0 && (
            <ul className="mt-3 space-y-1 text-left text-[11.5px] text-[#3b4459]">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2 rounded-[6px] bg-white px-2 py-1">
                  <span className="truncate">
                    {index + 1}. {file.name}
                  </span>
                  <span className="shrink-0 text-[#8b8fa3]">{formatSize(file.size)}</span>
                  <button
                    type="button"
                    aria-label={`移除 ${file.name}`}
                    onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}
                    className="shrink-0 text-[#8b8fa3] hover:text-[#b42318]"
                  >
                    移除
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div data-upload-wechat className="flex items-center gap-3 rounded-[10px] border border-[#e5eaf2] px-3 py-2">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-[6px] border border-dashed border-[#cfd8e5] text-[10.5px] text-[#8b8fa3]">
            二维码
            <br />
            待接入
          </div>
          <p className="text-[12px] text-[#526077]">扫码微信上传（使用手机扫一扫 即可上传图片）</p>
        </div>
        {error && <p role="alert" className="text-[12px] text-[#b42318]">{error}</p>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={close}
            className="mw-btn-secondary px-3.5 py-1.5 text-[12px]"
          >
            取消
          </button>
          <button type="button" onClick={confirm} className="mw-btn-primary px-3.5 py-1.5 text-[12px]">
            确认
          </button>
        </div>
      </div>
    </div>
  );
}
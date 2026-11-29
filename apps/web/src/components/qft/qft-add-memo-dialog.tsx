'use client';

import React, { useMemo, useState } from 'react';
import { QftFormDialog, QftFormSection } from './qft-form-dialog';
import { formatDateTimeText } from './qft-room-action-forms';
import { apiRequest } from '@/lib/api';

interface QftAddMemoDialogProps {
  open: boolean;
  roomId: string;
  roomLabel: string;
  registrarName: string;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}

/** 规格只写「关闭 / 确认或保存」，无法判断唯一按钮文案；实现暂用「保存」，已在交付文档标待采集。 */
export function QftAddMemoDialog({
  open,
  roomId,
  roomLabel,
  registrarName,
  onClose,
  onSuccess,
}: QftAddMemoDialogProps) {
  const [now] = useState(() => new Date());
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readonlyTime = useMemo(() => formatDateTimeText(now), [now]);

  const submit = async () => {
    if (!content.trim()) {
      setError('请输入备忘内容');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/v1/rooms/${roomId}/memos`, {
        method: 'POST',
        body: {
          title: `${roomLabel}备忘`.slice(0, 160),
          content: content.trim(),
          remindAt: new Date().toISOString(),
          priority: 'NORMAL',
        },
      });
      onSuccess?.('已保存备忘提醒');
      onClose();
    } catch (err) {
      setError((err as Error).message || '保存备忘失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <QftFormDialog
      open={open}
      title="添加备忘"
      headerMeta={<span className="text-[11.5px] text-[#8b8fa3]">{roomLabel}</span>}
      dirty={Boolean(content)}
      busy={busy}
      onClose={onClose}
      actions={(requestClose) => (
        <div className="flex justify-end gap-2">
          <button type="button" onClick={requestClose} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
            关闭
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void submit()}
            className="mw-btn-primary px-4 py-2 text-[13px] font-medium disabled:opacity-50"
          >
            保存
          </button>
        </div>
      )}
    >
      <QftFormSection title="备忘信息">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-[12px]" data-readonly="true">
            <span className="mb-1 block text-[#647189]">登记时间</span>
            <input readOnly disabled value={readonlyTime} className="h-9 w-full rounded-[8px] border border-[#e5ebf3] bg-[#f7f9fc] px-2.5 text-[13px] text-[#526077]" />
          </label>
          <label className="text-[12px]" data-readonly="true">
            <span className="mb-1 block text-[#647189]">登记员</span>
            <input readOnly disabled value={registrarName || '—'} className="h-9 w-full rounded-[8px] border border-[#e5ebf3] bg-[#f7f9fc] px-2.5 text-[13px] text-[#526077]" />
          </label>
        </div>
        <label className="mt-3 block text-[12px]">
          <span className="mb-1 block text-[#647189]">备忘内容</span>
          <textarea
            value={content}
            maxLength={400}
            onChange={(event) => setContent(event.target.value)}
            placeholder="请输入备忘内容"
            className="min-h-[120px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 py-2 text-[13px]"
          />
          <span className="mt-1 block text-right text-[11px] text-[#8b8fa3]">{content.length}/400</span>
        </label>
        <p className="mt-2 rounded-[8px] bg-[#f7f9fc] px-3 py-2 text-[11.5px] text-[#526077]">
          功能说明：设置后只要鼠标点击本条房源即会自动弹出该信息以提醒员工。
        </p>
      </QftFormSection>
      {error && <p className="text-[12px] text-[#a43e42]">{error}</p>}
    </QftFormDialog>
  );
}
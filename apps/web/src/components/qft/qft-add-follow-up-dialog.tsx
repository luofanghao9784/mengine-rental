'use client';

import React, { useMemo, useState } from 'react';
import { QftFormDialog, QftFormSection } from './qft-form-dialog';
import { QftAttachmentUploader, type QftAttachmentValue } from './qft-attachment-uploader';
import { FOLLOW_MATTER_OPTIONS, formatDateTimeText } from './qft-room-action-forms';
import { apiRequest } from '@/lib/api';

interface QftAddFollowUpDialogProps {
  open: boolean;
  roomId: string;
  roomLabel: string;
  followerName: string;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}

export function QftAddFollowUpDialog({
  open,
  roomId,
  roomLabel,
  followerName,
  onClose,
  onSuccess,
}: QftAddFollowUpDialogProps) {
  const [now] = useState(() => new Date());
  const [followType, setFollowType] = useState('');
  const [content, setContent] = useState('');
  const [audio, setAudio] = useState<QftAttachmentValue[]>([]);
  const [images, setImages] = useState<QftAttachmentValue[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty = Boolean(followType || content || audio.length || images.length);
  const readonlyTime = useMemo(() => formatDateTimeText(now), [now]);

  const submit = async () => {
    if (!followType) {
      setError('请选择跟进事项');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/v1/rooms/${roomId}/follow-ups`, {
        method: 'POST',
        body: {
          followType,
          content: content.trim(),
          audioUrl: audio[0]?.url ?? null,
          imageUrls: images.map((item) => item.url),
        },
      });
      onSuccess?.('已保存跟进记录');
      onClose();
    } catch (err) {
      setError((err as Error).message || '保存跟进失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <QftFormDialog
      open={open}
      title="添加跟进"
      headerMeta={<span className="text-[11.5px] text-[#8b8fa3]">{roomLabel}</span>}
      dirty={dirty}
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
      <p className="rounded-[8px] bg-[#f7f9fc] px-3 py-2 text-[12px] text-[#526077]">
        【跟进可作为备忘，保留证据使用，关键时刻有巨大作用】
      </p>
      <QftFormSection title="跟进信息">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="text-[12px]" data-required="true" data-readonly="true">
            <span className="mb-1 block text-[#647189]">
              <span className="text-[#e11d48]">*</span>跟进时间
            </span>
            <input readOnly disabled value={readonlyTime} className="h-9 w-full rounded-[8px] border border-[#e5ebf3] bg-[#f7f9fc] px-2.5 text-[13px] text-[#526077]" />
          </label>
          <label className="text-[12px]" data-required="true" data-readonly="true">
            <span className="mb-1 block text-[#647189]">
              <span className="text-[#e11d48]">*</span>跟进人
            </span>
            <input readOnly disabled value={followerName || '—'} className="h-9 w-full rounded-[8px] border border-[#e5ebf3] bg-[#f7f9fc] px-2.5 text-[13px] text-[#526077]" />
          </label>
          <label className="text-[12px]" data-readonly="true">
            <span className="mb-1 block text-[#647189]">跟进对象</span>
            <input readOnly disabled value="房间" className="h-9 w-full rounded-[8px] border border-[#e5ebf3] bg-[#f7f9fc] px-2.5 text-[13px] text-[#526077]" />
          </label>
        </div>
        <label className="mt-3 block text-[12px]" data-required="true">
          <span className="mb-1 block text-[#647189]">
            <span className="text-[#e11d48]">*</span>跟进事项
          </span>
          <select
            required
            value={followType}
            onChange={(event) => setFollowType(event.target.value)}
            className="h-9 w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
          >
            <option value="">请选择跟进事项</option>
            {FOLLOW_MATTER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </QftFormSection>
      <QftFormSection title="备注内容">
        <textarea
          value={content}
          maxLength={400}
          onChange={(event) => setContent(event.target.value)}
          placeholder="请输入备注内容"
          className="min-h-[96px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 py-2 text-[13px]"
        />
        <p className="mt-1 text-right text-[11px] text-[#8b8fa3]">
          {content.length}/400
        </p>
      </QftFormSection>
      <QftFormSection title="附件">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <p className="mb-1 text-[12px] font-medium text-[#526077]">录音</p>
            <QftAttachmentUploader
              roomId={roomId}
              spaceTag="跟进录音"
              mode="AUDIO"
              value={audio}
              onChange={(next) => setAudio(next.slice(0, 1))}
            />
          </div>
          <div>
            <p className="mb-1 text-[12px] font-medium text-[#526077]">图片上传</p>
            <QftAttachmentUploader
              roomId={roomId}
              spaceTag="跟进图片"
              value={images}
              onChange={setImages}
              enableQr
            />
          </div>
        </div>
      </QftFormSection>
      {error && <p className="text-[12px] text-[#a43e42]">{error}</p>}
    </QftFormDialog>
  );
}
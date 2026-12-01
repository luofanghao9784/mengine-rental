'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  ImagePlus,
  RefreshCw,
  Star,
  Trash2,
  Upload,
  Video,
  X,
  ZoomIn,
} from 'lucide-react';
import QRCode from 'qrcode';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { useSessionRequest } from '@/lib/use-session-request';
import { ROOM_MEDIA_SPACE_TAGS } from '@/lib/labels';

export interface RoomMediaItem {
  id: string;
  roomId: string;
  housingId: string;
  mediaCategory: 'PHOTO' | 'VIDEO' | 'DOC' | 'ATTACHMENT';
  spaceTag: string;
  fileToken: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  url: string;
  isCover: boolean;
  sortOrder: number;
  uploaderName: string | null;
  createdAt: string;
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const PHOTO_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp']);
const VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取文件内容'));
      }
    };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface RoomMediaSectionProps {
  roomId: string;
  photos: RoomMediaItem[];
  videos: RoomMediaItem[];
  docs: RoomMediaItem[];
  canWrite: boolean;
  onChanged: () => Promise<void>;
}

/**
 * 360-degree room media gallery: room photos (upload/drag/paste/QR/reorder/cover/space-tag),
 * tour videos, and contract/ID document archive with Lightbox and delete confirmation.
 */
export function RoomMediaSection({
  roomId,
  photos,
  videos,
  docs,
  canWrite,
  onChanged,
}: RoomMediaSectionProps) {
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const apiRequest = useSessionRequest();
  const docInputRef = useRef<HTMLInputElement | null>(null);

  const [uploading, setUploading] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOverUpload, setDragOverUpload] = useState(false);
  const [dragMediaId, setDragMediaId] = useState<string | null>(null);
  const [busyMediaId, setBusyMediaId] = useState<string | null>(null);

  const [qrState, setQrState] = useState<{
    svg: string;
    uploadPath: string;
    expiresInMinutes: number;
    loading: boolean;
    error: string | null;
  }>({ svg: '', uploadPath: '', expiresInMinutes: 30, loading: false, error: null });

  const [lightboxList, setLightboxList] = useState<RoomMediaItem[]>([]);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [lightboxSource, setLightboxSource] = useState<'photos' | 'docs' | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RoomMediaItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const mediaErrorRefreshRef = useRef(new Set<string>());

  const handleMediaLoadError = useCallback(
    (mediaId: string) => {
      if (mediaErrorRefreshRef.current.has(mediaId)) return;
      mediaErrorRefreshRef.current.add(mediaId);
      void onChanged();
    },
    [onChanged],
  );

  const fetchQrSession = useCallback(async () => {
    if (!canWrite) return;
    setQrState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const res = await apiRequest<{
        token: string;
        expiresInMinutes: number;
        uploadPath: string;
        roomLabel: string;
      }>(`/api/v1/rooms/${roomId}/media/qr-token`, { method: 'POST' });
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const fullUrl = `${origin}${res.data.uploadPath}`;
      const svg = await QRCode.toString(fullUrl, {
        type: 'svg',
        margin: 1,
        width: 112,
        color: { dark: '#191b2e', light: '#ffffff' },
      });
      setQrState({
        svg,
        uploadPath: res.data.uploadPath,
        expiresInMinutes: res.data.expiresInMinutes,
        loading: false,
        error: null,
      });
    } catch (err) {
      setQrState((prev) => ({
        ...prev,
        loading: false,
        error: (err as Error).message || '生成扫码凭证失败',
      }));
    }
  }, [apiRequest, canWrite, roomId]);

  useEffect(() => {
    void fetchQrSession();
  }, [fetchQrSession]);

  const uploadFiles = useCallback(
    async (files: File[], mediaCategory: 'PHOTO' | 'VIDEO' | 'DOC', defaultSpaceTag: string) => {
      if (!canWrite || files.length === 0) return;
      setUploadError(null);
      setUploadNotice(null);

      const allowedSet = mediaCategory === 'VIDEO' ? VIDEO_MIMES : PHOTO_MIMES;
      const validFiles: File[] = [];
      for (const file of files) {
        if (!allowedSet.has(file.type)) {
          setUploadError(
            mediaCategory === 'VIDEO'
              ? `文件「${file.name}」格式不支持，仅支持 MP4、MOV、WebM`
              : `图片「${file.name}」格式不支持，仅支持 PNG、JPG、GIF、WEBP`,
          );
          return;
        }
        if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
          setUploadError(`文件「${file.name}」大小不能超过 10MB`);
          return;
        }
        validFiles.push(file);
      }

      if (mediaCategory === 'PHOTO' && photos.length + validFiles.length > 30) {
        setUploadError(`单个房间图片最多支持 30 张（当前已有 ${photos.length} 张）`);
        return;
      }

      setUploading(true);
      try {
        for (const file of validFiles) {
          const dataBase64 = await readFileAsDataUrl(file);
          await apiRequest(`/api/v1/rooms/${roomId}/media`, {
            method: 'POST',
            withIdempotency: true,
            body: {
              mediaCategory,
              spaceTag: defaultSpaceTag,
              fileName: file.name || `upload-${Date.now()}.png`,
              mimeType: file.type,
              dataBase64,
            },
          });
        }
        setUploadNotice(`成功上传 ${validFiles.length} 个文件`);
        await onChanged();
      } catch (err) {
        setUploadError((err as Error).message || '上传失败');
      } finally {
        setUploading(false);
      }
    },
    [apiRequest, canWrite, onChanged, photos.length, roomId],
  );

  // Support Ctrl+V / Cmd+V clipboard image paste while room info tab is open
  useEffect(() => {
    if (!canWrite) return;
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      const items = event.clipboardData?.items;
      if (!items) return;
      const pastedImages: File[] = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item.kind === 'file' && PHOTO_MIMES.has(item.type)) {
          const file = item.getAsFile();
          if (file) pastedImages.push(file);
        }
      }
      if (pastedImages.length > 0) {
        event.preventDefault();
        void uploadFiles(pastedImages, 'PHOTO', '卧室');
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [canWrite, uploadFiles]);

  // Lightbox keyboard navigation
  useEffect(() => {
    if (lightboxIndex === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (deleteTarget) return;
      if (e.key === 'Escape') {
        setLightboxIndex(null);
      } else if (e.key === 'ArrowLeft' && lightboxList.length > 1) {
        setLightboxIndex((prev) => (prev === null ? null : (prev - 1 + lightboxList.length) % lightboxList.length));
      } else if (e.key === 'ArrowRight' && lightboxList.length > 1) {
        setLightboxIndex((prev) => (prev === null ? null : (prev + 1) % lightboxList.length));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteTarget, lightboxIndex, lightboxList.length]);

  const handleUpdateMedia = async (mediaId: string, patch: { spaceTag?: string; isCover?: boolean }) => {
    setUploadError(null);
    setBusyMediaId(mediaId);
    try {
      await apiRequest(`/api/v1/rooms/${roomId}/media/${mediaId}`, {
        method: 'PATCH',
        body: patch,
      });
      setUploadNotice(patch.isCover ? '已将该图片设为封面' : '已更新图片空间标签');
      await onChanged();
    } catch (err) {
      setUploadError((err as Error).message || '更新图片失败');
    } finally {
      setBusyMediaId(null);
    }
  };

  const handleReorderPhotos = async (targetId: string) => {
    if (!canWrite || !dragMediaId || dragMediaId === targetId) {
      setDragMediaId(null);
      return;
    }
    const ids = photos.map((p) => p.id);
    const fromIdx = ids.indexOf(dragMediaId);
    const toIdx = ids.indexOf(targetId);
    setDragMediaId(null);
    if (fromIdx < 0 || toIdx < 0) return;
    const reordered = [...ids];
    const [moved] = reordered.splice(fromIdx, 1);
    reordered.splice(toIdx, 0, moved);

    setUploadError(null);
    try {
      await apiRequest(`/api/v1/rooms/${roomId}/media/reorder`, {
        method: 'PATCH',
        body: { mediaCategory: 'PHOTO', orderedIds: reordered },
      });
      setUploadNotice('已更新照片排序');
      await onChanged();
    } catch (err) {
      setUploadError((err as Error).message || '图片排序保存失败');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiRequest(`/api/v1/rooms/${roomId}/media/${deleteTarget.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      setUploadNotice('已删除媒体文件');
      await onChanged();
    } catch (err) {
      setDeleteError((err as Error).message || '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const openLightbox = (list: RoomMediaItem[], index: number, source: 'photos' | 'docs') => {
    setLightboxList(list);
    setLightboxIndex(index);
    setLightboxSource(source);
  };

  useEffect(() => {
    if (lightboxIndex === null || lightboxSource === null) return;
    const fresh = lightboxSource === 'photos' ? photos : docs;
    if (fresh.length === 0) {
      setLightboxIndex(null);
      setLightboxSource(null);
      setLightboxList([]);
      return;
    }
    setLightboxList((prev) => {
      const currentId = prev[lightboxIndex]?.id;
      const nextIdx = currentId ? fresh.findIndex((item) => item.id === currentId) : lightboxIndex;
      const resolvedIdx = nextIdx >= 0 ? nextIdx : Math.min(lightboxIndex, fresh.length - 1);
      if (resolvedIdx !== lightboxIndex) {
        setLightboxIndex(resolvedIdx);
      }
      return fresh;
    });
  }, [photos, docs, lightboxIndex, lightboxSource]);

  const activeLightbox = lightboxIndex !== null ? lightboxList[lightboxIndex] : null;

  return (
    <div className="space-y-6">
      {(uploadError || uploadNotice) && (
        <div
          className={`flex items-center justify-between rounded-[12px] border px-3.5 py-2 text-[12px] ${
            uploadError
              ? 'border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]'
              : 'border-[#bfe3cf] bg-[#f2fbf6] text-[#176b43]'
          }`}
        >
          <span>{uploadError || uploadNotice}</span>
          <button
            type="button"
            onClick={() => {
              setUploadError(null);
              setUploadNotice(null);
            }}
            className="ml-2 text-current opacity-70 hover:opacity-100"
            aria-label="关闭提示"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Section 1: 房间图片 */}
      <section id="media-section-photo" className="rounded-[16px] border border-[#e5ebf3] bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
              <Camera className="h-4 w-4 text-[#245ce5]" />
              房间图片
            </h3>
            <span className="text-[12px] text-[#647189]">
              当前共 <strong className="text-[#191b2e]">{photos.length}</strong> 张，单次最多可上传 30 张，支持拖动排序，每张最大 10M，仅支持 PNG、JPG、GIF、WEBP
            </span>
          </div>
          {uploading && <span className="text-[12px] font-medium text-[#245ce5]">正在上传处理中...</span>}
        </div>

        <input
          ref={photoInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/gif,image/webp"
          className="hidden"
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            void uploadFiles(list, 'PHOTO', '卧室');
          }}
        />

        <div className="flex flex-wrap gap-3">
          {/* Tile 1: 点击上传 / 拖拽 / 复制上传 */}
          <button
            type="button"
            disabled={!canWrite || uploading}
            onClick={() => photoInputRef.current?.click()}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault();
                setDragOverUpload(true);
              }
            }}
            onDragLeave={() => setDragOverUpload(false)}
            onDrop={(e) => {
              setDragOverUpload(false);
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                e.preventDefault();
                void uploadFiles(Array.from(e.dataTransfer.files), 'PHOTO', '卧室');
              }
            }}
            className={`group flex h-[152px] w-[134px] shrink-0 flex-col items-center justify-center rounded-[12px] border border-dashed px-2 text-center transition ${
              dragOverUpload
                ? 'border-[#245ce5] bg-[#eef4ff]'
                : 'border-[#c8d4e6] bg-[#f8fafd] hover:border-[#245ce5] hover:bg-[#f2f6ff]'
            } ${!canWrite ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
          >
            <div className="mb-2 flex h-9 w-9 items-center justify-center rounded-full bg-white text-[#245ce5] shadow-sm transition group-hover:scale-105">
              <ImagePlus className="h-4 w-4" />
            </div>
            <div className="text-[12px] font-medium text-[#191b2e]">点击上传</div>
            <div className="mt-0.5 text-[11px] text-[#647189]">拖拽/复制上传</div>
          </button>

          {/* Tile 2: 扫码微信上传 */}
          <div className="flex h-[152px] w-[224px] shrink-0 flex-col justify-between rounded-[12px] border border-[#dce4ec] bg-[#fafcff] p-2.5">
            <div className="flex items-center gap-2.5">
              <div className="flex h-[94px] w-[94px] shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-[#e5ebf3] bg-white p-1">
                {!canWrite ? (
                  <span className="text-[10px] text-[#8b8fa3]">无上传权限</span>
                ) : qrState.loading ? (
                  <span className="text-[10px] text-[#647189]">生成中...</span>
                ) : qrState.svg ? (
                  <div
                    aria-label="扫码微信传图二维码"
                    className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: qrState.svg }}
                  />
                ) : (
                  <span className="text-[10px] text-[#a43e42]">生成失败</span>
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="whitespace-nowrap text-[12.5px] font-semibold text-[#191b2e]">扫码微信上传</div>
                <p className="text-[11px] leading-snug text-[#647189]">使用手机扫一扫即可上传图片</p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-[#edf1f7] pt-1.5 text-[11px]">
              {qrState.uploadPath ? (
                <a
                  href={qrState.uploadPath}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-[#245ce5] hover:underline"
                >
                  手机传图页
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              ) : (
                <button
                  type="button"
                  disabled={!canWrite}
                  onClick={() => void fetchQrSession()}
                  className="whitespace-nowrap text-[#245ce5] hover:underline disabled:opacity-50"
                >
                  刷新二维码
                </button>
              )}
              <button
                type="button"
                onClick={() => void onChanged()}
                className="inline-flex items-center gap-0.5 whitespace-nowrap text-[#526077] hover:text-[#191b2e]"
              >
                <RefreshCw className="h-2.5 w-2.5" />
                刷新相册
              </button>
            </div>
          </div>

          {/* Photo tiles */}
          {photos.map((photo, idx) => (
            <div
              key={photo.id}
              draggable={canWrite}
              onDragStart={() => setDragMediaId(photo.id)}
              onDragOver={(e) => {
                if (dragMediaId && dragMediaId !== photo.id) {
                  e.preventDefault();
                }
              }}
              onDrop={(e) => {
                if (dragMediaId && dragMediaId !== photo.id) {
                  e.preventDefault();
                  void handleReorderPhotos(photo.id);
                }
              }}
              className={`flex w-[138px] shrink-0 flex-col justify-between rounded-[12px] border bg-white p-1.5 transition ${
                dragMediaId === photo.id
                  ? 'border-[#245ce5] opacity-60 ring-2 ring-[#245ce5]/20'
                  : 'border-[#e5ebf3] hover:border-[#b7cae8] hover:shadow-sm'
              }`}
            >
              <div className="group relative aspect-[4/3] w-full overflow-hidden rounded-[8px] bg-[#f4f6fb]">
                <img
                  src={photo.url}
                  alt={photo.fileName}
                  onClick={() => openLightbox(photos, idx, 'photos')}
                  onError={() => handleMediaLoadError(photo.id)}
                  className="h-full w-full cursor-pointer object-cover transition duration-200 group-hover:scale-[1.03]"
                />
                {photo.isCover && (
                  <span className="absolute left-1.5 top-1.5 rounded-full bg-[#245ce5] px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm">
                    封面
                  </span>
                )}
                <div className="absolute inset-x-1 bottom-1 flex items-center justify-between gap-1 rounded-[7px] bg-[#191b2e]/75 px-1.5 py-1 text-white opacity-0 transition group-hover:opacity-100">
                  {canWrite && !photo.isCover ? (
                    <button
                      type="button"
                      disabled={busyMediaId === photo.id}
                      onClick={() => void handleUpdateMedia(photo.id, { isCover: true })}
                      className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] hover:bg-white/20"
                      title="设为封面"
                    >
                      <Star className="h-3 w-3" />
                      设为封面
                    </button>
                  ) : (
                    <span className="px-1 text-[10px] text-white/80">{photo.isCover ? '当前封面' : '预览'}</span>
                  )}
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => openLightbox(photos, idx, 'photos')}
                      className="rounded p-1 hover:bg-white/20"
                      title="查看大图"
                      aria-label={`放大查看 ${photo.fileName}`}
                    >
                      <ZoomIn className="h-3 w-3" />
                    </button>
                    {canWrite && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget(photo);
                        }}
                        className="rounded p-1 text-[#ffb7ba] hover:bg-white/20"
                        title="删除图片"
                        aria-label={`删除 ${photo.fileName}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-1.5">
                <MwSelect
                  size="xs"
                  aria-label={`图片空间标签 ${photo.fileName}`}
                  disabled={!canWrite || busyMediaId === photo.id}
                  options={ROOM_MEDIA_SPACE_TAGS}
                  value={photo.spaceTag}
                  onChange={(e) => {
                    if (e.target.value !== photo.spaceTag) {
                      void handleUpdateMedia(photo.id, { spaceTag: e.target.value });
                    }
                  }}
                />
              </div>
            </div>
          ))}
        </div>

        <p className="mt-3 rounded-[10px] bg-[#f7f9fc] px-3 py-2 text-[11.5px] text-[#647189]">
          功能说明：这里添加装修好的图片，第一张最好是横屏的，建议数量不低于5张，因为在发布房源到其他贝壳、58等系统的时候需要读取这里的图片。
        </p>
      </section>

      {/* Section 2: 视频 */}
      <section id="media-section-video" className="rounded-[16px] border border-[#e5ebf3] bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
              <Video className="h-4 w-4 text-[#245ce5]" />
              视频 ({videos.length})
            </h3>
            <span className="text-[12px] text-[#647189]">支持 MP4、MOV、WebM，单支最大 10MB</span>
          </div>
          {canWrite && (
            <>
              <input
                ref={videoInputRef}
                type="file"
                accept="video/mp4,video/quicktime,video/webm"
                className="hidden"
                onChange={(e) => {
                  const list = e.target.files ? Array.from(e.target.files) : [];
                  e.target.value = '';
                  void uploadFiles(list, 'VIDEO', '房源视频');
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => videoInputRef.current?.click()}
                className="mw-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px]"
              >
                <Upload className="h-3.5 w-3.5" />
                上传视频
              </button>
            </>
          )}
        </div>

        {videos.length === 0 ? (
          <div className="rounded-[12px] border border-dashed border-[#dce4ec] bg-[#fafcff] py-6 text-center text-[12px] text-[#8b8fa3]">
            暂无看房实拍视频，点击右上角「上传视频」添加带看讲解视频
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {videos.map((v) => (
              <div key={v.id} className="overflow-hidden rounded-[12px] border border-[#e5ebf3] bg-[#fafcff] p-2.5">
                <video src={v.url} controls className="aspect-video w-full rounded-[8px] bg-black" />
                <div className="mt-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[12px] font-medium text-[#191b2e]">{v.fileName}</div>
                    <div className="text-[11px] text-[#647189]">
                      {formatFileSize(v.fileSizeBytes)} · {v.uploaderName || '系统'}
                    </div>
                  </div>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(v);
                      }}
                      className="rounded-[8px] p-1.5 text-[#a43e42] hover:bg-[#fff1f0]"
                      title="删除视频"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 3: 合同/证件照片 */}
      <section id="media-section-doc" className="rounded-[16px] border border-[#e5ebf3] bg-white p-4 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
              <FileText className="h-4 w-4 text-[#245ce5]" />
              合同/证件照片 ({docs.length})
            </h3>
            <span className="text-[12px] text-[#647189]">用于留存纸质合同签名页、房产证、租客身份证核验脱敏照等凭证</span>
          </div>
          {canWrite && (
            <>
              <input
                ref={docInputRef}
                type="file"
                multiple
                accept="image/png,image/jpeg,image/gif,image/webp"
                className="hidden"
                onChange={(e) => {
                  const list = e.target.files ? Array.from(e.target.files) : [];
                  e.target.value = '';
                  void uploadFiles(list, 'DOC', '合同/证件');
                }}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => docInputRef.current?.click()}
                className="mw-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px]"
              >
                <Upload className="h-3.5 w-3.5" />
                上传证件/纸质合同照
              </button>
            </>
          )}
        </div>

        {docs.length === 0 ? (
          <div className="rounded-[12px] border border-dashed border-[#dce4ec] bg-[#fafcff] py-6 text-center text-[12px] text-[#8b8fa3]">
            暂无合同/证件留档照片
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
            {docs.map((doc, idx) => (
              <div
                key={doc.id}
                className="group relative flex flex-col justify-between rounded-[12px] border border-[#e5ebf3] bg-white p-2 hover:border-[#b7cae8]"
              >
                <div className="relative aspect-[4/3] overflow-hidden rounded-[8px] bg-[#f4f6fb]">
                  <img
                    src={doc.url}
                    alt={doc.fileName}
                    onClick={() => openLightbox(docs, idx, 'docs')}
                    onError={() => handleMediaLoadError(doc.id)}
                    className="h-full w-full cursor-pointer object-cover transition group-hover:scale-[1.03]"
                  />
                  {canWrite && (
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(doc);
                      }}
                      className="absolute right-1.5 top-1.5 rounded-full bg-[#191b2e]/75 p-1 text-white opacity-0 transition hover:bg-[#a43e42] group-hover:opacity-100"
                      title="删除证件照"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-1 text-[11px]">
                  <span className="truncate font-medium text-[#191b2e]" title={doc.fileName}>
                    {doc.spaceTag} · {doc.fileName}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Lightbox Modal */}
      {activeLightbox && (
        <div
          className="fixed inset-0 z-[65] flex items-center justify-center bg-black/80 p-4"
          onClick={() => setLightboxIndex(null)}
        >
          <div
            className="relative flex max-h-[90vh] max-w-[90vw] flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxIndex(null)}
              className="absolute -right-2 -top-10 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
              aria-label="关闭大图预览"
            >
              <X className="h-5 w-5" />
            </button>

            <div className="flex items-center gap-3">
              {lightboxList.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIndex((prev) => (prev === null ? null : (prev - 1 + lightboxList.length) % lightboxList.length))
                  }
                  className="rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
                  aria-label="上一张"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
              )}
              <img
                src={activeLightbox.url}
                alt={activeLightbox.fileName}
                onError={() => handleMediaLoadError(activeLightbox.id)}
                className="max-h-[78vh] max-w-[80vw] rounded-[12px] bg-white object-contain shadow-2xl"
              />
              {lightboxList.length > 1 && (
                <button
                  type="button"
                  onClick={() => setLightboxIndex((prev) => (prev === null ? null : (prev + 1) % lightboxList.length))}
                  className="rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
                  aria-label="下一张"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              )}
            </div>

            <div className="rounded-full bg-black/60 px-4 py-1.5 text-[12px] text-white">
              {activeLightbox.spaceTag} · {activeLightbox.fileName} ({(lightboxIndex ?? 0) + 1}/{lightboxList.length})
            </div>
          </div>
        </div>
      )}

      <MwConfirmDialog
        open={Boolean(deleteTarget)}
        title="确认删除媒体文件"
        description={
          deleteTarget
            ? `确认永久删除「${deleteTarget.fileName}」吗？删除后将同步移除磁盘文件并写入房源修改记录。`
            : ''
        }
        confirmText="确认删除"
        tone="danger"
        loading={deleting}
        error={deleteError}
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}

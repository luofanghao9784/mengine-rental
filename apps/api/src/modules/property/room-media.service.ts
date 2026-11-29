import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import { buildRoomDataScopeWhere } from '@mengine/domain-rules';
import { Prisma } from '@mengine/database';
import * as jwt from 'jsonwebtoken';
import { getJwtSecret } from '../../common/auth.guards';
import { assertRoomOperationalInScope } from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { resolveTenantForMediaMember } from '../../common/resolve-tenant-bearer';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { workStoreWhere } from '../../common/work-context';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_ROOM_PHOTOS = 30;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[a-zA-Z0-9_-]{8,64}$/;

const PHOTO_MIMES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const VIDEO_MIMES: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
};

const ATTACHMENT_MIMES: Record<string, string> = {
  ...PHOTO_MIMES,
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'application/pdf': 'pdf',
};

interface QrUploadJwtPayload {
  purpose: 'room_media_qr_upload';
  companyId: string;
  roomId: string;
  memberId: string;
  displayName: string;
  mediaCategory?: 'PHOTO' | 'VIDEO' | 'DOC' | 'ATTACHMENT';
  spaceTag?: string;
}

interface MediaAccessJwtPayload {
  purpose: 'room_media_access';
  companyId: string;
  fileToken: string;
  roomId: string;
  memberId: string;
}

const MEDIA_ACCESS_TTL_SEC = 15 * 60;

function findWorkspaceRoot(): string {
  let cur = __dirname;
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(cur, 'pnpm-workspace.yaml'))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return process.cwd();
}

function escapeXml(str: string): string {
  return str.replace(/[<>&'"]/g, (ch) =>
    ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '&' ? '&amp;' : ch === "'" ? '&apos;' : '&quot;',
  );
}

function renderDemoSvg(variant: string, caption: string): Buffer {
  const safeCaption = escapeXml(caption);
  const palettes: Record<string, { bgTop: string; bgBot: string; accent: string; label: string }> = {
    'bedroom-main': { bgTop: '#f3f6fb', bgBot: '#e3ebf7', accent: '#245ce5', label: '精装主卧全景' },
    'bedroom-window': { bgTop: '#f7f5f0', bgBot: '#ebe4d6', accent: '#8f6b3e', label: '飘窗采光书桌区' },
    living: { bgTop: '#f2f7f5', bgBot: '#dfece7', accent: '#216c54', label: '客厅休闲区' },
    kitchen: { bgTop: '#f7f6f9', bgBot: '#eae8f0', accent: '#4f5d78', label: '明亮独立厨房' },
    bathroom: { bgTop: '#f1f7fa', bgBot: '#dcecf4', accent: '#1b6ea8', label: '干湿分离明卫' },
    balcony: { bgTop: '#f5f8ef', bgBot: '#e6eed9', accent: '#3d7d3f', label: '南向阳光阳台' },
    'doc-id': { bgTop: '#f6f8fc', bgBot: '#e8eef8', accent: '#185bb1', label: '实名核验脱敏凭证' },
    'doc-contract': { bgTop: '#fbf8f2', bgBot: '#f0e7d5', accent: '#9a5b10', label: '房屋交割签收单' },
  };
  const pal = palettes[variant] || palettes['bedroom-main'];
  const isDoc = variant.startsWith('doc-');

  const body = isDoc
    ? `
      <rect x="160" y="75" width="480" height="360" rx="18" fill="#ffffff" stroke="#c8d6eb" stroke-width="3"/>
      <rect x="195" y="110" width="140" height="22" rx="6" fill="${pal.accent}" opacity="0.18"/>
      <rect x="195" y="150" width="410" height="12" rx="6" fill="#dce4ec"/>
      <rect x="195" y="178" width="360" height="12" rx="6" fill="#dce4ec"/>
      <rect x="195" y="206" width="390" height="12" rx="6" fill="#dce4ec"/>
      <rect x="195" y="250" width="220" height="110" rx="12" fill="#f8fbff" stroke="#d5e1f2" stroke-width="2"/>
      <circle cx="525" cy="310" r="46" fill="none" stroke="#c94b4b" stroke-width="3" stroke-dasharray="6 4"/>
      <text x="525" y="315" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#c94b4b">已核验归档</text>
    `
    : `
      <rect x="90" y="80" width="620" height="330" rx="16" fill="#ffffff" stroke="#d2dceb" stroke-width="2"/>
      <rect x="125" y="108" width="210" height="150" rx="10" fill="#dff0ff" stroke="#b9d4f5" stroke-width="2"/>
      <line x1="230" y1="108" x2="230" y2="258" stroke="#ffffff" stroke-width="4"/>
      <line x1="125" y1="183" x2="335" y2="183" stroke="#ffffff" stroke-width="4"/>
      <rect x="370" y="120" width="110" height="145" rx="8" fill="#f3f6fa" stroke="#ced8e6" stroke-width="2"/>
      <rect x="525" y="135" width="145" height="90" rx="8" fill="#fdf8ee" stroke="#e4d6bb" stroke-width="2"/>
      <path d="M120 340 L680 340 L680 410 L120 410 Z" fill="#e9dcc8"/>
      <rect x="165" y="280" width="245" height="95" rx="12" fill="#ffffff" stroke="${pal.accent}" stroke-width="3"/>
      <rect x="180" y="294" width="90" height="44" rx="8" fill="${pal.accent}" opacity="0.22"/>
      <rect x="280" y="294" width="115" height="44" rx="8" fill="${pal.accent}" opacity="0.14"/>
      <rect x="445" y="305" width="165" height="72" rx="10" fill="${pal.accent}" opacity="0.18" stroke="${pal.accent}" stroke-width="2"/>
      <circle cx="638" cy="295" r="24" fill="#3a9b6e" opacity="0.75"/>
      <rect x="632" y="319" width="12" height="58" rx="4" fill="#9c7a54"/>
    `;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="540" viewBox="0 0 800 540">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${pal.bgTop}"/>
        <stop offset="100%" stop-color="${pal.bgBot}"/>
      </linearGradient>
    </defs>
    <rect width="800" height="540" fill="url(#bg)"/>
    ${body}
    <rect x="90" y="432" width="620" height="68" rx="12" fill="#ffffff" opacity="0.94"/>
    <rect x="112" y="450" width="140" height="32" rx="16" fill="${pal.accent}"/>
    <text x="182" y="471" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="600" fill="#ffffff">${pal.label}</text>
    <text x="272" y="471" font-family="sans-serif" font-size="16" font-weight="600" fill="#191b2e">${safeCaption}</text>
  </svg>`;
  return Buffer.from(svg, 'utf8');
}

@Injectable()
export class RoomMediaService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private readonly workspaceRoot = findWorkspaceRoot();
  private readonly uploadsRoot = path.join(this.workspaceRoot, 'uploads');

  private signMediaAccessToken(
    companyId: string,
    fileToken: string,
    roomId: string,
    memberId: string,
  ): string {
    const payload: MediaAccessJwtPayload = {
      purpose: 'room_media_access',
      companyId,
      fileToken,
      roomId,
      memberId,
    };
    return jwt.sign(payload, getJwtSecret(), { expiresIn: MEDIA_ACCESS_TTL_SEC });
  }

  formatMediaRow(
    m: {
      id: string;
      companyId: string;
      housingId: string;
      roomId: string;
      mediaCategory: string;
      spaceTag: string;
      fileToken: string;
      fileName: string;
      mimeType: string;
      fileSizeBytes: number;
      isCover: boolean;
      sortOrder: number;
      uploaderName: string | null;
      createdAt: Date;
    },
    opts?: { signAccess?: boolean; memberId?: string | null },
  ) {
    const basePath = `/api/v1/media/files/${m.companyId}/${m.fileToken}`;
    const accessQuery =
      opts?.signAccess === true && opts.memberId
        ? `?mediaAccess=${encodeURIComponent(
            this.signMediaAccessToken(m.companyId, m.fileToken, m.roomId, opts.memberId),
          )}`
        : '';
    return {
      id: m.id,
      roomId: m.roomId,
      housingId: m.housingId,
      mediaCategory: m.mediaCategory,
      spaceTag: m.spaceTag,
      fileToken: m.fileToken,
      fileName: m.fileName,
      mimeType: m.mimeType,
      fileSizeBytes: m.fileSizeBytes,
      url: `${basePath}${accessQuery}`,
      isCover: m.isCover,
      sortOrder: m.sortOrder,
      uploaderName: m.uploaderName,
      createdAt: m.createdAt.toISOString(),
    };
  }

  private decodeUploadPayload(
    rawBase64: string,
    mimeType: string,
    mediaCategory: 'PHOTO' | 'VIDEO' | 'DOC' | 'ATTACHMENT',
  ) {
    const ext =
      mediaCategory === 'VIDEO'
        ? VIDEO_MIMES[mimeType]
        : mediaCategory === 'ATTACHMENT'
          ? ATTACHMENT_MIMES[mimeType]
          : PHOTO_MIMES[mimeType];
    if (!ext) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        mediaCategory === 'VIDEO'
          ? '视频仅支持 MP4、MOV、WebM 格式'
          : mediaCategory === 'ATTACHMENT'
            ? '附件仅支持图片、音频与 PDF 格式'
            : '图片仅支持 PNG、JPG、GIF、WEBP 格式',
      );
    }
    const cleaned = rawBase64.replace(/^data:[^;]+;base64,/, '').trim();
    const buffer = Buffer.from(cleaned, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_FILE_BYTES) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '文件大小不能为空且不可超过 10MB',
      );
    }
    return { ext, buffer };
  }

  private async insertMediaInTenant(
    companyId: string,
    roomId: string,
    actor: { memberId?: string | null; displayName: string },
    input: {
      mediaCategory: 'PHOTO' | 'VIDEO' | 'DOC' | 'ATTACHMENT';
      spaceTag: string;
      fileName: string;
      mimeType: string;
      dataBase64: string;
    },
    enforceScopeTenant?: TenantContext,
  ) {
    const { ext, buffer } = this.decodeUploadPayload(input.dataBase64, input.mimeType, input.mediaCategory);
    const fileToken = `${randomUUID().replace(/-/g, '')}`;
    const relStoragePath = `rooms/${companyId}/${roomId}/${fileToken}.${ext}`;
    const absPath = path.join(this.uploadsRoot, relStoragePath);

    return this.prisma.withTenant(companyId, async (tx) => {
      if (enforceScopeTenant) {
        await assertRoomOperationalInScope(
          tx as unknown as Prisma.TransactionClient,
          enforceScopeTenant,
          roomId,
          '房间不存在或无权操作',
        );
      }
      const room = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        select: { id: true, housingId: true },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在或无权操作');
      }

      const existing = await tx.roomMediaAsset.findMany({
        where: { roomId: room.id, mediaCategory: input.mediaCategory },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, sortOrder: true, isCover: true },
      });

      if (input.mediaCategory === 'PHOTO' && existing.length >= MAX_ROOM_PHOTOS) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `单间房源图片最多允许上传 ${MAX_ROOM_PHOTOS} 张`,
        );
      }

      await fs.promises.mkdir(path.dirname(absPath), { recursive: true });
      await fs.promises.writeFile(absPath, buffer);

      const nextSort = existing.length > 0 ? Math.max(...existing.map((e) => e.sortOrder)) + 1 : 0;
      const shouldSetCover = input.mediaCategory === 'PHOTO' && !existing.some((e) => e.isCover);

      const created = await tx.roomMediaAsset.create({
        data: {
          companyId,
          housingId: room.housingId,
          roomId: room.id,
          mediaCategory: input.mediaCategory,
          spaceTag: input.spaceTag.trim() || '卧室',
          fileToken,
          fileName: input.fileName.slice(0, 200),
          mimeType: input.mimeType,
          fileSizeBytes: buffer.length,
          storagePath: relStoragePath,
          isCover: shouldSetCover,
          sortOrder: nextSort,
          uploaderMemberId: actor.memberId ?? null,
          uploaderName: actor.displayName,
        },
      });

      await appendAuditLog(tx, {
        companyId,
        entityType: 'Room',
        entityId: room.id,
        actionCode: 'ROOM_MEDIA_UPLOADED',
        actorMemberId: actor.memberId ?? undefined,
        afterState: {
          mediaId: created.id,
          mediaCategory: created.mediaCategory,
          spaceTag: created.spaceTag,
          fileName: created.fileName,
        },
      });

      return this.formatMediaRow(created, {
        signAccess: Boolean(enforceScopeTenant),
        memberId: enforceScopeTenant?.memberId,
      });
    });
  }

  async uploadRoomMedia(
    tenant: TenantContext,
    roomId: string,
    input: {
      mediaCategory: 'PHOTO' | 'VIDEO' | 'DOC' | 'ATTACHMENT';
      spaceTag: string;
      fileName: string;
      mimeType: string;
      dataBase64: string;
    },
  ) {
    return this.insertMediaInTenant(
      tenant.companyId,
      roomId,
      { memberId: tenant.memberId, displayName: tenant.displayName },
      input,
      tenant,
    );
  }

  async updateRoomMedia(
    tenant: TenantContext,
    roomId: string,
    mediaId: string,
    input: { spaceTag?: string; isCover?: boolean },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertRoomOperationalInScope(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        roomId,
        '房间不存在或无权操作',
      );
      const existing = await tx.roomMediaAsset.findFirst({ where: { id: mediaId, roomId } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '媒体资产不存在');
      }
      if (input.isCover) {
        await tx.roomMediaAsset.updateMany({
          where: { roomId, mediaCategory: existing.mediaCategory, isCover: true },
          data: { isCover: false },
        });
      }
      const updated = await tx.roomMediaAsset.update({
        where: { id: existing.id },
        data: {
          ...(input.spaceTag !== undefined ? { spaceTag: input.spaceTag.trim() } : {}),
          ...(input.isCover !== undefined ? { isCover: input.isCover } : {}),
        },
      });
      return this.formatMediaRow(updated, { signAccess: true, memberId: tenant.memberId });
    });
  }

  async reorderRoomMedia(
    tenant: TenantContext,
    roomId: string,
    input: { mediaCategory: 'PHOTO' | 'VIDEO' | 'DOC' | 'ATTACHMENT'; orderedIds: string[] },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertRoomOperationalInScope(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        roomId,
        '房间不存在或无权操作',
      );
      const items = await tx.roomMediaAsset.findMany({
        where: { roomId, mediaCategory: input.mediaCategory },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      const existingSet = new Set(items.map((i) => i.id));
      let order = 0;
      for (const id of input.orderedIds) {
        if (!existingSet.has(id)) continue;
        await tx.roomMediaAsset.update({
          where: { id },
          data: { sortOrder: order },
        });
        order += 1;
      }
      const refreshed = await tx.roomMediaAsset.findMany({
        where: { roomId, mediaCategory: input.mediaCategory },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      return refreshed.map((m) => this.formatMediaRow(m, { signAccess: true, memberId: tenant.memberId }));
    });
  }

  async deleteRoomMedia(tenant: TenantContext, roomId: string, mediaId: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertRoomOperationalInScope(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        roomId,
        '房间不存在或无权操作',
      );
      const existing = await tx.roomMediaAsset.findFirst({ where: { id: mediaId, roomId } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '媒体资产不存在');
      }

      await tx.roomMediaAsset.delete({ where: { id: existing.id } });

      if (existing.isCover && existing.mediaCategory === 'PHOTO') {
        const nextPhoto = await tx.roomMediaAsset.findFirst({
          where: { roomId, mediaCategory: 'PHOTO' },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        });
        if (nextPhoto) {
          await tx.roomMediaAsset.update({
            where: { id: nextPhoto.id },
            data: { isCover: true },
          });
        }
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Room',
        entityId: roomId,
        actionCode: 'ROOM_MEDIA_DELETED',
        actorMemberId: tenant.memberId,
        beforeState: { fileName: existing.fileName, spaceTag: existing.spaceTag },
      });

      if (!existing.storagePath.startsWith('demo-svg:')) {
        const absPath = path.resolve(this.uploadsRoot, existing.storagePath);
        if (absPath.startsWith(this.uploadsRoot)) {
          await fs.promises.unlink(absPath).catch(() => undefined);
        }
      }
    });
  }

  async createQrUploadToken(
    tenant: TenantContext,
    roomId: string,
    opts?: { mediaCategory?: 'PHOTO' | 'VIDEO' | 'DOC' | 'ATTACHMENT'; spaceTag?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertRoomOperationalInScope(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        roomId,
        '房间不存在或无权操作',
      );
      const room = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
        include: { housing: { include: { community: true } } },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在或无权操作');
      }
      const mediaCategory = opts?.mediaCategory ?? 'PHOTO';
      const spaceTag = opts?.spaceTag ?? '卧室';
      const payload: QrUploadJwtPayload = {
        purpose: 'room_media_qr_upload',
        companyId: tenant.companyId,
        roomId: room.id,
        memberId: tenant.memberId,
        displayName: tenant.displayName,
        mediaCategory,
        spaceTag,
      };
      const token = jwt.sign(payload, getJwtSecret(), { expiresIn: '30m' });
      const roomLabel = `${room.housing.community.communityName} ${room.housing.doorNumber} ${room.roomNumber}`;
      const categoryQuery = mediaCategory === 'PHOTO' ? '' : `&category=${encodeURIComponent(mediaCategory)}`;
      return {
        token,
        expiresInMinutes: 30,
        uploadPath: `/mobile-upload?token=${encodeURIComponent(token)}${categoryQuery}`,
        roomLabel,
        mediaCategory,
        spaceTag,
      };
    });
  }

  private verifyQrToken(token: string): QrUploadJwtPayload {
    try {
      const payload = jwt.verify(token, getJwtSecret()) as Partial<QrUploadJwtPayload>;
      if (
        payload.purpose !== 'room_media_qr_upload' ||
        !payload.companyId ||
        !payload.roomId ||
        !payload.displayName
      ) {
        throw new Error('Invalid token payload');
      }
      return payload as QrUploadJwtPayload;
    } catch {
      throw new DomainHttpException(
        HttpStatus.UNAUTHORIZED,
        ERROR_CODES.UNAUTHORIZED,
        '扫码传图凭证无效或已过期，请在桌面端刷新二维码',
      );
    }
  }

  async getQrUploadSession(token: string) {
    const payload = this.verifyQrToken(token);
    return this.prisma.withTenant(payload.companyId, async (tx) => {
      const room = await tx.room.findFirst({
        where: { id: payload.roomId, deletedAt: null },
        include: { housing: { include: { community: true } } },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
      }
      const category = payload.mediaCategory ?? 'PHOTO';
      const photos = await tx.roomMediaAsset.findMany({
        where: { roomId: room.id, mediaCategory: category },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      return {
        roomId: room.id,
        roomLabel: `${room.housing.community.communityName} ${room.housing.doorNumber} · ${room.roomNumber}`,
        houseCode: room.houseCode,
        photoCount: photos.length,
        maxPhotoCount: category === 'PHOTO' ? MAX_ROOM_PHOTOS : 30,
        mediaCategory: category,
        items: photos.map((p) => this.formatMediaRow(p, { signAccess: true, memberId: payload.memberId })),
      };
    });
  }

  async uploadViaQrToken(
    token: string,
    input: {
      mediaCategory: 'PHOTO' | 'VIDEO' | 'DOC' | 'ATTACHMENT';
      spaceTag: string;
      fileName: string;
      mimeType: string;
      dataBase64: string;
    },
  ) {
    const payload = this.verifyQrToken(token);
    return this.insertMediaInTenant(
      payload.companyId,
      payload.roomId,
      { memberId: payload.memberId, displayName: `${payload.displayName}(扫码传图)` },
      {
        ...input,
        mediaCategory: payload.mediaCategory ?? input.mediaCategory,
        spaceTag: payload.spaceTag ?? input.spaceTag,
      },
    );
  }

  async listRoomAttachments(tenant: TenantContext, roomId: string, spaceTag?: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertRoomOperationalInScope(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        roomId,
        '房间不存在或无权操作',
      );
      const rows = await tx.roomMediaAsset.findMany({
        where: {
          roomId,
          mediaCategory: 'ATTACHMENT',
          ...(spaceTag ? { spaceTag } : {}),
        },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      return rows.map((row) => this.formatMediaRow(row, { signAccess: true, memberId: tenant.memberId }));
    });
  }

  private async loadMediaBytes(asset: {
    storagePath: string;
    fileName: string;
    mimeType: string;
  }): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    if (asset.storagePath.startsWith('demo-svg:')) {
      const variant = asset.storagePath.slice('demo-svg:'.length);
      return {
        buffer: renderDemoSvg(variant, asset.fileName.replace(/\.svg$/i, '')),
        mimeType: 'image/svg+xml',
        fileName: asset.fileName,
      };
    }

    const absPath = path.resolve(this.uploadsRoot, asset.storagePath);
    if (!absPath.startsWith(this.uploadsRoot)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, 'Invalid media storage path');
    }

    try {
      const buffer = await fs.promises.readFile(absPath);
      return {
        buffer,
        mimeType: asset.mimeType,
        fileName: asset.fileName,
      };
    } catch {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Media file missing on disk');
    }
  }

  private verifyMediaAccessToken(
    companyId: string,
    fileToken: string,
    token: string,
  ): MediaAccessJwtPayload {
    try {
      const payload = jwt.verify(token, getJwtSecret()) as Partial<MediaAccessJwtPayload>;
      if (
        payload.purpose !== 'room_media_access' ||
        payload.companyId !== companyId ||
        payload.fileToken !== fileToken ||
        !payload.roomId ||
        !payload.memberId
      ) {
        throw new Error('Invalid media access token');
      }
      return payload as MediaAccessJwtPayload;
    } catch {
      throw new DomainHttpException(
        HttpStatus.UNAUTHORIZED,
        ERROR_CODES.UNAUTHORIZED,
        '媒体访问凭证无效或已过期',
      );
    }
  }

  async readMediaFileWithAccessToken(
    companyId: string,
    fileToken: string,
    mediaAccess: string,
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    if (!UUID_RE.test(companyId) || !TOKEN_RE.test(fileToken)) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Invalid media coordinates');
    }
    const payload = this.verifyMediaAccessToken(companyId, fileToken, mediaAccess);
    const tenant = await resolveTenantForMediaMember(
      this.prisma,
      companyId,
      payload.memberId,
      'req-media',
    );
    if (!UUID_RE.test(payload.roomId)) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Media asset not found');
    }
    return this.readAuthorizedMediaFile(tenant, companyId, fileToken, payload.roomId);
  }

  async readAuthorizedMediaFile(
    tenant: TenantContext,
    companyId: string,
    fileToken: string,
    expectedRoomId?: string,
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    if (tenant.companyId !== companyId) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Media asset not found');
    }
    if (!UUID_RE.test(companyId) || !TOKEN_RE.test(fileToken)) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'Invalid media coordinates');
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const asset = await tx.roomMediaAsset.findFirst({ where: { companyId, fileToken } });
      if (!asset || (expectedRoomId && asset.roomId !== expectedRoomId)) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Media asset not found');
      }
      const scopeWhere = buildRoomDataScopeWhere({
        memberId: tenant.memberId,
        storeId: tenant.storeId,
        groupId: tenant.groupId,
        cityStoreIds: tenant.cityStoreIds,
        primaryVisibleStoreIds: tenant.primaryVisibleStoreIds,
        isSuperManager: tenant.isSuperManager,
        dataRange: tenant.dataRange,
        visibleRangePolicy: tenant.visibleRangePolicy,
        fieldMaskingConfig: tenant.fieldMaskingConfig,
        authCodes: tenant.authCodes,
      }) as Prisma.RoomWhereInput;
      const inScope = await tx.room.findFirst({
        where: { AND: [workStoreWhere(tenant), scopeWhere, { id: asset.roomId, deletedAt: null }] },
        select: { id: true, storeId: true },
      });
      if (!inScope) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Media asset not found');
      }
      await assertRoomOperationalInScope(
        tx as unknown as Prisma.TransactionClient,
        tenant,
        asset.roomId,
        'Media asset not found',
      );
      return this.loadMediaBytes(asset);
    });
  }
}

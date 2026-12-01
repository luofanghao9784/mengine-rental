import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ERROR_CODES, type VisibleRangePolicyDto } from '@mengine/contracts';
import type { TenantTxClient } from '@mengine/database';
import type { FastifyRequest } from 'fastify';
import * as jwt from 'jsonwebtoken';
import { DomainHttpException } from './http-envelope';
import { resolveJwtSecret } from './security-env';
import {
  ALLOW_MEDIA_ACCESS_QUERY_KEY,
  IS_PUBLIC_KEY,
  REQUIRED_PERMISSIONS_KEY,
  type TenantContext,
} from './tenant.context';
import { buildWorkContextOptions } from './work-context';
import { TenantPrismaService } from './tenant-prisma.service';

export interface AccessJwtPayload {
  sub: string;
  cid: string;
  mid: string;
  sid: string;
}

export function getJwtSecret(): string {
  return resolveJwtSecret();
}

export function extractActiveVisibleStoreGroups(
  stores: ReadonlyArray<{ id: string; groups: ReadonlyArray<{ id: string }> }>,
  canSeeStoreGroupIds: readonly string[],
): Array<{ storeId: string; groupId: string }> {
  if (canSeeStoreGroupIds.length === 0) return [];
  const allowed = new Set(canSeeStoreGroupIds);
  const active: Array<{ storeId: string; groupId: string }> = [];
  for (const store of stores) {
    for (const group of store.groups) {
      if (allowed.has(group.id)) {
        active.push({ storeId: store.id, groupId: group.id });
      }
    }
  }
  return active;
}

export function isOwnStoreGroupActive(
  stores: ReadonlyArray<{ id: string; groups: ReadonlyArray<{ id: string }> }>,
  storeId: string,
  groupId: string | null,
): boolean {
  if (!groupId) return false;
  const store = stores.find((item) => item.id === storeId);
  return Boolean(store?.groups.some((group) => group.id === groupId));
}

export const DEFAULT_VISIBLE_RANGE: VisibleRangePolicyDto = {
  viewRefineDataMode: 1,
  primaryScopeMode: 'ALL',
  canSeeCityIds: [],
  canSeeStoreIds: [],
  canSeeStoreGroupIds: [],
  canSeeOtherDepositStatus: false,
  canSeeOtherTreatCheckOut: false,
  canSeeOtherTreatBarter: false,
  canSeeOtherTreatSublease: false,
  canSeeRoomIsFreeze: false,
  otherStoreCityIds: [],
  otherStoreIds: [],
  otherStoreGroupIds: [],
  otherStoreNotRented: false,
  otherStoreOneselfDepositStatus: false,
  otherStoreOneselfAlreadyRented: false,
  otherStoreOneselfAlreadyRecv: false,
  otherStoreOtherTreatCheckOut: false,
  otherStoreOtherTreatBarter: false,
  otherStoreOtherTreatSublease: false,
  otherStoreRoomIsFreeze: false,
};

export async function loadActiveTenantSession(
  db: Pick<TenantTxClient, 'refreshSession'>,
  payload: AccessJwtPayload,
) {
  const session = await db.refreshSession.findUnique({
    where: { id: payload.sid },
    include: { user: { select: { phoneMasked: true, status: true } } },
  });

  if (
    !session ||
    session.revokedAt !== null ||
    session.expiresAt < new Date() ||
    session.userId !== payload.sub ||
    session.currentCompanyId !== payload.cid ||
    session.user.status !== 'ACTIVE'
  ) {
    return null;
  }
  return session;
}

export async function loadTenantContext(
  tx: TenantTxClient,
  payload: AccessJwtPayload,
  session: NonNullable<Awaited<ReturnType<typeof loadActiveTenantSession>>>,
  requestId: string,
): Promise<TenantContext | null> {
  const member = await tx.companyMember.findFirst({
    where: {
      id: payload.mid,
      companyId: payload.cid,
      userId: payload.sub,
      isDisabled: false,
      employmentStatus: { in: ['PROBATION', 'ACTIVE'] },
    },
    include: {
      store: true,
      position: {
        include: {
          permissions: { select: { authCode: true } },
          visibleRangePolicy: true,
        },
      },
    },
  });
  if (!member || member.position.deletedAt) {
    return null;
  }

  const stores = await tx.storeFront.findMany({
    where: { deletedAt: null },
    select: {
      id: true, cityId: true, storeName: true,
      city: { select: { cityName: true } },
      groups: { where: { deletedAt: null }, select: { id: true } },
    },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });

  const vr = member.position.visibleRangePolicy;
  const visibleRangePolicy: VisibleRangePolicyDto = vr
    ? {
        viewRefineDataMode: (vr.viewRefineDataMode as 1 | 2 | 3) || 1,
        primaryScopeMode: (vr.primaryScopeMode as 'ALL' | 'SELF_RELATED') || 'ALL',
        canSeeCityIds: Array.isArray(vr.canSeeCityIds) ? (vr.canSeeCityIds as string[]) : [],
        canSeeStoreIds: Array.isArray(vr.canSeeStoreIds) ? (vr.canSeeStoreIds as string[]) : [],
        canSeeStoreGroupIds: Array.isArray(vr.canSeeStoreGroupIds) ? (vr.canSeeStoreGroupIds as string[]) : [],
        canSeeOtherDepositStatus: vr.canSeeOtherDepositStatus,
        canSeeOtherTreatCheckOut: vr.canSeeOtherTreatCheckOut,
        canSeeOtherTreatBarter: vr.canSeeOtherTreatBarter,
        canSeeOtherTreatSublease: vr.canSeeOtherTreatSublease,
        canSeeRoomIsFreeze: vr.canSeeRoomIsFreeze,
        otherStoreCityIds: Array.isArray(vr.otherStoreCityIds) ? (vr.otherStoreCityIds as string[]) : [],
        otherStoreIds: Array.isArray(vr.otherStoreIds) ? (vr.otherStoreIds as string[]) : [],
        otherStoreGroupIds: Array.isArray(vr.otherStoreGroupIds) ? (vr.otherStoreGroupIds as string[]) : [],
        otherStoreNotRented: vr.otherStoreNotRented,
        otherStoreOneselfDepositStatus: vr.otherStoreOneselfDepositStatus,
        otherStoreOneselfAlreadyRented: vr.otherStoreOneselfAlreadyRented,
        otherStoreOneselfAlreadyRecv: vr.otherStoreOneselfAlreadyRecv,
        otherStoreOtherTreatCheckOut: vr.otherStoreOtherTreatCheckOut,
        otherStoreOtherTreatBarter: vr.otherStoreOtherTreatBarter,
        otherStoreOtherTreatSublease: vr.otherStoreOtherTreatSublease,
        otherStoreRoomIsFreeze: vr.otherStoreRoomIsFreeze,
      }
    : DEFAULT_VISIBLE_RANGE;

  const { options: workContextOptions, primaryVisibleStoreIds } = buildWorkContextOptions({
    storeId: member.storeId,
    cityId: member.store.cityId,
    dataRange: member.position.dataRange,
    isSuperManager: member.position.isSuperManager,
    visibleRangePolicy,
  }, stores.map(({ city, ...store }) => ({ ...store, cityName: city.cityName })), session);

  return {
    workContextOptions,
    primaryVisibleStoreIds,
    visibleStoreGroups: extractActiveVisibleStoreGroups(stores, visibleRangePolicy.canSeeStoreGroupIds),
    ownStoreGroupActive: isOwnStoreGroupActive(stores, member.storeId, member.groupId),
    userId: payload.sub,
    memberId: member.id,
    companyId: payload.cid,
    sessionId: payload.sid,
    storeId: member.storeId,
    groupId: member.groupId,
    cityId: member.store.cityId,
    cityStoreIds: stores.filter((s) => s.cityId === member.store.cityId).map((s) => s.id),
    positionId: member.positionId,
    isSuperManager: member.position.isSuperManager,
    dataRange: member.position.dataRange,
    visibleRangePolicy,
    fieldMaskingConfig:
      typeof member.position.fieldMaskingConfig === 'object' && member.position.fieldMaskingConfig !== null
        ? (member.position.fieldMaskingConfig as Record<string, boolean>)
        : {},
    authCodes: member.position.permissions.map((p) => p.authCode),
    displayName: member.displayName,
    phoneMasked: session.user.phoneMasked,
    requestId,
  } satisfies TenantContext;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: TenantPrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<FastifyRequest & { id?: string; tenant?: TenantContext }>();
    const allowMediaAccessQuery = this.reflector.getAllAndOverride<boolean>(ALLOW_MEDIA_ACCESS_QUERY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const authHeader = req.headers.authorization;
    const queryMediaAccess = req.query as Record<string, unknown> | undefined;
    const mediaAccessParam = queryMediaAccess?.mediaAccess;
    if (allowMediaAccessQuery && typeof mediaAccessParam === 'string' && mediaAccessParam.trim()) {
      return true;
    }
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Missing Bearer token');
    }

    const token = authHeader.slice(7).trim();
    let payload: AccessJwtPayload;
    try {
      payload = jwt.verify(token, getJwtSecret()) as AccessJwtPayload;
    } catch {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid or expired access token');
    }

    if (!payload.sub || !payload.cid || !payload.mid || !payload.sid) {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Malformed JWT claims');
    }

    const session = await loadActiveTenantSession(this.prisma.runtime, payload);
    if (!session) {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Session revoked or company context changed');
    }

    const tenantCtx = await this.prisma.withTenant(payload.cid, (tx) =>
      loadTenantContext(tx, payload, session, req.id || String(req.headers['x-request-id'] || 'req-local')),
    );

    if (!tenantCtx) {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Active company membership not found');
    }

    req.tenant = tenantCtx;
    return true;
  }
}

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) {
      return true;
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<{ tenant?: TenantContext }>();
    const tenant = req.tenant;
    if (!tenant) {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Unauthenticated request');
    }
    if (tenant.isSuperManager) {
      return true;
    }

    const missing = required.filter((code) => !tenant.authCodes.includes(code));
    if (missing.length > 0) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        `Missing required permission(s): ${missing.join(', ')}`,
      );
    }

    return true;
  }
}

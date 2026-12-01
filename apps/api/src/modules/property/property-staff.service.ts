import { cancelRoomCreditPostApprovals } from '../../common/work-order-finance.helper';
import { HttpStatus } from '@nestjs/common';
import { AUTH_CODES, ERROR_CODES } from '@mengine/contracts';
import { Prisma, type TenantTxClient } from '@mengine/database';
import {
  assertHousingOperationalInScope,
  assertRoomOperationalInScope,
  buildPrimaryHousingOperationalScopeWhere,
  buildPrimaryRoomOperationalScopeWhere,
  isUnrestrictedScope,
} from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import type { TenantPrismaService } from '../../common/tenant-prisma.service';

export type BizType = 'CENTRALIZED' | 'WHOLE' | 'JOINT';

export function assertHasAnyPermission(
  tenant: TenantContext,
  codes: string[],
  message = '缺少操作所需的功能权限',
): void {
  if (tenant.isSuperManager) return;
  if (!codes.some((c) => tenant.authCodes.includes(c))) {
    throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, message);
  }
}

export function salesmanAuthCodeForBiz(businessType: BizType): string {
  if (businessType === 'WHOLE') return AUTH_CODES.WHOLE_EDIT_HOUSING_SALEMAN;
  if (businessType === 'JOINT') return AUTH_CODES.JOINT_EDIT_HOUSING_SALEMAN;
  return AUTH_CODES.FOCUS_EDIT_HOUSING_SALEMAN;
}

export function butlerAuthCodeForBiz(businessType: BizType): string {
  if (businessType === 'WHOLE') return AUTH_CODES.ADD_WHOLE_BURLER;
  if (businessType === 'JOINT') return AUTH_CODES.ADD_JOINT_BURLER;
  return AUTH_CODES.ADD_FOCUS_BURLER;
}

export async function assertMembersInCompany(
  tx: TenantTxClient,
  companyId: string,
  memberIds: Array<string | null | undefined>,
): Promise<void> {
  const uniqueIds = Array.from(
    new Set(memberIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
  );
  if (uniqueIds.length === 0) return;

  const found = await tx.companyMember.findMany({
    where: { companyId, id: { in: uniqueIds } },
    select: { id: true },
  });
  if (found.length !== uniqueIds.length) {
    throw new DomainHttpException(
      HttpStatus.NOT_FOUND,
      ERROR_CODES.NOT_FOUND,
      '指定员工不存在或不属于当前企业',
    );
  }
}

export class PropertyStaffService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private async assertRoomInScopeInTx(
    tx: TenantTxClient,
    tenant: TenantContext,
    roomId: string,
  ): Promise<void> {
    await assertRoomOperationalInScope(
      tx as unknown as Prisma.TransactionClient,
      tenant,
      roomId,
      '房间不存在或超出可见范围',
    );
  }

  private async assertHousingInScopeInTx(
    tx: TenantTxClient,
    tenant: TenantContext,
    housing: {
      id: string;
      storeId: string;
      groupId: string | null;
      salesmanMemberId: string | null;
      helperMemberId: string | null;
      butlerMemberId: string | null;
      creatorMemberId: string | null;
    },
  ): Promise<void> {
    await assertHousingOperationalInScope(
      tx as unknown as Prisma.TransactionClient,
      tenant,
      housing.id,
      '房源不存在或超出可见范围',
    );
  }

  // ==========================================================================
  // F3: Butler Assignment, Community Cascade, Replace, Clear & History
  // ==========================================================================

  async getHousingButler(
    tenant: TenantContext,
    query: { housingId?: string; businessType?: string },
  ) {
    if (!query.housingId) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'housingId 不能为空');
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const housing = await tx.housing.findFirst({
        where: { id: query.housingId, deletedAt: null },
        include: {
          butler: {
            select: {
              id: true,
              displayName: true,
              user: { select: { phoneMasked: true } },
            },
          },
        },
      });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
      }
      await this.assertHousingInScopeInTx(tx, tenant, housing);
      return {
        id: housing.id,
        butlerId: housing.id,
        housingId: housing.id,
        businessType: housing.businessType,
        butlerMemberId: housing.butlerMemberId ?? null,
        salesmanId: housing.butlerMemberId ?? null,
        userName: housing.butler?.displayName ?? null,
        phone: housing.butler?.user?.phoneMasked ?? null,
      };
    });
  }

  async getRoomButler(
    tenant: TenantContext,
    query: { roomId?: string; businessType?: string },
  ) {
    if (!query.roomId) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'roomId 不能为空');
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const room = await tx.room.findFirst({
        where: { id: query.roomId, deletedAt: null },
        include: {
          roomButler: {
            select: {
              id: true,
              displayName: true,
              user: { select: { phoneMasked: true } },
            },
          },
        },
      });
      if (!room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在');
      }
      await this.assertRoomInScopeInTx(tx, tenant, room.id);
      return {
        id: room.id,
        butlerId: room.id,
        roomId: room.id,
        housingId: room.housingId,
        businessType: room.businessType,
        roomButlerMemberId: room.roomButlerMemberId ?? null,
        butlerMemberId: room.roomButlerMemberId ?? null,
        salesmanId: room.roomButlerMemberId ?? null,
        userName: room.roomButler?.displayName ?? null,
        phone: room.roomButler?.user?.phoneMasked ?? null,
      };
    });
  }

  async assignButler(
    tenant: TenantContext,
    input: {
      targetScope: 'HOUSING' | 'ROOM';
      businessType: BizType;
      housingId?: string | null;
      roomId?: string | null;
      communityId?: string | null;
      butlerMemberId: string;
      previousButlerMemberId?: string | null;
      insertType?: 1 | 2 | 3;
      coverType?: 1 | 2 | null;
      patrolPlanId?: string | null;
    },
  ) {
    assertHasAnyPermission(
      tenant,
      [butlerAuthCodeForBiz(input.businessType)],
      '缺少分配/调整管家权限',
    );
    const effectiveInsertType = input.insertType ?? 1;
    const effectiveCoverType = input.coverType ?? undefined;

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertMembersInCompany(tx, tenant.companyId, [input.butlerMemberId]);

      let resolvedHousingId = input.housingId ?? null;
      if (!resolvedHousingId && input.roomId) {
        const roomMeta = await tx.room.findFirst({
          where: { id: input.roomId, deletedAt: null },
          select: { housingId: true },
        });
        if (roomMeta) {
          resolvedHousingId = roomMeta.housingId;
        }
      }
      if (!resolvedHousingId && input.communityId) {
        const commHousing = await tx.housing.findFirst({
          where: { communityId: input.communityId, deletedAt: null },
          select: { id: true },
        });
        if (commHousing) {
          resolvedHousingId = commHousing.id;
        }
      }
      if (!resolvedHousingId) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
      }

      const housing = await tx.housing.findFirst({
        where: { id: resolvedHousingId, deletedAt: null },
        select: {
          id: true,
          communityId: true,
          businessType: true,
          butlerMemberId: true,
          storeId: true,
          groupId: true,
          salesmanMemberId: true,
          helperMemberId: true,
          creatorMemberId: true,
        },
      });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
      }
      await this.assertHousingInScopeInTx(tx, tenant, housing);
      const useScope = !isUnrestrictedScope(tenant);
      const scopeRoomWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
      const scopeHousingWhere = buildPrimaryHousingOperationalScopeWhere(tenant);

      if (input.targetScope === 'ROOM') {
        if (!input.roomId) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '出房管家分配必须指定房间 ID',
          );
        }
        const room = await tx.room.findFirst({
          where: { id: input.roomId, deletedAt: null },
          select: { id: true, housingId: true, businessType: true, roomButlerMemberId: true },
        });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在');
        }
        await this.assertRoomInScopeInTx(tx, tenant, room.id);

        let targetRooms: Array<{ id: string; housingId: string; roomButlerMemberId: string | null }> = [];
        if (effectiveInsertType === 1) {
          targetRooms = [room];
        } else if (effectiveInsertType === 2) {
          const commRooms = await tx.room.findMany({
            where: {
              deletedAt: null,
              businessType: input.businessType,
              housing: { communityId: housing.communityId, deletedAt: null },
              ...(useScope ? { AND: [scopeRoomWhere] } : {}),
            },
            select: { id: true, housingId: true, roomButlerMemberId: true },
          });
          const conflicts = commRooms.filter(
            (r) => r.roomButlerMemberId !== null && r.roomButlerMemberId !== input.butlerMemberId,
          );
          if (effectiveCoverType === undefined && conflicts.length > 0) {
            return {
              value: 'next_step',
              status: 'next_step',
              nextStep: 'next_step',
              conflictCount: conflicts.length,
            };
          }
          targetRooms =
            effectiveCoverType === 2 ? commRooms.filter((r) => r.roomButlerMemberId === null) : commRooms;
        } else {
          const prevButlerId = input.previousButlerMemberId ?? room.roomButlerMemberId;
          if (!prevButlerId) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '当前房间未设置原出房管家，无法批量替换',
            );
          }
          targetRooms = await tx.room.findMany({
            where: {
              deletedAt: null,
              businessType: input.businessType,
              roomButlerMemberId: prevButlerId,
              ...(useScope ? { AND: [scopeRoomWhere] } : {}),
            },
            select: { id: true, housingId: true, roomButlerMemberId: true },
          });
        }

        for (const tr of targetRooms) {
          await tx.room.update({
            where: { id: tr.id },
            data: { roomButlerMemberId: input.butlerMemberId, version: { increment: 1 } },
          });
          await tx.butlerAssignmentRecord.create({
            data: {
              companyId: tenant.companyId,
              targetScope: 'ROOM',
              businessType: input.businessType,
              housingId: tr.housingId,
              roomId: tr.id,
              previousButlerMemberId: tr.roomButlerMemberId,
              nextButlerMemberId: input.butlerMemberId,
              creatorMemberId: tenant.memberId,
              insertType: effectiveInsertType,
              coverType: effectiveCoverType ?? null,
            },
          });
        }

        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'Room',
          entityId: room.id,
          actionCode: 'ROOM_BUTLER_ASSIGNED',
          actorMemberId: tenant.memberId,
          requestId: tenant.requestId,
          afterState: {
            targetScope: 'ROOM',
            insertType: effectiveInsertType,
            coverType: effectiveCoverType ?? null,
            butlerMemberId: input.butlerMemberId,
            updatedCount: targetRooms.length,
          },
        });

        return {
          targetScope: 'ROOM',
          updatedCount: targetRooms.length,
          butlerMemberId: input.butlerMemberId,
          roomId: room.id,
        };
      }

      // HOUSING scope
      let targetHousings: Array<{ id: string; butlerMemberId: string | null }> = [];
      if (effectiveInsertType === 1) {
        targetHousings = [{ id: housing.id, butlerMemberId: housing.butlerMemberId }];
      } else if (effectiveInsertType === 2) {
        const commHousings = await tx.housing.findMany({
          where: {
            deletedAt: null,
            communityId: housing.communityId,
            businessType: input.businessType,
            ...(useScope ? { AND: [scopeHousingWhere] } : {}),
          },
          select: { id: true, butlerMemberId: true },
        });
        const conflicts = commHousings.filter(
          (h) => h.butlerMemberId !== null && h.butlerMemberId !== input.butlerMemberId,
        );
        if (effectiveCoverType === undefined && conflicts.length > 0) {
          return {
            value: 'next_step',
            status: 'next_step',
            nextStep: 'next_step',
            conflictCount: conflicts.length,
          };
        }
        targetHousings =
          effectiveCoverType === 2 ? commHousings.filter((h) => h.butlerMemberId === null) : commHousings;
      } else {
        const prevButlerId = input.previousButlerMemberId ?? housing.butlerMemberId;
        if (!prevButlerId) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '当前房源未设置原管家，无法批量替换',
          );
        }
        targetHousings = await tx.housing.findMany({
          where: {
            deletedAt: null,
            businessType: input.businessType,
            butlerMemberId: prevButlerId,
            ...(useScope ? { AND: [scopeHousingWhere] } : {}),
          },
          select: { id: true, butlerMemberId: true },
        });
      }

      for (const th of targetHousings) {
        await tx.housing.update({
          where: { id: th.id },
          data: { butlerMemberId: input.butlerMemberId, version: { increment: 1 } },
        });
        await tx.room.updateMany({
          where: { housingId: th.id, deletedAt: null },
          data: { butlerMemberId: input.butlerMemberId, version: { increment: 1 } },
        });
        await tx.butlerAssignmentRecord.create({
          data: {
            companyId: tenant.companyId,
            targetScope: 'HOUSING',
            businessType: input.businessType,
            housingId: th.id,
            roomId: null,
            previousButlerMemberId: th.butlerMemberId,
            nextButlerMemberId: input.butlerMemberId,
            creatorMemberId: tenant.memberId,
            insertType: effectiveInsertType,
            coverType: effectiveCoverType ?? null,
          },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Housing',
        entityId: housing.id,
        actionCode: 'HOUSING_BUTLER_ASSIGNED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          targetScope: 'HOUSING',
          insertType: input.insertType,
          coverType: input.coverType ?? null,
          butlerMemberId: input.butlerMemberId,
          updatedCount: targetHousings.length,
        },
      });

      return {
        targetScope: 'HOUSING',
        updatedCount: targetHousings.length,
        butlerMemberId: input.butlerMemberId,
        housingId: housing.id,
      };
    });
  }

  async clearButler(tenant: TenantContext, targetScope: 'HOUSING' | 'ROOM', id: string) {
    assertHasAnyPermission(
      tenant,
      [AUTH_CODES.ADD_WHOLE_BURLER, AUTH_CODES.ADD_JOINT_BURLER, AUTH_CODES.ADD_FOCUS_BURLER],
      '缺少清空管家权限',
    );

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (targetScope === 'ROOM') {
        let room = await tx.room.findFirst({
          where: { id, deletedAt: null },
          select: { id: true, housingId: true, businessType: true, roomButlerMemberId: true },
        });
        if (!room) {
          const rec = await tx.butlerAssignmentRecord.findFirst({
            where: { id, targetScope: 'ROOM' },
            select: { roomId: true },
          });
          if (rec?.roomId) {
            room = await tx.room.findFirst({
              where: { id: rec.roomId, deletedAt: null },
              select: { id: true, housingId: true, businessType: true, roomButlerMemberId: true },
            });
          }
        }
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间或管家绑定不存在');
        }
        await this.assertRoomInScopeInTx(tx, tenant, room.id);
        assertHasAnyPermission(tenant, [butlerAuthCodeForBiz(room.businessType)], '缺少清空该业态管家权限');

        await tx.room.update({
          where: { id: room.id },
          data: { roomButlerMemberId: null, version: { increment: 1 } },
        });
        await tx.butlerAssignmentRecord.create({
          data: {
            companyId: tenant.companyId,
            targetScope: 'ROOM',
            businessType: room.businessType,
            housingId: room.housingId,
            roomId: room.id,
            previousButlerMemberId: room.roomButlerMemberId,
            nextButlerMemberId: null,
            creatorMemberId: tenant.memberId,
            insertType: 0,
            coverType: null,
          },
        });
        await appendAuditLog(tx, {
          companyId: tenant.companyId,
          entityType: 'Room',
          entityId: room.id,
          actionCode: 'ROOM_BUTLER_CLEARED',
          actorMemberId: tenant.memberId,
          requestId: tenant.requestId,
          beforeState: { roomButlerMemberId: room.roomButlerMemberId },
          afterState: { roomButlerMemberId: null },
        });
        return { cleared: true, targetScope: 'ROOM', roomId: room.id };
      }

      let housing = await tx.housing.findFirst({
        where: { id, deletedAt: null },
        select: {
          id: true,
          businessType: true,
          butlerMemberId: true,
          storeId: true,
          groupId: true,
          salesmanMemberId: true,
          helperMemberId: true,
          creatorMemberId: true,
        },
      });
      if (!housing) {
        const rec = await tx.butlerAssignmentRecord.findFirst({
          where: { id, targetScope: 'HOUSING' },
          select: { housingId: true },
        });
        if (rec?.housingId) {
          housing = await tx.housing.findFirst({
            where: { id: rec.housingId, deletedAt: null },
            select: {
              id: true,
              businessType: true,
              butlerMemberId: true,
              storeId: true,
              groupId: true,
              salesmanMemberId: true,
              helperMemberId: true,
              creatorMemberId: true,
            },
          });
        }
      }
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源或管家绑定不存在');
      }
      await this.assertHousingInScopeInTx(tx, tenant, housing);
      assertHasAnyPermission(tenant, [butlerAuthCodeForBiz(housing.businessType)], '缺少清空该业态管家权限');

      await tx.housing.update({
        where: { id: housing.id },
        data: { butlerMemberId: null, version: { increment: 1 } },
      });
      await tx.room.updateMany({
        where: { housingId: housing.id, deletedAt: null },
        data: { butlerMemberId: null, version: { increment: 1 } },
      });
      await tx.butlerAssignmentRecord.create({
        data: {
          companyId: tenant.companyId,
          targetScope: 'HOUSING',
          businessType: housing.businessType,
          housingId: housing.id,
          roomId: null,
          previousButlerMemberId: housing.butlerMemberId,
          nextButlerMemberId: null,
          creatorMemberId: tenant.memberId,
          insertType: 0,
          coverType: null,
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Housing',
        entityId: housing.id,
        actionCode: 'HOUSING_BUTLER_CLEARED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { butlerMemberId: housing.butlerMemberId },
        afterState: { butlerMemberId: null },
      });
      return { cleared: true, targetScope: 'HOUSING', housingId: housing.id };
    });
  }

  async listButlerRecords(
    tenant: TenantContext,
    targetScope: 'HOUSING' | 'ROOM',
    query: { housingId?: string; roomId?: string; page?: number; pageSize?: number },
  ) {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const useScope = !isUnrestrictedScope(tenant);
      const scopeHousingWhere = buildPrimaryHousingOperationalScopeWhere(tenant);
      const where: Prisma.ButlerAssignmentRecordWhereInput = {
        targetScope,
        ...(query.housingId ? { housingId: query.housingId } : {}),
        ...(query.roomId ? { roomId: query.roomId } : {}),
        ...(useScope ? { housing: scopeHousingWhere } : {}),
      };
      const [rows, total] = await Promise.all([
        tx.butlerAssignmentRecord.findMany({
          where,
          include: {
            previousButler: { select: { displayName: true } },
            nextButler: { select: { displayName: true } },
            creator: { select: { displayName: true } },
            housing: { select: { houseCode: true, doorNumber: true } },
            room: { select: { roomNumber: true } },
          },
          orderBy: [{ createdAt: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.butlerAssignmentRecord.count({ where }),
      ]);

      const items = rows.map((r) => ({
        id: r.id,
        targetScope: r.targetScope,
        businessType: r.businessType,
        housingId: r.housingId,
        roomId: r.roomId,
        houseCode: r.housing.houseCode,
        doorNumber: r.housing.doorNumber,
        roomNumber: r.room?.roomNumber ?? null,
        previousButlerMemberId: r.previousButlerMemberId,
        nextButlerMemberId: r.nextButlerMemberId,
        newButlerMemberId: r.nextButlerMemberId,
        butlerMemberId: r.nextButlerMemberId,
        previousUserName: r.previousButler?.displayName ?? null,
        previousButlerName: r.previousButler?.displayName ?? null,
        primaryUserName: r.previousButler?.displayName ?? null,
        nextUserName: r.nextButler?.displayName ?? null,
        nextButlerName: r.nextButler?.displayName ?? null,
        presentUserName: r.nextButler?.displayName ?? null,
        creatorMemberId: r.creatorMemberId,
        creatorName: r.creator.displayName,
        insertType: r.insertType,
        coverType: r.coverType,
        createdAt: r.createdAt.toISOString(),
      }));

      return { items, total, page, pageSize };
    });
  }

  // ==========================================================================
  // F4: Single-item Staff Update & Batch Salesman Transfer
  // ==========================================================================

  async updateHousingStaff(
    tenant: TenantContext,
    housingId: string,
    input: {
      salesmanMemberId?: string | null;
      helperMemberId?: string | null;
      butlerMemberId?: string | null;
      reason?: string | null;
      version?: number;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.housing.findFirst({
        where: { id: housingId, deletedAt: null },
      });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
      }
      await this.assertHousingInScopeInTx(tx, tenant, existing);

      assertHasAnyPermission(
        tenant,
        [salesmanAuthCodeForBiz(existing.businessType)],
        '缺少调整房源人员权限',
      );

      if (input.version !== undefined && existing.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, '房源版本已变更，请刷新重试');
      }

      await assertMembersInCompany(tx, tenant.companyId, [
        input.salesmanMemberId,
        input.helperMemberId,
        input.butlerMemberId,
      ]);

      const updated = await tx.housing.update({
        where: { id: housingId },
        data: {
          ...(input.salesmanMemberId !== undefined ? { salesmanMemberId: input.salesmanMemberId } : {}),
          ...(input.helperMemberId !== undefined ? { helperMemberId: input.helperMemberId } : {}),
          ...(input.butlerMemberId !== undefined ? { butlerMemberId: input.butlerMemberId } : {}),
          version: { increment: 1 },
        },
      });

      if (input.butlerMemberId !== undefined) {
        await tx.room.updateMany({
          where: { housingId, deletedAt: null },
          data: { butlerMemberId: input.butlerMemberId, version: { increment: 1 } },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Housing',
        entityId: housingId,
        actionCode: 'HOUSING_STAFF_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: {
          salesmanMemberId: existing.salesmanMemberId,
          helperMemberId: existing.helperMemberId,
          butlerMemberId: existing.butlerMemberId,
        },
        afterState: {
          salesmanMemberId: updated.salesmanMemberId,
          helperMemberId: updated.helperMemberId,
          butlerMemberId: updated.butlerMemberId,
          reason: input.reason ?? null,
        },
      });

      return {
        id: updated.id,
        salesmanMemberId: updated.salesmanMemberId,
        helperMemberId: updated.helperMemberId,
        butlerMemberId: updated.butlerMemberId,
        version: updated.version,
      };
    });
  }

  async updateRoomStaff(
    tenant: TenantContext,
    roomId: string,
    input: {
      salesmanMemberId?: string | null;
      helperMemberId?: string | null;
      butlerMemberId?: string | null;
      roomButlerMemberId?: string | null;
      reason?: string | null;
      version?: number;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.room.findFirst({
        where: { id: roomId, deletedAt: null },
      });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在');
      }
      await this.assertRoomInScopeInTx(tx, tenant, existing.id);

      assertHasAnyPermission(
        tenant,
        [salesmanAuthCodeForBiz(existing.businessType)],
        '缺少调整房间人员权限',
      );

      if (input.version !== undefined && existing.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, '房间版本已变更，请刷新重试');
      }

      await assertMembersInCompany(tx, tenant.companyId, [
        input.salesmanMemberId,
        input.helperMemberId,
        input.butlerMemberId,
        input.roomButlerMemberId,
      ]);

      const updated = await tx.room.update({
        where: { id: roomId },
        data: {
          ...(input.salesmanMemberId !== undefined ? { salesmanMemberId: input.salesmanMemberId } : {}),
          ...(input.helperMemberId !== undefined ? { helperMemberId: input.helperMemberId } : {}),
          ...(input.butlerMemberId !== undefined ? { butlerMemberId: input.butlerMemberId } : {}),
          ...(input.roomButlerMemberId !== undefined ? { roomButlerMemberId: input.roomButlerMemberId } : {}),
          version: { increment: 1 },
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Room',
        entityId: roomId,
        actionCode: 'ROOM_STAFF_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: {
          salesmanMemberId: existing.salesmanMemberId,
          helperMemberId: existing.helperMemberId,
          butlerMemberId: existing.butlerMemberId,
          roomButlerMemberId: existing.roomButlerMemberId,
        },
        afterState: {
          salesmanMemberId: updated.salesmanMemberId,
          helperMemberId: updated.helperMemberId,
          butlerMemberId: updated.butlerMemberId,
          roomButlerMemberId: updated.roomButlerMemberId,
          reason: input.reason ?? null,
        },
      });

      return {
        id: updated.id,
        salesmanMemberId: updated.salesmanMemberId,
        helperMemberId: updated.helperMemberId,
        butlerMemberId: updated.butlerMemberId,
        roomButlerMemberId: updated.roomButlerMemberId,
        version: updated.version,
      };
    });
  }

  async getSalesmanPreview(
    tenant: TenantContext,
    query: {
      businessType?: string;
      housingId?: string;
      roomId?: string;
      oldSalesmanMemberId?: string;
      transferSide?: 'LANDLORD' | 'ROOM' | 'BOTH';
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const useScope = !isUnrestrictedScope(tenant);
      const scopeRoomWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
      const scopeHousingWhere = buildPrimaryHousingOperationalScopeWhere(tenant);
      if (query.oldSalesmanMemberId) {
        const [housingCount, roomCount] = await Promise.all([
          tx.housing.count({
            where: {
              deletedAt: null,
              salesmanMemberId: query.oldSalesmanMemberId,
              ...(query.businessType ? { businessType: query.businessType as BizType } : {}),
              ...(useScope ? { AND: [scopeHousingWhere] } : {}),
            },
          }),
          tx.room.count({
            where: {
              deletedAt: null,
              salesmanMemberId: query.oldSalesmanMemberId,
              ...(query.businessType ? { businessType: query.businessType as BizType } : {}),
              ...(useScope ? { AND: [scopeRoomWhere] } : {}),
            },
          }),
        ]);
        return {
          oldSalesmanMemberId: query.oldSalesmanMemberId,
          businessType: query.businessType ?? null,
          housingCount,
          roomCount,
        };
      }
      if (query.transferSide === 'ROOM' && query.roomId) {
        const room = await tx.room.findFirst({
          where: { id: query.roomId, deletedAt: null },
          include: { salesman: { select: { id: true, displayName: true } } },
        });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在');
        }
        await this.assertRoomInScopeInTx(tx, tenant, room.id);
        return {
          transferSide: 'ROOM',
          housingId: room.housingId,
          roomId: room.id,
          salesmanMemberId: room.salesmanMemberId ?? null,
          oldSalesmanMemberId: room.salesmanMemberId ?? null,
          salesmanName: room.salesman?.displayName ?? null,
          oldSalesmanName: room.salesman?.displayName ?? null,
        };
      }

      if (query.housingId) {
        const housing = await tx.housing.findFirst({
          where: { id: query.housingId, deletedAt: null },
          include: { salesman: { select: { id: true, displayName: true } } },
        });
        if (!housing) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
        }
        await this.assertHousingInScopeInTx(tx, tenant, housing);
        return {
          transferSide: query.transferSide ?? 'LANDLORD',
          housingId: housing.id,
          roomId: query.roomId ?? null,
          salesmanMemberId: housing.salesmanMemberId ?? null,
          oldSalesmanMemberId: housing.salesmanMemberId ?? null,
          salesmanName: housing.salesman?.displayName ?? null,
          oldSalesmanName: housing.salesman?.displayName ?? null,
        };
      }

      if (query.roomId) {
        const room = await tx.room.findFirst({
          where: { id: query.roomId, deletedAt: null },
          include: { salesman: { select: { id: true, displayName: true } } },
        });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在');
        }
        await this.assertRoomInScopeInTx(tx, tenant, room.id);
        return {
          transferSide: query.transferSide ?? 'ROOM',
          housingId: room.housingId,
          roomId: room.id,
          salesmanMemberId: room.salesmanMemberId ?? null,
          oldSalesmanMemberId: room.salesmanMemberId ?? null,
          salesmanName: room.salesman?.displayName ?? null,
          oldSalesmanName: room.salesman?.displayName ?? null,
        };
      }

      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '请提供 housingId 或 roomId',
      );
    });
  }

  async batchTransferSalesman(
    tenant: TenantContext,
    input: {
      businessType: BizType;
      transferSide: 'LANDLORD' | 'ROOM' | 'BOTH';
      oldSalesmanMemberId: string;
      newSalesmanMemberId: string;
      housingIds?: string[];
      roomIds?: string[];
    },
  ) {
    assertHasAnyPermission(
      tenant,
      [salesmanAuthCodeForBiz(input.businessType)],
      '缺少批量修改业务员权限',
    );

    if (
      (Array.isArray(input.housingIds) && input.housingIds.length === 0) ||
      (Array.isArray(input.roomIds) && input.roomIds.length === 0)
    ) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '指定迁移的房源或房间列表不能为空数组',
      );
    }

    if (input.oldSalesmanMemberId === input.newSalesmanMemberId) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '新业务员不能与原业务员相同，请重新选择',
      );
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      await assertMembersInCompany(tx, tenant.companyId, [input.newSalesmanMemberId]);
      const useScope = !isUnrestrictedScope(tenant);
      const scopeRoomWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
      const scopeHousingWhere = buildPrimaryHousingOperationalScopeWhere(tenant);

      let updatedHousingCount = 0;
      let updatedRoomCount = 0;

      if (input.transferSide === 'LANDLORD' || input.transferSide === 'BOTH') {
        const housingWhere: Prisma.HousingWhereInput = {
          deletedAt: null,
          businessType: input.businessType,
          salesmanMemberId: input.oldSalesmanMemberId,
          ...(input.housingIds && input.housingIds.length > 0 ? { id: { in: input.housingIds } } : {}),
          ...(useScope ? { AND: [scopeHousingWhere] } : {}),
        };
        const targetHousings = await tx.housing.findMany({
          where: housingWhere,
          select: { id: true },
        });
        if (targetHousings.length > 0) {
          const ids = targetHousings.map((h) => h.id);
          const res = await tx.housing.updateMany({
            where: { id: { in: ids } },
            data: { salesmanMemberId: input.newSalesmanMemberId, version: { increment: 1 } },
          });
          updatedHousingCount = res.count;

          await tx.contractTreaty.updateMany({
            where: {
              housingId: { in: ids },
              rentType: 'LANDLORD_PAYABLE',
              salesmanMemberId: input.oldSalesmanMemberId,
              deletedAt: null,
              contractStatus: { notIn: ['SETTLED_CLOSED', 'TERMINATED'] },
            },
            data: { salesmanMemberId: input.newSalesmanMemberId, version: { increment: 1 } },
          });
        }
      }

      if (input.transferSide === 'ROOM' || input.transferSide === 'BOTH') {
        const roomWhere: Prisma.RoomWhereInput = {
          deletedAt: null,
          businessType: input.businessType,
          salesmanMemberId: input.oldSalesmanMemberId,
          ...(input.roomIds && input.roomIds.length > 0 ? { id: { in: input.roomIds } } : {}),
          ...(input.housingIds && input.housingIds.length > 0 ? { housingId: { in: input.housingIds } } : {}),
          ...(useScope ? { AND: [scopeRoomWhere] } : {}),
        };
        const targetRooms = await tx.room.findMany({
          where: roomWhere,
          select: { id: true },
        });
        if (targetRooms.length > 0) {
          const ids = targetRooms.map((r) => r.id);
          const res = await tx.room.updateMany({
            where: { id: { in: ids } },
            data: { salesmanMemberId: input.newSalesmanMemberId, version: { increment: 1 } },
          });
          updatedRoomCount = res.count;

          await tx.contractTreaty.updateMany({
            where: {
              roomId: { in: ids },
              rentType: 'TENANT_RECEIVABLE',
              salesmanMemberId: input.oldSalesmanMemberId,
              deletedAt: null,
              contractStatus: { notIn: ['SETTLED_CLOSED', 'TERMINATED'] },
            },
            data: { salesmanMemberId: input.newSalesmanMemberId, version: { increment: 1 } },
          });
        }
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Housing',
        entityId: tenant.companyId,
        actionCode: 'BATCH_TRANSFER_SALESMAN',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          businessType: input.businessType,
          transferSide: input.transferSide,
          oldSalesmanMemberId: input.oldSalesmanMemberId,
          newSalesmanMemberId: input.newSalesmanMemberId,
          updatedHousingCount,
          updatedRoomCount,
        },
      });

      return {
        updatedHousingCount,
        updatedRoomCount,
        updatedCount: updatedHousingCount + updatedRoomCount,
      };
    });
  }

  // ==========================================================================
  // F5: Store & Group Batch Transfer (Preserving houseCode & Historical Flows)
  // ==========================================================================

  private async validateStoreTransferInTx(
    tx: TenantTxClient,
    tenant: TenantContext,
    input: {
      transferType: 1 | 2;
      businessType: BizType;
      beforeStoreId: string;
      beforeGroupId?: string | null;
      afterStoreId?: string;
      afterGroupId?: string | null;
      housingIds?: string[];
    },
  ) {
    const companyId = tenant.companyId;
    if (Array.isArray(input.housingIds) && input.housingIds.length === 0) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '指定转移的房源 ID 列表不能为空数组',
      );
    }

    const beforeStore = await tx.storeFront.findFirst({
      where: { id: input.beforeStoreId, deletedAt: null },
      select: { id: true, storeName: true, cityId: true },
    });
    if (!beforeStore) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '原门店不存在');
    }

    const useScope = !tenant.isSuperManager && tenant.dataRange !== 'COMPANY';
    if (useScope) {
      const p = tenant.visibleRangePolicy;
      if (tenant.dataRange === 'CITY') {
        const allowedCities = Array.from(
          new Set([...(tenant.cityId ? [tenant.cityId] : []), ...(p.canSeeCityIds || [])]),
        );
        if (!allowedCities.includes(beforeStore.cityId)) {
          throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '无权操作该门店的房源转移');
        }
      } else {
        const allowedStores = Array.from(
          new Set([...(tenant.storeId ? [tenant.storeId] : []), ...(p.canSeeStoreIds || [])]),
        );
        if (!allowedStores.includes(beforeStore.id)) {
          throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '无权操作非本门店的房源转移');
        }
      }
    }

    let targetStoreName = beforeStore.storeName;
    if (input.transferType === 1) {
      if (!input.afterStoreId) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '请选择目标门店');
      }
      const afterStore = await tx.storeFront.findFirst({
        where: { id: input.afterStoreId, deletedAt: null },
        select: { id: true, storeName: true, houseCodePrefix: true },
      });
      if (!afterStore) {
        throw new DomainHttpException(
          HttpStatus.NOT_FOUND,
          ERROR_CODES.NOT_FOUND,
          '目标门店不存在或不属于当前企业',
        );
      }
      targetStoreName = afterStore.storeName;

      // Verify houseCodePrefix on StoreFront OR STORE-scoped RENTAL_DEFAULT BusinessRuleConfig
      let hasPrefix = Boolean(afterStore.houseCodePrefix?.trim());
      if (!hasPrefix) {
        const storeRules = await tx.businessRuleConfig.findMany({
          where: {
            companyId,
            scopeType: 'STORE',
            scopeId: afterStore.id,
            ruleDomain: 'RENTAL_DEFAULT',
            ruleKey: { in: ['qft_lease_preferences', `rental_defaults:${input.businessType}`] },
          },
          select: { rulePayload: true },
        });
        hasPrefix = storeRules.some((r) => {
          const payload = (r.rulePayload || {}) as Record<string, unknown>;
          return typeof payload.houseCodePrefix === 'string' && payload.houseCodePrefix.trim().length > 0;
        });
      }
      if (!hasPrefix) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '错误码 10104：目标门店未配置房源编号前缀(houseCodePrefix)，请先配置后再转移',
        );
      }
    } else {
      if (!input.beforeGroupId) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '本组房源转移必须指定原分组 ID (beforeGroupId)',
        );
      }
      if (!input.afterGroupId) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '请选择目标分组 (afterGroupId)',
        );
      }
      const [bg, ag] = await Promise.all([
        tx.storeGroup.findFirst({
          where: { id: input.beforeGroupId, deletedAt: null },
          select: { id: true, storeId: true },
        }),
        tx.storeGroup.findFirst({
          where: { id: input.afterGroupId, deletedAt: null },
          select: { id: true, storeId: true },
        }),
      ]);
      if (!bg || !ag) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '原分组或目标分组不存在');
      }
      if (bg.storeId !== input.beforeStoreId || ag.storeId !== input.beforeStoreId) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '原分组与目标分组必须均属于原门店 (beforeStoreId)',
        );
      }
    }

    const scopeHousingWhere = buildPrimaryHousingOperationalScopeWhere(tenant);
    const housingWhere: Prisma.HousingWhereInput = {
      deletedAt: null,
      businessType: input.businessType,
      storeId: input.beforeStoreId,
      ...(input.transferType === 2 ? { groupId: input.beforeGroupId! } : {}),
      ...(input.housingIds && input.housingIds.length > 0 ? { id: { in: input.housingIds } } : {}),
      ...(useScope ? { AND: [scopeHousingWhere] } : {}),
    };

    const housings = await tx.housing.findMany({
      where: housingWhere,
      select: { id: true, houseCode: true, doorNumber: true },
    });
    const housingIds = housings.map((h) => h.id);
    const rooms =
      housingIds.length > 0
        ? await tx.room.findMany({
            where: { housingId: { in: housingIds }, deletedAt: null },
            select: { id: true },
          })
        : [];
    const roomIds = rooms.map((r) => r.id);

    return { housings, housingIds, roomIds, targetStoreName };
  }

  async previewStoreTransfer(
    tenant: TenantContext,
    input: {
      transferType: 1 | 2;
      businessType: BizType;
      beforeStoreId: string;
      beforeGroupId?: string | null;
      afterStoreId?: string;
      afterGroupId?: string | null;
      housingIds?: string[];
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const { housings, housingIds, roomIds } = await this.validateStoreTransferInTx(tx, tenant, input);
      const [contractCount, workOrderCount] =
        housingIds.length > 0
          ? await Promise.all([
              tx.contractTreaty.count({
                where: {
                  housingId: { in: housingIds },
                  deletedAt: null,
                  contractStatus: { notIn: ['SETTLED_CLOSED', 'TERMINATED'] },
                },
              }),
              roomIds.length > 0
                ? tx.repairWorkOrder.count({
                    where: {
                      roomId: { in: roomIds },
                      deletedAt: null,
                      orderStatus: { notIn: ['CLOSED_ARCHIVED', 'CANCELLED'] },
                    },
                  })
                : Promise.resolve(0),
            ])
          : [0, 0];

      return {
        housingCount: housings.length,
        affectedHousingCount: housings.length,
        roomCount: roomIds.length,
        affectedRoomCount: roomIds.length,
        contractCount,
        workOrderCount,
        items: housings.slice(0, 50),
      };
    });
  }

  async executeStoreTransfer(
    tenant: TenantContext,
    input: {
      transferType: 1 | 2;
      businessType: BizType;
      beforeStoreId: string;
      beforeGroupId?: string | null;
      afterStoreId?: string;
      afterGroupId?: string | null;
      housingIds?: string[];
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const { housingIds, roomIds, targetStoreName } = await this.validateStoreTransferInTx(
        tx,
        tenant,
        input,
      );

      const newStoreId = input.transferType === 1 ? input.afterStoreId! : input.beforeStoreId;
      const newGroupId =
        input.transferType === 2 ? input.afterGroupId! : (input.afterGroupId ?? null);

      let migratedWorkOrderCount = 0;

      if (housingIds.length > 0) {
        // 1. Update Housing & Room store/group (NEVER mutate houseCode!)
        await tx.housing.updateMany({
          where: { id: { in: housingIds } },
          data: {
            storeId: newStoreId,
            groupId: newGroupId,
            version: { increment: 1 },
          },
        });

        if (roomIds.length > 0) {
          await tx.room.updateMany({
            where: { id: { in: roomIds } },
            data: {
              storeId: newStoreId,
              groupId: newGroupId,
              version: { increment: 1 },
            },
          });
        }

        // 2. Cascade active non-settled ContractTreaty
        await tx.contractTreaty.updateMany({
          where: {
            housingId: { in: housingIds },
            deletedAt: null,
            contractStatus: { notIn: ['SETTLED_CLOSED', 'TERMINATED'] },
          },
          data: { storeId: newStoreId, version: { increment: 1 } },
        });

        // 3. Cascade unpaid FinanceBill ONLY (NEVER touch FinanceFlowRecord!)
        await tx.financeBill.updateMany({
          where: {
            OR: [
              { housingId: { in: housingIds } },
              ...(roomIds.length > 0 ? [{ roomId: { in: roomIds } }] : []),
            ],
            deletedAt: null,
            billStatus: { in: ['PENDING', 'PARTIAL', 'OVERDUE'] },
          },
          data: { storeId: newStoreId, version: { increment: 1 } },
        });

        // 4. Cascade operational entities (RepairWorkOrder, PatrolTask, DecorateReport, GoodsWorkOrder, PropertyAsset)
        const housingOrRoomFilter = {
          OR: [
            { housingId: { in: housingIds } },
            ...(roomIds.length > 0 ? [{ roomId: { in: roomIds } }] : []),
          ],
        };

        if (roomIds.length > 0) {
          const movingOrders: Prisma.RepairWorkOrderWhereInput = {
            roomId: { in: roomIds },
            deletedAt: null,
            orderStatus: { notIn: ['CLOSED_ARCHIVED', 'CANCELLED'] },
          };
          if (input.transferType === 1 && newStoreId !== input.beforeStoreId) {
            await cancelRoomCreditPostApprovals(tx, { ...movingOrders, storeId: { not: newStoreId } });
          }
          const woRes = await tx.repairWorkOrder.updateMany({
            where: movingOrders,
            data: { storeId: newStoreId, version: { increment: 1 } },
          });
          migratedWorkOrderCount = woRes.count;
        }

        await tx.patrolTask.updateMany({
          where: housingOrRoomFilter,
          data: { storeId: newStoreId, storeName: targetStoreName },
        });

        await tx.decorateReport.updateMany({
          where: { ...housingOrRoomFilter, deletedAt: null },
          data: { storeId: newStoreId },
        });

        await tx.goodsWorkOrder.updateMany({
          where: { ...housingOrRoomFilter, deletedAt: null },
          data: { storeId: newStoreId },
        });

        await tx.propertyAsset.updateMany({
          where: { ...housingOrRoomFilter, deletedAt: null },
          data: { storeId: newStoreId },
        });

        await tx.smartDevice.updateMany({
          where: housingOrRoomFilter,
          data: { storeId: newStoreId },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'StoreFront',
        entityId: newStoreId,
        actionCode: 'HOUSING_TRANSFER_STORE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          transferType: input.transferType,
          businessType: input.businessType,
          beforeStoreId: input.beforeStoreId,
          afterStoreId: newStoreId,
          beforeGroupId: input.beforeGroupId ?? null,
          afterGroupId: newGroupId,
          transferredHousingCount: housingIds.length,
          transferredRoomCount: roomIds.length,
          migratedWorkOrderCount,
        },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'StoreFront', newStoreId, 'housing.store_transferred', {
        housingIds,
        roomIds,
        newStoreId,
        newGroupId,
      });

      return {
        transferredHousingCount: housingIds.length,
        transferredRoomCount: roomIds.length,
        migratedWorkOrderCount,
        targetStoreName,
      };
    });
  }
}

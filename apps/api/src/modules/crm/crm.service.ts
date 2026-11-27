import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { encryptPii, hmacBlindIndex, maskPhone, toMoneyStr } from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import {
  assertStoreIdInTenantScope,
  isUnrestrictedScope,
  resolveAllowedGroupIds,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { defaultWorkStoreGroupId, defaultWorkStoreId, workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';

@Injectable()
export class CrmService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private buildReserveHousingScopeWhere(tenant: TenantContext): Prisma.ReserveHousingWhereInput {
    return { AND: [workStoreWhere(tenant), this.buildReserveHousingScopeConditions(tenant)] };
  }

  private buildReserveHousingScopeConditions(tenant: TenantContext): Prisma.ReserveHousingWhereInput {
    if (isUnrestrictedScope(tenant)) return { deletedAt: null };
    const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant)!;
    const storeFilter: Prisma.StringFilter<'ReserveHousing'> =
      allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };
    const visibleGroups = tenant.primaryVisibleStoreIds ? tenant.visibleRangePolicy.canSeeStoreGroupIds : [];
    const storeScope = visibleGroups.length > 0
      ? { OR: [{ storeId: storeFilter }, { groupId: { in: visibleGroups } }] }
      : { storeId: storeFilter };
    const selfOr: Prisma.ReserveHousingWhereInput[] = [
      { plateType: 'PUBLIC' },
      { salesmanMemberId: tenant.memberId },
      { followerMemberId: tenant.memberId },
    ];
    if (tenant.dataRange === 'SELF') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    if (tenant.dataRange === 'GROUP') {
      const allowedGroups = resolveAllowedGroupIds(tenant);
      return {
        deletedAt: null,
        AND: [storeScope, { OR: [...(allowedGroups.length > 0 ? [{ groupId: { in: allowedGroups } }] : []), ...selfOr] }],
      };
    }
    if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    return { deletedAt: null, ...storeScope };
  }

  private buildReserveCustomerScopeWhere(tenant: TenantContext): Prisma.ReserveCustomerWhereInput {
    return { AND: [workStoreWhere(tenant), this.buildReserveCustomerScopeConditions(tenant)] };
  }

  private buildReserveCustomerScopeConditions(tenant: TenantContext): Prisma.ReserveCustomerWhereInput {
    if (isUnrestrictedScope(tenant)) return { deletedAt: null };
    const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant)!;
    const storeFilter: Prisma.StringFilter<'ReserveCustomer'> =
      allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };
    const visibleGroups = tenant.primaryVisibleStoreIds ? tenant.visibleRangePolicy.canSeeStoreGroupIds : [];
    const storeScope = visibleGroups.length > 0
      ? { OR: [{ storeId: storeFilter }, { groupId: { in: visibleGroups } }] }
      : { storeId: storeFilter };
    const selfOr: Prisma.ReserveCustomerWhereInput[] = [
      { publicOrPrivate: 2 },
      { salesmanMemberId: tenant.memberId },
      { followerMemberId: tenant.memberId },
    ];
    if (tenant.dataRange === 'SELF') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    if (tenant.dataRange === 'GROUP') {
      const allowedGroups = resolveAllowedGroupIds(tenant);
      return {
        deletedAt: null,
        AND: [storeScope, { OR: [...(allowedGroups.length > 0 ? [{ groupId: { in: allowedGroups } }] : []), ...selfOr] }],
      };
    }
    if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    return { deletedAt: null, ...storeScope };
  }

  private async assertReserveHousingInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = this.buildReserveHousingScopeWhere(tenant);
    const found = await tx.reserveHousing.findFirst({
      where: { AND: [scopeWhere, { id }] },
      select: { id: true },
    });
    if (!found) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
    }
  }

  private async assertReserveCustomerInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = this.buildReserveCustomerScopeWhere(tenant);
    const found = await tx.reserveCustomer.findFirst({
      where: { AND: [scopeWhere, { id }] },
      select: { id: true },
    });
    if (!found) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
    }
  }

  private prependFollowUpLog(
    existingLogs: unknown,
    note: string | undefined,
    actorName: string,
  ): Record<string, unknown>[] | undefined {
    const trimmed = note?.trim();
    if (!trimmed) return undefined;
    const prev = Array.isArray(existingLogs) ? (existingLogs as Record<string, unknown>[]) : [];
    return [
      {
        id: randomUUID(),
        content: trimmed,
        actorName: actorName || '系统用户',
        createdAt: new Date().toISOString(),
      },
      ...prev,
    ];
  }

  async listReserveHousings(
    tenant: TenantContext,
    filters: { plateType?: string; auditStatus?: string; businessType?: string; storeId?: string },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildReserveHousingScopeWhere(tenant);
      const where: Prisma.ReserveHousingWhereInput = {
        AND: [
          scopeWhere,
          ...(filters.plateType ? [{ plateType: filters.plateType }] : []),
          ...(filters.auditStatus ? [{ auditStatus: filters.auditStatus as Prisma.EnumAuditGateStatusFilter }] : []),
          ...(filters.businessType ? [{ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter }] : []),
          workStoreWhere(tenant, filters.storeId),
        ],
      };

      const [items, total] = await Promise.all([
        tx.reserveHousing.findMany({
          where,
          include: { store: { select: { storeName: true } } },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.reserveHousing.count({ where }),
      ]);

      return {
        items: items.map((r) => ({
          id: r.id,
          storeId: r.storeId,
          storeName: r.store.storeName,
          businessType: r.businessType,
          plateType: r.plateType,
          auditStatus: r.auditStatus,
          propertyAddress: r.propertyAddress,
          ownerSurname: r.ownerSurname,
          ownerPhoneMasked: r.ownerPhoneMasked,
          sourceChannelCode: r.sourceChannelCode,
          renovationState: r.renovationState,
          expectedPrice: r.expectedPrice ? toMoneyStr(r.expectedPrice) : null,
          salesmanMemberId: r.salesmanMemberId ?? null,
          followerMemberId: r.followerMemberId ?? null,
          followUpAt: r.followUpAt?.toISOString() ?? null,
          followUpLogs: Array.isArray(r.followUpLogs) ? r.followUpLogs : [],
          createdAt: r.createdAt.toISOString(),
        })),
        total,
      };
    });
  }

  async createReserveHousing(
    tenant: TenantContext,
    input: {
      storeId?: string;
      groupId?: string | null;
      businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      plateType: 'PRIVATE' | 'PUBLIC';
      propertyAddress: string;
      ownerSurname?: string | null;
      ownerPhone?: string | null;
      sourceChannelCode?: string | null;
      renovationState?: string | null;
      expectedPrice?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const storeId = input.storeId ?? defaultWorkStoreId(tenant);
      assertStoreIdInTenantScope(tenant, storeId, '所属门店不存在或超出数据权限范围');
      const store = await tx.storeFront.findFirst({ where: { id: storeId, deletedAt: null }, select: { id: true } });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标门店不存在');
      }
      if (input.groupId && !(await tx.storeGroup.findFirst({
        where: { id: input.groupId, storeId, deletedAt: null }, select: { id: true },
      }))) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选门店下的关联分组不存在');
      }
      const created = await tx.reserveHousing.create({
        data: {
          companyId: tenant.companyId,
          storeId,
          groupId: input.groupId ?? await defaultWorkStoreGroupId(tx, tenant, storeId),
          businessType: input.businessType,
          plateType: input.plateType,
          auditStatus: 'PENDING',
          propertyAddress: input.propertyAddress,
          ownerSurname: input.ownerSurname ?? null,
          ownerPhoneEncrypted: input.ownerPhone ? encryptPii(input.ownerPhone) : null,
          ownerPhoneMasked: input.ownerPhone ? maskPhone(input.ownerPhone) : null,
          sourceChannelCode: input.sourceChannelCode ?? null,
          renovationState: input.renovationState ?? null,
          expectedPrice: input.expectedPrice ?? null,
          salesmanMemberId: tenant.memberId,
          followerMemberId: tenant.memberId,
          followUpAt: new Date(),
        },
        include: { store: { select: { storeName: true } } },
      });

      return {
        id: created.id,
        storeId: created.storeId,
        storeName: created.store.storeName,
        businessType: created.businessType,
        plateType: created.plateType,
        auditStatus: created.auditStatus,
        propertyAddress: created.propertyAddress,
        ownerSurname: created.ownerSurname,
        ownerPhoneMasked: created.ownerPhoneMasked,
        expectedPrice: created.expectedPrice ? toMoneyStr(created.expectedPrice) : null,
      };
    });
  }

  async updateReserveHousing(
    tenant: TenantContext,
    id: string,
    input: {
      businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      propertyAddress?: string;
      ownerSurname?: string | null;
      ownerPhone?: string | null;
      sourceChannelCode?: string | null;
      renovationState?: string | null;
      expectedPrice?: string | null;
      plateType?: 'PRIVATE' | 'PUBLIC';
      followUpNow?: boolean;
      followUpNote?: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, existing.id);
      const nextLogs = this.prependFollowUpLog(existing.followUpLogs, input.followUpNote, tenant.displayName);

      const updated = await tx.reserveHousing.update({
        where: { id },
        data: {
          ...(input.businessType !== undefined ? { businessType: input.businessType } : {}),
          ...(input.propertyAddress !== undefined ? { propertyAddress: input.propertyAddress } : {}),
          ...(input.plateType !== undefined ? { plateType: input.plateType } : {}),
          ...(input.ownerSurname !== undefined ? { ownerSurname: input.ownerSurname } : {}),
          ...(input.ownerPhone !== undefined
            ? input.ownerPhone
              ? { ownerPhoneEncrypted: encryptPii(input.ownerPhone), ownerPhoneMasked: maskPhone(input.ownerPhone) }
              : { ownerPhoneEncrypted: null, ownerPhoneMasked: null }
            : {}),
          ...(input.sourceChannelCode !== undefined ? { sourceChannelCode: input.sourceChannelCode } : {}),
          ...(input.renovationState !== undefined ? { renovationState: input.renovationState } : {}),
          ...(input.expectedPrice !== undefined ? { expectedPrice: input.expectedPrice } : {}),
          ...(nextLogs ? { followUpLogs: nextLogs as Prisma.InputJsonValue, followUpAt: new Date() } : {}),
          ...(!nextLogs && input.followUpNow ? { followUpAt: new Date() } : {}),
        },
      });
      return {
        id: updated.id,
        businessType: updated.businessType,
        propertyAddress: updated.propertyAddress,
        plateType: updated.plateType,
        auditStatus: updated.auditStatus,
        renovationState: updated.renovationState,
        expectedPrice: updated.expectedPrice ? toMoneyStr(updated.expectedPrice) : null,
        followUpAt: updated.followUpAt?.toISOString() ?? null,
        followUpLogs: Array.isArray(updated.followUpLogs) ? updated.followUpLogs : [],
      };
    });
  }

  async deleteReserveHousing(tenant: TenantContext, id: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, existing.id);
      await tx.reserveHousing.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      await tx.approvalInstance.updateMany({
        where: { bizEntityType: 'ReserveHousing', bizEntityId: id, auditStatus: { in: ['PENDING', 'IN_REVIEW'] } },
        data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
      });
    });
  }

  async submitReserveHousingApproval(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const reserve = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!reserve) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, reserve.id);
      const approvalNo = `SP-CB-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const approval = await tx.approvalInstance.create({
        data: {
          companyId: tenant.companyId,
          approvalNo,
          bizScene: 'RESERVE_HOUSING',
          bizEntityType: 'ReserveHousing',
          bizEntityId: reserve.id,
          requiredAuthCode: 'approval:business:decide',
          storeId: reserve.storeId,
          applicantMemberId: tenant.memberId,
          auditStatus: 'PENDING',
          payloadSnapshot: {
            address: reserve.propertyAddress,
            counterpartyName: reserve.ownerSurname ?? '业主线索',
            rentPrice: reserve.expectedPrice ? toMoneyStr(reserve.expectedPrice) : '0.00',
            businessType: reserve.businessType,
          },
        },
      });
      return { approvalId: approval.id, approvalNo: approval.approvalNo, bizScene: approval.bizScene };
    });
  }

  async convertReserveHousing(
    tenant: TenantContext,
    id: string,
    input: {
      communityId: string;
      doorNumber: string;
      building?: string | null;
      unitName?: string | null;
      roomNumber: string;
      pricingAmount: string;
      ownerFloorPrice?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const reserve = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!reserve) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, reserve.id);
      if (reserve.auditStatus !== 'APPROVED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '储备房源需先经过储备审批通过后方可转为正式房源',
        );
      }

      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
      });
      if (ledger && ledger.usedAmount + ledger.reservedAmount + 1 > ledger.totalPurchased) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.QUOTA_EXCEEDED, 'ROOM_COUNT quota exceeded');
      }

      const houseCode = `FY-CB-${Date.now().toString().slice(-5)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const housing = await tx.housing.create({
        data: {
          companyId: tenant.companyId,
          storeId: reserve.storeId,
          groupId: reserve.groupId ?? tenant.groupId,
          communityId: input.communityId,
          businessType: reserve.businessType,
          houseCode,
          building: input.building ?? null,
          unitName: input.unitName ?? null,
          doorNumber: input.doorNumber,
          ownerFloorPrice: input.ownerFloorPrice ?? reserve.expectedPrice ?? null,
          salesmanMemberId: reserve.salesmanMemberId ?? tenant.memberId,
          butlerMemberId: reserve.followerMemberId ?? null,
          takeoverAuditStatus: 'APPROVED',
        },
      });

      const room = await tx.room.create({
        data: {
          companyId: tenant.companyId,
          housingId: housing.id,
          storeId: reserve.storeId,
          groupId: reserve.groupId ?? tenant.groupId,
          businessType: reserve.businessType,
          houseCode,
          roomNumber: input.roomNumber,
          pricingAmount: input.pricingAmount,
          ownerFloorPrice: input.ownerFloorPrice ?? reserve.expectedPrice ?? null,
          salesmanMemberId: reserve.salesmanMemberId ?? tenant.memberId,
          butlerMemberId: reserve.followerMemberId ?? null,
        },
      });

      if (ledger) {
        const updatedLedger = await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: { increment: 1 }, version: { increment: 1 } },
        });
        await tx.tenantQuotaTransaction.create({
          data: {
            companyId: tenant.companyId,
            ledgerId: ledger.id,
            quotaType: 'ROOM_COUNT',
            delta: -1,
            balanceAfter: updatedLedger.totalPurchased - updatedLedger.usedAmount - updatedLedger.reservedAmount,
            bizRefType: 'Housing',
            bizRefId: housing.id,
            operatorMemberId: tenant.memberId,
            remark: `储备房源转正式房源 ${houseCode}`,
          },
        });
      }

      await tx.reserveHousing.update({
        where: { id: reserve.id },
        data: { deletedAt: new Date(), renovationState: '已转正式房源' },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'ReserveHousing', reserve.id, 'reserve_housing.converted', {
        housingId: housing.id,
        roomId: room.id,
      });

      return { housingId: housing.id, roomId: room.id, houseCode };
    });
  }

  async listReserveCustomers(
    tenant: TenantContext,
    filters: {
      publicOrPrivate?: number;
      clientState?: string;
      urgencyLevel?: string;
      demandTypeCode?: string;
      salesmanMemberId?: string;
      storeId?: string;
    },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildReserveCustomerScopeWhere(tenant);
      const where: Prisma.ReserveCustomerWhereInput = {
        AND: [
          scopeWhere,
          workStoreWhere(tenant, filters.storeId),
          ...(filters.publicOrPrivate ? [{ publicOrPrivate: filters.publicOrPrivate }] : []),
          ...(filters.clientState ? [{ clientState: filters.clientState }] : []),
          ...(filters.urgencyLevel ? [{ urgencyLevel: filters.urgencyLevel }] : []),
          ...(filters.demandTypeCode ? [{ demandTypeCode: filters.demandTypeCode }] : []),
          ...(filters.salesmanMemberId ? [{ salesmanMemberId: filters.salesmanMemberId }] : []),
        ],
      };

      const [items, total] = await Promise.all([
        tx.reserveCustomer.findMany({
          where,
          include: { store: { select: { storeName: true } } },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.reserveCustomer.count({ where }),
      ]);

      return {
        items: items.map((c) => ({
          id: c.id,
          storeId: c.storeId,
          storeName: c.store.storeName,
          clientSurname: c.clientSurname,
          salutation: c.salutation,
          phoneMasked: c.phoneMasked,
          seekRentAddress: c.seekRentAddress,
          businessType: c.businessType,
          demandTypeCode: c.demandTypeCode,
          purposeCode: c.purposeCode,
          sourceChannelCode: c.sourceChannelCode,
          minMoney: c.minMoney ? toMoneyStr(c.minMoney) : null,
          maxMoney: c.maxMoney ? toMoneyStr(c.maxMoney) : null,
          urgencyLevel: c.urgencyLevel,
          clientState: c.clientState,
          publicOrPrivate: c.publicOrPrivate,
          salesmanMemberId: c.salesmanMemberId ?? null,
          followerMemberId: c.followerMemberId ?? null,
          followUpAt: c.followUpAt?.toISOString() ?? null,
          followUpLogs: Array.isArray(c.followUpLogs) ? c.followUpLogs : [],
          createdAt: c.createdAt.toISOString(),
        })),
        total,
      };
    });
  }

  private async loadProtectPolicyInTx(tx: Prisma.TransactionClient, companyId: string) {
    const cfg = await tx.businessRuleConfig.findUnique({
      where: {
        companyId_scopeType_scopeId_ruleDomain_ruleKey: {
          companyId,
          scopeType: 'COMPANY',
          scopeId: companyId,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'reserve_protect_policy',
        },
      },
    });
    const payload = (cfg?.rulePayload || {}) as Partial<{
      privateProtectDays: number;
      autoReleasePublicDays: number;
      maxPrivateCustomersPerStaff: number;
      reserveHousingRequireAudit: boolean;
      preventDuplicatePhone: boolean;
    }>;
    return {
      privateProtectDays: payload.privateProtectDays ?? 15,
      autoReleasePublicDays: payload.autoReleasePublicDays ?? 30,
      maxPrivateCustomersPerStaff: payload.maxPrivateCustomersPerStaff ?? 50,
      reserveHousingRequireAudit: payload.reserveHousingRequireAudit ?? true,
      preventDuplicatePhone: payload.preventDuplicatePhone ?? true,
    };
  }

  async createReserveCustomer(
    tenant: TenantContext,
    input: {
      storeId?: string;
      groupId?: string | null;
      clientSurname: string;
      salutation?: string | null;
      phone: string;
      seekRentAddress?: string | null;
      businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT' | null;
      demandTypeCode?: string | null;
      purposeCode?: string | null;
      sourceChannelCode?: string | null;
      minMoney?: string | null;
      maxMoney?: string | null;
      urgencyLevel?: string | null;
      publicOrPrivate: 1 | 2;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const storeId = input.storeId ?? defaultWorkStoreId(tenant);
      assertStoreIdInTenantScope(tenant, storeId, '所属门店不存在或超出数据权限范围');
      const store = await tx.storeFront.findFirst({ where: { id: storeId, deletedAt: null }, select: { id: true } });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标门店不存在');
      }
      if (input.groupId && !(await tx.storeGroup.findFirst({
        where: { id: input.groupId, storeId, deletedAt: null }, select: { id: true },
      }))) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选门店下的关联分组不存在');
      }
      const policy = await this.loadProtectPolicyInTx(tx, tenant.companyId);
      const pHash = hmacBlindIndex(input.phone);

      if (policy.preventDuplicatePhone) {
        const dup = await tx.reserveCustomer.findFirst({
          where: { companyId: tenant.companyId, deletedAt: null, phoneHash: pHash },
          select: { id: true, clientSurname: true },
        });
        if (dup) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            `客户手机号已存在（防撞单保护已开启）：${dup.clientSurname}`,
          );
        }
      }

      if (policy.maxPrivateCustomersPerStaff > 0) {
        const currentCount = await tx.reserveCustomer.count({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            salesmanMemberId: tenant.memberId,
            publicOrPrivate: input.publicOrPrivate,
          },
        });
        if (currentCount >= policy.maxPrivateCustomersPerStaff) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            `已达到单人客户保护上限 (${policy.maxPrivateCustomersPerStaff})`,
          );
        }
      }

      const created = await tx.reserveCustomer.create({
        data: {
          companyId: tenant.companyId,
          storeId,
          groupId: input.groupId ?? await defaultWorkStoreGroupId(tx, tenant, storeId),
          clientSurname: input.clientSurname,
          salutation: input.salutation ?? null,
          phoneEncrypted: encryptPii(input.phone),
          phoneHash: pHash,
          phoneMasked: maskPhone(input.phone),
          seekRentAddress: input.seekRentAddress ?? null,
          businessType: input.businessType ?? null,
          demandTypeCode: input.demandTypeCode ?? null,
          purposeCode: input.purposeCode ?? null,
          sourceChannelCode: input.sourceChannelCode ?? null,
          minMoney: input.minMoney ?? null,
          maxMoney: input.maxMoney ?? null,
          urgencyLevel: input.urgencyLevel ?? 'MEDIUM',
          clientState: 'FOLLOWING',
          publicOrPrivate: input.publicOrPrivate,
          salesmanMemberId: tenant.memberId,
          followerMemberId: tenant.memberId,
          followUpAt: new Date(),
        },
        include: { store: { select: { storeName: true } } },
      });

      return {
        id: created.id,
        clientSurname: created.clientSurname,
        salutation: created.salutation,
        phoneMasked: created.phoneMasked,
        clientState: created.clientState,
        publicOrPrivate: created.publicOrPrivate,
        salesmanMemberId: created.salesmanMemberId,
        followerMemberId: created.followerMemberId,
        storeName: created.store.storeName,
      };
    });
  }

  async updateReserveCustomer(
    tenant: TenantContext,
    id: string,
    input: {
      clientSurname?: string;
      salutation?: string | null;
      phone?: string;
      seekRentAddress?: string | null;
      businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT' | null;
      minMoney?: string | null;
      maxMoney?: string | null;
      urgencyLevel?: string | null;
      clientState?: 'FOLLOWING' | 'BOOKED' | 'SIGNED' | 'LOST';
      publicOrPrivate?: 1 | 2;
      followUpNow?: boolean;
      followUpNote?: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.reserveCustomer.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
      await this.assertReserveCustomerInScope(tx, tenant, existing.id);

      const policy = await this.loadProtectPolicyInTx(tx, tenant.companyId);
      if (input.phone !== undefined && policy.preventDuplicatePhone) {
        const pHash = hmacBlindIndex(input.phone);
        const dup = await tx.reserveCustomer.findFirst({
          where: { companyId: tenant.companyId, deletedAt: null, phoneHash: pHash, id: { not: id } },
          select: { id: true },
        });
        if (dup) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '客户手机号已存在（防撞单保护已开启）',
          );
        }
      }

      if (
        input.publicOrPrivate !== undefined &&
        input.publicOrPrivate !== existing.publicOrPrivate &&
        policy.maxPrivateCustomersPerStaff > 0
      ) {
        const ownerId = existing.salesmanMemberId ?? tenant.memberId;
        const currentCount = await tx.reserveCustomer.count({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            salesmanMemberId: ownerId,
            publicOrPrivate: input.publicOrPrivate,
            id: { not: id },
          },
        });
        if (currentCount >= policy.maxPrivateCustomersPerStaff) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            `已达到单人客户保护上限 (${policy.maxPrivateCustomersPerStaff})`,
          );
        }
      }

      const nextLogs = this.prependFollowUpLog(existing.followUpLogs, input.followUpNote, tenant.displayName);

      const updated = await tx.reserveCustomer.update({
        where: { id },
        data: {
          ...(input.clientSurname !== undefined ? { clientSurname: input.clientSurname } : {}),
          ...(input.salutation !== undefined ? { salutation: input.salutation } : {}),
          ...(input.phone !== undefined
            ? {
                phoneEncrypted: encryptPii(input.phone),
                phoneHash: hmacBlindIndex(input.phone),
                phoneMasked: maskPhone(input.phone),
              }
            : {}),
          ...(input.seekRentAddress !== undefined ? { seekRentAddress: input.seekRentAddress } : {}),
          ...(input.businessType !== undefined ? { businessType: input.businessType } : {}),
          ...(input.minMoney !== undefined ? { minMoney: input.minMoney } : {}),
          ...(input.maxMoney !== undefined ? { maxMoney: input.maxMoney } : {}),
          ...(input.clientState !== undefined ? { clientState: input.clientState } : {}),
          ...(input.publicOrPrivate !== undefined ? { publicOrPrivate: input.publicOrPrivate } : {}),
          ...(input.urgencyLevel !== undefined ? { urgencyLevel: input.urgencyLevel } : {}),
          ...(nextLogs ? { followUpLogs: nextLogs as Prisma.InputJsonValue, followUpAt: new Date() } : {}),
          ...(!nextLogs && input.followUpNow ? { followUpAt: new Date() } : {}),
        },
      });
      return {
        id: updated.id,
        clientSurname: updated.clientSurname,
        salutation: updated.salutation,
        phoneMasked: updated.phoneMasked,
        clientState: updated.clientState,
        publicOrPrivate: updated.publicOrPrivate,
        salesmanMemberId: updated.salesmanMemberId,
        followerMemberId: updated.followerMemberId,
        urgencyLevel: updated.urgencyLevel,
        followUpAt: updated.followUpAt?.toISOString() ?? null,
        followUpLogs: Array.isArray(updated.followUpLogs) ? updated.followUpLogs : [],
      };
    });
  }

  async deleteReserveCustomer(tenant: TenantContext, id: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.reserveCustomer.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
      await this.assertReserveCustomerInScope(tx, tenant, existing.id);
      await tx.reserveCustomer.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
    });
  }

  async getCrmRankings(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const allowedStores = resolveAllowedStoreIds(tenant);
      const storeWhere = allowedStores
        ? allowedStores.length === 1
          ? { storeId: allowedStores[0] }
          : { storeId: { in: allowedStores } }
        : {};
      const contextWhere = workStoreWhere(tenant);
      const [members, reserveHousings, reserveCustomers, housings, rooms] = await Promise.all([
        tx.companyMember.findMany({
          where: { AND: [contextWhere, storeWhere], employmentStatus: { in: ['ACTIVE', 'PROBATION'] }, isDisabled: false },
          include: { store: { select: { storeName: true } } },
          orderBy: [{ createdAt: 'asc' }],
        }),
        tx.reserveHousing.findMany({
          where: { AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true, deletedAt: true, renovationState: true },
        }),
        tx.reserveCustomer.findMany({
          where: { deletedAt: null, AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true, clientState: true, publicOrPrivate: true },
        }),
        tx.housing.findMany({
          where: { deletedAt: null, AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true },
        }),
        tx.room.findMany({
          where: { deletedAt: null, AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true, leaseState: true },
        }),
      ]);

      const rankings = members.map((m) => {
        const rhList = reserveHousings.filter((r) => r.salesmanMemberId === m.id);
        const rcList = reserveCustomers.filter((c) => c.salesmanMemberId === m.id);
        const hCount = housings.filter((h) => h.salesmanMemberId === m.id).length;
        const leasedRoomCount = rooms.filter((r) => r.salesmanMemberId === m.id && r.leaseState === 'LEASED').length;
        const convertedCount = rhList.filter((r) => r.deletedAt !== null && r.renovationState === '已转正式房源').length;
        const signedCustomerCount = rcList.filter((c) => c.clientState === 'SIGNED').length;
        const score = rhList.length * 10 + convertedCount * 20 + rcList.length * 5 + signedCustomerCount * 25 + hCount * 15;
        return {
          memberId: m.id,
          displayName: m.displayName,
          storeName: m.store.storeName,
          reserveHousingCount: rhList.length,
          convertedHousingCount: convertedCount,
          reserveCustomerCount: rcList.length,
          privateCustomerCount: rcList.filter((c) => c.publicOrPrivate === 1).length,
          signedCustomerCount,
          formalHousingCount: hCount,
          leasedRoomCount,
          score,
        };
      });

      rankings.sort((a, b) => b.score - a.score);
      return {
        summary: {
          totalReserveHousings: reserveHousings.filter((r) => r.deletedAt === null).length,
          totalReserveCustomers: reserveCustomers.length,
          privateCustomers: reserveCustomers.filter((c) => c.publicOrPrivate === 1).length,
          publicCustomers: reserveCustomers.filter((c) => c.publicOrPrivate === 2).length,
          signedCustomers: reserveCustomers.filter((c) => c.clientState === 'SIGNED').length,
        },
        rankings,
      };
    });
  }

  async getProtectRuleConfig(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const cfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId,
            scopeType: 'COMPANY',
            scopeId: companyId,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'reserve_protect_policy',
          },
        },
      });
      const payload = (cfg?.rulePayload || {}) as Partial<{
        privateProtectDays: number;
        autoReleasePublicDays: number;
        maxPrivateCustomersPerStaff: number;
        reserveHousingRequireAudit: boolean;
        preventDuplicatePhone: boolean;
      }>;
      return {
        privateProtectDays: payload.privateProtectDays ?? 15,
        autoReleasePublicDays: payload.autoReleasePublicDays ?? 30,
        maxPrivateCustomersPerStaff: payload.maxPrivateCustomersPerStaff ?? 50,
        reserveHousingRequireAudit: payload.reserveHousingRequireAudit ?? true,
        preventDuplicatePhone: payload.preventDuplicatePhone ?? true,
      };
    });
  }

  async upsertProtectRuleConfig(
    tenant: TenantContext,
    input: {
      privateProtectDays: number;
      autoReleasePublicDays: number;
      maxPrivateCustomersPerStaff: number;
      reserveHousingRequireAudit: boolean;
      preventDuplicatePhone: boolean;
    },
  ) {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可修改全公司 CRM 防撞单与私客保护规则',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const saved = await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'reserve_protect_policy',
          },
        },
        create: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'reserve_protect_policy',
          rulePayload: input as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
        update: {
          rulePayload: input as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
      });
      return saved.rulePayload as typeof input;
    });
  }

  async batchTransferReserveSalesman(
    tenant: TenantContext,
    target: 'HOUSING' | 'CUSTOMER',
    input: {
      targetType?: 'RESERVE_CUSTOMER' | 'RESERVE_HOUSING';
      ids: string[];
      newSalesmanMemberId: string;
      newFollowerMemberId?: string | null;
      oldSalesmanMemberId?: string;
    },
  ) {
    if (input.oldSalesmanMemberId && input.oldSalesmanMemberId === input.newSalesmanMemberId) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '原业务员与新业务员不能为同一人',
      );
    }

    const uniqueIds = Array.from(new Set(input.ids));
    if (uniqueIds.length === 0) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'ids 不能为空',
      );
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const memberIdsToCheck = Array.from(
        new Set(
          [
            input.newSalesmanMemberId,
            ...(input.newFollowerMemberId ? [input.newFollowerMemberId] : []),
            ...(input.oldSalesmanMemberId ? [input.oldSalesmanMemberId] : []),
          ].filter(Boolean),
        ),
      );
      const members = await tx.companyMember.findMany({
        where: {
          companyId: tenant.companyId,
          id: { in: memberIdsToCheck },
        },
        select: { id: true },
      });
      if (members.length !== memberIdsToCheck.length) {
        throw new DomainHttpException(
          HttpStatus.NOT_FOUND,
          ERROR_CODES.NOT_FOUND,
          '指定业务员或跟进人不存在或不属于当前企业',
        );
      }

      const housingScope = this.buildReserveHousingScopeWhere(tenant);
      const customerScope = this.buildReserveCustomerScopeWhere(tenant);
      const foundCount =
        target === 'HOUSING'
          ? await tx.reserveHousing.count({
              where: {
                AND: [housingScope, { companyId: tenant.companyId, id: { in: uniqueIds } }],
              },
            })
          : await tx.reserveCustomer.count({
              where: {
                AND: [customerScope, { companyId: tenant.companyId, id: { in: uniqueIds } }],
              },
            });
      if (foundCount !== uniqueIds.length) {
        throw new DomainHttpException(
          HttpStatus.NOT_FOUND,
          ERROR_CODES.NOT_FOUND,
          '部分或全部目标线索不存在或超出数据权限范围',
        );
      }

      const resolvedFollowerId =
        input.newFollowerMemberId !== undefined ? input.newFollowerMemberId : input.newSalesmanMemberId;

      let updatedCount = 0;
      if (target === 'HOUSING') {
        const res = await tx.reserveHousing.updateMany({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            id: { in: uniqueIds },
            ...(input.oldSalesmanMemberId ? { salesmanMemberId: input.oldSalesmanMemberId } : {}),
          },
          data: {
            salesmanMemberId: input.newSalesmanMemberId,
            followerMemberId: resolvedFollowerId,
          },
        });
        updatedCount = res.count;
      } else {
        const res = await tx.reserveCustomer.updateMany({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            id: { in: uniqueIds },
            ...(input.oldSalesmanMemberId ? { salesmanMemberId: input.oldSalesmanMemberId } : {}),
          },
          data: {
            salesmanMemberId: input.newSalesmanMemberId,
            followerMemberId: resolvedFollowerId,
          },
        });
        updatedCount = res.count;
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: target === 'HOUSING' ? 'ReserveHousing' : 'ReserveCustomer',
        entityId: input.newSalesmanMemberId,
        actionCode: target === 'HOUSING' ? 'CRM_RESERVE_HOUSING_BATCH_SALESMAN' : 'CRM_RESERVE_CUSTOMER_BATCH_SALESMAN',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          target,
          targetType: input.targetType ?? (target === 'HOUSING' ? 'RESERVE_HOUSING' : 'RESERVE_CUSTOMER'),
          oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
          newSalesmanMemberId: input.newSalesmanMemberId,
          newFollowerMemberId: resolvedFollowerId ?? null,
          ids: uniqueIds,
          updatedCount,
        },
      });

      await appendOutboxEvent(
        tx,
        tenant.companyId,
        target === 'HOUSING' ? 'ReserveHousing' : 'ReserveCustomer',
        input.newSalesmanMemberId,
        'crm.batch_salesman_transferred',
        {
          target,
          oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
          newSalesmanMemberId: input.newSalesmanMemberId,
          newFollowerMemberId: resolvedFollowerId ?? null,
          updatedCount,
        },
      );

      return {
        target,
        targetType: input.targetType ?? (target === 'HOUSING' ? 'RESERVE_HOUSING' : 'RESERVE_CUSTOMER'),
        updatedCount,
        oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
        newSalesmanMemberId: input.newSalesmanMemberId,
        newFollowerMemberId: resolvedFollowerId ?? null,
      };
    });
  }
}

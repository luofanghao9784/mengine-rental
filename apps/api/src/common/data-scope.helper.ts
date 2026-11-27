import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DomainHttpException } from './http-envelope';
import { workStoresInContext, workStoreWhere } from './work-context';
import type { TenantContext } from './tenant.context';

export function isUnrestrictedScope(tenant: TenantContext): boolean {
  return tenant.isSuperManager || tenant.dataRange === 'COMPANY';
}

/**
 * 返回当前工作范围内有业务权限的门店。全公司范围返回 `null`。
 * 跨店只读房态配置不授予业务操作权限。
 */
export function resolveAllowedStoreIds(tenant: TenantContext): string[] | null {
  const options = tenant.workContextOptions;
  if (options && options.context.workScopeMode !== 'COMPANY') {
    return workStoresInContext(options).map((store) => store.id);
  }
  if (isUnrestrictedScope(tenant)) return null;
  if (tenant.primaryVisibleStoreIds) return tenant.primaryVisibleStoreIds;
  const p = tenant.visibleRangePolicy;
  const canSeeStores = Array.isArray(p?.canSeeStoreIds) ? p.canSeeStoreIds : [];
  if (tenant.dataRange === 'CITY') {
    return Array.from(new Set([tenant.storeId, ...(tenant.cityStoreIds || []), ...canSeeStores]));
  }
  if (tenant.dataRange === 'STORE') {
    return Array.from(new Set([tenant.storeId, ...canSeeStores]));
  }
  return [tenant.storeId];
}

export function resolveAllowedGroupIds(tenant: TenantContext): string[] {
  const p = tenant.visibleRangePolicy;
  const canSeeGroups = Array.isArray(p?.canSeeStoreGroupIds) ? p.canSeeStoreGroupIds : [];
  return Array.from(new Set([...(tenant.groupId ? [tenant.groupId] : []), ...canSeeGroups]));
}

export function isStoreIdInTenantScope(tenant: TenantContext, storeId: string | null | undefined): boolean {
  const allowed = resolveAllowedStoreIds(tenant);
  if (allowed === null) return true;
  if (!storeId) return false;
  return allowed.includes(storeId);
}

export function assertStoreIdInTenantScope(
  tenant: TenantContext,
  storeId: string | null | undefined,
  notFoundMessage = '目标资源不存在或超出数据权限范围',
): void {
  if (!isStoreIdInTenantScope(tenant, storeId)) {
    throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
  }
}

export function buildPrimaryRoomOperationalScopeWhere(tenant: TenantContext): Prisma.RoomWhereInput {
  const store = workStoreWhere(tenant);
  const scope = buildPrimaryRoomOperationalScopeConditions(tenant);
  return store.storeId ? { AND: [store, scope] } : scope;
}

function buildPrimaryRoomOperationalScopeConditions(tenant: TenantContext): Prisma.RoomWhereInput {
  if (isUnrestrictedScope(tenant)) {
    return { deletedAt: null };
  }
  const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant)!;
  const storeFilter: Prisma.RoomWhereInput =
    allowedStores.length === 1 ? { storeId: allowedStores[0] } : { storeId: { in: allowedStores } };

  const selfOr: Prisma.RoomWhereInput[] = [
    { salesmanMemberId: tenant.memberId },
    { helperMemberId: tenant.memberId },
    { butlerMemberId: tenant.memberId },
    { roomButlerMemberId: tenant.memberId },
    { creatorMemberId: tenant.memberId },
    { housing: { salesmanMemberId: tenant.memberId } },
    { housing: { helperMemberId: tenant.memberId } },
    { housing: { butlerMemberId: tenant.memberId } },
    { housing: { creatorMemberId: tenant.memberId } },
  ];

  if (tenant.dataRange === 'SELF') {
    return {
      deletedAt: null,
      ...storeFilter,
      OR: selfOr,
    };
  }

  if (tenant.dataRange === 'GROUP') {
    const allowedGroups = resolveAllowedGroupIds(tenant);
    if (allowedGroups.length > 0) {
      return {
        deletedAt: null,
        OR: [
          { ...storeFilter, OR: [{ groupId: { in: allowedGroups } }, ...selfOr] },
          ...(tenant.primaryVisibleStoreIds
            ? [{ groupId: { in: tenant.visibleRangePolicy.canSeeStoreGroupIds } }]
            : []),
        ],
      };
    }
    return {
      deletedAt: null,
      ...storeFilter,
      OR: selfOr,
    };
  }

  const visibleGroups = tenant.primaryVisibleStoreIds ? tenant.visibleRangePolicy.canSeeStoreGroupIds : [];
  const primaryScope = visibleGroups.length > 0
    ? { OR: [storeFilter, { groupId: { in: visibleGroups } }] }
    : storeFilter;
  if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
    return {
      deletedAt: null,
      AND: [primaryScope, { OR: selfOr }],
    };
  }

  return {
    deletedAt: null,
    ...primaryScope,
  };
}

export function buildPrimaryHousingOperationalScopeWhere(tenant: TenantContext): Prisma.HousingWhereInput {
  const store = workStoreWhere(tenant);
  const scope = buildPrimaryHousingOperationalScopeConditions(tenant);
  return store.storeId ? { AND: [store, scope] } : scope;
}

function buildPrimaryHousingOperationalScopeConditions(tenant: TenantContext): Prisma.HousingWhereInput {
  if (isUnrestrictedScope(tenant)) {
    return { deletedAt: null };
  }
  const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant)!;
  const storeFilter: Prisma.HousingWhereInput =
    allowedStores.length === 1 ? { storeId: allowedStores[0] } : { storeId: { in: allowedStores } };

  const selfOr: Prisma.HousingWhereInput[] = [
    { salesmanMemberId: tenant.memberId },
    { helperMemberId: tenant.memberId },
    { butlerMemberId: tenant.memberId },
    { creatorMemberId: tenant.memberId },
  ];

  if (tenant.dataRange === 'SELF') {
    return { deletedAt: null, ...storeFilter, OR: selfOr };
  }

  if (tenant.dataRange === 'GROUP') {
    const allowedGroups = resolveAllowedGroupIds(tenant);
    return allowedGroups.length > 0
      ? {
          deletedAt: null,
          OR: [
            { ...storeFilter, OR: [{ groupId: { in: allowedGroups } }, ...selfOr] },
            ...(tenant.primaryVisibleStoreIds
            ? [{ groupId: { in: tenant.visibleRangePolicy.canSeeStoreGroupIds } }]
            : []),
          ],
        }
      : { deletedAt: null, ...storeFilter, OR: selfOr };
  }

  const visibleGroups = tenant.primaryVisibleStoreIds ? tenant.visibleRangePolicy.canSeeStoreGroupIds : [];
  const primaryScope = visibleGroups.length > 0
    ? { OR: [storeFilter, { groupId: { in: visibleGroups } }] }
    : storeFilter;
  if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
    return { deletedAt: null, AND: [primaryScope, { OR: selfOr }] };
  }

  return { deletedAt: null, ...primaryScope };
}

export async function assertRoomOperationalInScope(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  roomId: string,
  notFoundMessage = '房间不存在或超出数据权限范围',
): Promise<void> {
  if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
  const scopeWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
  const found = await tx.room.findFirst({
    where: { AND: [scopeWhere, { id: roomId }] },
    select: { id: true },
  });
  if (!found) {
    throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
  }
}

export async function assertHousingOperationalInScope(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  housingId: string,
  notFoundMessage = '房源不存在或超出数据权限范围',
): Promise<void> {
  if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
  const scopeWhere = buildPrimaryHousingOperationalScopeWhere(tenant);
  const found = await tx.housing.findFirst({
    where: { AND: [scopeWhere, { id: housingId }] },
    select: { id: true },
  });
  if (!found) {
    throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
  }
}

export function buildFinanceBillScopeWhere(tenant: TenantContext): Prisma.FinanceBillWhereInput {
  const store = workStoreWhere(tenant);
  const scope = buildFinanceBillScopeConditions(tenant);
  return store.storeId ? { AND: [store, scope] } : scope;
}

function buildFinanceBillScopeConditions(tenant: TenantContext): Prisma.FinanceBillWhereInput {
  if (isUnrestrictedScope(tenant)) {
    return { deletedAt: null };
  }
  const allowedStores = resolveAllowedStoreIds(tenant)!;
  const storeFilter: Prisma.StringFilter<'FinanceBill'> =
    allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };

  const selfOr: Prisma.FinanceBillWhereInput[] = [
    { salesmanMemberId: tenant.memberId },
    { helperMemberId: tenant.memberId },
    { butlerMemberId: tenant.memberId },
    { room: buildPrimaryRoomOperationalScopeWhere(tenant) },
    { housing: buildPrimaryHousingOperationalScopeWhere(tenant) },
  ];

  if (tenant.dataRange === 'SELF') {
    return {
      deletedAt: null,
      storeId: storeFilter,
      OR: selfOr,
    };
  }

  if (tenant.dataRange === 'GROUP') {
    const allowedGroups = resolveAllowedGroupIds(tenant);
    if (allowedGroups.length > 0) {
      return {
        deletedAt: null,
        storeId: storeFilter,
        OR: [
          { room: { groupId: { in: allowedGroups }, deletedAt: null } },
          { housing: { groupId: { in: allowedGroups }, deletedAt: null } },
          ...selfOr,
        ],
      };
    }
    return {
      deletedAt: null,
      storeId: storeFilter,
      OR: selfOr,
    };
  }

  if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
    return {
      deletedAt: null,
      storeId: storeFilter,
      OR: selfOr,
    };
  }

  return {
    deletedAt: null,
    storeId: storeFilter,
  };
}

export function buildFinanceFlowScopeWhere(tenant: TenantContext): Prisma.FinanceFlowRecordWhereInput {
  const store = workStoreWhere(tenant);
  const scope = buildFinanceFlowScopeConditions(tenant);
  return store.storeId ? { AND: [store, scope] } : scope;
}

function buildFinanceFlowScopeConditions(tenant: TenantContext): Prisma.FinanceFlowRecordWhereInput {
  if (isUnrestrictedScope(tenant)) {
    return {};
  }
  const allowedStores = resolveAllowedStoreIds(tenant)!;
  const storeFilter: Prisma.StringFilter<'FinanceFlowRecord'> =
    allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };

  const selfOr: Prisma.FinanceFlowRecordWhereInput[] = [
    { allocations: { some: { bill: buildFinanceBillScopeWhere(tenant) } } },
    { auditorMemberId: tenant.memberId },
    { reviewerMemberId: tenant.memberId },
    { cashierMemberId: tenant.memberId },
    { finalAuditorMemberId: tenant.memberId },
  ];

  if (tenant.dataRange === 'SELF' || tenant.dataRange === 'GROUP') {
    return {
      storeId: storeFilter,
      OR: selfOr,
    };
  }

  if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
    return {
      storeId: storeFilter,
      OR: selfOr,
    };
  }

  return { storeId: storeFilter };
}

export function buildEntrustPayoutScopeWhere(tenant: TenantContext): Prisma.EntrustPayoutOrderWhereInput {
  const store = workStoreWhere(tenant);
  const scope = buildEntrustPayoutScopeConditions(tenant);
  return store.storeId ? { AND: [store, scope] } : scope;
}

function buildEntrustPayoutScopeConditions(tenant: TenantContext): Prisma.EntrustPayoutOrderWhereInput {
  if (isUnrestrictedScope(tenant)) {
    return {};
  }
  const allowedStores = resolveAllowedStoreIds(tenant)!;
  const storeFilter: Prisma.StringFilter<'EntrustPayoutOrder'> =
    allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };

  if (
    tenant.dataRange === 'SELF' ||
    tenant.dataRange === 'GROUP' ||
    tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED'
  ) {
    return {
      storeId: storeFilter,
      financeFlow: buildFinanceFlowScopeWhere(tenant),
    };
  }

  return { storeId: storeFilter };
}

export function buildInvoiceScopeWhere(tenant: TenantContext): Prisma.InvoiceRecordWhereInput {
  if (isUnrestrictedScope(tenant)) {
    return {};
  }
  const allowedStores = resolveAllowedStoreIds(tenant)!;
  const storeFilter: Prisma.StringFilter<'CompanyMember'> =
    allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };

  if (
    tenant.dataRange === 'SELF' ||
    tenant.dataRange === 'GROUP' ||
    tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED'
  ) {
    return {
      OR: [
        { applicantMemberId: tenant.memberId },
        { bill: buildFinanceBillScopeWhere(tenant) },
      ],
    };
  }

  return {
    OR: [
      { bill: buildFinanceBillScopeWhere(tenant) },
      { billId: null, applicant: { storeId: storeFilter } },
      { applicantMemberId: tenant.memberId },
    ],
  };
}

export function buildContractOperationalScopeWhere(tenant: TenantContext): Prisma.ContractTreatyWhereInput {
  const store = workStoreWhere(tenant);
  const scope = buildContractOperationalScopeConditions(tenant);
  return store.storeId ? { AND: [store, scope] } : scope;
}

function buildContractOperationalScopeConditions(tenant: TenantContext): Prisma.ContractTreatyWhereInput {
  if (isUnrestrictedScope(tenant)) {
    return { deletedAt: null };
  }
  const allowedStores = resolveAllowedStoreIds(tenant)!;
  const storeFilter: Prisma.StringFilter<'ContractTreaty'> =
    allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };

  const selfOr: Prisma.ContractTreatyWhereInput[] = [
    { salesmanMemberId: tenant.memberId },
    { helperMemberId: tenant.memberId },
    { housekeeperMemberId: tenant.memberId },
    { creatorMemberId: tenant.memberId },
    { room: buildPrimaryRoomOperationalScopeWhere(tenant) },
    { housing: buildPrimaryHousingOperationalScopeWhere(tenant) },
  ];

  if (tenant.dataRange === 'SELF') {
    return {
      deletedAt: null,
      storeId: storeFilter,
      OR: selfOr,
    };
  }

  if (tenant.dataRange === 'GROUP') {
    const allowedGroups = resolveAllowedGroupIds(tenant);
    if (allowedGroups.length > 0) {
      return {
        deletedAt: null,
        storeId: storeFilter,
        OR: [
          { room: { groupId: { in: allowedGroups }, deletedAt: null } },
          { housing: { groupId: { in: allowedGroups }, deletedAt: null } },
          ...selfOr,
        ],
      };
    }
    return {
      deletedAt: null,
      storeId: storeFilter,
      OR: selfOr,
    };
  }

  if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
    return {
      deletedAt: null,
      storeId: storeFilter,
      OR: selfOr,
    };
  }

  return {
    deletedAt: null,
    storeId: storeFilter,
  };
}

export async function assertContractOperationalInScope(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  contractId: string,
  notFoundMessage = '合同不存在或超出数据权限范围',
): Promise<void> {
  if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
  const scopeWhere = buildContractOperationalScopeWhere(tenant);
  const found = await tx.contractTreaty.findFirst({
    where: { AND: [scopeWhere, { id: contractId }] },
    select: { id: true },
  });
  if (!found) {
    throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
  }
}

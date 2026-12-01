import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import { DomainHttpException } from './http-envelope';
import { isUnrestrictedScope, resolveAllowedStoreIds, workStoreWhere } from './work-context';
export { isUnrestrictedScope, resolveAllowedStoreIds } from './work-context';
import type { TenantContext } from './tenant.context';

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

/**
 * 按 ID 升序锁定同一事务内即将校验或写入的多名人员行，
 * 与离职交接的加锁顺序保持一致，避免交叉行锁死锁。
 */
export async function lockCompanyMembersForUpdate(
  tx: Prisma.TransactionClient,
  companyId: string,
  memberIds: Array<string | null | undefined>,
): Promise<void> {
  const uniqueIds = Array.from(
    new Set(memberIds.filter((id): id is string => Boolean(id))),
  );
  if (uniqueIds.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "company_members"
    WHERE "company_id" = ${companyId}::uuid
      AND "id" IN (${Prisma.join(uniqueIds.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY "id"
    FOR UPDATE
  `;
}

/**
 * 工单人员最终写入前的统一校验：必须属于最终工单门店、在职或试用、未停用。
 * 创建、编辑管家、派单执行人、巡房转单都必须走这一组条件。
 *
 * 校验与写入必须在同一事务内锁住人员行：离职交接也会先锁同一行再扫描存量工单，
 * 两种情况因此串行化，不会出现「校验时在职、交接扫描后又把新单留给已离职人员」。
 */
export async function assertWorkOrderMemberEligible(
  tx: Prisma.TransactionClient,
  companyId: string,
  storeId: string,
  memberId: string | null | undefined,
  label: string,
): Promise<void> {
  if (!memberId) return;
  const found = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "company_members"
    WHERE "id" = ${memberId}::uuid
      AND "company_id" = ${companyId}::uuid
      AND "store_id" = ${storeId}::uuid
      AND "employment_status" IN ('ACTIVE', 'PROBATION')
      AND "is_disabled" = false
    FOR UPDATE
  `;
  if (found.length === 0) {
    throw new DomainHttpException(
      HttpStatus.NOT_FOUND,
      ERROR_CODES.NOT_FOUND,
      `${label}不存在、已调店或已停用`,
    );
  }
}

export interface DispatchEligibleMemberSnapshot {
  storeId: string;
  store: { cityId: string; deletedAt: Date | null };
  position: {
    deletedAt: Date | null;
    isSuperManager: boolean;
    dataRange: string;
    visibleRangePolicy: { canSeeCityIds: unknown; canSeeStoreIds: unknown } | null;
  };
}

/**
 * 校验员工按所属门店、城市/公司数据范围及岗位跨店策略，是否对目标门店具备派单权限。
 * 供运行时派单/转单校验与离职交接跨店派单继任人资格校验共用。
 */
export function canMemberDispatchStore(
  member: DispatchEligibleMemberSnapshot,
  targetStore: { id: string; cityId: string } | null,
): boolean {
  if (member.position.deletedAt !== null || !targetStore) return false;
  const vr = member.position.visibleRangePolicy;
  return (
    member.storeId === targetStore.id ||
    member.position.isSuperManager ||
    member.position.dataRange === 'COMPANY' ||
    (member.position.dataRange === 'CITY' &&
      member.store.deletedAt === null &&
      member.store.cityId === targetStore.cityId) ||
    (Array.isArray(vr?.canSeeStoreIds) && vr.canSeeStoreIds.includes(targetStore.id)) ||
    (Array.isArray(vr?.canSeeCityIds) && vr.canSeeCityIds.includes(targetStore.cityId))
  );
}

/**
 * 工单派单人 / 转单操作者校验：
 * - 操作者须在当前工作上下文范围内有该工单门店的业务权限；
 * - 锁住操作者人员行与离职交接串行化，校验其在本企业内仍处于在职/试用且未停用；
 * - 锁后重读其最新门店与岗位数据范围（对齐 work-context 主业务门店口径），
 *   允许公司/城市/跨店授权管理员在本企业合法门店派单或巡房转单，
 *   同时拦截已离职、停用、无跨店权限或并发调店失去范围的操作者。
 */
export async function assertWorkOrderDispatcherEligible(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  storeId: string,
  label = '派单人',
): Promise<void> {
  const notFound = () =>
    new DomainHttpException(
      HttpStatus.NOT_FOUND,
      ERROR_CODES.NOT_FOUND,
      `${label}不存在、已调店或已停用`,
    );

  if (!isStoreIdInTenantScope(tenant, storeId)) {
    throw notFound();
  }

  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "company_members"
    WHERE "id" = ${tenant.memberId}::uuid
      AND "company_id" = ${tenant.companyId}::uuid
      AND "employment_status" IN ('ACTIVE', 'PROBATION')
      AND "is_disabled" = false
    FOR UPDATE
  `;
  if (locked.length === 0) {
    throw notFound();
  }

  const [member, targetStore] = await Promise.all([
    tx.companyMember.findFirst({
      where: {
        id: tenant.memberId,
        companyId: tenant.companyId,
        employmentStatus: { in: ['ACTIVE', 'PROBATION'] },
        isDisabled: false,
      },
      select: {
        storeId: true,
        store: { select: { cityId: true, deletedAt: true } },
        position: {
          select: {
            deletedAt: true,
            isSuperManager: true,
            dataRange: true,
            visibleRangePolicy: { select: { canSeeCityIds: true, canSeeStoreIds: true } },
          },
        },
      },
    }),
    tx.storeFront.findFirst({
      where: { id: storeId, companyId: tenant.companyId, deletedAt: null },
      select: { id: true, cityId: true },
    }),
  ]);
  if (!member || !targetStore || !canMemberDispatchStore(member, targetStore)) {
    throw notFound();
  }
}

/**
 * 房间行锁：创建/换房先锁目标房间并读取门店，房源转店更新同一行时会被阻塞，
 * 最终工单门店因此始终等于写入当时的房间门店。
 */
export async function lockRoomForUpdate(tx: Prisma.TransactionClient, roomId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "rooms" WHERE "id" = ${roomId}::uuid FOR UPDATE`;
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
    ...(tenant.dataRange === 'SELF'
      ? []
      : [{ roomButlerMemberId: tenant.memberId } as Prisma.RoomWhereInput]),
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

/**
 * 合同是否在「写/运营范围」内。与 assertContractOperationalInScope 同口径，但用布尔返回，
 * 供只读接口按权限决定是否下发敏感派生字段，避免把「不在范围」与「不存在」混在一起抛出。
 */
export async function isContractOperationalInScope(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  contractId: string,
): Promise<boolean> {
  if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return true;
  const scopeWhere = buildContractOperationalScopeWhere(tenant);
  const found = await tx.contractTreaty.findFirst({
    where: { AND: [scopeWhere, { id: contractId }] },
    select: { id: true },
  });
  return Boolean(found);
}

export async function assertContractOperationalInScope(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  contractId: string,
  notFoundMessage = '合同不存在或超出数据权限范围',
): Promise<void> {
  if (await isContractOperationalInScope(tx, tenant, contractId)) return;
  throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
}

export function buildReserveCustomerScopeWhere(tenant: TenantContext): Prisma.ReserveCustomerWhereInput {
  return { AND: [workStoreWhere(tenant), buildReserveCustomerScopeConditions(tenant)] };
}

function buildReserveCustomerScopeConditions(tenant: TenantContext): Prisma.ReserveCustomerWhereInput {
  if (isUnrestrictedScope(tenant)) return { deletedAt: null };
  const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant)!;
  const storeFilter: Prisma.StringFilter<'ReserveCustomer'> =
    allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };
  const visibleGroups = tenant.primaryVisibleStoreIds ? tenant.visibleRangePolicy.canSeeStoreGroupIds : [];
  const storeScope =
    visibleGroups.length > 0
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

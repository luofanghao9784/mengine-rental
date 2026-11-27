import { HttpStatus } from '@nestjs/common';
import {
  ERROR_CODES,
  type SwitchWorkContextRequest,
  type WorkContextDto,
  type WorkContextOptionsDto,
  type WorkStoreDto,
} from '@mengine/contracts';
import type { Prisma } from '@mengine/database';
import { DomainHttpException } from './http-envelope';
import type { TenantContext } from './tenant.context';

type WorkStore = WorkStoreDto & { groups: { id: string }[] };
type MemberWorkRange = Pick<TenantContext, 'storeId' | 'cityId' | 'dataRange' | 'isSuperManager' | 'visibleRangePolicy'>;

export function buildWorkContextOptions(
  member: MemberWorkRange,
  stores: WorkStore[],
  saved: Omit<WorkContextDto, 'workScopeMode'> & { workScopeMode: WorkContextDto['workScopeMode'] | null },
) {
  const canSelectCompany = member.isSuperManager || member.dataRange === 'COMPANY';
  const canSelectCity = canSelectCompany || member.dataRange === 'CITY';
  const policy = member.visibleRangePolicy;
  const primaryStores = stores.filter((store) =>
    canSelectCompany || store.id === member.storeId ||
    (canSelectCity && store.cityId === member.cityId) ||
    policy.canSeeCityIds?.includes(store.cityId) ||
    policy.canSeeStoreIds?.includes(store.id),
  );
  const primaryVisibleStoreIds = primaryStores.map((store) => store.id);
  const primaryIds = new Set(primaryVisibleStoreIds);
  const accessibleStores = stores.filter((store) =>
    primaryIds.has(store.id) || store.groups.some((group) => policy.canSeeStoreGroupIds.includes(group.id)),
  );
  const options: WorkContextOptionsDto = {
    canSelectCompany,
    canSelectCity,
    stores: accessibleStores.map(({ id, storeName, cityId, cityName }) => ({ id, storeName, cityId, cityName })),
    context: { workScopeMode: 'STORE', currentWorkCityId: member.cityId, currentWorkStoreId: member.storeId },
  };
  const savedSelection: SwitchWorkContextRequest | undefined =
    saved.workScopeMode === 'COMPANY' ? { mode: 'COMPANY' } :
    saved.workScopeMode === 'CITY' && saved.currentWorkCityId ? { mode: 'CITY', cityId: saved.currentWorkCityId } :
    saved.workScopeMode === 'STORE' && saved.currentWorkStoreId ? { mode: 'STORE', storeId: saved.currentWorkStoreId } :
    undefined;
  if (savedSelection) options.context = resolveWorkSelection(options, savedSelection) ?? options.context;
  return { options, primaryVisibleStoreIds };
}

export function resolveWorkSelection(
  options: WorkContextOptionsDto,
  selection: SwitchWorkContextRequest,
): WorkContextDto | undefined {
  switch (selection.mode) {
    case 'STORE': {
      const store = options.stores.find((item) => item.id === selection.storeId);
      if (store) return { workScopeMode: 'STORE', currentWorkCityId: store.cityId, currentWorkStoreId: store.id };
      break;
    }
    case 'CITY':
      if (options.canSelectCity && options.stores.some((store) => store.cityId === selection.cityId)) {
        return { workScopeMode: 'CITY', currentWorkCityId: selection.cityId, currentWorkStoreId: null };
      }
      break;
    case 'COMPANY':
      if (options.canSelectCompany) return { workScopeMode: 'COMPANY', currentWorkCityId: null, currentWorkStoreId: null };
      break;
  }
}

export function workStoresInContext(options: WorkContextOptionsDto): WorkStoreDto[] {
  const context = options.context;
  switch (context.workScopeMode) {
    case 'STORE': return options.stores.filter((store) => store.id === context.currentWorkStoreId);
    case 'CITY': return options.stores.filter((store) => store.cityId === context.currentWorkCityId);
    case 'COMPANY': return options.stores;
  }
}

export function workStoreWhere(tenant: TenantContext, storeId?: string): { storeId?: string | { in: string[] } } {
  const options = tenant.workContextOptions;
  if (!options) return storeId ? { storeId } : {};
  const stores = workStoresInContext(options);
  if (storeId) {
    if (!stores.some((store) => store.id === storeId)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '筛选门店超出当前工作范围');
    }
    return { storeId };
  }
  if (options.context.workScopeMode === 'COMPANY') return {};
  const ids = stores.map((store) => store.id);
  return { storeId: ids.length === 1 ? ids[0] : { in: ids } };
}

export function defaultWorkStoreId(tenant: TenantContext): string {
  const options = tenant.workContextOptions;
  if (!options) return tenant.storeId;
  const stores = workStoresInContext(options);
  const storeId = stores.find((store) => store.id === tenant.storeId)?.id ?? stores[0]?.id;
  if (!storeId) {
    throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '当前工作范围没有可用门店');
  }
  return storeId;
}

export async function defaultWorkStoreGroupId(
  tx: Pick<Prisma.TransactionClient, 'storeGroup'>,
  tenant: TenantContext,
  storeId: string,
): Promise<string | null> {
  if (storeId === tenant.storeId) return tenant.groupId;
  if (!tenant.primaryVisibleStoreIds || tenant.primaryVisibleStoreIds.includes(storeId)) return null;
  const group = await tx.storeGroup.findFirst({
    where: { storeId, id: { in: tenant.visibleRangePolicy.canSeeStoreGroupIds }, deletedAt: null },
    orderBy: { id: 'asc' },
    select: { id: true },
  });
  return group?.id ?? null;
}

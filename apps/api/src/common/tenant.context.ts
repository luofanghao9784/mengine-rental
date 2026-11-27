import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { WorkContextOptionsDto } from '@mengine/contracts';
import type { MemberScopeContext } from '@mengine/domain-rules';

export const IS_PUBLIC_KEY = 'isPublic';
export const REQUIRED_PERMISSIONS_KEY = 'requiredPermissions';

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const RequirePermission = (...codes: string[]) => SetMetadata(REQUIRED_PERMISSIONS_KEY, codes);

export interface TenantContext extends MemberScopeContext {
  userId: string;
  companyId: string;
  sessionId: string;
  cityId: string;
  positionId: string;
  displayName: string;
  phoneMasked: string;
  requestId: string;
  workContextOptions?: WorkContextOptionsDto;
  workPrimaryStoreIds?: string[];
}

export const CurrentTenant = createParamDecorator((_data: unknown, ctx: ExecutionContext): TenantContext => {
  const req = ctx.switchToHttp().getRequest<{ tenant?: TenantContext }>();
  if (!req.tenant) {
    throw new Error('TenantContext missing on request');
  }
  return req.tenant;
});

import { randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  AUTH_CODES,
  CORE_BIZ_TYPES,
  ERROR_CODES,
  QFT_PERMISSION_MODULES,
  buildDefaultCompanyCoreFieldConfig,
  buildDefaultPositionCorePermissions,
  normalizeCoreField3BizMatrix,
  syncLegacyFieldMaskingFromCore,
  type SwitchWorkContextRequest,
  type UpsertPositionRequestSchema,
  type VisibleRangePolicyDto,
} from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import {
  encryptPii,
  formatVisibleScopeSummary,
  hashPassword,
  hmacBlindIndex,
  maskPhone,
  sha256Hex,
  verifyPassword,
} from '@mengine/domain-rules';
import * as jwt from 'jsonwebtoken';
import { z } from 'zod';
import { getJwtSecret } from '../../common/auth.guards';
import { canMemberDispatchStore, lockCompanyMembersForUpdate } from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import { assessLoginCredentials, loginIpThrottle } from '../../common/login-throttle';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { resolveWorkSelection, workStoresInContext } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';

function loginRateLimited(retryAfterSeconds: number): DomainHttpException {
  return new DomainHttpException(
    HttpStatus.TOO_MANY_REQUESTS,
    'RATE_LIMITED',
    'Too many login attempts. Try again later.',
    undefined,
    { retryAfterSeconds },
  );
}

const UNKNOWN_ACCOUNT_PASSWORD_PAD = hashPassword('mengine-unknown-account-pad');

function invalidCredentials(): DomainHttpException {
  return new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid account or password');
}

@Injectable()
export class IamService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private signAccessToken(claims: { userId: string; companyId: string; memberId: string; sessionId: string }) {
    const expiresInSeconds = 3600;
    const accessToken = jwt.sign(
      { sub: claims.userId, cid: claims.companyId, mid: claims.memberId, sid: claims.sessionId },
      getJwtSecret(),
      { expiresIn: expiresInSeconds },
    );
    return { accessToken, expiresInSeconds };
  }

  async login(
    input: { account: string; password: string; companyId?: string | null; terminalMode?: string },
    clientIp?: string,
  ) {
    const cleanAccount = input.account.trim();
    const loginIp = clientIp || '127.0.0.1';
    const ipGate = loginIpThrottle.check(loginIp);
    if (!ipGate.allowed) {
      throw loginRateLimited(ipGate.retryAfterSeconds);
    }

    const accountHash = hmacBlindIndex(cleanAccount);

    const user = await this.prisma.runtime.userAccount.findFirst({
      where: {
        OR: [{ username: cleanAccount }, { phoneHash: accountHash }],
      },
    });

    const passwordMatches = verifyPassword(input.password, user?.passwordHash ?? UNKNOWN_ACCOUNT_PASSWORD_PAD);
    const decision = assessLoginCredentials({
      userFound: Boolean(user),
      passwordOk: Boolean(user) && passwordMatches,
      lockedUntil: user?.lockedUntil ?? null,
      failedLoginAttempts: user?.failedLoginAttempts ?? 0,
      now: new Date(),
    });
    if (decision.action === 'reject') {
      if (user && decision.persistFailure) {
        await this.prisma.runtime.userAccount.update({
          where: { id: user.id },
          data: {
            failedLoginAttempts: { increment: 1 },
            lockedUntil: decision.lockMs === null ? null : new Date(Date.now() + decision.lockMs),
          },
        });
      }
      if (!passwordMatches) {
        loginIpThrottle.recordFailure(loginIp);
      }
      throw invalidCredentials();
    }
    if (!user) {
      throw invalidCredentials();
    }
    if (user.status !== 'ACTIVE') {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, 'User account is locked or disabled');
    }

    const availableCompanies = await this.prisma.listUserCompanies(user.id);
    if (availableCompanies.length === 0) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, 'No active company memberships');
    }

    const target = input.companyId
      ? availableCompanies.find((c) => c.company_id === input.companyId)
      : availableCompanies[0];

    if (!target) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, 'Requested company is not accessible');
    }

    const terminalMode = input.terminalMode || 'PC';

    await this.prisma.withTenant(target.company_id, async (tx) => {
      const member = await tx.companyMember.findUnique({ where: { id: target.member_id } });
      if (!member || member.isDisabled || !['PROBATION', 'ACTIVE'].includes(member.employmentStatus)) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '该员工账号已关闭或无有效在职状态');
      }
      if (terminalMode === 'APP' && !member.appLoginEnabled) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '该员工未开启 APP 登录权限');
      }
      if (member.autoLockDays > 0) {
        const lastAt = member.lastAppLoginAt || member.lastPcLoginAt;
        if (lastAt && Date.now() - lastAt.getTime() > member.autoLockDays * 86_400_000) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            `账号超过 ${member.autoLockDays} 天未登录，已自动锁定，请联系管理员重置`,
          );
        }
      }
      await tx.companyMember.update({
        where: { id: member.id },
        data: {
          lastLoginIp: loginIp,
          ...(terminalMode === 'APP' ? { lastAppLoginAt: new Date() } : { lastPcLoginAt: new Date() }),
        },
      });
    });

    const rawRefresh = randomBytes(48).toString('hex');
    const session = await this.prisma.runtime.refreshSession.create({
      data: {
        userId: user.id,
        currentCompanyId: target.company_id,
        tokenHash: sha256Hex(rawRefresh),
        terminalMode,
        ipAddress: loginIp,
        expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      },
    });

    await this.prisma.runtime.userAccount.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date(), lastLoginIp: loginIp, failedLoginAttempts: 0, lockedUntil: null },
    });

    const { accessToken, expiresInSeconds } = this.signAccessToken({
      userId: user.id,
      companyId: target.company_id,
      memberId: target.member_id,
      sessionId: session.id,
    });

    return {
      tokens: {
        accessToken,
        refreshToken: rawRefresh,
        expiresInSeconds,
        activeCompanyId: target.company_id,
      },
      availableCompanies: availableCompanies.map((c) => ({
        companyId: c.company_id,
        companyCode: c.company_code,
        companyName: c.company_name,
        memberId: c.member_id,
      })),
    };
  }

  async switchCompany(tenant: TenantContext, targetCompanyId: string) {
    const companies = await this.prisma.listUserCompanies(tenant.userId);
    const target = companies.find((c) => c.company_id === targetCompanyId);
    if (!target) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        'User does not hold an active membership in target company',
      );
    }

    const nextRefresh = randomBytes(48).toString('hex');
    const switched = await this.prisma.runtime.refreshSession.updateMany({
      where: {
        id: tenant.sessionId, userId: tenant.userId, currentCompanyId: tenant.companyId,
        revokedAt: null, expiresAt: { gt: new Date() },
      },
      data: {
        currentCompanyId: target.company_id,
        ...(target.company_id !== tenant.companyId ? {
          currentWorkCityId: null,
          currentWorkStoreId: null,
          workScopeMode: null,
        } : {}),
        tokenHash: sha256Hex(nextRefresh),
        expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      },
    });

    if (switched.count !== 1) {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, '当前企业会话已失效');
    }

    const { accessToken, expiresInSeconds } = this.signAccessToken({
      userId: tenant.userId,
      companyId: target.company_id,
      memberId: target.member_id,
      sessionId: tenant.sessionId,
    });

    return {
      accessToken,
      refreshToken: nextRefresh,
      expiresInSeconds,
      activeCompanyId: target.company_id,
    };
  }

  async refreshTokens(refreshToken: string) {
    const hash = sha256Hex(refreshToken);
    const session = await this.prisma.runtime.refreshSession.findUnique({
      where: { tokenHash: hash },
    });
    if (!session || session.revokedAt !== null || session.expiresAt < new Date() || !session.currentCompanyId) {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Invalid or expired refresh token');
    }

    const companies = await this.prisma.listUserCompanies(session.userId);
    const target = companies.find((c) => c.company_id === session.currentCompanyId);
    if (!target) {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, 'Membership is no longer active');
    }

    const nextRefresh = randomBytes(48).toString('hex');
    await this.prisma.runtime.refreshSession.update({
      where: { id: session.id },
      data: {
        tokenHash: sha256Hex(nextRefresh),
        expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      },
    });

    const { accessToken, expiresInSeconds } = this.signAccessToken({
      userId: session.userId,
      companyId: target.company_id,
      memberId: target.member_id,
      sessionId: session.id,
    });

    return {
      accessToken,
      refreshToken: nextRefresh,
      expiresInSeconds,
      activeCompanyId: target.company_id,
    };
  }

  async logout(tenant: TenantContext): Promise<'revoked' | 'inactive' | 'replaced'> {
    const now = new Date();
    const sessionOwner = { id: tenant.sessionId, userId: tenant.userId };
    const revoked = await this.prisma.runtime.refreshSession.updateMany({
      where: { ...sessionOwner, currentCompanyId: tenant.companyId, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    if (revoked.count === 1) return 'revoked';

    const current = await this.prisma.runtime.refreshSession.findUnique({
      where: sessionOwner,
      select: { currentCompanyId: true, revokedAt: true, expiresAt: true },
    });
    if (current?.currentCompanyId && current.currentCompanyId !== tenant.companyId &&
        current.revokedAt === null && current.expiresAt > new Date()) {
      return 'replaced';
    }
    return 'inactive';
  }

  async switchWorkContext(tenant: TenantContext, input: SwitchWorkContextRequest) {
    const options = tenant.workContextOptions;
    const context = options && resolveWorkSelection(options, input);
    if (!context) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '无权切换到该工作范围');
    }
    const result = await this.prisma.runtime.refreshSession.updateMany({
      where: {
        id: tenant.sessionId,
        userId: tenant.userId,
        currentCompanyId: tenant.companyId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: context,
    });
    if (!result.count) {
      throw new DomainHttpException(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED, '当前会话已失效');
    }
    return { ...options, context };
  }

  listWorkStores(tenant: TenantContext) {
    return tenant.workContextOptions ? workStoresInContext(tenant.workContextOptions) : [];
  }

  async getSessionProfile(tenant: TenantContext) {
    const availableCompanies = await this.prisma.listUserCompanies(tenant.userId);
    return {
      userId: tenant.userId,
      memberId: tenant.memberId,
      companyId: tenant.companyId,
      displayName: tenant.displayName,
      phoneMasked: tenant.phoneMasked,
      storeId: tenant.storeId,
      workContext: tenant.workContextOptions?.context,
      groupId: tenant.groupId,
      positionId: tenant.positionId,
      isSuperManager: tenant.isSuperManager,
      dataRange: tenant.dataRange,
      authCodes: tenant.authCodes,
      fieldMaskingConfig: tenant.fieldMaskingConfig,
      visibleRangePolicy: tenant.visibleRangePolicy,
      availableCompanies: availableCompanies.map((c) => ({
        companyId: c.company_id,
        companyCode: c.company_code,
        companyName: c.company_name,
        memberId: c.member_id,
      })),
    };
  }

  async listQuotas(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const items = await tx.tenantQuotaLedger.findMany({ orderBy: { quotaType: 'asc' } });
      return items.map((q) => ({
        id: q.id,
        quotaType: q.quotaType,
        totalPurchased: q.totalPurchased,
        usedAmount: q.usedAmount,
        reservedAmount: q.reservedAmount,
        expiresAt: q.expiresAt ? q.expiresAt.toISOString() : null,
      }));
    });
  }

  async listFeatureFlags(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const flags = await tx.companyFeatureFlag.findMany({ orderBy: { flagKey: 'asc' } });
      return flags.map((f) => ({
        flagKey: f.flagKey,
        flagValue: f.flagValue,
        valueType: f.valueType,
      }));
    });
  }

  async listCities(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      return tx.companyCity.findMany({
        orderBy: { sortOrder: 'asc' },
        select: { id: true, cityCode: true, cityName: true },
      });
    });
  }

  async listStores(companyId: string, cityId?: string, page = 1, pageSize = 20) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const where = { deletedAt: null, ...(cityId ? { cityId } : {}) };
      const [stores, total] = await Promise.all([
        tx.storeFront.findMany({
          where,
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
          include: {
            city: { select: { cityName: true } },
            _count: { select: { members: true, rooms: true } },
          },
        }),
        tx.storeFront.count({ where }),
      ]);

      const vacantCounts = await tx.room.groupBy({
        by: ['storeId'],
        where: { deletedAt: null, leaseState: 'VACANT' },
        _count: { _all: true },
      });
      const vacantMap = new Map(vacantCounts.map((v) => [v.storeId, v._count._all]));

      return {
        items: stores.map((s) => ({
          id: s.id,
          cityId: s.cityId,
          cityName: s.city.cityName,
          storeCode: s.storeCode,
          storeName: s.storeName,
          isHeadquarters: s.isHeadquarters,
          staffCount: s._count.members,
          totalRooms: s._count.rooms,
          vacantRooms: vacantMap.get(s.id) ?? 0,
        })),
        total,
      };
    });
  }

  async createStore(
    tenant: TenantContext,
    input: { cityId: string; storeCode: string; storeName: string; isHeadquarters: boolean },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const created = await tx.storeFront.create({
        data: {
          companyId: tenant.companyId,
          cityId: input.cityId,
          storeCode: input.storeCode,
          storeName: input.storeName,
          isHeadquarters: input.isHeadquarters,
        },
      });
      return {
        id: created.id,
        cityId: created.cityId,
        storeCode: created.storeCode,
        storeName: created.storeName,
        isHeadquarters: created.isHeadquarters,
        staffCount: 0,
        totalRooms: 0,
        vacantRooms: 0,
      };
    });
  }

  async listGroups(companyId: string, storeId?: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const groups = await tx.storeGroup.findMany({
        where: { deletedAt: null, ...(storeId ? { storeId } : {}) },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
      return groups.map((g) => ({
        id: g.id,
        storeId: g.storeId,
        parentGroupId: g.parentGroupId,
        groupName: g.groupName,
      }));
    });
  }

  async createGroup(
    companyId: string,
    input: { storeId: string; parentGroupId?: string | null; groupName: string },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const g = await tx.storeGroup.create({
        data: {
          companyId,
          storeId: input.storeId,
          parentGroupId: input.parentGroupId ?? null,
          groupName: input.groupName,
        },
      });
      return {
        id: g.id,
        storeId: g.storeId,
        parentGroupId: g.parentGroupId,
        groupName: g.groupName,
      };
    });
  }

  async getOrganizationTree(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const [cities, stores, groups, members] = await Promise.all([
        tx.companyCity.findMany({ orderBy: { sortOrder: 'asc' } }),
        tx.storeFront.findMany({ where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } }),
        tx.storeGroup.findMany({ where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } }),
        tx.companyMember.findMany({
          where: { employmentStatus: { in: ['PROBATION', 'ACTIVE'] }, isDisabled: false },
          include: { position: { select: { roleName: true } } },
          orderBy: { userNumber: 'asc' },
        }),
      ]);

      return cities.map((city) => ({
        nodeType: 'CITY' as const,
        id: city.id,
        label: city.cityName,
        children: stores
          .filter((s) => s.cityId === city.id)
          .map((store) => {
            const storeGroups = groups.filter((g) => g.storeId === store.id);
            const ungroupedMembers = members
              .filter((m) => m.storeId === store.id && !m.groupId)
              .map((m) => ({
                nodeType: 'MEMBER' as const,
                id: m.id,
                label: `${m.displayName} (${m.position.roleName})`,
                children: [],
              }));
            const groupNodes = storeGroups.map((g) => ({
              nodeType: 'GROUP' as const,
              id: g.id,
              label: g.groupName,
              children: members
                .filter((m) => m.groupId === g.id)
                .map((m) => ({
                  nodeType: 'MEMBER' as const,
                  id: m.id,
                  label: `${m.displayName} (${m.position.roleName})`,
                  children: [],
                })),
            }));
            return {
              nodeType: 'STORE' as const,
              id: store.id,
              label: store.storeName,
              children: [...groupNodes, ...ungroupedMembers],
            };
          }),
      }));
    });
  }

  async listMembers(
    companyId: string,
    filters: { storeId?: string; employmentStatus?: string },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const where: Prisma.CompanyMemberWhereInput = {
        ...(filters.storeId ? { storeId: filters.storeId } : {}),
        ...(filters.employmentStatus ? { employmentStatus: filters.employmentStatus as Prisma.EnumEmploymentStatusFilter } : {}),
      };
      const [items, total] = await Promise.all([
        tx.companyMember.findMany({
          where,
          include: {
            store: { select: { storeName: true } },
            group: { select: { groupName: true } },
            position: { select: { roleName: true } },
          },
          orderBy: { userNumber: 'asc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.companyMember.count({ where }),
      ]);

      return {
        items: items.map((m) => ({
          id: m.id,
          userId: m.userId,
          storeId: m.storeId,
          storeName: m.store.storeName,
          groupId: m.groupId,
          groupName: m.group?.groupName ?? null,
          positionId: m.positionId,
          positionName: m.position.roleName,
          userNumber: m.userNumber,
          displayName: m.displayName,
          employmentStatus: m.employmentStatus,
        })),
        total,
      };
    });
  }

  async onboardMember(
    companyId: string,
    input: {
      phone: string;
      realName: string;
      storeId: string;
      groupId?: string | null;
      positionId: string;
      userNumber: string;
    },
  ) {
    const cleanPhone = input.phone.trim();
    const phoneHash = hmacBlindIndex(cleanPhone);

    let user = await this.prisma.runtime.userAccount.findUnique({ where: { phoneHash } });
    if (!user) {
      user = await this.prisma.runtime.userAccount.create({
        data: {
          username: `u_${cleanPhone}`,
          phoneEncrypted: encryptPii(cleanPhone),
          phoneHash,
          phoneMasked: maskPhone(cleanPhone),
          passwordHash: hashPassword('DemoPass123!'),
          realName: input.realName,
          status: 'ACTIVE',
        },
      });
    }

    return this.prisma.withTenant(companyId, async (tx) => {
      const member = await tx.companyMember.create({
        data: {
          companyId,
          userId: user.id,
          storeId: input.storeId,
          groupId: input.groupId ?? null,
          positionId: input.positionId,
          userNumber: input.userNumber,
          displayName: input.realName,
          employmentStatus: 'ACTIVE',
        },
      });
      return {
        id: member.id,
        userId: member.userId,
        storeId: member.storeId,
        groupId: member.groupId,
        positionId: member.positionId,
        userNumber: member.userNumber,
        displayName: member.displayName,
        employmentStatus: member.employmentStatus,
      };
    });
  }

  async updateMemberAssignment(
    companyId: string,
    memberId: string,
    input: {
      storeId?: string;
      groupId?: string | null;
      positionId?: string;
      employmentStatus?: 'PROBATION' | 'ACTIVE' | 'RESIGNED' | 'TRANSFERRED';
    },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const existing = await tx.companyMember.findUnique({ where: { id: memberId } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Company member not found');
      }
      const updated = await tx.companyMember.update({
        where: { id: memberId },
        data: {
          ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
          ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
          ...(input.positionId !== undefined ? { positionId: input.positionId } : {}),
          ...(input.employmentStatus !== undefined ? { employmentStatus: input.employmentStatus } : {}),
        },
        include: {
          store: { select: { storeName: true } },
          position: { select: { roleName: true } },
        },
      });
      return {
        id: updated.id,
        storeId: updated.storeId,
        storeName: updated.store.storeName,
        positionId: updated.positionId,
        positionName: updated.position.roleName,
        employmentStatus: updated.employmentStatus,
      };
    });
  }

  async resignAndTransfer(
    tenant: TenantContext,
    memberId: string,
    input: {
      successorMemberId: string;
      workOrderStoreSuccessors?: Record<string, string>;
      leaveDate: string;
      leaveReason?: string | null;
    },
  ) {
    const storeSuccessors = input.workOrderStoreSuccessors ?? {};
    const allSuccessorIds = Array.from(
      new Set([input.successorMemberId, ...Object.values(storeSuccessors)]),
    );
    if (allSuccessorIds.includes(memberId)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Successor member must differ from resigning member',
      );
    }

    const result = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 按固定顺序锁离职人和全部候选继任人，扫描与写入工单期间各人的任职状态稳定。
      // 校验方若先拿到锁会先写入新单，本事务随后扫描即可带走；本事务先拿到锁时，
      // 校验方等待后会读到 RESIGNED 并拒绝，不会把新单留给已离职人员。
      await lockCompanyMembersForUpdate(tx, tenant.companyId, [memberId, ...allSuccessorIds]);

      const lockedMembers = await tx.companyMember.findMany({
        where: {
          companyId: tenant.companyId,
          id: { in: [memberId, ...allSuccessorIds] },
        },
        select: {
          id: true,
          userId: true,
          storeId: true,
          employmentStatus: true,
          isDisabled: true,
          store: { select: { cityId: true, deletedAt: true } },
          position: {
            select: {
              deletedAt: true,
              isSuperManager: true,
              dataRange: true,
              permissions: {
                where: { authCode: AUTH_CODES.WORKORDER_REPAIR_MANAGE },
                select: { authCode: true },
              },
              visibleRangePolicy: { select: { canSeeCityIds: true, canSeeStoreIds: true } },
            },
          },
        },
      });
      const memberMap = new Map(lockedMembers.map((member) => [member.id, member]));
      const target = memberMap.get(memberId);
      const successor = memberMap.get(input.successorMemberId);
      if (!target || !successor || allSuccessorIds.some((id) => !memberMap.has(id))) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Target or successor member not found');
      }
      for (const successorId of allSuccessorIds) {
        const candidate = memberMap.get(successorId)!;
        if (!['ACTIVE', 'PROBATION'].includes(candidate.employmentStatus) || candidate.isDisabled) {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '继任人须在职且未停用');
        }
      }

      const [hSales, hButler, rSales, rButler, cSales, cKeeper] = await Promise.all([
        tx.housing.updateMany({ where: { salesmanMemberId: memberId }, data: { salesmanMemberId: successor.id } }),
        tx.housing.updateMany({ where: { butlerMemberId: memberId }, data: { butlerMemberId: successor.id } }),
        tx.room.updateMany({ where: { salesmanMemberId: memberId }, data: { salesmanMemberId: successor.id } }),
        tx.room.updateMany({ where: { butlerMemberId: memberId }, data: { butlerMemberId: successor.id } }),
        tx.contractTreaty.updateMany({
          where: { salesmanMemberId: memberId, contractStatus: { not: 'SETTLED_CLOSED' } },
          data: { salesmanMemberId: successor.id },
        }),
        tx.contractTreaty.updateMany({
          where: { housekeeperMemberId: memberId, contractStatus: { not: 'SETTLED_CLOSED' } },
          data: { housekeeperMemberId: successor.id },
        }),
      ]);

      const affectedOrders = await tx.$queryRaw<
        Array<{
          id: string;
          store_id: string;
          assignee_member_id: string | null;
          dispatcher_member_id: string | null;
          butler_member_id: string | null;
        }>
      >`
        SELECT "id", "store_id", "assignee_member_id", "dispatcher_member_id", "butler_member_id"
        FROM "repair_work_orders"
        WHERE "company_id" = ${tenant.companyId}::uuid
          AND "deleted_at" IS NULL
          AND "order_status" NOT IN ('CLOSED_ARCHIVED', 'CANCELLED')
          AND (
            "assignee_member_id" = ${memberId}::uuid
            OR "dispatcher_member_id" = ${memberId}::uuid
            OR "butler_member_id" = ${memberId}::uuid
          )
        ORDER BY "id" FOR UPDATE
      `;

      const explicitStoreIds = Object.keys(storeSuccessors);
      const queryStoreIds = Array.from(
        new Set([...explicitStoreIds, ...affectedOrders.map((order) => order.store_id)]),
      );
      const stores =
        queryStoreIds.length > 0
          ? await tx.storeFront.findMany({
              where: { companyId: tenant.companyId, id: { in: queryStoreIds }, deletedAt: null },
              select: { id: true, cityId: true },
            })
          : [];
      const storeMap = new Map(stores.map((store) => [store.id, store]));

      for (const [storeId, successorId] of Object.entries(storeSuccessors)) {
        const targetStore = storeMap.get(storeId);
        if (!targetStore) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '交接目标门店不存在');
        }
        const candidate = memberMap.get(successorId)!;
        if (!canMemberDispatchStore(candidate, targetStore)) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '继任人须对交接工单所在门店具备派单权限',
          );
        }
      }

      const orderIdsByStore = new Map<string, string[]>();
      for (const order of affectedOrders) {
        const resolvedSuccessorId = storeSuccessors[order.store_id] ?? successor.id;
        const orderSuccessor = memberMap.get(resolvedSuccessorId)!;
        // 管家与执行人仍必须属于工单所在门店；跨店派单记录则要求继任人对该门店具备合法派单权限。
        if (order.assignee_member_id === memberId || order.butler_member_id === memberId) {
          if (orderSuccessor.storeId !== order.store_id) {
            throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '继任人须属于交接工单所在门店');
          }
        }
        if (order.dispatcher_member_id === memberId) {
          const orderStore = storeMap.get(order.store_id) ?? null;
          const { position } = orderSuccessor;
          const hasDispatchPermission = position.isSuperManager || position.permissions.length > 0;
          const canDispatchOrderStore = orderStore
            ? canMemberDispatchStore(orderSuccessor, orderStore)
            : position.deletedAt === null && orderSuccessor.storeId === order.store_id;
          if (!hasDispatchPermission || !canDispatchOrderStore) {
            throw new DomainHttpException(
              HttpStatus.CONFLICT,
              ERROR_CODES.CONFLICT,
              '继任人须对交接工单所在门店具备派单权限',
            );
          }
        }
        const list = orderIdsByStore.get(order.store_id) ?? [];
        list.push(order.id);
        orderIdsByStore.set(order.store_id, list);
      }

      let transferredWorkOrders = 0;
      for (const [storeId, storeOrderIds] of orderIdsByStore.entries()) {
        const storeSuccessorId = storeSuccessors[storeId] ?? successor.id;
        for (const role of ['assigneeMemberId', 'dispatcherMemberId', 'butlerMemberId'] as const) {
          const transferred = await tx.repairWorkOrder.updateMany({
            where: {
              id: { in: storeOrderIds },
              deletedAt: null,
              orderStatus: { notIn: ['CLOSED_ARCHIVED', 'CANCELLED'] },
              storeId,
              [role]: memberId,
            },
            data: { [role]: storeSuccessorId, version: { increment: 1 } },
          });
          transferredWorkOrders += transferred.count;
        }
      }

      await tx.companyMember.update({
        where: { id: memberId },
        data: {
          employmentStatus: 'RESIGNED',
          leaveDate: new Date(`${input.leaveDate}T00:00:00Z`),
          leaveReason: input.leaveReason ?? null,
        },
      });

      const summary = {
        transferredHousings: hSales.count + hButler.count,
        transferredRooms: rSales.count + rButler.count,
        transferredContracts: cSales.count + cKeeper.count,
        transferredWorkOrders,
      };

      const auditAfterState = {
        successorMemberId: successor.id,
        ...(explicitStoreIds.length > 0 ? { workOrderStoreSuccessors: storeSuccessors } : {}),
        ...summary,
      };

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'CompanyMember',
        entityId: memberId,
        actionCode: 'MEMBER_RESIGN_ASSET_TRANSFER',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: auditAfterState,
      });

      await appendOutboxEvent(tx, tenant.companyId, 'CompanyMember', memberId, 'member.resigned_transferred', {
        memberId,
        ...auditAfterState,
      });

      return { targetUserId: target.userId, summary };
    });

    // Revoke active refresh sessions bound to this company for the resigned user
    await this.prisma.runtime.refreshSession.updateMany({
      where: { userId: result.targetUserId, currentCompanyId: tenant.companyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return result.summary;
  }

  private mapVisibleRangeDto(vr: {
    viewRefineDataMode: number;
    primaryScopeMode: string;
    canSeeCityIds: unknown;
    canSeeStoreIds: unknown;
    canSeeStoreGroupIds: unknown;
    canSeeOtherDepositStatus: boolean;
    canSeeOtherTreatCheckOut: boolean;
    canSeeOtherTreatBarter: boolean;
    canSeeOtherTreatSublease: boolean;
    canSeeRoomIsFreeze: boolean;
    otherStoreCityIds: unknown;
    otherStoreIds: unknown;
    otherStoreGroupIds: unknown;
    otherStoreNotRented: boolean;
    otherStoreOneselfDepositStatus: boolean;
    otherStoreOneselfAlreadyRented: boolean;
    otherStoreOneselfAlreadyRecv: boolean;
    otherStoreOtherTreatCheckOut: boolean;
    otherStoreOtherTreatBarter: boolean;
    otherStoreOtherTreatSublease: boolean;
    otherStoreRoomIsFreeze: boolean;
  }): VisibleRangePolicyDto {
    return {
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
    };
  }

  async listPositions(companyId: string, keyword?: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const [roles, stores] = await Promise.all([
        tx.positionRole.findMany({
          where: {
            deletedAt: null,
            ...(keyword?.trim()
              ? {
                  OR: [
                    { roleName: { contains: keyword.trim(), mode: 'insensitive' } },
                    { roleCode: { contains: keyword.trim(), mode: 'insensitive' } },
                    { description: { contains: keyword.trim(), mode: 'insensitive' } },
                  ],
                }
              : {}),
          },
          include: {
            visibleRangePolicy: true,
            _count: { select: { permissions: true } },
            members: {
              where: { employmentStatus: { not: 'RESIGNED' } },
              select: { id: true, isDisabled: true, employmentStatus: true },
            },
          },
          orderBy: [{ isSuperManager: 'desc' }, { createdAt: 'asc' }],
        }),
        tx.storeFront.findMany({ where: { deletedAt: null }, select: { id: true, storeName: true } }),
      ]);
      const storeNameMap = new Map(stores.map((s) => [s.id, s.storeName]));

      return roles.map((r) => {
        const activeMemberCount = r.members.filter((m) => !m.isDisabled).length;
        const disabledMemberCount = r.members.filter((m) => m.isDisabled).length;
        const vrDto = r.visibleRangePolicy ? this.mapVisibleRangeDto(r.visibleRangePolicy) : null;
        return {
          id: r.id,
          roleCode: r.roleCode,
          roleName: r.roleName,
          description: r.description ?? null,
          isSuperManager: r.isSuperManager,
          dataRange: r.dataRange,
          viewHousingDataMode: r.viewHousingDataMode,
          memberCount: activeMemberCount + disabledMemberCount,
          activeMemberCount,
          disabledMemberCount,
          authCodeCount: r._count.permissions,
          visibleScopeSummary: formatVisibleScopeSummary({
            isSuperManager: r.isSuperManager,
            dataRange: r.dataRange,
            visibleRangePolicy: vrDto,
            storeNameMap,
          }),
          updatedByName: r.updatedByName ?? (r.isSuperManager ? '系统创建' : null),
          updatedAt: r.isSuperManager ? null : r.updatedAt.toISOString(),
        };
      });
    });
  }

  async getPositionDetail(companyId: string, positionId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const [role, stores] = await Promise.all([
        tx.positionRole.findFirst({
          where: { id: positionId, deletedAt: null },
          include: {
            permissions: { select: { authCode: true } },
            visibleRangePolicy: true,
            members: {
              where: { employmentStatus: { not: 'RESIGNED' } },
              select: { id: true, isDisabled: true },
            },
          },
        }),
        tx.storeFront.findMany({ where: { deletedAt: null }, select: { id: true, storeName: true } }),
      ]);
      if (!role) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'PositionRole not found');
      }
      const storeNameMap = new Map(stores.map((s) => [s.id, s.storeName]));
      const vrDto = role.visibleRangePolicy ? this.mapVisibleRangeDto(role.visibleRangePolicy) : null;
      const activeMemberCount = role.members.filter((m) => !m.isDisabled).length;
      const disabledMemberCount = role.members.filter((m) => m.isDisabled).length;

      return {
        id: role.id,
        roleCode: role.roleCode,
        roleName: role.roleName,
        description: role.description ?? null,
        isSuperManager: role.isSuperManager,
        dataRange: role.dataRange,
        viewHousingDataMode: role.viewHousingDataMode,
        memberCount: activeMemberCount + disabledMemberCount,
        activeMemberCount,
        disabledMemberCount,
        authCodes: role.permissions.map((p) => p.authCode),
        fieldMaskingConfig: (role.fieldMaskingConfig as Record<string, boolean>) || {},
        corePermissions: normalizeCoreField3BizMatrix(
          role.corePermissions,
          role.isSuperManager ? 'ALL_TRUE' : 'ALL_FALSE',
        ),
        visibleScopeSummary: formatVisibleScopeSummary({
          isSuperManager: role.isSuperManager,
          dataRange: role.dataRange,
          visibleRangePolicy: vrDto,
          storeNameMap,
        }),
        updatedByName: role.updatedByName ?? (role.isSuperManager ? '系统创建' : null),
        updatedAt: role.updatedAt.toISOString(),
        visibleRangePolicy: vrDto,
      };
    });
  }

  async upsertPosition(
    tenant: TenantContext,
    positionId: string | null,
    input: z.infer<typeof UpsertPositionRequestSchema>,
  ) {
    const catalog = await this.prisma.runtime.platformPermissionCatalog.findMany({
      where: { authCode: { in: input.authCodes } },
    });

    const savedId = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const companyCoreCfgRow = await tx.businessRuleConfig.findFirst({
        where: {
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
        },
      });
      const companyCoreCfg = companyCoreCfgRow
        ? normalizeCoreField3BizMatrix(companyCoreCfgRow.rulePayload, 'COMPANY_DEFAULT')
        : buildDefaultCompanyCoreFieldConfig();

      let roleId = positionId;
      let prevAuthCodes: string[] = [];
      let prevRoleName = '';

      if (!roleId) {
        const dupCode = await tx.positionRole.findFirst({
          where: { roleCode: input.roleCode, deletedAt: null },
        });
        const finalRoleCode = dupCode
          ? `${input.roleCode}_${Date.now().toString(36).slice(-4).toUpperCase()}`
          : input.roleCode;

        const corePerms = input.corePermissions
          ? normalizeCoreField3BizMatrix(input.corePermissions, 'ALL_FALSE')
          : buildDefaultPositionCorePermissions(false);

        // Preserve explicit legacy fieldMaskingConfig if caller didn't pass corePermissions
        const resolvedMasking = input.corePermissions
          ? { ...syncLegacyFieldMaskingFromCore(corePerms, companyCoreCfg), ...input.fieldMaskingConfig }
          : input.fieldMaskingConfig;

        const created = await tx.positionRole.create({
          data: {
            companyId: tenant.companyId,
            roleCode: finalRoleCode,
            roleName: input.roleName,
            description: input.description ?? null,
            dataRange: input.dataRange,
            viewHousingDataMode: input.viewHousingDataMode ?? input.visibleRangePolicy.viewRefineDataMode ?? 1,
            fieldMaskingConfig: resolvedMasking as Prisma.InputJsonValue,
            corePermissions: corePerms as unknown as Prisma.InputJsonValue,
            updatedByName: tenant.displayName,
          },
        });
        roleId = created.id;
      } else {
        const existing = await tx.positionRole.findFirst({
          where: { id: roleId, deletedAt: null },
          include: { permissions: { select: { authCode: true } } },
        });
        if (!existing) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'PositionRole not found');
        }
        if (existing.isSuperManager) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            '系统内置管理员职位由系统生成，拥有全量权限，禁止修改',
          );
        }
        prevAuthCodes = existing.permissions.map((p) => p.authCode);
        prevRoleName = existing.roleName;

        const hasExistingCore =
          existing.corePermissions &&
          typeof existing.corePermissions === 'object' &&
          CORE_BIZ_TYPES.some((b) => Boolean((existing.corePermissions as Record<string, unknown>)[b.key]));

        const corePerms = input.corePermissions
          ? normalizeCoreField3BizMatrix(input.corePermissions, 'ALL_FALSE')
          : hasExistingCore
            ? normalizeCoreField3BizMatrix(existing.corePermissions, 'ALL_FALSE')
            : buildDefaultPositionCorePermissions(false);

        const resolvedMasking = input.corePermissions
          ? { ...syncLegacyFieldMaskingFromCore(corePerms, companyCoreCfg), ...input.fieldMaskingConfig }
          : input.fieldMaskingConfig;

        await tx.positionRole.update({
          where: { id: roleId },
          data: {
            roleCode: input.roleCode,
            roleName: input.roleName,
            description: input.description !== undefined ? input.description : existing.description,
            dataRange: input.dataRange,
            viewHousingDataMode:
              input.viewHousingDataMode ?? input.visibleRangePolicy.viewRefineDataMode ?? existing.viewHousingDataMode,
            fieldMaskingConfig: resolvedMasking as Prisma.InputJsonValue,
            corePermissions: corePerms as unknown as Prisma.InputJsonValue,
            updatedByName: tenant.displayName,
          },
        });
        await tx.positionPermission.deleteMany({ where: { positionId: roleId } });
      }

      if (catalog.length > 0) {
        await tx.positionPermission.createMany({
          data: catalog.map((c) => ({
            companyId: tenant.companyId,
            positionId: roleId!,
            permissionId: c.id,
            authCode: c.authCode,
            grantedByMemberId: tenant.memberId,
          })),
        });
      }

      const p = input.visibleRangePolicy;
      const vrData = {
        viewRefineDataMode: p.viewRefineDataMode,
        primaryScopeMode: p.primaryScopeMode ?? 'ALL',
        canSeeCityIds: (p.canSeeCityIds ?? []) as Prisma.InputJsonValue,
        canSeeStoreIds: (p.canSeeStoreIds ?? []) as Prisma.InputJsonValue,
        canSeeStoreGroupIds: p.canSeeStoreGroupIds as Prisma.InputJsonValue,
        canSeeOtherDepositStatus: p.canSeeOtherDepositStatus,
        canSeeOtherTreatCheckOut: p.canSeeOtherTreatCheckOut,
        canSeeOtherTreatBarter: p.canSeeOtherTreatBarter,
        canSeeOtherTreatSublease: p.canSeeOtherTreatSublease,
        canSeeRoomIsFreeze: p.canSeeRoomIsFreeze,
        otherStoreCityIds: (p.otherStoreCityIds ?? []) as Prisma.InputJsonValue,
        otherStoreIds: (p.otherStoreIds ?? []) as Prisma.InputJsonValue,
        otherStoreGroupIds: p.otherStoreGroupIds as Prisma.InputJsonValue,
        otherStoreNotRented: p.otherStoreNotRented,
        otherStoreOneselfDepositStatus: p.otherStoreOneselfDepositStatus,
        otherStoreOneselfAlreadyRented: p.otherStoreOneselfAlreadyRented,
        otherStoreOneselfAlreadyRecv: p.otherStoreOneselfAlreadyRecv,
        otherStoreOtherTreatCheckOut: p.otherStoreOtherTreatCheckOut,
        otherStoreOtherTreatBarter: p.otherStoreOtherTreatBarter,
        otherStoreOtherTreatSublease: p.otherStoreOtherTreatSublease,
        otherStoreRoomIsFreeze: p.otherStoreRoomIsFreeze,
      };
      await tx.visibleRangePolicy.upsert({
        where: { positionId: roleId! },
        create: {
          companyId: tenant.companyId,
          positionId: roleId!,
          ...vrData,
        },
        update: vrData,
      });

      const nextSet = new Set(catalog.map((c) => c.authCode));
      const prevSet = new Set(prevAuthCodes);
      const addedCodes = [...nextSet].filter((c) => !prevSet.has(c));
      const removedCodes = [...prevSet].filter((c) => !nextSet.has(c));

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PositionRole',
        entityId: roleId!,
        actionCode: positionId ? 'POSITION_UPDATE' : 'POSITION_CREATE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: positionId ? '编辑职位' : '新增职位',
          targetLabel: input.roleName,
          previousName: prevRoleName || null,
          summary: `数据层级=${input.dataRange}，功能权限=${catalog.length}项`,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PositionPermissionHistory',
        entityId: roleId!,
        actionCode: 'POSITION_PERMISSION_DIFF',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { authCodesCount: prevAuthCodes.length },
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: positionId ? '变更职位权限' : '初始化职位权限',
          targetLabel: input.roleName,
          addedCount: addedCodes.length,
          removedCount: removedCodes.length,
          addedCodes: addedCodes.slice(0, 12),
          removedCodes: removedCodes.slice(0, 12),
          summary: `新增授权 ${addedCodes.length} 项，取消授权 ${removedCodes.length} 项，当前共 ${catalog.length} 项权限`,
        },
      });

      return roleId!;
    });

    return this.getPositionDetail(tenant.companyId, savedId);
  }

  async getPermissionCatalog() {
    const all = await this.prisma.runtime.platformPermissionCatalog.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }],
    });
    const catalogMap = new Map(all.map((n) => [n.authCode, n]));

    return QFT_PERMISSION_MODULES.map((mod) => ({
      authCode: mod.moduleAuthCode,
      name: mod.moduleName,
      moduleCode: mod.moduleCode,
      operType: 'MODULE',
      routePath: mod.routePath,
      subModules: mod.subModules.map((sm) => ({
        subModuleCode: sm.subModuleCode,
        subModuleName: sm.subModuleName,
        actions: sm.actions.map((act) => ({
          ...act,
          id: catalogMap.get(act.authCode)?.id ?? null,
          isActive: catalogMap.has(act.authCode) ? catalogMap.get(act.authCode)!.isActive : true,
        })),
      })),
      children: all
        .filter((n) => n.operType !== 'MODULE' && n.moduleCode === mod.moduleCode)
        .map((c) => ({
          authCode: c.authCode,
          name: c.name,
          moduleCode: c.moduleCode,
          operType: c.operType,
          children: [],
        })),
    }));
  }
}

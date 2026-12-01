import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ALL_QFT_ACTION_CODES,
  ERROR_CODES,
  QFT_PERMISSION_MODULES,
  QFT_ROLE_TEMPLATES,
  buildDefaultCompanyCoreFieldConfig,
  buildDefaultPositionCorePermissions,
  normalizeContactStorageValue,
  normalizeCoreField3BizMatrix,
  syncLegacyFieldMaskingFromCore,
  type CoreField3BizMatrix,
  type VisibleRangePolicyDto,
} from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import {
  decryptPii,
  encryptPii,
  formatVisibleScopeSummary,
  hashPassword,
  hmacBlindIndex,
  maskPhone,
} from '@mengine/domain-rules';
import * as XLSX from 'xlsx';
import { DomainHttpException } from '../../common/http-envelope';
import { assertNoContactDisplayPlaceholder, assertNoMaskedValue, assertWritableContactName, assertWritablePhone } from '../../common/zod-validation.pipe';
import { appendAuditLog } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { IamService } from './iam.service';

export type RbacAuditTab = 'DEPARTMENT' | 'EMPLOYEE' | 'POSITION' | 'CORE_FIELDS' | 'PERMISSION_HISTORY';

export interface RbacDeptTreeNode {
  id: string;
  parentId: string | null;
  deptName: string;
  managerMemberId: string | null;
  managerName: string | null;
  sortOrder: number;
  activeCount: number;
  disabledCount: number;
  totalActiveRecursive: number;
  children: RbacDeptTreeNode[];
}

const AUDIT_TAB_ENTITY_MAP: Record<RbacAuditTab, string> = {
  DEPARTMENT: 'OrgDepartment',
  EMPLOYEE: 'CompanyMember',
  POSITION: 'PositionRole',
  CORE_FIELDS: 'RbacCoreFieldConfig',
  PERMISSION_HISTORY: 'PositionPermissionHistory',
};

function maskIdCardNumber(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}****`;
  return `${trimmed.slice(0, 4)}${'*'.repeat(trimmed.length - 8)}${trimmed.slice(-4)}`;
}

function safeDecryptIdCardMasked(enc?: string | null): string | null {
  if (!enc) return null;
  try {
    return maskIdCardNumber(decryptPii(enc));
  } catch {
    return '****已加密****';
  }
}

@Injectable()
export class RbacAdminService {
  constructor(
    private readonly prisma: TenantPrismaService,
    private readonly iamService: IamService,
  ) {}

  private toVisibleRangeDto(vr: {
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
  } | null): VisibleRangePolicyDto | null {
    if (!vr) return null;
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

  private collectDescendantDeptIds(
    rootId: string,
    depts: Array<{ id: string; parentId: string | null }>,
  ): Set<string> {
    const result = new Set<string>([rootId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const d of depts) {
        if (d.parentId && result.has(d.parentId) && !result.has(d.id)) {
          result.add(d.id);
          changed = true;
        }
      }
    }
    return result;
  }

  // ==========================================================================
  // 1. DEPARTMENTS TREE CRUD & MEMBER TRANSFER
  // ==========================================================================

  async getDepartmentTree(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const [company, depts, members] = await Promise.all([
        tx.company.findUnique({ where: { id: companyId }, select: { companyName: true } }),
        tx.orgDepartment.findMany({
          where: { deletedAt: null },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        }),
        tx.companyMember.findMany({
          where: { employmentStatus: { not: 'RESIGNED' } },
          select: { id: true, departmentId: true, displayName: true, isDisabled: true, pendingAssign: true },
        }),
      ]);

      const memberNameMap = new Map(members.map((m) => [m.id, m.displayName]));

      const byId = new Map<string, RbacDeptTreeNode>();
      for (const d of depts) {
        const directMembers = members.filter((m) => m.departmentId === d.id && !m.pendingAssign);
        byId.set(d.id, {
          id: d.id,
          parentId: d.parentId,
          deptName: d.deptName,
          managerMemberId: d.managerMemberId,
          managerName: d.managerMemberId ? (memberNameMap.get(d.managerMemberId) ?? null) : null,
          sortOrder: d.sortOrder,
          activeCount: directMembers.filter((m) => !m.isDisabled).length,
          disabledCount: directMembers.filter((m) => m.isDisabled).length,
          totalActiveRecursive: 0,
          children: [],
        });
      }

      const roots: RbacDeptTreeNode[] = [];
      for (const node of byId.values()) {
        if (node.parentId && byId.has(node.parentId)) {
          byId.get(node.parentId)!.children.push(node);
        } else {
          roots.push(node);
        }
      }

      const calcRecursive = (node: RbacDeptTreeNode): number => {
        let sum = node.activeCount;
        for (const c of node.children) {
          sum += calcRecursive(c);
        }
        node.totalActiveRecursive = sum;
        return sum;
      };
      roots.forEach(calcRecursive);

      const nonPending = members.filter((m) => !m.pendingAssign);
      return {
        companyName: company?.companyName || '企业总部',
        totalActiveCount: nonPending.filter((m) => !m.isDisabled).length,
        totalDisabledCount: nonPending.filter((m) => m.isDisabled).length,
        departments: roots,
        flatDepartments: depts.map((d) => {
          const n = byId.get(d.id)!;
          return {
            id: n.id,
            parentId: n.parentId,
            deptName: n.deptName,
            managerMemberId: n.managerMemberId,
            managerName: n.managerName,
            sortOrder: n.sortOrder,
            activeCount: n.activeCount,
            disabledCount: n.disabledCount,
            totalActiveRecursive: n.totalActiveRecursive,
          };
        }),
      };
    });
  }

  async createDepartment(
    tenant: TenantContext,
    input: { parentId?: string | null; deptName: string; managerMemberId?: string | null; sortOrder?: number },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (input.parentId) {
        const parent = await tx.orgDepartment.findFirst({ where: { id: input.parentId, deletedAt: null } });
        if (!parent) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '上级部门不存在');
        }
      }

      const maxSort = await tx.orgDepartment.aggregate({
        where: { parentId: input.parentId ?? null, deletedAt: null },
        _max: { sortOrder: true },
      });

      const created = await tx.orgDepartment.create({
        data: {
          companyId: tenant.companyId,
          parentId: input.parentId ?? null,
          deptName: input.deptName.trim(),
          managerMemberId: input.managerMemberId ?? null,
          sortOrder: input.sortOrder || (maxSort._max.sortOrder ?? 0) + 1,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'OrgDepartment',
        entityId: created.id,
        actionCode: 'DEPT_CREATE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '新增部门',
          targetLabel: created.deptName,
          summary: `新增部门「${created.deptName}」`,
        },
      });

      return created;
    });
  }

  async updateDepartment(
    tenant: TenantContext,
    deptId: string,
    input: { parentId?: string | null; deptName?: string; managerMemberId?: string | null; sortOrder?: number },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.orgDepartment.findFirst({ where: { id: deptId, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '部门不存在');
      }

      if (input.parentId !== undefined && input.parentId !== null) {
        if (input.parentId === deptId) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '不能将部门设为自己的上级部门');
        }
        const allDepts = await tx.orgDepartment.findMany({
          where: { deletedAt: null },
          select: { id: true, parentId: true },
        });
        const descendants = this.collectDescendantDeptIds(deptId, allDepts);
        if (descendants.has(input.parentId)) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '不能将部门移动到其子部门之下');
        }
      }

      const updated = await tx.orgDepartment.update({
        where: { id: deptId },
        data: {
          ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
          ...(input.deptName !== undefined ? { deptName: input.deptName.trim() } : {}),
          ...(input.managerMemberId !== undefined ? { managerMemberId: input.managerMemberId } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        },
      });

      const isManagerOnly =
        input.managerMemberId !== undefined && input.deptName === undefined && input.parentId === undefined;
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'OrgDepartment',
        entityId: deptId,
        actionCode: isManagerOnly ? 'DEPT_SET_MANAGER' : 'DEPT_UPDATE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { deptName: existing.deptName, managerMemberId: existing.managerMemberId },
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: isManagerOnly ? '设置部门负责人' : '修改部门信息',
          targetLabel: updated.deptName,
          summary: isManagerOnly
            ? `更新「${updated.deptName}」部门负责人`
            : `部门由「${existing.deptName}」更新为「${updated.deptName}」`,
        },
      });

      return updated;
    });
  }

  async transferDepartmentMembers(
    tenant: TenantContext,
    sourceDeptId: string,
    input: { memberIds: string[]; targetDepartmentId: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const [sourceDept, targetDept] = await Promise.all([
        tx.orgDepartment.findFirst({ where: { id: sourceDeptId, deletedAt: null } }),
        tx.orgDepartment.findFirst({ where: { id: input.targetDepartmentId, deletedAt: null } }),
      ]);
      if (!targetDept) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标部门不存在');
      }

      const res = await tx.companyMember.updateMany({
        where: { id: { in: input.memberIds }, employmentStatus: { not: 'RESIGNED' } },
        data: { departmentId: targetDept.id, pendingAssign: false },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'OrgDepartment',
        entityId: targetDept.id,
        actionCode: 'DEPT_TRANSFER_MEMBERS',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '批量转移员工部门',
          targetLabel: targetDept.deptName,
          summary: `从「${sourceDept?.deptName || '原部门'}」转移 ${res.count} 名员工至「${targetDept.deptName}」`,
        },
      });

      return { movedCount: res.count, targetDepartmentName: targetDept.deptName };
    });
  }

  async deleteDepartment(tenant: TenantContext, deptId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const dept = await tx.orgDepartment.findFirst({ where: { id: deptId, deletedAt: null } });
      if (!dept) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '部门不存在');
      }
      const [childCount, memberCount] = await Promise.all([
        tx.orgDepartment.count({ where: { parentId: deptId, deletedAt: null } }),
        tx.companyMember.count({ where: { departmentId: deptId, employmentStatus: { not: 'RESIGNED' } } }),
      ]);
      if (childCount > 0) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '请先删除或移出下级子部门后再删除');
      }
      if (memberCount > 0) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `当前部门下仍有 ${memberCount} 名员工，请先批量转移后再删除`,
        );
      }

      await tx.orgDepartment.update({ where: { id: deptId }, data: { deletedAt: new Date() } });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'OrgDepartment',
        entityId: deptId,
        actionCode: 'DEPT_DELETE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '删除部门',
          targetLabel: dept.deptName,
          summary: `删除部门「${dept.deptName}」`,
        },
      });

      return { deleted: true, id: deptId };
    });
  }

  // ==========================================================================
  // 2. EMPLOYEES (员工/部门 & 待分配员工)
  // ==========================================================================

  async listEmployees(
    companyId: string,
    query: {
      status?: 'ACTIVE' | 'DISABLED' | 'UNASSIGNED' | 'ALL';
      departmentId?: string;
      cityId?: string;
      storeId?: string;
      groupId?: string;
      positionId?: string;
      keyword?: string;
      recentOnly?: boolean;
      page?: number;
      pageSize?: number;
    },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const [allDepts, stores] = await Promise.all([
        tx.orgDepartment.findMany({ where: { deletedAt: null }, select: { id: true, parentId: true } }),
        tx.storeFront.findMany({
          where: { deletedAt: null },
          include: { city: { select: { id: true, cityName: true } } },
        }),
      ]);
      const storeNameMap = new Map(stores.map((s) => [s.id, s.storeName]));

      const where: Prisma.CompanyMemberWhereInput = {
        employmentStatus: { not: 'RESIGNED' },
      };

      if (query.status === 'UNASSIGNED') {
        where.pendingAssign = true;
      } else if (query.status === 'DISABLED') {
        where.isDisabled = true;
      } else if (query.status === 'ACTIVE' || !query.status) {
        where.isDisabled = false;
        where.pendingAssign = false;
      }

      if (query.departmentId) {
        const deptSet = Array.from(this.collectDescendantDeptIds(query.departmentId, allDepts));
        where.departmentId = { in: deptSet };
      }
      if (query.cityId) {
        const cityStoreIds = stores.filter((s) => s.cityId === query.cityId).map((s) => s.id);
        where.storeId = { in: cityStoreIds.length > 0 ? cityStoreIds : ['00000000-0000-0000-0000-000000000000'] };
      }
      if (query.storeId) where.storeId = query.storeId;
      if (query.groupId) where.groupId = query.groupId;
      if (query.positionId) where.positionId = query.positionId;

      if (query.keyword?.trim()) {
        const kw = query.keyword.trim();
        where.OR = [
          { displayName: { contains: kw, mode: 'insensitive' } },
          { userNumber: { contains: kw, mode: 'insensitive' } },
          { infoCardNo: { contains: kw, mode: 'insensitive' } },
          { user: { phoneMasked: { contains: kw, mode: 'insensitive' } } },
        ];
      }

      const page = Math.max(1, query.page || 1);
      const pageSize = Math.min(100, Math.max(1, query.pageSize || 20));

      const [rows, total, unassignedCount, recentRows] = await Promise.all([
        tx.companyMember.findMany({
          where,
          include: {
            user: {
              select: {
                phoneMasked: true,
                idCardEncrypted: true,
                lastLoginAt: true,
                lastLoginIp: true,
                failedLoginAttempts: true,
              },
            },
            store: { include: { city: { select: { id: true, cityName: true } } } },
            group: { select: { id: true, groupName: true } },
            department: { select: { id: true, deptName: true } },
            position: {
              include: { visibleRangePolicy: true },
            },
          },
          orderBy: query.recentOnly ? [{ updatedAt: 'desc' }] : [{ createdAt: 'desc' }, { userNumber: 'asc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.companyMember.count({ where }),
        tx.companyMember.count({ where: { employmentStatus: { not: 'RESIGNED' }, pendingAssign: true } }),
        tx.companyMember.findMany({
          where: { employmentStatus: { not: 'RESIGNED' }, isDisabled: false, pendingAssign: false },
          orderBy: { updatedAt: 'desc' },
          take: 6,
          select: { id: true, displayName: true, position: { select: { roleName: true } } },
        }),
      ]);

      return {
        items: rows.map((m) => ({
          id: m.id,
          userId: m.userId,
          displayName: m.displayName,
          userNumber: m.userNumber,
          infoCardNo: m.infoCardNo,
          phoneMasked: m.user.phoneMasked,
          idCardMasked: safeDecryptIdCardMasked(m.user.idCardEncrypted),
          departmentId: m.departmentId,
          departmentName: m.department?.deptName ?? null,
          positionId: m.positionId,
          positionName: m.position.roleName,
          isSuperManager: m.position.isSuperManager,
          cityId: m.store.cityId,
          cityName: m.store.city.cityName,
          storeId: m.storeId,
          storeName: m.store.storeName,
          groupId: m.groupId,
          groupName: m.group?.groupName ?? null,
          employmentStatus: m.employmentStatus,
          isDisabled: m.isDisabled,
          pendingAssign: m.pendingAssign,
          appLoginEnabled: m.appLoginEnabled,
          autoLockDays: m.autoLockDays,
          lastLoginIp: m.lastLoginIp || m.user.lastLoginIp || null,
          failedLoginAttempts: m.user.failedLoginAttempts,
          lastPcLoginAt: m.lastPcLoginAt ? m.lastPcLoginAt.toISOString() : null,
          lastAppLoginAt: m.lastAppLoginAt ? m.lastAppLoginAt.toISOString() : null,
          visibleScopeSummary: formatVisibleScopeSummary({
            isSuperManager: m.position.isSuperManager,
            dataRange: m.position.dataRange,
            visibleRangePolicy: this.toVisibleRangeDto(m.position.visibleRangePolicy),
            storeNameMap,
          }),
          viewHousingDataMode: m.position.viewHousingDataMode,
          updatedAt: m.updatedAt.toISOString(),
        })),
        total,
        unassignedCount,
        recentAuthorized: recentRows.map((r) => ({
          id: r.id,
          displayName: r.displayName,
          positionName: r.position.roleName,
        })),
      };
    });
  }

  async getEmployeeDetail(companyId: string, memberId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const [m, stores] = await Promise.all([
        tx.companyMember.findFirst({
          where: { id: memberId },
          include: {
            user: {
              select: {
                username: true,
                phoneEncrypted: true,
                phoneMasked: true,
                idCardEncrypted: true,
                failedLoginAttempts: true,
                lastLoginAt: true,
                lastLoginIp: true,
              },
            },
            store: { include: { city: { select: { id: true, cityName: true } } } },
            group: { select: { id: true, groupName: true } },
            department: { select: { id: true, deptName: true } },
            position: { include: { visibleRangePolicy: true } },
          },
        }),
        tx.storeFront.findMany({ where: { deletedAt: null }, select: { id: true, storeName: true } }),
      ]);
      if (!m) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '员工信息不存在');
      }
      const storeNameMap = new Map(stores.map((s) => [s.id, s.storeName]));
      let phonePlain = m.user.phoneMasked;
      try {
        phonePlain = decryptPii(m.user.phoneEncrypted);
      } catch {
        phonePlain = m.user.phoneMasked;
      }

      const vrDto = this.toVisibleRangeDto(m.position.visibleRangePolicy);
      return {
        id: m.id,
        userId: m.userId,
        username: m.user.username,
        displayName: m.displayName,
        userNumber: m.userNumber,
        infoCardNo: m.infoCardNo,
        phone: phonePlain,
        phoneMasked: m.user.phoneMasked,
        idCardMasked: safeDecryptIdCardMasked(m.user.idCardEncrypted),
        departmentId: m.departmentId,
        departmentName: m.department?.deptName ?? null,
        positionId: m.positionId,
        positionName: m.position.roleName,
        isSuperManager: m.position.isSuperManager,
        cityId: m.store.cityId,
        cityName: m.store.city.cityName,
        storeId: m.storeId,
        storeName: m.store.storeName,
        groupId: m.groupId,
        groupName: m.group?.groupName ?? null,
        employmentStatus: m.employmentStatus,
        isDisabled: m.isDisabled,
        pendingAssign: m.pendingAssign,
        appLoginEnabled: m.appLoginEnabled,
        autoLockDays: m.autoLockDays,
        viewHousingDataMode: m.position.viewHousingDataMode,
        visibleScopeSummary: formatVisibleScopeSummary({
          isSuperManager: m.position.isSuperManager,
          dataRange: m.position.dataRange,
          visibleRangePolicy: vrDto,
          storeNameMap,
        }),
        visibleRangePolicy: vrDto,
        loginInfo: {
          lastLoginIp: m.lastLoginIp || m.user.lastLoginIp || '-',
          failedLoginAttempts: m.user.failedLoginAttempts,
          lastPcLoginAt: m.lastPcLoginAt ? m.lastPcLoginAt.toISOString() : m.user.lastLoginAt?.toISOString() || null,
          lastAppLoginAt: m.lastAppLoginAt ? m.lastAppLoginAt.toISOString() : null,
        },
      };
    });
  }

  async createEmployee(
    tenant: TenantContext,
    input: {
      realName: string;
      phone: string;
      idCardNumber?: string | null;
      departmentId?: string | null;
      infoCardNo?: string | null;
      positionId: string;
      storeId: string;
      groupId?: string | null;
      userNumber?: string;
      password?: string;
      appLoginEnabled: boolean;
      autoLockDays: number;
    },
    pendingAssign = false,
  ) {
    assertNoContactDisplayPlaceholder(input.phone, '联系电话');
    assertNoContactDisplayPlaceholder(input.realName, '员工姓名');
    assertNoContactDisplayPlaceholder(input.idCardNumber, '证件号码');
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
          passwordHash: hashPassword(input.password || 'DemoPass123!'),
          realName: input.realName.trim(),
          idCardEncrypted: input.idCardNumber?.trim() ? encryptPii(input.idCardNumber.trim()) : null,
          idCardHash: input.idCardNumber?.trim() ? hmacBlindIndex(input.idCardNumber.trim()) : null,
          status: 'ACTIVE',
        },
      });
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const dupMember = await tx.companyMember.findFirst({ where: { userId: user.id } });
      if (dupMember) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '该手机号对应的员工账号已在当前公司存在',
        );
      }

      const [pos, store] = await Promise.all([
        tx.positionRole.findFirst({ where: { id: input.positionId, deletedAt: null } }),
        tx.storeFront.findFirst({ where: { id: input.storeId, deletedAt: null } }),
      ]);
      if (!pos) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选职位不存在');
      if (!store) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选门店不存在');

      const userNumber =
        input.userNumber?.trim() || `EMP-${Date.now().toString(36).toUpperCase().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`;

      const member = await tx.companyMember.create({
        data: {
          companyId: tenant.companyId,
          userId: user.id,
          storeId: input.storeId,
          groupId: input.groupId ?? null,
          departmentId: input.departmentId ?? null,
          positionId: input.positionId,
          userNumber,
          infoCardNo: input.infoCardNo?.trim() || null,
          displayName: input.realName.trim(),
          employmentStatus: pendingAssign ? 'PROBATION' : 'ACTIVE',
          isDisabled: false,
          pendingAssign,
          appLoginEnabled: input.appLoginEnabled,
          autoLockDays: input.autoLockDays,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'CompanyMember',
        entityId: member.id,
        actionCode: pendingAssign ? 'MEMBER_QR_INVITE' : 'MEMBER_CREATE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: pendingAssign ? '扫码注册待分配' : '新增员工',
          targetLabel: member.displayName,
          summary: `员工 ${member.displayName} (${maskPhone(cleanPhone)}) 分配职位「${pos.roleName}」、门店「${store.storeName}」`,
        },
      });

      return member;
    });
  }

  async updateEmployee(
    tenant: TenantContext,
    memberId: string,
    input: {
      realName?: string;
      phone?: string;
      idCardNumber?: string | null;
      departmentId?: string | null;
      infoCardNo?: string | null;
      positionId?: string;
      storeId?: string;
      groupId?: string | null;
      appLoginEnabled?: boolean;
      autoLockDays?: number;
      pendingAssign?: boolean;
    },
  ) {
    const cleanPhone = input.phone == null ? undefined : normalizeContactStorageValue(input.phone);
    const updatedMember = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.companyMember.findFirst({
        where: { id: memberId },
        include: { position: true },
      });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '员工信息不存在');
      }
      if (existing.position.isSuperManager && input.positionId && input.positionId !== existing.positionId) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '内置超管员工职位禁止变更为其他角色');
      }
      // 保留 origin/main 的编辑拒绝规则：原串含不可见字符时直接 400；通过后落库统一用规范化值。
      assertWritablePhone(input.phone, cleanPhone);
      assertNoMaskedValue(input.phone, '联系电话');
      assertNoContactDisplayPlaceholder(input.idCardNumber, '证件号码');
      assertWritableContactName(input.realName, '员工姓名');

      const next = await tx.companyMember.update({
        where: { id: memberId },
        data: {
          ...(input.realName !== undefined ? { displayName: input.realName.trim() } : {}),
          ...(input.departmentId !== undefined ? { departmentId: input.departmentId } : {}),
          ...(input.infoCardNo !== undefined ? { infoCardNo: input.infoCardNo?.trim() || null } : {}),
          ...(input.positionId !== undefined ? { positionId: input.positionId } : {}),
          ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
          ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
          ...(input.appLoginEnabled !== undefined ? { appLoginEnabled: input.appLoginEnabled } : {}),
          ...(input.autoLockDays !== undefined ? { autoLockDays: input.autoLockDays } : {}),
          ...(input.pendingAssign !== undefined ? { pendingAssign: input.pendingAssign } : {}),
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'CompanyMember',
        entityId: memberId,
        actionCode: 'MEMBER_UPDATE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '编辑员工信息',
          targetLabel: next.displayName,
          summary: `更新员工「${next.displayName}」基本资料与归属配置`,
        },
      });

      return next;
    });

    if (input.realName || cleanPhone || input.idCardNumber) {
      const userUpdateData: Prisma.UserAccountUpdateInput = {};
      if (input.realName) userUpdateData.realName = input.realName.trim();
      if (cleanPhone) {
        const nextHash = hmacBlindIndex(cleanPhone);
        const owner = await this.prisma.runtime.userAccount.findUnique({ where: { phoneHash: nextHash } });
        if (!owner || owner.id === updatedMember.userId) {
          userUpdateData.phoneEncrypted = encryptPii(cleanPhone);
          userUpdateData.phoneHash = nextHash;
          userUpdateData.phoneMasked = maskPhone(cleanPhone);
        }
      }
      if (input.idCardNumber && input.idCardNumber.trim()) {
        userUpdateData.idCardEncrypted = encryptPii(input.idCardNumber.trim());
        userUpdateData.idCardHash = hmacBlindIndex(input.idCardNumber.trim());
      }
      if (Object.keys(userUpdateData).length > 0) {
        await this.prisma.runtime.userAccount.update({
          where: { id: updatedMember.userId },
          data: userUpdateData,
        });
      }
    }

    return this.getEmployeeDetail(tenant.companyId, memberId);
  }

  async toggleEmployeeStatus(tenant: TenantContext, memberId: string, isDisabled: boolean) {
    const res = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const target = await tx.companyMember.findFirst({
        where: { id: memberId },
        include: { position: { select: { isSuperManager: true } } },
      });
      if (!target) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '员工信息不存在');
      }
      if (isDisabled && (target.id === tenant.memberId || target.position.isSuperManager)) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          '不能停用当前登录操作人或企业内置超级管理员',
        );
      }

      const updated = await tx.companyMember.update({
        where: { id: memberId },
        data: { isDisabled },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'CompanyMember',
        entityId: memberId,
        actionCode: isDisabled ? 'MEMBER_DISABLE' : 'MEMBER_ENABLE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: isDisabled ? '关闭员工账号' : '启用员工账号',
          targetLabel: updated.displayName,
          summary: `${isDisabled ? '停用并强制下线' : '重新启用'}员工「${updated.displayName}」`,
        },
      });

      return updated;
    });

    if (isDisabled) {
      await this.prisma.runtime.refreshSession.updateMany({
        where: { userId: res.userId, currentCompanyId: tenant.companyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    return { id: res.id, isDisabled: res.isDisabled };
  }

  async resetEmployeePassword(tenant: TenantContext, memberId: string, newPassword: string) {
    const member = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const target = await tx.companyMember.findFirst({ where: { id: memberId } });
      if (!target) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '员工信息不存在');
      }
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'CompanyMember',
        entityId: memberId,
        actionCode: 'MEMBER_RESET_PASSWORD',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '修改员工密码',
          targetLabel: target.displayName,
          summary: `重置员工「${target.displayName}」登录密码并撤销现有会话`,
        },
      });
      return target;
    });

    await this.prisma.runtime.userAccount.update({
      where: { id: member.userId },
      data: { passwordHash: hashPassword(newPassword), failedLoginAttempts: 0 },
    });

    await this.prisma.runtime.refreshSession.updateMany({
      where: { userId: member.userId, currentCompanyId: tenant.companyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return { reset: true, memberId };
  }

  async deleteEmployee(tenant: TenantContext, memberId: string) {
    const target = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const m = await tx.companyMember.findFirst({
        where: { id: memberId },
        include: { position: { select: { isSuperManager: true } } },
      });
      if (!m) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '员工信息不存在');
      }
      if (m.id === tenant.memberId || m.position.isSuperManager) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '不可删除本人或系统超级管理员账号');
      }

      await tx.companyMember.update({
        where: { id: memberId },
        data: { employmentStatus: 'RESIGNED', isDisabled: true, leaveDate: new Date() },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'CompanyMember',
        entityId: memberId,
        actionCode: 'MEMBER_DELETE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '删除员工',
          targetLabel: m.displayName,
          summary: `删除员工「${m.displayName}」（工号 ${m.userNumber}）`,
        },
      });

      return m;
    });

    await this.prisma.runtime.refreshSession.updateMany({
      where: { userId: target.userId, currentCompanyId: tenant.companyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return { deleted: true, memberId };
  }

  async batchCloseEmployees(tenant: TenantContext, memberIds: string[]) {
    const result = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const targets = await tx.companyMember.findMany({
        where: { id: { in: memberIds }, employmentStatus: { not: 'RESIGNED' } },
        include: { position: { select: { isSuperManager: true } } },
      });
      const closable = targets.filter((t) => t.id !== tenant.memberId && !t.position.isSuperManager);
      if (closable.length === 0) {
        return { closedCount: 0, userIds: [] as string[] };
      }

      await tx.companyMember.updateMany({
        where: { id: { in: closable.map((c) => c.id) } },
        data: { isDisabled: true },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'CompanyMember',
        entityId: closable[0]!.id,
        actionCode: 'MEMBER_BATCH_CLOSE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '批量关闭员工',
          targetLabel: `${closable.length} 名员工`,
          summary: `批量关闭账号：${closable.map((c) => c.displayName).slice(0, 6).join('、')}`,
        },
      });

      return { closedCount: closable.length, userIds: closable.map((c) => c.userId) };
    });

    if (result.userIds.length > 0) {
      await this.prisma.runtime.refreshSession.updateMany({
        where: { userId: { in: result.userIds }, currentCompanyId: tenant.companyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    return { closedCount: result.closedCount };
  }

  async batchAssignEmployees(
    tenant: TenantContext,
    input: { memberIds: string[]; departmentId?: string | null; positionId?: string; storeId?: string; groupId?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const updateData: Prisma.CompanyMemberUncheckedUpdateManyInput = {
        pendingAssign: false,
        employmentStatus: 'ACTIVE',
      };
      if (input.departmentId !== undefined) updateData.departmentId = input.departmentId;
      if (input.positionId !== undefined) updateData.positionId = input.positionId;
      if (input.storeId !== undefined) updateData.storeId = input.storeId;
      if (input.groupId !== undefined) updateData.groupId = input.groupId;

      const updated = await tx.companyMember.updateMany({
        where: { id: { in: input.memberIds }, employmentStatus: { not: 'RESIGNED' } },
        data: updateData,
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'CompanyMember',
        entityId: input.memberIds[0]!,
        actionCode: 'MEMBER_BATCH_ASSIGN',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '批量分配部门/职位',
          targetLabel: `${updated.count} 名待分配员工`,
          summary: `完成 ${updated.count} 名员工的部门/职位分配并转入在职列表`,
        },
      });

      return { assignedCount: updated.count };
    });
  }

  async exportEmployeesXlsx(companyId: string, query: { status?: 'ACTIVE' | 'DISABLED' | 'UNASSIGNED' | 'ALL'; keyword?: string; departmentId?: string; storeId?: string; positionId?: string }) {
    const data = await this.listEmployees(companyId, {
      ...query,
      page: 1,
      pageSize: 500,
    });

    const rows = data.items.map((item, idx) => ({
      序号: idx + 1,
      员工姓名: item.displayName,
      工号: item.userNumber,
      手机号: item.phoneMasked,
      身份证号: item.idCardMasked || '-',
      信息卡号: item.infoCardNo || '-',
      所属部门: item.departmentName || '待分配',
      职位: item.positionName,
      工作城市门店: `${item.cityName}/${item.storeName}${item.groupName ? `/${item.groupName}` : ''}`,
      可看房源范围: item.visibleScopeSummary,
      账号状态: item.isDisabled ? '已关闭' : item.pendingAssign ? '待分配' : '正常',
      APP登录: item.appLoginEnabled ? '开启' : '关闭',
      未登录自动锁定天数: item.autoLockDays === 0 ? '不限制' : `${item.autoLockDays}天`,
    }));

    const ws = XLSX.utils.json_to_sheet(
      rows.length > 0
        ? rows
        : [
            {
              序号: '',
              员工姓名: '',
              工号: '',
              手机号: '',
              身份证号: '',
              信息卡号: '',
              所属部门: '',
              职位: '',
              工作城市门店: '',
              可看房源范围: '',
              账号状态: '',
              APP登录: '',
              未登录自动锁定天数: '',
            },
          ],
    );
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '员工授权名单');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  async batchImportEmployees(
    tenant: TenantContext,
    rows: Array<{
      realName: string;
      phone: string;
      idCardNumber?: string | null;
      departmentName?: string;
      positionName?: string;
      storeName?: string;
      infoCardNo?: string | null;
      appLoginEnabled?: boolean;
    }>,
  ) {
    const contextLookups = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const [depts, positions, stores] = await Promise.all([
        tx.orgDepartment.findMany({ where: { deletedAt: null } }),
        tx.positionRole.findMany({ where: { deletedAt: null, isSuperManager: false } }),
        tx.storeFront.findMany({ where: { deletedAt: null } }),
      ]);
      return { depts, positions, stores };
    });

    const fallbackStore = contextLookups.stores[0];
    const fallbackPos = contextLookups.positions[0];
    if (!fallbackStore || !fallbackPos) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '请先至少配置 1 个门店和 1 个非超管职位后再导入员工',
      );
    }

    let importedCount = 0;
    const errors: Array<{ rowIndex: number; realName: string; reason: string }> = [];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      try {
        const matchedDept = r.departmentName
          ? contextLookups.depts.find((d) => d.deptName === r.departmentName?.trim())
          : undefined;
        const matchedPos = r.positionName
          ? contextLookups.positions.find((p) => p.roleName === r.positionName?.trim())
          : undefined;
        const matchedStore = r.storeName
          ? contextLookups.stores.find((s) => s.storeName === r.storeName?.trim())
          : undefined;

        await this.createEmployee(tenant, {
          realName: r.realName,
          phone: r.phone,
          idCardNumber: r.idCardNumber ?? null,
          departmentId: matchedDept?.id ?? null,
          infoCardNo: r.infoCardNo ?? null,
          positionId: matchedPos?.id ?? fallbackPos.id,
          storeId: matchedStore?.id ?? fallbackStore.id,
          appLoginEnabled: r.appLoginEnabled ?? true,
          autoLockDays: 0,
        });
        importedCount++;
      } catch (err) {
        errors.push({
          rowIndex: i + 1,
          realName: r.realName,
          reason: err instanceof Error ? err.message : '导入失败',
        });
      }
    }

    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'CompanyMember',
        entityId: tenant.memberId,
        actionCode: 'MEMBER_BATCH_IMPORT',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '批量导入员工',
          targetLabel: `共 ${rows.length} 条`,
          summary: `成功导入 ${importedCount} 名员工，失败 ${errors.length} 条`,
        },
      });
    });

    return { importedCount, failedCount: errors.length, errors };
  }

  async getInviteQrInfo(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const [company, defaultStore, defaultPos] = await Promise.all([
        tx.company.findUnique({ where: { id: tenant.companyId }, select: { companyName: true, companyCode: true } }),
        tx.storeFront.findFirst({ where: { deletedAt: null }, orderBy: { sortOrder: 'asc' }, select: { id: true, storeName: true } }),
        tx.positionRole.findFirst({
          where: { deletedAt: null, isSuperManager: false },
          orderBy: { createdAt: 'asc' },
          select: { id: true, roleName: true },
        }),
      ]);

      const inviteToken = Buffer.from(`${tenant.companyId}:${company?.companyCode || 'DEMO'}`).toString('base64url');
      return {
        companyName: company?.companyName || '明擎示例公寓',
        companyCode: company?.companyCode || 'DEMO',
        inviteToken,
        inviteUrl: `https://rental.mengine.local/join?token=${inviteToken}`,
        defaultStoreId: defaultStore?.id ?? tenant.storeId,
        defaultStoreName: defaultStore?.storeName ?? '',
        defaultPositionId: defaultPos?.id ?? null,
        defaultPositionName: defaultPos?.roleName ?? '待定职位',
      };
    });
  }

  async registerViaInvite(
    tenant: TenantContext,
    input: { realName: string; phone: string; idCardNumber?: string | null; storeId?: string; positionId?: string; password?: string },
  ) {
    const info = await this.getInviteQrInfo(tenant);
    const fallbackPositionId =
      input.positionId ||
      info.defaultPositionId ||
      (await this.prisma.withTenant(tenant.companyId, async (tx) => {
        const anyRole = await tx.positionRole.findFirst({ where: { deletedAt: null } });
        return anyRole?.id;
      }));

    if (!fallbackPositionId) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '未找到可用职位');
    }

    return this.createEmployee(
      tenant,
      {
        realName: input.realName,
        phone: input.phone,
        idCardNumber: input.idCardNumber ?? null,
        departmentId: null,
        positionId: fallbackPositionId,
        storeId: input.storeId || info.defaultStoreId,
        password: input.password || 'DemoPass123!',
        appLoginEnabled: true,
        autoLockDays: 0,
      },
      true,
    );
  }

  // ==========================================================================
  // 3. POSITIONS ADVANCED ACTIONS (TEMPLATES / COPY / MERGE / LOOKUP / SCOPE / DELETE)
  // ==========================================================================

  getPositionTemplates() {
    return QFT_ROLE_TEMPLATES.map((t) => ({
      ...t,
      corePermissions:
        t.corePreset === 'MANAGER'
          ? buildDefaultPositionCorePermissions(true)
          : t.corePreset === 'FINANCE'
            ? buildDefaultPositionCorePermissions(true)
            : buildDefaultPositionCorePermissions(false),
    }));
  }

  async copyPosition(
    tenant: TenantContext,
    sourceId: string,
    input: { roleName: string; roleCode?: string; description?: string | null },
  ) {
    const source = await this.iamService.getPositionDetail(tenant.companyId, sourceId);
    const nextCode =
      input.roleCode?.trim() ||
      `COPY_${Date.now().toString(36).toUpperCase().slice(-6)}`;

    const created = await this.iamService.upsertPosition(tenant, null, {
      roleCode: nextCode,
      roleName: input.roleName.trim(),
      description: input.description !== undefined ? input.description : source.description,
      dataRange: source.dataRange,
      viewHousingDataMode: (source.viewHousingDataMode as 1 | 2 | 3) || 1,
      authCodes: source.isSuperManager ? ALL_QFT_ACTION_CODES : source.authCodes,
      fieldMaskingConfig: source.fieldMaskingConfig,
      corePermissions: source.corePermissions,
      visibleRangePolicy: source.visibleRangePolicy || {
        viewRefineDataMode: 1,
        canSeeStoreGroupIds: [],
        canSeeOtherDepositStatus: false,
        canSeeOtherTreatCheckOut: false,
        canSeeOtherTreatBarter: false,
        canSeeOtherTreatSublease: false,
        canSeeRoomIsFreeze: false,
        otherStoreGroupIds: [],
        otherStoreNotRented: false,
        otherStoreOneselfDepositStatus: false,
        otherStoreOneselfAlreadyRented: false,
        otherStoreOneselfAlreadyRecv: false,
        otherStoreOtherTreatCheckOut: false,
        otherStoreOtherTreatBarter: false,
        otherStoreOtherTreatSublease: false,
        otherStoreRoomIsFreeze: false,
      },
    });

    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PositionRole',
        entityId: created.id,
        actionCode: 'POSITION_COPY',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '复制职位',
          targetLabel: created.roleName,
          summary: `从「${source.roleName}」复制生成职位「${created.roleName}」`,
        },
      });
    });

    return created;
  }

  async batchTransferPositionMembers(
    tenant: TenantContext,
    sourcePositionId: string,
    input: { targetPositionId: string; memberIds?: string[] },
  ) {
    if (sourcePositionId === input.targetPositionId) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '目标职位不能与原职位相同');
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const [source, target] = await Promise.all([
        tx.positionRole.findFirst({ where: { id: sourcePositionId, deletedAt: null } }),
        tx.positionRole.findFirst({ where: { id: input.targetPositionId, deletedAt: null } }),
      ]);
      if (!source || !target) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '原职位或目标职位不存在');
      }
      if (source.isSuperManager) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '内置管理员职位不允许批量迁出成员');
      }

      const moved = await tx.companyMember.updateMany({
        where: {
          positionId: sourcePositionId,
          employmentStatus: { not: 'RESIGNED' },
          ...(input.memberIds && input.memberIds.length > 0 ? { id: { in: input.memberIds } } : {}),
        },
        data: { positionId: target.id },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PositionRole',
        entityId: target.id,
        actionCode: 'POSITION_BATCH_TRANSFER',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '职位批量转移员工',
          targetLabel: `${source.roleName} → ${target.roleName}`,
          summary: `将「${source.roleName}」下 ${moved.count} 名员工转移至「${target.roleName}」`,
        },
      });

      return { movedCount: moved.count, targetPositionName: target.roleName };
    });
  }

  async getMergeCandidateGroups(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const roles = await tx.positionRole.findMany({
        where: { deletedAt: null, isSuperManager: false },
        include: {
          permissions: { select: { authCode: true } },
          members: {
            where: { employmentStatus: { not: 'RESIGNED' } },
            select: { id: true, isDisabled: true },
          },
        },
        orderBy: { createdAt: 'asc' },
      });

      const buckets = new Map<string, typeof roles>();
      for (const r of roles) {
        const sig = r.permissions.map((p) => p.authCode).sort().join('|');
        const list = buckets.get(sig) || [];
        list.push(r);
        buckets.set(sig, list);
      }

      const groups = [];
      let index = 1;
      for (const [sig, groupRoles] of buckets.entries()) {
        if (groupRoles.length < 2) continue;
        groups.push({
          groupIndex: index++,
          permissionSignature: sig,
          authCodeCount: groupRoles[0]!.permissions.length,
          positions: groupRoles.map((r) => ({
            id: r.id,
            roleCode: r.roleCode,
            roleName: r.roleName,
            activeMemberCount: r.members.filter((m) => !m.isDisabled).length,
            disabledMemberCount: r.members.filter((m) => m.isDisabled).length,
          })),
        });
      }
      return groups;
    });
  }

  async mergePositions(
    tenant: TenantContext,
    input: { sourcePositionIds: string[]; targetPositionId: string },
  ) {
    const cleanSources = Array.from(new Set(input.sourcePositionIds.filter((id) => id !== input.targetPositionId)));
    if (cleanSources.length === 0) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '请至少选择一个需合并的源职位');
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const roles = await tx.positionRole.findMany({
        where: { id: { in: [input.targetPositionId, ...cleanSources] }, deletedAt: null },
        include: { permissions: { select: { authCode: true } } },
      });
      const target = roles.find((r) => r.id === input.targetPositionId);
      if (!target) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标保留职位不存在');
      }
      if (target.isSuperManager) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '内置管理员职位不可作为普通合并目标');
      }

      const targetSig = target.permissions.map((p) => p.authCode).sort().join('|');
      const sources = cleanSources.map((id) => roles.find((r) => r.id === id)).filter((v): v is NonNullable<typeof v> => Boolean(v));
      if (sources.length !== cleanSources.length) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '部分待合并职位不存在或已删除');
      }

      for (const s of sources) {
        if (s.isSuperManager) {
          throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '内置管理员职位不可被合并删除');
        }
        const sSig = s.permissions.map((p) => p.authCode).sort().join('|');
        if (sSig !== targetSig) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            `职位「${s.roleName}」的功能权限与「${target.roleName}」不一致，仅功能权限完全相同的职位可合并`,
          );
        }
      }

      const moved = await tx.companyMember.updateMany({
        where: { positionId: { in: cleanSources } },
        data: { positionId: target.id },
      });

      await tx.positionRole.updateMany({
        where: { id: { in: cleanSources } },
        data: { deletedAt: new Date() },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PositionRole',
        entityId: target.id,
        actionCode: 'POSITION_MERGE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '合并职位',
          targetLabel: target.roleName,
          summary: `将「${sources.map((s) => s.roleName).join('、')}」合并入「${target.roleName}」（迁入 ${moved.count} 名员工）`,
        },
      });

      return { mergedCount: sources.length, movedMemberCount: moved.count, targetPositionName: target.roleName };
    });
  }

  async batchPropagateScope(tenant: TenantContext, sourcePositionId: string, targetPositionIds: string[]) {
    const targets = Array.from(new Set(targetPositionIds.filter((id) => id !== sourcePositionId)));
    if (targets.length === 0) {
      return { updatedCount: 0 };
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const source = await tx.positionRole.findFirst({
        where: { id: sourcePositionId, deletedAt: null },
        include: { visibleRangePolicy: true },
      });
      if (!source || !source.visibleRangePolicy) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '源职位或可见范围配置不存在');
      }

      const targetRoles = await tx.positionRole.findMany({
        where: { id: { in: targets }, deletedAt: null, isSuperManager: false },
      });

      const sv = source.visibleRangePolicy;
      const vrPatch = {
        viewRefineDataMode: sv.viewRefineDataMode,
        primaryScopeMode: sv.primaryScopeMode,
        canSeeCityIds: sv.canSeeCityIds as Prisma.InputJsonValue,
        canSeeStoreIds: sv.canSeeStoreIds as Prisma.InputJsonValue,
        canSeeStoreGroupIds: sv.canSeeStoreGroupIds as Prisma.InputJsonValue,
        canSeeOtherDepositStatus: sv.canSeeOtherDepositStatus,
        canSeeOtherTreatCheckOut: sv.canSeeOtherTreatCheckOut,
        canSeeOtherTreatBarter: sv.canSeeOtherTreatBarter,
        canSeeOtherTreatSublease: sv.canSeeOtherTreatSublease,
        canSeeRoomIsFreeze: sv.canSeeRoomIsFreeze,
        otherStoreCityIds: sv.otherStoreCityIds as Prisma.InputJsonValue,
        otherStoreIds: sv.otherStoreIds as Prisma.InputJsonValue,
        otherStoreGroupIds: sv.otherStoreGroupIds as Prisma.InputJsonValue,
        otherStoreNotRented: sv.otherStoreNotRented,
        otherStoreOneselfDepositStatus: sv.otherStoreOneselfDepositStatus,
        otherStoreOneselfAlreadyRented: sv.otherStoreOneselfAlreadyRented,
        otherStoreOneselfAlreadyRecv: sv.otherStoreOneselfAlreadyRecv,
        otherStoreOtherTreatCheckOut: sv.otherStoreOtherTreatCheckOut,
        otherStoreOtherTreatBarter: sv.otherStoreOtherTreatBarter,
        otherStoreOtherTreatSublease: sv.otherStoreOtherTreatSublease,
        otherStoreRoomIsFreeze: sv.otherStoreRoomIsFreeze,
      };

      for (const tr of targetRoles) {
        await tx.positionRole.update({
          where: { id: tr.id },
          data: {
            dataRange: source.dataRange,
            viewHousingDataMode: source.viewHousingDataMode,
            updatedByName: tenant.displayName,
          },
        });
        await tx.visibleRangePolicy.upsert({
          where: { positionId: tr.id },
          create: { companyId: tenant.companyId, positionId: tr.id, ...vrPatch },
          update: vrPatch,
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PositionRole',
        entityId: source.id,
        actionCode: 'POSITION_BATCH_SCOPE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '批量授权数据范围',
          targetLabel: `${targetRoles.length} 个职位`,
          summary: `将「${source.roleName}」的可看房源范围与数据模式同步至：${targetRoles.map((t) => t.roleName).join('、')}`,
        },
      });

      return { updatedCount: targetRoles.length };
    });
  }

  async lookupPermissionHolders(companyId: string, authCode: string) {
    let permissionLabel = authCode;
    for (const m of QFT_PERMISSION_MODULES) {
      for (const sm of m.subModules) {
        const hit = sm.actions.find((a) => a.authCode === authCode);
        if (hit) {
          permissionLabel = `${m.moduleName} / ${sm.subModuleName} / ${hit.name}`;
          break;
        }
      }
    }

    return this.prisma.withTenant(companyId, async (tx) => {
      const roles = await tx.positionRole.findMany({
        where: {
          deletedAt: null,
          OR: [
            { isSuperManager: true },
            { permissions: { some: { authCode } } },
          ],
        },
        include: {
          members: {
            where: { employmentStatus: { not: 'RESIGNED' } },
            include: {
              department: { select: { deptName: true } },
              store: { select: { storeName: true } },
              user: { select: { phoneMasked: true } },
            },
          },
        },
        orderBy: [{ isSuperManager: 'desc' }, { createdAt: 'asc' }],
      });

      const employees: Array<{
        id: string;
        displayName: string;
        phoneMasked: string;
        positionName: string;
        departmentName: string | null;
        storeName: string;
        isDisabled: boolean;
      }> = [];

      for (const r of roles) {
        for (const m of r.members) {
          employees.push({
            id: m.id,
            displayName: m.displayName,
            phoneMasked: m.user.phoneMasked,
            positionName: r.roleName,
            departmentName: m.department?.deptName ?? null,
            storeName: m.store.storeName,
            isDisabled: m.isDisabled,
          });
        }
      }

      return {
        authCode,
        permissionLabel,
        positions: roles.map((r) => ({
          id: r.id,
          roleName: r.roleName,
          isSuperManager: r.isSuperManager,
          memberCount: r.members.length,
        })),
        employees,
      };
    });
  }

  async deletePosition(tenant: TenantContext, positionId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const role = await tx.positionRole.findFirst({ where: { id: positionId, deletedAt: null } });
      if (!role) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '职位不存在');
      }
      if (role.isSuperManager) {
        throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '内置管理员职位不允许删除');
      }

      const activeOrDisabledCount = await tx.companyMember.count({
        where: { positionId, employmentStatus: { not: 'RESIGNED' } },
      });
      if (activeOrDisabledCount > 0) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `该职位下仍有 ${activeOrDisabledCount} 名员工，请先批量转移后再删除`,
        );
      }

      await tx.positionRole.update({
        where: { id: positionId },
        data: { deletedAt: new Date() },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PositionRole',
        entityId: positionId,
        actionCode: 'POSITION_DELETE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '删除职位',
          targetLabel: role.roleName,
          summary: `删除空职位「${role.roleName}」`,
        },
      });

      return { deleted: true, id: positionId };
    });
  }

  // ==========================================================================
  // 4. GLOBAL MODALS (核心字段设置 / 人脸识别设置 / 5-TAB 操作日志)
  // ==========================================================================

  async getCoreFieldConfig(companyId: string): Promise<CoreField3BizMatrix> {
    return this.prisma.withTenant(companyId, async (tx) => {
      const row = await tx.businessRuleConfig.findFirst({
        where: {
          scopeType: 'COMPANY',
          scopeId: companyId,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
        },
      });
      return row
        ? normalizeCoreField3BizMatrix(row.rulePayload, 'COMPANY_DEFAULT')
        : buildDefaultCompanyCoreFieldConfig();
    });
  }

  async updateCoreFieldConfig(tenant: TenantContext, payload: CoreField3BizMatrix) {
    const normalized = normalizeCoreField3BizMatrix(payload, 'COMPANY_DEFAULT');

    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          },
        },
        create: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
          rulePayload: normalized as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
        update: {
          rulePayload: normalized as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
      });

      // Re-sync flat fieldMaskingConfig for non-super roles using corePermissions when configured
      const roles = await tx.positionRole.findMany({
        where: { deletedAt: null, isSuperManager: false },
      });
      for (const r of roles) {
        const hasCoreMatrix =
          r.corePermissions &&
          typeof r.corePermissions === 'object' &&
          'WHOLE' in (r.corePermissions as Record<string, unknown>);
        if (hasCoreMatrix) {
          const core = normalizeCoreField3BizMatrix(r.corePermissions, 'ALL_FALSE');
          const synced = syncLegacyFieldMaskingFromCore(core, normalized);
          await tx.positionRole.update({
            where: { id: r.id },
            data: { fieldMaskingConfig: synced as Prisma.InputJsonValue },
          });
        }
      }

      const wholeProtectedLandlord = Object.values(normalized.WHOLE.landlordFields).filter(Boolean).length;
      const wholeProtectedTenant = Object.values(normalized.WHOLE.tenantFields).filter(Boolean).length;

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'RbacCoreFieldConfig',
        entityId: tenant.companyId,
        actionCode: 'CORE_FIELDS_COMPANY_UPDATE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '修改核心字段设置',
          targetLabel: '公司级核心信息保护规则',
          summary: `整租受控：房东 ${wholeProtectedLandlord} 项 / 租客 ${wholeProtectedTenant} 项（同步更新职位脱敏基线）`,
        },
      });
    });

    return normalized;
  }

  async getFaceVerifyConfig(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const row = await tx.businessRuleConfig.findFirst({
        where: {
          scopeType: 'COMPANY',
          scopeId: companyId,
          ruleDomain: 'REALNAME_VERIFY',
          ruleKey: 'RBAC_FACE_VERIFY_CONFIG',
        },
      });
      if (!row || !row.rulePayload || typeof row.rulePayload !== 'object') {
        return { enabled: false, mode: 'PERMANENT' as const, expiresAt: null as string | null, updatedAt: null as string | null };
      }
      const p = row.rulePayload as { enabled?: boolean; mode?: 'TEMP_1H' | 'PERMANENT'; expiresAt?: string | null };
      const isExpired = Boolean(p.expiresAt && new Date(p.expiresAt).getTime() < Date.now());
      return {
        enabled: isExpired ? false : Boolean(p.enabled),
        mode: (p.mode === 'TEMP_1H' ? 'TEMP_1H' : 'PERMANENT') as 'TEMP_1H' | 'PERMANENT',
        expiresAt: isExpired ? null : (p.expiresAt ?? null),
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }

  async updateFaceVerifyConfig(
    tenant: TenantContext,
    input: { enabled: boolean; mode: 'TEMP_1H' | 'PERMANENT' },
  ) {
    const expiresAt =
      input.enabled && input.mode === 'TEMP_1H'
        ? new Date(Date.now() + 3600_000).toISOString()
        : null;
    const payload = {
      enabled: input.enabled,
      mode: input.mode,
      expiresAt,
    };

    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'REALNAME_VERIFY',
            ruleKey: 'RBAC_FACE_VERIFY_CONFIG',
          },
        },
        create: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'REALNAME_VERIFY',
          ruleKey: 'RBAC_FACE_VERIFY_CONFIG',
          rulePayload: payload as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
        update: {
          rulePayload: payload as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'RbacCoreFieldConfig',
        entityId: tenant.companyId,
        actionCode: 'FACE_VERIFY_CONFIG_UPDATE',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          operatorName: tenant.displayName,
          actionLabel: '修改人脸识别设置',
          targetLabel: '新员工录入实名活体验证',
          summary: input.enabled
            ? `已启用（${input.mode === 'TEMP_1H' ? '临时生效1小时' : '长期生效'}）`
            : '已关闭人脸识别验证',
        },
      });
    });

    return {
      ...payload,
      updatedAt: new Date().toISOString(),
    };
  }

  async listAuditLogs(
    companyId: string,
    query: {
      tab?: RbacAuditTab;
      startDate?: string;
      endDate?: string;
      operator?: string;
      actionType?: string;
      target?: string;
      page?: number;
      pageSize?: number;
    },
  ) {
    const entityType = AUDIT_TAB_ENTITY_MAP[query.tab || 'DEPARTMENT'] || 'OrgDepartment';
    const page = Math.max(1, query.page || 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize || 20));

    return this.prisma.withTenant(companyId, async (tx) => {
      const where: Prisma.FinancialAuditLogWhereInput = {
        entityType,
      };
      if (query.actionType?.trim()) {
        where.actionCode = query.actionType.trim();
      }
      if (query.startDate || query.endDate) {
        where.createdAt = {
          ...(query.startDate ? { gte: new Date(`${query.startDate}T00:00:00Z`) } : {}),
          ...(query.endDate ? { lte: new Date(`${query.endDate}T23:59:59Z`) } : {}),
        };
      }

      const [rows, members] = await Promise.all([
        tx.financialAuditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: 400,
        }),
        tx.companyMember.findMany({ select: { id: true, displayName: true } }),
      ]);
      const memberNameMap = new Map(members.map((m) => [m.id, m.displayName]));

      const formatted = rows
        .map((r) => {
          const state = (r.afterState && typeof r.afterState === 'object' ? r.afterState : {}) as {
            operatorName?: string;
            actionLabel?: string;
            targetLabel?: string;
            summary?: string;
          };
          const operatorName =
            state.operatorName || (r.actorMemberId ? memberNameMap.get(r.actorMemberId) : null) || '系统';
          const actionLabel = state.actionLabel || r.actionCode;
          const targetLabel = state.targetLabel || r.entityId;
          const detailSummary = state.summary || JSON.stringify(r.afterState || {});
          return {
            id: r.id,
            operatorName,
            operatedAt: r.createdAt.toISOString(),
            actionCode: r.actionCode,
            actionLabel,
            targetLabel,
            detailSummary,
          };
        })
        .filter((item) => {
          if (query.operator?.trim() && !item.operatorName.includes(query.operator.trim())) return false;
          if (query.target?.trim() && !item.targetLabel.includes(query.target.trim())) return false;
          return true;
        });

      const total = formatted.length;
      const sliced = formatted.slice((page - 1) * pageSize, page * pageSize);

      return { items: sliced, total, page, pageSize };
    });
  }
}

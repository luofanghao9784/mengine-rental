import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ERROR_CODES, normalizeContactStorageValue } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import {
  encryptPii,
  hmacBlindIndex,
  maskBankAccount,
  maskPhone,
  toDecimal,
  toMoneyStr,
} from '@mengine/domain-rules';
import {
  assertHousingOperationalInScope,
  assertRoomOperationalInScope,
  assertStoreIdInTenantScope,
  buildPrimaryHousingOperationalScopeWhere,
  buildPrimaryRoomOperationalScopeWhere,
  isUnrestrictedScope,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { buildQftExcelBuffer } from '../../common/excel.util';
import { DomainHttpException } from '../../common/http-envelope';
import { assertNoContactDisplayPlaceholder, assertWritableContactName, assertWritablePhone } from '../../common/zod-validation.pipe';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import { defaultWorkStoreId, workStoreWhere } from '../../common/work-context';
import type { TenantContext } from '../../common/tenant.context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';

type DecorateStatus = 'DECORATED' | 'NO_DECORATION_PENDING' | 'NO_DECORATION_UNNEEDED';
type DecorateAuditStage = 'SUBMIT' | 'AUDIT' | 'RECHECK' | 'LEDGER_POST';
type SupplierType = 'REPAIR' | 'CLEANING' | 'DECORATION' | 'OTHER';
type AssetStatus = 'IN_USE' | 'IDLE' | 'DAMAGED' | 'SCRAPPED';
type GoodsOperationType = 'ADD_ITEM' | 'REMOVE_ITEM' | 'REPLACE_ITEM';
type GoodsOrderStatus = 'PENDING' | 'COMPLETED' | 'CANCELLED';

const CHANNEL_SOURCE_LABELS: Record<string, string> = {
  NEW_PURCHASE: '全新购买',
  COMPANY_WAREHOUSE: '公司库房',
  MOVE_FROM_OTHER_ROOM: '其他房间搬入',
  RETURN_TO_WAREHOUSE: '退回库房',
  SCRAP_DISPOSAL: '报废清理',
  全新购买: '全新购买',
  公司库房: '公司库房',
  其他房间搬入: '其他房间搬入',
  退回库房: '退回库房',
  报废清理: '报废清理',
};

function shortSuffix(id: string): string {
  return `#del#${id.slice(0, 6)}`;
}

function withDelSuffix(code: string, id: string, maxLen = 48): string {
  const suffix = shortSuffix(id);
  return `${code.slice(0, maxLen - suffix.length)}${suffix}`;
}

@Injectable()
export class LeasingSubmenusService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private async buildOperationalEntityScopeWhere(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    extraSelfField?: 'creatorMemberId' | 'handlerMemberId',
  ): Promise<Record<string, unknown>> {
    const store = workStoreWhere(tenant);
    if (isUnrestrictedScope(tenant)) return store;
    if (tenant.dataRange === 'SELF') {
      const [rooms, housings] = await Promise.all([
        tx.room.findMany({
          where: { AND: [buildPrimaryRoomOperationalScopeWhere(tenant), { deletedAt: null }] },
          select: { id: true },
        }),
        tx.housing.findMany({
          where: { AND: [buildPrimaryHousingOperationalScopeWhere(tenant), { deletedAt: null }] },
          select: { id: true },
        }),
      ]);
      const orClauses: Record<string, unknown>[] = [];
      if (rooms.length > 0) orClauses.push({ roomId: { in: rooms.map((r) => r.id) } });
      if (housings.length > 0) orClauses.push({ housingId: { in: housings.map((h) => h.id) } });
      if (extraSelfField) orClauses.push({ [extraSelfField]: tenant.memberId });
      if (orClauses.length === 0) return { id: { in: [] } };
      return { ...store, OR: orClauses };
    }
    const allowedStoreIds = resolveAllowedStoreIds(tenant) ?? [];
    return { storeId: { in: allowedStoreIds } };
  }

  private async assertOperationalRecordInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    record: {
      roomId?: string | null;
      housingId?: string | null;
      storeId?: string | null;
      creatorMemberId?: string | null;
      handlerMemberId?: string | null;
    },
    notFoundMessage: string,
  ): Promise<void> {
    if (workStoreWhere(tenant).storeId) assertStoreIdInTenantScope(tenant, record.storeId, notFoundMessage);
    if (isUnrestrictedScope(tenant)) return;
    if (record.roomId) {
      await assertRoomOperationalInScope(tx, tenant, record.roomId, notFoundMessage);
      return;
    }
    if (record.housingId) {
      await assertHousingOperationalInScope(tx, tenant, record.housingId, notFoundMessage);
      return;
    }
    if (tenant.dataRange === 'SELF') {
      if (record.creatorMemberId === tenant.memberId || record.handlerMemberId === tenant.memberId) {
        return;
      }
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
    }
    assertStoreIdInTenantScope(tenant, record.storeId, notFoundMessage);
  }

  // ============================================================================
  // 1. 装修报表 (DecorateReport)
  // ============================================================================

  private formatDecorateReport(
    r: Prisma.DecorateReportGetPayload<{
      include: {
        store: { select: { storeName: true } };
        supplier: { select: { supplierName: true } };
        creator: { select: { displayName: true } };
        auditor: { select: { displayName: true } };
        reviewer: { select: { displayName: true } };
      };
    }>,
  ) {
    return {
      id: r.id,
      reportNo: r.reportNo,
      storeId: r.storeId,
      storeName: r.store?.storeName ?? null,
      housingId: r.housingId,
      roomId: r.roomId,
      businessType: r.businessType,
      houseCode: r.houseCode,
      roomAddress: r.roomAddress,
      decorateStatus: r.decorateStatus,
      auditStatus: r.auditStatus,
      ledgerStatus: r.ledgerStatus,
      foremanName: r.foremanName,
      supplierId: r.supplierId,
      supplierName: r.supplier?.supplierName ?? null,
      startDate: r.startDate ? r.startDate.toISOString().slice(0, 10) : null,
      endDate: r.endDate ? r.endDate.toISOString().slice(0, 10) : null,
      decorateTotalAmount: toMoneyStr(r.decorateTotalAmount),
      planCount: r.planCount,
      planItems: Array.isArray(r.planItems) ? r.planItems : [],
      attachmentUrls: Array.isArray(r.attachmentUrls) ? r.attachmentUrls : [],
      remark: r.remark,
      creatorMemberId: r.creatorMemberId,
      creatorName: r.creator?.displayName ?? null,
      auditorMemberId: r.auditorMemberId,
      auditorName: r.auditor?.displayName ?? null,
      reviewerMemberId: r.reviewerMemberId,
      reviewerName: r.reviewer?.displayName ?? null,
      auditedAt: r.auditedAt ? r.auditedAt.toISOString() : null,
      reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  private buildDecorateWhere(filters: {
    storeId?: string;
    housingId?: string;
    roomId?: string;
    businessType?: string;
    decorateStatus?: string;
    auditStatus?: string;
    ledgerStatus?: string;
    keyword?: string;
  }): Prisma.DecorateReportWhereInput {
    const kw = filters.keyword?.trim();
    return {
      deletedAt: null,
      ...(filters.storeId ? { storeId: filters.storeId } : {}),
      ...(filters.housingId ? { housingId: filters.housingId } : {}),
      ...(filters.roomId ? { roomId: filters.roomId } : {}),
      ...(filters.businessType ? { businessType: filters.businessType as Prisma.EnumBusinessTypeNullableFilter } : {}),
      ...(filters.decorateStatus ? { decorateStatus: filters.decorateStatus } : {}),
      ...(filters.auditStatus ? { auditStatus: filters.auditStatus } : {}),
      ...(filters.ledgerStatus ? { ledgerStatus: filters.ledgerStatus } : {}),
      ...(kw
        ? {
            OR: [
              { reportNo: { contains: kw, mode: 'insensitive' } },
              { houseCode: { contains: kw, mode: 'insensitive' } },
              { roomAddress: { contains: kw, mode: 'insensitive' } },
              { foremanName: { contains: kw, mode: 'insensitive' } },
              { remark: { contains: kw, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
  }

  async listDecorateReports(
    tenant: TenantContext,
    filters: {
      storeId?: string;
      housingId?: string;
      roomId?: string;
      businessType?: string;
      decorateStatus?: string;
      auditStatus?: string;
      ledgerStatus?: string;
      keyword?: string;
    },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = (await this.buildOperationalEntityScopeWhere(tx, tenant, 'creatorMemberId')) as Prisma.DecorateReportWhereInput;
      const where: Prisma.DecorateReportWhereInput = {
        AND: [workStoreWhere(tenant, filters.storeId), scopeWhere, this.buildDecorateWhere(filters)],
      };
      const [rows, total] = await Promise.all([
        tx.decorateReport.findMany({
          where,
          include: {
            store: { select: { storeName: true } },
            supplier: { select: { supplierName: true } },
            creator: { select: { displayName: true } },
            auditor: { select: { displayName: true } },
            reviewer: { select: { displayName: true } },
          },
          orderBy: [{ createdAt: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.decorateReport.count({ where }),
      ]);

      return {
        items: rows.map((r) => this.formatDecorateReport(r)),
        total,
      };
    });
  }

  async getDecorateReportSummary(tenant: TenantContext, filters: { storeId?: string; businessType?: string }) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = (await this.buildOperationalEntityScopeWhere(tx, tenant, 'creatorMemberId')) as Prisma.DecorateReportWhereInput;
      const rows = await tx.decorateReport.findMany({
        where: {
          AND: [
            scopeWhere,
            {
              deletedAt: null,
              ...(filters.storeId ? { storeId: filters.storeId } : {}),
              ...(filters.businessType ? { businessType: filters.businessType as Prisma.EnumBusinessTypeNullableFilter } : {}),
            },
          ],
        },
        select: {
          decorateStatus: true,
          auditStatus: true,
          ledgerStatus: true,
          decorateTotalAmount: true,
        },
      });

      let totalAmount = toDecimal('0');
      for (const r of rows) {
        totalAmount = totalAmount.plus(toDecimal(r.decorateTotalAmount));
      }

      return {
        total: rows.length,
        decoratedCount: rows.filter((r) => r.decorateStatus === 'DECORATED').length,
        pendingCount: rows.filter((r) => r.decorateStatus === 'NO_DECORATION_PENDING').length,
        unneededCount: rows.filter((r) => r.decorateStatus === 'NO_DECORATION_UNNEEDED').length,
        pendingSubmitCount: rows.filter((r) => r.auditStatus === 'PENDING_SUBMIT').length,
        pendingAuditCount: rows.filter((r) => r.auditStatus === 'PENDING_AUDIT').length,
        pendingRecheckCount: rows.filter((r) => r.auditStatus === 'PENDING_RECHECK').length,
        approvedCount: rows.filter((r) => r.auditStatus === 'APPROVED').length,
        rejectedCount: rows.filter((r) => r.auditStatus === 'AUDIT_REJECTED' || r.auditStatus === 'RECHECK_REJECTED').length,
        pendingLedgerCount: rows.filter((r) => r.ledgerStatus === 'PENDING_LEDGER').length,
        postedLedgerCount: rows.filter((r) => r.ledgerStatus === 'POSTED').length,
        totalAmount: toMoneyStr(totalAmount),
      };
    });
  }

  async getDecorateReportDetail(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const row = await tx.decorateReport.findFirst({
        where: { id, deletedAt: null },
        include: {
          store: { select: { storeName: true } },
          supplier: { select: { supplierName: true } },
          creator: { select: { displayName: true } },
          auditor: { select: { displayName: true } },
          reviewer: { select: { displayName: true } },
        },
      });
      if (!row) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '装修报表记录不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, row, '装修报表记录不存在');
      return this.formatDecorateReport(row);
    });
  }

  async createDecorateReport(
    tenant: TenantContext,
    input: {
      storeId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      businessType?: 'JOINT' | 'WHOLE' | 'CENTRALIZED' | null;
      houseCode?: string | null;
      roomAddress: string;
      decorateStatus: DecorateStatus;
      foremanName?: string | null;
      supplierId?: string | null;
      startDate?: string | null;
      endDate?: string | null;
      decorateTotalAmount: string;
      planCount: number;
      planItems: Array<{ itemName: string; amount: string; remark?: string | null }>;
      attachmentUrls: string[];
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (!input.roomAddress.trim()) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '房间地址不能为空或纯空格');
      }
      if (typeof input.foremanName === 'string' && input.foremanName.length > 0 && !input.foremanName.trim()) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '工长/负责人姓名不能为纯空格');
      }
      if (input.planItems.some((item) => !item.itemName.trim())) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '装修方案明细名称不能为空或纯空格');
      }

      if (input.roomId) {
        await assertRoomOperationalInScope(tx, tenant, input.roomId, '关联房间不存在');
      }
      const room = input.roomId
        ? await tx.room.findFirst({
            where: { id: input.roomId, deletedAt: null },
            include: { housing: { select: { id: true, storeId: true, businessType: true, houseCode: true } } },
          })
        : null;
      if (input.roomId && !room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
      }

      const resolvedHousingId = input.housingId ?? room?.housingId ?? null;
      if (resolvedHousingId) {
        await assertHousingOperationalInScope(tx, tenant, resolvedHousingId, '关联房源不存在');
      }
      const housing = resolvedHousingId
        ? await tx.housing.findFirst({
            where: { id: resolvedHousingId, deletedAt: null },
            select: { id: true, storeId: true, businessType: true, houseCode: true },
          })
        : null;
      if (resolvedHousingId && !housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房源不存在');
      }

      if (input.supplierId) {
        const sup = await tx.supplier.findFirst({ where: { id: input.supplierId, deletedAt: null }, select: { id: true } });
        if (!sup) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联供应商不存在');
        }
      }

      const needsStore = !isUnrestrictedScope(tenant) || !!workStoreWhere(tenant).storeId;
      const resolvedStoreId = input.storeId ?? room?.storeId ?? housing?.storeId ?? (needsStore ? defaultWorkStoreId(tenant) : null);
      if (needsStore) {
        assertStoreIdInTenantScope(tenant, resolvedStoreId, '关联门店不存在');
      }
      if (resolvedStoreId) {
        const store = await tx.storeFront.findFirst({ where: { id: resolvedStoreId, deletedAt: null }, select: { id: true } });
        if (!store) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
        }
      }

      const reportNo = `ZX-${new Date().toISOString().slice(2, 7).replace('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;
      const computedPlanCount = input.planCount > 0 ? input.planCount : input.planItems.length;

      const created = await tx.decorateReport.create({
        data: {
          companyId: tenant.companyId,
          reportNo,
          storeId: resolvedStoreId,
          housingId: housing?.id ?? null,
          roomId: room?.id ?? null,
          businessType: input.businessType ?? room?.businessType ?? housing?.businessType ?? null,
          houseCode: input.houseCode?.trim() || room?.houseCode || housing?.houseCode || null,
          roomAddress: input.roomAddress.trim(),
          decorateStatus: input.decorateStatus,
          auditStatus: 'PENDING_SUBMIT',
          ledgerStatus: 'PENDING_LEDGER',
          foremanName: input.foremanName?.trim() || null,
          supplierId: input.supplierId ?? null,
          startDate: input.startDate ? new Date(`${input.startDate}T00:00:00Z`) : null,
          endDate: input.endDate ? new Date(`${input.endDate}T00:00:00Z`) : null,
          decorateTotalAmount: toMoneyStr(input.decorateTotalAmount),
          planCount: computedPlanCount,
          planItems: input.planItems as Prisma.InputJsonValue,
          attachmentUrls: input.attachmentUrls as Prisma.InputJsonValue,
          remark: input.remark ?? null,
          creatorMemberId: tenant.memberId,
        },
        include: {
          store: { select: { storeName: true } },
          supplier: { select: { supplierName: true } },
          creator: { select: { displayName: true } },
          auditor: { select: { displayName: true } },
          reviewer: { select: { displayName: true } },
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'DecorateReport',
        entityId: created.id,
        actionCode: 'DECORATE_REPORT_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          reportNo: created.reportNo,
          roomId: created.roomId,
          decorateStatus: created.decorateStatus,
          decorateTotalAmount: toMoneyStr(created.decorateTotalAmount),
        },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'DecorateReport', created.id, 'decorate_report.created', {
        reportNo: created.reportNo,
        roomId: created.roomId,
        decorateTotalAmount: toMoneyStr(created.decorateTotalAmount),
      });

      return this.formatDecorateReport(created);
    });
  }

  async updateDecorateReport(
    tenant: TenantContext,
    id: string,
    input: {
      storeId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      businessType?: 'JOINT' | 'WHOLE' | 'CENTRALIZED' | null;
      houseCode?: string | null;
      roomAddress?: string;
      decorateStatus?: DecorateStatus;
      foremanName?: string | null;
      supplierId?: string | null;
      startDate?: string | null;
      endDate?: string | null;
      decorateTotalAmount?: string;
      planCount?: number;
      planItems?: Array<{ itemName: string; amount: string; remark?: string | null }>;
      attachmentUrls?: string[];
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.decorateReport.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '装修报表记录不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, existing, '装修报表记录不存在');
      if (existing.ledgerStatus === 'POSTED') {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '已入账的装修报表不可修改');
      }

      if (input.roomAddress !== undefined && !input.roomAddress.trim()) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '房间地址不能为空或纯空格');
      }
      if (typeof input.foremanName === 'string' && input.foremanName.length > 0 && !input.foremanName.trim()) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '工长/负责人姓名不能为纯空格');
      }
      if (input.planItems && input.planItems.some((item) => !item.itemName.trim())) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '装修方案明细名称不能为空或纯空格');
      }

      if (input.storeId) {
        assertStoreIdInTenantScope(tenant, input.storeId, '关联门店不存在');
        const store = await tx.storeFront.findFirst({ where: { id: input.storeId, deletedAt: null }, select: { id: true } });
        if (!store) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
      }
      if (input.roomId) {
        await assertRoomOperationalInScope(tx, tenant, input.roomId, '关联房间不存在');
        const room = await tx.room.findFirst({ where: { id: input.roomId, deletedAt: null }, select: { id: true } });
        if (!room) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
      }
      if (input.housingId) {
        await assertHousingOperationalInScope(tx, tenant, input.housingId, '关联房源不存在');
        const housing = await tx.housing.findFirst({ where: { id: input.housingId, deletedAt: null }, select: { id: true } });
        if (!housing) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房源不存在');
      }
      if (input.supplierId) {
        const sup = await tx.supplier.findFirst({ where: { id: input.supplierId, deletedAt: null }, select: { id: true } });
        if (!sup) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联供应商不存在');
      }

      const nextStartDate =
        input.startDate !== undefined
          ? input.startDate
            ? new Date(`${input.startDate}T00:00:00Z`)
            : null
          : existing.startDate;
      const nextEndDate =
        input.endDate !== undefined ? (input.endDate ? new Date(`${input.endDate}T00:00:00Z`) : null) : existing.endDate;

      if (nextStartDate && nextEndDate && nextEndDate < nextStartDate) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '装修结束日期不能早于开始日期',
        );
      }

      const updated = await tx.decorateReport.update({
        where: { id },
        data: {
          ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
          ...(input.housingId !== undefined ? { housingId: input.housingId } : {}),
          ...(input.roomId !== undefined ? { roomId: input.roomId } : {}),
          ...(input.businessType !== undefined ? { businessType: input.businessType } : {}),
          ...(input.houseCode !== undefined ? { houseCode: input.houseCode?.trim() || null } : {}),
          ...(input.roomAddress !== undefined ? { roomAddress: input.roomAddress.trim() } : {}),
          ...(input.decorateStatus !== undefined ? { decorateStatus: input.decorateStatus } : {}),
          ...(input.foremanName !== undefined ? { foremanName: input.foremanName?.trim() || null } : {}),
          ...(input.supplierId !== undefined ? { supplierId: input.supplierId } : {}),
          ...(input.startDate !== undefined ? { startDate: nextStartDate } : {}),
          ...(input.endDate !== undefined ? { endDate: nextEndDate } : {}),
          ...(input.decorateTotalAmount !== undefined ? { decorateTotalAmount: toMoneyStr(input.decorateTotalAmount) } : {}),
          ...(input.planCount !== undefined ? { planCount: input.planCount } : {}),
          ...(input.planItems !== undefined ? { planItems: input.planItems as Prisma.InputJsonValue } : {}),
          ...(input.attachmentUrls !== undefined ? { attachmentUrls: input.attachmentUrls as Prisma.InputJsonValue } : {}),
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
        include: {
          store: { select: { storeName: true } },
          supplier: { select: { supplierName: true } },
          creator: { select: { displayName: true } },
          auditor: { select: { displayName: true } },
          reviewer: { select: { displayName: true } },
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'DecorateReport',
        entityId: updated.id,
        actionCode: 'DECORATE_REPORT_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: {
          decorateStatus: existing.decorateStatus,
          decorateTotalAmount: toMoneyStr(existing.decorateTotalAmount),
        },
        afterState: {
          decorateStatus: updated.decorateStatus,
          decorateTotalAmount: toMoneyStr(updated.decorateTotalAmount),
        },
      });

      return this.formatDecorateReport(updated);
    });
  }

  async auditDecorateReport(
    tenant: TenantContext,
    id: string,
    input: { stage: DecorateAuditStage; decision: 'APPROVE' | 'REJECT'; comment?: string | null },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.decorateReport.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '装修报表记录不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, existing, '装修报表记录不存在');

      const now = new Date();
      const patch: Prisma.DecorateReportUpdateInput = {};

      if (input.stage === 'SUBMIT') {
        if (!['PENDING_SUBMIT', 'AUDIT_REJECTED', 'RECHECK_REJECTED'].includes(existing.auditStatus)) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            `当前状态 ${existing.auditStatus} 不允许发起审核`,
          );
        }
        if (input.decision !== 'APPROVE') {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '发起审核阶段仅支持提交通过动作',
          );
        }
        patch.auditStatus = 'PENDING_AUDIT';
      } else if (input.stage === 'AUDIT') {
        if (existing.auditStatus !== 'PENDING_AUDIT') {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            `当前状态 ${existing.auditStatus} 不允许执行初审`,
          );
        }
        patch.auditStatus = input.decision === 'APPROVE' ? 'PENDING_RECHECK' : 'AUDIT_REJECTED';
        patch.auditor = { connect: { id: tenant.memberId } };
        patch.auditedAt = now;
      } else if (input.stage === 'RECHECK') {
        if (existing.auditStatus !== 'PENDING_RECHECK') {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            `当前状态 ${existing.auditStatus} 不允许执行复核`,
          );
        }
        patch.auditStatus = input.decision === 'APPROVE' ? 'APPROVED' : 'RECHECK_REJECTED';
        patch.reviewer = { connect: { id: tenant.memberId } };
        patch.reviewedAt = now;
      } else if (input.stage === 'LEDGER_POST') {
        if (existing.auditStatus !== 'APPROVED' || existing.ledgerStatus !== 'PENDING_LEDGER') {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '仅审核已通过且待入账的装修报表允许确认入账',
          );
        }
        if (input.decision !== 'APPROVE') {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.STATE_TRANSITION_INVALID,
            '入账阶段不支持驳回操作',
          );
        }
        patch.ledgerStatus = 'POSTED';
      }

      if (input.comment?.trim()) {
        patch.remark = existing.remark
          ? `${existing.remark} | [${input.stage}] ${input.comment.trim()}`.slice(0, 500)
          : `[${input.stage}] ${input.comment.trim()}`.slice(0, 500);
      }

      const updated = await tx.decorateReport.update({
        where: { id },
        data: patch,
        include: {
          store: { select: { storeName: true } },
          supplier: { select: { supplierName: true } },
          creator: { select: { displayName: true } },
          auditor: { select: { displayName: true } },
          reviewer: { select: { displayName: true } },
        },
      });

      const actionCode =
        input.stage === 'LEDGER_POST'
          ? 'DECORATE_REPORT_LEDGER_POSTED'
          : `DECORATE_REPORT_AUDIT_${input.stage}_${input.decision}`;

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'DecorateReport',
        entityId: updated.id,
        actionCode,
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { auditStatus: existing.auditStatus, ledgerStatus: existing.ledgerStatus },
        afterState: { auditStatus: updated.auditStatus, ledgerStatus: updated.ledgerStatus, comment: input.comment ?? null },
        ...(input.stage === 'LEDGER_POST' ? { deltaAmount: toMoneyStr(updated.decorateTotalAmount) } : {}),
      });

      await appendOutboxEvent(
        tx,
        tenant.companyId,
        'DecorateReport',
        updated.id,
        input.stage === 'LEDGER_POST' ? 'decorate_report.ledger_posted' : 'decorate_report.audited',
        {
          reportNo: updated.reportNo,
          stage: input.stage,
          decision: input.decision,
          auditStatus: updated.auditStatus,
          ledgerStatus: updated.ledgerStatus,
          decorateTotalAmount: toMoneyStr(updated.decorateTotalAmount),
        },
      );

      return this.formatDecorateReport(updated);
    });
  }

  async deleteDecorateReport(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.decorateReport.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '装修报表记录不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, existing, '装修报表记录不存在');
      if (existing.ledgerStatus === 'POSTED') {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '已入账的装修报表不可删除');
      }

      await tx.decorateReport.update({
        where: { id },
        data: {
          deletedAt: new Date(),
          reportNo: withDelSuffix(existing.reportNo, id, 48),
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'DecorateReport',
        entityId: id,
        actionCode: 'DECORATE_REPORT_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { reportNo: existing.reportNo, auditStatus: existing.auditStatus },
      });

      return { deleted: true, id };
    });
  }

  async exportDecorateReportsXlsx(
    tenant: TenantContext,
    filters: {
      storeId?: string;
      housingId?: string;
      roomId?: string;
      businessType?: string;
      decorateStatus?: string;
      auditStatus?: string;
      ledgerStatus?: string;
      keyword?: string;
    },
  ) {
    const { items } = await this.listDecorateReports(tenant, filters, 1, 2000);
    const decStatusMap: Record<string, string> = {
      DECORATED: '已装修',
      NO_DECORATION_PENDING: '未装修待办',
      NO_DECORATION_UNNEEDED: '无需装修',
    };
    const auditMap: Record<string, string> = {
      PENDING_SUBMIT: '待发起审核',
      PENDING_AUDIT: '待审核',
      AUDIT_REJECTED: '审核驳回',
      PENDING_RECHECK: '待复核',
      RECHECK_REJECTED: '复核驳回',
      APPROVED: '已通过',
    };
    const ledgerMap: Record<string, string> = { PENDING_LEDGER: '待入账', POSTED: '已入账' };

    const headers = [
      '报表编号',
      '门店',
      '房源编号',
      '房间地址',
      '装修状态',
      '工长/负责人',
      '供应商',
      '开始日期',
      '结束日期',
      '装修总金额(元)',
      '审核状态',
      '入账状态',
      '备注',
    ];
    const rows = items.map((r) => [
      r.reportNo,
      r.storeName ?? '',
      r.houseCode ?? '',
      r.roomAddress,
      decStatusMap[r.decorateStatus] ?? r.decorateStatus,
      r.foremanName ?? '',
      r.supplierName ?? '',
      r.startDate ?? '',
      r.endDate ?? '',
      r.decorateTotalAmount,
      auditMap[r.auditStatus] ?? r.auditStatus,
      ledgerMap[r.ledgerStatus] ?? r.ledgerStatus,
      r.remark ?? '',
    ]);
    return buildQftExcelBuffer(headers, rows, '装修报表台账');
  }

  // ============================================================================
  // 2. 供应商与工人 (Supplier & SupplierWorker)
  // ============================================================================

  private formatSupplier(
    s: Prisma.SupplierGetPayload<{
      include: { workers: { where: { deletedAt: null } } };
    }>,
    includeWorkers = false,
  ) {
    const base = {
      id: s.id,
      supplierCode: s.supplierCode,
      supplierName: s.supplierName,
      supplierType: s.supplierType,
      contactName: s.contactName,
      contactPhoneMasked: s.contactPhoneMasked,
      address: s.address,
      settlementBankName: s.settlementBankName,
      settlementAccountName: s.settlementAccountName,
      settlementAccountMasked: s.settlementAccountMasked,
      isEnabled: s.isEnabled,
      remark: s.remark,
      workersCount: s.workers.length,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    };
    if (!includeWorkers) return base;
    return {
      ...base,
      workers: s.workers.map((w) => this.formatSupplierWorker(w)),
    };
  }

  private formatSupplierWorker(w: {
    id: string;
    supplierId: string;
    workerName: string;
    phoneMasked: string;
    skillTags: Prisma.JsonValue;
    isEnabled: boolean;
    remark: string | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: w.id,
      supplierId: w.supplierId,
      workerName: w.workerName,
      phoneMasked: w.phoneMasked,
      skillTags: Array.isArray(w.skillTags) ? w.skillTags : [],
      isEnabled: w.isEnabled,
      remark: w.remark,
      createdAt: w.createdAt.toISOString(),
      updatedAt: w.updatedAt.toISOString(),
    };
  }

  async listSuppliers(
    companyId: string,
    filters: { supplierType?: string; isEnabled?: boolean; keyword?: string },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const kw = filters.keyword?.trim();
      const where: Prisma.SupplierWhereInput = {
        deletedAt: null,
        ...(filters.supplierType ? { supplierType: filters.supplierType } : {}),
        ...(filters.isEnabled !== undefined ? { isEnabled: filters.isEnabled } : {}),
        ...(kw
          ? {
              OR: [
                { supplierCode: { contains: kw, mode: 'insensitive' } },
                { supplierName: { contains: kw, mode: 'insensitive' } },
                { contactName: { contains: kw, mode: 'insensitive' } },
              ],
            }
          : {}),
      };

      const [rows, total] = await Promise.all([
        tx.supplier.findMany({
          where,
          include: { workers: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } } },
          orderBy: [{ createdAt: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.supplier.count({ where }),
      ]);

      return {
        items: rows.map((s) => this.formatSupplier(s, false)),
        total,
      };
    });
  }

  async getSupplierDetail(companyId: string, id: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const s = await tx.supplier.findFirst({
        where: { id, deletedAt: null },
        include: { workers: { where: { deletedAt: null }, orderBy: { createdAt: 'desc' } } },
      });
      if (!s) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '供应商不存在');
      }
      return this.formatSupplier(s, true);
    });
  }

  async createSupplier(
    tenant: TenantContext,
    input: {
      supplierCode?: string;
      supplierName: string;
      supplierType: SupplierType;
      contactName: string;
      contactPhone: string;
      address?: string | null;
      settlementBankName?: string | null;
      settlementAccountName?: string | null;
      settlementAccount?: string | null;
      isEnabled: boolean;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const code =
        input.supplierCode?.trim() ||
        `SUP-${new Date().toISOString().slice(2, 7).replace('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;

      const dup = await tx.supplier.findFirst({
        where: { supplierCode: code, deletedAt: null },
        select: { id: true },
      });
      if (dup) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, `供应商编码 ${code} 已存在`);
      }

      assertNoContactDisplayPlaceholder(input.settlementAccountName, '收款户名');
      assertNoContactDisplayPlaceholder(input.settlementBankName, '开户行');
      assertNoContactDisplayPlaceholder(input.contactName, '联系人姓名');
      assertNoContactDisplayPlaceholder(input.contactPhone, '负责人电话');
      assertNoContactDisplayPlaceholder(input.settlementAccount, '收款账号');
      const phone = input.contactPhone.trim();
      const acct = input.settlementAccount?.trim() || null;

      const created = await tx.supplier.create({
        data: {
          companyId: tenant.companyId,
          supplierCode: code,
          supplierName: input.supplierName.trim(),
          supplierType: input.supplierType,
          contactName: input.contactName.trim(),
          contactPhoneEncrypted: encryptPii(phone),
          contactPhoneHash: hmacBlindIndex(phone),
          contactPhoneMasked: maskPhone(phone),
          address: input.address?.trim() || null,
          settlementBankName: input.settlementBankName?.trim() || null,
          settlementAccountName: input.settlementAccountName?.trim() || null,
          settlementAccountEncrypted: acct ? encryptPii(acct) : null,
          settlementAccountMasked: acct ? maskBankAccount(acct) : null,
          isEnabled: input.isEnabled,
          remark: input.remark ?? null,
        },
        include: { workers: { where: { deletedAt: null } } },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Supplier',
        entityId: created.id,
        actionCode: 'SUPPLIER_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          supplierCode: created.supplierCode,
          supplierName: created.supplierName,
          supplierType: created.supplierType,
          isEnabled: created.isEnabled,
        },
      });

      return this.formatSupplier(created, false);
    });
  }

  async updateSupplier(
    tenant: TenantContext,
    id: string,
    input: {
      supplierCode?: string;
      supplierName?: string;
      supplierType?: SupplierType;
      contactName?: string;
      contactPhone?: string;
      address?: string | null;
      settlementBankName?: string | null;
      settlementAccountName?: string | null;
      settlementAccount?: string | null;
      isEnabled?: boolean;
      remark?: string | null;
    },
  ) {
    assertNoContactDisplayPlaceholder(input.settlementAccountName, '收款户名');
    assertNoContactDisplayPlaceholder(input.settlementBankName, '开户行');
    assertWritableContactName(input.contactName, '联系人姓名');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.supplier.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '供应商不存在');
      }

      const nextCode = input.supplierCode?.trim();
      if (nextCode && nextCode !== existing.supplierCode) {
        const dup = await tx.supplier.findFirst({
          where: { supplierCode: nextCode, deletedAt: null, id: { not: id } },
          select: { id: true },
        });
        if (dup) {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, `供应商编码 ${nextCode} 已存在`);
        }
      }

      const phonePatch: Prisma.SupplierUpdateInput = {};
      if (input.contactPhone !== undefined) {
        // 保留 origin/main 的编辑拒绝规则：原串含不可见字符时直接 400；通过后落库统一用规范化值。
        const phone = normalizeContactStorageValue(input.contactPhone);
        assertWritablePhone(input.contactPhone, phone);
        phonePatch.contactPhoneEncrypted = encryptPii(phone);
        phonePatch.contactPhoneHash = hmacBlindIndex(phone);
        phonePatch.contactPhoneMasked = maskPhone(phone);
      }

      const acctPatch: Prisma.SupplierUpdateInput = {};
      if (input.settlementAccount !== undefined && input.settlementAccount !== '') {
        assertNoContactDisplayPlaceholder(input.settlementAccount, '收款账号');
        const acct = input.settlementAccount?.trim() || null;
        acctPatch.settlementAccountEncrypted = acct ? encryptPii(acct) : null;
        acctPatch.settlementAccountMasked = acct ? maskBankAccount(acct) : null;
      }

      const updated = await tx.supplier.update({
        where: { id },
        data: {
          ...(nextCode ? { supplierCode: nextCode } : {}),
          ...(input.supplierName !== undefined ? { supplierName: input.supplierName.trim() } : {}),
          ...(input.supplierType !== undefined ? { supplierType: input.supplierType } : {}),
          ...(input.contactName !== undefined ? { contactName: input.contactName.trim() } : {}),
          ...phonePatch,
          ...(input.address !== undefined ? { address: input.address?.trim() || null } : {}),
          ...(input.settlementBankName !== undefined ? { settlementBankName: input.settlementBankName?.trim() || null } : {}),
          ...(input.settlementAccountName !== undefined
            ? { settlementAccountName: input.settlementAccountName?.trim() || null }
            : {}),
          ...acctPatch,
          ...(input.isEnabled !== undefined ? { isEnabled: input.isEnabled } : {}),
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
        include: { workers: { where: { deletedAt: null } } },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Supplier',
        entityId: updated.id,
        actionCode: 'SUPPLIER_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { supplierName: existing.supplierName, isEnabled: existing.isEnabled },
        afterState: { supplierName: updated.supplierName, isEnabled: updated.isEnabled },
      });

      return this.formatSupplier(updated, false);
    });
  }

  async deleteSupplier(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.supplier.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '供应商不存在');
      }

      const now = new Date();
      await tx.supplier.update({
        where: { id },
        data: {
          deletedAt: now,
          supplierCode: withDelSuffix(existing.supplierCode, id, 48),
        },
      });
      await tx.supplierWorker.updateMany({
        where: { supplierId: id, deletedAt: null },
        data: { deletedAt: now },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Supplier',
        entityId: id,
        actionCode: 'SUPPLIER_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { supplierCode: existing.supplierCode, supplierName: existing.supplierName },
      });

      return { deleted: true, id };
    });
  }

  async listSupplierWorkers(companyId: string, supplierId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const sup = await tx.supplier.findFirst({ where: { id: supplierId, deletedAt: null }, select: { id: true } });
      if (!sup) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '供应商不存在');
      }
      const workers = await tx.supplierWorker.findMany({
        where: { supplierId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      return workers.map((w) => this.formatSupplierWorker(w));
    });
  }

  async createSupplierWorker(
    tenant: TenantContext,
    supplierId: string,
    input: {
      supplierId: string;
      workerName: string;
      workerPhone: string;
      skillTags: string[];
      isEnabled: boolean;
      remark?: string | null;
    },
  ) {
    if (input.supplierId !== supplierId) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '路径供应商 ID 与请求体不一致');
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const sup = await tx.supplier.findFirst({ where: { id: supplierId, deletedAt: null }, select: { id: true } });
      if (!sup) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '供应商不存在');
      }

      assertNoContactDisplayPlaceholder(input.workerName, '工人姓名');
      assertNoContactDisplayPlaceholder(input.workerPhone, '工人电话');
      const phone = input.workerPhone.trim();
      const created = await tx.supplierWorker.create({
        data: {
          companyId: tenant.companyId,
          supplierId,
          workerName: input.workerName.trim(),
          phoneEncrypted: encryptPii(phone),
          phoneHash: hmacBlindIndex(phone),
          phoneMasked: maskPhone(phone),
          skillTags: input.skillTags as Prisma.InputJsonValue,
          isEnabled: input.isEnabled,
          remark: input.remark ?? null,
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'SupplierWorker',
        entityId: created.id,
        actionCode: 'SUPPLIER_WORKER_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { supplierId, workerName: created.workerName },
      });

      return this.formatSupplierWorker(created);
    });
  }

  async updateSupplierWorker(
    tenant: TenantContext,
    supplierId: string,
    workerId: string,
    input: {
      workerName?: string;
      workerPhone?: string;
      skillTags?: string[];
      isEnabled?: boolean;
      remark?: string | null;
    },
  ) {
    assertWritableContactName(input.workerName, '工人姓名');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.supplierWorker.findFirst({
        where: { id: workerId, supplierId, deletedAt: null },
      });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '供应商工人记录不存在');
      }

      const phonePatch: Prisma.SupplierWorkerUpdateInput = {};
      if (input.workerPhone !== undefined) {
        // 保留 origin/main 的编辑拒绝规则：原串含不可见字符时直接 400；通过后落库统一用规范化值。
        const phone = normalizeContactStorageValue(input.workerPhone);
        assertWritablePhone(input.workerPhone, phone);
        phonePatch.phoneEncrypted = encryptPii(phone);
        phonePatch.phoneHash = hmacBlindIndex(phone);
        phonePatch.phoneMasked = maskPhone(phone);
      }

      const updated = await tx.supplierWorker.update({
        where: { id: workerId },
        data: {
          ...(input.workerName !== undefined ? { workerName: input.workerName.trim() } : {}),
          ...phonePatch,
          ...(input.skillTags !== undefined ? { skillTags: input.skillTags as Prisma.InputJsonValue } : {}),
          ...(input.isEnabled !== undefined ? { isEnabled: input.isEnabled } : {}),
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'SupplierWorker',
        entityId: updated.id,
        actionCode: 'SUPPLIER_WORKER_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { supplierId, workerName: updated.workerName, isEnabled: updated.isEnabled },
      });

      return this.formatSupplierWorker(updated);
    });
  }

  async deleteSupplierWorker(tenant: TenantContext, supplierId: string, workerId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.supplierWorker.findFirst({
        where: { id: workerId, supplierId, deletedAt: null },
      });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '供应商工人记录不存在');
      }

      await tx.supplierWorker.update({
        where: { id: workerId },
        data: { deletedAt: new Date() },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'SupplierWorker',
        entityId: workerId,
        actionCode: 'SUPPLIER_WORKER_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { supplierId, workerName: existing.workerName },
      });

      return { deleted: true, id: workerId };
    });
  }

  // ============================================================================
  // 3. 资产管理 (PropertyAsset)
  // ============================================================================

  private formatAsset(
    a: Prisma.PropertyAssetGetPayload<{
      include: { store: { select: { storeName: true } } };
    }>,
  ) {
    return {
      id: a.id,
      assetCode: a.assetCode,
      storeId: a.storeId,
      storeName: a.store?.storeName ?? null,
      housingId: a.housingId,
      roomId: a.roomId,
      roomAddress: a.roomAddress,
      assetName: a.assetName,
      categoryCode: a.categoryCode,
      brandModel: a.brandModel,
      sourceType: a.sourceType,
      quantity: a.quantity,
      unitPrice: toMoneyStr(a.unitPrice),
      totalValue: toMoneyStr(a.totalValue),
      assetStatus: a.assetStatus,
      purchaseDate: a.purchaseDate ? a.purchaseDate.toISOString().slice(0, 10) : null,
      warrantyUntil: a.warrantyUntil ? a.warrantyUntil.toISOString().slice(0, 10) : null,
      remark: a.remark,
      createdAt: a.createdAt.toISOString(),
      updatedAt: a.updatedAt.toISOString(),
    };
  }

  private buildAssetWhere(filters: {
    storeId?: string;
    housingId?: string;
    roomId?: string;
    categoryCode?: string;
    assetStatus?: string;
    keyword?: string;
  }): Prisma.PropertyAssetWhereInput {
    const kw = filters.keyword?.trim();
    return {
      deletedAt: null,
      ...(filters.storeId ? { storeId: filters.storeId } : {}),
      ...(filters.housingId ? { housingId: filters.housingId } : {}),
      ...(filters.roomId ? { roomId: filters.roomId } : {}),
      ...(filters.categoryCode ? { categoryCode: filters.categoryCode } : {}),
      ...(filters.assetStatus ? { assetStatus: filters.assetStatus } : {}),
      ...(kw
        ? {
            OR: [
              { assetCode: { contains: kw, mode: 'insensitive' } },
              { assetName: { contains: kw, mode: 'insensitive' } },
              { brandModel: { contains: kw, mode: 'insensitive' } },
              { roomAddress: { contains: kw, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
  }

  async listAssets(
    tenant: TenantContext,
    filters: {
      storeId?: string;
      housingId?: string;
      roomId?: string;
      categoryCode?: string;
      assetStatus?: string;
      keyword?: string;
    },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = (await this.buildOperationalEntityScopeWhere(tx, tenant)) as Prisma.PropertyAssetWhereInput;
      const where: Prisma.PropertyAssetWhereInput = {
        AND: [workStoreWhere(tenant, filters.storeId), scopeWhere, this.buildAssetWhere(filters)],
      };
      const [rows, total] = await Promise.all([
        tx.propertyAsset.findMany({
          where,
          include: { store: { select: { storeName: true } } },
          orderBy: [{ createdAt: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.propertyAsset.count({ where }),
      ]);

      return {
        items: rows.map((a) => this.formatAsset(a)),
        total,
      };
    });
  }

  async getAssetSummary(tenant: TenantContext, filters: { storeId?: string; roomId?: string }) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = (await this.buildOperationalEntityScopeWhere(tx, tenant)) as Prisma.PropertyAssetWhereInput;
      const rows = await tx.propertyAsset.findMany({
        where: {
          AND: [
            scopeWhere,
            {
              deletedAt: null,
              ...(filters.storeId ? { storeId: filters.storeId } : {}),
              ...(filters.roomId ? { roomId: filters.roomId } : {}),
            },
          ],
        },
        select: { assetStatus: true, categoryCode: true, quantity: true, totalValue: true },
      });

      let totalQuantity = 0;
      let totalValue = toDecimal('0');
      const byStatus: Record<string, number> = { IN_USE: 0, IDLE: 0, DAMAGED: 0, SCRAPPED: 0 };
      const byCategory: Record<string, { count: number; quantity: number; totalValue: string }> = {};

      for (const r of rows) {
        totalQuantity += r.quantity;
        totalValue = totalValue.plus(toDecimal(r.totalValue));
        byStatus[r.assetStatus] = (byStatus[r.assetStatus] ?? 0) + 1;
        const cat = byCategory[r.categoryCode] ?? { count: 0, quantity: 0, totalValue: '0.00' };
        cat.count += 1;
        cat.quantity += r.quantity;
        cat.totalValue = toMoneyStr(toDecimal(cat.totalValue).plus(toDecimal(r.totalValue)));
        byCategory[r.categoryCode] = cat;
      }

      return {
        totalCount: rows.length,
        totalQuantity,
        totalValue: toMoneyStr(totalValue),
        byStatus,
        byCategory,
      };
    });
  }

  async getAssetDetail(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const asset = await tx.propertyAsset.findFirst({
        where: { id, deletedAt: null },
        include: { store: { select: { storeName: true } } },
      });
      if (!asset) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '资产记录不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, asset, '资产记录不存在');
      return this.formatAsset(asset);
    });
  }

  private async insertAssetInTx(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    input: {
      storeId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      roomAddress?: string | null;
      assetCode?: string;
      assetName: string;
      categoryCode: string;
      brandModel?: string | null;
      sourceType: string;
      quantity: number;
      unitPrice: string;
      assetStatus: AssetStatus;
      purchaseDate?: string | null;
      warrantyUntil?: string | null;
      remark?: string | null;
    },
  ) {
    if (!input.assetName.trim() || !input.categoryCode.trim()) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '资产名称与分类编码不能为空');
    }
    if (input.roomId) {
      await assertRoomOperationalInScope(tx, tenant, input.roomId, '关联房间不存在');
    }
    const room = input.roomId
      ? await tx.room.findFirst({
          where: { id: input.roomId, deletedAt: null },
          include: {
            housing: {
              select: {
                id: true,
                storeId: true,
                doorNumber: true,
                community: { select: { communityName: true } },
              },
            },
          },
        })
      : null;
    if (input.roomId && !room) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
    }

    if (input.housingId) {
      await assertHousingOperationalInScope(tx, tenant, input.housingId, '关联房源不存在');
      const housing = await tx.housing.findFirst({ where: { id: input.housingId, deletedAt: null }, select: { id: true } });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房源不存在');
      }
    }
    const resolvedHousingId = input.housingId ?? room?.housingId ?? null;

    const needsStore = !isUnrestrictedScope(tenant) || !!workStoreWhere(tenant).storeId;
    const resolvedStoreId = input.storeId ?? room?.storeId ?? room?.housing?.storeId ?? (needsStore ? defaultWorkStoreId(tenant) : null);
    if (needsStore) {
      assertStoreIdInTenantScope(tenant, resolvedStoreId, '关联门店不存在');
    }
    if (resolvedStoreId) {
      const store = await tx.storeFront.findFirst({ where: { id: resolvedStoreId, deletedAt: null }, select: { id: true } });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
      }
    }

    const code =
      input.assetCode?.trim() ||
      `AST-${new Date().toISOString().slice(2, 7).replace('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;

    const dup = await tx.propertyAsset.findFirst({ where: { assetCode: code, deletedAt: null }, select: { id: true } });
    if (dup) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, `资产编码 ${code} 已存在`);
    }

    const unitPriceStr = toMoneyStr(input.unitPrice);
    const totalValueStr = toMoneyStr(toDecimal(unitPriceStr).mul(input.quantity));
    const derivedAddress =
      input.roomAddress?.trim() ||
      (room ? `${room.housing.community.communityName} ${room.housing.doorNumber} · ${room.roomNumber}` : null);

    const created = await tx.propertyAsset.create({
      data: {
        companyId: tenant.companyId,
        assetCode: code,
        storeId: resolvedStoreId,
        housingId: resolvedHousingId,
        roomId: room?.id ?? null,
        roomAddress: derivedAddress,
        assetName: input.assetName.trim(),
        categoryCode: input.categoryCode.trim(),
        brandModel: input.brandModel?.trim() || null,
        sourceType: input.sourceType,
        quantity: input.quantity,
        unitPrice: unitPriceStr,
        totalValue: totalValueStr,
        assetStatus: input.assetStatus,
        purchaseDate: input.purchaseDate ? new Date(`${input.purchaseDate}T00:00:00Z`) : null,
        warrantyUntil: input.warrantyUntil ? new Date(`${input.warrantyUntil}T00:00:00Z`) : null,
        remark: input.remark ?? null,
      },
      include: { store: { select: { storeName: true } } },
    });

    return created;
  }

  async createAsset(
    tenant: TenantContext,
    input: {
      storeId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      roomAddress?: string | null;
      assetCode?: string;
      assetName: string;
      categoryCode: string;
      brandModel?: string | null;
      sourceType: string;
      quantity: number;
      unitPrice: string;
      assetStatus: AssetStatus;
      purchaseDate?: string | null;
      warrantyUntil?: string | null;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const created = await this.insertAssetInTx(tx, tenant, input);

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PropertyAsset',
        entityId: created.id,
        actionCode: 'ASSET_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          assetCode: created.assetCode,
          assetName: created.assetName,
          roomId: created.roomId,
          totalValue: toMoneyStr(created.totalValue),
        },
      });

      return this.formatAsset(created);
    });
  }

  async importAssets(
    tenant: TenantContext,
    items: Array<{
      storeId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      roomAddress?: string | null;
      assetCode?: string;
      assetName: string;
      categoryCode: string;
      brandModel?: string | null;
      sourceType: string;
      quantity: number;
      unitPrice: string;
      assetStatus: AssetStatus;
      purchaseDate?: string | null;
      warrantyUntil?: string | null;
      remark?: string | null;
    }>,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const ids: string[] = [];
      for (const item of items) {
        const created = await this.insertAssetInTx(tx, tenant, item);
        ids.push(created.id);
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PropertyAsset',
        entityId: ids[0] ?? tenant.companyId,
        actionCode: 'ASSET_BATCH_IMPORTED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { importedCount: ids.length, ids },
      });

      return { importedCount: ids.length, ids };
    });
  }

  async updateAsset(
    tenant: TenantContext,
    id: string,
    input: {
      storeId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      roomAddress?: string | null;
      assetCode?: string;
      assetName?: string;
      categoryCode?: string;
      brandModel?: string | null;
      sourceType?: string;
      quantity?: number;
      unitPrice?: string;
      assetStatus?: AssetStatus;
      purchaseDate?: string | null;
      warrantyUntil?: string | null;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.propertyAsset.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '资产记录不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, existing, '资产记录不存在');
      if (input.assetName !== undefined && !input.assetName.trim()) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '资产名称不能为空或纯空格');
      }
      if (input.categoryCode !== undefined && !input.categoryCode.trim()) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '资产分类编码不能为空或纯空格');
      }
      if (input.storeId) {
        assertStoreIdInTenantScope(tenant, input.storeId, '关联门店不存在');
        const store = await tx.storeFront.findFirst({ where: { id: input.storeId, deletedAt: null }, select: { id: true } });
        if (!store) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
        }
      }
      if (input.housingId) {
        await assertHousingOperationalInScope(tx, tenant, input.housingId, '关联房源不存在');
        const housing = await tx.housing.findFirst({ where: { id: input.housingId, deletedAt: null }, select: { id: true } });
        if (!housing) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房源不存在');
        }
      }

      let roomPatch: { roomId?: string | null; housingId?: string | null; storeId?: string | null; roomAddress?: string | null } = {};
      if (input.roomId !== undefined) {
        if (input.roomId === null) {
          roomPatch.roomId = null;
        } else {
          await assertRoomOperationalInScope(tx, tenant, input.roomId, '关联房间不存在');
          const room = await tx.room.findFirst({
            where: { id: input.roomId, deletedAt: null },
            include: {
              housing: { select: { id: true, storeId: true, doorNumber: true, community: { select: { communityName: true } } } },
            },
          });
          if (!room) throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
          roomPatch = {
            roomId: room.id,
            housingId: input.housingId !== undefined ? input.housingId : room.housingId,
            storeId: input.storeId !== undefined ? input.storeId : room.storeId,
            roomAddress:
              input.roomAddress !== undefined
                ? input.roomAddress
                : `${room.housing.community.communityName} ${room.housing.doorNumber} · ${room.roomNumber}`,
          };
        }
      }

      const nextCode = input.assetCode?.trim();
      if (nextCode && nextCode !== existing.assetCode) {
        const dup = await tx.propertyAsset.findFirst({
          where: { assetCode: nextCode, deletedAt: null, id: { not: id } },
          select: { id: true },
        });
        if (dup) {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, `资产编码 ${nextCode} 已存在`);
        }
      }

      const nextQty = input.quantity ?? existing.quantity;
      const nextUnitPrice = input.unitPrice !== undefined ? toMoneyStr(input.unitPrice) : toMoneyStr(existing.unitPrice);
      const nextTotalValue = toMoneyStr(toDecimal(nextUnitPrice).mul(nextQty));

      const updated = await tx.propertyAsset.update({
        where: { id },
        data: {
          ...(input.storeId !== undefined ? { storeId: input.storeId } : {}),
          ...(input.housingId !== undefined ? { housingId: input.housingId } : {}),
          ...(input.roomAddress !== undefined ? { roomAddress: input.roomAddress } : {}),
          ...roomPatch,
          ...(nextCode ? { assetCode: nextCode } : {}),
          ...(input.assetName !== undefined ? { assetName: input.assetName.trim() } : {}),
          ...(input.categoryCode !== undefined ? { categoryCode: input.categoryCode.trim() } : {}),
          ...(input.brandModel !== undefined ? { brandModel: input.brandModel?.trim() || null } : {}),
          ...(input.sourceType !== undefined ? { sourceType: input.sourceType } : {}),
          quantity: nextQty,
          unitPrice: nextUnitPrice,
          totalValue: nextTotalValue,
          ...(input.assetStatus !== undefined ? { assetStatus: input.assetStatus } : {}),
          ...(input.purchaseDate !== undefined
            ? { purchaseDate: input.purchaseDate ? new Date(`${input.purchaseDate}T00:00:00Z`) : null }
            : {}),
          ...(input.warrantyUntil !== undefined
            ? { warrantyUntil: input.warrantyUntil ? new Date(`${input.warrantyUntil}T00:00:00Z`) : null }
            : {}),
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
        include: { store: { select: { storeName: true } } },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PropertyAsset',
        entityId: updated.id,
        actionCode: 'ASSET_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { assetStatus: existing.assetStatus, quantity: existing.quantity },
        afterState: { assetStatus: updated.assetStatus, quantity: updated.quantity },
      });

      return this.formatAsset(updated);
    });
  }

  async deleteAsset(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.propertyAsset.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '资产记录不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, existing, '资产记录不存在');

      await tx.propertyAsset.update({
        where: { id },
        data: {
          deletedAt: new Date(),
          assetCode: withDelSuffix(existing.assetCode, id, 48),
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'PropertyAsset',
        entityId: id,
        actionCode: 'ASSET_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { assetCode: existing.assetCode, assetName: existing.assetName },
      });

      return { deleted: true, id };
    });
  }

  async exportAssetsXlsx(
    tenant: TenantContext,
    filters: {
      storeId?: string;
      housingId?: string;
      roomId?: string;
      categoryCode?: string;
      assetStatus?: string;
      keyword?: string;
    },
  ) {
    const { items } = await this.listAssets(tenant, filters, 1, 2000);
    const statusMap: Record<string, string> = {
      IN_USE: '使用中',
      IDLE: '闲置',
      DAMAGED: '损坏',
      SCRAPPED: '已报废',
    };
    const headers = ['资产编码', '资产名称', '分类', '品牌型号', '门店', '房间地址', '来源', '数量', '单价(元)', '总价值(元)', '状态', '备注'];
    const rows = items.map((a) => [
      a.assetCode,
      a.assetName,
      a.categoryCode,
      a.brandModel ?? '',
      a.storeName ?? '',
      a.roomAddress ?? '',
      a.sourceType,
      a.quantity,
      a.unitPrice,
      a.totalValue,
      statusMap[a.assetStatus] ?? a.assetStatus,
      a.remark ?? '',
    ]);
    return buildQftExcelBuffer(headers, rows, '房间资产台账');
  }

  // ============================================================================
  // 4. 集中物品工单报表 (GoodsWorkOrder)
  // ============================================================================

  private formatGoodsWorkOrder(
    g: Prisma.GoodsWorkOrderGetPayload<{
      include: {
        store: { select: { storeName: true } };
        handler: { select: { displayName: true } };
      };
    }>,
  ) {
    return {
      id: g.id,
      orderNo: g.orderNo,
      storeId: g.storeId,
      storeName: g.store?.storeName ?? null,
      housingId: g.housingId,
      roomId: g.roomId,
      targetRoomId: g.targetRoomId,
      roomAddress: g.roomAddress,
      operationType: g.operationType,
      channelSource: g.channelSource,
      channelSourceLabel: CHANNEL_SOURCE_LABELS[g.channelSource] ?? g.channelSource,
      assetId: g.assetId,
      itemName: g.itemName,
      quantity: g.quantity,
      unitPrice: toMoneyStr(g.unitPrice),
      totalAmount: toMoneyStr(g.totalAmount),
      orderStatus: g.orderStatus,
      handlerMemberId: g.handlerMemberId,
      handlerName: g.handlerName || g.handler?.displayName || null,
      executedAt: g.executedAt ? g.executedAt.toISOString() : null,
      remark: g.remark,
      createdAt: g.createdAt.toISOString(),
      updatedAt: g.updatedAt.toISOString(),
    };
  }

  private buildGoodsWhere(filters: {
    storeId?: string;
    housingId?: string;
    roomId?: string;
    operationType?: string;
    orderStatus?: string;
    channelSource?: string;
    keyword?: string;
  }): Prisma.GoodsWorkOrderWhereInput {
    const kw = filters.keyword?.trim();
    return {
      deletedAt: null,
      ...(filters.storeId ? { storeId: filters.storeId } : {}),
      ...(filters.housingId ? { housingId: filters.housingId } : {}),
      ...(filters.roomId ? { roomId: filters.roomId } : {}),
      ...(filters.operationType ? { operationType: filters.operationType } : {}),
      ...(filters.orderStatus ? { orderStatus: filters.orderStatus } : {}),
      ...(filters.channelSource ? { channelSource: filters.channelSource } : {}),
      ...(kw
        ? {
            OR: [
              { orderNo: { contains: kw, mode: 'insensitive' } },
              { itemName: { contains: kw, mode: 'insensitive' } },
              { roomAddress: { contains: kw, mode: 'insensitive' } },
              { handlerName: { contains: kw, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
  }

  async listGoodsWorkOrders(
    tenant: TenantContext,
    filters: {
      storeId?: string;
      housingId?: string;
      roomId?: string;
      operationType?: string;
      orderStatus?: string;
      channelSource?: string;
      keyword?: string;
    },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = (await this.buildOperationalEntityScopeWhere(tx, tenant, 'handlerMemberId')) as Prisma.GoodsWorkOrderWhereInput;
      const where: Prisma.GoodsWorkOrderWhereInput = {
        AND: [workStoreWhere(tenant, filters.storeId), scopeWhere, this.buildGoodsWhere(filters)],
      };
      const [rows, total] = await Promise.all([
        tx.goodsWorkOrder.findMany({
          where,
          include: {
            store: { select: { storeName: true } },
            handler: { select: { displayName: true } },
          },
          orderBy: [{ createdAt: 'desc' }],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.goodsWorkOrder.count({ where }),
      ]);

      return {
        items: rows.map((g) => this.formatGoodsWorkOrder(g)),
        total,
      };
    });
  }

  async getGoodsWorkOrderStatistics(
    tenant: TenantContext,
    filters: { storeId?: string; housingId?: string; roomId?: string },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = (await this.buildOperationalEntityScopeWhere(tx, tenant, 'handlerMemberId')) as Prisma.GoodsWorkOrderWhereInput;
      const rows = await tx.goodsWorkOrder.findMany({
        where: {
          AND: [
            scopeWhere,
            {
              deletedAt: null,
              ...(filters.storeId ? { storeId: filters.storeId } : {}),
              ...(filters.housingId ? { housingId: filters.housingId } : {}),
              ...(filters.roomId ? { roomId: filters.roomId } : {}),
            },
          ],
        },
        select: { operationType: true, orderStatus: true, channelSource: true, totalAmount: true },
      });

      let totalAmount = toDecimal('0');
      const byOperationType = { ADD_ITEM: 0, REMOVE_ITEM: 0, REPLACE_ITEM: 0 };
      const byChannelSource: Record<string, number> = {};

      for (const r of rows) {
        totalAmount = totalAmount.plus(toDecimal(r.totalAmount));
        if (r.operationType in byOperationType) {
          byOperationType[r.operationType as GoodsOperationType] += 1;
        }
        const ch = r.channelSource || '未指定';
        byChannelSource[ch] = (byChannelSource[ch] ?? 0) + 1;
      }

      return {
        totalCount: rows.length,
        total: rows.length,
        pendingCount: rows.filter((r) => r.orderStatus === 'PENDING').length,
        completedCount: rows.filter((r) => r.orderStatus === 'COMPLETED').length,
        cancelledCount: rows.filter((r) => r.orderStatus === 'CANCELLED').length,
        totalAmount: toMoneyStr(totalAmount),
        byOperationType,
        byChannelSource,
      };
    });
  }

  async getGoodsWorkOrderDetail(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const row = await tx.goodsWorkOrder.findFirst({
        where: { id, deletedAt: null },
        include: {
          store: { select: { storeName: true } },
          handler: { select: { displayName: true } },
        },
      });
      if (!row) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '集中物品工单不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, row, '集中物品工单不存在');
      return this.formatGoodsWorkOrder(row);
    });
  }

  async createGoodsWorkOrder(
    tenant: TenantContext,
    input: {
      storeId?: string | null;
      housingId?: string | null;
      roomId?: string | null;
      targetRoomId?: string | null;
      roomAddress: string;
      operationType: GoodsOperationType;
      channelSource: string;
      assetId?: string | null;
      itemName: string;
      quantity: number;
      unitPrice: string;
      handlerMemberId?: string | null;
      handlerName?: string | null;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (!input.roomAddress.trim() || !input.channelSource.trim() || !input.itemName.trim()) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '房间地址、渠道来源与物品名称不能为空或纯空格',
        );
      }
      if (!input.roomId && !input.housingId) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '集中物品工单必须关联集中式房源或房间',
        );
      }

      if (input.roomId) {
        await assertRoomOperationalInScope(tx, tenant, input.roomId, '关联房间不存在');
      }
      const room = input.roomId
        ? await tx.room.findFirst({
            where: { id: input.roomId, deletedAt: null },
            include: { housing: { select: { id: true, storeId: true, businessType: true } } },
          })
        : null;
      if (input.roomId && !room) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房间不存在');
      }
      if (room && (room.businessType !== 'CENTRALIZED' || room.housing.businessType !== 'CENTRALIZED')) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '集中物品工单仅支持集中式房源房间',
        );
      }

      const resolvedHousingId = input.housingId ?? room?.housingId ?? null;
      if (resolvedHousingId) {
        await assertHousingOperationalInScope(tx, tenant, resolvedHousingId, '关联房源不存在');
      }
      const housing = resolvedHousingId
        ? await tx.housing.findFirst({
            where: { id: resolvedHousingId, deletedAt: null },
            select: { id: true, storeId: true, businessType: true },
          })
        : null;
      if (resolvedHousingId && !housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联房源不存在');
      }
      if (housing && housing.businessType !== 'CENTRALIZED') {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '集中物品工单仅支持集中式房源',
        );
      }

      if (input.targetRoomId) {
        await assertRoomOperationalInScope(tx, tenant, input.targetRoomId, '目标房间不存在');
        const targetRoom = await tx.room.findFirst({
          where: { id: input.targetRoomId, deletedAt: null },
          select: { id: true, businessType: true },
        });
        if (!targetRoom) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标房间不存在');
        }
        if (targetRoom.businessType !== 'CENTRALIZED') {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '目标调拨房间必须为集中式房间',
          );
        }
      }

      if (input.assetId) {
        const asset = await tx.propertyAsset.findFirst({
          where: { id: input.assetId, deletedAt: null },
          select: { id: true, roomId: true, housingId: true, storeId: true },
        });
        if (!asset) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联资产记录不存在');
        }
        await this.assertOperationalRecordInScope(tx, tenant, asset, '关联资产记录不存在');
      }

      let resolvedHandlerName = input.handlerName?.trim() || null;
      if (input.handlerMemberId) {
        const member = await tx.companyMember.findFirst({
          where: { id: input.handlerMemberId },
          select: { id: true, displayName: true },
        });
        if (!member) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '经办人成员不存在');
        }
        if (!resolvedHandlerName) {
          resolvedHandlerName = member.displayName;
        }
      }

      const needsStore = !isUnrestrictedScope(tenant) || !!workStoreWhere(tenant).storeId;
      const resolvedStoreId = input.storeId ?? room?.storeId ?? housing?.storeId ?? (needsStore ? defaultWorkStoreId(tenant) : null);
      if (needsStore) {
        assertStoreIdInTenantScope(tenant, resolvedStoreId, '关联门店不存在');
      }
      if (resolvedStoreId) {
        const store = await tx.storeFront.findFirst({ where: { id: resolvedStoreId, deletedAt: null }, select: { id: true } });
        if (!store) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联门店不存在');
        }
      }
      const unitPriceStr = toMoneyStr(input.unitPrice);
      const totalAmountStr = toMoneyStr(toDecimal(unitPriceStr).mul(input.quantity));
      const orderNo = `WP-${new Date().toISOString().slice(2, 7).replace('-', '')}-${randomUUID().slice(0, 6).toUpperCase()}`;

      const created = await tx.goodsWorkOrder.create({
        data: {
          companyId: tenant.companyId,
          orderNo,
          storeId: resolvedStoreId,
          housingId: housing?.id ?? null,
          roomId: room?.id ?? null,
          targetRoomId: input.targetRoomId ?? null,
          roomAddress: input.roomAddress.trim(),
          operationType: input.operationType,
          channelSource: input.channelSource.trim(),
          assetId: input.assetId ?? null,
          itemName: input.itemName.trim(),
          quantity: input.quantity,
          unitPrice: unitPriceStr,
          totalAmount: totalAmountStr,
          orderStatus: 'PENDING',
          handlerMemberId: input.handlerMemberId ?? null,
          handlerName: resolvedHandlerName,
          remark: input.remark ?? null,
        },
        include: {
          store: { select: { storeName: true } },
          handler: { select: { displayName: true } },
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'GoodsWorkOrder',
        entityId: created.id,
        actionCode: 'GOODS_WORK_ORDER_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          orderNo: created.orderNo,
          roomId: created.roomId,
          operationType: created.operationType,
          channelSource: created.channelSource,
          totalAmount: toMoneyStr(created.totalAmount),
        },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'GoodsWorkOrder', created.id, 'goods_work_order.created', {
        orderNo: created.orderNo,
        roomId: created.roomId,
        operationType: created.operationType,
        totalAmount: toMoneyStr(created.totalAmount),
      });

      return this.formatGoodsWorkOrder(created);
    });
  }

  async updateGoodsWorkOrder(
    tenant: TenantContext,
    id: string,
    input: {
      orderStatus?: GoodsOrderStatus;
      executedAt?: string | null;
      remark?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.goodsWorkOrder.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '集中物品工单不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, existing, '集中物品工单不存在');
      if (existing.orderStatus === 'CANCELLED' && input.orderStatus && input.orderStatus !== 'CANCELLED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '已取消的集中物品工单不可变更状态',
        );
      }
      if (existing.orderStatus === 'COMPLETED' && input.orderStatus && input.orderStatus !== 'COMPLETED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '已完结的集中物品工单不可逆向变更状态',
        );
      }

      const nextStatus = input.orderStatus ?? (existing.orderStatus as GoodsOrderStatus);
      const nextExecutedAt =
        input.executedAt !== undefined
          ? input.executedAt
            ? new Date(input.executedAt)
            : null
          : nextStatus === 'COMPLETED' && !existing.executedAt
            ? new Date()
            : existing.executedAt;

      const updated = await tx.goodsWorkOrder.update({
        where: { id },
        data: {
          ...(input.orderStatus !== undefined ? { orderStatus: input.orderStatus } : {}),
          executedAt: nextExecutedAt,
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
        },
        include: {
          store: { select: { storeName: true } },
          handler: { select: { displayName: true } },
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'GoodsWorkOrder',
        entityId: updated.id,
        actionCode: 'GOODS_WORK_ORDER_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { orderStatus: existing.orderStatus },
        afterState: { orderStatus: updated.orderStatus },
      });

      return this.formatGoodsWorkOrder(updated);
    });
  }

  async deleteGoodsWorkOrder(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.goodsWorkOrder.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '集中物品工单不存在');
      }
      await this.assertOperationalRecordInScope(tx, tenant, existing, '集中物品工单不存在');

      await tx.goodsWorkOrder.update({
        where: { id },
        data: {
          deletedAt: new Date(),
          orderNo: withDelSuffix(existing.orderNo, id, 48),
        },
      });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'GoodsWorkOrder',
        entityId: id,
        actionCode: 'GOODS_WORK_ORDER_DELETED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { orderNo: existing.orderNo, operationType: existing.operationType },
      });

      return { deleted: true, id };
    });
  }

  async exportGoodsWorkOrdersXlsx(
    tenant: TenantContext,
    filters: {
      storeId?: string;
      housingId?: string;
      roomId?: string;
      operationType?: string;
      orderStatus?: string;
      channelSource?: string;
      keyword?: string;
    },
  ) {
    const { items } = await this.listGoodsWorkOrders(tenant, filters, 1, 2000);
    const opMap: Record<string, string> = {
      ADD_ITEM: '物品增配',
      REMOVE_ITEM: '物品搬出',
      REPLACE_ITEM: '物品置换',
    };
    const statusMap: Record<string, string> = {
      PENDING: '待处理',
      COMPLETED: '已完成',
      CANCELLED: '已取消',
    };

    const headers = ['工单编号', '门店', '房间地址', '操作类型', '渠道来源', '物品名称', '数量', '单价(元)', '总额(元)', '状态', '经办人', '备注'];
    const rows = items.map((g) => [
      g.orderNo,
      g.storeName ?? '',
      g.roomAddress,
      opMap[g.operationType] ?? g.operationType,
      g.channelSourceLabel,
      g.itemName,
      g.quantity,
      g.unitPrice,
      g.totalAmount,
      statusMap[g.orderStatus] ?? g.orderStatus,
      g.handlerName ?? '',
      g.remark ?? '',
    ]);
    return buildQftExcelBuffer(headers, rows, '集中物品工单报表');
  }
}

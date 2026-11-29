import { HttpStatus, Injectable } from '@nestjs/common';
import type { CreateIncomePlanRequest } from '@mengine/contracts';
import { ERROR_CODES } from '@mengine/contracts';
import type { Prisma, TenantTxClient } from '@mengine/database';
import {
  compareMoney,
  evaluateFieldPermissions,
  formatIntervalMonthsLabel,
  incomePlanAmountVisible,
  INCOME_PLAN_AUDIT_LABEL,
  INCOME_PLAN_DIRECTION_LABEL,
  isMaskedPlaceholder,
  isPriceProtectedPlanKind,
  PAYABLE_PLAN_KIND_CODES,
  PLAN_PAYABLE_REMARK_MAX,
  PLAN_RECEIVABLE_REMARK_MAX,
  RECEIVABLE_PLAN_KIND_CODES,
  redactAggregate,
  redactMoney,
  REDACTED_MONEY,
  splitEvenPlanPeriods,
  toDecimal,
  toMoneyStr,
} from '@mengine/domain-rules';
import { buildQftExcelBuffer } from '../../common/excel.util';
import { isUnrestrictedScope, resolveAllowedStoreIds } from '../../common/work-context';
import { workStoreWhere, assertWorkStoreWritable, defaultWorkStoreId } from '../../common/work-context';
import { DomainHttpException } from '../../common/http-envelope';
import type { TenantContext } from '../../common/tenant.context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';

export interface IncomePlanListFilters {
  page: number;
  pageSize: number;
  storeId?: string;
  planDirection?: 'RECEIVABLE' | 'PAYABLE';
  month?: string;
  keyword?: string;
  kindCode?: string;
  reasonText?: string;
  auditStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';
  hasHousing?: boolean;
  periodStatus?: 'UNPAID' | 'PAID';
  businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  areaName?: string;
  propertyAddress?: string;
  doorNumber?: string;
  dueDateFrom?: string;
  dueDateTo?: string;
}

type PlanWithRelations = Prisma.IncomeExpenditurePlanGetPayload<{
  include: {
    store: { select: { storeName: true } };
    creator: { select: { displayName: true } };
    periods: { select: { completedAmount: true } };
  };
}>;

function rejectMaskedMoney(value: string, label: string): void {
  if (isMaskedPlaceholder(value) || value === REDACTED_MONEY) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${label}不能写回掩码`);
  }
}

function buildIncomePlanScopeWhere(
  tenant: TenantContext,
  hasHousing = false,
): Prisma.IncomeExpenditurePlanWhereInput {
  const base: Prisma.IncomeExpenditurePlanWhereInput = {
    deletedAt: null,
    housingId: hasHousing ? { not: null } : null,
  };
  if (isUnrestrictedScope(tenant)) return base;
  const allowedStores = resolveAllowedStoreIds(tenant)!;
  const storeFilter: Prisma.StringFilter<'IncomeExpenditurePlan'> =
    allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };
  if (tenant.dataRange === 'SELF') {
    return { ...base, storeId: storeFilter, createdByMemberId: tenant.memberId };
  }
  return { ...base, storeId: storeFilter };
}

function monthBounds(month: string): { start: Date; end: Date } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '月份格式必须为 YYYY-MM（例如 2026-11）',
    );
  }
  const [y, m] = month.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 1));
  return { start, end };
}

function sumCompleted(periods: { completedAmount: Prisma.Decimal }[]): string {
  let sum = toDecimal(0);
  for (const p of periods) sum = sum.plus(p.completedAmount);
  return toMoneyStr(sum);
}

@Injectable()
export class IncomePlanService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private mapRow(tenant: TenantContext, plan: PlanWithRelations) {
    const flags = evaluateFieldPermissions(tenant);
    const visible = incomePlanAmountVisible(tenant.isSuperManager, flags, plan.kindCode);
    const completedStr = sumCompleted(plan.periods);
    return {
      id: plan.id,
      storeId: plan.storeId,
      storeName: plan.store.storeName,
      planDirection: plan.planDirection,
      planTypeLabel: INCOME_PLAN_DIRECTION_LABEL[plan.planDirection] ?? plan.planDirection,
      kindCode: plan.kindCode,
      reasonText: plan.reasonText,
      relatedPartyLabel: `${plan.relatedPartyType}：${plan.relatedPartyName}`,
      periodCount: plan.periodCount,
      intervalLabel: formatIntervalMonthsLabel(plan.intervalMonths),
      totalAmount: redactMoney(toMoneyStr(plan.totalAmount.toString()), visible),
      completedAmount: redactMoney(completedStr, visible),
      registrarName: plan.creator.displayName,
      auditStatus: plan.auditStatus,
      auditLabel: INCOME_PLAN_AUDIT_LABEL[plan.auditStatus] ?? plan.auditStatus,
      remark: plan.remark,
      priceProtectedKind: isPriceProtectedPlanKind(plan.kindCode),
      canDelete: plan.auditStatus === 'PENDING' && compareMoney(completedStr, '0.00') === 0,
    };
  }

  async listPlans(tenant: TenantContext, filters: IncomePlanListFilters) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const and: Prisma.IncomeExpenditurePlanWhereInput[] = [
        workStoreWhere(tenant, filters.storeId),
        buildIncomePlanScopeWhere(tenant, filters.hasHousing),
      ];
      if (filters.planDirection) and.push({ planDirection: filters.planDirection });
      if (filters.auditStatus) and.push({ auditStatus: filters.auditStatus });
      if (filters.kindCode) and.push({ kindCode: filters.kindCode });
      if (filters.reasonText) and.push({ reasonText: { contains: filters.reasonText } });
      if (filters.periodStatus === 'UNPAID') {
        and.push({ periods: { some: { status: { not: 'COMPLETED' } } } });
      } else if (filters.periodStatus === 'PAID') {
        and.push({ periods: { every: { status: 'COMPLETED' } } });
      }
      if (filters.businessType) and.push({ housing: { is: { businessType: filters.businessType } } });
      if (filters.areaName) {
        and.push({ housing: { is: { community: { areaName: { contains: filters.areaName } } } } });
      }
      if (filters.propertyAddress) {
        and.push({
          housing: { is: { community: { communityName: { contains: filters.propertyAddress } } } },
        });
      }
      if (filters.doorNumber) {
        and.push({ housing: { is: { doorNumber: { contains: filters.doorNumber } } } });
      }
      if (filters.dueDateFrom || filters.dueDateTo) {
        const dueDate: Prisma.DateTimeFilter = {};
        if (filters.dueDateFrom) dueDate.gte = new Date(`${filters.dueDateFrom}T00:00:00.000Z`);
        if (filters.dueDateTo) dueDate.lte = new Date(`${filters.dueDateTo}T23:59:59.999Z`);
        and.push({ periods: { some: { dueDate } } });
      }
      if (filters.keyword?.trim()) {
        const kw = filters.keyword.trim();
        and.push({
          OR: [
            { kindCode: { contains: kw } },
            { reasonText: { contains: kw } },
            { relatedPartyName: { contains: kw } },
          ],
        });
      }
      if (filters.month) {
        const { start, end } = monthBounds(filters.month);
        and.push({ periods: { some: { dueDate: { gte: start, lt: end } } } });
      }

      const where: Prisma.IncomeExpenditurePlanWhereInput = { AND: and };
      const skip = (filters.page - 1) * filters.pageSize;
      const flags = evaluateFieldPermissions(tenant);
      const isVisibleKind = (kindCode: string) =>
        incomePlanAmountVisible(tenant.isSuperManager, flags, kindCode);
      const [total, plans, totalByKind, completedAggregate] = await Promise.all([
        tx.incomeExpenditurePlan.count({ where }),
        tx.incomeExpenditurePlan.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }],
          skip,
          take: filters.pageSize,
          include: {
            store: { select: { storeName: true } },
            creator: { select: { displayName: true } },
            periods: { select: { completedAmount: true } },
          },
        }),
        tx.incomeExpenditurePlan.groupBy({
          by: ['kindCode'],
          where,
          _sum: { totalAmount: true },
        }),
        tx.incomeExpenditurePlanPeriod.aggregate({
          where: { plan: where },
          _sum: { completedAmount: true },
        }),
      ]);

      const rows = plans.map((p) => this.mapRow(tenant, p));
      const summaryRows = totalByKind.map((group) => ({
        amount: toMoneyStr(group._sum.totalAmount ?? 0),
        visible: isVisibleKind(group.kindCode),
      }));
      const summaryVisible = summaryRows.every((row) => row.visible);
      const summaryTotal = redactAggregate(summaryRows);
      const completedTotal = redactAggregate([
        {
          amount: toMoneyStr(completedAggregate._sum.completedAmount ?? 0),
          visible: summaryVisible,
        },
      ]);
      return {
        items: rows,
        pagination: { page: filters.page, pageSize: filters.pageSize, total },
        summary: { totalAmount: summaryTotal, completedAmount: completedTotal },
      };
    });
  }

  async getPlan(tenant: TenantContext, planId: string) {
    return this.prisma.withTenant(tenant.companyId, (tx) => this.readPlan(tx, tenant, planId));
  }

  private async readPlan(tx: TenantTxClient, tenant: TenantContext, planId: string) {
    const plan = await tx.incomeExpenditurePlan.findFirst({
      where: { AND: [workStoreWhere(tenant), buildIncomePlanScopeWhere(tenant), { id: planId }] },
      include: {
        store: { select: { storeName: true } },
        creator: { select: { displayName: true } },
        periods: { orderBy: { seq: 'asc' } },
      },
    });
    if (!plan) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '收支计划不存在或超出权限');
    }
    const flags = evaluateFieldPermissions(tenant);
    const visible = incomePlanAmountVisible(tenant.isSuperManager, flags, plan.kindCode);
    const row = this.mapRow(tenant, plan);
    return {
      ...row,
      payMode: plan.payMode,
      firstDueDate: plan.firstDueDate.toISOString().slice(0, 10),
      intervalMonths: plan.intervalMonths,
      periods: plan.periods.map((p) => ({
        seq: p.seq,
        dueDate: p.dueDate.toISOString().slice(0, 10),
        amount: redactMoney(toMoneyStr(p.amount.toString()), visible),
        completedAmount: redactMoney(toMoneyStr(p.completedAmount.toString()), visible),
        status: p.status,
      })),
    };
  }

  async createPlan(tenant: TenantContext, input: CreateIncomePlanRequest) {
    rejectMaskedMoney(input.totalAmount, '计划总金额');
    assertWorkStoreWritable(tenant, input.storeId);
    const kinds = input.planDirection === 'RECEIVABLE' ? RECEIVABLE_PLAN_KIND_CODES : PAYABLE_PLAN_KIND_CODES;
    if (!(kinds as readonly string[]).includes(input.kindCode)) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '款项种类不在字典范围内');
    }
    const remarkMax = input.planDirection === 'RECEIVABLE' ? PLAN_RECEIVABLE_REMARK_MAX : PLAN_PAYABLE_REMARK_MAX;
    if (input.remark && input.remark.length > remarkMax) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `备注不能超过 ${remarkMax} 字`);
    }
    const periods = splitEvenPlanPeriods({
      totalAmount: input.totalAmount,
      periodCount: input.periodCount,
      intervalMonths: input.intervalMonths,
      firstDueDate: input.firstDueDate,
    });
    if (periods.some((period) => compareMoney(period.amount, '0.00') === 0)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '每期金额不能为 0.00，请调整计划总金额或期数',
      );
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const store = await tx.storeFront.findFirst({
        where: { id: input.storeId, companyId: tenant.companyId, deletedAt: null },
        select: { id: true },
      });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '店面不存在');
      }
      const created = await tx.incomeExpenditurePlan.create({
        data: {
          companyId: tenant.companyId,
          storeId: input.storeId,
          planDirection: input.planDirection,
          housingId: null,
          kindCode: input.kindCode,
          reasonText: input.reasonText,
          relatedPartyType: input.relatedPartyType,
          relatedPartyName: input.relatedPartyName,
          totalAmount: input.totalAmount,
          periodCount: input.periodCount,
          intervalMonths: input.intervalMonths,
          payMode: input.payMode,
          firstDueDate: new Date(`${input.firstDueDate}T00:00:00.000Z`),
          remark: input.remark ?? null,
          createdByMemberId: tenant.memberId,
          periods: {
            create: periods.map((p) => ({
              companyId: tenant.companyId,
              seq: p.seq,
              dueDate: new Date(`${p.dueDate}T00:00:00.000Z`),
              amount: p.amount,
            })),
          },
        },
        select: { id: true },
      });
      return this.readPlan(tx, tenant, created.id);
    });
  }

  async deletePlan(tenant: TenantContext, planId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const plan = await tx.incomeExpenditurePlan.findFirst({
        where: { AND: [workStoreWhere(tenant), buildIncomePlanScopeWhere(tenant), { id: planId }] },
        include: { periods: true },
      });
      if (!plan) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '收支计划不存在或超出权限');
      }
      if (plan.auditStatus !== 'PENDING') {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '仅未审核计划可删除');
      }
      const completedStr = sumCompleted(plan.periods);
      if (compareMoney(completedStr, '0.00') !== 0) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '已有完成金额的计划不可删除');
      }
      await tx.incomeExpenditurePlan.update({
        where: { id: planId },
        data: { deletedAt: new Date(), version: { increment: 1 } },
      });
      return { deleted: true };
    });
  }

  async exportPlans(tenant: TenantContext, filters: Omit<IncomePlanListFilters, 'page' | 'pageSize'>) {
    const full = await this.listPlans(tenant, { ...filters, page: 1, pageSize: 10_000 });
    const rows: (string | number)[][] = full.items.map((r) => [
      r.storeName,
      r.planTypeLabel,
      r.kindCode,
      r.reasonText,
      r.relatedPartyLabel,
      String(r.periodCount),
      r.intervalLabel,
      r.totalAmount ?? '',
      r.registrarName,
      r.completedAmount ?? '',
      r.auditLabel,
      r.remark ?? '',
    ]);
    const buffer = buildQftExcelBuffer(
      [
        '店面',
        '计划类型',
        '款项种类',
        '款项原因',
        '款项关联人',
        '合计期数',
        '缴费间隔',
        '计划总金额',
        '录入人员',
        '已完成金额',
        '审核',
        '备注',
      ],
      rows,
      '与房源无关收支计划',
    );
    return { buffer, filename: `与房源无关收支计划_${new Date().toISOString().slice(0, 10)}.xlsx` };
  }

  defaultStoreForCreate(tenant: TenantContext): string {
    return defaultWorkStoreId(tenant);
  }
}

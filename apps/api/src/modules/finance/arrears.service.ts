import { Injectable } from '@nestjs/common';
import { normalizeCoreField3BizMatrix, type ArrearsRecordsQuery, type CoreBizType } from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import {
  arrearsBillHasDepositSignal,
  classifyArrearsCategory,
  evaluateFieldPermissions,
  matchesArrearsCategory,
  matchesArrearsOverdueTerm,
  matchesArrearsRepaymentFilter,
  redactAggregate,
  redactMoney,
  redactText,
  resolveArrearsRepaymentStatus,
  resolveBillAmountVisible,
  resolveFieldVisible,
  sumUnpaidArrearsDebt,
  toMoneyStr,
  type FieldRedactionActor,
  type FieldRedactionSelfMatch,
} from '@mengine/domain-rules';
import { assertStoreIdInTenantScope, buildFinanceBillScopeWhere } from '../../common/data-scope.helper';
import type { TenantContext } from '../../common/tenant.context';
import { workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { isFirstHostingPayableCycleBill } from '../property/hosting-bill-term';

const ARREARS_FIELD_PENDING = '-';
/** 与合同列表导出一致：无电话权限时全遮蔽（非 maskPhone 二次掩码）。 */
const ARREARS_HIDDEN_PHONE = '***********';

type ArrearsBillDb = Prisma.FinanceBillGetPayload<{
  include: {
    store: { select: { storeName: true } };
    housing: {
      select: {
        businessType: true;
        houseCode: true;
        building: true;
        doorNumber: true;
        community: { select: { areaName: true } };
      };
    };
    salesman: { select: { displayName: true } };
    contract: { select: { counterpartyPhoneMasked: true } };
    items: { include: { feeSubject: { select: { subjectName: true } } } };
    flowAllocations: { include: { flow: { select: { transactionAt: true } } } };
  };
}>;

function billSelfMatch(tenant: TenantContext, bill: ArrearsBillDb): FieldRedactionSelfMatch {
  return {
    isSalesman: bill.salesmanMemberId === tenant.memberId,
    isButler: bill.butlerMemberId === tenant.memberId,
    isCreator: false,
  };
}

function coreBizType(value: string | null | undefined): CoreBizType {
  if (value === 'WHOLE' || value === 'JOINT' || value === 'CENTRALIZED') return value;
  return 'WHOLE';
}

function calendarDayInShanghai(value: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(value);
}

function settledAfterOverdue(bill: ArrearsBillDb): boolean {
  if (bill.billStatus !== 'SETTLED') return false;
  if (bill.flowAllocations.length === 0) return bill.isOverdue || bill.overdueDays > 0;
  let lastAt: Date | null = null;
  for (const alloc of bill.flowAllocations) {
    const at = alloc.flow.transactionAt;
    if (!lastAt || at > lastAt) lastAt = at;
  }
  if (!lastAt) return bill.isOverdue || bill.overdueDays > 0;
  const tradeDay = bill.tradeDate.toISOString().slice(0, 10);
  const lastDay = calendarDayInShanghai(lastAt);
  return lastDay > tradeDay;
}

async function loadArrearsRedactionActor(tx: Prisma.TransactionClient, tenant: TenantContext): Promise<FieldRedactionActor> {
  const [companyRule, position] = await Promise.all([
    tx.businessRuleConfig.findFirst({
      where: { companyId: tenant.companyId, ruleDomain: 'CRM_PROTECT', ruleKey: 'RBAC_CORE_FIELDS_CONFIG' },
      select: { rulePayload: true },
    }),
    tenant.positionId
      ? tx.positionRole.findFirst({
          where: { id: tenant.positionId, deletedAt: null },
          select: { corePermissions: true },
        })
      : Promise.resolve(null),
  ]);
  return {
    isSuperManager: tenant.isSuperManager,
    fieldFlags: evaluateFieldPermissions(tenant),
    companyCoreConfig: normalizeCoreField3BizMatrix(companyRule?.rulePayload, 'ALL_TRUE'),
    positionCorePerms: normalizeCoreField3BizMatrix(position?.corePermissions, 'COMPANY_DEFAULT'),
  };
}

function resolveBillAmountVisibleForArrears(
  actor: FieldRedactionActor,
  tenant: TenantContext,
  bill: ArrearsBillDb,
): boolean {
  if (bill.sourceType === 'DEPOSIT_EARNEST') {
    return resolveFieldVisible(actor, {
      party: 'TENANT',
      businessType: coreBizType(bill.housing?.businessType),
      field: 'deposit',
      selfMatch: billSelfMatch(tenant, bill),
    });
  }
  return resolveBillAmountVisible(actor, {
    tradeDirection: bill.tradeDirection,
    hasDepositSignal: arrearsBillHasDepositSignal(bill),
    isFirstHostingPayableCycle: isFirstHostingPayableCycleBill(bill),
    businessType: coreBizType(bill.housing?.businessType),
    selfMatch: billSelfMatch(tenant, bill),
  });
}

function resolveCounterpartyNameVisible(actor: FieldRedactionActor, tenant: TenantContext, bill: ArrearsBillDb): boolean {
  const party = bill.tradeDirection === 'PAYABLE' ? 'LANDLORD' : 'TENANT';
  const flagParty = bill.counterpartyType === 'LANDLORD' ? 'LANDLORD' : bill.counterpartyType === 'TENANT' ? 'TENANT' : party;
  return resolveFieldVisible(actor, {
    party: flagParty,
    businessType: coreBizType(bill.housing?.businessType),
    field: 'name',
    selfMatch: billSelfMatch(tenant, bill),
  });
}

function resolveCounterpartyPhoneVisible(actor: FieldRedactionActor, tenant: TenantContext, bill: ArrearsBillDb): boolean {
  const flagParty = bill.counterpartyType === 'LANDLORD' ? 'LANDLORD' : 'TENANT';
  return resolveFieldVisible(actor, {
    party: flagParty,
    businessType: coreBizType(bill.housing?.businessType),
    field: 'phone',
    selfMatch: billSelfMatch(tenant, bill),
  });
}

function statMonthRange(statMonth: string): { gte: Date; lt: Date } {
  const year = Number(statMonth.slice(0, 4));
  const monthIndex = Number(statMonth.slice(5, 7));
  const start = new Date(`${statMonth}-01T00:00:00.000Z`);
  const nextMonth =
    monthIndex === 12
      ? `${year + 1}-01-01`
      : `${year}-${String(monthIndex + 1).padStart(2, '0')}-01`;
  return { gte: start, lt: new Date(`${nextMonth}T00:00:00.000Z`) };
}

function isBillEligibleForArrears(bill: ArrearsBillDb): boolean {
  const statusInput = {
    billStatus: bill.billStatus,
    isBadDebt: bill.isBadDebt,
    debtAmount: toMoneyStr(bill.debtAmount),
    settledAfterOverdue: settledAfterOverdue(bill),
  };
  return resolveArrearsRepaymentStatus(statusInput) != null;
}

function counterpartyPhoneForArrears(masked: string | null | undefined, phoneVisible: boolean): string | null {
  if (masked == null || masked.trim() === '') return null;
  if (phoneVisible) return masked;
  return ARREARS_HIDDEN_PHONE;
}

function serializeArrearsRecord(
  bill: ArrearsBillDb,
  amountVisible: boolean,
  nameVisible: boolean,
  phoneVisible: boolean,
) {
  const repaymentStatus = resolveArrearsRepaymentStatus({
    billStatus: bill.billStatus,
    isBadDebt: bill.isBadDebt,
    debtAmount: toMoneyStr(bill.debtAmount),
    settledAfterOverdue: settledAfterOverdue(bill),
  });
  const remark = bill.badDebtRemark || bill.items.find((it) => it.remark)?.remark || null;
  return {
    id: bill.id,
    billCode: bill.billCode,
    version: bill.version,
    storeId: bill.storeId,
    houseCode: bill.houseCodeSnapshot || bill.housing?.houseCode || null,
    storeName: bill.store?.storeName ?? null,
    areaName: bill.housing?.community?.areaName ?? null,
    propertyAddressSnapshot: bill.propertyAddressSnapshot,
    buildingName: bill.housing?.building ?? ARREARS_FIELD_PENDING,
    doorNumber: bill.housing?.doorNumber ?? ARREARS_FIELD_PENDING,
    counterpartyName: redactText(bill.counterpartyName, nameVisible, 'name') ?? bill.counterpartyName,
    counterpartyType: bill.counterpartyType,
    counterpartyPhone: counterpartyPhoneForArrears(bill.contract?.counterpartyPhoneMasked ?? null, phoneVisible),
    tradeDate: bill.tradeDate.toISOString().slice(0, 10),
    receivableAmount: redactMoney(bill.receivableAmount, amountVisible) ?? '0.00',
    realAmount: redactMoney(bill.realAmount, amountVisible) ?? '0.00',
    debtAmount: redactMoney(bill.debtAmount, amountVisible) ?? '0.00',
    lateFeeAmount: redactMoney(bill.lateFeeAmount, amountVisible) ?? '0.00',
    billTerm: bill.billTerm,
    billPeriodStart: bill.billPeriodStart?.toISOString().slice(0, 10) ?? null,
    billPeriodEnd: bill.billPeriodEnd?.toISOString().slice(0, 10) ?? null,
    businessType: bill.housing?.businessType ?? null,
    salesmanName: bill.salesman?.displayName ?? null,
    sourceType: bill.sourceType,
    syncStatus: bill.syncStatus,
    isFrozen: bill.isFrozen,
    remark: bill.badDebtRemark,
    repaymentDeadline: ARREARS_FIELD_PENDING,
    arrearsRemark: remark,
    entryClerk: ARREARS_FIELD_PENDING,
    repaymentStatus,
    tradeDirection: bill.tradeDirection,
    isOverdue: bill.isOverdue,
    overdueDays: bill.overdueDays,
    isBadDebt: bill.isBadDebt,
    billStatus: bill.billStatus,
    category: classifyArrearsCategory(bill),
    amountVisible,
  };
}

type LegacyArrearsRedactItem = {
  id?: string;
  receivableAmount: string;
  realAmount: string;
  debtAmount: string;
  counterpartyName: string;
};

/** 旧欠款接口脱敏：保持响应字段名不变。 */
export async function redactLegacyArrearsPayload<T extends LegacyArrearsRedactItem>(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  payload: {
    summary: {
      totalCount: number;
      arrearageMoney: string;
      realPayMoney: string;
      restTotalMoney: string;
      overdueBuckets: { d1_3: number; d4_7: number; d8_15: number; d15plus: number };
    };
    items: T[];
  },
  bills: ArrearsBillDb[],
): Promise<typeof payload> {
  const actor = await loadArrearsRedactionActor(tx, tenant);
  const billById = new Map(bills.map((b) => [b.id, b]));
  const visibilities: boolean[] = [];
  const items = payload.items.map((item, index) => {
    const raw = bills[index] ?? billById.get((item as { id?: string }).id ?? '');
    if (!raw) return item;
    const amountVisible = resolveBillAmountVisibleForArrears(actor, tenant, raw);
    const nameVisible = resolveCounterpartyNameVisible(actor, tenant, raw);
    visibilities.push(amountVisible);
    return {
      ...item,
      counterpartyName: redactText(item.counterpartyName, nameVisible, 'name') ?? item.counterpartyName,
      receivableAmount: redactMoney(item.receivableAmount, amountVisible) ?? item.receivableAmount,
      realAmount: redactMoney(item.realAmount, amountVisible) ?? item.realAmount,
      debtAmount: redactMoney(item.debtAmount, amountVisible) ?? item.debtAmount,
    };
  });

  const allAmountVisible = visibilities.length > 0 && visibilities.every(Boolean);
  const summary = {
    ...payload.summary,
    arrearageMoney: redactAggregate(
      bills.map((b, i) => ({
        amount: payload.items[i]?.receivableAmount ?? toMoneyStr(b.receivableAmount),
        visible: visibilities[i] ?? false,
      })),
    ),
    realPayMoney: redactAggregate(
      bills.map((b, i) => ({
        amount: payload.items[i]?.realAmount ?? toMoneyStr(b.realAmount),
        visible: visibilities[i] ?? false,
      })),
    ),
    restTotalMoney: allAmountVisible
      ? payload.summary.restTotalMoney
      : redactAggregate(
          bills.map((b, i) => ({
            amount: payload.items[i]?.debtAmount ?? toMoneyStr(b.debtAmount),
            visible: visibilities[i] ?? false,
          })),
        ),
  };
  return { summary, items };
}

@Injectable()
export class ArrearsService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private billInclude = {
    store: { select: { storeName: true } },
    housing: {
      select: {
        businessType: true,
        houseCode: true,
        building: true,
        doorNumber: true,
        community: { select: { areaName: true } },
      },
    },
    salesman: { select: { displayName: true } },
    contract: { select: { counterpartyPhoneMasked: true } },
    items: { include: { feeSubject: { select: { subjectName: true } } } },
    flowAllocations: { include: { flow: { select: { transactionAt: true } } } },
  } satisfies Prisma.FinanceBillInclude;

  async listArrearsRecords(tenant: TenantContext, query: ArrearsRecordsQuery) {
    if (query.storeId) {
      assertStoreIdInTenantScope(tenant, query.storeId);
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const identity = query.counterpartyIdentity || undefined;
      const bills = await tx.financeBill.findMany({
        where: {
          AND: [
            workStoreWhere(tenant),
            buildFinanceBillScopeWhere(tenant),
            { deletedAt: null, billStatus: { not: 'CANCELLED' } },
            ...(query.storeId ? [{ storeId: query.storeId }] : []),
            ...(identity ? [{ counterpartyType: identity }] : []),
            ...(query.statMonth ? [{ tradeDate: statMonthRange(query.statMonth) }] : []),
          ],
        },
        include: this.billInclude,
        orderBy: [{ overdueDays: 'desc' }, { tradeDate: 'asc' }],
      });

      const actor = await loadArrearsRedactionActor(tx, tenant);
      const keyword = query.keyword?.trim().toLowerCase() ?? '';
      const filtered = bills.filter((bill) => {
        if (!matchesArrearsCategory(query.category, bill)) return false;
        if (!isBillEligibleForArrears(bill)) return false;
        const statusInput = {
          billStatus: bill.billStatus,
          isBadDebt: bill.isBadDebt,
          debtAmount: toMoneyStr(bill.debtAmount),
          settledAfterOverdue: settledAfterOverdue(bill),
        };
        if (!matchesArrearsRepaymentFilter(query.repaymentFilter, statusInput)) return false;
        if (!matchesArrearsOverdueTerm(query.overdueTerm, bill)) return false;
        if (keyword) {
          const nameVisible = resolveCounterpartyNameVisible(actor, tenant, bill);
          const phoneVisible = resolveCounterpartyPhoneVisible(actor, tenant, bill);
          const hit =
            bill.billCode.toLowerCase().includes(keyword) ||
            (nameVisible && bill.counterpartyName.toLowerCase().includes(keyword)) ||
            (bill.propertyAddressSnapshot || '').toLowerCase().includes(keyword) ||
            (phoneVisible &&
              (bill.contract?.counterpartyPhoneMasked || '').toLowerCase().includes(keyword));
          if (!hit) return false;
        }
        return true;
      });

      const total = filtered.length;
      const start = (query.page - 1) * query.pageSize;
      const pageBills = filtered.slice(start, start + query.pageSize);
      const rows = pageBills.map((bill) => {
        const amountVisible = resolveBillAmountVisibleForArrears(actor, tenant, bill);
        const nameVisible = resolveCounterpartyNameVisible(actor, tenant, bill);
        const phoneVisible = resolveCounterpartyPhoneVisible(actor, tenant, bill);
        return serializeArrearsRecord(bill, amountVisible, nameVisible, phoneVisible);
      });

      const summaryRows = filtered.map((bill) => {
        const amountVisible = resolveBillAmountVisibleForArrears(actor, tenant, bill);
        const repaymentStatus = resolveArrearsRepaymentStatus({
          billStatus: bill.billStatus,
          isBadDebt: bill.isBadDebt,
          debtAmount: toMoneyStr(bill.debtAmount),
          settledAfterOverdue: settledAfterOverdue(bill),
        });
        return {
          debtAmount: amountVisible ? toMoneyStr(bill.debtAmount) : redactMoney(bill.debtAmount, false),
          repaymentStatus,
          amountVisible,
        };
      });
      const anyHidden = summaryRows.some((r) => !r.amountVisible);
      const unpaidDebtTotal = anyHidden
        ? redactAggregate(
            filtered.map((bill, i) => ({
              amount: toMoneyStr(bill.debtAmount),
              visible: summaryRows[i]?.amountVisible ?? false,
            })),
          )
        : sumUnpaidArrearsDebt(
            summaryRows.map((r) => ({
              debtAmount: typeof r.debtAmount === 'string' ? r.debtAmount : '0.00',
              repaymentStatus: r.repaymentStatus,
            })),
          );

      return {
        summary: {
          totalCount: total,
          unpaidDebtTotal,
        },
        items: rows,
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  async exportArrearsRecords(tenant: TenantContext, query: ArrearsRecordsQuery) {
    const full = await this.listArrearsRecords(tenant, { ...query, page: 1, pageSize: 5000 });
    const headers = [
      '房源编号',
      '店面',
      '区域',
      '物业地址',
      '座栋',
      '门牌号',
      '姓名',
      '身份',
      '电话',
      '欠款时间',
      '欠款总金额',
      '剩余欠款',
      '还款期限',
      '欠款说明',
      '录入人员',
      '还款状态',
    ];
    const identityText = (code: string) => {
      if (code === 'TENANT') return '租客';
      if (code === 'LANDLORD') return '房东';
      return '其他';
    };
    const statusText = (code: string | null) => {
      if (code === 'UNPAID') return '未还';
      if (code === 'SETTLED') return '已还完';
      if (code === 'BAD_DEBT') return '坏账';
      return '';
    };
    const rows = full.items.map((r) => [
      r.houseCode || '',
      r.storeName || '',
      r.areaName || '',
      r.propertyAddressSnapshot || '',
      r.buildingName || ARREARS_FIELD_PENDING,
      r.doorNumber || ARREARS_FIELD_PENDING,
      r.counterpartyName || '',
      identityText(r.counterpartyType),
      r.counterpartyPhone || '',
      r.tradeDate,
      r.receivableAmount === null ? '' : r.receivableAmount,
      r.debtAmount === null ? '' : r.debtAmount,
      r.repaymentDeadline,
      r.arrearsRemark || '',
      r.entryClerk,
      statusText(r.repaymentStatus),
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      filename: `欠款统计明细_${stamp}.xlsx`,
      headers,
      rows,
      summaryUnpaid: full.summary.unpaidDebtTotal,
    };
  }
}

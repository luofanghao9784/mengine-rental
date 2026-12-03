import { CORE_BIZ_TYPES, type CoreBizType } from '@mengine/contracts';
import {
  evaluateFieldPermissions,
  maskPersonName,
  redactMoney,
  resolveBillAmountVisible,
  resolveFieldVisible,
  type FieldRedactionActor,
  type FieldRedactionSelfMatch,
} from '@mengine/domain-rules';
import type { AuditTodoAlert, Prisma } from '@mengine/database';
import type { TenantContext } from '../../common/tenant.context';
import { isFirstHostingPayableCycleBill } from '../property/hosting-bill-term';
import { loadCoreFieldAccessContext } from '../property/property-registration.service';

export const roomTenantNameSelect = {
  businessType: true,
  creatorMemberId: true,
  salesmanMemberId: true,
  butlerMemberId: true,
} satisfies Prisma.RoomSelect;

export const financeBillNameRelations = {
  room: { select: roomTenantNameSelect },
  housing: { select: { businessType: true } },
} satisfies Prisma.FinanceBillInclude;

export const financeBillNameSelect = {
  counterpartyType: true,
  counterpartyName: true,
  ledgerBusinessType: true,
  ...financeBillNameRelations,
} satisfies Prisma.FinanceBillSelect;

export type FinanceBillNameShape = Prisma.FinanceBillGetPayload<{ select: typeof financeBillNameSelect }>;

type RoomTenantNameTarget = Prisma.RoomGetPayload<{ select: typeof roomTenantNameSelect }>;

function resolveRoomTenantNameVisible(
  actor: FieldRedactionActor,
  businessType: CoreBizType,
  selfMatch?: FieldRedactionSelfMatch,
): boolean {
  return resolveFieldVisible(actor, { party: 'TENANT', businessType, field: 'name', selfMatch });
}

export function resolveTenantNameVisible(
  actor: FieldRedactionActor,
  tenant: Pick<TenantContext, 'memberId'>,
  room: RoomTenantNameTarget | null,
  fallbackBusinessType: CoreBizType,
): boolean {
  return resolveRoomTenantNameVisible(actor, room?.businessType ?? fallbackBusinessType, room ? {
    isCreator: room.creatorMemberId === tenant.memberId,
    isSalesman: room.salesmanMemberId === tenant.memberId,
    isButler: room.butlerMemberId === tenant.memberId,
  } : undefined);
}

function canViewAllTenantNames(actor: FieldRedactionActor): boolean {
  return CORE_BIZ_TYPES.every(({ key }) => resolveRoomTenantNameVisible(actor, key));
}

export function isFinanceBillNameVisible(
  actor: FieldRedactionActor,
  tenant: Pick<TenantContext, 'memberId'>,
  bill: FinanceBillNameShape,
): boolean {
  if (bill.counterpartyType !== 'TENANT') return true;
  const businessType = bill.room?.businessType ?? bill.housing?.businessType ?? bill.ledgerBusinessType;
  // 无法推断历史手工账单的业务类型，只有各类姓名均可见时才放出全名。
  return businessType
    ? resolveTenantNameVisible(actor, tenant, bill.room, businessType)
    : canViewAllTenantNames(actor);
}

export function redactFinanceBillName(
  actor: FieldRedactionActor,
  tenant: Pick<TenantContext, 'memberId'>,
  bill: FinanceBillNameShape,
): string {
  return !bill.counterpartyName || isFinanceBillNameVisible(actor, tenant, bill)
    ? bill.counterpartyName
    : maskPersonName(bill.counterpartyName);
}

/** 关键词只匹配可见姓名，避免从列表、条数或导出结果反推受保护的姓名。 */
export function financeBillNameSearchScope(
  actor: FieldRedactionActor,
  tenant: Pick<TenantContext, 'memberId'>,
): Prisma.FinanceBillWhereInput {
  if (actor.isSuperManager) return {};

  // 流水搜索也会对这份条件取反；未分配的房间人员应判为不匹配，而非 SQL UNKNOWN。
  const roomMemberMatch = { equals: tenant.memberId, not: null };
  const visibleRooms: Prisma.RoomWhereInput[] = [];
  const visibleWithoutRoom: Prisma.FinanceBillWhereInput[] = [];
  for (const { key: businessType } of CORE_BIZ_TYPES) {
    if (resolveRoomTenantNameVisible(actor, businessType)) {
      visibleRooms.push({ businessType });
      visibleWithoutRoom.push({ housing: { is: { businessType } } });
      visibleWithoutRoom.push({ housing: { is: null }, ledgerBusinessType: { equals: businessType, not: null } });
      continue;
    }
    if (resolveRoomTenantNameVisible(actor, businessType, { isCreator: true })) {
      visibleRooms.push({ businessType, creatorMemberId: roomMemberMatch });
    }
    if (resolveRoomTenantNameVisible(actor, businessType, { isSalesman: true })) {
      visibleRooms.push({ businessType, salesmanMemberId: roomMemberMatch });
    }
    if (resolveRoomTenantNameVisible(actor, businessType, { isButler: true })) {
      visibleRooms.push({ businessType, butlerMemberId: roomMemberMatch });
    }
  }
  if (canViewAllTenantNames(actor)) {
    visibleWithoutRoom.push({ housing: { is: null }, ledgerBusinessType: null });
  }
  return {
    OR: [
      { counterpartyType: { not: 'TENANT' } },
      ...(visibleRooms.length > 0 ? [{ room: { is: { OR: visibleRooms } } }] : []),
      ...(visibleWithoutRoom.length > 0 ? [{ room: { is: null }, OR: visibleWithoutRoom }] : []),
    ],
  };
}

type FinanceBillAlert = Pick<AuditTodoAlert, 'id' | 'entityType' | 'entityId' | 'alertType' | 'summaryText'>;

/** 告警可在账单软删除后继续读取，按当前读取人的字段权限投影历史标题。 */
export async function loadFinanceBillAlertTitles(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  alerts: readonly FinanceBillAlert[],
  redactionActor?: FieldRedactionActor,
): Promise<Map<string, string>> {
  const billAlerts = alerts.filter((a) => a.entityType === 'FinanceBill' &&
    (a.alertType === 'BILL_AMOUNT_MODIFIED' || a.alertType === 'BILL_DELETED'));
  if (tenant.isSuperManager || billAlerts.length === 0) return new Map();

  const [actor, bills] = await Promise.all([
    redactionActor ?? loadFinanceRedactionActor(tx, tenant),
    tx.financeBill.findMany({
      where: { id: { in: billAlerts.map((a) => a.entityId) } },
      select: { id: true, billCode: true, ...financeBillNameSelect },
    }),
  ]);
  const billsById = new Map(bills.map((bill) => [bill.id, bill]));
  return new Map(billAlerts.map((alert) => [
    alert.id,
    redactFinanceBillAlertTitle(actor, tenant, alert, billsById.get(alert.entityId)),
  ]));
}

function redactFinanceBillAlertTitle(
  actor: FieldRedactionActor,
  tenant: Pick<TenantContext, 'memberId'>,
  alert: FinanceBillAlert,
  bill: (FinanceBillNameShape & { billCode: string }) | undefined,
): string {
  const isDelete = alert.alertType === 'BILL_DELETED';
  const action = isDelete ? '高敏操作：账单已被删除作废' : '账单应收金额已修改';
  if (!bill) return action;
  if (isFinanceBillNameVisible(actor, tenant, bill)) return alert.summaryText;

  const prefix = `${isDelete ? '高敏操作：' : ''}账单 ${bill.billCode} (`;
  const originalName = prefix + bill.counterpartyName;
  const nameEnd = isDelete ? ' ¥' : ') 应收金额由 ¥';
  if (!alert.summaryText.startsWith(originalName + nameEnd)) return `${action}（${bill.billCode}）`;
  const displayName = redactFinanceBillName(actor, tenant, bill);
  const suffix = alert.summaryText.slice(originalName.length);
  const noteMarker = isDelete ? '，原因：' : '，备注：';
  const noteStart = suffix.indexOf(noteMarker);
  if (noteStart < 0 || !bill.counterpartyName) return prefix + displayName + suffix;
  const noteOffset = noteStart + noteMarker.length;
  const escapedName = bill.counterpartyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return prefix + displayName + suffix.slice(0, noteOffset) +
    suffix.slice(noteOffset).replace(new RegExp(escapedName, 'giu'), () => displayName);
}

export const ONLINE_COLLECTION_REMARK_PREFIX = '【应收账单】';
const ONLINE_COLLECTION_REMARK_LEAD = /^【应收账单】\d{4}-\d{2}-\d{2}收取/u;
const ONLINE_COLLECTION_REMARK_AMOUNT = /^-?\d+\.\d{2}元,/u;

/** 还原姓名位置上未改动的导出掩码；原样导回时返回 null，不写入。 */
export function restoreImportedOnlineCollectionRemark(
  importedRemark: string,
  storedRemark: string,
  bills: Iterable<Pick<FinanceBillNameShape, 'counterpartyType' | 'counterpartyName'>>,
): string | null {
  const storedLead = storedRemark.match(ONLINE_COLLECTION_REMARK_LEAD)?.[0];
  const importedLead = importedRemark.match(ONLINE_COLLECTION_REMARK_LEAD)?.[0];
  if (!storedLead || !importedLead) return importedRemark;

  const importedBody = importedRemark.slice(importedLead.length);
  for (const { counterpartyType, counterpartyName: name } of bills) {
    if (counterpartyType !== 'TENANT' || !name || !storedRemark.startsWith(name, storedLead.length)) continue;
    const maskedName = maskPersonName(name);
    if (maskedName === name || !importedBody.startsWith(maskedName)) continue;
    const suffix = importedBody.slice(maskedName.length);
    const restored = importedLead + name + suffix;
    if (restored === storedRemark.trim()) return null;
    // 用紧随姓名的金额识别完整占位；不能把编辑过的姓名当成原掩码。
    if (ONLINE_COLLECTION_REMARK_AMOUNT.test(suffix)) return restored;
  }
  return importedRemark;
}

export function redactOnlineCollectionRemark(
  remark: string | null | undefined,
  actor: FieldRedactionActor,
  tenant: Pick<TenantContext, 'memberId'>,
  bills: Iterable<FinanceBillNameShape>,
): string | null {
  if (!remark) return remark ?? null;
  const lead = remark.match(ONLINE_COLLECTION_REMARK_LEAD)?.[0];
  if (!lead) return remark;
  for (const bill of bills) {
    const name = bill.counterpartyName;
    if (name && remark.startsWith(name, lead.length)) {
      const displayName = redactFinanceBillName(actor, tenant, bill);
      if (displayName !== name) return lead + displayName + remark.slice(lead.length + name.length);
    }
  }
  return remark;
}

/** 只对能核对姓名位置的系统备注补充匹配，包括曾把掩码存回的历史备注。 */
export function matchesRestrictedOnlineCollectionRemark(
  remark: string | null,
  lowercaseKeyword: string,
  actor: FieldRedactionActor,
  tenant: Pick<TenantContext, 'memberId'>,
  bills: readonly FinanceBillNameShape[],
): boolean {
  const lead = remark?.match(ONLINE_COLLECTION_REMARK_LEAD)?.[0];
  if (!remark || !lead) return false;

  const hiddenNames = [...new Set(bills
    .filter((bill) => bill.counterpartyName && !isFinanceBillNameVisible(actor, tenant, bill))
    .map((bill) => bill.counterpartyName))];
  const body = remark.slice(lead.length);
  if (!hiddenNames.some((name) => {
    const maskedName = maskPersonName(name);
    return body.startsWith(name) ||
      (body.startsWith(maskedName) && ONLINE_COLLECTION_REMARK_AMOUNT.test(body.slice(maskedName.length)));
  })) return false;

  const display = redactOnlineCollectionRemark(remark, actor, tenant, bills);
  // 编辑尾文可能重复写入隐藏姓名。分段匹配，避免匹配姓名本身或跨过姓名拼出新的命中。
  const namePattern = new RegExp(hiddenNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu');
  return display?.split(namePattern).some((part) => part.toLowerCase().includes(lowercaseKeyword)) ?? false;
}

/**
 * 账单金额遮蔽的唯一判定形状。列表、明细视图、账单详情、汇总和导出都只认这一份。
 * 这里只解析「押金信号 / 托管首期 / 业务类型 / 本人匹配」，可见性本身交给 resolveBillAmountVisible。
 */
export type FinanceBillRedactionShape = {
  id: string;
  tradeDirection: string;
  sourceType?: string;
  billTerm?: string | null;
  salesmanMemberId?: string | null;
  butlerMemberId?: string | null;
  housing?: { businessType: string } | null;
  items?: Array<{
    level2Code?: string | null;
    remark?: string | null;
    couponMoney?: { toString(): string } | null;
    earnestMoney?: { toString(): string } | null;
    discountMoney?: { toString(): string } | null;
    feeSubject?: { subjectName?: string | null } | null;
  }>;
};

export function billSelfMatch(
  tenant: TenantContext,
  bill: { salesmanMemberId?: string | null; butlerMemberId?: string | null },
) {
  return {
    isSalesman: Boolean(bill.salesmanMemberId && bill.salesmanMemberId === tenant.memberId),
    isButler: Boolean(bill.butlerMemberId && bill.butlerMemberId === tenant.memberId),
  };
}

export function resolveBillBusinessType(bill: FinanceBillRedactionShape): CoreBizType {
  const raw = bill.housing?.businessType;
  if (raw === 'CENTRALIZED' || raw === 'WHOLE' || raw === 'JOINT') return raw;
  return 'WHOLE';
}

export function hasBillDepositSignal(bill: FinanceBillRedactionShape): boolean {
  if (bill.sourceType === 'DEPOSIT_EARNEST') return true;
  if (isFirstHostingPayableCycleBill(bill)) return true;
  if (typeof bill.billTerm === 'string' && bill.billTerm.startsWith('1/')) return true;
  return (
    Array.isArray(bill.items) &&
    bill.items.some(
      (it) =>
        it.level2Code === 'deposit' ||
        Boolean(it.level2Code && it.level2Code.toLowerCase().includes('deposit')) ||
        Boolean(it.feeSubject?.subjectName && it.feeSubject.subjectName.includes('押')) ||
        Boolean(it.remark && it.remark.includes('押')),
    )
  );
}

/**
 * 「汇总」视图口径在 #31 已审核，这里是它的唯一实现，所有账单金额出口都调用本函数。
 * 定金账单按租客押金口径判断；其余按交易方向、押金信号、托管首期和本人匹配判断。
 */
export function resolveFinanceBillAmountVisible(
  actor: FieldRedactionActor,
  tenant: TenantContext,
  bill: FinanceBillRedactionShape,
): boolean {
  const businessType = resolveBillBusinessType(bill);
  if (bill.sourceType === 'DEPOSIT_EARNEST') {
    return resolveBillAmountVisible(actor, {
      tradeDirection: 'RECEIVABLE',
      hasDepositSignal: true,
      isFirstHostingPayableCycle: false,
      businessType,
      selfMatch: billSelfMatch(tenant, bill),
    });
  }
  return resolveBillAmountVisible(actor, {
    tradeDirection: bill.tradeDirection === 'PAYABLE' ? 'PAYABLE' : 'RECEIVABLE',
    hasDepositSignal: hasBillDepositSignal(bill),
    isFirstHostingPayableCycle: isFirstHostingPayableCycleBill(bill),
    businessType,
    selfMatch: billSelfMatch(tenant, bill),
  });
}

/** 单个金额出口的唯一写法：不可见一律字符串占位，可见且为空时按 0.00 处理。 */
export function redactBillAmount(value: string, amountVisible: boolean): string {
  return redactMoney(value, amountVisible) ?? redactMoney('0', amountVisible)!;
}

/** 账单行上的四个金额字段统一按同一判定遮蔽。 */
export function redactBillAmounts<
  T extends {
    receivableAmount: string;
    realAmount: string;
    debtAmount: string;
    lateFeeAmount: string;
  },
>(bill: T, amountVisible: boolean): T {
  return {
    ...bill,
    receivableAmount: redactBillAmount(bill.receivableAmount, amountVisible),
    realAmount: redactBillAmount(bill.realAmount, amountVisible),
    debtAmount: redactBillAmount(bill.debtAmount, amountVisible),
    lateFeeAmount: redactBillAmount(bill.lateFeeAmount, amountVisible),
  };
}

/** 构造字段遮蔽 actor。以前在 service 里重复了五份，现在统一从这里取。 */
export async function loadFinanceRedactionActor(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
): Promise<FieldRedactionActor> {
  const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
  return {
    isSuperManager: tenant.isSuperManager,
    fieldFlags: evaluateFieldPermissions(tenant),
    companyCoreConfig: coreCtx.companyCoreConfig,
    positionCorePerms: coreCtx.positionCorePerms,
  };
}

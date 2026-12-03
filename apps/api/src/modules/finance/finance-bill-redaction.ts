import { CORE_BIZ_TYPES, ERROR_CODES, type CoreBizType } from '@mengine/contracts';
import { HttpStatus } from '@nestjs/common';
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
import { DomainHttpException } from '../../common/http-envelope';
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
  return prefix + displayName + suffix.slice(0, noteOffset) +
    suffix.slice(noteOffset).replace(tenantMentionPattern(bill.counterpartyName), () => displayName);
}

export type FlowRemark = {
  remark: string | null;
  remarkTenantName: string | null;
  remarkTemplate: string | null;
};

export function canViewFlowRemarkName(
  actor: FieldRedactionActor,
  tenant: Pick<TenantContext, 'memberId'>,
  bills: readonly FinanceBillNameShape[],
): boolean {
  return actor.isSuperManager || (bills.length > 0 && bills.every((bill) => isFinanceBillNameVisible(actor, tenant, bill)));
}

/** %n 是独立的姓名字段，%% 是员工文字中的百分号。 */
export function quoteFlowRemarkText(text: string): string {
  return text.replaceAll('%', '%%');
}

function flowRemarkParts(template: string): string[] {
  const parts = [''];
  for (const [token] of template.matchAll(/%n|%%|[^%]+|%/g)) {
    if (token === '%n') parts.push('');
    else parts[parts.length - 1] += token === '%%' ? '%' : token;
  }
  return parts;
}

/** 独立姓名槽以外，员工还可能在尾文中再次手填同一姓名。 */
function tenantMentionPattern(name: string): RegExp {
  return new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
}

export function projectFlowRemark(flow: FlowRemark, nameVisible: boolean): string | null {
  const { remark, remarkTenantName: name } = flow;
  if (nameVisible || name === null) return remark;
  const template = flowRemarkEditTemplate(flow, false);
  return name && template !== null ? flowRemarkParts(template).join(maskPersonName(name)) : null;
}

// 姓名引用保存原模板片段：可能是 %n，也可能是员工再次手填的、大小写不同的同名文字。
type FlowRemarkSegment = { text: string; savedReference?: string };

function flowRemarkSegments(template: string, name: string, nameVisible: boolean): FlowRemarkSegment[] {
  const segments: FlowRemarkSegment[] = [];
  const displayName = nameVisible ? name : maskPersonName(name);
  const mention = tenantMentionPattern(name);
  for (const [index, part] of flowRemarkParts(template).entries()) {
    if (index > 0) segments.push({ text: displayName, savedReference: '%n' });
    let start = 0;
    if (!nameVisible) {
      for (const match of part.matchAll(mention)) {
        if (match.index > start) segments.push({ text: part.slice(start, match.index) });
        segments.push({ text: displayName, savedReference: quoteFlowRemarkText(match[0]) });
        start = match.index + match[0].length;
      }
    }
    if (start < part.length) segments.push({ text: part.slice(start) });
  }
  return segments;
}

export function flowRemarkEditTemplate(flow: FlowRemark, nameVisible: boolean): string | null {
  if (flow.remarkTemplate === null || !flow.remarkTenantName || nameVisible) return flow.remarkTemplate;
  return flowRemarkSegments(flow.remarkTemplate, flow.remarkTenantName, false)
    .map(({ text, savedReference }) => savedReference === undefined ? quoteFlowRemarkText(text) : '%n').join('');
}

// 两边使用相同的比较单位，避免姓名里的数字、空格被对齐到另一侧的金额或日期。
// 外观相同的普通文字也按同一单位比较，但它本身不携带姓名引用。
function flowRemarkUnits(text: string, displayName: string): string[] {
  const units: string[] = [];
  for (const [index, part] of text.split(displayName).entries()) {
    if (index > 0) units.push(displayName);
    units.push(...part);
  }
  return units;
}

/** 只复制原模板中对齐的引用。匹配数相同时，优先保留连在一起的上下文。 */
function editFlowRemarkText(template: string, name: string, nameVisible: boolean, cell: string): string {
  const displayName = nameVisible ? name : maskPersonName(name);
  if (!cell.includes(displayName)) return quoteFlowRemarkText(cell);
  const segments = flowRemarkSegments(template, name, nameVisible);
  const units = segments.flatMap((segment) => segment.savedReference === undefined
    ? flowRemarkUnits(segment.text, displayName).map((text): FlowRemarkSegment => ({ text }))
    : [segment]);
  const uploaded = flowRemarkUnits(cell, displayName);
  // 一个匹配的权重大于所有可能的分段扣分，因而只在同长度的公共子序列间比较段数。
  const weight = Math.min(units.length, uploaded.length) + 1;
  const scores = Array.from({ length: units.length + 1 }, () => new Uint32Array(uploaded.length + 1));
  const runs = Array.from({ length: units.length + 1 }, () => new Uint16Array(uploaded.length + 1));
  for (let i = units.length - 1; i >= 0; i--) {
    for (let j = uploaded.length - 1; j >= 0; j--) {
      const run = units[i].text === uploaded[j] ? 1 + runs[i + 1][j + 1] : 0;
      runs[i][j] = run;
      const matched = run ? scores[i + run][j + run] + run * weight - 1 : 0;
      scores[i][j] = Math.max(matched, scores[i + 1][j], scores[i][j + 1]);
    }
  }

  const next = uploaded.map(quoteFlowRemarkText);
  let i = 0;
  let j = 0;
  while (i < units.length && j < uploaded.length) {
    const run = runs[i][j];
    if (run && scores[i][j] === scores[i + run][j + run] + run * weight - 1) {
      for (let offset = 0; offset < run; offset++) {
        next[j + offset] = units[i + offset].savedReference ?? next[j + offset];
      }
      i += run;
      j += run;
    } else if (scores[i][j] === scores[i + 1][j]) {
      i++;
    } else {
      j++;
    }
  }
  return next.join('');
}

export function importedFlowRemark(
  flow: FlowRemark, nameVisible: boolean, cell: string,
): Pick<FlowRemark, 'remark' | 'remarkTemplate'> | null {
  const name = flow.remarkTenantName;
  if (nameVisible && name && cell !== flow.remark?.trim()) {
    const masked = (projectFlowRemark(flow, false) ?? '').trim();
    // 受限导出的报表也可能交由有权限的员工原样导回或追加。
    if (masked && cell.startsWith(masked)) nameVisible = false;
  }
  const display = projectFlowRemark(flow, nameVisible) ?? '';
  if (cell === display.trim()) return null;
  if (name === null) return { remark: cell.slice(0, 255), remarkTemplate: null };
  if (!name || flow.remarkTemplate === null) {
    if (nameVisible) return { remark: cell.slice(0, 255), remarkTemplate: null };
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '历史系统备注无法确定姓名，请由可查看姓名的员工编辑');
  }

  const source = flow.remarkTemplate;
  // 每个数据库字符最多占两个 UTF-16 单元，在分配对齐矩阵前拒绝过大的单元格。
  if (cell.length > 255 * 2) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '流水备注不能超过255字');
  }
  const next = cell.startsWith(display)
    ? source + quoteFlowRemarkText(cell.slice(display.length))
    : editFlowRemarkText(source, name, nameVisible, cell);
  const remark = flowRemarkParts(next).join(name);
  if (Array.from(remark).length > 255) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '流水备注不能超过255字');
  }
  return remark === flow.remark && next === source ? null : { remark, remarkTemplate: next };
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

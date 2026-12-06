import { CORE_BIZ_TYPES, ERROR_CODES, type CoreBizType } from '@mengine/contracts';
import { HttpStatus } from '@nestjs/common';
import {
  evaluateFieldPermissions,
  maskPersonName,
  REDACTED_MONEY,
  redactMoney,
  redactSettlementCommentNumbers,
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

/** 读出和导回流水备注时，对每张关联账单使用相同的姓名和金额权限输入。 */
export const flowRemarkBillSelect = {
  ...financeBillNameSelect,
  id: true,
  tradeDirection: true,
  sourceType: true,
  billTerm: true,
  salesmanMemberId: true,
  butlerMemberId: true,
  items: { select: { level2Code: true, remark: true, feeSubject: { select: { subjectName: true } } } },
} satisfies Prisma.FinanceBillSelect;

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
  fallbackBusinessType?: CoreBizType | null,
): boolean {
  const businessType = room?.businessType ?? fallbackBusinessType;
  // 无法确定业务类型时，只有各类姓名均可见才放出全名。
  if (!businessType) return canViewAllTenantNames(actor);
  return resolveRoomTenantNameVisible(actor, businessType, room ? {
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
  return resolveTenantNameVisible(actor, tenant, bill.room, bill.housing?.businessType ?? bill.ledgerBusinessType);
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
type FinanceBillAlertProjection = { summaryText: string; amountVisible: boolean };

/** 告警可在账单软删除后继续读取，按当前读取人的字段权限投影历史快照。 */
export async function loadFinanceBillAlertProjections(
  tx: Prisma.TransactionClient,
  tenant: TenantContext,
  alerts: readonly FinanceBillAlert[],
  redactionActor?: FieldRedactionActor,
): Promise<Map<string, FinanceBillAlertProjection>> {
  const billAlerts = alerts.filter((a) => a.entityType === 'FinanceBill' &&
    (a.alertType === 'BILL_AMOUNT_MODIFIED' || a.alertType === 'BILL_DELETED'));
  if (tenant.isSuperManager || billAlerts.length === 0) return new Map();

  const [actor, bills] = await Promise.all([
    redactionActor ?? loadFinanceRedactionActor(tx, tenant),
    tx.financeBill.findMany({
      where: { companyId: tenant.companyId, id: { in: [...new Set(billAlerts.map((a) => a.entityId))] } },
      select: { ...flowRemarkBillSelect, billCode: true },
    }),
  ]);
  const billsById = new Map(bills.map((bill) => [bill.id, bill]));
  return new Map(billAlerts.map((alert) => {
    const bill = billsById.get(alert.entityId);
    const amountVisible = bill !== undefined && resolveFinanceBillAmountVisible(actor, tenant, bill);
    return [alert.id, { summaryText: redactFinanceBillAlertTitle(actor, tenant, alert, bill, amountVisible), amountVisible }];
  }));
}

function redactFinanceBillAlertTitle(
  actor: FieldRedactionActor,
  tenant: Pick<TenantContext, 'memberId'>,
  alert: FinanceBillAlert,
  bill: (FinanceBillNameShape & { billCode: string }) | undefined,
  amountVisible: boolean,
): string {
  const isDelete = alert.alertType === 'BILL_DELETED';
  const action = isDelete ? '高敏操作：账单已被删除作废' : '账单应收金额已修改';
  if (!bill) return action;
  if (!amountVisible) return `${action}（${bill.billCode}）`;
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 独立姓名槽以外，员工还可能在尾文中再次手填同一姓名。 */
function tenantMentionPattern(name: string): RegExp {
  return new RegExp(escapeRegExp(name), 'giu');
}

export function projectFlowRemark(flow: FlowRemark, nameVisible: boolean): string | null {
  const { remark, remarkTenantName: name } = flow;
  if (nameVisible || name === null) return remark;
  const template = flowRemarkEditTemplate(flow, false);
  return name && template !== null ? flowRemarkParts(template).join(maskPersonName(name)) : null;
}

export function flowRemarkEditTemplate(flow: FlowRemark, nameVisible: boolean): string | null {
  if (flow.remarkTemplate === null || !flow.remarkTenantName || nameVisible) return flow.remarkTemplate;
  const mention = tenantMentionPattern(flow.remarkTenantName);
  return flowRemarkParts(flow.remarkTemplate)
    .flatMap((part) => part.split(mention)).map(quoteFlowRemarkText).join('%n');
}

/** 只编辑文字段，不从单元格提取姓名。已有的 %n 必须仍能用快照渲染回原位。 */
function editFlowRemarkTemplate(parts: string[], name: string, nameVisible: boolean, cell: string): string | null {
  if (parts.length === 1) return quoteFlowRemarkText(cell);
  if (!nameVisible) return null;

  const original = parts.join(name);
  // 整个旧模板（含最后一个槽后的文字）原样保留在开头：追加内容全部作为文字。
  if (parts.at(-1) && cell.startsWith(original)) {
    return parts.map(quoteFlowRemarkText).join('%n') + quoteFlowRemarkText(cell.slice(original.length));
  }

  const edited: string[] = [];
  let offset = 0;
  for (const literal of parts.slice(0, -1)) {
    let prefix = literal;
    if (!cell.startsWith(literal + name, offset)) {
      // 只有文字段容忍排版差异，紧接其后的姓名必须逐字匹配快照。
      const chars = Array.from(literal.replace(/\s/g, ''), (c) => /[,，]/.test(c) ? '[,，]' : escapeRegExp(c));
      const layout = chars.map((char) => `\\s*${char}`).join('');
      const match = new RegExp(`^(${layout}\\s*)${escapeRegExp(name)}`, 'u').exec(cell.slice(offset));
      if (!match) return null;
      prefix = match[1];
    }
    edited.push(prefix);
    offset += prefix.length + name.length;
  }
  edited.push(cell.slice(offset));
  return edited.map(quoteFlowRemarkText).join('%n');
}

// 只在比对时统一占位的宽度；备注正文（含全角文字和空格）仍须逐字相同。
function normalizeMoneyPlaceholder(text: string) {
  return text.replaceAll('＊＊＊', REDACTED_MONEY);
}

function ambiguousRemarkAmount(amountVisible: boolean) {
  return new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, amountVisible
    ? '备注含脱敏金额占位且无法确认，请在页面修改'
    : '备注含脱敏金额，请由可查看该方向金额的员工修改');
}

export function normalizeStageRemarkCell(cell: string, display: string, amountVisible: boolean): string {
  if (cell === display || (display === '' && cell === '—')) return display;
  const amountCell = normalizeMoneyPlaceholder(cell);
  if (!amountCell.includes(REDACTED_MONEY)) return cell;
  const masked = redactSettlementCommentNumbers(display);
  // 有金额权时，只有确实遮过数字才是跨账号回显；无金额权仍兼容旧表的占位宽度。
  if ((masked !== display || !amountVisible) && amountCell === normalizeMoneyPlaceholder(masked)) return display;
  throw ambiguousRemarkAmount(amountVisible);
}

export function importedFlowRemark(
  flow: FlowRemark, nameVisible: boolean, cell: string, amountVisible: boolean,
): Pick<FlowRemark, 'remark' | 'remarkTemplate'> | null {
  const name = flow.remarkTenantName;
  const display = projectFlowRemark(flow, nameVisible) ?? '';
  if (cell === display) return null;
  const amountCell = normalizeMoneyPlaceholder(cell);
  if (!amountVisible && amountCell === normalizeMoneyPlaceholder(redactSettlementCommentNumbers(display))) {
    return null;
  }
  if (name) {
    const masked = maskPersonName(name);
    if ((!nameVisible || name !== masked) && cell.includes(masked)) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '备注含脱敏姓名，请在页面上修改或请有权限的同事处理');
    }
  }
  if (!amountVisible && amountCell.includes(REDACTED_MONEY)) {
    throw ambiguousRemarkAmount(amountVisible);
  }
  const source = flow.remarkTemplate;
  const hasNameTemplate = !!name && source !== null;
  if (!hasNameTemplate && name !== null && !nameVisible) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '历史系统备注无法确定姓名，请由可查看姓名的员工编辑');
  }
  if (Array.from(cell).length > 255) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '流水备注不能超过255字');
  }
  if (!hasNameTemplate) return { remark: cell, remarkTemplate: null };

  const next = editFlowRemarkTemplate(flowRemarkParts(source), name, nameVisible, cell);
  if (next === null) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT,
      '无法确定原租客姓名的位置，已跳过；请重新导出并保留原姓名位置和展示值');
  }
  return cell === flow.remark && next === source ? null : { remark: cell, remarkTemplate: next };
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

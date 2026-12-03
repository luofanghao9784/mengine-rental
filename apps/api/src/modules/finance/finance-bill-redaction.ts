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
  const { remark, remarkTenantName: name, remarkTemplate } = flow;
  if (nameVisible || name === null) return remark;
  if (!name || remarkTemplate === null) return null;
  const masked = maskPersonName(name);
  const mention = tenantMentionPattern(name);
  return flowRemarkParts(remarkTemplate).map((part) => part.replace(mention, () => masked)).join(masked);
}

export function flowRemarkEditTemplate(flow: FlowRemark, nameVisible: boolean): string | null {
  if (flow.remarkTemplate === null || !flow.remarkTenantName || nameVisible) return flow.remarkTemplate;
  // 只处理模板中的文字，%n 本身既不含真名也不含掩码。
  const mention = tenantMentionPattern(flow.remarkTenantName);
  return flowRemarkParts(flow.remarkTemplate)
    .map((part) => part.split(mention).map(quoteFlowRemarkText).join('%n')).join('%n');
}

export const REMARK_TEMPLATE_COLUMN = '备注编辑（%n=租客姓名，%%=百分号）';

/** 将展示单元格的一段文字改动应用到对应的模板文字段，不能跨越姓名字段。 */
function editFlowRemarkText(
  source: string, display: string, cell: string, name: string, nameVisible: boolean,
): string | null {
  let start = 0;
  while (start < display.length && display[start] === cell[start]) start++;
  let end = display.length;
  let newEnd = cell.length;
  while (end > start && newEnd > start && display[end - 1] === cell[newEnd - 1]) {
    end--;
    newEnd--;
  }
  const parts = flowRemarkParts(source);
  const displayName = nameVisible ? name : maskPersonName(name);
  const mention = tenantMentionPattern(name);
  let offset = 0;
  for (const [index, part] of parts.entries()) {
    const visible = nameVisible ? part : part.replace(mention, () => displayName);
    if (visible === part && start >= offset && end <= offset + part.length) {
      parts[index] = part.slice(0, start - offset) + cell.slice(start, newEnd) + part.slice(end - offset);
      return parts.map(quoteFlowRemarkText).join('%n');
    }
    offset += visible.length + displayName.length;
  }
  return null;
}

/** 备注列仍可原样导回、追加或编辑姓名槽一侧的文字。跨槽重写用独立模板列。 */
export function importedFlowRemark(
  flow: FlowRemark, nameVisible: boolean, cell: string, editCell?: string,
): Pick<FlowRemark, 'remark' | 'remarkTemplate'> | null {
  const name = flow.remarkTenantName;
  if (nameVisible && name && cell !== flow.remark?.trim()) {
    const masked = (projectFlowRemark(flow, false) ?? '').trim();
    // 受限导出的报表也可能交由有权限的员工原样导回或追加。
    if (masked && cell.startsWith(masked) &&
        (editCell === undefined || editCell === flowRemarkEditTemplate(flow, false)?.trim())) nameVisible = false;
  }
  const display = projectFlowRemark(flow, nameVisible) ?? '';
  const editTemplate = flowRemarkEditTemplate(flow, nameVisible);
  const templateEdited = editCell !== undefined && editCell !== (editTemplate ?? '').trim();
  if (!templateEdited && cell === display.trim()) return null;
  if (name === null) return { remark: cell.slice(0, 255), remarkTemplate: null };
  if (!name || flow.remarkTemplate === null) {
    if (nameVisible) return { remark: cell.slice(0, 255), remarkTemplate: null };
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '历史系统备注无法确定姓名，请由可查看姓名的员工编辑');
  }

  const source = flow.remarkTemplate;
  let next: string;
  if (templateEdited) {
    const importedRaw = flowRemarkParts(editCell).join(name);
    const importedDisplay = projectFlowRemark({ ...flow, remark: importedRaw, remarkTemplate: editCell }, nameVisible);
    if (cell !== display.trim() && cell !== importedDisplay?.trim()) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '备注与编辑列同时改变，请重新导出后只修改一列');
    }
    next = editTemplate && editCell.startsWith(editTemplate)
      ? source + editCell.slice(editTemplate.length)
      : editCell;
  } else if (display && cell.startsWith(display)) {
    next = source + quoteFlowRemarkText(cell.slice(display.length));
  } else {
    const edited = editFlowRemarkText(source, display, cell, name, nameVisible);
    if (edited === null && !(nameVisible && editCell === undefined)) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR,
        `请在「${REMARK_TEMPLATE_COLUMN}」列修改整段系统备注`);
    }
    // 独立的旧两列导入模板仍允许有权限员工录入普通文字；姓名快照不接受 Excel 赋值。
    next = edited ?? quoteFlowRemarkText(cell);
  }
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

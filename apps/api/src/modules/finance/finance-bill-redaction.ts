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

// 文字段允许排版变化；匹配只用来确定边界，写回仍取单元格的原字、原标点和原空格。
function literalLayout(text: string): string {
  return text.replace(/\s/g, '').replaceAll('，', ',');
}

/** 从文字段定位槽的边界，而不是从单元格里挑一个相似的姓名。相互矛盾的边界也不能用。 */
function flowRemarkSlotStart(cell: string, left: string, displayName: string, right: string): number | null {
  const layout = literalLayout(cell);
  const leftLayout = literalLayout(left);
  const rightLayout = literalLayout(right);
  // 与 layout 使用同一 UTF-16 下标；最后对上传原串校验姓名（包括其中的空格）。
  const offsets = Array.from(cell.matchAll(/\S/g), (match) => match.index);
  let start: number;
  if (layout.startsWith(leftLayout)) {
    start = (offsets[leftLayout.length] ?? cell.length) - (displayName.length - displayName.trimStart().length);
  } else if (/[\s,，]$/.test(left) && /^[\s,，]/.test(right) &&
             /[\s,，]/.test(cell.charAt(left.length - 1)) &&
             /[\s,，]/.test(cell.charAt(left.length + displayName.length)) &&
             cell.startsWith(displayName, left.length)) {
    // 两侧文字即使都改了，独立姓名字段的起止位置及分隔仍在。
    start = left.length;
  } else {
    // 左文字段已重写：只用完整、唯一的右文字段倒推边界。原左段里的同形字面量不能借此取得槽位。
    if (!rightLayout) return null;
    const end = layout.indexOf(rightLayout);
    if (end <= 0 || end !== layout.lastIndexOf(rightLayout)) return null;
    start = offsets[end - 1] + 1 - displayName.trimEnd().length;
    const literalName = left.lastIndexOf(displayName);
    if (literalName >= 0 && !cell.slice(0, start).startsWith(left.slice(0, literalName + displayName.length))) {
      return null;
    }
  }
  if (start < 0 || cell.slice(start, start + displayName.length) !== displayName) return null;
  const tail = cell.slice(start + displayName.length);
  if (rightLayout && layout.includes(rightLayout) && !literalLayout(tail).startsWith(rightLayout)) return null;
  return start;
}

function editFlowRemarkText(template: string, name: string, nameVisible: boolean, cell: string): string | null {
  const segments = flowRemarkSegments(template, name, nameVisible);
  const displayName = nameVisible ? name : maskPersonName(name);
  // 槽后的文字段被重写，又出现同形姓名时，没有边界证明多出的那个是追加文字。
  const ambiguousTail = (uploaded: string, saved: string) =>
    uploaded.includes(displayName) && !literalLayout(uploaded).startsWith(literalLayout(saved));
  let cursor = 0;
  let next = '';
  let lastRight = '';
  for (const [index, { text, savedReference }] of segments.entries()) {
    if (savedReference === undefined) continue;
    const before = segments[index - 1];
    const after = segments[index + 1];
    const left = before && before.savedReference === undefined ? before.text : '';
    const right = after && after.savedReference === undefined ? after.text : '';
    const remaining = cell.slice(cursor);
    const start = flowRemarkSlotStart(remaining, left, text, right);
    if (start === null) return null;
    const literal = remaining.slice(0, start);
    if (cursor > 0 && ambiguousTail(literal, left)) return null;
    next += quoteFlowRemarkText(literal) + savedReference;
    cursor += start + text.length;
    lastRight = right;
    // 相邻槽会在下一步核验；在文字边界不能把加长的掩码拆成「原姓名 + 星号」。
    if (after?.savedReference === undefined && /^\*+/.exec(cell.slice(cursor))?.[0] !== /^\*+/.exec(right)?.[0]) {
      return null;
    }
  }
  const tail = cell.slice(cursor);
  return ambiguousTail(tail, lastRight) ? null : next + quoteFlowRemarkText(tail);
}

function hasAmbiguousFlowRemarkName(cell: string, name: string, nameVisible: boolean): boolean {
  const masked = maskPersonName(name);
  // 必须匹配整个掩码，不能把较长的一串星号当成另一处同形掩码。
  const maskPattern = (masked.startsWith('*') ? '(?<!\\*)' : '') + escapeRegExp(masked) + '(?!\\*)';
  // 有姓名权限也可能代导受限报表；一次匹配只计一个位置。
  const pattern = nameVisible && name !== masked ? `${escapeRegExp(name)}|${maskPattern}` : maskPattern;
  const mentions = new RegExp(pattern, 'g');
  return mentions.test(cell) && mentions.test(cell);
}

export function importedFlowRemark(
  flow: FlowRemark, nameVisible: boolean, cell: string,
): Pick<FlowRemark, 'remark' | 'remarkTemplate'> | null {
  const name = flow.remarkTenantName;
  if (name && hasAmbiguousFlowRemarkName(cell, name, nameVisible)) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '姓名归属不确定，已跳过');
  }
  const display = projectFlowRemark(flow, nameVisible) ?? '';
  if (cell === display) return null;
  if (name === null) return { remark: cell.slice(0, 255), remarkTemplate: null };
  if (!name || flow.remarkTemplate === null) {
    if (nameVisible) return { remark: cell.slice(0, 255), remarkTemplate: null };
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '历史系统备注无法确定姓名，请由可查看姓名的员工编辑');
  }

  const source = flow.remarkTemplate;
  // 每个数据库字符最多占两个 UTF-16 单元。
  if (cell.length > 255 * 2) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '流水备注不能超过255字');
  }
  let next = editFlowRemarkText(source, name, nameVisible, cell);
  if (nameVisible && cell.includes(maskPersonName(name))) {
    // 同事代导受限报表也必须逐槽验证。两种投影给出不同写法时不选其中之一。
    if (cell === projectFlowRemark(flow, false)) return null;
    const masked = editFlowRemarkText(source, name, false, cell);
    if (next === null) next = masked;
    else if (masked !== null && masked !== next) next = null;
  }
  if (next === null) {
    throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT,
      '无法确定原租客姓名的位置，已跳过；请重新导出并保留原姓名位置和展示值');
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

import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ERROR_CODES,
  RESERVE_CUSTOMER_BUY_EXPORT_HEADERS,
  RESERVE_CUSTOMER_BUY_HOUSE_TYPE_OPTIONS,
  RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS,
  RESERVE_CUSTOMER_DEFAULT_DATA_SOURCE,
  RESERVE_CUSTOMER_EXPORT_HEADERS,
  RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS,
  RESERVE_CUSTOMER_MIXED_EXPORT_HEADERS,
  RESERVE_CUSTOMER_PAYMENT_METHOD_OPTIONS,
  RESERVE_CUSTOMER_STATE_LABELS,
  asReserveCustomerBuyLayoutRooms,
  asReserveCustomerLayoutRooms,
  formatReserveCustomerLayoutLabel,
  formatReserveCustomerPurposeLabel,
  formatReserveCustomerRentTypeLabel,
  formatReserveCustomerShanghaiDate,
  formatReserveCustomerSourceLabel,
  hasContactMaskMarker,
  isReserveCustomerStateAllowedForDemandKind,
  normalizeReserveCustomerStorageCompareValue,
  reserveCustomerCreateHasForbiddenStorage,
  reserveCustomerPhoneUpdateError,
  reserveCustomerSurnameUpdateError,
  reserveCustomerUpdateForbidsCentralizedTransition,
  reserveCustomerUpdateHasForbiddenStorage,
  UNSUPPORTED_PHONE_UPDATE_MESSAGE,
  type CreateReserveCustomerRequest,
  type ReserveHousingQftFields,
  type UpdateReserveCustomerRequest,
} from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import {
  decryptPii,
  encryptPii,
  evaluateFieldPermissions,
  hmacBlindIndex,
  isMaskedPlaceholder,
  maskPhone,
  redactMoney,
  toMoneyStr,
} from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import { assertNoMaskedValue, assertWritableContactName, assertWritablePhone } from '../../common/zod-validation.pipe';
import {
  isUnrestrictedScope,
  resolveAllowedGroupIds,
  resolveAllowedStoreIds,
} from '../../common/data-scope.helper';
import { buildReserveCustomerScopeWhere } from '../../common/reserve-customer-scope';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import {
  lockReserveProtectPolicyExclusive,
  lockReserveProtectPolicyShared,
} from '../../common/reserve-protect-lock';
import type { TenantContext } from '../../common/tenant.context';
import { assertWorkStoreWritable, defaultWorkStoreId, workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { buildQftExcelBuffer } from '../../common/excel.util';
import {
  assertFocusAddHousingPermission,
  canAccessCoreField,
  loadCoreFieldAccessContext,
} from '../property/property-registration.service';
import {
  eligibleReserveCustomerAssignee,
  lockReserveCustomerAssignees,
  lockReserveCustomerTransfer,
  reserveCustomerTransferOptions,
} from './reserve-customer-transfer';

function reserveCustomerPhone(raw: string, value = normalizeReserveCustomerStorageCompareValue(raw)) {
  const hash = hmacBlindIndex(value);
  // 旧版只 trim：保留原输入的哈希仅供查询，锁和写入始终使用规范化哈希。
  const legacyValue = raw.trim();
  const lookupHashes = value ? [hash] : [];
  if (!value || value !== legacyValue) lookupHashes.push(hmacBlindIndex(legacyValue));
  return { value, hash, lookupHashes, legacyValue };
}

/** 近 N 个月（含本月）的 YYYY-MM 键，按时间升序。 */
function recentMonthKeys(count: number, now = new Date()): string[] {
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

function toMonthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** 户型列：N室N厅N卫N厨；四项全空时返回空串，导出里显示为空单元格。 */
function formatLayout(row: {
  layoutRooms: number | null;
  layoutHalls: number | null;
  layoutBaths: number | null;
  layoutKitchens: number | null;
}): string {
  const parts: string[] = [];
  if (row.layoutRooms != null) parts.push(`${row.layoutRooms}室`);
  if (row.layoutHalls != null) parts.push(`${row.layoutHalls}厅`);
  if (row.layoutBaths != null) parts.push(`${row.layoutBaths}卫`);
  if (row.layoutKitchens != null) parts.push(`${row.layoutKitchens}厨`);
  return parts.join('');
}

/** 储备房源业主底价属于房东侧价格，复用「房东租金」开关与核心字段 purchasePrice。 */
const RESERVE_HOUSING_PRICE_FLAG = 'viewHouseJoePrice';
const RESERVE_HOUSING_PRICE_CORE_KEY = 'purchasePrice';

/** 储备房源 Excel 导出的列头，与列表列序一致（spec:240）。 */
export const RESERVE_HOUSING_EXPORT_HEADERS = [
  '店面',
  '区域',
  '物业地址',
  '商圈',
  '门牌号',
  '户型',
  '建筑面积',
  '装饰情况',
  '业主姓氏',
  '业主底价',
  '来源渠道',
  '业务员',
  '录入日期',
  '录入人员',
  '钥匙',
  '跟进人',
  '房源状态',
] as const;

export interface ReserveCustomerListFilters {
  demandKind?: string;
  purposeCode?: string;
  groupId?: string;
  clientSurname?: string;
  phone?: string;
  onlyMine?: boolean;
  publicOrPrivate?: number;
  clientState?: string;
  urgencyLevel?: string;
  demandTypeCode?: string;
  salesmanMemberId?: string;
  storeId?: string;
  /** 导出时只导出当前列表可见行；undefined 表示不按 ID 限制，空数组表示无可见行。 */
  ids?: string[];
}

@Injectable()
export class CrmService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private buildReserveHousingScopeWhere(tenant: TenantContext): Prisma.ReserveHousingWhereInput {
    return { AND: [workStoreWhere(tenant), this.buildReserveHousingScopeConditions(tenant)] };
  }

  private buildReserveHousingScopeConditions(tenant: TenantContext): Prisma.ReserveHousingWhereInput {
    if (isUnrestrictedScope(tenant)) return { deletedAt: null };
    const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant)!;
    const storeFilter: Prisma.StringFilter<'ReserveHousing'> =
      allowedStores.length === 1 ? { equals: allowedStores[0] } : { in: allowedStores };
    const visibleGroups = tenant.primaryVisibleStoreIds ? tenant.visibleRangePolicy.canSeeStoreGroupIds : [];
    const storeScope = visibleGroups.length > 0
      ? { OR: [{ storeId: storeFilter }, { groupId: { in: visibleGroups } }] }
      : { storeId: storeFilter };
    const selfOr: Prisma.ReserveHousingWhereInput[] = [
      { plateType: 'PUBLIC' },
      { salesmanMemberId: tenant.memberId },
      { followerMemberId: tenant.memberId },
    ];
    if (tenant.dataRange === 'SELF') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    if (tenant.dataRange === 'GROUP') {
      const allowedGroups = resolveAllowedGroupIds(tenant);
      return {
        deletedAt: null,
        AND: [storeScope, { OR: [...(allowedGroups.length > 0 ? [{ groupId: { in: allowedGroups } }] : []), ...selfOr] }],
      };
    }
    if (tenant.visibleRangePolicy?.primaryScopeMode === 'SELF_RELATED') {
      return { deletedAt: null, AND: [storeScope, { OR: selfOr }] };
    }
    return { deletedAt: null, ...storeScope };
  }

  private async assertReserveHousingInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = this.buildReserveHousingScopeWhere(tenant);
    const found = await tx.reserveHousing.findFirst({
      where: { AND: [scopeWhere, { id }] },
      select: { id: true },
    });
    if (!found) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
    }
  }

  private async assertReserveCustomerInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    id: string,
  ): Promise<void> {
    if (isUnrestrictedScope(tenant) && !tenant.workContextOptions) return;
    const scopeWhere = buildReserveCustomerScopeWhere(tenant);
    const found = await tx.reserveCustomer.findFirst({
      where: { AND: [scopeWhere, { id }] },
      select: { id: true },
    });
    if (!found) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
    }
  }

  private prependFollowUpLog(
    existingLogs: unknown,
    note: string | undefined,
    actorName: string,
  ): Record<string, unknown>[] | undefined {
    const trimmed = note?.trim();
    if (!trimmed) return undefined;
    const prev = Array.isArray(existingLogs) ? (existingLogs as Record<string, unknown>[]) : [];
    return [
      {
        id: randomUUID(),
        content: trimmed,
        actorName: actorName || '系统用户',
        createdAt: new Date().toISOString(),
      },
      ...prev,
    ];
  }

  /**
   * 业主底价可见性里与行无关的那部分：字段开关 + 公司 / 职位核心字段配置。
   * 列表与导出会一次查询处理多行，所以先取一次，行级只比较业务员 / 跟进人。
   *
   * `isCreator` 固定为 false：创建人绕过对本字段是否生效需要老板确认口径，
   * 在确认之前不放开，避免和现有「房东价格」判断不一致。
   */
  private async loadReserveHousingPriceContext(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
  ): Promise<{ enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> }> {
    const perms = evaluateFieldPermissions(tenant);
    if (perms[RESERVE_HOUSING_PRICE_FLAG] !== true) {
      return { enabled: false, coreCtx: { companyCoreConfig: {} as never, positionCorePerms: {} as never } };
    }
    const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
    return { enabled: true, coreCtx };
  }

  /** 行级判定：用已加载的上下文，只比较业务员 / 跟进人，不再查库。 */
  private isReserveHousingPriceVisibleForRow(
    tenant: TenantContext,
    ctx: { enabled: boolean; coreCtx: Awaited<ReturnType<typeof loadCoreFieldAccessContext>> },
    row: { businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT'; salesmanMemberId: string | null; followerMemberId: string | null },
  ): boolean {
    if (tenant.isSuperManager) return true;
    if (!ctx.enabled) return false;
    return canAccessCoreField(tenant, ctx.coreCtx, row.businessType, 'LANDLORD', RESERVE_HOUSING_PRICE_CORE_KEY, {
      isCreator: false,
      isSalesman: row.salesmanMemberId === tenant.memberId,
      isButler: row.followerMemberId === tenant.memberId,
    });
  }

  /** 业主底价可见性：房东价格开关 + 核心字段 purchasePrice，超管直接可见。 */
  private async resolveReserveHousingPriceVisible(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    row: { businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT'; salesmanMemberId: string | null; followerMemberId: string | null },
  ): Promise<boolean> {
    const ctx = await this.loadReserveHousingPriceContext(tx, tenant);
    return this.isReserveHousingPriceVisibleForRow(tenant, ctx, row);
  }

  /**
   * B1 兜底：看不到业主底价的人不能改这个字段（带 null 也算改）。
   * 前端在占位回显时已经不传该键；这里再拦一次，防止直接调接口把真值清掉或改掉。
   */
  private assertCanWriteReserveHousingPrice(
    tenant: TenantContext,
    priceVisible: boolean,
    input: { expectedPrice?: string | null },
  ): void {
    if (tenant.isSuperManager) return;
    if (input.expectedPrice === undefined) return;
    if (priceVisible) return;
    throw new DomainHttpException(
      HttpStatus.FORBIDDEN,
      ERROR_CODES.FORBIDDEN,
      '无权修改业主底价：当前角色看不到该字段，请留空以沿用原值',
    );
  }

  /** 行级脱敏后的业主底价。不可见时返回 '***'，可见且为空时返回 null。 */
  private redactReserveHousingPrice(price: Prisma.Decimal | null, visible: boolean): string | null {
    return redactMoney(price, visible);
  }

  private serializeReserveHousingRow(
    r: Prisma.ReserveHousingGetPayload<{ include: { store: { select: { storeName: true } } } }>,
    priceVisible: boolean,
  ) {
    return {
      id: r.id,
      storeId: r.storeId,
      storeName: r.store.storeName,
      businessType: r.businessType,
      plateType: r.plateType,
      auditStatus: r.auditStatus,
      groupId: r.groupId ?? null,
      propertyAddress: r.propertyAddress,
      areaName: r.areaName ?? null,
      businessAreaName: r.businessAreaName ?? null,
      doorNumber: r.doorNumber ?? null,
      layoutRooms: r.layoutRooms ?? null,
      layoutHalls: r.layoutHalls ?? null,
      layoutBaths: r.layoutBaths ?? null,
      layoutKitchens: r.layoutKitchens ?? null,
      buildingArea: r.buildingArea ? toMoneyStr(r.buildingArea) : null,
      innerArea: r.innerArea ? toMoneyStr(r.innerArea) : null,
      buildingNo: r.buildingNo ?? null,
      floorNo: r.floorNo ?? null,
      unitNo: r.unitNo ?? null,
      suitableTypes: Array.isArray(r.suitableTypes) ? (r.suitableTypes as string[]) : null,
      expectedPayment: r.expectedPayment ?? null,
      entrustType: r.entrustType ?? null,
      keyNote: r.keyNote ?? null,
      detailInfo: r.detailInfo && typeof r.detailInfo === 'object' ? r.detailInfo : null,
      ownerSurname: r.ownerSurname,
      // 只出掩码，响应里永远不出现 ownerPhoneEncrypted。
      ownerPhoneMasked: r.ownerPhoneMasked,
      sourceChannelCode: r.sourceChannelCode,
      renovationState: r.renovationState,
      expectedPrice: this.redactReserveHousingPrice(r.expectedPrice, priceVisible),
      salesmanMemberId: r.salesmanMemberId ?? null,
      followerMemberId: r.followerMemberId ?? null,
      creatorMemberId: r.creatorMemberId ?? null,
      followUpAt: r.followUpAt?.toISOString() ?? null,
      followUpLogs: Array.isArray(r.followUpLogs) ? r.followUpLogs : [],
      createdAt: r.createdAt.toISOString(),
    };
  }

  /** 把入参里的新列折成 Prisma 写入片段；未传的键完全不出现在结果里，避免把旧值写成 null。 */
  private buildReserveHousingQftData(input: ReserveHousingQftFields): Prisma.ReserveHousingUpdateInput {
    const data: Prisma.ReserveHousingUpdateInput = {};
    if (input.areaName !== undefined) data.areaName = input.areaName;
    if (input.businessAreaName !== undefined) data.businessAreaName = input.businessAreaName;
    if (input.doorNumber !== undefined) data.doorNumber = input.doorNumber;
    if (input.layoutRooms !== undefined) data.layoutRooms = input.layoutRooms;
    if (input.layoutHalls !== undefined) data.layoutHalls = input.layoutHalls;
    if (input.layoutBaths !== undefined) data.layoutBaths = input.layoutBaths;
    if (input.layoutKitchens !== undefined) data.layoutKitchens = input.layoutKitchens;
    if (input.buildingArea !== undefined) data.buildingArea = input.buildingArea;
    if (input.innerArea !== undefined) data.innerArea = input.innerArea;
    if (input.buildingNo !== undefined) data.buildingNo = input.buildingNo;
    if (input.floorNo !== undefined) data.floorNo = input.floorNo;
    if (input.unitNo !== undefined) data.unitNo = input.unitNo;
    if (input.suitableTypes !== undefined) {
      data.suitableTypes = input.suitableTypes === null ? Prisma.DbNull : (input.suitableTypes as Prisma.InputJsonValue);
    }
    if (input.expectedPayment !== undefined) data.expectedPayment = input.expectedPayment;
    if (input.entrustType !== undefined) data.entrustType = input.entrustType;
    if (input.keyNote !== undefined) data.keyNote = input.keyNote;
    if (input.detailInfo !== undefined) {
      data.detailInfo = input.detailInfo === null ? Prisma.DbNull : (input.detailInfo as Prisma.InputJsonValue);
    }
    return data;
  }

  /**
   * 拒绝把掩码写回真值字段：底价 '***'、电话掩码（如 138****0000）都返回 400。
   * 房源电话显式传空串或 null 表示清空，省略则保留原号。
   */
  private assertNoMaskedWriteBack(
    input: { expectedPrice?: string | null; ownerPhone?: string | null },
    ownerPhoneStorageValue?: string,
  ): void {
    if (input.expectedPrice != null && isMaskedPlaceholder(input.expectedPrice)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '业主底价为脱敏占位，不能写回；如需修改请联系有权限的人员',
      );
    }
    if (input.ownerPhone) assertWritablePhone(input.ownerPhone, ownerPhoneStorageValue);
  }

  async listReserveHousings(
    tenant: TenantContext,
    filters: {
      plateType?: string;
      auditStatus?: string;
      businessType?: string;
      storeId?: string;
      groupId?: string;
      doorNumber?: string;
      onlyMine?: boolean;
    },
    page = 1,
    pageSize = 20,
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildReserveHousingScopeWhere(tenant);
      const where: Prisma.ReserveHousingWhereInput = {
        AND: [
          scopeWhere,
          ...(filters.plateType ? [{ plateType: filters.plateType }] : []),
          ...(filters.auditStatus ? [{ auditStatus: filters.auditStatus as Prisma.EnumAuditGateStatusFilter }] : []),
          ...(filters.businessType ? [{ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter }] : []),
          ...(filters.groupId ? [{ groupId: filters.groupId }] : []),
          ...(filters.doorNumber
            ? [{ doorNumber: { contains: filters.doorNumber, mode: Prisma.QueryMode.insensitive } }]
            : []),
          ...(filters.onlyMine
            ? [{ OR: [{ salesmanMemberId: tenant.memberId }, { followerMemberId: tenant.memberId }] }]
            : []),
          workStoreWhere(tenant, filters.storeId),
        ],
      };

      const [items, total] = await Promise.all([
        tx.reserveHousing.findMany({
          where,
          include: { store: { select: { storeName: true } } },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.reserveHousing.count({ where }),
      ]);

      // 权限上下文与行无关，整页只查一次，行级只比较业务员 / 跟进人。
      const priceCtx = await this.loadReserveHousingPriceContext(tx, tenant);
      const rows = items.map((r) =>
        this.serializeReserveHousingRow(r, this.isReserveHousingPriceVisibleForRow(tenant, priceCtx, r)),
      );

      return { items: rows, total };
    });
  }

  async getReserveHousingDetail(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const row = await tx.reserveHousing.findFirst({
        where: { id, deletedAt: null },
        include: { store: { select: { storeName: true } } },
      });
      if (!row) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, row.id);
      return this.serializeReserveHousingRow(row, await this.resolveReserveHousingPriceVisible(tx, tenant, row));
    });
  }

  /** 导出与列表同口径、同遮蔽：行集与列表用同一套作用域和筛选，金额走同一个脱敏判定。 */
  async exportReserveHousingsXlsx(
    tenant: TenantContext,
    filters: { plateType?: string; auditStatus?: string; businessType?: string; storeId?: string; groupId?: string; doorNumber?: string; onlyMine?: boolean },
  ): Promise<Buffer> {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const scopeWhere = this.buildReserveHousingScopeWhere(tenant);
      const where: Prisma.ReserveHousingWhereInput = {
        AND: [
          scopeWhere,
          ...(filters.plateType ? [{ plateType: filters.plateType }] : []),
          ...(filters.auditStatus ? [{ auditStatus: filters.auditStatus as Prisma.EnumAuditGateStatusFilter }] : []),
          ...(filters.businessType ? [{ businessType: filters.businessType as Prisma.EnumBusinessTypeFilter }] : []),
          ...(filters.groupId ? [{ groupId: filters.groupId }] : []),
          ...(filters.doorNumber
            ? [{ doorNumber: { contains: filters.doorNumber, mode: Prisma.QueryMode.insensitive } }]
            : []),
          ...(filters.onlyMine
            ? [{ OR: [{ salesmanMemberId: tenant.memberId }, { followerMemberId: tenant.memberId }] }]
            : []),
          workStoreWhere(tenant, filters.storeId),
        ],
      };

      const rows = await tx.reserveHousing.findMany({
        where,
        include: { store: { select: { storeName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 5000,
      });

      const memberIds = Array.from(
        new Set(
          rows
            .flatMap((r) => [r.creatorMemberId, r.salesmanMemberId, r.followerMemberId])
            .filter((v): v is string => Boolean(v)),
        ),
      );
      const members = memberIds.length
        ? await tx.companyMember.findMany({ where: { id: { in: memberIds } }, select: { id: true, displayName: true } })
        : [];
      const memberName = new Map(members.map((m) => [m.id, m.displayName]));

      // 同列表：整份导出的权限上下文只查一次。
      const priceCtx = await this.loadReserveHousingPriceContext(tx, tenant);
      const matrix: Array<Array<string | number>> = [];
      for (const r of rows) {
        const priceVisible = this.isReserveHousingPriceVisibleForRow(tenant, priceCtx, r);
        matrix.push([
          r.store.storeName,
          r.areaName ?? '',
          r.propertyAddress,
          r.businessAreaName ?? '',
          r.doorNumber ?? '',
          formatLayout(r),
          r.buildingArea ? toMoneyStr(r.buildingArea) : '',
          r.renovationState ?? '',
          r.ownerSurname ?? '',
          this.redactReserveHousingPrice(r.expectedPrice, priceVisible) ?? '',
          r.sourceChannelCode ?? '',
          r.salesmanMemberId ? memberName.get(r.salesmanMemberId) ?? '' : '',
          r.createdAt.toISOString().slice(0, 10),
          r.creatorMemberId ? memberName.get(r.creatorMemberId) ?? '' : '',
          r.keyNote ?? '',
          r.followerMemberId ? memberName.get(r.followerMemberId) ?? '' : '',
          r.auditStatus,
        ]);
      }

      return buildQftExcelBuffer([...RESERVE_HOUSING_EXPORT_HEADERS], matrix);
    });
  }

  /** 储备房源操作日志：只读本模块实体的审计流水，供列表工具「操作日志」使用。 */
  async listReserveHousingOperationLogs(tenant: TenantContext, page = 1, pageSize = 20) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where: Prisma.FinancialAuditLogWhereInput = {
        entityType: { in: ['ReserveHousing', 'Housing'] },
        actionCode: { startsWith: 'CRM_RESERVE_HOUSING' },
      };
      const [rows, total] = await Promise.all([
        tx.financialAuditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.financialAuditLog.count({ where }),
      ]);
      const memberIds = Array.from(new Set(rows.map((r) => r.actorMemberId).filter((v): v is string => Boolean(v))));
      const members = memberIds.length
        ? await tx.companyMember.findMany({ where: { id: { in: memberIds } }, select: { id: true, displayName: true } })
        : [];
      const nameMap = new Map(members.map((m) => [m.id, m.displayName]));
      return {
        items: rows.map((r) => ({
          id: r.id,
          actionCode: r.actionCode,
          entityType: r.entityType,
          entityId: r.entityId,
          operatorName: r.actorMemberId ? nameMap.get(r.actorMemberId) ?? '系统' : '系统',
          operatedAt: r.createdAt.toISOString(),
          summary: (r.afterState as { summary?: string } | null)?.summary ?? null,
        })),
        total,
      };
    });
  }

  async createReserveHousing(
    tenant: TenantContext,
    input: {
      storeId?: string;
      groupId?: string | null;
      businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      plateType: 'PRIVATE' | 'PUBLIC';
      propertyAddress: string;
      ownerSurname?: string | null;
      ownerPhone?: string | null;
      sourceChannelCode?: string | null;
      renovationState?: string | null;
      expectedPrice?: string | null;
    } & ReserveHousingQftFields,
  ) {
    this.assertNoMaskedWriteBack(input);
    assertNoMaskedValue(input.ownerSurname, '业主姓氏', hasContactMaskMarker);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const storeId = input.storeId ?? defaultWorkStoreId(tenant);
      assertWorkStoreWritable(tenant, storeId, '所属门店不存在或超出数据权限范围');
      const store = await tx.storeFront.findFirst({ where: { id: storeId, deletedAt: null }, select: { id: true } });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标门店不存在');
      }
      if (input.groupId && !(await tx.storeGroup.findFirst({
        where: { id: input.groupId, storeId, deletedAt: null }, select: { id: true },
      }))) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选门店下的关联分组不存在');
      }
      const qftData = this.buildReserveHousingQftData(input);
      const created = await tx.reserveHousing.create({
        data: {
          companyId: tenant.companyId,
          storeId,
          groupId: input.groupId ?? (storeId === tenant.storeId ? tenant.groupId : null),
          businessType: input.businessType,
          plateType: input.plateType,
          auditStatus: 'PENDING',
          propertyAddress: input.propertyAddress,
          ownerSurname: input.ownerSurname ?? null,
          ownerPhoneEncrypted: input.ownerPhone ? encryptPii(input.ownerPhone) : null,
          ownerPhoneMasked: input.ownerPhone ? maskPhone(input.ownerPhone) : null,
          sourceChannelCode: input.sourceChannelCode ?? null,
          renovationState: input.renovationState ?? null,
          expectedPrice: input.expectedPrice ?? null,
          salesmanMemberId: tenant.memberId,
          followerMemberId: tenant.memberId,
          creatorMemberId: tenant.memberId,
          followUpAt: new Date(),
          ...qftData,
        } as Prisma.ReserveHousingUncheckedCreateInput,
        include: { store: { select: { storeName: true } } },
      });

      const createdRow = {
        id: created.id,
        storeId: created.storeId,
        storeName: created.store.storeName,
        businessType: created.businessType,
        plateType: created.plateType,
        auditStatus: created.auditStatus,
        propertyAddress: created.propertyAddress,
        ownerSurname: created.ownerSurname,
        ownerPhoneMasked: created.ownerPhoneMasked,
        expectedPrice: this.redactReserveHousingPrice(
          created.expectedPrice,
          await this.resolveReserveHousingPriceVisible(tx, tenant, created),
        ),
      };
      return createdRow;
    });
  }

  async updateReserveHousing(
    tenant: TenantContext,
    id: string,
    input: {
      businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      propertyAddress?: string;
      ownerSurname?: string | null;
      ownerPhone?: string | null;
      sourceChannelCode?: string | null;
      renovationState?: string | null;
      expectedPrice?: string | null;
      plateType?: 'PRIVATE' | 'PUBLIC';
      followUpNow?: boolean;
      followUpNote?: string;
    } & ReserveHousingQftFields,
  ) {
    this.assertNoMaskedWriteBack(input, input.ownerPhone ?? undefined);
    assertWritableContactName(input.ownerSurname, '业主姓氏');
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, existing.id);
      this.assertCanWriteReserveHousingPrice(
        tenant,
        await this.resolveReserveHousingPriceVisible(tx, tenant, existing),
        input,
      );
      const nextLogs = this.prependFollowUpLog(existing.followUpLogs, input.followUpNote, tenant.displayName);
      const qftData = this.buildReserveHousingQftData(input);

      const updated = await tx.reserveHousing.update({
        where: { id },
        data: {
          ...(input.businessType !== undefined ? { businessType: input.businessType } : {}),
          ...(input.propertyAddress !== undefined ? { propertyAddress: input.propertyAddress } : {}),
          ...(input.plateType !== undefined ? { plateType: input.plateType } : {}),
          ...(input.ownerSurname !== undefined ? { ownerSurname: input.ownerSurname } : {}),
          ...(input.ownerPhone !== undefined
            ? input.ownerPhone
              ? { ownerPhoneEncrypted: encryptPii(input.ownerPhone), ownerPhoneMasked: maskPhone(input.ownerPhone) }
              : { ownerPhoneEncrypted: null, ownerPhoneMasked: null }
            : {}),
          ...(input.sourceChannelCode !== undefined ? { sourceChannelCode: input.sourceChannelCode } : {}),
          ...(input.renovationState !== undefined ? { renovationState: input.renovationState } : {}),
          ...(input.expectedPrice !== undefined ? { expectedPrice: input.expectedPrice } : {}),
          ...qftData,
          ...(nextLogs ? { followUpLogs: nextLogs as Prisma.InputJsonValue, followUpAt: new Date() } : {}),
          ...(!nextLogs && input.followUpNow ? { followUpAt: new Date() } : {}),
        },
      });
      return {
        id: updated.id,
        businessType: updated.businessType,
        propertyAddress: updated.propertyAddress,
        plateType: updated.plateType,
        auditStatus: updated.auditStatus,
        renovationState: updated.renovationState,
        expectedPrice: this.redactReserveHousingPrice(
          updated.expectedPrice,
          await this.resolveReserveHousingPriceVisible(tx, tenant, updated),
        ),
        followUpAt: updated.followUpAt?.toISOString() ?? null,
        followUpLogs: Array.isArray(updated.followUpLogs) ? updated.followUpLogs : [],
      };
    });
  }


  async deleteReserveHousing(tenant: TenantContext, id: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, existing.id);
      await tx.reserveHousing.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      await tx.approvalInstance.updateMany({
        where: { bizEntityType: 'ReserveHousing', bizEntityId: id, auditStatus: { in: ['PENDING', 'IN_REVIEW'] } },
        data: { auditStatus: 'CANCELLED', decidedAt: new Date(), version: { increment: 1 } },
      });
    });
  }

  async submitReserveHousingApproval(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const reserve = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!reserve) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, reserve.id);
      const approvalNo = `SP-CB-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const approval = await tx.approvalInstance.create({
        data: {
          companyId: tenant.companyId,
          approvalNo,
          bizScene: 'RESERVE_HOUSING',
          bizEntityType: 'ReserveHousing',
          bizEntityId: reserve.id,
          requiredAuthCode: 'approval:business:decide',
          storeId: reserve.storeId,
          applicantMemberId: tenant.memberId,
          auditStatus: 'PENDING',
          payloadSnapshot: {
            address: reserve.propertyAddress,
            counterpartyName: reserve.ownerSurname ?? '业主线索',
            rentPrice: reserve.expectedPrice ? toMoneyStr(reserve.expectedPrice) : '0.00',
            businessType: reserve.businessType,
          },
        },
      });
      return { approvalId: approval.id, approvalNo: approval.approvalNo, bizScene: approval.bizScene };
    });
  }

  async convertReserveHousing(
    tenant: TenantContext,
    id: string,
    input: {
      communityId: string;
      doorNumber: string;
      building?: string | null;
      unitName?: string | null;
      roomNumber: string;
      pricingAmount: string;
      ownerFloorPrice?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const reserve = await tx.reserveHousing.findFirst({ where: { id, deletedAt: null } });
      if (!reserve) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve housing not found');
      }
      await this.assertReserveHousingInScope(tx, tenant, reserve.id);
      // 转房会写正式房源的房东底价：看不到底价的人不能自带一个值覆盖真值。
      // 转房的 null 表示「沿用储备房源原值」，不是写空，所以只有非空自带值才拦。
      this.assertCanWriteReserveHousingPrice(
        tenant,
        await this.resolveReserveHousingPriceVisible(tx, tenant, reserve),
        { expectedPrice: input.ownerFloorPrice ?? undefined },
      );
      if (reserve.auditStatus !== 'APPROVED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '储备房源需先经过储备审批通过后方可转为正式房源',
        );
      }

      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
      });
      if (ledger && ledger.usedAmount + ledger.reservedAmount + 1 > ledger.totalPurchased) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.QUOTA_EXCEEDED, 'ROOM_COUNT quota exceeded');
      }

      if (reserve.businessType === 'CENTRALIZED') {
        assertFocusAddHousingPermission(tenant);
      }

      const houseCode = `FY-CB-${Date.now().toString().slice(-5)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const housing = await tx.housing.create({
        data: {
          companyId: tenant.companyId,
          storeId: reserve.storeId,
          groupId: reserve.groupId ?? tenant.groupId,
          communityId: input.communityId,
          businessType: reserve.businessType,
          houseCode,
          building: input.building ?? null,
          unitName: input.unitName ?? null,
          doorNumber: input.doorNumber,
          ownerFloorPrice: input.ownerFloorPrice ?? reserve.expectedPrice ?? null,
          salesmanMemberId: reserve.salesmanMemberId ?? tenant.memberId,
          butlerMemberId: reserve.followerMemberId ?? null,
          takeoverAuditStatus: 'APPROVED',
        },
      });

      const room = await tx.room.create({
        data: {
          companyId: tenant.companyId,
          housingId: housing.id,
          storeId: reserve.storeId,
          groupId: reserve.groupId ?? tenant.groupId,
          businessType: reserve.businessType,
          houseCode,
          roomNumber: input.roomNumber,
          pricingAmount: input.pricingAmount,
          ownerFloorPrice: input.ownerFloorPrice ?? reserve.expectedPrice ?? null,
          salesmanMemberId: reserve.salesmanMemberId ?? tenant.memberId,
          butlerMemberId: reserve.followerMemberId ?? null,
        },
      });

      if (ledger) {
        const updatedLedger = await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: { increment: 1 }, version: { increment: 1 } },
        });
        await tx.tenantQuotaTransaction.create({
          data: {
            companyId: tenant.companyId,
            ledgerId: ledger.id,
            quotaType: 'ROOM_COUNT',
            delta: -1,
            balanceAfter: updatedLedger.totalPurchased - updatedLedger.usedAmount - updatedLedger.reservedAmount,
            bizRefType: 'Housing',
            bizRefId: housing.id,
            operatorMemberId: tenant.memberId,
            remark: `储备房源转正式房源 ${houseCode}`,
          },
        });
      }

      await tx.reserveHousing.update({
        where: { id: reserve.id },
        data: { deletedAt: new Date(), renovationState: '已转正式房源' },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'ReserveHousing', reserve.id, 'reserve_housing.converted', {
        housingId: housing.id,
        roomId: room.id,
      });

      return { housingId: housing.id, roomId: room.id, houseCode };
    });
  }

  private static readonly RESERVE_CUSTOMER_URGENCY_LABEL: Record<string, string> = {
    HIGH: '着急',
    MEDIUM: '一般',
    LOW: '不着急',
  };

  private static readonly RESERVE_CUSTOMER_STATE_LABEL: Record<string, string> = {
    FOLLOWING: '跟进中',
    BOOKED: '已预约',
    SIGNED: '已签约',
    LOST: '已流失',
    NOT_RENTED: RESERVE_CUSTOMER_STATE_LABELS.NOT_RENTED,
    RENTED: RESERVE_CUSTOMER_STATE_LABELS.RENTED,
    NOT_RENTING: RESERVE_CUSTOMER_STATE_LABELS.NOT_RENTING,
    CALL_UNANSWERED: RESERVE_CUSTOMER_STATE_LABELS.CALL_UNANSWERED,
    MOVED_JOINT: RESERVE_CUSTOMER_STATE_LABELS.MOVED_JOINT,
    MOVED_WHOLE: RESERVE_CUSTOMER_STATE_LABELS.MOVED_WHOLE,
    MOVED_CENTRALIZED: RESERVE_CUSTOMER_STATE_LABELS.MOVED_CENTRALIZED,
    NOT_BOUGHT: RESERVE_CUSTOMER_STATE_LABELS.NOT_BOUGHT,
    BOUGHT: RESERVE_CUSTOMER_STATE_LABELS.BOUGHT,
    NOT_BUYING: RESERVE_CUSTOMER_STATE_LABELS.NOT_BUYING,
  };

  private static rentScopeOf(businessType: string | null): 'WHOLE' | 'JOINT' | 'ANY' | 'CENTRALIZED' {
    if (businessType === 'WHOLE') return 'WHOLE';
    if (businessType === 'JOINT') return 'JOINT';
    if (businessType === 'CENTRALIZED') return 'CENTRALIZED';
    return 'ANY';
  }

  private static formatRange(min: Prisma.Decimal | null, max: Prisma.Decimal | null): string {
    if (!min && !max) return '';
    return `${min ? toMoneyStr(min) : ''}-${max ? toMoneyStr(max) : ''}`;
  }

  /** 电话搜索只对能看到完整电话的角色开放；其余角色一律不命中，避免按电话探测库里有没有这个客户。 */
  private buildReserveCustomerFilterConditions(
    tenant: TenantContext,
    filters: ReserveCustomerListFilters,
  ): Prisma.ReserveCustomerWhereInput[] {
    const phone = filters.phone !== undefined ? reserveCustomerPhone(filters.phone) : undefined;
    return [
      workStoreWhere(tenant, filters.storeId),
      ...(filters.demandKind ? [{ demandKind: filters.demandKind }] : []),
      ...(filters.purposeCode ? [{ purposeCode: filters.purposeCode }] : []),
      ...(filters.groupId ? [{ groupId: filters.groupId }] : []),
      ...(phone
        ? [tenant.isSuperManager ? { phoneHash: { in: phone.lookupHashes } } : { id: { in: [] as string[] } }]
        : []),
      ...(filters.publicOrPrivate ? [{ publicOrPrivate: filters.publicOrPrivate }] : []),
      ...(filters.clientState ? [{ clientState: filters.clientState }] : []),
      ...(filters.urgencyLevel ? [{ urgencyLevel: filters.urgencyLevel }] : []),
      ...(filters.demandTypeCode ? [{ demandTypeCode: filters.demandTypeCode }] : []),
      ...(filters.ids !== undefined ? [{ id: { in: filters.ids } }] : []),
      ...(filters.salesmanMemberId ? [{ salesmanMemberId: filters.salesmanMemberId }] : []),
      ...(filters.onlyMine
        ? [{ OR: [{ salesmanMemberId: tenant.memberId }, { followerMemberId: tenant.memberId }] }]
        : []),
    ];
  }

  private async loadMemberNames(tx: Prisma.TransactionClient, ids: Array<string | null | undefined>) {
    const unique = Array.from(new Set(ids.filter((v): v is string => Boolean(v))));
    const members = unique.length
      ? await tx.companyMember.findMany({ where: { id: { in: unique } }, select: { id: true, displayName: true } })
      : [];
    return new Map(members.map((m) => [m.id, m.displayName]));
  }

  private serializeReserveCustomerRow(
    c: Prisma.ReserveCustomerGetPayload<{ include: { store: { select: { storeName: true } } } }>,
    memberName: Map<string, string>,
  ) {
    const logs = Array.isArray(c.followUpLogs) ? c.followUpLogs : [];
    const layoutRooms =
      c.demandKind === 'BUY'
        ? asReserveCustomerBuyLayoutRooms(c.demandTypeCode)
        : asReserveCustomerLayoutRooms(c.demandTypeCode);
    return {
      id: c.id,
      storeId: c.storeId,
      storeName: c.store.storeName,
      groupId: c.groupId ?? null,
      demandKind: c.demandKind,
      contactType: c.contactType ?? null,
      dataSource: c.dataSource ?? RESERVE_CUSTOMER_DEFAULT_DATA_SOURCE,
      createdByMemberId: c.createdByMemberId ?? null,
      createdByName: c.createdByMemberId ? memberName.get(c.createdByMemberId) ?? null : null,
      clientSurname: c.clientSurname,
      salutation: c.salutation,
      phoneMasked: c.phoneMasked,
      seekRentAddress: c.seekRentAddress,
      businessType: c.businessType,
      rentScope: CrmService.rentScopeOf(c.businessType),
      rentTypeLabel: formatReserveCustomerRentTypeLabel(c.businessType),
      demandTypeCode: c.demandTypeCode,
      layoutRooms,
      layoutLabel:
        c.demandKind === 'BUY'
          ? layoutRooms ?? ''
          : formatReserveCustomerLayoutLabel(c.demandTypeCode, layoutRooms),
      buyHouseType: c.buyHouseType ?? null,
      buyHouseTypeLabel: c.buyHouseType ?? null,
      paymentMethod: c.paymentMethod ?? null,
      decorationDemand: c.decorationDemand ?? null,
      remark: c.remark ?? null,
      purposeCode: c.purposeCode,
      purposeLabel: formatReserveCustomerPurposeLabel(c.purposeCode),
      sourceChannelCode: c.sourceChannelCode,
      sourceChannelLabel: formatReserveCustomerSourceLabel(c.sourceChannelCode),
      minArea: c.minArea ? toMoneyStr(c.minArea) : null,
      maxArea: c.maxArea ? toMoneyStr(c.maxArea) : null,
      minMoney: c.minMoney ? toMoneyStr(c.minMoney) : null,
      maxMoney: c.maxMoney ? toMoneyStr(c.maxMoney) : null,
      urgencyLevel: c.urgencyLevel,
      clientState: c.clientState,
      publicOrPrivate: c.publicOrPrivate,
      salesmanMemberId: c.salesmanMemberId ?? null,
      salesmanName: c.salesmanMemberId ? memberName.get(c.salesmanMemberId) ?? null : null,
      followerMemberId: c.followerMemberId ?? null,
      followUpAt: c.followUpAt?.toISOString() ?? null,
      followUpCount: logs.length,
      followUpLogs: logs,
      createdAt: c.createdAt.toISOString(),
    };
  }

  private async buildReserveCustomerWhere(tx: Prisma.TransactionClient, tenant: TenantContext, filters: ReserveCustomerListFilters) {
    const conditions = [buildReserveCustomerScopeWhere(tenant), ...this.buildReserveCustomerFilterConditions(tenant, filters)];
    const surname = normalizeReserveCustomerStorageCompareValue(filters.clientSurname ?? '');
    if (surname) {
      // contains 使用 SQL LIKE。先按有序字面字符缩小范围，再用与写入相同的规范化精确核对旧姓氏。
      const letters = Array.from(surname, (letter) => letter.replace(/[\\%_]/g, '\\$&'));
      const direct = { contains: letters.join(''), mode: Prisma.QueryMode.insensitive };
      const matches: Prisma.ReserveCustomerWhereInput[] = [{ clientSurname: direct }];
      if (letters.length > 1) {
        const candidates = await tx.reserveCustomer.groupBy({
          by: ['clientSurname'],
          where: {
            AND: [
              ...conditions,
              { NOT: { clientSurname: direct } },
              { clientSurname: { contains: letters.join('%'), mode: Prisma.QueryMode.insensitive } },
            ],
          },
        });
        const needle = surname.toLowerCase();
        const historical = candidates.map((row) => row.clientSurname).filter((raw) =>
          normalizeReserveCustomerStorageCompareValue(raw).toLowerCase().includes(needle));
        if (historical.length) matches.push({ clientSurname: { in: historical } });
      }
      conditions.push({ OR: matches });
    }
    return { AND: conditions };
  }

  async getReserveCustomer(tenant: TenantContext, id: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const customer = await tx.reserveCustomer.findFirst({
        where: {
          AND: [
            buildReserveCustomerScopeWhere(tenant),
            { id, companyId: tenant.companyId, deletedAt: null },
          ],
        },
        include: { store: { select: { storeName: true } } },
      });
      if (!customer) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
      const memberName = await this.loadMemberNames(tx, [
        customer.createdByMemberId,
        customer.salesmanMemberId,
      ]);
      return this.serializeReserveCustomerRow(customer, memberName);
    });
  }

  async listReserveCustomers(tenant: TenantContext, filters: ReserveCustomerListFilters, page = 1, pageSize = 20) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where = await this.buildReserveCustomerWhere(tx, tenant, filters);

      const [items, total] = await Promise.all([
        tx.reserveCustomer.findMany({
          where,
          include: { store: { select: { storeName: true } } },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.reserveCustomer.count({ where }),
      ]);

      const memberName = await this.loadMemberNames(
        tx,
        items.flatMap((c) => [c.createdByMemberId, c.salesmanMemberId]),
      );
      return { items: items.map((c) => this.serializeReserveCustomerRow(c, memberName)), total };
    });
  }

  /** 导出与列表同口径：同一套作用域、同一套筛选、不含电话（含掩码）。 */
  async exportReserveCustomersXlsx(tenant: TenantContext, filters: ReserveCustomerListFilters): Promise<Buffer> {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rows = await tx.reserveCustomer.findMany({
        where: await this.buildReserveCustomerWhere(tx, tenant, filters),
        include: { store: { select: { storeName: true } } },
        orderBy: { createdAt: 'desc' },
        take: 5000,
      });
      const memberName = await this.loadMemberNames(
        tx,
        rows.flatMap((c) => [c.createdByMemberId, c.salesmanMemberId]),
      );

      const buyExport = filters.demandKind === 'BUY';
      /** 凡未指定 demandKind，结果集可能含求购行：列头不带单位，单元格按行标注元 / 万元。 */
      const mixedExport = !filters.demandKind;
      const matrix: Array<Array<string | number>> = rows.map((c) => {
        const row = this.serializeReserveCustomerRow(c, memberName);
        const urgencyLabel = row.urgencyLevel
          ? CrmService.RESERVE_CUSTOMER_URGENCY_LABEL[row.urgencyLevel] ?? row.urgencyLevel
          : '';
        const stateLabel = CrmService.RESERVE_CUSTOMER_STATE_LABEL[row.clientState] ?? row.clientState;
        const moneyRange = CrmService.formatRange(c.minMoney, c.maxMoney);
        const moneyCell = mixedExport && moneyRange
          ? `${moneyRange} ${c.demandKind === 'BUY' ? '万元' : '元'}`
          : moneyRange;
        if (buyExport) {
          return [
            row.storeName,
            row.clientSurname,
            row.seekRentAddress ?? '',
            row.layoutLabel,
            row.buyHouseTypeLabel ?? '',
            CrmService.formatRange(c.minArea, c.maxArea),
            CrmService.formatRange(c.minMoney, c.maxMoney),
            row.sourceChannelLabel,
            row.purposeLabel,
            row.salesmanName ?? '',
            urgencyLabel,
            row.paymentMethod ?? '',
            row.followUpCount,
            stateLabel,
            row.createdByName ?? '',
            formatReserveCustomerShanghaiDate(row.createdAt),
          ];
        }
        return [
          row.storeName,
          row.clientSurname,
          row.seekRentAddress ?? '',
          row.rentTypeLabel,
          row.layoutLabel,
          CrmService.formatRange(c.minArea, c.maxArea),
          moneyCell,
          row.sourceChannelLabel,
          row.purposeLabel,
          row.salesmanName ?? '',
          urgencyLabel,
          row.followUpCount,
          stateLabel,
          row.dataSource,
          row.createdByName ?? '',
          formatReserveCustomerShanghaiDate(row.createdAt),
        ];
      });
      return buildQftExcelBuffer(
        [
          ...(buyExport
            ? RESERVE_CUSTOMER_BUY_EXPORT_HEADERS
            : mixedExport
              ? RESERVE_CUSTOMER_MIXED_EXPORT_HEADERS
              : RESERVE_CUSTOMER_EXPORT_HEADERS),
        ],
        matrix,
      );
    });
  }

  /**
   * 防撞单规则的读写顺序：创建 / 改号先取共享锁再读规则；管理员修改规则先取排他锁再写配置。
   * 这样同一号码的写入与开关切换不会交错：读旧配置的写入一定在开关提交前完成，
   * 开关提交后的写入才会读到新配置，避免关闭期间的空去重键与开启后的去重键同时落库。
   * 锁函数放在 common，CRM 专用入口与通用 rules 入口共用同一把键。
   */
  private async loadProtectPolicyInTx(tx: Prisma.TransactionClient, companyId: string) {
    const cfg = await tx.businessRuleConfig.findUnique({
      where: {
        companyId_scopeType_scopeId_ruleDomain_ruleKey: {
          companyId,
          scopeType: 'COMPANY',
          scopeId: companyId,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'reserve_protect_policy',
        },
      },
    });
    const payload = (cfg?.rulePayload || {}) as Partial<{
      privateProtectDays: number;
      autoReleasePublicDays: number;
      maxPrivateCustomersPerStaff: number;
      reserveHousingRequireAudit: boolean;
      preventDuplicatePhone: boolean;
    }>;
    return {
      privateProtectDays: payload.privateProtectDays ?? 15,
      autoReleasePublicDays: payload.autoReleasePublicDays ?? 30,
      maxPrivateCustomersPerStaff: payload.maxPrivateCustomersPerStaff ?? 50,
      reserveHousingRequireAudit: payload.reserveHousingRequireAudit ?? true,
      preventDuplicatePhone: payload.preventDuplicatePhone ?? true,
    };
  }

  /** 本次提交的预算不允许为负数；历史行未提交的负值不在这里回扫。 */
  private assertReserveCustomerMoneyNonNegative(input: {
    minMoney?: string | null;
    maxMoney?: string | null;
  }): void {
    for (const [label, value] of [
      ['价格下限', input.minMoney],
      ['价格上限', input.maxMoney],
    ] as const) {
      if (value != null && Number(value) < 0) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `${label}不能为负数`,
        );
      }
    }
  }

  /** 本次提交的预算两侧都有值时比较上下限；历史行未提交的倒置区间不回扫。 */
  private assertReserveCustomerMoneyRange(input: {
    minMoney?: string | null;
    maxMoney?: string | null;
  }): void {
    if (
      input.minMoney != null &&
      input.maxMoney != null &&
      Number(input.minMoney) > Number(input.maxMoney)
    ) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '价格下限不能大于上限',
      );
    }
  }

  private assertReserveCustomerSurnameWritable(clientSurname: string | undefined): void {
    if (clientSurname === '') {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '客户姓名不能只包含空白字符');
    }
    if (hasContactMaskMarker(clientSurname)) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '客户姓名为脱敏占位，不能写回');
    }
  }

  /** 新式求租创建的户型必须是已采七个档位；旧格式创建继续走兼容分支。 */
  private assertReserveCustomerRentLayoutRooms(layoutRooms: string): void {
    if ((RESERVE_CUSTOMER_LAYOUT_ROOM_OPTIONS as readonly string[]).includes(layoutRooms) === false) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '求租需求户型不在已采档位内',
      );
    }
  }

  /** 求购专用选项只校验本次提交的值；null 表示清空。 */
  private assertReserveCustomerBuyFieldEnums(input: {
    purposeCode?: string | null;
    buyHouseType?: string | null;
    paymentMethod?: string | null;
  }): void {
    const checks = [
      ['购买用途', input.purposeCode, RESERVE_CUSTOMER_BUY_PURPOSE_OPTIONS],
      ['求购房型', input.buyHouseType, RESERVE_CUSTOMER_BUY_HOUSE_TYPE_OPTIONS],
      ['付款方式', input.paymentMethod, RESERVE_CUSTOMER_PAYMENT_METHOD_OPTIONS],
    ] as const;
    for (const [label, value, allowed] of checks) {
      if (value != null && !(allowed as readonly string[]).includes(value)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `${label}不在已采选项内`,
        );
      }
    }
  }

  private reserveCustomerDuplicateWhere(companyId: string, lookupHashes: string[], excludeId?: string) {
    return {
      companyId,
      deletedAt: null,
      phoneHash: { in: lookupHashes },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    } satisfies Prisma.ReserveCustomerWhereInput;
  }

  private async lockReserveCustomerPhone(
    tx: Prisma.TransactionClient,
    companyId: string,
    phoneHash: string,
  ): Promise<void> {
    // 事务级咨询锁：同公司同号码的“查重 + 插入 / 改号”串行化，
    // 提交或回滚后自动释放，不占用连接级锁。
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`${companyId}:${phoneHash}`}, 0))
    `;
  }

  /**
   * 公司级查重仍然生效；命中当前员工不可见的私客时只返回通用冲突提示，
   * 不把对方姓氏拼进 409 响应。必须在 lockReserveCustomerPhone 之后调用。
   */
  private async assertReserveCustomerPhoneNotDuplicated(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    lookupHashes: string[],
    excludeId?: string,
  ): Promise<void> {
    const baseWhere = this.reserveCustomerDuplicateWhere(tenant.companyId, lookupHashes, excludeId);
    const visible = await tx.reserveCustomer.findFirst({
      where: { AND: [baseWhere, buildReserveCustomerScopeWhere(tenant)] },
      select: { clientSurname: true },
    });
    if (visible) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `客户手机号已存在（防撞单保护已开启）：${visible.clientSurname}`,
      );
    }
    const hidden = await tx.reserveCustomer.findFirst({
      where: baseWhere,
      select: { id: true },
    });
    if (hidden) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        '客户手机号已存在（防撞单保护已开启）',
      );
    }
  }

  private isReserveCustomerUniqueViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
  }

  private assertReserveCustomerCreateStorage(input: CreateReserveCustomerRequest): void {
    if (reserveCustomerCreateHasForbiddenStorage(input)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '不得写入展示占位文案',
      );
    }
  }

  private assertReserveCustomerUpdateStorage(
    input: UpdateReserveCustomerRequest,
    existingBusinessType: string | null,
  ): void {
    if (reserveCustomerUpdateHasForbiddenStorage(input)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '不得写入展示占位文案',
      );
    }
    if (reserveCustomerUpdateForbidsCentralizedTransition(input, existingBusinessType)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '新编辑不得将求租类型设为集中（旧口径）',
      );
    }
  }

  async createReserveCustomer(tenant: TenantContext, input: CreateReserveCustomerRequest) {
    const clientSurname = normalizeReserveCustomerStorageCompareValue(input.clientSurname);
    this.assertReserveCustomerSurnameWritable(clientSurname);
    assertWritablePhone(input.phone);
    const phone = reserveCustomerPhone(input.phone);
    const qftRent = 'rentScope' in input ? input : null;
    const qftBuy = 'demandKind' in input && input.demandKind === 'BUY' ? input : null;
    const legacy = qftRent || qftBuy ? null : input;
    const qft = qftRent ?? qftBuy;
    const businessType = qftRent
      ? qftRent.rentScope === 'ANY'
        ? null
        : qftRent.rentScope
      : legacy && 'businessType' in legacy
        ? legacy.businessType ?? null
        : null;
    const demandTypeCode = qftRent
      ? qftRent.layoutRooms
      : qftBuy
        ? qftBuy.layoutRooms
        : legacy && 'demandTypeCode' in legacy
          ? legacy.demandTypeCode ?? null
          : null;
    this.assertReserveCustomerCreateStorage(input);
    this.assertReserveCustomerMoneyNonNegative(input);
    this.assertReserveCustomerMoneyRange(input);
    if (qftBuy) this.assertReserveCustomerBuyFieldEnums(qftBuy);
    if (qftRent) this.assertReserveCustomerRentLayoutRooms(qftRent.layoutRooms);

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const storeId = input.storeId ?? defaultWorkStoreId(tenant);
      assertWorkStoreWritable(tenant, storeId, '所属门店不存在或超出数据权限范围');
      const store = await tx.storeFront.findFirst({ where: { id: storeId, deletedAt: null }, select: { id: true } });
      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '目标门店不存在');
      }
      if (input.groupId && !(await tx.storeGroup.findFirst({
        where: { id: input.groupId, storeId, deletedAt: null }, select: { id: true },
      }))) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选门店下的关联分组不存在');
      }

      let salesmanMemberId = tenant.memberId;
      if (qft?.salesmanMemberId && qft.salesmanMemberId !== tenant.memberId) {
        if (tenant.dataRange === 'SELF') {
          throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '无权指定其他业务员');
        }
        await lockReserveCustomerAssignees(tx, tenant.companyId, [qft.salesmanMemberId]);
        const salesman = await tx.companyMember.findFirst({
          where: {
            id: qft.salesmanMemberId,
            companyId: tenant.companyId,
            storeId,
            ...eligibleReserveCustomerAssignee,
          },
          select: { id: true },
        });
        if (!salesman) {
          throw new DomainHttpException(
            HttpStatus.NOT_FOUND,
            ERROR_CODES.NOT_FOUND,
            '所选业务员不存在、不可用或无权查看该门店客源',
          );
        }
        salesmanMemberId = salesman.id;
      }

      await lockReserveProtectPolicyShared(tx, tenant.companyId);
      const policy = await this.loadProtectPolicyInTx(tx, tenant.companyId);

      if (policy.preventDuplicatePhone) {
        await this.lockReserveCustomerPhone(tx, tenant.companyId, phone.hash);
        await this.assertReserveCustomerPhoneNotDuplicated(tx, tenant, phone.lookupHashes);
      }

      if (policy.maxPrivateCustomersPerStaff > 0) {
        const currentCount = await tx.reserveCustomer.count({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            salesmanMemberId,
            publicOrPrivate: input.publicOrPrivate,
          },
        });
        if (currentCount >= policy.maxPrivateCustomersPerStaff) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            `已达到单人客户保护上限 (${policy.maxPrivateCustomersPerStaff})`,
          );
        }
      }

      const created = await tx.reserveCustomer.create({
        data: {
          companyId: tenant.companyId,
          storeId,
          groupId: input.groupId ?? (storeId === tenant.storeId ? tenant.groupId : null),
          demandKind: qftBuy ? 'BUY' : 'RENT',
          contactType: qft?.contactType ?? null,
          dataSource:
            (qftRent && 'dataSource' in qftRent ? qftRent.dataSource ?? '' : '').trim() ||
            RESERVE_CUSTOMER_DEFAULT_DATA_SOURCE,
          buyHouseType: qftBuy?.buyHouseType ?? null,
          paymentMethod: qftBuy?.paymentMethod ?? null,
          decorationDemand: qft?.decorationDemand ?? null,
          remark: qft?.remark ?? null,
          createdByMemberId: tenant.memberId,
          clientSurname,
          salutation: input.salutation ?? null,
          phoneEncrypted: encryptPii(phone.value),
          phoneHash: phone.hash,
          phoneDedupeKey: policy.preventDuplicatePhone ? phone.hash : null,
          phoneMasked: maskPhone(phone.value),
          seekRentAddress: input.seekRentAddress ?? null,
          businessType,
          demandTypeCode,
          purposeCode: input.purposeCode?.trim() || null,
          sourceChannelCode: input.sourceChannelCode ?? null,
          minArea: qft?.minArea ?? null,
          maxArea: qft?.maxArea ?? null,
          minMoney: input.minMoney ?? null,
          maxMoney: input.maxMoney ?? null,
          urgencyLevel: input.urgencyLevel ?? 'MEDIUM',
          clientState: 'FOLLOWING',
          publicOrPrivate: input.publicOrPrivate,
          salesmanMemberId,
          followerMemberId: salesmanMemberId,
          followUpAt: new Date(),
        },
        include: { store: { select: { storeName: true } } },
      }).catch((err: unknown) => {
        // 唯一索引兜底：并发在咨询锁之外到达时也只返回通用冲突，不泄露对方姓氏。
        if (this.isReserveCustomerUniqueViolation(err)) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '客户手机号已存在（防撞单保护已开启）',
          );
        }
        throw err;
      });

      return {
        id: created.id,
        demandKind: created.demandKind,
        clientSurname: created.clientSurname,
        salutation: created.salutation,
        phoneMasked: created.phoneMasked,
        clientState: created.clientState,
        publicOrPrivate: created.publicOrPrivate,
        salesmanMemberId: created.salesmanMemberId,
        followerMemberId: created.followerMemberId,
        createdByMemberId: created.createdByMemberId,
        dataSource: created.dataSource,
        storeName: created.store.storeName,
      };
    });
  }

  async updateReserveCustomer(tenant: TenantContext, id: string, input: UpdateReserveCustomerRequest) {
    // 只规范化本次实际提交的字段；省略字段继续保留旧值。
    const clientSurname = input.clientSurname;
    if (clientSurname !== undefined) {
      const message = reserveCustomerSurnameUpdateError(clientSurname);
      if (message) throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, message);
    }
    let submittedPhone: (ReturnType<typeof reserveCustomerPhone> & { requiresLegacyMatch: boolean }) | undefined;
    if (input.phone !== undefined) {
      const phoneStorageValue = normalizeReserveCustomerStorageCompareValue(input.phone);
      const message = reserveCustomerPhoneUpdateError(input.phone, phoneStorageValue);
      if (message) throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, message);
      const requiresLegacyMatch = input.phone !== phoneStorageValue;
      // 历史原号比对和精确查号使用同一超管权限，普通员工在查询前统一拒绝。
      if (requiresLegacyMatch && !tenant.isSuperManager) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, UNSUPPORTED_PHONE_UPDATE_MESSAGE);
      }
      submittedPhone = {
        ...reserveCustomerPhone(input.phone, phoneStorageValue),
        requiresLegacyMatch,
      };
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 同一行串行化：并发 PATCH 若分别只改下限/上限，后到的事务必须先看到前一笔提交后的区间再做校验，
      // 否则两边都基于旧区间通过校验，最终写出下限大于上限。只改备注不触发区间校验，但仍复用同一把行锁。
      await tx.$executeRaw`
        SELECT id FROM "reserve_customers"
        WHERE id = ${id}::uuid
          AND company_id = ${tenant.companyId}::uuid
          AND deleted_at IS NULL
        FOR UPDATE
      `;
      const existing = await tx.reserveCustomer.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
      await this.assertReserveCustomerInScope(tx, tenant, existing.id);
      if (existing.demandKind === 'BUY') {
        this.assertReserveCustomerBuyFieldEnums(input);
        if (input.rentScope !== undefined || input.businessType !== undefined) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '求购客源不得写入求租专用字段（rentScope / businessType）',
          );
        }
      } else if (input.buyHouseType !== undefined || input.paymentMethod !== undefined) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '求租客源不得写入求购专用字段（buyHouseType / paymentMethod）',
        );
      }
      if (
        input.clientState !== undefined &&
        !isReserveCustomerStateAllowedForDemandKind(input.clientState, existing.demandKind)
      ) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '客户状态与客源类型不符，不得写入求租 / 求购另一侧的状态',
        );
      }
      if (input.layoutRooms !== undefined && input.layoutRooms !== null && input.layoutRooms !== '') {
        const layoutMatchesDemandKind =
          existing.demandKind === 'BUY'
            ? asReserveCustomerBuyLayoutRooms(input.layoutRooms) != null
            : asReserveCustomerLayoutRooms(input.layoutRooms) != null;
        if (!layoutMatchesDemandKind) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '需求户型与客源类型不符，不得写入另一侧档位',
          );
        }
      }
      this.assertReserveCustomerUpdateStorage(input, existing.businessType);
      this.assertReserveCustomerMoneyNonNegative(input);

      // 只校验本次实际提交的区间字段；旧行只改备注时不因历史倒置区间被误伤。
      if (input.minArea !== undefined || input.maxArea !== undefined) {
        const nextMinArea = input.minArea !== undefined ? input.minArea : existing.minArea?.toString() ?? null;
        const nextMaxArea = input.maxArea !== undefined ? input.maxArea : existing.maxArea?.toString() ?? null;
        if (nextMinArea && nextMaxArea && Number(nextMinArea) > Number(nextMaxArea)) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '面积下限不能大于上限');
        }
      }
      if (input.minMoney !== undefined || input.maxMoney !== undefined) {
        const nextMinMoney = input.minMoney !== undefined ? input.minMoney : existing.minMoney?.toString() ?? null;
        const nextMaxMoney = input.maxMoney !== undefined ? input.maxMoney : existing.maxMoney?.toString() ?? null;
        if (nextMinMoney && nextMaxMoney && Number(nextMinMoney) > Number(nextMaxMoney)) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '价格下限不能大于上限');
        }
      }

      await lockReserveProtectPolicyShared(tx, tenant.companyId);
      const policy = await this.loadProtectPolicyInTx(tx, tenant.companyId);
      let phone = submittedPhone;
      let canNormalizeLegacyPhone = false;
      // 查询哈希仅用于定位可能的原号。按旧录入规则核对明文，原样重提时保留整组旧字段。
      if (phone && existing.phoneDedupeKey === null && existing.phoneEncrypted != null &&
          existing.phoneHash != null && phone.lookupHashes.includes(existing.phoneHash)) {
        const stored = decryptPii(existing.phoneEncrypted);
        if (stored === input.phone || stored === phone.legacyValue) phone = undefined;
        else if (phone.legacyValue !== phone.value) {
          // 保留已有格式字符的旧号改大小写时的规范化与撞单行为。
          canNormalizeLegacyPhone = stored.toLowerCase() === phone.legacyValue.toLowerCase();
        }
      }
      // 只有实际写入的哈希仍是旧哈希，才可在显式编辑（如仅改大小写）时沿用历史空键。
      const keepHistoricalKeyEmpty = existing.phoneDedupeKey === null && phone?.hash === existing.phoneHash;
      const protectNewNumber = policy.preventDuplicatePhone && !keepHistoricalKeyEmpty;
      if (phone && protectNewNumber) {
        await this.lockReserveCustomerPhone(tx, tenant.companyId, phone.hash);
        await this.assertReserveCustomerPhoneNotDuplicated(tx, tenant, phone.lookupHashes, id);
      }
      if (phone?.requiresLegacyMatch && !canNormalizeLegacyPhone) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, UNSUPPORTED_PHONE_UPDATE_MESSAGE);
      }

      if (
        input.publicOrPrivate !== undefined &&
        input.publicOrPrivate !== existing.publicOrPrivate &&
        policy.maxPrivateCustomersPerStaff > 0
      ) {
        const ownerId = existing.salesmanMemberId ?? tenant.memberId;
        const currentCount = await tx.reserveCustomer.count({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            salesmanMemberId: ownerId,
            publicOrPrivate: input.publicOrPrivate,
            id: { not: id },
          },
        });
        if (currentCount >= policy.maxPrivateCustomersPerStaff) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            `已达到单人客户保护上限 (${policy.maxPrivateCustomersPerStaff})`,
          );
        }
      }

      const nextLogs = this.prependFollowUpLog(existing.followUpLogs, input.followUpNote, tenant.displayName);

      let businessTypePatch: 'WHOLE' | 'JOINT' | 'CENTRALIZED' | null | undefined;
      if (input.rentScope !== undefined) {
        if (input.rentScope === 'ANY') businessTypePatch = null;
        else businessTypePatch = input.rentScope;
      } else if (input.businessType !== undefined) {
        businessTypePatch = input.businessType;
      }

      let demandTypeCodePatch: string | null | undefined;
      if (input.layoutRooms !== undefined) {
        demandTypeCodePatch =
          input.layoutRooms === null || input.layoutRooms === '' ? null : input.layoutRooms;
      }

      const updated = await tx.reserveCustomer.update({
        where: { id },
        data: {
          ...(clientSurname !== undefined ? { clientSurname } : {}),
          ...(input.salutation !== undefined ? { salutation: input.salutation } : {}),
          ...(phone !== undefined
            ? {
                phoneEncrypted: encryptPii(phone.value),
                phoneHash: phone.hash,
                phoneDedupeKey: protectNewNumber ? phone.hash : null,
                phoneMasked: maskPhone(phone.value),
              }
            : {}),
          ...(input.seekRentAddress !== undefined ? { seekRentAddress: input.seekRentAddress } : {}),
          ...(businessTypePatch !== undefined ? { businessType: businessTypePatch } : {}),
          ...(input.contactType !== undefined ? { contactType: input.contactType } : {}),
          ...(input.dataSource !== undefined ? { dataSource: input.dataSource } : {}),
          ...(demandTypeCodePatch !== undefined ? { demandTypeCode: demandTypeCodePatch } : {}),
          ...(input.purposeCode !== undefined ? { purposeCode: input.purposeCode } : {}),
          ...(input.buyHouseType !== undefined ? { buyHouseType: input.buyHouseType } : {}),
          ...(input.paymentMethod !== undefined ? { paymentMethod: input.paymentMethod } : {}),
          ...(input.decorationDemand !== undefined ? { decorationDemand: input.decorationDemand } : {}),
          ...(input.remark !== undefined ? { remark: input.remark } : {}),
          ...(input.sourceChannelCode !== undefined ? { sourceChannelCode: input.sourceChannelCode } : {}),
          ...(input.minArea !== undefined ? { minArea: input.minArea } : {}),
          ...(input.maxArea !== undefined ? { maxArea: input.maxArea } : {}),
          ...(input.minMoney !== undefined ? { minMoney: input.minMoney } : {}),
          ...(input.maxMoney !== undefined ? { maxMoney: input.maxMoney } : {}),
          ...(input.clientState !== undefined ? { clientState: input.clientState } : {}),
          ...(input.publicOrPrivate !== undefined ? { publicOrPrivate: input.publicOrPrivate } : {}),
          ...(input.urgencyLevel !== undefined ? { urgencyLevel: input.urgencyLevel } : {}),
          ...(nextLogs ? { followUpLogs: nextLogs as Prisma.InputJsonValue, followUpAt: new Date() } : {}),
          ...(!nextLogs && input.followUpNow ? { followUpAt: new Date() } : {}),
        },
      }).catch((err: unknown) => {
        if (this.isReserveCustomerUniqueViolation(err)) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.CONFLICT,
            '客户手机号已存在（防撞单保护已开启）',
          );
        }
        throw err;
      });
      return {
        id: updated.id,
        clientSurname: updated.clientSurname,
        salutation: updated.salutation,
        phoneMasked: updated.phoneMasked,
        clientState: updated.clientState,
        publicOrPrivate: updated.publicOrPrivate,
        salesmanMemberId: updated.salesmanMemberId,
        followerMemberId: updated.followerMemberId,
        urgencyLevel: updated.urgencyLevel,
        followUpAt: updated.followUpAt?.toISOString() ?? null,
        followUpLogs: Array.isArray(updated.followUpLogs) ? updated.followUpLogs : [],
      };
    });
  }

  async deleteReserveCustomer(tenant: TenantContext, id: string): Promise<void> {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 先锁行再原子校验可见范围，避免改派事务持锁期间按旧归属通过检查后误删已转走的私客。
      await tx.$executeRaw`
        SELECT id FROM "reserve_customers"
        WHERE id = ${id}::uuid
          AND company_id = ${tenant.companyId}::uuid
          AND deleted_at IS NULL
        FOR UPDATE
      `;
      const res = await tx.reserveCustomer.updateMany({
        where: {
          AND: [
            buildReserveCustomerScopeWhere(tenant),
            { id, companyId: tenant.companyId, deletedAt: null },
          ],
        },
        data: { deletedAt: new Date() },
      });
      if (res.count === 0) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Reserve customer not found');
      }
    });
  }

  async getCrmRankings(tenant: TenantContext) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const allowedStores = resolveAllowedStoreIds(tenant);
      const storeWhere = allowedStores
        ? allowedStores.length === 1
          ? { storeId: allowedStores[0] }
          : { storeId: { in: allowedStores } }
        : {};
      const contextWhere = workStoreWhere(tenant);
      const [members, reserveHousings, reserveCustomers, housings, rooms] = await Promise.all([
        tx.companyMember.findMany({
          where: { AND: [contextWhere, storeWhere], employmentStatus: { in: ['ACTIVE', 'PROBATION'] }, isDisabled: false },
          include: { store: { select: { storeName: true } } },
          orderBy: [{ createdAt: 'asc' }],
        }),
        tx.reserveHousing.findMany({
          where: { AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true, deletedAt: true, renovationState: true, createdAt: true },
        }),
        tx.reserveCustomer.findMany({
          where: { deletedAt: null, AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true, clientState: true, publicOrPrivate: true },
        }),
        tx.housing.findMany({
          where: { deletedAt: null, AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true },
        }),
        tx.room.findMany({
          where: { deletedAt: null, AND: [contextWhere, storeWhere] },
          select: { salesmanMemberId: true, leaseState: true },
        }),
      ]);

      // 软删的储备房源不进排行（验收清单第 12 条）。转正式房源的转化数单独统计。
      const liveHousings = reserveHousings.filter((r) => r.deletedAt === null);
      const monthKeys = recentMonthKeys(6);
      const currentMonth = monthKeys[monthKeys.length - 1];

      const rankings = members.map((m) => {
        const rhList = liveHousings.filter((r) => r.salesmanMemberId === m.id);
        const convertedList = reserveHousings.filter(
          (r) => r.salesmanMemberId === m.id && r.deletedAt !== null && r.renovationState === '已转正式房源',
        );
        const rcList = reserveCustomers.filter((c) => c.salesmanMemberId === m.id);
        const hCount = housings.filter((h) => h.salesmanMemberId === m.id).length;
        const leasedRoomCount = rooms.filter((r) => r.salesmanMemberId === m.id && r.leaseState === 'LEASED').length;
        const convertedCount = convertedList.length;
        const signedCustomerCount = rcList.filter((c) => c.clientState === 'SIGNED').length;
        const score = rhList.length * 10 + convertedCount * 20 + rcList.length * 5 + signedCustomerCount * 25 + hCount * 15;
        return {
          memberId: m.id,
          displayName: m.displayName,
          storeName: m.store.storeName,
          reserveHousingCount: rhList.length,
          reserveHousingThisMonthCount: rhList.filter((r) => toMonthKey(r.createdAt) === currentMonth).length,
          convertedHousingCount: convertedCount,
          reserveCustomerCount: rcList.length,
          privateCustomerCount: rcList.filter((c) => c.publicOrPrivate === 1).length,
          signedCustomerCount,
          formalHousingCount: hCount,
          leasedRoomCount,
          score,
        };
      });

      rankings.sort((a, b) => b.score - a.score);
      const liveMonthly = monthKeys.map((month) => ({
        month,
        count: liveHousings.filter((r) => toMonthKey(r.createdAt) === month).length,
      }));
      return {
        summary: {
          totalReserveHousings: liveHousings.length,
          totalReserveCustomers: reserveCustomers.length,
          privateCustomers: reserveCustomers.filter((c) => c.publicOrPrivate === 1).length,
          publicCustomers: reserveCustomers.filter((c) => c.publicOrPrivate === 2).length,
          signedCustomers: reserveCustomers.filter((c) => c.clientState === 'SIGNED').length,
        },
        /** 右侧栏「房源增量分析」用：近 6 个月（含本月）录入套数。 */
        reserveHousingMonthly: liveMonthly,
        /** 右侧栏「当前员工录入分析」用：当前用户在本工作范围、本月与累计录入套数。 */
        reserveHousingForCurrentMember: {
          memberId: tenant.memberId,
          thisMonthCount: liveHousings.filter(
            (r) => r.salesmanMemberId === tenant.memberId && toMonthKey(r.createdAt) === currentMonth,
          ).length,
          totalCount: liveHousings.filter((r) => r.salesmanMemberId === tenant.memberId).length,
        },
        rankings,
      };
    });
  }

  async getProtectRuleConfig(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const cfg = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId,
            scopeType: 'COMPANY',
            scopeId: companyId,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'reserve_protect_policy',
          },
        },
      });
      const payload = (cfg?.rulePayload || {}) as Partial<{
        privateProtectDays: number;
        autoReleasePublicDays: number;
        maxPrivateCustomersPerStaff: number;
        reserveHousingRequireAudit: boolean;
        preventDuplicatePhone: boolean;
      }>;
      return {
        privateProtectDays: payload.privateProtectDays ?? 15,
        autoReleasePublicDays: payload.autoReleasePublicDays ?? 30,
        maxPrivateCustomersPerStaff: payload.maxPrivateCustomersPerStaff ?? 50,
        reserveHousingRequireAudit: payload.reserveHousingRequireAudit ?? true,
        preventDuplicatePhone: payload.preventDuplicatePhone ?? true,
      };
    });
  }

  async upsertProtectRuleConfig(
    tenant: TenantContext,
    input: {
      privateProtectDays: number;
      autoReleasePublicDays: number;
      maxPrivateCustomersPerStaff: number;
      reserveHousingRequireAudit: boolean;
      preventDuplicatePhone: boolean;
    },
  ) {
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '仅企业级管理员可修改全公司 CRM 防撞单与私客保护规则',
      );
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      // 与创建 / 改号共用同一把规则锁，保证开关切换与同号写入有确定的先后顺序。
      await lockReserveProtectPolicyExclusive(tx, tenant.companyId);
      const saved = await tx.businessRuleConfig.upsert({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'CRM_PROTECT',
            ruleKey: 'reserve_protect_policy',
          },
        },
        create: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'CRM_PROTECT',
          ruleKey: 'reserve_protect_policy',
          rulePayload: input as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
        update: {
          rulePayload: input as unknown as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
      });
      return saved.rulePayload as typeof input;
    });
  }

  async listReserveCustomerTransferCandidates(tenant: TenantContext, ids: string[], oldSalesmanMemberId?: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const { eligibleIds } = await reserveCustomerTransferOptions(tx, tenant, ids, oldSalesmanMemberId);
      return eligibleIds;
    });
  }

  async batchTransferReserveSalesman(
    tenant: TenantContext,
    target: 'HOUSING' | 'CUSTOMER',
    input: {
      targetType?: 'RESERVE_CUSTOMER' | 'RESERVE_HOUSING';
      ids: string[];
      newSalesmanMemberId: string;
      newFollowerMemberId?: string | null;
      oldSalesmanMemberId?: string;
    },
  ) {
    const isSameSalesman = target === 'CUSTOMER'
      ? input.oldSalesmanMemberId?.toLowerCase() === input.newSalesmanMemberId.toLowerCase()
      : input.oldSalesmanMemberId === input.newSalesmanMemberId;
    if (isSameSalesman) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '原业务员与新业务员不能为同一人',
      );
    }

    const uniqueIds = Array.from(new Set(input.ids));
    if (uniqueIds.length === 0) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'ids 不能为空',
      );
    }

    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const recipientIds = new Set([input.newSalesmanMemberId]);
      if (input.newFollowerMemberId) recipientIds.add(input.newFollowerMemberId);
      let targetIds = uniqueIds;
      if (target === 'CUSTOMER') {
        await lockReserveCustomerTransfer(tx, tenant.companyId, uniqueIds, [...recipientIds]);
        const options = await reserveCustomerTransferOptions(tx, tenant, uniqueIds, input.oldSalesmanMemberId, [...recipientIds]);
        if (options.eligibleIds.length !== recipientIds.size) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所选接手人不可用或无权查看目标客源');
        }
        targetIds = options.targetIds;
      }

      // 原业务员只须属于本公司，即使已停用也可以转出。房源沿用原先的公司成员校验。
      const membershipIds = target === 'HOUSING' ? new Set(recipientIds) : new Set<string>();
      if (input.oldSalesmanMemberId) membershipIds.add(input.oldSalesmanMemberId);
      if (membershipIds.size && await tx.companyMember.count({
        where: { companyId: tenant.companyId, id: { in: [...membershipIds] } },
      }) !== membershipIds.size) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '指定业务员或跟进人不存在或不属于当前企业');
      }
      if (target === 'HOUSING') {
        const count = await tx.reserveHousing.count({
          where: { AND: [this.buildReserveHousingScopeWhere(tenant), { companyId: tenant.companyId, id: { in: uniqueIds } }] },
        });
        if (count !== uniqueIds.length) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '部分或全部目标线索不存在或超出数据权限范围');
        }
      }

      const resolvedFollowerId =
        input.newFollowerMemberId !== undefined ? input.newFollowerMemberId : input.newSalesmanMemberId;

      let updatedCount = 0;
      if (target === 'HOUSING') {
        const res = await tx.reserveHousing.updateMany({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            id: { in: uniqueIds },
            ...(input.oldSalesmanMemberId ? { salesmanMemberId: input.oldSalesmanMemberId } : {}),
          },
          data: {
            salesmanMemberId: input.newSalesmanMemberId,
            followerMemberId: resolvedFollowerId,
          },
        });
        updatedCount = res.count;
      } else {
        const res = await tx.reserveCustomer.updateMany({
          where: {
            companyId: tenant.companyId,
            deletedAt: null,
            AND: [buildReserveCustomerScopeWhere(tenant)],
            id: { in: targetIds },
            ...(input.oldSalesmanMemberId ? { salesmanMemberId: input.oldSalesmanMemberId } : {}),
          },
          data: {
            salesmanMemberId: input.newSalesmanMemberId,
            followerMemberId: resolvedFollowerId,
          },
        });
        updatedCount = res.count;
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: target === 'HOUSING' ? 'ReserveHousing' : 'ReserveCustomer',
        entityId: input.newSalesmanMemberId,
        actionCode: target === 'HOUSING' ? 'CRM_RESERVE_HOUSING_BATCH_SALESMAN' : 'CRM_RESERVE_CUSTOMER_BATCH_SALESMAN',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          target,
          targetType: input.targetType ?? (target === 'HOUSING' ? 'RESERVE_HOUSING' : 'RESERVE_CUSTOMER'),
          oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
          newSalesmanMemberId: input.newSalesmanMemberId,
          newFollowerMemberId: resolvedFollowerId ?? null,
          ids: uniqueIds,
          updatedCount,
        },
      });

      await appendOutboxEvent(
        tx,
        tenant.companyId,
        target === 'HOUSING' ? 'ReserveHousing' : 'ReserveCustomer',
        input.newSalesmanMemberId,
        'crm.batch_salesman_transferred',
        {
          target,
          oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
          newSalesmanMemberId: input.newSalesmanMemberId,
          newFollowerMemberId: resolvedFollowerId ?? null,
          updatedCount,
        },
      );

      return {
        target,
        targetType: input.targetType ?? (target === 'HOUSING' ? 'RESERVE_HOUSING' : 'RESERVE_CUSTOMER'),
        updatedCount,
        oldSalesmanMemberId: input.oldSalesmanMemberId ?? null,
        newSalesmanMemberId: input.newSalesmanMemberId,
        newFollowerMemberId: resolvedFollowerId ?? null,
      };
    });
  }
}

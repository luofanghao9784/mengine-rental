import type { CoreBizType, CoreField3BizMatrix, VisibleRangePolicyDto } from '@mengine/contracts';
import { AUTH_CODES } from '@mengine/contracts';
import { toMoneyStr } from './money';
import { maskBankAccount, maskPersonName, maskPhone } from './crypto';

export interface MemberScopeContext {
  memberId: string;
  storeId: string;
  groupId: string | null;
  cityStoreIds?: string[];
  primaryVisibleStoreIds?: string[];
  isSuperManager: boolean;
  dataRange: 'SELF' | 'GROUP' | 'STORE' | 'CITY' | 'COMPANY';
  visibleRangePolicy: VisibleRangePolicyDto;
  fieldMaskingConfig: Record<string, boolean>;
  authCodes: string[];
}

export function buildRoomDataScopeWhere(ctx: MemberScopeContext): Record<string, unknown> {
  const baseFilter = { deletedAt: null };
  if (ctx.isSuperManager || ctx.dataRange === 'COMPANY') {
    return baseFilter;
  }

  const p = ctx.visibleRangePolicy;
  const allowedStoreIds = Array.isArray(p.canSeeStoreIds) ? p.canSeeStoreIds : [];
  const primaryStoreIds = ctx.primaryVisibleStoreIds ?? (
    ctx.dataRange === 'CITY'
      ? Array.from(new Set([ctx.storeId, ...(ctx.cityStoreIds || []), ...allowedStoreIds]))
      : ctx.dataRange === 'STORE'
        ? Array.from(new Set([ctx.storeId, ...allowedStoreIds]))
        : [ctx.storeId]);
  const primaryStoreFilter =
    primaryStoreIds.length === 1 ? { storeId: primaryStoreIds[0] } : { storeId: { in: primaryStoreIds } };

  // QFT 本人(SELF)数据范围不对 roomButlerMemberId 做默认直系匹配（房管家≠收房业务员）。
  const directRoomMemberMatchers =
    ctx.dataRange === 'SELF'
      ? [
          { salesmanMemberId: ctx.memberId },
          { helperMemberId: ctx.memberId },
          { butlerMemberId: ctx.memberId },
        ]
      : [
          { salesmanMemberId: ctx.memberId },
          { helperMemberId: ctx.memberId },
          { butlerMemberId: ctx.memberId },
          { roomButlerMemberId: ctx.memberId },
        ];

  const orBranches: Record<string, unknown>[] = [
    // Always see rooms directly assigned within primary store scope
    // (Do NOT put housing.* here so frozen-room exclusion invariants hold.)
    {
      ...primaryStoreFilter,
      OR: directRoomMemberMatchers,
    },
  ];

  // Branch 1b: SELF dataRange housing-level visibility with store + frozen/state policy enforcement
  if (ctx.dataRange === 'SELF') {
    const selfHousingMatcher =
      p.viewRefineDataMode === 3
        ? { OR: [{ housing: { salesmanMemberId: ctx.memberId } }, { housing: { helperMemberId: ctx.memberId } }] }
        : p.viewRefineDataMode === 2
          ? { housing: { butlerMemberId: ctx.memberId } }
          : {
              OR: [
                { housing: { butlerMemberId: ctx.memberId } },
                { housing: { salesmanMemberId: ctx.memberId } },
                { housing: { helperMemberId: ctx.memberId } },
              ],
            };
    const selfHousingAnd: Record<string, unknown>[] = [primaryStoreFilter, selfHousingMatcher];
    if (!p.canSeeOtherDepositStatus) selfHousingAnd.push({ leaseState: { not: 'RESERVED' } });
    if (!p.canSeeOtherTreatCheckOut) selfHousingAnd.push({ treatCheckOut: false });
    if (!p.canSeeOtherTreatBarter) selfHousingAnd.push({ treatBarter: false });
    if (!p.canSeeOtherTreatSublease) selfHousingAnd.push({ treatSublease: false });
    if (!p.canSeeRoomIsFreeze) selfHousingAnd.push({ isFrozen: false });
    orBranches.push({ AND: selfHousingAnd });
  }

  // Branch 2: Same group / same store / same city
  if (ctx.dataRange === 'GROUP' || ctx.dataRange === 'STORE' || ctx.dataRange === 'CITY') {
    const scopeAndConditions: Record<string, unknown>[] = [];
    if (ctx.dataRange === 'GROUP') {
      const allowedGroups = Array.from(
        new Set([...(ctx.groupId ? [ctx.groupId] : []), ...p.canSeeStoreGroupIds]),
      );
      if (allowedGroups.length > 0) {
        scopeAndConditions.push({
          OR: [
            { ...primaryStoreFilter, groupId: { in: allowedGroups } },
            ...(ctx.primaryVisibleStoreIds && p.canSeeStoreGroupIds.length > 0
              ? [{ groupId: { in: p.canSeeStoreGroupIds } }]
              : []),
          ],
        });
      } else {
        scopeAndConditions.push({ ...primaryStoreFilter, salesmanMemberId: ctx.memberId });
      }
    } else {
      scopeAndConditions.push(
        ctx.primaryVisibleStoreIds && p.canSeeStoreGroupIds.length > 0
          ? { OR: [primaryStoreFilter, { groupId: { in: p.canSeeStoreGroupIds } }] }
          : primaryStoreFilter,
      );
    }

    if (p.primaryScopeMode === 'SELF_RELATED') {
      if (p.viewRefineDataMode === 2) {
        scopeAndConditions.push({
          OR: [
            { butlerMemberId: ctx.memberId },
            { roomButlerMemberId: ctx.memberId },
            { salesmanMemberId: ctx.memberId },
            { helperMemberId: ctx.memberId },
            { housing: { butlerMemberId: ctx.memberId } },
          ],
        });
      } else if (p.viewRefineDataMode === 3) {
        scopeAndConditions.push({
          OR: [{ housing: { salesmanMemberId: ctx.memberId } }, { housing: { helperMemberId: ctx.memberId } }],
        });
      }
    }

    if (!p.canSeeOtherDepositStatus) {
      scopeAndConditions.push({ leaseState: { not: 'RESERVED' } });
    }
    if (!p.canSeeOtherTreatCheckOut) {
      scopeAndConditions.push({ treatCheckOut: false });
    }
    if (!p.canSeeOtherTreatBarter) {
      scopeAndConditions.push({ treatBarter: false });
    }
    if (!p.canSeeOtherTreatSublease) {
      scopeAndConditions.push({ treatSublease: false });
    }
    if (!p.canSeeRoomIsFreeze) {
      scopeAndConditions.push({ isFrozen: false });
    }

    orBranches.push({ AND: scopeAndConditions });
  }

  // Branch 3: Cross-store room visibility matrix (8 booleans + group whitelist)
  const crossSubConditions: Record<string, unknown>[] = [];
  if (p.otherStoreNotRented) {
    crossSubConditions.push({ leaseState: 'VACANT', isFrozen: false });
  }
  if (p.otherStoreOneselfDepositStatus) {
    crossSubConditions.push({
      leaseState: 'RESERVED',
      OR: [{ salesmanMemberId: ctx.memberId }, { helperMemberId: ctx.memberId }],
    });
  }
  if (p.otherStoreOneselfAlreadyRented) {
    crossSubConditions.push({
      leaseState: 'LEASED',
      OR: [{ salesmanMemberId: ctx.memberId }, { helperMemberId: ctx.memberId }],
    });
  }
  if (p.otherStoreOneselfAlreadyRecv) {
    crossSubConditions.push({
      OR: [{ housing: { salesmanMemberId: ctx.memberId } }, { housing: { helperMemberId: ctx.memberId } }],
    });
  }
  if (p.otherStoreOtherTreatCheckOut) {
    crossSubConditions.push({ treatCheckOut: true });
  }
  if (p.otherStoreOtherTreatBarter) {
    crossSubConditions.push({ treatBarter: true });
  }
  if (p.otherStoreOtherTreatSublease) {
    crossSubConditions.push({ treatSublease: true });
  }
  if (p.otherStoreRoomIsFreeze) {
    crossSubConditions.push({ isFrozen: true });
  }

  if (crossSubConditions.length > 0) {
    const crossBranch: Record<string, unknown> = {
      storeId:
        Array.isArray(p.otherStoreIds) && p.otherStoreIds.length > 0
          ? { in: p.otherStoreIds }
          : { not: ctx.storeId },
      OR: crossSubConditions,
    };
    if (p.otherStoreGroupIds.length > 0) {
      crossBranch.groupId = { in: p.otherStoreGroupIds };
    }
    orBranches.push(crossBranch);
  }

  return {
    AND: [baseFilter, { OR: orBranches }],
  };
}

export interface RoomActionInput {
  leaseState: 'VACANT' | 'RESERVED' | 'LEASED' | 'EXPIRED';
  isFrozen: boolean;
}

export function evaluateRoomAvailableActions(room: RoomActionInput, authCodes: string[], isSuper: boolean): string[] {
  const has = (code: string) => isSuper || authCodes.includes(code);
  const actions: string[] = [];

  if (room.leaseState === 'VACANT' && !room.isFrozen) {
    if (has(AUTH_CODES.CONTRACT_TREATY_CREATE)) actions.push('register_tenant');
    if (has(AUTH_CODES.LEASE_ROOM_REGISTER_DEPOSIT)) actions.push('register_deposit');
  } else if (room.leaseState === 'RESERVED' && !room.isFrozen) {
    if (has(AUTH_CODES.CONTRACT_TREATY_CREATE)) actions.push('register_tenant');
    if (has(AUTH_CODES.LEASE_ROOM_REGISTER_DEPOSIT)) actions.push('refund_deposit');
  } else if (room.leaseState === 'LEASED' || room.leaseState === 'EXPIRED') {
    if (has(AUTH_CODES.FINANCE_BILL_VIEW)) actions.push('tenant_bill');
    if (has(AUTH_CODES.CONTRACT_TREATY_SIGN)) actions.push('e_contract');
    if (has(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)) actions.push('checkout', 'transfer', 'exchange');
    if (has(AUTH_CODES.CONTRACT_TREATY_CREATE)) actions.push('renew', 'extend');
    if (
      has(AUTH_CODES.WHOLE_TENANT_UPDATE) ||
      has(AUTH_CODES.JOINT_TENANT_UPDATE) ||
      has(AUTH_CODES.FOCUS_TENANT_UPDATE) ||
      has(AUTH_CODES.CONTRACT_TREATY_CREATE)
    ) {
      actions.push('edit_tenant');
    }
    if (has(AUTH_CODES.FINANCE_BILL_CREATE)) actions.push('cash_coupon', 'add_arrears');
  }

  if (has(AUTH_CODES.LEASE_HOUSING_VIEW)) {
    actions.push('delivery_assets');
  }
  if (has(AUTH_CODES.LEASE_HOUSING_WRITE)) {
    actions.push('edit_room');
  }
  if (
    has(AUTH_CODES.ADD_WHOLE_BURLER) ||
    has(AUTH_CODES.ADD_JOINT_BURLER) ||
    has(AUTH_CODES.ADD_FOCUS_BURLER) ||
    has(AUTH_CODES.LEASE_HOUSING_WRITE)
  ) {
    actions.push('assign_butler', 'assign_room_butler');
  }
  if (
    has(AUTH_CODES.WHOLE_EDIT_HOUSING_SALEMAN) ||
    has(AUTH_CODES.JOINT_EDIT_HOUSING_SALEMAN) ||
    has(AUTH_CODES.FOCUS_EDIT_HOUSING_SALEMAN) ||
    has(AUTH_CODES.LEASE_HOUSING_WRITE)
  ) {
    actions.push('batch_salesman');
  }
  if (has(AUTH_CODES.WORKORDER_REPAIR_MANAGE)) {
    actions.push('repair', 'clean');
  }
  if (has(AUTH_CODES.LEASE_ROOM_STATE_CHANGE)) {
    actions.push('dirty_room', 'config_room', 'freeze_room');
  }
  if (has(AUTH_CODES.FINANCE_BILL_CREATE)) {
    actions.push('quick_bill');
  }

  return Array.from(new Set(actions));
}

export interface RawRoomProjectionInput {
  id: string;
  housingId: string;
  storeId: string;
  groupId?: string | null;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  houseCode: string;
  roomNumber: string;
  roomTypeName?: string | null;
  floorNumber?: number | null;
  insideAreaSqm?: { toString(): string } | null;
  orientation?: string | null;
  hasPrivateBath?: boolean;
  hasBalcony?: boolean;
  hasAirConditioner?: boolean;
  houseTags?: unknown;
  leaseState: 'VACANT' | 'RESERVED' | 'LEASED' | 'EXPIRED';
  isDirty: boolean;
  isConfiguring: boolean;
  isFrozen: boolean;
  treatCheckOut: boolean;
  treatSublease: boolean;
  treatBarter: boolean;
  pricingAmount: { toString(): string };
  lowPriceAmount: { toString(): string } | null;
  ownerFloorPrice: { toString(): string } | null;
  vacantDays: number | null;
  version: number;
  salesmanMemberId?: string | null;
  helperMemberId?: string | null;
  butlerMemberId?: string | null;
  roomButlerMemberId?: string | null;
  activeTenantName?: string | null;
  activeTenantPhoneMasked?: string | null;
  activeSalesmanName?: string | null;
  activeHelperName?: string | null;
  activeTenantOtherPhone?: string | null;
  activeTenantIdAddress?: string | null;
  landlordName?: string | null;
  landlordPhoneMasked?: string | null;
  landlordPayeeName?: string | null;
  landlordBankAccountMasked?: string | null;
  landlordBankName?: string | null;
}

export function evaluateFieldPermissions(ctx: MemberScopeContext): Record<string, boolean> {
  const cfg = ctx.fieldMaskingConfig || {};
  const allow = (key: string, defaultIfSuper = true) =>
    ctx.isSuperManager ? defaultIfSuper : cfg[key] === true;

  return {
    viewHouseJoePrice: allow('viewHouseJoePrice'),
    viewTenantsPhone: allow('viewTenantsPhone'),
    viewTenantsName: allow('viewTenantsName'),
    viewIdCard: allow('viewIdCard'),
    viewLeasePrice: allow('viewLeasePrice'),
    viewTenantsDepositMoney: allow('viewTenantsDepositMoney'),
    viewHouseDepositMoney: allow('viewHouseDepositMoney'),
    viewHouseName: allow('viewHouseName'),
    viewHousePhone: allow('viewHousePhone'),
    viewTransferBank: allow('viewTransferBank'),
    viewAccountNumber: allow('viewAccountNumber'),
    viewTransferAccounts: allow('viewTransferAccounts'),
    viewTenantsHelperName: allow('viewTenantsHelperName'),
    viewTenantsSalesmanName: allow('viewTenantsSalesmanName'),
    viewTenantsOtherPhone: allow('viewTenantsOtherPhone'),
    viewIdAddress: allow('viewIdAddress'),
    viewPayInfo: allow('viewPayInfo'),
    viewCohabit: allow('viewCohabit'),
    viewTenantsChannelDicName: allow('viewTenantsChannelDicName'),
    viewTenantsContractNature: allow('viewTenantsContractNature'),
    viewLeaseStarttime: allow('viewLeaseStarttime'),
    viewLeaseEndtime: allow('viewLeaseEndtime'),
    viewGiveDays: allow('viewGiveDays'),
  };
}

export function projectRoomWithFieldMasking(room: RawRoomProjectionInput, ctx: MemberScopeContext) {
  const fp = evaluateFieldPermissions(ctx);
  return {
    id: room.id,
    housingId: room.housingId,
    storeId: room.storeId,
    groupId: room.groupId ?? null,
    businessType: room.businessType,
    houseCode: room.houseCode,
    roomNumber: room.roomNumber,
    roomTypeName: room.roomTypeName ?? null,
    floorNumber: room.floorNumber ?? null,
    insideAreaSqm:
      room.insideAreaSqm != null && String(room.insideAreaSqm).trim() !== ''
        ? toMoneyStr(room.insideAreaSqm)
        : null,
    orientation: room.orientation ?? null,
    hasPrivateBath: Boolean(room.hasPrivateBath),
    hasBalcony: Boolean(room.hasBalcony),
    hasAirConditioner: Boolean(room.hasAirConditioner),
    houseTags: Array.isArray(room.houseTags) ? (room.houseTags as string[]) : [],
    leaseState: room.leaseState,
    isDirty: room.isDirty,
    isConfiguring: room.isConfiguring,
    isFrozen: room.isFrozen,
    treatCheckOut: room.treatCheckOut,
    treatSublease: room.treatSublease,
    treatBarter: room.treatBarter,
    salesmanMemberId: room.salesmanMemberId ?? null,
    helperMemberId: room.helperMemberId ?? null,
    butlerMemberId: room.butlerMemberId ?? null,
    roomButlerMemberId: room.roomButlerMemberId ?? null,
    pricingAmount: toMoneyStr(room.pricingAmount),
    lowPriceAmount: room.lowPriceAmount ? toMoneyStr(room.lowPriceAmount) : null,
    // Physically stripped on server when unauthorized
    ownerFloorPrice: fp.viewHouseJoePrice && room.ownerFloorPrice ? toMoneyStr(room.ownerFloorPrice) : null,
    activeTenantNameMasked: room.activeTenantName
      ? fp.viewTenantsName
        ? room.activeTenantName
        : maskPersonName(room.activeTenantName)
      : null,
    activeTenantPhoneMasked: room.activeTenantPhoneMasked
      ? fp.viewTenantsPhone
        ? room.activeTenantPhoneMasked
        : maskPhone(room.activeTenantPhoneMasked)
      : null,
    activeSalesmanName: room.activeSalesmanName
      ? fp.viewTenantsSalesmanName
        ? room.activeSalesmanName
        : maskPersonName(room.activeSalesmanName)
      : null,
    activeHelperName: room.activeHelperName
      ? fp.viewTenantsHelperName
        ? room.activeHelperName
        : maskPersonName(room.activeHelperName)
      : null,
    activeTenantOtherPhoneMasked: room.activeTenantOtherPhone
      ? fp.viewTenantsOtherPhone
        ? room.activeTenantOtherPhone
        : maskPhone(room.activeTenantOtherPhone)
      : null,
    activeTenantIdAddress: fp.viewIdAddress ? (room.activeTenantIdAddress ?? null) : null,
    landlordNameMasked: room.landlordName
      ? fp.viewHouseName
        ? room.landlordName
        : maskPersonName(room.landlordName)
      : null,
    landlordPhoneMasked: room.landlordPhoneMasked
      ? fp.viewHousePhone
        ? room.landlordPhoneMasked
        : maskPhone(room.landlordPhoneMasked)
      : null,
    landlordPayeeNameMasked: room.landlordPayeeName
      ? fp.viewTransferAccounts
        ? room.landlordPayeeName
        : maskPersonName(room.landlordPayeeName)
      : null,
    landlordBankAccountMasked: room.landlordBankAccountMasked
      ? fp.viewAccountNumber
        ? room.landlordBankAccountMasked
        : maskBankAccount(room.landlordBankAccountMasked)
      : null,
    landlordBankName: fp.viewTransferBank ? (room.landlordBankName ?? null) : null,
    vacantDays: room.vacantDays,
    availableActions: evaluateRoomAvailableActions(room, ctx.authCodes, ctx.isSuperManager),
    _fieldPermissions: fp,
    version: room.version,
  };
}

export function evaluateCoreFieldEffectiveAccess(params: {
  companyCoreConfig: CoreField3BizMatrix;
  positionCorePerms: CoreField3BizMatrix;
  businessType: CoreBizType;
  party: 'LANDLORD' | 'TENANT';
  fieldKey: string;
  isSuperManager: boolean;
  selfMatch?: {
    isCreator?: boolean;
    isSalesman?: boolean;
    isButler?: boolean;
  };
}): boolean {
  if (params.isSuperManager) return true;
  const companySlice = params.companyCoreConfig[params.businessType];
  const posSlice = params.positionCorePerms[params.businessType];
  const mapKey = params.party === 'LANDLORD' ? 'landlordFields' : 'tenantFields';

  // If the field is not marked protected in company-wide 核心字段设置, everyone can see it
  if (!companySlice[mapKey][params.fieldKey]) {
    return true;
  }

  // Explicitly granted at position 核心权限 level
  if (posSlice[mapKey][params.fieldKey] === true) {
    return true;
  }

  // Self-data bypass rule (录入人 / 业务员 / 管家 是自己)
  if (params.selfMatch) {
    if (params.selfMatch.isCreator && companySlice.creatorSelfBypass && posSlice.creatorSelfBypass) return true;
    if (params.selfMatch.isSalesman && companySlice.salesmanSelfBypass && posSlice.salesmanSelfBypass) return true;
    if (params.selfMatch.isButler && companySlice.butlerSelfBypass && posSlice.butlerSelfBypass) return true;
  }

  return false;
}

export function formatVisibleScopeSummary(params: {
  isSuperManager?: boolean;
  dataRange: 'SELF' | 'GROUP' | 'STORE' | 'CITY' | 'COMPANY';
  visibleRangePolicy?: VisibleRangePolicyDto | null;
  storeNameMap?: Map<string, string>;
}): string {
  if (params.isSuperManager || params.dataRange === 'COMPANY') {
    return '查看所有房源（企业全量）';
  }
  const vr = params.visibleRangePolicy;
  const modeLabel =
    vr?.viewRefineDataMode === 2
      ? '以管家为单位'
      : vr?.viewRefineDataMode === 3
        ? '以收房业务员为单位'
        : '以店或组为单位';

  const rangeMap: Record<string, string> = {
    SELF: '仅看本人相关房源',
    GROUP: '本分组房源',
    STORE: '本店面所有房源',
    CITY: '同城市所有门店房源',
    COMPANY: '全公司所有房源',
  };
  let primary = rangeMap[params.dataRange] || '本店面房源';
  if (vr?.canSeeStoreIds && vr.canSeeStoreIds.length > 0 && params.storeNameMap) {
    const names = vr.canSeeStoreIds
      .map((id) => params.storeNameMap!.get(id))
      .filter((v): v is string => Boolean(v));
    if (names.length > 0) {
      primary = `${names.slice(0, 2).join('、')}${names.length > 2 ? `等${names.length}店` : ''}`;
    }
  }
  if (vr?.primaryScopeMode === 'SELF_RELATED') {
    primary += '(仅本人相关)';
  }

  const crossCount = [
    vr?.otherStoreNotRented,
    vr?.otherStoreOneselfDepositStatus,
    vr?.otherStoreOneselfAlreadyRented,
    vr?.otherStoreOneselfAlreadyRecv,
    vr?.otherStoreOtherTreatCheckOut,
    vr?.otherStoreOtherTreatBarter,
    vr?.otherStoreOtherTreatSublease,
    vr?.otherStoreRoomIsFreeze,
  ].filter(Boolean).length;

  return `${modeLabel} · ${primary}${crossCount > 0 ? ` + 跨店${crossCount}项` : ''}`;
}

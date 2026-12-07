import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  AUTH_CODES,
  ERROR_CODES,
  HOUSING_FILING_FLAG_KEY,
  type HousingFilingSetting,
  isContactDisplayPlaceholder,
  type HousingFilingPatch,
  type HousingFilingQuery,
  type HousingFilingView,
  landlordContractKindLabel,
  PriceUnitSchema,
  uuidSchema,
  type ContractClassification,
  type ContractTabStatus,
  type PriceUnit,
} from '@mengine/contracts';
import { Prisma } from '@mengine/database';
import {
  addMoney,
  alignLandlordEndDate,
  matchSavedLeaseTerm,
  resolveSavedLeaseTerm,
  automaticallySignedContract,
  buildRoomDataScopeWhere,
  calculateCheckoutPreview,
  contractAfterSigning,
  contractAllowedActions,
  contractBeforeSigning,
  contractTabStorageStatuses,
  deriveContractDisplay,
  encryptPii,
  evaluateFieldPermissions,
  generateContractRentStages,
  splitBillingPeriodsQft,
  computeStageDueDateQft,
  paymentMethodCodeToMonths,
  previewTenantReceivableBills,
  previewTenantReceivableBillsQft,
  resolveBillAmountVisible,
  resolveFieldVisible,
  hmacBlindIndex,
  REDACTED_MONEY,
  REDACTED_PHONE,
  redactMoney,
  resolveContractRowActions,
  maskBankAccount,
  maskPersonName,
  maskPhone,
  NEW_CONTRACT_LIFECYCLE_VERSION,
  shanghaiContractToday,
  summarizeContractStatuses,
  displayLandlordRentStageAmounts,
  coerceStoredOtherFeeRows,
  readFeeCostMethod,
  toDecimal,
  toMoneyStr,
  type BillStageDetail,
  type CheckoutAdjustmentItem,
  type LandlordPayableAdjustmentTerms,
  type QftDepositBill,
  type RentStagePreview,
  type TenantBillPreviewInput,
} from '@mengine/domain-rules';
import { parseHostingBillPeriodIndex } from '../property/hosting-bill-term';
import { getRoomEarnestDeductionBasisInTx } from '../property/earnest-deposit.helper';
import {
  readFeeLease, readRegistrationFeeRows, registrationFeeSchedule, resolveRegistrationFees, type RegistrationStageFee,
} from './tenant-registration-fees';

/** 旧英文缴费码换算为月数；英文码复用 domain-rules 的统一映射，仅全额支付 0 为 QFT 专属语义。 */
function paymentMethodCodeToNumber(code: string | number | null | undefined): number {
  if (typeof code === 'number' && Number.isSafeInteger(code)) return code;
  const raw = String(code ?? '').trim();
  if (/^-?\d+$/.test(raw)) return Number(raw);
  if (raw === 'one_time') return 0;
  return paymentMethodCodeToMonths(raw);
}

function assertRoomAreaForUnitPrice(priceUnit: unknown, area: TenantBillPreviewInput['insideAreaSqm']) {
  if (priceUnit === 'PER_SQM_MONTH' && (area == null || toDecimal(area).lte(0))) {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '按平方米计价需要有效的房间套内面积');
  }
}

function tenantRentStageForBilling(stage: BillStageDetail): RentStagePreview {
  return {
    payCount: stage.payCount,
    startDate: stage.startDate,
    endDate: stage.endDate,
    dueDate: stage.dueDate,
    freeRentDays: stage.freeRentDays,
    stageAmount: toMoneyStr(toDecimal(stage.grossRent).minus(stage.freeRentDeduction)),
  };
}

/** 登记房东：金额/递增/免租沿用 generateContractRentStages，账期与应付日改用全房通口径。 */
export function buildLandlordStagesQft(input: {
  contractStart: string;
  contractEnd: string;
  rentPrice: string;
  paymentMethodCode: string;
  freeRentDays: number;
  annualEscalationPct: number;
  beforePostpone: 'ADVANCE' | 'POSTPONE' | 'FIXED';
  advanceDay: number;
  fixedDay: number | null;
}): RentStagePreview[] {
  const stages = generateContractRentStages({
    contractStart: input.contractStart,
    contractEnd: input.contractEnd,
    rentPrice: input.rentPrice,
    paymentMethodCode: input.paymentMethodCode,
    freeRentDays: input.freeRentDays,
    annualEscalationPct: input.annualEscalationPct,
  });
  const periods = splitBillingPeriodsQft(
    input.contractStart,
    input.contractEnd,
    paymentMethodCodeToNumber(input.paymentMethodCode),
  );
  if (periods.length !== stages.length) {
    throw new Error(
      `房东分期账期划分不一致：generateContractRentStages=${stages.length} 期，splitBillingPeriodsQft=${periods.length} 期（paymentMethodCode=${input.paymentMethodCode}），期数对不上`,
    );
  }
  return stages.map((stage, idx) => {
    const period = periods[idx]!;
    return {
      ...stage,
      startDate: period.startDate,
      endDate: period.endDate,
      dueDate: computeStageDueDateQft(
        idx + 1,
        period.startDate,
        input.beforePostpone,
        input.advanceDay,
        input.fixedDay,
      ),
    };
  });
}

/** 其他押金之和：全房通口径下合同押金单列，只有其他押金仍并入第 1 期（待采集）。 */
function sumOtherDeposits(rows: Array<{ costMethod?: number; costMoney?: string | number }> | null | undefined): string {
  let total = toDecimal(0);
  for (const row of rows ?? []) {
    if (row.costMethod === 0) continue;
    total = total.plus(toDecimal(row.costMoney ?? '0'));
  }
  return toMoneyStr(total);
}

function assertTenantPiiWritable(rawInput: Partial<Record<
  'name' | 'counterpartyName' | 'phone' | 'counterpartyPhone' | 'otherPhone' | 'idCard' | 'counterpartyIdNumber' |
  'idAddress' | 'refundAccount' | 'refundBank' | 'enterpriseInfo', unknown
>>): void {
  assertNoMaskedValue(rawInput.name ?? rawInput.counterpartyName, '租客姓名/名称');
  assertNoMaskedValue(rawInput.phone ?? rawInput.counterpartyPhone, '联系电话');
  assertNoMaskedValue(rawInput.otherPhone, '备用电话');
  assertNoMaskedValue(rawInput.idCard ?? rawInput.counterpartyIdNumber, '证件号码');
  assertNoMaskedValue(rawInput.idAddress, '证件地址');
  assertNoMaskedValue(rawInput.refundAccount, '退费账号');
  if (typeof rawInput.refundBank === 'string') {
    assertNoMaskedValue(rawInput.refundBank, '退费开户行');
  }
  if (rawInput.refundBank && typeof rawInput.refundBank === 'object') {
    const rb = rawInput.refundBank as Record<string, unknown>;
    assertNoMaskedValue(rb.transferAccounts, '收款/退费户名');
    assertNoMaskedValue(rb.accountName, '收款/退费户名');
    assertNoMaskedValue(rb.accountNumber, '银行卡号');
    assertNoMaskedValue(rb.transferBank, '开户银行');
  }
  if (rawInput.enterpriseInfo && typeof rawInput.enterpriseInfo === 'object') {
    const ei = rawInput.enterpriseInfo as Record<string, unknown>;
    assertNoMaskedValue(ei.companyName, '企业名称');
    assertNoMaskedValue(ei.businessLicenseNo, '营业执照号');
    assertNoMaskedValue(ei.legalPersonName, '法人姓名');
    assertNoMaskedValue(ei.legalPersonIdCard, '法人证件号');
    assertNoMaskedValue(ei.operatorName, '经办人姓名');
    assertNoMaskedValue(ei.operatorIdCard, '经办人证件号');
  }
}

function maskIdCard(val: string): string {
  const trimmed = val.trim();
  if (trimmed.length >= 8) {
    return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
  }
  return '****';
}

function landlordAdjustmentTermsFromContract(contract: {
  contractStart: Date;
  contractEnd: Date;
  depositMoney: { toString(): string } | string | number;
  repairPlanType: number | null;
  repairPlanAmount: { toString(): string } | string | number | null;
  otherExpensesSnapshot: unknown;
  withdrawTermsSnapshot: unknown;
  freeRentType: number | null;
  freeRentConfig: unknown;
}): LandlordPayableAdjustmentTerms {
  const freeCfg =
    contract.freeRentConfig && typeof contract.freeRentConfig === 'object' && !Array.isArray(contract.freeRentConfig)
      ? (contract.freeRentConfig as Record<string, unknown>)
      : {};
  const preDays = freeCfg.externalPreFreeRentDays;
  return {
    hostingStartTime: contract.contractStart.toISOString().slice(0, 10),
    hostingEndTime: contract.contractEnd.toISOString().slice(0, 10),
    depositMoney: toMoneyStr(contract.depositMoney),
    extendType: contract.repairPlanType,
    extendRepairAmount: contract.repairPlanAmount != null ? toMoneyStr(contract.repairPlanAmount) : '0.00',
    coverWithdraw: coerceStoredOtherFeeRows(contract.otherExpensesSnapshot),
    withdraw: coerceStoredOtherFeeRows(contract.withdrawTermsSnapshot),
    freeRentType: contract.freeRentType,
    externalPreFreeRentDays:
      typeof preDays === 'number' && Number.isFinite(preDays)
        ? preDays
        : typeof preDays === 'string' && preDays.trim() !== '' && Number.isFinite(Number(preDays))
          ? Number(preDays)
          : undefined,
    freeRentYear: Number(freeCfg.freeRentYear ?? 0) || 0,
    freeRentMonth: Number(freeCfg.freeRentMonth ?? 0) || 0,
    freeRentDay: Number(freeCfg.freeRentDay ?? 0) || 0,
  };
}

function landlordBillNetByPayCount(
  bills: Array<{ billTerm: string | null; receivableAmount: { toString(): string } | string | number; sourceType: string; billStatus: string }>,
): Map<number, string> {
  const amounts = new Map<number, string>();
  const sources = new Map<number, string>();
  for (const bill of bills) {
    if (bill.billStatus === 'CANCELLED') continue;
    if (bill.billTerm === '押金') continue;
    const payCount = parseHostingBillPeriodIndex(bill.billTerm);
    if (payCount == null) continue;
    const existing = sources.get(payCount);
    if (existing === 'CONTRACT_CYCLE') continue;
    if (existing && bill.sourceType !== 'CONTRACT_CYCLE') continue;
    amounts.set(payCount, toMoneyStr(bill.receivableAmount));
    sources.set(payCount, bill.sourceType);
  }
  return amounts;
}

function normalizeOptionalUseType(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '房屋用途(useType)必须为字符串或 null',
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length > 32) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '房屋用途(useType)长度不能超过 32 个字符',
    );
  }
  return trimmed ? trimmed : null;
}

function normalizeCohabitantDate(
  raw: unknown,
  prevValue: unknown,
  fieldLabel: string,
): string | null {
  if (raw === undefined) {
    return typeof prevValue === 'string' && prevValue.trim() ? prevValue.trim() : null;
  }
  if (raw === null) return null;
  if (typeof raw !== 'string') {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `同住人${fieldLabel}格式无效，需为 YYYY-MM-DD`,
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `同住人${fieldLabel}格式无效，需为 YYYY-MM-DD`,
    );
  }
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `同住人${fieldLabel}不是有效的日历日期`,
    );
  }
  return trimmed;
}
import {
  assertContractOperationalInScope,
  assertHousingOperationalInScope,
  assertStoreIdInTenantScope,
  buildPrimaryRoomOperationalScopeWhere,
  buildReserveCustomerScopeWhere,
  isContractOperationalInScope,
  isUnrestrictedScope,
  lockRoomForUpdate,
} from '../../common/data-scope.helper';
import { buildQftExcelBuffer } from '../../common/excel.util';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import {
  loadActiveTenantSession,
  loadTenantContext,
  type AccessJwtPayload,
} from '../../common/auth.guards';
import { resolveAllowedStoreIds, workStoresInContext, workStoreWhere } from '../../common/work-context';
import { TenantPrismaService } from '../../common/tenant-prisma.service';
import { assertNoMaskedValue, assertOptionalUuid } from '../../common/zod-validation.pipe';
import { assertHousingInScope } from '../property/property-registration.service';
import {
  allowedFilingActions,
  commitHousingFiling,
  ensureHousingFilingOnSign,
  isHousingFilingEnabled,
  type FilingAuthorization,
  type HousingFilingCommand,
} from './contract-housing-filing';
import {
  assertLegacyTenantCheckoutBaseline,
  computeAccruedUnpaidBills,
  computeCheckoutDebtSum,
  computeCheckoutDeposit,
  finalizeCheckoutInTx,
  legacyTenantCheckoutBillLineKeys,
  redactCheckoutPreviewForActor,
  resolveCheckoutSettlementDirection,
} from './checkout-finalizer';
import {
  hashCheckoutDebtTransfers,
  planTenantCheckoutDebtTransfers,
  tenantCheckoutDebtLineTotal,
} from './tenant-checkout-context';
import {
  redactTenantCheckoutSettlementForActor,
  resolveTenantV2CheckoutSettlement,
  type TenantCheckoutRuntimeParams,
} from './tenant-checkout-runtime';
import { enqueueContractSignAudit, loadContractAuditGates } from './contract-audit.helper';
import { reconcileExchangeCycleBills } from './exchange-cycle-bills';
import { assertNoActiveExchange, checkoutExchange, exchangeReview, lockExchangeBills, prepareExchange, transferExchangeSources } from './exchange-deposit';
import {
  canManageContractSettings,
  contractTypesForMedium,
  gateDialogBooleans,
  mergeContractGatePayload,
  parseJsonIdList,
  projectContractTemplate,
  readStampPersonIds,
  STAMP_CHANNEL_NOT_CONNECTED,
  templateVisibleToStores,
  type ContractGateDialogKey,
  type TemplateMedium,
} from './contract-template-qft';
import { sanitizeContractTemplateHtml } from './template-html';
import {
  assertHasAnyContractPermission,
  assertMembersExistInCompany,
  assertNonNegativeMoney,
  canAccessContractCoreField,
  deriveLeaseTermFromDates,
  isQftTenantCreatePayload,
  isValidIsoDateStr,
  loadContractCoreFieldContext,
  normalizeTenantCreateInput,
  parseOptionalBooleanFlag,
  previewQftTenantSchedule,
  redactTenantReceivablePreview,
  tenantPreviewHasDepositSignal,
  tenantUpdateAuthCodesForBiz,
  validateAndEnrichTenantPreSignInTx,
  type ContractCoreFieldContext,
} from './tenant-registration.helper';

function registrationCreateInput(raw: Record<string, unknown>) {
  const tenant = raw.rentType !== 'LANDLORD_PAYABLE';
  const feeRows = tenant ? readRegistrationFeeRows(raw.otherFees) : [];
  const feeLease = feeRows.some((row) => row.current) ? readFeeLease(raw) : null;
  const input = normalizeTenantCreateInput(tenant ? {
    ...raw,
    otherFees: feeRows.flatMap((row) => row.current ? [row.current] : []),
    ...(feeLease ? { ...feeLease.term, rentStages: feeLease.tables[0] } : {}),
  } : raw);
  return { input, feeRows, feeLease };
}

interface ContractListQuery {
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  businessType?: string;
  contractStatus?: string;
  tabStatus?: ContractTabStatus;
  contractType?: string;
  contractNature?: string;
  storeId?: string;
  storeIds?: string[];
  startDate?: string;
  endDate?: string;
  keyword?: string;
  isUploaded?: string;
  isSigned?: string;
  expireSort?: string;
  contractKind?: string;
  contractCategory?: string;
  /** 日期范围按哪个日期过滤：START=合同开始（默认），END=合同结束。F1/F2 共用参数名。 */
  dateType?: string;
}

/**
 * 合同类别选项已在 F1 采集；筛选接通留给 issue#202。
 */
function contractCategoryWhere(_category: string | undefined): Prisma.ContractTreatyWhereInput {
  return {};
}

/**
 * 合同种类（租赁合同 / 非租赁合同）已在 F1/F2 采集；筛选接通留给 issue#202。
 * 电子合同 / 纸质合同是合同类型，用 contractType。这里不收窄结果。
 */
function contractKindWhere(_kind: string | undefined): Prisma.ContractTreatyWhereInput {
  return {};
}

/** 是否上传暂按纸质扫描件 paperFilesJson 是否为空数组。 */
function contractUploadedWhere(flag: string | undefined): Prisma.ContractTreatyWhereInput {
  if (flag === 'true') return { NOT: { paperFilesJson: { equals: [] } } };
  if (flag === 'false') return { paperFilesJson: { equals: [] } };
  return {};
}

function contractSignedWhere(flag: string | undefined): Prisma.ContractTreatyWhereInput {
  if (flag === 'true') return { signStatus: 'SIGNED' };
  if (flag === 'false') return { signStatus: { not: 'SIGNED' } };
  return {};
}

const CONTRACT_BUSINESS_TYPES = ['WHOLE', 'JOINT', 'CENTRALIZED'] as const;

type ContractFieldKey = 'name' | 'phone' | 'salesman' | 'start' | 'end';

/**
 * 行级可见才允许用这个字段匹配或排序。
 * 全局 view* 关了：没有分支。
 * 核心字段未保护，或职位核心权限开了：按业务类型整段匹配。
 * 只有「录入人 / 业务员 / 管家本人」豁免时：再加成员 id 条件，和 evaluateCoreFieldEffectiveAccess 一致。
 */
function visibleFieldBranches(
  tenant: TenantContext,
  coreCtx: ContractCoreFieldContext,
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE',
  field: ContractFieldKey,
  match: Prisma.ContractTreatyWhereInput,
): Prisma.ContractTreatyWhereInput[] {
  const perms = evaluateFieldPermissions(tenant);
  const landlord = rentType === 'LANDLORD_PAYABLE';
  const globalVisible = tenant.isSuperManager || (
    field === 'name' ? (landlord ? perms.viewHouseName : perms.viewTenantsName)
      : field === 'phone' ? (landlord ? perms.viewHousePhone : perms.viewTenantsPhone)
        : field === 'salesman' ? perms.viewTenantsSalesmanName
          : field === 'start' ? perms.viewLeaseStarttime
            : perms.viewLeaseEndtime
  );
  if (!globalVisible) return [];
  if (tenant.isSuperManager) return [match];
  // 列表展示对房东的业务员和起止日期不走核心字段，搜索和排序保持同一口径。
  if (landlord && (field === 'salesman' || field === 'start' || field === 'end')) return [match];

  const party = landlord ? 'LANDLORD' : 'TENANT';
  const fieldKey = field === 'name'
    ? (landlord ? 'landlordName' : 'tenantName')
    : field === 'phone'
      ? (landlord ? 'landlordPhone' : 'tenantPhone')
      : field === 'salesman'
        ? 'salesmanName'
        : field === 'start'
          ? 'startDate'
          : 'endDate';
  const branches: Prisma.ContractTreatyWhereInput[] = [];
  for (const businessType of CONTRACT_BUSINESS_TYPES) {
    const openToOthers = canAccessContractCoreField(tenant, coreCtx, businessType, party, fieldKey, {
      isCreator: false,
      isSalesman: false,
      isButler: false,
    });
    if (openToOthers) {
      branches.push({ businessType, ...match });
      continue;
    }
    if (canAccessContractCoreField(tenant, coreCtx, businessType, party, fieldKey, { isCreator: true })) {
      branches.push({ businessType, creatorMemberId: tenant.memberId, ...match });
    }
    if (canAccessContractCoreField(tenant, coreCtx, businessType, party, fieldKey, { isSalesman: true })) {
      branches.push({ businessType, salesmanMemberId: tenant.memberId, ...match });
    }
    if (canAccessContractCoreField(tenant, coreCtx, businessType, party, fieldKey, { isButler: true })) {
      branches.push({ businessType, housekeeperMemberId: tenant.memberId, ...match });
    }
  }
  return branches;
}

function contractListOrder(
  tenant: TenantContext,
  coreCtx: ContractCoreFieldContext,
  filters: ContractListQuery,
): Prisma.ContractTreatyOrderByWithRelationInput | Prisma.ContractTreatyOrderByWithRelationInput[] {
  const stableTail: Prisma.ContractTreatyOrderByWithRelationInput = { id: 'desc' };
  if (filters.expireSort !== 'asc' && filters.expireSort !== 'desc') {
    return [{ createdAt: 'desc' }, stableTail];
  }
  if (!tenant.isSuperManager) {
    const perms = evaluateFieldPermissions(tenant);
    const landlord = filters.rentType === 'LANDLORD_PAYABLE';
    const types = filters.businessType
      ? [filters.businessType as (typeof CONTRACT_BUSINESS_TYPES)[number]]
      : [...CONTRACT_BUSINESS_TYPES];
    const everyRowVisible = perms.viewLeaseEndtime && (landlord || types.every((businessType) =>
      canAccessContractCoreField(tenant, coreCtx, businessType, 'TENANT', 'endDate', {
        isCreator: false,
        isSalesman: false,
        isButler: false,
      }),
    ));
    if (!everyRowVisible) return [{ createdAt: 'desc' }, stableTail];
  }
  return [{ contractEnd: filters.expireSort }, stableTail];
}

/**
 * 综合查询不能当预言机：掩码后看不见的姓名、电话、业务员不参与匹配。
 * 电话只在 11 位数字时按 hmacBlindIndex 精确匹配。合同号、房源编号、地址、房间号始终可搜。
 */
function contractKeywordWhere(
  tenant: TenantContext,
  coreCtx: ContractCoreFieldContext,
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE',
  keyword: string | undefined,
): Prisma.ContractTreatyWhereInput {
  const kw = keyword?.trim();
  if (!kw) return {};
  const or: Prisma.ContractTreatyWhereInput[] = [
    { contractNo: { contains: kw, mode: 'insensitive' } },
    { houseCodeSnapshot: { contains: kw, mode: 'insensitive' } },
    { propertyAddressSnapshot: { contains: kw, mode: 'insensitive' } },
    { roomNumberSnapshot: { contains: kw, mode: 'insensitive' } },
    ...visibleFieldBranches(tenant, coreCtx, rentType, 'name', { counterpartyNameSnapshot: { contains: kw, mode: 'insensitive' } }),
    ...visibleFieldBranches(tenant, coreCtx, rentType, 'salesman', { salesman: { is: { displayName: { contains: kw, mode: 'insensitive' } } } }),
  ];
  if (/^\d{11}$/.test(kw)) {
    or.push(...visibleFieldBranches(tenant, coreCtx, rentType, 'phone', { counterpartyPhoneHash: hmacBlindIndex(kw) }));
  }
  return { OR: or };
}

function contractDateRangeWhere(
  tenant: TenantContext,
  coreCtx: ContractCoreFieldContext,
  filters: ContractListQuery,
): Prisma.ContractTreatyWhereInput {
  const start = filters.startDate ? new Date(`${filters.startDate}T00:00:00Z`) : undefined;
  const end = filters.endDate ? new Date(`${filters.endDate}T23:59:59Z`) : undefined;
  if (!start && !end) return {};
  // F1/F2：日期类型默认「合同开始」，可切到「合同结束」；日期范围按所选日期字段过滤。
  const byEnd = filters.dateType === 'END';
  const range: Prisma.ContractTreatyWhereInput = byEnd
    ? { contractEnd: { ...(start ? { gte: start } : {}), ...(end ? { lte: end } : {}) } }
    : { contractStart: { ...(start ? { gte: start } : {}), ...(end ? { lte: end } : {}) } };
  const branches = visibleFieldBranches(tenant, coreCtx, filters.rentType, byEnd ? 'end' : 'start', range);
  if (branches.length === 0) return { id: { in: [] } };
  return { OR: branches };
}

function contractListWhere(
  tenant: TenantContext,
  filters: ContractListQuery,
  coreCtx: ContractCoreFieldContext,
): Prisma.ContractTreatyWhereInput {
  const and: Prisma.ContractTreatyWhereInput[] = [];
  if (filters.storeIds?.length) {
    const options = tenant.workContextOptions;
    const workStoreIds = options && new Set(workStoresInContext(options).map((store) => store.id));
    const selectedStoreIds = [...new Set(filters.storeIds)].filter((id) => !workStoreIds || workStoreIds.has(id));
    and.push({ storeId: { in: selectedStoreIds } });
  }
  if (filters.tabStatus) and.push(contractTabWhere(filters.tabStatus, filters.rentType));
  const keywordWhere = contractKeywordWhere(tenant, coreCtx, filters.rentType, filters.keyword);
  if (keywordWhere.OR) and.push(keywordWhere);
  const kindWhere = contractKindWhere(filters.contractKind);
  if (Object.keys(kindWhere).length > 0) and.push(kindWhere);
  const categoryWhere = contractCategoryWhere(filters.contractCategory);
  if (Object.keys(categoryWhere).length > 0) and.push(categoryWhere);
  const uploadedWhere = contractUploadedWhere(filters.isUploaded);
  if (Object.keys(uploadedWhere).length > 0) and.push(uploadedWhere);
  const signedWhere = contractSignedWhere(filters.isSigned);
  if (Object.keys(signedWhere).length > 0) and.push(signedWhere);
  const dateRangeWhere = contractDateRangeWhere(tenant, coreCtx, filters);
  if (Object.keys(dateRangeWhere).length > 0) and.push(dateRangeWhere);
  return {
    ...contractReadWhere(tenant, filters.rentType, filters.storeId),
    ...(filters.businessType ? { businessType: filters.businessType as Prisma.EnumBusinessTypeFilter } : {}),
    ...(filters.contractStatus ? { contractStatus: filters.contractStatus as Prisma.EnumContractStatusFilter } : {}),
    ...(filters.contractType ? { contractType: filters.contractType as Prisma.EnumContractTypeFilter } : {}),
    ...(filters.contractNature ? { contractNature: filters.contractNature as Prisma.EnumContractNatureFilter } : {}),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

function contractTabWhere(tab: ContractTabStatus, rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE'): Prisma.ContractTreatyWhereInput {
  if (tab === '已被续约') return { isRenewed: true };
  if (tab === '已退房') return { isRenewed: false, contractStatus: { in: [...contractTabStorageStatuses.已退房] } };
  if (tab === '待签字') {
    return {
      isRenewed: false,
      OR: [
        { contractStatus: { in: [...contractTabStorageStatuses.待签字] } },
        { contractStatus: 'RECTIFYING', signStatus: { not: 'SIGNED' } },
      ],
    };
  }
  const leaseTab = rentType === 'LANDLORD_PAYABLE' ? '合约中' : '在租中';
  return {
    isRenewed: false,
    OR: tab === leaseTab ? [
      { contractStatus: { in: [...contractTabStorageStatuses.在租中] } },
      { contractStatus: 'RECTIFYING', signStatus: 'SIGNED' },
    ] : [],
  };
}

/** 备案业务日统一用 `date` 列存储，读回按 UTC 零点截成 `YYYY-MM-DD`。 */
function dayText(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function filingNotFound() {
  return new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '备案不可访问');
}

const FILING_WRITE_CODES = [AUTH_CODES.CONTRACT_TREATY_VIEW, AUTH_CODES.CONTRACT_TREATY_CREATE];

function hasFilingWriteCodes(tenant: TenantContext): boolean {
  return tenant.isSuperManager || FILING_WRITE_CODES.every((code) => tenant.authCodes.includes(code));
}

function sameFilingWorkSelection(previous: TenantContext, current: TenantContext): boolean {
  const a = previous.workContextOptions?.context;
  const b = current.workContextOptions?.context;
  return a?.workScopeMode === b?.workScopeMode && a?.currentWorkStoreId === b?.currentWorkStoreId &&
    a?.currentWorkCityId === b?.currentWorkCityId;
}

async function initializeFilingForSignedTenantContract(tx: Prisma.TransactionClient, contract: Pick<
  Prisma.ContractTreatyGetPayload<Record<never, never>>, 'id' | 'companyId' | 'rentType' | 'contractNature' | 'signStatus'
>): Promise<void> {
  if (contract.rentType !== 'TENANT_RECEIVABLE' || contract.signStatus !== 'SIGNED') return;
  if (contract.contractNature === 'NEW_SIGN' || contract.contractNature === 'RENEWAL' || contract.contractNature === 'ROOM_EXCHANGE') {
    await ensureHousingFilingOnSign(tx, { companyId: contract.companyId, contractId: contract.id });
  }
}

type FilingRoomBasis = { kind: 'company-range' } | { kind: 'room'; id: string; storeId: string; groupId: string | null };

// 房源回收时也会软删除房间，历史合同仍沿用原有人员和门店可见范围。
function contractRoomReadScope(tenant: TenantContext): Prisma.RoomWhereInput {
  const scope = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
  const { AND, ...otherScope } = scope;
  const conditions = Array.isArray(AND) ? AND : AND ? [AND] : [];
  const visibility = conditions.filter((condition) =>
    !(condition.deletedAt === null && Object.keys(condition).length === 1));
  return {
    ...otherScope,
    deletedAt: undefined,
    AND: [...visibility, { OR: [{ deletedAt: null }, { housing: { deletedAt: { not: null } } }] }],
  };
}

/** 续约起始日 = 原合同到期日次日；renewal-hint 与 renewContract 共用同一算法。 */
function nextRenewContractStart(contractEnd: Date): Date {
  return new Date(contractEnd.getTime() + 86_400_000);
}

function contractReadWhere(
  tenant: TenantContext,
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE',
  storeId?: string,
): Prisma.ContractTreatyWhereInput {
  const base = { deletedAt: null, rentType, ...workStoreWhere(tenant, storeId) };
  if (tenant.isSuperManager || tenant.dataRange === 'COMPANY') return base;
  const roomScope = contractRoomReadScope(tenant);
  return rentType === 'LANDLORD_PAYABLE'
    ? { ...base, housing: { rooms: { some: roomScope } } }
    : { ...base, room: roomScope };
}

@Injectable()
export class ContractService {
  constructor(private readonly prisma: TenantPrismaService) {}

  private async assertContractInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    contract: {
      rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
      storeId: string;
      roomId?: string | null;
      housingId: string;
      housing?: { deletedAt: Date | null };
    },
  ): Promise<void> {
    if (tenant.workContextOptions) assertStoreIdInTenantScope(tenant, contract.storeId, '合同不存在或超出数据权限范围');
    if (tenant.isSuperManager || tenant.dataRange === 'COMPANY') return;
    const scopeRoomWhere = contractRoomReadScope(tenant);
    if (contract.rentType === 'TENANT_RECEIVABLE' && contract.roomId) {
      const inScopeRoom = await tx.room.findFirst({
        where: { AND: [workStoreWhere(tenant), scopeRoomWhere, { id: contract.roomId }] },
        select: { id: true },
      });
      if (!inScopeRoom) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      return;
    }
    if (contract.housing?.deletedAt) {
      const inScopeRoom = await tx.room.findFirst({
        where: { AND: [workStoreWhere(tenant), scopeRoomWhere, { housingId: contract.housingId }] },
        select: { id: true },
      });
      if (inScopeRoom) return;
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
    }
    const housing = await tx.housing.findFirst({
      where: { id: contract.housingId, deletedAt: null },
      select: {
        id: true,
        storeId: true,
        groupId: true,
        salesmanMemberId: true,
        helperMemberId: true,
        butlerMemberId: true,
        creatorMemberId: true,
      },
    });
    if (!housing) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
    }
    await assertHousingInScope(tx as unknown as Parameters<typeof assertHousingInScope>[0], tenant, housing);
  }

  private async assertContractWriteInScope(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    contractId: string,
  ): Promise<void> {
    await assertContractOperationalInScope(tx, tenant, contractId, 'Contract not found');
  }

  private computeContractFieldAccess(
    c: {
      rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
      businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      salesmanMemberId?: string | null;
      housekeeperMemberId?: string | null;
      creatorMemberId?: string | null;
    },
    tenant: TenantContext,
    coreCtx?: ContractCoreFieldContext,
  ) {
    const perms = evaluateFieldPermissions(tenant);
    const selfMatch = {
      isCreator: c.creatorMemberId === tenant.memberId,
      isSalesman: c.salesmanMemberId === tenant.memberId,
      isButler: c.housekeeperMemberId === tenant.memberId,
    };

    const party: 'LANDLORD' | 'TENANT' = c.rentType === 'LANDLORD_PAYABLE' ? 'LANDLORD' : 'TENANT';
    const canSeePhone =
      (party === 'LANDLORD' ? perms.viewHousePhone : perms.viewTenantsPhone) &&
      (!coreCtx ||
        canAccessContractCoreField(
          tenant,
          coreCtx,
          c.businessType,
          party,
          party === 'LANDLORD' ? 'landlordPhone' : 'tenantPhone',
          selfMatch,
        ));
    const canSeeName =
      (party === 'LANDLORD' ? perms.viewHouseName : perms.viewTenantsName) &&
      (!coreCtx ||
        canAccessContractCoreField(
          tenant,
          coreCtx,
          c.businessType,
          party,
          party === 'LANDLORD' ? 'landlordName' : 'tenantName',
          selfMatch,
        ));
    const canSeePrice =
      (party === 'LANDLORD' ? perms.viewHouseJoePrice : perms.viewLeasePrice) &&
      (!coreCtx ||
        canAccessContractCoreField(
          tenant,
          coreCtx,
          c.businessType,
          party,
          party === 'LANDLORD' ? 'purchasePrice' : 'leasePrice',
          selfMatch,
        ));
    const canSeeDeposit =
      (party === 'LANDLORD' ? perms.viewHouseDepositMoney : perms.viewTenantsDepositMoney) &&
      (!coreCtx ||
        canAccessContractCoreField(
          tenant,
          coreCtx,
          c.businessType,
          party,
          party === 'LANDLORD' ? 'houseDeposit' : 'tenantDeposit',
          selfMatch,
        ));
    const canSeeAddress =
      perms.viewIdAddress &&
      (!coreCtx ||
        party === 'LANDLORD' ||
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'tenantAddress', selfMatch));
    const canSeeHelperName =
      perms.viewTenantsHelperName &&
      (!coreCtx ||
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'assistantName', selfMatch));
    const canSeeIdCard =
      perms.viewIdCard &&
      (!coreCtx ||
        canAccessContractCoreField(
          tenant,
          coreCtx,
          c.businessType,
          party,
          party === 'LANDLORD' ? 'landlordIdCard' : 'idNumber',
          selfMatch,
        ));
    const canSeeCohabitants =
      party === 'LANDLORD' ||
      (perms.viewCohabit &&
        (!coreCtx ||
          canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'cohabitants', selfMatch)));
    const canSeeTransferAccounts =
      perms.viewTransferAccounts &&
      (party !== 'LANDLORD' ||
        !coreCtx ||
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'LANDLORD', 'payeeName', selfMatch));
    const canSeeAccountNumber =
      perms.viewAccountNumber &&
      (party !== 'LANDLORD' ||
        !coreCtx ||
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'LANDLORD', 'bankCardNo', selfMatch));
    const canSeeTransferBank =
      perms.viewTransferBank &&
      (party !== 'LANDLORD' ||
        !coreCtx ||
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'LANDLORD', 'bankName', selfMatch));
    const canSeeSalesmanName =
      perms.viewTenantsSalesmanName &&
      (!coreCtx ||
        party === 'LANDLORD' ||
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'salesmanName', selfMatch));
    const canSeeContractNature = perms.viewTenantsContractNature;
    const canSeeLeaseStart =
      perms.viewLeaseStarttime &&
      (!coreCtx ||
        party === 'LANDLORD' ||
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'startDate', selfMatch));
    const canSeeLeaseEnd =
      perms.viewLeaseEndtime &&
      (!coreCtx ||
        party === 'LANDLORD' ||
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'endDate', selfMatch));
    const canSeeGiveDays =
      perms.viewGiveDays &&
      (!coreCtx ||
        party === 'LANDLORD' ||
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'bonusDays', selfMatch));

    return {
      perms,
      party,
      selfMatch,
      canSeePhone,
      canSeeName,
      canSeePrice,
      canSeeDeposit,
      canSeeAddress,
      canSeeHelperName,
      canSeeIdCard,
      canSeeCohabitants,
      canSeeTransferAccounts,
      canSeeAccountNumber,
      canSeeTransferBank,
      canSeeSalesmanName,
      canSeeContractNature,
      canSeeLeaseStart,
      canSeeLeaseEnd,
      canSeeGiveDays,
    };
  }

  private serializeContractSummary(
    c: ContractClassification & {
      id: string;
      contractNo: string;
      housingId: string;
      roomId?: string | null;
      rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
      businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      contractType: string;
      contractNature?: string;
      contractStatus: string;
      lifecycleVersion: number;
      housing: { deletedAt: Date | null };
      signStatus: string;
      beforeAuditStatus: string;
      afterAuditStatus: string;
      storeId?: string;
      store?: { storeName: string } | null;
      houseCodeSnapshot?: string | null;
      propertyAddressSnapshot: string;
      roomNumberSnapshot: string | null;
      counterpartyNameSnapshot: string;
      counterpartyPhoneMasked: string;
      otherPhoneMasked?: string | null;
      idAddress?: string | null;
      counterpartyNature?: string;
      contractStart: Date;
      contractEnd: Date;
      rentPrice: { toString(): string };
      priceUnit: string;
      depositMoney: { toString(): string };
      salesmanMemberId?: string | null;
      helperMemberId?: string | null;
      housekeeperMemberId?: string | null;
      creatorMemberId?: string | null;
      channelDicId?: string | null;
      internalRemark?: string | null;
      salesman?: { displayName: string } | null;
      helper?: { displayName: string } | null;
      declaredStatus?: string | null;
      signedAt?: Date | null;
      createdAt?: Date | null;
      isFrozen: boolean;
      isRenewed: boolean;
      paperFilesJson?: unknown;
      version: number;
    },
    tenant: TenantContext,
    coreCtx?: ContractCoreFieldContext,
    now = new Date(),
    surface: 'list' | 'detail' = 'detail',
  ) {
    const access = this.computeContractFieldAccess(c, tenant, coreCtx);
    const {
      perms,
      canSeePhone,
      canSeeName,
      canSeePrice,
      canSeeDeposit,
      canSeeAddress,
      canSeeHelperName,
      canSeeSalesmanName,
      canSeeContractNature,
      canSeeLeaseStart,
      canSeeLeaseEnd,
    } = access;
    const display = deriveContractDisplay({ ...c, housingDeletedAt: c.housing.deletedAt }, shanghaiContractToday(now));

    return {
      id: c.id,
      contractNo: c.contractNo,
      housingId: c.housingId,
      roomId: c.roomId ?? null,
      rentType: c.rentType,
      businessType: c.businessType,
      contractType: c.contractType,
      contractCategory: c.contractCategory,
      contractKind: c.contractKind,
      contractNature: canSeeContractNature ? (c.contractNature ?? 'NEW_SIGN') : '***',
      contractStatus: c.contractStatus,
      lifecycleVersion: c.lifecycleVersion,
      ...display,
      allowedActions: contractAllowedActions(c, now),
      rowActions: resolveContractRowActions({
        lifecycleVersion: c.lifecycleVersion,
        rentType: c.rentType,
        contractStatus: c.contractStatus,
        displayStatus: display.displayStatus,
        signStatus: c.signStatus,
        isRenewed: c.isRenewed,
        isFrozen: c.isFrozen,
        signedAt: c.signedAt ?? null,
        beforeAuditStatus: c.beforeAuditStatus,
        afterAuditStatus: c.afterAuditStatus,
        now,
      }),
      signStatus: c.signStatus,
      beforeAuditStatus: c.beforeAuditStatus,
      afterAuditStatus: c.afterAuditStatus,
      storeId: c.storeId ?? null,
      storeName: c.store?.storeName ?? null,
      houseCodeSnapshot: c.houseCodeSnapshot ?? null,
      propertyAddressSnapshot: c.propertyAddressSnapshot,
      roomNumberSnapshot: c.roomNumberSnapshot,
      tenantNature: c.counterpartyNature ?? 'PERSONAL',
      counterpartyNameSnapshot: canSeeName ? c.counterpartyNameSnapshot : maskPersonName(c.counterpartyNameSnapshot),
      counterpartyPhoneMasked: canSeePhone ? c.counterpartyPhoneMasked : REDACTED_PHONE,
      otherPhoneMasked: canSeePhone ? (c.otherPhoneMasked ?? null) : null,
      idAddress: canSeeAddress ? (c.idAddress ?? null) : null,
      contractStart: canSeeLeaseStart ? c.contractStart.toISOString().slice(0, 10) : '***',
      contractEnd: canSeeLeaseEnd ? c.contractEnd.toISOString().slice(0, 10) : '***',
      rentPrice: surface === 'list' ? redactMoney(c.rentPrice, canSeePrice) : canSeePrice ? toMoneyStr(c.rentPrice) : null,
      ...(c.rentType === 'TENANT_RECEIVABLE' ? { priceUnit: canSeePrice ? c.priceUnit : null } : {}),
      depositMoney:
        surface === 'list' ? redactMoney(c.depositMoney, canSeeDeposit) : canSeeDeposit ? toMoneyStr(c.depositMoney) : null,
      salesmanMemberId: c.salesmanMemberId ?? null,
      salesmanName: c.salesman?.displayName
        ? canSeeSalesmanName
          ? c.salesman.displayName
          : maskPersonName(c.salesman.displayName)
        : null,
      helperMemberId: c.helperMemberId ?? null,
      helperName: c.helper?.displayName
        ? canSeeHelperName
          ? c.helper.displayName
          : maskPersonName(c.helper.displayName)
        : null,
      housekeeperMemberId: c.housekeeperMemberId ?? null,
      channelDicId: c.channelDicId ?? null,
      internalRemark: c.internalRemark ?? null,
      declaredStatus: c.declaredStatus ?? null,
      signedAt: c.signedAt ? c.signedAt.toISOString().slice(0, 10) : null,
      createdAt: c.createdAt ? c.createdAt.toISOString().slice(0, 10) : null,
      isFrozen: c.isFrozen,
      isRenewed: c.isRenewed,
      isUploaded: Array.isArray(c.paperFilesJson) && c.paperFilesJson.length > 0,
      _fieldPermissions: perms,
      fieldMasking: perms,
      version: c.version,
    };
  }

  async listContracts(tenant: TenantContext, filters: ContractListQuery, page = 1, pageSize = 20) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const coreCtx = await loadContractCoreFieldContext(tx, tenant.companyId, tenant.positionId);
      const where = contractListWhere(tenant, filters, coreCtx);
      const orderBy = contractListOrder(tenant, coreCtx, filters);

      const [items, total] = await Promise.all([
        tx.contractTreaty.findMany({
          where,
          include: {
            housing: { select: { deletedAt: true } },
            store: { select: { storeName: true } },
            salesman: { select: { displayName: true } },
            helper: { select: { displayName: true } },
          },
          orderBy,
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.contractTreaty.count({ where }),
      ]);

      const now = new Date();
      return {
        items: items.map((c) => this.serializeContractSummary(c, tenant, coreCtx, now, 'list')),
        total,
      };
    });
  }

  async exportContractsExcel(
    tenant: TenantContext,
    filters: ContractListQuery,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const perms = evaluateFieldPermissions(tenant);
    const isTenant = filters.rentType === 'TENANT_RECEIVABLE';

    const tenantHeaders = [
      '店面',
      '合同状态',
      '合同类别',
      '合同种类',
      '合同类型',
      '合同性质',
      '房源地址',
      '租客姓名',
      '租客电话',
      '合同期限',
      '租金',
      '押金',
      '业务员',
      '生成日期',
      '签约日期',
      '业务类型',
    ];
    const landlordHeaders = [
      '店面',
      '合同状态',
      '合同种类',
      '合同类型',
      '合同性质',
      '房源地址',
      '房东姓名',
      '房东电话',
      '合同期限',
      '租金',
      '押金',
      '业务员',
      '生成日期',
      '签约日期',
      '业务类型',
    ];

    const bizMap: Record<string, string> = { JOINT: '合租', WHOLE: '整租', CENTRALIZED: '集中式' };
    const typeMap: Record<string, string> = {
      STANDARD_ELECTRONIC: '电子合同',
      PAPER_ARCHIVE: '纸质合同',
      ENTRUST_MANAGED: '电子合同',
    };
    const natureMap: Record<string, string> = {
      NEW_SIGN: '新签合同',
      RENEWAL: '续签合同',
      SUBLEASE: '转租合同',
      ROOM_EXCHANGE: '换房合同',
    };
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const coreCtx = await loadContractCoreFieldContext(tx, tenant.companyId, tenant.positionId);
      const where = contractListWhere(tenant, filters, coreCtx);
      const orderBy = contractListOrder(tenant, coreCtx, filters);

      const rowsRaw = await tx.contractTreaty.findMany({
        where,
        include: { store: true, salesman: true, housing: { select: { deletedAt: true } } },
        orderBy,
        take: 3000,
      });

      const today = shanghaiContractToday(new Date());
      const rows = rowsRaw.map((c) => {
        const { displayStatus } = deriveContractDisplay({ ...c, housingDeletedAt: c.housing.deletedAt }, today);
        const selfMatch = {
          isCreator: c.creatorMemberId === tenant.memberId,
          isSalesman: c.salesmanMemberId === tenant.memberId,
          isButler: c.housekeeperMemberId === tenant.memberId,
        };
        const party = c.rentType === 'LANDLORD_PAYABLE' ? 'LANDLORD' : 'TENANT';
        const canSeePhone =
          (party === 'LANDLORD' ? perms.viewHousePhone : perms.viewTenantsPhone) &&
          canAccessContractCoreField(
            tenant,
            coreCtx,
            c.businessType,
            party,
            party === 'LANDLORD' ? 'landlordPhone' : 'tenantPhone',
            selfMatch,
          );
        const canSeeName =
          (party === 'LANDLORD' ? perms.viewHouseName : perms.viewTenantsName) &&
          canAccessContractCoreField(
            tenant,
            coreCtx,
            c.businessType,
            party,
            party === 'LANDLORD' ? 'landlordName' : 'tenantName',
            selfMatch,
          );
        const canSeePrice =
          (party === 'LANDLORD' ? perms.viewHouseJoePrice : perms.viewLeasePrice) &&
          canAccessContractCoreField(
            tenant,
            coreCtx,
            c.businessType,
            party,
            party === 'LANDLORD' ? 'purchasePrice' : 'leasePrice',
            selfMatch,
          );
        const canSeeDeposit =
          (party === 'LANDLORD' ? perms.viewHouseDepositMoney : perms.viewTenantsDepositMoney) &&
          canAccessContractCoreField(
            tenant,
            coreCtx,
            c.businessType,
            party,
            party === 'LANDLORD' ? 'houseDeposit' : 'tenantDeposit',
            selfMatch,
          );

        const canSeeSalesmanName =
          perms.viewTenantsSalesmanName &&
          (party === 'LANDLORD' ||
            canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'salesmanName', selfMatch));
        const canSeeContractNature = perms.viewTenantsContractNature;
        const canSeeLeaseStart =
          perms.viewLeaseStarttime &&
          (party === 'LANDLORD' ||
            canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'startDate', selfMatch));
        const canSeeLeaseEnd =
          perms.viewLeaseEndtime &&
          (party === 'LANDLORD' ||
            canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', 'endDate', selfMatch));

        const personName = canSeeName ? c.counterpartyNameSnapshot : maskPersonName(c.counterpartyNameSnapshot);
        const personPhone = canSeePhone ? c.counterpartyPhoneMasked : REDACTED_PHONE;
        const rentPriceVal = canSeePrice ? toMoneyStr(c.rentPrice) : REDACTED_MONEY;
        const depositMoneyVal = canSeeDeposit ? toMoneyStr(c.depositMoney) : REDACTED_MONEY;
        const period =
          canSeeLeaseStart && canSeeLeaseEnd
            ? `${c.contractStart.toISOString().slice(0, 10)}至${c.contractEnd.toISOString().slice(0, 10)}`
            : '***';
        const natureCell = canSeeContractNature ? natureMap[c.contractNature] || '新签合同' : '***';
        const salesmanCell = c.salesman?.displayName
          ? canSeeSalesmanName
            ? c.salesman.displayName
            : maskPersonName(c.salesman.displayName)
          : '';
        const createdStr = c.createdAt.toISOString().slice(0, 16).replace('T', ' ');
        const signedStr = c.signedAt ? c.signedAt.toISOString().slice(0, 16).replace('T', ' ') : '';
        const addr = c.roomNumberSnapshot ? `${c.propertyAddressSnapshot}-${c.roomNumberSnapshot}` : c.propertyAddressSnapshot;
        if (isTenant) {
          return [
            c.store.storeName,
            displayStatus,
            '待采集',
            '待采集',
            typeMap[c.contractType] || '电子合同',
            natureCell,
            addr,
            personName,
            personPhone,
            period,
            rentPriceVal,
            depositMoneyVal,
            salesmanCell,
            createdStr,
            signedStr,
            bizMap[c.businessType] || c.businessType,
          ];
        }
        return [
          c.store.storeName,
          displayStatus,
          landlordContractKindLabel(c.contractKind),
          typeMap[c.contractType] || '电子合同',
          natureCell,
          addr,
          personName,
          personPhone,
          period,
          rentPriceVal,
          depositMoneyVal,
          salesmanCell,
          createdStr,
          signedStr,
          bizMap[c.businessType] || c.businessType,
        ];
      });

      const stamp = Date.now();
      return {
        filename: `${isTenant ? '租客合同' : '房东合同'}${stamp}.xlsx`,
        buffer: buildQftExcelBuffer(isTenant ? tenantHeaders : landlordHeaders, rows, '第1页'),
      };
    });
  }

  async getSummaryCounts(tenant: TenantContext, rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE') {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const all = await tx.contractTreaty.findMany({
        where: contractReadWhere(tenant, rentType),
        select: {
          contractStatus: true, signStatus: true, contractStart: true, contractEnd: true,
          isRenewed: true, rentType: true, lifecycleVersion: true, housing: { select: { deletedAt: true } },
        },
      });
      // activeCount 在房东接口表示「合约中」。
      return summarizeContractStatuses(
        all.map((c) => ({ ...c, housingDeletedAt: c.housing.deletedAt })),
        shanghaiContractToday(new Date()),
      );
    });
  }

  async getContractDetail(tenant: TenantContext, contractId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const [c, coreCtx] = await Promise.all([
        tx.contractTreaty.findFirst({
          where: { id: contractId, deletedAt: null },
          include: {
            housing: { select: { deletedAt: true } },
            store: { select: { storeName: true } },
            salesman: { select: { displayName: true } },
            helper: { select: { displayName: true } },
            rentStages: { orderBy: { payCount: 'asc' } },
            financeBills: {
              where: { deletedAt: null },
              select: { billTerm: true, receivableAmount: true, sourceType: true, billStatus: true },
            },
          },
        }),
        loadContractCoreFieldContext(tx, tenant.companyId, tenant.positionId),
      ]);
      if (!c) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractInScope(tx, tenant, c);
      const extras = (c.contractExtrasJson ?? {}) as Record<string, unknown>;
      const escalation = c.escalationConfig as Record<string, unknown> | null;
      const access = this.computeContractFieldAccess(c, tenant, coreCtx);
      const summary = this.serializeContractSummary(c, tenant, coreCtx);
      const {
        canSeeName,
        canSeePhone,
        canSeePrice,
        canSeeDeposit,
        canSeeIdCard,
        canSeeCohabitants,
        canSeeTransferAccounts,
        canSeeAccountNumber,
        canSeeTransferBank,
        canSeeLeaseStart,
        canSeeLeaseEnd,
        canSeeGiveDays,
      } = access;

      const isTenantContract = c.rentType === 'TENANT_RECEIVABLE';
      const canSeeTenantCoreField = (field: string) => isTenantContract &&
        canAccessContractCoreField(tenant, coreCtx, c.businessType, 'TENANT', field, access.selfMatch);
      const canSeePaymentMethod = canSeeTenantCoreField('paymentMethod');
      const canSeeEscalationClause = canSeeTenantCoreField('escalationClause');
      const canSeeRentDetail = canSeeTenantCoreField('rentDetail');
      const canSeePayInfo = isTenantContract && resolveFieldVisible(
        { ...coreCtx, isSuperManager: tenant.isSuperManager, fieldFlags: access.perms },
        { party: 'TENANT', businessType: c.businessType, field: 'payInfo', selfMatch: access.selfMatch },
      );

      const storedFees = canSeePayInfo && Array.isArray(c.otherExpensesSnapshot)
        ? c.otherExpensesSnapshot.filter((row): row is Prisma.JsonObject =>
            row !== null && typeof row === 'object' && !Array.isArray(row))
        : [];
      const legacySubjectIds = storedFees.flatMap((row) => {
        if (typeof row.costName === 'string') return [];
        const subjectId = uuidSchema.safeParse(row.feeSubjectId);
        return subjectId.success ? [subjectId.data] : [];
      });
      const feeSubjects = legacySubjectIds.length
        ? await tx.feeSubject.findMany({
            where: { companyId: tenant.companyId, id: { in: legacySubjectIds } },
            select: { id: true, subjectName: true },
          })
        : [];
      const feeSubjectNames = new Map(feeSubjects.map((subject) => [subject.id, subject.subjectName]));
      const escalationValues = escalation?.escalationValues ?? extras.escalationValues;
      const annualEscalationPct = typeof extras.annualEscalationPct === 'number' ? extras.annualEscalationPct : 0;

      const maskEnterpriseRecord = (
        raw: unknown,
        companyNameOverride?: string | null,
      ): Record<string, unknown> | null => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const obj = raw as Record<string, unknown>;
        const masked: Record<string, unknown> = { ...obj };
        if (!canSeeName) {
          if (companyNameOverride !== undefined) {
            masked.companyName = companyNameOverride;
          } else if (typeof obj.companyName === 'string' && obj.companyName.trim()) {
            masked.companyName = maskPersonName(obj.companyName);
          }
          if (typeof obj.legalPersonName === 'string' && obj.legalPersonName.trim()) {
            masked.legalPersonName = maskPersonName(obj.legalPersonName);
          }
          if (typeof obj.operatorName === 'string' && obj.operatorName.trim()) {
            masked.operatorName = maskPersonName(obj.operatorName);
          }
        }
        if (!canSeeIdCard) {
          if ('businessLicenseNo' in masked) masked.businessLicenseNo = null;
          if ('businessLicenseNoMasked' in masked) masked.businessLicenseNoMasked = null;
          if ('legalPersonIdCard' in masked) masked.legalPersonIdCard = null;
          if ('operatorIdCard' in masked) masked.operatorIdCard = null;
        }
        return masked;
      };

      const projectedCohabitants = !canSeeCohabitants
        ? []
        : Array.isArray(extras.cohabitants)
          ? (extras.cohabitants as Array<Record<string, unknown>>).map((ch) => {
              if (!ch || typeof ch !== 'object') return ch;
              return {
                ...ch,
                name:
                  typeof ch.name === 'string' && ch.name.trim()
                    ? canSeeName
                      ? ch.name
                      : maskPersonName(ch.name)
                    : ch.name,
                phoneMasked: canSeePhone ? (ch.phoneMasked ?? null) : null,
                idNumberMasked: canSeeIdCard ? (ch.idNumberMasked ?? null) : null,
              };
            })
          : [];

      const hasAnyBankPerm = canSeeTransferAccounts || canSeeAccountNumber || canSeeTransferBank;
      const projectedRefundBank =
        (c.payeeName || c.payeeBankAccountMasked || c.payeeBankName) && hasAnyBankPerm
          ? {
              transferAccounts: c.payeeName
                ? canSeeTransferAccounts
                  ? c.payeeName
                  : maskPersonName(c.payeeName)
                : null,
              accountNumberMasked: c.payeeBankAccountMasked
                ? canSeeAccountNumber
                  ? c.payeeBankAccountMasked
                  : null
                : null,
              transferBank: c.payeeBankName
                ? canSeeTransferBank
                  ? c.payeeBankName
                  : null
                : null,
            }
          : null;

      let projectedExtrasJson: unknown = c.contractExtrasJson;
      if (c.contractExtrasJson && typeof c.contractExtrasJson === 'object' && !Array.isArray(c.contractExtrasJson)) {
        const rawExtras = c.contractExtrasJson as Record<string, unknown>;
        const nextExtras: Record<string, unknown> = { ...rawExtras };
        if ('enterpriseInfo' in rawExtras && rawExtras.enterpriseInfo !== null && rawExtras.enterpriseInfo !== undefined) {
          nextExtras.enterpriseInfo = maskEnterpriseRecord(
            rawExtras.enterpriseInfo,
            c.counterpartyNature === 'ENTERPRISE' ? summary.counterpartyNameSnapshot : undefined,
          );
        }
        if (Array.isArray(rawExtras.cohabitants)) {
          nextExtras.cohabitants = projectedCohabitants;
        }
        if (!canSeeGiveDays) {
          if ('giveDays' in nextExtras) nextExtras.giveDays = '***';
          if ('freeRentDays' in nextExtras) nextExtras.freeRentDays = '***';
        }
        if (!canSeeLeaseStart && 'leaseStarttime' in nextExtras) nextExtras.leaseStarttime = '***';
        if (!canSeeLeaseEnd && 'leaseEndtime' in nextExtras) nextExtras.leaseEndtime = '***';
        if (isTenantContract && (!canSeeEscalationClause || !canSeePrice)) {
          delete nextExtras.escalationValues;
        }
        if ('refundBank' in rawExtras && rawExtras.refundBank && typeof rawExtras.refundBank === 'object') {
          if (!hasAnyBankPerm) {
            nextExtras.refundBank = null;
          } else {
            const rb = rawExtras.refundBank as Record<string, unknown>;
            nextExtras.refundBank = {
              ...rb,
              ...(typeof rb.transferAccounts === 'string'
                ? { transferAccounts: canSeeTransferAccounts ? rb.transferAccounts : maskPersonName(rb.transferAccounts) }
                : {}),
              ...(typeof rb.accountName === 'string'
                ? { accountName: canSeeTransferAccounts ? rb.accountName : maskPersonName(rb.accountName) }
                : {}),
              ...(typeof rb.accountNumber === 'string'
                ? { accountNumber: canSeeAccountNumber ? rb.accountNumber : null }
                : {}),
              ...(typeof rb.accountNumberMasked === 'string'
                ? { accountNumberMasked: canSeeAccountNumber ? rb.accountNumberMasked : null }
                : {}),
              ...(typeof rb.transferBank === 'string'
                ? { transferBank: canSeeTransferBank ? rb.transferBank : null }
                : {}),
              ...(typeof rb.bankName === 'string'
                ? { bankName: canSeeTransferBank ? rb.bankName : null }
                : {}),
            };
          }
        }
        if (Array.isArray(rawExtras.partners)) {
          nextExtras.partners = (rawExtras.partners as Array<unknown>).map((p) => {
            if (!p || typeof p !== 'object' || Array.isArray(p)) return p;
            const po = p as Record<string, unknown>;
            return {
              ...po,
              ...(typeof po.name === 'string' && po.name.trim()
                ? { name: canSeeName ? po.name : maskPersonName(po.name) }
                : {}),
              ...(typeof po.phone === 'string'
                ? { phone: canSeePhone ? po.phone : maskPhone(po.phone) }
                : {}),
              ...(typeof po.idCard === 'string'
                ? { idCard: canSeeIdCard ? po.idCard : null }
                : {}),
              ...(typeof po.idNumber === 'string'
                ? { idNumber: canSeeIdCard ? po.idNumber : null }
                : {}),
            };
          });
        }
        projectedExtrasJson = nextExtras;
      }

      const stageDates = c.rentStages.map((s) => ({
        payCount: s.payCount,
        startDate: s.startDate.toISOString().slice(0, 10),
        endDate: s.endDate.toISOString().slice(0, 10),
        stageAmount: toMoneyStr(s.stageAmount),
      }));
      const displayedStageAmounts =
        c.rentType === 'LANDLORD_PAYABLE'
          ? displayLandlordRentStageAmounts({
              rentStageAmountKind:
                extras.rentStageAmountKind == null ? null : String(extras.rentStageAmountKind),
              stages: stageDates,
              billNetByPayCount: landlordBillNetByPayCount(c.financeBills),
              terms: landlordAdjustmentTermsFromContract(c),
            })
          : stageDates.map((s) => s.stageAmount);
      const rentStages = c.rentStages.map((s, idx) => ({
        payCount: s.payCount,
        startDate: canSeeLeaseStart ? stageDates[idx].startDate : '***',
        endDate: canSeeLeaseEnd ? stageDates[idx].endDate : '***',
        dueDate: canSeeLeaseStart ? s.dueDate.toISOString().slice(0, 10) : '***',
        freeRentDays: canSeeGiveDays ? s.freeRentDays : '***',
        stageAmount: canSeePrice && (s.payCount !== 1 || canSeeDeposit) ? displayedStageAmounts[idx] : '***',
      }));
      const paymentTiming = { advanceType: c.advanceType, advanceDays: c.advanceDays, fixedDay: c.fixedDay };

      return {
        ...summary,
        housingId: c.housingId,
        roomId: c.roomId,
        giveDays: canSeeGiveDays ? c.giveDays : '***',
        freeRentDays: canSeeGiveDays ? c.freeRentDays : '***',
        ...paymentTiming,
        ...(isTenantContract ? {
          paymentMethodCode: canSeePaymentMethod ? c.paymentMethodCode : null,
          // 修改／完善只读此处按职位字段权限裁剪的条款。
          paymentTiming: canSeePaymentMethod ? paymentTiming : null,
          irregularPaymentStages: canSeePaymentMethod && canSeeRentDetail && c.paymentMethodCode?.trim() === '-1'
            ? rentStages
            : null,
          escalationType: canSeeEscalationClause ? c.escalationType : null,
          legacyAnnualEscalationPct: canSeeEscalationClause && c.escalationType === 0 && annualEscalationPct
            ? (canSeePrice ? annualEscalationPct : REDACTED_MONEY)
            : null,
          escalationValues: canSeeEscalationClause && canSeePrice && Array.isArray(escalationValues)
            ? escalationValues.filter((value): value is number => typeof value === 'number')
            : [],
          irregularIncreaseList: canSeeEscalationClause && Array.isArray(escalation?.irregularIncreaseList)
            ? (escalation.irregularIncreaseList as Array<Prisma.JsonObject | null>).flatMap((row) => {
                if (!row || typeof row.startDate !== 'string' || typeof row.endDate !== 'string') return [];
                return [{
                  startDate: canSeeLeaseStart ? row.startDate : '***',
                  endDate: canSeeLeaseEnd ? row.endDate : '***',
                  amount: canSeePrice ? String(row.amount ?? '') : REDACTED_MONEY,
                }];
              })
            : [],
          otherFees: storedFees.flatMap((row) => {
            const isLegacy = typeof row.costName !== 'string' && typeof row.feeSubjectId === 'string';
            const costName = isLegacy
              ? feeSubjectNames.get(String(row.feeSubjectId).toLowerCase()) ?? '其他付费'
              : row.costName;
            if (typeof costName !== 'string') return [];
            const amount = isLegacy ? row.amount : row.costMoney;
            return [{
              costName,
              // 旧接口的按科目录入费用计入首期。
              costMethod: isLegacy ? 1 : readFeeCostMethod(row.costMethod),
              costMoney: canSeePrice ? String(amount ?? '') : REDACTED_MONEY,
            }];
          }),
        } : {}),
        useType: c.useType ?? null,
        annualEscalationPct,
        cohabitants: projectedCohabitants,
        enterpriseInfo:
          c.counterpartyNature === 'ENTERPRISE'
            ? {
                companyName: summary.counterpartyNameSnapshot,
                legalPersonName: c.legalPersonName
                  ? canSeeName
                    ? c.legalPersonName
                    : maskPersonName(c.legalPersonName)
                  : null,
                operatorName: c.operatorName
                  ? canSeeName
                    ? c.operatorName
                    : maskPersonName(c.operatorName)
                  : null,
              }
            : maskEnterpriseRecord(extras.enterpriseInfo),
        refundBank: projectedRefundBank,
        otherDeposits: canSeeDeposit
          ? c.otherDeposits
          : Array.isArray(c.otherDeposits)
            ? (c.otherDeposits as Array<Record<string, unknown>>).map((d) => ({
                ...d,
                costMoney: '***',
              }))
            : [],
        otherInfo: c.otherInfoData,
        attachmentUrls: c.attachmentUrls,
        contractExtrasJson: projectedExtrasJson,
        rentStages,
      };
    });
  }

  private computeStageBillPlan(params: {
    stages: RentStagePreview[];
    depositAmount: string;
    hasDepositSubject: boolean;
    otherFees?: Array<{ feeSubjectId: string; amount: string; remark?: string }>;
    validOtherFeeIds: Set<string>;
    stageFees?: RegistrationStageFee[][];
    earnestDeduction?: string;
    couponAmount?: string;
    generateAllStageBills?: boolean;
  }) {
    const countToCreate = params.generateAllStageBills === false ? Math.min(1, params.stages.length) : params.stages.length;
    return params.stages.map((stage, idx) => {
      const isFirst = idx === 0;
      const stageRentDec = toDecimal(stage.stageAmount);
      const earnestDec = isFirst && params.earnestDeduction ? toDecimal(params.earnestDeduction) : toDecimal(0);
      const couponDec = isFirst && params.couponAmount ? toDecimal(params.couponAmount) : toDecimal(0);

      const appliedEarnest = earnestDec.gt(stageRentDec) ? stageRentDec : earnestDec;
      const afterEarnest = stageRentDec.minus(appliedEarnest);
      const appliedCoupon = couponDec.gt(afterEarnest) ? afterEarnest : couponDec;
      const netRentDec = afterEarnest.minus(appliedCoupon);

      const includeDeposit = isFirst && toDecimal(params.depositAmount).greaterThan(0) && params.hasDepositSubject;
      let stageBillTotal = includeDeposit ? addMoney(toMoneyStr(netRentDec), params.depositAmount) : toMoneyStr(netRentDec);

      const stageOtherFees = params.stageFees?.[idx] ?? (isFirst ? params.otherFees || [] : []);
      let stageOtherFeesTotal = '0.00';
      for (const f of stageOtherFees) {
        if (params.validOtherFeeIds.has(f.feeSubjectId) && toDecimal(f.amount).greaterThan(0)) {
          stageBillTotal = addMoney(stageBillTotal, f.amount);
          stageOtherFeesTotal = addMoney(stageOtherFeesTotal, f.amount);
        }
      }

      return {
        stage,
        willGenerateBill: idx < countToCreate,
        grossRentAmount: toMoneyStr(stageRentDec),
        netRentAmount: toMoneyStr(netRentDec),
        appliedEarnest: toMoneyStr(appliedEarnest),
        appliedCoupon: toMoneyStr(appliedCoupon),
        depositAmount: includeDeposit ? toMoneyStr(params.depositAmount) : '0.00',
        otherFeesTotal: stageOtherFeesTotal,
        stageOtherFees,
        stageBillTotal,
      };
    });
  }

  private async getRoomEarnestDeductionInTx(tx: Prisma.TransactionClient, roomId: string): Promise<string> {
    const basis = await getRoomEarnestDeductionBasisInTx(tx, roomId);
    return basis?.amount ?? '0.00';
  }

  private async redactTenantReceivablePreviewForActor<T extends Record<string, unknown>>(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT',
    preview: T,
  ): Promise<T> {
    const coreCtx = await loadContractCoreFieldContext(tx, tenant.companyId, tenant.positionId);
    const actor = {
      isSuperManager: tenant.isSuperManager,
      fieldFlags: evaluateFieldPermissions(tenant),
      companyCoreConfig: coreCtx.companyCoreConfig,
      positionCorePerms: coreCtx.positionCorePerms,
    };
    const rentVisible = resolveFieldVisible(actor, { party: 'TENANT', businessType, field: 'rent' });
    const depositVisible = resolveFieldVisible(actor, { party: 'TENANT', businessType, field: 'deposit' });
    const receivableVisible = resolveBillAmountVisible(actor, {
      tradeDirection: 'RECEIVABLE',
      hasDepositSignal: tenantPreviewHasDepositSignal(preview),
      isFirstHostingPayableCycle: false,
      businessType,
    });
    return redactTenantReceivablePreview(preview, { rentVisible, depositVisible, receivableVisible });
  }

  async previewContractBills(tenant: TenantContext, rawInput: Record<string, unknown>) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const housingId =
        rawInput.housingId !== undefined && rawInput.housingId !== null
          ? assertOptionalUuid(rawInput.housingId, 'housingId') ?? ''
          : '';
      const roomId =
        rawInput.roomId !== undefined && rawInput.roomId !== null
          ? assertOptionalUuid(rawInput.roomId, 'roomId') ?? null
          : null;
      const rentType = rawInput.rentType === 'LANDLORD_PAYABLE' ? 'LANDLORD_PAYABLE' : 'TENANT_RECEIVABLE';
      let previewBusinessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT' =
        rawInput.businessType === 'CENTRALIZED' || rawInput.businessType === 'WHOLE' || rawInput.businessType === 'JOINT'
          ? rawInput.businessType
          : 'WHOLE';
      const alignLandlordFlag = parseOptionalBooleanFlag(rawInput.alignLandlord);

      let insideAreaSqm: string | null = null;
      let landlordHostingEndTime: string | null = null;
      if (housingId) {
        const housing = await tx.housing.findFirst({
          where: { id: housingId, deletedAt: null },
          select: {
            id: true,
            storeId: true,
            groupId: true,
            businessType: true,
            salesmanMemberId: true,
            helperMemberId: true,
            butlerMemberId: true,
            creatorMemberId: true,
          },
        });
        if (!housing) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Housing not found');
        }
        if (
          housing.businessType === 'CENTRALIZED' ||
          housing.businessType === 'WHOLE' ||
          housing.businessType === 'JOINT'
        ) {
          previewBusinessType = housing.businessType;
        }
        await assertHousingInScope(tx as unknown as Parameters<typeof assertHousingInScope>[0], tenant, housing);
      }
      if (roomId) {
        const scopeRoomWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
        const useScope = !isUnrestrictedScope(tenant) || !!workStoreWhere(tenant).storeId;
        const room = await tx.room.findFirst({
          where: useScope ? { AND: [workStoreWhere(tenant), scopeRoomWhere, { id: roomId }] } : { id: roomId, deletedAt: null },
          select: {
            insideAreaSqm: true,
            housing: {
              select: {
                contractTreaties: {
                  where: {
                    deletedAt: null,
                    rentType: 'LANDLORD_PAYABLE',
                    contractStatus: { notIn: ['TERMINATED', 'SETTLED_CLOSED'] },
                  },
                  orderBy: { contractEnd: 'desc' },
                  take: 1,
                  select: { contractEnd: true },
                },
              },
            },
          },
        });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
        }
        if (room?.insideAreaSqm) {
          insideAreaSqm = toMoneyStr(room.insideAreaSqm);
        }
        const landlordContract = room?.housing?.contractTreaties?.[0] ?? null;
        if (landlordContract) {
          landlordHostingEndTime = landlordContract.contractEnd.toISOString().slice(0, 10);
        }
      }

      const isRenewalPreview = rawInput.previewPurpose === 'RENEWAL';
      let effectiveRawInput = rawInput;
      if (isRenewalPreview) {
        if (!PriceUnitSchema.safeParse(rawInput.priceUnit).success) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '续约试算需提供有效的价格单位');
        }
        assertRoomAreaForUnitPrice(rawInput.priceUnit, insideAreaSqm);
        effectiveRawInput = {
          ...rawInput,
          paymentMethod: rawInput.paymentMethod ?? paymentMethodCodeToNumber(String(rawInput.paymentMethodCode ?? 'monthly')),
        };
      }
      const feeRows = rentType === 'TENANT_RECEIVABLE' ? readRegistrationFeeRows(rawInput.otherFees) : [];
      let feeLease = feeRows.some((row) => row.current) ? readFeeLease(rawInput) : null;
      const rawStart = feeLease?.start ?? String(rawInput.leaseStarttime ?? rawInput.contractStart ?? '').trim();
      const rawEnd = feeLease?.end ?? String(rawInput.leaseEndtime ?? rawInput.contractEnd ?? '').trim();
      if (!rawStart || !rawEnd || !isValidIsoDateStr(rawStart) || !isValidIsoDateStr(rawEnd)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '合同起止日期格式无效，需为有效的 YYYY-MM-DD',
        );
      }
      if (rawEnd < rawStart) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '合同结束日期不能早于开始日期',
        );
      }
      if (
        rentType === 'TENANT_RECEIVABLE' &&
        alignLandlordFlag &&
        landlordHostingEndTime &&
        rawStart &&
        rawEnd
      ) {
        const aligned = alignLandlordEndDate({
          leaseStarttime: rawStart,
          leaseEndtime: rawEnd,
          hostingEndTime: landlordHostingEndTime,
          alignToLandlord: true,
        });
        if (!aligned.valid) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            aligned.message || `房东合同到期日(${landlordHostingEndTime})不能早于租客合同开始日(${rawStart})`,
          );
        }
        if (aligned.alignedEndDate !== rawEnd) {
          const derived = deriveLeaseTermFromDates(rawStart, aligned.alignedEndDate);
          if (feeLease) feeLease = { ...feeLease, end: aligned.alignedEndDate, term: derived };
          effectiveRawInput = {
            ...effectiveRawInput,
            ...(rawInput.leaseEndtime !== undefined ? { leaseEndtime: aligned.alignedEndDate } : {}),
            ...(rawInput.contractEnd !== undefined ? { contractEnd: aligned.alignedEndDate } : {}),
            ...derived,
          };
        }
      }

      let earnestDeduction = '0.00';
      if (rentType === 'TENANT_RECEIVABLE' && roomId && effectiveRawInput.applyEarnestDeduction !== false) {
        earnestDeduction = await this.getRoomEarnestDeductionInTx(tx, roomId);
      }

      const fees = await resolveRegistrationFees(tx, tenant.companyId, feeRows);
      if (feeLease) {
        if (landlordHostingEndTime && !alignLandlordFlag && rawEnd > landlordHostingEndTime &&
            (alignLandlordFlag === false || isQftTenantCreatePayload(rawInput))) {
          throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `租客合同到期日不能晚于房东合同到期日(${landlordHostingEndTime})`);
        }
        const { preview } = registrationFeeSchedule(effectiveRawInput, feeLease, insideAreaSqm, earnestDeduction, fees);
        return this.redactTenantReceivablePreviewForActor(tx, tenant, previewBusinessType, preview);
      }
      if (rentType === 'TENANT_RECEIVABLE') {
        effectiveRawInput = { ...effectiveRawInput, otherFees: fees.map((f) => f.snapshot) };
      }
      const rawOtherFees = Array.isArray(effectiveRawInput.otherFees)
        ? (effectiveRawInput.otherFees as Array<Record<string, unknown>>)
        : [];
      const hasQftOtherFees = rawOtherFees.some((f) => f.costName !== undefined && f.costMethod !== undefined);
      const isQftPreview =
        isRenewalPreview ||
        effectiveRawInput.leaseStarttime !== undefined ||
        effectiveRawInput.leasePrice !== undefined ||
        effectiveRawInput.beforePostpone !== undefined ||
        effectiveRawInput.advanceDay !== undefined ||
        effectiveRawInput.fixedDay !== undefined ||
        effectiveRawInput.giveDays !== undefined ||
        effectiveRawInput.addType !== undefined ||
        effectiveRawInput.irregularPayList !== undefined ||
        effectiveRawInput.otherDeposits !== undefined ||
        hasQftOtherFees;

      if (isQftPreview) {
        const previewInput = rentType === 'TENANT_RECEIVABLE' ? {
          ...effectiveRawInput,
          otherFees: fees.flatMap(({ subject, snapshot }) => 'amount' in snapshot
            ? [{ costName: subject.subjectName, costMethod: 1, costMoney: snapshot.amount }] : []),
        } : effectiveRawInput;
        const preview = previewQftTenantSchedule(previewInput, earnestDeduction, insideAreaSqm);
        if (rentType !== 'TENANT_RECEIVABLE') return preview;
        return this.redactTenantReceivablePreviewForActor(tx, tenant, previewBusinessType, preview);
      }

      const input = effectiveRawInput as {
        rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
        housingId: string;
        roomId?: string | null;
        contractStart: string;
        contractEnd: string;
        rentPrice: string;
        depositMoney: string;
        paymentMethodCode: string;
        freeRentDays: number;
        annualEscalationPct: number;
        otherFees?: Array<{ feeSubjectId: string; amount: string; remark?: string }>;
        applyEarnestDeduction?: boolean;
        couponAmount?: string;
        generateAllStageBills?: boolean;
      };

      const [depositSubj, otherSubjs] = await Promise.all([
        tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'deposit' }, select: { id: true } }),
        (input.otherFees?.length ?? 0) > 0
          ? tx.feeSubject.findMany({
              where: { id: { in: Array.from(new Set(input.otherFees!.map((f) => f.feeSubjectId))) } },
              select: { id: true, subjectName: true },
            })
          : Promise.resolve([]),
      ]);
      const otherSubjMap = new Map(otherSubjs.map((s) => [s.id, s.subjectName]));

      let rawStages: RentStagePreview[];
      let plan: ReturnType<ContractService['computeStageBillPlan']>;
      try {
        rawStages = generateContractRentStages({
          contractStart: input.contractStart,
          contractEnd: input.contractEnd,
          rentPrice: input.rentPrice,
          paymentMethodCode: input.paymentMethodCode,
          freeRentDays: input.freeRentDays ?? 0,
          annualEscalationPct: input.annualEscalationPct ?? 0,
        });

        plan = this.computeStageBillPlan({
          stages: rawStages,
          depositAmount: input.depositMoney,
          hasDepositSubject: Boolean(depositSubj),
          otherFees: input.otherFees,
          validOtherFeeIds: new Set(otherSubjMap.keys()),
          earnestDeduction,
          couponAmount: input.couponAmount,
          generateAllStageBills: input.generateAllStageBills,
        });
      } catch (err) {
        if (err instanceof DomainHttpException) throw err;
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          err instanceof Error ? err.message : '账单试算参数校验失败',
        );
      }

      let totalAmount = '0.00';
      let totalRentAmount = '0.00';
      let otherFeesTotal = '0.00';
      let depositTotal = '0.00';
      let earnestTotal = '0.00';
      let couponTotal = '0.00';

      for (const p of plan) {
        if (!p.willGenerateBill) continue;
        totalAmount = addMoney(totalAmount, p.stageBillTotal);
        totalRentAmount = addMoney(totalRentAmount, p.netRentAmount);
        otherFeesTotal = addMoney(otherFeesTotal, p.otherFeesTotal);
        depositTotal = addMoney(depositTotal, p.depositAmount);
        earnestTotal = addMoney(earnestTotal, p.appliedEarnest);
        couponTotal = addMoney(couponTotal, p.appliedCoupon);
      }

      const legacyPreview = {
        totalStages: plan.length,
        billsToGenerateCount: plan.filter((p) => p.willGenerateBill).length,
        totalAmount,
        totalRentAmount,
        depositAmount: depositTotal,
        earnestDeduction: earnestTotal,
        couponDeduction: couponTotal,
        otherFeesTotal,
        stages: plan.map((p) => ({
          payCount: p.stage.payCount,
          startDate: p.stage.startDate,
          endDate: p.stage.endDate,
          dueDate: p.stage.dueDate,
          freeRentDays: p.stage.freeRentDays,
          willGenerateBill: p.willGenerateBill,
          grossRentAmount: p.grossRentAmount,
          netRentAmount: p.netRentAmount,
          depositAmount: p.depositAmount,
          earnestDeducted: p.appliedEarnest,
          couponDeducted: p.appliedCoupon,
          otherFeesAmount: p.otherFeesTotal,
          otherFeeItems: p.stageOtherFees.map((f) => ({
            subjectName: otherSubjMap.get(f.feeSubjectId) || '杂费',
            amount: f.amount,
            remark: f.remark,
          })),
          stageTotalAmount: p.stageBillTotal,
        })),
      };
      if (rentType !== 'TENANT_RECEIVABLE') return legacyPreview;
      return this.redactTenantReceivablePreviewForActor(tx, tenant, previewBusinessType, legacyPreview);
    });
  }

  private async generateScheduleBillsInTx(
    tx: Prisma.TransactionClient,
    params: {
      companyId: string;
      actorMemberId: string;
      helperMemberId?: string | null;
      butlerMemberId?: string | null;
      contractId: string;
      rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
      storeId: string;
      housingId: string;
      roomId: string | null;
      houseCodeSnapshot: string;
      addressSnapshot: string;
      counterpartyName: string;
      stages: RentStagePreview[];
      /** 仅其他押金；合同押金走独立的 depositBill。 */
      depositAmount: string;
      depositBill?: QftDepositBill | null;
      otherFees?: Array<{ feeSubjectId: string; amount: string; remark?: string }>;
      stageFees?: RegistrationStageFee[][];
      earnestDeduction?: string;
      couponAmount?: string;
      generateAllStageBills?: boolean;
    },
  ) {
    const rentSubj = await tx.feeSubject.findFirst({
      where:
        params.rentType === 'TENANT_RECEIVABLE'
          ? { groupCode: '121', subjectCode: 'rent' }
          : { groupCode: '102', subjectCode: 'landlord_rent' },
    });
    if (!rentSubj) {
      if (params.stageFees) throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '缺少房租应收科目');
      return;
    }

    const depositSubj = await tx.feeSubject.findFirst({
      where: { groupCode: '121', subjectCode: 'deposit' },
    });
    if (params.stageFees && !depositSubj && (params.depositBill || toDecimal(params.depositAmount).gt(0))) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '缺少押金科目');
    }

    const tradeDirForDeposit = params.rentType === 'TENANT_RECEIVABLE' ? 'RECEIVABLE' : 'PAYABLE';
    const bearingPartyForDeposit = params.rentType === 'TENANT_RECEIVABLE' ? 'TENANT' : 'COMPANY';
    // 全房通口径：合同押金独立一张账单（sourceType 仍为 CONTRACT_CYCLE，不能用定金 DEPOSIT_EARNEST）。
    // 押金单不关联 contractRentStage.generatedBillId，期数账单只数房租期。
    if (params.depositBill && toDecimal(params.depositBill.amount).greaterThan(0) && depositSubj) {
      const depositBillCode = `ZD-${Date.now().toString().slice(-7)}-${randomUUID().slice(0, 4).toUpperCase()}`;
      const depositTradeDate = new Date(`${params.depositBill.dueDate}T00:00:00Z`);
      const depositBill = await tx.financeBill.create({
        data: {
          companyId: params.companyId,
          billCode: depositBillCode,
          storeId: params.storeId,
          housingId: params.housingId,
          roomId: params.roomId,
          contractId: params.contractId,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: tradeDirForDeposit,
          counterpartyType: params.rentType === 'TENANT_RECEIVABLE' ? 'TENANT' : 'LANDLORD',
          counterpartyName: params.counterpartyName,
          propertyAddressSnapshot: params.addressSnapshot,
          houseCodeSnapshot: params.houseCodeSnapshot,
          billTerm: '押金',
          billPeriodStart: new Date(`${params.depositBill.startDate}T00:00:00Z`),
          billPeriodEnd: new Date(`${params.depositBill.endDate}T00:00:00Z`),
          tradeDate: depositTradeDate,
          receivableAmount: params.depositBill.amount,
          realAmount: '0.00',
          debtAmount: params.depositBill.amount,
          billStatus: 'PENDING',
          salesmanMemberId: params.actorMemberId,
          helperMemberId: params.helperMemberId ?? null,
          butlerMemberId: params.butlerMemberId ?? null,
        },
      });
      await tx.financeBillItem.create({
        data: {
          companyId: params.companyId,
          billId: depositBill.id,
          billItemCode: `ZDMX-${randomUUID().slice(0, 8).toUpperCase()}`,
          feeSubjectId: depositSubj.id,
          level1Code: depositSubj.groupCode,
          level2Code: depositSubj.subjectCode,
          tradeDirection: tradeDirForDeposit,
          itemTradeDate: depositTradeDate,
          periodStart: new Date(`${params.depositBill.startDate}T00:00:00Z`),
          periodEnd: new Date(`${params.depositBill.endDate}T00:00:00Z`),
          amount: params.depositBill.amount,
          costBearingParty: bearingPartyForDeposit,
        },
      });
    }

    const otherFeeIds = Array.from(new Set((params.otherFees || []).map((f) => f.feeSubjectId)));
    const otherSubjs = otherFeeIds.length > 0 ? await tx.feeSubject.findMany({ where: { id: { in: otherFeeIds } } }) : [];
    const stageSubjects = params.stageFees?.flat().map((f) => f.subject) ?? [];
    const otherSubjMap = new Map([...otherSubjs, ...stageSubjects].map((s) => [s.id, s]));

    const tradeDir = params.rentType === 'TENANT_RECEIVABLE' ? 'RECEIVABLE' : 'PAYABLE';
    const bearingParty = params.rentType === 'TENANT_RECEIVABLE' ? 'TENANT' : 'COMPANY';
    const plan = this.computeStageBillPlan({
      stages: params.stages,
      depositAmount: params.depositAmount,
      hasDepositSubject: Boolean(depositSubj),
      otherFees: params.otherFees,
      stageFees: params.stageFees,
      validOtherFeeIds: new Set(otherSubjMap.keys()),
      earnestDeduction: params.earnestDeduction,
      couponAmount: params.couponAmount,
      generateAllStageBills: params.generateAllStageBills,
    });

    let openedDepositItemId: string | null = null;
    for (const item of plan) {
      if (!item.willGenerateBill) continue;
      const { stage } = item;

      const billCode = `ZD-${Date.now().toString().slice(-7)}-${randomUUID().slice(0, 4).toUpperCase()}`;
      const bill = await tx.financeBill.create({
        data: {
          companyId: params.companyId,
          billCode,
          storeId: params.storeId,
          housingId: params.housingId,
          roomId: params.roomId,
          contractId: params.contractId,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: tradeDir,
          counterpartyType: params.rentType === 'TENANT_RECEIVABLE' ? 'TENANT' : 'LANDLORD',
          counterpartyName: params.counterpartyName,
          propertyAddressSnapshot: params.addressSnapshot,
          houseCodeSnapshot: params.houseCodeSnapshot,
          billTerm: `${stage.payCount}/${params.stages.length}期`,
          billPeriodStart: new Date(`${stage.startDate}T00:00:00Z`),
          billPeriodEnd: new Date(`${stage.endDate}T00:00:00Z`),
          tradeDate: new Date(`${stage.dueDate}T00:00:00Z`),
          receivableAmount: item.stageBillTotal,
          realAmount: '0.00',
          debtAmount: item.stageBillTotal,
          billStatus: 'PENDING',
          salesmanMemberId: params.actorMemberId,
          helperMemberId: params.helperMemberId ?? null,
          butlerMemberId: params.butlerMemberId ?? null,
        },
      });

      await tx.contractRentStage.updateMany({
        where: { contractId: params.contractId, payCount: stage.payCount },
        data: { generatedBillId: bill.id },
      });

      await tx.financeBillItem.create({
        data: {
          companyId: params.companyId,
          billId: bill.id,
          billItemCode: `ZDMX-${randomUUID().slice(0, 8).toUpperCase()}`,
          feeSubjectId: rentSubj.id,
          level1Code: rentSubj.groupCode,
          level2Code: rentSubj.subjectCode,
          tradeDirection: tradeDir,
          itemTradeDate: new Date(`${stage.dueDate}T00:00:00Z`),
          periodStart: new Date(`${stage.startDate}T00:00:00Z`),
          periodEnd: new Date(`${stage.endDate}T00:00:00Z`),
          amount: item.netRentAmount,
          earnestMoney: item.appliedEarnest,
          couponMoney: item.appliedCoupon,
          costBearingParty: bearingParty,
        },
      });

      if (toDecimal(item.depositAmount).greaterThan(0) && depositSubj) {
        const opened = await tx.financeBillItem.create({
          data: {
            companyId: params.companyId,
            billId: bill.id,
            billItemCode: `ZDMX-${randomUUID().slice(0, 8).toUpperCase()}`,
            feeSubjectId: depositSubj.id,
            level1Code: depositSubj.groupCode,
            level2Code: depositSubj.subjectCode,
            tradeDirection: tradeDir,
            itemTradeDate: new Date(`${stage.dueDate}T00:00:00Z`),
            amount: item.depositAmount,
            costBearingParty: bearingParty,
          },
        });
        openedDepositItemId = opened.id;
      }

      for (const f of item.stageOtherFees) {
        const subj = otherSubjMap.get(f.feeSubjectId);
        if (!subj || !toDecimal(f.amount).greaterThan(0)) continue;
        await tx.financeBillItem.create({
          data: {
            companyId: params.companyId,
            billId: bill.id,
            billItemCode: `ZDMX-${randomUUID().slice(0, 8).toUpperCase()}`,
            feeSubjectId: subj.id,
            level1Code: subj.groupCode,
            level2Code: subj.subjectCode,
            tradeDirection: tradeDir,
            itemTradeDate: new Date(`${stage.dueDate}T00:00:00Z`),
            amount: f.amount,
            costBearingParty: bearingParty,
            remark: f.remark ?? subj.subjectName,
          },
        });
      }
    }
    return openedDepositItemId;
  }

  async registerTenantCheck(tenant: TenantContext, rawInput: Record<string, unknown>) {
    const { input, feeRows, feeLease } = registrationCreateInput(rawInput);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const housing = await tx.housing.findFirst({
        where: { id: input.housingId, deletedAt: null },
        select: {
          id: true,
          storeId: true,
          groupId: true,
          salesmanMemberId: true,
          helperMemberId: true,
          butlerMemberId: true,
          creatorMemberId: true,
        },
      });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Housing not found');
      }
      await assertHousingInScope(tx as unknown as Parameters<typeof assertHousingInScope>[0], tenant, housing);
      if (input.roomId && (!isUnrestrictedScope(tenant) || workStoreWhere(tenant).storeId)) {
        const scopeRoomWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
        const inScopeRoom = await tx.room.findFirst({
          where: { AND: [workStoreWhere(tenant), scopeRoomWhere, { id: input.roomId }] },
          select: { id: true },
        });
        if (!inScopeRoom) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
        }
      }
      const { effectiveContractEnd } = await validateAndEnrichTenantPreSignInTx(tx, tenant, input);
      if (feeLease) await resolveRegistrationFees(tx, tenant.companyId, feeRows);
      return {
        ok: true,
        canRegister: true,
        alignedContractEnd: effectiveContractEnd,
        blockers: [],
      };
    });
  }

  async createContract(tenant: TenantContext, rawInput: Record<string, unknown>) {
    const { input, feeRows, feeLease } = registrationCreateInput(rawInput);
    assertTenantPiiWritable(input);
    for (const row of input.cohabitants) {
      assertNoMaskedValue(row.name, '同住人姓名');
      assertNoMaskedValue(row.phone, '同住人电话');
      assertNoMaskedValue(row.idNumber, '同住人证件号');
    }
    if (input.rentType === 'TENANT_RECEIVABLE' && input.reservedCustomerId) {
      assertHasAnyContractPermission(tenant, [AUTH_CODES.LEASE_HOUSING_VIEW], '缺少客源查看权限');
    }
    const createdId = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const housing = await tx.housing.findFirst({
        where: { id: input.housingId, deletedAt: null },
        include: { community: true },
      });
      if (!housing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Housing not found');
      }
      await assertHousingOperationalInScope(tx, tenant, housing.id);

      const preSign = await validateAndEnrichTenantPreSignInTx(tx, tenant, input);

      let roomNumberSnapshot: string | null = null;
      let earnestDeduction = '0.00';
      let earnestDeductionBillId: string | null = null;
      let insideAreaSqm: string | null = null;
      if (input.rentType === 'TENANT_RECEIVABLE' && input.roomId) {
        const scopeRoomWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
        const useScope = !isUnrestrictedScope(tenant) || !!workStoreWhere(tenant).storeId;
        const room = await tx.room.findFirst({
          where: useScope ? { AND: [workStoreWhere(tenant), scopeRoomWhere, { id: input.roomId }] } : { id: input.roomId, deletedAt: null },
        });
        if (!room) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
        }
        roomNumberSnapshot = room.roomNumber;
        insideAreaSqm = room.insideAreaSqm ? toMoneyStr(room.insideAreaSqm) : null;
        if (input.applyEarnestDeduction && room.leaseState === 'RESERVED') {
          const basis = await getRoomEarnestDeductionBasisInTx(tx, room.id);
          if (basis) {
            earnestDeduction = basis.amount;
            earnestDeductionBillId = basis.earnestBillId;
          }
        }
      }

      const registrationFees = await resolveRegistrationFees(tx, tenant.companyId, feeRows);
      const feeSchedule = feeLease
        ? registrationFeeSchedule(
            rawInput, { ...feeLease, end: preSign.effectiveContractEnd, term: preSign.effectiveTerm },
            insideAreaSqm, earnestDeduction, registrationFees,
          )
        : null;
      const feeSnapshot = input.rentType === 'TENANT_RECEIVABLE' ? registrationFees.map((f) => f.snapshot)
        : input.qftOtherFees.length > 0 ? input.qftOtherFees : input.legacyOtherFees;

      // Inspect AUDIT_GATE rule
      const gates = await loadContractAuditGates(tx, tenant.companyId);
      const beforeSign = contractBeforeSigning(input.rentType, gates);
      const requireBeforeAudit = beforeSign.beforeAuditStatus === 'PENDING';

      const legalIdCard =
        input.enterpriseInfo && typeof input.enterpriseInfo.legalPersonIdCard === 'string'
          ? input.enterpriseInfo.legalPersonIdCard.trim() || null
          : null;
      const opIdCard =
        input.enterpriseInfo && typeof input.enterpriseInfo.operatorIdCard === 'string'
          ? input.enterpriseInfo.operatorIdCard.trim() || null
          : null;
      const acctNo = input.refundBank?.accountNumber?.trim() || null;

      const contractNo = `HT-${input.rentType === 'TENANT_RECEIVABLE' ? 'ZK' : 'FD'}-${Date.now().toString().slice(-8)}-${randomUUID().slice(0, 4).toUpperCase()}`;
      const contract = await tx.contractTreaty.create({
        data: {
          lifecycleVersion: NEW_CONTRACT_LIFECYCLE_VERSION,
          companyId: tenant.companyId,
          contractNo,
          rentType: input.rentType,
          businessType: input.businessType,
          contractType: input.contractType,
          contractNature: input.contractNature,
          contractCategory: null,
          contractKind: null,
          storeId: housing.storeId,
          housingId: housing.id,
          roomId: input.roomId,
          templateId: input.templateId,
          signStatus: 'PENDING_SIGN',
          ...beforeSign,
          afterAuditStatus: 'NOT_REQUIRED',
          propertyAddressSnapshot: `${housing.community.communityName} ${housing.doorNumber}`,
          houseCodeSnapshot: housing.houseCode,
          roomNumberSnapshot,
          counterpartyNameSnapshot: input.counterpartyName,
          counterpartyPhoneEncrypted: encryptPii(input.counterpartyPhone),
          counterpartyPhoneHash: hmacBlindIndex(input.counterpartyPhone),
          counterpartyPhoneMasked: maskPhone(input.counterpartyPhone),
          counterpartyIdType: input.counterpartyIdType,
          counterpartyIdEncrypted: input.counterpartyIdNumber ? encryptPii(input.counterpartyIdNumber) : null,
          counterpartyIdHash: input.counterpartyIdNumber ? hmacBlindIndex(input.counterpartyIdNumber) : null,
          contractStart: new Date(`${input.contractStart}T00:00:00Z`),
          contractEnd: new Date(`${preSign.effectiveContractEnd}T00:00:00Z`),
          leaseStart: new Date(`${input.contractStart}T00:00:00Z`),
          leaseEnd: new Date(`${preSign.effectiveContractEnd}T00:00:00Z`),
          rentPrice: input.rentPrice,
          depositMoney: input.depositMoney,
          paymentMethodCode: input.paymentMethodCode,
          freeRentDays: input.freeRentDays,
          otherExpensesSnapshot: feeSnapshot as Prisma.InputJsonValue,
          refundAccountSnapshot: input.refundBank
            ? ({
                accountName: input.refundBank.transferAccounts ?? null,
                bankName: input.refundBank.transferBank ?? null,
                bankAccountMasked: acctNo ? maskBankAccount(acctNo) : null,
              } as Prisma.InputJsonValue)
            : undefined,
          contractExtrasJson: {
            annualEscalationPct: input.annualEscalationPct,
            cohabitants: input.cohabitants.map((c) => ({
              name: c.name,
              phoneMasked: c.phone ? maskPhone(c.phone) : null,
              idType: c.idType ?? 'ID_CARD',
              idNumberMasked: c.idNumber ? maskIdCard(c.idNumber) : null,
              checkTime: c.checkTime ?? null,
              moveTime: c.moveTime ?? null,
            })),
            meterReadings: input.meterReadings ?? null,
            remark: input.remark ?? null,
            enterpriseInfo: input.enterpriseInfo
              ? {
                  companyName: input.enterpriseInfo.companyName ?? null,
                  businessLicenseNoMasked:
                    typeof input.enterpriseInfo.businessLicenseNo === 'string'
                      ? maskIdCard(input.enterpriseInfo.businessLicenseNo)
                      : null,
                }
              : null,
            reservedCustomerId: input.reservedCustomerId,
            // 待签合同已按这笔定金扣减首期时，退款/驳回用同一身份核对已用额与剩余可退额。
            earnestDeductionBillId,
            ...preSign.effectiveTerm,
          } as Prisma.InputJsonValue,
          salesmanMemberId: preSign.resolvedSalesmanId,
          helperMemberId: preSign.resolvedHelperId,
          housekeeperMemberId: preSign.resolvedHousekeeperId,
          creatorMemberId: tenant.memberId,
          counterpartyNature: input.tenantNature,
          legalPersonName:
            input.enterpriseInfo && typeof input.enterpriseInfo.legalPersonName === 'string'
              ? input.enterpriseInfo.legalPersonName.trim()
              : null,
          legalPersonIdType:
            input.enterpriseInfo && typeof input.enterpriseInfo.legalPersonIdType === 'string'
              ? input.enterpriseInfo.legalPersonIdType
              : null,
          legalPersonIdEncrypted: legalIdCard ? encryptPii(legalIdCard) : null,
          legalPersonIdMasked: legalIdCard ? maskIdCard(legalIdCard) : null,
          operatorName:
            input.enterpriseInfo && typeof input.enterpriseInfo.operatorName === 'string'
              ? input.enterpriseInfo.operatorName.trim()
              : null,
          operatorIdType:
            input.enterpriseInfo && typeof input.enterpriseInfo.operatorIdType === 'string'
              ? input.enterpriseInfo.operatorIdType
              : null,
          operatorIdEncrypted: opIdCard ? encryptPii(opIdCard) : null,
          operatorIdMasked: opIdCard ? maskIdCard(opIdCard) : null,
          idAddress: input.idAddress,
          otherPhoneEncrypted: input.otherPhone ? encryptPii(input.otherPhone) : null,
          otherPhoneMasked: input.otherPhone ? maskPhone(input.otherPhone) : null,
          payeeName: input.refundBank?.transferAccounts ?? null,
          payeeBankAccountEncrypted: acctNo ? encryptPii(acctNo) : null,
          payeeBankAccountMasked: acctNo ? maskBankAccount(acctNo) : null,
          payeeBankName: input.refundBank?.transferBank ?? null,
          channelDicId: preSign.resolvedChannelDicId,
          useType: input.useType,
          priceUnit: input.priceUnit,
          giveDays: input.freeRentDays,
          advanceType: input.beforePostpone,
          advanceDays: input.advanceDay,
          fixedDay: input.fixedDay,
          escalationType: input.addType,
          escalationConfig: {
            escalationValues: input.escalationValues ?? [],
            irregularIncreaseList: input.irregularIncreaseList ?? [],
          } as Prisma.InputJsonValue,
          otherDeposits: input.otherDeposits as Prisma.InputJsonValue,
          otherInfoData: input.otherInfo as Prisma.InputJsonValue,
          internalRemark: input.internalRemark,
          attachmentUrls: input.attachmentUrls as Prisma.InputJsonValue,
        },
      });

      let stages: RentStagePreview[];
      let depositBill: QftDepositBill | null = null;
      if (feeSchedule) {
        stages = feeSchedule.stages;
        depositBill = feeSchedule.preview.depositBill;
      } else if (input.rentStages && input.rentStages.length > 0) {
        stages = input.rentStages;
      } else if (input.isQftPayload) {
        const preview = previewQftTenantSchedule(
          {
            ...rawInput,
            ...(input.rentType === 'TENANT_RECEIVABLE' ? { otherFees: [] } : {}),
            leaseStarttime: input.contractStart,
            leaseEndtime: preSign.effectiveContractEnd,
            ...preSign.effectiveTerm,
            leasePrice: input.rentPrice,
            depositMoney: input.depositMoney,
            paymentMethod: input.paymentMethodNum,
            giveDays: input.freeRentDays,
          },
          earnestDeduction,
          insideAreaSqm,
        );
        stages = preview.stages.map((s) => ({
          payCount: s.payCount,
          startDate: s.startDate,
          endDate: s.endDate,
          dueDate: s.dueDate,
          freeRentDays: s.freeRentDays,
          // 分期金额=房租-赠送天数抵扣；押金/杂费仍由 generateScheduleBillsInTx 单独加。
          stageAmount: toMoneyStr(toDecimal(s.grossRentAmount).minus(s.freeRentDeduction)),
        }));
        depositBill = preview.depositBill;
      } else if (input.rentType === 'LANDLORD_PAYABLE') {
        // 房东登记：账期/应付日全房通口径，金额与免租沿用现有工具。
        stages = buildLandlordStagesQft({
          contractStart: input.contractStart,
          contractEnd: preSign.effectiveContractEnd,
          rentPrice: input.rentPrice,
          paymentMethodCode: input.paymentMethodCode,
          freeRentDays: input.freeRentDays,
          annualEscalationPct: input.annualEscalationPct,
          beforePostpone: input.beforePostpone,
          advanceDay: input.advanceDay,
          fixedDay: input.fixedDay,
        });
      } else {
        stages = generateContractRentStages({
          contractStart: input.contractStart,
          contractEnd: preSign.effectiveContractEnd,
          rentPrice: input.rentPrice,
          paymentMethodCode: input.paymentMethodCode,
          freeRentDays: input.freeRentDays,
          annualEscalationPct: input.annualEscalationPct,
        });
      }

      // 合同押金独立一张账单；押金为 0 不生成。租客/房东两种方向同款。
      if (!depositBill && toDecimal(input.depositMoney).greaterThan(0)) {
        depositBill = {
          name: '缴纳押金',
          startDate: input.contractStart,
          endDate: preSign.effectiveContractEnd,
          dueDate: input.contractStart,
          amount: toMoneyStr(input.depositMoney),
        };
      }

      for (const s of stages) {
        await tx.contractRentStage.create({
          data: {
            companyId: tenant.companyId,
            contractId: contract.id,
            payCount: s.payCount,
            startDate: new Date(`${s.startDate}T00:00:00Z`),
            endDate: new Date(`${s.endDate}T00:00:00Z`),
            dueDate: new Date(`${s.dueDate}T00:00:00Z`),
            freeRentDays: s.freeRentDays,
            stageAmount: s.stageAmount,
          },
        });
      }

      const addressSnapshot = `${housing.community.communityName} ${housing.doorNumber}${roomNumberSnapshot ? `-${roomNumberSnapshot}` : ''}`;
      await this.generateScheduleBillsInTx(tx, {
        companyId: tenant.companyId,
        actorMemberId: preSign.resolvedSalesmanId ?? tenant.memberId,
        helperMemberId: preSign.resolvedHelperId,
        butlerMemberId: preSign.resolvedHousekeeperId,
        contractId: contract.id,
        rentType: input.rentType,
        storeId: housing.storeId,
        housingId: housing.id,
        roomId: input.roomId,
        houseCodeSnapshot: housing.houseCode,
        addressSnapshot,
        counterpartyName: input.counterpartyName,
        stages,
        // 合同押金已在押金单；这里只放其他押金（待采集，仍并入第 1 期）。
        depositAmount: sumOtherDeposits(input.otherDeposits),
        depositBill,
        stageFees: feeSchedule?.stageFees,
        otherFees: feeSchedule ? undefined : input.rentType === 'TENANT_RECEIVABLE'
          ? registrationFees.flatMap(({ snapshot }) => 'amount' in snapshot ? [snapshot] : [])
          : input.legacyOtherFees,
        earnestDeduction,
        couponAmount: input.couponAmount,
        generateAllStageBills: input.generateAllStageBills,
      });

      await enqueueContractSignAudit(tx, tenant, contract, { earnestDeducted: earnestDeduction });

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'ContractTreaty',
        entityId: contract.id,
        actionCode: 'CONTRACT_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          contractNo,
          rentType: input.rentType,
          salesmanMemberId: preSign.resolvedSalesmanId,
          helperMemberId: preSign.resolvedHelperId,
          stageCount: stages.length,
        },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'ContractTreaty', contract.id, 'contract.created', {
        contractNo,
        rentType: input.rentType,
        requireBeforeAudit,
        stageBillCount: stages.length,
      });

      if (input.rentType === 'TENANT_RECEIVABLE' && input.reservedCustomerId) {
        const updated = await tx.reserveCustomer.updateMany({
          where: {
            ...buildReserveCustomerScopeWhere(tenant),
            id: input.reservedCustomerId,
            companyId: tenant.companyId,
            deletedAt: null,
          },
          data: { clientState: 'SIGNED' },
        });
        if (updated.count !== 1) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '关联预定客户不存在或不在当前可见范围内');
        }
      }

      return contract.id;
    });

    return this.getContractDetail(tenant, createdId);
  }

  async updateTenantContract(tenant: TenantContext, contractId: string, rawInput: Record<string, unknown>) {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await tx.contractTreaty.findFirst({
        where: { id: contractId, companyId: tenant.companyId, deletedAt: null },
      });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '合同不存在');
      }
      await this.assertContractWriteInScope(tx, tenant, existing.id);

      assertHasAnyContractPermission(
        tenant,
        tenantUpdateAuthCodesForBiz(existing.businessType),
        '缺少修改/完善租客合同的权限',
      );

      if (existing.rentType !== 'TENANT_RECEIVABLE') {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '该接口仅用于租客合同，房东合同请通过房东登记修改',
        );
      }

      if (existing.contractStatus === 'SETTLED_CLOSED' || existing.contractStatus === 'TERMINATED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '已结清或已作废的终态合同不可修改',
        );
      }

      if (rawInput.version !== undefined && rawInput.version !== null) {
        const expectedVersion = Number(rawInput.version);
        if (existing.version !== expectedVersion) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.VERSION_CONFLICT,
            'Contract version mismatch',
          );
        }
      }

      const mode =
        typeof rawInput.mode === 'string' && rawInput.mode.trim().toLowerCase() === 'perfect'
          ? 'PERFECT'
          : 'UPDATE';

      const coreCtx = await loadContractCoreFieldContext(tx, tenant.companyId, tenant.positionId);
      const selfMatch = {
        isCreator: existing.creatorMemberId === tenant.memberId,
        isSalesman: existing.salesmanMemberId === tenant.memberId,
        isButler: existing.housekeeperMemberId === tenant.memberId,
      };

      const nextName = rawInput.name ?? rawInput.counterpartyName;
      const nextPhone = rawInput.phone ?? rawInput.counterpartyPhone;
      const nextIdCard = rawInput.idCard ?? rawInput.counterpartyIdNumber;
      const nextRentPrice = rawInput.leasePrice ?? rawInput.rentPrice;
      const nextPriceUnit = rawInput.priceUnit;
      const nextStart = rawInput.leaseStarttime ?? rawInput.contractStart;
      const nextEnd = rawInput.leaseEndtime ?? rawInput.contractEnd;

      assertTenantPiiWritable(rawInput);
      if (rawInput.salesmanMemberId !== undefined) {
        assertOptionalUuid(rawInput.salesmanMemberId, 'salesmanMemberId');
      }
      if (rawInput.helperMemberId !== undefined) {
        assertOptionalUuid(rawInput.helperMemberId, 'helperMemberId');
      }
      if (rawInput.housekeeperMemberId !== undefined) {
        assertOptionalUuid(rawInput.housekeeperMemberId, 'housekeeperMemberId');
      }

      const alignLandlordFlag = parseOptionalBooleanFlag(rawInput.alignLandlord);

      const enterpriseInput =
        rawInput.enterpriseInfo && typeof rawInput.enterpriseInfo === 'object' && !Array.isArray(rawInput.enterpriseInfo)
          ? (rawInput.enterpriseInfo as Record<string, unknown>)
          : null;

      const fieldChecks: Array<[string, boolean]> = [
        ['tenantName', nextName !== undefined || (enterpriseInput !== null && enterpriseInput.companyName !== undefined)],
        ['tenantPhone', nextPhone !== undefined],
        ['idNumber', nextIdCard !== undefined],
        ['otherPhone', rawInput.otherPhone !== undefined],
        ['tenantAddress', rawInput.idAddress !== undefined],
        ['salesmanName', rawInput.salesmanMemberId !== undefined],
        ['assistantName', rawInput.helperMemberId !== undefined],
        ['leasePrice', nextRentPrice !== undefined || nextPriceUnit !== undefined],
        ['tenantDeposit', rawInput.depositMoney !== undefined],
        ['startDate', nextStart !== undefined],
        ['endDate', nextEnd !== undefined || Boolean(alignLandlordFlag)],
        ['channelSource', rawInput.channelDicId !== undefined],
        ['cohabitants', rawInput.cohabitants !== undefined],
      ];
      for (const [coreKey, touched] of fieldChecks) {
        if (!touched) continue;
        if (!canAccessContractCoreField(tenant, coreCtx, existing.businessType, 'TENANT', coreKey, selfMatch)) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            `无权修改核心租客字段: ${coreKey}`,
          );
        }
      }

      if (
        nextPriceUnit !== undefined &&
        (!PriceUnitSchema.safeParse(nextPriceUnit).success || nextRentPrice == null || nextRentPrice === '')
      ) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '出房价格与有效价格单位必须一并提交',
        );
      }

      if (mode === 'PERFECT') {
        if (
          rawInput.salesmanMemberId !== undefined &&
          existing.salesmanMemberId &&
          rawInput.salesmanMemberId !== existing.salesmanMemberId
        ) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '完善模式(PERFECT)下业务员(salesmanMemberId)已锁定，不可修改',
          );
        }
        if (
          rawInput.helperMemberId !== undefined &&
          existing.helperMemberId &&
          rawInput.helperMemberId !== existing.helperMemberId
        ) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '完善模式(PERFECT)下协助人(helperMemberId)已锁定，不可修改',
          );
        }
        if (
          (nextRentPrice != null &&
            !toDecimal(nextRentPrice as string | number).eq(toDecimal(existing.rentPrice))) ||
          (nextPriceUnit !== undefined && nextPriceUnit !== existing.priceUnit)
        ) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '完善模式(PERFECT)下租金(rentPrice)已锁定，不可修改',
          );
        }
        if (
          rawInput.depositMoney !== undefined &&
          rawInput.depositMoney !== null &&
          !toDecimal(rawInput.depositMoney as string | number).eq(toDecimal(existing.depositMoney))
        ) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '完善模式(PERFECT)下押金(depositMoney)已锁定，不可修改',
          );
        }
        const curStart = existing.contractStart.toISOString().slice(0, 10);
        const curEnd = existing.contractEnd.toISOString().slice(0, 10);
        if (typeof nextStart === 'string' && nextStart !== curStart) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '完善模式(PERFECT)下合同开始日期已锁定，不可修改',
          );
        }
        if (typeof nextEnd === 'string' && nextEnd !== curEnd) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '完善模式(PERFECT)下合同结束日期已锁定，不可修改',
          );
        }
      }

      await assertMembersExistInCompany(tx, tenant.companyId, [
        typeof rawInput.salesmanMemberId === 'string' ? rawInput.salesmanMemberId : null,
        typeof rawInput.helperMemberId === 'string' ? rawInput.helperMemberId : null,
        typeof rawInput.housekeeperMemberId === 'string' ? rawInput.housekeeperMemberId : null,
      ]);

      const refundBank =
        rawInput.refundBank && typeof rawInput.refundBank === 'object'
          ? (rawInput.refundBank as { transferAccounts?: string; accountNumber?: string; transferBank?: string })
          : null;
      const acctNo = refundBank?.accountNumber?.trim();

      const nextStartStr = typeof nextStart === 'string' ? nextStart.trim() : undefined;
      const nextEndStr = typeof nextEnd === 'string' ? nextEnd.trim() : undefined;
      if (nextStartStr !== undefined && !isValidIsoDateStr(nextStartStr)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '合同开始日期格式无效，需为有效的 YYYY-MM-DD',
        );
      }
      if (nextEndStr !== undefined && !isValidIsoDateStr(nextEndStr)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '合同结束日期格式无效，需为有效的 YYYY-MM-DD',
        );
      }

      const originalStart = existing.contractStart.toISOString().slice(0, 10);
      const originalEnd = existing.contractEnd.toISOString().slice(0, 10);
      const resolvedStart = nextStartStr ?? originalStart;
      let resolvedEnd = nextEndStr ?? originalEnd;
      let effectiveNextEnd = nextEndStr;
      if (resolvedEnd < resolvedStart) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '合同结束日期不能早于开始日期',
        );
      }

      const hasDateEdit = nextStartStr !== undefined || nextEndStr !== undefined;
      if (existing.rentType === 'TENANT_RECEIVABLE' && (hasDateEdit || alignLandlordFlag)) {
        const landlordContract = await tx.contractTreaty.findFirst({
          where: {
            housingId: existing.housingId,
            deletedAt: null,
            rentType: 'LANDLORD_PAYABLE',
            contractStatus: { notIn: ['TERMINATED', 'SETTLED_CLOSED'] },
          },
          orderBy: { contractEnd: 'desc' },
          select: { contractEnd: true },
        });
        if (landlordContract) {
          const hostingEndTime = landlordContract.contractEnd.toISOString().slice(0, 10);
          if (alignLandlordFlag) {
            const aligned = alignLandlordEndDate({
              leaseStarttime: resolvedStart,
              leaseEndtime: resolvedEnd,
              hostingEndTime,
              alignToLandlord: true,
            });
            if (!aligned.valid) {
              throw new DomainHttpException(
                HttpStatus.BAD_REQUEST,
                ERROR_CODES.VALIDATION_ERROR,
                aligned.message || `房东合同到期日(${hostingEndTime})不能早于租客合同开始日(${resolvedStart})`,
              );
            }
            if (mode === 'PERFECT' && aligned.alignedEndDate !== existing.contractEnd.toISOString().slice(0, 10)) {
              throw new DomainHttpException(
                HttpStatus.BAD_REQUEST,
                ERROR_CODES.VALIDATION_ERROR,
                '完善模式(PERFECT)下合同结束日期已锁定，不可修改',
              );
            }
            resolvedEnd = aligned.alignedEndDate;
            effectiveNextEnd = aligned.alignedEndDate;
          } else if (resolvedEnd > hostingEndTime) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              `租客合同到期日(${resolvedEnd})不能晚于房东合同到期日(${hostingEndTime})`,
            );
          }
        }
      }

      const resolvedUseType = normalizeOptionalUseType(rawInput.useType);

      const prevExtras = (existing.contractExtrasJson ?? {}) as Record<string, unknown>;
      const nextExtras: Record<string, unknown> = { ...prevExtras };
      if (resolvedStart !== originalStart || resolvedEnd !== originalEnd) {
        const resolved = resolveSavedLeaseTerm({
          start: resolvedStart, end: resolvedEnd,
          saved: matchSavedLeaseTerm(prevExtras, originalStart, originalEnd),
          // 只有两端日期都经过核心字段校验，才接收随日期提交的选择。
          selected: nextStartStr && nextEndStr ? rawInput.selectedLeaseTerm : undefined,
        });
        if (resolved.source !== 'saved') Object.assign(nextExtras, resolved.term);
      }
      if (rawInput.remark !== undefined || rawInput.tenantNote !== undefined) {
        nextExtras.remark = (rawInput.remark ?? rawInput.tenantNote ?? null) as unknown;
      }
      let enterpriseCompanyName: string | undefined;
      let enterpriseLegalPersonName: string | null | undefined;
      let enterpriseLegalPersonIdType: string | null | undefined;
      let enterpriseLegalPersonIdCard: string | null | undefined;
      let enterpriseOperatorName: string | null | undefined;
      let enterpriseOperatorIdType: string | null | undefined;
      let enterpriseOperatorIdCard: string | null | undefined;
      if (enterpriseInput) {
        const prevEi =
          prevExtras.enterpriseInfo && typeof prevExtras.enterpriseInfo === 'object' && !Array.isArray(prevExtras.enterpriseInfo)
            ? (prevExtras.enterpriseInfo as Record<string, unknown>)
            : {};
        const nextEi: Record<string, unknown> = { ...prevEi };
        if (enterpriseInput.companyName !== undefined) {
          const trimmed =
            typeof enterpriseInput.companyName === 'string' ? enterpriseInput.companyName.trim() : '';
          nextEi.companyName = trimmed || null;
          if (trimmed) {
            enterpriseCompanyName = trimmed;
          }
        }
        if (enterpriseInput.businessLicenseNo !== undefined) {
          const trimmed =
            typeof enterpriseInput.businessLicenseNo === 'string' ? enterpriseInput.businessLicenseNo.trim() : '';
          nextEi.businessLicenseNoMasked = trimmed ? maskIdCard(trimmed) : null;
        }
        if (enterpriseInput.legalPersonName !== undefined) {
          const trimmed =
            typeof enterpriseInput.legalPersonName === 'string' ? enterpriseInput.legalPersonName.trim() : '';
          enterpriseLegalPersonName = trimmed || null;
          nextEi.legalPersonName = enterpriseLegalPersonName;
        }
        if (enterpriseInput.legalPersonIdType !== undefined) {
          enterpriseLegalPersonIdType =
            typeof enterpriseInput.legalPersonIdType === 'string' && enterpriseInput.legalPersonIdType.trim()
              ? enterpriseInput.legalPersonIdType.trim()
              : null;
          nextEi.legalPersonIdType = enterpriseLegalPersonIdType;
        }
        if (enterpriseInput.legalPersonIdCard !== undefined) {
          const trimmed =
            typeof enterpriseInput.legalPersonIdCard === 'string' ? enterpriseInput.legalPersonIdCard.trim() : '';
          enterpriseLegalPersonIdCard = trimmed || null;
        }
        if (enterpriseInput.operatorName !== undefined) {
          const trimmed =
            typeof enterpriseInput.operatorName === 'string' ? enterpriseInput.operatorName.trim() : '';
          enterpriseOperatorName = trimmed || null;
          nextEi.operatorName = enterpriseOperatorName;
        }
        if (enterpriseInput.operatorIdType !== undefined) {
          enterpriseOperatorIdType =
            typeof enterpriseInput.operatorIdType === 'string' && enterpriseInput.operatorIdType.trim()
              ? enterpriseInput.operatorIdType.trim()
              : null;
          nextEi.operatorIdType = enterpriseOperatorIdType;
        }
        if (enterpriseInput.operatorIdCard !== undefined) {
          const trimmed =
            typeof enterpriseInput.operatorIdCard === 'string' ? enterpriseInput.operatorIdCard.trim() : '';
          enterpriseOperatorIdCard = trimmed || null;
        }
        nextExtras.enterpriseInfo = nextEi;
      }
      if (rawInput.cohabitants !== undefined && !Array.isArray(rawInput.cohabitants)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '同住人列表(cohabitants)必须为数组',
        );
      }
      if (Array.isArray(rawInput.cohabitants)) {
        const prevCohabitants = Array.isArray(prevExtras.cohabitants)
          ? (prevExtras.cohabitants as Array<Record<string, unknown>>)
          : [];
        const seenSourceIndices = new Set<number>();
        nextExtras.cohabitants = (rawInput.cohabitants as Array<Record<string, unknown>>).map((c) => {
          if (!c || typeof c !== 'object') {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '同住人条目格式无效',
            );
          }

          let prev: Record<string, unknown> | null = null;
          if (c.sourceIndex !== undefined && c.sourceIndex !== null) {
            if (
              typeof c.sourceIndex !== 'number' ||
              !Number.isInteger(c.sourceIndex) ||
              c.sourceIndex < 0 ||
              c.sourceIndex >= prevCohabitants.length
            ) {
              throw new DomainHttpException(
                HttpStatus.BAD_REQUEST,
                ERROR_CODES.VALIDATION_ERROR,
                '同住人 sourceIndex 无效或越界',
              );
            }
            if (seenSourceIndices.has(c.sourceIndex)) {
              throw new DomainHttpException(
                HttpStatus.BAD_REQUEST,
                ERROR_CODES.VALIDATION_ERROR,
                '同住人 sourceIndex 不能重复',
              );
            }
            seenSourceIndices.add(c.sourceIndex);
            prev = prevCohabitants[c.sourceIndex] ?? null;
          }

          const name =
            typeof c.name === 'string' && c.name.trim()
              ? c.name.trim()
              : typeof prev?.name === 'string' && prev.name.trim()
                ? prev.name.trim()
                : '';
          if (!name) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '同住人姓名不能为空',
            );
          }
          assertNoMaskedValue(c.name, '同住人姓名');

          let phoneMasked: string | null;
          if (
            c.clearPhone === true ||
            c.phone === null ||
            (typeof c.phone === 'string' && c.phone.trim() === '')
          ) {
            phoneMasked = null;
          } else if (typeof c.phone === 'string') {
            const trimmedPhone = c.phone.trim();
            if (isContactDisplayPlaceholder(c.phone)) {
              if (prev && typeof prev.phoneMasked === 'string' && trimmedPhone === prev.phoneMasked) {
                phoneMasked = prev.phoneMasked;
              } else {
                throw new DomainHttpException(
                  HttpStatus.BAD_REQUEST,
                  ERROR_CODES.VALIDATION_ERROR,
                  '同住人手机号不能包含脱敏掩码字符',
                );
              }
            } else {
              phoneMasked = maskPhone(trimmedPhone);
            }
          } else if (c.phone === undefined) {
            phoneMasked = prev && typeof prev.phoneMasked === 'string' ? prev.phoneMasked : null;
          } else {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '同住人手机号格式无效',
            );
          }

          let idNumberMasked: string | null;
          if (
            c.clearIdNumber === true ||
            c.idNumber === null ||
            (typeof c.idNumber === 'string' && c.idNumber.trim() === '')
          ) {
            idNumberMasked = null;
          } else if (typeof c.idNumber === 'string') {
            const trimmedId = c.idNumber.trim();
            if (isContactDisplayPlaceholder(c.idNumber)) {
              if (prev && typeof prev.idNumberMasked === 'string' && trimmedId === prev.idNumberMasked) {
                idNumberMasked = prev.idNumberMasked;
              } else {
                throw new DomainHttpException(
                  HttpStatus.BAD_REQUEST,
                  ERROR_CODES.VALIDATION_ERROR,
                  '同住人证件号不能包含脱敏掩码字符',
                );
              }
            } else {
              idNumberMasked = maskIdCard(trimmedId);
            }
          } else if (c.idNumber === undefined) {
            idNumberMasked = prev && typeof prev.idNumberMasked === 'string' ? prev.idNumberMasked : null;
          } else {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '同住人证件号格式无效',
            );
          }

          const idType =
            typeof c.idType === 'string' && c.idType.trim()
              ? c.idType.trim()
              : prev && typeof prev.idType === 'string' && prev.idType.trim()
                ? prev.idType
                : 'ID_CARD';

          const nextCheckTime = normalizeCohabitantDate(
            c.checkTime,
            prev?.checkTime,
            '入住日期(checkTime)',
          );
          const nextMoveTime = normalizeCohabitantDate(
            c.moveTime,
            prev?.moveTime,
            '搬离日期(moveTime)',
          );

          if (nextCheckTime && nextMoveTime && nextMoveTime < nextCheckTime) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '同住人搬离日期不能早于入住日期',
            );
          }

          return {
            name,
            phoneMasked,
            idType,
            idNumberMasked,
            checkTime: nextCheckTime,
            moveTime: nextMoveTime,
          };
        });
      }

      const normalizedSalesmanId =
        rawInput.salesmanMemberId !== undefined
          ? typeof rawInput.salesmanMemberId === 'string' && rawInput.salesmanMemberId.trim()
            ? rawInput.salesmanMemberId.trim()
            : null
          : undefined;
      const normalizedHelperId =
        rawInput.helperMemberId !== undefined
          ? typeof rawInput.helperMemberId === 'string' && rawInput.helperMemberId.trim()
            ? rawInput.helperMemberId.trim()
            : null
          : undefined;
      const normalizedHousekeeperId =
        rawInput.housekeeperMemberId !== undefined
          ? typeof rawInput.housekeeperMemberId === 'string' && rawInput.housekeeperMemberId.trim()
            ? rawInput.housekeeperMemberId.trim()
            : null
          : undefined;

      const updated = await tx.contractTreaty.update({
        where: { id: existing.id },
        data: {
          version: { increment: 1 },
          ...(typeof nextName === 'string' && nextName.trim()
            ? { counterpartyNameSnapshot: nextName.trim() }
            : enterpriseCompanyName
              ? { counterpartyNameSnapshot: enterpriseCompanyName }
              : {}),
          ...(enterpriseLegalPersonName !== undefined ? { legalPersonName: enterpriseLegalPersonName } : {}),
          ...(enterpriseLegalPersonIdType !== undefined ? { legalPersonIdType: enterpriseLegalPersonIdType } : {}),
          ...(enterpriseLegalPersonIdCard !== undefined
            ? {
                legalPersonIdEncrypted: enterpriseLegalPersonIdCard ? encryptPii(enterpriseLegalPersonIdCard) : null,
                legalPersonIdMasked: enterpriseLegalPersonIdCard ? maskIdCard(enterpriseLegalPersonIdCard) : null,
              }
            : {}),
          ...(enterpriseOperatorName !== undefined ? { operatorName: enterpriseOperatorName } : {}),
          ...(enterpriseOperatorIdType !== undefined ? { operatorIdType: enterpriseOperatorIdType } : {}),
          ...(enterpriseOperatorIdCard !== undefined
            ? {
                operatorIdEncrypted: enterpriseOperatorIdCard ? encryptPii(enterpriseOperatorIdCard) : null,
                operatorIdMasked: enterpriseOperatorIdCard ? maskIdCard(enterpriseOperatorIdCard) : null,
              }
            : {}),
          ...(typeof nextPhone === 'string' && nextPhone.trim()
            ? {
                counterpartyPhoneEncrypted: encryptPii(nextPhone.trim()),
                counterpartyPhoneHash: hmacBlindIndex(nextPhone.trim()),
                counterpartyPhoneMasked: maskPhone(nextPhone.trim()),
              }
            : {}),
          ...(nextIdCard !== undefined
            ? {
                counterpartyIdEncrypted:
                  typeof nextIdCard === 'string' && nextIdCard.trim() ? encryptPii(nextIdCard.trim()) : null,
                counterpartyIdHash:
                  typeof nextIdCard === 'string' && nextIdCard.trim() ? hmacBlindIndex(nextIdCard.trim()) : null,
              }
            : {}),
          ...(rawInput.otherPhone !== undefined
            ? {
                otherPhoneEncrypted:
                  typeof rawInput.otherPhone === 'string' && rawInput.otherPhone.trim()
                    ? encryptPii(rawInput.otherPhone.trim())
                    : null,
                otherPhoneMasked:
                  typeof rawInput.otherPhone === 'string' && rawInput.otherPhone.trim()
                    ? maskPhone(rawInput.otherPhone.trim())
                    : null,
              }
            : {}),
          ...(rawInput.idAddress !== undefined
            ? { idAddress: rawInput.idAddress ? String(rawInput.idAddress).trim() : null }
            : {}),
          ...(typeof nextStartStr === 'string'
            ? {
                contractStart: new Date(`${nextStartStr}T00:00:00Z`),
                leaseStart: new Date(`${nextStartStr}T00:00:00Z`),
              }
            : {}),
          ...(typeof effectiveNextEnd === 'string'
            ? {
                contractEnd: new Date(`${effectiveNextEnd}T00:00:00Z`),
                leaseEnd: new Date(`${effectiveNextEnd}T00:00:00Z`),
              }
            : {}),
          ...(nextRentPrice !== undefined && nextRentPrice !== null
            ? { rentPrice: assertNonNegativeMoney(nextRentPrice, 'rentPrice') }
            : {}),
          ...(typeof nextPriceUnit === 'string' ? { priceUnit: nextPriceUnit } : {}),
          ...(rawInput.depositMoney !== undefined && rawInput.depositMoney !== null
            ? { depositMoney: assertNonNegativeMoney(rawInput.depositMoney, 'depositMoney') }
            : {}),
          ...(normalizedSalesmanId !== undefined ? { salesmanMemberId: normalizedSalesmanId } : {}),
          ...(normalizedHelperId !== undefined ? { helperMemberId: normalizedHelperId } : {}),
          ...(normalizedHousekeeperId !== undefined ? { housekeeperMemberId: normalizedHousekeeperId } : {}),
          ...(rawInput.channelDicId !== undefined
            ? { channelDicId: (rawInput.channelDicId as string | null) ?? null }
            : {}),
          ...(resolvedUseType !== undefined ? { useType: resolvedUseType } : {}),
          ...(rawInput.internalRemark !== undefined
            ? { internalRemark: rawInput.internalRemark ? String(rawInput.internalRemark) : null }
            : {}),
          ...(Array.isArray(rawInput.otherInfo)
            ? { otherInfoData: rawInput.otherInfo as Prisma.InputJsonValue }
            : {}),
          ...(Array.isArray(rawInput.attachmentUrls)
            ? { attachmentUrls: rawInput.attachmentUrls as Prisma.InputJsonValue }
            : {}),
          ...(refundBank
            ? {
                payeeName: refundBank.transferAccounts ?? existing.payeeName,
                payeeBankName: refundBank.transferBank ?? existing.payeeBankName,
                ...(acctNo
                  ? {
                      payeeBankAccountEncrypted: encryptPii(acctNo),
                      payeeBankAccountMasked: maskBankAccount(acctNo),
                    }
                  : {}),
              }
            : {}),
          contractExtrasJson: nextExtras as Prisma.InputJsonValue,
        },
      });

      if (
        existing.rentType === 'TENANT_RECEIVABLE' &&
        existing.roomId &&
        (rawInput.salesmanMemberId !== undefined || rawInput.helperMemberId !== undefined)
      ) {
        await tx.room.updateMany({
          where: { id: existing.roomId, activeContractId: existing.id },
          data: {
            ...(rawInput.salesmanMemberId !== undefined
              ? { salesmanMemberId: updated.salesmanMemberId ?? null }
              : {}),
            ...(rawInput.helperMemberId !== undefined
              ? { helperMemberId: updated.helperMemberId ?? null }
              : {}),
            version: { increment: 1 },
          },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'ContractTreaty',
        entityId: existing.id,
        actionCode: mode === 'PERFECT' ? 'CONTRACT_TENANT_PERFECTED' : 'CONTRACT_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: { mode, version: existing.version + 1 },
      });
    });

    return this.getContractDetail(tenant, contractId);
  }

  private async autoProvisionRoomIotOnSign(
    tx: Prisma.TransactionClient,
    companyId: string,
    contract: { id: string; roomId: string | null; counterpartyNameSnapshot: string; contractStart: Date; contractEnd: Date },
  ) {
    if (!contract.roomId) return;
    const locks = await tx.smartDevice.findMany({
      where: { roomId: contract.roomId, deviceType: 'SMART_LOCK', autoAuthorizeFlag: true },
    });
    for (const lock of locks) {
      const code = String(Math.floor(100000 + Math.random() * 899999));
      const pwd = await tx.lockPasswordAuth.create({
        data: {
          companyId,
          deviceId: lock.id,
          outPasswordId: `AUTO-${randomUUID().slice(0, 6).toUpperCase()}`,
          holderName: contract.counterpartyNameSnapshot,
          authMode: 1,
          passwordType: 1,
          credentialEncrypted: encryptPii(code),
          status: 'ACTIVE',
          autoFrozen: false,
          contractId: contract.id,
          validStartAt: contract.contractStart,
          validEndAt: contract.contractEnd,
        },
      });
      await appendOutboxEvent(tx, companyId, 'LockPasswordAuth', pwd.id, 'iot.lock_password_auto_issued', {
        deviceId: lock.id,
        roomId: contract.roomId,
        contractId: contract.id,
      });
    }

    const elecRule = await tx.utilityRuleConfig.findFirst({
      where: {
        utilityType: 'ELECTRICITY_METER',
        OR: [{ scopeType: 'ROOM', scopeId: contract.roomId }, { scopeType: 'COMPANY', scopeId: companyId }],
      },
      orderBy: { scopeType: 'desc' },
    });
    if (elecRule?.leaseStartClear) {
      await tx.smartDevice.updateMany({
        where: { roomId: contract.roomId, deviceType: 'ELECTRICITY_METER' },
        data: { unpaidQuantity: '0.0000' },
      });
      await appendOutboxEvent(tx, companyId, 'Room', contract.roomId, 'iot.meter_lease_start_cleared', {
        contractId: contract.id,
        roomId: contract.roomId,
      });
    }
  }

  async signContract(
    tenant: TenantContext,
    contractId: string,
    input: { signMode: 'ELECTRONIC_CA' | 'PAPER_UPLOAD'; caChannelId?: string | null; paperFileUrls: string[] },
  ) {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const c = await tx.contractTreaty.findFirst({ where: { id: contractId, deletedAt: null } });
      if (!c) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractWriteInScope(tx, tenant, c.id);
      if (!contractAllowedActions(c, new Date()).sign) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          `Contract must be TO_BE_SIGNED to sign (current: ${c.contractStatus})`,
        );
      }

      if (input.signMode === 'ELECTRONIC_CA') {
        const ledger = await tx.tenantQuotaLedger.findUnique({
          where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ELECTRONIC_CONTRACT' } },
        });
        if (ledger && ledger.usedAmount + ledger.reservedAmount + 1 > ledger.totalPurchased) {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.QUOTA_EXCEEDED, 'ELECTRONIC_CONTRACT quota exceeded');
        }
        if (ledger) {
          await tx.tenantQuotaLedger.update({
            where: { id: ledger.id },
            data: { usedAmount: { increment: 1 }, version: { increment: 1 } },
          });
        }
      }

      const gates = await loadContractAuditGates(tx, tenant.companyId);
      const afterSign = contractAfterSigning(c.rentType, gates);
      const requireAfterAudit = afterSign.afterAuditStatus === 'PENDING';

      const signed = await tx.contractTreaty.update({
        where: { id: c.id, version: c.version },
        data: {
          signStatus: 'SIGNED',
          signedAt: new Date(),
          caChannelId: input.caChannelId ?? c.caChannelId,
          paperFilesJson: input.paperFileUrls,
          ...afterSign,
          version: { increment: 1 },
        },
      });

      if (c.rentType === 'TENANT_RECEIVABLE' && c.roomId) {
        await tx.room.update({
          where: { id: c.roomId, ...(c.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION ? { OR: [{ activeContractId: c.id }, { activeContractId: null }] } : {}) },
          data: {
            leaseState: 'LEASED',
            activeContractId: c.id,
            vacantDays: 0,
            ...(c.salesmanMemberId ? { salesmanMemberId: c.salesmanMemberId } : {}),
            helperMemberId: c.helperMemberId ?? null,
            version: { increment: 1 },
          },
        });
        await this.autoProvisionRoomIotOnSign(tx, tenant.companyId, c);
      }

      await initializeFilingForSignedTenantContract(tx, signed);
      await enqueueContractSignAudit(tx, tenant, signed);

      await appendOutboxEvent(tx, tenant.companyId, 'ContractTreaty', c.id, 'contract.signed', {
        signMode: input.signMode,
        roomId: c.roomId,
        requireAfterAudit,
      });
    });

    return this.getContractDetail(tenant, contractId);
  }

  private assertCanManageHousingFiling(isSuperManager: boolean) {
    if (!isSuperManager) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '仅企业管理员可管理住建备案开关');
    }
  }

  async getHousingFilingSetting(tenant: TenantContext): Promise<HousingFilingSetting> {
    this.assertCanManageHousingFiling(tenant.isSuperManager);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      return { enabled: await isHousingFilingEnabled(tx, tenant.companyId) };
    });
  }

  async setHousingFilingSetting(tenant: TenantContext, { enabled }: HousingFilingSetting): Promise<HousingFilingSetting> {
    this.assertCanManageHousingFiling(tenant.isSuperManager);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const position = await this.lockFilingPrincipal(tx, tenant);
      this.assertCanManageHousingFiling(position.isSuperManager);
      const key = { companyId: tenant.companyId, flagKey: HOUSING_FILING_FLAG_KEY };
      const value = { flagValue: enabled ? 'ON' : 'OFF', valueType: 'BOOLEAN' };
      const flag = await tx.companyFeatureFlag.upsert({
        where: { companyId_flagKey: key }, create: { ...key, ...value }, update: value, select: { id: true },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId, entityType: 'CompanyFeatureFlag', entityId: flag.id,
        actionCode: 'HOUSING_FILING_SETTING_CHANGED', actorMemberId: tenant.memberId, requestId: tenant.requestId,
        afterState: { enabled },
      });
      return { enabled };
    });
  }

  /** 沿续约链向前遍历的上限（防环与超长链）。待与全房通核对是否有正式上限。 */
  /**
   * 住建备案只读窄接口。读范围复用合同详情口径；开关关闭时只回门禁结果，不回备案数据。
   */
  async getContractHousingFiling(
    tenant: TenantContext,
    contractId: string,
    query: HousingFilingQuery,
  ): Promise<HousingFilingView> {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const contract = await this.loadFilingContract(tx, tenant, contractId);
      if (!(await isHousingFilingEnabled(tx, tenant.companyId))) {
        return { enabled: false, filing: null, canModify: false, allowedActions: [], events: [], hasMore: false, nextCursor: null };
      }
      const key = { companyId: tenant.companyId, contractId };
      const filing = await tx.contractHousingFiling.findUnique({
        where: { companyId_contractId: key },
        select: {
          status: true, version: true, acceptedOn: true, finalReviewedOn: true, filedAt: true,
          finalReviewResult: true, finalReviewReason: true,
        },
      });
      if (!filing) {
        return { enabled: true, filing: null, canModify: false, allowedActions: [], events: [], hasMore: false, nextCursor: null };
      }
      const actions = allowedFilingActions(filing);
      const canModify = actions.length > 0 && hasFilingWriteCodes(tenant) &&
        await isContractOperationalInScope(tx, tenant, contractId) &&
        Boolean(await this.selectFilingRoomBasis(tx, tenant, contract));
      const rows = await tx.contractHousingFilingEvent.findMany({
        where: key,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: query.pageSize + 1,
        ...(query.cursor ? { cursor: { id: query.cursor, ...key }, skip: 1 } : {}),
        select: {
          id: true, fromStatus: true, toStatus: true, finalReviewResult: true, note: true,
          acceptedOn: true, finalReviewedOn: true, occurredAt: true,
          operator: { select: { displayName: true } },
        },
      });
      const page = rows.slice(0, query.pageSize);
      return {
        enabled: true,
        filing: {
          status: filing.status,
          version: filing.version,
          acceptedOn: dayText(filing.acceptedOn),
          finalReviewedOn: dayText(filing.finalReviewedOn),
          filedAt: filing.filedAt ? filing.filedAt.toISOString() : null,
          finalReviewResult: filing.finalReviewResult,
          finalReviewReason: filing.finalReviewReason,
        },
        canModify,
        allowedActions: canModify ? actions : [],
        events: page.map((row) => ({
          id: row.id,
          fromStatus: row.fromStatus,
          toStatus: row.toStatus,
          finalReviewResult: row.finalReviewResult,
          note: row.note,
          acceptedOn: dayText(row.acceptedOn) ?? '',
          finalReviewedOn: dayText(row.finalReviewedOn),
          occurredAt: row.occurredAt.toISOString(),
          operatorDisplayName: row.operator?.displayName ?? null,
          operatorRemoved: !row.operator,
        })),
        hasMore: rows.length > query.pageSize,
        nextCursor: rows.length > query.pageSize ? (page[page.length - 1]?.id ?? null) : null,
      };
    });
  }

  /**
   * 住建备案写入口。唯一写通道仍是第一段事务核心 `commitHousingFiling`；
   * 本方法只做窄载荷到命令的转换，并把「同事务最终门禁」作为授权适配器传入。
   */
  async patchContractHousingFiling(
    tenant: TenantContext,
    contractId: string,
    body: HousingFilingPatch,
  ): Promise<{ status: string; version: number }> {
    const command: HousingFilingCommand =
      body.action === 'MARK_ENTERED' || body.action === 'RESUBMIT_MATERIALS'
        ? { action: body.action, expectedVersion: body.expectedVersion, acceptedOn: body.acceptedOn }
        : body.action === 'MARK_FILED'
          ? { action: body.action, expectedVersion: body.expectedVersion, finalReviewedOn: body.finalReviewedOn }
          : body.action === 'REJECT_FINAL_REVIEW'
            ? { action: body.action, expectedVersion: body.expectedVersion, finalReviewedOn: body.finalReviewedOn, reason: body.reason }
            : { action: body.action, expectedVersion: body.expectedVersion };
    const projection = await commitHousingFiling(this.prisma, {
      companyId: tenant.companyId,
      contractId,
      operatorUserId: tenant.userId,
      command,
      authorization: this.housingFilingAuthorization(tenant),
    });
    return { status: projection.status, version: projection.version };
  }

  /** 读范围与窄接口共用：他企、软删、房东合同与超范围一律统一 404。 */
  private async loadFilingContract(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    contractId: string,
  ) {
    const contract = await tx.contractTreaty.findFirst({
      where: { id: contractId, companyId: tenant.companyId, deletedAt: null },
      select: {
        id: true, rentType: true, storeId: true, roomId: true, housingId: true,
        housing: { select: { deletedAt: true, storeId: true, groupId: true } },
      },
    });
    if (!contract || contract.rentType !== 'TENANT_RECEIVABLE') throw filingNotFound();
    await this.assertContractInScope(tx, tenant, contract);
    return contract;
  }

  private async reloadFilingIdentity(tx: Prisma.TransactionClient, tenant: TenantContext): Promise<TenantContext> {
    const payload: AccessJwtPayload = {
      sub: tenant.userId, cid: tenant.companyId, mid: tenant.memberId, sid: tenant.sessionId,
    };
    const session = await loadActiveTenantSession(tx, payload);
    if (!session) throw filingNotFound();
    const current = await loadTenantContext(tx, payload, session, tenant.requestId);
    if (!current) throw filingNotFound();
    if (!hasFilingWriteCodes(current)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '缺少住建备案所需合同查看或编辑权限');
    }
    if (current.positionId !== tenant.positionId || !sameFilingWorkSelection(tenant, current)) throw filingNotFound();
    return current;
  }

  private async lockFilingPrincipal(tx: Prisma.TransactionClient, tenant: TenantContext) {
    const [account] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.user_accounts WHERE id = ${tenant.userId}::uuid AND status = 'ACTIVE' FOR SHARE`;
    if (!account) throw filingNotFound();
    const [session] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.refresh_sessions WHERE id = ${tenant.sessionId}::uuid AND user_id = ${tenant.userId}::uuid
        AND current_company_id = ${tenant.companyId}::uuid AND revoked_at IS NULL AND expires_at > NOW() FOR SHARE`;
    if (!session) throw filingNotFound();
    const [member] = await tx.$queryRaw<{ positionId: string }[]>`
      SELECT position_id AS "positionId" FROM public.company_members
      WHERE company_id = ${tenant.companyId}::uuid AND id = ${tenant.memberId}::uuid AND user_id = ${tenant.userId}::uuid
        AND is_disabled = false AND employment_status IN ('PROBATION', 'ACTIVE') FOR SHARE`;
    if (!member) throw filingNotFound();
    const [position] = await tx.$queryRaw<{ id: string; isSuperManager: boolean }[]>`
      SELECT id, is_super_manager AS "isSuperManager" FROM public.position_roles WHERE company_id = ${tenant.companyId}::uuid
        AND id = ${member.positionId}::uuid AND deleted_at IS NULL FOR SHARE`;
    if (!position) throw filingNotFound();
    return position;
  }

  private async lockFilingIdentity(tx: Prisma.TransactionClient, tenant: TenantContext): Promise<void> {
    const position = await this.lockFilingPrincipal(tx, tenant);
    await tx.$queryRaw`
      SELECT id FROM public.position_permissions WHERE company_id = ${tenant.companyId}::uuid
        AND position_id = ${position.id}::uuid AND auth_code IN (${Prisma.join(FILING_WRITE_CODES)}) ORDER BY id FOR SHARE`;
    // 岗位设置在同一事务先更新岗位，再替换授权码、upsert 范围策略；缺策略由已持岗位锁保护。
    await tx.$queryRaw`
      SELECT id FROM public.visible_range_policies WHERE company_id = ${tenant.companyId}::uuid
        AND position_id = ${position.id}::uuid FOR SHARE`;
    const [flag] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.company_feature_flags WHERE company_id = ${tenant.companyId}::uuid
        AND flag_key = ${HOUSING_FILING_FLAG_KEY} FOR SHARE`;
    if (!flag || !(await isHousingFilingEnabled(tx, tenant.companyId))) throw filingNotFound();
  }

  private housingFilingAuthorization(tenant: TenantContext): FilingAuthorization {
    let dependencies: {
      housingId: string; housingStoreId: string; contractRoomId: string | null; contractStoreId: string;
      room: FilingRoomBasis;
    } | undefined;
    return {
      lockDependencies: async (tx, target) => {
        await this.lockFilingIdentity(tx, tenant);
        const current = await this.reloadFilingIdentity(tx, tenant);
        const contract = await this.loadFilingContract(tx, current, target.contractId);
        const room = await this.selectFilingRoomBasis(tx, current, contract);
        if (!room) throw filingNotFound();

        // 仅锁本次身份、工作选择和目标资源涉及的门店/组；转店共享资源锁序为房源→房间→合同。
        const storeIds = new Set([current.storeId, contract.storeId, contract.housing.storeId]);
        const selectedStore = current.workContextOptions?.context.currentWorkStoreId;
        if (selectedStore) storeIds.add(selectedStore);
        if (room.kind === 'room') storeIds.add(room.storeId);
        const stores = [...storeIds].map((id) => Prisma.sql`${id}::uuid`);
        const lockedStores = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM public.store_fronts WHERE company_id = ${target.companyId}::uuid
            AND id IN (${Prisma.join(stores)}) AND deleted_at IS NULL ORDER BY id FOR SHARE`;
        if (lockedStores.length !== stores.length) throw filingNotFound();
        const groupIds = new Set([
          current.groupId, contract.housing.groupId, room.kind === 'room' ? room.groupId : null,
          ...current.visibleRangePolicy.canSeeStoreGroupIds, ...current.visibleRangePolicy.otherStoreGroupIds,
        ].filter((id) => uuidSchema.safeParse(id).success));
        if (groupIds.size > 0) {
          const groups = [...groupIds].map((id) => Prisma.sql`${id}::uuid`);
          await tx.$queryRaw`
            SELECT id FROM public.store_groups WHERE company_id = ${target.companyId}::uuid
              AND store_id IN (${Prisma.join(stores)}) AND id IN (${Prisma.join(groups)}) ORDER BY id FOR SHARE`;
        }
        const [housing] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM public.housings WHERE company_id = ${target.companyId}::uuid AND id = ${contract.housingId}::uuid
            AND store_id = ${contract.housing.storeId}::uuid AND group_id IS NOT DISTINCT FROM ${contract.housing.groupId}::uuid FOR SHARE`;
        if (!housing) throw filingNotFound();
        if (room.kind === 'room') {
          const [locked] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM public.rooms WHERE company_id = ${target.companyId}::uuid AND id = ${room.id}::uuid
              AND store_id = ${room.storeId}::uuid AND housing_id = ${housing.id}::uuid
              AND group_id IS NOT DISTINCT FROM ${room.groupId}::uuid AND deleted_at IS NULL FOR SHARE`;
          if (!locked) throw filingNotFound();
        }
        dependencies = {
          housingId: housing.id, housingStoreId: contract.housing.storeId,
          contractRoomId: contract.roomId, contractStoreId: contract.storeId, room,
        };
      },
      revalidate: async (tx, target) => {
        if (!dependencies || !(await isHousingFilingEnabled(tx, target.companyId))) return false;
        const current = await this.reloadFilingIdentity(tx, tenant);
        const contract = await this.loadFilingContract(tx, current, target.contractId);
        if (contract.housingId !== dependencies.housingId || contract.housing.storeId !== dependencies.housingStoreId ||
            contract.roomId !== dependencies.contractRoomId || contract.storeId !== dependencies.contractStoreId) return false;
        const savedRoom = dependencies.room;
        const room = await this.selectFilingRoomBasis(tx, current, contract, savedRoom.kind === 'room' ? savedRoom.id : undefined);
        if (!room || room.kind !== savedRoom.kind) return false;
        if (savedRoom.kind === 'room' && (room.kind !== 'room' || room.storeId !== savedRoom.storeId || room.groupId !== savedRoom.groupId)) return false;
        return isContractOperationalInScope(tx, current, target.contractId);
      },
    };
  }

  /** GET 只给真实可写提示；PATCH 复验时只接受已锁的同一房间，不换房也不以零房放行。 */
  private async selectFilingRoomBasis(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    contract: { roomId: string | null; housingId: string },
    lockedRoomId?: string,
  ): Promise<FilingRoomBasis | null> {
    if (!contract.roomId && isUnrestrictedScope(tenant)) return { kind: 'company-range' };
    if (lockedRoomId && contract.roomId && lockedRoomId !== contract.roomId) return null;
    const roomId = lockedRoomId ?? contract.roomId;
    const room = await tx.room.findFirst({
      where: { AND: [workStoreWhere(tenant), contractRoomReadScope(tenant), {
        ...(roomId ? { id: roomId } : {}), companyId: tenant.companyId, housingId: contract.housingId, deletedAt: null,
      }] },
      select: { id: true, storeId: true, groupId: true },
      orderBy: { id: 'asc' },
    });
    return room ? { kind: 'room', ...room } : null;
  }

  static readonly RENEWAL_CHAIN_MAX_DEPTH = 50;

  private assertRenewMoneyNotMasked(input: { newRentPrice: string; newDepositMoney?: string }) {
    const reject = (label: string, value?: string) => {
      if (value === undefined) return;
      if (value === REDACTED_MONEY || value.includes('*')) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `${label} 为掩码，不能用于续约提交`,
        );
      }
    };
    reject('newRentPrice', input.newRentPrice);
    reject('newDepositMoney', input.newDepositMoney);
  }

  async getRenewalHint(tenant: TenantContext, contractId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const current = await tx.contractTreaty.findFirst({ where: { id: contractId, deletedAt: null } });
      if (!current) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractInScope(tx, tenant, current);
      const coreCtx = await loadContractCoreFieldContext(tx, tenant.companyId, tenant.positionId);
      const access = this.computeContractFieldAccess(current, tenant, coreCtx);
      const canSeeLeaseStart = access.canSeeLeaseStart;
      // 续约起始日属于办理续约所需信息：仅在「可读（上方范围校验已通过）且可写/运营范围内」且当前
      // 合同允许续约时下发。读范围外仍由 assertContractInScope 统一 404，不泄露合同存在性。
      const operationalInScope = await isContractOperationalInScope(tx, tenant, current.id);
      const renewalStartDate =
        operationalInScope && contractAllowedActions(current, new Date()).renew
          ? nextRenewContractStart(current.contractEnd).toISOString().slice(0, 10)
          : null;

      const chainIds: string[] = [];
      const seen = new Set<string>();
      let cursor: string | null = contractId;
      let depth = 0;
      while (cursor && depth < ContractService.RENEWAL_CHAIN_MAX_DEPTH) {
        if (seen.has(cursor)) break;
        seen.add(cursor);
        const chainRow: { id: string; renewedFromContractId: string | null } | null = await tx.contractTreaty.findFirst({
          where: { id: cursor, deletedAt: null },
          select: { id: true, renewedFromContractId: true },
        });
        if (!chainRow) break;
        chainIds.push(chainRow.id);
        cursor = chainRow.renewedFromContractId;
        depth += 1;
      }

      const earliest = await tx.contractTreaty.findMany({
        where: { id: { in: chainIds } },
        select: { contractStart: true },
        orderBy: { contractStart: 'asc' },
        take: 1,
      });
      const moveInDate =
        canSeeLeaseStart && earliest[0] ? earliest[0].contractStart.toISOString().slice(0, 10) : null;

      const bills = await tx.financeBill.findMany({
        where: {
          contractId: { in: chainIds },
          deletedAt: null,
          sourceType: 'CONTRACT_CYCLE',
          tradeDirection: 'RECEIVABLE',
          billStatus: 'SETTLED',
          billPeriodStart: { not: null },
        },
        select: {
          tradeDate: true,
          debtAmount: true,
          flowAllocations: { select: { flow: { select: { transactionAt: true } } } },
        },
      });

      let totalRentPayments = 0;
      let overdueCount = 0;
      let maxOverdueDays = 0;
      for (const bill of bills) {
        if (toDecimal(bill.debtAmount).greaterThan(0)) continue;
        totalRentPayments += 1;
        const due = bill.tradeDate;
        let settledAt: Date | null = null;
        for (const alloc of bill.flowAllocations) {
          const txAt = alloc.flow?.transactionAt;
          if (txAt && (!settledAt || txAt > settledAt)) settledAt = txAt;
        }
        if (!settledAt) continue;
        const dueDay = new Date(`${due.toISOString().slice(0, 10)}T00:00:00Z`).getTime();
        const settledDay = new Date(`${settledAt.toISOString().slice(0, 10)}T00:00:00Z`).getTime();
        if (settledDay > dueDay) {
          overdueCount += 1;
          const days = Math.round((settledDay - dueDay) / 86_400_000);
          if (days > maxOverdueDays) maxOverdueDays = days;
        }
      }

      return {
        creditRatingLabel: '-',
        creditReportConnected: false,
        moveInDate,
        totalRentPayments,
        overdueCount,
        maxOverdueDays,
        renewalStartDate,
      };
    });
  }

  async renewContract(
    tenant: TenantContext,
    contractId: string,
    input: {
      newContractEnd: string;
      newRentPrice: string;
      priceUnit?: PriceUnit;
      newDepositMoney?: string;
      paymentMethodCode?: string;
      freeRentDays?: number;
      version: number;
      internalRemark?: string;
      templateId?: string;
      contractType?: 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE';
      advanceDays?: number;
    },
  ) {
    this.assertRenewMoneyNotMasked(input);
    const renewedId = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const parent = await tx.contractTreaty.findFirst({ where: { id: contractId, deletedAt: null } });
      if (!parent) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Source contract not found');
      }
      await this.assertContractWriteInScope(tx, tenant, parent.id);
      if (!contractAllowedActions(parent, new Date()).renew) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '合同当前状态或审核进度不允许办理续租',
        );
      }
      if (parent.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Contract version mismatch');
      }

      await assertNoActiveExchange(tx, parent);
      const nextStart = nextRenewContractStart(parent.contractEnd);
      const nextEnd = new Date(`${input.newContractEnd}T00:00:00Z`);
      if (nextEnd < nextStart) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, 'newContractEnd must follow existing contractEnd');
      }

      const nextStartStr = nextStart.toISOString().slice(0, 10);
      const priceUnit = parent.rentType === 'TENANT_RECEIVABLE'
        ? input.priceUnit ?? PriceUnitSchema.parse(parent.priceUnit)
        : 'PER_MONTH';
      const room = priceUnit === 'PER_SQM_MONTH' && parent.roomId
        ? await tx.room.findUnique({ where: { id: parent.roomId }, select: { insideAreaSqm: true } })
        : null;
      assertRoomAreaForUnitPrice(priceUnit, room?.insideAreaSqm);
      const paymentMethod = input.paymentMethodCode || parent.paymentMethodCode || 'monthly';
      const newDeposit = input.newDepositMoney ?? toMoneyStr(parent.depositMoney);
      const depositDiff = toDecimal(newDeposit).minus(parent.depositMoney);
      const extraDepositToBill = depositDiff.gt(0) ? toMoneyStr(depositDiff) : '0.00';

      const gates = await loadContractAuditGates(tx, tenant.companyId);
      const renewalState = automaticallySignedContract(parent.rentType, gates, new Date());
      const requireBeforeAudit = renewalState.beforeAuditStatus === 'PENDING';

      await tx.contractTreaty.update({
        where: { id: parent.id, version: parent.version },
        data: { isRenewed: true, contractStatus: 'SETTLED_CLOSED', version: { increment: 1 } },
      });

      const renewalNo = `${parent.contractNo}-R${randomUUID().slice(0, 3).toUpperCase()}`;
      const renewed = await tx.contractTreaty.create({
        data: {
          lifecycleVersion: NEW_CONTRACT_LIFECYCLE_VERSION,
          companyId: tenant.companyId,
          contractNo: renewalNo,
          rentType: parent.rentType,
          businessType: parent.businessType,
          contractType: input.contractType ?? parent.contractType,
          contractNature: 'RENEWAL',
          contractCategory: null,
          contractKind: null,
          storeId: parent.storeId,
          housingId: parent.housingId,
          roomId: parent.roomId,
          ...renewalState,
          propertyAddressSnapshot: parent.propertyAddressSnapshot,
          houseCodeSnapshot: parent.houseCodeSnapshot,
          roomNumberSnapshot: parent.roomNumberSnapshot,
          counterpartyNameSnapshot: parent.counterpartyNameSnapshot,
          counterpartyPhoneEncrypted: parent.counterpartyPhoneEncrypted,
          counterpartyPhoneHash: parent.counterpartyPhoneHash,
          counterpartyPhoneMasked: parent.counterpartyPhoneMasked,
          contractStart: nextStart,
          contractEnd: nextEnd,
          rentPrice: input.newRentPrice,
          priceUnit,
          depositMoney: newDeposit,
          paymentMethodCode: paymentMethod,
          freeRentDays: input.freeRentDays ?? 0,
          renewedFromContractId: parent.id,
          salesmanMemberId: tenant.memberId,
          housekeeperMemberId: tenant.memberId,
          ...(input.templateId !== undefined ? { templateId: input.templateId } : {}),
          ...(input.internalRemark !== undefined ? { internalRemark: input.internalRemark } : {}),
          advanceDays: input.advanceDays,
        },
      });

      let stages: RentStagePreview[];
      let depositBill: QftDepositBill | null = null;
      if (parent.rentType === 'TENANT_RECEIVABLE') {
        // 续约：新合同分期按全房通引擎（第 1 期应收日=新起日、月末链式）。
        // 押金处理全房通「待采集」：金额仍按现有续约补差口径，>0 时改为独立押金单（推断，待核）。
        const renewalExtras = (parent.contractExtrasJson ?? {}) as Record<string, unknown>;
        const escalationValues = Array.isArray(renewalExtras.escalationValues)
          ? (renewalExtras.escalationValues as unknown[]).filter((v): v is number => typeof v === 'number')
          : undefined;
        const renewalPreview = previewTenantReceivableBillsQft({
          leaseStarttime: nextStartStr,
          leaseEndtime: input.newContractEnd,
          leasePrice: input.newRentPrice,
          priceUnit,
          insideAreaSqm: room?.insideAreaSqm,
          depositMoney: extraDepositToBill,
          paymentMethod: paymentMethodCodeToNumber(paymentMethod),
          beforePostpone:
            parent.advanceType === 'POSTPONE'
              ? 'POSTPONE'
              : parent.advanceType === 'FIXED'
                ? 'FIXED'
                : 'ADVANCE',
          advanceDay: input.advanceDays ?? parent.advanceDays ?? 5,
          fixedDay: parent.fixedDay ?? null,
          giveDays: input.freeRentDays ?? 0,
          addType: (parent.escalationType ?? 0) as 0 | 1 | 2 | 3,
          escalationValues,
          irregularIncreaseList: Array.isArray(parent.escalationConfig)
            ? undefined
            : ((parent.escalationConfig as Record<string, unknown> | null)?.irregularIncreaseList as
                | TenantBillPreviewInput['irregularIncreaseList']
                | undefined),
        });
        stages = renewalPreview.stages.map(tenantRentStageForBilling);
        depositBill = renewalPreview.depositBill;
      } else {
        stages = buildLandlordStagesQft({
          contractStart: nextStartStr,
          contractEnd: input.newContractEnd,
          rentPrice: input.newRentPrice,
          paymentMethodCode: paymentMethod,
          freeRentDays: input.freeRentDays ?? 0,
          annualEscalationPct: 0,
          beforePostpone:
            parent.advanceType === 'POSTPONE'
              ? 'POSTPONE'
              : parent.advanceType === 'FIXED'
                ? 'FIXED'
                : 'ADVANCE',
          advanceDay: input.advanceDays ?? parent.advanceDays ?? 5,
          fixedDay: parent.fixedDay ?? null,
        });
        if (toDecimal(extraDepositToBill).greaterThan(0)) {
          depositBill = {
            name: '缴纳押金',
            startDate: nextStartStr,
            endDate: input.newContractEnd,
            dueDate: nextStartStr,
            amount: extraDepositToBill,
          };
        }
      }
      for (const s of stages) {
        await tx.contractRentStage.create({
          data: {
            companyId: tenant.companyId,
            contractId: renewed.id,
            payCount: s.payCount,
            startDate: new Date(`${s.startDate}T00:00:00Z`),
            endDate: new Date(`${s.endDate}T00:00:00Z`),
            dueDate: new Date(`${s.dueDate}T00:00:00Z`),
            freeRentDays: s.freeRentDays,
            stageAmount: s.stageAmount,
          },
        });
      }

      await this.generateScheduleBillsInTx(tx, {
        companyId: tenant.companyId,
        actorMemberId: tenant.memberId,
        contractId: renewed.id,
        rentType: renewed.rentType,
        storeId: renewed.storeId,
        housingId: renewed.housingId,
        roomId: renewed.roomId,
        houseCodeSnapshot: renewed.houseCodeSnapshot,
        addressSnapshot: `${renewed.propertyAddressSnapshot}${renewed.roomNumberSnapshot ? `-${renewed.roomNumberSnapshot}` : ''}`,
        counterpartyName: renewed.counterpartyNameSnapshot,
        stages,
        // 续约押金补差已单列（推断，待核），不再并入第 1 期。
        depositAmount: '0.00',
        depositBill,
      });

      if (parent.roomId && parent.rentType === 'TENANT_RECEIVABLE') {
        await tx.room.update({
          where: { id: parent.roomId, OR: [{ activeContractId: parent.id }, { activeContractId: null }] },
          data: {
            activeContractId: renewed.id,
            leaseState: !requireBeforeAudit || parent.signStatus === 'SIGNED' ? 'LEASED' : 'RESERVED',
            treatRenewal: false,
            ...(parent.contractStatus === 'CHECKING_OUT' ? { treatCheckOut: false } : {}),
            version: { increment: 1 },
          },
        });
        // Extend & rebind existing active lock password to renewed contract
        await tx.lockPasswordAuth.updateMany({
          where: { contractId: parent.id, status: 'ACTIVE' },
          data: { contractId: renewed.id, validEndAt: nextEnd },
        });
      }

      await initializeFilingForSignedTenantContract(tx, renewed);
      await enqueueContractSignAudit(tx, tenant, renewed);

      await appendOutboxEvent(tx, tenant.companyId, 'ContractTreaty', renewed.id, 'contract.renewed', {
        parentContractId: parent.id,
        roomId: parent.roomId,
        stageBillCount: stages.length,
      });

      return renewed.id;
    });

    return this.getContractDetail(tenant, renewedId);
  }

  async extendContract(
    tenant: TenantContext,
    contractId: string,
    input: { newContractEnd: string; extendRentPrice: string; remark?: string; version: number },
  ) {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const c = await tx.contractTreaty.findFirst({
        where: { id: contractId, deletedAt: null },
        include: { rentStages: { orderBy: { payCount: 'desc' }, take: 1 } },
      });
      if (!c) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractWriteInScope(tx, tenant, c.id);
      if (c.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Contract version mismatch');
      }
      if (!contractAllowedActions(c, new Date()).extend) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '仅在租中且未冻结的合同支持延期',
        );
      }

      const nextStart = new Date(c.contractEnd.getTime() + 86_400_000);
      const nextEnd = new Date(`${input.newContractEnd}T00:00:00Z`);
      if (nextEnd <= c.contractEnd) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '延期截止日期必须晚于原合同截止日期');
      }

      const nextPayCount = (c.rentStages[0]?.payCount ?? 0) + 1;
      await tx.contractTreaty.update({
        where: { id: c.id, version: c.version },
        data: { contractEnd: nextEnd, version: { increment: 1 } },
      });
      await tx.contractRentStage.create({
        data: {
          companyId: tenant.companyId,
          contractId: c.id,
          payCount: nextPayCount,
          startDate: nextStart,
          endDate: nextEnd,
          dueDate: nextStart,
          freeRentDays: 0,
          stageAmount: input.extendRentPrice,
        },
      });

      await this.generateScheduleBillsInTx(tx, {
        companyId: tenant.companyId,
        actorMemberId: tenant.memberId,
        contractId: c.id,
        rentType: c.rentType,
        storeId: c.storeId,
        housingId: c.housingId,
        roomId: c.roomId,
        houseCodeSnapshot: c.houseCodeSnapshot,
        addressSnapshot: `${c.propertyAddressSnapshot}${c.roomNumberSnapshot ? `-${c.roomNumberSnapshot}` : ''}`,
        counterpartyName: c.counterpartyNameSnapshot,
        stages: [
          {
            payCount: nextPayCount,
            startDate: nextStart.toISOString().slice(0, 10),
            endDate: input.newContractEnd,
            dueDate: nextStart.toISOString().slice(0, 10),
            freeRentDays: 0,
            stageAmount: input.extendRentPrice,
          },
        ],
        depositAmount: '0.00',
      });

      if (c.roomId && c.rentType === 'TENANT_RECEIVABLE') {
        await tx.room.updateMany({
          where: { id: c.roomId, leaseState: 'EXPIRED' },
          data: { leaseState: 'LEASED', version: { increment: 1 } },
        });
        await tx.lockPasswordAuth.updateMany({
          where: { contractId: c.id, status: 'ACTIVE' },
          data: { validEndAt: nextEnd },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'ContractTreaty',
        entityId: c.id,
        actionCode: 'CONTRACT_EXTENDED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        deltaAmount: input.extendRentPrice,
        afterState: { newContractEnd: input.newContractEnd, remark: input.remark ?? null },
      });
    });

    return this.getContractDetail(tenant, contractId);
  }

  async terminateContract(tenant: TenantContext, contractId: string) {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const c = await tx.contractTreaty.findFirst({ where: { id: contractId, deletedAt: null } });
      if (!c) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractWriteInScope(tx, tenant, c.id);
      if (c.contractStatus === 'SETTLED_CLOSED' || c.contractStatus === 'TERMINATED') {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, 'Contract already closed or terminated');
      }

      await tx.contractTreaty.update({
        where: { id: c.id },
        data: { contractStatus: 'TERMINATED', version: { increment: 1 } },
      });
      await tx.financeBill.updateMany({
        where: { contractId: c.id, deletedAt: null, billStatus: 'PENDING' },
        data: { billStatus: 'CANCELLED', version: { increment: 1 } },
      });

      if (c.rentType === 'TENANT_RECEIVABLE' && c.roomId) {
        await tx.room.updateMany({
          where: { id: c.roomId, activeContractId: c.id },
          data: { leaseState: 'VACANT', activeContractId: null, version: { increment: 1 } },
        });
        await tx.lockPasswordAuth.updateMany({
          where: { contractId: c.id, status: 'ACTIVE' },
          data: { status: 'FROZEN', autoFrozen: true },
        });
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'ContractTreaty',
        entityId: c.id,
        actionCode: 'CONTRACT_TERMINATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
      });
    });

    return this.getContractDetail(tenant, contractId);
  }

  async toggleFreezeContract(tenant: TenantContext, contractId: string) {
    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const c = await tx.contractTreaty.findFirst({ where: { id: contractId, deletedAt: null } });
      if (!c) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractWriteInScope(tx, tenant, c.id);
      if (c.contractStatus === 'SETTLED_CLOSED' || c.contractStatus === 'TERMINATED') {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '已结清或已终止的合同不支持冻结或解冻',
        );
      }
      const nextFrozen = !c.isFrozen;
      await tx.contractTreaty.update({
        where: { id: c.id },
        data: { isFrozen: nextFrozen, version: { increment: 1 } },
      });
      if (c.roomId && c.contractStatus === 'ACTIVE') {
        await tx.room.update({
          where: { id: c.roomId },
          data: { isFrozen: nextFrozen, version: { increment: 1 } },
        });
      }
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'ContractTreaty',
        entityId: c.id,
        actionCode: nextFrozen ? 'CONTRACT_FROZEN' : 'CONTRACT_UNFROZEN',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
      });
    });

    return this.getContractDetail(tenant, contractId);
  }

  async previewCheckout(
    tenant: TenantContext,
    contractId: string,
    actualCheckoutDate: string,
    options?: {
      checkoutNature?: 'NORMAL' | 'BREACH' | 'NO_DEAL';
      penaltyAmount?: string;
      prepaidElectricity?: { quantity: string; unitPrice: string } | null;
      energyDeductTotal?: string;
      adjustments?: TenantCheckoutRuntimeParams['adjustments'];
    },
  ) {
    const companyId = tenant.companyId;
    return this.prisma.withTenant(companyId, async (tx) => {
      const c = await tx.contractTreaty.findFirst({ where: { id: contractId, deletedAt: null } });
      if (!c) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractInScope(tx, tenant, c);

      const exchange = await checkoutExchange(tx, c, false);
      const unpaidBills = await computeAccruedUnpaidBills(tx, c.id, actualCheckoutDate, !!exchange);
      const debtSum = computeCheckoutDebtSum(unpaidBills, c.rentType);

      const isTenantV2 = c.rentType === 'TENANT_RECEIVABLE' && c.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION;
      const runtimeParams: TenantCheckoutRuntimeParams = {
        contractId: c.id,
        actualCheckoutDate,
        checkoutTypeCode: 'preview',
        adjustments: options?.adjustments,
        checkoutNature: options?.checkoutNature,
        penaltyAmount: options?.penaltyAmount,
        prepaidElectricity: options?.prepaidElectricity ?? null,
        energyDeductTotal: options?.energyDeductTotal,
      };

      const tenantV2Resolved = isTenantV2 ? await resolveTenantV2CheckoutSettlement(tx, c, runtimeParams, debtSum,
        { exchange, unpaidBills, previewOnly: true }) : null;
      const preview = tenantV2Resolved
        ? tenantV2Resolved.preview
        : calculateCheckoutPreview({
            depositMoney: await computeCheckoutDeposit(tx, c),
            monthlyRent: toMoneyStr(c.rentPrice),
            contractStart: c.contractStart.toISOString().slice(0, 10),
            actualCheckoutDate,
            unpaidBillDebtSum: debtSum,
            extraAdjustments: options?.adjustments,
          });
      const tenantV2Settlement = tenantV2Resolved?.settlement ?? null;
      const settlement = resolveCheckoutSettlementDirection(preview.netRefundOrCollect, c.rentType);
      const coreCtx = await loadContractCoreFieldContext(tx, companyId, tenant.positionId);
      const actor = {
        isSuperManager: tenant.isSuperManager,
        fieldFlags: evaluateFieldPermissions(tenant),
        companyCoreConfig: coreCtx.companyCoreConfig,
        positionCorePerms: coreCtx.positionCorePerms,
      };
      const selfMatch = {
        isCreator: c.creatorMemberId === tenant.memberId,
        isSalesman: c.salesmanMemberId === tenant.memberId,
        isButler: c.housekeeperMemberId === tenant.memberId,
      };
      const redacted = redactCheckoutPreviewForActor({
        actor,
        rentType: c.rentType,
        businessType: c.businessType,
        selfMatch,
        preview,
        unpaidBills,
      });
      const v2SettlementView =
        tenantV2Settlement != null
          ? redactTenantCheckoutSettlementForActor({
              actor,
              businessType: c.businessType,
              selfMatch,
              settlement: tenantV2Settlement,
            })
          : null;

      const [latestWechat, gateConfig] = await Promise.all([
        tx.checkoutSubleaseRequest.findFirst({
          where: { contractId: c.id },
          orderBy: { createdAt: 'desc' },
        }),
        tx.businessRuleConfig.findUnique({
          where: {
            companyId_scopeType_scopeId_ruleDomain_ruleKey: {
              companyId,
              scopeType: 'COMPANY',
              scopeId: companyId,
              ruleDomain: 'AUDIT_GATE',
              ruleKey: 'contract_gates',
            },
          },
        }),
      ]);
      const gatePayload = (gateConfig?.rulePayload || {}) as { tenantCheckout?: boolean; landlordCheckout?: boolean };
      const checkoutAuditRequired =
        c.rentType === 'TENANT_RECEIVABLE' ? Boolean(gatePayload.tenantCheckout) : Boolean(gatePayload.landlordCheckout);

      const base = {
        contractId: c.id,
        ...redacted.preview,
        // 带调整项的试算可反复改变净额，金额不可见时也须隐藏方向。
        settlementDirection: options?.adjustments && redacted.preview.netRefundOrCollect === REDACTED_MONEY
          ? undefined
          : settlement.settlementDirection,
        unpaidBills: redacted.unpaidBills,
        latestWechatCheckout: latestWechat
          ? {
              id: latestWechat.id,
              requestType: latestWechat.requestType,
              expectedDate: latestWechat.expectedDate.toISOString().slice(0, 10),
              reason: latestWechat.reason,
              refundAccountName: latestWechat.refundAccountName,
              refundBankName: latestWechat.refundBankName,
              refundBranchName: latestWechat.refundBranchName,
              refundAccountMasked: latestWechat.refundAccountMasked,
            }
          : null,
        checkoutAuditRequired,
      };
      if (!isTenantV2) {
        return c.rentType === 'TENANT_RECEIVABLE'
          ? { ...base, previewBillLineKeys: legacyTenantCheckoutBillLineKeys(c.id, actualCheckoutDate, unpaidBills, preview) }
          : base;
      }
      return {
        ...base,
        lifecycleVersion: c.lifecycleVersion,
        contractEnd: c.contractEnd.toISOString().slice(0, 10),
        propertyAddress: `${c.propertyAddressSnapshot}${c.roomNumberSnapshot ? ` ${c.roomNumberSnapshot}` : ''}`,
        settlement: v2SettlementView,
        previewBillLineKeys: tenantV2Resolved?.billLineKeys,
        checkoutNature: options?.checkoutNature ?? 'NORMAL',
        canConfirmCheckout: v2SettlementView?.moneyVisible !== false,
        splitFeeNotice:
          '租客退房"其他费"已按具体费用拆分。',
      };
    });
  }

  async executeCheckout(
    tenant: TenantContext,
    contractId: string,
    input: {
      actualCheckoutDate: string;
      checkoutTypeCode: string;
      refundAccountName?: string | null;
      refundBankName?: string | null;
      refundAccountNo?: string | null;
      adjustments?: Array<CheckoutAdjustmentItem & { feeSubjectId?: string }>;
      bypassApprovalGate?: boolean;
      version: number;
      checkoutNature?: 'NORMAL' | 'BREACH' | 'NO_DEAL';
      penaltyAmount?: string;
      prepaidElectricity?: { quantity: string; unitPrice: string } | null;
      energyDeductTotal?: string;
      settlementRefundLines?: TenantCheckoutRuntimeParams['settlementRefundLines'];
      settlementDeductLines?: TenantCheckoutRuntimeParams['settlementDeductLines'];
      previewBillLineKeys?: string;
      checkoutRemark?: string | null;
    },
  ) {
    const assertCheckoutMoney = (value: string | undefined, label: string) => {
      if (value == null) return;
      if (value === REDACTED_MONEY) {
        throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, `${label}不可为掩码占位`);
      }
      assertNoMaskedValue(value, label);
    };
    assertCheckoutMoney(input.penaltyAmount, '违约金');
    assertCheckoutMoney(input.energyDeductTotal, '能源费');
    for (const line of [...(input.settlementRefundLines ?? []), ...(input.settlementDeductLines ?? [])]) {
      assertCheckoutMoney(line.amount, line.feeName);
    }
    assertNoMaskedValue(input.refundAccountNo ?? undefined, '退款银行卡号');

    await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const c = await tx.contractTreaty.findFirst({ where: { id: contractId, deletedAt: null } });
      if (!c) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractWriteInScope(tx, tenant, c.id);
      if (c.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION && c.contractStatus === 'CHECKING_OUT') {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '该合同已有待处理的退房审批');
      }
      if (!contractAllowedActions(c, new Date()).checkout && !(c.contractStatus === 'CHECKING_OUT' && input.bypassApprovalGate)) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          `合同当前状态(${c.contractStatus})不允许办理退房`,
        );
      }
      if (c.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Contract version mismatch');
      }

      const isTenantV2 = c.rentType === 'TENANT_RECEIVABLE' && c.lifecycleVersion === NEW_CONTRACT_LIFECYCLE_VERSION;
      if (isTenantV2) {
        const coreCtx = await loadContractCoreFieldContext(tx, tenant.companyId, tenant.positionId);
        const moneyVisible = resolveFieldVisible(
          {
            isSuperManager: tenant.isSuperManager,
            fieldFlags: evaluateFieldPermissions(tenant),
            companyCoreConfig: coreCtx.companyCoreConfig,
            positionCorePerms: coreCtx.positionCorePerms,
          },
          {
            party: 'TENANT',
            businessType: c.businessType,
            field: 'deposit',
            selfMatch: {
              isCreator: c.creatorMemberId === tenant.memberId,
              isSalesman: c.salesmanMemberId === tenant.memberId,
              isButler: c.housekeeperMemberId === tenant.memberId,
            },
          },
        );
        const rentVisible = resolveFieldVisible(
          {
            isSuperManager: tenant.isSuperManager,
            fieldFlags: evaluateFieldPermissions(tenant),
            companyCoreConfig: coreCtx.companyCoreConfig,
            positionCorePerms: coreCtx.positionCorePerms,
          },
          {
            party: 'TENANT',
            businessType: c.businessType,
            field: 'rent',
            selfMatch: {
              isCreator: c.creatorMemberId === tenant.memberId,
              isSalesman: c.salesmanMemberId === tenant.memberId,
              isButler: c.housekeeperMemberId === tenant.memberId,
            },
          },
        );
        if (!moneyVisible || !rentVisible) {
          throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '无金额权限不可确认退房');
        }
      }

      const gateConfig = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
        },
      });
      const gatePayload = (gateConfig?.rulePayload || {}) as { tenantCheckout?: boolean; landlordCheckout?: boolean };
      const requireCheckoutAudit =
        (c.rentType === 'TENANT_RECEIVABLE' ? Boolean(gatePayload.tenantCheckout) : Boolean(gatePayload.landlordCheckout)) &&
        !input.bypassApprovalGate;

      if (requireCheckoutAudit) {
        if (c.contractStatus === 'CHECKING_OUT') {
          throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.STATE_TRANSITION_INVALID, '该合同已有待处理的退房审批');
        }
        // 先写合同及房间状态，再读取结算金额；现金券审批也锁定该房间，避免冻结抵券前的旧欠款。
        await tx.contractTreaty.update({
          where: { id: c.id, version: c.version },
          data: { contractStatus: 'CHECKING_OUT', version: { increment: 1 } },
        });
        if (c.rentType === 'TENANT_RECEIVABLE' && c.roomId) {
          await tx.room.updateMany({
            where: { id: c.roomId, OR: [{ activeContractId: c.id }, { activeContractId: null }] },
            data: { treatCheckOut: true, version: { increment: 1 } },
          });
        }

        const exchange = await checkoutExchange(tx, c, true);
        const unpaidBills = await computeAccruedUnpaidBills(tx, c.id, input.actualCheckoutDate, !!exchange);
        const debtSum = computeCheckoutDebtSum(unpaidBills, c.rentType);
        const runtimeParams: TenantCheckoutRuntimeParams = {
          contractId: c.id,
          actualCheckoutDate: input.actualCheckoutDate,
          checkoutTypeCode: input.checkoutTypeCode,
          adjustments: input.adjustments,
          checkoutNature: input.checkoutNature,
          penaltyAmount: input.penaltyAmount,
          prepaidElectricity: input.prepaidElectricity ?? null,
          energyDeductTotal: input.energyDeductTotal,
          settlementRefundLines: input.settlementRefundLines,
          settlementDeductLines: input.settlementDeductLines,
          previewBillLineKeys: input.previewBillLineKeys,
          checkoutRemark: input.checkoutRemark,
        };
        const tenantV2Resolved = isTenantV2 ? await resolveTenantV2CheckoutSettlement(tx, c, runtimeParams, debtSum,
          { exchange, unpaidBills }) : null;
        const preview = tenantV2Resolved
          ? tenantV2Resolved.preview
          : calculateCheckoutPreview({
              depositMoney: await computeCheckoutDeposit(tx, c),
              monthlyRent: toMoneyStr(c.rentPrice),
              contractStart: c.contractStart.toISOString().slice(0, 10),
              actualCheckoutDate: input.actualCheckoutDate,
              unpaidBillDebtSum: debtSum,
              extraAdjustments: input.adjustments,
            });
        const legacyBillLineKeys = !isTenantV2 && c.rentType === 'TENANT_RECEIVABLE'
          ? legacyTenantCheckoutBillLineKeys(c.id, input.actualCheckoutDate, unpaidBills, preview)
          : undefined;
        if (legacyBillLineKeys !== undefined) {
          assertLegacyTenantCheckoutBaseline(input.previewBillLineKeys, legacyBillLineKeys);
        }

        const approvalNo = `SP-TF-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`;
        const payloadSnapshot: Record<string, unknown> = {
          contractNo: c.contractNo,
          address: `${c.propertyAddressSnapshot}${c.roomNumberSnapshot ? ` ${c.roomNumberSnapshot}` : ''}`,
          counterpartyName: c.counterpartyNameSnapshot,
          previousContractStatus: c.contractStatus,
          actualCheckoutDate: input.actualCheckoutDate,
          checkoutTypeCode: input.checkoutTypeCode,
          adjustments: input.adjustments || [],
          refundAccountName: input.refundAccountName ?? c.counterpartyNameSnapshot,
          refundBankName: input.refundBankName ?? '',
          refundAccountEncrypted: input.refundAccountNo ? encryptPii(input.refundAccountNo) : null,
          refundAccountMasked: input.refundAccountNo ? maskBankAccount(input.refundAccountNo) : null,
          netRefundOrCollect: preview.netRefundOrCollect,
          preview,
          ...(legacyBillLineKeys !== undefined ? { legacyTenantBillLineKeys: legacyBillLineKeys } : {}),
        };
        if (isTenantV2) {
          payloadSnapshot.checkoutNature = input.checkoutNature ?? 'NORMAL';
          payloadSnapshot.penaltyAmount = input.penaltyAmount ?? '0.00';
          payloadSnapshot.prepaidElectricity = input.prepaidElectricity ?? null;
          payloadSnapshot.energyDeductTotal = input.energyDeductTotal ?? '0.00';
          payloadSnapshot.settlementRefundLines = input.settlementRefundLines ?? null;
          payloadSnapshot.settlementDeductLines = input.settlementDeductLines ?? null;
          payloadSnapshot.checkoutRemark = input.checkoutRemark ?? null;
          if (tenantV2Resolved) {
            payloadSnapshot.tenantV2Settlement = tenantV2Resolved.settlement;
            payloadSnapshot.tenantV2RefundBaseline = tenantV2Resolved.refundBaseline;
            payloadSnapshot.debtTransferHash = hashCheckoutDebtTransfers(
              planTenantCheckoutDebtTransfers(unpaidBills, tenantCheckoutDebtLineTotal(tenantV2Resolved.settlement)),
            );
          }
        }
        await tx.approvalInstance.create({
          data: {
            companyId: tenant.companyId,
            approvalNo,
            bizScene: c.rentType === 'TENANT_RECEIVABLE' ? 'TENANT_CHECKOUT' : 'LANDLORD_CHECKOUT',
            bizEntityType: 'ContractTreaty',
            bizEntityId: c.id,
            requiredAuthCode: 'approval:business:decide',
            storeId: c.storeId,
            applicantMemberId: tenant.memberId,
            auditStatus: 'PENDING',
            payloadSnapshot: payloadSnapshot as unknown as Prisma.InputJsonValue,
          },
        });
        return;
      }

      if (!isTenantV2 && c.rentType === 'TENANT_RECEIVABLE' && c.roomId && input.previewBillLineKeys !== undefined) {
        // 与审批提交保持同一加锁顺序，并与现金券审批串行化，再读取校验用的欠款。
        await tx.$queryRaw`SELECT id FROM contract_treaties WHERE id = ${c.id}::uuid FOR NO KEY UPDATE`;
        await lockRoomForUpdate(tx, c.roomId);
      }
      await finalizeCheckoutInTx(tx, tenant.companyId, tenant.memberId, tenant.requestId, {
        contractId: c.id,
        actualCheckoutDate: input.actualCheckoutDate,
        checkoutTypeCode: input.checkoutTypeCode,
        adjustments: input.adjustments,
        refundAccountName: input.refundAccountName,
        refundBankName: input.refundBankName,
        refundAccountNo: input.refundAccountNo,
        expectedVersion: input.version,
        checkoutNature: input.checkoutNature,
        penaltyAmount: input.penaltyAmount,
        prepaidElectricity: input.prepaidElectricity ?? null,
        energyDeductTotal: input.energyDeductTotal,
        settlementRefundLines: input.settlementRefundLines,
        settlementDeductLines: input.settlementDeductLines,
        previewBillLineKeys: input.previewBillLineKeys,
        checkoutRemark: input.checkoutRemark,
      });
    });

    return this.getContractDetail(tenant, contractId);
  }

  async listTemplates(
    tenant: TenantContext,
    filters: {
      businessType?: string;
      rentType?: string;
      contractKind?: string;
      contractType?: string;
      templateMedium?: TemplateMedium;
      includeInactive?: boolean;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const mediumTypes = filters.templateMedium ? contractTypesForMedium(filters.templateMedium) : null;
      if (mediumTypes && mediumTypes.length === 0) return [];
      if (filters.contractType && mediumTypes && !mediumTypes.includes(filters.contractType)) return [];
      const showInactive = Boolean(filters.includeInactive) && canManageContractSettings(tenant);
      const rows = await tx.contractTemplate.findMany({
        where: {
          ...(showInactive ? {} : { isActive: true }),
          ...(filters.businessType ? { businessType: filters.businessType as Prisma.EnumBusinessTypeFilter } : {}),
          ...(filters.rentType ? { rentType: filters.rentType as Prisma.EnumRentTypeFilter } : {}),
          ...(filters.contractKind ? { contractKind: filters.contractKind } : {}),
          ...(filters.contractType
            ? { contractType: filters.contractType as Prisma.EnumContractTypeFilter }
            : mediumTypes
              ? { contractType: { in: [...mediumTypes] as Prisma.EnumContractTypeFilter['in'] } }
              : {}),
        },
        include: { legalSubject: { select: { subjectName: true } } },
        orderBy: { createdAt: 'desc' },
      });
      return this.projectTemplateRows(tx, tenant, rows);
    });
  }

  async getTemplate(tenant: TenantContext, templateId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const row = await this.findVisibleTemplate(tx, tenant, templateId);
      const [projected] = await this.projectTemplateRows(tx, tenant, [row]);
      if (!projected) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '合同模板不存在');
      }
      return projected;
    });
  }

  async createTemplate(
    tenant: TenantContext,
    input: {
      templateName: string;
      businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
      contractType: 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE' | 'ENTRUST_MANAGED' | 'SUBLEASE_AGREEMENT' | 'ENTERPRISE_BULK';
      legalSubjectId?: string | null;
      contractKind?: 'STANDARD' | 'NON_STANDARD';
      applicableStoreIds?: string[];
      houseTypeCode?: string | null;
      trustType?: number | null;
      templateContentHtml?: string | null;
    },
  ) {
    this.assertCanManageContractSettings(tenant);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const applicableStoreIds = await this.normalizeApplicableStores(tx, tenant, input.applicableStoreIds);
      if (input.legalSubjectId) await this.assertLegalSubject(tx, input.legalSubjectId);
      const created = await tx.contractTemplate.create({
        data: {
          companyId: tenant.companyId,
          templateName: input.templateName,
          businessType: input.businessType,
          rentType: input.rentType,
          contractType: input.contractType,
          legalSubjectId: input.legalSubjectId ?? null,
          contractKind: input.contractKind ?? 'STANDARD',
          applicableStoreIds,
          houseTypeCode: input.houseTypeCode ?? null,
          trustType: input.trustType ?? null,
          templateContentHtml: input.templateContentHtml
            ? sanitizeContractTemplateHtml(input.templateContentHtml)
            : null,
          stampPersonOnly: false,
        },
        include: { legalSubject: { select: { subjectName: true } } },
      });
      const [projected] = await this.projectTemplateRows(tx, tenant, [created]);
      if (!projected) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '合同模板不存在');
      }
      return projected;
    });
  }

  async updateTemplate(
    tenant: TenantContext,
    templateId: string,
    input: {
      templateName?: string;
      businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
      rentType?: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
      contractType?: 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE' | 'ENTRUST_MANAGED' | 'SUBLEASE_AGREEMENT' | 'ENTERPRISE_BULK';
      legalSubjectId?: string | null;
      contractKind?: 'STANDARD' | 'NON_STANDARD';
      applicableStoreIds?: string[];
      houseTypeCode?: string | null;
      trustType?: number | null;
      subjectCount?: number;
      templateContentHtml?: string | null;
      isActive?: boolean;
    },
  ) {
    this.assertCanManageContractSettings(tenant);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await this.findVisibleTemplate(tx, tenant, templateId);
      this.assertTemplateOwnedByWorkScope(tenant, existing.applicableStoreIds);
      const data: Prisma.ContractTemplateUpdateInput = {};
      if (input.templateName !== undefined) data.templateName = input.templateName;
      if (input.businessType !== undefined) data.businessType = input.businessType;
      if (input.rentType !== undefined) data.rentType = input.rentType;
      if (input.contractType !== undefined) data.contractType = input.contractType;
      if (input.contractKind !== undefined) data.contractKind = input.contractKind;
      if (input.houseTypeCode !== undefined) data.houseTypeCode = input.houseTypeCode;
      if (input.trustType !== undefined) data.trustType = input.trustType;
      if (input.subjectCount !== undefined) data.subjectCount = input.subjectCount;
      if (input.isActive !== undefined) data.isActive = input.isActive;
      if (input.templateContentHtml !== undefined) {
        data.templateContentHtml = input.templateContentHtml
          ? sanitizeContractTemplateHtml(input.templateContentHtml)
          : null;
      }
      if (input.legalSubjectId !== undefined) {
        if (input.legalSubjectId) {
          await this.assertLegalSubject(tx, input.legalSubjectId);
          data.legalSubject = { connect: { id: input.legalSubjectId } };
        } else if (existing.legalSubjectId) {
          data.legalSubject = { disconnect: true };
        }
      }
      if (input.applicableStoreIds !== undefined) {
        data.applicableStoreIds = await this.normalizeApplicableStores(tx, tenant, input.applicableStoreIds);
      }
      const updated = await tx.contractTemplate.update({
        where: { id: existing.id },
        data,
        include: { legalSubject: { select: { subjectName: true } } },
      });
      const [projected] = await this.projectTemplateRows(tx, tenant, [updated]);
      if (!projected) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '合同模板不存在');
      }
      return projected;
    });
  }

  async setTemplateStamp(
    tenant: TenantContext,
    templateId: string,
    input: { stampPersonOnly: boolean; personMemberIds: string[] },
  ) {
    this.assertCanManageContractSettings(tenant);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await this.findVisibleTemplate(tx, tenant, templateId);
      this.assertTemplateOwnedByWorkScope(tenant, existing.applicableStoreIds);
      const personMemberIds = Array.from(new Set(input.personMemberIds));
      if (personMemberIds.length > 0) {
        const members = await tx.companyMember.findMany({
          where: { id: { in: personMemberIds }, isDisabled: false },
          select: { id: true },
        });
        if (members.length !== personMemberIds.length) {
          throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '盖章人不存在');
        }
      }
      const beforeCount = readStampPersonIds(existing.stampConfig).length;
      const stampConfig = {
        personMemberIds,
        channelStatus: STAMP_CHANNEL_NOT_CONNECTED,
      };
      const updated = await tx.contractTemplate.update({
        where: { id: existing.id },
        data: { stampPersonOnly: input.stampPersonOnly, stampConfig },
        include: { legalSubject: { select: { subjectName: true } } },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'ContractTemplate',
        entityId: existing.id,
        actionCode: 'CONTRACT_TEMPLATE_STAMP',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { stampPersonOnly: existing.stampPersonOnly, personCount: beforeCount },
        afterState: {
          stampPersonOnly: input.stampPersonOnly,
          personCount: personMemberIds.length,
          channelStatus: STAMP_CHANNEL_NOT_CONNECTED,
        },
      });
      const [projected] = await this.projectTemplateRows(tx, tenant, [updated]);
      if (!projected) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '合同模板不存在');
      }
      return projected;
    });
  }

  async markTemplateStamped(tenant: TenantContext, templateId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const existing = await this.findVisibleTemplate(tx, tenant, templateId);
      const personIds = readStampPersonIds(existing.stampConfig);
      if (existing.stampPersonOnly && !personIds.includes(tenant.memberId)) {
        throw new DomainHttpException(
          HttpStatus.FORBIDDEN,
          ERROR_CODES.FORBIDDEN,
          '当前用户不在企业盖章人名单',
        );
      }
      await tx.contractTemplate.update({
        where: { id: existing.id },
        data: {
          stampConfig: {
            personMemberIds: personIds,
            markedStampedByMemberId: tenant.memberId,
            markedStampedAt: new Date().toISOString(),
            channelStatus: STAMP_CHANNEL_NOT_CONNECTED,
          },
        },
      });
      return {
        marked: true,
        channelStatus: STAMP_CHANNEL_NOT_CONNECTED,
        viewerIsStampPerson: !existing.stampPersonOnly || personIds.includes(tenant.memberId),
      };
    });
  }

  async getContractGates(tenant: TenantContext) {
    this.assertCompanyGateWriter(tenant);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const config = await tx.businessRuleConfig.findUnique({
        where: {
          companyId_scopeType_scopeId_ruleDomain_ruleKey: {
            companyId: tenant.companyId,
            scopeType: 'COMPANY',
            scopeId: tenant.companyId,
            ruleDomain: 'AUDIT_GATE',
            ruleKey: 'contract_gates',
          },
        },
        select: { rulePayload: true },
      });
      const payload =
        config?.rulePayload && typeof config.rulePayload === 'object' && !Array.isArray(config.rulePayload)
          ? (config.rulePayload as Record<string, unknown>)
          : {};
      return gateDialogBooleans(payload);
    });
  }

  async mergeContractGates(tenant: TenantContext, patch: Partial<Record<ContractGateDialogKey, boolean>>) {
    this.assertCompanyGateWriter(tenant);
    const touched = (Object.keys(patch) as ContractGateDialogKey[]).filter((key) => patch[key] !== undefined);
    if (touched.length === 0) {
      throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '没有可保存的审批开关');
    }
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const where = {
        companyId_scopeType_scopeId_ruleDomain_ruleKey: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY' as const,
          scopeId: tenant.companyId,
          ruleDomain: 'AUDIT_GATE' as const,
          ruleKey: 'contract_gates',
        },
      };
      const existing = await tx.businessRuleConfig.findUnique({ where });
      const before =
        existing?.rulePayload && typeof existing.rulePayload === 'object' && !Array.isArray(existing.rulePayload)
          ? (existing.rulePayload as Record<string, unknown>)
          : {};
      const after = mergeContractGatePayload(before, patch);
      const saved = await tx.businessRuleConfig.upsert({
        where,
        create: {
          companyId: tenant.companyId,
          scopeType: 'COMPANY',
          scopeId: tenant.companyId,
          ruleDomain: 'AUDIT_GATE',
          ruleKey: 'contract_gates',
          rulePayload: after as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
        update: {
          rulePayload: after as Prisma.InputJsonValue,
          updatedById: tenant.memberId,
        },
      });
      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'BusinessRuleConfig',
        entityId: saved.id,
        actionCode: 'CONTRACT_GATES_MERGED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: gateDialogBooleans(before),
        afterState: gateDialogBooleans(after),
      });
      return gateDialogBooleans(after);
    });
  }

  private assertTemplateOwnedByWorkScope(tenant: TenantContext, applicableStoreIds: unknown) {
    const allowed = resolveAllowedStoreIds(tenant);
    if (allowed === null) return;
    const ids = parseJsonIdList(applicableStoreIds);
    if (ids.length === 0 || ids.some((id) => !allowed.includes(id))) {
      throw new DomainHttpException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        '模板适用范围超出当前工作范围，不能修改',
      );
    }
  }

  private assertCanManageContractSettings(tenant: TenantContext) {
    if (!canManageContractSettings(tenant)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '缺少合同设置权限');
    }
  }

  private assertCompanyGateWriter(tenant: TenantContext) {
    this.assertCanManageContractSettings(tenant);
    if (!isUnrestrictedScope(tenant)) {
      throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, '仅公司级管理员可修改审批开关');
    }
  }

  private async normalizeApplicableStores(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    raw: string[] | undefined,
  ): Promise<string[]> {
    const allowed = resolveAllowedStoreIds(tenant);
    if (raw === undefined) {
      if (isUnrestrictedScope(tenant)) return [];
      return allowed ?? [];
    }
    const ids = Array.from(new Set(raw));
    if (ids.length === 0) {
      if (allowed !== null) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '适用店面为空表示全部店面，超出当前工作范围',
        );
      }
      return [];
    }
    const stores = await tx.storeFront.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true },
    });
    if (stores.length !== ids.length) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '适用店面不存在');
    }
    if (allowed !== null && ids.some((id) => !allowed.includes(id))) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '适用店面超出当前工作范围',
      );
    }
    return ids;
  }

  private async assertLegalSubject(tx: Prisma.TransactionClient, legalSubjectId: string) {
    const subject = await tx.legalContractSubject.findFirst({
      where: { id: legalSubjectId, isActive: true },
      select: { id: true },
    });
    if (!subject) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '合同主体不存在');
    }
  }

  private async findVisibleTemplate(tx: Prisma.TransactionClient, tenant: TenantContext, templateId: string) {
    const row = await tx.contractTemplate.findFirst({
      where: { id: templateId },
      include: { legalSubject: { select: { subjectName: true } } },
    });
    if (!row || !templateVisibleToStores(row.applicableStoreIds, resolveAllowedStoreIds(tenant))) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '合同模板不存在');
    }
    return row;
  }

  private async projectTemplateRows(
    tx: Prisma.TransactionClient,
    tenant: TenantContext,
    rows: Array<Prisma.ContractTemplateGetPayload<{ include: { legalSubject: { select: { subjectName: true } } } }>>,
  ) {
    const allowed = resolveAllowedStoreIds(tenant);
    const stores = await tx.storeFront.findMany({
      where: { deletedAt: null },
      select: { id: true, storeName: true },
    });
    const storeNameById = new Map(stores.map((store) => [store.id, store.storeName]));
    return rows
      .filter((row) => templateVisibleToStores(row.applicableStoreIds, allowed))
      .map((row) =>
        projectContractTemplate(
          {
            id: row.id,
            templateName: row.templateName,
            businessType: row.businessType,
            rentType: row.rentType,
            contractType: row.contractType,
            contractKind: row.contractKind,
            houseTypeCode: row.houseTypeCode,
            trustType: row.trustType,
            subjectCount: row.subjectCount,
            legalSubjectId: row.legalSubjectId,
            legalSubjectName: row.legalSubject?.subjectName ?? null,
            applicableStoreIds: row.applicableStoreIds,
            stampPersonOnly: row.stampPersonOnly,
            stampConfig: row.stampConfig,
            templateContentHtml: row.templateContentHtml,
            isActive: row.isActive,
          },
          tenant,
          storeNameById,
        ),
      );
  }

  async listEnterpriseContracts(companyId: string, customerState?: string, page = 1, pageSize = 20) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const where: Prisma.EnterpriseContractWhereInput = {
        deletedAt: null,
        ...(customerState ? { customerState } : {}),
      };
      const [items, total] = await Promise.all([
        tx.enterpriseContract.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        tx.enterpriseContract.count({ where }),
      ]);
      return {
        items: items.map((e) => ({
          id: e.id,
          contractNo: e.contractNo,
          enterpriseName: e.enterpriseName,
          bundleCount: e.bundleCount,
          rentPricePerPeriod: toMoneyStr(e.rentPricePerPeriod),
          depositMoney: toMoneyStr(e.depositMoney),
          customerState: e.customerState,
          contractStart: e.contractStart.toISOString().slice(0, 10),
          contractEnd: e.contractEnd.toISOString().slice(0, 10),
          contactName: e.contactName,
          contactPhoneMasked: e.contactPhoneMasked,
        })),
        total,
      };
    });
  }

  async createEnterpriseContract(
    tenant: TenantContext,
    input: {
      enterpriseName: string;
      bundleCount: number;
      rentPricePerPeriod: string;
      depositMoney: string;
      contractStart: string;
      contractEnd: string;
      contactName: string;
      contactPhone?: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const created = await tx.enterpriseContract.create({
        data: {
          companyId: tenant.companyId,
          contractNo: `HT-QY-${Date.now().toString().slice(-8)}`,
          enterpriseName: input.enterpriseName,
          bundleCount: input.bundleCount,
          rentPricePerPeriod: input.rentPricePerPeriod,
          depositMoney: input.depositMoney,
          contractStart: new Date(`${input.contractStart}T00:00:00Z`),
          contractEnd: new Date(`${input.contractEnd}T00:00:00Z`),
          contactName: input.contactName,
          contactPhoneEncrypted: input.contactPhone ? encryptPii(input.contactPhone) : null,
          contactPhoneMasked: input.contactPhone ? maskPhone(input.contactPhone) : null,
          salesmanMemberId: tenant.memberId,
        },
      });
      return {
        id: created.id,
        contractNo: created.contractNo,
        enterpriseName: created.enterpriseName,
        bundleCount: created.bundleCount,
        rentPricePerPeriod: toMoneyStr(created.rentPricePerPeriod),
        customerState: created.customerState,
      };
    });
  }

  async exchangeContract(
    tenant: TenantContext,
    contractId: string,
    input: {
      targetRoomId: string;
      exchangeDate: string;
      newRentPrice: string;
      priceUnit?: PriceUnit;
      newDepositMoney: string;
      paymentMethodCode: string;
      mode?: 'RE_SIGN' | 'ORIGINAL_TERMS';
      serviceFee?: string;
      version: number;
    },
  ) {
    const newId = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const oldC = await tx.contractTreaty.findFirst({ where: { id: contractId, deletedAt: null } });
      if (!oldC) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractWriteInScope(tx, tenant, oldC.id);
      if (oldC.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Contract version mismatch');
      }
      if (!contractAllowedActions(oldC, new Date()).exchange) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '合同当前状态不允许办理换房',
        );
      }

      const scopeRoomWhere = buildPrimaryRoomOperationalScopeWhere(tenant);
      const useScope = !isUnrestrictedScope(tenant) || !!workStoreWhere(tenant).storeId;
      const targetRoom = await tx.room.findFirst({
        where: useScope ? { AND: [workStoreWhere(tenant), scopeRoomWhere, { id: input.targetRoomId }] } : { id: input.targetRoomId, deletedAt: null },
        include: { housing: { include: { community: true } } },
      });
      if (!targetRoom || targetRoom.id === oldC.roomId || targetRoom.leaseState !== 'VACANT' || targetRoom.isFrozen) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, 'Target room must be VACANT and not frozen');
      }

      const exDate = new Date(`${input.exchangeDate}T00:00:00Z`);
      const isOriginal = input.mode === 'ORIGINAL_TERMS';
      const effRent = isOriginal ? toMoneyStr(oldC.rentPrice) : input.newRentPrice;
      const priceUnit = PriceUnitSchema.parse(isOriginal ? oldC.priceUnit : input.priceUnit ?? oldC.priceUnit);
      assertRoomAreaForUnitPrice(priceUnit, targetRoom.insideAreaSqm);
      const effDeposit = isOriginal ? toMoneyStr(oldC.depositMoney) : input.newDepositMoney;
      const effMethod = isOriginal ? (oldC.paymentMethodCode || 'monthly') : input.paymentMethodCode;
      const newEnd = oldC.contractEnd > exDate ? oldC.contractEnd : new Date(exDate.getTime() + 180 * 86400000);
      const endStr = newEnd.toISOString().slice(0, 10);
      // 换房账期仍锚定换房日；非月价使用同样锚定日期、能识别单价单位的试算。
      const stages = priceUnit === 'PER_MONTH'
        ? generateContractRentStages({
            contractStart: input.exchangeDate,
            contractEnd: endStr,
            rentPrice: effRent,
            paymentMethodCode: effMethod,
            freeRentDays: 0,
          })
        : previewTenantReceivableBills({
            leaseStarttime: input.exchangeDate,
            leaseEndtime: endStr,
            leasePrice: effRent,
            priceUnit,
            insideAreaSqm: targetRoom.insideAreaSqm,
            paymentMethod: paymentMethodCodeToNumber(effMethod),
            depositMoney: '0.00',
            advanceDay: 0,
          }).stages.map(tenantRentStageForBilling);
      const ordinary = !isOriginal && oldC.rentType === 'TENANT_RECEIVABLE';
      if (ordinary) await lockExchangeBills(tx, oldC);
      const { changedBills, retainedMixedBillIds, verifiedFutureNonRentDebtBillIds } = await reconcileExchangeCycleBills(
        tx, tenant, oldC, input.exchangeDate, stages, ordinary,
      );
      if (ordinary && oldC.lifecycleVersion !== NEW_CONTRACT_LIFECYCLE_VERSION && oldC.depositMoney.gt(0)) exchangeReview();
      const exchange = ordinary ? await prepareExchange(
        tx, oldC, effDeposit, targetRoom.id, retainedMixedBillIds, verifiedFutureNonRentDebtBillIds,
      ) : null;

      await tx.contractTreaty.update({
        where: { id: oldC.id, version: oldC.version },
        data: {
          contractStatus: 'SETTLED_CLOSED',
          checkoutAt: exDate,
          checkoutTypeCode: isOriginal ? 'change_transfer' : 'room_exchange',
          version: { increment: 1 },
        },
      });

      if (oldC.roomId) {
        await tx.room.updateMany({
          where: { id: oldC.roomId, OR: [{ activeContractId: oldC.id }, { activeContractId: null }] },
          data: {
            leaseState: 'VACANT',
            activeContractId: null,
            treatBarter: false,
            ...(oldC.contractStatus === 'CHECKING_OUT' ? { treatCheckOut: false } : {}),
            isDirty: true,
            version: { increment: 1 },
          },
        });
      }
      await tx.lockPasswordAuth.updateMany({
        where: { contractId: oldC.id, status: 'ACTIVE' },
        data: { status: 'FROZEN', autoFrozen: true },
      });

      const gates = await loadContractAuditGates(tx, tenant.companyId);
      const newContractState = automaticallySignedContract('TENANT_RECEIVABLE', gates, new Date());
      const newNo = `HT-HF-${Date.now().toString().slice(-7)}-${randomUUID().slice(0, 3).toUpperCase()}`;
      const newContract = await tx.contractTreaty.create({
        data: {
          lifecycleVersion: NEW_CONTRACT_LIFECYCLE_VERSION,
          companyId: tenant.companyId,
          contractNo: newNo,
          rentType: 'TENANT_RECEIVABLE',
          businessType: targetRoom.businessType,
          contractType: oldC.contractType,
          contractNature: 'ROOM_EXCHANGE',
          contractCategory: null,
          contractKind: null,
          storeId: targetRoom.storeId,
          housingId: targetRoom.housingId,
          roomId: targetRoom.id,
          ...newContractState,
          propertyAddressSnapshot: `${targetRoom.housing.community.communityName} ${targetRoom.housing.doorNumber}`,
          houseCodeSnapshot: targetRoom.houseCode,
          roomNumberSnapshot: targetRoom.roomNumber,
          counterpartyNameSnapshot: oldC.counterpartyNameSnapshot,
          counterpartyPhoneEncrypted: oldC.counterpartyPhoneEncrypted,
          counterpartyPhoneHash: oldC.counterpartyPhoneHash,
          counterpartyPhoneMasked: oldC.counterpartyPhoneMasked,
          counterpartyIdType: oldC.counterpartyIdType,
          counterpartyIdEncrypted: oldC.counterpartyIdEncrypted,
          counterpartyIdHash: oldC.counterpartyIdHash,
          contractStart: exDate,
          contractEnd: newEnd,
          rentPrice: effRent,
          priceUnit,
          depositMoney: effDeposit,
          paymentMethodCode: effMethod,
          salesmanMemberId: tenant.memberId,
          housekeeperMemberId: tenant.memberId,
        },
      });
      await initializeFilingForSignedTenantContract(tx, newContract);
      await enqueueContractSignAudit(tx, tenant, newContract);

      for (const s of stages) {
        await tx.contractRentStage.create({
          data: {
            companyId: tenant.companyId,
            contractId: newContract.id,
            payCount: s.payCount,
            startDate: new Date(`${s.startDate}T00:00:00Z`),
            endDate: new Date(`${s.endDate}T00:00:00Z`),
            dueDate: new Date(`${s.dueDate}T00:00:00Z`),
            freeRentDays: s.freeRentDays,
            stageAmount: s.stageAmount,
          },
        });
      }

      const depDiff = exchange ? toDecimal(exchange.openedAmount) : toDecimal(effDeposit).minus(oldC.depositMoney);
      const otherFees: Array<{ feeSubjectId: string; amount: string; remark?: string }> = [];
      if (input.serviceFee && toDecimal(input.serviceFee).greaterThan(0)) {
        const svcSubj = await tx.feeSubject.findFirst({
          where: { groupCode: '57', subjectCode: { contains: 'service' } },
        });
        if (svcSubj) {
          otherFees.push({ feeSubjectId: svcSubj.id, amount: input.serviceFee, remark: '换房手续服务费' });
        }
      }

      const openedItemId = await this.generateScheduleBillsInTx(tx, {
        companyId: tenant.companyId,
        actorMemberId: tenant.memberId,
        contractId: newContract.id,
        rentType: 'TENANT_RECEIVABLE',
        storeId: targetRoom.storeId,
        housingId: targetRoom.housingId,
        roomId: targetRoom.id,
        houseCodeSnapshot: targetRoom.houseCode,
        addressSnapshot: `${targetRoom.housing.community.communityName} ${targetRoom.housing.doorNumber}-${targetRoom.roomNumber}`,
        counterpartyName: oldC.counterpartyNameSnapshot,
        stages,
        depositAmount: depDiff.greaterThan(0) ? toMoneyStr(depDiff) : '0.00',
        otherFees,
      });
      if (exchange) {
        if (depDiff.gt(0) && !openedItemId) exchangeReview();
        await transferExchangeSources(tx, exchange.sources, oldC, newContract.id);
      }

      await tx.room.update({
        where: { id: targetRoom.id, version: targetRoom.version, leaseState: 'VACANT', isFrozen: false },
        data: {
          leaseState: newContract.signStatus === 'SIGNED' ? 'LEASED' : 'RESERVED',
          activeContractId: newContract.id,
          treatBarter: false,
          vacantDays: 0,
          version: { increment: 1 },
        },
      });
      if (newContract.signStatus === 'SIGNED') {
        await this.autoProvisionRoomIotOnSign(tx, tenant.companyId, newContract);
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'ContractTreaty',
        entityId: newContract.id,
        actionCode: 'CONTRACT_ROOM_EXCHANGED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        beforeState: { oldContractId: oldC.id, oldRoomId: oldC.roomId, bills: changedBills.map((c) => c.before) },
        afterState: { newContractId: newContract.id, targetRoomId: targetRoom.id, mode: input.mode ?? 'RE_SIGN',
          ...(exchange ? { exchangeDeposit: { ...exchange, openedItemId: openedItemId ?? null,
            contractIds: [...exchange.contractIds, newContract.id],
            reviewNote: '仅凭本案合同、来源单及相关房间核对退款；企业其他支出仅作财务核对线索' } } : {}),
          bills: changedBills.map((c) => c.after) },
      });

      return newContract.id;
    });

    return this.getContractDetail(tenant, newId);
  }

  async subleaseContract(
    tenant: TenantContext,
    contractId: string,
    input: {
      subleaseDate: string;
      newTenantName?: string;
      newTenantPhone?: string;
      newTenantIdNumber?: string | null;
      newRentPrice?: string;
      newDepositMoney?: string;
      markOnly: boolean;
      version: number;
    },
  ) {
    const result = await this.prisma.withTenant(tenant.companyId, async (tx) => {
      const oldC = await tx.contractTreaty.findFirst({ where: { id: contractId, deletedAt: null } });
      if (!oldC) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Contract not found');
      }
      await this.assertContractWriteInScope(tx, tenant, oldC.id);
      if (oldC.version !== input.version) {
        throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.VERSION_CONFLICT, 'Contract version mismatch');
      }
      if (!contractAllowedActions(oldC, new Date()).sublease) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.STATE_TRANSITION_INVALID,
          '合同当前状态或审核进度不允许办理转租',
        );
      }

      if (input.markOnly || !input.newTenantName || !input.newTenantPhone) {
        if (oldC.roomId) {
          await tx.room.update({
            where: { id: oldC.roomId },
            data: { treatSublease: true, version: { increment: 1 } },
          });
        }
        return { mode: 'MARKED_SUBLEASE' as const, contractId: oldC.id };
      }

      await assertNoActiveExchange(tx, oldC);
      const pHash = hmacBlindIndex(input.newTenantPhone);
      const idHash = input.newTenantIdNumber ? hmacBlindIndex(input.newTenantIdNumber) : null;
      const blacklisted = await tx.tenantBlacklist.findFirst({
        where: { isActive: true, OR: [{ phoneHash: pHash }, ...(idHash ? [{ idNoHash: idHash }] : [])] },
      });
      if (blacklisted) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `承租人已被列入企业黑名单 (${blacklisted.personName})：${blacklisted.reason}`,
        );
      }

      const subDate = new Date(`${input.subleaseDate}T00:00:00Z`);
      await tx.contractTreaty.update({
        where: { id: oldC.id, version: oldC.version },
        data: {
          contractStatus: 'SETTLED_CLOSED',
          checkoutAt: subDate,
          checkoutTypeCode: 'sublease_transfer',
          version: { increment: 1 },
        },
      });

      // Cancel un-due future PENDING bills on old contract (aligned with exchangeContract)
      await tx.financeBill.updateMany({
        where: {
          contractId: oldC.id,
          deletedAt: null,
          sourceType: 'CONTRACT_CYCLE',
          billStatus: 'PENDING',
          OR: [{ billPeriodStart: { gt: subDate } }, { AND: [{ billPeriodStart: null }, { tradeDate: { gt: subDate } }] }],
        },
        data: { billStatus: 'CANCELLED', version: { increment: 1 } },
      });

      // Freeze ACTIVE lock password authorizations on old contract
      await tx.lockPasswordAuth.updateMany({
        where: { contractId: oldC.id, status: 'ACTIVE' },
        data: { status: 'FROZEN', autoFrozen: true },
      });

      const gates = await loadContractAuditGates(tx, tenant.companyId);
      const newContractState = automaticallySignedContract('TENANT_RECEIVABLE', gates, new Date());
      const newC = await tx.contractTreaty.create({
        data: {
          lifecycleVersion: NEW_CONTRACT_LIFECYCLE_VERSION,
          companyId: tenant.companyId,
          contractNo: `HT-ZZR-${Date.now().toString().slice(-6)}-${randomUUID().slice(0, 3).toUpperCase()}`,
          rentType: 'TENANT_RECEIVABLE',
          businessType: oldC.businessType,
          contractType: 'SUBLEASE_AGREEMENT',
          contractNature: 'SUBLEASE',
          contractCategory: null,
          contractKind: null,
          storeId: oldC.storeId,
          housingId: oldC.housingId,
          roomId: oldC.roomId,
          ...newContractState,
          propertyAddressSnapshot: oldC.propertyAddressSnapshot,
          houseCodeSnapshot: oldC.houseCodeSnapshot,
          roomNumberSnapshot: oldC.roomNumberSnapshot,
          counterpartyNameSnapshot: input.newTenantName,
          counterpartyPhoneEncrypted: encryptPii(input.newTenantPhone),
          counterpartyPhoneHash: pHash,
          counterpartyPhoneMasked: maskPhone(input.newTenantPhone),
          counterpartyIdType: 'ID_CARD',
          counterpartyIdEncrypted: input.newTenantIdNumber ? encryptPii(input.newTenantIdNumber) : null,
          counterpartyIdHash: idHash,
          contractStart: subDate,
          contractEnd: oldC.contractEnd > subDate ? oldC.contractEnd : new Date(subDate.getTime() + 180 * 86400000),
          rentPrice: input.newRentPrice ?? toMoneyStr(oldC.rentPrice),
          priceUnit: input.newRentPrice === undefined ? oldC.priceUnit : 'PER_MONTH',
          depositMoney: input.newDepositMoney ?? toMoneyStr(oldC.depositMoney),
          paymentMethodCode: oldC.paymentMethodCode,
          salesmanMemberId: tenant.memberId,
          housekeeperMemberId: tenant.memberId,
        },
      });
      await enqueueContractSignAudit(tx, tenant, newC);

      if (oldC.roomId) {
        await tx.room.update({
          where: { id: oldC.roomId, OR: [{ activeContractId: oldC.id }, { activeContractId: null }] },
          data: {
            leaseState: newC.signStatus === 'SIGNED' || oldC.signStatus === 'SIGNED' ? 'LEASED' : 'RESERVED',
            activeContractId: newC.id,
            treatSublease: false,
            ...(oldC.contractStatus === 'CHECKING_OUT' ? { treatCheckOut: false } : {}),
            version: { increment: 1 },
          },
        });
      }

      await appendOutboxEvent(tx, tenant.companyId, 'ContractTreaty', newC.id, 'contract.subleased', {
        oldContractId: oldC.id,
        roomId: oldC.roomId,
      });

      return { mode: 'TRANSFERRED' as const, contractId: newC.id };
    });

    return this.getContractDetail(tenant, result.contractId);
  }

  async listBlacklist(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const rows = await tx.tenantBlacklist.findMany({
        where: { isActive: true },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((b) => ({
        id: b.id,
        personName: b.personName,
        phoneMasked: b.phoneMasked,
        idType: b.idType,
        gender: b.gender,
        reason: b.reason,
        createdAt: b.createdAt.toISOString(),
      }));
    });
  }

  async createBlacklist(
    tenant: TenantContext,
    input: {
      personName: string;
      phone: string;
      idType: string;
      idNumber?: string | null;
      gender?: string | null;
      reason: string;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const row = await tx.tenantBlacklist.create({
        data: {
          companyId: tenant.companyId,
          personName: input.personName,
          phoneEncrypted: encryptPii(input.phone),
          phoneHash: hmacBlindIndex(input.phone),
          phoneMasked: maskPhone(input.phone),
          idType: input.idType,
          idNoEncrypted: input.idNumber ? encryptPii(input.idNumber) : null,
          idNoHash: input.idNumber ? hmacBlindIndex(input.idNumber) : null,
          gender: input.gender ?? null,
          reason: input.reason,
          createdById: tenant.memberId,
          isActive: true,
        },
      });
      return {
        id: row.id,
        personName: row.personName,
        phoneMasked: row.phoneMasked,
        idType: row.idType,
        gender: row.gender,
        reason: row.reason,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  async deleteBlacklist(companyId: string, id: string): Promise<void> {
    await this.prisma.withTenant(companyId, async (tx) => {
      await tx.tenantBlacklist.deleteMany({ where: { id } });
    });
  }

  async listLegalSubjects(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      return tx.legalContractSubject.findMany({
        where: { isActive: true },
        orderBy: { subjectName: 'asc' },
      });
    });
  }

  async listCaChannels(companyId: string) {
    return this.prisma.withTenant(companyId, async (tx) => {
      return tx.caSignatureChannel.findMany({
        include: { legalSubject: { select: { subjectName: true, legalPersonName: true } } },
        orderBy: { createdAt: 'desc' },
      });
    });
  }

  async createCaChannel(
    companyId: string,
    input: {
      legalSubjectId: string;
      providerCode: 'HUIQIANYUE' | 'BESTSIGN' | 'INTERNAL_SEAL';
      externalAccountId?: string | null;
      sealType?: string | null;
      applicableStoreIds: string[];
      noCaSignEnabled: boolean;
    },
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      return tx.caSignatureChannel.create({
        data: {
          companyId,
          legalSubjectId: input.legalSubjectId,
          providerCode: input.providerCode,
          externalAccountId: input.externalAccountId ?? null,
          sealType: input.sealType ?? 'COMPANY_OFFICIAL_SEAL',
          enterpriseStatus: 'VERIFIED',
          applicableStoreIds: input.applicableStoreIds,
          noCaSignEnabled: input.noCaSignEnabled,
          isActive: true,
        },
      });
    });
  }

  async updateEnterpriseContractStatus(
    companyId: string,
    id: string,
    customerState: 'IN_CONTRACT' | 'CHECKED_OUT' | 'VOIDED',
  ) {
    return this.prisma.withTenant(companyId, async (tx) => {
      const existing = await tx.enterpriseContract.findFirst({ where: { id, deletedAt: null } });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Enterprise contract not found');
      }
      const updated = await tx.enterpriseContract.update({
        where: { id },
        data: { customerState },
      });
      return { id: updated.id, contractNo: updated.contractNo, customerState: updated.customerState };
    });
  }
}

import { HttpStatus } from '@nestjs/common';
import {
  AUTH_CODES,
  ERROR_CODES,
  IdentityTypeCodeSchema,
  normalizeCoreField3BizMatrix,
  type CoreField3BizMatrix,
} from '@mengine/contracts';
import type { TenantTxClient } from '@mengine/database';
import {
  alignLandlordEndDate,
  evaluateCoreFieldEffectiveAccess,
  hmacBlindIndex,
  isMaskedPlaceholder,
  previewTenantReceivableBillsQft,
  redactAggregate,
  redactMoney,
  resolveEffectiveRules,
  toDecimal,
  toMoneyStr,
  validatePaymentMethodAgainstLeaseTerm,
  validateTenantAgeLimit,
  type ScopeTier,
  type TenantBillPreviewInput,
} from '@mengine/domain-rules';
import { DomainHttpException } from '../../common/http-envelope';
import { buildReserveCustomerScopeWhere } from '../../common/reserve-customer-scope';
import type { TenantContext } from '../../common/tenant.context';
import { assertOptionalUuid, assertRequiredUuid } from '../../common/zod-validation.pipe';

export type BizType = 'CENTRALIZED' | 'WHOLE' | 'JOINT';

export interface ContractCoreFieldContext {
  companyCoreConfig: CoreField3BizMatrix;
  positionCorePerms: CoreField3BizMatrix;
}

export function assertHasAnyContractPermission(
  tenant: TenantContext,
  codes: string[],
  message = '缺少合同操作权限',
): void {
  if (tenant.isSuperManager) return;
  if (!codes.some((c) => tenant.authCodes.includes(c))) {
    throw new DomainHttpException(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN, message);
  }
}

export function tenantUpdateAuthCodesForBiz(businessType: BizType): string[] {
  if (businessType === 'WHOLE') {
    return [AUTH_CODES.WHOLE_TENANT_UPDATE, AUTH_CODES.WHOLE_HOUSING_TENANT_UPDATE];
  }
  if (businessType === 'JOINT') {
    return [AUTH_CODES.JOINT_TENANT_UPDATE, AUTH_CODES.JOINT_HOUSING_TENANT_UPDATE];
  }
  return [AUTH_CODES.FOCUS_TENANT_UPDATE, AUTH_CODES.FOCUS_HOUSING_TENANT_UPDATE];
}

export async function loadContractCoreFieldContext(
  tx: TenantTxClient,
  companyId: string,
  positionId: string | null | undefined,
): Promise<ContractCoreFieldContext> {
  const [companyRule, position] = await Promise.all([
    tx.businessRuleConfig.findFirst({
      where: {
        companyId,
        ruleDomain: 'CRM_PROTECT',
        ruleKey: 'RBAC_CORE_FIELDS_CONFIG',
      },
      select: { rulePayload: true },
    }),
    positionId
      ? tx.positionRole.findFirst({
          where: { id: positionId, deletedAt: null },
          select: { corePermissions: true },
        })
      : Promise.resolve(null),
  ]);

  return {
    companyCoreConfig: normalizeCoreField3BizMatrix(companyRule?.rulePayload, 'ALL_TRUE'),
    positionCorePerms: normalizeCoreField3BizMatrix(position?.corePermissions, 'COMPANY_DEFAULT'),
  };
}

export function canAccessContractCoreField(
  tenant: TenantContext,
  coreCtx: ContractCoreFieldContext,
  businessType: BizType,
  party: 'LANDLORD' | 'TENANT',
  fieldKey: string,
  selfMatch: boolean | { isCreator?: boolean; isSalesman?: boolean; isButler?: boolean } = false,
): boolean {
  const selfObj =
    typeof selfMatch === 'boolean'
      ? { isCreator: selfMatch, isSalesman: selfMatch, isButler: selfMatch }
      : selfMatch;
  return evaluateCoreFieldEffectiveAccess({
    companyCoreConfig: coreCtx.companyCoreConfig,
    positionCorePerms: coreCtx.positionCorePerms,
    businessType,
    party,
    fieldKey,
    isSuperManager: tenant.isSuperManager,
    selfMatch: selfObj,
  });
}

export async function assertMembersExistInCompany(
  tx: TenantTxClient,
  companyId: string,
  memberIds: Array<string | null | undefined>,
): Promise<void> {
  const uniqueIds = Array.from(
    new Set(memberIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)),
  );
  if (uniqueIds.length === 0) return;

  const found = await tx.companyMember.findMany({
    where: { companyId, id: { in: uniqueIds } },
    select: { id: true },
  });
  if (found.length !== uniqueIds.length) {
    throw new DomainHttpException(
      HttpStatus.NOT_FOUND,
      ERROR_CODES.NOT_FOUND,
      '指定员工不存在或不属于当前企业',
    );
  }
}

export function assertNonNegativeMoney(val: unknown, fieldName: string): string {
  if (isMaskedPlaceholder(val)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 不能写回掩码值`,
    );
  }
  const dec = toDecimal(val as string | number);
  if (dec.lt(0)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 不能为负数`,
    );
  }
  return toMoneyStr(dec);
}

export interface NormalizedTenantInput {
  isQftPayload: boolean;
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  businessType: BizType;
  contractType:
    | 'STANDARD_ELECTRONIC'
    | 'PAPER_ARCHIVE'
    | 'ENTRUST_MANAGED'
    | 'SUBLEASE_AGREEMENT'
    | 'ENTERPRISE_BULK';
  contractNature: 'NEW_SIGN' | 'RENEWAL' | 'SUBLEASE' | 'ROOM_EXCHANGE' | 'SUPPLEMENT';
  housingId: string;
  roomId: string | null;
  templateId: string | null;
  reservedCustomerId: string | null;
  tenantNature: 'PERSONAL' | 'ENTERPRISE';
  counterpartyName: string;
  counterpartyPhone: string;
  otherPhone: string | null;
  counterpartyIdType: string;
  counterpartyIdNumber: string | null;
  idAddress: string | null;
  enterpriseInfo: Record<string, unknown> | null;
  refundBank: {
    transferAccounts?: string | null;
    accountNumber?: string | null;
    transferBank?: string | null;
  } | null;
  salesmanMemberId: string | null | undefined;
  helperMemberId: string | null | undefined;
  housekeeperMemberId: string | null | undefined;
  channelDicId: string | null;
  useType: string | null;
  contractStart: string;
  contractEnd: string;
  limitYear: number;
  limitMonth: number;
  limitDay: number;
  rentPrice: string;
  priceUnit: 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY';
  depositMoney: string;
  paymentMethodCode: string;
  paymentMethodNum: number;
  beforePostpone: 'ADVANCE' | 'POSTPONE' | 'FIXED';
  advanceDay: number;
  fixedDay: number | null;
  freeRentDays: number;
  annualEscalationPct: number;
  addType: 0 | 1 | 2 | 3;
  escalationValues?: number[];
  irregularIncreaseList?: Array<{ startDate: string; endDate: string; amount: string | number }>;
  alignLandlord: boolean | undefined;
  cohabitants: Array<{
    name: string;
    phone?: string;
    idType?: string;
    idNumber?: string;
    checkTime?: string;
    moveTime?: string;
  }>;
  meterReadings?: { coldWater?: string; hotWater?: string; electricity?: string; gas?: string; remark?: string };
  remark: string | null;
  internalRemark: string | null;
  attachmentUrls: string[];
  otherInfo: Array<{ dicId?: string | null; dicName: string; infoValue: string }>;
  otherDeposits: Array<{
    dicId?: string | null;
    feeSubjectId?: string | null;
    costName: string;
    costMethod: number;
    costMoney: string | number;
    remark?: string | null;
  }>;
  qftOtherFees: Array<{
    dicId?: string | null;
    feeSubjectId?: string | null;
    costName: string;
    costMethod: number;
    costMoney: string | number;
    remark?: string | null;
  }>;
  legacyOtherFees: Array<{ feeSubjectId: string; amount: string; remark?: string }>;
  rentStages?: Array<{
    payCount: number;
    startDate: string;
    endDate: string;
    dueDate: string;
    freeRentDays: number;
    stageAmount: string;
  }>;
  applyEarnestDeduction: boolean;
  couponAmount?: string;
  generateAllStageBills?: boolean;
}

function mapRegistrationNature(
  raw: unknown,
): 'NEW_SIGN' | 'RENEWAL' | 'SUBLEASE' | 'ROOM_EXCHANGE' | 'SUPPLEMENT' {
  if (raw === 'RENEWAL' || raw === 'SUBLEASE' || raw === 'ROOM_EXCHANGE' || raw === 'SUPPLEMENT') {
    return raw;
  }
  return 'NEW_SIGN';
}

function addMonthsClampedUtc(date: Date, months: number): Date {
  const targetYear = date.getUTCFullYear();
  const targetMonthIndex = date.getUTCMonth() + months;
  const desiredDay = date.getUTCDate();
  const firstOfMonth = new Date(Date.UTC(targetYear, targetMonthIndex, 1));
  const lastDayOfMonth = new Date(
    Date.UTC(firstOfMonth.getUTCFullYear(), firstOfMonth.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(
      firstOfMonth.getUTCFullYear(),
      firstOfMonth.getUTCMonth(),
      Math.min(desiredDay, lastDayOfMonth),
    ),
  );
}

export function parseOptionalBooleanFlag(val: unknown): boolean | undefined {
  if (val === undefined || val === null) return undefined;
  return val === true || val === 'true' || val === 1;
}

export function isValidIsoDateStr(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso;
}

export function deriveLeaseTermFromDates(
  startIso: string,
  endIso: string,
): { limitYear: number; limitMonth: number; limitDay: number } {
  const start = new Date(`${startIso}T00:00:00Z`);
  const end = new Date(`${endIso}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return { limitYear: 0, limitMonth: 0, limitDay: 0 };
  }
  const endPlus1 = new Date(end.getTime() + 86_400_000);
  let totalMonths =
    (endPlus1.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    (endPlus1.getUTCMonth() - start.getUTCMonth());
  let remDays = endPlus1.getUTCDate() - start.getUTCDate();
  if (remDays < 0) {
    totalMonths = Math.max(0, totalMonths - 1);
    const anchor = addMonthsClampedUtc(start, totalMonths);
    remDays = Math.max(0, Math.round((endPlus1.getTime() - anchor.getTime()) / 86_400_000));
  }
  const limitYear = Math.floor(totalMonths / 12);
  const limitMonth = totalMonths % 12;
  return { limitYear, limitMonth, limitDay: remDays };
}

export function resolveFeeLeaseTerm(raw: Record<string, unknown>, startIso: string, endIso: string) {
  const parts = [raw.limitYear ?? 0, raw.limitMonth ?? 0, raw.limitDay ?? 0].map((value) =>
    typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN,
  );
  if (parts.every((value) => Number.isSafeInteger(value) && value >= 0)) {
    const [limitYear, limitMonth, limitDay] = parts;
    // 与弹窗快捷期限同口径：先加整月，再加天数；合同止日包含当天。
    const anchor = addMonthsClampedUtc(new Date(`${startIso}T00:00:00Z`), limitYear * 12 + limitMonth);
    if (anchor.getTime() + (limitDay - 1) * 86_400_000 === Date.parse(`${endIso}T00:00:00Z`)) {
      return { limitYear, limitMonth, limitDay };
    }
  }
  return deriveLeaseTermFromDates(startIso, endIso);
}

/** 全额支付。数值 0 必须原样保留，不能再被抬成月付。 */
export const TENANT_PAYMENT_METHOD_LUMP_SUM = 0;
/** 不规则分期。须另带分期表，不能再被抬成月付。 */
export const TENANT_PAYMENT_METHOD_IRREGULAR = -1;
/**
 * 正整数上界，与房东更新 schema 的 max(120) 对齐。
 * 全房通是否允许大于四年付（48），以及半月付 49、按天付 50 以外的档，待与全房通核对。
 */
export const TENANT_PAYMENT_METHOD_MAX = 120;

/**
 * 旧登记接口用英文码。修复前 parseInt 得到 NaN 后落到 1。
 * 这里保持同一个数字结果，不把 one_time 改成全额、也不把 quarterly 改成季付。
 */
const LEGACY_TENANT_PAYMENT_METHOD_CODES = new Set([
  'monthly',
  'quarterly',
  'half_yearly',
  'semi_annual',
  'yearly',
  'annual',
  'one_time',
]);

function invalidTenantPaymentMethod(): DomainHttpException {
  return new DomainHttpException(
    HttpStatus.BAD_REQUEST,
    ERROR_CODES.VALIDATION_ERROR,
    '缴费方式无效：须为整数。全额支付为 0，不规则分期为 -1，按月间隔为 1 到 120',
  );
}

function acceptTenantPaymentMethodNumber(value: number): number {
  if (value === TENANT_PAYMENT_METHOD_IRREGULAR || value === TENANT_PAYMENT_METHOD_LUMP_SUM) {
    return value;
  }
  if (value >= 1 && value <= TENANT_PAYMENT_METHOD_MAX) return value;
  throw invalidTenantPaymentMethod();
}

/**
 * 保留 0 与 -1。拒绝小数、非数字、前导零和超大数，不再静默改成 1。
 * 只作用于本次请求，不回写、不重算已经落库的账单。
 */
export function parseTenantPaymentMethod(raw: unknown): number {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) throw invalidTenantPaymentMethod();
    return acceptTenantPaymentMethodNumber(raw);
  }
  if (typeof raw !== 'string') throw invalidTenantPaymentMethod();
  const trimmed = raw.trim();
  if (LEGACY_TENANT_PAYMENT_METHOD_CODES.has(trimmed)) return 1;
  if (!/^-?\d+$/.test(trimmed) || String(Number(trimmed)) !== trimmed) {
    throw invalidTenantPaymentMethod();
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) throw invalidTenantPaymentMethod();
  return acceptTenantPaymentMethodNumber(parsed);
}

function assertIrregularPayListWhenRequired(paymentMethod: number, list: unknown): void {
  if (paymentMethod !== TENANT_PAYMENT_METHOD_IRREGULAR) return;
  if (Array.isArray(list) && list.length > 0) return;
  throw new DomainHttpException(
    HttpStatus.BAD_REQUEST,
    ERROR_CODES.VALIDATION_ERROR,
    '不规则分期须提供 irregularPayList',
  );
}

/**
 * 登记租客路径的证件类型必须落在 IdentityTypeCodeSchema 枚举内。
 * 与房东登记共用同一份枚举，但不改写房东登记入口。
 */
function assertTenantIdentityTypeCode(value: unknown, fieldLabel: string): string {
  const parsed = IdentityTypeCodeSchema.safeParse(value);
  if (!parsed.success) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldLabel}无效：须为 IdentityTypeCodeSchema 允许的证件类型`,
    );
  }
  return parsed.data;
}

export function isQftTenantCreatePayload(raw: Record<string, unknown>) {
  return raw.leaseStarttime !== undefined ||
    raw.leasePrice !== undefined ||
    raw.name !== undefined ||
    raw.tenantNature !== undefined ||
    raw.registrationType !== undefined;
}

export function normalizeTenantOtherDeposits(value: unknown): NormalizedTenantInput['otherDeposits'] {
  const rows = Array.isArray(value) ? value as Array<Record<string, unknown>> : [];
  return rows.map((d) => ({
    dicId: typeof d.dicId === 'string' ? d.dicId : null,
    feeSubjectId: typeof d.feeSubjectId === 'string' ? d.feeSubjectId : null,
    costName: String(d.costName ?? '其他押金'),
    costMethod: Number(d.costMethod ?? 1),
    costMoney: assertNonNegativeMoney(d.costMoney ?? '0', 'otherDeposits[].costMoney'),
    remark: typeof d.remark === 'string' ? d.remark : null,
  }));
}

export function normalizeTenantCreateInput(raw: Record<string, unknown>): NormalizedTenantInput {
  const isQftPayload = isQftTenantCreatePayload(raw);

  const rentType = raw.rentType === 'LANDLORD_PAYABLE' ? 'LANDLORD_PAYABLE' : 'TENANT_RECEIVABLE';
  const businessType = raw.businessType as BizType;
  if (!['CENTRALIZED', 'WHOLE', 'JOINT'].includes(businessType)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      'housingId 与 businessType 为必填项',
    );
  }
  const housingId = assertRequiredUuid(raw.housingId, 'housingId');
  const roomId =
    raw.roomId !== undefined && raw.roomId !== null ? assertOptionalUuid(raw.roomId, 'roomId') ?? null : null;

  const counterpartyName = String(raw.counterpartyName ?? raw.name ?? '').trim();
  const counterpartyPhone = String(raw.counterpartyPhone ?? raw.phone ?? '').trim();
  if (!counterpartyName || !counterpartyPhone) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '租客姓名与联系电话必填',
    );
  }

  const contractStart = String(raw.contractStart ?? raw.leaseStarttime ?? '').trim();
  const contractEnd = String(raw.contractEnd ?? raw.leaseEndtime ?? '').trim();
  if (!contractStart || !contractEnd) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '合同起止日期必填',
    );
  }
  if (contractEnd < contractStart) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '合同结束日期不能早于开始日期',
    );
  }

  const rawRentPrice = raw.rentPrice ?? raw.leasePrice;
  if (rawRentPrice === undefined || rawRentPrice === null || rawRentPrice === '') {
    throw new DomainHttpException(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_ERROR, '租金价格必填');
  }
  const rentPrice = assertNonNegativeMoney(rawRentPrice, 'rentPrice');
  const depositMoney = assertNonNegativeMoney(raw.depositMoney ?? '0', 'depositMoney');

  const paymentMethodCode = String(raw.paymentMethodCode ?? raw.paymentMethod ?? '1');
  const paymentMethodNum = parseTenantPaymentMethod(raw.paymentMethodCode ?? raw.paymentMethod ?? '1');

  const beforePostpone =
    raw.beforePostpone === 'POSTPONE'
      ? 'POSTPONE'
      : raw.beforePostpone === 'FIXED'
        ? 'FIXED'
        : 'ADVANCE';

  const priceUnit =
    raw.priceUnit === 'PER_SQM_MONTH' || raw.priceUnit === 'PER_HALF_MONTH' || raw.priceUnit === 'PER_DAY'
      ? raw.priceUnit
      : 'PER_MONTH';

  const rawOtherFees = Array.isArray(raw.otherFees) ? (raw.otherFees as Array<Record<string, unknown>>) : [];
  const legacyOtherFees: Array<{ feeSubjectId: string; amount: string; remark?: string }> = [];
  const qftOtherFees: NormalizedTenantInput['qftOtherFees'] = [];

  for (const f of rawOtherFees) {
    if (f.costName !== undefined && f.costMethod !== undefined) {
      qftOtherFees.push({
        dicId: typeof f.dicId === 'string' ? f.dicId : null,
        feeSubjectId: typeof f.feeSubjectId === 'string' ? f.feeSubjectId : null,
        costName: String(f.costName),
        costMethod: Number(f.costMethod),
        costMoney: assertNonNegativeMoney(f.costMoney ?? '0', `otherFees[${String(f.costName)}]`),
        remark: typeof f.remark === 'string' ? f.remark : null,
      });
    } else if (typeof f.feeSubjectId === 'string') {
      legacyOtherFees.push({
        feeSubjectId: f.feeSubjectId,
        amount: assertNonNegativeMoney(f.amount ?? '0', 'otherFees[].amount'),
        remark: typeof f.remark === 'string' ? f.remark : undefined,
      });
    }
  }

  const otherDeposits = normalizeTenantOtherDeposits(raw.otherDeposits);

  const rawStages = Array.isArray(raw.rentStages ?? raw.incomeList)
    ? ((raw.rentStages ?? raw.incomeList) as Array<Record<string, unknown>>)
    : undefined;
  const rentStages = rawStages?.map((s) => ({
    payCount: Number(s.payCount),
    startDate: String(s.startDate),
    endDate: String(s.endDate),
    dueDate: String(s.dueDate),
    freeRentDays: Number(s.freeRentDays ?? 0),
    stageAmount: assertNonNegativeMoney(s.stageAmount ?? '0', 'rentStages[].stageAmount'),
  }));
  const irregularTerms =
    Array.isArray(raw.irregularPayList) && raw.irregularPayList.length > 0 ? raw.irregularPayList : rentStages;
  assertIrregularPayListWhenRequired(paymentMethodNum, irregularTerms);

  const cohabitants = Array.isArray(raw.cohabitants)
    ? (raw.cohabitants as Array<Record<string, unknown>>).map((c) => {
        const rawIdType = typeof c.idType === 'string' ? c.idType.trim() : '';
        return {
          name: String(c.name ?? ''),
          phone: typeof c.phone === 'string' ? c.phone : undefined,
          idType: rawIdType
            ? assertTenantIdentityTypeCode(rawIdType, `同住人「${String(c.name ?? '')}」证件类型`)
            : undefined,
          idNumber: typeof c.idNumber === 'string' ? c.idNumber : undefined,
          checkTime: typeof c.checkTime === 'string' ? c.checkTime : undefined,
          moveTime: typeof c.moveTime === 'string' ? c.moveTime : undefined,
        };
      })
    : [];

  const explicitLimitYear = Number(raw.limitYear ?? 0);
  const explicitLimitMonth = Number(raw.limitMonth ?? 0);
  const explicitLimitDay = Number(raw.limitDay ?? 0);
  const hasExplicitLimit =
    (raw.limitYear !== undefined || raw.limitMonth !== undefined || raw.limitDay !== undefined) &&
    (explicitLimitYear > 0 || explicitLimitMonth > 0 || explicitLimitDay > 0);
  const derivedTerm = hasExplicitLimit
    ? { limitYear: explicitLimitYear, limitMonth: explicitLimitMonth, limitDay: explicitLimitDay }
    : deriveLeaseTermFromDates(contractStart, contractEnd);

  const rawIdentityType = raw.counterpartyIdType ?? raw.identityType;
  const counterpartyIdType = assertTenantIdentityTypeCode(
    typeof rawIdentityType === 'string' ? rawIdentityType.trim() || 'ID_CARD' : (rawIdentityType ?? 'ID_CARD'),
    '租客证件类型',
  );

  return {
    isQftPayload,
    rentType,
    businessType,
    contractType:
      raw.contractType === 'PAPER_ARCHIVE' ||
      raw.contractType === 'ENTRUST_MANAGED' ||
      raw.contractType === 'SUBLEASE_AGREEMENT' ||
      raw.contractType === 'ENTERPRISE_BULK'
        ? raw.contractType
        : 'STANDARD_ELECTRONIC',
    contractNature: mapRegistrationNature(raw.contractNature ?? raw.registrationType),
    housingId,
    roomId,
    templateId:
      raw.templateId !== undefined && raw.templateId !== null
        ? assertOptionalUuid(raw.templateId, 'templateId') ?? null
        : null,
    reservedCustomerId:
      raw.reservedCustomerId !== undefined && raw.reservedCustomerId !== null
        ? assertOptionalUuid(raw.reservedCustomerId, 'reservedCustomerId') ?? null
        : null,
    tenantNature: raw.tenantNature === 'ENTERPRISE' ? 'ENTERPRISE' : 'PERSONAL',
    counterpartyName,
    counterpartyPhone,
    otherPhone: typeof raw.otherPhone === 'string' ? raw.otherPhone.trim() || null : null,
    counterpartyIdType,
    counterpartyIdNumber:
      typeof (raw.counterpartyIdNumber ?? raw.idCard) === 'string'
        ? String(raw.counterpartyIdNumber ?? raw.idCard).trim() || null
        : null,
    idAddress: typeof raw.idAddress === 'string' ? raw.idAddress.trim() || null : null,
    enterpriseInfo:
      raw.enterpriseInfo && typeof raw.enterpriseInfo === 'object'
        ? (raw.enterpriseInfo as Record<string, unknown>)
        : null,
    refundBank:
      raw.refundBank && typeof raw.refundBank === 'object'
        ? (raw.refundBank as NormalizedTenantInput['refundBank'])
        : null,
    salesmanMemberId:
      raw.salesmanMemberId !== undefined
        ? assertOptionalUuid(raw.salesmanMemberId, 'salesmanMemberId') ?? null
        : undefined,
    helperMemberId:
      raw.helperMemberId !== undefined
        ? assertOptionalUuid(raw.helperMemberId, 'helperMemberId') ?? null
        : undefined,
    housekeeperMemberId:
      raw.housekeeperMemberId !== undefined
        ? assertOptionalUuid(raw.housekeeperMemberId, 'housekeeperMemberId') ?? null
        : undefined,
    channelDicId: typeof raw.channelDicId === 'string' ? raw.channelDicId : null,
    useType: typeof raw.useType === 'string' ? raw.useType : null,
    contractStart,
    contractEnd,
    limitYear: derivedTerm.limitYear,
    limitMonth: derivedTerm.limitMonth,
    limitDay: derivedTerm.limitDay,
    rentPrice,
    priceUnit,
    depositMoney,
    paymentMethodCode,
    paymentMethodNum,
    beforePostpone,
    advanceDay: Number(raw.advanceDay ?? 15),
    fixedDay: raw.fixedDay !== undefined && raw.fixedDay !== null ? Number(raw.fixedDay) : null,
    freeRentDays: Number(raw.freeRentDays ?? raw.giveDays ?? 0),
    annualEscalationPct: Number(raw.annualEscalationPct ?? 0),
    addType: (Number(raw.addType ?? 0) as 0 | 1 | 2 | 3) || 0,
    escalationValues: Array.isArray(raw.escalationValues)
      ? (raw.escalationValues as number[])
      : undefined,
    irregularIncreaseList: Array.isArray(raw.irregularIncreaseList)
      ? (raw.irregularIncreaseList as Array<{ startDate: string; endDate: string; amount: string | number }>)
      : undefined,
    alignLandlord: parseOptionalBooleanFlag(raw.alignLandlord),
    cohabitants,
    meterReadings:
      raw.meterReadings && typeof raw.meterReadings === 'object'
        ? (raw.meterReadings as NormalizedTenantInput['meterReadings'])
        : undefined,
    remark: typeof (raw.remark ?? raw.tenantNote) === 'string' ? String(raw.remark ?? raw.tenantNote) : null,
    internalRemark: typeof raw.internalRemark === 'string' ? raw.internalRemark : null,
    attachmentUrls: Array.isArray(raw.attachmentUrls) ? (raw.attachmentUrls as string[]) : [],
    otherInfo: Array.isArray(raw.otherInfo) ? (raw.otherInfo as NormalizedTenantInput['otherInfo']) : [],
    otherDeposits,
    qftOtherFees,
    legacyOtherFees,
    rentStages,
    applyEarnestDeduction: raw.applyEarnestDeduction !== false,
    couponAmount:
      raw.couponAmount !== undefined && raw.couponAmount !== null
        ? assertNonNegativeMoney(raw.couponAmount, 'couponAmount')
        : undefined,
    generateAllStageBills:
      raw.generateAllStageBills !== undefined ? Boolean(raw.generateAllStageBills) : undefined,
  };
}

export interface SignableReserveCustomer {
  id: string;
  demandKind: string;
  salesmanMemberId: string | null;
  sourceChannelCode: string | null;
}

/**
 * 签约预检 / 登记共用的关联客源查询：先按 CRM 客源可见范围查找，并检查客源列表同一权限码
 * `lease:housing:view`；不可见、无查看权限与不存在行统一 404，避免用「求购客源」错误透露隐藏行的类型。
 */
export async function loadSignableReserveCustomerInTx(
  tx: TenantTxClient,
  tenant: TenantContext,
  reservedCustomerId: string,
  notFoundMessage = '关联预定客户不存在',
): Promise<SignableReserveCustomer> {
  const canViewReserveCustomer =
    tenant.isSuperManager || tenant.authCodes.includes(AUTH_CODES.LEASE_HOUSING_VIEW);
  const rc = await tx.reserveCustomer.findFirst({
    where: {
      AND: [buildReserveCustomerScopeWhere(tenant), { id: reservedCustomerId, companyId: tenant.companyId }],
    },
    select: { id: true, demandKind: true, salesmanMemberId: true, sourceChannelCode: true },
  });
  if (!rc || !canViewReserveCustomer) {
    throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
  }
  if (rc.demandKind === 'BUY') {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '求购客源签约流程待采集，暂不支持走租赁签约',
    );
  }
  return rc;
}

export async function validateAndEnrichTenantPreSignInTx(
  tx: TenantTxClient,
  tenant: TenantContext,
  input: NormalizedTenantInput,
): Promise<{
  effectiveContractEnd: string;
  effectiveTerm: { limitYear: number; limitMonth: number; limitDay: number };
  resolvedChannelDicId: string | null;
  resolvedSalesmanId: string | null;
  resolvedHelperId: string | null;
  resolvedHousekeeperId: string | null;
}> {
  if (input.tenantNature === 'ENTERPRISE') {
    const compName = input.enterpriseInfo?.companyName;
    const licNo = input.enterpriseInfo?.businessLicenseNo;
    if (!String(compName ?? '').trim() || !String(licNo ?? '').trim()) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '企业租客必须填写企业名称与营业执照号',
      );
    }
  }

  for (const co of input.cohabitants) {
    if (co.checkTime && co.moveTime && co.moveTime < co.checkTime) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `同住人(${co.name})搬离时间(moveTime)不能早于入住时间(checkTime)`,
      );
    }
  }

  await assertMembersExistInCompany(tx, tenant.companyId, [
    input.salesmanMemberId,
    input.helperMemberId,
    input.housekeeperMemberId,
  ]);

  let resolvedChannelDicId = input.channelDicId;
  let resolvedSalesmanId =
    input.salesmanMemberId !== undefined ? input.salesmanMemberId : tenant.memberId;
  const resolvedHelperId =
    input.helperMemberId !== undefined ? input.helperMemberId : null;
  const resolvedHousekeeperId =
    input.housekeeperMemberId !== undefined ? input.housekeeperMemberId : tenant.memberId;

  if (input.reservedCustomerId) {
    const rc = await loadSignableReserveCustomerInTx(
      tx,
      tenant,
      input.reservedCustomerId,
      '关联预定客户不存在或不在当前可见范围内',
    );
    if (!resolvedChannelDicId && rc.sourceChannelCode) {
      resolvedChannelDicId = rc.sourceChannelCode;
    }
    if (input.salesmanMemberId === undefined && rc.salesmanMemberId) {
      resolvedSalesmanId = rc.salesmanMemberId;
    }
  }

  let effectiveContractEnd = input.contractEnd;
  let effectiveTerm = { limitYear: input.limitYear, limitMonth: input.limitMonth, limitDay: input.limitDay };

  if (input.rentType === 'TENANT_RECEIVABLE') {
    const pHash = hmacBlindIndex(input.counterpartyPhone);
    const idHash = input.counterpartyIdNumber ? hmacBlindIndex(input.counterpartyIdNumber) : null;
    const blacklisted = await tx.tenantBlacklist.findFirst({
      where: {
        isActive: true,
        OR: [{ phoneHash: pHash }, ...(idHash ? [{ idNoHash: idHash }] : [])],
      },
    });
    if (blacklisted) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        `租客已被列入企业黑名单 (${blacklisted.personName})：${blacklisted.reason}`,
      );
    }

    if (!input.roomId) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'roomId is required for TENANT_RECEIVABLE contract',
      );
    }
    const room = await tx.room.findFirst({
      where: { id: input.roomId, deletedAt: null },
      include: {
        housing: {
          include: {
            contractTreaties: {
              where: {
                deletedAt: null,
                rentType: 'LANDLORD_PAYABLE',
                contractStatus: { notIn: ['TERMINATED', 'SETTLED_CLOSED'] },
              },
              orderBy: { contractEnd: 'desc' },
              take: 1,
            },
          },
        },
      },
    });
    if (!room) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Room not found');
    }
    if (room.isFrozen) {
      throw new DomainHttpException(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, '房源已冻结，禁止签约');
    }

    const activeRoomContracts = await tx.contractTreaty.findMany({
      where: {
        roomId: room.id,
        rentType: 'TENANT_RECEIVABLE',
        deletedAt: null,
        contractStatus: { in: ['ACTIVE', 'CHECKING_OUT'] },
      },
      select: { id: true },
    });
    const existingActive = activeRoomContracts[0] ?? null;
    const checkoutEntityIds = Array.from(
      new Set([
        room.id,
        ...(room.activeContractId ? [room.activeContractId] : []),
        ...activeRoomContracts.map((c) => c.id),
      ]),
    );

    const [pendingCheckoutReqs, pendingCheckoutApprovals, rules] = await Promise.all([
      tx.checkoutSubleaseRequest.count({
        where: {
          companyId: tenant.companyId,
          roomId: room.id,
          status: { in: ['PENDING', 'IN_REVIEW', 'IN_PROGRESS', 'APPROVED'] },
        },
      }),
      tx.approvalInstance.count({
        where: {
          companyId: tenant.companyId,
          bizScene: 'TENANT_CHECKOUT',
          bizEntityId: { in: checkoutEntityIds },
          auditStatus: { in: ['PENDING', 'IN_REVIEW'] },
        },
      }),
      tx.businessRuleConfig.findMany({
        where: {
          companyId: tenant.companyId,
          ruleDomain: { in: ['AUDIT_GATE', 'CRM_PROTECT', 'RENTAL_DEFAULT'] },
          ruleKey: {
            in: [
              'contract_gates',
              'tenant_age_limit',
              `rental_defaults:${input.businessType}`,
              'rental_defaults:ALL',
              'qft_lease_preferences',
            ],
          },
        },
        select: {
          scopeType: true,
          scopeId: true,
          ruleDomain: true,
          businessType: true,
          ruleKey: true,
          rulePayload: true,
        },
      }),
    ]);

    if (existingActive) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        'Room already holds an active tenant contract',
      );
    }
    if (pendingCheckoutReqs > 0 || pendingCheckoutApprovals > 0 || room.treatCheckOut) {
      throw new DomainHttpException(
        HttpStatus.CONFLICT,
        ERROR_CODES.CONFLICT,
        '房间存在退租中或待审批退租单，禁止签约',
      );
    }

    const gatePayload = (rules.find((r) => r.ruleDomain === 'AUDIT_GATE')?.rulePayload || {}) as {
      requirePropertyVerifyBeforeSign?: boolean;
    };
    if (gatePayload.requirePropertyVerifyBeforeSign) {
      const verified = await tx.propertyVerifyRecord.findFirst({
        where: {
          companyId: tenant.companyId,
          OR: [{ roomId: room.id }, { houseCode: room.houseCode }],
          verifyStatus: { in: ['VERIFIED', 'FILED'] },
        },
        select: { id: true },
      });
      if (!verified) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          '企业已开启核验后签约门禁(requirePropertyVerifyBeforeSign)，请先完成房源核验',
        );
      }
    }

    const rentalEntries = rules
      .filter((r) => r.ruleDomain === 'RENTAL_DEFAULT')
      .map((r) => ({
        scopeType: r.scopeType as ScopeTier,
        scopeId: r.scopeId,
        ruleKey: r.ruleKey,
        businessType: r.businessType,
        rulePayload: (r.rulePayload && typeof r.rulePayload === 'object' ? r.rulePayload : {}) as Record<string, unknown>,
      }));
    const resolvedRental = resolveEffectiveRules(rentalEntries, {
      companyId: tenant.companyId,
      storeId: room.storeId,
      businessType: input.businessType,
    });
    const rentalMap = new Map(resolvedRental.map((r) => [r.ruleKey, r.effectiveValue]));
    const rentalPayload: Record<string, unknown> = {
      ...(rentalMap.get('qft_lease_preferences') ?? {}),
      ...(rentalMap.get('rental_defaults:ALL') ?? {}),
      ...(rentalMap.get(`rental_defaults:${input.businessType}`) ?? {}),
    };

    const crmAgeRule = rules.find((r) => r.ruleDomain === 'CRM_PROTECT' && r.ruleKey === 'tenant_age_limit');
    const crmAgePayload = (crmAgeRule?.rulePayload || {}) as Record<string, unknown>;
    const ageLimitEnabled =
      rentalPayload.tenantAgeLimitStatus !== undefined
        ? Boolean(rentalPayload.tenantAgeLimitStatus)
        : Boolean(crmAgePayload.tenantAgeLimitStatus);
    const minAge = Number(
      rentalPayload.tenantAgeLimitLessValue ??
        rentalPayload.minAge ??
        crmAgePayload.tenantAgeLimitLessValue ??
        crmAgePayload.minAge ??
        18,
    );
    const maxAge = Number(
      rentalPayload.tenantAgeLimitGreaterValue ??
        rentalPayload.maxAge ??
        crmAgePayload.tenantAgeLimitGreaterValue ??
        crmAgePayload.maxAge ??
        70,
    );

    if (ageLimitEnabled && input.counterpartyIdNumber) {
      const ageRes = validateTenantAgeLimit({
        idCard: input.counterpartyIdNumber,
        identityType: input.counterpartyIdType,
        tenantAgeLimitStatus: true,
        minAge: Number.isFinite(minAge) ? minAge : 18,
        maxAge: Number.isFinite(maxAge) ? maxAge : 70,
        referenceDate: input.contractStart,
      });
      if (!ageRes.valid) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          ageRes.reason || '租客年龄不符合企业限制',
        );
      }
    }

    const landlordContract = room.housing.contractTreaties[0] ?? null;
    if (landlordContract) {
      const hostingEndTime = landlordContract.contractEnd.toISOString().slice(0, 10);
      if (input.alignLandlord) {
        const aligned = alignLandlordEndDate({
          leaseStarttime: input.contractStart,
          leaseEndtime: effectiveContractEnd,
          hostingEndTime,
          alignToLandlord: true,
        });
        if (!aligned.valid) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            aligned.message || `房东合同到期日(${hostingEndTime})不能早于租客合同开始日(${input.contractStart})`,
          );
        }
        if (aligned.alignedEndDate !== effectiveContractEnd) {
          effectiveTerm = deriveLeaseTermFromDates(input.contractStart, aligned.alignedEndDate);
        }
        effectiveContractEnd = aligned.alignedEndDate;
      } else if (
        effectiveContractEnd > hostingEndTime &&
        (input.isQftPayload || input.alignLandlord === false)
      ) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `租客合同到期日(${effectiveContractEnd})不能晚于房东合同到期日(${hostingEndTime})`,
        );
      }
    }
  }

  // Validate payment method vs lease term for QFT otherFees using post-alignment lease term
  if (input.qftOtherFees.length > 0) {
    for (const fee of input.qftOtherFees) {
      const check = validatePaymentMethodAgainstLeaseTerm({
        costMethod: fee.costMethod,
        costMoney: fee.costMoney,
        ...effectiveTerm,
      });
      if (!check.valid) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          check.message || `杂费(${fee.costName})周期不能长于租期`,
        );
      }
    }
  }

  return {
    effectiveContractEnd,
    effectiveTerm,
    resolvedChannelDicId,
    resolvedSalesmanId,
    resolvedHelperId,
    resolvedHousekeeperId,
  };
}

export function previewQftTenantSchedule(
  raw: Record<string, unknown>,
  earnestDeduction: string,
  insideAreaSqm: string | null,
  requireFullTerm = false,
) {
  const leaseStarttime = String(raw.leaseStarttime ?? raw.contractStart ?? '').trim();
  const leaseEndtime = String(raw.leaseEndtime ?? raw.contractEnd ?? '').trim();
  if (
    !leaseStarttime ||
    !leaseEndtime ||
    !isValidIsoDateStr(leaseStarttime) ||
    !isValidIsoDateStr(leaseEndtime)
  ) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '合同起止日期格式无效，需为有效的 YYYY-MM-DD',
    );
  }
  if (leaseEndtime < leaseStarttime) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '合同结束日期不能早于开始日期',
    );
  }

  let result: ReturnType<typeof previewTenantReceivableBillsQft>;
  try {
    const leasePrice = assertNonNegativeMoney(raw.leasePrice ?? raw.rentPrice ?? '0', 'leasePrice');
    const depositMoney = assertNonNegativeMoney(raw.depositMoney ?? '0', 'depositMoney');
    const paymentMethod = parseTenantPaymentMethod(raw.paymentMethod ?? raw.paymentMethodCode ?? '1');
    const irregularSource = raw.irregularPayList ?? raw.incomeList;
    const irregularPayList = Array.isArray(irregularSource)
      ? (irregularSource as TenantBillPreviewInput['irregularPayList'])
      : undefined;
    assertIrregularPayListWhenRequired(paymentMethod, irregularPayList);
    const couponAmount =
      raw.couponAmount !== undefined && raw.couponAmount !== null
        ? assertNonNegativeMoney(raw.couponAmount, 'couponAmount')
        : '0.00';

    const previewInput: TenantBillPreviewInput = {
      leaseStarttime,
      leaseEndtime,
      limitYear: raw.limitYear !== undefined ? Number(raw.limitYear) : undefined,
      limitMonth: raw.limitMonth !== undefined ? Number(raw.limitMonth) : undefined,
      limitDay: raw.limitDay !== undefined ? Number(raw.limitDay) : undefined,
      leasePrice,
      priceUnit:
        raw.priceUnit === 'PER_SQM_MONTH' || raw.priceUnit === 'PER_HALF_MONTH' || raw.priceUnit === 'PER_DAY'
          ? raw.priceUnit
          : 'PER_MONTH',
      insideAreaSqm,
      depositMoney,
      paymentMethod,
      beforePostpone:
        raw.beforePostpone === 'POSTPONE'
          ? 'POSTPONE'
          : raw.beforePostpone === 'FIXED'
            ? 'FIXED'
            : 'ADVANCE',
      advanceDay: Number(raw.advanceDay ?? 15),
      fixedDay: raw.fixedDay !== undefined && raw.fixedDay !== null ? Number(raw.fixedDay) : null,
      giveDays: Number(raw.giveDays ?? raw.freeRentDays ?? 0),
      addType: (Number(raw.addType ?? 0) as 0 | 1 | 2 | 3) || 0,
      escalationValues: Array.isArray(raw.escalationValues) ? (raw.escalationValues as number[]) : undefined,
      irregularIncreaseList: Array.isArray(raw.irregularIncreaseList)
        ? (raw.irregularIncreaseList as TenantBillPreviewInput['irregularIncreaseList'])
        : undefined,
      otherDeposits: Array.isArray(raw.otherDeposits)
        ? (raw.otherDeposits as TenantBillPreviewInput['otherDeposits'])
        : undefined,
      otherFees: Array.isArray(raw.otherFees)
        ? (raw.otherFees as TenantBillPreviewInput['otherFees'])
        : undefined,
      earnestDeduction,
      couponAmount,
      irregularPayList,
    };

    result = previewTenantReceivableBillsQft(previewInput, requireFullTerm);
  } catch (err) {
    if (err instanceof DomainHttpException) throw err;
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      err instanceof Error ? err.message : '账单试算参数校验失败',
    );
  }
  return {
    totalStages: result.stages.length,
    billsToGenerateCount: result.stages.length,
    // 押金单独立一行，不计入房租期数；前端预览把它放在第一行。
    depositBill: result.depositBill,
    totalAmount: result.totalReceivable,
    totalRentAmount: result.totalRent,
    depositAmount: result.totalDeposit,
    otherDepositsTotal: result.totalOtherDeposits,
    otherFeesTotal: result.totalOtherFees,
    earnestDeduction: result.appliedEarnestDeduction,
    couponDeduction: result.appliedCouponAmount,
    totalReceivable: result.totalReceivable,
    stages: result.stages.map((s) => {
      const rawNet = toDecimal(s.grossRent)
        .minus(toDecimal(s.freeRentDeduction))
        .minus(toDecimal(s.earnestDeduction))
        .minus(toDecimal(s.couponDeduction));
      return {
        ...s,
        willGenerateBill: true,
        grossRentAmount: s.grossRent,
        netRentAmount: toMoneyStr(rawNet.lt(0) ? toDecimal(0) : rawNet),
        earnestDeducted: s.earnestDeduction,
        couponDeducted: s.couponDeduction,
        otherFeesAmount: s.otherFeeAdd,
        stageTotalAmount: s.netPayableOrReceivable,
      };
    }),
    incomeList: result.stages,
  };
}

export interface TenantPreviewMoneyVisibility {
  rentVisible: boolean;
  depositVisible: boolean;
  receivableVisible: boolean;
}

const STAGE_RENT_MONEY_KEYS = [
  'grossRent',
  'grossRentAmount',
  'netRentAmount',
  'freeRentDeduction',
  'repairDeduction',
  'otherFeeAdd',
  'otherFeeDeduct',
  'otherFeesAmount',
  'earnestDeduction',
  'earnestDeducted',
  'couponDeduction',
  'couponDeducted',
] as const;

const STAGE_DEPOSIT_MONEY_KEYS = ['depositAmount'] as const;
const STAGE_RECEIVABLE_MONEY_KEYS = ['netPayableOrReceivable', 'stageTotalAmount'] as const;
const SUMMARY_RENT_KEYS = [
  'totalRent',
  'totalRentAmount',
  'otherFeesTotal',
  'earnestDeduction',
  'couponDeduction',
] as const;
const SUMMARY_DEPOSIT_KEYS = ['depositAmount', 'totalDeposit', 'otherDepositsTotal'] as const;
const SUMMARY_RECEIVABLE_KEYS = ['totalAmount', 'totalReceivable'] as const;

function hideMoneyField(record: Record<string, unknown>, key: string): void {
  if (!(key in record)) return;
  const current = record[key];
  if (typeof current !== 'string' && typeof current !== 'number') return;
  record[key] = redactMoney(current, false);
}

function isPositivePlainMoney(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0;
  if (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value)) return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
}

/** 预览里只要有一笔正数押金，应收汇总就要同时受押金权限约束。 */
export function tenantPreviewHasDepositSignal(preview: Record<string, unknown>): boolean {
  const candidates: unknown[] = [preview.depositAmount, preview.totalDeposit];
  const depositBill = preview.depositBill;
  if (depositBill && typeof depositBill === 'object' && !Array.isArray(depositBill)) {
    candidates.push((depositBill as Record<string, unknown>).amount);
  }
  if (Array.isArray(preview.stages)) {
    for (const stage of preview.stages) {
      if (stage && typeof stage === 'object') {
        candidates.push((stage as Record<string, unknown>).depositAmount);
      }
    }
  }
  return candidates.some(isPositivePlainMoney);
}

/**
 * 只改返回给调用方的预览副本。全部可见时返回原对象，金额字符串保持原样。
 * 任一汇总不可见时整笔遮蔽，不把可见行加出来。
 */
export function redactTenantReceivablePreview<T extends Record<string, unknown>>(
  preview: T,
  visibility: TenantPreviewMoneyVisibility,
): T {
  if (visibility.rentVisible && visibility.depositVisible && visibility.receivableVisible) {
    return preview;
  }
  const next = structuredClone(preview) as Record<string, unknown>;
  const depositBill = next.depositBill;
  if (depositBill && typeof depositBill === 'object' && !Array.isArray(depositBill)) {
    if (!visibility.depositVisible || !visibility.receivableVisible) {
      hideMoneyField(depositBill as Record<string, unknown>, 'amount');
    }
  }
  for (const listKey of ['stages', 'incomeList'] as const) {
    const list = next[listKey];
    if (!Array.isArray(list)) continue;
    for (const stage of list) {
      if (!stage || typeof stage !== 'object') continue;
      const row = stage as Record<string, unknown>;
      if (!visibility.rentVisible) {
        for (const key of STAGE_RENT_MONEY_KEYS) hideMoneyField(row, key);
        if (Array.isArray(row.otherFeeItems)) {
          for (const item of row.otherFeeItems) {
            if (item && typeof item === 'object') hideMoneyField(item as Record<string, unknown>, 'amount');
          }
        }
      }
      if (!visibility.depositVisible) {
        for (const key of STAGE_DEPOSIT_MONEY_KEYS) hideMoneyField(row, key);
      }
      if (!visibility.receivableVisible) {
        for (const key of STAGE_RECEIVABLE_MONEY_KEYS) hideMoneyField(row, key);
      }
    }
  }
  const hiddenSummary = redactAggregate([{ amount: '0.00', visible: false }]);
  if (!visibility.rentVisible) {
    for (const key of SUMMARY_RENT_KEYS) {
      if (key in next) next[key] = hiddenSummary;
    }
  }
  if (!visibility.depositVisible) {
    for (const key of SUMMARY_DEPOSIT_KEYS) {
      if (key in next) next[key] = hiddenSummary;
    }
  }
  if (!visibility.receivableVisible) {
    for (const key of SUMMARY_RECEIVABLE_KEYS) {
      if (key in next) next[key] = hiddenSummary;
    }
  }
  return next as T;
}

import { cancelRoomCreditPostApprovals } from '../../common/work-order-finance.helper';
import { randomUUID } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import {
  ContractRentStageInputSchema,
  PayOtherFeeRowSchema,
  AUTH_CODES,
  ERROR_CODES,
  normalizeCoreField3BizMatrix,
  type CoreField3BizMatrix,
} from '@mengine/contracts';
import type { z } from 'zod';
import type { Prisma, TenantTxClient } from '@mengine/database';
import {
  automaticallySignedContract,
  buildRoomDataScopeWhere,
  NEW_CONTRACT_LIFECYCLE_VERSION,
  computeTotalVacancyDays,
  defaultcomputedRentFree,
  encryptPii,
  evaluateCoreFieldEffectiveAccess,
  evaluateFieldPermissions,
  hmacBlindIndex,
  maskBankAccount,
  maskPersonName,
  maskPhone,
  previewLandlordPayableBills,
  resolveLandlordPayableAllocationWindow,
  splitBillingPeriodsQft,
  computeStageDueDateQft,
  decryptPii,
  displayLandlordRentStageAmounts,
  grossRentFromLegacyNetPayable,
  LANDLORD_RENT_STAGE_AMOUNT_KIND_GROSS,
  coerceStoredOtherFeeRows,
  landlordPayableStageAdjustments,
  toDecimal,
  type LandlordPayableAdjustmentTerms,
  toMoneyStr,
  type LandlordBillPreviewInput,
} from '@mengine/domain-rules';
import { assertHousingOperationalInScope, resolveAllowedStoreIds } from '../../common/data-scope.helper';
import { DomainHttpException } from '../../common/http-envelope';
import { appendAuditLog, appendOutboxEvent } from '../../common/outbox.service';
import type { TenantContext } from '../../common/tenant.context';
import { assertWorkStoreWritable, defaultWorkStoreId, workStoreWhere } from '../../common/work-context';
import type { TenantPrismaService } from '../../common/tenant-prisma.service';
import {
  assertNoMaskedValue,
  assertOptionalUuid,
  assertRequiredUuid,
  containsMaskMarkerDeep,
} from '../../common/zod-validation.pipe';
import { enqueueContractSignAudit, loadContractAuditGates } from '../contract/contract-audit.helper';
import { assertMembersInCompany, type BizType } from './property-staff.service';
import { getRoomEarnestDeductionBasisInTx } from './earnest-deposit.helper';
import { lockRoomDeliveryAssets } from './room-delivery-assets';
import { parseHostingBillPeriodIndex } from './hosting-bill-term';
import {
  encryptAdditionalOwnerRows,
  ensureOwnerRowKeys,
  maskIdCard,
  mergeAdditionalOwnerRows,
} from './property-owner-rows';

const LANDLORD_EXPEND_PREVIEW_AMOUNT_MASK = '***';

/** Period rent stored on ContractRentStage (excludes deposit; repair lives in preview/bills). */
function landlordExpendStageRentAmount(stage: { payCount: number; grossRent: string }): string {
  return toMoneyStr(stage.grossRent);
}

function requireStoredPayCount(row: Record<string, unknown>, index: number): number {
  const raw = row.payCount;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) {
    return raw;
  }
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 1) return parsed;
  }
  throw new DomainHttpException(
    HttpStatus.BAD_REQUEST,
    ERROR_CODES.VALIDATION_ERROR,
    `irregularPayConfig[${index}].payCount 无法解析为从 1 开始的整数`,
  );
}

function coerceLandlordOtherFees(raw: unknown): LandlordPayableAdjustmentTerms['coverWithdraw'] {
  return coerceStoredOtherFeeRows(raw);
}

function readRentStageAmountKind(extras: unknown): string | null {
  if (!extras || typeof extras !== 'object' || Array.isArray(extras)) return null;
  const kind = (extras as Record<string, unknown>).rentStageAmountKind;
  return typeof kind === 'string' ? kind : null;
}

function withGrossRentStageKind(extras: unknown): Prisma.InputJsonValue {
  const base =
    extras && typeof extras === 'object' && !Array.isArray(extras)
      ? { ...(extras as Record<string, unknown>) }
      : {};
  return { ...base, rentStageAmountKind: LANDLORD_RENT_STAGE_AMOUNT_KIND_GROSS };
}

function optionalNonNegativeInt(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor(parsed));
}

function storedLandlordAdjustmentTerms(contract: {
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
    hostingStartTime: formatDateOnly(contract.contractStart)!,
    hostingEndTime: formatDateOnly(contract.contractEnd)!,
    depositMoney: toMoneyStr(contract.depositMoney),
    extendType: contract.repairPlanType,
    extendRepairAmount: contract.repairPlanAmount != null ? toMoneyStr(contract.repairPlanAmount) : '0.00',
    coverWithdraw: coerceLandlordOtherFees(contract.otherExpensesSnapshot),
    withdraw: coerceLandlordOtherFees(contract.withdrawTermsSnapshot),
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

function billNetByPayCount(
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

type ContractRentStageInput = z.infer<typeof ContractRentStageInputSchema>;

type LandlordDepositBill = {
  name: '缴纳押金';
  startDate: string;
  endDate: string;
  dueDate: string;
  amount: string;
};

type LandlordExpendPreviewPayload = ReturnType<typeof previewLandlordPayableBills> & {
  annualFreeRentDays?: number[];
  extendedEndDate?: string | null;
  expendBillList?: ReturnType<typeof previewLandlordPayableBills>['stages'];
  /** 房东押金独立一张应付单；仅押金 > 0 时生成（0 押金实测无押金单）。推断，待核。 */
  depositBill?: LandlordDepositBill | null;
};

/**
 * 房东侧全房通口径：账期改链式切分、应付日第 1 期取起日；押金从第 1 期拆成独立应付单。
 * 金额/递增/免租仍沿用 previewLandlordPayableBills 的结果。
 */
export function applyLandlordQftPreview(
  result: ReturnType<typeof previewLandlordPayableBills>,
  input: LandlordBillPreviewInput,
): ReturnType<typeof previewLandlordPayableBills> & { depositBill: LandlordDepositBill | null } {
  // 有前置免租/免租分配时，账期从分配窗口起点开始；押金单仍覆盖整份合同。
  const allocationWindow = resolveLandlordPayableAllocationWindow({
    hostingStartTime: input.hostingStartTime,
    hostingEndTime: input.hostingEndTime,
    freeRentType: input.freeRentType ?? 0,
    externalPreFreeRentDays: input.externalPreFreeRentDays,
    freeRentYear: input.freeRentYear,
    freeRentMonth: input.freeRentMonth,
    freeRentDay: input.freeRentDay,
  });
  const periods =
    input.paymentMethod === -1
      ? []
      : splitBillingPeriodsQft(allocationWindow.allocationStart, allocationWindow.allocationEnd, input.paymentMethod);
  // 账期期数与旧预览期数对不上时直接拒绝，不再回落到旧账期起止（与落库 buildLandlordStagesQft 一致）。
  if (input.paymentMethod !== -1 && result.stages.length > 0 && periods.length !== result.stages.length) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `房东分期账期划分不一致：splitBillingPeriodsQft=${periods.length} 期，预览=${result.stages.length} 期（paymentMethod=${input.paymentMethod}），期数对不上`,
    );
  }
  const beforePostpone = input.beforePostpone ?? 'ADVANCE';
  const advanceDay = input.advanceDay ?? 5;
  const stages = result.stages.map((stage, idx) => {
    const period = periods.length === result.stages.length ? periods[idx] : undefined;
    const startDate = period?.startDate ?? stage.startDate;
    const endDate = period?.endDate ?? stage.endDate;
    return {
      ...stage,
      startDate,
      endDate,
      dueDate:
        input.paymentMethod === -1
          ? stage.dueDate
          : computeStageDueDateQft(idx + 1, startDate, beforePostpone, advanceDay, input.fixedDay ?? null),
    };
  });

  const depositAmount = toDecimal(input.depositMoney ?? '0');
  const depositBill: LandlordDepositBill | null = depositAmount.gt(0)
    ? {
        name: '缴纳押金',
        startDate: input.hostingStartTime,
        endDate: input.hostingEndTime,
        dueDate: input.hostingStartTime,
        amount: toMoneyStr(depositAmount),
      }
    : null;

  const stagesWithoutDeposit = depositBill
    ? stages.map((stage) => {
        const dep = toDecimal(stage.depositAmount);
        if (!dep.gt(0)) return stage;
        const net = toDecimal(stage.netPayableOrReceivable).minus(dep);
        return {
          ...stage,
          depositAmount: '0.00',
          netPayableOrReceivable: toMoneyStr(net.isNegative() ? toDecimal(0) : net),
        };
      })
    : stages;

  return {
    ...result,
    stages: stagesWithoutDeposit,
    // 汇总仍含押金，与总应付一致；分期账单之和 = 总应付 - 押金。
    totalDeposit: toMoneyStr(depositAmount),
    depositBill,
  };
}

/** 房东押金独立账单：sourceType 仍为 CONTRACT_CYCLE，不关联 contractRentStage.generatedBillId。 */
async function createLandlordDepositBillInTx(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    storeId: string;
    housingId: string;
    roomId: string | null;
    contractId: string;
    counterpartyName: string;
    addressSnapshot: string;
    houseCodeSnapshot: string;
    salesmanMemberId: string | null;
    helperMemberId: string | null;
    butlerMemberId: string | null;
    depositBill: LandlordDepositBill;
  },
): Promise<string | null> {
  if (!toDecimal(input.depositBill.amount).gt(0)) return null;
  const depositSubj = await tx.feeSubject.findFirst({ where: { groupCode: '121', subjectCode: 'deposit' } });
  if (!depositSubj) return null;
  const tradeDate = parseIsoDate(input.depositBill.dueDate, 'depositBill.dueDate');
  const bill = await tx.financeBill.create({
    data: {
      companyId: input.companyId,
      billCode: buildRandomCode('LDB'),
      storeId: input.storeId,
      housingId: input.housingId,
      roomId: input.roomId,
      contractId: input.contractId,
      sourceType: 'CONTRACT_CYCLE',
      tradeDirection: 'PAYABLE',
      counterpartyType: 'LANDLORD',
      counterpartyName: input.counterpartyName.slice(0, 120),
      propertyAddressSnapshot: input.addressSnapshot.slice(0, 255),
      houseCodeSnapshot: input.houseCodeSnapshot,
      billTerm: '押金',
      billPeriodStart: parseIsoDate(input.depositBill.startDate, 'depositBill.startDate'),
      billPeriodEnd: parseIsoDate(input.depositBill.endDate, 'depositBill.endDate'),
      tradeDate,
      receivableAmount: input.depositBill.amount,
      realAmount: '0.00',
      debtAmount: input.depositBill.amount,
      billStatus: 'PENDING',
      salesmanMemberId: input.salesmanMemberId,
      helperMemberId: input.helperMemberId,
      butlerMemberId: input.butlerMemberId,
    },
  });
  await tx.financeBillItem.create({
    data: {
      companyId: input.companyId,
      billId: bill.id,
      billItemCode: buildRandomCode('LDMX'),
      feeSubjectId: depositSubj.id,
      level1Code: depositSubj.groupCode,
      level2Code: depositSubj.subjectCode,
      tradeDirection: 'PAYABLE',
      itemTradeDate: tradeDate,
      periodStart: parseIsoDate(input.depositBill.startDate, 'depositBill.startDate'),
      periodEnd: parseIsoDate(input.depositBill.endDate, 'depositBill.endDate'),
      amount: input.depositBill.amount,
      costBearingParty: 'COMPANY',
    },
  });
  return bill.id;
}

function maskLandlordExpendPreviewAmounts(
  preview: LandlordExpendPreviewPayload,
  canViewPrice: boolean,
  canViewDeposit: boolean,
): LandlordExpendPreviewPayload {
  const canViewComposite = canViewPrice && canViewDeposit;
  const maskRent = (value: string) => (canViewPrice ? value : LANDLORD_EXPEND_PREVIEW_AMOUNT_MASK);
  const maskDeposit = (value: string) => (canViewDeposit ? value : LANDLORD_EXPEND_PREVIEW_AMOUNT_MASK);
  const maskComposite = (value: string) =>
    canViewComposite ? value : LANDLORD_EXPEND_PREVIEW_AMOUNT_MASK;
  const mapStage = (stage: LandlordExpendPreviewPayload['stages'][number]) => {
    const isFirstPeriod = stage.payCount === 1;
    const stageNet = stage.netPayableOrReceivable;
    return {
      ...stage,
      stageAmount: isFirstPeriod ? maskComposite(stageNet) : maskRent(stageNet),
      grossRentAmount: maskRent(stage.grossRent),
      grossRent: maskRent(stage.grossRent),
      netPayableOrReceivable: isFirstPeriod
        ? maskComposite(stage.netPayableOrReceivable)
        : maskRent(stage.netPayableOrReceivable),
      freeRentDeduction: maskRent(stage.freeRentDeduction),
      repairDeduction: maskRent(stage.repairDeduction),
      depositAmount: maskDeposit(stage.depositAmount),
      otherFeeAdd: maskRent(stage.otherFeeAdd),
      otherFeeDeduct: maskRent(stage.otherFeeDeduct),
      earnestDeduction: maskRent(stage.earnestDeduction),
      couponDeduction: maskRent(stage.couponDeduction),
    };
  };
  const stages = preview.stages.map(mapStage);
  return {
    ...preview,
    totalRent: maskRent(preview.totalRent),
    totalDeposit: maskDeposit(preview.totalDeposit),
    totalPayable: maskComposite(preview.totalPayable),
    totalFreeRentDeduction: maskRent(preview.totalFreeRentDeduction),
    totalRepairDeduction: maskRent(preview.totalRepairDeduction),
    totalOtherAdd: maskRent(preview.totalOtherAdd),
    totalOtherDeduct: maskRent(preview.totalOtherDeduct),
    stages,
    expendBillList: (preview.expendBillList ?? stages).map(mapStage),
    depositBill: preview.depositBill
      ? { ...preview.depositBill, amount: maskDeposit(preview.depositBill.amount) }
      : null,
  };
}

/** 客户端不可伪造的内部开关；若出现在 body 中应在入口剥离。 */
export const PROJECT_SAVE_ONLY_BODY_KEY = '__projectSaveOnly';

function parsePaymentMethodFromBody(rawInput: Record<string, unknown>): number {
  return rawInput.paymentMethod !== undefined && rawInput.paymentMethod !== null
    ? parseStrictInt(rawInput.paymentMethod, 'paymentMethod', { min: -1, max: 120 })
    : 1;
}

function assertOwnerPiiWritable(owner: Record<string, unknown>, label: string): void {
  assertNoMaskedValue(owner.ownerName, `${label}姓名`);
  assertNoMaskedValue(owner.ownerPhone, `${label}电话`);
  assertNoMaskedValue(owner.ownerIdCard, `${label}证件号`);
  assertNoMaskedValue(owner.ownerPhoneEncrypted, `${label}电话密文`);
  assertNoMaskedValue(owner.ownerIdCardEncrypted, `${label}证件号密文`);
}

function assertLandlordPiiWritable(rawInput: Record<string, unknown>): void {
  assertNoMaskedValue(rawInput.landlordName, '房东姓名/名称');
  assertNoMaskedValue(rawInput.landlordPhone, '房东电话');
  assertNoMaskedValue(rawInput.landlordIdCard, '房东证件号');
  if (rawInput.payeeAccount && typeof rawInput.payeeAccount === 'object') {
    const pa = rawInput.payeeAccount as Record<string, unknown>;
    assertNoMaskedValue(pa.transferAccounts, '收款户名');
    assertNoMaskedValue(pa.accountNumber, '收款银行卡号');
    assertNoMaskedValue(pa.transferBank, '收款开户行');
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
  if (rawInput.ownershipInfo && typeof rawInput.ownershipInfo === 'object') {
    const oi = rawInput.ownershipInfo as Record<string, unknown>;
    assertOwnerPiiWritable(oi, '产权人');
    assertNoMaskedValue(oi.certNo, '产权证件号');
    assertNoMaskedValue(oi.parcelRightNo, '产权权利号');
    if (Array.isArray(oi.additionalOwners)) {
      oi.additionalOwners.forEach((row, idx) => {
        if (!row || typeof row !== 'object') return;
        assertOwnerPiiWritable(row, `其他产权人${idx + 1}`);
      });
    }
  }
}

export function assertRegistrationBodyHasNoMaskedPlaceholders(
  rawInput: Record<string, unknown>,
  phase: string,
): void {
  if (containsMaskMarkerDeep(rawInput)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${phase}请求体包含脱敏掩码字符（*），不可提交脱敏占位符`,
    );
  }
  assertLandlordPiiWritable(rawInput);
}

export function stripUntrustedRegistrationBodyFlags(rawInput: Record<string, unknown>): Record<string, unknown> {
  const withoutSaveOnly = Object.prototype.hasOwnProperty.call(rawInput, PROJECT_SAVE_ONLY_BODY_KEY)
    ? (() => {
        const { [PROJECT_SAVE_ONLY_BODY_KEY]: _ignored, ...rest } = rawInput;
        return rest;
      })()
    : rawInput;
  const paymentMethod = parsePaymentMethodFromBody(withoutSaveOnly);
  if (paymentMethod === -1) {
    return withoutSaveOnly;
  }
  const { expendBillList: _expendIgnored, ...rest } = withoutSaveOnly;
  return rest;
}

export type RegisterOrCreateHousingOptions = {
  projectSaveOnly?: boolean;
  /** 集中式「保存并结束」后续登：在既有项目上建房并依草稿生成房东合同 */
  finalizeExistingHousingId?: string;
};

const PROJECT_DRAFT_VERSION = 1;

type ProjectRegistrationDraft = {
  version: number;
  incompleteProject?: boolean;
  trustType?: string;
  hostingContractTerms?: Record<string, unknown>;
  roomTypesConfig?: unknown[];
  materializedAt?: string;
  finalizedContractId?: string;
  finalizedAt?: string;
};

function parseProjectRegistrationDraft(raw: unknown): ProjectRegistrationDraft | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as ProjectRegistrationDraft;
  if (d.version !== PROJECT_DRAFT_VERSION) return null;
  return d;
}

/** 租属托管草稿/继续登记补填条款字段（与 buildHostingContractTermsDraft 一致） */
const HOSTING_CONTRACT_TERMS_DRAFT_KEYS = [
  'hostingStartTime',
  'hostingEndTime',
  'joePrice',
  'ownerFloorPrice',
  'depositMoney',
  'paymentMethod',
  'beforePostpone',
  'advanceDay',
  'advanceDays',
  'fixedDay',
  'priceUnit',
  'freeRentType',
  'freeRentYear',
  'freeRentMonth',
  'freeRentDay',
  'annualFreeRentDays',
  'irregularFreeRentList',
  'externalPreFreeRentDays',
  'addType',
  'escalationType',
  'escalationValues',
  'irregularIncreaseList',
  'extendType',
  'extendLeaseDay',
  'extendRepairAmount',
  'limitYear',
  'limitMonth',
  'limitDay',
  'contractType',
  'templateId',
  'coverWithdraw',
  'withdraw',
  'partners',
  'contractRemark',
] as const;

function buildHostingContractTermsDraft(rawInput: Record<string, unknown>): Record<string, unknown> {
  const terms: Record<string, unknown> = {};
  for (const key of HOSTING_CONTRACT_TERMS_DRAFT_KEYS) {
    if (rawInput[key] !== undefined) {
      terms[key] = rawInput[key];
    }
  }
  return terms;
}

function buildProjectRegistrationDraft(
  rawInput: Record<string, unknown>,
  trustType: string,
): ProjectRegistrationDraft {
  const draft: ProjectRegistrationDraft = {
    version: PROJECT_DRAFT_VERSION,
    incompleteProject: true,
    trustType,
    roomTypesConfig: Array.isArray(rawInput.roomTypes) ? (rawInput.roomTypes as unknown[]) : [],
  };
  if (trustType === 'LEASED_FROM_LANDLORD') {
    draft.hostingContractTerms = buildHostingContractTermsDraft(rawInput);
  }
  return draft;
}

const FINALIZE_PROJECT_NOT_FOUND = '房源不存在';

/** 继续登记请求可补填草稿缺失项；草稿已有值优先，空串/0.00/脱敏不覆盖。 */
const FINALIZE_HOSTING_TERM_KEYS = new Set<string>([
  ...HOSTING_CONTRACT_TERMS_DRAFT_KEYS,
  'landlordPhone',
  'landlordName',
  'landlordIdCard',
  'landlordIdType',
  'contactType',
  'enterpriseInfo',
  'payeeAccount',
  'ownershipInfo',
  'partners',
  'coverWithdraw',
  'withdraw',
  'attachmentUrls',
  'contractRemark',
  'internalRemark',
  'deliveryItems',
  'utilityCardNumbers',
  'salesmanMemberId',
  'helperMemberId',
  'butlerMemberId',
  'channelDicId',
]);

function supplementValueRejectedByMask(_key: string, val: unknown): boolean {
  return containsMaskMarkerDeep(val);
}

export function assertFocusAddHousingPermission(tenant: TenantContext): void {
  if (tenant.isSuperManager) return;
  if (!tenant.authCodes.includes(AUTH_CODES.FOCUS_ADD_HOUSING)) {
    throw new DomainHttpException(
      HttpStatus.FORBIDDEN,
      ERROR_CODES.FORBIDDEN,
      '缺少集中式登记项目权限(focus_add_housing)',
    );
  }
}

function assertCentralizedIrregularPaymentRejected(
  rawInput: Record<string, unknown>,
  phase: '保存并结束' | '继续登记',
): void {
  if (rawInput.businessType !== 'CENTRALIZED') return;
  const paymentMethod = parsePaymentMethodFromBody(rawInput);
  if (paymentMethod !== -1) return;
  throw new DomainHttpException(
    HttpStatus.BAD_REQUEST,
    ERROR_CODES.VALIDATION_ERROR,
    `集中式项目${phase}暂不支持不规则付款(paymentMethod=-1)；「集中式支持不规则分期，对齐全房通」列入后续迭代`,
  );
}

function normalizeRawIrregularPayRow(row: Record<string, unknown>): Record<string, unknown> {
  const dueDate =
    row.dueDate ??
    row.payDate ??
    row.startDate;
  const grossRent = row.grossRent ?? row.grossRentAmount;
  const stageAmount = grossRent != null && grossRent !== '' ? grossRent : (row.stageAmount ?? row.amount);
  return {
    payCount: row.payCount,
    startDate: row.startDate,
    endDate: row.endDate,
    dueDate,
    freeRentDays: row.freeRentDays ?? 0,
    stageAmount,
    ...(grossRent != null && grossRent !== '' ? { grossRentAmount: grossRent } : {}),
  };
}

type IrregularStageHostingBounds = {
  hostingStartTime?: string;
  hostingEndTime?: string;
};

function addDaysToIsoDate(iso: string, days: number): string {
  const d = parseIsoDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return formatDateOnly(d)!;
}

function parseContractRentStageInputs(
  rawList: unknown[],
  fieldLabel: string,
  hosting?: IrregularStageHostingBounds,
): ContractRentStageInput[] {
  const out: ContractRentStageInput[] = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const raw = rawList[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `${fieldLabel}[${i}] 必须为对象`,
      );
    }
    const parsed = ContractRentStageInputSchema.safeParse(
      normalizeRawIrregularPayRow(raw as Record<string, unknown>),
    );
    if (!parsed.success) {
      const msg = parsed.error.issues.map((iss) => iss.message).join('; ');
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `不规则付款分期${fieldLabel}[${i}] 无效: ${msg}`,
      );
    }
    out.push(parsed.data);
  }
  validateIrregularStageContinuity(out, fieldLabel, hosting);
  out.sort((a, b) => a.payCount - b.payCount);
  return out;
}

function validateIrregularStageContinuity(
  stages: ContractRentStageInput[],
  fieldLabel: string,
  hosting?: IrregularStageHostingBounds,
): void {
  if (stages.length === 0) return;
  const sorted = [...stages].sort((a, b) => a.payCount - b.payCount);
  for (let i = 0; i < sorted.length; i += 1) {
  const cur = sorted[i];
    if (cur.payCount !== i + 1) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `${fieldLabel} 期次必须从 1 连续递增`,
      );
    }
    if (cur.endDate < cur.startDate) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `${fieldLabel}[${i}] 结束日期不能早于开始日期`,
      );
    }
    if (i > 0) {
      const prev = sorted[i - 1];
      const expectedStart = addDaysToIsoDate(prev.endDate, 1);
      if (cur.startDate !== expectedStart) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          `${fieldLabel}[${i}] 起期须为上一期结束日次日(${expectedStart})`,
        );
      }
    }
  }
  if (hosting?.hostingStartTime && sorted[0].startDate !== hosting.hostingStartTime) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldLabel} 首期开始日须与托管开始日(${hosting.hostingStartTime})一致`,
    );
  }
  if (hosting?.hostingEndTime && sorted[sorted.length - 1].endDate !== hosting.hostingEndTime) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldLabel} 末期结束日须与托管结束日(${hosting.hostingEndTime})一致`,
    );
  }
}

function resolveIrregularPayTermsFromInput(
  rawInput: Record<string, unknown>,
  options?: { required?: boolean; paymentMethod?: number },
): LandlordBillPreviewInput['irregularPayList'] | undefined {
  const paymentMethod =
    options?.paymentMethod !== undefined ? options.paymentMethod : parsePaymentMethodFromBody(rawInput);
  if (paymentMethod !== -1) return undefined;
  const irregular = Array.isArray(rawInput.irregularPayList) ? rawInput.irregularPayList : null;
  const expend = Array.isArray(rawInput.expendBillList) ? rawInput.expendBillList : null;
  const rawList =
    irregular && irregular.length > 0 ? irregular : expend && expend.length > 0 ? expend : null;
  if (!rawList || rawList.length === 0) {
    if (options?.required === false) return undefined;
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '不规则付款(paymentMethod=-1)须提供 irregularPayList 或 expendBillList 分期条款',
    );
  }
  if (containsMaskMarkerDeep(rawList)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '不规则付款分期含非法掩码，不可作为登记依据',
    );
  }
  const label = irregular && irregular.length > 0 ? 'irregularPayList' : 'expendBillList';
  const hostingStartRaw =
    rawInput.hostingStartTime ?? rawInput.contractStart ?? rawInput.leaseStarttime;
  const hostingEndRaw = rawInput.hostingEndTime ?? rawInput.contractEnd ?? rawInput.leaseEndtime;
  const hostingStart =
    typeof hostingStartRaw === 'string' && hostingStartRaw.trim() ? hostingStartRaw.trim() : undefined;
  const hostingEnd =
    typeof hostingEndRaw === 'string' && hostingEndRaw.trim() ? hostingEndRaw.trim() : undefined;
  const hosting =
    hostingStart && hostingEnd ? { hostingStartTime: hostingStart, hostingEndTime: hostingEnd } : undefined;
  return parseContractRentStageInputs(rawList, label, hosting);
}

function normalizeStoredIrregularPayTerms(
  stored: unknown[] | undefined,
  terms: LandlordPayableAdjustmentTerms,
): LandlordBillPreviewInput['irregularPayList'] | undefined {
  if (!stored || stored.length === 0) return undefined;
  const pending: Array<{
    row: Record<string, unknown>;
    payCount: number;
    startDate: string;
    endDate: string;
    dueDate: string;
  }> = [];
  for (let i = 0; i < stored.length; i += 1) {
    const raw = stored[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const payCount = requireStoredPayCount(row, i);
    const startDate = row.startDate;
    const endDate = row.endDate;
    if (typeof startDate !== 'string' || !startDate.trim() || typeof endDate !== 'string' || !endDate.trim()) {
      continue;
    }
    const dueDate =
      typeof row.dueDate === 'string' && row.dueDate.trim()
        ? row.dueDate
        : typeof row.payDate === 'string' && row.payDate.trim()
          ? row.payDate
          : startDate;
    pending.push({ row, payCount, startDate: startDate.trim(), endDate: endDate.trim(), dueDate });
  }
  if (pending.length === 0) return undefined;
  pending.sort((a, b) => a.payCount - b.payCount);
  const adjustments = landlordPayableStageAdjustments(
    pending.map((p) => ({ payCount: p.payCount, startDate: p.startDate, endDate: p.endDate })),
    terms,
  );
  const rows: Record<string, unknown>[] = [];
  pending.forEach((p, idx) => {
    const { row, payCount, startDate, endDate, dueDate } = p;
    const grossPreferred = row.grossRent ?? row.grossRentAmount;
    let stageAmount: unknown =
      grossPreferred != null && grossPreferred !== ''
        ? grossPreferred
        : row.stageAmount ?? row.amount;
    if (
      (stageAmount == null || stageAmount === '') &&
      row.netPayableOrReceivable != null &&
      row.netPayableOrReceivable !== ''
    ) {
      const adj = adjustments[idx]!;
      const depositAmount =
        row.depositAmount != null && String(row.depositAmount).trim() !== ''
          ? toMoneyStr(row.depositAmount)
          : adj.depositAmount;
      stageAmount = grossRentFromLegacyNetPayable({
        netPayableOrReceivable: String(row.netPayableOrReceivable),
        depositAmount,
        repairDeduction: adj.repairDeduction,
        otherFeeAdd: adj.otherFeeAdd,
        otherFeeDeduct: adj.otherFeeDeduct,
      });
    }
    if (stageAmount == null || stageAmount === '') return;
    rows.push({
      payCount,
      startDate,
      endDate,
      dueDate,
      freeRentDays: row.freeRentDays ?? 0,
      stageAmount,
    });
  });
  if (rows.length === 0) return undefined;
  try {
    return parseContractRentStageInputs(rows, 'irregularPayConfig');
  } catch {
    return undefined;
  }
}

/** 与 requireStoredPayCount 同一口径，但失败时不抛错，留给「整份保留」分支。 */
function canParseStoredPayCount(row: Record<string, unknown>): boolean {
  const raw = row.payCount;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) return true;
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    return Number.isSafeInteger(parsed) && parsed >= 1;
  }
  return false;
}

/**
 * 只有每一行都能转成毛租时才返回新配置。
 * 缺起止日、坏期号或任何一行转换失败都返回 undefined，调用方必须保留原 irregularPayConfig，不得打 GROSS。
 * 继续登记不调用本函数：新合同按登记当时的毛租写入，不回推旧净额。
 */
function tryConvertEveryStoredIrregularRow(
  stored: unknown[] | undefined,
  terms: LandlordPayableAdjustmentTerms,
): LandlordBillPreviewInput['irregularPayList'] | undefined {
  if (!stored || stored.length === 0) return undefined;
  for (const raw of stored) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const row = raw as Record<string, unknown>;
    const startDate = row.startDate;
    const endDate = row.endDate;
    if (
      !canParseStoredPayCount(row) ||
      typeof startDate !== 'string' ||
      !startDate.trim() ||
      typeof endDate !== 'string' ||
      !endDate.trim()
    ) {
      return undefined;
    }
  }
  const normalized = normalizeStoredIrregularPayTerms(stored, terms);
  if (!normalized || normalized.length !== stored.length) return undefined;
  return normalized;
}

/**
 * 与登记接口的 PayOtherFeeRowSchema 同一口径。
 * 写入快照用解析后的整行，保留 dicId、feeSubjectId、remark。
 * 比较回推基础只看 costName、costMethod、costMoney，备注不改变应付。
 * 沿用 #15 的校验：null 或非数组返回 400。
 */
function requireLandlordFeeSnapshot(raw: unknown, fieldName: string) {
  if (!Array.isArray(raw)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须为数组`,
    );
  }
  return raw.map((item, index) => {
    const parsed = PayOtherFeeRowSchema.safeParse(item);
    if (!parsed.success) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `${fieldName}[${index}] 不合法：costName 须为字符串，costMethod 须为整数，costMoney 须为非负金额`,
      );
    }
    return parsed.data;
  });
}

/** 已落库的旧快照只用于比较。非法旧值不抛错，避免一次无关更新把合同卡死。 */
function canonicalLandlordFeeSignature(raw: unknown): string {
  if (!Array.isArray(raw) || raw.length === 0) return '[]';
  const rows: Array<{ costName: string; costMethod: number; costMoney: string }> = [];
  for (const item of raw) {
    const parsed = PayOtherFeeRowSchema.safeParse(item);
    if (!parsed.success) return JSON.stringify(coerceLandlordOtherFees(raw) ?? []);
    rows.push({
      costName: parsed.data.costName,
      costMethod: parsed.data.costMethod,
      costMoney: parsed.data.costMoney,
    });
  }
  return JSON.stringify(rows);
}


function isWeakMoneySupplement(val: unknown): boolean {
  if (val === undefined || val === null) return true;
  if (typeof val === 'string' && !val.trim()) return true;
  const normalized =
    typeof val === 'string' || typeof val === 'number'
      ? assertNonNegative(val, 'money')
      : null;
  return normalized === '0.00';
}

function isFinalizeSupplementValueUsable(key: string, val: unknown): boolean {
  if (val === undefined || val === null) return false;
  if (supplementValueRejectedByMask(key, val)) return false;
  if (key === 'joePrice' || key === 'ownerFloorPrice' || key === 'depositMoney') {
    if (isWeakMoneySupplement(val)) return false;
  }
  if (typeof val === 'string' && !val.trim()) return false;
  return true;
}

function mergeDraftWithFinalizeSupplement(
  draft: ProjectRegistrationDraft | null,
  supplement: Record<string, unknown>,
): Record<string, unknown> {
  if (containsMaskMarkerDeep(supplement)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '继续登记补丁含非法掩码，不可提交脱敏占位符',
    );
  }
  const merged: Record<string, unknown> = draft?.hostingContractTerms
    ? { ...draft.hostingContractTerms }
    : {};
  for (const [key, val] of Object.entries(supplement)) {
    if (!FINALIZE_HOSTING_TERM_KEYS.has(key)) continue;
    if (!isFinalizeSupplementValueUsable(key, val)) continue;
  if (merged[key] === undefined || merged[key] === null) {
      merged[key] = val;
    }
  }
  return merged;
}

function pickFinalizeSupplement(rawInput: Record<string, unknown>): Record<string, unknown> {
  const supplement: Record<string, unknown> = { roomTypes: rawInput.roomTypes };
  for (const key of FINALIZE_HOSTING_TERM_KEYS) {
    if (rawInput[key] !== undefined) supplement[key] = rawInput[key];
  }
  return supplement;
}

function assertFinalizeRequestProjectFieldsAbsentOrMatch(
  housing: {
    businessType: string;
    trustType: string;
    houseCode: string;
    storeId: string;
    communityId: string;
    landlordNature: string | null;
    totalAreaSqm: Prisma.Decimal | null;
  },
  rawInput: Record<string, unknown>,
): void {
  const assertMatch = (field: string, expected: string | null | undefined) => {
    if (rawInput[field] === undefined || rawInput[field] === null) return;
    const req = String(rawInput[field]).trim();
    const exp = String(expected ?? '').trim();
    if (req && exp && req !== exp) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `继续登记不接受与项目不一致的 ${field}`,
      );
    }
  };
  assertMatch('businessType', housing.businessType);
  assertMatch('houseCode', housing.houseCode);
  assertMatch('storeId', housing.storeId);
  assertMatch('communityId', housing.communityId);
  assertMatch('landlordNature', housing.landlordNature ?? 'PERSONAL');
  if (rawInput.insideAreaSqm !== undefined && rawInput.insideAreaSqm !== null) {
    const req =
      assertNonNegative(rawInput.insideAreaSqm, 'insideAreaSqm') ??
      String(rawInput.insideAreaSqm).trim();
    const exp = housing.totalAreaSqm ? toMoneyStr(housing.totalAreaSqm) : '';
    if (req && exp && req !== exp) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '继续登记不接受与项目不一致的 insideAreaSqm',
      );
    }
  }
}

function parseFinalizeCentralizedRoomSeeds(
  rawInput: Record<string, unknown>,
  defaultPricingAmount: string,
): Array<{
  roomNumber: string;
  roomTypeName: string | null;
  pricingAmount: string;
  lowPriceAmount: string | null;
  insideAreaSqm: string | null;
  floorNumber: number | null;
  orientation: string | null;
  salesmanMemberId: string | null;
  helperMemberId: string | null;
  butlerMemberId: string | null;
  roomButlerMemberId: string | null;
}> {
  if (!Array.isArray(rawInput.roomTypes) || rawInput.roomTypes.length === 0) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '继续登记须提供非空的 roomTypes',
    );
  }
  const seeds: Array<{
    roomNumber: string;
    roomTypeName: string | null;
    pricingAmount: string;
    lowPriceAmount: string | null;
    insideAreaSqm: string | null;
    floorNumber: number | null;
    orientation: string | null;
    salesmanMemberId: string | null;
    helperMemberId: string | null;
    butlerMemberId: string | null;
    roomButlerMemberId: string | null;
  }> = [];
  for (const rt of rawInput.roomTypes as Array<Record<string, unknown>>) {
    const rtName = String(rt.roomTypeName ?? '标准间');
    const rtPrice =
      assertNonNegative(rt.pricingAmount ?? defaultPricingAmount, 'roomTypes[].pricingAmount') ??
      defaultPricingAmount;
    const rtArea =
      rt.insideAreaSqm !== undefined && rt.insideAreaSqm !== null
        ? assertNonNegative(rt.insideAreaSqm, 'roomTypes[].insideAreaSqm') ?? null
        : null;
    const numbers = Array.isArray(rt.roomNumbers) ? (rt.roomNumbers as unknown[]) : [];
    if (numbers.length === 0) continue;
    for (const num of numbers) {
      const numStr = String(num).trim();
      if (!numStr) continue;
      seeds.push({
        roomNumber: numStr,
        roomTypeName: rtName,
        pricingAmount: rtPrice,
        lowPriceAmount: null,
        insideAreaSqm: rtArea,
        floorNumber: null,
        orientation: null,
        salesmanMemberId: null,
        helperMemberId: null,
        butlerMemberId: null,
        roomButlerMemberId: null,
      });
    }
  }
  if (seeds.length === 0) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      '继续登记须在 roomTypes 中配置至少 1 个房间号',
    );
  }
  return seeds;
}

function assertRequiredRegistrationMoney(val: unknown, field: string): string {
  if (val === undefined || val === null) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `继续登记缺少必填金额 ${field}`,
    );
  }
  if (typeof val === 'string' && !val.trim()) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `继续登记缺少必填金额 ${field}`,
    );
  }
  const parsed = assertNonNegative(val, field);
  if (parsed === undefined || parsed === null) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `继续登记缺少必填金额 ${field}`,
    );
  }
  return parsed;
}

function buildFinalizeProjectBackedInput(
  housing: {
    businessType: string;
    trustType: string;
    storeId: string;
    communityId: string;
    houseCode: string;
    doorNumber: string | null;
    landlordNature: string | null;
    landlordName: string | null;
    groupId: string | null;
    totalAreaSqm: Prisma.Decimal | null;
    ownerFloorPrice: Prisma.Decimal | null;
    floorNumber: number | null;
    salesmanMemberId: string | null;
    helperMemberId: string | null;
    butlerMemberId: string | null;
  },
  mergedTerms: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...mergedTerms,
    businessType: housing.businessType,
    trustType: housing.trustType,
    storeId: housing.storeId,
    communityId: housing.communityId,
    houseCode: housing.houseCode,
    doorNumber: housing.doorNumber ?? housing.houseCode,
    landlordNature: housing.landlordNature ?? 'PERSONAL',
    landlordName: housing.landlordName,
    groupId: housing.groupId,
    insideAreaSqm:
      housing.totalAreaSqm !== null && housing.totalAreaSqm !== undefined
        ? toMoneyStr(housing.totalAreaSqm)
        : mergedTerms.insideAreaSqm,
    ownerFloorPrice:
      housing.ownerFloorPrice !== null && housing.ownerFloorPrice !== undefined
        ? toMoneyStr(housing.ownerFloorPrice)
        : mergedTerms.ownerFloorPrice ?? mergedTerms.joePrice,
    floorNumber: housing.floorNumber,
    salesmanMemberId: housing.salesmanMemberId,
    helperMemberId: housing.helperMemberId,
    butlerMemberId: housing.butlerMemberId,
  };
}

function isCentralizedRegistrationComplete(
  housing: { trustType: string; businessType: string; rooms: unknown[] },
  draft: ProjectRegistrationDraft | null,
  existingContract: { id: string } | null,
): boolean {
  if (housing.rooms.length === 0) return false;
  const registrationFinalized =
    !draft?.incompleteProject ||
    Boolean(draft?.finalizedAt) ||
    Boolean(draft?.finalizedContractId);
  if (!registrationFinalized) return false;
  if (housing.trustType === 'SELF_OWNED' && housing.businessType === 'CENTRALIZED') return true;
  return Boolean(existingContract);
}

async function buildIdempotentCentralizedRegistrationResult(
  tx: TenantTxClient,
  tenant: TenantContext,
  earlyHousing: {
    id: string;
    storeId: string;
    groupId: string | null;
    communityId: string;
    businessType: string;
    trustType: string;
    houseCode: string;
    doorNumber: string | null;
    huxing: string | null;
    ownerFloorPrice: Prisma.Decimal | null;
    salesmanMemberId: string | null;
    helperMemberId: string | null;
    butlerMemberId: string | null;
    version: number;
    rooms: Array<{
      id: string;
      roomNumber: string;
      roomTypeName: string | null;
      pricingAmount: Prisma.Decimal;
    }>;
  },
  existingContract: { id: string } | null,
): Promise<Record<string, unknown>> {
  const payableBills = existingContract
    ? await tx.financeBill.count({
        where: {
          contractId: existingContract.id,
          deletedAt: null,
          tradeDirection: 'PAYABLE',
        },
      })
    : 0;
  const perms = evaluateFieldPermissions(tenant);
  return {
    id: earlyHousing.id,
    storeId: earlyHousing.storeId,
    groupId: earlyHousing.groupId,
    communityId: earlyHousing.communityId,
    businessType: earlyHousing.businessType,
    trustType: earlyHousing.trustType,
    houseCode: earlyHousing.houseCode,
    doorNumber: earlyHousing.doorNumber,
    huxing: earlyHousing.huxing,
    ownerFloorPrice:
      perms.viewHouseJoePrice && earlyHousing.ownerFloorPrice
        ? toMoneyStr(earlyHousing.ownerFloorPrice)
        : null,
    salesmanMemberId: earlyHousing.salesmanMemberId,
    helperMemberId: earlyHousing.helperMemberId,
    butlerMemberId: earlyHousing.butlerMemberId,
    roomCount: earlyHousing.rooms.length,
    rooms: earlyHousing.rooms.map((r) => ({
      id: r.id,
      roomNumber: r.roomNumber,
      roomTypeName: r.roomTypeName,
      pricingAmount: toMoneyStr(r.pricingAmount),
    })),
    landlordContractId: existingContract?.id ?? null,
    billCount: payableBills,
    version: earlyHousing.version,
    idempotent: true,
  };
}

export interface CoreFieldAccessContext {
  companyCoreConfig: CoreField3BizMatrix;
  positionCorePerms: CoreField3BizMatrix;
}

export async function loadCoreFieldAccessContext(
  tx: TenantTxClient,
  companyId: string,
  positionId: string | null | undefined,
): Promise<CoreFieldAccessContext> {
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

  const companyCoreConfig = normalizeCoreField3BizMatrix(companyRule?.rulePayload, 'ALL_TRUE');
  const positionCorePerms = normalizeCoreField3BizMatrix(position?.corePermissions, 'COMPANY_DEFAULT');

  return { companyCoreConfig, positionCorePerms };
}

export function canAccessCoreField(
  tenant: TenantContext,
  coreCtx: CoreFieldAccessContext,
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

function parseIsoDate(value: string, fieldName = 'date'): Date {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 日期格式无效: ${value}`,
    );
  }
  return parsed;
}

function formatDateOnly(date: Date | null | undefined): string | null {
  if (!date) return null;
  return date.toISOString().slice(0, 10);
}

function parseStrictInt(
  raw: unknown,
  fieldName: string,
  opts: { min: number; max: number },
): number {
  if (
    typeof raw === 'boolean' ||
    raw === null ||
    raw === undefined ||
    Array.isArray(raw) ||
    typeof raw === 'object'
  ) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须为 ${opts.min}-${opts.max} 的整数`,
    );
  }
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `${fieldName} 必须为 ${opts.min}-${opts.max} 的整数`,
      );
    }
    num = Number(trimmed);
  } else {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须为 ${opts.min}-${opts.max} 的整数`,
    );
  }
  if (!Number.isSafeInteger(num) || num < opts.min || num > opts.max) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须为 ${opts.min}-${opts.max} 的整数`,
    );
  }
  return num;
}

function parseStrictFiniteNumber(
  raw: unknown,
  fieldName: string,
  opts?: { min?: number; max?: number },
): number {
  if (
    typeof raw === 'boolean' ||
    raw === null ||
    raw === undefined ||
    Array.isArray(raw) ||
    typeof raw === 'object'
  ) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须为有效数字`,
    );
  }
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || !/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `${fieldName} 必须为有效数字`,
      );
    }
    num = Number(trimmed);
  } else {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须为有效数字`,
    );
  }
  if (!Number.isFinite(num)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须为有效数字`,
    );
  }
  if (opts?.min !== undefined && num < opts.min) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 不能小于 ${opts.min}`,
    );
  }
  if (opts?.max !== undefined && num > opts.max) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 不能大于 ${opts.max}`,
    );
  }
  return num;
}

function parseStrictDateStr(raw: unknown, fieldName: string): string {
  if (typeof raw !== 'string') {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 日期格式无效，需为 YYYY-MM-DD`,
    );
  }
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 日期格式无效，需为 YYYY-MM-DD`,
    );
  }
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 不是有效的日历日期`,
    );
  }
  return trimmed;
}

function assertNonNegative(val: unknown, fieldName: string): string | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'boolean' || Array.isArray(val) || typeof val === 'object') {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须为非负数字`,
    );
  }
  if (typeof val === 'string' && val.trim() === '') return undefined;
  let dec: ReturnType<typeof toDecimal>;
  try {
    dec = toDecimal(val as string | number);
  } catch {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 必须为有效非负数字`,
    );
  }
  if (!dec.isFinite() || dec.lt(0)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `${fieldName} 不能为负数`,
    );
  }
  return toMoneyStr(dec);
}

function validateAndNormalizeIrregularFreeRentList(
  raw: unknown,
): Array<{ startDate: string; endDate: string; freeRentDays: number }> {
  if (!Array.isArray(raw)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      'irregularFreeRentList 必须为数组',
    );
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `irregularFreeRentList[${idx}] 格式无效`,
      );
    }
    const rec = item as Record<string, unknown>;
    const startDate = parseStrictDateStr(rec.startDate, `irregularFreeRentList[${idx}].startDate`);
    const endDate = parseStrictDateStr(rec.endDate, `irregularFreeRentList[${idx}].endDate`);
    if (endDate < startDate) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `irregularFreeRentList[${idx}] 免租结束日期不能早于开始日期`,
      );
    }
    const freeRentDays = parseStrictInt(rec.freeRentDays, `irregularFreeRentList[${idx}].freeRentDays`, {
      min: 0,
      max: 3650,
    });
    return { startDate, endDate, freeRentDays };
  });
}

function validateAndNormalizeIrregularIncreaseList(
  raw: unknown,
): Array<{ startDate: string; endDate: string; amount: string }> {
  if (!Array.isArray(raw)) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      'irregularIncreaseList 必须为数组',
    );
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `irregularIncreaseList[${idx}] 格式无效`,
      );
    }
    const rec = item as Record<string, unknown>;
    const startDate = parseStrictDateStr(rec.startDate, `irregularIncreaseList[${idx}].startDate`);
    const endDate = parseStrictDateStr(rec.endDate, `irregularIncreaseList[${idx}].endDate`);
    if (endDate < startDate) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `irregularIncreaseList[${idx}] 递增结束日期不能早于开始日期`,
      );
    }
    if (
      rec.amount === undefined ||
      rec.amount === null ||
      (typeof rec.amount === 'string' && rec.amount.trim() === '')
    ) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        `irregularIncreaseList[${idx}].amount 不能为空`,
      );
    }
    const amount = assertNonNegative(rec.amount, `irregularIncreaseList[${idx}].amount`)!;
    return { startDate, endDate, amount };
  });
}

function normalizeExtendType(val: unknown): 1 | 2 | 3 | 4 | 5 | null {
  if (val === undefined || val === null || val === '') return null;
  const num = parseStrictInt(val, 'extendType', { min: 1, max: 5 });
  return num as 1 | 2 | 3 | 4 | 5;
}

function validateAndNormalizeExtendPlan(
  rawExtendType: unknown,
  rawExtendLeaseDay: unknown,
  rawExtendRepairAmount: unknown,
): {
  extendType: 1 | 2 | 3 | 4 | 5 | null;
  extendLeaseDay: number;
  extendRepairAmount: string;
} {
  const extendType = normalizeExtendType(rawExtendType);
  let extendLeaseDay =
    rawExtendLeaseDay !== undefined && rawExtendLeaseDay !== null && rawExtendLeaseDay !== ''
      ? parseStrictInt(rawExtendLeaseDay, 'extendLeaseDay', { min: 0, max: 3650 })
      : 0;
  let extendRepairAmount =
    rawExtendRepairAmount !== undefined && rawExtendRepairAmount !== null && rawExtendRepairAmount !== ''
      ? assertNonNegative(rawExtendRepairAmount, 'extendRepairAmount') ?? '0.00'
      : '0.00';

  if (extendType === 2) {
    if (extendLeaseDay <= 0) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '延租方案(extendType=2)必须填写大于0的延租天数(extendLeaseDay)',
      );
    }
    extendRepairAmount = '0.00';
  } else if (extendType === 3 || extendType === 5) {
    if (!toDecimal(extendRepairAmount).gt(0)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '扣款维修方案(extendType=3/5)必须填写大于0的维修金额(extendRepairAmount)',
      );
    }
    extendLeaseDay = 0;
  } else {
    extendLeaseDay = 0;
    extendRepairAmount = '0.00';
  }

  return { extendType, extendLeaseDay, extendRepairAmount };
}

function computeCalendarYearsSpan(startIso: string, endIso: string): number {
  const s = new Date(`${startIso}T00:00:00Z`);
  const e = new Date(`${endIso}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s) return 1;
  let years = 1;
  while (years < 100) {
    const next = new Date(Date.UTC(s.getUTCFullYear() + years, s.getUTCMonth(), s.getUTCDate()));
    if (next > e) break;
    years += 1;
  }
  return years;
}

export async function assertHousingInScope(
  tx: TenantTxClient,
  tenant: TenantContext,
  housing: {
    id: string;
    storeId: string;
    groupId: string | null;
    salesmanMemberId: string | null;
    helperMemberId: string | null;
    butlerMemberId: string | null;
    creatorMemberId: string | null;
  },
  notFoundMessage = '房源不存在或超出可见范围',
): Promise<void> {
  const { storeId } = workStoreWhere(tenant);
  if (storeId && (typeof storeId === 'string' ? storeId !== housing.storeId : !storeId.in.includes(housing.storeId))) {
    throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
  }
  if (tenant.isSuperManager || tenant.dataRange === 'COMPANY') return;

  const totalRoomCount = await tx.room.count({
    where: { housingId: housing.id, deletedAt: null },
  });
  if (totalRoomCount > 0) {
    const scopeWhere = buildRoomDataScopeWhere(tenant) as Prisma.RoomWhereInput;
    const accessibleCount = await tx.room.count({
      where: { AND: [workStoreWhere(tenant), scopeWhere, { housingId: housing.id }] },
    });
    if (accessibleCount === 0) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
    }
    return;
  }

  const p = tenant.visibleRangePolicy;
  const isSelfRelated =
    housing.salesmanMemberId === tenant.memberId ||
    housing.helperMemberId === tenant.memberId ||
    housing.butlerMemberId === tenant.memberId ||
    housing.creatorMemberId === tenant.memberId;

  const allowedStores = tenant.primaryVisibleStoreIds ?? resolveAllowedStoreIds(tenant) ?? [];
  const inPrimaryStore = allowedStores.includes(housing.storeId);
  const inWhitelistedGroup = !!housing.groupId && !!tenant.primaryVisibleStoreIds && p.canSeeStoreGroupIds.includes(housing.groupId);
  if (tenant.dataRange === 'SELF') {
    if (inPrimaryStore && isSelfRelated) return;
  } else if (tenant.dataRange === 'GROUP') {
    const allowedGroups = Array.from(
      new Set([...(tenant.groupId ? [tenant.groupId] : []), ...(p.canSeeStoreGroupIds || [])]),
    );
    if (
      (inPrimaryStore || inWhitelistedGroup) &&
      ((housing.groupId && allowedGroups.includes(housing.groupId)) || isSelfRelated)
    ) {
      return;
    }
  } else if (tenant.dataRange === 'STORE' || tenant.dataRange === 'CITY') {
    if (inPrimaryStore || inWhitelistedGroup || isSelfRelated) return;
  }

  throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, notFoundMessage);
}

function normalizeMode(raw: unknown): 'UPDATE' | 'PERFECT' {
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'perfect') {
    return 'PERFECT';
  }
  return 'UPDATE';
}

function normalizeAdvanceType(raw: unknown): 'ADVANCE' | 'POSTPONE' | 'FIXED' {
  if (raw === 'POSTPONE' || raw === 2 || raw === '2') return 'POSTPONE';
  if (raw === 'FIXED' || raw === 3 || raw === '3') return 'FIXED';
  return 'ADVANCE';
}

function parseAdvanceTypeStrict(raw: unknown): 'ADVANCE' | 'POSTPONE' | 'FIXED' {
  if (
    typeof raw === 'boolean' ||
    !['ADVANCE', 'POSTPONE', 'FIXED', 1, 2, 3, '1', '2', '3'].includes(raw as string | number)
  ) {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `无效的付款提前/固定类型(beforePostpone/advanceType): ${String(raw)}`,
    );
  }
  return normalizeAdvanceType(raw);
}

function normalizePriceUnit(raw: unknown): 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY' {
  if (raw === 'PER_SQM_MONTH' || raw === 'PER_HALF_MONTH' || raw === 'PER_DAY') {
    return raw;
  }
  return 'PER_MONTH';
}

function parsePriceUnitStrict(raw: unknown): 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY' {
  if (raw !== 'PER_MONTH' && raw !== 'PER_SQM_MONTH' && raw !== 'PER_HALF_MONTH' && raw !== 'PER_DAY') {
    throw new DomainHttpException(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      `无效的计价单位(priceUnit): ${String(raw)}`,
    );
  }
  return raw;
}

function resolveExistingPaymentMethod(code: string | null | undefined): number {
  if (!code) return 1;
  const trimmed = code.trim();
  if (/^-?\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (trimmed === 'quarterly') return 3;
  if (trimmed === 'half_year') return 6;
  if (trimmed === 'yearly') return 12;
  return 1;
}

function buildRandomCode(prefix: string): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 6).toUpperCase()}`;
}

export class PropertyRegistrationService {
  constructor(private readonly prisma: TenantPrismaService) {}

  async getDefaultLeaseSettings(tenant: TenantContext, businessType: BizType) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const rules = await tx.businessRuleConfig.findMany({
        where: {
          companyId: tenant.companyId,
          ruleDomain: { in: ['RENTAL_DEFAULT', 'AUDIT_GATE', 'CRM_PROTECT'] },
        },
        select: {
          scopeType: true,
          scopeId: true,
          ruleDomain: true,
          businessType: true,
          ruleKey: true,
          rulePayload: true,
        },
      });

      const mergedRental: Record<string, unknown> = {
        advanceDay: 5,
        beforePostpone: 'ADVANCE',
        fixedDay: null,
        paymentMethod: 1,
        freeRentType: 0,
        addType: 0,
        extendType: null,
        priceUnit: 'PER_MONTH',
        defaultDepositMonths: 1,
      };

      // Apply company-level RENTAL_DEFAULT first, then businessType-specific, then store-specific
      const rentalRules = rules.filter((r) => r.ruleDomain === 'RENTAL_DEFAULT');
      const sortedRental = [
        ...rentalRules.filter((r) => r.scopeType === 'COMPANY' && (!r.businessType || r.businessType === businessType)),
        ...rentalRules.filter(
          (r) =>
            r.scopeType === 'STORE' &&
            (!tenant.storeId || r.scopeId === tenant.storeId) &&
            (!r.businessType || r.businessType === businessType),
        ),
      ];
      for (const r of sortedRental) {
        if (r.rulePayload && typeof r.rulePayload === 'object') {
          Object.assign(mergedRental, r.rulePayload as Record<string, unknown>);
        }
      }

      const auditGateRule = rules.find(
        (r) => r.ruleDomain === 'AUDIT_GATE' && r.ruleKey === 'contract_gates',
      );
      const ageRule = rules.find(
        (r) => r.ruleDomain === 'CRM_PROTECT' && r.ruleKey === 'tenant_age_limit',
      );

      return {
        businessType,
        ...mergedRental,
        auditGate: (auditGateRule?.rulePayload as Record<string, unknown>) ?? {
          requirePropertyVerifyBeforeSign: false,
        },
        tenantAgeLimit: (ageRule?.rulePayload as Record<string, unknown>) ?? {
          tenantAgeLimitStatus: false,
          minAge: 18,
          maxAge: 70,
        },
      };
    });
  }

  private async resolveNextHouseCodeInTx(
    tx: TenantTxClient,
    companyId: string,
    storeId: string | undefined,
    businessType?: BizType,
  ): Promise<{ storeId: string | null; prefix: string; nextHouseCode: string; houseCode: string }> {
    const resolvedStoreId = storeId?.trim() || undefined;
    const store = resolvedStoreId
      ? await tx.storeFront.findFirst({
          where: { id: resolvedStoreId, companyId, deletedAt: null },
          select: { id: true, storeName: true, houseCodePrefix: true },
        })
      : await tx.storeFront.findFirst({
          where: { companyId, deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { id: true, storeName: true, houseCodePrefix: true },
        });

    if (resolvedStoreId && !store) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '指定门店不存在');
    }

    let prefix = store?.houseCodePrefix?.trim() || '';
    if (!prefix && store) {
      const storeRules = await tx.businessRuleConfig.findMany({
        where: {
          companyId,
          scopeType: 'STORE',
          scopeId: store.id,
          ruleDomain: 'RENTAL_DEFAULT',
        },
        select: { rulePayload: true, businessType: true },
      });
      const matched =
        storeRules.find((r) => r.businessType === businessType) ??
        storeRules.find((r) => !r.businessType) ??
        storeRules[0];
      const payload = (matched?.rulePayload || {}) as Record<string, unknown>;
      if (typeof payload.houseCodePrefix === 'string' && payload.houseCodePrefix.trim()) {
        prefix = payload.houseCodePrefix.trim();
      }
    }
    if (!prefix) {
      prefix = businessType === 'CENTRALIZED' ? 'JZ' : businessType === 'JOINT' ? 'HZ' : 'MH';
    }

    const existing = await tx.housing.findMany({
      where: {
        companyId,
        houseCode: { startsWith: prefix },
      },
      select: { houseCode: true },
    });
    const usedSet = new Set(existing.map((h) => h.houseCode));
    let maxSeq = 0;
    const seqRegex = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[-_]?(\\d+)$`);
    for (const h of existing) {
      const m = seqRegex.exec(h.houseCode);
      if (m) {
        const n = Number.parseInt(m[1], 10);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
      }
    }

    let nextNum = Math.max(maxSeq + 1, existing.length + 1);
    let candidate = `${prefix}-${String(nextNum).padStart(4, '0')}`;
    while (usedSet.has(candidate)) {
      nextNum += 1;
      candidate = `${prefix}-${String(nextNum).padStart(4, '0')}`;
    }

    return {
      storeId: store?.id ?? null,
      prefix,
      nextHouseCode: candidate,
      houseCode: candidate,
    };
  }

  async getNextHouseCode(tenant: TenantContext, storeId?: string, businessType?: BizType) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      return this.resolveNextHouseCodeInTx(tx, tenant.companyId, storeId?.trim() || defaultWorkStoreId(tenant), businessType);
    });
  }

  async checkLandlordOverlap(
    tenant: TenantContext,
    query: {
      housingId?: string;
      communityId?: string;
      building?: string | null;
      unitName?: string | null;
      doorNumber?: string | null;
      hostingStartTime?: string | null;
      hostingEndTime?: string | null;
      leaseStartTime?: string | null;
      leaseEndTime?: string | null;
      excludeHousingId?: string | null;
    },
  ) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const startStr = query.hostingStartTime ?? query.leaseStartTime ?? null;
      const endStr = query.hostingEndTime ?? query.leaseEndTime ?? null;
      const qStart = startStr ? parseIsoDate(startStr, 'leaseStartTime') : null;
      const qEnd = endStr ? parseIsoDate(endStr, 'leaseEndTime') : null;

      const conflicts: Array<{
        housingId: string;
        houseCode: string;
        doorNumber: string;
        contractId?: string;
        contractNo?: string;
        contractStart?: string | null;
        contractEnd?: string | null;
        reason: string;
      }> = [];

      if (query.housingId?.trim()) {
        const targetHousing = await tx.housing.findFirst({
          where: {
            id: query.housingId.trim(),
            companyId: tenant.companyId,
            deletedAt: null,
          },
          select: {
            id: true,
            houseCode: true,
            doorNumber: true,
            contractTreaties: {
              where: {
                deletedAt: null,
                rentType: 'LANDLORD_PAYABLE',
                contractStatus: { notIn: ['TERMINATED', 'SETTLED_CLOSED'] },
              },
              select: {
                id: true,
                contractNo: true,
                contractStart: true,
                contractEnd: true,
              },
            },
          },
        });
        if (targetHousing) {
          for (const c of targetHousing.contractTreaties) {
            const overlaps =
              qStart && qEnd
                ? c.contractStart <= qEnd && c.contractEnd >= qStart
                : qStart
                  ? c.contractEnd >= qStart
                  : qEnd
                    ? c.contractStart <= qEnd
                    : true;
            if (overlaps) {
              conflicts.push({
                housingId: targetHousing.id,
                houseCode: targetHousing.houseCode,
                doorNumber: targetHousing.doorNumber,
                contractId: c.id,
                contractNo: c.contractNo,
                contractStart: formatDateOnly(c.contractStart),
                contractEnd: formatDateOnly(c.contractEnd),
                reason: '该房源存在重叠的房东托管周期',
              });
            }
          }
        }
        const first = conflicts[0];
        return {
          hasOverlap: conflicts.length > 0,
          overlappingContractId: first?.contractId ?? null,
          overlapStart: first?.contractStart ?? null,
          overlapEnd: first?.contractEnd ?? null,
          conflictCount: conflicts.length,
          conflicts,
        };
      }

      if (!query.communityId || !query.doorNumber?.trim()) {
        return {
          hasOverlap: false,
          overlappingContractId: null,
          overlapStart: null,
          overlapEnd: null,
          conflictCount: 0,
          conflicts: [],
        };
      }

      const candidates = await tx.housing.findMany({
        where: {
          companyId: tenant.companyId,
          communityId: query.communityId,
          doorNumber: query.doorNumber.trim(),
          deletedAt: null,
          ...(query.excludeHousingId ? { id: { not: query.excludeHousingId } } : {}),
          ...(query.building?.trim() ? { building: query.building.trim() } : {}),
          ...(query.unitName?.trim() ? { unitName: query.unitName.trim() } : {}),
        },
        select: {
          id: true,
          houseCode: true,
          doorNumber: true,
          building: true,
          unitName: true,
          contractTreaties: {
            where: {
              deletedAt: null,
              rentType: 'LANDLORD_PAYABLE',
              contractStatus: { notIn: ['TERMINATED', 'SETTLED_CLOSED'] },
            },
            select: {
              id: true,
              contractNo: true,
              contractStart: true,
              contractEnd: true,
              contractStatus: true,
            },
          },
        },
      });

      for (const h of candidates) {
        if (qStart && qEnd && h.contractTreaties.length > 0) {
          for (const c of h.contractTreaties) {
            if (c.contractStart <= qEnd && c.contractEnd >= qStart) {
              conflicts.push({
                housingId: h.id,
                houseCode: h.houseCode,
                doorNumber: h.doorNumber,
                contractId: c.id,
                contractNo: c.contractNo,
                contractStart: formatDateOnly(c.contractStart),
                contractEnd: formatDateOnly(c.contractEnd),
                reason: '同一门牌号存在重叠的房东托管周期',
              });
            }
          }
        } else {
          conflicts.push({
            housingId: h.id,
            houseCode: h.houseCode,
            doorNumber: h.doorNumber,
            reason: '同一小区门牌号已存在有效房源',
          });
        }
      }

      const first = conflicts[0];
      return {
        hasOverlap: conflicts.length > 0,
        overlappingContractId: first?.contractId ?? null,
        overlapStart: first?.contractStart ?? null,
        overlapEnd: first?.contractEnd ?? null,
        conflictCount: conflicts.length,
        conflicts,
      };
    });
  }

  async registerLandlordCheck(tenant: TenantContext, rawInput: Record<string, unknown>) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const storeId = typeof rawInput.storeId === 'string' ? rawInput.storeId : defaultWorkStoreId(tenant);
      const houseCode = typeof rawInput.houseCode === 'string' ? rawInput.houseCode.trim() : '';
      const communityId = typeof rawInput.communityId === 'string' ? rawInput.communityId : undefined;
      const doorNumber = typeof rawInput.doorNumber === 'string' ? rawInput.doorNumber.trim() : undefined;
      const building = typeof rawInput.building === 'string' ? rawInput.building.trim() : undefined;
      const unitName = typeof rawInput.unitName === 'string' ? rawInput.unitName.trim() : undefined;
      const hostingStartTime =
        typeof rawInput.hostingStartTime === 'string' ? rawInput.hostingStartTime : undefined;
      const hostingEndTime =
        typeof rawInput.hostingEndTime === 'string' ? rawInput.hostingEndTime : undefined;

      let requestedRooms = Number(rawInput.roomCount ?? 0);
      if (Array.isArray(rawInput.roomTypes)) {
        requestedRooms = (rawInput.roomTypes as Array<{ roomNumbers?: string[] }>).reduce(
          (acc, rt) => acc + (Array.isArray(rt.roomNumbers) ? rt.roomNumbers.length : 0),
          0,
        );
      } else if (Array.isArray(rawInput.rooms)) {
        requestedRooms = rawInput.rooms.length;
      }
      if (!Number.isFinite(requestedRooms) || requestedRooms <= 0) requestedRooms = 1;

      const conflicts: Array<{ code: string; message: string }> = [];
      const warnings: string[] = [];

      let hasDuplicateHouseCode = false;
      if (houseCode) {
        const dup = await tx.housing.findFirst({
          where: { companyId: tenant.companyId, houseCode, deletedAt: null },
          select: { id: true },
        });
        if (dup) {
          hasDuplicateHouseCode = true;
          conflicts.push({ code: 'DUPLICATE_HOUSE_CODE', message: `房源编号 ${houseCode} 已存在` });
        }
      }

      if (storeId) {
        const store = await tx.storeFront.findFirst({
          where: { id: storeId, companyId: tenant.companyId, deletedAt: null },
          select: { id: true },
        });
        if (!store) {
          conflicts.push({ code: 'STORE_NOT_FOUND', message: '所选门店不存在' });
        }
      }

      const ledger = await tx.tenantQuotaLedger.findUnique({
        where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
      });
      const remainingQuota = ledger
        ? ledger.totalPurchased - ledger.usedAmount - ledger.reservedAmount
        : Number.POSITIVE_INFINITY;
      const quotaExceeded = Boolean(ledger && remainingQuota < requestedRooms);
      if (quotaExceeded) {
        conflicts.push({
          code: 'QUOTA_EXCEEDED',
          message: `房源配额不足：剩余 ${Math.max(0, remainingQuota)} 间，需要 ${requestedRooms} 间`,
        });
      }

      let hasOverlap = false;
      if (communityId && doorNumber) {
        const overlapRes = await this.checkLandlordOverlap(tenant, {
          communityId,
          building,
          unitName,
          doorNumber,
          hostingStartTime,
          hostingEndTime,
        });
        if (overlapRes.hasOverlap) {
          hasOverlap = true;
          warnings.push(`同一门牌号存在 ${overlapRes.conflictCount} 条房源/周期重叠提示`);
        }
      }

      return {
        ok: conflicts.length === 0,
        canRegister: conflicts.length === 0,
        hasDuplicateHouseCode,
        hasOverlap,
        quotaExceeded,
        conflicts,
        warnings,
        quota: ledger
          ? {
              totalPurchased: ledger.totalPurchased,
              usedAmount: ledger.usedAmount,
              reservedAmount: ledger.reservedAmount,
              remaining: Math.max(0, remainingQuota),
              requestedRooms,
            }
          : null,
      };
    });
  }

  previewLandlordExpendBills(
    tenant: TenantContext,
    rawInput: Record<string, unknown>,
    applyFieldMask = false,
  ) {
    if (rawInput.businessType === 'CENTRALIZED') {
      const pm =
        rawInput.paymentMethod !== undefined && rawInput.paymentMethod !== null
          ? parseStrictInt(rawInput.paymentMethod, 'paymentMethod', { min: -1, max: 120 })
          : 1;
      if (pm === -1) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '集中式项目不支持不规则付款预览(paymentMethod=-1)',
        );
      }
    }
    const trustType = rawInput.trustType === 'SELF_OWNED' ? 'SELF_OWNED' : 'LEASED_FROM_LANDLORD';
    const rawStart = rawInput.hostingStartTime ?? rawInput.contractStart ?? rawInput.leaseStarttime;
    const rawEnd = rawInput.hostingEndTime ?? rawInput.contractEnd ?? rawInput.leaseEndtime;
    const hostingStartTime = typeof rawStart === 'string' ? rawStart.trim() : '';
    const hostingEndTime = typeof rawEnd === 'string' ? rawEnd.trim() : '';

    if (trustType !== 'SELF_OWNED' && (!hostingStartTime || !hostingEndTime)) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '托管开始日期(hostingStartTime)与结束日期(hostingEndTime)必填',
      );
    }
    if (hostingStartTime) {
      parseStrictDateStr(hostingStartTime, 'hostingStartTime');
    }
    if (hostingEndTime) {
      parseStrictDateStr(hostingEndTime, 'hostingEndTime');
    }
    if (hostingStartTime && hostingEndTime && hostingEndTime < hostingStartTime) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '托管结束日期不能早于开始日期',
      );
    }

    const rawPrice = rawInput.joePrice ?? rawInput.ownerFloorPrice ?? rawInput.rentPrice ?? '0';
    const joePrice = assertNonNegative(rawPrice, 'joePrice') ?? '0.00';
    const depositMoney = assertNonNegative(rawInput.depositMoney ?? '0', 'depositMoney') ?? '0.00';
    const extendType = normalizeExtendType(rawInput.extendType);
    const extendRepairAmount =
      rawInput.extendRepairAmount !== undefined && rawInput.extendRepairAmount !== null
        ? assertNonNegative(rawInput.extendRepairAmount, 'extendRepairAmount')
        : null;

    const paymentMethod =
      rawInput.paymentMethod !== undefined && rawInput.paymentMethod !== null
        ? parseStrictInt(rawInput.paymentMethod, 'paymentMethod', { min: -1, max: 120 })
        : 1;

    const rawAdvanceType =
      rawInput.beforePostpone !== undefined ? rawInput.beforePostpone : rawInput.advanceType;
    const beforePostpone =
      rawAdvanceType !== undefined && rawAdvanceType !== null
        ? parseAdvanceTypeStrict(rawAdvanceType)
        : 'ADVANCE';

    const rawAdvanceDay =
      rawInput.advanceDay !== undefined ? rawInput.advanceDay : rawInput.advanceDays;
    const advanceDay =
      rawAdvanceDay !== undefined && rawAdvanceDay !== null
        ? parseStrictInt(rawAdvanceDay, 'advanceDay', { min: 0, max: 365 })
        : 5;

    let fixedDay: number | null = null;
    if (rawInput.fixedDay !== undefined && rawInput.fixedDay !== null) {
      fixedDay = parseStrictInt(rawInput.fixedDay, 'fixedDay', { min: 1, max: 31 });
      if (beforePostpone !== 'FIXED') {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '仅当付款规则为固定交租日(FIXED)时才可设置固定付款日(fixedDay)',
        );
      }
    }

    const freeRentType =
      rawInput.freeRentType !== undefined && rawInput.freeRentType !== null
        ? (parseStrictInt(rawInput.freeRentType, 'freeRentType', { min: 0, max: 5 }) as 0 | 1 | 2 | 3 | 4 | 5)
        : 0;
    const freeRentYear =
      rawInput.freeRentYear !== undefined && rawInput.freeRentYear !== null
        ? parseStrictInt(rawInput.freeRentYear, 'freeRentYear', { min: 0, max: 50 })
        : 0;
    const freeRentMonth =
      rawInput.freeRentMonth !== undefined && rawInput.freeRentMonth !== null
        ? parseStrictInt(rawInput.freeRentMonth, 'freeRentMonth', { min: 0, max: 600 })
        : 0;
    const freeRentDay =
      rawInput.freeRentDay !== undefined && rawInput.freeRentDay !== null
        ? parseStrictInt(rawInput.freeRentDay, 'freeRentDay', { min: 0, max: 365 })
        : 0;

    let annualFreeRentDaysInput: number[] | undefined;
    if (rawInput.annualFreeRentDays !== undefined && rawInput.annualFreeRentDays !== null) {
      if (!Array.isArray(rawInput.annualFreeRentDays)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'annualFreeRentDays 必须为数组',
        );
      }
      annualFreeRentDaysInput = rawInput.annualFreeRentDays.map((v, idx) =>
        parseStrictInt(v, `annualFreeRentDays[${idx}]`, { min: 0, max: 3650 }),
      );
    }

    const irregularFreeRentList =
      rawInput.irregularFreeRentList !== undefined && rawInput.irregularFreeRentList !== null
        ? validateAndNormalizeIrregularFreeRentList(rawInput.irregularFreeRentList)
        : undefined;

    const externalPreFreeRentDays =
      rawInput.externalPreFreeRentDays !== undefined && rawInput.externalPreFreeRentDays !== null
        ? parseStrictInt(rawInput.externalPreFreeRentDays, 'externalPreFreeRentDays', {
            min: 0,
            max: 3650,
          })
        : undefined;

    const rawAddType = rawInput.addType !== undefined ? rawInput.addType : rawInput.escalationType;
    const addType =
      rawAddType !== undefined && rawAddType !== null
        ? (parseStrictInt(rawAddType, 'addType', { min: 0, max: 3 }) as 0 | 1 | 2 | 3)
        : 0;

    let escalationValuesInput: number[] | undefined;
    if (rawInput.escalationValues !== undefined && rawInput.escalationValues !== null) {
      if (!Array.isArray(rawInput.escalationValues)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'escalationValues 必须为数组',
        );
      }
      escalationValuesInput = rawInput.escalationValues.map((v, idx) =>
        parseStrictFiniteNumber(v, `escalationValues[${idx}]`),
      );
    }

    const irregularIncreaseList =
      rawInput.irregularIncreaseList !== undefined && rawInput.irregularIncreaseList !== null
        ? validateAndNormalizeIrregularIncreaseList(rawInput.irregularIncreaseList)
        : undefined;

    const limitYear =
      rawInput.limitYear !== undefined && rawInput.limitYear !== null
        ? parseStrictInt(rawInput.limitYear, 'limitYear', { min: 0, max: 50 })
        : undefined;

    const priceUnit =
      rawInput.priceUnit !== undefined && rawInput.priceUnit !== null
        ? parsePriceUnitStrict(rawInput.priceUnit)
        : 'PER_MONTH';

    const previewInput: LandlordBillPreviewInput = {
      trustType,
      hostingStartTime: hostingStartTime || new Date().toISOString().slice(0, 10),
      hostingEndTime: hostingEndTime || new Date().toISOString().slice(0, 10),
      limitYear,
      joePrice,
      priceUnit,
      insideAreaSqm:
        rawInput.insideAreaSqm !== undefined && rawInput.insideAreaSqm !== null
          ? assertNonNegative(rawInput.insideAreaSqm, 'insideAreaSqm')
          : null,
      depositMoney,
      paymentMethod,
      beforePostpone,
      advanceDay,
      fixedDay,
      freeRentType,
      freeRentYear,
      freeRentMonth,
      freeRentDay,
      annualFreeRentDays: annualFreeRentDaysInput,
      irregularFreeRentList,
      externalPreFreeRentDays,
      addType,
      escalationValues: escalationValuesInput,
      irregularIncreaseList,
      extendType,
      extendRepairAmount,
      coverWithdraw: Array.isArray(rawInput.coverWithdraw)
        ? (rawInput.coverWithdraw as LandlordBillPreviewInput['coverWithdraw'])
        : undefined,
      withdraw: Array.isArray(rawInput.withdraw)
        ? (rawInput.withdraw as LandlordBillPreviewInput['withdraw'])
        : undefined,
      irregularPayList:
        paymentMethod === -1 ? resolveIrregularPayTermsFromInput(rawInput) : undefined,
    };

    const result = applyLandlordQftPreview(previewLandlordPayableBills(previewInput), previewInput);
    const freeRentYears =
      previewInput.limitYear && previewInput.limitYear > 0
        ? previewInput.limitYear
        : computeCalendarYearsSpan(previewInput.hostingStartTime, previewInput.hostingEndTime);
    const annualFreeRentDays =
      previewInput.freeRentType === 2
        ? previewInput.annualFreeRentDays && previewInput.annualFreeRentDays.length > 0
          ? previewInput.annualFreeRentDays
          : defaultcomputedRentFree({
              freeRentType: 2,
              contractYear: freeRentYears,
              vacancyYear: previewInput.freeRentYear ?? 0,
              vacancyMonth: previewInput.freeRentMonth ?? 0,
              vacancyDay: previewInput.freeRentDay ?? 0,
            })
        : [];
    const payload: LandlordExpendPreviewPayload = {
      ...result,
      annualFreeRentDays,
      extendedEndDate: result.postFreeRentEndDate ?? null,
      expendBillList: result.stages.map((s) => ({
        ...s,
        grossRentAmount: s.grossRent,
        stageAmount: s.netPayableOrReceivable,
        netPayableOrReceivable: s.netPayableOrReceivable,
      })),
      stages: result.stages.map((s) => ({
        ...s,
        grossRentAmount: s.grossRent,
        stageAmount: s.netPayableOrReceivable,
        netPayableOrReceivable: s.netPayableOrReceivable,
      })),
    };
    if (!applyFieldMask) {
      return payload;
    }
    const perms = evaluateFieldPermissions(tenant);
    return maskLandlordExpendPreviewAmounts(
      payload,
      perms.viewHouseJoePrice,
      perms.viewHouseDepositMoney,
    );
  }

  async registerCentralizedProjectOnly(tenant: TenantContext, rawInput: Record<string, unknown>) {
    if (rawInput.businessType !== 'CENTRALIZED') {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '仅集中式项目支持保存并结束（不含房间）',
      );
    }
    const body = stripUntrustedRegistrationBodyFlags(rawInput);
    assertCentralizedIrregularPaymentRejected(body, '保存并结束');
    return this.registerOrCreateHousing(tenant, body, {
      projectSaveOnly: true,
    });
  }

  async completeCentralizedProjectRegistration(
    tenant: TenantContext,
    housingId: string,
    rawInput: Record<string, unknown>,
  ) {
    const id = assertRequiredUuid(housingId, 'housingId');
    const body = stripUntrustedRegistrationBodyFlags(rawInput);
    assertCentralizedIrregularPaymentRejected({ ...body, businessType: 'CENTRALIZED' }, '继续登记');
    return this.registerOrCreateHousing(tenant, body, {
      finalizeExistingHousingId: id,
    });
  }

  async previewCompleteCentralizedRegistration(
    tenant: TenantContext,
    housingId: string,
    rawInput: Record<string, unknown>,
  ) {
    const id = assertRequiredUuid(housingId, 'housingId');
    const body = stripUntrustedRegistrationBodyFlags(rawInput);
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const boot = await this.bootstrapFinalizeCentralizedInTx(tenant, tx, id, body);
      if (boot.kind === 'idempotent') {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '该项目已完成登记，无需预览账单',
        );
      }
      if (boot.trustType === 'SELF_OWNED') {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '自持集中式项目无需房东应付账单预览',
        );
      }
      const preview = this.previewLandlordExpendBills(tenant, boot.rawInput, false);
      const perms = evaluateFieldPermissions(tenant);
      const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
      const h = boot.housing;
      const selfMatch = {
        isCreator: h.creatorMemberId === tenant.memberId,
        isSalesman: h.salesmanMemberId === tenant.memberId,
        isButler: h.butlerMemberId === tenant.memberId,
      };
      const canViewPrice =
        perms.viewHouseJoePrice &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'purchasePrice', selfMatch);
      const canViewDeposit =
        perms.viewHouseDepositMoney &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'houseDeposit', selfMatch);
      return maskLandlordExpendPreviewAmounts(preview, canViewPrice, canViewDeposit);
    });
  }

  private async bootstrapFinalizeCentralizedInTx(
    tenant: TenantContext,
    tx: TenantTxClient,
    housingId: string,
    requestBody: Record<string, unknown>,
  ): Promise<
    | { kind: 'idempotent'; payload: Record<string, unknown> }
    | {
        kind: 'proceed';
        housing: NonNullable<Awaited<ReturnType<TenantTxClient['housing']['findFirst']>>>;
        rawInput: Record<string, unknown>;
        roomSeeds: ReturnType<typeof parseFinalizeCentralizedRoomSeeds>;
        trustType: 'SELF_OWNED' | 'LEASED_FROM_LANDLORD';
        landlordNature: 'ENTERPRISE' | 'PERSONAL';
        storeId: string;
        communityId: string;
        houseCode: string;
        doorNumber: string;
        businessType: BizType;
        hostingStartTime: string | null;
        hostingEndTime: string | null;
        ownerFloorPrice: string | null;
        depositMoney: string;
        defaultPricingAmount: string;
        isQftContractFlow: boolean;
        insideAreaSqm: string | null;
        extendType: number | null;
        extendLeaseDay: number | null;
        extendRepairAmount: string | null;
      }
  > {
    await tx.$executeRaw`
      SELECT id FROM "housings"
      WHERE id = ${housingId}::uuid
        AND company_id = ${tenant.companyId}::uuid
        AND deleted_at IS NULL
      FOR UPDATE
    `;
    const housing = await tx.housing.findFirst({
      where: { id: housingId, companyId: tenant.companyId, deletedAt: null },
      include: {
        rooms: {
          where: { deletedAt: null },
          select: { id: true, roomNumber: true, roomTypeName: true, pricingAmount: true },
        },
        contractTreaties: {
          where: { deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });
    if (!housing) {
      throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, FINALIZE_PROJECT_NOT_FOUND);
    }
    await assertHousingInScope(tx, tenant, housing, FINALIZE_PROJECT_NOT_FOUND);
    assertWorkStoreWritable(tenant, housing.storeId, FINALIZE_PROJECT_NOT_FOUND);
    if (housing.businessType !== 'CENTRALIZED') {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '仅集中式项目支持继续登记',
      );
    }
    if (requestBody.storeId !== undefined && requestBody.storeId !== null) {
      const requestStoreId = assertRequiredUuid(requestBody.storeId, 'storeId');
      if (requestStoreId !== housing.storeId) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '请求门店与项目所属门店不一致',
        );
      }
    }
    assertFinalizeRequestProjectFieldsAbsentOrMatch(housing, requestBody);

    const draft = parseProjectRegistrationDraft(housing.projectRegistrationDraft);
    const existingContract = housing.contractTreaties[0] ?? null;
    if (isCentralizedRegistrationComplete(housing, draft, existingContract)) {
      return {
        kind: 'idempotent',
        payload: await buildIdempotentCentralizedRegistrationResult(tx, tenant, housing, existingContract),
      };
    }

    const supplement = pickFinalizeSupplement(requestBody);
    const mergedTerms = mergeDraftWithFinalizeSupplement(draft, supplement);
    const rawInput = buildFinalizeProjectBackedInput(housing, {
      ...mergedTerms,
      roomTypes: requestBody.roomTypes,
    });
    assertRegistrationBodyHasNoMaskedPlaceholders(rawInput, '继续登记合并草稿');

    const trustType = housing.trustType === 'SELF_OWNED' ? 'SELF_OWNED' : 'LEASED_FROM_LANDLORD';
    const landlordNature = housing.landlordNature === 'ENTERPRISE' ? 'ENTERPRISE' : 'PERSONAL';
    const businessType = housing.businessType as BizType;
    const storeId = housing.storeId;
    const communityId = housing.communityId;
    const houseCode = housing.houseCode;
    const doorNumber = (housing.doorNumber ?? housing.houseCode).trim();

    const defaultPricingAmount =
      assertNonNegative(
        rawInput.defaultPricingAmount ?? rawInput.joePrice ?? rawInput.ownerFloorPrice,
        'defaultPricingAmount',
      ) ?? '2500.00';
    const roomSeeds = parseFinalizeCentralizedRoomSeeds(rawInput, defaultPricingAmount);

    const hostingStartTime =
      typeof rawInput.hostingStartTime === 'string' && rawInput.hostingStartTime.trim()
        ? parseStrictDateStr(rawInput.hostingStartTime, 'hostingStartTime')
        : null;
    const hostingEndTime =
      typeof rawInput.hostingEndTime === 'string' && rawInput.hostingEndTime.trim()
        ? parseStrictDateStr(rawInput.hostingEndTime, 'hostingEndTime')
        : null;
    if (hostingStartTime && hostingEndTime && hostingEndTime < hostingStartTime) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '托管结束日期不能早于开始日期',
      );
    }

    let ownerFloorPrice: string | null = null;
    let depositMoney = '';
    if (trustType === 'LEASED_FROM_LANDLORD') {
      if (!hostingStartTime || !hostingEndTime) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '继续登记租赁项目须在草稿或请求中提供完整的托管起止日期',
        );
      }
      ownerFloorPrice = assertRequiredRegistrationMoney(
        rawInput.ownerFloorPrice ?? rawInput.joePrice,
        'ownerFloorPrice/joePrice',
      );
      depositMoney = assertRequiredRegistrationMoney(rawInput.depositMoney, 'depositMoney');
    } else {
      const rawOwnerPrice = rawInput.ownerFloorPrice ?? rawInput.joePrice;
      ownerFloorPrice =
        rawOwnerPrice !== undefined && rawOwnerPrice !== null
          ? assertNonNegative(rawOwnerPrice, 'ownerFloorPrice') ?? null
          : housing.ownerFloorPrice
            ? toMoneyStr(housing.ownerFloorPrice)
            : null;
      if (rawInput.depositMoney !== undefined && rawInput.depositMoney !== null) {
        const dep = assertNonNegative(rawInput.depositMoney, 'depositMoney');
        depositMoney = dep ?? '';
      }
    }

    const isQftContractFlow = trustType === 'LEASED_FROM_LANDLORD' && Boolean(hostingStartTime && hostingEndTime);
    const insideAreaSqm =
      housing.totalAreaSqm !== null && housing.totalAreaSqm !== undefined
        ? toMoneyStr(housing.totalAreaSqm)
        : rawInput.insideAreaSqm !== undefined && rawInput.insideAreaSqm !== null
          ? assertNonNegative(rawInput.insideAreaSqm, 'insideAreaSqm') ?? null
          : null;
    const { extendType, extendLeaseDay, extendRepairAmount } = validateAndNormalizeExtendPlan(
      rawInput.extendType,
      rawInput.extendLeaseDay,
      rawInput.extendRepairAmount,
    );

    assertCentralizedIrregularPaymentRejected(
      { ...rawInput, businessType: 'CENTRALIZED' },
      '继续登记',
    );

    return {
      kind: 'proceed',
      housing,
      rawInput,
      roomSeeds,
      trustType,
      landlordNature,
      storeId,
      communityId,
      houseCode,
      doorNumber,
      businessType,
      hostingStartTime,
      hostingEndTime,
      ownerFloorPrice,
      depositMoney,
      defaultPricingAmount,
      isQftContractFlow,
      insideAreaSqm,
      extendType,
      extendLeaseDay,
      extendRepairAmount,
    };
  }

  async registerOrCreateHousing(
    tenant: TenantContext,
    rawInput: Record<string, unknown>,
    options?: RegisterOrCreateHousingOptions,
  ) {
    const projectSaveOnly = options?.projectSaveOnly === true;
    const finalizeExistingHousingId = options?.finalizeExistingHousingId;
    assertRegistrationBodyHasNoMaskedPlaceholders(
      rawInput,
      projectSaveOnly ? '保存并结束' : finalizeExistingHousingId ? '继续登记' : '房源登记',
    );
    if (finalizeExistingHousingId) {
      assertFocusAddHousingPermission(tenant);
    }

    type NormalizedRoomSeed = {
      roomNumber: string;
      roomTypeName: string | null;
      pricingAmount: string;
      lowPriceAmount: string | null;
      insideAreaSqm: string | null;
      floorNumber: number | null;
      orientation: string | null;
      salesmanMemberId: string | null;
      helperMemberId: string | null;
      butlerMemberId: string | null;
      roomButlerMemberId: string | null;
    };

    let businessType: BizType = 'CENTRALIZED';
    let rawHouseCode = '';
    let storeId = '';
    let communityId = '';
    let trustType: 'SELF_OWNED' | 'LEASED_FROM_LANDLORD' = 'LEASED_FROM_LANDLORD';
    let landlordNature: 'ENTERPRISE' | 'PERSONAL' = 'PERSONAL';
    let enterpriseInfo: Record<string, unknown> | null = null;
    let doorNumberRaw = '';
    let doorNumberPlaceholder = '';
    let hostingStartTime: string | null = null;
    let hostingEndTime: string | null = null;
    let isQftContractFlow = false;
    let ownerFloorPrice: string | null = null;
    let defaultPricingAmount = '2500.00';
    let depositMoney = '0.00';
    let extendType: number | null = 0;
    let extendLeaseDay: number | null = null;
    let extendRepairAmount: string | null = null;
    let insideAreaSqm: string | null = null;
    let roomSeeds: NormalizedRoomSeed[] = [];
    let preloadedFinalizeHousing:
      | NonNullable<Awaited<ReturnType<TenantTxClient['housing']['findFirst']>>>
      | null = null;

    if (!finalizeExistingHousingId) {
      businessType = rawInput.businessType as BizType;
      if (businessType === 'CENTRALIZED') {
        assertFocusAddHousingPermission(tenant);
      }
      rawHouseCode = typeof rawInput.houseCode === 'string' ? rawInput.houseCode.trim() : '';
      assertCentralizedIrregularPaymentRejected(rawInput, '保存并结束');

      if (!['CENTRALIZED', 'WHOLE', 'JOINT'].includes(businessType)) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          'storeId, communityId, businessType 为必填项',
        );
      }
    }
    if (!finalizeExistingHousingId) {
    const storeIdResolved = assertRequiredUuid(rawInput.storeId ?? defaultWorkStoreId(tenant), 'storeId');
    storeId = storeIdResolved;
    assertWorkStoreWritable(tenant, storeId);
    communityId = assertRequiredUuid(rawInput.communityId, 'communityId');
    if (rawInput.groupId !== undefined && rawInput.groupId !== null) {
      assertOptionalUuid(rawInput.groupId, 'groupId');
    }
    if (rawInput.salesmanMemberId !== undefined) {
      assertOptionalUuid(rawInput.salesmanMemberId, 'salesmanMemberId');
    }
    if (rawInput.helperMemberId !== undefined) {
      assertOptionalUuid(rawInput.helperMemberId, 'helperMemberId');
    }
    if (rawInput.butlerMemberId !== undefined) {
      assertOptionalUuid(rawInput.butlerMemberId, 'butlerMemberId');
    }

    trustType = rawInput.trustType === 'SELF_OWNED' ? 'SELF_OWNED' : 'LEASED_FROM_LANDLORD';
    landlordNature = rawInput.landlordNature === 'ENTERPRISE' ? 'ENTERPRISE' : 'PERSONAL';
    enterpriseInfo =
      rawInput.enterpriseInfo && typeof rawInput.enterpriseInfo === 'object'
        ? (rawInput.enterpriseInfo as Record<string, unknown>)
        : null;

    if (landlordNature === 'ENTERPRISE') {
      if (
        !enterpriseInfo ||
        !String(enterpriseInfo.companyName ?? '').trim() ||
        !String(enterpriseInfo.businessLicenseNo ?? '').trim()
      ) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '企业房东必须填写企业名称与营业执照号',
        );
      }
    }

    doorNumberRaw = typeof rawInput.doorNumber === 'string' ? rawInput.doorNumber.trim() : '';
    if (businessType !== 'CENTRALIZED' && !doorNumberRaw) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '整租/合租房源必须填写门牌号(doorNumber)',
      );
    }
    doorNumberPlaceholder = doorNumberRaw || rawHouseCode;

    hostingStartTime =
      typeof rawInput.hostingStartTime === 'string' && rawInput.hostingStartTime.trim()
        ? parseStrictDateStr(rawInput.hostingStartTime, 'hostingStartTime')
        : null;
    hostingEndTime =
      typeof rawInput.hostingEndTime === 'string' && rawInput.hostingEndTime.trim()
        ? parseStrictDateStr(rawInput.hostingEndTime, 'hostingEndTime')
        : null;
    if (hostingStartTime && hostingEndTime && hostingEndTime < hostingStartTime) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '托管结束日期不能早于开始日期',
      );
    }

    isQftContractFlow = Boolean(
      trustType === 'LEASED_FROM_LANDLORD' &&
        (hostingStartTime || hostingEndTime || rawInput.joePrice !== undefined),
    );
    if (
      trustType === 'LEASED_FROM_LANDLORD' &&
      rawInput.landlordNature !== undefined &&
      (!hostingStartTime || !hostingEndTime)
    ) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '租赁他人物业必须填写托管开始与到期日期',
      );
    }

    const rawOwnerPrice = rawInput.ownerFloorPrice ?? rawInput.joePrice;
    ownerFloorPrice =
      rawOwnerPrice !== undefined && rawOwnerPrice !== null
        ? assertNonNegative(rawOwnerPrice, 'ownerFloorPrice') ?? null
        : null;
    defaultPricingAmount =
      assertNonNegative(rawInput.defaultPricingAmount ?? rawOwnerPrice ?? '2500.00', 'defaultPricingAmount') ??
      '2500.00';
    depositMoney =
      rawInput.depositMoney !== undefined && rawInput.depositMoney !== null
        ? assertNonNegative(rawInput.depositMoney, 'depositMoney') ?? '0.00'
        : '0.00';
    ({ extendType, extendLeaseDay, extendRepairAmount } = validateAndNormalizeExtendPlan(
      rawInput.extendType,
      rawInput.extendLeaseDay,
      rawInput.extendRepairAmount,
    ));
    insideAreaSqm =
      rawInput.insideAreaSqm !== undefined && rawInput.insideAreaSqm !== null
        ? assertNonNegative(rawInput.insideAreaSqm, 'insideAreaSqm') ?? null
        : null;

    roomSeeds = [];
    if (projectSaveOnly) {
      // 第 1 步「保存并结束」：仅落库项目（Housing），不生成房间
    } else if (Array.isArray(rawInput.rooms) && rawInput.rooms.length > 0) {
      for (const r of rawInput.rooms as Array<Record<string, unknown>>) {
        roomSeeds.push({
          roomNumber: String(r.roomNumber ?? 'A卧'),
          roomTypeName: typeof r.roomTypeName === 'string' ? r.roomTypeName : null,
          pricingAmount:
            assertNonNegative(r.pricingAmount ?? defaultPricingAmount, 'rooms[].pricingAmount') ??
            defaultPricingAmount,
          lowPriceAmount:
            r.lowPriceAmount !== undefined && r.lowPriceAmount !== null
              ? assertNonNegative(r.lowPriceAmount, 'rooms[].lowPriceAmount') ?? null
              : null,
          insideAreaSqm:
            r.insideAreaSqm !== undefined && r.insideAreaSqm !== null
              ? assertNonNegative(r.insideAreaSqm, 'rooms[].insideAreaSqm') ?? null
              : null,
          floorNumber:
            r.floorNumber !== undefined && r.floorNumber !== null ? Number(r.floorNumber) : null,
          orientation: typeof r.orientation === 'string' ? r.orientation : null,
          salesmanMemberId:
            r.salesmanMemberId !== undefined
              ? assertOptionalUuid(r.salesmanMemberId, 'rooms[].salesmanMemberId') ?? null
              : null,
          helperMemberId:
            r.helperMemberId !== undefined
              ? assertOptionalUuid(r.helperMemberId, 'rooms[].helperMemberId') ?? null
              : null,
          butlerMemberId:
            r.butlerMemberId !== undefined
              ? assertOptionalUuid(r.butlerMemberId, 'rooms[].butlerMemberId') ?? null
              : null,
          roomButlerMemberId:
            r.roomButlerMemberId !== undefined
              ? assertOptionalUuid(r.roomButlerMemberId, 'rooms[].roomButlerMemberId') ?? null
              : null,
        });
      }
    } else if (businessType === 'CENTRALIZED' && Array.isArray(rawInput.roomTypes) && rawInput.roomTypes.length > 0) {
      for (const rt of rawInput.roomTypes as Array<Record<string, unknown>>) {
        const rtName = String(rt.roomTypeName ?? '标准间');
        const rtPrice =
          assertNonNegative(rt.pricingAmount ?? defaultPricingAmount, 'roomTypes[].pricingAmount') ??
          defaultPricingAmount;
        const rtArea =
          rt.insideAreaSqm !== undefined && rt.insideAreaSqm !== null
            ? assertNonNegative(rt.insideAreaSqm, 'roomTypes[].insideAreaSqm') ?? null
            : null;
        const numbers = Array.isArray(rt.roomNumbers) ? (rt.roomNumbers as unknown[]) : [];
        for (const num of numbers) {
          roomSeeds.push({
            roomNumber: String(num),
            roomTypeName: rtName,
            pricingAmount: rtPrice,
            lowPriceAmount: null,
            insideAreaSqm: rtArea,
            floorNumber:
              rawInput.floorNumber !== undefined && rawInput.floorNumber !== null
                ? Number(rawInput.floorNumber)
                : null,
            orientation: null,
            salesmanMemberId: null,
            helperMemberId: null,
            butlerMemberId: null,
            roomButlerMemberId: null,
          });
        }
      }
    } else {
      const roomCount = Math.max(1, Number(rawInput.roomCount ?? 1));
      const roomLetters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      for (let i = 0; i < roomCount; i += 1) {
        const roomNumber =
          roomCount === 1
            ? '整套'
            : businessType === 'CENTRALIZED'
              ? `${doorNumberPlaceholder || 'RM'}-${i + 1}`
              : `${roomLetters[i] || `R${i + 1}`}卧`;
        roomSeeds.push({
          roomNumber,
          roomTypeName: null,
          pricingAmount: defaultPricingAmount,
          lowPriceAmount: null,
          insideAreaSqm: null,
          floorNumber:
            rawInput.floorNumber !== undefined && rawInput.floorNumber !== null
              ? Number(rawInput.floorNumber)
              : null,
          orientation: null,
          salesmanMemberId: null,
          helperMemberId: null,
          butlerMemberId: null,
          roomButlerMemberId: null,
        });
      }
    }

    if (roomSeeds.length === 0 && !projectSaveOnly) {
      throw new DomainHttpException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        '至少需要生成 1 间房间',
      );
    }
    }

  return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (finalizeExistingHousingId) {
        const boot = await this.bootstrapFinalizeCentralizedInTx(
          tenant,
          tx,
          finalizeExistingHousingId,
          rawInput,
        );
        if (boot.kind === 'idempotent') {
          return boot.payload;
        }
        preloadedFinalizeHousing = boot.housing;
        rawInput = boot.rawInput;
        trustType = boot.trustType;
        landlordNature = boot.landlordNature;
        businessType = boot.businessType;
        storeId = boot.storeId;
        communityId = boot.communityId;
        rawHouseCode = boot.houseCode;
        doorNumberRaw = boot.doorNumber;
        doorNumberPlaceholder = boot.doorNumber;
        hostingStartTime = boot.hostingStartTime;
        hostingEndTime = boot.hostingEndTime;
        ownerFloorPrice = boot.ownerFloorPrice;
        depositMoney = boot.depositMoney;
        defaultPricingAmount = boot.defaultPricingAmount;
        isQftContractFlow = boot.isQftContractFlow;
        insideAreaSqm = boot.insideAreaSqm;
        extendType = boot.extendType;
        extendLeaseDay = boot.extendLeaseDay;
        extendRepairAmount = boot.extendRepairAmount;
        roomSeeds = boot.roomSeeds;
        enterpriseInfo =
          rawInput.enterpriseInfo && typeof rawInput.enterpriseInfo === 'object'
            ? (rawInput.enterpriseInfo as Record<string, unknown>)
            : null;
      }

      const [store, community, ledger] = await Promise.all([
        tx.storeFront.findFirst({
          where: { id: storeId, companyId: tenant.companyId, deletedAt: null },
          select: { id: true, storeName: true },
        }),
        tx.propertyCommunity.findFirst({
          where: { id: communityId, companyId: tenant.companyId, deletedAt: null },
          select: { id: true, communityName: true, address: true },
        }),
        tx.tenantQuotaLedger.findUnique({
          where: { companyId_quotaType: { companyId: tenant.companyId, quotaType: 'ROOM_COUNT' } },
        }),
      ]);

      if (!store) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所属门店不存在');
      }
      if (!community) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '所属小区不存在');
      }

      let housing = finalizeExistingHousingId ? preloadedFinalizeHousing : null;
      if (finalizeExistingHousingId && !housing) {
        throw new DomainHttpException(
          HttpStatus.NOT_FOUND,
          ERROR_CODES.NOT_FOUND,
          FINALIZE_PROJECT_NOT_FOUND,
        );
      }

      const houseCode = finalizeExistingHousingId
        ? housing!.houseCode
        : rawHouseCode || (await this.resolveNextHouseCodeInTx(tx, tenant.companyId, storeId, businessType)).houseCode;
      const doorNumber = finalizeExistingHousingId
        ? housing!.doorNumber ?? houseCode
        : doorNumberRaw || houseCode;

      const duplicateHousing =
        !finalizeExistingHousingId &&
        (await tx.housing.findFirst({
          where: { companyId: tenant.companyId, houseCode, deletedAt: null },
          select: { id: true },
        }));
      if (duplicateHousing) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.CONFLICT,
          `房源编号 ${houseCode} 已存在`,
        );
      }
      if (
        !projectSaveOnly &&
        ledger &&
        ledger.usedAmount + ledger.reservedAmount + roomSeeds.length > ledger.totalPurchased
      ) {
        throw new DomainHttpException(
          HttpStatus.CONFLICT,
          ERROR_CODES.QUOTA_EXCEEDED,
          'ROOM_COUNT quota exceeded',
        );
      }

      const explicitGroupId =
        typeof rawInput.groupId === 'string' && rawInput.groupId.trim()
          ? rawInput.groupId.trim()
          : null;
      let groupId: string | null = explicitGroupId;
      if (explicitGroupId) {
        const grp = await tx.storeGroup.findFirst({
          where: { id: explicitGroupId, companyId: tenant.companyId, storeId, deletedAt: null },
          select: { id: true },
        });
        if (!grp) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '所属分组不存在或不属于所选门店',
          );
        }
      } else if (tenant.storeId === storeId && tenant.groupId) {
        const grp = await tx.storeGroup.findFirst({
          where: { id: tenant.groupId, companyId: tenant.companyId, storeId, deletedAt: null },
          select: { id: true },
        });
        groupId = grp ? grp.id : null;
      }

      const housingSalesmanId =
        rawInput.salesmanMemberId !== undefined
          ? (rawInput.salesmanMemberId as string | null)
          : tenant.memberId;
      const housingHelperId =
        typeof rawInput.helperMemberId === 'string' && rawInput.helperMemberId.trim()
          ? rawInput.helperMemberId.trim()
          : null;
      const housingButlerId =
        typeof rawInput.butlerMemberId === 'string' && rawInput.butlerMemberId.trim()
          ? rawInput.butlerMemberId.trim()
          : null;

      const partnerIds = Array.isArray(rawInput.partners)
        ? (rawInput.partners as Array<{ partnerMemberId?: unknown }>).map((p) =>
            p.partnerMemberId !== undefined
              ? (assertOptionalUuid(p.partnerMemberId, 'partners[].partnerMemberId') ?? undefined)
              : undefined,
          )
        : [];
      await assertMembersInCompany(tx, tenant.companyId, [
        housingSalesmanId,
        housingHelperId,
        housingButlerId,
        ...partnerIds,
        ...roomSeeds.flatMap((r) => [
          r.salesmanMemberId,
          r.helperMemberId,
          r.butlerMemberId,
          r.roomButlerMemberId,
        ]),
      ]);

      // Encrypt landlord PII
      const landlordName = typeof rawInput.landlordName === 'string' ? rawInput.landlordName.trim() || null : null;
      const landlordPhone = typeof rawInput.landlordPhone === 'string' ? rawInput.landlordPhone.trim() || null : null;
      const landlordIdCard = typeof rawInput.landlordIdCard === 'string' ? rawInput.landlordIdCard.trim() || null : null;
      const landlordCardType = typeof rawInput.landlordIdType === 'string' ? rawInput.landlordIdType : 'ID_CARD';
      const landlordContactType = rawInput.contactType === 'LANDLINE' ? 'LANDLINE' : 'MOBILE';

      const payeeAccount =
        rawInput.payeeAccount && typeof rawInput.payeeAccount === 'object'
          ? (rawInput.payeeAccount as Record<string, unknown>)
          : null;
      const payeeAcctNo =
        payeeAccount && typeof payeeAccount.accountNumber === 'string' ? payeeAccount.accountNumber.trim() : null;

      const ownershipInfo =
        rawInput.ownershipInfo && typeof rawInput.ownershipInfo === 'object'
          ? { ...(rawInput.ownershipInfo as Record<string, unknown>) }
          : {};
      if (typeof ownershipInfo.ownerIdCard === 'string' && ownershipInfo.ownerIdCard.trim()) {
        const rawOwnId = ownershipInfo.ownerIdCard.trim();
        ownershipInfo.ownerIdCardEncrypted = encryptPii(rawOwnId);
        ownershipInfo.ownerIdCardMasked = maskIdCard(rawOwnId);
        delete ownershipInfo.ownerIdCard;
      }
      if (typeof ownershipInfo.ownerPhone === 'string' && ownershipInfo.ownerPhone.trim()) {
        const rawOwnPhone = ownershipInfo.ownerPhone.trim();
        ownershipInfo.ownerPhoneEncrypted = encryptPii(rawOwnPhone);
        ownershipInfo.ownerPhoneMasked = maskPhone(rawOwnPhone);
        delete ownershipInfo.ownerPhone;
      }
      if (ownershipInfo.additionalOwners !== undefined) {
        ownershipInfo.additionalOwners = encryptAdditionalOwnerRows(ownershipInfo.additionalOwners);
      }

      if (!housing) {
        housing = await tx.housing.create({
          data: {
            companyId: tenant.companyId,
            storeId,
            groupId,
            communityId,
            businessType,
            houseCode,
          building: typeof rawInput.building === 'string' ? rawInput.building.trim() || null : null,
          unitName: typeof rawInput.unitName === 'string' ? rawInput.unitName.trim() || null : null,
          doorNumber,
          huxing: typeof rawInput.huxing === 'string' ? rawInput.huxing.trim() || null : null,
          bedroomCount: Number(rawInput.bedroomCount ?? 1),
          livingRoomCount: Number(rawInput.livingRoomCount ?? 1),
          kitchenCount: Number(rawInput.kitchenCount ?? 1),
          bathroomCount: Number(rawInput.bathroomCount ?? 1),
          totalAreaSqm: insideAreaSqm,
          decorationStateCode:
            typeof rawInput.decorationStateCode === 'string' ? rawInput.decorationStateCode : null,
          ownerFloorPrice,
          salesmanMemberId: housingSalesmanId,
          helperMemberId: housingHelperId,
          butlerMemberId: housingButlerId,
          creatorMemberId: tenant.memberId,
          trustType,
          totalFloor:
            rawInput.totalFloors !== undefined && rawInput.totalFloors !== null
              ? Number(rawInput.totalFloors)
              : null,
          floorNumber:
            rawInput.floorNumber !== undefined && rawInput.floorNumber !== null
              ? Number(rawInput.floorNumber)
              : null,
          hasElevator: Boolean(rawInput.hasElevator ?? false),
          housingType: typeof rawInput.housingType === 'string' ? rawInput.housingType : null,
          landlordNature,
          landlordName,
          landlordCardType,
          landlordIdCardEncrypted: landlordIdCard ? encryptPii(landlordIdCard) : null,
          landlordIdCardHash: landlordIdCard ? hmacBlindIndex(landlordIdCard) : null,
          landlordIdCardMasked: landlordIdCard ? maskIdCard(landlordIdCard) : null,
          landlordContactType,
          landlordPhoneEncrypted: landlordPhone ? encryptPii(landlordPhone) : null,
          landlordPhoneHash: landlordPhone ? hmacBlindIndex(landlordPhone) : null,
          landlordPhoneMasked: landlordPhone ? maskPhone(landlordPhone) : null,
          enterpriseName:
            enterpriseInfo && typeof enterpriseInfo.companyName === 'string'
              ? enterpriseInfo.companyName.trim()
              : null,
          enterpriseLicenseEncrypted:
            enterpriseInfo && typeof enterpriseInfo.businessLicenseNo === 'string'
              ? encryptPii(enterpriseInfo.businessLicenseNo.trim())
              : null,
          enterpriseLicenseHash:
            enterpriseInfo && typeof enterpriseInfo.businessLicenseNo === 'string'
              ? hmacBlindIndex(enterpriseInfo.businessLicenseNo.trim())
              : null,
          enterpriseLegalPersonName:
            enterpriseInfo && typeof enterpriseInfo.legalPersonName === 'string'
              ? enterpriseInfo.legalPersonName.trim()
              : null,
          enterpriseLegalPersonCardType:
            enterpriseInfo && typeof enterpriseInfo.legalPersonIdType === 'string'
              ? enterpriseInfo.legalPersonIdType
              : null,
          enterpriseLegalPersonIdEncrypted:
            enterpriseInfo && typeof enterpriseInfo.legalPersonIdCard === 'string' && enterpriseInfo.legalPersonIdCard.trim()
              ? encryptPii(enterpriseInfo.legalPersonIdCard.trim())
              : null,
          enterpriseOperatorName:
            enterpriseInfo && typeof enterpriseInfo.operatorName === 'string'
              ? enterpriseInfo.operatorName.trim()
              : null,
          enterpriseOperatorCardType:
            enterpriseInfo && typeof enterpriseInfo.operatorIdType === 'string'
              ? enterpriseInfo.operatorIdType
              : null,
          enterpriseOperatorIdEncrypted:
            enterpriseInfo && typeof enterpriseInfo.operatorIdCard === 'string' && enterpriseInfo.operatorIdCard.trim()
              ? encryptPii(enterpriseInfo.operatorIdCard.trim())
              : null,
          payeeName:
            payeeAccount && typeof payeeAccount.transferAccounts === 'string'
              ? payeeAccount.transferAccounts.trim()
              : null,
          payeeBankAccountEncrypted: payeeAcctNo ? encryptPii(payeeAcctNo) : null,
          payeeBankAccountMasked: payeeAcctNo ? maskBankAccount(payeeAcctNo) : null,
          payeeBankName:
            payeeAccount && typeof payeeAccount.transferBank === 'string'
              ? payeeAccount.transferBank.trim()
              : null,
          channelDicId: typeof rawInput.channelDicId === 'string' ? rawInput.channelDicId : null,
          propertyOwnershipMeta: ownershipInfo as Prisma.InputJsonValue,
          deliveryCardNumbers: (rawInput.utilityCardNumbers ?? {}) as Prisma.InputJsonValue,
          deliveryMeterReadings: (rawInput.deliveryItems ?? []) as Prisma.InputJsonValue,
          roomTypesConfig: (rawInput.roomTypes ?? []) as Prisma.InputJsonValue,
          projectDescription:
            typeof rawInput.projectDescription === 'string' ? rawInput.projectDescription : null,
          landlordRemark:
            typeof rawInput.contractRemark === 'string' ? rawInput.contractRemark : null,
          internalRemark:
            typeof rawInput.internalRemark === 'string' ? rawInput.internalRemark : null,
          attachmentUrls: (Array.isArray(rawInput.attachmentUrls) ? rawInput.attachmentUrls : []) as Prisma.InputJsonValue,
          takeoverAuditStatus: 'APPROVED',
          projectRegistrationDraft: projectSaveOnly
            ? (buildProjectRegistrationDraft(rawInput, trustType) as Prisma.InputJsonValue)
            : ({} as Prisma.InputJsonValue),
        },
      });
      }

      if (!housing) {
        throw new DomainHttpException(
          HttpStatus.INTERNAL_SERVER_ERROR,
          ERROR_CODES.INTERNAL_ERROR,
          '登记房源失败：未创建 Housing 记录',
        );
      }

      const createdRooms: Array<{
        id: string;
        roomNumber: string;
        roomTypeName: string | null;
        pricingAmount: string;
      }> = [];
      const effectiveRoomStoreId = finalizeExistingHousingId ? housing.storeId : storeId;
      let newRoomsCreated = 0;
      for (const seed of roomSeeds) {
        const r = await tx.room.create({
          data: {
            companyId: tenant.companyId,
            housingId: housing.id,
            storeId: effectiveRoomStoreId,
            groupId,
            businessType,
            houseCode,
            roomNumber: seed.roomNumber,
            roomTypeName: seed.roomTypeName,
            floorNumber: seed.floorNumber ?? housing.floorNumber,
            insideAreaSqm: seed.insideAreaSqm,
            orientation: seed.orientation,
            pricingAmount: seed.pricingAmount,
            lowPriceAmount: seed.lowPriceAmount,
            ownerFloorPrice,
            salesmanMemberId: seed.salesmanMemberId ?? housingSalesmanId,
            helperMemberId: seed.helperMemberId ?? housingHelperId,
            butlerMemberId: seed.butlerMemberId ?? housingButlerId,
            roomButlerMemberId: seed.roomButlerMemberId,
            creatorMemberId: tenant.memberId,
          },
        });
        createdRooms.push({
          id: r.id,
          roomNumber: r.roomNumber,
          roomTypeName: r.roomTypeName ?? null,
          pricingAmount: toMoneyStr(r.pricingAmount),
        });
        newRoomsCreated += 1;
      }

      if (finalizeExistingHousingId) {
        const allRooms = await tx.room.findMany({
          where: { housingId: housing.id, companyId: tenant.companyId, deletedAt: null },
          select: { id: true, roomNumber: true, roomTypeName: true, pricingAmount: true },
          orderBy: { createdAt: 'asc' },
        });
        createdRooms.length = 0;
        for (const r of allRooms) {
          createdRooms.push({
            id: r.id,
            roomNumber: r.roomNumber,
            roomTypeName: r.roomTypeName,
            pricingAmount: toMoneyStr(r.pricingAmount),
          });
        }
      }

      if (Array.isArray(rawInput.deliveryItems) && rawInput.deliveryItems.length > 0 && createdRooms[0]) {
        if (finalizeExistingHousingId) {
          await lockRoomDeliveryAssets(tx, tenant.companyId, createdRooms[0].id);
        }
        for (const item of rawInput.deliveryItems as Array<Record<string, unknown>>) {
          await tx.roomDeliveryAsset.create({
            data: {
              companyId: tenant.companyId,
              roomId: createdRooms[0].id,
              itemCode: String(item.itemKey ?? 'METER'),
              itemName: String(item.itemLabel ?? '交割项'),
              quantity: 1,
              condition: String(item.readingValue ?? 'GOOD').slice(0, 32),
              remark: typeof item.remark === 'string' ? item.remark : null,
            },
          });
        }
      }

      if (housingButlerId) {
        await tx.butlerAssignmentRecord.create({
          data: {
            companyId: tenant.companyId,
            targetScope: 'HOUSING',
            businessType,
            housingId: housing.id,
            previousButlerMemberId: null,
            nextButlerMemberId: housingButlerId,
            creatorMemberId: tenant.memberId,
            insertType: 1,
            coverType: null,
          },
        });
      }

      if (ledger && newRoomsCreated > 0) {
        const updatedLedger = await tx.tenantQuotaLedger.update({
          where: { id: ledger.id },
          data: { usedAmount: { increment: newRoomsCreated }, version: { increment: 1 } },
        });
        await tx.tenantQuotaTransaction.create({
          data: {
            companyId: tenant.companyId,
            ledgerId: ledger.id,
            quotaType: 'ROOM_COUNT',
            delta: -newRoomsCreated,
            balanceAfter: updatedLedger.totalPurchased - updatedLedger.usedAmount - updatedLedger.reservedAmount,
            bizRefType: 'Housing',
            bizRefId: housing.id,
            operatorMemberId: tenant.memberId,
            remark: `录房消耗 ${newRoomsCreated} 间房源配额`,
          },
        });
      }

      let landlordContractId: string | null = null;
      let billCount = 0;

      if (
        !projectSaveOnly &&
        trustType === 'LEASED_FROM_LANDLORD' &&
        isQftContractFlow &&
        hostingStartTime &&
        hostingEndTime
      ) {
        const preview = this.previewLandlordExpendBills(tenant, {
          ...rawInput,
          trustType: 'LEASED_FROM_LANDLORD',
          hostingStartTime,
          hostingEndTime,
          joePrice: ownerFloorPrice ?? '0.00',
          depositMoney,
          extendType,
          extendRepairAmount,
        });

        const counterpartyName =
          landlordNature === 'ENTERPRISE'
            ? (housing.enterpriseName ?? landlordName ?? '企业房东')
            : (landlordName ?? '房东');
        let effectivePhone = landlordPhone;
        if (!effectivePhone && housing.landlordPhoneEncrypted) {
          try {
            effectivePhone = decryptPii(housing.landlordPhoneEncrypted);
          } catch {
            effectivePhone = null;
          }
        }
        if (!effectivePhone) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '缺少房东联系电话，无法生成房东合同',
          );
        }
        const addrSnapshot = `${community.address} ${doorNumber}`.trim();

        const parsedPaymentMethod =
          rawInput.paymentMethod !== undefined && rawInput.paymentMethod !== null
            ? parseStrictInt(rawInput.paymentMethod, 'paymentMethod', { min: -1, max: 120 })
            : 1;
        const storedIrregularPayTerms =
          parsedPaymentMethod === -1 ? resolveIrregularPayTermsFromInput(rawInput) : [];
        const rawCreateAdvType =
          rawInput.beforePostpone !== undefined ? rawInput.beforePostpone : rawInput.advanceType;
        const parsedAdvanceType =
          rawCreateAdvType !== undefined && rawCreateAdvType !== null
            ? parseAdvanceTypeStrict(rawCreateAdvType)
            : 'ADVANCE';
        const rawCreateAdvDays =
          rawInput.advanceDay !== undefined ? rawInput.advanceDay : rawInput.advanceDays;
        const parsedAdvanceDays =
          rawCreateAdvDays !== undefined && rawCreateAdvDays !== null
            ? parseStrictInt(rawCreateAdvDays, 'advanceDay', { min: 0, max: 365 })
            : 5;
        let parsedFixedDay: number | null = null;
        if (rawInput.fixedDay !== undefined && rawInput.fixedDay !== null) {
          parsedFixedDay = parseStrictInt(rawInput.fixedDay, 'fixedDay', { min: 1, max: 31 });
          if (parsedAdvanceType !== 'FIXED') {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '仅当付款规则为固定交租日(FIXED)时才可设置固定付款日(fixedDay)',
            );
          }
        }
        const parsedPriceUnit =
          rawInput.priceUnit !== undefined && rawInput.priceUnit !== null
            ? parsePriceUnitStrict(rawInput.priceUnit)
            : 'PER_MONTH';

        const freeRentTypeNum =
          rawInput.freeRentType !== undefined && rawInput.freeRentType !== null
            ? parseStrictInt(rawInput.freeRentType, 'freeRentType', { min: 0, max: 5 })
            : 0;
        const parsedFreeRentYear =
          rawInput.freeRentYear !== undefined && rawInput.freeRentYear !== null
            ? parseStrictInt(rawInput.freeRentYear, 'freeRentYear', { min: 0, max: 50 })
            : 0;
        const parsedFreeRentMonth =
          rawInput.freeRentMonth !== undefined && rawInput.freeRentMonth !== null
            ? parseStrictInt(rawInput.freeRentMonth, 'freeRentMonth', { min: 0, max: 600 })
            : 0;
        const parsedFreeRentDay =
          rawInput.freeRentDay !== undefined && rawInput.freeRentDay !== null
            ? parseStrictInt(rawInput.freeRentDay, 'freeRentDay', { min: 0, max: 365 })
            : 0;

        let parsedAnnualFreeRentDays: number[] = [];
        if (rawInput.annualFreeRentDays !== undefined && rawInput.annualFreeRentDays !== null) {
          if (!Array.isArray(rawInput.annualFreeRentDays)) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              'annualFreeRentDays 必须为数组',
            );
          }
          parsedAnnualFreeRentDays = rawInput.annualFreeRentDays.map((v, idx) =>
            parseStrictInt(v, `annualFreeRentDays[${idx}]`, { min: 0, max: 3650 }),
          );
        }

        const parsedIrregularFreeRentList =
          rawInput.irregularFreeRentList !== undefined && rawInput.irregularFreeRentList !== null
            ? validateAndNormalizeIrregularFreeRentList(rawInput.irregularFreeRentList)
            : [];

        const parsedExternalPreFreeRentDays =
          rawInput.externalPreFreeRentDays !== undefined && rawInput.externalPreFreeRentDays !== null
            ? parseStrictInt(rawInput.externalPreFreeRentDays, 'externalPreFreeRentDays', {
                min: 0,
                max: 3650,
              })
            : undefined;

        const parsedFreeDays =
          rawInput.freeDays !== undefined && rawInput.freeDays !== null
            ? parseStrictInt(rawInput.freeDays, 'freeDays', { min: 0, max: 3650 })
            : undefined;

        const rawCreateAddType =
          rawInput.addType !== undefined ? rawInput.addType : rawInput.escalationType;
        const parsedEscalationType =
          rawCreateAddType !== undefined && rawCreateAddType !== null
            ? parseStrictInt(rawCreateAddType, 'addType', { min: 0, max: 3 })
            : 0;

        let parsedEscalationValues: number[] = [];
        if (rawInput.escalationValues !== undefined && rawInput.escalationValues !== null) {
          if (!Array.isArray(rawInput.escalationValues)) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              'escalationValues 必须为数组',
            );
          }
          parsedEscalationValues = rawInput.escalationValues.map((v, idx) =>
            parseStrictFiniteNumber(v, `escalationValues[${idx}]`),
          );
        }

        const parsedIrregularIncreaseList =
          rawInput.irregularIncreaseList !== undefined && rawInput.irregularIncreaseList !== null
            ? validateAndNormalizeIrregularIncreaseList(rawInput.irregularIncreaseList)
            : [];

        const persistedFreeRentDays =
          parsedFreeDays !== undefined
            ? parsedFreeDays
            : freeRentTypeNum === 2 && parsedAnnualFreeRentDays.length > 0
              ? parsedAnnualFreeRentDays.reduce((acc, v) => acc + v, 0)
              : freeRentTypeNum === 3
                ? parsedIrregularFreeRentList.reduce((acc, v) => acc + v.freeRentDays, 0)
                : freeRentTypeNum === 4 && parsedExternalPreFreeRentDays !== undefined
                  ? parsedExternalPreFreeRentDays
                  : freeRentTypeNum >= 1 && freeRentTypeNum <= 5
                    ? computeTotalVacancyDays(parsedFreeRentYear, parsedFreeRentMonth, parsedFreeRentDay)
                    : Number(preview.postFreeRentDays ?? 0);

        const gates = await loadContractAuditGates(tx, tenant.companyId);
        const contractState = automaticallySignedContract('LANDLORD_PAYABLE', gates, new Date());
        const contract = await tx.contractTreaty.create({
          data: {
            lifecycleVersion: NEW_CONTRACT_LIFECYCLE_VERSION,
            companyId: tenant.companyId,
            contractNo: buildRandomCode('LD'),
            rentType: 'LANDLORD_PAYABLE',
            businessType,
            contractType:
              rawInput.contractType === 'STANDARD_ELECTRONIC' ||
              rawInput.contractType === 'PAPER_ARCHIVE' ||
              rawInput.contractType === 'SUBLEASE_AGREEMENT' ||
              rawInput.contractType === 'ENTERPRISE_BULK'
                ? rawInput.contractType
                : 'ENTRUST_MANAGED',
            contractNature: 'NEW_SIGN',
            contractCategory: null,
            contractKind: null,
            storeId,
            housingId: housing.id,
            roomId: createdRooms.length === 1 ? createdRooms[0].id : null,
            templateId: typeof rawInput.templateId === 'string' ? rawInput.templateId : null,
            ...contractState,
            propertyAddressSnapshot: addrSnapshot.slice(0, 255),
            houseCodeSnapshot: houseCode,
            roomNumberSnapshot: createdRooms.length === 1 ? createdRooms[0].roomNumber : null,
            counterpartyNameSnapshot: counterpartyName.slice(0, 120),
            counterpartyPhoneEncrypted: encryptPii(effectivePhone),
            counterpartyPhoneHash: hmacBlindIndex(effectivePhone),
            counterpartyPhoneMasked: maskPhone(effectivePhone),
            counterpartyIdType: landlordCardType,
            counterpartyIdEncrypted: landlordIdCard ? encryptPii(landlordIdCard) : null,
            counterpartyIdHash: landlordIdCard ? hmacBlindIndex(landlordIdCard) : null,
            contractStart: parseIsoDate(hostingStartTime, 'hostingStartTime'),
            contractEnd: parseIsoDate(hostingEndTime, 'hostingEndTime'),
            leaseStart: parseIsoDate(hostingStartTime, 'hostingStartTime'),
            leaseEnd: parseIsoDate(hostingEndTime, 'hostingEndTime'),
            rentPrice: ownerFloorPrice ?? '0.00',
            depositMoney,
            paymentMethodCode: String(parsedPaymentMethod),
            freeRentDays: persistedFreeRentDays,
            otherExpensesSnapshot: (rawInput.coverWithdraw ?? []) as Prisma.InputJsonValue,
            withdrawTermsSnapshot: (rawInput.withdraw ?? []) as Prisma.InputJsonValue,
            refundAccountSnapshot: payeeAccount
              ? ({
                  accountName: housing.payeeName,
                  bankName: housing.payeeBankName,
                  bankAccountMasked: housing.payeeBankAccountMasked,
                } as Prisma.InputJsonValue)
              : undefined,
            contractExtrasJson: {
              partners: Array.isArray(rawInput.partners) ? rawInput.partners : [],
              contractRemark: rawInput.contractRemark ?? null,
              limitYear: Number(rawInput.limitYear ?? 0),
              limitMonth: Number(rawInput.limitMonth ?? 0),
              limitDay: Number(rawInput.limitDay ?? 0),
              rentStageAmountKind: LANDLORD_RENT_STAGE_AMOUNT_KIND_GROSS,
            } as Prisma.InputJsonValue,
            salesmanMemberId: housingSalesmanId,
            helperMemberId: housingHelperId,
            housekeeperMemberId: housingButlerId,
            creatorMemberId: tenant.memberId,
            counterpartyNature: landlordNature,
            legalPersonName: housing.enterpriseLegalPersonName,
            legalPersonIdType: housing.enterpriseLegalPersonCardType,
            legalPersonIdEncrypted: housing.enterpriseLegalPersonIdEncrypted,
            operatorName: housing.enterpriseOperatorName,
            operatorIdType: housing.enterpriseOperatorCardType,
            operatorIdEncrypted: housing.enterpriseOperatorIdEncrypted,
            payeeName: housing.payeeName,
            payeeBankAccountEncrypted: housing.payeeBankAccountEncrypted,
            payeeBankAccountMasked: housing.payeeBankAccountMasked,
            payeeBankName: housing.payeeBankName,
            channelDicId: housing.channelDicId,
            priceUnit: parsedPriceUnit,
            advanceType: parsedAdvanceType,
            advanceDays: parsedAdvanceDays,
            fixedDay: parsedFixedDay,
            freeRentType: freeRentTypeNum,
            freeRentConfig: {
              freeRentYear: parsedFreeRentYear,
              freeRentMonth: parsedFreeRentMonth,
              freeRentDay: parsedFreeRentDay,
              annualFreeRentDays: parsedAnnualFreeRentDays,
              irregularFreeRentList: parsedIrregularFreeRentList,
              ...(parsedExternalPreFreeRentDays !== undefined
                ? { externalPreFreeRentDays: parsedExternalPreFreeRentDays }
                : {}),
            } as Prisma.InputJsonValue,
            escalationType: parsedEscalationType,
            escalationConfig: {
              escalationValues: parsedEscalationValues,
              irregularIncreaseList: parsedIrregularIncreaseList,
            } as Prisma.InputJsonValue,
            irregularPayConfig: storedIrregularPayTerms as unknown as Prisma.InputJsonValue,
            repairPlanType: extendType,
            repairPlanDays: extendLeaseDay,
            repairPlanAmount: extendRepairAmount,
            internalRemark: housing.internalRemark,
            attachmentUrls: housing.attachmentUrls as Prisma.InputJsonValue,
          },
        });
        landlordContractId = contract.id;
        await enqueueContractSignAudit(tx, tenant, contract);

        for (const stage of preview.stages) {
          const bill = await tx.financeBill.create({
            data: {
              companyId: tenant.companyId,
              billCode: buildRandomCode('LDB'),
              storeId,
              housingId: housing.id,
              roomId: createdRooms.length === 1 ? createdRooms[0].id : null,
              contractId: contract.id,
              sourceType: 'CONTRACT_CYCLE',
              tradeDirection: 'PAYABLE',
              counterpartyType: 'LANDLORD',
              counterpartyName: counterpartyName.slice(0, 120),
              propertyAddressSnapshot: addrSnapshot.slice(0, 255),
              houseCodeSnapshot: houseCode,
              billTerm: `第${stage.payCount}期`,
              billPeriodStart: parseIsoDate(stage.startDate, 'stage.startDate'),
              billPeriodEnd: parseIsoDate(stage.endDate, 'stage.endDate'),
              tradeDate: parseIsoDate(stage.dueDate, 'stage.dueDate'),
              receivableAmount: stage.netPayableOrReceivable,
              realAmount: '0.00',
              debtAmount: stage.netPayableOrReceivable,
              billStatus: 'PENDING',
              salesmanMemberId: housingSalesmanId,
              helperMemberId: housingHelperId,
              butlerMemberId: housingButlerId,
            },
          });
          billCount += 1;

          await tx.contractRentStage.create({
            data: {
              companyId: tenant.companyId,
              contractId: contract.id,
              payCount: stage.payCount,
              startDate: parseIsoDate(stage.startDate, 'stage.startDate'),
              endDate: parseIsoDate(stage.endDate, 'stage.endDate'),
              dueDate: parseIsoDate(stage.dueDate, 'stage.dueDate'),
              freeRentDays: stage.freeRentDays,
              stageAmount: landlordExpendStageRentAmount(stage),
              generatedBillId: bill.id,
            },
          });
        }

        if (preview.depositBill) {
          const depositBillId = await createLandlordDepositBillInTx(tx, {
            companyId: tenant.companyId,
            storeId,
            housingId: housing.id,
            roomId: createdRooms.length === 1 ? createdRooms[0].id : null,
            contractId: contract.id,
            counterpartyName,
            addressSnapshot: addrSnapshot,
            houseCodeSnapshot: houseCode,
            salesmanMemberId: housingSalesmanId,
            helperMemberId: housingHelperId,
            butlerMemberId: housingButlerId,
            depositBill: preview.depositBill,
          });
          if (depositBillId) billCount += 1;
        }
      }

      if (
        finalizeExistingHousingId &&
        trustType === 'LEASED_FROM_LANDLORD' &&
        isQftContractFlow &&
        !landlordContractId
      ) {
        throw new DomainHttpException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.VALIDATION_ERROR,
          '租赁项目继续登记未能生成房东合同，请检查草稿托管条款是否完整',
        );
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Housing',
        entityId: housing.id,
        actionCode: 'HOUSING_CREATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          houseCode: housing.houseCode,
          trustType: housing.trustType,
          businessType: housing.businessType,
          roomCount: createdRooms.length,
          landlordContractId,
          billCount,
        },
      });

      await appendOutboxEvent(tx, tenant.companyId, 'Housing', housing.id, 'housing.created', {
        housingId: housing.id,
        roomCount: createdRooms.length,
        landlordContractId,
      });

      if (finalizeExistingHousingId && newRoomsCreated > 0) {
        const leasedComplete = trustType === 'LEASED_FROM_LANDLORD' && Boolean(landlordContractId);
        const selfOwnedComplete = trustType === 'SELF_OWNED';
        if (leasedComplete || selfOwnedComplete) {
          await tx.housing.update({
            where: { id: housing.id },
            data: {
              projectRegistrationDraft: {
                version: PROJECT_DRAFT_VERSION,
                incompleteProject: false,
                finalizedContractId: landlordContractId,
                finalizedAt: new Date().toISOString(),
              } as Prisma.InputJsonValue,
              ...(Array.isArray(rawInput.roomTypes)
                ? { roomTypesConfig: rawInput.roomTypes as Prisma.InputJsonValue }
                : {}),
            },
          });
        }
      }

      const perms = evaluateFieldPermissions(tenant);
      return {
        id: housing.id,
        storeId: housing.storeId,
        groupId: housing.groupId,
        communityId: housing.communityId,
        businessType: housing.businessType,
        trustType: housing.trustType,
        houseCode: housing.houseCode,
        doorNumber: housing.doorNumber,
        huxing: housing.huxing,
        ownerFloorPrice:
          perms.viewHouseJoePrice && housing.ownerFloorPrice ? toMoneyStr(housing.ownerFloorPrice) : null,
        salesmanMemberId: housing.salesmanMemberId,
        helperMemberId: housing.helperMemberId,
        butlerMemberId: housing.butlerMemberId,
        roomCount: createdRooms.length,
        rooms: createdRooms,
        landlordContractId,
        billCount,
        version: housing.version,
      };
    });
  }

  async updateHousingLandlord(tenant: TenantContext, housingId: string, rawInput: Record<string, unknown>) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      if (rawInput.doorNumber !== undefined) {
        await tx.$queryRaw`SELECT id FROM housings WHERE id = ${housingId}::uuid FOR UPDATE`;
      }
      const existing = await tx.housing.findFirst({
        where: { id: housingId, companyId: tenant.companyId, deletedAt: null },
        include: {
          community: true,
          rooms: { where: { deletedAt: null }, select: { id: true, roomNumber: true } },
          contractTreaties: {
            where: { deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      });
      if (!existing) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
      }
      await assertHousingOperationalInScope(tx as unknown as Prisma.TransactionClient, tenant, existing.id);

      assertLandlordPiiWritable(rawInput);
      if (rawInput.partners !== undefined) assertNoMaskedValue(rawInput.partners, '合伙人(partners)');
      if (rawInput.withdraw !== undefined) assertNoMaskedValue(rawInput.withdraw, '房东扣款(withdraw)');
      if (rawInput.coverWithdraw !== undefined) assertNoMaskedValue(rawInput.coverWithdraw, '包扣项(coverWithdraw)');
      if (rawInput.salesmanMemberId !== undefined) {
        assertOptionalUuid(rawInput.salesmanMemberId, 'salesmanMemberId');
      }
      if (rawInput.helperMemberId !== undefined) {
        assertOptionalUuid(rawInput.helperMemberId, 'helperMemberId');
      }
      if (rawInput.butlerMemberId !== undefined) {
        assertOptionalUuid(rawInput.butlerMemberId, 'butlerMemberId');
      }

      if (rawInput.version !== undefined && rawInput.version !== null) {
        const expectedVersion = parseStrictInt(rawInput.version, 'version', {
          min: 1,
          max: Number.MAX_SAFE_INTEGER,
        });
        if (existing.version !== expectedVersion) {
          throw new DomainHttpException(
            HttpStatus.CONFLICT,
            ERROR_CODES.VERSION_CONFLICT,
            'Housing version mismatch or missing',
          );
        }
      }

      const mode = normalizeMode(rawInput.mode);
      const landlordContract = existing.contractTreaties[0] ?? null;

      // Validate coreFieldLandlordMatrix edit permissions (canonical CORE_LANDLORD_FIELDS keys)
      const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
      const selfMatch = {
        isCreator: existing.creatorMemberId === tenant.memberId,
        isSalesman: existing.salesmanMemberId === tenant.memberId,
        isButler: existing.butlerMemberId === tenant.memberId,
      };
      const payeeRaw =
        rawInput.payeeAccount && typeof rawInput.payeeAccount === 'object'
          ? (rawInput.payeeAccount as Record<string, unknown>)
          : null;
      const enterpriseInput =
        rawInput.enterpriseInfo && typeof rawInput.enterpriseInfo === 'object' && !Array.isArray(rawInput.enterpriseInfo)
          ? (rawInput.enterpriseInfo as Record<string, unknown>)
          : null;

      const fieldChecks: Array<[string, string, boolean]> = [
        [
          'ownerFloorPrice',
          'purchasePrice',
          rawInput.ownerFloorPrice !== undefined ||
            rawInput.joePrice !== undefined ||
            rawInput.priceUnit !== undefined,
        ],
        [
          'landlordName',
          'landlordName',
          rawInput.landlordName !== undefined || Boolean(enterpriseInput && enterpriseInput.companyName !== undefined),
        ],
        ['landlordPhone', 'landlordPhone', rawInput.landlordPhone !== undefined],
        ['landlordIdCard', 'landlordIdCard', rawInput.landlordIdCard !== undefined],
        ['hostingStartTime', 'startDate', rawInput.hostingStartTime !== undefined],
        ['hostingEndTime', 'expireDate', rawInput.hostingEndTime !== undefined],
        ['depositMoney', 'houseDeposit', rawInput.depositMoney !== undefined],
        [
          'paymentMethod',
          'paymentMethod',
          rawInput.paymentMethod !== undefined ||
            rawInput.beforePostpone !== undefined ||
            rawInput.advanceType !== undefined ||
            rawInput.advanceDay !== undefined ||
            rawInput.advanceDays !== undefined ||
            rawInput.fixedDay !== undefined,
        ],
        ['channelDicId', 'channelSource', rawInput.channelDicId !== undefined],
        [
          'freeRentType',
          'totalFreeRentPeriod',
          rawInput.freeRentType !== undefined ||
            rawInput.freeRentYear !== undefined ||
            rawInput.freeRentMonth !== undefined ||
            rawInput.freeRentDay !== undefined ||
            rawInput.annualFreeRentDays !== undefined ||
            rawInput.irregularFreeRentList !== undefined ||
            rawInput.externalPreFreeRentDays !== undefined ||
            rawInput.freeDays !== undefined,
        ],
        [
          'addType',
          'escalationDetail',
          rawInput.addType !== undefined ||
            rawInput.escalationType !== undefined ||
            rawInput.escalationValues !== undefined ||
            rawInput.irregularIncreaseList !== undefined,
        ],
        [
          'extendType',
          'repairPlan',
          rawInput.extendType !== undefined ||
            rawInput.extendLeaseDay !== undefined ||
            rawInput.extendRepairAmount !== undefined,
        ],
        ['payeeAccount.accountNumber', 'bankCardNo', Boolean(payeeRaw && payeeRaw.accountNumber !== undefined)],
        ['payeeAccount.transferBank', 'bankName', Boolean(payeeRaw && payeeRaw.transferBank !== undefined)],
        ['payeeAccount.transferAccounts', 'payeeName', Boolean(payeeRaw && payeeRaw.transferAccounts !== undefined)],
      ];

      for (const [, coreKey, isTouched] of fieldChecks) {
        if (!isTouched) continue;
        if (!canAccessCoreField(tenant, coreCtx, existing.businessType, 'LANDLORD', coreKey, selfMatch)) {
          throw new DomainHttpException(
            HttpStatus.FORBIDDEN,
            ERROR_CODES.FORBIDDEN,
            `无权修改核心房东字段: ${coreKey}`,
          );
        }
      }

      // PERFECT mode field locking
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
        const hasIncomingPrice =
          rawInput.joePrice !== undefined || rawInput.ownerFloorPrice !== undefined;
        const incomingPrice =
          rawInput.joePrice !== undefined ? rawInput.joePrice : rawInput.ownerFloorPrice;
        if (hasIncomingPrice && existing.ownerFloorPrice !== null) {
          const parsedIncomingPrice =
            incomingPrice === null || (typeof incomingPrice === 'string' && incomingPrice.trim() === '')
              ? null
              : assertNonNegative(incomingPrice, 'joePrice') ?? null;
          if (
            parsedIncomingPrice === null ||
            !toDecimal(parsedIncomingPrice).eq(toDecimal(existing.ownerFloorPrice))
          ) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '完善模式(PERFECT)下收房底价(joePrice)已锁定，不可修改或清空',
            );
          }
        }
        if (landlordContract) {
          const curStart = formatDateOnly(landlordContract.contractStart);
          const curEnd = formatDateOnly(landlordContract.contractEnd);
          if (rawInput.hostingStartTime && rawInput.hostingStartTime !== curStart) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '完善模式(PERFECT)下托管开始日期已锁定，不可修改',
            );
          }
          if (rawInput.hostingEndTime && rawInput.hostingEndTime !== curEnd) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '完善模式(PERFECT)下托管结束日期已锁定，不可修改',
            );
          }
          if (
            rawInput.priceUnit !== undefined &&
            rawInput.priceUnit !== null &&
            parsePriceUnitStrict(rawInput.priceUnit) !== normalizePriceUnit(landlordContract.priceUnit)
          ) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '完善模式(PERFECT)下计价单位(priceUnit)已锁定，不可修改',
            );
          }
          if (rawInput.depositMoney !== undefined) {
            const parsedIncomingDep =
              rawInput.depositMoney === null ||
              (typeof rawInput.depositMoney === 'string' && rawInput.depositMoney.trim() === '')
                ? null
                : assertNonNegative(rawInput.depositMoney, 'depositMoney') ?? null;
            if (
              parsedIncomingDep === null ||
              !toDecimal(parsedIncomingDep).eq(toDecimal(landlordContract.depositMoney))
            ) {
              throw new DomainHttpException(
                HttpStatus.BAD_REQUEST,
                ERROR_CODES.VALIDATION_ERROR,
                '完善模式(PERFECT)下押金(depositMoney)已锁定，不可修改',
              );
            }
          }
        }
      }

      await assertMembersInCompany(tx, tenant.companyId, [
        typeof rawInput.salesmanMemberId === 'string' ? rawInput.salesmanMemberId : null,
        typeof rawInput.helperMemberId === 'string' ? rawInput.helperMemberId : null,
        typeof rawInput.butlerMemberId === 'string' ? rawInput.butlerMemberId : null,
      ]);

      const rawPrice = rawInput.ownerFloorPrice ?? rawInput.joePrice;
      const nextFloorPrice =
        rawPrice !== undefined
          ? rawPrice === null
            ? null
            : assertNonNegative(rawPrice, 'ownerFloorPrice') ?? null
          : undefined;

      const nextPhone = typeof rawInput.landlordPhone === 'string' ? rawInput.landlordPhone.trim() || null : undefined;
      const nextIdCard =
        typeof rawInput.landlordIdCard === 'string' ? rawInput.landlordIdCard.trim() || null : undefined;
      const payeeAccount =
        rawInput.payeeAccount && typeof rawInput.payeeAccount === 'object'
          ? (rawInput.payeeAccount as Record<string, unknown>)
          : null;
      const nextAcctNo =
        payeeAccount && typeof payeeAccount.accountNumber === 'string' ? payeeAccount.accountNumber.trim() : null;

      const nextChannelDicId =
        rawInput.channelDicId !== undefined
          ? rawInput.channelDicId === null
            ? null
            : typeof rawInput.channelDicId === 'string'
              ? rawInput.channelDicId.trim() || null
              : (() => {
                  throw new DomainHttpException(
                    HttpStatus.BAD_REQUEST,
                    ERROR_CODES.VALIDATION_ERROR,
                    'channelDicId 必须为字符串或 null',
                  );
                })()
          : undefined;

      const nextFloorNumber =
        rawInput.floorNumber !== undefined
          ? rawInput.floorNumber === null || rawInput.floorNumber === ''
            ? null
            : parseStrictInt(rawInput.floorNumber, 'floorNumber', { min: -20, max: 300 })
          : undefined;
      const rawTotalFloorInput =
        rawInput.totalFloors !== undefined ? rawInput.totalFloors : rawInput.totalFloor;
      const nextTotalFloor =
        rawTotalFloorInput !== undefined
          ? rawTotalFloorInput === null || rawTotalFloorInput === ''
            ? null
            : parseStrictInt(rawTotalFloorInput, 'totalFloor', { min: 1, max: 300 })
          : undefined;
      const nextHasElevator =
        rawInput.hasElevator !== undefined ? Boolean(rawInput.hasElevator) : undefined;
      const nextHousingType =
        rawInput.housingType !== undefined
          ? rawInput.housingType
            ? String(rawInput.housingType).trim()
            : null
          : undefined;
      const nextInsideAreaSqm =
        rawInput.insideAreaSqm !== undefined
          ? rawInput.insideAreaSqm === null ||
            (typeof rawInput.insideAreaSqm === 'string' && rawInput.insideAreaSqm.trim() === '')
            ? null
            : assertNonNegative(rawInput.insideAreaSqm, 'insideAreaSqm') ?? null
          : undefined;

      let nextDeliveryCardNumbers: Prisma.InputJsonValue | undefined;
      if (rawInput.utilityCardNumbers !== undefined) {
        if (rawInput.utilityCardNumbers === null) {
          nextDeliveryCardNumbers = {} as Prisma.InputJsonValue;
        } else if (typeof rawInput.utilityCardNumbers === 'object' && !Array.isArray(rawInput.utilityCardNumbers)) {
          const prevCards =
            existing.deliveryCardNumbers &&
            typeof existing.deliveryCardNumbers === 'object' &&
            !Array.isArray(existing.deliveryCardNumbers)
              ? (existing.deliveryCardNumbers as Record<string, unknown>)
              : {};
          nextDeliveryCardNumbers = {
            ...prevCards,
            ...(rawInput.utilityCardNumbers as Record<string, unknown>),
          } as Prisma.InputJsonValue;
        }
      }

      let nextOwnershipMeta: Prisma.InputJsonValue | undefined;
      if (rawInput.ownershipInfo !== undefined) {
        if (rawInput.ownershipInfo === null) {
          nextOwnershipMeta = {} as Prisma.InputJsonValue;
        } else if (typeof rawInput.ownershipInfo === 'object' && !Array.isArray(rawInput.ownershipInfo)) {
          const prevMeta =
            existing.propertyOwnershipMeta &&
            typeof existing.propertyOwnershipMeta === 'object' &&
            !Array.isArray(existing.propertyOwnershipMeta)
              ? (existing.propertyOwnershipMeta as Record<string, unknown>)
              : {};
          const mergedMeta: Record<string, unknown> = {
            ...prevMeta,
            ...(rawInput.ownershipInfo as Record<string, unknown>),
          };
          if (typeof mergedMeta.ownerIdCard === 'string') {
            const rawOwnId = mergedMeta.ownerIdCard.trim();
            if (rawOwnId) {
              mergedMeta.ownerIdCardEncrypted = encryptPii(rawOwnId);
              mergedMeta.ownerIdCardMasked = maskIdCard(rawOwnId);
            } else {
              delete mergedMeta.ownerIdCardEncrypted;
              delete mergedMeta.ownerIdCardMasked;
            }
            delete mergedMeta.ownerIdCard;
          } else if (mergedMeta.ownerIdCard === null) {
            delete mergedMeta.ownerIdCardEncrypted;
            delete mergedMeta.ownerIdCardMasked;
            delete mergedMeta.ownerIdCard;
          }
          if (typeof mergedMeta.ownerPhone === 'string') {
            const rawOwnPhone = mergedMeta.ownerPhone.trim();
            if (rawOwnPhone) {
              mergedMeta.ownerPhoneEncrypted = encryptPii(rawOwnPhone);
              mergedMeta.ownerPhoneMasked = maskPhone(rawOwnPhone);
            } else {
              delete mergedMeta.ownerPhoneEncrypted;
              delete mergedMeta.ownerPhoneMasked;
            }
            delete mergedMeta.ownerPhone;
          } else if (mergedMeta.ownerPhone === null) {
            delete mergedMeta.ownerPhoneEncrypted;
            delete mergedMeta.ownerPhoneMasked;
            delete mergedMeta.ownerPhone;
          }
          if (mergedMeta.additionalOwners !== undefined) {
            const prevRows = Array.isArray(prevMeta.additionalOwners) ? prevMeta.additionalOwners : [];
            mergedMeta.additionalOwners = mergeAdditionalOwnerRows(prevRows, mergedMeta.additionalOwners);
          }
          nextOwnershipMeta = mergedMeta as Prisma.InputJsonValue;
        }
      }

      const nextEnterpriseName =
        enterpriseInput && enterpriseInput.companyName !== undefined
          ? typeof enterpriseInput.companyName === 'string'
            ? enterpriseInput.companyName.trim() || null
            : null
          : undefined;
      const nextEnterpriseLicenseRaw =
        enterpriseInput && enterpriseInput.businessLicenseNo !== undefined
          ? typeof enterpriseInput.businessLicenseNo === 'string'
            ? enterpriseInput.businessLicenseNo.trim() || null
            : null
          : undefined;
      const nextEnterpriseLegalPersonName =
        enterpriseInput && enterpriseInput.legalPersonName !== undefined
          ? typeof enterpriseInput.legalPersonName === 'string'
            ? enterpriseInput.legalPersonName.trim() || null
            : null
          : undefined;
      const nextEnterpriseLegalPersonCardType =
        enterpriseInput && enterpriseInput.legalPersonIdType !== undefined
          ? typeof enterpriseInput.legalPersonIdType === 'string'
            ? enterpriseInput.legalPersonIdType.trim() || null
            : null
          : undefined;
      const nextEnterpriseLegalPersonIdRaw =
        enterpriseInput && enterpriseInput.legalPersonIdCard !== undefined
          ? typeof enterpriseInput.legalPersonIdCard === 'string'
            ? enterpriseInput.legalPersonIdCard.trim() || null
            : null
          : undefined;
      const nextEnterpriseOperatorName =
        enterpriseInput && enterpriseInput.operatorName !== undefined
          ? typeof enterpriseInput.operatorName === 'string'
            ? enterpriseInput.operatorName.trim() || null
            : null
          : undefined;
      const nextEnterpriseOperatorCardType =
        enterpriseInput && enterpriseInput.operatorIdType !== undefined
          ? typeof enterpriseInput.operatorIdType === 'string'
            ? enterpriseInput.operatorIdType.trim() || null
            : null
          : undefined;
      const nextEnterpriseOperatorIdRaw =
        enterpriseInput && enterpriseInput.operatorIdCard !== undefined
          ? typeof enterpriseInput.operatorIdCard === 'string'
            ? enterpriseInput.operatorIdCard.trim() || null
            : null
          : undefined;

      const updateData: Prisma.HousingUncheckedUpdateInput = {
        version: { increment: 1 },
        ...(rawInput.doorNumber !== undefined ? { doorNumber: String(rawInput.doorNumber).trim() } : {}),
        ...(rawInput.building !== undefined ? { building: rawInput.building ? String(rawInput.building) : null } : {}),
        ...(rawInput.unitName !== undefined ? { unitName: rawInput.unitName ? String(rawInput.unitName) : null } : {}),
        ...(rawInput.huxing !== undefined ? { huxing: rawInput.huxing ? String(rawInput.huxing) : null } : {}),
        ...(nextFloorNumber !== undefined ? { floorNumber: nextFloorNumber } : {}),
        ...(nextTotalFloor !== undefined ? { totalFloor: nextTotalFloor } : {}),
        ...(nextHasElevator !== undefined ? { hasElevator: nextHasElevator } : {}),
        ...(nextHousingType !== undefined ? { housingType: nextHousingType } : {}),
        ...(nextInsideAreaSqm !== undefined ? { totalAreaSqm: nextInsideAreaSqm } : {}),
        ...(nextDeliveryCardNumbers !== undefined ? { deliveryCardNumbers: nextDeliveryCardNumbers } : {}),
        ...(nextOwnershipMeta !== undefined ? { propertyOwnershipMeta: nextOwnershipMeta } : {}),
        ...(nextEnterpriseName !== undefined ? { enterpriseName: nextEnterpriseName } : {}),
        ...(nextEnterpriseLicenseRaw !== undefined
          ? {
              enterpriseLicenseEncrypted: nextEnterpriseLicenseRaw ? encryptPii(nextEnterpriseLicenseRaw) : null,
              enterpriseLicenseHash: nextEnterpriseLicenseRaw ? hmacBlindIndex(nextEnterpriseLicenseRaw) : null,
            }
          : {}),
        ...(nextEnterpriseLegalPersonName !== undefined
          ? { enterpriseLegalPersonName: nextEnterpriseLegalPersonName }
          : {}),
        ...(nextEnterpriseLegalPersonCardType !== undefined
          ? { enterpriseLegalPersonCardType: nextEnterpriseLegalPersonCardType }
          : {}),
        ...(nextEnterpriseLegalPersonIdRaw !== undefined
          ? {
              enterpriseLegalPersonIdEncrypted: nextEnterpriseLegalPersonIdRaw
                ? encryptPii(nextEnterpriseLegalPersonIdRaw)
                : null,
            }
          : {}),
        ...(nextEnterpriseOperatorName !== undefined
          ? { enterpriseOperatorName: nextEnterpriseOperatorName }
          : {}),
        ...(nextEnterpriseOperatorCardType !== undefined
          ? { enterpriseOperatorCardType: nextEnterpriseOperatorCardType }
          : {}),
        ...(nextEnterpriseOperatorIdRaw !== undefined
          ? {
              enterpriseOperatorIdEncrypted: nextEnterpriseOperatorIdRaw
                ? encryptPii(nextEnterpriseOperatorIdRaw)
                : null,
            }
          : {}),
        ...(nextFloorPrice !== undefined ? { ownerFloorPrice: nextFloorPrice } : {}),
        ...(nextChannelDicId !== undefined ? { channelDicId: nextChannelDicId } : {}),
        ...(rawInput.salesmanMemberId !== undefined
          ? { salesmanMemberId: (rawInput.salesmanMemberId as string | null) ?? null }
          : {}),
        ...(rawInput.helperMemberId !== undefined
          ? { helperMemberId: (rawInput.helperMemberId as string | null) ?? null }
          : {}),
        ...(rawInput.butlerMemberId !== undefined
          ? { butlerMemberId: (rawInput.butlerMemberId as string | null) ?? null }
          : {}),
        ...(rawInput.landlordName !== undefined
          ? { landlordName: rawInput.landlordName ? String(rawInput.landlordName).trim() : null }
          : {}),
        ...(nextPhone !== undefined
          ? {
              landlordPhoneEncrypted: nextPhone ? encryptPii(nextPhone) : null,
              landlordPhoneHash: nextPhone ? hmacBlindIndex(nextPhone) : null,
              landlordPhoneMasked: nextPhone ? maskPhone(nextPhone) : null,
            }
          : {}),
        ...(nextIdCard !== undefined
          ? {
              landlordIdCardEncrypted: nextIdCard ? encryptPii(nextIdCard) : null,
              landlordIdCardHash: nextIdCard ? hmacBlindIndex(nextIdCard) : null,
              landlordIdCardMasked: nextIdCard ? maskIdCard(nextIdCard) : null,
            }
          : {}),
        ...(payeeAccount
          ? {
              payeeName:
                typeof payeeAccount.transferAccounts === 'string'
                  ? payeeAccount.transferAccounts.trim()
                  : existing.payeeName,
              payeeBankName:
                typeof payeeAccount.transferBank === 'string'
                  ? payeeAccount.transferBank.trim()
                  : existing.payeeBankName,
              ...(nextAcctNo
                ? {
                    payeeBankAccountEncrypted: encryptPii(nextAcctNo),
                    payeeBankAccountMasked: maskBankAccount(nextAcctNo),
                  }
                : {}),
            }
          : {}),
        ...(rawInput.contractRemark !== undefined
          ? { landlordRemark: rawInput.contractRemark ? String(rawInput.contractRemark) : null }
          : {}),
        ...(rawInput.internalRemark !== undefined
          ? { internalRemark: rawInput.internalRemark ? String(rawInput.internalRemark) : null }
          : {}),
        ...(Array.isArray(rawInput.attachmentUrls)
          ? { attachmentUrls: rawInput.attachmentUrls as Prisma.InputJsonValue }
          : {}),
      };

      const updated = await tx.housing.update({
        where: { id: existing.id },
        data: updateData,
      });

      // 门牌号变化会让待入账快照中的地址失效。审批回写会因地址不一致整笔回滚，
      // 而入账接口原本又拒绝重发。这里在同一事务收结失效申请并把工单退回可重新申请，
      // 既保留原工单，也允许按当前资料重新提交。
      const doorNumberChanged =
        rawInput.doorNumber !== undefined && String(rawInput.doorNumber).trim() !== (existing.doorNumber ?? '');
      if (doorNumberChanged) {
        // 已持有当前房源行锁（Level 1），再按 id 升序锁定房源下房间（Level 2），
        // 然后进入工单锁与失效实例复核收结（Level 3），与换房、入账严格保持同一加锁顺序。
        await tx.$queryRaw`SELECT "id" FROM "rooms" WHERE "housing_id" = ${existing.id}::uuid ORDER BY "id" FOR UPDATE`;
        await cancelRoomCreditPostApprovals(tx, { room: { housingId: existing.id }, deletedAt: null });
      }

      if (rawInput.butlerMemberId !== undefined) {
        const nextButlerId = (rawInput.butlerMemberId as string | null) ?? null;
        if (nextButlerId !== existing.butlerMemberId) {
          await tx.room.updateMany({
            where: { housingId: existing.id, deletedAt: null },
            data: { butlerMemberId: nextButlerId, version: { increment: 1 } },
          });
          await tx.butlerAssignmentRecord.create({
            data: {
              companyId: tenant.companyId,
              targetScope: 'HOUSING',
              businessType: existing.businessType,
              housingId: existing.id,
              roomId: null,
              previousButlerMemberId: existing.butlerMemberId,
              nextButlerMemberId: nextButlerId,
              creatorMemberId: tenant.memberId,
              insertType: 1,
              coverType: null,
            },
          });
        }
      }

      if (landlordContract) {
        const nextStart =
          rawInput.hostingStartTime !== undefined && rawInput.hostingStartTime !== null
            ? parseStrictDateStr(rawInput.hostingStartTime, 'hostingStartTime')
            : formatDateOnly(landlordContract.contractStart)!;
        const nextEnd =
          rawInput.hostingEndTime !== undefined && rawInput.hostingEndTime !== null
            ? parseStrictDateStr(rawInput.hostingEndTime, 'hostingEndTime')
            : formatDateOnly(landlordContract.contractEnd)!;
        if (nextEnd < nextStart) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '托管结束日期不能早于开始日期',
          );
        }

        const hasExtendUpdate =
          rawInput.extendType !== undefined ||
          rawInput.extendLeaseDay !== undefined ||
          rawInput.extendRepairAmount !== undefined;
        const normalizedExtend = hasExtendUpdate
          ? validateAndNormalizeExtendPlan(
              rawInput.extendType !== undefined ? rawInput.extendType : landlordContract.repairPlanType,
              rawInput.extendLeaseDay !== undefined ? rawInput.extendLeaseDay : landlordContract.repairPlanDays,
              rawInput.extendRepairAmount !== undefined
                ? rawInput.extendRepairAmount
                : landlordContract.repairPlanAmount
                  ? toMoneyStr(landlordContract.repairPlanAmount)
                  : null,
            )
          : {
              extendType: (landlordContract.repairPlanType as 1 | 2 | 3 | 4 | 5 | null) ?? null,
              extendLeaseDay: landlordContract.repairPlanDays ?? 0,
              extendRepairAmount: landlordContract.repairPlanAmount
                ? toMoneyStr(landlordContract.repairPlanAmount)
                : '0.00',
            };
        const nextExtendType = normalizedExtend.extendType;
        const nextExtendDays = normalizedExtend.extendLeaseDay;
        const nextExtendRepair = normalizedExtend.extendRepairAmount;
        const nextDeposit =
          rawInput.depositMoney !== undefined && rawInput.depositMoney !== null
            ? assertNonNegative(rawInput.depositMoney, 'depositMoney') ?? '0.00'
            : toMoneyStr(landlordContract.depositMoney);

        const nextPriceUnit =
          rawInput.priceUnit !== undefined && rawInput.priceUnit !== null
            ? parsePriceUnitStrict(rawInput.priceUnit)
            : normalizePriceUnit(landlordContract.priceUnit);

        const nextPaymentMethod =
          rawInput.paymentMethod !== undefined
            ? parseStrictInt(rawInput.paymentMethod, 'paymentMethod', { min: -1, max: 120 })
            : resolveExistingPaymentMethod(landlordContract.paymentMethodCode);

        const rawAdvanceTypeInput =
          rawInput.beforePostpone !== undefined ? rawInput.beforePostpone : rawInput.advanceType;
        const nextAdvanceType =
          rawAdvanceTypeInput !== undefined
            ? parseAdvanceTypeStrict(rawAdvanceTypeInput)
            : normalizeAdvanceType(landlordContract.advanceType);

        const rawAdvanceDaysInput =
          rawInput.advanceDay !== undefined ? rawInput.advanceDay : rawInput.advanceDays;
        let nextAdvanceDays = landlordContract.advanceDays ?? 5;
        if (rawAdvanceDaysInput !== undefined && rawAdvanceDaysInput !== null) {
          nextAdvanceDays = parseStrictInt(
            rawAdvanceDaysInput,
            '提前/延后天数(advanceDay/advanceDays)',
            { min: 0, max: 365 },
          );
        }

        const parsedIncomingFixedDay =
          rawInput.fixedDay !== undefined && rawInput.fixedDay !== null
            ? parseStrictInt(rawInput.fixedDay, '固定付款日(fixedDay)', { min: 1, max: 31 })
            : null;
        let nextFixedDay: number | null;
        if (nextAdvanceType !== 'FIXED') {
          if (rawInput.fixedDay !== undefined && rawInput.fixedDay !== null) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '仅当付款规则为固定交租日(FIXED)时才可设置固定付款日(fixedDay)',
            );
          }
          nextFixedDay = null;
        } else {
          if (rawInput.fixedDay !== undefined) {
            nextFixedDay = parsedIncomingFixedDay;
          } else {
            nextFixedDay = landlordContract.fixedDay ?? null;
          }
        }

        const prevFreeRentType = landlordContract.freeRentType ?? 0;
        const nextFreeRentType =
          rawInput.freeRentType !== undefined
            ? parseStrictInt(rawInput.freeRentType, '免租方式(freeRentType)', { min: 0, max: 5 })
            : prevFreeRentType;
        const freeRentTypeChanged = nextFreeRentType !== prevFreeRentType;

        const parsedFreeDays =
          rawInput.freeDays !== undefined && rawInput.freeDays !== null
            ? parseStrictInt(rawInput.freeDays, '免租天数(freeDays)', { min: 0, max: 3650 })
            : undefined;
        const parsedExtPreDays =
          rawInput.externalPreFreeRentDays !== undefined && rawInput.externalPreFreeRentDays !== null
            ? parseStrictInt(
                rawInput.externalPreFreeRentDays,
                '合同外前置免租天数(externalPreFreeRentDays)',
                { min: 0, max: 3650 },
              )
            : undefined;
        const parsedFreeRentYear =
          rawInput.freeRentYear !== undefined && rawInput.freeRentYear !== null
            ? parseStrictInt(rawInput.freeRentYear, 'freeRentYear', { min: 0, max: 50 })
            : undefined;
        const parsedFreeRentMonth =
          rawInput.freeRentMonth !== undefined && rawInput.freeRentMonth !== null
            ? parseStrictInt(rawInput.freeRentMonth, 'freeRentMonth', { min: 0, max: 600 })
            : undefined;
        const parsedFreeRentDay =
          rawInput.freeRentDay !== undefined && rawInput.freeRentDay !== null
            ? parseStrictInt(rawInput.freeRentDay, 'freeRentDay', { min: 0, max: 365 })
            : undefined;

        let parsedAnnualFreeRentDays: number[] | undefined;
        if (rawInput.annualFreeRentDays !== undefined && rawInput.annualFreeRentDays !== null) {
          if (!Array.isArray(rawInput.annualFreeRentDays)) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              'annualFreeRentDays 必须为数组',
            );
          }
          parsedAnnualFreeRentDays = rawInput.annualFreeRentDays.map((v, idx) =>
            parseStrictInt(v, `annualFreeRentDays[${idx}]`, { min: 0, max: 3650 }),
          );
        }

        let parsedIrregularFreeRentList:
          | Array<{ startDate: string; endDate: string; freeRentDays: number }>
          | undefined;
        if (rawInput.irregularFreeRentList !== undefined && rawInput.irregularFreeRentList !== null) {
          parsedIrregularFreeRentList = validateAndNormalizeIrregularFreeRentList(
            rawInput.irregularFreeRentList,
          );
        }

        const prevFreeCfg =
          landlordContract.freeRentConfig && typeof landlordContract.freeRentConfig === 'object'
            ? (landlordContract.freeRentConfig as Record<string, unknown>)
            : {};
        const prevY = Number(prevFreeCfg.freeRentYear ?? 0);
        const prevM = Number(prevFreeCfg.freeRentMonth ?? 0);
        const prevD = Number(prevFreeCfg.freeRentDay ?? 0);

        const hasYmdInput =
          rawInput.freeRentYear !== undefined ||
          rawInput.freeRentMonth !== undefined ||
          rawInput.freeRentDay !== undefined;
        const hasFreeSubConfigInput =
          hasYmdInput ||
          rawInput.annualFreeRentDays !== undefined ||
          rawInput.irregularFreeRentList !== undefined ||
          rawInput.externalPreFreeRentDays !== undefined;
        const hasAnyFreeRentInput =
          rawInput.freeRentType !== undefined ||
          hasFreeSubConfigInput ||
          rawInput.freeDays !== undefined;

        let nextFreeRentConfig: Record<string, unknown>;
        let nextFreeRentDays: number;

        if (nextFreeRentType === 0 && !hasFreeSubConfigInput) {
          nextFreeRentConfig = {
            freeRentYear: 0,
            freeRentMonth: 0,
            freeRentDay: 0,
            annualFreeRentDays: [],
            irregularFreeRentList: [],
          };
          nextFreeRentDays = parsedFreeDays ?? 0;
        } else {
          const nextY =
            rawInput.freeRentYear !== undefined
              ? parsedFreeRentYear ?? 0
              : freeRentTypeChanged
                ? 0
                : prevY;
          const nextM =
            rawInput.freeRentMonth !== undefined
              ? parsedFreeRentMonth ?? 0
              : freeRentTypeChanged
                ? 0
                : prevM;
          const nextD =
            rawInput.freeRentDay !== undefined
              ? parsedFreeRentDay ?? 0
              : freeRentTypeChanged
                ? 0
                : prevD;

          let nextAnnualFreeRentDays: number[];
          if (nextFreeRentType === 2) {
            if (rawInput.annualFreeRentDays !== undefined) {
              if (rawInput.annualFreeRentDays === null) {
                const totalVacancy = computeTotalVacancyDays(nextY, nextM, nextD);
                nextAnnualFreeRentDays =
                  totalVacancy > 0
                    ? defaultcomputedRentFree({
                        freeRentType: 2,
                        contractYear: computeCalendarYearsSpan(nextStart, nextEnd),
                        vacancyYear: nextY,
                        vacancyMonth: nextM,
                        vacancyDay: nextD,
                      })
                    : [];
              } else {
                nextAnnualFreeRentDays = parsedAnnualFreeRentDays ?? [];
              }
            } else if (hasYmdInput || freeRentTypeChanged) {
              const totalVacancy = computeTotalVacancyDays(nextY, nextM, nextD);
              nextAnnualFreeRentDays =
                totalVacancy > 0
                  ? defaultcomputedRentFree({
                      freeRentType: 2,
                      contractYear: computeCalendarYearsSpan(nextStart, nextEnd),
                      vacancyYear: nextY,
                      vacancyMonth: nextM,
                      vacancyDay: nextD,
                    })
                  : [];
            } else {
              nextAnnualFreeRentDays = Array.isArray(prevFreeCfg.annualFreeRentDays)
                ? (prevFreeCfg.annualFreeRentDays as unknown[]).map((v) => Math.max(0, Number(v) || 0))
                : [];
            }
          } else if (rawInput.annualFreeRentDays !== undefined) {
            nextAnnualFreeRentDays = parsedAnnualFreeRentDays ?? [];
          } else if (freeRentTypeChanged) {
            nextAnnualFreeRentDays = [];
          } else {
            nextAnnualFreeRentDays = Array.isArray(prevFreeCfg.annualFreeRentDays)
              ? (prevFreeCfg.annualFreeRentDays as unknown[]).map((v) => Math.max(0, Number(v) || 0))
              : [];
          }

          const nextIrregularFreeRentList =
            rawInput.irregularFreeRentList !== undefined
              ? parsedIrregularFreeRentList ?? []
              : freeRentTypeChanged && nextFreeRentType !== 3
                ? []
                : Array.isArray(prevFreeCfg.irregularFreeRentList)
                  ? (prevFreeCfg.irregularFreeRentList as Array<{
                      startDate: string;
                      endDate: string;
                      freeRentDays: number;
                    }>)
                  : [];

          let nextExternalPreFreeRentDays: number | undefined;
          if (nextFreeRentType === 4) {
            if (rawInput.externalPreFreeRentDays !== undefined) {
              nextExternalPreFreeRentDays = parsedExtPreDays;
            } else if (prevFreeRentType === 4) {
              if (hasYmdInput) {
                nextExternalPreFreeRentDays = undefined;
              } else if (
                prevFreeCfg.externalPreFreeRentDays !== undefined &&
                prevFreeCfg.externalPreFreeRentDays !== null
              ) {
                nextExternalPreFreeRentDays = Math.max(
                  0,
                  Math.floor(Number(prevFreeCfg.externalPreFreeRentDays) || 0),
                );
              } else if (
                parsedFreeDays === undefined &&
                computeTotalVacancyDays(prevY, prevM, prevD) === 0 &&
                (landlordContract.freeRentDays ?? 0) > 0
              ) {
                nextExternalPreFreeRentDays = landlordContract.freeRentDays!;
              }
            } else {
              nextExternalPreFreeRentDays = undefined;
            }
          } else if (!freeRentTypeChanged) {
            if (rawInput.externalPreFreeRentDays !== undefined) {
              nextExternalPreFreeRentDays = parsedExtPreDays;
            } else if (
              prevFreeCfg.externalPreFreeRentDays !== undefined &&
              prevFreeCfg.externalPreFreeRentDays !== null
            ) {
              nextExternalPreFreeRentDays = Math.max(
                0,
                Math.floor(Number(prevFreeCfg.externalPreFreeRentDays) || 0),
              );
            }
          }

          nextFreeRentConfig = {
            freeRentYear: nextY,
            freeRentMonth: nextM,
            freeRentDay: nextD,
            annualFreeRentDays: nextAnnualFreeRentDays,
            irregularFreeRentList: nextIrregularFreeRentList,
            ...(nextExternalPreFreeRentDays !== undefined
              ? { externalPreFreeRentDays: nextExternalPreFreeRentDays }
              : {}),
          };

          if (parsedFreeDays !== undefined) {
            nextFreeRentDays = parsedFreeDays;
          } else if (
            hasAnyFreeRentInput ||
            (nextFreeRentType === 4 && nextExternalPreFreeRentDays !== undefined)
          ) {
            if (nextFreeRentType === 2 && nextAnnualFreeRentDays.length > 0) {
              nextFreeRentDays = nextAnnualFreeRentDays.reduce((acc, v) => acc + v, 0);
            } else if (nextFreeRentType === 3) {
              nextFreeRentDays = nextIrregularFreeRentList.reduce(
                (acc, v) => acc + Math.max(0, Number(v.freeRentDays) || 0),
                0,
              );
            } else if (nextFreeRentType === 4 && nextExternalPreFreeRentDays !== undefined) {
              nextFreeRentDays = nextExternalPreFreeRentDays;
            } else if (nextFreeRentType >= 1 && nextFreeRentType <= 5) {
              nextFreeRentDays = computeTotalVacancyDays(nextY, nextM, nextD);
            } else {
              nextFreeRentDays = 0;
            }
          } else {
            nextFreeRentDays = landlordContract.freeRentDays ?? 0;
          }
        }

        const prevEscalationType = landlordContract.escalationType ?? 0;
        const rawAddTypeInput =
          rawInput.addType !== undefined ? rawInput.addType : rawInput.escalationType;
        const nextEscalationType =
          rawAddTypeInput !== undefined
            ? parseStrictInt(rawAddTypeInput, '递增方式(addType/escalationType)', {
                min: 0,
                max: 3,
              })
            : prevEscalationType;
        const escTypeChanged = nextEscalationType !== prevEscalationType;

        let parsedEscalationValues: number[] | undefined;
        if (rawInput.escalationValues !== undefined && rawInput.escalationValues !== null) {
          if (!Array.isArray(rawInput.escalationValues)) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              'escalationValues 必须为数组',
            );
          }
          parsedEscalationValues = rawInput.escalationValues.map((v, idx) =>
            parseStrictFiniteNumber(v, `escalationValues[${idx}]`),
          );
        }

        let parsedIrregularIncreaseList:
          | Array<{ startDate: string; endDate: string; amount: string }>
          | undefined;
        if (rawInput.irregularIncreaseList !== undefined && rawInput.irregularIncreaseList !== null) {
          parsedIrregularIncreaseList = validateAndNormalizeIrregularIncreaseList(
            rawInput.irregularIncreaseList,
          );
        }

        const prevEscCfg =
          landlordContract.escalationConfig && typeof landlordContract.escalationConfig === 'object'
            ? (landlordContract.escalationConfig as Record<string, unknown>)
            : {};
        const hasEscSubConfigInput =
          rawInput.escalationValues !== undefined || rawInput.irregularIncreaseList !== undefined;
        const nextEscalationConfig: Record<string, unknown> =
          nextEscalationType === 0 && !hasEscSubConfigInput
            ? {
                escalationValues: [],
                irregularIncreaseList: [],
              }
            : {
                escalationValues:
                  rawInput.escalationValues !== undefined
                    ? parsedEscalationValues ?? []
                    : escTypeChanged
                      ? []
                      : Array.isArray(prevEscCfg.escalationValues)
                        ? prevEscCfg.escalationValues
                        : [],
                irregularIncreaseList:
                  rawInput.irregularIncreaseList !== undefined
                    ? parsedIrregularIncreaseList ?? []
                    : escTypeChanged && nextEscalationType !== 3
                      ? []
                      : Array.isArray(prevEscCfg.irregularIncreaseList)
                        ? prevEscCfg.irregularIncreaseList
                        : [],
              };

        const prevCoverWithdraw = Array.isArray(landlordContract.otherExpensesSnapshot)
          ? (landlordContract.otherExpensesSnapshot as unknown[])
          : [];
        const prevWithdraw = Array.isArray(landlordContract.withdrawTermsSnapshot)
          ? (landlordContract.withdrawTermsSnapshot as unknown[])
          : [];
        const parsedCoverWithdraw =
          rawInput.coverWithdraw !== undefined
            ? requireLandlordFeeSnapshot(rawInput.coverWithdraw, 'coverWithdraw')
            : undefined;
        const parsedWithdraw =
          rawInput.withdraw !== undefined ? requireLandlordFeeSnapshot(rawInput.withdraw, 'withdraw') : undefined;
        const nextCoverWithdraw = parsedCoverWithdraw ?? prevCoverWithdraw;
        const nextWithdraw = parsedWithdraw ?? prevWithdraw;
        let prevIrregularPayList = Array.isArray(landlordContract.irregularPayConfig)
          ? (landlordContract.irregularPayConfig as unknown[])
          : undefined;
        const legacyIrregularNormalizeCtx = storedLandlordAdjustmentTerms(landlordContract);
        const inverseBasisChanged =
          toMoneyStr(nextDeposit) !== toMoneyStr(legacyIrregularNormalizeCtx.depositMoney ?? 0) ||
          (nextExtendType ?? null) !== (legacyIrregularNormalizeCtx.extendType ?? null) ||
          toMoneyStr(nextExtendRepair) !== toMoneyStr(legacyIrregularNormalizeCtx.extendRepairAmount ?? 0) ||
          nextStart !== legacyIrregularNormalizeCtx.hostingStartTime ||
          nextEnd !== legacyIrregularNormalizeCtx.hostingEndTime ||
          (nextFreeRentType ?? 0) !== (legacyIrregularNormalizeCtx.freeRentType ?? 0) ||
          optionalNonNegativeInt(nextFreeRentConfig.externalPreFreeRentDays) !==
            optionalNonNegativeInt(legacyIrregularNormalizeCtx.externalPreFreeRentDays) ||
          (Number(nextFreeRentConfig.freeRentYear) || 0) !== (legacyIrregularNormalizeCtx.freeRentYear ?? 0) ||
          (Number(nextFreeRentConfig.freeRentMonth) || 0) !== (legacyIrregularNormalizeCtx.freeRentMonth ?? 0) ||
          (Number(nextFreeRentConfig.freeRentDay) || 0) !== (legacyIrregularNormalizeCtx.freeRentDay ?? 0) ||
          canonicalLandlordFeeSignature(nextCoverWithdraw) !== canonicalLandlordFeeSignature(prevCoverWithdraw) ||
          canonicalLandlordFeeSignature(nextWithdraw) !== canonicalLandlordFeeSignature(prevWithdraw);
        // 请求自带完整合法新分期且要求重算时，不回推旧行，避免坏期号挡住新列表。
        // irregularPayList 与 expendBillList 都算完整新分期。
        const hasIncomingIrregularRows =
          (Array.isArray(rawInput.irregularPayList) && rawInput.irregularPayList.length > 0) ||
          (Array.isArray(rawInput.expendBillList) && rawInput.expendBillList.length > 0);
        const hasCompleteIncomingIrregularList = Boolean(
          rawInput.needRemakeBill === true && nextPaymentMethod === -1 && hasIncomingIrregularRows,
        );
        const prefetchedIncomingIrregularTerms = hasCompleteIncomingIrregularList
          ? resolveIrregularPayTermsFromInput(rawInput, { required: false, paymentMethod: -1 })
          : undefined;
        const skipLegacyRowFreeze = Boolean(
          prefetchedIncomingIrregularTerms && prefetchedIncomingIrregularTerms.length > 0,
        );
        const alreadyGross =
          readRentStageAmountKind(landlordContract.contractExtrasJson) === LANDLORD_RENT_STAGE_AMOUNT_KIND_GROSS;
        let materializedIrregular: LandlordBillPreviewInput['irregularPayList'] | undefined;
        // 未打 GROSS 且回推基础变了，就尝试冻结，与配置行存的是 stageAmount 还是净额无关。
        // 只有每一行都转换成功才覆盖配置并把分期表写成毛租；任一行失败则整份配置原样保留，不打 GROSS。
        // 已是 GROSS 的合同不再改写 irregularPayConfig。
        if (
          !alreadyGross &&
          !skipLegacyRowFreeze &&
          inverseBasisChanged &&
          prevIrregularPayList &&
          prevIrregularPayList.length > 0
        ) {
          materializedIrregular = tryConvertEveryStoredIrregularRow(
            prevIrregularPayList,
            legacyIrregularNormalizeCtx,
          );
          if (materializedIrregular && materializedIrregular.length > 0) {
            prevIrregularPayList = materializedIrregular;
          } else {
            materializedIrregular = undefined;
          }
        }
        const persistFrozenIrregular =
          Boolean(materializedIrregular && materializedIrregular.length > 0) &&
          rawInput.needRemakeBill !== true;
        // 非不规则、未标记、没有不规则行：仅保存时按写入账单当时的旧条款把分期固化成毛租。
        let markUnmarkedStagesGross =
          !alreadyGross &&
          !persistFrozenIrregular &&
          inverseBasisChanged &&
          rawInput.needRemakeBill !== true &&
          !(prevIrregularPayList && prevIrregularPayList.length > 0);

        const curEnd = formatDateOnly(landlordContract.contractEnd)!;
        if (
          rawInput.hostingEndTime !== undefined &&
          nextEnd !== curEnd &&
          nextPaymentMethod === -1 &&
          rawInput.needRemakeBill !== true
        ) {
          const coverageTerms = normalizeStoredIrregularPayTerms(
            prevIrregularPayList,
            legacyIrregularNormalizeCtx,
          );
          if (!coverageTerms || coverageTerms.length === 0) {
            throw new DomainHttpException(
              HttpStatus.BAD_REQUEST,
              ERROR_CODES.VALIDATION_ERROR,
              '托管结束日变更后与不规则分期覆盖范围不一致，须设置 needRemakeBill=true 重算账单',
            );
          }
          parseContractRentStageInputs(coverageTerms as unknown[], 'irregularPayConfig', {
            hostingStartTime: nextStart,
            hostingEndTime: nextEnd,
          });
        }

        if (existing.businessType === 'CENTRALIZED' && nextPaymentMethod === -1) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '集中式房源不支持不规则付款(paymentMethod=-1)',
          );
        }

        const hasIncomingIrregularTerms =
          Array.isArray(rawInput.irregularPayList) ||
          Array.isArray(rawInput.expendBillList);
        if (nextPaymentMethod === -1 && hasIncomingIrregularTerms && rawInput.needRemakeBill !== true) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '变更不规则分期条款须设置 needRemakeBill=true 重算账单',
          );
        }

        const requestedIrregularTerms = hasCompleteIncomingIrregularList
          ? prefetchedIncomingIrregularTerms
          : nextPaymentMethod === -1
            ? resolveIrregularPayTermsFromInput(rawInput, { required: false, paymentMethod: -1 })
            : undefined;
        const irregularPayListForPreview =
          nextPaymentMethod === -1 && rawInput.needRemakeBill === true
            ? requestedIrregularTerms ??
              normalizeStoredIrregularPayTerms(prevIrregularPayList, legacyIrregularNormalizeCtx) ??
              (() => {
                throw new DomainHttpException(
                  HttpStatus.BAD_REQUEST,
                  ERROR_CODES.VALIDATION_ERROR,
                  '不规则付款合同缺少有效的 irregularPayConfig 原始分期条款',
                );
              })()
            : undefined;

        if (
          nextPaymentMethod === -1 &&
          rawInput.needRemakeBill === true &&
          !requestedIrregularTerms &&
          (!prevIrregularPayList || prevIrregularPayList.length === 0)
        ) {
          throw new DomainHttpException(
            HttpStatus.BAD_REQUEST,
            ERROR_CODES.VALIDATION_ERROR,
            '不规则付款重算账单须同时提供 irregularPayList 或保留有效 irregularPayConfig',
          );
        }
        const irregularConfigAfterRemake =
          nextPaymentMethod === -1
            ? ((requestedIrregularTerms ??
                normalizeStoredIrregularPayTerms(prevIrregularPayList, legacyIrregularNormalizeCtx) ??
                []) as Prisma.InputJsonValue)
            : ([] as Prisma.InputJsonValue);

        const preview =
          rawInput.needRemakeBill === true
            ? this.previewLandlordExpendBills(tenant, {
                trustType: 'LEASED_FROM_LANDLORD',
                hostingStartTime: nextStart,
                hostingEndTime: nextEnd,
                joePrice: nextFloorPrice ?? toMoneyStr(landlordContract.rentPrice),
                priceUnit: nextPriceUnit,
                insideAreaSqm:
                  rawInput.insideAreaSqm !== undefined
                    ? rawInput.insideAreaSqm
                    : updated.totalAreaSqm
                      ? toMoneyStr(updated.totalAreaSqm)
                      : null,
                depositMoney: nextDeposit,
                paymentMethod: nextPaymentMethod,
                beforePostpone: nextAdvanceType,
                advanceDay: nextAdvanceDays,
                fixedDay: nextFixedDay,
                freeRentType: nextFreeRentType,
                freeRentYear: nextFreeRentConfig.freeRentYear,
                freeRentMonth: nextFreeRentConfig.freeRentMonth,
                freeRentDay: nextFreeRentConfig.freeRentDay,
                annualFreeRentDays: nextFreeRentConfig.annualFreeRentDays,
                irregularFreeRentList: nextFreeRentConfig.irregularFreeRentList,
                externalPreFreeRentDays: nextFreeRentConfig.externalPreFreeRentDays,
                addType: nextEscalationType,
                escalationValues: nextEscalationConfig.escalationValues,
                irregularIncreaseList: nextEscalationConfig.irregularIncreaseList,
                extendType: nextExtendType,
                extendRepairAmount: nextExtendRepair,
                coverWithdraw: nextCoverWithdraw,
                withdraw: nextWithdraw,
                irregularPayList: irregularPayListForPreview,
              })
            : null;

        if (
          preview &&
          nextFreeRentType === 5 &&
          preview.postFreeRentDays !== undefined &&
          (rawInput.freeDays === undefined || rawInput.freeDays === null)
        ) {
          nextFreeRentDays = preview.postFreeRentDays;
        }

        // Check settled/partial bills alignment BEFORE mutating bills/stages when remaking bills
        const settledBillIdByPayCount = new Map<number, string>();
        let settledDepositBillId: string | null = null;
        if (preview) {
          const settledBills = await tx.financeBill.findMany({
            where: {
              companyId: tenant.companyId,
              contractId: landlordContract.id,
              deletedAt: null,
              isInvalid: false,
              billStatus: { in: ['SETTLED', 'PARTIAL'] },
            },
            select: {
              id: true,
              billTerm: true,
              billPeriodStart: true,
              billPeriodEnd: true,
              receivableAmount: true,
              realAmount: true,
              billStatus: true,
            },
          });

          if (settledBills.length > 0) {
            for (const sb of settledBills) {
              // 押金单不参与期次匹配；金额不一致直接拒绝，避免重复出押金单。
              if (sb.billTerm === '押金') {
                const expected = preview.depositBill?.amount ?? null;
                if (expected == null || toMoneyStr(sb.receivableAmount) !== expected) {
                  throw new DomainHttpException(
                    HttpStatus.BAD_REQUEST,
                    ERROR_CODES.VALIDATION_ERROR,
                    `已结算押金单 ${sb.id} 金额与重算押金不一致，无法复用已结账单`,
                  );
                }
                settledDepositBillId = sb.id;
                continue;
              }
              const sbStart = formatDateOnly(sb.billPeriodStart);
              const sbEnd = formatDateOnly(sb.billPeriodEnd);
              const matchedStage = preview.stages.find((stage) => {
                if (!sbStart || !sbEnd) return false;
                if (stage.startDate !== sbStart || stage.endDate !== sbEnd) return false;
                if (sb.billTerm) {
                  const fromTerm = parseHostingBillPeriodIndex(sb.billTerm);
                  if (fromTerm != null) {
                    if (fromTerm !== stage.payCount) return false;
                  } else if (sb.billTerm !== `第${stage.payCount}期`) {
                    return false;
                  }
                }
                return !settledBillIdByPayCount.has(stage.payCount);
              });
              if (!matchedStage) {
                throw new DomainHttpException(
                  HttpStatus.BAD_REQUEST,
                  ERROR_CODES.VALIDATION_ERROR,
                  '合同存在已结算或部分结算账单，变更付款周期或托管起止日会导致已结账期错位，请先处理已结账单或选择不重算账单(needRemakeBill=false)',
                );
              }
              const stageNet = toMoneyStr(matchedStage.netPayableOrReceivable);
              const billRecv = toMoneyStr(sb.receivableAmount);
              const billReal = toMoneyStr(sb.realAmount);
              if (billRecv !== stageNet) {
                throw new DomainHttpException(
                  HttpStatus.BAD_REQUEST,
                  ERROR_CODES.VALIDATION_ERROR,
                  `已结算账单 ${sb.billTerm ?? sb.id} 应收金额与重算预览不一致，无法复用已结账单`,
                );
              }
              if (
                (sb.billStatus === 'SETTLED' || sb.billStatus === 'PARTIAL') &&
                billReal !== stageNet
              ) {
                throw new DomainHttpException(
                  HttpStatus.BAD_REQUEST,
                  ERROR_CODES.VALIDATION_ERROR,
                  `已结算账单 ${sb.billTerm ?? sb.id} 实收金额与重算预览不一致，无法复用已结账单`,
                );
              }
              settledBillIdByPayCount.set(matchedStage.payCount, sb.id);
            }
          }
        }

        if (persistFrozenIrregular && materializedIrregular) {
          for (const row of materializedIrregular) {
            await tx.contractRentStage.updateMany({
              where: {
                companyId: tenant.companyId,
                contractId: landlordContract.id,
                payCount: row.payCount,
              },
              data: { stageAmount: String(row.stageAmount) },
            });
          }
        }

        if (markUnmarkedStagesGross) {
          const storedStages = await tx.contractRentStage.findMany({
            where: { companyId: tenant.companyId, contractId: landlordContract.id },
            orderBy: { payCount: 'asc' },
          });
          if (storedStages.length === 0) {
            markUnmarkedStagesGross = false;
          } else {
            const storedBills = await tx.financeBill.findMany({
              where: {
                companyId: tenant.companyId,
                contractId: landlordContract.id,
                deletedAt: null,
              },
              orderBy: { tradeDate: 'asc' },
              select: { billTerm: true, receivableAmount: true, sourceType: true, billStatus: true },
            });
            const stageInputs = storedStages.map((stage) => ({
              payCount: stage.payCount,
              startDate: formatDateOnly(stage.startDate) ?? '',
              endDate: formatDateOnly(stage.endDate) ?? '',
              stageAmount: toMoneyStr(stage.stageAmount),
            }));
            const displayed = displayLandlordRentStageAmounts({
              rentStageAmountKind: null,
              stages: stageInputs,
              billNetByPayCount: billNetByPayCount(storedBills),
              terms: legacyIrregularNormalizeCtx,
            });
            for (let index = 0; index < storedStages.length; index += 1) {
              const stage = storedStages[index]!;
              await tx.contractRentStage.updateMany({
                where: {
                  companyId: tenant.companyId,
                  contractId: landlordContract.id,
                  payCount: stage.payCount,
                },
                data: { stageAmount: displayed[index]! },
              });
            }
          }
        }

        await tx.contractTreaty.update({
          where: { id: landlordContract.id },
          data: {
            contractStart: parseIsoDate(nextStart, 'hostingStartTime'),
            contractEnd: parseIsoDate(nextEnd, 'hostingEndTime'),
            leaseStart: parseIsoDate(nextStart, 'hostingStartTime'),
            leaseEnd: parseIsoDate(nextEnd, 'hostingEndTime'),
            ...(nextFloorPrice !== undefined && nextFloorPrice !== null ? { rentPrice: nextFloorPrice } : {}),
            depositMoney: nextDeposit,
            ...(rawInput.paymentMethod !== undefined ? { paymentMethodCode: String(nextPaymentMethod) } : {}),
            ...(nextChannelDicId !== undefined ? { channelDicId: nextChannelDicId } : {}),
            priceUnit: nextPriceUnit,
            advanceType: nextAdvanceType,
            advanceDays: nextAdvanceDays,
            fixedDay: nextFixedDay,
            freeRentType: nextFreeRentType,
            freeRentDays: nextFreeRentDays,
            freeRentConfig: nextFreeRentConfig as Prisma.InputJsonValue,
            escalationType: nextEscalationType,
            escalationConfig: nextEscalationConfig as Prisma.InputJsonValue,
            ...(persistFrozenIrregular
              ? {
                  irregularPayConfig: materializedIrregular as unknown as Prisma.InputJsonValue,
                  contractExtrasJson: withGrossRentStageKind(landlordContract.contractExtrasJson),
                }
              : {}),
            ...(rawInput.needRemakeBill === true && preview
              ? {
                  irregularPayConfig: irregularConfigAfterRemake,
                  contractExtrasJson: {
                    ...(landlordContract.contractExtrasJson &&
                    typeof landlordContract.contractExtrasJson === 'object' &&
                    !Array.isArray(landlordContract.contractExtrasJson)
                      ? (landlordContract.contractExtrasJson as Record<string, unknown>)
                      : {}),
                    rentStageAmountKind: LANDLORD_RENT_STAGE_AMOUNT_KIND_GROSS,
                  } as Prisma.InputJsonValue,
                }
              : {}),
            ...(markUnmarkedStagesGross
              ? { contractExtrasJson: withGrossRentStageKind(landlordContract.contractExtrasJson) }
              : {}),
            ...(parsedCoverWithdraw !== undefined
              ? { otherExpensesSnapshot: parsedCoverWithdraw as Prisma.InputJsonValue }
              : {}),
            ...(parsedWithdraw !== undefined
              ? { withdrawTermsSnapshot: parsedWithdraw as Prisma.InputJsonValue }
              : {}),
            repairPlanType: nextExtendType,
            repairPlanDays: nextExtendDays,
            repairPlanAmount: nextExtendRepair,
            ...(rawInput.salesmanMemberId !== undefined
              ? { salesmanMemberId: (rawInput.salesmanMemberId as string | null) ?? null }
              : {}),
            ...(rawInput.helperMemberId !== undefined
              ? { helperMemberId: (rawInput.helperMemberId as string | null) ?? null }
              : {}),
            ...(rawInput.butlerMemberId !== undefined
              ? { housekeeperMemberId: (rawInput.butlerMemberId as string | null) ?? null }
              : {}),
            ...(rawInput.landlordName !== undefined && rawInput.landlordName
              ? { counterpartyNameSnapshot: String(rawInput.landlordName).trim().slice(0, 120) }
              : existing.landlordNature === 'ENTERPRISE' && nextEnterpriseName
                ? { counterpartyNameSnapshot: nextEnterpriseName.slice(0, 120) }
                : {}),
            ...(nextEnterpriseLegalPersonName !== undefined ? { legalPersonName: nextEnterpriseLegalPersonName } : {}),
            ...(nextEnterpriseLegalPersonCardType !== undefined
              ? { legalPersonIdType: nextEnterpriseLegalPersonCardType }
              : {}),
            ...(nextEnterpriseLegalPersonIdRaw !== undefined
              ? {
                  legalPersonIdEncrypted: nextEnterpriseLegalPersonIdRaw
                    ? encryptPii(nextEnterpriseLegalPersonIdRaw)
                    : null,
                }
              : {}),
            ...(nextEnterpriseOperatorName !== undefined ? { operatorName: nextEnterpriseOperatorName } : {}),
            ...(nextEnterpriseOperatorCardType !== undefined
              ? { operatorIdType: nextEnterpriseOperatorCardType }
              : {}),
            ...(nextEnterpriseOperatorIdRaw !== undefined
              ? {
                  operatorIdEncrypted: nextEnterpriseOperatorIdRaw
                    ? encryptPii(nextEnterpriseOperatorIdRaw)
                    : null,
                }
              : {}),
            ...(nextPhone
              ? {
                  counterpartyPhoneEncrypted: encryptPii(nextPhone),
                  counterpartyPhoneHash: hmacBlindIndex(nextPhone),
                  counterpartyPhoneMasked: maskPhone(nextPhone),
                }
              : {}),
            version: { increment: 1 },
          },
        });

        if (preview) {
          // Cancel ONLY unpaid bills, preserving SETTLED/PARTIAL bills intact
          await tx.financeBill.updateMany({
            where: {
              companyId: tenant.companyId,
              contractId: landlordContract.id,
              deletedAt: null,
              billStatus: { in: ['PENDING', 'OVERDUE'] },
            },
            data: { billStatus: 'CANCELLED', isInvalid: true, version: { increment: 1 } },
          });

          await tx.contractRentStage.deleteMany({
            where: { companyId: tenant.companyId, contractId: landlordContract.id },
          });

          const addrSnapshot = `${existing.community.address} ${updated.doorNumber}`.trim();
          for (const stage of preview.stages) {
            const billTerm = `第${stage.payCount}期`;
            let billId: string | null = settledBillIdByPayCount.get(stage.payCount) ?? null;
            if (!billId) {
              const bill = await tx.financeBill.create({
                data: {
                  companyId: tenant.companyId,
                  billCode: buildRandomCode('LDB'),
                  storeId: updated.storeId,
                  housingId: updated.id,
                  roomId: landlordContract.roomId,
                  contractId: landlordContract.id,
                  sourceType: 'CONTRACT_CYCLE',
                  tradeDirection: 'PAYABLE',
                  counterpartyType: 'LANDLORD',
                  counterpartyName: updated.landlordName ?? landlordContract.counterpartyNameSnapshot,
                  propertyAddressSnapshot: addrSnapshot.slice(0, 255),
                  houseCodeSnapshot: updated.houseCode,
                  billTerm,
                  billPeriodStart: parseIsoDate(stage.startDate, 'stage.startDate'),
                  billPeriodEnd: parseIsoDate(stage.endDate, 'stage.endDate'),
                  tradeDate: parseIsoDate(stage.dueDate, 'stage.dueDate'),
                  receivableAmount: stage.netPayableOrReceivable,
                  realAmount: '0.00',
                  debtAmount: stage.netPayableOrReceivable,
                  billStatus: 'PENDING',
                  salesmanMemberId: updated.salesmanMemberId,
                  helperMemberId: updated.helperMemberId,
                  butlerMemberId: updated.butlerMemberId,
                },
              });
              billId = bill.id;
            }
            await tx.contractRentStage.create({
              data: {
                companyId: tenant.companyId,
                contractId: landlordContract.id,
                payCount: stage.payCount,
                startDate: parseIsoDate(stage.startDate, 'stage.startDate'),
                endDate: parseIsoDate(stage.endDate, 'stage.endDate'),
                dueDate: parseIsoDate(stage.dueDate, 'stage.dueDate'),
                freeRentDays: stage.freeRentDays,
                stageAmount: landlordExpendStageRentAmount(stage),
                generatedBillId: billId,
              },
            });
          }

          if (preview.depositBill && !settledDepositBillId) {
            await createLandlordDepositBillInTx(tx, {
              companyId: tenant.companyId,
              storeId: updated.storeId,
              housingId: updated.id,
              roomId: landlordContract.roomId,
              contractId: landlordContract.id,
              counterpartyName: updated.landlordName ?? landlordContract.counterpartyNameSnapshot,
              addressSnapshot: `${existing.community.address} ${updated.doorNumber}`.trim(),
              houseCodeSnapshot: updated.houseCode,
              salesmanMemberId: updated.salesmanMemberId,
              helperMemberId: updated.helperMemberId,
              butlerMemberId: updated.butlerMemberId,
              depositBill: preview.depositBill,
            });
          }
        }
      }

      await appendAuditLog(tx, {
        companyId: tenant.companyId,
        entityType: 'Housing',
        entityId: updated.id,
        actionCode: mode === 'PERFECT' ? 'HOUSING_LANDLORD_PERFECTED' : 'HOUSING_UPDATED',
        actorMemberId: tenant.memberId,
        requestId: tenant.requestId,
        afterState: {
          mode,
          needRemakeBill: Boolean(rawInput.needRemakeBill),
          version: updated.version,
        },
      });

      const perms = evaluateFieldPermissions(tenant);
      return {
        id: updated.id,
        storeId: updated.storeId,
        communityId: updated.communityId,
        communityName: existing.community.communityName,
        address: existing.community.address,
        businessType: updated.businessType,
        trustType: updated.trustType,
        houseCode: updated.houseCode,
        doorNumber: updated.doorNumber,
        huxing: updated.huxing,
        ownerFloorPrice:
          perms.viewHouseJoePrice && updated.ownerFloorPrice ? toMoneyStr(updated.ownerFloorPrice) : null,
        salesmanMemberId: updated.salesmanMemberId,
        helperMemberId: updated.helperMemberId,
        butlerMemberId: updated.butlerMemberId,
        version: updated.version,
      };
    });
  }

  async getLandlordDetail(tenant: TenantContext, housingId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const h = await tx.housing.findFirst({
        where: { id: housingId, companyId: tenant.companyId, deletedAt: null },
        include: {
          community: true,
          store: { select: { id: true, storeName: true } },
          salesman: { select: { id: true, displayName: true } },
          helper: { select: { id: true, displayName: true } },
          butler: { select: { id: true, displayName: true } },
          rooms: {
            where: { deletedAt: null },
            include: { deliveryAssets: true },
          },
          contractTreaties: {
            where: { deletedAt: null, rentType: 'LANDLORD_PAYABLE' },
            orderBy: { createdAt: 'desc' },
            take: 1,
            include: {
              rentStages: { orderBy: { payCount: 'asc' } },
              financeBills: {
                where: { deletedAt: null },
                orderBy: { tradeDate: 'asc' },
              },
            },
          },
        },
      });

      if (!h) {
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房源不存在');
      }

      await assertHousingInScope(tx, tenant, h);

      const perms = evaluateFieldPermissions(tenant);
      const coreCtx = await loadCoreFieldAccessContext(tx, tenant.companyId, tenant.positionId);
      const selfMatch = {
        isCreator: h.creatorMemberId === tenant.memberId,
        isSalesman: h.salesmanMemberId === tenant.memberId,
        isButler: h.butlerMemberId === tenant.memberId,
      };

      const canViewPrice =
        perms.viewHouseJoePrice &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'purchasePrice', selfMatch);
      const canViewLandlordName =
        perms.viewHouseName &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'landlordName', selfMatch);
      const canViewLandlordPhone =
        perms.viewHousePhone &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'landlordPhone', selfMatch);
      const canViewLandlordId =
        perms.viewIdCard &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'landlordIdCard', selfMatch);
      const canViewTransferAccounts =
        perms.viewTransferAccounts &&
        (!coreCtx || canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'payeeName', selfMatch));
      const canViewAccountNumber =
        perms.viewAccountNumber &&
        (!coreCtx || canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'bankCardNo', selfMatch));
      const canViewTransferBank =
        perms.viewTransferBank &&
        (!coreCtx || canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'bankName', selfMatch));
      const canViewHouseDeposit =
        perms.viewHouseDepositMoney &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'LANDLORD', 'houseDeposit', selfMatch);
      const canViewHelperName =
        perms.viewTenantsHelperName &&
        canAccessCoreField(tenant, coreCtx, h.businessType, 'TENANT', 'assistantName', selfMatch);

      const lc = h.contractTreaties[0] ?? null;
      const depositStagePayCount =
        lc && lc.rentStages.length > 0
          ? Math.min(...lc.rentStages.map((s) => s.payCount))
          : 1;
      const maskCompositeMoney = (value: string, payCount: number) => {
        if (payCount === depositStagePayCount) {
          return canViewPrice && canViewHouseDeposit ? value : '***';
        }
        return canViewPrice ? value : '***';
      };
      const projectDraft = parseProjectRegistrationDraft(h.projectRegistrationDraft);
      const incompleteCentralizedProject = projectDraft?.incompleteProject === true;
      const draftHostingTerms = projectDraft?.hostingContractTerms ?? null;

      let projectedOwnershipMeta: Record<string, unknown> | null = null;
      if (
        h.propertyOwnershipMeta &&
        typeof h.propertyOwnershipMeta === 'object' &&
        !Array.isArray(h.propertyOwnershipMeta)
      ) {
        const rawMeta = { ...(h.propertyOwnershipMeta as Record<string, unknown>) };
        delete rawMeta.ownerIdCardEncrypted;
        delete rawMeta.ownerPhoneEncrypted;
        if (!canViewLandlordName && typeof rawMeta.ownerName === 'string' && rawMeta.ownerName.trim()) {
          rawMeta.ownerName = maskPersonName(rawMeta.ownerName);
        }
        if (!canViewLandlordId && 'ownerIdCardMasked' in rawMeta) {
          rawMeta.ownerIdCardMasked = null;
        }
        if (!canViewLandlordPhone && 'ownerPhoneMasked' in rawMeta) {
          rawMeta.ownerPhoneMasked = null;
        }
        if (Array.isArray(rawMeta.additionalOwners)) {
          rawMeta.additionalOwners = rawMeta.additionalOwners.map((row) => {
            const item = row && typeof row === 'object' ? { ...(row as Record<string, unknown>) } : {};
            delete item.ownerIdCardEncrypted;
            delete item.ownerPhoneEncrypted;
            if (!canViewLandlordName && typeof item.ownerName === 'string' && item.ownerName.trim()) {
              item.ownerName = maskPersonName(item.ownerName);
            }
            if (!canViewLandlordId && 'ownerIdCardMasked' in item) item.ownerIdCardMasked = null;
            if (!canViewLandlordPhone && 'ownerPhoneMasked' in item) item.ownerPhoneMasked = null;
            return item;
          });
          rawMeta.additionalOwners = ensureOwnerRowKeys(rawMeta.additionalOwners);
        }
        projectedOwnershipMeta = rawMeta;
      }

      const projectedEnterpriseInfo =
        h.landlordNature === 'ENTERPRISE' ||
        h.enterpriseName ||
        h.enterpriseLegalPersonName ||
        h.enterpriseOperatorName
          ? {
              companyName: h.enterpriseName
                ? canViewLandlordName
                  ? h.enterpriseName
                  : maskPersonName(h.enterpriseName)
                : null,
              legalPersonName: h.enterpriseLegalPersonName
                ? canViewLandlordName
                  ? h.enterpriseLegalPersonName
                  : maskPersonName(h.enterpriseLegalPersonName)
                : null,
              legalPersonIdType: h.enterpriseLegalPersonCardType ?? null,
              operatorName: h.enterpriseOperatorName
                ? canViewLandlordName
                  ? h.enterpriseOperatorName
                  : maskPersonName(h.enterpriseOperatorName)
                : null,
              operatorIdType: h.enterpriseOperatorCardType ?? null,
            }
          : null;

      return {
        id: h.id,
        storeId: h.storeId,
        storeName: h.store.storeName,
        groupId: h.groupId,
        communityId: h.communityId,
        communityName: h.community.communityName,
        address: h.community.address,
        businessType: h.businessType,
        trustType: h.trustType,
        houseCode: h.houseCode,
        building: h.building,
        unitName: h.unitName,
        doorNumber: h.doorNumber,
        huxing: h.huxing,
        floorNumber: h.floorNumber,
        totalFloors: h.totalFloor,
        hasElevator: h.hasElevator,
        housingType: h.housingType,
        decorationStateCode: h.decorationStateCode,
        insideAreaSqm: h.totalAreaSqm ? toMoneyStr(h.totalAreaSqm) : null,
        ownerFloorPrice: canViewPrice && h.ownerFloorPrice ? toMoneyStr(h.ownerFloorPrice) : null,
        joePrice: canViewPrice && h.ownerFloorPrice ? toMoneyStr(h.ownerFloorPrice) : null,
        extendType: lc?.repairPlanType ?? null,
        extendLeaseDay: lc?.repairPlanDays ?? 0,
        extendRepairAmount: lc?.repairPlanAmount ? toMoneyStr(lc.repairPlanAmount) : '0.00',
        salesmanMemberId: h.salesmanMemberId,
        salesmanName: h.salesman?.displayName ?? null,
        helperMemberId: h.helperMemberId,
        helperName: h.helper?.displayName
          ? canViewHelperName
            ? h.helper.displayName
            : maskPersonName(h.helper.displayName)
          : null,
        butlerMemberId: h.butlerMemberId,
        butlerName: h.butler?.displayName ?? null,
        channelDicId: h.channelDicId ?? lc?.channelDicId ?? null,
        landlordNature: h.landlordNature,
        landlordName: canViewLandlordName
          ? h.landlordName
          : h.landlordName
            ? maskPersonName(h.landlordName)
            : null,
        landlordPhoneMasked: canViewLandlordPhone ? h.landlordPhoneMasked : h.landlordPhoneMasked ? '***********' : null,
        landlordIdCardMasked: canViewLandlordId ? h.landlordIdCardMasked : h.landlordIdCardMasked ? '******************' : null,
        enterpriseName: h.enterpriseName
          ? canViewLandlordName
            ? h.enterpriseName
            : maskPersonName(h.enterpriseName)
          : null,
        enterpriseInfo: projectedEnterpriseInfo,
        payeeAccount:
          canViewTransferAccounts || canViewAccountNumber || canViewTransferBank
            ? {
                transferAccounts: h.payeeName
                  ? canViewTransferAccounts
                    ? h.payeeName
                    : maskPersonName(h.payeeName)
                  : null,
                accountNumberMasked: canViewAccountNumber ? h.payeeBankAccountMasked : null,
                transferBank: canViewTransferBank ? h.payeeBankName : null,
              }
            : null,
        propertyOwnershipMeta: projectedOwnershipMeta,
        utilityCardNumbers: h.deliveryCardNumbers,
        deliveryItems: h.rooms.flatMap((r) => r.deliveryAssets),
        landlordContract: lc
          ? {
              id: lc.id,
              contractNo: lc.contractNo,
              contractStatus: lc.contractStatus,
              hostingStartTime: formatDateOnly(lc.contractStart),
              hostingEndTime: formatDateOnly(lc.contractEnd),
              rentPrice: canViewPrice ? toMoneyStr(lc.rentPrice) : null,
              depositMoney: canViewHouseDeposit ? toMoneyStr(lc.depositMoney) : null,
              paymentMethod: resolveExistingPaymentMethod(lc.paymentMethodCode),
              priceUnit: lc.priceUnit,
              beforePostpone: lc.advanceType,
              advanceType: lc.advanceType,
              advanceDay: lc.advanceDays,
              advanceDays: lc.advanceDays,
              fixedDay: lc.fixedDay ?? null,
              extendType: lc.repairPlanType,
              extendLeaseDay: lc.repairPlanDays,
              extendRepairAmount: lc.repairPlanAmount ? toMoneyStr(lc.repairPlanAmount) : null,
              freeRentType: lc.freeRentType,
              freeRentDays: lc.freeRentDays,
              freeRentConfig: lc.freeRentConfig,
              addType: lc.escalationType,
              escalationType: lc.escalationType,
              escalationConfig: lc.escalationConfig,
              rentStages: (() => {
                const displayAmounts = displayLandlordRentStageAmounts({
                  rentStageAmountKind: readRentStageAmountKind(lc.contractExtrasJson),
                  stages: lc.rentStages.map((s) => ({
                    payCount: s.payCount,
                    startDate: formatDateOnly(s.startDate)!,
                    endDate: formatDateOnly(s.endDate)!,
                    stageAmount: toMoneyStr(s.stageAmount),
                  })),
                  billNetByPayCount: billNetByPayCount(lc.financeBills),
                  terms: storedLandlordAdjustmentTerms(lc),
                });
                return lc.rentStages.map((s, idx) => ({
                  payCount: s.payCount,
                  startDate: formatDateOnly(s.startDate),
                  endDate: formatDateOnly(s.endDate),
                  dueDate: formatDateOnly(s.dueDate),
                  freeRentDays: s.freeRentDays,
                  stageAmount: maskCompositeMoney(displayAmounts[idx] ?? toMoneyStr(s.stageAmount), s.payCount),
                  generatedBillId: s.generatedBillId,
                }));
              })(),
              bills: lc.financeBills.map((b) => {
                const fromTerm = parseHostingBillPeriodIndex(b.billTerm);
                // 独立押金单的账期是整份合同，不能按第 2 期规则只看房价权限。
                const isDepositBill = b.billTerm === '押金';
                const billPayCount = fromTerm ?? (isDepositBill ? depositStagePayCount : 2);
                const maskAmt = (v: string | number | { toString(): string }) =>
                  maskCompositeMoney(toMoneyStr(v), billPayCount);
                return {
                  id: b.id,
                  billCode: b.billCode,
                  billTerm: b.billTerm,
                  tradeDate: formatDateOnly(b.tradeDate),
                  receivableAmount: maskAmt(b.receivableAmount),
                  realAmount: maskAmt(b.realAmount),
                  debtAmount: maskAmt(b.debtAmount),
                  billStatus: b.billStatus,
                };
              }),
            }
          : draftHostingTerms && h.trustType === 'LEASED_FROM_LANDLORD'
            ? {
                id: '',
                contractNo: '',
                contractStatus: 'DRAFT',
                hostingStartTime:
                  typeof draftHostingTerms.hostingStartTime === 'string' ? draftHostingTerms.hostingStartTime : null,
                hostingEndTime:
                  typeof draftHostingTerms.hostingEndTime === 'string' ? draftHostingTerms.hostingEndTime : null,
                rentPrice:
                  canViewPrice && draftHostingTerms.joePrice != null
                    ? String(draftHostingTerms.joePrice)
                    : canViewPrice && draftHostingTerms.ownerFloorPrice != null
                      ? String(draftHostingTerms.ownerFloorPrice)
                      : null,
                depositMoney:
                  canViewHouseDeposit && draftHostingTerms.depositMoney != null
                    ? String(draftHostingTerms.depositMoney)
                    : null,
                paymentMethod:
                  typeof draftHostingTerms.paymentMethod === 'number'
                    ? draftHostingTerms.paymentMethod
                    : Number(draftHostingTerms.paymentMethod ?? 1) || 1,
                priceUnit:
                  (draftHostingTerms.priceUnit as 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY') ??
                  'PER_MONTH',
                beforePostpone:
                  (draftHostingTerms.beforePostpone as 'ADVANCE' | 'POSTPONE' | 'FIXED') ?? 'ADVANCE',
                advanceType:
                  (draftHostingTerms.beforePostpone as 'ADVANCE' | 'POSTPONE' | 'FIXED') ?? 'ADVANCE',
                advanceDay: Number(draftHostingTerms.advanceDay ?? draftHostingTerms.advanceDays ?? 5),
                advanceDays: Number(draftHostingTerms.advanceDay ?? draftHostingTerms.advanceDays ?? 5),
                fixedDay:
                  draftHostingTerms.fixedDay !== undefined && draftHostingTerms.fixedDay !== null
                    ? Number(draftHostingTerms.fixedDay)
                    : null,
                extendType: Number(draftHostingTerms.extendType ?? 1) as 1 | 2 | 3 | 4 | 5,
                extendLeaseDay: Number(draftHostingTerms.extendLeaseDay ?? 30),
                extendRepairAmount: String(draftHostingTerms.extendRepairAmount ?? '0.00'),
                freeRentType: Number(draftHostingTerms.freeRentType ?? 0),
                freeRentConfig: {
                  freeRentYear: Number(draftHostingTerms.freeRentYear ?? 0),
                  freeRentMonth: Number(draftHostingTerms.freeRentMonth ?? 0),
                  freeRentDay: Number(draftHostingTerms.freeRentDay ?? 0),
                  annualFreeRentDays: Array.isArray(draftHostingTerms.annualFreeRentDays)
                    ? (draftHostingTerms.annualFreeRentDays as number[])
                    : [],
                  irregularFreeRentList: Array.isArray(draftHostingTerms.irregularFreeRentList)
                    ? draftHostingTerms.irregularFreeRentList
                    : [],
                },
                addType: Number(draftHostingTerms.addType ?? draftHostingTerms.escalationType ?? 0) as 0 | 1 | 2 | 3,
                escalationType: Number(draftHostingTerms.addType ?? draftHostingTerms.escalationType ?? 0) as 0 | 1 | 2 | 3,
                escalationConfig: {
                  escalationValues: Array.isArray(draftHostingTerms.escalationValues)
                    ? (draftHostingTerms.escalationValues as number[])
                    : [],
                  irregularIncreaseList: Array.isArray(draftHostingTerms.irregularIncreaseList)
                    ? draftHostingTerms.irregularIncreaseList
                    : [],
                },
                rentStages: [],
                bills: [],
              }
            : null,
        incompleteCentralizedProject,
        centralizedRoomTypesDraft: Array.isArray(projectDraft?.roomTypesConfig)
          ? projectDraft.roomTypesConfig
          : Array.isArray(h.roomTypesConfig)
            ? h.roomTypesConfig
            : [],
        version: h.version,
        _fieldPermissions: perms,
        fieldMasking: perms,
        _coreRestrictedFields: {
          landlordName: !canViewLandlordName,
          landlordPhone: !canViewLandlordPhone,
          landlordIdCard: !canViewLandlordId,
          payeeName: !canViewTransferAccounts,
          bankCardNo: !canViewAccountNumber,
          bankName: !canViewTransferBank,
        },
      };
    });
  }

  async getRoomSignPrecheck(tenant: TenantContext, roomId: string) {
    return this.prisma.withTenant(tenant.companyId, async (tx) => {
      const room = await tx.room.findFirst({
        where: { id: roomId, companyId: tenant.companyId, deletedAt: null },
        include: {
          housing: {
            include: {
              community: true,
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
        throw new DomainHttpException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, '房间不存在');
      }
      await assertHousingInScope(tx, tenant, room.housing);

      const roomContracts = await tx.contractTreaty.findMany({
        where: {
          companyId: tenant.companyId,
          roomId: room.id,
          deletedAt: null,
          rentType: 'TENANT_RECEIVABLE',
          contractStatus: { in: ['ACTIVE', 'CHECKING_OUT', 'PENDING_BEFORE_AUDIT', 'PENDING_AFTER_AUDIT', 'TO_BE_SIGNED'] },
        },
        select: { id: true, contractNo: true, contractStatus: true },
      });
      const activeTenantContract = roomContracts[0] ?? null;
      const checkoutEntityIds = Array.from(
        new Set([
          room.id,
          ...(room.activeContractId ? [room.activeContractId] : []),
          ...roomContracts.map((c) => c.id),
        ]),
      );

      const [
        pendingCheckouts,
        pendingApprovals,
        depositBills,
        earnestDeductionBasis,
        verifyRecord,
        rules,
      ] = await Promise.all([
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
        tx.financeBill.findMany({
          where: {
            companyId: tenant.companyId,
            roomId: room.id,
            deletedAt: null,
            sourceType: 'DEPOSIT_EARNEST',
            billStatus: { not: 'CANCELLED' },
          },
          select: {
            id: true,
            billCode: true,
            counterpartyName: true,
            receivableAmount: true,
            realAmount: true,
            billStatus: true,
            helperMemberId: true,
          },
        }),
        // 多笔有效应收时预检不给出抵扣额，表单仍可取消自动抵扣后提交。
        getRoomEarnestDeductionBasisInTx(tx, room.id, { rejectAmbiguous: false }),
        tx.propertyVerifyRecord.findFirst({
          where: {
            companyId: tenant.companyId,
            OR: [{ roomId: room.id }, { houseCode: room.houseCode }],
            verifyStatus: { in: ['VERIFIED', 'FILED'] },
          },
          orderBy: { verifiedAt: 'desc' },
        }),
        tx.businessRuleConfig.findMany({
          where: {
            companyId: tenant.companyId,
            ruleDomain: { in: ['AUDIT_GATE', 'CRM_PROTECT', 'RENTAL_DEFAULT'] },
          },
          select: { ruleDomain: true, ruleKey: true, businessType: true, rulePayload: true },
        }),
      ]);

      const gateRule = rules.find((r) => r.ruleDomain === 'AUDIT_GATE' && r.ruleKey === 'contract_gates');
      const gatePayload = (gateRule?.rulePayload || {}) as Record<string, unknown>;
      const requirePropertyVerify = Boolean(gatePayload.requirePropertyVerifyBeforeSign);

      const blockers: Array<{ code: string; message: string }> = [];
      const warnings: string[] = [];

      if (room.isFrozen) {
        blockers.push({ code: 'ROOM_FROZEN', message: '房源已冻结，禁止签约' });
      }
      if (activeTenantContract) {
        blockers.push({
          code: 'ROOM_OCCUPIED',
          message: `房间已有有效或待审租客合同(${activeTenantContract.contractNo})`,
        });
      }
      if (pendingCheckouts > 0 || pendingApprovals > 0 || room.treatCheckOut) {
        blockers.push({
          code: 'PENDING_CHECKOUT',
          message: '房间存在退租/转租流程或审批中，暂不可签约',
        });
      }
      if (requirePropertyVerify && !verifyRecord) {
        blockers.push({
          code: 'PROPERTY_VERIFY_REQUIRED',
          message: '企业已开启核验后方可签约规则，当前房间尚未完成房源核验',
        });
      }

      const landlordContract = room.housing.contractTreaties[0] ?? null;
      const landlordEndTime = landlordContract ? formatDateOnly(landlordContract.contractEnd) : null;
      if (landlordEndTime) {
        warnings.push(`关联房东合同到期日为 ${landlordEndTime}`);
      }

      const housing = room.housing;
      const insideArea = room.insideAreaSqm;
      const store = await tx.storeFront.findFirst({
        where: { id: housing.storeId, companyId: tenant.companyId, deletedAt: null },
        select: { storeName: true },
      });

      const availableDeposits = depositBills.map((bill) => ({
        id: bill.id,
        billCode: bill.billCode,
        customerName: bill.counterpartyName,
        amount: toMoneyStr(bill.receivableAmount),
        paidAmount: toMoneyStr(bill.realAmount),
        refundableAmount: bill.id === earnestDeductionBasis?.earnestBillId ? earnestDeductionBasis.amount : '0.00',
        billStatus: bill.billStatus,
        helperMemberId: bill.helperMemberId,
      }));

      return {
        roomId: room.id,
        housingId: room.housingId,
        businessType: room.businessType,
        houseCode: room.houseCode,
        roomNumber: room.roomNumber,
        huxing: housing.huxing?.trim() || null,
        insideAreaSqm: insideArea != null ? toMoneyStr(insideArea) : null,
        totalAreaSqm: housing.totalAreaSqm != null ? toMoneyStr(housing.totalAreaSqm) : null,
        storeName: store?.storeName ?? null,
        recordedAt: formatDateOnly(room.createdAt),
        communityName: housing.community.communityName,
        doorNumber: housing.doorNumber,
        leaseState: room.leaseState,
        isFrozen: room.isFrozen,
        canSign: blockers.length === 0,
        blockers,
        warnings,
        landlordEndTime,
        propertyVerify: {
          required: requirePropertyVerify,
          verified: Boolean(verifyRecord),
          verifyNo: verifyRecord?.verifyNo ?? null,
          verifyStatus: verifyRecord?.verifyStatus ?? 'UNVERIFIED',
        },
        availableDeposits,
        pricingAmount: toMoneyStr(room.pricingAmount),
      };
    });
  }
}

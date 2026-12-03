import { z } from 'zod';
import { isContactDisplayPlaceholder } from './masked-placeholder';

/** 为接收明文的写入 DTO 保留原有长度和可空规则。 */
export function writablePii(schema: z.ZodString) {
  return schema.refine((value) => !isContactDisplayPlaceholder(value), '不能写回展示或脱敏占位');
}

export const uuidSchema = z.string().uuid();
const DECIMAL_MONEY_ERROR = '金额格式不正确，请输入有效数字（最多保留两位小数，如 1888 或 1888.00）';
const DECIMAL_RATE_ERROR = '数值格式不正确，请输入有效数字（最多保留四位小数，如 1 或 1.2500）';

export const decimalMoneySchema = z.preprocess(
  (val) => {
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
    if (typeof val === 'string') return val.trim();
    return val;
  },
  z
    .string({ invalid_type_error: DECIMAL_MONEY_ERROR })
    .regex(/^-?\d+(\.\d{1,2})?$/, DECIMAL_MONEY_ERROR)
    .transform((v) => {
      const neg = v.startsWith('-');
      const unsigned = neg ? v.slice(1) : v;
      const [intPart, fracPart = ''] = unsigned.split('.');
      const normalizedInt = String(BigInt(intPart));
      const normalizedFrac = fracPart.padEnd(2, '0');
      return `${neg && (normalizedInt !== '0' || normalizedFrac !== '00') ? '-' : ''}${normalizedInt}.${normalizedFrac}`;
    }),
);

const NON_NEGATIVE_MONEY_ERROR = '金额不能为负数，请输入有效的非负数字（最多保留两位小数）';
const POSITIVE_MONEY_ERROR = '金额必须大于 0，请输入有效的正数（最多保留两位小数）';
const POSITIVE_RATE_ERROR = '数值必须大于 0，请输入有效的正数';

export const nonNegativeMoneySchema = decimalMoneySchema.refine((v) => !v.startsWith('-'), {
  message: NON_NEGATIVE_MONEY_ERROR,
});

export const positiveMoneySchema = decimalMoneySchema.refine((v) => !v.startsWith('-') && v !== '0.00', {
  message: POSITIVE_MONEY_ERROR,
});

export const decimalRateSchema = z.preprocess(
  (val) => {
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
    if (typeof val === 'string') return val.trim();
    return val;
  },
  z
    .string({ invalid_type_error: DECIMAL_RATE_ERROR })
    .regex(/^-?\d+(\.\d{1,4})?$/, DECIMAL_RATE_ERROR)
    .transform((v) => {
      const neg = v.startsWith('-');
      const unsigned = neg ? v.slice(1) : v;
      const [intPart, fracPart = ''] = unsigned.split('.');
      const normalizedInt = String(BigInt(intPart));
      const normalizedFrac = fracPart.padEnd(4, '0');
      return `${neg && (normalizedInt !== '0' || normalizedFrac !== '0000') ? '-' : ''}${normalizedInt}.${normalizedFrac}`;
    }),
);

export const positiveRateSchema = decimalRateSchema.refine((v) => !v.startsWith('-') && v !== '0.0000', {
  message: POSITIVE_RATE_ERROR,
});
export const dateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD');

export const BusinessTypeSchema = z.enum(['CENTRALIZED', 'WHOLE', 'JOINT']);
// 用于合同列表与导出的主状态筛选，房东用「合约中」。
export const ContractTabStatusSchema = z.enum(['待签字', '在租中', '合约中', '已被续约', '已退房']);
export type ContractTabStatus = z.infer<typeof ContractTabStatusSchema>;

export const RentTypeSchema = z.enum(['TENANT_RECEIVABLE', 'LANDLORD_PAYABLE']);
export const RoomLeaseStateSchema = z.enum(['VACANT', 'RESERVED', 'LEASED', 'EXPIRED']);
export const DataRangeScopeSchema = z.enum(['SELF', 'GROUP', 'STORE', 'CITY', 'COMPANY']);
export const EmploymentStatusSchema = z.enum(['PROBATION', 'ACTIVE', 'RESIGNED', 'TRANSFERRED']);
export const ConfigScopeTypeSchema = z.enum(['COMPANY', 'STORE', 'COMMUNITY', 'ROOM']);
export const RuleDomainSchema = z.enum([
  'RENTAL_DEFAULT',
  'REALNAME_VERIFY',
  'CRM_PROTECT',
  'FINANCE_POLICY',
  'AUDIT_GATE',
  'APPROVAL_WORKFLOW',
  'LIST_VIEW',
  'WECHAT_CONFIG',
  'HR_ATTENDANCE',
]);
export const ContractTypeSchema = z.enum([
  'STANDARD_ELECTRONIC',
  'PAPER_ARCHIVE',
  'ENTRUST_MANAGED',
  'SUBLEASE_AGREEMENT',
  'ENTERPRISE_BULK',
]);
export const ContractStatusSchema = z.enum([
  'DRAFT',
  'PENDING_BEFORE_AUDIT',
  'TO_BE_SIGNED',
  'PENDING_AFTER_AUDIT',
  'RECTIFYING',
  'ACTIVE',
  'CHECKING_OUT',
  'SETTLED_CLOSED',
  'TERMINATED',
]);
export const ContractTreatyCategorySchema = z.enum(['TWO_PARTY', 'THREE_PARTY']);
export const ContractTreatyKindSchema = z.enum(['LEASE', 'NON_LEASE']);
export const ContractClassificationSchema = z.object({
  contractCategory: ContractTreatyCategorySchema.nullable(),
  contractKind: ContractTreatyKindSchema.nullable(),
});
export type ContractClassification = z.infer<typeof ContractClassificationSchema>;
const contractKindLabels: Record<z.infer<typeof ContractTreatyKindSchema>, string> = {
  LEASE: '租赁合同',
  NON_LEASE: '非租赁合同',
};
/** 房东列表与导出共用。全房通的空值文案待核，暂沿用本系统占位。 */
export function landlordContractKindLabel(kind: ContractClassification['contractKind'] | undefined): string {
  return kind == null ? '待采集' : contractKindLabels[kind];
}
export const TradeDirectionSchema = z.enum(['RECEIVABLE', 'PAYABLE']);
export const BillStatusSchema = z.enum(['PENDING', 'OVERDUE', 'PARTIAL', 'SETTLED', 'CANCELLED', 'BAD_DEBT']);
export const FlowAuditStageStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SKIPPED']);
export const CostBearingPartySchema = z.enum(['COMPANY', 'TENANT', 'LANDLORD', 'SHARED']);
export const PayoutPublicTagSchema = z.enum(['PRIVATE_PERSON', 'CORPORATE_PUBLIC']);
export const PayoutOrderStatusSchema = z.enum(['QUEUED', 'PROCESSING', 'SUCCESS', 'BANK_RETURNED_FAILED', 'CANCELLED']);
export const ApprovalBizSceneSchema = z.enum([
  'TENANT_BEFORE_SIGN',
  'TENANT_AFTER_SIGN',
  'LANDLORD_BEFORE_SIGN',
  'LANDLORD_AFTER_SIGN',
  'TENANT_CHECKOUT',
  'LANDLORD_CHECKOUT',
  'DELIVERY_ORDER',
  'COUPON_GRANT',
  'EARNEST_REFUND',
  'EARNEST_REGISTER',
  'RESERVE_HOUSING',
  'REPAIR_PRE_AUDIT',
  'REPAIR_CREDIT_POST',
]);
export const ApprovalStatusSchema = z.enum(['PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED']);

export const VisibleRangePolicySchema = z.object({
  viewRefineDataMode: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  primaryScopeMode: z.enum(['ALL', 'SELF_RELATED']).optional(),
  canSeeCityIds: z.array(uuidSchema).optional(),
  canSeeStoreIds: z.array(uuidSchema).optional(),
  canSeeStoreGroupIds: z.array(uuidSchema).default([]),
  canSeeOtherDepositStatus: z.boolean(),
  canSeeOtherTreatCheckOut: z.boolean(),
  canSeeOtherTreatBarter: z.boolean(),
  canSeeOtherTreatSublease: z.boolean(),
  canSeeRoomIsFreeze: z.boolean(),
  otherStoreCityIds: z.array(uuidSchema).optional(),
  otherStoreIds: z.array(uuidSchema).optional(),
  otherStoreGroupIds: z.array(uuidSchema).default([]),
  otherStoreNotRented: z.boolean(),
  otherStoreOneselfDepositStatus: z.boolean(),
  otherStoreOneselfAlreadyRented: z.boolean(),
  otherStoreOneselfAlreadyRecv: z.boolean(),
  otherStoreOtherTreatCheckOut: z.boolean(),
  otherStoreOtherTreatBarter: z.boolean(),
  otherStoreOtherTreatSublease: z.boolean(),
  otherStoreRoomIsFreeze: z.boolean(),
});

export type VisibleRangePolicyDto = z.infer<typeof VisibleRangePolicySchema>;

// Auth DTOs
export const LoginRequestSchema = z.object({
  account: z.string().min(1),
  password: z.string().min(1),
  companyId: uuidSchema.nullable().optional(),
  terminalMode: z.string().default('PC'),
});
export const SwitchWorkContextRequestSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('STORE'), storeId: uuidSchema }).strict(),
  z.object({ mode: z.literal('CITY'), cityId: uuidSchema }).strict(),
  z.object({ mode: z.literal('COMPANY') }).strict(),
]);

export type SwitchWorkContextRequest = z.infer<typeof SwitchWorkContextRequestSchema>;

export const WorkContextSchema = z
  .object({
    workScopeMode: z.enum(['STORE', 'CITY', 'COMPANY']),
    currentWorkCityId: uuidSchema.nullable(),
    currentWorkStoreId: uuidSchema.nullable(),
  })
  .strict();

export interface WorkContextDto {
  workScopeMode: SwitchWorkContextRequest['mode'];
  currentWorkCityId: string | null;
  currentWorkStoreId: string | null;
}

export interface WorkStoreDto {
  id: string;
  storeName: string;
  cityId: string;
  cityName: string;
}

export interface WorkContextOptionsDto {
  context: WorkContextDto;
  stores: WorkStoreDto[];
  canSelectCity: boolean;
  canSelectCompany: boolean;
}

export const SwitchCompanyRequestSchema = z.object({
  companyId: uuidSchema,
});
export const RefreshTokenRequestSchema = z.object({
  refreshToken: z.string().min(10),
});

// Org & RBAC DTOs
export const CreateStoreRequestSchema = z.object({
  cityId: uuidSchema,
  storeCode: z.string().min(1).max(64),
  storeName: z.string().min(1).max(120),
  isHeadquarters: z.boolean().default(false),
});
export const CreateStoreGroupRequestSchema = z.object({
  storeId: uuidSchema,
  parentGroupId: uuidSchema.nullable().optional(),
  groupName: z.string().min(1).max(120),
});
export const CreateMemberRequestSchema = z.object({
  phone: writablePii(z.string().min(6).max(32)),
  realName: writablePii(z.string().min(1).max(80)),
  storeId: uuidSchema,
  groupId: uuidSchema.nullable().optional(),
  positionId: uuidSchema,
  userNumber: z.string().min(1).max(64),
});
export const ResignTransferRequestSchema = z.object({
  successorMemberId: uuidSchema,
  workOrderStoreSuccessors: z.record(uuidSchema, uuidSchema).optional(),
  leaveDate: dateStringSchema,
  leaveReason: z.string().max(255).nullable().optional(),
});
export const CoreFieldBizMatrixSchema = z.object({
  landlordFields: z.record(z.boolean()).default({}),
  tenantFields: z.record(z.boolean()).default({}),
  creatorSelfBypass: z.boolean().default(true),
  salesmanSelfBypass: z.boolean().default(true),
  butlerSelfBypass: z.boolean().default(true),
});

export const CoreFieldMatrixSchema = z.object({
  WHOLE: CoreFieldBizMatrixSchema,
  JOINT: CoreFieldBizMatrixSchema,
  CENTRALIZED: CoreFieldBizMatrixSchema,
});

export const UpsertPositionRequestSchema = z.object({
  roleCode: z.string().min(1).max(64),
  roleName: z.string().min(1).max(120),
  description: z.string().max(255).nullable().optional(),
  dataRange: DataRangeScopeSchema,
  viewHousingDataMode: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  authCodes: z.array(z.string()),
  fieldMaskingConfig: z.record(z.boolean()).default({}),
  corePermissions: CoreFieldMatrixSchema.optional(),
  visibleRangePolicy: VisibleRangePolicySchema,
});

// Property, Rules & Views DTOs
export const CreateCommunityRequestSchema = z.object({
  cityId: uuidSchema,
  areaName: z.string().max(80).nullable().optional(),
  communityName: z.string().min(1).max(160),
  address: z.string().min(1).max(255),
});
export const CreateHousingRequestSchema = z.object({
  storeId: uuidSchema.optional(),
  communityId: uuidSchema,
  businessType: BusinessTypeSchema,
  houseCode: z.string().min(1).max(64),
  doorNumber: z.string().min(1).max(40),
  huxing: z.string().max(64).optional(),
  ownerFloorPrice: decimalMoneySchema.nullable().optional(),
  roomCount: z.number().int().min(1).max(50),
  defaultPricingAmount: decimalMoneySchema.default('2000.00'),
});
export const UpdateHousingRequestSchema = z.object({
  doorNumber: z.string().min(1).max(40).optional(),
  ownerFloorPrice: decimalMoneySchema.nullable().optional(),
  version: z.number().int().min(1),
});
export const CreateRoomRequestSchema = z.object({
  housingId: uuidSchema,
  roomNumber: z.string().min(1).max(32),
  pricingAmount: decimalMoneySchema,
  floorNumber: z.number().int().nullable().optional(),
});
export const UpdateRoomRequestSchema = z.object({
  pricingAmount: decimalMoneySchema.optional(),
  lowPriceAmount: decimalMoneySchema.nullable().optional(),
  insideAreaSqm: decimalMoneySchema.nullable().optional(),
  orientation: z.string().max(32).nullable().optional(),
  floorNumber: z.number().int().min(-5).max(200).nullable().optional(),
  roomTypeName: z.string().max(64).nullable().optional(),
  hasPrivateBath: z.boolean().optional(),
  hasBalcony: z.boolean().optional(),
  hasAirConditioner: z.boolean().optional(),
  houseTags: z.array(z.string().max(32)).max(20).optional(),
  version: z.number().int().min(1),
});
export const UpdateOperationalFlagsRequestSchema = z.object({
  isDirty: z.boolean().optional(),
  isConfiguring: z.boolean().optional(),
  isFrozen: z.boolean().optional(),
  version: z.number().int().min(1),
});
export const UpsertRuleRequestSchema = z.object({
  ruleDomain: RuleDomainSchema,
  businessType: BusinessTypeSchema.nullable().optional(),
  ruleKey: z.string().min(1).max(80),
  rulePayload: z.record(z.unknown()),
});
export const UpsertViewPreferenceRequestSchema = z.object({
  scope: z.enum(['PERSONAL', 'COMPANY']),
  viewName: z.string().min(1).max(100),
  isDefault: z.boolean().default(false),
  rowHeight: z.enum(['COMPACT', 'DEFAULT', 'RELAXED']).default('DEFAULT'),
  filterConfig: z.record(z.unknown()).optional(),
  columnConfig: z.array(z.record(z.unknown())).default([]),
  /**
   * 更新已有视图时携带读取到的整数版本号。服务端只在该版本未变化时落库，
   * 防止较早的保存晚到后覆盖已经成功保存的最新配置。
   *
   * 不再使用 `updatedAt` 做条件：`TIMESTAMPTZ(6)` 的微秒精度会被 API 的
   * JavaScript `Date` 截成毫秒，刚保存返回的版本也无法与库内值精确相等。
   */
  expectedVersion: z.number().int().min(0).optional(),
});

// Contract DTOs
export const ContractRentStageInputSchema = z
  .object({
    payCount: z.number().int().min(1),
    startDate: dateStringSchema,
    endDate: dateStringSchema,
    dueDate: dateStringSchema,
    freeRentDays: z.number().int().min(0).default(0),
    stageAmount: nonNegativeMoneySchema,
  })
  .refine((d) => d.endDate >= d.startDate, {
    message: '账期结束日期不能早于开始日期',
    path: ['endDate'],
  });
export const ContractCohabitantInputSchema = z.object({
  name: z.string().min(1).max(80),
  phone: z.string().max(32).optional(),
  idNumber: z.string().max(64).optional(),
});
export const ContractMeterReadingsSchema = z.object({
  coldWater: z.string().max(32).optional(),
  hotWater: z.string().max(32).optional(),
  electricity: z.string().max(32).optional(),
  gas: z.string().max(32).optional(),
  remark: z.string().max(255).optional(),
});
export const CreateContractRequestSchema = z.object({
  rentType: RentTypeSchema,
  businessType: BusinessTypeSchema,
  contractType: ContractTypeSchema.default('STANDARD_ELECTRONIC'),
  housingId: uuidSchema,
  roomId: uuidSchema.nullable().optional(),
  templateId: uuidSchema.nullable().optional(),
  counterpartyName: z.string().min(1).max(120),
  counterpartyPhone: z.string().min(6).max(32),
  counterpartyIdType: z.string().default('ID_CARD'),
  counterpartyIdNumber: z.string().max(64).nullable().optional(),
  contractStart: dateStringSchema,
  contractEnd: dateStringSchema,
  rentPrice: decimalMoneySchema,
  depositMoney: decimalMoneySchema,
  paymentMethodCode: z.string().default('monthly'),
  freeRentDays: z.number().int().min(0).default(0),
  annualEscalationPct: z.number().min(0).max(50).default(0),
  cohabitants: z.array(ContractCohabitantInputSchema).default([]),
  meterReadings: ContractMeterReadingsSchema.optional(),
  remark: z.string().max(500).optional(),
  rentStages: z.array(ContractRentStageInputSchema).optional(),
  otherFees: z
    .array(
      z.object({
        feeSubjectId: uuidSchema,
        amount: decimalMoneySchema,
        remark: z.string().max(200).optional(),
      }),
    )
    .default([]),
  applyEarnestDeduction: z.boolean().default(true),
  couponAmount: decimalMoneySchema.default('0.00'),
  generateAllStageBills: z.boolean().default(true),
});
export const PreviewContractBillsRequestSchema = z.object({
  rentType: RentTypeSchema,
  housingId: uuidSchema,
  roomId: uuidSchema.nullable().optional(),
  contractStart: dateStringSchema,
  contractEnd: dateStringSchema,
  rentPrice: decimalMoneySchema,
  depositMoney: decimalMoneySchema,
  paymentMethodCode: z.string().default('monthly'),
  freeRentDays: z.number().int().min(0).default(0),
  annualEscalationPct: z.number().min(0).max(50).default(0),
  otherFees: z
    .array(
      z.object({
        feeSubjectId: uuidSchema,
        amount: decimalMoneySchema,
        remark: z.string().max(200).optional(),
      }),
    )
    .default([]),
  applyEarnestDeduction: z.boolean().default(true),
  couponAmount: decimalMoneySchema.default('0.00'),
  generateAllStageBills: z.boolean().default(true),
});
export const ContractSignRequestSchema = z.object({
  signMode: z.enum(['ELECTRONIC_CA', 'PAPER_UPLOAD']),
  caChannelId: uuidSchema.nullable().optional(),
  paperFileUrls: z.array(z.string()).default([]),
});
const rejectMaskedMoney = (value: string | undefined, path: (string | number)[], ctx: z.RefinementCtx) => {
  if (value === undefined) return;
  if (value === '***' || value.includes('*')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '不能使用掩码金额提交续约',
      path,
    });
  }
};

export const PriceUnitSchema = z.enum(['PER_MONTH', 'PER_SQM_MONTH', 'PER_HALF_MONTH', 'PER_DAY']);
export type PriceUnit = z.infer<typeof PriceUnitSchema>;

export const RenewContractRequestSchema = z
  .object({
    newContractEnd: dateStringSchema,
    newRentPrice: decimalMoneySchema,
    priceUnit: PriceUnitSchema.optional(),
    newDepositMoney: decimalMoneySchema.optional(),
    paymentMethodCode: z.string().max(64).optional(),
    freeRentDays: z.number().int().min(0).default(0),
    version: z.number().int().min(1),
    internalRemark: z.string().max(1500).optional(),
    templateId: uuidSchema.optional(),
    contractType: z.enum(['STANDARD_ELECTRONIC', 'PAPER_ARCHIVE']).optional(),
    advanceDays: z.number().int().min(0).max(366).optional(),
  })
  .superRefine((body, ctx) => {
    rejectMaskedMoney(body.newRentPrice, ['newRentPrice'], ctx);
    rejectMaskedMoney(body.newDepositMoney, ['newDepositMoney'], ctx);
  });

export const RenewalHintResponseSchema = z.object({
  creditRatingLabel: z.string(),
  creditReportConnected: z.boolean(),
  moveInDate: dateStringSchema.nullable(),
  renewalStartDate: dateStringSchema.nullable(),
  totalRentPayments: z.number().int().min(0),
  overdueCount: z.number().int().min(0),
  maxOverdueDays: z.number().int().min(0),
});
export const TenantCheckoutSettlementLineSchema = z.object({
  key: z.string().max(64).optional(),
  feeName: z.string().min(1).max(120),
  amount: nonNegativeMoneySchema,
  periodLabel: z.string().max(120).nullable().optional(),
  comment: z.string().max(255).optional(),
  manuallyEdited: z.boolean().optional(),
  level1Code: z.string().max(16).nullable().optional(),
  level2Code: z.string().max(64).nullable().optional(),
});

export const CheckoutPreviewQuerySchema = z.object({
  actualCheckoutDate: dateStringSchema.optional(),
  checkoutNature: z.enum(['NORMAL', 'BREACH', 'NO_DEAL']).optional(),
  penaltyAmount: nonNegativeMoneySchema.optional(),
  prepaidElectricityQuantity: nonNegativeMoneySchema.optional(),
  prepaidElectricityUnitPrice: nonNegativeMoneySchema.optional(),
  energyDeductTotal: nonNegativeMoneySchema.optional(),
});

export const ExecuteCheckoutRequestSchema = z.object({
  actualCheckoutDate: dateStringSchema,
  checkoutTypeCode: z.string().min(1).max(64),
  refundAccountName: writablePii(z.string().max(120)).nullable().optional(),
  refundBankName: writablePii(z.string().max(120)).nullable().optional(),
  refundAccountNo: writablePii(z.string().max(64)).nullable().optional(),
  adjustments: z
    .array(
      z.object({
        label: z.string().min(1).max(120),
        direction: z.enum(['DEDUCT', 'REFUND']),
        amount: nonNegativeMoneySchema,
        feeSubjectId: uuidSchema.optional(),
      }),
    )
    .default([]),
  bypassApprovalGate: z.boolean().default(false),
  version: z.number().int().min(1),
  checkoutNature: z.enum(['NORMAL', 'BREACH', 'NO_DEAL']).optional(),
  penaltyAmount: nonNegativeMoneySchema.optional(),
  prepaidElectricity: z
    .object({
      quantity: nonNegativeMoneySchema,
      unitPrice: nonNegativeMoneySchema,
    })
    .nullable()
    .optional(),
  energyDeductTotal: nonNegativeMoneySchema.optional(),
  settlementRefundLines: z.array(TenantCheckoutSettlementLineSchema).optional(),
  settlementDeductLines: z.array(TenantCheckoutSettlementLineSchema).optional(),
  checkoutRemark: z.string().max(500).optional(),
});
export const CreateContractTemplateRequestSchema = z.object({
  templateName: z.string().min(1).max(160),
  businessType: BusinessTypeSchema,
  rentType: RentTypeSchema,
  contractType: ContractTypeSchema,
  legalSubjectId: uuidSchema.nullable().optional(),
});
export const CreateEnterpriseContractRequestSchema = z.object({
  enterpriseName: writablePii(z.string().min(1).max(200)),
  bundleCount: z.number().int().min(1),
  rentPricePerPeriod: decimalMoneySchema,
  depositMoney: decimalMoneySchema.default('0.00'),
  contractStart: dateStringSchema,
  contractEnd: dateStringSchema,
  contactName: writablePii(z.string().min(1).max(80)),
  contactPhone: writablePii(z.string().max(32)).optional(),
});

// Finance DTOs
export const CreateFinanceBillItemInputSchema = z.object({
  feeSubjectId: uuidSchema,
  itemTradeDate: dateStringSchema,
  amount: decimalMoneySchema,
  couponMoney: decimalMoneySchema.default('0.00'),
  earnestMoney: decimalMoneySchema.default('0.00'),
  discountMoney: decimalMoneySchema.default('0.00'),
  rentFreeMoney: decimalMoneySchema.default('0.00'),
  lateMoney: decimalMoneySchema.default('0.00'),
  costBearingParty: CostBearingPartySchema.default('TENANT'),
  remark: z.string().max(255).optional(),
});
export const CreateFinanceBillRequestSchema = z.object({
  storeId: uuidSchema.optional(),
  housingId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  contractId: uuidSchema.nullable().optional(),
  tradeDirection: TradeDirectionSchema,
  sourceType: z.enum([
    'CONTRACT_CYCLE',
    'DEPOSIT_EARNEST',
    'CHECKOUT_SETTLEMENT',
    'WORK_ORDER',
    'UTILITY_METER',
    'MANUAL_ENTRY',
    'OTHER_INCOME_EXPEND',
  ]),
  counterpartyType: z.string().min(1).max(32),
  counterpartyName: z.string().min(1).max(120),
  propertyAddressSnapshot: z.string().max(255).nullable().optional(),
  billPeriodStart: dateStringSchema.nullable().optional(),
  billPeriodEnd: dateStringSchema.nullable().optional(),
  billTerm: z.string().max(32).nullable().optional(),
  tradeDate: dateStringSchema,
  settleImmediately: z.boolean().optional(),
  paymentMethodCode: z.string().max(64).optional(),
  transactionAt: z.string().datetime().optional(),
  items: z.array(CreateFinanceBillItemInputSchema).min(1),
});
const LedgerEntryRowSchema = z.object({
  direction: TradeDirectionSchema,
  feeSubjectId: uuidSchema,
  detailGroup: z.string().max(64).optional(),
  detailItem: z.string().max(64).optional(),
  reasonCategory: z.string().max(64).optional(),
  reason: z.string().max(64).optional(),
  receivableAmount: decimalMoneySchema,
  realAmount: decimalMoneySchema.default('0.00'),
});
/** D22 财务页头「记账」弹窗：一次提交可含收/支多个明细。 */
export const CreateLedgerEntryRequestSchema = z.object({
  businessType: z.enum(['WHOLE', 'JOINT', 'CENTRALIZED', 'OTHER']).optional(),
  counterpartyType: z.enum(['TENANT', 'LANDLORD', 'STAFF', 'STORE', 'OTHER']),
  propertyAddress: z.string().min(1).max(255),
  counterpartyName: writablePii(z.string().min(1).max(120)),
  storeId: uuidSchema.optional(),
  phone: writablePii(z.string().max(32)).optional(),
  billPeriodStart: dateStringSchema.nullable().optional(),
  billPeriodEnd: dateStringSchema.nullable().optional(),
  bankCardNo: writablePii(z.string().max(64)).nullable().optional(),
  bankName: writablePii(z.string().max(120)).nullable().optional(),
  settled: z.boolean(),
  tradeDate: dateStringSchema,
  entryDate: dateStringSchema.optional(),
  paymentMethodCode: z.string().max(64).optional(),
  imageUrls: z.array(z.string().max(8_000_000)).max(30).default([]),
  remark: z.string().max(5000).nullable().optional(),
  rows: z.array(LedgerEntryRowSchema).min(1).max(50),
  generateFlow: z.boolean().default(false),
});
export const ExcelImportPayloadSchema = z.object({
  fileName: z.string().min(1).max(200),
  dataBase64: z.string().min(4),
  expectedWorkContext: WorkContextSchema.optional(),
});
export const SettleBillRequestSchema = z.object({
  walletId: uuidSchema.nullable().optional(),
  paymentMethodCode: z.string().min(1).max(64),
  tradeAmount: decimalMoneySchema,
  outTradeNo: z.string().max(128).nullable().optional(),
  transactionAt: z.string().datetime(),
  evidencePictureUrls: z.array(z.string()).default([]),
  version: z.number().int().min(1),
});
export const BatchSettleBillsRequestSchema = z.object({
  billIds: z.array(uuidSchema).min(1),
  paymentMethodCode: z.string().min(1).max(64),
  transactionAt: z.string().datetime(),
});
export const FlowAuditTransitionRequestSchema = z.object({
  stage: z.enum(['AUDIT', 'REVIEW', 'CASHIER', 'FINAL_AUDIT']),
  decision: z.enum(['APPROVED', 'REJECTED']),
  comment: z.string().max(500).nullable().optional(),
  version: z.number().int().min(1),
});
export const FlowBatchAuditTransitionRequestSchema = z.object({
  flowIds: z.array(uuidSchema).min(1).max(200),
  targetStage: z.enum(['AUDIT', 'REVIEW', 'CASHIER']),
  decision: z.enum(['APPROVED', 'REJECTED']).default('APPROVED'),
});
export const ReverseFlowRequestSchema = z.object({
  reverseReason: z.string().min(4).max(255),
  version: z.number().int().min(1),
});
export const CreateEntrustPayoutRequestSchema = z.object({
  financeFlowId: uuidSchema,
  walletId: uuidSchema,
  storeId: uuidSchema.optional(),
  publicTag: PayoutPublicTagSchema,
  shouldAmount: decimalMoneySchema,
  platformFee: decimalMoneySchema,
  channelFee: decimalMoneySchema,
  payeeName: z.string().min(1).max(120),
  bankAccountNo: z.string().min(6).max(64),
  bankName: z.string().min(1).max(120),
});
export const CreateWalletRequestSchema = z.object({
  legalSubjectId: uuidSchema,
  walletName: z.string().min(1).max(120),
  motherMerchantNo: writablePii(z.string().max(64)).nullable().optional(),
  sonMerchantNo: writablePii(z.string().max(64)).nullable().optional(),
  isLedgerEnabled: z.boolean().default(false),
});
export const CreateInvoiceRequestSchema = z.object({
  billId: uuidSchema.nullable().optional(),
  buyerTitle: writablePii(z.string().min(1).max(200)),
  buyerTaxNo: writablePii(z.string().min(5).max(64)),
  invoiceType: z.string().min(1).max(32),
  invoiceAmount: decimalMoneySchema,
});

// Approvals & Dictionaries DTOs
export const ApprovalDecisionRequestSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'RETURN_FOR_REVISION', 'TRANSFER']),
  comment: z.string().max(500).nullable().optional(),
  version: z.number().int().min(1),
});
export const CreateDictionaryItemRequestSchema = z.object({
  itemKey: z.string().min(1).max(80),
  itemLabel: z.string().min(1).max(120),
  sortOrder: z.number().int().default(10),
});
export const UpdateDictionaryItemRequestSchema = z.object({
  itemLabel: z.string().min(1).max(120).optional(),
  sortOrder: z.number().int().optional(),
  isActive: z.boolean().optional(),
});

// ============================================================================
// QFT Parity Extensions: Room Actions, CRM, IoT, Work Orders, WeChat & HR
// ============================================================================

export const IotDeviceTypeSchema = z.enum([
  'SMART_LOCK',
  'ELECTRICITY_METER',
  'COLD_WATER_METER',
  'HOT_WATER_METER',
  'GATEWAY_COLLECTOR',
  'GAS_METER',
]);
export const UtilityPayModelSchema = z.enum(['PREPAID', 'POSTPAID']);
export const SignChannelProviderSchema = z.enum(['HUIQIANYUE', 'BESTSIGN', 'INTERNAL_SEAL']);
export const WorkOrderKindSchema = z.enum(['REPAIR', 'CLEANING', 'PATROL']);
export const WorkOrderSourceSchema = z.enum(['PC', 'APP', 'WECHAT_TENANT', 'SYSTEM_AUTO']);
export const WorkOrderResponsibilitySchema = z.enum(['COMPANY', 'TENANT', 'LANDLORD', 'THIRD_PARTY']);
export const WorkOrderStatusSchema = z.enum([
  'SUBMITTED',
  'PRE_AUDIT_PENDING',
  'DISPATCHED',
  'IN_PROGRESS',
  'COMPLETED_WAIT_CONFIRM',
  'POSTED_TO_FINANCE',
  'CLOSED_ARCHIVED',
  'CANCELLED',
]);

// Room actions & delivery assets
export const RegisterDepositRequestSchema = z.object({
  counterpartyName: writablePii(z.string().min(1).max(80)),
  counterpartyPhone: writablePii(z.string().min(6).max(32)),
  depositAmount: decimalMoneySchema,
  expectedMoveInDate: dateStringSchema,
  helperMemberId: uuidSchema.nullable().optional(),
  remark: z.string().max(255).nullable().optional(),
});
export const DeliveryAssetItemInputSchema = z.object({
  itemCode: z.string().min(1).max(64),
  itemName: z.string().min(1).max(120),
  quantity: z.number().int().min(1).max(999).default(1),
  unitValue: decimalMoneySchema.nullable().optional(),
  condition: z.string().min(1).max(32).default('GOOD'),
  isVerified: z.boolean().default(true),
  remark: z.string().max(255).nullable().optional(),
});
export const UpsertDeliveryAssetsRequestSchema = z.object({
  expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
  items: z.array(DeliveryAssetItemInputSchema),
});
export const SubmitDeliveryApprovalRequestSchema = UpsertDeliveryAssetsRequestSchema
  .or(z.object({ items: z.undefined() }))
  .nullish();
export type UpsertDeliveryAssetsRequest = z.infer<typeof UpsertDeliveryAssetsRequestSchema>;
export type DeliveryAssetsSnapshot = {
  version: string;
  items: Array<UpsertDeliveryAssetsRequest['items'][number] & {
    id: string;
    roomId: string;
    unitValue: string | null;
    remark: string | null;
  }>;
};

// Contract exchange / sublease / blacklist / channels
export const ExchangeContractRequestSchema = z.object({
  targetRoomId: uuidSchema,
  exchangeDate: dateStringSchema,
  newRentPrice: decimalMoneySchema,
  priceUnit: PriceUnitSchema.optional(),
  newDepositMoney: decimalMoneySchema,
  paymentMethodCode: z.string().min(1).max(64).default('monthly'),
  mode: z.enum(['RE_SIGN', 'ORIGINAL_TERMS']).default('RE_SIGN'),
  serviceFee: decimalMoneySchema.default('0.00'),
  version: z.number().int().min(1),
});
export const SubleaseContractRequestSchema = z.object({
  subleaseDate: dateStringSchema,
  newTenantName: writablePii(z.string().min(1).max(80)).optional(),
  newTenantPhone: writablePii(z.string().min(6).max(32)).optional(),
  newTenantIdNumber: writablePii(z.string().max(64)).nullable().optional(),
  newRentPrice: decimalMoneySchema.optional(),
  newDepositMoney: decimalMoneySchema.optional(),
  markOnly: z.boolean().default(false),
  version: z.number().int().min(1),
});
export const CreateBlacklistRequestSchema = z.object({
  personName: writablePii(z.string().min(1).max(80)),
  phone: writablePii(z.string().min(6).max(32)),
  idType: z.string().min(1).max(32).default('ID_CARD'),
  idNumber: writablePii(z.string().max(64)).nullable().optional(),
  gender: z.string().max(16).nullable().optional(),
  reason: z.string().min(2).max(500),
});
export const CreateCaChannelRequestSchema = z.object({
  legalSubjectId: uuidSchema,
  providerCode: SignChannelProviderSchema,
  externalAccountId: z.string().max(128).nullable().optional(),
  sealType: z.string().max(64).nullable().optional(),
  applicableStoreIds: z.array(uuidSchema).default([]),
  noCaSignEnabled: z.boolean().default(false),
});

// Finance batch reminder
export const BatchRemindBillsRequestSchema = z.object({
  billIds: z.array(uuidSchema).min(1),
  channel: z.enum(['SMS', 'WECHAT', 'SYSTEM']).default('SMS'),
  remark: z.string().max(255).nullable().optional(),
});

// CRM: Reserve Housings & Reserve Customers
export const ConvertReserveHousingRequestSchema = z.object({
  communityId: uuidSchema,
  doorNumber: z.string().min(1).max(64),
  building: z.string().max(64).nullable().optional(),
  unitName: z.string().max(64).nullable().optional(),
  roomNumber: z.string().min(1).max(32).default('整套'),
  pricingAmount: decimalMoneySchema,
  ownerFloorPrice: decimalMoneySchema.nullable().optional(),
});

// IoT Smart Devices, Lock Passwords & Utility Rules
export const CreateIotVendorAccountRequestSchema = z.object({
  brandNo: z.string().min(1).max(32),
  accountAlias: z.string().min(1).max(120),
  credentialPlaceholder: writablePii(z.string().min(1).max(255)).default('clean-room-oauth-token'),
  applicableStoreIds: z.array(uuidSchema).default([]),
});
export const CreateSmartDeviceRequestSchema = z.object({
  vendorAccountId: uuidSchema,
  storeId: uuidSchema.nullable().optional(),
  housingId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  publicAreaCode: z.string().max(64).nullable().optional(),
  deviceType: IotDeviceTypeSchema,
  deviceSerialNo: z.string().min(2).max(128),
  deviceName: z.string().max(120).nullable().optional(),
  payModel: UtilityPayModelSchema.nullable().optional(),
  unitPrice: decimalRateSchema.nullable().optional(),
  autoAuthorizeFlag: z.boolean().default(true),
});
export const DispatchIotCommandRequestSchema = z
  .object({
    commandType: z.enum(['UNLOCK', 'POWER_ON', 'POWER_OFF', 'RECHARGE', 'CLEAR_ABNORMAL']),
    amount: decimalRateSchema.optional(),
    remark: z.string().max(255).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.commandType === 'RECHARGE') {
      if (d.amount === undefined || d.amount.startsWith('-') || d.amount === '0.0000') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['amount'],
          message: '充值金额/电量必须大于 0',
        });
      }
    }
  });
export const IssueLockPasswordRequestSchema = z.object({
  holderName: writablePii(z.string().min(1).max(80)),
  authMode: z.number().int().min(1).max(5).default(1),
  passwordType: z.number().int().min(1).max(3).default(3),
  passcodePlain: writablePii(z.string().min(4).max(16)).optional(),
  contractId: uuidSchema.nullable().optional(),
  validStartAt: z.string().datetime(),
  validEndAt: z.string().datetime(),
});
export const UpsertUtilityRuleRequestSchema = z.object({
  scopeType: ConfigScopeTypeSchema.default('COMPANY'),
  scopeId: uuidSchema.optional(),
  utilityType: IotDeviceTypeSchema,
  payModel: UtilityPayModelSchema.default('PREPAID'),
  accountMode: z.enum(['DEVICE', 'ROOM']).default('DEVICE'),
  basePrice: decimalRateSchema,
  surchargePrice: decimalRateSchema.default('0.0000'),
  hotWaterPrice: decimalRateSchema.nullable().optional(),
  leaseStartClear: z.boolean().default(true),
  leaseEndClear: z.boolean().default(true),
  contractExpirePowerOff: z.boolean().default(false),
  billOverduePowerOff: z.boolean().default(false),
  billOverdueDays: z.number().int().min(0).max(90).default(3),
  controlElectricOnWaterDebt: z.boolean().default(false),
  lowPowerProtectionEnabled: z.boolean().default(true),
  protectionStartHour: z.number().int().min(0).max(23).default(18),
  protectionEndHour: z.number().int().min(0).max(23).default(9),
  maxPowerWatts: z.number().int().positive().nullable().optional(),
  cutThreshold: decimalRateSchema.default('0.0000'),
  lowAlertThreshold: decimalRateSchema.default('10.0000'),
});

// Operations: Work Orders, WeChat & HR Payroll
export const CreateWorkOrderRequestSchema = z.object({
  storeId: uuidSchema,
  roomId: uuidSchema,
  kind: WorkOrderKindSchema.default('REPAIR'),
  source: WorkOrderSourceSchema.default('PC'),
  categoryCode: z.string().max(64).nullable().optional(),
  repairItemLabel: z.string().max(80).nullable().optional(),
  timeSlot: z.string().max(32).nullable().optional(),
  description: z.string().min(2).max(2000),
  expectedVisitAt: z.string().datetime().nullable().optional(),
  directEnterRepair: z.boolean().default(false),
  responsibility: WorkOrderResponsibilitySchema.default('COMPANY'),
  collectCost: decimalMoneySchema.default('0.00'),
  partsCost: decimalMoneySchema.default('0.00'),
  assigneeMemberId: uuidSchema.nullable().optional(),
  butlerMemberId: uuidSchema.nullable().optional(),
});
export const UpdateWorkOrderRequestSchema = z.object({
  roomId: uuidSchema.optional(),
  kind: WorkOrderKindSchema.optional(),
  categoryCode: z.string().max(64).nullable().optional(),
  description: z.string().min(2).max(2000).optional(),
  expectedVisitAt: z.string().datetime().nullable().optional(),
  directEnterRepair: z.boolean().optional(),
  responsibility: WorkOrderResponsibilitySchema.optional(),
  collectCost: decimalMoneySchema.optional(),
  partsCost: decimalMoneySchema.optional(),
  version: z.number().int().min(1),
});
export const TransitionWorkOrderRequestSchema = z.object({
  nextStatus: WorkOrderStatusSchema,
  assigneeMemberId: uuidSchema.nullable().optional(),
  responsibility: WorkOrderResponsibilitySchema.optional(),
  collectCost: decimalMoneySchema.optional(),
  partsCost: decimalMoneySchema.optional(),
  intersectionDone: z.boolean().optional(),
  aiReturnVisitFlag: z.boolean().optional(),
  tenantCommentRating: z.number().int().min(1).max(5).nullable().optional(),
  tenantCommentText: z.string().max(500).nullable().optional(),
  version: z.number().int().min(1),
});
export const workOrderTradeDateSchema = z.string().date();
export const PostWorkOrderToFinanceRequestSchema = z.object({
  feeSubjectId: uuidSchema.optional(),
  tradeDate: workOrderTradeDateSchema.optional(),
  version: z.number().int().min(1),
});
export const CreateWeChatComplainRequestSchema = z.object({
  roomId: uuidSchema.nullable().optional(),
  complainKind: z.enum(['COMPLAIN', 'SUGGESTION']).default('COMPLAIN'),
  submitterName: writablePii(z.string().min(1).max(80)),
  content: z.string().min(2).max(2000),
});
export const HandleWeChatComplainRequestSchema = z.object({
  remark: z.string().max(500).optional(),
});
export const CloseWeChatComplainRequestSchema = z.object({
  visitResultText: z.string().min(1).max(500),
});
export const CreateViewingRequestSchema = z.object({
  roomId: uuidSchema,
  agentMemberId: uuidSchema.nullable().optional(),
  visitorName: writablePii(z.string().min(1).max(80)),
  visitorPhone: writablePii(z.string().min(6).max(32)),
  lookingTime: z.string().datetime(),
  timeSlot: z.string().max(32).nullable().optional(),
  allowDirectEnter: z.boolean().default(false),
  channelSource: z.string().max(64).nullable().optional(),
});
export const UpdateViewingResultRequestSchema = z.object({
  resultCode: z.enum(['INTENDED', 'RESERVED', 'NO_INTEREST', 'NO_SHOW']),
  resultRemark: z.string().max(500).nullable().optional(),
});
export const CreateCheckoutSubleaseRequestSchema = z.object({
  contractId: uuidSchema,
  requestType: z.enum(['CHECKOUT', 'SUBLEASE']),
  expectedDate: dateStringSchema,
  reason: z.string().max(500).nullable().optional(),
  refundAccountName: writablePii(z.string().max(120)).nullable().optional(),
  refundBankName: writablePii(z.string().max(120)).nullable().optional(),
  refundBranchName: writablePii(z.string().max(160)).nullable().optional(),
  refundAccountNo: writablePii(z.string().max(64)).nullable().optional(),
});
export const ProcessCheckoutSubleaseRequestSchema = z.object({
  status: z.enum(['IN_PROGRESS', 'APPROVED', 'REJECTED']),
  butlerMemberId: uuidSchema.nullable().optional(),
});
export const CreatePayrollBatchRequestSchema = z.object({
  memberId: uuidSchema,
  salaryMonth: z.string().regex(/^\d{4}-\d{2}$/, 'Must be YYYY-MM'),
  baseSalary: decimalMoneySchema,
  commissionPay: decimalMoneySchema.default('0.00'),
  deductAmount: decimalMoneySchema.default('0.00'),
  insuranceAmount: decimalMoneySchema.default('0.00'),
  taxAmount: decimalMoneySchema.default('0.00'),
  payoutSplits: z
    .array(
      z.object({
        batchNo: z.number().int().min(1).max(3),
        ratioPct: z.number().min(0).max(100),
        amount: decimalMoneySchema,
        debtDeduct: decimalMoneySchema.default('0.00'),
        payDate: dateStringSchema,
      }),
    )
    .default([]),
});
export const AuditPayrollBatchRequestSchema = z.object({
  stage: z.enum(['AUDIT', 'REVIEW']),
  decision: z.enum(['APPROVED', 'REJECTED']),
});

// ============================================================================
// Strict QFT Operational Workflow Schemas (Deposit Refund, Extend, Coupon, Policy Enforcement)
// ============================================================================

export const RefundDepositRequestSchema = z.object({
  // 打开退款表单时所在的定金应收；提交/直接退款/审批作废都必须绑定这一笔。
  earnestBillId: uuidSchema,
  refundAmount: nonNegativeMoneySchema,
  reason: z.string().min(2).max(255),
  refundAccountName: writablePii(z.string().max(120)).nullable().optional(),
  refundBankName: writablePii(z.string().max(120)).nullable().optional(),
  refundAccountNo: writablePii(z.string().max(64)).nullable().optional(),
});

export const ExtendContractRequestSchema = z.object({
  newContractEnd: dateStringSchema,
  extendRentPrice: decimalMoneySchema,
  remark: z.string().max(255).optional(),
  version: z.number().int().min(1),
});

export const GrantCouponRequestSchema = z.object({
  roomId: uuidSchema.nullable().optional(),
  contractId: uuidSchema.nullable().optional(),
  billId: uuidSchema.nullable().optional(),
  couponName: z.string().min(1).max(120),
  couponType: z.enum(['FIRST_MONTH', 'CASH']).default('CASH'),
  amount: positiveMoneySchema,
  reason: z.string().max(255).optional(),
});

export const UpdateFinanceBillRequestSchema = z.object({
  tradeDate: dateStringSchema.optional(),
  receivableAmount: decimalMoneySchema.optional(),
  remark: z.string().max(255).optional(),
  isBadDebt: z.boolean().optional(),
  badDebtRemark: z.string().max(255).nullable().optional(),
  isFrozen: z.boolean().optional(),
  version: z.number().int().min(1),
});

export const DeleteFinanceBillRequestSchema = z.object({
  reason: z.string().min(2).max(255),
  version: z.number().int().min(1),
});

export const CreateFinanceCollectionRecordRequestSchema = z.object({
  remark: z.string().max(200, '备注不能超过 200 字'),
});

export const UpdateInvoiceStatusRequestSchema = z.object({
  invoiceStatus: z.enum(['ISSUED', 'RED_OFFSET', 'CANCELLED']),
  invoiceNo: z.string().max(64).optional(),
});

export const UpdateEnterpriseContractStatusRequestSchema = z.object({
  customerState: z.enum(['IN_CONTRACT', 'CHECKED_OUT', 'VOIDED']),
});

export const RunIotEnforcementRequestSchema = z.object({
  simulatedHour: z.number().int().min(0).max(23).optional(),
  dryRun: z.boolean().default(false),
});

export const UpdateMemberAssignmentRequestSchema = z.object({
  storeId: uuidSchema.optional(),
  groupId: uuidSchema.nullable().optional(),
  positionId: uuidSchema.optional(),
  employmentStatus: EmploymentStatusSchema.optional(),
});

export const UpsertSmsTemplateRequestSchema = z.object({
  modelName: z.string().min(1).max(120),
  moduleName: z.string().min(1).max(64),
  triggerMode: z.enum(['AUTO_EVENT', 'MANUAL_BATCH', 'SCHEDULED']),
  content: z.string().min(2).max(500),
  isEnabled: z.boolean(),
});

export const SimulateSmsRequestSchema = z.object({
  templateCode: z.string().min(1).max(80),
  recipientPhone: writablePii(z.string().min(6).max(32)),
  variables: z.record(z.string()).default({}),
});

// Phase 2 Extensions: WeChat Settings / Landlord Feedback / Listings, HR Attendance, IoT Ops, Batch Room Pricing
export const UpsertWechatConfigRequestSchema = z.object({
  officialAccountName: z.string().min(1).max(120),
  miniProgramAppId: z.string().max(80).default(''),
  tenantPortalEnabled: z.boolean().default(true),
  landlordPortalEnabled: z.boolean().default(true),
  onlinePayOrder: z.enum(['RENT_FIRST_THEN_UTILITY', 'UTILITY_FIRST_THEN_RENT', 'ANY_ORDER']).default('RENT_FIRST_THEN_UTILITY'),
  realNameLoginRequired: z.boolean().default(true),
  allowSelfCheckout: z.boolean().default(true),
  allowSelfRepair: z.boolean().default(true),
  allowLandlordFeedback: z.boolean().default(true),
  autoPublishToWechat: z.boolean().default(true),
  paymentBannerNotice: z.string().max(300).default(''),
});

export const CreateLandlordFeedbackRequestSchema = z.object({
  housingId: uuidSchema.nullable().optional(),
  storeId: uuidSchema.nullable().optional(),
  landlordName: writablePii(z.string().min(1).max(80)),
  landlordPhone: writablePii(z.string().min(6).max(32)),
  category: z.enum(['SETTLEMENT', 'MAINTENANCE', 'CONTRACT', 'SERVICE', 'OTHER']).default('OTHER'),
  content: z.string().min(2).max(2000),
});

export const ReplyLandlordFeedbackRequestSchema = z.object({
  replyText: z.string().min(1).max(2000),
  status: z.enum(['REPLIED', 'CLOSED']).default('REPLIED'),
});

export const ListingChannelSchema = z.enum(['WECHAT', 'XIANYU', 'WUBA_58']);

export const CreateWechatListingRequestSchema = z.object({
  roomId: uuidSchema,
  title: z.string().min(2).max(160),
  listedPrice: decimalMoneySchema,
  channels: z.array(ListingChannelSchema).min(1).default(['WECHAT']),
  highlights: z.string().max(300).nullable().optional(),
  publishStatus: z.enum(['PUBLISHED', 'UNLISTED']).default('PUBLISHED'),
});

export const UpdateWechatListingRequestSchema = z.object({
  title: z.string().min(2).max(160).optional(),
  listedPrice: decimalMoneySchema.optional(),
  channels: z.array(ListingChannelSchema).min(1).optional(),
  highlights: z.string().max(300).nullable().optional(),
  publishStatus: z.enum(['PUBLISHED', 'UNLISTED']).optional(),
});

export const AttendanceClockModeSchema = z.enum(['APP_GPS', 'QR_SCAN', 'FACE', 'MANUAL_FIX']);
export const AttendanceStatusSchema = z.enum(['NORMAL', 'LATE', 'EARLY_LEAVE', 'ABSENT', 'LEAVE', 'FIELD_WORK']);

export const ClockAttendanceRequestSchema = z.object({
  action: z.enum(['CLOCK_IN', 'CLOCK_OUT']),
  memberId: uuidSchema.optional(),
  workDate: dateStringSchema.optional(),
  clockInMode: AttendanceClockModeSchema.default('APP_GPS'),
  location: z.string().max(200).optional(),
  remark: z.string().max(300).optional(),
});

export const UpdateAttendanceRecordRequestSchema = z.object({
  status: AttendanceStatusSchema.optional(),
  lateMinutes: z.number().int().min(0).max(600).optional(),
  workHours: decimalMoneySchema.optional(),
  clockInAt: z.string().datetime().nullable().optional(),
  clockOutAt: z.string().datetime().nullable().optional(),
  remark: z.string().max(300).nullable().optional(),
});

export const UpsertAttendanceRuleRequestSchema = z.object({
  workStartTime: z.string().regex(/^\d{2}:\d{2}$/, '格式需为 HH:MM'),
  workEndTime: z.string().regex(/^\d{2}:\d{2}$/, '格式需为 HH:MM'),
  graceMinutes: z.number().int().min(0).max(120).default(10),
  allowAppGps: z.boolean().default(true),
  allowQrScan: z.boolean().default(true),
  allowFieldCheckin: z.boolean().default(true),
});

export const UpdateSmartDeviceRequestSchema = z.object({
  roomId: uuidSchema.nullable().optional(),
  deviceName: z.string().min(1).max(120).optional(),
  payModel: z.enum(['PREPAID', 'POSTPAID']).nullable().optional(),
  unitPrice: decimalRateSchema.nullable().optional(),
  unpaidQuantity: decimalRateSchema.nullable().optional(),
  autoAuthorizeFlag: z.boolean().optional(),
  abnormalNotifyRoles: z.array(z.enum(['BUTLER', 'IN_SALESMAN', 'OUT_SALESMAN'])).optional(),
});

export const BatchBindSmartDevicesRequestSchema = z.object({
  vendorAccountId: uuidSchema,
  deviceType: z.enum(['SMART_LOCK', 'ELECTRICITY_METER', 'COLD_WATER_METER', 'HOT_WATER_METER', 'GATEWAY_COLLECTOR', 'GAS_METER']),
  payModel: z.enum(['PREPAID', 'POSTPAID']).nullable().optional(),
  unitPrice: decimalRateSchema.nullable().optional(),
  items: z
    .array(
      z.object({
        roomId: uuidSchema.nullable().optional(),
        deviceSerialNo: z.string().min(3).max(128),
        deviceName: z.string().min(1).max(120).optional(),
      }),
    )
    .min(1)
    .max(50),
});

export const CreateMeterRecordRequestSchema = z
  .object({
    eventType: z.enum([
      'READING_SYNC',
      'RECHARGE',
      'POWER_OFF',
      'POWER_ON',
      'PRICE_CHANGE',
      'ABNORMAL_DETECTED',
      'ABNORMAL_RESOLVED',
      'MANUAL_SETTLE',
    ]),
    quantityDelta: decimalRateSchema.optional(),
    readingAfter: decimalRateSchema.optional(),
    amountYuan: decimalMoneySchema.optional(),
    generateBill: z.boolean().default(false),
    remark: z.string().max(300).optional(),
  })
  .superRefine((d, ctx) => {
    if (d.eventType === 'RECHARGE') {
      if (d.quantityDelta !== undefined && (d.quantityDelta.startsWith('-') || d.quantityDelta === '0.0000')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['quantityDelta'],
          message: '充值电量/水量必须大于 0',
        });
      }
      if (d.amountYuan !== undefined && (d.amountYuan.startsWith('-') || d.amountYuan === '0.00')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['amountYuan'],
          message: '充值金额必须大于 0',
        });
      }
      if (d.quantityDelta === undefined && d.amountYuan === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['quantityDelta'],
          message: '充值操作必须提供大于 0 的充值电量或金额',
        });
      }
    }
  });

export const BatchRoomPricingRequestSchema = z.object({
  roomIds: z.array(uuidSchema).min(1).max(100),
  mode: z.enum(['FIXED', 'DELTA_AMOUNT', 'DELTA_PCT']),
  value: decimalMoneySchema,
});

// Room 360 Detail Archive: Media Assets (Photo/Video/Doc), Follow-ups & Memo Reminders
export const RoomMediaCategorySchema = z.enum(['PHOTO', 'VIDEO', 'DOC', 'ATTACHMENT']);

export const UploadRoomMediaRequestSchema = z.object({
  mediaCategory: RoomMediaCategorySchema,
  spaceTag: z.string().min(1).max(32).default('卧室'),
  fileName: z.string().min(1).max(200),
  mimeType: z.string().min(3).max(100),
  dataBase64: z.string().min(4),
});

export const UpdateRoomMediaRequestSchema = z.object({
  spaceTag: z.string().min(1).max(32).optional(),
  isCover: z.boolean().optional(),
});

export const ReorderRoomMediaRequestSchema = z.object({
  mediaCategory: RoomMediaCategorySchema,
  orderedIds: z.array(uuidSchema).min(1).max(60),
});

export const CreateRoomQrUploadTokenRequestSchema = z
  .object({
    mediaCategory: RoomMediaCategorySchema.default('PHOTO'),
    spaceTag: z.string().min(1).max(32).default('卧室'),
  })
  .default({ mediaCategory: 'PHOTO', spaceTag: '卧室' });

export const CreateRoomFollowUpRequestSchema = z.object({
  followType: z.enum([
    'LANDLORD_RENEW',
    'TENANT_RENEW',
    'LANDLORD_CHECKOUT',
    'TENANT_CHECKOUT',
    'REPAIR_NEGOTIATION',
    'BUTLER_PATROL',
    'GENERAL',
    'PRICE_ADJUST',
    'VIEWING',
    'MAINTENANCE',
    'TENANT_COMM',
  ]).default('GENERAL'),
  content: z.string().max(400).default(''),
  audioUrl: z.string().max(512).nullable().optional(),
  imageUrls: z.array(z.string().max(512)).max(30).optional(),
});

export const CreateRoomMemoRequestSchema = z.object({
  title: z.string().min(1).max(160),
  content: z.string().max(400).nullable().optional(),
  remindAt: z.string().datetime(),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH']).default('NORMAL'),
});

export const UpdateRoomMemoRequestSchema = z.object({
  title: z.string().min(1).max(160).optional(),
  content: z.string().max(400).nullable().optional(),
  remindAt: z.string().datetime().optional(),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH']).optional(),
  isCompleted: z.boolean().optional(),
});

const depositIdTypeSchema = z.string().min(1).max(32);
const depositLeaseTermSchema = z.enum(['ONE_YEAR', 'HALF_YEAR', 'THREE_MONTHS', 'ONE_MONTH']);
const depositPaymentMethodSchema = z.enum(['quarterly', 'monthly', 'semiannual', 'annual']);

/** 房间侧「添加定金」表单。金额会落一张 DEPOSIT_EARNEST 应收账单。 */
export const CreateRoomDepositRecordRequestSchema = z
  .object({
    depositAmount: decimalMoneySchema,
    depositAt: z.string().datetime(),
    validUntil: dateStringSchema,
    paymentMode: z.enum(['ONLINE', 'OFFLINE']).default('OFFLINE'),
    customerName: writablePii(z.string().min(1).max(80)),
    idType: depositIdTypeSchema,
    idNumber: writablePii(z.string().min(1).max(64)),
    contractStart: dateStringSchema,
    customerPhone: writablePii(z.string().min(6).max(32)),
    leaseTermCode: depositLeaseTermSchema,
    agreedRent: decimalMoneySchema,
    paymentMethodCode: depositPaymentMethodSchema,
    agreedDeposit: decimalMoneySchema,
    salesmanMemberId: uuidSchema,
    giftDays: z.number().int().min(0).max(3650).default(0),
    helperMemberId: uuidSchema.nullable().optional(),
    contractEnd: dateStringSchema,
    remark: z.string().max(4000).nullable().optional(),
  })
  .refine((value) => value.contractEnd >= value.contractStart, {
    message: '合同结束不能早于合同起算',
    path: ['contractEnd'],
  });

export const RoomQuickAccountingRowSchema = z.object({
  direction: z.enum(['RECEIVABLE', 'PAYABLE']),
  feeSubjectId: uuidSchema,
  reason: z.string().max(120).optional(),
  receivableAmount: decimalMoneySchema,
  realAmount: decimalMoneySchema.default('0.00'),
});

export const CreateRoomQuickAccountingRequestSchema = z.object({
  businessType: z.enum(['WHOLE', 'JOINT', 'CENTRALIZED', 'OTHER']),
  counterpartyType: z.enum(['TENANT', 'LANDLORD', 'STAFF', 'STORE', 'OTHER']),
  propertyAddress: z.string().max(255).optional(),
  counterpartyName: writablePii(z.string().min(1).max(120)),
  storeId: uuidSchema,
  phone: writablePii(z.string().max(32)).optional(),
  billPeriod: z.string().max(32).optional(),
  settled: z.boolean(),
  tradeDate: dateStringSchema,
  entryDate: dateStringSchema.optional(),
  paymentMethodCode: z.string().min(1).max(64).optional(),
  imageUrls: z.array(z.string().max(512)).max(30).optional(),
  remark: z.string().max(5000).nullable().optional(),
  rows: z.array(RoomQuickAccountingRowSchema).min(1).max(50),
  generateFlow: z.boolean().default(false),
});

// ============================================================================
// WORKBENCH: CONFIGURABLE VIEWS, HOME SETTINGS & SYSTEM ANNOUNCEMENTS
// ============================================================================

export const SaveWorkbenchViewSchema = z.object({
  viewName: z.string().min(1).max(80).optional(),
  roleType: z.enum(['boss', 'finance', 'sales']).default('boss'),
  scope: z.enum(['PERSONAL', 'COMPANY']).default('PERSONAL'),
  selectedCardIds: z.array(z.string().min(1).max(64)).max(80),
  cardOrder: z.array(z.string().min(1).max(64)).max(80).optional(),
  futureRecvDays: z.number().int().refine((v) => [4, 7, 15, 30].includes(v)).optional(),
  futurePayDays: z.number().int().refine((v) => [4, 7, 15, 30].includes(v)).optional(),
});

export const SaveHomepageSettingsSchema = z.object({
  financeReminderEnabled: z.boolean().default(false),
  financeReminderPositionIds: z.array(z.string().max(64)).max(3).default([]),
  vacancyReminderEnabled: z.boolean().default(false),
  vacancyReminderPositionIds: z.array(z.string().max(64)).max(3).default([]),
  lockScreenEnabled: z.boolean().default(false),
  lockScreenCountdownSec: z.number().int().min(30).max(86400).default(600),
  forceTodoPopupEnabled: z.boolean().default(false),
  bossDataScope: z.enum(['ALL', 'VISIBLE_ROOMS', 'SELF_ONLY']).default('ALL'),
  financeDataScope: z.enum(['ALL', 'VISIBLE_ROOMS', 'SELF_ONLY']).default('ALL'),
  salesStatsModes: z.array(z.enum(['BY_BUTLER', 'SELF_IN', 'SELF_OUT', 'NONE'])).default(['BY_BUTLER', 'SELF_IN', 'SELF_OUT']),
  salesSeeAllExpiring: z.boolean().default(true),
});

export const CreateSystemAnnouncementSchema = z.object({
  title: z.string().min(1).max(160),
  content: z.string().min(1).max(5000),
  isPinned: z.boolean().default(false),
});

// ============================================================================
// RBAC / PERMISSION CENTER (员工授权 1:1 QFT ALIGNMENT)
// ============================================================================

export const CreateDepartmentRequestSchema = z.object({
  parentId: uuidSchema.nullable().optional(),
  deptName: z.string().min(1).max(120),
  managerMemberId: uuidSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});

export const UpdateDepartmentRequestSchema = z.object({
  parentId: uuidSchema.nullable().optional(),
  deptName: z.string().min(1).max(120).optional(),
  managerMemberId: uuidSchema.nullable().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

export const TransferDepartmentMembersRequestSchema = z.object({
  memberIds: z.array(uuidSchema).min(1),
  targetDepartmentId: uuidSchema,
});

export const CreateRbacEmployeeRequestSchema = z.object({
  realName: z.string().min(1).max(80),
  phone: z.string().min(6).max(32),
  idCardNumber: z.string().max(32).nullable().optional(),
  departmentId: uuidSchema.nullable().optional(),
  infoCardNo: writablePii(z.string().max(64)).nullable().optional(),
  positionId: uuidSchema,
  storeId: uuidSchema,
  groupId: uuidSchema.nullable().optional(),
  userNumber: z.string().max(64).optional(),
  password: z.string().min(6).max(64).optional(),
  appLoginEnabled: z.boolean().default(true),
  autoLockDays: z.number().int().refine((v) => [0, 3, 5, 7, 15, 30].includes(v)).default(0),
});

export const UpdateRbacEmployeeRequestSchema = z.object({
  realName: z.string().min(1).max(80).optional(),
  phone: z.string().min(6).max(32).optional(),
  idCardNumber: z.string().max(32).nullable().optional(),
  departmentId: uuidSchema.nullable().optional(),
  infoCardNo: writablePii(z.string().max(64)).nullable().optional(),
  positionId: uuidSchema.optional(),
  storeId: uuidSchema.optional(),
  groupId: uuidSchema.nullable().optional(),
  appLoginEnabled: z.boolean().optional(),
  autoLockDays: z.number().int().refine((v) => [0, 3, 5, 7, 15, 30].includes(v)).optional(),
  pendingAssign: z.boolean().optional(),
});

export const ToggleEmployeeStatusRequestSchema = z.object({
  isDisabled: z.boolean(),
});

export const ResetEmployeePasswordRequestSchema = z.object({
  newPassword: z.string().min(6).max(64),
});

export const BatchCloseEmployeesRequestSchema = z.object({
  memberIds: z.array(uuidSchema).min(1),
});

export const BatchAssignEmployeesRequestSchema = z.object({
  memberIds: z.array(uuidSchema).min(1),
  departmentId: uuidSchema.nullable().optional(),
  positionId: uuidSchema.optional(),
  storeId: uuidSchema.optional(),
  groupId: uuidSchema.nullable().optional(),
});

export const InviteRegisterEmployeeRequestSchema = z.object({
  realName: z.string().min(1).max(80),
  phone: z.string().min(6).max(32),
  idCardNumber: z.string().max(32).nullable().optional(),
  storeId: uuidSchema.optional(),
  positionId: uuidSchema.optional(),
  password: z.string().min(6).max(64).default('DemoPass123!'),
});

export const BatchImportEmployeesRequestSchema = z.object({
  rows: z
    .array(
      z.object({
        realName: z.string().min(1).max(80),
        phone: z.string().min(6).max(32),
        idCardNumber: z.string().max(32).nullable().optional(),
        departmentName: z.string().max(120).optional(),
        positionName: z.string().max(120).optional(),
        storeName: z.string().max(120).optional(),
        infoCardNo: writablePii(z.string().max(64)).nullable().optional(),
        appLoginEnabled: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(200),
});

export const CopyPositionRequestSchema = z.object({
  roleName: z.string().min(1).max(120),
  roleCode: z.string().min(1).max(64).optional(),
  description: z.string().max(255).nullable().optional(),
});

export const BatchTransferPositionRequestSchema = z.object({
  targetPositionId: uuidSchema,
  memberIds: z.array(uuidSchema).optional(),
});

export const MergePositionsRequestSchema = z.object({
  sourcePositionIds: z.array(uuidSchema).min(1),
  targetPositionId: uuidSchema,
});

export const BatchScopePositionRequestSchema = z.object({
  targetPositionIds: z.array(uuidSchema).min(1),
});

export const FaceVerifyConfigSchema = z.object({
  enabled: z.boolean().default(false),
  mode: z.enum(['TEMP_1H', 'PERMANENT']).default('PERMANENT'),
});

// ============================================================================
// WAVE 1: 申请管理 (Admin Applications) + 人事 3 项 + 微信 3 项
// ============================================================================

export const AdminAppCategorySchema = z.enum(['ATTENDANCE', 'REIMBURSE', 'PURCHASE', 'OTHER']);
export const LeaveCategorySchema = z.enum(['PERSONAL', 'SICK', 'ANNUAL', 'COMP', 'MARRIAGE_MATERNITY']);

export const CreateAdminApplicationSchema = z.object({
  category: AdminAppCategorySchema,
  subType: z.string().min(1).max(40).default('GENERAL'),
  title: z.string().min(1).max(160),
  reason: z.string().min(1).max(2000),
  storeId: uuidSchema.nullable().optional(),
  leaveCategory: LeaveCategorySchema.nullable().optional(),
  startAt: z.string().nullable().optional(),
  endAt: z.string().nullable().optional(),
  durationHours: z.number().min(0).max(720).default(0),
  deductAmount: decimalMoneySchema.optional(),
  amount: decimalMoneySchema.optional(),
  detailItems: z
    .array(
      z.object({
        itemName: z.string().min(1).max(120),
        qty: z.number().positive(),
        unitPrice: decimalMoneySchema,
        subtotal: decimalMoneySchema,
        remark: z.string().max(200).optional(),
      }),
    )
    .default([]),
  ccMemberIds: z.array(uuidSchema).default([]),
});

export const DecideAdminApplicationSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'WITHDRAW']),
  comment: z.string().max(300).optional(),
  deductAmount: decimalMoneySchema.optional(),
});

export const UpsertHrDutySchema = z.object({
  positionId: uuidSchema.nullable().optional(),
  positionName: z.string().min(1).max(80),
  dutyCategory: z.string().min(1).max(64),
  dutyTitle: z.string().min(1).max(160),
  assessmentStandard: z.string().min(1).max(2000),
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'PER_EVENT']).default('DAILY'),
  rewardAmount: decimalMoneySchema.default('0.00'),
  penaltyAmount: decimalMoneySchema.default('0.00'),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});

export const ExecuteHrDutySchema = z.object({
  type: z.enum(['REWARD', 'PENALTY']),
  memberName: writablePii(z.string().min(1).max(80)),
  amount: decimalMoneySchema.optional(),
  remark: z.string().max(300).optional(),
});

export const CreateHrOutingSchema = z.object({
  memberId: uuidSchema.optional(),
  storeId: uuidSchema.nullable().optional(),
  outingType: z.string().min(1).max(48),
  destination: z.string().min(1).max(200),
  purpose: z.string().min(1).max(1000),
  relatedRoomLabel: z.string().max(160).nullable().optional(),
  departAt: z.string().optional(),
  expectedReturnAt: z.string().nullable().optional(),
});

export const ReturnHrOutingSchema = z.object({
  actualReturnAt: z.string().optional(),
  returnRemark: z.string().max(300).optional(),
});

export const UpsertHrWarehouseSchema = z.object({
  warehouseCode: z.string().min(1).max(48).optional(),
  warehouseName: z.string().min(1).max(120),
  storeId: uuidSchema.nullable().optional(),
  managerName: writablePii(z.string().max(80)).nullable().optional(),
  address: z.string().max(240).nullable().optional(),
  isActive: z.boolean().default(true),
});

export const UpsertHrWarehouseItemSchema = z.object({
  warehouseId: uuidSchema,
  itemCode: z.string().min(1).max(48).optional(),
  itemName: z.string().min(1).max(160),
  goodsType: z.string().min(1).max(64),
  goodsSource: z.string().min(1).max(64).default('集中采购'),
  specModel: z.string().max(120).nullable().optional(),
  unit: z.string().min(1).max(24).default('件'),
  unitPrice: decimalMoneySchema.default('0.00'),
  currentQty: z.number().int().min(0).default(0),
  minAlertQty: z.number().int().min(0).default(5),
  remark: z.string().max(300).nullable().optional(),
});

export const CreateHrWarehouseTxSchema = z.object({
  itemId: uuidSchema,
  txType: z.enum(['IN', 'OUT', 'TRANSFER', 'RETURN', 'DAMAGED', 'LOST']),
  quantity: z.number().int().positive(),
  targetWarehouseId: uuidSchema.nullable().optional(),
  relatedRoomLabel: z.string().max(160).nullable().optional(),
  handlerName: writablePii(z.string().min(1).max(80)),
  remark: z.string().max(300).nullable().optional(),
});

export const UpsertWechatAnnouncementSchema = z.object({
  title: z.string().min(1).max(160),
  category: z.string().min(1).max(48).default('系统通知'),
  audience: z.enum(['TENANT', 'LANDLORD', 'ALL']).default('ALL'),
  content: z.string().min(1).max(5000),
  isPinned: z.boolean().default(false),
  status: z.enum(['DRAFT', 'PUBLISHED', 'OFFLINE']).default('PUBLISHED'),
});

export const CreateWechatLandlordJoinSchema = z.object({
  landlordName: writablePii(z.string().min(1).max(80)),
  phone: writablePii(z.string().min(6).max(32)),
  cityName: z.string().max(64).nullable().optional(),
  areaName: z.string().max(80).nullable().optional(),
  communityName: z.string().min(1).max(160),
  doorAddress: z.string().max(200).nullable().optional(),
  layoutText: z.string().max(64).nullable().optional(),
  areaSqm: z.number().positive().nullable().optional(),
  expectedRent: decimalMoneySchema.nullable().optional(),
  joinMethod: z.string().min(1).max(64).default('全权委托托管'),
  storeId: uuidSchema.nullable().optional(),
  remark: z.string().max(1000).nullable().optional(),
});

export const FollowWechatLandlordJoinSchema = z.object({
  status: z.enum(['NEW', 'FOLLOWING', 'CONVERTED', 'INVALID']).optional(),
  progressResult: z.string().min(1).max(64),
  note: z.string().min(1).max(500),
});

export const CreateWechatReviewSchema = z.object({
  roomId: uuidSchema.nullable().optional(),
  roomAddress: z.string().min(1).max(200),
  storeId: uuidSchema.nullable().optional(),
  tenantName: writablePii(z.string().min(1).max(80)),
  tenantPhoneMasked: z.string().min(4).max(32).default('138****0000'),
  sceneType: z.enum(['SIGN', 'CHECKIN', 'REPAIR', 'CLEANING', 'CHECKOUT', 'BUTLER']).default('BUTLER'),
  overallScore: z.number().int().min(1).max(5),
  responseScore: z.number().int().min(1).max(5).default(5),
  attitudeScore: z.number().int().min(1).max(5).default(5),
  professionalScore: z.number().int().min(1).max(5).default(5),
  tags: z.array(z.string().max(40)).default([]),
  comment: z.string().min(1).max(1000),
  butlerName: writablePii(z.string().max(80)).nullable().optional(),
});

export const FollowUpWechatReviewSchema = z.object({
  followNote: z.string().min(1).max(1000),
});

// ============================================================================
// WAVE 2: 营销推广 (6 项) & 商务中心 (在线商城 / 充值缴费 / 应用市场)
// ============================================================================

export const CreateCouponCampaignSchema = z.object({
  storeId: uuidSchema.nullable().optional(),
  campaignCode: z.string().min(1).max(40).optional(),
  campaignName: z.string().min(1).max(120),
  couponType: z.enum(['CASH', 'DISCOUNT', 'RENT_FREE']).default('CASH'),
  faceValue: decimalMoneySchema,
  minSpendAmount: decimalMoneySchema.default('0.00'),
  totalQuota: z.number().int().min(1).max(100000),
  applicableScope: z.enum(['ALL', 'JOINT', 'WHOLE', 'CENTRALIZED']).default('ALL'),
  validFrom: dateStringSchema,
  validTo: dateStringSchema,
  status: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED']).default('ACTIVE'),
  approvalRequired: z.boolean().default(false),
  remark: z.string().max(500).nullable().optional(),
});

export const UpdateCouponCampaignSchema = z.object({
  campaignName: z.string().min(1).max(120).optional(),
  couponType: z.enum(['CASH', 'DISCOUNT', 'RENT_FREE']).optional(),
  faceValue: decimalMoneySchema.optional(),
  minSpendAmount: decimalMoneySchema.optional(),
  totalQuota: z.number().int().min(1).max(100000).optional(),
  applicableScope: z.enum(['ALL', 'JOINT', 'WHOLE', 'CENTRALIZED']).optional(),
  validFrom: dateStringSchema.optional(),
  validTo: dateStringSchema.optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED']).optional(),
  approvalRequired: z.boolean().optional(),
  remark: z.string().max(500).nullable().optional(),
});

export const IssueCouponSchema = z.object({
  campaignId: uuidSchema,
  recipientName: writablePii(z.string().min(1).max(80)),
  recipientPhone: writablePii(z.string().min(6).max(32)),
  storeId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  roomAddress: z.string().min(1).max(200),
  remark: z.string().max(500).nullable().optional(),
});

export const UseCouponSchema = z.object({
  usedBillCode: z.string().max(64).nullable().optional(),
  remark: z.string().max(500).nullable().optional(),
});

export const PromotionChannelCodeSchema = z.enum([
  'CHANNEL_58',
  'BRAND_58',
  'BEIKE',
  'XIANYU',
  'FANG',
  'JIANRONG',
  'CHUFANGTONG',
]);

export const UpsertPromotionChannelSchema = z.object({
  accountName: writablePii(z.string().min(1).max(120)),
  appKeyMasked: z.string().max(128).nullable().optional(),
  authStatus: z.enum(['UNBOUND', 'AUTHORIZED', 'EXPIRED', 'SANDBOX']).default('SANDBOX'),
  autoSyncPrice: z.boolean().default(true),
  autoOffShelfWhenRented: z.boolean().default(true),
});

export const CreatePromotionListingSchema = z.object({
  storeId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  channelCode: PromotionChannelCodeSchema,
  title: z.string().min(2).max(160),
  roomAddress: z.string().min(1).max(200),
  businessType: z.enum(['JOINT', 'WHOLE', 'CENTRALIZED']).default('JOINT'),
  listedPrice: decimalMoneySchema,
  publishStatus: z.enum(['DRAFT', 'PENDING_AUDIT', 'PUBLISHED']).default('PENDING_AUDIT'),
  auditRemark: z.string().max(300).nullable().optional(),
});

export const AuditPromotionListingSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  auditRemark: z.string().max(300).nullable().optional(),
});

export const CreateTenant58OrderSchema = z.object({
  storeId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  roomAddress: z.string().min(1).max(200),
  tenantName: writablePii(z.string().min(1).max(80)),
  tenantPhone: writablePii(z.string().min(6).max(32)),
  monthlyRent: decimalMoneySchema,
  leaseMonths: z.number().int().min(1).max(120).default(12),
  moveInDate: dateStringSchema.nullable().optional(),
  followNote: z.string().max(500).nullable().optional(),
});

export const UpdateTenant58OrderStatusSchema = z.object({
  orderStatus: z.enum(['PENDING', 'CONFIRMED', 'SIGNED', 'CANCELLED']),
  contractNo: z.string().max(64).nullable().optional(),
  followNote: z.string().max(500).nullable().optional(),
});

export const CreateCapitalSupervisionSchema = z.object({
  cityName: z.string().min(1).max(64),
  regulatorName: z.string().min(1).max(120),
  bankName: z.string().min(1).max(120),
  escrowAccountMasked: z.string().min(4).max(64),
  storeId: uuidSchema.nullable().optional(),
  contractId: uuidSchema.nullable().optional(),
  contractNo: z.string().max(64).nullable().optional(),
  roomAddress: z.string().min(1).max(200),
  tenantName: writablePii(z.string().min(1).max(80)),
  supervisedAmount: decimalMoneySchema,
  remark: z.string().max(500).nullable().optional(),
});

export const ReportCapitalSupervisionSchema = z.object({
  remark: z.string().max(500).nullable().optional(),
});

export const ReleaseCapitalSupervisionSchema = z.object({
  releaseAmount: decimalMoneySchema,
  remark: z.string().max(500).nullable().optional(),
});

export const CreateBusinessOrderSchema = z.object({
  orderCategory: z.enum(['ONLINE_STORE', 'RECHARGE', 'APP_MARKET']),
  skuCode: z.string().min(1).max(64),
  quantity: z.number().int().min(1).max(1000).default(1),
  payChannel: z.enum(['ALIPAY', 'WECHAT_PAY', 'BANK_TRANSFER', 'SANDBOX_BALANCE']).default('ALIPAY'),
  payImmediately: z.boolean().default(false),
  remark: z.string().max(500).nullable().optional(),
});

export const PayBusinessOrderSchema = z.object({
  payChannel: z.enum(['ALIPAY', 'WECHAT_PAY', 'BANK_TRANSFER', 'SANDBOX_BALANCE']).optional(),
});

export const ToggleBusinessAppSchema = z.object({
  subStatus: z.enum(['TRIAL', 'ACTIVE', 'DISABLED']),
});

// ============================================================================
// WAVE 3: 租赁管理深度 1:1 (房源导入 / 巡房 / 批量核验 / 酒店订单 / 保护规则 / 批量删单)
// ============================================================================

export const ImportRoomsExcelSchema = z.object({
  dataBase64: z.string().min(8),
});

export const UpsertPatrolRuleSchema = z.object({
  ruleName: z.string().min(1).max(120),
  businessType: z.enum(['ALL', 'JOINT', 'WHOLE', 'CENTRALIZED']).default('ALL'),
  storeId: uuidSchema.nullable().optional(),
  cycleType: z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY', 'QUARTERLY']).default('MONTHLY'),
  ruleMode: z.string().max(32).optional(),
  butlerMemberId: uuidSchema.nullable().optional(),
  checklistItems: z
    .array(
      z.object({
        itemName: z.string().min(1).max(120),
        required: z.boolean().default(true),
      }),
    )
    .default([]),
  assigneeName: writablePii(z.string().min(1).max(80)),
  isActive: z.boolean().default(true),
});

export const GeneratePatrolTasksSchema = z.object({
  scheduledDate: dateStringSchema,
  limit: z.number().int().min(1).max(50).default(10),
});

export const CreatePatrolTaskSchema = z.object({
  ruleId: uuidSchema.nullable().optional(),
  housingId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  roomAddress: z.string().min(1).max(200),
  storeId: uuidSchema.nullable().optional(),
  butlerMemberId: uuidSchema.nullable().optional(),
  triggerMode: z.enum(['MANUAL', 'RULE']).optional(),
  inspectorName: writablePii(z.string().min(1).max(80)),
  scheduledDate: dateStringSchema,
  remark: z.string().max(500).nullable().optional(),
});

export const CompletePatrolTaskSchema = z.object({
  status: z.enum(['COMPLETED', 'ISSUE_FOUND']).default('COMPLETED'),
  score: z.number().int().min(0).max(100).default(100),
  checkResults: z
    .array(
      z.object({
        itemName: z.string().min(1).max(120),
        passed: z.boolean(),
        note: z.string().max(200).optional(),
      }),
    )
    .default([]),
  issueSummary: z.string().max(500).nullable().optional(),
  remark: z.string().max(500).nullable().optional(),
});

export const BatchVerifyPropertiesSchema = z.object({
  roomIds: z.array(uuidSchema).min(1).max(50),
  cityName: z.string().min(1).max(64).default('上海市'),
  verifyChannel: z.string().min(1).max(120).default('上海市住房租赁公共服务平台(沙箱)'),
  certNoPrefix: z.string().max(40).optional(),
});

export const FilePropertyVerifySchema = z.object({
  filingNo: z.string().max(80).optional(),
});

export const CreateHotelOrderSchema = z.object({
  roomId: uuidSchema.nullable().optional(),
  roomTypeName: z.string().max(64).nullable().optional(),
  roomAddress: z.string().min(1).max(200),
  storeId: uuidSchema.nullable().optional(),
  channelSource: z.enum(['DIRECT', 'MEITUAN', 'CTRIP', 'WECHAT', 'FLIGGY']).default('DIRECT'),
  guestName: writablePii(z.string().min(1).max(80)),
  guestPhone: writablePii(z.string().min(6).max(32)),
  guestIdCardMasked: z.string().max(32).nullable().optional(),
  checkInDate: dateStringSchema,
  checkOutDate: dateStringSchema,
  nightlyRate: decimalMoneySchema,
  depositAmount: decimalMoneySchema.default('0.00'),
  paidAmount: decimalMoneySchema.default('0.00'),
  remark: z.string().max(500).nullable().optional(),
});

export const TransitionHotelOrderSchema = z.object({
  action: z.enum(['CHECK_IN', 'CHECK_OUT', 'CANCEL']),
  doorPasswordCode: writablePii(z.string().max(32)).optional(),
  postToFinance: z.boolean().default(false),
  remark: z.string().max(500).nullable().optional(),
});

export const BatchDeleteWorkOrdersSchema = z.object({
  orderIds: z.array(uuidSchema).min(1).max(100),
});

export const UpsertCrmProtectRuleSchema = z.object({
  privateProtectDays: z.number().int().min(1).max(365).default(15),
  autoReleasePublicDays: z.number().int().min(1).max(365).default(30),
  maxPrivateCustomersPerStaff: z.number().int().min(1).max(1000).default(50),
  /**
   * 拿房审核开关可省略：服务端按键合并保留原值。这样「客源入口」保存其它四项时
   * 不会把另一位管理员刚改的拿房审核整包回滚。
   */
  reserveHousingRequireAudit: z.boolean().optional(),
  preventDuplicatePhone: z.boolean().default(true),
});

// ============================================================================
// M1 QFT 租赁全量 1:1 契约 (Staff / Butler / Store Transfer / Landlord / Tenant / F11)
// ============================================================================

export const AssignStaffSchema = z
  .object({
    salesmanMemberId: uuidSchema.nullable().optional(),
    helperMemberId: uuidSchema.nullable().optional(),
    butlerMemberId: uuidSchema.nullable().optional(),
    roomButlerMemberId: uuidSchema.nullable().optional(),
    reason: z.string().max(255).nullable().optional(),
  })
  .refine(
    (d) =>
      d.salesmanMemberId !== undefined ||
      d.helperMemberId !== undefined ||
      d.butlerMemberId !== undefined ||
      d.roomButlerMemberId !== undefined,
    { message: '至少需要指定一位业务员、协助人员或管家' },
  );

export const BatchTransferSalesmanSchema = z
  .object({
    businessType: BusinessTypeSchema,
    transferSide: z.enum(['LANDLORD', 'ROOM', 'BOTH']).default('ROOM'),
    oldSalesmanMemberId: uuidSchema,
    newSalesmanMemberId: uuidSchema,
    housingIds: z.array(uuidSchema).min(1, '房源 ID 列表不能为空').max(500).optional(),
    roomIds: z.array(uuidSchema).min(1, '房间 ID 列表不能为空').max(1000).optional(),
  })
  .refine((d) => d.oldSalesmanMemberId !== d.newSalesmanMemberId, {
    message: '新业务员不能与原业务员相同，请重新选择',
    path: ['newSalesmanMemberId'],
  });

export const AssignButlerSchema = z
  .object({
    targetScope: z.enum(['HOUSING', 'ROOM']).default('HOUSING'),
    businessType: BusinessTypeSchema,
    housingId: uuidSchema,
    roomId: uuidSchema.nullable().optional(),
    butlerMemberId: uuidSchema,
    insertType: z.union([z.literal(1), z.literal(2), z.literal(3)]), // 1=本条, 2=本小区, 3=替换原管家所有房源
    coverType: z.union([z.literal(1), z.literal(2)]).optional(), // 1=覆盖已有, 2=只改未设
  })
  .refine((d) => d.targetScope === 'HOUSING' || Boolean(d.roomId), {
    message: '出房管家分配必须指定房间 ID',
    path: ['roomId'],
  });

export const TransferStoreGroupSchema = z
  .object({
    transferType: z.union([z.literal(1), z.literal(2)]), // 1=转移本店房源, 2=转移本组房源
    businessType: BusinessTypeSchema,
    beforeStoreId: uuidSchema,
    beforeGroupId: uuidSchema.nullable().optional(),
    afterStoreId: uuidSchema.optional(),
    afterGroupId: uuidSchema.nullable().optional(),
    housingIds: z.array(uuidSchema).min(1, '房源 ID 列表不能为空').max(500).optional(),
  })
  .refine((d) => (d.transferType === 1 ? Boolean(d.afterStoreId) : Boolean(d.afterGroupId)), {
    message: '请选择目标门店或目标分组',
  });

export const RESERVE_HOUSING_LAYOUT_FILTER_PATTERN = /^(0*(?:20|1[0-9]|[0-9]))室(0*(?:20|1[0-9]|[0-9]))厅$/;

export const ReserveHousingBatchTransferFiltersSchema = z
  .object({
    plateType: z.enum(['PRIVATE', 'PUBLIC']).optional(),
    auditStatus: z.enum(['NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED']).optional(),
    businessType: BusinessTypeSchema.optional(),
    storeId: uuidSchema.optional(),
    groupId: uuidSchema.optional(),
    doorNumber: z.string().trim().min(1).max(64).optional(),
    onlyMine: z.boolean().optional(),
    renovationState: z.string().trim().min(1).max(64).optional(),
    sourceChannelCode: z.string().trim().min(1).max(64).optional(),
    ownerPhone: z.string().trim().min(1).max(32).optional(),
    areaName: z.string().trim().min(1).max(120).optional(),
    propertyCommunityId: uuidSchema.optional(),
    propertyAddress: z.string().trim().min(1).max(255).optional(),
    salesmanMemberId: uuidSchema.optional(),
    layout: z
      .string()
      .trim()
      .regex(RESERVE_HOUSING_LAYOUT_FILTER_PATTERN, '户型筛选请使用“N室N厅”（例如 2室1厅），室数和厅数须在 0–20 之间')
      .optional(),
    createdFrom: z.string().trim().min(1).max(32).optional(),
    createdTo: z.string().trim().min(1).max(32).optional(),
    priceMin: z.string().trim().min(1).max(32).optional(),
    priceMax: z.string().trim().min(1).max(32).optional(),
    housingStatus: z.string().trim().min(1).max(32).optional(),
  })
  .strict();

export type ReserveHousingBatchTransferFilters = z.infer<typeof ReserveHousingBatchTransferFiltersSchema>;

export const BatchTransferReserveHousingSalesmanSchema = z.object({
  operationId: z
    .string()
    .min(16)
    .max(128)
    .refine((value) => value.trim().length > 0, 'operationId 不能为空白'),
  targetType: z.literal('RESERVE_HOUSING'),
  ids: z.array(uuidSchema).min(1).max(200),
  newSalesmanMemberId: uuidSchema,
  newFollowerMemberId: uuidSchema.nullable().optional(),
  oldSalesmanMemberId: uuidSchema.optional(),
  filters: ReserveHousingBatchTransferFiltersSchema.optional(),
});

export const BatchTransferReserveCustomerSalesmanSchema = z.object({
  operationId: z
    .string()
    .min(16)
    .max(128)
    .refine((value) => value.trim().length > 0, 'operationId 不能为空白')
    .optional(),
  targetType: z.literal('RESERVE_CUSTOMER'),
  ids: z.array(uuidSchema).min(1).max(200),
  newSalesmanMemberId: uuidSchema,
  newFollowerMemberId: uuidSchema.nullable().optional(),
  oldSalesmanMemberId: uuidSchema.optional(),
});

export const BatchTransferCrmSalesmanSchema = z.discriminatedUnion('targetType', [
  BatchTransferReserveHousingSalesmanSchema,
  BatchTransferReserveCustomerSalesmanSchema,
]);

// Shared Registration Sub-Schemas (Landlord & Tenant 1:1)
export const TrustTypeSchema = z.enum(['LEASED_FROM_LANDLORD', 'SELF_OWNED']).default('LEASED_FROM_LANDLORD');
export const PersonNatureSchema = z.enum(['PERSONAL', 'ENTERPRISE']).default('PERSONAL');
export const IdentityTypeCodeSchema = z.enum([
  'ID_CARD',
  'HK_MACAU_PASS',
  'TAIWAN_PASS',
  'PASSPORT',
  'SOCIAL_SECURITY',
  'HOUSEHOLD_REG',
  'TEMP_ID_CARD',
  'FOREIGN_PERM_RES',
  'BUSINESS_LICENSE',
]);
export const LandlordRepairPlanSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);
export const RentFreeModeSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);
export const EscalationTypeSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);
export const AdvanceTimingTypeSchema = z.enum(['ADVANCE', 'POSTPONE', 'FIXED']);
export const AdvanceTimingInputSchema = z.union([
  AdvanceTimingTypeSchema,
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.enum(['1', '2', '3']),
]);
export const RentFreeModeInputSchema = z.union([
  RentFreeModeSchema,
  z.enum(['0', '1', '2', '3', '4', '5']),
]);
export const EscalationTypeInputSchema = z.union([
  EscalationTypeSchema,
  z.enum(['0', '1', '2', '3']),
]);
export const PayOtherFeeRowSchema = z.object({
  dicId: z.string().max(64).nullable().optional(),
  feeSubjectId: uuidSchema.nullable().optional(),
  costName: z.string().min(1).max(120),
  costMethod: z.number().int(),
  costMoney: nonNegativeMoneySchema,
  remark: z.string().max(255).nullable().optional(),
});

export const DeliveryMeterItemSchema = z.object({
  itemKey: z.string().min(1).max(64),
  itemLabel: z.string().min(1).max(120),
  readingValue: z.string().max(64),
  remark: z.string().max(255).nullable().optional(),
});

export const PropertyOwnershipSchema = z.object({
  ownerName: z.string().max(120).nullable().optional(),
  ownerIdType: z.string().max(32).nullable().optional(),
  ownerIdCard: z.string().max(64).nullable().optional(),
  ownerPhone: z.string().max(32).nullable().optional(),
  location: z.string().max(255).nullable().optional(),
  certName: z.string().max(120).nullable().optional(),
  certNo: z.string().max(120).nullable().optional(),
  parcelRightNo: z.string().max(120).nullable().optional(),
  houseSaleContract: z.string().max(255).nullable().optional(),
  otherProofDocs: z.string().max(255).nullable().optional(),
  certPhotoUrls: z.array(z.string()).default([]),
  additionalOwners: z
    .array(
      z.object({
        /** 稳定行标识：前端生成/读取回填，编辑时按它合并旧行密文。 */
        rowKey: z.string().min(1).max(64).optional(),
        ownerName: z.string().max(120).nullable().optional(),
        ownerIdType: z.string().max(32).nullable().optional(),
        ownerIdCard: z.string().max(64).nullable().optional(),
        ownerPhone: z.string().max(32).nullable().optional(),
      }),
    )
    .optional(),
  entrustDocUrls: z.array(z.string()).default([]),
});

export const PartnerShareSchema = z.object({
  partnerMemberId: uuidSchema,
  ratioPct: z.number().min(0).max(100),
});

export const LandlordEnterpriseInfoSchema = z.object({
  companyName: z.string().min(1).max(200),
  businessLicenseNo: z.string().min(1).max(64),
  legalPersonName: z.string().max(80).nullable().optional(),
  legalPersonIdType: z.string().max(32).nullable().optional(),
  legalPersonIdCard: z.string().max(64).nullable().optional(),
  operatorName: z.string().max(80).nullable().optional(),
  operatorIdType: z.string().max(32).nullable().optional(),
  operatorIdCard: z.string().max(64).nullable().optional(),
});

export const TenantEnterpriseInfoSchema = z.object({
  enterpriseCustomerId: uuidSchema.nullable().optional(),
  companyName: z.string().max(200).nullable().optional(),
  businessLicenseNo: z.string().max(64).nullable().optional(),
  legalPersonName: z.string().max(80).nullable().optional(),
  legalPersonIdType: z.string().max(32).nullable().optional(),
  legalPersonIdCard: z.string().max(64).nullable().optional(),
  operatorName: z.string().max(80).nullable().optional(),
  operatorIdType: z.string().max(32).nullable().optional(),
  operatorIdCard: z.string().max(64).nullable().optional(),
});

export const BankAccountSnapshotSchema = z.object({
  transferAccounts: z.string().max(120).nullable().optional(),
  accountNumber: z.string().max(64).nullable().optional(),
  transferBank: z.string().max(120).nullable().optional(),
});

export const CentralizedRoomTypeConfigSchema = z.object({
  roomTypeName: z.string().min(1).max(64),
  pricingAmount: nonNegativeMoneySchema,
  insideAreaSqm: nonNegativeMoneySchema.nullable().optional(),
  roomNumbers: z.array(z.string().min(1).max(32)).min(1),
});

export const IrregularFreeRentItemSchema = z
  .object({
    startDate: dateStringSchema,
    endDate: dateStringSchema,
    freeRentDays: z.number().int().min(0),
  })
  .refine((d) => d.endDate >= d.startDate, {
    message: '免租结束日期不能早于开始日期',
    path: ['endDate'],
  });

export const IrregularIncreaseItemSchema = z
  .object({
    startDate: dateStringSchema,
    endDate: dateStringSchema,
    amount: nonNegativeMoneySchema,
  })
  .refine((d) => d.endDate >= d.startDate, {
    message: '递增结束日期不能早于开始日期',
    path: ['endDate'],
  });

export const OtherInfoItemSchema = z.object({
  dicId: z.string().max(64).nullable().optional(),
  dicName: z.string().min(1).max(120),
  infoValue: z.string().max(500),
});

const RegisterLandlordBaseSchema = z.object({
  storeId: uuidSchema,
  groupId: uuidSchema.nullable().optional(),
  communityId: uuidSchema,
  businessType: BusinessTypeSchema,
  trustType: TrustTypeSchema,
  houseCode: z.string().min(1).max(64),
  building: z.string().max(40).nullable().optional(),
  unitName: z.string().max(40).nullable().optional(),
  doorNumber: z.string().max(40).nullable().optional(),
  floorNumber: z.number().int().min(-5).max(200).nullable().optional(),
  totalFloors: z.number().int().min(1).max(200).nullable().optional(),
  hasElevator: z.boolean().default(false),
  housingType: z.string().max(64).nullable().optional(),
  insideAreaSqm: nonNegativeMoneySchema.nullable().optional(),
  bedroomCount: z.number().int().min(0).max(50).default(1),
  livingRoomCount: z.number().int().min(0).max(20).default(0),
  kitchenCount: z.number().int().min(0).max(10).default(1),
  bathroomCount: z.number().int().min(0).max(20).default(1),
  huxing: z.string().max(64).nullable().optional(),
  decorationStateCode: z.string().max(64).nullable().optional(),
  roomCount: z.number().int().min(1).max(500).default(1),
  defaultPricingAmount: nonNegativeMoneySchema.optional(),
  roomTypes: z.array(CentralizedRoomTypeConfigSchema).optional(),
  projectDescription: z.string().max(2000).nullable().optional(),

  // Landlord identity & contract metadata
  landlordNature: PersonNatureSchema,
  contractType: ContractTypeSchema.default('ENTRUST_MANAGED'),
  templateId: uuidSchema.nullable().optional(),
  landlordName: z.string().max(120).nullable().optional(),
  landlordIdType: IdentityTypeCodeSchema.default('ID_CARD').optional(),
  landlordIdCard: z.string().max(64).nullable().optional(),
  contactType: z.enum(['MOBILE', 'LANDLINE']).default('MOBILE'),
  landlordPhone: z.string().max(32).nullable().optional(),
  enterpriseInfo: LandlordEnterpriseInfoSchema.nullable().optional(),
  ownershipInfo: PropertyOwnershipSchema.nullable().optional(),
  payeeAccount: BankAccountSnapshotSchema.nullable().optional(),
  salesmanMemberId: uuidSchema.nullable().optional(),
  helperMemberId: uuidSchema.nullable().optional(),
  butlerMemberId: uuidSchema.nullable().optional(),
  channelDicId: z.string().max(64).nullable().optional(),

  // Managed / hosting terms
  hostingStartTime: dateStringSchema.nullable().optional(),
  hostingEndTime: dateStringSchema.nullable().optional(),
  limitYear: z.number().int().min(0).max(50).default(0),
  limitMonth: z.number().int().min(0).max(600).default(0),
  limitDay: z.number().int().min(0).max(365).default(0),
  joePrice: nonNegativeMoneySchema.nullable().optional(),
  priceUnit: PriceUnitSchema.default('PER_MONTH'),
  depositMoney: nonNegativeMoneySchema.nullable().optional(),
  paymentMethod: z.number().int().default(1),
  beforePostpone: AdvanceTimingTypeSchema.default('ADVANCE'),
  advanceDay: z.number().int().min(0).max(365).default(5),
  fixedDay: z.number().int().min(1).max(31).nullable().optional(),
  freeRentType: RentFreeModeSchema.default(0),
  freeRentYear: z.number().int().min(0).max(50).default(0),
  freeRentMonth: z.number().int().min(0).max(600).default(0),
  freeRentDay: z.number().int().min(0).max(365).default(0),
  annualFreeRentDays: z.array(z.number().int().min(0)).optional(),
  irregularFreeRentList: z.array(IrregularFreeRentItemSchema).optional(),
  addType: EscalationTypeSchema.default(0),
  escalationValues: z.array(z.number()).optional(),
  irregularIncreaseList: z.array(IrregularIncreaseItemSchema).optional(),
  extendType: LandlordRepairPlanSchema.nullable().optional(),
  extendLeaseDay: z.number().int().min(0).max(3650).nullable().optional(),
  extendRepairAmount: nonNegativeMoneySchema.nullable().optional(),

  // Delivery, utility cards, fees, remarks
  partners: z.array(PartnerShareSchema).max(30).default([]),
  deliveryItems: z.array(DeliveryMeterItemSchema).default([]),
  utilityCardNumbers: z
    .object({
      waterCardNo: z.string().max(64).nullable().optional(),
      electricCardNo: z.string().max(64).nullable().optional(),
      gasCardNo: z.string().max(64).nullable().optional(),
      customItems: z.array(z.object({ label: z.string().max(64), value: z.string().max(64) })).default([]),
    })
    .nullable()
    .optional(),
  coverWithdraw: z.array(PayOtherFeeRowSchema).default([]),
  withdraw: z.array(PayOtherFeeRowSchema).default([]),
  attachmentUrls: z.array(z.string()).default([]),
  contractRemark: z.string().max(1500).nullable().optional(),
  internalRemark: z.string().max(1500).nullable().optional(),
  expendBillList: z.array(ContractRentStageInputSchema).optional(),
});

export const RegisterLandlordSchema = RegisterLandlordBaseSchema.superRefine((d, ctx) => {
  if (d.businessType !== 'CENTRALIZED' && !d.doorNumber?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '整租/合租房源必须填写门牌号',
      path: ['doorNumber'],
    });
  }
  if (d.trustType === 'LEASED_FROM_LANDLORD') {
    if (!d.landlordPhone?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '租赁他人物业必须填写房东联系方式',
        path: ['landlordPhone'],
      });
    }
    if (!d.hostingStartTime || !d.hostingEndTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '租赁他人物业必须填写托管开始与到期日期',
        path: ['hostingStartTime'],
      });
    }
    if (d.joePrice === undefined || d.joePrice === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '租赁他人物业必须填写收房价格',
        path: ['joePrice'],
      });
    }
  }
  if (d.hostingStartTime && d.hostingEndTime && d.hostingEndTime < d.hostingStartTime) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '托管结束日期不能早于开始日期',
      path: ['hostingEndTime'],
    });
  }
});

export const UpdateHousingLandlordSchema = RegisterLandlordBaseSchema.partial()
  .extend({
    mode: z.enum(['UPDATE', 'PERFECT']).default('UPDATE'),
    needRemakeBill: z.boolean().default(false),
    hasOriginalCoreChanged: z.boolean().default(false),
    version: z.number().int().min(1),
    beforePostpone: AdvanceTimingInputSchema.optional(),
    advanceType: AdvanceTimingInputSchema.optional(),
    advanceDay: z.number().int().min(0).max(365).nullable().optional(),
    advanceDays: z.number().int().min(0).max(365).nullable().optional(),
    fixedDay: z.number().int().min(1).max(31).nullable().optional(),
    freeRentType: RentFreeModeInputSchema.optional(),
    freeRentYear: z.number().int().min(0).max(50).nullable().optional(),
    freeRentMonth: z.number().int().min(0).max(600).nullable().optional(),
    freeRentDay: z.number().int().min(0).max(365).nullable().optional(),
    annualFreeRentDays: z.array(z.number().int().min(0).max(3650)).nullable().optional(),
    irregularFreeRentList: z.array(IrregularFreeRentItemSchema).nullable().optional(),
    addType: EscalationTypeInputSchema.optional(),
    escalationType: EscalationTypeInputSchema.optional(),
    escalationValues: z.array(z.number().finite()).nullable().optional(),
    irregularIncreaseList: z.array(IrregularIncreaseItemSchema).nullable().optional(),
    externalPreFreeRentDays: z.number().int().min(0).max(3650).nullable().optional(),
    freeDays: z.number().int().min(0).max(3650).nullable().optional(),
    paymentMethod: z.number().int().min(-1).max(120).optional(),
    extendType: LandlordRepairPlanSchema.nullable().optional(),
    extendLeaseDay: z.number().int().min(0).max(3650).nullable().optional(),
  })
  .superRefine((d, ctx) => {
    if (d.hostingStartTime && d.hostingEndTime && d.hostingEndTime < d.hostingStartTime) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '托管结束日期不能早于开始日期',
        path: ['hostingEndTime'],
      });
    }
    const rawAdv = d.beforePostpone !== undefined ? d.beforePostpone : d.advanceType;
    if (
      rawAdv !== undefined &&
      rawAdv !== 'FIXED' &&
      rawAdv !== 3 &&
      rawAdv !== '3' &&
      d.fixedDay !== undefined &&
      d.fixedDay !== null
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '仅当付款规则为固定交租日(FIXED)时才可设置固定付款日(fixedDay)',
        path: ['fixedDay'],
      });
    }
  });

export const RegisterTenantCohabitantSchema = ContractCohabitantInputSchema.extend({
  idType: IdentityTypeCodeSchema.optional(),
  checkTime: dateStringSchema.optional(),
  moveTime: dateStringSchema.optional(),
});

export const UpdateTenantCohabitantSchema = RegisterTenantCohabitantSchema.extend({
  phone: z.string().max(32).nullable().optional(),
  idNumber: z.string().max(64).nullable().optional(),
  checkTime: dateStringSchema.nullable().optional(),
  moveTime: dateStringSchema.nullable().optional(),
  sourceIndex: z.number().int().min(0).optional(),
  clearPhone: z.boolean().optional(),
  clearIdNumber: z.boolean().optional(),
});

const RegisterTenantBaseSchema = z.object({
  roomId: uuidSchema,
  housingId: uuidSchema,
  businessType: BusinessTypeSchema,
  registrationType: z.enum(['NEW_SIGN', 'RENEWAL', 'SUBLEASE', 'ROOM_EXCHANGE']).default('NEW_SIGN'),
  sourceContractId: uuidSchema.nullable().optional(),
  reservedCustomerId: uuidSchema.nullable().optional(),

  tenantNature: PersonNatureSchema,
  contractType: ContractTypeSchema.default('STANDARD_ELECTRONIC'),
  templateId: uuidSchema.nullable().optional(),
  name: z.string().min(1).max(120),
  phone: z.string().min(6).max(32),
  otherPhone: z.string().max(32).nullable().optional(),
  identityType: IdentityTypeCodeSchema.default('ID_CARD'),
  idCard: z.string().max(64).nullable().optional(),
  idAddress: z.string().max(255).nullable().optional(),
  enterpriseInfo: TenantEnterpriseInfoSchema.nullable().optional(),

  salesmanMemberId: uuidSchema.nullable().optional(),
  helperMemberId: uuidSchema.nullable().optional(),
  housekeeperMemberId: uuidSchema.nullable().optional(),
  channelDicId: z.string().max(64).nullable().optional(),
  useType: z.string().max(32).nullable().optional(),
  refundBank: BankAccountSnapshotSchema.nullable().optional(),

  cohabitants: z.array(RegisterTenantCohabitantSchema).default([]),

  leaseStarttime: dateStringSchema,
  leaseEndtime: dateStringSchema,
  limitYear: z.number().int().min(0).max(50).default(0),
  limitMonth: z.number().int().min(0).max(600).default(0),
  limitDay: z.number().int().min(0).max(365).default(0),
  leasePrice: nonNegativeMoneySchema,
  priceUnit: PriceUnitSchema.default('PER_MONTH'),
  depositMoney: nonNegativeMoneySchema,
  paymentMethod: z.number().int().default(1),
  beforePostpone: AdvanceTimingTypeSchema.default('ADVANCE'),
  advanceDay: z.number().int().min(0).max(365).default(5),
  fixedDay: z.number().int().min(1).max(31).nullable().optional(),
  giveDays: z.number().int().min(0).max(3650).default(0),
  addType: EscalationTypeSchema.default(0),
  escalationValues: z.array(z.number()).optional(),
  irregularPayList: z.array(ContractRentStageInputSchema).optional(),
  irregularIncreaseList: z.array(IrregularIncreaseItemSchema).optional(),

  alignLandlord: z.boolean().default(false),
  otherDeposits: z.array(PayOtherFeeRowSchema).default([]),
  otherFees: z.array(PayOtherFeeRowSchema).default([]),
  otherInfo: z.array(OtherInfoItemSchema).default([]),
  attachmentUrls: z.array(z.string()).default([]),
  tenantNote: z.string().max(1500).nullable().optional(),
  internalRemark: z.string().max(1500).nullable().optional(),
  applyEarnestDeduction: z.boolean().default(true),
  couponAmount: nonNegativeMoneySchema.default('0.00'),
  incomeList: z.array(ContractRentStageInputSchema).optional(),
});

export const RegisterTenantSchema = RegisterTenantBaseSchema.refine(
  (d) => d.leaseEndtime >= d.leaseStarttime,
  { message: '合同结束时间不能早于开始时间', path: ['leaseEndtime'] },
);

export const UpdateTenantSchema = RegisterTenantBaseSchema.partial()
  .extend({
    mode: z.enum(['UPDATE', 'PERFECT']).default('UPDATE'),
    version: z.number().int().min(1),
    cohabitants: z.array(UpdateTenantCohabitantSchema).optional(),
  })
  .refine((d) => !d.leaseStarttime || !d.leaseEndtime || d.leaseEndtime >= d.leaseStarttime, {
    message: '合同结束时间不能早于开始时间',
    path: ['leaseEndtime'],
  })
  .superRefine((d, ctx) => {
    if (Array.isArray(d.cohabitants)) {
      const seen = new Set<number>();
      d.cohabitants.forEach((c, idx) => {
        if (c.sourceIndex !== undefined) {
          if (seen.has(c.sourceIndex)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: '同住人 sourceIndex 不能重复',
              path: ['cohabitants', idx, 'sourceIndex'],
            });
          }
          seen.add(c.sourceIndex);
        }
      });
    }
  });

// F11: 装修报表 (DecorateReport)
export const DecorateStatusSchema = z.enum([
  'DECORATED',
  'NO_DECORATION_PENDING',
  'NO_DECORATION_UNNEEDED',
]);
export const DecorateAuditStatusSchema = z.enum([
  'PENDING_SUBMIT',
  'PENDING_AUDIT',
  'AUDIT_REJECTED',
  'PENDING_RECHECK',
  'RECHECK_REJECTED',
  'APPROVED',
]);

const CreateDecorateReportBaseSchema = z.object({
  storeId: uuidSchema.nullable().optional(),
  housingId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  businessType: BusinessTypeSchema.nullable().optional(),
  houseCode: z.string().max(64).nullable().optional(),
  roomAddress: z.string().min(1).max(255),
  decorateStatus: DecorateStatusSchema.default('NO_DECORATION_PENDING'),
  foremanName: writablePii(z.string().max(80)).nullable().optional(),
  supplierId: uuidSchema.nullable().optional(),
  startDate: dateStringSchema.nullable().optional(),
  endDate: dateStringSchema.nullable().optional(),
  decorateTotalAmount: nonNegativeMoneySchema.default('0.00'),
  planCount: z.number().int().min(0).default(0),
  planItems: z
    .array(
      z.object({
        itemName: z.string().min(1).max(120),
        amount: nonNegativeMoneySchema,
        remark: z.string().max(255).nullable().optional(),
      }),
    )
    .default([]),
  attachmentUrls: z.array(z.string()).default([]),
  remark: z.string().max(500).nullable().optional(),
});

const decorateDateOrderCheck = (d: { startDate?: string | null; endDate?: string | null }) =>
  !d.startDate || !d.endDate || d.endDate >= d.startDate;

export const CreateDecorateReportSchema = CreateDecorateReportBaseSchema.refine(decorateDateOrderCheck, {
  message: '装修结束日期不能早于开始日期',
  path: ['endDate'],
});

export const UpdateDecorateReportSchema = CreateDecorateReportBaseSchema.partial().refine(decorateDateOrderCheck, {
  message: '装修结束日期不能早于开始日期',
  path: ['endDate'],
});

export const AuditDecorateReportSchema = z.object({
  stage: z.enum(['SUBMIT', 'AUDIT', 'RECHECK', 'LEDGER_POST']),
  decision: z.enum(['APPROVE', 'REJECT']),
  comment: z.string().max(500).nullable().optional(),
});

// F11: 供应商 (Supplier & SupplierWorker)
export const CreateSupplierSchema = z.object({
  supplierCode: z.string().min(1).max(48).optional(),
  supplierName: z.string().min(1).max(160),
  supplierType: z.enum(['REPAIR', 'CLEANING', 'DECORATION', 'OTHER']).default('REPAIR'),
  contactName: z.string().min(1).max(80),
  contactPhone: z.string().min(6).max(32),
  address: z.string().max(255).nullable().optional(),
  settlementBankName: z.string().max(120).nullable().optional(),
  settlementAccountName: z.string().max(120).nullable().optional(),
  settlementAccount: z.string().max(64).nullable().optional(),
  isEnabled: z.boolean().default(true),
  remark: z.string().max(500).nullable().optional(),
});

export const UpdateSupplierSchema = CreateSupplierSchema.partial();

export const CreateSupplierWorkerSchema = z.object({
  supplierId: uuidSchema,
  workerName: z.string().min(1).max(80),
  workerPhone: z.string().min(6).max(32),
  skillTags: z.array(z.string().max(64)).default([]),
  isEnabled: z.boolean().default(true),
  remark: z.string().max(300).nullable().optional(),
});

export const UpdateSupplierWorkerSchema = CreateSupplierWorkerSchema.partial();

// F11: 资产管理 (PropertyAsset)
export const CreateAssetSchema = z.object({
  storeId: uuidSchema.nullable().optional(),
  housingId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  roomAddress: z.string().max(255).nullable().optional(),
  assetCode: z.string().min(1).max(48).optional(),
  assetName: z.string().min(1).max(120),
  categoryCode: z.string().min(1).max(64),
  brandModel: z.string().max(120).nullable().optional(),
  sourceType: z.string().max(32).default('NEW_PURCHASE'),
  quantity: z.number().int().min(1).default(1),
  unitPrice: nonNegativeMoneySchema.default('0.00'),
  assetStatus: z.enum(['IN_USE', 'IDLE', 'DAMAGED', 'SCRAPPED']).default('IN_USE'),
  purchaseDate: dateStringSchema.nullable().optional(),
  warrantyUntil: dateStringSchema.nullable().optional(),
  remark: z.string().max(300).nullable().optional(),
});

export const UpdateAssetSchema = CreateAssetSchema.partial();

export const ImportAssetsSchema = z.object({
  items: z.array(CreateAssetSchema).min(1).max(500),
});

// F11: 集中物品工单报表 (GoodsWorkOrder)
export const GoodsOperationTypeSchema = z.enum(['ADD_ITEM', 'REMOVE_ITEM', 'REPLACE_ITEM']);

export const CreateGoodsWorkOrderSchema = z.object({
  storeId: uuidSchema.nullable().optional(),
  housingId: uuidSchema.nullable().optional(),
  roomId: uuidSchema.nullable().optional(),
  targetRoomId: uuidSchema.nullable().optional(),
  roomAddress: z.string().min(1).max(255),
  operationType: GoodsOperationTypeSchema,
  channelSource: z.string().min(1).max(32),
  assetId: uuidSchema.nullable().optional(),
  itemName: z.string().min(1).max(120),
  quantity: z.number().int().min(1).default(1),
  unitPrice: nonNegativeMoneySchema.default('0.00'),
  handlerMemberId: uuidSchema.nullable().optional(),
  handlerName: writablePii(z.string().max(80)).nullable().optional(),
  remark: z.string().max(500).nullable().optional(),
});

export const UpdateGoodsWorkOrderSchema = z.object({
  orderStatus: z.enum(['PENDING', 'COMPLETED', 'CANCELLED']).optional(),
  executedAt: z.string().datetime().nullable().optional(),
  remark: z.string().max(500).nullable().optional(),
});



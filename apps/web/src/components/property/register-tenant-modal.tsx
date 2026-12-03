'use client';

import { isContactDisplayPlaceholder, PriceUnitSchema } from '@mengine/contracts';
import type { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import React, { useEffect, useMemo, useState } from 'react';
import { QftFormDialog } from '@/components/qft/qft-form-dialog';
import { QftFrozenRegisterDialog } from '@/components/qft/qft-frozen-register-dialog';
import { RegisterFormBasicReadonly, useRegisterFormUnsaved } from '@/components/qft/register-form-qft';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Plus,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import {
  BANK_LIST_OPTIONS,
  calculateEndDateByTerm,
  CONTRACT_NATURE_SHORT_LABELS,
  COST_METHOD_OPTIONS,
  deriveTermFromDates,
  ESCALATION_TYPE_LABELS,
  extractDictOptions,
  flattenOrgTree,
  parseChineseIdCard,
  PAY_DAY_TYPE_LABELS,
  PAYMENT_PERIOD_CODE_LABELS,
  PAYMENT_PERIOD_OPTIONS,
  PRICE_UNIT_LABELS,
  USE_TYPE_OPTIONS,
  type DictionaryTreeCategory,
  type OrgTreeNode,
} from '@/components/property/property-labels';
import { SearchableMemberSelect, type SearchableOption } from '@/components/property/searchable-member-select';
import { useSessionRequest } from '@/lib/use-session-request';
import { normalizeMoneyInput } from '@/lib/format';

export interface CrmTenantPrefill {
  reserveCustomerId?: string;
  prefillName?: string;
  prefillPhone?: string;
  channelDicId?: string;
  salesmanMemberId?: string;
}

export interface RegisterTenantModalProps {
  open: boolean;
  mode: 'create' | 'edit' | 'perfect';
  roomId?: string | null;
  contractId?: string | null;
  crmPrefill?: CrmTenantPrefill | null;
  onClose: () => void;
  onUnfreezeSuccess?: () => void;
  onSuccess: (message: string) => void;
}

interface SignPrecheckResp {
  roomId: string;
  housingId: string;
  businessType: 'WHOLE' | 'JOINT' | 'CENTRALIZED';
  houseCode: string;
  roomNumber: string;
  huxing: string | null;
  insideAreaSqm: string | null;
  totalAreaSqm: string | null;
  storeName: string | null;
  recordedAt: string | null;
  communityName: string;
  doorNumber: string | null;
  leaseState: 'VACANT' | 'RESERVED' | 'LEASED' | 'EXPIRED';
  isFrozen: boolean;
  canSign: boolean;
  blockers: Array<{ code: string; message: string }>;
  warnings: string[];
  landlordEndTime: string | null;
  propertyVerify: {
    required: boolean;
    verified: boolean;
    verifyNo: string | null;
    verifyStatus: string;
  };
  availableDeposits: Array<{
    id: string;
    billCode: string;
    customerName: string;
    amount: string;
    paidAmount: string;
    /** 服务端按「定金应收 − 已用额」算出的剩余可退额，预检与创建合同共用同一口径。 */
    refundableAmount: string;
    billStatus: string;
    helperMemberId: string | null;
  }>;
  pricingAmount: string;
}

interface VacantRoomOption {
  id: string;
  housingId: string;
  businessType: 'WHOLE' | 'JOINT' | 'CENTRALIZED';
  houseCode: string;
  roomNumber: string;
  communityName?: string;
  doorNumber?: string;
  pricingAmount: string;
  isFrozen: boolean;
  leaseState: string;
}

interface ContractTemplateOption {
  id: string;
  templateName: string;
}

interface TenantBillPreviewStage {
  payCount: number;
  startDate: string;
  endDate: string;
  dueDate: string;
  freeRentDays?: number;
  grossRentAmount: string;
  netRentAmount: string;
  depositAmount: string;
  earnestDeducted: string;
  couponDeducted: string;
  otherFeesAmount: string;
  stageTotalAmount: string;
}

interface TenantBillPreviewResp {
  totalStages: number;
  depositBill?: {
    name: '缴纳押金';
    startDate: string;
    endDate: string;
    dueDate: string;
    amount: string;
  } | null;
  totalAmount: string;
  totalRentAmount: string;
  depositAmount: string;
  otherDepositsTotal?: string;
  otherFeesTotal?: string;
  earnestDeduction: string;
  couponDeduction: string;
  stages: TenantBillPreviewStage[];
}

interface ContractDetailResp {
  id: string;
  housingId?: string;
  roomId?: string | null;
  businessType: 'WHOLE' | 'JOINT' | 'CENTRALIZED';
  contractType: string;
  contractNature?: string | null;
  tenantNature?: 'PERSONAL' | 'ENTERPRISE';
  counterpartyNameSnapshot: string;
  counterpartyPhoneMasked: string;
  otherPhoneMasked?: string | null;
  idAddress?: string | null;
  contractStart: string;
  contractEnd: string;
  rentPrice: string | null;
  priceUnit: string | null;
  depositMoney: string | null;
  paymentMethodCode: string | null;
  salesmanMemberId?: string | null;
  helperMemberId?: string | null;
  helperName?: string | null;
  housekeeperMemberId?: string | null;
  channelDicId?: string | null;
  useType?: string | null;
  internalRemark?: string | null;
  giveDays?: number | string;
  freeRentDays?: number | string;
  paymentTiming?: { advanceType: 'ADVANCE' | 'POSTPONE' | 'FIXED'; advanceDays: number; fixedDay: number | null } | null;
  legacyAnnualEscalationPct?: number | typeof REDACTED_MONEY | null;
  escalationType?: number | null;
  escalationValues?: number[];
  irregularIncreaseList?: Array<{ startDate: string; endDate: string; amount: string | number }>;
  irregularPaymentStages?: Array<{
    payCount: number;
    startDate: string;
    endDate: string;
    dueDate: string;
    stageAmount: string;
  }> | null;
  cohabitants?: Array<{
    name: string;
    phone?: string | null;
    phoneMasked?: string | null;
    idType?: string | null;
    idNumber?: string | null;
    idNumberMasked?: string | null;
    checkTime?: string | null;
    moveTime?: string | null;
  }>;
  enterpriseInfo?: {
    companyName?: string | null;
    businessLicenseNo?: string | null;
    legalPersonName?: string | null;
    operatorName?: string | null;
  } | null;
  refundBank?: {
    transferAccounts?: string | null;
    accountNumberMasked?: string | null;
    transferBank?: string | null;
  } | null;
  otherDeposits?: Array<{ costName: string; costMethod: number; costMoney: string; remark?: string }>;
  otherFees?: Array<{ costName: string; costMethod: number; costMoney: string; remark?: string }>;
  otherInfo?: Array<{ dicName: string; infoValue: string }> | null;
  attachmentUrls?: string[];
  contractExtrasJson?: Record<string, unknown>;
  _fieldPermissions?: Record<string, boolean>;
  _coreRestrictedFields?: Record<string, boolean>;
  version: number;
}

interface CohabitantDraft {
  sourceIndex?: number;
  name: string;
  phone: string;
  phoneMasked?: string | null;
  clearPhone?: boolean;
  idType: string;
  idNumber: string;
  idNumberMasked?: string | null;
  clearIdNumber?: boolean;
  checkTime: string;
  moveTime: string;
}

interface InitialTenantEditSnapshot {
  detail: ContractDetailResp;
  name: string;
  idAddress: string;
  salesmanMemberId: string;
  helperMemberId: string;
  housekeeperMemberId: string;
  channelDicId: string;
  useType: string;
  leaseStarttime: string;
  leaseEndtime: string;
  leasePrice: string;
  priceUnit: keyof typeof PRICE_UNIT_LABELS | '';
  depositMoney: string;
  refundAccounts: string;
  refundBank: string;
  tenantNote: string;
  internalRemark: string;
  attachmentUrlsText: string;
}

function isValidCalendarDate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/**
 * 登记租客证件类型选项：顺序与用词按规格 3.5 原文（「居住」不是「居留」）。
 * value 必须与 `IdentityTypeCodeSchema` 的枚举成员逐项一致，租客本人与同住人共用。
 */
const TENANT_CERT_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'ID_CARD', label: '身份证' },
  { value: 'HK_MACAU_PASS', label: '港澳通行证' },
  { value: 'TAIWAN_PASS', label: '台胞证' },
  { value: 'PASSPORT', label: '护照' },
  { value: 'SOCIAL_SECURITY', label: '社会保障卡' },
  { value: 'HOUSEHOLD_REG', label: '户口簿' },
  { value: 'TEMP_ID_CARD', label: '临时居民身份证' },
  { value: 'FOREIGN_PERM_RES', label: '外国人永久居住证' },
  { value: 'BUSINESS_LICENSE', label: '营业执照' },
];

/** 租客付费信息设置（勾选显示）选项，顺序按规格 3.5 原文。 */
const TENANT_OTHER_FEE_OPTIONS = ['物管费', '服务费', '预存费', '中介费', '宽带费'] as const;

/** 租客其他信息设置（勾选显示）选项，顺序按规格 3.5 原文。 */
const TENANT_OTHER_INFO_OPTIONS = [
  '总水表底数',
  '总电表底数',
  '总气表底数',
  '总热水表底数',
  '分水表底数',
  '分电表底数',
  '入住人数',
  '性别',
  '年龄',
  '租客邮箱',
  '职业',
  'QQ/微信',
  '公司地址',
  '租客学历',
  '户籍地',
  '所在单位',
  '联系地址',
  '紧急联系人',
  '紧急联系电话',
  '首期支付金额',
] as const;

export function RegisterTenantModal({
  open,
  mode,
  roomId: propRoomId,
  contractId,
  crmPrefill,
  onClose,
  onUnfreezeSuccess,
  onSuccess,
}: RegisterTenantModalProps) {
  const apiRequest = useSessionRequest();
  const queryClient = useQueryClient();
  const isEdit = mode === 'edit';
  const isPerfect = mode === 'perfect';
  const isEditOrPerfect = isEdit || isPerfect;

  const today = new Date().toISOString().slice(0, 10);
  const defaultEnd = calculateEndDateByTerm(today, 1, 0, 0);

  const [selectedRoomId, setSelectedRoomId] = useState<string>(propRoomId || '');
  const [billPreviewOpen, setBillPreviewOpen] = useState(false);
  const [billPreview, setBillPreview] = useState<TenantBillPreviewResp | null>(null);
  const [unfreezing, setUnfreezing] = useState(false);
  const [freezePromptDismissed, setFreezePromptDismissed] = useState(false);
  const formUnsaved = useRegisterFormUnsaved(open, mode === 'create');

  // Tenant identity & contract
  const [tenantNature, setTenantNature] = useState<'PERSONAL' | 'ENTERPRISE'>('PERSONAL');
  const [contractType, setContractType] = useState<'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE'>('STANDARD_ELECTRONIC');
  const [templateId, setTemplateId] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [otherPhone, setOtherPhone] = useState('');
  const [identityType, setIdentityType] = useState('ID_CARD');
  const [idCard, setIdCard] = useState('');
  const [idAddress, setIdAddress] = useState('');
  const [attachmentUrlsText, setAttachmentUrlsText] = useState('');

  const [enterpriseInfo, setEnterpriseInfo] = useState({
    companyName: '',
    businessLicenseNo: '',
    legalPersonName: '',
    legalPersonIdType: 'ID_CARD',
    legalPersonIdCard: '',
    operatorName: '',
    operatorIdType: 'ID_CARD',
    operatorIdCard: '',
  });

  // Cohabitants sub-modal
  const [cohabitantModalOpen, setCohabitantModalOpen] = useState(false);
  const [cohabitants, setCohabitants] = useState<CohabitantDraft[]>([]);

  // Staff & Channel & UseType & RefundBank
  const [salesmanMemberId, setSalesmanMemberId] = useState('');
  const [helperMemberId, setHelperMemberId] = useState('');
  const [housekeeperMemberId, setHousekeeperMemberId] = useState('');
  const [channelDicId, setChannelDicId] = useState('');
  const [useType, setUseType] = useState('居住');
  const [refundBank, setRefundBank] = useState({
    transferAccounts: '',
    accountNumber: '',
    transferBank: '中国工商银行',
  });
  const [refundNameTouched, setRefundNameTouched] = useState(false);

  // Lease terms & pricing
  const [leaseStarttime, setLeaseStarttime] = useState(today);
  const [leaseEndtime, setLeaseEndtime] = useState(defaultEnd);
  const [limitYear, setLimitYear] = useState(1);
  const [limitMonth, setLimitMonth] = useState(0);
  const [limitDay, setLimitDay] = useState(0);
  const [alignLandlord, setAlignLandlord] = useState(false);
  const [leasePrice, setLeasePrice] = useState('2800.00');
  const [priceUnit, setPriceUnit] = useState<'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY'>('PER_MONTH');
  const [editPriceUnit, setEditPriceUnit] = useState<InitialTenantEditSnapshot['priceUnit']>('');
  const [depositMoney, setDepositMoney] = useState('2800.00');
  const [paymentMethod, setPaymentMethod] = useState(1);
  const [useCustomIrregularPay, setUseCustomIrregularPay] = useState(false);
  const [irregularPayList, setIrregularPayList] = useState<
    Array<{ payCount: number; startDate: string; endDate: string; dueDate: string; stageAmount: string }>
  >([]);
  const [beforePostpone, setBeforePostpone] = useState<'ADVANCE' | 'POSTPONE' | 'FIXED'>('ADVANCE');
  const [advanceDay, setAdvanceDay] = useState(15);
  const [fixedDay, setFixedDay] = useState(1);
  const [giveDays, setGiveDays] = useState(0);

  // Escalation
  const [addType, setAddType] = useState<0 | 1 | 2 | 3>(0);
  const [escalationValues, setEscalationValues] = useState<number[]>([0]);
  const [irregularIncreaseList, setIrregularIncreaseList] = useState<
    Array<{ startDate: string; endDate: string; amount: string }>
  >([]);

  // Other deposits / fees / info / remarks
  const [otherDeposits, setOtherDeposits] = useState<
    Array<{ costName: string; costMethod: number; costMoney: string; remark: string }>
  >([]);
  const [otherFees, setOtherFees] = useState<
    Array<{ costName: string; costMethod: number; costMoney: string; remark: string }>
  >([]);
  const [otherInfo, setOtherInfo] = useState<Array<{ dicName: string; infoValue: string }>>([]);
  const [otherFeeChooserOpen, setOtherFeeChooserOpen] = useState(false);
  const [otherInfoChooserOpen, setOtherInfoChooserOpen] = useState(false);
  const [otherFeeDraft, setOtherFeeDraft] = useState<string[]>([]);
  const [otherInfoDraft, setOtherInfoDraft] = useState<string[]>([]);
  const [tenantNote, setTenantNote] = useState('');
  const [internalRemark, setInternalRemark] = useState('');
  const [couponAmount, setCouponAmount] = useState('0.00');
  const [applyEarnestDeduction, setApplyEarnestDeduction] = useState(true);

  // Edit / Perfect state
  const [contractVersion, setContractVersion] = useState(1);
  const [editHousingId, setEditHousingId] = useState('');
  const [editBusinessType, setEditBusinessType] = useState<'WHOLE' | 'JOINT' | 'CENTRALIZED'>('JOINT');
  const [maskedPhoneHint, setMaskedPhoneHint] = useState<string | null>(null);
  const [maskedOtherPhoneHint, setMaskedOtherPhoneHint] = useState<string | null>(null);
  const [maskedBankHint, setMaskedBankHint] = useState<string | null>(null);
  const [cohabitantsDirty, setCohabitantsDirty] = useState(false);
  const [useTypeDirty, setUseTypeDirty] = useState(false);
  const [otherInfoDirty, setOtherInfoDirty] = useState(false);
  const [refundBankDirty, setRefundBankDirty] = useState(false);
  const [enterpriseDirty, setEnterpriseDirty] = useState(false);
  const [initialTenantSnap, setInitialTenantSnap] = useState<InitialTenantEditSnapshot | null>(null);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { data: orgTree } = useQuery({
    queryKey: ['org-tree'],
    enabled: open,
    queryFn: async () => (await apiRequest<OrgTreeNode[]>('/api/v1/org/tree')).data,
  });

  const { data: dictTree } = useQuery({
    queryKey: ['dictionaries-tree'],
    enabled: open,
    queryFn: async () => (await apiRequest<DictionaryTreeCategory[]>('/api/v1/dictionaries/tree')).data,
  });

  const { data: templates } = useQuery({
    queryKey: ['contract-templates-tenant'],
    enabled: open,
    queryFn: async () =>
      (await apiRequest<ContractTemplateOption[]>('/api/v1/contract-templates?rentType=TENANT_RECEIVABLE')).data,
  });

  // Available rooms if propRoomId not provided in create mode
  const { data: selectableRooms } = useQuery({
    queryKey: ['tenant-modal-selectable-rooms'],
    enabled: open && mode === 'create' && !propRoomId,
    queryFn: async () => (await apiRequest<VacantRoomOption[]>('/api/v1/rooms?pageSize=100')).data,
  });

  const activeRoomId = propRoomId || selectedRoomId;

  const { data: precheck, refetch: refetchPrecheck } = useQuery({
    queryKey: ['room-sign-precheck', activeRoomId],
    enabled: open && mode === 'create' && Boolean(activeRoomId),
    queryFn: async () => (await apiRequest<SignPrecheckResp>(`/api/v1/rooms/${activeRoomId}/sign-precheck`)).data,
  });
  const deductibleDeposit = precheck?.availableDeposits?.find((bill) => Number(bill.refundableAmount) > 0);
  const displayedDeposit = deductibleDeposit ?? precheck?.availableDeposits?.[0];

  const effectiveBizType: 'WHOLE' | 'JOINT' | 'CENTRALIZED' =
    precheck?.businessType || editBusinessType || 'JOINT';

  const { data: defaultSets } = useQuery({
    queryKey: ['leasing-default-sets', effectiveBizType],
    enabled: open && mode === 'create',
    queryFn: async () =>
      (await apiRequest<Record<string, unknown>>(`/api/v1/leasing/sets/default/${effectiveBizType}`)).data,
  });

  const { data: contractDetail, isError: contractDetailFailed } = useQuery({
    queryKey: ['tenant-edit-contract-detail', contractId],
    enabled: open && isEditOrPerfect && Boolean(contractId),
    queryFn: async () => (await apiRequest<ContractDetailResp>(`/api/v1/contracts/${contractId}`)).data,
  });
  const contractReady = !isEditOrPerfect || Boolean(
    initialTenantSnap && initialTenantSnap.detail === contractDetail && contractDetail.id === contractId,
  );

  // 修改／完善只读取详情中已裁剪的计费条款，保存时不提交这些条款。
  const displayedPaymentCode = isEditOrPerfect ? contractDetail?.paymentMethodCode?.trim() ?? '' : String(paymentMethod);
  const displayedIrregularPay = isEditOrPerfect ? displayedPaymentCode === '-1' : useCustomIrregularPay;
  const displayedRentStages = isEditOrPerfect ? contractDetail?.irregularPaymentStages : irregularPayList;
  const paymentTiming = contractDetail?.paymentTiming;
  const displayedAdvanceType = isEditOrPerfect ? paymentTiming?.advanceType : beforePostpone;
  const displayedGiveDays = isEditOrPerfect ? contractDetail?.freeRentDays ?? contractDetail?.giveDays ?? '' : giveDays;
  const displayedEscalationType = isEditOrPerfect ? contractDetail?.escalationType ?? undefined : addType;
  const legacyEscalationPct = isEditOrPerfect ? contractDetail?.legacyAnnualEscalationPct : undefined;
  const displayedEscalationValues = isEditOrPerfect ? contractDetail?.escalationValues ?? [] : escalationValues;
  const displayedIncreaseList = isEditOrPerfect ? contractDetail?.irregularIncreaseList ?? [] : irregularIncreaseList;
  const displayedDeposits = isEditOrPerfect ? contractDetail?.otherDeposits ?? [] : otherDeposits;
  const displayedFees = isEditOrPerfect ? contractDetail?.otherFees ?? [] : otherFees;

  const { members } = useMemo(() => flattenOrgTree(orgTree), [orgTree]);
  const memberOptions: SearchableOption[] = useMemo(
    () =>
      members.map((m) => ({
        value: m.id,
        label: m.displayName,
        subLabel: `${m.storeName}${m.roleName ? ` · ${m.roleName}` : ''}`,
        keywords: `${m.displayName} ${m.storeName} ${m.roleName}`,
      })),
    [members],
  );

  const channelOptions = useMemo(() => extractDictOptions(dictTree, 'source_of_channel'), [dictTree]);
  const otherDepositDict = useMemo(() => extractDictOptions(dictTree, 'tenants_other_deposit'), [dictTree]);

  // Reset form on open
  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setBillPreviewOpen(false);
    setBillPreview(null);
    setFreezePromptDismissed(false);

    if (mode === 'create') {
      setSelectedRoomId(propRoomId || '');
      setTenantNature('PERSONAL');
      setContractType('STANDARD_ELECTRONIC');
      setTemplateId('');
      setName(crmPrefill?.prefillName || '');
      setPhone(crmPrefill?.prefillPhone || '');
      setOtherPhone('');
      setIdentityType('ID_CARD');
      setIdCard('');
      setIdAddress('');
      setAttachmentUrlsText('');
      setCohabitants([]);
      setSalesmanMemberId(crmPrefill?.salesmanMemberId || '');
      setHelperMemberId('');
      setHousekeeperMemberId('');
      setChannelDicId(crmPrefill?.channelDicId || '');
      setUseType('居住');
      setRefundBank({
        transferAccounts: crmPrefill?.prefillName || '',
        accountNumber: '',
        transferBank: '中国工商银行',
      });
      setRefundNameTouched(false);
      setLeaseStarttime(today);
      setLeaseEndtime(calculateEndDateByTerm(today, 1, 0, 0));
      setLimitYear(1);
      setLimitMonth(0);
      setLimitDay(0);
      setAlignLandlord(false);
      setPaymentMethod(1);
      setUseCustomIrregularPay(false);
      setIrregularPayList([]);
      setGiveDays(0);
      setBeforePostpone('ADVANCE');
      setAdvanceDay(15);
      setFixedDay(1);
      setAddType(0);
      setOtherDeposits([]);
      setOtherFees([]);
      setOtherInfo([]);
      setOtherFeeDraft([]);
      setOtherInfoDraft([]);
      setOtherFeeChooserOpen(false);
      setOtherInfoChooserOpen(false);
      setTenantNote('');
      setInternalRemark('');
      setCouponAmount('0.00');
      setApplyEarnestDeduction(true);
      setMaskedPhoneHint(null);
      setMaskedOtherPhoneHint(null);
      setMaskedBankHint(null);
      setCohabitantsDirty(false);
      setUseTypeDirty(false);
      setOtherInfoDirty(false);
      setRefundBankDirty(false);
      setEnterpriseDirty(false);
      setInitialTenantSnap(null);
    }
    // Reset when the dialog target changes. `today` is only the initial date seed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, propRoomId, crmPrefill]);

  // Apply room pricing & default sets in create mode
  useEffect(() => {
    if (!open || mode !== 'create') return;
    if (precheck?.pricingAmount) {
      setLeasePrice(precheck.pricingAmount);
      setDepositMoney(precheck.pricingAmount);
    }
    if (precheck?.availableDeposits?.[0]?.helperMemberId && !helperMemberId) {
      setHelperMemberId(precheck.availableDeposits[0].helperMemberId);
    }
    // Seed helper from the precheck once. Including `helperMemberId` would
    // re-apply the server default over a value the user already chose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, precheck]);

  useEffect(() => {
    if (!open || mode !== 'create' || !defaultSets) return;
    if (typeof defaultSets.tenantsAdvanceDays === 'number') setAdvanceDay(defaultSets.tenantsAdvanceDays);
    if (typeof defaultSets.advanceDay === 'number') setAdvanceDay(defaultSets.advanceDay);
    if (defaultSets.alignLandlordExpireDate) setAlignLandlord(Boolean(defaultSets.alignLandlordExpireDate));
  }, [open, mode, defaultSets]);

  // Populate edit / perfect mode from contractDetail
  useEffect(() => {
    if (!isEditOrPerfect) return;
    if (!open) {
      setInitialTenantSnap(null);
      return;
    }
    if (!contractDetail) return;
    setSelectedRoomId(contractDetail.roomId || '');
    setEditHousingId(contractDetail.housingId || '');
    setEditBusinessType(contractDetail.businessType);
    setTenantNature(contractDetail.tenantNature || 'PERSONAL');
    setContractType(contractDetail.contractType === 'PAPER_ARCHIVE' ? 'PAPER_ARCHIVE' : 'STANDARD_ELECTRONIC');
    const initName = contractDetail.counterpartyNameSnapshot || '';
    setName(initName);
    setPhone('');
    setMaskedPhoneHint(contractDetail.counterpartyPhoneMasked || null);
    setOtherPhone('');
    setMaskedOtherPhoneHint(contractDetail.otherPhoneMasked || null);
    const initIdAddr = contractDetail.idAddress || '';
    setIdAddress(initIdAddr);
    const initSalesman = contractDetail.salesmanMemberId || '';
    const initHelper = contractDetail.helperMemberId || '';
    const initHousekeeper = contractDetail.housekeeperMemberId || '';
    const initChannel = contractDetail.channelDicId || '';
    const initUseType = contractDetail.useType ?? '';
    const initInternalRemark = contractDetail.internalRemark || '';
    const extrasRemark =
      typeof contractDetail.contractExtrasJson?.remark === 'string' ? contractDetail.contractExtrasJson.remark : '';
    setSalesmanMemberId(initSalesman);
    setHelperMemberId(initHelper);
    setHousekeeperMemberId(initHousekeeper);
    setChannelDicId(initChannel);
    setUseType(initUseType);
    setInternalRemark(initInternalRemark);
    setTenantNote(extrasRemark);
    const startRestricted =
      contractDetail._fieldPermissions?.viewLeaseStarttime === false ||
      contractDetail._coreRestrictedFields?.startDate === true ||
      !contractDetail.contractStart ||
      contractDetail.contractStart.includes('*');
    const endRestricted =
      contractDetail._fieldPermissions?.viewLeaseEndtime === false ||
      contractDetail._coreRestrictedFields?.endDate === true ||
      !contractDetail.contractEnd ||
      contractDetail.contractEnd.includes('*');
    const initStart = startRestricted ? '' : contractDetail.contractStart;
    const initEnd = endRestricted ? '' : contractDetail.contractEnd;
    setLeaseStarttime(initStart);
    setLeaseEndtime(initEnd);
    if (!startRestricted && !endRestricted) {
      const derived = deriveTermFromDates(initStart, initEnd);
      setLimitYear(derived.years);
      setLimitMonth(derived.months);
      setLimitDay(derived.days);
    } else {
      setLimitYear(0);
      setLimitMonth(0);
      setLimitDay(0);
    }
    const initRent =
      contractDetail.rentPrice && !String(contractDetail.rentPrice).includes('*') ? contractDetail.rentPrice : '';
    const initDeposit =
      contractDetail.depositMoney && !String(contractDetail.depositMoney).includes('*')
        ? contractDetail.depositMoney
        : '';
    setLeasePrice(initRent);
    setDepositMoney(initDeposit);
    const initPriceUnit = PriceUnitSchema.safeParse(contractDetail.priceUnit).data ?? '';
    setEditPriceUnit(initPriceUnit);
    setCohabitants(
      (contractDetail.cohabitants || []).map((c, idx) => ({
        sourceIndex: idx,
        name: c.name || '',
        phone: '',
        phoneMasked: c.phoneMasked || null,
        clearPhone: false,
        idType: c.idType || 'ID_CARD',
        idNumber: '',
        idNumberMasked: c.idNumberMasked || null,
        clearIdNumber: false,
        checkTime: c.checkTime || '',
        moveTime: c.moveTime || '',
      })),
    );
    const initOtherInfo = Array.isArray(contractDetail.otherInfo)
      ? contractDetail.otherInfo
          .filter((item) => item && typeof item.dicName === 'string')
          .map((item) => ({
            dicName: String(item.dicName || ''),
            infoValue: String(item.infoValue ?? ''),
          }))
      : [];
    setOtherInfo(initOtherInfo);
    setOtherInfoDraft(initOtherInfo.map((item) => item.dicName).filter((name) => name.trim().length > 0));
    setCohabitantsDirty(false);
    setUseTypeDirty(false);
    setOtherInfoDirty(false);
    setRefundBankDirty(false);
    setEnterpriseDirty(false);
    if (contractDetail.enterpriseInfo) {
      setEnterpriseInfo((p) => ({
        ...p,
        companyName: contractDetail.enterpriseInfo?.companyName || '',
        businessLicenseNo: contractDetail.enterpriseInfo?.businessLicenseNo || '',
        legalPersonName: contractDetail.enterpriseInfo?.legalPersonName || '',
        operatorName: contractDetail.enterpriseInfo?.operatorName || '',
      }));
    }
    const initRefundAccounts = contractDetail.refundBank?.transferAccounts || '';
    const initRefundBankName = contractDetail.refundBank?.transferBank || '';
    if (contractDetail.refundBank) {
      setRefundBank({
        transferAccounts: initRefundAccounts,
        accountNumber: '',
        transferBank: initRefundBankName,
      });
      setMaskedBankHint(contractDetail.refundBank.accountNumberMasked || null);
    } else {
      setRefundBank({ transferAccounts: '', accountNumber: '', transferBank: '' });
      setMaskedBankHint(null);
    }
    const initAttachmentsText = (contractDetail.attachmentUrls || []).join('\n');
    setAttachmentUrlsText(initAttachmentsText);
    setContractVersion(contractDetail.version);
    setInitialTenantSnap({
      detail: contractDetail,
      name: initName,
      idAddress: initIdAddr,
      salesmanMemberId: initSalesman,
      helperMemberId: initHelper,
      housekeeperMemberId: initHousekeeper,
      channelDicId: initChannel,
      useType: initUseType,
      leaseStarttime: initStart,
      leaseEndtime: initEnd,
      leasePrice: initRent,
      priceUnit: initPriceUnit,
      depositMoney: initDeposit,
      refundAccounts: initRefundAccounts,
      refundBank: initRefundBankName,
      tenantNote: extrasRemark,
      internalRemark: initInternalRemark,
      attachmentUrlsText: initAttachmentsText,
    });
  }, [open, isEditOrPerfect, contractDetail]);

  // Escape handling
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (cohabitantModalOpen) {
        e.stopPropagation();
        setCohabitantModalOpen(false);
        return;
      }
      // 修改模式的原生 dialog cancel 走与右上关闭按钮相同的确认逻辑。
      if (!isEdit && !loading) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, cohabitantModalOpen, isEdit, loading, onClose]);

  // Refund bank payee name auto-follows tenant name until manually changed
  useEffect(() => {
    if (mode === 'create' && !refundNameTouched) {
      const targetName = tenantNature === 'ENTERPRISE' ? enterpriseInfo.companyName : name;
      setRefundBank((p) => ({ ...p, transferAccounts: targetName }));
    }
  }, [mode, refundNameTouched, name, enterpriseInfo.companyName, tenantNature]);

  // Align to landlord contract end date if toggle enabled
  useEffect(() => {
    if (
      alignLandlord &&
      precheck?.landlordEndTime &&
      leaseStarttime &&
      precheck.landlordEndTime >= leaseStarttime &&
      leaseEndtime !== precheck.landlordEndTime
    ) {
      setLeaseEndtime(precheck.landlordEndTime);
      const d = deriveTermFromDates(leaseStarttime, precheck.landlordEndTime);
      setLimitYear(d.years);
      setLimitMonth(d.months);
      setLimitDay(d.days);
    }
  }, [alignLandlord, precheck?.landlordEndTime, leaseEndtime, leaseStarttime]);

  const effectiveYears = Math.max(1, limitYear + (limitMonth > 0 || limitDay > 0 ? 1 : 0));
  useEffect(() => {
    setEscalationValues((prev) => {
      if (prev.length === effectiveYears) return prev;
      return Array.from({ length: effectiveYears }, (_, i) => prev[i] ?? 0);
    });
  }, [effectiveYears]);

  // Parse ID card & age limit notice
  const idCardParsed = useMemo(() => {
    if (identityType !== 'ID_CARD' || !idCard.trim()) return null;
    const refDate = leaseStarttime && !leaseStarttime.includes('*') ? leaseStarttime : undefined;
    return parseChineseIdCard(idCard, refDate);
  }, [identityType, idCard, leaseStarttime]);

  const ageWarning = useMemo(() => {
    const ageLimitConfig = (defaultSets?.tenantAgeLimit || {}) as {
      tenantAgeLimitStatus?: boolean;
      minAge?: number;
      maxAge?: number;
    };
    if (!idCardParsed?.valid || idCardParsed.age === null) return null;
    if (!ageLimitConfig.tenantAgeLimitStatus) return null;
    const min = ageLimitConfig.minAge ?? 18;
    const max = ageLimitConfig.maxAge ?? 65;
    if (idCardParsed.age < min || idCardParsed.age > max) {
      return `当前租客年龄 ${idCardParsed.age} 岁，超出门店年龄限制 (${min}~${max}岁)`;
    }
    return null;
  }, [idCardParsed, defaultSets?.tenantAgeLimit]);

  if (!open) return null;

  const isRoomFrozenBlocker = Boolean(
    mode === 'create' && !freezePromptDismissed && precheck?.blockers.some((b) => b.code === 'ROOM_FROZEN'),
  );
  const otherBlockers = (precheck?.blockers || []).filter((b) => b.code !== 'ROOM_FROZEN');

  const applyTermPreset = (yrs: number, mos: number, dys: number) => {
    const nextEnd = calculateEndDateByTerm(leaseStarttime, yrs, mos, dys);
    if (alignLandlord && precheck?.landlordEndTime && nextEnd !== precheck.landlordEndTime) {
      setAlignLandlord(false);
    }
    setLimitYear(yrs);
    setLimitMonth(mos);
    setLimitDay(dys);
    setLeaseEndtime(nextEnd);
  };

  const handleStartChange = (nextStart: string) => {
    setLeaseStarttime(nextStart);
    if (
      alignLandlord &&
      precheck?.landlordEndTime &&
      nextStart &&
      precheck.landlordEndTime >= nextStart
    ) {
      setLeaseEndtime(precheck.landlordEndTime);
      const d = deriveTermFromDates(nextStart, precheck.landlordEndTime);
      setLimitYear(d.years);
      setLimitMonth(d.months);
      setLimitDay(d.days);
      return;
    }
    const nextEnd = calculateEndDateByTerm(nextStart, limitYear, limitMonth, limitDay);
    setLeaseEndtime(nextEnd);
  };

  const handleEndChange = (nextEnd: string) => {
    if (alignLandlord && precheck?.landlordEndTime && nextEnd !== precheck.landlordEndTime) {
      setAlignLandlord(false);
    }
    setLeaseEndtime(nextEnd);
    const derived = deriveTermFromDates(leaseStarttime, nextEnd);
    setLimitYear(derived.years);
    setLimitMonth(derived.months);
    setLimitDay(derived.days);
  };

  const handleUnfreezeRoom = async () => {
    if (!activeRoomId) return;
    setUnfreezing(true);
    setErrorMsg(null);
    try {
      const roomRes = await apiRequest<{ version: number }>(`/api/v1/rooms/${activeRoomId}`);
      await apiRequest(`/api/v1/rooms/${activeRoomId}/operational-flags`, {
        method: 'POST',
        body: { isFrozen: false, version: roomRes.data.version },
      });
      await Promise.all([
        refetchPrecheck(),
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['room-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['room-profile'] }),
      ]);
      onUnfreezeSuccess?.();
    } catch (e) {
      setErrorMsg((e as Error).message || '解冻房间失败');
    } finally {
      setUnfreezing(false);
    }
  };

  const isNameRestricted = Boolean(
    isEditOrPerfect &&
      contractDetail &&
      (contractDetail._fieldPermissions?.viewTenantsName === false ||
        contractDetail.counterpartyNameSnapshot?.includes('*') ||
        contractDetail.enterpriseInfo?.companyName?.includes('*')),
  );
  const isHelperRestricted = isPerfect && (
    contractDetail?._fieldPermissions?.viewTenantsHelperName === false ||
    isContactDisplayPlaceholder(contractDetail?.helperName)
  );
  const shouldSubmitHelper = !isHelperRestricted && helperMemberId !== (initialTenantSnap?.helperMemberId ?? '');
  const isPhoneRestricted = Boolean(
    isEditOrPerfect && contractDetail && contractDetail._fieldPermissions?.viewTenantsPhone === false,
  );
  const isIdCardRestricted = Boolean(
    isEditOrPerfect && contractDetail && contractDetail._fieldPermissions?.viewIdCard === false,
  );
  const isRefundAccountRestricted = Boolean(
    isEditOrPerfect &&
      contractDetail &&
      (contractDetail._fieldPermissions?.viewTransferAccounts === false ||
        contractDetail.refundBank?.transferAccounts?.includes('*')),
  );
  const isRefundBankRestricted = Boolean(
    isEditOrPerfect && contractDetail && contractDetail._fieldPermissions?.viewTransferBank === false,
  );
  const isRefundCardRestricted = Boolean(
    isEditOrPerfect && contractDetail && contractDetail._fieldPermissions?.viewAccountNumber === false,
  );
  const isPriceRestricted = Boolean(
    isEditOrPerfect &&
      contractDetail &&
      (contractDetail._fieldPermissions?.viewLeasePrice === false ||
        contractDetail.rentPrice === null ||
        String(contractDetail.rentPrice).includes('*')),
  );
  const isDepositRestricted = Boolean(
    isEditOrPerfect &&
      contractDetail &&
      (contractDetail._fieldPermissions?.viewTenantsDepositMoney === false ||
        contractDetail.depositMoney === null ||
        String(contractDetail.depositMoney).includes('*')),
  );
  const isEditPriceUnavailable = isEditOrPerfect && !editPriceUnit;
  const isStartDateRestricted = Boolean(
    isEditOrPerfect &&
      contractDetail &&
      (contractDetail._fieldPermissions?.viewLeaseStarttime === false ||
        contractDetail._coreRestrictedFields?.startDate === true ||
        contractDetail.contractStart === '***' ||
        contractDetail.contractStart?.includes('*')),
  );
  const isEndDateRestricted = Boolean(
    isEditOrPerfect &&
      contractDetail &&
      (contractDetail._fieldPermissions?.viewLeaseEndtime === false ||
        contractDetail._coreRestrictedFields?.endDate === true ||
        contractDetail.contractEnd === '***' ||
        contractDetail.contractEnd?.includes('*')),
  );
  const isGiveDaysRestricted = Boolean(
    isEditOrPerfect &&
      contractDetail &&
      (contractDetail._fieldPermissions?.viewGiveDays === false ||
        contractDetail._coreRestrictedFields?.bonusDays === true ||
        contractDetail.giveDays === '***' ||
        contractDetail.freeRentDays === '***' ||
        String(contractDetail.giveDays ?? '').includes('*')),
  );

  const totalLeaseMonths =
    Math.max(0, limitYear) * 12 + Math.max(0, limitMonth) + Math.max(0, limitDay) / 30;

  const validateBeforeSubmit = (): string | null => {
    if (!contractReady) return '正在加载合同详情，请稍候';
    if (mode === 'create' && !activeRoomId) return '请先选择需要签约的房间';
    if (mode === 'create' && precheck && !precheck.canSign) {
      return precheck.blockers[0]?.message || '当前房间不满足签约前置条件';
    }
    if (tenantNature === 'ENTERPRISE') {
      if (!enterpriseInfo.companyName.trim()) {
        return '企业租客必须填写企业名称';
      }
      if (mode === 'create' && !enterpriseInfo.businessLicenseNo.trim()) {
        return '企业租客必须填写营业执照号';
      }
    } else if (!isNameRestricted && !name.trim()) {
      return '还未填入姓名';
    }
    if (mode === 'create' && !phone.trim()) return '请输入正确的手机号!';
    if (mode === 'create' && tenantNature === 'PERSONAL' && !isIdCardRestricted) {
      const trimmedId = idCard.trim();
      if (!trimmedId) {
        if (identityType === 'ID_CARD') return '身份证号为18位数字';
      } else if (
        identityType === 'ID_CARD' &&
        (!/^\d{17}[\dX]$/i.test(trimmedId) || !parseChineseIdCard(trimmedId).valid)
      ) {
        return '请输入正确的18位身份证号';
      }
    }
    if (!isStartDateRestricted && !leaseStarttime) return '请填写起租日期';
    if (!isEndDateRestricted && !leaseEndtime) return '请填写到期日期';
    if (!isStartDateRestricted && !isEndDateRestricted && leaseEndtime < leaseStarttime) {
      return '合同结束日期不能早于开始日期';
    }
    if (!isEndDateRestricted && precheck?.landlordEndTime && !alignLandlord && leaseEndtime > precheck.landlordEndTime) {
      return `租客合同到期日(${leaseEndtime})不能晚于房东合同到期日(${precheck.landlordEndTime})，请缩短租期或勾选「对齐房东到期日」`;
    }
    if (isEdit && !isPriceRestricted && editPriceUnit !== initialTenantSnap?.priceUnit && !leasePrice.trim()) {
      return '修改价格单位时请填写出房价格';
    }
    if (useCustomIrregularPay) {
      if (irregularPayList.length === 0) {
        return '已启用不规则分期付款，请至少添加 1 期收款计划';
      }
      for (let i = 0; i < irregularPayList.length; i += 1) {
        const st = irregularPayList[i];
        if (!st.startDate || !st.endDate || !st.dueDate || st.endDate < st.startDate) {
          return `不规则分期第 ${i + 1} 期的起止或应收日期无效`;
        }
      }
    }
    if (!isStartDateRestricted && !isEndDateRestricted) {
      for (const f of otherFees) {
        if (f.costName.trim() && Number(f.costMoney) > 0 && f.costMethod > 3) {
          if (f.costMethod - 3 > totalLeaseMonths) {
            return `其他付费「${f.costName}」的收费周期(${f.costMethod - 3}月)不能大于租期月数(${Number(totalLeaseMonths.toFixed(2))}月)`;
          }
        }
      }
    }
    for (const c of cohabitants) {
      if (!c.name.trim() && (c.phone.trim() || c.idNumber.trim() || c.checkTime || c.moveTime)) {
        return '同住人姓名不能为空';
      }
      if (isContactDisplayPlaceholder(c.phone.trim())) {
        return `同住人「${c.name || '未命名'}」手机号不能包含脱敏掩码 *`;
      }
      if (isContactDisplayPlaceholder(c.idNumber.trim())) {
        return `同住人「${c.name || '未命名'}」证件号不能包含脱敏掩码 *`;
      }
      if (c.checkTime && !isValidCalendarDate(c.checkTime)) {
        return `同住人「${c.name || '未命名'}」入住日期不是合法公历 YYYY-MM-DD`;
      }
      if (c.moveTime && !isValidCalendarDate(c.moveTime)) {
        return `同住人「${c.name || '未命名'}」搬离日期不是合法公历 YYYY-MM-DD`;
      }
      if (c.name.trim() && c.checkTime && c.moveTime && c.moveTime < c.checkTime) {
        return `同住人「${c.name}」的搬离日期不能早于入住日期`;
      }
    }
    return null;
  };

  const buildIrregularPreview = (): TenantBillPreviewResp => {
    const depBase = isDepositRestricted ? 0 : Number(normalizeMoneyInput(depositMoney, '0.00'));
    const otherDepositSum = otherDeposits
      .filter((d) => d.costName.trim() && Number(d.costMoney) > 0 && d.costMethod !== 0)
      .reduce((acc, d) => acc + Number(normalizeMoneyInput(d.costMoney, '0.00')), 0);
    const earnestMax = applyEarnestDeduction ? Number(deductibleDeposit?.refundableAmount ?? 0) : 0;
    const couponMax = Number(normalizeMoneyInput(couponAmount, '0.00'));

    const feePerStage = irregularPayList.map(() => 0);
    const validFees = otherFees.filter((f) => f.costName.trim() && Number(f.costMoney) > 0 && f.costMethod !== 0);
    for (const f of validFees) {
      const amt = Number(normalizeMoneyInput(f.costMoney, '0.00'));
      if (f.costMethod === 1) {
        feePerStage[0] += amt;
      } else if (f.costMethod === 2) {
        feePerStage[feePerStage.length >= 2 ? 1 : 0] += amt;
      } else if (f.costMethod === 3) {
        // Annual allocation by start year
        const startYear = Number(leaseStarttime.slice(0, 4));
        const endYear = Number(leaseEndtime.slice(0, 4));
        for (let yr = startYear; yr <= endYear; yr += 1) {
          const anchor = `${yr}${leaseStarttime.slice(4)}`;
          if (anchor > leaseEndtime) break;
          let idx = irregularPayList.findIndex((s) => s.startDate <= anchor && anchor <= s.endDate);
          if (idx === -1) idx = irregularPayList.findIndex((s) => s.endDate >= anchor);
          if (idx === -1) idx = irregularPayList.length - 1;
          feePerStage[idx] += amt;
        }
      } else if (f.costMethod > 3) {
        const cycleMonths = f.costMethod - 3;
        const startD = new Date(`${leaseStarttime}T00:00:00Z`);
        const endD = new Date(`${leaseEndtime}T00:00:00Z`);
        let cursor = new Date(startD.getTime());
        let pIdx = 0;
        while (cursor <= endD && pIdx < 600) {
          const nextCursor = new Date(
            Date.UTC(startD.getUTCFullYear(), startD.getUTCMonth() + (pIdx + 1) * cycleMonths, startD.getUTCDate()),
          );
          const candidateEnd = new Date(nextCursor.getTime() - 86_400_000);
          const actualEnd = candidateEnd > endD ? endD : candidateEnd;
          const days = Math.round((actualEnd.getTime() - cursor.getTime()) / 86_400_000) + 1;
          const monthsEq = actualEnd.getTime() === candidateEnd.getTime() ? cycleMonths : days / 30;
          const cStartIso = cursor.toISOString().slice(0, 10);
          let targetIdx = irregularPayList.findIndex((s) => s.startDate <= cStartIso && cStartIso <= s.endDate);
          if (targetIdx === -1) targetIdx = irregularPayList.findIndex((s) => s.endDate >= cStartIso);
          if (targetIdx === -1) targetIdx = irregularPayList.length - 1;
          feePerStage[targetIdx] += Number((amt * monthsEq).toFixed(2));
          pIdx += 1;
          cursor = nextCursor;
        }
      }
    }

    let totalRent = 0;
    let totalDeposit = 0;
    let totalOtherDeposits = 0;
    let totalOtherFees = 0;
    let appliedEarnest = 0;
    let appliedCoupon = 0;
    let totalAmount = 0;

    const stages: TenantBillPreviewStage[] = irregularPayList.map((st, idx) => {
      const isFirst = idx === 0;
      const gross = Number(normalizeMoneyInput(st.stageAmount, '0.00'));
      const earnest = isFirst ? Math.min(gross, earnestMax) : 0;
      const afterEarnest = gross - earnest;
      const coupon = isFirst ? Math.min(afterEarnest, couponMax) : 0;
      const dep = isFirst ? depBase : 0;
      const oDep = isFirst ? otherDepositSum : 0;
      const oFee = Number(feePerStage[idx].toFixed(2));
      const net = Math.max(0, gross - earnest - coupon + dep + oDep + oFee);

      totalRent += gross;
      totalDeposit += dep;
      totalOtherDeposits += oDep;
      totalOtherFees += oFee;
      appliedEarnest += earnest;
      appliedCoupon += coupon;
      totalAmount += net;

      return {
        payCount: idx + 1,
        startDate: st.startDate,
        endDate: st.endDate,
        dueDate: st.dueDate,
        freeRentDays: 0,
        grossRentAmount: gross.toFixed(2),
        netRentAmount: Math.max(0, gross - earnest - coupon).toFixed(2),
        depositAmount: (dep + oDep).toFixed(2),
        earnestDeducted: earnest.toFixed(2),
        couponDeducted: coupon.toFixed(2),
        otherFeesAmount: oFee.toFixed(2),
        stageTotalAmount: net.toFixed(2),
      };
    });

    return {
      totalStages: stages.length,
      totalAmount: totalAmount.toFixed(2),
      totalRentAmount: totalRent.toFixed(2),
      depositAmount: totalDeposit.toFixed(2),
      otherDepositsTotal: totalOtherDeposits.toFixed(2),
      otherFeesTotal: totalOtherFees.toFixed(2),
      earnestDeduction: appliedEarnest.toFixed(2),
      couponDeduction: appliedCoupon.toFixed(2),
      stages,
    };
  };

  const buildPayload = (includePreviewStages = false) => {
    const cleanName = tenantNature === 'ENTERPRISE' ? enterpriseInfo.companyName.trim() || name.trim() : name.trim();
    const attachmentUrls = attachmentUrlsText
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const isIrregular = useCustomIrregularPay && irregularPayList.length > 0;
    const irregularIncomeList = isIrregular
      ? irregularPayList.map((st, idx) => ({
          payCount: idx + 1,
          startDate: st.startDate,
          endDate: st.endDate,
          dueDate: st.dueDate,
          freeRentDays: 0,
          stageAmount: normalizeMoneyInput(st.stageAmount, '0.00'),
        }))
      : null;

    const payload: Record<string, unknown> = {
      roomId: activeRoomId,
      housingId: precheck?.housingId || editHousingId,
      businessType: effectiveBizType,
      registrationType: 'NEW_SIGN',
      ...(crmPrefill?.reserveCustomerId ? { reservedCustomerId: crmPrefill.reserveCustomerId } : {}),
      tenantNature,
      contractType,
      templateId: templateId || null,
      name: cleanName,
      ...(phone.trim() ? { phone: phone.trim() } : {}),
      ...(otherPhone.trim() ? { otherPhone: otherPhone.trim() } : {}),
      identityType,
      ...(idCard.trim() ? { idCard: idCard.trim() } : {}),
      ...(idAddress.trim() ? { idAddress: idAddress.trim() } : {}),
      ...(tenantNature === 'ENTERPRISE'
        ? {
            enterpriseInfo: {
              companyName: enterpriseInfo.companyName.trim(),
              businessLicenseNo: enterpriseInfo.businessLicenseNo.trim(),
              legalPersonName: enterpriseInfo.legalPersonName.trim() || null,
              legalPersonIdType: enterpriseInfo.legalPersonIdType,
              legalPersonIdCard: enterpriseInfo.legalPersonIdCard.trim() || null,
              operatorName: enterpriseInfo.operatorName.trim() || null,
              operatorIdType: enterpriseInfo.operatorIdType,
              operatorIdCard: enterpriseInfo.operatorIdCard.trim() || null,
            },
          }
        : {}),
      salesmanMemberId: salesmanMemberId || null,
      helperMemberId: helperMemberId || null,
      housekeeperMemberId: housekeeperMemberId || null,
      channelDicId: channelDicId || null,
      useType: useType || null,
      ...(refundBank.transferAccounts.trim() || refundBank.accountNumber.trim()
        ? {
            refundBank: {
              transferAccounts: refundBank.transferAccounts.trim() || null,
              ...(refundBank.accountNumber.trim() ? { accountNumber: refundBank.accountNumber.trim() } : {}),
              transferBank: refundBank.transferBank || null,
            },
          }
        : {}),
      cohabitants: cohabitants
        .filter((c) => c.name.trim())
        .map((c) => ({
          name: c.name.trim(),
          phone: c.phone.trim() || undefined,
          idType: c.idType,
          idNumber: c.idNumber.trim() || undefined,
          checkTime: c.checkTime || undefined,
          moveTime: c.moveTime || undefined,
        })),
      leaseStarttime,
      leaseEndtime,
      limitYear,
      limitMonth,
      limitDay,
      leasePrice: normalizeMoneyInput(leasePrice, '0.00'),
      priceUnit,
      depositMoney: normalizeMoneyInput(depositMoney, '0.00'),
      paymentMethod: isIrregular ? -1 : paymentMethod,
      beforePostpone,
      advanceDay,
      fixedDay: beforePostpone === 'FIXED' ? fixedDay : null,
      giveDays,
      addType,
      ...(addType === 1 || addType === 2 ? { escalationValues } : {}),
      ...(addType === 3
        ? {
            irregularIncreaseList: irregularIncreaseList.map((it) => ({
              startDate: it.startDate,
              endDate: it.endDate,
              amount: normalizeMoneyInput(it.amount, '0.00'),
            })),
          }
        : {}),
      ...(irregularIncomeList ? { irregularPayList: irregularIncomeList } : {}),
      alignLandlord,
      otherDeposits: otherDeposits
        .filter((d) => d.costName.trim() && Number(d.costMoney) > 0)
        .map((d) => ({
          costName: d.costName.trim(),
          costMethod: d.costMethod,
          costMoney: normalizeMoneyInput(d.costMoney),
          remark: d.remark || null,
        })),
      otherFees: otherFees
        .filter((f) => f.costName.trim() && Number(f.costMoney) > 0)
        .map((f) => ({
          costName: f.costName.trim(),
          costMethod: f.costMethod,
          costMoney: normalizeMoneyInput(f.costMoney),
          remark: f.remark || null,
        })),
      otherInfo: otherInfo.filter((o) => o.dicName.trim() && o.infoValue.trim()),
      attachmentUrls,
      tenantNote: tenantNote.trim() || null,
      internalRemark: internalRemark.trim() || null,
      applyEarnestDeduction,
      couponAmount: normalizeMoneyInput(couponAmount, '0.00'),
      ...(includePreviewStages
        ? irregularIncomeList
          ? { incomeList: irregularIncomeList }
          : billPreview?.stages
            ? {
                incomeList: billPreview.stages.map((st) => ({
                  payCount: st.payCount,
                  startDate: st.startDate,
                  endDate: st.endDate,
                  dueDate: st.dueDate,
                  freeRentDays: st.freeRentDays ?? 0,
                  stageAmount: st.grossRentAmount,
                })),
              }
            : {}
        : {}),
    };

    return payload;
  };

  const buildUpdatePayload = () => {
    const cleanName = tenantNature === 'ENTERPRISE' ? enterpriseInfo.companyName.trim() || name.trim() : name.trim();
    const snap = initialTenantSnap;
    const attachmentUrls = attachmentUrlsText
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const payload: Record<string, unknown> = {
      mode: mode === 'perfect' ? 'PERFECT' : 'UPDATE',
      version: contractVersion,
    };

    if (
      !isNameRestricted &&
      (!isPerfect || tenantNature !== 'ENTERPRISE') &&
      cleanName &&
      cleanName !== (snap?.name ?? '')
    ) {
      payload.name = cleanName;
    }
    if (phone.trim()) {
      payload.phone = phone.trim();
    }
    if (otherPhone.trim()) {
      payload.otherPhone = otherPhone.trim();
    }
    if (idCard.trim()) {
      payload.idCard = idCard.trim();
    }
    if (idAddress.trim() !== (snap?.idAddress ?? '').trim()) {
      payload.idAddress = idAddress.trim() || null;
    }
    if (!isPerfect && salesmanMemberId !== (snap?.salesmanMemberId ?? '')) {
      payload.salesmanMemberId = salesmanMemberId || null;
    }
    if (shouldSubmitHelper) {
      payload.helperMemberId = helperMemberId || null;
    }
    if (housekeeperMemberId !== (snap?.housekeeperMemberId ?? '')) {
      payload.housekeeperMemberId = housekeeperMemberId || null;
    }
    if (channelDicId !== (snap?.channelDicId ?? '')) {
      payload.channelDicId = channelDicId || null;
    }
    if (useTypeDirty && useType !== (snap?.useType ?? '')) {
      payload.useType = useType.trim() || null;
    }
    if (
      !isPerfect &&
      !isStartDateRestricted &&
      leaseStarttime &&
      !leaseStarttime.includes('*') &&
      leaseStarttime !== (snap?.leaseStarttime ?? '')
    ) {
      payload.leaseStarttime = leaseStarttime;
    }
    if (
      !isPerfect &&
      !isEndDateRestricted &&
      leaseEndtime &&
      !leaseEndtime.includes('*') &&
      leaseEndtime !== (snap?.leaseEndtime ?? '')
    ) {
      payload.leaseEndtime = leaseEndtime;
    }
    if (
      !isPerfect &&
      !isPriceRestricted &&
      editPriceUnit &&
      leasePrice.trim() &&
      (editPriceUnit !== snap?.priceUnit ||
        normalizeMoneyInput(leasePrice, '0.00') !== normalizeMoneyInput(snap?.leasePrice || '0.00', '0.00'))
    ) {
      payload.leasePrice = normalizeMoneyInput(leasePrice, '0.00');
      payload.priceUnit = editPriceUnit;
    }
    if (
      !isPerfect &&
      !isDepositRestricted &&
      depositMoney.trim() &&
      normalizeMoneyInput(depositMoney, '0.00') !== normalizeMoneyInput(snap?.depositMoney || '0.00', '0.00')
    ) {
      payload.depositMoney = normalizeMoneyInput(depositMoney, '0.00');
    }
    if (cohabitantsDirty) {
      payload.cohabitants = cohabitants
        .filter((c) => c.name.trim())
        .map((c) => {
          const item: Record<string, unknown> = {
            name: c.name.trim(),
            idType: c.idType || 'ID_CARD',
            checkTime: c.checkTime ? c.checkTime : null,
            moveTime: c.moveTime ? c.moveTime : null,
          };
          if (c.sourceIndex !== undefined) {
            item.sourceIndex = c.sourceIndex;
          }
          const trimmedPhone = c.phone.trim();
          if (c.clearPhone) {
            item.clearPhone = true;
          } else if (trimmedPhone && !isContactDisplayPlaceholder(trimmedPhone)) {
            item.phone = trimmedPhone;
          }
          const trimmedId = c.idNumber.trim();
          if (c.clearIdNumber) {
            item.clearIdNumber = true;
          } else if (trimmedId && !isContactDisplayPlaceholder(trimmedId)) {
            item.idNumber = trimmedId;
          }
          return item;
        });
    }
    const accountsChanged =
      !isRefundAccountRestricted &&
      !isContactDisplayPlaceholder(refundBank.transferAccounts) &&
      refundBank.transferAccounts.trim() !== (snap?.refundAccounts ?? '').trim();
    const acctNoChanged =
      !isRefundCardRestricted &&
      Boolean(refundBank.accountNumber.trim()) &&
      !isContactDisplayPlaceholder(refundBank.accountNumber);
    const bankChanged =
      !isRefundBankRestricted && refundBankDirty && refundBank.transferBank !== (snap?.refundBank ?? '');
    if (accountsChanged || acctNoChanged || bankChanged) {
      const nextRefundBank: Record<string, unknown> = {};
      if (accountsChanged) {
        nextRefundBank.transferAccounts = refundBank.transferAccounts.trim() || null;
      }
      if (acctNoChanged) {
        nextRefundBank.accountNumber = refundBank.accountNumber.trim();
      }
      if (bankChanged) {
        nextRefundBank.transferBank = refundBank.transferBank || null;
      }
      payload.refundBank = nextRefundBank;
    }
    if (tenantNote !== (snap?.tenantNote ?? '')) {
      payload.remark = tenantNote.trim() || null;
      payload.tenantNote = tenantNote.trim() || null;
    }
    if (internalRemark !== (snap?.internalRemark ?? '')) {
      payload.internalRemark = internalRemark.trim() || null;
    }
    if (otherInfoDirty) {
      payload.otherInfo = otherInfo
        .filter((o) => o.dicName.trim() && o.infoValue.trim())
        .map((o) => ({ dicName: o.dicName.trim(), infoValue: o.infoValue.trim() }));
    }
    if (attachmentUrlsText !== (snap?.attachmentUrlsText ?? '')) {
      payload.attachmentUrls = attachmentUrls;
    }
    if (!isNameRestricted && tenantNature === 'ENTERPRISE' && enterpriseDirty) {
      payload.enterpriseInfo = {
        ...(!isPerfect && enterpriseInfo.companyName.trim() && !isContactDisplayPlaceholder(enterpriseInfo.companyName)
          ? { companyName: enterpriseInfo.companyName.trim() }
          : {}),
        ...(enterpriseInfo.businessLicenseNo.trim() && !isContactDisplayPlaceholder(enterpriseInfo.businessLicenseNo)
          ? { businessLicenseNo: enterpriseInfo.businessLicenseNo.trim() }
          : {}),
        ...(enterpriseInfo.legalPersonName.trim() && !isContactDisplayPlaceholder(enterpriseInfo.legalPersonName)
          ? { legalPersonName: enterpriseInfo.legalPersonName.trim() }
          : {}),
        legalPersonIdType: enterpriseInfo.legalPersonIdType,
        ...(enterpriseInfo.legalPersonIdCard.trim() && !isContactDisplayPlaceholder(enterpriseInfo.legalPersonIdCard)
          ? { legalPersonIdCard: enterpriseInfo.legalPersonIdCard.trim() }
          : {}),
        ...(enterpriseInfo.operatorName.trim() && !isContactDisplayPlaceholder(enterpriseInfo.operatorName)
          ? { operatorName: enterpriseInfo.operatorName.trim() }
          : {}),
        operatorIdType: enterpriseInfo.operatorIdType,
        ...(enterpriseInfo.operatorIdCard.trim() && !isContactDisplayPlaceholder(enterpriseInfo.operatorIdCard)
          ? { operatorIdCard: enterpriseInfo.operatorIdCard.trim() }
          : {}),
      };
    }

    return payload;
  };

  const handleCheckAndPreview = async () => {
    if (mode !== 'create') return;
    const err = validateBeforeSubmit();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    try {
      const payload = buildPayload(false);
      await apiRequest('/api/v1/contracts/register-tenant/check', {
        method: 'POST',
        body: payload,
      });
      if (useCustomIrregularPay && irregularPayList.length > 0) {
        setBillPreview(buildIrregularPreview());
        setBillPreviewOpen(true);
        return;
      }
      const previewRes = await apiRequest<TenantBillPreviewResp>('/api/v1/contracts/preview-bills', {
        method: 'POST',
        body: payload,
      });
      setBillPreview(previewRes.data);
      setBillPreviewOpen(true);
    } catch (e) {
      setErrorMsg((e as Error).message || '校验或试算账单失败');
    } finally {
      setLoading(false);
    }
  };

  const handleFinalSubmit = async (options?: { print?: boolean }) => {
    const err = validateBeforeSubmit();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    try {
      if (mode === 'create') {
        await apiRequest('/api/v1/contracts/register-tenant', {
          method: 'POST',
          withIdempotency: true,
          body: buildPayload(true),
        });
      } else if (contractId) {
        const payload = buildUpdatePayload();
        const { data } = await apiRequest<ContractDetailResp>(`/api/v1/contracts/${contractId}/tenant`, {
          method: 'PUT',
          body: payload,
        });
        await queryClient.cancelQueries({ queryKey: ['tenant-edit-contract-detail', contractId] });
        queryClient.setQueryData(['tenant-edit-contract-detail', contractId], data);
      }

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['room-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['room-profile'] }),
        queryClient.invalidateQueries({ queryKey: ['room-detail'] }),
        queryClient.invalidateQueries({ queryKey: ['contracts'] }),
        queryClient.invalidateQueries({ queryKey: ['contract-detail'] }),
        queryClient.invalidateQueries({ queryKey: ['contract-counts'] }),
        queryClient.invalidateQueries({ queryKey: ['housing-classic-bundle'] }),
        queryClient.invalidateQueries({ queryKey: ['reserve-customers'] }),
      ]);
      onSuccess(
        mode === 'create'
          ? '已完成租客登记签约并自动生成分期应收账单'
          : mode === 'perfect'
            ? '已完善租客合同资料'
            : '已修改租客合同条款',
      );
      if (options?.print && typeof window !== 'undefined') window.print();
      onClose();
    } catch (e) {
      setErrorMsg((e as Error).message || '提交租客签约失败');
    } finally {
      setLoading(false);
    }
  };

  const modalTitle = isPerfect ? '完善租客' : isEdit ? '修改租客' : '登记租客信息录入';
  const contractNature = contractDetail?.contractNature || 'NEW_SIGN';
  const shortNatureLabel = CONTRACT_NATURE_SHORT_LABELS[contractNature];
  const contractNatureLabel = shortNatureLabel
    ? `${shortNatureLabel}合同`
    : isContactDisplayPlaceholder(contractNature) ? contractNature : '—';

  const applyOtherFeeSelection = () => {
    const options = TENANT_OTHER_FEE_OPTIONS as readonly string[];
    setOtherFees((prev) => {
      const extras = prev.filter((row) => !options.includes(row.costName));
      const existing = new Map(prev.map((row) => [row.costName, row]));
      const selected = otherFeeDraft.map(
        (name) => existing.get(name) ?? { costName: name, costMethod: 3, costMoney: '0.00', remark: '' },
      );
      return [...extras, ...selected];
    });
    setOtherFeeChooserOpen(false);
  };

  const applyOtherInfoSelection = () => {
    const options = TENANT_OTHER_INFO_OPTIONS as readonly string[];
    setOtherInfo((prev) => {
      const extras = prev.filter((row) => !options.includes(row.dicName));
      const existing = new Map(prev.map((row) => [row.dicName, row]));
      const selected = otherInfoDraft.map(
        (name) => existing.get(name) ?? { dicName: name, infoValue: '' },
      );
      return [...extras, ...selected];
    });
    setOtherInfoDirty(true);
    setOtherInfoChooserOpen(false);
  };

  const toggleDraft = (list: string[], name: string): string[] =>
    list.includes(name) ? list.filter((item) => item !== name) : [...list, name];

  const errorBanner = errorMsg && (
    <div className="flex items-start gap-2 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3.5 py-2.5 text-[12px] text-[#a43e42]">
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{errorMsg}</span>
    </div>
  );

  const billPreviewOverlay =
    mode === 'create' && billPreviewOpen && billPreview ? (
      <div
        className="absolute inset-0 z-40 flex items-start justify-center overflow-y-auto bg-[#191b2e]/45 p-4"
        role="dialog"
        aria-modal="true"
        aria-label="生成账单"
      >
        <div className="w-full max-w-6xl space-y-3 rounded-[18px] bg-white p-5 shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2.5">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">生成账单</h3>
            <button
              type="button"
              aria-label="关闭生成账单"
              onClick={() => setBillPreviewOpen(false)}
              className="rounded p-1 text-[#647189] hover:bg-[#f2f5fb]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[#bfe5d2] bg-[#edf8f2] p-4">
            <div className="mt-1 flex flex-wrap gap-4 font-mono text-[12px] text-[#191b2e] tabular-nums">
              <span>租金总额：¥{billPreview.totalRentAmount}</span>
              <span>押金：¥{billPreview.depositAmount}</span>
              <span>定金抵扣：¥{billPreview.earnestDeduction}</span>
              <span>优惠券：¥{billPreview.couponDeduction}</span>
              <span className="font-bold text-[#245ce5]">应收合计：¥{billPreview.totalAmount}</span>
            </div>
          </div>
          <div className="overflow-x-auto rounded-[12px] border border-[#e2e8f0] bg-white">
            <table className="mw-qft-table">
              <thead>
                <tr>
                  <th>期次</th>
                  <th>账期起止</th>
                  <th>应收日期</th>
                  <th className="text-right">租金</th>
                  <th className="text-right">押金/杂费</th>
                  <th className="text-right">抵扣</th>
                  <th className="text-right">本期应收</th>
                </tr>
              </thead>
              <tbody>
                {billPreview.depositBill ? (
                  <tr className="bg-[#fffdf5]">
                    <td className="font-semibold">{billPreview.depositBill.name}</td>
                    <td className="font-mono text-[#526077]">
                      {billPreview.depositBill.startDate} ~ {billPreview.depositBill.endDate}
                    </td>
                    <td className="font-mono text-[#526077]">{billPreview.depositBill.dueDate}</td>
                    <td className="text-right font-mono tabular-nums">—</td>
                    <td className="text-right font-mono tabular-nums">
                      {billPreview.depositBill.amount.includes('*')
                        ? billPreview.depositBill.amount
                        : `¥${billPreview.depositBill.amount}`}
                    </td>
                    <td className="text-right font-mono text-[#216c54] tabular-nums">—</td>
                    <td className="text-right font-mono font-semibold text-[#191b2e] tabular-nums">
                      {billPreview.depositBill.amount.includes('*')
                        ? billPreview.depositBill.amount
                        : `¥${billPreview.depositBill.amount}`}
                    </td>
                  </tr>
                ) : null}
                {billPreview.stages.map((s) => (
                  <tr key={s.payCount}>
                    <td className="font-semibold">第 {s.payCount} 期</td>
                    <td className="font-mono text-[#526077]">
                      {s.startDate} ~ {s.endDate}
                    </td>
                    <td className="font-mono text-[#526077]">{s.dueDate}</td>
                    <td className="text-right font-mono tabular-nums">¥{s.grossRentAmount}</td>
                    <td className="text-right font-mono tabular-nums">
                      ¥{(Number(s.depositAmount) + Number(s.otherFeesAmount || 0)).toFixed(2)}
                    </td>
                    <td className="text-right font-mono text-[#216c54] tabular-nums">
                      -¥{(Number(s.earnestDeducted) + Number(s.couponDeducted)).toFixed(2)}
                    </td>
                    <td className="text-right font-mono font-semibold text-[#191b2e] tabular-nums">
                      ¥{s.stageTotalAmount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#edf1f7] pt-3">
            <button
              type="button"
              disabled={loading}
              onClick={() => setBillPreviewOpen(false)}
              className="mw-btn-secondary px-4 py-1.5 text-[12.5px]"
            >
              返回修改
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleFinalSubmit({ print: true })}
              className="mw-btn-secondary px-4 py-1.5 text-[12.5px]"
            >
              保存并打印合同
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void handleFinalSubmit()}
              className="mw-btn-primary px-4 py-1.5 text-[12.5px] font-medium"
            >
              保存租客
            </button>
          </div>
        </div>
      </div>
    ) : null;

  const renderTenantFooter = (requestClose: () => void) => (
    <div className="flex w-full flex-wrap items-center justify-end gap-2">
      <button type="button" disabled={loading} onClick={requestClose} className="mw-btn-secondary px-4 py-1.5 text-[12.5px]">
        取消
      </button>
      {isEditOrPerfect ? (
        <button
          type="button"
          disabled={loading || !contractReady}
          onClick={() => void handleFinalSubmit()}
          className="mw-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-50"
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          {loading ? '保存中...' : '保存'}
        </button>
      ) : (
        <button
          type="button"
          disabled={loading || Boolean(mode === 'create' && precheck && !precheck.canSign)}
          onClick={() => void handleCheckAndPreview()}
          className="mw-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-50"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {loading ? '校验试算中...' : '核对账单'}
        </button>
      )}
    </div>
  );

  return (
    <>
      <QftFormDialog
        open={open}
        title={modalTitle}
        headerMeta={
          precheck ? (
            <span className="rounded bg-[#f2f5fb] px-2 py-0.5 font-mono text-[11px] text-[#526077]">
              {precheck.communityName} {precheck.doorNumber} · {precheck.roomNumber}（{precheck.houseCode}）
            </span>
          ) : undefined
        }
        dirty={isEdit || formUnsaved.unsaved}
        busy={loading}
        closeConfirmTitle={isEdit ? '系统提示' : '租客信息还未保存，请确认是否关闭？'}
        closeConfirmMessage={isEdit ? '租客信息还未保存，请确认是否关闭？' : '关闭后，本次填写的租客登记信息将丢失。'}
        closeConfirmContinueLabel="取消"
        closeConfirmDiscardLabel="确认"
        closeConfirmVariant={isEdit ? 'warning' : undefined}
        onClose={onClose}
        actions={renderTenantFooter}
        overlays={
          <>
            {cohabitantModalOpen ? (
            <div
              className="absolute inset-0 z-40 flex items-center justify-center bg-[#191b2e]/45 p-4"
              onClick={() => setCohabitantModalOpen(false)}
            >
              <div
                role="dialog"
                aria-modal="true"
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-2xl space-y-3 rounded-[18px] bg-white p-5 shadow-2xl text-[12px]"
              >
                <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2.5">
                  <h4 className="text-[15px] font-semibold text-[#191b2e]">同住人信息登记 ({cohabitants.length} 人)</h4>
                  <button
                    type="button"
                    onClick={() => {
                      setCohabitantsDirty(true);
                      setCohabitants((p) => [
                        ...p,
                        {
                          name: '',
                          phone: '',
                          idType: 'ID_CARD',
                          idNumber: '',
                          checkTime: isStartDateRestricted ? '' : leaseStarttime,
                          moveTime: isEndDateRestricted ? '' : leaseEndtime,
                        },
                      ]);
                    }}
                    className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] text-[#245ce5]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增同住人
                  </button>
                </div>

                <div className="max-h-72 space-y-2.5 overflow-y-auto">
                  {cohabitants.length === 0 ? (
                    <div className="rounded-[10px] border border-dashed border-[#dce4ec] py-8 text-center text-[#8b8fa3]">
                      暂无同住人，点击右上角「新增同住人」添加
                    </div>
                  ) : (
                    cohabitants.map((ch, idx) => {
                      const dateOutOfRange =
                        (!isStartDateRestricted && ch.checkTime && leaseStarttime && ch.checkTime < leaseStarttime) ||
                        (!isEndDateRestricted && ch.moveTime && leaseEndtime && ch.moveTime > leaseEndtime);
                      const hasMaskedMeta = Boolean(
                        (ch.phoneMasked && !ch.clearPhone) || (ch.idNumberMasked && !ch.clearIdNumber),
                      );
                      return (
                        <div key={idx} className="space-y-2 rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-3">
                          <div className="grid grid-cols-4 gap-2">
                            <input
                              placeholder="姓名"
                              value={ch.name}
                              onChange={(e) => {
                                setCohabitantsDirty(true);
                                const next = [...cohabitants];
                                next[idx] = { ...ch, name: e.target.value };
                                setCohabitants(next);
                              }}
                              className="h-[30px] rounded border border-[#dce4ec] bg-white px-2"
                            />
                            <div className="flex gap-1">
                              <input
                                placeholder={
                                  ch.clearPhone
                                    ? '已清空（可填新号）'
                                    : ch.phoneMasked
                                      ? `原 ${ch.phoneMasked}（留空保留）`
                                      : '手机号'
                                }
                                value={ch.phone}
                                onChange={(e) => {
                                  setCohabitantsDirty(true);
                                  const next = [...cohabitants];
                                  next[idx] = { ...ch, phone: e.target.value, clearPhone: false };
                                  setCohabitants(next);
                                }}
                                className="h-[30px] w-full rounded border border-[#dce4ec] bg-white px-2 font-mono"
                              />
                              {ch.phoneMasked && !ch.phone.trim() && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCohabitantsDirty(true);
                                    const next = [...cohabitants];
                                    next[idx] = { ...ch, phone: '', clearPhone: !ch.clearPhone };
                                    setCohabitants(next);
                                  }}
                                  className="shrink-0 rounded border border-[#dce4ec] bg-white px-1.5 text-[10.5px] text-[#526077] hover:text-[#a43e42]"
                                  title={ch.clearPhone ? '撤销清空手机号' : '清空原脱敏手机号'}
                                >
                                  {ch.clearPhone ? '撤销' : '清空'}
                                </button>
                              )}
                            </div>
                            <MwSelect
                              size="xs"
                              value={ch.idType}
                              onChange={(e) => {
                                setCohabitantsDirty(true);
                                const next = [...cohabitants];
                                next[idx] = { ...ch, idType: e.target.value };
                                setCohabitants(next);
                              }}
                              className="w-full"
                            >
                              {TENANT_CERT_TYPE_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </MwSelect>
                            <div className="flex gap-1">
                              <input
                                placeholder={
                                  ch.clearIdNumber
                                    ? '已清空（可填新证）'
                                    : ch.idNumberMasked
                                      ? `原 ${ch.idNumberMasked}（留空保留）`
                                      : '证件号'
                                }
                                value={ch.idNumber}
                                onChange={(e) => {
                                  setCohabitantsDirty(true);
                                  const next = [...cohabitants];
                                  next[idx] = { ...ch, idNumber: e.target.value, clearIdNumber: false };
                                  setCohabitants(next);
                                }}
                                className="h-[30px] w-full rounded border border-[#dce4ec] bg-white px-2 font-mono"
                              />
                              {ch.idNumberMasked && !ch.idNumber.trim() && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCohabitantsDirty(true);
                                    const next = [...cohabitants];
                                    next[idx] = { ...ch, idNumber: '', clearIdNumber: !ch.clearIdNumber };
                                    setCohabitants(next);
                                  }}
                                  className="shrink-0 rounded border border-[#dce4ec] bg-white px-1.5 text-[10.5px] text-[#526077] hover:text-[#a43e42]"
                                  title={ch.clearIdNumber ? '撤销清空证件号' : '清空原脱敏证件号'}
                                >
                                  {ch.clearIdNumber ? '撤销' : '清空'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setCohabitantsDirty(true);
                                  setCohabitants((p) => p.filter((_, i) => i !== idx));
                                }}
                                className="px-1 text-[#a43e42]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                          {hasMaskedMeta && (
                            <div className="text-[11px] text-[#647189]">
                              既有同住人原脱敏信息：{ch.phoneMasked && !ch.clearPhone ? `电话 ${ch.phoneMasked}` : ''}
                              {ch.phoneMasked && !ch.clearPhone && ch.idNumberMasked && !ch.clearIdNumber ? ' · ' : ''}
                              {ch.idNumberMasked && !ch.clearIdNumber ? `证件 ${ch.idNumberMasked}` : ''}
                              （留空不改将自动保留原脱敏记录；输入新明文将覆盖；点击「清空」可删除）
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#526077]">
                            <span>入住日期：</span>
                            <input
                              type="date"
                              value={ch.checkTime}
                              onChange={(e) => {
                                setCohabitantsDirty(true);
                                const next = [...cohabitants];
                                next[idx] = { ...ch, checkTime: e.target.value };
                                setCohabitants(next);
                              }}
                              className="h-[26px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono"
                            />
                            <span>搬离日期：</span>
                            <input
                              type="date"
                              value={ch.moveTime}
                              onChange={(e) => {
                                setCohabitantsDirty(true);
                                const next = [...cohabitants];
                                next[idx] = { ...ch, moveTime: e.target.value };
                                setCohabitants(next);
                              }}
                              className="h-[26px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono"
                            />
                            {dateOutOfRange && (
                              <span className="text-[#9a5b10]">提示：同住人起止日期超出当前合同租期</span>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => setCohabitantModalOpen(false)}
                    className="mw-btn-primary px-4 py-1.5 text-[12px]"
                  >
                    确认暂存
                  </button>
                </div>
              </div>
            </div>
            ) : null}
            {billPreviewOverlay}
            {otherFeeChooserOpen ? (
              <div
                className="absolute inset-0 z-50 flex items-center justify-center bg-[#191b2e]/45 p-4"
                role="dialog"
                aria-modal="true"
                aria-label="租客付费信息设置（勾选显示）"
              >
                <div className="w-full max-w-md space-y-3 rounded-[18px] bg-white p-5 shadow-2xl">
                  <h3 className="border-b border-[#edf1f7] pb-2.5 text-[15px] font-semibold text-[#191b2e]">
                    租客付费信息设置（勾选显示）
                  </h3>
                  <div className="space-y-1.5 text-[12.5px] text-[#191b2e]">
                    {TENANT_OTHER_FEE_OPTIONS.map((name) => (
                      <label key={name} className="flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={otherFeeDraft.includes(name)}
                          onChange={() => setOtherFeeDraft((p) => toggleDraft(p, name))}
                        />
                        {name}
                      </label>
                    ))}
                  </div>
                  <p className="text-[11.5px] text-[#647189]">项目不够可跳转字典添加或修改</p>
                  <div className="flex justify-end gap-2 border-t border-[#edf1f7] pt-3">
                    <button
                      type="button"
                      onClick={() => setOtherFeeChooserOpen(false)}
                      className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                    >
                      关闭
                    </button>
                    <button
                      type="button"
                      onClick={applyOtherFeeSelection}
                      className="mw-btn-primary px-3 py-1.5 text-[12px]"
                    >
                      确认
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
            {otherInfoChooserOpen ? (
              <div
                className="absolute inset-0 z-50 flex items-center justify-center bg-[#191b2e]/45 p-4"
                role="dialog"
                aria-modal="true"
                aria-label="租客其他信息设置（勾选显示）"
              >
                <div className="flex max-h-[80vh] w-full max-w-lg flex-col space-y-3 rounded-[18px] bg-white p-5 shadow-2xl">
                  <h3 className="border-b border-[#edf1f7] pb-2.5 text-[15px] font-semibold text-[#191b2e]">
                    租客其他信息设置（勾选显示）
                  </h3>
                  <div className="space-y-1.5 overflow-y-auto text-[12.5px] text-[#191b2e]">
                    {TENANT_OTHER_INFO_OPTIONS.map((name) => (
                      <label key={name} className="flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={otherInfoDraft.includes(name)}
                          onChange={() => setOtherInfoDraft((p) => toggleDraft(p, name))}
                        />
                        {name}
                      </label>
                    ))}
                  </div>
                  <div className="flex justify-end gap-2 border-t border-[#edf1f7] pt-3">
                    <button
                      type="button"
                      onClick={() => setOtherInfoChooserOpen(false)}
                      className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                    >
                      关闭
                    </button>
                    <button
                      type="button"
                      onClick={applyOtherInfoSelection}
                      className="mw-btn-primary px-3 py-1.5 text-[12px]"
                    >
                      确认
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </>
        }
      >
        <div className="space-y-4 text-[12.5px]" onInputCapture={() => formUnsaved.markUnsaved()}>
          {precheck && mode === 'create' && !billPreviewOpen && (
            <RegisterFormBasicReadonly
              title="基本信息（来自房间，只读）"
              items={[
                { label: '物业地址', value: `${precheck.communityName || ''} ${precheck.doorNumber || ''}`.trim() },
                { label: '户型', value: precheck.huxing || '—' },
                {
                  label: '建筑面积',
                  value: precheck.totalAreaSqm ? `${precheck.totalAreaSqm} ㎡` : '—',
                },
                { label: '录入时间', value: precheck.recordedAt || '—' },
                { label: '店面', value: precheck.storeName || '—' },
              ]}
            />
          )}
          {crmPrefill?.reserveCustomerId && (
            <span className="inline-flex rounded-full bg-[#edf8f2] px-2.5 py-0.5 text-[11px] font-medium text-[#216c54]">
              已关联 CRM 储备客源转签约
            </span>
          )}
          {/* 冻结房拦截：与列表「登记」入口共用同一个组件（CE-05 / G-CE03） */}
          {isRoomFrozenBlocker && (
            <QftFrozenRegisterDialog
              open
              variant="inline"
              freezeReason={null}
              resolving={unfreezing}
              onCancel={onClose}
              onResolve={() => void handleUnfreezeRoom()}
            />
          )}

          {otherBlockers.length > 0 && (
            <div className="space-y-1 rounded-[12px] border border-[#f3c9cb] bg-[#fff6f5] p-3.5 text-[12px] text-[#a43e42]">
              {otherBlockers.map((b) => (
                <div key={b.code} className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>{b.message}</span>
                </div>
              ))}
            </div>
          )}

          {displayedDeposit && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#f3d9a8] bg-[#fef7ec] px-3.5 py-2.5 text-[12px] text-[#9a5b10]">
              <span>
                检测到该房间存在有效定金单（{displayedDeposit.billCode}，客户「
                {displayedDeposit.customerName}」¥{displayedDeposit.amount}）
                {deductibleDeposit ? '，首期账单可自动抵扣。' : '，当前没有可抵扣余额。'}
              </span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-[#191b2e]">
                <input
                  type="checkbox"
                  checked={applyEarnestDeduction}
                  onChange={(e) => setApplyEarnestDeduction(e.target.checked)}
                />
                自动抵扣定金
              </label>
            </div>
          )}

          {precheck?.landlordEndTime && (
            <div className="rounded-[10px] border border-[#bfd6ff] bg-[#f4f8ff] px-3.5 py-2 text-[12px] text-[#185bb1]">
              关联房东托管合同到期日为 <strong className="font-mono">{precheck.landlordEndTime}</strong>，租客合同到期日不可超过房东到期日。
            </div>
          )}

          {errorBanner}
          {!contractReady && (
            <p role="status">{contractDetailFailed ? '合同详情加载失败' : '正在加载合同详情，请稍候'}</p>
          )}

          {/* Room Picker when opened without fixed roomId (e.g., from /contracts or /crm redirect) */}
          {mode === 'create' && !propRoomId && !billPreviewOpen && (
            <section className="rounded-[14px] border border-[#dce4ec] bg-white p-4">
              <label className="mb-1.5 block text-[12.5px] font-semibold text-[#191b2e]">
                <span className="text-[#a43e42]">* </span>选择签约房间
              </label>
              <SearchableMemberSelect
                aria-label="选择签约房间"
                value={selectedRoomId}
                onChange={(val) => setSelectedRoomId(val)}
                options={(selectableRooms || [])
                  .filter((rm) => rm.leaseState === 'VACANT' || rm.leaseState === 'RESERVED')
                  .map((rm) => ({
                    value: rm.id,
                    label: `${rm.communityName || ''} ${rm.doorNumber || ''} · ${rm.roomNumber}`,
                    subLabel: `${rm.houseCode} · ¥${rm.pricingAmount}/月${rm.isFrozen ? ' · 已冻结' : ''}`,
                    keywords: `${rm.houseCode} ${rm.communityName || ''} ${rm.doorNumber || ''} ${rm.roomNumber}`,
                  }))}
                placeholder="搜索房源编号、小区、门牌号或房间号..."
                size="md"
              />
            </section>
          )}

          {contractReady && <>
              {/* Section 1: 租客主体与合同形式 */}
              <section className="space-y-3.5 rounded-[14px] border border-[#dce4ec] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#edf1f7] pb-2">
                  <div className="flex items-center gap-3">
                    <h4 className="text-[13.5px] font-semibold text-[#191b2e]">租客基本信息与签约主体</h4>
                    <div className="inline-flex overflow-hidden rounded-[6px] border border-[#dce4ec] text-[11.5px]">
                      {(['PERSONAL', 'ENTERPRISE'] as const).map((nt) => (
                        <button
                          key={nt}
                          type="button"
                          disabled={isPerfect}
                          aria-pressed={isPerfect ? tenantNature === nt : undefined}
                          onClick={() => setTenantNature(nt)}
                          className={`px-2.5 py-0.5 ${
                            tenantNature === nt ? 'bg-[#245ce5] text-white' : 'bg-white text-[#526077]'
                          } disabled:bg-[#f8fafc] disabled:text-[#647189] disabled:aria-pressed:bg-[#e2e8f0]`}
                        >
                          {nt === 'PERSONAL' ? '个人承租' : '企业承租'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCohabitantModalOpen(true)}
                    className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] text-[#245ce5]"
                  >
                    <Users className="h-3.5 w-3.5" />
                    网约人 / 同住人 ({cohabitants.length})
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">合同类型</label>
                    <MwSelect
                      size="sm"
                      value={contractType}
                      disabled={isPerfect}
                      onChange={(e) => setContractType(e.target.value as typeof contractType)}
                      className="w-full"
                    >
                      <option value="STANDARD_ELECTRONIC">电子合同</option>
                      <option value="PAPER_ARCHIVE">纸质合同</option>
                    </MwSelect>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">电子合同模板</label>
                    <MwSelect
                      size="sm"
                      value={templateId}
                      disabled={contractType === 'PAPER_ARCHIVE'}
                      onChange={(e) => setTemplateId(e.target.value)}
                      className="w-full"
                    >
                      <option value="">默认租客合同模板</option>
                      {(templates || []).map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.templateName}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      {mode === 'create' && <span className="text-[#a43e42]">* </span>}联系电话
                    </label>
                    <input
                      placeholder={
                        isPhoneRestricted
                          ? '无权查看或修改电话'
                          : maskedPhoneHint
                            ? `原值 ${maskedPhoneHint}（留空保持不变）`
                            : isEditOrPerfect ? '请输入11位手机号' : '11位手机号'
                      }
                      disabled={isPhoneRestricted || isPerfect}
                      readOnly={isPhoneRestricted}
                      value={isPhoneRestricted ? '' : phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">备用电话 / 紧急联系人</label>
                    <input
                      placeholder={
                        maskedOtherPhoneHint
                          ? `原值：${maskedOtherPhoneHint}，留空保持不变`
                          : isEditOrPerfect ? '请输入其他电话' : '可选备用号码'
                      }
                      value={otherPhone}
                      onChange={(e) => setOtherPhone(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </div>
                </div>

                {tenantNature === 'PERSONAL' ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">
                        {!isNameRestricted && <span className="text-[#a43e42]">* </span>}租客姓名
                      </label>
                      <input
                        placeholder={isNameRestricted ? '无权查看明文' : isEditOrPerfect ? '请输入姓名' : '请输入真实姓名'}
                        disabled={isNameRestricted || isPerfect}
                        readOnly={isNameRestricted}
                        value={isNameRestricted ? `${name || '脱敏姓名'}（无权查看明文）` : name}
                        onChange={(e) => setName(e.target.value)}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 disabled:bg-[#f8fafc] disabled:text-[#647189]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">证件类型</label>
                      <MwSelect
                        size="sm"
                        value={identityType}
                        disabled={isPerfect}
                        onChange={(e) => setIdentityType(e.target.value)}
                        className="w-full"
                      >
                        {TENANT_CERT_TYPE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </MwSelect>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">证件号码</label>
                      <input
                        placeholder={
                          isIdCardRestricted
                            ? '无权查看或修改证件号'
                            : isEditOrPerfect ? '请输入证件号' : '请输入证件号（身份证自动解析年龄）'
                        }
                        disabled={isIdCardRestricted || isPerfect}
                        readOnly={isIdCardRestricted}
                        value={isIdCardRestricted ? '' : idCard}
                        onChange={(e) => setIdCard(e.target.value)}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                      />
                      {idCardParsed?.valid && (
                        <div className="mt-1 text-[11px] text-[#216c54]">
                          解析结果：{idCardParsed.gender} · {idCardParsed.age}岁（{idCardParsed.birthDate}）
                        </div>
                      )}
                      {ageWarning && (
                        <div className="mt-1 flex items-center gap-1 text-[11px] text-[#a43e42]">
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          <span>{ageWarning}</span>
                        </div>
                      )}
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">户籍 / 联系地址</label>
                      <input
                        disabled={isPerfect}
                        placeholder={isEditOrPerfect ? '租客证件上的地址' : undefined}
                        value={idAddress}
                        onChange={(e) => setIdAddress(e.target.value)}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 disabled:bg-[#f8fafc] disabled:text-[#647189]"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-3 sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">
                        {!isNameRestricted && <span className="text-[#a43e42]">* </span>}企业名称
                      </label>
                      <input
                        disabled={isNameRestricted || isPerfect}
                        readOnly={isNameRestricted}
                        value={isNameRestricted ? `${enterpriseInfo.companyName || '脱敏企业'}（无权查看明文）` : enterpriseInfo.companyName}
                        onChange={(e) => {
                          setEnterpriseDirty(true);
                          setEnterpriseInfo((p) => ({ ...p, companyName: e.target.value }));
                        }}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] bg-white px-2.5 disabled:bg-[#f8fafc] disabled:text-[#647189]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">
                        {mode === 'create' && <span className="text-[#a43e42]">* </span>}营业执照号
                      </label>
                      <input
                        placeholder={isEditOrPerfect ? '已登记（留空保持不变）' : '请输入营业执照号'}
                        value={enterpriseInfo.businessLicenseNo}
                        onChange={(e) => {
                          setEnterpriseDirty(true);
                          setEnterpriseInfo((p) => ({ ...p, businessLicenseNo: e.target.value }));
                        }}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] bg-white px-2.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">法定代表人</label>
                      <input
                        value={enterpriseInfo.legalPersonName}
                        onChange={(e) => {
                          setEnterpriseDirty(true);
                          setEnterpriseInfo((p) => ({ ...p, legalPersonName: e.target.value }));
                        }}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] bg-white px-2.5"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">签约经办人</label>
                      <input
                        value={enterpriseInfo.operatorName}
                        onChange={(e) => {
                          setEnterpriseDirty(true);
                          setEnterpriseInfo((p) => ({ ...p, operatorName: e.target.value }));
                        }}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] bg-white px-2.5"
                      />
                    </div>
                  </div>
                )}

                {/* 人员归属 + 渠道 + 用途 + 退费银行卡 */}
                <div className="grid grid-cols-1 gap-3 border-t border-[#edf1f7] pt-3 sm:grid-cols-5">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">出房业务员</label>
                    <SearchableMemberSelect
                      aria-label="出房业务员"
                      value={salesmanMemberId}
                      disabled={isPerfect}
                      onChange={(val) => setSalesmanMemberId(val)}
                      options={memberOptions}
                      placeholder={isEditOrPerfect ? '请选择' : '选择业务员'}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">出房协助人员</label>
                    <SearchableMemberSelect
                      aria-label="出房协助人员"
                      value={isHelperRestricted ? '' : helperMemberId}
                      disabled={isHelperRestricted}
                      onChange={(val) => setHelperMemberId(val)}
                      options={memberOptions}
                      placeholder={isHelperRestricted ? '无权查看明文' : isEditOrPerfect ? '请选择' : '可选协助人'}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">出房管家</label>
                    <SearchableMemberSelect
                      aria-label="出房管家"
                      value={housekeeperMemberId}
                      onChange={(val) => setHousekeeperMemberId(val)}
                      options={memberOptions}
                      placeholder="选择出房管家"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">客源渠道</label>
                    <MwSelect size="sm" value={channelDicId} onChange={(e) => setChannelDicId(e.target.value)} className="w-full">
                      <option value="">{isEditOrPerfect ? '请选择' : '请选择渠道'}</option>
                      {channelOptions.map((c) => (
                        <option key={c.id} value={c.itemKey}>
                          {c.itemLabel}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">房屋用途</label>
                    <MwSelect
                      size="sm"
                      value={useType}
                      onChange={(e) => {
                        setUseTypeDirty(true);
                        setUseType(e.target.value);
                      }}
                      className="w-full"
                    >
                      {(!useType || isEditOrPerfect) && <option value="">未设置</option>}
                      {USE_TYPE_OPTIONS.map((u) => (
                        <option key={u.value} value={u.value}>
                          {u.label}
                        </option>
                      ))}
                      {useType && !USE_TYPE_OPTIONS.some((u) => u.value === useType) && (
                        <option value={useType}>{useType}</option>
                      )}
                    </MwSelect>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">退费收款人姓名</label>
                    <input
                      disabled={isRefundAccountRestricted || isPerfect}
                      readOnly={isRefundAccountRestricted}
                      placeholder={isRefundAccountRestricted ? '无权查看明文' : isEditOrPerfect ? '请输入收款姓名' : undefined}
                      value={isRefundAccountRestricted ? `${refundBank.transferAccounts || '脱敏户名'}（无权查看明文）` : refundBank.transferAccounts}
                      onChange={(e) => {
                        setRefundNameTouched(true);
                        setRefundBank((p) => ({ ...p, transferAccounts: e.target.value }));
                      }}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 disabled:bg-[#f8fafc] disabled:text-[#647189]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">退费开户行</label>
                    <MwSelect
                      size="sm"
                      disabled={isRefundBankRestricted}
                      value={refundBank.transferBank}
                      onChange={(e) => {
                        setRefundBankDirty(true);
                        setRefundBank((p) => ({ ...p, transferBank: e.target.value }));
                      }}
                      className="w-full"
                    >
                      {(!refundBank.transferBank || isEditOrPerfect) && (
                        <option value="">
                          {!isEditOrPerfect
                            ? '请选择开户行'
                            : isRefundBankRestricted || isContactDisplayPlaceholder(refundBank.transferBank)
                              ? '保持原开户行（未设置）'
                              : '请输入银行名称'}
                        </option>
                      )}
                      {BANK_LIST_OPTIONS.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">退费银行卡号</label>
                    <input
                      disabled={isRefundCardRestricted}
                      readOnly={isRefundCardRestricted}
                      placeholder={
                        isRefundCardRestricted
                          ? '无权查看或修改银行卡号'
                          : maskedBankHint
                            ? `原值 ${maskedBankHint}（留空保持不变）`
                            : isEditOrPerfect ? '请输入银行账号' : '请输入银行卡号'
                      }
                      value={isRefundCardRestricted ? '' : refundBank.accountNumber}
                      onChange={(e) => setRefundBank((p) => ({ ...p, accountNumber: e.target.value }))}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                    />
                  </div>
                </div>
              </section>

              {/* Section 2: 租期与费用条款 */}
              <section className="space-y-3.5 rounded-[14px] border border-[#dce4ec] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#edf1f7] pb-2">
                  <h4 className="text-[13.5px] font-semibold text-[#191b2e]">租期、租金与缴费约定</h4>
                  {precheck?.landlordEndTime && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-[#245ce5]">
                      <input
                        type="checkbox"
                        disabled={isPerfect}
                        checked={alignLandlord}
                        onChange={(e) => setAlignLandlord(e.target.checked)}
                      />
                      <span>对齐房东到期日 ({precheck.landlordEndTime})</span>
                    </label>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      {!isStartDateRestricted && <span className="text-[#a43e42]">* </span>}起租日期
                    </label>
                    <input
                      type={isStartDateRestricted ? 'text' : 'date'}
                      disabled={isStartDateRestricted || isPerfect}
                      readOnly={isStartDateRestricted}
                      value={isStartDateRestricted ? '无权查看' : leaseStarttime}
                      onChange={(e) => handleStartChange(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      {!isEndDateRestricted && <span className="text-[#a43e42]">* </span>}到期日期
                    </label>
                    <input
                      type={isEndDateRestricted ? 'text' : 'date'}
                      disabled={isEndDateRestricted || isPerfect}
                      readOnly={isEndDateRestricted}
                      value={isEndDateRestricted ? '无权查看' : leaseEndtime}
                      onChange={(e) => handleEndChange(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <div className="mb-1 flex items-center justify-between text-[11.5px] text-[#526077]">
                      <span>合同租期（年 / 月 / 天）</span>
                      <div className="flex gap-1">
                        {[
                          { label: '3月', y: 0, m: 3 },
                          { label: '6月', y: 0, m: 6 },
                          { label: '1年', y: 1, m: 0 },
                          { label: '2年', y: 2, m: 0 },
                        ].map((chip) => (
                          <button
                            key={chip.label}
                            type="button"
                            disabled={isStartDateRestricted || isEndDateRestricted || isPerfect}
                            onClick={() => applyTermPreset(chip.y, chip.m, 0)}
                            className="rounded border border-[#dce4ec] bg-[#f8fafc] px-1.5 py-0.5 text-[10.5px] text-[#245ce5] hover:bg-[#e4eeff] disabled:opacity-40"
                          >
                            {chip.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <input
                        type="number"
                        min={0}
                        disabled={isStartDateRestricted || isEndDateRestricted || isPerfect}
                        value={limitYear}
                        onChange={(e) => applyTermPreset(Math.max(0, Number(e.target.value)), limitMonth, limitDay)}
                        className="h-[32px] rounded-[6px] border border-[#dce4ec] px-2 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                      />
                      <input
                        type="number"
                        min={0}
                        disabled={isStartDateRestricted || isEndDateRestricted || isPerfect}
                        value={limitMonth}
                        onChange={(e) => applyTermPreset(limitYear, Math.max(0, Number(e.target.value)), limitDay)}
                        className="h-[32px] rounded-[6px] border border-[#dce4ec] px-2 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                      />
                      <input
                        type="number"
                        min={0}
                        disabled={isStartDateRestricted || isEndDateRestricted || isPerfect}
                        value={limitDay}
                        onChange={(e) => applyTermPreset(limitYear, limitMonth, Math.max(0, Number(e.target.value)))}
                        className="h-[32px] rounded-[6px] border border-[#dce4ec] px-2 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      {!isPriceRestricted && <span className="text-[#a43e42]">* </span>}出房价格
                    </label>
                    <div className="flex gap-1">
                      <input
                        disabled={isPriceRestricted || isEditPriceUnavailable || isPerfect}
                        readOnly={isPriceRestricted}
                        value={isPriceRestricted ? '无权查看' : leasePrice}
                        onChange={(e) => setLeasePrice(e.target.value)}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                      />
                      <MwSelect
                        size="sm"
                        value={isPriceRestricted ? '' : isEditOrPerfect ? editPriceUnit : priceUnit}
                        disabled={isPriceRestricted || isEditPriceUnavailable || isPerfect}
                        placeholder={isEditOrPerfect ? '—' : undefined}
                        onChange={(e) => {
                          const unit = e.target.value as typeof priceUnit;
                          if (isEdit) setEditPriceUnit(unit);
                          else setPriceUnit(unit);
                        }}
                        className="w-28 shrink-0"
                      >
                        {Object.entries(PRICE_UNIT_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </MwSelect>
                    </div>
                  </div>
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[11.5px] text-[#526077]">
                      <span>押金 (元)</span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          disabled={isPriceRestricted || isDepositRestricted || isEditOrPerfect || useCustomIrregularPay}
                          onClick={() => {
                            setDepositMoney(leasePrice);
                            setPaymentMethod(1);
                          }}
                          className="text-[10.5px] text-[#245ce5] hover:underline disabled:opacity-40"
                        >
                          押一付一
                        </button>
                        <button
                          type="button"
                          disabled={isPriceRestricted || isDepositRestricted || isEditOrPerfect || useCustomIrregularPay}
                          onClick={() => {
                            setDepositMoney(leasePrice);
                            setPaymentMethod(3);
                          }}
                          className="text-[10.5px] text-[#245ce5] hover:underline disabled:opacity-40"
                        >
                          押一付三
                        </button>
                      </div>
                    </div>
                    <input
                      disabled={isDepositRestricted || isPerfect}
                      readOnly={isDepositRestricted}
                      value={isDepositRestricted ? '无权查看' : depositMoney}
                      onChange={(e) => setDepositMoney(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                    />
                  </div>
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[11.5px] text-[#526077]">
                      <span>付款方式</span>
                      <label className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-[#245ce5] has-[:disabled]:cursor-default has-[:disabled]:text-[#647189]">
                        <input
                          type="checkbox"
                           disabled={isEditOrPerfect}
                           checked={displayedIrregularPay}
                          onChange={(e) => setUseCustomIrregularPay(e.target.checked)}
                        />
                        不规则分期
                      </label>
                    </div>
                    <MwSelect
                      size="sm"
                      disabled={useCustomIrregularPay || isEditOrPerfect}
                      value={displayedPaymentCode}
                      placeholder={isEditOrPerfect ? '—' : undefined}
                      onChange={(e) => setPaymentMethod(Number(e.target.value))}
                      className="w-full"
                    >
                      {PAYMENT_PERIOD_OPTIONS.map((p) => (
                        <option key={p.value} value={String(p.value)}>
                          {p.label}
                        </option>
                      ))}
                      {isEditOrPerfect && displayedPaymentCode &&
                        !PAYMENT_PERIOD_OPTIONS.some((p) => String(p.value) === displayedPaymentCode) && (
                          <option value={displayedPaymentCode}>
                            {Object.hasOwn(PAYMENT_PERIOD_CODE_LABELS, displayedPaymentCode)
                              ? PAYMENT_PERIOD_CODE_LABELS[displayedPaymentCode]
                              : /^\d+$/.test(displayedPaymentCode) ? `${displayedPaymentCode}月付` : displayedPaymentCode}
                          </option>
                        )}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">收租日规则</label>
                    <div className="flex gap-1">
                      <MwSelect
                        size="sm"
                        value={displayedAdvanceType}
                        disabled={isEditOrPerfect}
                        placeholder={isEditOrPerfect ? '—' : undefined}
                        onChange={(e) => setBeforePostpone(e.target.value as typeof beforePostpone)}
                        className="flex-1"
                      >
                        {Object.entries(PAY_DAY_TYPE_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </MwSelect>
                      {displayedAdvanceType === 'FIXED' ? (
                        <input
                          type="number"
                          min={1}
                          max={31}
                          disabled={isEditOrPerfect}
                          value={isEditOrPerfect ? paymentTiming?.fixedDay ?? '' : fixedDay}
                          onChange={(e) => setFixedDay(Math.min(31, Math.max(1, Number(e.target.value))))}
                          className="h-[32px] w-16 rounded-[6px] border border-[#dce4ec] px-2 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                        />
                      ) : (
                        <input
                          type="number"
                          min={0}
                          max={90}
                          disabled={isEditOrPerfect}
                          value={isEditOrPerfect ? paymentTiming?.advanceDays ?? '' : advanceDay}
                          onChange={(e) => setAdvanceDay(Math.max(0, Number(e.target.value)))}
                          className="h-[32px] w-16 rounded-[6px] border border-[#dce4ec] px-2 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                        />
                      )}
                    </div>
                  </div>
                </div>

                {displayedIrregularPay && displayedRentStages && (
                  <fieldset disabled={isEditOrPerfect} className="min-w-0 space-y-2 rounded-[10px] border border-[#bfd6ff] bg-[#f4f8ff] p-3 disabled:opacity-55">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="font-medium text-[#185bb1]">自定义不规则分期收款计划</span>
                      <button
                        type="button"
                        onClick={() =>
                          setIrregularPayList((p) => [
                            ...p,
                            {
                              payCount: p.length + 1,
                              startDate: leaseStarttime,
                              endDate: leaseEndtime,
                              dueDate: leaseStarttime,
                              stageAmount: leasePrice,
                            },
                          ])
                        }
                        className="text-[#245ce5] hover:underline"
                      >
                        + 添加期次
                      </button>
                    </div>
                    {displayedRentStages.map((st, idx) => (
                      <div key={idx} className="grid grid-cols-5 items-center gap-1.5">
                        <input
                          type={st.startDate === '***' ? 'text' : 'date'}
                          value={st.startDate}
                          onChange={(e) => {
                            const next = [...irregularPayList];
                            next[idx] = { ...st, startDate: e.target.value };
                            setIrregularPayList(next);
                          }}
                          className="h-[28px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                        />
                        <input
                          type={st.endDate === '***' ? 'text' : 'date'}
                          value={st.endDate}
                          onChange={(e) => {
                            const next = [...irregularPayList];
                            next[idx] = { ...st, endDate: e.target.value };
                            setIrregularPayList(next);
                          }}
                          className="h-[28px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                        />
                        <input
                          type={st.dueDate === '***' ? 'text' : 'date'}
                          value={st.dueDate}
                          onChange={(e) => {
                            const next = [...irregularPayList];
                            next[idx] = { ...st, dueDate: e.target.value };
                            setIrregularPayList(next);
                          }}
                          className="h-[28px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                        />
                        <input
                          value={st.stageAmount}
                          onChange={(e) => {
                            const next = [...irregularPayList];
                            next[idx] = { ...st, stageAmount: e.target.value };
                            setIrregularPayList(next);
                          }}
                          className="h-[28px] rounded border border-[#dce4ec] bg-white px-2 font-mono text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() => setIrregularPayList((p) => p.filter((_, i) => i !== idx))}
                          className="justify-self-end text-[#a43e42]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </fieldset>
                )}

                <div className="grid grid-cols-1 gap-3 border-t border-[#edf1f7] pt-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">赠送免租天数 (天)</label>
                    <input
                      type={isGiveDaysRestricted ? 'text' : 'number'}
                      min={0}
                      disabled={isGiveDaysRestricted || isEditOrPerfect}
                      readOnly={isGiveDaysRestricted}
                      value={isGiveDaysRestricted ? '无权查看' : displayedGiveDays}
                      onChange={(e) => setGiveDays(Math.max(0, Number(e.target.value)))}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                    />
                  </div>
                  {mode === 'create' && (
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">代金券抵扣 (元)</label>
                      <input
                        value={couponAmount}
                        onChange={(e) => setCouponAmount(e.target.value)}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                      />
                    </div>
                  )}
                  {isEditOrPerfect && (
                    <label className="block text-[11.5px] text-[#526077]">
                      合同性质
                      <input
                        disabled
                        readOnly
                        value={contractNatureLabel}
                        className="mt-1 h-[32px] w-full rounded-[6px] border border-[#dce4ec] bg-[#f8fafc] px-2.5 text-[#647189]"
                      />
                    </label>
                  )}
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">租金递增约定</label>
                    <MwSelect
                      size="sm"
                      value={legacyEscalationPct ? 'legacy' : displayedEscalationType}
                      disabled={isEditOrPerfect}
                      placeholder={isEditOrPerfect ? '—' : undefined}
                      onChange={(e) => setAddType(Number(e.target.value) as typeof addType)}
                      className="w-full"
                    >
                      {Object.entries(ESCALATION_TYPE_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                      {legacyEscalationPct ? (
                        <option value="legacy">
                          每年递增 {typeof legacyEscalationPct === 'number' ? `${legacyEscalationPct}%` : legacyEscalationPct}
                        </option>
                      ) : null}
                    </MwSelect>
                  </div>
                </div>

                {(displayedEscalationType === 1 || displayedEscalationType === 2) && (
                  <div className="flex flex-wrap gap-2 rounded-[8px] bg-[#fafbfd] p-2.5">
                    {displayedEscalationValues.map((val, idx) => (
                      <label key={idx} className="flex items-center gap-1 text-[11.5px]">
                        <span>第{idx + 1}年</span>
                        <input
                          type="number"
                          value={val}
                          disabled={idx === 0 || isEditOrPerfect}
                          onChange={(e) => {
                            const next = [...escalationValues];
                            next[idx] = Number(e.target.value);
                            setEscalationValues(next);
                          }}
                          className="h-[26px] w-16 rounded border border-[#dce4ec] bg-white px-1.5 font-mono disabled:bg-[#f2f5fb]"
                        />
                        <span>{displayedEscalationType === 1 ? '%' : '元'}</span>
                      </label>
                    ))}
                  </div>
                )}

                {displayedEscalationType === 3 && (
                  <fieldset disabled={isEditOrPerfect} className="min-w-0 space-y-1.5 rounded-[8px] bg-[#fafbfd] p-2.5 disabled:opacity-55">
                    <button
                      type="button"
                      onClick={() =>
                        setIrregularIncreaseList((p) => [
                          ...p,
                          { startDate: leaseStarttime, endDate: leaseEndtime, amount: '100.00' },
                        ])
                      }
                      className="text-[11.5px] font-medium text-[#245ce5] hover:underline"
                    >
                      + 添加不规则递增段
                    </button>
                    {displayedIncreaseList.map((seg, idx) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <input
                          type={seg.startDate === '***' ? 'text' : 'date'}
                          value={seg.startDate}
                          onChange={(e) => {
                            const next = [...irregularIncreaseList];
                            next[idx] = { ...next[idx], startDate: e.target.value };
                            setIrregularIncreaseList(next);
                          }}
                          className="h-[28px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                        />
                        <input
                          type={seg.endDate === '***' ? 'text' : 'date'}
                          value={seg.endDate}
                          onChange={(e) => {
                            const next = [...irregularIncreaseList];
                            next[idx] = { ...next[idx], endDate: e.target.value };
                            setIrregularIncreaseList(next);
                          }}
                          className="h-[28px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                        />
                        <input
                          value={seg.amount}
                          onChange={(e) => {
                            const next = [...irregularIncreaseList];
                            next[idx] = { ...next[idx], amount: e.target.value };
                            setIrregularIncreaseList(next);
                          }}
                          className="h-[28px] w-24 rounded border border-[#dce4ec] bg-white px-2 font-mono text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() => setIrregularIncreaseList((p) => p.filter((_, i) => i !== idx))}
                          className="text-[#a43e42]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </fieldset>
                )}
              </section>

              {/* Section 3: 其他押金、其他付费、其他信息与备注 */}
              <section className="space-y-3 rounded-[14px] border border-[#dce4ec] bg-white p-4">
                <h4 className="border-b border-[#edf1f7] pb-2 text-[13.5px] font-semibold text-[#191b2e]">
                  其他押金、周期性付费、扩展信息与备注
                </h4>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-2.5">
                    <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-medium text-[#191b2e]">
                      <span>租客其他押金 ({displayedDeposits.length})</span>
                      <button
                        type="button"
                        disabled={isEditOrPerfect}
                        onClick={() =>
                          setOtherDeposits((p) => [
                            ...p,
                            {
                              costName: otherDepositDict[0]?.itemLabel || '门禁卡押金',
                              costMethod: 1,
                              costMoney: '100.00',
                              remark: '',
                            },
                          ])
                        }
                        className="text-[#245ce5] hover:underline disabled:text-[#647189] disabled:no-underline"
                      >
                        + 添加其他押金
                      </button>
                    </div>
                    {displayedDeposits.map((d, idx) => (
                      <div key={idx} className="mb-1.5 flex items-center gap-1.5">
                        <input
                          disabled={isEditOrPerfect}
                          value={d.costName}
                          onChange={(e) => {
                            const next = [...otherDeposits];
                            next[idx] = { ...next[idx], costName: e.target.value };
                            setOtherDeposits(next);
                          }}
                          className="h-[28px] flex-1 rounded border border-[#dce4ec] bg-white px-2 text-[11.5px]"
                        />
                        <input
                          disabled={isEditOrPerfect}
                          value={d.costMoney}
                          onChange={(e) => {
                            const next = [...otherDeposits];
                            next[idx] = { ...next[idx], costMoney: e.target.value };
                            setOtherDeposits(next);
                          }}
                          className="h-[28px] w-24 rounded border border-[#dce4ec] bg-white px-2 font-mono text-[11.5px]"
                        />
                        <button
                          type="button"
                          disabled={isEditOrPerfect}
                          onClick={() => setOtherDeposits((p) => p.filter((_, i) => i !== idx))}
                          className="text-[#a43e42]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-2.5">
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-medium text-[#191b2e]">
                      <span>租客其他付费信息</span>
                      <button
                        type="button"
                        disabled={isEditOrPerfect}
                        onClick={() => {
                          setOtherFeeDraft(otherFees.map((f) => f.costName));
                          setOtherFeeChooserOpen(true);
                        }}
                        className="text-[#245ce5] hover:underline disabled:text-[#647189] disabled:no-underline"
                      >
                        添加租客其他付费项目
                      </button>
                    </div>
                    {displayedFees.map((f, idx) => (
                      <div key={`${f.costName}-${idx}`} className="mb-1.5 flex items-center gap-1.5">
                        <span className="w-24 shrink-0 text-[11.5px] text-[#191b2e]">{f.costName}</span>
                        <MwSelect
                          size="xs"
                          value={f.costMethod == null ? '' : String(f.costMethod)}
                          disabled={isEditOrPerfect}
                          placeholder={isEditOrPerfect ? '—' : undefined}
                          onChange={(e) => {
                            const next = [...otherFees];
                            next[idx] = { ...next[idx], costMethod: Number(e.target.value) };
                            setOtherFees(next);
                          }}
                          className="flex-1"
                        >
                          {COST_METHOD_OPTIONS.map((o) => (
                            <option key={o.value} value={String(o.value)}>
                              {o.label}
                            </option>
                          ))}
                          {isEditOrPerfect && f.costMethod >= 4 &&
                            !COST_METHOD_OPTIONS.some((option) => option.value === f.costMethod) && (
                              <option value={String(f.costMethod)}>每{f.costMethod - 3}个月收取一次</option>
                            )}
                        </MwSelect>
                        <input
                          disabled={isEditOrPerfect}
                          value={f.costMoney}
                          onChange={(e) => {
                            const next = [...otherFees];
                            next[idx] = { ...next[idx], costMoney: e.target.value };
                            setOtherFees(next);
                          }}
                          className="h-[28px] w-20 rounded border border-[#dce4ec] bg-white px-2 font-mono text-[11.5px]"
                        />
                        <button
                          type="button"
                          disabled={isEditOrPerfect}
                          onClick={() => setOtherFees((p) => p.filter((_, i) => i !== idx))}
                          className="text-[#a43e42]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 其他信息动态行 */}
                <div className="rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-2.5">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-medium text-[#191b2e]">
                    <span>租客其他信息</span>
                    <button
                      type="button"
                      disabled={isPerfect}
                      onClick={() => {
                        setOtherInfoDraft(otherInfo.map((o) => o.dicName));
                        setOtherInfoChooserOpen(true);
                      }}
                      className="text-[#245ce5] hover:underline disabled:text-[#647189] disabled:no-underline"
                    >
                      添加租客其他信息项目
                    </button>
                  </div>
                  {otherInfo.map((o, idx) => (
                    <div key={`${o.dicName}-${idx}`} className="mb-1.5 flex items-center gap-2">
                      <span className="w-40 shrink-0 text-[11.5px] text-[#191b2e]">{o.dicName}</span>
                      <input
                        placeholder="填写内容"
                        value={o.infoValue}
                        onChange={(e) => {
                          setOtherInfoDirty(true);
                          const next = [...otherInfo];
                          next[idx] = { ...o, infoValue: e.target.value };
                          setOtherInfo(next);
                        }}
                        className="h-[28px] flex-1 rounded border border-[#dce4ec] bg-white px-2 text-[11.5px]"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setOtherInfoDirty(true);
                          setOtherInfo((p) => p.filter((_, i) => i !== idx));
                        }}
                        className="text-[#a43e42]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      备注信息
                      {isEditOrPerfect && <span className="text-[#647189]">（对当前租约的补充，可添加到合同中展示）</span>}
                    </label>
                    <textarea
                      rows={2}
                      maxLength={isEditOrPerfect ? 1000 : 500}
                      placeholder={isEditOrPerfect ? '限制1000字以内' : '限制500字以内'}
                      value={tenantNote}
                      onChange={(e) => setTenantNote(e.target.value)}
                      className="w-full rounded-[6px] border border-[#dce4ec] p-2 text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      {isEditOrPerfect ? (
                        <>
                          内部备注
                          <span className="text-[#647189]">（对当前租约的备注信息，一般不对外展示，用于内部查看）</span>
                        </>
                      ) : '内部备注（不展示给租客）'}
                    </label>
                    <textarea
                      rows={2}
                      maxLength={isEditOrPerfect ? 1000 : undefined}
                      placeholder={isEditOrPerfect ? '限制1000字以内' : undefined}
                      value={internalRemark}
                      onChange={(e) => setInternalRemark(e.target.value)}
                      className="w-full rounded-[6px] border border-[#dce4ec] p-2 text-[12px]"
                    />
                  </div>
                </div>
              </section>
          </>}
          <p className="text-[11.5px] text-[#647189]">
            {isPerfect
              ? '完善模式：核心合同字段不可修改，可补充其他资料'
              : isEdit
                ? '付款方式、递增约定及其他费用按当前合同显示，仅供查看'
                : '提交前将进行核验门禁、年龄与周期合法性校验'}
          </p>
        </div>
      </QftFormDialog>
    </>
  );
}

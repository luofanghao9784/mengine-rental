'use client';

import { isContactDisplayPlaceholder } from '@mengine/contracts';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { useWorkStores } from '@/lib/work-stores';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  FileText,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import {
  BANK_LIST_OPTIONS,
  calculateEndDateByTerm,
  CERT_TYPE_LABELS,
  DECORATION_STATE_OPTIONS,
  deriveTermFromDates,
  ENTRUST_TYPE_LABELS,
  ESCALATION_TYPE_LABELS,
  extractDictOptions,
  flattenOrgTree,
  HOUSING_TYPE_OPTIONS,
  LANDLORD_OTHER_FEE_METHOD_OPTIONS,
  LANDLORD_REPAIR_PLAN_AMOUNT_CONFIG,
  LANDLORD_REPAIR_PLAN_LABELS,
  PAY_DAY_TYPE_LABELS,
  PAYMENT_PERIOD_OPTIONS,
  PRICE_UNIT_LABELS,
  RENT_FREE_MODE_LABELS,
  type DictionaryTreeCategory,
  type OrgTreeNode,
} from '@/components/property/property-labels';
import { SearchableMemberSelect, type SearchableOption } from '@/components/property/searchable-member-select';
import { QftFormDialog } from '@/components/qft/qft-form-dialog';
import { RegisterProjectStepBar, RegisterUncollectedStepPlaceholder, useRegisterFormUnsaved, type RegisterProjectWizardStep } from '@/components/qft/register-form-qft';
import { useSessionRequest } from '@/lib/use-session-request';
import { normalizeMoneyInput } from '@/lib/format';
import {
  DEFAULT_CENTRALIZED_ROOM_TYPES,
  resolveCentralizedRoomTypesForWizardSession,
  type CentralizedRoomTypeDraft,
} from '@/components/property/register-landlord-room-types';

/**
 * 产权人分组稳定标识。仅用于编辑合并，不含任何身份信息。
 * 新行随机生成；读取旧数据时沿用接口回填的 rowKey。
 */
function createOwnershipRowKey(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  return `owner-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface RegisterLandlordModalProps {
  open: boolean;
  mode: 'create' | 'edit' | 'perfect';
  defaultBusinessType?: 'WHOLE' | 'JOINT' | 'CENTRALIZED';
  housingId?: string | null;
  /** 集中式「保存并结束」后从项目信息继续登记（第 2/3 步） */
  continueCentralizedProject?: boolean;
  onClose: () => void;
  onSuccess: (message: string) => void;
}

interface CommunityOption {
  id: string;
  communityName: string;
  cityId?: string;
}

interface ContractTemplateOption {
  id: string;
  templateName: string;
  businessType: string;
  rentType: string;
  isActive: boolean;
}

interface ExpendBillPreviewStage {
  payCount: number;
  startDate: string;
  endDate: string;
  dueDate: string;
  freeRentDays: number;
  stageAmount: string;
  deductionAmount?: string;
  payableAmount?: string;
}

interface ExpendBillDepositBill {
  name: '缴纳押金';
  startDate: string;
  endDate: string;
  dueDate: string;
  amount: string;
}

interface ExpendBillPreviewResp {
  stages: ExpendBillPreviewStage[];
  depositBill?: ExpendBillDepositBill | null;
  totalRent: string;
  totalDeposit: string;
  totalFreeRentDeduction: string;
  totalRepairDeduction: string;
  totalOtherAdd: string;
  totalOtherDeduct: string;
  totalPayable: string;
  postFreeRentDays?: number;
  postFreeRentEndDate?: string | null;
  annualFreeRentDays: number[];
  extendedEndDate: string | null;
  expendBillList: ExpendBillPreviewStage[];
}

interface LandlordDetailResp {
  id: string;
  storeId: string;
  groupId: string | null;
  communityId: string;
  communityName: string;
  businessType: 'WHOLE' | 'JOINT' | 'CENTRALIZED';
  trustType: 'LEASED_FROM_LANDLORD' | 'SELF_OWNED';
  houseCode: string;
  building: string | null;
  unitName: string | null;
  doorNumber: string | null;
  huxing: string | null;
  floorNumber: number | null;
  totalFloors: number | null;
  hasElevator: boolean;
  housingType?: string | null;
  decorationStateCode?: string | null;
  ownerFloorPrice: string | null;
  joePrice: string | null;
  extendType: number | null;
  extendLeaseDay: number;
  extendRepairAmount: string;
  salesmanMemberId: string | null;
  helperMemberId: string | null;
  butlerMemberId: string | null;
  landlordNature: 'PERSONAL' | 'ENTERPRISE';
  landlordName: string | null;
  landlordPhoneMasked: string | null;
  landlordIdCardMasked: string | null;
  enterpriseName: string | null;
  payeeAccount: {
    transferAccounts?: string | null;
    accountNumberMasked?: string | null;
    transferBank?: string | null;
  } | null;
  propertyOwnershipMeta: Record<string, unknown> | null;
  utilityCardNumbers: {
    waterCardNo?: string | null;
    electricCardNo?: string | null;
    gasCardNo?: string | null;
  } | null;
  deliveryItems: Array<{ itemCode: string; itemName: string; quantity: number; condition: string }>;
  channelDicId?: string | null;
  landlordContract: {
    id: string;
    contractNo: string;
    hostingStartTime: string | null;
    hostingEndTime: string | null;
    rentPrice: string | null;
    depositMoney: string | null;
    paymentMethod: number;
    priceUnit?: 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY';
    beforePostpone?: 'ADVANCE' | 'POSTPONE' | 'FIXED';
    advanceType?: 'ADVANCE' | 'POSTPONE' | 'FIXED';
    advanceDay?: number;
    advanceDays?: number;
    fixedDay?: number | null;
    extendType: number | null;
    extendLeaseDay: number;
    extendRepairAmount: string | null;
    freeRentType: number;
    freeRentDays?: number;
    freeRentConfig?: {
      freeRentYear?: number;
      freeRentMonth?: number;
      freeRentDay?: number;
      annualFreeRentDays?: number[];
      irregularFreeRentList?: Array<{ startDate: string; endDate: string; freeRentDays: number }>;
      externalPreFreeRentDays?: number;
    } | null;
    addType: number;
    escalationType?: number;
    escalationConfig?: {
      escalationValues?: number[];
      irregularIncreaseList?: Array<{ startDate: string; endDate: string; amount: string }>;
    } | null;
  } | null;
  incompleteCentralizedProject?: boolean;
  centralizedRoomTypesDraft?: Array<{
    roomTypeName?: string;
    pricingAmount?: string;
    insideAreaSqm?: string;
    roomNumbers?: string[];
  }>;
  _fieldPermissions?: Record<string, boolean>;
  _coreRestrictedFields?: Record<string, boolean>;
  version: number;
}

interface InitialLandlordEditSnapshot {
  groupId: string;
  communityId: string;
  building: string;
  unitName: string;
  doorNumber: string;
  huxing: string;
  floorNumber: string;
  totalFloors: string;
  hasElevator: boolean;
  landlordName: string;
  salesmanMemberId: string;
  helperMemberId: string;
  butlerMemberId: string;
  channelDicId: string;
  hostingStartTime: string;
  hostingEndTime: string;
  joePrice: string;
  priceUnit: 'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY';
  depositMoney: string;
  paymentMethod: number;
  beforePostpone: 'ADVANCE' | 'POSTPONE' | 'FIXED';
  advanceDay: number;
  fixedDay: number | null;
  freeRentType: 0 | 1 | 2 | 3 | 4 | 5;
  freeRentYear: number;
  freeRentMonth: number;
  freeRentDay: number;
  annualFreeRentDays: number[];
  irregularFreeRentList: Array<{ startDate: string; endDate: string; freeRentDays: number }>;
  externalPreFreeRentDays: number | null;
  addType: 0 | 1 | 2 | 3;
  escalationValues: number[];
  irregularIncreaseList: Array<{ startDate: string; endDate: string; amount: string }>;
  extendType: 1 | 2 | 3 | 4 | 5;
  extendLeaseDay: number;
  extendRepairAmount: string;
  transferAccounts: string;
  transferBank: string;
  waterCardNo: string;
  electricCardNo: string;
  gasCardNo: string;
}

/** mengine 内部文案，非全房通原文。编辑 / 完善 / 续登详情未返回时共用。 */
const LANDLORD_DETAIL_LOADING_MESSAGE = '正在加载房东信息，请稍候';

/** 续登房型租金含掩码时拦住提交，避免把 `***` 写成金额或换成示例租金。 */
const MASKED_ROOM_PRICE_MESSAGE = '金额已遮蔽，不能把掩码提交为房型租金';

function containsMaskMarker(value: string): boolean {
  return value.includes('*');
}

function landlordDetailLoadFailedMessage(error: unknown): string {
  const status =
    typeof error === 'object' && error !== null && 'status' in error && typeof (error as { status: unknown }).status === 'number'
      ? (error as { status: number }).status
      : undefined;
  if (status === 403) return '房东信息加载失败：无权查看该项目';
  if (status === 404) return '房东信息加载失败：未找到该项目';
  return '房东信息加载失败，请稍后重试';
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

function computeDistributedFreeDays(totalDays: number, years: number): number[] {
  const safeYears = Math.max(1, years);
  const base = Math.floor(totalDays / safeYears);
  const rem = totalDays % safeYears;
  const arr = Array.from({ length: safeYears }, () => base);
  arr[arr.length - 1] += rem;
  return arr;
}

export function RegisterLandlordModal({
  open,
  mode,
  defaultBusinessType = 'WHOLE',
  housingId,
  continueCentralizedProject = false,
  onClose,
  onSuccess,
}: RegisterLandlordModalProps) {
  const apiRequest = useSessionRequest();
  const queryClient = useQueryClient();
  const { profile } = useAuth();
  const { data: workStores } = useWorkStores();
  const isEditOrPerfect = mode === 'edit' || mode === 'perfect';
  const isPerfect = mode === 'perfect';

  const today = new Date().toISOString().slice(0, 10);
  const defaultEnd = calculateEndDateByTerm(today, 3, 0, 0);

  const [businessType, setBusinessType] = useState<'WHOLE' | 'JOINT' | 'CENTRALIZED'>(defaultBusinessType);
  const [trustType, setTrustType] = useState<'LEASED_FROM_LANDLORD' | 'SELF_OWNED'>('LEASED_FROM_LANDLORD');
  const [wizardStep, setWizardStep] = useState<RegisterProjectWizardStep>(1);
  /** 合租「核对账单后下一步」的最小衔接：第 2 步分配房间待核，占位不编字段 */
  const [jointStep, setJointStep] = useState<1 | 2>(1);
  /** 继续登记：房东详情异步返回时勿把用户已前进到的第 3 步打回第 2 步 */
  const continueCentralizedHydratedRef = useRef(false);
  const formUnsaved = useRegisterFormUnsaved(open, mode === 'create');
  const [billPreviewOpen, setBillPreviewOpen] = useState(false);
  const [billPreview, setBillPreview] = useState<ExpendBillPreviewResp | null>(null);

  // Basic housing fields
  const [storeId, setStoreId] = useState('');
  const defaultStoreApplyingRef = useRef(false);
  const [groupId, setGroupId] = useState('');
  const [communityId, setCommunityId] = useState('');
  const [newCommunityOpen, setNewCommunityOpen] = useState(false);
  const [newCommunityName, setNewCommunityName] = useState('');
  const [newCommunityAddr, setNewCommunityAddr] = useState('');
  const [houseCode, setHouseCode] = useState('');
  const houseCodeRevision = useRef(0);
  const [building, setBuilding] = useState('');
  const [unitName, setUnitName] = useState('');
  const [doorNumber, setDoorNumber] = useState('');
  const [floorNumber, setFloorNumber] = useState('3');
  const [totalFloors, setTotalFloors] = useState('18');
  const [hasElevator, setHasElevator] = useState(true);
  const [housingType, setHousingType] = useState('毛坯房');
  const [insideAreaSqm, setInsideAreaSqm] = useState('88.00');
  const [bedroomCount, setBedroomCount] = useState(3);
  const [livingRoomCount, setLivingRoomCount] = useState(1);
  const [kitchenCount, setKitchenCount] = useState(1);
  const [bathroomCount, setBathroomCount] = useState(1);
  const [decorationStateCode, setDecorationStateCode] = useState('FINE');
  const [roomCount, setRoomCount] = useState(3);
  const [defaultPricingAmount, setDefaultPricingAmount] = useState('3200.00');
  const [projectDescription, setProjectDescription] = useState('');

  // Centralized room types (Step 2 & 3)
  const [roomTypes, setRoomTypes] = useState<CentralizedRoomTypeDraft[]>(DEFAULT_CENTRALIZED_ROOM_TYPES);
  const roomTypesRef = useRef(roomTypes);
  roomTypesRef.current = roomTypes;
  const roomTypesUserEditedRef = useRef(false);
  const roomTypesSessionKeyRef = useRef<string | null>(null);

  const commitRoomTypes = (updater: React.SetStateAction<CentralizedRoomTypeDraft[]>) => {
    roomTypesUserEditedRef.current = true;
    setRoomTypes(updater);
  };

  // Landlord & contract fields
  const [landlordNature, setLandlordNature] = useState<'PERSONAL' | 'ENTERPRISE'>('PERSONAL');
  const [contractType, setContractType] = useState<'ENTRUST_MANAGED' | 'PAPER_ARCHIVE' | 'STANDARD_ELECTRONIC'>(
    'ENTRUST_MANAGED',
  );
  const [templateId, setTemplateId] = useState('');
  const [landlordName, setLandlordName] = useState('');
  const [landlordIdType, setLandlordIdType] = useState('ID_CARD');
  const [landlordIdCard, setLandlordIdCard] = useState('');
  const [contactType, setContactType] = useState<'MOBILE' | 'LANDLINE'>('MOBILE');
  const [landlordPhone, setLandlordPhone] = useState('');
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

  // Ownership sub-modal
  const [ownershipModalOpen, setOwnershipModalOpen] = useState(false);
  const [ownershipInfo, setOwnershipInfo] = useState({
    location: '',
    certName: '不动产权证',
    certNo: '',
    parcelRightNo: '',
    houseSaleContract: '',
    otherProofDocs: '',
    ownerName: '',
    ownerIdType: '身份证',
    ownerIdCard: '',
    ownerPhone: '',
    additionalOwners: [] as Array<{
      rowKey: string;
      ownerName: string;
      ownerPhone: string;
      ownerIdType: string;
      ownerIdCard: string;
    }>,
    certPhotoUrlsText: '',
    entrustDocUrlsText: '',
  });

  // Payee bank
  const [payeeAccount, setPayeeAccount] = useState({
    transferAccounts: '',
    accountNumber: '',
    transferBank: '中国工商银行',
  });
  const [payeeNameTouched, setPayeeNameTouched] = useState(false);

  // Staff & Channel & Partners
  const [salesmanMemberId, setSalesmanMemberId] = useState('');
  const [helperMemberId, setHelperMemberId] = useState('');
  const [butlerMemberId, setButlerMemberId] = useState('');
  const [channelDicId, setChannelDicId] = useState('');
  const [partners] = useState<Array<{ partnerMemberId: string; ratioPct: number }>>([]);

  // Hosting terms
  const [hostingStartTime, setHostingStartTime] = useState(today);
  const [hostingEndTime, setHostingEndTime] = useState(defaultEnd);
  const [limitYear, setLimitYear] = useState(3);
  const [limitMonth, setLimitMonth] = useState(0);
  const [limitDay, setLimitDay] = useState(0);
  const [joePrice, setJoePrice] = useState('2600.00');
  const [priceUnit, setPriceUnit] = useState<'PER_MONTH' | 'PER_SQM_MONTH' | 'PER_HALF_MONTH' | 'PER_DAY'>('PER_MONTH');
  const [depositMoney, setDepositMoney] = useState('2600.00');
  const [paymentMethod, setPaymentMethod] = useState(3);
  const [beforePostpone, setBeforePostpone] = useState<'ADVANCE' | 'POSTPONE' | 'FIXED'>('ADVANCE');
  const [advanceDay, setAdvanceDay] = useState(5);
  const [fixedDay, setFixedDay] = useState(1);

  // Free rent
  const [freeRentType, setFreeRentType] = useState<0 | 1 | 2 | 3 | 4 | 5>(0);
  const [freeRentYear, setFreeRentYear] = useState(0);
  const [freeRentMonth, setFreeRentMonth] = useState(0);
  const [freeRentDay, setFreeRentDay] = useState(0);
  const [annualFreeRentDays, setAnnualFreeRentDays] = useState<number[]>([0, 0, 0]);
  const [irregularFreeRentList, setIrregularFreeRentList] = useState<
    Array<{ startDate: string; endDate: string; freeRentDays: number }>
  >([]);
  const [externalPreFreeRentDays, setExternalPreFreeRentDays] = useState<number | null>(null);

  // Escalation
  const [addType, setAddType] = useState<0 | 1 | 2 | 3>(0);
  const [escalationValues, setEscalationValues] = useState<number[]>([0, 0, 0]);
  const [irregularIncreaseList, setIrregularIncreaseList] = useState<
    Array<{ startDate: string; endDate: string; amount: string }>
  >([]);

  // Repair plan
  const [extendType, setExtendType] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [extendLeaseDay, setExtendLeaseDay] = useState(30);
  const [extendRepairAmount, setExtendRepairAmount] = useState('0.00');

  // Delivery, utility cards, other fees, remarks
  const [deliveryMeters, setDeliveryMeters] = useState({
    coldWater: '',
    hotWater: '',
    electricity: '',
    gas: '',
  });
  const [utilityCardNumbers, setUtilityCardNumbers] = useState({
    waterCardNo: '',
    electricCardNo: '',
    gasCardNo: '',
  });
  const [coverWithdraw, setCoverWithdraw] = useState<
    Array<{ costName: string; costMethod: number; costMoney: string; remark: string }>
  >([]);
  const [withdraw, setWithdraw] = useState<
    Array<{ costName: string; costMethod: number; costMoney: string; remark: string }>
  >([]);
  const [contractRemark, setContractRemark] = useState('');
  const [internalRemark, setInternalRemark] = useState('');

  // Edit / Perfect state
  const [detailVersion, setDetailVersion] = useState(1);
  const [maskedHints, setMaskedHints] = useState<{
    phone?: string | null;
    idCard?: string | null;
    bankAcc?: string | null;
  }>({});
  const [lockedInPerfect, setLockedInPerfect] = useState<{
    start?: boolean;
    end?: boolean;
    price?: boolean;
    deposit?: boolean;
    salesman?: boolean;
    helper?: boolean;
  }>({});
  const [initialCoreSnapshot, setInitialCoreSnapshot] = useState('');
  const [initialLandlordSnap, setInitialLandlordSnap] = useState<InitialLandlordEditSnapshot | null>(null);
  const [huxingDirty, setHuxingDirty] = useState(false);
  const [channelDirty, setChannelDirty] = useState(false);
  const [contractRemarkDirty, setContractRemarkDirty] = useState(false);
  const [internalRemarkDirty, setInternalRemarkDirty] = useState(false);
  const [freeRentDirty, setFreeRentDirty] = useState(false);
  const [escalationDirty, setEscalationDirty] = useState(false);
  const [extendDirty, setExtendDirty] = useState(false);
  const [payeeBankDirty, setPayeeBankDirty] = useState(false);
  const [ownershipDirty, setOwnershipDirty] = useState(false);
  const [enterpriseDirty, setEnterpriseDirty] = useState(false);
  const [remakeBillPromptOpen, setRemakeBillPromptOpen] = useState(false);

  const [overlapConfirm, setOverlapConfirm] = useState<{
    open: boolean;
    conflicts: Array<{ houseCode: string; doorNumber: string; reason: string; contractStart?: string; contractEnd?: string }>;
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Reference Queries
  const { data: orgTree } = useQuery({
    queryKey: ['org-tree'],
    enabled: open,
    queryFn: async () => (await apiRequest<OrgTreeNode[]>('/api/v1/org/tree')).data,
  });

  const { data: communities, refetch: refetchCommunities } = useQuery({
    queryKey: ['communities'],
    enabled: open,
    queryFn: async () => (await apiRequest<CommunityOption[]>('/api/v1/properties/communities')).data,
  });

  const { data: dictTree } = useQuery({
    queryKey: ['dictionaries-tree'],
    enabled: open,
    queryFn: async () => (await apiRequest<DictionaryTreeCategory[]>('/api/v1/dictionaries/tree')).data,
  });

  const { data: templates } = useQuery({
    queryKey: ['contract-templates-landlord', businessType],
    enabled: open,
    queryFn: async () =>
      (await apiRequest<ContractTemplateOption[]>(`/api/v1/contract-templates?rentType=LANDLORD_PAYABLE`)).data,
  });

  const { data: defaultSets } = useQuery({
    queryKey: ['leasing-default-sets', businessType],
    enabled: open && mode === 'create',
    queryFn: async () =>
      (await apiRequest<Record<string, unknown>>(`/api/v1/leasing/sets/default/${businessType}`)).data,
  });

  const {
    data: landlordDetail,
    isError: landlordDetailIsError,
    error: landlordDetailError,
  } = useQuery({
    queryKey: ['housing-landlord-detail', housingId],
    enabled: open && (isEditOrPerfect || continueCentralizedProject) && Boolean(housingId),
    queryFn: async () => (await apiRequest<LandlordDetailResp>(`/api/v1/housings/${housingId}/landlord-detail`)).data,
  });

  const { stores: orgStores, groups, members } = useMemo(() => flattenOrgTree(orgTree), [orgTree]);
  const stores = mode === 'create' ? workStores : orgStores;
  const defaultStoreId = profile?.workContext?.currentWorkStoreId ??
    stores?.find((store) => store.id === profile?.storeId)?.id ?? stores?.[0]?.id ?? '';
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
  const storeGroups = useMemo(() => groups.filter((g) => g.storeId === storeId), [groups, storeId]);

  const fetchNextHouseCode = React.useCallback(async (targetStoreId: string, biz: 'WHOLE' | 'JOINT' | 'CENTRALIZED') => {
    const revision = ++houseCodeRevision.current;
    let nextCode: string | undefined;
    try {
      const params = new URLSearchParams({ businessType: biz });
      if (targetStoreId) params.set('storeId', targetStoreId);
      const res = await apiRequest<{ nextHouseCode: string }>(`/api/v1/housings/next-code?${params.toString()}`);
      nextCode = res.data?.nextHouseCode;
    } catch {
      nextCode = `${biz === 'CENTRALIZED' ? 'JZ' : biz === 'JOINT' ? 'HZ' : 'MH'}-${Date.now().toString().slice(-4)}`;
    }
    // 只接受最近一次取号；取号期间手填过编号或已离开本次登记，就不再回填。
    if (nextCode && revision === houseCodeRevision.current) setHouseCode(nextCode);
  }, [apiRequest]);

  // Initialize defaults when opening in create mode.
  // Room-type drafts are applied in a separate effect so a late landlordDetail
  // can fill them without resetting the wizard step.
  useEffect(() => {
    if (!open) {
      continueCentralizedHydratedRef.current = false;
      return;
    }
    setErrorMsg(null);
    setBillPreviewOpen(false);
    setBillPreview(null);
    setOverlapConfirm(null);
    setRemakeBillPromptOpen(false);
    setWizardStep(continueCentralizedProject ? 2 : 1);
    setJointStep(1);

    if (mode === 'create' && !continueCentralizedProject) {
      setBusinessType(defaultBusinessType);
      setTrustType('LEASED_FROM_LANDLORD');
      const initStore = defaultStoreId;
      defaultStoreApplyingRef.current = Boolean(initStore);
      setStoreId(initStore);
      setGroupId('');
      setCommunityId(communities?.[0]?.id || '');
      setBuilding('');
      setUnitName('');
      setDoorNumber(defaultBusinessType === 'CENTRALIZED' ? '' : '');
      setBedroomCount(3);
      setLivingRoomCount(1);
      setKitchenCount(1);
      setBathroomCount(1);
      setHuxingDirty(false);
      setRoomCount(defaultBusinessType === 'JOINT' ? 3 : 1);
      setLandlordNature('PERSONAL');
      setContractType('ENTRUST_MANAGED');
      setLandlordName('');
      setLandlordIdCard('');
      setLandlordPhone('');
      setPayeeAccount({ transferAccounts: '', accountNumber: '', transferBank: '中国工商银行' });
      setPayeeNameTouched(false);
      setChannelDicId('');
      setHostingStartTime(today);
      setHostingEndTime(calculateEndDateByTerm(today, 3, 0, 0));
      setLimitYear(3);
      setLimitMonth(0);
      setLimitDay(0);
      setPriceUnit('PER_MONTH');
      setBeforePostpone('ADVANCE');
      setAdvanceDay(5);
      setFixedDay(1);
      setFreeRentType(0);
      setFreeRentYear(0);
      setFreeRentMonth(0);
      setFreeRentDay(0);
      setAnnualFreeRentDays([0, 0, 0]);
      setIrregularFreeRentList([]);
      setExternalPreFreeRentDays(null);
      setAddType(0);
      setEscalationValues([0, 0, 0]);
      setIrregularIncreaseList([]);
      setExtendType(1);
      setExtendLeaseDay(30);
      setExtendRepairAmount('0.00');
      setCoverWithdraw([]);
      setWithdraw([]);
      setContractRemark('');
      setInternalRemark('');
      setMaskedHints({});
      setLockedInPerfect({});
      setInitialLandlordSnap(null);
      setChannelDirty(false);
      setContractRemarkDirty(false);
      setInternalRemarkDirty(false);
      setFreeRentDirty(false);
      setEscalationDirty(false);
      setExtendDirty(false);
      setPayeeBankDirty(false);
      setOwnershipDirty(false);
      setOwnershipInfo({
        location: '',
        certName: '不动产权证',
        certNo: '',
        parcelRightNo: '',
        houseSaleContract: '',
        otherProofDocs: '',
        ownerName: '',
        ownerIdType: '身份证',
        ownerIdCard: '',
        ownerPhone: '',
        additionalOwners: [],
        certPhotoUrlsText: '',
        entrustDocUrlsText: '',
      });
      setEnterpriseDirty(false);
      if (initStore) {
        void fetchNextHouseCode(initStore, defaultBusinessType);
      }
    }
    // Open/mode reset only. `communities`, `stores`, and `today` are read for the
    // initial snapshot; re-running when they change would wipe an in-progress form.
    if (continueCentralizedProject) {
      setBusinessType('CENTRALIZED');
    }
    return () => {
      defaultStoreApplyingRef.current = false;
      houseCodeRevision.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, defaultBusinessType, continueCentralizedProject]);

  // 续登详情加载失败时直接提示，避免用户对着示例房号继续点确认。
  useEffect(() => {
    if (!open || !continueCentralizedProject || !housingId || !landlordDetailIsError) return;
    setErrorMsg(landlordDetailLoadFailedMessage(landlordDetailError));
  }, [open, continueCentralizedProject, housingId, landlordDetailIsError, landlordDetailError]);

  // 在按钮可交互前应用草稿，避免详情到达时短暂露出上一轮房型或示例行。
  useLayoutEffect(() => {
    const incomingDraft =
      continueCentralizedProject && landlordDetailIsError
        ? []
        : continueCentralizedProject && landlordDetail
          ? (landlordDetail.centralizedRoomTypesDraft ?? [])
          : null;
    const resolved = resolveCentralizedRoomTypesForWizardSession(
      {
        sessionKey: roomTypesSessionKeyRef.current,
        roomTypes: roomTypesRef.current,
        userEdited: roomTypesUserEditedRef.current,
      },
      {
        open,
        sessionKey: `${housingId ?? 'new'}:${continueCentralizedProject ? 'continue' : mode}`,
        incomingDraft,
        emptyDraftClearsExampleRooms: continueCentralizedProject,
      },
    );
    roomTypesSessionKeyRef.current = resolved.sessionKey;
    roomTypesUserEditedRef.current = resolved.userEdited;
    if (resolved.roomTypes !== roomTypesRef.current) {
      roomTypesRef.current = resolved.roomTypes;
      setRoomTypes(resolved.roomTypes);
    }
  }, [open, housingId, mode, continueCentralizedProject, landlordDetail, landlordDetailIsError]);

  // Apply store default settings when loaded in create mode
  useEffect(() => {
    if (!open || mode !== 'create' || !defaultSets) return;
    if (typeof defaultSets.advanceDay === 'number') setAdvanceDay(defaultSets.advanceDay);
    if (defaultSets.beforePostpone === 'ADVANCE' || defaultSets.beforePostpone === 'POSTPONE' || defaultSets.beforePostpone === 'FIXED') {
      setBeforePostpone(defaultSets.beforePostpone);
    }
    if (typeof defaultSets.fixedDay === 'number') setFixedDay(defaultSets.fixedDay);
    if (typeof defaultSets.paymentMethod === 'number' && defaultSets.paymentMethod > 0) {
      setPaymentMethod(defaultSets.paymentMethod);
    }
  }, [open, mode, defaultSets]);

  // 初始化安排写入默认门店后，当前渲染仍可能读到空门店；等门店生效再允许补齐。
  useEffect(() => {
    if (!open || mode !== 'create') return;
    if (storeId) {
      defaultStoreApplyingRef.current = false;
    } else if (defaultStoreId && !defaultStoreApplyingRef.current) {
      defaultStoreApplyingRef.current = true;
      setStoreId(defaultStoreId);
      if (!continueCentralizedProject) void fetchNextHouseCode(defaultStoreId, businessType);
    }
    if (!communityId && communities && communities.length > 0) {
      setCommunityId(communities[0].id);
    }
  }, [open, mode, continueCentralizedProject, defaultStoreId, communities, storeId, communityId, businessType, fetchNextHouseCode]);

  // Populate edit/perfect/继续登记 from landlordDetail
  useEffect(() => {
    if (!open || (!isEditOrPerfect && !continueCentralizedProject) || !landlordDetail) return;
    setBusinessType(landlordDetail.businessType);
    setTrustType(landlordDetail.trustType);
    setStoreId(landlordDetail.storeId);
    const initGroupId = landlordDetail.groupId || '';
    const initCommId = landlordDetail.communityId;
    const initBld = landlordDetail.building || '';
    const initUnit = landlordDetail.unitName || '';
    const initDoor = landlordDetail.doorNumber || '';
    const initFloor = landlordDetail.floorNumber !== null ? String(landlordDetail.floorNumber) : '';
    const initTotalFloors = landlordDetail.totalFloors !== null ? String(landlordDetail.totalFloors) : '';
    setGroupId(initGroupId);
    setCommunityId(initCommId);
    if (continueCentralizedProject) houseCodeRevision.current += 1;
    setHouseCode(landlordDetail.houseCode);
    setBuilding(initBld);
    setUnitName(initUnit);
    setDoorNumber(initDoor);
    const rawHuxing = landlordDetail.huxing || '';
    const huxingMatch = /^(\d+)室(\d+)厅(\d+)厨(\d+)卫/.exec(rawHuxing);
    if (huxingMatch) {
      setBedroomCount(Number(huxingMatch[1]));
      setLivingRoomCount(Number(huxingMatch[2]));
      setKitchenCount(Number(huxingMatch[3]));
      setBathroomCount(Number(huxingMatch[4]));
    } else {
      setBedroomCount(3);
      setLivingRoomCount(1);
      setKitchenCount(1);
      setBathroomCount(1);
    }
    setHuxingDirty(false);
    setFloorNumber(initFloor);
    setTotalFloors(initTotalFloors);
    setHasElevator(landlordDetail.hasElevator);
    setHousingType(landlordDetail.housingType || '毛坯房');
    setDecorationStateCode(landlordDetail.decorationStateCode || 'FINE');
    setLandlordNature(landlordDetail.landlordNature || 'PERSONAL');
    const initLandlordName = landlordDetail.landlordName || '';
    setLandlordName(initLandlordName);
    setLandlordPhone('');
    setLandlordIdCard('');
    setEnterpriseInfo((prev) => ({
      ...prev,
      companyName: landlordDetail.enterpriseName || '',
    }));
    const initPayeeAcc = landlordDetail.payeeAccount?.transferAccounts || '';
    const initPayeeBank = landlordDetail.payeeAccount?.transferBank || '';
    setPayeeAccount({
      transferAccounts: initPayeeAcc,
      accountNumber: '',
      transferBank: initPayeeBank,
    });
    setMaskedHints({
      phone: landlordDetail.landlordPhoneMasked,
      idCard: landlordDetail.landlordIdCardMasked,
      bankAcc: landlordDetail.payeeAccount?.accountNumberMasked,
    });
    const initSalesman = landlordDetail.salesmanMemberId || '';
    const initHelper = landlordDetail.helperMemberId || '';
    const initButler = landlordDetail.butlerMemberId || '';
    const initChannelDicId = landlordDetail.channelDicId || '';
    setSalesmanMemberId(initSalesman);
    setHelperMemberId(initHelper);
    setButlerMemberId(initButler);
    setChannelDicId(initChannelDicId);
    const initWater = landlordDetail.utilityCardNumbers?.waterCardNo || '';
    const initElec = landlordDetail.utilityCardNumbers?.electricCardNo || '';
    const initGas = landlordDetail.utilityCardNumbers?.gasCardNo || '';
    setUtilityCardNumbers({
      waterCardNo: initWater,
      electricCardNo: initElec,
      gasCardNo: initGas,
    });

    const lc = landlordDetail.landlordContract;
    const startVal = lc?.hostingStartTime || today;
    const endVal = lc?.hostingEndTime || defaultEnd;
    const rawPrice = lc?.rentPrice ?? landlordDetail.joePrice ?? landlordDetail.ownerFloorPrice ?? null;
    const rawDep = lc?.depositMoney ?? null;
    const priceVal = rawPrice ?? '';
    const depVal = rawDep ?? '';
    const pmVal = lc?.paymentMethod && lc.paymentMethod > 0 ? lc.paymentMethod : 1;
    const initPriceUnit = lc?.priceUnit || 'PER_MONTH';
    const initBeforePostpone = lc?.beforePostpone ?? lc?.advanceType ?? 'ADVANCE';
    const initAdvanceDay = lc?.advanceDay ?? lc?.advanceDays ?? 5;
    const initFixedDay = lc?.fixedDay ?? null;
    const initFreeRentType = (lc?.freeRentType ?? 0) as 0 | 1 | 2 | 3 | 4 | 5;
    const freeCfg = lc?.freeRentConfig || {};
    const initFreeY = Number(freeCfg.freeRentYear ?? 0);
    const initFreeM = Number(freeCfg.freeRentMonth ?? 0);
    let initFreeD = Number(freeCfg.freeRentDay ?? 0);
    const initExtPreDays =
      freeCfg.externalPreFreeRentDays !== undefined && freeCfg.externalPreFreeRentDays !== null
        ? Math.max(0, Number(freeCfg.externalPreFreeRentDays) || 0)
        : null;
    if (
      initFreeRentType === 4 &&
      initFreeY === 0 &&
      initFreeM === 0 &&
      initFreeD === 0 &&
      initExtPreDays !== null &&
      initExtPreDays > 0 &&
      initExtPreDays <= 365
    ) {
      initFreeD = initExtPreDays;
    }
    const derived = deriveTermFromDates(startVal, endVal);
    const initYearsSpan = Math.max(1, derived.years + (derived.months > 0 || derived.days > 0 ? 1 : 0));
    const initAnnualFree = Array.isArray(freeCfg.annualFreeRentDays)
      ? freeCfg.annualFreeRentDays.map((v) => Math.max(0, Number(v) || 0))
      : computeDistributedFreeDays(initFreeY * 360 + initFreeM * 30 + initFreeD, initYearsSpan);
    const initIrregularFree = Array.isArray(freeCfg.irregularFreeRentList)
      ? freeCfg.irregularFreeRentList.map((seg) => ({
          startDate: String(seg.startDate || ''),
          endDate: String(seg.endDate || ''),
          freeRentDays: Math.max(0, Number(seg.freeRentDays) || 0),
        }))
      : [];
    const initAddType = (lc?.addType ?? lc?.escalationType ?? 0) as 0 | 1 | 2 | 3;
    const escCfg = lc?.escalationConfig || {};
    const initEscValues = Array.isArray(escCfg.escalationValues) && escCfg.escalationValues.length > 0
      ? Array.from({ length: initYearsSpan }, (_, i) => Number(escCfg.escalationValues?.[i] ?? 0) || 0)
      : Array.from({ length: initYearsSpan }, () => 0);
    const initIrregularEsc = Array.isArray(escCfg.irregularIncreaseList)
      ? escCfg.irregularIncreaseList.map((seg) => ({
          startDate: String(seg.startDate || ''),
          endDate: String(seg.endDate || ''),
          amount: String(seg.amount ?? '0.00'),
        }))
      : [];
    const initExtendType = (lc?.extendType ?? landlordDetail.extendType ?? 1) as 1 | 2 | 3 | 4 | 5;
    const initExtendLeaseDay = lc?.extendLeaseDay ?? landlordDetail.extendLeaseDay ?? 30;
    const initExtendRepairAmount = lc?.extendRepairAmount || landlordDetail.extendRepairAmount || '0.00';

    setHostingStartTime(startVal);
    setHostingEndTime(endVal);
    setLimitYear(derived.years);
    setLimitMonth(derived.months);
    setLimitDay(derived.days);
    setJoePrice(priceVal);
    setPriceUnit(initPriceUnit);
    setDepositMoney(depVal);
    setPaymentMethod(pmVal);
    setBeforePostpone(initBeforePostpone);
    setAdvanceDay(initAdvanceDay);
    setFixedDay(initFixedDay ?? 1);
    setFreeRentType(initFreeRentType);
    setFreeRentYear(initFreeY);
    setFreeRentMonth(initFreeM);
    setFreeRentDay(initFreeD);
    setAnnualFreeRentDays(initAnnualFree);
    setIrregularFreeRentList(initIrregularFree);
    setExternalPreFreeRentDays(initExtPreDays);
    setAddType(initAddType);
    setEscalationValues(initEscValues);
    setIrregularIncreaseList(initIrregularEsc);
    setExtendType(initExtendType);
    setExtendLeaseDay(initExtendLeaseDay);
    setExtendRepairAmount(initExtendRepairAmount);
    setDetailVersion(landlordDetail.version);
    setContractRemark('');
    setInternalRemark('');

    if (landlordDetail.propertyOwnershipMeta) {
      const meta = landlordDetail.propertyOwnershipMeta as Record<string, unknown>;
      const extraOwners = Array.isArray(meta.additionalOwners) ? meta.additionalOwners : [];
      setOwnershipInfo({
        location: typeof meta.location === 'string' ? meta.location : '',
        certName: typeof meta.certName === 'string' ? meta.certName : '不动产权证',
        certNo: typeof meta.certNo === 'string' ? meta.certNo : '',
        parcelRightNo: typeof meta.parcelRightNo === 'string' ? meta.parcelRightNo : '',
        houseSaleContract: typeof meta.houseSaleContract === 'string' ? meta.houseSaleContract : '',
        otherProofDocs: typeof meta.otherProofDocs === 'string' ? meta.otherProofDocs : '',
        ownerName: typeof meta.ownerName === 'string' ? meta.ownerName : '',
        ownerIdType: typeof meta.ownerIdType === 'string' ? meta.ownerIdType : '身份证',
        ownerIdCard: typeof meta.ownerIdCardMasked === 'string' ? meta.ownerIdCardMasked : '',
        ownerPhone: typeof meta.ownerPhoneMasked === 'string' ? meta.ownerPhoneMasked : '',
        additionalOwners: extraOwners.map((row) => {
          const item = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
          return {
            rowKey: typeof item.rowKey === 'string' ? item.rowKey : '',
            ownerName: typeof item.ownerName === 'string' ? item.ownerName : '',
            ownerPhone: typeof item.ownerPhoneMasked === 'string' ? item.ownerPhoneMasked : '',
            ownerIdType: typeof item.ownerIdType === 'string' ? item.ownerIdType : '身份证',
            ownerIdCard: typeof item.ownerIdCardMasked === 'string' ? item.ownerIdCardMasked : '',
          };
        }),
        certPhotoUrlsText: Array.isArray(meta.certPhotoUrls) ? meta.certPhotoUrls.join('\n') : '',
        entrustDocUrlsText: Array.isArray(meta.entrustDocUrls) ? meta.entrustDocUrls.join('\n') : '',
      });
    } else {
      setOwnershipInfo({
        location: '',
        certName: '不动产权证',
        certNo: '',
        parcelRightNo: '',
        houseSaleContract: '',
        otherProofDocs: '',
        ownerName: '',
        ownerIdType: '身份证',
        ownerIdCard: '',
        ownerPhone: '',
        additionalOwners: [],
        certPhotoUrlsText: '',
        entrustDocUrlsText: '',
      });
    }

    const pricePermRestricted = landlordDetail._fieldPermissions?.viewHouseJoePrice === false;
    const depPermRestricted = landlordDetail._fieldPermissions?.viewHouseDepositMoney === false;
    setLockedInPerfect({
      start: Boolean(lc?.hostingStartTime),
      end: Boolean(lc?.hostingEndTime),
      price: Boolean(rawPrice) || pricePermRestricted || landlordDetail.trustType === 'LEASED_FROM_LANDLORD',
      deposit: Boolean(rawDep) || depPermRestricted || Boolean(lc),
      salesman: Boolean(landlordDetail.salesmanMemberId),
      helper: Boolean(landlordDetail.helperMemberId),
    });

    setChannelDirty(false);
    setContractRemarkDirty(false);
    setInternalRemarkDirty(false);
    setFreeRentDirty(false);
    setEscalationDirty(false);
    setExtendDirty(false);
    setPayeeBankDirty(false);
    setOwnershipDirty(false);
    setEnterpriseDirty(false);
    setInitialCoreSnapshot(JSON.stringify({ startVal, endVal, priceVal, depVal, pmVal }));
    setInitialLandlordSnap({
      groupId: initGroupId,
      communityId: initCommId,
      building: initBld,
      unitName: initUnit,
      doorNumber: initDoor,
      huxing: rawHuxing,
      floorNumber: initFloor,
      totalFloors: initTotalFloors,
      hasElevator: landlordDetail.hasElevator,
      landlordName: initLandlordName,
      salesmanMemberId: initSalesman,
      helperMemberId: initHelper,
      butlerMemberId: initButler,
      channelDicId: initChannelDicId,
      hostingStartTime: startVal,
      hostingEndTime: endVal,
      joePrice: priceVal,
      priceUnit: initPriceUnit,
      depositMoney: depVal,
      paymentMethod: pmVal,
      beforePostpone: initBeforePostpone,
      advanceDay: initAdvanceDay,
      fixedDay: initFixedDay,
      freeRentType: initFreeRentType,
      freeRentYear: initFreeY,
      freeRentMonth: initFreeM,
      freeRentDay: initFreeD,
      annualFreeRentDays: initAnnualFree,
      irregularFreeRentList: initIrregularFree,
      externalPreFreeRentDays: initExtPreDays,
      addType: initAddType,
      escalationValues: initEscValues,
      irregularIncreaseList: initIrregularEsc,
      extendType: initExtendType,
      extendLeaseDay: initExtendLeaseDay,
      extendRepairAmount: initExtendRepairAmount,
      transferAccounts: initPayeeAcc,
      transferBank: initPayeeBank,
      waterCardNo: initWater,
      electricCardNo: initElec,
      gasCardNo: initGas,
    });
    if (continueCentralizedProject && landlordDetail.incompleteCentralizedProject) {
      if (!continueCentralizedHydratedRef.current) {
        continueCentralizedHydratedRef.current = true;
        setWizardStep((prev) => (prev >= 3 ? prev : 2));
      }
    }
    // Hydrate once when the landlord record opens. `today` / `defaultEnd` are
    // fallbacks for that snapshot, not live inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isEditOrPerfect, continueCentralizedProject, housingId, mode, landlordDetail]);

  // Escape key handler
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (ownershipModalOpen) {
        e.stopPropagation();
        setOwnershipModalOpen(false);
        return;
      }
      if (!overlapConfirm?.open && !remakeBillPromptOpen && !loading) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, ownershipModalOpen, overlapConfirm?.open, remakeBillPromptOpen, loading, onClose]);

  // Sync payee name when landlord name changes unless manually overridden
  useEffect(() => {
    if (mode === 'create' && !payeeNameTouched) {
      const displayName = landlordNature === 'ENTERPRISE' ? enterpriseInfo.companyName : landlordName;
      setPayeeAccount((prev) => ({ ...prev, transferAccounts: displayName }));
    }
  }, [mode, payeeNameTouched, landlordName, enterpriseInfo.companyName, landlordNature]);

  // Keep escalation array length matched with contract years
  const effectiveYears = Math.max(1, limitYear + (limitMonth > 0 || limitDay > 0 ? 1 : 0));
  useEffect(() => {
    setEscalationValues((prev) => {
      if (prev.length === effectiveYears) return prev;
      return Array.from({ length: effectiveYears }, (_, i) => prev[i] ?? 0);
    });
  }, [effectiveYears]);

  const recomputeAnnualFreeRent = (y: number, m: number, d: number, yrsSpan: number) => {
    const totalDays = y * 360 + m * 30 + d;
    setAnnualFreeRentDays(computeDistributedFreeDays(totalDays, Math.max(1, yrsSpan)));
  };

  const parsedCentralizedRooms = useMemo(() => {
    const rows: Array<{ roomNumber: string; roomTypeName: string; pricingAmount: string; insideAreaSqm: string }> = [];
    for (const rt of roomTypes) {
      const nums = rt.roomNumbersText
        .split(/[,，、\s\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const n of nums) {
        rows.push({
          roomNumber: n,
          roomTypeName: rt.roomTypeName || '标准间',
          pricingAmount: rt.pricingAmount || defaultPricingAmount,
          insideAreaSqm: rt.insideAreaSqm || '',
        });
      }
    }
    return rows;
  }, [roomTypes, defaultPricingAmount]);

  if (!open) return null;

  const huxingStr = `${bedroomCount}室${livingRoomCount}厅${kitchenCount}厨${bathroomCount}卫`;

  const applyTermPreset = (yrs: number, mos: number, dys: number) => {
    setLimitYear(yrs);
    setLimitMonth(mos);
    setLimitDay(dys);
    setHostingEndTime(calculateEndDateByTerm(hostingStartTime, yrs, mos, dys));
    const nextYears = Math.max(1, yrs + (mos > 0 || dys > 0 ? 1 : 0));
    if (freeRentType === 2 && (mode === 'create' || freeRentDirty)) {
      recomputeAnnualFreeRent(freeRentYear, freeRentMonth, freeRentDay, nextYears);
    }
  };

  const handleStartDateChange = (nextStart: string) => {
    setHostingStartTime(nextStart);
    setHostingEndTime(calculateEndDateByTerm(nextStart, limitYear, limitMonth, limitDay));
  };

  const handleEndDateChange = (nextEnd: string) => {
    setHostingEndTime(nextEnd);
    const derived = deriveTermFromDates(hostingStartTime, nextEnd);
    setLimitYear(derived.years);
    setLimitMonth(derived.months);
    setLimitDay(derived.days);
    const nextYears = Math.max(1, derived.years + (derived.months > 0 || derived.days > 0 ? 1 : 0));
    if (freeRentType === 2 && (mode === 'create' || freeRentDirty)) {
      recomputeAnnualFreeRent(freeRentYear, freeRentMonth, freeRentDay, nextYears);
    }
  };

  const handleQuickCreateCommunity = async () => {
    if (!newCommunityName.trim()) return;
    setErrorMsg(null);
    try {
      const res = await apiRequest<CommunityOption>('/api/v1/properties/communities', {
        method: 'POST',
        body: {
          communityName: newCommunityName.trim(),
          address: newCommunityAddr.trim() || newCommunityName.trim(),
        },
      });
      await refetchCommunities();
      setCommunityId(res.data.id);
      setNewCommunityOpen(false);
      setNewCommunityName('');
      setNewCommunityAddr('');
    } catch (err) {
      setErrorMsg((err as Error).message || '新增小区失败');
    }
  };

  const splitOwnershipUrls = (value: string) =>
    value
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const sanitizeOwnershipText = (value: string) =>
    isContactDisplayPlaceholder(value) ? undefined : value.trim() || null;

  const hasOwnershipData = () =>
    Boolean(
      ownershipInfo.ownerName.trim() ||
        ownershipInfo.certNo.trim() ||
        ownershipInfo.location.trim() ||
        ownershipInfo.parcelRightNo.trim() ||
        ownershipInfo.houseSaleContract.trim() ||
        ownershipInfo.otherProofDocs.trim() ||
        ownershipInfo.certPhotoUrlsText.trim() ||
        ownershipInfo.entrustDocUrlsText.trim() ||
        ownershipInfo.additionalOwners.some(
          (row) => row.ownerName.trim() || row.ownerPhone.trim() || row.ownerIdCard.trim(),
        ),
    );

  const buildOwnershipPayload = () => ({
    ownerName: ownershipInfo.ownerName.trim() || null,
    ownerIdType: ownershipInfo.ownerIdType.trim() || null,
    ownerIdCard: sanitizeOwnershipText(ownershipInfo.ownerIdCard),
    ownerPhone: sanitizeOwnershipText(ownershipInfo.ownerPhone),
    location: ownershipInfo.location.trim() || null,
    certName: ownershipInfo.certName.trim() || null,
    certNo: ownershipInfo.certNo.trim() || null,
    parcelRightNo: ownershipInfo.parcelRightNo.trim() || null,
    houseSaleContract: ownershipInfo.houseSaleContract.includes('*') ? undefined : ownershipInfo.houseSaleContract.trim() || null,
    otherProofDocs: ownershipInfo.otherProofDocs.includes('*') ? undefined : ownershipInfo.otherProofDocs.trim() || null,
    certPhotoUrls: splitOwnershipUrls(ownershipInfo.certPhotoUrlsText),
    entrustDocUrls: splitOwnershipUrls(ownershipInfo.entrustDocUrlsText),
    additionalOwners: ownershipInfo.additionalOwners
      .filter((row) => row.ownerName.trim() || row.ownerPhone.trim() || row.ownerIdCard.trim())
      .map((row) => ({
        rowKey: row.rowKey.trim() || undefined,
        ownerName: row.ownerName.trim() || null,
        ownerIdType: row.ownerIdType.trim() || null,
        ownerIdCard: sanitizeOwnershipText(row.ownerIdCard),
        ownerPhone: sanitizeOwnershipText(row.ownerPhone),
      })),
  });

  const buildPayload = (opts?: { includeRoomTypes?: boolean }) => {
    const includeRoomTypes = opts?.includeRoomTypes !== false;
    const mappedCentralizedRoomTypes =
      businessType === 'CENTRALIZED' && includeRoomTypes
        ? roomTypes
            .map((rt) => {
              const priceRaw = rt.pricingAmount.trim();
              const areaRaw = rt.insideAreaSqm.trim();
              return {
                roomTypeName: rt.roomTypeName.trim() || '标准间',
                ...(containsMaskMarker(priceRaw)
                  ? {}
                  : { pricingAmount: normalizeMoneyInput(rt.pricingAmount || defaultPricingAmount, '2500.00') }),
                insideAreaSqm: areaRaw && !containsMaskMarker(areaRaw) ? normalizeMoneyInput(rt.insideAreaSqm) : null,
                roomNumbers: rt.roomNumbersText
                  .split(/[,，、\s\n]+/)
                  .map((s) => s.trim())
                  .filter(Boolean),
              };
            })
            .filter((rt) => rt.roomNumbers.length > 0)
        : [];

    if (continueCentralizedProject) {
      const contPayload: Record<string, unknown> = { roomTypes: mappedCentralizedRoomTypes };
      if (landlordPhone.trim() && !isContactDisplayPlaceholder(landlordPhone)) {
        contPayload.landlordPhone = landlordPhone.trim();
      }
      if (trustType === 'LEASED_FROM_LANDLORD') {
        if (!isPriceRestricted && joePrice.trim() && !joePrice.includes('*')) {
          contPayload.joePrice = normalizeMoneyInput(joePrice);
        }
        if (!isDepositRestricted && depositMoney.trim() && !depositMoney.includes('*')) {
          contPayload.depositMoney = normalizeMoneyInput(depositMoney);
        }
      }
      return contPayload;
    }

    const cleanDoor = doorNumber.trim() || (businessType === 'CENTRALIZED' ? houseCode.trim() : '');
    const deliveryItems = [
      deliveryMeters.coldWater.trim() ? { itemKey: 'cold_water', itemLabel: '冷水表底数', readingValue: deliveryMeters.coldWater.trim() } : null,
      deliveryMeters.hotWater.trim() ? { itemKey: 'hot_water', itemLabel: '热水表底数', readingValue: deliveryMeters.hotWater.trim() } : null,
      deliveryMeters.electricity.trim() ? { itemKey: 'electricity', itemLabel: '电表底数', readingValue: deliveryMeters.electricity.trim() } : null,
      deliveryMeters.gas.trim() ? { itemKey: 'gas', itemLabel: '燃气表底数', readingValue: deliveryMeters.gas.trim() } : null,
    ].filter(Boolean);

    const payload: Record<string, unknown> = {
      storeId,
      groupId: groupId || null,
      communityId,
      businessType,
      trustType,
      houseCode: houseCode.trim(),
      building: building.trim() || null,
      unitName: unitName.trim() || null,
      doorNumber: cleanDoor,
      floorNumber: floorNumber.trim() ? Number(floorNumber) : null,
      totalFloors: totalFloors.trim() ? Number(totalFloors) : null,
      hasElevator,
      housingType,
      insideAreaSqm: insideAreaSqm.trim() ? normalizeMoneyInput(insideAreaSqm) : null,
      bedroomCount,
      livingRoomCount,
      kitchenCount,
      bathroomCount,
      huxing: huxingStr,
      decorationStateCode,
      roomCount:
        businessType === 'CENTRALIZED'
          ? includeRoomTypes && parsedCentralizedRooms.length > 0
            ? parsedCentralizedRooms.length
            : Math.max(1, roomCount)
          : Math.max(1, roomCount),
      defaultPricingAmount: normalizeMoneyInput(defaultPricingAmount, '2500.00'),
      ...(businessType === 'CENTRALIZED' && mode === 'create' && includeRoomTypes
        ? {
            roomTypes: roomTypes
              .map((rt) => ({
                roomTypeName: rt.roomTypeName.trim() || '标准间',
                pricingAmount: normalizeMoneyInput(rt.pricingAmount || defaultPricingAmount, '2500.00'),
                insideAreaSqm: rt.insideAreaSqm.trim() ? normalizeMoneyInput(rt.insideAreaSqm) : null,
                roomNumbers: rt.roomNumbersText
                  .split(/[,，、\s\n]+/)
                  .map((s) => s.trim())
                  .filter(Boolean),
              }))
              .filter((rt) => rt.roomNumbers.length > 0),
          }
        : {}),
      projectDescription: projectDescription.trim() || null,
      salesmanMemberId: salesmanMemberId || null,
      helperMemberId: helperMemberId || null,
      butlerMemberId: butlerMemberId || null,
      channelDicId: channelDicId || null,
      landlordNature,
      contractType,
      templateId: templateId || null,
      deliveryItems,
      utilityCardNumbers: {
        waterCardNo: utilityCardNumbers.waterCardNo.trim() || null,
        electricCardNo: utilityCardNumbers.electricCardNo.trim() || null,
        gasCardNo: utilityCardNumbers.gasCardNo.trim() || null,
        customItems: [],
      },
      contractRemark: contractRemark.trim() || null,
      internalRemark: internalRemark.trim() || null,
    };

    if (trustType === 'LEASED_FROM_LANDLORD' && !continueCentralizedProject) {
      payload.landlordName =
        landlordNature === 'ENTERPRISE'
          ? enterpriseInfo.companyName.trim() || landlordName.trim()
          : landlordName.trim() || null;
      payload.landlordIdType = landlordIdType;
      if (landlordIdCard.trim()) payload.landlordIdCard = landlordIdCard.trim();
      payload.contactType = contactType;
      if (landlordPhone.trim()) payload.landlordPhone = landlordPhone.trim();
      if (landlordNature === 'ENTERPRISE') {
        payload.enterpriseInfo = {
          companyName: enterpriseInfo.companyName.trim(),
          businessLicenseNo: enterpriseInfo.businessLicenseNo.trim(),
          legalPersonName: enterpriseInfo.legalPersonName.trim() || null,
          legalPersonIdType: enterpriseInfo.legalPersonIdType,
          legalPersonIdCard: enterpriseInfo.legalPersonIdCard.trim() || null,
          operatorName: enterpriseInfo.operatorName.trim() || null,
          operatorIdType: enterpriseInfo.operatorIdType,
          operatorIdCard: enterpriseInfo.operatorIdCard.trim() || null,
        };
      }
      if (hasOwnershipData()) {
        payload.ownershipInfo = buildOwnershipPayload();
      }
      if (payeeAccount.transferAccounts.trim() || payeeAccount.accountNumber.trim()) {
        payload.payeeAccount = {
          transferAccounts: payeeAccount.transferAccounts.trim() || null,
          ...(payeeAccount.accountNumber.trim() ? { accountNumber: payeeAccount.accountNumber.trim() } : {}),
          transferBank: payeeAccount.transferBank || null,
        };
      }
      payload.partners = partners.filter((p) => p.partnerMemberId);
      payload.hostingStartTime = hostingStartTime;
      payload.hostingEndTime = hostingEndTime;
      payload.limitYear = limitYear;
      payload.limitMonth = limitMonth;
      payload.limitDay = limitDay;
      payload.joePrice = normalizeMoneyInput(joePrice, '0.00');
      payload.priceUnit = priceUnit;
      payload.depositMoney = normalizeMoneyInput(depositMoney, '0.00');
      payload.paymentMethod = Math.max(1, paymentMethod);
      payload.beforePostpone = beforePostpone;
      payload.advanceDay = advanceDay;
      payload.fixedDay = beforePostpone === 'FIXED' ? fixedDay : null;
      payload.freeRentType = freeRentType;
      payload.freeRentYear = freeRentYear;
      payload.freeRentMonth = freeRentMonth;
      payload.freeRentDay = freeRentDay;
      if (freeRentType === 2) payload.annualFreeRentDays = annualFreeRentDays;
      if (freeRentType === 3) payload.irregularFreeRentList = irregularFreeRentList;
      if (freeRentType === 4 && externalPreFreeRentDays !== null && freeRentYear === 0 && freeRentMonth === 0 && freeRentDay === 0) {
        payload.externalPreFreeRentDays = externalPreFreeRentDays;
      }
      payload.addType = addType;
      if (addType === 1 || addType === 2) payload.escalationValues = escalationValues;
      if (addType === 3) {
        payload.irregularIncreaseList = irregularIncreaseList.map((it) => ({
          startDate: it.startDate,
          endDate: it.endDate,
          amount: normalizeMoneyInput(it.amount, '0.00'),
        }));
      }
      payload.extendType = extendType;
      if (extendType === 2) payload.extendLeaseDay = extendLeaseDay;
      if (extendType === 3 || extendType === 5) payload.extendRepairAmount = normalizeMoneyInput(extendRepairAmount, '0.00');
      payload.coverWithdraw = coverWithdraw
        .filter((f) => f.costName.trim() && Number(f.costMoney) > 0)
        .map((f) => ({
          costName: f.costName.trim(),
          costMethod: f.costMethod,
          costMoney: normalizeMoneyInput(f.costMoney),
          remark: f.remark || null,
        }));
      payload.withdraw = withdraw
        .filter((f) => f.costName.trim() && Number(f.costMoney) > 0)
        .map((f) => ({
          costName: f.costName.trim(),
          costMethod: f.costMethod,
          costMoney: normalizeMoneyInput(f.costMoney),
          remark: f.remark || null,
        }));
    }

    return payload;
  };

  const isNameRestricted = Boolean(
    isEditOrPerfect &&
      landlordDetail &&
      (landlordDetail._fieldPermissions?.viewHouseName === false ||
        landlordDetail._coreRestrictedFields?.landlordName === true ||
        landlordDetail.landlordName?.includes('*') ||
        landlordDetail.enterpriseName?.includes('*')),
  );
  const isPhoneRestricted = Boolean(
    isEditOrPerfect &&
      landlordDetail &&
      (landlordDetail._fieldPermissions?.viewHousePhone === false ||
        landlordDetail._coreRestrictedFields?.landlordPhone === true),
  );
  const isIdCardRestricted = Boolean(
    isEditOrPerfect &&
      landlordDetail &&
      (landlordDetail._fieldPermissions?.viewIdCard === false ||
        landlordDetail._coreRestrictedFields?.landlordIdCard === true),
  );
  const isPayeeAccountRestricted = Boolean(
    isEditOrPerfect &&
      landlordDetail &&
      (landlordDetail._fieldPermissions?.viewTransferAccounts === false ||
        landlordDetail._coreRestrictedFields?.payeeName === true ||
        landlordDetail.payeeAccount?.transferAccounts?.includes('*')),
  );
  const isPayeeBankRestricted = Boolean(
    isEditOrPerfect &&
      landlordDetail &&
      (landlordDetail._fieldPermissions?.viewTransferBank === false ||
        landlordDetail._coreRestrictedFields?.bankName === true),
  );
  const isPayeeCardRestricted = Boolean(
    isEditOrPerfect &&
      landlordDetail &&
      (landlordDetail._fieldPermissions?.viewAccountNumber === false ||
        landlordDetail._coreRestrictedFields?.bankCardNo === true),
  );
  const isPriceRestricted = Boolean(
    (isEditOrPerfect || continueCentralizedProject) &&
      landlordDetail &&
      (landlordDetail._fieldPermissions?.viewHouseJoePrice === false ||
        (landlordDetail.trustType === 'LEASED_FROM_LANDLORD' &&
          landlordDetail.ownerFloorPrice === null &&
          landlordDetail.joePrice === null &&
          (landlordDetail.landlordContract?.rentPrice ?? null) === null)),
  );
  const isDepositRestricted = Boolean(
    (isEditOrPerfect || continueCentralizedProject) &&
      landlordDetail &&
      (landlordDetail._fieldPermissions?.viewHouseDepositMoney === false ||
        (landlordDetail.trustType === 'LEASED_FROM_LANDLORD' &&
          landlordDetail.landlordContract != null &&
          landlordDetail.landlordContract.depositMoney === null)),
  );

  const checkPayDayChanged = () => {
    const snap = initialLandlordSnap;
    if (!snap) return false;
    if (beforePostpone !== snap.beforePostpone) return true;
    if (beforePostpone === 'FIXED') {
      return fixedDay !== (snap.fixedDay ?? 1) || snap.fixedDay == null;
    }
    return advanceDay !== snap.advanceDay;
  };

  const checkBillingTermsChanged = () => {
    const currSnapshot = JSON.stringify({
      startVal: hostingStartTime,
      endVal: hostingEndTime,
      priceVal: joePrice,
      depVal: depositMoney,
      pmVal: paymentMethod,
    });
    return (
      currSnapshot !== initialCoreSnapshot ||
      priceUnit !== (initialLandlordSnap?.priceUnit ?? 'PER_MONTH') ||
      checkPayDayChanged() ||
      freeRentDirty ||
      escalationDirty ||
      extendDirty
    );
  };

  const buildUpdatePayload = (needRemakeBill: boolean) => {
    const snap = initialLandlordSnap;
    const hasOriginalCoreChanged = checkBillingTermsChanged();
    const cleanDoor = doorNumber.trim() || (businessType === 'CENTRALIZED' ? houseCode.trim() : '');

    const payload: Record<string, unknown> = {
      mode: mode === 'perfect' ? 'PERFECT' : 'UPDATE',
      needRemakeBill,
      hasOriginalCoreChanged,
      version: detailVersion,
    };

    if (cleanDoor !== (snap?.doorNumber ?? '')) payload.doorNumber = cleanDoor;
    if (building.trim() !== (snap?.building ?? '')) payload.building = building.trim() || null;
    if (unitName.trim() !== (snap?.unitName ?? '')) payload.unitName = unitName.trim() || null;
    if (huxingDirty && huxingStr && huxingStr !== (snap?.huxing ?? '')) {
      payload.huxing = huxingStr;
    }
    if (!isPerfect && salesmanMemberId !== (snap?.salesmanMemberId ?? '')) {
      payload.salesmanMemberId = salesmanMemberId || null;
    }
    if (!isPerfect && helperMemberId !== (snap?.helperMemberId ?? '')) {
      payload.helperMemberId = helperMemberId || null;
    }
    if (butlerMemberId !== (snap?.butlerMemberId ?? '')) {
      payload.butlerMemberId = butlerMemberId || null;
    }
    if (channelDirty) {
      payload.channelDicId = channelDicId || null;
    }
    if (contractRemarkDirty) {
      payload.contractRemark = contractRemark.trim() || null;
    }
    if (internalRemarkDirty) {
      payload.internalRemark = internalRemark.trim() || null;
    }

    const utilChanged =
      utilityCardNumbers.waterCardNo.trim() !== (snap?.waterCardNo ?? '') ||
      utilityCardNumbers.electricCardNo.trim() !== (snap?.electricCardNo ?? '') ||
      utilityCardNumbers.gasCardNo.trim() !== (snap?.gasCardNo ?? '');
    if (utilChanged) {
      payload.utilityCardNumbers = {
        waterCardNo: utilityCardNumbers.waterCardNo.trim() || null,
        electricCardNo: utilityCardNumbers.electricCardNo.trim() || null,
        gasCardNo: utilityCardNumbers.gasCardNo.trim() || null,
        customItems: [],
      };
    }

    if (trustType === 'LEASED_FROM_LANDLORD') {
      const nextDisplayName =
        landlordNature === 'ENTERPRISE'
          ? enterpriseInfo.companyName.trim() || landlordName.trim()
          : landlordName.trim();
      if (
        !isNameRestricted &&
        nextDisplayName &&
        !isContactDisplayPlaceholder(nextDisplayName) &&
        nextDisplayName !== (snap?.landlordName ?? '')
      ) {
        payload.landlordName = nextDisplayName;
      }
      if (!isIdCardRestricted && landlordIdCard.trim() && !isContactDisplayPlaceholder(landlordIdCard)) {
        payload.landlordIdType = landlordIdType;
        payload.landlordIdCard = landlordIdCard.trim();
      }
      if (!isPhoneRestricted && landlordPhone.trim() && !isContactDisplayPlaceholder(landlordPhone)) {
        payload.contactType = contactType;
        payload.landlordPhone = landlordPhone.trim();
      }
      if (!isNameRestricted && landlordNature === 'ENTERPRISE' && enterpriseDirty) {
        payload.enterpriseInfo = {
          ...(enterpriseInfo.companyName.trim() && !isContactDisplayPlaceholder(enterpriseInfo.companyName)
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
      if (ownershipDirty) {
        payload.ownershipInfo = buildOwnershipPayload();
      }
      const payeeAccountsChanged =
        !isPayeeAccountRestricted &&
        !isContactDisplayPlaceholder(payeeAccount.transferAccounts) &&
        payeeAccount.transferAccounts.trim() !== (snap?.transferAccounts ?? '').trim();
      const payeeAcctNoChanged =
        !isPayeeCardRestricted &&
        Boolean(payeeAccount.accountNumber.trim()) &&
        !isContactDisplayPlaceholder(payeeAccount.accountNumber);
      const payeeBankChanged =
        !isPayeeBankRestricted &&
        payeeBankDirty &&
        payeeAccount.transferBank !== (snap?.transferBank ?? '');
      if (payeeAccountsChanged || payeeAcctNoChanged || payeeBankChanged) {
        const nextPayee: Record<string, unknown> = {};
        if (payeeAccountsChanged) {
          nextPayee.transferAccounts = payeeAccount.transferAccounts.trim() || null;
        }
        if (payeeAcctNoChanged) {
          nextPayee.accountNumber = payeeAccount.accountNumber.trim();
        }
        if (payeeBankChanged) {
          nextPayee.transferBank = payeeAccount.transferBank || null;
        }
        payload.payeeAccount = nextPayee;
      }
      if (!isPerfect && hostingStartTime !== (snap?.hostingStartTime ?? '')) {
        payload.hostingStartTime = hostingStartTime;
      }
      if (!isPerfect && hostingEndTime !== (snap?.hostingEndTime ?? '')) {
        payload.hostingEndTime = hostingEndTime;
      }
      if (
        !isPerfect &&
        !isPriceRestricted &&
        joePrice.trim() &&
        normalizeMoneyInput(joePrice, '0.00') !== normalizeMoneyInput(snap?.joePrice || '0.00', '0.00')
      ) {
        payload.joePrice = normalizeMoneyInput(joePrice, '0.00');
      }
      if (!isPerfect && !isPriceRestricted && priceUnit !== (snap?.priceUnit ?? 'PER_MONTH')) {
        payload.priceUnit = priceUnit;
      }
      if (
        !isPerfect &&
        !isDepositRestricted &&
        depositMoney.trim() &&
        normalizeMoneyInput(depositMoney, '0.00') !== normalizeMoneyInput(snap?.depositMoney || '0.00', '0.00')
      ) {
        payload.depositMoney = normalizeMoneyInput(depositMoney, '0.00');
      }
      if (paymentMethod !== (snap?.paymentMethod ?? 1)) {
        payload.paymentMethod = Math.max(1, paymentMethod);
      }
      if (checkPayDayChanged()) {
        payload.beforePostpone = beforePostpone;
        if (beforePostpone === 'FIXED') {
          payload.fixedDay = fixedDay;
        } else {
          payload.advanceDay = advanceDay;
          payload.fixedDay = null;
        }
      }
      if (freeRentDirty) {
        payload.freeRentType = freeRentType;
        if (freeRentType === 3) {
          payload.irregularFreeRentList = irregularFreeRentList;
        } else if (freeRentType !== 0) {
          payload.freeRentYear = freeRentYear;
          payload.freeRentMonth = freeRentMonth;
          payload.freeRentDay = freeRentDay;
          if (freeRentType === 2) {
            payload.annualFreeRentDays = annualFreeRentDays;
          }
          if (
            freeRentType === 4 &&
            externalPreFreeRentDays !== null &&
            freeRentYear === 0 &&
            freeRentMonth === 0 &&
            freeRentDay === 0
          ) {
            payload.externalPreFreeRentDays = externalPreFreeRentDays;
          }
        }
      }
      if (escalationDirty) {
        payload.addType = addType;
        if (addType === 1 || addType === 2) payload.escalationValues = escalationValues;
        if (addType === 3) {
          payload.irregularIncreaseList = irregularIncreaseList.map((it) => ({
            startDate: it.startDate,
            endDate: it.endDate,
            amount: normalizeMoneyInput(it.amount, '0.00'),
          }));
        }
      }
      if (extendDirty) {
        payload.extendType = extendType;
        if (extendType === 2) payload.extendLeaseDay = extendLeaseDay;
        if (extendType === 3 || extendType === 5) {
          payload.extendRepairAmount = normalizeMoneyInput(extendRepairAmount, '0.00');
        }
      }
    }

    return payload;
  };

  const validateForm = (opts?: { requireCentralizedRooms?: boolean }): string | null => {
    if (continueCentralizedProject && housingId && landlordDetailIsError) {
      return landlordDetailLoadFailedMessage(landlordDetailError);
    }
    if ((isEditOrPerfect || (continueCentralizedProject && Boolean(housingId))) && !landlordDetail) {
      return LANDLORD_DETAIL_LOADING_MESSAGE;
    }
    if (!storeId) return '请选择所属店面';
    if (!communityId) return '请选择所属小区 / 项目';
    if (!houseCode.trim()) return '请填写房源编号';
    if (businessType !== 'CENTRALIZED' && !doorNumber.trim()) return '整租 / 合租房源必须填写门牌号';
    if (
      businessType === 'CENTRALIZED' &&
      mode === 'create' &&
      opts?.requireCentralizedRooms !== false &&
      parsedCentralizedRooms.length === 0
    ) {
      return '集中式项目至少需要配置 1 个房型及房间号';
    }
    if (trustType === 'LEASED_FROM_LANDLORD') {
      if (landlordNature === 'ENTERPRISE') {
        if (!enterpriseInfo.companyName.trim()) {
          return '企业房东必须填写企业名称';
        }
        if (mode === 'create' && !enterpriseInfo.businessLicenseNo.trim()) {
          return '企业房东必须填写营业执照号';
        }
      } else if (!isNameRestricted && !landlordName.trim()) {
        return '请填写房东姓名';
      }
      if (
        mode === 'create' &&
        !landlordPhone.trim() &&
        !(continueCentralizedProject && maskedHints.phone)
      ) {
        return '租赁他人物业必须填写房东联系方式';
      }
      if (!hostingStartTime || !hostingEndTime) {
        return '租赁他人物业必须填写托管开始与到期日期';
      }
      if (hostingEndTime < hostingStartTime) {
        return '托管结束日期不能早于开始日期';
      }
      if (!isPriceRestricted && joePrice.trim() && Number(joePrice) < 0) return '收房价格不能为负数';
      if (freeRentType === 3) {
        for (let i = 0; i < irregularFreeRentList.length; i += 1) {
          const seg = irregularFreeRentList[i];
          if (!isValidCalendarDate(seg.startDate) || !isValidCalendarDate(seg.endDate)) {
            return `不规则免租第 ${i + 1} 段起止日期格式无效`;
          }
          if (seg.endDate < seg.startDate) {
            return `不规则免租第 ${i + 1} 段结束日期不能早于开始日期`;
          }
          if (!Number.isFinite(seg.freeRentDays) || seg.freeRentDays < 0) {
            return `不规则免租第 ${i + 1} 段免租天数不能为负数`;
          }
        }
      }
      if (addType === 3) {
        for (let i = 0; i < irregularIncreaseList.length; i += 1) {
          const seg = irregularIncreaseList[i];
          if (!isValidCalendarDate(seg.startDate) || !isValidCalendarDate(seg.endDate)) {
            return `不规则递增第 ${i + 1} 段起止日期格式无效`;
          }
          if (seg.endDate < seg.startDate) {
            return `不规则递增第 ${i + 1} 段结束日期不能早于开始日期`;
          }
          if (!seg.amount.trim() || Number.isNaN(Number(seg.amount)) || Number(seg.amount) < 0) {
            return `不规则递增第 ${i + 1} 段金额无效`;
          }
        }
      }
      if (extendType === 2 && (!Number.isFinite(extendLeaseDay) || extendLeaseDay <= 0)) {
        return '合同结束延长时间必须填写大于 0 的天数';
      }
      if (
        (extendType === 3 || extendType === 5) &&
        (!extendRepairAmount.trim() || Number.isNaN(Number(extendRepairAmount)) || Number(extendRepairAmount) <= 0)
      ) {
        return '维修方案金额必须填写大于 0 的金额';
      }
    }
    if (continueCentralizedProject && roomTypes.some((rt) => containsMaskMarker(rt.pricingAmount))) {
      return MASKED_ROOM_PRICE_MESSAGE;
    }
    return null;
  };

  const saveCentralizedProjectOnly = async () => {
    const err = validateForm({ requireCentralizedRooms: false });
    if (err) {
      setErrorMsg(err);
      return;
    }
    if (!storeId || !communityId || !houseCode.trim()) {
      setErrorMsg('请完善项目基础信息');
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    try {
      const payload = buildPayload({ includeRoomTypes: false });
      await apiRequest('/api/v1/housings/register-check', { method: 'POST', body: payload });
      await apiRequest('/api/v1/housings/register-project', {
        method: 'POST',
        withIdempotency: true,
        body: payload,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['room-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['housings'] }),
      ]);
      onSuccess(`已保存集中式项目「${houseCode}」，可稍后继续配置房型与分配房间`);
      onClose();
    } catch (e) {
      setErrorMsg((e as Error).message || '保存项目失败');
    } finally {
      setLoading(false);
    }
  };

  const advanceCentralizedWizard = async () => {
    if (wizardStep === 1) {
      const err = validateForm({ requireCentralizedRooms: false });
      if (err) {
        setErrorMsg(err);
        return;
      }
      if (!storeId || !communityId || !houseCode.trim()) {
        setErrorMsg('请完善项目基础信息');
        return;
      }
      setLoading(true);
      setErrorMsg(null);
      try {
        await apiRequest('/api/v1/housings/register-check', {
          method: 'POST',
          body: buildPayload({ includeRoomTypes: false }),
        });
        formUnsaved.markUnsaved();
        setWizardStep(2);
      } catch (e) {
        setErrorMsg((e as Error).message || '保存校验失败');
      } finally {
        setLoading(false);
      }
      return;
    }
    if (wizardStep === 2) {
      if (parsedCentralizedRooms.length === 0) {
        setErrorMsg('请至少配置一个房型及房间号');
        return;
      }
      setErrorMsg(null);
      setWizardStep(3);
    }
  };

  const runCheckAndPreview = async () => {
    const err = validateForm();
    if (err) {
      setErrorMsg(err);
      return;
    }
    if (isEditOrPerfect && (isPriceRestricted || isDepositRestricted)) {
      if (trustType === 'LEASED_FROM_LANDLORD' && checkBillingTermsChanged()) {
        setRemakeBillPromptOpen(true);
      } else {
        await executeEditSubmit(false);
      }
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    try {
      const payload = buildPayload();

      if (
        mode === 'create' &&
        !continueCentralizedProject &&
        trustType === 'LEASED_FROM_LANDLORD'
      ) {
        const overlapParams = new URLSearchParams({
          communityId,
          doorNumber: doorNumber.trim() || houseCode.trim(),
          hostingStartTime,
          hostingEndTime,
        });
        if (building.trim()) overlapParams.set('building', building.trim());
        if (unitName.trim()) overlapParams.set('unitName', unitName.trim());
        const overlapRes = await apiRequest<{
          hasOverlap: boolean;
          conflicts: Array<{ houseCode: string; doorNumber: string; reason: string; contractStart?: string; contractEnd?: string }>;
        }>(`/api/v1/housings/check-overlap?${overlapParams.toString()}`);
        if (overlapRes.data.hasOverlap && overlapRes.data.conflicts.length > 0) {
          setOverlapConfirm({ open: true, conflicts: overlapRes.data.conflicts });
          setLoading(false);
          return;
        }
      }

      if (mode === 'create' && !continueCentralizedProject) {
        await apiRequest('/api/v1/housings/register-check', { method: 'POST', body: payload });
      }

      if (trustType === 'SELF_OWNED') {
        if (mode === 'create') {
          await executeFinalSubmit();
        } else {
          await executeEditSubmit(false);
        }
        return;
      }

      const previewRes = await (continueCentralizedProject && housingId
        ? apiRequest<ExpendBillPreviewResp>(
            `/api/v1/housings/${housingId}/complete-centralized-registration/preview`,
            { method: 'POST', body: payload },
          )
        : apiRequest<ExpendBillPreviewResp>('/api/v1/housings/expend-bill-preview', {
            method: 'POST',
            body: payload,
          }));
      setBillPreview(previewRes.data);
      setBillPreviewOpen(true);
    } catch (e) {
      setErrorMsg((e as Error).message || '校验或试算账单失败');
    } finally {
      setLoading(false);
    }
  };

  const executeFinalSubmit = async () => {
    setErrorMsg(null);
    setLoading(true);
    try {
      if (continueCentralizedProject && housingId) {
        const blocked = validateForm();
        if (blocked) {
          setErrorMsg(blocked);
          return;
        }
      }
      const payload = buildPayload();
      if (continueCentralizedProject && housingId) {
        await apiRequest(`/api/v1/housings/${housingId}/complete-centralized-registration`, {
          method: 'POST',
          withIdempotency: true,
          body: payload,
        });
      } else {
        await apiRequest('/api/v1/housings/register', {
          method: 'POST',
          withIdempotency: true,
          body: payload,
        });
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['room-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['contracts'] }),
        queryClient.invalidateQueries({ queryKey: ['housings'] }),
        queryClient.invalidateQueries({ queryKey: ['housing-landlord-detail'] }),
      ]);
      const roomCountMsg = businessType === 'CENTRALIZED' ? `及 ${parsedCentralizedRooms.length} 间房源` : '';
      onSuccess(
        businessType === 'CENTRALIZED'
          ? `已成功登记集中式项目「${houseCode}」${roomCountMsg}`
          : `已成功登记房东房源「${houseCode} · ${doorNumber}」`,
      );
      onClose();
    } catch (e) {
      setErrorMsg((e as Error).message || '提交登记房东失败');
    } finally {
      setLoading(false);
    }
  };

  const executeEditSubmit = async (needRemakeBill: boolean) => {
    if (!housingId) return;
    const err = validateForm();
    if (err) {
      setErrorMsg(err);
      return;
    }
    setErrorMsg(null);
    setLoading(true);
    try {
      const payload = buildUpdatePayload(needRemakeBill);
      await apiRequest(`/api/v1/housings/${housingId}/landlord`, {
        method: 'PUT',
        body: payload,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['room-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['housing-classic-bundle'] }),
        queryClient.invalidateQueries({ queryKey: ['housing-landlord-detail'] }),
        queryClient.invalidateQueries({ queryKey: ['contracts'] }),
      ]);
      onSuccess(mode === 'perfect' ? '已完善房东及托管信息' : '已更新房东及托管合同条款');
      onClose();
    } catch (e) {
      setErrorMsg((e as Error).message || '保存房东信息失败');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmFromPreview = () => {
    if (mode === 'create' && businessType === 'JOINT') {
      // 合租第 2 步「分配房间」在全房通须保存后才能看到，完整表单待核。
      // 这里只做最小衔接：关闭账单预览并进入占位步骤，不提交登记。
      setBillPreviewOpen(false);
      setJointStep(2);
      return;
    }
    if (mode === 'create') {
      void executeFinalSubmit();
      return;
    }
    if (checkBillingTermsChanged()) {
      setRemakeBillPromptOpen(true);
    } else {
      void executeEditSubmit(false);
    }
  };

  const continueDetailLoadFailed =
    continueCentralizedProject && Boolean(housingId) && landlordDetailIsError;
  const continueDetailPending =
    continueCentralizedProject && Boolean(housingId) && !landlordDetail && !landlordDetailIsError;
  const isCentralizedWizard =
    businessType === 'CENTRALIZED' && ((mode === 'create' && !continueCentralizedProject) || continueCentralizedProject);
  const modalTitle =
    mode === 'perfect'
      ? '完善房东信息'
      : mode === 'edit'
        ? '修改房东信息'
        : businessType === 'CENTRALIZED'
          ? '项目基本信息录入'
          : '登记房东';

  const renderFormFooter = (requestClose: () => void) => (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      <div className="text-[11.5px] text-[#647189]">
        {trustType === 'SELF_OWNED'
          ? '当前为自持物业模式，不生成房东应付托管账单'
          : '提交前将自动检查同址重叠合同并试算房东应付账单'}
      </div>
      <div className="flex items-center gap-2">
        <button type="button" disabled={loading} onClick={requestClose} className="mw-btn-secondary px-4 py-1.5 text-[12.5px]">
          取消
        </button>

        {billPreviewOpen ? (
          <button
            type="button"
            disabled={loading}
            onClick={handleConfirmFromPreview}
            className="mw-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 text-[12.5px] font-medium"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {loading ? '提交保存中...' : isEditOrPerfect ? '确认保存修改' : mode === 'create' && businessType === 'JOINT' ? '下一步：分配房间' : '确认登记并生成账单'}
          </button>
        ) : isCentralizedWizard && wizardStep < 3 ? (
          <div className="flex items-center gap-2">
            {wizardStep > 1 && (
              <button
                type="button"
                onClick={() => setWizardStep((s) => (s === 3 ? 2 : 1))}
                className="mw-btn-secondary px-3.5 py-1.5 text-[12.5px]"
              >
                上一步
              </button>
            )}
            {wizardStep === 1 && (
              <button
                type="button"
                disabled={loading || continueDetailLoadFailed}
                onClick={() => void saveCentralizedProjectOnly()}
                className="mw-btn-secondary px-4 py-1.5 text-[12.5px] font-medium"
              >
                {loading ? '保存中...' : '保存并结束'}
              </button>
            )}
            <button
              type="button"
              disabled={loading || continueDetailLoadFailed || (wizardStep === 2 && continueDetailPending)}
              onClick={() => void advanceCentralizedWizard()}
              className="mw-btn-primary px-4 py-1.5 text-[12.5px] font-medium"
            >
              {loading && wizardStep === 1
                ? '校验保存中...'
                : wizardStep === 1
                  ? '保存并下一步'
                  : '下一步：分配房间'}
            </button>
          </div>
        ) : mode === 'create' && businessType === 'JOINT' && jointStep === 2 ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setJointStep(1)}
              className="mw-btn-secondary px-3.5 py-1.5 text-[12.5px]"
            >
              上一步
            </button>
            <button
              type="button"
              onClick={requestClose}
              className="mw-btn-primary px-4 py-1.5 text-[12.5px] font-medium"
            >
              关闭
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {isCentralizedWizard && (
              <button type="button" onClick={() => setWizardStep(2)} className="mw-btn-secondary px-3.5 py-1.5 text-[12.5px]">
                上一步
              </button>
            )}
            <button
              type="button"
              disabled={loading || continueDetailLoadFailed}
              onClick={() => void runCheckAndPreview()}
              className="mw-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 text-[12.5px] font-medium"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {loading
                ? '校验保存中...'
                : trustType === 'SELF_OWNED'
                  ? '确认保存自持房源'
                  : isEditOrPerfect && (isPriceRestricted || isDepositRestricted)
                    ? '确认保存修改'
                    : mode === 'create' && businessType === 'JOINT'
                      ? '核对账单后下一步'
                      : '核对账单后保存'}
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <QftFormDialog
        open={open}
        title={modalTitle}
        dirty={formUnsaved.unsaved}
        busy={loading}
        closeConfirmTitle={isCentralizedWizard ? '房东信息还未保存，请确认是否关闭？' : undefined}
        closeConfirmMessage={
          isCentralizedWizard ? '关闭后，本次填写的项目基本信息将丢失。' : undefined
        }
        closeConfirmDiscardLabel={isCentralizedWizard ? '确认关闭' : undefined}
        steps={
          isCentralizedWizard && !billPreviewOpen ? (
            <RegisterProjectStepBar current={wizardStep} onStep={(step) => setWizardStep(step)} />
          ) : mode === 'create' && businessType === 'JOINT' && !billPreviewOpen ? (
            <nav aria-label="登记房东步骤" className="flex flex-wrap items-center gap-2 text-[12px]">
              <span
                className={`rounded-full px-3 py-1 font-medium ${
                  jointStep === 1 ? 'bg-[#e4eeff] text-[#245ce5]' : 'bg-[var(--mw-canvas)] text-[var(--mw-ink-2)]'
                }`}
              >
                1. 录入项目基本信息
              </span>
              <span className="text-[var(--mw-ink-3)]" aria-hidden>
                →
              </span>
              <span
                className={`rounded-full px-3 py-1 font-medium ${
                  jointStep === 2 ? 'bg-[#e4eeff] text-[#245ce5]' : 'bg-[var(--mw-canvas)] text-[var(--mw-ink-3)]'
                }`}
              >
                2. 分配房间
              </span>
              <span className="text-[11.5px] text-[#8b8fa3]">（第 2 步待核）</span>
            </nav>
          ) : undefined
        }
        onClose={onClose}
        actions={renderFormFooter}
        overlays={
          <>
            {ownershipModalOpen && (
              <div
                className="absolute inset-0 z-40 flex items-center justify-center bg-[#191b2e]/45 p-4"
                onClick={() => setOwnershipModalOpen(false)}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  onClick={(e) => e.stopPropagation()}
                  className="w-full max-w-3xl space-y-4 rounded-[18px] bg-white p-5 shadow-2xl text-[12px]"
                >
                  <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2.5">
                    <h4 className="text-[15px] font-semibold text-[#191b2e]">产权信息</h4>
                    <button
                      type="button"
                      onClick={() => setOwnershipModalOpen(false)}
                      className="text-[#8b8fa3] hover:text-[#191b2e]"
                      aria-label="关闭产权信息"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[#526077]">坐落</label>
                      <input
                        value={ownershipInfo.location}
                        onChange={(e) => {
                          setOwnershipDirty(true);
                          setOwnershipInfo((p) => ({ ...p, location: e.target.value }));
                        }}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[#526077]">权属证明名称</label>
                      <input
                        value={ownershipInfo.certName}
                        onChange={(e) => {
                          setOwnershipDirty(true);
                          setOwnershipInfo((p) => ({ ...p, certName: e.target.value }));
                        }}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[#526077]">权属证明编号</label>
                      <input
                        value={ownershipInfo.certNo}
                        onChange={(e) => {
                          setOwnershipDirty(true);
                          setOwnershipInfo((p) => ({ ...p, certNo: e.target.value }));
                        }}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[#526077]">丘权号</label>
                      <input
                        value={ownershipInfo.parcelRightNo}
                        onChange={(e) => {
                          setOwnershipDirty(true);
                          setOwnershipInfo((p) => ({ ...p, parcelRightNo: e.target.value }));
                        }}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[#526077]">房屋买卖合同</label>
                      <input
                        value={ownershipInfo.houseSaleContract}
                        onChange={(e) => {
                          setOwnershipDirty(true);
                          setOwnershipInfo((p) => ({ ...p, houseSaleContract: e.target.value }));
                        }}
                        placeholder="待采集：文件编号 / 链接"
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[#526077]">其他证明文件</label>
                      <input
                        value={ownershipInfo.otherProofDocs}
                        onChange={(e) => {
                          setOwnershipDirty(true);
                          setOwnershipInfo((p) => ({ ...p, otherProofDocs: e.target.value }));
                        }}
                        placeholder="待采集：文件编号 / 链接"
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
                      />
                    </div>
                  </div>

                  <div className="space-y-2 rounded-[10px] border border-[#dce4ec] p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-medium text-[#191b2e]">产权人（4 列一组，可多组）</span>
                      <button
                        type="button"
                        onClick={() => {
                          setOwnershipDirty(true);
                          setOwnershipInfo((p) => ({
                            ...p,
                            additionalOwners: [
                              ...p.additionalOwners,
                              { rowKey: createOwnershipRowKey(), ownerName: '', ownerPhone: '', ownerIdType: '身份证', ownerIdCard: '' },
                            ],
                          }));
                        }}
                        className="mw-btn-secondary px-2.5 py-1 text-[11.5px] text-[#245ce5]"
                      >
                        添加产权人
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">产权人</label>
                        <input
                          value={ownershipInfo.ownerName}
                          onChange={(e) => {
                            setOwnershipDirty(true);
                            setOwnershipInfo((p) => ({ ...p, ownerName: e.target.value }));
                          }}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">联系电话</label>
                        <input
                          value={ownershipInfo.ownerPhone}
                          onChange={(e) => {
                            setOwnershipDirty(true);
                            setOwnershipInfo((p) => ({ ...p, ownerPhone: e.target.value }));
                          }}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">证件名称</label>
                        <input
                          value={ownershipInfo.ownerIdType}
                          onChange={(e) => {
                            setOwnershipDirty(true);
                            setOwnershipInfo((p) => ({ ...p, ownerIdType: e.target.value }));
                          }}
                          placeholder="待采集：证件名称选项"
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">证件号码</label>
                        <input
                          value={ownershipInfo.ownerIdCard}
                          onChange={(e) => {
                            setOwnershipDirty(true);
                            setOwnershipInfo((p) => ({ ...p, ownerIdCard: e.target.value }));
                          }}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                        />
                      </div>
                      {ownershipInfo.additionalOwners.map((row, idx) => (
                        <React.Fragment key={idx}>
                          <div className="sm:col-span-4 grid grid-cols-1 gap-2 rounded-[8px] bg-[#f8fafc] p-2 sm:grid-cols-4">
                            <input
                              aria-label={`产权人${idx + 2}`}
                              value={row.ownerName}
                              placeholder="产权人"
                              onChange={(e) => {
                                setOwnershipDirty(true);
                                setOwnershipInfo((p) => ({
                                  ...p,
                                  additionalOwners: p.additionalOwners.map((item, i) =>
                                    i === idx ? { ...item, ownerName: e.target.value } : item,
                                  ),
                                }));
                              }}
                              className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2"
                            />
                            <input
                              aria-label={`联系电话${idx + 2}`}
                              value={row.ownerPhone}
                              placeholder="联系电话"
                              onChange={(e) => {
                                setOwnershipDirty(true);
                                setOwnershipInfo((p) => ({
                                  ...p,
                                  additionalOwners: p.additionalOwners.map((item, i) =>
                                    i === idx ? { ...item, ownerPhone: e.target.value } : item,
                                  ),
                                }));
                              }}
                              className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                            />
                            <input
                              aria-label={`证件名称${idx + 2}`}
                              value={row.ownerIdType}
                              placeholder="证件名称"
                              onChange={(e) => {
                                setOwnershipDirty(true);
                                setOwnershipInfo((p) => ({
                                  ...p,
                                  additionalOwners: p.additionalOwners.map((item, i) =>
                                    i === idx ? { ...item, ownerIdType: e.target.value } : item,
                                  ),
                                }));
                              }}
                              className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2"
                            />
                            <div className="flex items-center gap-1">
                              <input
                                aria-label={`证件号码${idx + 2}`}
                                value={row.ownerIdCard}
                                placeholder="证件号码"
                                onChange={(e) => {
                                  setOwnershipDirty(true);
                                  setOwnershipInfo((p) => ({
                                    ...p,
                                    additionalOwners: p.additionalOwners.map((item, i) =>
                                      i === idx ? { ...item, ownerIdCard: e.target.value } : item,
                                    ),
                                  }));
                                }}
                                className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                              />
                              <button
                                type="button"
                                aria-label={`删除产权人${idx + 2}`}
                                onClick={() => {
                                  setOwnershipDirty(true);
                                  setOwnershipInfo((p) => ({
                                    ...p,
                                    additionalOwners: p.additionalOwners.filter((_, i) => i !== idx),
                                  }));
                                }}
                                className="shrink-0 text-[#a43e42]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        </React.Fragment>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[#526077]">产权证照片</label>
                      <button
                        type="button"
                        className="mw-btn-secondary px-3 py-1.5 text-[12px] text-[#245ce5]"
                        onClick={() => undefined}
                      >
                        上传图片
                      </button>
                      <textarea
                        value={ownershipInfo.certPhotoUrlsText}
                        onChange={(e) => {
                          setOwnershipDirty(true);
                          setOwnershipInfo((p) => ({ ...p, certPhotoUrlsText: e.target.value }));
                        }}
                        placeholder="每行一个图片链接（上传限制待采集）"
                        className="mt-2 h-16 w-full rounded-[6px] border border-[#dce4ec] px-2.5 py-1.5 font-mono text-[11px]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[#526077]">委托书</label>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled
                          title="发布委托书待采集"
                          className="mw-btn-secondary px-3 py-1.5 text-[12px] text-[#8b8fa3]"
                        >
                          发布委托书
                        </button>
                        <button
                          type="button"
                          className="mw-btn-secondary px-3 py-1.5 text-[12px] text-[#245ce5]"
                          onClick={() => undefined}
                        >
                          上传委托书
                        </button>
                      </div>
                      <textarea
                        value={ownershipInfo.entrustDocUrlsText}
                        onChange={(e) => {
                          setOwnershipDirty(true);
                          setOwnershipInfo((p) => ({ ...p, entrustDocUrlsText: e.target.value }));
                        }}
                        placeholder="每行一个委托书文件链接（上传限制待采集）"
                        className="mt-2 h-16 w-full rounded-[6px] border border-[#dce4ec] px-2.5 py-1.5 font-mono text-[11px]"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setOwnershipModalOpen(false)}
                      className="mw-btn-secondary px-4 py-1.5 text-[12px]"
                    >
                      关闭
                    </button>
                    <button
                      type="button"
                      onClick={() => setOwnershipModalOpen(false)}
                      className="mw-btn-primary px-4 py-1.5 text-[12px]"
                    >
                      确认
                    </button>
                  </div>
                </div>
              </div>
            )}

            {overlapConfirm?.open && (
              <div
                className="absolute inset-0 z-40 flex items-center justify-center bg-[#191b2e]/40 p-4"
                onClick={() => setOverlapConfirm(null)}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  onClick={(e) => e.stopPropagation()}
                  className="w-full max-w-md space-y-4 rounded-[20px] bg-white p-6 shadow-2xl"
                >
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#fff1f0] text-[#a43e42]">
                      <ShieldAlert className="h-4 w-4" />
                    </div>
                    <div className="space-y-1">
                      <h3 className="text-[16px] font-semibold text-[#191b2e]">系统提示</h3>
                      <p className="text-[13px] leading-relaxed text-[#526077]">该物业地址在整租中已存相同门牌号</p>
                    </div>
                  </div>
                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => setOverlapConfirm(null)}
                      className="mw-btn-secondary px-3.5 py-2 text-[13px]"
                    >
                      关闭
                    </button>
                  </div>
                </div>
              </div>
            )}

            <MwConfirmDialog
              position="stacked"
              open={remakeBillPromptOpen}
              title="是否重新生成未结账单"
              description="您修改了房东托管起止日期、收房价格、付款周期、收付款日规则、免租期、递增或维修方案等条款。是否需要按新条款作废重算未结清的应付账单？"
              confirmText="重算未结账单并保存"
              cancelText="仅保存信息不改账单"
              tone="primary"
              loading={loading}
              onCancel={() => {
                setRemakeBillPromptOpen(false);
                void executeEditSubmit(false);
              }}
              onConfirm={() => {
                setRemakeBillPromptOpen(false);
                void executeEditSubmit(true);
              }}
            />
          </>
        }
      >
        {mode === 'create' && (
          <div className="inline-flex overflow-hidden rounded-[7px] border border-[#dce4ec] bg-[#f8fafc] text-[12px]">
            {(['WHOLE', 'JOINT', 'CENTRALIZED'] as const).map((bt) => (
              <button
                key={bt}
                type="button"
                onClick={() => {
                  formUnsaved.markUnsaved();
                  setBusinessType(bt);
                  setWizardStep(1);
                  setJointStep(1);
                  setBillPreviewOpen(false);
                  setBillPreview(null);
                  if (storeId) void fetchNextHouseCode(storeId, bt);
                }}
                className={`px-3 py-1 font-medium transition ${
                  businessType === bt ? 'bg-[#245ce5] text-white' : 'text-[#526077] hover:bg-white'
                }`}
              >
                {bt === 'WHOLE' ? '整租' : bt === 'JOINT' ? '合租' : '集中'}
              </button>
            ))}
          </div>
        )}

        <div className="space-y-5 text-[12.5px]" onInputCapture={() => formUnsaved.markUnsaved()}>
          {errorMsg && (
            <div className="flex items-start gap-2 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3.5 py-2.5 text-[12px] text-[#a43e42]">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {billPreviewOpen && billPreview ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-[12px] border border-[#bfe5d2] bg-[#edf8f2] p-4">
                <div>
                  <div className="text-[14px] font-semibold text-[#216c54]">
                    核对房东应付账单明细（共 {billPreview.stages.length} 期）
                  </div>
                  <div className="mt-1 flex flex-wrap gap-4 text-[12px] text-[#191b2e] font-mono tabular-nums">
                    <span>租金总额：¥{billPreview.totalRent}</span>
                    <span>押金：¥{billPreview.totalDeposit}</span>
                    <span>免租抵扣：¥{billPreview.totalFreeRentDeduction}</span>
                    <span>维修扣减：¥{billPreview.totalRepairDeduction}</span>
                    <span className="font-bold text-[#245ce5]">应付合计：¥{billPreview.totalPayable}</span>
                  </div>
                  {billPreview.extendedEndDate && (
                    <div className="mt-1 text-[11.5px] text-[#216c54]">
                      含置尾/延租期后顺延到期日：{billPreview.extendedEndDate}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setBillPreviewOpen(false)}
                  className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                >
                  返回修改条款
                </button>
              </div>

              <div className="overflow-x-auto rounded-[12px] border border-[#e2e8f0] bg-white">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>期次</th>
                      <th>账期起止</th>
                      <th>应付日期</th>
                      <th>免租天数</th>
                      <th className="text-right">应付金额</th>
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
                        <td className="font-mono">—</td>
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
                        <td className="font-mono">{s.freeRentDays > 0 ? `${s.freeRentDays} 天` : '0 天'}</td>
                        <td className="text-right font-mono font-semibold text-[#191b2e] tabular-nums">
                          ¥{s.stageAmount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : mode === 'create' && businessType === 'JOINT' && jointStep === 2 ? (
            <div className="space-y-3">
              <RegisterUncollectedStepPlaceholder step={2} title="第 2 步：分配房间（待核）" />
              <p className="text-[11.5px] text-[#647189]">
                待核：合租第 2 步须保存后才能在全房通看到，本版本只保留步骤入口，不编造房间分配字段。
              </p>
            </div>
          ) : isCentralizedWizard && wizardStep === 2 ? (
            <div className="space-y-4 rounded-[14px] border border-[#dce4ec] bg-white p-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-[14px] font-semibold text-[#191b2e]">第 2 步：集中式项目房型配置</h4>
                  <p className="text-[11.5px] text-[#647189]">
                    定义项目内的房型名称、对外挂牌价及对应的房间号列表（逗号或换行分隔）
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="cent-add-room-type"
                  disabled={continueDetailPending}
                  onClick={() =>
                    commitRoomTypes((prev) => [
                      ...prev,
                      {
                        roomTypeName: `房型${prev.length + 1}`,
                        pricingAmount: defaultPricingAmount,
                        insideAreaSqm: '30.00',
                        roomNumbersText: `${200 + prev.length * 100 + 1}, ${200 + prev.length * 100 + 2}`,
                      },
                    ])
                  }
                  className="mw-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 text-[12px] text-[#245ce5]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加房型
                </button>
              </div>

              {continueDetailPending && (
                <p role="status" className="text-[12px] text-[#647189]">{LANDLORD_DETAIL_LOADING_MESSAGE}</p>
              )}
              <div className="space-y-3">
                {!continueDetailPending && roomTypes.map((rt, idx) => (
                  <div key={idx} className="grid grid-cols-1 gap-3 rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-3 sm:grid-cols-12">
                    <div className="sm:col-span-3">
                      <label className="mb-1 block text-[11.5px] text-[#526077]">房型名称</label>
                      <input
                        value={rt.roomTypeName}
                        onChange={(e) => {
                          const next = [...roomTypes];
                          next[idx] = { ...rt, roomTypeName: e.target.value };
                          commitRoomTypes(next);
                        }}
                        className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] bg-white px-2.5"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11.5px] text-[#526077]">默认月租(元)</label>
                      <input
                        value={rt.pricingAmount}
                        onChange={(e) => {
                          const next = [...roomTypes];
                          next[idx] = { ...rt, pricingAmount: e.target.value };
                          commitRoomTypes(next);
                        }}
                        className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] bg-white px-2.5 font-mono"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11.5px] text-[#526077]">面积(㎡)</label>
                      <input
                        value={rt.insideAreaSqm}
                        onChange={(e) => {
                          const next = [...roomTypes];
                          next[idx] = { ...rt, insideAreaSqm: e.target.value };
                          commitRoomTypes(next);
                        }}
                        className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] bg-white px-2.5 font-mono"
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <label className="mb-1 block text-[11.5px] text-[#526077]">房间号列表（逗号分隔）</label>
                      <input
                        value={rt.roomNumbersText}
                        onChange={(e) => {
                          const next = [...roomTypes];
                          next[idx] = { ...rt, roomNumbersText: e.target.value };
                          commitRoomTypes(next);
                        }}
                        placeholder="如 201, 202, 203"
                        className="h-[34px] w-full rounded-[6px] border border-[#dce4ec] bg-white px-2.5 font-mono"
                      />
                    </div>
                    <div className="flex items-end justify-end sm:col-span-1">
                      {roomTypes.length > 1 && (
                        <button
                          type="button"
                          onClick={() => commitRoomTypes((prev) => prev.filter((_, i) => i !== idx))}
                          className="rounded p-2 text-[#a43e42] hover:bg-[#fff6f5]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : isCentralizedWizard && wizardStep === 3 ? (
            <div className="space-y-4 rounded-[14px] border border-[#dce4ec] bg-white p-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-[14px] font-semibold text-[#191b2e]">
                    第 3 步：集中式项目房间分配预览（共 {parsedCentralizedRooms.length} 间）
                  </h4>
                  <p className="text-[11.5px] text-[#647189]">
                    提交后将批量生成以下房间与房型归属，并同步扣减可用房源间数配额
                  </p>
                </div>
              </div>
              {parsedCentralizedRooms.length === 0 ? (
                <div className="rounded-[10px] border border-dashed border-[#dce4ec] py-8 text-center text-[#8b8fa3]">
                  请返回第 2 步配置至少一个房型与房间号
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 md:grid-cols-5">
                  {parsedCentralizedRooms.map((rm, idx) => (
                    <div
                      key={`${rm.roomNumber}-${idx}`}
                      className="rounded-[10px] border border-[#dce4ec] bg-[#fafbfd] p-2.5"
                    >
                      <div className="font-mono text-[13px] font-bold text-[#245ce5]">{rm.roomNumber}</div>
                      <div className="mt-0.5 text-[11px] text-[#526077]">{rm.roomTypeName}</div>
                      <div className="mt-1 font-mono text-[11.5px] font-semibold text-[#191b2e]">
                        ¥{rm.pricingAmount}/月 {rm.insideAreaSqm ? `· ${rm.insideAreaSqm}㎡` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            /* Step 1: Full Landlord / Project Form */
            <>
              {/* Section 1: 物业与房源信息 */}
              <section className="space-y-3.5 rounded-[14px] border border-[#dce4ec] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#edf1f7] pb-2.5">
                  <h4 className="text-[13.5px] font-semibold text-[#191b2e]">
                    {businessType === 'CENTRALIZED' ? '项目基本信息' : '房源基础信息'}
                  </h4>
                  <div className="flex items-center gap-3">
                    <span className="text-[12px] text-[#526077]">房源类型：</span>
                    {(['LEASED_FROM_LANDLORD', 'SELF_OWNED'] as const).map((tt) => (
                      <label key={tt} className="inline-flex cursor-pointer items-center gap-1.5 text-[12px]">
                        <input
                          type="radio"
                          name="landlordTrustType"
                          checked={trustType === tt}
                          onChange={() => setTrustType(tt)}
                        />
                        <span className={trustType === tt ? 'font-semibold text-[#245ce5]' : 'text-[#4f5368]'}>
                          {ENTRUST_TYPE_LABELS[tt]}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      <span className="text-[#a43e42]">* </span>所属店面
                    </label>
                    <MwSelect
                      aria-label="所属店面"
                      size="sm"
                      value={storeId}
                      disabled={isEditOrPerfect}
                      onChange={(e) => {
                        const nextStore = e.target.value;
                        setStoreId(nextStore);
                        setGroupId('');
                        if (mode === 'create') void fetchNextHouseCode(nextStore, businessType);
                      }}
                      className="w-full"
                    >
                      <option value="">请选择门店</option>
                      {stores?.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.storeName}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">所属分组</label>
                    <MwSelect
                      aria-label="所属分组"
                      size="sm"
                      value={groupId}
                      onChange={(e) => setGroupId(e.target.value)}
                      disabled={storeGroups.length === 0}
                      className="w-full"
                    >
                      <option value="">{storeGroups.length === 0 ? '暂无分组' : '不指定分组'}</option>
                      {storeGroups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.groupName}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      <span className="text-[#a43e42]">* </span>房源编号
                    </label>
                    <div className="flex gap-1">
                      <input
                        value={houseCode}
                        disabled={isEditOrPerfect}
                        onChange={(e) => {
                          houseCodeRevision.current += 1;
                          setHouseCode(e.target.value);
                        }}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono text-[12px] disabled:bg-[#f8fafc]"
                      />
                      {mode === 'create' && (
                        <button
                          type="button"
                          title="自动生成编号"
                          onClick={() => void fetchNextHouseCode(storeId, businessType)}
                          className="mw-btn-secondary shrink-0 px-2"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[11.5px] text-[#526077]">
                      <span>
                        <span className="text-[#a43e42]">* </span>所属小区 / 项目
                      </span>
                      <button
                        type="button"
                        onClick={() => setNewCommunityOpen((v) => !v)}
                        className="text-[11px] text-[#245ce5] hover:underline"
                      >
                        + 新建小区
                      </button>
                    </div>
                    <MwSelect
                      aria-label="所属小区"
                      size="sm"
                      value={communityId}
                      onChange={(e) => setCommunityId(e.target.value)}
                      className="w-full"
                    >
                      <option value="">请选择小区</option>
                      {(communities || []).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.communityName}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                </div>

                {newCommunityOpen && (
                  <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[#bfd6ff] bg-[#f4f8ff] p-2.5">
                    <input
                      placeholder="小区名称（如 滨江一号）"
                      value={newCommunityName}
                      onChange={(e) => setNewCommunityName(e.target.value)}
                      className="h-[30px] flex-1 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px]"
                    />
                    <input
                      placeholder="详细地址（可选）"
                      value={newCommunityAddr}
                      onChange={(e) => setNewCommunityAddr(e.target.value)}
                      className="h-[30px] flex-1 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleQuickCreateCommunity()}
                      className="mw-btn-primary h-[30px] px-3 text-[12px]"
                    >
                      保存小区
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">楼栋</label>
                    <input
                      placeholder="如 3栋"
                      value={building}
                      onChange={(e) => setBuilding(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">单元</label>
                    <input
                      placeholder="如 1单元"
                      value={unitName}
                      onChange={(e) => setUnitName(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      {businessType !== 'CENTRALIZED' && <span className="text-[#a43e42]">* </span>}门牌号
                    </label>
                    <input
                      placeholder={businessType === 'CENTRALIZED' ? '项目门牌(可选)' : '如 1001室'}
                      value={doorNumber}
                      onChange={(e) => setDoorNumber(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">所在楼层 / 总楼层</label>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        value={floorNumber}
                        onChange={(e) => setFloorNumber(e.target.value)}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                      />
                      <span className="text-[#8b8fa3]">/</span>
                      <input
                        type="number"
                        value={totalFloors}
                        onChange={(e) => setTotalFloors(e.target.value)}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">套内面积 (㎡)</label>
                    <input
                      value={insideAreaSqm}
                      onChange={(e) => setInsideAreaSqm(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </div>
                  <div className="flex items-end pb-1">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-[#191b2e]">
                      <input type="checkbox" checked={hasElevator} onChange={(e) => setHasElevator(e.target.checked)} />
                      <span>有电梯</span>
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">房屋类型</label>
                    <MwSelect size="sm" aria-label="房屋类型" value={housingType} onChange={(e) => setHousingType(e.target.value)} className="w-full">
                      {HOUSING_TYPE_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">装修状态</label>
                    <MwSelect
                      size="sm"
                      value={decorationStateCode}
                      onChange={(e) => setDecorationStateCode(e.target.value)}
                      className="w-full"
                    >
                      {DECORATION_STATE_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11.5px] text-[#526077]">
                      户型配置 ({isEditOrPerfect && !huxingDirty && initialLandlordSnap && !initialLandlordSnap.huxing ? '未设置' : huxingStr})
                    </label>
                    <div className="grid grid-cols-4 gap-1">
                      <input
                        type="number"
                        min={0}
                        value={bedroomCount}
                        onChange={(e) => {
                          setHuxingDirty(true);
                          setBedroomCount(Number(e.target.value));
                        }}
                        className="h-[32px] rounded-[6px] border border-[#dce4ec] px-1.5 font-mono"
                        title="室"
                      />
                      <input
                        type="number"
                        min={0}
                        value={livingRoomCount}
                        onChange={(e) => {
                          setHuxingDirty(true);
                          setLivingRoomCount(Number(e.target.value));
                        }}
                        className="h-[32px] rounded-[6px] border border-[#dce4ec] px-1.5 font-mono"
                        title="厅"
                      />
                      <input
                        type="number"
                        min={0}
                        value={kitchenCount}
                        onChange={(e) => {
                          setHuxingDirty(true);
                          setKitchenCount(Number(e.target.value));
                        }}
                        className="h-[32px] rounded-[6px] border border-[#dce4ec] px-1.5 font-mono"
                        title="厨"
                      />
                      <input
                        type="number"
                        min={0}
                        value={bathroomCount}
                        onChange={(e) => {
                          setHuxingDirty(true);
                          setBathroomCount(Number(e.target.value));
                        }}
                        className="h-[32px] rounded-[6px] border border-[#dce4ec] px-1.5 font-mono"
                        title="卫"
                      />
                    </div>
                  </div>
                  {businessType !== 'CENTRALIZED' && mode === 'create' && (
                    <div>
                      <label className="mb-1 block text-[11.5px] text-[#526077]">初始房间数</label>
                      <input
                        type="number"
                        min={1}
                        max={30}
                        value={roomCount}
                        disabled={businessType === 'WHOLE'}
                        onChange={(e) => setRoomCount(Math.max(1, Number(e.target.value)))}
                        className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc]"
                      />
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">默认出房月租 (元)</label>
                    <input
                      value={defaultPricingAmount}
                      onChange={(e) => setDefaultPricingAmount(e.target.value)}
                      className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono"
                    />
                  </div>
                </div>

                {businessType === 'CENTRALIZED' && (
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">项目介绍</label>
                    <textarea
                      rows={2}
                      value={projectDescription}
                      onChange={(e) => setProjectDescription(e.target.value)}
                      placeholder="填写集中式公寓项目亮点、周边配套及交通描述..."
                      className="w-full rounded-[6px] border border-[#dce4ec] p-2 text-[12px]"
                    />
                  </div>
                )}
              </section>

              {/* Section 2: 人员归属与渠道 */}
              <section className="space-y-3 rounded-[14px] border border-[#dce4ec] bg-white p-4">
                <h4 className="border-b border-[#edf1f7] pb-2 text-[13.5px] font-semibold text-[#191b2e]">
                  收房人员归属与渠道来源
                </h4>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">收房业务员</label>
                    <SearchableMemberSelect
                      aria-label="收房业务员"
                      value={salesmanMemberId}
                      disabled={isPerfect && lockedInPerfect.salesman}
                      onChange={(val) => setSalesmanMemberId(val)}
                      options={memberOptions}
                      placeholder="选择收房业务员"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">收房协助人员</label>
                    <SearchableMemberSelect
                      aria-label="收房协助人员"
                      value={helperMemberId}
                      disabled={isPerfect && lockedInPerfect.helper}
                      onChange={(val) => setHelperMemberId(val)}
                      options={memberOptions}
                      placeholder="可选协助人"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">房源管家</label>
                    <SearchableMemberSelect
                      aria-label="房源管家"
                      value={butlerMemberId}
                      onChange={(val) => setButlerMemberId(val)}
                      options={memberOptions}
                      placeholder="选择房源管家"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] text-[#526077]">房源渠道来源</label>
                    <MwSelect
                      size="sm"
                      value={channelDicId}
                      onChange={(e) => {
                        setChannelDirty(true);
                        setChannelDicId(e.target.value);
                      }}
                      className="w-full"
                    >
                      <option value="">{isEditOrPerfect ? '保持原渠道不变' : '请选择渠道'}</option>
                      {channelOptions.map((ch) => (
                        <option key={ch.id} value={ch.itemKey}>
                          {ch.itemLabel}
                        </option>
                      ))}
                    </MwSelect>
                  </div>
                </div>
              </section>

              {/* Section 3 & 4: Hidden automatically when SELF_OWNED */}
              {trustType === 'LEASED_FROM_LANDLORD' && (
                <>
                  {/* Section 3: 房东主体、产权与收款账户 */}
                  <section className="space-y-3.5 rounded-[14px] border border-[#dce4ec] bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#edf1f7] pb-2">
                      <div className="flex items-center gap-3">
                        <h4 className="text-[13.5px] font-semibold text-[#191b2e]">房东信息与合同介质</h4>
                        <div className="inline-flex overflow-hidden rounded-[6px] border border-[#dce4ec] text-[11.5px]">
                          {(['PERSONAL', 'ENTERPRISE'] as const).map((nt) => (
                            <button
                              key={nt}
                              type="button"
                              onClick={() => setLandlordNature(nt)}
                              className={`px-2.5 py-0.5 ${
                                landlordNature === nt ? 'bg-[#245ce5] text-white' : 'bg-white text-[#526077]'
                              }`}
                            >
                              {nt === 'PERSONAL' ? '个人房东' : '企业房东'}
                            </button>
                          ))}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setOwnershipModalOpen(true)}
                        className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px] text-[#245ce5]"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        {ownershipInfo.certNo ? '已录产权信息 (点击编辑)' : '添加产权信息'}
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">合同签署形式</label>
                        <MwSelect
                          size="sm"
                          value={contractType}
                          onChange={(e) => setContractType(e.target.value as typeof contractType)}
                          className="w-full"
                        >
                          <option value="ENTRUST_MANAGED">托管电子合同</option>
                          <option value="STANDARD_ELECTRONIC">标准电子合同</option>
                          <option value="PAPER_ARCHIVE">纸质合同归档</option>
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
                          <option value="">默认托管模板</option>
                          {(templates || []).map((tpl) => (
                            <option key={tpl.id} value={tpl.id}>
                              {tpl.templateName}
                            </option>
                          ))}
                        </MwSelect>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">联系方式类型</label>
                        <MwSelect
                          size="sm"
                          value={contactType}
                          onChange={(e) => setContactType(e.target.value as 'MOBILE' | 'LANDLINE')}
                          className="w-full"
                        >
                          <option value="MOBILE">手机号</option>
                          <option value="LANDLINE">座机号</option>
                        </MwSelect>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">
                          {mode === 'create' && !(continueCentralizedProject && maskedHints.phone) && (
                            <span className="text-[#a43e42]">* </span>
                          )}
                          房东联系电话
                        </label>
                        <input
                          placeholder={
                            isPhoneRestricted
                              ? '无权查看或修改电话'
                              : maskedHints.phone
                                ? `原值 ${maskedHints.phone}（留空则保持不变）`
                                : '请输入手机号'
                          }
                          disabled={isPhoneRestricted}
                          readOnly={isPhoneRestricted}
                          value={isPhoneRestricted ? '' : landlordPhone}
                          onChange={(e) => setLandlordPhone(e.target.value)}
                          className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                        />
                      </div>
                    </div>

                    {landlordNature === 'PERSONAL' ? (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-[11.5px] text-[#526077]">
                            {!isNameRestricted && <span className="text-[#a43e42]">* </span>}房东姓名
                          </label>
                          <input
                            placeholder={isNameRestricted ? '无权查看明文' : '请输入真实姓名'}
                            disabled={isNameRestricted}
                            readOnly={isNameRestricted}
                            value={isNameRestricted ? `${landlordName || '脱敏姓名'}（无权查看明文）` : landlordName}
                            onChange={(e) => setLandlordName(e.target.value)}
                            className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 disabled:bg-[#f8fafc] disabled:text-[#647189]"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11.5px] text-[#526077]">证件类型</label>
                          <MwSelect size="sm" value={landlordIdType} onChange={(e) => setLandlordIdType(e.target.value)} className="w-full">
                            {Object.entries(CERT_TYPE_LABELS).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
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
                                : maskedHints.idCard
                                  ? `原值 ${maskedHints.idCard}（留空保持不变）`
                                  : '请输入证件号'
                            }
                            disabled={isIdCardRestricted}
                            readOnly={isIdCardRestricted}
                            value={isIdCardRestricted ? '' : landlordIdCard}
                            onChange={(e) => setLandlordIdCard(e.target.value)}
                            className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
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
                            disabled={isNameRestricted}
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
                          <label className="mb-1 block text-[11.5px] text-[#526077]">企业法人</label>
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
                          <label className="mb-1 block text-[11.5px] text-[#526077]">经办人</label>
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

                    {/* 收款银行卡 */}
                    <div className="grid grid-cols-1 gap-3 border-t border-[#edf1f7] pt-3 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">收款账户姓名</label>
                        <input
                          disabled={isPayeeAccountRestricted}
                          readOnly={isPayeeAccountRestricted}
                          placeholder={isPayeeAccountRestricted ? '无权查看明文' : undefined}
                          value={isPayeeAccountRestricted ? `${payeeAccount.transferAccounts || '脱敏户名'}（无权查看明文）` : payeeAccount.transferAccounts}
                          onChange={(e) => {
                            setPayeeNameTouched(true);
                            setPayeeAccount((p) => ({ ...p, transferAccounts: e.target.value }));
                          }}
                          className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 disabled:bg-[#f8fafc] disabled:text-[#647189]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">开户银行</label>
                        <MwSelect
                          size="sm"
                          disabled={isPayeeBankRestricted}
                          value={payeeAccount.transferBank}
                          onChange={(e) => {
                            setPayeeBankDirty(true);
                            setPayeeAccount((p) => ({ ...p, transferBank: e.target.value }));
                          }}
                          className="w-full"
                        >
                          {(!payeeAccount.transferBank || isEditOrPerfect) && (
                            <option value="">{isEditOrPerfect ? '保持原开户行（未设置）' : '请选择开户行'}</option>
                          )}
                          {BANK_LIST_OPTIONS.map((b) => (
                            <option key={b} value={b}>
                              {b}
                            </option>
                          ))}
                        </MwSelect>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">收款银行卡号</label>
                        <input
                          disabled={isPayeeCardRestricted}
                          readOnly={isPayeeCardRestricted}
                          placeholder={
                            isPayeeCardRestricted
                              ? '无权查看或修改银行卡号'
                              : maskedHints.bankAcc
                                ? `原值 ${maskedHints.bankAcc}（留空保持不变）`
                                : '请输入银行卡号'
                          }
                          value={isPayeeCardRestricted ? '' : payeeAccount.accountNumber}
                          onChange={(e) => {
                            setPayeeAccount((p) => ({ ...p, accountNumber: e.target.value }));
                          }}
                          className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                        />
                      </div>
                    </div>
                  </section>

                  {/* Section 4: 托管条款（租期/租金/押金/缴费/免租/递增/维修） */}
                  <section className="space-y-3.5 rounded-[14px] border border-[#dce4ec] bg-white p-4">
                    <h4 className="border-b border-[#edf1f7] pb-2 text-[13.5px] font-semibold text-[#191b2e]">
                      托管合同条款与账期规则
                    </h4>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">
                          <span className="text-[#a43e42]">* </span>托管开始日期
                        </label>
                        <input
                          type="date"
                          disabled={isPerfect && lockedInPerfect.start}
                          value={hostingStartTime}
                          onChange={(e) => handleStartDateChange(e.target.value)}
                          className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">
                          <span className="text-[#a43e42]">* </span>托管结束日期
                        </label>
                        <input
                          type="date"
                          disabled={isPerfect && lockedInPerfect.end}
                          value={hostingEndTime}
                          onChange={(e) => handleEndDateChange(e.target.value)}
                          className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc]"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <div className="mb-1 flex items-center justify-between text-[11.5px] text-[#526077]">
                          <span>托管期限（年 / 月 / 天）</span>
                          <div className="flex gap-1">
                            {[
                              { label: '1年', y: 1 },
                              { label: '3年', y: 3 },
                              { label: '5年', y: 5 },
                            ].map((chip) => (
                              <button
                                key={chip.label}
                                type="button"
                                disabled={isPerfect && lockedInPerfect.end}
                                onClick={() => applyTermPreset(chip.y, 0, 0)}
                                className="rounded border border-[#dce4ec] bg-[#f8fafc] px-1.5 py-0.5 text-[10.5px] text-[#245ce5] hover:bg-[#e4eeff]"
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
                            disabled={isPerfect && lockedInPerfect.end}
                            value={limitYear}
                            onChange={(e) => applyTermPreset(Math.max(0, Number(e.target.value)), limitMonth, limitDay)}
                            className="h-[32px] rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                          />
                          <input
                            type="number"
                            min={0}
                            disabled={isPerfect && lockedInPerfect.end}
                            value={limitMonth}
                            onChange={(e) => applyTermPreset(limitYear, Math.max(0, Number(e.target.value)), limitDay)}
                            className="h-[32px] rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                          />
                          <input
                            type="number"
                            min={0}
                            disabled={isPerfect && lockedInPerfect.end}
                            value={limitDay}
                            onChange={(e) => applyTermPreset(limitYear, limitMonth, Math.max(0, Number(e.target.value)))}
                            className="h-[32px] rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">
                          {!isPriceRestricted && <span className="text-[#a43e42]">* </span>}收房价格
                        </label>
                        <div className="flex gap-1">
                          <input
                            disabled={isPriceRestricted || (isPerfect && lockedInPerfect.price)}
                            readOnly={isPriceRestricted}
                            value={isPriceRestricted ? '无权查看' : joePrice}
                            onChange={(e) => setJoePrice(e.target.value)}
                            className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                          />
                          <MwSelect
                            size="sm"
                            value={priceUnit}
                            disabled={isPriceRestricted || (isPerfect && lockedInPerfect.price)}
                            onChange={(e) => setPriceUnit(e.target.value as typeof priceUnit)}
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
                          <span>房东押金 (元)</span>
                          <button
                            type="button"
                            disabled={isPriceRestricted || isDepositRestricted || (isPerfect && lockedInPerfect.deposit)}
                            onClick={() => setDepositMoney(joePrice)}
                            className="text-[10.5px] text-[#245ce5] hover:underline disabled:opacity-40"
                          >
                            同月租
                          </button>
                        </div>
                        <input
                          disabled={isDepositRestricted || (isPerfect && lockedInPerfect.deposit)}
                          readOnly={isDepositRestricted}
                          value={isDepositRestricted ? '无权查看' : depositMoney}
                          onChange={(e) => setDepositMoney(e.target.value)}
                          className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:bg-[#f8fafc] disabled:text-[#647189]"
                        />
                      </div>
                      <div>
                        <div className="mb-1 flex items-center justify-between text-[11.5px] text-[#526077]">
                          <span>付款周期</span>
                          <div className="flex gap-1">
                            {[1, 3, 6, 12].map((pm) => (
                              <button
                                key={pm}
                                type="button"
                                onClick={() => setPaymentMethod(pm)}
                                className={`rounded border px-1.5 py-0.5 text-[10px] ${
                                  paymentMethod === pm
                                    ? 'border-[#245ce5] bg-[#e4eeff] text-[#245ce5]'
                                    : 'border-[#dce4ec] text-[#647189]'
                                }`}
                              >
                                {pm === 1 ? '月' : pm === 3 ? '季' : pm === 6 ? '半年' : '年'}
                              </button>
                            ))}
                          </div>
                        </div>
                        <MwSelect
                          size="sm"
                          value={String(paymentMethod)}
                          onChange={(e) => setPaymentMethod(Number(e.target.value))}
                          className="w-full"
                        >
                          {PAYMENT_PERIOD_OPTIONS.map((p) => (
                            <option key={p.value} value={String(p.value)}>
                              {p.label}
                            </option>
                          ))}
                        </MwSelect>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">付款日规则</label>
                        <div className="flex gap-1">
                          <MwSelect
                            size="sm"
                            value={beforePostpone}
                            onChange={(e) => setBeforePostpone(e.target.value as typeof beforePostpone)}
                            className="flex-1"
                          >
                            {Object.entries(PAY_DAY_TYPE_LABELS).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </MwSelect>
                          {beforePostpone === 'FIXED' ? (
                            <input
                              type="number"
                              min={1}
                              max={31}
                              value={fixedDay}
                              onChange={(e) => setFixedDay(Math.min(31, Math.max(1, Number(e.target.value))))}
                              className="h-[32px] w-16 rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                              title="每月固定日"
                            />
                          ) : (
                            <input
                              type="number"
                              min={0}
                              max={90}
                              value={advanceDay}
                              onChange={(e) => setAdvanceDay(Math.max(0, Number(e.target.value)))}
                              className="h-[32px] w-16 rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                              title="天数"
                            />
                          )}
                        </div>
                      </div>
                    </div>

                    {/* 免租期与递增约定 */}
                    <div className="grid grid-cols-1 gap-3 border-t border-[#edf1f7] pt-3 sm:grid-cols-2">
                      <div className="space-y-2 rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-[#191b2e]">免租期约定</span>
                          <MwSelect
                            size="xs"
                            value={String(freeRentType)}
                            onChange={(e) => {
                              const nextType = Number(e.target.value) as typeof freeRentType;
                              setFreeRentDirty(true);
                              setFreeRentType(nextType);
                              if (nextType === 2) {
                                recomputeAnnualFreeRent(freeRentYear, freeRentMonth, freeRentDay, effectiveYears);
                              }
                            }}
                            className="w-48"
                          >
                            {Object.entries(RENT_FREE_MODE_LABELS).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </MwSelect>
                        </div>
                        {freeRentType !== 0 && freeRentType !== 3 && (
                          <div className="grid grid-cols-3 gap-2">
                            <label className="text-[11px] text-[#526077]">
                              免租年
                              <input
                                type="number"
                                min={0}
                                value={freeRentYear}
                                onChange={(e) => {
                                  const nextY = Math.max(0, Number(e.target.value));
                                  setFreeRentDirty(true);
                                  setExternalPreFreeRentDays(null);
                                  setFreeRentYear(nextY);
                                  if (freeRentType === 2) {
                                    recomputeAnnualFreeRent(nextY, freeRentMonth, freeRentDay, effectiveYears);
                                  }
                                }}
                                className="mt-0.5 h-[30px] w-full rounded border border-[#dce4ec] bg-white px-2 font-mono"
                              />
                            </label>
                            <label className="text-[11px] text-[#526077]">
                              免租月
                              <input
                                type="number"
                                min={0}
                                value={freeRentMonth}
                                onChange={(e) => {
                                  const nextM = Math.max(0, Number(e.target.value));
                                  setFreeRentDirty(true);
                                  setExternalPreFreeRentDays(null);
                                  setFreeRentMonth(nextM);
                                  if (freeRentType === 2) {
                                    recomputeAnnualFreeRent(freeRentYear, nextM, freeRentDay, effectiveYears);
                                  }
                                }}
                                className="mt-0.5 h-[30px] w-full rounded border border-[#dce4ec] bg-white px-2 font-mono"
                              />
                            </label>
                            <label className="text-[11px] text-[#526077]">
                              免租天
                              <input
                                type="number"
                                min={0}
                                value={freeRentDay}
                                onChange={(e) => {
                                  const nextD = Math.max(0, Number(e.target.value));
                                  setFreeRentDirty(true);
                                  setExternalPreFreeRentDays(null);
                                  setFreeRentDay(nextD);
                                  if (freeRentType === 2) {
                                    recomputeAnnualFreeRent(freeRentYear, freeRentMonth, nextD, effectiveYears);
                                  }
                                }}
                                className="mt-0.5 h-[30px] w-full rounded border border-[#dce4ec] bg-white px-2 font-mono"
                              />
                            </label>
                          </div>
                        )}
                        {freeRentType === 2 && (
                          <div className="space-y-1">
                            <div className="text-[11px] text-[#526077]">各年度分摊免租天数（可微调）：</div>
                            <div className="flex flex-wrap gap-2">
                              {annualFreeRentDays.map((d, idx) => (
                                <label key={idx} className="flex items-center gap-1 text-[11px]">
                                  <span>第{idx + 1}年</span>
                                  <input
                                    type="number"
                                    min={0}
                                    value={d}
                                    onChange={(e) => {
                                      setFreeRentDirty(true);
                                      const next = [...annualFreeRentDays];
                                      next[idx] = Math.max(0, Number(e.target.value));
                                      setAnnualFreeRentDays(next);
                                    }}
                                    className="h-[26px] w-14 rounded border border-[#dce4ec] bg-white px-1.5 font-mono"
                                  />
                                </label>
                              ))}
                            </div>
                          </div>
                        )}
                        {freeRentType === 3 && (
                          <div className="space-y-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setFreeRentDirty(true);
                                setIrregularFreeRentList((p) => [
                                  ...p,
                                  { startDate: hostingStartTime, endDate: hostingStartTime, freeRentDays: 10 },
                                ]);
                              }}
                              className="text-[11px] font-medium text-[#245ce5] hover:underline"
                            >
                              + 添加不规则免租段
                            </button>
                            {irregularFreeRentList.map((seg, idx) => (
                              <div key={idx} className="flex items-center gap-1.5">
                                <input
                                  type="date"
                                  value={seg.startDate}
                                  onChange={(e) => {
                                    setFreeRentDirty(true);
                                    const next = [...irregularFreeRentList];
                                    next[idx] = { ...seg, startDate: e.target.value };
                                    setIrregularFreeRentList(next);
                                  }}
                                  className="h-[28px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                                />
                                <input
                                  type="date"
                                  value={seg.endDate}
                                  onChange={(e) => {
                                    setFreeRentDirty(true);
                                    const next = [...irregularFreeRentList];
                                    next[idx] = { ...seg, endDate: e.target.value };
                                    setIrregularFreeRentList(next);
                                  }}
                                  className="h-[28px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                                />
                                <input
                                  type="number"
                                  min={0}
                                  value={seg.freeRentDays}
                                  onChange={(e) => {
                                    setFreeRentDirty(true);
                                    const next = [...irregularFreeRentList];
                                    next[idx] = { ...seg, freeRentDays: Math.max(0, Number(e.target.value)) };
                                    setIrregularFreeRentList(next);
                                  }}
                                  className="h-[28px] w-14 rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFreeRentDirty(true);
                                    setIrregularFreeRentList((p) => p.filter((_, i) => i !== idx));
                                  }}
                                  className="text-[#a43e42]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="space-y-2 rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-[#191b2e]">租金递增约定</span>
                          <MwSelect
                            size="xs"
                            value={String(addType)}
                            onChange={(e) => {
                              setEscalationDirty(true);
                              setAddType(Number(e.target.value) as typeof addType);
                            }}
                            className="w-48"
                          >
                            {Object.entries(ESCALATION_TYPE_LABELS).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </MwSelect>
                        </div>
                        {(addType === 1 || addType === 2) && (
                          <div className="flex flex-wrap gap-2">
                            {escalationValues.map((val, idx) => (
                              <label key={idx} className="flex items-center gap-1 text-[11px]">
                                <span>第{idx + 1}年</span>
                                <input
                                  type="number"
                                  value={val}
                                  disabled={idx === 0}
                                  onChange={(e) => {
                                    setEscalationDirty(true);
                                    const next = [...escalationValues];
                                    next[idx] = Number(e.target.value);
                                    setEscalationValues(next);
                                  }}
                                  className="h-[26px] w-16 rounded border border-[#dce4ec] bg-white px-1.5 font-mono disabled:bg-[#f2f5fb]"
                                />
                                <span>{addType === 1 ? '%' : '元'}</span>
                              </label>
                            ))}
                          </div>
                        )}
                        {addType === 3 && (
                          <div className="space-y-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEscalationDirty(true);
                                setIrregularIncreaseList((p) => [
                                  ...p,
                                  { startDate: hostingStartTime, endDate: hostingEndTime, amount: '200.00' },
                                ]);
                              }}
                              className="text-[11px] font-medium text-[#245ce5] hover:underline"
                            >
                              + 添加不规则递增段
                            </button>
                            {irregularIncreaseList.map((seg, idx) => (
                              <div key={idx} className="flex items-center gap-1.5">
                                <input
                                  type="date"
                                  value={seg.startDate}
                                  onChange={(e) => {
                                    setEscalationDirty(true);
                                    const next = [...irregularIncreaseList];
                                    next[idx] = { ...seg, startDate: e.target.value };
                                    setIrregularIncreaseList(next);
                                  }}
                                  className="h-[28px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                                />
                                <input
                                  type="date"
                                  value={seg.endDate}
                                  onChange={(e) => {
                                    setEscalationDirty(true);
                                    const next = [...irregularIncreaseList];
                                    next[idx] = { ...seg, endDate: e.target.value };
                                    setIrregularIncreaseList(next);
                                  }}
                                  className="h-[28px] rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                                />
                                <input
                                  value={seg.amount}
                                  onChange={(e) => {
                                    setEscalationDirty(true);
                                    const next = [...irregularIncreaseList];
                                    next[idx] = { ...seg, amount: e.target.value };
                                    setIrregularIncreaseList(next);
                                  }}
                                  className="h-[28px] w-20 rounded border border-[#dce4ec] bg-white px-1.5 font-mono text-[11px]"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEscalationDirty(true);
                                    setIrregularIncreaseList((p) => p.filter((_, i) => i !== idx));
                                  }}
                                  className="text-[#a43e42]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 维修方案 */}
                    <div className="grid grid-cols-1 gap-3 border-t border-[#edf1f7] pt-3 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-[11.5px] text-[#526077]">房东维修 / 装修抵扣方案</label>
                        <MwSelect
                          size="sm"
                          aria-label="维修方案"
                          value={String(extendType)}
                          onChange={(e) => {
                            setExtendDirty(true);
                            setExtendType(Number(e.target.value) as typeof extendType);
                          }}
                          className="w-full"
                        >
                          {Object.entries(LANDLORD_REPAIR_PLAN_LABELS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </MwSelect>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">维修方案金额</label>
                        <div className="flex items-center gap-1.5">
                          {LANDLORD_REPAIR_PLAN_AMOUNT_CONFIG[extendType]?.field === 'days' ? (
                            <input
                              aria-label="维修方案金额"
                              type="number"
                              min={1}
                              disabled={!LANDLORD_REPAIR_PLAN_AMOUNT_CONFIG[extendType]?.editable}
                              value={extendLeaseDay}
                              onChange={(e) => {
                                setExtendDirty(true);
                                setExtendLeaseDay(Math.max(1, Number(e.target.value)));
                              }}
                              className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:cursor-not-allowed disabled:bg-[#f1f4f8] disabled:text-[#8b8fa3]"
                            />
                          ) : (
                            <input
                              aria-label="维修方案金额"
                              inputMode="decimal"
                              disabled={!LANDLORD_REPAIR_PLAN_AMOUNT_CONFIG[extendType]?.editable}
                              value={extendRepairAmount}
                              onChange={(e) => {
                                setExtendDirty(true);
                                setExtendRepairAmount(e.target.value);
                              }}
                              className="h-[32px] w-full rounded-[6px] border border-[#dce4ec] px-2.5 font-mono disabled:cursor-not-allowed disabled:bg-[#f1f4f8] disabled:text-[#8b8fa3]"
                            />
                          )}
                          <span className="shrink-0 text-[11.5px] text-[#526077]">
                            {LANDLORD_REPAIR_PLAN_AMOUNT_CONFIG[extendType]?.unit}
                          </span>
                        </div>
                      </div>
                    </div>
                  </section>

                  {/* Section 5: 交割水电、卡号、其他收支与备注 */}
                  <section className="space-y-3 rounded-[14px] border border-[#dce4ec] bg-white p-4">
                    <h4 className="border-b border-[#edf1f7] pb-2 text-[13.5px] font-semibold text-[#191b2e]">
                      交割底数、水电气卡号、其他费用与备注
                    </h4>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div>
                        <label className="mb-1 block text-[11px] text-[#526077]">冷水表底数</label>
                        <input
                          value={deliveryMeters.coldWater}
                          onChange={(e) => setDeliveryMeters((p) => ({ ...p, coldWater: e.target.value }))}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-[#526077]">热水表底数</label>
                        <input
                          value={deliveryMeters.hotWater}
                          onChange={(e) => setDeliveryMeters((p) => ({ ...p, hotWater: e.target.value }))}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-[#526077]">电表底数</label>
                        <input
                          value={deliveryMeters.electricity}
                          onChange={(e) => setDeliveryMeters((p) => ({ ...p, electricity: e.target.value }))}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-[#526077]">燃气表底数</label>
                        <input
                          value={deliveryMeters.gas}
                          onChange={(e) => setDeliveryMeters((p) => ({ ...p, gas: e.target.value }))}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] text-[#526077]">水卡卡号</label>
                        <input
                          value={utilityCardNumbers.waterCardNo}
                          onChange={(e) => setUtilityCardNumbers((p) => ({ ...p, waterCardNo: e.target.value }))}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-[#526077]">电卡卡号</label>
                        <input
                          value={utilityCardNumbers.electricCardNo}
                          onChange={(e) => setUtilityCardNumbers((p) => ({ ...p, electricCardNo: e.target.value }))}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-[#526077]">燃气卡号</label>
                        <input
                          value={utilityCardNumbers.gasCardNo}
                          onChange={(e) => setUtilityCardNumbers((p) => ({ ...p, gasCardNo: e.target.value }))}
                          className="h-[30px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono"
                        />
                      </div>
                    </div>

                    {/* 支付/扣除其他费用 */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-2.5">
                        <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-medium text-[#191b2e]">
                          <span>一次性支付/扣除其他费 ({coverWithdraw.length})</span>
                          <button
                            type="button"
                            onClick={() =>
                              setCoverWithdraw((p) => [...p, { costName: '中介费', costMethod: 1, costMoney: '500.00', remark: '' }])
                            }
                            className="text-[#245ce5] hover:underline"
                          >
                            + 添加
                          </button>
                        </div>
                        {coverWithdraw.map((f, idx) => (
                          <div key={idx} className="mb-1.5 flex items-center gap-1.5">
                            <input
                              placeholder="费用名"
                              value={f.costName}
                              onChange={(e) => {
                                const next = [...coverWithdraw];
                                next[idx] = { ...f, costName: e.target.value };
                                setCoverWithdraw(next);
                              }}
                              className="h-[28px] w-24 rounded border border-[#dce4ec] bg-white px-2 text-[11.5px]"
                            />
                            <MwSelect
                              size="xs"
                              value={String(f.costMethod)}
                              onChange={(e) => {
                                const next = [...coverWithdraw];
                                next[idx] = { ...f, costMethod: Number(e.target.value) };
                                setCoverWithdraw(next);
                              }}
                              className="flex-1"
                            >
                              {LANDLORD_OTHER_FEE_METHOD_OPTIONS.slice(0, 2).map((o) => (
                                <option key={o.value} value={String(o.value)}>
                                  {o.label}
                                </option>
                              ))}
                            </MwSelect>
                            <input
                              value={f.costMoney}
                              onChange={(e) => {
                                const next = [...coverWithdraw];
                                next[idx] = { ...f, costMoney: e.target.value };
                                setCoverWithdraw(next);
                              }}
                              className="h-[28px] w-20 rounded border border-[#dce4ec] bg-white px-2 font-mono text-[11.5px]"
                            />
                            <button
                              type="button"
                              onClick={() => setCoverWithdraw((p) => p.filter((_, i) => i !== idx))}
                              className="text-[#a43e42]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>

                      <div className="rounded-[10px] border border-[#e2e8f0] bg-[#fafbfd] p-2.5">
                        <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-medium text-[#191b2e]">
                          <span>周期性支付/扣除其他费 ({withdraw.length})</span>
                          <button
                            type="button"
                            onClick={() =>
                              setWithdraw((p) => [...p, { costName: '物业补贴', costMethod: 3, costMoney: '100.00', remark: '' }])
                            }
                            className="text-[#245ce5] hover:underline"
                          >
                            + 添加
                          </button>
                        </div>
                        {withdraw.map((f, idx) => (
                          <div key={idx} className="mb-1.5 flex items-center gap-1.5">
                            <input
                              placeholder="费用名"
                              value={f.costName}
                              onChange={(e) => {
                                const next = [...withdraw];
                                next[idx] = { ...f, costName: e.target.value };
                                setWithdraw(next);
                              }}
                              className="h-[28px] w-24 rounded border border-[#dce4ec] bg-white px-2 text-[11.5px]"
                            />
                            <MwSelect
                              size="xs"
                              value={String(f.costMethod)}
                              onChange={(e) => {
                                const next = [...withdraw];
                                next[idx] = { ...f, costMethod: Number(e.target.value) };
                                setWithdraw(next);
                              }}
                              className="flex-1"
                            >
                              {LANDLORD_OTHER_FEE_METHOD_OPTIONS.slice(2).map((o) => (
                                <option key={o.value} value={String(o.value)}>
                                  {o.label}
                                </option>
                              ))}
                            </MwSelect>
                            <input
                              value={f.costMoney}
                              onChange={(e) => {
                                const next = [...withdraw];
                                next[idx] = { ...f, costMoney: e.target.value };
                                setWithdraw(next);
                              }}
                              className="h-[28px] w-20 rounded border border-[#dce4ec] bg-white px-2 font-mono text-[11.5px]"
                            />
                            <button
                              type="button"
                              onClick={() => setWithdraw((p) => p.filter((_, i) => i !== idx))}
                              className="text-[#a43e42]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">合同备注（展示于合同文本）</label>
                        <textarea
                          rows={2}
                          placeholder={isEditOrPerfect ? '留空保持原备注不变' : ''}
                          value={contractRemark}
                          onChange={(e) => {
                            setContractRemarkDirty(true);
                            setContractRemark(e.target.value);
                          }}
                          className="w-full rounded-[6px] border border-[#dce4ec] p-2 text-[12px]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11.5px] text-[#526077]">内部备注（仅内部可见）</label>
                        <textarea
                          rows={2}
                          placeholder={isEditOrPerfect ? '留空保持原备注不变' : ''}
                          value={internalRemark}
                          onChange={(e) => {
                            setInternalRemarkDirty(true);
                            setInternalRemark(e.target.value);
                          }}
                          className="w-full rounded-[6px] border border-[#dce4ec] p-2 text-[12px]"
                        />
                      </div>
                    </div>
                  </section>
                </>
              )}
            </>
          )}
        </div>
      </QftFormDialog>
    </>
  );
}

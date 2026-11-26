'use client';

import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Ban,
  CalendarPlus,
  Check,
  ChevronDown,
  Download,
  Edit3,
  FileSignature,
  FileUp,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Unlock,
} from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import {
  COUNTERPARTY_NATURE_LABELS,
  flattenOrgTree,
  type OrgTreeNode,
} from '@/components/property/property-labels';
import { RegisterLandlordModal } from '@/components/property/register-landlord-modal';
import { RegisterTenantModal } from '@/components/property/register-tenant-modal';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import { AUDIT_GATE_LABELS, BUSINESS_TYPE_LABELS, CONTRACT_STATUS_BADGES } from '@/lib/labels';

const CONTRACT_TYPE_LABELS: Record<string, string> = {
  STANDARD_ELECTRONIC: '电子合同',
  PAPER_ARCHIVE: '纸质合同',
  ENTRUST_MANAGED: '托管代办',
};

const CONTRACT_NATURE_LABELS: Record<string, string> = {
  NEW_SIGN: '新签合同',
  RENEWAL: '续签合同',
  SUBLEASE: '转租合同',
  ROOM_EXCHANGE: '换房合同',
};

const SIGN_STATUS_LABELS: Record<string, string> = {
  PENDING_SIGN: '待签署',
  SIGNED: '已签署',
  REJECTED: '已拒签',
  VOIDED: '已作废',
};

const DECLARED_STATUS_LABELS: Record<string, string> = {
  UNDECLARED: '未申报',
  DECLARED: '已申报',
  FAILED: '申报失败',
  EXEMPT: '免申报',
};

const ENTERPRISE_STATE_LABELS: Record<string, string> = {
  IN_CONTRACT: '履约中',
  CHECKED_OUT: '已退租',
  VOIDED: '已作废',
};

interface ContractRow {
  id: string;
  housingId?: string;
  roomId?: string | null;
  contractNo: string;
  rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE';
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  contractType?: string;
  contractNature?: string;
  contractStatus: string;
  signStatus: string;
  beforeAuditStatus: string;
  afterAuditStatus: string;
  storeId?: string | null;
  storeName?: string | null;
  houseCodeSnapshot?: string | null;
  propertyAddressSnapshot: string;
  roomNumberSnapshot: string | null;
  counterpartyNameSnapshot: string;
  counterpartyPhoneMasked: string;
  contractStart: string;
  contractEnd: string;
  rentPrice: string | null;
  depositMoney: string | null;
  salesmanName?: string | null;
  helperMemberId?: string | null;
  helperName?: string | null;
  housekeeperMemberId?: string | null;
  housekeeperName?: string | null;
  butlerName?: string | null;
  tenantNature?: string | null;
  channelDicId?: string | null;
  channelName?: string | null;
  declaredStatus?: string | null;
  signedAt?: string | null;
  createdAt?: string | null;
  isFrozen?: boolean;
  isRenewed?: boolean;
  version: number;
}

interface ContractDetail extends ContractRow {
  housingId?: string;
  roomId?: string | null;
  internalRemark?: string | null;
  refundBank?: {
    transferAccounts?: string | null;
    accountNumberMasked?: string | null;
    transferBank?: string | null;
    openingBankName?: string | null;
    branchBankName?: string | null;
  } | null;
  contractExtrasJson?: {
    annualEscalationPct?: number;
    cohabitants?: Array<{ name: string; phoneMasked?: string | null; idNumberMasked?: string | null }>;
    meterReadings?: { coldWater?: string; hotWater?: string; electricity?: string; gas?: string; remark?: string } | null;
    remark?: string | null;
    channelName?: string | null;
  };
  rentStages: Array<{
    payCount: number;
    startDate: string;
    endDate: string;
    dueDate: string;
    freeRentDays: number | string;
    stageAmount: string;
  }>;
}

interface CheckoutPreview {
  contractId: string;
  depositHeld: string;
  proratedRentAmount: string;
  unpaidBillsTotal: string;
  extraDeductTotal?: string;
  extraRefundTotal?: string;
  netRefundOrCollect: string;
  unpaidBills?: Array<{
    id: string;
    billCode: string;
    billTerm: string;
    tradeDirection: string;
    debtAmount: string;
    tradeDate: string;
  }>;
  latestWechatCheckout?: {
    id: string;
    requestType: string;
    expectedDate: string;
    reason: string | null;
    refundAccountName: string | null;
    refundBankName: string | null;
    refundBranchName: string | null;
    refundAccountMasked: string | null;
  } | null;
  checkoutAuditRequired?: boolean;
}

interface CheckoutAdjustmentInput {
  label: string;
  direction: 'DEDUCT' | 'REFUND';
  amount: string;
}

function addOneYear(dateStr: string): string {
  const yr = Number(dateStr.slice(0, 4)) + 1;
  return `${yr}${dateStr.slice(4)}`;
}

function ContractsContent() {
  const { profile, hasPermission } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const canEditTenantForBiz = (biz: 'CENTRALIZED' | 'WHOLE' | 'JOINT') =>
    biz === 'WHOLE'
      ? hasPermission(AUTH_CODES.WHOLE_HOUSING_TENANT_UPDATE) || hasPermission(AUTH_CODES.WHOLE_TENANT_UPDATE)
      : biz === 'CENTRALIZED'
        ? hasPermission(AUTH_CODES.FOCUS_HOUSING_TENANT_UPDATE) || hasPermission(AUTH_CODES.FOCUS_TENANT_UPDATE)
        : hasPermission(AUTH_CODES.JOINT_HOUSING_TENANT_UPDATE) || hasPermission(AUTH_CODES.JOINT_TENANT_UPDATE);

  const canLookContractInfo = (c: { rentType: 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE'; businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT' }) => {
    if (c.rentType === 'LANDLORD_PAYABLE') {
      return c.businessType === 'WHOLE'
        ? hasPermission(AUTH_CODES.WHOLE_LOOK_HOUSING_INFO)
        : c.businessType === 'CENTRALIZED'
          ? hasPermission(AUTH_CODES.FOCUS_LOOK_HOUSING_INFO)
          : hasPermission(AUTH_CODES.JOINT_LOOK_HOUSING_INFO);
    }
    return c.businessType === 'WHOLE'
      ? hasPermission(AUTH_CODES.WHOLE_LOOK_TENANT_INFO)
      : c.businessType === 'CENTRALIZED'
        ? hasPermission(AUTH_CODES.FOCUS_LOOK_TENANT_INFO)
        : hasPermission(AUTH_CODES.JOINT_LOOK_TENANT_INFO);
  };

  const urlTab = (searchParams.get('tab') || 'tenant') as 'tenant' | 'landlord' | 'enterprise' | 'templates';
  const checkoutContractIdParam = searchParams.get('checkoutContractId');
  const [tab, setTab] = useState<'tenant' | 'landlord' | 'enterprise' | 'templates'>(urlTab);
  useEffect(() => {
    setTab(urlTab);
  }, [urlTab]);

  const [statusFilter, setStatusFilter] = useState('');
  const [quickBucket, setQuickBucket] = useState<'' | 'WILL_EXPIRE' | 'EXPIRED' | 'RENEWED'>('');
  const [keyword, setKeyword] = useState('');
  const [storeFilter, setStoreFilter] = useState('');
  const [businessTypeFilter, setBusinessTypeFilter] = useState('');
  const [contractTypeFilter, setContractTypeFilter] = useState('');
  const [contractNatureFilter, setContractNatureFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [contractActionMenu, setContractActionMenu] = useState<{ contract: ContractRow; x: number; y: number } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [contractDetailTab, setContractDetailTab] = useState<'clauses' | 'stages' | 'cohabitants' | 'attachments'>('clauses');
  const [landlordModalState, setLandlordModalState] = useState<{
    open: boolean;
    mode: 'create' | 'edit' | 'perfect';
    housingId?: string;
  }>({ open: false, mode: 'create' });
  const [tenantModalState, setTenantModalState] = useState<{
    open: boolean;
    mode: 'create' | 'edit' | 'perfect';
    roomId?: string | null;
    contractId?: string | null;
  }>({ open: false, mode: 'create' });
  const [confirmTerminateTarget, setConfirmTerminateTarget] = useState<ContractRow | null>(null);
  const [terminatingContract, setTerminatingContract] = useState(false);
  const [confirmVoidEnterpriseId, setConfirmVoidEnterpriseId] = useState<string | null>(null);
  const [voidingEnterprise, setVoidingEnterprise] = useState(false);

  useEffect(() => {
    if (!contractActionMenu) return;
    const close = () => setContractActionMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contractActionMenu]);

  const [checkoutTarget, setCheckoutTarget] = useState<ContractRow | null>(null);
  const [checkoutDate, setCheckoutDate] = useState(new Date().toISOString().slice(0, 10));
  const [checkoutTypeCode, setCheckoutTypeCode] = useState('normal_expire');
  const [checkoutStep, setCheckoutStep] = useState<1 | 2>(1);
  const [checkoutBank, setCheckoutBank] = useState({ accountName: '', bankName: '中国工商银行', accountNo: '' });
  const [checkoutAdjustments, setCheckoutAdjustments] = useState<CheckoutAdjustmentInput[]>([]);
  const handledCheckoutIdRef = useRef<string | null>(null);

  const [exchangeTarget, setExchangeTarget] = useState<ContractRow | null>(null);
  const [exchangeForm, setExchangeForm] = useState({
    targetRoomId: '',
    exchangeDate: new Date().toISOString().slice(0, 10),
    mode: 'RE_SIGN' as 'RE_SIGN' | 'ORIGINAL_TERMS',
    newRentPrice: '2800.00',
    newDepositMoney: '2800.00',
    paymentMethodCode: 'monthly',
    serviceFee: '0.00',
  });

  const [renewTarget, setRenewTarget] = useState<ContractRow | null>(null);
  const [renewForm, setRenewForm] = useState({
    newContractEnd: '',
    newRentPrice: '',
    newDepositMoney: '',
    paymentMethodCode: 'monthly',
    freeRentDays: 0,
  });

  const [extendTarget, setExtendTarget] = useState<ContractRow | null>(null);
  const [extendForm, setExtendForm] = useState({
    newContractEnd: '',
    extendRentPrice: '',
    remark: '到期后延长租期',
  });

  const [paperSignTarget, setPaperSignTarget] = useState<ContractRow | null>(null);
  const [paperFileUrlsText, setPaperFileUrlsText] = useState('https://oss.example.com/contracts/signed-paper-001.pdf');

  const [enterpriseCreateOpen, setEnterpriseCreateOpen] = useState(false);
  const [enterpriseForm, setEnterpriseForm] = useState({
    enterpriseName: '',
    bundleCount: 5,
    rentPricePerPeriod: '12000.00',
    depositMoney: '12000.00',
    contractStart: new Date().toISOString().slice(0, 10),
    contractEnd: addOneYear(new Date().toISOString().slice(0, 10)),
    contactName: '',
    contactPhone: '13800008888',
  });

  const [templateCreateOpen, setTemplateCreateOpen] = useState(false);
  const [templateForm, setTemplateForm] = useState({
    templateName: '',
    businessType: 'CENTRALIZED' as 'CENTRALIZED' | 'WHOLE' | 'JOINT',
    rentType: 'TENANT_RECEIVABLE' as 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE',
    contractType: 'STANDARD_ELECTRONIC' as 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE' | 'ENTRUST_MANAGED',
  });

  const [modalError, setModalError] = useState<string | null>(null);

  const { data: orgTree } = useQuery({
    queryKey: ['org-tree', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<OrgTreeNode[]>('/api/v1/org/tree')).data,
  });
  const stores = useMemo(() => flattenOrgTree(orgTree ?? []).stores, [orgTree]);

  const rentType = tab === 'landlord' ? 'LANDLORD_PAYABLE' : 'TENANT_RECEIVABLE';
  const contractSearchParams = new URLSearchParams({ rentType });
  if (statusFilter) contractSearchParams.set('contractStatus', statusFilter);
  if (storeFilter) contractSearchParams.set('storeId', storeFilter);
  if (businessTypeFilter) contractSearchParams.set('businessType', businessTypeFilter);
  if (contractTypeFilter) contractSearchParams.set('contractType', contractTypeFilter);
  if (contractNatureFilter) contractSearchParams.set('contractNature', contractNatureFilter);
  if (startDate) contractSearchParams.set('startDate', startDate);
  if (endDate) contractSearchParams.set('endDate', endDate);
  if (keyword.trim()) contractSearchParams.set('keyword', keyword.trim());
  const contractQueryString = contractSearchParams.toString();

  const { data: contracts, isLoading } = useQuery({
    queryKey: [
      'contracts',
      profile?.companyId,
      rentType,
      statusFilter,
      storeFilter,
      businessTypeFilter,
      contractTypeFilter,
      contractNatureFilter,
      startDate,
      endDate,
      keyword.trim(),
    ],
    enabled: Boolean(profile && (tab === 'tenant' || tab === 'landlord')),
    queryFn: async () =>
      (await apiRequest<ContractRow[]>(`/api/v1/contracts?${contractQueryString}&pageSize=100`)).data,
  });

  const resetContractFilters = () => {
    setStatusFilter('');
    setQuickBucket('');
    setKeyword('');
    setStoreFilter('');
    setBusinessTypeFilter('');
    setContractTypeFilter('');
    setContractNatureFilter('');
    setStartDate('');
    setEndDate('');
    setPage(1);
  };

  const filteredContracts = useMemo(() => {
    const list = contracts || [];
    if (!quickBucket) return list;
    const nowMs = Date.now();
    const in30DaysMs = nowMs + 30 * 86_400_000;
    return list.filter((c) => {
      if (quickBucket === 'RENEWED') return Boolean(c.isRenewed);
      const endMs = new Date(c.contractEnd).getTime();
      if (quickBucket === 'WILL_EXPIRE') return c.contractStatus === 'ACTIVE' && endMs >= nowMs && endMs <= in30DaysMs;
      if (quickBucket === 'EXPIRED') return c.contractStatus === 'ACTIVE' && endMs < nowMs;
      return true;
    });
  }, [contracts, quickBucket]);

  const pagedContracts = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredContracts.slice(start, start + pageSize);
  }, [filteredContracts, page, pageSize]);

  const contractTotals = useMemo(() => {
    let rentSum = 0;
    let depositSum = 0;
    for (const c of filteredContracts) {
      rentSum += Number(c.rentPrice || 0);
      depositSum += Number(c.depositMoney || 0);
    }
    return { rentSum, depositSum };
  }, [filteredContracts]);

  const handleExportContractsExcel = async () => {
    setErrorMsg(null);
    const today = new Date().toISOString().slice(0, 10);
    try {
      const fallback = tab === 'landlord' ? `房东合同_${today}.xlsx` : `租客合同_${today}.xlsx`;
      const fname = await apiDownloadFile(`/api/v1/contracts/export?${contractQueryString}`, fallback);
      setStatusNotice(`已导出与全房通对齐的合同 Excel：${fname}`);
    } catch (err) {
      setErrorMsg((err as Error).message || '导出合同 Excel 失败');
    }
  };

  useEffect(() => {
    if (!profile || !checkoutContractIdParam || handledCheckoutIdRef.current === checkoutContractIdParam) return;
    const found = contracts?.find((c) => c.id === checkoutContractIdParam);
    if (found) {
      handledCheckoutIdRef.current = checkoutContractIdParam;
      setCheckoutStep(1);
      setCheckoutAdjustments([]);
      setCheckoutTarget(found);
      return;
    }
    handledCheckoutIdRef.current = checkoutContractIdParam;
    void apiRequest<ContractDetail>(`/api/v1/contracts/${checkoutContractIdParam}`)
      .then((res) => {
        setCheckoutStep(1);
        setCheckoutAdjustments([]);
        setCheckoutTarget(res.data);
      })
      .catch(() => undefined);
  }, [profile, checkoutContractIdParam, contracts]);

  const { data: counts } = useQuery({
    queryKey: ['contract-counts', profile?.companyId, rentType],
    enabled: Boolean(profile && (tab === 'tenant' || tab === 'landlord')),
    queryFn: async () =>
      (
        await apiRequest<{
          allCount: number;
          toBeSignCount: number;
          signedCount: number;
          activeCount?: number;
          checkingOutCount?: number;
          settledCount?: number;
          willExpireCount: number;
          expiredCount: number;
          renewedCount: number;
        }>(`/api/v1/contracts/summary-counts?rentType=${rentType}`)
      ).data,
  });

  const { data: contractDetail } = useQuery({
    queryKey: ['contract-detail', detailId],
    enabled: Boolean(detailId),
    queryFn: async () => (await apiRequest<ContractDetail>(`/api/v1/contracts/${detailId}`)).data,
  });

  const { data: enterpriseList } = useQuery({
    queryKey: ['enterprise-contracts', profile?.companyId],
    enabled: Boolean(profile && tab === 'enterprise' && hasPermission(AUTH_CODES.CONTRACT_ENTERPRISE_MANAGE)),
    queryFn: async () =>
      (
        await apiRequest<
          {
            id: string;
            contractNo: string;
            enterpriseName: string;
            bundleCount: number;
            rentPricePerPeriod: string;
            depositMoney: string;
            customerState: string;
            contractStart: string;
            contractEnd: string;
            contactName: string;
          }[]
        >('/api/v1/enterprise-contracts')
      ).data,
  });

  const { data: templatesList } = useQuery({
    queryKey: ['contract-templates', profile?.companyId],
    enabled: Boolean(profile && tab === 'templates'),
    queryFn: async () =>
      (
        await apiRequest<{ id: string; templateName: string; businessType: string; rentType: string; isActive: boolean }[]>(
          '/api/v1/contract-templates',
        )
      ).data,
  });

  const { data: vacantRooms } = useQuery({
    queryKey: ['vacant-rooms-for-contract', profile?.companyId],
    enabled: Boolean(profile && exchangeTarget),
    queryFn: async () =>
      (
        await apiRequest<
          { id: string; housingId: string; businessType: string; houseCode: string; roomNumber: string; pricingAmount: string }[]
        >('/api/v1/rooms?leaseState=VACANT&pageSize=50')
      ).data,
  });

  const { data: preview } = useQuery({
    queryKey: ['checkout-preview', checkoutTarget?.id, checkoutDate],
    enabled: Boolean(checkoutTarget),
    queryFn: async () =>
      (
        await apiRequest<CheckoutPreview>(
          `/api/v1/contracts/${checkoutTarget!.id}/checkout-preview?actualCheckoutDate=${checkoutDate}`,
        )
      ).data,
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['contracts'] });
    await queryClient.invalidateQueries({ queryKey: ['contract-counts'] });
    await queryClient.invalidateQueries({ queryKey: ['contract-detail'] });
    await queryClient.invalidateQueries({ queryKey: ['rooms'] });
    await queryClient.invalidateQueries({ queryKey: ['enterprise-contracts'] });
    await queryClient.invalidateQueries({ queryKey: ['contract-templates'] });
    await queryClient.invalidateQueries({ queryKey: ['approvals'] });
  };

  const switchTab = (next: typeof tab) => {
    setTab(next);
    setStatusFilter('');
    setQuickBucket('');
    setPage(1);
    setContractActionMenu(null);
    router.replace(`/contracts?tab=${next}`);
  };

  const handleSign = async (c: ContractRow, signMode: 'ELECTRONIC_CA' | 'PAPER_UPLOAD' = 'ELECTRONIC_CA', paperFileUrls: string[] = []) => {
    setErrorMsg(null);
    setModalError(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/contracts/${c.id}/sign`, {
        method: 'POST',
        withIdempotency: true,
        body: { signMode, paperFileUrls },
      });
      setPaperSignTarget(null);
      setStatusNotice(signMode === 'PAPER_UPLOAD' ? `合同 ${c.contractNo} 已完成纸质归档签约` : `合同 ${c.contractNo} 已触发电子签章生效`);
      await refresh();
    } catch (err) {
      if (signMode === 'PAPER_UPLOAD') {
        setModalError((err as Error).message);
      } else {
        setErrorMsg((err as Error).message);
      }
    }
  };

  const openRenewModal = (c: ContractRow) => {
    setModalError(null);
    setRenewForm({
      newContractEnd: addOneYear(c.contractEnd),
      newRentPrice: c.rentPrice ?? '0.00',
      newDepositMoney: c.depositMoney ?? '0.00',
      paymentMethodCode: 'monthly',
      freeRentDays: 0,
    });
    setRenewTarget(c);
  };

  const handleConfirmRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewTarget) return;
    setErrorMsg(null);
    setModalError(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/contracts/${renewTarget.id}/renew`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          newContractEnd: renewForm.newContractEnd,
          newRentPrice: normalizeMoneyInput(renewForm.newRentPrice),
          newDepositMoney: normalizeMoneyInput(renewForm.newDepositMoney),
          paymentMethodCode: renewForm.paymentMethodCode,
          freeRentDays: Number(renewForm.freeRentDays || 0),
          version: renewTarget.version,
        },
      });
      setStatusNotice(`合同 ${renewTarget.contractNo} 已续约生成新期次账单`);
      setRenewTarget(null);
      setDetailId(null);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const openExtendModal = (c: ContractRow) => {
    setModalError(null);
    setExtendForm({
      newContractEnd: addOneYear(c.contractEnd),
      extendRentPrice: c.rentPrice ?? '0.00',
      remark: '到期后延长租期',
    });
    setExtendTarget(c);
  };

  const handleConfirmExtend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extendTarget) return;
    setModalError(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/contracts/${extendTarget.id}/extend`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          newContractEnd: extendForm.newContractEnd,
          extendRentPrice: normalizeMoneyInput(extendForm.extendRentPrice),
          remark: extendForm.remark || undefined,
          version: extendTarget.version,
        },
      });
      setStatusNotice(`合同 ${extendTarget.contractNo} 已办理延期至 ${extendForm.newContractEnd}`);
      setExtendTarget(null);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleToggleFreeze = async (c: ContractRow) => {
    setErrorMsg(null);
    setStatusNotice(null);
    try {
      const res = await apiRequest<ContractDetail>(`/api/v1/contracts/${c.id}/toggle-freeze`, {
        method: 'POST',
      });
      setStatusNotice(res.data.isFrozen ? `合同 ${c.contractNo} 已冻结（关联房间同步锁定）` : `合同 ${c.contractNo} 已解冻恢复`);
      await refresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleTerminate = async (c: ContractRow) => {
    setErrorMsg(null);
    setStatusNotice(null);
    setTerminatingContract(true);
    try {
      await apiRequest(`/api/v1/contracts/${c.id}/terminate`, {
        method: 'POST',
      });
      setStatusNotice(`合同 ${c.contractNo} 已作废终止，未收/付挂起账单已自动作废并释放房源`);
      setConfirmTerminateTarget(null);
      setDetailId(null);
      await refresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setTerminatingContract(false);
    }
  };

  const handleConfirmExchange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exchangeTarget || !exchangeForm.targetRoomId) return;
    setModalError(null);
    setErrorMsg(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/contracts/${exchangeTarget.id}/exchange`, {
        method: 'POST',
        body: {
          targetRoomId: exchangeForm.targetRoomId,
          exchangeDate: exchangeForm.exchangeDate,
          mode: exchangeForm.mode,
          newRentPrice: normalizeMoneyInput(exchangeForm.mode === 'ORIGINAL_TERMS' ? (exchangeTarget.rentPrice ?? '0.00') : exchangeForm.newRentPrice),
          newDepositMoney: normalizeMoneyInput(exchangeForm.mode === 'ORIGINAL_TERMS' ? (exchangeTarget.depositMoney ?? '0.00') : exchangeForm.newDepositMoney),
          paymentMethodCode: exchangeForm.paymentMethodCode,
          serviceFee: normalizeMoneyInput(exchangeForm.serviceFee || '0.00'),
          version: exchangeTarget.version,
        },
      });
      setStatusNotice(
        exchangeForm.mode === 'ORIGINAL_TERMS'
          ? `合同 ${exchangeTarget.contractNo} 已按原条件完成换房并迁移门锁权限`
          : `合同 ${exchangeTarget.contractNo} 已完成重签换房清算`,
      );
      setExchangeTarget(null);
      setDetailId(null);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmCheckout = async () => {
    if (!checkoutTarget) return;
    setModalError(null);
    setErrorMsg(null);
    setStatusNotice(null);
    try {
      const res = await apiRequest<ContractDetail>(`/api/v1/contracts/${checkoutTarget.id}/checkout`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          actualCheckoutDate: checkoutDate,
          checkoutTypeCode,
          refundAccountName: checkoutBank.accountName || checkoutTarget.counterpartyNameSnapshot,
          refundBankName: checkoutBank.bankName || null,
          refundAccountNo: checkoutBank.accountNo || null,
          adjustments: checkoutAdjustments
            .filter((a) => a.label.trim() && Number(a.amount) > 0)
            .map((a) => ({
              label: a.label.trim(),
              direction: a.direction,
              amount: normalizeMoneyInput(a.amount),
            })),
          version: checkoutTarget.version,
        },
      });
      setStatusNotice(
        res.data.contractStatus === 'CHECKING_OUT'
          ? `合同 ${checkoutTarget.contractNo} 已提交退房审批单，请在「审批中心」通过后自动平账释放房源`
          : `合同 ${checkoutTarget.contractNo} 已完成退房平账并自动冻结旧门锁密码、置房源为待保洁`,
      );
      setCheckoutTarget(null);
      setCheckoutStep(1);
      setCheckoutAdjustments([]);
      setDetailId(null);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleCreateEnterprise = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    try {
      await apiRequest('/api/v1/enterprise-contracts', {
        method: 'POST',
        body: {
          ...enterpriseForm,
          rentPricePerPeriod: normalizeMoneyInput(enterpriseForm.rentPricePerPeriod),
          depositMoney: normalizeMoneyInput(enterpriseForm.depositMoney),
          bundleCount: Number(enterpriseForm.bundleCount),
        },
      });
      setEnterpriseCreateOpen(false);
      setStatusNotice(`已录入企业包租合同：${enterpriseForm.enterpriseName}`);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleUpdateEnterpriseStatus = async (id: string, customerState: 'IN_CONTRACT' | 'CHECKED_OUT' | 'VOIDED') => {
    setErrorMsg(null);
    if (customerState === 'VOIDED') setVoidingEnterprise(true);
    try {
      await apiRequest(`/api/v1/enterprise-contracts/${id}/status`, {
        method: 'PATCH',
        body: { customerState },
      });
      setConfirmVoidEnterpriseId(null);
      setStatusNotice(`已更新企业合同状态为 ${ENTERPRISE_STATE_LABELS[customerState] || customerState}`);
      await refresh();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setVoidingEnterprise(false);
    }
  };

  const handleCreateTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    try {
      await apiRequest('/api/v1/contract-templates', {
        method: 'POST',
        body: templateForm,
      });
      setTemplateCreateOpen(false);
      setStatusNotice(`已新建合同模板：${templateForm.templateName}`);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const adjDeductTotal = checkoutAdjustments
    .filter((a) => a.direction === 'DEDUCT' && Number(a.amount) > 0)
    .reduce((acc, a) => acc + Number(a.amount), 0);
  const adjRefundTotal = checkoutAdjustments
    .filter((a) => a.direction === 'REFUND' && Number(a.amount) > 0)
    .reduce((acc, a) => acc + Number(a.amount), 0);
  const computedCheckoutNet = preview
    ? (Number(preview.netRefundOrCollect) - adjDeductTotal + adjRefundTotal).toFixed(2)
    : '0.00';

  return (
    <AppShell>
      <div className="space-y-3">
        <h1 className="sr-only">合同中心</h1>

        <div className="mw-saas-sheet flex flex-col">
          {/* QFT Underline Module Tabs & Right Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-4">
            <div className="flex items-center gap-6">
              {[
                { id: 'tenant', label: '租客合同' },
                { id: 'landlord', label: '房东合同' },
                { id: 'enterprise', label: '企业合同' },
                { id: 'templates', label: '电子合同模板' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => switchTab(t.id as typeof tab)}
                  className={`relative whitespace-nowrap py-2.5 text-[13.5px] transition ${
                    tab === t.id
                      ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                      : 'text-[#526077] hover:text-[#191b2e]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 py-1.5">
              {(tab === 'tenant' || tab === 'landlord') && (
                <button
                  type="button"
                  onClick={() => void handleExportContractsExcel()}
                  className="mw-btn-secondary inline-flex h-[32px] items-center gap-1.5 px-2.5 text-[12px]"
                >
                  <Download className="h-3.5 w-3.5 text-[#245ce5]" />
                  导出 Excel
                </button>
              )}
              {(tab === 'tenant' || tab === 'landlord') && hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE) && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    if (tab === 'landlord') {
                      setLandlordModalState({ open: true, mode: 'create' });
                    } else {
                      setTenantModalState({ open: true, mode: 'create' });
                    }
                  }}
                  className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {tab === 'landlord' ? '登记房东' : '登记租客'}
                </button>
              )}
              {tab === 'enterprise' && hasPermission(AUTH_CODES.CONTRACT_ENTERPRISE_MANAGE) && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setEnterpriseCreateOpen(true);
                  }}
                  className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
                >
                  <Plus className="h-3.5 w-3.5" />
                  包租配租
                </button>
              )}
              {tab === 'templates' && hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE) && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setTemplateCreateOpen(true);
                  }}
                  className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建模板
                </button>
              )}
            </div>
          </div>

          {/* QFT 2-Row Filter Bar + Status Pills */}
          {(tab === 'tenant' || tab === 'landlord') && (
            <div className="space-y-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">店面：</span>
                  <MwSelect
                    aria-label="店面筛选"
                    size="xs"
                    value={storeFilter}
                    onChange={(e) => {
                      setStoreFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[116px]"
                  >
                    <option value="">全部店面</option>
                    {(stores || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.storeName}
                      </option>
                    ))}
                  </MwSelect>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">业务类型：</span>
                  <MwSelect
                    aria-label="业务类型筛选"
                    size="xs"
                    value={businessTypeFilter}
                    onChange={(e) => {
                      setBusinessTypeFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[100px]"
                  >
                    <option value="">全部</option>
                    <option value="CENTRALIZED">集中式</option>
                    <option value="WHOLE">整租</option>
                    <option value="JOINT">合租</option>
                  </MwSelect>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">合同类型：</span>
                  <MwSelect
                    aria-label="合同类型筛选"
                    size="xs"
                    value={contractTypeFilter}
                    onChange={(e) => {
                      setContractTypeFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[100px]"
                  >
                    <option value="">全部</option>
                    <option value="STANDARD_ELECTRONIC">电子合同</option>
                    <option value="PAPER_ARCHIVE">纸质合同</option>
                    <option value="ENTRUST_MANAGED">托管代办</option>
                  </MwSelect>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">合同性质：</span>
                  <MwSelect
                    aria-label="合同性质筛选"
                    size="xs"
                    value={contractNatureFilter}
                    onChange={(e) => {
                      setContractNatureFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[100px]"
                  >
                    <option value="">全部</option>
                    <option value="NEW_SIGN">新签合同</option>
                    <option value="RENEWAL">续签合同</option>
                    <option value="SUBLEASE">转租合同</option>
                    <option value="ROOM_EXCHANGE">换房合同</option>
                  </MwSelect>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">合同期限：</span>
                  <input
                    type="date"
                    aria-label="开始日期"
                    value={startDate}
                    onChange={(e) => {
                      setStartDate(e.target.value);
                      setPage(1);
                    }}
                    className="h-[28px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] focus:border-[#245ce5] focus:outline-none"
                  />
                  <span className="text-[#8b8fa3]">~</span>
                  <input
                    type="date"
                    aria-label="结束日期"
                    value={endDate}
                    onChange={(e) => {
                      setEndDate(e.target.value);
                      setPage(1);
                    }}
                    className="h-[28px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] focus:border-[#245ce5] focus:outline-none"
                  />
                </div>

                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
                  <input
                    value={keyword}
                    onChange={(e) => {
                      setKeyword(e.target.value);
                      setPage(1);
                    }}
                    placeholder="合同编号 / 房源编号 / 物业地址 / 签约人"
                    className="h-[28px] w-60 rounded-[6px] border border-[#dce4ec] bg-white pl-8 pr-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                  />
                </div>

                <button
                  type="button"
                  onClick={resetContractFilters}
                  className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
                >
                  <RotateCcw className="h-3 w-3" />
                  重置
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                {[
                  { kind: 'status' as const, key: '', label: `全部 (${counts?.allCount ?? 0})` },
                  { kind: 'status' as const, key: 'TO_BE_SIGNED', label: `待签署 (${counts?.toBeSignCount ?? 0})` },
                  { kind: 'status' as const, key: 'ACTIVE', label: `履约中 (${counts?.activeCount ?? 0})` },
                  { kind: 'bucket' as const, key: 'WILL_EXPIRE' as const, label: `将到期 (${counts?.willExpireCount ?? 0})` },
                  { kind: 'bucket' as const, key: 'EXPIRED' as const, label: `已到期 (${counts?.expiredCount ?? 0})` },
                  { kind: 'bucket' as const, key: 'RENEWED' as const, label: `已续约 (${counts?.renewedCount ?? 0})` },
                  { kind: 'status' as const, key: 'PENDING_BEFORE_AUDIT', label: '待签前审' },
                  { kind: 'status' as const, key: 'PENDING_AFTER_AUDIT', label: '待签后复核' },
                  { kind: 'status' as const, key: 'CHECKING_OUT', label: `退房待批 (${counts?.checkingOutCount ?? 0})` },
                  { kind: 'status' as const, key: 'SETTLED_CLOSED', label: `已归档 (${counts?.settledCount ?? 0})` },
                ].map((pill) => {
                  const active =
                    pill.kind === 'status'
                      ? statusFilter === pill.key && !quickBucket
                      : quickBucket === pill.key;
                  return (
                    <button
                      key={`${pill.kind}-${pill.key || 'ALL'}`}
                      type="button"
                      onClick={() => {
                        if (pill.kind === 'status') {
                          setStatusFilter(pill.key);
                          setQuickBucket('');
                        } else {
                          setStatusFilter('');
                          setQuickBucket(pill.key);
                        }
                        setPage(1);
                      }}
                      className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 transition ${
                        active
                          ? 'border-[#245ce5]/45 bg-[#e4eeff] font-semibold text-[#185bb1]'
                          : 'border-[#dce4ec] bg-white text-[#526077] hover:border-[#c7d3e3]'
                      }`}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {statusNotice && (
            <div className="mw-toast-enter mx-4 mt-2.5 flex items-center justify-between rounded-[12px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
              <span>{statusNotice}</span>
              <button type="button" onClick={() => setStatusNotice(null)} className="text-[#216c54]/70 hover:text-[#216c54]">
                关闭
              </button>
            </div>
          )}

          {errorMsg && (
            <div className="mw-toast-enter mx-4 mt-2.5 rounded-[12px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
              {errorMsg}
            </div>
          )}

          {/* TENANT / LANDLORD CONTRACT TABLE */}
          {(tab === 'tenant' || tab === 'landlord') && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-330px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    {tab === 'tenant' ? (
                      <tr>
                        <th>合同状态</th>
                        <th>签字状态</th>
                        <th>店面</th>
                        <th>业务类型</th>
                        <th>房源编号</th>
                        <th>物业地址</th>
                        <th>房号</th>
                        <th>租客姓名 / 电话</th>
                        <th>主体性质</th>
                        <th>合同起止</th>
                        <th>月租金</th>
                        <th>押金</th>
                        <th>合同类型</th>
                        <th>合同性质</th>
                        <th>业务员 / 协助人 / 管家</th>
                        <th>申报状态</th>
                        <th className="mw-qft-sticky-right">操作</th>
                      </tr>
                    ) : (
                      <tr>
                        <th>合同状态</th>
                        <th>签字状态</th>
                        <th>店面</th>
                        <th>业务类型</th>
                        <th>房源编号</th>
                        <th>物业地址</th>
                        <th>房东姓名 / 电话</th>
                        <th>主体性质</th>
                        <th>合同起止</th>
                        <th>月租金</th>
                        <th>押金</th>
                        <th>合同类型</th>
                        <th>合同性质</th>
                        <th>业务员 / 协助人 / 管家</th>
                        <th className="mw-qft-sticky-right">操作</th>
                      </tr>
                    )}
                  </thead>
                  <tbody>
                    {isLoading ? (
                      <tr>
                        <td colSpan={tab === 'tenant' ? 17 : 15} className="px-4 py-10 text-center text-[#8b8fa3]">
                          正在加载合同列表...
                        </td>
                      </tr>
                    ) : pagedContracts.length === 0 ? (
                      <tr>
                        <td colSpan={tab === 'tenant' ? 17 : 15} className="px-4 py-12 text-center text-[#8b8fa3]">
                          暂无匹配的{tab === 'landlord' ? '房东' : '租客'}合同记录
                        </td>
                      </tr>
                    ) : (
                      pagedContracts.map((c) => {
                        const statusBadge = CONTRACT_STATUS_BADGES[c.contractStatus] || {
                          label: c.contractStatus,
                          className: 'inline-flex whitespace-nowrap rounded-full border border-[#dce4ec] bg-[#f3f6fa] px-2.5 py-0.5 text-[11px] text-[#4f5368]',
                        };
                        const signLabel = SIGN_STATUS_LABELS[c.signStatus] || c.signStatus;
                        return (
                          <tr key={c.id} className="hover:bg-[#f8fbff]">
                            <td className="whitespace-nowrap px-3 py-2">
                              <div className="flex items-center gap-1">
                                <span className={statusBadge.className}>{statusBadge.label}</span>
                                {c.isFrozen && (
                                  <span className="rounded bg-[#fff6f5] px-1.5 py-0.5 text-[10px] font-medium text-[#a43e42]">冻结</span>
                                )}
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${
                                  c.signStatus === 'SIGNED'
                                    ? 'border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]'
                                    : c.signStatus === 'PENDING_SIGN'
                                      ? 'border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]'
                                      : 'border-[#dce4ec] bg-[#f3f6fa] text-[#526077]'
                                }`}
                              >
                                {signLabel}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{c.storeName || '—'}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {BUSINESS_TYPE_LABELS[c.businessType] || c.businessType}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">
                              <button
                                type="button"
                                onClick={() => setDetailId(c.id)}
                                className="font-semibold text-[#245ce5] hover:underline"
                                title={`合同编号 ${c.contractNo}`}
                              >
                                {c.houseCodeSnapshot || c.contractNo}
                              </button>
                            </td>
                            <td className="max-w-[180px] truncate px-3 py-2 text-[#191b2e]" title={c.propertyAddressSnapshot}>
                              {c.propertyAddressSnapshot}
                            </td>
                            {tab === 'tenant' && (
                              <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">
                                {c.roomNumberSnapshot || '整套'}
                              </td>
                            )}
                            <td className="whitespace-nowrap px-3 py-2">
                              <div className="font-medium text-[#191b2e]">{c.counterpartyNameSnapshot}</div>
                              <div className="font-mono text-[11px] text-[#8b8fa3]">{c.counterpartyPhoneMasked}</div>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {c.tenantNature ? COUNTERPARTY_NATURE_LABELS[c.tenantNature as 'PERSONAL' | 'ENTERPRISE'] || c.tenantNature : '个人'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[11.5px] text-[#4f5368] tabular-nums">
                              {c.contractStart} ~ {c.contractEnd}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e] tabular-nums">
                              {c.rentPrice != null ? (
                                `¥${c.rentPrice}`
                              ) : (
                                <span className="text-[11px] font-normal text-[#8b8fa3]">无权查看</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368] tabular-nums">
                              {c.depositMoney != null ? (
                                `¥${c.depositMoney}`
                              ) : (
                                <span className="text-[11px] text-[#8b8fa3]">无权查看</span>
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {c.contractType ? CONTRACT_TYPE_LABELS[c.contractType] || c.contractType : '电子合同'}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                              {c.contractNature ? CONTRACT_NATURE_LABELS[c.contractNature] || c.contractNature : '新签合同'}
                            </td>
                            {tab === 'tenant' ? (
                              <>
                                <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                  <div>{c.salesmanName || '—'}</div>
                                  <div className="text-[11px] text-[#8b8fa3]">
                                    协：{c.helperName || '—'} · 管：{c.housekeeperName || c.butlerName || '—'}
                                  </div>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                  {c.declaredStatus ? DECLARED_STATUS_LABELS[c.declaredStatus] || c.declaredStatus : '未申报'}
                                </td>
                              </>
                            ) : (
                              <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                <div>{c.salesmanName || '—'}</div>
                                <div className="text-[11px] text-[#8b8fa3]">
                                  协：{c.helperName || '—'} · 管：{c.housekeeperName || c.butlerName || '—'}
                                </div>
                              </td>
                            )}
                            <td className="mw-qft-sticky-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setContractDetailTab('clauses');
                                    setDetailId(c.id);
                                  }}
                                  className="mw-qft-btn-view"
                                >
                                  查看
                                </button>
                                {c.contractStatus === 'TO_BE_SIGNED' && hasPermission(AUTH_CODES.CONTRACT_TREATY_SIGN) && (
                                  <button
                                    type="button"
                                    onClick={() => void handleSign(c, 'ELECTRONIC_CA')}
                                    className="mw-qft-btn-more inline-flex items-center gap-0.5"
                                  >
                                    <FileSignature className="h-3 w-3" />
                                    签字
                                  </button>
                                )}
                                {c.contractStatus === 'ACTIVE' && hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE) && (
                                  <button
                                    type="button"
                                    onClick={() => openRenewModal(c)}
                                    className="mw-qft-btn-view inline-flex items-center gap-0.5"
                                  >
                                    <RefreshCw className="h-3 w-3" />
                                    续约
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    setContractActionMenu({
                                      contract: c,
                                      x: Math.min(rect.right - 136, window.innerWidth - 150),
                                      y: Math.min(rect.bottom + 6, window.innerHeight - 210),
                                    });
                                  }}
                                  className="mw-qft-btn-more"
                                >
                                  更多
                                  <ChevronDown className="h-3 w-3" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              <QftPagination
                page={page}
                pageSize={pageSize}
                total={filteredContracts.length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
                leftSummary={
                  <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#526077] tabular-nums">
                    <span>
                      共 <strong className="font-semibold text-[#191b2e]">{filteredContracts.length}</strong> 份合同
                    </span>
                    <span className="font-mono">
                      月租合计：<strong className="text-[#191b2e]">¥{contractTotals.rentSum.toFixed(2)}</strong>
                    </span>
                    <span className="font-mono">
                      押金合计：<strong className="text-[#191b2e]">¥{contractTotals.depositSum.toFixed(2)}</strong>
                    </span>
                  </div>
                }
              />
            </div>
          )}

          {/* ENTERPRISE TAB */}
          {tab === 'enterprise' && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-280px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>合同编号</th>
                      <th>企业名称</th>
                      <th>包租间数</th>
                      <th>每期租金</th>
                      <th>押金</th>
                      <th>合同起止</th>
                      <th>联系人</th>
                      <th>状态</th>
                      <th className="mw-qft-sticky-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!enterpriseList || enterpriseList.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                          暂未录入企业包租合同（支持按企业批量锁定房源套数与月度统一结算）
                        </td>
                      </tr>
                    ) : (
                      enterpriseList.slice((page - 1) * pageSize, page * pageSize).map((e) => (
                        <tr key={e.id} className="hover:bg-[#f8fbff]">
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono font-semibold text-[#245ce5]">{e.contractNo}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-medium text-[#191b2e]">{e.enterpriseName}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#4f5368] tabular-nums">{e.bundleCount} 间</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono font-semibold text-[#191b2e] tabular-nums">
                            ¥{e.rentPricePerPeriod}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#4f5368] tabular-nums">¥{e.depositMoney}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#4f5368]">
                            {e.contractStart} ~ {e.contractEnd}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-[#4f5368]">{e.contactName}</td>
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[11px] ${
                                e.customerState === 'IN_CONTRACT'
                                  ? 'border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]'
                                  : 'border-[#dce4ec] bg-[#f3f6fa] text-[#4f5368]'
                              }`}
                            >
                              {ENTERPRISE_STATE_LABELS[e.customerState] || e.customerState}
                            </span>
                          </td>
                          <td className="mw-qft-sticky-right">
                            {e.customerState === 'IN_CONTRACT' ? (
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleUpdateEnterpriseStatus(e.id, 'CHECKED_OUT')}
                                  className="mw-qft-btn-view"
                                >
                                  办理退租
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmVoidEnterpriseId(e.id)}
                                  className="rounded-[4px] border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11.5px] font-medium text-[#a43e42] hover:bg-[#fee2e2]"
                                >
                                  作废
                                </button>
                              </div>
                            ) : (
                              <span className="text-[#8b8fa3]">—</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <QftPagination
                page={page}
                pageSize={pageSize}
                total={(enterpriseList || []).length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}

          {/* TEMPLATES TAB */}
          {tab === 'templates' && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-280px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>模板名称</th>
                      <th>业务类型</th>
                      <th>收付方向</th>
                      <th>启用状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!templatesList || templatesList.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                          暂无自定义合同模板，签章时默认采用平台标准电子契约模板
                        </td>
                      </tr>
                    ) : (
                      templatesList.slice((page - 1) * pageSize, page * pageSize).map((t) => (
                        <tr key={t.id} className="hover:bg-[#f8fbff]">
                          <td className="whitespace-nowrap px-4 py-2.5 font-medium text-[#191b2e]">{t.templateName}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-[#4f5368]">
                            {BUSINESS_TYPE_LABELS[t.businessType] || t.businessType}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-[#4f5368]">
                            {t.rentType === 'LANDLORD_PAYABLE' ? '房东托管' : '租客收款'}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <span
                              className={`rounded-full border px-2.5 py-0.5 text-[11px] ${
                                t.isActive
                                  ? 'border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]'
                                  : 'border-[#dce4ec] bg-[#f3f6fa] text-[#647189]'
                              }`}
                            >
                              {t.isActive ? '启用中' : '停用'}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <QftPagination
                page={page}
                pageSize={pageSize}
                total={(templatesList || []).length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}
        </div>

        {/* Fixed Contract Row More Actions Popover */}
        {contractActionMenu && (
          <div
            style={{ top: contractActionMenu.y, left: contractActionMenu.x }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 w-36 rounded-[10px] border border-[#dce4ec] bg-white p-1.5 text-[12px] shadow-xl"
          >
            {(contractActionMenu.contract.rentType === 'LANDLORD_PAYABLE'
              ? hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE)
              : canEditTenantForBiz(contractActionMenu.contract.businessType)) && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const c = contractActionMenu.contract;
                    setContractActionMenu(null);
                    if (c.rentType === 'LANDLORD_PAYABLE') {
                      if (c.housingId) {
                        setLandlordModalState({ open: true, mode: 'edit', housingId: c.housingId });
                      } else {
                        setContractDetailTab('clauses');
                        setDetailId(c.id);
                      }
                    } else {
                      setTenantModalState({ open: true, mode: 'edit', roomId: c.roomId ?? null, contractId: c.id });
                    }
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#245ce5] hover:bg-[#e4eeff]/60"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  {contractActionMenu.contract.rentType === 'LANDLORD_PAYABLE' ? '修改房东' : '修改租客'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const c = contractActionMenu.contract;
                    setContractActionMenu(null);
                    if (c.rentType === 'LANDLORD_PAYABLE') {
                      if (c.housingId) {
                        setLandlordModalState({ open: true, mode: 'perfect', housingId: c.housingId });
                      } else {
                        setContractDetailTab('clauses');
                        setDetailId(c.id);
                      }
                    } else {
                      setTenantModalState({ open: true, mode: 'perfect', roomId: c.roomId ?? null, contractId: c.id });
                    }
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
                >
                  <Edit3 className="h-3.5 w-3.5 text-[#526077]" />
                  {contractActionMenu.contract.rentType === 'LANDLORD_PAYABLE' ? '完善房东' : '完善租客'}
                </button>
              </>
            )}
            {contractActionMenu.contract.contractStatus === 'TO_BE_SIGNED' &&
              hasPermission(AUTH_CODES.CONTRACT_TREATY_SIGN) && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setPaperSignTarget(contractActionMenu.contract);
                    setContractActionMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
                >
                  <FileUp className="h-3.5 w-3.5 text-[#245ce5]" />
                  纸质签约
                </button>
              )}
            {contractActionMenu.contract.contractStatus === 'ACTIVE' &&
              contractActionMenu.contract.rentType === 'TENANT_RECEIVABLE' &&
              hasPermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = contractActionMenu.contract;
                    setModalError(null);
                    setExchangeForm({
                      targetRoomId: vacantRooms?.[0]?.id || '',
                      exchangeDate: new Date().toISOString().slice(0, 10),
                      mode: 'RE_SIGN',
                      newRentPrice: target.rentPrice ?? '0.00',
                      newDepositMoney: target.depositMoney ?? '0.00',
                      paymentMethodCode: 'monthly',
                      serviceFee: '0.00',
                    });
                    setExchangeTarget(target);
                    setContractActionMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5 text-[#245ce5]" />
                  办理换房
                </button>
              )}
            {contractActionMenu.contract.contractStatus === 'ACTIVE' &&
              hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE) && (
                <button
                  type="button"
                  onClick={() => {
                    openExtendModal(contractActionMenu.contract);
                    setContractActionMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
                >
                  <CalendarPlus className="h-3.5 w-3.5 text-[#245ce5]" />
                  合同延期
                </button>
              )}
            {(contractActionMenu.contract.contractStatus === 'ACTIVE' ||
              contractActionMenu.contract.contractStatus === 'PENDING_AFTER_AUDIT') &&
              hasPermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT) && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setCheckoutStep(1);
                    setCheckoutAdjustments([]);
                    setCheckoutTypeCode('normal_expire');
                    setCheckoutTarget(contractActionMenu.contract);
                    setContractActionMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  退房结算
                </button>
              )}
            {hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE) && (
              <button
                type="button"
                onClick={() => {
                  void handleToggleFreeze(contractActionMenu.contract);
                  setContractActionMenu(null);
                }}
                className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
              >
                {contractActionMenu.contract.isFrozen ? (
                  <>
                    <Unlock className="h-3.5 w-3.5 text-[#216c54]" />
                    解冻合同
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5 text-[#9a5b10]" />
                    冻结合同
                  </>
                )}
              </button>
            )}
            {contractActionMenu.contract.contractStatus !== 'TERMINATED' &&
              contractActionMenu.contract.contractStatus !== 'SETTLED_CLOSED' &&
              hasPermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT) && (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmTerminateTarget(contractActionMenu.contract);
                    setContractActionMenu(null);
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
                >
                  <Ban className="h-3.5 w-3.5" />
                  作废合同
                </button>
              )}
          </div>
        )}

        {/* Centered QFT 4-Tab Contract Detail Modal */}
        <QftDetailModal
          open={Boolean(contractDetail)}
          title={`合同详情 · ${contractDetail?.contractNo || ''}`}
          subtitle={`${contractDetail?.propertyAddressSnapshot || ''}${contractDetail?.roomNumberSnapshot ? ` · ${contractDetail.roomNumberSnapshot}` : ''}`}
          badges={
            contractDetail
              ? (() => {
                  const sb = CONTRACT_STATUS_BADGES[contractDetail.contractStatus] || CONTRACT_STATUS_BADGES.DRAFT;
                  return [
                    { label: sb.label, className: sb.className },
                    {
                      label: SIGN_STATUS_LABELS[contractDetail.signStatus] || contractDetail.signStatus,
                      className: 'rounded-full border border-[#bfd6ff] bg-[#e4eeff] px-2.5 py-0.5 text-[11px] font-medium text-[#185bb1]',
                    },
                    ...(contractDetail.isFrozen
                      ? [{ label: '已冻结', className: 'rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11px] text-[#a43e42]' }]
                      : []),
                  ];
                })()
              : []
          }
          headerActions={
            contractDetail && (
              <>
                {(contractDetail.rentType === 'LANDLORD_PAYABLE'
                  ? hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE)
                  : canEditTenantForBiz(contractDetail.businessType)) && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        if (contractDetail.rentType === 'LANDLORD_PAYABLE' && contractDetail.housingId) {
                          setLandlordModalState({ open: true, mode: 'edit', housingId: contractDetail.housingId });
                        } else if (contractDetail.rentType === 'TENANT_RECEIVABLE') {
                          setTenantModalState({
                            open: true,
                            mode: 'edit',
                            roomId: contractDetail.roomId ?? null,
                            contractId: contractDetail.id,
                          });
                        }
                      }}
                      className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px]"
                    >
                      <Edit3 className="h-3.5 w-3.5 text-[#245ce5]" />
                      {contractDetail.rentType === 'LANDLORD_PAYABLE' ? '修改房东' : '修改租客'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (contractDetail.rentType === 'LANDLORD_PAYABLE' && contractDetail.housingId) {
                          setLandlordModalState({ open: true, mode: 'perfect', housingId: contractDetail.housingId });
                        } else if (contractDetail.rentType === 'TENANT_RECEIVABLE') {
                          setTenantModalState({
                            open: true,
                            mode: 'perfect',
                            roomId: contractDetail.roomId ?? null,
                            contractId: contractDetail.id,
                          });
                        }
                      }}
                      className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      {contractDetail.rentType === 'LANDLORD_PAYABLE' ? '完善房东' : '完善租客'}
                    </button>
                  </>
                )}
                {contractDetail.contractStatus === 'TO_BE_SIGNED' && hasPermission(AUTH_CODES.CONTRACT_TREATY_SIGN) && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleSign(contractDetail, 'ELECTRONIC_CA')}
                      className="mw-btn-primary inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium"
                    >
                      <FileSignature className="h-3.5 w-3.5" />
                      电子 CA 签约
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setPaperSignTarget(contractDetail);
                      }}
                      className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px]"
                    >
                      <FileUp className="h-3.5 w-3.5" />
                      纸质归档签约
                    </button>
                  </>
                )}
                {contractDetail.contractStatus === 'ACTIVE' && hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE) && (
                  <>
                    <button
                      type="button"
                      onClick={() => openRenewModal(contractDetail)}
                      className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      续约重签
                    </button>
                    <button
                      type="button"
                      onClick={() => openExtendModal(contractDetail)}
                      className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px]"
                    >
                      <CalendarPlus className="h-3.5 w-3.5" />
                      合同延期
                    </button>
                  </>
                )}
                {(contractDetail.contractStatus === 'ACTIVE' || contractDetail.contractStatus === 'PENDING_AFTER_AUDIT') &&
                  hasPermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT) && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setCheckoutStep(1);
                        setCheckoutAdjustments([]);
                        setCheckoutTypeCode('normal_expire');
                        setCheckoutTarget(contractDetail);
                      }}
                      className="inline-flex items-center gap-1 rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-1.5 text-[12px] text-[#a43e42]"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      退房结算
                    </button>
                  )}
                {contractDetail.contractStatus !== 'SETTLED_CLOSED' &&
                  contractDetail.contractStatus !== 'TERMINATED' &&
                  hasPermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT) && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleToggleFreeze(contractDetail)}
                        className="mw-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px]"
                      >
                        {contractDetail.isFrozen ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                        {contractDetail.isFrozen ? '解冻合同' : '冻结锁定'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmTerminateTarget(contractDetail)}
                        className="inline-flex items-center gap-1 rounded-[8px] border border-[#f3c9cb] bg-white px-2.5 py-1.5 text-[12px] text-[#a43e42] hover:bg-[#fff6f5]"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        作废终止
                      </button>
                    </>
                  )}
              </>
            )
          }
          tabs={[
            { key: 'clauses', label: '合同条款' },
            { key: 'stages', label: '分期账单与免租期', count: contractDetail?.rentStages.length ?? 0 },
            { key: 'cohabitants', label: '同住人与交割抄表', count: contractDetail?.contractExtrasJson?.cohabitants?.length ?? 0 },
            { key: 'attachments', label: '签章与归档状态' },
          ]}
          activeTab={contractDetailTab}
          onTabChange={(k) => setContractDetailTab(k as typeof contractDetailTab)}
          rightRail={
            contractDetail && (
              <div className="space-y-3 text-[12px]">
                <div className="rounded-lg border border-[#e2e8f0] bg-white p-3">
                  <div className="mb-2 font-semibold text-[#191b2e]">签约关键指标</div>
                  <div className="space-y-1.5 text-[#475569]">
                    <div className="flex justify-between">
                      <span>月租金</span>
                      <span className="font-mono font-semibold text-[#191b2e] tabular-nums">
                        {contractDetail.rentPrice != null ? `¥${contractDetail.rentPrice}` : '无权查看'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>押金金额</span>
                      <span className="font-mono font-semibold text-[#191b2e] tabular-nums">
                        {contractDetail.depositMoney != null ? `¥${contractDetail.depositMoney}` : '无权查看'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>合同起止</span>
                      <span className="font-mono text-[#191b2e]">{contractDetail.contractStart} ~ {contractDetail.contractEnd}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>所属门店</span>
                      <span className="text-[#191b2e]">{contractDetail.storeName || '—'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>主体性质</span>
                      <span className="text-[#191b2e]">
                        {contractDetail.tenantNature
                          ? COUNTERPARTY_NATURE_LABELS[contractDetail.tenantNature as 'PERSONAL' | 'ENTERPRISE'] || contractDetail.tenantNature
                          : '个人'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>业务员</span>
                      <span className="text-[#191b2e]">{contractDetail.salesmanName || '—'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>协助人员</span>
                      <span className="text-[#191b2e]">{contractDetail.helperName || '—'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>管家</span>
                      <span className="text-[#191b2e]">{contractDetail.housekeeperName || contractDetail.butlerName || '—'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>来源渠道</span>
                      <span className="text-[#191b2e]">
                        {contractDetail.channelName || contractDetail.contractExtrasJson?.channelName || '—'}
                      </span>
                    </div>
                  </div>
                </div>
                {contractDetail.refundBank && (
                  <div className="rounded-lg border border-[#e2e8f0] bg-white p-3">
                    <div className="mb-2 font-semibold text-[#191b2e]">退费 / 收款银行卡</div>
                    <div className="space-y-1 text-[#475569]">
                      <div className="flex justify-between">
                        <span>账户名</span>
                        <span className="text-[#191b2e]">{contractDetail.refundBank.transferAccounts || '—'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>开户行</span>
                        <span className="text-[#191b2e]">
                          {contractDetail.refundBank.transferBank || contractDetail.refundBank.openingBankName || '—'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>卡号</span>
                        <span className="font-mono text-[#191b2e]">{contractDetail.refundBank.accountNumberMasked || '—'}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          }
          onClose={() => setDetailId(null)}
        >
          {contractDetail && !canLookContractInfo(contractDetail) ? (
            <div className="rounded-lg border border-dashed border-[#dce4ec] bg-[#fafcff] py-10 text-center text-[13px] text-[#8b8fa3]">
              当前账号无权查看该合同敏感条款与客户资料
            </div>
          ) : (
            <>
          {contractDetail && contractDetailTab === 'clauses' && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
              <div>
                <span className="text-[#647189]">签约对象：</span>
                <strong className="text-[#191b2e]">{contractDetail.counterpartyNameSnapshot}</strong>
                <span className="ml-1.5 rounded bg-[#e4eeff] px-1.5 py-0.5 text-[10.5px] text-[#185bb1]">
                  {contractDetail.tenantNature ? COUNTERPARTY_NATURE_LABELS[contractDetail.tenantNature as 'PERSONAL' | 'ENTERPRISE'] || contractDetail.tenantNature : '个人'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">联系电话：</span>
                <span className="font-mono text-[#191b2e]">{contractDetail.counterpartyPhoneMasked}</span>
              </div>
              <div>
                <span className="text-[#647189]">合同类型：</span>
                <span className="text-[#191b2e]">
                  {contractDetail.contractType ? CONTRACT_TYPE_LABELS[contractDetail.contractType] || contractDetail.contractType : '电子合同'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">合同性质：</span>
                <span className="text-[#191b2e]">
                  {contractDetail.contractNature ? CONTRACT_NATURE_LABELS[contractDetail.contractNature] || contractDetail.contractNature : '新签合同'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">业务类型：</span>
                <span className="text-[#191b2e]">{BUSINESS_TYPE_LABELS[contractDetail.businessType] || contractDetail.businessType}</span>
              </div>
              <div>
                <span className="text-[#647189]">租金年递增：</span>
                <span className="font-mono text-[#191b2e]">{contractDetail.contractExtrasJson?.annualEscalationPct ?? 0}%</span>
              </div>
              <div>
                <span className="text-[#647189]">签前审批：</span>
                <span className="text-[#191b2e]">{AUDIT_GATE_LABELS[contractDetail.beforeAuditStatus] || contractDetail.beforeAuditStatus}</span>
              </div>
              <div>
                <span className="text-[#647189]">退租/签后审批：</span>
                <span className="text-[#191b2e]">{AUDIT_GATE_LABELS[contractDetail.afterAuditStatus] || contractDetail.afterAuditStatus}</span>
              </div>
              <div>
                <span className="text-[#647189]">来源渠道：</span>
                <span className="text-[#191b2e]">{contractDetail.channelName || contractDetail.contractExtrasJson?.channelName || '—'}</span>
              </div>
              <div>
                <span className="text-[#647189]">内部备注：</span>
                <span className="text-[#475569]">{contractDetail.internalRemark || '—'}</span>
              </div>
              <div className="col-span-2">
                <span className="text-[#647189]">合同备注：</span>
                <span className="text-[#475569]">{contractDetail.contractExtrasJson?.remark || '—'}</span>
              </div>
            </div>
          )}

          {contractDetail && contractDetailTab === 'stages' && (
            <table className="mw-qft-table">
              <thead>
                <tr>
                  <th>期次</th>
                  <th>账期起止</th>
                  <th>应收日期</th>
                  <th>免租天数</th>
                  <th>当期租金</th>
                </tr>
              </thead>
              <tbody>
                {contractDetail.rentStages.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-[#8b8fa3]">
                      按月度周期自动生成账单
                    </td>
                  </tr>
                ) : (
                  contractDetail.rentStages.map((s) => (
                    <tr key={s.payCount}>
                      <td className="font-semibold text-[#191b2e]">第 {s.payCount} 期</td>
                      <td className="font-mono text-[#475569]">
                        {s.startDate} ~ {s.endDate}
                      </td>
                      <td className="font-mono text-[#475569]">{s.dueDate}</td>
                      <td>
                        {typeof s.freeRentDays === 'number' ? (
                          s.freeRentDays > 0 ? (
                            <span className="rounded bg-[#edf8f2] px-1.5 py-0.5 text-[11px] text-[#216c54]">
                              免租 {s.freeRentDays} 天
                            </span>
                          ) : (
                            '0 天'
                          )
                        ) : (
                          <span className="text-[#8b8fa3]">{s.freeRentDays || '***'}</span>
                        )}
                      </td>
                      <td className="font-mono font-semibold text-[#191b2e]">¥{s.stageAmount}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {contractDetail && contractDetailTab === 'cohabitants' && (
            <div className="space-y-4">
              <div>
                <div className="mb-2 text-[12px] font-semibold text-[#4f5368]">
                  同住人信息 ({contractDetail.contractExtrasJson?.cohabitants?.length ?? 0} 人)
                </div>
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>姓名</th>
                      <th>联系电话</th>
                      <th>证件号（脱敏）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!contractDetail.contractExtrasJson?.cohabitants ||
                    contractDetail.contractExtrasJson.cohabitants.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-6 text-center text-[#8b8fa3]">
                          暂无登记同住人
                        </td>
                      </tr>
                    ) : (
                      contractDetail.contractExtrasJson.cohabitants.map((ch, idx) => (
                        <tr key={idx}>
                          <td className="font-medium text-[#191b2e]">{ch.name}</td>
                          <td className="font-mono text-[#475569]">{ch.phoneMasked || '—'}</td>
                          <td className="font-mono text-[#647189]">{ch.idNumberMasked || '—'}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <div className="rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-3.5">
                <div className="mb-2 text-[12px] font-semibold text-[#4f5368]">交割初始表底数</div>
                <div className="grid grid-cols-4 gap-3 font-mono text-[12px] text-[#475569]">
                  <div>冷水：{contractDetail.contractExtrasJson?.meterReadings?.coldWater || '—'}</div>
                  <div>热水：{contractDetail.contractExtrasJson?.meterReadings?.hotWater || '—'}</div>
                  <div>电表：{contractDetail.contractExtrasJson?.meterReadings?.electricity || '—'}</div>
                  <div>燃气：{contractDetail.contractExtrasJson?.meterReadings?.gas || '—'}</div>
                </div>
              </div>
            </div>
          )}

          {contractDetail && contractDetailTab === 'attachments' && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
              <div>
                <span className="text-[#647189]">签字状态：</span>
                <strong className="text-[#191b2e]">{SIGN_STATUS_LABELS[contractDetail.signStatus] || contractDetail.signStatus}</strong>
              </div>
              <div>
                <span className="text-[#647189]">签约时间：</span>
                <span className="font-mono text-[#191b2e]">{contractDetail.signedAt || '未签字归档'}</span>
              </div>
              <div>
                <span className="text-[#647189]">居住证申报状态：</span>
                <span className="text-[#191b2e]">
                  {contractDetail.declaredStatus ? DECLARED_STATUS_LABELS[contractDetail.declaredStatus] || contractDetail.declaredStatus : '未申报'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">归档形式：</span>
                <span className="text-[#191b2e]">
                  {contractDetail.contractType ? CONTRACT_TYPE_LABELS[contractDetail.contractType] || contractDetail.contractType : '标准电子合同'}
                </span>
              </div>
            </div>
          )}
            </>
          )}
        </QftDetailModal>

        {/* M4 RegisterLandlordModal (create / edit / perfect) */}
        <RegisterLandlordModal
          open={landlordModalState.open}
          mode={landlordModalState.mode}
          housingId={landlordModalState.housingId}
          onClose={() => setLandlordModalState((prev) => ({ ...prev, open: false }))}
          onSuccess={async (msg) => {
            setStatusNotice(msg || '房东合同与房源信息已保存');
            await refresh();
          }}
        />

        {/* M4 RegisterTenantModal (create / edit / perfect) */}
        <RegisterTenantModal
          open={tenantModalState.open}
          mode={tenantModalState.mode}
          roomId={tenantModalState.roomId}
          contractId={tenantModalState.contractId}
          onClose={() => setTenantModalState((prev) => ({ ...prev, open: false }))}
          onUnfreezeSuccess={async () => {
            setStatusNotice('房间已解除冻结');
            await refresh();
          }}
          onSuccess={async (msg) => {
            setStatusNotice(msg || '租客合同信息已保存');
            await refresh();
          }}
        />

        <MwConfirmDialog
          open={Boolean(confirmTerminateTarget)}
          title="确认作废终止合同"
          description={
            confirmTerminateTarget
              ? `确定作废终止合同「${confirmTerminateTarget.contractNo}」吗？未收/未付的挂起账单将自动作废，关联房源也将释放。`
              : ''
          }
          confirmText="确认作废终止"
          tone="danger"
          loading={terminatingContract}
          onConfirm={() => {
            if (confirmTerminateTarget) void handleTerminate(confirmTerminateTarget);
          }}
          onCancel={() => setConfirmTerminateTarget(null)}
        />

        <MwConfirmDialog
          open={Boolean(confirmVoidEnterpriseId)}
          title="确认作废企业包租合同"
          description="作废后该企业包租合同将不再计入履约状态，且不可撤销。确认继续吗？"
          confirmText="确认作废"
          tone="danger"
          loading={voidingEnterprise}
          onConfirm={() => {
            if (confirmVoidEnterpriseId) void handleUpdateEnterpriseStatus(confirmVoidEnterpriseId, 'VOIDED');
          }}
          onCancel={() => setConfirmVoidEnterpriseId(null)}
        />

        {/* Renew Contract Modal */}
        {renewTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleConfirmRenew(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">合同续约 — {renewTarget.contractNo}</h3>
              {modalError && (
                <div className="rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] p-2.5 text-[12px] text-[#a43e42]">{modalError}</div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">新到期日期</label>
                  <input type="date" required value={renewForm.newContractEnd} onChange={(e) => setRenewForm({ ...renewForm, newContractEnd: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">新周期付款方式</label>
                  <MwSelect
                    size="md"
                    value={renewForm.paymentMethodCode}
                    onChange={(e) => setRenewForm({ ...renewForm, paymentMethodCode: e.target.value })}
                    className="mt-1 w-full"
                  >
                    <option value="monthly">按月付</option>
                    <option value="quarterly">按季付</option>
                    <option value="half_yearly">半年付</option>
                    <option value="yearly">年付</option>
                  </MwSelect>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">新月租金</label>
                  <input required value={renewForm.newRentPrice} onChange={(e) => setRenewForm({ ...renewForm, newRentPrice: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">新押金 (含差额)</label>
                  <input required value={renewForm.newDepositMoney} onChange={(e) => setRenewForm({ ...renewForm, newDepositMoney: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">免租期 (天)</label>
                  <input type="number" min={0} value={renewForm.freeRentDays} onChange={(e) => setRenewForm({ ...renewForm, freeRentDays: Number(e.target.value) })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRenewTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认续约生成账单</button>
              </div>
            </form>
          </div>
        )}

        {/* Extend Contract Modal */}
        {extendTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleConfirmExtend(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">合同延期 — {extendTarget.contractNo}</h3>
              {modalError && (
                <div className="rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] p-2.5 text-[12px] text-[#a43e42]">{modalError}</div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">延期至新到期日</label>
                  <input type="date" required value={extendForm.newContractEnd} onChange={(e) => setExtendForm({ ...extendForm, newContractEnd: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">延期月租金 (元)</label>
                  <input required value={extendForm.extendRentPrice} onChange={(e) => setExtendForm({ ...extendForm, extendRentPrice: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
                </div>
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">延期说明</label>
                <input value={extendForm.remark} onChange={(e) => setExtendForm({ ...extendForm, remark: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setExtendTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认延期并顺延门锁权限</button>
              </div>
            </form>
          </div>
        )}

        {/* Paper Upload Sign Modal */}
        {paperSignTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const urls = paperFileUrlsText
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean);
                void handleSign(paperSignTarget, 'PAPER_UPLOAD', urls);
              }}
              className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl"
            >
              <h3 className="text-[16px] font-semibold text-[#191b2e]">纸质合同归档签约 — {paperSignTarget.contractNo}</h3>
              {modalError && <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">纸质扫描件附件 URL（多个以逗号分隔）</label>
                <textarea
                  rows={3}
                  required
                  value={paperFileUrlsText}
                  onChange={(e) => setPaperFileUrlsText(e.target.value)}
                  className="mt-1 w-full rounded-[8px] border border-[#dce4ec] p-2.5 text-[12px]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setPaperSignTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认归档生效</button>
              </div>
            </form>
          </div>
        )}

        {/* 2-Step Checkout Preview & Execute Modal */}
        {checkoutTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <div className="max-h-[92vh] w-full max-w-lg space-y-3.5 overflow-y-auto rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                {checkoutStep === 1 ? '步骤 1/2：退房清算试算' : '步骤 2/2：核对退款银行账户'} — {checkoutTarget.contractNo}
              </h3>
              {modalError && <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>}
              {checkoutStep === 1 ? (
                <>
                  {preview?.latestWechatCheckout && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#bfd6ff] bg-[#e4eeff] p-3 text-[12px] text-[#185bb1]">
                      <div>
                        <div className="font-semibold">已关联租客小程序退房申请</div>
                        <div>期望退房日：{preview.latestWechatCheckout.expectedDate} · 收款户名：{preview.latestWechatCheckout.refundAccountName || '待核对'}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setCheckoutDate(preview.latestWechatCheckout!.expectedDate);
                          setCheckoutBank({
                            accountName: preview.latestWechatCheckout!.refundAccountName || checkoutTarget.counterpartyNameSnapshot,
                            bankName: preview.latestWechatCheckout!.refundBankName || '中国工商银行',
                            accountNo: preview.latestWechatCheckout!.refundAccountMasked || '',
                          });
                        }}
                        className="rounded bg-white px-2.5 py-1 font-medium text-[#245ce5] shadow-xs"
                      >
                        带入申请日期与账户
                      </button>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">实际退房日</label>
                      <input type="date" value={checkoutDate} onChange={(e) => setCheckoutDate(e.target.value)} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                    </div>
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">退租原因</label>
                      <MwSelect
                        size="md"
                        value={checkoutTypeCode}
                        onChange={(e) => setCheckoutTypeCode(e.target.value)}
                        className="mt-1 w-full"
                      >
                        <option value="normal_expire">正常到期退房</option>
                        <option value="early_tenant">租客提前退房</option>
                        <option value="breach">违约清退</option>
                        <option value="agreement">双方协商解约</option>
                      </MwSelect>
                    </div>
                  </div>
                  {preview && (
                    <div className="space-y-1.5 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-4 text-[13px]">
                      <div className="flex justify-between">
                        <span className="text-[#647189]">已持押金：</span>
                        <span className="font-mono font-medium">¥{preview.depositHeld}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#647189]">当期折算租金：</span>
                        <span className="font-mono font-medium">-¥{preview.proratedRentAmount}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#647189]">已到期未结欠费账单 ({preview.unpaidBills?.length ?? 0} 笔)：</span>
                        <span className="font-mono font-medium">-¥{preview.unpaidBillsTotal}</span>
                      </div>
                      {adjDeductTotal > 0 && (
                        <div className="flex justify-between text-[#a43e42]">
                          <span>手工扣款调整：</span>
                          <span className="font-mono">-¥{adjDeductTotal.toFixed(2)}</span>
                        </div>
                      )}
                      {adjRefundTotal > 0 && (
                        <div className="flex justify-between text-[#216c54]">
                          <span>手工退费补贴：</span>
                          <span className="font-mono">+¥{adjRefundTotal.toFixed(2)}</span>
                        </div>
                      )}
                      <div className="flex justify-between border-t border-[#dce4ec] pt-2 font-semibold">
                        <span>最终净退/应收：</span>
                        <span className="font-mono text-[#245ce5]">¥{computedCheckoutNet}</span>
                      </div>
                    </div>
                  )}
                  <div className="rounded-[12px] border border-[#dce4ec] p-3">
                    <div className="mb-2 flex items-center justify-between text-[12px] font-medium text-[#4f5368]">
                      <span>退房清算加减项（卫生/水电/违约金）</span>
                      <button
                        type="button"
                        onClick={() =>
                          setCheckoutAdjustments([...checkoutAdjustments, { label: '保洁损坏扣款', direction: 'DEDUCT', amount: '100.00' }])
                        }
                        className="text-[#245ce5] hover:underline"
                      >
                        + 添加调整项
                      </button>
                    </div>
                    {checkoutAdjustments.map((adj, idx) => (
                      <div key={idx} className="mb-1.5 flex items-center gap-1.5">
                        <input
                          value={adj.label}
                          onChange={(e) => {
                            const next = [...checkoutAdjustments];
                            next[idx] = { ...adj, label: e.target.value };
                            setCheckoutAdjustments(next);
                          }}
                          className="h-[32px] flex-1 rounded border border-[#dce4ec] px-2 text-[12px]"
                        />
                        <MwSelect
                          size="xs"
                          value={adj.direction}
                          onChange={(e) => {
                            const next = [...checkoutAdjustments];
                            next[idx] = { ...adj, direction: e.target.value as 'DEDUCT' | 'REFUND' };
                            setCheckoutAdjustments(next);
                          }}
                          className="w-[94px]"
                        >
                          <option value="DEDUCT">扣款 (-)</option>
                          <option value="REFUND">退费 (+)</option>
                        </MwSelect>
                        <input
                          value={adj.amount}
                          onChange={(e) => {
                            const next = [...checkoutAdjustments];
                            next[idx] = { ...adj, amount: e.target.value };
                            setCheckoutAdjustments(next);
                          }}
                          className="h-[32px] w-24 rounded border border-[#dce4ec] px-2 font-mono text-[12px]"
                        />
                        <button
                          type="button"
                          onClick={() => setCheckoutAdjustments(checkoutAdjustments.filter((_, i) => i !== idx))}
                          className="text-[#a43e42]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                  {preview?.checkoutAuditRequired && (
                    <div className="rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[11px] text-[#9a5b10]">
                      ⚠️ 当前租户已启用退房审批门控：提交后合同进入「退房清算中」，需在审批中心通过后自动结清。
                    </div>
                  )}
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setCheckoutTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                      取消
                    </button>
                    <button type="button" onClick={() => setCheckoutStep(2)} className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                      下一步：填写退款银行卡
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-2.5">
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">收款人户名</label>
                      <input
                        placeholder={checkoutTarget.counterpartyNameSnapshot}
                        value={checkoutBank.accountName}
                        onChange={(e) => setCheckoutBank({ ...checkoutBank, accountName: e.target.value })}
                        className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                      />
                    </div>
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">开户银行</label>
                      <input
                        value={checkoutBank.bankName}
                        onChange={(e) => setCheckoutBank({ ...checkoutBank, bankName: e.target.value })}
                        className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                      />
                    </div>
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">退款银行卡号</label>
                      <input
                        placeholder="6222..."
                        value={checkoutBank.accountNo}
                        onChange={(e) => setCheckoutBank({ ...checkoutBank, accountNo: e.target.value })}
                        className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setCheckoutStep(1)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                      上一步
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleConfirmCheckout()}
                      className="inline-flex items-center gap-1 rounded-[8px] bg-[#a43e42] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#8d3337]"
                    >
                      <Check className="h-4 w-4" />
                      {preview?.checkoutAuditRequired ? '提交退房审批' : '确认退房平账并释放房源'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Room Exchange Modal */}
        {exchangeTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleConfirmExchange(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">契约换房 — {exchangeTarget.contractNo}</h3>
              {modalError && <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">换房模式</label>
                <div className="mt-1 grid grid-cols-2 gap-2 text-[12px]">
                  <button
                    type="button"
                    onClick={() => setExchangeForm({ ...exchangeForm, mode: 'RE_SIGN' })}
                    className={`rounded-[8px] border py-2 font-medium ${
                      exchangeForm.mode === 'RE_SIGN' ? 'border-[#245ce5] bg-[#e4eeff] text-[#185bb1]' : 'border-[#dce4ec] text-[#526077]'
                    }`}
                  >
                    重签新租金合同
                  </button>
                  <button
                    type="button"
                    onClick={() => setExchangeForm({ ...exchangeForm, mode: 'ORIGINAL_TERMS' })}
                    className={`rounded-[8px] border py-2 font-medium ${
                      exchangeForm.mode === 'ORIGINAL_TERMS' ? 'border-[#245ce5] bg-[#e4eeff] text-[#185bb1]' : 'border-[#dce4ec] text-[#526077]'
                    }`}
                  >
                    按原合同条件平移换房
                  </button>
                </div>
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">选定空置新房间</label>
                <MwSelect
                  required
                  size="md"
                  value={exchangeForm.targetRoomId || vacantRooms?.[0]?.id || ''}
                  onChange={(e) => setExchangeForm({ ...exchangeForm, targetRoomId: e.target.value })}
                  className="mt-1 w-full"
                >
                  {vacantRooms?.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.houseCode} · {r.roomNumber} (¥{r.pricingAmount})
                    </option>
                  ))}
                </MwSelect>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">换房生效日期</label>
                  <input type="date" required value={exchangeForm.exchangeDate} onChange={(e) => setExchangeForm({ ...exchangeForm, exchangeDate: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">换房手续费 (元)</label>
                  <input value={exchangeForm.serviceFee} onChange={(e) => setExchangeForm({ ...exchangeForm, serviceFee: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
              </div>
              {exchangeForm.mode === 'RE_SIGN' && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[12px] font-medium text-[#526077]">新月租</label>
                    <input required value={exchangeForm.newRentPrice} onChange={(e) => setExchangeForm({ ...exchangeForm, newRentPrice: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                  </div>
                  <div>
                    <label className="text-[12px] font-medium text-[#526077]">新押金</label>
                    <input required value={exchangeForm.newDepositMoney} onChange={(e) => setExchangeForm({ ...exchangeForm, newDepositMoney: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setExchangeTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                  {exchangeForm.mode === 'ORIGINAL_TERMS' ? '原条件迁移房间并重设门锁' : '确认换房并重签'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Enterprise Create Modal */}
        {enterpriseCreateOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateEnterprise(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">录入企业批量包租合同</h3>
              {modalError && <div className="rounded bg-[#fff6f5] p-2 text-[12px] text-[#a43e42]">{modalError}</div>}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">企业名称</label>
                <input required value={enterpriseForm.enterpriseName} onChange={(e) => setEnterpriseForm({ ...enterpriseForm, enterpriseName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">包租间数</label>
                  <input type="number" min={1} required value={enterpriseForm.bundleCount} onChange={(e) => setEnterpriseForm({ ...enterpriseForm, bundleCount: Number(e.target.value) })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">每期总租金</label>
                  <input required value={enterpriseForm.rentPricePerPeriod} onChange={(e) => setEnterpriseForm({ ...enterpriseForm, rentPricePerPeriod: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">总押金</label>
                  <input required value={enterpriseForm.depositMoney} onChange={(e) => setEnterpriseForm({ ...enterpriseForm, depositMoney: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">联系人</label>
                  <input required value={enterpriseForm.contactName} onChange={(e) => setEnterpriseForm({ ...enterpriseForm, contactName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">联系电话</label>
                  <input value={enterpriseForm.contactPhone} onChange={(e) => setEnterpriseForm({ ...enterpriseForm, contactPhone: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">开始日期</label>
                  <input type="date" required value={enterpriseForm.contractStart} onChange={(e) => setEnterpriseForm({ ...enterpriseForm, contractStart: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">结束日期</label>
                  <input type="date" required value={enterpriseForm.contractEnd} onChange={(e) => setEnterpriseForm({ ...enterpriseForm, contractEnd: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEnterpriseCreateOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认录入</button>
              </div>
            </form>
          </div>
        )}

        {/* Template Create Modal */}
        {templateCreateOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateTemplate(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">新建标准电子合同模板</h3>
              {modalError && <div className="rounded bg-[#fff6f5] p-2 text-[12px] text-[#a43e42]">{modalError}</div>}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">模板名称</label>
                <input required placeholder="如：长租标准合租电子版 V2" value={templateForm.templateName} onChange={(e) => setTemplateForm({ ...templateForm, templateName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">业态</label>
                  <MwSelect
                    size="md"
                    value={templateForm.businessType}
                    onChange={(e) => setTemplateForm({ ...templateForm, businessType: e.target.value as 'CENTRALIZED' | 'WHOLE' | 'JOINT' })}
                    className="mt-1 w-full"
                  >
                    <option value="CENTRALIZED">集中式</option>
                    <option value="WHOLE">整租</option>
                    <option value="JOINT">合租</option>
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">合同方向</label>
                  <MwSelect
                    size="md"
                    value={templateForm.rentType}
                    onChange={(e) => setTemplateForm({ ...templateForm, rentType: e.target.value as 'TENANT_RECEIVABLE' | 'LANDLORD_PAYABLE' })}
                    className="mt-1 w-full"
                  >
                    <option value="TENANT_RECEIVABLE">租客合同</option>
                    <option value="LANDLORD_PAYABLE">房东合同</option>
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">契约类型</label>
                  <MwSelect
                    size="md"
                    value={templateForm.contractType}
                    onChange={(e) => setTemplateForm({ ...templateForm, contractType: e.target.value as 'STANDARD_ELECTRONIC' | 'PAPER_ARCHIVE' | 'ENTRUST_MANAGED' })}
                    className="mt-1 w-full"
                  >
                    <option value="STANDARD_ELECTRONIC">电子签署</option>
                    <option value="PAPER_ARCHIVE">纸质归档</option>
                    <option value="ENTRUST_MANAGED">房东托管</option>
                  </MwSelect>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setTemplateCreateOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">保存模板</button>
              </div>
            </form>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function ContractsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-[#647189]">正在加载合同中心...</div>}>
      <ContractsContent />
    </Suspense>
  );
}

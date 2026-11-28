'use client';

import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Ban,
  CalendarPlus,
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
  Unlock,
} from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useWorkStores } from '@/lib/work-stores';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import {
  COUNTERPARTY_NATURE_LABELS,
} from '@/components/property/property-labels';
import { RegisterLandlordModal } from '@/components/property/register-landlord-modal';
import { RegisterTenantModal } from '@/components/property/register-tenant-modal';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { ContractCheckoutModal } from '@/components/contracts/contract-checkout-modal';
import { ContractExchangeModal } from '@/components/contracts/contract-exchange-modal';
import { ContractListShell } from '@/components/contracts/contract-list-shell';
import { ContractRenewModal } from '@/components/contracts/contract-renew-modal';
import { LandlordContractList } from '@/components/contracts/landlord-contract-list';
import { TenantContractList } from '@/components/contracts/tenant-contract-list';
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

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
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

  const [checkoutTarget, setCheckoutTarget] = useState<ContractRow | null>(null);
  const handledCheckoutIdRef = useRef<string | null>(null);

  const [exchangeTarget, setExchangeTarget] = useState<ContractRow | null>(null);

  const [renewTarget, setRenewTarget] = useState<ContractRow | null>(null);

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

  const { data: stores } = useWorkStores();

  useEffect(() => {
    if (!profile || !checkoutContractIdParam || handledCheckoutIdRef.current === checkoutContractIdParam) return;
    handledCheckoutIdRef.current = checkoutContractIdParam;
    void apiRequest<ContractDetail>(`/api/v1/contracts/${checkoutContractIdParam}`)
      .then((res) => {
        setCheckoutTarget(res.data);
      })
      .catch(() => undefined);
  }, [profile, checkoutContractIdParam]);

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
    setPage(1);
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
    setRenewTarget(c);
  };

  const completeContractModal = (notice: string) => {
    setStatusNotice(notice);
    setDetailId(null);
    void refresh();
  };

  const clearContractModalBanner = () => {
    setErrorMsg(null);
    setStatusNotice(null);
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

          {tab === 'tenant' && (
            <ContractListShell rentType="TENANT_RECEIVABLE">
              <TenantContractList
                stores={stores ?? []}
                canCreate={hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE)}
                canSign={hasPermission(AUTH_CODES.CONTRACT_TREATY_SIGN)}
                canCheckout={hasPermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)}
                canRenew={hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE)}
                canEdit={hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE)}
                onRegister={() => {
                  setModalError(null);
                  setTenantModalState({ open: true, mode: 'create' });
                }}
                onSign={(row) => void handleSign(row)}
                onCheckout={(row) => setCheckoutTarget(row)}
                onExchange={(row) => setExchangeTarget(row)}
                onRenew={(row) => openRenewModal(row)}
                onNotice={setStatusNotice}
                onError={setErrorMsg}
              />
            </ContractListShell>
          )}

          {tab === 'landlord' && (
            <ContractListShell rentType="LANDLORD_PAYABLE">
              <LandlordContractList
                stores={stores ?? []}
                canCreate={hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE)}
                canSign={hasPermission(AUTH_CODES.CONTRACT_TREATY_SIGN)}
                canCheckout={hasPermission(AUTH_CODES.CONTRACT_TREATY_CHECKOUT)}
                canRenew={hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE)}
                canEdit={hasPermission(AUTH_CODES.CONTRACT_TREATY_CREATE)}
                onRegister={() => {
                  setModalError(null);
                  setLandlordModalState({ open: true, mode: 'create' });
                }}
                onSign={(row) => void handleSign(row)}
                onCheckout={(row) => setCheckoutTarget(row)}
                onRenew={(row) => openRenewModal(row)}
                onNotice={setStatusNotice}
                onError={setErrorMsg}
              />
            </ContractListShell>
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

        <ContractRenewModal
          contract={renewTarget}
          onClose={() => setRenewTarget(null)}
          onCompleted={completeContractModal}
          onBeforeSubmit={clearContractModalBanner}
        />

        <ContractCheckoutModal
          contract={checkoutTarget}
          onClose={() => setCheckoutTarget(null)}
          onCompleted={completeContractModal}
          onBeforeSubmit={clearContractModalBanner}
        />

        <ContractExchangeModal
          contract={exchangeTarget}
          companyId={profile?.companyId ?? null}
          onClose={() => setExchangeTarget(null)}
          onCompleted={completeContractModal}
          onBeforeSubmit={clearContractModalBanner}
        />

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

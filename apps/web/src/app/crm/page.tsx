'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  Building2,
  CalendarClock,
  ChevronDown,
  Edit3,
  PhoneCall,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Trophy,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useWorkStores } from '@/lib/work-stores';
import { useAuth } from '@/components/auth-provider';
import { ReserveHousingTab } from '@/components/crm/reserve-housing-tab';
import type { FollowUpLogEntry } from '@/components/crm/crm-types';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import {
  BUSINESS_TYPE_LABELS,
  CLIENT_STATE_BADGES,
  CRM_DEMAND_TYPE_LABELS,
  CRM_SOURCE_CHANNEL_LABELS,
  URGENCY_LABELS,
} from '@/lib/labels';

interface ReserveCustomerRow {
  id: string;
  storeId: string;
  storeName: string;
  clientSurname: string;
  salutation: string | null;
  phoneMasked: string | null;
  seekRentAddress: string | null;
  businessType: string | null;
  demandTypeCode?: string | null;
  sourceChannelCode?: string | null;
  minMoney: string | null;
  maxMoney: string | null;
  urgencyLevel: string | null;
  clientState: string;
  publicOrPrivate: number;
  salesmanMemberId?: string | null;
  followerMemberId?: string | null;
  followUpAt: string | null;
  followUpLogs?: FollowUpLogEntry[];
}

function CrmContent() {
  const { profile, hasPermission } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const urlTab = searchParams.get('tab') === 'customers' ? 'customers' : 'housings';
  const [tab, setTab] = useState<'housings' | 'customers'>(urlTab);
  useEffect(() => {
    setTab(urlTab);
  }, [urlTab]);

  const [poolFilter, setPoolFilter] = useState<string>('');
  const [storeFilter, setStoreFilter] = useState<string>('');
  const [clientStateFilter, setClientStateFilter] = useState<string>('');
  const [demandTypeFilter, setDemandTypeFilter] = useState<string>('');
  const [onlyMineFilter, setOnlyMineFilter] = useState(false);
  const [keyword, setKeyword] = useState<string>('');
  const [urgencyFilter, setUrgencyFilter] = useState<string>('');
  const [rankingModalOpen, setRankingModalOpen] = useState(false);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [protectModalOpen, setProtectModalOpen] = useState(false);
  const [protectForm, setProtectForm] = useState({
    privateProtectDays: 15,
    autoReleasePublicDays: 30,
    maxPrivateCustomersPerStaff: 50,
    reserveHousingRequireAudit: true,
    preventDuplicatePhone: true,
  });
  const [openRowMenu, setOpenRowMenu] = useState<{
    kind: 'customer';
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const [newCustomerOpen, setNewCustomerOpen] = useState(false);
  const [rcForm, setRcForm] = useState({
    storeId: '',
    clientSurname: '',
    salutation: '先生',
    phone: '',
    seekRentAddress: '',
    businessType: 'JOINT' as 'CENTRALIZED' | 'WHOLE' | 'JOINT',
    demandTypeCode: 'join_demand',
    sourceChannelCode: 'mini_program',
    minMoney: '',
    maxMoney: '',
    urgencyLevel: 'HIGH',
    publicOrPrivate: 1 as 1 | 2,
  });

  const [editCustomerTarget, setEditCustomerTarget] = useState<ReserveCustomerRow | null>(null);
  const [editRcForm, setEditRcForm] = useState({
    clientSurname: '',
    salutation: '',
    phone: '',
    seekRentAddress: '',
    businessType: 'JOINT' as 'CENTRALIZED' | 'WHOLE' | 'JOINT',
    demandTypeCode: 'join_demand',
    sourceChannelCode: 'mini_program',
    minMoney: '',
    maxMoney: '',
    urgencyLevel: 'HIGH',
    publicOrPrivate: 1 as 1 | 2,
  });
  /** 储备房源勾选状态由本页持有，供批量修改业务员弹窗复用。 */
  const [selectedHousingIds, setSelectedHousingIds] = useState<string[]>([]);
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<string[]>([]);
  const [batchSalesmanOpen, setBatchSalesmanOpen] = useState(false);
  const [batchSalesmanSaving, setBatchSalesmanSaving] = useState(false);
  const [batchSalesmanForm, setBatchSalesmanForm] = useState({
    oldSalesmanMemberId: '',
    newSalesmanMemberId: '',
    newFollowerMemberId: '',
  });
  const [followCustomerTarget, setFollowCustomerTarget] = useState<ReserveCustomerRow | null>(null);
  const [followNote, setFollowNote] = useState('');
  const [followNextState, setFollowNextState] = useState<'FOLLOWING' | 'BOOKED' | 'SIGNED' | 'LOST'>('FOLLOWING');
  const [deleteCustomerTarget, setDeleteCustomerTarget] = useState<ReserveCustomerRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [detailCustomer, setDetailCustomer] = useState<ReserveCustomerRow | null>(null);
  const [crmDetailTab, setCrmDetailTab] = useState<'info' | 'followups'>('info');
  const [inlineFollowText, setInlineFollowText] = useState('');
  const [inlineFollowSaving, setInlineFollowSaving] = useState(false);

  useEffect(() => {
    if (!openRowMenu) return;
    const close = () => setOpenRowMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [openRowMenu]);

  const { data: customers } = useQuery({
    queryKey: ['reserve-customers', profile?.companyId, poolFilter, clientStateFilter, demandTypeFilter, onlyMineFilter, storeFilter],
    enabled: Boolean(profile),
    queryFn: async () => {
      const p = new URLSearchParams({ pageSize: '100' });
      if (poolFilter) p.set('publicOrPrivate', poolFilter);
      if (clientStateFilter) p.set('clientState', clientStateFilter);
      if (demandTypeFilter) p.set('demandTypeCode', demandTypeFilter);
      if (onlyMineFilter) p.set('onlyMine', 'true');
      if (storeFilter) p.set('storeId', storeFilter);
      return (await apiRequest<ReserveCustomerRow[]>(`/api/v1/crm/reserve-customers?${p.toString()}`)).data;
    },
  });

  const { data: rankingsData } = useQuery({
    queryKey: ['crm-rankings', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<{
          summary: {
            totalReserveHousings: number;
            totalReserveCustomers: number;
            privateCustomers: number;
            publicCustomers: number;
            signedCustomers: number;
          };
          reserveHousingMonthly: Array<{ month: string; count: number }>;
          reserveHousingForCurrentMember: { memberId: string; thisMonthCount: number; totalCount: number };
          rankings: Array<{
            memberId: string;
            displayName: string;
            storeName: string;
            reserveHousingCount: number;
            reserveHousingThisMonthCount: number;
            convertedHousingCount: number;
            reserveCustomerCount: number;
            signedCustomerCount: number;
            formalHousingCount: number;
            leasedRoomCount: number;
            score: number;
          }>;
        }>('/api/v1/crm/rankings')
      ).data,
  });

  const { data: protectRuleData } = useQuery({
    queryKey: ['crm-protect-rules', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<{
          privateProtectDays: number;
          autoReleasePublicDays: number;
          maxPrivateCustomersPerStaff: number;
          reserveHousingRequireAudit: boolean;
          preventDuplicatePhone: boolean;
        }>('/api/v1/crm/protect-rules')
      ).data,
  });

  const { data: members } = useQuery({
    queryKey: ['crm-members', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (await apiRequest<Array<{ id: string; displayName: string; positionName?: string }>>('/api/v1/org/members?pageSize=100'))
        .data,
  });

  const memberMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const mem of members ?? []) m.set(mem.id, mem.displayName);
    return m;
  }, [members]);

  useEffect(() => {
    if (protectRuleData) setProtectForm(protectRuleData);
  }, [protectRuleData]);

  const filteredCustomers = useMemo(() => {
    const list = customers || [];
    const q = keyword.trim().toLowerCase();
    return list.filter((rc) => {
      if (urgencyFilter && (rc.urgencyLevel || 'MEDIUM') !== urgencyFilter) return false;
      if (!q) return true;
      return [
        `${rc.clientSurname}${rc.salutation || ''}`,
        rc.phoneMasked,
        rc.seekRentAddress,
        rc.storeName,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [customers, keyword, urgencyFilter]);

  const pagedCustomers = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredCustomers.slice(start, start + pageSize);
  }, [filteredCustomers, page, pageSize]);

  const resetFilters = () => {
    setPoolFilter('');
    setStoreFilter('');
    setClientStateFilter('');
    setDemandTypeFilter('');
    setOnlyMineFilter(false);
    setKeyword('');
    setUrgencyFilter('');
    setPage(1);
  };

  const { data: stores } = useWorkStores();

  const refreshCrm = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['reserve-housings'] }),
      queryClient.invalidateQueries({ queryKey: ['reserve-customers'] }),
      queryClient.invalidateQueries({ queryKey: ['crm-rankings'] }),
      queryClient.invalidateQueries({ queryKey: ['approvals'] }),
      queryClient.invalidateQueries({ queryKey: ['rooms'] }),
    ]);
  };

  const handleSaveProtectRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    try {
      await apiRequest('/api/v1/crm/protect-rules', {
        method: 'PUT',
        body: {
          privateProtectDays: Number(protectForm.privateProtectDays),
          autoReleasePublicDays: Number(protectForm.autoReleasePublicDays),
          maxPrivateCustomersPerStaff: Number(protectForm.maxPrivateCustomersPerStaff),
          reserveHousingRequireAudit: protectForm.reserveHousingRequireAudit,
          preventDuplicatePhone: protectForm.preventDuplicatePhone,
        },
      });
      await queryClient.invalidateQueries({ queryKey: ['crm-protect-rules'] });
      setProtectModalOpen(false);
      setStatusNotice('已保存企业私客/私盘自动掉公保护规则');
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const switchTab = (next: 'housings' | 'customers') => {
    setTab(next);
    setPage(1);
    router.replace(`/crm?tab=${next}`);
  };

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    setErrorMsg(null);
    try {
      await apiRequest('/api/v1/crm/reserve-customers', {
        method: 'POST',
        body: {
          ...rcForm,
          storeId: rcForm.storeId || undefined,
          clientSurname: rcForm.clientSurname.trim(),
          phone: rcForm.phone.trim(),
          seekRentAddress: rcForm.seekRentAddress.trim() || null,
          sourceChannelCode: rcForm.sourceChannelCode || null,
          minMoney: rcForm.minMoney.trim() ? normalizeMoneyInput(rcForm.minMoney) : null,
          maxMoney: rcForm.maxMoney.trim() ? normalizeMoneyInput(rcForm.maxMoney) : null,
        },
      });
      setNewCustomerOpen(false);
      setRcForm({ ...rcForm, clientSurname: '', phone: '', seekRentAddress: '', minMoney: '', maxMoney: '' });
      setStatusNotice('已录入储备租客求租线索');
      await refreshCrm();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleEditCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editCustomerTarget) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-customers/${editCustomerTarget.id}`, {
        method: 'PATCH',
        body: {
          clientSurname: editRcForm.clientSurname.trim(),
          salutation: editRcForm.salutation.trim() || null,
          ...(editRcForm.phone.trim() ? { phone: editRcForm.phone.trim() } : {}),
          seekRentAddress: editRcForm.seekRentAddress.trim() || null,
          businessType: editRcForm.businessType,
          minMoney: editRcForm.minMoney.trim() ? normalizeMoneyInput(editRcForm.minMoney) : null,
          maxMoney: editRcForm.maxMoney.trim() ? normalizeMoneyInput(editRcForm.maxMoney) : null,
          urgencyLevel: editRcForm.urgencyLevel,
          publicOrPrivate: editRcForm.publicOrPrivate,
        },
      });
      setEditCustomerTarget(null);
      setStatusNotice('已保存储备客源信息');
      await refreshCrm();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleSaveCustomerFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!followCustomerTarget || !followNote.trim()) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-customers/${followCustomerTarget.id}`, {
        method: 'PATCH',
        body: {
          clientState: followNextState,
          followUpNow: true,
          followUpNote: followNote.trim(),
        },
      });
      setFollowCustomerTarget(null);
      setFollowNote('');
      setStatusNotice(`已记录客源 ${followCustomerTarget.clientSurname}${followCustomerTarget.salutation || ''} 跟进记录`);
      await refreshCrm();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleDeleteCustomer = async () => {
    if (!deleteCustomerTarget) return;
    setDeleting(true);
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-customers/${deleteCustomerTarget.id}`, { method: 'DELETE' });
      setDeleteCustomerTarget(null);
      setStatusNotice('已删除该储备客源线索');
      await refreshCrm();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const handleCustomerTransition = async (rc: ReserveCustomerRow, patch: { clientState?: string; publicOrPrivate?: number; followUpNow?: boolean }) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-customers/${rc.id}`, { method: 'PATCH', body: patch });
      setStatusNotice(`已更新客源 ${rc.clientSurname}${rc.salutation || ''} 状态`);
      await refreshCrm();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const canBatchHousingSalesman =
    hasPermission(AUTH_CODES.RESERVE_HOUSING_BATCH_SALEMAN) || hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);
  const canBatchCustomerSalesman =
    hasPermission(AUTH_CODES.RESERVE_BACTH_EDITSALESMAN) || hasPermission(AUTH_CODES.LEASE_HOUSING_VIEW);

  const openBatchSalesmanModal = () => {
    setModalError(null);
    const selectedRows = filteredCustomers.filter((r) => selectedCustomerIds.includes(r.id));
    const uniqueOldIds = Array.from(
      new Set(selectedRows.map((r) => r.salesmanMemberId).filter((id): id is string => Boolean(id))),
    );
    const defaultOld = uniqueOldIds.length === 1 ? uniqueOldIds[0] : '';
    const defaultNew = members?.find((m) => m.id !== defaultOld)?.id || members?.[0]?.id || '';
    setBatchSalesmanForm({
      oldSalesmanMemberId: defaultOld,
      newSalesmanMemberId: defaultNew,
      newFollowerMemberId: '',
    });
    setBatchSalesmanOpen(true);
  };

  const handleSubmitBatchSalesman = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const selectedIds = selectedCustomerIds;
    if (!batchSalesmanForm.newSalesmanMemberId) {
      setModalError('请选择目标新业务员');
      return;
    }
    if (selectedIds.length === 0 && !batchSalesmanForm.oldSalesmanMemberId) {
      setModalError('请至少勾选一条记录或指定原业务员');
      return;
    }
    if (
      batchSalesmanForm.oldSalesmanMemberId &&
      batchSalesmanForm.oldSalesmanMemberId === batchSalesmanForm.newSalesmanMemberId
    ) {
      setModalError('新业务员不可与原业务员相同');
      return;
    }
    const ids =
      selectedIds.length > 0
        ? selectedIds
        : filteredCustomers
            .filter((row) => row.salesmanMemberId === batchSalesmanForm.oldSalesmanMemberId)
            .map((row) => row.id);
    if (ids.length === 0) {
      setModalError('当前列表下未找到该原业务员的可转移线索，请先勾选目标记录或切换筛选条件');
      return;
    }
    setBatchSalesmanSaving(true);
    try {
      const endpoint = '/api/v1/crm/reserve-customers/batch-salesman';
      const targetType = 'RESERVE_CUSTOMER';
      const res = await apiRequest<{ updatedCount: number }>(endpoint, {
        method: 'POST',
        body: {
          targetType,
          ids,
          ...(batchSalesmanForm.oldSalesmanMemberId
            ? { oldSalesmanMemberId: batchSalesmanForm.oldSalesmanMemberId }
            : {}),
          newSalesmanMemberId: batchSalesmanForm.newSalesmanMemberId,
          ...(batchSalesmanForm.newFollowerMemberId
            ? { newFollowerMemberId: batchSalesmanForm.newFollowerMemberId }
            : {}),
        },
      });
      setBatchSalesmanOpen(false);
      setSelectedCustomerIds([]);
      setStatusNotice(`批量修改业务员成功：已转移 ${res.data.updatedCount} 条储备客源`);
      await refreshCrm();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setBatchSalesmanSaving(false);
    }
  };

  const activeCustomerForMenu =
    openRowMenu?.kind === 'customer' ? filteredCustomers.find((r) => r.id === openRowMenu.id) || null : null;

  const tabButtons = (
    <div className="flex items-center gap-6">
      <button
        type="button"
        onClick={() => switchTab('housings')}
        className={`relative inline-flex items-center gap-1.5 whitespace-nowrap py-2.5 text-[13.5px] transition ${
          tab === 'housings'
            ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
            : 'text-[#526077] hover:text-[#191b2e]'
        }`}
      >
        <Building2 className="h-3.5 w-3.5" />
        储备房源
      </button>
      <button
        type="button"
        onClick={() => switchTab('customers')}
        className={`relative inline-flex items-center gap-1.5 whitespace-nowrap py-2.5 text-[13.5px] transition ${
          tab === 'customers'
            ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
            : 'text-[#526077] hover:text-[#191b2e]'
        }`}
      >
        <Users className="h-3.5 w-3.5" />
        储备客源
      </button>
    </div>
  );

  return (
    <AppShell>
      <div className="flex min-h-0 flex-1 flex-col">
      <div className="mw-saas-sheet flex flex-col">
        <h1 className="sr-only">{tab === 'housings' ? '储备房源' : '储备客源'}</h1>

        {tab === 'customers' && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-4">
            {tabButtons}
            <div className="flex flex-wrap items-center gap-2 py-1.5">
              {canBatchCustomerSalesman && (
                <button
                  type="button"
                  onClick={openBatchSalesmanModal}
                  className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
                >
                  <UserCheck className="h-3.5 w-3.5 text-[#245ce5]" />
                  批量修改业务员
                  {selectedCustomerIds.length > 0 && ` (${selectedCustomerIds.length})`}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setProtectModalOpen(true);
                }}
                className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-[#245ce5]" />
                偏好设置
              </button>
              <button
                type="button"
                onClick={() => setRankingModalOpen(true)}
                className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
              >
                <Trophy className="h-3.5 w-3.5 text-[#eb9b12]" />
                数据统计
              </button>
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setNewCustomerOpen(true);
                }}
                className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
              >
                <Plus className="h-3.5 w-3.5" />
                录入求租
              </button>
            </div>
          </div>
        )}

        {tab === 'housings' ? (
          <ReserveHousingTab
            tabButtons={tabButtons}
            canBatchSalesman={canBatchHousingSalesman}
            selectedIds={selectedHousingIds}
            onSelectedIdsChange={setSelectedHousingIds}
            onOpenBatchSalesman={openBatchSalesmanModal}
            onOpenProtectSettings={() => {
              setModalError(null);
              setProtectModalOpen(true);
            }}
            onOpenRankings={() => setRankingModalOpen(true)}
            onRefresh={refreshCrm}
            onNotice={setStatusNotice}
            onError={setErrorMsg}
            errorMessage={errorMsg}
            statusNotice={statusNotice}
            memberMap={memberMap}
            members={members ?? []}
            profileCompanyId={profile?.companyId}
            profileDisplayName={profile?.displayName}
            profileMemberId={profile?.memberId}
            rankings={rankingsData}
          />
        ) : (
          <>
<div className="space-y-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
  <div className="flex flex-wrap items-center gap-2">
    <div className="flex items-center gap-1">
      <span className="text-[#647189]">店面：</span>
      <MwSelect
        aria-label="储备客源店面"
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
      <span className="text-[#647189]">客源归属：</span>
      <MwSelect
        aria-label="客源归属筛选"
        size="xs"
        value={poolFilter}
        onChange={(e) => {
          setPoolFilter(e.target.value);
          setPage(1);
        }}
        className="min-w-[96px]"
      >
        <option value="">全部</option>
        <option value="1">私客</option>
        <option value="2">公客</option>
      </MwSelect>
    </div>
    <div className="flex items-center gap-1">
      <span className="text-[#647189]">客户状态：</span>
      <MwSelect
        aria-label="客户状态筛选"
        size="xs"
        value={clientStateFilter}
        onChange={(e) => {
          setClientStateFilter(e.target.value);
          setPage(1);
        }}
        className="min-w-[100px]"
      >
        <option value="">全部</option>
        <option value="FOLLOWING">有效</option>
        <option value="BOOKED">已定</option>
        <option value="SIGNED">我租</option>
        <option value="LOST">无效</option>
      </MwSelect>
    </div>
    <div className="flex items-center gap-1">
      <span className="text-[#647189]">着急程度：</span>
      <MwSelect
        aria-label="着急程度"
        size="xs"
        value={urgencyFilter}
        onChange={(e) => {
          setUrgencyFilter(e.target.value);
          setPage(1);
        }}
        className="min-w-[96px]"
      >
        <option value="">全部</option>
        <option value="HIGH">着急</option>
        <option value="MEDIUM">一般</option>
        <option value="LOW">不着急</option>
      </MwSelect>
    </div>
    <div className="relative flex items-center">
      <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
      <input
        type="text"
        value={keyword}
        onChange={(e) => {
          setKeyword(e.target.value);
          setPage(1);
        }}
        placeholder="搜客户姓氏 / 电话 / 求租位置"
        className="h-[28px] w-52 rounded-[6px] border border-[#dce4ec] bg-white pl-8 pr-2.5 text-[12px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
      />
    </div>
    <button
      type="button"
      onClick={resetFilters}
      className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
    >
      <RotateCcw className="h-3 w-3" />
      重置
    </button>
  </div>

  <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
    {[
      { k: '', l: '全部' },
      { k: 'join_demand', l: '合租' },
      { k: 'whole_demand', l: '整租' },
      { k: 'buy_demand', l: '求购' },
    ].map((d) => (
      <button
        key={d.k || 'ALL'}
        type="button"
        onClick={() => {
          setDemandTypeFilter(d.k);
          setPage(1);
        }}
        className={`rounded-full border px-2.5 py-0.5 transition ${
          demandTypeFilter === d.k
            ? 'border-[#245ce5]/45 bg-[#e4eeff] font-semibold text-[#185bb1]'
            : 'border-[#dce4ec] bg-white text-[#526077] hover:bg-[#f2f5fb]'
        }`}
      >
        {d.l}
      </button>
    ))}
    <label className="ml-1 inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#dce4ec] bg-white px-2.5 py-0.5 text-[11.5px] text-[#4f5368]">
      <input
        type="checkbox"
        checked={onlyMineFilter}
        onChange={(e) => {
          setOnlyMineFilter(e.target.checked);
          setPage(1);
        }}
      />
      我的客源
    </label>
    {protectRuleData && (
      <span className="ml-auto text-[11px] text-[#647189] tabular-nums">
        私客保护 {protectRuleData.privateProtectDays} 天 · 掉公 {protectRuleData.autoReleasePublicDays} 天 · 上限{' '}
        {protectRuleData.maxPrivateCustomersPerStaff} 人
      </span>
    )}
  </div>
</div>
  <div className="flex min-h-0 flex-1 flex-col">
    <div className="mw-saas-sheet-body">
      <table className="mw-qft-table">
        <thead>
          <tr>
            <th className="w-9 px-3">
              <input
                type="checkbox"
                aria-label="全选当前页储备客源"
                checked={
                  pagedCustomers.length > 0 &&
                  pagedCustomers.every((rc) => selectedCustomerIds.includes(rc.id))
                }
                onChange={(e) =>
                  setSelectedCustomerIds(e.target.checked ? pagedCustomers.map((rc) => rc.id) : [])
                }
              />
            </th>
            <th>店面</th>
            <th>客户姓氏</th>
            <th>联系电话</th>
            <th>求租类型</th>
            <th>客户来源</th>
            <th>业务员</th>
            <th>求租位置</th>
            <th>业务类型</th>
            <th>价格区间（元）</th>
            <th>着急程度</th>
            <th>客源归属</th>
            <th>客户状态</th>
            <th>跟进</th>
            <th className="mw-qft-sticky-right">操作</th>
          </tr>
        </thead>
        <tbody>
          {pagedCustomers.length === 0 ? (
            <tr>
              <td colSpan={15} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                暂无符合条件的储备客源线索
              </td>
            </tr>
          ) : (
            pagedCustomers.map((rc) => {
              const stBadge = CLIENT_STATE_BADGES[rc.clientState] || CLIENT_STATE_BADGES.FOLLOWING;
              const urgencyLabel = rc.urgencyLevel ? URGENCY_LABELS[rc.urgencyLevel] || rc.urgencyLevel : '一般';
              const salesmanName = rc.salesmanMemberId ? memberMap.get(rc.salesmanMemberId) : null;
              const signUrl = `/renting/shared-house?action=registerTenant&reserveCustomerId=${encodeURIComponent(rc.id)}&prefillName=${encodeURIComponent(rc.clientSurname + (rc.salutation || ''))}&channelDicId=${encodeURIComponent(rc.sourceChannelCode || '')}&salesmanMemberId=${encodeURIComponent(rc.salesmanMemberId || '')}`;
              return (
                <tr key={rc.id}>
                  <td className="px-3">
                    <input
                      type="checkbox"
                      aria-label={`选择储备客源 ${rc.clientSurname}`}
                      checked={selectedCustomerIds.includes(rc.id)}
                      onChange={(e) =>
                        setSelectedCustomerIds((prev) =>
                          e.target.checked ? [...prev, rc.id] : prev.filter((id) => id !== rc.id),
                        )
                      }
                    />
                  </td>
                  <td className="text-[#4f5368]">{rc.storeName}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-semibold text-[#191b2e]">
                    {rc.clientSurname}
                    {rc.salutation ? ` ${rc.salutation}` : ''}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189] tabular-nums">{rc.phoneMasked || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className="rounded bg-[#eef4ff] px-2 py-0.5 text-[11px] font-medium text-[#185bb1]">
                      {CRM_DEMAND_TYPE_LABELS[rc.demandTypeCode || 'join_demand'] || '合租求租'}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                    {rc.sourceChannelCode
                      ? CRM_SOURCE_CHANNEL_LABELS[rc.sourceChannelCode] || rc.sourceChannelCode
                      : '自然到访'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-medium text-[#185bb1]">
                    {salesmanName || '未分配'}
                  </td>
                  <td className="max-w-[180px] truncate px-3 py-2 text-[#191b2e]" title={rc.seekRentAddress || ''}>
                    {rc.seekRentAddress || '不限商圈'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                    {rc.businessType ? BUSINESS_TYPE_LABELS[rc.businessType] || rc.businessType : '全业态'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono font-medium text-[#191b2e] tabular-nums">
                    ¥{rc.minMoney || '0'} ~ ¥{rc.maxMoney || '不限'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span
                      className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                        rc.urgencyLevel === 'HIGH'
                          ? 'bg-[#fff1f0] text-[#a43e42]'
                          : 'bg-[#f1f5f9] text-[#526077]'
                      }`}
                    >
                      {urgencyLabel}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className="rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-2 py-0.5 text-[11px] font-medium text-[#475569]">
                      {rc.publicOrPrivate === 1 ? '私客' : '公客'}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className={stBadge.className}>{stBadge.label}</span>
                  </td>
                  <td className="max-w-[200px] truncate px-3 py-2 text-[#647189]" title={rc.followUpLogs?.[0]?.content || ''}>
                    {rc.followUpLogs?.[0]?.content || '—'}
                  </td>
                  <td className="mw-qft-sticky-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setCrmDetailTab('info');
                          setInlineFollowText('');
                          setDetailCustomer(rc);
                        }}
                        className="mw-qft-btn-view"
                      >
                        查看
                      </button>
                      <Link
                        href={signUrl}
                        className="mw-qft-btn-view"
                      >
                        选房签约
                      </Link>
                      <button
                        type="button"
                        onClick={() => {
                          setModalError(null);
                          setFollowNote('');
                          setFollowNextState((rc.clientState as 'FOLLOWING' | 'BOOKED' | 'SIGNED' | 'LOST') || 'FOLLOWING');
                          setFollowCustomerTarget(rc);
                        }}
                        className="mw-qft-btn-view inline-flex items-center gap-1"
                      >
                        <PhoneCall className="h-3 w-3" />
                        跟进
                        {(rc.followUpLogs?.length ?? 0) > 0 && (
                          <span className="rounded-full bg-[#e4eeff] px-1 text-[10px] font-semibold text-[#185bb1]">
                            {rc.followUpLogs?.length}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          setOpenRowMenu({
                            kind: 'customer',
                            id: rc.id,
                            x: Math.min(rect.right - 148, window.innerWidth - 160),
                            y: Math.min(rect.bottom + 6, window.innerHeight - 190),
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
      total={filteredCustomers.length}
      onPageChange={setPage}
      onPageSizeChange={(n) => {
        setPageSize(n);
        setPage(1);
      }}
      leftSummary={
        <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#526077] tabular-nums">
          <span>共 <strong className="text-[#191b2e]">{filteredCustomers.length}</strong> 位储备客源</span>
          <span>私客 {filteredCustomers.filter((c) => c.publicOrPrivate === 1).length}</span>
          <span>公客 {filteredCustomers.filter((c) => c.publicOrPrivate !== 1).length}</span>
          <span className="text-[#a43e42]">紧急 {filteredCustomers.filter((c) => c.urgencyLevel === 'HIGH').length}</span>
          <span className="text-[#9a5b10]">已约看房 {filteredCustomers.filter((c) => c.clientState === 'BOOKED').length}</span>
        </div>
      }
    />
  </div>
          </>
        )}

        {activeCustomerForMenu && openRowMenu && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ left: openRowMenu.x, top: openRowMenu.y }}
            className="mw-popover fixed z-50 w-36 p-1.5 text-[12px]"
          >
            <button
              type="button"
              onClick={() => {
                setOpenRowMenu(null);
                setModalError(null);
                setEditRcForm({
                  clientSurname: activeCustomerForMenu.clientSurname,
                  salutation: activeCustomerForMenu.salutation || '',
                  phone: '',
                  seekRentAddress: activeCustomerForMenu.seekRentAddress || '',
                  businessType: (activeCustomerForMenu.businessType as 'CENTRALIZED' | 'WHOLE' | 'JOINT') || 'JOINT',
                  demandTypeCode: activeCustomerForMenu.demandTypeCode || 'join_demand',
                  sourceChannelCode: activeCustomerForMenu.sourceChannelCode || 'mini_program',
                  minMoney: activeCustomerForMenu.minMoney || '',
                  maxMoney: activeCustomerForMenu.maxMoney || '',
                  urgencyLevel: activeCustomerForMenu.urgencyLevel || 'MEDIUM',
                  publicOrPrivate: activeCustomerForMenu.publicOrPrivate === 2 ? 2 : 1,
                });
                setEditCustomerTarget(activeCustomerForMenu);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
            >
              <Edit3 className="h-3.5 w-3.5 text-[#526077]" />
              编辑资料
            </button>
            <button
              type="button"
              onClick={() => {
                setOpenRowMenu(null);
                void handleCustomerTransition(activeCustomerForMenu, {
                  publicOrPrivate: activeCustomerForMenu.publicOrPrivate === 1 ? 2 : 1,
                });
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
            >
              <ArrowRightLeft className="h-3.5 w-3.5 text-[#526077]" />
              转{activeCustomerForMenu.publicOrPrivate === 1 ? '公客' : '私客'}
            </button>
            <Link
              href="/wechat?tab=viewing"
              onClick={() => setOpenRowMenu(null)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
            >
              <CalendarClock className="h-3.5 w-3.5 text-[#526077]" />
              约看房
            </Link>
            <div className="my-1 border-t border-[#e8eef5]" />
            <button
              type="button"
              onClick={() => {
                setOpenRowMenu(null);
                setModalError(null);
                setDeleteCustomerTarget(activeCustomerForMenu);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除线索
            </button>
          </div>
        )}

        {newCustomerOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateCustomer(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">录入租客求租客源</h3>
              {modalError && <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>}
              <div className="grid grid-cols-3 gap-2">
                <input required placeholder="客户姓氏 *" value={rcForm.clientSurname} onChange={(e) => setRcForm({ ...rcForm, clientSurname: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]" />
                <input placeholder="称谓（先生/女士）" value={rcForm.salutation} onChange={(e) => setRcForm({ ...rcForm, salutation: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]" />
                <input required placeholder="手机号 *" value={rcForm.phone} onChange={(e) => setRcForm({ ...rcForm, phone: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]" />
              </div>
              <input placeholder="意向区域 / 地铁站商圈" value={rcForm.seekRentAddress} onChange={(e) => setRcForm({ ...rcForm, seekRentAddress: e.target.value })} className="h-[36px] w-full rounded border border-[#dce4ec] px-2.5 text-[12px]" />
              <div className="grid grid-cols-2 gap-2">
                <MwSelect
                  size="md"
                  value={rcForm.demandTypeCode}
                  onChange={(e) => setRcForm({ ...rcForm, demandTypeCode: e.target.value })}
                  className="w-full"
                >
                  <option value="join_demand">合租求租</option>
                  <option value="whole_demand">整租求租</option>
                  <option value="buy_demand">买房求购</option>
                </MwSelect>
                <MwSelect
                  size="md"
                  value={rcForm.businessType}
                  onChange={(e) => setRcForm({ ...rcForm, businessType: e.target.value as typeof rcForm.businessType })}
                  className="w-full"
                >
                  <option value="JOINT">合租</option>
                  <option value="WHOLE">整租</option>
                  <option value="CENTRALIZED">集中</option>
                </MwSelect>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <MwSelect
                  size="md"
                  value={rcForm.sourceChannelCode}
                  onChange={(e) => setRcForm({ ...rcForm, sourceChannelCode: e.target.value })}
                  className="w-full"
                >
                  {Object.entries(CRM_SOURCE_CHANNEL_LABELS).map(([k, l]) => (
                    <option key={k} value={k}>
                      来源：{l}
                    </option>
                  ))}
                </MwSelect>
                <MwSelect
                  size="md"
                  value={String(rcForm.publicOrPrivate)}
                  onChange={(e) => setRcForm({ ...rcForm, publicOrPrivate: Number(e.target.value) as 1 | 2 })}
                  className="w-full"
                >
                  <option value="1">私客保护池</option>
                  <option value="2">公客共享池</option>
                </MwSelect>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input placeholder="最低预算 (如 2000)" value={rcForm.minMoney} onChange={(e) => setRcForm({ ...rcForm, minMoney: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]" />
                <input placeholder="最高预算 (如 3000)" value={rcForm.maxMoney} onChange={(e) => setRcForm({ ...rcForm, maxMoney: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]" />
                <MwSelect
                  size="md"
                  value={rcForm.urgencyLevel}
                  onChange={(e) => setRcForm({ ...rcForm, urgencyLevel: e.target.value })}
                  className="w-full"
                >
                  <option value="HIGH">紧急入住</option>
                  <option value="MEDIUM">一般需求</option>
                  <option value="LOW">长期观望</option>
                </MwSelect>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setNewCustomerOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">保存客源</button>
              </div>
            </form>
          </div>
        )}

        {editCustomerTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleEditCustomer(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">修改储备客源</h3>
              {modalError && <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>}
              <div className="grid grid-cols-3 gap-2">
                <input required placeholder="姓氏" value={editRcForm.clientSurname} onChange={(e) => setEditRcForm({ ...editRcForm, clientSurname: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]" />
                <input placeholder="称谓" value={editRcForm.salutation} onChange={(e) => setEditRcForm({ ...editRcForm, salutation: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]" />
                <input placeholder="新手机号(留空不变)" value={editRcForm.phone} onChange={(e) => setEditRcForm({ ...editRcForm, phone: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]" />
              </div>
              <input placeholder="意向区域地址" value={editRcForm.seekRentAddress} onChange={(e) => setEditRcForm({ ...editRcForm, seekRentAddress: e.target.value })} className="h-[36px] w-full rounded border border-[#dce4ec] px-2.5 text-[12px]" />
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <MwSelect
                    size="md"
                    disabled={Boolean(editCustomerTarget)}
                    value={editRcForm.demandTypeCode}
                    onChange={(e) => setEditRcForm({ ...editRcForm, demandTypeCode: e.target.value })}
                    className="w-full cursor-not-allowed bg-[#f4f6fb] text-[#8b8fa3]"
                  >
                    <option value="join_demand">合租求租</option>
                    <option value="whole_demand">整租求租</option>
                    <option value="buy_demand">买房求购</option>
                  </MwSelect>
                  <span className="block text-[10.5px] text-[#8b8fa3]">需求类型创建后暂不支持变更</span>
                </div>
                <MwSelect
                  size="md"
                  value={editRcForm.businessType}
                  onChange={(e) => setEditRcForm({ ...editRcForm, businessType: e.target.value as typeof editRcForm.businessType })}
                  className="w-full"
                >
                  <option value="JOINT">合租</option>
                  <option value="WHOLE">整租</option>
                  <option value="CENTRALIZED">集中</option>
                </MwSelect>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <MwSelect
                    size="md"
                    disabled={Boolean(editCustomerTarget)}
                    value={editRcForm.sourceChannelCode}
                    onChange={(e) => setEditRcForm({ ...editRcForm, sourceChannelCode: e.target.value })}
                    className="w-full cursor-not-allowed bg-[#f4f6fb] text-[#8b8fa3]"
                  >
                    {Object.entries(CRM_SOURCE_CHANNEL_LABELS).map(([k, l]) => (
                      <option key={k} value={k}>
                        来源：{l}
                      </option>
                    ))}
                  </MwSelect>
                  <span className="block text-[10.5px] text-[#8b8fa3]">来源渠道创建后暂不支持变更</span>
                </div>
                <MwSelect
                  size="md"
                  value={String(editRcForm.publicOrPrivate)}
                  onChange={(e) => setEditRcForm({ ...editRcForm, publicOrPrivate: Number(e.target.value) as 1 | 2 })}
                  className="w-full"
                >
                  <option value="1">私客保护池</option>
                  <option value="2">公客共享池</option>
                </MwSelect>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input placeholder="最低预算" value={editRcForm.minMoney} onChange={(e) => setEditRcForm({ ...editRcForm, minMoney: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]" />
                <input placeholder="最高预算" value={editRcForm.maxMoney} onChange={(e) => setEditRcForm({ ...editRcForm, maxMoney: e.target.value })} className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]" />
                <MwSelect
                  size="md"
                  value={editRcForm.urgencyLevel}
                  onChange={(e) => setEditRcForm({ ...editRcForm, urgencyLevel: e.target.value })}
                  className="w-full"
                >
                  <option value="HIGH">紧急入住</option>
                  <option value="MEDIUM">一般需求</option>
                  <option value="LOW">长期观望</option>
                </MwSelect>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditCustomerTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">保存修改</button>
              </div>
            </form>
          </div>
        )}

        {followCustomerTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleSaveCustomerFollowUp(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                客源跟进 — {followCustomerTarget.clientSurname}{followCustomerTarget.salutation || ''}
              </h3>
              {modalError && <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>}
              <div>
                <label className="text-[11.5px] font-medium text-[#526077]">推进客源阶段</label>
                <MwSelect
                  size="md"
                  value={followNextState}
                  onChange={(e) => setFollowNextState(e.target.value as typeof followNextState)}
                  className="mt-1 w-full"
                >
                  <option value="FOLLOWING">跟进中</option>
                  <option value="BOOKED">已约看房</option>
                  <option value="SIGNED">已成交签约</option>
                  <option value="LOST">已流失</option>
                </MwSelect>
              </div>
              <textarea
                required
                rows={3}
                placeholder="填写跟进沟通内容（例如：已推荐两套南向主卧，约明晚19:00带看）..."
                value={followNote}
                onChange={(e) => setFollowNote(e.target.value)}
                className="w-full rounded border border-[#dce4ec] p-2.5 text-[12.5px]"
              />
              <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-2.5 text-[11.5px]">
                <div className="font-semibold text-[#526077]">历史跟进记录 ({followCustomerTarget.followUpLogs?.length ?? 0})</div>
                {(!followCustomerTarget.followUpLogs || followCustomerTarget.followUpLogs.length === 0) && (
                  <div className="text-[#8b8fa3]">暂无历史跟进记录</div>
                )}
                {followCustomerTarget.followUpLogs?.map((log) => (
                  <div key={log.id} className="rounded bg-white px-2.5 py-1.5 border border-[#dce4ec]/70">
                    <div className="text-[#191b2e]">{log.content}</div>
                    <div className="mt-0.5 text-[10px] text-[#8b8fa3]">{log.actorName} · {new Date(log.createdAt).toLocaleString('zh-CN')}</div>
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setFollowCustomerTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">保存跟进</button>
              </div>
            </form>
          </div>
        )}

        <MwConfirmDialog
          open={Boolean(deleteCustomerTarget)}
          title="删除储备客源确认"
          description={`确认移除储备客源「${deleteCustomerTarget ? `${deleteCustomerTarget.clientSurname}${deleteCustomerTarget.salutation || ''}` : ''}」吗？`}
          confirmText="确认删除"
          loading={deleting}
          error={modalError}
          onConfirm={handleDeleteCustomer}
          onCancel={() => setDeleteCustomerTarget(null)}
        />

        {protectModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleSaveProtectRules(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl text-[12.5px]">
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">偏好设置</h3>
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[#526077]">私客保护期 (天)</span>
                  <input
                    type="number"
                    min={1}
                    value={protectForm.privateProtectDays}
                    onChange={(e) => setProtectForm({ ...protectForm, privateProtectDays: Number(e.target.value || 15) })}
                    className="h-[34px] w-full rounded border border-[#dce4ec] px-2.5 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#526077]">超时未跟进掉公天数</span>
                  <input
                    type="number"
                    min={1}
                    value={protectForm.autoReleasePublicDays}
                    onChange={(e) => setProtectForm({ ...protectForm, autoReleasePublicDays: Number(e.target.value || 30) })}
                    className="h-[34px] w-full rounded border border-[#dce4ec] px-2.5 font-mono"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[#526077]">单员工最大私客上限 (人)</span>
                <input
                  type="number"
                  min={1}
                  value={protectForm.maxPrivateCustomersPerStaff}
                  onChange={(e) =>
                    setProtectForm({ ...protectForm, maxPrivateCustomersPerStaff: Number(e.target.value || 50) })
                  }
                  className="h-[34px] w-full rounded border border-[#dce4ec] px-2.5 font-mono"
                />
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={protectForm.reserveHousingRequireAudit}
                  onChange={(e) => setProtectForm({ ...protectForm, reserveHousingRequireAudit: e.target.checked })}
                />
                <span>储备房源转正式房源前强制走拿房审批流</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={protectForm.preventDuplicatePhone}
                  onChange={(e) => setProtectForm({ ...protectForm, preventDuplicatePhone: e.target.checked })}
                />
                <span>启用手机号盲索引跨门店撞单查重提醒</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setProtectModalOpen(false)} className="mw-btn-secondary px-3.5 py-2">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 font-medium">保存规则</button>
              </div>
            </form>
          </div>
        )}
      </div>

      {/* Ranking Modal */}
      {rankingModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div className="w-full max-w-lg space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2.5">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[#191b2e]">
                <Trophy className="h-4 w-4 text-[#eb9b12]" />
                <span>本月录房 / 录客排行榜</span>
                <span className="rounded bg-[#eef4ff] px-1.5 py-0.5 text-[10.5px] font-normal text-[#185bb1]">实时积分</span>
              </div>
              <button
                type="button"
                aria-label="关闭排行榜弹窗"
                onClick={() => setRankingModalOpen(false)}
                className="rounded p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-[12px]">
              <div className="rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                <div className="text-[#647189]">在池储备房</div>
                <div className="mt-0.5 font-mono text-[18px] font-semibold text-[#191b2e]">
                  {rankingsData?.summary.totalReserveHousings ?? 0}
                </div>
              </div>
              <div className="rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                <div className="text-[#647189]">已签约转化</div>
                <div className="mt-0.5 font-mono text-[18px] font-semibold text-[#216c54]">
                  {rankingsData?.summary.signedCustomers ?? 0}
                </div>
              </div>
            </div>
            <div className="max-h-72 space-y-2 overflow-y-auto">
              {(rankingsData?.rankings ?? []).slice(0, 10).map((r, idx) => (
                <div
                  key={r.memberId}
                  className="flex items-center justify-between rounded-[10px] border border-[#edf1f7] bg-[#fbfcfe] px-3 py-2 text-[12px]"
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10.5px] font-bold ${
                        idx === 0
                          ? 'bg-[#fef7ec] text-[#9a5b10]'
                          : idx === 1
                            ? 'bg-[#eef4ff] text-[#185bb1]'
                            : 'bg-[#f1f5f9] text-[#647189]'
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <div>
                      <div className="font-medium text-[#191b2e]">{r.displayName}</div>
                      <div className="text-[11px] text-[#8b8fa3]">
                        {r.storeName} · 录房{r.reserveHousingCount}/客{r.reserveCustomerCount}
                      </div>
                    </div>
                  </div>
                  <div className="text-right font-mono font-semibold text-[#245ce5]">{r.score}分</div>
                </div>
              ))}
            </div>
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setRankingModalOpen(false)}
                className="mw-btn-secondary px-4 py-1.5 text-[12px]"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
      {/* 储备客源线索 QftDetailModal */}
      <QftDetailModal
        open={Boolean(detailCustomer)}
        title={`储备客源档案 · ${detailCustomer?.clientSurname || ''}${detailCustomer?.salutation || ''}`}
        subtitle={`${detailCustomer?.storeName || ''} · ${detailCustomer?.seekRentAddress || '不限意向商圈'}`}
        badges={
          detailCustomer
            ? [
                {
                  label: detailCustomer.publicOrPrivate === 1 ? '私客' : '公客',
                  className: 'rounded-full border border-[#dce4ec] bg-[#f8fafc] px-2.5 py-0.5 text-[11px] text-[#475569]',
                },
                {
                  label: (CLIENT_STATE_BADGES[detailCustomer.clientState] || CLIENT_STATE_BADGES.FOLLOWING).label,
                  className: (CLIENT_STATE_BADGES[detailCustomer.clientState] || CLIENT_STATE_BADGES.FOLLOWING).className,
                },
              ]
            : []
        }
        headerActions={
          detailCustomer && (
            <Link
              href={`/renting/shared-house?action=registerTenant&reserveCustomerId=${encodeURIComponent(detailCustomer.id)}&prefillName=${encodeURIComponent(detailCustomer.clientSurname + (detailCustomer.salutation || ''))}&channelDicId=${encodeURIComponent(detailCustomer.sourceChannelCode || '')}&salesmanMemberId=${encodeURIComponent(detailCustomer.salesmanMemberId || '')}`}
              className="mw-btn-primary px-3 py-1.5 text-[12px] font-medium"
            >
              带客选房签约
            </Link>
          )
        }
        tabs={[
          { key: 'info', label: '客源意向档案' },
          { key: 'followups', label: '跟进记录', count: detailCustomer?.followUpLogs?.length ?? 0 },
        ]}
        activeTab={crmDetailTab}
        onTabChange={(k) => setCrmDetailTab(k as typeof crmDetailTab)}
        rightRail={
          detailCustomer && (
            <div className="space-y-3 text-[12px]">
              <div className="rounded-lg border border-[#e2e8f0] bg-white p-3 space-y-1.5 text-[#475569]">
                <div className="font-semibold text-[#191b2e]">客户需求概况</div>
                <div className="flex justify-between">
                  <span>预算范围</span>
                  <span className="font-mono font-semibold text-[#191b2e]">
                    ¥{detailCustomer.minMoney || '0'} ~ ¥{detailCustomer.maxMoney || '不限'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>着急程度</span>
                  <span className="text-[#a43e42]">
                    {detailCustomer.urgencyLevel ? URGENCY_LABELS[detailCustomer.urgencyLevel] || detailCustomer.urgencyLevel : '一般'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>业务业态</span>
                  <span className="text-[#191b2e]">
                    {detailCustomer.businessType ? BUSINESS_TYPE_LABELS[detailCustomer.businessType] || detailCustomer.businessType : '全业态'}
                  </span>
                </div>
              </div>
            </div>
          )
        }
        onClose={() => setDetailCustomer(null)}
      >
        {detailCustomer && crmDetailTab === 'info' && (
          <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
            <div>
              <span className="text-[#647189]">客户称谓：</span>
              <strong className="text-[#191b2e]">
                {detailCustomer.clientSurname}
                {detailCustomer.salutation ? ` ${detailCustomer.salutation}` : ''}
              </strong>
            </div>
            <div>
              <span className="text-[#647189]">联系电话：</span>
              <span className="font-mono text-[#191b2e]">{detailCustomer.phoneMasked || '—'}</span>
            </div>
            <div>
              <span className="text-[#647189]">需求类型：</span>
              <span className="text-[#191b2e]">
                {detailCustomer.demandTypeCode === 'buy_demand'
                  ? '买房求购'
                  : detailCustomer.demandTypeCode === 'whole_demand'
                    ? '整租求租'
                    : '合租求租'}
              </span>
            </div>
            <div>
              <span className="text-[#647189]">意向区域/商圈：</span>
              <span className="text-[#191b2e]">{detailCustomer.seekRentAddress || '不限商圈'}</span>
            </div>
            <div>
              <span className="text-[#647189]">归属门店：</span>
              <span className="text-[#191b2e]">{detailCustomer.storeName}</span>
            </div>
            <div>
              <span className="text-[#647189]">来源渠道：</span>
              <span className="text-[#191b2e]">
                {detailCustomer.sourceChannelCode
                  ? CRM_SOURCE_CHANNEL_LABELS[detailCustomer.sourceChannelCode] || detailCustomer.sourceChannelCode
                  : '自然到访'}
              </span>
            </div>
            <div>
              <span className="text-[#647189]">归属业务员：</span>
              <span className="font-medium text-[#185bb1]">
                {detailCustomer.salesmanMemberId ? memberMap.get(detailCustomer.salesmanMemberId) || '已指派' : '未分配'}
              </span>
            </div>
            <div>
              <span className="text-[#647189]">最近跟进时间：</span>
              <span className="font-mono text-[#191b2e]">
                {detailCustomer.followUpAt ? detailCustomer.followUpAt.slice(0, 16).replace('T', ' ') : '—'}
              </span>
            </div>
          </div>
        )}
        {detailCustomer && crmDetailTab === 'followups' && (
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!inlineFollowText.trim()) return;
                setInlineFollowSaving(true);
                try {
                  await apiRequest(`/api/v1/crm/reserve-customers/${detailCustomer.id}`, {
                    method: 'PATCH',
                    body: {
                      clientState: detailCustomer.clientState,
                      followUpNow: true,
                      followUpNote: inlineFollowText.trim(),
                    },
                  });
                  const newEntry: FollowUpLogEntry = {
                    id: String(Date.now()),
                    content: inlineFollowText.trim(),
                    actorName: profile?.displayName || '我',
                    createdAt: new Date().toISOString(),
                  };
                  setDetailCustomer((prev) =>
                    prev ? { ...prev, followUpLogs: [newEntry, ...(prev.followUpLogs || [])] } : null,
                  );
                  setInlineFollowText('');
                  setStatusNotice('已追加客源跟进记录');
                  await refreshCrm();
                } catch (err) {
                  setErrorMsg((err as Error).message);
                } finally {
                  setInlineFollowSaving(false);
                }
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={inlineFollowText}
                onChange={(e) => setInlineFollowText(e.target.value)}
                placeholder="输入带看/意向跟进纪要..."
                className="flex-1 rounded-[8px] border border-[#dce4ec] px-3 py-1.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
              />
              <button type="submit" disabled={inlineFollowSaving} className="mw-btn-primary px-3 py-1.5 text-[12px] font-medium">
                {inlineFollowSaving ? '提交中...' : '新增跟进'}
              </button>
            </form>
            <div className="space-y-2">
              {(!detailCustomer.followUpLogs || detailCustomer.followUpLogs.length === 0) ? (
                <div className="rounded-lg border border-dashed border-[#dce4ec] p-6 text-center text-[12px] text-[#8b8fa3]">
                  暂无历史跟进记录
                </div>
              ) : (
                detailCustomer.followUpLogs.map((log) => (
                  <div key={log.id} className="rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-2.5 text-[12px]">
                    <div className="flex justify-between text-[#647189]">
                      <strong className="text-[#191b2e]">{log.actorName}</strong>
                      <span className="font-mono">{log.createdAt.slice(0, 16).replace('T', ' ')}</span>
                    </div>
                    <div className="mt-1 text-[#334155]">{log.content}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </QftDetailModal>
      {/* Batch Change Salesman Modal */}
      {batchSalesmanOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form
            onSubmit={(e) => void handleSubmitBatchSalesman(e)}
            className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">
                批量修改{tab === 'housings' ? '储备房源' : '储备客源'}业务员
              </h3>
              <button type="button" onClick={() => setBatchSalesmanOpen(false)} className="rounded p-1 text-[#8b8fa3]">
                <X className="h-4 w-4" />
              </button>
            </div>

            {modalError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                {modalError}
              </div>
            )}

            <div className="rounded-[10px] border border-[#bfd6ff] bg-[#e4eeff]/50 px-3 py-2 text-[12px] text-[#185bb1] tabular-nums">
              当前已勾选 <strong>{tab === 'housings' ? selectedHousingIds.length : selectedCustomerIds.length}</strong>{' '}
              条记录；若未勾选则自动选中当前列表中所选「原业务员」的全部线索。
            </div>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">原业务员（选填，未勾选时按当前列表该业务员线索转移）</span>
              <MwSelect
                size="sm"
                value={batchSalesmanForm.oldSalesmanMemberId}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, oldSalesmanMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">不限原业务员（按勾选 ID 转移）</option>
                {(members ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} {m.positionName ? `(${m.positionName})` : ''}
                  </option>
                ))}
              </MwSelect>
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">目标新业务员 *</span>
              <MwSelect
                size="sm"
                value={batchSalesmanForm.newSalesmanMemberId}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, newSalesmanMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">请选择新业务员</option>
                {(members ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} {m.positionName ? `(${m.positionName})` : ''}
                  </option>
                ))}
              </MwSelect>
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">目标跟进人（选填，留空跟随新业务员）</span>
              <MwSelect
                size="sm"
                value={batchSalesmanForm.newFollowerMemberId}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, newFollowerMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">跟随新业务员</option>
                {(members ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </MwSelect>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setBatchSalesmanOpen(false)} className="mw-btn mw-btn-outline">
                取消
              </button>
              <button type="submit" disabled={batchSalesmanSaving} className="mw-btn mw-btn-primary">
                {batchSalesmanSaving ? '转移中...' : '确认批量修改'}
              </button>
            </div>
          </form>
        </div>
      )}
      </div>
    </AppShell>
  );
}

export default function CrmPage() {
  return (
    <Suspense fallback={<div className="mw-workspace-bg min-h-screen p-8 text-sm text-[#647189]">正在加载储备与客源 CRM...</div>}>
      <CrmContent />
    </Suspense>
  );
}

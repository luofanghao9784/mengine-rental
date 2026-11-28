'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  CalendarClock,
  ChevronDown,
  Download,
  Edit3,
  HelpCircle,
  ListChecks,
  PhoneCall,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Trophy,
  UserCheck,
  X,
} from 'lucide-react';
import { RESERVE_CUSTOMER_PURPOSE_OPTIONS } from '@mengine/contracts';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { useWorkStores } from '@/lib/work-stores';
import type { FollowUpLogEntry, ReserveCustomerRow } from './crm-types';
import {
  BUSINESS_TYPE_LABELS,
  CLIENT_STATE_BADGES,
  CRM_SOURCE_CHANNEL_LABELS,
  URGENCY_LABELS,
} from '@/lib/labels';
import { ReserveCustomerFormModal } from './reserve-customer-form-modal';
import {
  RESERVE_CUSTOMER_BUY_CREATE_PENDING,
  RESERVE_CUSTOMER_COLUMN_LABELS,
  RESERVE_CUSTOMER_EMPTY_TEXT,
  RESERVE_CUSTOMER_LIST_CUSTOMIZE_PENDING,
  RESERVE_CUSTOMER_MORE_FILTERS_PENDING,
  RESERVE_CUSTOMER_SCOPE_TABS,
  RESERVE_CUSTOMER_STATE_OPTIONS,
  RESERVE_CUSTOMER_STATE_PENDING,
  RESERVE_CUSTOMER_USER_GUIDE_PENDING,
  formatReserveCustomerRange,
  formatReserveCustomerRecordRange,
  reserveCustomerRentScopeLabel,
  type ReserveCustomerScopeTab,
} from './reserve-customer-columns';
import {
  RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT,
  RESERVE_CUSTOMER_EXPORT_ENDPOINT,
  buildBatchSalesmanBody,
  buildReserveCustomerFollowUpBody,
  buildReserveCustomerInlineFollowUpBody,
  buildReserveCustomerQftCreateBody,
  buildReserveCustomerQftEditBody,
  buildReserveCustomerQftListQuery,
  captureReserveCustomerEditBaseline,
  createEmptyReserveCustomerQftForm,
  validateReserveCustomerQftCreateForm,
  type ReserveCustomerQftFormValues,
} from './reserve-customer-requests';

export interface CrmProtectRuleData {
  privateProtectDays: number;
  autoReleasePublicDays: number;
  maxPrivateCustomersPerStaff: number;
  reserveHousingRequireAudit: boolean;
  preventDuplicatePhone: boolean;
}

export interface ReserveCustomerTabProps {
  tabButtons: React.ReactNode;
  canBatchSalesman: boolean;
  onOpenProtectSettings: () => void;
  onOpenRankings: () => void;
  onRefresh: () => Promise<void>;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  errorMessage?: string | null;
  statusNotice?: string | null;
  memberMap: Map<string, string>;
  members: Array<{ id: string; displayName: string; positionName?: string }>;
  profileCompanyId: string | undefined;
  profileDisplayName: string | undefined;
  profileMemberId: string | undefined;
  protectRuleData: CrmProtectRuleData | undefined;
}

export function ReserveCustomerTab({
  tabButtons,
  canBatchSalesman,
  onOpenProtectSettings,
  onOpenRankings,
  onRefresh,
  onNotice,
  onError,
  errorMessage,
  statusNotice,
  memberMap,
  members,
  profileCompanyId,
  profileDisplayName,
  profileMemberId,
  protectRuleData,
}: ReserveCustomerTabProps) {
  const [scopeTab, setScopeTab] = useState<ReserveCustomerScopeTab>('RENT');
  const [storeFilter, setStoreFilter] = useState<string>('');
  const [groupFilter, setGroupFilter] = useState<string>('');
  const [purposeFilter, setPurposeFilter] = useState<string>('');
  const [clientStateFilter, setClientStateFilter] = useState<string>('');
  const [surnameInput, setSurnameInput] = useState<string>('');
  const [surnameFilter, setSurnameFilter] = useState<string>('');
  const [expandedFiltersOpen, setExpandedFiltersOpen] = useState(false);
  const [toolNotice, setToolNotice] = useState<string | null>(null);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [openRowMenu, setOpenRowMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [formState, setFormState] = useState<ReserveCustomerQftFormValues>(() => createEmptyReserveCustomerQftForm());
  const [editingCustomer, setEditingCustomer] = useState<ReserveCustomerRow | null>(null);
  const [editFormBaseline, setEditFormBaseline] = useState<ReserveCustomerQftFormValues | null>(null);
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

  const listQuery = buildReserveCustomerQftListQuery({
    scopeTab,
    storeId: storeFilter,
    groupId: groupFilter,
    purposeCode: purposeFilter,
    clientState: clientStateFilter,
    clientSurname: surnameFilter,
  });

  const { data: customers } = useQuery({
    queryKey: ['reserve-customers', profileCompanyId, listQuery],
    enabled: Boolean(profileCompanyId),
    queryFn: async () =>
      (await apiRequest<ReserveCustomerRow[]>(`/api/v1/crm/reserve-customers?${listQuery}`)).data,
  });

  const filteredCustomers = useMemo(() => customers || [], [customers]);

  const pagedCustomers = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredCustomers.slice(start, start + pageSize);
  }, [filteredCustomers, page, pageSize]);

  const resetFilters = () => {
    setStoreFilter('');
    setGroupFilter('');
    setPurposeFilter('');
    setClientStateFilter('');
    setSurnameInput('');
    setSurnameFilter('');
    setPage(1);
  };

  const switchScopeTab = (next: ReserveCustomerScopeTab) => {
    setScopeTab(next);
    setSelectedCustomerIds([]);
    setPage(1);
  };

  const { data: stores } = useWorkStores();

  const { data: groups } = useQuery({
    queryKey: ['crm-store-groups', profileCompanyId, formOpen ? formState.storeId : storeFilter],
    enabled: Boolean(profileCompanyId),
    queryFn: async () => {
      const storeId = formOpen ? formState.storeId : storeFilter;
      const p = new URLSearchParams();
      if (storeId) p.set('storeId', storeId);
      const qs = p.toString();
      return (await apiRequest<Array<{ id: string; groupName: string }>>(`/api/v1/org/groups${qs ? `?${qs}` : ''}`)).data;
    },
  });

  const openCreateForm = () => {
    if (scopeTab === 'BUY') return;
    setModalError(null);
    setFormMode('create');
    setEditingCustomer(null);
    setEditFormBaseline(null);
    setFormState(
      createEmptyReserveCustomerQftForm({
        storeId: storeFilter || stores?.[0]?.id || '',
        salesmanMemberId: profileMemberId ?? '',
      }),
    );
    setFormOpen(true);
  };

  const openEditForm = (rc: ReserveCustomerRow) => {
    setModalError(null);
    setFormMode('edit');
    setEditingCustomer(rc);
    const baseline = captureReserveCustomerEditBaseline(rc);
    setEditFormBaseline(baseline);
    setFormState(baseline);
    setFormOpen(true);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    onError('');
    if (formMode === 'create') {
      const invalid = validateReserveCustomerQftCreateForm(formState);
      if (invalid) {
        setModalError(invalid);
        return;
      }
    }
    setSaving(true);
    try {
      if (formMode === 'create') {
        await apiRequest('/api/v1/crm/reserve-customers', {
          method: 'POST',
          body: buildReserveCustomerQftCreateBody(formState),
        });
        onNotice('已录入储备租客求租线索');
      } else if (editingCustomer && editFormBaseline) {
        await apiRequest(`/api/v1/crm/reserve-customers/${editingCustomer.id}`, {
          method: 'PATCH',
          body: buildReserveCustomerQftEditBody(formState, editFormBaseline),
        });
        onNotice('已保存储备客源信息');
      }
      setFormOpen(false);
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async () => {
    setToolNotice(null);
    try {
      await apiDownloadFile(`${RESERVE_CUSTOMER_EXPORT_ENDPOINT}?${listQuery}`, '储备客源.xlsx');
      onNotice('已导出客源，范围与列表一致');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const handleSaveCustomerFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!followCustomerTarget || !followNote.trim()) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-customers/${followCustomerTarget.id}`, { method: 'PATCH', body: buildReserveCustomerFollowUpBody(followNextState, followNote) });
      setFollowCustomerTarget(null);
      setFollowNote('');
      onNotice(`已记录客源 ${followCustomerTarget.clientSurname}${followCustomerTarget.salutation || ''} 跟进记录`);
      await onRefresh();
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
      onNotice('已删除该储备客源线索');
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const handleCustomerTransition = async (rc: ReserveCustomerRow, patch: { clientState?: string; publicOrPrivate?: number; followUpNow?: boolean }) => {
    onError('');
    try {
      await apiRequest(`/api/v1/crm/reserve-customers/${rc.id}`, { method: 'PATCH', body: patch });
      onNotice(`已更新客源 ${rc.clientSurname}${rc.salutation || ''} 状态`);
      await onRefresh();
    } catch (err) {
      onError((err as Error).message);
    }
  };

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
      const res = await apiRequest<{ updatedCount: number }>(RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT, {
        method: 'POST',
        body: buildBatchSalesmanBody({
          targetType: 'RESERVE_CUSTOMER',
          ids,
          ...(batchSalesmanForm.oldSalesmanMemberId
            ? { oldSalesmanMemberId: batchSalesmanForm.oldSalesmanMemberId }
            : {}),
          newSalesmanMemberId: batchSalesmanForm.newSalesmanMemberId,
          ...(batchSalesmanForm.newFollowerMemberId
            ? { newFollowerMemberId: batchSalesmanForm.newFollowerMemberId }
            : {}),
        }),
      });
      setBatchSalesmanOpen(false);
      setSelectedCustomerIds([]);
      onNotice(`批量修改业务员成功：已转移 ${res.data.updatedCount} 条储备客源`);
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setBatchSalesmanSaving(false);
    }
  };

  const activeCustomerForMenu = openRowMenu ? filteredCustomers.find((r) => r.id === openRowMenu.id) || null : null;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-4">
        {tabButtons}
        <div className="flex flex-wrap items-center gap-2 py-1.5">
          {canBatchSalesman && (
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
              onOpenProtectSettings();
            }}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#245ce5]" />
            偏好设置
          </button>
          <button
            type="button"
            onClick={() => onOpenRankings()}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <Trophy className="h-3.5 w-3.5 text-[#eb9b12]" />
            数据统计
          </button>
          <button
            type="button"
            onClick={() => setToolNotice(RESERVE_CUSTOMER_LIST_CUSTOMIZE_PENDING)}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#245ce5]" />
            列表自定义
            <span className="rounded bg-[#eef4ff] px-1 text-[10px] text-[#185bb1]">待采集</span>
          </button>
          <button
            type="button"
            onClick={() => setToolNotice(RESERVE_CUSTOMER_USER_GUIDE_PENDING)}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <HelpCircle className="h-3.5 w-3.5 text-[#245ce5]" />
            使用说明
            <span className="rounded bg-[#eef4ff] px-1 text-[10px] text-[#185bb1]">待采集</span>
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            disabled={scopeTab === 'BUY'}
            title={scopeTab === 'BUY' ? RESERVE_CUSTOMER_BUY_CREATE_PENDING : undefined}
            className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            录入求租
            {scopeTab === 'BUY' && <span className="rounded bg-white/25 px-1 text-[10px]">待采集</span>}
          </button>
        </div>
      </div>
      {errorMessage && (
        <div className="mx-4 mt-2.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">{errorMessage}</div>
      )}
      {statusNotice && (
        <div className="mx-4 mt-2.5 rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">{statusNotice}</div>
      )}
      <div className="space-y-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="客源范围">
          {RESERVE_CUSTOMER_SCOPE_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={scopeTab === t.key}
              onClick={() => switchScopeTab(t.key)}
              className={`rounded-full border px-3 py-0.5 text-[12px] transition ${
                scopeTab === t.key
                  ? 'border-[#245ce5]/45 bg-[#e4eeff] font-semibold text-[#185bb1]'
                  : 'border-[#dce4ec] bg-white text-[#526077] hover:bg-[#f2f5fb]'
              }`}
            >
              {t.label}
            </button>
          ))}
          <span className="text-[10.5px] text-[#8b8fa3]">我的客源 = 业务员或跟进人是当前用户</span>
          {protectRuleData && (
            <span className="ml-auto text-[11px] text-[#647189] tabular-nums">
              私客保护 {protectRuleData.privateProtectDays} 天 · 掉公 {protectRuleData.autoReleasePublicDays} 天 · 上限{' '}
              {protectRuleData.maxPrivateCustomersPerStaff} 人
            </span>
          )}
        </div>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setSurnameFilter(surnameInput.trim());
            setPage(1);
          }}
        >
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">店面：</span>
            <MwSelect
              aria-label="储备客源店面"
              size="xs"
              value={storeFilter}
              onChange={(e) => {
                setStoreFilter(e.target.value);
                setGroupFilter('');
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
            <MwSelect
              aria-label="储备客源分组"
              size="xs"
              value={groupFilter}
              onChange={(e) => {
                setGroupFilter(e.target.value);
                setPage(1);
              }}
              className="min-w-[104px]"
            >
              <option value="">全部分组</option>
              {(groups || []).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.groupName}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">租赁用途：</span>
            <MwSelect
              aria-label="租赁用途筛选"
              size="xs"
              value={purposeFilter}
              onChange={(e) => {
                setPurposeFilter(e.target.value);
                setPage(1);
              }}
              className="min-w-[96px]"
            >
              <option value="">全部</option>
              {RESERVE_CUSTOMER_PURPOSE_OPTIONS.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]" title={RESERVE_CUSTOMER_STATE_PENDING}>
              客户状态：
            </span>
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
              {RESERVE_CUSTOMER_STATE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">客户姓氏：</span>
            <input
              type="text"
              aria-label="客户姓氏筛选"
              value={surnameInput}
              onChange={(e) => setSurnameInput(e.target.value)}
              className="h-[28px] w-28 rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
            />
          </div>
          <button type="submit" className="mw-btn-primary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]">
            <Search className="h-3 w-3" />
            搜索
          </button>
          <button
            type="button"
            onClick={() => {
              resetFilters();
            }}
            className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
          >
            <RotateCcw className="h-3 w-3" />
            重置
          </button>
          <button
            type="button"
            aria-expanded={expandedFiltersOpen}
            onClick={() => setExpandedFiltersOpen((v) => !v)}
            className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
          >
            <ListChecks className="h-3 w-3" />
            更多
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            className="inline-flex h-[28px] items-center gap-1 rounded-[6px] bg-[#1f9d6b] px-2.5 text-[12px] font-medium text-white hover:bg-[#188257]"
          >
            <Download className="h-3 w-3" />
            导出客源
          </button>
        </form>
        {expandedFiltersOpen && (
          <div className="rounded-[8px] border border-dashed border-[#dce4ec] bg-white px-3 py-2 text-[11.5px] text-[#8b8fa3]">
            {RESERVE_CUSTOMER_MORE_FILTERS_PENDING}
          </div>
        )}
        {toolNotice && (
          <div className="rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[11.5px] text-[#9a5b10]">{toolNotice}</div>
        )}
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
                {RESERVE_CUSTOMER_COLUMN_LABELS.map((label) => (
                  <th key={label} className={label === '其他操作' ? 'mw-qft-sticky-right' : undefined}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pagedCustomers.length === 0 ? (
                <tr>
                  <td
                    colSpan={RESERVE_CUSTOMER_COLUMN_LABELS.length + 1}
                    className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]"
                  >
                    {RESERVE_CUSTOMER_EMPTY_TEXT}
                  </td>
                </tr>
              ) : (
                pagedCustomers.map((rc) => {
                  const stBadge = CLIENT_STATE_BADGES[rc.clientState] || CLIENT_STATE_BADGES.FOLLOWING;
                  const urgencyLabel = rc.urgencyLevel ? URGENCY_LABELS[rc.urgencyLevel] || rc.urgencyLevel : '一般';
                  const salesmanName =
                    rc.salesmanName ?? (rc.salesmanMemberId ? memberMap.get(rc.salesmanMemberId) : null);
                  const followCount = rc.followUpCount ?? rc.followUpLogs?.length ?? 0;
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
                      <td className="max-w-[180px] truncate px-3 py-2 text-[#191b2e]" title={rc.seekRentAddress || ''}>
                        {rc.seekRentAddress || '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                        {rc.rentTypeLabel ?? reserveCustomerRentScopeLabel(rc.rentScope)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rc.layoutLabel || rc.layoutRooms || '—'}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-[#191b2e] tabular-nums">
                        {formatReserveCustomerRange(rc.minArea, rc.maxArea) ?? '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono font-medium text-[#191b2e] tabular-nums">
                        {formatReserveCustomerRange(rc.minMoney, rc.maxMoney) ?? '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                        {rc.sourceChannelLabel ??
                          (rc.sourceChannelCode
                            ? CRM_SOURCE_CHANNEL_LABELS[rc.sourceChannelCode] || rc.sourceChannelCode
                            : '全部')}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rc.purposeLabel || rc.purposeCode || '—'}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-[#185bb1]">
                        {salesmanName || '未分配'}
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
                      <td
                        className="whitespace-nowrap px-3 py-2 text-[#647189]"
                        title={rc.followUpLogs?.[0]?.content || ''}
                      >
                        {followCount} 次
                        {rc.followUpAt ? ` · ${rc.followUpAt.slice(0, 10)}` : ''}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <span className={stBadge.className}>{stBadge.label}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rc.dataSource || '手动录入'}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rc.createdByName || '-'}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189] tabular-nums">
                        {rc.createdAt ? rc.createdAt.slice(0, 16).replace('T', ' ') : '—'}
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
                          <Link href={signUrl} className="mw-qft-btn-view">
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
                            {followCount > 0 && (
                              <span className="rounded-full bg-[#e4eeff] px-1 text-[10px] font-semibold text-[#185bb1]">
                                {followCount}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setOpenRowMenu({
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
          rightMeta={formatReserveCustomerRecordRange(page, pageSize, filteredCustomers.length)}
          leftSummary={
            <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#526077] tabular-nums">
              <span>共 <strong className="text-[#191b2e]">{filteredCustomers.length}</strong> 位储备客源</span>
              <span>私客 {filteredCustomers.filter((c) => c.publicOrPrivate === 1).length}</span>
              <span>公客 {filteredCustomers.filter((c) => c.publicOrPrivate !== 1).length}</span>
              <span className="text-[#a43e42]">着急 {filteredCustomers.filter((c) => c.urgencyLevel === 'HIGH').length}</span>
              <span className="text-[#9a5b10]">已约看房 {filteredCustomers.filter((c) => c.clientState === 'BOOKED').length}</span>
            </div>
          }
        />
      </div>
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
                openEditForm(activeCustomerForMenu);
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

        <ReserveCustomerFormModal
          open={formOpen}
          mode={formMode}
          form={formState}
          editBaselineRentScope={editFormBaseline?.rentScope}
          onFormChange={setFormState}
          stores={stores ?? []}
          groups={groups ?? []}
          members={members}
          saving={saving}
          error={modalError}
          onSubmit={(e) => void handleSubmitForm(e)}
          onClose={() => setFormOpen(false)}
        />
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
        )}        <MwConfirmDialog
          open={Boolean(deleteCustomerTarget)}
          title="删除储备客源确认"
          description={`确认移除储备客源「${deleteCustomerTarget ? `${deleteCustomerTarget.clientSurname}${deleteCustomerTarget.salutation || ''}` : ''}」吗？`}
          confirmText="确认删除"
          loading={deleting}
          error={modalError}
          onConfirm={handleDeleteCustomer}
          onCancel={() => setDeleteCustomerTarget(null)}
        />      {/* 储备客源线索 QftDetailModal */}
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
                {detailCustomer.demandKind === 'BUY'
                  ? '求购'
                  : `求租 · ${reserveCustomerRentScopeLabel(detailCustomer.rentScope)}${detailCustomer.layoutRooms ? ` · ${detailCustomer.layoutRooms}` : ''}`}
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
                    body: buildReserveCustomerInlineFollowUpBody(detailCustomer.clientState, inlineFollowText),
                  });
                  const newEntry: FollowUpLogEntry = {
                    id: String(Date.now()),
                    content: inlineFollowText.trim(),
                    actorName: profileDisplayName || '我',
                    createdAt: new Date().toISOString(),
                  };
                  setDetailCustomer((prev) =>
                    prev ? { ...prev, followUpLogs: [newEntry, ...(prev.followUpLogs || [])] } : null,
                  );
                  setInlineFollowText('');
                  onNotice('已追加客源跟进记录');
                  await onRefresh();
                } catch (err) {
                  onError((err as Error).message);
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
      {batchSalesmanOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form
            onSubmit={(e) => void handleSubmitBatchSalesman(e)}
            className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">批量修改储备客源业务员</h3>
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
              当前已勾选 <strong>{selectedCustomerIds.length}</strong>{' '}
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
    </>
  );
}

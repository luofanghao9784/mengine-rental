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
import {
  RESERVE_CUSTOMER_EXPORT_COUNT_HEADER,
  RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER,
  RESERVE_CUSTOMER_PURPOSE_OPTIONS,
  RESERVE_CUSTOMER_SOURCE_OPTIONS,
  formatReserveCustomerShanghaiDate,
  formatReserveCustomerShanghaiDateTime,
  type PaginationMeta,
  type ReserveCustomerListSummary,
} from '@mengine/contracts';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { flattenOrgTree, type OrgTreeNode } from '@/components/property/property-labels';
import { useWorkStores } from '@/lib/work-stores';
import type { CrmMemberOption } from './crm-member-options';
import type { FollowUpLogEntry, ReserveCustomerRow } from './crm-types';
import {
  BUSINESS_TYPE_LABELS,
  CLIENT_STATE_BADGES,
  CRM_SOURCE_CHANNEL_LABELS,
  URGENCY_LABELS,
} from '@/lib/labels';
import { ReserveCustomerFormModal } from './reserve-customer-form-modal';
import {
  RESERVE_CUSTOMER_BUY_AREA_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_DECORATION_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_LAYOUT_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_PRICE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_BUY_PURPOSE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_CONTACT_FILTER_OPTIONS,
  RESERVE_CUSTOMER_DATA_SOURCE_PENDING,
  RESERVE_CUSTOMER_EMPTY_TEXT,
  RESERVE_CUSTOMER_FOLLOW_UP_CYCLE_OPTIONS,
  RESERVE_CUSTOMER_LIST_CUSTOMIZE_PENDING,
  RESERVE_CUSTOMER_MINE_PRICE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_PREF_PENDING,
  RESERVE_CUSTOMER_RENT_AREA_FILTER_OPTIONS,
  RESERVE_CUSTOMER_RENT_DECORATION_FILTER_OPTIONS,
  RESERVE_CUSTOMER_RENT_LAYOUT_FILTER_PENDING,
  RESERVE_CUSTOMER_RENT_PRICE_FILTER_OPTIONS,
  RESERVE_CUSTOMER_SCOPE_TABS,
  RESERVE_CUSTOMER_URGENCY_OPTIONS,
  RESERVE_CUSTOMER_USER_GUIDE_PENDING,
  formatReserveCustomerRange,
  formatReserveCustomerMoneyRange,
  formatReserveCustomerRecordRange,
  reserveCustomerColumnsFor,
  reserveCustomerRentScopeLabel,
  reserveCustomerStateOptionsFor,
  type ReserveCustomerColumnDef,
  type ReserveCustomerScopeTab,
} from './reserve-customer-columns';
import {
  EMPTY_RESERVE_CUSTOMER_MORE_FILTERS,
  applyReserveCustomerMoreFilters,
  countActiveMoreFilters,
  type ReserveCustomerMoreFilters,
} from './reserve-customer-more-filters';
import {
  RESERVE_CUSTOMER_BATCH_SALESMAN_ENDPOINT,
  RESERVE_CUSTOMER_EXPORT_ENDPOINT,
  buildBatchSalesmanBody,
  buildReserveCustomerFollowUpBody,
  buildReserveCustomerBuyCreateBody,
  buildReserveCustomerInlineFollowUpBody,
  buildReserveCustomerQftCreateBody,
  buildReserveCustomerQftEditBody,
  buildReserveCustomerExportQuery,
  buildReserveCustomerQftListQuery,
  captureReserveCustomerEditBaseline,
  createEmptyReserveCustomerBuyQftForm,
  createEmptyReserveCustomerQftForm,
  validateReserveCustomerBuyCreateForm,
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
  orgTree: OrgTreeNode[] | undefined;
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
  members: CrmMemberOption[];
  profileCompanyId: string | undefined;
  profileDisplayName: string | undefined;
  profileMemberId: string | undefined;
  protectRuleData: CrmProtectRuleData | undefined;
}

export function ReserveCustomerTab({
  orgTree,
  tabButtons,
  canBatchSalesman,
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
  const registrationUrl = (customer: ReserveCustomerRow) => {
    const params = new URLSearchParams({
      action: 'registerTenant',
      sourceCompanyId: profileCompanyId ?? '',
      sourceMemberId: profileMemberId ?? '',
      reserveCustomerId: customer.id,
    });
    return `/renting/shared-house?${params}`;
  };
  const [scopeTab, setScopeTab] = useState<ReserveCustomerScopeTab>('RENT');
  const [storeFilter, setStoreFilter] = useState<string>('');
  const [groupFilter, setGroupFilter] = useState<string>('');
  const [purposeFilter, setPurposeFilter] = useState<string>('');
  const [clientStateFilter, setClientStateFilter] = useState<string>('');
  const [surnameInput, setSurnameInput] = useState<string>('');
  const [surnameFilter, setSurnameFilter] = useState<string>('');
  const [expandedFiltersOpen, setExpandedFiltersOpen] = useState(false);
  const [moreFilters, setMoreFilters] = useState<ReserveCustomerMoreFilters>(EMPTY_RESERVE_CUSTOMER_MORE_FILTERS);
  const [toolNotice, setToolNotice] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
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
  const [selectedCustomers, setSelectedCustomers] =
    useState<Pick<ReserveCustomerRow, 'id' | 'salesmanMemberId'>[]>([]);
  const selectedCustomerIds = selectedCustomers.map((row) => row.id);
  const [batchSalesmanOpen, setBatchSalesmanOpen] = useState(false);
  const [batchSalesmanSaving, setBatchSalesmanSaving] = useState(false);
  const [batchSalesmanForm, setBatchSalesmanForm] = useState({
    oldSalesmanMemberId: '',
    newSalesmanMemberId: undefined as string | undefined,
    newFollowerMemberId: '',
  });
  const [followCustomerTarget, setFollowCustomerTarget] = useState<ReserveCustomerRow | null>(null);
  const [followNote, setFollowNote] = useState('');
  const [followNextState, setFollowNextState] = useState<string>('FOLLOWING');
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

  const buyTab = scopeTab === 'BUY';
  const activeColumns: ReserveCustomerColumnDef[] = reserveCustomerColumnsFor(scopeTab);
  const activeStateOptions = reserveCustomerStateOptionsFor(scopeTab);

  const baseFilters = {
    scopeTab,
    storeId: storeFilter,
    groupId: groupFilter,
    purposeCode: purposeFilter,
    clientState: clientStateFilter,
    clientSurname: surnameFilter,
    phone: moreFilters.phone,
  };
  const listQuery = buildReserveCustomerQftListQuery({
    ...baseFilters,
    moreFilters,
    page,
    pageSize,
  });

  const { data: customerPage } = useQuery({
    queryKey: ['reserve-customers', profileCompanyId, listQuery],
    enabled: Boolean(profileCompanyId),
    queryFn: async () => {
      const response = await apiRequest<ReserveCustomerRow[]>(`/api/v1/crm/reserve-customers?${listQuery}`);
      const pagination = response.meta.pagination as (PaginationMeta & { summary?: ReserveCustomerListSummary }) | null | undefined;
      return { rows: response.data, total: pagination?.total ?? response.data.length, summary: pagination?.summary };
    },
  });
  const customersReady = customerPage !== undefined;
  const pagedCustomers = customerPage?.rows ?? [];
  const totalCustomers = customerPage?.total ?? 0;
  const summary = customerPage?.summary;
  useEffect(() => {
    const lastPage = Math.max(1, Math.ceil(totalCustomers / pageSize));
    if (customersReady && page > lastPage) setPage(lastPage);
  }, [customersReady, page, pageSize, totalCustomers]);

  const resetFilters = () => {
    setStoreFilter('');
    setGroupFilter('');
    setPurposeFilter('');
    setClientStateFilter('');
    setSurnameInput('');
    setSurnameFilter('');
    setMoreFilters(EMPTY_RESERVE_CUSTOMER_MORE_FILTERS);
    setPage(1);
  };

  const patchMoreFilters = (partial: Partial<ReserveCustomerMoreFilters>) => {
    setMoreFilters((prev) => ({ ...prev, ...partial }));
    setPage(1);
  };

  const switchScopeTab = (next: ReserveCustomerScopeTab) => {
    setScopeTab(next);
    setSelectedCustomers([]);
    setPurposeFilter('');
    setClientStateFilter('');
    setMoreFilters(EMPTY_RESERVE_CUSTOMER_MORE_FILTERS);
    setPage(1);
  };

  const { data: stores } = useWorkStores();

  const groups = useMemo(() => flattenOrgTree(orgTree).groups, [orgTree]);
  const filterGroups = groups.filter((group) => storeFilter
    ? group.storeId === storeFilter
    : stores?.some((store) => store.id === group.storeId));
  const formGroups = groups.filter((group) => group.storeId === formState.storeId);

  const openCreateForm = () => {
    setModalError(null);
    setFormMode('create');
    setEditingCustomer(null);
    setEditFormBaseline(null);
    const defaults = {
      storeId: storeFilter || stores?.[0]?.id || '',
      salesmanMemberId: profileMemberId ?? '',
      createdByName: profileDisplayName ?? '',
    };
    setFormState(buyTab ? createEmptyReserveCustomerBuyQftForm(defaults) : createEmptyReserveCustomerQftForm(defaults));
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
      const invalid =
        formState.demandKind === 'BUY'
          ? validateReserveCustomerBuyCreateForm(formState)
          : validateReserveCustomerQftCreateForm(formState);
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
          body:
            formState.demandKind === 'BUY'
              ? buildReserveCustomerBuyCreateBody(formState)
              : buildReserveCustomerQftCreateBody(formState),
        });
        onNotice(formState.demandKind === 'BUY' ? '已录入储备客源求购线索' : '已录入储备租客求租线索');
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
    if (exporting) return;
    setToolNotice(null);
    if (!customersReady) {
      setToolNotice('列表数据尚未加载完成，暂不能导出；请等待查询完成后再试');
      return;
    }
    setExporting(true);
    onError('');
    try {
      const exportQuery = buildReserveCustomerExportQuery(listQuery);
      await apiDownloadFile(`${RESERVE_CUSTOMER_EXPORT_ENDPOINT}?${exportQuery}`, '储备客源.xlsx', (headers) => {
        const count = headers.get(RESERVE_CUSTOMER_EXPORT_COUNT_HEADER);
        const truncated = headers.get(RESERVE_CUSTOMER_EXPORT_TRUNCATED_HEADER);
        if (count === null || !/^\d+$/.test(count) || (truncated !== 'true' && truncated !== 'false')) {
          onNotice('');
          onError('未能确认服务端导出条数');
          return;
        }
        if (truncated === 'true') {
          onNotice('');
          setToolNotice(`仅导出前 ${count} 条客源，请缩小筛选范围后再导出其余客源。`);
        } else {
          onNotice(`已导出 ${count} 条客源`);
        }
      });
    } catch (err) {
      onNotice('');
      onError((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const handleSaveCustomerFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!followCustomerTarget || !followNote.trim()) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-customers/${followCustomerTarget.id}`, { method: 'PATCH', body: buildReserveCustomerFollowUpBody(followNextState !== followCustomerTarget.clientState ? followNextState : null, followNote) });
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

  const batchQuery = buildReserveCustomerQftListQuery(baseFilters);
  const { data: batchCustomers, error: batchCustomersError } = useQuery({
    queryKey: ['reserve-customers', profileCompanyId, 'batch', batchQuery],
    enabled: Boolean(
      profileCompanyId && batchSalesmanOpen && !selectedCustomerIds.length && batchSalesmanForm.oldSalesmanMemberId,
    ),
    queryFn: async () =>
      (await apiRequest<ReserveCustomerRow[]>(`/api/v1/crm/reserve-customers?${batchQuery}`)).data,
  });
  const batchIds = selectedCustomerIds.length
    ? selectedCustomerIds
    : applyReserveCustomerMoreFilters(batchCustomers ?? [], moreFilters)
      .filter((row) => row.salesmanMemberId === batchSalesmanForm.oldSalesmanMemberId)
      .map((row) => row.id);
  const { data: eligibleIds, error: candidatesError } = useQuery({
    queryKey: ['reserve-customer-transfer-candidates', profileCompanyId, profileMemberId, batchIds, batchSalesmanForm.oldSalesmanMemberId],
    enabled: batchSalesmanOpen && batchIds.length > 0,
    queryFn: async () => (await apiRequest<string[]>('/api/v1/crm/reserve-customers/transfer-candidates', {
      method: 'POST',
      body: { ids: batchIds, oldSalesmanMemberId: batchSalesmanForm.oldSalesmanMemberId || undefined },
    })).data,
  });
  const recipients = members.filter((member) => eligibleIds?.includes(member.id));
  const newSalesmanId = batchSalesmanForm.newSalesmanMemberId ??
    recipients.find((member) => member.id !== batchSalesmanForm.oldSalesmanMemberId)?.id ?? '';
  const validSalesman = recipients.some((member) => member.id === newSalesmanId);
  const validFollower = !batchSalesmanForm.newFollowerMemberId ||
    recipients.some((member) => member.id === batchSalesmanForm.newFollowerMemberId);

  const openBatchSalesmanModal = () => {
    setModalError(null);
    const uniqueOldIds = Array.from(
      new Set(selectedCustomers.map((r) => r.salesmanMemberId).filter((id): id is string => Boolean(id))),
    );
    const defaultOld = uniqueOldIds.length === 1 ? uniqueOldIds[0] : '';
    setBatchSalesmanForm({
      oldSalesmanMemberId: defaultOld,
      newSalesmanMemberId: undefined,
      newFollowerMemberId: '',
    });
    setBatchSalesmanOpen(true);
  };

  const handleSubmitBatchSalesman = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    const selectedIds = selectedCustomerIds;
    if (!validSalesman || !validFollower) {
      setModalError('请选择可接手当前客源的业务员和跟进人');
      return;
    }
    if (selectedIds.length === 0 && !batchSalesmanForm.oldSalesmanMemberId) {
      setModalError('请至少勾选一条记录或指定原业务员');
      return;
    }
    if (
      batchSalesmanForm.oldSalesmanMemberId &&
      batchSalesmanForm.oldSalesmanMemberId === newSalesmanId
    ) {
      setModalError('新业务员不可与原业务员相同');
      return;
    }
    const ids = batchIds;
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
          newSalesmanMemberId: newSalesmanId,
          ...(batchSalesmanForm.newFollowerMemberId
            ? { newFollowerMemberId: batchSalesmanForm.newFollowerMemberId }
            : {}),
        }),
      });
      setBatchSalesmanOpen(false);
      setSelectedCustomers([]);
      onNotice(`批量修改业务员成功：已转移 ${res.data.updatedCount} 条储备客源`);
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setBatchSalesmanSaving(false);
    }
  };

  const activeCustomerForMenu = openRowMenu ? pagedCustomers.find((r) => r.id === openRowMenu.id) || null : null;
  const followStateOptions = (() => {
    const base = followCustomerTarget
      ? reserveCustomerStateOptionsFor(
          followCustomerTarget.demandKind === 'BUY'
            ? 'BUY'
            : followCustomerTarget.demandKind === 'RENT'
              ? 'RENT'
              : scopeTab,
        )
      : activeStateOptions;
    // 依据打开时的行状态与当前草稿补入选项：临时改选其它状态后，原状态仍可在同一弹窗改回。
    const extraValues = Array.from(
      new Set(
        [followCustomerTarget?.clientState, followNextState].filter((value): value is string => Boolean(value)),
      ),
    );
    const missing = extraValues.filter((value) => !base.some((o) => o.value === value));
    return [
      ...missing.map((value) => ({
        value,
        label: CLIENT_STATE_BADGES[value]?.label ?? value,
      })),
      ...base,
    ];
  })();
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
              setToolNotice(RESERVE_CUSTOMER_PREF_PENDING);
            }}
            title={RESERVE_CUSTOMER_PREF_PENDING}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#245ce5]" />
            偏好设置
            <span className="rounded bg-[#eef4ff] px-1 text-[10px] text-[#185bb1]">待采集</span>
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
            className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            {buyTab ? '录入求购' : '录入求租'}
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
              {filterGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.groupName}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">{buyTab ? '购买用途：' : '租赁用途：'}</span>
            <MwSelect
              aria-label={buyTab ? '购买用途筛选' : '租赁用途筛选'}
              size="xs"
              value={purposeFilter}
              onChange={(e) => {
                setPurposeFilter(e.target.value);
                setPage(1);
              }}
              className="min-w-[96px]"
            >
              <option value="">请选择</option>
              {(buyTab ? RESERVE_CUSTOMER_BUY_PURPOSE_FILTER_OPTIONS : RESERVE_CUSTOMER_PURPOSE_OPTIONS).map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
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
              {activeStateOptions.map((o) => (
                <option key={`${o.value}-${o.label}`} value={o.value}>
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
            {countActiveMoreFilters(moreFilters) > 0 && (
              <span className="rounded-full bg-[#e4eeff] px-1 text-[10px] font-semibold text-[#185bb1]">
                {countActiveMoreFilters(moreFilters)}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={!customersReady || exporting}
            title={customersReady ? undefined : '列表数据尚未加载完成，暂不能导出'}
            className="inline-flex h-[28px] items-center gap-1 rounded-[6px] bg-[#1f9d6b] px-2.5 text-[12px] font-medium text-white hover:bg-[#188257] disabled:cursor-not-allowed disabled:opacity-55"
          >
            <Download className="h-3 w-3" />
            导出客源
          </button>
        </form>
        {expandedFiltersOpen && (
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-[8px] border border-[#dce4ec] bg-white px-3 py-2 text-[11.5px] text-[#526077] md:grid-cols-4">
            <label className="flex items-center gap-1">
              <span className="shrink-0">装修需求：</span>
              <MwSelect
                aria-label="装修需求筛选"
                size="xs"
                value={moreFilters.decorationDemand}
                onChange={(e) => patchMoreFilters({ decorationDemand: e.target.value })}
                className="min-w-0 flex-1"
              >
                <option value="">请选择</option>
                {(buyTab ? RESERVE_CUSTOMER_BUY_DECORATION_FILTER_OPTIONS : RESERVE_CUSTOMER_RENT_DECORATION_FILTER_OPTIONS).map(
                  (o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ),
                )}
              </MwSelect>
            </label>

            {buyTab ? (
              <label className="flex items-center gap-1">
                <span className="shrink-0">需求户型：</span>
                <MwSelect
                  aria-label="需求户型筛选"
                  size="xs"
                  value={moreFilters.layoutRooms}
                  onChange={(e) => patchMoreFilters({ layoutRooms: e.target.value })}
                  className="min-w-0 flex-1"
                >
                  {RESERVE_CUSTOMER_BUY_LAYOUT_FILTER_OPTIONS.map((o, index) => (
                    <option key={`${o}-${index}`} value={o === '全部' ? '' : o}>
                      {o}
                    </option>
                  ))}
                </MwSelect>
              </label>
            ) : (
              <label className="flex items-center gap-1">
                <span className="shrink-0">需求户型：</span>
                <MwSelect
                  aria-label="需求户型筛选"
                  size="xs"
                  disabled
                  value=""
                  onChange={() => undefined}
                  className="min-w-0 flex-1"
                >
                  <option value="">{RESERVE_CUSTOMER_RENT_LAYOUT_FILTER_PENDING}</option>
                </MwSelect>
              </label>
            )}

            {!buyTab && (
              <label className="flex items-center gap-1">
                <span className="shrink-0">求租类型：</span>
                <MwSelect
                  aria-label="求租类型筛选"
                  size="xs"
                  value={moreFilters.rentScope}
                  onChange={(e) => patchMoreFilters({ rentScope: e.target.value })}
                  className="min-w-0 flex-1"
                >
                  <option value="">请选择</option>
                  <option value="WHOLE">整租</option>
                  <option value="JOINT">合租</option>
                  <option value="ANY">不限</option>
                </MwSelect>
              </label>
            )}

            <label className="flex items-center gap-1">
              <span className="shrink-0">需求面积：</span>
              <MwSelect
                aria-label="需求面积筛选"
                size="xs"
                value={moreFilters.areaBand}
                onChange={(e) => patchMoreFilters({ areaBand: e.target.value })}
                className="min-w-0 flex-1"
              >
                {(buyTab ? RESERVE_CUSTOMER_BUY_AREA_FILTER_OPTIONS : RESERVE_CUSTOMER_RENT_AREA_FILTER_OPTIONS).map(
                  (o) => (
                    <option key={o} value={o === '不限' || o === '全部' ? '' : o}>
                      {o}
                    </option>
                  ),
                )}
              </MwSelect>
            </label>

            <label className="flex items-center gap-1">
              <span className="shrink-0">价格：</span>
              <MwSelect
                aria-label="价格筛选"
                size="xs"
                value={moreFilters.priceBand}
                onChange={(e) => patchMoreFilters({ priceBand: e.target.value })}
                className="min-w-0 flex-1"
              >
                <option value="">请选择</option>
                {(buyTab
                  ? RESERVE_CUSTOMER_BUY_PRICE_FILTER_OPTIONS
                  : scopeTab === 'MINE'
                    ? RESERVE_CUSTOMER_MINE_PRICE_FILTER_OPTIONS
                    : RESERVE_CUSTOMER_RENT_PRICE_FILTER_OPTIONS
                ).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </MwSelect>
            </label>

            <label className="flex items-center gap-1">
              <span className="shrink-0">着急程度：</span>
              <MwSelect
                aria-label="着急程度筛选"
                size="xs"
                value={moreFilters.urgencyLevel}
                onChange={(e) => patchMoreFilters({ urgencyLevel: e.target.value })}
                className="min-w-0 flex-1"
              >
                <option value="">{buyTab ? '请选择' : '不限'}</option>
                {RESERVE_CUSTOMER_URGENCY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </MwSelect>
            </label>

            {buyTab ? (
              <label className="flex items-center gap-1">
                <span className="shrink-0">手机号码：</span>
                <input
                  type="text"
                  aria-label="手机号码筛选"
                  value={moreFilters.phone}
                  onChange={(e) => patchMoreFilters({ phone: e.target.value })}
                  className="h-[30px] w-full min-w-0 rounded-[9px] border border-[#dce4ec] bg-white px-2 text-[11.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
                />
              </label>
            ) : (
              <div className="flex items-center gap-1">
                <span className="shrink-0">联系方式：</span>
                <MwSelect
                  aria-label="联系方式筛选"
                  size="xs"
                  value={moreFilters.contactType}
                  onChange={(e) => patchMoreFilters({ contactType: e.target.value })}
                  className="w-[86px] shrink-0"
                >
                  {RESERVE_CUSTOMER_CONTACT_FILTER_OPTIONS.map((o) => (
                    <option key={o.label} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </MwSelect>
                <input
                  type="text"
                  aria-label="联系方式筛选输入"
                  value={moreFilters.phone}
                  placeholder="输入完整号码（仅超管可精确命中）"
                  onChange={(e) => patchMoreFilters({ phone: e.target.value })}
                  className="h-[30px] w-full min-w-0 rounded-[9px] border border-[#dce4ec] bg-white px-2 text-[11.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
                />
              </div>
            )}

            <label className="flex items-center gap-1">
              <span className="shrink-0">客户来源：</span>
              <MwSelect
                aria-label="客户来源筛选"
                size="xs"
                value={moreFilters.sourceChannelCode}
                onChange={(e) => patchMoreFilters({ sourceChannelCode: e.target.value })}
                className="min-w-0 flex-1"
              >
                <option value="">请选择</option>
                {RESERVE_CUSTOMER_SOURCE_OPTIONS.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </MwSelect>
            </label>

            <label className="flex items-center gap-1">
              <span className="shrink-0">业务员：</span>
              <MwSelect
                aria-label="业务员筛选"
                size="xs"
                value={moreFilters.salesmanMemberId}
                onChange={(e) => patchMoreFilters({ salesmanMemberId: e.target.value })}
                className="min-w-0 flex-1"
              >
                <option value="">请选择</option>
                {(members ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </MwSelect>
            </label>

            <div className="flex items-center gap-1">
              <span className="shrink-0">登记时间：</span>
              <input
                type="date"
                aria-label="登记时间起"
                value={moreFilters.createdFrom}
                onChange={(e) => patchMoreFilters({ createdFrom: e.target.value })}
                className="h-[30px] w-full min-w-0 rounded-[9px] border border-[#dce4ec] bg-white px-1.5 text-[11.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
              />
              <span className="text-[#8b8fa3]">至</span>
              <input
                type="date"
                aria-label="登记时间止"
                value={moreFilters.createdTo}
                onChange={(e) => patchMoreFilters({ createdTo: e.target.value })}
                className="h-[30px] w-full min-w-0 rounded-[9px] border border-[#dce4ec] bg-white px-1.5 text-[11.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
              />
            </div>

            <label className="flex items-center gap-1">
              <span className="shrink-0">跟进周期：</span>
              <MwSelect
                aria-label="跟进周期筛选"
                size="xs"
                value={moreFilters.followUpCycle}
                onChange={(e) => patchMoreFilters({ followUpCycle: e.target.value })}
                className="min-w-0 flex-1"
              >
                <option value="">请选择</option>
                {RESERVE_CUSTOMER_FOLLOW_UP_CYCLE_OPTIONS.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </MwSelect>
            </label>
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
                      setSelectedCustomers(e.target.checked
                        ? pagedCustomers.map(({ id, salesmanMemberId }) => ({ id, salesmanMemberId }))
                        : [])
                    }
                  />
                </th>
                {activeColumns.map((col) => (
                  <th
                    key={col.key}
                    className={col.key === 'actions' ? 'mw-qft-sticky-right' : undefined}
                    title={col.key === 'dataSource' ? RESERVE_CUSTOMER_DATA_SOURCE_PENDING : undefined}
                  >
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pagedCustomers.length === 0 ? (
                <tr>
                  <td
                    colSpan={activeColumns.length + 1}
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
                  const rentSigning = rc.demandKind !== 'BUY';
                  const signUrl = rentSigning ? registrationUrl(rc) : '';
                  return (
                    <tr key={rc.id}>
                      <td className="px-3">
                        <input
                          type="checkbox"
                          aria-label={`选择储备客源 ${rc.clientSurname}`}
                          checked={selectedCustomerIds.includes(rc.id)}
                          onChange={(e) =>
                            setSelectedCustomers((prev) =>
                              e.target.checked
                                ? [...prev, { id: rc.id, salesmanMemberId: rc.salesmanMemberId }]
                                : prev.filter((row) => row.id !== rc.id),
                            )
                          }
                        />
                      </td>
                      {activeColumns.map((col) => {
                        switch (col.key) {
                          case 'storeName':
                            return <td key={col.key} className="text-[#4f5368]">{rc.storeName}</td>;
                          case 'clientSurname':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 font-semibold text-[#191b2e]">
                                {rc.clientSurname}
                                {rc.salutation ? ` ${rc.salutation}` : ''}
                              </td>
                            );
                          case 'seekRentAddress':
                            return (
                              <td
                                key={col.key}
                                className="max-w-[180px] truncate px-3 py-2 text-[#191b2e]"
                                title={rc.seekRentAddress || ''}
                              >
                                {rc.seekRentAddress || '—'}
                              </td>
                            );
                          case 'rentScope':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                {rc.rentTypeLabel ?? reserveCustomerRentScopeLabel(rc.rentScope)}
                              </td>
                            );
                          case 'layoutRooms':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                {rc.layoutLabel || rc.layoutRooms || '—'}
                              </td>
                            );
                          case 'buyHouseType':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                {rc.buyHouseTypeLabel || rc.buyHouseType || '—'}
                              </td>
                            );
                          case 'areaRange':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 font-mono text-[#191b2e] tabular-nums">
                                {formatReserveCustomerRange(rc.minArea, rc.maxArea) ?? '—'}
                              </td>
                            );
                          case 'moneyRange':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 font-mono font-medium text-[#191b2e] tabular-nums">
                                {formatReserveCustomerMoneyRange(rc.minMoney, rc.maxMoney, rc.demandKind) ?? '—'}
                              </td>
                            );
                          case 'sourceChannelCode':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                {rc.sourceChannelLabel ??
                                  (rc.sourceChannelCode
                                    ? CRM_SOURCE_CHANNEL_LABELS[rc.sourceChannelCode] || rc.sourceChannelCode
                                    : '全部')}
                              </td>
                            );
                          case 'purposeCode':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                {rc.purposeLabel || rc.purposeCode || '—'}
                              </td>
                            );
                          case 'salesman':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 font-medium text-[#185bb1]">
                                {salesmanName || '未分配'}
                              </td>
                            );
                          case 'urgencyLevel':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2">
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
                            );
                          case 'paymentMethod':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                {rc.paymentMethod || '—'}
                              </td>
                            );
                          case 'followUp':
                            return (
                              <td
                                key={col.key}
                                className="whitespace-nowrap px-3 py-2 text-[#647189]"
                                title={rc.followUpLogs?.[0]?.content || ''}
                              >
                                {followCount} 次
                                {rc.followUpAt ? ` · ${formatReserveCustomerShanghaiDate(rc.followUpAt)}` : ''}
                              </td>
                            );
                          case 'clientState':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2">
                                <span className={stBadge.className}>{stBadge.label}</span>
                              </td>
                            );
                          case 'dataSource':
                            return (
                              <td
                                key={col.key}
                                className="whitespace-nowrap px-3 py-2 text-[#4f5368]"
                                title={RESERVE_CUSTOMER_DATA_SOURCE_PENDING}
                              >
                                {rc.dataSource || '手动录入'}
                              </td>
                            );
                          case 'createdBy':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                                {rc.createdByName || '-'}
                              </td>
                            );
                          case 'createdAt':
                            return (
                              <td key={col.key} className="whitespace-nowrap px-3 py-2 font-mono text-[#647189] tabular-nums">
                                {rc.createdAt ? formatReserveCustomerShanghaiDateTime(rc.createdAt) : '—'}
                              </td>
                            );
                          case 'actions':
                            return (
                              <td key={col.key} className="mw-qft-sticky-right">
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
                                  {rentSigning ? (
                                    <Link href={signUrl} className="mw-qft-btn-view">
                                      选房签约
                                    </Link>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled
                                      title="求购签约流程待采集"
                                      className="mw-qft-btn-view opacity-50"
                                    >
                                      选房签约（待采集）
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setModalError(null);
                                      setFollowNote('');
                                      setFollowNextState(rc.clientState || 'FOLLOWING');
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
                            );
                          default:
                            return <td key={col.key} />;
                        }
                      })}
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
          total={totalCustomers}
          onPageChange={setPage}
          onPageSizeChange={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          rightMeta={formatReserveCustomerRecordRange(page, pageSize, totalCustomers)}
          leftSummary={
            <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#526077] tabular-nums">
              <span>共 <strong className="text-[#191b2e]">{totalCustomers}</strong> 位储备客源</span>
              <span>私客 {summary?.privateCount ?? 0}</span>
              <span>公客 {summary?.publicCount ?? 0}</span>
              <span className="text-[#a43e42]">着急 {summary?.urgentCount ?? 0}</span>
              <span className="text-[#9a5b10]">已约看房 {summary?.bookedCount ?? 0}</span>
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
          groups={formGroups}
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
                  aria-label="客源跟进状态"
                  value={followNextState}
                  onChange={(e) => setFollowNextState(e.target.value)}
                  className="mt-1 w-full"
                >
                  {followStateOptions.map((o) => (
                    <option key={`${o.value}-${o.label}`} value={o.value}>
                      {o.label}
                    </option>
                  ))}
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
          detailCustomer &&
          (detailCustomer.demandKind === 'BUY' ? (
            <button
              type="button"
              disabled
              title="求购签约流程待采集"
              className="mw-btn-primary px-3 py-1.5 text-[12px] font-medium opacity-50"
            >
              带客选房签约（待采集）
            </button>
          ) : (
            <Link
              href={registrationUrl(detailCustomer)}
              className="mw-btn-primary px-3 py-1.5 text-[12px] font-medium"
            >
              带客选房签约
            </Link>
          ))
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
                    {detailCustomer.demandKind === 'BUY'
                      ? `${detailCustomer.minMoney || '0'} ~ ${detailCustomer.maxMoney || '不限'} 万元`
                      : `¥${detailCustomer.minMoney || '0'} ~ ¥${detailCustomer.maxMoney || '不限'}`}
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
                {detailCustomer.followUpAt ? formatReserveCustomerShanghaiDateTime(detailCustomer.followUpAt) : '—'}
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
                    body: buildReserveCustomerInlineFollowUpBody(inlineFollowText),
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
                      <span className="font-mono">{formatReserveCustomerShanghaiDateTime(log.createdAt)}</span>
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

            {(modalError || batchCustomersError || candidatesError) && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                {modalError || batchCustomersError?.message || candidatesError?.message}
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
                onChange={(e) => setBatchSalesmanForm({ oldSalesmanMemberId: e.target.value, newSalesmanMemberId: undefined, newFollowerMemberId: '' })}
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
                value={validSalesman ? newSalesmanId : ''}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, newSalesmanMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">请选择新业务员</option>
                {recipients.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}{m.storeName ? ` · ${m.storeName}` : ''} {m.positionName ? `(${m.positionName})` : ''}
                  </option>
                ))}
              </MwSelect>
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">目标跟进人（选填，留空跟随新业务员）</span>
              <MwSelect
                size="sm"
                value={validFollower ? batchSalesmanForm.newFollowerMemberId : ''}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, newFollowerMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">跟随新业务员</option>
                {recipients.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}{m.storeName ? ` · ${m.storeName}` : ''}
                  </option>
                ))}
              </MwSelect>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setBatchSalesmanOpen(false)} className="mw-btn mw-btn-outline">
                取消
              </button>
              <button type="submit" disabled={batchSalesmanSaving || !validSalesman || !validFollower} className="mw-btn mw-btn-primary">
                {batchSalesmanSaving ? '转移中...' : '确认批量修改'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

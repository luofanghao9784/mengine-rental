'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Download,
  Edit3,
  FileClock,
  HelpCircle,
  ListChecks,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Trophy,
  UserCheck,
} from 'lucide-react';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { useWorkStores } from '@/lib/work-stores';
import {
  AUDIT_GATE_LABELS,
  BUSINESS_TYPE_LABELS,
  CRM_SOURCE_CHANNEL_LABELS,
  RESERVE_PLATE_BADGES,
} from '@/lib/labels';
import type { FollowUpLogEntry, ReserveHousingRow } from './crm-types';
import {
  RESERVE_HOUSING_CHART_FORM_PENDING,
  RESERVE_HOUSING_COLUMN_LABELS,
  RESERVE_HOUSING_EMPTY_TEXT,
  RESERVE_HOUSING_KEY_MEANING_PENDING,
  RESERVE_HOUSING_LIST_CUSTOMIZE_PENDING,
  RESERVE_HOUSING_MORE_FILTERS_PENDING,
  RESERVE_HOUSING_PRICE_COLUMN_LABEL_PENDING,
  RESERVE_HOUSING_STATUS_OPTIONS_PENDING,
  RESERVE_HOUSING_USER_GUIDE_PENDING,
  formatReserveHousingLayout,
  formatReserveHousingSuitableTypes,
} from './reserve-housing-columns';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import {
  ReserveHousingFormModal,
  buildReserveHousingFormBody,
  createEmptyReserveHousingForm,
  type ReserveHousingFormState,
} from './reserve-housing-form-modal';
import {
  buildBatchSalesmanBody,
  buildReserveHousingConvertBody,
  buildReserveHousingListQuery,
} from './reserve-housing-requests';

export interface CrmRankingsData {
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
}

export interface ReserveHousingOperationLogRow {
  id: string;
  actionCode: string;
  entityType: string;
  entityId: string;
  operatorName: string;
  operatedAt: string;
  summary: string | null;
}

export interface ReserveHousingTabProps {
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
  members: Array<{ id: string; displayName: string }>;
  profileCompanyId: string | undefined;
  profileDisplayName: string | undefined;
  profileMemberId: string | undefined;
  rankings: CrmRankingsData | undefined;
}

export interface ReserveHousingListFilters {
  plateType: string;
  storeId: string;
  businessType: string;
  auditStatus: string;
  groupId: string;
  doorNumber: string;
  onlyMine: boolean;
}

const EMPTY_FILTERS: ReserveHousingListFilters = {
  plateType: '',
  storeId: '',
  businessType: '',
  auditStatus: '',
  groupId: '',
  doorNumber: '',
  onlyMine: false,
};

export function ReserveHousingTab({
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
  rankings,
}: ReserveHousingTabProps) {
  /** 「全部房源 | 我的房源」两个页签；我的房源 = 业务员或跟进人是当前用户。 */
  const [scopeTab, setScopeTab] = useState<'ALL' | 'MINE'>('ALL');
  const [filters, setFilters] = useState<ReserveHousingListFilters>(EMPTY_FILTERS);
  const [keyword, setKeyword] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [expandedFiltersOpen, setExpandedFiltersOpen] = useState(false);
  const [toolNotice, setToolNotice] = useState<string | null>(null);

  const [openRowMenu, setOpenRowMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** 房源页签自己的勾选状态；批量修改业务员只认这份 id，不再和客源共用。 */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchSalesmanOpen, setBatchSalesmanOpen] = useState(false);
  const [batchSalesmanSaving, setBatchSalesmanSaving] = useState(false);
  const [batchSalesmanForm, setBatchSalesmanForm] = useState({
    oldSalesmanMemberId: '',
    newSalesmanMemberId: '',
    newFollowerMemberId: '',
  });
  /** 编辑回显时底价是脱敏占位，用户没改就不该把空值写回库（B1）。 */
  const [expectedPriceUnchanged, setExpectedPriceUnchanged] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [formState, setFormState] = useState<ReserveHousingFormState>(() => createEmptyReserveHousingForm());
  const [formBusinessType, setFormBusinessType] = useState<'CENTRALIZED' | 'WHOLE' | 'JOINT'>('JOINT');
  const [formPlateType, setFormPlateType] = useState<'PRIVATE' | 'PUBLIC'>('PRIVATE');
  const [editTarget, setEditTarget] = useState<{ id: string; ownerSurname: string } | null>(null);

  const [followTarget, setFollowTarget] = useState<ReserveHousingRow | null>(null);
  const [followNote, setFollowNote] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ReserveHousingRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [operationLogsOpen, setOperationLogsOpen] = useState(false);
  const [operationLogs, setOperationLogs] = useState<ReserveHousingOperationLogRow[]>([]);

  const [convertTarget, setConvertTarget] = useState<ReserveHousingRow | null>(null);
  const [convertForm, setConvertForm] = useState({
    communityId: '',
    doorNumber: '',
    roomNumber: '整套',
    pricingAmount: '',
    ownerFloorPrice: '',
  });

  const [detailHousing, setDetailHousing] = useState<ReserveHousingRow | null>(null);
  const [detailTab, setDetailTab] = useState<'info' | 'followups'>('info');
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

  const { data: stores } = useWorkStores();

  const { data: groups } = useQuery({
    queryKey: ['crm-store-groups', profileCompanyId, filters.storeId],
    enabled: Boolean(profileCompanyId),
    queryFn: async () => {
      const p = new URLSearchParams();
      if (filters.storeId) p.set('storeId', filters.storeId);
      const qs = p.toString();
      return (await apiRequest<Array<{ id: string; groupName: string }>>(`/api/v1/org/groups${qs ? `?${qs}` : ''}`)).data;
    },
  });

  const { data: communities } = useQuery({
    queryKey: ['crm-communities', profileCompanyId],
    enabled: Boolean(profileCompanyId && convertTarget),
    queryFn: async () => (await apiRequest<{ id: string; communityName: string }[]>('/api/v1/properties/communities')).data,
  });

  const query = buildReserveHousingListQuery({ ...filters, onlyMine: scopeTab === 'MINE' });

  const { data: housings } = useQuery({
    queryKey: ['reserve-housings', profileCompanyId, query],
    enabled: Boolean(profileCompanyId),
    queryFn: async () => (await apiRequest<ReserveHousingRow[]>(`/api/v1/crm/reserve-housings?${query}`)).data,
  });

  const filteredHousings = useMemo(() => {
    const list = housings || [];
    const q = keyword.trim().toLowerCase();
    if (!q) return list;
    return list.filter((rh) =>
      [
        rh.propertyAddress,
        rh.ownerSurname,
        rh.ownerPhoneMasked,
        rh.storeName,
        rh.renovationState,
        rh.doorNumber,
        rh.areaName,
        rh.businessAreaName,
        rh.keyNote,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [housings, keyword]);

  const pagedHousings = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredHousings.slice(start, start + pageSize);
  }, [filteredHousings, page, pageSize]);

  const recentFollowUps = useMemo(() => {
    const logs: Array<{ id: string; actorName: string; content: string; createdAt: string }> = [];
    for (const rh of filteredHousings) {
      for (const log of rh.followUpLogs ?? []) {
        logs.push({ id: log.id, actorName: log.actorName, content: log.content, createdAt: log.createdAt });
      }
    }
    return logs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
  }, [filteredHousings]);

  const resetFilters = () => {
    setFilters(EMPTY_FILTERS);
    setKeyword('');
    setPage(1);
  };

  const openCreateForm = () => {
    setModalError(null);
    setEditTarget(null);
    setFormMode('create');
    setExpectedPriceUnchanged(false);
    setFormState(createEmptyReserveHousingForm(filters.storeId || stores?.[0]?.id || '', profileMemberId || ''));
    setFormBusinessType('JOINT');
    setFormPlateType('PRIVATE');
    setFormOpen(true);
  };

  const openEditForm = (row: ReserveHousingRow) => {
    setModalError(null);
    setEditTarget({ id: row.id, ownerSurname: row.ownerSurname ?? '' });
    setFormMode('edit');
    setFormBusinessType(row.businessType);
    setFormPlateType(row.plateType);
    // 接口在底价不可见时返回占位符；此时表单显示空，保存时也不带该键，避免清掉真值。
    const priceHidden = row.expectedPrice === REDACTED_MONEY;
    setExpectedPriceUnchanged(priceHidden);
    setFormState({
      storeId: row.storeId,
      // 旧数据本来没有来源 / 委托类型时保持空，不要顺手写上一个默认值。
      sourceChannelCode: row.sourceChannelCode || '',
      ownerSurname: row.ownerSurname || '',
      propertyAddress: row.propertyAddress,
      buildingNo: row.buildingNo || '',
      floorNo: row.floorNo || '',
      unitNo: row.unitNo || '',
      layoutRooms: row.layoutRooms != null ? String(row.layoutRooms) : '',
      layoutHalls: row.layoutHalls != null ? String(row.layoutHalls) : '',
      layoutBaths: row.layoutBaths != null ? String(row.layoutBaths) : '',
      layoutKitchens: row.layoutKitchens != null ? String(row.layoutKitchens) : '',
      doorNumber: row.doorNumber || '',
      renovationState: row.renovationState || '',
      expectedPrice: priceHidden ? '' : row.expectedPrice || '',
      salesmanMemberId: row.salesmanMemberId || profileMemberId || '',
      suitableTypes: (row.suitableTypes ?? []) as ReserveHousingFormState['suitableTypes'],
      ownerPhone: '',
      buildingArea: row.buildingArea || '',
      innerArea: row.innerArea || '',
      expectedPayment: row.expectedPayment || '',
      entrustType: row.entrustType || '',
      keyNote: row.keyNote || '',
      detailInfo: {
        layoutComment: row.detailInfo?.layoutComment ?? '',
        squareness: row.detailInfo?.squareness ?? '',
        lighting: row.detailInfo?.lighting ?? '',
        ventilation: row.detailInfo?.ventilation ?? '',
        noise: row.detailInfo?.noise ?? '',
        communityFacilities: row.detailInfo?.communityFacilities ?? '',
        busStation: row.detailInfo?.busStation ?? '',
        subwayStation: row.detailInfo?.subwayStation ?? '',
      },
    });
    setFormOpen(true);
  };

  const submitForm = async (mode: 'finish' | 'next') => {
    if (saving) return;
    setSaving(true);
    setModalError(null);
    onError('');
    try {
      const body = buildReserveHousingFormBody(
        {
          form: formState,
          businessType: formBusinessType,
          plateType: formPlateType,
          mode: formMode,
        },
        { expectedPriceUnchanged, originalOwnerSurname: editTarget?.ownerSurname },
      );
      if (formMode === 'edit' && editTarget) {
        const { ownerSurname, ownerPhone } = formState;
        await apiRequest(`/api/v1/crm/reserve-housings/${editTarget.id}`, {
          method: 'PATCH',
          body: {
            ...body,
            ownerSurname: ownerSurname === editTarget.ownerSurname ? undefined : ownerSurname || null,
            ownerPhone: ownerPhone || undefined,
          },
        });
        setFormOpen(false);
        onNotice('已保存储备房源修改');
      } else {
        await apiRequest('/api/v1/crm/reserve-housings', { method: 'POST', body });
        if (mode === 'next') {
          setFormState(createEmptyReserveHousingForm(formState.storeId, formState.salesmanMemberId));
          onNotice('已保存，已清空表单，请继续录入下一套');
        } else {
          setFormOpen(false);
          setFormState(createEmptyReserveHousingForm());
          onNotice('已录入储备房源，默认置于私盘保护期');
        }
      }
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleFollowSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!followTarget || !followNote.trim()) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-housings/${followTarget.id}`, {
        method: 'PATCH',
        body: { followUpNow: true, followUpNote: followNote.trim() },
      });
      setFollowTarget(null);
      setFollowNote('');
      onNotice('已记录储备房源跟进流水');
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-housings/${deleteTarget.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      onNotice('已删除储备房源线索并撤回待审批单');
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const handleSubmitApproval = async (rh: ReserveHousingRow) => {
    onError('');
    try {
      const res = await apiRequest<{ approvalNo: string }>(`/api/v1/crm/reserve-housings/${rh.id}/submit-approval`, {
        method: 'POST',
      });
      onNotice(`已发起储备拿房审批 (${res.data.approvalNo})，请前往“审批中心 → 储备审批”完成审核`);
      await onRefresh();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const handleTogglePlate = async (rh: ReserveHousingRow) => {
    onError('');
    try {
      await apiRequest(`/api/v1/crm/reserve-housings/${rh.id}`, {
        method: 'PATCH',
        body: { plateType: rh.plateType === 'PRIVATE' ? 'PUBLIC' : 'PRIVATE', followUpNow: true },
      });
      onNotice(`已切换盘源为${rh.plateType === 'PRIVATE' ? '公盘共享' : '私盘保护'}`);
      await onRefresh();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const handleConvert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertTarget) return;
    setModalError(null);
    try {
      const body = buildReserveHousingConvertBody(convertForm, communities?.[0]?.id);
      const res = await apiRequest<{ houseCode: string }>(`/api/v1/crm/reserve-housings/${convertTarget.id}/convert`, {
        method: 'POST',
        body,
      });
      setConvertTarget(null);
      onNotice(`储备房源已成功转为正式房源 (${res.data.houseCode})，已同步扣减配额并上架房态图`);
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleExport = async () => {
    setToolNotice(null);
    try {
      await apiDownloadFile(`/api/v1/crm/reserve-housings/export?${query}`, '储备房源.xlsx');
      onNotice('已导出房源，金额与列表同口径遮蔽');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const openOperationLogs = async () => {
    setModalError(null);
    try {
      const res = await apiRequest<ReserveHousingOperationLogRow[]>(
        '/api/v1/crm/reserve-housings/operation-logs?pageSize=50',
      );
      setOperationLogs(res.data);
      setOperationLogsOpen(true);
    } catch (err) {
      onError((err as Error).message);
    }
  };

  /** 房源页签自己的批量弹窗：只算房源自己的勾选与列表，不看当前是哪个页签。 */
  const openBatchSalesmanModal = () => {
    setModalError(null);
    const selectedRows = filteredHousings.filter((r) => selectedIds.includes(r.id));
    const uniqueOldIds = Array.from(
      new Set(selectedRows.map((r) => r.salesmanMemberId).filter((id): id is string => Boolean(id))),
    );
    const defaultOld = uniqueOldIds.length === 1 ? uniqueOldIds[0] : '';
    const defaultNew = members.find((m) => m.id !== defaultOld)?.id || members[0]?.id || '';
    setBatchSalesmanForm({
      oldSalesmanMemberId: defaultOld,
      newSalesmanMemberId: defaultNew,
      newFollowerMemberId: '',
    });
    setBatchSalesmanOpen(true);
  };

  /**
   * 储备房源的批量修改业务员：提交固定打房源接口、固定 `RESERVE_HOUSING`，
   * 只带房源自己的勾选 id。搬家时这里曾被接成客源接口，B2 就是这条回归的修复。
   */
  const submitBatchSalesmanForHousings = async (form: {
    oldSalesmanMemberId: string;
    newSalesmanMemberId: string;
    newFollowerMemberId: string;
    selectedIds: string[];
    candidates: Array<{ id: string; salesmanMemberId?: string | null }>;
  }) => {
    setModalError(null);
    if (!form.newSalesmanMemberId) {
      setModalError('请选择目标新业务员');
      return;
    }
    if (form.selectedIds.length === 0 && !form.oldSalesmanMemberId) {
      setModalError('请至少勾选一条记录或指定原业务员');
      return;
    }
    if (form.oldSalesmanMemberId && form.oldSalesmanMemberId === form.newSalesmanMemberId) {
      setModalError('新业务员不可与原业务员相同');
      return;
    }
    const ids =
      form.selectedIds.length > 0
        ? form.selectedIds
        : form.candidates
            .filter((row) => row.salesmanMemberId === form.oldSalesmanMemberId)
            .map((row) => row.id);
    if (ids.length === 0) {
      setModalError('当前列表下未找到该原业务员的可转移线索，请先勾选目标记录或切换筛选条件');
      return;
    }
    setBatchSalesmanSaving(true);
    try {
      const res = await apiRequest<{ updatedCount: number }>('/api/v1/crm/reserve-housings/batch-salesman', {
        method: 'POST',
        body: buildBatchSalesmanBody({
          targetType: 'RESERVE_HOUSING',
          ids,
          newSalesmanMemberId: form.newSalesmanMemberId,
          newFollowerMemberId: form.newFollowerMemberId || undefined,
          oldSalesmanMemberId: form.oldSalesmanMemberId || undefined,
        }),
      });
      setBatchSalesmanOpen(false);
      setSelectedIds([]);
      onNotice(`批量修改业务员成功：已转移 ${res.data.updatedCount} 条储备房源`);
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setBatchSalesmanSaving(false);
    }
  };

  const handleSubmitBatchSalesman = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitBatchSalesmanForHousings({
      ...batchSalesmanForm,
      selectedIds,
      candidates: filteredHousings,
    });
  };

  const activeRowForMenu = openRowMenu ? filteredHousings.find((r) => r.id === openRowMenu.id) || null : null;

  /** 转房弹窗里是否处在「底价被遮蔽」状态：此时房东底价不可填，留空由服务端沿用真值。 */
  const convertPriceHidden = convertTarget?.expectedPrice === REDACTED_MONEY;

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
              {selectedIds.length > 0 && ` (${selectedIds.length})`}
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
            onClick={() => {
              setModalError(null);
              onOpenRankings();
            }}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <Trophy className="h-3.5 w-3.5 text-[#eb9b12]" />
            数据统计
          </button>
          <button
            type="button"
            onClick={() => setToolNotice(RESERVE_HOUSING_LIST_CUSTOMIZE_PENDING)}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#245ce5]" />
            列表自定义
            <span className="rounded bg-[#eef4ff] px-1 text-[10px] text-[#185bb1]">待采集</span>
          </button>
          <button
            type="button"
            onClick={() => void openOperationLogs()}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <FileClock className="h-3.5 w-3.5 text-[#245ce5]" />
            操作日志
          </button>
          <button
            type="button"
            onClick={() => setToolNotice(RESERVE_HOUSING_USER_GUIDE_PENDING)}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <HelpCircle className="h-3.5 w-3.5 text-[#245ce5]" />
            使用说明
            <span className="rounded bg-[#eef4ff] px-1 text-[10px] text-[#185bb1]">待采集</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <Download className="h-3.5 w-3.5 text-[#216c54]" />
            导出房源
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            录入房源
          </button>
        </div>
      </div>

      <div className="space-y-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
        <div className="flex items-center gap-2" role="tablist" aria-label="房源范围">
          {([
            { key: 'ALL', label: '全部房源' },
            { key: 'MINE', label: '我的房源' },
          ] as const).map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={scopeTab === t.key}
              onClick={() => {
                setScopeTab(t.key);
                setPage(1);
              }}
              className={`rounded-full border px-3 py-0.5 text-[12px] transition ${
                scopeTab === t.key
                  ? 'border-[#245ce5]/45 bg-[#e4eeff] font-semibold text-[#185bb1]'
                  : 'border-[#dce4ec] bg-white text-[#526077] hover:bg-[#f2f5fb]'
              }`}
            >
              {t.label}
            </button>
          ))}
          <span className="text-[10.5px] text-[#8b8fa3]">我的房源 = 业务员或跟进人是当前用户</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">店面：</span>
            <MwSelect
              aria-label="储备房源店面"
              size="xs"
              value={filters.storeId}
              onChange={(e) => {
                setFilters({ ...filters, storeId: e.target.value, groupId: '' });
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
            <span className="text-[#647189]">分组：</span>
            <MwSelect
              aria-label="储备房源分组"
              size="xs"
              value={filters.groupId}
              onChange={(e) => {
                setFilters({ ...filters, groupId: e.target.value });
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
            <span className="text-[#647189]">房源状态：</span>
            <MwSelect
              aria-label="储备房源状态"
              size="xs"
              value={filters.auditStatus}
              onChange={(e) => {
                setFilters({ ...filters, auditStatus: e.target.value });
                setPage(1);
              }}
              className="min-w-[100px]"
            >
              <option value="">全部</option>
              {RESERVE_HOUSING_STATUS_OPTIONS_PENDING.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">门牌号：</span>
            <input
              aria-label="储备房源门牌号"
              value={filters.doorNumber}
              onChange={(e) => {
                setFilters({ ...filters, doorNumber: e.target.value });
                setPage(1);
              }}
              className="h-[28px] w-28 rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">盘源：</span>
            <MwSelect
              aria-label="盘源筛选"
              size="xs"
              value={filters.plateType}
              onChange={(e) => {
                setFilters({ ...filters, plateType: e.target.value });
                setPage(1);
              }}
              className="min-w-[96px]"
            >
              <option value="">全部</option>
              <option value="PRIVATE">私盘</option>
              <option value="PUBLIC">公盘</option>
            </MwSelect>
          </div>
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
            <input
              type="text"
              aria-label="搜索储备房源"
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value);
                setPage(1);
              }}
              placeholder="搜物业地址 / 业主姓氏 / 联系电话"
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
          <button
            type="button"
            aria-expanded={expandedFiltersOpen}
            onClick={() => setExpandedFiltersOpen((v) => !v)}
            className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
          >
            <ListChecks className="h-3 w-3" />
            展开
          </button>
        </div>
        {expandedFiltersOpen && (
          <div className="rounded-[8px] border border-dashed border-[#dce4ec] bg-white px-3 py-2 text-[11.5px] text-[#8b8fa3]">
            {RESERVE_HOUSING_MORE_FILTERS_PENDING}
          </div>
        )}
        {toolNotice && (
          <div className="rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[11.5px] text-[#9a5b10]">{toolNotice}</div>
        )}
      </div>

      {errorMessage && (
        <div className="mx-4 mt-2.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">{errorMessage}</div>
      )}
      {statusNotice && (
        <div className="mx-4 mt-2.5 rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">{statusNotice}</div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="mw-saas-sheet-body overflow-x-auto">
            <table className="mw-qft-table">
              <thead>
                <tr>
                  <th className="w-9 px-3">
                    <input
                      type="checkbox"
                      aria-label="全选当前页储备房源"
                      checked={pagedHousings.length > 0 && pagedHousings.every((rh) => selectedIds.includes(rh.id))}
                      onChange={(e) => setSelectedIds(e.target.checked ? pagedHousings.map((rh) => rh.id) : [])}
                    />
                  </th>
                  {RESERVE_HOUSING_COLUMN_LABELS.map((label) => (
                    <th key={label} className={label === '其他操作' ? 'mw-qft-sticky-right' : undefined}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pagedHousings.length === 0 ? (
                  <tr>
                    <td
                      colSpan={RESERVE_HOUSING_COLUMN_LABELS.length + 1}
                      className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]"
                    >
                      {RESERVE_HOUSING_EMPTY_TEXT}
                    </td>
                  </tr>
                ) : (
                  pagedHousings.map((rh) => {
                    const plate = RESERVE_PLATE_BADGES[rh.plateType] || RESERVE_PLATE_BADGES.PRIVATE;
                    const layout = formatReserveHousingLayout(rh);
                    return (
                      <tr key={rh.id}>
                        <td className="px-3">
                          <input
                            type="checkbox"
                            aria-label={`选择储备房源 ${rh.propertyAddress}`}
                            checked={selectedIds.includes(rh.id)}
                            onChange={(e) =>
                              setSelectedIds(
                                e.target.checked ? [...selectedIds, rh.id] : selectedIds.filter((id) => id !== rh.id),
                              )
                            }
                          />
                        </td>
                        <td className="font-medium text-[#191b2e]">{rh.storeName}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.areaName || '—'}</td>
                        <td className="max-w-[220px] truncate px-3 py-2 font-medium text-[#191b2e]" title={rh.propertyAddress}>
                          {rh.propertyAddress}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.businessAreaName || '—'}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.doorNumber || '—'}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{layout || '—'}</td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{rh.buildingArea || '—'}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.renovationState || '—'}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.ownerSurname || '—'}</td>
                        <td
                          className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e] tabular-nums"
                          aria-label={`${RESERVE_HOUSING_PRICE_COLUMN_LABEL_PENDING} ${rh.expectedPrice ?? '—'}`}
                        >
                          {rh.expectedPrice ? `¥${rh.expectedPrice}` : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                          {rh.sourceChannelCode
                            ? CRM_SOURCE_CHANNEL_LABELS[rh.sourceChannelCode] || rh.sourceChannelCode
                            : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-medium text-[#185bb1]">
                          {rh.salesmanMemberId ? memberMap.get(rh.salesmanMemberId) || '已指派' : '未分配'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">
                          {rh.createdAt ? rh.createdAt.slice(0, 10) : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                          {rh.creatorMemberId ? memberMap.get(rh.creatorMemberId) || '—' : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]" title={RESERVE_HOUSING_KEY_MEANING_PENDING}>
                          {rh.keyNote || '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                          {rh.followerMemberId ? memberMap.get(rh.followerMemberId) || '已指派' : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <span className="inline-flex items-center gap-1">
                            <span className="rounded-full border border-[#dce4ec] bg-[#f8fbff] px-2 py-0.5 text-[11px] text-[#526077]">
                              {AUDIT_GATE_LABELS[rh.auditStatus] || rh.auditStatus}
                            </span>
                            <span className={plate.className}>{plate.label}</span>
                          </span>
                        </td>
                        <td className="mw-qft-sticky-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setDetailTab('info');
                                setInlineFollowText('');
                                setDetailHousing(rh);
                              }}
                              className="mw-qft-btn-view"
                            >
                              查看
                            </button>
                            {rh.auditStatus === 'PENDING' && (
                              <button
                                type="button"
                                onClick={() => void handleSubmitApproval(rh)}
                                className="mw-qft-btn-view inline-flex items-center gap-1"
                              >
                                <Send className="h-3 w-3" />
                                审批
                              </button>
                            )}
                            {rh.auditStatus === 'APPROVED' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setModalError(null);
                                  // 底价被遮蔽时不要预填任何金额：房东底价留空由服务端回退到真值，
                                  // 挂牌月租留空交必填校验，避免把 5000 / 4000 写成正式房源的价格。
                                  const priceKnown =
                                    rh.expectedPrice != null &&
                                    rh.expectedPrice !== REDACTED_MONEY;
                                  setConvertForm({
                                    communityId: '',
                                    doorNumber: rh.doorNumber || '',
                                    roomNumber: rh.businessType === 'JOINT' ? 'A卧' : '整套',
                                    pricingAmount: priceKnown ? (rh.expectedPrice as string) : '',
                                    ownerFloorPrice: priceKnown ? (rh.expectedPrice as string) : '',
                                  });
                                  setConvertTarget(rh);
                                }}
                                className="mw-qft-btn-view inline-flex items-center gap-1"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                转正式
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setModalError(null);
                                setFollowNote('');
                                setFollowTarget(rh);
                              }}
                              className="mw-qft-btn-view inline-flex items-center gap-1"
                            >
                              <MessageSquarePlus className="h-3 w-3" />
                              跟进
                              {(rh.followUpLogs?.length ?? 0) > 0 && (
                                <span className="rounded-full bg-[#e4eeff] px-1 text-[10px] font-semibold text-[#185bb1]">
                                  {rh.followUpLogs?.length}
                                </span>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setOpenRowMenu({
                                  id: rh.id,
                                  x: Math.min(rect.right - 148, window.innerWidth - 160),
                                  y: Math.min(rect.bottom + 6, window.innerHeight - 200),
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
            total={filteredHousings.length}
            onPageChange={setPage}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(1);
            }}
            leftSummary={
              <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#526077] tabular-nums">
                <span>
                  共 <strong className="text-[#191b2e]">{filteredHousings.length}</strong> 套储备房
                </span>
                <span>私盘 {filteredHousings.filter((r) => r.plateType === 'PRIVATE').length}</span>
                <span>公盘 {filteredHousings.filter((r) => r.plateType === 'PUBLIC').length}</span>
                <span className="text-[#9a5b10]">
                  待审批 {filteredHousings.filter((r) => r.auditStatus === 'PENDING').length}
                </span>
                <span className="text-[#216c54]">
                  已过审 {filteredHousings.filter((r) => r.auditStatus === 'APPROVED').length}
                </span>
              </div>
            }
          />
        </div>

        <aside
          aria-label="储备房源右侧分析栏"
          className="w-full shrink-0 space-y-2 border-t border-[#e5eaf2] px-4 py-3 text-[12px] lg:w-[300px] lg:border-l lg:border-t-0"
        >
          <section className="rounded-[10px] border border-[#e5eaf2] bg-white p-3">
            <h4 className="text-[12.5px] font-semibold text-[#191b2e]">房源增量分析（全部房源）</h4>
            <p className="mt-0.5 text-[10.5px] text-[#8b8fa3]">{RESERVE_HOUSING_CHART_FORM_PENDING}</p>
            <table className="mt-1.5 w-full text-[11.5px] tabular-nums">
              <tbody>
                {(rankings?.reserveHousingMonthly ?? []).map((m) => (
                  <tr key={m.month}>
                    <td className="py-0.5 text-[#647189]">{m.month}</td>
                    <td className="py-0.5 text-right font-mono text-[#191b2e]">{m.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="rounded-[10px] border border-[#e5eaf2] bg-white p-3">
            <h4 className="text-[12.5px] font-semibold text-[#191b2e]">当前员工录入分析</h4>
            <div className="mt-1 flex justify-between text-[11.5px] text-[#647189]">
              <span>本月录入</span>
              <span className="font-mono text-[#191b2e]">{rankings?.reserveHousingForCurrentMember.thisMonthCount ?? 0}</span>
            </div>
            <div className="flex justify-between text-[11.5px] text-[#647189]">
              <span>累计录入</span>
              <span className="font-mono text-[#191b2e]">{rankings?.reserveHousingForCurrentMember.totalCount ?? 0}</span>
            </div>
          </section>

          <section className="rounded-[10px] border border-[#e5eaf2] bg-white p-3">
            <h4 className="text-[12.5px] font-semibold text-[#191b2e]">本月录入房源排名分析</h4>
            <table className="mt-1.5 w-full text-[11.5px] tabular-nums">
              <thead>
                <tr className="text-[10.5px] text-[#8b8fa3]">
                  <th className="text-left font-normal">员工</th>
                  <th className="text-right font-normal">本月</th>
                  <th className="text-right font-normal">在池</th>
                </tr>
              </thead>
              <tbody>
                {(rankings?.rankings ?? []).slice(0, 5).map((r) => (
                  <tr key={r.memberId}>
                    <td className="max-w-[140px] truncate py-0.5 text-[#4f5368]">{r.displayName}</td>
                    <td className="py-0.5 text-right font-mono text-[#191b2e]">{r.reserveHousingThisMonthCount}</td>
                    <td className="py-0.5 text-right font-mono text-[#191b2e]">{r.reserveHousingCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="rounded-[10px] border border-[#e5eaf2] bg-white p-3">
            <h4 className="text-[12.5px] font-semibold text-[#191b2e]">跟进信息</h4>
            {recentFollowUps.length === 0 ? (
              <p className="mt-1 text-[11.5px] text-[#8b8fa3]">暂无跟进记录</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {recentFollowUps.map((log) => (
                  <li key={log.id} className="rounded bg-[#f8fbff] px-2 py-1">
                    <div className="truncate text-[11.5px] text-[#191b2e]" title={log.content}>
                      {log.content}
                    </div>
                    <div className="text-[10px] text-[#8b8fa3]">
                      {log.actorName} · {log.createdAt.slice(0, 16).replace('T', ' ')}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>

      {activeRowForMenu && openRowMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{ left: openRowMenu.x, top: openRowMenu.y }}
          className="mw-popover fixed z-50 w-36 p-1.5 text-[12px]"
        >
          <button
            type="button"
            onClick={() => {
              setOpenRowMenu(null);
              openEditForm(activeRowForMenu);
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
              void handleTogglePlate(activeRowForMenu);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-[#526077]" />
            转{activeRowForMenu.plateType === 'PRIVATE' ? '公盘' : '私盘'}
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
              setDeleteTarget(activeRowForMenu);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            删除线索
          </button>
        </div>
      )}

      <ReserveHousingFormModal
        open={formOpen}
        mode={formMode}
        form={formState}
        onFormChange={setFormState}
        businessType={formBusinessType}
        onBusinessTypeChange={setFormBusinessType}
        plateType={formPlateType}
        onPlateTypeChange={setFormPlateType}
        stores={stores || []}
        members={members}
        saving={saving}
        error={modalError}
        onSubmit={(e) => {
          e.preventDefault();
          void submitForm('finish');
        }}
        onSubmitAndNext={() => void submitForm('next')}
        onClose={() => setFormOpen(false)}
        expectedPriceHidden={formMode === 'edit' && expectedPriceUnchanged}
      />

      {followTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form onSubmit={(e) => void handleFollowSave(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">储备房源跟进 — {followTarget.propertyAddress}</h3>
            {modalError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
            )}
            <textarea
              required
              rows={3}
              placeholder="填写此次电话/现场洽谈情况、房东底价让步等..."
              value={followNote}
              onChange={(e) => setFollowNote(e.target.value)}
              className="w-full rounded border border-[#dce4ec] p-2.5 text-[12.5px]"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setFollowTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
                取消
              </button>
              <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">
                保存跟进
              </button>
            </div>
          </form>
        </div>
      )}

      {convertTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form onSubmit={(e) => void handleConvert(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">储备房源转正 — {convertTarget.propertyAddress}</h3>
            {modalError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
            )}
            <MwSelect
              size="md"
              value={convertForm.communityId || communities?.[0]?.id || ''}
              onChange={(e) => setConvertForm({ ...convertForm, communityId: e.target.value })}
              className="w-full"
            >
              {communities?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.communityName}
                </option>
              ))}
            </MwSelect>
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                aria-label="转正门牌号"
                placeholder="门牌号"
                value={convertForm.doorNumber}
                onChange={(e) => setConvertForm({ ...convertForm, doorNumber: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 text-[12px]"
              />
              <input
                required
                aria-label="转正房间号"
                placeholder="房间号"
                value={convertForm.roomNumber}
                onChange={(e) => setConvertForm({ ...convertForm, roomNumber: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 text-[12px]"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                aria-label="转正挂牌月租"
                placeholder="挂牌月租"
                value={convertForm.pricingAmount}
                onChange={(e) => setConvertForm({ ...convertForm, pricingAmount: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 font-mono text-[12px]"
              />
              <input
                aria-label="转正收房底价"
                required={!convertPriceHidden}
                placeholder={convertPriceHidden ? '无权查看，留空沿用原底价' : '收房底价'}
                value={convertForm.ownerFloorPrice}
                onChange={(e) => setConvertForm({ ...convertForm, ownerFloorPrice: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 font-mono text-[12px]"
              />
            </div>
            {convertPriceHidden && (
              <p className="text-[11px] text-[#9a5b10]" data-testid="convert-price-redacted-hint">
                业主底价无权查看，留空沿用原底价；挂牌月租请按实际定价填写。
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setConvertTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
                取消
              </button>
              <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">
                确认转正式房源
              </button>
            </div>
          </form>
        </div>
      )}

      {operationLogsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <div className="w-full max-w-2xl space-y-3 rounded-[16px] bg-white p-5 text-[12px] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
              <h3 className="text-[15px] font-semibold text-[#191b2e]">操作日志</h3>
              <button
                type="button"
                aria-label="关闭操作日志"
                onClick={() => setOperationLogsOpen(false)}
                className="rounded p-1 text-[#8b8fa3]"
              >
                ×
              </button>
            </div>
            {operationLogs.length === 0 ? (
              <p className="py-6 text-center text-[12px] text-[#8b8fa3]">暂无操作日志</p>
            ) : (
              <table className="w-full text-[11.5px]">
                <thead>
                  <tr className="text-[#8b8fa3]">
                    <th className="text-left font-normal">时间</th>
                    <th className="text-left font-normal">操作人</th>
                    <th className="text-left font-normal">动作</th>
                    <th className="text-left font-normal">摘要</th>
                  </tr>
                </thead>
                <tbody>
                  {operationLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-1 font-mono text-[#647189]">{log.operatedAt.slice(0, 16).replace('T', ' ')}</td>
                      <td className="py-1 text-[#191b2e]">{log.operatorName}</td>
                      <td className="py-1 text-[#4f5368]">{log.actionCode}</td>
                      <td className="max-w-[240px] truncate py-1 text-[#4f5368]" title={log.summary ?? ''}>
                        {log.summary || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {batchSalesmanOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form
            onSubmit={(e) => void handleSubmitBatchSalesman(e)}
            aria-label="批量修改储备房源业务员"
            className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">批量修改储备房源业务员</h3>
              <button
                type="button"
                aria-label="关闭批量修改业务员"
                onClick={() => setBatchSalesmanOpen(false)}
                className="rounded p-1 text-[#8b8fa3]"
              >
                ×
              </button>
            </div>

            {modalError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
            )}

            <div className="rounded-[10px] border border-[#bfd6ff] bg-[#e4eeff]/50 px-3 py-2 text-[12px] text-[#185bb1] tabular-nums">
              当前已勾选 <strong>{selectedIds.length}</strong> 条储备房源；若未勾选则自动选中当前列表中所选「原业务员」的全部房源。
            </div>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">原业务员（选填，未勾选时按当前列表该业务员房源转移）</span>
              <MwSelect
                aria-label="原业务员"
                size="sm"
                value={batchSalesmanForm.oldSalesmanMemberId}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, oldSalesmanMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">不限原业务员（按勾选 ID 转移）</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </MwSelect>
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">目标新业务员 *</span>
              <MwSelect
                aria-label="目标新业务员"
                size="sm"
                value={batchSalesmanForm.newSalesmanMemberId}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, newSalesmanMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">请选择新业务员</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </MwSelect>
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">目标跟进人（选填，留空跟随新业务员）</span>
              <MwSelect
                aria-label="目标跟进人"
                size="sm"
                value={batchSalesmanForm.newFollowerMemberId}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, newFollowerMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">跟随新业务员</option>
                {members.map((m) => (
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

      <MwConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除储备房源确认"
        description={`确认删除储备房源「${deleteTarget?.propertyAddress || ''}」吗？若有未完结储备审批单将同步撤回。`}
        confirmText="确认删除"
        loading={deleting}
        error={modalError}
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <QftDetailModal
        open={Boolean(detailHousing)}
        title={`储备收房线索 · ${detailHousing?.propertyAddress || ''}`}
        subtitle={`${detailHousing?.storeName || ''} · ${detailHousing?.ownerSurname || '业主'}`}
        badges={
          detailHousing
            ? [
                {
                  label: (RESERVE_PLATE_BADGES[detailHousing.plateType] || RESERVE_PLATE_BADGES.PRIVATE).label,
                  className: (RESERVE_PLATE_BADGES[detailHousing.plateType] || RESERVE_PLATE_BADGES.PRIVATE).className,
                },
                {
                  label: AUDIT_GATE_LABELS[detailHousing.auditStatus] || detailHousing.auditStatus,
                  className: 'rounded-full border border-[#dce4ec] bg-[#f8fbff] px-2.5 py-0.5 text-[11px] text-[#526077]',
                },
              ]
            : []
        }
        tabs={[
          { key: 'info', label: '房源线索档案' },
          { key: 'followups', label: '跟进记录', count: detailHousing?.followUpLogs?.length ?? 0 },
        ]}
        activeTab={detailTab}
        onTabChange={(k) => setDetailTab(k as typeof detailTab)}
        rightRail={
          detailHousing && (
            <div className="space-y-3 text-[12px]">
              <div className="space-y-1.5 rounded-lg border border-[#e2e8f0] bg-white p-3 text-[#475569]">
                <div className="font-semibold text-[#191b2e]">收房评估概要</div>
                <div className="flex justify-between">
                  <span>业务类型</span>
                  <span className="text-[#191b2e]">{BUSINESS_TYPE_LABELS[detailHousing.businessType] || detailHousing.businessType}</span>
                </div>
                <div className="flex justify-between">
                  <span>预期拿房价</span>
                  <span className="font-mono font-semibold text-[#191b2e]">
                    {detailHousing.expectedPrice ? `¥${detailHousing.expectedPrice}` : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>适合业态</span>
                  <span className="text-[#191b2e]">
                    {formatReserveHousingSuitableTypes(detailHousing.suitableTypes).join(' / ') || '—'}
                  </span>
                </div>
              </div>
            </div>
          )
        }
        onClose={() => setDetailHousing(null)}
      >
        {detailHousing && detailTab === 'info' && (
          <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
            <div>
              <span className="text-[#647189]">归属门店：</span>
              <strong className="text-[#191b2e]">{detailHousing.storeName}</strong>
            </div>
            <div>
              <span className="text-[#647189]">拟收物业地址：</span>
              <strong className="text-[#191b2e]">{detailHousing.propertyAddress}</strong>
            </div>
            <div>
              <span className="text-[#647189]">区域 / 商圈：</span>
              <span className="text-[#191b2e]">
                {[detailHousing.areaName, detailHousing.businessAreaName].filter(Boolean).join(' / ') || '—'}
              </span>
            </div>
            <div>
              <span className="text-[#647189]">门牌号：</span>
              <span className="text-[#191b2e]">{detailHousing.doorNumber || '—'}</span>
            </div>
            <div>
              <span className="text-[#647189]">户型：</span>
              <span className="text-[#191b2e]">{formatReserveHousingLayout(detailHousing) || '—'}</span>
            </div>
            <div>
              <span className="text-[#647189]">业主姓氏：</span>
              <span className="text-[#191b2e]">{detailHousing.ownerSurname || '—'}</span>
            </div>
            <div>
              <span className="text-[#647189]">联系电话：</span>
              <span className="font-mono text-[#191b2e]">{detailHousing.ownerPhoneMasked || '—'}</span>
            </div>
            <div>
              <span className="text-[#647189]">来源渠道：</span>
              <span className="text-[#191b2e]">
                {detailHousing.sourceChannelCode
                  ? CRM_SOURCE_CHANNEL_LABELS[detailHousing.sourceChannelCode] || detailHousing.sourceChannelCode
                  : '—'}
              </span>
            </div>
            <div>
              <span className="text-[#647189]">归属业务员：</span>
              <span className="font-medium text-[#185bb1]">
                {detailHousing.salesmanMemberId ? memberMap.get(detailHousing.salesmanMemberId) || '已指派' : '未分配'}
              </span>
            </div>
            <div>
              <span className="text-[#647189]">最近跟进时间：</span>
              <span className="font-mono text-[#191b2e]">
                {detailHousing.followUpAt ? detailHousing.followUpAt.slice(0, 16).replace('T', ' ') : '—'}
              </span>
            </div>
          </div>
        )}
        {detailHousing && detailTab === 'followups' && (
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!inlineFollowText.trim()) return;
                setInlineFollowSaving(true);
                try {
                  await apiRequest(`/api/v1/crm/reserve-housings/${detailHousing.id}`, {
                    method: 'PATCH',
                    body: { followUpNow: true, followUpNote: inlineFollowText.trim() },
                  });
                  const newEntry: FollowUpLogEntry = {
                    id: String(Date.now()),
                    content: inlineFollowText.trim(),
                    actorName: profileDisplayName || '我',
                    createdAt: new Date().toISOString(),
                  };
                  setDetailHousing((prev) =>
                    prev ? { ...prev, followUpLogs: [newEntry, ...(prev.followUpLogs || [])] } : null,
                  );
                  setInlineFollowText('');
                  onNotice('已追加储备房源跟进记录');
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
                placeholder="输入新的收房跟进纪要..."
                className="flex-1 rounded-[8px] border border-[#dce4ec] px-3 py-1.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
              />
              <button type="submit" disabled={inlineFollowSaving} className="mw-btn-primary px-3 py-1.5 text-[12px] font-medium">
                {inlineFollowSaving ? '提交中...' : '新增跟进'}
              </button>
            </form>
            <div className="space-y-2">
              {!detailHousing.followUpLogs || detailHousing.followUpLogs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#dce4ec] p-6 text-center text-[12px] text-[#8b8fa3]">
                  暂无历史跟进记录
                </div>
              ) : (
                detailHousing.followUpLogs.map((log) => (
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
    </>
  );
}

'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Edit3,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Trophy,
  UserCheck,
} from 'lucide-react';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { useWorkStores } from '@/lib/work-stores';
import { apiRequest } from '@/lib/api';
import {
  AUDIT_GATE_LABELS,
  BUSINESS_TYPE_LABELS,
  CRM_SOURCE_CHANNEL_LABELS,
  RESERVE_PLATE_BADGES,
} from '@/lib/labels';
import type { FollowUpLogEntry, ReserveHousingRow } from './crm-types';
import {
  buildReserveHousingConvertBody,
  buildReserveHousingCreateBody,
  buildReserveHousingListQuery,
  buildReserveHousingUpdateBody,
} from './reserve-housing-requests';

export interface ReserveHousingTabProps {
  /** 顶部页签按钮由 page.tsx 传入，保证两个视图共用同一段切换按钮。 */
  tabButtons: React.ReactNode;
  /** 当前用户是否可展示批量修改业务员入口。 */
  canBatchSalesman: boolean;
  selectedIds: string[];
  onSelectedIdsChange: (ids: string[]) => void;
  onOpenBatchSalesman: () => void;
  onOpenProtectSettings: () => void;
  onOpenRankings: () => void;
  onRefresh: () => Promise<void>;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  /** 列表请求失败时由 page.tsx 统一提示。 */
  errorMessage?: string | null;
  statusNotice?: string | null;
  memberMap: Map<string, string>;
  profileCompanyId: string | undefined;
  profileDisplayName: string | undefined;
}

export function ReserveHousingTab({
  tabButtons,
  canBatchSalesman,
  selectedIds,
  onSelectedIdsChange,
  onOpenBatchSalesman,
  onOpenProtectSettings,
  onOpenRankings,
  onRefresh,
  onNotice,
  onError,
  errorMessage,
  statusNotice,
  memberMap,
  profileCompanyId,
  profileDisplayName,
}: ReserveHousingTabProps) {
  void profileCompanyId;
  const [plateFilter, setPlateFilter] = useState<string>('');
  const [storeFilter, setStoreFilter] = useState<string>('');
  const [businessTypeFilter, setBusinessTypeFilter] = useState<string>('');
  const [auditStatusFilter, setAuditStatusFilter] = useState<string>('');
  const [keyword, setKeyword] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);

  const [openRowMenu, setOpenRowMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const [newHousingOpen, setNewHousingOpen] = useState(false);
  const [rhForm, setRhForm] = useState({
    storeId: '',
    businessType: 'JOINT' as 'CENTRALIZED' | 'WHOLE' | 'JOINT',
    plateType: 'PRIVATE' as 'PRIVATE' | 'PUBLIC',
    propertyAddress: '',
    ownerSurname: '',
    ownerPhone: '',
    sourceChannelCode: 'walk_in',
    renovationState: '',
    expectedPrice: '',
  });

  const [editHousingTarget, setEditHousingTarget] = useState<ReserveHousingRow | null>(null);
  const [editRhForm, setEditRhForm] = useState({
    businessType: 'JOINT' as 'CENTRALIZED' | 'WHOLE' | 'JOINT',
    plateType: 'PRIVATE' as 'PRIVATE' | 'PUBLIC',
    propertyAddress: '',
    ownerSurname: '',
    ownerPhone: '',
    sourceChannelCode: 'walk_in',
    renovationState: '',
    expectedPrice: '',
  });

  const [followHousingTarget, setFollowHousingTarget] = useState<ReserveHousingRow | null>(null);
  const [followNote, setFollowNote] = useState('');
  const [deleteHousingTarget, setDeleteHousingTarget] = useState<ReserveHousingRow | null>(null);
  const [deleting, setDeleting] = useState(false);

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

  const { data: housings } = useQuery({
    queryKey: ['reserve-housings', profileCompanyId, plateFilter, storeFilter, businessTypeFilter, auditStatusFilter],
    enabled: Boolean(profileCompanyId),
    queryFn: async () => {
      const query = buildReserveHousingListQuery({
        plateType: plateFilter,
        storeId: storeFilter,
        businessType: businessTypeFilter,
        auditStatus: auditStatusFilter,
      });
      return (await apiRequest<ReserveHousingRow[]>(`/api/v1/crm/reserve-housings?${query}`)).data;
    },
  });

  const { data: stores } = useWorkStores();

  const { data: communities } = useQuery({
    queryKey: ['crm-communities', profileCompanyId],
    enabled: Boolean(profileCompanyId && convertTarget),
    queryFn: async () => (await apiRequest<{ id: string; communityName: string }[]>('/api/v1/properties/communities')).data,
  });

  const filteredHousings = useMemo(() => {
    const list = housings || [];
    const q = keyword.trim().toLowerCase();
    if (!q) return list;
    return list.filter((rh) =>
      [rh.propertyAddress, rh.ownerSurname, rh.ownerPhoneMasked, rh.storeName, rh.renovationState]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [housings, keyword]);

  const pagedHousings = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredHousings.slice(start, start + pageSize);
  }, [filteredHousings, page, pageSize]);

  const resetFilters = () => {
    setPlateFilter('');
    setStoreFilter('');
    setBusinessTypeFilter('');
    setAuditStatusFilter('');
    setKeyword('');
    setPage(1);
  };

  const handleCreateReserveHousing = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    onError('');
    try {
      await apiRequest('/api/v1/crm/reserve-housings', {
        method: 'POST',
        body: buildReserveHousingCreateBody(rhForm),
      });
      setNewHousingOpen(false);
      setRhForm({ ...rhForm, propertyAddress: '', ownerSurname: '', ownerPhone: '', renovationState: '', expectedPrice: '' });
      onNotice('已录入储备收房线索，默认置于私盘保护期');
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleEditReserveHousing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editHousingTarget) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-housings/${editHousingTarget.id}`, {
        method: 'PATCH',
        body: buildReserveHousingUpdateBody(editRhForm),
      });
      setEditHousingTarget(null);
      onNotice('已保存储备房源修改');
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleSaveHousingFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!followHousingTarget || !followNote.trim()) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-housings/${followHousingTarget.id}`, {
        method: 'PATCH',
        body: { followUpNow: true, followUpNote: followNote.trim() },
      });
      setFollowHousingTarget(null);
      setFollowNote('');
      onNotice('已记录储备房源跟进流水');
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleDeleteReserveHousing = async () => {
    if (!deleteHousingTarget) return;
    setDeleting(true);
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-housings/${deleteHousingTarget.id}`, { method: 'DELETE' });
      setDeleteHousingTarget(null);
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
    onError('');
    try {
      const commId = convertForm.communityId || communities?.[0]?.id;
      const res = await apiRequest<{ houseCode: string }>(`/api/v1/crm/reserve-housings/${convertTarget.id}/convert`, {
        method: 'POST',
        body: buildReserveHousingConvertBody(convertForm, commId),
      });
      setConvertTarget(null);
      onNotice(`储备房源已成功转为正式房源 (${res.data.houseCode})，已同步扣减配额并上架房态图`);
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const activeHousingForMenu = openRowMenu ? filteredHousings.find((r) => r.id === openRowMenu.id) || null : null;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-4">
        {tabButtons}
        <div className="flex flex-wrap items-center gap-2 py-1.5">
          {canBatchSalesman && (
            <button
              type="button"
              onClick={onOpenBatchSalesman}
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
            onClick={onOpenRankings}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <Trophy className="h-3.5 w-3.5 text-[#eb9b12]" />
            数据统计
          </button>
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setNewHousingOpen(true);
            }}
            className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            录入房源
          </button>
        </div>
      </div>

      <div className="space-y-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">店面：</span>
            <MwSelect
              aria-label="储备房源店面"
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
              aria-label="储备房源业务类型"
              size="xs"
              value={businessTypeFilter}
              onChange={(e) => {
                setBusinessTypeFilter(e.target.value);
                setPage(1);
              }}
              className="min-w-[96px]"
            >
              <option value="">全部</option>
              <option value="JOINT">合租</option>
              <option value="WHOLE">整租</option>
              <option value="CENTRALIZED">集中</option>
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">盘源：</span>
            <MwSelect
              aria-label="盘源筛选"
              size="xs"
              value={plateFilter}
              onChange={(e) => {
                setPlateFilter(e.target.value);
                setPage(1);
              }}
              className="min-w-[96px]"
            >
              <option value="">全部</option>
              <option value="PRIVATE">私盘</option>
              <option value="PUBLIC">公盘</option>
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">拿房审核：</span>
            <MwSelect
              aria-label="拿房审核状态"
              size="xs"
              value={auditStatusFilter}
              onChange={(e) => {
                setAuditStatusFilter(e.target.value);
                setPage(1);
              }}
              className="min-w-[104px]"
            >
              <option value="">全部</option>
              <option value="PENDING">审核中</option>
              <option value="APPROVED">审核通过</option>
              <option value="REJECTED">审核驳回</option>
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
        </div>
      </div>

      {errorMessage && (
        <div className="mx-4 mt-2.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
          {errorMessage}
        </div>
      )}
      {statusNotice && (
        <div className="mx-4 mt-2.5 rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
          {statusNotice}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        <div className="mw-saas-sheet-body">
          <table className="mw-qft-table">
            <thead>
              <tr>
                <th className="w-9 px-3">
                  <input
                    type="checkbox"
                    aria-label="全选当前页储备房源"
                    checked={pagedHousings.length > 0 && pagedHousings.every((rh) => selectedIds.includes(rh.id))}
                    onChange={(e) => onSelectedIdsChange(e.target.checked ? pagedHousings.map((rh) => rh.id) : [])}
                  />
                </th>
                <th>店面</th>
                <th>业务类型</th>
                <th>物业地址</th>
                <th>业主姓氏</th>
                <th>联系电话</th>
                <th>来源渠道</th>
                <th>业务员</th>
                <th>装修情况</th>
                <th>业主报价（元）</th>
                <th>盘源</th>
                <th>拿房审核</th>
                <th>最新跟进</th>
                <th className="mw-qft-sticky-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {pagedHousings.length === 0 ? (
                <tr>
                  <td colSpan={14} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                    暂无符合条件的储备房源线索
                  </td>
                </tr>
              ) : (
                pagedHousings.map((rh) => {
                  const plate = RESERVE_PLATE_BADGES[rh.plateType] || RESERVE_PLATE_BADGES.PRIVATE;
                  const salesmanName = rh.salesmanMemberId ? memberMap.get(rh.salesmanMemberId) : null;
                  return (
                    <tr key={rh.id}>
                      <td className="px-3">
                        <input
                          type="checkbox"
                          aria-label={`选择储备房源 ${rh.propertyAddress}`}
                          checked={selectedIds.includes(rh.id)}
                          onChange={(e) =>
                            onSelectedIdsChange(
                              e.target.checked ? [...selectedIds, rh.id] : selectedIds.filter((id) => id !== rh.id),
                            )
                          }
                        />
                      </td>
                      <td className="font-medium text-[#191b2e]">{rh.storeName}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                        {BUSINESS_TYPE_LABELS[rh.businessType] || rh.businessType}
                      </td>
                      <td className="max-w-[220px] truncate px-3 py-2 font-medium text-[#191b2e]" title={rh.propertyAddress}>
                        {rh.propertyAddress}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.ownerSurname || '—'}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">{rh.ownerPhoneMasked || '—'}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                        {rh.sourceChannelCode
                          ? CRM_SOURCE_CHANNEL_LABELS[rh.sourceChannelCode] || rh.sourceChannelCode
                          : '线下开发'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-[#185bb1]">{salesmanName || '未分配'}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.renovationState || '未填'}</td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e] tabular-nums">
                        {rh.expectedPrice ? `¥${rh.expectedPrice}` : '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <span className={plate.className}>{plate.label}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <span className="rounded-full border border-[#dce4ec] bg-[#f8fbff] px-2 py-0.5 text-[11px] text-[#526077]">
                          {AUDIT_GATE_LABELS[rh.auditStatus] || rh.auditStatus}
                        </span>
                      </td>
                      <td className="max-w-[200px] truncate px-3 py-2 text-[#647189]" title={rh.followUpLogs?.[0]?.content || ''}>
                        {rh.followUpLogs?.[0]?.content || '—'}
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
                                setConvertForm({
                                  communityId: '',
                                  doorNumber: '608室',
                                  roomNumber: rh.businessType === 'JOINT' ? 'A卧' : '整套',
                                  pricingAmount: rh.expectedPrice || '5000.00',
                                  ownerFloorPrice: rh.expectedPrice || '4000.00',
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
                              setFollowHousingTarget(rh);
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
                                y: Math.min(rect.bottom + 6, window.innerHeight - 170),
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
              <span className="text-[#9a5b10]">待审批 {filteredHousings.filter((r) => r.auditStatus === 'PENDING').length}</span>
              <span className="text-[#216c54]">已过审 {filteredHousings.filter((r) => r.auditStatus === 'APPROVED').length}</span>
            </div>
          }
        />
      </div>

      {activeHousingForMenu && openRowMenu && (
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
              setEditRhForm({
                businessType: activeHousingForMenu.businessType,
                plateType: activeHousingForMenu.plateType,
                propertyAddress: activeHousingForMenu.propertyAddress,
                ownerSurname: activeHousingForMenu.ownerSurname || '',
                ownerPhone: '',
                sourceChannelCode: activeHousingForMenu.sourceChannelCode || 'walk_in',
                renovationState: activeHousingForMenu.renovationState || '',
                expectedPrice: activeHousingForMenu.expectedPrice || '',
              });
              setEditHousingTarget(activeHousingForMenu);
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
              void handleTogglePlate(activeHousingForMenu);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-[#526077]" />
            转{activeHousingForMenu.plateType === 'PRIVATE' ? '公盘' : '私盘'}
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
              setDeleteHousingTarget(activeHousingForMenu);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            删除线索
          </button>
        </div>
      )}

      {newHousingOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form onSubmit={(e) => void handleCreateReserveHousing(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">录入收房储备线索</h3>
            {modalError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <MwSelect
                size="md"
                value={rhForm.businessType}
                onChange={(e) => setRhForm({ ...rhForm, businessType: e.target.value as typeof rhForm.businessType })}
                className="w-full"
              >
                <option value="JOINT">合租</option>
                <option value="WHOLE">整租</option>
                <option value="CENTRALIZED">集中式</option>
              </MwSelect>
              <MwSelect
                size="md"
                value={rhForm.plateType}
                onChange={(e) => setRhForm({ ...rhForm, plateType: e.target.value as typeof rhForm.plateType })}
                className="w-full"
              >
                <option value="PRIVATE">私盘保护</option>
                <option value="PUBLIC">公盘共享</option>
              </MwSelect>
            </div>
            <input
              required
              placeholder="物业地址（门牌可脱敏）"
              value={rhForm.propertyAddress}
              onChange={(e) => setRhForm({ ...rhForm, propertyAddress: e.target.value })}
              className="h-[36px] w-full rounded border border-[#dce4ec] px-2.5 text-[13px]"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                placeholder="业主姓氏"
                value={rhForm.ownerSurname}
                onChange={(e) => setRhForm({ ...rhForm, ownerSurname: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
              />
              <input
                placeholder="业主手机"
                value={rhForm.ownerPhone}
                onChange={(e) => setRhForm({ ...rhForm, ownerPhone: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
              />
              <input
                placeholder="预期底价 (元)"
                value={rhForm.expectedPrice}
                onChange={(e) => setRhForm({ ...rhForm, expectedPrice: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <MwSelect
                size="md"
                value={rhForm.sourceChannelCode}
                onChange={(e) => setRhForm({ ...rhForm, sourceChannelCode: e.target.value })}
                className="w-full"
              >
                {Object.entries(CRM_SOURCE_CHANNEL_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    来源：{l}
                  </option>
                ))}
              </MwSelect>
              <input
                placeholder="装修状况（选填，如精装修拎包）"
                value={rhForm.renovationState}
                onChange={(e) => setRhForm({ ...rhForm, renovationState: e.target.value })}
                className="h-[36px] w-full rounded border border-[#dce4ec] px-2.5 text-[12px]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setNewHousingOpen(false)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
                取消
              </button>
              <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">
                保存线索
              </button>
            </div>
          </form>
        </div>
      )}

      {editHousingTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form onSubmit={(e) => void handleEditReserveHousing(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">编辑储备房源</h3>
            {modalError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <MwSelect
                size="md"
                value={editRhForm.businessType}
                onChange={(e) => setEditRhForm({ ...editRhForm, businessType: e.target.value as typeof editRhForm.businessType })}
                className="w-full"
              >
                <option value="JOINT">合租</option>
                <option value="WHOLE">整租</option>
                <option value="CENTRALIZED">集中式</option>
              </MwSelect>
              <MwSelect
                size="md"
                value={editRhForm.plateType}
                onChange={(e) => setEditRhForm({ ...editRhForm, plateType: e.target.value as typeof editRhForm.plateType })}
                className="w-full"
              >
                <option value="PRIVATE">私盘保护</option>
                <option value="PUBLIC">公盘共享</option>
              </MwSelect>
            </div>
            <input
              required
              placeholder="物业地址"
              value={editRhForm.propertyAddress}
              onChange={(e) => setEditRhForm({ ...editRhForm, propertyAddress: e.target.value })}
              className="h-[36px] w-full rounded border border-[#dce4ec] px-2.5 text-[13px]"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                placeholder="业主姓氏"
                value={editRhForm.ownerSurname}
                onChange={(e) => setEditRhForm({ ...editRhForm, ownerSurname: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
              />
              <input
                placeholder="新手机号(留空不变)"
                value={editRhForm.ownerPhone}
                onChange={(e) => setEditRhForm({ ...editRhForm, ownerPhone: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2 text-[12px]"
              />
              <input
                placeholder="预期底价"
                value={editRhForm.expectedPrice}
                onChange={(e) => setEditRhForm({ ...editRhForm, expectedPrice: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2 font-mono text-[12px]"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <MwSelect
                size="md"
                value={editRhForm.sourceChannelCode}
                onChange={(e) => setEditRhForm({ ...editRhForm, sourceChannelCode: e.target.value })}
                className="w-full"
              >
                {Object.entries(CRM_SOURCE_CHANNEL_LABELS).map(([k, l]) => (
                  <option key={k} value={k}>
                    来源：{l}
                  </option>
                ))}
              </MwSelect>
              <input
                placeholder="装修状况"
                value={editRhForm.renovationState}
                onChange={(e) => setEditRhForm({ ...editRhForm, renovationState: e.target.value })}
                className="h-[36px] w-full rounded border border-[#dce4ec] px-2.5 text-[12px]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditHousingTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
                取消
              </button>
              <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">
                保存修改
              </button>
            </div>
          </form>
        </div>
      )}

      {followHousingTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form onSubmit={(e) => void handleSaveHousingFollowUp(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">储备房源跟进 — {followHousingTarget.propertyAddress}</h3>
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
            <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-2.5 text-[11.5px]">
              <div className="font-semibold text-[#526077]">历史跟进记录 ({followHousingTarget.followUpLogs?.length ?? 0})</div>
              {(!followHousingTarget.followUpLogs || followHousingTarget.followUpLogs.length === 0) && (
                <div className="text-[#8b8fa3]">暂无跟进备注</div>
              )}
              {followHousingTarget.followUpLogs?.map((log) => (
                <div key={log.id} className="rounded border border-[#dce4ec]/70 bg-white px-2.5 py-1.5">
                  <div className="text-[#191b2e]">{log.content}</div>
                  <div className="mt-0.5 text-[10px] text-[#8b8fa3]">
                    {log.actorName} · {new Date(log.createdAt).toLocaleString('zh-CN')}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setFollowHousingTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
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
                placeholder="门牌号"
                value={convertForm.doorNumber}
                onChange={(e) => setConvertForm({ ...convertForm, doorNumber: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 text-[12px]"
              />
              <input
                required
                placeholder="房间号"
                value={convertForm.roomNumber}
                onChange={(e) => setConvertForm({ ...convertForm, roomNumber: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 text-[12px]"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                placeholder="挂牌月租"
                value={convertForm.pricingAmount}
                onChange={(e) => setConvertForm({ ...convertForm, pricingAmount: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 font-mono text-[12px]"
              />
              <input
                required
                placeholder="收房底价"
                value={convertForm.ownerFloorPrice}
                onChange={(e) => setConvertForm({ ...convertForm, ownerFloorPrice: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 font-mono text-[12px]"
              />
            </div>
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

      <MwConfirmDialog
        open={Boolean(deleteHousingTarget)}
        title="删除储备房源确认"
        description={`确认删除储备房源「${deleteHousingTarget?.propertyAddress || ''}」吗？若有未完结储备审批单将同步撤回。`}
        confirmText="确认删除"
        loading={deleting}
        error={modalError}
        onConfirm={handleDeleteReserveHousing}
        onCancel={() => setDeleteHousingTarget(null)}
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
                  <span>装修状况</span>
                  <span className="text-[#191b2e]">{detailHousing.renovationState || '未填'}</span>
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
                  : '线下开发'}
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

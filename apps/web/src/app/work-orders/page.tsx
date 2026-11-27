'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Edit3,
  Plus,
  Receipt,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useWorkStores } from '@/lib/work-stores';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import {
  CREDIT_POST_LABELS,
  SHIFT_TYPE_LABELS,
  WORK_ORDER_KIND_LABELS,
  WORK_ORDER_RESPONSIBILITY_LABELS,
  WORK_ORDER_SOURCE_LABELS,
  WORK_ORDER_STATUS_BADGES,
} from '@/lib/labels';

interface WorkOrderRow {
  id: string;
  orderNo: string;
  storeId?: string;
  storeName: string;
  roomId: string;
  houseCode?: string | null;
  roomLabel: string;
  kind: string;
  source: string;
  description: string;
  expectedVisitAt?: string | null;
  directEnterRepair: boolean;
  preAuditStatus: string;
  orderStatus: string;
  dispatcherName: string | null;
  assigneeName: string | null;
  confirmerName: string | null;
  butlerMemberId?: string | null;
  butlerName?: string | null;
  responsibility: string;
  collectCost: string;
  partsCost: string;
  intersectionDone: boolean;
  creditPostStatus: string;
  financeBillId: string | null;
  aiReturnVisitFlag: boolean;
  tenantCommentRating: number | null;
  tenantCommentText: string | null;
  version: number;
  createdAt: string;
}

interface WorkOrderSummary {
  total: number;
  bySource: { PC: number; APP: number; WECHAT_TENANT: number; SYSTEM_AUTO: number };
  collectTotal: string;
  partsTotal: string;
  unpostedCount: number;
}

interface ShiftPlanRow {
  id: string;
  memberId: string | null;
  staffName: string;
  storeId: string | null;
  shiftDate: string | null;
  shiftType: 'MORNING' | 'AFTERNOON' | 'NIGHT' | 'FULL_DAY';
  startTime: string;
  endTime: string;
  maxOrders: number;
  workOrderKinds: string[];
  isActive: boolean;
  remark: string | null;
  createdAt: string;
}

interface ShiftPlanListData {
  summary: { total: number; activeCount: number; totalCapacity: number };
  items: ShiftPlanRow[];
}

function WorkOrdersContent() {
  const { profile, hasPermission } = useAuth();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const urlKind = searchParams.get('kind') || '';
  const [viewMode, setViewMode] = useState<'orders' | 'shifts'>('orders');
  const [sourceFilter, setSourceFilter] = useState('');
  const [kindFilter, setKindFilter] = useState(
    urlKind === 'CLEANING' ? 'CLEANING' : 'REPAIR',
  );
  useEffect(() => {
    if (urlKind === 'REPAIR' || urlKind === 'CLEANING') {
      setViewMode('orders');
      setKindFilter(urlKind);
    }
  }, [urlKind]);

  const [storeFilter, setStoreFilter] = useState('');
  const [butlerFilter, setButlerFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [creditPostFilter, setCreditPostFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [orderActionMenu, setOrderActionMenu] = useState<{ order: WorkOrderRow; x: number; y: number } | null>(null);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);

  useEffect(() => {
    if (!orderActionMenu) return;
    const close = () => setOrderActionMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [orderActionMenu]);

  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<WorkOrderRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorkOrderRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dispatchTarget, setDispatchTarget] = useState<WorkOrderRow | null>(null);
  const [assigneeId, setAssigneeId] = useState('');
  const [completeTarget, setCompleteTarget] = useState<WorkOrderRow | null>(null);
  const [completeForm, setCompleteForm] = useState({
    responsibility: 'COMPANY' as 'COMPANY' | 'TENANT' | 'LANDLORD' | 'THIRD_PARTY',
    collectCost: '0.00',
    partsCost: '0.00',
    tenantCommentRating: '5',
    tenantCommentText: '',
  });
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [detailOrder, setDetailOrder] = useState<WorkOrderRow | null>(null);
  const [detailTab, setDetailTab] = useState<'info' | 'progress' | 'finance'>('info');

  const [form, setForm] = useState({
    storeId: '',
    roomId: '',
    kind: 'REPAIR' as 'REPAIR' | 'CLEANING' | 'PATROL',
    source: 'PC' as 'PC' | 'APP' | 'WECHAT_TENANT',
    butlerMemberId: '',
    expectedVisitAt: '',
    description: '',
    directEnterRepair: false,
    responsibility: 'COMPANY' as 'COMPANY' | 'TENANT' | 'LANDLORD' | 'THIRD_PARTY',
    collectCost: '0.00',
    partsCost: '0.00',
  });
  const [editForm, setEditForm] = useState({
    roomId: '',
    kind: 'REPAIR' as 'REPAIR' | 'CLEANING' | 'PATROL',
    source: 'PC' as 'PC' | 'APP' | 'WECHAT_TENANT',
    butlerMemberId: '',
    expectedVisitAt: '',
    description: '',
    directEnterRepair: false,
    responsibility: 'COMPANY' as 'COMPANY' | 'TENANT' | 'LANDLORD' | 'THIRD_PARTY',
    collectCost: '0.00',
    partsCost: '0.00',
  });

  // Shift Plan states
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [editingShift, setEditingShift] = useState<ShiftPlanRow | null>(null);
  const [shiftSaving, setShiftSaving] = useState(false);
  const [deleteShiftTarget, setDeleteShiftTarget] = useState<ShiftPlanRow | null>(null);
  const [shiftForm, setShiftForm] = useState({
    memberId: '',
    staffName: '',
    storeId: '',
    shiftDate: new Date().toISOString().slice(0, 10),
    shiftType: 'FULL_DAY' as 'MORNING' | 'AFTERNOON' | 'NIGHT' | 'FULL_DAY',
    startTime: '09:00',
    endTime: '18:00',
    maxOrders: '10',
    workOrderKinds: ['REPAIR', 'CLEANING'] as string[],
    isActive: true,
    remark: '',
  });

  const params = new URLSearchParams({ page: '1', pageSize: '100' });
  if (sourceFilter) params.set('source', sourceFilter);
  if (kindFilter) params.set('kind', kindFilter);
  if (storeFilter) params.set('storeId', storeFilter);
  if (butlerFilter) params.set('butlerMemberId', butlerFilter);
  if (statusFilter) params.set('orderStatus', statusFilter);
  if (creditPostFilter) params.set('creditPostStatus', creditPostFilter);

  const { data: stores } = useWorkStores();

  const { data: members } = useQuery({
    queryKey: ['wo-members', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (await apiRequest<Array<{ id: string; displayName: string; positionName: string }>>('/api/v1/org/members?pageSize=100'))
        .data,
  });

  const { data: orders } = useQuery({
    queryKey: [
      'work-orders',
      profile?.companyId,
      sourceFilter,
      kindFilter,
      storeFilter,
      butlerFilter,
      statusFilter,
      creditPostFilter,
    ],
    enabled: Boolean(profile && viewMode === 'orders'),
    queryFn: async () => (await apiRequest<WorkOrderRow[]>(`/api/v1/work-orders?${params.toString()}`)).data,
  });

  const { data: shiftPlansData } = useQuery({
    queryKey: ['work-order-shift-plans', profile?.companyId],
    enabled: Boolean(profile && viewMode === 'shifts'),
    queryFn: async () => (await apiRequest<ShiftPlanListData>('/api/v1/work-orders/shift-plans')).data,
  });

  const filteredOrders = useMemo(() => {
    const list = orders || [];
    const q = keyword.trim().toLowerCase();
    if (!q) return list;
    return list.filter((o) =>
      [o.orderNo, o.houseCode, o.roomLabel, o.description, o.assigneeName, o.butlerName, o.storeName]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [orders, keyword]);

  const pagedOrders = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredOrders.slice(start, start + pageSize);
  }, [filteredOrders, page, pageSize]);

  const resetFilters = () => {
    setSourceFilter('');
    setStoreFilter('');
    setButlerFilter('');
    setStatusFilter('');
    setCreditPostFilter('');
    setKeyword('');
    setPage(1);
  };

  const { data: summary } = useQuery({
    queryKey: ['work-orders-summary', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<WorkOrderSummary>('/api/v1/work-orders/summary')).data,
  });

  const { data: rooms } = useQuery({
    queryKey: ['wo-rooms', profile?.companyId],
    enabled: Boolean(profile && (createOpen || Boolean(editTarget))),
    queryFn: async () =>
      (
        await apiRequest<Array<{ id: string; storeId: string; houseCode: string; roomNumber: string; communityName?: string }>>(
          '/api/v1/rooms?pageSize=100',
        )
      ).data,
  });

  const storeMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of stores ?? []) m.set(s.id, s.storeName);
    return m;
  }, [stores]);

  const refreshOrders = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['work-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['work-orders-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['work-order-shift-plans'] }),
      queryClient.invalidateQueries({ queryKey: ['finance-bills'] }),
    ]);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    setErrorMsg(null);
    const chosenRoom = rooms?.find((r) => r.id === form.roomId) || rooms?.[0];
    if (!chosenRoom) {
      setModalError('请先选择关联房源房间');
      return;
    }
    try {
      await apiRequest('/api/v1/work-orders', {
        method: 'POST',
        body: {
          storeId: chosenRoom.storeId,
          roomId: chosenRoom.id,
          kind: form.kind,
          source: form.source,
          description: form.description,
          expectedVisitAt: form.expectedVisitAt ? new Date(form.expectedVisitAt).toISOString() : null,
          directEnterRepair: form.directEnterRepair,
          responsibility: form.responsibility,
          butlerMemberId: form.butlerMemberId || null,
          collectCost: normalizeMoneyInput(form.collectCost),
          partsCost: normalizeMoneyInput(form.partsCost),
        },
      });
      setCreateOpen(false);
      setForm({
        ...form,
        description: '',
        expectedVisitAt: '',
        butlerMemberId: '',
        collectCost: '0.00',
        partsCost: '0.00',
      });
      setStatusNotice('已创建全渠道维修/保洁工单');
      await refreshOrders();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleUpdateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/work-orders/${editTarget.id}`, {
        method: 'PATCH',
        body: {
          roomId: editForm.roomId,
          kind: editForm.kind,
          source: editForm.source,
          description: editForm.description,
          expectedVisitAt: editForm.expectedVisitAt ? new Date(editForm.expectedVisitAt).toISOString() : null,
          directEnterRepair: editForm.directEnterRepair,
          responsibility: editForm.responsibility,
          butlerMemberId: editForm.butlerMemberId || null,
          collectCost: normalizeMoneyInput(editForm.collectCost),
          partsCost: normalizeMoneyInput(editForm.partsCost),
          version: editTarget.version,
        },
      });
      setEditTarget(null);
      setStatusNotice(`已保存工单 ${editTarget.orderNo} 的内容、管家与费用修改`);
      await refreshOrders();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setModalError(null);
    try {
      await apiRequest(`/api/v1/work-orders/${deleteTarget.id}`, { method: 'DELETE' });
      setStatusNotice(`已删除工单 ${deleteTarget.orderNo}`);
      setSelectedOrderIds((prev) => prev.filter((id) => id !== deleteTarget.id));
      setDeleteTarget(null);
      await refreshOrders();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const handleBatchDelete = async () => {
    if (selectedOrderIds.length === 0) return;
    setDeleting(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ deletedCount: number; skippedPostedCount: number }>(
        '/api/v1/work-orders/batch-delete',
        { method: 'POST', body: { orderIds: selectedOrderIds } },
      );
      setBatchDeleteOpen(false);
      setSelectedOrderIds([]);
      setStatusNotice(
        `批量删除完成：已删除 ${res.data.deletedCount} 条工单${
          res.data.skippedPostedCount > 0 ? `，自动跳过 ${res.data.skippedPostedCount} 条已入账工单` : ''
        }`,
      );
      await refreshOrders();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const handleTransition = async (wo: WorkOrderRow, nextStatus: string) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/api/v1/work-orders/${wo.id}/transition`, {
        method: 'POST',
        body: { nextStatus, version: wo.version },
      });
      setStatusNotice(`工单 ${wo.orderNo} 状态已推进`);
      await refreshOrders();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handlePostToFinance = async (wo: WorkOrderRow) => {
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ pendingApproval?: boolean; approvalNo?: string; billCode?: string; billAmount: string }>(
        `/api/v1/work-orders/${wo.id}/post-to-finance`,
        {
          method: 'POST',
          body: { version: wo.version },
        },
      );
      if (res.data.pendingApproval) {
        setStatusNotice(
          `已开启维修入账审核：已发起审批单 ${res.data.approvalNo} (¥${res.data.billAmount})，审批通过后将自动入账`,
        );
      } else {
        setStatusNotice(`工单 ${wo.orderNo} 已核准入账，自动生成财务账单 ${res.data.billCode} (¥${res.data.billAmount})`);
      }
      await refreshOrders();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleConfirmDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispatchTarget) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/work-orders/${dispatchTarget.id}/transition`, {
        method: 'POST',
        body: {
          nextStatus: 'DISPATCHED',
          assigneeMemberId: assigneeId || members?.[0]?.id || null,
          version: dispatchTarget.version,
        },
      });
      setStatusNotice(`工单 ${dispatchTarget.orderNo} 已指派维修/保洁负责人`);
      setDispatchTarget(null);
      await refreshOrders();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completeTarget) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/work-orders/${completeTarget.id}/transition`, {
        method: 'POST',
        body: {
          nextStatus: 'COMPLETED_WAIT_CONFIRM',
          responsibility: completeForm.responsibility,
          collectCost: normalizeMoneyInput(completeForm.collectCost),
          partsCost: normalizeMoneyInput(completeForm.partsCost),
          intersectionDone: true,
          tenantCommentRating: Number(completeForm.tenantCommentRating || 5),
          tenantCommentText: completeForm.tenantCommentText,
          version: completeTarget.version,
        },
      });
      setStatusNotice(
        `工单 ${completeTarget.orderNo} 已完工交差${completeTarget.kind === 'CLEANING' ? '（保洁房源已自动清除脏房标记）' : ''}`,
      );
      setCompleteTarget(null);
      await refreshOrders();
      await queryClient.invalidateQueries({ queryKey: ['rooms'] });
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  // Shift Plan Handlers
  const openCreateShift = () => {
    setEditingShift(null);
    setModalError(null);
    setShiftForm({
      memberId: members?.[0]?.id || '',
      staffName: members?.[0]?.displayName || '',
      storeId: stores?.[0]?.id || '',
      shiftDate: new Date().toISOString().slice(0, 10),
      shiftType: 'FULL_DAY',
      startTime: '09:00',
      endTime: '18:00',
      maxOrders: '10',
      workOrderKinds: ['REPAIR', 'CLEANING'],
      isActive: true,
      remark: '',
    });
    setShiftModalOpen(true);
  };

  const openEditShift = (sp: ShiftPlanRow) => {
    setEditingShift(sp);
    setModalError(null);
    setShiftForm({
      memberId: sp.memberId || '',
      staffName: sp.staffName,
      storeId: sp.storeId || '',
      shiftDate: sp.shiftDate || '',
      shiftType: sp.shiftType,
      startTime: sp.startTime,
      endTime: sp.endTime,
      maxOrders: String(sp.maxOrders),
      workOrderKinds: sp.workOrderKinds?.length ? sp.workOrderKinds : ['REPAIR'],
      isActive: sp.isActive,
      remark: sp.remark || '',
    });
    setShiftModalOpen(true);
  };

  const handleSaveShift = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    if (!shiftForm.staffName.trim()) {
      setModalError('请填写排班员工姓名');
      return;
    }
    setShiftSaving(true);
    try {
      const payload = {
        memberId: shiftForm.memberId || null,
        staffName: shiftForm.staffName.trim(),
        storeId: shiftForm.storeId || null,
        ...(shiftForm.shiftDate ? { shiftDate: shiftForm.shiftDate } : {}),
        shiftType: shiftForm.shiftType,
        startTime: shiftForm.startTime,
        endTime: shiftForm.endTime,
        maxOrders: Math.max(1, Number(shiftForm.maxOrders || 10)),
        workOrderKinds: shiftForm.workOrderKinds.length > 0 ? shiftForm.workOrderKinds : ['REPAIR'],
        isActive: shiftForm.isActive,
        remark: shiftForm.remark.trim() || null,
      };
      if (editingShift) {
        await apiRequest(`/api/v1/work-orders/shift-plans/${editingShift.id}`, {
          method: 'PUT',
          body: payload,
        });
        setStatusNotice(`已更新「${payload.staffName}」排班计划`);
      } else {
        await apiRequest('/api/v1/work-orders/shift-plans', {
          method: 'POST',
          body: payload,
        });
        setStatusNotice(`已新增「${payload.staffName}」排班计划`);
      }
      setShiftModalOpen(false);
      await refreshOrders();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setShiftSaving(false);
    }
  };

  const handleConfirmDeleteShift = async () => {
    if (!deleteShiftTarget) return;
    setModalError(null);
    setDeleting(true);
    try {
      await apiRequest(`/api/v1/work-orders/shift-plans/${deleteShiftTarget.id}`, { method: 'DELETE' });
      setStatusNotice(`已删除「${deleteShiftTarget.staffName}」的排班计划`);
      setDeleteShiftTarget(null);
      await refreshOrders();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const canManage = hasPermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE);

  return (
    <AppShell>
      <div className="mw-saas-sheet">
        <h1 className="sr-only">维修保洁</h1>

        {/* QFT 1:1 维修 | 保洁 Tabs & Right 综合查询 + 添加外部维修 + 设置 */}
        <div className="mw-saas-sheet-toolbar">
          <div className="flex items-center gap-6">
            {[
              { k: 'REPAIR', l: '维修' },
              { k: 'CLEANING', l: '保洁' },
            ].map((s) => (
              <button
                key={s.k}
                type="button"
                onClick={() => {
                  setViewMode('orders');
                  setKindFilter(s.k);
                  setPage(1);
                }}
                className={`relative whitespace-nowrap py-1.5 text-[13.5px] transition ${
                  viewMode === 'orders' && kindFilter === s.k
                    ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:-bottom-[10px] after:h-[2px] after:bg-[#245ce5]'
                    : 'text-[#526077] hover:text-[#191b2e]'
                }`}
              >
                {s.l}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {viewMode === 'orders' ? (
              <>
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
                  <input
                    value={keyword}
                    onChange={(e) => {
                      setKeyword(e.target.value);
                      setPage(1);
                    }}
                    placeholder="综合查询：物业地址、房源编号、门牌号、客户电话、维修人员、维修编号、上报事件"
                    className="mw-input w-72 pl-8"
                  />
                </div>
                {canManage && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setForm((prev) => ({
                        ...prev,
                        kind: kindFilter === 'CLEANING' ? 'CLEANING' : 'REPAIR',
                      }));
                      setCreateOpen(true);
                    }}
                    className="mw-btn mw-btn-primary"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {kindFilter === 'CLEANING' ? '登记保洁' : '添加外部维修'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewMode('shifts')}
                  className="mw-btn mw-btn-outline"
                >
                  <CalendarClock className="h-3.5 w-3.5 text-[#245ce5]" />
                  设置
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setViewMode('orders')}
                  className="mw-btn mw-btn-outline"
                >
                  返回列表
                </button>
                {canManage && (
                  <button type="button" onClick={openCreateShift} className="mw-btn mw-btn-primary">
                    <Plus className="h-3.5 w-3.5" />
                    新增排班
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Filter Strip */}
        {viewMode === 'orders' ? (
          <div className="mw-saas-sheet-filters justify-start">
            <div className="flex items-center gap-1">
              <span className="text-[#647189]">店面：</span>
              <MwSelect
                aria-label="工单店面筛选"
                size="xs"
                value={storeFilter}
                onChange={(e) => {
                  setStoreFilter(e.target.value);
                  setPage(1);
                }}
                className="min-w-[112px]"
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
              <span className="text-[#647189]">工单管家：</span>
              <MwSelect
                aria-label="工单管家筛选"
                size="xs"
                value={butlerFilter}
                onChange={(e) => {
                  setButlerFilter(e.target.value);
                  setPage(1);
                }}
                className="min-w-[112px]"
              >
                <option value="">全部管家</option>
                {(members || []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </MwSelect>
            </div>

            <div className="flex items-center gap-1">
              <span className="text-[#647189]">来源渠道：</span>
              <MwSelect
                aria-label="来源渠道筛选"
                size="xs"
                value={sourceFilter}
                onChange={(e) => {
                  setSourceFilter(e.target.value);
                  setPage(1);
                }}
                className="min-w-[104px]"
              >
                <option value="">全部渠道</option>
                <option value="WECHAT_TENANT">微信报修</option>
                <option value="PC">PC后台</option>
                <option value="APP">管家App</option>
                <option value="SYSTEM_AUTO">系统自动</option>
              </MwSelect>
            </div>

            <div className="flex items-center gap-1">
              <span className="text-[#647189]">工单状态：</span>
              <MwSelect
                aria-label="工单状态筛选"
                size="xs"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="min-w-[112px]"
              >
                <option value="">全部状态</option>
                <option value="PRE_AUDIT_PENDING">待客服审核</option>
                <option value="SUBMITTED">待派单</option>
                <option value="DISPATCHED">已派工待接单</option>
                <option value="IN_PROGRESS">上门维修中</option>
                <option value="COMPLETED_WAIT_CONFIRM">待交差验收</option>
                <option value="POSTED_TO_FINANCE">已财务入账</option>
                <option value="CLOSED_ARCHIVED">已回访归档</option>
              </MwSelect>
            </div>

            <div className="flex items-center gap-1">
              <span className="text-[#647189]">审核入账：</span>
              <MwSelect
                aria-label="入账状态筛选"
                size="xs"
                value={creditPostFilter}
                onChange={(e) => {
                  setCreditPostFilter(e.target.value);
                  setPage(1);
                }}
                className="min-w-[104px]"
              >
                <option value="">全部</option>
                <option value="UNPOSTED">未入账</option>
                <option value="PENDING_POST">待财务入账</option>
                <option value="POSTED">已生成账单</option>
              </MwSelect>
            </div>

            <button type="button" onClick={resetFilters} className="mw-btn mw-btn-outline">
              <RotateCcw className="h-3 w-3" />
              重置
            </button>
          </div>
        ) : (
          <div className="mw-saas-sheet-filters text-[12px] tabular-nums">
            <div className="flex flex-wrap items-center gap-3 text-[#526077]">
              <span>
                排班计划总数：<strong className="text-[#191b2e]">{shiftPlansData?.summary?.total ?? 0}</strong>
              </span>
              <span>
                生效启用：<strong className="text-[#216c54]">{shiftPlansData?.summary?.activeCount ?? 0}</strong>
              </span>
              <span>
                总接单产能上限：<strong className="text-[#185bb1]">{shiftPlansData?.summary?.totalCapacity ?? 0} 单</strong>
              </span>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="mx-4 mt-2.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
            {errorMsg}
          </div>
        )}
        {statusNotice && (
          <div className="mx-4 mt-2.5 rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
            {statusNotice}
          </div>
        )}

        {viewMode === 'orders' ? (
          <>
            <div className="mw-saas-sheet-body">
              <table className="mw-qft-table">
                <thead>
                  <tr>
                    <th className="w-9 px-3">
                      <input
                        type="checkbox"
                        aria-label="全选当前页工单"
                        checked={pagedOrders.length > 0 && pagedOrders.every((o) => selectedOrderIds.includes(o.id))}
                        onChange={(e) =>
                          setSelectedOrderIds(e.target.checked ? pagedOrders.map((o) => o.id) : [])
                        }
                      />
                    </th>
                    <th>{kindFilter === 'CLEANING' ? '保洁编号' : '维修编号'}</th>
                    <th>房源编号</th>
                    <th>店面</th>
                    <th>{kindFilter === 'CLEANING' ? '保洁类型' : '维修类型'}</th>
                    <th>报修来源</th>
                    <th>物业地址</th>
                    <th>上报事件</th>
                    <th>工单管家</th>
                    <th>期望时间</th>
                    <th>责任归属</th>
                    <th>{kindFilter === 'CLEANING' ? '保洁人员' : '维修人员'}</th>
                    <th>收租客费</th>
                    <th>配件花费</th>
                    <th>进展</th>
                    <th>审核入账</th>
                    <th>登记时间</th>
                    <th className="mw-qft-sticky-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedOrders.length === 0 ? (
                    <tr>
                      <td colSpan={18} className="px-4 py-12 text-center text-[#8b8fa3]">
                        暂无匹配的维修/保洁工单记录
                      </td>
                    </tr>
                  ) : (
                    pagedOrders.map((wo) => {
                      const stBadge = WORK_ORDER_STATUS_BADGES[wo.orderStatus] || WORK_ORDER_STATUS_BADGES.SUBMITTED;
                      const postBadge = CREDIT_POST_LABELS[wo.creditPostStatus] || CREDIT_POST_LABELS.UNPOSTED;
                      return (
                        <tr key={wo.id}>
                          <td className="px-3">
                            <input
                              type="checkbox"
                              aria-label={`选择工单 ${wo.orderNo}`}
                              checked={selectedOrderIds.includes(wo.id)}
                              onChange={(e) =>
                                setSelectedOrderIds((prev) =>
                                  e.target.checked ? [...prev, wo.id] : prev.filter((id) => id !== wo.id),
                                )
                              }
                            />
                          </td>
                          <td className="font-mono font-semibold text-[#245ce5]">
                            <button
                              type="button"
                              onClick={() => {
                                setDetailTab('info');
                                setDetailOrder(wo);
                              }}
                              className="hover:underline"
                            >
                              {wo.orderNo}
                            </button>
                          </td>
                          <td className="whitespace-nowrap font-mono text-[#4f5368]">{wo.houseCode || '—'}</td>
                          <td className="whitespace-nowrap text-[#4f5368]">{wo.storeName}</td>
                          <td className="whitespace-nowrap text-[#191b2e]">
                            {WORK_ORDER_KIND_LABELS[wo.kind] || wo.kind}
                          </td>
                          <td className="whitespace-nowrap text-[#4f5368]">
                            {WORK_ORDER_SOURCE_LABELS[wo.source] || wo.source}
                          </td>
                          <td className="max-w-[180px] truncate font-medium text-[#191b2e]" title={wo.roomLabel}>
                            {wo.roomLabel}
                          </td>
                          <td className="max-w-[200px] truncate text-[#647189]" title={wo.description}>
                            {wo.description}
                          </td>
                          <td className="whitespace-nowrap text-[#185bb1] font-medium">
                            {wo.butlerName || '未分配'}
                          </td>
                          <td className="whitespace-nowrap font-mono text-[#526077] tabular-nums">
                            {wo.expectedVisitAt ? wo.expectedVisitAt.slice(0, 16).replace('T', ' ') : '—'}
                          </td>
                          <td className="whitespace-nowrap text-[#4f5368]">
                            {WORK_ORDER_RESPONSIBILITY_LABELS[wo.responsibility] || wo.responsibility}
                          </td>
                          <td className="whitespace-nowrap text-[#191b2e]">{wo.assigneeName || '待指派'}</td>
                          <td className="whitespace-nowrap font-mono text-[#191b2e] tabular-nums">¥{wo.collectCost}</td>
                          <td className="whitespace-nowrap font-mono text-[#647189] tabular-nums">¥{wo.partsCost}</td>
                          <td className="whitespace-nowrap">
                            <span className={stBadge.className}>{stBadge.label}</span>
                          </td>
                          <td className="whitespace-nowrap">
                            <span className={postBadge.className}>{postBadge.label}</span>
                          </td>
                          <td className="whitespace-nowrap font-mono text-[#647189] tabular-nums">
                            {wo.createdAt.slice(0, 16).replace('T', ' ')}
                          </td>
                          <td className="mw-qft-sticky-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setDetailTab('info');
                                  setDetailOrder(wo);
                                }}
                                className="mw-qft-btn-view"
                              >
                                查看
                              </button>
                              {wo.orderStatus === 'PRE_AUDIT_PENDING' && (
                                <button
                                  type="button"
                                  onClick={() => void handleTransition(wo, 'SUBMITTED')}
                                  className="mw-qft-btn-more"
                                >
                                  <ShieldCheck className="h-3 w-3" /> 审核
                                </button>
                              )}
                              {wo.orderStatus === 'SUBMITTED' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setModalError(null);
                                    setAssigneeId('');
                                    setDispatchTarget(wo);
                                  }}
                                  className="mw-qft-btn-more"
                                >
                                  <Wrench className="h-3 w-3" /> 派单
                                </button>
                              )}
                              {(wo.orderStatus === 'DISPATCHED' || wo.orderStatus === 'IN_PROGRESS') && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setModalError(null);
                                    setCompleteForm({
                                      responsibility: wo.responsibility as typeof completeForm.responsibility,
                                      collectCost: wo.collectCost,
                                      partsCost: wo.partsCost,
                                      tenantCommentRating: '5',
                                      tenantCommentText: '',
                                    });
                                    setCompleteTarget(wo);
                                  }}
                                  className="mw-qft-btn-view"
                                >
                                  <ClipboardCheck className="h-3 w-3" /> 交差
                                </button>
                              )}
                              {wo.creditPostStatus === 'UNPOSTED' &&
                                (Number(wo.collectCost) > 0 || Number(wo.partsCost) > 0) && (
                                  <button
                                    type="button"
                                    onClick={() => void handlePostToFinance(wo)}
                                    className="mw-qft-btn-more"
                                  >
                                    <Receipt className="h-3 w-3" /> 入账
                                  </button>
                                )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  setOrderActionMenu({
                                    order: wo,
                                    x: Math.min(rect.right - 132, window.innerWidth - 144),
                                    y: Math.min(rect.bottom + 6, window.innerHeight - 150),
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
              total={filteredOrders.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
              leftSummary={
                <div className="flex flex-wrap items-center gap-3 text-[12px] text-[#526077] tabular-nums">
                  {selectedOrderIds.length > 0 && canManage && (
                    <button
                      type="button"
                      onClick={() => setBatchDeleteOpen(true)}
                      className="inline-flex items-center gap-1 rounded-[6px] border border-[#f3c9cb] bg-[#fff6f5] px-2.5 py-0.5 text-[11.5px] font-medium text-[#a43e42] hover:bg-[#ffe8e6]"
                    >
                      <Trash2 className="h-3 w-3" /> 批量删除 ({selectedOrderIds.length})
                    </button>
                  )}
                  <span>
                    微信报修：<strong className="text-[#191b2e]">{summary?.bySource.WECHAT_TENANT ?? 0}</strong> 条
                  </span>
                  <span>
                    后台/App：
                    <strong className="text-[#191b2e]">
                      {(summary?.bySource.PC ?? 0) + (summary?.bySource.APP ?? 0)}
                    </strong>{' '}
                    条
                  </span>
                  <span>
                    待入账：<strong className="text-[#9a5b10]">{summary?.unpostedCount ?? 0}</strong> 单
                  </span>
                  <span className="font-mono">
                    收租客费：<strong className="text-[#216c54]">¥{summary?.collectTotal ?? '0.00'}</strong> · 配件花费：
                    <strong className="text-[#191b2e]">¥{summary?.partsTotal ?? '0.00'}</strong>
                  </span>
                </div>
              }
            />
          </>
        ) : (
          <div className="mw-saas-sheet-body">
            <table className="mw-qft-table">
              <thead>
                <tr>
                  <th>员工姓名</th>
                  <th>所属门店</th>
                  <th>排班日期</th>
                  <th>班次</th>
                  <th>工作时段</th>
                  <th>接单上限</th>
                  <th>负责工单类型</th>
                  <th>状态</th>
                  <th>备注</th>
                  <th className="mw-qft-sticky-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {(!shiftPlansData?.items || shiftPlansData.items.length === 0) ? (
                  <tr>
                    <td colSpan={10} className="px-4 py-12 text-center text-[#8b8fa3]">
                      暂无维修保洁排班计划，点击右上角「新增排班计划」配置
                    </td>
                  </tr>
                ) : (
                  shiftPlansData.items.map((sp) => (
                    <tr key={sp.id}>
                      <td className="font-medium text-[#191b2e]">{sp.staffName}</td>
                      <td className="text-[#4f5368]">{(sp.storeId && storeMap.get(sp.storeId)) || '全门店通用'}</td>
                      <td className="font-mono text-[#647189] tabular-nums">{sp.shiftDate || '长期轮值'}</td>
                      <td>
                        <span className="rounded bg-[#e4eeff] px-2 py-0.5 text-[11px] font-medium text-[#185bb1]">
                          {SHIFT_TYPE_LABELS[sp.shiftType] || sp.shiftType}
                        </span>
                      </td>
                      <td className="font-mono text-[#191b2e] tabular-nums">
                        {sp.startTime} ~ {sp.endTime}
                      </td>
                      <td className="font-mono font-semibold text-[#185bb1] tabular-nums">{sp.maxOrders} 单/班</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {(sp.workOrderKinds ?? []).map((k) => (
                            <span
                              key={k}
                              className="rounded border border-[#dce4ec] bg-[#f8fafc] px-1.5 py-0.5 text-[11px] text-[#4f5368]"
                            >
                              {WORK_ORDER_KIND_LABELS[k] || k}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${
                            sp.isActive
                              ? 'border-[#bfe5d2] bg-[#edf8f2] text-[#216c54]'
                              : 'border-[#dce4ec] bg-[#f3f6fa] text-[#647189]'
                          }`}
                        >
                          {sp.isActive ? '启用中' : '已停用'}
                        </span>
                      </td>
                      <td className="max-w-[180px] truncate text-[#526077]">{sp.remark || '—'}</td>
                      <td className="mw-qft-sticky-right">
                        <div className="inline-flex items-center gap-1.5">
                          {canManage && (
                            <button type="button" onClick={() => openEditShift(sp)} className="mw-qft-btn-view">
                              <Edit3 className="h-3 w-3" /> 编辑
                            </button>
                          )}
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => {
                                setModalError(null);
                                setDeleteShiftTarget(sp);
                              }}
                              className="inline-flex h-[26px] items-center rounded-[5px] border border-[#f3c9cb] bg-[#fff6f5] px-2 text-[#a43e42] hover:bg-[#fee2e2]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Fixed WorkOrder Row More Actions Popover */}
        {orderActionMenu && (
          <div
            style={{ top: orderActionMenu.y, left: orderActionMenu.x }}
            onClick={(e) => e.stopPropagation()}
            className="mw-popover fixed z-50 w-32 p-1.5 text-[12px]"
          >
            {(orderActionMenu.order.orderStatus === 'COMPLETED_WAIT_CONFIRM' ||
              orderActionMenu.order.orderStatus === 'POSTED_TO_FINANCE') && (
              <button
                type="button"
                onClick={() => {
                  const target = orderActionMenu.order;
                  setOrderActionMenu(null);
                  void handleTransition(target, 'CLOSED_ARCHIVED');
                }}
                className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-[#216c54]" />
                回访归档
              </button>
            )}
            {orderActionMenu.order.creditPostStatus !== 'POSTED' &&
              orderActionMenu.order.orderStatus !== 'CLOSED_ARCHIVED' &&
              orderActionMenu.order.orderStatus !== 'CANCELLED' && (
                <button
                  type="button"
                  onClick={() => {
                    const wo = orderActionMenu.order;
                    setOrderActionMenu(null);
                    setModalError(null);
                    setEditForm({
                      roomId: wo.roomId,
                      kind: wo.kind as typeof editForm.kind,
                      source: (wo.source === 'SYSTEM_AUTO' ? 'PC' : wo.source) as typeof editForm.source,
                      butlerMemberId: wo.butlerMemberId || '',
                      expectedVisitAt: wo.expectedVisitAt ? wo.expectedVisitAt.slice(0, 16) : '',
                      description: wo.description,
                      directEnterRepair: wo.directEnterRepair,
                      responsibility: wo.responsibility as typeof editForm.responsibility,
                      collectCost: wo.collectCost,
                      partsCost: wo.partsCost,
                    });
                    setEditTarget(wo);
                  }}
                  className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
                >
                  <Edit3 className="h-3.5 w-3.5 text-[#245ce5]" />
                  修改工单
                </button>
              )}
            {orderActionMenu.order.creditPostStatus !== 'POSTED' && (
              <button
                type="button"
                onClick={() => {
                  const wo = orderActionMenu.order;
                  setOrderActionMenu(null);
                  setModalError(null);
                  setDeleteTarget(wo);
                }}
                className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                删除工单
              </button>
            )}
          </div>
        )}

        {/* Create Work Order Modal */}
        {createOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleCreate(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 shadow-2xl"
            >
              <h3 className="text-[16px] font-semibold text-[#191b2e]">新建维修 / 保洁工单</h3>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <MwSelect
                size="md"
                value={form.roomId || rooms?.[0]?.id || ''}
                onChange={(e) => setForm({ ...form, roomId: e.target.value })}
                className="w-full"
              >
                {rooms?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.communityName} · {r.houseCode} · {r.roomNumber}
                  </option>
                ))}
              </MwSelect>
              <div className="grid grid-cols-3 gap-2">
                <MwSelect
                  size="md"
                  value={form.kind}
                  onChange={(e) => setForm({ ...form, kind: e.target.value as typeof form.kind })}
                  className="w-full"
                >
                  <option value="REPAIR">工程维修</option>
                  <option value="CLEANING">保洁</option>
                  <option value="PATROL">巡房</option>
                </MwSelect>
                <MwSelect
                  size="md"
                  value={form.source}
                  onChange={(e) => setForm({ ...form, source: e.target.value as typeof form.source })}
                  className="w-full"
                >
                  <option value="PC">PC后台</option>
                  <option value="APP">管家App</option>
                  <option value="WECHAT_TENANT">微信报修</option>
                </MwSelect>
                <MwSelect
                  size="md"
                  value={form.responsibility}
                  onChange={(e) => setForm({ ...form, responsibility: e.target.value as typeof form.responsibility })}
                  className="w-full"
                >
                  <option value="COMPANY">公司承担</option>
                  <option value="TENANT">租客承担</option>
                  <option value="LANDLORD">房东承担</option>
                </MwSelect>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-[#526077]">工单管家（留空自动继承房源管家）</label>
                  <MwSelect
                    size="sm"
                    value={form.butlerMemberId}
                    onChange={(e) => setForm({ ...form, butlerMemberId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    <option value="">自动继承房间管家</option>
                    {(members || []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName}
                      </option>
                    ))}
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[11px] text-[#526077]">预约上门时间</label>
                  <input
                    type="datetime-local"
                    value={form.expectedVisitAt}
                    onChange={(e) => setForm({ ...form, expectedVisitAt: e.target.value })}
                    className="mw-input mt-1 w-full font-mono"
                  />
                </div>
              </div>
              <textarea
                required
                rows={3}
                placeholder="请描述具体报修物品及故障问题（至少2字）"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="w-full rounded border border-[#dce4ec] p-2.5 text-[13px]"
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] text-[#526077]">向租客收费 (元)</label>
                  <input
                    placeholder="0.00"
                    value={form.collectCost}
                    onChange={(e) => setForm({ ...form, collectCost: e.target.value })}
                    className="mw-input mt-1 w-full font-mono"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#526077]">配件支出成本 (元)</label>
                  <input
                    placeholder="0.00"
                    value={form.partsCost}
                    onChange={(e) => setForm({ ...form, partsCost: e.target.value })}
                    className="mw-input mt-1 w-full font-mono"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-[12px] text-[#4f5368]">
                <input
                  type="checkbox"
                  checked={form.directEnterRepair}
                  onChange={(e) => setForm({ ...form, directEnterRepair: e.target.checked })}
                />
                允许师傅直接进门维修
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCreateOpen(false)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  提交工单
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Edit Work Order Modal */}
        {editTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleUpdateOrder(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 shadow-2xl"
            >
              <h3 className="text-[16px] font-semibold text-[#191b2e]">修改工单 — {editTarget.orderNo}</h3>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <MwSelect
                size="md"
                value={editForm.roomId}
                onChange={(e) => setEditForm({ ...editForm, roomId: e.target.value })}
                className="w-full"
              >
                {rooms?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.communityName} · {r.houseCode} · {r.roomNumber}
                  </option>
                ))}
              </MwSelect>
              <div className="grid grid-cols-3 gap-2">
                <MwSelect
                  size="md"
                  value={editForm.kind}
                  onChange={(e) => setEditForm({ ...editForm, kind: e.target.value as typeof editForm.kind })}
                  className="w-full"
                >
                  <option value="REPAIR">工程维修</option>
                  <option value="CLEANING">保洁</option>
                  <option value="PATROL">巡房</option>
                </MwSelect>
                <MwSelect
                  size="md"
                  value={editForm.source}
                  onChange={(e) => setEditForm({ ...editForm, source: e.target.value as typeof editForm.source })}
                  className="w-full"
                >
                  <option value="PC">PC后台</option>
                  <option value="APP">管家App</option>
                  <option value="WECHAT_TENANT">微信报修</option>
                </MwSelect>
                <MwSelect
                  size="md"
                  value={editForm.responsibility}
                  onChange={(e) =>
                    setEditForm({ ...editForm, responsibility: e.target.value as typeof editForm.responsibility })
                  }
                  className="w-full"
                >
                  <option value="COMPANY">公司承担</option>
                  <option value="TENANT">租客承担</option>
                  <option value="LANDLORD">房东承担</option>
                  <option value="THIRD_PARTY">物业/质保</option>
                </MwSelect>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-[#526077]">工单管家</label>
                  <MwSelect
                    size="sm"
                    value={editForm.butlerMemberId}
                    onChange={(e) => setEditForm({ ...editForm, butlerMemberId: e.target.value })}
                    className="mt-1 w-full"
                  >
                    <option value="">不指定 / 维持默认</option>
                    {(members || []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName}
                      </option>
                    ))}
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[11px] text-[#526077]">预约上门时间</label>
                  <input
                    type="datetime-local"
                    value={editForm.expectedVisitAt}
                    onChange={(e) => setEditForm({ ...editForm, expectedVisitAt: e.target.value })}
                    className="mw-input mt-1 w-full font-mono"
                  />
                </div>
              </div>
              <textarea
                required
                rows={3}
                value={editForm.description}
                onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                className="w-full rounded border border-[#dce4ec] p-2.5 text-[13px]"
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] text-[#526077]">向租客收费 (元)</label>
                  <input
                    value={editForm.collectCost}
                    onChange={(e) => setEditForm({ ...editForm, collectCost: e.target.value })}
                    className="mw-input mt-1 w-full font-mono"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#526077]">配件支出成本 (元)</label>
                  <input
                    value={editForm.partsCost}
                    onChange={(e) => setEditForm({ ...editForm, partsCost: e.target.value })}
                    className="mw-input mt-1 w-full font-mono"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-[12px] text-[#4f5368]">
                <input
                  type="checkbox"
                  checked={editForm.directEnterRepair}
                  onChange={(e) => setEditForm({ ...editForm, directEnterRepair: e.target.checked })}
                />
                允许师傅直接进门维修
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditTarget(null)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  保存修改
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Shift Plan Create / Edit Modal */}
        {shiftModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleSaveShift(e)}
              className="w-full max-w-lg space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2.5">
                <h3 className="text-[15.5px] font-semibold text-[#191b2e]">
                  {editingShift ? `编辑排班计划 · ${editingShift.staffName}` : '新增维修保洁排班计划'}
                </h3>
                <button type="button" onClick={() => setShiftModalOpen(false)} className="rounded p-1 text-[#8b8fa3]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">关联员工</span>
                  <MwSelect
                    size="sm"
                    value={shiftForm.memberId}
                    onChange={(e) => {
                      const m = members?.find((item) => item.id === e.target.value);
                      setShiftForm({
                        ...shiftForm,
                        memberId: e.target.value,
                        staffName: m ? m.displayName : shiftForm.staffName,
                      });
                    }}
                    className="w-full"
                  >
                    <option value="">自定义员工姓名</option>
                    {(members || []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName} {m.positionName ? `(${m.positionName})` : ''}
                      </option>
                    ))}
                  </MwSelect>
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">排班员工姓名 *</span>
                  <input
                    required
                    value={shiftForm.staffName}
                    onChange={(e) => setShiftForm({ ...shiftForm, staffName: e.target.value })}
                    className="mw-input w-full"
                  />
                </label>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">服务门店</span>
                  <MwSelect
                    size="sm"
                    value={shiftForm.storeId}
                    onChange={(e) => setShiftForm({ ...shiftForm, storeId: e.target.value })}
                    className="w-full"
                  >
                    <option value="">全门店通用</option>
                    {(stores || []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.storeName}
                      </option>
                    ))}
                  </MwSelect>
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">排班日期</span>
                  <input
                    type="date"
                    value={shiftForm.shiftDate}
                    onChange={(e) => setShiftForm({ ...shiftForm, shiftDate: e.target.value })}
                    className="mw-input w-full font-mono"
                  />
                  <span className="block text-[10.5px] text-[#8b8fa3]">留空按默认日期/不修改原日期提交</span>
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">班次类型</span>
                  <MwSelect
                    size="sm"
                    value={shiftForm.shiftType}
                    onChange={(e) =>
                      setShiftForm({ ...shiftForm, shiftType: e.target.value as typeof shiftForm.shiftType })
                    }
                    className="w-full"
                  >
                    <option value="FULL_DAY">全天班</option>
                    <option value="MORNING">早班</option>
                    <option value="AFTERNOON">午班</option>
                    <option value="NIGHT">晚班</option>
                  </MwSelect>
                </label>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">上班时间</span>
                  <input
                    type="time"
                    value={shiftForm.startTime}
                    onChange={(e) => setShiftForm({ ...shiftForm, startTime: e.target.value })}
                    className="mw-input w-full font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">下班时间</span>
                  <input
                    type="time"
                    value={shiftForm.endTime}
                    onChange={(e) => setShiftForm({ ...shiftForm, endTime: e.target.value })}
                    className="mw-input w-full font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11.5px] text-[#526077]">接单上限 (单/班)</span>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={shiftForm.maxOrders}
                    onChange={(e) => setShiftForm({ ...shiftForm, maxOrders: e.target.value })}
                    className="mw-input w-full font-mono tabular-nums"
                  />
                </label>
              </div>

              <div className="space-y-1.5 rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                <div className="font-medium text-[#191b2e]">负责工单类型</div>
                <div className="flex flex-wrap gap-4">
                  {(['REPAIR', 'CLEANING', 'PATROL'] as const).map((k) => (
                    <label key={k} className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={shiftForm.workOrderKinds.includes(k)}
                        onChange={() =>
                          setShiftForm({
                            ...shiftForm,
                            workOrderKinds: shiftForm.workOrderKinds.includes(k)
                              ? shiftForm.workOrderKinds.filter((x) => x !== k)
                              : [...shiftForm.workOrderKinds, k],
                          })
                        }
                      />
                      <span>{WORK_ORDER_KIND_LABELS[k]}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between">
                <label className="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={shiftForm.isActive}
                    onChange={(e) => setShiftForm({ ...shiftForm, isActive: e.target.checked })}
                  />
                  <span>启用该排班计划</span>
                </label>
                <input
                  placeholder="备注说明（选填）"
                  value={shiftForm.remark}
                  onChange={(e) => setShiftForm({ ...shiftForm, remark: e.target.value })}
                  className="mw-input w-64"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShiftModalOpen(false)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" disabled={shiftSaving} className="mw-btn mw-btn-primary">
                  {shiftSaving ? '保存中...' : '保存排班'}
                </button>
              </div>
            </form>
          </div>
        )}

        {dispatchTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleConfirmDispatch(e)}
              className="w-full max-w-sm space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 shadow-2xl"
            >
              <h3 className="text-[16px] font-semibold text-[#191b2e]">派单指派师傅 — {dispatchTarget.orderNo}</h3>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <MwSelect
                size="md"
                value={assigneeId || members?.[0]?.id || ''}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="w-full"
              >
                {members?.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.positionName})
                  </option>
                ))}
              </MwSelect>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setDispatchTarget(null)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  确认派单
                </button>
              </div>
            </form>
          </div>
        )}

        {completeTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleConfirmComplete(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 shadow-2xl"
            >
              <h3 className="text-[16px] font-semibold text-[#191b2e]">完工定损交差 — {completeTarget.orderNo}</h3>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[11px] text-[#526077]">责任承担方</label>
                  <MwSelect
                    size="md"
                    value={completeForm.responsibility}
                    onChange={(e) =>
                      setCompleteForm({
                        ...completeForm,
                        responsibility: e.target.value as typeof completeForm.responsibility,
                      })
                    }
                    className="mt-1 w-full"
                  >
                    <option value="TENANT">租客承担</option>
                    <option value="LANDLORD">房东承担</option>
                    <option value="COMPANY">公司承担</option>
                    <option value="THIRD_PARTY">物业/质保</option>
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[11px] text-[#526077]">向租客收费</label>
                  <input
                    value={completeForm.collectCost}
                    onChange={(e) => setCompleteForm({ ...completeForm, collectCost: e.target.value })}
                    className="mw-input mt-1 w-full font-mono"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-[#526077]">配件成本</label>
                  <input
                    value={completeForm.partsCost}
                    onChange={(e) => setCompleteForm({ ...completeForm, partsCost: e.target.value })}
                    className="mw-input mt-1 w-full font-mono"
                  />
                </div>
              </div>
              <input
                value={completeForm.tenantCommentText}
                onChange={(e) => setCompleteForm({ ...completeForm, tenantCommentText: e.target.value })}
                placeholder="验收/客户回访评语"
                className="mw-input w-full"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCompleteTarget(null)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  确认完工交差
                </button>
              </div>
            </form>
          </div>
        )}

        <MwConfirmDialog
          open={Boolean(deleteTarget)}
          title="删除维修 / 保洁工单确认"
          description={`确认删除工单「${deleteTarget?.orderNo || ''}」吗？删除后将自动关闭并撤回未审批流程；已财务入账的工单不可直接删除。`}
          confirmText="确认删除"
          loading={deleting}
          error={modalError}
          onConfirm={handleConfirmDelete}
          onCancel={() => setDeleteTarget(null)}
        />

        <MwConfirmDialog
          open={Boolean(deleteShiftTarget)}
          title="确认删除排班计划"
          description={`确认删除员工「${deleteShiftTarget?.staffName || ''}」的排班计划吗？`}
          confirmText="确认删除"
          loading={deleting}
          error={modalError}
          onConfirm={handleConfirmDeleteShift}
          onCancel={() => setDeleteShiftTarget(null)}
        />

        <MwConfirmDialog
          open={batchDeleteOpen}
          title="批量删除工单确认"
          description={`确认批量删除选中的 ${selectedOrderIds.length} 条工单吗？已财务入账的工单将被自动跳过。`}
          confirmText="确认批量删除"
          tone="danger"
          loading={deleting}
          error={errorMsg}
          onConfirm={() => void handleBatchDelete()}
          onCancel={() => setBatchDeleteOpen(false)}
        />

        <QftDetailModal
          open={Boolean(detailOrder)}
          title={`工单详情 · ${detailOrder?.orderNo || ''}`}
          subtitle={`${detailOrder?.roomLabel || ''}${detailOrder?.storeName ? ` · ${detailOrder.storeName}` : ''}`}
          badges={
            detailOrder
              ? (() => {
                  const st = WORK_ORDER_STATUS_BADGES[detailOrder.orderStatus] || WORK_ORDER_STATUS_BADGES.SUBMITTED;
                  const post = CREDIT_POST_LABELS[detailOrder.creditPostStatus] || CREDIT_POST_LABELS.UNPOSTED;
                  return [
                    {
                      label: WORK_ORDER_KIND_LABELS[detailOrder.kind] || detailOrder.kind,
                      className:
                        'rounded-full border border-[#bfd6ff] bg-[#e4eeff] px-2.5 py-0.5 text-[11px] font-medium text-[#185bb1]',
                    },
                    { label: st.label, className: st.className },
                    { label: post.label, className: post.className },
                  ];
                })()
              : []
          }
          headerActions={
            detailOrder && (
              <>
                {detailOrder.orderStatus === 'PRE_AUDIT_PENDING' && (
                  <button
                    type="button"
                    onClick={() => {
                      const wo = detailOrder;
                      setDetailOrder(null);
                      void handleTransition(wo, 'SUBMITTED');
                    }}
                    className="mw-btn mw-btn-primary"
                  >
                    审核通过
                  </button>
                )}
                {detailOrder.orderStatus === 'SUBMITTED' && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setAssigneeId('');
                      setDispatchTarget(detailOrder);
                    }}
                    className="mw-btn mw-btn-primary"
                  >
                    立即派单
                  </button>
                )}
                {(detailOrder.orderStatus === 'DISPATCHED' || detailOrder.orderStatus === 'IN_PROGRESS') && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setCompleteForm({
                        responsibility: detailOrder.responsibility as typeof completeForm.responsibility,
                        collectCost: detailOrder.collectCost,
                        partsCost: detailOrder.partsCost,
                        tenantCommentRating: '5',
                        tenantCommentText: '',
                      });
                      setCompleteTarget(detailOrder);
                    }}
                    className="mw-btn mw-btn-outline"
                  >
                    完工交差
                  </button>
                )}
                {detailOrder.creditPostStatus === 'UNPOSTED' &&
                  (Number(detailOrder.collectCost) > 0 || Number(detailOrder.partsCost) > 0) && (
                    <button
                      type="button"
                      onClick={() => {
                        const wo = detailOrder;
                        setDetailOrder(null);
                        void handlePostToFinance(wo);
                      }}
                      className="mw-btn mw-btn-primary"
                    >
                      财务入账
                    </button>
                  )}
              </>
            )
          }
          tabs={[
            { key: 'info', label: '报修/保洁详情' },
            { key: 'progress', label: '派工与完工回访' },
            { key: 'finance', label: '费用与入账记录' },
          ]}
          activeTab={detailTab}
          onTabChange={(k) => setDetailTab(k as typeof detailTab)}
          rightRail={
            detailOrder && (
              <div className="space-y-3 text-[12px]">
                <div className="space-y-1.5 rounded-lg border border-[#e2e8f0] bg-white p-3 text-[#475569]">
                  <div className="font-semibold text-[#191b2e]">费用与管家概要</div>
                  <div className="flex justify-between">
                    <span>工单管家</span>
                    <span className="font-medium text-[#185bb1]">{detailOrder.butlerName || '未分配'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>责任归属</span>
                    <span className="font-medium text-[#191b2e]">
                      {WORK_ORDER_RESPONSIBILITY_LABELS[detailOrder.responsibility] || detailOrder.responsibility}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>收租客费</span>
                    <span className="font-mono font-semibold text-[#216c54] tabular-nums">
                      ¥{detailOrder.collectCost}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>配件花费</span>
                    <span className="font-mono font-semibold text-[#191b2e] tabular-nums">
                      ¥{detailOrder.partsCost}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>登记时间</span>
                    <span className="font-mono text-[#191b2e]">
                      {detailOrder.createdAt.slice(0, 16).replace('T', ' ')}
                    </span>
                  </div>
                </div>
              </div>
            )
          }
          onClose={() => setDetailOrder(null)}
        >
          {detailOrder && detailTab === 'info' && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
              <div>
                <span className="text-[#647189]">工单来源：</span>
                <strong className="text-[#191b2e]">
                  {WORK_ORDER_SOURCE_LABELS[detailOrder.source] || detailOrder.source}
                </strong>
              </div>
              <div>
                <span className="text-[#647189]">房源编号：</span>
                <span className="font-mono text-[#191b2e]">{detailOrder.houseCode || '—'}</span>
              </div>
              <div>
                <span className="text-[#647189]">工单管家：</span>
                <strong className="text-[#185bb1]">{detailOrder.butlerName || '未分配'}</strong>
              </div>
              <div>
                <span className="text-[#647189]">预约上门时间：</span>
                <span className="font-mono text-[#191b2e]">
                  {detailOrder.expectedVisitAt ? detailOrder.expectedVisitAt.slice(0, 16).replace('T', ' ') : '—'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">允许直进维修：</span>
                <span className="text-[#191b2e]">
                  {detailOrder.directEnterRepair ? '允许直接进房' : '需提前预约租客'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">工单前置审：</span>
                <span className="text-[#191b2e]">
                  {detailOrder.preAuditStatus === 'APPROVED' ? '已审核通过' : '待前置审批'}
                </span>
              </div>
              <div className="col-span-2">
                <span className="text-[#647189]">报修 / 保洁说明：</span>
                <div className="mt-1 rounded border border-[#e2e8f0] bg-white p-2.5 text-[#191b2e]">
                  {detailOrder.description || '—'}
                </div>
              </div>
            </div>
          )}

          {detailOrder && detailTab === 'progress' && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
              <div>
                <span className="text-[#647189]">派单人：</span>
                <span className="text-[#191b2e]">{detailOrder.dispatcherName || '—'}</span>
              </div>
              <div>
                <span className="text-[#647189]">维修 / 保洁员：</span>
                <strong className="text-[#191b2e]">{detailOrder.assigneeName || '待指派'}</strong>
              </div>
              <div>
                <span className="text-[#647189]">验收确认人：</span>
                <span className="text-[#191b2e]">{detailOrder.confirmerName || '—'}</span>
              </div>
              <div>
                <span className="text-[#647189]">是否完工交差：</span>
                <span className="text-[#191b2e]">{detailOrder.intersectionDone ? '已交差确认' : '未交差'}</span>
              </div>
              <div>
                <span className="text-[#647189]">AI 自动回访：</span>
                <span className="text-[#191b2e]">{detailOrder.aiReturnVisitFlag ? '已触发回访' : '未触发'}</span>
              </div>
              <div>
                <span className="text-[#647189]">租客满意度评分：</span>
                <span className="text-[#9a5b10]">
                  {detailOrder.tenantCommentRating ? `${detailOrder.tenantCommentRating} 星` : '暂无评分'}
                </span>
              </div>
              <div className="col-span-2">
                <span className="text-[#647189]">客户回访评语：</span>
                <span className="text-[#475569]">{detailOrder.tenantCommentText || '—'}</span>
              </div>
            </div>
          )}

          {detailOrder && detailTab === 'finance' && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
              <div>
                <span className="text-[#647189]">收租客费用：</span>
                <strong className="font-mono text-[#216c54] tabular-nums">¥{detailOrder.collectCost}</strong>
              </div>
              <div>
                <span className="text-[#647189]">配件成本支出：</span>
                <strong className="font-mono text-[#191b2e] tabular-nums">¥{detailOrder.partsCost}</strong>
              </div>
              <div>
                <span className="text-[#647189]">财务入账状态：</span>
                <span className="text-[#191b2e]">
                  {(CREDIT_POST_LABELS[detailOrder.creditPostStatus] || CREDIT_POST_LABELS.UNPOSTED).label}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">关联财务账单 ID：</span>
                <span className="font-mono text-[#245ce5]">{detailOrder.financeBillId || '尚未生成账单'}</span>
              </div>
            </div>
          )}
        </QftDetailModal>
      </div>
    </AppShell>
  );
}

export default function WorkOrdersPage() {
  return (
    <Suspense fallback={<div className="mw-workspace-bg min-h-screen p-8 text-sm text-[#647189]">正在加载维修保洁工单...</div>}>
      <WorkOrdersContent />
    </Suspense>
  );
}

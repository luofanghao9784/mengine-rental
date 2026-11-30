'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useWorkStores } from '@/lib/work-stores';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { CleaningTab } from '@/components/work-orders/cleaning-tab';
import {
  INITIAL_WORK_ORDER_MORE_FILTERS,
  RepairTab,
  WorkOrderAccessNotice,
  WorkOrderViewTabs,
  dispatchAssigneePlaceholder,
  initialDispatchAssigneeId,
  type WorkOrderFilterState,
  type WorkOrderMoreFilterState,
  type WorkOrderPageTabId,
  type WorkOrderTableRow,
} from '@/components/work-orders/repair-tab';
import { WorkOrderSettings } from '@/components/work-orders/work-order-settings';
import { expectedVisitAtInputValue, expectedVisitAtSubmitValue } from '@/components/work-orders/work-order-edit-date';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import {
  CREDIT_POST_LABELS,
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
  assigneeMemberId?: string | null;
  confirmerName: string | null;
  butlerMemberId?: string | null;
  butlerName?: string | null;
  preAuditApprovalId?: string | null;
  preAuditApprovalVersion?: number | null;
  preAuditReissueRequired?: boolean;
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
  doorNumber?: string | null;
  layoutText?: string | null;
  businessTypeLabel?: string | null;
  repairItemLabel?: string | null;
  registrarLabel?: string | null;
  completedAtLabel?: string | null;
  responsibilityLabel?: string | null;
  customerFeedback?: string | null;
  customerPhone?: string | null;
  taskClaimLabel?: string | null;
  progressLabel?: string | null;
  handbackLabel?: string | null;
  visitResultLabel?: string | null;
  visitRatingAt?: string | null;
  dispatchedAt?: string | null;
  creditPostLabel?: string | null;
  allowDirectEnterLabel?: string | null;
  categoryCode?: string | null;
}

interface WorkOrderSummary {
  total: number;
  bySource: { PC: number; APP: number; WECHAT_TENANT: number; SYSTEM_AUTO: number };
  collectTotal: string;
  partsTotal: string;
  collectCost?: string;
  partsCost?: string;
  wechatCount?: number;
  staffReportCount?: number;
  unpostedCount: number;
}

function moneyLiteralOrEmpty(value: string): string {
  return /^\d+(\.\d{1,2})?$/.test(value) ? value : '';
}

function shownMoneyIsPositive(value: string): boolean {
  return moneyLiteralOrEmpty(value) !== '' && Number(value) > 0;
}

function WorkOrdersContent() {
  const { profile, hasPermission } = useAuth();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const urlKind = searchParams.get('kind') || '';
  const [pageTab, setPageTab] = useState<WorkOrderPageTabId>(urlKind === 'CLEANING' ? 'CLEANING' : 'REPAIR');
  useEffect(() => {
    if (urlKind === 'REPAIR' || urlKind === 'CLEANING') setPageTab(urlKind);
  }, [urlKind]);

  const [filters, setFilters] = useState<WorkOrderFilterState>({
    statMonth: '',
    storeId: '',
    categoryCode: '',
    doorNumber: '',
    keyword: '',
    butlerMemberId: '',
  });
  const [moreFilters, setMoreFilters] = useState<WorkOrderMoreFilterState>(INITIAL_WORK_ORDER_MORE_FILTERS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);

  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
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

  const [editForm, setEditForm] = useState({
    roomId: '',
    kind: 'REPAIR' as 'REPAIR' | 'CLEANING' | 'PATROL',
    butlerMemberId: '',
    expectedVisitAt: '',
    description: '',
    directEnterRepair: false,
    responsibility: 'COMPANY' as 'COMPANY' | 'TENANT' | 'LANDLORD' | 'THIRD_PARTY',
    collectCost: '0.00',
    partsCost: '0.00',
  });

  const listKind = pageTab === 'CLEANING' ? 'CLEANING' : 'REPAIR';
  const filterQuery = useMemo(() => {
    const params = new URLSearchParams();
    params.set('kind', listKind);
    if (filters.storeId) params.set('storeId', filters.storeId);
    if (filters.keyword.trim()) params.set('keyword', filters.keyword.trim());
    if (filters.statMonth) params.set('statMonth', filters.statMonth);
    if (filters.categoryCode.trim()) params.set('categoryCode', filters.categoryCode.trim());
    if (filters.doorNumber.trim()) params.set('doorNumber', filters.doorNumber.trim());
    if (filters.butlerMemberId) params.set('butlerMemberId', filters.butlerMemberId);
    return params;
  }, [filters, listKind]);

  const { data: stores } = useWorkStores();

  const { data: members } = useQuery({
    queryKey: ['wo-members', profile?.companyId, filters.storeId],
    enabled: Boolean(profile),
    queryFn: async () => {
      const query = filters.storeId ? `?storeId=${encodeURIComponent(filters.storeId)}` : '';
      return (
        await apiRequest<Array<{ id: string; displayName: string; positionName?: string }>>(
          `/api/v1/work-orders/form-members${query}`,
        )
      ).data;
    },
  });

  const { data: dispatchMembers } = useQuery({
    queryKey: ['wo-dispatch-members', profile?.companyId, dispatchTarget?.storeId],
    enabled: Boolean(profile && dispatchTarget?.storeId),
    queryFn: async () => {
      const query = dispatchTarget?.storeId ? `?storeId=${encodeURIComponent(dispatchTarget.storeId)}` : '';
      return (
        await apiRequest<Array<{ id: string; displayName: string }>>(
          `/api/v1/work-orders/form-members${query}`,
        )
      ).data;
    },
  });

  const { data: orderPage } = useQuery({
    queryKey: ['work-orders', profile?.companyId, filterQuery.toString(), page, pageSize],
    enabled: Boolean(profile),
    queryFn: async () =>
      apiRequest<WorkOrderRow[]>(`/api/v1/work-orders?${filterQuery.toString()}&page=${page}&pageSize=${pageSize}`),
  });
  const orders = orderPage?.data ?? [];
  const orderTotal = orderPage?.meta.pagination?.total ?? orders.length;

  const { data: communities } = useQuery({
    queryKey: ['wo-communities', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<Array<{ id: string; communityName: string; cityName?: string | null }>>(
          '/api/v1/properties/communities',
        )
      ).data,
  });

  const resetFilters = () => {
    setFilters({ statMonth: '', storeId: '', categoryCode: '', doorNumber: '', keyword: '', butlerMemberId: '' });
    setMoreFilters(INITIAL_WORK_ORDER_MORE_FILTERS);
    setPage(1);
  };

  const { data: summary } = useQuery({
    queryKey: ['work-orders-summary', profile?.companyId, filterQuery.toString()],
    enabled: Boolean(profile),
    queryFn: async () =>
      (await apiRequest<WorkOrderSummary>(`/api/v1/work-orders/summary?${filterQuery.toString()}`)).data,
  });

  const { data: rooms } = useQuery({
    queryKey: ['wo-rooms', profile?.companyId],
    enabled: Boolean(profile && Boolean(editTarget)),
    queryFn: async () =>
      (
        await apiRequest<Array<{ id: string; storeId: string; houseCode: string; roomNumber: string; communityName?: string }>>(
          '/api/v1/rooms?pageSize=100',
        )
      ).data,
  });

  const refreshOrders = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['work-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['work-orders-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['finance-bills'] }),
    ]);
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
          description: editForm.description,
          expectedVisitAt: expectedVisitAtSubmitValue(editForm.expectedVisitAt, editTarget.expectedVisitAt),
          directEnterRepair: editForm.directEnterRepair,
          responsibility: editForm.responsibility,
          butlerMemberId: editForm.butlerMemberId || null,
          ...(moneyLiteralOrEmpty(editForm.collectCost)
            ? { collectCost: normalizeMoneyInput(editForm.collectCost) }
            : {}),
          ...(moneyLiteralOrEmpty(editForm.partsCost) ? { partsCost: normalizeMoneyInput(editForm.partsCost) } : {}),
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

  const handleApprovePreAudit = async (wo: WorkOrderRow) => {
    setErrorMsg(null);
    if (!wo.preAuditApprovalId || wo.preAuditApprovalVersion == null) {
      setErrorMsg('未找到待审批实例，请刷新后重试');
      return;
    }
    try {
      // 前置审核必须走统一审批决定，不能再用工单流转接口绕过 approval:business:decide。
      await apiRequest(`/api/v1/approvals/${wo.preAuditApprovalId}/decision`, {
        method: 'POST',
        body: { decision: 'APPROVE', version: wo.preAuditApprovalVersion },
      });
      setDetailOrder(null);
      setStatusNotice(`工单 ${wo.orderNo} 已审核通过`);
      await refreshOrders();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleReissuePreAudit = async (wo: WorkOrderRow) => {
    setErrorMsg(null);
    try {
      // 房源转店后旧店实例不能在新店决定；新店在原工单上重新发起前审。
      const res = await apiRequest<{ approvalNo: string }>(
        `/api/v1/work-orders/${wo.id}/reissue-pre-audit`,
        { method: 'POST' },
      );
      setDetailOrder(null);
      setStatusNotice(`工单 ${wo.orderNo} 已重新发起前审（${res.data.approvalNo}）`);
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
          // 未明确改选时不传执行人；有原执行人后端保留，没有时由当前操作者接单。
          ...(assigneeId ? { assigneeMemberId: assigneeId } : {}),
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
          ...(moneyLiteralOrEmpty(completeForm.collectCost)
            ? { collectCost: normalizeMoneyInput(completeForm.collectCost) }
            : {}),
          ...(moneyLiteralOrEmpty(completeForm.partsCost)
            ? { partsCost: normalizeMoneyInput(completeForm.partsCost) }
            : {}),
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

  const openEditOrder = (wo: WorkOrderRow) => {
    setModalError(null);
    setEditForm({
      roomId: wo.roomId,
      kind: wo.kind as typeof editForm.kind,
      butlerMemberId: wo.butlerMemberId || '',
      expectedVisitAt: expectedVisitAtInputValue(wo.expectedVisitAt),
      description: wo.description,
      directEnterRepair: wo.directEnterRepair,
      responsibility: wo.responsibility as typeof editForm.responsibility,
      collectCost: moneyLiteralOrEmpty(wo.collectCost),
      partsCost: moneyLiteralOrEmpty(wo.partsCost),
    });
    setEditTarget(wo);
  };

  const canManage = hasPermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE);
  const canDecideApproval = hasPermission(AUTH_CODES.APPROVAL_BUSINESS_DECIDE);

  const orderTabProps = {
    rows: orders,
    stores: (stores ?? []).map((store) => ({ id: store.id, storeName: store.storeName })),
    communities: communities ?? [],
    members: (members ?? []).map((member) => ({ id: member.id, displayName: member.displayName })),
    filters,
    onFiltersChange: (next: WorkOrderFilterState) => {
      setFilters(next);
      setPage(1);
    },
    moreFilters,
    onMoreFiltersChange: (next: WorkOrderMoreFilterState) => {
      setMoreFilters(next);
      setPage(1);
    },
    onReset: resetFilters,
    onOpenSettings: () => setSettingsOpen(true),
    canManage,
    selectedIds: selectedOrderIds,
    onToggleRow: (id: string, checked: boolean) => {
      setSelectedOrderIds((prev) => (checked ? [...prev, id] : prev.filter((item) => item !== id)));
    },
    onTogglePage: (checked: boolean) => {
      setSelectedOrderIds(checked ? orders.map((order) => order.id) : []);
    },
    onView: (row: WorkOrderTableRow) => {
      const found = orders.find((order) => order.id === row.id);
      if (!found) return;
      setDetailTab('info');
      setDetailOrder(found);
    },
    onEdit: (row: WorkOrderTableRow) => {
      const found = orders.find((order) => order.id === row.id);
      if (found) openEditOrder(found);
    },
    onDelete: (row: WorkOrderTableRow) => {
      const found = orders.find((order) => order.id === row.id);
      if (!found) return;
      setModalError(null);
      setDeleteTarget(found);
    },
    onBatchDelete: () => setBatchDeleteOpen(true),
    summary: {
      wechatCount: summary?.wechatCount ?? summary?.bySource.WECHAT_TENANT ?? 0,
      staffReportCount: summary?.staffReportCount ?? (summary?.bySource.PC ?? 0) + (summary?.bySource.APP ?? 0),
      collectCost: summary?.collectCost ?? summary?.collectTotal ?? '0.00',
      partsCost: summary?.partsCost ?? summary?.partsTotal ?? '0.00',
    },
    page,
    pageSize,
    total: orderTotal,
    onPageChange: setPage,
    onPageSizeChange: (size: number) => {
      setPageSize(size);
      setPage(1);
    },
  };

  if (profile && !canManage) {
    return (
      <AppShell>
        <WorkOrderAccessNotice />
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="mw-saas-sheet">
        <h1 className="sr-only">维修保洁</h1>

        {settingsOpen ? (
          <WorkOrderSettings
            stores={(stores ?? []).map((store) => ({ id: store.id, storeName: store.storeName }))}
            onBack={() => setSettingsOpen(false)}
          />
        ) : (
          <>
            <div className="mw-saas-sheet-toolbar">
              <WorkOrderViewTabs
                active={pageTab}
                onChange={(id) => {
                  setPageTab(id);
                  setFilters((prev) => ({ ...prev, categoryCode: '' }));
                  setMoreFilters((prev) => ({ ...prev, categoryCode: '' }));
                  setPage(1);
                  setSelectedOrderIds([]);
                }}
              />
            </div>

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

            {pageTab === 'CLEANING' ? <CleaningTab {...orderTabProps} /> : <RepairTab {...orderTabProps} />}
          </>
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
              <div className="grid grid-cols-2 gap-2">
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
                aria-label="派单执行人"
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="w-full"
              >
                <option value="">{dispatchAssigneePlaceholder(dispatchTarget)}</option>
                {dispatchTarget.assigneeMemberId &&
                  !dispatchMembers?.some((m) => m.id === dispatchTarget.assigneeMemberId) && (
                    <option value={dispatchTarget.assigneeMemberId}>
                      {dispatchTarget.assigneeName || '原执行人'}
                    </option>
                  )}
                {dispatchMembers?.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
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
                {detailOrder.orderStatus === 'PRE_AUDIT_PENDING' &&
                  canDecideApproval &&
                  Boolean(detailOrder.preAuditApprovalId) && (
                  <button
                    type="button"
                    onClick={() => {
                      const wo = detailOrder;
                      void handleApprovePreAudit(wo);
                    }}
                    className="mw-btn mw-btn-primary"
                  >
                    审核通过
                  </button>
                )}
                {detailOrder.orderStatus === 'PRE_AUDIT_PENDING' &&
                  detailOrder.preAuditReissueRequired &&
                  canManage && (
                    <button
                      type="button"
                      onClick={() => {
                        const wo = detailOrder;
                        void handleReissuePreAudit(wo);
                      }}
                      className="mw-btn mw-btn-primary"
                    >
                      重新发起前审
                    </button>
                  )}
                {detailOrder.orderStatus === 'SUBMITTED' && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setAssigneeId(initialDispatchAssigneeId(detailOrder));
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
                        collectCost: moneyLiteralOrEmpty(detailOrder.collectCost),
                        partsCost: moneyLiteralOrEmpty(detailOrder.partsCost),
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
                  detailOrder.orderStatus !== 'PRE_AUDIT_PENDING' &&
                  detailOrder.preAuditStatus !== 'PENDING' &&
                  (shownMoneyIsPositive(detailOrder.collectCost) || shownMoneyIsPositive(detailOrder.partsCost)) && (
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
                      {detailOrder.collectCost} 元
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>配件花费</span>
                    <span className="font-mono font-semibold text-[#191b2e] tabular-nums">
                      {detailOrder.partsCost} 元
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
                <strong className="font-mono text-[#216c54] tabular-nums">{detailOrder.collectCost} 元</strong>
              </div>
              <div>
                <span className="text-[#647189]">配件成本支出：</span>
                <strong className="font-mono text-[#191b2e] tabular-nums">{detailOrder.partsCost} 元</strong>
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

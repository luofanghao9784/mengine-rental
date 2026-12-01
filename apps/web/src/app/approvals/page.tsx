'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Check, CheckCircle2, Settings2, X } from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { ApplicationsTab } from '@/components/approvals/applications-tab';
import {
  APPROVAL_BUSINESS_TYPES,
  APPROVAL_COUPON_STATUS_OPTIONS,
  APPROVAL_GENERAL_STATUS_OPTIONS,
  BUSINESS_TYPE_OPTIONS,
  CHECKOUT_NATURE_OPTIONS,
  COUPON_NAME_OPTIONS,
  DELIVERY_TARGET_OPTIONS,
  LANDLORD_CHECKOUT_NATURE_OPTIONS,
  RESERVE_APPROVAL_NOT_OPENED,
  type BusinessApprovalColumn,
  type BusinessApprovalExtraFilter,
} from '@/components/approvals/approval-business-config';
import { BATCH_APPROVE_CONFIRM_TEXT, BatchApproveButton } from '@/components/settings/batch-approve-button';
import { ApprovalBusinessClassTabs, ApprovalSettingsDialog, type ApprovalBusinessClass } from '@/components/settings/approval-settings-dialog';
import { apiRequest } from '@/lib/api';
import {
  APPROVAL_SCENE_LABELS,
  APPROVAL_STATUS_BADGES,
  AUDIT_ALERT_TYPE_LABELS,
  BUSINESS_TYPE_LABELS,
  SNAPSHOT_KEY_LABELS,
  WORK_ORDER_RESPONSIBILITY_LABELS,
} from '@/lib/labels';
import { useWorkStores } from '@/lib/work-stores';

interface ApprovalRow {
  id: string;
  approvalNo: string;
  bizScene: string;
  bizEntityType: string;
  bizEntityId: string;
  auditStatus: string;
  currentStepNo: number;
  payloadSnapshot: Record<string, unknown>;
  submittedAt: string;
  version: number;
}

interface AuditAlertItem {
  id: string;
  alertType: string;
  severity: string;
  entityType: string;
  entityId: string;
  summaryText: string;
  amountInvolved: string | null;
  isAcknowledged: boolean;
  createdAt: string;
}

const DECISION_LABELS: Record<string, string> = {
  APPROVE: '审批通过',
  REJECT: '已驳回',
  RETURN_FOR_REVISION: '退回修改',
};

const SNAPSHOT_VALUE_LABELS: Record<string, string> = {
  ...BUSINESS_TYPE_LABELS,
  ...WORK_ORDER_RESPONSIBILITY_LABELS,
  RECEIVABLE: '应收',
  PAYABLE: '应付',
  IN: '收入',
  OUT: '支出',
  DEDUCT: '扣款',
  REFUND: '退款',
  REPAIR: '工程维修',
  CLEANING: '保洁',
  PATROL: '巡房',
  normal_expire: '到期退房',
  early_breach: '提前违约退房',
  sublease: '转租退房',
  mutual: '协商解约',
};

function formatSnapshotVal(raw: unknown): string {
  if (raw === null || raw === undefined) return '—';
  const str = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : JSON.stringify(raw);
  return SNAPSHOT_VALUE_LABELS[str] || str;
}

function extractSnapshotSummary(a: ApprovalRow) {
  const s = a.payloadSnapshot || {};
  const propertyParts = [
    s.propertyAddress,
    s.roomAddress,
    s.address,
    s.communityName,
    s.doorNumber,
    s.roomNumber,
    s.roomLabel,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => String(v).trim());
  const property = Array.from(new Set(propertyParts)).join(' · ') || '—';

  const counterpartyRaw =
    s.counterpartyName ||
    s.tenantName ||
    s.landlordName ||
    s.customerName ||
    s.ownerSurname ||
    s.name;
  const counterparty = typeof counterpartyRaw === 'string' && counterpartyRaw.trim() ? counterpartyRaw.trim() : '—';

  const amtRaw =
    s.netRefundOrCollect ??
    s.billAmount ??
    s.refundAmount ??
    s.rentPrice ??
    s.amount ??
    s.expectedPrice ??
    s.totalValue;
  const amount =
    amtRaw !== undefined && amtRaw !== null && String(amtRaw) !== ''
      ? String(amtRaw) === REDACTED_MONEY
        ? REDACTED_MONEY
        : `¥${amtRaw}`
      : '—';

  const businessType =
    typeof s.businessType === 'string' ? BUSINESS_TYPE_LABELS[s.businessType] || s.businessType : '—';

  const ownerInfo = [s.ownerSurname, s.ownerPhoneMasked].filter(Boolean).join(' · ') || counterparty;
  const expectedPrice =
    s.expectedPrice !== undefined && s.expectedPrice !== null && String(s.expectedPrice) !== ''
      ? `¥${s.expectedPrice}`
      : '—';

  const skipKeys = new Set([
    'propertyAddress',
    'roomAddress',
    'address',
    'communityName',
    'doorNumber',
    'roomNumber',
    'roomLabel',
    'counterpartyName',
    'tenantName',
    'landlordName',
    'customerName',
    'preview',
  ]);
  const digest = Object.entries(s)
    .filter(([k, v]) => !k.toLowerCase().includes('hash') && !k.toLowerCase().includes('encrypted') && !skipKeys.has(k) && v !== null && v !== '')
    .slice(0, 4)
    .map(([k, v]) => `${EXTRA_KEYS[k] || k}: ${formatSnapshotVal(v)}`)
    .join(' · ');

  return { property, counterparty, amount, businessType, ownerInfo, expectedPrice, digest: digest || '—' };
}

const EXTRA_KEYS: Record<string, string> = {
  ...SNAPSHOT_KEY_LABELS,
  businessType: '租赁业态',
  expectedMoveIn: '预计入住日',
  assetCount: '交割核验明细',
  totalValue: '资产总估值',
  orderNo: '关联工单号',
  kind: '工单类型',
  description: '工单摘要',
  billAmount: '拟入账金额',
  direction: '收支方向',
  responsibility: '责任归属',
  refundAmount: '拟退定金金额',
  reason: '申请原因',
  couponName: '代金券名称',
  couponType: '优惠类型',
  amount: '优惠金额',
  actualCheckoutDate: '实际退房日',
  checkoutTypeCode: '退租类型',
  netRefundOrCollect: '净应退(+)/应收(-)',
};

function snapshotPick(snapshot: Record<string, unknown>, keys: string[] | undefined): unknown {
  if (!keys) return undefined;
  for (const key of keys) {
    const value = snapshot[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return undefined;
}

function formatCellDate(value: unknown): string {
  if (value === undefined || value === null || String(value).trim() === '') return '—';
  const str = String(value);
  return str.length >= 16 ? str.slice(0, 16).replace('T', ' ') : str;
}

function formatCellAmount(value: unknown): string {
  if (value === undefined || value === null || String(value).trim() === '') return '—';
  const str = String(value);
  return str.startsWith('¥') ? str : `¥${str}`;
}

function textCellValue(column: BusinessApprovalColumn, row: ApprovalRow): string {
  const snapshot = row.payloadSnapshot || {};
  const raw = snapshotPick(snapshot, column.snapshotKeys);
  if (column.kind === 'amount') return formatCellAmount(raw);
  if (column.kind === 'date') return formatCellDate(raw);
  if (raw === undefined) return '—';
  if (typeof raw === 'string' || typeof raw === 'number') return String(raw);
  return JSON.stringify(raw);
}

const EMPTY_DATA_TEST_ID = 'approval-empty-state';

function ApprovalsContent() {
  const { profile, hasPermission } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const workStores = useWorkStores();

  const tabParam = searchParams.get('tab');
  const tab: 'business' | 'reserve' | 'applications' | 'todos' =
    tabParam === 'reserve' || tabParam === 'applications' || tabParam === 'todos' ? tabParam : 'business';

  const [statusFilter, setStatusFilter] = useState<string>('');
  const [sceneFilter, setSceneFilter] = useState<string>(APPROVAL_BUSINESS_TYPES[0]!.sceneCode);
  const [storeFilter, setStoreFilter] = useState<string>('');
  const [groupFilter, setGroupFilter] = useState<string>('');
  const [doorNumber, setDoorNumber] = useState<string>('');
  const [extraFilters, setExtraFilters] = useState<Record<string, string>>({});
  const [moreOpen, setMoreOpen] = useState(false);
  const [reserveStatus, setReserveStatus] = useState<string>('');
  const [reserveDoorNumber, setReserveDoorNumber] = useState<string>('');
  const [reserveSalesman, setReserveSalesman] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [gateModalOpen, setGateModalOpen] = useState(false);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [unopenedNotice, setUnopenedNotice] = useState<string | null>(null);
  const [reserveNoticeOpen, setReserveNoticeOpen] = useState(false);
  const [businessClass, setBusinessClass] = useState<ApprovalBusinessClass>('WHOLE_JOINT');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'snapshot' | 'steps'>('snapshot');

  const activeType = APPROVAL_BUSINESS_TYPES.find((item) => item.sceneCode === sceneFilter) ?? APPROVAL_BUSINESS_TYPES[0]!;
  const effectiveScene = tab === 'reserve' ? 'RESERVE_HOUSING' : activeType.sceneCode;
  const effectiveStatus = tab === 'reserve' ? reserveStatus : statusFilter;

  const params = new URLSearchParams({ pageSize: '100' });
  if (effectiveStatus) params.set('auditStatus', effectiveStatus);
  if (effectiveScene) params.set('bizScene', effectiveScene);

  const { data: approvals, isLoading } = useQuery({
    queryKey: ['approvals', profile?.companyId, tab, effectiveStatus, effectiveScene],
    enabled: Boolean(profile && (tab === 'business' || tab === 'reserve')),
    queryFn: async () => (await apiRequest<ApprovalRow[]>(`/api/v1/approvals?${params.toString()}`)).data,
  });

  const { data: approvalDetail } = useQuery({
    queryKey: ['approval-detail', profile?.companyId, detailId],
    enabled: Boolean(profile && detailId),
    queryFn: async () =>
      (
        await apiRequest<{
          id: string;
          approvalNo: string;
          steps: Array<{ id: string; stepNo: number; actorName: string; decision: string; comment: string | null; decidedAt: string }>;
        }>(`/api/v1/approvals/${detailId}`)
      ).data,
  });

  const openGateModal = () => {
    setErrorMsg(null);
    setGateModalOpen(true);
  };

  const { data: sceneCounts } = useQuery({
    queryKey: ['approvals-scene-counts', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<Record<string, number>>('/api/v1/approvals/scene-counts')).data,
  });

  const { data: allAlerts } = useQuery({
    queryKey: ['approvals-todos', profile?.companyId],
    enabled: Boolean(profile && tab === 'todos'),
    queryFn: async () => (await apiRequest<AuditAlertItem[]>('/api/v1/audit-alerts')).data,
  });

  useEffect(() => {
    if (tab === 'reserve') setReserveNoticeOpen(true);
  }, [tab]);

  const switchTab = (next: 'business' | 'reserve' | 'applications' | 'todos') => {
    setPage(1);
    router.replace(`/approvals?tab=${next}`);
  };

  const selectBusinessType = (sceneCode: string) => {
    const next = APPROVAL_BUSINESS_TYPES.find((item) => item.sceneCode === sceneCode);
    setSceneFilter(sceneCode);
    setPage(1);
    setExtraFilters({});
    setMoreOpen(false);
    setInfoNotice(null);
    if (next?.notOpenedBody) setUnopenedNotice(next.notOpenedBody);
  };

  const filteredApprovals = useMemo(() => {
    const list = approvals || [];
    const store = storeFilter.trim();
    const door = doorNumber.trim().toLowerCase();
    const checkoutNature = extraFilters.checkoutNature || extraFilters.landlordCheckoutNature || '';
    const deliveryTarget = extraFilters.deliveryTarget || '';
    const couponName = extraFilters.couponName || '';
    const businessType = extraFilters.businessType || '';
    return list.filter((a) => {
      const snapshot = a.payloadSnapshot || {};
      if (store && String(snapshot.storeName ?? '') !== store && String(snapshot.storeId ?? '') !== store) {
        return false;
      }
      if (door) {
        const property = extractSnapshotSummary(a).property.toLowerCase();
        if (!property.includes(door)) return false;
      }
      if (checkoutNature) {
        const snapshotNature = String(snapshot.checkoutNature ?? snapshot.checkoutTypeCode ?? '');
        if (snapshotNature !== checkoutNature) return false;
      }
      if (deliveryTarget) {
        const snapshotTarget = String(snapshot.targetType ?? snapshot.deliveryTarget ?? '');
        if (snapshotTarget !== deliveryTarget) return false;
      }
      if (couponName && String(snapshot.couponName ?? '') !== couponName) return false;
      if (businessType) {
        const rawBusinessType = String(snapshot.businessType ?? '');
        const labelBusinessType = BUSINESS_TYPE_LABELS[rawBusinessType] ?? rawBusinessType;
        if (rawBusinessType !== businessType && labelBusinessType !== businessType) return false;
      }
      return true;
    });
  }, [approvals, storeFilter, doorNumber, extraFilters]);

  const filteredReserveApprovals = useMemo(() => {
    const list = approvals || [];
    const door = reserveDoorNumber.trim().toLowerCase();
    if (!door) return list;
    return list.filter((a) => extractSnapshotSummary(a).property.toLowerCase().includes(door));
  }, [approvals, reserveDoorNumber]);

  const pagedApprovals = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredApprovals.slice(start, start + pageSize);
  }, [filteredApprovals, page, pageSize]);

  const pagedReserveApprovals = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredReserveApprovals.slice(start, start + pageSize);
  }, [filteredReserveApprovals, page, pageSize]);

  const pagedAlerts = useMemo(() => {
    const list = allAlerts || [];
    const start = (page - 1) * pageSize;
    return list.slice(start, start + pageSize);
  }, [allAlerts, page, pageSize]);

  const handleDecision = async (a: ApprovalRow, decision: 'APPROVE' | 'REJECT' | 'RETURN_FOR_REVISION') => {
    setErrorMsg(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/approvals/${a.id}/decision`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          decision,
          comment: decision === 'APPROVE' ? '审批通过' : decision === 'RETURN_FOR_REVISION' ? '退回补充材料' : '审批驳回',
          version: a.version,
        },
      });
      setStatusNotice(`审批单 ${a.approvalNo} 已完成处置并实时联动关联实体状态`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['approvals'] }),
        queryClient.invalidateQueries({ queryKey: ['approvals-scene-counts'] }),
        queryClient.invalidateQueries({ queryKey: ['contracts'] }),
        queryClient.invalidateQueries({ queryKey: ['reserve-housings'] }),
      ]);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleAckAlert = async (id: string) => {
    await apiRequest(`/api/v1/audit-alerts/${id}/acknowledge`, { method: 'POST' });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['approvals-todos'] }),
      queryClient.invalidateQueries({ queryKey: ['audit-alerts'] }),
    ]);
  };

  const totalPendingCount = Object.values(sceneCounts || {}).reduce((acc, v) => acc + v, 0);
  const statusOptions = activeType.sceneCode === 'COUPON_GRANT' ? APPROVAL_COUPON_STATUS_OPTIONS : APPROVAL_GENERAL_STATUS_OPTIONS;
  const canDecide = (a: ApprovalRow) =>
    (a.auditStatus === 'PENDING' || a.auditStatus === 'IN_REVIEW') &&
    hasPermission(AUTH_CODES.APPROVAL_BUSINESS_DECIDE);

  const handleExportReport = () => {
    setInfoNotice('导出报表未接入，待采集；本任务不发起导出请求。');
  };

  const handleMoreFilters = () => {
    if (activeType.moreFilters.length === 0) {
      setInfoNotice('「更多」筛选未采集，待采集。');
      return;
    }
    setMoreOpen((prev) => !prev);
  };

  const renderExtraFilter = (filter: BusinessApprovalExtraFilter) => {
    const setExtra = (key: string, value: string) => setExtraFilters((prev) => ({ ...prev, [key]: value }));
    if (filter === 'checkoutNature') {
      return (
        <div key={filter} className="flex items-center gap-1">
          <span className="text-[#647189]">退房性质：</span>
          <MwSelect
            aria-label="退房性质筛选"
            size="xs"
            value={extraFilters.checkoutNature ?? CHECKOUT_NATURE_OPTIONS[0]}
            onChange={(event) => setExtra('checkoutNature', event.target.value)}
            className="min-w-[108px]"
          >
            {CHECKOUT_NATURE_OPTIONS.map((option) => (
              <option key={option} value={option === '全部' ? '' : option}>{option}</option>
            ))}
          </MwSelect>
        </div>
      );
    }
    if (filter === 'deliveryTarget') {
      return (
        <div key={filter} className="flex items-center gap-1">
          <span className="text-[#647189]">对象：</span>
          <MwSelect
            aria-label="对象筛选"
            size="xs"
            value={extraFilters.deliveryTarget ?? DELIVERY_TARGET_OPTIONS[0]}
            onChange={(event) => setExtra('deliveryTarget', event.target.value)}
            className="min-w-[96px]"
          >
            {DELIVERY_TARGET_OPTIONS.map((option) => (
              <option key={option} value={option === '全部' ? '' : option}>{option}</option>
            ))}
          </MwSelect>
        </div>
      );
    }
    if (filter === 'couponName') {
      return (
        <div key={filter} className="flex items-center gap-1">
          <span className="text-[#647189]">代金券名称：</span>
          <MwSelect
            aria-label="代金券名称筛选"
            size="xs"
            value={extraFilters.couponName ?? COUPON_NAME_OPTIONS[0]}
            onChange={(event) => setExtra('couponName', event.target.value)}
            className="min-w-[120px]"
          >
            {COUPON_NAME_OPTIONS.map((option) => (
              <option key={option} value={option === '全部' ? '' : option}>{option}</option>
            ))}
          </MwSelect>
        </div>
      );
    }
    if (filter === 'landlordCheckoutNature') {
      return (
        <div key={filter} className="flex items-center gap-1">
          <span className="text-[#647189]">退房性质：</span>
          <MwSelect
            aria-label="房东退房性质筛选"
            size="xs"
            value={extraFilters.landlordCheckoutNature ?? LANDLORD_CHECKOUT_NATURE_OPTIONS[0]}
            onChange={(event) => setExtra('landlordCheckoutNature', event.target.value)}
            className="min-w-[116px]"
          >
            {LANDLORD_CHECKOUT_NATURE_OPTIONS.map((option) => (
              <option key={option} value={option === '全部' ? '' : option}>{option}</option>
            ))}
          </MwSelect>
        </div>
      );
    }
    return (
      <div key={filter} className="flex items-center gap-1">
        <span className="text-[#647189]">业务类型：</span>
        <MwSelect
          aria-label="业务类型筛选"
          size="xs"
          value={extraFilters.businessType ?? BUSINESS_TYPE_OPTIONS[0]}
          onChange={(event) => setExtra('businessType', event.target.value)}
          className="min-w-[96px]"
        >
          {BUSINESS_TYPE_OPTIONS.map((option) => (
            <option key={option} value={option === '全部' ? '' : option}>{option}</option>
          ))}
        </MwSelect>
      </div>
    );
  };

  return (
    <AppShell>
      <div className="space-y-3">
        <h1 className="sr-only">审批中心</h1>

        <div className="mw-saas-sheet flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-4">
            <div className="flex items-center gap-6">
              {[
                { id: 'business', label: `业务审批 (${totalPendingCount})` },
                { id: 'reserve', label: `储备审批 (${sceneCounts?.RESERVE_HOUSING ?? 0})` },
                { id: 'applications', label: '申请管理' },
                { id: 'todos', label: '我的待办' },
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

            <div className="flex items-center gap-2 py-1.5">
              {hasPermission(AUTH_CODES.APPROVAL_BUSINESS_DECIDE) && (
                <BatchApproveButton onOpen={() => setBatchModalOpen(true)} />
              )}
              {hasPermission(AUTH_CODES.SYSTEM_RULES_MANAGE) && (
                <button
                  type="button"
                  onClick={openGateModal}
                  className="mw-btn-secondary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
                >
                  <Settings2 className="h-3.5 w-3.5 text-[#245ce5]" />
                  审批设置
                </button>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="mx-4 mt-2.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
              {errorMsg}
            </div>
          )}
          {statusNotice && (
            <div className="mx-4 mt-2.5 flex items-center justify-between rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
              <span>{statusNotice}</span>
              <button type="button" onClick={() => setStatusNotice(null)} className="text-[#216c54]/70 hover:text-[#216c54]">
                关闭
              </button>
            </div>
          )}
          {infoNotice && (
            <div className="mx-4 mt-2.5 flex items-center justify-between rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] px-4 py-2 text-[12px] text-[#526077]">
              <span data-testid="approval-info-notice">{infoNotice}</span>
              <button type="button" onClick={() => setInfoNotice(null)} className="text-[#8b8fa3] hover:text-[#191b2e]">
                关闭
              </button>
            </div>
          )}

          {tab === 'business' && (
            <div className="flex min-h-[540px] flex-1 flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-4">
                <ApprovalBusinessClassTabs value={businessClass} onChange={setBusinessClass} />
                <span className="text-[11px] text-[#8b8fa3]">两类当前共用同一组 10 种审批类型与已采筛选、列；业态差异待采集。</span>
              </div>
              <div className="flex min-h-0 flex-1 flex-col md:flex-row">
                <aside
                  data-testid="approval-type-menu"
                  className="w-full shrink-0 space-y-0.5 border-b border-[#e5eaf2] bg-[#fafbfd] p-2 md:w-[172px] md:border-b-0 md:border-r"
                >
                  {APPROVAL_BUSINESS_TYPES.map((sc) => {
                    const cnt = sceneCounts?.[sc.sceneCode] ?? 0;
                    const active = sceneFilter === sc.sceneCode;
                    return (
                      <button
                        key={sc.sceneCode}
                        type="button"
                        data-testid="approval-type-item"
                        onClick={() => selectBusinessType(sc.sceneCode)}
                        className={`flex w-full items-center justify-between rounded-[7px] px-2.5 py-2 text-left text-[12px] transition ${
                          active
                            ? 'bg-[#e4eeff] font-semibold text-[#185bb1]'
                            : 'text-[#4f5368] hover:bg-white hover:text-[#191b2e]'
                        }`}
                      >
                        <span className="truncate">{sc.label}</span>
                        {cnt > 0 && (
                          <span
                            className={`ml-1 rounded-full px-1.5 py-0 text-[10px] font-semibold tabular-nums ${
                              active ? 'bg-[#245ce5] text-white' : 'bg-[#e8eef7] text-[#526077]'
                            }`}
                          >
                            {cnt}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </aside>

                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="space-y-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-center gap-1">
                        <span className="text-[#647189]">店面：</span>
                        <MwSelect
                          aria-label="店面筛选"
                          size="xs"
                          value={storeFilter}
                          onChange={(event) => {
                            setStoreFilter(event.target.value);
                            setPage(1);
                          }}
                          className="min-w-[120px]"
                        >
                          <option value="">全部</option>
                          {(workStores.data ?? []).map((store) => (
                            <option key={store.id} value={store.storeName}>{store.storeName}</option>
                          ))}
                        </MwSelect>
                      </div>

                      <div className="flex items-center gap-1">
                        <span className="text-[#647189]">分组：</span>
                        <MwSelect
                          aria-label="分组筛选"
                          size="xs"
                          value={groupFilter}
                          onChange={(event) => {
                            setGroupFilter(event.target.value);
                            setPage(1);
                          }}
                          className="min-w-[108px]"
                        >
                          <option value="">请选择</option>
                        </MwSelect>
                      </div>

                      <div className="flex items-center gap-1">
                        <span className="text-[#647189]">审批状态：</span>
                        <MwSelect
                          aria-label="审批状态筛选"
                          size="xs"
                          value={statusFilter}
                          onChange={(event) => {
                            setStatusFilter(event.target.value);
                            setPage(1);
                          }}
                          className="min-w-[108px]"
                        >
                          {statusOptions.map((option) => (
                            <option key={option.value} value={option.value}>{option.label}</option>
                          ))}
                        </MwSelect>
                      </div>

                      <div className="flex items-center gap-1">
                        <span className="text-[#647189]">门牌号：</span>
                        <input
                          aria-label="门牌号筛选"
                          value={doorNumber}
                          onChange={(event) => {
                            setDoorNumber(event.target.value);
                            setPage(1);
                          }}
                          placeholder="请输入门牌号"
                          className="h-[30px] w-36 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                        />
                      </div>

                      {activeType.extraFilters.map(renderExtraFilter)}
                      {activeType.extraFilters.length > 0 && (
                        <span className="text-[11px] text-[#8b8fa3]">类型筛选项按 F4 原文铺出；无对应接口字段时待采集。</span>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setPage(1);
                          void queryClient.invalidateQueries({ queryKey: ['approvals'] });
                        }}
                        className="mw-btn-primary inline-flex h-[30px] items-center px-3 text-[12px] font-medium"
                      >
                        搜索
                      </button>
                      <button
                        type="button"
                        onClick={handleMoreFilters}
                        className="mw-btn-secondary inline-flex h-[30px] items-center px-3 text-[12px]"
                      >
                        更多
                      </button>
                      <button
                        type="button"
                        onClick={handleExportReport}
                        className="mw-btn-secondary inline-flex h-[30px] items-center px-3 text-[12px]"
                      >
                        导出报表
                      </button>
                    </div>

                    {moreOpen && (
                      <div className="flex flex-wrap items-center gap-3 rounded-[8px] border border-[#e5eaf2] bg-white px-3 py-2 text-[12px]">
                        {activeType.moreFilters.includes('approvalTime') && (
                          <div className="flex items-center gap-1">
                            <span className="text-[#647189]">审批时间：</span>
                            <input
                              aria-label="审批时间开始"
                              type="date"
                              value={extraFilters.approvalTimeStart ?? ''}
                              onChange={(event) => setExtraFilters((prev) => ({ ...prev, approvalTimeStart: event.target.value }))}
                              className="h-[30px] rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
                            />
                            <span className="text-[#8b8fa3]">至</span>
                            <input
                              aria-label="审批时间结束"
                              type="date"
                              value={extraFilters.approvalTimeEnd ?? ''}
                              onChange={(event) => setExtraFilters((prev) => ({ ...prev, approvalTimeEnd: event.target.value }))}
                              className="h-[30px] rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
                            />
                          </div>
                        )}
                        {activeType.moreFilters.includes('submitTime') && (
                          <div className="flex items-center gap-1">
                            <span className="text-[#647189]">提交时间：</span>
                            <input
                              aria-label="提交时间开始"
                              type="date"
                              value={extraFilters.submitTimeStart ?? ''}
                              onChange={(event) => setExtraFilters((prev) => ({ ...prev, submitTimeStart: event.target.value }))}
                              className="h-[30px] rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
                            />
                            <span className="text-[#8b8fa3]">至</span>
                            <input
                              aria-label="提交时间结束"
                              type="date"
                              value={extraFilters.submitTimeEnd ?? ''}
                              onChange={(event) => setExtraFilters((prev) => ({ ...prev, submitTimeEnd: event.target.value }))}
                              className="h-[30px] rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
                            />
                          </div>
                        )}
                        <span className="text-[11px] text-[#8b8fa3]">审批/提交时间筛选未接接口字段，仅铺出，待采集。</span>
                      </div>
                    )}
                  </div>

                  <div className="mw-saas-sheet-body max-h-[calc(100vh-340px)] overflow-auto">
                    <table className="mw-qft-table">
                      <thead>
                        <tr>
                          {activeType.columns.map((column) => (
                            <th key={column.label} className={column.kind === 'status' || column.kind === 'action' ? 'mw-qft-sticky-right' : undefined}>
                              {column.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {isLoading ? (
                          <tr>
                            <td colSpan={activeType.columns.length} className="px-4 py-10 text-center text-[#8b8fa3]">
                              正在加载审批队列...
                            </td>
                          </tr>
                        ) : pagedApprovals.length === 0 ? (
                          <tr>
                            <td data-testid={EMPTY_DATA_TEST_ID} colSpan={activeType.columns.length} className="px-4 py-12 text-center text-[#8b8fa3]">
                              列表中无数据存在！
                            </td>
                          </tr>
                        ) : (
                          pagedApprovals.map((a) => {
                            const statusBadge = APPROVAL_STATUS_BADGES[a.auditStatus] || APPROVAL_STATUS_BADGES.PENDING;
                            const info = extractSnapshotSummary(a);
                            const lastIndex = activeType.columns.length - 1;
                            return (
                              <tr key={a.id}>
                                {activeType.columns.map((column, index) => {
                                  const isLast = index === lastIndex;
                                  if (column.label === '店面') {
                                    return <td key={column.label} className="whitespace-nowrap px-3 py-2 text-[#191b2e]">{String(a.payloadSnapshot.storeName ?? '—')}</td>;
                                  }
                                  if (column.label === '物业地址 门牌号 房间号') {
                                    return <td key={column.label} className="max-w-[220px] truncate px-3 py-2 text-[#191b2e]" title={info.property}>{info.property}</td>;
                                  }
                                  if (column.label === '业务类型') {
                                    return <td key={column.label} className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{info.businessType}</td>;
                                  }
                                  if (column.kind === 'status') {
                                    return (
                                      <td key={column.label} className="mw-qft-sticky-right whitespace-nowrap px-3 py-2">
                                        <div className="flex items-center justify-end gap-1.5">
                                          <span className={statusBadge.className}>{statusBadge.label}</span>
                                          {isLast && canDecide(a) && (
                                            <>
                                              <button
                                                type="button"
                                                onClick={() => void handleDecision(a, 'APPROVE')}
                                                className="mw-qft-btn-more inline-flex items-center gap-0.5"
                                              >
                                                <Check className="h-3 w-3" />
                                                通过
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => void handleDecision(a, 'REJECT')}
                                                className="inline-flex items-center gap-0.5 rounded-[4px] border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11.5px] text-[#a43e42] hover:bg-[#fee2e2]"
                                              >
                                                <X className="h-3 w-3" />
                                                不通过
                                              </button>
                                            </>
                                          )}
                                        </div>
                                      </td>
                                    );
                                  }
                                  if (column.kind === 'detail') {
                                    return (
                                      <td key={column.label} className="whitespace-nowrap px-3 py-2">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setDetailTab('snapshot');
                                            setDetailId(a.id);
                                          }}
                                          className="mw-qft-btn-view"
                                        >
                                          查看
                                        </button>
                                      </td>
                                    );
                                  }
                                  if (column.kind === 'action') {
                                    return (
                                      <td key={column.label} className="mw-qft-sticky-right whitespace-nowrap px-3 py-2">
                                        <div className="flex items-center justify-end gap-1.5">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setDetailTab('snapshot');
                                              setDetailId(a.id);
                                            }}
                                            className="mw-qft-btn-view"
                                          >
                                            查看
                                          </button>
                                          {canDecide(a) && (
                                            <>
                                              <button
                                                type="button"
                                                onClick={() => void handleDecision(a, 'APPROVE')}
                                                className="mw-qft-btn-more inline-flex items-center gap-0.5"
                                              >
                                                <Check className="h-3 w-3" />
                                                通过
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => void handleDecision(a, 'REJECT')}
                                                className="inline-flex items-center gap-0.5 rounded-[4px] border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11.5px] text-[#a43e42] hover:bg-[#fee2e2]"
                                              >
                                                <X className="h-3 w-3" />
                                                不通过
                                              </button>
                                            </>
                                          )}
                                        </div>
                                      </td>
                                    );
                                  }
                                  return (
                                    <td key={column.label} className="whitespace-nowrap px-3 py-2 text-[#4f5368]" title={textCellValue(column, a) === '—' ? '该字段无对应接口字段，待采集' : undefined}>
                                      {textCellValue(column, a)}
                                    </td>
                                  );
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
                    total={filteredApprovals.length}
                    onPageChange={setPage}
                    onPageSizeChange={(n) => {
                      setPageSize(n);
                      setPage(1);
                    }}
                    leftSummary={
                      <span data-testid="approval-record-range" className="text-[12px] text-[#526077] tabular-nums">
                        显示 {pagedApprovals.length === 0 ? 0 : (page - 1) * pageSize + 1} 到 {(page - 1) * pageSize + pagedApprovals.length} 条记录
                      </span>
                    }
                  />
                </div>
              </div>
            </div>
          )}

          {tab === 'reserve' && (
            <div className="flex flex-1 flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1">
                    <span className="text-[#647189]">店面：</span>
                    <MwSelect aria-label="储备审批店面筛选" size="xs" value="" onChange={() => undefined} className="min-w-[120px]">
                      <option value="">全部</option>
                      {(workStores.data ?? []).map((store) => (
                        <option key={store.id} value={store.id}>{store.storeName}</option>
                      ))}
                    </MwSelect>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[#647189]">门牌号：</span>
                    <input
                      aria-label="储备审批门牌号筛选"
                      value={reserveDoorNumber}
                      onChange={(event) => {
                        setReserveDoorNumber(event.target.value);
                        setPage(1);
                      }}
                      placeholder="请输入门牌号"
                      className="h-[30px] w-36 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[#647189]">业务员：</span>
                    <MwSelect aria-label="储备审批业务员筛选" size="xs" value={reserveSalesman} onChange={(event) => setReserveSalesman(event.target.value)} className="min-w-[108px]">
                      <option value="">请选择</option>
                    </MwSelect>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[#647189]">审核状态：</span>
                    <MwSelect
                      aria-label="储备审批状态筛选"
                      size="xs"
                      value={reserveStatus}
                      onChange={(event) => {
                        setReserveStatus(event.target.value);
                        setPage(1);
                      }}
                      className="min-w-[108px]"
                    >
                      <option value="">全部</option>
                      <option value="PENDING">审核中</option>
                      <option value="APPROVED">审核通过</option>
                      <option value="REJECTED">审核驳回</option>
                    </MwSelect>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPage(1);
                      void queryClient.invalidateQueries({ queryKey: ['approvals'] });
                    }}
                    className="mw-btn-primary inline-flex h-[30px] items-center px-3 text-[12px] font-medium"
                  >
                    搜索
                  </button>
                </div>
                {hasPermission(AUTH_CODES.SYSTEM_RULES_MANAGE) && (
                  <button type="button" onClick={openGateModal} className="mw-btn-secondary inline-flex h-[30px] items-center gap-1.5 px-3 text-[12px]">
                    <Settings2 className="h-3.5 w-3.5 text-[#245ce5]" />
                    审批设置
                  </button>
                )}
              </div>

              <div className="mw-saas-sheet-body max-h-[calc(100vh-300px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      {['店面', '物业地址', '适合业态', '户型', '业主报价', '评估价', '装修情况', '支付方式', '业务员', '提交人', '提交日期', '审批日期', '审核人', '查看房源'].map((title) => (
                        <th key={title}>{title}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {pagedReserveApprovals.length === 0 ? (
                      <tr>
                        <td data-testid="reserve-empty-state" colSpan={14} className="px-4 py-12 text-center text-[#8b8fa3]">
                          列表中无数据存在！
                        </td>
                      </tr>
                    ) : (
                      pagedReserveApprovals.map((a) => {
                        const info = extractSnapshotSummary(a);
                        return (
                          <tr key={a.id}>
                            <td className="whitespace-nowrap px-3 py-2">{String(a.payloadSnapshot.storeName ?? '—')}</td>
                            <td className="max-w-[220px] truncate px-3 py-2" title={info.property}>{info.property}</td>
                            <td className="whitespace-nowrap px-3 py-2">{String(a.payloadSnapshot.suitableBusinessFormat ?? '—')}</td>
                            <td className="whitespace-nowrap px-3 py-2">{String(a.payloadSnapshot.layout ?? '—')}</td>
                            <td className="whitespace-nowrap px-3 py-2">{formatCellAmount(a.payloadSnapshot.ownerQuote)}</td>
                            <td className="whitespace-nowrap px-3 py-2">{formatCellAmount(a.payloadSnapshot.appraisalPrice)}</td>
                            <td className="whitespace-nowrap px-3 py-2">{String(a.payloadSnapshot.decoration ?? '—')}</td>
                            <td className="whitespace-nowrap px-3 py-2">{String(a.payloadSnapshot.paymentMethod ?? '—')}</td>
                            <td className="whitespace-nowrap px-3 py-2">{String(a.payloadSnapshot.salesmanName ?? '—')}</td>
                            <td className="whitespace-nowrap px-3 py-2">{String(a.payloadSnapshot.submitterName ?? '—')}</td>
                            <td className="whitespace-nowrap px-3 py-2">{formatCellDate(a.payloadSnapshot.submittedAt)}</td>
                            <td className="whitespace-nowrap px-3 py-2">{formatCellDate(a.payloadSnapshot.approvedAt)}</td>
                            <td className="whitespace-nowrap px-3 py-2">{String(a.payloadSnapshot.approverName ?? '—')}</td>
                            <td className="whitespace-nowrap px-3 py-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setDetailTab('snapshot');
                                  setDetailId(a.id);
                                }}
                                className="mw-qft-btn-view"
                              >
                                查看房源
                              </button>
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
                total={filteredReserveApprovals.length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}

          {tab === 'applications' && <ApplicationsTab onNotify={(msg) => setStatusNotice(msg)} />}

          {tab === 'todos' && (
            <div className="flex flex-1 flex-col">
              <div className="mw-saas-sheet-body max-h-[calc(100vh-260px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>提醒类型</th>
                      <th>高敏操作摘要</th>
                      <th>涉及金额</th>
                      <th>触发时间</th>
                      <th>确认状态</th>
                      <th className="mw-qft-sticky-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedAlerts.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-12 text-center text-[#8b8fa3]">
                          暂无待确认的高敏操作提醒
                        </td>
                      </tr>
                    ) : (
                      pagedAlerts.map((al) => (
                        <tr key={al.id} className="hover:bg-[#f8fbff]">
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <span className="inline-flex items-center gap-1.5 font-medium text-[#191b2e]">
                              <Bell className={`h-3.5 w-3.5 ${al.isAcknowledged ? 'text-[#8b8fa3]' : 'text-[#a43e42]'}`} />
                              {AUDIT_ALERT_TYPE_LABELS[al.alertType] || al.alertType}
                            </span>
                          </td>
                          <td className="max-w-[360px] px-4 py-2.5 text-[#293746]">{al.summaryText}</td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono font-semibold text-[#a43e42] tabular-nums">
                            {al.amountInvolved ? `¥${al.amountInvolved}` : '—'}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#647189]">
                            {al.createdAt.slice(0, 16).replace('T', ' ')}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                al.isAcknowledged ? 'bg-[#edf8f2] text-[#216c54]' : 'bg-[#fff6f5] text-[#a43e42]'
                              }`}
                            >
                              {al.isAcknowledged ? '已确认已读' : '待强制确认'}
                            </span>
                          </td>
                          <td className="mw-qft-sticky-right">
                            {!al.isAcknowledged && hasPermission(AUTH_CODES.APPROVAL_AUDIT_ALERT_ACK) ? (
                              <button
                                type="button"
                                onClick={() => void handleAckAlert(al.id)}
                                className="mw-qft-btn-more inline-flex items-center gap-1"
                              >
                                <CheckCircle2 className="h-3 w-3" />
                                确认已知晓
                              </button>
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
                total={(allAlerts || []).length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}
        </div>

        <ApprovalSettingsDialog
          open={gateModalOpen}
          onClose={() => setGateModalOpen(false)}
          onSaved={(summary) => {
            setGateModalOpen(false);
            setStatusNotice(summary);
          }}
        />

        {unopenedNotice && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4" role="dialog" aria-label="系统提示">
            <div className="w-full max-w-lg space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">系统提示</h3>
              <p className="text-[13px] leading-6 text-[#526077]">{unopenedNotice}</p>
              <div className="flex justify-end">
                <button type="button" className="mw-btn-secondary px-3.5 py-2 text-[12px]" onClick={() => setUnopenedNotice(null)}>
                  关闭
                </button>
              </div>
            </div>
          </div>
        )}

        {batchModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4" role="dialog" aria-label="批量审核提示">
            <div className="w-full max-w-lg space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">系统提示</h3>
              <p className="text-[13px] leading-6 text-[#526077]">{BATCH_APPROVE_CONFIRM_TEXT}</p>
              <p className="text-[12px] text-[#8b8fa3]">本任务仅展示已采原文，未接入批量写库，点击关闭不会提交审核。</p>
              <div className="flex justify-end">
                <button type="button" className="mw-btn-secondary px-3.5 py-2 text-[12px]" onClick={() => setBatchModalOpen(false)}>
                  关闭
                </button>
              </div>
            </div>
          </div>
        )}

        {reserveNoticeOpen && tab === 'reserve' && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4" role="dialog" aria-label="系统提示">
            <div className="w-full max-w-lg space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">系统提示</h3>
              <p className="text-[13px] leading-6 text-[#526077]">{RESERVE_APPROVAL_NOT_OPENED}</p>
              <div className="flex justify-end">
                <button type="button" className="mw-btn-secondary px-3.5 py-2 text-[12px]" onClick={() => setReserveNoticeOpen(false)}>
                  关闭
                </button>
              </div>
            </div>
          </div>
        )}

        {(() => {
          const currentApproval = (approvals || []).find((a) => a.id === detailId) || null;
          const stBadge = currentApproval
            ? APPROVAL_STATUS_BADGES[currentApproval.auditStatus] || APPROVAL_STATUS_BADGES.PENDING
            : null;
          const snapInfo = currentApproval ? extractSnapshotSummary(currentApproval) : null;
          const snapshotEntries = currentApproval ? Object.entries(currentApproval.payloadSnapshot || {}) : [];
          return (
            <QftDetailModal
              open={Boolean(detailId && approvalDetail)}
              title={`审批单详情 · ${approvalDetail?.approvalNo || ''}`}
              subtitle={
                currentApproval
                  ? `${APPROVAL_SCENE_LABELS[currentApproval.bizScene] || currentApproval.bizScene}${snapInfo ? ` · ${snapInfo.property}` : ''}`
                  : ''
              }
              badges={stBadge ? [{ label: stBadge.label, className: stBadge.className }] : []}
              headerActions={
                currentApproval &&
                (currentApproval.auditStatus === 'PENDING' || currentApproval.auditStatus === 'IN_REVIEW') &&
                hasPermission(AUTH_CODES.APPROVAL_BUSINESS_DECIDE) && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setDetailId(null);
                        void handleDecision(currentApproval, 'APPROVE');
                      }}
                      className="mw-btn-primary px-3 py-1.5 text-[12px] font-medium"
                    >
                      审批通过
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDetailId(null);
                        void handleDecision(currentApproval, 'RETURN_FOR_REVISION');
                      }}
                      className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                    >
                      退回修改
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDetailId(null);
                        void handleDecision(currentApproval, 'REJECT');
                      }}
                      className="rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-1.5 text-[12px] text-[#a43e42]"
                    >
                      驳回申请
                    </button>
                  </>
                )
              }
              tabs={[
                { key: 'snapshot', label: '业务快照', count: snapshotEntries.length },
                { key: 'steps', label: '审批节点轨迹', count: approvalDetail?.steps.length ?? 0 },
              ]}
              activeTab={detailTab}
              onTabChange={(k) => setDetailTab(k as typeof detailTab)}
              rightRail={
                currentApproval && snapInfo && (
                  <div className="space-y-3 text-[12px]">
                    <div className="rounded-lg border border-[#e2e8f0] bg-white p-3 space-y-1.5 text-[#475569]">
                      <div className="font-semibold text-[#191b2e]">审批要素摘要</div>
                      <div className="flex justify-between">
                        <span>关联对象</span>
                        <span className="font-medium text-[#191b2e]">{snapInfo.counterparty}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>涉及金额</span>
                        <span className="font-mono font-semibold text-[#191b2e]">{snapInfo.amount}</span>
                      </div>
                      <div className="flex justify-between">
                        <span>当前节点</span>
                        <span className="font-mono text-[#191b2e]">第 {currentApproval.currentStepNo} 级</span>
                      </div>
                      <div className="flex justify-between">
                        <span>提交时间</span>
                        <span className="font-mono text-[#191b2e]">{currentApproval.submittedAt.slice(0, 16).replace('T', ' ')}</span>
                      </div>
                    </div>
                  </div>
                )
              }
              onClose={() => setDetailId(null)}
            >
              {detailTab === 'snapshot' && (
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th className="w-44">字段名称</th>
                      <th>快照内容</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snapshotEntries.length === 0 ? (
                      <tr>
                        <td colSpan={2} className="px-4 py-8 text-center text-[#8b8fa3]">
                          暂无提交快照字段
                        </td>
                      </tr>
                    ) : (
                      snapshotEntries.map(([k, v]) => (
                        <tr key={k}>
                          <td className="font-medium text-[#475569]">{EXTRA_KEYS[k] || k}</td>
                          <td className="text-[#191b2e]">{formatSnapshotVal(v)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              )}
              {detailTab === 'steps' && (
                <div className="space-y-2 text-[12px]">
                  {!approvalDetail || approvalDetail.steps.length === 0 ? (
                    <div className="rounded-[10px] border border-dashed border-[#dce4ec] p-6 text-center text-[#8b8fa3]">
                      暂无已流转审批节点记录（等待首签审定）
                    </div>
                  ) : (
                    approvalDetail.steps.map((s) => (
                      <div key={s.id} className="rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                        <div className="flex justify-between font-medium text-[#191b2e]">
                          <span>
                            第 {s.stepNo} 步 · {s.actorName}
                          </span>
                          <span className="text-[#245ce5]">{DECISION_LABELS[s.decision] || s.decision}</span>
                        </div>
                        {s.comment && <div className="mt-1 text-[#526077]">意见：{s.comment}</div>}
                        <div className="mt-1 text-[11px] text-[#8b8fa3]">{s.decidedAt.slice(0, 19).replace('T', ' ')}</div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </QftDetailModal>
          );
        })()}
      </div>
    </AppShell>
  );
}

export default function ApprovalsPage() {
  return (
    <Suspense fallback={<div className="mw-workspace-bg min-h-screen p-8 text-sm text-[#647189]">正在加载审批中心...</div>}>
      <ApprovalsContent />
    </Suspense>
  );
}

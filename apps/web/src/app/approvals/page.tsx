'use client';

import React, { Suspense, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Check, CheckCircle2, RotateCcw, Search, Settings2, X } from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { ApplicationsTab } from '@/components/approvals/applications-tab';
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

const QFT_10_SCENES: Array<{ code: string; label: string }> = [
  { code: '', label: '全部场景' },
  { code: 'TENANT_BEFORE_SIGN', label: '租客租前审核' },
  { code: 'LANDLORD_BEFORE_SIGN', label: '房东租前审核' },
  { code: 'TENANT_CHECKOUT', label: '租客退房审批' },
  { code: 'DELIVERY_ORDER', label: '交割单审批' },
  { code: 'COUPON_GRANT', label: '代金券审批' },
  { code: 'TENANT_AFTER_SIGN', label: '租客租后审核' },
  { code: 'LANDLORD_AFTER_SIGN', label: '房东租后审核' },
  { code: 'LANDLORD_CHECKOUT', label: '房东退房审批' },
  { code: 'EARNEST_REFUND', label: '定金退款审批' },
  { code: 'EARNEST_REGISTER', label: '定金登记审批' },
  { code: 'REPAIR_PRE_AUDIT', label: '报修前置审' },
  { code: 'REPAIR_CREDIT_POST', label: '维修入账审' },
];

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
  const amount = amtRaw !== undefined && amtRaw !== null && String(amtRaw) !== '' ? `¥${amtRaw}` : '—';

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

function ApprovalsContent() {
  const { profile, hasPermission } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const tabParam = searchParams.get('tab');
  const tab: 'business' | 'reserve' | 'applications' | 'todos' =
    tabParam === 'reserve' || tabParam === 'applications' || tabParam === 'todos' ? tabParam : 'business';

  const [statusFilter, setStatusFilter] = useState<string>('PENDING');
  const [sceneFilter, setSceneFilter] = useState<string>('');
  const [keyword, setKeyword] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [gateModalOpen, setGateModalOpen] = useState(false);
  const [businessClass, setBusinessClass] = useState<ApprovalBusinessClass>('WHOLE_JOINT');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<'snapshot' | 'steps'>('snapshot');

  const effectiveScene = tab === 'reserve' ? 'RESERVE_HOUSING' : sceneFilter;
  const params = new URLSearchParams({ pageSize: '100' });
  if (statusFilter) params.set('auditStatus', statusFilter);
  if (effectiveScene) params.set('bizScene', effectiveScene);

  const { data: approvals, isLoading } = useQuery({
    queryKey: ['approvals', profile?.companyId, tab, statusFilter, effectiveScene],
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

  const switchTab = (next: 'business' | 'reserve' | 'applications' | 'todos') => {
    setPage(1);
    router.replace(`/approvals?tab=${next}`);
  };

  const filteredApprovals = useMemo(() => {
    const list = approvals || [];
    const q = keyword.trim().toLowerCase();
    if (!q) return list;
    return list.filter((a) => {
      const snapStr = JSON.stringify(a.payloadSnapshot || {}).toLowerCase();
      return a.approvalNo.toLowerCase().includes(q) || snapStr.includes(q);
    });
  }, [approvals, keyword]);

  const pagedApprovals = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredApprovals.slice(start, start + pageSize);
  }, [filteredApprovals, page, pageSize]);

  const pagedAlerts = useMemo(() => {
    const list = allAlerts || [];
    const start = (page - 1) * pageSize;
    return list.slice(start, start + pageSize);
  }, [allAlerts, page, pageSize]);

  const resetApprovalsFilter = () => {
    setStatusFilter('PENDING');
    setSceneFilter('');
    setKeyword('');
    setPage(1);
  };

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

  const handleBatchApprove = async () => {
    const targets = pagedApprovals.filter((row) => row.auditStatus === 'PENDING' || row.auditStatus === 'IN_REVIEW');
    if (targets.length === 0) {
      setStatusNotice('当前没有可批量通过的审批');
      return;
    }
    for (const row of targets) {
      await handleDecision(row, 'APPROVE');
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

  return (
    <AppShell>
      <div className="space-y-3">
        <h1 className="sr-only">审批中心</h1>

        <div className="mw-saas-sheet flex flex-col">
          {/* QFT Underline Module Tabs & Right Settings Action */}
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
                <button
                  type="button"
                  onClick={() => void handleBatchApprove()}
                  className="mw-btn-secondary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
                >
                  批量审批
                </button>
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

          {/* TAB 1: BUSINESS APPROVALS (Left Vertical 10+ Scene Sidebar + Right Dense Table) */}
          {tab === 'business' && (
            <div className="flex min-h-[540px] flex-1 flex-col">
              <div className="border-b border-[#e5eaf2] bg-white px-4">
                <ApprovalBusinessClassTabs value={businessClass} onChange={setBusinessClass} />
              </div>
              {/* 集中类其余菜单待与全房通核对，内部约定与整租合租类显示同一组场景。 */}
              <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              <aside className="w-full shrink-0 space-y-0.5 border-b border-[#e5eaf2] bg-[#fafbfd] p-2 md:w-[172px] md:border-b-0 md:border-r">
                {QFT_10_SCENES.map((sc) => {
                  const cnt = sc.code === '' ? totalPendingCount : (sceneCounts?.[sc.code] ?? 0);
                  const active = sceneFilter === sc.code;
                  return (
                    <button
                      key={sc.code || 'ALL'}
                      type="button"
                      onClick={() => {
                        setSceneFilter(sc.code);
                        setPage(1);
                      }}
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
                <div className="flex flex-wrap items-center gap-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
                  <div className="flex items-center gap-1">
                    <span className="text-[#647189]">审批状态：</span>
                    <MwSelect
                      aria-label="审批状态筛选"
                      size="xs"
                      value={statusFilter}
                      onChange={(e) => {
                        setStatusFilter(e.target.value);
                        setPage(1);
                      }}
                      className="min-w-[120px]"
                    >
                      <option value="PENDING">待我审批</option>
                      <option value="IN_REVIEW">转交/会签中</option>
                      <option value="APPROVED">已通过</option>
                      <option value="REJECTED">已驳回</option>
                      <option value="">全部状态</option>
                    </MwSelect>
                  </div>

                  <div className="relative flex items-center">
                    <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
                    <input
                      value={keyword}
                      onChange={(e) => {
                        setKeyword(e.target.value);
                        setPage(1);
                      }}
                      placeholder="搜审批单号 / 房源地址 / 租客姓名"
                      className="h-[28px] w-60 rounded-[6px] border border-[#dce4ec] bg-white pl-8 pr-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={resetApprovalsFilter}
                    className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
                  >
                    <RotateCcw className="h-3 w-3" />
                    重置
                  </button>
                </div>

                <div className="mw-saas-sheet-body max-h-[calc(100vh-300px)] overflow-auto">
                  <table className="mw-qft-table">
                    <thead>
                      <tr>
                        <th>审批单号</th>
                        <th>业务场景</th>
                        <th>房源 / 物业地址</th>
                        <th>关联对象</th>
                        <th>关键业务摘要</th>
                        <th>涉及金额</th>
                        <th>当前节点</th>
                        <th>提交时间</th>
                        <th>审批状态</th>
                        <th className="mw-qft-sticky-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {isLoading ? (
                        <tr>
                          <td colSpan={10} className="px-4 py-10 text-center text-[#8b8fa3]">
                            正在加载审批队列...
                          </td>
                        </tr>
                      ) : pagedApprovals.length === 0 ? (
                        <tr>
                          <td colSpan={10} className="px-4 py-12 text-center text-[#8b8fa3]">
                            当前筛选条件下暂无业务审批单
                          </td>
                        </tr>
                      ) : (
                        pagedApprovals.map((a) => {
                          const statusBadge = APPROVAL_STATUS_BADGES[a.auditStatus] || APPROVAL_STATUS_BADGES.PENDING;
                          const info = extractSnapshotSummary(a);
                          return (
                            <tr key={a.id}>
                              <td>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDetailTab('snapshot');
                                    setDetailId(a.id);
                                  }}
                                  className="font-mono font-semibold text-[#245ce5] hover:underline"
                                >
                                  {a.approvalNo}
                                </button>
                              </td>
                              <td className="whitespace-nowrap px-3 py-2">
                                <span className="rounded-full border border-[#bfd6ff] bg-[#e4eeff] px-2 py-0.5 text-[11px] font-medium text-[#185bb1]">
                                  {APPROVAL_SCENE_LABELS[a.bizScene] || a.bizScene}
                                </span>
                              </td>
                              <td className="max-w-[180px] truncate px-3 py-2 text-[#191b2e]" title={info.property}>
                                {info.property}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">
                                {info.counterparty}
                              </td>
                              <td className="max-w-[240px] truncate px-3 py-2 text-[#4f5368]" title={info.digest}>
                                {info.digest}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e] tabular-nums">
                                {info.amount}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">
                                第 {a.currentStepNo} 级
                              </td>
                              <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">
                                {a.submittedAt.slice(0, 16).replace('T', ' ')}
                              </td>
                              <td className="whitespace-nowrap px-3 py-2">
                                <span className={statusBadge.className}>{statusBadge.label}</span>
                              </td>
                              <td className="mw-qft-sticky-right">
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
                                  {(a.auditStatus === 'PENDING' || a.auditStatus === 'IN_REVIEW') &&
                                    hasPermission(AUTH_CODES.APPROVAL_BUSINESS_DECIDE) && (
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
                                          onClick={() => void handleDecision(a, 'RETURN_FOR_REVISION')}
                                          className="mw-qft-btn-view inline-flex items-center gap-0.5"
                                        >
                                          <RotateCcw className="h-3 w-3" />
                                          退回
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => void handleDecision(a, 'REJECT')}
                                          className="inline-flex items-center gap-0.5 rounded-[4px] border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11.5px] text-[#a43e42] hover:bg-[#fee2e2]"
                                        >
                                          <X className="h-3 w-3" />
                                          驳回
                                        </button>
                                      </>
                                    )}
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
                  total={filteredApprovals.length}
                  onPageChange={setPage}
                  onPageSizeChange={(n) => {
                    setPageSize(n);
                    setPage(1);
                  }}
                  leftSummary={
                    <span className="text-[12px] text-[#526077] tabular-nums">
                      全场景待审批合计：<strong className="font-semibold text-[#245ce5]">{totalPendingCount}</strong> 项
                    </span>
                  }
                />
              </div>
            </div>
            </div>
          )}

          {/* TAB 2: RESERVE HOUSING APPROVALS */}
          {tab === 'reserve' && (
            <div className="flex flex-1 flex-col">
              <div className="flex flex-wrap items-center gap-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
                <div className="flex items-center gap-1">
                  <span className="text-[#647189]">审批状态：</span>
                  <MwSelect
                    aria-label="储备审批状态筛选"
                    size="xs"
                    value={statusFilter}
                    onChange={(e) => {
                      setStatusFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-w-[120px]"
                  >
                    <option value="PENDING">待我审批</option>
                    <option value="IN_REVIEW">转交/会签中</option>
                    <option value="APPROVED">已通过</option>
                    <option value="REJECTED">已驳回</option>
                    <option value="">全部状态</option>
                  </MwSelect>
                </div>
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
                  <input
                    value={keyword}
                    onChange={(e) => {
                      setKeyword(e.target.value);
                      setPage(1);
                    }}
                    placeholder="搜审批单号 / 物业地址 / 业主"
                    className="h-[28px] w-60 rounded-[6px] border border-[#dce4ec] bg-white pl-8 pr-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={resetApprovalsFilter}
                  className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
                >
                  <RotateCcw className="h-3 w-3" />
                  重置
                </button>
              </div>

              <div className="mw-saas-sheet-body max-h-[calc(100vh-300px)] overflow-auto">
                <table className="mw-qft-table">
                  <thead>
                    <tr>
                      <th>审批单号</th>
                      <th>拟收物业地址</th>
                      <th>租赁业态</th>
                      <th>业主信息</th>
                      <th>预期拿房价</th>
                      <th>提交时间</th>
                      <th>审批状态</th>
                      <th className="mw-qft-sticky-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {isLoading ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center text-[#8b8fa3]">
                          正在加载储备审批队列...
                        </td>
                      </tr>
                    ) : pagedApprovals.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-12 text-center text-[#8b8fa3]">
                          当前筛选条件下暂无储备拿房审批单
                        </td>
                      </tr>
                    ) : (
                      pagedApprovals.map((a) => {
                        const statusBadge = APPROVAL_STATUS_BADGES[a.auditStatus] || APPROVAL_STATUS_BADGES.PENDING;
                        const info = extractSnapshotSummary(a);
                        return (
                          <tr key={a.id}>
                            <td>
                              <button
                                type="button"
                                onClick={() => {
                                  setDetailTab('snapshot');
                                  setDetailId(a.id);
                                }}
                                className="font-mono font-semibold text-[#245ce5] hover:underline"
                              >
                                {a.approvalNo}
                              </button>
                            </td>
                            <td className="max-w-[220px] truncate px-4 py-2.5 text-[#191b2e]" title={info.property}>
                              {info.property}
                            </td>
                            <td className="whitespace-nowrap px-4 py-2.5 text-[#4f5368]">{info.businessType}</td>
                            <td className="whitespace-nowrap px-4 py-2.5 text-[#4f5368]">{info.ownerInfo}</td>
                            <td className="whitespace-nowrap px-4 py-2.5 font-mono font-semibold text-[#191b2e] tabular-nums">
                              {info.expectedPrice}
                            </td>
                            <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#647189]">
                              {a.submittedAt.slice(0, 16).replace('T', ' ')}
                            </td>
                            <td className="whitespace-nowrap px-4 py-2.5">
                              <span className={statusBadge.className}>{statusBadge.label}</span>
                            </td>
                            <td className="mw-qft-sticky-right">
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
                                {(a.auditStatus === 'PENDING' || a.auditStatus === 'IN_REVIEW') &&
                                  hasPermission(AUTH_CODES.APPROVAL_BUSINESS_DECIDE) && (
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
                                        驳回
                                      </button>
                                    </>
                                  )}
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
                total={filteredApprovals.length}
                onPageChange={setPage}
                onPageSizeChange={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
              />
            </div>
          )}

          {/* TAB 3: 申请管理 */}
          {tab === 'applications' && <ApplicationsTab onNotify={(msg) => setStatusNotice(msg)} />}

          {/* TAB 4: 我的待办 */}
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
          onSaved={() => {
            setGateModalOpen(false);
            setStatusNotice('已保存企业级 10 场景审批闸口开关配置');
          }}
        />

        {/* Centered 2-Tab Approval Detail Modal */}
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

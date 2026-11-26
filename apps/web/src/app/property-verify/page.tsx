'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckSquare,
  FileCheck2,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { apiRequest } from '@/lib/api';
import { PROPERTY_VERIFY_CODE_LABELS, PROPERTY_VERIFY_STATUS_BADGES } from '@/lib/labels';

interface VerifyItem {
  id: string;
  verifyNo: string;
  roomId: string;
  houseCode: string;
  roomAddress: string;
  cityName: string;
  verifyChannel: string;
  certNo: string | null;
  verifyStatus: 'UNVERIFIED' | 'VERIFYING' | 'VERIFIED' | 'FAILED' | 'FILED';
  verifyStatusCode?: string | number | null;
  houseDeclareReadyForRegister?: boolean;
  verifyCode: string | null;
  filingNo: string | null;
  verifiedAt: string | null;
  expiresAt: string | null;
  operatorName: string;
}

interface CandidateRoom {
  id: string;
  houseCode: string;
  cityName: string;
  label: string;
  verifyStatus?: string;
  verifyStatusCode?: string | number | null;
  houseDeclareReadyForRegister?: boolean;
}

interface VerifyOverviewData {
  summary: {
    total: number;
    unverifiedCount: number;
    verifyingCount?: number;
    verifiedCount: number;
    failedCount?: number;
    filedCount: number;
    statusCounts?: Record<'0' | '1' | '2' | '3' | 'filed', number>;
  };
  items: VerifyItem[];
  candidateRooms: CandidateRoom[];
}

interface RoomReadinessData {
  roomId: string;
  verifyStatus: string;
  verifyStatusCode?: string | number | null;
  houseDeclareReadyForRegister: boolean;
  requirePropertyVerifyBeforeSign: boolean;
  latestRecord: VerifyItem | null;
}

export default function PropertyVerifyPage() {
  const { profile, hasPermission } = useAuth();
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [detailItem, setDetailItem] = useState<VerifyItem | null>(null);

  const [batchOpen, setBatchOpen] = useState(false);
  const [selectedRoomIds, setSelectedRoomIds] = useState<string[]>([]);
  const [batchForm, setBatchForm] = useState({
    cityName: '南京',
    verifyChannel: '住建委房源核验平台',
    certNoPrefix: '苏(2026)宁字不动产权',
  });

  const [filingTarget, setFilingTarget] = useState<VerifyItem | null>(null);
  const [filingNoInput, setFilingNoInput] = useState('');
  const [filingSubmitting, setFilingSubmitting] = useState(false);

  const [readinessOpen, setReadinessOpen] = useState(false);
  const [readinessRoomId, setReadinessRoomId] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<VerifyItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const params = new URLSearchParams();
  if (statusFilter) params.set('verifyStatus', statusFilter);
  if (keyword.trim()) params.set('keyword', keyword.trim());

  const { data } = useQuery({
    queryKey: ['property-verify-overview', profile?.companyId, statusFilter, keyword],
    enabled: Boolean(profile),
    queryFn: async () =>
      (await apiRequest<VerifyOverviewData>(`/api/v1/property-verify/overview?${params.toString()}`)).data,
  });

  const { data: readinessData, isLoading: readinessLoading } = useQuery({
    queryKey: ['property-verify-readiness', profile?.companyId, readinessRoomId],
    enabled: Boolean(profile && readinessOpen && readinessRoomId),
    queryFn: async () =>
      (await apiRequest<RoomReadinessData>(`/api/v1/property-verify/rooms/${readinessRoomId}/readiness`)).data,
  });

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['property-verify-overview'] }),
      queryClient.invalidateQueries({ queryKey: ['property-verify-readiness'] }),
    ]);
  };

  const handleBatchVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedRoomIds.length === 0) {
      setModalError('请至少勾选一间房源执行批量核验');
      return;
    }
    setModalError(null);
    try {
      const res = await apiRequest<{ verifiedCount: number }>('/api/v1/property-verify/batch', {
        method: 'POST',
        body: {
          roomIds: selectedRoomIds,
          cityName: batchForm.cityName,
          verifyChannel: batchForm.verifyChannel,
          certNoPrefix: batchForm.certNoPrefix || undefined,
        },
      });
      setBatchOpen(false);
      setSelectedRoomIds([]);
      setNotice(`已批量核验 ${res.data.verifiedCount} 间房源并生成官方核验码`);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmFiling = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!filingTarget) return;
    setModalError(null);
    setFilingSubmitting(true);
    try {
      const res = await apiRequest<{ filingNo: string }>(`/api/v1/property-verify/${filingTarget.id}/filing`, {
        method: 'POST',
        body: filingNoInput.trim() ? { filingNo: filingNoInput.trim() } : {},
      });
      setNotice(`房源 ${filingTarget.roomAddress} 已完成网签备案，备案号：${res.data.filingNo}`);
      setFilingTarget(null);
      setFilingNoInput('');
      setDetailItem(null);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setFilingSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setModalError(null);
    setDeleting(true);
    try {
      await apiRequest(`/api/v1/property-verify/${deleteTarget.id}`, { method: 'DELETE' });
      setNotice(`已删除核验记录 ${deleteTarget.verifyNo}`);
      setDeleteTarget(null);
      setDetailItem(null);
      await refresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const canOperate =
    hasPermission(AUTH_CODES.LEASE_BATCH_CHECK_OPERATE) || hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);
  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const pagedItems = useMemo(() => {
    const start = (page - 1) * pageSize;
    return items.slice(start, start + pageSize);
  }, [items, page, pageSize]);

  const sc = data?.summary?.statusCounts;
  const unverifiedNum = data?.summary?.unverifiedCount ?? sc?.['0'] ?? 0;
  const verifyingNum = data?.summary?.verifyingCount ?? sc?.['1'] ?? 0;
  const verifiedNum = data?.summary?.verifiedCount ?? sc?.['2'] ?? 0;
  const failedNum = data?.summary?.failedCount ?? sc?.['3'] ?? 0;
  const filedNum = data?.summary?.filedCount ?? sc?.filed ?? 0;

  return (
    <AppShell>
      <div className="mw-saas-sheet">
        <h1 className="sr-only">批量核验</h1>

        {/* Underline Module Tab & Right Action Toolbar (QFT 8252) */}
        <div className="mw-saas-sheet-toolbar">
          <div className="flex items-center gap-6">
            <span className="relative whitespace-nowrap py-1.5 text-[13.5px] font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:-bottom-[10px] after:h-[2px] after:bg-[#245ce5]">
              批量核验
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
              <input
                type="text"
                value={keyword}
                onChange={(e) => {
                  setKeyword(e.target.value);
                  setPage(1);
                }}
                placeholder="综合查询：房源编码 / 物业地址 / 核验码"
                className="mw-input w-64 pl-8"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                setReadinessRoomId(data?.candidateRooms?.[0]?.id || '');
                setReadinessOpen(true);
              }}
              className="mw-btn mw-btn-outline"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-[#245ce5]" />
              房源核验
            </button>
            {canOperate && (
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setSelectedRoomIds(data?.candidateRooms.slice(0, 2).map((r) => r.id) ?? []);
                  setBatchOpen(true);
                }}
                className="mw-btn mw-btn-primary"
              >
                <CheckSquare className="h-3.5 w-3.5" />
                批量房源核验
              </button>
            )}
          </div>
        </div>

        {/* Status Filter Strip (QFT 8252: 未核验 / 核验中 / 核验成功 / 核验失败) */}
        <div className="mw-saas-sheet-filters justify-between">
          <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] tabular-nums">
            {[
              { k: '', l: `全部 (${data?.summary.total ?? 0})` },
              { k: 'UNVERIFIED', l: `未核验 (${unverifiedNum})` },
              { k: 'VERIFYING', l: `核验中 (${verifyingNum})` },
              { k: 'VERIFIED', l: `核验成功 (${verifiedNum})` },
              { k: 'FAILED', l: `核验失败 (${failedNum})` },
              ...(filedNum > 0 ? [{ k: 'FILED', l: `已备案 (${filedNum})` }] : []),
            ].map((s) => (
              <button
                key={s.k || 'ALL'}
                type="button"
                onClick={() => {
                  setStatusFilter(s.k);
                  setPage(1);
                }}
                className={`rounded-full border px-2.5 py-0.5 transition ${
                  statusFilter === s.k
                    ? 'border-[#245ce5]/45 bg-[#e4eeff] font-semibold text-[#185bb1]'
                    : 'border-[#dce4ec] bg-white text-[#526077]'
                }`}
              >
                {s.l}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              setStatusFilter('');
              setKeyword('');
              setPage(1);
            }}
            className="mw-btn mw-btn-outline"
          >
            <RotateCcw className="h-3 w-3" />
            重置
          </button>
        </div>

        {errorMsg && (
          <div className="mx-4 mt-2.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
            {errorMsg}
          </div>
        )}
        {notice && (
          <div className="mx-4 mt-2.5 rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
            {notice}
          </div>
        )}

        <div className="mw-saas-sheet-body">
          <table className="mw-qft-table">
            <thead>
              <tr>
                <th>房源编码</th>
                <th>区域</th>
                <th>物业地址</th>
                <th>核验状态</th>
                <th>核验时间</th>
                <th>核验码</th>
                <th>产权信息</th>
                <th>备注</th>
                <th className="mw-qft-sticky-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {pagedItems.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-12 text-center text-[#8b8fa3]">
                    暂无数据
                  </td>
                </tr>
              ) : (
                pagedItems.map((item) => {
                  const badge =
                    PROPERTY_VERIFY_STATUS_BADGES[item.verifyStatus] || PROPERTY_VERIFY_STATUS_BADGES.UNVERIFIED;
                  return (
                    <tr key={item.id}>
                      <td className="whitespace-nowrap font-mono font-semibold text-[#245ce5]">
                        <button type="button" onClick={() => setDetailItem(item)} className="hover:underline">
                          {item.houseCode}
                        </button>
                      </td>
                      <td className="whitespace-nowrap text-[#4f5368]">{item.cityName}</td>
                      <td className="max-w-[220px] truncate font-medium text-[#191b2e]" title={item.roomAddress}>
                        {item.roomAddress}
                      </td>
                      <td className="whitespace-nowrap">
                        <span className={badge.className}>{badge.label}</span>
                      </td>
                      <td className="whitespace-nowrap font-mono text-[#647189] tabular-nums">
                        {item.verifiedAt ? item.verifiedAt.slice(0, 16).replace('T', ' ') : '—'}
                      </td>
                      <td className="whitespace-nowrap font-mono text-[#185bb1]">{item.verifyCode || '—'}</td>
                      <td className="whitespace-nowrap font-mono text-[#647189]">{item.certNo || '缺失产权信息'}</td>
                      <td className="max-w-[180px] truncate text-[#647189]" title={item.filingNo || item.verifyChannel}>
                        {item.filingNo ? `备案号：${item.filingNo}` : item.verifyChannel || '—'}
                      </td>
                      <td className="mw-qft-sticky-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button type="button" onClick={() => setDetailItem(item)} className="mw-qft-btn-view">
                            查看
                          </button>
                          {item.verifyStatus !== 'FILED' && canOperate && (
                            <button
                              type="button"
                              onClick={() => {
                                setModalError(null);
                                setFilingNoInput(item.filingNo || '');
                                setFilingTarget(item);
                              }}
                              className="mw-qft-btn-more"
                            >
                              <FileCheck2 className="h-3 w-3" /> 补充产权信息
                            </button>
                          )}
                          {canOperate && (
                            <button
                              type="button"
                              onClick={() => {
                                setModalError(null);
                                setDeleteTarget(item);
                              }}
                              className="inline-flex h-[26px] items-center rounded-[5px] border border-[#f3c9cb] bg-[#fff6f5] px-2 text-[#a43e42] hover:bg-[#fee2e2]"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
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
          total={items.length}
          onPageChange={setPage}
          onPageSizeChange={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          leftSummary={
            <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#526077] tabular-nums">
              <span>
                共 <strong className="text-[#191b2e]">{items.length}</strong> 条
              </span>
              <span className="text-[#216c54]">核验成功 {verifiedNum}</span>
              <span className="text-[#a43e42]">核验失败 {failedNum}</span>
            </div>
          }
        />

        {/* Room Verification Check Modal */}
        {readinessOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <div className="w-full max-w-lg space-y-4 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl">
              <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2.5">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#245ce5]" />
                  <h3 className="text-[15.5px] font-semibold text-[#191b2e]">房源核验</h3>
                </div>
                <button type="button" onClick={() => setReadinessOpen(false)} className="rounded p-1 text-[#8b8fa3]">
                  <X className="h-4 w-4" />
                </button>
              </div>

              <label className="block space-y-1">
                <span className="text-[11.5px] text-[#526077]">选择待查验房间</span>
                <MwSelect
                  size="sm"
                  value={readinessRoomId}
                  onChange={(e) => setReadinessRoomId(e.target.value)}
                  className="w-full"
                >
                  {(data?.candidateRooms ?? []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.houseCode} · {r.label}
                    </option>
                  ))}
                </MwSelect>
              </label>

              {readinessLoading ? (
                <div className="py-6 text-center text-[#8b8fa3]">正在查询房间核验门禁状态...</div>
              ) : readinessData ? (
                <div className="space-y-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[#647189]">签约门禁状态：</span>
                    {readinessData.houseDeclareReadyForRegister ? (
                      <span className="rounded-full bg-[#edf8f2] px-2.5 py-0.5 font-semibold text-[#216c54]">
                        允许登记租客签约
                      </span>
                    ) : (
                      <span className="rounded-full bg-[#fff6f5] px-2.5 py-0.5 font-semibold text-[#a43e42]">
                        未通过核验（门禁拦截）
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#647189]">企业强制签约前核验策略：</span>
                    <span className="font-medium text-[#191b2e]">
                      {readinessData.requirePropertyVerifyBeforeSign ? '已开启强制拦截' : '未强制拦截'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#647189]">当前核验状态：</span>
                    <span className="font-medium text-[#185bb1]">
                      {(PROPERTY_VERIFY_STATUS_BADGES[readinessData.verifyStatus] || {}).label ||
                        PROPERTY_VERIFY_CODE_LABELS[String(readinessData.verifyStatusCode ?? '0')] ||
                        readinessData.verifyStatus}
                    </span>
                  </div>
                  {readinessData.latestRecord && (
                    <div className="border-t border-[#e2e8f0] pt-2 text-[11.5px] text-[#4f5368]">
                      最新核验单：<span className="font-mono text-[#245ce5]">{readinessData.latestRecord.verifyNo}</span>
                      {readinessData.latestRecord.verifyCode && (
                        <> · 核验码 {readinessData.latestRecord.verifyCode}</>
                      )}
                      {readinessData.latestRecord.filingNo && (
                        <> · 备案号 {readinessData.latestRecord.filingNo}</>
                      )}
                    </div>
                  )}
                </div>
              ) : null}

              <div className="flex justify-end">
                <button type="button" onClick={() => setReadinessOpen(false)} className="mw-btn mw-btn-outline">
                  关闭
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Batch Verify Modal */}
        {batchOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleBatchVerify(e)}
              className="w-full max-w-lg space-y-3.5 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">批量房源核验</h3>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  required
                  value={batchForm.cityName}
                  onChange={(e) => setBatchForm({ ...batchForm, cityName: e.target.value })}
                  placeholder="城市（如 上海市）"
                  className="mw-input"
                />
                <input
                  value={batchForm.certNoPrefix}
                  onChange={(e) => setBatchForm({ ...batchForm, certNoPrefix: e.target.value })}
                  placeholder="产权证前缀"
                  className="mw-input"
                />
              </div>
              <input
                required
                value={batchForm.verifyChannel}
                onChange={(e) => setBatchForm({ ...batchForm, verifyChannel: e.target.value })}
                placeholder="政府监管核验渠道"
                className="mw-input w-full"
              />
              <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3">
                <div className="flex items-center justify-between font-semibold text-[#526077]">
                  <span>勾选需要提交批量核验的房源 ({selectedRoomIds.length})</span>
                  <div className="flex gap-2 text-[11px] font-normal">
                    <button
                      type="button"
                      onClick={() => setSelectedRoomIds((data?.candidateRooms ?? []).map((r) => r.id))}
                      className="text-[#245ce5] hover:underline"
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedRoomIds([])}
                      className="text-[#647189] hover:underline"
                    >
                      清空
                    </button>
                  </div>
                </div>
                {(data?.candidateRooms ?? []).map((r) => {
                  const badge =
                    PROPERTY_VERIFY_STATUS_BADGES[r.verifyStatus || 'UNVERIFIED'] ||
                    PROPERTY_VERIFY_STATUS_BADGES.UNVERIFIED;
                  return (
                    <label
                      key={r.id}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded border border-[#dce4ec]/70 bg-white px-2.5 py-1.5"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedRoomIds.includes(r.id)}
                          onChange={(e) =>
                            setSelectedRoomIds((prev) =>
                              e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id),
                            )
                          }
                        />
                        <span className="font-mono text-[#245ce5]">{r.houseCode}</span>
                        <span className="truncate">{r.label}</span>
                      </span>
                      <span className={badge.className}>{badge.label}</span>
                    </label>
                  );
                })}
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setBatchOpen(false)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" className="mw-btn mw-btn-primary">
                  提交批量核验
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Custom Filing Modal */}
        {filingTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form
              onSubmit={(e) => void handleConfirmFiling(e)}
              className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
            >
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">补充产权信息 — {filingTarget.houseCode}</h3>
              <p className="text-[12px] text-[#526077]">{filingTarget.roomAddress}</p>
              {modalError && (
                <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                  {modalError}
                </div>
              )}
              <label className="block space-y-1">
                <span className="text-[11.5px] text-[#526077]">网签备案号（留空将自动生成）</span>
                <input
                  placeholder="如：沪房租备(2026)第00182号"
                  value={filingNoInput}
                  onChange={(e) => setFilingNoInput(e.target.value)}
                  className="mw-input w-full font-mono"
                />
              </label>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setFilingTarget(null)} className="mw-btn mw-btn-outline">
                  取消
                </button>
                <button type="submit" disabled={filingSubmitting} className="mw-btn mw-btn-primary">
                  {filingSubmitting ? '提交中...' : '确认网签备案'}
                </button>
              </div>
            </form>
          </div>
        )}

        <QftDetailModal
          open={Boolean(detailItem)}
          title={`核验与网签详情 · ${detailItem?.verifyNo || ''}`}
          subtitle={`${detailItem?.roomAddress || ''}${detailItem?.cityName ? ` · ${detailItem.cityName}` : ''}`}
          badges={
            detailItem
              ? [
                  {
                    label: (
                      PROPERTY_VERIFY_STATUS_BADGES[detailItem.verifyStatus] ||
                      PROPERTY_VERIFY_STATUS_BADGES.UNVERIFIED
                    ).label,
                    className: (
                      PROPERTY_VERIFY_STATUS_BADGES[detailItem.verifyStatus] ||
                      PROPERTY_VERIFY_STATUS_BADGES.UNVERIFIED
                    ).className,
                  },
                ]
              : []
          }
          headerActions={
            detailItem &&
            canOperate && (
              <>
                {detailItem.verifyStatus !== 'FILED' && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setFilingNoInput(detailItem.filingNo || '');
                      setFilingTarget(detailItem);
                    }}
                    className="mw-btn mw-btn-primary"
                  >
                    提交网签备案
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setDeleteTarget(detailItem);
                  }}
                  className="rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-1.5 text-[12px] text-[#a43e42]"
                >
                  删除核验记录
                </button>
              </>
            )
          }
          onClose={() => setDetailItem(null)}
        >
          {detailItem && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
              <div>
                <span className="text-[#647189]">核验流水号：</span>
                <strong className="font-mono text-[#191b2e]">{detailItem.verifyNo}</strong>
              </div>
              <div>
                <span className="text-[#647189]">房源编号：</span>
                <span className="font-mono text-[#191b2e]">{detailItem.houseCode}</span>
              </div>
              <div>
                <span className="text-[#647189]">监管核验渠道：</span>
                <span className="text-[#191b2e]">{detailItem.verifyChannel}</span>
              </div>
              <div>
                <span className="text-[#647189]">签约前置校验：</span>
                <span className={detailItem.houseDeclareReadyForRegister ? 'text-[#216c54]' : 'text-[#a43e42]'}>
                  {detailItem.houseDeclareReadyForRegister ? '已就绪（可签约）' : '未就绪（拦截）'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">产权证号：</span>
                <span className="font-mono text-[#191b2e]">{detailItem.certNo || '待补齐'}</span>
              </div>
              <div>
                <span className="text-[#647189]">官方核验码：</span>
                <span className="font-mono text-[#185bb1]">{detailItem.verifyCode || '—'}</span>
              </div>
              <div>
                <span className="text-[#647189]">网签备案号：</span>
                <span className="font-mono text-[#216c54]">{detailItem.filingNo || '未网签'}</span>
              </div>
              <div>
                <span className="text-[#647189]">核验时间：</span>
                <span className="font-mono text-[#191b2e]">
                  {detailItem.verifiedAt ? detailItem.verifiedAt.slice(0, 16).replace('T', ' ') : '—'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">有效期至：</span>
                <span className="font-mono text-[#191b2e]">
                  {detailItem.expiresAt ? detailItem.expiresAt.slice(0, 10) : '—'}
                </span>
              </div>
              <div>
                <span className="text-[#647189]">经办人：</span>
                <span className="text-[#191b2e]">{detailItem.operatorName}</span>
              </div>
            </div>
          )}
        </QftDetailModal>

        <MwConfirmDialog
          open={Boolean(deleteTarget)}
          title="确认删除核验记录"
          description={`确认删除房源核验记录「${deleteTarget?.verifyNo || ''} (${deleteTarget?.roomAddress || ''})」吗？`}
          confirmText="确认删除"
          loading={deleting}
          error={modalError}
          onConfirm={handleConfirmDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      </div>
    </AppShell>
  );
}

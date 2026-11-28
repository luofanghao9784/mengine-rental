'use client';

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { IotRoomMeterLink } from '@/components/iot/iot-room-meter-link';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { apiRequest } from '@/lib/api';
import { CONTRACT_MEDIUM_LABELS } from '@/components/property/property-labels';
import { BILL_STATUS_BADGES, CONTRACT_STATUS_BADGES, ROOM_FOLLOW_TYPE_LABELS, ROOM_LEASE_BADGES } from '@/lib/labels';
import {
  QFT_ROOM_DETAIL_IMPLEMENTED,
  QFT_ROOM_DETAIL_ROW1,
  QFT_ROOM_DETAIL_ROW2,
  type QftRoomDetailTabKey,
} from './qft-room-detail-tabs';
import type { QftRoomDetailModalData } from './qft-room-detail-types';

function formatDateTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function InfoGrid({ pairs }: { pairs: Array<{ label: string; value: string }> }) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12px] sm:grid-cols-3">
      {pairs.map((p) => (
        <div key={p.label} className="min-w-0">
          <span className="text-[#8b8fa3]">{p.label}：</span>
          <span className="break-words font-medium text-[#191b2e]">{p.value || '—'}</span>
        </div>
      ))}
    </div>
  );
}

function PlaceholderPane({ tabLabel }: { tabLabel: string }) {
  return (
    <div className="rounded-[14px] border border-dashed border-[#dce4ec] bg-[#fafcff] px-6 py-16 text-center">
      <p className="text-[14px] font-medium text-[#526077]">{tabLabel}</p>
      <p className="mt-2 text-[12.5px] text-[#8b8fa3]">该页签字段与列表尚未完成采集对齐，本期仅保留入口，正文待补充。</p>
    </div>
  );
}

function RightRail({
  data,
  onPreviewMediaError,
}: {
  data: QftRoomDetailModalData['rightRail'];
  onPreviewMediaError?: () => void;
}) {
  const items = [
    { label: '房间图片', value: data.photoCount > 0 ? `${data.photoCount} 张` : '未设置' },
    { label: '视频', value: data.videoCount > 0 ? `${data.videoCount} 个` : '未设置' },
    { label: '合同/证件照片', value: data.docCount > 0 ? `${data.docCount} 张` : '未设置' },
    { label: '定金', value: data.earnestLabel },
    { label: '定价', value: data.pricingAmount && data.pricingAmount !== '***' ? `¥${data.pricingAmount}` : '未设置' },
    { label: '退房', value: data.checkoutLabel },
    { label: '门锁', value: data.lockLabel },
    { label: '冷水表', value: data.coldWaterLabel },
    { label: '热水表', value: data.hotWaterLabel },
    { label: '房东信息', value: data.landlordLabel },
  ];
  return (
    <div className="space-y-4">
      <h3 className="text-[12.5px] font-semibold text-[#191b2e]">媒体 / 设备</h3>
      <ul className="space-y-2.5 text-[12px]">
        {items.map((it) => (
          <li key={it.label} className="flex justify-between gap-2 border-b border-[#edf1f7] pb-2">
            <span className="text-[#647189]">{it.label}</span>
            <span className="text-right font-medium text-[#191b2e]">{it.value}</span>
          </li>
        ))}
      </ul>
      {data.media.photos[0]?.url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={data.media.photos[0].url}
          alt="房间预览图"
          className="h-24 w-full rounded-lg border border-[#e5ebf3] object-cover"
          onError={() => onPreviewMediaError?.()}
        />
      )}
    </div>
  );
}

interface QftRoomDetailModalProps {
  roomId: string;
  initialTab?: QftRoomDetailTabKey;
  onClose: () => void;
}

export function QftRoomDetailModal({ roomId, initialTab = 'info', onClose }: QftRoomDetailModalProps) {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<QftRoomDetailTabKey>(initialTab);
  const [followDraft, setFollowDraft] = useState({ followType: 'GENERAL', content: '' });
  const [memoDraft, setMemoDraft] = useState({ title: '', content: '' });

  const { data, isLoading, error } = useQuery({
    queryKey: ['qft-room-detail-modal', roomId],
    queryFn: async () =>
      (await apiRequest<QftRoomDetailModalData>(`/api/v1/qft-replica/rooms/${roomId}/detail-modal`)).data,
  });

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['qft-room-detail-modal', roomId] }),
    [queryClient, roomId],
  );
  const previewMediaRefreshRef = useRef(new Set<string>());
  const handlePreviewMediaError = useCallback(() => {
    const previewKey = data?.rightRail.media.photos[0]?.url ?? roomId;
    if (previewMediaRefreshRef.current.has(previewKey)) return;
    previewMediaRefreshRef.current.add(previewKey);
    void refresh();
  }, [data?.rightRail.media.photos, roomId, refresh]);

  const createFollow = useMutation({
    mutationFn: async () => {
      await apiRequest(`/api/v1/rooms/${roomId}/follow-ups`, {
        method: 'POST',
        body: { followType: followDraft.followType, content: followDraft.content.trim() },
      });
    },
    onSuccess: async () => {
      setFollowDraft((s) => ({ ...s, content: '' }));
      await refresh();
    },
  });

  const createMemo = useMutation({
    mutationFn: async () => {
      const remindAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      await apiRequest(`/api/v1/rooms/${roomId}/memos`, {
        method: 'POST',
        body: {
          title: memoDraft.title.trim(),
          content: memoDraft.content.trim() || null,
          remindAt,
          priority: 'NORMAL',
        },
      });
    },
    onSuccess: async () => {
      setMemoDraft({ title: '', content: '' });
      await refresh();
    },
  });

  const row1 = useMemo(
    () =>
      QFT_ROOM_DETAIL_ROW1.map((t) => ({
        key: t.key,
        label: t.label,
        count: data?.tabCounts?.[t.key],
      })),
    [data],
  );
  const row2 = useMemo(
    () =>
      QFT_ROOM_DETAIL_ROW2.map((t) => ({
        key: t.key,
        label: t.label,
        count: data?.tabCounts?.[t.key],
      })),
    [data],
  );

  const leaseBadge = data ? ROOM_LEASE_BADGES[data.leaseState as keyof typeof ROOM_LEASE_BADGES] : null;

  const intentBadges = data
    ? [
        { on: data.tenantIntent.treatCheckOut, label: '待退' },
        { on: data.tenantIntent.treatSublease, label: '待转' },
        { on: data.tenantIntent.treatBarter, label: '待换' },
        { on: data.tenantIntent.treatRenew, label: '待续' },
      ]
    : [];

  const activeTabLabel =
    [...QFT_ROOM_DETAIL_ROW1, ...QFT_ROOM_DETAIL_ROW2].find((t) => t.key === activeTab)?.label ?? '';

  return (
    <QftDetailModal
      open
      dataRoomId={roomId}
      title={data?.modalTitle || '房间详情'}
      tabVariant="pill"
      badges={[
        ...(leaseBadge ? [{ label: leaseBadge.label, className: leaseBadge.className }] : []),
        ...intentBadges.map((i) => ({
          label: i.label,
          className: i.on
            ? 'rounded-full border border-[#c8d9ff] bg-[#e8f0ff] px-2 py-0.5 text-[11px] font-semibold text-[#245ce5]'
            : 'rounded-full border border-[#eceff3] bg-[#f7f8fa] px-2 py-0.5 text-[11px] text-[#aab0be]',
        })),
      ]}
      tabs={row1}
      secondaryTabs={row2}
      activeTab={activeTab}
      onTabChange={(key) => setActiveTab(key as QftRoomDetailTabKey)}
      rightRail={data ? <RightRail data={data.rightRail} onPreviewMediaError={handlePreviewMediaError} /> : null}
      maxWidthClass="max-w-[1280px]"
      onClose={onClose}
    >
      {isLoading && <p className="py-12 text-center text-[13px] text-[#647189]">正在加载房间详情…</p>}
      {error && (
        <p className="py-12 text-center text-[13px] text-[#a43e42]">{(error as Error).message || '加载失败'}</p>
      )}
      {data && activeTab === 'info' && (
        <div className="space-y-4">
          <section className="rounded-[14px] border border-[#e5ebf3] bg-white p-4">
            <h3 className="mb-3 text-[13.5px] font-semibold text-[#191b2e]">基本信息</h3>
            <InfoGrid
              pairs={[
                { label: '物业地址', value: data.roomInfo.basic.propertyAddress },
                { label: '门牌号', value: data.roomInfo.basic.doorNumber },
                { label: '户型', value: data.roomInfo.basic.huxing },
                { label: '建筑面积', value: data.roomInfo.basic.buildingArea },
                { label: '房型', value: data.roomInfo.basic.roomType },
                { label: '店面', value: data.roomInfo.basic.storeName },
                { label: '到期时间', value: data.roomInfo.basic.contractEnd },
                { label: '管家', value: data.roomInfo.basic.butlerName },
              ]}
            />
          </section>
          <section className="rounded-[14px] border border-[#e5ebf3] bg-white p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[13.5px] font-semibold text-[#191b2e]">租客信息</h3>
              <button type="button" className="mw-btn-secondary px-2.5 py-1 text-[11.5px]" disabled>
                编辑租客
              </button>
            </div>
            <InfoGrid
              pairs={[
                { label: '租客性别', value: data.roomInfo.tenant.gender },
                { label: '租客姓名', value: data.roomInfo.tenant.tenantName },
                { label: '联系电话', value: data.roomInfo.tenant.phone },
                { label: '其他电话', value: data.roomInfo.tenant.otherPhone },
                { label: '渠道来源', value: data.roomInfo.tenant.channelSource },
                { label: '业务人员', value: data.roomInfo.tenant.salesmanName },
                { label: '协助人员', value: data.roomInfo.tenant.helperName },
                { label: '录入时间', value: data.roomInfo.tenant.createdAt },
              ]}
            />
          </section>
          <section className="rounded-[14px] border border-[#e5ebf3] bg-white p-4">
            <h3 className="mb-3 text-[13.5px] font-semibold text-[#191b2e]">账单提醒</h3>
            <p className="text-[12px]">
              <span className="text-[#8b8fa3]">下期房租收款日：</span>
              <span className="font-medium text-[#191b2e]">{data.roomInfo.billReminder.nextRentCollectionDate}</span>
            </p>
          </section>
          {data.roomInfo.lease && (
            <section className="rounded-[14px] border border-[#e5ebf3] bg-white p-4">
              <h3 className="mb-3 text-[13.5px] font-semibold text-[#191b2e]">租赁信息</h3>
              <InfoGrid
                pairs={[
                  { label: '开始时间', value: data.roomInfo.lease.startDate },
                  { label: '结束时间', value: data.roomInfo.lease.endDate },
                  { label: '出房价格', value: data.roomInfo.lease.rentPrice === '***' ? '无权查看' : `¥${data.roomInfo.lease.rentPrice}` },
                  { label: '房屋押金', value: data.roomInfo.lease.depositMoney === '***' ? '无权查看' : `¥${data.roomInfo.lease.depositMoney}` },
                  { label: '缴费方式', value: data.roomInfo.lease.paymentMethod },
                  { label: '合同性质', value: data.roomInfo.lease.contractNature },
                  { label: '推迟天数', value: String(data.roomInfo.lease.postponeDays) },
                ]}
              />
            </section>
          )}
          <section className="rounded-[14px] border border-[#e5ebf3] bg-white p-4">
            <h3 className="mb-2 text-[13.5px] font-semibold text-[#191b2e]">备注信息</h3>
            <p className="text-[12px] text-[#526077]">{data.roomInfo.remark}</p>
            <h3 className="mb-2 mt-3 text-[13.5px] font-semibold text-[#191b2e]">内部备注</h3>
            <p className="text-[12px] text-[#526077]">{data.roomInfo.internalRemark}</p>
          </section>
        </div>
      )}

      {data && activeTab === 'tenant_bills' && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <button type="button" className="mw-btn-secondary px-3 py-1.5 text-[12px]" disabled>
              全部展开
            </button>
            <button type="button" className="mw-btn-secondary px-3 py-1.5 text-[12px]" disabled>
              重新生成
            </button>
            <button type="button" className="mw-btn-primary px-3 py-1.5 text-[12px]" disabled>
              添加账单
            </button>
          </div>
          <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
            <table className="mw-qft-table min-w-[960px]">
              <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                <tr>
                  {['缴费次数', '应收时间', '有效期', '应收房租', '其他', '逾期费', '应收金额', '收款状态', '实收金额', '催收过程'].map(
                    (h) => (
                      <th key={h} className="px-3 py-2.5 text-left text-[12px] font-medium">
                        {h}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf1f7]">
                {data.tenantBills.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-3 py-10 text-center text-[12.5px] text-[#8b8fa3]">
                      该房间暂无租客账单
                    </td>
                  </tr>
                ) : (
                  data.tenantBills.map((b) => {
                    const isPayable = b.tradeDirection === 'PAYABLE';
                    const payableAmt = b.payableAmount ?? '0.00';
                    const paidOut = b.paidAmount ?? '0.00';
                    return (
                      <tr key={b.id} className="hover:bg-[#fafcff] text-[12px]">
                        <td className="px-3 py-2.5">{b.paymentIndex}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono">{b.receivableDate}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px]">{b.validityPeriod}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">{b.rentReceivable}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">{b.otherReceivable}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">{b.overdueFee}</td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums">
                          {isPayable ? (
                            <span>
                              <span className="mr-1 text-[10px] font-normal text-[#8b8fa3]">应付</span>
                              {payableAmt}
                            </span>
                          ) : (
                            b.receivableAmount
                          )}
                        </td>
                        <td className="px-3 py-2.5">{b.collectionStatus}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {isPayable ? (
                            paidOut === '0.00' ? (
                              '—'
                            ) : (
                              <span>
                                <span className="mr-1 text-[10px] text-[#8b8fa3]">实退</span>
                                {paidOut}
                              </span>
                            )
                          ) : (
                            b.receivedAmount
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-[#8b8fa3]">{b.collectionTrail}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#edf1f7] pt-3 text-[12px]">
            <div className="flex flex-wrap gap-2">
              <button type="button" className="mw-btn-secondary px-3 py-1.5" disabled>
                批量收款
              </button>
              <button type="button" className="mw-btn-secondary px-3 py-1.5" disabled>
                批量催缴
              </button>
              <button type="button" className="mw-btn-secondary px-3 py-1.5" disabled>
                打印账单
              </button>
            </div>
            {data.billToolbarSummary ? (
              <p className="text-[#526077]">
                总应收 ¥{data.billToolbarSummary.totalReceivable} · 押金 ¥{data.billToolbarSummary.deposit} · 房租 ¥
                {data.billToolbarSummary.rent} · 未收 ¥{data.billToolbarSummary.unreceived} · 已收 ¥
                {data.billToolbarSummary.received}
              </p>
            ) : (
              <p className="text-[#8b8fa3]">金额汇总因权限已脱敏</p>
            )}
          </div>
        </div>
      )}

      {data && activeTab === 'follow_ups' && (
        <div className="space-y-3">
          <form
            className="flex flex-wrap items-end gap-2 rounded-[12px] border border-[#e5ebf3] bg-[#fafbfd] p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!followDraft.content.trim()) return;
              void createFollow.mutate();
            }}
          >
            <label className="text-[12px]">
              <span className="mb-1 block text-[#647189]">跟进事项</span>
              <select
                className="rounded-lg border border-[#dce4ec] px-2 py-1.5"
                value={followDraft.followType}
                onChange={(e) => setFollowDraft((s) => ({ ...s, followType: e.target.value }))}
              >
                {Object.entries(ROOM_FOLLOW_TYPE_LABELS).map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-[220px] flex-1 text-[12px]">
              <span className="mb-1 block text-[#647189]">备注内容</span>
              <input
                className="w-full rounded-lg border border-[#dce4ec] px-2 py-1.5"
                value={followDraft.content}
                onChange={(e) => setFollowDraft((s) => ({ ...s, content: e.target.value }))}
                placeholder="示例：已电话沟通续约意向"
              />
            </label>
            <button type="submit" className="mw-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-[12px]" disabled={createFollow.isPending}>
              <Plus className="h-3.5 w-3.5" />
              添加跟进
            </button>
          </form>
          <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
            <table className="mw-qft-table min-w-[900px]">
              <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                <tr>
                  {['跟进时间', '跟进人', '跟进对象', '跟进事项', '备注内容', '跟进结果', '录音', '图片'].map((h) => (
                    <th key={h} className="px-3 py-2.5 text-left text-[12px] font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf1f7]">
                {data.followUps.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-3 py-10 text-center text-[12.5px] text-[#8b8fa3]">
                      暂无跟进记录
                    </td>
                  </tr>
                ) : (
                  data.followUps.map((row) => (
                    <tr key={row.id} className="text-[12px] hover:bg-[#fafcff]">
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono">{formatDateTime(row.followedAt)}</td>
                      <td className="px-3 py-2.5">{row.followerName}</td>
                      <td className="px-3 py-2.5">{row.followTarget}</td>
                      <td className="px-3 py-2.5">
                        {ROOM_FOLLOW_TYPE_LABELS[row.followMatter] || row.followMatter}
                      </td>
                      <td className="max-w-[200px] px-3 py-2.5">{row.remark}</td>
                      <td className="px-3 py-2.5">{row.followResult}</td>
                      <td className="px-3 py-2.5">{row.audio}</td>
                      <td className="px-3 py-2.5">{row.image}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data && activeTab === 'deposits' && (
        <div className="space-y-3">
          <h3 className="text-[14px] font-semibold text-[#191b2e]">定金记录 ({(data.depositBills ?? []).length})</h3>
          <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
            <table className="mw-qft-table min-w-[880px]">
              <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                <tr>
                  {['账单编号', '费用摘要', '对象', '账单日', '金额(元)', '已付(元)', '待结清', '状态'].map((h) => (
                    <th key={h} className="px-3 py-2.5 text-left text-[12px] font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf1f7]">
                {(data.depositBills ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-3 py-10 text-center text-[12.5px] text-[#8b8fa3]">
                      该房间暂无定金收付记录
                    </td>
                  </tr>
                ) : (
                  (data.depositBills ?? []).map((b) => {
                    const st = BILL_STATUS_BADGES[b.billStatus];
                    const isRefund = b.tradeDirection === 'PAYABLE';
                    return (
                      <tr key={b.id} className="text-[12px] hover:bg-[#fafcff]">
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono">{b.billCode}</td>
                        <td className="px-3 py-2.5">{b.itemSummary || (isRefund ? '退定金' : '定金')}</td>
                        <td className="px-3 py-2.5">{b.counterpartyName}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono">{b.tradeDate}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          <span className="mr-1 text-[10px] text-[#8b8fa3]">{isRefund ? '应退' : '应收'}</span>¥{b.receivableAmount}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-[#216c54]">
                          <span className="mr-1 text-[10px] text-[#8b8fa3]">{isRefund ? '实退' : '实收'}</span>¥{b.realAmount}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                          {b.debtAmount === '***' ? '¥***' : `¥${b.debtAmount}`}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className={st?.className || ''}>{st?.label || b.billStatus}</span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data && activeTab === 'contracts' && (
        <div className="space-y-3">
          <h3 className="text-[14px] font-semibold text-[#191b2e]">电子合同档案 ({(data.contracts ?? []).length})</h3>
          <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
            <table className="mw-qft-table min-w-[920px]">
              <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                <tr>
                  {['合同编号', '合同类型', '签约对象', '租期', '月租/押金', '状态'].map((h) => (
                    <th key={h} className="px-3 py-2.5 text-left text-[12px] font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf1f7]">
                {(data.contracts ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-3 py-10 text-center text-[12.5px] text-[#8b8fa3]">
                      该房间暂无电子合同记录
                    </td>
                  </tr>
                ) : (
                  (data.contracts ?? []).map((c) => {
                    const st = CONTRACT_STATUS_BADGES[c.contractStatus];
                    return (
                      <tr key={c.id} className="text-[12px] hover:bg-[#fafcff]">
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono font-medium">{c.contractNo}</td>
                        <td className="px-3 py-2.5">
                          {CONTRACT_MEDIUM_LABELS[c.contractType as keyof typeof CONTRACT_MEDIUM_LABELS]
                            || c.contractType
                            || c.contractNature}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="font-medium">{c.counterpartyName}</span>
                          {c.counterpartyPhoneMasked ? (
                            <span className="ml-1 text-[11px] text-[#8b8fa3]">{c.counterpartyPhoneMasked}</span>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono">
                          {c.contractStart} ~ {c.contractEnd}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono tabular-nums">
                          <div>{c.rentPrice !== '***' ? `¥${c.rentPrice}/月` : '无权查看'}</div>
                          <div className="text-[11px] text-[#8b8fa3]">
                            {c.depositMoney !== '***' ? `押 ¥${c.depositMoney}` : '押金脱敏'}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className={st?.className || ''}>{st?.label || c.contractStatus}</span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data && activeTab === 'memos' && (
        <div className="space-y-3">
          <form
            className="flex flex-wrap items-end gap-2 rounded-[12px] border border-[#e5ebf3] bg-[#fafbfd] p-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!memoDraft.title.trim()) return;
              void createMemo.mutate();
            }}
          >
            <label className="min-w-[140px] text-[12px]">
              <span className="mb-1 block text-[#647189]">备忘对象</span>
              <input
                className="w-full rounded-lg border border-[#dce4ec] px-2 py-1.5"
                value={memoDraft.title}
                onChange={(e) => setMemoDraft((s) => ({ ...s, title: e.target.value }))}
                placeholder="示例租客张三"
              />
            </label>
            <label className="min-w-[220px] flex-1 text-[12px]">
              <span className="mb-1 block text-[#647189]">备忘内容</span>
              <input
                className="w-full rounded-lg border border-[#dce4ec] px-2 py-1.5"
                value={memoDraft.content}
                onChange={(e) => setMemoDraft((s) => ({ ...s, content: e.target.value }))}
                placeholder="示例：下周催缴第二期房租"
              />
            </label>
            <button type="submit" className="mw-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-[12px]" disabled={createMemo.isPending}>
              <Plus className="h-3.5 w-3.5" />
              添加备忘
            </button>
          </form>
          <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
            <table className="mw-qft-table">
              <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                <tr>
                  {['登记时间', '备忘对象', '备忘内容', '登记人', '状态'].map((h) => (
                    <th key={h} className="px-3 py-2.5 text-left text-[12px] font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf1f7]">
                {data.memos.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-10 text-center text-[12.5px] text-[#8b8fa3]">
                      暂无备忘提醒
                    </td>
                  </tr>
                ) : (
                  data.memos.map((m) => (
                    <tr key={m.id} className="text-[12px] hover:bg-[#fafcff]">
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono">{formatDateTime(m.registeredAt)}</td>
                      <td className="px-3 py-2.5">{m.memoTarget}</td>
                      <td className="px-3 py-2.5">{m.memoContent}</td>
                      <td className="px-3 py-2.5">{m.registrarName}</td>
                      <td className="px-3 py-2.5">{m.status}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data && activeTab === 'meters' && (
        <section className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[14px] font-semibold text-[#191b2e]">
            水电抄表与充值流水 ({data.tabCounts?.meters ?? 0})
          </h3>
          <IotRoomMeterLink roomId={roomId} devices={data.rightRail.smartDevices} />
        </section>
      )}

      {data && !QFT_ROOM_DETAIL_IMPLEMENTED.includes(activeTab) && (
        <PlaceholderPane tabLabel={activeTabLabel} />
      )}
    </QftDetailModal>
  );
}

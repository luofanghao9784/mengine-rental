'use client';

import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { apiRequest } from '@/lib/api';
import { formatMoneyCell } from '@/lib/format';
import {
  BILL_STATUS_BADGES,
  CONTRACT_STATUS_BADGES,
  FLOW_STAGE_BADGES,
  PAYMENT_METHOD_LABELS,
  ROOM_AUDIT_ACTION_LABELS,
  ROOM_FOLLOW_TYPE_LABELS,
  ROOM_LEASE_BADGES,
} from '@/lib/labels';
import { EXTENDED_AUDIT_ACTION_LABELS } from '@/components/property/property-labels';
import { formatVacantDaysTableCell } from '@/lib/vacant-days-display';

const WORK_ORDER_STATUS_LABELS: Record<string, string> = {
  PENDING: '待派单',
  PRE_AUDIT_PENDING: '待客服审核',
  SUBMITTED: '待派单',
  ASSIGNED: '已派单',
  DISPATCHED: '已派工待接单',
  IN_PROGRESS: '上门维修中',
  COMPLETED_WAIT_CONFIRM: '待交差验收',
  POSTED_TO_FINANCE: '已财务入账',
  CLOSED_ARCHIVED: '已回访归档',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
};

const PATROL_STATUS_LABELS: Record<string, string> = {
  PENDING: '待巡房',
  SCHEDULED: '待巡房',
  IN_PROGRESS: '巡房中',
  COMPLETED: '已完成',
  ISSUE_FOUND: '发现异常',
};

const PRIORITY_LABELS: Record<string, string> = {
  HIGH: '高',
  MEDIUM: '中',
  LOW: '低',
};

export interface ClassicRoomSummary {
  id: string;
  housingId: string;
  storeId: string;
  storeName?: string;
  areaName?: string | null;
  communityName?: string;
  propertyAddress?: string;
  doorNumber?: string;
  huxing?: string | null;
  totalAreaSqm?: string | null;
  entrustMode?: string;
  landlordName?: string | null;
  landlordContractStart?: string | null;
  landlordContractEnd?: string | null;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  houseCode: string;
  roomNumber: string;
  leaseState: 'VACANT' | 'RESERVED' | 'LEASED' | 'EXPIRED';
  isDirty: boolean;
  isConfiguring: boolean;
  isFrozen: boolean;
  pricingAmount: string;
  ownerFloorPrice: string | null;
  activeTenantNameMasked: string | null;
  activeTenantPhoneMasked: string | null;
  activeContractStart?: string | null;
  activeContractEnd?: string | null;
  activeLeasePrice?: string | null;
  activeContractDeposit?: string | null;
  vacantDays: number | null;
  wegArrearsDays?: number;
  insideAreaSqm?: string | null;
  orientation?: string | null;
  floorNumber?: number | null;
  roomTypeName?: string | null;
  salesmanName?: string | null;
  helperName?: string | null;
  butlerName?: string | null;
  roomButlerName?: string | null;
  housingSalesmanName?: string | null;
  housingHelperName?: string | null;
  housingButlerName?: string | null;
  _fieldPermissions?: Record<string, boolean>;
}

export interface ClassicHousingGroup {
  housingId: string;
  title: string;
  subtitle: string;
  businessType: string;
  rooms: ClassicRoomSummary[];
}

interface ClassicBundleData {
  housing: {
    id: string;
    houseCode: string;
    doorNumber: string;
    communityName: string;
    address: string | null;
    storeName: string;
    businessType: string;
    trustType?: string;
    huxing: string | null;
    totalAreaSqm: string | null;
    entrustMode: string;
    landlordName: string;
    landlordContractStart: string | null;
    landlordContractEnd: string | null;
    salesmanName: string | null;
    butlerName: string | null;
    ownerFloorPrice: string | null;
  };
  rooms: ClassicRoomSummary[];
  landlordContracts: Array<{
    id: string;
    contractNo: string;
    counterpartyName: string;
    contractStart: string;
    contractEnd: string;
    rentPrice: string;
    contractStatus: string;
  }>;
  tenantContracts: Array<{
    id: string;
    roomNumber: string;
    contractNo: string;
    counterpartyName: string;
    contractStart: string;
    contractEnd: string;
    rentPrice: string;
    contractStatus: string;
  }>;
  tenantBills: Array<{
    id: string;
    billCode: string;
    counterpartyName: string;
    tradeDate: string;
    receivableAmount: string;
    debtAmount: string;
    billStatus: string;
    summary: string;
  }>;
  landlordBills: Array<{
    id: string;
    billCode: string;
    counterpartyName: string;
    tradeDate: string;
    receivableAmount: string;
    debtAmount: string;
    billStatus: string;
    summary: string;
  }>;
  otherPlans: Array<{
    id: string;
    billCode: string;
    counterpartyName: string;
    tradeDate: string;
    receivableAmount: string;
    debtAmount: string;
    billStatus: string;
    summary: string;
  }>;
  arrearsBills: Array<{
    id: string;
    billCode: string;
    counterpartyName: string;
    tradeDate: string;
    debtAmount: string;
    overdueDays: number;
    billStatus: string;
  }>;
  flows: Array<{
    id: string;
    serialNumber: string;
    paymentMethodCode: string;
    tradeAmount: string;
    finalAuditStatus: string;
    transactionAt: string;
  }>;
  renewalRecords: Array<{
    id: string;
    roomNumber: string;
    contractNo: string;
    counterpartyName: string;
    contractStart: string;
    contractEnd: string;
    rentPrice: string;
    contractStatus: string;
  }>;
  deliveryAssets: Array<{
    id: string;
    roomNumber: string;
    itemName: string;
    quantity: number;
    unitValue: string;
    condition: string;
    isVerified: boolean;
  }>;
  repairs: Array<{
    id: string;
    orderNo: string;
    roomNumber: string;
    description: string;
    orderStatus: string;
    collectCost: string;
  }>;
  cleanings: Array<{
    id: string;
    orderNo: string;
    roomNumber: string;
    description: string;
    orderStatus: string;
    collectCost: string;
  }>;
  renovationRecords: Array<{
    id: string;
    orderNo: string;
    roomNumber: string;
    description: string;
    orderStatus: string;
    collectCost: string;
  }>;
  patrols: Array<{
    id: string;
    taskNo: string;
    roomAddress: string;
    inspectorName: string;
    scheduledDate: string;
    status: string;
    score: number;
    issueSummary: string | null;
  }>;
  followUps: Array<{
    id: string;
    roomNumber: string;
    followType: string;
    content: string;
    authorName: string;
    createdAt: string;
  }>;
  memos: Array<{
    id: string;
    roomNumber: string;
    title: string;
    remindAt: string;
    priority: string;
    isCompleted: boolean;
  }>;
  auditLogs: Array<{
    id: string;
    actionCode: string;
    deltaAmount: string | null;
    createdAt: string;
  }>;
}

type ClassicTabKey =
  | 'landlordBills'
  | 'otherPlans'
  | 'flows'
  | 'arrearsBills'
  | 'renewalRecords'
  | 'followUps'
  | 'memos'
  | 'deliveryAssets'
  | 'repairs'
  | 'cleanings'
  | 'renovationRecords'
  | 'auditLogs'
  | 'landlordContracts'
  | 'patrols';

const CLASSIC_14_TABS: Array<{ key: ClassicTabKey; label: string }> = [
  { key: 'landlordBills', label: '房东账单' },
  { key: 'otherPlans', label: '其他收支计划' },
  { key: 'flows', label: '财务记录' },
  { key: 'arrearsBills', label: '欠款记录' },
  { key: 'renewalRecords', label: '续约记录' },
  { key: 'followUps', label: '跟进记录' },
  { key: 'memos', label: '备忘提醒' },
  { key: 'deliveryAssets', label: '物品增减' },
  { key: 'repairs', label: '维修记录' },
  { key: 'cleanings', label: '保洁记录' },
  { key: 'renovationRecords', label: '装修记录' },
  { key: 'auditLogs', label: '修改记录' },
  { key: 'landlordContracts', label: '电子合同' },
  { key: 'patrols', label: '巡房管理' },
];

export function ClassicSplitView({
  groupedHousings,
  onSelectRoomById,
  onOpenRoomAction,
}: {
  groupedHousings: ClassicHousingGroup[];
  onSelectRoomById: (roomId: string) => void;
  onOpenRoomAction?: (roomId: string, action: string) => void;
}) {
  const [selectedHousingId, setSelectedHousingId] = useState<string>(groupedHousings[0]?.housingId ?? '');
  const [activeTab, setActiveTab] = useState<ClassicTabKey>('landlordBills');

  useEffect(() => {
    if (groupedHousings.length === 0) {
      setSelectedHousingId('');
      return;
    }
    if (!groupedHousings.some((g) => g.housingId === selectedHousingId)) {
      setSelectedHousingId(groupedHousings[0].housingId);
    }
  }, [groupedHousings, selectedHousingId]);

  const { data: bundle, isLoading } = useQuery({
    queryKey: ['housing-classic-bundle', selectedHousingId],
    enabled: Boolean(selectedHousingId),
    queryFn: async () =>
      (await apiRequest<ClassicBundleData>(`/api/v1/housings/${selectedHousingId}/classic-bundle`)).data,
  });

  if (groupedHousings.length === 0) {
    return (
      <div className="px-4 py-16 text-center text-[12.5px] text-[#8b8fa3]">
        暂无符合当前筛选条件的房源套房
      </div>
    );
  }

  const getTabCount = (k: ClassicTabKey): number => {
    if (!bundle) return 0;
    return ((bundle[k] as unknown[]) ?? []).length;
  };

  const totalSubRoomRent = (bundle?.rooms ?? []).reduce(
    (s, r) => s + Number(r.activeLeasePrice || r.pricingAmount || 0),
    0,
  );
  const totalSubRoomDeposit = (bundle?.rooms ?? []).reduce(
    (s, r) => s + Number(r.activeContractDeposit || 0),
    0,
  );

  return (
    <div className="flex flex-col divide-y divide-[#dce4ec]">
      {/* PANE 1 (TOP): 套房/房东 12 列主表 */}
      <div className="max-h-[210px] overflow-auto bg-white">
        <table className="w-full text-left text-[12px]">
          <thead className="sticky top-0 z-10 border-b border-[#e2e8f0] bg-[#f8fafc] font-semibold text-[#475569]">
            <tr>
              <th className="whitespace-nowrap px-2.5 py-2">房源编号</th>
              <th className="whitespace-nowrap px-2.5 py-2">店面</th>
              <th className="whitespace-nowrap px-2.5 py-2">委托模式</th>
              <th className="whitespace-nowrap px-2.5 py-2">门牌号</th>
              <th className="whitespace-nowrap px-2.5 py-2">房东姓名</th>
              <th className="whitespace-nowrap px-2.5 py-2">户型</th>
              <th className="whitespace-nowrap px-2.5 py-2">建筑面积</th>
              <th className="whitespace-nowrap px-2.5 py-2">租赁期限</th>
              <th className="whitespace-nowrap px-2.5 py-2">收房人员 / 协助</th>
              <th className="whitespace-nowrap px-2.5 py-2">房源管家</th>
              <th className="whitespace-nowrap px-2.5 py-2">房间分配</th>
              <th className="whitespace-nowrap px-2.5 py-2 text-right">其他操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#f1f5f9]">
            {groupedHousings.map((hg) => {
              const first = hg.rooms[0];
              const selected = hg.housingId === selectedHousingId;
              const leasedCnt = hg.rooms.filter((r) => r.leaseState === 'LEASED').length;
              return (
                <tr
                  key={hg.housingId}
                  onClick={() => setSelectedHousingId(hg.housingId)}
                  className={`cursor-pointer transition ${selected ? 'bg-[#e8f0fe]' : 'hover:bg-[#f8fbff]'}`}
                >
                  <td className="whitespace-nowrap px-2.5 py-2 font-mono text-[#245ce5]">{first?.houseCode || '-'}</td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-[#191b2e]">{first?.storeName || '-'}</td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-[#4f5368]">{first?.entrustMode || '包租'}</td>
                  <td className="whitespace-nowrap px-2.5 py-2 font-medium text-[#191b2e]">
                    {first?.communityName} {first?.doorNumber}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-[#4f5368]">{first?.landlordName || '业主产权方'}</td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-[#4f5368]">{first?.huxing || '-'}</td>
                  <td className="whitespace-nowrap px-2.5 py-2 font-mono text-[#4f5368]">
                    {first?.totalAreaSqm ? `${first.totalAreaSqm}㎡` : '-'}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 font-mono text-[11.5px] text-[#526077]">
                    {first?.landlordContractStart && first?.landlordContractEnd
                      ? `${first.landlordContractStart} ~ ${first.landlordContractEnd}`
                      : '待补签托管合同'}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-[#4f5368]">
                    {first?.housingSalesmanName || first?.salesmanName || '-'}
                    {first?.housingHelperName ? ` / 助:${first.housingHelperName}` : ''}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-[#4f5368]">
                    {first?.housingButlerName || first?.butlerName || '-'}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2">
                    <span className="rounded bg-[#eef4ff] px-1.5 py-0.5 text-[11px] text-[#185bb1] tabular-nums">
                      共{hg.rooms.length}间（已租{leasedCnt}）
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedHousingId(hg.housingId);
                        if (first) onSelectRoomById(first.id);
                      }}
                      className="text-[11.5px] font-medium text-[#245ce5] hover:underline"
                    >
                      查看明细
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* PANE 2 (MIDDLE): 选中套房下的子房间列表 */}
      <div className="bg-[#fbfcfe]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#edf1f7] bg-[#f4f7fc] px-3 py-1.5 text-[11.5px]">
          <div className="flex items-center gap-2 font-medium text-[#191b2e]">
            <span>子房间明细：</span>
            <span className="text-[#245ce5]">
              {bundle ? `${bundle.housing.communityName} ${bundle.housing.doorNumber}（${bundle.housing.houseCode}）` : '加载中...'}
            </span>
          </div>
          <div className="flex items-center gap-3 font-mono text-[#4f5368] tabular-nums">
            <span>【总租客租金：¥{totalSubRoomRent.toFixed(2)}元</span>
            <span>|</span>
            <span>总租客押金：¥{totalSubRoomDeposit.toFixed(2)}元】</span>
          </div>
        </div>
        <div className="max-h-[165px] overflow-auto bg-white">
          <table className="w-full text-left text-[12px]">
            <thead className="sticky top-0 z-10 border-b border-[#e2e8f0] bg-[#f8fafc] font-semibold text-[#475569]">
              <tr>
                <th className="whitespace-nowrap px-2.5 py-1.5">房间号</th>
                <th className="whitespace-nowrap px-2.5 py-1.5">主状态</th>
                <th className="whitespace-nowrap px-2.5 py-1.5">房型 / 面积</th>
                <th className="whitespace-nowrap px-2.5 py-1.5">租客姓名</th>
                <th className="whitespace-nowrap px-2.5 py-1.5">出房人员 / 管家</th>
                <th className="whitespace-nowrap px-2.5 py-1.5">挂牌定价</th>
                <th className="whitespace-nowrap px-2.5 py-1.5">收房底价</th>
                <th className="whitespace-nowrap px-2.5 py-1.5">空置期</th>
                <th className="whitespace-nowrap px-2.5 py-1.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f1f5f9]">
              {(bundle?.rooms ?? []).map((r) => {
                const badge = ROOM_LEASE_BADGES[r.leaseState];
                return (
                  <tr key={r.id} className="hover:bg-[#f8fbff]">
                    <td className="whitespace-nowrap px-2.5 py-1.5 font-semibold text-[#191b2e]">{r.roomNumber}</td>
                    <td className="whitespace-nowrap px-2.5 py-1.5">
                      <span className={badge.className}>{badge.label}</span>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 text-[#4f5368]">
                      {r.roomTypeName || '-'} / {r.insideAreaSqm ? `${r.insideAreaSqm}㎡` : '-'}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 text-[#191b2e]">
                      {r.activeTenantNameMasked ? `${r.activeTenantNameMasked} (${r.activeTenantPhoneMasked || ''})` : '—'}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 text-[#4f5368]">
                      {r.salesmanName || '-'}
                      {r.helperName ? ` / 助:${r.helperName}` : ''}
                      {r.roomButlerName ? ` · 管:${r.roomButlerName}` : ''}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 font-mono text-[#191b2e]">¥{r.pricingAmount}</td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 font-mono text-[#647189]">
                      {r.ownerFloorPrice !== null
                        ? `¥${r.ownerFloorPrice}`
                        : r._fieldPermissions?.viewHouseJoePrice === false
                          ? '无权查看'
                          : '—'}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 font-mono font-medium text-[#e11d48] tabular-nums">
                      {formatVacantDaysTableCell(r.leaseState, r.vacantDays)}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-1.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {r.leaseState === 'VACANT' && onOpenRoomAction && (
                          <button
                            type="button"
                            onClick={() => onOpenRoomAction(r.id, 'register_tenant')}
                            className="text-[11.5px] font-medium text-[#216c54] hover:underline"
                          >
                            登记
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onSelectRoomById(r.id)}
                          className="text-[11.5px] font-medium text-[#245ce5] hover:underline"
                        >
                          查看
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* PANE 3 (BOTTOM): 房东维度 14 个关联子页签 */}
      <div className="bg-white">
        <div className="flex flex-wrap items-center gap-1 border-b border-[#e2e8f0] bg-[#f8fafc] px-3 py-1.5">
          {CLASSIC_14_TABS.map((t) => {
            const count = getTabCount(t.key);
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setActiveTab(t.key)}
                className={`inline-flex items-center gap-1 border-b-2 px-2 py-1 text-[11.5px] font-medium transition ${
                  active
                    ? 'border-[#245ce5] bg-white text-[#245ce5]'
                    : 'border-transparent text-[#526077] hover:text-[#191b2e]'
                }`}
              >
                <span>{t.label}</span>
                {count > 0 && (
                  <span
                    className={`rounded-full px-1.5 text-[10px] tabular-nums ${
                      active ? 'bg-[#e4eeff] text-[#185bb1]' : 'bg-[#eef2f8] text-[#526077]'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="max-h-[210px] min-h-[140px] overflow-auto bg-white p-2.5 text-[12px]">
          {isLoading || !bundle ? (
            <div className="py-8 text-center text-[#8b8fa3]">正在同步房东 14 维业务联查数据...</div>
          ) : (
            <>
              {activeTab === 'landlordBills' && (
                <SimpleListTable
                  emptyText="暂无房东账单记录"
                  headers={['账单编号', '收付款人', '应付日', '应付金额', '待付余额', '状态', '账单摘要']}
                  rows={bundle.landlordBills.map((b) => [
                    b.billCode,
                    b.counterpartyName,
                    b.tradeDate,
                    `¥${b.receivableAmount}`,
                    `¥${b.debtAmount}`,
                    BILL_STATUS_BADGES[b.billStatus]?.label || b.billStatus,
                    b.summary,
                  ])}
                />
              )}
              {activeTab === 'otherPlans' && (
                <SimpleListTable
                  emptyText="暂无其他收支计划"
                  headers={['计划编号', '对方姓名', '预计日期', '计划金额', '未核销额', '状态', '科目摘要']}
                  rows={(bundle.otherPlans || []).map((b) => [
                    b.billCode,
                    b.counterpartyName,
                    b.tradeDate,
                    `¥${b.receivableAmount}`,
                    `¥${b.debtAmount}`,
                    BILL_STATUS_BADGES[b.billStatus]?.label || b.billStatus,
                    b.summary,
                  ])}
                />
              )}
              {activeTab === 'flows' && (
                <SimpleListTable
                  emptyText="暂无财务实收付流水"
                  headers={['流水号', '收付渠道', '交易金额', '财务复核', '交易时间']}
                  rows={bundle.flows.map((f) => [
                    f.serialNumber,
                    PAYMENT_METHOD_LABELS[f.paymentMethodCode] || f.paymentMethodCode,
                    `¥${f.tradeAmount}`,
                    FLOW_STAGE_BADGES[f.finalAuditStatus]?.label || f.finalAuditStatus,
                    f.transactionAt,
                  ])}
                />
              )}
              {activeTab === 'arrearsBills' && (
                <SimpleListTable
                  emptyText="当前套房无欠款记录"
                  headers={['账单编号', '欠款人', '应收日', '欠费金额', '逾期天数', '状态']}
                  rows={bundle.arrearsBills.map((b) => [
                    b.billCode,
                    b.counterpartyName,
                    b.tradeDate,
                    `¥${b.debtAmount}`,
                    `${b.overdueDays} 天`,
                    BILL_STATUS_BADGES[b.billStatus]?.label || b.billStatus,
                  ])}
                />
              )}
              {activeTab === 'renewalRecords' && (
                <SimpleListTable
                  emptyText="暂无续约合同记录"
                  headers={['合同编号', '房间', '承租人', '续约租期', '月租', '合同状态']}
                  rows={(bundle.renewalRecords || []).map((c) => [
                    c.contractNo,
                    c.roomNumber,
                    c.counterpartyName,
                    `${c.contractStart} ~ ${c.contractEnd}`,
                    `¥${c.rentPrice}`,
                    CONTRACT_STATUS_BADGES[c.contractStatus]?.label || c.contractStatus,
                  ])}
                />
              )}
              {activeTab === 'followUps' && (
                <SimpleListTable
                  emptyText="暂无房源跟进记录"
                  headers={['房间', '跟进类型', '跟进内容', '跟进人', '跟进时间']}
                  rows={bundle.followUps.map((f) => [
                    f.roomNumber,
                    ROOM_FOLLOW_TYPE_LABELS[f.followType] || f.followType,
                    f.content,
                    f.authorName,
                    f.createdAt,
                  ])}
                />
              )}
              {activeTab === 'memos' && (
                <SimpleListTable
                  emptyText="暂无备忘提醒"
                  headers={['房间', '提醒标题', '提醒时间', '优先级', '完成状态']}
                  rows={bundle.memos.map((m) => [
                    m.roomNumber,
                    m.title,
                    m.remindAt,
                    PRIORITY_LABELS[m.priority] || m.priority,
                    m.isCompleted ? '已完成' : '待提醒',
                  ])}
                />
              )}
              {activeTab === 'deliveryAssets' && (
                <SimpleListTable
                  emptyText="暂无物品增减 / 房屋交割记录"
                  headers={['房间', '物品名称', '数量', '单价估值', '成色状况', '核验状态']}
                  rows={bundle.deliveryAssets.map((d) => [
                    d.roomNumber,
                    d.itemName,
                    String(d.quantity),
                    d.unitValue === '-' ? '-' : `¥${d.unitValue}`,
                    d.condition,
                    d.isVerified ? '已核对' : '待确认',
                  ])}
                />
              )}
              {activeTab === 'repairs' && (
                <SimpleListTable
                  emptyText="暂无维修工单记录"
                  headers={['工单号', '房间', '故障描述', '状态', '收费金额']}
                  rows={bundle.repairs.map((w) => [
                    w.orderNo,
                    w.roomNumber,
                    w.description,
                    WORK_ORDER_STATUS_LABELS[w.orderStatus] || w.orderStatus,
                    formatMoneyCell(w.collectCost),
                  ])}
                />
              )}
              {activeTab === 'cleanings' && (
                <SimpleListTable
                  emptyText="暂无保洁工单记录"
                  headers={['工单号', '房间', '保洁需求', '状态', '收费金额']}
                  rows={bundle.cleanings.map((w) => [
                    w.orderNo,
                    w.roomNumber,
                    w.description,
                    WORK_ORDER_STATUS_LABELS[w.orderStatus] || w.orderStatus,
                    formatMoneyCell(w.collectCost),
                  ])}
                />
              )}
              {activeTab === 'renovationRecords' && (
                <SimpleListTable
                  emptyText="暂无装修工程记录"
                  headers={['单号', '房间', '装修说明', '状态', '费用金额']}
                  rows={(bundle.renovationRecords || []).map((w) => [
                    w.orderNo,
                    w.roomNumber,
                    w.description,
                    WORK_ORDER_STATUS_LABELS[w.orderStatus] || w.orderStatus,
                    formatMoneyCell(w.collectCost),
                  ])}
                />
              )}
              {activeTab === 'auditLogs' && (
                <SimpleListTable
                  emptyText="暂无修改记录"
                  headers={['操作类型', '变动金额', '操作时间']}
                  rows={bundle.auditLogs.map((l) => [
                    EXTENDED_AUDIT_ACTION_LABELS[l.actionCode] ||
                      ROOM_AUDIT_ACTION_LABELS[l.actionCode] ||
                      l.actionCode,
                    l.deltaAmount ? `¥${l.deltaAmount}` : '-',
                    l.createdAt,
                  ])}
                />
              )}
              {activeTab === 'landlordContracts' && (
                <SimpleListTable
                  emptyText="暂无房东电子合同"
                  headers={['合同编号', '业主姓名', '托管周期', '收房月租', '合同状态']}
                  rows={bundle.landlordContracts.map((c) => [
                    c.contractNo,
                    c.counterpartyName,
                    `${c.contractStart} ~ ${c.contractEnd}`,
                    `¥${c.rentPrice}`,
                    CONTRACT_STATUS_BADGES[c.contractStatus]?.label || c.contractStatus,
                  ])}
                />
              )}
              {activeTab === 'patrols' && (
                <SimpleListTable
                  emptyText="暂无巡房管理记录"
                  headers={['巡房单号', '房间地址', '巡房人', '计划日期', '评分', '巡检状态', '隐患汇总']}
                  rows={bundle.patrols.map((p) => [
                    p.taskNo,
                    p.roomAddress,
                    p.inspectorName,
                    p.scheduledDate,
                    `${p.score}分`,
                    PATROL_STATUS_LABELS[p.status] || p.status,
                    p.issueSummary || '正常',
                  ])}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function SimpleListTable({
  headers,
  rows,
  emptyText,
}: {
  headers: string[];
  rows: string[][];
  emptyText: string;
}) {
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-1 py-8 text-[12px] text-[#8b8fa3]">
        <FileText className="h-4 w-4 opacity-40" />
        <span>{emptyText}</span>
      </div>
    );
  }
  return (
    <table className="w-full text-left text-[12px]">
      <thead className="border-b border-[#e2e8f0] bg-[#f8fafc] text-[#475569]">
        <tr>
          {headers.map((h) => (
            <th key={h} className="whitespace-nowrap px-2.5 py-1.5">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-[#f1f5f9]">
        {rows.map((row, idx) => (
          <tr key={idx} className="hover:bg-[#f8fbff]">
            {row.map((cell, ci) => (
              <td key={ci} className="whitespace-nowrap px-2.5 py-1.5 text-[#191b2e]">
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

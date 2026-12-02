'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BellRing,
  CheckCircle2,
  ClipboardList,
  Cpu,
  Droplets,
  Flame,
  Home,
  KeyRound,
  Plus,
  Save,
  Settings2,
  Sparkles,
  Trash2,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { RoomMediaItem, RoomMediaSection } from '@/components/room-media-section';
import { IotRoomMeterLink } from '@/components/iot/iot-room-meter-link';
import { apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import {
  APPROVAL_STATUS_BADGES,
  BILL_STATUS_BADGES,
  CONTRACT_STATUS_BADGES,
  IOT_DEVICE_TYPE_LABELS,
  IOT_METER_EVENT_LABELS,
  ONLINE_STATE_LABELS,
  PAYMENT_METHOD_LABELS,
  RENT_TYPE_LABELS,
  ROOM_AUDIT_ACTION_LABELS,
  ROOM_FOLLOW_TYPE_LABELS,
  ROOM_LEASE_BADGES,
  ROOM_MEMO_PRIORITY_LABELS,
  WECHAT_CHECKOUT_STATUS_BADGES,
  WORK_ORDER_SOURCE_LABELS,
  WORK_ORDER_STATUS_BADGES,
} from '@/lib/labels';

export interface RoomModalSummary {
  id: string;
  housingId: string;
  storeId: string;
  storeName?: string;
  communityName?: string;
  doorNumber?: string;
  businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  houseCode: string;
  roomNumber: string;
  leaseState: 'VACANT' | 'RESERVED' | 'LEASED' | 'EXPIRED';
  isDirty: boolean;
  isConfiguring: boolean;
  isFrozen: boolean;
  treatCheckOut: boolean;
  treatSublease: boolean;
  treatBarter: boolean;
  pricingAmount: string;
  ownerFloorPrice: string | null;
  activeTenantNameMasked: string | null;
  activeTenantPhoneMasked: string | null;
  vacantDays: number | null;
  wegArrearsDays?: number;
  availableActions: string[];
  _fieldPermissions: Record<string, boolean>;
  version: number;
}

interface ProfileBillItem {
  id: string;
  billCode: string;
  sourceType: string;
  tradeDirection: string;
  counterpartyType: string;
  counterpartyName: string;
  billTerm: string;
  tradeDate: string;
  receivableAmount: string;
  realAmount: string;
  debtAmount: string;
  billStatus: string;
  isOverdue: boolean;
  overdueDays: number;
  itemSummary: string;
}

interface ProfileContractItem {
  id: string;
  contractNo: string;
  rentType: string;
  contractType: string;
  contractNature: string;
  signStatus: string;
  contractStatus: string;
  counterpartyName: string;
  counterpartyPhoneMasked: string | null;
  contractStart: string;
  contractEnd: string;
  rentPrice: string;
  depositMoney: string;
  checkoutAt: string | null;
  checkoutTypeCode: string | null;
  isRenewed: boolean;
}

interface ProfileEventItem {
  id: string;
  kind: string;
  contractNo: string;
  tenantName: string;
  eventDate: string;
  status: string;
  remark: string;
}

interface RoomProfileData {
  room: RoomModalSummary & {
    communityId: string;
    address: string | null;
    building: string | null;
    unitName: string | null;
    huxing: string | null;
    insideAreaSqm: string | null;
    orientation: string | null;
    floorNumber: number | null;
    roomTypeName: string | null;
    hasPrivateBath: boolean;
    hasBalcony: boolean;
    hasAirConditioner: boolean;
    houseTags: string[];
    lowPriceAmount: string | null;
    salesmanName: string | null;
    butlerName: string | null;
  };
  landlordInfo: {
    housingId: string;
    houseCode: string;
    communityName: string;
    doorNumber: string;
    huxing: string | null;
    totalAreaSqm: string | null;
    ownerFloorPrice: string | null;
    landlordContract: {
      id: string;
      contractNo: string;
      counterpartyName: string;
      counterpartyPhoneMasked: string | null;
      contractStart: string;
      contractEnd: string;
      rentPrice: string;
      depositMoney: string;
      contractStatus: string;
    } | null;
  };
  media: {
    photos: RoomMediaItem[];
    videos: RoomMediaItem[];
    docs: RoomMediaItem[];
  };
  smartDevices: Array<{
    id: string;
    deviceType: string;
    deviceSerialNo: string;
    deviceName: string | null;
    brandName: string;
    onlineState: string;
    relayState: string | null;
    batteryPct: number | null;
    payModel: string | null;
    unitPrice: string | null;
    surplusQuantity: string | null;
    abnormalCode: string | null;
  }>;
  hardwareFlags: {
    hasLock: boolean;
    hasElectricity: boolean;
    hasColdWater: boolean;
    hasHotWater: boolean;
    hasActiveDeposit: boolean;
  };
  tenantBills: ProfileBillItem[];
  otherPlans: ProfileBillItem[];
  financeFlows: Array<{
    id: string;
    serialNumber: string;
    tradeDirection: string;
    paymentMethodCode: string;
    natureCode: string;
    tradeAmount: string;
    auditStatus: string;
    finalAuditStatus: string;
    isReversed: boolean;
    transactionAt: string;
    billCodes: string[];
    counterpartyName: string;
  }>;
  arrearsBills: ProfileBillItem[];
  depositBills: ProfileBillItem[];
  contracts: ProfileContractItem[];
  checkoutExchangeRecords: ProfileEventItem[];
  subleaseRecords: ProfileEventItem[];
  renewalRecords: ProfileContractItem[];
  followUps: Array<{
    id: string;
    followType: string;
    content: string;
    authorName: string;
    createdAt: string;
  }>;
  memos: Array<{
    id: string;
    title: string;
    content: string | null;
    remindAt: string;
    priority: string;
    isCompleted: boolean;
    completedAt: string | null;
    creatorName: string;
    createdAt: string;
  }>;
  repairOrders: Array<{
    id: string;
    orderNo: string;
    source: string;
    description: string;
    orderStatus: string;
    collectCost: string;
    partsCost: string;
    assigneeName: string | null;
    createdAt: string;
  }>;
  cleaningOrders: Array<{
    id: string;
    orderNo: string;
    kind: string;
    source: string;
    description: string;
    orderStatus: string;
    collectCost: string;
    assigneeName: string | null;
    createdAt: string;
  }>;
  coupons: Array<{
    id: string;
    approvalNo: string;
    auditStatus: string;
    couponName: string;
    couponType: string;
    amount: string;
    reason: string;
    createdAt: string;
  }>;
  auditLogs: Array<{
    id: string;
    actionCode: string;
    beforeState: Record<string, unknown> | null;
    afterState: Record<string, unknown> | null;
    deltaAmount: string | null;
    createdAt: string;
  }>;
  viewings: Array<{
    id: string;
    visitorName: string;
    visitorPhoneMasked: string;
    lookingTime: string;
    timeSlot: string | null;
    allowDirectEnter: boolean;
    channelSource: string | null;
    resultCode: string | null;
    resultRemark: string | null;
  }>;
  meterRecords: Array<{
    id: string;
    deviceId: string;
    deviceSerialNo: string;
    deviceName: string | null;
    deviceType: string;
    eventType: string;
    quantityDelta: string | null;
    readingAfter: string | null;
    amountYuan: string | null;
    operatorName: string | null;
    remark: string | null;
    createdAt: string;
  }>;
  deliveryAssets: Array<{
    id: string;
    itemCode: string;
    itemName: string;
    quantity: number;
    unitValue: string | null;
    condition: string;
    isVerified: boolean;
    remark: string | null;
  }>;
}

export type DetailTabKey =
  | 'info'
  | 'tenant_bills'
  | 'other_plans'
  | 'finance_flows'
  | 'arrears'
  | 'checkout_exchange'
  | 'sublease'
  | 'renewal'
  | 'follow_ups'
  | 'deposits'
  | 'memos'
  | 'repairs'
  | 'cleanings'
  | 'coupons'
  | 'audit_logs'
  | 'contracts'
  | 'viewings'
  | 'meters';

const ALL_DETAIL_TABS: Array<{ key: DetailTabKey; label: string }> = [
  { key: 'info', label: '房间信息' },
  { key: 'tenant_bills', label: '租客账单' },
  { key: 'other_plans', label: '其他收支计划' },
  { key: 'finance_flows', label: '财务记录' },
  { key: 'arrears', label: '欠款记录' },
  { key: 'checkout_exchange', label: '退/换房记录' },
  { key: 'sublease', label: '转租记录' },
  { key: 'renewal', label: '续约记录' },
  { key: 'follow_ups', label: '跟进记录' },
  { key: 'deposits', label: '定金记录' },
  { key: 'memos', label: '备忘提醒' },
  { key: 'repairs', label: '维修记录' },
  { key: 'cleanings', label: '保洁记录' },
  { key: 'coupons', label: '代金券' },
  { key: 'audit_logs', label: '修改记录' },
  { key: 'contracts', label: '电子合同' },
  { key: 'viewings', label: '带看记录' },
  { key: 'meters', label: '水电记录' },
];

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function defaultMemoRemindLocal(): string {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T10:00`;
}

function EmptyTabNotice({ text }: { text: string }) {
  return (
    <div className="rounded-[14px] border border-dashed border-[#dce4ec] bg-[#fafcff] py-10 text-center text-[13px] text-[#8b8fa3]">
      {text}
    </div>
  );
}

const ROOM_BILL_SOURCE_LABELS: Record<string, string> = {
  CONTRACT_CYCLE: '合同周期',
  DEPOSIT_EARNEST: '定金',
  CHECKOUT_SETTLEMENT: '退房结算',
  WORK_ORDER: '工单维修',
  UTILITY_METER: '水电抄表',
  MANUAL_ENTRY: '手工记账',
  OTHER_INCOME_EXPEND: '其他收支',
};

function BillRecordsTable({
  items,
  emptyText,
}: {
  items: ProfileBillItem[];
  emptyText: string;
}) {
  if (items.length === 0) return <EmptyTabNotice text={emptyText} />;
  return (
    <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
      <table className="mw-qft-table">
        <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
          <tr>
            <th className="px-3 py-2.5 font-medium">账单编号</th>
            <th className="px-3 py-2.5 font-medium">费用摘要</th>
            <th className="px-3 py-2.5 font-medium">对象</th>
            <th className="px-3 py-2.5 font-medium">账期/到期日</th>
            <th className="px-3 py-2.5 text-right font-medium">应收(元)</th>
            <th className="px-3 py-2.5 text-right font-medium">实收(元)</th>
            <th className="px-3 py-2.5 text-right font-medium">待结清(元)</th>
            <th className="px-3 py-2.5 font-medium">状态</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#edf1f7]">
          {items.map((b) => {
            const st = BILL_STATUS_BADGES[b.billStatus];
            const summaryText =
              b.itemSummary || ROOM_BILL_SOURCE_LABELS[b.sourceType] || b.sourceType;
            return (
              <tr key={b.id} className="hover:bg-[#fafcff]">
                <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11.5px] text-[#191b2e]">{b.billCode}</td>
                <td className="px-3 py-2.5 text-[#191b2e]">{summaryText}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">{b.counterpartyName}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                  <div>{b.tradeDate}</div>
                  {b.billTerm && <div className="text-[11px] text-[#8b8fa3]">{b.billTerm}</div>}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium">¥{b.receivableAmount}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right text-[#216c54]">¥{b.realAmount}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold text-[#a43e42]">
                  {b.debtAmount === '***' ? '¥***' : Number(b.debtAmount) > 0 ? `¥${b.debtAmount}` : '¥0.00'}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5">
                  <span className={st?.className || ''}>{st?.label || b.billStatus}</span>
                  {b.isOverdue && b.overdueDays > 0 && (
                    <span className="ml-1 text-[11px] text-[#a43e42]">逾期{b.overdueDays}天</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ContractRecordsTable({
  items,
  emptyText,
}: {
  items: ProfileContractItem[];
  emptyText: string;
}) {
  if (items.length === 0) return <EmptyTabNotice text={emptyText} />;
  return (
    <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
      <table className="mw-qft-table">
        <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
          <tr>
            <th className="px-3 py-2.5 font-medium">合同编号</th>
            <th className="px-3 py-2.5 font-medium">合同类型</th>
            <th className="px-3 py-2.5 font-medium">签约对象</th>
            <th className="px-3 py-2.5 font-medium">租期</th>
            <th className="px-3 py-2.5 text-right font-medium">月租/押金</th>
            <th className="px-3 py-2.5 font-medium">状态</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#edf1f7]">
          {items.map((c) => {
            const st = CONTRACT_STATUS_BADGES[c.contractStatus];
            return (
              <tr key={c.id} className="hover:bg-[#fafcff]">
                <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11.5px] font-medium text-[#191b2e]">
                  {c.contractNo}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                  {RENT_TYPE_LABELS[c.rentType] || c.contractNature}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5">
                  <span className="font-medium text-[#191b2e]">{c.counterpartyName}</span>
                  {c.counterpartyPhoneMasked && (
                    <span className="ml-1.5 text-[11px] text-[#8b8fa3]">{c.counterpartyPhoneMasked}</span>
                  )}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                  {c.contractStart} ~ {c.contractEnd}
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-right">
                  <div>¥{c.rentPrice}/月</div>
                  <div className="text-[11px] text-[#8b8fa3]">押 ¥{c.depositMoney}</div>
                </td>
                <td className="whitespace-nowrap px-3 py-2.5">
                  <span className={st?.className || ''}>{st?.label || c.contractStatus}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ChangeEventsTable({
  items,
  emptyText,
}: {
  items: ProfileEventItem[];
  emptyText: string;
}) {
  if (items.length === 0) return <EmptyTabNotice text={emptyText} />;
  return (
    <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
      <table className="mw-qft-table">
        <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
          <tr>
            <th className="px-3 py-2.5 font-medium">业务类型</th>
            <th className="px-3 py-2.5 font-medium">关联合同号</th>
            <th className="px-3 py-2.5 font-medium">租客</th>
            <th className="px-3 py-2.5 font-medium">发生/预计日期</th>
            <th className="px-3 py-2.5 font-medium">状态</th>
            <th className="px-3 py-2.5 font-medium">说明</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#edf1f7]">
          {items.map((r) => (
            <tr key={r.id} className="hover:bg-[#fafcff]">
              <td className="whitespace-nowrap px-3 py-2.5 font-medium text-[#191b2e]">{r.kind}</td>
              <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11.5px] text-[#526077]">{r.contractNo}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-[#191b2e]">{r.tenantName}</td>
              <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">{r.eventDate}</td>
              <td className="whitespace-nowrap px-3 py-2.5">
                <span className="rounded-full bg-[#eef4ff] px-2 py-0.5 text-[11px] font-medium text-[#185bb1]">
                  {WECHAT_CHECKOUT_STATUS_BADGES[r.status]?.label || CONTRACT_STATUS_BADGES[r.status]?.label || r.status}
                </span>
              </td>
              <td className="px-3 py-2.5 text-[#526077]">{r.remark}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface RoomDetailModalProps {
  room: RoomModalSummary;
  companyId: string;
  initialTab?: DetailTabKey;
  canWrite: boolean;
  canStateChange: boolean;
  onClose: () => void;
  onOpenLandlordDetail?: (housingId: string) => void;
  onRunRoomAction: (action: string) => void;
  onToggleFlag: (field: 'isDirty' | 'isConfiguring' | 'isFrozen') => Promise<void>;
  onOpenDelivery: () => void;
  onRequestDeleteRoom: () => void;
  onRemoteDeviceCmd: (deviceId: string, commandType: 'UNLOCK' | 'POWER_OFF' | 'POWER_ON') => Promise<void>;
  onProfileChanged: () => Promise<void>;
}

/**
 * Centered QFT-parity 360-degree room dossier modal featuring media gallery,
 * QR mobile photo sync, 18 configurable tabs, sticky right status rail,
 * editable room attributes, follow-up log & memo CRUD.
 */
export function RoomDetailModal({
  room,
  companyId,
  initialTab,
  canWrite,
  canStateChange,
  onClose,
  onOpenLandlordDetail,
  onRunRoomAction,
  onToggleFlag,
  onOpenDelivery,
  onRequestDeleteRoom,
  onRemoteDeviceCmd,
  onProfileChanged,
}: RoomDetailModalProps) {
  const queryClient = useQueryClient();
  const leftScrollRef = useRef<HTMLDivElement | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTabKey>(initialTab || 'info');
  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editingView, setEditingView] = useState<{ id: string; version: number }>();
  const [pendingHiddenTabs, setPendingHiddenTabs] = useState<string[]>([]);
  const [savingSettings, setSavingSettings] = useState(false);

  // Room info & pricing edit form
  const [infoForm, setInfoForm] = useState({
    pricingAmount: room.pricingAmount,
    lowPriceAmount: '',
    insideAreaSqm: '',
    orientation: '',
    floorNumber: '',
    roomTypeName: '',
    hasPrivateBath: false,
    hasBalcony: false,
    hasAirConditioner: true,
    houseTagsText: '',
  });
  const [savingInfo, setSavingInfo] = useState(false);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);

  // Follow-up & memo CRUD states
  const [followForm, setFollowForm] = useState({ followType: 'GENERAL', content: '' });
  const [savingFollow, setSavingFollow] = useState(false);
  const [followError, setFollowError] = useState<string | null>(null);
  const [deleteFollowTarget, setDeleteFollowTarget] = useState<{ id: string; preview: string } | null>(null);

  const [memoForm, setMemoForm] = useState({
    title: '',
    content: '',
    remindAt: defaultMemoRemindLocal(),
    priority: 'NORMAL',
  });
  const [savingMemo, setSavingMemo] = useState(false);
  const [memoError, setMemoError] = useState<string | null>(null);
  const [deleteMemoTarget, setDeleteMemoTarget] = useState<{ id: string; title: string } | null>(null);
  const [deletingSubRecord, setDeletingSubRecord] = useState(false);

  const {
    data: profileData,
    isLoading: loadingProfile,
    error: profileQueryError,
    refetch: refetchProfile,
  } = useQuery({
    queryKey: ['room-profile', room.id],
    enabled: Boolean(room.id),
    queryFn: async () => (await apiRequest<RoomProfileData>(`/api/v1/rooms/${room.id}/profile`)).data,
  });

  const { data: savedTabViews } = useQuery({
    queryKey: ['views', companyId, 'ROOM_DETAIL_TABS'],
    enabled: Boolean(companyId),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{ id: string; version: number; isDefault: boolean; filterConfig?: { hiddenTabs?: string[] } }>
        >('/api/v1/views/ROOM_DETAIL_TABS')
      ).data,
  });

  const hiddenTabs = useMemo(() => {
    const def = savedTabViews?.find((v) => v.isDefault) || savedTabViews?.[0];
    const arr = def?.filterConfig?.hiddenTabs;
    return Array.isArray(arr) ? arr.filter((k) => k !== 'info') : [];
  }, [savedTabViews]);

  const visibleTabs = useMemo(
    () => ALL_DETAIL_TABS.filter((t) => t.key === 'info' || !hiddenTabs.includes(t.key)),
    [hiddenTabs],
  );

  // If the current active tab gets hidden via 功能设置, return cleanly to info
  useEffect(() => {
    if (activeTab !== 'info' && hiddenTabs.includes(activeTab)) {
      setActiveTab('info');
    }
  }, [activeTab, hiddenTabs]);

  // Esc key closes settings popover or main modal (unless child dialogs handle Esc)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (deleteFollowTarget || deleteMemoTarget) return;
      if (settingsOpen) {
        setSettingsOpen(false);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteFollowTarget, deleteMemoTarget, onClose, settingsOpen]);

  // Keep room edit form synchronized with fetched profile
  useEffect(() => {
    if (!profileData) return;
    const pr = profileData.room;
    setInfoForm({
      pricingAmount: pr.pricingAmount,
      lowPriceAmount: pr.lowPriceAmount || '',
      insideAreaSqm: pr.insideAreaSqm || '',
      orientation: pr.orientation || '',
      floorNumber: pr.floorNumber !== null && pr.floorNumber !== undefined ? String(pr.floorNumber) : '',
      roomTypeName: pr.roomTypeName || '',
      hasPrivateBath: Boolean(pr.hasPrivateBath),
      hasBalcony: Boolean(pr.hasBalcony),
      hasAirConditioner: Boolean(pr.hasAirConditioner),
      houseTagsText: Array.isArray(pr.houseTags) ? pr.houseTags.join(', ') : '',
    });
  }, [profileData]);

  const refreshProfileAndParent = async () => {
    await refetchProfile();
    await onProfileChanged();
  };

  const tabCounts = useMemo<Partial<Record<DetailTabKey, number>>>(() => {
    if (!profileData) return {};
    return {
      tenant_bills: profileData.tenantBills.length,
      other_plans: profileData.otherPlans.length,
      finance_flows: profileData.financeFlows.length,
      arrears: profileData.arrearsBills.length,
      checkout_exchange: profileData.checkoutExchangeRecords.length,
      sublease: profileData.subleaseRecords.length,
      renewal: profileData.renewalRecords.length,
      follow_ups: profileData.followUps.length,
      deposits: profileData.depositBills.length,
      memos: profileData.memos.filter((m) => !m.isCompleted).length,
      repairs: profileData.repairOrders.length,
      cleanings: profileData.cleaningOrders.length,
      coupons: profileData.coupons.length,
      audit_logs: profileData.auditLogs.length,
      contracts: profileData.contracts.length,
      viewings: profileData.viewings.length,
      meters: profileData.meterRecords.length,
    };
  }, [profileData]);

  const jumpToInfoSection = (elementId: string) => {
    setActiveTab('info');
    requestAnimationFrame(() => {
      setTimeout(() => {
        const el = document.getElementById(elementId);
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 45);
    });
  };

  const openSettings = () => {
    setEditingView(savedTabViews?.find((v) => v.isDefault) || savedTabViews?.[0]);
    setPendingHiddenTabs([...hiddenTabs]);
    setSettingsOpen(true);
  };

  const handleSaveTabSettings = async () => {
    setSavingSettings(true);
    try {
      const cleaned = pendingHiddenTabs.filter((k) => k !== 'info');
      const payload = {
        scope: 'PERSONAL' as const,
        viewName: '房源详情页签配置',
        isDefault: true,
        rowHeight: 'DEFAULT' as const,
        filterConfig: { hiddenTabs: cleaned },
        columnConfig: [],
      };
      if (editingView) {
        await apiRequest(`/api/v1/views/ROOM_DETAIL_TABS/${editingView.id}`, {
          method: 'PUT',
          body: { ...payload, expectedVersion: editingView.version },
        });
      } else {
        await apiRequest('/api/v1/views/ROOM_DETAIL_TABS', {
          method: 'POST',
          body: payload,
        });
      }
      await queryClient.invalidateQueries({ queryKey: ['views', companyId, 'ROOM_DETAIL_TABS'] });
      setSettingsOpen(false);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveRoomInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileData || !canWrite) return;
    setInfoError(null);
    setInfoNotice(null);
    setSavingInfo(true);
    try {
      const parsedFloor =
        infoForm.floorNumber.trim() === '' ? null : Number.parseInt(infoForm.floorNumber.trim(), 10);
      if (infoForm.floorNumber.trim() !== '' && Number.isNaN(parsedFloor)) {
        throw new Error('楼层需输入整数');
      }
      const tags = infoForm.houseTagsText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 20);

      await apiRequest(`/api/v1/rooms/${room.id}`, {
        method: 'PATCH',
        body: {
          pricingAmount: normalizeMoneyInput(infoForm.pricingAmount, profileData.room.pricingAmount),
          lowPriceAmount: infoForm.lowPriceAmount.trim()
            ? normalizeMoneyInput(infoForm.lowPriceAmount, '0.00')
            : null,
          insideAreaSqm: infoForm.insideAreaSqm.trim()
            ? normalizeMoneyInput(infoForm.insideAreaSqm, '0.00')
            : null,
          orientation: infoForm.orientation.trim() || null,
          floorNumber: parsedFloor,
          roomTypeName: infoForm.roomTypeName.trim() || null,
          hasPrivateBath: infoForm.hasPrivateBath,
          hasBalcony: infoForm.hasBalcony,
          hasAirConditioner: infoForm.hasAirConditioner,
          houseTags: tags,
          version: profileData.room.version,
        },
      });
      setInfoNotice('房间信息与定价已保存');
      await refreshProfileAndParent();
    } catch (err) {
      setInfoError((err as Error).message || '保存失败');
    } finally {
      setSavingInfo(false);
    }
  };

  const handleCreateFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || !followForm.content.trim()) return;
    setFollowError(null);
    setSavingFollow(true);
    try {
      await apiRequest(`/api/v1/rooms/${room.id}/follow-ups`, {
        method: 'POST',
        body: {
          followType: followForm.followType,
          content: followForm.content.trim(),
        },
      });
      setFollowForm({ followType: followForm.followType, content: '' });
      await refetchProfile();
    } catch (err) {
      setFollowError((err as Error).message || '新增跟进记录失败');
    } finally {
      setSavingFollow(false);
    }
  };

  const handleCreateMemo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || !memoForm.title.trim()) return;
    setMemoError(null);
    setSavingMemo(true);
    try {
      const remindDate = new Date(memoForm.remindAt);
      if (Number.isNaN(remindDate.getTime())) {
        throw new Error('请选择有效的提醒时间');
      }
      await apiRequest(`/api/v1/rooms/${room.id}/memos`, {
        method: 'POST',
        body: {
          title: memoForm.title.trim(),
          content: memoForm.content.trim() || null,
          remindAt: remindDate.toISOString(),
          priority: memoForm.priority,
        },
      });
      setMemoForm({
        title: '',
        content: '',
        remindAt: defaultMemoRemindLocal(),
        priority: 'NORMAL',
      });
      await refetchProfile();
    } catch (err) {
      setMemoError((err as Error).message || '新增备忘提醒失败');
    } finally {
      setSavingMemo(false);
    }
  };

  const handleToggleMemoComplete = async (memoId: string, isCompleted: boolean) => {
    if (!canWrite) return;
    setMemoError(null);
    try {
      await apiRequest(`/api/v1/rooms/${room.id}/memos/${memoId}`, {
        method: 'PATCH',
        body: { isCompleted },
      });
      await refetchProfile();
    } catch (err) {
      setMemoError((err as Error).message || '更新备忘状态失败');
    }
  };

  const r = profileData?.room ?? room;
  const leaseBadge = ROOM_LEASE_BADGES[r.leaseState];
  const buildingRaw = profileData?.room.building?.trim() || '';
  const buildingLabel = buildingRaw ? (buildingRaw.endsWith('栋') ? buildingRaw : `${buildingRaw}栋`) : '';
  const fullTitle = `${r.communityName || ''}${buildingLabel}${r.doorNumber || r.houseCode}${r.roomNumber ? `-${r.roomNumber}` : ''}`;

  const pricingAmountNum = Number(r.pricingAmount || 0);
  const lowPriceVal = profileData?.room.lowPriceAmount ?? null;
  const hw = profileData?.hardwareFlags;

  return (
    <div
      className="fixed inset-0 z-[45] flex items-center justify-center bg-[#191b2e]/45 p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="房源360度详情"
        onClick={(e) => e.stopPropagation()}
        className="flex h-[88vh] w-[96vw] max-w-[1220px] flex-col overflow-hidden rounded-[20px] border border-[#dce4ec] bg-white shadow-2xl"
      >
        {/* Top Modal Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#edf1f7] bg-white px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="truncate text-[17px] font-bold text-[#191b2e]">{fullTitle || r.houseCode}</h2>
            <span className="rounded-md bg-[#f2f5fb] px-2 py-0.5 font-mono text-[11px] text-[#526077]">
              {r.houseCode}
            </span>
            <span className={leaseBadge?.className || ''}>{leaseBadge?.label || r.leaseState}</span>
            {r.isDirty && (
              <span className="rounded-full bg-[#fff3d6] px-2 py-0.5 text-[11px] font-medium text-[#9a5b10]">
                脏房
              </span>
            )}
            {r.isConfiguring && (
              <span className="rounded-full bg-[#e4eeff] px-2 py-0.5 text-[11px] font-medium text-[#185bb1]">
                配置中
              </span>
            )}
            {r.isFrozen && (
              <span className="rounded-full bg-[#fff1f0] px-2 py-0.5 text-[11px] font-medium text-[#a43e42]">
                已锁房
              </span>
            )}
            <div className="inline-flex items-center gap-1 rounded-[7px] border border-[#e5eaf2] bg-[#fafbfd] px-2 py-0.5 text-[11px]">
              <span className="text-[#647189]">租客意向:</span>
              <span className={r.treatCheckOut ? 'rounded bg-[#fef7ec] px-1.5 font-semibold text-[#9a5b10]' : 'text-[#8b8fa3]'}>待退</span>
              <span className={r.treatSublease ? 'rounded bg-[#eef4ff] px-1.5 font-semibold text-[#245ce5]' : 'text-[#8b8fa3]'}>待转</span>
              <span className={r.treatBarter ? 'rounded bg-[#f0f7f4] px-1.5 font-semibold text-[#216c54]' : 'text-[#8b8fa3]'}>待换</span>
              <span className={(profileData?.renewalRecords.length ?? 0) > 0 ? 'rounded bg-[#eef4ff] px-1.5 font-semibold text-[#185bb1]' : 'text-[#8b8fa3]'}>待续</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {r.availableActions.includes('register_tenant') && (
              <button
                type="button"
                onClick={() => onRunRoomAction('register_tenant')}
                className="mw-btn-primary px-3 py-1.5 text-[12px]"
              >
                登记租客
              </button>
            )}
            {r.availableActions.includes('checkout') && (
              <button
                type="button"
                onClick={() => onRunRoomAction('checkout')}
                className="mw-btn-secondary px-3 py-1.5 text-[12px]"
              >
                办理退房
              </button>
            )}
            <button
              type="button"
              onClick={() => onRunRoomAction('quick_bill')}
              className="mw-btn-secondary px-3 py-1.5 text-[12px]"
            >
              快速记账
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭房源详情弹窗"
              className="ml-1 rounded-[10px] p-1.5 text-[#647189] hover:bg-[#f2f5fb] hover:text-[#191b2e]"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </header>

        {/* QFT 18-Tab Compact Strip + 功能设置 */}
        <div className="relative border-b border-[#edf1f7] bg-[#f8fafd] px-5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {visibleTabs.map((tab) => {
              const isActive = activeTab === tab.key;
              const cnt = tabCounts[tab.key];
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.key);
                    leftScrollRef.current?.scrollTo({ top: 0 });
                  }}
                  className={`inline-flex items-center gap-1 rounded-[7px] border px-2.5 py-1 text-[12px] font-medium transition ${
                    isActive
                      ? 'border-[#245ce5] bg-[#245ce5] text-white shadow-sm'
                      : 'border-[#dce4ec] bg-white text-[#4f5368] hover:border-[#b7cae8] hover:text-[#191b2e]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {cnt !== undefined && cnt > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-[1px] text-[10px] font-semibold ${
                        isActive ? 'bg-white/25 text-white' : 'bg-[#eef4ff] text-[#245ce5]'
                      }`}
                    >
                      {cnt}
                    </span>
                  )}
                </button>
              );
            })}

            <button
              type="button"
              onClick={openSettings}
              className="inline-flex items-center gap-1 rounded-[7px] border border-[#dce4ec] bg-white px-2.5 py-1 text-[12px] font-medium text-[#245ce5] hover:border-[#245ce5] hover:bg-[#eef4ff]"
            >
              <Settings2 className="h-3.5 w-3.5" />
              功能设置
            </button>
          </div>

          {settingsOpen && (
            <div className="absolute right-5 top-full z-30 mt-1.5 w-[360px] max-w-[90vw] rounded-[14px] border border-[#dce4ec] bg-white p-4 shadow-xl">
              <div className="mb-2.5 flex items-center justify-between">
                <div className="text-[13px] font-semibold text-[#191b2e]">房源详情页签显示设置</div>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(false)}
                  className="text-[#8b8fa3] hover:text-[#191b2e]"
                  aria-label="关闭页签设置"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mb-3 text-[11.5px] text-[#647189]">勾选需要展示的功能页签，设置将同步保存至个人视图偏好：</p>
              <div className="grid grid-cols-2 gap-2">
                {ALL_DETAIL_TABS.map((t) => {
                  const locked = t.key === 'info';
                  const checked = locked || !pendingHiddenTabs.includes(t.key);
                  return (
                    <label
                      key={t.key}
                      className={`flex items-center gap-2 rounded-[8px] border px-2.5 py-1.5 text-[12px] ${
                        locked
                          ? 'border-[#edf1f7] bg-[#f7f9fc] text-[#8b8fa3]'
                          : 'cursor-pointer border-[#e5ebf3] bg-white text-[#191b2e] hover:bg-[#fafcff]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={locked}
                        checked={checked}
                        onChange={(e) => {
                          if (locked) return;
                          setPendingHiddenTabs((prev) =>
                            e.target.checked ? prev.filter((k) => k !== t.key) : [...prev, t.key],
                          );
                        }}
                        className="rounded border-[#c8d4e6] text-[#245ce5]"
                      />
                      <span>{t.label}</span>
                      {locked && <span className="ml-auto text-[10px]">必显</span>}
                    </label>
                  );
                })}
              </div>
              <div className="mt-4 flex items-center justify-between gap-2 border-t border-[#edf1f7] pt-3">
                <button
                  type="button"
                  onClick={() => setPendingHiddenTabs([])}
                  className="text-[12px] text-[#245ce5] hover:underline"
                >
                  全选恢复默认
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(false)}
                    className="mw-btn-secondary px-3 py-1 text-[12px]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={savingSettings}
                    onClick={() => void handleSaveTabSettings()}
                    className="mw-btn-primary px-3 py-1 text-[12px] disabled:opacity-50"
                  >
                    {savingSettings ? '保存中...' : '保存配置'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Main 2-Column Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left Scrollable Content */}
          <div ref={leftScrollRef} className="flex-1 overflow-y-auto bg-[#f7f9fc] p-5">
            {loadingProfile ? (
              <div className="flex h-64 items-center justify-center text-[13px] text-[#647189]">
                正在加载房源 360° 全息档案...
              </div>
            ) : profileQueryError ? (
              <div className="rounded-[14px] border border-[#f3c9cb] bg-[#fff6f5] p-4 text-[13px] text-[#a43e42]">
                加载房源详情失败：{(profileQueryError as Error).message}
              </div>
            ) : !profileData ? null : (
              <>
                {activeTab === 'info' && (
                  <div className="space-y-6">
                    <RoomMediaSection
                      roomId={room.id}
                      photos={profileData.media.photos}
                      videos={profileData.media.videos}
                      docs={profileData.media.docs}
                      canWrite={canWrite}
                      onChanged={refreshProfileAndParent}
                    />

                    {/* 房间基础信息、定价与运营状态 */}
                    <section
                      id="section-room-pricing"
                      className="rounded-[16px] border border-[#e5ebf3] bg-white p-4 shadow-sm"
                    >
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
                          <Home className="h-4 w-4 text-[#245ce5]" />
                          房间基础信息、定价与运营状态
                        </h3>
                        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#647189]">
                          <span>门店：{profileData.room.storeName || '-'}</span>
                          <span>· 业务员：{profileData.room.salesmanName || '未分配'}</span>
                          <span>· 管家：{profileData.room.butlerName || '未分配'}</span>
                        </div>
                      </div>

                      {infoError && (
                        <div className="mb-3 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                          {infoError}
                        </div>
                      )}
                      {infoNotice && (
                        <div className="mb-3 rounded-[10px] border border-[#bfe3cf] bg-[#f2fbf6] px-3 py-2 text-[12px] text-[#176b43]">
                          {infoNotice}
                        </div>
                      )}

                      <form onSubmit={(e) => void handleSaveRoomInfo(e)} className="space-y-4">
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                          <div>
                            <label className="mb-1 block text-[11.5px] text-[#526077]">对外定价(元/月)</label>
                            <input
                              type="text"
                              disabled={!canWrite}
                              value={infoForm.pricingAmount}
                              onChange={(e) => setInfoForm((p) => ({ ...p, pricingAmount: e.target.value }))}
                              className="w-full rounded-[9px] border border-[#dce4ec] px-2.5 py-1.5 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none disabled:bg-[#f7f9fc]"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11.5px] text-[#526077]">销售底价(元/月)</label>
                            <input
                              type="text"
                              disabled={!canWrite}
                              placeholder="未设置"
                              value={infoForm.lowPriceAmount}
                              onChange={(e) => setInfoForm((p) => ({ ...p, lowPriceAmount: e.target.value }))}
                              className="w-full rounded-[9px] border border-[#dce4ec] px-2.5 py-1.5 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none disabled:bg-[#f7f9fc]"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11.5px] text-[#526077]">套内面积(m²)</label>
                            <input
                              type="text"
                              disabled={!canWrite}
                              placeholder="如 24.50"
                              value={infoForm.insideAreaSqm}
                              onChange={(e) => setInfoForm((p) => ({ ...p, insideAreaSqm: e.target.value }))}
                              className="w-full rounded-[9px] border border-[#dce4ec] px-2.5 py-1.5 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none disabled:bg-[#f7f9fc]"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11.5px] text-[#526077]">朝向</label>
                            <input
                              type="text"
                              disabled={!canWrite}
                              placeholder="如 南 / 东西"
                              value={infoForm.orientation}
                              onChange={(e) => setInfoForm((p) => ({ ...p, orientation: e.target.value }))}
                              className="w-full rounded-[9px] border border-[#dce4ec] px-2.5 py-1.5 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none disabled:bg-[#f7f9fc]"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11.5px] text-[#526077]">楼层</label>
                            <input
                              type="text"
                              disabled={!canWrite}
                              placeholder="如 12"
                              value={infoForm.floorNumber}
                              onChange={(e) => setInfoForm((p) => ({ ...p, floorNumber: e.target.value }))}
                              className="w-full rounded-[9px] border border-[#dce4ec] px-2.5 py-1.5 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none disabled:bg-[#f7f9fc]"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11.5px] text-[#526077]">房型名称</label>
                            <input
                              type="text"
                              disabled={!canWrite}
                              placeholder="如 飘窗主卧"
                              value={infoForm.roomTypeName}
                              onChange={(e) => setInfoForm((p) => ({ ...p, roomTypeName: e.target.value }))}
                              className="w-full rounded-[9px] border border-[#dce4ec] px-2.5 py-1.5 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none disabled:bg-[#f7f9fc]"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#191b2e]">
                            <label className="inline-flex cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                disabled={!canWrite}
                                checked={infoForm.hasPrivateBath}
                                onChange={(e) => setInfoForm((p) => ({ ...p, hasPrivateBath: e.target.checked }))}
                                className="rounded border-[#c8d4e6] text-[#245ce5]"
                              />
                              独立卫生间
                            </label>
                            <label className="inline-flex cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                disabled={!canWrite}
                                checked={infoForm.hasBalcony}
                                onChange={(e) => setInfoForm((p) => ({ ...p, hasBalcony: e.target.checked }))}
                                className="rounded border-[#c8d4e6] text-[#245ce5]"
                              />
                              带独立阳台
                            </label>
                            <label className="inline-flex cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                disabled={!canWrite}
                                checked={infoForm.hasAirConditioner}
                                onChange={(e) => setInfoForm((p) => ({ ...p, hasAirConditioner: e.target.checked }))}
                                className="rounded border-[#c8d4e6] text-[#245ce5]"
                              />
                              配置空调
                            </label>
                          </div>

                          <div className="flex min-w-[260px] flex-1 items-center gap-2 sm:max-w-md">
                            <span className="shrink-0 text-[11.5px] text-[#526077]">房源亮点标签</span>
                            <input
                              type="text"
                              disabled={!canWrite}
                              placeholder="近地铁, 精装修, 民水民电（逗号分隔）"
                              value={infoForm.houseTagsText}
                              onChange={(e) => setInfoForm((p) => ({ ...p, houseTagsText: e.target.value }))}
                              className="w-full rounded-[9px] border border-[#dce4ec] px-2.5 py-1 text-[12px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none disabled:bg-[#f7f9fc]"
                            />
                          </div>

                          {canWrite && (
                            <button
                              type="submit"
                              disabled={savingInfo}
                              className="mw-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12px] disabled:opacity-50"
                            >
                              <Save className="h-3.5 w-3.5" />
                              {savingInfo ? '保存中...' : '保存房间信息'}
                            </button>
                          )}
                        </div>
                      </form>

                      {/* Orthogonal Flags & Delivery Assets & Soft Delete */}
                      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#edf1f7] pt-3.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[12px] font-medium text-[#526077]">房源打标切换：</span>
                          {(['isDirty', 'isConfiguring', 'isFrozen'] as const).map((field) => {
                            const label = field === 'isDirty' ? '脏房' : field === 'isConfiguring' ? '配置中' : '锁房';
                            const active = profileData.room[field];
                            return (
                              <button
                                key={field}
                                type="button"
                                disabled={!canStateChange}
                                onClick={() => void onToggleFlag(field).then(() => refetchProfile())}
                                className={`rounded-full border px-3 py-1 text-[11.5px] font-medium transition disabled:opacity-50 ${
                                  active
                                    ? 'border-[#245ce5] bg-[#e4eeff] text-[#185bb1]'
                                    : 'border-[#dce4ec] bg-white text-[#526077] hover:bg-[#f2f5fb]'
                                }`}
                              >
                                {label}：{active ? '是' : '否'}
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={onOpenDelivery}
                            className="mw-btn-secondary inline-flex items-center gap-1 px-3 py-1.5 text-[12px]"
                          >
                            <ClipboardList className="h-3.5 w-3.5" />
                            交割物品 ({profileData.deliveryAssets.length})
                          </button>
                          {canWrite && (
                            <button
                              type="button"
                              onClick={onRequestDeleteRoom}
                              className="rounded-[9px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-1.5 text-[12px] font-medium text-[#a43e42] hover:bg-[#ffebe9]"
                            >
                              移入回收站
                            </button>
                          )}
                        </div>
                      </div>

                      {profileData.deliveryAssets.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {profileData.deliveryAssets.map((a) => (
                            <span
                              key={a.id}
                              className="inline-flex items-center gap-1 rounded-[8px] border border-[#e5ebf3] bg-[#fafcff] px-2.5 py-1 text-[11.5px] text-[#4f5368]"
                            >
                              <span className="font-medium text-[#191b2e]">{a.itemName}</span>
                              <span>×{a.quantity}</span>
                              {a.unitValue && <span className="text-[#8b8fa3]">(¥{a.unitValue})</span>}
                            </span>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* 智能硬件控制 */}
                    <section
                      id="section-room-iot"
                      className="rounded-[16px] border border-[#e5ebf3] bg-white p-4 shadow-sm"
                    >
                      <div className="mb-3 flex items-center justify-between">
                        <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
                          <Cpu className="h-4 w-4 text-[#245ce5]" />
                          智能硬件 ({profileData.smartDevices.length})
                        </h3>
                        <Link href="/iot" className="text-[12px] font-medium text-[#245ce5] hover:underline">
                          前往智能硬件中心 →
                        </Link>
                      </div>
                      {profileData.smartDevices.length === 0 ? (
                        <EmptyTabNotice text="暂未绑定智能门锁、电表或水表设备" />
                      ) : (
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          {profileData.smartDevices.map((d) => (
                            <div
                              key={d.id}
                              className="flex items-center justify-between gap-3 rounded-[12px] border border-[#e5ebf3] bg-[#fafcff] p-3"
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-[#191b2e]">
                                    {IOT_DEVICE_TYPE_LABELS[d.deviceType] || d.deviceType}
                                  </span>
                                  <span className="rounded bg-white px-1.5 py-0.5 text-[10.5px] text-[#526077]">
                                    {d.brandName}
                                  </span>
                                  <span
                                    className={`text-[11px] font-medium ${
                                      d.onlineState === 'ONLINE' ? 'text-[#216c54]' : 'text-[#a43e42]'
                                    }`}
                                  >
                                    {ONLINE_STATE_LABELS[d.onlineState] || d.onlineState}
                                  </span>
                                </div>
                                <div className="truncate font-mono text-[11px] text-[#647189]">
                                  SN: {d.deviceSerialNo}
                                  {d.batteryPct !== null && ` · 电量 ${d.batteryPct}%`}
                                  {d.surplusQuantity !== null && ` · 余量 ${d.surplusQuantity}`}
                                  {d.unitPrice !== null && ` · 单价 ¥${d.unitPrice}`}
                                </div>
                              </div>
                              <div className="flex shrink-0 gap-1.5">
                                {d.deviceType === 'SMART_LOCK' ? (
                                  <button
                                    type="button"
                                    onClick={() => void onRemoteDeviceCmd(d.id, 'UNLOCK').then(() => refetchProfile())}
                                    className="mw-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-[11.5px]"
                                  >
                                    <KeyRound className="h-3 w-3" />
                                    远程开锁
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void onRemoteDeviceCmd(d.id, 'POWER_ON').then(() => refetchProfile())}
                                      className="mw-btn-secondary px-2 py-1 text-[11.5px]"
                                    >
                                      通电/供水
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void onRemoteDeviceCmd(d.id, 'POWER_OFF').then(() => refetchProfile())
                                      }
                                      className="rounded-[8px] border border-[#f3c9cb] bg-[#fff6f5] px-2 py-1 text-[11.5px] text-[#a43e42] hover:bg-[#ffebe9]"
                                    >
                                      断电/关阀
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* 房东与房源档案 */}
                    <section
                      id="section-room-landlord"
                      className="rounded-[16px] border border-[#e5ebf3] bg-white p-4 shadow-sm"
                    >
                      <div className="mb-3 flex items-center justify-between">
                        <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
                          <UserCheck className="h-4 w-4 text-[#245ce5]" />
                          房东与房源档案
                        </h3>
                        {profileData.landlordInfo.ownerFloorPrice && (
                          <span className="text-[12px] text-[#526077]">
                            业主收房底价：<strong className="text-[#191b2e]">¥{profileData.landlordInfo.ownerFloorPrice}</strong>
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-3 rounded-[12px] bg-[#f7f9fc] p-3 text-[12px] sm:grid-cols-4">
                        <div>
                          <span className="text-[#8b8fa3]">所属小区：</span>
                          <span className="font-medium text-[#191b2e]">{profileData.landlordInfo.communityName}</span>
                        </div>
                        <div>
                          <span className="text-[#8b8fa3]">门牌/编码：</span>
                          <span className="font-medium text-[#191b2e]">
                            {profileData.landlordInfo.doorNumber} ({profileData.landlordInfo.houseCode})
                          </span>
                        </div>
                        <div>
                          <span className="text-[#8b8fa3]">整套户型：</span>
                          <span className="font-medium text-[#191b2e]">{profileData.landlordInfo.huxing || '-'}</span>
                        </div>
                        <div>
                          <span className="text-[#8b8fa3]">整套面积：</span>
                          <span className="font-medium text-[#191b2e]">
                            {profileData.landlordInfo.totalAreaSqm ? `${profileData.landlordInfo.totalAreaSqm} m²` : '-'}
                          </span>
                        </div>
                      </div>

                      {profileData.landlordInfo.landlordContract ? (
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[#e5ebf3] p-3 text-[12px]">
                          <div className="space-y-0.5">
                            <div className="font-medium text-[#191b2e]">
                              托管收房合同：{profileData.landlordInfo.landlordContract.contractNo} · 业主{' '}
                              {profileData.landlordInfo.landlordContract.counterpartyName}{' '}
                              {profileData.landlordInfo.landlordContract.counterpartyPhoneMasked || ''}
                            </div>
                            <div className="text-[#647189]">
                              托管期：{profileData.landlordInfo.landlordContract.contractStart} ~{' '}
                              {profileData.landlordInfo.landlordContract.contractEnd} · 收房月租 ¥
                              {profileData.landlordInfo.landlordContract.rentPrice}
                            </div>
                          </div>
                          <span className={CONTRACT_STATUS_BADGES[profileData.landlordInfo.landlordContract.contractStatus]?.className || ''}>
                            {CONTRACT_STATUS_BADGES[profileData.landlordInfo.landlordContract.contractStatus]?.label ||
                              profileData.landlordInfo.landlordContract.contractStatus}
                          </span>
                        </div>
                      ) : (
                        <p className="mt-2.5 text-[12px] text-[#8b8fa3]">暂无关联房东收房合同（当前为自有/直管房源）</p>
                      )}
                    </section>
                  </div>
                )}

                {activeTab === 'tenant_bills' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">租客账单 ({profileData.tenantBills.length})</h3>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => onRunRoomAction('tenant_bill')}
                          className="mw-btn-primary px-3 py-1.5 text-[12px]"
                        >
                          新增租客账单
                        </button>
                        <Link href="/finance" className="mw-btn-secondary px-3 py-1.5 text-[12px]">
                          去财务中心核销
                        </Link>
                      </div>
                    </div>
                    <BillRecordsTable items={profileData.tenantBills} emptyText="该房间暂无租客账单记录" />
                  </div>
                )}

                {activeTab === 'other_plans' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">其他收支计划 ({profileData.otherPlans.length})</h3>
                      <button
                        type="button"
                        onClick={() => onRunRoomAction('quick_bill')}
                        className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      >
                        记一笔收支
                      </button>
                    </div>
                    <BillRecordsTable items={profileData.otherPlans} emptyText="暂无其他收支计划或杂费记账" />
                  </div>
                )}

                {activeTab === 'finance_flows' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">财务实收付流水 ({profileData.financeFlows.length})</h3>
                      <Link href="/finance" className="mw-btn-secondary px-3 py-1.5 text-[12px]">
                        打开财务流水台账
                      </Link>
                    </div>
                    {profileData.financeFlows.length === 0 ? (
                      <EmptyTabNotice text="该房间暂无实收/实付财务流水" />
                    ) : (
                      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
                        <table className="mw-qft-table">
                          <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                            <tr>
                              <th className="px-3 py-2.5 font-medium">流水号</th>
                              <th className="px-3 py-2.5 font-medium">方向</th>
                              <th className="px-3 py-2.5 font-medium">支付方式</th>
                              <th className="px-3 py-2.5 text-right font-medium">交易金额</th>
                              <th className="px-3 py-2.5 font-medium">对象/关联账单</th>
                              <th className="px-3 py-2.5 font-medium">交易时间</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#edf1f7]">
                            {profileData.financeFlows.map((f) => (
                              <tr key={f.id} className="hover:bg-[#fafcff]">
                                <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11.5px]">{f.serialNumber}</td>
                                <td className="whitespace-nowrap px-3 py-2.5">
                                  <span
                                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                      f.tradeDirection === 'INFLOW' || f.tradeDirection === 'RECEIVABLE'
                                        ? 'bg-[#edf8f2] text-[#216c54]'
                                        : 'bg-[#fff6f5] text-[#a43e42]'
                                    }`}
                                  >
                                    {f.tradeDirection === 'INFLOW' || f.tradeDirection === 'RECEIVABLE' ? '收入' : '支出'}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                                  {PAYMENT_METHOD_LABELS[f.paymentMethodCode] || f.paymentMethodCode}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold">¥{f.tradeAmount}</td>
                                <td className="px-3 py-2.5 text-[#526077]">
                                  <div>{f.counterpartyName}</div>
                                  <div className="font-mono text-[11px] text-[#8b8fa3]">{f.billCodes.join(', ')}</div>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                                  {formatDateTime(f.transactionAt)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'arrears' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">欠款记录 ({profileData.arrearsBills.length})</h3>
                      <button
                        type="button"
                        onClick={() => onRunRoomAction('add_arrears')}
                        className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      >
                        追加欠费账单
                      </button>
                    </div>
                    <BillRecordsTable items={profileData.arrearsBills} emptyText="当前房间无未结清欠款" />
                  </div>
                )}

                {activeTab === 'checkout_exchange' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">
                        退/换房记录 ({profileData.checkoutExchangeRecords.length})
                      </h3>
                      <div className="flex gap-2">
                        {r.availableActions.includes('checkout') && (
                          <button
                            type="button"
                            onClick={() => onRunRoomAction('checkout')}
                            className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                          >
                            办理退房
                          </button>
                        )}
                        {r.availableActions.includes('exchange') && (
                          <button
                            type="button"
                            onClick={() => onRunRoomAction('exchange')}
                            className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                          >
                            办理换房
                          </button>
                        )}
                      </div>
                    </div>
                    <ChangeEventsTable items={profileData.checkoutExchangeRecords} emptyText="暂无退房或换房记录" />
                  </div>
                )}

                {activeTab === 'sublease' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">转租记录 ({profileData.subleaseRecords.length})</h3>
                      {r.availableActions.includes('transfer') && (
                        <button
                          type="button"
                          onClick={() => onRunRoomAction('transfer')}
                          className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                        >
                          办理转租换签
                        </button>
                      )}
                    </div>
                    <ChangeEventsTable items={profileData.subleaseRecords} emptyText="暂无转租记录" />
                  </div>
                )}

                {activeTab === 'renewal' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">续约记录 ({profileData.renewalRecords.length})</h3>
                      {r.availableActions.includes('renew') && (
                        <button
                          type="button"
                          onClick={() => onRunRoomAction('renew')}
                          className="mw-btn-primary px-3 py-1.5 text-[12px]"
                        >
                          发起续约
                        </button>
                      )}
                    </div>
                    <ContractRecordsTable items={profileData.renewalRecords} emptyText="暂无续约合同记录" />
                  </div>
                )}

                {activeTab === 'follow_ups' && (
                  <div className="space-y-4">
                    <h3 className="text-[14px] font-semibold text-[#191b2e]">跟进记录 ({profileData.followUps.length})</h3>
                    {followError && (
                      <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                        {followError}
                      </div>
                    )}
                    <form
                      onSubmit={(e) => void handleCreateFollowUp(e)}
                      className="space-y-3 rounded-[14px] border border-[#e5ebf3] bg-white p-4"
                    >
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="w-40">
                          <MwSelect
                            size="sm"
                            aria-label="跟进类型"
                            disabled={!canWrite}
                            value={followForm.followType}
                            onChange={(e) => setFollowForm((p) => ({ ...p, followType: e.target.value }))}
                            options={Object.entries(ROOM_FOLLOW_TYPE_LABELS).map(([value, label]) => ({ value, label }))}
                          />
                        </div>
                        <span className="text-[12px] text-[#647189]">记录客户看房反馈、业主谈价进度、房源整改沟通</span>
                      </div>
                      <textarea
                        rows={2}
                        required
                        minLength={2}
                        placeholder="输入跟进内容（至少2个字）..."
                        disabled={!canWrite}
                        value={followForm.content}
                        onChange={(e) => setFollowForm((p) => ({ ...p, content: e.target.value }))}
                        className="w-full rounded-[10px] border border-[#dce4ec] px-3 py-2 text-[12.5px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
                      />
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={!canWrite || savingFollow || followForm.content.trim().length < 2}
                          className="mw-btn-primary inline-flex items-center gap-1 px-3.5 py-1.5 text-[12px] disabled:opacity-50"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {savingFollow ? '提交中...' : '添加跟进记录'}
                        </button>
                      </div>
                    </form>

                    {profileData.followUps.length === 0 ? (
                      <EmptyTabNotice text="暂无房源跟进记录，欢迎上方添加第一条" />
                    ) : (
                      <div className="space-y-2.5">
                        {profileData.followUps.map((f) => (
                          <div
                            key={f.id}
                            className="flex items-start justify-between gap-3 rounded-[12px] border border-[#e5ebf3] bg-white p-3.5"
                          >
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                                <span className="rounded-full bg-[#e4eeff] px-2 py-0.5 font-medium text-[#185bb1]">
                                  {ROOM_FOLLOW_TYPE_LABELS[f.followType] || f.followType}
                                </span>
                                <span className="font-medium text-[#191b2e]">{f.authorName}</span>
                                <span className="text-[#8b8fa3]">{formatDateTime(f.createdAt)}</span>
                              </div>
                              <p className="text-[12.5px] leading-relaxed text-[#191b2e]">{f.content}</p>
                            </div>
                            <button
                              type="button"
                              disabled={!canWrite}
                              onClick={() => setDeleteFollowTarget({ id: f.id, preview: f.content.slice(0, 32) })}
                              className="shrink-0 rounded-[8px] p-1.5 text-[#a43e42] enabled:hover:bg-[#fff1f0] disabled:opacity-50"
                              aria-label="删除跟进记录"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'deposits' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">定金记录 ({profileData.depositBills.length})</h3>
                      <div className="flex gap-2">
                        {r.availableActions.includes('register_deposit') && (
                          <button
                            type="button"
                            onClick={() => onRunRoomAction('register_deposit')}
                            className="mw-btn-primary px-3 py-1.5 text-[12px]"
                          >
                            登记定金
                          </button>
                        )}
                        {r.availableActions.includes('refund_deposit') && (
                          <button
                            type="button"
                            onClick={() => onRunRoomAction('refund_deposit')}
                            className="mw-btn-secondary px-3 py-1.5 text-[12px]"
                          >
                            退定金
                          </button>
                        )}
                      </div>
                    </div>
                    <BillRecordsTable items={profileData.depositBills} emptyText="该房间暂无定金收付记录" />
                  </div>
                )}

                {activeTab === 'memos' && (
                  <div className="space-y-4">
                    <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
                      <BellRing className="h-4 w-4 text-[#245ce5]" />
                      备忘提醒 (共 {profileData.memos.length} 条，待办 {tabCounts.memos ?? 0} 条)
                    </h3>
                    {memoError && (
                      <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                        {memoError}
                      </div>
                    )}
                    <form
                      onSubmit={(e) => void handleCreateMemo(e)}
                      className="space-y-3 rounded-[14px] border border-[#e5ebf3] bg-white p-4"
                    >
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <input
                          type="text"
                          required
                          placeholder="提醒事项标题（如：提醒租客签约/检修门锁）"
                          disabled={!canWrite}
                          value={memoForm.title}
                          onChange={(e) => setMemoForm((p) => ({ ...p, title: e.target.value }))}
                          className="sm:col-span-2 rounded-[10px] border border-[#dce4ec] px-3 py-1.5 text-[12.5px] focus:border-[#245ce5] focus:outline-none"
                        />
                        <MwSelect
                          size="sm"
                          aria-label="备忘优先级"
                          disabled={!canWrite}
                          value={memoForm.priority}
                          onChange={(e) => setMemoForm((p) => ({ ...p, priority: e.target.value }))}
                          options={Object.entries(ROOM_MEMO_PRIORITY_LABELS).map(([value, label]) => ({ value, label }))}
                        />
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <input
                          type="datetime-local"
                          disabled={!canWrite}
                          required
                          value={memoForm.remindAt}
                          onChange={(e) => setMemoForm((p) => ({ ...p, remindAt: e.target.value }))}
                          className="rounded-[10px] border border-[#dce4ec] px-3 py-1.5 text-[12.5px] focus:border-[#245ce5] focus:outline-none"
                        />
                        <input
                          type="text"
                          placeholder="备注详情（选填）"
                          disabled={!canWrite}
                          value={memoForm.content}
                          onChange={(e) => setMemoForm((p) => ({ ...p, content: e.target.value }))}
                          className="sm:col-span-2 rounded-[10px] border border-[#dce4ec] px-3 py-1.5 text-[12.5px] focus:border-[#245ce5] focus:outline-none"
                        />
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={!canWrite || savingMemo || !memoForm.title.trim()}
                          className="mw-btn-primary inline-flex items-center gap-1 px-3.5 py-1.5 text-[12px] disabled:opacity-50"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {savingMemo ? '保存中...' : '新增备忘提醒'}
                        </button>
                      </div>
                    </form>

                    {profileData.memos.length === 0 ? (
                      <EmptyTabNotice text="暂无待办备忘提醒" />
                    ) : (
                      <div className="space-y-2.5">
                        {profileData.memos.map((m) => (
                          <div
                            key={m.id}
                            className={`flex items-start justify-between gap-3 rounded-[12px] border p-3.5 ${
                              m.isCompleted ? 'border-[#edf1f7] bg-[#f8fafc] opacity-75' : 'border-[#e5ebf3] bg-white'
                            }`}
                          >
                            <div className="flex items-start gap-2.5">
                              <button
                                type="button"
                                disabled={!canWrite}
                                onClick={() => void handleToggleMemoComplete(m.id, !m.isCompleted)}
                                aria-label={m.isCompleted ? `标为未完成 ${m.title}` : `标记完成 ${m.title}`}
                                className={`mt-0.5 rounded-full p-0.5 transition disabled:opacity-50 ${
                                  m.isCompleted ? 'text-[#216c54]' : 'text-[#8b8fa3] enabled:hover:text-[#245ce5]'
                                }`}
                              >
                                <CheckCircle2 className="h-4 w-4" />
                              </button>
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`text-[13px] font-semibold ${
                                      m.isCompleted ? 'line-through text-[#8b8fa3]' : 'text-[#191b2e]'
                                    }`}
                                  >
                                    {m.title}
                                  </span>
                                  <span
                                    className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                      m.priority === 'HIGH'
                                        ? 'bg-[#fff1f0] text-[#a43e42]'
                                        : m.priority === 'LOW'
                                          ? 'bg-[#f2f5fb] text-[#647189]'
                                          : 'bg-[#e4eeff] text-[#185bb1]'
                                    }`}
                                  >
                                    {ROOM_MEMO_PRIORITY_LABELS[m.priority] || m.priority}
                                  </span>
                                  <span className="text-[11.5px] text-[#647189]">
                                    提醒时间：{formatDateTime(m.remindAt)} · 创建人：{m.creatorName}
                                  </span>
                                </div>
                                {m.content && <p className="text-[12px] text-[#526077]">{m.content}</p>}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={!canWrite}
                              onClick={() => setDeleteMemoTarget({ id: m.id, title: m.title })}
                              className="shrink-0 rounded-[8px] p-1.5 text-[#a43e42] enabled:hover:bg-[#fff1f0] disabled:opacity-50"
                              aria-label={`删除备忘 ${m.title}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'repairs' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
                        <Wrench className="h-4 w-4 text-[#245ce5]" />
                        维修记录 ({profileData.repairOrders.length})
                      </h3>
                      <button
                        type="button"
                        onClick={() => onRunRoomAction('repair')}
                        className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      >
                        发起维修工单
                      </button>
                    </div>
                    {profileData.repairOrders.length === 0 ? (
                      <EmptyTabNotice text="暂无维修工单记录" />
                    ) : (
                      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
                        <table className="mw-qft-table">
                          <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                            <tr>
                              <th className="px-3 py-2.5 font-medium">工单号</th>
                              <th className="px-3 py-2.5 font-medium">来源</th>
                              <th className="px-3 py-2.5 font-medium">故障描述</th>
                              <th className="px-3 py-2.5 font-medium">指派人</th>
                              <th className="px-3 py-2.5 text-right font-medium">费用(收费/成本)</th>
                              <th className="px-3 py-2.5 font-medium">状态</th>
                              <th className="px-3 py-2.5 font-medium">创建时间</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#edf1f7]">
                            {profileData.repairOrders.map((w) => (
                              <tr key={w.id} className="hover:bg-[#fafcff]">
                                <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11.5px]">{w.orderNo}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                                  {WORK_ORDER_SOURCE_LABELS[w.source] || w.source}
                                </td>
                                <td className="px-3 py-2.5 text-[#191b2e]">{w.description}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">{w.assigneeName || '待指派'}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right">
                                  ¥{w.collectCost} / ¥{w.partsCost}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5">
                                  <span className={WORK_ORDER_STATUS_BADGES[w.orderStatus]?.className || ''}>
                                    {WORK_ORDER_STATUS_BADGES[w.orderStatus]?.label || w.orderStatus}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">{w.createdAt}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'cleanings' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
                        <Sparkles className="h-4 w-4 text-[#245ce5]" />
                        保洁/巡房记录 ({profileData.cleaningOrders.length})
                      </h3>
                      <button
                        type="button"
                        onClick={() => onRunRoomAction('clean')}
                        className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      >
                        发起保洁工单
                      </button>
                    </div>
                    {profileData.cleaningOrders.length === 0 ? (
                      <EmptyTabNotice text="暂无保洁或巡房记录" />
                    ) : (
                      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
                        <table className="mw-qft-table">
                          <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                            <tr>
                              <th className="px-3 py-2.5 font-medium">工单号</th>
                              <th className="px-3 py-2.5 font-medium">来源</th>
                              <th className="px-3 py-2.5 font-medium">保洁内容</th>
                              <th className="px-3 py-2.5 font-medium">保洁员</th>
                              <th className="px-3 py-2.5 text-right font-medium">费用</th>
                              <th className="px-3 py-2.5 font-medium">状态</th>
                              <th className="px-3 py-2.5 font-medium">创建日期</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#edf1f7]">
                            {profileData.cleaningOrders.map((w) => (
                              <tr key={w.id} className="hover:bg-[#fafcff]">
                                <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11.5px]">{w.orderNo}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                                  {WORK_ORDER_SOURCE_LABELS[w.source] || w.source}
                                </td>
                                <td className="px-3 py-2.5 text-[#191b2e]">{w.description}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">{w.assigneeName || '待指派'}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right">¥{w.collectCost}</td>
                                <td className="whitespace-nowrap px-3 py-2.5">
                                  <span className={WORK_ORDER_STATUS_BADGES[w.orderStatus]?.className || ''}>
                                    {WORK_ORDER_STATUS_BADGES[w.orderStatus]?.label || w.orderStatus}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">{w.createdAt}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'coupons' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">代金券发放记录 ({profileData.coupons.length})</h3>
                      <button
                        type="button"
                        onClick={() => onRunRoomAction('cash_coupon')}
                        className="mw-btn-primary px-3 py-1.5 text-[12px]"
                      >
                        发放代金券
                      </button>
                    </div>
                    {profileData.coupons.length === 0 ? (
                      <EmptyTabNotice text="暂未发放房间代金券/租金减免券" />
                    ) : (
                      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
                        <table className="mw-qft-table">
                          <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                            <tr>
                              <th className="px-3 py-2.5 font-medium">审批单号</th>
                              <th className="px-3 py-2.5 font-medium">券名称</th>
                              <th className="px-3 py-2.5 text-right font-medium">抵扣面额</th>
                              <th className="px-3 py-2.5 font-medium">事由</th>
                              <th className="px-3 py-2.5 font-medium">审批状态</th>
                              <th className="px-3 py-2.5 font-medium">申请日期</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#edf1f7]">
                            {profileData.coupons.map((c) => (
                              <tr key={c.id} className="hover:bg-[#fafcff]">
                                <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11.5px]">{c.approvalNo}</td>
                                <td className="px-3 py-2.5 font-medium text-[#191b2e]">{c.couponName}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold text-[#245ce5]">
                                  ¥{c.amount}
                                </td>
                                <td className="px-3 py-2.5 text-[#526077]">{c.reason || '-'}</td>
                                <td className="whitespace-nowrap px-3 py-2.5">
                                  <span className={APPROVAL_STATUS_BADGES[c.auditStatus]?.className || ''}>
                                    {APPROVAL_STATUS_BADGES[c.auditStatus]?.label || c.auditStatus}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">{c.createdAt}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'audit_logs' && (
                  <div className="space-y-3">
                    <h3 className="text-[14px] font-semibold text-[#191b2e]">房间修改与操作审计 ({profileData.auditLogs.length})</h3>
                    {profileData.auditLogs.length === 0 ? (
                      <EmptyTabNotice text="暂无调价、打标或信息修改记录" />
                    ) : (
                      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
                        <table className="mw-qft-table">
                          <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                            <tr>
                              <th className="px-3 py-2.5 font-medium">操作类型</th>
                              <th className="px-3 py-2.5 font-medium">变更前 / 详情</th>
                              <th className="px-3 py-2.5 font-medium">变更后</th>
                              <th className="px-3 py-2.5 text-right font-medium">调价幅度</th>
                              <th className="px-3 py-2.5 font-medium">操作时间</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#edf1f7]">
                            {profileData.auditLogs.map((log) => (
                              <tr key={log.id} className="hover:bg-[#fafcff]">
                                <td className="whitespace-nowrap px-3 py-2.5 font-medium text-[#191b2e]">
                                  {ROOM_AUDIT_ACTION_LABELS[log.actionCode] || log.actionCode}
                                </td>
                                <td className="max-w-[260px] truncate px-3 py-2.5 font-mono text-[11px] text-[#647189]">
                                  {log.beforeState ? JSON.stringify(log.beforeState) : '-'}
                                </td>
                                <td className="max-w-[260px] truncate px-3 py-2.5 font-mono text-[11px] text-[#526077]">
                                  {log.afterState ? JSON.stringify(log.afterState) : '-'}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium">
                                  {log.deltaAmount ? `¥${log.deltaAmount}` : '-'}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                                  {formatDateTime(log.createdAt)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'contracts' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">电子合同档案 ({profileData.contracts.length})</h3>
                      <div className="flex gap-2">
                        {r.availableActions.includes('register_tenant') && (
                          <button
                            type="button"
                            onClick={() => onRunRoomAction('register_tenant')}
                            className="mw-btn-primary px-3 py-1.5 text-[12px]"
                          >
                            登记租客签约
                          </button>
                        )}
                        <Link href="/contracts" className="mw-btn-secondary px-3 py-1.5 text-[12px]">
                          前往合同管理中心
                        </Link>
                      </div>
                    </div>
                    <ContractRecordsTable items={profileData.contracts} emptyText="该房间暂无电子合同记录" />
                  </div>
                )}

                {activeTab === 'viewings' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-[#191b2e]">带看预约记录 ({profileData.viewings.length})</h3>
                      <Link href="/wechat" className="mw-btn-secondary px-3 py-1.5 text-[12px]">
                        前往微信预约管理
                      </Link>
                    </div>
                    {profileData.viewings.length === 0 ? (
                      <EmptyTabNotice text="暂无客户预约看房/带看记录" />
                    ) : (
                      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
                        <table className="mw-qft-table">
                          <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                            <tr>
                              <th className="px-3 py-2.5 font-medium">客户姓名</th>
                              <th className="px-3 py-2.5 font-medium">联系方式</th>
                              <th className="px-3 py-2.5 font-medium">预约看房时间</th>
                              <th className="px-3 py-2.5 font-medium">来源渠道</th>
                              <th className="px-3 py-2.5 font-medium">带看结果</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#edf1f7]">
                            {profileData.viewings.map((v) => (
                              <tr key={v.id} className="hover:bg-[#fafcff]">
                                <td className="whitespace-nowrap px-3 py-2.5 font-medium text-[#191b2e]">{v.visitorName}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">{v.visitorPhoneMasked}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                                  {formatDateTime(v.lookingTime)} {v.timeSlot || ''}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">{v.channelSource || '-'}</td>
                                <td className="px-3 py-2.5 text-[#526077]">
                                  {v.resultCode || '待回访'}
                                  {v.resultRemark ? ` · ${v.resultRemark}` : ''}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'meters' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-[#191b2e]">
                        <Droplets className="h-4 w-4 text-[#245ce5]" />
                        水电抄表与充值流水 ({profileData.meterRecords.length})
                      </h3>
                      <IotRoomMeterLink roomId={room.id} devices={profileData.smartDevices} />
                    </div>
                    {profileData.meterRecords.length === 0 ? (
                      <EmptyTabNotice text="暂无水电表计读数或充值变更记录" />
                    ) : (
                      <div className="overflow-x-auto rounded-[14px] border border-[#e5ebf3] bg-white">
                        <table className="mw-qft-table">
                          <thead className="border-b border-[#edf1f7] bg-[#f7f9fc] text-[#526077]">
                            <tr>
                              <th className="px-3 py-2.5 font-medium">设备名称/编号</th>
                              <th className="px-3 py-2.5 font-medium">事件类型</th>
                              <th className="px-3 py-2.5 text-right font-medium">变动用量</th>
                              <th className="px-3 py-2.5 text-right font-medium">变更后余量/读数</th>
                              <th className="px-3 py-2.5 text-right font-medium">充值金额</th>
                              <th className="px-3 py-2.5 font-medium">操作人/时间</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#edf1f7]">
                            {profileData.meterRecords.map((m) => (
                              <tr key={m.id} className="hover:bg-[#fafcff]">
                                <td className="px-3 py-2.5">
                                  <div className="font-medium text-[#191b2e]">
                                    {m.deviceName || IOT_DEVICE_TYPE_LABELS[m.deviceType] || m.deviceType}
                                  </div>
                                  <div className="font-mono text-[11px] text-[#8b8fa3]">{m.deviceSerialNo}</div>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                                  {IOT_METER_EVENT_LABELS[m.eventType] || m.eventType}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{m.quantityDelta || '-'}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{m.readingAfter || '-'}</td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium text-[#216c54]">
                                  {m.amountYuan ? `¥${m.amountYuan}` : '-'}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2.5 text-[#526077]">
                                  <div>{m.operatorName || '系统'}</div>
                                  <div className="text-[11px] text-[#8b8fa3]">{formatDateTime(m.createdAt)}</div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Right Sticky Status Sidebar (Matching QFT 11-Row Navigation Rail) */}
          <aside className="hidden w-[224px] shrink-0 overflow-y-auto border-l border-[#edf1f7] bg-white p-3.5 md:block">
            <div className="space-y-1 text-[12.5px]">
              <button
                type="button"
                onClick={() => jumpToInfoSection('media-section-photo')}
                className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-2 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
              >
                <span>房间图片 ({profileData?.media.photos.length ?? 0})</span>
                {r.businessType === 'JOINT' && (
                  <span className="rounded bg-[#eef4ff] px-1.5 py-0.5 text-[10px] font-medium text-[#185bb1]">含公区图</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => jumpToInfoSection('media-section-video')}
                className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-2 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
              >
                <span>视频 ({profileData?.media.videos.length ?? 0})</span>
              </button>
              <button
                type="button"
                onClick={() => jumpToInfoSection('media-section-doc')}
                className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-2 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
              >
                <span>合同/证件照片 ({profileData?.media.docs.length ?? 0})</span>
              </button>

              <div className="my-1.5 border-t border-[#edf1f7]" />

              <button
                type="button"
                onClick={() => setActiveTab('deposits')}
                className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-2 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
              >
                <span>定金</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                    hw?.hasActiveDeposit ? 'bg-[#e7f7ef] text-[#176b43]' : 'bg-[#fff2e2] text-[#b45309]'
                  }`}
                >
                  {hw?.hasActiveDeposit ? '已定' : '未定'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => jumpToInfoSection('section-room-pricing')}
                className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-2 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
              >
                <span>定价</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                    pricingAmountNum > 0 ? 'bg-[#e4eeff] text-[#185bb1]' : 'bg-[#fff1f0] text-[#a43e42]'
                  }`}
                >
                  {pricingAmountNum > 0 ? `¥${r.pricingAmount}` : '未设置'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => jumpToInfoSection('section-room-pricing')}
                className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-2 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
              >
                <span>底价</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                    lowPriceVal && Number(lowPriceVal) > 0
                      ? 'bg-[#e4eeff] text-[#185bb1]'
                      : 'bg-[#fff2e2] text-[#b45309]'
                  }`}
                >
                  {lowPriceVal && Number(lowPriceVal) > 0 ? `¥${lowPriceVal}` : '未设置'}
                </span>
              </button>

              <div className="my-1.5 border-t border-[#edf1f7]" />

              {[
                { label: '智能门锁', installed: hw?.hasLock ?? false, icon: KeyRound },
                { label: '智能电表', installed: hw?.hasElectricity ?? false, icon: Flame },
                { label: '冷水表', installed: hw?.hasColdWater ?? false, icon: Droplets },
                { label: '热水表', installed: hw?.hasHotWater ?? false, icon: Droplets },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => jumpToInfoSection('section-room-iot')}
                  className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-2 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
                >
                  <span>{item.label}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                      item.installed ? 'bg-[#e7f7ef] text-[#176b43]' : 'bg-[#fff1f0] text-[#a43e42]'
                    }`}
                  >
                    {item.installed ? '已安装' : '未安装'}
                  </span>
                </button>
              ))}

              <div className="my-1.5 border-t border-[#edf1f7]" />

              <button
                type="button"
                onClick={() => {
                  if (onOpenLandlordDetail && profileData?.landlordInfo?.housingId) {
                    onOpenLandlordDetail(profileData.landlordInfo.housingId);
                  } else {
                    jumpToInfoSection('section-room-landlord');
                  }
                }}
                className="flex w-full items-center justify-between rounded-[9px] px-2.5 py-2 text-left text-[#191b2e] hover:bg-[#f2f5fb]"
              >
                <span>房东信息</span>
                <span className="text-[11px] text-[#245ce5]">查看</span>
              </button>
            </div>
          </aside>
        </div>
      </div>

      {/* Delete Follow-Up Confirm */}
      <MwConfirmDialog
        open={canWrite && Boolean(deleteFollowTarget)}
        title="确认删除跟进记录"
        description={
          deleteFollowTarget ? `确认删除跟进内容「${deleteFollowTarget.preview}…」吗？删除后不可恢复。` : ''
        }
        confirmText="确认删除"
        tone="danger"
        loading={deletingSubRecord}
        onCancel={() => {
          if (!deletingSubRecord) setDeleteFollowTarget(null);
        }}
        onConfirm={async () => {
          if (!canWrite || !deleteFollowTarget) return;
          setDeletingSubRecord(true);
          try {
            await apiRequest(`/api/v1/rooms/${room.id}/follow-ups/${deleteFollowTarget.id}`, { method: 'DELETE' });
            setDeleteFollowTarget(null);
            await refetchProfile();
          } finally {
            setDeletingSubRecord(false);
          }
        }}
      />

      {/* Delete Memo Confirm */}
      <MwConfirmDialog
        open={canWrite && Boolean(deleteMemoTarget)}
        title="确认删除备忘提醒"
        description={deleteMemoTarget ? `确认删除备忘提醒「${deleteMemoTarget.title}」吗？` : ''}
        confirmText="确认删除"
        tone="danger"
        loading={deletingSubRecord}
        onCancel={() => {
          if (!deletingSubRecord) setDeleteMemoTarget(null);
        }}
        onConfirm={async () => {
          if (!canWrite || !deleteMemoTarget) return;
          setDeletingSubRecord(true);
          try {
            await apiRequest(`/api/v1/rooms/${room.id}/memos/${deleteMemoTarget.id}`, { method: 'DELETE' });
            setDeleteMemoTarget(null);
            await refetchProfile();
          } finally {
            setDeletingSubRecord(false);
          }
        }}
      />
    </div>
  );
}

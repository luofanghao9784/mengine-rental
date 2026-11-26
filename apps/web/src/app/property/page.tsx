'use client';

import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  ArrowUpDown,
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  Columns3,
  Download,
  Edit3,
  EyeOff,
  HelpCircle,
  LayoutGrid,
  List,
  Lock,
  Plus,
  QrCode,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  UserCog,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { AUTH_CODES } from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import {
  BatchTransferSalesmanModal,
  SingleStaffEditModal,
  type SingleStaffTarget,
} from '@/components/property/batch-transfer-salesman-modal';
import { ButlerAssignModal, type ButlerAssignTarget } from '@/components/property/butler-assign-modal';
import { ClassicSplitView } from '@/components/property/classic-split-view';
import { LandlordDetailModal, type LandlordDetailTabKey } from '@/components/property/landlord-detail-modal';
import {
  ExtendedRoomFilters,
  INITIAL_EXTENDED_FILTERS,
  MoreFiltersDrawer,
} from '@/components/property/more-filters-drawer';
import { PreferenceSettingsModal } from '@/components/property/preference-settings-modal';
import {
  CONTRACT_NATURE_SHORT_LABELS,
  flattenOrgTree,
  type OrgTreeNode,
  PAYMENT_PERIOD_CODE_LABELS,
  ROW_DENSITY_LABELS,
  STAFF_ROLE_FILTER_LABELS,
} from '@/components/property/property-labels';
import { RegisterLandlordModal } from '@/components/property/register-landlord-modal';
import { type CrmTenantPrefill, RegisterTenantModal } from '@/components/property/register-tenant-modal';
import { type DetailTabKey, RoomDetailModal } from '@/components/property/room-detail-modal';
import { RoomImportModal } from '@/components/property/room-import-modal';
import { SearchableMemberSelect, type SearchableOption } from '@/components/property/searchable-member-select';
import { TransferStoreModal } from '@/components/property/transfer-store-modal';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { normalizeMoneyInput } from '@/lib/format';
import { BUSINESS_TYPE_LABELS, ROOM_LEASE_BADGES } from '@/lib/labels';

interface RoomRow {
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
  decorationStateCode?: string | null;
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
  treatCheckOut: boolean;
  treatSublease: boolean;
  treatBarter: boolean;
  pricingAmount: string;
  lowPriceAmount?: string | null;
  ownerFloorPrice: string | null;
  activeTenantNameMasked: string | null;
  activeTenantPhoneMasked: string | null;
  activeContractStart?: string | null;
  activeContractEnd?: string | null;
  activeLeasePrice?: string | null;
  activeContractDeposit?: string | null;
  activePaymentMethod?: string | null;
  activeContractNature?: string | null;
  activeGiveDays?: number;
  totalRentDays?: number;
  earnestAmount?: string | null;
  auditStatus?: string | null;
  verifyStatus?: string | null;
  vacantDays: number;
  wegArrearsDays?: number;
  insideAreaSqm?: string | null;
  orientation?: string | null;
  floorNumber?: number | null;
  roomTypeName?: string | null;
  hasPrivateBath?: boolean;
  hasBalcony?: boolean;
  hasAirConditioner?: boolean;
  houseTags?: string[];
  burnHouseFlag?: boolean;
  salesmanMemberId?: string | null;
  salesmanName?: string | null;
  helperMemberId?: string | null;
  helperName?: string | null;
  butlerMemberId?: string | null;
  butlerName?: string | null;
  roomButlerMemberId?: string | null;
  roomButlerName?: string | null;
  housingSalesmanMemberId?: string | null;
  housingSalesmanName?: string | null;
  housingHelperMemberId?: string | null;
  housingHelperName?: string | null;
  housingButlerMemberId?: string | null;
  housingButlerName?: string | null;
  activeHelperMemberId?: string | null;
  activeHelperName?: string | null;
  hasSmartLock?: boolean;
  hasSmartElec?: boolean;
  hasSmartWater?: boolean;
  availableActions: string[];
  _fieldPermissions: Record<string, boolean>;
  version: number;
}

interface RoomDetailData extends RoomRow {
  lowPriceAmount?: string | null;
  smartDevices?: Array<{
    id: string;
    deviceType: string;
    deviceSerialNo: string;
    brandName: string;
    onlineState: string;
    relayState: string | null;
    batteryPct: number | null;
    surplusQuantity: string | null;
    abnormalCode: string | null;
  }>;
  earnestSummary?: {
    billCount: number;
    totalAmount: string;
    settledAmount: string;
    latestCounterpartyName: string | null;
  };
  recentMeterRecords?: Array<{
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
  recentAuditLogs?: Array<{
    id: string;
    actionCode: string;
    beforeState: Record<string, unknown> | null;
    afterState: Record<string, unknown> | null;
    deltaAmount: string | null;
    createdAt: string;
  }>;
}

interface RoomStats {
  totalRooms: number;
  vacantRooms: number;
  reservedRooms: number;
  leasedRooms: number;
  expiredRooms: number;
  frozenRooms: number;
  dirtyRooms: number;
  configuringRooms?: number;
  treatCheckoutRooms?: number;
  treatBarterRooms?: number;
  treatSubleaseRooms?: number;
  expectedMonthlyRentTotal: string;
}

const QFT_JOINT_COLUMNS = [
  { key: 'entrustMode', label: '委托模式', visible: true },
  { key: 'storeName', label: '店面', visible: true },
  { key: 'doorNumber', label: '门牌号', visible: true },
  { key: 'roomNumber', label: '房间号', visible: true },
  { key: 'publicImages', label: '公区图片', visible: true },
  { key: 'hasPrivateBath', label: '卫生间', visible: true },
  { key: 'hasBalcony', label: '阳台', visible: true },
  { key: 'roomTypeName', label: '房型', visible: true },
  { key: 'insideAreaSqm', label: '套内面积', visible: true },
  { key: 'activeTenantNameMasked', label: '租客姓名', visible: true },
  { key: 'houseTags', label: '特色标签', visible: true },
  { key: 'leaseTerm', label: '租赁期限', visible: true },
  { key: 'salesmanName', label: '业务人员', visible: true },
  { key: 'helperName', label: '协助人员', visible: false },
  { key: 'roomButlerName', label: '出房管家', visible: false },
  { key: 'butlerName', label: '房源管家', visible: false },
  { key: 'earnestAmount', label: '定金', visible: true },
  { key: 'vacantDays', label: '空置期', visible: true },
  { key: 'houseCode', label: '房源编号', visible: false },
  { key: 'areaName', label: '区域', visible: false },
  { key: 'propertyAddress', label: '物业地址', visible: false },
  { key: 'hasAirConditioner', label: '空调', visible: false },
  { key: 'activeTenantPhoneMasked', label: '联系电话', visible: false },
  { key: 'activeLeasePrice', label: '出房价格', visible: false },
  { key: 'activeContractDeposit', label: '押金', visible: false },
  { key: 'activeContractStart', label: '开始时间', visible: false },
  { key: 'activeContractEnd', label: '结束时间', visible: false },
  { key: 'activeGiveDays', label: '赠送天数', visible: false },
  { key: 'totalRentDays', label: '累计租期', visible: false },
  { key: 'activePaymentMethod', label: '缴费方式', visible: false },
  { key: 'activeContractNature', label: '合同性质', visible: false },
  { key: 'smartDevices', label: '智能设备', visible: false },
  { key: 'lowPriceAmount', label: '底价', visible: false },
  { key: 'pricingAmount', label: '定价', visible: false },
  { key: 'ownerFloorPrice', label: '收房底价', visible: false },
  { key: 'wegArrearsDays', label: '水电欠费', visible: false },
  { key: 'auditStatus', label: '审核', visible: false },
  { key: 'verifyStatus', label: '核验状态', visible: false },
  { key: 'flags', label: '房态标记', visible: false },
];

const QFT_WHOLE_COLUMNS = [
  { key: 'storeName', label: '店面', visible: true },
  { key: 'entrustMode', label: '委托模式', visible: true },
  { key: 'propertyAddress', label: '物业地址', visible: true },
  { key: 'doorNumber', label: '门牌号', visible: true },
  { key: 'huxing', label: '户型', visible: true },
  { key: 'totalAreaSqm', label: '建筑面积', visible: true },
  { key: 'activeTenantNameMasked', label: '租客姓名', visible: true },
  { key: 'houseTags', label: '特色标签', visible: true },
  { key: 'leaseTerm', label: '租赁期限', visible: true },
  { key: 'salesmanName', label: '业务人员', visible: true },
  { key: 'helperName', label: '协助人员', visible: false },
  { key: 'roomButlerName', label: '出房管家', visible: false },
  { key: 'butlerName', label: '房源管家', visible: false },
  { key: 'earnestAmount', label: '定金', visible: true },
  { key: 'vacantDays', label: '空置期', visible: true },
  { key: 'houseCode', label: '房源编号', visible: false },
  { key: 'areaName', label: '区域', visible: false },
  { key: 'ownerFloorPrice', label: '收房价格', visible: false },
  { key: 'activeTenantPhoneMasked', label: '联系电话', visible: false },
  { key: 'activeLeasePrice', label: '出房价格', visible: false },
  { key: 'activeContractDeposit', label: '押金', visible: false },
  { key: 'activeContractStart', label: '开始时间', visible: false },
  { key: 'activeContractEnd', label: '到期时间', visible: false },
  { key: 'activeGiveDays', label: '赠送天数', visible: false },
  { key: 'totalRentDays', label: '累计租期', visible: false },
  { key: 'activePaymentMethod', label: '缴费方式', visible: false },
  { key: 'activeContractNature', label: '合同性质', visible: false },
  { key: 'smartDevices', label: '智能设备', visible: false },
  { key: 'lowPriceAmount', label: '底价', visible: false },
  { key: 'pricingAmount', label: '定价', visible: false },
  { key: 'wegArrearsDays', label: '水电欠费', visible: false },
  { key: 'auditStatus', label: '审核', visible: false },
  { key: 'verifyStatus', label: '核验状态', visible: false },
];

function formatQftLeaseDuration(start?: string | null, end?: string | null): string {
  if (!start || !end) return '';
  const s = new Date(`${start.slice(0, 10)}T00:00:00Z`);
  const e = new Date(`${end.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e < s) {
    return `${start.slice(0, 10)} ~ ${end.slice(0, 10)}`;
  }
  const eNext = new Date(e.getTime() + 86400000);
  let months = (eNext.getUTCFullYear() - s.getUTCFullYear()) * 12 + (eNext.getUTCMonth() - s.getUTCMonth());
  let days = eNext.getUTCDate() - s.getUTCDate();
  if (days < 0) {
    months -= 1;
    const prevMonthLastDay = new Date(Date.UTC(eNext.getUTCFullYear(), eNext.getUTCMonth(), 0)).getUTCDate();
    days += prevMonthLastDay;
  }
  const years = Math.floor(months / 12);
  const remMonths = months % 12;
  const parts: string[] = [];
  if (years > 0) parts.push(`${years}年`);
  if (remMonths > 0) parts.push(`${remMonths}月`);
  if (days > 0) parts.push(`${days}天`);
  return parts.length > 0 ? parts.join('') : '1天';
}

function PropertyContent() {
  const { profile, hasPermission } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const urlMode = searchParams.get('mode') || 'JOINT';
  const urlAction = searchParams.get('action') || '';
  const urlReserveCustomerId = searchParams.get('reserveCustomerId') || '';
  const urlRoomId = searchParams.get('roomId') || '';
  const urlChannelDicId = searchParams.get('channelDicId') || '';
  const urlSalesmanMemberId = searchParams.get('salesmanMemberId') || '';
  const prefillName = searchParams.get('prefillName') || '';
  const prefillPhone = searchParams.get('prefillPhone') || '';
  const [businessType, setBusinessType] = useState<string>(urlMode);
  useEffect(() => {
    setBusinessType(urlMode);
    setPage(1);
  }, [urlMode]);

  const canAddHousingForBiz = (biz: string) => {
    if (biz === 'WHOLE') return hasPermission(AUTH_CODES.WHOLE_ADD_HOUSING);
    if (biz === 'CENTRALIZED') return hasPermission(AUTH_CODES.FOCUS_ADD_HOUSING);
    if (biz === 'JOINT') return hasPermission(AUTH_CODES.JOINT_ADD_HOUSING);
    return (
      hasPermission(AUTH_CODES.WHOLE_ADD_HOUSING) ||
      hasPermission(AUTH_CODES.JOINT_ADD_HOUSING) ||
      hasPermission(AUTH_CODES.FOCUS_ADD_HOUSING)
    );
  };
  const canAddRoomForBiz = (biz: string) =>
    biz === 'CENTRALIZED' ? hasPermission(AUTH_CODES.FOCUS_HOUSING_ADD_ROOM) : hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);
  const canAssignButlerForBiz = (biz: string) => {
    if (biz === 'WHOLE') return hasPermission(AUTH_CODES.ADD_WHOLE_BURLER);
    if (biz === 'CENTRALIZED') return hasPermission(AUTH_CODES.ADD_FOCUS_BURLER);
    if (biz === 'JOINT') return hasPermission(AUTH_CODES.ADD_JOINT_BURLER);
    return (
      hasPermission(AUTH_CODES.ADD_WHOLE_BURLER) ||
      hasPermission(AUTH_CODES.ADD_JOINT_BURLER) ||
      hasPermission(AUTH_CODES.ADD_FOCUS_BURLER)
    );
  };
  const canEditSalesmanForBiz = (biz: string) => {
    if (biz === 'WHOLE') return hasPermission(AUTH_CODES.WHOLE_EDIT_HOUSING_SALEMAN);
    if (biz === 'CENTRALIZED') return hasPermission(AUTH_CODES.FOCUS_EDIT_HOUSING_SALEMAN);
    if (biz === 'JOINT') return hasPermission(AUTH_CODES.JOINT_EDIT_HOUSING_SALEMAN);
    return (
      hasPermission(AUTH_CODES.WHOLE_EDIT_HOUSING_SALEMAN) ||
      hasPermission(AUTH_CODES.JOINT_EDIT_HOUSING_SALEMAN) ||
      hasPermission(AUTH_CODES.FOCUS_EDIT_HOUSING_SALEMAN)
    );
  };
  const canEditTenantForBiz = (biz: string) =>
    biz === 'WHOLE'
      ? hasPermission(AUTH_CODES.WHOLE_HOUSING_TENANT_UPDATE) || hasPermission(AUTH_CODES.WHOLE_TENANT_UPDATE)
      : biz === 'CENTRALIZED'
        ? hasPermission(AUTH_CODES.FOCUS_HOUSING_TENANT_UPDATE) || hasPermission(AUTH_CODES.FOCUS_TENANT_UPDATE)
        : hasPermission(AUTH_CODES.JOINT_HOUSING_TENANT_UPDATE) || hasPermission(AUTH_CODES.JOINT_TENANT_UPDATE);
  const canLookHousingInfoForBiz = (biz: string) =>
    biz === 'WHOLE'
      ? hasPermission(AUTH_CODES.WHOLE_LOOK_HOUSING_INFO)
      : biz === 'CENTRALIZED'
        ? hasPermission(AUTH_CODES.FOCUS_LOOK_HOUSING_INFO)
        : hasPermission(AUTH_CODES.JOINT_LOOK_HOUSING_INFO);
  const canLookTenantInfoForBiz = (biz: string) =>
    biz === 'WHOLE'
      ? hasPermission(AUTH_CODES.WHOLE_LOOK_TENANT_INFO)
      : biz === 'CENTRALIZED'
        ? hasPermission(AUTH_CODES.FOCUS_LOOK_TENANT_INFO)
        : hasPermission(AUTH_CODES.JOINT_LOOK_TENANT_INFO);

  const [crmPrefillState, setCrmPrefillState] = useState<CrmTenantPrefill | null>(
    prefillName || urlReserveCustomerId
      ? {
          reserveCustomerId: urlReserveCustomerId || undefined,
          prefillName: prefillName || undefined,
          prefillPhone: prefillPhone || undefined,
          channelDicId: urlChannelDicId || undefined,
          salesmanMemberId: urlSalesmanMemberId || undefined,
        }
      : null,
  );
  const [crmRoomPickerOpen, setCrmRoomPickerOpen] = useState(false);
  const [crmSelectedRoomId, setCrmSelectedRoomId] = useState('');
  const crmConsumedRef = useRef<string>('');
  useEffect(() => {
    if (urlAction === 'registerTenant') {
      const signature = `${urlAction}:${urlReserveCustomerId}:${prefillName}:${prefillPhone}:${urlRoomId}`;
      if (crmConsumedRef.current !== signature) {
        crmConsumedRef.current = signature;
        const prefillPayload: CrmTenantPrefill = {
          reserveCustomerId: urlReserveCustomerId || undefined,
          prefillName: prefillName || undefined,
          prefillPhone: prefillPhone || undefined,
          channelDicId: urlChannelDicId || undefined,
          salesmanMemberId: urlSalesmanMemberId || undefined,
        };
        setCrmPrefillState(prefillPayload);
        if (urlRoomId) {
          setTenantModalState({
            open: true,
            mode: 'create',
            roomId: urlRoomId,
            crmPrefill: prefillPayload,
          });
        } else {
          setCrmRoomPickerOpen(true);
        }
      }
    }
  }, [urlAction, urlReserveCustomerId, prefillName, prefillPhone, urlChannelDicId, urlSalesmanMemberId, urlRoomId]);

  const [leaseState, setLeaseState] = useState<string>('');
  const [opFilter, setOpFilter] = useState<
    'ALL' | 'FROZEN' | 'DIRTY' | 'CONFIGURING' | 'TREAT_CHECKOUT' | 'TREAT_BARTER' | 'TREAT_SUBLEASE'
  >('ALL');
  const [storeFilter, setStoreFilter] = useState<string>('');
  const [keyword, setKeyword] = useState('');
  const [houseCodeInput, setHouseCodeInput] = useState('');
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [extFilters, setExtFilters] = useState<ExtendedRoomFilters>(INITIAL_EXTENDED_FILTERS);
  const [prefModalOpen, setPrefModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [frozenColCount, setFrozenColCount] = useState(2);
  const [rowDensity, setRowDensity] = useState<'COMPACT' | 'DEFAULT' | 'RELAXED'>('DEFAULT');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [wholeSortMode, setWholeSortMode] = useState<'address' | 'time'>('address');
  const [landlordStateFilter, setLandlordStateFilter] = useState<'ALL' | 'FULL_LEASED' | 'PARTIAL_VACANT' | 'FROZEN' | 'MINE'>('ALL');
  const [selectedRoomIds, setSelectedRoomIds] = useState<string[]>([]);
  const [batchPriceOpen, setBatchPriceOpen] = useState(false);
  const [batchPriceForm, setBatchPriceForm] = useState<{ mode: 'FIXED' | 'DELTA_AMOUNT' | 'DELTA_PCT'; value: string }>({
    mode: 'DELTA_AMOUNT',
    value: '',
  });
  const [viewModeByMode, setViewModeByMode] = useState<Record<string, 'grid' | 'table' | 'classic'>>({
    JOINT: 'table',
    WHOLE: 'table',
    CENTRALIZED: 'table',
  });
  const viewMode: 'grid' | 'table' | 'classic' = viewModeByMode[businessType] ?? 'table';
  const setViewMode = (next: 'grid' | 'table' | 'classic') =>
    setViewModeByMode((prev) => ({ ...prev, [businessType]: next }));
  const [selectedRoom, setSelectedRoom] = useState<RoomRow | null>(null);
  const [selectedRoomInitialTab, setSelectedRoomInitialTab] = useState<DetailTabKey | undefined>(undefined);
  const [selectedLandlordDetail, setSelectedLandlordDetail] = useState<{
    housingId: string;
    initialTab?: LandlordDetailTabKey;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(
    prefillName ? `已从私海客源自动带入意向租客「${prefillName}」，点击任意空房即可一键签约或下定` : null,
  );

  // QFT Property View States
  const [subView, setSubView] = useState<'rooms' | 'landlords'>('rooms');
  const [collapsedHousingIds, setCollapsedHousingIds] = useState<string[]>([]);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [batchMenuOpen, setBatchMenuOpen] = useState(false);
  const [roomActionMenu, setRoomActionMenu] = useState<{ room: RoomRow; x: number; y: number } | null>(null);
  const [landlordActionMenu, setLandlordActionMenu] = useState<{
    housingId: string;
    title: string;
    businessType: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
    storeId: string;
    storeName?: string;
    houseCode?: string;
    communityName?: string;
    doorNumber?: string;
    defaultPrice: string;
    roomCount: number;
    canTrash: boolean;
    housingSalesmanMemberId?: string | null;
    housingHelperMemberId?: string | null;
    housingButlerMemberId?: string | null;
    housingButlerName?: string | null;
    x: number;
    y: number;
  } | null>(null);
  const [tableSort, setTableSort] = useState<{
    field: '' | 'doorNumber' | 'area' | 'leaseTerm' | 'vacantDays';
    dir: 'asc' | 'desc';
  }>({ field: '', dir: 'asc' });
  const [tagEditRoom, setTagEditRoom] = useState<{ room: RoomRow; tagsText: string; saving: boolean } | null>(null);
  const [customViews, setCustomViews] = useState<
    Array<{ id: string; name: string; leaseState: string; opFilter: string; businessType: string }>
  >([]);
  const [newViewName, setNewViewName] = useState('');

  const baseColumns = businessType === 'WHOLE' ? QFT_WHOLE_COLUMNS : QFT_JOINT_COLUMNS;
  const viewCode = `ROOM_${businessType || 'JOINT'}`;
  const [columns, setColumns] = useState(baseColumns);
  const [columnModalOpen, setColumnModalOpen] = useState(false);

  const { data: savedViews } = useQuery({
    queryKey: ['views', profile?.companyId, viewCode],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{
            id: string;
            isDefault: boolean;
            rowHeight?: 'COMPACT' | 'DEFAULT' | 'RELAXED';
            filterConfig?: { frozenColCount?: number };
            columnConfig: typeof QFT_JOINT_COLUMNS;
          }>
        >(`/api/v1/views/${viewCode}`)
      ).data,
  });

  useEffect(() => {
    const def = savedViews?.find((v) => v.isDefault) || savedViews?.[0];
    if (def && Array.isArray(def.columnConfig) && def.columnConfig.length > 0) {
      const savedMap = new Map(def.columnConfig.map((c) => [c.key, c.visible]));
      setColumns(
        baseColumns.map((c) => ({
          ...c,
          visible: savedMap.has(c.key) ? Boolean(savedMap.get(c.key)) : c.visible,
        })),
      );
      if (def.rowHeight) setRowDensity(def.rowHeight);
      if (typeof def.filterConfig?.frozenColCount === 'number') {
        setFrozenColCount(Math.max(0, Math.min(5, def.filterConfig.frozenColCount)));
      }
    } else {
      setColumns(baseColumns);
    }
  }, [savedViews, businessType, baseColumns]);

  // M4 Modals: Landlord Registration/Edit, Tenant Registration/Edit, Butler Assign, Batch Salesman, Store/Group Transfer
  const [modalError, setModalError] = useState<string | null>(null);
  const [deleteHousingTarget, setDeleteHousingTarget] = useState<{ housingId: string; title: string } | null>(null);
  const [deleteRoomTarget, setDeleteRoomTarget] = useState<RoomRow | null>(null);
  const [deletingTarget, setDeletingTarget] = useState(false);

  const [landlordModalState, setLandlordModalState] = useState<{
    open: boolean;
    mode: 'create' | 'edit' | 'perfect';
    housingId?: string;
    defaultBusinessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  }>({ open: false, mode: 'create' });

  const [tenantModalState, setTenantModalState] = useState<{
    open: boolean;
    mode: 'create' | 'edit' | 'perfect';
    roomId?: string;
    contractId?: string;
    crmPrefill?: CrmTenantPrefill | null;
  }>({ open: false, mode: 'create' });

  const [butlerModalState, setButlerModalState] = useState<{
    open: boolean;
    mode: 'HOUSING_BUTLER' | 'ROOM_BUTLER';
    target: ButlerAssignTarget | null;
  }>({ open: false, mode: 'HOUSING_BUTLER', target: null });

  const [batchSalesmanOpen, setBatchSalesmanOpen] = useState(false);
  const [batchSalesmanInit, setBatchSalesmanInit] = useState<{
    oldSalesmanId?: string;
    side: 'LANDLORD' | 'ROOM' | 'BOTH';
  }>({ side: 'LANDLORD' });
  const [singleStaffTarget, setSingleStaffTarget] = useState<SingleStaffTarget | null>(null);
  const [transferStoreOpen, setTransferStoreOpen] = useState(false);
  const [transferStorePreselectedIds, setTransferStorePreselectedIds] = useState<string[]>([]);
  const [transferStoreDefaultStoreId, setTransferStoreDefaultStoreId] = useState<string>('');

  const [billModalRoom, setBillModalRoom] = useState<RoomRow | null>(null);
  const [billForm, setBillForm] = useState({
    counterpartyName: '',
    amount: '',
    remark: '',
  });

  const [checkoutRoom, setCheckoutRoom] = useState<RoomRow | null>(null);
  const [checkoutDate, setCheckoutDate] = useState(new Date().toISOString().slice(0, 10));
  const [checkoutTypeCode, setCheckoutTypeCode] = useState('normal_expire');
  const [checkoutAdjustments, setCheckoutAdjustments] = useState<Array<{ label: string; direction: 'DEDUCT' | 'REFUND'; amount: string }>>([]);
  const [checkoutStep, setCheckoutStep] = useState<1 | 2>(1);
  const [checkoutBank, setCheckoutBank] = useState({ accountName: '', bankName: '中国工商银行', accountNo: '' });

  // Additional QFT Room Drawer Modals
  const [depositModalRoom, setDepositModalRoom] = useState<RoomRow | null>(null);
  const [depositForm, setDepositForm] = useState({
    counterpartyName: prefillName || '',
    counterpartyPhone: prefillPhone || '',
    depositAmount: '',
    expectedMoveInDate: new Date().toISOString().slice(0, 10),
    remark: '',
  });

  const [refundDepositRoom, setRefundDepositRoom] = useState<RoomRow | null>(null);
  const [refundDepositForm, setRefundDepositForm] = useState({
    refundAmount: '',
    reason: '租客协商退定释放房源',
    refundAccountName: '',
    refundBankName: '中国工商银行',
    refundAccountNo: '',
  });

  const [renewModalRoom, setRenewModalRoom] = useState<RoomRow | null>(null);
  const [renewForm, setRenewForm] = useState({
    newContractEnd: `${new Date().getFullYear() + 1}${new Date().toISOString().slice(4, 10)}`,
    newRentPrice: '2800.00',
    newDepositMoney: '2800.00',
    paymentMethodCode: 'monthly',
    freeRentDays: 0,
  });

  const [extendModalRoom, setExtendModalRoom] = useState<RoomRow | null>(null);
  const [extendForm, setExtendForm] = useState({
    newContractEnd: `${new Date().getFullYear() + 1}${new Date().toISOString().slice(4, 10)}`,
    extendRentPrice: '2800.00',
    remark: '到期延住顺延',
  });

  const [couponModalRoom, setCouponModalRoom] = useState<RoomRow | null>(null);
  const [couponForm, setCouponForm] = useState({
    couponName: '',
    couponType: 'CASH' as 'CASH' | 'FIRST_MONTH',
    amount: '',
    reason: '',
  });

  const [editRoomTarget, setEditRoomTarget] = useState<RoomRow | null>(null);
  const [editRoomForm, setEditRoomForm] = useState({
    pricingAmount: '',
    lowPriceAmount: '',
  });

  const [addRoomHousing, setAddRoomHousing] = useState<{
    housingId: string;
    title: string;
    businessType?: 'CENTRALIZED' | 'WHOLE' | 'JOINT';
  } | null>(null);
  const [addRoomForm, setAddRoomForm] = useState({
    roomNumber: 'D室',
    pricingAmount: '2500.00',
    floorNumber: 3,
    roomTypeName: '',
  });

  const [deliveryModalRoom, setDeliveryModalRoom] = useState<RoomRow | null>(null);
  const [deliveryDraft, setDeliveryDraft] = useState<
    Array<{ itemCode: string; itemName: string; quantity: number; unitValue: string; condition: string; isVerified: boolean }>
  >([]);

  const [workOrderModal, setWorkOrderModal] = useState<{ room: RoomRow; kind: 'REPAIR' | 'CLEANING' } | null>(null);
  const [woForm, setWoForm] = useState({
    description: '',
    responsibility: 'COMPANY' as 'COMPANY' | 'TENANT' | 'LANDLORD' | 'THIRD_PARTY',
    directEnterRepair: true,
    collectCost: '0.00',
    partsCost: '0.00',
  });

  const [exchangeModalRoom, setExchangeModalRoom] = useState<RoomRow | null>(null);
  const [exchangeForm, setExchangeForm] = useState({
    targetRoomId: '',
    exchangeDate: new Date().toISOString().slice(0, 10),
    mode: 'RE_SIGN' as 'RE_SIGN' | 'ORIGINAL_TERMS',
    newRentPrice: '2800.00',
    newDepositMoney: '2800.00',
    paymentMethodCode: 'monthly',
    serviceFee: '0.00',
  });

  const [subleaseModalRoom, setSubleaseModalRoom] = useState<RoomRow | null>(null);
  const [subleaseForm, setSubleaseForm] = useState({
    subleaseDate: new Date().toISOString().slice(0, 10),
    markOnly: true,
    newTenantName: '',
    newTenantPhone: '',
  });

  const [billsModalRoom, setBillsModalRoom] = useState<RoomRow | null>(null);

  const queryParams = new URLSearchParams({ pageSize: '100' });
  if (businessType) queryParams.set('businessType', businessType);
  if (leaseState && leaseState !== 'UNLEASED') queryParams.set('leaseState', leaseState);
  if (opFilter !== 'ALL') queryParams.set('subState', opFilter);
  if (storeFilter) queryParams.set('storeId', storeFilter);
  const mergedKw = [keyword.trim(), houseCodeInput.trim()].filter(Boolean).join(' ');
  if (mergedKw) queryParams.set('keyword', mergedKw);
  if (extFilters.searchValue.trim()) {
    queryParams.set('searchField', extFilters.searchField);
    queryParams.set('searchValue', extFilters.searchValue.trim());
  }
  if (extFilters.staffMemberId) {
    queryParams.set('staffRole', extFilters.staffRole);
    queryParams.set('staffMemberId', extFilters.staffMemberId);
  }
  if (extFilters.decorationState) queryParams.set('decorationState', extFilters.decorationState);
  if (extFilters.minPrice.trim()) queryParams.set('minPrice', extFilters.minPrice.trim());
  if (extFilters.maxPrice.trim()) queryParams.set('maxPrice', extFilters.maxPrice.trim());
  if (extFilters.minFloorPrice.trim()) queryParams.set('minFloorPrice', extFilters.minFloorPrice.trim());
  if (extFilters.maxFloorPrice.trim()) queryParams.set('maxFloorPrice', extFilters.maxFloorPrice.trim());
  if (extFilters.orientation.trim()) queryParams.set('orientation', extFilters.orientation.trim());
  if (extFilters.minFloor.trim()) queryParams.set('minFloor', extFilters.minFloor.trim());
  if (extFilters.maxFloor.trim()) queryParams.set('maxFloor', extFilters.maxFloor.trim());
  if (extFilters.minArea.trim()) queryParams.set('minArea', extFilters.minArea.trim());
  if (extFilters.maxArea.trim()) queryParams.set('maxArea', extFilters.maxArea.trim());
  if (extFilters.houseTag.trim()) queryParams.set('houseTag', extFilters.houseTag.trim());
  if (extFilters.minVacantDays.trim()) queryParams.set('minVacantDays', extFilters.minVacantDays.trim());
  if (extFilters.salesmanMemberId) queryParams.set('salesmanMemberId', extFilters.salesmanMemberId);
  if (extFilters.butlerMemberId) queryParams.set('butlerMemberId', extFilters.butlerMemberId);
  if (extFilters.hasPrivateBath) queryParams.set('hasPrivateBath', 'true');
  if (extFilters.hasBalcony) queryParams.set('hasBalcony', 'true');
  if (extFilters.hasAirConditioner) queryParams.set('hasAirConditioner', 'true');
  if (extFilters.hasSmartLock) queryParams.set('hasSmartLock', 'true');
  if (extFilters.hasSmartMeter) queryParams.set('hasSmartMeter', 'true');
  if (extFilters.onlyDirty) queryParams.set('onlyDirty', 'true');
  if (extFilters.onlyFrozen) queryParams.set('onlyFrozen', 'true');
  if (extFilters.onlyConfiguring) queryParams.set('onlyConfiguring', 'true');
  if (extFilters.onlyExpired) queryParams.set('onlyExpired', 'true');
  if (extFilters.burnHouseOnly) queryParams.set('burnHouseOnly', 'true');
  if (extFilters.onlyWegArrears) queryParams.set('onlyWegArrears', 'true');

  const hasExtendedFilters = Boolean(
    houseCodeInput.trim() ||
      extFilters.searchValue.trim() ||
      extFilters.staffMemberId ||
      extFilters.decorationState ||
      extFilters.minPrice ||
      extFilters.maxPrice ||
      extFilters.minFloorPrice ||
      extFilters.maxFloorPrice ||
      extFilters.orientation ||
      extFilters.minFloor ||
      extFilters.maxFloor ||
      extFilters.minArea ||
      extFilters.maxArea ||
      extFilters.roomTypeName ||
      extFilters.houseTag ||
      extFilters.minVacantDays ||
      extFilters.salesmanMemberId ||
      extFilters.butlerMemberId ||
      extFilters.hasPrivateBath ||
      extFilters.hasBalcony ||
      extFilters.hasAirConditioner ||
      extFilters.hasSmartLock ||
      extFilters.hasSmartMeter ||
      extFilters.onlyDirty ||
      extFilters.onlyFrozen ||
      extFilters.onlyConfiguring ||
      extFilters.onlyExpired ||
      extFilters.burnHouseOnly ||
      extFilters.onlyWegArrears,
  );

  const statsParams = new URLSearchParams();
  if (businessType) statsParams.set('businessType', businessType);
  if (storeFilter) statsParams.set('storeId', storeFilter);

  const { data: roomsRaw, isLoading } = useQuery({
    queryKey: ['rooms', profile?.companyId, queryParams.toString()],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<RoomRow[]>(`/api/v1/rooms?${queryParams.toString()}`)).data,
  });

  const rooms = useMemo(() => {
    const base = [...(roomsRaw || [])];
    const rtKw = extFilters.roomTypeName.trim().toLowerCase();
    let list = rtKw ? base.filter((r) => (r.roomTypeName || '').toLowerCase().includes(rtKw)) : base;
    if (leaseState === 'UNLEASED') {
      list = list.filter((r) => r.leaseState === 'VACANT' || r.leaseState === 'RESERVED');
    }
    if (extFilters.searchValue.trim() && (extFilters.searchField === 'tenantName' || extFilters.searchField === 'tenantPhone')) {
      const sv = extFilters.searchValue.trim().toLowerCase();
      list = list.filter((r) =>
        `${r.activeTenantNameMasked || ''} ${r.activeTenantPhoneMasked || ''}`.toLowerCase().includes(sv),
      );
    }
    if (businessType === 'WHOLE' && viewMode === 'grid' && wholeSortMode === 'time') {
      return [...list].sort((a, b) => b.vacantDays - a.vacantDays);
    }
    if (viewMode === 'table' && tableSort.field) {
      const mul = tableSort.dir === 'asc' ? 1 : -1;
      return [...list].sort((a, b) => {
        if (tableSort.field === 'doorNumber') {
          return (a.doorNumber || '').localeCompare(b.doorNumber || '', 'zh-CN', { numeric: true }) * mul;
        }
        if (tableSort.field === 'area') {
          const aa = Number(a.totalAreaSqm || a.insideAreaSqm || 0);
          const bb = Number(b.totalAreaSqm || b.insideAreaSqm || 0);
          return (aa - bb) * mul;
        }
        if (tableSort.field === 'leaseTerm') {
          return (a.activeContractEnd || '').localeCompare(b.activeContractEnd || '') * mul;
        }
        if (tableSort.field === 'vacantDays') {
          const av = a.leaseState === 'VACANT' ? a.vacantDays : 0;
          const bv = b.leaseState === 'VACANT' ? b.vacantDays : 0;
          return (av - bv) * mul;
        }
        return 0;
      });
    }
    return list;
  }, [roomsRaw, leaseState, extFilters.roomTypeName, extFilters.searchField, extFilters.searchValue, businessType, viewMode, wholeSortMode, tableSort]);

  const pagedRooms = useMemo(() => {
    const start = (page - 1) * pageSize;
    return rooms.slice(start, start + pageSize);
  }, [rooms, page, pageSize]);

  const { data: roomDetail } = useQuery({
    queryKey: ['room-detail', selectedRoom?.id],
    enabled: Boolean(profile && selectedRoom),
    queryFn: async () => (await apiRequest<RoomDetailData>(`/api/v1/rooms/${selectedRoom!.id}`)).data,
  });

  // Keep selectedRoom fresh after mutations
  useEffect(() => {
    if (selectedRoom && roomsRaw) {
      const fresh = roomsRaw.find((r) => r.id === selectedRoom.id);
      if (fresh) setSelectedRoom(fresh);
    }
  }, [roomsRaw, selectedRoom]);

  const groupedHousings = useMemo(() => {
    const groups = new Map<
      string,
      { housingId: string; title: string; subtitle: string; businessType: string; rooms: RoomRow[] }
    >();
    for (const r of rooms) {
      const existing = groups.get(r.housingId);
      if (existing) {
        existing.rooms.push(r);
      } else {
        groups.set(r.housingId, {
          housingId: r.housingId,
          title: `${r.communityName || '未命名小区'} · ${r.doorNumber || ''}`,
          subtitle: `${r.storeName || ''} · ${r.houseCode} · ${BUSINESS_TYPE_LABELS[r.businessType] || r.businessType}`,
          businessType: r.businessType,
          rooms: [r],
        });
      }
    }
    return Array.from(groups.values());
  }, [rooms]);

  const { data: stats } = useQuery({
    queryKey: ['room-stats', profile?.companyId, businessType, storeFilter],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<RoomStats>(`/api/v1/rooms/statistics?${statsParams.toString()}`)).data,
  });

  const { data: orgTree } = useQuery({
    queryKey: ['org-tree', profile?.companyId],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<OrgTreeNode[]>('/api/v1/org/tree')).data,
  });
  const flattenedOrg = useMemo(() => flattenOrgTree(orgTree ?? []), [orgTree]);
  const stores = flattenedOrg.stores;
  const orgMembers = flattenedOrg.members;
  const memberFilterOptions: SearchableOption[] = useMemo(
    () =>
      orgMembers.map((m) => ({
        value: m.id,
        label: m.displayName,
        subLabel: m.storeName,
        keywords: `${m.displayName} ${m.storeName}`,
      })),
    [orgMembers],
  );

  const { data: feeSubjects } = useQuery({
    queryKey: ['fee-subjects', profile?.companyId],
    enabled: Boolean(profile && billModalRoom),
    retry: false,
    queryFn: async () => {
      try {
        return (await apiRequest<{ id: string; groupCode: string; subjectCode: string; subjectName: string }[]>('/api/v1/finance/fee-subjects')).data;
      } catch {
        return [];
      }
    },
  });

  // Lookup active contract for drawer & inline card/row actions (checkout / exchange / sublease / renew / extend)
  const needsContract =
    Boolean(selectedRoom && (selectedRoom.leaseState === 'LEASED' || selectedRoom.leaseState === 'EXPIRED')) ||
    Boolean(checkoutRoom || renewModalRoom || extendModalRoom || exchangeModalRoom || subleaseModalRoom);
  const { data: tenantContracts } = useQuery({
    queryKey: ['room-active-contract', profile?.companyId, selectedRoom?.id, checkoutRoom?.id, renewModalRoom?.id],
    enabled: Boolean(profile && needsContract),
    queryFn: async () =>
      (
        await apiRequest<
          {
            id: string;
            contractNo: string;
            contractStatus: string;
            contractEnd: string;
            rentPrice: string;
            depositMoney: string;
            version: number;
            counterpartyNameSnapshot: string;
            propertyAddressSnapshot: string;
            roomNumberSnapshot: string | null;
          }[]
        >('/api/v1/contracts?rentType=TENANT_RECEIVABLE&pageSize=100')
      ).data,
  });

  const activeTargetRoom = checkoutRoom || renewModalRoom || extendModalRoom || exchangeModalRoom || subleaseModalRoom || selectedRoom;
  const matchedContract = useMemo(() => {
    if (!activeTargetRoom || !tenantContracts) return null;
    return (
      tenantContracts.find(
        (c) =>
          (c.contractStatus === 'ACTIVE' || c.contractStatus === 'CHECKING_OUT' || c.contractStatus === 'PENDING_AFTER_AUDIT') &&
          c.roomNumberSnapshot === activeTargetRoom.roomNumber &&
          c.propertyAddressSnapshot.includes(activeTargetRoom.communityName || ''),
      ) ||
      tenantContracts.find((c) => c.roomNumberSnapshot === activeTargetRoom.roomNumber) ||
      tenantContracts[0] ||
      null
    );
  }, [activeTargetRoom, tenantContracts]);

  const { data: deliveryAssetsData } = useQuery({
    queryKey: ['room-delivery-assets', deliveryModalRoom?.id],
    enabled: Boolean(profile && deliveryModalRoom),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{ itemCode: string; itemName: string; quantity: number; unitValue: string | null; condition: string; isVerified: boolean }>
        >(`/api/v1/rooms/${deliveryModalRoom!.id}/delivery-assets`)
      ).data,
  });

  useEffect(() => {
    if (deliveryModalRoom && deliveryAssetsData) {
      setDeliveryDraft(
        deliveryAssetsData.map((d) => ({
          itemCode: d.itemCode,
          itemName: d.itemName,
          quantity: d.quantity,
          unitValue: d.unitValue || '0.00',
          condition: d.condition,
          isVerified: d.isVerified,
        })),
      );
    }
  }, [deliveryModalRoom, deliveryAssetsData]);

  const { data: roomBillsData } = useQuery({
    queryKey: ['room-drawer-bills', profile?.companyId, billsModalRoom?.id],
    enabled: Boolean(profile && billsModalRoom),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{ id: string; billCode: string; billTerm: string | null; propertyAddressSnapshot: string | null; tradeDate: string; receivableAmount: string; debtAmount: string; billStatus: string }>
        >('/api/v1/finance/bills?pageSize=100')
      ).data,
  });

  const filteredRoomBills = useMemo(() => {
    if (!billsModalRoom || !roomBillsData) return [];
    const matched = roomBillsData.filter(
      (b) =>
        b.propertyAddressSnapshot?.includes(billsModalRoom.roomNumber) &&
        (!billsModalRoom.communityName || b.propertyAddressSnapshot?.includes(billsModalRoom.communityName)),
    );
    return matched.length > 0 ? matched : roomBillsData.slice(0, 5);
  }, [billsModalRoom, roomBillsData]);

  const { data: checkoutPreview } = useQuery({
    queryKey: ['room-checkout-preview', matchedContract?.id, checkoutDate],
    enabled: Boolean(checkoutRoom && matchedContract),
    queryFn: async () =>
      (
        await apiRequest<{
          depositHeld: string;
          proratedRentAmount: string;
          unpaidBillsTotal: string;
          netRefundOrCollect: string;
          unpaidBills?: Array<{ id: string; billCode: string; debtAmount: string }>;
          latestWechatCheckout?: {
            id: string;
            expectedDate: string;
            refundAccountName: string | null;
            refundBankName: string | null;
            refundAccountMasked: string | null;
          } | null;
          checkoutAuditRequired?: boolean;
        }>(`/api/v1/contracts/${matchedContract!.id}/checkout-preview?actualCheckoutDate=${checkoutDate}`)
      ).data,
  });

  const refreshRooms = async () => {
    await queryClient.invalidateQueries({ queryKey: ['rooms'] });
    await queryClient.invalidateQueries({ queryKey: ['room-stats'] });
    await queryClient.invalidateQueries({ queryKey: ['room-detail'] });
    await queryClient.invalidateQueries({ queryKey: ['room-profile'] });
    await queryClient.invalidateQueries({ queryKey: ['room-active-contract'] });
    await queryClient.invalidateQueries({ queryKey: ['landlord-detail'] });
    await queryClient.invalidateQueries({ queryKey: ['approvals'] });
  };

  const toggleFlag = async (room: RoomRow, field: 'isDirty' | 'isConfiguring' | 'isFrozen') => {
    setActionError(null);
    setStatusNotice(null);
    try {
      await apiRequest(`/api/v1/rooms/${room.id}/operational-flags`, {
        method: 'POST',
        body: { [field]: !room[field], version: room.version },
      });
      await refreshRooms();
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const saveColumnsPreference = async () => {
    const existing = savedViews?.[0];
    const payload = {
      scope: 'PERSONAL',
      viewName: '默认房态列',
      isDefault: true,
      rowHeight: rowDensity,
      filterConfig: { frozenColCount },
      columnConfig: columns,
    };
    if (existing) {
      await apiRequest(`/api/v1/views/${viewCode}/${existing.id}`, {
        method: 'PUT',
        body: payload,
      });
    } else {
      await apiRequest(`/api/v1/views/${viewCode}`, {
        method: 'POST',
        body: payload,
      });
    }
    setColumnModalOpen(false);
    setStatusNotice(`已保存列显示、前 ${frozenColCount} 列冻结及行高配置`);
    await queryClient.invalidateQueries({ queryKey: ['views'] });
  };

  const resetAllFilters = () => {
    setLeaseState('');
    setOpFilter('ALL');
    setLandlordStateFilter('ALL');
    setStoreFilter('');
    setKeyword('');
    setHouseCodeInput('');
    setExtFilters(INITIAL_EXTENDED_FILTERS);
    setPage(1);
  };

  const handleQuickBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!billModalRoom) return;
    const subj = feeSubjects?.find((s) => s.groupCode === '104' || s.subjectCode === 'electricity_fee') || feeSubjects?.[0];
    if (!subj) return;
    setModalError(null);
    try {
      await apiRequest('/api/v1/finance/bills', {
        method: 'POST',
        withIdempotency: true,
        body: {
          storeId: billModalRoom.storeId,
          housingId: billModalRoom.housingId,
          roomId: billModalRoom.id,
          tradeDirection: 'RECEIVABLE',
          sourceType: 'MANUAL_ENTRY',
          counterpartyType: 'TENANT',
          counterpartyName: billForm.counterpartyName.trim() || billModalRoom.activeTenantNameMasked || '房间账单对象',
          tradeDate: new Date().toISOString().slice(0, 10),
          items: [
            {
              feeSubjectId: subj.id,
              itemTradeDate: new Date().toISOString().slice(0, 10),
              amount: normalizeMoneyInput(billForm.amount),
              costBearingParty: 'TENANT',
              remark: billForm.remark.trim(),
            },
          ],
        },
      });
      setBillModalRoom(null);
      setStatusNotice('已为房间生成快速应收/欠费账单');
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmRoomCheckout = async () => {
    if (!matchedContract) return;
    setModalError(null);
    try {
      const res = await apiRequest<{ contractStatus: string }>(`/api/v1/contracts/${matchedContract.id}/checkout`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          actualCheckoutDate: checkoutDate,
          checkoutTypeCode,
          refundAccountName: checkoutBank.accountName || matchedContract.counterpartyNameSnapshot,
          refundBankName: checkoutBank.bankName || null,
          refundAccountNo: checkoutBank.accountNo || null,
          adjustments: checkoutAdjustments
            .filter((a) => a.label.trim() && Number(a.amount) > 0)
            .map((a) => ({ label: a.label.trim(), direction: a.direction, amount: normalizeMoneyInput(a.amount) })),
          version: matchedContract.version,
        },
      });
      setCheckoutRoom(null);
      setCheckoutStep(1);
      setCheckoutAdjustments([]);
      setSelectedRoom(null);
      setStatusNotice(
        res.data.contractStatus === 'CHECKING_OUT'
          ? '已提交退房审批单（房间已标注“待退房”），审批通过后将自动结清并释放房源'
          : '已完成退房结算、冻结旧门锁密码并释放房间为空置脏房',
      );
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleRegisterDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!depositModalRoom) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/rooms/${depositModalRoom.id}/register-deposit`, {
        method: 'POST',
        body: {
          ...depositForm,
          depositAmount: normalizeMoneyInput(depositForm.depositAmount),
        },
      });
      setDepositModalRoom(null);
      setStatusNotice('已完成定金登记与房间锁定，并同步推送财务应收定金单及定金登记审批');
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleRefundDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundDepositRoom) return;
    setModalError(null);
    try {
      const res = await apiRequest<{ mode: 'PENDING_APPROVAL' | 'DIRECT_REFUNDED'; approvalId?: string | null }>(
        `/api/v1/rooms/${refundDepositRoom.id}/refund-deposit`,
        {
          method: 'POST',
          body: {
            refundAmount: normalizeMoneyInput(refundDepositForm.refundAmount),
            reason: refundDepositForm.reason,
            refundAccountName: refundDepositForm.refundAccountName || undefined,
            refundBankName: refundDepositForm.refundBankName || undefined,
            refundAccountNo: refundDepositForm.refundAccountNo || undefined,
          },
        },
      );
      setRefundDepositRoom(null);
      setSelectedRoom(null);
      setStatusNotice(
        res.data.mode === 'PENDING_APPROVAL'
          ? '已提交退定金审批单，请在「审批中心」通过后自动作废定金单并释放空房'
          : '已确认退定并释放房源为空置可租态',
      );
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleSaveDeliveryAssets = async (e: React.FormEvent, submitApproval = false) => {
    e.preventDefault();
    if (!deliveryModalRoom) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/rooms/${deliveryModalRoom.id}/delivery-assets`, {
        method: 'PUT',
        body: {
          items: deliveryDraft.map((item) => ({
            ...item,
            unitValue: normalizeMoneyInput(item.unitValue, '0.00'),
          })),
        },
      });
      if (submitApproval) {
        await apiRequest(`/api/v1/rooms/${deliveryModalRoom.id}/submit-delivery-approval`, { method: 'POST' });
        setStatusNotice('已保存房屋交割清单并提交「交割单审批」');
      } else {
        setStatusNotice('已保存房屋物品交割清单并实时留存核验记录');
      }
      setDeliveryModalRoom(null);
      await queryClient.invalidateQueries({ queryKey: ['room-delivery-assets'] });
      await queryClient.invalidateQueries({ queryKey: ['approvals'] });
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleCreateRoomWorkOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workOrderModal) return;
    setModalError(null);
    try {
      await apiRequest('/api/v1/work-orders', {
        method: 'POST',
        body: {
          storeId: workOrderModal.room.storeId,
          roomId: workOrderModal.room.id,
          kind: workOrderModal.kind,
          source: 'PC',
          description: woForm.description.trim(),
          directEnterRepair: woForm.directEnterRepair,
          responsibility: woForm.responsibility,
          collectCost: normalizeMoneyInput(woForm.collectCost, '0.00'),
          partsCost: normalizeMoneyInput(woForm.partsCost, '0.00'),
        },
      });
      setWorkOrderModal(null);
      setStatusNotice('已创建租后工单，可前往“维修保洁”模块跟踪派单完工与财务入账');
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmExchange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matchedContract || !exchangeForm.targetRoomId) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/contracts/${matchedContract.id}/exchange`, {
        method: 'POST',
        body: {
          targetRoomId: exchangeForm.targetRoomId,
          exchangeDate: exchangeForm.exchangeDate,
          mode: exchangeForm.mode,
          newRentPrice:
            exchangeForm.mode === 'ORIGINAL_TERMS'
              ? matchedContract.rentPrice
              : normalizeMoneyInput(exchangeForm.newRentPrice),
          newDepositMoney:
            exchangeForm.mode === 'ORIGINAL_TERMS'
              ? matchedContract.depositMoney
              : normalizeMoneyInput(exchangeForm.newDepositMoney),
          paymentMethodCode: exchangeForm.paymentMethodCode,
          serviceFee: normalizeMoneyInput(exchangeForm.serviceFee, '0.00'),
          version: matchedContract.version,
        },
      });
      setExchangeModalRoom(null);
      setSelectedRoom(null);
      setStatusNotice(
        exchangeForm.mode === 'ORIGINAL_TERMS'
          ? '已完成原条件换房迁移并重设新房门锁密码'
          : '已完成换房重签，原房释放为空置脏房且新房自动置为在租中',
      );
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmSublease = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matchedContract) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/contracts/${matchedContract.id}/sublease`, {
        method: 'POST',
        body: {
          ...subleaseForm,
          newRentPrice: subleaseModalRoom?.pricingAmount,
          newDepositMoney: subleaseModalRoom?.pricingAmount,
          version: matchedContract.version,
        },
      });
      setSubleaseModalRoom(null);
      setSelectedRoom(null);
      setStatusNotice(subleaseForm.markOnly ? '已为房间标注“待转租”控制状态' : '已完成转租承接换签');
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matchedContract || !renewModalRoom) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/contracts/${matchedContract.id}/renew`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          newContractEnd: renewForm.newContractEnd,
          newRentPrice: normalizeMoneyInput(renewForm.newRentPrice),
          newDepositMoney: normalizeMoneyInput(renewForm.newDepositMoney),
          paymentMethodCode: renewForm.paymentMethodCode,
          freeRentDays: Number(renewForm.freeRentDays || 0),
          version: matchedContract.version,
        },
      });
      setRenewModalRoom(null);
      setStatusNotice(`合同 ${matchedContract.contractNo} 已续约至 ${renewForm.newContractEnd}`);
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmExtend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matchedContract) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/contracts/${matchedContract.id}/extend`, {
        method: 'POST',
        body: {
          newContractEnd: extendForm.newContractEnd,
          extendRentPrice: normalizeMoneyInput(extendForm.extendRentPrice),
          remark: extendForm.remark || undefined,
          version: matchedContract.version,
        },
      });
      setExtendModalRoom(null);
      setStatusNotice(`合同 ${matchedContract.contractNo} 已延期至 ${extendForm.newContractEnd}（智能门锁同步顺延）`);
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleGrantCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!couponModalRoom) return;
    setModalError(null);
    try {
      const res = await apiRequest<{ approvalId: string; approvalNo: string }>(`/api/v1/rooms/${couponModalRoom.id}/coupons`, {
        method: 'POST',
        body: {
          roomId: couponModalRoom.id,
          contractId: matchedContract?.id || null,
          couponName: couponForm.couponName.trim(),
          couponType: couponForm.couponType,
          amount: normalizeMoneyInput(couponForm.amount),
          reason: couponForm.reason.trim() || undefined,
        },
      });
      setCouponModalRoom(null);
      setStatusNotice(`已提交租金代金券审批单 (${res.data.approvalNo})，审批通过后可直抵租金账单`);
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleUpdateRoomPrice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editRoomTarget) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/rooms/${editRoomTarget.id}`, {
        method: 'PATCH',
        body: {
          pricingAmount: normalizeMoneyInput(editRoomForm.pricingAmount),
          lowPriceAmount: editRoomForm.lowPriceAmount.trim() ? normalizeMoneyInput(editRoomForm.lowPriceAmount) : null,
          version: editRoomTarget.version,
        },
      });
      setEditRoomTarget(null);
      setStatusNotice('已更新房间对外挂牌月租与低价标价');
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleAddRoomToHousing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addRoomHousing) return;
    setModalError(null);
    try {
      await apiRequest('/api/v1/rooms', {
        method: 'POST',
        body: {
          housingId: addRoomHousing.housingId,
          roomNumber: addRoomForm.roomNumber.trim(),
          pricingAmount: normalizeMoneyInput(addRoomForm.pricingAmount),
          floorNumber: Number(addRoomForm.floorNumber || 1),
          ...(addRoomForm.roomTypeName.trim() ? { roomTypeName: addRoomForm.roomTypeName.trim() } : {}),
        },
      });
      setAddRoomHousing(null);
      setStatusNotice(`已在「${addRoomHousing.title}」新增子房间 ${addRoomForm.roomNumber}`);
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleRemoteDeviceCmd = async (deviceId: string, commandType: 'UNLOCK' | 'POWER_OFF' | 'POWER_ON') => {
    setActionError(null);
    try {
      await apiRequest(`/api/v1/iot/devices/${deviceId}/commands`, {
        method: 'POST',
        body: { commandType },
      });
      setStatusNotice(
        commandType === 'UNLOCK' ? '已下发门锁一次性远程开锁指令' : commandType === 'POWER_OFF' ? '已远程断电拉闸' : '已远程通电合闸',
      );
      await queryClient.invalidateQueries({ queryKey: ['room-detail'] });
      await queryClient.invalidateQueries({ queryKey: ['room-profile'] });
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const confirmSoftDeleteHousing = async () => {
    if (!deleteHousingTarget) return;
    setModalError(null);
    setDeletingTarget(true);
    try {
      await apiRequest(`/api/v1/housings/${deleteHousingTarget.housingId}/soft-delete`, { method: 'POST' });
      setStatusNotice('已将该套房源移入回收站并释放配额，可在“设置 → 房源回收站”一键恢复');
      setDeleteHousingTarget(null);
      setSelectedRoom(null);
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeletingTarget(false);
    }
  };

  const confirmSoftDeleteRoom = async () => {
    if (!deleteRoomTarget) return;
    setModalError(null);
    setDeletingTarget(true);
    try {
      await apiRequest(`/api/v1/rooms/${deleteRoomTarget.id}/soft-delete`, { method: 'POST' });
      setStatusNotice(
        `已将房间 ${deleteRoomTarget.houseCode}·${deleteRoomTarget.roomNumber} 移入回收站并释放配额，可在“设置 → 房源回收站”一键恢复`,
      );
      setDeleteRoomTarget(null);
      setSelectedRoom(null);
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeletingTarget(false);
    }
  };

  const renderModalError = () =>
    modalError ? (
      <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
    ) : null;

  const savedViewsStorageKey = `mw_qft_prop_views_${profile?.companyId || 'default'}`;

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(savedViewsStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as typeof customViews;
        if (Array.isArray(parsed)) setCustomViews(parsed);
      }
    } catch {
      // ignore
    }
  }, [savedViewsStorageKey]);

  useEffect(() => {
    const closeAll = () => {
      setViewMenuOpen(false);
      setBatchMenuOpen(false);
      setRoomActionMenu(null);
      setLandlordActionMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeAll();
    };
    window.addEventListener('click', closeAll);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', closeAll);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const toggleTableSort = (field: 'doorNumber' | 'area' | 'leaseTerm' | 'vacantDays') => {
    setTableSort((prev) =>
      prev.field === field
        ? { field, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { field, dir: 'asc' },
    );
  };

  const saveRoomTags = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tagEditRoom) return;
    setTagEditRoom((prev) => (prev ? { ...prev, saving: true } : null));
    try {
      const tags = tagEditRoom.tagsText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await apiRequest(`/api/v1/rooms/${tagEditRoom.room.id}`, {
        method: 'PATCH',
        body: { houseTags: tags, version: tagEditRoom.room.version },
      });
      setTagEditRoom(null);
      setStatusNotice('已更新房源特色标签');
      await refreshRooms();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '更新特色标签失败');
      setTagEditRoom((prev) => (prev ? { ...prev, saving: false } : null));
    }
  };

  const toggleCollapseHousing = (housingId: string) => {
    setCollapsedHousingIds((prev) =>
      prev.includes(housingId) ? prev.filter((id) => id !== housingId) : [...prev, housingId],
    );
  };

  const saveCurrentFilterView = () => {
    const label = newViewName.trim() || `自定义视图 ${customViews.length + 1}`;
    const next = [
      ...customViews,
      { id: `${Date.now()}`, name: label, leaseState, opFilter, businessType },
    ];
    setCustomViews(next);
    setNewViewName('');
    try {
      window.localStorage.setItem(savedViewsStorageKey, JSON.stringify(next));
    } catch {
      // ignore
    }
    setStatusNotice(`已保存常用筛选视图「${label}」`);
  };

  const deleteCustomView = (id: string) => {
    const next = customViews.filter((v) => v.id !== id);
    setCustomViews(next);
    try {
      window.localStorage.setItem(savedViewsStorageKey, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleBatchPricing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedRoomIds.length === 0) return;
    setModalError(null);
    const val = normalizeMoneyInput(batchPriceForm.value);
    try {
      const res = await apiRequest<{ updatedCount: number }>('/api/v1/rooms/batch-pricing', {
        method: 'POST',
        body: {
          roomIds: selectedRoomIds,
          mode: batchPriceForm.mode,
          value: val,
        },
      });
      setBatchPriceOpen(false);
      setSelectedRoomIds([]);
      setStatusNotice(`批量调价成功：已更新 ${res.data.updatedCount} 间房挂牌月租并写入审计日志`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['rooms'] }),
        queryClient.invalidateQueries({ queryKey: ['rooms-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['room-detail'] }),
      ]);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '批量调价失败');
    }
  };

  const runRoomAction = (targetRoom: RoomRow, action: string) => {
    setRoomActionMenu(null);
    setModalError(null);
    switch (action) {
      case 'register_tenant':
        setTenantModalState({
          open: true,
          mode: 'create',
          roomId: targetRoom.id,
          crmPrefill: crmPrefillState,
        });
        break;
      case 'register_deposit':
        setDepositForm({
          ...depositForm,
          depositAmount: depositForm.depositAmount || '1000.00',
          expectedMoveInDate: new Date().toISOString().slice(0, 10),
        });
        setDepositModalRoom(targetRoom);
        break;
      case 'refund_deposit': {
        const rawSettled = roomDetail?.earnestSummary?.settledAmount;
        const rawTotal = roomDetail?.earnestSummary?.totalAmount;
        const candidateAmt =
          rawSettled && !String(rawSettled).includes('*')
            ? rawSettled
            : rawTotal && !String(rawTotal).includes('*')
              ? rawTotal
              : '1000.00';
        const rawPartyName = roomDetail?.earnestSummary?.latestCounterpartyName;
        setRefundDepositForm({
          refundAmount: candidateAmt,
          reason: '租客协商退定释放房源',
          refundAccountName: rawPartyName && !String(rawPartyName).includes('*') ? rawPartyName : '',
          refundBankName: '中国工商银行',
          refundAccountNo: '',
        });
        setRefundDepositRoom(targetRoom);
        break;
      }
      case 'tenant_bill':
        setBillsModalRoom(targetRoom);
        break;
      case 'checkout':
        setCheckoutStep(1);
        setCheckoutAdjustments([]);
        setCheckoutTypeCode('normal_expire');
        setCheckoutRoom(targetRoom);
        break;
      case 'renew': {
        const baseEnd = matchedContract?.contractEnd || new Date().toISOString().slice(0, 10);
        const yr = Number(baseEnd.slice(0, 4)) + 1;
        setRenewForm({
          newContractEnd: `${yr}${baseEnd.slice(4)}`,
          newRentPrice: matchedContract?.rentPrice || targetRoom.pricingAmount,
          newDepositMoney: matchedContract?.depositMoney || targetRoom.pricingAmount,
          paymentMethodCode: 'monthly',
          freeRentDays: 0,
        });
        setRenewModalRoom(targetRoom);
        break;
      }
      case 'extend': {
        const baseEnd = matchedContract?.contractEnd || new Date().toISOString().slice(0, 10);
        const yr = Number(baseEnd.slice(0, 4)) + 1;
        setExtendForm({
          newContractEnd: `${yr}${baseEnd.slice(4)}`,
          extendRentPrice: matchedContract?.rentPrice || targetRoom.pricingAmount,
          remark: '到期延住顺延',
        });
        setExtendModalRoom(targetRoom);
        break;
      }
      case 'exchange': {
        const firstVacant = (roomsRaw || []).find((x) => x.leaseState === 'VACANT' && !x.isFrozen);
        setExchangeForm({
          targetRoomId: firstVacant?.id || '',
          exchangeDate: new Date().toISOString().slice(0, 10),
          mode: 'RE_SIGN',
          newRentPrice: firstVacant?.pricingAmount || targetRoom.pricingAmount,
          newDepositMoney: firstVacant?.pricingAmount || targetRoom.pricingAmount,
          paymentMethodCode: 'monthly',
          serviceFee: '0.00',
        });
        setExchangeModalRoom(targetRoom);
        break;
      }
      case 'transfer':
        setSubleaseModalRoom(targetRoom);
        break;
      case 'cash_coupon':
        setCouponModalRoom(targetRoom);
        break;
      case 'add_arrears':
        setBillForm({
          counterpartyName: targetRoom.activeTenantNameMasked || '',
          amount: '',
          remark: `${targetRoom.houseCode}-${targetRoom.roomNumber} 追加欠费账单`,
        });
        setBillModalRoom(targetRoom);
        break;
      case 'edit_room':
        setEditRoomForm({
          pricingAmount: targetRoom.pricingAmount,
          lowPriceAmount: (selectedRoom?.id === targetRoom.id ? roomDetail?.lowPriceAmount : null) || '',
        });
        setEditRoomTarget(targetRoom);
        break;
      case 'delivery_assets':
        setDeliveryModalRoom(targetRoom);
        break;
      case 'repair':
        setWoForm({
          description: '',
          responsibility: 'COMPANY',
          directEnterRepair: true,
          collectCost: '0.00',
          partsCost: '0.00',
        });
        setWorkOrderModal({ room: targetRoom, kind: 'REPAIR' });
        break;
      case 'clean':
        setWoForm({
          description: '',
          responsibility: 'COMPANY',
          directEnterRepair: true,
          collectCost: '0.00',
          partsCost: '0.00',
        });
        setWorkOrderModal({ room: targetRoom, kind: 'CLEANING' });
        break;
      case 'quick_bill':
        setBillForm({
          counterpartyName: targetRoom.activeTenantNameMasked || '',
          amount: '',
          remark: `${targetRoom.houseCode}-${targetRoom.roomNumber} 杂费记账`,
        });
        setBillModalRoom(targetRoom);
        break;
      default:
        setSelectedRoom(targetRoom);
    }
  };

  const COL_WIDTHS: Record<string, number> = {
    entrustMode: 68,
    storeName: 108,
    doorNumber: 90,
    roomNumber: 72,
    publicImages: 84,
    propertyAddress: 138,
    huxing: 74,
    totalAreaSqm: 74,
    hasPrivateBath: 64,
    hasBalcony: 64,
    hasAirConditioner: 64,
    roomTypeName: 84,
    insideAreaSqm: 74,
    activeTenantNameMasked: 86,
    activeTenantPhoneMasked: 108,
    houseTags: 120,
    leaseTerm: 78,
    salesmanName: 126,
    helperName: 96,
    roomButlerName: 96,
    butlerName: 96,
    earnestAmount: 54,
    vacantDays: 68,
    houseCode: 100,
    areaName: 88,
    ownerFloorPrice: 92,
    activeLeasePrice: 88,
    activeContractDeposit: 88,
    activeContractStart: 100,
    activeContractEnd: 100,
    activeGiveDays: 84,
    totalRentDays: 88,
    activePaymentMethod: 88,
    activeContractNature: 84,
    smartDevices: 112,
    lowPriceAmount: 88,
    pricingAmount: 88,
    wegArrearsDays: 88,
    auditStatus: 88,
    verifyStatus: 88,
    flags: 185,
  };
  const visibleColumns = columns.filter((c) => c.visible);
  const stickyLeftMap = new Map<string, number>();
  if (frozenColCount > 0) {
    let accLeft = 36;
    for (let i = 0; i < Math.min(frozenColCount, visibleColumns.length); i += 1) {
      const k = visibleColumns[i].key;
      stickyLeftMap.set(k, accLeft);
      accLeft += COL_WIDTHS[k] ?? 96;
    }
  }
  const rowPadClass = rowDensity === 'COMPACT' ? 'py-1.5' : rowDensity === 'RELAXED' ? 'py-3.5' : 'py-2';
  const getStickyHeaderProps = (colKey: string) => {
    const left = stickyLeftMap.get(colKey);
    const minW = COL_WIDTHS[colKey] ?? 96;
    if (left === undefined) return { className: 'whitespace-nowrap px-2.5 py-2.5', style: { minWidth: minW } };
    return {
      className:
        'sticky z-30 whitespace-nowrap bg-[#f8fafc] px-2.5 py-2.5 shadow-[2px_0_4px_-2px_rgba(15,23,42,0.12)]',
      style: { left, minWidth: minW },
    };
  };
  const getStickyCellProps = (colKey: string) => {
    const left = stickyLeftMap.get(colKey);
    const minW = COL_WIDTHS[colKey] ?? 96;
    if (left === undefined) return { className: `whitespace-nowrap px-2.5 ${rowPadClass}`, style: { minWidth: minW } };
    return {
      className: `sticky z-10 whitespace-nowrap bg-white px-2.5 ${rowPadClass} shadow-[2px_0_4px_-2px_rgba(15,23,42,0.12)]`,
      style: { left, minWidth: minW },
    };
  };

  const filteredLandlordHousings = useMemo(() => {
    return groupedHousings.filter((hg) => {
      if (landlordStateFilter === 'FULL_LEASED') {
        return hg.rooms.length > 0 && hg.rooms.every((r) => r.leaseState === 'LEASED');
      }
      if (landlordStateFilter === 'PARTIAL_VACANT') {
        return hg.rooms.some((r) => r.leaseState === 'VACANT');
      }
      if (landlordStateFilter === 'FROZEN') {
        return hg.rooms.some((r) => r.isFrozen);
      }
      if (landlordStateFilter === 'MINE') {
        return hg.rooms.some((r) => r.salesmanName === profile?.displayName || r.butlerName === profile?.displayName);
      }
      return true;
    });
  }, [groupedHousings, landlordStateFilter, profile?.displayName]);

  const pagedLandlordHousings = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredLandlordHousings.slice(start, start + pageSize);
  }, [filteredLandlordHousings, page, pageSize]);

  const totalRoomRent = useMemo(
    () => rooms.reduce((s, r) => s + Number(r.activeLeasePrice || r.pricingAmount || 0), 0),
    [rooms],
  );
  const totalRoomDeposit = useMemo(
    () => rooms.reduce((s, r) => s + Number(r.activeContractDeposit || 0), 0),
    [rooms],
  );

  return (
    <AppShell>
      <div className="flex min-h-0 flex-1 flex-col">
        <h1 className="sr-only">房态看板</h1>

        {/* QFT 1:1 Toolbar: Left Underline Tabs [房间信息 | 房东信息] | Right [综合查询输入框, 默认视图 ▼, 批量 ▼, 偏好设置, + 登记房东, QR] */}
        <div className="mw-saas-sheet">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-3.5">
            <div className="flex items-center gap-6">
              {[
                { key: 'rooms' as const, label: '房间信息' },
                { key: 'landlords' as const, label: businessType === 'CENTRALIZED' ? '项目信息' : '房东信息' },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setSubView(t.key);
                    setPage(1);
                  }}
                  className={`relative py-2.5 text-[13px] transition ${
                    subView === t.key
                      ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                      : 'text-[#526077] hover:text-[#191b2e]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 py-1.5">
              {/* QFT 1:1 Inline Comprehensive Search Input */}
              <div className="flex h-[30px] w-[240px] items-center overflow-hidden rounded-[6px] border border-[#dce4ec] bg-white transition focus-within:border-[#245ce5] focus-within:ring-2 focus-within:ring-[#245ce5]/10 sm:w-[270px]">
                <span className="flex h-full shrink-0 items-center gap-1 border-r border-[#edf1f7] bg-[#f8fafc] px-2 text-[11.5px] font-medium text-[#526077]">
                  <Search className="h-3.5 w-3.5 text-[#245ce5]" />
                  <span>综合查询</span>
                </span>
                <input
                  type="text"
                  aria-label="综合查询"
                  placeholder="房源编号、物业地址、门牌..."
                  value={keyword}
                  onChange={(e) => {
                    setKeyword(e.target.value);
                    setPage(1);
                  }}
                  className="h-full min-w-0 flex-1 px-2 text-[12px] text-[#191b2e] placeholder:text-[#94a3b8] focus:outline-none"
                />
                {keyword && (
                  <button
                    type="button"
                    aria-label="清空综合查询"
                    onClick={() => {
                      setKeyword('');
                      setPage(1);
                    }}
                    className="pr-1.5 text-[#94a3b8] hover:text-[#475569]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>

              {/* ViewSelector Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setViewMenuOpen((v) => !v);
                    setBatchMenuOpen(false);
                  }}
                  className="mw-btn-secondary inline-flex h-[30px] items-center gap-1 px-2.5 text-[12px] font-medium"
                >
                  <span>默认视图</span>
                  <ChevronDown className="h-3.5 w-3.5 text-[#647189]" />
                </button>
                {viewMenuOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="mw-popover absolute right-0 top-9 z-50 w-64 p-2.5 text-[12px]"
                  >
                    <div className="px-2 py-1 text-[11px] font-medium text-[#8b8fa3]">常用预设视图</div>
                    {[
                      { name: '默认全部视图', ls: '', op: 'ALL' as const },
                      { name: '空置可租房源', ls: 'VACANT', op: 'ALL' as const },
                      { name: '在租履约房源', ls: 'LEASED', op: 'ALL' as const },
                      { name: '到期房源预警', ls: 'EXPIRED', op: 'ALL' as const },
                      { name: '脏房/待退房维护', ls: '', op: 'DIRTY' as const },
                    ].map((pv) => (
                      <button
                        key={pv.name}
                        type="button"
                        onClick={() => {
                          setLeaseState(pv.ls);
                          setOpFilter(pv.op);
                          setSubView('rooms');
                          setPage(1);
                          setViewMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa] hover:text-[#185bb1]"
                      >
                        <span>{pv.name}</span>
                        {leaseState === pv.ls && opFilter === pv.op && <Check className="h-3.5 w-3.5 text-[#245ce5]" />}
                      </button>
                    ))}

                    {customViews.length > 0 && (
                      <>
                        <div className="my-1.5 border-t border-[#e8eef5]" />
                        <div className="px-2 py-1 text-[11px] font-medium text-[#8b8fa3]">我的保存视图</div>
                        {customViews.map((cv) => (
                          <div
                            key={cv.id}
                            className="flex items-center justify-between rounded-lg px-2 py-1 hover:bg-[#f3f6fa]"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setLeaseState(cv.leaseState);
                                setOpFilter(cv.opFilter as typeof opFilter);
                                if (cv.businessType && cv.businessType !== businessType) {
                                  router.replace(`/property?mode=${cv.businessType}`);
                                }
                                setPage(1);
                                setViewMenuOpen(false);
                              }}
                              className="flex-1 truncate text-left text-[#191b2e]"
                            >
                              {cv.name}
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteCustomView(cv.id)}
                              className="p-0.5 text-[#8b8fa3] hover:text-[#a43e42]"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </>
                    )}

                    <div className="my-1.5 border-t border-[#e8eef5]" />
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <input
                        type="text"
                        placeholder="保存当前筛选名称..."
                        value={newViewName}
                        onChange={(e) => setNewViewName(e.target.value)}
                        className="h-7 flex-1 rounded-md border border-[#dce4ec] px-2 text-[11px] focus:border-[#245ce5] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => saveCurrentFilterView()}
                        className="mw-btn-primary h-7 px-2.5 text-[11px] font-medium"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Dynamic Batch Dropdown (房间信息 vs 房东信息) */}
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setBatchMenuOpen((v) => !v);
                    setViewMenuOpen(false);
                  }}
                  className="mw-btn-secondary inline-flex h-[30px] items-center gap-1 px-2.5 text-[12px] font-medium"
                >
                  <span>批量</span>
                  <ChevronDown className="h-3.5 w-3.5 text-[#647189]" />
                </button>
                {batchMenuOpen && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="mw-popover absolute right-0 top-9 z-50 w-44 p-1.5 text-[12px]"
                  >
                    {subView === 'rooms' ? (
                      <>
                        {selectedRoomIds.length > 0 && hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) && (
                          <button
                            type="button"
                            onClick={() => {
                              setBatchMenuOpen(false);
                              setModalError(null);
                              setBatchPriceForm({ mode: 'DELTA_AMOUNT', value: '' });
                              setBatchPriceOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                          >
                            <Edit3 className="h-3.5 w-3.5 text-[#245ce5]" />
                            批量录入房间价格 ({selectedRoomIds.length})
                          </button>
                        )}
                        {hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) && (
                          <button
                            type="button"
                            onClick={() => {
                              setBatchMenuOpen(false);
                              setImportModalOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                          >
                            <Upload className="h-3.5 w-3.5 text-[#216c54]" />
                            批量录入房源
                          </button>
                        )}
                        {canEditSalesmanForBiz(businessType) && (
                          <button
                            type="button"
                            onClick={() => {
                              setBatchMenuOpen(false);
                              setBatchSalesmanInit({ side: 'ROOM' });
                              setBatchSalesmanOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                          >
                            <Users className="h-3.5 w-3.5 text-[#245ce5]" />
                            批量修改业务员
                          </button>
                        )}
                        {hasPermission(AUTH_CODES.LEASE_HOUSING_TRANSFER_STORE) && (
                          <button
                            type="button"
                            onClick={() => {
                              setBatchMenuOpen(false);
                              setTransferStorePreselectedIds([]);
                              setTransferStoreDefaultStoreId(storeFilter || '');
                              setTransferStoreOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                          >
                            <ArrowLeftRight className="h-3.5 w-3.5 text-[#245ce5]" />
                            本店/本组转移
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setBatchMenuOpen(false);
                            void apiDownloadFile(`/api/v1/rooms/export?${queryParams.toString()}`, '房源房间明细表.xlsx');
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                        >
                          <Download className="h-3.5 w-3.5 text-[#245ce5]" />
                          导出 Excel
                        </button>
                      </>
                    ) : (
                      <>
                        {hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) && (
                          <button
                            type="button"
                            onClick={() => {
                              setBatchMenuOpen(false);
                              setImportModalOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                          >
                            <Upload className="h-3.5 w-3.5 text-[#216c54]" />
                            批量录入房源
                          </button>
                        )}
                        {canEditSalesmanForBiz(businessType) && (
                          <button
                            type="button"
                            onClick={() => {
                              setBatchMenuOpen(false);
                              setBatchSalesmanInit({ side: 'LANDLORD' });
                              setBatchSalesmanOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                          >
                            <Users className="h-3.5 w-3.5 text-[#245ce5]" />
                            批量修改业务员
                          </button>
                        )}
                        {hasPermission(AUTH_CODES.LEASE_HOUSING_TRANSFER_STORE) && (
                          <button
                            type="button"
                            onClick={() => {
                              setBatchMenuOpen(false);
                              setTransferStorePreselectedIds([]);
                              setTransferStoreDefaultStoreId(storeFilter || '');
                              setTransferStoreOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                          >
                            <ArrowLeftRight className="h-3.5 w-3.5 text-[#245ce5]" />
                            本店/本组转移
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setBatchMenuOpen(false);
                            void apiDownloadFile(`/api/v1/rooms/export?${queryParams.toString()}`, '房东套房清单.xlsx');
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                        >
                          <Download className="h-3.5 w-3.5 text-[#245ce5]" />
                          导出 Excel
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setPrefModalOpen(true)}
                className="mw-btn-secondary inline-flex h-[30px] items-center gap-1 px-2.5 text-[12px] font-medium"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#647189]" />
                <span>偏好设置</span>
              </button>

              {canAddHousingForBiz(businessType) && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setLandlordModalState({
                      open: true,
                      mode: 'create',
                      defaultBusinessType: (businessType === 'WHOLE' || businessType === 'CENTRALIZED' ? businessType : 'JOINT'),
                    });
                  }}
                  className="mw-btn-primary inline-flex h-[30px] items-center gap-1 px-3 text-[12px] font-medium"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{businessType === 'CENTRALIZED' ? '登记项目' : '登记房东'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setQrOpen(true)}
                title="扫码同步微店房源 / 分享租客"
                aria-label="房源二维码"
                className="mw-btn-secondary inline-flex h-[30px] w-[30px] items-center justify-center text-[#526077] hover:text-[#245ce5]"
              >
                <QrCode className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Standard QFT 1:1 Single-Row Inline Filter Bar */}
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#edf1f7] bg-[#fafbfd] px-3.5 py-1.5 text-[12px]">
            <div className="flex items-center gap-1">
              <span className="shrink-0 text-[#647189]">店面</span>
              <MwSelect
                aria-label="店面筛选"
                size="xs"
                value={storeFilter}
                onChange={(e) => {
                  setStoreFilter(e.target.value);
                  setPage(1);
                }}
                className="min-w-[116px]"
              >
                <option value="">请选择</option>
                {(stores ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.storeName}
                  </option>
                ))}
              </MwSelect>
            </div>

            <div className="flex h-[28px] items-center overflow-hidden rounded-[6px] border border-[#dce4ec] bg-white focus-within:border-[#245ce5]">
              <select
                aria-label="查询字段"
                value={extFilters.searchField}
                onChange={(e) => setExtFilters((p) => ({ ...p, searchField: e.target.value }))}
                className="h-full border-r border-[#edf1f7] bg-[#f8fafc] px-1.5 text-[12px] text-[#475569] focus:outline-none"
              >
                <option value="doorNumber">门牌号</option>
                <option value="roomNumber">房间号</option>
                <option value="tenantName">租客姓名</option>
                <option value="tenantPhone">租客电话</option>
              </select>
              <input
                type="text"
                placeholder="请输入门牌号"
                value={extFilters.searchValue}
                onChange={(e) => {
                  setExtFilters((p) => ({ ...p, searchValue: e.target.value }));
                  setPage(1);
                }}
                className="h-full w-28 px-2 text-[12px] text-[#191b2e] placeholder:text-[#94a3b8] focus:outline-none"
              />
            </div>

            <div className="flex h-[28px] items-center overflow-hidden rounded-[6px] border border-[#dce4ec] bg-white focus-within:border-[#245ce5]">
              <span className="flex h-full shrink-0 items-center border-r border-[#edf1f7] bg-[#f8fafc] px-2 text-[12px] text-[#647189]">
                房源编号
              </span>
              <input
                type="text"
                placeholder="请输入房源编号"
                value={houseCodeInput}
                onChange={(e) => {
                  setHouseCodeInput(e.target.value);
                  setPage(1);
                }}
                className="h-full w-28 px-2 text-[12px] text-[#191b2e] placeholder:text-[#94a3b8] focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1">
              <select
                aria-label="归属角色"
                value={extFilters.staffRole}
                onChange={(e) => setExtFilters((p) => ({ ...p, staffRole: e.target.value }))}
                className="h-[28px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] text-[#475569] focus:border-[#245ce5] focus:outline-none"
              >
                {Object.entries(STAFF_ROLE_FILTER_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              <div className="min-w-[126px]">
                <SearchableMemberSelect
                  options={memberFilterOptions}
                  value={extFilters.staffMemberId}
                  onChange={(val) => {
                    setExtFilters((p) => ({ ...p, staffMemberId: val }));
                    setPage(1);
                  }}
                  placeholder="请选择员工"
                  allowClear
                  size="xs"
                  aria-label="归属人员"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => setPage(1)}
              className="mw-btn-primary inline-flex h-[28px] items-center gap-1 px-3 text-[12px] font-medium"
            >
              <span>搜索</span>
            </button>
            <button
              type="button"
              onClick={() => setMoreFiltersOpen(true)}
              className={`inline-flex h-[28px] items-center gap-1 rounded-[6px] border px-2.5 text-[12px] font-medium transition ${
                moreFiltersOpen || hasExtendedFilters
                  ? 'border-[#245ce5]/50 bg-[#e4eeff] text-[#185bb1]'
                  : 'mw-btn-secondary'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#245ce5]" />
              <span>更多筛选</span>
            </button>
            <button
              type="button"
              onClick={resetAllFilters}
              className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重置</span>
            </button>
          </div>

          {/* QFT 1:1 Status Pills Row + Right 5 Compact View Icons */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-3.5 py-1.5 text-[12px]">
            {subView === 'rooms' ? (
              <div className="flex flex-wrap items-center gap-2">
                {/* Merged Primary Pill Group: [全部 | 可租 | 已定 | 冻结] */}
                <div className="inline-flex items-center overflow-hidden rounded-[6px] bg-[#eef4ff] p-0.5">
                  {[
                    {
                      key: 'ALL',
                      label: '全部',
                      count: stats?.totalRooms ?? 0,
                      active: !leaseState && opFilter === 'ALL',
                      onClick: () => {
                        setLeaseState('');
                        setOpFilter('ALL');
                        setPage(1);
                      },
                    },
                    {
                      key: 'VACANT',
                      label: '可租',
                      count: stats?.vacantRooms ?? 0,
                      active: leaseState === 'VACANT' && opFilter === 'ALL',
                      onClick: () => {
                        setLeaseState('VACANT');
                        setOpFilter('ALL');
                        setPage(1);
                      },
                    },
                    {
                      key: 'RESERVED',
                      label: '已定',
                      count: stats?.reservedRooms ?? 0,
                      active: leaseState === 'RESERVED' && opFilter === 'ALL',
                      onClick: () => {
                        setLeaseState('RESERVED');
                        setOpFilter('ALL');
                        setPage(1);
                      },
                    },
                    {
                      key: 'FROZEN',
                      label: '冻结',
                      count: stats?.frozenRooms ?? 0,
                      active: opFilter === 'FROZEN',
                      onClick: () => {
                        setLeaseState('');
                        setOpFilter(opFilter === 'FROZEN' ? 'ALL' : 'FROZEN');
                        setPage(1);
                      },
                    },
                  ].map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      title={`${item.label}：${item.count} 间`}
                      onClick={item.onClick}
                      className={`rounded-[5px] px-2.5 py-1 text-[12px] transition ${
                        item.active
                          ? 'bg-[#245ce5] font-medium text-white shadow-sm'
                          : 'text-[#245ce5]/85 hover:bg-white/70 hover:text-[#245ce5]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* Standalone Pills: [未租] [已租] [已到期] */}
                {[
                  {
                    key: 'UNLEASED',
                    label: '未租',
                    count: (stats?.vacantRooms ?? 0) + (stats?.reservedRooms ?? 0),
                    active: leaseState === 'UNLEASED' && opFilter === 'ALL',
                    onClick: () => {
                      setLeaseState(leaseState === 'UNLEASED' ? '' : 'UNLEASED');
                      setOpFilter('ALL');
                      setPage(1);
                    },
                  },
                  {
                    key: 'LEASED',
                    label: '已租',
                    count: stats?.leasedRooms ?? 0,
                    active: leaseState === 'LEASED' && opFilter === 'ALL',
                    onClick: () => {
                      setLeaseState(leaseState === 'LEASED' ? '' : 'LEASED');
                      setOpFilter('ALL');
                      setPage(1);
                    },
                  },
                  {
                    key: 'EXPIRED',
                    label: '已到期',
                    count: stats?.expiredRooms ?? 0,
                    active: leaseState === 'EXPIRED' && opFilter === 'ALL',
                    onClick: () => {
                      setLeaseState(leaseState === 'EXPIRED' ? '' : 'EXPIRED');
                      setOpFilter('ALL');
                      setPage(1);
                    },
                  },
                ].map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    title={`${item.label}：${item.count} 间`}
                    onClick={item.onClick}
                    className={`rounded-[6px] border px-2.5 py-1 text-[12px] transition ${
                      item.active
                        ? 'border-[#245ce5] bg-[#eef4ff] font-medium text-[#245ce5]'
                        : 'border-[#e2e8f0] bg-[#f8fafc] text-[#526077] hover:border-[#cbd5e1] hover:bg-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { key: 'ALL' as const, label: `全部(${groupedHousings.length})` },
                  { key: 'FULL_LEASED' as const, label: '已租完' },
                  { key: 'PARTIAL_VACANT' as const, label: '未租完' },
                  { key: 'FROZEN' as const, label: '冻结' },
                  { key: 'MINE' as const, label: '本人已收房源' },
                ].map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setLandlordStateFilter(item.key);
                      setPage(1);
                    }}
                    className={`rounded-[6px] border px-2.5 py-1 transition ${
                      landlordStateFilter === item.key
                        ? 'border-[#245ce5] bg-[#eef4ff] font-medium text-[#245ce5]'
                        : 'border-[#dce4ec] bg-white text-[#526077] hover:border-[#c7d3e3]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}

            {/* Right 5 QFT Compact Icon Buttons: 经典模式 / 简约模式 / 房态图 / 导出 / 列设置 */}
            {subView === 'rooms' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title="经典模式"
                  aria-label="经典模式"
                  onClick={() => setViewMode('classic')}
                  className={`inline-flex h-[26px] w-[26px] items-center justify-center rounded-[5px] border transition ${
                    viewMode === 'classic'
                      ? 'border-[#245ce5] bg-[#eef4ff] text-[#245ce5]'
                      : 'border-transparent text-[#526077] hover:border-[#dce4ec] hover:bg-[#f4f7fb]'
                  }`}
                >
                  <Building2 className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  title="简约模式（列表）"
                  aria-label="简约模式（列表）"
                  onClick={() => setViewMode('table')}
                  className={`inline-flex h-[26px] w-[26px] items-center justify-center rounded-[5px] border transition ${
                    viewMode === 'table'
                      ? 'border-[#245ce5] bg-[#eef4ff] text-[#245ce5]'
                      : 'border-transparent text-[#526077] hover:border-[#dce4ec] hover:bg-[#f4f7fb]'
                  }`}
                >
                  <List className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  title="房态图"
                  aria-label="房态图"
                  onClick={() => setViewMode('grid')}
                  className={`inline-flex h-[26px] w-[26px] items-center justify-center rounded-[5px] border transition ${
                    viewMode === 'grid'
                      ? 'border-[#245ce5] bg-[#eef4ff] text-[#245ce5]'
                      : 'border-transparent text-[#526077] hover:border-[#dce4ec] hover:bg-[#f4f7fb]'
                  }`}
                >
                  <LayoutGrid className="h-4 w-4" />
                </button>
                <span className="mx-0.5 h-3.5 w-px bg-[#dce4ec]" />
                <button
                  type="button"
                  title="导出 Excel"
                  aria-label="导出 Excel"
                  onClick={() => void apiDownloadFile(`/api/v1/rooms/export?${queryParams.toString()}`, '房源房间明细表.xlsx')}
                  className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[5px] border border-transparent text-[#526077] transition hover:border-[#dce4ec] hover:bg-[#f4f7fb] hover:text-[#245ce5]"
                >
                  <Download className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  title="列显示设置"
                  aria-label="列显示设置"
                  onClick={() => setColumnModalOpen(true)}
                  className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[5px] border border-transparent text-[#526077] transition hover:border-[#dce4ec] hover:bg-[#f4f7fb] hover:text-[#245ce5]"
                >
                  <Columns3 className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>

        {actionError && (
          <div className="mw-toast-enter mx-4 mt-3 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">
            {actionError}
          </div>
        )}
        {statusNotice && (
          <div className="mw-toast-enter mx-4 mt-3 flex items-center justify-between rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">
            <span>{statusNotice}</span>
            <button type="button" onClick={() => setStatusNotice(null)} className="text-[#216c54]/70 hover:text-[#216c54]">
              关闭
            </button>
          </div>
        )}

        {/* LANDLORD / HOUSING GROUP VIEW (房东信息 — 1:1 QFT 房东列表结构) */}
        {subView === 'landlords' && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="mw-saas-sheet-body">
              <table className="mw-qft-table">
                <thead>
                  <tr>
                    <th>房源编号</th>
                    <th>店面</th>
                    <th>委托模式</th>
                    <th>{businessType === 'CENTRALIZED' ? '项目名称 / 地址' : '物业地址'}</th>
                    <th>{businessType === 'CENTRALIZED' ? '楼栋号' : '门牌号'}</th>
                    <th>{businessType === 'CENTRALIZED' ? '业主 / 产权方' : '房东姓名'}</th>
                    <th>户型</th>
                    <th>建筑面积</th>
                    <th>租赁期限</th>
                    <th>业务人员</th>
                    <th>协助人员</th>
                    <th>管家</th>
                    <th>房间分配</th>
                    <th className="mw-qft-sticky-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedLandlordHousings.length === 0 && (
                    <tr>
                      <td colSpan={14} className="px-4 py-10 text-center text-[#8b8fa3]">
                        {businessType === 'CENTRALIZED' ? '暂无匹配的集中式项目记录' : '暂无匹配的房东套房资产记录'}
                      </td>
                    </tr>
                  )}
                  {pagedLandlordHousings.map((hg) => {
                    const lead = hg.rooms[0];
                    const leasedCnt = hg.rooms.filter((r) => r.leaseState === 'LEASED').length;
                    const vacantCnt = hg.rooms.filter((r) => r.leaseState === 'VACANT' && !r.isFrozen).length;
                    const canTrash =
                      hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) &&
                      hg.rooms.every((r) => r.leaseState === 'VACANT' || r.leaseState === 'EXPIRED');
                    return (
                      <tr key={hg.housingId}>
                        <td className="font-mono text-[#526077]">{lead?.houseCode || '—'}</td>
                        <td className="text-[#4f5368]">{lead?.storeName || '—'}</td>
                        <td className="text-[#4f5368]">{lead?.entrustMode || '轻托管'}</td>
                        <td className="text-[#191b2e]">{lead?.propertyAddress || lead?.communityName || hg.title}</td>
                        <td className="font-medium text-[#191b2e]">{lead?.doorNumber || '—'}</td>
                        <td className="text-[#191b2e]">{lead?.landlordName || '业主方'}</td>
                        <td className="text-[#4f5368]">{lead?.huxing || '—'}</td>
                        <td className="font-mono text-[#4f5368]">
                          {lead?.totalAreaSqm ? `${lead.totalAreaSqm}㎡` : '—'}
                        </td>
                        <td
                          className="text-[#4f5368]"
                          title={
                            lead?.landlordContractStart
                              ? `${lead.landlordContractStart} ~ ${lead.landlordContractEnd || ''}`
                              : '未录合同'
                          }
                        >
                          {lead?.landlordContractStart && lead?.landlordContractEnd
                            ? formatQftLeaseDuration(lead.landlordContractStart, lead.landlordContractEnd)
                            : lead?.landlordContractStart || '未录合同'}
                        </td>
                        <td className="text-[#4f5368]">
                          {lead?.housingSalesmanName || lead?.salesmanName
                            ? `${lead.housingSalesmanName || lead.salesmanName}${lead?.storeName ? `(${lead.storeName})` : ''}`
                            : '—'}
                        </td>
                        <td className="text-[#4f5368]">{lead?.housingHelperName || '—'}</td>
                        <td className="text-[#4f5368]">{lead?.housingButlerName || lead?.butlerName || '—'}</td>
                        <td className="tabular-nums text-[#4f5368]">
                          共{hg.rooms.length}间（已租{leasedCnt}/可租{vacantCnt}）
                        </td>
                        <td className="mw-qft-sticky-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {canLookHousingInfoForBiz(lead?.businessType || businessType) && (
                              <button
                                type="button"
                                onClick={() => setSelectedLandlordDetail({ housingId: hg.housingId, initialTab: 'info' })}
                                className="mw-qft-btn-view"
                              >
                                查看
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setViewMenuOpen(false);
                                setBatchMenuOpen(false);
                                setRoomActionMenu(null);
                                setLandlordActionMenu((prev) =>
                                  prev?.housingId === hg.housingId
                                    ? null
                                    : {
                                        housingId: hg.housingId,
                                        title: hg.title,
                                        businessType: (lead?.businessType || 'JOINT') as 'CENTRALIZED' | 'WHOLE' | 'JOINT',
                                        storeId: lead?.storeId || '',
                                        storeName: lead?.storeName,
                                        houseCode: lead?.houseCode,
                                        communityName: lead?.communityName,
                                        doorNumber: lead?.doorNumber,
                                        defaultPrice: hg.rooms[0]?.pricingAmount || '2500.00',
                                        roomCount: hg.rooms.length,
                                        canTrash,
                                        housingSalesmanMemberId: lead?.housingSalesmanMemberId ?? lead?.salesmanMemberId ?? null,
                                        housingHelperMemberId: lead?.housingHelperMemberId ?? null,
                                        housingButlerMemberId: lead?.housingButlerMemberId ?? lead?.butlerMemberId ?? null,
                                        housingButlerName: lead?.housingButlerName ?? lead?.butlerName ?? null,
                                        x: Math.min(Math.max(12, rect.right - 210), window.innerWidth - 222),
                                        y: Math.min(rect.bottom + 4, window.innerHeight - 320),
                                      },
                                );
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
                  })}
                </tbody>
              </table>
            </div>
            <QftPagination
              page={page}
              pageSize={pageSize}
              total={filteredLandlordHousings.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
              leftSummary={`共 ${filteredLandlordHousings.length} 套房东托管房源`}
            />
          </div>
        )}

        {/* VIEW 0: QFT CLASSIC SPLIT MODE (经典分屏 + 14子页签联查) */}
        {subView === 'rooms' && viewMode === 'classic' && (
          <ClassicSplitView
            groupedHousings={groupedHousings}
            onSelectRoomById={(id) => {
              const found = rooms.find((x) => x.id === id);
              if (found) setSelectedRoom(found);
            }}
            onOpenRoomAction={(id, act) => {
              const found = rooms.find((x) => x.id === id);
              if (found) runRoomAction(found, act);
            }}
          />
        )}

        {/* VIEW 1: ROOM GRID BOARD (房态图 — 合租含紫色房东卡+子房卡，整租/集中式含排序单选) */}
        {subView === 'rooms' && viewMode === 'grid' && (
          <div className="flex min-h-0 flex-1 flex-col bg-[#f9fbfd]">
            {(businessType === 'WHOLE' || businessType === 'CENTRALIZED') && (
              <div className="flex items-center justify-between border-b border-[#e5eaf2] bg-white px-4 py-2 text-[12px]">
                <div className="flex items-center gap-4 text-[#475569]">
                  <span className="font-medium text-[#647189]">排序方式：</span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="wholeSortMode"
                      checked={wholeSortMode === 'address'}
                      onChange={() => setWholeSortMode('address')}
                    />
                    <span>按物业排序</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="wholeSortMode"
                      checked={wholeSortMode === 'time'}
                      onChange={() => setWholeSortMode('time')}
                    />
                    <span>按时间排序</span>
                  </label>
                </div>
                <span className="text-[11.5px] text-[#8b8fa3]">共 {rooms.length} 套</span>
              </div>
            )}

            <div className="flex-1 space-y-4 p-4">
              {isLoading && (
                <div className="mw-card space-y-3 p-5">
                  <div className="mw-skeleton h-5 w-48 rounded-md" />
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="mw-skeleton h-28 rounded-[12px]" />
                    ))}
                  </div>
                </div>
              )}
              {!isLoading && groupedHousings.length === 0 && (
                <div className="mw-card p-10 text-center text-[13px] text-[#8b8fa3]">当前筛选条件与数据范围下暂无可见房源</div>
              )}

              {businessType === 'JOINT' ? (
                groupedHousings.map((hg) => {
                  const lead = hg.rooms[0];
                  const leasedCount = hg.rooms.filter((r) => r.leaseState === 'LEASED').length;
                  const isCollapsed = collapsedHousingIds.includes(hg.housingId);
                  return (
                    <div key={hg.housingId} className="rounded-[10px] border border-[#dce4ec] bg-white p-3.5 shadow-2xs">
                      <div className={`${isCollapsed ? '' : 'mb-3 border-b border-[#f0f4f9] pb-2'} flex flex-wrap items-center justify-between gap-2`}>
                        <button
                          type="button"
                          onClick={() => toggleCollapseHousing(hg.housingId)}
                          className="flex items-center gap-2 text-left transition hover:text-[#245ce5]"
                        >
                          <ChevronRight
                            className={`h-4 w-4 shrink-0 text-[#8b8fa3] transition-transform duration-150 ${isCollapsed ? '' : 'rotate-90 text-[#245ce5]'}`}
                          />
                          <Building2 className="h-4 w-4 shrink-0 text-[#245ce5]" />
                          <span className="text-[13.5px] font-semibold text-[#191b2e]">{hg.title}</span>
                          <span className="text-[11.5px] text-[#8b8fa3]">{hg.subtitle}</span>
                        </button>
                        <div className="text-[11.5px] text-[#647189] tabular-nums">
                          共 {hg.rooms.length} 间 · 在租 {leasedCount} 间 · 可租{' '}
                          {hg.rooms.filter((r) => r.leaseState === 'VACANT' && !r.isFrozen).length} 间
                        </div>
                      </div>

                      {!isCollapsed && (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
                          {/* QFT Purple-Header Landlord Card */}
                          <div className="flex flex-col overflow-hidden rounded-[8px] border border-[#d6d3f5] bg-white shadow-2xs">
                            <div className="flex items-center justify-between bg-[#6a5acd] px-3 py-2 text-white">
                              <span className="truncate text-[12.5px] font-semibold">
                                房东 {lead?.landlordName || '委托业主'}
                              </span>
                              <span className="rounded bg-white/20 px-1.5 py-0.5 text-[10px]">
                                {lead?.entrustMode || '包租'}
                              </span>
                            </div>
                            <div className="flex flex-1 flex-col justify-between p-3 text-[11.5px] text-[#4f5368]">
                              <div className="space-y-1">
                                <div className="truncate font-medium text-[#191b2e]">
                                  {lead?.communityName} {lead?.doorNumber}
                                </div>
                                <div className="text-[#647189]">
                                  {lead?.huxing || '合租套房'} · {lead?.totalAreaSqm ? `${lead.totalAreaSqm}㎡` : '—'}
                                </div>
                                <div className="font-mono text-[11px] text-[#8b8fa3]">
                                  到期：{lead?.landlordContractEnd || '未签合同'}
                                </div>
                              </div>
                              <div className="mt-2.5 flex items-center gap-1 pt-2 border-t border-[#f0f4f9]">
                                <Link
                                  href="/contracts?tab=landlord"
                                  className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10.5px] font-medium text-[#245ce5] hover:bg-[#eef4ff]"
                                  title="房东账单"
                                >
                                  账
                                </Link>
                                <Link
                                  href="/contracts?tab=landlord"
                                  className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10.5px] font-medium text-[#a43e42] hover:bg-[#fff6f5]"
                                  title="房东退租"
                                >
                                  退
                                </Link>
                                <Link
                                  href="/contracts?tab=landlord"
                                  className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10.5px] font-medium text-[#216c54] hover:bg-[#edf8f2]"
                                  title="房东续约"
                                >
                                  续
                                </Link>
                                {hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setModalError(null);
                                      setAddRoomForm({
                                        roomNumber: `${String.fromCharCode(65 + hg.rooms.length)}室`,
                                        pricingAmount: hg.rooms[0]?.pricingAmount || '2500.00',
                                        floorNumber: 3,
                                        roomTypeName: '',
                                      });
                                      setAddRoomHousing({
                                        housingId: hg.housingId,
                                        title: hg.title,
                                        businessType: lead?.businessType || 'JOINT',
                                      });
                                    }}
                                    className="ml-auto rounded border border-[#bfd6ff] bg-[#eef4ff] px-1.5 py-0.5 text-[10.5px] font-medium text-[#185bb1] hover:bg-[#dce8ff]"
                                  >
                                    +房
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* QFT Sub-Room Cards */}
                          {hg.rooms.map((r) => {
                            const barClass = r.isFrozen
                              ? 'bg-[#64748b]'
                              : r.leaseState === 'VACANT'
                                ? 'bg-[#f26363]'
                                : r.leaseState === 'RESERVED'
                                  ? 'bg-[#e6a23c]'
                                  : r.leaseState === 'EXPIRED'
                                    ? 'bg-[#c53030]'
                                    : 'bg-[#245ce5]';
                            const badge = ROOM_LEASE_BADGES[r.leaseState];
                            return (
                              <div
                                key={r.id}
                                role="button"
                                tabIndex={0}
                                onClick={() => setSelectedRoom(r)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    setSelectedRoom(r);
                                  }
                                }}
                                className={`flex cursor-pointer flex-col overflow-hidden rounded-[8px] border border-[#dce4ec] bg-white text-left transition hover:border-[#245ce5]/55 hover:shadow-sm ${
                                  selectedRoom?.id === r.id ? 'ring-2 ring-[#245ce5]' : ''
                                }`}
                              >
                                <div className={`h-1.5 w-full shrink-0 ${barClass}`} />
                                <div className="flex flex-1 flex-col justify-between p-3">
                                  <div>
                                    <div className="flex items-center justify-between gap-1">
                                      <span className="truncate text-[13px] font-semibold text-[#191b2e]">{r.roomNumber}</span>
                                      <span className={badge.className}>{badge.label}</span>
                                    </div>
                                    <div className="mt-1.5 flex items-baseline justify-between">
                                      <span className="font-mono text-[14px] font-semibold text-[#191b2e] tabular-nums">
                                        ¥{r.activeLeasePrice || r.pricingAmount}
                                        <span className="text-[10.5px] font-normal text-[#8b8fa3]">/月</span>
                                      </span>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const rect = e.currentTarget.getBoundingClientRect();
                                          setViewMenuOpen(false);
                                          setBatchMenuOpen(false);
                                          setRoomActionMenu((prev) =>
                                            prev?.room.id === r.id
                                              ? null
                                              : {
                                                  room: r,
                                                  x: Math.min(Math.max(12, rect.right - 220), window.innerWidth - 232),
                                                  y: Math.min(rect.bottom + 4, window.innerHeight - 320),
                                                },
                                          );
                                        }}
                                        className="inline-flex items-center gap-0.5 rounded border border-[#dce4ec] bg-white px-1.5 py-0.5 text-[10.5px] text-[#245ce5] hover:bg-[#eef4ff]"
                                      >
                                        操作 <ChevronDown className="h-3 w-3" />
                                      </button>
                                    </div>
                                    <div className="mt-1.5 truncate text-[11.5px] text-[#4f5368]">
                                      {r.activeTenantNameMasked
                                        ? `${r.activeTenantNameMasked} ${r.activeTenantPhoneMasked || ''}`
                                        : r.leaseState === 'VACANT'
                                          ? `空置 ${r.vacantDays} 天`
                                          : '查看详情'}
                                    </div>
                                    {r.activeContractEnd && (
                                      <div className="mt-0.5 font-mono text-[10.5px] text-[#8b8fa3]">到期 {r.activeContractEnd}</div>
                                    )}
                                  </div>

                                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-[#f0f4f9] pt-2" onClick={(e) => e.stopPropagation()}>
                                    <div className="flex flex-wrap gap-1">
                                      {r.isDirty && <span className="rounded bg-[#fef7ec] px-1 py-0.5 text-[10px] text-[#9a5b10]">脏</span>}
                                      {r.isConfiguring && <span className="rounded bg-[#f1f5f9] px-1 py-0.5 text-[10px] text-[#526077]">配</span>}
                                      {r.isFrozen && <span className="rounded bg-[#fff6f5] px-1 py-0.5 text-[10px] text-[#a43e42]">冻</span>}
                                    </div>
                                    <div className="flex items-center gap-1">
                                      {r.leaseState === 'VACANT' && (
                                        <>
                                          <button type="button" onClick={() => runRoomAction(r, 'register_tenant')} className="rounded border border-[#bfe5d2] px-1.5 py-0.5 text-[10px] font-medium text-[#216c54] hover:bg-[#edf8f2]">+签</button>
                                          <button type="button" onClick={() => runRoomAction(r, 'register_deposit')} className="rounded border border-[#f3d9a8] px-1.5 py-0.5 text-[10px] font-medium text-[#9a5b10] hover:bg-[#fef7ec]">定</button>
                                        </>
                                      )}
                                      {(r.leaseState === 'LEASED' || r.leaseState === 'EXPIRED') && (
                                        <>
                                          <button type="button" onClick={() => runRoomAction(r, 'tenant_bill')} className="rounded border border-[#bfd6ff] px-1.5 py-0.5 text-[10px] font-medium text-[#185bb1] hover:bg-[#e4eeff]">账</button>
                                          <button type="button" onClick={() => runRoomAction(r, 'checkout')} className="rounded border border-[#f3c9cb] px-1.5 py-0.5 text-[10px] font-medium text-[#a43e42] hover:bg-[#fff6f5]">退</button>
                                          <button type="button" onClick={() => runRoomAction(r, 'renew')} className="rounded border border-[#bfd6ff] px-1.5 py-0.5 text-[10px] font-medium text-[#245ce5] hover:bg-[#e4eeff]">续</button>
                                        </>
                                      )}
                                      <button type="button" onClick={() => runRoomAction(r, 'repair')} className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077] hover:bg-[#f2f5fb]">修</button>
                                      <button type="button" onClick={() => runRoomAction(r, 'clean')} className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077] hover:bg-[#f2f5fb]">洁</button>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
                  {pagedRooms.map((r) => {
                    const barClass = r.isFrozen
                      ? 'bg-[#64748b]'
                      : r.leaseState === 'VACANT'
                        ? 'bg-[#f26363]'
                        : r.leaseState === 'RESERVED'
                          ? 'bg-[#e6a23c]'
                          : r.leaseState === 'EXPIRED'
                            ? 'bg-[#c53030]'
                            : 'bg-[#245ce5]';
                    const badge = ROOM_LEASE_BADGES[r.leaseState];
                    return (
                      <div
                        key={r.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedRoom(r)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedRoom(r);
                          }
                        }}
                        className="flex cursor-pointer flex-col overflow-hidden rounded-[8px] border border-[#dce4ec] bg-white text-left transition hover:border-[#245ce5]/55 hover:shadow-sm"
                      >
                        <div className={`h-1.5 w-full shrink-0 ${barClass}`} />
                        <div className="flex flex-1 flex-col justify-between p-3">
                          <div>
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate text-[13px] font-semibold text-[#191b2e]">
                                {r.communityName} {r.doorNumber} · {r.roomNumber}
                              </span>
                              <span className={badge.className}>{badge.label}</span>
                            </div>
                            <div className="mt-1.5 flex items-baseline justify-between">
                              <span className="font-mono text-[14px] font-semibold text-[#191b2e] tabular-nums">
                                ¥{r.activeLeasePrice || r.pricingAmount}/月
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSubView('landlords');
                                }}
                                className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10.5px] text-[#245ce5] hover:bg-[#eef4ff]"
                              >
                                去房东
                              </button>
                            </div>
                            <div className="mt-1.5 truncate text-[11.5px] text-[#4f5368]">
                              {r.activeTenantNameMasked
                                ? `${r.activeTenantNameMasked} ${r.activeTenantPhoneMasked || ''}`
                                : `空置 ${r.vacantDays} 天`}
                            </div>
                          </div>
                          <div className="mt-2 flex items-center justify-end gap-1 border-t border-[#f0f4f9] pt-2" onClick={(e) => e.stopPropagation()}>
                            {r.leaseState === 'VACANT' ? (
                              <button type="button" onClick={() => runRoomAction(r, 'register_tenant')} className="rounded border border-[#bfe5d2] px-1.5 py-0.5 text-[10px] text-[#216c54]">+签</button>
                            ) : (
                              <button type="button" onClick={() => runRoomAction(r, 'tenant_bill')} className="rounded border border-[#bfd6ff] px-1.5 py-0.5 text-[10px] text-[#185bb1]">账</button>
                            )}
                            <button type="button" onClick={() => runRoomAction(r, 'repair')} className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077]">修</button>
                            <button type="button" onClick={() => runRoomAction(r, 'clean')} className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077]">洁</button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <QftPagination
              page={page}
              pageSize={pageSize}
              total={rooms.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
              leftSummary={`【总租客租金：¥${totalRoomRent.toFixed(2)}元 | 总租客押金：¥${totalRoomDeposit.toFixed(2)}元】`}
              rightMeta={`合计 ${stats?.totalRooms ?? rooms.length} 间：未租 ${(stats?.vacantRooms ?? 0) + (stats?.reservedRooms ?? 0)} 间、已租 ${stats?.leasedRooms ?? 0} 间`}
            />
          </div>
        )}

        {/* VIEW 2: HIGH-DENSITY TABLE VIEW (简约模式 — 1:1 QFT 35/30列配置支持 + 底部分页汇总) */}
        {subView === 'rooms' && viewMode === 'table' && (
          <div className="flex min-h-0 flex-1 flex-col">
            {selectedRoomIds.length > 0 && (
              <div className="mx-3.5 mt-2 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#bfd6ff] bg-[#f4f8ff] px-3 py-1.5 text-[12px]">
                <span className="font-medium text-[#185bb1]">已勾选 {selectedRoomIds.length} 间房源</span>
                <div className="flex items-center gap-2">
                  {hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        setBatchPriceForm({ mode: 'DELTA_AMOUNT', value: '' });
                        setBatchPriceOpen(true);
                      }}
                      className="mw-btn-primary inline-flex items-center gap-1 px-3 py-1 text-[11.5px] font-medium"
                    >
                      <Edit3 className="h-3 w-3" /> 批量调价 ({selectedRoomIds.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedRoomIds([])}
                    className="mw-btn-secondary px-2.5 py-1 text-[11.5px]"
                  >
                    清空选择
                  </button>
                </div>
              </div>
            )}
            <div className="mw-saas-sheet-body">
              <table className="mw-qft-table">
                <thead>
                  <tr>
                    <th
                      className={`w-[36px] min-w-[36px] px-2.5 ${
                        frozenColCount > 0 ? 'sticky left-0 z-30 bg-[#f8fafc]' : ''
                      }`}
                    >
                      <input
                        type="checkbox"
                        aria-label="全选本页房源"
                        checked={pagedRooms.length > 0 && pagedRooms.every((r) => selectedRoomIds.includes(r.id))}
                        onChange={(e) => setSelectedRoomIds(e.target.checked ? pagedRooms.map((r) => r.id) : [])}
                      />
                    </th>
                    {visibleColumns.map((col) => {
                      const hp = getStickyHeaderProps(col.key);
                      const sortKey =
                        col.key === 'doorNumber'
                          ? 'doorNumber'
                          : col.key === 'totalAreaSqm' || col.key === 'insideAreaSqm'
                            ? 'area'
                            : col.key === 'leaseTerm'
                              ? 'leaseTerm'
                              : col.key === 'vacantDays'
                                ? 'vacantDays'
                                : null;
                      return (
                        <th key={col.key} className={hp.className} style={hp.style}>
                          {col.key === 'vacantDays' ? (
                            <button
                              type="button"
                              onClick={() => toggleTableSort('vacantDays')}
                              title="当前房源连续空置天数（点击按空置时长排序）"
                              className="inline-flex items-center gap-1 font-semibold hover:text-[#245ce5]"
                            >
                              <span>{col.label}</span>
                              <HelpCircle className="h-3.5 w-3.5 text-[#8b8fa3]" />
                            </button>
                          ) : sortKey ? (
                            <button
                              type="button"
                              onClick={() => toggleTableSort(sortKey)}
                              className="inline-flex items-center gap-1 font-semibold hover:text-[#245ce5]"
                            >
                              <span>{col.label}</span>
                              <ArrowUpDown
                                className={`h-3 w-3 ${
                                  tableSort.field === sortKey ? 'text-[#245ce5]' : 'text-[#94a3b8]'
                                }`}
                              />
                            </button>
                          ) : (
                            col.label
                          )}
                        </th>
                      );
                    })}
                    <th className="mw-qft-sticky-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedRooms.map((r) => {
                    const badge = ROOM_LEASE_BADGES[r.leaseState];
                    const isEarnestMasked = r.earnestAmount === '***';
                    const parsedEarnest = !isEarnestMasked ? Number(r.earnestAmount || 0) : 0;
                    const hasEarnest = isEarnestMasked || (Number.isFinite(parsedEarnest) && parsedEarnest > 0);
                    const renderColCell = (key: string) => {
                      switch (key) {
                        case 'entrustMode':
                          return <span className="text-[#4f5368]">{r.entrustMode || '轻托管'}</span>;
                        case 'storeName':
                          return (
                            <span className="inline-flex items-center gap-1.5 text-[#4f5368]">
                              {(r.isDirty || r.isFrozen) && (
                                <span
                                  title={r.isFrozen ? '已冻结' : '脏房待清理'}
                                  className={`inline-block h-2 w-2 rounded-full ${r.isFrozen ? 'bg-[#64748b]' : 'bg-[#f59e0b]'}`}
                                />
                              )}
                              <span>{r.storeName || '—'}</span>
                            </span>
                          );
                        case 'doorNumber':
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRoomInitialTab('info');
                                setSelectedRoom(r);
                              }}
                              className="font-medium text-[#191b2e] hover:text-[#245ce5] hover:underline"
                            >
                              {r.doorNumber || '—'}
                            </button>
                          );
                        case 'roomNumber':
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRoomInitialTab('info');
                                setSelectedRoom(r);
                              }}
                              className="font-medium text-[#245ce5] hover:underline"
                            >
                              {r.roomNumber}
                            </button>
                          );
                        case 'publicImages':
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedRoomInitialTab('info');
                                setSelectedRoom(r);
                              }}
                              className="inline-flex items-center gap-1 rounded-[4px] border border-[#bfd6ff] bg-[#eef4ff] px-2 py-0.5 text-[11px] font-medium text-[#185bb1] hover:bg-[#dfeaff]"
                            >
                              查看公区图
                            </button>
                          );
                        case 'propertyAddress': {
                          const addrText = r.propertyAddress || r.communityName || '—';
                          return (
                            <span className="block max-w-[200px] truncate text-[#191b2e]" title={addrText}>
                              {addrText}
                            </span>
                          );
                        }
                        case 'address':
                          return (
                            <span className="font-medium text-[#191b2e]">
                              {r.communityName} · {r.doorNumber} · {r.roomNumber}
                            </span>
                          );
                        case 'huxing':
                          return <span className="text-[#4f5368]">{r.huxing || '—'}</span>;
                        case 'totalAreaSqm':
                          return <span className="font-mono text-[#4f5368]">{r.totalAreaSqm ? `${r.totalAreaSqm}㎡` : '—'}</span>;
                        case 'hasPrivateBath':
                          return <span className="text-[#4f5368]">{r.hasPrivateBath ? '是' : '否'}</span>;
                        case 'hasBalcony':
                          return <span className="text-[#4f5368]">{r.hasBalcony ? '是' : '否'}</span>;
                        case 'hasAirConditioner':
                          return <span className="text-[#4f5368]">{r.hasAirConditioner ? '是' : '否'}</span>;
                        case 'roomTypeName':
                          return <span className="text-[#4f5368]">{r.roomTypeName || '—'}</span>;
                        case 'insideAreaSqm':
                          return <span className="font-mono text-[#4f5368]">{r.insideAreaSqm ? `${r.insideAreaSqm}㎡` : '—'}</span>;
                        case 'activeTenantNameMasked':
                          return <span className="text-[#191b2e]">{r.activeTenantNameMasked || '—'}</span>;
                        case 'activeTenantPhoneMasked':
                          return <span className="font-mono text-[#4f5368]">{r.activeTenantPhoneMasked || '—'}</span>;
                        case 'houseTags':
                          return (
                            <div
                              className="flex flex-nowrap items-center gap-1"
                              title={(r.houseTags ?? []).join('、') || undefined}
                            >
                              {(r.houseTags?.length ?? 0) > 0 && (
                                <div className="flex flex-nowrap items-center gap-1 overflow-hidden">
                                  {r.houseTags!.slice(0, 1).map((t) => (
                                    <span key={t} className="shrink-0 rounded bg-[#f1f5f9] px-1.5 py-0.5 text-[10.5px] text-[#475569]">
                                      {t}
                                    </span>
                                  ))}
                                  {r.houseTags!.length > 1 && (
                                    <span className="shrink-0 rounded bg-[#eef4ff] px-1 py-0.5 text-[10px] font-medium text-[#245ce5] tabular-nums">
                                      +{r.houseTags!.length - 1}
                                    </span>
                                  )}
                                </div>
                              )}
                              {hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) && (
                                <button
                                  type="button"
                                  title="编辑特色标签"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setTagEditRoom({
                                      room: r,
                                      tagsText: Array.isArray(r.houseTags) ? r.houseTags.join(', ') : '',
                                      saving: false,
                                    });
                                  }}
                                  className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[#245ce5] hover:bg-[#e4eeff]"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        case 'leaseTerm':
                          return (
                            <span
                              className="text-[#4f5368]"
                              title={
                                r.activeContractStart && r.activeContractEnd
                                  ? `${r.activeContractStart} ~ ${r.activeContractEnd}`
                                  : undefined
                              }
                            >
                              {r.activeContractStart && r.activeContractEnd
                                ? formatQftLeaseDuration(r.activeContractStart, r.activeContractEnd)
                                : ''}
                            </span>
                          );
                        case 'salesmanName': {
                          const staffText = r.salesmanName ? `${r.salesmanName}${r.storeName ? `(${r.storeName})` : ''}` : '—';
                          return (
                            <span className="block max-w-[122px] truncate text-[#4f5368]" title={staffText}>
                              {staffText}
                            </span>
                          );
                        }
                        case 'helperName':
                          return (
                            <span className="text-[#4f5368]">
                              {r.activeHelperName || r.helperName || r.housingHelperName || '—'}
                            </span>
                          );
                        case 'roomButlerName':
                          return <span className="text-[#4f5368]">{r.roomButlerName || '—'}</span>;
                        case 'butlerName':
                          return <span className="text-[#4f5368]">{r.housingButlerName || r.butlerName || '—'}</span>;
                        case 'earnestAmount':
                          return (
                            <div className="flex justify-center">
                              <button
                                type="button"
                                title={
                                  isEarnestMasked
                                    ? '已锁房定金（无权查看金额），点击查看定金记录'
                                    : hasEarnest
                                      ? `已锁房定金 ¥${r.earnestAmount}，点击查看定金记录`
                                      : '点击登记定金'
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (hasEarnest) {
                                    setSelectedRoomInitialTab('deposits');
                                    setSelectedRoom(r);
                                  } else {
                                    runRoomAction(r, 'register_deposit');
                                  }
                                }}
                                className="inline-flex items-center justify-center rounded p-1 hover:bg-[#fef7ec]"
                              >
                                <Coins className={`h-4 w-4 ${hasEarnest ? 'text-[#f59e0b]' : 'text-[#fbbf24]/75'}`} />
                              </button>
                            </div>
                          );
                        case 'vacantDays':
                          return (
                            <div className="text-center">
                              <span className="font-mono font-medium text-[#e11d48] tabular-nums">
                                {r.leaseState === 'VACANT' ? r.vacantDays : 0}
                              </span>
                            </div>
                          );
                        case 'houseCode':
                          return <span className="font-mono text-[#526077]">{r.houseCode}</span>;
                        case 'areaName':
                          return <span className="text-[#4f5368]">{r.areaName || '—'}</span>;
                        case 'lowPriceAmount':
                          return r.lowPriceAmount !== null ? (
                            <span className="font-mono text-[#4f5368] tabular-nums">¥{r.lowPriceAmount}</span>
                          ) : (
                            <span className="text-[#8b8fa3]">—</span>
                          );
                        case 'ownerFloorPrice':
                          if (r.ownerFloorPrice !== null) {
                            return (
                              <span className="font-mono text-[#4f5368] tabular-nums">¥{r.ownerFloorPrice}</span>
                            );
                          }
                          if (r._fieldPermissions?.viewHouseJoePrice === false) {
                            return (
                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#dce4ec] bg-[#f3f6fa] px-2 py-0.5 text-[11px] text-[#647189]">
                                <EyeOff className="h-3 w-3" /> 无权查看
                              </span>
                            );
                          }
                          return <span className="text-[#8b8fa3]">—</span>;
                        case 'activeLeasePrice': {
                          const hasLeasedContract =
                            r.leaseState === 'LEASED' || r.leaseState === 'EXPIRED' || Boolean(r.activeContractStart);
                          if (
                            hasLeasedContract &&
                            (r._fieldPermissions?.viewLeasePrice === false || r.activeLeasePrice == null)
                          ) {
                            return (
                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#dce4ec] bg-[#f3f6fa] px-2 py-0.5 text-[11px] text-[#647189]">
                                <EyeOff className="h-3 w-3" /> 无权查看
                              </span>
                            );
                          }
                          return (
                            <span className="font-mono font-medium text-[#191b2e] tabular-nums">
                              {r.activeLeasePrice ? `¥${r.activeLeasePrice}` : '—'}
                            </span>
                          );
                        }
                        case 'activeContractDeposit': {
                          const hasLeasedContract =
                            r.leaseState === 'LEASED' || r.leaseState === 'EXPIRED' || Boolean(r.activeContractStart);
                          if (
                            hasLeasedContract &&
                            (r._fieldPermissions?.viewTenantsDepositMoney === false || r.activeContractDeposit == null)
                          ) {
                            return (
                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#dce4ec] bg-[#f3f6fa] px-2 py-0.5 text-[11px] text-[#647189]">
                                <EyeOff className="h-3 w-3" /> 无权查看
                              </span>
                            );
                          }
                          return (
                            <span className="font-mono text-[#4f5368] tabular-nums">
                              {r.activeContractDeposit ? `¥${r.activeContractDeposit}` : '—'}
                            </span>
                          );
                        }
                        case 'activeContractStart':
                          return <span className="font-mono text-[#4f5368]">{r.activeContractStart || '—'}</span>;
                        case 'activeContractEnd':
                          return <span className="font-mono text-[#4f5368]">{r.activeContractEnd || '—'}</span>;
                        case 'activeGiveDays':
                          return (
                            <span className="font-mono text-[#4f5368]">
                              {typeof r.activeGiveDays === 'number' ? `${r.activeGiveDays}天` : r.activeGiveDays ?? '—'}
                            </span>
                          );
                        case 'totalRentDays':
                          return (
                            <span className="font-mono text-[#4f5368]">
                              {typeof r.totalRentDays === 'number'
                                ? r.totalRentDays
                                  ? `${r.totalRentDays}天`
                                  : '—'
                                : r.totalRentDays ?? '—'}
                            </span>
                          );
                        case 'activePaymentMethod': {
                          return (
                            <span className="text-[#4f5368]">
                              {r.activePaymentMethod
                                ? PAYMENT_PERIOD_CODE_LABELS[r.activePaymentMethod] ?? r.activePaymentMethod
                                : '—'}
                            </span>
                          );
                        }
                        case 'activeContractNature':
                          return (
                            <span className="text-[#4f5368]">
                              {r.activeContractNature
                                ? CONTRACT_NATURE_SHORT_LABELS[r.activeContractNature] ?? r.activeContractNature
                                : '—'}
                            </span>
                          );
                        case 'smartDevices':
                          return (
                            <div className="flex items-center gap-1 text-[10.5px]">
                              {r.hasSmartLock && <span className="rounded bg-[#e4eeff] px-1.5 py-0.5 text-[#185bb1]">门锁</span>}
                              {r.hasSmartElec && <span className="rounded bg-[#edf8f2] px-1.5 py-0.5 text-[#216c54]">电表</span>}
                              {r.hasSmartWater && <span className="rounded bg-[#fef7ec] px-1.5 py-0.5 text-[#9a5b10]">水表</span>}
                              {!r.hasSmartLock && !r.hasSmartElec && !r.hasSmartWater && <span className="text-[#8b8fa3]">—</span>}
                            </div>
                          );
                        case 'pricingAmount':
                          return (
                            <span className="font-mono font-medium text-[#191b2e] tabular-nums">¥{r.pricingAmount}</span>
                          );
                        case 'wegArrearsDays':
                          return (r.wegArrearsDays ?? 0) > 0 ? (
                            <span className="rounded bg-[#fff1f0] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#a43e42]">
                              欠费 {r.wegArrearsDays} 天
                            </span>
                          ) : (
                            <span className="text-[#8b8fa3]">正常</span>
                          );
                        case 'auditStatus': {
                          const auditMap: Record<string, string> = {
                            NOT_REQUIRED: '免审',
                            PENDING: '待审核',
                            APPROVED: '已通过',
                            REJECTED: '已驳回',
                          };
                          return (
                            <span className="text-[#4f5368]">
                              {r.auditStatus ? auditMap[r.auditStatus] ?? r.auditStatus : '免审'}
                            </span>
                          );
                        }
                        case 'verifyStatus': {
                          const verifyMap: Record<string, string> = {
                            UNVERIFIED: '未核验',
                            PENDING: '核验中',
                            VERIFIED: '已核验',
                            PASSED: '已核验',
                            FAILED: '核验失败',
                          };
                          return (
                            <span className="text-[#4f5368]">
                              {r.verifyStatus ? verifyMap[r.verifyStatus] ?? r.verifyStatus : '未核验'}
                            </span>
                          );
                        }
                        case 'businessType':
                          return <span className="text-[#4f5368]">{BUSINESS_TYPE_LABELS[r.businessType] || r.businessType}</span>;
                        case 'leaseState':
                          return <span className={badge.className}>{badge.label}</span>;
                        case 'tenant':
                          return r.activeTenantNameMasked ? (
                            <span className="text-[#4f5368]">
                              {r.activeTenantNameMasked} · {r.activeTenantPhoneMasked}
                            </span>
                          ) : (
                            <span className="text-[#8b8fa3]">—</span>
                          );
                        case 'orientation':
                          return (
                            <span className="text-[#4f5368]">
                              {r.orientation || '—'} {r.floorNumber !== null && r.floorNumber !== undefined ? `/ ${r.floorNumber}F` : ''}
                            </span>
                          );
                        case 'flags':
                          return (
                            <div className="flex flex-nowrap gap-1">
                              <button
                                type="button"
                                onClick={() => void toggleFlag(r, 'isDirty')}
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] ${
                                  r.isDirty ? 'border-[#f3d9a8] bg-[#fef7ec] text-[#9a5b10]' : 'border-[#dce4ec] text-[#8b8fa3]'
                                }`}
                              >
                                <Sparkles className="h-3 w-3" /> {r.isDirty ? '脏房' : '洁净'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void toggleFlag(r, 'isConfiguring')}
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] ${
                                  r.isConfiguring ? 'border-[#bfd6ff] bg-[#e4eeff] text-[#185bb1]' : 'border-[#dce4ec] text-[#8b8fa3]'
                                }`}
                              >
                                <Wrench className="h-3 w-3" /> {r.isConfiguring ? '配置中' : '已配'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void toggleFlag(r, 'isFrozen')}
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] ${
                                  r.isFrozen ? 'border-[#f3c9cb] bg-[#fff6f5] text-[#a43e42]' : 'border-[#dce4ec] text-[#8b8fa3]'
                                }`}
                              >
                                <Lock className="h-3 w-3" /> {r.isFrozen ? '冻结' : '正常'}
                              </button>
                            </div>
                          );
                        default:
                          return '—';
                      }
                    };
                    return (
                      <tr key={r.id} className="hover:bg-[#f8fbff]">
                        <td
                          className={`w-[36px] min-w-[36px] px-2.5 ${rowPadClass} ${
                            frozenColCount > 0 ? 'sticky left-0 z-10 bg-white' : ''
                          }`}
                        >
                          <input
                            type="checkbox"
                            aria-label={`选择 ${r.houseCode}-${r.roomNumber}`}
                            checked={selectedRoomIds.includes(r.id)}
                            onChange={(e) => {
                              setSelectedRoomIds((prev) =>
                                e.target.checked ? [...prev, r.id] : prev.filter((id) => id !== r.id),
                              );
                            }}
                          />
                        </td>
                        {visibleColumns.map((col) => {
                          const cp = getStickyCellProps(col.key);
                          return (
                            <td key={col.key} className={cp.className} style={cp.style}>
                              {renderColCell(col.key)}
                            </td>
                          );
                        })}
                        <td className="mw-qft-sticky-right">
                          <div className="flex items-center justify-end gap-1.5">
                            {r.leaseState === 'VACANT' ? (
                              <button
                                type="button"
                                onClick={() => runRoomAction(r, 'register_tenant')}
                                className="mw-qft-btn-register"
                              >
                                登记
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedRoomInitialTab('info');
                                  setSelectedRoom(r);
                                }}
                                className="mw-qft-btn-view"
                              >
                                查看
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setViewMenuOpen(false);
                                setBatchMenuOpen(false);
                                setLandlordActionMenu(null);
                                setRoomActionMenu((prev) =>
                                  prev?.room.id === r.id
                                    ? null
                                    : {
                                        room: r,
                                        x: Math.min(Math.max(12, rect.right - 220), window.innerWidth - 232),
                                        y: Math.min(rect.bottom + 4, window.innerHeight - 360),
                                      },
                                );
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
                  })}
                </tbody>
              </table>
            </div>
            <QftPagination
              page={page}
              pageSize={pageSize}
              total={rooms.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
              leftSummary={`【总租客租金：¥${totalRoomRent.toFixed(2)}元 | 总租客押金：¥${totalRoomDeposit.toFixed(2)}元】`}
              rightMeta={`合计 ${stats?.totalRooms ?? rooms.length} 间：未租 ${(stats?.vacantRooms ?? 0) + (stats?.reservedRooms ?? 0)} 间、已租 ${stats?.leasedRooms ?? 0} 间`}
            />
          </div>
        )}
        </div>

        {/* Inline Floating State-Driven Action Menu Popover (Card & Table 更多 ▼) */}
        {roomActionMenu && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ left: roomActionMenu.x, top: roomActionMenu.y }}
            className="mw-popover fixed z-50 w-[228px] p-2 text-[12px]"
          >
            <div className="mb-1 flex items-center justify-between border-b border-[#f0f4f9] px-2 pb-1.5">
              <span className="truncate font-semibold text-[#191b2e]">
                {roomActionMenu.room.doorNumber} · {roomActionMenu.room.roomNumber}
              </span>
              <span className="text-[10.5px] text-[#8b8fa3]">
                {ROOM_LEASE_BADGES[roomActionMenu.room.leaseState]?.label}
              </span>
            </div>
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {(() => {
                const mr = roomActionMenu.room;
                const openRoomTab = (tab: DetailTabKey) => {
                  setRoomActionMenu(null);
                  setSelectedRoomInitialTab(tab);
                  setSelectedRoom(mr);
                };
                if (mr.leaseState === 'VACANT') {
                  return (
                    <>
                      <div className="px-2 pt-0.5 text-[10.5px] font-medium text-[#8b8fa3]">租客管理</div>
                      <button type="button" onClick={() => runRoomAction(mr, 'register_tenant')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left font-medium text-[#245ce5] hover:bg-[#e4eeff]/60">
                        <span>登记租客</span>
                      </button>
                      <button type="button" onClick={() => runRoomAction(mr, 'register_deposit')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#9a5b10] hover:bg-[#fef7ec]">
                        <span>登记定金</span>
                      </button>
                      <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">维修/保洁</div>
                      <button type="button" onClick={() => runRoomAction(mr, 'repair')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                        <span>登记维修</span>
                      </button>
                      <button type="button" onClick={() => runRoomAction(mr, 'clean')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                        <span>登记保洁</span>
                      </button>
                      <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">更多操作</div>
                      <button type="button" onClick={() => runRoomAction(mr, 'quick_bill')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                        <span>快速做账</span>
                      </button>
                      <button type="button" onClick={() => openRoomTab('follow_ups')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                        <span>添加跟进</span>
                      </button>
                      <button type="button" onClick={() => openRoomTab('memos')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                        <span>添加备忘</span>
                      </button>
                      <button type="button" onClick={() => openRoomTab('info')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                        <span>查看房间</span>
                      </button>
                      {canAssignButlerForBiz(mr.businessType) && (
                        <button
                          type="button"
                          onClick={() => {
                            setRoomActionMenu(null);
                            setButlerModalState({
                              open: true,
                              mode: 'ROOM_BUTLER',
                              target: {
                                id: mr.id,
                                housingId: mr.housingId,
                                roomId: mr.id,
                                businessType: mr.businessType,
                                communityName: mr.communityName,
                                houseCode: mr.houseCode,
                                doorNumber: mr.doorNumber,
                                roomNumber: mr.roomNumber,
                                currentButlerId: mr.roomButlerMemberId ?? mr.butlerMemberId ?? null,
                                currentButlerName: mr.roomButlerName ?? mr.butlerName ?? null,
                              },
                            });
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
                        >
                          <span>添加出房管家</span>
                          <UserCog className="h-3.5 w-3.5 text-[#245ce5]" />
                        </button>
                      )}
                      {canEditSalesmanForBiz(mr.businessType) && (
                        <button
                          type="button"
                          onClick={() => {
                            setRoomActionMenu(null);
                            setBatchSalesmanInit({
                              oldSalesmanId: mr.salesmanMemberId || undefined,
                              side: 'ROOM',
                            });
                            setBatchSalesmanOpen(true);
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
                        >
                          <span>批量修改业务员</span>
                          <Users className="h-3.5 w-3.5 text-[#245ce5]" />
                        </button>
                      )}
                      <button type="button" onClick={() => runRoomAction(mr, 'delivery_assets')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                        <span>交割物品清单</span>
                      </button>
                      {hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) && mr.businessType === 'JOINT' && (
                        <button
                          type="button"
                          onClick={() => {
                            setRoomActionMenu(null);
                            setModalError(null);
                            setDeleteRoomTarget(mr);
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
                        >
                          <span>移入回收站</span>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">房态操作</div>
                      <button type="button" onClick={() => { setRoomActionMenu(null); void toggleFlag(mr, 'isDirty'); }} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#526077] hover:bg-[#f3f6fa]">
                        <span>{mr.isDirty ? '取消脏房' : '设为脏房'}</span>
                      </button>
                      <button type="button" onClick={() => { setRoomActionMenu(null); void toggleFlag(mr, 'isConfiguring'); }} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#526077] hover:bg-[#f3f6fa]">
                        <span>{mr.isConfiguring ? '取消配置' : '设为配置'}</span>
                      </button>
                      <button type="button" onClick={() => { setRoomActionMenu(null); void toggleFlag(mr, 'isFrozen'); }} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#526077] hover:bg-[#f3f6fa]">
                        <span>{mr.isFrozen ? '取消冻结' : '冻结房间'}</span>
                      </button>
                    </>
                  );
                }
                return (
                  <>
                    <div className="px-2 pt-0.5 text-[10.5px] font-medium text-[#8b8fa3]">账单管理</div>
                    <button type="button" onClick={() => openRoomTab('tenant_bills')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left font-medium text-[#245ce5] hover:bg-[#e4eeff]/60">
                      <span>租客账单</span>
                    </button>
                    <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">生成合同</div>
                    <button type="button" onClick={() => openRoomTab('contracts')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>电子合同</span>
                    </button>
                    <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">维修/保洁</div>
                    <button type="button" onClick={() => runRoomAction(mr, 'repair')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>登记维修</span>
                    </button>
                    <button type="button" onClick={() => runRoomAction(mr, 'clean')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>登记保洁</span>
                    </button>
                    <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">退/转/换/移/续</div>
                    <button type="button" onClick={() => runRoomAction(mr, 'checkout')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]">
                      <span>退房</span>
                    </button>
                    <button type="button" onClick={() => runRoomAction(mr, 'transfer')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#9a5b10] hover:bg-[#fef7ec]">
                      <span>转租</span>
                    </button>
                    <button type="button" onClick={() => runRoomAction(mr, 'exchange')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>换房</span>
                    </button>
                    <button type="button" onClick={() => runRoomAction(mr, 'renew')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>续约</span>
                    </button>
                    <button type="button" onClick={() => runRoomAction(mr, 'extend')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>延期</span>
                    </button>
                    <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">代金券</div>
                    <button type="button" onClick={() => runRoomAction(mr, 'cash_coupon')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#9a5b10] hover:bg-[#fef7ec]">
                      <span>现金抵用券</span>
                    </button>
                    <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">更多操作</div>
                    <button type="button" onClick={() => runRoomAction(mr, 'quick_bill')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>快速做账</span>
                    </button>
                    <button type="button" onClick={() => runRoomAction(mr, 'add_arrears')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]">
                      <span>添加欠费</span>
                    </button>
                    <button type="button" onClick={() => openRoomTab('follow_ups')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>添加跟进</span>
                    </button>
                    <button type="button" onClick={() => openRoomTab('memos')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>添加备忘</span>
                    </button>
                    {canAssignButlerForBiz(mr.businessType) && (
                      <button
                        type="button"
                        onClick={() => {
                          setRoomActionMenu(null);
                          setButlerModalState({
                            open: true,
                            mode: 'ROOM_BUTLER',
                            target: {
                              id: mr.id,
                              housingId: mr.housingId,
                              roomId: mr.id,
                              businessType: mr.businessType,
                              communityName: mr.communityName,
                              houseCode: mr.houseCode,
                              doorNumber: mr.doorNumber,
                              roomNumber: mr.roomNumber,
                              currentButlerId: mr.roomButlerMemberId ?? mr.butlerMemberId ?? null,
                              currentButlerName: mr.roomButlerName ?? mr.butlerName ?? null,
                            },
                          });
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
                      >
                        <span>添加出房管家</span>
                        <UserCog className="h-3.5 w-3.5 text-[#245ce5]" />
                      </button>
                    )}
                    {canEditSalesmanForBiz(mr.businessType) && (
                      <button
                        type="button"
                        onClick={() => {
                          setRoomActionMenu(null);
                          setBatchSalesmanInit({
                            oldSalesmanId: mr.salesmanMemberId || undefined,
                            side: 'ROOM',
                          });
                          setBatchSalesmanOpen(true);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
                      >
                        <span>批量修改业务员</span>
                        <Users className="h-3.5 w-3.5 text-[#245ce5]" />
                      </button>
                    )}
                    <button type="button" onClick={() => runRoomAction(mr, 'delivery_assets')} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]">
                      <span>交割物品清单</span>
                    </button>
                    {hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) && mr.leaseState === 'EXPIRED' && mr.businessType === 'JOINT' && (
                      <button
                        type="button"
                        onClick={() => {
                          setRoomActionMenu(null);
                          setModalError(null);
                          setDeleteRoomTarget(mr);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
                      >
                        <span>移入回收站</span>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">房态操作</div>
                    <button type="button" onClick={() => { setRoomActionMenu(null); void toggleFlag(mr, 'isDirty'); }} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#526077] hover:bg-[#f3f6fa]">
                      <span>{mr.isDirty ? '取消脏房' : '设为脏房'}</span>
                    </button>
                    <button type="button" onClick={() => { setRoomActionMenu(null); void toggleFlag(mr, 'isConfiguring'); }} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#526077] hover:bg-[#f3f6fa]">
                      <span>{mr.isConfiguring ? '取消配置' : '设为配置'}</span>
                    </button>
                    <button type="button" onClick={() => { setRoomActionMenu(null); void toggleFlag(mr, 'isFrozen'); }} className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#526077] hover:bg-[#f3f6fa]">
                      <span>{mr.isFrozen ? '取消冻结' : '冻结房间'}</span>
                    </button>
                  </>
                );
              })()}
            </div>
          </div>
        )}

        {/* Landlord Row Action Popover (房东信息 更多 ▼) */}
        {landlordActionMenu && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ left: landlordActionMenu.x, top: landlordActionMenu.y }}
            className="mw-popover fixed z-50 w-[200px] p-2 text-[12px]"
          >
            <div className="mb-1 flex items-center justify-between border-b border-[#f0f4f9] px-2 pb-1.5">
              <span className="truncate font-semibold text-[#191b2e]">{landlordActionMenu.title}</span>
            </div>
            <div className="space-y-0.5">
              <div className="px-2 pt-0.5 text-[10.5px] font-medium text-[#8b8fa3]">账单管理</div>
              <button
                type="button"
                onClick={() => {
                  const hid = landlordActionMenu.housingId;
                  setLandlordActionMenu(null);
                  setSelectedLandlordDetail({ housingId: hid, initialTab: 'landlord_bills' });
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
              >
                <span>房东账单</span>
              </button>
              <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">房东管理</div>
              {hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const hid = landlordActionMenu.housingId;
                      setLandlordActionMenu(null);
                      setLandlordModalState({ open: true, mode: 'edit', housingId: hid });
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left font-medium text-[#245ce5] hover:bg-[#e4eeff]/60"
                  >
                    <span>修改房东</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const hid = landlordActionMenu.housingId;
                      setLandlordActionMenu(null);
                      setLandlordModalState({ open: true, mode: 'perfect', housingId: hid });
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
                  >
                    <span>完善房东</span>
                  </button>
                </>
              )}
              {canAssignButlerForBiz(landlordActionMenu.businessType) && (
                <button
                  type="button"
                  onClick={() => {
                    const m = landlordActionMenu;
                    setLandlordActionMenu(null);
                    setButlerModalState({
                      open: true,
                      mode: 'HOUSING_BUTLER',
                      target: {
                        id: m.housingId,
                        housingId: m.housingId,
                        businessType: m.businessType,
                        communityName: m.communityName,
                        houseCode: m.houseCode,
                        doorNumber: m.doorNumber,
                        currentButlerId: m.housingButlerMemberId ?? null,
                        currentButlerName: m.housingButlerName ?? null,
                      },
                    });
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
                >
                  <span>添加管家</span>
                  <UserCog className="h-3.5 w-3.5 text-[#245ce5]" />
                </button>
              )}
              {canAddRoomForBiz(landlordActionMenu.businessType) && (
                <button
                  type="button"
                  onClick={() => {
                    const m = landlordActionMenu;
                    setLandlordActionMenu(null);
                    setModalError(null);
                    setAddRoomForm({
                      roomNumber: m.businessType === 'CENTRALIZED' ? `${101 + m.roomCount}` : `${String.fromCharCode(65 + m.roomCount)}室`,
                      pricingAmount: m.defaultPrice,
                      floorNumber: 3,
                      roomTypeName: '',
                    });
                    setAddRoomHousing({ housingId: m.housingId, title: m.title, businessType: m.businessType });
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
                >
                  <span>{landlordActionMenu.businessType === 'CENTRALIZED' ? '编辑房间分配' : '添加房间'}</span>
                  <Plus className="h-3.5 w-3.5 text-[#245ce5]" />
                </button>
              )}
              <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">更多操作</div>
              {canEditSalesmanForBiz(landlordActionMenu.businessType) && (
                <button
                  type="button"
                  onClick={() => {
                    const m = landlordActionMenu;
                    setLandlordActionMenu(null);
                    setBatchSalesmanInit({
                      oldSalesmanId: m.housingSalesmanMemberId || undefined,
                      side: 'LANDLORD',
                    });
                    setBatchSalesmanOpen(true);
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
                >
                  <span>批量修改业务员</span>
                  <Users className="h-3.5 w-3.5 text-[#245ce5]" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const hid = landlordActionMenu.housingId;
                  setLandlordActionMenu(null);
                  setSelectedLandlordDetail({ housingId: hid, initialTab: 'patrols' });
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
              >
                <span>巡房计划</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const hid = landlordActionMenu.housingId;
                  setLandlordActionMenu(null);
                  setSelectedLandlordDetail({ housingId: hid, initialTab: 'follow_ups' });
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
              >
                <span>添加跟进</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const hid = landlordActionMenu.housingId;
                  setLandlordActionMenu(null);
                  setSelectedLandlordDetail({ housingId: hid, initialTab: 'memos' });
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
              >
                <span>添加备忘</span>
              </button>
              {hasPermission(AUTH_CODES.LEASE_HOUSING_TRANSFER_STORE) && (
                <>
                  <div className="px-2 pt-1 text-[10.5px] font-medium text-[#8b8fa3]">房源转移</div>
                  <button
                    type="button"
                    onClick={() => {
                      const m = landlordActionMenu;
                      setLandlordActionMenu(null);
                      setTransferStorePreselectedIds([m.housingId]);
                      setTransferStoreDefaultStoreId(m.storeId);
                      setTransferStoreOpen(true);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
                  >
                    <span>本店/本组转移</span>
                    <ArrowLeftRight className="h-3.5 w-3.5 text-[#245ce5]" />
                  </button>
                </>
              )}
              {landlordActionMenu.canTrash && (
                <button
                  type="button"
                  onClick={() => {
                    const m = landlordActionMenu;
                    setLandlordActionMenu(null);
                    setModalError(null);
                    setDeleteHousingTarget({ housingId: m.housingId, title: m.title });
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
                >
                  <span>移入回收站</span>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Quick Tag Editor Modal */}
        {tagEditRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4" onClick={() => setTagEditRoom(null)}>
            <form
              onSubmit={(e) => void saveRoomTags(e)}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md space-y-3 rounded-[16px] bg-white p-5 shadow-2xl text-[12.5px]"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[#191b2e]">
                  编辑特色标签 · {tagEditRoom.room.doorNumber} {tagEditRoom.room.roomNumber}
                </h3>
                <button type="button" onClick={() => setTagEditRoom(null)} className="text-[#8b8fa3] hover:text-[#191b2e]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div>
                <label className="mb-1 block text-[12px] text-[#526077]">标签列表（逗号、顿号或空格分隔）</label>
                <input
                  type="text"
                  value={tagEditRoom.tagsText}
                  onChange={(e) => setTagEditRoom((p) => (p ? { ...p, tagsText: e.target.value } : null))}
                  placeholder="例如：近地铁, 独卫, 朝南, 可短租"
                  className="w-full rounded-[8px] border border-[#dce4ec] px-3 py-2 text-[12.5px] focus:border-[#245ce5] focus:outline-none"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {['近地铁', '独卫', '带阳台', '精装修', '电梯房', '民水民电'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() =>
                        setTagEditRoom((p) => {
                          if (!p) return null;
                          const curr = p.tagsText
                            .split(/[,，、\s]+/)
                            .map((s) => s.trim())
                            .filter(Boolean);
                          const next = curr.includes(preset) ? curr.filter((x) => x !== preset) : [...curr, preset];
                          return { ...p, tagsText: next.join(', ') };
                        })
                      }
                      className="rounded-full border border-[#dce4ec] bg-[#f8fafc] px-2.5 py-0.5 text-[11px] text-[#475569] hover:border-[#245ce5] hover:text-[#245ce5]"
                    >
                      + {preset}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setTagEditRoom(null)} className="mw-btn-secondary px-3 py-1.5 text-[12px]">
                  取消
                </button>
                <button type="submit" disabled={tagEditRoom.saving} className="mw-btn-primary px-4 py-1.5 text-[12px] font-medium">
                  {tagEditRoom.saving ? '保存中...' : '保存标签'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* QFT 360° ROOM DETAIL CENTERED MODAL */}
        {selectedRoom && (
          <RoomDetailModal
            room={selectedRoom}
            companyId={profile?.companyId || ''}
            initialTab={selectedRoomInitialTab}
            canWrite={hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE)}
            canStateChange={hasPermission(AUTH_CODES.LEASE_ROOM_STATE_CHANGE)}
            canEditTenant={canEditTenantForBiz(selectedRoom.businessType)}
            canAssignButler={canAssignButlerForBiz(selectedRoom.businessType)}
            canEditStaff={canEditSalesmanForBiz(selectedRoom.businessType)}
            canLookHousingInfo={canLookHousingInfoForBiz(selectedRoom.businessType)}
            canLookTenantInfo={canLookTenantInfoForBiz(selectedRoom.businessType)}
            hasOverlayOpen={Boolean(
              singleStaffTarget ||
                butlerModalState.open ||
                tenantModalState.open ||
                landlordModalState.open ||
                selectedLandlordDetail ||
                deliveryModalRoom ||
                deleteRoomTarget ||
                editRoomTarget ||
                checkoutRoom ||
                renewModalRoom ||
                extendModalRoom ||
                subleaseModalRoom ||
                exchangeModalRoom ||
                depositModalRoom ||
                refundDepositRoom ||
                billModalRoom ||
                billsModalRoom ||
                workOrderModal ||
                couponModalRoom ||
                addRoomHousing,
            )}
            onClose={() => {
              setSelectedRoom(null);
              setSelectedRoomInitialTab(undefined);
            }}
            onRunRoomAction={(action) => void runRoomAction(selectedRoom, action)}
            onToggleFlag={(field) => toggleFlag(selectedRoom, field)}
            onOpenDelivery={() => setDeliveryModalRoom(selectedRoom)}
            onRequestDeleteRoom={() => setDeleteRoomTarget(selectedRoom)}
            onRemoteDeviceCmd={handleRemoteDeviceCmd}
            onProfileChanged={refreshRooms}
            onOpenLandlordDetail={(hid) => {
              setSelectedRoom(null);
              setSelectedRoomInitialTab(undefined);
              setSelectedLandlordDetail({ housingId: hid, initialTab: 'info' });
            }}
            onOpenEditTenant={(contractId, editMode) => {
              setTenantModalState({
                open: true,
                mode: editMode,
                roomId: selectedRoom.id,
                contractId,
              });
            }}
            onAssignRoomButler={(r) => {
              setButlerModalState({
                open: true,
                mode: 'ROOM_BUTLER',
                target: {
                  id: r.id,
                  housingId: r.housingId,
                  roomId: r.id,
                  businessType: r.businessType,
                  communityName: r.communityName,
                  houseCode: r.houseCode,
                  doorNumber: r.doorNumber,
                  roomNumber: r.roomNumber,
                  currentButlerId: r.roomButlerMemberId ?? r.butlerMemberId ?? null,
                  currentButlerName: r.roomButlerName ?? r.butlerName ?? null,
                },
              });
            }}
            onEditRoomStaff={(r) => {
              setSingleStaffTarget({
                scope: 'ROOM',
                housingId: r.housingId,
                roomId: r.id,
                title: `${r.communityName || ''} ${r.doorNumber || ''} ${r.roomNumber}`.trim(),
                salesmanMemberId: r.salesmanMemberId ?? null,
                helperMemberId: r.helperMemberId ?? null,
                butlerMemberId: r.butlerMemberId ?? null,
                roomButlerMemberId: r.roomButlerMemberId ?? null,
              });
            }}
          />
        )}

        {/* QFT 15-TAB LANDLORD DETAIL CENTERED MODAL */}
        {selectedLandlordDetail && (
          <LandlordDetailModal
            housingId={selectedLandlordDetail.housingId}
            initialTab={selectedLandlordDetail.initialTab}
            canWrite={hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE)}
            canTrash={hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE)}
            onClose={() => setSelectedLandlordDetail(null)}
            onOpenRoom={(roomId) => {
              const target = (roomsRaw || []).find((x) => x.id === roomId);
              if (target) {
                setSelectedLandlordDetail(null);
                setSelectedRoomInitialTab('info');
                setSelectedRoom(target);
              }
            }}
            onAddRoom={(hid, title, defaultPrice) => {
              setSelectedLandlordDetail(null);
              setModalError(null);
              const matchedRoom = (roomsRaw || []).find((x) => x.housingId === hid);
              const existingCnt = (roomsRaw || []).filter((x) => x.housingId === hid).length;
              const biz = matchedRoom?.businessType || (businessType === 'CENTRALIZED' ? 'CENTRALIZED' : 'JOINT');
              setAddRoomForm({
                roomNumber: biz === 'CENTRALIZED' ? `${101 + existingCnt}` : `${String.fromCharCode(65 + existingCnt)}室`,
                pricingAmount: defaultPrice,
                floorNumber: 3,
                roomTypeName: '',
              });
              setAddRoomHousing({ housingId: hid, title, businessType: biz });
            }}
            onDeleteHousing={(hid, title) => {
              setSelectedLandlordDetail(null);
              setModalError(null);
              setDeleteHousingTarget({ housingId: hid, title });
            }}
            onEditLandlord={(hid, editMode) => {
              setLandlordModalState({
                open: true,
                mode: editMode,
                housingId: hid,
              });
            }}
            onAssignButler={(hid, meta) => {
              setButlerModalState({
                open: true,
                mode: 'HOUSING_BUTLER',
                target: {
                  id: hid,
                  housingId: hid,
                  businessType: meta.businessType,
                  communityName: meta.communityName,
                  houseCode: meta.houseCode,
                  doorNumber: meta.doorNumber,
                  currentButlerId: meta.butlerId ?? null,
                  currentButlerName: meta.butlerName ?? null,
                },
              });
            }}
            onEditStaff={(hid, meta) => {
              setSingleStaffTarget({
                scope: 'HOUSING',
                housingId: hid,
                title: meta.title,
                salesmanMemberId: meta.salesmanMemberId ?? null,
                helperMemberId: meta.helperMemberId ?? null,
                butlerMemberId: meta.butlerMemberId ?? null,
              });
            }}
          />
        )}

        {/* Batch Pricing Modal */}
        {batchPriceOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleBatchPricing(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl text-[12px]">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">批量调整挂牌月租 ({selectedRoomIds.length} 间)</h3>
              {modalError && <div className="rounded-lg border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[#a43e42]">{modalError}</div>}
              <div>
                <label className="mb-1 block text-[#526077]">调价方式</label>
                <MwSelect
                  size="md"
                  value={batchPriceForm.mode}
                  onChange={(e) => setBatchPriceForm({ ...batchPriceForm, mode: e.target.value as typeof batchPriceForm.mode })}
                  className="w-full"
                >
                  <option value="DELTA_AMOUNT">统一加价 / 降价 (按固定金额 ± 元)</option>
                  <option value="DELTA_PCT">按百分比上浮 / 下调 (%)</option>
                  <option value="FIXED">统一设置为指定月租 (元)</option>
                </MwSelect>
              </div>
              <div>
                <label className="mb-1 block text-[#526077]">
                  {batchPriceForm.mode === 'FIXED'
                    ? '统一新月租金额 (元)'
                    : batchPriceForm.mode === 'DELTA_AMOUNT'
                      ? '增减金额 (正数涨价，负数降价如 -100)'
                      : '调整百分比 (正数上调，负数下调如 -5)'}
                </label>
                <input
                  required
                  placeholder={batchPriceForm.mode === 'FIXED' ? '如 2900' : batchPriceForm.mode === 'DELTA_AMOUNT' ? '如 100 或 -100' : '如 5 或 -5'}
                  value={batchPriceForm.value}
                  onChange={(e) => setBatchPriceForm({ ...batchPriceForm, value: e.target.value })}
                  className="h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setBatchPriceOpen(false)} className="mw-btn-secondary px-3.5 py-2">
                  取消
                </button>
                <button type="submit" className="mw-btn-primary px-4 py-2 font-medium">
                  确认批量调价
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Column Config Modal (UserViewPreference + Freeze + Density) */}
        {columnModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/30 p-4">
            <div className="w-full max-w-2xl space-y-4 rounded-[18px] bg-white p-5 shadow-xl">
              <div className="flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[#191b2e]">列表自定义列、冻结与行高 ({viewCode})</h3>
                <button type="button" onClick={() => setColumns(baseColumns)} className="text-[11.5px] text-[#245ce5] hover:underline">
                  恢复默认 {baseColumns.length} 列
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3 rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3 text-[12px]">
                <label className="space-y-1">
                  <span className="text-[#526077]">左侧列冻结数量 (0~5 列)</span>
                  <MwSelect
                    size="sm"
                    value={String(frozenColCount)}
                    onChange={(e) => setFrozenColCount(Number(e.target.value))}
                    className="w-full"
                  >
                    {[0, 1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={String(n)}>
                        {n === 0 ? '不冻结' : `冻结前 ${n} 列`}
                      </option>
                    ))}
                  </MwSelect>
                </label>
                <label className="space-y-1">
                  <span className="text-[#526077]">表格行高密度</span>
                  <MwSelect
                    size="sm"
                    value={rowDensity}
                    onChange={(e) => setRowDensity(e.target.value as 'COMPACT' | 'DEFAULT' | 'RELAXED')}
                    className="w-full"
                  >
                    <option value="COMPACT">{ROW_DENSITY_LABELS.COMPACT}</option>
                    <option value="DEFAULT">{ROW_DENSITY_LABELS.DEFAULT}</option>
                    <option value="RELAXED">{ROW_DENSITY_LABELS.RELAXED}</option>
                  </MwSelect>
                </label>
              </div>
              <div className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto pr-1">
                {columns.map((col, idx) => (
                  <label key={col.key} className="flex cursor-pointer items-center justify-between rounded-lg border border-[#dce4ec] px-3 py-2 text-[12.5px]">
                    <span>{col.label}</span>
                    <input
                      type="checkbox"
                      checked={col.visible}
                      onChange={(e) => {
                        const next = [...columns];
                        next[idx] = { ...col, visible: e.target.checked };
                        setColumns(next);
                      }}
                    />
                  </label>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setColumnModalOpen(false)} className="mw-btn-secondary px-3 py-1.5 text-[12px]">
                  取消
                </button>
                <button type="button" onClick={() => void saveColumnsPreference()} className="mw-btn-primary px-3.5 py-1.5 text-[12px]">
                  保存列与冻结配置
                </button>
              </div>
            </div>
          </div>
        )}

        {/* M4 Full RegisterLandlordModal (create / edit / perfect + centralized 3-step) */}
        <RegisterLandlordModal
          open={landlordModalState.open}
          mode={landlordModalState.mode}
          defaultBusinessType={landlordModalState.defaultBusinessType}
          housingId={landlordModalState.housingId}
          onClose={() => setLandlordModalState((prev) => ({ ...prev, open: false }))}
          onSuccess={async (msg) => {
            setStatusNotice(msg || '房东房源信息已保存');
            await refreshRooms();
          }}
        />

        {/* M4 Full RegisterTenantModal (create / edit / perfect + frozen precheck + CRM prefill) */}
        <RegisterTenantModal
          open={tenantModalState.open}
          mode={tenantModalState.mode}
          roomId={tenantModalState.roomId}
          contractId={tenantModalState.contractId}
          crmPrefill={tenantModalState.crmPrefill}
          onClose={() => setTenantModalState((prev) => ({ ...prev, open: false }))}
          onUnfreezeSuccess={async () => {
            setStatusNotice('房间已解除冻结');
            await refreshRooms();
          }}
          onSuccess={async (msg) => {
            setCrmPrefillState(null);
            setSelectedRoom(null);
            setStatusNotice(msg || '租客签约与账单已保存');
            await refreshRooms();
          }}
        />

        {/* M4 Butler Assign Modal (HOUSING_BUTLER / ROOM_BUTLER) */}
        <ButlerAssignModal
          open={butlerModalState.open}
          mode={butlerModalState.mode}
          target={butlerModalState.target}
          onClose={() => setButlerModalState((prev) => ({ ...prev, open: false }))}
          onSaved={async (msg) => {
            setStatusNotice(msg);
            await refreshRooms();
          }}
        />

        {/* M4 Batch Transfer Salesman Modal */}
        <BatchTransferSalesmanModal
          open={batchSalesmanOpen}
          defaultBusinessType={(businessType === 'WHOLE' || businessType === 'CENTRALIZED' ? businessType : 'JOINT')}
          defaultOldSalesmanId={batchSalesmanInit.oldSalesmanId}
          defaultSide={batchSalesmanInit.side}
          preselectedRoomIds={selectedRoomIds}
          onClose={() => {
            setBatchSalesmanOpen(false);
            setBatchSalesmanInit({ side: subView === 'rooms' ? 'ROOM' : 'LANDLORD' });
          }}
          onSaved={async (msg) => {
            setStatusNotice(msg);
            setSelectedRoomIds([]);
            await refreshRooms();
          }}
        />

        {/* M4 Single Staff Edit Modal (PATCH /housings/:id/staff & /rooms/:id/staff) */}
        <SingleStaffEditModal
          open={Boolean(singleStaffTarget)}
          target={singleStaffTarget}
          onClose={() => setSingleStaffTarget(null)}
          onSaved={async (msg) => {
            setStatusNotice(msg);
            await refreshRooms();
          }}
        />

        {/* M4 Store / Group Transfer Modal */}
        <TransferStoreModal
          open={transferStoreOpen}
          defaultBusinessType={(businessType === 'WHOLE' || businessType === 'CENTRALIZED' ? businessType : 'JOINT')}
          defaultBeforeStoreId={transferStoreDefaultStoreId}
          preselectedHousingIds={transferStorePreselectedIds}
          onClose={() => setTransferStoreOpen(false)}
          onTransferred={async (msg) => {
            setStatusNotice(msg);
            await refreshRooms();
          }}
        />

        {/* CRM -> Property Room Picker Modal (when ?action=registerTenant without roomId) */}
        {crmRoomPickerOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/40 p-4">
            <div className="w-full max-w-lg space-y-4 rounded-[16px] bg-white p-5 shadow-2xl">
              <div className="flex items-center justify-between border-b border-[#e5eaf2] pb-2.5">
                <h3 className="text-[15px] font-semibold text-[#191b2e]">
                  从私海客源直接签约 — 请选择空置房间
                </h3>
                <button
                  type="button"
                  onClick={() => setCrmRoomPickerOpen(false)}
                  className="rounded p-1 text-[#8b8fa3] hover:bg-[#f3f6fa]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {crmPrefillState && (
                <div className="rounded-[8px] border border-[#bfd6ff] bg-[#e4eeff]/70 px-3 py-2 text-[12px] text-[#185bb1]">
                  意向租客：<span className="font-semibold">{crmPrefillState.prefillName || '未命名'}</span>
                  {crmPrefillState.prefillPhone ? ` · ${crmPrefillState.prefillPhone}` : ''}
                </div>
              )}
              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#4f5368]">
                  选择空置可用房间（当前页可租房源）
                </label>
                <MwSelect
                  size="md"
                  value={crmSelectedRoomId}
                  onChange={(e) => setCrmSelectedRoomId(e.target.value)}
                  className="w-full"
                >
                  <option value="">请选择空置房间...</option>
                  {(roomsRaw || [])
                    .filter((r) => r.leaseState === 'VACANT' && !r.isFrozen)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.communityName || ''} {r.doorNumber || ''} · {r.roomNumber}（¥{r.pricingAmount}/月）
                      </option>
                    ))}
                </MwSelect>
                <p className="mt-1.5 text-[11px] text-[#8b8fa3]">
                  也可先关闭此弹窗，直接在房态列表或房态图中点击任意空房的“登记”按钮带入签约。
                </p>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCrmRoomPickerOpen(false)}
                  className="mw-btn-secondary px-3.5 py-1.5 text-[12.5px]"
                >
                  稍后自选房间
                </button>
                <button
                  type="button"
                  disabled={!crmSelectedRoomId}
                  onClick={() => {
                    if (!crmSelectedRoomId) return;
                    setCrmRoomPickerOpen(false);
                    setTenantModalState({
                      open: true,
                      mode: 'create',
                      roomId: crmSelectedRoomId,
                      crmPrefill: crmPrefillState,
                    });
                  }}
                  className="mw-btn-primary px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-50"
                >
                  进入租客签约
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Quick Bill Modal from Room */}
        {billModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleQuickBill(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                快速做账 — {billModalRoom.houseCode} · {billModalRoom.roomNumber}
              </h3>
              {renderModalError()}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">收费对象</label>
                <input required placeholder="请输入收费对象姓名" value={billForm.counterpartyName} onChange={(e) => setBillForm({ ...billForm, counterpartyName: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">应收金额 (元)</label>
                <input required placeholder="例如 200 或 200.50" value={billForm.amount} onChange={(e) => setBillForm({ ...billForm, amount: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono" />
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">摘要备注</label>
                <input required value={billForm.remark} onChange={(e) => setBillForm({ ...billForm, remark: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setBillModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                  取消
                </button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                  确认入账
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Quick 2-Step Checkout Modal from Room */}
        {checkoutRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <div className="w-full max-w-md space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="text-[16px] font-semibold text-[#191b2e]">
                  {checkoutStep === 1 ? '步骤 1/2：退房清算试算' : '步骤 2/2：确认退款银行账户'} — {checkoutRoom.houseCode} · {checkoutRoom.roomNumber}
                </h3>
              </div>
              {renderModalError()}
              {checkoutStep === 1 ? (
                <>
                  {checkoutPreview?.latestWechatCheckout && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#bfd6ff] bg-[#e4eeff] p-2.5 text-[12px] text-[#185bb1]">
                      <span>小程序退房申请：{checkoutPreview.latestWechatCheckout.expectedDate}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setCheckoutDate(checkoutPreview.latestWechatCheckout!.expectedDate);
                          setCheckoutBank({
                            accountName: checkoutPreview.latestWechatCheckout!.refundAccountName || matchedContract?.counterpartyNameSnapshot || '',
                            bankName: checkoutPreview.latestWechatCheckout!.refundBankName || '中国工商银行',
                            accountNo: checkoutPreview.latestWechatCheckout!.refundAccountMasked || '',
                          });
                        }}
                        className="rounded bg-white px-2 py-0.5 font-medium text-[#245ce5]"
                      >
                        带入申请信息
                      </button>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">实际退房日</label>
                      <input type="date" value={checkoutDate} onChange={(e) => setCheckoutDate(e.target.value)} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                    </div>
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">退房原因</label>
                      <MwSelect
                        size="md"
                        value={checkoutTypeCode}
                        onChange={(e) => setCheckoutTypeCode(e.target.value)}
                        className="mt-1 w-full"
                      >
                        <option value="normal_expire">正常到期</option>
                        <option value="early_tenant">提前退房</option>
                        <option value="breach">违约退房</option>
                      </MwSelect>
                    </div>
                  </div>
                  {checkoutPreview && (
                    <div className="space-y-1.5 rounded-[12px] border border-[#dce4ec] bg-[#f8fbff] p-3.5 text-[13px]">
                      <div className="flex justify-between">
                        <span className="text-[#647189]">已持押金</span>
                        <span className="font-mono">¥{checkoutPreview.depositHeld}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#647189]">折算租金</span>
                        <span className="font-mono">-¥{checkoutPreview.proratedRentAmount}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#647189]">未结账单 ({checkoutPreview.unpaidBills?.length ?? 0} 笔)</span>
                        <span className="font-mono">-¥{checkoutPreview.unpaidBillsTotal}</span>
                      </div>
                      <div className="flex justify-between border-t border-[#dce4ec] pt-2 font-semibold">
                        <span>最终净退/应收 (含调整项)</span>
                        <span className="font-mono text-[#245ce5]">
                          ¥
                          {(
                            Number(checkoutPreview.netRefundOrCollect) -
                            checkoutAdjustments.filter((a) => a.direction === 'DEDUCT').reduce((s, a) => s + Number(a.amount || 0), 0) +
                            checkoutAdjustments.filter((a) => a.direction === 'REFUND').reduce((s, a) => s + Number(a.amount || 0), 0)
                          ).toFixed(2)}
                        </span>
                      </div>
                    </div>
                  )}
                  <div className="rounded-[10px] border border-[#dce4ec] p-2.5 text-[12px]">
                    <div className="mb-1.5 flex items-center justify-between font-medium text-[#4f5368]">
                      <span>退房扣款 / 退费调整</span>
                      <button
                        type="button"
                        onClick={() => setCheckoutAdjustments([...checkoutAdjustments, { label: '水电杂费结算', direction: 'DEDUCT', amount: '50.00' }])}
                        className="text-[#245ce5] hover:underline"
                      >
                        + 添加加减项
                      </button>
                    </div>
                    {checkoutAdjustments.map((adj, idx) => (
                      <div key={idx} className="mb-1 flex items-center gap-1.5">
                        <input
                          value={adj.label}
                          onChange={(e) => {
                            const next = [...checkoutAdjustments];
                            next[idx] = { ...adj, label: e.target.value };
                            setCheckoutAdjustments(next);
                          }}
                          className="h-[30px] flex-1 rounded border border-[#dce4ec] px-2 text-[12px]"
                        />
                        <MwSelect
                          size="xs"
                          value={adj.direction}
                          onChange={(e) => {
                            const next = [...checkoutAdjustments];
                            next[idx] = { ...adj, direction: e.target.value as 'DEDUCT' | 'REFUND' };
                            setCheckoutAdjustments(next);
                          }}
                          className="w-[84px]"
                        >
                          <option value="DEDUCT">扣(-)</option>
                          <option value="REFUND">退(+)</option>
                        </MwSelect>
                        <input
                          value={adj.amount}
                          onChange={(e) => {
                            const next = [...checkoutAdjustments];
                            next[idx] = { ...adj, amount: e.target.value };
                            setCheckoutAdjustments(next);
                          }}
                          className="h-[30px] w-20 rounded border border-[#dce4ec] px-2 font-mono text-[12px]"
                        />
                      </div>
                    ))}
                  </div>
                  {checkoutPreview?.checkoutAuditRequired && (
                    <div className="rounded bg-[#fef7ec] px-2.5 py-1.5 text-[11px] text-[#9a5b10]">
                      ⚠️ 当前租户开启了退房审批门控，确认后需在审批中心批准释放房源
                    </div>
                  )}
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setCheckoutRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!matchedContract}
                      onClick={() => setCheckoutStep(2)}
                      className="mw-btn-primary px-4 py-2 text-[13px] font-medium"
                    >
                      下一步：核对退款账户
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-2.5">
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">收款人户名</label>
                      <input
                        placeholder={matchedContract?.counterpartyNameSnapshot || '租客姓名'}
                        value={checkoutBank.accountName}
                        onChange={(e) => setCheckoutBank({ ...checkoutBank, accountName: e.target.value })}
                        className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                      />
                    </div>
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">开户银行</label>
                      <input
                        value={checkoutBank.bankName}
                        onChange={(e) => setCheckoutBank({ ...checkoutBank, bankName: e.target.value })}
                        className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                      />
                    </div>
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">银行卡号 (密文归档)</label>
                      <input
                        placeholder="6222..."
                        value={checkoutBank.accountNo}
                        onChange={(e) => setCheckoutBank({ ...checkoutBank, accountNo: e.target.value })}
                        className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] font-mono"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setCheckoutStep(1)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                      上一步
                    </button>
                    <button
                      type="button"
                      disabled={!matchedContract}
                      onClick={() => void handleConfirmRoomCheckout()}
                      className="inline-flex items-center gap-1 rounded-[8px] bg-[#a43e42] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#8d3337] disabled:opacity-50"
                    >
                      <Check className="h-4 w-4" />
                      确认退房平账并释放房间
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* Register Deposit Lock Modal */}
        {depositModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleRegisterDeposit(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                登记定金锁房 — {depositModalRoom.houseCode} · {depositModalRoom.roomNumber}
              </h3>
              {renderModalError()}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">交定人姓名</label>
                  <input required placeholder="请输入交定人姓名" value={depositForm.counterpartyName} onChange={(e) => setDepositForm({ ...depositForm, counterpartyName: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">联系电话</label>
                  <input required placeholder="请输入11位手机号" value={depositForm.counterpartyPhone} onChange={(e) => setDepositForm({ ...depositForm, counterpartyPhone: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">定金金额 (元)</label>
                  <input required placeholder="例如 1000" value={depositForm.depositAmount} onChange={(e) => setDepositForm({ ...depositForm, depositAmount: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">预计签约入住日</label>
                  <input type="date" required value={depositForm.expectedMoveInDate} onChange={(e) => setDepositForm({ ...depositForm, expectedMoveInDate: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">定金条款备注</label>
                <input value={depositForm.remark} onChange={(e) => setDepositForm({ ...depositForm, remark: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setDepositModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">锁定房源并生成定金账单</button>
              </div>
            </form>
          </div>
        )}

        {/* Delivery Assets Editor Modal */}
        {deliveryModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleSaveDeliveryAssets(e)} className="w-full max-w-lg space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="text-[16px] font-semibold text-[#191b2e]">
                  房屋交割物品清单 — {deliveryModalRoom.houseCode} · {deliveryModalRoom.roomNumber}
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    setDeliveryDraft((prev) => [
                      ...prev,
                      { itemCode: `ITEM_${prev.length + 1}`, itemName: '新增交割物品', quantity: 1, unitValue: '500.00', condition: 'GOOD', isVerified: true },
                    ])
                  }
                  className="mw-btn-secondary px-2.5 py-1 text-[12px]"
                >
                  + 添加配置项
                </button>
              </div>
              {renderModalError()}
              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {deliveryDraft.length === 0 && (
                  <div className="rounded-lg border border-dashed border-[#dce4ec] p-6 text-center text-[12px] text-[#8b8fa3]">
                    暂无已核验物品，点击右上角“+ 添加配置项”录入清单
                  </div>
                )}
                {deliveryDraft.map((item, idx) => (
                  <div key={`${item.itemCode}-${idx}`} className="grid grid-cols-12 items-center gap-2 rounded-lg border border-[#dce4ec] bg-[#f8fbff] p-2 text-[12px]">
                    <input
                      value={item.itemName}
                      onChange={(e) => {
                        const next = [...deliveryDraft];
                        next[idx] = { ...item, itemName: e.target.value };
                        setDeliveryDraft(next);
                      }}
                      className="col-span-5 h-[32px] rounded border border-[#dce4ec] bg-white px-2"
                    />
                    <input
                      type="number"
                      min={1}
                      value={item.quantity}
                      onChange={(e) => {
                        const next = [...deliveryDraft];
                        next[idx] = { ...item, quantity: Number(e.target.value) };
                        setDeliveryDraft(next);
                      }}
                      className="col-span-2 h-[32px] rounded border border-[#dce4ec] bg-white px-2"
                    />
                    <input
                      value={item.unitValue}
                      onChange={(e) => {
                        const next = [...deliveryDraft];
                        next[idx] = { ...item, unitValue: e.target.value };
                        setDeliveryDraft(next);
                      }}
                      className="col-span-3 h-[32px] rounded border border-[#dce4ec] bg-white px-2 font-mono"
                    />
                    <label className="col-span-2 flex items-center gap-1 text-[11px]">
                      <input
                        type="checkbox"
                        checked={item.isVerified}
                        onChange={(e) => {
                          const next = [...deliveryDraft];
                          next[idx] = { ...item, isVerified: e.target.checked };
                          setDeliveryDraft(next);
                        }}
                      />
                      核验
                    </label>
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setDeliveryModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-secondary px-3.5 py-2 text-[13px] font-medium">仅保存交割单</button>
                <button
                  type="button"
                  onClick={(e) => void handleSaveDeliveryAssets(e as unknown as React.FormEvent, true)}
                  className="mw-btn-primary px-4 py-2 text-[13px] font-medium"
                >
                  保存并提交交割单审批
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Quick Repair/Clean Work Order Modal */}
        {workOrderModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleCreateRoomWorkOrder(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                {workOrderModal.kind === 'CLEANING' ? '登记保洁工单' : '登记维修工单'} — {workOrderModal.room.houseCode} · {workOrderModal.room.roomNumber}
              </h3>
              {renderModalError()}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">工单问题描述</label>
                <textarea required rows={3} placeholder="请描述故障或保洁需求" value={woForm.description} onChange={(e) => setWoForm({ ...woForm, description: e.target.value })} className="mt-1 w-full rounded-[8px] border border-[#dce4ec] p-2.5 text-[13px]" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">费用归属</label>
                  <MwSelect
                    size="md"
                    value={woForm.responsibility}
                    onChange={(e) => setWoForm({ ...woForm, responsibility: e.target.value as typeof woForm.responsibility })}
                    className="mt-1 w-full"
                  >
                    <option value="COMPANY">公司承担</option>
                    <option value="TENANT">租客承担</option>
                    <option value="LANDLORD">房东承担</option>
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">向租客收费</label>
                  <input value={woForm.collectCost} onChange={(e) => setWoForm({ ...woForm, collectCost: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">配件成本</label>
                  <input value={woForm.partsCost} onChange={(e) => setWoForm({ ...woForm, partsCost: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
              </div>
              <label className="flex items-center gap-2 text-[12px] text-[#4f5368]">
                <input type="checkbox" checked={woForm.directEnterRepair} onChange={(e) => setWoForm({ ...woForm, directEnterRepair: e.target.checked })} />
                允许师傅直接进门施工（无须租客在场，可下发一次性门锁密码）
              </label>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setWorkOrderModal(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">派发工单</button>
              </div>
            </form>
          </div>
        )}

        {/* Room Exchange Modal */}
        {exchangeModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleConfirmExchange(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                租客换房办理 — {exchangeModalRoom.houseCode} · {exchangeModalRoom.roomNumber}
              </h3>
              {renderModalError()}
              <div className="grid grid-cols-2 gap-2 text-[12px]">
                <button
                  type="button"
                  onClick={() => setExchangeForm({ ...exchangeForm, mode: 'RE_SIGN' })}
                  className={`rounded-[8px] border py-2 font-medium ${exchangeForm.mode === 'RE_SIGN' ? 'border-[#245ce5] bg-[#e4eeff] text-[#185bb1]' : 'border-[#dce4ec] text-[#526077]'}`}
                >
                  重签新租金合同
                </button>
                <button
                  type="button"
                  onClick={() => setExchangeForm({ ...exchangeForm, mode: 'ORIGINAL_TERMS' })}
                  className={`rounded-[8px] border py-2 font-medium ${exchangeForm.mode === 'ORIGINAL_TERMS' ? 'border-[#245ce5] bg-[#e4eeff] text-[#185bb1]' : 'border-[#dce4ec] text-[#526077]'}`}
                >
                  按原条件平移换房
                </button>
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">迁入新空置房间</label>
                <MwSelect
                  required
                  size="md"
                  value={exchangeForm.targetRoomId}
                  onChange={(e) => setExchangeForm({ ...exchangeForm, targetRoomId: e.target.value })}
                  className="mt-1 w-full"
                >
                  {(roomsRaw || [])
                    .filter((x) => x.leaseState === 'VACANT' && !x.isFrozen && x.id !== exchangeModalRoom.id)
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.communityName} · {v.doorNumber} · {v.roomNumber} (¥{v.pricingAmount}/月)
                      </option>
                    ))}
                </MwSelect>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">换房日期</label>
                  <input type="date" required value={exchangeForm.exchangeDate} onChange={(e) => setExchangeForm({ ...exchangeForm, exchangeDate: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">换房服务费 (元)</label>
                  <input value={exchangeForm.serviceFee} onChange={(e) => setExchangeForm({ ...exchangeForm, serviceFee: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
              </div>
              {exchangeForm.mode === 'RE_SIGN' && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[12px] font-medium text-[#526077]">新房月租</label>
                    <input required value={exchangeForm.newRentPrice} onChange={(e) => setExchangeForm({ ...exchangeForm, newRentPrice: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                  </div>
                  <div>
                    <label className="text-[12px] font-medium text-[#526077]">新房押金</label>
                    <input required value={exchangeForm.newDepositMoney} onChange={(e) => setExchangeForm({ ...exchangeForm, newDepositMoney: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setExchangeModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" disabled={!matchedContract} className="mw-btn-primary px-4 py-2 text-[13px] font-medium">
                  {exchangeForm.mode === 'ORIGINAL_TERMS' ? '原条件平移换房' : '确认换房并重签'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Sublease Modal */}
        {subleaseModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleConfirmSublease(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                转租办理 — {subleaseModalRoom.houseCode} · {subleaseModalRoom.roomNumber}
              </h3>
              {renderModalError()}
              <label className="flex items-center gap-2 text-[13px] text-[#293746]">
                <input type="checkbox" checked={subleaseForm.markOnly} onChange={(e) => setSubleaseForm({ ...subleaseForm, markOnly: e.target.checked })} />
                仅标为“待转租”房态，暂不录入新承租人
              </label>
              {!subleaseForm.markOnly && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[12px] font-medium text-[#526077]">新承租人姓名</label>
                    <input required value={subleaseForm.newTenantName} onChange={(e) => setSubleaseForm({ ...subleaseForm, newTenantName: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                  </div>
                  <div>
                    <label className="text-[12px] font-medium text-[#526077]">新承租人手机</label>
                    <input required value={subleaseForm.newTenantPhone} onChange={(e) => setSubleaseForm({ ...subleaseForm, newTenantPhone: e.target.value })} className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setSubleaseModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" disabled={!matchedContract} className="mw-btn-primary px-4 py-2 text-[13px] font-medium">提交转租处理</button>
              </div>
            </form>
          </div>
        )}

        {/* Inline Room Tenant Bills Modal */}
        {billsModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <div className="w-full max-w-lg space-y-4 rounded-[20px] bg-white p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <h3 className="text-[16px] font-semibold text-[#191b2e]">
                  租客账单明细 — {billsModalRoom.houseCode} · {billsModalRoom.roomNumber}
                </h3>
                <button type="button" onClick={() => setBillsModalRoom(null)} className="rounded p-1 text-[#8b8fa3]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="max-h-72 space-y-2 overflow-y-auto">
                {filteredRoomBills.map((b) => (
                  <div key={b.id} className="flex items-center justify-between rounded-[10px] border border-[#dce4ec] bg-[#f8fbff] p-3 text-[12px]">
                    <div>
                      <div className="font-mono font-semibold text-[#245ce5]">{b.billCode} · {b.billTerm || '周期账单'}</div>
                      <div className="text-[#647189]">{b.propertyAddressSnapshot} · 应收日 {b.tradeDate}</div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="text-[#191b2e]">应 ¥{b.receivableAmount}</div>
                      <div className={Number(b.debtAmount) > 0 ? 'font-semibold text-[#a43e42]' : 'text-[#8b8fa3]'}>
                        欠 ¥{b.debtAmount}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Refund Deposit Modal */}
        {refundDepositRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleRefundDeposit(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                退定释放房源 — {refundDepositRoom.houseCode} · {refundDepositRoom.roomNumber}
              </h3>
              {renderModalError()}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">应退定金金额 (元)</label>
                  <input required value={refundDepositForm.refundAmount} onChange={(e) => setRefundDepositForm({ ...refundDepositForm, refundAmount: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">收款户名</label>
                  <input value={refundDepositForm.refundAccountName} onChange={(e) => setRefundDepositForm({ ...refundDepositForm, refundAccountName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">开户行</label>
                  <input value={refundDepositForm.refundBankName} onChange={(e) => setRefundDepositForm({ ...refundDepositForm, refundBankName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">退款账号</label>
                  <input value={refundDepositForm.refundAccountNo} onChange={(e) => setRefundDepositForm({ ...refundDepositForm, refundAccountNo: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
                </div>
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">退定原因</label>
                <input required value={refundDepositForm.reason} onChange={(e) => setRefundDepositForm({ ...refundDepositForm, reason: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRefundDepositRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="rounded-[8px] bg-[#a43e42] px-4 py-2 text-[13px] font-medium text-white hover:bg-[#8d3337]">确认退定释放</button>
              </div>
            </form>
          </div>
        )}

        {/* Drawer Renew Modal */}
        {renewModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleConfirmRenew(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                办理续约重签 — {renewModalRoom.houseCode} · {renewModalRoom.roomNumber}
              </h3>
              {renderModalError()}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">新到期日</label>
                  <input type="date" required value={renewForm.newContractEnd} onChange={(e) => setRenewForm({ ...renewForm, newContractEnd: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">付款周期</label>
                  <MwSelect
                    size="md"
                    value={renewForm.paymentMethodCode}
                    onChange={(e) => setRenewForm({ ...renewForm, paymentMethodCode: e.target.value })}
                    className="mt-1 w-full"
                  >
                    <option value="monthly">按月付</option>
                    <option value="quarterly">按季付</option>
                    <option value="half_yearly">半年付</option>
                    <option value="yearly">年付</option>
                  </MwSelect>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">新月租金</label>
                  <input required value={renewForm.newRentPrice} onChange={(e) => setRenewForm({ ...renewForm, newRentPrice: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">新押金</label>
                  <input required value={renewForm.newDepositMoney} onChange={(e) => setRenewForm({ ...renewForm, newDepositMoney: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">免租(天)</label>
                  <input type="number" min={0} value={renewForm.freeRentDays} onChange={(e) => setRenewForm({ ...renewForm, freeRentDays: Number(e.target.value) })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRenewModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" disabled={!matchedContract} className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认续约生成账单</button>
              </div>
            </form>
          </div>
        )}

        {/* Drawer Extend Modal */}
        {extendModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleConfirmExtend(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                合同延期 — {extendModalRoom.houseCode} · {extendModalRoom.roomNumber}
              </h3>
              {renderModalError()}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">延期新到期日</label>
                  <input type="date" required value={extendForm.newContractEnd} onChange={(e) => setExtendForm({ ...extendForm, newContractEnd: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">延期租金 (元/月)</label>
                  <input required value={extendForm.extendRentPrice} onChange={(e) => setExtendForm({ ...extendForm, extendRentPrice: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
                </div>
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">延期备注</label>
                <input value={extendForm.remark} onChange={(e) => setExtendForm({ ...extendForm, remark: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setExtendModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" disabled={!matchedContract} className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认延期并顺延门锁</button>
              </div>
            </form>
          </div>
        )}

        {/* Grant Cash Coupon Modal */}
        {couponModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleGrantCoupon(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                发放租金代金券 — {couponModalRoom.houseCode} · {couponModalRoom.roomNumber}
              </h3>
              {renderModalError()}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">券名称</label>
                <input required placeholder="例如：新签租金立减券" value={couponForm.couponName} onChange={(e) => setCouponForm({ ...couponForm, couponName: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">优惠类型</label>
                  <MwSelect
                    size="md"
                    value={couponForm.couponType}
                    onChange={(e) => setCouponForm({ ...couponForm, couponType: e.target.value as 'CASH' | 'FIRST_MONTH' })}
                    className="mt-1 w-full"
                  >
                    <option value="CASH">现金券直抵账单</option>
                    <option value="FIRST_MONTH">首月特惠券</option>
                  </MwSelect>
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">面额 (元)</label>
                  <input required value={couponForm.amount} onChange={(e) => setCouponForm({ ...couponForm, amount: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
                </div>
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">发放原因</label>
                <input value={couponForm.reason} onChange={(e) => setCouponForm({ ...couponForm, reason: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCouponModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认发放抵扣券</button>
              </div>
            </form>
          </div>
        )}

        {/* Edit Room Price Modal */}
        {editRoomTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleUpdateRoomPrice(e)} className="w-full max-w-sm space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                房间调价 — {editRoomTarget.houseCode} · {editRoomTarget.roomNumber}
              </h3>
              {renderModalError()}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">对外挂牌月租 (元)</label>
                <input required value={editRoomForm.pricingAmount} onChange={(e) => setEditRoomForm({ ...editRoomForm, pricingAmount: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
              </div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">最低底价标价 (可选)</label>
                <input value={editRoomForm.lowPriceAmount} onChange={(e) => setEditRoomForm({ ...editRoomForm, lowPriceAmount: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditRoomTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">保存挂牌价</button>
              </div>
            </form>
          </div>
        )}

        {/* Add Sub-Room to Housing Modal */}
        {addRoomHousing && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleAddRoomToHousing(e)} className="w-full max-w-sm space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                {addRoomHousing.businessType === 'CENTRALIZED' ? '集中式项目新增房间' : '追加合租子房间'}
              </h3>
              {renderModalError()}
              <div className="text-[12px] text-[#647189]">{addRoomHousing.title}</div>
              <div>
                <label className="text-[12px] font-medium text-[#526077]">房号 / 室号</label>
                <input required value={addRoomForm.roomNumber} onChange={(e) => setAddRoomForm({ ...addRoomForm, roomNumber: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              {addRoomHousing.businessType === 'CENTRALIZED' && (
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">房型名称（可选）</label>
                  <input
                    placeholder="如：标准单间 / 豪华大床房"
                    value={addRoomForm.roomTypeName}
                    onChange={(e) => setAddRoomForm({ ...addRoomForm, roomTypeName: e.target.value })}
                    className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                  />
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">挂牌月租 (元)</label>
                  <input required value={addRoomForm.pricingAmount} onChange={(e) => setAddRoomForm({ ...addRoomForm, pricingAmount: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
                </div>
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">楼层</label>
                  <input type="number" value={addRoomForm.floorNumber} onChange={(e) => setAddRoomForm({ ...addRoomForm, floorNumber: Number(e.target.value) })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 font-mono text-[13px]" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddRoomHousing(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button type="submit" className="mw-btn-primary px-4 py-2 text-[13px] font-medium">确认添加房间</button>
              </div>
            </form>
          </div>
        )}

        <MwConfirmDialog
          open={Boolean(deleteHousingTarget)}
          title="移入房源回收站"
          description={
            deleteHousingTarget
              ? `确认将整套房源「${deleteHousingTarget.title}」移入回收站并释放配额吗？可在「设置 → 房源回收站」一键恢复。`
              : ''
          }
          confirmText="确认移入回收站"
          tone="danger"
          loading={deletingTarget}
          error={modalError}
          onConfirm={() => void confirmSoftDeleteHousing()}
          onCancel={() => {
            setModalError(null);
            setDeleteHousingTarget(null);
          }}
        />

        <MwConfirmDialog
          open={Boolean(deleteRoomTarget)}
          title="删除房间并移入回收站"
          description={
            deleteRoomTarget
              ? `确认将房间「${deleteRoomTarget.houseCode} · ${deleteRoomTarget.roomNumber}」移入回收站并释放配额吗？仅空置或到期房间可执行，之后可在「设置 → 房源回收站 → 已删房间」恢复或彻底删除。`
              : ''
          }
          confirmText="确认删除房间"
          tone="danger"
          loading={deletingTarget}
          error={modalError}
          onConfirm={() => void confirmSoftDeleteRoom()}
          onCancel={() => {
            setModalError(null);
            setDeleteRoomTarget(null);
          }}
        />

        <MoreFiltersDrawer
          open={moreFiltersOpen}
          filters={{
            ...extFilters,
            businessType,
            leaseState,
            subState: opFilter,
            storeId: storeFilter,
            keyword,
          }}
          stores={stores ?? []}
          members={orgMembers ?? []}
          onChange={(next) => {
            if (next.businessType !== businessType) setBusinessType(next.businessType);
            if (next.leaseState !== leaseState) setLeaseState(next.leaseState);
            if (next.subState !== opFilter) {
              setOpFilter(next.subState as typeof opFilter);
            }
            if (next.storeId !== storeFilter) setStoreFilter(next.storeId);
            if (next.keyword !== keyword) setKeyword(next.keyword);
            setExtFilters(next);
          }}
          onReset={resetAllFilters}
          onClose={() => setMoreFiltersOpen(false)}
        />

        <PreferenceSettingsModal
          open={prefModalOpen}
          companyId={profile?.companyId}
          onClose={() => setPrefModalOpen(false)}
          onApplied={(cfg) => {
            setFrozenColCount(cfg.defaultFrozenCols);
            setRowDensity(cfg.defaultRowDensity);
            setStatusNotice('已保存并应用企业 15 专题偏好设置');
          }}
        />

        <RoomImportModal
          open={importModalOpen}
          onClose={() => setImportModalOpen(false)}
          onImported={async (res) => {
            setStatusNotice(`已成功导入 ${res.importedCount} 间房源并同步扣减企业 ROOM_COUNT 配额`);
            await refreshRooms();
          }}
        />

        {qrOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4" onClick={() => setQrOpen(false)}>
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm space-y-4 rounded-[16px] bg-white p-5 text-center shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[#191b2e]">微店招租码 / 微信扫码看房</h3>
                <button type="button" onClick={() => setQrOpen(false)} className="text-[#8b8fa3] hover:text-[#191b2e]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mx-auto flex h-44 w-44 items-center justify-center rounded-[12px] border border-[#dce4ec] bg-[#f8fafc]">
                <QrCode className="h-32 w-32 text-[#245ce5]" />
              </div>
              <p className="text-[12px] text-[#526077]">
                当前门店可租房源 <strong className="text-[#191b2e]">{stats?.vacantRooms ?? 0}</strong> 间，扫码直连租客端预约看房与在线签约。
              </p>
              <button type="button" onClick={() => setQrOpen(false)} className="mw-btn-primary w-full py-2 text-[12.5px] font-medium">
                关闭
              </button>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function PropertyPage() {
  return (
    <Suspense fallback={<div className="p-8 text-sm text-[#647189]">正在加载房态看板...</div>}>
      <PropertyContent />
    </Suspense>
  );
}

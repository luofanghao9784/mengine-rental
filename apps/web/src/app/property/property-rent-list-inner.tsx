'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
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
  LayoutGrid,
  List,
  Lock,
  Plus,
  QrCode,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserCog,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import {
  AUTH_CODES,
  ExecuteCheckoutRequestSchema,
  formatReserveCustomerShanghaiDate,
  isContactDisplayPlaceholder,
  type DeliveryAssetsSnapshot,
  type PriceUnit,
} from '@mengine/contracts';
import { AppShell } from '@/components/app-shell';
import { useWorkStores } from '@/lib/work-stores';
import { useAuth } from '@/components/auth-provider';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import {
  QftFilterBar,
  QftListPage,
  QftListTable,
  QftRowActionMenu,
  QftRowActions,
  QftStatusPill,
} from '@/components/qft/qft-list-page';
import {
  buildQftRoomMoreGroups,
  getQftRoomMoreMenuWidth,
  QFT_ROOM_MORE_VACANT_MENU_WIDTH,
  QftRoomMoreMenuGroups,
  resolveQftRoomDepositColumnTarget,
  resolveQftRoomMoreMenuLayout,
} from '@/components/qft/qft-room-more-menu';
import { QftFrozenRegisterDialog } from '@/components/qft/qft-frozen-register-dialog';
import { QftAddDepositDialog } from '@/components/qft/qft-add-deposit-dialog';
import { QftAddFollowUpDialog } from '@/components/qft/qft-add-follow-up-dialog';
import { QftAddMemoDialog } from '@/components/qft/qft-add-memo-dialog';
import { QftQuickAccountingDialog } from '@/components/qft/qft-quick-accounting-dialog';
import { formatDateTimeText } from '@/components/qft/qft-room-action-forms';
import { CleaningRegisterDialog, VacantRepairDialog } from '@/components/work-orders/work-order-create-forms';
import { buildExtendFormFromContract, buildRenewFormFromContract } from '@/lib/room-contract-renew-form';
import { resolveInitialRefundDepositAmount } from './refund-deposit-default';
import {
  resolveQftRentColumns,
  type QftRentColumnDef,
} from '@/components/qft/qft-rent-columns';
import {
  QftColumnSettingsModal,
  type QftColumnSettingsDraft,
} from '@/components/qft/qft-column-settings-modal';
import {
  applyPersonalColumnViewIfCurrent,
  buildPersonalColumnViewSavedNotice,
  canOpenQftColumnSettings,
  captureQftColumnViewSaveBinding,
  clearQftPersonalViewSaveSession,
  createQftPersonalViewSaveSession,
  isQftColumnViewIdentityCurrent,
  qftColumnViewIdentityKey,
  QftViewCreateConflict,
  resolveQftColumnViewsForIdentity,
  resolveQftColumnViewLayout,
  savePersonalColumnViewForIdentity,
  synchronizeQftPersonalViewSaveSession,
  type QftColumnViewIdentityScope,
  type QftColumnViewSaveBinding,
  type QftSavedViewLike,
} from '@/components/qft/qft-saved-view';
import { useQftRentListRoute } from '@/components/qft/qft-rent-list-context';
import { useQftRoomDetail } from '@/components/qft/qft-room-detail-provider';
import type { QftRoomDetailTabKey } from '@/components/qft/qft-room-detail-tabs';
import { QftRoomGrid } from '@/components/qft/qft-room-grid';
import { QftRoomStatusLegend } from '@/components/qft/qft-room-status-legend';
import { buildUrlWithoutOpenQftRoomId } from '@/components/qft/use-open-qft-room-from-query';
import {
  formatJointRoomListMeta,
  formatJointRoomListSummary,
  QFT_BATCH_MENU_ITEMS,
  QFT_QR_REGISTER_COPY,
  QFT_VIEW_MENU_ITEMS,
  QFT_VIEW_MODE_TIPS,
  resolveQftRoomCardAppearance,
  resolveQftRoomPillCount,
} from '@/components/qft/qft-rent-shell-config';
import {
  BatchTransferSalesmanModal,
  SingleStaffEditModal,
  type SingleStaffTarget,
} from '@/components/property/batch-transfer-salesman-modal';
import { ButlerAssignModal, type ButlerAssignTarget } from '@/components/property/butler-assign-modal';
import { ClassicSplitView } from '@/components/property/classic-split-view';
import { ContractExchangeModal } from '@/components/contracts/contract-exchange-modal';
import { PendingCollectionModal } from '@/components/property/pending-collection-modal';
import { PendingCollectionConfirmButton } from '@/components/property/pending-collection-confirm-button';
import { LandlordDetailModal, type LandlordDetailTabKey } from '@/components/property/landlord-detail-modal';
import {
  ExtendedRoomFilters,
  INITIAL_EXTENDED_FILTERS,
  MoreFiltersDrawer,
  getFrozenRoomConditions,
} from '@/components/property/more-filters-drawer';
import { PreferenceSettingsModal } from '@/components/property/preference-settings-modal';
import {
  CONTRACT_NATURE_SHORT_LABELS,
  flattenOrgTree,
  type OrgTreeNode,
  PAYMENT_PERIOD_CODE_LABELS,
  PRICE_UNIT_LABELS,
  resolveDecorationStateLabel,
  STAFF_ROLE_FILTER_LABELS,
} from '@/components/property/property-labels';
import { RegisterLandlordModal } from '@/components/property/register-landlord-modal';
import { type CrmTenantPrefill, RegisterTenantModal } from '@/components/property/register-tenant-modal';
import { type DetailTabKey } from '@/components/property/room-detail-modal';
import { RoomImportModal } from '@/components/property/room-import-modal';
import { SearchableMemberSelect, type SearchableOption } from '@/components/property/searchable-member-select';
import { TransferStoreModal } from '@/components/property/transfer-store-modal';
import { useSessionRequest } from '@/lib/use-session-request';
import { apiDownloadFile, getAuthSessionEpoch, isStoredAuthSessionCurrent } from '@/lib/api';
import { contractCheckoutPath, formatCheckoutPreviewTotal, isCheckoutPreviewConflict, type CheckoutPreview } from '@/lib/contract-checkout';
import { normalizeMoneyInput } from '@/lib/format';
import {
  appendRoomListPaging,
  buildRoomListFilterParams,
  buildRoomListFilterSignature,
  formatRoomListAggregateMoney,
  formatRoomListTotalMeta,
  QFT_ROOM_LIST_DEBOUNCE_MS,
  QFT_ROOM_LIST_DEFAULT_PAGE_SIZE,
  QFT_ROOM_LIST_PAGE_SIZE_OPTIONS,
  QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE,
  type RoomListFilterInput,
  type RoomListQueryState,
  usesServerRoomPagination,
} from '@/lib/room-list-query';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { formatVacantDaysCardBadge, formatVacantDaysTableCell } from '@/lib/vacant-days-display';
import { BUSINESS_TYPE_LABELS, ROOM_LEASE_BADGES } from '@/lib/labels';

const DEFAULT_CHECKOUT_BANK = { accountName: '', bankName: '中国工商银行', accountNo: '' };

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
  activeGiveDays?: number | '***';
  totalRentDays?: number;
  earnestAmount?: string | null;
  earnestBillId?: string | null;
  auditStatus?: string | null;
  verifyStatus?: string | null;
  vacantDays: number | null;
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
  activeContractId?: string | null;
  availableActions: string[];
  _fieldPermissions: Record<string, boolean>;
  version: number;
}

interface CouponTargetBill {
  id: string;
  label: string;
}

type RoomCheckoutAdjustment = { label: string; direction: 'DEDUCT' | 'REFUND'; amount: string };

interface RoomCheckoutConfirmation {
  preview: CheckoutPreview;
  adjustments: RoomCheckoutAdjustment[];
  date: string;
  contractVersion: number;
}

interface DeliveryDraftItem {
  itemCode: string;
  itemName: string;
  quantity: number;
  unitValue: string | null;
  condition: string;
  isVerified: boolean;
  remark?: string | null;
}

interface RoomDeliveryDraft {
  roomId: string;
  version: string;
  items: DeliveryDraftItem[];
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
  /** 底栏「未租」= 未租 + 已定（全房通「未租含已定、含冻结」）。 */
  unleasedRooms: number;
  /** 完整筛选结果中 housingId 的去重套数；合租底栏「共 N 套」只读它。 */
  totalSuites: number;
  /** 在租租客合同月租合计；对本角色有不可见行时是 `'***'`。 */
  totalTenantRent: string;
  /** 在租租客合同押金合计；对本角色有不可见行时是 `'***'`。 */
  totalTenantDeposit: string;
  /** 挂牌定价合计（旧字段，保留给其它调用方，底栏不再使用）。 */
  expectedMonthlyRentTotal: string;
  /**
   * 药丸计数：后端固定去掉 `leaseState` / `subState` 再统计，
   * 否则点「可租」后「全部」会变成可租数、「已定」「已租」会变成 0。
   * 部分统计响应可能整块缺失，页面读取时按缺失安全兜底。
   */
  pillCounts?: {
    totalRooms: number;
    vacantRooms: number;
    reservedRooms: number;
    leasedRooms: number;
    expiredRooms: number;
    frozenRooms: number;
    unleasedRooms: number;
  };
}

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

function toQftRoomDetailTab(tab?: DetailTabKey): QftRoomDetailTabKey | undefined {
  if (!tab) return undefined;
  if (tab === 'patrols' || tab === 'assets') return 'info';
  return tab as QftRoomDetailTabKey;
}

function formatDoorNumberCell(r: RoomRow, businessType: string): string {
  if (businessType === 'CENTRALIZED') {
    return r.roomNumber || r.doorNumber || '—';
  }
  return r.doorNumber || '—';
}

/**
 * 分页 / 切换 tab 时可以复用上一页数据，但只能复用同一「企业 + 成员 + 业态」
 * 身份的结果。跨企业复用会让 B 的请求返回前短暂显示 A 的房号、租客与金额。
 */
export function resolveQftPlaceholderDataForIdentity<T>(
  previous: T | undefined,
  previousIdentityKey: unknown,
  currentIdentityKey: string,
): T | undefined {
  return previous !== undefined && previousIdentityKey === currentIdentityKey
    ? previous
    : undefined;
}

export function PropertyRentListContent() {
  const { profile } = useAuth();
  // 企业 / 成员变化时整页重建：列草案、冻结数、行高、保存队列、筛选和选中行
  // 都不会从上一身份带过来；查询缓存另由 AuthProvider 按会话清空。
  const identityKey = profile
    ? qftColumnViewIdentityKey({
        companyId: profile.companyId,
        memberId: profile.memberId,
        viewCode: 'ROOM_SHELL',
      })
    : 'anonymous';
  return <PropertyContent key={identityKey} />;
}

type RoomRenewDraft = ReturnType<typeof buildRenewFormFromContract> & { contractId: string; version: number };

export function PropertyContent() {
  const apiRequest = useSessionRequest();
  const { profile, sessionEpoch: profileSessionEpoch, hasPermission } = useAuth();
  const canWriteHousing = hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE);
  const canManageWorkOrders = hasPermission(AUTH_CODES.WORKORDER_REPAIR_MANAGE);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const qftRoute = useQftRentListRoute();
  const { openRoomDetailById, activeRoomId } = useQftRoomDetail();

  const urlMode = searchParams.get('mode') || 'JOINT';
  const lockedBusinessType = qftRoute?.businessType;
  const [businessType, setBusinessType] = useState<string>(lockedBusinessType ?? urlMode);
  useEffect(() => {
  if (lockedBusinessType) {
      setBusinessType(lockedBusinessType);
      return;
    }
    setBusinessType(urlMode);
    setPage(1);
  }, [urlMode, lockedBusinessType]);

  const openQftRoomId = searchParams.get('openQftRoomId') || '';

  useEffect(() => {
    if (!openQftRoomId) return;
    openRoomDetailById(openQftRoomId);
    const nextUrl = buildUrlWithoutOpenQftRoomId(pathname, new URLSearchParams(searchParams.toString()));
    router.replace(nextUrl, { scroll: false });
  }, [openQftRoomId, openRoomDetailById, pathname, router, searchParams]);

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
  const canLookHousingInfoForBiz = (biz: string) =>
    biz === 'WHOLE'
      ? hasPermission(AUTH_CODES.WHOLE_LOOK_HOUSING_INFO)
      : biz === 'CENTRALIZED'
        ? hasPermission(AUTH_CODES.FOCUS_LOOK_HOUSING_INFO)
        : hasPermission(AUTH_CODES.JOINT_LOOK_HOUSING_INFO);
  const [crmPrefillState, setCrmPrefillState] = useState<CrmTenantPrefill | null>(null);
  const [crmRoomPickerOpen, setCrmRoomPickerOpen] = useState(false);
  const [crmSelectedRoomId, setCrmSelectedRoomId] = useState('');
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!profile || searchParams.get('action') !== 'registerTenant') return;
    // 从实际地址同步取走一次参数。身份重建或路由仍持有旧 searchParams 时不能再次消费。
    const url = new URL(window.location.href);
    const params = new URLSearchParams(url.search);
    if (params.get('action') !== 'registerTenant') return;
    for (const key of ['action', 'sourceCompanyId', 'sourceMemberId', 'reserveCustomerId', 'prefillName',
      'prefillPhone', 'channelDicId', 'salesmanMemberId', 'roomId']) {
      url.searchParams.delete(key);
    }
    window.history.replaceState(null, '', url);
    if (!isStoredAuthSessionCurrent() || profileSessionEpoch !== getAuthSessionEpoch() ||
      params.get('sourceCompanyId') !== profile.companyId ||
      params.get('sourceMemberId') !== profile.memberId) return;

    const reserveCustomerId = params.get('reserveCustomerId');
    if (!reserveCustomerId) return;
    const roomId = params.get('roomId');
    const expectedEpoch = profileSessionEpoch;

    void (async () => {
      try {
        const res = await apiRequest<{
          id: string;
          clientSurname: string;
          salutation: string | null;
          sourceChannelCode: string | null;
          salesmanMemberId: string | null;
        }>(`/api/v1/crm/reserve-customers/${encodeURIComponent(reserveCustomerId)}`);
        if (!mountedRef.current || !isStoredAuthSessionCurrent() || getAuthSessionEpoch() !== expectedEpoch) return;
        const customer = res.data;
        const prefillName = `${customer.clientSurname || ''}${customer.salutation || ''}`.trim() || undefined;
        const prefill: CrmTenantPrefill = {
          reserveCustomerId: customer.id,
          prefillName,
          channelDicId: customer.sourceChannelCode || undefined,
          salesmanMemberId: customer.salesmanMemberId || undefined,
        };
        setCrmPrefillState(prefill);
        if (prefill.prefillName) {
          setStatusNotice(`已从私海客源自动带入意向租客「${prefill.prefillName}」，点击任意空房即可一键签约或下定`);
        }
        if (roomId) {
          setTenantModalState({ open: true, mode: 'create', roomId, crmPrefill: prefill });
        } else {
          setCrmRoomPickerOpen(true);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        if ((err as { code?: unknown } | null)?.code === 'SESSION_CHANGED') return;
        setCrmPrefillState(null);
        setActionError('来源客源不在当前工作门店或已无权查看，已取消自动带入');
      }
    })();
  }, [apiRequest, profile, profileSessionEpoch, searchParams]);

  const [leaseState, setLeaseState] = useState<string>('');
  const [opFilter, setOpFilter] = useState<
    'ALL' | 'FROZEN' | 'DIRTY' | 'CONFIGURING' | 'TREAT_CHECKOUT' | 'TREAT_BARTER' | 'TREAT_SUBLEASE'
  >('ALL');
  const [storeFilter, setStoreFilter] = useState<string>('');
  const [keyword, setKeyword] = useState('');
  const [houseCodeInput, setHouseCodeInput] = useState('');
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [filtersFrozen, setFiltersFrozen] = useState(false);
  const [extFilters, setExtFilters] = useState<ExtendedRoomFilters>(INITIAL_EXTENDED_FILTERS);
  const [prefModalOpen, setPrefModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [qrExpiresAt, setQrExpiresAt] = useState<Date | null>(null);
  const [qrDetailsOpen, setQrDetailsOpen] = useState(false);
  const [qrNotice, setQrNotice] = useState<string | null>(null);
  const [frozenColCount, setFrozenColCount] = useState(2);
  const [rowDensity, setRowDensity] = useState<'COMPACT' | 'DEFAULT' | 'RELAXED'>('COMPACT');
  const [page, setPage] = useState(1);
  // 默认每页 30 条（内部约定，待与全房通核对，验收表 R-42）
  const [pageSize, setPageSize] = useState(QFT_ROOM_LIST_DEFAULT_PAGE_SIZE);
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
  const [selectedLandlordDetail, setSelectedLandlordDetail] = useState<{
    housingId: string;
    initialTab?: LandlordDetailTabKey;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [frozenRegisterRoom, setFrozenRegisterRoom] = useState<RoomRow | null>(null);
  const [frozenResolveLoading, setFrozenResolveLoading] = useState(false);
  const extendFormSyncedKey = useRef<string | null>(null);

  const openRoomDetail = (room: RoomRow, initialTab?: DetailTabKey) => {
    openRoomDetailById(room.id, { initialTab: toQftRoomDetailTab(initialTab) });
  };

  // QFT Property View States
  const [subView, setSubView] = useState<'rooms' | 'landlords'>('rooms');
  const [collapsedHousingIds, setCollapsedHousingIds] = useState<string[]>([]);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [batchMenuOpen, setBatchMenuOpen] = useState(false);
  const [roomActionMenu, setRoomActionMenu] = useState<{ room: RoomRow; x: number; y: number; isListRow?: boolean } | null>(null);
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

  useEffect(() => {
    const ls = searchParams.get('ls');
    const op = searchParams.get('op');
    if (ls !== null) setLeaseState(ls);
    if (op) setOpFilter(op as typeof opFilter);
  }, [searchParams]);

  const baseColumns = useMemo(
    () => resolveQftRentColumns((businessType as 'WHOLE' | 'JOINT' | 'CENTRALIZED') || 'JOINT'),
    [businessType],
  );
  const viewCode = `ROOM_${businessType || 'JOINT'}`;
  const [columns, setColumns] = useState<QftRentColumnDef[]>(baseColumns);
  const [columnSettings, setColumnSettings] = useState<{
    binding: QftColumnViewSaveBinding;
    layout: QftColumnSettingsDraft;
  } | null>(null);
  /** 每次打开 / 取消列设置递增；保存请求返回后据此判断是否已被取消。 */
  const columnSettingsSessionRef = useRef(0);
  /**
   * 首次 POST 成功后即使用户取消，也要记住服务端新建的个人视图 id。
   * 临时身份按「企业 + 成员 + 视图类型」隔离；切换任一维度后不得拿旧 id 保存。
   */
  const personalViewSaveSessionRef = useRef(createQftPersonalViewSaveSession());
  const personalViewIdentity: QftColumnViewIdentityScope = {
    companyId: profile?.companyId,
    memberId: profile?.memberId,
    viewCode,
  };
  const personalViewIdentityKey = qftColumnViewIdentityKey(personalViewIdentity);
  /**
   * 在渲染阶段同步更新的「当前身份」引用。
   * 保存请求等待期间切换企业时，旧的 await 续体可能先于 effect 执行；
   * 发送前复核这里而不是闭包里的旧身份，才能挡住用新凭据写旧视图 id。
   */
  const personalViewIdentityRef = useRef(personalViewIdentity);
  personalViewIdentityRef.current = personalViewIdentity;
  /**
   * profile 对应的登录会话代号。跨标签页换令牌 / 登录 / 切企后，全局代号先变，
   * profile 要等下一次渲染才更新；保存前必须同时核对这两个值，避免在窗口期
   * 用旧身份校验放行新凭据。
   */
  const profileSessionEpochRef = useRef<number>(
    profileSessionEpoch ?? getAuthSessionEpoch(),
  );
  profileSessionEpochRef.current = profileSessionEpoch ?? profileSessionEpochRef.current;
  const isProfileIdentityCurrent = () =>
    getAuthSessionEpoch() === profileSessionEpochRef.current && isStoredAuthSessionCurrent();
  const currentIdentityKeyOrInvalid = () =>
    isProfileIdentityCurrent()
      ? qftColumnViewIdentityKey(personalViewIdentityRef.current)
      : '__auth-identity-changed__';

  const { data: savedViews } = useQuery({
    queryKey: ['views', personalViewIdentityKey],
    enabled: Boolean(profile),
    queryFn: async () =>
      (
        await apiRequest<
          Array<{
            id: string;
            scope?: 'PERSONAL' | 'COMPANY';
            viewName?: string;
            isDefault: boolean;
            rowHeight?: 'COMPACT' | 'DEFAULT' | 'RELAXED';
            filterConfig?: QftSavedViewLike['filterConfig'];
            columnConfig: QftRentColumnDef[];
            updatedAt?: string;
            version?: number;
          }>
        >(`/api/v1/views/${viewCode}`)
      ).data,
  });
  const savedViewsRef = useRef(savedViews);
  savedViewsRef.current = savedViews;
  const savedViewsReady = canOpenQftColumnSettings(savedViews);

  // 企业、成员或视图类型任一变化，都丢弃上一身份临时记住的新建记录与在途创建，
  // 并把列 / 冻结数 / 行高一起回到当前业态默认值。只重置 columns 会让 A 的
  // 「大、冻结 5 列」被 B 首次保存写进自己的视图。
  useEffect(() => {
    clearQftPersonalViewSaveSession(personalViewSaveSessionRef.current);
    columnSettingsSessionRef.current += 1;
    setColumnSettings(null);
    const layout = resolveQftColumnViewLayout(undefined, baseColumns);
    setColumns(layout.columns);
    setFrozenColCount(layout.frozenColCount);
    setRowDensity(layout.rowHeight);
  }, [personalViewIdentityKey, baseColumns]);
  // 页面卸载 / 切换业态时，旧等待者不得继续用新页面身份发写请求。
  useEffect(
    () => () => {
      clearQftPersonalViewSaveSession(personalViewSaveSessionRef.current);
      columnSettingsSessionRef.current += 1;
    },
    [],
  );
  // 视图列表刷新只同步服务端已知的个人视图，不清 epoch / saveTail。
  useEffect(() => {
    synchronizeQftPersonalViewSaveSession(
      personalViewSaveSessionRef.current,
      savedViews,
      personalViewIdentityRef.current,
    );
  }, [savedViews, personalViewIdentityKey]);

  const openColumnSettings = () => {
    if (!savedViewsReady) return;
    columnSettingsSessionRef.current += 1;
    const { created, lastSaved } = personalViewSaveSessionRef.current;
    const binding = captureQftColumnViewSaveBinding(
      resolveQftColumnViewsForIdentity(savedViews, created, personalViewIdentity),
      lastSaved?.identityKey === personalViewIdentityKey ? lastSaved.view : undefined,
    );
    // 即使上次成功响应晚于取消，重开时版本、列和行高也从同一条记录取值。
    const layout = binding.view ? resolveQftColumnViewLayout([binding.view], baseColumns) : null;
    setColumnSettings({
      binding,
      layout: layout ? { ...layout, rowDensity: layout.rowHeight } : { columns, frozenColCount, rowDensity },
    });
  };
  const cancelColumnSettings = () => {
    columnSettingsSessionRef.current += 1;
    setColumnSettings(null);
  };

  useEffect(() => {
    const layout = resolveQftColumnViewLayout(savedViews, baseColumns);
    setColumns(layout.columns);
    setFrozenColCount(layout.frozenColCount);
    setRowDensity(layout.rowHeight);
  }, [savedViews, baseColumns]);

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
    continueCentralizedProject?: boolean;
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
  const billUsesCurrentTenant = billModalRoom?.leaseState === 'LEASED' || billModalRoom?.leaseState === 'EXPIRED';
  const [quickAccountingRoom, setQuickAccountingRoom] = useState<RoomRow | null>(null);
  const [addDepositRoom, setAddDepositRoom] = useState<RoomRow | null>(null);
  const [addFollowRoom, setAddFollowRoom] = useState<RoomRow | null>(null);
  const [addMemoRoom, setAddMemoRoom] = useState<RoomRow | null>(null);
  const [billForm, setBillForm] = useState({
    counterpartyName: '',
    tradeDate: '',
    feeSubjectId: '',
    amount: '',
    remark: '',
  });

  const [checkoutRoom, setCheckoutRoom] = useState<RoomRow | null>(null);
  const [checkoutDate, setCheckoutDate] = useState('');
  const [checkoutTypeCode, setCheckoutTypeCode] = useState('normal_expire');
  const [checkoutAdjustments, setCheckoutAdjustments] = useState<RoomCheckoutAdjustment[]>([]);
  const [checkoutConfirmation, setCheckoutConfirmation] = useState<RoomCheckoutConfirmation | null>(null);
  const [checkoutSubmitting, setCheckoutSubmitting] = useState(false);
  const [checkoutBank, setCheckoutBank] = useState(DEFAULT_CHECKOUT_BANK);

  // Additional QFT Room Drawer Modals
  const [refundDepositRoom, setRefundDepositRoom] = useState<RoomRow | null>(null);
  const [refundDepositForm, setRefundDepositForm] = useState({
    earnestBillId: '',
    refundAmount: '',
    reason: '租客协商退定释放房源',
    refundAccountName: '',
    refundBankName: '中国工商银行',
    refundAccountNo: '',
  });

  const [renewModalRoom, setRenewModalRoom] = useState<RoomRow | null>(null);
  const [renewEdits, setRenewEdits] = useState<RoomRenewDraft | null>(null);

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
  const [couponBillOptions, setCouponBillOptions] = useState<CouponTargetBill[]>([]);
  const [couponBillId, setCouponBillId] = useState('');
  const [couponBillsLoading, setCouponBillsLoading] = useState(false);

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
  const [deliveryEdits, setDeliveryEdits] = useState<RoomDeliveryDraft | null>(null);

  const [workOrderForm, setWorkOrderForm] = useState<{ room: RoomRow; kind: 'REPAIR' | 'CLEANING' } | null>(null);

  const [exchangeModalRoom, setExchangeModalRoom] = useState<RoomRow | null>(null);
  const [pendingCollectionFlow, setPendingCollectionFlow] = useState<{ flowName: string } | null>(null);

  const [subleaseModalRoom, setSubleaseModalRoom] = useState<RoomRow | null>(null);
  const [subleaseForm, setSubleaseForm] = useState({
    subleaseDate: new Date().toISOString().slice(0, 10),
    markOnly: true,
    newTenantName: '',
    newTenantPhone: '',
  });

  /**
   * 列表与底栏聚合共用同一份筛选入参。
   * 页码 / 每页条数由 `buildRoomListQuery` 追加，两个请求不会各自筛一遍。
   */
  const roomListFilterInput: RoomListFilterInput = {
    businessType,
    // 「未租」药丸是 VACANT + RESERVED 的合并口径，不能直接下推成 leaseState，
    // 由服务端筛选 `leaseState=UNLEASED` 处理；这里原样透传。
    leaseState,
    opFilter,
    storeFilter,
    keyword,
    houseCodeInput,
    searchField: extFilters.searchField,
    searchValue: extFilters.searchValue,
    staffRole: extFilters.staffRole,
    staffMemberId: extFilters.staffMemberId,
    decorationState: extFilters.decorationState,
    minPrice: extFilters.minPrice,
    maxPrice: extFilters.maxPrice,
    minFloorPrice: extFilters.minFloorPrice,
    maxFloorPrice: extFilters.maxFloorPrice,
    orientation: extFilters.orientation,
    minFloor: extFilters.minFloor,
    maxFloor: extFilters.maxFloor,
    minArea: extFilters.minArea,
    maxArea: extFilters.maxArea,
    roomTypeName: extFilters.roomTypeName,
    houseTag: extFilters.houseTag,
    areaName: extFilters.areaName,
    minRentPrice: extFilters.minRentPrice,
    maxRentPrice: extFilters.maxRentPrice,
    verifyStatus: extFilters.verifyStatus,
    vacantDaysRange: extFilters.vacantDaysRange,
    minVacantDays: extFilters.minVacantDays,
    maxVacantDays: extFilters.maxVacantDays,
    salesmanMemberId: extFilters.salesmanMemberId,
    butlerMemberId: extFilters.butlerMemberId,
    hasPrivateBath: extFilters.hasPrivateBath,
    hasBalcony: extFilters.hasBalcony,
    hasAirConditioner: extFilters.hasAirConditioner,
    hasSmartLock: extFilters.hasSmartLock,
    hasSmartMeter: extFilters.hasSmartMeter,
    onlyDirty: extFilters.onlyDirty,
    onlyFrozen: extFilters.onlyFrozen,
    onlyConfiguring: extFilters.onlyConfiguring,
    onlyExpired: extFilters.onlyExpired,
    burnHouseOnly: extFilters.burnHouseOnly,
    onlyWegArrears: extFilters.onlyWegArrears,
  };
  const roomListFilterSignature = buildRoomListFilterSignature(roomListFilterInput);
  /** 防抖后的筛选签名：快速连续输入只发最后一次请求。 */
  const debouncedFilterSignature = useDebouncedValue(roomListFilterSignature, QFT_ROOM_LIST_DEBOUNCE_MS);
  const viewState: RoomListQueryState = { viewMode, subView };
  const serverPagination = usesServerRoomPagination(viewState);
  const roomListQueryString = appendRoomListPaging(debouncedFilterSignature, viewState, page, pageSize);
  /**
   * 统计与列表共用**防抖后**的筛选串。
   * 不再用未防抖的 `roomListFilterInput`：那样每敲一个字就发一次统计请求，
   * 而且底栏会和防抖后的列表短暂对不上。
   * 分页参数不带——聚合与页码无关；`leaseState` / `subState` 照常带上，
   * 由后端拆成「底栏按全部筛选」+「药丸按去掉这两维」两套计数。
   */
  const statsQueryString = debouncedFilterSignature;
  /** 导出沿用列表筛选（不含分页），服务端固定导全量。 */
  const queryParams = buildRoomListFilterParams(roomListFilterInput);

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
      extFilters.areaName ||
      extFilters.minRentPrice ||
      extFilters.maxRentPrice ||
      extFilters.verifyStatus ||
      extFilters.vacantDaysRange ||
      extFilters.minVacantDays ||
      extFilters.maxVacantDays ||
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

  const { data: roomsPage, isLoading } = useQuery({
    queryKey: ['rooms', personalViewIdentityKey, roomListQueryString, debouncedFilterSignature],
    enabled: Boolean(profile),
    queryFn: async () => {
      const res = await apiRequest<RoomRow[]>(`/api/v1/rooms?${roomListQueryString}`);
      return { items: res.data, total: res.meta?.pagination?.total ?? res.data.length };
    },
    // 切到「房东信息」tab 会换 query key（快照模式），切回来时先用上一次的页数据，
    // 避免表格闪一下空态。分页与筛选变化仍走新的 key，不会串数据；
    // 跨企业 / 换成员时绝不复用，以免短暂展示上一身份的房号与金额。
    placeholderData: (previous, previousQuery) =>
      resolveQftPlaceholderDataForIdentity(
        previous,
        previousQuery?.queryKey[1],
        personalViewIdentityKey,
      ),
  });
  const roomsRaw = roomsPage?.items;
  /** 服务端返回的真实总条数（不是已加载条数）。 */
  const roomsTotal = roomsPage?.total ?? 0;

  /**
   * 选房弹窗（换房、CRM 带入签约）需要的是「全部空置房」，不是当前页。
   * 列表改服务端分页后不能再拿 `roomsRaw` 当全量用，这里显式取一次
   * 空置房快照（`leaseState=VACANT`，上限 100），与列表分页互不影响。
   */
  const vacantRoomsParams = new URLSearchParams({
    leaseState: 'VACANT',
    pageSize: String(QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE),
  });
  if (businessType) vacantRoomsParams.set('businessType', businessType);
  if (storeFilter) vacantRoomsParams.set('storeId', storeFilter);
  const { data: vacantRoomsForPicker } = useQuery({
    queryKey: ['rooms-vacant-picker', personalViewIdentityKey, vacantRoomsParams.toString()],
    enabled: Boolean(profile),
    queryFn: async () =>
      (await apiRequest<RoomRow[]>(`/api/v1/rooms?${vacantRoomsParams.toString()}`)).data.filter(
        (r) => r.leaseState === 'VACANT' && !r.isFrozen,
      ),
  });

  const centralizedHousingParams = new URLSearchParams({
    businessType: 'CENTRALIZED',
    pageSize: String(QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE),
  });
  if (storeFilter) centralizedHousingParams.set('storeId', storeFilter);
  const { data: centralizedHousingsList } = useQuery({
    queryKey: ['housings', personalViewIdentityKey, centralizedHousingParams.toString()],
    enabled: Boolean(profile) && businessType === 'CENTRALIZED',
    queryFn: async () =>
      (
        await apiRequest<
          Array<{
            id: string;
            houseCode: string;
            doorNumber: string;
            communityName: string;
            storeName: string;
            trustType: string;
            huxing: string | null;
            totalAreaSqm?: string | null;
            insideAreaSqm?: string | null;
            incompleteCentralizedProject?: boolean;
            salesmanName?: string | null;
            helperName?: string | null;
            butlerName?: string | null;
          }>
        >(`/api/v1/housings?${centralizedHousingParams.toString()}`)
      ).data,
  });

  const rooms = useMemo(() => {
    // 所有筛选（含「未租 = 未租 + 已定」的合并口径）都已在服务端生效，
    // 这里只剩展示排序，不能再对已加载页做过滤，否则总数与列表条数对不上。
    const list = [...(roomsRaw || [])];
    if (businessType === 'WHOLE' && viewMode === 'grid' && wholeSortMode === 'time') {
      return [...list].sort((a, b) => (b.vacantDays ?? -1) - (a.vacantDays ?? -1));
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
          const av = a.vacantDays ?? -1;
          const bv = b.vacantDays ?? -1;
          return (av - bv) * mul;
        }
        return 0;
      });
    }
    return list;
  }, [roomsRaw, businessType, viewMode, wholeSortMode, tableSort]);

  /**
   * 列表视图的数据已经是服务端分页后的当前页，直接渲染；
   * 房态图 / 经典分屏是一次性快照，仍需在前端切片（快照本身已限制条数）。
   */
  const pagedRooms = useMemo(() => {
    if (serverPagination) return rooms;
    const start = (page - 1) * pageSize;
    return rooms.slice(start, start + pageSize);
  }, [rooms, page, pageSize, serverPagination]);

  const groupedHousings = useMemo(() => {
    const groups = new Map<
      string,
      {
        housingId: string;
        title: string;
        subtitle: string;
        businessType: string;
        rooms: RoomRow[];
        incompleteProject?: boolean;
        housingSummary?: {
          id: string;
          houseCode: string;
          doorNumber: string;
          communityName: string;
          storeName: string;
        };
      }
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
    if (businessType === 'CENTRALIZED') {
      for (const h of centralizedHousingsList ?? []) {
        if (!h.incompleteCentralizedProject || groups.has(h.id)) continue;
        groups.set(h.id, {
          housingId: h.id,
          title: `${h.communityName || '未命名小区'} · ${h.doorNumber || ''}`,
          subtitle: `${h.storeName || ''} · ${h.houseCode} · 集中式`,
          businessType: 'CENTRALIZED',
          rooms: [],
          incompleteProject: true,
          housingSummary: h,
        });
      }
    }
    return Array.from(groups.values());
  }, [rooms, businessType, centralizedHousingsList]);

  const { data: stats } = useQuery({
    queryKey: ['room-stats', personalViewIdentityKey, statsQueryString],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<RoomStats>(`/api/v1/rooms/statistics?${statsQueryString}`)).data,
  });

  const { data: orgTree } = useQuery({
    queryKey: ['org-tree', personalViewIdentityKey],
    enabled: Boolean(profile),
    queryFn: async () => (await apiRequest<OrgTreeNode[]>('/api/v1/org/tree')).data,
  });
  const flattenedOrg = useMemo(() => flattenOrgTree(orgTree ?? []), [orgTree]);
  const { data: stores } = useWorkStores();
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

  const { data: feeSubjects, isLoading: feeSubjectsLoading, isError: feeSubjectsFailed } = useQuery({
    queryKey: ['fee-subjects', personalViewIdentityKey],
    enabled: Boolean(profile && billModalRoom),
    retry: false,
    queryFn: async () => (await apiRequest<{
      id: string;
      subjectName: string;
      tradeDirection: 'RECEIVABLE' | 'PAYABLE' | null;
    }[]>('/api/v1/finance/fee-subjects')).data,
  });
  const roomArrearsSubjects = feeSubjects?.filter(
    (subject) => subject.tradeDirection === null || subject.tradeDirection === 'RECEIVABLE',
  ) ?? [];
  const selectedRoomArrearsSubject = roomArrearsSubjects.find((subject) => subject.id === billForm.feeSubjectId);

  // Lookup active contract for drawer & inline card/row actions (checkout / exchange / sublease / renew / extend)
  const activeTargetRoom =
    checkoutRoom || renewModalRoom || extendModalRoom || exchangeModalRoom || subleaseModalRoom;
  const actionContractId = activeTargetRoom?.activeContractId ?? null;
  const { data: matchedContract, isSuccess: contractLoaded, fetchStatus: contractFetchStatus } = useQuery({
    queryKey: ['room-action-contract', personalViewIdentityKey, actionContractId],
    enabled: Boolean(profile && actionContractId),
    ...(renewModalRoom || exchangeModalRoom ? { staleTime: 0 } : {}),
    queryFn: async () =>
      (
        await apiRequest<{
          id: string;
          contractNo: string;
          contractStatus: string;
          contractEnd: string;
          rentPrice: string;
          priceUnit: PriceUnit | null;
          depositMoney: string;
          version: number;
          counterpartyNameSnapshot: string;
          propertyAddressSnapshot: string;
          roomNumberSnapshot: string | null;
        }>(`/api/v1/contracts/${actionContractId}`)
      ).data,
  });

  const matchedContractFetching = contractFetchStatus === 'fetching';
  const contractPriceReady = contractLoaded && contractFetchStatus === 'idle';
  const renewContract = matchedContract?.id === renewModalRoom?.activeContractId ? matchedContract : null;
  const exchangeContract = matchedContract?.id === exchangeModalRoom?.activeContractId ? matchedContract : null;
  const renewForm = renewContract && (
    renewEdits?.contractId === renewContract.id && renewEdits.version === renewContract.version
      ? renewEdits
      : { ...buildRenewFormFromContract(renewContract), contractId: renewContract.id, version: renewContract.version }
  );

  useEffect(() => {
    if (!extendModalRoom) {
      extendFormSyncedKey.current = null;
      return;
    }
    if (!matchedContract || extendModalRoom.activeContractId !== matchedContract.id) return;
    const syncKey = `${extendModalRoom.id}:${matchedContract.id}`;
    if (extendFormSyncedKey.current === syncKey) return;
    extendFormSyncedKey.current = syncKey;
    setExtendForm(buildExtendFormFromContract(matchedContract));
  }, [extendModalRoom, matchedContract]);

  const deliveryQueryKey = ['room-delivery-assets', personalViewIdentityKey, deliveryModalRoom?.id];
  const deliveryQuery = useQuery({
    queryKey: deliveryQueryKey,
    enabled: Boolean(profile && deliveryModalRoom),
    staleTime: 0,
    queryFn: async (): Promise<RoomDeliveryDraft> => {
      const roomId = deliveryModalRoom!.id;
      const { data } = await apiRequest<DeliveryAssetsSnapshot>(
        `/api/v1/rooms/${roomId}/delivery-assets`,
      );
      return {
        roomId,
        version: data.version,
        items: data.items.map((item) => ({
          itemCode: item.itemCode,
          itemName: item.itemName,
          quantity: item.quantity,
          unitValue: item.unitValue,
          condition: item.condition,
          isVerified: item.isVerified,
          remark: item.remark,
        })),
      };
    },
  });
  const loadedDelivery = deliveryQuery.isSuccess && deliveryQuery.fetchStatus === 'idle' && deliveryModalRoom &&
    deliveryQuery.data.roomId === deliveryModalRoom.id ? deliveryQuery.data : null;
  const deliverySource = loadedDelivery && deliveryEdits?.roomId === loadedDelivery.roomId
    ? deliveryEdits : loadedDelivery;
  const deliveryDraft = deliverySource?.items ?? [];
  const setDeliveryDraft = (items: DeliveryDraftItem[]) => {
    if (deliverySource) setDeliveryEdits({ ...deliverySource, items });
  };

  const checkoutContract = matchedContract?.id === checkoutRoom?.activeContractId ? matchedContract : undefined;
  const checkoutAdjustmentInputs = useMemo(() => (
    checkoutAdjustments
      .map((row) => ({ ...row, label: row.label.trim(), amount: normalizeMoneyInput(row.amount) }))
      .filter((row) => row.label && row.amount !== '0.00')
  ), [checkoutAdjustments]);
  const checkoutPreviewAdjustments = useDebouncedValue(checkoutAdjustmentInputs, 400);
  const checkoutInputsPending = checkoutPreviewAdjustments !== checkoutAdjustmentInputs;
  const checkoutAdjustmentsValid = ExecuteCheckoutRequestSchema.shape.adjustments.safeParse(checkoutAdjustmentInputs).success;
  const canPreviewCheckout = Boolean(checkoutContract && checkoutDate && checkoutAdjustmentsValid && !checkoutInputsPending);
  const checkoutPreviewQuery = useQuery({
    queryKey: ['room-checkout-preview', personalViewIdentityKey, checkoutContract?.id, checkoutDate, checkoutPreviewAdjustments],
    enabled: canPreviewCheckout,
    staleTime: 0,
    retry: false,
    queryFn: async () =>
      (
        await apiRequest<CheckoutPreview>(`/api/v1/contracts/${checkoutContract!.id}/checkout-preview`, {
          method: 'POST',
          body: { actualCheckoutDate: checkoutDate, adjustments: checkoutPreviewAdjustments },
        })
      ).data,
  });
  const checkoutPreview = canPreviewCheckout && checkoutPreviewQuery.isSuccess && checkoutPreviewQuery.fetchStatus === 'idle'
    && checkoutPreviewQuery.data.contractId === checkoutContract?.id ? checkoutPreviewQuery.data : undefined;
  const checkoutResult = checkoutConfirmation?.preview ?? checkoutPreview;
  const checkoutTotalLabel = formatCheckoutPreviewTotal(checkoutResult);
  const checkoutBaselineReady = checkoutPreview?.previewBillLineKeys !== undefined &&
    (checkoutPreview.lifecycleVersion !== 2 || Boolean(checkoutPreview.settlement));
  const reviewableCheckoutPreview = checkoutBaselineReady && checkoutPreview?.canConfirmCheckout !== false
    ? checkoutPreview : undefined;

  const reviewRoomCheckout = () => {
    if (!checkoutContract || !reviewableCheckoutPreview) return;
    setModalError(null);
    // 核对账户期间即使后台刷新，也继续提交经办人刚刚核对过的试算。
    setCheckoutConfirmation({
      preview: reviewableCheckoutPreview,
      adjustments: checkoutPreviewAdjustments,
      date: checkoutDate,
      contractVersion: checkoutContract.version,
    });
  };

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

  /**
   * 冻结提示里的「去解冻」：复用现有运营标记接口（`operational-flags`），
   * 不新增后端接口；权限校验与列表其它房态操作一致（LEASE_ROOM_STATE_CHANGE）。
   * 解冻成功后直接进入登记租客弹窗，避免用户再点一次「登记」。
   */
  const resolveFrozenRegister = async () => {
    const room = frozenRegisterRoom;
    if (!room) return;
    if (!hasPermission(AUTH_CODES.LEASE_ROOM_STATE_CHANGE)) {
      setActionError('无权限解除房间冻结，请联系管理员');
      setFrozenRegisterRoom(null);
      return;
    }
    setActionError(null);
    setFrozenResolveLoading(true);
    try {
      await apiRequest(`/api/v1/rooms/${room.id}/operational-flags`, {
        method: 'POST',
        body: { isFrozen: false, version: room.version },
      });
      await refreshRooms();
      setStatusNotice('已解除房间冻结，可继续登记租客');
      setFrozenRegisterRoom(null);
      setTenantModalState({
        open: true,
        mode: 'create',
        roomId: room.id,
        crmPrefill: crmPrefillState,
      });
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setFrozenResolveLoading(false);
    }
  };

  const saveColumnsPreference = async (draft: QftColumnSettingsDraft) => {
    // 只更新真正的个人视图；绝不能把公司共享视图改成 PERSONAL。
    // 只有接口成功返回空数组才新建；仅有公司共享视图时阻止请求。
    // savedViews 仍是 undefined（读取中 / 读取失败）时不做任何请求。
    // 首次 POST 未返回就取消、重开再保存时，等待同一身份的创建请求并改 PUT。
    const session = columnSettingsSessionRef.current;
    // 本次保存属于哪个身份 / 哪个登录会话，成功回调必须与当前值一致才写回页面。
    const identityKey = personalViewIdentityKey;
    const sessionEpoch = getAuthSessionEpoch();
    const outcome = await savePersonalColumnViewForIdentity(
      personalViewSaveSessionRef.current,
      personalViewIdentity,
      savedViewsRef.current,
      draft,
      (url, init) =>
        apiRequest<QftSavedViewLike>(url, init).then((response) => response.data),
      {
        // 等待首次创建期间可能已切换企业；apiRequest 发送时读取的是当前凭据，
        // 因此必须在真正发送前复核身份，发现不一致就放弃本次保存。
        getCurrentIdentityKey: currentIdentityKeyOrInvalid,
        // 跨标签页换令牌时全局代号先变、profile 后变；只有 profile 对应的
        // 会话仍是当前会话才放行，避免旧身份校验放行新凭据。
        getCurrentSessionEpoch: () =>
          isProfileIdentityCurrent() ? getAuthSessionEpoch() : -1,
        // 等待期间视图列表可能从 [] 刷新成仅含公司视图，必须按最新列表重新判断。
        getCurrentViews: () => savedViewsRef.current,
        // 弹层打开时绑定的视图 ID + 版本，保存时不再按最新列表重选目标。
        binding: columnSettings?.binding,
      },
    ).catch(async (error: unknown) => {
      if (error instanceof QftViewCreateConflict && currentIdentityKeyOrInvalid() === identityKey) {
        await queryClient.invalidateQueries({ queryKey: ['views', identityKey] });
      }
      throw error;
    });
    if (!outcome) {
      throw new Error(
        savedViewsRef.current === undefined
          ? '个人视图尚未读取完成，请稍后再试'
          : '当前视图状态已变化，请关闭后重新打开列设置',
      );
    }
    const applied = applyPersonalColumnViewIfCurrent(
      session,
      () => columnSettingsSessionRef.current,
      () => {
        setColumns(draft.columns);
        setFrozenColCount(draft.frozenColCount);
        setRowDensity(draft.rowDensity);
        setColumnSettings(null);
        setStatusNotice(buildPersonalColumnViewSavedNotice(draft));
      },
      {
        identityKey,
        getCurrentIdentityKey: currentIdentityKeyOrInvalid,
        sessionEpoch,
        getCurrentSessionEpoch: () =>
          isProfileIdentityCurrent() ? getAuthSessionEpoch() : -1,
      },
    );
    // 保存期间已取消：成功回调不再写回草稿，也不触发视图刷新把草稿带回页面。
    // 但上面已记住新建记录身份，重开保存会 PUT 而不是再 POST。
    if (!applied) return;
    await queryClient.invalidateQueries({ queryKey: ['views'] });
  };

  const resetAllFilters = () => {
    setFiltersFrozen(false);
    setLeaseState('');
    setOpFilter('ALL');
    setLandlordStateFilter('ALL');
    setStoreFilter('');
    setKeyword('');
    setHouseCodeInput('');
    setExtFilters(INITIAL_EXTENDED_FILTERS);
    setPage(1);
  };

  const handleRoomFormSuccess = (message: string) => {
    setStatusNotice(message);
    void queryClient.invalidateQueries({ queryKey: ['rooms'] });
    void queryClient.invalidateQueries({ queryKey: ['rooms-stats'] });
    void queryClient.invalidateQueries({ queryKey: ['room-stats'] });
  };

  const handleAddRoomArrears = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!billModalRoom || !billForm.tradeDate || !selectedRoomArrearsSubject) return;
    setModalError(null);
    try {
      await apiRequest('/api/v1/finance/bills/room-arrears', {
        method: 'POST',
        withIdempotency: true,
        body: {
          storeId: billModalRoom.storeId,
          housingId: billModalRoom.housingId,
          roomId: billModalRoom.id,
          ...(!billUsesCurrentTenant && { counterpartyName: billForm.counterpartyName.trim() || '房间账单对象' }),
          tradeDate: billForm.tradeDate,
          items: [
            {
              feeSubjectId: selectedRoomArrearsSubject.id,
              itemTradeDate: billForm.tradeDate,
              amount: normalizeMoneyInput(billForm.amount),
              costBearingParty: 'TENANT',
              remark: billForm.remark.trim(),
            },
          ],
        },
      });
      setBillModalRoom(null);
      setStatusNotice('已为房间生成快速应收/欠费账单');
      void queryClient.invalidateQueries({ queryKey: ['room-checkout-preview'] });
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleConfirmRoomCheckout = async () => {
    if (!checkoutContract || !checkoutConfirmation || checkoutSubmitting) return;
    const { preview, adjustments, date, contractVersion } = checkoutConfirmation;
    if (preview.contractId !== checkoutContract.id) return;
    setModalError(null);
    setCheckoutSubmitting(true);
    try {
      const res = await apiRequest<{ contractStatus: string }>(contractCheckoutPath(preview.contractId, preview.previewBillLineKeys), {
        method: 'POST',
        withIdempotency: true,
        body: {
          actualCheckoutDate: date,
          checkoutTypeCode,
          refundAccountName: checkoutBank.accountName || checkoutContract.counterpartyNameSnapshot,
          refundBankName: checkoutBank.bankName || null,
          refundAccountNo: checkoutBank.accountNo || null,
          adjustments,
          ...(preview.settlement && {
            settlementRefundLines: preview.settlement.refundLines,
            settlementDeductLines: preview.settlement.deductLines,
          }),
          version: contractVersion,
        },
      });
      setCheckoutRoom(null);
      setCheckoutConfirmation(null);
      setCheckoutAdjustments([]);
      setStatusNotice(
        res.data.contractStatus === 'CHECKING_OUT'
          ? '已提交退房审批单（房间已标注“待退房”），审批通过后将自动结清并释放房源'
          : '已完成退房结算、冻结旧门锁密码并释放房间为空置脏房',
      );
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
      if (isCheckoutPreviewConflict(err)) {
        setCheckoutConfirmation(null);
        void checkoutPreviewQuery.refetch();
      }
    } finally {
      setCheckoutSubmitting(false);
    }
  };

  const handleRefundDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundDepositRoom) return;
    setModalError(null);
    if (!refundDepositForm.earnestBillId) {
      setModalError('未找到当前定金应收，请刷新房间列表后重新打开退款表单');
      return;
    }
    if (!refundDepositForm.refundAmount.trim()) {
      setModalError('请填写应退定金金额');
      return;
    }
    try {
      const res = await apiRequest<{ mode: 'PENDING_APPROVAL' | 'DIRECT_REFUNDED'; approvalId?: string | null }>(
        `/api/v1/rooms/${refundDepositRoom.id}/refund-deposit`,
        {
          method: 'POST',
          body: {
            earnestBillId: refundDepositForm.earnestBillId,
            refundAmount: normalizeMoneyInput(refundDepositForm.refundAmount),
            reason: refundDepositForm.reason,
            refundAccountName: refundDepositForm.refundAccountName || undefined,
            refundBankName: refundDepositForm.refundBankName || undefined,
            refundAccountNo: refundDepositForm.refundAccountNo || undefined,
          },
        },
      );
      setRefundDepositRoom(null);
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
    if (!deliveryModalRoom || !deliverySource || !isProfileIdentityCurrent()) return;
    const latestRead = queryClient.getQueryState(deliveryQueryKey);
    if (latestRead?.status !== 'success' || latestRead.fetchStatus !== 'idle') return;
    setModalError(null);
    const items = deliveryDraft.map((item) => ({
      ...item,
      unitValue: item.unitValue?.trim() ? normalizeMoneyInput(item.unitValue) : null,
    }));
    const body = { expectedVersion: deliverySource.version, items };
    try {
      if (submitApproval) {
        await apiRequest(`/api/v1/rooms/${deliveryModalRoom.id}/submit-delivery-approval`, {
          method: 'POST',
          body,
        });
        setStatusNotice('已保存房屋交割清单并提交「交割单审批」');
      } else {
        await apiRequest(`/api/v1/rooms/${deliveryModalRoom.id}/delivery-assets`, {
          method: 'PUT',
          body,
        });
        setStatusNotice('已保存房屋物品交割清单并实时留存核验记录');
      }
      setDeliveryModalRoom(null);
      await queryClient.invalidateQueries({ queryKey: ['room-delivery-assets'] });
      await queryClient.invalidateQueries({ queryKey: ['approvals'] });
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const closePendingSublease = (notice: string) => {
    setSubleaseModalRoom(null);
    setStatusNotice(notice);
  };

  const handleConfirmRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewForm || !renewContract || !contractPriceReady) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/contracts/${renewForm.contractId}/renew`, {
        method: 'POST',
        withIdempotency: true,
        body: {
          newContractEnd: renewForm.newContractEnd,
          newRentPrice: normalizeMoneyInput(renewForm.newRentPrice),
          priceUnit: renewForm.priceUnit,
          newDepositMoney: normalizeMoneyInput(renewForm.newDepositMoney),
          paymentMethodCode: renewForm.paymentMethodCode,
          freeRentDays: Number(renewForm.freeRentDays || 0),
          version: renewForm.version,
        },
      });
      setRenewModalRoom(null);
      setStatusNotice(`合同 ${renewContract.contractNo} 已续约至 ${renewForm.newContractEnd}`);
      await refreshRooms();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const closePendingExtend = (notice: string) => {
    setExtendModalRoom(null);
    setStatusNotice(notice);
  };

  const loadCouponTargetBills = async (room: RoomRow) => {
    setCouponBillsLoading(true);
    setCouponBillOptions([]);
    setCouponBillId('');
    try {
      const res = await apiRequest<{
        tenantBills?: Array<{
          id: string;
          billCode?: string;
          contractId?: string | null;
          tradeDirection?: string;
          billStatus?: string;
          sourceType?: string;
          billTerm?: string;
          receivableAmount?: string;
          realAmount?: string;
          debtAmount?: string;
          rentDebtAmount?: string;
        }>;
      }>(`/api/v1/rooms/${room.id}/profile`);
      const bills = (res.data.tenantBills || []).flatMap((bill): CouponTargetBill[] => {
        if (bill.tradeDirection !== 'RECEIVABLE') return [];
        if (bill.billStatus === 'SETTLED' || bill.billStatus === 'CANCELLED') return [];
        // 只抵当前租客当前合同的租金账单；合同押金、定金和旧租客欠款都不是默认可抵目标。
        if (!room.activeContractId || bill.contractId !== room.activeContractId) return [];
        if (bill.billTerm === '押金' || !(Number(bill.rentDebtAmount) > 0)) return [];
        if (
          bill.receivableAmount === '***' ||
          bill.realAmount === '***' ||
          bill.debtAmount === '***'
        ) {
          return [];
        }
        const debt = Number(bill.debtAmount ?? '0.00');
        if (!(debt > 0)) return [];
        return [{
          id: bill.id,
          label: `${bill.billTerm || bill.billCode || '租金账单'} · 待收 ¥${debt.toFixed(2)}`,
        }];
      });
      setCouponBillOptions(bills);
      if (bills.length === 1) setCouponBillId(bills[0].id);
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setCouponBillsLoading(false);
    }
  };

  const handleGrantCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!couponModalRoom) return;
    setModalError(null);
    if (couponForm.couponType === 'CASH') {
      if (couponBillsLoading) {
        setModalError('正在读取可抵扣账单，请稍候');
        return;
      }
      if (!couponBillId) {
        setModalError(
          couponBillOptions.length === 0
            ? '当前房间没有可抵扣的待收租金账单，不能发放现金直抵券'
            : '请选择要抵扣的租金账单',
        );
        return;
      }
    }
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
          ...(couponForm.couponType === 'CASH' && couponBillId ? { billId: couponBillId } : {}),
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

  const confirmSoftDeleteHousing = async () => {
    if (!deleteHousingTarget) return;
    setModalError(null);
    setDeletingTarget(true);
    try {
      await apiRequest(`/api/v1/housings/${deleteHousingTarget.housingId}/soft-delete`, { method: 'POST' });
      setStatusNotice('已将该套房源移入回收站并释放配额，可在“设置 → 房源回收站”一键恢复');
      setDeleteHousingTarget(null);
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
        if (targetRoom.isFrozen) {
          setFrozenRegisterRoom(targetRoom);
          break;
        }
        setTenantModalState({
          open: true,
          mode: 'create',
          roomId: targetRoom.id,
          crmPrefill: crmPrefillState,
        });
        break;
      case 'register_deposit':
        setAddDepositRoom(targetRoom);
        break;
      case 'refund_deposit': {
        // 遮罩或无当前定金时留空，不用固定金额顶替真实可退额；服务端再按真实数据校验。
        const candidateAmt = resolveInitialRefundDepositAmount(targetRoom.earnestAmount);
        setRefundDepositForm({
          earnestBillId: targetRoom.earnestBillId ?? '',
          refundAmount: candidateAmt,
          reason: '租客协商退定释放房源',
          refundAccountName: targetRoom.activeTenantNameMasked && !isContactDisplayPlaceholder(targetRoom.activeTenantNameMasked)
            ? targetRoom.activeTenantNameMasked
            : '',
          refundBankName: '中国工商银行',
          refundAccountNo: '',
        });
        setRefundDepositRoom(targetRoom);
        break;
      }
      case 'tenant_bill':
        openRoomDetailById(targetRoom.id, { initialTab: 'tenant_bills' });
        break;
      case 'checkout':
        setCheckoutConfirmation(null);
        setCheckoutAdjustments((rows) => rows.length ? [] : rows);
        setCheckoutTypeCode('normal_expire');
        setCheckoutDate(new Date().toISOString().slice(0, 10));
        // 仅在打开时重置退款账户；当前弹窗内返回试算（包括 409）仍保留草稿。
        setCheckoutBank(DEFAULT_CHECKOUT_BANK);
        setCheckoutRoom(targetRoom);
        break;
      case 'renew':
        setRenewEdits(null);
        setRenewModalRoom(targetRoom);
        break;
      case 'extend':
        extendFormSyncedKey.current = null;
        setExtendModalRoom(targetRoom);
        break;
      case 'exchange':
        setExchangeModalRoom(targetRoom);
        break;
      case 'original_exchange':
        setPendingCollectionFlow({ flowName: '原条件换房' });
        break;
      // 新版「更多」菜单用 sublease，旧版房间详情「办理转租换签」仍传 transfer，二者共用转租办理弹窗。
      case 'transfer':
      case 'sublease':
        setSubleaseModalRoom(targetRoom);
        break;
      case 'cash_coupon':
        setCouponForm((prev) => ({ ...prev, couponType: 'CASH' }));
        setCouponModalRoom(targetRoom);
        void loadCouponTargetBills(targetRoom);
        break;
      case 'first_month_coupon':
        setCouponForm((prev) => ({ ...prev, couponType: 'FIRST_MONTH' }));
        setCouponBillOptions([]);
        setCouponBillId('');
        setCouponModalRoom(targetRoom);
        break;
      case 'add_arrears':
        setBillForm({
          counterpartyName: '',
          tradeDate: formatReserveCustomerShanghaiDate(new Date()),
          feeSubjectId: '',
          amount: '',
          remark: `${targetRoom.houseCode}-${targetRoom.roomNumber} 追加欠费账单`,
        });
        setBillModalRoom(targetRoom);
        break;
      case 'follow_up':
        if (canWriteHousing) setAddFollowRoom(targetRoom);
        break;
      case 'remark':
        if (canWriteHousing) setAddMemoRoom(targetRoom);
        break;
      case 'batch_salesman':
        setBatchSalesmanInit({
          oldSalesmanId: targetRoom.salesmanMemberId || undefined,
          side: 'ROOM',
        });
        setBatchSalesmanOpen(true);
        break;
      case 'delete_room':
        setModalError(null);
        setDeleteRoomTarget(targetRoom);
        break;
      case 'edit_room':
        setEditRoomForm({
          pricingAmount: targetRoom.pricingAmount,
          lowPriceAmount: targetRoom.lowPriceAmount || '',
        });
        setEditRoomTarget(targetRoom);
        break;
      case 'create_delivery_order':
      case 'delivery_assets':
        setDeliveryEdits(null);
        setDeliveryModalRoom(targetRoom);
        break;
      case 'repair':
        setWorkOrderForm({ room: targetRoom, kind: 'REPAIR' });
        break;
      case 'clean':
        setWorkOrderForm({ room: targetRoom, kind: 'CLEANING' });
        break;
      case 'quick_bill':
        setQuickAccountingRoom(targetRoom);
        break;
      default:
        openRoomDetail(targetRoom, 'info');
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
    if (left === undefined) return { className: 'whitespace-nowrap px-2.5', style: { minWidth: minW } };
    return {
      className: 'sticky z-10 whitespace-nowrap bg-white px-2.5 shadow-[2px_0_4px_-2px_rgba(15,23,42,0.12)]',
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

  /**
   * 底栏「总租客租金 / 总租客押金」全部来自服务端聚合（`getRoomStatistics`），
   * 不再对已加载的最多 100 行求和，也不再用空置房定价顶替在租租金（R-40）。
   * 金额不可见时后端返回 `'***'`，这里原样展示。
   */
  const totalRoomRent = stats?.totalTenantRent;
  const totalRoomDeposit = stats?.totalTenantDeposit;
  /**
   * 合租底栏按 batch-A 原文使用「套 / 间」口径，金额只读接口快照，前端不重算。
   * 「套」数由服务端按与列表相同的完整筛选 where 对 housingId 去重，
   * 不能用当前页 rooms 去重（第 2 页只有 1 条时会显示「共1套」）。
   */
  const leftRoomSummary =
    businessType === 'JOINT'
      ? formatJointRoomListSummary(totalRoomRent, totalRoomDeposit)
      : `【总租客租金：${formatRoomListAggregateMoney(totalRoomRent)} | 总租客押金：${formatRoomListAggregateMoney(totalRoomDeposit)}】`;
  const rightRoomMeta =
    businessType === 'JOINT'
      ? formatJointRoomListMeta(stats)
      : formatRoomListTotalMeta(stats);

  /**
   * 筛选变化一律回第 1 页：否则在第 5 页搜一个只有 12 条结果的词，
   * 会请求第 5 页而拿到空列表，看起来像「搜不到」。
   * 防抖后的签名才回页，避免逐字符输入时反复抖动页码。
   */
  const lastFilterSignatureRef = useRef(debouncedFilterSignature);
  useEffect(() => {
    if (lastFilterSignatureRef.current === debouncedFilterSignature) return;
    lastFilterSignatureRef.current = debouncedFilterSignature;
    setPage(1);
  }, [debouncedFilterSignature]);

  const drawerFilters = {
    ...extFilters,
    businessType,
    leaseState,
    subState: opFilter,
    storeId: storeFilter,
    keyword,
  };
  const frozenConditions = getFrozenRoomConditions(drawerFilters, filtersFrozen, stores ?? [], orgMembers ?? []);

  return (
    <AppShell>
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-room-detail-integration="qft-modal"
        data-qft-rent-business-type={businessType}
      >
        <QftListPage
          title={businessType === 'WHOLE' ? '整租管理' : businessType === 'CENTRALIZED' ? '集中管理' : '合租管理'}
          tabs={
            <>
              {[
                { key: 'rooms' as const, label: '房间信息' },
                { key: 'landlords' as const, label: businessType === 'CENTRALIZED' ? '项目信息' : '房东信息' },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-pressed={subView === t.key}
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
            </>
          }
          toolbar={
            <>
              {/* 综合查询 */}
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

              {/* 默认视图下拉：batch-A 原文 5 项，未采到的新建/个人/公司视图只铺入口。 */}
              <div className="relative">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={viewMenuOpen}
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
                    role="menu"
                    aria-label="默认视图"
                    data-testid="qft-view-menu"
                    onClick={(e) => e.stopPropagation()}
                    className="mw-popover absolute right-0 top-9 z-50 w-56 p-1.5 text-[12px]"
                  >
                    {QFT_VIEW_MENU_ITEMS.map((item) => {
                      const isDefault = item === '默认视图';
                      return (
                        <button
                          key={item}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setViewMenuOpen(false);
                            if (isDefault) {
                              setSubView('rooms');
                              setPage(1);
                              return;
                            }
                            setStatusNotice(`待采集：${item.replace('+', '')}表单与保存流程尚未采集`);
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa] hover:text-[#185bb1]"
                        >
                          <span>{item}</span>
                          {isDefault && <Check className="h-3.5 w-3.5 text-[#245ce5]" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 批量下拉：batch-A 原文 4 项；四项表单均未采到，点击只标待采集，不发写请求。 */}
              <div className="relative">
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={batchMenuOpen}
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
                    role="menu"
                    aria-label="批量"
                    data-testid="qft-batch-menu"
                    onClick={(e) => e.stopPropagation()}
                    className="mw-popover absolute right-0 top-9 z-50 w-48 p-1.5 text-[12px]"
                  >
                    {QFT_BATCH_MENU_ITEMS.map((item) => (
                      <button
                        key={item}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setBatchMenuOpen(false);
                          setStatusNotice(`待采集：${item}表单与提交接口尚未采集，本次不发请求`);
                        }}
                        className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-[#4f5368] hover:bg-[#f3f6fa]"
                      >
                        {item}
                      </button>
                    ))}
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
                onClick={() => {
                  setQrExpiresAt(new Date(Date.now() + 24 * 60 * 60 * 1000));
                  setQrDetailsOpen(false);
                  setQrNotice(null);
                }}
                title={QFT_QR_REGISTER_COPY.title}
                aria-label={QFT_QR_REGISTER_COPY.title}
                className="mw-btn-secondary inline-flex h-[30px] w-[30px] items-center justify-center text-[#526077] hover:text-[#245ce5]"
              >
                <QrCode className="h-4 w-4" />
              </button>
            </>
          }
          filters={
            <QftFilterBar
              onSearch={() => setPage(1)}
              onReset={resetAllFilters}
              more={{ onOpen: () => setMoreFiltersOpen(true), active: hasExtendedFilters }}
              frozenConditions={frozenConditions}
            >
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
            </QftFilterBar>
          }
          statuses={subView === 'rooms' ? (
              <div className="flex flex-wrap items-center gap-2">
                {/* Merged Primary Pill Group: [全部 | 可租 | 已定 | 冻结] */}
                <div className="inline-flex items-center overflow-hidden rounded-[6px] bg-[#eef4ff] p-0.5">
                  {[
                    {
                      key: 'ALL',
                      label: '全部',
                      count: resolveQftRoomPillCount(stats, 'totalRooms'),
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
                      count: resolveQftRoomPillCount(stats, 'vacantRooms'),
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
                      count: resolveQftRoomPillCount(stats, 'reservedRooms'),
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
                      count: resolveQftRoomPillCount(stats, 'frozenRooms'),
                      active: opFilter === 'FROZEN',
                      onClick: () => {
                        setLeaseState('');
                        setOpFilter(opFilter === 'FROZEN' ? 'ALL' : 'FROZEN');
                        setPage(1);
                      },
                    },
                  ].map(({ key, ...item }) => (
                    <QftStatusPill key={key} {...item} />
                  ))}
                </div>

                {/* Standalone Pills: [未租] [已租] [已到期] */}
                {[
                  {
                    key: 'UNLEASED',
                    label: '未租',
                    count: resolveQftRoomPillCount(stats, 'unleasedRooms'),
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
                    count: resolveQftRoomPillCount(stats, 'leasedRooms'),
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
                    count: resolveQftRoomPillCount(stats, 'expiredRooms'),
                    active: leaseState === 'EXPIRED' && opFilter === 'ALL',
                    onClick: () => {
                      setLeaseState(leaseState === 'EXPIRED' ? '' : 'EXPIRED');
                      setOpFilter('ALL');
                      setPage(1);
                    },
                  },
                ].map(({ key, ...item }) => (
                  <QftStatusPill key={key} {...item} />
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { key: 'ALL' as const, label: '全部' },
                  { key: 'FULL_LEASED' as const, label: '已租完' },
                  { key: 'PARTIAL_VACANT' as const, label: '未租完' },
                  { key: 'FROZEN' as const, label: '冻结' },
                  { key: 'MINE' as const, label: '本人已收房源' },
                ].map((item) => (
                  <QftStatusPill
                    key={item.key}
                    label={item.label}
                    count={item.key === 'ALL' ? groupedHousings.length : undefined}
                    active={landlordStateFilter === item.key}
                    onClick={() => {
                      setLandlordStateFilter(item.key);
                      setPage(1);
                    }}
                  />
                ))}
              </div>
          )}
          viewActions={subView === 'rooms' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title={QFT_VIEW_MODE_TIPS.classic}
                  aria-label={QFT_VIEW_MODE_TIPS.classic}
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
                  title={QFT_VIEW_MODE_TIPS.table}
                  aria-label={QFT_VIEW_MODE_TIPS.table}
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
                  title={QFT_VIEW_MODE_TIPS.grid}
                  aria-label={QFT_VIEW_MODE_TIPS.grid}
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
                  title={savedViewsReady ? '列显示设置' : '正在读取个人列设置'}
                  aria-label="列显示设置"
                  disabled={!savedViewsReady}
                  onClick={openColumnSettings}
                  className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-[5px] border border-transparent text-[#526077] transition hover:border-[#dce4ec] hover:bg-[#f4f7fb] hover:text-[#245ce5] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Columns3 className="h-4 w-4" />
                </button>
              </div>
          )}
        >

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
          <QftListTable
            pagination={{
              page,
              pageSize,
              total: filteredLandlordHousings.length,
              onPageChange: setPage,
              onPageSizeChange: setPageSize,
              leftSummary: `共 ${filteredLandlordHousings.length} 套房东托管房源`,
            }}
          >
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
                    const summary = hg.housingSummary;
                    const leasedCnt = hg.rooms.filter((r) => r.leaseState === 'LEASED').length;
                    const vacantCnt = hg.rooms.filter((r) => r.leaseState === 'VACANT' && !r.isFrozen).length;
                    const canTrash =
                      hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) &&
                      (hg.incompleteProject ||
                        hg.rooms.every((r) => r.leaseState === 'VACANT' || r.leaseState === 'EXPIRED'));
                    return (
                      <tr key={hg.housingId}>
                        <td className="font-mono text-[#526077]">{lead?.houseCode || summary?.houseCode || '—'}</td>
                        <td className="text-[#4f5368]">{lead?.storeName || summary?.storeName || '—'}</td>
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
                          {hg.incompleteProject
                            ? '待分配房间（继续登记）'
                            : `共${hg.rooms.length}间（已租${leasedCnt}/可租${vacantCnt}）`}
                        </td>
                        <td className="mw-qft-sticky-right">
                          {hg.incompleteProject && hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE) ? (
                            <button
                              type="button"
                              className="mw-btn-primary px-2.5 py-1 text-[12px]"
                              onClick={() =>
                                setLandlordModalState({
                                  open: true,
                                  mode: 'create',
                                  defaultBusinessType: 'CENTRALIZED',
                                  housingId: hg.housingId,
                                  continueCentralizedProject: true,
                                })
                              }
                            >
                              继续登记
                            </button>
                          ) : (
                          <QftRowActions
                            primary={canLookHousingInfoForBiz(lead?.businessType || businessType) ? {
                              kind: 'view',
                              onClick: () => setSelectedLandlordDetail({ housingId: hg.housingId, initialTab: 'info' }),
                            } : undefined}
                            expanded={landlordActionMenu?.housingId === hg.housingId}
                            onMore={(e) => {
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
                          />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
          </QftListTable>
        )}

        {/* VIEW 0: QFT CLASSIC SPLIT MODE (经典分屏 + 14子页签联查) */}
        {subView === 'rooms' && viewMode === 'classic' && (
          <ClassicSplitView
            groupedHousings={groupedHousings}
            onSelectRoomById={(id) => {
              const found = rooms.find((x) => x.id === id);
              if (found) openRoomDetail(found, 'info');
            }}
            onOpenRoomAction={(id, act) => {
              const found = rooms.find((x) => x.id === id);
              if (found) runRoomAction(found, act);
            }}
          />
        )}

        {/* VIEW 1: ROOM GRID BOARD (房态图 — 合租含紫色房东卡+子房卡，整租/集中式含排序单选) */}
        {subView === 'rooms' && viewMode === 'grid' && (
          <div className="flex min-h-0 flex-1 flex-col">
            <QftRoomGrid
              grouped
              legend={
                <QftRoomStatusLegend businessType={businessType as 'WHOLE' | 'JOINT' | 'CENTRALIZED'} />
              }
              empty={!isLoading && groupedHousings.length === 0}
              emptyMessage="当前筛选条件与数据范围下暂无可见房源"
              header={(businessType === 'WHOLE' || businessType === 'CENTRALIZED') && (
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
            >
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
                            const cardAppearance = resolveQftRoomCardAppearance(r);
                            const badge = ROOM_LEASE_BADGES[r.leaseState];
                            return (
                              <div
                                key={r.id}
                                role="button"
                                tabIndex={0}
                                onClick={() => openRoomDetail(r, 'info')}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    openRoomDetail(r, 'info');
                                  }
                                }}
                                className={`flex cursor-pointer flex-col overflow-hidden rounded-[8px] border border-[#dce4ec] bg-white text-left transition hover:border-[#245ce5]/55 hover:shadow-sm ${
                                  activeRoomId === r.id ? 'ring-2 ring-[#245ce5]' : ''
                                }`}
                              >
                                <div className={`h-1.5 w-full shrink-0 ${cardAppearance.barClassName}`} />
                                <div className="flex flex-1 flex-col justify-between p-3">
                                  <div>
                                    <div className="flex items-center justify-between gap-1">
                                      <span className="truncate text-[13px] font-semibold text-[#191b2e]">{r.roomNumber}</span>
                                      <span className="flex shrink-0 items-center gap-1">
                                        <span className={badge.className}>{badge.label}</span>
                                        {cardAppearance.frozenBadge && (
                                          <span data-frozen-badge className="rounded bg-[#64748b] px-1 py-0.5 text-[10px] text-white">冻</span>
                                        )}
                                      </span>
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
                                                  ...resolveQftRoomMoreMenuLayout(
                                                    r,
                                                    {
                                                      canEditSalesman: canEditSalesmanForBiz(r.businessType),
                                                      canDeleteRoom: canWriteHousing,
                                                      canWriteHousing,
                                                    },
                                                    { right: rect.right, bottom: rect.bottom },
                                                    {
                                                      width: window.innerWidth,
                                                      height: window.innerHeight,
                                                    },
                                                  ),
                                                },
                                          );
                                        }}
                                        className="inline-flex items-center gap-0.5 rounded border border-[#dce4ec] bg-white px-1.5 py-0.5 text-[10.5px] text-[#245ce5] hover:bg-[#eef4ff]"
                                      >
                                        操作 <ChevronDown className="h-3 w-3" />
                                      </button>
                                    </div>
                                    <div className="mt-1.5 truncate text-[11.5px] text-[#4f5368]">
                                      {r.activeTenantNameMasked ? (
                                        `${r.activeTenantNameMasked} ${r.activeTenantPhoneMasked || ''}`
                                      ) : r.leaseState === 'VACANT' ? (
                                        <span className="font-medium text-[#e11d48] tabular-nums">
                                          {formatVacantDaysCardBadge(r.leaseState, r.vacantDays)}
                                        </span>
                                      ) : (
                                        '查看详情'
                                      )}
                                    </div>
                                    {r.activeContractEnd && (
                                      <div className="mt-0.5 font-mono text-[10.5px] text-[#8b8fa3]">到期 {r.activeContractEnd}</div>
                                    )}
                                  </div>

                                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-[#f0f4f9] pt-2" onClick={(e) => e.stopPropagation()}>
                                    <div className="flex flex-wrap gap-1">
                                      {r.isDirty && <span className="rounded bg-[#fef7ec] px-1 py-0.5 text-[10px] text-[#9a5b10]">脏</span>}
                                      {r.isConfiguring && <span className="rounded bg-[#f1f5f9] px-1 py-0.5 text-[10px] text-[#526077]">配</span>}
                                    </div>
                                    <div className="flex items-center gap-1">
                                      {r.leaseState === 'VACANT' && (
                                        <button
                                          type="button"
                                          aria-label="登记租客"
                                          onClick={() => runRoomAction(r, 'register_tenant')}
                                          className="rounded border border-[#bfe5d2] px-1.5 py-0.5 text-[10px] font-medium text-[#216c54] hover:bg-[#edf8f2]"
                                        >
                                          +
                                        </button>
                                      )}
                                      {(r.leaseState === 'LEASED' || r.leaseState === 'EXPIRED') && (
                                        <>
                                          <button type="button" onClick={() => runRoomAction(r, 'tenant_bill')} className="rounded border border-[#bfd6ff] px-1.5 py-0.5 text-[10px] font-medium text-[#185bb1] hover:bg-[#e4eeff]">账</button>
                                          <button type="button" onClick={() => runRoomAction(r, 'checkout')} className="rounded border border-[#f3c9cb] px-1.5 py-0.5 text-[10px] font-medium text-[#a43e42] hover:bg-[#fff6f5]">退</button>
                                          <button type="button" onClick={() => runRoomAction(r, 'renew')} className="rounded border border-[#bfd6ff] px-1.5 py-0.5 text-[10px] font-medium text-[#245ce5] hover:bg-[#e4eeff]">续</button>
                                        </>
                                      )}
                                      {canManageWorkOrders && (
                                        <>
                                          <button type="button" onClick={() => runRoomAction(r, 'repair')} className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077] hover:bg-[#f2f5fb]">修</button>
                                          <button type="button" onClick={() => runRoomAction(r, 'clean')} className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077] hover:bg-[#f2f5fb]">洁</button>
                                        </>
                                      )}
                                      <button
                                        type="button"
                                        aria-label="更多"
                                        title="更多"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          const rect = e.currentTarget.getBoundingClientRect();
                                          setRoomActionMenu({
                                            room: r,
                                            ...resolveQftRoomMoreMenuLayout(
                                              r,
                                              {
                                                canEditSalesman: canEditSalesmanForBiz(r.businessType),
                                                canDeleteRoom: canWriteHousing,
                                                canWriteHousing,
                                              },
                                              { right: rect.right, bottom: rect.bottom },
                                              {
                                                width: window.innerWidth,
                                                height: window.innerHeight,
                                              },
                                            ),
                                          });
                                        }}
                                        className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077] hover:bg-[#f2f5fb]"
                                      >
                                        ⋯
                                      </button>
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
                    const cardAppearance = resolveQftRoomCardAppearance(r);
                    const badge = ROOM_LEASE_BADGES[r.leaseState];
                    return (
                      <div
                        key={r.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => openRoomDetail(r, 'info')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            openRoomDetail(r, 'info');
                          }
                        }}
                        className="flex cursor-pointer flex-col overflow-hidden rounded-[8px] border border-[#dce4ec] bg-white text-left transition hover:border-[#245ce5]/55 hover:shadow-sm"
                      >
                        <div className={`h-1.5 w-full shrink-0 ${cardAppearance.barClassName}`} />
                        <div className="flex flex-1 flex-col justify-between p-3">
                          <div>
                            <div className="flex items-center justify-between gap-1">
                              <span className="truncate text-[13px] font-semibold text-[#191b2e]">
                                {r.communityName} {r.doorNumber} · {r.roomNumber}
                              </span>
                              <span className="flex shrink-0 items-center gap-1">
                                <span className={badge.className}>{badge.label}</span>
                                {cardAppearance.frozenBadge && (
                                  <span data-frozen-badge className="rounded bg-[#64748b] px-1 py-0.5 text-[10px] text-white">冻</span>
                                )}
                              </span>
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
                              {r.activeTenantNameMasked ? (
                                `${r.activeTenantNameMasked} ${r.activeTenantPhoneMasked || ''}`
                              ) : r.leaseState === 'VACANT' ? (
                                <span className="font-medium text-[#e11d48] tabular-nums">
                                  {formatVacantDaysCardBadge(r.leaseState, r.vacantDays)}
                                </span>
                              ) : (
                                '查看详情'
                              )}
                            </div>
                          </div>
                          <div className="mt-2 flex items-center justify-end gap-1 border-t border-[#f0f4f9] pt-2" onClick={(e) => e.stopPropagation()}>
                            {r.leaseState === 'VACANT' ? (
                              <button type="button" aria-label="登记租客" onClick={() => runRoomAction(r, 'register_tenant')} className="rounded border border-[#bfe5d2] px-1.5 py-0.5 text-[10px] text-[#216c54]">+</button>
                            ) : (
                              <button type="button" onClick={() => runRoomAction(r, 'tenant_bill')} className="rounded border border-[#bfd6ff] px-1.5 py-0.5 text-[10px] text-[#185bb1]">账</button>
                            )}
                            {canManageWorkOrders && (
                              <>
                                <button type="button" onClick={() => runRoomAction(r, 'repair')} className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077]">修</button>
                                <button type="button" onClick={() => runRoomAction(r, 'clean')} className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077]">洁</button>
                              </>
                            )}
                            <button
                              type="button"
                              aria-label="更多"
                              title="更多"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setRoomActionMenu({
                                  room: r,
                                  ...resolveQftRoomMoreMenuLayout(
                                    r,
                                    {
                                      canEditSalesman: canEditSalesmanForBiz(r.businessType),
                                      canDeleteRoom: canWriteHousing,
                                      canWriteHousing,
                                    },
                                    { right: rect.right, bottom: rect.bottom },
                                    {
                                      width: window.innerWidth,
                                      height: window.innerHeight,
                                    },
                                  ),
                                });
                              }}
                              className="rounded border border-[#dce4ec] px-1.5 py-0.5 text-[10px] text-[#526077]"
                            >
                              ⋯
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </QftRoomGrid>

            <QftPagination
              page={page}
              pageSize={pageSize}
              total={roomsTotal}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
              leftSummary={leftRoomSummary}
              rightMeta={rightRoomMeta}
              pageSizeOptions={QFT_ROOM_LIST_PAGE_SIZE_OPTIONS}
            />
          </div>
        )}

        {/* VIEW 2: HIGH-DENSITY TABLE VIEW (简约模式 — 1:1 QFT 35/30列配置支持 + 底部分页汇总) */}
        {subView === 'rooms' && viewMode === 'table' && (
          <QftListTable
            rowDensity={rowDensity}
            pagination={{
              page,
              pageSize,
              total: roomsTotal,
              onPageChange: setPage,
              onPageSizeChange: setPageSize,
              leftSummary: leftRoomSummary,
              rightMeta: rightRoomMeta,
              pageSizeOptions: QFT_ROOM_LIST_PAGE_SIZE_OPTIONS,
            }}
            beforeTable={selectedRoomIds.length > 0 && (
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
          >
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
                              : null;
                      return (
                        <th key={col.key} className={hp.className} style={hp.style}>
                          {sortKey ? (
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
                              onClick={() => openRoomDetail(r, 'info')}
                              className="font-medium text-[#191b2e] hover:text-[#245ce5] hover:underline"
                            >
                              {formatDoorNumberCell(r, businessType)}
                            </button>
                          );
                        case 'roomNumber':
                          return (
                            <button
                              type="button"
                              onClick={() => openRoomDetail(r, 'info')}
                              className="font-medium text-[#245ce5] hover:underline"
                            >
                              {r.roomNumber}
                            </button>
                          );
                        case 'publicImages':
                          return (
                            <button
                              type="button"
                              onClick={() => openRoomDetail(r, 'info')}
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
                                    ? '已锁房定金（无权查看金额），点击添加定金'
                                    : hasEarnest
                                      ? `已锁房定金 ¥${r.earnestAmount}，点击添加定金`
                                      : '点击添加定金'
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (resolveQftRoomDepositColumnTarget(hasEarnest) === 'view_records') {
                                    openRoomDetail(r, 'deposits');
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
                                {formatVacantDaysTableCell(r.leaseState, r.vacantDays)}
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
                        case 'listingPromotion':
                          return <span className="text-[#8b8fa3]">—</span>;
                        case 'gender':
                          return <span className="text-[#8b8fa3]">—</span>;
                        case 'age':
                          return <span className="text-[#8b8fa3]">—</span>;
                        case 'decorationState':
                          return (
                            <span className="text-[#4f5368]">
                              {resolveDecorationStateLabel(r.decorationStateCode)}
                            </span>
                          );
                        case 'broadband':
                          return <span className="text-[#8b8fa3]">—</span>;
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
                          className={`w-[36px] min-w-[36px] px-2.5 ${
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
                          <QftRowActions
                            roomId={r.id}
                            primary={r.leaseState === 'VACANT' ? {
                              kind: 'register',
                              onClick: () => runRoomAction(r, 'register_tenant'),
                            } : {
                              kind: 'view',
                              onClick: () => openRoomDetail(r, 'info'),
                            }}
                            expanded={roomActionMenu?.room.id === r.id}
                            onMore={(e) => {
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
                                        isListRow: true,
                                        ...resolveQftRoomMoreMenuLayout(
                                          r,
                                          {
                                            canEditSalesman: canEditSalesmanForBiz(r.businessType),
                                            canDeleteRoom: canWriteHousing,
                                            canWriteHousing,
                                            canManageWorkOrders,
                                            isListRow: true,
                                          },
                                          { right: rect.right, bottom: rect.bottom },
                                          {
                                            width: window.innerWidth,
                                            height: window.innerHeight,
                                          },
                                        ),
                                      },
                                );
                              }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
          </QftListTable>
        )}
        </QftListPage>

        {/* 房间操作菜单 */}
        {roomActionMenu && (() => {
          const mr = roomActionMenu.room;
          const menuOptions = {
            canEditSalesman: canEditSalesmanForBiz(mr.businessType),
            canDeleteRoom: canWriteHousing,
            canWriteHousing,
            canManageWorkOrders,
            isListRow: roomActionMenu.isListRow,
          };
          const menuWidth = getQftRoomMoreMenuWidth(mr, menuOptions);
          const groups = buildQftRoomMoreGroups(mr, menuOptions);
          return (
            <QftRowActionMenu
              style={{
                left: roomActionMenu.x,
                top: roomActionMenu.y,
                width: menuWidth,
                maxWidth: 'calc(100vw - 24px)',
                maxHeight: 'calc(100vh - 24px)',
              }}
              bodyClassName={
                menuWidth === QFT_ROOM_MORE_VACANT_MENU_WIDTH
                  ? 'max-h-[70vh] space-y-1 overflow-y-auto'
                  : 'max-h-[70vh] columns-2 gap-x-3 overflow-y-auto [column-fill:balance]'
              }
              title={
                <>
                <span className="truncate font-semibold text-[#191b2e]">
                  {mr.doorNumber} · {mr.roomNumber}
                </span>
                <span className="text-[10.5px] text-[#8b8fa3]">
                  {ROOM_LEASE_BADGES[mr.leaseState]?.label}
                </span>
                </>
              }
            >
              {/* 交割单审批设置尚未接入，按未开启处理；空置房点击创建交割单时显示规格原文。 */}
              <QftRoomMoreMenuGroups
                room={mr}
                groups={groups}
                deliveryApprovalEnabled={false}
                onAction={(action) => runRoomAction(mr, action)}
                onNotice={(message) => {
                  setRoomActionMenu(null);
                  setStatusNotice(null);
                  setActionError(message);
                }}
                onToggleFlag={(field) => {
                  setRoomActionMenu((prev) => {
                    if (!prev || prev.room.id !== mr.id) return prev;
                    const nextRoom = { ...prev.room };
                    nextRoom[field] = !prev.room[field];
                    return { ...prev, room: nextRoom };
                  });
                  void toggleFlag(mr, field);
                }}
              />
            </QftRowActionMenu>
          );
        })()}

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
                <span>查看跟进</span>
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
                <span>查看备忘</span>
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

        {/* QFT 15-TAB LANDLORD DETAIL CENTERED MODAL */}
        {selectedLandlordDetail && (
          <LandlordDetailModal
            housingId={selectedLandlordDetail.housingId}
            initialTab={selectedLandlordDetail.initialTab}
            canWrite={hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE)}
            canTrash={hasPermission(AUTH_CODES.LEASE_HOUSING_WRITE)}
            onClose={() => setSelectedLandlordDetail(null)}
            onOpenRoom={(roomId) => {
              setSelectedLandlordDetail(null);
              openRoomDetailById(roomId, { initialTab: 'info' });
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

        {/* Column Config Modal（batch-A「最多冻结5个」+ 列高 小/中/大） */}
        {columnSettings && (
          <QftColumnSettingsModal
            {...columnSettings.layout}
            businessType={(businessType as 'WHOLE' | 'JOINT' | 'CENTRALIZED') || 'JOINT'}
            identityKey={personalViewIdentityKey}
            onCancel={cancelColumnSettings}
            onSave={saveColumnsPreference}
          />
        )}

        {/* M4 Full RegisterLandlordModal (create / edit / perfect + centralized 3-step) */}
        <RegisterLandlordModal
          open={landlordModalState.open}
          mode={landlordModalState.mode}
          defaultBusinessType={landlordModalState.defaultBusinessType}
          housingId={landlordModalState.housingId}
          continueCentralizedProject={landlordModalState.continueCentralizedProject}
          onClose={() => setLandlordModalState((prev) => ({ ...prev, open: false, continueCentralizedProject: false }))}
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
                  {(vacantRoomsForPicker || [])
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.communityName || ''} {r.doorNumber || ''} · {r.roomNumber}（¥{r.pricingAmount}/月）
                      </option>
                    ))}
                </MwSelect>
                {(vacantRoomsForPicker?.length ?? 0) >= QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE && (
                  <p className="mt-1 text-[11px] text-[#a43e42]">
                    仅列出前 {QFT_ROOM_LIST_SNAPSHOT_PAGE_SIZE} 间空置房；更多房源请用综合查询缩小范围，或在房态列表中点「登记」。
                  </p>
                )}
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

        {/* 6.4 房间侧添加跟进 / 添加备忘 / 添加定金 / 快速记账 */}
        {quickAccountingRoom && (
          <QftQuickAccountingDialog
            open
            roomId={quickAccountingRoom.id}
            houseCode={quickAccountingRoom.houseCode}
            roomLabel={`${quickAccountingRoom.communityName || ''} ${quickAccountingRoom.doorNumber || ''} ${quickAccountingRoom.roomNumber}`.trim()}
            propertyAddress={quickAccountingRoom.propertyAddress || quickAccountingRoom.communityName || ''}
            defaultStoreId={quickAccountingRoom.storeId}
            defaultBusinessType={quickAccountingRoom.businessType}
            defaultCounterpartyName={quickAccountingRoom.activeTenantNameMasked}
            defaultPhone={quickAccountingRoom.activeTenantPhoneMasked}
            onClose={() => setQuickAccountingRoom(null)}
            onSuccess={handleRoomFormSuccess}
          />
        )}
        {addDepositRoom && (
          <QftAddDepositDialog
            open
            roomId={addDepositRoom.id}
            roomLabel={`${addDepositRoom.communityName || ''} ${addDepositRoom.doorNumber || ''} ${addDepositRoom.roomNumber}`.trim()}
            propertyAddress={addDepositRoom.propertyAddress || addDepositRoom.communityName || ''}
            defaultSalesmanMemberId={addDepositRoom.salesmanMemberId}
            onClose={() => setAddDepositRoom(null)}
            onSuccess={handleRoomFormSuccess}
          />
        )}
        {canWriteHousing && addFollowRoom && (
          <QftAddFollowUpDialog
            open
            roomId={addFollowRoom.id}
            roomLabel={`${addFollowRoom.communityName || ''} ${addFollowRoom.doorNumber || ''} ${addFollowRoom.roomNumber}`.trim()}
            followerName={profile?.displayName || '—'}
            onClose={() => setAddFollowRoom(null)}
            onSuccess={handleRoomFormSuccess}
          />
        )}
        {canWriteHousing && addMemoRoom && (
          <QftAddMemoDialog
            open
            roomId={addMemoRoom.id}
            roomLabel={`${addMemoRoom.communityName || ''} ${addMemoRoom.doorNumber || ''} ${addMemoRoom.roomNumber}`.trim()}
            registrarName={profile?.displayName || '—'}
            onClose={() => setAddMemoRoom(null)}
            onSuccess={handleRoomFormSuccess}
          />
        )}

        {/* 房间添加欠费 */}
        {billModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => void handleAddRoomArrears(e)} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                添加欠费 — {billModalRoom.houseCode} · {billModalRoom.roomNumber}
              </h3>
              {renderModalError()}
              <div>
                <label htmlFor="room-arrears-counterparty" className="text-[12px] font-medium text-[#526077]">收费对象</label>
                <input
                  id="room-arrears-counterparty"
                  readOnly={billUsesCurrentTenant}
                  required={!billUsesCurrentTenant}
                  placeholder={billUsesCurrentTenant ? '按当前租客合同入账' : '请输入收费对象姓名'}
                  value={billUsesCurrentTenant ? (billModalRoom.activeTenantNameMasked ?? '') : billForm.counterpartyName}
                  onChange={billUsesCurrentTenant ? undefined : (e) => setBillForm({ ...billForm, counterpartyName: e.target.value })}
                  className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px] read-only:bg-[#f6f8fb]"
                />
              </div>
              <div>
                <label htmlFor="room-arrears-trade-date" className="text-[12px] font-medium text-[#526077]">发生日</label>
                <input
                  id="room-arrears-trade-date"
                  type="date"
                  required
                  value={billForm.tradeDate}
                  onChange={(e) => setBillForm({ ...billForm, tradeDate: e.target.value })}
                  className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]"
                />
              </div>
              <div>
                <label htmlFor="room-arrears-fee-subject" className="text-[12px] font-medium text-[#526077]">应收科目</label>
                <select
                  id="room-arrears-fee-subject"
                  required
                  disabled={roomArrearsSubjects.length === 0}
                  value={selectedRoomArrearsSubject?.id ?? ''}
                  onChange={(e) => setBillForm({ ...billForm, feeSubjectId: e.target.value })}
                  className="mt-1 h-[38px] w-full rounded-[8px] border border-[#dce4ec] bg-white px-2.5 text-[13px]"
                >
                  <option value="" disabled>
                    {feeSubjectsLoading ? '科目加载中'
                      : feeSubjectsFailed ? '科目加载失败'
                      : roomArrearsSubjects.length === 0 ? '暂无可用应收科目'
                      : '请选择应收科目'}
                  </option>
                  {roomArrearsSubjects.map((subject) => (
                    <option key={subject.id} value={subject.id}>{subject.subjectName}</option>
                  ))}
                </select>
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
                <button type="submit" disabled={!selectedRoomArrearsSubject} className="mw-btn-primary px-4 py-2 text-[13px] font-medium disabled:opacity-50">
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
                  {checkoutConfirmation ? '步骤 2/2：确认退款银行账户' : '步骤 1/2：退房清算试算'} — {checkoutRoom.houseCode} · {checkoutRoom.roomNumber}
                </h3>
              </div>
              {renderModalError()}
              {!checkoutConfirmation ? (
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
                        <span className="font-mono text-[#245ce5]">{checkoutTotalLabel}</span>
                      </div>
                    </div>
                  )}
                  {canPreviewCheckout && checkoutPreviewQuery.isError && (
                    <p role="alert" className="text-[12px] text-[#a43e42]">试算失败，请重新打开退房弹窗。</p>
                  )}
                  {checkoutAdjustmentsValid && (checkoutInputsPending || checkoutPreviewQuery.isFetching) && (
                    <p role="status" className="text-[12px] text-[#647189]">正在试算退房金额…</p>
                  )}
                  {checkoutPreview?.canConfirmCheckout === false && (
                    <p role="alert" className="text-[12px] text-[#a43e42]">无金额权限不可确认退房</p>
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
                          aria-label="费用名称"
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
                    {checkoutAdjustments.some((row) => !row.label.trim()) && (
                      <p className="text-[#647189]">费用名称为空的加减项不计入结算，也不会提交。</p>
                    )}
                    {!checkoutAdjustmentsValid && (
                      <p role="alert" className="text-[#a43e42]">费用名称最多 120 字，金额须为非负数字且最多两位小数。</p>
                    )}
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
                      disabled={!reviewableCheckoutPreview}
                      onClick={reviewRoomCheckout}
                      className="mw-btn-primary px-4 py-2 text-[13px] font-medium"
                    >
                      下一步：核对退款账户
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex justify-between rounded-[10px] bg-[#f8fbff] p-3 text-[13px] font-semibold">
                    <span>最终净退/应收 (含调整项)</span>
                    <span className="font-mono text-[#245ce5]">{checkoutTotalLabel}</span>
                  </div>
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
                    <button type="button" disabled={checkoutSubmitting} onClick={() => setCheckoutConfirmation(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">
                      上一步
                    </button>
                    <button
                      type="button"
                      disabled={!checkoutContract || checkoutSubmitting}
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
                  disabled={!deliverySource}
                  onClick={() =>
                    setDeliveryDraft([
                      ...deliveryDraft,
                      { itemCode: `ITEM_${deliveryDraft.length + 1}`, itemName: '新增交割物品', quantity: 1, unitValue: null, condition: 'GOOD', isVerified: true },
                    ])
                  }
                  className="mw-btn-secondary px-2.5 py-1 text-[12px]"
                >
                  + 添加配置项
                </button>
              </div>
              {renderModalError()}
              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {!deliverySource && <p role="status">{deliveryQuery.isError ? '交割清单读取失败，请重新打开' : '正在读取交割清单…'}</p>}
                {deliverySource && deliveryDraft.length === 0 && (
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
                      value={item.unitValue ?? ''}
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
                <button type="submit" disabled={!deliverySource} className="mw-btn-secondary px-3.5 py-2 text-[13px] font-medium">仅保存交割单</button>
                <button
                  type="button"
                  disabled={!deliverySource || deliveryDraft.length === 0}
                  onClick={(e) => void handleSaveDeliveryAssets(e, true)}
                  className="mw-btn-primary px-4 py-2 text-[13px] font-medium"
                >
                  保存并提交交割单审批
                </button>
              </div>
            </form>
          </div>
        )}

        {workOrderForm?.kind === 'REPAIR' && (
          <VacantRepairDialog
            roomId={workOrderForm.room.id}
            storeId={workOrderForm.room.storeId}
            roomLabel={`${workOrderForm.room.communityName} ${workOrderForm.room.doorNumber} · ${workOrderForm.room.roomNumber}`}
            onClose={() => setWorkOrderForm(null)}
            onCreated={(orderNo) => {
              setStatusNotice(`已登记空置维修工单 ${orderNo}，可前往“维修保洁”模块跟踪派单完工与财务入账`);
              void refreshRooms();
            }}
          />
        )}
        {workOrderForm?.kind === 'CLEANING' && (
          <CleaningRegisterDialog
            roomId={workOrderForm.room.id}
            storeId={workOrderForm.room.storeId}
            roomLabel={`${workOrderForm.room.communityName} ${workOrderForm.room.doorNumber} · ${workOrderForm.room.roomNumber}`}
            onClose={() => setWorkOrderForm(null)}
            onCreated={(orderNo) => {
              setStatusNotice(`已登记保洁工单 ${orderNo}，可前往“维修保洁”模块跟踪派单完工与财务入账`);
              void refreshRooms();
            }}
          />
        )}

        {/* Room Exchange Modal — 按第一轮「租客换房」已采字段校准，共用合同弹窗 */}
        {exchangeModalRoom && exchangeContract && (
          <ContractExchangeModal
            contract={{ ...exchangeContract, roomId: exchangeModalRoom.id }}
            submitDisabled={!contractPriceReady}
            companyId={profile?.companyId ?? null}
            vacantRooms={vacantRoomsForPicker}
            showLegacyOriginalTerms
            onClose={() => setExchangeModalRoom(null)}
            onCompleted={(notice) => {
              setExchangeModalRoom(null);
              setStatusNotice(notice);
              void refreshRooms();
            }}
          />
        )}
        {exchangeModalRoom && !exchangeContract && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <div className="w-full max-w-sm rounded-[20px] bg-white p-6 text-center text-[13px] text-[#526077] shadow-2xl">
              正在加载当前合同信息…
            </div>
          </div>
        )}

        {pendingCollectionFlow && (
          <PendingCollectionModal
            flowName={pendingCollectionFlow.flowName}
            onClose={() => setPendingCollectionFlow(null)}
          />
        )}

        {/* Sublease Modal */}
        {subleaseModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => e.preventDefault()} className="w-full max-w-md space-y-3.5 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                转租办理 — {subleaseModalRoom.houseCode} · {subleaseModalRoom.roomNumber}
              </h3>
              <p data-testid="pending-collection-note" className="rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-2.5 py-1.5 text-[12px] text-[#9a5b10]">
                全房通「转租」办理表单待采集；以下为现有内部实现字段，未与全房通核对。
              </p>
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
                <PendingCollectionConfirmButton
                  flow="转租"
                  onBlocked={closePendingSublease}
                  className="mw-btn-primary px-4 py-2 text-[13px] font-medium"
                >
                  提交转租处理（待采集，暂不提交）
                </PendingCollectionConfirmButton>
              </div>
            </form>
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
              {renewModalRoom.activeContractId && (matchedContractFetching || !renewForm) && (
                <p className="text-[12px] text-[#647189]">正在加载当前合同信息…</p>
              )}
              {renewForm && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">新到期日</label>
                      <input type="date" required value={renewForm.newContractEnd} onChange={(e) => setRenewEdits({ ...renewForm, newContractEnd: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
                    </div>
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">付款周期</label>
                      <MwSelect
                        size="md"
                        value={renewForm.paymentMethodCode}
                        onChange={(e) => setRenewEdits({ ...renewForm, paymentMethodCode: e.target.value })}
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
                      <label className="text-[12px] font-medium text-[#526077]">
                        {renewForm.priceUnit === 'PER_MONTH' ? '新月租金' : `新租金（${PRICE_UNIT_LABELS[renewForm.priceUnit]}）`}
                      </label>
                      <input required value={renewForm.newRentPrice} onChange={(e) => setRenewEdits({ ...renewForm, newRentPrice: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                    </div>
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">新押金</label>
                      <input required value={renewForm.newDepositMoney} onChange={(e) => setRenewEdits({ ...renewForm, newDepositMoney: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                    </div>
                    <div>
                      <label className="text-[12px] font-medium text-[#526077]">免租(天)</label>
                      <input type="number" min={0} value={renewForm.freeRentDays} onChange={(e) => setRenewEdits({ ...renewForm, freeRentDays: Number(e.target.value) })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2 font-mono text-[12px]" />
                    </div>
                  </div>
                </>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRenewModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button
                  type="submit"
                  disabled={!renewForm || !contractPriceReady}
                  className="mw-btn-primary px-4 py-2 text-[13px] font-medium"
                >
                  确认续约生成账单
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Drawer Extend Modal */}
        {extendModalRoom && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
            <form onSubmit={(e) => e.preventDefault()} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
              <h3 className="text-[16px] font-semibold text-[#191b2e]">
                合同延期 — {extendModalRoom.houseCode} · {extendModalRoom.roomNumber}
              </h3>
              <p data-testid="pending-collection-note" className="rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-2.5 py-1.5 text-[12px] text-[#9a5b10]">
                全房通「延期」办理表单待采集；以下为现有内部实现字段，未与全房通核对。
              </p>
              {renderModalError()}
              {extendModalRoom.activeContractId && (matchedContractFetching || !matchedContract) && (
                <p className="text-[12px] text-[#647189]">正在加载当前合同信息…</p>
              )}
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
                <PendingCollectionConfirmButton
                  flow="延期"
                  onBlocked={closePendingExtend}
                  className="mw-btn-primary px-4 py-2 text-[13px] font-medium"
                >
                  确认延期（待采集，暂不提交）
                </PendingCollectionConfirmButton>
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
                    onChange={(e) => {
                      const nextType = e.target.value as 'CASH' | 'FIRST_MONTH';
                      setCouponForm({ ...couponForm, couponType: nextType });
                      if (nextType === 'CASH' && couponModalRoom && couponBillOptions.length === 0 && !couponBillsLoading) {
                        void loadCouponTargetBills(couponModalRoom);
                      }
                    }}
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
              {couponForm.couponType === 'CASH' && (
                <div>
                  <label className="text-[12px] font-medium text-[#526077]">抵扣账单</label>
                  {couponBillsLoading ? (
                    <p className="mt-1 rounded-[8px] border border-[#dce4ec] bg-[#f8fafc] px-2.5 py-2 text-[12px] text-[#647189]">
                      正在读取可抵扣的待收租金账单…
                    </p>
                  ) : couponBillOptions.length === 0 ? (
                    <p className="mt-1 rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-2.5 py-2 text-[12px] text-[#9a5b10]">
                      当前房间没有可抵扣的待收租金账单
                    </p>
                  ) : (
                    <MwSelect
                      size="md"
                      value={couponBillId}
                      onChange={(e) => setCouponBillId(e.target.value)}
                      className="mt-1 w-full"
                    >
                      {couponBillOptions.length > 1 && <option value="">请选择待收租金账单</option>}
                      {couponBillOptions.map((bill) => (
                        <option key={bill.id} value={bill.id}>{bill.label}</option>
                      ))}
                    </MwSelect>
                  )}
                </div>
              )}
              <div>
                <label className="text-[12px] font-medium text-[#526077]">发放原因</label>
                <input value={couponForm.reason} onChange={(e) => setCouponForm({ ...couponForm, reason: e.target.value })} className="mt-1 h-[36px] w-full rounded-[8px] border border-[#dce4ec] px-2.5 text-[13px]" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCouponModalRoom(null)} className="mw-btn-secondary px-3.5 py-2 text-[13px]">取消</button>
                <button
                  type="submit"
                  disabled={
                    couponForm.couponType === 'CASH' &&
                    (couponBillsLoading || couponBillOptions.length === 0 || !couponBillId)
                  }
                  className="mw-btn-primary px-4 py-2 text-[13px] font-medium disabled:cursor-not-allowed disabled:opacity-60"
                >
                  确认发放抵扣券
                </button>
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
          filters={drawerFilters}
          frozen={filtersFrozen}
          stores={stores ?? []}
          members={orgMembers ?? []}
          onApply={(next, frozen, cleared) => {
            if (cleared) resetAllFilters();
            setFiltersFrozen(frozen);
            setPage(1);
            setOpFilter(next.subState as typeof opFilter);
            setStoreFilter(next.storeId);
            setKeyword(next.keyword);
            setExtFilters(next);
          }}
          onClose={() => setMoreFiltersOpen(false)}
        />

        <PreferenceSettingsModal
          open={prefModalOpen}
          companyId={profile?.companyId}
          identityKey={personalViewIdentityKey}
          onClose={() => setPrefModalOpen(false)}
          onApplied={(cfg) => {
            const appliedIdentityKey = personalViewIdentityKey;
            const appliedSessionEpoch = profileSessionEpoch;
            if (
              !isQftColumnViewIdentityCurrent({
                identityKey: appliedIdentityKey,
                getCurrentIdentityKey: currentIdentityKeyOrInvalid,
                sessionEpoch: appliedSessionEpoch,
                getCurrentSessionEpoch: () => profileSessionEpochRef.current,
              })
            ) {
              return;
            }
            setFrozenColCount(cfg.defaultFrozenCols);
            setRowDensity(cfg.defaultRowDensity);
            setStatusNotice('已保存并应用偏好设置（14 项）');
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

        <QftFrozenRegisterDialog
          open={Boolean(frozenRegisterRoom)}
          freezeReason={null}
          resolving={frozenResolveLoading}
          onCancel={() => setFrozenRegisterRoom(null)}
          onResolve={() => void resolveFrozenRegister()}
        />

        {qrExpiresAt && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4"
            onClick={() => setQrExpiresAt(null)}
          >
            <div
              role="dialog"
              aria-label={QFT_QR_REGISTER_COPY.title}
              onClick={(e) => e.stopPropagation()}
              className="max-h-full w-full max-w-sm space-y-4 overflow-y-auto rounded-[16px] bg-white p-5 text-center shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[#191b2e]">{QFT_QR_REGISTER_COPY.title}</h3>
                <button
                  type="button"
                  aria-label="关闭租客扫码登记"
                  onClick={() => setQrExpiresAt(null)}
                  className="text-[#8b8fa3] hover:text-[#191b2e]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="rounded-[10px] border border-[#dce4ec] bg-[#f8fafc] px-3 py-2 text-[12.5px] font-medium text-[#191b2e]">
                {QFT_QR_REGISTER_COPY.cardTitle}
              </div>
              <figure className="mx-auto flex h-44 w-44 flex-col items-center justify-center gap-1 rounded-[12px] border border-[#dce4ec] bg-[#f8fafc]">
                <QrCode className="h-28 w-28 text-[#245ce5]" aria-label="租客登记二维码" />
                <figcaption className="text-[11.5px] text-[#526077]" data-testid="qft-qr-expiry">
                  <span className="block">{QFT_QR_REGISTER_COPY.expiryLabel}</span>
                  <time dateTime={qrExpiresAt.toISOString()}>{formatDateTimeText(qrExpiresAt)}</time>
                </figcaption>
              </figure>
              <p className="text-[12px] text-[#526077]">{QFT_QR_REGISTER_COPY.tip}</p>
              <button
                type="button"
                aria-expanded={qrDetailsOpen}
                onClick={() => setQrDetailsOpen((open) => !open)}
                className="text-[12px] font-medium text-[#d97706] hover:underline"
              >
                {QFT_QR_REGISTER_COPY.detailLink}
              </button>
              {qrDetailsOpen && (
                <ol className="list-decimal space-y-1 rounded-[8px] bg-[#f8fafc] py-2 pl-7 pr-3 text-left text-[12px] text-[#526077]">
                  {QFT_QR_REGISTER_COPY.detailLines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ol>
              )}
              {qrNotice && (
                <p role="status" className="rounded-[8px] bg-[#fef7ec] px-3 py-1.5 text-[11.5px] text-[#9a5b10]">
                  {qrNotice}
                </p>
              )}
              <button
                type="button"
                onClick={() => setQrNotice('待采集：保存图片接口尚未采集，本次不发请求')}
                className="mw-btn-primary w-full py-2 text-[12.5px] font-medium"
              >
                {QFT_QR_REGISTER_COPY.saveButton}
              </button>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}

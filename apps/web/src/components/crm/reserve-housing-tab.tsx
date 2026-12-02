'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type { WorkContextDto } from '@mengine/contracts';
import {
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Download,
  Edit3,
  FileClock,
  HelpCircle,
  ListChecks,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Trophy,
  UserCheck,
} from 'lucide-react';
import { MwConfirmDialog } from '@/components/mw-confirm-dialog';
import { MwSelect } from '@/components/mw-select';
import { QftDetailModal } from '@/components/qft-detail-modal';
import { QftPagination } from '@/components/qft-pagination';
import { ApiClientError, apiDownloadFile, apiRequest, generateIdempotencyKey } from '@/lib/api';
import { useWorkStores } from '@/lib/work-stores';
import {
  AUDIT_GATE_LABELS,
  BUSINESS_TYPE_LABELS,
  RESERVE_PLATE_BADGES,
} from '@/lib/labels';
import type { FollowUpLogEntry, ReserveHousingRow } from './crm-types';
import {
  RESERVE_HOUSING_CHART_FORM_PENDING,
  RESERVE_HOUSING_COLUMNS,
  RESERVE_HOUSING_EMPTY_TEXT,
  RESERVE_HOUSING_KEY_MEANING_PENDING,
  RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS,
  RESERVE_HOUSING_LIST_CUSTOMIZE_DEFAULT_KEYS,
  RESERVE_HOUSING_PANEL_TITLES,
  RESERVE_HOUSING_RENOVATION_OPTIONS,
  RESERVE_HOUSING_SOURCE_OPTIONS,
  RESERVE_HOUSING_STATUS_FILTER_OPTIONS,
  formatReserveHousingLayout,
  formatReserveHousingRenovationState,
  formatReserveHousingSourceChannel,
  formatReserveHousingSuitableTypes,
  type ReserveHousingListCustomizeKey,
} from './reserve-housing-columns';
import { formatReserveHousingSalesmanLabel, type CrmMemberOption } from './crm-member-options';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import {
  ReserveHousingFormModal,
  buildReserveHousingFormBody,
  createEmptyReserveHousingForm,
  type ReserveHousingFormState,
} from './reserve-housing-form-modal';
import {
  ReserveHousingListCustomizeModal,
  ReserveHousingOperationLogModal,
  ReserveHousingUserGuideModal,
} from './reserve-housing-tool-modals';
import {
  buildActiveReserveHousingTransferFilters,
  buildBatchSalesmanBody,
  buildReserveHousingConvertBody,
  buildReserveHousingListQuery,
  chunkBatchSalesmanIds,
  validReserveHousingPrice,
  verifyBatchTransferResponse,
} from './reserve-housing-requests';

interface HousingTransferBatch {
  operationId: string;
  ids: string[];
}

interface HousingTransferResult {
  transferredIds: string[];
  skippedIds: string[];
}

interface HousingTransferPlan extends HousingTransferResult {
  assignment: { oldSalesmanMemberId: string; newSalesmanMemberId: string; newFollowerMemberId: string };
  filters?: Record<string, string | boolean>;
  batches: HousingTransferBatch[];
  completedBatches: HousingTransferBatch[];
  unverifiedResult?: HousingTransferResult;
}

const HOUSING_TRANSFER_PATH = '/api/v1/crm/reserve-housings/batch-salesman';

function isTransferVerificationDenied(err: unknown): boolean {
  return err instanceof ApiClientError && [400, 403, 404].includes(err.status);
}

function buildHousingTransferBatchBody(plan: HousingTransferPlan, batch: HousingTransferBatch) {
  return buildBatchSalesmanBody({
    targetType: 'RESERVE_HOUSING',
    ...plan.assignment,
    oldSalesmanMemberId: plan.assignment.oldSalesmanMemberId || undefined,
    newFollowerMemberId: plan.assignment.newFollowerMemberId || undefined,
    ids: batch.ids,
    operationId: batch.operationId,
    filters: plan.filters,
  });
}

function asOptionalString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseHousingTransferPlan(raw: string): HousingTransferPlan | null {
  try {
    const parsed = JSON.parse(raw) as Partial<HousingTransferPlan> | null;
    if (!parsed || !parsed.assignment || !Array.isArray(parsed.batches)) return null;
    const completedBatches = Array.isArray(parsed.completedBatches) ? parsed.completedBatches.filter(
      (batch) => Boolean(batch && typeof batch.operationId === 'string' && Array.isArray(batch.ids)),
    ) : [];
    const completedIds = new Set(completedBatches.flatMap((batch) => batch.ids));
    const readIds = (value: unknown) => Array.isArray(value)
      ? value.filter((id): id is string => typeof id === 'string')
      : [];
    const transferredIds = readIds(parsed.transferredIds);
    const skippedIds = readIds(parsed.skippedIds);
    const unverifiedResult = {
      transferredIds: [...new Set([
        ...readIds(parsed.unverifiedResult?.transferredIds), ...transferredIds.filter((id) => !completedIds.has(id)),
      ])],
      skippedIds: [...new Set([
        ...readIds(parsed.unverifiedResult?.skippedIds), ...skippedIds.filter((id) => !completedIds.has(id)),
      ])],
    };
    return {
      assignment: parsed.assignment,
      ...(parsed.filters && typeof parsed.filters === 'object' ? { filters: parsed.filters } : {}),
      batches: parsed.batches.filter(
        (batch): batch is HousingTransferBatch =>
          Boolean(batch && typeof batch.operationId === 'string' && Array.isArray(batch.ids)),
      ),
      completedBatches,
      transferredIds: transferredIds.filter((id) => completedIds.has(id)),
      skippedIds: skippedIds.filter((id) => completedIds.has(id)),
      ...(unverifiedResult.transferredIds.length || unverifiedResult.skippedIds.length ? { unverifiedResult } : {}),
    };
  } catch {
    return null;
  }
}

function mergeHousingTransferResult(
  previous: HousingTransferResult,
  receipt: { updatedIds: string[]; skippedIds: string[] },
): HousingTransferResult {
  return {
    transferredIds: [...new Set([...previous.transferredIds, ...receipt.updatedIds])],
    skippedIds: [...new Set([...previous.skippedIds, ...receipt.skippedIds])],
  };
}

function remainingUnverifiedResult(
  previous: HousingTransferResult | undefined,
  verified: HousingTransferResult,
): HousingTransferResult | undefined {
  if (!previous) return;
  const verifiedIds = new Set([...verified.transferredIds, ...verified.skippedIds]);
  const unverified = {
    transferredIds: previous.transferredIds.filter((id) => !verifiedIds.has(id)),
    skippedIds: previous.skippedIds.filter((id) => !verifiedIds.has(id)),
  };
  if (unverified.transferredIds.length || unverified.skippedIds.length) return unverified;
}

async function readVisibleTransferCandidates(
  plan: HousingTransferPlan,
  candidateIds: string[],
  isStale: () => boolean,
  matchOriginalFilters = true,
): Promise<Set<string>> {
  const visibleIds = new Set<string>();
  for (const ids of chunkBatchSalesmanIds(candidateIds)) {
    const res = await apiRequest<{ items: Array<{ id: string }> }>(
      '/api/v1/crm/reserve-housings/filter-summary',
      {
        method: 'POST',
        body: {
          ids,
          filters: matchOriginalFilters ? plan.filters : undefined,
          oldSalesmanMemberId: matchOriginalFilters ? plan.assignment.oldSalesmanMemberId || undefined : undefined,
        },
      },
    );
    if (isStale()) break;
    if (!Array.isArray(res.data?.items)) throw new Error('候选核验结果无效');
    for (const { id } of res.data.items) visibleIds.add(id);
  }
  return visibleIds;
}

export interface CrmRankingsData {
  summary: {
    totalReserveHousings: number;
    totalReserveCustomers: number;
    privateCustomers: number;
    publicCustomers: number;
    signedCustomers: number;
  };
  reserveHousingMonthly: Array<{ month: string; count: number }>;
  reserveHousingForCurrentMember: { memberId: string; thisMonthCount: number; totalCount: number };
  rankings: Array<{
    memberId: string;
    displayName: string;
    storeName: string;
    reserveHousingCount: number;
    reserveHousingThisMonthCount: number;
    convertedHousingCount: number;
    reserveCustomerCount: number;
    signedCustomerCount: number;
    formalHousingCount: number;
    leasedRoomCount: number;
    score: number;
  }>;
}

export interface ReserveHousingOperationLogRow {
  id: string;
  actionCode: string;
  entityType: string;
  entityId: string;
  operatorName: string;
  operatedAt: string;
  summary: string | null;
}

/**
 * 编辑回显：旧行没有业务员时保持空，不能用当前登录人补位，
 * 否则只改备注也会把房源无意改派给当前用户。押金 / 底价遮蔽时也不回填真值。
 */
export function buildReserveHousingEditFormState(row: ReserveHousingRow): {
  form: ReserveHousingFormState;
  priceHidden: boolean;
  depositHidden: boolean;
} {
  const priceHidden = row.expectedPrice === REDACTED_MONEY;
  const depositHidden = row.trusteeshipInfo?.deposit === REDACTED_MONEY;
  const rawDetail = row.detailInfo && typeof row.detailInfo === 'object' ? row.detailInfo : null;
  const hasExplicitLayoutComment = Boolean(
    rawDetail && Object.prototype.hasOwnProperty.call(rawDetail, 'layoutComment'),
  );
  const detailInfo = {
    // 若服务端曾明确写入 layoutComment（含主动清空为 null），不得再拿历史 squareness 覆盖；非字符串异常值退回空串以免弹窗崩溃。
    layoutComment: hasExplicitLayoutComment
      ? asOptionalString(rawDetail?.layoutComment)
      : asOptionalString(rawDetail?.squareness),
    lighting: asOptionalString(rawDetail?.lighting),
    noise: asOptionalString(rawDetail?.noise),
    communityFacilities: asOptionalString(rawDetail?.communityFacilities),
    busStation: asOptionalString(rawDetail?.busStation),
    subwayStation: asOptionalString(rawDetail?.subwayStation),
  };
  const rawTrusteeship =
    row.trusteeshipInfo && typeof row.trusteeshipInfo === 'object' ? row.trusteeshipInfo : null;
  const trusteeshipInfo = {
    renovationCost: asOptionalString(rawTrusteeship?.renovationCost),
    furnitureCost: asOptionalString(rawTrusteeship?.furnitureCost),
    marketSituation: asOptionalString(rawTrusteeship?.marketSituation),
    tenantGroup: asOptionalString(rawTrusteeship?.tenantGroup),
    estimatedProfit: asOptionalString(rawTrusteeship?.estimatedProfit),
    trusteeshipYears: asOptionalString(rawTrusteeship?.trusteeshipYears),
    totalRentFreeDays: asOptionalString(rawTrusteeship?.totalRentFreeDays),
    deposit: depositHidden ? '' : asOptionalString(rawTrusteeship?.deposit),
    evaluationPrice: asOptionalString(rawTrusteeship?.evaluationPrice),
  };
  return {
    priceHidden,
    depositHidden,
    form: {
      storeId: row.storeId,
      // 旧数据本来没有来源 / 委托类型时保持空，不要顺手写上一个默认值。
      sourceChannelCode: row.sourceChannelCode ? formatReserveHousingSourceChannel(row.sourceChannelCode) ?? '' : '',
      ownerSurname: row.ownerSurname || '',
      ownerSalutation: row.ownerSalutation || '',
      propertyAddress: row.propertyAddress,
      propertyCommunityId: row.propertyCommunityId ?? undefined,
      buildingNo: row.buildingNo || '',
      floorNo: row.floorNo || '',
      unitNo: row.unitNo || '',
      layoutRooms: row.layoutRooms != null ? String(row.layoutRooms) : '',
      layoutHalls: row.layoutHalls != null ? String(row.layoutHalls) : '',
      layoutBaths: row.layoutBaths != null ? String(row.layoutBaths) : '',
      layoutKitchens: row.layoutKitchens != null ? String(row.layoutKitchens) : '',
      doorNumber: row.doorNumber || '',
      // 旧「精装 / walk_in」折成 batch-E 展示原文，避免编辑下拉掉回「请选择」。
      renovationState: formatReserveHousingRenovationState(row.renovationState) ?? '',
      expectedPrice: priceHidden ? '' : row.expectedPrice || '',
      salesmanMemberId: row.salesmanMemberId || '',
      salesmanMemberIdOriginal: row.salesmanMemberId || '',
      suitableTypes: (row.suitableTypes ?? []) as ReserveHousingFormState['suitableTypes'],
      ownerPhone: '',
      buildingArea: row.buildingArea || '',
      innerArea: row.innerArea || '',
      expectedPayment: row.expectedPayment || '',
      entrustType: row.entrustType || '',
      keyNote: row.keyNote || '',
      detailInfo,
      trusteeshipInfo,
      detailInfoOriginal: { ...detailInfo },
      trusteeshipInfoOriginal: { ...trusteeshipInfo },
      remark: row.remark || '',
    },
  };
}

export interface ReserveHousingPermissionScope {
  dataRange?: string;
  groupId?: string | null;
  storeId?: string | null;
  isSuperManager?: boolean;
  positionId?: string;
  authCodes?: string[];
  fieldMaskingConfig?: Record<string, boolean>;
  visibleRangePolicy?: {
    primaryScopeMode?: 'ALL' | 'SELF_RELATED';
    canSeeCityIds?: string[];
    canSeeStoreIds?: string[];
    canSeeStoreGroupIds?: string[];
  } | null;
}

interface CommunityOption {
  id: string;
  cityId?: string;
  cityName?: string;
  areaName?: string | null;
  communityName: string;
  address?: string;
}

function housingCommunityLabel(community: CommunityOption, duplicate: boolean): string {
  if (!duplicate) return community.communityName;
  const address = [community.cityName, community.areaName, community.address].filter(Boolean).join(' · ');
  return `${community.communityName}（${address || community.id.slice(-8)}）`;
}

function buildPermissionScopeKey(scope: ReserveHousingPermissionScope | null | undefined): string {
  if (!scope) return 'default';
  const sorted = (ids?: string[]) =>
    Array.isArray(ids) ? Array.from(new Set(ids)).sort().join(',') : '';
  const policy = scope.visibleRangePolicy;
  return [
    scope.isSuperManager ? '1' : '0',
    scope.dataRange ?? '',
    scope.storeId ?? '',
    scope.groupId ?? '',
    policy?.primaryScopeMode ?? 'ALL',
    sorted(policy?.canSeeCityIds),
    sorted(policy?.canSeeStoreIds),
    sorted(policy?.canSeeStoreGroupIds),
  ].join(':');
}

export interface ReserveHousingTabProps {
  tabButtons: React.ReactNode;
  canBatchSalesman: boolean;
  onOpenProtectSettings: () => void;
  onOpenRankings: () => void;
  onRefresh: () => Promise<void>;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  errorMessage?: string | null;
  statusNotice?: string | null;
  memberMap: Map<string, string>;
  members: CrmMemberOption[];
  profileCompanyId: string | undefined;
  profileDisplayName: string | undefined;
  profileMemberId: string | undefined;
  profileWorkContext?: WorkContextDto | null;
  profilePermissionScope?: ReserveHousingPermissionScope | null;
  rankings: CrmRankingsData | undefined;
}

export interface ReserveHousingListFilters {
  plateType: string;
  storeId: string;
  businessType: string;
  auditStatus: string;
  groupId: string;
  doorNumber: string;
  renovationState: string;
  sourceChannelCode: string;
  ownerPhone: string;
  areaName: string;
  propertyCommunityId: string;
  propertyAddress: string;
  salesmanMemberId: string;
  layout: string;
  createdFrom: string;
  createdTo: string;
  priceMin: string;
  priceMax: string;
  housingStatus: string;
  onlyMine: boolean;
}

const EMPTY_FILTERS: ReserveHousingListFilters = {
  plateType: '',
  storeId: '',
  businessType: '',
  auditStatus: '',
  groupId: '',
  doorNumber: '',
  renovationState: '',
  sourceChannelCode: '',
  ownerPhone: '',
  areaName: '',
  propertyCommunityId: '',
  propertyAddress: '',
  salesmanMemberId: '',
  layout: '',
  createdFrom: '',
  createdTo: '',
  priceMin: '',
  priceMax: '',
  housingStatus: '',
  onlyMine: false,
};

/** 全房通更多筛选里的户型下拉：1室0厅…5室2厅。 */
const RESERVE_HOUSING_LAYOUT_FILTER_OPTIONS = [
  '1室0厅',
  '1室1厅',
  '2室0厅',
  '2室1厅',
  '2室2厅',
  '3室1厅',
  '3室2厅',
  '4室1厅',
  '4室2厅',
  '5室1厅',
  '5室2厅',
] as const;

export function ReserveHousingTab({
  tabButtons,
  canBatchSalesman,
  onOpenProtectSettings,
  onOpenRankings,
  onRefresh,
  onNotice,
  onError,
  errorMessage,
  statusNotice,
  memberMap,
  members,
  profileCompanyId,
  profileDisplayName,
  profileMemberId,
  profileWorkContext,
  profilePermissionScope,
  rankings,
}: ReserveHousingTabProps) {
  /** 「全部房源 | 我的房源」两个页签；我的房源 = 业务员或跟进人是当前用户。 */
  const [scopeTab, setScopeTab] = useState<'ALL' | 'MINE'>('ALL');
  const [filters, setFilters] = useState<ReserveHousingListFilters>(EMPTY_FILTERS);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const [expandedFiltersOpen, setExpandedFiltersOpen] = useState(false);
  const [toolNotice, setToolNotice] = useState<string | null>(null);
  const [listCustomizeOpen, setListCustomizeOpen] = useState(false);
  const [userGuideOpen, setUserGuideOpen] = useState(false);
  const [visibleCustomizeKeys, setVisibleCustomizeKeys] =
    useState<ReserveHousingListCustomizeKey[]>([...RESERVE_HOUSING_LIST_CUSTOMIZE_DEFAULT_KEYS]);
  const [rankingCollapsed, setRankingCollapsed] = useState(false);

  const [openRowMenu, setOpenRowMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** 房源页签自己的勾选状态；批量修改业务员只认这份 id，不再和客源共用。 */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchSalesmanOpen, setBatchSalesmanOpen] = useState(false);
  const [batchSalesmanSaving, setBatchSalesmanSaving] = useState(false);
  const [verifyingRestore, setVerifyingRestore] = useState(false);
  const [batchSalesmanForm, setBatchSalesmanForm] = useState({
    oldSalesmanMemberId: '',
    newSalesmanMemberId: '',
    newFollowerMemberId: '',
  });
  const workScopeKey = profileWorkContext
    ? `${profileWorkContext.workScopeMode}:${profileWorkContext.currentWorkCityId ?? ''}:${profileWorkContext.currentWorkStoreId ?? ''}`
    : 'default';
  const permissionScopeKey = buildPermissionScopeKey(profilePermissionScope);
  const transferStorageKey = `crm.housing-transfer/${profileCompanyId ?? ''}/${profileMemberId ?? ''}/${workScopeKey}/${permissionScopeKey}`;
  const legacyWorkScopeStorageKey = `crm.housing-transfer/${profileCompanyId ?? ''}/${profileMemberId ?? ''}/${workScopeKey}`;
  const legacyBaseStorageKey = `crm.housing-transfer/${profileCompanyId ?? ''}/${profileMemberId ?? ''}`;
  const transferStorageKeys = useMemo(
    () => [...new Set([transferStorageKey, legacyWorkScopeStorageKey, legacyBaseStorageKey])],
    [transferStorageKey, legacyWorkScopeStorageKey, legacyBaseStorageKey],
  );
  const transferAuthorizationKey = JSON.stringify([
    transferStorageKey, canBatchSalesman, profilePermissionScope?.positionId,
    [...(profilePermissionScope?.authCodes ?? [])].sort(),
    Object.entries(profilePermissionScope?.fieldMaskingConfig ?? {}).sort(),
  ]);
  const housingQueryScope = [
    profileMemberId, workScopeKey, permissionScopeKey,
    profilePermissionScope?.positionId, profilePermissionScope?.authCodes, profilePermissionScope?.fieldMaskingConfig,
  ];
  const [restoreBlocked, setRestoreBlocked] = useState(false);
  const [endableTransfer, setEndableTransfer] = useState<{ key: string; raw: string } | null>(null);
  const [pendingTransfer, setPendingTransfer] = useState<HousingTransferPlan | null>(null);
  const [visibleSkippedIds, setVisibleSkippedIds] = useState<string[]>([]);
  const transferInFlight = React.useRef(false);
  const isMountedRef = useRef(true);
  const scopeEpochRef = useRef(0);
  const activeTransferRunRef = useRef(0);
  const restoreVerifySeqRef = useRef(0);
  useLayoutEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      scopeEpochRef.current += 1;
      restoreVerifySeqRef.current += 1;
    };
  }, []);
  const lastTransferAuthorizationKeyRef = useRef(transferAuthorizationKey);
  useLayoutEffect(() => {
    if (lastTransferAuthorizationKeyRef.current === transferAuthorizationKey) return;
    lastTransferAuthorizationKeyRef.current = transferAuthorizationKey;
    scopeEpochRef.current += 1;
    restoreVerifySeqRef.current += 1;
    transferInFlight.current = false;
    setBatchSalesmanSaving(false);
    setVerifyingRestore(false);
    setRestoreBlocked(false);
    setPendingTransfer(null);
    setEndableTransfer(null);
    setVisibleSkippedIds([]);
    setBatchSalesmanOpen(false);
    setModalError(null);
    setSelectedIds([]);
  }, [transferAuthorizationKey]);
  /** 编辑回显时底价是脱敏占位，用户没改就不该把空值写回库（B1）。 */
  const [expectedPriceUnchanged, setExpectedPriceUnchanged] = useState(false);
  /** 托管押金同理：无权限时不回填真值，也不在整包 trusteeshipInfo 里回写。 */
  const [trusteeshipDepositHidden, setTrusteeshipDepositHidden] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [formState, setFormState] = useState<ReserveHousingFormState>(() => createEmptyReserveHousingForm());
  const [formBusinessType, setFormBusinessType] = useState<'CENTRALIZED' | 'WHOLE' | 'JOINT'>('JOINT');
  const [formPlateType, setFormPlateType] = useState<'PRIVATE' | 'PUBLIC'>('PRIVATE');
  const [editTarget, setEditTarget] = useState<{ id: string; ownerSurname: string } | null>(null);

  const [followTarget, setFollowTarget] = useState<ReserveHousingRow | null>(null);
  const [followNote, setFollowNote] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ReserveHousingRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [operationLogsOpen, setOperationLogsOpen] = useState(false);
  const [operationLogs, setOperationLogs] = useState<ReserveHousingOperationLogRow[]>([]);
  const [operationLogTotal, setOperationLogTotal] = useState(0);
  const operationLogRequestRef = React.useRef(0);

  const [convertTarget, setConvertTarget] = useState<ReserveHousingRow | null>(null);
  const [convertForm, setConvertForm] = useState({
    communityId: '',
    doorNumber: '',
    roomNumber: '整套',
    pricingAmount: '',
    ownerFloorPrice: '',
  });

  const [detailHousing, setDetailHousing] = useState<ReserveHousingRow | null>(null);
  const [detailTab, setDetailTab] = useState<'info' | 'followups'>('info');
  const [inlineFollowText, setInlineFollowText] = useState('');
  const [inlineFollowSaving, setInlineFollowSaving] = useState(false);

  useEffect(() => {
    if (!openRowMenu) return;
    const close = () => setOpenRowMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [openRowMenu]);

  const { data: stores } = useWorkStores();

  const { data: groups } = useQuery({
    queryKey: ['crm-store-groups', profileCompanyId, filters.storeId],
    enabled: Boolean(profileCompanyId),
    queryFn: async () => {
      const p = new URLSearchParams();
      if (filters.storeId) p.set('storeId', filters.storeId);
      const qs = p.toString();
      return (await apiRequest<Array<{ id: string; groupName: string }>>(`/api/v1/org/groups${qs ? `?${qs}` : ''}`)).data;
    },
  });

  const { data: communities } = useQuery({
    queryKey: ['crm-communities', profileCompanyId],
    enabled: Boolean(profileCompanyId),
    queryFn: async () => (await apiRequest<CommunityOption[]>('/api/v1/properties/communities')).data,
  });

  const communityNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of communities ?? []) {
      counts.set(item.communityName, (counts.get(item.communityName) ?? 0) + 1);
    }
    return counts;
  }, [communities]);

  const convertCommunityOptions = useMemo(() => {
    if (!convertTarget) return [];
    const options = (communities ?? []).map((community) => ({
      id: community.id,
      label: housingCommunityLabel(community, (communityNameCounts.get(community.communityName) ?? 0) > 1),
    }));
    const boundId = convertTarget.propertyCommunityId;
    if (boundId && !options.some((option) => option.id === boundId)) {
      options.unshift({ id: boundId, label: convertTarget.propertyAddress });
    }
    const labelCounts = new Map<string, number>();
    for (const { label } of options) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
    return options.map(({ id, label }) => ({ id, label: (labelCounts.get(label) ?? 0) > 1 ? `${label}（${id}）` : label }));
  }, [communities, communityNameCounts, convertTarget]);

  const selectedCommunity = useMemo(
    () => (communities ?? []).find((c) => c.id === filters.propertyCommunityId) ?? null,
    [communities, filters.propertyCommunityId],
  );

  // 区域候选独立于列表分页：从当前权限范围内的全部房源取，不只看当前页 items。
  const { data: areaOptions } = useQuery({
    queryKey: ['reserve-housing-area-options', profileCompanyId],
    enabled: Boolean(profileCompanyId),
    queryFn: async () =>
      (await apiRequest<string[]>('/api/v1/crm/reserve-housings/area-options')).data,
  });

  const filterError = !validReserveHousingPrice(filters.priceMin) || !validReserveHousingPrice(filters.priceMax)
    ? '报价格式有误，请输入不带千位分隔符、最多两位小数的金额。'
    : filters.priceMin.trim() && filters.priceMax.trim() && Number(filters.priceMin) > Number(filters.priceMax)
      ? '报价下限不能高于上限。' : '';
  const query = buildReserveHousingListQuery({
    ...filters,
    onlyMine: scopeTab === 'MINE',
    page,
    pageSize,
  });
  // 导出与列表共用同一套筛选条件，只是不带分页。
  const exportQuery = buildReserveHousingListQuery({ ...filters, onlyMine: scopeTab === 'MINE' });

  const { data: housingPage } = useQuery({
    queryKey: ['reserve-housings', profileCompanyId, query, ...housingQueryScope],
    enabled: Boolean(profileCompanyId) && !filterError,
    queryFn: async () => {
      const res = await apiRequest<ReserveHousingRow[]>(`/api/v1/crm/reserve-housings?${query}`);
      return {
        items: res.data ?? [],
        total: res.meta?.pagination?.total ?? res.data?.length ?? 0,
      };
    },
  });

  // 筛选与分页都已在服务端完成（含权限范围），前端不再对前 100 条二次过滤。
  // 放进 useMemo 保持引用稳定：housingPage.items 未变时下游 useMemo 不重算。
  const filteredHousings = useMemo(() => filterError ? [] : housingPage?.items ?? [], [housingPage?.items, filterError]);
  const totalHousings = filterError ? 0 : housingPage?.total ?? 0;
  const pagedHousings = filteredHousings;

  // 批量改派与页脚分项必须看全量筛选结果，不能用当前页 items 代替。
  const { data: summaryData } = useQuery({
    queryKey: ['reserve-housing-filter-summary', profileCompanyId, exportQuery, ...housingQueryScope],
    enabled: Boolean(profileCompanyId) && !filterError,
    queryFn: async () => {
      const res = await apiRequest<{
        items: Array<{ id: string; salesmanMemberId: string | null; salesmanName?: string | null; plateType: string; matchesVisiblePrice?: boolean; propertyCommunityId?: string | null }>;
        total: number;
        plateTypeCounts: { PRIVATE: number; PUBLIC: number };
        auditStatusCounts?: { PENDING: number; APPROVED: number };
      }>(`/api/v1/crm/reserve-housings/filter-summary?${exportQuery}`);
      return (
        res.data ?? {
          items: [],
          total: 0,
          plateTypeCounts: { PRIVATE: 0, PUBLIC: 0 },
          auditStatusCounts: { PENDING: 0, APPROVED: 0 },
        }
      );
    },
  });
  const filterSummary = filterError ? undefined : summaryData;
  const batchSalesmanCandidates = filterSummary?.items;
  const hasUnlinkedProperty = batchSalesmanCandidates?.some((row) => !row.propertyCommunityId);
  const propertyName = selectedCommunity?.communityName ?? filters.propertyAddress.trim();
  const multipleProperties = (communityNameCounts.get(propertyName) ?? 0) > 1;
  const ambiguousPropertyTransferError = selectedCommunity && hasUnlinkedProperty
    ? multipleProperties
      ? `存在多个同名物业「${propertyName}」，其中有房源未绑定物业，请勾选具体房源后再批量移交。`
      : '存在未绑定物业的房源，请勾选具体房源后再批量移交。'
    : !selectedCommunity && multipleProperties
      ? `存在多个同名物业「${propertyName}」，请选择物业或勾选具体房源后再批量移交。`
      : '';
  const matchingTransferIds = batchSalesmanCandidates
    ?.filter((row) => row.salesmanMemberId === batchSalesmanForm.oldSalesmanMemberId && row.matchesVisiblePrice !== false)
    .map((row) => row.id);

  /**
   * 「原业务员」候选来自当前可见房源的历史归属，不能复用只含在职 / 试用人员的受限名单；
   * 离职或停用人员只要仍挂在房源上，也要能选到并完成移交。
   */
  const oldSalesmanOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const item of batchSalesmanCandidates ?? []) {
      if (!item.salesmanMemberId) continue;
      const name = item.salesmanName || memberMap.get(item.salesmanMemberId) || item.salesmanMemberId;
      if (!byId.has(item.salesmanMemberId)) byId.set(item.salesmanMemberId, name);
    }
    return Array.from(byId, ([id, displayName]) => ({ id, displayName })).sort((a, b) =>
      a.displayName.localeCompare(b.displayName, 'zh-CN'),
    );
  }, [batchSalesmanCandidates, memberMap]);

  /** 右栏「本月录入房源排名」按本月录入套数排序后再取前五，不能直接截综合分总榜。 */
  const topMonthlyRankings = useMemo(() => {
    return [...(rankings?.rankings ?? [])]
      .sort(
        (a, b) =>
          b.reserveHousingThisMonthCount - a.reserveHousingThisMonthCount ||
          b.reserveHousingCount - a.reserveHousingCount ||
          b.score - a.score,
      )
      .slice(0, 5);
  }, [rankings]);

  const recentFollowUps = useMemo(() => {
    const logs: Array<{ id: string; actorName: string; content: string; createdAt: string }> = [];
    for (const rh of filteredHousings) {
      for (const log of rh.followUpLogs ?? []) {
        logs.push({ id: log.id, actorName: log.actorName, content: log.content, createdAt: log.createdAt });
      }
    }
    return logs.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
  }, [filteredHousings]);

  const resetFilters = () => {
    setFilters(EMPTY_FILTERS);
    setPage(1);
  };

  /** 任何会收窄结果的筛选生效时都回到第一页，与门店等主筛选保持一致。 */
  const applyFilterPatch = (patch: Partial<ReserveHousingListFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
    setPage(1);
  };

  const openCreateForm = () => {
    setModalError(null);
    setEditTarget(null);
    setFormMode('create');
    setExpectedPriceUnchanged(false);
    setTrusteeshipDepositHidden(false);
    setFormState(createEmptyReserveHousingForm(filters.storeId || stores?.[0]?.id || '', profileMemberId || ''));
    setFormBusinessType('JOINT');
    setFormPlateType('PRIVATE');
    setFormOpen(true);
  };

  const openEditForm = (row: ReserveHousingRow) => {
    setModalError(null);
    setEditTarget({ id: row.id, ownerSurname: row.ownerSurname ?? '' });
    setFormMode('edit');
    setFormBusinessType(row.businessType);
    setFormPlateType(row.plateType);
    // 接口在底价 / 押金不可见时返回占位符；此时表单显示空并锁定，保存时也不带该键。
    const { form, priceHidden, depositHidden } = buildReserveHousingEditFormState(row);
    // 打开草稿时按同一套请求体规则记录快照，保存时只提交与快照不同的键。
    const originalPayload = buildReserveHousingFormBody(
      { form, businessType: row.businessType, plateType: row.plateType, mode: 'edit' },
      { expectedPriceUnchanged: priceHidden },
    );
    setExpectedPriceUnchanged(priceHidden);
    setTrusteeshipDepositHidden(depositHidden);
    setFormState({ ...form, originalPayload });
    setFormOpen(true);
  };

  const submitForm = async (mode: 'finish' | 'next') => {
    if (saving) return;
    setSaving(true);
    setModalError(null);
    onError('');
    try {
      const body = buildReserveHousingFormBody(
        {
          form: formState,
          businessType: formBusinessType,
          plateType: formPlateType,
          mode: formMode,
        },
        { expectedPriceUnchanged, originalOwnerSurname: editTarget?.ownerSurname },
      );
      if (formMode === 'edit' && editTarget) {
        const { ownerSurname, ownerPhone } = formState;
        await apiRequest(`/api/v1/crm/reserve-housings/${editTarget.id}`, {
          method: 'PATCH',
          body: {
            ...body,
            ownerSurname: ownerSurname === editTarget.ownerSurname ? undefined : ownerSurname || null,
            ownerPhone: ownerPhone || undefined,
          },
        });
        setFormOpen(false);
        onNotice('已保存储备房源修改');
      } else {
        await apiRequest('/api/v1/crm/reserve-housings', { method: 'POST', body });
        if (mode === 'next') {
          setFormState(createEmptyReserveHousingForm(formState.storeId, formState.salesmanMemberId));
          onNotice('已保存，已清空表单，请继续录入下一套');
        } else {
          setFormOpen(false);
          setFormState(createEmptyReserveHousingForm());
          onNotice('已录入储备房源，默认置于私盘保护期');
        }
      }
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleFollowSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!followTarget || !followNote.trim()) return;
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-housings/${followTarget.id}`, {
        method: 'PATCH',
        body: { followUpNow: true, followUpNote: followNote.trim() },
      });
      setFollowTarget(null);
      setFollowNote('');
      onNotice('已记录储备房源跟进流水');
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setModalError(null);
    try {
      await apiRequest(`/api/v1/crm/reserve-housings/${deleteTarget.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      onNotice('已删除储备房源线索并撤回待审批单');
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  const handleSubmitApproval = async (rh: ReserveHousingRow) => {
    onError('');
    try {
      const res = await apiRequest<{ approvalNo: string }>(`/api/v1/crm/reserve-housings/${rh.id}/submit-approval`, {
        method: 'POST',
      });
      onNotice(`已发起储备拿房审批 (${res.data.approvalNo})，请前往“审批中心 → 储备审批”完成审核`);
      await onRefresh();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const handleTogglePlate = async (rh: ReserveHousingRow) => {
    onError('');
    try {
      await apiRequest(`/api/v1/crm/reserve-housings/${rh.id}`, {
        method: 'PATCH',
        body: { plateType: rh.plateType === 'PRIVATE' ? 'PUBLIC' : 'PRIVATE', followUpNow: true },
      });
      onNotice(`已切换盘源为${rh.plateType === 'PRIVATE' ? '公盘共享' : '私盘保护'}`);
      await onRefresh();
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const handleConvert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertTarget) return;
    setModalError(null);
    if (!convertForm.communityId) {
      setModalError('请选择转正后的所属物业');
      return;
    }
    try {
      const body = buildReserveHousingConvertBody(convertForm);
      const res = await apiRequest<{ houseCode: string }>(`/api/v1/crm/reserve-housings/${convertTarget.id}/convert`, {
        method: 'POST',
        body,
      });
      setConvertTarget(null);
      onNotice(`储备房源已成功转为正式房源 (${res.data.houseCode})，已同步扣减配额并上架房态图`);
      await onRefresh();
    } catch (err) {
      setModalError((err as Error).message);
    }
  };

  const handleExport = async () => {
    setToolNotice(null);
    try {
      await apiDownloadFile(`/api/v1/crm/reserve-housings/export?${exportQuery}`, '储备房源.xlsx');
      onNotice('已导出房源，金额与列表同口径遮蔽');
    } catch (err) {
      onError((err as Error).message);
    }
  };

  const openOperationLogs = async (filters?: {
    storeId?: string;
    propertyAddress?: string;
    doorNumber?: string;
    operatedFrom?: string;
    operatedTo?: string;
    action?: string;
  }) => {
    // 先打开弹窗再请求：请求返回时不再 setOpen(true)，关闭后不会被过期回调重新打开。
    setOperationLogsOpen(true);
    setModalError(null);
    const requestId = operationLogRequestRef.current + 1;
    operationLogRequestRef.current = requestId;
    try {
      const params = new URLSearchParams({ pageSize: '50' });
      for (const key of ['storeId', 'propertyAddress', 'doorNumber', 'operatedFrom', 'operatedTo', 'action'] as const) {
        const value = filters?.[key];
        if (value) params.set(key, value);
      }
      const res = await apiRequest<ReserveHousingOperationLogRow[]>(
        `/api/v1/crm/reserve-housings/operation-logs?${params.toString()}`,
      );
      // 过期请求不得覆盖新条件的结果。
      if (operationLogRequestRef.current !== requestId) return;
      setOperationLogs(res.data ?? []);
      setOperationLogTotal(res.meta?.pagination?.total ?? res.data?.length ?? 0);
    } catch (err) {
      if (operationLogRequestRef.current !== requestId) return;
      onError((err as Error).message);
    }
  };

  const initializeDefaultBatchSalesmanForm = () => {
    // 已选 ID 可跨页保留，默认原业务员必须从全部已选记录推断；拿不到全量归属时留空，
    // 不能把「当前页推断值」连同所有已选 ID 一起提交，导致未命中原业务员的记录漏改。
    const selectedRows =
      selectedIds.length > 0
        ? selectedIds
            .map((id) => (batchSalesmanCandidates ?? []).find((row) => row.id === id))
            .filter((row): row is NonNullable<typeof row> => Boolean(row))
        : [];
    const completeSelection = selectedIds.length > 0 && selectedRows.length === selectedIds.length;
    // 只有每一条选中记录都属于同一个非空业务员时才回填默认原业务员。
    // 勾选里混有未分配房源时留空（不限原业务员），否则服务端按旧业务员过滤会漏掉未分配记录。
    const firstSalesman = selectedRows[0]?.salesmanMemberId ?? null;
    const defaultOld =
      completeSelection &&
      firstSalesman !== null &&
      selectedRows.every((row) => row.salesmanMemberId === firstSalesman)
        ? firstSalesman
        : '';
    const defaultNew = members.find((m) => m.id !== defaultOld)?.id || members[0]?.id || '';
    setBatchSalesmanForm({
      oldSalesmanMemberId: defaultOld,
      newSalesmanMemberId: defaultNew,
      newFollowerMemberId: '',
    });
  };

  const verifySavedTransfer = useCallback(async () => {
    if (!profileCompanyId || !profileMemberId || transferInFlight.current) return;
    const reqId = ++restoreVerifySeqRef.current;
    for (const key of transferStorageKeys) {
      const raw = sessionStorage.getItem(key);
      if (!raw) continue;
      const savedPlan = parseHousingTransferPlan(raw);
      if (!savedPlan || (!savedPlan.batches.length && !savedPlan.completedBatches.length && !savedPlan.unverifiedResult)) {
        sessionStorage.removeItem(key);
        continue;
      }

      const [firstBatch, ...laterBatches] = savedPlan.batches;
      setPendingTransfer(null);
      setSelectedIds([]);
      setEndableTransfer(null);
      setVisibleSkippedIds([]);
      setRestoreBlocked(true);
      setVerifyingRestore(true);
      setModalError(null);
      const runEpoch = scopeEpochRef.current;
      const isStale = () =>
        !isMountedRef.current || scopeEpochRef.current !== runEpoch || restoreVerifySeqRef.current !== reqId;
      const readReceipt = async (batch: HousingTransferBatch) => {
        const res = await apiRequest<{ confirmed: boolean; updatedCount?: number; updatedIds?: string[] }>(
          HOUSING_TRANSFER_PATH + '/receipt?includeResult=true',
          { method: 'POST', body: buildHousingTransferBatchBody(savedPlan, batch) },
        );
        if (res.data?.confirmed === false) return null;
        if (res.data?.confirmed !== true) throw new Error('回执核验结果无效');
        const result = verifyBatchTransferResponse(batch.ids, res.data);
        if (!result.ok) throw new Error(result.error);
        return result;
      };

      try {
        // 只有首批可能已发送但未写入本地结果。先核对该批，才能判断计划能否安全结束。
        const firstReceipt = firstBatch ? await readReceipt(firstBatch) : null;
        if (isStale()) return;
        let result: HousingTransferResult = { transferredIds: [], skippedIds: [] };
        if (firstReceipt) result = mergeHousingTransferResult(result, firstReceipt);
        const batches = firstReceipt ? laterBatches : savedPlan.batches;
        const completedBatches = firstReceipt && firstBatch
          ? [...savedPlan.completedBatches, firstBatch]
          : savedPlan.completedBatches;
        const candidateIds = batches.flatMap((batch) => batch.ids);
        let visibleIds = new Set<string>();
        let authorizedSkippedIds = new Set<string>();
        let invalidCandidates = false;
        let verificationFailed = false;
        for (const batch of savedPlan.completedBatches) {
          try {
            const receipt = await readReceipt(batch);
            if (isStale()) return;
            if (!receipt) throw new Error('已完成批次缺少回执');
            result = mergeHousingTransferResult(result, receipt);
          } catch (err) {
            if (isStale()) return;
            if (isTransferVerificationDenied(err)) invalidCandidates = true;
            else verificationFailed = true;
          }
        }
        try {
          visibleIds = await readVisibleTransferCandidates(savedPlan, candidateIds, isStale);
          invalidCandidates ||= candidateIds.some((id) => !visibleIds.has(id));
        } catch (err) {
          if (isTransferVerificationDenied(err)) invalidCandidates = true;
          else verificationFailed = true;
        }
        if (isStale()) return;
        try {
          authorizedSkippedIds = await readVisibleTransferCandidates(savedPlan, result.skippedIds, isStale, false);
        } catch (err) {
          if (isTransferVerificationDenied(err)) invalidCandidates = true;
          else verificationFailed = true;
        }
        if (isStale()) return;
        if (sessionStorage.getItem(key) !== raw ||
          (key !== transferStorageKey && sessionStorage.getItem(transferStorageKey) !== null)) {
          throw new Error('待确认计划已变化');
        }

        const unverifiedResult = remainingUnverifiedResult({
          transferredIds: [...new Set([...savedPlan.transferredIds, ...(savedPlan.unverifiedResult?.transferredIds ?? [])])],
          skippedIds: [...new Set([...savedPlan.skippedIds, ...(savedPlan.unverifiedResult?.skippedIds ?? [])])],
        }, result);
        const restoredPlan = { ...savedPlan, ...result, batches, completedBatches, unverifiedResult };
        const selectedCandidates = candidateIds.filter((id) => visibleIds.has(id));
        const visibleSkipped = result.skippedIds.filter((id) => authorizedSkippedIds.has(id));
        if (invalidCandidates || verificationFailed) {
          if (invalidCandidates) setEndableTransfer({ key, raw });
          setModalError(invalidCandidates
            ? '部分候选或回执已无法核验，已保留原批次。原未完成移交计划无法恢复，可结束此计划'
            : '未能核验所有回执或记录的当前可见性。已保留原批次，可重新核验');
          if (completedBatches.length || unverifiedResult) {
            setPendingTransfer(restoredPlan);
          }
        } else {
          const restoredRaw = JSON.stringify(restoredPlan);
          sessionStorage.setItem(transferStorageKey, restoredRaw);
          if (key !== transferStorageKey) sessionStorage.removeItem(key);
          setPendingTransfer(restoredPlan);
          setBatchSalesmanForm(restoredPlan.assignment);
          setSelectedIds(selectedCandidates);
          setRestoreBlocked(batches.length === 0);
          setEndableTransfer({ key: transferStorageKey, raw: restoredRaw });
        }
        setVisibleSkippedIds(visibleSkipped);
      } catch {
        if (!isStale()) {
          setModalError('未能确认待恢复计划的当前权限。已保留原批次，请重新核验后继续');
        }
      } finally {
        if (!isStale()) setVerifyingRestore(false);
      }
      return;
    }
    setVerifyingRestore(false);
    setRestoreBlocked(false);
    setPendingTransfer(null);
    setEndableTransfer(null);
    setVisibleSkippedIds([]);
  }, [profileCompanyId, profileMemberId, transferStorageKey, transferStorageKeys]);

  const openBatchSalesmanModal = () => {
    setModalError(null);
    initializeDefaultBatchSalesmanForm();
    setBatchSalesmanOpen(true);
    void verifySavedTransfer();
  };

  useEffect(() => {
    if (!batchSalesmanOpen || verifyingRestore || (!pendingTransfer && !restoreBlocked)) return;
    const recheck = () => {
      if (document.visibilityState === 'visible') void verifySavedTransfer();
    };
    const timer = window.setInterval(recheck, 15_000);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [batchSalesmanOpen, pendingTransfer, restoreBlocked, verifyingRestore, verifySavedTransfer]);

  const endSavedTransfer = () => {
    if (!endableTransfer || sessionStorage.getItem(endableTransfer.key) !== endableTransfer.raw) {
      void verifySavedTransfer();
      return;
    }
    sessionStorage.removeItem(endableTransfer.key);
    restoreVerifySeqRef.current += 1;
    setEndableTransfer(null);
    setPendingTransfer(null);
    setSelectedIds(visibleSkippedIds);
    setVisibleSkippedIds([]);
    setRestoreBlocked(false);
    setBatchSalesmanOpen(false);
  };

  /**
   * 储备房源的批量修改业务员：提交固定打房源接口、固定 `RESERVE_HOUSING`，
   * 只带房源自己的勾选 id。搬家时这里曾被接成客源接口，B2 就是这条回归的修复。
   */
  const submitBatchSalesmanForHousings = async () => {
    if (transferInFlight.current || verifyingRestore || restoreBlocked) return;
    setModalError(null);
    if (!pendingTransfer && transferStorageKeys.some((key) => sessionStorage.getItem(key) !== null)) {
      void verifySavedTransfer();
      return;
    }
    let ids: string[] | undefined;
    if (!pendingTransfer) {
      if (filterError) return setModalError(filterError);
      if (!selectedIds.length && ambiguousPropertyTransferError) {
        return setModalError(ambiguousPropertyTransferError);
      }
      const { oldSalesmanMemberId, newSalesmanMemberId } = batchSalesmanForm;
      if (!newSalesmanMemberId) return setModalError('请选择目标新业务员');
      if (oldSalesmanMemberId === newSalesmanMemberId) return setModalError('新业务员不可与原业务员相同');
      if (!selectedIds.length && !oldSalesmanMemberId) return setModalError('请至少勾选一条记录或指定原业务员');
      ids = selectedIds.length ? selectedIds : matchingTransferIds;
      if (!ids) return setModalError('当前筛选结果尚未加载完成，请稍后重试');
      if (!ids.length) return setModalError('当前筛选条件下该原业务员没有可转移线索');
    }
    const runEpoch = scopeEpochRef.current;
    const runStorageKey = transferStorageKey;
    const runId = activeTransferRunRef.current + 1;
    activeTransferRunRef.current = runId;
    const isStale = () =>
      !isMountedRef.current || scopeEpochRef.current !== runEpoch || activeTransferRunRef.current !== runId;

    transferInFlight.current = true;
    setBatchSalesmanSaving(true);
    setEndableTransfer(null);
    let plan: HousingTransferPlan | null = pendingTransfer;
    const isFilterMode = !selectedIds.length;
    try {
      // 首次发送前冻结每批的 ID、归属、筛选条件与操作标识，刷新页面或失败重试均沿用同一请求。
      const frozenFilters =
        !pendingTransfer && isFilterMode
          ? buildActiveReserveHousingTransferFilters({ ...filters, onlyMine: scopeTab === 'MINE' })
          : undefined;
      let activePlan: HousingTransferPlan =
        pendingTransfer ?? {
          assignment: batchSalesmanForm,
          ...(frozenFilters ? { filters: frozenFilters } : {}),
          batches: chunkBatchSalesmanIds(ids!).map((chunk) => ({ ids: chunk, operationId: generateIdempotencyKey() })),
          completedBatches: [],
          transferredIds: [],
          skippedIds: [],
        };
      if (!pendingTransfer) setVisibleSkippedIds([]);
      plan = activePlan;
      let storedPlan = sessionStorage.getItem(runStorageKey);
      if (pendingTransfer && (!storedPlan ||
        JSON.stringify(parseHousingTransferPlan(storedPlan)) !== JSON.stringify(pendingTransfer))) {
        setPendingTransfer(null);
        setRestoreBlocked(true);
        setModalError('待确认计划已变化，请重新核验');
        return;
      }
      storedPlan = JSON.stringify(activePlan);
      sessionStorage.setItem(runStorageKey, storedPlan);
      setPendingTransfer(activePlan);
      while (activePlan.batches.length > 0) {
        const batch = activePlan.batches[0]!;
        const res = await apiRequest<{ updatedCount?: number; updatedIds?: string[] }>(
          HOUSING_TRANSFER_PATH,
          {
            method: 'POST',
            body: buildHousingTransferBatchBody(activePlan, batch),
          },
        );
        if (isStale()) return;
        if (sessionStorage.getItem(runStorageKey) !== storedPlan) {
          setPendingTransfer(null);
          setRestoreBlocked(true);
          setModalError('待确认计划已变化，请重新核验');
          return;
        }
        const verified = verifyBatchTransferResponse(batch.ids, res?.data);
        if (!verified.ok) throw new Error(verified.error);
        const result = mergeHousingTransferResult(activePlan, verified);
        activePlan = {
          ...activePlan,
          ...result,
          unverifiedResult: remainingUnverifiedResult(activePlan.unverifiedResult, result),
          batches: activePlan.batches.slice(1),
          completedBatches: [...activePlan.completedBatches, batch],
        };
        plan = activePlan;
        storedPlan = JSON.stringify(activePlan);
        sessionStorage.setItem(runStorageKey, storedPlan);
        setPendingTransfer(activePlan);
      }
      const visible = await readVisibleTransferCandidates(activePlan, activePlan.skippedIds, isStale, false)
        .catch(() => null);
      if (isStale()) return;
      if (sessionStorage.getItem(runStorageKey) !== storedPlan) {
        setPendingTransfer(null);
        setRestoreBlocked(true);
        setModalError('待确认计划已变化，请重新核验');
        return;
      }
      const visibleSkipped = activePlan.skippedIds.filter((id) => visible?.has(id));
      setVisibleSkippedIds([]);
      setSelectedIds(visibleSkipped);
      if (visible) {
        sessionStorage.removeItem(runStorageKey);
        setPendingTransfer(null);
        setBatchSalesmanOpen(false);
      } else {
        setRestoreBlocked(true);
        setModalError('移交结果已确认，暂时无法核验跳过记录的当前可见性。可重新核验');
      }
      const unverifiedCount = (activePlan.unverifiedResult?.transferredIds.length ?? 0) +
        (activePlan.unverifiedResult?.skippedIds.length ?? 0);
      const unverifiedNotice = unverifiedCount ? `，另有 ${unverifiedCount} 条历史结果未核实` : '';
      if (activePlan.skippedIds.length > 0) {
        const selectionNotice = visibleSkipped.length ? '（已保留勾选以便核对）' : '';
        onNotice(
          `批量修改业务员完成：已转移 ${activePlan.transferredIds.length} 条，已确认跳过 ${activePlan.skippedIds.length} 条未移交储备房源${selectionNotice}${unverifiedNotice}`,
        );
      } else {
        onNotice(`批量修改业务员成功：已转移 ${activePlan.transferredIds.length} 条储备房源${unverifiedNotice}`);
      }
    } catch (err) {
      if (isStale()) return;
      if (err instanceof ApiClientError && [401, 403, 404].includes(err.status)) {
        setPendingTransfer(null);
        setSelectedIds([]);
        setVisibleSkippedIds([]);
        setRestoreBlocked(true);
        setModalError('当前权限或候选已变化。已保留原批次，请重新核验');
      } else if (plan) {
        const visible = await readVisibleTransferCandidates(plan, plan.skippedIds, isStale, false)
          .catch(() => new Set<string>());
        if (isStale()) return;
        const visibleSkipped = plan.skippedIds.filter((id) => visible.has(id));
        setPendingTransfer(plan);
        setVisibleSkippedIds(visibleSkipped);
        const remainingIds = plan.batches.flatMap((batch) => batch.ids);
        setSelectedIds(Array.from(new Set([...visibleSkipped, ...remainingIds])));
        const skippedPart =
          plan.skippedIds.length > 0 ? `，已确认跳过 ${plan.skippedIds.length} 条` : '';
        setModalError(
          `${(err as Error).message}；已成功转移 ${plan.transferredIds.length} 条${skippedPart}，剩余 ${remainingIds.length} 条未完成确认`,
        );
      } else {
        setModalError((err as Error).message);
      }
    } finally {
      if (activeTransferRunRef.current === runId && !isStale()) {
        transferInFlight.current = false;
        setBatchSalesmanSaving(false);
      }
    }
    if (isStale()) return;
    try {
      await onRefresh();
    } catch (err) {
      if (!isStale()) {
        onError((err as Error).message);
      }
    }
  };

  const handleSubmitBatchSalesman = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitBatchSalesmanForHousings();
  };

  const uncheckedCompletedIds = new Set(pendingTransfer?.completedBatches.flatMap((batch) => batch.ids));
  if (pendingTransfer) {
    for (const id of [
      ...pendingTransfer.transferredIds, ...pendingTransfer.skippedIds,
      ...(pendingTransfer.unverifiedResult?.transferredIds ?? []), ...(pendingTransfer.unverifiedResult?.skippedIds ?? []),
    ]) uncheckedCompletedIds.delete(id);
  }

  const activeRowForMenu = openRowMenu ? filteredHousings.find((r) => r.id === openRowMenu.id) || null : null;

  /** 转房弹窗里是否处在「底价被遮蔽」状态：此时房东底价不可填，留空由服务端沿用真值。 */
  const convertPriceHidden = convertTarget?.expectedPrice === REDACTED_MONEY;

  const visibleHousingColumns = useMemo(() => {
    const customizable = new Set<string>(RESERVE_HOUSING_LIST_CUSTOMIZE_COLUMNS.map((c) => c.key));
    const columns = RESERVE_HOUSING_COLUMNS.filter((column) => {
      if (column.key === 'actions' || column.key === 'blank') return true;
      if (customizable.has(column.key)) {
        return visibleCustomizeKeys.includes(column.key as ReserveHousingListCustomizeKey);
      }
      return true;
    });
    if (!visibleCustomizeKeys.includes('plateType')) return columns;
    const statusIndex = columns.findIndex((column) => column.key === 'auditStatus');
    const plateColumn = { key: 'plateType', label: '盘源' };
    if (statusIndex < 0) return [...columns, plateColumn];
    return [...columns.slice(0, statusIndex), plateColumn, ...columns.slice(statusIndex)];
  }, [visibleCustomizeKeys]);

  const renderHousingCell = (key: string, rh: ReserveHousingRow): React.ReactNode => {
    const plate = RESERVE_PLATE_BADGES[rh.plateType] || RESERVE_PLATE_BADGES.PRIVATE;
    switch (key) {
      case 'storeName':
        return <td className="font-medium text-[#191b2e]">{rh.storeName}</td>;
      case 'areaName':
        return <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.areaName || '—'}</td>;
      case 'propertyAddress':
        return (
          <td className="max-w-[220px] truncate px-3 py-2 font-medium text-[#191b2e]" title={rh.propertyAddress}>
            {rh.propertyAddress}
          </td>
        );
      case 'businessAreaName':
        return <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.businessAreaName || '—'}</td>;
      case 'doorNumber':
        return <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.doorNumber || '—'}</td>;
      case 'layout':
        return <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{formatReserveHousingLayout(rh) || '—'}</td>;
      case 'buildingArea':
        return <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{rh.buildingArea || '—'}</td>;
      case 'renovationState':
        return (
          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
            {formatReserveHousingRenovationState(rh.renovationState) || '—'}
          </td>
        );
      case 'ownerSurname':
        return <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{rh.ownerSurname || '—'}</td>;
      case 'expectedPrice':
        return (
          <td
            className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e] tabular-nums"
            aria-label={`业主报价（元） ${rh.expectedPrice ?? '—'}`}
          >
            {rh.expectedPrice ? `¥${rh.expectedPrice}` : '—'}
          </td>
        );
      case 'sourceChannelCode':
        return (
          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
            {formatReserveHousingSourceChannel(rh.sourceChannelCode) || '—'}
          </td>
        );
      case 'salesmanMemberId':
        return (
          <td className="whitespace-nowrap px-3 py-2 font-medium text-[#185bb1]">
            {rh.salesmanMemberId ? memberMap.get(rh.salesmanMemberId) || '已指派' : '未分配'}
          </td>
        );
      case 'createdAt':
        return (
          <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">
            {rh.createdAt ? rh.createdAt.slice(0, 10) : '—'}
          </td>
        );
      case 'creatorMemberId':
        return (
          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
            {rh.creatorMemberId ? memberMap.get(rh.creatorMemberId) || '—' : '—'}
          </td>
        );
      case 'keyNote':
        return (
          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]" title={RESERVE_HOUSING_KEY_MEANING_PENDING}>
            {rh.keyNote || '—'}
          </td>
        );
      case 'followerMemberId':
        return (
          <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
            {rh.followerMemberId ? memberMap.get(rh.followerMemberId) || '已指派' : '—'}
          </td>
        );
      case 'auditStatus':
        return (
          <td className="whitespace-nowrap px-3 py-2">
            <span className="inline-flex items-center gap-1">
              {rh.housingStatus && (
                <span className="rounded-full border border-[#dce4ec] bg-[#f8fbff] px-2 py-0.5 text-[11px] text-[#526077]">
                  {rh.housingStatus}
                </span>
              )}
              <span className="rounded-full border border-[#dce4ec] bg-[#f8fbff] px-2 py-0.5 text-[11px] text-[#526077]">
                {AUDIT_GATE_LABELS[rh.auditStatus] || rh.auditStatus}
              </span>
              <span className={plate.className}>{plate.label}</span>
            </span>
          </td>
        );
      case 'plateType':
        return (
          <td className="whitespace-nowrap px-3 py-2">
            <span className={plate.className}>{plate.label}</span>
          </td>
        );
      case 'blank':
        return <td className="px-3 py-2" aria-label="空列头" />;
      case 'actions':
        return (
          <td className="mw-qft-sticky-right">
            <div className="inline-flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDetailTab('info');
                  setInlineFollowText('');
                  setDetailHousing(rh);
                }}
                className="mw-qft-btn-view"
              >
                查看
              </button>
              {rh.auditStatus === 'PENDING' && (
                <button
                  type="button"
                  onClick={() => void handleSubmitApproval(rh)}
                  className="mw-qft-btn-view inline-flex items-center gap-1"
                >
                  <Send className="h-3 w-3" />
                  审批
                </button>
              )}
              {rh.auditStatus === 'APPROVED' && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    // 底价被遮蔽时不要预填任何金额：房东底价留空由服务端回退到真值，
                    // 挂牌月租留空交必填校验，避免把 5000 / 4000 写成正式房源的价格。
                    const priceKnown = rh.expectedPrice != null && rh.expectedPrice !== REDACTED_MONEY;
                    setConvertForm({
                      communityId: rh.propertyCommunityId ?? '',
                      doorNumber: rh.doorNumber || '',
                      roomNumber: rh.businessType === 'JOINT' ? 'A卧' : '整套',
                      pricingAmount: priceKnown ? (rh.expectedPrice as string) : '',
                      ownerFloorPrice: priceKnown ? (rh.expectedPrice as string) : '',
                    });
                    setConvertTarget(rh);
                  }}
                  className="mw-qft-btn-view inline-flex items-center gap-1"
                >
                  <CheckCircle2 className="h-3 w-3" />
                  转正式
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setFollowNote('');
                  setFollowTarget(rh);
                }}
                className="mw-qft-btn-view inline-flex items-center gap-1"
              >
                <MessageSquarePlus className="h-3 w-3" />
                跟进
                {(rh.followUpLogs?.length ?? 0) > 0 && (
                  <span className="rounded-full bg-[#e4eeff] px-1 text-[10px] font-semibold text-[#185bb1]">
                    {rh.followUpLogs?.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setOpenRowMenu({
                    id: rh.id,
                    x: Math.min(rect.right - 148, window.innerWidth - 160),
                    y: Math.min(rect.bottom + 6, window.innerHeight - 200),
                  });
                }}
                className="mw-qft-btn-more"
              >
                更多
                <ChevronDown className="h-3 w-3" />
              </button>
            </div>
          </td>
        );
      default:
        return <td className="px-3 py-2 text-[#4f5368]">—</td>;
    }
  };

  return (
    <>
      {filterError && <p role="alert" className="px-4 py-2 text-sm text-red-700">{filterError}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5eaf2] bg-white px-4">
        {tabButtons}
        <div className="flex flex-wrap items-center gap-2 py-1.5">
          {canBatchSalesman && (
            <button
              type="button"
              disabled={Boolean(filterError)}
              onClick={openBatchSalesmanModal}
              className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
            >
              <UserCheck className="h-3.5 w-3.5 text-[#245ce5]" />
              批量修改业务员
              {selectedIds.length > 0 && ` (${selectedIds.length})`}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              onOpenProtectSettings();
            }}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#245ce5]" />
            偏好设置
          </button>
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              onOpenRankings();
            }}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <Trophy className="h-3.5 w-3.5 text-[#eb9b12]" />
            数据统计
          </button>
          <button
            type="button"
            onClick={() => setListCustomizeOpen(true)}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#245ce5]" />
            列表自定义
          </button>
          <button
            type="button"
            onClick={() => void openOperationLogs()}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <FileClock className="h-3.5 w-3.5 text-[#245ce5]" />
            操作日志
          </button>
          <button
            type="button"
            onClick={() => setUserGuideOpen(true)}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <HelpCircle className="h-3.5 w-3.5 text-[#245ce5]" />
            使用说明
          </button>
          <button
            type="button"
            disabled={Boolean(filterError)}
            onClick={() => void handleExport()}
            className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
          >
            <Download className="h-3.5 w-3.5 text-[#216c54]" />
            导出房源
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="mw-btn-primary inline-flex h-[32px] items-center gap-1.5 px-3 text-[12px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            录入房源
          </button>
        </div>
      </div>

      <div className="space-y-2 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
        <div className="flex items-center gap-2" role="tablist" aria-label="房源范围">
          {([
            { key: 'ALL', label: '全部房源' },
            { key: 'MINE', label: '我的房源' },
          ] as const).map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={scopeTab === t.key}
              onClick={() => {
                setScopeTab(t.key);
                setPage(1);
              }}
              className={`rounded-full border px-3 py-0.5 text-[12px] transition ${
                scopeTab === t.key
                  ? 'border-[#245ce5]/45 bg-[#e4eeff] font-semibold text-[#185bb1]'
                  : 'border-[#dce4ec] bg-white text-[#526077] hover:bg-[#f2f5fb]'
              }`}
            >
              {t.label}
            </button>
          ))}
          <span className="text-[10.5px] text-[#8b8fa3]">我的房源 = 业务员或跟进人是当前用户</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">店面：</span>
            <MwSelect
              aria-label="储备房源店面"
              size="xs"
              value={filters.storeId}
              onChange={(e) => {
                setFilters({ ...filters, storeId: e.target.value, groupId: '' });
                setPage(1);
              }}
              className="min-w-[116px]"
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
            <span className="text-[#647189]">分组：</span>
            <MwSelect
              aria-label="储备房源分组"
              size="xs"
              value={filters.groupId}
              onChange={(e) => {
                setFilters({ ...filters, groupId: e.target.value });
                setPage(1);
              }}
              className="min-w-[104px]"
            >
              <option value="">全部分组</option>
              {(groups || []).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.groupName}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">房源状态：</span>
            <MwSelect
              aria-label="储备房源状态"
              size="xs"
              value={filters.housingStatus}
              onChange={(e) => {
                setFilters({ ...filters, housingStatus: e.target.value });
                setPage(1);
              }}
              className="min-w-[100px]"
            >
              <option value="">全部</option>
              {RESERVE_HOUSING_STATUS_FILTER_OPTIONS.map((label) => (
                <option key={label} value={label}>
                  {label}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">门牌号：</span>
            <input
              aria-label="储备房源门牌号"
              placeholder="请输入"
              value={filters.doorNumber}
              onChange={(e) => {
                setFilters({ ...filters, doorNumber: e.target.value });
                setPage(1);
              }}
              className="h-[28px] w-28 rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] text-[#191b2e] focus:border-[#245ce5] focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setPage(1)}
            className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
          >
            <Search className="h-3 w-3" />
            搜索
          </button>
          <button
            type="button"
            onClick={resetFilters}
            className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
          >
            <RotateCcw className="h-3 w-3" />
            重置
          </button>
          <button
            type="button"
            aria-expanded={expandedFiltersOpen}
            onClick={() => setExpandedFiltersOpen((v) => !v)}
            className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
          >
            <ListChecks className="h-3 w-3" />
            {expandedFiltersOpen ? '收起' : '展开'}
          </button>
        </div>
        {expandedFiltersOpen && (
          <div className="grid grid-cols-2 gap-2 rounded-[8px] border border-dashed border-[#dce4ec] bg-white px-3 py-2 md:grid-cols-4">
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">装修情况：</span>
              <MwSelect
                aria-label="更多筛选装修情况"
                size="xs"
                value={filters.renovationState}
                onChange={(e) => applyFilterPatch({ renovationState: e.target.value })}
                className="w-full"
              >
                <option value="">全部</option>
                {RESERVE_HOUSING_RENOVATION_OPTIONS.map((label) => (
                  <option key={label} value={label}>
                    {label}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">来源渠道：</span>
              <MwSelect
                aria-label="更多筛选来源渠道"
                size="xs"
                value={filters.sourceChannelCode}
                onChange={(e) => applyFilterPatch({ sourceChannelCode: e.target.value })}
                className="w-full"
              >
                <option value="">全部</option>
                {RESERVE_HOUSING_SOURCE_OPTIONS.map((label) => (
                  <option key={label} value={label}>
                    {label}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">盘源：</span>
              <MwSelect
                aria-label="盘源筛选"
                size="xs"
                value={filters.plateType}
                onChange={(e) => applyFilterPatch({ plateType: e.target.value })}
                className="w-full"
              >
                <option value="">全部</option>
                <option value="PRIVATE">私盘</option>
                <option value="PUBLIC">公盘</option>
              </MwSelect>
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">联系电话：</span>
              <input
                aria-label="更多筛选联系电话"
                value={filters.ownerPhone}
                onChange={(e) => applyFilterPatch({ ownerPhone: e.target.value })}
                placeholder="请输入"
                className="h-[28px] w-full rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
              />
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">区域：</span>
              <MwSelect
                aria-label="更多筛选区域"
                size="xs"
                value={filters.areaName}
                onChange={(e) => applyFilterPatch({ areaName: e.target.value })}
                className="w-full"
              >
                <option value="">全部</option>
                {(areaOptions || []).map((label) => (
                  <option key={label} value={label}>
                    {label}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">物业地址：</span>
              <MwSelect
                aria-label="更多筛选物业地址"
                size="xs"
                value={filters.propertyCommunityId}
                onChange={(e) => {
                  const chosen = (communities || []).find((c) => c.id === e.target.value);
                  applyFilterPatch({
                    propertyCommunityId: chosen ? chosen.id : '',
                    propertyAddress: chosen ? chosen.communityName : '',
                  });
                }}
                className="w-full"
              >
                <option value="">全部</option>
                {(communities || []).map((c) => {
                  const isDuplicate = (communityNameCounts.get(c.communityName) ?? 0) > 1;
                  return (
                    <option key={c.id} value={c.id}>
                      {housingCommunityLabel(c, isDuplicate)}
                    </option>
                  );
                })}
              </MwSelect>
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">业务员：</span>
              <MwSelect
                aria-label="更多筛选业务员"
                size="xs"
                value={filters.salesmanMemberId}
                onChange={(e) => applyFilterPatch({ salesmanMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">全部</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {formatReserveHousingSalesmanLabel(m)}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">户型：</span>
              <MwSelect
                aria-label="更多筛选户型"
                size="xs"
                value={filters.layout}
                onChange={(e) => applyFilterPatch({ layout: e.target.value })}
                className="w-full"
              >
                <option value="">全部</option>
                {RESERVE_HOUSING_LAYOUT_FILTER_OPTIONS.map((label) => (
                  <option key={label} value={label}>
                    {label}
                  </option>
                ))}
              </MwSelect>
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">录入时间：</span>
              <input
                type="date"
                aria-label="更多筛选录入时间起"
                value={filters.createdFrom}
                onChange={(e) => applyFilterPatch({ createdFrom: e.target.value })}
                className="h-[28px] w-full rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
              />
              <span>至</span>
              <input
                type="date"
                aria-label="更多筛选录入时间止"
                value={filters.createdTo}
                onChange={(e) => applyFilterPatch({ createdTo: e.target.value })}
                className="h-[28px] w-full rounded-[6px] border border-[#dce4ec] px-2 text-[12px]"
              />
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">报价区间：</span>
              <input
                aria-label="更多筛选报价下限"
                inputMode="decimal"
                value={filters.priceMin}
                onChange={(e) => applyFilterPatch({ priceMin: e.target.value })}
                className="h-[28px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono text-[12px]"
              />
              <span>至</span>
              <input
                aria-label="更多筛选报价上限"
                inputMode="decimal"
                value={filters.priceMax}
                onChange={(e) => applyFilterPatch({ priceMax: e.target.value })}
                className="h-[28px] w-full rounded-[6px] border border-[#dce4ec] px-2 font-mono text-[12px]"
              />
            </label>
            <label className="flex items-center gap-1">
              <span className="whitespace-nowrap text-[#647189]">审批状态：</span>
              <MwSelect
                aria-label="更多筛选审批状态"
                size="xs"
                value={filters.auditStatus}
                onChange={(e) => applyFilterPatch({ auditStatus: e.target.value })}
                className="w-full"
              >
                <option value="">全部</option>
                <option value="PENDING">待审</option>
                <option value="APPROVED">通过</option>
                <option value="REJECTED">驳回</option>
                <option value="NOT_REQUIRED">免审</option>
              </MwSelect>
            </label>
          </div>
        )}
        {toolNotice && (
          <div className="rounded-[8px] border border-[#f3d9a8] bg-[#fef7ec] px-3 py-2 text-[11.5px] text-[#9a5b10]">{toolNotice}</div>
        )}
      </div>

      {errorMessage && (
        <div className="mx-4 mt-2.5 rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-4 py-2 text-[12px] text-[#a43e42]">{errorMessage}</div>
      )}
      {statusNotice && (
        <div className="mx-4 mt-2.5 rounded-[10px] border border-[#bfe5d2] bg-[#edf8f2] px-4 py-2 text-[12px] text-[#216c54]">{statusNotice}</div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="mw-saas-sheet-body overflow-x-auto">
            <table className="mw-qft-table">
              <thead>
                <tr>
                  <th className="w-9 px-3">
                    <input
                      type="checkbox"
                      aria-label="全选当前页储备房源"
                      checked={pagedHousings.length > 0 && pagedHousings.every((rh) => selectedIds.includes(rh.id))}
                      onChange={(e) => setSelectedIds(e.target.checked ? pagedHousings.map((rh) => rh.id) : [])}
                    />
                  </th>
                  {visibleHousingColumns.map((column) => (
                    <th key={column.key} className={column.key === 'actions' ? 'mw-qft-sticky-right' : undefined}>
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pagedHousings.length === 0 ? (
                  <tr>
                    <td
                      colSpan={visibleHousingColumns.length + 1}
                      className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]"
                    >
                      {RESERVE_HOUSING_EMPTY_TEXT}
                    </td>
                  </tr>
                ) : (
                  pagedHousings.map((rh) => (
                    <tr key={rh.id}>
                      <td className="px-3">
                        <input
                          type="checkbox"
                          aria-label={`选择储备房源 ${rh.propertyAddress}`}
                          checked={selectedIds.includes(rh.id)}
                          onChange={(e) =>
                            setSelectedIds(
                              e.target.checked ? [...selectedIds, rh.id] : selectedIds.filter((id) => id !== rh.id),
                            )
                          }
                        />
                      </td>
                      {visibleHousingColumns.map((column) => (
                        <React.Fragment key={column.key}>{renderHousingCell(column.key, rh)}</React.Fragment>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <QftPagination
            page={page}
            pageSize={pageSize}
            total={totalHousings}
            onPageChange={setPage}
            onPageSizeChange={(n) => {
              setPageSize(n);
              setPage(1);
            }}
            leftSummary={
              <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#526077] tabular-nums">
                <span>
                  共 <strong className="text-[#191b2e]">{totalHousings}</strong> 套储备房
                </span>
                <span>私盘 {filterSummary ? filterSummary.plateTypeCounts.PRIVATE : '—'}</span>
                <span>公盘 {filterSummary ? filterSummary.plateTypeCounts.PUBLIC : '—'}</span>
                <span className="text-[#9a5b10]">
                  待审批 {filterSummary ? filterSummary.auditStatusCounts?.PENDING ?? '—' : '—'}
                </span>
                <span className="text-[#216c54]">
                  已过审 {filterSummary ? filterSummary.auditStatusCounts?.APPROVED ?? '—' : '—'}
                </span>
              </div>
            }
          />
        </div>

        <aside
          aria-label="储备房源右侧分析栏"
          className="w-full shrink-0 space-y-2 border-t border-[#e5eaf2] px-4 py-3 text-[12px] lg:w-[300px] lg:border-l lg:border-t-0"
        >
          <section className="rounded-[10px] border border-[#e5eaf2] bg-white p-3">
            <h4 className="text-[12.5px] font-semibold text-[#191b2e]">{RESERVE_HOUSING_PANEL_TITLES.increment}</h4>
            <p className="mt-0.5 text-[10.5px] text-[#8b8fa3]">{RESERVE_HOUSING_CHART_FORM_PENDING}</p>
            <table className="mt-1.5 w-full text-[11.5px] tabular-nums">
              <tbody>
                {(rankings?.reserveHousingMonthly ?? []).map((m) => (
                  <tr key={m.month}>
                    <td className="py-0.5 text-[#647189]">{m.month}</td>
                    <td className="py-0.5 text-right font-mono text-[#191b2e]">{m.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="rounded-[10px] border border-[#e5eaf2] bg-white p-3">
            <h4 className="text-[12.5px] font-semibold text-[#191b2e]">{RESERVE_HOUSING_PANEL_TITLES.currentMember}</h4>
            <div className="mt-1 flex justify-between text-[11.5px] text-[#647189]">
              <span>本月录入</span>
              <span className="font-mono text-[#191b2e]">{rankings?.reserveHousingForCurrentMember.thisMonthCount ?? 0}</span>
            </div>
            <div className="flex justify-between text-[11.5px] text-[#647189]">
              <span>累计录入</span>
              <span className="font-mono text-[#191b2e]">{rankings?.reserveHousingForCurrentMember.totalCount ?? 0}</span>
            </div>
          </section>

          <section className="rounded-[10px] border border-[#e5eaf2] bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[12.5px] font-semibold text-[#191b2e]">{RESERVE_HOUSING_PANEL_TITLES.monthlyRanking}</h4>
              <button
                type="button"
                aria-expanded={!rankingCollapsed}
                onClick={() => setRankingCollapsed((v) => !v)}
                className="text-[11px] text-[#185bb1]"
              >
                {rankingCollapsed ? '展开' : '折叠'}
              </button>
            </div>
            {!rankingCollapsed && (
              <table className="mt-1.5 w-full text-[11.5px] tabular-nums">
                <thead>
                  <tr className="text-[10.5px] text-[#8b8fa3]">
                    <th className="text-left font-normal">员工</th>
                    <th className="text-right font-normal">本月</th>
                    <th className="text-right font-normal">在池</th>
                  </tr>
                </thead>
                <tbody>
                  {(topMonthlyRankings).map((r) => (
                    <tr key={r.memberId}>
                      <td className="max-w-[140px] truncate py-0.5 text-[#4f5368]">{r.displayName}</td>
                      <td className="py-0.5 text-right font-mono text-[#191b2e]">{r.reserveHousingThisMonthCount}</td>
                      <td className="py-0.5 text-right font-mono text-[#191b2e]">{r.reserveHousingCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="rounded-[10px] border border-[#e5eaf2] bg-white p-3">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[12.5px] font-semibold text-[#191b2e]">{RESERVE_HOUSING_PANEL_TITLES.followUps}</h4>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setToolNotice('跟进添加表单待采集，未发起写请求')}
                  className="text-[11px] text-[#185bb1]"
                >
                  添加
                </button>
                <button
                  type="button"
                  onClick={() => setToolNotice('跟进信息更多内容待采集')}
                  className="text-[11px] text-[#185bb1]"
                >
                  更多&gt;&gt;
                </button>
              </div>
            </div>
            {recentFollowUps.length === 0 ? (
              <p className="mt-1 text-[11.5px] text-[#8b8fa3]">暂无跟进记录</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {recentFollowUps.map((log) => (
                  <li key={log.id} className="rounded bg-[#f8fbff] px-2 py-1">
                    <div className="truncate text-[11.5px] text-[#191b2e]" title={log.content}>
                      {log.content}
                    </div>
                    <div className="text-[10px] text-[#8b8fa3]">
                      {log.actorName} · {log.createdAt.slice(0, 16).replace('T', ' ')}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>

      {activeRowForMenu && openRowMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          style={{ left: openRowMenu.x, top: openRowMenu.y }}
          className="mw-popover fixed z-50 w-36 p-1.5 text-[12px]"
        >
          <button
            type="button"
            onClick={() => {
              setOpenRowMenu(null);
              openEditForm(activeRowForMenu);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
          >
            <Edit3 className="h-3.5 w-3.5 text-[#526077]" />
            编辑资料
          </button>
          <button
            type="button"
            onClick={() => {
              setOpenRowMenu(null);
              void handleTogglePlate(activeRowForMenu);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-[#526077]" />
            转{activeRowForMenu.plateType === 'PRIVATE' ? '公盘' : '私盘'}
          </button>
          <Link
            href="/wechat?tab=viewing"
            onClick={() => setOpenRowMenu(null)}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#3b4459] hover:bg-[#f3f6fa]"
          >
            <CalendarClock className="h-3.5 w-3.5 text-[#526077]" />
            约看房
          </Link>
          <div className="my-1 border-t border-[#e8eef5]" />
          <button
            type="button"
            onClick={() => {
              setOpenRowMenu(null);
              setModalError(null);
              setDeleteTarget(activeRowForMenu);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#a43e42] hover:bg-[#fff6f5]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            删除线索
          </button>
        </div>
      )}

      <ReserveHousingListCustomizeModal
        open={listCustomizeOpen}
        selectedKeys={visibleCustomizeKeys}
        onClose={() => setListCustomizeOpen(false)}
        onSave={(next) => {
          setVisibleCustomizeKeys(next);
          setListCustomizeOpen(false);
          setToolNotice('列表自定义已保存，仅对当前用户生效');
        }}
      />

      <ReserveHousingUserGuideModal open={userGuideOpen} onClose={() => setUserGuideOpen(false)} />

      <ReserveHousingFormModal
        open={formOpen}
        mode={formMode}
        form={formState}
        onFormChange={setFormState}
        businessType={formBusinessType}
        onBusinessTypeChange={setFormBusinessType}
        plateType={formPlateType}
        onPlateTypeChange={setFormPlateType}
        stores={stores || []}
        members={members}
        propertyOptions={communities ?? []}
        saving={saving}
        error={modalError}
        onSubmit={(e) => {
          e.preventDefault();
          void submitForm('finish');
        }}
        onSubmitAndNext={() => void submitForm('next')}
        onClose={() => setFormOpen(false)}
        expectedPriceHidden={formMode === 'edit' && expectedPriceUnchanged}
        trusteeshipDepositHidden={formMode === 'edit' && trusteeshipDepositHidden}
      />

      {followTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form onSubmit={(e) => void handleFollowSave(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">储备房源跟进 — {followTarget.propertyAddress}</h3>
            {modalError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
            )}
            <textarea
              required
              rows={3}
              placeholder="填写此次电话/现场洽谈情况、房东底价让步等..."
              value={followNote}
              onChange={(e) => setFollowNote(e.target.value)}
              className="w-full rounded border border-[#dce4ec] p-2.5 text-[12.5px]"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setFollowTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
                取消
              </button>
              <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">
                保存跟进
              </button>
            </div>
          </form>
        </div>
      )}

      {convertTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form onSubmit={(e) => void handleConvert(e)} className="w-full max-w-md space-y-3 rounded-[20px] bg-white p-6 shadow-2xl">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">储备房源转正 — {convertTarget.propertyAddress}</h3>
            {modalError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
            )}
            <MwSelect
              size="md"
              aria-label="转正所属物业"
              required
              value={convertForm.communityId}
              onChange={(e) => setConvertForm({ ...convertForm, communityId: e.target.value })}
              className="w-full"
            >
              <option value="">请选择物业</option>
              {convertCommunityOptions.map(({ id, label }) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </MwSelect>
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                aria-label="转正门牌号"
                placeholder="门牌号"
                value={convertForm.doorNumber}
                onChange={(e) => setConvertForm({ ...convertForm, doorNumber: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 text-[12px]"
              />
              <input
                required
                aria-label="转正房间号"
                placeholder="房间号"
                value={convertForm.roomNumber}
                onChange={(e) => setConvertForm({ ...convertForm, roomNumber: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 text-[12px]"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                aria-label="转正挂牌月租"
                placeholder="挂牌月租"
                value={convertForm.pricingAmount}
                onChange={(e) => setConvertForm({ ...convertForm, pricingAmount: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 font-mono text-[12px]"
              />
              <input
                aria-label="转正收房底价"
                required={!convertPriceHidden}
                placeholder={convertPriceHidden ? '无权查看，留空沿用原底价' : '收房底价'}
                value={convertForm.ownerFloorPrice}
                onChange={(e) => setConvertForm({ ...convertForm, ownerFloorPrice: e.target.value })}
                className="h-[36px] rounded border border-[#dce4ec] px-2.5 font-mono text-[12px]"
              />
            </div>
            {convertPriceHidden && (
              <p className="text-[11px] text-[#9a5b10]" data-testid="convert-price-redacted-hint">
                业主底价无权查看，留空沿用原底价；挂牌月租请按实际定价填写。
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setConvertTarget(null)} className="mw-btn-secondary px-3.5 py-2 text-[12px]">
                取消
              </button>
              <button type="submit" className="mw-btn-primary px-4 py-2 text-[12px]">
                确认转正式房源
              </button>
            </div>
          </form>
        </div>
      )}

      <ReserveHousingOperationLogModal
        open={operationLogsOpen}
        logs={operationLogs}
        total={operationLogTotal}
        stores={stores || []}
        propertyOptions={(communities || []).map((c) => c.communityName)}
        onSearch={(filters) => void openOperationLogs(filters)}
        onClose={() => setOperationLogsOpen(false)}
      />

      {batchSalesmanOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
          <form
            onSubmit={(e) => void handleSubmitBatchSalesman(e)}
            aria-label="批量修改储备房源业务员"
            className="w-full max-w-md space-y-3 rounded-[16px] border border-[#dce4ec] bg-white p-6 text-[12.5px] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#edf1f7] pb-2">
              <h3 className="text-[15.5px] font-semibold text-[#191b2e]">批量修改储备房源业务员</h3>
              <button
                type="button"
                aria-label="关闭批量修改业务员"
                disabled={batchSalesmanSaving}
                onClick={() => {
                  restoreVerifySeqRef.current += 1;
                  setVerifyingRestore(false);
                  setBatchSalesmanOpen(false);
                }}
                className="rounded p-1 text-[#8b8fa3]"
              >
                ×
              </button>
            </div>

            {modalError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">{modalError}</div>
            )}

            {!pendingTransfer && !verifyingRestore && !selectedIds.length && ambiguousPropertyTransferError && (
              <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
                {ambiguousPropertyTransferError}
              </div>
            )}

            <div className="rounded-[10px] border border-[#bfd6ff] bg-[#e4eeff]/50 px-3 py-2 text-[12px] text-[#185bb1] tabular-nums">
              {verifyingRestore ? (
                <div>正在核验待恢复批量移交计划的权限，请稍候...</div>
              ) : pendingTransfer ? (
                <div className="space-y-1">
                  <div>
                    {(pendingTransfer.transferredIds.length > 0 || pendingTransfer.skippedIds.length > 0 ||
                      (!pendingTransfer.unverifiedResult && !uncheckedCompletedIds.size)) && (
                      <>已成功转移 <strong>{pendingTransfer.transferredIds.length}</strong> 条，
                        已确认跳过 <strong>{pendingTransfer.skippedIds.length}</strong> 条。</>
                    )}
                    {pendingTransfer.unverifiedResult && (
                      <>历史结果待核实：转移 {pendingTransfer.unverifiedResult.transferredIds.length} 条，
                        跳过 {pendingTransfer.unverifiedResult.skippedIds.length} 条。</>
                    )}
                    {uncheckedCompletedIds.size > 0 && <>另有 <strong>{uncheckedCompletedIds.size}</strong> 条历史结果待核实。</>}
                    {!restoreBlocked && (
                      <>待确认剩余 <strong>{pendingTransfer.batches.reduce((sum, batch) => sum + batch.ids.length, 0)}</strong> 条。
                        继续提交将确认上次操作的剩余批次。</>
                    )}
                  </div>
                  {visibleSkippedIds.length > 0 && (
                    <div className="rounded bg-white/80 px-2 py-1 text-[11px] text-[#526077]">
                      已确认跳过（未移交）记录：
                      {visibleSkippedIds
                        .slice(0, 5)
                        .map((id) => {
                          const row = filteredHousings.find((item) => item.id === id);
                          if (!row) return id;
                          return row.doorNumber ? row.propertyAddress + '(' + row.doorNumber + ')' : row.propertyAddress;
                        })
                        .join('、')}
                      {visibleSkippedIds.length > 5 ? ' 等 ' + visibleSkippedIds.length + ' 条' : ''}
                    </div>
                  )}
                </div>
              ) : restoreBlocked ? (
                <div>待恢复计划需要核验。</div>
              ) : selectedIds.length ? (
                <>当前已勾选 <strong>{selectedIds.length}</strong> 条储备房源。</>
              ) : (
                <>当前筛选范围内，该原业务员匹配 <strong>{matchingTransferIds?.length ?? '—'}</strong> 条储备房源（含其他页）。
                  {(filters.priceMin || filters.priceMax) && '仅移交可核实报价且写入当下仍符合区间的房源。'}</>
              )}
            </div>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">原业务员（选填，未勾选时按当前列表该业务员房源转移）</span>
              <MwSelect
                aria-label="原业务员"
                disabled={Boolean(pendingTransfer) || verifyingRestore || restoreBlocked || batchSalesmanSaving}
                size="sm"
                value={batchSalesmanForm.oldSalesmanMemberId}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, oldSalesmanMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">不限原业务员（按勾选 ID 转移）</option>
                {oldSalesmanOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </MwSelect>
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">目标新业务员 *</span>
              <MwSelect
                aria-label="目标新业务员"
                disabled={Boolean(pendingTransfer) || verifyingRestore || restoreBlocked || batchSalesmanSaving}
                size="sm"
                value={batchSalesmanForm.newSalesmanMemberId}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, newSalesmanMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">请选择新业务员</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </MwSelect>
            </label>

            <label className="block space-y-1">
              <span className="text-[11.5px] text-[#526077]">目标跟进人（选填，留空跟随新业务员）</span>
              <MwSelect
                aria-label="目标跟进人"
                disabled={Boolean(pendingTransfer) || verifyingRestore || restoreBlocked || batchSalesmanSaving}
                size="sm"
                value={batchSalesmanForm.newFollowerMemberId}
                onChange={(e) => setBatchSalesmanForm({ ...batchSalesmanForm, newFollowerMemberId: e.target.value })}
                className="w-full"
              >
                <option value="">跟随新业务员</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </MwSelect>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              {restoreBlocked && !verifyingRestore && (
                <button type="button" className="mw-btn mw-btn-outline" onClick={openBatchSalesmanModal}>
                  重新核验
                </button>
              )}
              {endableTransfer && !verifyingRestore && !batchSalesmanSaving && (
                <button type="button" className="mw-btn mw-btn-outline" onClick={endSavedTransfer}>
                  结束本次移交
                </button>
              )}
              <button
                type="button"
                disabled={batchSalesmanSaving}
                onClick={() => {
                  restoreVerifySeqRef.current += 1;
                  setVerifyingRestore(false);
                  setBatchSalesmanOpen(false);
                }}
                className="mw-btn mw-btn-outline"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={
                  batchSalesmanSaving ||
                  verifyingRestore ||
                  restoreBlocked ||
                  Boolean(!pendingTransfer && filterError) ||
                  Boolean(!pendingTransfer && !selectedIds.length && ambiguousPropertyTransferError)
                }
                className="mw-btn mw-btn-primary"
              >
                {batchSalesmanSaving ? '转移中...' : verifyingRestore ? '核验权限中...' : '确认批量修改'}
              </button>
            </div>
          </form>
        </div>
      )}

      <MwConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除储备房源确认"
        description={`确认删除储备房源「${deleteTarget?.propertyAddress || ''}」吗？若有未完结储备审批单将同步撤回。`}
        confirmText="确认删除"
        loading={deleting}
        error={modalError}
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <QftDetailModal
        open={Boolean(detailHousing)}
        title={`储备收房线索 · ${detailHousing?.propertyAddress || ''}`}
        subtitle={`${detailHousing?.storeName || ''} · ${detailHousing?.ownerSurname || '业主'}`}
        badges={
          detailHousing
            ? [
                {
                  label: (RESERVE_PLATE_BADGES[detailHousing.plateType] || RESERVE_PLATE_BADGES.PRIVATE).label,
                  className: (RESERVE_PLATE_BADGES[detailHousing.plateType] || RESERVE_PLATE_BADGES.PRIVATE).className,
                },
                {
                  label: AUDIT_GATE_LABELS[detailHousing.auditStatus] || detailHousing.auditStatus,
                  className: 'rounded-full border border-[#dce4ec] bg-[#f8fbff] px-2.5 py-0.5 text-[11px] text-[#526077]',
                },
              ]
            : []
        }
        tabs={[
          { key: 'info', label: '房源线索档案' },
          { key: 'followups', label: '跟进记录', count: detailHousing?.followUpLogs?.length ?? 0 },
        ]}
        activeTab={detailTab}
        onTabChange={(k) => setDetailTab(k as typeof detailTab)}
        rightRail={
          detailHousing && (
            <div className="space-y-3 text-[12px]">
              <div className="space-y-1.5 rounded-lg border border-[#e2e8f0] bg-white p-3 text-[#475569]">
                <div className="font-semibold text-[#191b2e]">收房评估概要</div>
                <div className="flex justify-between">
                  <span>业务类型</span>
                  <span className="text-[#191b2e]">{BUSINESS_TYPE_LABELS[detailHousing.businessType] || detailHousing.businessType}</span>
                </div>
                <div className="flex justify-between">
                  <span>预期拿房价</span>
                  <span className="font-mono font-semibold text-[#191b2e]">
                    {detailHousing.expectedPrice ? `¥${detailHousing.expectedPrice}` : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>适合业态</span>
                  <span className="text-[#191b2e]">
                    {formatReserveHousingSuitableTypes(detailHousing.suitableTypes).join(' / ') || '—'}
                  </span>
                </div>
              </div>
            </div>
          )
        }
        onClose={() => setDetailHousing(null)}
      >
        {detailHousing && detailTab === 'info' && (
          <div className="grid grid-cols-2 gap-3 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-4 text-[12.5px]">
            <div>
              <span className="text-[#647189]">归属门店：</span>
              <strong className="text-[#191b2e]">{detailHousing.storeName}</strong>
            </div>
            <div>
              <span className="text-[#647189]">拟收物业地址：</span>
              <strong className="text-[#191b2e]">{detailHousing.propertyAddress}</strong>
            </div>
            <div>
              <span className="text-[#647189]">区域 / 商圈：</span>
              <span className="text-[#191b2e]">
                {[detailHousing.areaName, detailHousing.businessAreaName].filter(Boolean).join(' / ') || '—'}
              </span>
            </div>
            <div>
              <span className="text-[#647189]">门牌号：</span>
              <span className="text-[#191b2e]">{detailHousing.doorNumber || '—'}</span>
            </div>
            <div>
              <span className="text-[#647189]">户型：</span>
              <span className="text-[#191b2e]">{formatReserveHousingLayout(detailHousing) || '—'}</span>
            </div>
            <div>
              <span className="text-[#647189]">业主姓氏：</span>
              <span className="text-[#191b2e]">{detailHousing.ownerSurname || '—'}</span>
            </div>
            <div>
              <span className="text-[#647189]">联系电话：</span>
              <span className="font-mono text-[#191b2e]">{detailHousing.ownerPhoneMasked || '—'}</span>
            </div>
            <div>
              <span className="text-[#647189]">来源渠道：</span>
              <span className="text-[#191b2e]">
                {detailHousing.sourceChannelCode
                  ? formatReserveHousingSourceChannel(detailHousing.sourceChannelCode)
                    : '—'}
              </span>
            </div>
            <div>
              <span className="text-[#647189]">归属业务员：</span>
              <span className="font-medium text-[#185bb1]">
                {detailHousing.salesmanMemberId ? memberMap.get(detailHousing.salesmanMemberId) || '已指派' : '未分配'}
              </span>
            </div>
            <div>
              <span className="text-[#647189]">最近跟进时间：</span>
              <span className="font-mono text-[#191b2e]">
                {detailHousing.followUpAt ? detailHousing.followUpAt.slice(0, 16).replace('T', ' ') : '—'}
              </span>
            </div>
          </div>
        )}
        {detailHousing && detailTab === 'followups' && (
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!inlineFollowText.trim()) return;
                setInlineFollowSaving(true);
                try {
                  await apiRequest(`/api/v1/crm/reserve-housings/${detailHousing.id}`, {
                    method: 'PATCH',
                    body: { followUpNow: true, followUpNote: inlineFollowText.trim() },
                  });
                  const newEntry: FollowUpLogEntry = {
                    id: String(Date.now()),
                    content: inlineFollowText.trim(),
                    actorName: profileDisplayName || '我',
                    createdAt: new Date().toISOString(),
                  };
                  setDetailHousing((prev) =>
                    prev ? { ...prev, followUpLogs: [newEntry, ...(prev.followUpLogs || [])] } : null,
                  );
                  setInlineFollowText('');
                  onNotice('已追加储备房源跟进记录');
                  await onRefresh();
                } catch (err) {
                  onError((err as Error).message);
                } finally {
                  setInlineFollowSaving(false);
                }
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={inlineFollowText}
                onChange={(e) => setInlineFollowText(e.target.value)}
                placeholder="输入新的收房跟进纪要..."
                className="flex-1 rounded-[8px] border border-[#dce4ec] px-3 py-1.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
              />
              <button type="submit" disabled={inlineFollowSaving} className="mw-btn-primary px-3 py-1.5 text-[12px] font-medium">
                {inlineFollowSaving ? '提交中...' : '新增跟进'}
              </button>
            </form>
            <div className="space-y-2">
              {!detailHousing.followUpLogs || detailHousing.followUpLogs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#dce4ec] p-6 text-center text-[12px] text-[#8b8fa3]">
                  暂无历史跟进记录
                </div>
              ) : (
                detailHousing.followUpLogs.map((log) => (
                  <div key={log.id} className="rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-2.5 text-[12px]">
                    <div className="flex justify-between text-[#647189]">
                      <strong className="text-[#191b2e]">{log.actorName}</strong>
                      <span className="font-mono">{log.createdAt.slice(0, 16).replace('T', ' ')}</span>
                    </div>
                    <div className="mt-1 text-[#334155]">{log.content}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </QftDetailModal>
    </>
  );
}

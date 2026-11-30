'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, RotateCcw, Search } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import { WorkOrderMoreMenu } from './work-order-more-menu';
import { WorkOrderMoreFiltersDrawer } from './work-order-more-filters';
import { WorkOrderSummaryBar } from './work-order-summary-bar';
import { formatExpectedVisitAt } from './work-order-edit-date';

/** 待与全房通核对：已采到的进展示例句，不能当成状态枚举映射。 */
export const WORK_ORDER_PROGRESS_EXAMPLES_PENDING_QFT = ['完成维修/任务', '维修任务已结束', '入户没有电源'] as const;

/** 全房通 9.4 顶部 tab 原文只有维修、保洁；设置从工具栏进入。 */
export const WORK_ORDER_PAGE_TABS = [
  { id: 'REPAIR', label: '维修' },
  { id: 'CLEANING', label: '保洁' },
] as const;

export type WorkOrderPageTabId = (typeof WORK_ORDER_PAGE_TABS)[number]['id'];

export const REPAIR_COLUMN_HEADERS = [
  '维修编号',
  '房源编号',
  '店面',
  '物业地址',
  '登记时间',
  '报修物品',
  '上报事件',
  '维修类型',
  '业务类型',
  '责任归属',
  '登记人',
  '期望时间',
  '客户电话',
  '维修人员',
  '任务领取',
  '进展',
  '完成时间',
  '收租客费',
  '配件花费',
  '是否交差',
  '回访结果',
  '回访时间',
  '审核入账',
  '是否允许直接进门',
  '派单人',
  '派单时间',
  '工单管家',
  '其他操作',
] as const;

/** 维修类型下拉原文（batch-E 9.4）。 */
export const REPAIR_TYPE_OPTIONS = ['全部', '租客报修', '空置维修', '公区维修', '在线报修'] as const;

/** 保洁类型下拉原文（batch-E 9.4）。 */
export const CLEANING_TYPE_OPTIONS = ['全部', '空房保洁', '定时保洁', '收费保洁'] as const;

/** 更多筛选 · 是否交差（维修 4 项、保洁 3 项）。 */
export const WORK_ORDER_HANDBACK_OPTIONS_REPAIR = ['请选择', '未交差', '已交差', '已暂停'] as const;
export const WORK_ORDER_HANDBACK_OPTIONS_CLEANING = ['请选择', '未交差', '已交差'] as const;
export const WORK_ORDER_VISIT_OPTIONS = ['请选择', '未回访', '已回访'] as const;
export const WORK_ORDER_BUSINESS_OPTIONS = ['请选择', '集中', '整租', '合租'] as const;
export const WORK_ORDER_DIRECT_ENTRY_OPTIONS = ['请选择', '否', '是'] as const;
export const WORK_ORDER_CLAIM_OPTIONS = ['请选择', '未领取', '已领取'] as const;

export interface WorkOrderTableRow {
  id: string;
  orderNo: string;
  houseCode?: string | null;
  storeName: string;
  roomLabel: string;
  layoutText?: string | null;
  createdAt: string;
  repairItemLabel?: string | null;
  description: string;
  categoryCode?: string | null;
  businessTypeLabel?: string | null;
  responsibility?: string;
  responsibilityLabel?: string | null;
  registrarLabel?: string | null;
  expectedVisitAt?: string | null;
  timeSlot?: string | null;
  customerFeedback?: string | null;
  customerPhone?: string | null;
  assigneeName?: string | null;
  taskClaimLabel?: string | null;
  progressLabel?: string | null;
  orderStatus: string;
  completedAtLabel?: string | null;
  collectCost: string;
  partsCost: string;
  handbackLabel?: string | null;
  visitResultLabel?: string | null;
  visitRatingAt?: string | null;
  creditPostLabel?: string | null;
  allowDirectEnterLabel?: string | null;
  dispatcherName?: string | null;
  dispatchedAt?: string | null;
  butlerName?: string | null;
}

export interface WorkOrderFilterState {
  statMonth: string;
  storeId: string;
  categoryCode: string;
  doorNumber: string;
  keyword: string;
  butlerMemberId?: string;
}

/** 更多筛选抽屉里已采到的字段。未接后端筛选的字段先保留在本地状态，不编服务端行为。 */
export interface WorkOrderMoreFilterState {
  statMonth: string;
  storeId: string;
  categoryCode: string;
  doorNumber: string;
  handback: string;
  areaName: string;
  communityId: string;
  building: string;
  unit: string;
  visitStatus: string;
  businessType: string;
  assigneeMemberId: string;
  allowDirectEnter: string;
  dispatcherMemberId: string;
  dispatchedAtStart: string;
  dispatchedAtEnd: string;
  butlerMemberId: string;
  taskClaim: string;
  registrarMemberId: string;
  expectedAtStart: string;
  expectedAtEnd: string;
  completedAtStart: string;
  completedAtEnd: string;
  visitAtStart: string;
  visitAtEnd: string;
  houseCode: string;
  orderNo: string;
}

export const INITIAL_WORK_ORDER_MORE_FILTERS: WorkOrderMoreFilterState = {
  statMonth: '',
  storeId: '',
  categoryCode: '',
  doorNumber: '',
  handback: '',
  areaName: '',
  communityId: '',
  building: '',
  unit: '',
  visitStatus: '',
  businessType: '',
  assigneeMemberId: '',
  allowDirectEnter: '',
  dispatcherMemberId: '',
  dispatchedAtStart: '',
  dispatchedAtEnd: '',
  butlerMemberId: '',
  taskClaim: '',
  registrarMemberId: '',
  expectedAtStart: '',
  expectedAtEnd: '',
  completedAtStart: '',
  completedAtEnd: '',
  visitAtStart: '',
  visitAtEnd: '',
  houseCode: '',
  orderNo: '',
};

export interface WorkOrderStoreOption {
  id: string;
  storeName: string;
}

/** 派单弹窗默认保留工单上已登记的执行人；只有用户明确改选时才替换。 */
export function initialDispatchAssigneeId(row: { assigneeMemberId?: string | null }): string {
  return row.assigneeMemberId ?? '';
}

/** 派单弹窗未选人时的文案必须与后端行为一致：没有原执行人时由当前操作者接单。 */
export function dispatchAssigneePlaceholder(row: { assigneeMemberId?: string | null }): string {
  return row.assigneeMemberId ? '保留原执行人' : '由当前操作者接单';
}

export interface WorkOrderCommunityOption {
  id: string;
  communityName: string;
  cityName?: string | null;
  areaName?: string | null;
}

export interface WorkOrderMemberOption {
  id: string;
  displayName: string;
}

/** 把「全选条件冻结到列表」的非空条件转成可展示的标签，空抽屉直接搜索时不丢顶栏条件。 */
export function getFrozenWorkOrderConditions(
  state: WorkOrderMoreFilterState,
  stores: WorkOrderStoreOption[],
  members: WorkOrderMemberOption[],
): Array<{ key: string; label: string; value: string }> {
  const storeName = stores.find((store) => store.id === state.storeId)?.storeName ?? '';
  const memberName = (id: string) => members.find((member) => member.id === id)?.displayName ?? '';
  const conditions: Array<{ key: string; label: string; value: string }> = [];
  const push = (key: string, label: string, value: string | null | undefined) => {
    if (value && value.trim()) conditions.push({ key, label, value });
  };
  push('statMonth', '统计月份', state.statMonth);
  push('storeId', '店面', storeName);
  push('categoryCode', '类型', state.categoryCode === '全部' ? '' : state.categoryCode);
  push('doorNumber', '门牌号', state.doorNumber);
  push('handback', '是否交差', state.handback);
  push('areaName', '区域', state.areaName);
  push('communityId', '物业地址', state.communityId);
  push('building', '座幢', state.building);
  push('unit', '单元', state.unit);
  push('visitStatus', '是否回访', state.visitStatus);
  push('businessType', '业务类型', state.businessType);
  push('assigneeMemberId', '人员', memberName(state.assigneeMemberId));
  push('allowDirectEnter', '是否允许直接进门', state.allowDirectEnter);
  push('dispatcherMemberId', '派单人', memberName(state.dispatcherMemberId));
  push(
    'dispatchedRange',
    '派单时间',
    state.dispatchedAtStart || state.dispatchedAtEnd
      ? `${state.dispatchedAtStart || '不限'} 至 ${state.dispatchedAtEnd || '不限'}`
      : '',
  );
  push('butlerMemberId', '工单管家', memberName(state.butlerMemberId));
  push('taskClaim', '领取任务', state.taskClaim);
  push('registrarMemberId', '登记人', memberName(state.registrarMemberId));
  push(
    'expectedRange',
    '时间段',
    state.expectedAtStart || state.expectedAtEnd
      ? `${state.expectedAtStart || '不限'} 至 ${state.expectedAtEnd || '不限'}`
      : '',
  );
  push(
    'completedRange',
    '完成时间',
    state.completedAtStart || state.completedAtEnd
      ? `${state.completedAtStart || '不限'} 至 ${state.completedAtEnd || '不限'}`
      : '',
  );
  push(
    'visitRange',
    '回访时间',
    state.visitAtStart || state.visitAtEnd
      ? `${state.visitAtStart || '不限'} 至 ${state.visitAtEnd || '不限'}`
      : '',
  );
  push('houseCode', '房源编号', state.houseCode);
  push('orderNo', '编号', state.orderNo);
  return conditions;
}

export interface WorkOrderSummaryNumbers {
  wechatCount: number;
  staffReportCount: number;
  collectCost: string;
  partsCost: string;
}

export interface WorkOrderTabProps {
  rows: WorkOrderTableRow[];
  stores: WorkOrderStoreOption[];
  communities: WorkOrderCommunityOption[];
  members: WorkOrderMemberOption[];
  filters: WorkOrderFilterState;
  onFiltersChange: (next: WorkOrderFilterState) => void;
  moreFilters: WorkOrderMoreFilterState;
  onMoreFiltersChange: (next: WorkOrderMoreFilterState) => void;
  onReset: () => void;
  onOpenSettings: () => void;
  canManage: boolean;
  selectedIds: string[];
  onToggleRow: (id: string, checked: boolean) => void;
  onTogglePage: (checked: boolean) => void;
  onView: (row: WorkOrderTableRow) => void;
  onEdit: (row: WorkOrderTableRow) => void;
  onDelete: (row: WorkOrderTableRow) => void;
  onBatchDelete: () => void;
  summary: WorkOrderSummaryNumbers;
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

function formatStamp(value: string | null | undefined): string {
  if (!value) return '—';
  return value.slice(0, 16).replace('T', ' ');
}

function textOrDash(value: string | null | undefined): string {
  if (value == null || value.trim() === '') return '—';
  return value;
}

export function workOrderCellText(header: string, row: WorkOrderTableRow): string {
  switch (header) {
    case '维修编号':
    case '保洁编号':
      return row.orderNo;
    case '房源编号':
      return textOrDash(row.houseCode);
    case '店面':
      return row.storeName;
    case '物业地址':
      return row.roomLabel;
    case '户型':
      return textOrDash(row.layoutText);
    case '登记时间':
      return formatStamp(row.createdAt);
    case '报修物品':
      return row.repairItemLabel || '待接入';
    case '上报事件':
    case '保洁详情':
      return row.description;
    case '维修类型':
    case '保洁类型':
      return textOrDash(row.categoryCode);
    case '业务类型':
      return textOrDash(row.businessTypeLabel);
    case '责任归属':
      return textOrDash(row.responsibilityLabel || row.responsibility);
    case '登记人':
      return row.registrarLabel || '待接入';
    case '期望时间': {
      const stamp = formatExpectedVisitAt(row.expectedVisitAt);
      return row.timeSlot ? `${stamp} ${row.timeSlot}` : stamp;
    }
    case '客户电话':
      return textOrDash(row.customerPhone);
    case '维修人员':
    case '保洁人员':
      return textOrDash(row.assigneeName);
    case '任务领取':
      return row.taskClaimLabel || '未领取';
    case '进展':
      return row.progressLabel || row.orderStatus;
    case '完成时间':
      return row.completedAtLabel || '待接入';
    case '收租客费':
      return `${row.collectCost} 元`;
    case '配件花费':
      return `${row.partsCost} 元`;
    case '是否交差':
      return row.handbackLabel || '未交差';
    case '回访结果':
      return row.visitResultLabel || '未回访';
    case '回访时间':
      return formatStamp(row.visitRatingAt);
    case '审核入账':
      return textOrDash(row.creditPostLabel);
    case '是否允许直接进门':
      return textOrDash(row.allowDirectEnterLabel);
    case '派单人':
      return textOrDash(row.dispatcherName);
    case '派单时间':
      return formatStamp(row.dispatchedAt);
    case '工单管家':
      return textOrDash(row.butlerName);
    default:
      return '—';
  }
}

export function WorkOrderAccessNotice() {
  return <p role="status">无工单权限</p>;
}

export function WorkOrderViewTabs({
  active,
  onChange,
}: {
  active: WorkOrderPageTabId;
  onChange: (id: WorkOrderPageTabId) => void;
}) {
  return (
    <div className="flex items-center gap-6" role="tablist" aria-label="维修保洁">
      {WORK_ORDER_PAGE_TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={active === tab.id}
          onClick={() => onChange(tab.id)}
          className={`relative whitespace-nowrap py-1.5 text-[13.5px] transition ${
            active === tab.id
              ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:-bottom-[10px] after:h-[2px] after:bg-[#245ce5]'
              : 'text-[#526077] hover:text-[#191b2e]'
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

function typeOptionsOf(typeLabel: string): readonly string[] {
  return typeLabel === '保洁类型' ? CLEANING_TYPE_OPTIONS : REPAIR_TYPE_OPTIONS;
}

export function FilterAndTools({
  typeLabel,
  props,
}: {
  typeLabel: string;
  props: WorkOrderTabProps;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [frozenFilters, setFrozenFilters] = useState<WorkOrderMoreFilterState | null>(null);
  const patch = (partial: Partial<WorkOrderFilterState>) => props.onFiltersChange({ ...props.filters, ...partial });
  const options = typeOptionsOf(typeLabel);
  const filterState = props.filters;
  const moreFilterState = props.moreFilters;
  const { onFiltersChange, onMoreFiltersChange } = props;

  // 维修类型与保洁类型的选项不同，切换 tab 后不能把上一类的类型继续带到另一类，避免把列表滤空。
  useEffect(() => {
    const current = filterState.categoryCode;
    if (!current || current === '全部') return;
    if (!options.includes(current)) {
      onFiltersChange({ ...filterState, categoryCode: '' });
      onMoreFiltersChange({ ...moreFilterState, categoryCode: '' });
    }
  }, [options, filterState, moreFilterState, onFiltersChange, onMoreFiltersChange]);

  const reset = () => {
    setFrozenFilters(null);
    props.onReset();
  };
  const frozenConditions = frozenFilters
    ? getFrozenWorkOrderConditions(frozenFilters, props.stores, props.members)
    : [];
  const drawerValue: WorkOrderMoreFilterState = {
    ...props.moreFilters,
    // 顶栏是当前生效条件；打开抽屉必须带上顶栏最新值，不能被上次抽屉留下的旧值盖住。
    statMonth: props.filters.statMonth,
    storeId: props.filters.storeId,
    categoryCode: props.filters.categoryCode,
    doorNumber: props.filters.doorNumber,
  };
  return (
    <>
      <div className="mw-saas-sheet-toolbar">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="mw-btn mw-btn-outline" onClick={reset}>
            默认视图
          </button>
          <button type="button" className="mw-btn mw-btn-outline" onClick={props.onOpenSettings}>
            设置
          </button>
          <label className="flex items-center gap-1 text-[#647189]">
            统计月份
            <input
              aria-label="统计月份"
              type="month"
              value={props.filters.statMonth}
              onChange={(event) => patch({ statMonth: event.target.value })}
              className="mw-input"
            />
          </label>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">店面：</span>
            <MwSelect
              aria-label="店面"
              size="xs"
              value={props.filters.storeId}
              onChange={(event) => patch({ storeId: event.target.value })}
              className="min-w-[112px]"
            >
              <option value="">全部店面</option>
              {props.stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.storeName}
                </option>
              ))}
            </MwSelect>
          </div>
          <div className="flex items-center gap-1">
            <span className="text-[#647189]">{typeLabel}：</span>
            <MwSelect
              aria-label={typeLabel}
              size="xs"
              value={props.filters.categoryCode}
              onChange={(event) => patch({ categoryCode: event.target.value === '全部' ? '' : event.target.value })}
              className="min-w-[112px]"
            >
              {options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </MwSelect>
          </div>
          <label className="flex items-center gap-1 text-[#647189]">
            门牌号
            <input
              aria-label="门牌号"
              value={props.filters.doorNumber}
              onChange={(event) => patch({ doorNumber: event.target.value })}
              className="mw-input w-28"
            />
          </label>
          <button type="button" className="mw-btn mw-btn-outline" onClick={() => props.onPageChange(1)}>
            <Search className="h-3 w-3" />
            搜索
          </button>
          <button type="button" className="mw-btn mw-btn-outline" onClick={() => setMoreOpen(true)}>
            更多筛选
          </button>
          <button type="button" className="mw-btn mw-btn-outline" onClick={reset}>
            <RotateCcw className="h-3 w-3" />
            重置
          </button>
        </div>
      </div>
      {frozenConditions.length > 0 && (
        <div
          data-testid="work-order-frozen-conditions"
          className="flex flex-wrap items-center gap-1.5 px-4 pt-2 text-[11.5px] text-[#526077]"
        >
          <span className="text-[#8b8fa3]">已冻结条件：</span>
          {frozenConditions.map((condition) => (
            <span key={condition.key} className="rounded-full border border-[#dce4ec] bg-[#f7f9fc] px-2 py-0.5">
              {condition.label}：{condition.value}
            </span>
          ))}
        </div>
      )}
      <WorkOrderMoreFiltersDrawer
        open={moreOpen}
        kind={typeLabel === '保洁类型' ? 'CLEANING' : 'REPAIR'}
        value={drawerValue}
        frozen={Boolean(frozenFilters)}
        stores={props.stores}
        communities={props.communities}
        members={props.members}
        onClose={() => setMoreOpen(false)}
        onApply={(next, frozen) => {
          // 抽屉提交值已经以顶栏最新值为底稿；这里直接采用，只有用户明确选「全部」才清空对应条件。
          const merged: WorkOrderMoreFilterState = { ...next };
          props.onMoreFiltersChange(merged);
          props.onFiltersChange({
            ...props.filters,
            statMonth: merged.statMonth,
            storeId: merged.storeId,
            categoryCode: merged.categoryCode === '全部' ? '' : merged.categoryCode,
            doorNumber: merged.doorNumber,
            butlerMemberId: merged.butlerMemberId,
          });
          setFrozenFilters(frozen ? merged : null);
          setMoreOpen(false);
        }}
      />
    </>
  );
}

export function WorkOrderKindTable({
  headers,
  kind,
  emptyText,
  props,
}: {
  headers: readonly string[];
  kind: 'REPAIR' | 'CLEANING';
  emptyText: string;
  props: WorkOrderTabProps;
}) {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const moreAnchorRef = useRef<HTMLButtonElement | null>(null);
  const pageIds = props.rows.map((row) => row.id);
  const allChecked = pageIds.length > 0 && pageIds.every((id) => props.selectedIds.includes(id));
  return (
    <>
      <div className="mw-saas-sheet-body">
        <table className="mw-qft-table">
          <thead>
            <tr>
              <th className="w-9 px-3">
                <input
                  type="checkbox"
                  aria-label="全选当前页工单"
                  checked={allChecked}
                  onChange={(event) => props.onTogglePage(event.target.checked)}
                />
              </th>
              {headers.map((header) => (
                <th key={header} className={header === '其他操作' ? 'mw-qft-sticky-right' : undefined}>
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.rows.length === 0 ? (
              <tr>
                <td colSpan={headers.length + 1} className="px-4 py-12 text-center text-[#8b8fa3]">
                  {emptyText}
                </td>
              </tr>
            ) : (
              props.rows.map((row) => (
                <tr key={row.id}>
                  <td className="px-3">
                    <input
                      type="checkbox"
                      aria-label={`选择工单 ${row.orderNo}`}
                      checked={props.selectedIds.includes(row.id)}
                      onChange={(event) => props.onToggleRow(row.id, event.target.checked)}
                    />
                  </td>
                  {headers.map((header) =>
                    header === '其他操作' ? (
                      <td key={header} className="mw-qft-sticky-right">
                        <div className="relative flex items-center justify-end gap-1.5">
                          <button type="button" className="mw-qft-btn-view" onClick={() => props.onView(row)}>
                            查看
                          </button>
                          <button
                            type="button"
                            className="mw-qft-btn-more"
                            aria-label={`${row.orderNo} 更多`}
                            ref={openMenuId === row.id ? moreAnchorRef : undefined}
                            onClick={() => setOpenMenuId(openMenuId === row.id ? null : row.id)}
                          >
                            更多
                            <ChevronDown className="h-3 w-3" />
                          </button>
                          {openMenuId === row.id && (
                            <WorkOrderMoreMenu
                              anchorRef={moreAnchorRef}
                              onClose={() => setOpenMenuId(null)}
                              onEdit={() => {
                                setOpenMenuId(null);
                                props.onEdit(row);
                              }}
                              onDelete={() => {
                                setOpenMenuId(null);
                                props.onDelete(row);
                              }}
                              onBatchDelete={() => {
                                setOpenMenuId(null);
                                props.onBatchDelete();
                              }}
                            />
                          )}
                        </div>
                      </td>
                    ) : (
                      <td key={header} className="whitespace-nowrap">
                        {header === '进展' ? (
                          <span
                            data-work-order-progress-pending="true"
                            title="进展编辑待采集"
                            className="cursor-default"
                          >
                            {workOrderCellText(header, row)}
                          </span>
                        ) : (
                          workOrderCellText(header, row)
                        )}
                      </td>
                    ),
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <QftPagination
        page={props.page}
        pageSize={props.pageSize}
        total={props.total}
        onPageChange={props.onPageChange}
        onPageSizeChange={props.onPageSizeChange}
        leftSummary={
          <WorkOrderSummaryBar
            kind={kind}
            wechatCount={props.summary.wechatCount}
            staffReportCount={props.summary.staffReportCount}
            collectCost={props.summary.collectCost}
            partsCost={props.summary.partsCost}
            selectedCount={props.selectedIds.length}
            canManage={props.canManage}
            onConfirmDelete={props.onBatchDelete}
          />
        }
      />
    </>
  );
}

export function RepairTab(props: WorkOrderTabProps) {
  return (
    <div data-testid="repair-tab">
      <FilterAndTools typeLabel="维修类型" props={props} />
      <WorkOrderKindTable headers={REPAIR_COLUMN_HEADERS} kind="REPAIR" emptyText="暂无数据" props={props} />
    </div>
  );
}
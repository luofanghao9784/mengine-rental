'use client';

import React, { useRef, useState } from 'react';
import { ChevronDown, RotateCcw, Search } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import { WorkOrderMoreMenu } from './work-order-more-menu';
import { WorkOrderSummaryBar } from './work-order-summary-bar';

/** 待与全房通核对：已采到的进展示例句，不能当成状态枚举映射。 */
export const WORK_ORDER_PROGRESS_EXAMPLES_PENDING_QFT = ['完成维修/任务', '维修任务已结束', '入户没有电源'] as const;

export const WORK_ORDER_PAGE_TABS = [
  { id: 'REPAIR', label: '维修' },
  { id: 'CLEANING', label: '保洁' },
  { id: 'SHIFTS', label: '班次' },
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
  '客户反馈',
  '维修人员',
  '任务领取',
  '进展',
  '完成时间',
  '收租客费',
  '配件费',
  '是否交回',
  '完成结果',
  '回访时间',
  '其他操作',
] as const;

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
}

export interface WorkOrderStoreOption {
  id: string;
  storeName: string;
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
  filters: WorkOrderFilterState;
  onFiltersChange: (next: WorkOrderFilterState) => void;
  onReset: () => void;
  onExport: () => void;
  onCreate?: () => void;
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
    case '期望时间':
      return formatStamp(row.expectedVisitAt);
    case '客户反馈':
      return textOrDash(row.customerFeedback);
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
    case '配件费':
      return `${row.partsCost} 元`;
    case '是否交回':
    case '是否交差':
      return row.handbackLabel || '未交差';
    case '完成结果':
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

export function FilterAndTools({
  typeLabel,
  createLabel,
  props,
}: {
  typeLabel: string;
  createLabel: string;
  props: WorkOrderTabProps;
}) {
  const [panel, setPanel] = useState<'settings' | 'columns' | 'more' | null>(null);
  const patch = (partial: Partial<WorkOrderFilterState>) => props.onFiltersChange({ ...props.filters, ...partial });
  return (
    <>
      <div className="mw-saas-sheet-toolbar">
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
          <input
            aria-label="综合查询"
            value={props.filters.keyword}
            onChange={(event) => patch({ keyword: event.target.value })}
            placeholder="综合查询：物业地址、房源编号、门牌号"
            className="mw-input w-72 pl-8"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="mw-btn mw-btn-outline" onClick={props.onReset}>
            默认视图
          </button>
          <button type="button" className="mw-btn mw-btn-outline" onClick={() => setPanel(panel === 'settings' ? null : 'settings')}>
            设置
          </button>
          <button type="button" className="mw-btn mw-btn-outline" onClick={props.onExport}>
            导出
          </button>
          <button type="button" className="mw-btn mw-btn-outline" onClick={() => setPanel(panel === 'columns' ? null : 'columns')}>
            列设置
          </button>
          {props.canManage && props.onCreate && (
            <button type="button" className="mw-btn mw-btn-primary" onClick={props.onCreate}>
              {createLabel}
            </button>
          )}
        </div>
      </div>
      {panel === 'settings' && <p className="px-4 py-2 text-[12px] text-[#8b8fa3]">设置页待采集</p>}
      {panel === 'columns' && <p className="px-4 py-2 text-[12px] text-[#8b8fa3]">列设置待采集</p>}
      <div className="mw-saas-sheet-filters justify-start">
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
        <label className="flex items-center gap-1 text-[#647189]">
          {typeLabel}
          <input
            aria-label={typeLabel}
            value={props.filters.categoryCode}
            placeholder="类型待采集"
            onChange={(event) => patch({ categoryCode: event.target.value })}
            className="mw-input w-28"
          />
        </label>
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
          搜索
        </button>
        <button type="button" className="mw-btn mw-btn-outline" onClick={() => setPanel(panel === 'more' ? null : 'more')}>
          更多筛选
        </button>
        <button type="button" className="mw-btn mw-btn-outline" onClick={props.onReset}>
          <RotateCcw className="h-3 w-3" />
          重置
        </button>
      </div>
      {panel === 'more' && <p className="px-4 py-2 text-[12px] text-[#8b8fa3]">更多筛选项待采集</p>}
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
                        {workOrderCellText(header, row)}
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
      <p className="sr-only">新建表单待采集，当前沿用已有登记弹窗。</p>
      <FilterAndTools typeLabel="维修类型" createLabel="添加外部维修" props={props} />
      <WorkOrderKindTable headers={REPAIR_COLUMN_HEADERS} kind="REPAIR" emptyText="暂无数据" props={props} />
    </div>
  );
}

'use client';

import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, RotateCcw } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import { QFT_FINANCE_PAGE_SIZE_OPTIONS } from '@/lib/finance-paging';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { formatMoneyCell } from '@/lib/format';
import { ArrearsMarkBadDebtDialog } from './arrears-mark-bad-debt-dialog';

/** 与财务页 BillRow 对齐，便于「收款」弹窗复用。 */
export interface ArrearsBillRow {
  id: string;
  billCode: string;
  version: number;
  storeId?: string | null;
  storeName?: string | null;
  houseCode?: string | null;
  areaName?: string | null;
  buildingName?: string | null;
  doorNumber?: string | null;
  businessType?: string | null;
  salesmanName?: string | null;
  butlerName?: string | null;
  sourceType?: string;
  propertyAddressSnapshot: string | null;
  counterpartyName: string;
  counterpartyType: string;
  counterpartyPhone?: string | null;
  billTerm: string | null;
  billPeriodStart?: string | null;
  billPeriodEnd?: string | null;
  tradeDate: string;
  receivableAmount: string;
  realAmount: string;
  debtAmount: string;
  lateFeeAmount: string;
  repaymentDeadline?: string | null;
  arrearsRemark?: string | null;
  entryClerk?: string | null;
  repaymentStatus: 'UNPAID' | 'SETTLED' | 'BAD_DEBT' | null;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  isOverdue: boolean;
  overdueDays: number;
  isBadDebt?: boolean;
  isFrozen?: boolean;
  remark?: string | null;
  billStatus: string;
  syncStatus: string;
}

type ArrearsSubTab = 'OTHER_TO_US' | 'US_TO_OTHER' | 'INTER_BRANCH';
type ArrearsStatusFilter = 'ALL' | 'UNPAID' | 'SETTLED' | 'BAD_DEBT';
type ArrearsOverdueFilter = 'ALL' | 'OVERDUE' | 'NOT_OVERDUE';

interface ArrearsRecordsPayload {
  summary: { totalCount: number; unpaidDebtTotal: string };
  items: ArrearsBillRow[];
  page: number;
  pageSize: number;
}

export interface ArrearsTabRootProps {
  active: boolean;
  companyId: string | undefined;
  profileReady: boolean;
  keyword: string;
  onKeywordChange: (value: string) => void;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onResetFilters: () => void;
  onViewBill: (id: string) => void;
  onSettleBill: (bill: ArrearsBillRow) => void;
  onNotice: (message: string) => void;
  onError: (message: string | null) => void;
  children: React.ReactNode;
}

interface ArrearsTabContextValue extends Omit<ArrearsTabRootProps, 'children' | 'companyId' | 'profileReady'> {
  subTab: ArrearsSubTab;
  setSubTab: (next: ArrearsSubTab) => void;
  statusFilter: ArrearsStatusFilter;
  setStatusFilter: (next: ArrearsStatusFilter) => void;
  counterparty: string;
  setCounterparty: (next: string) => void;
  overdueFilter: ArrearsOverdueFilter;
  setOverdueFilter: (next: ArrearsOverdueFilter) => void;
  statMonth: string;
  setStatMonth: (next: string) => void;
  arrearsData: ArrearsRecordsPayload | undefined;
  pagedArrears: ArrearsBillRow[];
  filteredCount: number;
  downloadExcel: () => Promise<void>;
  refresh: () => void;
  onMarkBadDebt: (bill: ArrearsBillRow) => void;
}

const ArrearsTabContext = React.createContext<ArrearsTabContextValue | null>(null);

function useArrearsTabContext(): ArrearsTabContextValue {
  const value = React.useContext(ArrearsTabContext);
  if (!value) throw new Error('欠款标签必须放在 ArrearsTabRoot 内');
  return value;
}

function recordsQueryString(input: {
  subTab: ArrearsSubTab;
  statusFilter: ArrearsStatusFilter;
  counterparty: string;
  overdueFilter: ArrearsOverdueFilter;
  statMonth: string;
  keyword: string;
  page: number;
  pageSize: number;
}): string {
  const params = new URLSearchParams({
    category: input.subTab,
    repaymentFilter: input.statusFilter,
    overdueTerm: input.overdueFilter,
    page: String(input.page),
    pageSize: String(input.pageSize),
  });
  if (input.counterparty) params.set('counterpartyIdentity', input.counterparty);
  if (input.statMonth) params.set('statMonth', input.statMonth);
  if (input.keyword.trim()) params.set('keyword', input.keyword.trim());
  return params.toString();
}

export function ArrearsTabRoot({
  active,
  companyId,
  profileReady,
  keyword,
  onKeywordChange,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  onResetFilters,
  onViewBill,
  onSettleBill,
  onNotice,
  onError,
  children,
}: ArrearsTabRootProps) {
  const queryClient = useQueryClient();
  const [subTab, setSubTab] = useState<ArrearsSubTab>('OTHER_TO_US');
  const [statusFilter, setStatusFilter] = useState<ArrearsStatusFilter>('ALL');
  const [counterparty, setCounterparty] = useState('');
  const [overdueFilter, setOverdueFilter] = useState<ArrearsOverdueFilter>('ALL');
  const [statMonth, setStatMonth] = useState('');
  const [badDebtTarget, setBadDebtTarget] = useState<ArrearsBillRow | null>(null);

  const qs = recordsQueryString({
    subTab,
    statusFilter,
    counterparty,
    overdueFilter,
    statMonth,
    keyword,
    page,
    pageSize,
  });

  const { data: arrearsData } = useQuery({
    queryKey: ['finance-arrears', companyId, qs],
    enabled: Boolean(profileReady && active),
    queryFn: async () =>
      (await apiRequest<ArrearsRecordsPayload>(`/api/v1/finance/arrears-records?${qs}`)).data,
  });

  const pagedArrears = arrearsData?.items ?? [];
  const filteredCount = arrearsData?.summary.totalCount ?? 0;

  const downloadExcel = async () => {
    onError(null);
    const today = new Date().toISOString().slice(0, 10);
    try {
      const fname = await apiDownloadFile(`/api/v1/finance/arrears-records/export?${qs}`, `欠款统计明细_${today}.xlsx`);
      onNotice(`已导出欠款 Excel：${fname}`);
    } catch (err) {
      onError((err as Error).message || '导出 Excel 失败');
    }
  };

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['finance-arrears'] });
  };

  const value: ArrearsTabContextValue = {
    active,
    keyword,
    onKeywordChange,
    page,
    pageSize,
    onPageChange,
    onPageSizeChange,
    onResetFilters,
    onViewBill,
    onSettleBill,
    onNotice,
    onError,
    subTab,
    setSubTab,
    statusFilter,
    setStatusFilter,
    counterparty,
    setCounterparty,
    overdueFilter,
    setOverdueFilter,
    statMonth,
    setStatMonth,
    arrearsData,
    pagedArrears,
    filteredCount,
    downloadExcel,
    refresh,
    onMarkBadDebt: setBadDebtTarget,
  };

  return (
    <ArrearsTabContext.Provider value={value}>
      {children}
      {badDebtTarget ? (
        <ArrearsMarkBadDebtDialog
          open
          billId={badDebtTarget.id}
          billCode={badDebtTarget.billCode}
          version={badDebtTarget.version}
          onClose={() => setBadDebtTarget(null)}
          onSuccess={() => {
            refresh();
            onNotice('坏账状态已更新');
          }}
          onError={(message) => onError(message)}
        />
      ) : null}
    </ArrearsTabContext.Provider>
  );
}

export function ArrearsTabSubTabs() {
  const { active, subTab, setSubTab, onPageChange } = useArrearsTabContext();
  if (!active) return null;
  return (
    <>
      {(
        [
          { id: 'OTHER_TO_US' as const, label: '他人欠公司' },
          { id: 'US_TO_OTHER' as const, label: '公司欠他人' },
          { id: 'INTER_BRANCH' as const, label: '分公司之间借款' },
        ]
      ).map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => {
            setSubTab(t.id);
            onPageChange(1);
          }}
          className={`relative whitespace-nowrap py-2.5 text-[13px] transition ${
            subTab === t.id
              ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
              : 'text-[#526077] hover:text-[#191b2e]'
          }`}
        >
          {t.label}
        </button>
      ))}
    </>
  );
}

export function ArrearsTabToolbar() {
  const { active, downloadExcel } = useArrearsTabContext();
  if (!active) return null;
  return (
  <div className="flex items-center gap-2">
      <button
        type="button"
        disabled
        title="待采集：全房通「应收账单收部分」行为尚未核对"
        className="mw-btn-primary inline-flex h-[32px] cursor-not-allowed items-center px-2.5 text-[12px] opacity-60"
      >
        应收账单收部分（待采集）
      </button>
      <button
        type="button"
        onClick={() => void downloadExcel()}
        className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
      >
        <Download className="h-3.5 w-3.5 text-[#245ce5]" />
        <span>导出欠款</span>
      </button>
    </div>
  );
}

const IDENTITY_LABEL: Record<string, string> = {
  TENANT: '租客',
  LANDLORD: '房东',
  OTHER: '其他',
  SHAREHOLDER: '股东',
  SUPPLIER: '供应商',
  DECORATION: '装修公司',
  PROPERTY: '物业',
};

const REPAYMENT_LABEL: Record<string, string> = {
  UNPAID: '未还',
  SETTLED: '已还完',
  BAD_DEBT: '坏账',
};

export function ArrearsTabPanel() {
  const {
    active,
    arrearsData,
    keyword,
    onKeywordChange,
    counterparty,
    setCounterparty,
    statusFilter,
    setStatusFilter,
    overdueFilter,
    setOverdueFilter,
    statMonth,
    setStatMonth,
    onPageChange,
    onResetFilters,
    pagedArrears,
    filteredCount,
    page,
    pageSize,
    onPageSizeChange,
    onViewBill,
    onSettleBill,
    subTab,
    onMarkBadDebt,
  } = useArrearsTabContext();
  if (!active) return null;

  const emptyBranch = subTab === 'INTER_BRANCH';
  const emptyText = emptyBranch ? '暂无分公司借款数据' : '列表中无数据存在！';

  return (
    <div className="flex flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
        <p className="text-[#647189]">
          未还欠款总金额：
          <strong className="ml-1 font-mono text-[#a43e42]">{formatMoneyCell(arrearsData?.summary.unpaidDebtTotal ?? '0.00')}</strong>
          <span className="ml-2 text-[#8b8fa3]">（共 {filteredCount} 条）</span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            value={statMonth}
            onChange={(e) => {
              setStatMonth(e.target.value);
              onPageChange(1);
            }}
            className="h-[28px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px]"
            aria-label="统计月份"
          />
          <input
            value={keyword}
            onChange={(e) => onKeywordChange(e.target.value)}
            placeholder="搜索"
            className="h-[28px] w-40 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
          />
          <MwSelect
            aria-label="欠款身份"
            size="xs"
            value={counterparty}
            onChange={(e) => {
              setCounterparty(e.target.value);
              onPageChange(1);
            }}
            className="min-w-[120px]"
          >
            <option value="">全部</option>
            <option value="TENANT">租客</option>
            <option value="LANDLORD">房东</option>
            <option value="SHAREHOLDER">股东</option>
            <option value="SUPPLIER">供应商</option>
            <option value="DECORATION">装修公司</option>
            <option value="PROPERTY">物业</option>
            <option value="OTHER">其他</option>
          </MwSelect>
          <MwSelect
            aria-label="期限"
            size="xs"
            value={overdueFilter}
            onChange={(e) => {
              setOverdueFilter(e.target.value as ArrearsOverdueFilter);
              onPageChange(1);
            }}
            className="min-w-[100px]"
          >
            <option value="ALL">全部期限</option>
            <option value="OVERDUE">逾期</option>
            <option value="NOT_OVERDUE">未逾期</option>
          </MwSelect>
          <MwSelect
            aria-label="欠费状态"
            size="xs"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as ArrearsStatusFilter);
              onPageChange(1);
            }}
            className="min-w-[110px]"
          >
            <option value="ALL">全部状态</option>
            <option value="UNPAID">未还</option>
            <option value="SETTLED">已还完</option>
            <option value="BAD_DEBT">坏账</option>
          </MwSelect>
          <button
            type="button"
            onClick={onResetFilters}
            className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
          >
            <RotateCcw className="h-3 w-3" />
            重置
          </button>
        </div>
      </div>

      <div className="mw-saas-sheet-body max-h-[calc(100vh-340px)] overflow-auto">
        <table className="mw-qft-table">
          <thead>
            <tr>
              <th>房源编号</th>
              <th>店面</th>
              <th>区域</th>
              <th>物业地址</th>
              <th>座栋</th>
              <th>门牌号</th>
              <th>姓名</th>
              <th>身份</th>
              <th>电话</th>
              <th>欠款时间</th>
              <th>欠款总金额（元）</th>
              <th>剩余欠款（元）</th>
              <th>还款期限</th>
              <th>欠款说明</th>
              <th>录入人员</th>
              <th>还款状态</th>
              <th className="mw-qft-sticky-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {pagedArrears.length === 0 ? (
              <tr>
                <td colSpan={17} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                  {emptyText}
                </td>
              </tr>
            ) : (
              pagedArrears.map((b) => (
                <tr key={b.id} className="hover:bg-[#f8fbff]">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{b.houseCode || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{b.storeName || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{b.areaName || '—'}</td>
                  <td className="max-w-[160px] truncate px-3 py-2 text-[#191b2e]" title={b.propertyAddressSnapshot || ''}>
                    {b.propertyAddressSnapshot || '—'}
                  </td>
                  <td className="px-3 py-2 text-[#4f5368]">{b.buildingName || '—'}</td>
                  <td className="px-3 py-2 text-[#4f5368]">{b.doorNumber || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">{b.counterpartyName || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{IDENTITY_LABEL[b.counterpartyType] || '其他'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{b.counterpartyPhone || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{b.tradeDate}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums text-[#191b2e]">
                    {formatMoneyCell(b.receivableAmount)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold tabular-nums text-[#a43e42]">
                    {formatMoneyCell(b.debtAmount)}
                  </td>
                  <td className="px-3 py-2 text-[#8b8fa3]">{b.repaymentDeadline || '—'}</td>
                  <td className="max-w-[120px] truncate px-3 py-2 text-[#4f5368]">{b.arrearsRemark || '—'}</td>
                  <td className="px-3 py-2 text-[#8b8fa3]">{b.entryClerk || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                    {b.repaymentStatus ? REPAYMENT_LABEL[b.repaymentStatus] : '—'}
                  </td>
                  <td className="mw-qft-sticky-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <button type="button" onClick={() => onViewBill(b.id)} className="mw-qft-btn-view">
                        查看
                      </button>
                      {b.repaymentStatus === 'UNPAID' ? (
                        <button type="button" onClick={() => onSettleBill(b)} className="mw-qft-btn-more">
                          收款
                        </button>
                      ) : null}
                      {b.repaymentStatus === 'UNPAID' ? (
                        <button type="button" onClick={() => onMarkBadDebt(b)} className="mw-qft-btn-more">
                          坏账
                        </button>
                      ) : null}
                    </div>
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
        pageSizeOptions={QFT_FINANCE_PAGE_SIZE_OPTIONS}
        total={filteredCount}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    </div>
  );
}

'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, RotateCcw } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import { QFT_FINANCE_PAGE_SIZE_OPTIONS } from '@/lib/finance-paging';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { BILL_STATUS_BADGES } from '@/lib/labels';

/** 与页面内原 BillRow 字段对齐，并带上欠款接口的 counterpartyType。 */
export interface ArrearsBillRow {
  id: string;
  billCode: string;
  storeId?: string | null;
  storeName?: string | null;
  houseCode?: string | null;
  areaName?: string | null;
  businessType?: string | null;
  salesmanName?: string | null;
  butlerName?: string | null;
  sourceType?: string;
  tradeDirection: 'RECEIVABLE' | 'PAYABLE';
  counterpartyName: string;
  counterpartyType: string;
  propertyAddressSnapshot: string | null;
  billTerm: string | null;
  billPeriodStart?: string | null;
  billPeriodEnd?: string | null;
  tradeDate: string;
  receivableAmount: string;
  realAmount: string;
  debtAmount: string;
  lateFeeAmount: string;
  billStatus: string;
  syncStatus: string;
  isOverdue: boolean;
  overdueDays: number;
  isBadDebt?: boolean;
  isFrozen?: boolean;
  remark?: string | null;
  version: number;
}

type ArrearsSubTab = 'OTHER_TO_US' | 'US_TO_OTHER' | 'INTER_BRANCH';
type ArrearsStatusFilter = 'ALL' | 'UNPAID' | 'BAD_DEBT';

interface ArrearsPayload {
  summary: {
    totalCount: number;
    arrearageMoney: string;
    realPayMoney: string;
    restTotalMoney: string;
    overdueBuckets: { d1_3: number; d4_7: number; d8_15: number; d15plus: number };
  };
  items: ArrearsBillRow[];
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
  arrearsData: ArrearsPayload | undefined;
  pagedArrears: ArrearsBillRow[];
  filteredCount: number;
  downloadExcel: () => Promise<void>;
}

const ArrearsTabContext = React.createContext<ArrearsTabContextValue | null>(null);

function useArrearsTabContext(): ArrearsTabContextValue {
  const value = React.useContext(ArrearsTabContext);
  if (!value) throw new Error('欠款标签必须放在 ArrearsTabRoot 内');
  return value;
}

/**
 * 根组件在财务页存活期间一直挂载。
 * 切走标签只让子节点返回 null，子标签、身份和状态筛选与改前页面内 useState 一样保留。
 */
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
  const [subTab, setSubTab] = useState<ArrearsSubTab>('OTHER_TO_US');
  const [statusFilter, setStatusFilter] = useState<ArrearsStatusFilter>('ALL');
  const [counterparty, setCounterparty] = useState('');

  const { data: arrearsData } = useQuery({
    queryKey: ['finance-arrears', companyId, counterparty],
    enabled: Boolean(profileReady && active),
    queryFn: async () =>
      (
        await apiRequest<ArrearsPayload>(
          `/api/v1/finance/arrears${counterparty ? `?counterpartyType=${counterparty}` : ''}`,
        )
      ).data,
  });

  const filteredArrears = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return (arrearsData?.items || []).filter((b) => {
      if (subTab === 'OTHER_TO_US' && b.tradeDirection !== 'RECEIVABLE') return false;
      if (subTab === 'US_TO_OTHER' && b.tradeDirection !== 'PAYABLE') return false;
      if (subTab === 'INTER_BRANCH' && b.counterpartyType !== 'OTHER') return false;
      if (statusFilter === 'UNPAID' && b.isBadDebt) return false;
      if (statusFilter === 'BAD_DEBT' && !b.isBadDebt) return false;
      if (kw) {
        const hit =
          b.billCode.toLowerCase().includes(kw) ||
          b.counterpartyName.toLowerCase().includes(kw) ||
          (b.propertyAddressSnapshot || '').toLowerCase().includes(kw);
        if (!hit) return false;
      }
      return true;
    });
  }, [arrearsData, subTab, statusFilter, keyword]);

  const pagedArrears = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredArrears.slice(start, start + pageSize);
  }, [filteredArrears, page, pageSize]);

  const downloadExcel = async () => {
    onError(null);
    const today = new Date().toISOString().slice(0, 10);
    try {
      const qs = counterparty ? `?counterpartyType=${encodeURIComponent(counterparty)}` : '';
      const fname = await apiDownloadFile(`/api/v1/finance/arrears/export${qs}`, `欠款统计明细_${today}.xlsx`);
      onNotice(`已导出欠款统计 Excel：${fname}`);
    } catch (err) {
      onError((err as Error).message || '导出 Excel 失败');
    }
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
    arrearsData,
    pagedArrears,
    filteredCount: filteredArrears.length,
    downloadExcel,
  };

  return <ArrearsTabContext.Provider value={value}>{children}</ArrearsTabContext.Provider>;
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
    <button
      type="button"
      onClick={() => void downloadExcel()}
      className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
    >
      <Download className="h-3.5 w-3.5 text-[#245ce5]" />
      <span>导出欠款</span>
    </button>
  );
}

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
    onPageChange,
    onResetFilters,
    pagedArrears,
    filteredCount,
    page,
    pageSize,
    onPageSizeChange,
    onViewBill,
    onSettleBill,
  } = useArrearsTabContext();
  if (!active) return null;
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[#647189]">
            共 <strong className="font-semibold text-[#191b2e]">{arrearsData?.summary.totalCount ?? 0}</strong> 笔未结 · 净欠款{' '}
            <strong className="font-mono text-[#a43e42]">¥{arrearsData?.summary.restTotalMoney ?? '0.00'}</strong>
          </span>
          <span className="rounded-full border border-[#f3d9a8] bg-[#fef7ec] px-2 py-0.5 text-[11px] text-[#9a5b10]">
            1-3天: {arrearsData?.summary.overdueBuckets.d1_3 ?? 0}
          </span>
          <span className="rounded-full border border-[#f3d9a8] bg-[#fef7ec] px-2 py-0.5 text-[11px] text-[#9a5b10]">
            4-7天: {arrearsData?.summary.overdueBuckets.d4_7 ?? 0}
          </span>
          <span className="rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11px] text-[#a43e42]">
            8-15天: {arrearsData?.summary.overdueBuckets.d8_15 ?? 0}
          </span>
          <span className="rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11px] text-[#a43e42]">
            15天以上: {arrearsData?.summary.overdueBuckets.d15plus ?? 0}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={keyword}
            onChange={(e) => {
              onKeywordChange(e.target.value);
            }}
            placeholder="账单号 / 物业地址 / 欠款人"
            className="h-[28px] w-48 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
          />
          <MwSelect
            aria-label="欠款人身份筛选"
            size="xs"
            value={counterparty}
            onChange={(e) => {
              setCounterparty(e.target.value);
              onPageChange(1);
            }}
            className="min-w-[120px]"
          >
            <option value="">全部欠款人身份</option>
            <option value="TENANT">仅租客欠款</option>
            <option value="LANDLORD">仅房东欠款</option>
          </MwSelect>
          <MwSelect
            aria-label="欠款状态筛选"
            size="xs"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as ArrearsStatusFilter);
              onPageChange(1);
            }}
            className="min-w-[110px]"
          >
            <option value="ALL">全部欠款状态</option>
            <option value="UNPAID">正常欠款</option>
            <option value="BAD_DEBT">坏账标记</option>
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
              <th>账单编号</th>
              <th>店面</th>
              <th>房源编号</th>
              <th>物业地址</th>
              <th>收付款人</th>
              <th>收付身份</th>
              <th>应收付日</th>
              <th>逾期天数</th>
              <th>应收付金额</th>
              <th>已核销金额</th>
              <th>欠款总额</th>
              <th>坏账标记</th>
              <th>收付状态</th>
              <th className="mw-qft-sticky-right">操作</th>
            </tr>
          </thead>
          <tbody>
            {pagedArrears.length === 0 ? (
              <tr>
                <td colSpan={14} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                  暂无匹配的欠款账单记录
                </td>
              </tr>
            ) : (
              pagedArrears.map((b) => {
                const sb = BILL_STATUS_BADGES[b.billStatus] || BILL_STATUS_BADGES.PENDING;
                return (
                  <tr key={b.id} className="hover:bg-[#f8fbff]">
                    <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#245ce5]">{b.billCode}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{b.storeName || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{b.houseCode || '—'}</td>
                    <td className="max-w-[180px] truncate px-3 py-2 text-[#191b2e]" title={b.propertyAddressSnapshot || ''}>
                      {b.propertyAddressSnapshot || '综合账目'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">{b.counterpartyName}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                      {b.counterpartyType === 'TENANT' ? '租客' : b.counterpartyType === 'LANDLORD' ? '房东' : '其他'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#4f5368]">{b.tradeDate}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums">
                      {b.isOverdue ? (
                        <span className="font-semibold text-[#a43e42]">逾期 {b.overdueDays} 天</span>
                      ) : (
                        <span className="text-[#8b8fa3]">未逾期</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#191b2e] tabular-nums">¥{b.receivableAmount}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#216c54] tabular-nums">¥{b.realAmount}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#a43e42] tabular-nums">¥{b.debtAmount}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {b.isBadDebt ? (
                        <span className="rounded-full border border-[#f3c9cb] bg-[#fff6f5] px-2 py-0.5 text-[11px] text-[#a43e42]">坏账</span>
                      ) : (
                        <span className="text-[#8b8fa3]">正常</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span className={sb.className}>{sb.label}</span>
                    </td>
                    <td className="mw-qft-sticky-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onViewBill(b.id);
                          }}
                          className="mw-qft-btn-view"
                        >
                          查看
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSettleBill(b);
                          }}
                          className="mw-qft-btn-more"
                        >
                          立即补缴平账
                        </button>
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
        pageSizeOptions={QFT_FINANCE_PAGE_SIZE_OPTIONS}
        total={filteredCount}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    </div>
  );
}

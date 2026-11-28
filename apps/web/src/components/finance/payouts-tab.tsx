'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Plus, RotateCcw, Upload } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { QftPagination } from '@/components/qft-pagination';
import { QFT_FINANCE_PAGE_SIZE_OPTIONS } from '@/lib/finance-paging';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { PAYOUT_STATUS_BADGES } from '@/lib/labels';

export interface PayoutRow {
  id: string;
  orderNo: string;
  batchNo: string | null;
  financeFlowId: string;
  storeName?: string | null;
  publicTag?: string;
  merchantNo?: string | null;
  shouldAmount: string;
  platformFee: string;
  channelFee: string;
  finalNetAmount: string;
  payeeName: string;
  bankAccountMasked: string;
  bankName?: string;
  orderStatus: string;
  channelRetMsg?: string | null;
  actualPaidAt?: string | null;
  createdAt?: string;
}

interface PayoutSummary {
  totalCount: number;
  totalShouldAmount: string;
  totalPlatformFee: string;
  totalChannelFee: string;
  totalFinalNetAmount: string;
}

type PayoutSubTab = 'BILL_BATCH' | 'FILE_BATCH' | 'ENTRUST';

export interface PayoutStoreOption {
  id: string;
  storeName: string;
}

export interface PayoutsTabRootProps {
  active: boolean;
  companyId: string | undefined;
  profileReady: boolean;
  canManagePayout: boolean;
  stores: PayoutStoreOption[] | undefined;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onResetFilters: () => void;
  onRegisterReset: (reset: () => void) => void;
  onOpenImport: () => void;
  onOpenPayout: () => void;
  onNotice: (message: string) => void;
  onError: (message: string | null) => void;
  children: React.ReactNode;
}

interface PayoutsTabContextValue extends Omit<PayoutsTabRootProps, 'children' | 'companyId' | 'profileReady' | 'onRegisterReset'> {
  subTab: PayoutSubTab;
  setSubTab: (next: PayoutSubTab) => void;
  storeFilter: string;
  setStoreFilter: (next: string) => void;
  payeeFilter: string;
  setPayeeFilter: (next: string) => void;
  bankFilter: string;
  setBankFilter: (next: string) => void;
  pagedPayouts: PayoutRow[];
  filteredCount: number;
  payoutSummary: PayoutSummary | undefined;
  downloadExcel: () => Promise<void>;
}

const PayoutsTabContext = React.createContext<PayoutsTabContextValue | null>(null);

function usePayoutsTabContext(): PayoutsTabContextValue {
  const value = React.useContext(PayoutsTabContext);
  if (!value) throw new Error('代付标签必须放在 PayoutsTabRoot 内');
  return value;
}

/** 切走标签时保持挂载，子标签和三个筛选与改前页面内 useState 一样保留。 */
export function PayoutsTabRoot({
  active,
  companyId,
  profileReady,
  canManagePayout,
  stores,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  onResetFilters,
  onRegisterReset,
  onOpenImport,
  onOpenPayout,
  onNotice,
  onError,
  children,
}: PayoutsTabRootProps) {
  const [subTab, setSubTab] = useState<PayoutSubTab>('BILL_BATCH');
  const [storeFilter, setStoreFilter] = useState('');
  const [payeeFilter, setPayeeFilter] = useState('');
  const [bankFilter, setBankFilter] = useState('');

  useEffect(() => {
    onRegisterReset(() => {
      setStoreFilter('');
      setPayeeFilter('');
      setBankFilter('');
    });
    return () => onRegisterReset(() => undefined);
  }, [onRegisterReset]);

  const listEnabled = Boolean(profileReady && active && canManagePayout);

  const { data: payouts } = useQuery({
    queryKey: ['finance-payouts', companyId, storeFilter],
    enabled: listEnabled,
    queryFn: async () =>
      (await apiRequest<PayoutRow[]>(`/api/v1/finance/payouts?pageSize=100${storeFilter ? `&storeId=${storeFilter}` : ''}`)).data,
  });

  const { data: payoutSummary } = useQuery({
    queryKey: ['finance-payout-summary', companyId, storeFilter],
    enabled: listEnabled,
    queryFn: async () =>
      (
        await apiRequest<PayoutSummary>(`/api/v1/finance/payouts/summary${storeFilter ? `?storeId=${storeFilter}` : ''}`)
      ).data,
  });

  const filteredPayouts = useMemo(() => {
    return (payouts || []).filter((p) => {
      if (payeeFilter.trim() && !p.payeeName.toLowerCase().includes(payeeFilter.trim().toLowerCase())) return false;
      if (bankFilter.trim() && !(p.bankName || '').toLowerCase().includes(bankFilter.trim().toLowerCase())) return false;
      return true;
    });
  }, [payouts, payeeFilter, bankFilter]);

  const pagedPayouts = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredPayouts.slice(start, start + pageSize);
  }, [filteredPayouts, page, pageSize]);

  const downloadExcel = async () => {
    onError(null);
    const today = new Date().toISOString().slice(0, 10);
    try {
      const qs = storeFilter ? `?storeId=${encodeURIComponent(storeFilter)}` : '';
      const fname = await apiDownloadFile(`/api/v1/finance/payouts/export${qs}`, `代付清分报表_${today}.xlsx`);
      onNotice(`已导出代付报表 Excel：${fname}`);
    } catch (err) {
      onError((err as Error).message || '导出 Excel 失败');
    }
  };

  const value: PayoutsTabContextValue = {
    active,
    canManagePayout,
    stores,
    page,
    pageSize,
    onPageChange,
    onPageSizeChange,
    onResetFilters,
    onOpenImport,
    onOpenPayout,
    onNotice,
    onError,
    subTab,
    setSubTab,
    storeFilter,
    setStoreFilter,
    payeeFilter,
    setPayeeFilter,
    bankFilter,
    setBankFilter,
    pagedPayouts,
    filteredCount: filteredPayouts.length,
    payoutSummary,
    downloadExcel,
  };

  return <PayoutsTabContext.Provider value={value}>{children}</PayoutsTabContext.Provider>;
}

export function PayoutsTabSubTabs() {
  const { active, subTab, setSubTab, onPageChange } = usePayoutsTabContext();
  if (!active) return null;
  return (
    <>
      {(
        [
          { id: 'BILL_BATCH' as const, label: '账单批量代付' },
          { id: 'FILE_BATCH' as const, label: '文件批量代付' },
          { id: 'ENTRUST' as const, label: '轻托管代付' },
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

export function PayoutsTabToolbar() {
  const { active, canManagePayout, onOpenImport, downloadExcel, onOpenPayout } = usePayoutsTabContext();
  if (!active || !canManagePayout) return null;
  return (
    <>
      <button
        type="button"
        onClick={onOpenImport}
        className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
      >
        <Upload className="h-3.5 w-3.5 text-[#245ce5]" />
        <span>批量代付导入</span>
      </button>
      <button
        type="button"
        onClick={() => void downloadExcel()}
        className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
      >
        <Download className="h-3.5 w-3.5 text-[#245ce5]" />
        <span>导出报表</span>
      </button>
      <button
        type="button"
        onClick={onOpenPayout}
        className="mw-btn-primary inline-flex h-[32px] items-center gap-1 px-3 text-[12px] font-medium"
      >
        <Plus className="h-3.5 w-3.5" />
        <span>发起代付出款单</span>
      </button>
    </>
  );
}

export function PayoutsTabPanel() {
  const {
    active,
    subTab,
    stores,
    storeFilter,
    setStoreFilter,
    payeeFilter,
    setPayeeFilter,
    bankFilter,
    setBankFilter,
    onPageChange,
    onResetFilters,
    pagedPayouts,
    filteredCount,
    page,
    pageSize,
    onPageSizeChange,
    payoutSummary,
  } = usePayoutsTabContext();
  if (!active) return null;
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2.5 border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
        <span className="rounded bg-[#eef4ff] px-2 py-0.5 text-[11px] font-medium text-[#245ce5]">
          {subTab === 'BILL_BATCH' ? '账单批量代付' : subTab === 'FILE_BATCH' ? '导入文件批次' : '委托付款授权'}
        </span>
        <div className="flex items-center gap-1">
          <span className="text-[#647189]">店面：</span>
          <MwSelect
            aria-label="代付店面筛选"
            size="xs"
            value={storeFilter}
            onChange={(e) => {
              setStoreFilter(e.target.value);
              onPageChange(1);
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
        <input
          value={payeeFilter}
          onChange={(e) => {
            setPayeeFilter(e.target.value);
            onPageChange(1);
          }}
          placeholder="收款人姓名"
          className="h-[28px] w-36 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
        />
        <input
          value={bankFilter}
          onChange={(e) => {
            setBankFilter(e.target.value);
            onPageChange(1);
          }}
          placeholder="收款银行名称"
          className="h-[28px] w-36 rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none"
        />
        <button
          type="button"
          onClick={onResetFilters}
          className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
        >
          <RotateCcw className="h-3 w-3" />
          重置
        </button>
      </div>

      <div className="mw-saas-sheet-body max-h-[calc(100vh-340px)] overflow-auto">
        <table className="mw-qft-table">
          <thead>
            <tr>
              <th>代付单号</th>
              <th>批次号</th>
              <th>店面</th>
              <th>收款人</th>
              <th>公私标识</th>
              <th>收款银行</th>
              <th>银行账号</th>
              <th>商户号</th>
              <th>应代付金额</th>
              <th>平台服务费</th>
              <th>通道手续费</th>
              <th>实际到账净额</th>
              <th>出款状态</th>
              <th>出款/创建时间</th>
            </tr>
          </thead>
          <tbody>
            {pagedPayouts.length === 0 ? (
              <tr>
                <td colSpan={14} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                  暂无匹配的代付流水记录
                </td>
              </tr>
            ) : (
              pagedPayouts.map((p) => {
                const pb = PAYOUT_STATUS_BADGES[p.orderStatus] || PAYOUT_STATUS_BADGES.QUEUED;
                return (
                  <tr key={p.id} className="hover:bg-[#f8fbff]">
                    <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#191b2e]">{p.orderNo}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">{p.batchNo || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{p.storeName || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-medium text-[#191b2e]">{p.payeeName}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">
                      {p.publicTag === 'CORPORATE_PUBLIC' ? '对公' : p.publicTag === 'PRIVATE_PERSON' ? '对私' : p.publicTag || '对私'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-[#4f5368]">{p.bankName || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">{p.bankAccountMasked}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">{p.merchantNo || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#191b2e] tabular-nums">¥{p.shouldAmount}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#9a5b10] tabular-nums">-¥{p.platformFee}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#9a5b10] tabular-nums">-¥{p.channelFee}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-[#216c54] tabular-nums">¥{p.finalNetAmount}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <span className={pb.className}>{pb.label}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#647189]">
                      {(p.actualPaidAt || p.createdAt || '').slice(0, 16).replace('T', ' ') || '—'}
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
        leftSummary={
          payoutSummary ? (
            <div className="flex flex-wrap items-center gap-4 font-mono text-[11.5px] text-[#526077] tabular-nums">
              <span>应代付：<strong className="text-[#191b2e]">¥{payoutSummary.totalShouldAmount}</strong></span>
              <span>平台费：<strong className="text-[#9a5b10]">-¥{payoutSummary.totalPlatformFee}</strong></span>
              <span>通道费：<strong className="text-[#9a5b10]">-¥{payoutSummary.totalChannelFee}</strong></span>
              <span>实到净额：<strong className="text-[#216c54]">¥{payoutSummary.totalFinalNetAmount}</strong></span>
            </div>
          ) : null
        }
      />
    </div>
  );
}

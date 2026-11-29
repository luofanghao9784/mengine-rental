'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, RotateCcw, Upload } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { apiDownloadFile, apiRequest } from '@/lib/api';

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
  propertyAddress?: string | null;
  operatorName?: string | null;
  flowSerialNumber?: string | null;
  payeeServiceFee?: string;
  billAmount?: string;
  payableAmount?: string;
  serviceFee?: string;
  actualAmount?: string;
}

interface PayoutSummary {
  totalCount: number;
  totalShouldAmount?: string;
  totalPlatformFee?: string;
  totalChannelFee?: string;
  totalFinalNetAmount?: string;
  totalBillAmount?: string;
  totalPayableAmount?: string;
  totalPayeeServiceFee?: string;
  totalServiceFee?: string;
  totalActualAmount?: string;
}

type PayoutSubTab = 'BILL_BATCH' | 'FILE_BATCH';

export interface PayoutStoreOption {
  id: string;
  storeName: string;
}

export interface PayoutOperatorOption {
  id: string;
  displayName: string;
}

export interface PayoutsTabRootProps {
  active: boolean;
  companyId: string | undefined;
  profileReady: boolean;
  canManagePayout: boolean;
  stores: PayoutStoreOption[] | undefined;
  operators?: PayoutOperatorOption[] | undefined;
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

interface PayoutFilters {
  store: string;
  propertyAddress: string;
  transferName: string;
  bankName: string;
  landlordName: string;
  bankAccount: string;
  cardType: string;
  operator: string;
  payStatus: string;
  batchNo: string;
  dateFrom: string;
  dateTo: string;
  merchantNo: string;
}

const EMPTY_FILTERS: PayoutFilters = {
  store: '',
  propertyAddress: '',
  transferName: '',
  bankName: '',
  landlordName: '',
  bankAccount: '',
  cardType: '',
  operator: '',
  payStatus: '',
  batchNo: '',
  dateFrom: '',
  dateTo: '',
  merchantNo: '',
};

interface PayoutsTabContextValue
  extends Omit<PayoutsTabRootProps, 'children' | 'companyId' | 'profileReady' | 'onRegisterReset'> {
  subTab: PayoutSubTab;
  setSubTab: (next: PayoutSubTab) => void;
  filters: PayoutFilters;
  setFilter: <K extends keyof PayoutFilters>(key: K, value: PayoutFilters[K]) => void;
  moreOpen: boolean;
  setMoreOpen: (next: boolean) => void;
  pagedPayouts: PayoutRow[];
  filteredCount: number;
  payoutSummary: PayoutSummary | undefined;
  downloadExcel: () => Promise<void>;
  openDetail: (row: PayoutRow) => void;
}

const PayoutsTabContext = React.createContext<PayoutsTabContextValue | null>(null);

function usePayoutsTabContext(): PayoutsTabContextValue {
  const value = React.useContext(PayoutsTabContext);
  if (!value) throw new Error('代付标签必须放在 PayoutsTabRoot 内');
  return value;
}

const PAY_STATUS_OPTIONS = [
  { value: '', label: '请选择' },
  { value: 'QUEUED', label: '未下单' },
  { value: 'PROCESSING', label: '已下单,未确认' },
  { value: 'NOTIFIED', label: '待通知' },
  { value: 'SUCCESS', label: '成功' },
  { value: 'FAILED', label: '失败' },
] as const;

const CARD_TYPE_OPTIONS = [
  { value: '', label: '请选择' },
  { value: 'PRIVATE_PERSON', label: '对私' },
  { value: 'CORPORATE_PUBLIC', label: '对公' },
] as const;

const STATUS_LABELS: Record<string, string> = {
  QUEUED: '未下单',
  PROCESSING: '待通知',
  SUCCESS: '成功',
  BANK_RETURNED_FAILED: '失败',
  CANCELLED: '已取消',
};

const STATUS_MATCH: Record<string, string[]> = {
  QUEUED: ['QUEUED'],
  PROCESSING: ['PROCESSING'],
  NOTIFIED: ['PROCESSING'],
  SUCCESS: ['SUCCESS'],
  FAILED: ['BANK_RETURNED_FAILED'],
};

function textIncludes(value: string | null | undefined, keyword: string): boolean {
  return (value || '').toLowerCase().includes(keyword);
}

function rowMatchesFilters(row: PayoutRow, filters: PayoutFilters): boolean {
  if (filters.propertyAddress.trim() && !textIncludes(row.propertyAddress, filters.propertyAddress.trim().toLowerCase())) {
    return false;
  }
  if (filters.transferName.trim() && !textIncludes(row.payeeName, filters.transferName.trim().toLowerCase())) {
    return false;
  }
  if (filters.landlordName.trim() && !textIncludes(row.payeeName, filters.landlordName.trim().toLowerCase())) {
    return false;
  }
  if (filters.bankName.trim() && !textIncludes(row.bankName, filters.bankName.trim().toLowerCase())) {
    return false;
  }
  if (filters.bankAccount.trim() && !textIncludes(row.bankAccountMasked, filters.bankAccount.trim().toLowerCase())) {
    return false;
  }
  if (filters.cardType && row.publicTag !== filters.cardType) return false;
  if (filters.operator.trim() && !textIncludes(row.operatorName, filters.operator.trim().toLowerCase())) return false;
  if (filters.payStatus && !(STATUS_MATCH[filters.payStatus] || []).includes(row.orderStatus)) return false;
  if (filters.batchNo.trim() && !textIncludes(row.batchNo, filters.batchNo.trim().toLowerCase())) return false;
  if (filters.merchantNo.trim() && !textIncludes(row.merchantNo, filters.merchantNo.trim().toLowerCase())) return false;
  const operationDate = (row.createdAt || '').slice(0, 10);
  if (filters.dateFrom && operationDate && operationDate < filters.dateFrom) return false;
  if (filters.dateTo && operationDate && operationDate > filters.dateTo) return false;
  return true;
}

export function PayoutsTabRoot({
  active,
  companyId,
  profileReady,
  canManagePayout,
  stores,
  operators,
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
  const [filters, setFilters] = useState<PayoutFilters>(EMPTY_FILTERS);
  const [moreOpen, setMoreOpen] = useState(false);
  const [detailRow, setDetailRow] = useState<PayoutRow | null>(null);

  useEffect(() => {
    onRegisterReset(() => {
      setFilters(EMPTY_FILTERS);
      setMoreOpen(false);
    });
    return () => onRegisterReset(() => undefined);
  }, [onRegisterReset]);

  const setFilter = <K extends keyof PayoutFilters>(key: K, value: PayoutFilters[K]) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
  };

  const listEnabled = Boolean(profileReady && active && canManagePayout && subTab === 'BILL_BATCH');

  const { data: payouts } = useQuery({
    queryKey: ['finance-payouts', companyId, filters.store],
    enabled: listEnabled,
    queryFn: async () =>
      (
        await apiRequest<PayoutRow[]>(
          `/api/v1/finance/payouts?pageSize=100${filters.store ? `&storeId=${filters.store}` : ''}`,
        )
      ).data,
  });

  const { data: payoutSummary } = useQuery({
    queryKey: ['finance-payout-summary', companyId, filters.store],
    enabled: listEnabled,
    queryFn: async () => {
      const params = new URLSearchParams({ successOnly: 'true' });
      if (filters.store) params.set('storeId', filters.store);
      return (await apiRequest<PayoutSummary>(`/api/v1/finance/payouts/summary?${params.toString()}`)).data;
    },
  });

  const filteredPayouts = useMemo(
    () => (payouts || []).filter((row) => rowMatchesFilters(row, filters)),
    [payouts, filters],
  );

  const pagedPayouts = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredPayouts.slice(start, start + pageSize);
  }, [filteredPayouts, page, pageSize]);

  const downloadExcel = async () => {
    onError(null);
    const today = new Date().toISOString().slice(0, 10);
    try {
      const qs = filters.store ? `?storeId=${encodeURIComponent(filters.store)}` : '';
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
    operators,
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
    filters,
    setFilter,
    moreOpen,
    setMoreOpen,
    pagedPayouts: subTab === 'BILL_BATCH' ? pagedPayouts : [],
    filteredCount: subTab === 'BILL_BATCH' ? filteredPayouts.length : 0,
    payoutSummary,
    downloadExcel,
    openDetail: setDetailRow,
  };

  return (
    <PayoutsTabContext.Provider value={value}>
      {children}
      {active && detailRow ? <PayoutDetailDialog row={detailRow} onClose={() => setDetailRow(null)} /> : null}
    </PayoutsTabContext.Provider>
  );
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

function ToolbarButton({
  children,
  green = false,
  onClick,
}: {
  children: React.ReactNode;
  green?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        green
          ? 'inline-flex h-[32px] items-center gap-1 rounded-[8px] bg-[#1f9d55] px-3 text-[12px] font-medium text-white transition hover:bg-[#188548]'
          : 'mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]'
      }
    >
      {children}
    </button>
  );
}

export function PayoutsTabToolbar() {
  const { active, canManagePayout, subTab, onNotice, downloadExcel } = usePayoutsTabContext();
  if (!active || !canManagePayout) return null;
  return (
    <>
      {subTab === 'FILE_BATCH' ? (
        <ToolbarButton onClick={() => onNotice('文件批量代付导入待采集，本系统暂未接入上传与落库')}>
          <Upload className="h-3.5 w-3.5 text-[#245ce5]" />
          <span>批量代付导入</span>
        </ToolbarButton>
      ) : null}
      <ToolbarButton
        green
        onClick={() => {
          if (subTab === 'FILE_BATCH') {
            onNotice('文件批量代付导出待采集，未生成下载文件');
            return;
          }
          void downloadExcel();
        }}
      >
        <Download className="h-3.5 w-3.5" />
        <span>导出报表</span>
      </ToolbarButton>
      {subTab === 'FILE_BATCH' ? (
        <ToolbarButton onClick={() => onNotice('文件批量代付导入记录待采集')}>
          <span>导入记录</span>
        </ToolbarButton>
      ) : null}
      <ToolbarButton onClick={() => onNotice('批量下载(保存为1份)待采集，未生成下载文件')}>
        <Download className="h-3.5 w-3.5 text-[#245ce5]" />
        <span>批量下载(保存为1份)</span>
      </ToolbarButton>
      <ToolbarButton onClick={() => onNotice('批量下载(自定义勾选)待采集，未生成下载文件')}>
        <Download className="h-3.5 w-3.5 text-[#245ce5]" />
        <span>批量下载(自定义勾选)</span>
      </ToolbarButton>
    </>
  );
}

function FilterText({
  label,
  value,
  onChange,
  width = 'w-36',
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  width?: string;
}) {
  return (
    <label className="flex items-center gap-1 text-[#647189]">
      <span>{label}：</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label}
        className={`h-[28px] ${width} rounded-[6px] border border-[#dce4ec] bg-white px-2.5 text-[12px] focus:border-[#245ce5] focus:outline-none`}
      />
    </label>
  );
}

function FilterSelect({
  label,
  ariaLabel,
  value,
  onChange,
  options,
  width = 'min-w-[116px]',
}: {
  label: string;
  ariaLabel: string;
  value: string;
  onChange: (next: string) => void;
  options: readonly { value: string; label: string }[];
  width?: string;
}) {
  return (
    <div className="flex items-center gap-1 text-[#647189]">
      <span>{label}：</span>
      <MwSelect aria-label={ariaLabel} size="xs" value={value} onChange={(e) => onChange(e.target.value)} className={width}>
        {options.map((option) => (
          <option key={`${option.value}-${option.label}`} value={option.value}>
            {option.label}
          </option>
        ))}
      </MwSelect>
    </div>
  );
}

function PayoutsFilters() {
  const {
    subTab,
    stores,
    operators,
    filters,
    setFilter,
    moreOpen,
    setMoreOpen,
    onPageChange,
    onResetFilters,
  } = usePayoutsTabContext();
  const change = <K extends keyof PayoutFilters>(key: K, value: PayoutFilters[K]) => {
    setFilter(key, value);
    onPageChange(1);
  };
  const isBill = subTab === 'BILL_BATCH';
  return (
    <div className="border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-2.5">
        {isBill ? (
          <FilterSelect
            label="店面"
            ariaLabel="代付店面筛选"
            value={filters.store}
            onChange={(next) => change('store', next)}
            options={[{ value: '', label: '全部' }, ...(stores || []).map((store) => ({ value: store.id, label: store.storeName }))]}
          />
        ) : null}
        <FilterText label="物业地址" value={filters.propertyAddress} onChange={(next) => change('propertyAddress', next)} />
        <FilterText label="转款姓名" value={filters.transferName} onChange={(next) => change('transferName', next)} />
        <FilterText label="银行名称" value={filters.bankName} onChange={(next) => change('bankName', next)} />
        {!isBill ? (
          <FilterText label="银行卡号" value={filters.bankAccount} onChange={(next) => change('bankAccount', next)} />
        ) : null}
        <button
          type="button"
          onClick={() => onPageChange(1)}
          className="mw-btn-primary inline-flex h-[28px] items-center px-3 text-[12px] font-medium"
        >
          搜索
        </button>
        <button
          type="button"
          onClick={() => setMoreOpen(!moreOpen)}
          className="mw-btn-secondary inline-flex h-[28px] items-center px-2.5 text-[12px]"
        >
          {moreOpen ? '收起' : '更多'}
        </button>
        <button
          type="button"
          onClick={onResetFilters}
          className="mw-btn-secondary inline-flex h-[28px] items-center gap-1 px-2.5 text-[12px]"
        >
          <RotateCcw className="h-3 w-3" />
          重置
        </button>
      </div>

      {moreOpen ? (
        <div className="mt-2 flex flex-wrap items-center gap-2.5 border-t border-dashed border-[#e5eaf2] pt-2">
          {isBill ? (
            <FilterText label="房东姓名" value={filters.landlordName} onChange={(next) => change('landlordName', next)} />
          ) : null}
          {isBill ? (
            <FilterText label="银行卡号" value={filters.bankAccount} onChange={(next) => change('bankAccount', next)} />
          ) : null}
          <FilterSelect
            label="卡类型"
            ariaLabel="卡类型筛选"
            value={filters.cardType}
            onChange={(next) => change('cardType', next)}
            options={CARD_TYPE_OPTIONS}
          />
          <FilterSelect
            label="操作人"
            ariaLabel="操作人筛选"
            value={filters.operator}
            onChange={(next) => change('operator', next)}
            options={[{ value: '', label: '请选择' }, ...(operators || []).map((operator) => ({ value: operator.displayName, label: operator.displayName }))]}
            width="min-w-[128px]"
          />
          <FilterSelect
            label="支付状态"
            ariaLabel="支付状态筛选"
            value={filters.payStatus}
            onChange={(next) => change('payStatus', next)}
            options={PAY_STATUS_OPTIONS}
            width="min-w-[128px]"
          />
          <FilterText label="批次号" value={filters.batchNo} onChange={(next) => change('batchNo', next)} />
          <label className="flex items-center gap-1 text-[#647189]">
            <span>操作日期：</span>
            <input
              type="date"
              value={filters.dateFrom}
              onChange={(e) => change('dateFrom', e.target.value)}
              aria-label="操作日期开始"
              className="h-[28px] w-[126px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] focus:border-[#245ce5] focus:outline-none"
            />
            <span>至</span>
            <input
              type="date"
              value={filters.dateTo}
              onChange={(e) => change('dateTo', e.target.value)}
              aria-label="操作日期结束"
              className="h-[28px] w-[126px] rounded-[6px] border border-[#dce4ec] bg-white px-2 text-[12px] focus:border-[#245ce5] focus:outline-none"
            />
          </label>
          <FilterText label="商户号" value={filters.merchantNo} onChange={(next) => change('merchantNo', next)} />
        </div>
      ) : null}
    </div>
  );
}

// 6.1「账单批量代付」原文 17 列：必须保留「店面」；两个「操作日期」表头连续出现，
// 分别展示 createdAt（操作/创建时间）与 actualPaidAt（到账/完成时间）。
// 「支付时间」「批次号」只属于 6.2「文件批量代付」，不得混入本列序。
const BILL_COLUMNS = [
  '店面',
  '物业地址',
  '收款人户名',
  '银行卡号',
  '银行名称',
  '代付金额',
  '收款方承担服务费',
  '应付金额',
  '服务费',
  '实付金额',
  '卡类型',
  '商户号',
  '操作人',
  '操作日期',
  '操作日期',
  '支付状态',
  '操作',
] as const;

// 6.2「文件批量代付」原文 17 列：含「支付时间」「批次号」，没有「店面」。
const FILE_COLUMNS = [
  '物业地址',
  '收款人户名',
  '银行卡号',
  '银行名称',
  '代付金额',
  '收款方承担服务费',
  '应付金额',
  '服务费',
  '实付金额',
  '支付时间',
  '卡类型',
  '操作人',
  '批次号',
  '商户号',
  '操作日期',
  '支付状态',
  '操作',
] as const;

function moneyText(value: string | null | undefined, fallback = '0.00'): string {
  return `${value ?? fallback}元`;
}

function payeeServiceFeeText(value: string | null | undefined): string {
  if (!value || value === '0.00' || value === '0' || value === '0.0') return '--';
  return moneyText(value);
}

function cardTypeText(publicTag: string | undefined): string {
  if (publicTag === 'CORPORATE_PUBLIC') return '对公';
  if (publicTag === 'PRIVATE_PERSON') return '对私';
  return publicTag || '对私';
}

function dateTimeText(value: string | null | undefined): string {
  return (value || '').slice(0, 16).replace('T', ' ') || '—';
}

function isSuccess(row: PayoutRow): boolean {
  return row.orderStatus === 'SUCCESS';
}

function isFailed(row: PayoutRow): boolean {
  return row.orderStatus === 'BANK_RETURNED_FAILED';
}

function RowActions({ row }: { row: PayoutRow }) {
  const { onNotice, openDetail } = usePayoutsTabContext();
  return (
    <div className="flex items-center gap-1.5 text-[12px]">
      <button type="button" onClick={() => openDetail(row)} className="text-[#245ce5] hover:underline">
        查看
      </button>
      <span className="text-[#dce4ec]">|</span>
      <button
        type="button"
        onClick={() => onNotice(`${row.orderNo} 刷新结果待采集，未调用银行或渠道`)}
        className="text-[#245ce5] hover:underline"
      >
        刷新
      </button>
      {isSuccess(row) ? (
        <>
          <span className="text-[#dce4ec]">|</span>
          <button
            type="button"
            onClick={() => onNotice(`${row.orderNo} 下载确认单待采集，未生成文件`)}
            className="text-[#245ce5] hover:underline"
          >
            下载确认单
          </button>
          <span className="text-[#dce4ec]">|</span>
          <button
            type="button"
            onClick={() => onNotice(`${row.orderNo} 查看银行回单待采集，未生成回单`)}
            className="text-[#245ce5] hover:underline"
          >
            查看银行回单
          </button>
        </>
      ) : null}
    </div>
  );
}

function PayoutsTable() {
  const { subTab, pagedPayouts } = usePayoutsTabContext();
  const columns = subTab === 'BILL_BATCH' ? BILL_COLUMNS : FILE_COLUMNS;
  return (
    <div className="mw-saas-sheet-body max-h-[calc(100vh-380px)] overflow-auto">
      <table className="mw-qft-table">
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={`${column}-${index}`}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {pagedPayouts.length === 0 ? (
            <tr>
              <td colSpan={17} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                {subTab === 'BILL_BATCH' ? '暂无匹配的代付流水记录' : '暂无文件批量代付数据'}
              </td>
            </tr>
          ) : (
            pagedPayouts.map((row) => {
              const statusLabel = STATUS_LABELS[row.orderStatus] || row.orderStatus;
              const payable = row.payableAmount ?? row.finalNetAmount ?? row.shouldAmount;
              const serviceFee = row.serviceFee ?? row.platformFee;
              const actual = row.actualAmount ?? row.shouldAmount;
              return (
                <tr key={row.id} className="hover:bg-[#f8fbff]">
                  {subTab === 'BILL_BATCH' ? (
                    <>
                      <td className="px-3 py-2 text-[#4f5368]">{row.storeName || '—'}</td>
                      <td className="px-3 py-2 text-[#4f5368]">{row.propertyAddress || '—'}</td>
                      <td className="px-3 py-2 font-medium text-[#191b2e]">{row.payeeName}</td>
                      <td className="px-3 py-2 font-mono text-[#647189]">{row.bankAccountMasked}</td>
                      <td className="px-3 py-2 text-[#4f5368]">{row.bankName || '—'}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{moneyText(row.billAmount ?? payable)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{payeeServiceFeeText(row.payeeServiceFee)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{moneyText(payable)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{moneyText(serviceFee)}</td>
                      <td className="px-3 py-2 font-mono font-semibold tabular-nums text-[#216c54]">{moneyText(actual)}</td>
                      <td className="px-3 py-2 text-[#4f5368]">{cardTypeText(row.publicTag)}</td>
                      <td className="px-3 py-2 font-mono text-[#647189]">{row.merchantNo || '—'}</td>
                      <td className="px-3 py-2 text-[#4f5368]">{row.operatorName || '—'}</td>
                      <td className="px-3 py-2 font-mono text-[#647189]">{dateTimeText(row.createdAt)}</td>
                      <td className="px-3 py-2 font-mono text-[#647189]">{dateTimeText(row.actualPaidAt)}</td>
                      <td className="px-3 py-2">
                        <span
                          className={
                            isSuccess(row)
                              ? 'rounded border border-[#bfe5d2] bg-[#edf8f2] px-1.5 py-0.5 text-[11px] text-[#216c54]'
                              : isFailed(row)
                                ? 'rounded border border-[#f3c9cb] bg-[#fff6f5] px-1.5 py-0.5 text-[11px] text-[#a43e42]'
                                : 'rounded border border-[#dce4ec] bg-[#f3f6fa] px-1.5 py-0.5 text-[11px] text-[#526077]'
                          }
                        >
                          {statusLabel}
                        </span>
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="px-3 py-2 text-[#4f5368]">{row.propertyAddress || '—'}</td>
                      <td className="px-3 py-2 font-medium text-[#191b2e]">{row.payeeName}</td>
                      <td className="px-3 py-2 font-mono text-[#647189]">{row.bankAccountMasked}</td>
                      <td className="px-3 py-2 text-[#4f5368]">{row.bankName || '—'}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{moneyText(row.billAmount ?? payable)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{payeeServiceFeeText(row.payeeServiceFee)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{moneyText(payable)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums">{moneyText(serviceFee)}</td>
                      <td className="px-3 py-2 font-mono font-semibold tabular-nums text-[#216c54]">{moneyText(actual)}</td>
                      <td className="px-3 py-2 font-mono text-[#647189]">{dateTimeText(row.actualPaidAt)}</td>
                      <td className="px-3 py-2 text-[#4f5368]">{cardTypeText(row.publicTag)}</td>
                      <td className="px-3 py-2 text-[#4f5368]">{row.operatorName || '—'}</td>
                      <td className="px-3 py-2 font-mono text-[#647189]">{row.batchNo || '—'}</td>
                      <td className="px-3 py-2 font-mono text-[#647189]">{row.merchantNo || '—'}</td>
                      <td className="px-3 py-2 font-mono text-[#647189]">{dateTimeText(row.createdAt)}</td>
                      <td className="px-3 py-2">
                        <span
                          className={
                            isSuccess(row)
                              ? 'rounded border border-[#bfe5d2] bg-[#edf8f2] px-1.5 py-0.5 text-[11px] text-[#216c54]'
                              : isFailed(row)
                                ? 'rounded border border-[#f3c9cb] bg-[#fff6f5] px-1.5 py-0.5 text-[11px] text-[#a43e42]'
                                : 'rounded border border-[#dce4ec] bg-[#f3f6fa] px-1.5 py-0.5 text-[11px] text-[#526077]'
                          }
                        >
                          {statusLabel}
                        </span>
                      </td>
                    </>
                  )}
                  <td className="px-3 py-2">
                    <RowActions row={row} />
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

function PayoutSummaryText({ fileBatch = false }: { fileBatch?: boolean }) {
  const { payoutSummary } = usePayoutsTabContext();
  if (fileBatch) {
    return (
      <span data-probe="payout-summary">
        总笔数：笔 | 总账单：元 | 总应付：元(扣服务费元) | 总实付：元(含服务费元) 【注：此处只统计成功的订单】
      </span>
    );
  }
  const count = payoutSummary?.totalCount ?? 0;
  const bill = payoutSummary?.totalBillAmount ?? payoutSummary?.totalFinalNetAmount ?? '0.00';
  const payable = payoutSummary?.totalPayableAmount ?? payoutSummary?.totalFinalNetAmount ?? '0.00';
  const payeeFee = payoutSummary?.totalPayeeServiceFee ?? '0.00';
  const actual = payoutSummary?.totalActualAmount ?? payoutSummary?.totalShouldAmount ?? '0.00';
  const serviceFee = payoutSummary?.totalServiceFee ?? payoutSummary?.totalPlatformFee ?? '0.00';
  return (
    <span data-probe="payout-summary">
      总笔数：{count}笔 | 总账单：{bill}元 | 总应付：{payable}元(扣服务费{payeeFee}元) | 总实付：{actual}元(含服务费{serviceFee}元) 【注：此处只统计成功的订单】
    </span>
  );
}

function PayoutPagination() {
  const { page, pageSize, filteredCount, onPageChange, subTab } = usePayoutsTabContext();
  const [jump, setJump] = useState('');
  const total = subTab === 'BILL_BATCH' ? filteredCount : 0;
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const start = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const end = Math.min(currentPage * pageSize, total);
  const pageNumbers: Array<number | 'ellipsis'> = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i += 1) pageNumbers.push(i);
  } else {
    pageNumbers.push(1);
    if (currentPage > 3) pageNumbers.push('ellipsis');
    const from = Math.max(2, currentPage - 1);
    const to = Math.min(totalPages - 1, currentPage + 1);
    for (let i = from; i <= to; i += 1) pageNumbers.push(i);
    if (currentPage < totalPages - 2) pageNumbers.push('ellipsis');
    pageNumbers.push(totalPages);
  }
  return (
    <div className="shrink-0 border-t border-[#e8eef5] bg-[#fafbfd] px-3.5 py-2 text-[12px] text-[#4f5368]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          当前显示 {start} 到 {end} 条数据，共 {total} 条数据
        </span>
        <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
          <button type="button" disabled={currentPage <= 1} onClick={() => onPageChange(1)} className="px-1 text-[#245ce5] disabled:text-[#b7bfcc]">
            首页
          </button>
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => onPageChange(currentPage - 1)}
            className="px-1 text-[#245ce5] disabled:text-[#b7bfcc]"
          >
            上一页
          </button>
          {pageNumbers.map((item, index) =>
            item === 'ellipsis' ? (
              <span key={`ellipsis-${index}`} className="px-1 text-[#8b8fa3]">
                ...
              </span>
            ) : (
              <button
                key={item}
                type="button"
                onClick={() => onPageChange(item)}
                aria-current={item === currentPage ? 'page' : undefined}
                className={
                  item === currentPage
                    ? 'h-7 min-w-[28px] rounded-[5px] bg-[#245ce5] px-1.5 text-white'
                    : 'h-7 min-w-[28px] rounded-[5px] border border-[#dce4ec] bg-white px-1.5 text-[#4f5368]'
                }
              >
                {item}
              </button>
            ),
          )}
          <button
            type="button"
            disabled={currentPage >= totalPages}
            onClick={() => onPageChange(currentPage + 1)}
            className="px-1 text-[#245ce5] disabled:text-[#b7bfcc]"
          >
            下一页
          </button>
          <button
            type="button"
            disabled={currentPage >= totalPages}
            onClick={() => onPageChange(totalPages)}
            className="px-1 text-[#245ce5] disabled:text-[#b7bfcc]"
          >
            末页
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const next = Number(jump.trim());
              if (Number.isFinite(next) && next >= 1) {
                onPageChange(Math.min(totalPages, Math.floor(next)));
                setJump('');
              }
            }}
            className="flex items-center gap-1"
          >
            <span>到第</span>
            <input
              value={jump}
              onChange={(e) => setJump(e.target.value)}
              aria-label="代付跳转页码"
              className="h-7 w-10 rounded-[5px] border border-[#dce4ec] bg-white px-1 text-center font-mono"
            />
            <span>页</span>
            <button type="submit" className="px-1 text-[#245ce5]">
              确认
            </button>
          </form>
        </div>
      </div>
      <div className="mt-1.5 text-[11.5px] text-[#526077]">
        <PayoutSummaryText fileBatch={subTab === 'FILE_BATCH'} />
      </div>
    </div>
  );
}

export function PayoutsTabPanel() {
  const { active } = usePayoutsTabContext();
  if (!active) return null;
  return (
    <div className="flex flex-1 flex-col">
      <PayoutsFilters />
      <PayoutsTable />
      <PayoutPagination />
    </div>
  );
}

function PayoutDetailDialog({ row, onClose }: { row: PayoutRow; onClose: () => void }) {
  const status = STATUS_LABELS[row.orderStatus] || row.orderStatus;
  const payable = row.payableAmount ?? row.finalNetAmount ?? row.shouldAmount;
  const serviceFee = row.serviceFee ?? row.platformFee;
  const actual = row.actualAmount ?? row.shouldAmount;
  const paidAt = dateTimeText(row.actualPaidAt);
  const operatorAt = dateTimeText(row.createdAt);
  const operatorName = row.operatorName || '—';
  const bankLine = `${row.bankAccountMasked}【${row.bankName || '—'}（卡尾号${row.bankAccountMasked.slice(-4)}）】`;
  const description = `${operatorName}于${paidAt}通过代付向账户名为：${row.payeeName},银行卡号：${row.bankAccountMasked}支付${payable}元,手续费${serviceFee}元,实际支付${actual}元。批次号：${row.batchNo || '—'},订单号：${row.orderNo}`;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#191b2e]/35 p-4">
      <div role="dialog" aria-label="订单详情" className="max-h-[88vh] w-full max-w-2xl overflow-auto rounded-[16px] bg-white p-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#e5eaf2] pb-3">
          <h3 className="text-[16px] font-semibold text-[#191b2e]">订单详情</h3>
          <button type="button" onClick={onClose} className="rounded p-1 text-[12px] text-[#8b8fa3] hover:bg-[#f3f6fa]">
            关闭
          </button>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
          <div>
            <span className="text-[#647189]">订单号：</span>
            <span className="font-mono text-[#191b2e]">{row.orderNo}</span>
          </div>
          <div>
            <span className="text-[#647189]">实付金额：</span>
            <span className="font-mono text-[#216c54]">{moneyText(actual)}</span>
          </div>
          <div>
            <span className="text-[#647189]">批次号：</span>
            <span className="font-mono text-[#191b2e]">{row.batchNo || '—'}</span>
          </div>
          <div>
            <span className="text-[#647189]">支付状态：</span>
            <span>{row.orderStatus === 'SUCCESS' ? '支付成功' : status}</span>
            {row.orderStatus === 'SUCCESS' ? (
              <span className="ml-2 inline-flex h-7 w-7 items-center justify-center rounded-full border border-[#c85a5e] text-[9px] text-[#c85a5e]">
                已付
              </span>
            ) : null}
          </div>
        </div>
        <div className="mt-4 flex items-center justify-between border-b border-[#e5eaf2] pb-1.5 text-[13px] font-semibold text-[#191b2e]">
          <span>订单信息</span>
          <span aria-disabled="true" className="text-[12px] font-normal text-[#8b8fa3]">
            编辑
          </span>
        </div>
        <dl className="mt-2 grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5 text-[12px]">
          <dt className="text-[#647189]">物业地址</dt>
          <dd>{row.propertyAddress || '—'}</dd>
          <dt className="text-[#647189]">转款姓名</dt>
          <dd>{row.payeeName}</dd>
          <dt className="text-[#647189]">银行卡号</dt>
          <dd className="font-mono">{bankLine}</dd>
          <dt className="text-[#647189]">卡类型</dt>
          <dd>{cardTypeText(row.publicTag)}</dd>
          <dt className="text-[#647189]">实付金额</dt>
          <dd className="font-mono">
            {moneyText(actual)}【应付{moneyText(payable)}，服务费{moneyText(serviceFee)}】
          </dd>
          <dt className="text-[#647189]">支付时间</dt>
          <dd className="font-mono">{paidAt}</dd>
          <dt className="text-[#647189]">操作人</dt>
          <dd>{`${operatorName}【${operatorAt}】`}</dd>
          <dt className="text-[#647189]">商户号</dt>
          <dd className="font-mono">{row.merchantNo || '—'}</dd>
          <dt className="text-[#647189]">批次号</dt>
          <dd className="font-mono">{row.batchNo || '—'}</dd>
          <dt className="text-[#647189]">验证手机号</dt>
          <dd>—</dd>
          <dt className="text-[#647189]">流水号</dt>
          <dd className="font-mono">{row.flowSerialNumber || '—'}</dd>
          <dt className="text-[#647189]">代付说明</dt>
          <dd className="leading-5">{description}</dd>
        </dl>
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-3.5 py-1.5 text-[12px]">
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

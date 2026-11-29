'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Plus } from 'lucide-react';
import { QftPagination } from '@/components/qft-pagination';
import { MwSelect } from '@/components/mw-select';
import { QFT_FINANCE_PAGE_SIZE_OPTIONS } from '@/lib/finance-paging';
import { apiDownloadFile, apiRequest } from '@/lib/api';
import { useWorkStores } from '@/lib/work-stores';
import { useAuth } from '@/components/auth-provider';
import {
  PAYABLE_PLAN_KIND_CODES,
  RECEIVABLE_PLAN_KIND_CODES,
  planReasonOptions,
} from '@/lib/income-plan-ui-constants';
import { IncomePlanFormDialog, type IncomePlanFormValues } from './income-plan-form-dialog';
import { IncomePlanHelpDialog } from './income-plan-help-dialog';
import { IncomePlanReportDialog } from './income-plan-report-dialog';

export interface PlanMonthRow {
  month: string;
  receivableTotal: string;
  payableTotal: string;
  settledReceivable: string;
  settledPayable: string;
  openReceivable: string;
  openPayable: string;
  netPlanned: string;
  billCount: number;
}

interface UnrelatedPlanRow {
  id: string;
  storeName: string;
  planTypeLabel: string;
  kindCode: string;
  reasonText: string;
  relatedPartyLabel: string;
  periodCount: number;
  intervalLabel: string;
  totalAmount: string;
  registrarName: string;
  completedAmount: string;
  auditLabel: string;
  remark: string | null;
  canDelete: boolean;
}

interface UnrelatedListApiData {
  items: UnrelatedPlanRow[];
  pagination: { page: number; pageSize: number; total: number };
  summary: { totalAmount: string; completedAmount: string };
}

export interface PlanTabRootProps {
  active: boolean;
  companyId: string | undefined;
  profileReady: boolean;
  canCreateBill: boolean;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onNotice: (message: string) => void;
  onError: (message: string | null) => void;
  children: React.ReactNode;
}

interface PlanTabContextValue extends Omit<PlanTabRootProps, 'children' | 'companyId' | 'profileReady'> {
  housingFilter: string;
  setHousingFilter: (next: string) => void;
  planData: PlanMonthRow[] | undefined;
  downloadExcel: () => Promise<void>;
  unrelatedRows: UnrelatedPlanRow[];
  unrelatedTotal: number;
  unrelatedSummary: { totalAmount: string; completedAmount: string } | undefined;
  refetchUnrelated: () => void;
  filters: UnrelatedFilters;
  setFilters: React.Dispatch<React.SetStateAction<UnrelatedFilters>>;
  openForm: () => void;
  openHelp: () => void;
  openReport: () => void;
  openHousingAddNotice: () => void;
  exportUnrelated: () => Promise<void>;
  canCreateBill: boolean;
}

interface UnrelatedFilters {
  month: string;
  storeId: string;
  planDirection: string;
  keyword: string;
  kindCode: string;
  reasonText: string;
  auditStatus: string;
}

const PlanTabContext = React.createContext<PlanTabContextValue | null>(null);

function usePlanTabContext(): PlanTabContextValue {
  const value = React.useContext(PlanTabContext);
  if (!value) throw new Error('收支计划标签必须放在 PlanTabRoot 内');
  return value;
}

export function PlanTabRoot({
  active,
  companyId,
  profileReady,
  canCreateBill,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  onNotice,
  onError,
  children,
}: PlanTabRootProps) {
  const [housingFilter, setHousingFilter] = useState('false');
  const [filters, setFilters] = useState<UnrelatedFilters>({
    month: '',
    storeId: '',
    planDirection: '',
    keyword: '',
    kindCode: '',
    reasonText: '',
    auditStatus: '',
  });
  const [formOpen, setFormOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [housingAddNoticeOpen, setHousingAddNoticeOpen] = useState(false);
  const queryClient = useQueryClient();
  const { data: stores } = useWorkStores();
  const { profile } = useAuth();

  const { data: planData } = useQuery({
    queryKey: ['finance-plan', companyId, housingFilter],
    enabled: Boolean(profileReady && active && housingFilter === 'true'),
    queryFn: async () =>
      (await apiRequest<PlanMonthRow[]>(`/api/v1/finance/plan?hasHousing=true`)).data,
  });

  const unrelatedQs = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  if (filters.month) unrelatedQs.set('month', filters.month);
  if (filters.storeId) unrelatedQs.set('storeId', filters.storeId);
  if (filters.planDirection) unrelatedQs.set('planDirection', filters.planDirection);
  if (filters.keyword) unrelatedQs.set('keyword', filters.keyword);
  if (filters.kindCode) unrelatedQs.set('kindCode', filters.kindCode);
  if (filters.reasonText) unrelatedQs.set('reasonText', filters.reasonText);
  if (filters.auditStatus) unrelatedQs.set('auditStatus', filters.auditStatus);

  const { data: unrelatedApi, refetch: refetchUnrelated } = useQuery({
    queryKey: ['finance-income-plans', companyId, unrelatedQs.toString()],
    enabled: Boolean(profileReady && active && housingFilter === 'false'),
    queryFn: async () => (await apiRequest<UnrelatedListApiData>(`/api/v1/finance/income-plans?${unrelatedQs}`)).data,
  });

  const unrelatedRows = unrelatedApi?.items ?? [];
  const unrelatedTotal = unrelatedApi?.pagination?.total ?? 0;
  const unrelatedSummary = unrelatedApi?.summary;

  const createMutation = useMutation({
    mutationFn: async (values: IncomePlanFormValues) => {
      await apiRequest('/api/v1/finance/income-plans', {
        method: 'POST',
        body: values,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['finance-income-plans'] });
      onNotice('已生成收支计划');
    },
  });

  const downloadExcel = async () => {
    onError(null);
    const today = new Date().toISOString().slice(0, 10);
    try {
      const fname = await apiDownloadFile(`/api/v1/finance/plan/export?hasHousing=true`, `收支计划汇总_${today}.xlsx`);
      onNotice(`已导出收支计划 Excel：${fname}`);
    } catch (err) {
      onError((err as Error).message || '导出 Excel 失败');
    }
  };

  const exportUnrelated = async () => {
    onError(null);
    const qs = unrelatedQs.toString().replace(/page=\d+&pageSize=\d+&?/, '');
    const today = new Date().toISOString().slice(0, 10);
    try {
      const fname = await apiDownloadFile(`/api/v1/finance/income-plans/export?${qs}`, `与房源无关收支计划_${today}.xlsx`);
      onNotice(`已导出：${fname}`);
    } catch (err) {
      onError((err as Error).message || '导出失败');
    }
  };

  const defaultStoreId = profile?.workContext?.currentWorkStoreId ?? stores?.[0]?.id ?? '';

  const value: PlanTabContextValue = {
    active,
    canCreateBill,
    page,
    pageSize,
    onPageChange,
    onPageSizeChange,
    onNotice,
    onError,
    housingFilter,
    setHousingFilter,
    planData,
    downloadExcel,
    unrelatedRows,
    unrelatedTotal,
    unrelatedSummary,
    refetchUnrelated,
    filters,
    setFilters,
    openForm: () => setFormOpen(true),
    openHelp: () => setHelpOpen(true),
    openReport: () => setReportOpen(true),
    openHousingAddNotice: () => setHousingAddNoticeOpen(true),
    exportUnrelated,
  };

  return (
    <PlanTabContext.Provider value={value}>
      {children}
      <IncomePlanHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <IncomePlanReportDialog
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        onNotice={onNotice}
      />
      {housingAddNoticeOpen && (
        <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/40 p-4">
          <div className="mw-qft-modal w-full max-w-md bg-white p-5 shadow-xl">
            <h2 className="mb-3 text-[15px] font-semibold text-[#191b2e]">系统提示</h2>
            <p className="text-[13px] leading-relaxed text-[#526077]">
              添加与房源有关的计划需到对应的房源下面进行操作
            </p>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                className="mw-btn-secondary h-8 px-4 text-[12px]"
                onClick={() => setHousingAddNoticeOpen(false)}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
      <IncomePlanFormDialog
        open={formOpen}
        defaultStoreId={defaultStoreId}
        stores={stores || []}
        registrarName={profile?.displayName ?? ''}
        onClose={() => setFormOpen(false)}
        onSubmit={async (v) => {
          await createMutation.mutateAsync(v);
        }}
      />
    </PlanTabContext.Provider>
  );
}

export function PlanTabSubTabs() {
  const { active, housingFilter, setHousingFilter, onPageChange } = usePlanTabContext();
  if (!active) return null;
  return (
    <>
      {(
        [
          { id: 'false', label: '与房源无关收支计划' },
          { id: 'true', label: '与房源有关收支计划' },
        ] as const
      ).map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => {
            setHousingFilter(t.id);
            onPageChange(1);
          }}
          className={`relative whitespace-nowrap py-2.5 text-[13px] transition ${
            housingFilter === t.id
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

export function PlanTabToolbar() {
  const {
    active,
    housingFilter,
    canCreateBill,
    downloadExcel,
    openForm,
    openHelp,
    openReport,
    openHousingAddNotice,
    exportUnrelated,
  } = usePlanTabContext();
  if (!active) return null;
  if (housingFilter === 'true') {
    return (
      <>
        {canCreateBill && (
          <button
            type="button"
            onClick={openHousingAddNotice}
            className="mw-btn-primary inline-flex h-[32px] items-center gap-1 px-3 text-[12px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加计划</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => void downloadExcel()}
          className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px]"
        >
          <Download className="h-3.5 w-3.5 text-[#245ce5]" />
          <span>导出计划</span>
        </button>
      </>
    );
  }
  return (
    <>
      {canCreateBill && (
        <button
          type="button"
          onClick={openForm}
          className="mw-btn-primary inline-flex h-[32px] items-center gap-1 px-3 text-[12px] font-medium"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>添加计划</span>
        </button>
      )}
      <button type="button" onClick={openHelp} className="mw-btn-secondary h-[32px] px-2.5 text-[12px]">
        功能说明
      </button>
      <button
        type="button"
        onClick={openReport}
        className="mw-btn-secondary h-[32px] px-2.5 text-[12px]"
      >
        收支计划统计报表
      </button>
      <button
        type="button"
        onClick={() => void exportUnrelated()}
        className="mw-btn-secondary inline-flex h-[32px] items-center gap-1 px-2.5 text-[12px] text-[#216c54]"
      >
        <Download className="h-3.5 w-3.5" />
        <span>导出计划</span>
      </button>
    </>
  );
}

function UnrelatedFiltersRow() {
  const { filters, setFilters, onPageChange } = usePlanTabContext();
  const { data: stores } = useWorkStores();
  const [moreOpen, setMoreOpen] = useState(false);
  const kindOptions =
    filters.planDirection === 'RECEIVABLE'
      ? RECEIVABLE_PLAN_KIND_CODES
      : filters.planDirection === 'PAYABLE'
        ? PAYABLE_PLAN_KIND_CODES
        : [...RECEIVABLE_PLAN_KIND_CODES, ...PAYABLE_PLAN_KIND_CODES];
  const reasonOptions = filters.kindCode
    ? [
        ...planReasonOptions('RECEIVABLE', filters.kindCode),
        ...planReasonOptions('PAYABLE', filters.kindCode),
      ]
    : [];
  return (
    <div className="mb-2 border-b border-[#eef2f7] pb-2 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="month"
          aria-label="月份"
          className="mw-input h-8"
          value={filters.month}
          onChange={(e) => {
            setFilters((f) => ({ ...f, month: e.target.value }));
            onPageChange(1);
          }}
        />
        <MwSelect
          aria-label="店面"
          value={filters.storeId}
          onChange={(e) => {
            setFilters((f) => ({ ...f, storeId: e.target.value }));
            onPageChange(1);
          }}
          options={[
            { value: '', label: '请选择' },
            ...(stores || []).map((s) => ({ value: s.id, label: s.storeName })),
          ]}
        />
        <MwSelect
          aria-label="计划类型"
          value={filters.planDirection}
          onChange={(e) => {
            const planDirection = e.target.value;
            setFilters((f) => ({ ...f, planDirection, kindCode: '', reasonText: '' }));
            onPageChange(1);
          }}
          options={[
            { value: '', label: '全部' },
            { value: 'PAYABLE', label: '应支' },
            { value: 'RECEIVABLE', label: '应收' },
          ]}
        />
        <input
          aria-label="搜索"
          className="mw-input h-8 min-w-[140px]"
          placeholder="搜索"
          value={filters.keyword}
          onChange={(e) => setFilters((f) => ({ ...f, keyword: e.target.value }))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onPageChange(1);
          }}
        />
        <button
          type="button"
          onClick={() => onPageChange(1)}
          className="mw-btn-secondary h-8 px-3 text-[12px]"
        >
          搜索
        </button>
        <button
          type="button"
          onClick={() => setMoreOpen((value) => !value)}
          className="mw-btn-secondary h-8 px-3 text-[12px]"
        >
          {moreOpen ? '收起' : '更多'}
        </button>
      </div>
      {moreOpen && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <MwSelect
            aria-label="款项种类"
            value={filters.kindCode}
            onChange={(e) => {
              const kindCode = e.target.value;
              setFilters((f) => ({ ...f, kindCode, reasonText: '' }));
              onPageChange(1);
            }}
            options={[
              { value: '', label: '请选择' },
              ...kindOptions.map((kind) => ({ value: kind, label: kind })),
            ]}
          />
          <MwSelect
            aria-label="款项原因"
            value={filters.reasonText}
            onChange={(e) => {
              setFilters((f) => ({ ...f, reasonText: e.target.value }));
              onPageChange(1);
            }}
            options={[
              { value: '', label: '请选择' },
              ...reasonOptions.map((reason) => ({ value: reason, label: reason })),
            ]}
            disabled={reasonOptions.length === 0}
          />
          <MwSelect
            aria-label="审核状态"
            value={filters.auditStatus}
            onChange={(e) => {
              setFilters((f) => ({ ...f, auditStatus: e.target.value }));
              onPageChange(1);
            }}
            options={[
              { value: '', label: '请选择' },
              { value: 'PENDING', label: '未审核' },
              { value: 'APPROVED', label: '已审核' },
              { value: 'REJECTED', label: '驳回' },
            ]}
          />
        </div>
      )}
    </div>
  );
}

export function PlanTabPanel() {
  const {
    active,
    housingFilter,
    planData,
    page,
    pageSize,
    onPageChange,
    onPageSizeChange,
    unrelatedRows,
    unrelatedTotal,
    unrelatedSummary,
    refetchUnrelated,
    canCreateBill,
    onError,
  } = usePlanTabContext();

  if (!active) return null;

  if (housingFilter === 'true') {
    const rows = planData || [];
    return (
      <div className="flex flex-1 flex-col">
        <div className="mw-saas-sheet-body max-h-[calc(100vh-300px)] overflow-auto">
          <table className="mw-qft-table">
            <thead>
              <tr>
                <th>账期月份</th>
                <th>关联账单数</th>
                <th>计划应收总额</th>
                <th>已收金额</th>
                <th>未收金额</th>
                <th>计划应付总额</th>
                <th>已付金额</th>
                <th>未付金额</th>
                <th>当期净现金流预算</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                    暂无收支计划数据
                  </td>
                </tr>
              ) : (
                rows.slice((page - 1) * pageSize, page * pageSize).map((m) => (
                  <tr key={m.month} className="hover:bg-[#f8fbff]">
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono font-semibold text-[#191b2e]">{m.month}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#647189] tabular-nums">{m.billCount} 笔</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#216c54] tabular-nums">¥{m.receivableTotal}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#4f5368] tabular-nums">¥{m.settledReceivable}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#a43e42] tabular-nums">¥{m.openReceivable}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#9a5b10] tabular-nums">¥{m.payableTotal}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#4f5368] tabular-nums">¥{m.settledPayable}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[#9a5b10] tabular-nums">¥{m.openPayable}</td>
                    <td
                      className={`whitespace-nowrap px-4 py-2.5 font-mono font-semibold tabular-nums ${
                        Number(m.netPlanned) >= 0 ? 'text-[#245ce5]' : 'text-[#a43e42]'
                      }`}
                    >
                      ¥{m.netPlanned}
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
          total={rows.length}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
        />
      </div>
    );
  }

  const rows = unrelatedRows;
  const total = unrelatedTotal;
  const summary = unrelatedSummary;

  const handleDelete = async (id: string) => {
    onError(null);
    try {
      await apiRequest(`/api/v1/finance/income-plans/${id}`, { method: 'DELETE' });
      await refetchUnrelated();
    } catch (e) {
      onError((e as Error).message);
    }
  };

  return (
    <div className="flex flex-1 flex-col">
      <UnrelatedFiltersRow />
      <div className="mw-saas-sheet-body max-h-[calc(100vh-300px)] overflow-auto">
        <table className="mw-qft-table">
          <thead>
            <tr>
              <th>店面</th>
              <th>计划类型</th>
              <th>款项种类</th>
              <th>款项原因</th>
              <th>款项关联人</th>
              <th>合计期数</th>
              <th>缴费间隔</th>
              <th>计划总金额</th>
              <th>录入人员</th>
              <th>已完成金额</th>
              <th>审核</th>
              <th>备注</th>
              <th>其他操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={13} className="px-4 py-12 text-center text-[12.5px] text-[#8b8fa3]">
                  列表中无数据存在！
                </td>
              </tr>
            ) : (
              rows.map((m) => (
                <tr key={m.id} className="hover:bg-[#f8fbff]">
                  <td className="px-4 py-2.5">{m.storeName}</td>
                  <td className="px-4 py-2.5">{m.planTypeLabel}</td>
                  <td className="px-4 py-2.5">{m.kindCode}</td>
                  <td className="px-4 py-2.5">{m.reasonText}</td>
                  <td className="px-4 py-2.5">{m.relatedPartyLabel}</td>
                  <td className="px-4 py-2.5 tabular-nums">{m.periodCount}</td>
                  <td className="px-4 py-2.5">{m.intervalLabel}</td>
                  <td className="px-4 py-2.5 font-mono tabular-nums">{m.totalAmount}</td>
                  <td className="px-4 py-2.5">{m.registrarName}</td>
                  <td className="px-4 py-2.5 font-mono tabular-nums">{m.completedAmount}</td>
                  <td className="px-4 py-2.5">{m.auditLabel}</td>
                  <td className="px-4 py-2.5">{m.remark ?? ''}</td>
                  <td className="px-4 py-2.5">
                    {canCreateBill && m.canDelete && (
                      <button type="button" className="text-[#245ce5] hover:underline" onClick={() => void handleDelete(m.id)}>
                        删除
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {summary && (
        <div className="border-t border-[#eef2f7] bg-[#f8fbff] px-4 py-2 text-[12px] text-[#526077]">
          计划总金额汇总：{summary.totalAmount}　已完成金额汇总：{summary.completedAmount}
        </div>
      )}
      <QftPagination
        page={page}
        pageSize={pageSize}
        pageSizeOptions={QFT_FINANCE_PAGE_SIZE_OPTIONS}
        total={total}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    </div>
  );
}

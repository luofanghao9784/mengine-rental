'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Plus } from 'lucide-react';
import { QftPagination } from '@/components/qft-pagination';
import { QFT_FINANCE_PAGE_SIZE_OPTIONS } from '@/lib/finance-paging';
import { apiDownloadFile, apiRequest } from '@/lib/api';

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

export interface PlanTabRootProps {
  active: boolean;
  companyId: string | undefined;
  profileReady: boolean;
  canCreateBill: boolean;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onAddPlan: () => void;
  onNotice: (message: string) => void;
  onError: (message: string | null) => void;
  children: React.ReactNode;
}

interface PlanTabContextValue extends Omit<PlanTabRootProps, 'children' | 'companyId' | 'profileReady'> {
  housingFilter: string;
  setHousingFilter: (next: string) => void;
  planData: PlanMonthRow[] | undefined;
  downloadExcel: () => Promise<void>;
}

const PlanTabContext = React.createContext<PlanTabContextValue | null>(null);

function usePlanTabContext(): PlanTabContextValue {
  const value = React.useContext(PlanTabContext);
  if (!value) throw new Error('收支计划标签必须放在 PlanTabRoot 内');
  return value;
}

/** 切走标签时保持挂载，房源筛选与改前页面内 useState 一样保留。 */
export function PlanTabRoot({
  active,
  companyId,
  profileReady,
  canCreateBill,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  onAddPlan,
  onNotice,
  onError,
  children,
}: PlanTabRootProps) {
  const [housingFilter, setHousingFilter] = useState('true');

  const { data: planData } = useQuery({
    queryKey: ['finance-plan', companyId, housingFilter],
    enabled: Boolean(profileReady && active),
    queryFn: async () =>
      (
        await apiRequest<PlanMonthRow[]>(
          `/api/v1/finance/plan${housingFilter ? `?hasHousing=${housingFilter}` : ''}`,
        )
      ).data,
  });

  const downloadExcel = async () => {
    onError(null);
    const today = new Date().toISOString().slice(0, 10);
    try {
      const qs = housingFilter ? `?hasHousing=${encodeURIComponent(housingFilter)}` : '';
      const fname = await apiDownloadFile(`/api/v1/finance/plan/export${qs}`, `收支计划汇总_${today}.xlsx`);
      onNotice(`已导出收支计划 Excel：${fname}`);
    } catch (err) {
      onError((err as Error).message || '导出 Excel 失败');
    }
  };

  const value: PlanTabContextValue = {
    active,
    canCreateBill,
    page,
    pageSize,
    onPageChange,
    onPageSizeChange,
    onAddPlan,
    onNotice,
    onError,
    housingFilter,
    setHousingFilter,
    planData,
    downloadExcel,
  };

  return <PlanTabContext.Provider value={value}>{children}</PlanTabContext.Provider>;
}

export function PlanTabSubTabs() {
  const { active, housingFilter, setHousingFilter, onPageChange } = usePlanTabContext();
  if (!active) return null;
  return (
    <>
      {(
        [
          { id: 'true', label: '与房源有关收支计划' },
          { id: 'false', label: '与房源无关收支计划' },
          { id: '', label: '全部计划' },
        ]
      ).map((t) => (
        <button
          key={t.id || 'all'}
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
  const { active, canCreateBill, onAddPlan, downloadExcel } = usePlanTabContext();
  if (!active) return null;
  return (
    <>
      {canCreateBill && (
        <button
          type="button"
          onClick={onAddPlan}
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

export function PlanTabPanel() {
  const { active, planData, page, pageSize, onPageChange, onPageSizeChange } = usePlanTabContext();
  if (!active) return null;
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

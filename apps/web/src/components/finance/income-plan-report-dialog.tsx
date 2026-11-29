'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { apiRequest } from '@/lib/api';
import { useWorkStores } from '@/lib/work-stores';
import {
  PAYABLE_PLAN_KIND_CODES,
  RECEIVABLE_PLAN_KIND_CODES,
  formatPlanReportAmount,
  planReasonOptions,
} from '@/lib/income-plan-ui-constants';

type ReportDirection = 'RECEIVABLE' | 'PAYABLE';
type ReportTabKey =
  | 'housing-receivable'
  | 'housing-payable'
  | 'unrelated-receivable'
  | 'unrelated-payable';

interface ReportTab {
  key: ReportTabKey;
  label: string;
  hasHousing: boolean;
  direction: ReportDirection;
}

export const REPORT_TABS: readonly ReportTab[] = [
  { key: 'housing-receivable', label: '与房源有关的应收计划报表', hasHousing: true, direction: 'RECEIVABLE' },
  { key: 'housing-payable', label: '与房源有关的应支计划报表', hasHousing: true, direction: 'PAYABLE' },
  { key: 'unrelated-receivable', label: '与房源无关的应收计划报表', hasHousing: false, direction: 'RECEIVABLE' },
  { key: 'unrelated-payable', label: '与房源无关的应支计划报表', hasHousing: false, direction: 'PAYABLE' },
];

interface ReportFilters {
  statisticsMode: string;
  month: string;
  storeId: string;
  group: string;
  status: 'UNPAID' | 'PAID';
  businessType: string;
  areaName: string;
  propertyAddress: string;
  doorNumber: string;
  dateFrom: string;
  dateTo: string;
  kindCode: string;
  reasonText: string;
}

interface ReportTotalsResponse {
  summary: { totalAmount: string; completedAmount: string };
}

function makeInitialFilters(): ReportFilters {
  return {
    statisticsMode: '',
    month: '',
    storeId: '',
    group: '',
    status: 'UNPAID',
    businessType: '',
    areaName: '',
    propertyAddress: '',
    doorNumber: '',
    dateFrom: '',
    dateTo: '',
    kindCode: '',
    reasonText: '',
  };
}

export function IncomePlanReportDialog({
  open,
  onClose,
  onNotice,
}: {
  open: boolean;
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  const [activeKey, setActiveKey] = useState<ReportTabKey>('housing-receivable');
  const [filtersByTab, setFiltersByTab] = useState<Record<ReportTabKey, ReportFilters>>(() => ({
    'housing-receivable': makeInitialFilters(),
    'housing-payable': makeInitialFilters(),
    'unrelated-receivable': makeInitialFilters(),
    'unrelated-payable': makeInitialFilters(),
  }));
  const { data: stores } = useWorkStores();

  const tab = REPORT_TABS.find((item) => item.key === activeKey) ?? REPORT_TABS[0];
  const filters = filtersByTab[tab.key];

  const updateFilters = (patch: Partial<ReportFilters>) => {
    setFiltersByTab((prev) => ({ ...prev, [tab.key]: { ...prev[tab.key], ...patch } }));
  };

  const queryString = useMemo(() => {
    const params = new URLSearchParams({
      page: '1',
      pageSize: '1',
      hasHousing: String(tab.hasHousing),
      planDirection: tab.direction,
      auditStatus: 'APPROVED',
      periodStatus: filters.status,
    });
    if (filters.month) params.set('month', filters.month);
    if (filters.storeId) params.set('storeId', filters.storeId);
    if (tab.hasHousing) {
      if (filters.businessType) params.set('businessType', filters.businessType);
      if (filters.areaName) params.set('areaName', filters.areaName);
      if (filters.propertyAddress) params.set('propertyAddress', filters.propertyAddress);
      if (filters.doorNumber) params.set('doorNumber', filters.doorNumber);
      if (filters.dateFrom) params.set('dueDateFrom', filters.dateFrom);
      if (filters.dateTo) params.set('dueDateTo', filters.dateTo);
    } else {
      if (filters.kindCode) params.set('kindCode', filters.kindCode);
      if (filters.reasonText) params.set('reasonText', filters.reasonText);
    }
    return params.toString();
  }, [tab, filters]);

  const { data, isError } = useQuery({
    queryKey: ['income-plan-report', tab.key, queryString],
    enabled: open,
    queryFn: async () =>
      (await apiRequest<ReportTotalsResponse>(`/api/v1/finance/income-plans?${queryString}`)).data,
  });

  const totalAmount = formatPlanReportAmount(data?.summary?.totalAmount);
  const completedAmount = formatPlanReportAmount(data?.summary?.completedAmount);
  const totalLabel = tab.direction === 'RECEIVABLE' ? '应收总额' : '应付总额';
  const completedLabel = tab.direction === 'RECEIVABLE' ? '实收总额' : '实付总额';
  const showYuan = (value: string) => (value === '***' ? value : `${value}元`);
  const bottomText = `${totalLabel}：${showYuan(totalAmount)} | ${completedLabel}：${showYuan(completedAmount)}`;
  const statusOptions =
    tab.direction === 'RECEIVABLE'
      ? [
          { value: 'UNPAID', label: '未收' },
          { value: 'PAID', label: '已收完' },
        ]
      : [
          { value: 'UNPAID', label: '未付' },
          { value: 'PAID', label: '已付完' },
        ];
  const kindOptions = tab.direction === 'RECEIVABLE' ? RECEIVABLE_PLAN_KIND_CODES : PAYABLE_PLAN_KIND_CODES;
  const reasonOptions = planReasonOptions(tab.direction, filters.kindCode);
  const isHousing = tab.hasHousing;

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/40 p-4">
      <div className="mw-qft-modal flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden bg-white shadow-xl">
        <div className="border-b border-[#e5eaf2] px-5 py-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[15px] font-semibold text-[#191b2e]">收支计划统计报表</h2>
            <button type="button" className="mw-btn-secondary h-8 px-4 text-[12px]" onClick={onClose}>
              关闭
            </button>
          </div>
          <div className="mw-no-scrollbar mt-2 flex gap-4 overflow-x-auto text-[13px]">
            {REPORT_TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveKey(item.key)}
                className={`whitespace-nowrap pb-1 ${
                  item.key === tab.key
                    ? 'border-b-2 border-[#245ce5] font-semibold text-[#245ce5]'
                    : 'text-[#526077] hover:text-[#191b2e]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3 border-b border-[#eef2f7] px-5 py-3 text-[12px]">
          <label className="block">
            统计方式
            <MwSelect
              aria-label="统计方式"
              value={filters.statisticsMode}
              onChange={(e) => updateFilters({ statisticsMode: e.target.value })}
              options={[{ value: '', label: '请选择' }]}
            />
          </label>
          <label className="block">
            统计月份
            <input
              type="month"
              aria-label="统计月份"
              className="mw-input mt-1 h-8"
              value={filters.month}
              onChange={(e) => updateFilters({ month: e.target.value })}
            />
          </label>
          <label className="block">
            店面
            <MwSelect
              aria-label="店面"
              value={filters.storeId}
              onChange={(e) => updateFilters({ storeId: e.target.value })}
              options={[
                { value: '', label: '请选择' },
                ...(stores || []).map((s) => ({ value: s.id, label: s.storeName })),
              ]}
            />
          </label>
          {isHousing ? (
            <>
              <label className="block">
                分组
                <MwSelect
                  aria-label="分组"
                  value={filters.group}
                  onChange={(e) => updateFilters({ group: e.target.value })}
                  options={[{ value: '', label: '请选择' }]}
                />
              </label>
              <label className="block">
                {tab.direction === 'RECEIVABLE' ? '收款状态' : '付款状态'}
                <MwSelect
                  aria-label={tab.direction === 'RECEIVABLE' ? '收款状态' : '付款状态'}
                  value={filters.status}
                  onChange={(e) => updateFilters({ status: e.target.value as 'UNPAID' | 'PAID' })}
                  options={statusOptions}
                />
              </label>
              <label className="block">
                业务类型
                <MwSelect
                  aria-label="业务类型"
                  value={filters.businessType}
                  onChange={(e) => updateFilters({ businessType: e.target.value })}
                  options={[
                    { value: '', label: '请选择' },
                    { value: 'CENTRALIZED', label: '集中整租' },
                    { value: 'WHOLE', label: '整租' },
                    { value: 'JOINT', label: '合租' },
                    { value: 'OTHER', label: '其他' },
                  ]}
                />
              </label>
              <label className="block">
                区域
                <input
                  aria-label="区域"
                  className="mw-input mt-1 h-8"
                  placeholder="请选择"
                  value={filters.areaName}
                  onChange={(e) => updateFilters({ areaName: e.target.value })}
                />
              </label>
              <label className="block">
                物业地址
                <input
                  aria-label="物业地址"
                  className="mw-input mt-1 h-8"
                  placeholder="请输入"
                  value={filters.propertyAddress}
                  onChange={(e) => updateFilters({ propertyAddress: e.target.value })}
                />
              </label>
              <label className="block">
                时间段(至)
                <span className="flex items-center gap-1">
                  <input
                    type="date"
                    aria-label="时间段开始"
                    className="mw-input h-8"
                    value={filters.dateFrom}
                    onChange={(e) => updateFilters({ dateFrom: e.target.value })}
                  />
                  <span>至</span>
                  <input
                    type="date"
                    aria-label="时间段结束"
                    className="mw-input h-8"
                    value={filters.dateTo}
                    onChange={(e) => updateFilters({ dateTo: e.target.value })}
                  />
                </span>
              </label>
              <label className="block">
                门牌号
                <input
                  aria-label="门牌号"
                  className="mw-input mt-1 h-8"
                  placeholder="请输入"
                  value={filters.doorNumber}
                  onChange={(e) => updateFilters({ doorNumber: e.target.value })}
                />
              </label>
            </>
          ) : (
            <>
              <label className="block">
                {tab.direction === 'RECEIVABLE' ? '收款状态' : '付款状态'}
                <MwSelect
                  aria-label={tab.direction === 'RECEIVABLE' ? '收款状态' : '付款状态'}
                  value={filters.status}
                  onChange={(e) => updateFilters({ status: e.target.value as 'UNPAID' | 'PAID' })}
                  options={statusOptions}
                />
              </label>
              <label className="block">
                款项种类
                <MwSelect
                  aria-label="款项种类"
                  value={filters.kindCode}
                  onChange={(e) => updateFilters({ kindCode: e.target.value, reasonText: '' })}
                  options={[
                    { value: '', label: '请选择' },
                    ...kindOptions.map((kind) => ({ value: kind, label: kind })),
                  ]}
                />
              </label>
              <label className="block">
                款项原因
                <MwSelect
                  aria-label="款项原因"
                  value={filters.reasonText}
                  onChange={(e) => updateFilters({ reasonText: e.target.value })}
                  options={[
                    { value: '', label: '请选择' },
                    ...reasonOptions.map((reason) => ({ value: reason, label: reason })),
                  ]}
                  disabled={reasonOptions.length === 0}
                />
              </label>
              <label className="block">
                时间段(至)
                <span className="flex items-center gap-1">
                  <input
                    type="date"
                    aria-label="时间段开始"
                    className="mw-input h-8"
                    value={filters.dateFrom}
                    onChange={(e) => updateFilters({ dateFrom: e.target.value })}
                  />
                  <span>至</span>
                  <input
                    type="date"
                    aria-label="时间段结束"
                    className="mw-input h-8"
                    value={filters.dateTo}
                    onChange={(e) => updateFilters({ dateTo: e.target.value })}
                  />
                </span>
              </label>
            </>
          )}
          <button
            type="button"
            onClick={() => onNotice('收支计划统计报表导出待采集')}
            className="mw-btn-secondary inline-flex h-8 items-center gap-1 px-2.5 text-[12px] text-[#216c54]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>导出报表</span>
          </button>
        </div>

        <div className="min-h-[180px] flex-1 px-5 py-4 text-[12px] text-[#8b8fa3]">
          {isError ? '报表数据加载失败' : '报表表格列名待采集。'}
        </div>

        <div className="border-t border-[#eef2f7] bg-[#f8fbff] px-4 py-2 text-[12px] text-[#526077]">
          {bottomText}
        </div>
      </div>
    </div>
  );
}

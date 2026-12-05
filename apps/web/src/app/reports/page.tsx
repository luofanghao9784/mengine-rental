'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { REDACTED_MONEY } from '@mengine/domain-rules/redacted-money';
import {
  BarChart3,
  Building2,
  Download,
  FileText,
  LogOut,
  RotateCcw,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/components/auth-provider';
import { MwSelect } from '@/components/mw-select';
import { apiRequest } from '@/lib/api';
import { exportToCsv } from '@/lib/csv-export';
import { BUSINESS_TYPE_LABELS, CHECKOUT_TYPE_LABELS, RENT_TYPE_LABELS } from '@/lib/labels';

function formatReportAmount(amount = '0.00'): string {
  return amount === REDACTED_MONEY ? amount : `¥${amount}`;
}

interface ReportsSummaryPayload {
  filters: {
    startDate: string | null;
    endDate: string | null;
    storeId: string | null;
    businessType: string | null;
    salesmanMemberId: string | null;
  };
  filterOptions?: {
    stores: Array<{ id: string; storeName: string }>;
    salesmen: Array<{ id: string; displayName: string; storeName: string }>;
  };
  operationByStore: Array<{
    storeName: string;
    businessType: string;
    totalRooms: number;
    leasedRooms: number;
    vacantRooms: number;
    monthlyRentTotal: string;
    occupancyRate: number;
  }>;
  performanceBySalesman: Array<{
    salesmanName: string;
    storeName: string;
    tenantDeals: number;
    landlordDeals: number;
    activeMonthlyVolume: string;
  }>;
  financeSummary: {
    receivableTotal: string;
    receivableSettled: string;
    receivableDebt: string;
    payableTotal: string;
    payableSettled: string;
    payableDebt: string;
    validFlowCount: number;
    payoutSuccessNetTotal: string;
    payoutFeeTotal: string;
  };
  checkoutStats: {
    totalCheckouts: number;
    recentCheckouts: Array<{
      id: string;
      contractNo: string;
      rentType: string;
      counterpartyName: string;
      propertyAddress: string;
      rentPrice: string;
      checkoutAt: string | null;
      checkoutTypeCode: string | null;
    }>;
  };
}

interface OperationAnalyticsPayload {
  liability: {
    summary: {
      tenantDepositHeld: string;
      earnestHeld: string;
      payableDebt: string;
      landlordDepositPaid: string;
      netLiability: string;
    };
    byStore: Array<{
      storeId: string;
      storeName: string;
      activeTenantContracts: number;
      tenantDepositHeld: string;
      earnestHeld: string;
      payableDebt: string;
      landlordDepositPaid: string;
      netLiability: string;
    }>;
  };
  rentSpread: {
    summary: {
      housingCount: number;
      totalLandlordCost: string;
      totalTenantRevenue: string;
      totalPotentialRevenue: string;
      totalMonthlySpread: string;
      avgGrossMarginPct: number;
    };
    items: Array<{
      housingId: string;
      houseCode: string;
      communityName: string;
      doorNumber: string;
      storeName: string;
      businessType: string;
      roomCount: number;
      leasedCount: number;
      hasLandlordContract: boolean;
      landlordCost: string;
      tenantRevenue: string;
      potentialRevenue: string;
      monthlySpread: string;
      potentialSpread: string;
      grossMarginPct: number;
    }>;
  };
  vacancy: {
    summary: {
      totalRooms: number;
      leasedRooms: number;
      vacantRooms: number;
      reservedRooms: number;
      vacancyRate: number;
      avgVacantDays: number | null;
      totalVacantMonthlyLoss: string;
      totalVacantEstimatedLoss: string;
    };
    buckets: Array<{ key: string; label: string; count: number; monthlyRentLoss: string }>;
    byStore: Array<{
      storeId: string;
      storeName: string;
      totalRooms: number;
      vacantRooms: number;
      vacancyRate: number;
      avgVacantDays: number | null;
      monthlyRentLoss: string;
    }>;
    topVacantRooms: Array<{
      roomId: string;
      houseCode: string;
      roomNumber: string;
      communityName: string;
      storeName: string;
      businessType: string;
      vacantDays: number | null;
      cumulativeVacantDays: number;
      pricingAmount: string;
      estimatedLoss: string;
    }>;
  };
  residualValue: {
    summary: {
      activeContractCount: number;
      tenantContractCount: number;
      landlordContractCount: number;
      tenantResidualTotal: string;
      landlordResidualCostTotal: string;
      netResidualValue: string;
    };
    contracts: Array<{
      contractId: string;
      contractNo: string;
      rentType: string;
      businessType: string;
      counterpartyName: string;
      propertyAddress: string;
      rentPrice: string;
      contractStart: string;
      contractEnd: string;
      remainingDays: number;
      remainingValue: string;
      unpaidBillDebt: string;
    }>;
  };
}

type MainTab = 'operation' | 'performance' | 'finance' | 'checkout';
type OpSubTab = 'overview' | 'liability' | 'rentSpread' | 'vacancy' | 'residualValue';

function ReportsContent() {
  const { profile } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();

  const rawTab = searchParams.get('tab') || 'operation';
  const urlTab: MainTab =
    rawTab === 'performance' || rawTab === 'finance' || rawTab === 'checkout' ? rawTab : 'operation';
  const [tab, setTab] = useState<MainTab>(urlTab);
  const [opSubTab, setOpSubTab] = useState<OpSubTab>('overview');

  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [storeId, setStoreId] = useState('');
  const [businessType, setBusinessType] = useState('');
  const [salesmanMemberId, setSalesmanMemberId] = useState('');
  const [keyword, setKeyword] = useState('');

  useEffect(() => {
    setTab(urlTab);
  }, [urlTab]);

  const summaryParams = new URLSearchParams();
  if (startDate) summaryParams.set('startDate', startDate);
  if (endDate) summaryParams.set('endDate', endDate);
  if (storeId) summaryParams.set('storeId', storeId);
  if (businessType) summaryParams.set('businessType', businessType);
  if (salesmanMemberId) summaryParams.set('salesmanMemberId', salesmanMemberId);

  const analyticsParams = new URLSearchParams();
  if (storeId) analyticsParams.set('storeId', storeId);
  if (businessType) analyticsParams.set('businessType', businessType);
  if (keyword.trim()) analyticsParams.set('keyword', keyword.trim());

  const { data: report } = useQuery({
    queryKey: ['reports-summary', profile?.companyId, startDate, endDate, storeId, businessType, salesmanMemberId],
    enabled: Boolean(profile),
    queryFn: async () =>
      (await apiRequest<ReportsSummaryPayload>(`/api/v1/reports/summary?${summaryParams.toString()}`)).data,
  });

  const { data: analytics } = useQuery({
    queryKey: ['reports-operation-analytics', profile?.companyId, storeId, businessType, keyword],
    enabled: Boolean(profile && tab === 'operation'),
    queryFn: async () =>
      (await apiRequest<OperationAnalyticsPayload>(`/api/v1/reports/operation-analytics?${analyticsParams.toString()}`)).data,
  });

  const switchTab = (next: MainTab) => {
    setTab(next);
    router.replace(`/reports?tab=${next}`);
  };

  const resetFilters = () => {
    setStartDate('');
    setEndDate('');
    setStoreId('');
    setBusinessType('');
    setSalesmanMemberId('');
    setKeyword('');
  };

  const handleExportCurrent = () => {
    const today = new Date().toISOString().slice(0, 10);
    if (tab === 'performance' && report) {
      exportToCsv(
        `业绩报表_${today}`,
        ['业务人员', '归属门店', '出房签单', '收房签单', '履约月租总额'],
        report.performanceBySalesman.map((r) => [r.salesmanName, r.storeName, r.tenantDeals, r.landlordDeals, r.activeMonthlyVolume]),
      );
      return;
    }
    if (tab === 'finance' && report) {
      const f = report.financeSummary;
      exportToCsv(
        `财务收支报表_${today}`,
        ['指标项', '金额/数量'],
        [
          ['应收合计', f.receivableTotal],
          ['已收核销', f.receivableSettled],
          ['待收净欠', f.receivableDebt],
          ['应付合计', f.payableTotal],
          ['已付实出', f.payableSettled],
          ['待付净额', f.payableDebt],
          ['有效非红冲流水笔数', f.validFlowCount],
          ['代付到账净额', f.payoutSuccessNetTotal],
          ['累计通道手续费', f.payoutFeeTotal],
        ],
      );
      return;
    }
    if (tab === 'checkout' && report) {
      exportToCsv(
        `退房清算报表_${today}`,
        ['合同编号', '物业地址', '签约对象', '月租金', '退房日期', '退房类型'],
        report.checkoutStats.recentCheckouts.map((c) => [
          c.contractNo,
          c.propertyAddress,
          c.counterpartyName,
          c.rentPrice,
          c.checkoutAt || '',
          CHECKOUT_TYPE_LABELS[c.checkoutTypeCode || 'normal_expire'] || c.checkoutTypeCode || '正常到期退房',
        ]),
      );
      return;
    }

    if (opSubTab === 'liability' && analytics) {
      exportToCsv(
        `负债统计报表_${today}`,
        ['门店', '在履约租客合同', '在租押金留存', '定金留存', '应付待付欠款', '付房东押金(可抵)', '净负债合计'],
        analytics.liability.byStore.map((s) => [
          s.storeName,
          s.activeTenantContracts,
          s.tenantDepositHeld,
          s.earnestHeld,
          s.payableDebt,
          s.landlordDepositPaid,
          s.netLiability,
        ]),
      );
      return;
    }
    if (opSubTab === 'rentSpread' && analytics) {
      exportToCsv(
        `租差统计报表_${today}`,
        ['房源编号', '小区门牌', '门店', '业态', '在租/总间数', '拿房月成本', '在租月营收', '预期满租营收', '月租差毛利', '毛利率%'],
        analytics.rentSpread.items.map((i) => [
          i.houseCode,
          `${i.communityName} ${i.doorNumber}`,
          i.storeName,
          BUSINESS_TYPE_LABELS[i.businessType] || i.businessType,
          `${i.leasedCount}/${i.roomCount}`,
          i.landlordCost,
          i.tenantRevenue,
          i.potentialRevenue,
          i.monthlySpread,
          i.grossMarginPct,
        ]),
      );
      return;
    }
    if (opSubTab === 'vacancy' && analytics) {
      exportToCsv(
        `空置率统计报表_${today}`,
        ['房源编号', '房间号', '小区', '门店', '业态', '当前空置天数', '累计空置天数', '挂牌月租', '测算空置损失'],
        analytics.vacancy.topVacantRooms.map((r) => [
          r.houseCode,
          r.roomNumber,
          r.communityName,
          r.storeName,
          BUSINESS_TYPE_LABELS[r.businessType] || r.businessType,
          r.vacantDays ?? '-',
          r.cumulativeVacantDays,
          r.pricingAmount,
          r.estimatedLoss,
        ]),
      );
      return;
    }
    if (opSubTab === 'residualValue' && analytics) {
      exportToCsv(
        `合同剩余价值报表_${today}`,
        ['合同编号', '类型', '签约方', '房源地址', '月租金', '起租日', '到期日', '剩余天数', '剩余合同价值', '当前欠款'],
        analytics.residualValue.contracts.map((c) => [
          c.contractNo,
          RENT_TYPE_LABELS[c.rentType] || c.rentType,
          c.counterpartyName,
          c.propertyAddress,
          c.rentPrice,
          c.contractStart,
          c.contractEnd,
          c.remainingDays,
          c.remainingValue,
          c.unpaidBillDebt,
        ]),
      );
      return;
    }
    if (report) {
      exportToCsv(
        `运营概况报表_${today}`,
        ['门店名称', '业态', '总间数', '已租', '空置', '实时出租率%', '预期月租盘口'],
        report.operationByStore.map((r) => [
          r.storeName,
          BUSINESS_TYPE_LABELS[r.businessType] || r.businessType,
          r.totalRooms,
          r.leasedRooms,
          r.vacantRooms,
          r.occupancyRate,
          r.monthlyRentTotal,
        ]),
      );
    }
  };

  return (
    <AppShell>
      <div className="space-y-3">
        <h1 className="sr-only">经营报表</h1>

        {/* Top Main Tabs & Export Action */}
        <div className="mw-qft-toolbar mw-page-header">
          <div className="flex flex-wrap gap-1 rounded-[10px] border border-[#dce4ec] bg-[#f2f5fb] p-0.5 text-[12px] font-medium">
            {[
              { id: 'operation', label: '运营统计', icon: Building2 },
              { id: 'performance', label: '业绩报表', icon: BarChart3 },
              { id: 'finance', label: '财务报表', icon: Wallet },
              { id: 'checkout', label: '退房报表', icon: LogOut },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => switchTab(t.id as MainTab)}
                  className={`inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1.5 whitespace-nowrap transition ${
                    tab === t.id ? 'bg-white font-semibold text-[#245ce5] shadow-xs' : 'text-[#526077] hover:text-[#191b2e]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleExportCurrent}
            className="mw-btn-secondary inline-flex h-[34px] items-center gap-1.5 px-3 text-[12px] font-medium"
          >
            <Download className="h-3.5 w-3.5 text-[#245ce5]" />
            导出当前报表 CSV
          </button>
        </div>

        {/* Unified Filter Bar */}
        <div className="mw-card flex flex-wrap items-center gap-2.5 p-3 text-[12px]">
          <MwSelect size="sm" value={storeId} onChange={(e) => setStoreId(e.target.value)} aria-label="筛选门店">
            <option value="">全部门店</option>
            {report?.filterOptions?.stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.storeName}
              </option>
            ))}
          </MwSelect>
          <MwSelect size="sm" value={businessType} onChange={(e) => setBusinessType(e.target.value)} aria-label="筛选业态">
            <option value="">全部业态</option>
            <option value="JOINT">合租</option>
            <option value="WHOLE">整租</option>
            <option value="CENTRALIZED">集中式整栋</option>
          </MwSelect>
          {tab !== 'operation' ? (
            <>
              <MwSelect
                size="sm"
                value={salesmanMemberId}
                onChange={(e) => setSalesmanMemberId(e.target.value)}
                aria-label="筛选业务员"
              >
                <option value="">全部业务员</option>
                {report?.filterOptions?.salesmen.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.storeName})
                  </option>
                ))}
              </MwSelect>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                aria-label="起始日期"
                className="h-[32px] rounded-[8px] border border-[#dce4ec] px-2.5 text-[12px]"
              />
              <span className="text-[#8b8fa3]">至</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                aria-label="截止日期"
                className="h-[32px] rounded-[8px] border border-[#dce4ec] px-2.5 text-[12px]"
              />
            </>
          ) : (
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索小区、房号、签约方..."
              className="h-[32px] w-52 rounded-[8px] border border-[#dce4ec] px-2.5 text-[12px] outline-none focus:border-[#245ce5]"
            />
          )}
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex h-[32px] items-center gap-1 rounded-[8px] border border-[#dce4ec] px-2.5 text-[#526077] hover:bg-[#f2f5fb]"
          >
            <RotateCcw className="h-3 w-3" /> 重置
          </button>
        </div>

        {/* TAB 1: OPERATION (5 SUB-TABS) */}
        {tab === 'operation' && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {[
                { id: 'overview', label: '租赁概况' },
                { id: 'liability', label: '负债统计' },
                { id: 'rentSpread', label: '租差统计' },
                { id: 'vacancy', label: '空置率统计' },
                { id: 'residualValue', label: '剩余价值统计' },
              ].map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setOpSubTab(st.id as OpSubTab)}
                  className={`rounded-[8px] border px-3 py-1.5 text-[12px] font-medium transition ${
                    opSubTab === st.id
                      ? 'border-[#245ce5] bg-[#e4eeff] text-[#185bb1]'
                      : 'border-[#dce4ec] bg-white text-[#526077] hover:bg-[#f8fbff]'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            {opSubTab === 'overview' && (
              <div className="mw-card overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                    <tr>
                      <th className="px-3 py-2.5">门店名称</th>
                      <th className="px-3 py-2.5">租赁业态</th>
                      <th className="px-3 py-2.5">总间数 / 已租 / 空置</th>
                      <th className="px-3 py-2.5">实时出租率</th>
                      <th className="px-3 py-2.5">预期月租盘口</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#f3f6fa]">
                    {report?.operationByStore.map((row) => (
                      <tr key={`${row.storeName}-${row.businessType}`} className="hover:bg-[#f8fbff]">
                        <td className="px-3 py-2.5 font-semibold text-[#191b2e]">{row.storeName}</td>
                        <td className="px-3 py-2.5 text-[#4f5368]">{BUSINESS_TYPE_LABELS[row.businessType] || row.businessType}</td>
                        <td className="px-3 py-2.5 font-mono tabular-nums">
                          {row.totalRooms} / {row.leasedRooms} / {row.vacantRooms}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            <div className="h-2 w-24 overflow-hidden rounded-full bg-[#e4eeff]">
                              <div className="h-full rounded-full bg-[#245ce5]" style={{ width: `${row.occupancyRate}%` }} />
                            </div>
                            <span className="font-mono font-semibold text-[#245ce5]">{row.occupancyRate}%</span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono font-semibold text-[#191b2e]">¥{row.monthlyRentTotal}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {opSubTab === 'liability' && analytics && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">在租押金留存 (应付退还)</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#191b2e]">¥{analytics.liability.summary.tenantDepositHeld}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">预收定金留存</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#245ce5]">¥{analytics.liability.summary.earnestHeld}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">应付房东/供方待付</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#9a5b10]">¥{analytics.liability.summary.payableDebt}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">付房东押金 (可抵扣)</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#216c54]">-¥{analytics.liability.summary.landlordDepositPaid}</div>
                  </div>
                  <div className="mw-card border-[#f3c9cb] bg-[#fffaf9] p-3.5">
                    <div className="text-[11px] text-[#a43e42]">企业净负债总额</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#a43e42]">¥{analytics.liability.summary.netLiability}</div>
                  </div>
                </div>
                <div className="mw-card overflow-x-auto">
                  <table className="w-full text-left text-[12px]">
                    <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                      <tr>
                        <th className="px-3 py-2.5">门店名称</th>
                        <th className="px-3 py-2.5">在履约租客数</th>
                        <th className="px-3 py-2.5">在租押金留存</th>
                        <th className="px-3 py-2.5">定金留存</th>
                        <th className="px-3 py-2.5">应付待付</th>
                        <th className="px-3 py-2.5">付房东押金</th>
                        <th className="px-3 py-2.5">净负债</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f3f6fa]">
                      {analytics.liability.byStore.map((row) => (
                        <tr key={row.storeId} className="hover:bg-[#f8fbff]">
                          <td className="px-3 py-2.5 font-semibold text-[#191b2e]">{row.storeName}</td>
                          <td className="px-3 py-2.5 font-mono">{row.activeTenantContracts}</td>
                          <td className="px-3 py-2.5 font-mono">¥{row.tenantDepositHeld}</td>
                          <td className="px-3 py-2.5 font-mono text-[#245ce5]">¥{row.earnestHeld}</td>
                          <td className="px-3 py-2.5 font-mono text-[#9a5b10]">¥{row.payableDebt}</td>
                          <td className="px-3 py-2.5 font-mono text-[#216c54]">¥{row.landlordDepositPaid}</td>
                          <td className="px-3 py-2.5 font-mono font-semibold text-[#a43e42]">¥{row.netLiability}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {opSubTab === 'rentSpread' && analytics && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">统计整套房源数</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#191b2e]">{analytics.rentSpread.summary.housingCount} 套</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">月度拿房成本</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#9a5b10]">¥{analytics.rentSpread.summary.totalLandlordCost}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">在租月营收</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#245ce5]">¥{analytics.rentSpread.summary.totalTenantRevenue}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">实时月租差毛利</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#216c54]">¥{analytics.rentSpread.summary.totalMonthlySpread}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">平均租差毛利率</div>
                    <div className="mt-1 flex items-center gap-1 font-mono text-[18px] font-bold text-[#245ce5]">
                      <TrendingUp className="h-4 w-4" />
                      {analytics.rentSpread.summary.avgGrossMarginPct}%
                    </div>
                  </div>
                </div>
                <div className="mw-card overflow-x-auto">
                  <table className="w-full text-left text-[12px]">
                    <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                      <tr>
                        <th className="px-3 py-2.5">房源编号 / 小区门牌</th>
                        <th className="px-3 py-2.5">门店 / 业态</th>
                        <th className="px-3 py-2.5">在租/总间</th>
                        <th className="px-3 py-2.5">拿房月成本</th>
                        <th className="px-3 py-2.5">在租月营收</th>
                        <th className="px-3 py-2.5">满租预期营收</th>
                        <th className="px-3 py-2.5">月租差毛利</th>
                        <th className="px-3 py-2.5">毛利率</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f3f6fa]">
                      {analytics.rentSpread.items.map((item) => (
                        <tr key={item.housingId} className="hover:bg-[#f8fbff]">
                          <td className="px-3 py-2.5">
                            <span className="font-mono font-semibold text-[#245ce5]">{item.houseCode}</span> · {item.communityName} {item.doorNumber}
                          </td>
                          <td className="px-3 py-2.5 text-[#4f5368]">
                            {item.storeName} · {BUSINESS_TYPE_LABELS[item.businessType] || item.businessType}
                          </td>
                          <td className="px-3 py-2.5 font-mono">{item.leasedCount}/{item.roomCount}</td>
                          <td className="px-3 py-2.5 font-mono text-[#9a5b10]">¥{item.landlordCost}</td>
                          <td className="px-3 py-2.5 font-mono text-[#191b2e]">¥{item.tenantRevenue}</td>
                          <td className="px-3 py-2.5 font-mono text-[#647189]">¥{item.potentialRevenue}</td>
                          <td className={`px-3 py-2.5 font-mono font-semibold ${Number(item.monthlySpread) >= 0 ? 'text-[#216c54]' : 'text-[#a43e42]'}`}>
                            ¥{item.monthlySpread}
                          </td>
                          <td className="px-3 py-2.5 font-mono font-semibold text-[#245ce5]">{item.grossMarginPct}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {opSubTab === 'vacancy' && analytics && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">空置率 ({analytics.vacancy.summary.vacantRooms}/{analytics.vacancy.summary.totalRooms} 间)</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#a43e42]">{analytics.vacancy.summary.vacancyRate}%</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">平均空置天数</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#9a5b10]">{analytics.vacancy.summary.avgVacantDays == null ? '-' : `${analytics.vacancy.summary.avgVacantDays} 天`}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">空置房间月租盘口</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#191b2e]">¥{analytics.vacancy.summary.totalVacantMonthlyLoss}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">已产生空置租金损失</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#a43e42]">¥{analytics.vacancy.summary.totalVacantEstimatedLoss}</div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  {analytics.vacancy.buckets.map((b) => (
                    <div key={b.key} className="mw-card flex items-center justify-between p-3 text-[12px]">
                      <div>
                        <div className="text-[#526077]">{b.label}</div>
                        <div className="mt-0.5 font-mono text-[15px] font-bold text-[#191b2e]">{b.count} 间</div>
                      </div>
                      <div className="text-right font-mono text-[11px] text-[#9a5b10]">月损 ¥{b.monthlyRentLoss}</div>
                    </div>
                  ))}
                </div>

                <div className="mw-card overflow-x-auto">
                  <table className="w-full text-left text-[12px]">
                    <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                      <tr>
                        <th className="px-3 py-2.5">空置房间</th>
                        <th className="px-3 py-2.5">所属门店 / 业态</th>
                        <th className="px-3 py-2.5">当前空置天数</th>
                        <th className="px-3 py-2.5">累计空置天数</th>
                        <th className="px-3 py-2.5">挂牌月租</th>
                        <th className="px-3 py-2.5">已损失金额估算</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f3f6fa]">
                      {analytics.vacancy.topVacantRooms.map((r) => (
                        <tr key={r.roomId} className="hover:bg-[#f8fbff]">
                          <td className="px-3 py-2.5">
                            <span className="font-mono font-semibold text-[#245ce5]">{r.houseCode}-{r.roomNumber}</span> · {r.communityName}
                          </td>
                          <td className="px-3 py-2.5 text-[#4f5368]">
                            {r.storeName} · {BUSINESS_TYPE_LABELS[r.businessType] || r.businessType}
                          </td>
                          <td className="px-3 py-2.5 font-mono font-semibold text-[#a43e42]">{r.vacantDays == null ? '-' : `${r.vacantDays} 天`}</td>
                          <td className="px-3 py-2.5 font-mono text-[#647189]">{r.cumulativeVacantDays} 天</td>
                          <td className="px-3 py-2.5 font-mono">¥{r.pricingAmount}</td>
                          <td className="px-3 py-2.5 font-mono text-[#9a5b10]">¥{r.estimatedLoss}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {opSubTab === 'residualValue' && analytics && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">在履约合同 (出房 / 收房)</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#191b2e]">
                      {analytics.residualValue.summary.tenantContractCount} / {analytics.residualValue.summary.landlordContractCount} 份
                    </div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">租客合同剩余应收价值</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#245ce5]">¥{analytics.residualValue.summary.tenantResidualTotal}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">房东合同剩余应付成本</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#9a5b10]">¥{analytics.residualValue.summary.landlordResidualCostTotal}</div>
                  </div>
                  <div className="mw-card p-3.5">
                    <div className="text-[11px] text-[#8b8fa3]">净剩余合同价差</div>
                    <div className="mt-1 font-mono text-[18px] font-bold text-[#216c54]">¥{analytics.residualValue.summary.netResidualValue}</div>
                  </div>
                </div>
                <div className="mw-card overflow-x-auto">
                  <table className="w-full text-left text-[12px]">
                    <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                      <tr>
                        <th className="px-3 py-2.5">合同号 / 类别</th>
                        <th className="px-3 py-2.5">房源与签约对象</th>
                        <th className="px-3 py-2.5">月租金</th>
                        <th className="px-3 py-2.5">租期起止 / 剩余天数</th>
                        <th className="px-3 py-2.5">剩余合同价值</th>
                        <th className="px-3 py-2.5">未结账单欠款</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f3f6fa]">
                      {analytics.residualValue.contracts.map((c) => (
                        <tr key={c.contractId} className="hover:bg-[#f8fbff]">
                          <td className="px-3 py-2.5">
                            <span className="font-mono font-semibold text-[#245ce5]">{c.contractNo}</span>
                            <div className="text-[11px] text-[#8b8fa3]">{RENT_TYPE_LABELS[c.rentType] || c.rentType}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-medium text-[#191b2e]">{c.propertyAddress}</div>
                            <div className="text-[11px] text-[#647189]">{c.counterpartyName}</div>
                          </td>
                          <td className="px-3 py-2.5 font-mono">¥{c.rentPrice}</td>
                          <td className="px-3 py-2.5 font-mono text-[11px]">
                            <div>{c.contractStart} ~ {c.contractEnd}</div>
                            <div className="font-semibold text-[#245ce5]">余 {c.remainingDays} 天</div>
                          </td>
                          <td className="px-3 py-2.5 font-mono font-semibold text-[#216c54]">¥{c.remainingValue}</td>
                          <td className="px-3 py-2.5 font-mono text-[#a43e42]">¥{c.unpaidBillDebt}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: PERFORMANCE */}
        {tab === 'performance' && (
          <div className="mw-card overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                <tr>
                  <th className="px-3 py-2.5">业务人员</th>
                  <th className="px-3 py-2.5">归属门店</th>
                  <th className="px-3 py-2.5">出房签单 (租客)</th>
                  <th className="px-3 py-2.5">收房签单 (房东)</th>
                  <th className="px-3 py-2.5">当前履约月租总额</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f3f6fa]">
                {report?.performanceBySalesman.map((row) => (
                  <tr key={row.salesmanName} className="hover:bg-[#f8fbff]">
                    <td className="px-3 py-2.5 font-semibold text-[#191b2e]">{row.salesmanName}</td>
                    <td className="px-3 py-2.5 text-[#4f5368]">{row.storeName}</td>
                    <td className="px-3 py-2.5 font-mono text-[#245ce5]">{row.tenantDeals} 份</td>
                    <td className="px-3 py-2.5 font-mono text-[#216c54]">{row.landlordDeals} 份</td>
                    <td className="px-3 py-2.5 font-mono font-semibold text-[#191b2e]">¥{row.activeMonthlyVolume}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* TAB 3: FINANCE */}
        {tab === 'finance' && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="mw-card space-y-2 p-5">
              <div className="text-[13px] font-semibold text-[#191b2e]">应收总额与回款情况</div>
              <div className="flex justify-between text-[12px] text-[#4f5368]"><span>应收合计</span><span className="font-mono font-semibold">{formatReportAmount(report?.financeSummary.receivableTotal)}</span></div>
              <div className="flex justify-between text-[12px] text-[#216c54]"><span>已收核销</span><span className="font-mono font-semibold">{formatReportAmount(report?.financeSummary.receivableSettled)}</span></div>
              <div className="flex justify-between text-[12px] text-[#a43e42]"><span>待收净欠</span><span className="font-mono font-semibold">{formatReportAmount(report?.financeSummary.receivableDebt)}</span></div>
            </div>
            <div className="mw-card space-y-2 p-5">
              <div className="text-[13px] font-semibold text-[#191b2e]">应付总额与出款情况</div>
              <div className="flex justify-between text-[12px] text-[#4f5368]"><span>应付合计</span><span className="font-mono font-semibold">{formatReportAmount(report?.financeSummary.payableTotal)}</span></div>
              <div className="flex justify-between text-[12px] text-[#216c54]"><span>已付实出</span><span className="font-mono font-semibold">{formatReportAmount(report?.financeSummary.payableSettled)}</span></div>
              <div className="flex justify-between text-[12px] text-[#9a5b10]"><span>待付净额</span><span className="font-mono font-semibold">{formatReportAmount(report?.financeSummary.payableDebt)}</span></div>
            </div>
            <div className="mw-card space-y-2 p-5">
              <div className="text-[13px] font-semibold text-[#191b2e]">资金流水与四段代付</div>
              <div className="flex justify-between text-[12px] text-[#4f5368]"><span>有效非红冲流水</span><span className="font-mono font-semibold">{report?.financeSummary.validFlowCount ?? 0} 笔</span></div>
              <div className="flex justify-between text-[12px] text-[#245ce5]"><span>代付到账净额</span><span className="font-mono font-semibold">¥{report?.financeSummary.payoutSuccessNetTotal ?? '0.00'}</span></div>
              <div className="flex justify-between text-[12px] text-[#647189]"><span>累计平台/通道手续费</span><span className="font-mono">¥{report?.financeSummary.payoutFeeTotal ?? '0.00'}</span></div>
            </div>
          </div>
        )}

        {/* TAB 4: CHECKOUT */}
        {tab === 'checkout' && (
          <div className="mw-card overflow-x-auto">
            <div className="flex items-center gap-2 border-b border-[#dce4ec] px-4 py-3 text-[13px] font-semibold text-[#191b2e]">
              <FileText className="h-4 w-4 text-[#245ce5]" />
              累计已办结退房 / 归档契约 ({report?.checkoutStats.totalCheckouts ?? 0} 份)
            </div>
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#dce4ec] bg-[#f8fbff] font-semibold text-[#596b7d]">
                <tr>
                  <th className="px-3 py-2.5">合同号</th>
                  <th className="px-3 py-2.5">物业地址</th>
                  <th className="px-3 py-2.5">签约人</th>
                  <th className="px-3 py-2.5">月租金</th>
                  <th className="px-3 py-2.5">退房日 / 退租类型</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f3f6fa]">
                {report?.checkoutStats.recentCheckouts.map((c) => (
                  <tr key={c.id} className="hover:bg-[#f8fbff]">
                    <td className="px-3 py-2.5 font-mono font-semibold text-[#245ce5]">{c.contractNo}</td>
                    <td className="px-3 py-2.5 text-[#191b2e]">{c.propertyAddress}</td>
                    <td className="px-3 py-2.5 text-[#4f5368]">{c.counterpartyName}</td>
                    <td className="px-3 py-2.5 font-mono">¥{c.rentPrice}</td>
                    <td className="px-3 py-2.5 text-[#647189]">
                      {c.checkoutAt || '历史结清'} · {CHECKOUT_TYPE_LABELS[c.checkoutTypeCode || 'normal_expire'] || c.checkoutTypeCode || '正常到期退房'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function ReportsPage() {
  return (
    <Suspense fallback={<div className="mw-workspace-bg min-h-screen p-8 text-sm text-[#647189]">正在加载统计报表中心...</div>}>
      <ReportsContent />
    </Suspense>
  );
}
